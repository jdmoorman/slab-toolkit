import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { ensureImageData } from './helpers/mock-dom.mjs';
import { parseBarcode } from '../src/config.js';
import { createScanPipeline } from '../src/barcode/pipeline.js';
import { buildWorkerScript } from '../src/barcode/worker.js';

const ImageDataCtor = ensureImageData();

function makeFlatSrc(w, h, r = 200, g = 200, b = 200) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}

function drawFromSrc(src, sx, sy, sw, sh, dw, dh) {
  const out = new ImageDataCtor(dw, dh);
  for (let y = 0; y < dh; y++) {
    const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy + (y / dh) * sh)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx + (x / dw) * sw)));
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

describe('barcode/pipeline: pass ordering, lazy evaluation, and verification', () => {
  it('stops on first PSA native hit without calling expensive later passes (lazy evaluation)', async () => {
    let drawCalls = 0;
    let readCalls = 0;
    const pipeline = createScanPipeline({
      drawRegion: (...args) => { drawCalls++; return drawFromSrc(...args); },
      yieldDecode: () => Promise.resolve(),
      parseBarcode,
    });
    const src = makeFlatSrc(400, 500);
    const dec = {
      read: async () => [],
      readDetailed: async () => {
        readCalls++;
        return [{
          text: '123456789',
          format: 'Code128',
          lineCount: 10,
          position: {
            topLeft: { x: 10, y: 10 },
            topRight: { x: 300, y: 10 },
            bottomRight: { x: 300, y: 40 },
            bottomLeft: { x: 10, y: 40 },
          },
        }];
      },
    };
    const res = await pipeline.runGraderOrder(dec, src, 400, 500, ['PSA', 'TAG', 'CGC', 'ACE']);
    assert.deepEqual(res, { g: 'PSA', c: ['123456789'] });
    assert.equal(readCalls, 1, 'should return immediately on first clean 1x read');
    assert.equal(drawCalls, 1, 'should not draw label or upscaled crops after immediate hit');
  });

  it('re-verifies narrow/low-lineCount 1x PSA Code 128-C reads at 2x/3x Lanczos and corrects leading-zero collision', async () => {
    let call = 0;
    const pipeline = createScanPipeline({
      drawRegion: drawFromSrc,
      yieldDecode: () => Promise.resolve(),
      parseBarcode,
    });
    const src = makeFlatSrc(400, 500);
    const dec = {
      read: async () => [],
      readDetailed: async (_imgData, extra) => {
        call++;
        if (call === 1) {
          // Simulate narrow 1x Code 128-C collision (leading-zero 9-digit cert)
          return [{
            text: '036685012',
            format: 'Code128',
            lineCount: 4,
            position: {
              topLeft: { x: 40, y: 20 },
              topRight: { x: 180, y: 20 },
              bottomRight: { x: 180, y: 45 },
              bottomLeft: { x: 40, y: 45 },
            },
          }];
        }
        // 3x Lanczos verification votes across LocalAverage + FixedThreshold
        if (extra && extra.binarizer === 'LocalAverage') {
          return [{ text: '136185012', format: 'Code128', lineCount: 9, position: null }];
        }
        if (extra && extra.binarizer === 'FixedThreshold') {
          return [{ text: '136185012', format: 'Code128', lineCount: 8, position: null }];
        }
        return [];
      },
    };
    const res = await pipeline.scanPsaBarcode(dec, src, 400, 500);
    assert.deepEqual(res, { g: 'PSA', c: ['136185012'] });
    assert.equal(call, 3, '1x initial hit + 2 upscaled binarizer verification reads');
  });

  it('supports TAG QR, CGC barcode, and ACE barcode pipelines in order', async () => {
    const pipeline = createScanPipeline({
      drawRegion: drawFromSrc,
      yieldDecode: () => Promise.resolve(),
      parseBarcode,
    });
    const src = makeFlatSrc(300, 400);

    const tagDec = {
      read: async () => ['https://my.taggrading.com/card/A1234567'],
    };
    assert.deepEqual(await pipeline.runGraderOrder(tagDec, src, 300, 400, ['TAG']), { g: 'TAG', c: ['A1234567'] });

    const cgcDec = {
      read: async () => ['4012345678'],
    };
    assert.deepEqual(await pipeline.runGraderOrder(cgcDec, src, 300, 400, ['CGC']), { g: 'CGC', c: ['4012345678'] });

    const aceDec = {
      read: async () => ['https://acegrading.com/cert/987654'],
    };
    assert.deepEqual(await pipeline.runGraderOrder(aceDec, src, 300, 400, ['ACE']), { g: 'ACE', c: ['987654'] });
  });

  it('trusts PSA QR immediately without 1D re-verification', async () => {
    let calls = 0;
    const pipeline = createScanPipeline({
      drawRegion: drawFromSrc,
      yieldDecode: () => Promise.resolve(),
      parseBarcode,
    });
    const src = makeFlatSrc(300, 400);
    const dec = {
      read: async () => [],
      readDetailed: async () => {
        calls++;
        return [{ text: 'https://www.psacard.com/cert/87654321/psa', format: 'QRCode', lineCount: 1, position: null }];
      },
    };
    assert.deepEqual(await pipeline.scanPsaBarcode(dec, src, 300, 400), { g: 'PSA', c: ['87654321'] });
    assert.equal(calls, 1);
  });
});

describe('barcode/worker: buildWorkerScript in real Node worker_threads', () => {
  it('executes with zero ReferenceError and matches main-thread pipeline across all graders', async () => {
    const mockZxing = `
      self.ZXingWASM = {
        async prepareZXingModule() {},
        async readBarcodes(_imgData) {
          if (self.__mode === 'PSA') return [{ text: '123456789', format: 'Code128', lineCount: 10, position: { topLeft: { x: 5, y: 5 }, topRight: { x: 295, y: 5 }, bottomRight: { x: 295, y: 35 }, bottomLeft: { x: 5, y: 35 } } }];
          if (self.__mode === 'TAG') return [{ text: 'https://my.taggrading.com/card/Z7654321', format: 'QRCode', lineCount: 8, position: null }];
          if (self.__mode === 'CGC') return [{ text: '4012345678', format: 'Code128', lineCount: 8, position: null }];
          if (self.__mode === 'ACE') return [{ text: 'https://acegrading.com/cert/555444', format: 'QRCode', lineCount: 8, position: null }];
          return [];
        },
      };
    `;
    const workerScript = buildWorkerScript(mockZxing);
    assert.ok(!workerScript.includes('__name('));

    const runner = `
      import { parentPort } from 'node:worker_threads';
      globalThis.self = globalThis;
      globalThis.ImageData = class ImageData {
        constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); }
      };
      globalThis.self.postMessage = (m) => parentPort.postMessage(m);
      parentPort.on('message', (data) => {
        if (data && data.__setMode) { globalThis.self.__mode = data.__setMode; return; }
        if (typeof globalThis.self.onmessage === 'function') globalThis.self.onmessage({ data });
      });
    ` + workerScript;

    const worker = new Worker(runner, { eval: true });
    const nextMsg = () => new Promise((resolve, reject) => {
      const onMsg = (m) => { worker.off('error', onErr); resolve(m); };
      const onErr = (e) => { worker.off('message', onMsg); reject(e); };
      worker.once('message', onMsg);
      worker.once('error', onErr);
    });

    try {
      const readyP = nextMsg();
      worker.postMessage({ type: 'init', wasmBinary: new ArrayBuffer(8), zxOptions: {} });
      const ready = await readyP;
      assert.equal(ready.type, 'ready');

      const W = 160;
      const H = 100;
      const mainPipeline = createScanPipeline({
        drawRegion: drawFromSrc,
        yieldDecode: () => Promise.resolve(),
        parseBarcode,
      });
      const src = makeFlatSrc(W, H, 210, 30, 30);

      for (const [mode, order, expected] of [
        ['PSA', ['PSA'], { g: 'PSA', c: ['123456789'] }],
        ['TAG', ['TAG'], { g: 'TAG', c: ['Z7654321'] }],
        ['CGC', ['CGC'], { g: 'CGC', c: ['4012345678'] }],
        ['ACE', ['ACE'], { g: 'ACE', c: ['555444'] }],
        ['NONE', ['PSA', 'TAG', 'CGC', 'ACE'], { g: null, c: [] }],
      ]) {
        worker.postMessage({ __setMode: mode });
        const msgP = nextMsg();
        const copy = new Uint8ClampedArray(src.data).buffer;
        worker.postMessage({ type: 'scan', id: mode, rgba: copy, w: W, h: H, order }, [copy]);
        const msg = await msgP;
        assert.equal(msg.type, 'result', `worker error for ${mode}: ${JSON.stringify(msg)}`);
        assert.deepEqual(msg.res, expected);

        // Compare against main-thread pipeline with equivalent mock decoder
        const mainDec = {
          read: async () => (
            mode === 'PSA' ? ['123456789']
              : mode === 'TAG' ? ['https://my.taggrading.com/card/Z7654321']
                : mode === 'CGC' ? ['4012345678']
                  : mode === 'ACE' ? ['https://acegrading.com/cert/555444'] : []
          ),
          readDetailed: async () => (
            mode === 'PSA'
              ? [{ text: '123456789', format: 'Code128', lineCount: 10, position: { topLeft: { x: 5, y: 5 }, topRight: { x: 295, y: 5 }, bottomRight: { x: 295, y: 35 }, bottomLeft: { x: 5, y: 35 } } }]
              : []
          ),
        };
        const mainRes = await mainPipeline.runGraderOrder(mainDec, src, W, H, order);
        assert.deepEqual(msg.res, mainRes);
      }
    } finally {
      await worker.terminate();
    }
  });
});
