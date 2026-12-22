/**
 * Self-contained graded card barcode decoder & multi-slab preprocessing engine.
 * Supports PSA (Code 128, ITF, QR), CGC (Code 128, QR), TAG (frosted acrylic QR),
 * and ACE (Code 39, QR) using zxing-wasm with SHA-256 verification and IndexedDB caching.
 */
(() => {
  'use strict';

  const root = typeof window !== 'undefined' ? window : self;
  const ZXING_VERSION = '3.1.8';
  const WASM_URL = `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXING_VERSION}/dist/reader/zxing_reader.wasm`;
  const WASM_SHA256 = '8451d7fe72f3d8e9ced56c7b6805e8bab88a0c218bfcd25c47c0a999e8188f3d';
  const WASM_TIMEOUT_MS = 30000;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const GRADERS = [
    { id: 'PSA', label: 'PSA', certUrl: (c) => `https://www.psacard.com/cert/${c}` },
    { id: 'TAG', label: 'TAG', certUrl: (c) => `https://my.taggrading.com/card/${c}` },
    { id: 'CGC', label: 'CGC', certUrl: (c) => `https://www.cgccards.com/certlookup/${c}/` },
    { id: 'ACE', label: 'ACE', certUrl: (c) => `https://acegrading.com/cert/${c}` },
  ];
  const GRADER_MAP = Object.fromEntries(GRADERS.map((g) => [g.id, g]));
  const ALL_GRADERS = Object.fromEntries(GRADERS.map((g) => [g.id, true]));

  const PSA_CERT_URL_RE = /(?:^|psacard\.com\/)cert\/(\d{7,10})\b/i;
  const TAG_CERT_URL_RE = /taggrading\.com\/card\/([A-Z]\d{7})\b/i;
  const CGC_CERT_URL_RE = /cgc(?:cards|comics)\.com\/certlookup\/(\d{7,12})\b/i;
  const ACE_CERT_URL_RE = /acegrading\.com\/(?:cert|verify)\/(\d{5,9})\b/i;

  /** Parse a barcode payload string -> { grader, cert } or null. */
  function parseBarcode(text, allowed = ALL_GRADERS) {
    if (!text) return null;
    const allowPsa = !allowed || allowed.PSA;
    const allowTag = !allowed || allowed.TAG;
    const allowCgc = !allowed || allowed.CGC;
    const allowAce = !allowed || allowed.ACE;
    if (allowTag) {
      const m = text.match(TAG_CERT_URL_RE);
      if (m) return { grader: 'TAG', cert: m[1].toUpperCase() };
    }
    if (allowCgc) {
      const m = text.match(CGC_CERT_URL_RE);
      if (m) return { grader: 'CGC', cert: m[1] };
    }
    if (allowAce) {
      const m = text.match(ACE_CERT_URL_RE);
      if (m) return { grader: 'ACE', cert: m[1] };
    }
    if (allowPsa) {
      const m = text.match(PSA_CERT_URL_RE);
      if (m) return { grader: 'PSA', cert: m[1] };
    }
    const t = text.trim();
    if (allowCgc && /^\d{10,12}$/.test(t)) return { grader: 'CGC', cert: t };
    if (allowAce && !allowPsa && !allowCgc && /^\d{5,9}$/.test(t)) return { grader: 'ACE', cert: t };
    if (allowPsa && /^\d{7,9}$/.test(t)) return { grader: 'PSA', cert: t };
    return null;
  }

  // ---------------------------------------------------------------------------
  // IndexedDB WASM cache + verified zxing-wasm initialization
  // ---------------------------------------------------------------------------
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('slab-case-scanner', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('kv');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('kv', mode);
        const req = fn(tx.objectStore('kv'));
        tx.oncomplete = () => { db.close(); resolve(req && req.result); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.onabort = () => { db.close(); reject(tx.error || new Error('idb aborted')); };
      };
    });
  }
  const idbGet = (k) => idb('readonly', (s) => s.get(k)).catch(() => null);
  const idbPut = (k, v) => idb('readwrite', (s) => s.put(v, k)).catch(() => null);

  async function sha256Hex(buf) {
    if (!(root.crypto && root.crypto.subtle)) return null;
    const h = await root.crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function loadWasm() {
    const key = `zxing_reader_${ZXING_VERSION}`;
    const cached = await idbGet(key);
    if (cached && cached.byteLength > 100000) {
      const u8 = ArrayBuffer.isView(cached) ? new Uint8Array(cached.buffer, cached.byteOffset, cached.byteLength) : new Uint8Array(cached);
      return u8.slice().buffer;
    }
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), WASM_TIMEOUT_MS) : null;
    try {
      const res = await fetch(WASM_URL, ctrl ? { signal: ctrl.signal } : {});
      if (!res.ok) throw new Error(`decoder download failed: HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      const hex = await sha256Hex(buf);
      if (hex && hex !== WASM_SHA256) throw new Error('decoder checksum mismatch');
      idbPut(key, buf);
      return buf;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const DEFAULT_ZX_OPTS = {
    formats: ['Code128', 'ITF', 'Code39', 'QRCode'],
    tryHarder: true,
    tryRotate: false,
    tryInvert: false,
    tryDownscale: false,
    maxNumberOfSymbols: 32,
  };

  let decoderPromise = null;
  function getDecoder() {
    if (decoderPromise) return decoderPromise;
    decoderPromise = (async () => {
      let zxErr = null;
      if (typeof root.ZXingWASM !== 'undefined') {
        try {
          const wasmBinary = await loadWasm();
          await root.ZXingWASM.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
          return {
            engine: 'zxing',
            readDetailed: async (imageData, extra) => {
              const res = await root.ZXingWASM.readBarcodes(imageData, { ...DEFAULT_ZX_OPTS, ...extra });
              return res.map((r) => ({ text: r.text, format: r.format || '', position: r.position || null }));
            },
          };
        } catch (e) {
          zxErr = e;
          console.warn('[SlabDecoder] zxing init failed', e);
        }
      } else {
        zxErr = new Error('zxing-wasm library not loaded');
      }

      if ('BarcodeDetector' in root) {
        try {
          const supported = await root.BarcodeDetector.getSupportedFormats();
          const formats = ['code_128', 'itf', 'code_39', 'qr_code'].filter((f) => supported.includes(f));
          if (formats.length) {
            const det = new root.BarcodeDetector({ formats });
            return {
              engine: 'native',
              readDetailed: async (imageData) => (await det.detect(imageData)).map((b) => {
                const pts = b.cornerPoints;
                const position = pts && pts.length >= 4
                  ? { topLeft: pts[0], topRight: pts[1], bottomRight: pts[2], bottomLeft: pts[3] }
                  : b.boundingBox
                    ? {
                        topLeft: { x: b.boundingBox.x, y: b.boundingBox.y },
                        topRight: { x: b.boundingBox.x + b.boundingBox.width, y: b.boundingBox.y },
                        bottomRight: { x: b.boundingBox.x + b.boundingBox.width, y: b.boundingBox.y + b.boundingBox.height },
                        bottomLeft: { x: b.boundingBox.x, y: b.boundingBox.y + b.boundingBox.height },
                      }
                    : null;
                return { text: b.rawValue, format: b.format || '', position };
              }),
            };
          }
        } catch (e) {
          console.warn('[SlabDecoder] BarcodeDetector failed', e);
        }
      }
      decoderPromise = null;
      throw zxErr || new Error('No barcode decoder available');
    })();
    return decoderPromise;
  }

  // ---------------------------------------------------------------------------
  // Image preprocessing primitives
  // ---------------------------------------------------------------------------
  const work = typeof document !== 'undefined'
    ? document.createElement('canvas')
    : new OffscreenCanvas(1, 1);
  const wctx = work.getContext('2d', { willReadFrequently: true });

  /** Separable Lanczos-3 resize of RGBA ImageData to grayscale ImageData (w x h). */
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
      const wts = new Array(dstLen);
      for (let d = 0; d < dstLen; d++) {
        const center = (d + 0.5) * ratio - 0.5;
        const lo = Math.max(0, Math.ceil(center - support));
        const hi = Math.min(srcLen - 1, Math.floor(center + support));
        const len = hi - lo + 1;
        const ws = new Float32Array(len);
        let sum = 0;
        for (let k = 0; k < len; k++) {
          const v = kernel((lo + k - center) / fscale);
          ws[k] = v;
          sum += v;
        }
        const inv = 1 / (sum || 1);
        for (let k = 0; k < len; k++) ws[k] *= inv;
        idx[d] = lo;
        wts[d] = ws;
      }
      return { idx, wts };
    };
    const hx = weights(sw, w);
    const tmp = new Float32Array(w * sh);
    for (let y = 0; y < sh; y++) {
      const row = y * sw;
      const dstRow = y * w;
      for (let x = 0; x < w; x++) {
        const lo = hx.idx[x];
        const ws = hx.wts[x];
        let acc = 0;
        for (let k = 0; k < ws.length; k++) acc += gray[row + lo + k] * ws[k];
        tmp[dstRow + x] = acc;
      }
    }
    const vy = weights(sh, h);
    const out = new ImageData(w, h);
    const o = out.data;
    for (let y = 0; y < h; y++) {
      const lo = vy.idx[y];
      const ws = vy.wts[y];
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let k = 0; k < ws.length; k++) acc += tmp[(lo + k) * w + x] * ws[k];
        const v = acc < 0 ? 0 : acc > 255 ? 255 : acc;
        const j = (y * w + x) * 4;
        o[j] = o[j + 1] = o[j + 2] = v;
        o[j + 3] = 255;
      }
    }
    return out;
  }

  /** Crop region r scaled by `scale` -> ImageData (`sharp` uses Lanczos-3 grayscale). */
  function grab(src, r, scale = 1, sharp = false) {
    let w = Math.max(1, Math.round(r.w * scale));
    let h = Math.max(1, Math.round(r.h * scale));
    const maxPx = 6e6;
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
      work.width = sw;
      work.height = sh;
      wctx.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);
      return lanczosGray(wctx.getImageData(0, 0, sw, sh), w, h);
    }
    work.width = w;
    work.height = h;
    wctx.imageSmoothingEnabled = true;
    wctx.imageSmoothingQuality = 'high';
    wctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, w, h);
    return wctx.getImageData(0, 0, w, h);
  }

  /** Extract red channel as grayscale so bright red PSA borders turn white and restore barcode quiet zones. */
  function redChannel(imgData) {
    const { width: w, height: h, data: s } = imgData;
    const out = new ImageData(w, h);
    const d = out.data;
    for (let i = 0; i < s.length; i += 4) {
      const v = s[i];
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    return out;
  }

  /** Horizontal unsharp + vertical row-averaging for 1D vertical barcodes. */
  function unsharp1D(imgData, amount = 2.0, vRad = 2, hRad = 2) {
    const { width: w, height: h, data: s } = imgData;
    const g = new Float32Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = s[j];
    const vs = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - vRad);
      const y1 = Math.min(h - 1, y + vRad);
      const inv = 1 / (y1 - y0 + 1);
      for (let x = 0; x < w; x++) {
        let sum = 0;
        for (let yy = y0; yy <= y1; yy++) sum += g[yy * w + x];
        vs[y * w + x] = sum * inv;
      }
    }
    const out = new ImageData(w, h);
    const d = out.data;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const xm = x >= hRad ? x - hRad : 0;
        const xp = x + hRad < w ? x + hRad : w - 1;
        const cur = vs[row + x];
        const blur = (vs[row + xm] + 2 * cur + vs[row + xp]) * 0.25;
        let v = Math.round(cur + amount * (cur - blur));
        if (v < 0) v = 0;
        else if (v > 255) v = 255;
        const j = (row + x) * 4;
        d[j] = d[j + 1] = d[j + 2] = v;
        d[j + 3] = 255;
      }
    }
    return out;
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
  /** Midtone gamma + contrast stretch (gamma=0.5 opens compressed white gaps in low-res 1D barcodes). */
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
    return out;
  }

  const INV_GAMMA_LUTS = new Map();
  /** Inverted power curve for TAG frosted white QR codes etched on clear acrylic. */
  function invGamma(imgData, exp = 2.8) {
    let lut = INV_GAMMA_LUTS.get(exp);
    if (!lut) {
      lut = new Uint8Array(256);
      for (let i = 0; i < 256; i++) lut[i] = Math.round((1 - (i / 255) ** exp) * 255);
      INV_GAMMA_LUTS.set(exp, lut);
    }
    const { width: w, height: h, data: s } = imgData;
    const out = new ImageData(w, h);
    const d = out.data;
    for (let i = 0; i < s.length; i += 4) {
      const luma = (s[i] * 77 + s[i + 1] * 150 + s[i + 2] * 29) >> 8;
      const v = lut[luma];
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
    }
    return out;
  }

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
    return out;
  }

  // ---------------------------------------------------------------------------
  // Multi-slab label detection & slab box estimation
  // ---------------------------------------------------------------------------
  function detectCandidateLabels(imgData, allowed = ALL_GRADERS) {
    const { width: W, height: H, data: d } = imgData;
    const step = Math.max(2, Math.round(Math.max(W, H) / 480));
    const sw = Math.floor(W / step);
    const sh = Math.floor(H / step);
    const n = sw * sh;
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
        if (allowed.CGC) {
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

    if (allowed.CGC) {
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
            if (checkN > 0 && darkAbove / checkN >= 0.40) {
              labels.push({ x: x0 * step, y: y0 * step, w: bw, h: bh, grader: 'CGC' });
            }
          }
        }
      }
    }
    return labels;
  }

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
   * Scan a multi-slab canvas for all readable barcodes across enabled graders.
   */
  async function scanMultiSlabCanvas(srcCanvas, opts = {}) {
    const allowed = opts.allowed || ALL_GRADERS;
    const thorough = opts.thorough !== false;
    const scanLabels = opts.scanLabels !== false;
    const isRegionAlreadyScanned = opts.isRegionAlreadyScanned || null;
    const isCancelled = opts.isCancelled || (() => false);
    const dec = await getDecoder();

    const W = srcCanvas.width;
    const H = srcCanvas.height;
    const fullImg = grab(srcCanvas, { x: 0, y: 0, w: W, h: H }, 1, false);
    const fw = fullImg.width;
    const fh = fullImg.height;
    const fScaleX = fw / W;
    const fScaleY = fh / H;

    const rawLabels = scanLabels || opts.detectLabels ? detectCandidateLabels(fullImg, allowed) : [];
    // Compute exact per-label horizontal sharpness on fullImg (~0.02ms per label) so
    // multi-frame video deduplication compares each slab's own sharpness instead of whole-frame average!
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
          const diff = d[p1] - d[p0]; // Red channel: crisp bars on both PSA & CGC
          sum += diff * diff;
          cnt++;
        }
      }
      return cnt ? sum / cnt : 0;
    };
    const candidateLabels = rawLabels.map((l) => {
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

    const formats = [];
    if (allowed.PSA || allowed.CGC) formats.push('Code128');
    if (allowed.PSA) formats.push('ITF');
    if (allowed.ACE) formats.push('Code39');
    if (allowed.PSA || allowed.CGC || allowed.TAG || allowed.ACE) formats.push('QRCode');
    const uniqueFormats = [...new Set(formats)];
    if (!uniqueFormats.length) return { detections: [], candidateLabels };

    const hitsByKey = new Map();
    const recordHit = (parsed, format, pos, offX, offY, scaleX, scaleY, matchedLabel = null) => {
      if (!parsed || !pos || !pos.topLeft) return;
      const pts = [pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft]
        .filter(Boolean)
        .map((p) => ({ x: p.x / scaleX + offX, y: p.y / scaleY + offY }));
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const bx = Math.min(...xs);
      const by = Math.min(...ys);
      const barcodeBox = { x: bx, y: by, w: Math.max(4, Math.max(...xs) - bx), h: Math.max(4, Math.max(...ys) - by), quad: pts };
      const cx = bx + barcodeBox.w * 0.5;
      const cy = by + barcodeBox.h * 0.5;
      const lbl = matchedLabel || candidateLabels.find((l) =>
        cx >= l.x - 16 && cx <= l.x + l.w + 16 && cy >= l.y - 16 && cy <= l.y + l.h + 16,
      ) || null;
      const slabBox = estimateSlabBox(parsed.grader, barcodeBox, lbl, W, H);
      const key = `${parsed.grader}:${parsed.cert}`;
      const existing = hitsByKey.get(key);
      if (!existing || (!existing.labelBox && lbl)) {
        const g = GRADER_MAP[parsed.grader];
        hitsByKey.set(key, {
          grader: parsed.grader,
          cert: parsed.cert,
          certUrl: g ? g.certUrl(parsed.cert) : '#',
          format: format || 'Barcode',
          source: 'barcode',
          barcodeBox,
          slabBox,
          labelBox: lbl,
        });
      }
    };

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
        const parsed = parseBarcode(r.text, allowed);
        if (parsed) recordHit(parsed, r.format, r.position, 0, top / fScaleY, fScaleX, fScaleY);
      }
      if (allowed.PSA) {
        const redRes = await dec.readDetailed(redChannel(band), { ...baseOpts, tryRotate: false });
        for (const r of redRes) {
          const parsed = parseBarcode(r.text, allowed);
          if (parsed) recordHit(parsed, r.format, r.position, 0, top / fScaleY, fScaleX, fScaleY);
        }
      }
      if (top + h >= fh) break;
      await sleep(0);
    }

    // Pass 2: Targeted enhancement on each unread detected label (quiet-zone pad + 3x Lanczos + dual unsharp1D & vertical row-averaging).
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
        const rawCrop = grab(srcCanvas, cropRect, 1, false);
        const chanCrop = isCgc ? rawCrop : redChannel(rawCrop);
        const padded = padWhite(chanCrop, padX, padY);
        const up = lanczosGray(padded, Math.round(padded.width * scale), Math.round(padded.height * scale));
        const sharp1 = unsharp1D(up, 2.0, 1, 1);
        const gamma1 = gammaContrast(sharp1, 0.5);
        const rowAvgUp = gammaContrast(unsharp1D(up, 3.8, Math.round(scale * 1.5), 2), 0.5);

        let foundInLabel = false;
        const cands = thorough ? [gamma1, rowAvgUp, sharp1, up] : [gamma1, rowAvgUp, sharp1];
        for (const cand of cands) {
          for (const bin of ['LocalAverage', 'FixedThreshold']) {
            const res = await dec.readDetailed(cand, { ...labelOpts, binarizer: bin });
            for (const r of res) {
              const parsed = parseBarcode(r.text, allowed);
              if (!parsed) continue;
              recordHit(parsed, r.format, r.position, cropRect.x - padX, cropRect.y - padY, scale, scale, lbl);
              foundInLabel = true;
            }
            if (foundInLabel) break;
          }
          if (foundInLabel) break;
        }
        await sleep(0);
      }
    }

    // Pass 3: TAG frosted acrylic QR specialist pass when thorough mode & TAG enabled.
    if (thorough && allowed.TAG) {
      const tagOpts = { formats: ['QRCode'], tryHarder: true, tryRotate: true, tryInvert: false, tryDownscale: true, maxNumberOfSymbols: 16 };
      const scale = W < 1600 ? 2 : 1;
      const qrBandH = Math.min(H, Math.round(H * 0.55));
      for (let top = 0; top < H; top += Math.max(200, Math.round(qrBandH * 0.75))) {
        if (isCancelled()) break;
        const h = Math.min(qrBandH, H - top);
        const up = grab(srcCanvas, { x: 0, y: top, w: W, h }, scale, scale > 1);
        for (const exp of [2.4, 3.6]) {
          const res = await dec.readDetailed(invGamma(up, exp), { ...tagOpts, binarizer: 'LocalAverage' });
          for (const r of res) {
            const parsed = parseBarcode(r.text, { TAG: true });
            if (parsed) recordHit(parsed, r.format, r.position, 0, top, scale, scale);
          }
        }
        if (top + h >= H) break;
        await sleep(0);
      }
    }

    work.width = 0;
    work.height = 0;
    return { detections: [...hitsByKey.values()], candidateLabels };
  }

  root.SlabDecoder = {
    GRADERS,
    GRADER_MAP,
    ALL_GRADERS,
    parseBarcode,
    getDecoder,
    grab,
    lanczosGray,
    redChannel,
    unsharp1D,
    measureHorizSharpness,
    gammaContrast,
    invGamma,
    padWhite,
    detectCandidateLabels,
    estimateSlabBox,
    scanMultiSlabCanvas,
  };
})();
