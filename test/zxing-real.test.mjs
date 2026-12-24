import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { ensureImageData } from './helpers/mock-dom.mjs';
import { WASM_SHA256, ZX_OPTIONS, parseBarcode } from '../src/config.js';
import { createScanPipeline } from '../src/barcode/pipeline.js';
import { ALL_SCANNER_GRADERS } from '../src/scanner/graders.js';
import { LIVE_TARGET_ROI, MULTI_SLAB_ZX_OPTIONS, createMultiSlabScanner } from '../src/scanner/multi-slab.js';

const ImageDataCtor = ensureImageData();
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const LOCAL_WASM_PATH = resolve(ROOT, 'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');

// ---------------------------------------------------------------------------
// Minimal pure-JS ISO/IEC 15417 Code 128 (Set C + Set B) pixel renderer
// ---------------------------------------------------------------------------
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_B = 104;
const START_C = 105;
const CODE_B = 100;
const STOP = 106;

/** Encode numeric (or ASCII) text into Code 128 module runs (using Set C + Set B for odd digits like real PSA slabs). */
function encodeCode128Modules(text) {
  const s = String(text);
  const codes = [];
  if (/^\d{2,}$/.test(s)) {
    codes.push(START_C);
    let i = 0;
    while (i + 1 < s.length) {
      codes.push(Number(s.slice(i, i + 2)));
      i += 2;
    }
    if (i < s.length) {
      codes.push(CODE_B);
      codes.push(s.charCodeAt(i) - 32);
    }
  } else {
    codes.push(START_B);
    for (let i = 0; i < s.length; i++) {
      codes.push(s.charCodeAt(i) - 32);
    }
  }
  let sum = codes[0];
  for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
  codes.push(sum % 103);
  codes.push(STOP);

  const modules = [];
  for (const code of codes) {
    const pat = CODE128_PATTERNS[code];
    let isBar = true;
    for (let i = 0; i < pat.length; i++) {
      const count = Number(pat[i]);
      for (let k = 0; k < count; k++) modules.push(isBar ? 1 : 0);
      isBar = !isBar;
    }
  }
  return modules;
}

// ---------------------------------------------------------------------------
// Synthetic RGBA slab drawing helpers
// ---------------------------------------------------------------------------
function makeCanvasImage(w, h, r = 90, g = 90, b = 90) {
  const img = new ImageDataCtor(w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = r;
    img.data[i + 1] = g;
    img.data[i + 2] = b;
    img.data[i + 3] = 255;
  }
  return img;
}

function fillRect(img, x0, y0, w, h, r, g, b) {
  const sx0 = Math.max(0, Math.round(x0));
  const sy0 = Math.max(0, Math.round(y0));
  const sx1 = Math.min(img.width, Math.round(x0 + w));
  const sy1 = Math.min(img.height, Math.round(y0 + h));
  for (let y = sy0; y < sy1; y++) {
    for (let x = sx0; x < sx1; x++) {
      const i = (y * img.width + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = 255;
    }
  }
}

/**
 * Render Code 128 modules onto `img` with optional fractional `modulePx` (box-filtered
 * sub-pixel anti-aliasing to simulate real camera sensor quantization on tight barcodes).
 */
function drawCode128(img, text, x0, y0, barH, modulePx, fg = 12, bg = 248) {
  const modules = encodeCode128Modules(text);
  const totalPx = Math.ceil(modules.length * modulePx);
  const yStart = Math.max(0, Math.round(y0));
  const yEnd = Math.min(img.height, Math.round(y0 + barH));
  const startX = Math.round(x0);

  for (let dx = 0; dx < totalPx; dx++) {
    const px = startX + dx;
    if (px < 0 || px >= img.width) continue;
    // Exact box-filter coverage over [dx / modulePx, (dx + 1) / modulePx]
    const mStart = dx / modulePx;
    const mEnd = (dx + 1) / modulePx;
    const lo = Math.floor(mStart);
    const hi = Math.min(modules.length - 1, Math.floor(mEnd - 1e-9));
    let barFrac = 0;
    for (let m = lo; m <= hi; m++) {
      const overlap = Math.min(mEnd, m + 1) - Math.max(mStart, m);
      if (overlap > 0 && modules[m]) barFrac += overlap;
    }
    const coverage = barFrac / (mEnd - mStart);
    const val = Math.round(bg + (fg - bg) * coverage);
    for (let y = yStart; y < yEnd; y++) {
      const i = (y * img.width + px) * 4;
      img.data[i] = val;
      img.data[i + 1] = val;
      img.data[i + 2] = val;
      img.data[i + 3] = 255;
    }
  }
  return { width: totalPx, modules: modules.length };
}

/** Draw a synthetic PSA red-bordered slab label + Code 128 barcode into `img`. */
function drawPsaSlab(img, { x, y, w, h, cert, modulePx = 3, barH = 42, quietX = 24 }) {
  const border = Math.max(8, Math.round(h * 0.11));
  fillRect(img, x, y, w, h, 212, 28, 34); // PSA red border
  fillRect(img, x + border, y + border, w - border * 2, h - border * 2, 248, 248, 248); // white interior
  const barX = x + border + quietX;
  const barY = y + h - border - barH - 6;
  return { x: barX, y: barY, ...drawCode128(img, cert, barX, barY, barH, modulePx) };
}

/** Draw a synthetic CGC black-header label + bright silver/white barcode box into `img`. */
function drawCgcSlab(img, { x, y, w, h, cert, modulePx = 3, barH = 42, quietX = 20, tightLeftBorder = false }) {
  const headerH = Math.max(24, Math.round(h * 0.28));
  fillRect(img, x, y, w, headerH, 18, 18, 22); // dark CGC header above label
  const bodyY = y + headerH;
  const bodyH = h - headerH;
  fillRect(img, x, bodyY, w, bodyH, 242, 244, 246); // bright silver/white label body
  if (tightLeftBorder) {
    // Solid black left border right next to the barcode (simulating CGC black-label quiet-zone squeeze)
    fillRect(img, x, bodyY, 10, bodyH, 15, 15, 18);
  }
  const barX = x + (tightLeftBorder ? 14 : quietX);
  const barY = bodyY + bodyH - barH - 8;
  return drawCode128(img, cert, barX, barY, barH, modulePx);
}

/** Bilinear + exact integer crop region helper matching browser/worker `drawRegion`. */
function drawRegionRgba(src, sx, sy, sw, sh, dw, dh) {
  const SW = src.width;
  const SH = src.height;
  const s = src.data;
  const out = new ImageDataCtor(dw, dh);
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

function makeRealDecoder(baseOpts = ZX_OPTIONS, spy = null) {
  return {
    read: async (imageData, extra) => {
      if (spy) spy({ kind: 'read', width: imageData.width, height: imageData.height, extra });
      const res = await readBarcodes(imageData, { ...baseOpts, ...extra });
      return res.map((r) => r.text);
    },
    readDetailed: async (imageData, extra) => {
      if (spy) spy({ kind: 'readDetailed', width: imageData.width, height: imageData.height, extra });
      const res = await readBarcodes(imageData, { ...baseOpts, ...extra });
      return res.map((r) => ({
        text: r.text,
        format: r.format || '',
        lineCount: r.lineCount || 0,
        position: r.position || null,
      }));
    },
  };
}

describe('zxing-wasm@3.1.8 real offline WASM end-to-end decoding', () => {
  before(async () => {
    const buf = await readFile(LOCAL_WASM_PATH);
    const sha = createHash('sha256').update(buf).digest('hex');
    assert.equal(sha, WASM_SHA256, 'local zxing_reader.wasm SHA-256 must match pinned WASM_SHA256 in src/config.js');
    const wasmBinary = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  });

  it('decodes synthetic PSA 8-digit and 9-digit Code 128-C slabs through createScanPipeline', async () => {
    const pipeline = createScanPipeline({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
      parseBarcode,
    });
    const dec = makeRealDecoder();

    // 8-digit PSA slab
    const img8 = makeCanvasImage(600, 900);
    drawPsaSlab(img8, { x: 60, y: 50, w: 480, h: 150, cert: '87654321', modulePx: 3.5, barH: 48 });
    const res8 = await pipeline.scanPsaBarcode(dec, img8, img8.width, img8.height);
    assert.deepEqual(res8, { g: 'PSA', c: ['87654321'] });

    // 9-digit PSA slab (Code 128-C + Code B switch for trailing digit, matching real PSA labels)
    const img9 = makeCanvasImage(600, 900);
    drawPsaSlab(img9, { x: 60, y: 50, w: 480, h: 150, cert: '123456789', modulePx: 3.2, barH: 48 });
    const res9 = await pipeline.scanPsaBarcode(dec, img9, img9.width, img9.height);
    assert.deepEqual(res9, { g: 'PSA', c: ['123456789'] });
  });

  it('exercises narrow-bar 2x/3x Lanczos re-verification and sub-pixel label2x recovery on tight PSA Code 128-C slabs', async () => {
    const calls = [];
    const dec = makeRealDecoder(ZX_OPTIONS, (c) => calls.push(c));
    const pipeline = createScanPipeline({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
      parseBarcode,
    });

    // 1. Narrow 9-digit PSA barcode (~192px wide < 200px threshold) at 1.9px/module:
    //    1x decode hits `minW < 260` and triggers tight-crop 3x Lanczos + LocalAverage/FixedThreshold voting.
    const narrowImg = makeCanvasImage(600, 900);
    const narrowBar = drawPsaSlab(narrowImg, { x: 110, y: 60, w: 360, h: 120, cert: '136185012', modulePx: 1.9, barH: 36, quietX: 24 });
    assert.ok(narrowBar.width < 200, `expected narrow barcode < 200px, got ${narrowBar.width}px`);

    const narrowRes = await pipeline.scanPsaBarcode(dec, narrowImg, narrowImg.width, narrowImg.height);
    assert.deepEqual(narrowRes, { g: 'PSA', c: ['136185012'] });

    const binCalls = calls.filter((c) => c.extra && (c.extra.binarizer === 'LocalAverage' || c.extra.binarizer === 'FixedThreshold'));
    assert.ok(binCalls.some((c) => c.extra.binarizer === 'LocalAverage'), `expected LocalAverage Lanczos re-verification call, got ${JSON.stringify(calls)}`);
    assert.ok(binCalls.some((c) => c.extra.binarizer === 'FixedThreshold'), `expected FixedThreshold Lanczos re-verification call, got ${JSON.stringify(calls)}`);

    // 2. Ultra-tight sub-pixel barcode (1.35px/module) where 1x misses and red-border findLabel + 2x Lanczos recovers it.
    const tightImg = makeCanvasImage(600, 900);
    drawPsaSlab(tightImg, { x: 140, y: 60, w: 300, h: 120, cert: '181783686', modulePx: 1.35, barH: 34, quietX: 22 });
    const tightRes = await pipeline.scanPsaBarcode(dec, tightImg, tightImg.width, tightImg.height);
    assert.deepEqual(tightRes, { g: 'PSA', c: ['181783686'] });
  });

  it('decodes synthetic CGC 10-digit Code 128-C slab through createScanPipeline (scanCgcBarcode)', async () => {
    const pipeline = createScanPipeline({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
      parseBarcode,
    });
    const dec = makeRealDecoder();

    const img = makeCanvasImage(640, 960);
    drawCgcSlab(img, { x: 80, y: 50, w: 480, h: 160, cert: '4012345678', modulePx: 3.2, barH: 48 });
    const certs = await pipeline.scanCgcBarcode(dec, img, img.width, img.height);
    assert.deepEqual(certs, ['4012345678']);

    // Also test tight CGC black left-frame quiet-zone crop fallback
    const tightImg = makeCanvasImage(640, 960);
    drawCgcSlab(tightImg, { x: 80, y: 50, w: 480, h: 160, cert: '4098765432', modulePx: 2.8, barH: 44, tightLeftBorder: true });
    const tightCerts = await pipeline.scanCgcBarcode(dec, tightImg, tightImg.width, tightImg.height);
    assert.deepEqual(tightCerts, ['4098765432']);
  });

  it('decodes a multi-slab synthetic case frame (PSA + CGC + BGS) through createMultiSlabScanner with real label detection', async () => {
    const scanner = createMultiSlabScanner({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
    });
    const dec = makeRealDecoder(MULTI_SLAB_ZX_OPTIONS);

    // Build a 1200x700 multi-slab case photo on a mid-gray mat (lum ~102) containing PSA, CGC, and BGS slabs
    const frame = makeCanvasImage(1200, 700, 102, 102, 102);
    drawPsaSlab(frame, { x: 40, y: 60, w: 340, h: 115, cert: '123456789', modulePx: 2.4, barH: 38, quietX: 18 });
    drawCgcSlab(frame, { x: 430, y: 60, w: 340, h: 120, cert: '4012345678', modulePx: 2.4, barH: 38, quietX: 18 });
    // BGS 10-digit leading-zero slab (metallic gold/white label)
    fillRect(frame, 820, 60, 340, 120, 224, 198, 120);
    fillRect(frame, 832, 108, 316, 62, 248, 248, 248);
    drawCode128(frame, '0015432109', 852, 120, 38, 2.4);

    const res = await scanner.scanMultiSlabCanvas(dec, frame, {
      allowed: ALL_SCANNER_GRADERS,
      thorough: false,
      scanLabels: true,
      detectLabels: true,
    });

    assert.ok(res.candidateLabels.some((l) => l.grader === 'PSA'), 'should detect PSA candidate label');
    assert.ok(res.candidateLabels.some((l) => l.grader === 'CGC'), 'should detect CGC candidate label');
    assert.deepEqual(
      res.detections.map((d) => `${d.grader}:${d.cert}`).sort(),
      ['BGS:0015432109', 'CGC:4012345678', 'PSA:123456789'],
    );
    for (const det of res.detections) {
      assert.ok(det.barcodeBox && det.barcodeBox.w > 40, `valid barcodeBox for ${det.grader}`);
      assert.ok(det.slabBox && det.slabBox.w > 100, `valid slabBox for ${det.grader}`);
    }
  });

  it('rejects a real decoded leading-zero 9-digit PSA Code 128-C barcode via the PSA leading-zero guard', async () => {
    const pipeline = createScanPipeline({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
      parseBarcode,
    });
    const dec = makeRealDecoder();

    const img = makeCanvasImage(600, 900);
    drawPsaSlab(img, { x: 60, y: 50, w: 480, h: 150, cert: '012345678', modulePx: 3.2, barH: 48 });

    // Prove zxing-wasm genuinely decodes the synthetic barcode as '012345678'
    const raw = await dec.read(img);
    assert.ok(raw.includes('012345678'), `expected raw zxing-wasm decode to return '012345678', got ${JSON.stringify(raw)}`);

    // Prove scanPsaBarcode rejects leading-zero 9-digit PSA certs cleanly
    const res = await pipeline.scanPsaBarcode(dec, img, img.width, img.height);
    assert.equal(res, null);
  });

  it('decodes synthetic PSA barcodes inside LIVE_TARGET_ROI via Pass 0 (crisp + tight deep recovery), translates boxes accurately, and early-exits before full-frame bands', async () => {
    const scanner = createMultiSlabScanner({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
    });

    // 1. Crisp PSA slab centered inside LIVE_TARGET_ROI on a 1920x1080 frame
    const calls1 = [];
    const dec1 = makeRealDecoder(MULTI_SLAB_ZX_OPTIONS, (c) => calls1.push(c));
    const frame1 = makeCanvasImage(1920, 1080, 95, 95, 95);
    const drawn1 = drawPsaSlab(frame1, { x: 700, y: 440, w: 460, h: 140, cert: '123456789', modulePx: 2.8, barH: 42, quietX: 20 });

    const res1 = await scanner.scanMultiSlabCanvas(dec1, frame1, {
      allowed: ALL_SCANNER_GRADERS,
      thorough: false,
      scanLabels: true,
      detectLabels: true,
      targetRoi: LIVE_TARGET_ROI,
      seenKeys: [],
    });

    assert.equal(res1.roiHit, true);
    assert.deepEqual(res1.detections.map((d) => `${d.grader}:${d.cert}`), ['PSA:123456789']);
    const box1 = res1.detections[0].barcodeBox;
    assert.ok(Math.abs(box1.x - drawn1.x) <= 12, `expected barcodeBox.x ~${drawn1.x}, got ${box1.x}`);
    assert.ok(Math.abs(box1.y - drawn1.y) <= 18, `expected barcodeBox.y ~${drawn1.y}, got ${box1.y}`);
    assert.ok(calls1.length <= 2, `expected instant Pass 0 early-exit (<=2 decode calls), got ${calls1.length}`);
    assert.ok(calls1.every((c) => c.width < 1920), `expected Pass 0 to never scan full 1920px bands, got widths ${calls1.map((c) => c.width)}`);

    // 2. Tight sub-pixel PSA barcode (1.35px/module) inside LIVE_TARGET_ROI requiring deeper Pass 0 enhancement
    const calls2 = [];
    const dec2 = makeRealDecoder(MULTI_SLAB_ZX_OPTIONS, (c) => calls2.push(c));
    const frame2 = makeCanvasImage(1920, 1080, 95, 95, 95);
    const drawn2 = drawPsaSlab(frame2, { x: 760, y: 455, w: 290, h: 112, cert: '181783686', modulePx: 1.35, barH: 34, quietX: 18 });

    const res2 = await scanner.scanMultiSlabCanvas(dec2, frame2, {
      allowed: ALL_SCANNER_GRADERS,
      thorough: false,
      scanLabels: true,
      detectLabels: true,
      targetRoi: LIVE_TARGET_ROI,
      seenKeys: [],
    });

    assert.equal(res2.roiHit, true);
    assert.deepEqual(res2.detections.map((d) => `${d.grader}:${d.cert}`), ['PSA:181783686']);
    const box2 = res2.detections[0].barcodeBox;
    assert.ok(Math.abs(box2.x - drawn2.x) <= 18, `expected enhanced barcodeBox.x ~${drawn2.x}, got ${box2.x}`);
    assert.ok(Math.abs(box2.y - drawn2.y) <= 22, `expected enhanced barcodeBox.y ~${drawn2.y}, got ${box2.y}`);
    assert.ok(calls2.every((c) => c.width < 1920), `expected deep Pass 0 recovery to stay within ROI, got widths ${calls2.map((c) => c.width)}`);
  });

  it('falls through from Pass 0 to full-frame case sweep when seenKeys already contains the center slab', async () => {
    const scanner = createMultiSlabScanner({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
    });
    const dec = makeRealDecoder(MULTI_SLAB_ZX_OPTIONS);

    // 1920x1080 frame: PSA centered inside LIVE_TARGET_ROI + CGC near top-left outside LIVE_TARGET_ROI
    const frame = makeCanvasImage(1920, 1080, 100, 100, 100);
    drawPsaSlab(frame, { x: 720, y: 440, w: 460, h: 140, cert: '87654321', modulePx: 2.8, barH: 42, quietX: 20 });
    drawCgcSlab(frame, { x: 80, y: 60, w: 400, h: 140, cert: '4012345678', modulePx: 2.8, barH: 42, quietX: 20 });

    // First pass with empty seenKeys hits center PSA immediately in Pass 0
    const first = await scanner.scanMultiSlabCanvas(dec, frame, {
      allowed: ALL_SCANNER_GRADERS,
      thorough: false,
      scanLabels: true,
      detectLabels: true,
      targetRoi: LIVE_TARGET_ROI,
      seenKeys: [],
    });
    assert.equal(first.roiHit, true);
    assert.deepEqual(first.detections.map((d) => `${d.grader}:${d.cert}`), ['PSA:87654321']);

    // Second pass with center PSA in seenKeys falls through to full-frame and decodes outer CGC too
    const second = await scanner.scanMultiSlabCanvas(dec, frame, {
      allowed: ALL_SCANNER_GRADERS,
      thorough: false,
      scanLabels: true,
      detectLabels: true,
      targetRoi: LIVE_TARGET_ROI,
      seenKeys: ['PSA:87654321'],
    });
    assert.equal(second.roiHit, false);
    assert.deepEqual(
      second.detections.map((d) => `${d.grader}:${d.cert}`).sort(),
      ['CGC:4012345678', 'PSA:87654321'],
    );
  });
});
