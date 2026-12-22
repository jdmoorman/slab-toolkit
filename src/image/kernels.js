/**
 * Self-contained RGBA pixel preprocessing kernels factory.
 * Serialized into the persistent Blob Web Worker via `.toString()` so main-thread fallback
 * and off-thread worker paths share one bit-exact implementation with zero code drift.
 */
export function createImageKernels(drawRegion) {
  const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;
  const GRAY_PACK32 = new Uint32Array(256);
  for (let i = 0; i < 256; i++) GRAY_PACK32[i] = (0xFF000000 | (i << 16) | (i << 8) | i) >>> 0;

  /** Crop region r (source pixels) scaled by `scale` -> ImageData. `sharp` uses a Lanczos-3 resample (crisper bars). */
  function grab(src, r, scale, sharp = false) {
    let w = Math.max(1, Math.round(r.w * scale));
    let h = Math.max(1, Math.round(r.h * scale));
    const maxPx = 6e6; // stay well inside iOS canvas limits
    if (w * h > maxPx) {
      const k = Math.sqrt(maxPx / (w * h));
      w = Math.round(w * k);
      h = Math.round(h * k);
    }
    if (sharp) {
      const sx = Math.max(0, Math.floor(r.x));
      const sy = Math.max(0, Math.floor(r.y));
      const sw = Math.max(1, Math.min(Math.round(r.w), (src.naturalWidth || src.width) - sx));
      const sh = Math.max(1, Math.min(Math.round(r.h), (src.naturalHeight || src.height) - sy));
      return lanczosGray(drawRegion(src, sx, sy, sw, sh, sw, sh, false), w, h);
    }
    return drawRegion(src, r.x, r.y, r.w, r.h, w, h, true);
  }

  /** Separable Lanczos-3 resize of an RGBA ImageData to a grayscale ImageData of size w x h. */
  function lanczosGray(img, w, h) {
    const { width: sw, height: sh, data } = img;
    const gray = new Float32Array(sw * sh);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
      gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    }
    const kernel = (x) => {
      if (x === 0) return 1;
      if (x <= -3 || x >= 3) return 0;
      const px = Math.PI * x;
      return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
    };
    const weights = (srcLen, dstLen) => {
      const ratio = srcLen / dstLen;
      const support = 3 * Math.max(1, ratio);
      const fscale = Math.max(1, ratio);
      const idx = new Int32Array(dstLen);
      const off = new Int32Array(dstLen);
      const lens = new Int32Array(dstLen);
      const maxTaps = Math.min(srcLen, Math.ceil(2 * support) + 2);
      const wts = new Float32Array(dstLen * maxTaps);
      let cursor = 0;
      for (let d = 0; d < dstLen; d++) {
        const center = (d + 0.5) * ratio - 0.5;
        const lo = Math.max(0, Math.ceil(center - support));
        const hi = Math.min(srcLen - 1, Math.floor(center + support));
        const len = hi - lo + 1;
        let sum = 0;
        for (let k = 0; k < len; k++) {
          const v = kernel((lo + k - center) / fscale);
          wts[cursor + k] = v;
          sum += v;
        }
        const inv = 1 / (sum || 1);
        for (let k = 0; k < len; k++) wts[cursor + k] *= inv;
        idx[d] = lo;
        off[d] = cursor;
        lens[d] = len;
        cursor += len;
      }
      return { idx, off, lens, wts };
    };
    const hx = weights(sw, w);
    const hIdx = hx.idx;
    const hOff = hx.off;
    const hLen = hx.lens;
    const hWts = hx.wts;
    const tmp = new Float32Array(w * sh);
    for (let y = 0; y < sh; y++) {
      const row = y * sw;
      const dstRow = y * w;
      for (let x = 0; x < w; x++) {
        const gi = row + hIdx[x];
        const wo = hOff[x];
        const count = hLen[x];
        if (count === 6) {
          tmp[dstRow + x] = 0
            + gray[gi] * hWts[wo]
            + gray[gi + 1] * hWts[wo + 1]
            + gray[gi + 2] * hWts[wo + 2]
            + gray[gi + 3] * hWts[wo + 3]
            + gray[gi + 4] * hWts[wo + 4]
            + gray[gi + 5] * hWts[wo + 5];
        } else {
          let acc = 0;
          for (let k = 0; k < count; k++) acc += gray[gi + k] * hWts[wo + k];
          tmp[dstRow + x] = acc;
        }
      }
    }
    const vy = weights(sh, h);
    const vIdx = vy.idx;
    const vOff = vy.off;
    const vLen = vy.lens;
    const vWts = vy.wts;
    const out = new ImageData(w, h);
    const rowAcc = new Float64Array(w);
    const o32 = IS_LITTLE_ENDIAN ? new Uint32Array(out.data.buffer) : null;
    const o = out.data;
    for (let y = 0; y < h; y++) {
      const lo = vIdx[y];
      const wo = vOff[y];
      const count = vLen[y];
      const wk0 = vWts[wo];
      const s0 = lo * w;
      for (let x = 0; x < w; x++) rowAcc[x] = 0 + tmp[s0 + x] * wk0;
      for (let k = 1; k < count; k++) {
        const wk = vWts[wo + k];
        const sk = (lo + k) * w;
        for (let x = 0; x < w; x++) rowAcc[x] += tmp[sk + x] * wk;
      }
      if (o32) {
        const dstRow = y * w;
        for (let x = 0; x < w; x++) {
          const acc = rowAcc[x];
          let u;
          if (acc <= 0) u = 0;
          else if (acc >= 255) u = 255;
          else {
            const f = acc | 0;
            const frac = acc - f;
            u = frac < 0.5 ? f : frac > 0.5 ? f + 1 : f + (f & 1);
          }
          o32[dstRow + x] = GRAY_PACK32[u];
        }
      } else {
        let j = y * w * 4;
        for (let x = 0; x < w; x++, j += 4) {
          const acc = rowAcc[x];
          const v = acc < 0 ? 0 : acc > 255 ? 255 : acc;
          o[j] = o[j + 1] = o[j + 2] = v;
          o[j + 3] = 255;
        }
      }
    }
    out._isGray = true;
    return out;
  }

  /** Locate the red PSA label border in the top 60% of the photo (on a downscaled copy). */
  function findLabel(src, W, H) {
    const SW = 480;
    const k = SW / W;
    const SH = Math.max(1, Math.round(H * 0.6 * k));
    const d = drawRegion(src, 0, 0, W, H * 0.6, SW, SH, false).data;
    const isRed = (i) => d[i] > 140 && d[i] - d[i + 1] > 70 && d[i] - d[i + 2] > 60;
    const thr = SW * 0.12;
    let top = -1;
    let bottom = -1;
    for (let y = 0; y < SH; y++) {
      let c = 0;
      for (let x = 0, i = y * SW * 4; x < SW; x++, i += 4) if (isRed(i)) c++;
      if (c > thr) {
        if (top < 0) top = y;
        bottom = y;
      }
    }
    if (top < 0 || bottom - top < SH * 0.05) return null;
    let left = SW;
    let right = 0;
    for (let y = top; y <= bottom; y++) {
      for (let x = 0, i = y * SW * 4; x < SW; x++, i += 4) {
        if (isRed(i)) {
          if (x < left) left = x;
          if (x > right) right = x;
        }
      }
    }
    const pad = (bottom - top) * 0.1;
    const x0 = Math.max(0, Math.floor((left - pad) / k));
    const y0 = Math.max(0, Math.floor((top - pad) / k));
    const x1 = Math.min(W, Math.ceil((right + 1 + pad) / k));
    const y1 = Math.min(H, Math.ceil((bottom + 1 + pad) / k));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  const INV_GAMMA_LUTS = new Map();
  function invGamma(imgData, exp) {
    let entry = INV_GAMMA_LUTS.get(exp);
    if (!entry) {
      const lut = new Uint8Array(256);
      const lut32 = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        const v = Math.round((1 - (i / 255) ** exp) * 255);
        lut[i] = v;
        lut32[i] = GRAY_PACK32[v];
      }
      entry = { lut, lut32 };
      INV_GAMMA_LUTS.set(exp, entry);
    }
    const { lut, lut32 } = entry;
    const src = imgData.data;
    const out = new ImageData(imgData.width, imgData.height);
    if (IS_LITTLE_ENDIAN && (src.byteOffset & 3) === 0 && (src.byteLength & 3) === 0) {
      const d32 = new Uint32Array(out.data.buffer);
      const n = d32.length;
      if (imgData._isGray) {
        const s32 = new Uint32Array(src.buffer, src.byteOffset, n);
        for (let p = 0; p < n; p++) d32[p] = lut32[s32[p] & 0xFF];
      } else {
        for (let p = 0, i = 0; p < n; p++, i += 4) {
          d32[p] = lut32[(src[i] * 77 + src[i + 1] * 150 + src[i + 2] * 29) >> 8];
        }
      }
    } else {
      const dst = out.data;
      for (let i = 0; i < src.length; i += 4) {
        const luma = imgData._isGray ? src[i] : ((src[i] * 77 + src[i + 1] * 150 + src[i + 2] * 29) >> 8);
        const v = lut[luma];
        dst[i] = dst[i + 1] = dst[i + 2] = v;
        dst[i + 3] = 255;
      }
    }
    out._isGray = true;
    return out;
  }

  function unsharp(imgData, amount = 1.5) {
    const { width: w, height: h, data: s } = imgData;
    const n = w * h;
    const g = new Uint8Array(n);
    if (imgData._isGray) {
      if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
        const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
        for (let i = 0; i < n; i++) g[i] = s32[i] & 0xFF;
      } else {
        for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = s[j];
      }
    } else {
      for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (s[j] * 77 + s[j + 1] * 150 + s[j + 2] * 29) >> 8;
    }
    const out = new ImageData(w, h);
    const d32 = IS_LITTLE_ENDIAN ? new Uint32Array(out.data.buffer) : null;
    const d = out.data;
    const wm1 = w - 1;
    const hm1 = h - 1;
    for (let y = 0; y < h; y++) {
      const ymW = (y > 0 ? y - 1 : 0) * w;
      const yW = y * w;
      const ypW = (y < hm1 ? y + 1 : hm1) * w;
      if (d32) {
        {
          const xp = wm1 > 0 ? 1 : 0;
          const cur = g[yW];
          const blur = (
            g[ymW] + 2 * g[ymW] + g[ymW + xp]
            + 2 * cur + 4 * cur + 2 * g[yW + xp]
            + g[ypW] + 2 * g[ypW] + g[ypW + xp]
          ) * 0.0625;
          let v = Math.round(cur + amount * (cur - blur));
          if (v < 0) v = 0;
          else if (v > 255) v = 255;
          d32[yW] = GRAY_PACK32[v];
        }
        for (let x = 1; x < wm1; x++) {
          const cur = g[yW + x];
          const blur = (
            g[ymW + x - 1] + 2 * g[ymW + x] + g[ymW + x + 1]
            + 2 * g[yW + x - 1] + 4 * cur + 2 * g[yW + x + 1]
            + g[ypW + x - 1] + 2 * g[ypW + x] + g[ypW + x + 1]
          ) * 0.0625;
          let v = Math.round(cur + amount * (cur - blur));
          if (v < 0) v = 0;
          else if (v > 255) v = 255;
          d32[yW + x] = GRAY_PACK32[v];
        }
        if (wm1 > 0) {
          const xm = wm1 - 1;
          const cur = g[yW + wm1];
          const blur = (
            g[ymW + xm] + 2 * g[ymW + wm1] + g[ymW + wm1]
            + 2 * g[yW + xm] + 4 * cur + 2 * cur
            + g[ypW + xm] + 2 * g[ypW + wm1] + g[ypW + wm1]
          ) * 0.0625;
          let v = Math.round(cur + amount * (cur - blur));
          if (v < 0) v = 0;
          else if (v > 255) v = 255;
          d32[yW + wm1] = GRAY_PACK32[v];
        }
      } else {
        for (let x = 0; x < w; x++) {
          const xm = x > 0 ? x - 1 : 0;
          const xp = x < wm1 ? x + 1 : wm1;
          const idx = yW + x;
          const blur = (
            g[ymW + xm] + 2 * g[ymW + x] + g[ymW + xp]
            + 2 * g[yW + xm] + 4 * g[idx] + 2 * g[yW + xp]
            + g[ypW + xm] + 2 * g[ypW + x] + g[ypW + xp]
          ) * 0.0625;
          const v = Math.max(0, Math.min(255, Math.round(g[idx] + amount * (g[idx] - blur))));
          const j = idx * 4;
          d[j] = d[j + 1] = d[j + 2] = v;
          d[j + 3] = 255;
        }
      }
    }
    out._isGray = true;
    return out;
  }

  /** Extract the red channel as grayscale so bright red PSA borders turn white and restore barcode quiet zones. */
  function redChannel(imgData) {
    const { width: w, height: h, data: s } = imgData;
    const out = new ImageData(w, h);
    if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
      const n = w * h;
      const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
      const d32 = new Uint32Array(out.data.buffer);
      for (let p = 0; p < n; p++) d32[p] = GRAY_PACK32[s32[p] & 0xFF];
    } else {
      const d = out.data;
      for (let i = 0; i < s.length; i += 4) {
        const v = s[i];
        d[i] = d[i + 1] = d[i + 2] = v;
        d[i + 3] = 255;
      }
    }
    out._isGray = true;
    return out;
  }

  /** Horizontal unsharp + vertical smoothing (radius `vRad`) tailored for low-res / noisy 1D vertical barcodes. */
  function unsharp1D(imgData, amount = 2, useRed = false, vRad = 1) {
    const { width: w, height: h, data: s } = imgData;
    const n = w * h;
    const g = new Uint8Array(n);
    if (useRed || imgData._isGray) {
      if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
        const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
        for (let i = 0; i < n; i++) g[i] = s32[i] & 0xFF;
      } else {
        for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = s[j];
      }
    } else {
      for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (s[j] * 77 + s[j + 1] * 150 + s[j + 2] * 29) >> 8;
    }
    const out = new ImageData(w, h);
    const d32 = IS_LITTLE_ENDIAN ? new Uint32Array(out.data.buffer) : null;
    const d = out.data;
    const row = new Float32Array(w);
    const wm1 = w - 1;
    const hm1 = h - 1;
    const emitRow = (yW) => {
      if (d32) {
        {
          const cur = row[0];
          const xp = wm1 > 0 ? 1 : 0;
          const blur = (cur + 2 * cur + row[xp]) * 0.25;
          let v = Math.round(cur + amount * (cur - blur));
          if (v < 0) v = 0;
          else if (v > 255) v = 255;
          d32[yW] = GRAY_PACK32[v];
        }
        for (let x = 1; x < wm1; x++) {
          const cur = row[x];
          const blur = (row[x - 1] + 2 * cur + row[x + 1]) * 0.25;
          let v = Math.round(cur + amount * (cur - blur));
          if (v < 0) v = 0;
          else if (v > 255) v = 255;
          d32[yW + x] = GRAY_PACK32[v];
        }
        if (wm1 > 0) {
          const cur = row[wm1];
          const blur = (row[wm1 - 1] + 2 * cur + cur) * 0.25;
          let v = Math.round(cur + amount * (cur - blur));
          if (v < 0) v = 0;
          else if (v > 255) v = 255;
          d32[yW + wm1] = GRAY_PACK32[v];
        }
      } else {
        for (let x = 0; x < w; x++) {
          const xm = x > 0 ? x - 1 : 0;
          const xp = x < wm1 ? x + 1 : wm1;
          const cur = row[x];
          const blur = (row[xm] + 2 * cur + row[xp]) * 0.25;
          const v = Math.max(0, Math.min(255, Math.round(cur + amount * (cur - blur))));
          const j = (yW + x) * 4;
          d[j] = d[j + 1] = d[j + 2] = v;
          d[j + 3] = 255;
        }
      }
    };

    if (vRad <= 1) {
      for (let y = 0; y < h; y++) {
        const ymW = (y > 0 ? y - 1 : 0) * w;
        const yW = y * w;
        const ypW = (y < hm1 ? y + 1 : hm1) * w;
        for (let x = 0; x < w; x++) {
          row[x] = (g[ymW + x] + 2 * g[yW + x] + g[ypW + x]) * 0.25;
        }
        emitRow(yW);
      }
    } else {
      const colSum = new Int32Array(w);
      let y0 = 0;
      let y1 = vRad < hm1 ? vRad : hm1;
      for (let yy = 0; yy <= y1; yy++) {
        const off = yy * w;
        for (let x = 0; x < w; x++) colSum[x] += g[off + x];
      }
      for (let y = 0; y < h; y++) {
        if (y > 0) {
          const ny0 = y - vRad > 0 ? y - vRad : 0;
          const ny1 = y + vRad < hm1 ? y + vRad : hm1;
          if (ny0 > y0) {
            const off = y0 * w;
            for (let x = 0; x < w; x++) colSum[x] -= g[off + x];
          }
          if (ny1 > y1) {
            const off = ny1 * w;
            for (let x = 0; x < w; x++) colSum[x] += g[off + x];
          }
          y0 = ny0;
          y1 = ny1;
        }
        const inv = 1 / (y1 - y0 + 1);
        for (let x = 0; x < w; x++) row[x] = colSum[x] * inv;
        emitRow(y * w);
      }
    }
    out._isGray = true;
    return out;
  }

  /**
   * CGC black-label slabs place their 10-digit Code 128 barcode ~5px from the solid black left frame,
   * which violates Code 128's quiet-zone requirement. Crop just inside the bright silver/white label
   * interior and pad clean white quiet zones on both sides.
   */
  function cgcQuietZoneCrop(topImg) {
    const { width: W, height: H, data: s } = topImg;
    let bestY0 = -1;
    let bestY1 = -1;
    const leftEdges = [];
    for (let y = Math.round(H * 0.15); y < H; y += 2) {
      let darkRun = 0;
      let brightRun = 0;
      let leftEdge = -1;
      let brightCount = 0;
      for (let x = Math.round(W * 0.04); x < Math.round(W * 0.85); x++) {
        const i = (y * W + x) * 4;
        const lum = (s[i] * 77 + s[i + 1] * 150 + s[i + 2] * 29) >> 8;
        if (lum > 130) brightCount++;
        if (leftEdge < 0) {
          if (lum < 90) {
            darkRun++;
            brightRun = 0;
          } else if (lum > 135 && darkRun >= 4) {
            brightRun++;
            if (brightRun >= 4) leftEdge = x - brightRun + 1;
          } else if (brightRun === 0) {
            darkRun = 0;
          }
        }
      }
      if (leftEdge >= 0 && brightCount > W * 0.25) {
        if (bestY0 < 0) bestY0 = y;
        bestY1 = y;
        leftEdges.push(leftEdge);
      }
    }
    if (leftEdges.length < 6) return null;
    leftEdges.sort((a, b) => a - b);
    const x0 = leftEdges[Math.floor(leftEdges.length * 0.75)] + 2;
    const x1 = Math.min(W, Math.round(x0 + W * 0.65));
    const y0 = Math.max(0, bestY0 - 6);
    const y1 = Math.min(H, bestY1 + 10);
    const sw = x1 - x0;
    const sh = y1 - y0;
    if (sw < 60 || sh < 20) return null;
    const pad = 48;
    const dw = sw + pad * 2;
    const out = new ImageData(dw, sh);
    out.data.fill(255);
    for (let y = 0; y < sh; y++) {
      const srcOff = ((y0 + y) * W + x0) * 4;
      out.data.set(s.subarray(srcOff, srcOff + sw * 4), (y * dw + pad) * 4);
    }
    return out;
  }

  return {
    grab,
    lanczosGray,
    findLabel,
    invGamma,
    unsharp,
    redChannel,
    unsharp1D,
    cgcQuietZoneCrop,
  };
}

// Pure standalone exports for direct unit testing (pixel-only transforms require no canvas/drawRegion).
const pureKernels = createImageKernels(() => {
  throw new Error('drawRegion is required for grab/findLabel');
});

export const {
  lanczosGray,
  invGamma,
  unsharp,
  redChannel,
  unsharp1D,
  cgcQuietZoneCrop,
} = pureKernels;
