/**
 * Dedicated Web Worker for off-thread live camera barcode & label scanning.
 * Keeps the 4K mobile camera viewfinder & live stitch mini-map smooth at 30-60 fps.
 */
'use strict';

importScripts(
  'https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.8/dist/iife/reader/index.js',
  'scanner-decoder.js',
);

const workCanvas = new OffscreenCanvas(1, 1);
const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });

// Pre-warm ZXing WASM (pulls from IndexedDB cache instantaneously if already fetched)
const readyPromise = self.SlabDecoder.getDecoder().catch((err) => {
  console.warn('[SlabWorker] decoder init error', err);
  return null;
});

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === 'init') {
    const dec = await readyPromise;
    self.postMessage({ type: 'ready', ok: !!dec, engine: dec ? dec.engine : null });
    return;
  }

  if (msg.type === 'scan') {
    const { id, bitmap, allowed, scanLabels, detectLabels, thorough } = msg;
    try {
      await readyPromise;
      workCanvas.width = bitmap.width;
      workCanvas.height = bitmap.height;
      workCtx.drawImage(bitmap, 0, 0);
      bitmap.close();

      const { detections, candidateLabels } = await self.SlabDecoder.scanMultiSlabCanvas(workCanvas, {
        allowed,
        thorough: !!thorough,
        scanLabels: !!scanLabels,
        detectLabels: detectLabels !== false,
      });

      self.postMessage({
        type: 'result',
        id,
        detections,
        candidateLabels,
      });
    } catch (err) {
      try { if (bitmap && bitmap.close) bitmap.close(); } catch { /* ignore */ }
      self.postMessage({
        type: 'result',
        id,
        detections: [],
        candidateLabels: [],
        error: err && err.message ? err.message : String(err),
      });
    }
  }
};
