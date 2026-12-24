/**
 * Pure-JS live rolling-burst Multi-Frame Super-Resolution (MFSR) & 1D Richardson-Lucy
 * deconvolution engine for narrow / distant graded-slab barcodes (PSA/CGC/BGS/SGC/ACE).
 *
 * `createMfsrEngine()` is completely self-contained with zero module-scope references so
 * `buildMultiSlabWorkerScript()` in `src/scanner/multi-slab.js` can serialize it directly
 * into a persistent Blob Web Worker alongside `createImageKernels` and `createMultiSlabScannerRaw`.
 */

export function createMfsrEngine() {
  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  /** Fast integer Rec.709 RGBA -> 8-bit grayscale luma (or red channel when `useRed` is true). */
  function rgbaToGrayLuma(imgData, useRed) {
    const d = imgData.data;
    const n = imgData.width * imgData.height;
    const out = new Uint8Array(n);
    if (useRed) {
      for (let i = 0, p = 0; p < n; i += 4, p++) out[p] = d[i];
    } else {
      for (let i = 0, p = 0; p < n; i += 4, p++) {
        out[p] = (54 * d[i] + 183 * d[i + 1] + 19 * d[i + 2] + 128) >> 8;
      }
    }
    return out;
  }

  /** Percentile contrast stretch `[pLo..pHi]` -> `[0..255]` on a `Float32Array` or `Uint8Array`. */
  function contrastStretchGray(arr, pLo, pHi) {
    const loFrac = pLo == null ? 0.02 : pLo;
    const hiFrac = pHi == null ? 0.98 : pHi;
    const hist = new Uint32Array(256);
    const n = arr.length;
    for (let i = 0; i < n; i++) {
      const v = arr[i];
      hist[v <= 0 ? 0 : (v >= 255 ? 255 : (v + 0.5) | 0)]++;
    }
    let acc = 0;
    let lo = 0;
    let hi = 255;
    let gotLo = false;
    const loTarget = n * loFrac;
    const hiTarget = n * hiFrac;
    for (let i = 0; i < 256; i++) {
      acc += hist[i];
      if (!gotLo && acc >= loTarget) {
        lo = i;
        gotLo = true;
      }
      if (acc >= hiTarget) {
        hi = i;
        break;
      }
    }
    const span = hi > lo ? (hi - lo) : 1;
    const scale = 255 / span;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = (arr[i] - lo) * scale;
      out[i] = v <= 0 ? 0 : (v >= 255 ? 255 : v);
    }
    return { data: out, lo, hi };
  }

  function makeGaussianKernel1D(sigma) {
    const s = Math.max(0.3, Number(sigma) || 0.85);
    const rad = Math.max(1, Math.ceil(s * 2.5));
    const ker = new Float32Array(rad * 2 + 1);
    const inv2s2 = 1 / (2 * s * s);
    let sum = 0;
    for (let i = -rad; i <= rad; i++) {
      const v = Math.exp(-(i * i) * inv2s2);
      ker[i + rad] = v;
      sum += v;
    }
    for (let i = 0; i < ker.length; i++) ker[i] /= sum;
    return { ker, rad };
  }

  function convolve1DHorizontal(src, w, ker, rad, dst) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -rad; i <= rad; i++) {
        let xx = x + i;
        if (xx < 0) xx = 0;
        else if (xx >= w) xx = w - 1;
        acc += src[xx] * ker[i + rad];
      }
      dst[x] = acc;
    }
  }

  /**
   * Non-negative 1D Richardson-Lucy deconvolution along the horizontal barcode axis.
   * Directly inverts optical/demosaic Gaussian PSF without linear unsharp ringing halos.
   * Accepts a 1D (`h = 1`) or 2D (`w * h`) float/uint8 grayscale buffer and returns a `Float32Array`.
   */
  function deconv1DRL(arr, w, h, sigma, iters) {
    const width = Math.max(1, w | 0);
    const height = Math.max(1, h | 0);
    const iterations = Math.max(1, iters == null ? 10 : iters | 0);
    const { ker, rad } = makeGaussianKernel1D(sigma == null ? 1.7 : sigma);
    const out = new Float32Array(width * height);
    const obs = new Float32Array(width);
    const est = new Float32Array(width);
    const blur = new Float32Array(width);
    const ratio = new Float32Array(width);
    const corr = new Float32Array(width);

    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const v = Number(arr[row + x]);
        const safe = Number.isFinite(v) ? clamp(v, 1, 255) : 1;
        obs[x] = safe;
        est[x] = safe;
      }
      for (let it = 0; it < iterations; it++) {
        convolve1DHorizontal(est, width, ker, rad, blur);
        for (let x = 0; x < width; x++) {
          ratio[x] = obs[x] / (blur[x] > 1e-3 ? blur[x] : 1e-3);
        }
        convolve1DHorizontal(ratio, width, ker, rad, corr);
        for (let x = 0; x < width; x++) {
          const nv = est[x] * corr[x];
          est[x] = nv <= 0 ? 0 : (nv >= 255 ? 255 : nv);
        }
      }
      out.set(est, row);
    }
    return out;
  }

  function lanczos3(x) {
    const ax = x < 0 ? -x : x;
    if (ax < 1e-6) return 1;
    if (ax >= 3) return 0;
    const px = Math.PI * ax;
    return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
  }

  function upsample1DLanczos(src, sw, scale) {
    const dw = Math.max(2, Math.round(sw * scale));
    const out = new Float32Array(dw);
    for (let x = 0; x < dw; x++) {
      const sx = (x + 0.5) / scale - 0.5;
      const i0 = Math.floor(sx) - 2;
      const i1 = Math.floor(sx) + 3;
      let acc = 0;
      let wsum = 0;
      for (let i = i0; i <= i1; i++) {
        const k = lanczos3(sx - i);
        const ci = i < 0 ? 0 : (i >= sw ? sw - 1 : i);
        acc += src[ci] * k;
        wsum += k;
      }
      const v = acc / (wsum || 1);
      out[x] = v <= 0 ? 0 : (v >= 255 ? 255 : v);
    }
    return out;
  }

  function upsample2DLanczos(src, sw, sh, scale) {
    const dw = Math.max(2, Math.round(sw * scale));
    const dh = Math.max(2, Math.round(sh * scale));
    const tmp = new Float32Array(dw * sh);
    for (let x = 0; x < dw; x++) {
      const sx = (x + 0.5) / scale - 0.5;
      const i0 = Math.floor(sx) - 2;
      const i1 = Math.floor(sx) + 3;
      const idxs = [];
      const wts = [];
      let wsum = 0;
      for (let i = i0; i <= i1; i++) {
        const k = lanczos3(sx - i);
        idxs.push(i < 0 ? 0 : (i >= sw ? sw - 1 : i));
        wts.push(k);
        wsum += k;
      }
      const invW = 1 / (wsum || 1);
      for (let y = 0; y < sh; y++) {
        const row = y * sw;
        let acc = 0;
        for (let t = 0; t < idxs.length; t++) acc += src[row + idxs[t]] * wts[t];
        tmp[y * dw + x] = acc * invW;
      }
    }
    const out = new Float32Array(dw * dh);
    for (let y = 0; y < dh; y++) {
      const sy = (y + 0.5) / scale - 0.5;
      const j0 = Math.floor(sy) - 2;
      const j1 = Math.floor(sy) + 3;
      const idxs = [];
      const wts = [];
      let wsum = 0;
      for (let j = j0; j <= j1; j++) {
        const k = lanczos3(sy - j);
        idxs.push(j < 0 ? 0 : (j >= sh ? sh - 1 : j));
        wts.push(k);
        wsum += k;
      }
      const invW = 1 / (wsum || 1);
      const drow = y * dw;
      for (let x = 0; x < dw; x++) {
        let acc = 0;
        for (let t = 0; t < idxs.length; t++) acc += tmp[idxs[t] * dw + x] * wts[t];
        const v = acc * invW;
        out[drow + x] = v <= 0 ? 0 : (v >= 255 ? 255 : v);
      }
    }
    return { data: out, width: dw, height: dh };
  }

  /** Convert a grayscale buffer (2D or 1D profile extruded to `extrudeH`) into a white-padded `ImageData`. */
  function toPaddedBarcodeImageData(arr, w, h, padX, padY, threshold) {
    const px = padX == null ? Math.max(20, Math.round(w * 0.08)) : padX;
    const py = padY == null ? 10 : padY;
    const ow = w + px * 2;
    const oh = h + py * 2;
    const out = new ImageData(ow, oh);
    const d = out.data;
    d.fill(255);
    const hasThresh = threshold != null;
    for (let y = 0; y < h; y++) {
      const srow = y * w;
      const drow = (y + py) * ow + px;
      for (let x = 0; x < w; x++) {
        let v = arr[srow + x];
        if (hasThresh) v = v >= threshold ? 255 : 0;
        else v = v <= 0 ? 0 : (v >= 255 ? 255 : (v + 0.5) | 0);
        const o = (drow + x) * 4;
        d[o] = v;
        d[o + 1] = v;
        d[o + 2] = v;
        d[o + 3] = 255;
      }
    }
    return out;
  }

  /** Extrude a 1D normalized profile into a crisp 2D white-padded `ImageData` strip. */
  function profile1DToImageData(prof, stripH, padX, padY, threshold) {
    const w = prof.length;
    const h = stripH || 40;
    const px = padX == null ? Math.max(24, Math.round(w * 0.08)) : padX;
    const py = padY == null ? 8 : padY;
    const ow = w + px * 2;
    const oh = h + py * 2;
    const out = new ImageData(ow, oh);
    const d = out.data;
    d.fill(255);
    const hasThresh = threshold != null;
    const rowBytes = new Uint8ClampedArray(w * 4);
    for (let x = 0; x < w; x++) {
      let v = prof[x];
      if (hasThresh) v = v >= threshold ? 255 : 0;
      else v = v <= 0 ? 0 : (v >= 255 ? 255 : (v + 0.5) | 0);
      const o = x * 4;
      rowBytes[o] = v;
      rowBytes[o + 1] = v;
      rowBytes[o + 2] = v;
      rowBytes[o + 3] = 255;
    }
    for (let y = 0; y < h; y++) {
      d.set(rowBytes, ((y + py) * ow + px) * 4);
    }
    return out;
  }

  /**
   * Automatic color-free grayscale barcode-band locator inside a target ROI (`~1-3 ms`).
   * Exploits 1D vertical-bar gradient anisotropy (`|dI/dx| - 1.35 * |dI/dy|`) pooled over a
   * compact cell grid, rejecting text and borders while returning both:
   *   - `barBox`: tight barcode strip (plus horizontal quiet-zone margin, trimmed of label text/border)
   *   - `regBox`: expanded surrounding label patch (text + corners) for unambiguous sub-pixel registration.
   */
  function locateBarcodePatchInRoi(gray, w, h, maxCandidates) {
    const maxOut = maxCandidates == null ? 2 : maxCandidates;
    if (!gray || w < 64 || h < 20) return [];

    // Coarse cell grid (~8x4 px cells keeps work <= ~25k ops even on 4K ROI)
    const cw = w >= 900 ? 8 : (w >= 420 ? 6 : 4);
    const ch = h >= 320 ? 4 : (h >= 160 ? 3 : 2);
    const gw = Math.floor(w / cw);
    const gh = Math.floor(h / ch);
    if (gw < 8 || gh < 4) return [];

    const cells = new Float32Array(gw * gh);
    const stepX = cw >= 6 ? 2 : 1;
    const stepY = ch >= 4 ? 2 : 1;
    let maxCell = 0;

    for (let gy = 0; gy < gh; gy++) {
      const y0 = Math.max(1, gy * ch);
      const y1 = Math.min(h - 2, (gy + 1) * ch);
      for (let gx = 0; gx < gw; gx++) {
        const x0 = Math.max(1, gx * cw);
        const x1 = Math.min(w - 2, (gx + 1) * cw);
        let acc = 0;
        let cnt = 0;
        for (let y = y0; y < y1; y += stepY) {
          const row = y * w;
          const rUp = row - w;
          const rDn = row + w;
          for (let x = x0; x < x1; x += stepX) {
            const dx = gray[row + x + 1] - gray[row + x - 1];
            const dy = gray[rDn + x] - gray[rUp + x];
            const adx = dx < 0 ? -dx : dx;
            const ady = dy < 0 ? -dy : dy;
            // Suppress horizontal strokes & isotropic text/noise
            const aniso = adx - 1.35 * ady;
            if (aniso > 4) acc += aniso;
            cnt++;
          }
        }
        const val = cnt ? acc / cnt : 0;
        cells[gy * gw + gx] = val;
        if (val > maxCell) maxCell = val;
      }
    }
    if (maxCell < 5.5) return [];

    // Smooth horizontally (3-tap) to bridge narrow spaces & wide bars inside a barcode
    const smooth = new Float32Array(gw * gh);
    let smoothMax = 0;
    for (let gy = 0; gy < gh; gy++) {
      const row = gy * gw;
      for (let gx = 0; gx < gw; gx++) {
        let s = cells[row + gx] * 2;
        let wt = 2;
        if (gx > 0) { s += cells[row + gx - 1]; wt++; }
        if (gx + 1 < gw) { s += cells[row + gx + 1]; wt++; }
        if (gx > 1) { s += cells[row + gx - 2] * 0.5; wt += 0.5; }
        if (gx + 2 < gw) { s += cells[row + gx + 2] * 0.5; wt += 0.5; }
        const v = s / wt;
        smooth[row + gx] = v;
        if (v > smoothMax) smoothMax = v;
      }
    }

    // Connected-component extraction over active anisotropic cells
    const thresh = Math.max(4.5, smoothMax * 0.34);
    const visited = new Uint8Array(gw * gh);
    const rawBoxes = [];
    const stackX = new Int32Array(gw * gh);
    const stackY = new Int32Array(gw * gh);

    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        const startIdx = gy * gw + gx;
        if (visited[startIdx] || smooth[startIdx] < thresh) continue;
        visited[startIdx] = 1;
        let sp = 0;
        stackX[sp] = gx;
        stackY[sp] = gy;
        sp++;
        let minX = gx, maxX = gx, minY = gy, maxY = gy;
        let sumScore = 0;
        let cellCount = 0;

        while (sp > 0) {
          sp--;
          const cx = stackX[sp];
          const cy = stackY[sp];
          const idx = cy * gw + cx;
          sumScore += smooth[idx];
          cellCount++;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;

          // Allow 1-cell horizontal bridge so wide quiet spaces inside barcodes don't split a component
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= gh) continue;
            const nRow = ny * gw;
            for (let dx = -2; dx <= 2; dx++) {
              if (dx === 0 && dy === 0) continue;
              if (dy !== 0 && (dx < -1 || dx > 1)) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= gw) continue;
              const nIdx = nRow + nx;
              if (!visited[nIdx] && smooth[nIdx] >= thresh * 0.85) {
                visited[nIdx] = 1;
                stackX[sp] = nx;
                stackY[sp] = ny;
                sp++;
              }
            }
          }
        }

        const bx0 = minX * cw;
        const by0 = minY * ch;
        const bw0 = Math.min(w - bx0, (maxX - minX + 1) * cw);
        const bh0 = Math.min(h - by0, (maxY - minY + 1) * ch);
        const aspect = bw0 / (bh0 || 1);
        const fill = cellCount / ((maxX - minX + 1) * (maxY - minY + 1));

        // 1D slab barcodes have aspect ~2.2..15, width >= 72px, height >= 12px (rejects thin label text lines)
        if (bw0 < 72 || bh0 < 12 || bw0 > w * 0.88 || bh0 > h * 0.65) continue;
        if (aspect < 2.0 || aspect > 15.0 || fill < 0.35) continue;

        // Mean anisotropy density favors crisp compact barcodes over larger textured card art
        const meanAniso = sumScore / (cellCount || 1);
        // Sample average luminance inside patch (white/silver slab labels score much higher than dark card art)
        let lumaSum = 0;
        let lumaCnt = 0;
        const lyStep = Math.max(2, Math.floor(bh0 / 6));
        const lxStep = Math.max(4, Math.floor(bw0 / 16));
        for (let y = by0; y < by0 + bh0; y += lyStep) {
          const row = y * w;
          for (let x = bx0; x < bx0 + bw0; x += lxStep) {
            lumaSum += gray[row + x];
            lumaCnt++;
          }
        }
        const meanLuma = lumaCnt ? lumaSum / lumaCnt : 0;
        // Penalize dark card art (<80) without over-rewarding sparse mostly-white text lines over 50/50 barcodes
        const brightBonus = clamp((meanLuma - 55) / 40, 0.4, 1.25);
        const sizeFactor = Math.sqrt(Math.min(cellCount, 80));

        rawBoxes.push({
          x: bx0,
          y: by0,
          w: bw0,
          h: bh0,
          score: meanAniso * sizeFactor * Math.min(1.4, fill + 0.3) * brightBonus,
        });
      }
    }

    if (!rawBoxes.length) return [];
    rawBoxes.sort((a, b) => b.score - a.score);

    // Refine exact vertical & horizontal bar extent using pixel-level horizontal gradient energy
    const refined = [];
    for (const cand of rawBoxes) {
      if (refined.length >= maxOut) break;
      // Non-maximum overlap suppression
      let dup = false;
      for (const prev of refined) {
        const ix0 = Math.max(prev.barBox.x, cand.x);
        const iy0 = Math.max(prev.barBox.y, cand.y);
        const ix1 = Math.min(prev.barBox.x + prev.barBox.w, cand.x + cand.w);
        const iy1 = Math.min(prev.barBox.y + prev.barBox.h, cand.y + cand.h);
        if (ix1 > ix0 && iy1 > iy0) {
          const inter = (ix1 - ix0) * (iy1 - iy0);
          if (inter > 0.35 * Math.min(prev.barBox.w * prev.barBox.h, cand.w * cand.h)) {
            dup = true;
            break;
          }
        }
      }
      if (dup) continue;

      // Vertical tightening: keep rows where pure horizontal-bar anisotropy is >= 30% of peak row
      const ry0 = Math.max(1, cand.y - 6);
      const ry1 = Math.min(h - 2, cand.y + cand.h + 6);
      const rx0 = Math.max(1, cand.x);
      const rx1 = Math.min(w - 2, cand.x + cand.w);
      const rowE = new Float32Array(ry1 - ry0 + 1);
      let maxRowE = 0;
      let peakRow = 0;
      for (let y = ry0; y <= ry1; y++) {
        const row = y * w;
        const rUp = row - w;
        const rDn = row + w;
        let e = 0;
        for (let x = rx0; x < rx1; x++) {
          const dx = Math.abs(gray[row + x + 1] - gray[row + x - 1]);
          const dy = Math.abs(gray[rDn + x] - gray[rUp + x]);
          const a = dx - 1.3 * dy;
          if (a > 3) e += a;
        }
        const idx = y - ry0;
        rowE[idx] = e;
        if (e > maxRowE) {
          maxRowE = e;
          peakRow = idx;
        }
      }
      let topY = cand.y;
      let botY = cand.y + cand.h - 1;
      if (maxRowE > 0) {
        const rowCut = maxRowE * 0.30;
        let t = peakRow;
        while (t > 0 && rowE[t - 1] >= rowCut) t--;
        let b = peakRow;
        while (b + 1 < rowE.length && rowE[b + 1] >= rowCut) b++;
        topY = ry0 + t;
        botY = ry0 + b;
      }
      const tightH = Math.max(14, botY - topY + 1);

      // Horizontal tightening inside [topY..botY]: find first & last strong bar edge (ignoring dark outer border)
      const colStart = Math.max(1, cand.x - Math.round(cand.w * 0.08));
      const colEnd = Math.min(w - 2, cand.x + cand.w + Math.round(cand.w * 0.08));
      const colE = new Float32Array(colEnd - colStart + 1);
      let maxColE = 0;
      const yInner0 = topY + Math.floor(tightH * 0.15);
      const yInner1 = botY - Math.floor(tightH * 0.15);
      for (let x = colStart; x <= colEnd; x++) {
        let e = 0;
        for (let y = yInner0; y <= yInner1; y++) {
          const dx = Math.abs(gray[y * w + x + 1] - gray[y * w + x - 1]);
          e += dx;
        }
        colE[x - colStart] = e;
        if (e > maxColE) maxColE = e;
      }
      let leftX = cand.x;
      let rightX = cand.x + cand.w - 1;
      if (maxColE > 0) {
        const colCut = maxColE * 0.25;
        let lx = 0;
        while (lx < colE.length && colE[lx] < colCut) lx++;
        let rx = colE.length - 1;
        while (rx > lx && colE[rx] < colCut) rx--;
        if (rx - lx >= 56) {
          leftX = colStart + lx;
          rightX = colStart + rx;
        }
      }
      const barSpanW = Math.max(60, rightX - leftX + 1);
      // Add modest quiet-zone margin (~5% on each side, without reaching into outer dark border)
      const qzX = Math.max(4, Math.min(12, Math.round(barSpanW * 0.05)));
      const bx = Math.max(0, leftX - qzX);
      const bw = Math.min(w - bx, barSpanW + qzX * 2);
      const by = Math.max(0, topY - 2);
      const bh = Math.min(h - by, tightH + 4);

      // Build expanded registration patch (`regBox`) capturing non-periodic text above & right of barcode
      // Leave border margin (up to 14px) when ROI allows so +/-14px coarse registration never clips at edges
      const regPadX = w > 120 ? 14 : 2;
      const regPadY = h > 80 ? 14 : 2;
      const maxRegW = Math.max(32, w - regPadX * 2);
      const maxRegH = Math.max(24, h - regPadY * 2);
      const wantRegW = Math.min(maxRegW, Math.min(440, Math.max(bw + 60, Math.round(bw * 2.4))));
      const wantRegH = Math.min(maxRegH, Math.min(170, Math.max(bh + 64, Math.round(bh * 4.5))));
      const regX = clamp(Math.round(bx - Math.round(bw * 0.14)), regPadX, Math.max(regPadX, w - regPadX - wantRegW));
      const regY = clamp(Math.round(by - Math.round(wantRegH * 0.72)), regPadY, Math.max(regPadY, h - regPadY - wantRegH));
      const regW = Math.min(w - regX, wantRegW);
      const regH = Math.min(h - regY, wantRegH);

      refined.push({
        barBox: { x: bx, y: by, w: bw, h: bh },
        regBox: { x: regX, y: regY, w: regW, h: regH },
        score: cand.score,
      });
    }

    return refined;
  }

  function measurePatchSharpness(gray, w, h, box) {
    const x0 = Math.max(1, box.x);
    const y0 = Math.max(1, box.y);
    const x1 = Math.min(w - 2, box.x + box.w);
    const y1 = Math.min(h - 2, box.y + box.h);
    let sum = 0;
    let cnt = 0;
    for (let y = y0; y < y1; y += 2) {
      const row = y * w;
      for (let x = x0; x < x1; x += 2) {
        const g = gray[row + x + 1] - gray[row + x - 1];
        sum += g * g;
        cnt++;
      }
    }
    return cnt ? Math.sqrt(sum / cnt) : 0;
  }

  function sampleBilinearGray(gray, w, h, x, y) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) {
      return gray[clamp(Math.round(y), 0, h - 1) * w + clamp(Math.round(x), 0, w - 1)];
    }
    const fx = x - x0;
    const fy = y - y0;
    const r0 = y0 * w + x0;
    const r1 = r0 + w;
    return (
      gray[r0] * (1 - fx) * (1 - fy) +
      gray[r0 + 1] * fx * (1 - fy) +
      gray[r1] * (1 - fx) * fy +
      gray[r1 + 1] * fx * fy
    );
  }

  /** Fast coarse integer shift + sub-pixel 2-DOF Lucas-Kanade alignment on `regBox` (`~1-2 ms/frame`). */
  function registerFrameToRef(refGray, curGray, w, h, regBox, searchRad, initTx, initTy) {
    const rx = regBox.x;
    const ry = regBox.y;
    const rw = regBox.w;
    const rh = regBox.h;
    const rad = searchRad == null ? 14 : searchRad;
    const baseTx = Math.round(initTx || 0);
    const baseTy = Math.round(initTy || 0);

    // Coarse step=2 search (stride 4 for wide search, stride 3 for narrow warm-started search)
    let bestDx = baseTx;
    let bestDy = baseTy;
    let bestSad = Infinity;
    const coarseStride = rad > 6 ? 4 : 3;
    for (let dy = baseTy - rad; dy <= baseTy + rad; dy += 2) {
      if (ry + dy < 1 || ry + dy + rh >= h - 1) continue;
      for (let dx = baseTx - rad; dx <= baseTx + rad; dx += 2) {
        if (rx + dx < 1 || rx + dx + rw >= w - 1) continue;
        let sad = 0;
        for (let y = 0; y < rh; y += coarseStride) {
          const r0 = (ry + y) * w + rx;
          const r1 = (ry + y + dy) * w + rx + dx;
          for (let x = 0; x < rw; x += coarseStride) {
            const d = refGray[r0 + x] - curGray[r1 + x];
            sad += d < 0 ? -d : d;
          }
        }
        if (sad < bestSad) {
          bestSad = sad;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    // Refine integer +-2
    let bDx = bestDx;
    let bDy = bestDy;
    bestSad = Infinity;
    for (let dy = bDy - 2; dy <= bDy + 2; dy++) {
      if (ry + dy < 1 || ry + dy + rh >= h - 1) continue;
      for (let dx = bDx - 2; dx <= bDx + 2; dx++) {
        if (rx + dx < 1 || rx + dx + rw >= w - 1) continue;
        let sad = 0;
        for (let y = 0; y < rh; y += 2) {
          const r0 = (ry + y) * w + rx;
          const r1 = (ry + y + dy) * w + rx + dx;
          for (let x = 0; x < rw; x += 2) {
            const d = refGray[r0 + x] - curGray[r1 + x];
            sad += d < 0 ? -d : d;
          }
        }
        if (sad < bestSad) {
          bestSad = sad;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    // Sub-pixel 2-DOF Gauss-Newton / IC-LK (stride 2 for speed, mean-offset normalized)
    let tx = bestDx;
    let ty = bestDy;
    for (let it = 0; it < 6; it++) {
      let sumT = 0;
      let sumI = 0;
      let cnt = 0;
      for (let y = 2; y < rh - 2; y += 2) {
        const r0 = (ry + y) * w + rx;
        for (let x = 2; x < rw - 2; x += 2) {
          sumT += refGray[r0 + x];
          sumI += sampleBilinearGray(curGray, w, h, rx + x + tx, ry + y + ty);
          cnt++;
        }
      }
      const meanDiff = (sumI - sumT) / (cnt || 1);
      let h00 = 0, h01 = 0, h11 = 0, g0 = 0, g1 = 0;
      for (let y = 2; y < rh - 2; y += 2) {
        const r0 = (ry + y) * w + rx;
        for (let x = 2; x < rw - 2; x += 2) {
          const gx = (refGray[r0 + x + 1] - refGray[r0 + x - 1]) * 0.5;
          const gy = (refGray[r0 + x + w] - refGray[r0 + x - w]) * 0.5;
          const iv = sampleBilinearGray(curGray, w, h, rx + x + tx, ry + y + ty);
          const err = (iv - meanDiff) - refGray[r0 + x];
          h00 += gx * gx;
          h01 += gx * gy;
          h11 += gy * gy;
          g0 += gx * err;
          g1 += gy * err;
        }
      }
      const det = h00 * h11 - h01 * h01;
      if (Math.abs(det) < 1e-5) break;
      const dtx = -(h11 * g0 - h01 * g1) / det;
      const dty = -(h00 * g1 - h01 * g0) / det;
      if (!Number.isFinite(dtx) || !Number.isFinite(dty)) break;
      tx += clamp(dtx, -2, 2);
      ty += clamp(dty, -2, 2);
      if (Math.hypot(dtx, dty) < 0.008) break;
    }

    // Aligned NCC quality check
    let sT = 0, sI = 0, sTT = 0, sII = 0, sTI = 0, n = 0;
    for (let y = 2; y < rh - 2; y += 2) {
      const r0 = (ry + y) * w + rx;
      for (let x = 2; x < rw - 2; x += 2) {
        const tv = refGray[r0 + x];
        const iv = sampleBilinearGray(curGray, w, h, rx + x + tx, ry + y + ty);
        sT += tv; sI += iv; sTT += tv * tv; sII += iv * iv; sTI += tv * iv;
        n++;
      }
    }
    const mT = sT / (n || 1);
    const mI = sI / (n || 1);
    const vT = sTT / (n || 1) - mT * mT;
    const vI = sII / (n || 1) - mI * mI;
    const ncc = (vT > 1e-4 && vI > 1e-4) ? (sTI / (n || 1) - mT * mI) / Math.sqrt(vT * vI) : 0;
    return { tx, ty, ncc };
  }

  /**
   * Estimate small handheld barcode tilt (`dx/dy` in `[-0.12, +0.12]`, ~+/-7 deg) in ~0.15 ms
   * by maximizing horizontal gradient variance of the sheared vertical projection.
   */
  function estimateBarTiltSlope(gray, w, h, barBox) {
    const bx = barBox.x;
    const by = barBox.y;
    const bw = barBox.w;
    const bh = barBox.h;
    const yStart = Math.round(bh * 0.15);
    const yEnd = Math.max(yStart, Math.round(bh * 0.85));
    const yMid = (yStart + yEnd) * 0.5;
    if (yEnd - yStart < 4 || bw < 40) return 0;

    let bestSlope = 0;
    let bestScore = -1;
    const prof = new Float32Array(bw);
    for (let si = -6; si <= 6; si++) {
      const slope = si * 0.02;
      for (let x = 0; x < bw; x++) {
        let acc = 0;
        let cnt = 0;
        for (let ry = yStart; ry <= yEnd; ry += 2) {
          const gy = by + ry;
          if (gy < 0 || gy >= h) continue;
          const fx = bx + x + (ry - yMid) * slope;
          const x0 = Math.floor(fx);
          if (x0 < 0 || x0 >= w - 1) continue;
          const t = fx - x0;
          const row = gy * w + x0;
          acc += gray[row] * (1 - t) + gray[row + 1] * t;
          cnt++;
        }
        prof[x] = cnt ? acc / cnt : 128;
      }
      let energy = 0;
      for (let x = 1; x < bw; x++) {
        const d = prof[x] - prof[x - 1];
        energy += d * d;
      }
      if (energy > bestScore) {
        bestScore = energy;
        bestSlope = slope;
      }
    }
    return bestSlope;
  }

  /** Single-frame tilt-deskewed 1D vertically-averaged + Lanczos + 1D RL deconvolution profile. */
  function buildSingleFrame1DRlProfile(gray, w, h, barBox, scale) {
    const s = scale || 3;
    const bx = barBox.x;
    const by = barBox.y;
    const bw = barBox.w;
    const bh = barBox.h;
    const yStart = Math.round(bh * 0.15);
    const yEnd = Math.max(yStart, Math.round(bh * 0.85));
    const yMid = (yStart + yEnd) * 0.5;
    const slope = estimateBarTiltSlope(gray, w, h, barBox);
    const row1d = new Float32Array(bw);
    for (let x = 0; x < bw; x++) {
      let acc = 0;
      let cnt = 0;
      for (let ry = yStart; ry <= yEnd; ry++) {
        const gy = by + ry;
        if (gy < 0 || gy >= h) continue;
        const fx = bx + x + (ry - yMid) * slope;
        const x0 = Math.floor(fx);
        if (x0 < 0 || x0 >= w - 1) continue;
        const t = fx - x0;
        const row = gy * w + x0;
        acc += gray[row] * (1 - t) + gray[row + 1] * t;
        cnt++;
      }
      row1d[x] = cnt ? acc / cnt : 128;
    }
    const up = upsample1DLanczos(row1d, bw, s);
    const stretched = contrastStretchGray(up, 0.02, 0.98).data;
    const deconv = deconv1DRL(stretched, stretched.length, 1, 0.88 * s, 10);
    return contrastStretchGray(deconv, 0.01, 0.99).data;
  }

  /**
   * Fast 1D Barcode-Specific Multi-Frame Fusion (`~4-8 ms` in pure JS):
   * Deskews small handheld roll tilt, splats all aligned scanlines across the burst onto a
   * `scale×` 1D sub-pixel grid using a Gaussian kernel + Lanczos fallback (no sparse-bin holes),
   * runs 8 iterations of 1D Iterative Back-Projection (IBP), and finishes with 1D RL deconvolution.
   */
  function fuse1DBarcodeIbp(alignedFrames, w, h, barBox, scale) {
    const s = scale || 3;
    const bx = barBox.x;
    const by = barBox.y;
    const bw = barBox.w;
    const bh = barBox.h;
    const hw = bw * s;
    const acc = new Float32Array(hw);
    const wAcc = new Float32Array(hw);
    const yStart = Math.round(bh * 0.15);
    const yEnd = Math.max(yStart, Math.round(bh * 0.85));
    const yMid = (yStart + yEnd) * 0.5;
    const slope = estimateBarTiltSlope(alignedFrames[0].gray, w, h, barBox);

    // Build smooth Lanczos fallback from reference frame so uncovered sub-pixel bins never spike
    const refGray = alignedFrames[0].gray;
    const refRow = new Float32Array(bw);
    for (let x = 0; x < bw; x++) {
      let ra = 0;
      let rc = 0;
      for (let ry = yStart; ry <= yEnd; ry++) {
        const gy = by + ry;
        if (gy < 0 || gy >= h) continue;
        const fx = bx + x + (ry - yMid) * slope;
        const x0 = Math.floor(fx);
        if (x0 < 0 || x0 >= w - 1) continue;
        const t = fx - x0;
        const row = gy * w + x0;
        ra += refGray[row] * (1 - t) + refGray[row + 1] * t;
        rc++;
      }
      refRow[x] = rc ? ra / rc : 128;
    }
    const refUp = upsample1DLanczos(refRow, bw, s);

    const rowCount = yEnd - yStart + 1;
    const maxObs = alignedFrames.length * rowCount * bw;
    const obsU = new Float32Array(maxObs);
    const obsV = new Float32Array(maxObs);
    const obsW = new Float32Array(maxObs);
    let obsN = 0;

    const splatSigma = 0.65;
    const splatRad = 2;
    const inv2s2 = 1 / (2 * splatSigma * splatSigma);

    for (let k = 0; k < alignedFrames.length; k++) {
      const f = alignedFrames[k];
      const gray = f.gray;
      const dx = f.tx;
      const dy = f.ty;
      const wt = f.weight || 1;
      for (let ry = yStart; ry <= yEnd; ry++) {
        const cy = Math.round(by + ry + dy);
        if (cy < 0 || cy >= h) continue;
        const shearX = (ry - yMid) * slope;
        const row = cy * w;
        for (let rx = 0; rx < bw; rx++) {
          const cxi = Math.round(bx + rx + dx + shearX);
          if (cxi < 0 || cxi >= w) continue;
          const u = (cxi - dx - shearX - bx + 0.5) * s - 0.5;
          if (u < 0 || u > hw - 1) continue;
          const val = gray[row + cxi];
          obsU[obsN] = u;
          obsV[obsN] = val;
          obsW[obsN] = wt;
          obsN++;
          const u0 = Math.max(0, Math.floor(u - splatRad));
          const u1 = Math.min(hw - 1, Math.ceil(u + splatRad));
          for (let uu = u0; uu <= u1; uu++) {
            const du = uu - u;
            const kk = Math.exp(-(du * du) * inv2s2) * wt;
            acc[uu] += val * kk;
            wAcc[uu] += kk;
          }
        }
      }
    }

    const prof = new Float32Array(hw);
    for (let x = 0; x < hw; x++) prof[x] = wAcc[x] > 1e-5 ? acc[x] / wAcc[x] : refUp[x];

    // 8 iterations of 1D Iterative Back-Projection (IBP)
    const { ker: kPsf, rad: rPsf } = makeGaussianKernel1D(0.8 * s);
    const { ker: kBp, rad: rBp } = makeGaussianKernel1D(0.55 * s);
    const blur = new Float32Array(hw);
    const eAcc = new Float32Array(hw);
    const eW = new Float32Array(hw);
    const delta = new Float32Array(hw);
    const bp = new Float32Array(hw);

    for (let it = 0; it < 8; it++) {
      convolve1DHorizontal(prof, hw, kPsf, rPsf, blur);
      eAcc.fill(0);
      eW.fill(0);
      for (let j = 0; j < obsN; j++) {
        const u = obsU[j];
        const u0 = u | 0;
        const fu = u - u0;
        const u1 = u0 + 1 < hw ? u0 + 1 : hw - 1;
        const sim = blur[u0] * (1 - fu) + blur[u1] * fu;
        const diff = clamp(obsV[j] - sim, -25, 25);
        const wt = obsW[j];
        eAcc[u0] += diff * (1 - fu) * wt;
        eW[u0] += (1 - fu) * wt;
        eAcc[u1] += diff * fu * wt;
        eW[u1] += fu * wt;
      }
      for (let x = 0; x < hw; x++) delta[x] = eW[x] > 1e-5 ? eAcc[x] / eW[x] : 0;
      convolve1DHorizontal(delta, hw, kBp, rBp, bp);
      for (let x = 0; x < hw; x++) prof[x] = clamp(prof[x] + 0.5 * bp[x], 0, 255);
    }

    const stretched = contrastStretchGray(prof, 0.02, 0.98).data;
    const rl = deconv1DRL(stretched, hw, 1, 0.88 * s, 10);
    return contrastStretchGray(rl, 0.01, 0.99).data;
  }

  function gaussianBlur2D(src, w, h, sigma) {
    const { ker, rad } = makeGaussianKernel1D(sigma);
    const tmp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -rad; i <= rad; i++) {
          let xx = x + i;
          if (xx < 0) xx = 0;
          else if (xx >= w) xx = w - 1;
          s += src[row + xx] * ker[i + rad];
        }
        tmp[row + x] = s;
      }
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -rad; i <= rad; i++) {
          let yy = y + i;
          if (yy < 0) yy = 0;
          else if (yy >= h) yy = h - 1;
          s += tmp[yy * w + x] * ker[i + rad];
        }
        out[y * w + x] = s;
      }
    }
    return out;
  }

  function blurRowsHorizontal(src, w, h, ker, rad, dst) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let i = -rad; i <= rad; i++) {
          let xx = x + i;
          if (xx < 0) xx = 0;
          else if (xx >= w) xx = w - 1;
          s += src[row + xx] * ker[i + rad];
        }
        dst[row + x] = s;
      }
    }
  }

  /**
   * Fast 2D Barcode MFSR (`2×` Shift-and-Add + 3× IBP + 1D RL, ~12-20 ms in pure JS).
   * Preserves multiple independent scanlines for zxing-wasm multi-line voting while avoiding
   * expensive per-pixel `Math.exp` and redundant vertical PSF convolutions.
   */
  function fuse2DBarcodeIbp(alignedFrames, w, h, barBox, scale) {
    const s = scale || 2;
    const bx = barBox.x;
    const bw = barBox.w;
    // Focus on central barcode height (<= 28 LR rows -> <= 56 HR rows) for peak speed
    const bh = Math.min(barBox.h, 28);
    const by = barBox.y + Math.floor((barBox.h - bh) * 0.5);
    const hw = bw * s;
    const hh = bh * s;
    const nHr = hw * hh;
    const acc = new Float32Array(nHr);
    const wAcc = new Float32Array(nHr);

    // Reference upsample fallback (fast bilinear; exact splats overwrite ~98% of bins)
    const refGray = alignedFrames[0].gray;
    const refUp = new Float32Array(nHr);
    for (let v = 0; v < hh; v++) {
      const sy = clamp(by + (v + 0.5) / s - 0.5, 0, h - 1);
      const hrow = v * hw;
      for (let u = 0; u < hw; u++) {
        const sx = clamp(bx + (u + 0.5) / s - 0.5, 0, w - 1);
        refUp[hrow + u] = sampleBilinearGray(refGray, w, h, sx, sy);
      }
    }

    // Fast tent splatting (radius 1.45 HR px, zero Math.exp calls — ~10x faster than 5x5 Gaussian)
    const invRad = 1 / 1.45;
    for (let k = 0; k < alignedFrames.length; k++) {
      const f = alignedFrames[k];
      const gray = f.gray;
      const dx = f.tx;
      const dy = f.ty;
      const wt = f.weight || 1;
      const x0 = Math.max(0, Math.floor(bx + dx - 1));
      const x1 = Math.min(w - 1, Math.ceil(bx + bw + dx + 1));
      const y0 = Math.max(0, Math.floor(by + dy - 1));
      const y1 = Math.min(h - 1, Math.ceil(by + bh + dy + 1));
      for (let cy = y0; cy <= y1; cy++) {
        const v = (cy - dy - by + 0.5) * s - 0.5;
        if (v < -1.45 || v > hh - 1 + 1.45) continue;
        const v0 = Math.max(0, Math.floor(v - 1.45));
        const v1 = Math.min(hh - 1, Math.ceil(v + 1.45));
        const row = cy * w;
        for (let cx = x0; cx <= x1; cx++) {
          const u = (cx - dx - bx + 0.5) * s - 0.5;
          if (u < -1.45 || u > hw - 1 + 1.45) continue;
          const val = gray[row + cx];
          const u0 = Math.max(0, Math.floor(u - 1.45));
          const u1 = Math.min(hw - 1, Math.ceil(u + 1.45));
          for (let vv = v0; vv <= v1; vv++) {
            const wy = 1 - Math.abs(vv - v) * invRad;
            if (wy <= 0) continue;
            const wyW = wy * wt;
            const hrow = vv * hw;
            for (let uu = u0; uu <= u1; uu++) {
              const wx = 1 - Math.abs(uu - u) * invRad;
              if (wx <= 0) continue;
              const kk = wx * wyW;
              acc[hrow + uu] += val * kk;
              wAcc[hrow + uu] += kk;
            }
          }
        }
      }
    }

    const hr = new Float32Array(nHr);
    for (let i = 0; i < nHr; i++) hr[i] = wAcc[i] > 1e-5 ? acc[i] / wAcc[i] : refUp[i];

    // 3x Iterative Back-Projection with fast 1D horizontal PSF (barcode detail is strictly horizontal)
    const { ker: kPsf, rad: rPsf } = makeGaussianKernel1D(0.85 * s);
    const { ker: kBp, rad: rBp } = makeGaussianKernel1D(0.60 * s);
    const blurred = new Float32Array(nHr);
    const errAcc = new Float32Array(nHr);
    const errW = new Float32Array(nHr);
    const delta = new Float32Array(nHr);
    const bp = new Float32Array(nHr);

    for (let it = 0; it < 3; it++) {
      blurRowsHorizontal(hr, hw, hh, kPsf, rPsf, blurred);
      errAcc.fill(0);
      errW.fill(0);
      for (let k = 0; k < alignedFrames.length; k++) {
        const f = alignedFrames[k];
        const gray = f.gray;
        const dx = f.tx;
        const dy = f.ty;
        const wt = f.weight || 1;
        for (let ly = 0; ly < bh; ly++) {
          const cyi = Math.round(by + ly + dy);
          if (cyi < 0 || cyi >= h) continue;
          const v = (cyi - dy - by + 0.5) * s - 0.5;
          if (v < 0 || v > hh - 1) continue;
          const v0 = v | 0;
          const fv = v - v0;
          const v1 = v0 + 1 < hh ? v0 + 1 : hh - 1;
          const r0 = v0 * hw;
          const r1 = v1 * hw;
          const wy0 = (1 - fv) * wt;
          const wy1 = fv * wt;
          const row = cyi * w;
          for (let lx = 0; lx < bw; lx++) {
            const cxi = Math.round(bx + lx + dx);
            if (cxi < 0 || cxi >= w) continue;
            const u = (cxi - dx - bx + 0.5) * s - 0.5;
            if (u < 0 || u > hw - 1) continue;
            const u0 = u | 0;
            const fu = u - u0;
            const u1 = u0 + 1 < hw ? u0 + 1 : hw - 1;
            const sim =
              (blurred[r0 + u0] * (1 - fu) + blurred[r0 + u1] * fu) * (1 - fv) +
              (blurred[r1 + u0] * (1 - fu) + blurred[r1 + u1] * fu) * fv;
            const diff = clamp(gray[row + cxi] - sim, -25, 25);
            const w00 = (1 - fu) * wy0;
            const w10 = fu * wy0;
            const w01 = (1 - fu) * wy1;
            const w11 = fu * wy1;
            errAcc[r0 + u0] += diff * w00; errW[r0 + u0] += w00;
            errAcc[r0 + u1] += diff * w10; errW[r0 + u1] += w10;
            errAcc[r1 + u0] += diff * w01; errW[r1 + u0] += w01;
            errAcc[r1 + u1] += diff * w11; errW[r1 + u1] += w11;
          }
        }
      }
      for (let i = 0; i < nHr; i++) delta[i] = errW[i] > 1e-5 ? errAcc[i] / errW[i] : 0;
      blurRowsHorizontal(delta, hw, hh, kBp, rBp, bp);
      for (let i = 0; i < nHr; i++) hr[i] = clamp(hr[i] + 0.48 * bp[i], 0, 255);
    }

    const stretched = contrastStretchGray(hr, 0.02, 0.98).data;
    const rl = deconv1DRL(stretched, hw, hh, 0.88 * s, 10);
    return { data: contrastStretchGray(rl, 0.01, 0.99).data, width: hw, height: hh };
  }

  /**
   * Persistent rolling-burst MFSR session held inside the scanner worker (or main-thread scanner).
   * Buffers up to `maxFrames` (default 8) steady grayscale ROI frames, gates out fast pans and
   * sudden blur frames, and produces super-resolved 1D-IBP (3×) and 2D-IBP (2×) candidates.
   */
  function createRoiMfsrSession(options) {
    const opts = options || {};
    const maxFrames = Math.max(4, Math.min(12, opts.maxFrames || 8));
    const minFrames = Math.max(3, Math.min(maxFrames, opts.minFrames || 4));
    const maxStepPx = opts.maxStepPx || 10;
    const minStepNcc = opts.minStepNcc || 0.72;
    const minBurstNcc = opts.minBurstNcc || 0.82;

    let ring = [];
    let roiSig = '';

    function reset() {
      ring = [];
      roiSig = '';
    }

    function pushFrame(entry) {
      const { gray, w, h, rx, ry, cand, cands } = entry;
      const candList = Array.isArray(cands) && cands.length ? cands.slice(0, 2) : (cand ? [cand] : []);
      const primaryCand = cand || candList[0] || null;
      const sig = `${w}x${h}@${Math.round((rx || 0) / 4)},${Math.round((ry || 0) / 4)}`;
      if (roiSig && roiSig !== sig) {
        ring = [];
      }
      roiSig = sig;

      const sharp = primaryCand && primaryCand.barBox
        ? measurePatchSharpness(gray, w, h, primaryCand.barBox)
        : measurePatchSharpness(gray, w, h, { x: Math.round(w * 0.15), y: Math.round(h * 0.15), w: Math.round(w * 0.7), h: Math.round(h * 0.7) });

      let cumTx = 0;
      let cumTy = 0;
      if (ring.length > 0) {
        const prev = ring[ring.length - 1];
        const gateBox = (primaryCand && primaryCand.regBox) || (prev.cand && prev.cand.regBox) || {
          x: Math.round(w * 0.15),
          y: Math.round(h * 0.15),
          w: Math.min(360, Math.round(w * 0.7)),
          h: Math.min(160, Math.round(h * 0.7)),
        };
        const step = registerFrameToRef(prev.gray, gray, w, h, gateBox, Math.min(14, Math.ceil(maxStepPx + 4)), 0, 0);
        const shiftMag = Math.hypot(step.tx, step.ty);
        if (shiftMag > maxStepPx || step.ncc < minStepNcc) {
          // Fast pan or slab changed -> flush stale burst so Slab A never ghosts onto Slab B
          ring = [{ gray, w, h, rx, ry, cand: primaryCand, cands: candList, sharp, cumTx: 0, cumTy: 0 }];
          return { buffered: ring.length, resetReason: shiftMag > maxStepPx ? 'motion' : 'scene', shiftMag };
        }
        // Reject sudden momentary blur frames without resetting a good steady burst
        let sumSharp = 0;
        for (let i = 0; i < ring.length; i++) sumSharp += ring[i].sharp;
        const avgSharp = sumSharp / ring.length;
        if (avgSharp > 2 && sharp < avgSharp * 0.55) {
          return { buffered: ring.length, skippedBlur: true, shiftMag };
        }
        cumTx = prev.cumTx + step.tx;
        cumTy = prev.cumTy + step.ty;
      }

      ring.push({ gray, w, h, rx, ry, cand: primaryCand, cands: candList, sharp, cumTx, cumTy });
      if (ring.length > maxFrames) ring.shift();
      return { buffered: ring.length, skippedBlur: false };
    }

    function buildAlignedBurst(refCand, candIndex) {
      if (ring.length < minFrames) return null;
      const cIdx = candIndex || 0;
      // Pick the sharpest frame in the ring that has a valid barcode candidate as reference
      let refIdx = ring.length - 1;
      let bestSharp = -1;
      for (let i = 0; i < ring.length; i++) {
        const c = (ring[i].cands && ring[i].cands[cIdx]) || (cIdx === 0 ? (ring[i].cand || refCand) : null);
        if (c && ring[i].sharp > bestSharp) {
          bestSharp = ring[i].sharp;
          refIdx = i;
        }
      }
      const ref = ring[refIdx];
      const cand = (ref.cands && ref.cands[cIdx]) || (cIdx === 0 ? (ref.cand || refCand) : null);
      if (!cand || !cand.barBox || !cand.regBox) return null;

      const aligned = [{ gray: ref.gray, tx: 0, ty: 0, ncc: 1, weight: 1 }];
      for (let i = 0; i < ring.length; i++) {
        if (i === refIdx) continue;
        const f = ring[i];
        const guessTx = f.cumTx - ref.cumTx;
        const guessTy = f.cumTy - ref.cumTy;
        // Warm-started narrow search (rad=8) tolerates small drift while staying ~7x faster than cold rad=22
        const al = registerFrameToRef(ref.gray, f.gray, ref.w, ref.h, cand.regBox, 8, guessTx, guessTy);
        if (al.ncc >= minBurstNcc && Math.hypot(al.tx, al.ty) <= 28) {
          const sw = bestSharp > 0 ? clamp(f.sharp / bestSharp, 0.25, 1) : 1;
          aligned.push({ gray: f.gray, tx: al.tx, ty: al.ty, ncc: al.ncc, weight: sw * sw });
        }
      }
      if (aligned.length < minFrames) return null;
      return { ref, cand, aligned };
    }

    return {
      reset,
      pushFrame,
      buildAlignedBurst,
      size: () => ring.length,
      maxFrames,
      minFrames,
    };
  }

  return {
    rgbaToGrayLuma,
    contrastStretchGray,
    deconv1DRL,
    upsample1DLanczos,
    upsample2DLanczos,
    toPaddedBarcodeImageData,
    profile1DToImageData,
    locateBarcodePatchInRoi,
    measurePatchSharpness,
    registerFrameToRef,
    buildSingleFrame1DRlProfile,
    fuse1DBarcodeIbp,
    fuse2DBarcodeIbp,
    createRoiMfsrSession,
  };
}

const defaultMfsr = createMfsrEngine();

export const rgbaToGrayLuma = defaultMfsr.rgbaToGrayLuma;
export const contrastStretchGray = defaultMfsr.contrastStretchGray;
export const deconv1DRL = defaultMfsr.deconv1DRL;
export const locateBarcodePatchInRoi = defaultMfsr.locateBarcodePatchInRoi;
export const createRoiMfsrSession = defaultMfsr.createRoiMfsrSession;
export const buildSingleFrame1DRlProfile = defaultMfsr.buildSingleFrame1DRlProfile;
export const fuse1DBarcodeIbp = defaultMfsr.fuse1DBarcodeIbp;
export const fuse2DBarcodeIbp = defaultMfsr.fuse2DBarcodeIbp;
export const profile1DToImageData = defaultMfsr.profile1DToImageData;
export const toPaddedBarcodeImageData = defaultMfsr.toPaddedBarcodeImageData;
