/**
 * Pure-JS multi-slab barcode/QR detection & enhancement engine.
 * Reuses `createImageKernels` from `src/image/kernels.js`, grader/cert parsing from
 * `src/scanner/graders.js` + `src/config.js`, and WASM/worker infra from `src/barcode/worker.js`.
 *
 * `createMultiSlabScannerRaw` is self-contained and worker-serializable via `.toString()`
 * so main-thread fallback and off-thread Blob Web Worker paths stay bit-exact.
 */
import {
  ACE_CERT_URL_RE,
  CGC_CERT_URL_RE,
  PSA_CERT_URL_RE,
  TAG_CERT_URL_RE,
  WORKER_INIT_TIMEOUT_MS,
  WORKER_JOB_TIMEOUT_MS,
  log,
  parseBarcode,
  warn,
} from '../config.js';
import { createImageKernels } from '../image/kernels.js';
import {
  drawRegionMainThread,
  getDecoder,
  loadWasm,
  loadZxingJs,
  releaseWorkCanvas,
  yieldDecode,
} from '../barcode/worker.js';
import {
  ALL_SCANNER_GRADERS,
  BGS_CERT_URL_RE,
  SCANNER_GRADER_MAP,
  SGC_CERT_URL_RE,
  parseScannerBarcode,
} from './graders.js';
import { createMfsrEngine } from './mfsr.js';

export const MULTI_SLAB_ZX_OPTIONS = /* @__PURE__ */ Object.freeze({
  formats: ['Code128', 'ITF', 'Code39', 'QRCode'],
  tryHarder: true,
  tryRotate: false,
  tryInvert: false,
  tryDownscale: false,
  maxNumberOfSymbols: 32,
});

/**
 * Shared normalized live-viewfinder target region (wide centered horizontal strip for 1-2 slab labels).
 * Used identically by the viewfinder reticle overlay and Pass 0 deep ROI decoder.
 */
export const LIVE_TARGET_ROI = /* @__PURE__ */ Object.freeze({
  x: 0.14,
  y: 0.32,
  w: 0.72,
  h: 0.36,
});

/**
 * Compute a horizontally centered, upper-frame barcode-shaped normalized ROI `{ x, y, w, h }`
 * for a frame of size `width × height` so the target window keeps a ~3.1–3.4:1 visual aspect
 * ratio in the upper portion of the frame (below the top hint pill, keeping the slab body
 * centered under autofocus) across portrait (3:4 / 9:16) and landscape (16:9 / 16:10 / 4:3) feeds.
 */
export function getLiveTargetRoi(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return LIVE_TARGET_ROI;
  }
  const aspect = width / height;
  const round4 = (n) => Math.round(n * 10000) / 10000;
  const isLandscape = aspect >= 1.2;
  const w = isLandscape ? 0.72 : 0.82;
  const h = isLandscape
    ? Math.max(0.24, Math.min(0.38, (w * aspect) / 3.2))
    : Math.max(0.14, Math.min(0.34, (w * aspect) / 3.1));
  const wRound = round4(w);
  const hRound = round4(h);
  const y = isLandscape
    ? Math.max(0.12, Math.min(Math.max(0.12, 0.50 - hRound), 0.30 - hRound / 2))
    : Math.max(0.12, Math.min(Math.max(0.12, 0.40 - hRound), 0.25 - hRound / 2));
  return {
    x: round4((1 - wRound) / 2),
    y: round4(y),
    w: wRound,
    h: hRound,
  };
}

function defaultCertUrl(grader, cert) {
  const entry = SCANNER_GRADER_MAP[grader];
  return entry ? entry.certUrl(cert) : '#';
}

/**
 * Self-contained multi-slab scanner factory.
 * Must contain zero references to module-scope bindings so it can be serialized
 * directly into a Blob Web Worker alongside `createImageKernels`, `createMfsrEngine`, and `parseScannerBarcode`.
 */
export function createMultiSlabScannerRaw(env) {
  const {
    drawRegion,
    createKernels,
    createMfsr,
    parseBarcode: parseCode,
    certUrl,
    yieldDecode: yieldStep = () => Promise.resolve(),
  } = env;

  const kernels = createKernels(drawRegion);
  const { grab, lanczosGray, redChannel, unsharp1D, invGamma } = kernels;
  const mfsr = typeof createMfsr === 'function' ? createMfsr() : null;
  const mfsrSession = mfsr ? mfsr.createRoiMfsrSession() : null;

  const DEFAULT_ALLOWED = {
    PSA: true,
    TAG: true,
    CGC: true,
    ACE: true,
    BGS: true,
    SGC: true,
  };

  function resolveCertUrl(grader, cert) {
    if (typeof certUrl === 'function') return certUrl(grader, cert);
    if (grader === 'PSA') return `https://www.psacard.com/cert/${cert}/psa`;
    if (grader === 'TAG') return `https://my.taggrading.com/card/${cert}`;
    if (grader === 'CGC') return `https://www.cgccards.com/certlookup/${cert}/`;
    if (grader === 'ACE') return `https://acegrading.com/cert/${cert}`;
    if (grader === 'BGS') return `https://www.beckett.com/grading/card-lookup?item_id=${encodeURIComponent(cert)}&item_type=BGS`;
    if (grader === 'SGC') return `https://gosgc.com/cert-code-lookup?cert=${encodeURIComponent(cert)}`;
    return '#';
  }

  /**
   * Ultra-fast sparse horizontal edge sharpness on a full/half-res frame ImageData (<0.5 ms).
   * Returns `{ global, maxTile, tiles }` (3x3 spatial tiles) for lucky-frame peak selection.
   */
  function measureHorizSharpness(imgData) {
    const { width: w, height: h, data: s } = imgData;
    const stepY = Math.max(4, Math.floor(h / 28));
    const stepX = Math.max(2, Math.floor(w / 270));
    const tileSum = new Float64Array(9);
    const tileCnt = new Int32Array(9);
    let totalSum = 0;
    let totalCnt = 0;
    for (let y = stepY; y < h - stepY; y += stepY) {
      const ty = Math.min(2, Math.floor((y * 3) / h));
      const row = y * w * 4;
      for (let x = 2; x < w - 2; x += stepX) {
        const p0 = row + (x - 1) * 4;
        const p1 = row + (x + 1) * 4;
        const g0 = (s[p0] * 77 + s[p0 + 1] * 150 + s[p0 + 2] * 29) >> 8;
        const g1 = (s[p1] * 77 + s[p1 + 1] * 150 + s[p1 + 2] * 29) >> 8;
        const d = g1 - g0;
        const e = d * d;
        totalSum += e;
        totalCnt++;
        const tx = Math.min(2, Math.floor((x * 3) / w));
        const ti = ty * 3 + tx;
        tileSum[ti] += e;
        tileCnt[ti]++;
      }
    }
    const tiles = new Float32Array(9);
    let maxTile = 0;
    for (let i = 0; i < 9; i++) {
      const v = tileCnt[i] ? tileSum[i] / tileCnt[i] : 0;
      tiles[i] = v;
      if (v > maxTile) maxTile = v;
    }
    return { global: totalCnt ? totalSum / totalCnt : 0, maxTile, tiles };
  }

  const GAMMA_LUTS = new Map();
  /** Midtone gamma + contrast stretch (`gamma=0.5` opens compressed white gaps in low-res 1D barcodes). */
  function gammaContrast(imgData, gamma = 0.5) {
    let lut = GAMMA_LUTS.get(gamma);
    if (!lut) {
      lut = new Uint8Array(256);
      for (let i = 0; i < 256; i++) lut[i] = Math.round(((i / 255) ** gamma) * 255);
      GAMMA_LUTS.set(gamma, lut);
    }
    const { width: w, height: h, data: s } = imgData;
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < s.length; i += 4) {
      const v = s[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const span = hi > lo + 16 ? 255 / (hi - lo) : 1;
    const base = hi > lo + 16 ? lo : 0;
    const out = new ImageData(w, h);
    const d = out.data;
    for (let i = 0; i < s.length; i += 4) {
      let idx = Math.round((s[i] - base) * span);
      if (idx < 0) idx = 0;
      else if (idx > 255) idx = 255;
      const v = lut[idx];
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    out._isGray = true;
    return out;
  }

  /** Pad an ImageData with clean white quiet zones on all four sides. */
  function padWhite(imgData, padX = 36, padY = 10) {
    const { width: sw, height: sh, data: s } = imgData;
    const dw = sw + padX * 2;
    const dh = sh + padY * 2;
    const out = new ImageData(dw, dh);
    out.data.fill(255);
    for (let y = 0; y < sh; y++) {
      const srcOff = y * sw * 4;
      const dstOff = ((y + padY) * dw + padX) * 4;
      out.data.set(s.subarray(srcOff, srcOff + sw * 4), dstOff);
    }
    if (imgData._isGray) out._isGray = true;
    return out;
  }

  /**
   * Detect candidate graded-card labels across a multi-slab frame:
   * - PSA: red-border connected components with light-neutral interior & wide-label splitting
   * - CGC / SGC / BGS: bright silver/white/gold label rectangles with dark header/tuxedo border checks
   */
  function detectCandidateLabels(imgData, allowed = DEFAULT_ALLOWED) {
    const { width: W, height: H, data: d } = imgData;
    const step = Math.max(2, Math.round(Math.max(W, H) / 480));
    const sw = Math.floor(W / step);
    const sh = Math.floor(H / step);
    const n = sw * sh;
    if (n <= 0) return [];

    const wantBright = Boolean(allowed.CGC || allowed.SGC || allowed.BGS);
    const redMask = new Uint8Array(n);
    const brightMask = new Uint8Array(n);
    const lum = new Uint8Array(n);

    for (let y = 0; y < sh; y++) {
      const sy = y * step;
      for (let x = 0; x < sw; x++) {
        const i = (sy * W + x * step) * 4;
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        const l = (r * 77 + g * 150 + b * 29) >> 8;
        const idx = y * sw + x;
        lum[idx] = l;
        if (allowed.PSA && r > 110 && r - g > 40 && r - b > 35) redMask[idx] = 1;
        if (wantBright) {
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          if (l > 115 && (sat < 50 || (r > b && r - g < 50 && g - b < 95))) brightMask[idx] = 1;
        }
      }
    }

    const labels = [];
    const vis = new Uint8Array(n);
    const qx = new Int32Array(n);
    const qy = new Int32Array(n);

    if (allowed.PSA) {
      const dil = new Uint8Array(n);
      const rad = 2;
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          if (!redMask[y * sw + x]) continue;
          const y0 = Math.max(0, y - rad);
          const y1 = Math.min(sh - 1, y + rad);
          const x0 = Math.max(0, x - rad);
          const x1 = Math.min(sw - 1, x + rad);
          for (let yy = y0; yy <= y1; yy++) {
            const row = yy * sw;
            for (let xx = x0; xx <= x1; xx++) dil[row + xx] = 1;
          }
        }
      }
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const idx = y * sw + x;
          if (!dil[idx] || vis[idx]) continue;
          let head = 0;
          let tail = 0;
          qx[tail] = x;
          qy[tail] = y;
          tail++;
          vis[idx] = 1;
          let x0 = x;
          let x1 = x;
          let y0 = y;
          let y1 = y;
          let redCnt = 0;
          while (head < tail) {
            const cx = qx[head];
            const cy = qy[head];
            head++;
            if (redMask[cy * sw + cx]) redCnt++;
            if (cx < x0) x0 = cx;
            if (cx > x1) x1 = cx;
            if (cy < y0) y0 = cy;
            if (cy > y1) y1 = cy;
            if (cx > 0 && dil[cy * sw + cx - 1] && !vis[cy * sw + cx - 1]) { vis[cy * sw + cx - 1] = 1; qx[tail] = cx - 1; qy[tail] = cy; tail++; }
            if (cx + 1 < sw && dil[cy * sw + cx + 1] && !vis[cy * sw + cx + 1]) { vis[cy * sw + cx + 1] = 1; qx[tail] = cx + 1; qy[tail] = cy; tail++; }
            if (cy > 0 && dil[(cy - 1) * sw + cx] && !vis[(cy - 1) * sw + cx]) { vis[(cy - 1) * sw + cx] = 1; qx[tail] = cx; qy[tail] = cy - 1; tail++; }
            if (cy + 1 < sh && dil[(cy + 1) * sw + cx] && !vis[(cy + 1) * sw + cx]) { vis[(cy + 1) * sw + cx] = 1; qx[tail] = cx; qy[tail] = cy + 1; tail++; }
          }
          const bw = (x1 - x0 + 1) * step;
          const bh = (y1 - y0 + 1) * step;
          const aspect = bw / (bh || 1);
          if (bw >= 110 && bh >= 32 && bh <= H * 0.34 && aspect >= 1.5 && redCnt >= 20) {
            const splits = aspect > 4.6 ? Math.round(aspect / 3.0) : 1;
            const subW = bw / splits;
            for (let k = 0; k < splits; k++) {
              const sx0 = Math.floor(x0 + (k * (x1 - x0 + 1)) / splits);
              const sx1 = Math.min(sw - 1, Math.floor(x0 + ((k + 1) * (x1 - x0 + 1)) / splits));
              const ix0 = Math.min(sx1, sx0 + Math.max(2, Math.round((sx1 - sx0) * 0.16)));
              const ix1 = Math.max(ix0, sx1 - Math.max(2, Math.round((sx1 - sx0) * 0.16)));
              const iy0 = Math.min(y1, y0 + Math.max(2, Math.round((y1 - y0) * 0.22)));
              const iy1 = Math.max(iy0, y1 - Math.max(2, Math.round((y1 - y0) * 0.22)));
              let lightNeutral = 0;
              let redInterior = 0;
              let intCnt = 0;
              for (let yy = iy0; yy <= iy1; yy++) {
                for (let xx = ix0; xx <= ix1; xx++) {
                  const ci = yy * sw + xx;
                  intCnt++;
                  if (redMask[ci]) { redInterior++; continue; }
                  const pi = ((yy * step) * W + (xx * step)) * 4;
                  const sat = Math.max(d[pi], d[pi + 1], d[pi + 2]) - Math.min(d[pi], d[pi + 1], d[pi + 2]);
                  if (lum[ci] > 115 && sat < 65) lightNeutral++;
                }
              }
              if (intCnt < 6 || lightNeutral / intCnt < 0.38 || redInterior / intCnt > 0.35) continue;

              const lx = Math.max(0, Math.floor(x0 * step + k * subW));
              const ly = Math.max(0, Math.floor(y0 * step));
              const lw = Math.min(W - lx, Math.ceil(subW));
              const lh = Math.min(H - ly, Math.ceil(bh));
              if (lw >= 90 && lh >= 28) labels.push({ x: lx, y: ly, w: lw, h: lh, grader: 'PSA' });
            }
          }
        }
      }
    }

    if (wantBright) {
      vis.fill(0);
      for (let y = 0; y < sh; y++) {
        for (let x = 0; x < sw; x++) {
          const idx = y * sw + x;
          if (!brightMask[idx] || vis[idx]) continue;
          let head = 0;
          let tail = 0;
          qx[tail] = x;
          qy[tail] = y;
          tail++;
          vis[idx] = 1;
          let x0 = x;
          let x1 = x;
          let y0 = y;
          let y1 = y;
          let cnt = 0;
          while (head < tail) {
            const cx = qx[head];
            const cy = qy[head];
            head++;
            cnt++;
            if (cx < x0) x0 = cx;
            if (cx > x1) x1 = cx;
            if (cy < y0) y0 = cy;
            if (cy > y1) y1 = cy;
            if (cx > 0 && brightMask[cy * sw + cx - 1] && !vis[cy * sw + cx - 1]) { vis[cy * sw + cx - 1] = 1; qx[tail] = cx - 1; qy[tail] = cy; tail++; }
            if (cx + 1 < sw && brightMask[cy * sw + cx + 1] && !vis[cy * sw + cx + 1]) { vis[cy * sw + cx + 1] = 1; qx[tail] = cx + 1; qy[tail] = cy; tail++; }
            if (cy > 0 && brightMask[(cy - 1) * sw + cx] && !vis[(cy - 1) * sw + cx]) { vis[(cy - 1) * sw + cx] = 1; qx[tail] = cx; qy[tail] = cy - 1; tail++; }
            if (cy + 1 < sh && brightMask[(cy + 1) * sw + cx] && !vis[(cy + 1) * sw + cx]) { vis[(cy + 1) * sw + cx] = 1; qx[tail] = cx; qy[tail] = cy + 1; tail++; }
          }
          const bw = (x1 - x0 + 1) * step;
          const bh = (y1 - y0 + 1) * step;
          const fill = cnt / ((x1 - x0 + 1) * (y1 - y0 + 1));
          const aspect = bw / (bh || 1);
          if (bw >= 135 && bw <= W * 0.85 && bh >= 42 && bh <= H * 0.30 && aspect >= 1.5 && aspect <= 5.5 && fill > 0.45) {
            let darkAbove = 0;
            let checkN = 0;
            const ay = Math.max(0, y0 - 4);
            for (let xx = x0; xx <= x1; xx += 2) {
              checkN++;
              if (lum[ay * sw + xx] < 115) darkAbove++;
            }
            const darkAboveRatio = checkN > 0 ? darkAbove / checkN : 0;

            let darkSides = 0;
            let sideN = 0;
            const lxCheck = Math.max(0, x0 - 4);
            const rxCheck = Math.min(sw - 1, x1 + 4);
            for (let yy = y0; yy <= y1; yy += 2) {
              sideN += 2;
              if (lum[yy * sw + lxCheck] < 90) darkSides++;
              if (lum[yy * sw + rxCheck] < 90) darkSides++;
            }
            const darkSidesRatio = sideN > 0 ? darkSides / sideN : 0;

            if (darkAboveRatio >= 0.40) {
              const rx = x0 * step;
              const ry = y0 * step;
              const overlapsPsa = labels.some((l) => (
                l.grader === 'PSA'
                && rx < l.x + l.w && rx + bw > l.x
                && ry < l.y + l.h && ry + bh > l.y
              ));
              if (!overlapsPsa) {
                let grader = null;
                if (allowed.SGC && darkSidesRatio >= 0.65 && (!allowed.CGC || darkAboveRatio >= 0.65)) {
                  grader = 'SGC';
                } else if (allowed.CGC) {
                  grader = 'CGC';
                } else if (allowed.SGC) {
                  grader = 'SGC';
                } else if (allowed.BGS) {
                  grader = 'BGS';
                }
                if (grader) {
                  labels.push({ x: rx, y: ry, w: bw, h: bh, grader });
                }
              }
            }
          }
        }
      }
    }
    return labels;
  }

  /** Estimate full slab bounding box from a decoded barcode box and optional candidate label box. */
  function estimateSlabBox(grader, barcodeBox, labelBox, W, H) {
    let x;
    let y;
    let w;
    let h;
    if (labelBox && labelBox.w > 40) {
      w = labelBox.w * 1.14;
      h = w * 1.66;
      x = labelBox.x - w * 0.07;
      y = labelBox.y - h * (grader === 'CGC' ? 0.08 : 0.05);
    } else {
      const bw = Math.max(20, barcodeBox.w);
      const bh = Math.max(12, barcodeBox.h);
      const isQr = Math.abs(bw - bh) < Math.max(bw, bh) * 0.35;
      if (isQr) {
        w = bw / 0.17;
        h = w * 1.66;
        x = grader === 'TAG' ? barcodeBox.x - w * 0.72 : barcodeBox.x - w * 0.42;
        y = barcodeBox.y - h * 0.07;
      } else {
        w = bw / 0.36;
        h = w * 1.66;
        x = barcodeBox.x - w * (grader === 'CGC' ? 0.12 : 0.11);
        y = barcodeBox.y - h * (grader === 'CGC' ? 0.16 : 0.13);
      }
    }
    const cx = Math.max(0, Math.min(W - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(H - 1, Math.round(y)));
    const cw = Math.max(10, Math.min(W - cx, Math.round(w - (cx - x))));
    const ch = Math.max(10, Math.min(H - cy, Math.round(h - (cy - y))));
    return { x: cx, y: cy, w: cw, h: ch };
  }

  /**
   * Scan a multi-slab frame/canvas for all readable barcodes across enabled graders.
   * When `opts.targetRoi` is provided (live camera), runs Pass 0 (deep, fast ROI scan)
   * first and early-exits as soon as a new cert (not in `opts.seenKeys`) is decoded.
   * Otherwise falls through seamlessly to Pass 1 (horizontal bands), Pass 2 (unread
   * candidate labels with targeted enhancement), and Pass 3 (TAG frosted-acrylic QR).
   */
  async function scanMultiSlabCanvas(dec, src, opts = {}) {
    const allowed = opts.allowed || DEFAULT_ALLOWED;
    const thorough = opts.thorough !== false;
    const scanLabels = opts.scanLabels !== false;
    const isRegionAlreadyScanned = opts.isRegionAlreadyScanned || null;
    const isCancelled = opts.isCancelled || (() => false);
    const targetRoi = opts.targetRoi && typeof opts.targetRoi === 'object'
      && Number.isFinite(opts.targetRoi.x) && Number.isFinite(opts.targetRoi.y)
      && Number.isFinite(opts.targetRoi.w) && Number.isFinite(opts.targetRoi.h)
      && opts.targetRoi.w > 0 && opts.targetRoi.h > 0
      ? opts.targetRoi
      : null;
    const seenSet = Array.isArray(opts.seenKeys) && opts.seenKeys.length
      ? new Set(opts.seenKeys)
      : null;

    const W = src.naturalWidth || src.width;
    const H = src.naturalHeight || src.height;

    const formats = [];
    if (allowed.PSA || allowed.CGC || allowed.BGS || allowed.SGC) formats.push('Code128');
    if (allowed.PSA || allowed.BGS) formats.push('ITF');
    if (allowed.ACE || allowed.SGC) formats.push('Code39');
    if (allowed.PSA || allowed.CGC || allowed.TAG || allowed.ACE || allowed.BGS || allowed.SGC) formats.push('QRCode');
    const uniqueFormats = [...new Set(formats)];
    if (!uniqueFormats.length) return { detections: [], candidateLabels: [], roiHit: false };

    let candidateLabels = [];
    const hitsByKey = new Map();
    const hasNewHit = () => {
      for (const key of hitsByKey.keys()) {
        if (!seenSet || !seenSet.has(key)) return true;
      }
      return false;
    };

    const recordHit = (parsed, format, pos, offX, offY, scaleX, scaleY, matchedLabel = null) => {
      if (!parsed || !pos || !pos.topLeft) return;
      const pts = [pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft]
        .filter(Boolean)
        .map((p) => ({ x: p.x / scaleX + offX, y: p.y / scaleY + offY }));
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const bx = Math.min(...xs);
      const by = Math.min(...ys);
      const barcodeBox = {
        x: bx,
        y: by,
        w: Math.max(4, Math.max(...xs) - bx),
        h: Math.max(4, Math.max(...ys) - by),
        quad: pts,
      };
      const cx = bx + barcodeBox.w * 0.5;
      const cy = by + barcodeBox.h * 0.5;
      const lbl = matchedLabel || candidateLabels.find((l) => (
        cx >= l.x - 16 && cx <= l.x + l.w + 16 && cy >= l.y - 16 && cy <= l.y + l.h + 16
      )) || null;
      const slabBox = estimateSlabBox(parsed.grader, barcodeBox, lbl, W, H);
      const key = `${parsed.grader}:${parsed.cert}`;
      const existing = hitsByKey.get(key);
      if (!existing || (!existing.labelBox && lbl)) {
        hitsByKey.set(key, {
          grader: parsed.grader,
          cert: parsed.cert,
          certUrl: resolveCertUrl(parsed.grader, parsed.cert),
          format: format || 'Barcode',
          source: 'barcode',
          barcodeBox,
          slabBox,
          labelBox: lbl,
        });
      }
    };

    // Pass 0: Deep, fast target-ROI scan on live viewfinder frames (~25% pixel area).
    // Early-exits as soon as a NEW cert (not in `seenKeys`) is decoded, skipping full-frame passes.
    if (targetRoi && !isCancelled()) {
      const rx = Math.max(0, Math.min(W - 1, Math.floor(W * targetRoi.x)));
      const ry = Math.max(0, Math.min(H - 1, Math.floor(H * targetRoi.y)));
      const rw = Math.max(16, Math.min(W - rx, Math.ceil(W * targetRoi.w)));
      const rh = Math.max(16, Math.min(H - ry, Math.ceil(H * targetRoi.h)));
      const roiImg = grab(src, { x: rx, y: ry, w: rw, h: rh }, 1, false);
      const rScaleX = roiImg.width / rw;
      const rScaleY = roiImg.height / rh;

      const roiBaseOpts = {
        formats: uniqueFormats,
        tryHarder: true,
        tryRotate: false,
        tryInvert: false,
        tryDownscale: true,
        maxNumberOfSymbols: 12,
      };

      const deepRoiPass = opts.runFullFrame !== false;

      // 0.1 Native ROI crop (instant fast path when crisp)
      const roiNativeRes = await dec.readDetailed(roiImg, roiBaseOpts);
      for (const r of roiNativeRes) {
        const parsed = parseCode(r.text, r.format, allowed);
        if (parsed) recordHit(parsed, r.format, r.position, rx, ry, rScaleX, rScaleY);
      }
      if (hasNewHit()) {
        if (mfsrSession) mfsrSession.reset();
        return { detections: [...hitsByKey.values()], candidateLabels: [], roiHit: true };
      }

      // 0.2 Red-channel ROI crop (cuts PSA red label glare; run on deep/periodic ROI frames to preserve fast MFSR cadence)
      let roiRed = null;
      if (deepRoiPass && allowed.PSA && !isCancelled()) {
        roiRed = redChannel(roiImg);
        const roiRedRes = await dec.readDetailed(roiRed, roiBaseOpts);
        for (const r of roiRedRes) {
          const parsed = parseCode(r.text, r.format, allowed);
          if (parsed) recordHit(parsed, r.format, r.position, rx, ry, rScaleX, rScaleY);
        }
        if (hasNewHit()) {
          if (mfsrSession) mfsrSession.reset();
          return { detections: [...hitsByKey.values()], candidateLabels: [], roiHit: true };
        }
      }

      // 0.3 White quiet-zone padded + unsharp1D + gammaContrast(0.5) ROI crop (deep/periodic ROI frames)
      if (deepRoiPass && !isCancelled()) {
        const roiPadX = 24;
        const roiPadY = 8;
        const roiChan = allowed.PSA ? (roiRed || redChannel(roiImg)) : roiImg;
        const roiEnhanced = gammaContrast(unsharp1D(padWhite(roiChan, roiPadX, roiPadY), 2.0, false, 1), 0.5);
        const offX = rx - roiPadX / rScaleX;
        const offY = ry - roiPadY / rScaleY;
        for (const bin of ['LocalAverage', 'FixedThreshold']) {
          const enhRes = await dec.readDetailed(roiEnhanced, {
            ...roiBaseOpts,
            tryDownscale: false,
            minLineCount: 2,
            binarizer: bin,
          });
          for (const r of enhRes) {
            const parsed = parseCode(r.text, r.format, allowed);
            if (parsed) recordHit(parsed, r.format, r.position, offX, offY, rScaleX, rScaleY);
          }
          if (hasNewHit()) {
            if (mfsrSession) mfsrSession.reset();
            return { detections: [...hitsByKey.values()], candidateLabels: [], roiHit: true };
          }
        }
      }

      // 0.4 Targeted candidate-label detection inside ROI + 2x Lanczos + unsharp1D (deep/periodic ROI frames)
      if (deepRoiPass && !isCancelled()) {
        const roiRawLabels = detectCandidateLabels(roiImg, allowed);
        const roiLabels = roiRawLabels.map((l) => ({
          x: Math.round(rx + l.x / rScaleX),
          y: Math.round(ry + l.y / rScaleY),
          w: Math.round(l.w / rScaleX),
          h: Math.round(l.h / rScaleY),
          grader: l.grader,
        }));
        if (roiLabels.length) {
          candidateLabels = roiLabels;
          const roiLabelOpts = {
            formats: uniqueFormats,
            tryHarder: true,
            tryRotate: false,
            tryInvert: false,
            tryDownscale: false,
            minLineCount: 2,
            maxNumberOfSymbols: 6,
          };
          for (const lbl of roiLabels) {
            if (isCancelled()) break;
            const isPsa = lbl.grader === 'PSA';
            const isCgc = lbl.grader === 'CGC';
            const cropRect = isCgc
              ? {
                  x: Math.min(W - 1, lbl.x + 6),
                  y: Math.max(0, Math.floor(lbl.y + lbl.h * 0.42)),
                  w: Math.max(16, lbl.w - 12),
                  h: Math.max(16, Math.ceil(lbl.h * 0.60)),
                }
              : {
                  x: Math.max(0, lbl.x - 4),
                  y: Math.max(0, Math.floor(lbl.y + lbl.h * 0.26)),
                  w: Math.min(W - Math.max(0, lbl.x - 4), lbl.w + 8),
                  h: Math.min(H - Math.max(0, Math.floor(lbl.y + lbl.h * 0.26)), Math.ceil(lbl.h * 0.76)),
                };
            const scale = 2;
            const padX = 36;
            const padY = 10;
            const rawCrop = grab(src, cropRect, 1, false);
            const chanCrop = isPsa ? redChannel(rawCrop) : rawCrop;
            const padded = padWhite(chanCrop, padX, padY);
            const up = lanczosGray(padded, Math.round(padded.width * scale), Math.round(padded.height * scale));
            const sharpUp = gammaContrast(unsharp1D(up, 2.0, false, 1), 0.5);
            for (const bin of ['LocalAverage', 'FixedThreshold']) {
              const res = await dec.readDetailed(sharpUp, { ...roiLabelOpts, binarizer: bin });
              for (const r of res) {
                const parsed = parseCode(r.text, r.format, allowed);
                if (parsed) recordHit(parsed, r.format, r.position, cropRect.x - padX, cropRect.y - padY, scale, scale, lbl);
              }
              if (hasNewHit()) {
                if (mfsrSession) mfsrSession.reset();
                return { detections: [...hitsByKey.values()], candidateLabels: roiLabels, roiHit: true };
              }
            }
          }
        }
      }

      // 0.45 Auto-located single-frame 1D Richardson-Lucy deconvolution + rolling-burst MFSR (1D-IBP 3x & compact 2D-IBP 2x)
      const oneDFormats = uniqueFormats.filter((f) => f !== 'QRCode');
      if (mfsr && oneDFormats.length && !isCancelled() && roiImg.width >= 64 && roiImg.height >= 20) {
        const roiGray = mfsr.rgbaToGrayLuma(roiImg, false);
        const locatedCands = mfsr.locateBarcodePatchInRoi(roiGray, roiImg.width, roiImg.height, 3);
        const rlDecodeOpts = {
          formats: oneDFormats,
          tryHarder: true,
          tryRotate: false,
          tryInvert: false,
          tryDownscale: false,
          minLineCount: 2,
          maxNumberOfSymbols: 6,
        };

        // 0.45a Single-frame 1D Richardson-Lucy recovery (~4-6 ms, instant boost at medium distance)
        for (const cand of locatedCands) {
          if (isCancelled()) break;
          const bb = cand.barBox;
          const s1d = bb.w < 240 ? 3 : 2;
          const prof = mfsr.buildSingleFrame1DRlProfile(roiGray, roiImg.width, roiImg.height, bb, s1d);
          const padX = Math.max(24, Math.round(prof.length * 0.08));
          const padY = 8;
          const offX = rx + (bb.x - padX / s1d) / rScaleX;
          const offY = ry + bb.y / rScaleY;
          for (const th of [null, 124, 140]) {
            const stripImg = mfsr.profile1DToImageData(prof, 40, padX, padY, th);
            const res = await dec.readDetailed(stripImg, {
              ...rlDecodeOpts,
              binarizer: th == null ? 'LocalAverage' : 'FixedThreshold',
            });
            for (const r of res) {
              const parsed = parseCode(r.text, r.format, allowed);
              if (parsed) recordHit(parsed, r.format, r.position, offX, offY, s1d * rScaleX, rScaleY);
            }
            if (hasNewHit()) {
              if (mfsrSession) mfsrSession.reset();
              return { detections: [...hitsByKey.values()], candidateLabels, roiHit: true, rlHit: true };
            }
          }
        }

        // 0.45b Rolling-burst MFSR fusion (once >= 4 steady frames are aligned, up to 8)
        if (mfsrSession && opts.enableMfsr !== false && !isCancelled()) {
          mfsrSession.pushFrame({
            gray: roiGray,
            w: roiImg.width,
            h: roiImg.height,
            rx,
            ry,
            cand: locatedCands[0] || null,
            cands: locatedCands,
          });
          if (mfsrSession.size() >= mfsrSession.minFrames) {
            for (let cIdx = 0; cIdx < 2 && !isCancelled(); cIdx++) {
              const burst = mfsrSession.buildAlignedBurst(cIdx === 0 ? (locatedCands[0] || null) : null, cIdx);
              if (!burst) continue;
              const bb = burst.cand.barBox;
              const refW = burst.ref.w;
              const refH = burst.ref.h;

              // Fast 2D Barcode IBP (2x) + 1D-RL (~12-20 ms; preserves multi-scanline voting for zxing-wasm)
              if (bb.w <= 320 && bb.h <= 64) {
                const fused2d = mfsr.fuse2DBarcodeIbp(burst.aligned, refW, refH, bb, 2);
                const padX2d = Math.max(24, Math.round(fused2d.width * 0.08));
                const padY2d = 10;
                const offX2d = rx + (bb.x - padX2d / 2) / rScaleX;
                const offY2d = ry + (bb.y - padY2d / 2) / rScaleY;
                for (const th of [null, 116, 132]) {
                  const img2d = mfsr.toPaddedBarcodeImageData(fused2d.data, fused2d.width, fused2d.height, padX2d, padY2d, th);
                  const res = await dec.readDetailed(img2d, {
                    ...rlDecodeOpts,
                    binarizer: th == null ? 'LocalAverage' : 'FixedThreshold',
                  });
                  for (const r of res) {
                    const parsed = parseCode(r.text, r.format, allowed);
                    if (parsed) recordHit(parsed, r.format, r.position, offX2d, offY2d, 2 * rScaleX, 2 * rScaleY);
                  }
                  if (hasNewHit()) {
                    mfsrSession.reset();
                    return { detections: [...hitsByKey.values()], candidateLabels, roiHit: true, mfsrHit: true };
                  }
                }
              }

              // Fast 1D Barcode IBP (3x) + 1D-RL secondary pass (~5 ms, helps very narrow/noisy bars)
              if (!isCancelled() && cIdx === 0) {
                const s1d = bb.w < 260 ? 3 : 2;
                const profMfsr = mfsr.fuse1DBarcodeIbp(burst.aligned, refW, refH, bb, s1d);
                const padX1d = Math.max(24, Math.round(profMfsr.length * 0.08));
                const padY1d = 8;
                const offX1d = rx + (bb.x - padX1d / s1d) / rScaleX;
                const offY1d = ry + bb.y / rScaleY;
                for (const th of [null, 124, 140]) {
                  const stripImg = mfsr.profile1DToImageData(profMfsr, 44, padX1d, padY1d, th);
                  const res = await dec.readDetailed(stripImg, {
                    ...rlDecodeOpts,
                    binarizer: th == null ? 'LocalAverage' : 'FixedThreshold',
                  });
                  for (const r of res) {
                    const parsed = parseCode(r.text, r.format, allowed);
                    if (parsed) recordHit(parsed, r.format, r.position, offX1d, offY1d, s1d * rScaleX, rScaleY);
                  }
                  if (hasNewHit()) {
                    mfsrSession.reset();
                    return { detections: [...hitsByKey.values()], candidateLabels, roiHit: true, mfsrHit: true };
                  }
                }
              }
            }
          }
        }
      }

      // 0.5 TAG frosted-QR invGamma inside ROI (deep/periodic ROI frames)
      if (deepRoiPass && allowed.TAG && !isCancelled()) {
        const tagScale = rw < 900 ? 2 : 1;
        const tagUp = tagScale > 1 ? grab(src, { x: rx, y: ry, w: rw, h: rh }, tagScale, true) : roiImg;
        const tScaleX = tagUp.width / rw;
        const tScaleY = tagUp.height / rh;
        const tagOpts = {
          formats: ['QRCode'],
          tryHarder: true,
          tryRotate: true,
          tryInvert: false,
          tryDownscale: true,
          maxNumberOfSymbols: 8,
          binarizer: 'LocalAverage',
        };
        for (const exp of [2.4, 3.6]) {
          const res = await dec.readDetailed(invGamma(tagUp, exp), tagOpts);
          for (const r of res) {
            const parsed = parseCode(r.text, r.format, { TAG: true });
            if (parsed) recordHit(parsed, r.format, r.position, rx, ry, tScaleX, tScaleY);
          }
          if (hasNewHit()) {
            if (mfsrSession) mfsrSession.reset();
            return { detections: [...hitsByKey.values()], candidateLabels, roiHit: true };
          }
        }
      }

      // Fast-cadence live ROI mode: skip slow Pass 1-3 full-frame sweep when caller requests ROI-only frame
      if (opts.runFullFrame === false) {
        return {
          detections: [...hitsByKey.values()],
          candidateLabels,
          roiHit: false,
          mfsrFrames: mfsrSession ? mfsrSession.size() : 0,
        };
      }
      await yieldStep();
    }

    // Full-frame readback & candidate label detection (only reached when no targetRoi or Pass 0 found no new cert)
    const fullImg = grab(src, { x: 0, y: 0, w: W, h: H }, 1, false);
    const fw = fullImg.width;
    const fh = fullImg.height;
    const fScaleX = fw / W;
    const fScaleY = fh / H;

    const rawLabels = scanLabels || opts.detectLabels ? detectCandidateLabels(fullImg, allowed) : [];

    // Per-label horizontal sharpness on fullImg (~0.02 ms per label) for multi-frame dedup.
    const measureLabelSharp = (l) => {
      const x0 = Math.max(1, Math.floor(l.x));
      const y0 = Math.max(0, Math.floor(l.y + l.h * 0.25));
      const x1 = Math.min(fw - 2, Math.ceil(l.x + l.w));
      const y1 = Math.min(fh - 1, Math.ceil(l.y + l.h * 0.95));
      const d = fullImg.data;
      let sum = 0;
      let cnt = 0;
      for (let y = y0; y < y1; y += 2) {
        const row = y * fw * 4;
        for (let x = x0; x < x1; x += 2) {
          const p0 = row + (x - 1) * 4;
          const p1 = row + (x + 1) * 4;
          const diff = d[p1] - d[p0];
          sum += diff * diff;
          cnt++;
        }
      }
      return cnt ? sum / cnt : 0;
    };

    candidateLabels = rawLabels.map((l) => {
      const localSharp = measureLabelSharp(l);
      return fw === W && fh === H
        ? { ...l, localSharp }
        : {
            x: Math.round(l.x / fScaleX),
            y: Math.round(l.y / fScaleY),
            w: Math.round(l.w / fScaleX),
            h: Math.round(l.h / fScaleY),
            grader: l.grader,
            localSharp,
          };
    });

    const baseOpts = {
      formats: uniqueFormats,
      tryHarder: true,
      tryRotate: thorough,
      tryInvert: false,
      tryDownscale: true,
      maxNumberOfSymbols: 32,
    };

    // Pass 1: Single-readback horizontal bands sliced directly from fullImg.
    const bandH = Math.min(fh, Math.max(480, Math.round(fh * 0.44)));
    const stepY = Math.max(200, Math.round(bandH * 0.68));
    for (let top = 0; top < fh; top += stepY) {
      if (isCancelled()) break;
      const h = Math.min(bandH, fh - top);
      const slice = fullImg.data.subarray(top * fw * 4, (top + h) * fw * 4);
      const band = new ImageData(slice, fw, h);
      const res = await dec.readDetailed(band, baseOpts);
      for (const r of res) {
        const parsed = parseCode(r.text, r.format, allowed);
        if (parsed) recordHit(parsed, r.format, r.position, 0, top / fScaleY, fScaleX, fScaleY);
      }
      if (allowed.PSA) {
        const redRes = await dec.readDetailed(redChannel(band), { ...baseOpts, tryRotate: false });
        for (const r of redRes) {
          const parsed = parseCode(r.text, r.format, allowed);
          if (parsed) recordHit(parsed, r.format, r.position, 0, top / fScaleY, fScaleX, fScaleY);
        }
      }
      if (top + h >= fh) break;
      await yieldStep();
    }

    // Pass 2: Targeted enhancement on each unread detected label.
    if (scanLabels && candidateLabels.length) {
      const labelOpts = {
        formats: uniqueFormats,
        tryHarder: true,
        tryRotate: false,
        tryInvert: false,
        tryDownscale: false,
        minLineCount: 2,
        maxNumberOfSymbols: 6,
      };

      for (const lbl of candidateLabels) {
        if (isCancelled()) break;
        const alreadyHit = [...hitsByKey.values()].some((h) => {
          const cx = h.barcodeBox.x + h.barcodeBox.w * 0.5;
          const cy = h.barcodeBox.y + h.barcodeBox.h * 0.5;
          return cx >= lbl.x - 10 && cx <= lbl.x + lbl.w + 10 && cy >= lbl.y - 10 && cy <= lbl.y + lbl.h + 10;
        });
        if (alreadyHit) continue;
        if (isRegionAlreadyScanned && isRegionAlreadyScanned(lbl)) continue;

        const isPsa = lbl.grader === 'PSA';
        const isCgc = lbl.grader === 'CGC';
        const cropRect = isCgc
          ? {
              x: Math.min(W - 1, lbl.x + 6),
              y: Math.max(0, Math.floor(lbl.y + lbl.h * 0.42)),
              w: Math.max(16, lbl.w - 12),
              h: Math.max(16, Math.ceil(lbl.h * 0.60)),
            }
          : {
              x: Math.max(0, lbl.x - 4),
              y: Math.max(0, Math.floor(lbl.y + lbl.h * 0.26)),
              w: Math.min(W - Math.max(0, lbl.x - 4), lbl.w + 8),
              h: Math.min(H - Math.max(0, Math.floor(lbl.y + lbl.h * 0.26)), Math.ceil(lbl.h * 0.76)),
            };
        const scale = lbl.w < 420 ? 3 : 2;
        const padX = 36;
        const padY = 10;
        const rawCrop = grab(src, cropRect, 1, false);
        const chanCrop = isPsa ? redChannel(rawCrop) : rawCrop;
        const padded = padWhite(chanCrop, padX, padY);
        const up = lanczosGray(padded, Math.round(padded.width * scale), Math.round(padded.height * scale));
        const sharp1 = unsharp1D(up, 2.0, false, 1);
        const gamma1 = gammaContrast(sharp1, 0.5);
        const rowAvgUp = gammaContrast(unsharp1D(up, 3.8, false, Math.round(scale * 1.5)), 0.5);

        let foundInLabel = false;
        const cands = thorough ? [gamma1, rowAvgUp, sharp1, up] : [gamma1, rowAvgUp, sharp1];
        for (const cand of cands) {
          for (const bin of ['LocalAverage', 'FixedThreshold']) {
            const res = await dec.readDetailed(cand, { ...labelOpts, binarizer: bin });
            for (const r of res) {
              const parsed = parseCode(r.text, r.format, allowed);
              if (!parsed) continue;
              recordHit(parsed, r.format, r.position, cropRect.x - padX, cropRect.y - padY, scale, scale, lbl);
              foundInLabel = true;
            }
            if (foundInLabel) break;
          }
          if (foundInLabel) break;
        }
        await yieldStep();
      }
    }

    // Pass 3: TAG frosted acrylic QR specialist pass when thorough mode & TAG enabled.
    if (thorough && allowed.TAG) {
      const tagOpts = {
        formats: ['QRCode'],
        tryHarder: true,
        tryRotate: true,
        tryInvert: false,
        tryDownscale: true,
        maxNumberOfSymbols: 16,
      };
      const scale = W < 1600 ? 2 : 1;
      const qrBandH = Math.min(H, Math.round(H * 0.55));
      for (let top = 0; top < H; top += Math.max(200, Math.round(qrBandH * 0.75))) {
        if (isCancelled()) break;
        const h = Math.min(qrBandH, H - top);
        const up = grab(src, { x: 0, y: top, w: W, h }, scale, scale > 1);
        for (const exp of [2.4, 3.6]) {
          const res = await dec.readDetailed(invGamma(up, exp), { ...tagOpts, binarizer: 'LocalAverage' });
          for (const r of res) {
            const parsed = parseCode(r.text, r.format, { TAG: true });
            if (parsed) recordHit(parsed, r.format, r.position, 0, top, scale, scale);
          }
        }
        if (top + h >= H) break;
        await yieldStep();
      }
    }

    return { detections: [...hitsByKey.values()], candidateLabels, roiHit: false };
  }

  return {
    grab,
    lanczosGray,
    redChannel,
    unsharp1D,
    invGamma,
    measureHorizSharpness,
    gammaContrast,
    padWhite,
    detectCandidateLabels,
    estimateSlabBox,
    scanMultiSlabCanvas,
    resetMfsr: () => { if (mfsrSession) mfsrSession.reset(); },
    getMfsrBufferSize: () => (mfsrSession ? mfsrSession.size() : 0),
  };
}

/** Convenience factory pre-wired with `createImageKernels`, `createMfsrEngine`, and `parseScannerBarcode`. */
export function createMultiSlabScanner(env = {}) {
  return createMultiSlabScannerRaw({
    createKernels: createImageKernels,
    createMfsr: createMfsrEngine,
    parseBarcode: parseScannerBarcode,
    certUrl: defaultCertUrl,
    yieldDecode: () => Promise.resolve(),
    ...env,
  });
}

// Lazily-instantiated pure pixel helpers (zero top-level side effects -> 100% esbuild DCE).
let pureScannerInstance = null;
function getPureScanner() {
  if (!pureScannerInstance) {
    pureScannerInstance = createMultiSlabScanner({
      drawRegion: () => {
        throw new Error('drawRegion is required for grab/scanMultiSlabCanvas');
      },
    });
  }
  return pureScannerInstance;
}

export function measureHorizSharpness(imgData) {
  return getPureScanner().measureHorizSharpness(imgData);
}

export function gammaContrast(imgData, gamma = 0.5) {
  return getPureScanner().gammaContrast(imgData, gamma);
}

export function padWhite(imgData, padX = 36, padY = 10) {
  return getPureScanner().padWhite(imgData, padX, padY);
}

export function detectCandidateLabels(imgData, allowed = ALL_SCANNER_GRADERS) {
  return getPureScanner().detectCandidateLabels(imgData, allowed);
}

export function estimateSlabBox(grader, barcodeBox, labelBox, W, H) {
  return getPureScanner().estimateSlabBox(grader, barcodeBox, labelBox, W, H);
}

// ---------------------------------------------------------------------------
// Dedicated Blob Web Worker builder & bridge (reusing src/barcode/worker.js infra)
// ---------------------------------------------------------------------------
export function buildMultiSlabWorkerScript(zxingJsCode) {
  const workerMain = (createScannerFn, createKernelsFn, createMfsrFn, parseCodeFn) => {
    let owork = null;
    let owctx = null;
    let hasOffscreen2d = false;
    try {
      if (typeof OffscreenCanvas === 'function') {
        owork = new OffscreenCanvas(1, 1);
        owctx = owork.getContext('2d', { willReadFrequently: true });
        hasOffscreen2d = !!owctx;
      }
    } catch {
      owork = null;
      owctx = null;
      hasOffscreen2d = false;
    }

    function drawFromRgba(src, sx, sy, sw, sh, dw, dh) {
      const SW = src.width;
      const SH = src.height;
      const s = src.data;
      const out = new ImageData(dw, dh);
      const d = out.data;
      if (sw === dw && sh === dh && sx >= 0 && sy >= 0 && sx + sw <= SW && sy + sh <= SH && (sx | 0) === sx && (sy | 0) === sy) {
        const rowBytes = dw * 4;
        for (let y = 0; y < dh; y++) {
          const srcOff = ((sy + y) * SW + sx) * 4;
          d.set(s.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
        }
        return out;
      }
      const scaleX = sw / dw;
      const scaleY = sh / dh;
      for (let y = 0; y < dh; y++) {
        const fy = sy + (y + 0.5) * scaleY - 0.5;
        const y0 = Math.max(0, Math.min(SH - 1, Math.floor(fy)));
        const y1 = Math.min(SH - 1, y0 + 1);
        const wy = Math.max(0, Math.min(1, fy - y0));
        const iy = 1 - wy;
        const r0 = y0 * SW;
        const r1 = y1 * SW;
        let di = y * dw * 4;
        for (let x = 0; x < dw; x++, di += 4) {
          const fx = sx + (x + 0.5) * scaleX - 0.5;
          const x0 = Math.max(0, Math.min(SW - 1, Math.floor(fx)));
          const x1 = Math.min(SW - 1, x0 + 1);
          const wx = Math.max(0, Math.min(1, fx - x0));
          const ix = 1 - wx;
          const i00 = (r0 + x0) * 4;
          const i10 = (r0 + x1) * 4;
          const i01 = (r1 + x0) * 4;
          const i11 = (r1 + x1) * 4;
          const w00 = ix * iy;
          const w10 = wx * iy;
          const w01 = ix * wy;
          const w11 = wx * wy;
          d[di] = Math.round(s[i00] * w00 + s[i10] * w10 + s[i01] * w01 + s[i11] * w11);
          d[di + 1] = Math.round(s[i00 + 1] * w00 + s[i10 + 1] * w10 + s[i01 + 1] * w01 + s[i11 + 1] * w11);
          d[di + 2] = Math.round(s[i00 + 2] * w00 + s[i10 + 2] * w10 + s[i01 + 2] * w01 + s[i11 + 2] * w11);
          d[di + 3] = 255;
        }
      }
      return out;
    }

    function drawRegionWorker(src, sx, sy, sw, sh, dw, dh, smooth) {
      if (src && src._rgba) return drawFromRgba(src, sx, sy, sw, sh, dw, dh);
      owork.width = dw;
      owork.height = dh;
      if (smooth) {
        owctx.imageSmoothingEnabled = true;
        owctx.imageSmoothingQuality = 'high';
      }
      owctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
      return owctx.getImageData(0, 0, dw, dh);
    }

    const scanner = createScannerFn({
      drawRegion: drawRegionWorker,
      createKernels: createKernelsFn,
      createMfsr: createMfsrFn,
      parseBarcode: parseCodeFn,
      yieldDecode: () => Promise.resolve(),
    });

    let dec = null;
    let jobChain = Promise.resolve();

    self.onmessage = (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === 'init') {
        (async () => {
          const zx = (typeof ZXingWASM !== 'undefined' && ZXingWASM) || self.ZXingWASM;
          if (!zx || typeof zx.prepareZXingModule !== 'function') {
            throw new Error('ZXingWASM unavailable in multi-slab worker');
          }
          const baseOpts = msg.zxOptions || {};
          await zx.prepareZXingModule({ overrides: { wasmBinary: msg.wasmBinary }, fireImmediately: true });
          dec = {
            readDetailed: async (imageData, extra) => {
              const res = await zx.readBarcodes(imageData, { ...baseOpts, ...extra });
              return res.map((r) => ({
                text: r.text,
                format: r.format || '',
                lineCount: r.lineCount || 0,
                position: r.position || null,
              }));
            },
          };
          self.postMessage({ type: 'ready', offscreen2d: hasOffscreen2d });
        })().catch((err) => {
          self.postMessage({ type: 'initError', message: (err && err.message) || String(err) });
        });
        return;
      }
      if (msg.type === 'resetMfsr') {
        jobChain = jobChain.then(() => {
          if (scanner && typeof scanner.resetMfsr === 'function') scanner.resetMfsr();
        });
        return;
      }
      if (msg.type === 'scan') {
        jobChain = jobChain.then(async () => {
          try {
            if (!dec) throw new Error('multi-slab worker decoder not initialized');
            const src = msg.bmp || { _rgba: true, width: msg.w, height: msg.h, data: new Uint8ClampedArray(msg.rgba) };
            const res = await scanner.scanMultiSlabCanvas(dec, src, msg.opts || {});
            self.postMessage({
              type: 'result',
              id: msg.id,
              detections: res.detections,
              candidateLabels: res.candidateLabels,
              roiHit: Boolean(res.roiHit),
              mfsrHit: Boolean(res.mfsrHit),
              rlHit: Boolean(res.rlHit),
              mfsrFrames: typeof res.mfsrFrames === 'number' ? res.mfsrFrames : 0,
            });
          } catch (err) {
            self.postMessage({ type: 'error', id: msg.id, message: (err && err.message) || String(err) });
          } finally {
            if (msg.bmp && typeof msg.bmp.close === 'function') {
              try { msg.bmp.close(); } catch { /* ignore */ }
            }
            if (owork) { owork.width = 0; owork.height = 0; }
          }
        });
      }
    };
  };

  const preamble = [
    `const PSA_CERT_URL_RE = new RegExp(${JSON.stringify(PSA_CERT_URL_RE.source)}, 'i');`,
    `const TAG_CERT_URL_RE = new RegExp(${JSON.stringify(TAG_CERT_URL_RE.source)}, 'i');`,
    `const CGC_CERT_URL_RE = new RegExp(${JSON.stringify(CGC_CERT_URL_RE.source)}, 'i');`,
    `const ACE_CERT_URL_RE = new RegExp(${JSON.stringify(ACE_CERT_URL_RE.source)}, 'i');`,
    `const BGS_CERT_URL_RE = new RegExp(${JSON.stringify(BGS_CERT_URL_RE.source)}, 'i');`,
    `const SGC_CERT_URL_RE = new RegExp(${JSON.stringify(SGC_CERT_URL_RE.source)}, 'i');`,
    `const parseBarcode = (${parseBarcode.toString()});`,
    `const __parseScannerBarcode = (${parseScannerBarcode.toString()});`,
    `const __createImageKernels = (${createImageKernels.toString()});`,
    `const __createMfsrEngine = (${createMfsrEngine.toString()});`,
    `const __createMultiSlabScanner = (${createMultiSlabScannerRaw.toString()});`,
  ].join('\n');

  return `${zxingJsCode}\n;(() => {\n${preamble}\n;(${workerMain.toString()})(__createMultiSlabScanner, __createImageKernels, __createMfsrEngine, __parseScannerBarcode);\n})();\n`;
}

function extractRgbaBuffer(src) {
  if (src && src.data instanceof Uint8ClampedArray) {
    const copy = new Uint8ClampedArray(src.data);
    return { buf: copy.buffer, w: src.width, h: src.height };
  }
  const w = src.naturalWidth || src.width;
  const h = src.naturalHeight || src.height;
  const imgData = drawRegionMainThread(src, 0, 0, w, h, w, h, false);
  releaseWorkCanvas();
  return { buf: imgData.data.buffer, w, h };
}

/**
 * Create a multi-slab scan bridge backed by a dedicated Blob Web Worker
 * (reusing `loadZxingJs` / `loadWasm` from `src/barcode/worker.js`) with automatic
 * main-thread fallback if CSP blocks `blob:` workers or the worker errors.
 */
export function createMultiSlabWorkerBridge(options = {}) {
  const loadJs = options.loadZxingJs || loadZxingJs;
  const loadBin = options.loadWasm || loadWasm;
  const getMainDecoder = options.getDecoder || getDecoder;
  const initTimeoutMs = options.initTimeoutMs || WORKER_INIT_TIMEOUT_MS;
  const jobTimeoutMs = options.jobTimeoutMs || WORKER_JOB_TIMEOUT_MS;

  let workerPromise = null;
  let workerDisabled = false;
  let activeWorker = null;
  let nextId = 1;
  const pending = new Map();

  const mainScanner = createMultiSlabScanner({
    drawRegion: (src, sx, sy, sw, sh, dw, dh, smooth) => {
      if (src && src.data instanceof Uint8ClampedArray) {
        if (sx === 0 && sy === 0 && sw === src.width && sh === src.height && dw === src.width && dh === src.height) {
          return new ImageData(new Uint8ClampedArray(src.data), dw, dh);
        }
        const out = new ImageData(dw, dh);
        const sxScale = sw / dw;
        const syScale = sh / dh;
        for (let y = 0; y < dh; y++) {
          const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy + y * syScale)));
          for (let x = 0; x < dw; x++) {
            const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx + x * sxScale)));
            const si = (y0 * src.width + x0) * 4;
            const di = (y * dw + x) * 4;
            out.data[di] = src.data[si];
            out.data[di + 1] = src.data[si + 1];
            out.data[di + 2] = src.data[si + 2];
            out.data[di + 3] = 255;
          }
        }
        return out;
      }
      return drawRegionMainThread(src, sx, sy, sw, sh, dw, dh, smooth);
    },
    yieldDecode,
  });

  function terminate(reason) {
    if (activeWorker) {
      try { activeWorker.terminate(); } catch { /* ignore */ }
      activeWorker = null;
    }
    mainScanner.resetMfsr();
    for (const [, entry] of pending) {
      clearTimeout(entry.timer);
      const err = new Error(reason || 'multi-slab worker terminated');
      err._workerFatal = true;
      entry.reject(err);
    }
    pending.clear();
    if (reason) log('multi-slab worker disabled, using main-thread fallback:', reason);
  }

  function resetMfsr() {
    mainScanner.resetMfsr();
    if (activeWorker && !workerDisabled) {
      try { activeWorker.postMessage({ type: 'resetMfsr' }); } catch { /* ignore */ }
    }
  }

  function ensureWorker() {
    if (workerDisabled) return Promise.resolve(null);
    if (workerPromise) return workerPromise;
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      workerDisabled = true;
      return Promise.resolve(null);
    }
    workerPromise = (async () => {
      let worker = null;
      let blobUrl = null;
      try {
        const [zxingJsCode, wasmBinary] = await Promise.all([loadJs(), loadBin()]);
        const script = buildMultiSlabWorkerScript(zxingJsCode);
        blobUrl = URL.createObjectURL(new Blob([script], { type: 'application/javascript' }));
        worker = new Worker(blobUrl);
        URL.revokeObjectURL(blobUrl);
        blobUrl = null;

        const caps = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('multi-slab worker init timed out')), initTimeoutMs);
          const onMsg = (ev) => {
            const d = ev.data;
            if (!d) return;
            if (d.type === 'ready') {
              clearTimeout(timer);
              worker.removeEventListener('message', onMsg);
              worker.removeEventListener('error', onErr);
              resolve({ offscreen2d: !!d.offscreen2d });
            } else if (d.type === 'initError') {
              clearTimeout(timer);
              worker.removeEventListener('message', onMsg);
              worker.removeEventListener('error', onErr);
              reject(new Error(d.message || 'multi-slab worker init error'));
            }
          };
          const onErr = (ev) => {
            clearTimeout(timer);
            worker.removeEventListener('message', onMsg);
            worker.removeEventListener('error', onErr);
            reject(new Error((ev && ev.message) || 'multi-slab worker error during init'));
          };
          worker.addEventListener('message', onMsg);
          worker.addEventListener('error', onErr);
          const wasmCopy = wasmBinary.slice(0);
          worker.postMessage({ type: 'init', wasmBinary: wasmCopy, zxOptions: MULTI_SLAB_ZX_OPTIONS }, [wasmCopy]);
        });

        activeWorker = worker;
        const failAll = (msg) => {
          workerDisabled = true;
          workerPromise = Promise.resolve(null);
          terminate(msg);
        };

        worker.addEventListener('message', (ev) => {
          const d = ev.data;
          if (!d || d.id == null) return;
          const entry = pending.get(d.id);
          if (!entry) return;
          pending.delete(d.id);
          clearTimeout(entry.timer);
          if (d.type === 'result') {
            entry.resolve({
              detections: d.detections || [],
              candidateLabels: d.candidateLabels || [],
              roiHit: Boolean(d.roiHit),
              mfsrHit: Boolean(d.mfsrHit),
              rlHit: Boolean(d.rlHit),
              mfsrFrames: typeof d.mfsrFrames === 'number' ? d.mfsrFrames : 0,
              backend: 'worker',
            });
          } else {
            entry.reject(new Error(d.message || 'multi-slab worker scan error'));
          }
        });
        worker.addEventListener('error', (ev) => failAll((ev && ev.message) || 'multi-slab worker crashed'));
        worker.addEventListener('messageerror', () => failAll('multi-slab worker messageerror'));

        return { worker, caps };
      } catch (e) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        if (worker) { try { worker.terminate(); } catch { /* ignore */ } }
        workerDisabled = true;
        workerPromise = Promise.resolve(null);
        log('multi-slab worker unavailable, falling back to main thread', e);
        return null;
      }
    })();
    return workerPromise;
  }

  async function scanOnMainThread(src, scanOpts) {
    const dec = await getMainDecoder();
    try {
      const res = await mainScanner.scanMultiSlabCanvas(dec, src, {
        allowed: ALL_SCANNER_GRADERS,
        ...scanOpts,
      });
      return { ...res, backend: 'main' };
    } finally {
      releaseWorkCanvas();
    }
  }

  async function scan(src, scanOpts = {}) {
    const opts = {
      allowed: scanOpts.allowed || ALL_SCANNER_GRADERS,
      thorough: scanOpts.thorough !== false,
      scanLabels: scanOpts.scanLabels !== false,
      detectLabels: Boolean(scanOpts.detectLabels),
      targetRoi: scanOpts.targetRoi || null,
      seenKeys: Array.isArray(scanOpts.seenKeys) ? scanOpts.seenKeys : null,
      runFullFrame: scanOpts.runFullFrame !== false,
      enableMfsr: scanOpts.enableMfsr !== false,
    };
    const wc = await ensureWorker().catch(() => null);
    if (wc && activeWorker && !workerDisabled) {
      const id = nextId++;
      const isBitmap = typeof ImageBitmap !== 'undefined' && src instanceof ImageBitmap;
      try {
        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            workerDisabled = true;
            workerPromise = Promise.resolve(null);
            terminate('multi-slab worker scan timed out');
          }, jobTimeoutMs);
          pending.set(id, { resolve, reject, timer });
          try {
            if (wc.caps.offscreen2d && isBitmap) {
              activeWorker.postMessage({ type: 'scan', id, bmp: src, w: src.width, h: src.height, opts }, [src]);
            } else {
              const { buf, w, h } = extractRgbaBuffer(src);
              activeWorker.postMessage({ type: 'scan', id, rgba: buf, w, h, opts }, [buf]);
            }
          } catch (e) {
            pending.delete(id);
            clearTimeout(timer);
            const err = new Error((e && e.message) || 'multi-slab worker postMessage failed');
            err._workerFatal = true;
            reject(err);
          }
        });
      } catch (e) {
        if (!e || !e._workerFatal) throw e;
        warn('multi-slab worker failed, falling back to main thread', e);
        if (isBitmap) throw e; // transferred ImageBitmap cannot be reused
      }
    }
    return scanOnMainThread(src, opts);
  }

  return {
    warm: () => ensureWorker().then((wc) => (wc ? 'worker' : getMainDecoder().then(() => 'main'))),
    scan,
    resetMfsr,
    terminate: () => {
      workerDisabled = true;
      workerPromise = Promise.resolve(null);
      terminate();
    },
    isWorkerActive: () => Boolean(activeWorker && !workerDisabled),
  };
}
