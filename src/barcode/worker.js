import {
  ACE_CERT_URL_RE,
  CGC_CERT_URL_RE,
  GRADERS,
  IMG_TIMEOUT_MS,
  PSA_CERT_URL_RE,
  TAG_CERT_URL_RE,
  WASM_SHA256,
  WASM_TIMEOUT_MS,
  WASM_URL,
  WORKER_INIT_TIMEOUT_MS,
  WORKER_JOB_TIMEOUT_MS,
  ZXING_JS_URL,
  ZXING_VERSION,
  ZX_OPTIONS,
  imgUrl,
  log,
  parseBarcode,
  sleep,
  warn,
} from '../config.js';
import { fetchWithTimeout, gmRequest, sha256Hex, toArrayBuffer } from '../network.js';
import { appState, decodeQueue, idbGet, idbPut, notifyPanelUpdate, status } from '../storage.js';
import { createImageKernels } from '../image/kernels.js';
import { createScanPipeline, createScanPipelineRaw } from './pipeline.js';

// ---------------------------------------------------------------------------
// Barcode decoder (zxing-wasm, with the browser's BarcodeDetector as a fallback)
// ---------------------------------------------------------------------------
export async function loadWasm() {
  const key = `zxing_reader_${ZXING_VERSION}`;
  const cached = await idbGet(key);
  if (cached && cached.byteLength > 100000) return toArrayBuffer(cached);
  let buf;
  try {
    buf = toArrayBuffer(await gmRequest(WASM_URL, 'arraybuffer', WASM_TIMEOUT_MS));
  } catch (e) {
    log('GM download of decoder failed, trying fetch()', e);
    const res = await fetchWithTimeout(WASM_URL, {}, WASM_TIMEOUT_MS);
    if (!res.ok) throw new Error(`decoder download failed: HTTP ${res.status}`);
    buf = await res.arrayBuffer();
  }
  const hex = await sha256Hex(buf);
  if (hex && hex !== WASM_SHA256) throw new Error('decoder download was corrupted (checksum mismatch)');
  idbPut(key, buf);
  return buf;
}

export async function loadZxingJs() {
  const key = `zxing_reader_js_${ZXING_VERSION}`;
  const cached = await idbGet(key);
  if (typeof cached === 'string' && cached.length > 10000 && cached.includes('ZXingWASM')) return cached;
  let code;
  try {
    code = await gmRequest(ZXING_JS_URL, 'text', WASM_TIMEOUT_MS);
  } catch (e) {
    log('GM download of decoder JS failed, trying fetch()', e);
    const res = await fetchWithTimeout(ZXING_JS_URL, {}, WASM_TIMEOUT_MS);
    if (!res.ok) throw new Error(`decoder JS download failed: HTTP ${res.status}`);
    code = await res.text();
  }
  if (typeof code !== 'string' || code.length <= 10000 || !code.includes('ZXingWASM')) {
    throw new Error('decoder JS download was invalid');
  }
  idbPut(key, code);
  return code;
}

let decoderPromise = null;
export function getDecoder() {
  if (decoderPromise) return decoderPromise;
  decoderPromise = (async () => {
    let zxErr = null;
    if (typeof ZXingWASM !== 'undefined') {
      try {
        status.decoder = 'loading…';
        notifyPanelUpdate();
        const wasmBinary = await loadWasm();
        await ZXingWASM.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
        status.decoder = 'ready (zxing)';
        notifyPanelUpdate();
        return {
          read: async (imageData, extra) => {
            const res = await ZXingWASM.readBarcodes(imageData, { ...ZX_OPTIONS, ...extra });
            return res.map((r) => r.text);
          },
          readDetailed: async (imageData, extra) => {
            const res = await ZXingWASM.readBarcodes(imageData, { ...ZX_OPTIONS, ...extra });
            return res.map((r) => ({
              text: r.text,
              format: r.format || '',
              lineCount: r.lineCount || 0,
              position: r.position || null,
            }));
          },
        };
      } catch (e) {
        zxErr = e;
        warn('zxing failed to initialise', e);
      }
    } else {
      zxErr = new Error('zxing library did not load (@require)');
    }
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const formats = ['code_128', 'itf', 'qr_code'].filter((f) => supported.includes(f));
        if (formats.length) {
          const det = new window.BarcodeDetector({ formats });
          status.decoder = `ready (built-in; zxing failed: ${zxErr && zxErr.message})`;
          notifyPanelUpdate();
          return {
            read: async (imageData) => (await det.detect(imageData)).map((b) => b.rawValue),
            readDetailed: async (imageData) => (await det.detect(imageData)).map((b) => {
              const bb = b.boundingBox;
              return {
                text: b.rawValue,
                format: b.format === 'qr_code' ? 'QRCode' : (b.format || ''),
                lineCount: 10,
                position: bb ? {
                  topLeft: { x: bb.x, y: bb.y },
                  topRight: { x: bb.x + bb.width, y: bb.y },
                  bottomRight: { x: bb.x + bb.width, y: bb.y + bb.height },
                  bottomLeft: { x: bb.x, y: bb.y + bb.height },
                } : null,
              };
            }),
          };
        }
      } catch (e) {
        warn('built-in BarcodeDetector failed', e);
      }
    }
    status.decoder = `FAILED: ${zxErr && zxErr.message}`;
    notifyPanelUpdate();
    decoderPromise = null; // allow subsequent retries if network recovers
    throw zxErr || new Error('no barcode decoder available');
  })();
  return decoderPromise;
}

// ---------------------------------------------------------------------------
// Image loading + decoding pipeline
// ---------------------------------------------------------------------------
let work = null;
let wctx = null;
let activeScans = 0;

function getWorkCanvas() {
  if (!work) {
    work = document.createElement('canvas');
    wctx = work.getContext('2d', { willReadFrequently: true });
  }
  return { work, wctx };
}

export function releaseWorkCanvas() {
  if (activeScans === 0 && work) {
    work.width = 0;
    work.height = 0;
  }
}

export function loadImg(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous'; // i.ebayimg.com sends Access-Control-Allow-Origin: *
    img.decoding = 'async';
    const timer = setTimeout(() => { img.src = ''; reject(new Error('image load timed out')); }, IMG_TIMEOUT_MS);
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); reject(new Error('image failed to load')); };
    img.src = url;
  });
}

const readableOrigins = new Set();
export function originOf(url) {
  try { return new URL(url, typeof location !== 'undefined' ? location.href : undefined).origin; } catch { return ''; }
}

export function canReadPixels(src, url) {
  const origin = url ? originOf(url) : '';
  if (origin && readableOrigins.has(origin) && (src.naturalWidth || src.width) > 0) return true;
  try {
    const { work: c, wctx: ctx } = getWorkCanvas();
    c.width = c.height = 1;
    ctx.drawImage(src, 0, 0, 1, 1);
    ctx.getImageData(0, 0, 1, 1);
    if (origin) readableOrigins.add(origin);
    return true;
  } catch {
    return false;
  }
}

export async function decodePhotoBlob(buf) {
  const blob = new Blob([buf]);
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    return { src: bmp, w: bmp.width, h: bmp.height, isBitmap: true, release: () => bmp.close && bmp.close() };
  }
  const blobUrl = URL.createObjectURL(blob);
  try {
    const img = await loadImg(blobUrl);
    return { src: img, w: img.naturalWidth, h: img.naturalHeight, isBitmap: false, release: () => { img.src = ''; URL.revokeObjectURL(blobUrl); } };
  } catch (e) {
    URL.revokeObjectURL(blobUrl);
    throw e;
  }
}

/** Full-size listing photo as something drawable on a canvas. */
export async function loadPhoto(imgId) {
  const webpUrl = imgUrl(imgId, 'webp');
  try {
    const img = await loadImg(webpUrl);
    if (typeof createImageBitmap === 'function') {
      try {
        const bmp = await createImageBitmap(img);
        img.src = '';
        if (canReadPixels(bmp, webpUrl)) {
          return { src: bmp, w: bmp.width, h: bmp.height, isBitmap: true, release: () => bmp.close && bmp.close() };
        }
        if (bmp.close) bmp.close();
      } catch {
        // Fall back to direct <img> readback below if createImageBitmap is rejected.
      }
    }
    if (img.src && canReadPixels(img, webpUrl)) {
      return { src: img, w: img.naturalWidth, h: img.naturalHeight, isBitmap: false, release: () => { img.src = ''; } };
    }
    img.src = '';
  } catch (e) {
    log('plain image load failed, falling back to GM request', imgId, e);
  }
  try {
    const buf = toArrayBuffer(await gmRequest(webpUrl, 'arraybuffer', IMG_TIMEOUT_MS));
    return await decodePhotoBlob(buf);
  } catch (e) {
    // Some older eBay photos only exist as .jpg, not .webp.
    if (e && e.httpStatus === 404) {
      const jpgUrl = imgUrl(imgId, 'jpg');
      try {
        const buf = toArrayBuffer(await gmRequest(jpgUrl, 'arraybuffer', IMG_TIMEOUT_MS));
        return await decodePhotoBlob(buf);
      } catch {
        throw e; // preserve original 404 error
      }
    }
    throw e;
  }
}

let lastScrollAt = 0;
export const SCROLL_YIELD_WINDOW_MS = 180;
export const SCROLL_PAUSE_MS = 32;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('scroll', () => { lastScrollAt = Date.now(); }, { passive: true });
}

/** Yield cleanly between decode passes, pausing briefly during active scrolling to keep frames smooth. */
export function yieldDecode() {
  if (lastScrollAt > 0 && Date.now() - lastScrollAt < SCROLL_YIELD_WINDOW_MS) {
    if (typeof requestAnimationFrame === 'function') {
      return new Promise((r) => requestAnimationFrame(() => setTimeout(r, SCROLL_PAUSE_MS)));
    }
    return sleep(SCROLL_PAUSE_MS);
  }
  if (typeof scheduler !== 'undefined' && scheduler && typeof scheduler.yield === 'function') {
    return scheduler.yield();
  }
  return sleep(0);
}

export function drawRegionMainThread(src, sx, sy, sw, sh, dw, dh, smooth) {
  const { work: c, wctx: ctx } = getWorkCanvas();
  c.width = dw;
  c.height = dh;
  if (smooth) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
  }
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
  return ctx.getImageData(0, 0, dw, dh);
}

export const mainPipeline = createScanPipeline({
  drawRegion: drawRegionMainThread,
  yieldDecode,
  parseBarcode,
});

export const {
  grab,
  findLabel,
} = mainPipeline;

export async function decodePhotoMainThread(dec, photo, order) {
  activeScans++;
  try {
    return await mainPipeline.runGraderOrder(dec, photo.src, photo.w, photo.h, order);
  } finally {
    activeScans--;
    releaseWorkCanvas();
  }
}

// ---------------------------------------------------------------------------
// Persistent Blob Web Worker offload (with automatic main-thread fallback)
// ---------------------------------------------------------------------------
export function buildWorkerScript(zxingJsCode) {
  const workerMain = (createPipelineFn, createKernelsFn, parseBarcodeFn) => {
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

    const pipeline = createPipelineFn({
      drawRegion: drawRegionWorker,
      yieldDecode: () => Promise.resolve(),
      parseBarcode: parseBarcodeFn,
      createKernels: createKernelsFn,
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
            throw new Error('ZXingWASM unavailable in worker');
          }
          const baseOpts = msg.zxOptions || {};
          await zx.prepareZXingModule({ overrides: { wasmBinary: msg.wasmBinary }, fireImmediately: true });
          dec = {
            read: async (imageData, extra) => {
              const res = await zx.readBarcodes(imageData, { ...baseOpts, ...extra });
              return res.map((r) => r.text);
            },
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
      if (msg.type === 'scan') {
        jobChain = jobChain.then(async () => {
          try {
            if (!dec) throw new Error('worker decoder not initialized');
            const src = msg.bmp || { _rgba: true, width: msg.w, height: msg.h, data: new Uint8ClampedArray(msg.rgba) };
            const res = await pipeline.runGraderOrder(dec, src, msg.w, msg.h, msg.order || []);
            self.postMessage({ type: 'result', id: msg.id, res });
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
    `const __parseBarcode = (${parseBarcode.toString()});`,
    `const __createImageKernels = (${createImageKernels.toString()});`,
    `const __createScanPipeline = (${createScanPipelineRaw.toString()});`,
  ].join('\n');

  return `${zxingJsCode}\n;(() => {\n${preamble}\n;(${workerMain.toString()})(__createScanPipeline, __createImageKernels, __parseBarcode);\n})();\n`;
}

let workerPromise = null;
let workerDisabled = false;
let activeWorker = null;
let workerCleanupWired = false;

export function teardownWorker(reason) {
  if (activeWorker) {
    try { activeWorker.terminate(); } catch { /* ignore */ }
    activeWorker = null;
  }
  if (reason) log('decode worker disabled, using main-thread fallback:', reason);
}

export function getWorkerDecoder() {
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
      status.decoder = 'loading…';
      notifyPanelUpdate();
      const [zxingJsCode, wasmBinary] = await Promise.all([loadZxingJs(), loadWasm()]);
      const script = buildWorkerScript(zxingJsCode);
      blobUrl = URL.createObjectURL(new Blob([script], { type: 'application/javascript' }));
      worker = new Worker(blobUrl);
      URL.revokeObjectURL(blobUrl);
      blobUrl = null;

      const caps = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('worker init timed out')), WORKER_INIT_TIMEOUT_MS);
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
            reject(new Error(d.message || 'worker init error'));
          }
        };
        const onErr = (ev) => {
          clearTimeout(timer);
          worker.removeEventListener('message', onMsg);
          worker.removeEventListener('error', onErr);
          reject(new Error((ev && ev.message) || 'worker error during init'));
        };
        worker.addEventListener('message', onMsg);
        worker.addEventListener('error', onErr);
        const wasmCopy = wasmBinary.slice(0);
        worker.postMessage({ type: 'init', wasmBinary: wasmCopy, zxOptions: ZX_OPTIONS }, [wasmCopy]);
      });

      activeWorker = worker;
      if (!workerCleanupWired && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        workerCleanupWired = true;
        window.addEventListener('pagehide', () => teardownWorker());
      }

      let nextId = 1;
      const pending = new Map();
      const failAll = (msg) => {
        workerDisabled = true;
        workerPromise = Promise.resolve(null);
        teardownWorker(msg);
        for (const [, entry] of pending) {
          clearTimeout(entry.timer);
          const err = new Error(msg);
          err._workerFatal = true;
          entry.reject(err);
        }
        pending.clear();
      };

      worker.addEventListener('message', (ev) => {
        const d = ev.data;
        if (!d || d.id == null) return;
        const entry = pending.get(d.id);
        if (!entry) return;
        pending.delete(d.id);
        clearTimeout(entry.timer);
        if (d.type === 'result') entry.resolve(d.res);
        else entry.reject(new Error(d.message || 'worker scan error'));
      });
      worker.addEventListener('error', (ev) => failAll((ev && ev.message) || 'worker crashed'));
      worker.addEventListener('messageerror', () => failAll('worker messageerror'));

      status.decoder = 'ready (zxing worker)';
      notifyPanelUpdate();
      return {
        caps,
        scan(photo, order) {
          if (workerDisabled || !activeWorker) {
            const err = new Error('worker unavailable');
            err._workerFatal = true;
            return Promise.reject(err);
          }
          const id = nextId++;
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              failAll('worker scan timed out');
            }, WORKER_JOB_TIMEOUT_MS);
            pending.set(id, { resolve, reject, timer });
            try {
              if (caps.offscreen2d && photo.isBitmap) {
                photo.transferred = true;
                worker.postMessage({ type: 'scan', id, bmp: photo.src, w: photo.w, h: photo.h, order }, [photo.src]);
              } else {
                const { work: c, wctx: ctx } = getWorkCanvas();
                c.width = photo.w;
                c.height = photo.h;
                ctx.drawImage(photo.src, 0, 0, photo.w, photo.h);
                const raw = ctx.getImageData(0, 0, photo.w, photo.h);
                if (activeScans === 0) { c.width = 0; c.height = 0; }
                const buf = raw.data.buffer;
                worker.postMessage({ type: 'scan', id, rgba: buf, w: photo.w, h: photo.h, order }, [buf]);
              }
            } catch (e) {
              photo.transferred = false;
              failAll((e && e.message) || 'worker postMessage failed');
            }
          });
        },
      };
    } catch (e) {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      if (worker) { try { worker.terminate(); } catch { /* ignore */ } }
      workerDisabled = true;
      workerPromise = Promise.resolve(null);
      log('decode worker unavailable, falling back to main thread', e);
      return null;
    }
  })();
  return workerPromise;
}

export function warmDecoder() {
  getWorkerDecoder()
    .then((wc) => { if (!wc) return getDecoder(); })
    .catch(() => getDecoder().catch(() => {}));
}

/**
 * Try progressively more expensive crops/scales until a cert barcode/QR is read.
 * Runs enabled grader pipelines, prioritizing `hintGrader` when known from the title.
 */
export async function scanPhoto(imgId, hintGrader = null, allowed = appState.settings.graders) {
  const order = [];
  if (hintGrader && allowed[hintGrader]) order.push(hintGrader);
  for (const g of GRADERS) {
    if (allowed[g.id] && !order.includes(g.id)) order.push(g.id);
  }
  if (!order.length) return { g: null, c: [] };

  const [workerClient, photo] = await Promise.all([
    getWorkerDecoder().catch(() => null),
    loadPhoto(imgId),
  ]);
  let released = false;
  const releasePhoto = () => {
    if (!released) {
      released = true;
      photo.release();
    }
  };
  try {
    if (workerClient) {
      try {
        return await workerClient.scan(photo, order);
      } catch (e) {
        if (!e || !e._workerFatal) throw e;
        warn('worker scan failed, falling back to main thread', e);
        if (photo.transferred) {
          releasePhoto();
          const dec = await getDecoder();
          const retryPhoto = await loadPhoto(imgId);
          try {
            return await decodeQueue.run(() => decodePhotoMainThread(dec, retryPhoto, order));
          } finally {
            retryPhoto.release();
          }
        }
      }
    }
    const dec = await getDecoder();
    return await decodeQueue.run(() => decodePhotoMainThread(dec, photo, order));
  } finally {
    releasePhoto();
  }
}
