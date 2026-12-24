import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader';
import { ensureImageData } from './helpers/mock-dom.mjs';
import { ALL_SCANNER_GRADERS } from '../src/scanner/graders.js';
import {
  LIVE_TARGET_ROI,
  MULTI_SLAB_ZX_OPTIONS,
  buildMultiSlabWorkerScript,
  createMultiSlabScanner,
} from '../src/scanner/multi-slab.js';
import {
  contrastStretchGray,
  createRoiMfsrSession,
  deconv1DRL,
  locateBarcodePatchInRoi,
  rgbaToGrayLuma,
} from '../src/scanner/mfsr.js';

const ImageDataCtor = ensureImageData();
const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const LOCAL_WASM_PATH = resolve(ROOT, 'node_modules/zxing-wasm/dist/reader/zxing_reader.wasm');

// Minimal ISO/IEC 15417 Code 128 (Set C + Set B) module encoder for synthetic sub-Nyquist tests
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

function encodeCode128Modules(text) {
  const s = String(text);
  const codes = [];
  if (/^\d{2,}$/.test(s)) {
    codes.push(105); // START_C
    let i = 0;
    while (i + 1 < s.length) {
      codes.push(Number(s.slice(i, i + 2)));
      i += 2;
    }
    if (i < s.length) {
      codes.push(100); // CODE_B
      codes.push(s.charCodeAt(i) - 32);
    }
  } else {
    codes.push(104); // START_B
    for (let i = 0; i < s.length; i++) codes.push(s.charCodeAt(i) - 32);
  }
  let sum = codes[0];
  for (let i = 1; i < codes.length; i++) sum += codes[i] * i;
  codes.push(sum % 103);
  codes.push(106); // STOP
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

function makePrng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function gaussianBlur1D(arr, sigma) {
  const rad = Math.max(1, Math.ceil(sigma * 3));
  const ker = new Float32Array(rad * 2 + 1);
  let sum = 0;
  for (let i = -rad; i <= rad; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    ker[i + rad] = v;
    sum += v;
  }
  for (let i = 0; i < ker.length; i++) ker[i] /= sum;
  const out = new Float32Array(arr.length);
  for (let x = 0; x < arr.length; x++) {
    let acc = 0;
    for (let i = -rad; i <= rad; i++) {
      const xx = Math.max(0, Math.min(arr.length - 1, x + i));
      acc += arr[xx] * ker[i + rad];
    }
    out[x] = acc;
  }
  return out;
}

function gaussianBlur2DFloat(src, w, h, sigma) {
  const rad = Math.max(1, Math.ceil(sigma * 2.8));
  const ker = new Float32Array(rad * 2 + 1);
  let sum = 0;
  for (let i = -rad; i <= rad; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    ker[i + rad] = v;
    sum += v;
  }
  for (let i = 0; i < ker.length; i++) ker[i] /= sum;
  const tmp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -rad; i <= rad; i++) {
        const xx = Math.max(0, Math.min(w - 1, x + i));
        acc += src[row + xx] * ker[i + rad];
      }
      tmp[row + x] = acc;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let i = -rad; i <= rad; i++) {
        const yy = Math.max(0, Math.min(h - 1, y + i));
        acc += tmp[yy * w + x] * ker[i + rad];
      }
      out[y * w + x] = acc;
    }
  }
  return out;
}

/**
 * Render a realistic sub-Nyquist synthetic slab frame at fractional shift `(shiftX, shiftY)`
 * by oversampling 4× on a high-res sensor plane, applying Gaussian optical PSF, downsampling
 * with sub-pixel offset, and adding realistic sensor noise.
 */
function renderSubNyquistSlabFrame({
  W = 900,
  H = 420,
  cert = '178807717',
  labelX = 250,
  labelY = 140,
  labelW = 390,
  labelH = 120,
  modulePx = 1.38,
  barH = 26,
  psfSigma = 0.88,
  noiseSigma = 5.0,
  shiftX = 0,
  shiftY = 0,
  seed = 1,
}) {
  const SS = 4;
  const hw = W * SS;
  const hh = H * SS;
  const hi = new Float32Array(hw * hh);
  hi.fill(92); // neutral desk background

  const fillHi = (x0, y0, w, h, val) => {
    const sx0 = Math.max(0, Math.round((x0 + shiftX) * SS));
    const sy0 = Math.max(0, Math.round((y0 + shiftY) * SS));
    const sx1 = Math.min(hw, Math.round((x0 + w + shiftX) * SS));
    const sy1 = Math.min(hh, Math.round((y0 + h + shiftY) * SS));
    for (let y = sy0; y < sy1; y++) {
      const row = y * hw;
      for (let x = sx0; x < sx1; x++) hi[row + x] = val;
    }
  };

  // PSA-like label border + bright white interior + non-periodic text/badge features above barcode
  const border = 10;
  fillHi(labelX, labelY, labelW, labelH, 86);
  fillHi(labelX + border, labelY + border, labelW - border * 2, labelH - border * 2, 232);

  // Non-periodic text-like blocks well above barcode (with realistic white label gap)
  const textBlocks = [
    [24, 12, 42, 7], [76, 12, 68, 7], [156, 12, 52, 7], [220, 12, 86, 7],
    [24, 26, 92, 7], [128, 26, 64, 7], [204, 26, 40, 7], [258, 26, 74, 7],
    [296, 42, 52, 24], // grade box on right
  ];
  for (const [tx, ty, tw, th] of textBlocks) {
    fillHi(labelX + border + tx, labelY + border + ty, tw, th, 44);
  }
  // Cut inner bright square inside grade box for strong 2D corner anchor
  fillHi(labelX + border + 308, labelY + border + 47, 28, 14, 224);

  // Code 128 barcode at fractional `modulePx`
  const modules = encodeCode128Modules(cert);
  const barX0 = labelX + border + 28;
  const barY0 = labelY + labelH - border - barH - 6;
  for (let m = 0; m < modules.length; m++) {
    if (modules[m]) {
      fillHi(barX0 + m * modulePx, barY0, modulePx, barH, 22);
    }
  }

  // Optical Gaussian PSF on sensor grid after 4x box downsample
  const lo = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let dy = 0; dy < SS; dy++) {
        const row = (y * SS + dy) * hw + x * SS;
        for (let dx = 0; dx < SS; dx++) acc += hi[row + dx];
      }
      lo[y * W + x] = acc / (SS * SS);
    }
  }
  const blurred = psfSigma > 0 ? gaussianBlur2DFloat(lo, W, H, psfSigma) : lo;

  // Add deterministic zero-mean Gaussian-like noise (Box-Muller) and pack into RGBA ImageData
  const rand = makePrng(seed);
  const img = new ImageDataCtor(W, H);
  const d = img.data;
  for (let i = 0; i < W * H; i++) {
    let n = 0;
    if (noiseSigma > 0) {
      const u1 = Math.max(1e-6, rand());
      const u2 = rand();
      n = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * noiseSigma;
    }
    const v = Math.max(0, Math.min(255, Math.round(blurred[i] + n)));
    const o = i * 4;
    d[o] = v;
    d[o + 1] = v;
    d[o + 2] = v;
    d[o + 3] = 255;
  }
  return {
    img,
    expectedBarBox: {
      x: barX0 + shiftX,
      y: barY0 + shiftY,
      w: modules.length * modulePx,
      h: barH,
    },
  };
}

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

describe('scanner/mfsr: 1D Richardson-Lucy deconvolution, auto-locator, rolling MFSR & worker serialization', () => {
  before(async () => {
    const buf = await readFile(LOCAL_WASM_PATH);
    const wasmBinary = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    await prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
  });

  it('deconv1DRL sharpens a synthetic Gaussian-blurred 1D barcode signal without NaNs or out-of-range values', () => {
    const w = 180;
    const clean = new Float32Array(w);
    clean.fill(240);
    // Alternating narrow 2px and 4px bars inside quiet zones
    for (let x = 24; x < 156; x += 6) {
      clean[x] = 20;
      clean[x + 1] = 20;
    }
    const blurred = gaussianBlur1D(clean, 1.65);
    const deconv = deconv1DRL(blurred, w, 1, 1.65, 12);

    assert.equal(deconv.length, w);
    for (let i = 0; i < w; i++) {
      assert.ok(Number.isFinite(deconv[i]), `deconv[${i}] must be finite`);
      assert.ok(deconv[i] >= 0 && deconv[i] <= 255, `deconv[${i}] must stay within [0,255], got ${deconv[i]}`);
    }

    // Measure bar-to-space modulation depth & mean horizontal edge sharpness inside the bar region
    const measureModulation = (arr) => {
      let lo = Infinity;
      let hi = -Infinity;
      let edgeSum = 0;
      for (let x = 30; x < 150; x++) {
        if (arr[x] < lo) lo = arr[x];
        if (arr[x] > hi) hi = arr[x];
        edgeSum += Math.abs(arr[x + 1] - arr[x]);
      }
      return { span: hi - lo, edgeSum };
    };
    const blurMetrics = measureModulation(blurred);
    const rlMetrics = measureModulation(deconv);
    assert.ok(
      rlMetrics.span > blurMetrics.span * 1.4,
      `expected RL modulation span (${rlMetrics.span.toFixed(1)}) > 1.4x blurred (${blurMetrics.span.toFixed(1)})`,
    );
    assert.ok(
      rlMetrics.edgeSum > blurMetrics.edgeSum * 1.4,
      `expected RL edge sharpness (${rlMetrics.edgeSum.toFixed(1)}) > 1.4x blurred (${blurMetrics.edgeSum.toFixed(1)})`,
    );

    // Gracefully handles non-finite inputs & 2D strips
    const dirty = new Float32Array([NaN, -50, 120, 400, Infinity, 80, 200, 10]);
    const clean2d = deconv1DRL(dirty, 4, 2, 1.0, 5);
    assert.equal(clean2d.length, 8);
    for (let i = 0; i < clean2d.length; i++) {
      assert.ok(Number.isFinite(clean2d[i]) && clean2d[i] >= 0 && clean2d[i] <= 255);
    }
  });

  it('locateBarcodePatchInRoi accurately locates a compact barcode inside a noisy ROI with distractors', () => {
    const { img, expectedBarBox } = renderSubNyquistSlabFrame({
      W: 720,
      H: 260,
      cert: '178807717',
      labelX: 190,
      labelY: 70,
      labelW: 340,
      labelH: 122,
      modulePx: 1.55,
      barH: 26,
      psfSigma: 0.7,
      noiseSigma: 6,
      seed: 42,
    });
    const gray = rgbaToGrayLuma(img, false);
    // Add strong horizontal distractor stripe far away from the label (should be suppressed by anisotropy)
    for (let y = 20; y < 32; y++) {
      for (let x = 30; x < 680; x++) {
        gray[y * 720 + x] = y % 2 === 0 ? 20 : 235;
      }
    }

    const cands = locateBarcodePatchInRoi(gray, 720, 260, 2);
    assert.ok(cands.length >= 1, 'should locate at least one barcode candidate');
    const top = cands[0];
    const expCx = expectedBarBox.x + expectedBarBox.w / 2;
    const expCy = expectedBarBox.y + expectedBarBox.h / 2;
    const gotCx = top.barBox.x + top.barBox.w / 2;
    const gotCy = top.barBox.y + top.barBox.h / 2;

    assert.ok(Math.abs(gotCx - expCx) <= 22, `barBox center X off: got ${gotCx}, expected ${expCx}`);
    assert.ok(Math.abs(gotCy - expCy) <= 10, `barBox center Y off: got ${gotCy}, expected ${expCy}`);
    assert.ok(top.barBox.w >= expectedBarBox.w * 0.75 && top.barBox.w <= expectedBarBox.w * 1.45, `barBox width out of range: ${top.barBox.w}`);
    assert.ok(top.regBox.h > top.barBox.h * 2, 'regBox must expand vertically above barcode to include label text');
    assert.ok(top.regBox.w >= top.barBox.w, 'regBox must be at least as wide as barBox');
  });

  it('single-frame 1D-RL and rolling-burst MFSR decode degraded PSA barcodes with real zxing-wasm', async () => {
    const cert = '178807717';
    const targetRoi = { x: 0.14, y: 0.15, w: 0.72, h: 0.65 };
    const dec = {
      readDetailed: async (imageData, extra) => {
        const res = await readBarcodes(imageData, { ...MULTI_SLAB_ZX_OPTIONS, ...extra });
        return res.map((r) => ({
          text: r.text,
          format: r.format || '',
          lineCount: r.lineCount || 0,
          position: r.position || null,
        }));
      },
    };

    // Part A: Medium-distance optical blur where single-frame 1D-RL recovers immediately (`rlHit === true`)
    const mediumFrame = renderSubNyquistSlabFrame({
      W: 900,
      H: 420,
      cert,
      labelX: 250,
      labelY: 135,
      labelW: 390,
      labelH: 122,
      modulePx: 1.32,
      barH: 26,
      psfSigma: 0.92,
      noiseSigma: 6.0,
      seed: 77,
    });
    const rlScanner = createMultiSlabScanner({ drawRegion: drawRegionRgba, yieldDecode: () => Promise.resolve() });
    const rlRes = await rlScanner.scanMultiSlabCanvas(dec, mediumFrame.img, {
      allowed: ALL_SCANNER_GRADERS,
      targetRoi,
      runFullFrame: false,
      enableMfsr: false,
    });
    assert.equal(rlRes.roiHit, true);
    assert.equal(rlRes.rlHit, true, 'single-frame 1D-RL should recover blurred medium-distance barcode');
    assert.equal(rlRes.detections[0].cert, cert);

    // Part B: Harder sub-Nyquist + high-noise burst where single-frame RL fails and rolling MFSR succeeds
    const shifts = [
      [0.0, 0.0],
      [0.37, 0.22],
      [0.74, -0.28],
      [-0.31, 0.54],
      [1.15, 0.14],
      [0.58, -0.49],
      [-0.68, 0.31],
      [0.19, 0.72],
    ];
    const frames = shifts.map(([sx, sy], idx) => renderSubNyquistSlabFrame({
      W: 900,
      H: 420,
      cert,
      labelX: 250,
      labelY: 135,
      labelW: 390,
      labelH: 122,
      modulePx: 1.18,
      barH: 24,
      psfSigma: 1.05,
      noiseSigma: 18.0,
      shiftX: sx,
      shiftY: sy,
      seed: 100 + idx * 17,
    }));

    // 1. Confirm single-frame without MFSR fails to decode on frame 0
    const singleScanner = createMultiSlabScanner({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
    });
    const singleRes = await singleScanner.scanMultiSlabCanvas(dec, frames[0].img, {
      allowed: ALL_SCANNER_GRADERS,
      targetRoi,
      runFullFrame: false,
      enableMfsr: false,
    });
    assert.equal(
      singleRes.detections.length,
      0,
      `expected noisy sub-Nyquist single frame to fail without MFSR, got ${JSON.stringify(singleRes.detections)}`,
    );

    // 2. Feed 8 sub-pixel-shifted frames through production scanner with rolling MFSR enabled (zero ground truth)
    const mfsrScanner = createMultiSlabScanner({
      drawRegion: drawRegionRgba,
      yieldDecode: () => Promise.resolve(),
    });
    let hitRes = null;
    let hitFrame = -1;
    for (let i = 0; i < frames.length; i++) {
      const res = await mfsrScanner.scanMultiSlabCanvas(dec, frames[i].img, {
        allowed: ALL_SCANNER_GRADERS,
        targetRoi,
        runFullFrame: false,
        enableMfsr: true,
      });
      if (res.detections.length) {
        hitRes = res;
        hitFrame = i;
        break;
      }
    }

    assert.ok(hitRes, 'rolling-burst MFSR should decode the noisy sub-Nyquist PSA cert within 8 frames');
    assert.ok(hitFrame >= 3, `MFSR should trigger once >= 4 frames buffered (hit at frame ${hitFrame})`);
    assert.equal(hitRes.roiHit, true);
    assert.equal(hitRes.mfsrHit, true);
    assert.equal(hitRes.detections.length, 1);
    assert.equal(hitRes.detections[0].grader, 'PSA');
    assert.equal(hitRes.detections[0].cert, cert);
    assert.ok(hitRes.detections[0].barcodeBox.x > 200 && hitRes.detections[0].barcodeBox.y > 130);
  });

  it('motion/pan gating resets buffer cleanly on large jumps, skips sudden blur, and never ghosts Slab A onto Slab B', () => {
    const session = createRoiMfsrSession({ maxFrames: 8, minFrames: 4, maxStepPx: 10 });

    const makeGray = (opts) => {
      const { img } = renderSubNyquistSlabFrame({
        W: 520,
        H: 220,
        labelX: 90,
        labelY: 45,
        labelW: 320,
        labelH: 120,
        modulePx: 1.5,
        barH: 24,
        noiseSigma: 3,
        ...opts,
      });
      const gray = rgbaToGrayLuma(img, false);
      const cands = locateBarcodePatchInRoi(gray, 520, 220, 2);
      return { gray, w: 520, h: 220, rx: 0, ry: 0, cand: cands[0] || null, cands };
    };

    // Push 4 steady frames of Slab A (small 0.5-1.5px jitter)
    for (let i = 0; i < 4; i++) {
      const r = session.pushFrame(makeGray({ cert: '178807717', shiftX: i * 0.6, shiftY: i * 0.3, psfSigma: 0.6, seed: 10 + i }));
      assert.equal(r.resetReason, undefined);
      assert.equal(r.skippedBlur, false);
    }
    assert.equal(session.size(), 4);
    assert.ok(session.buildAlignedBurst(), 'steady 4-frame burst should align cleanly');

    // Push a sudden heavily blurred frame -> skipped without wiping good burst
    const blurRes = session.pushFrame(makeGray({ cert: '178807717', shiftX: 2.0, shiftY: 1.0, psfSigma: 3.6, seed: 99 }));
    assert.equal(blurRes.skippedBlur, true, 'sudden heavy blur frame should be skipped');
    assert.equal(session.size(), 4, 'good steady burst should remain intact after skipped blur');

    // Fast pan jump (> maxStepPx=10, within searchRad=14) -> triggers motion reset back to 1
    const panRes = session.pushFrame(makeGray({ cert: '178807717', shiftX: 14, shiftY: 0, psfSigma: 0.6, seed: 200 }));
    assert.equal(panRes.resetReason, 'motion', `expected motion reset on 12px step, got ${JSON.stringify(panRes)}`);
    assert.equal(session.size(), 1);
    assert.equal(session.buildAlignedBurst(), null, 'should not build a burst with only 1 post-pan frame');

    // Large scene jump to Slab B (> search window) -> triggers scene/motion reset so Slab A never ghosts onto Slab B
    const slabBRes = session.pushFrame(makeGray({ cert: '987654321', shiftX: 46, shiftY: 8, psfSigma: 0.6, seed: 201 }));
    assert.ok(slabBRes.resetReason === 'scene' || slabBRes.resetReason === 'motion', `expected reset on Slab B jump, got ${JSON.stringify(slabBRes)}`);
    assert.equal(session.size(), 1);

    // Explicit reset clears everything
    session.reset();
    assert.equal(session.size(), 0);

    // Sanity check contrastStretchGray handles flat frames without NaN
    const flat = new Uint8Array(64).fill(128);
    const stretched = contrastStretchGray(flat, 0.02, 0.98);
    assert.ok(stretched.data.every((v) => Number.isFinite(v)));
  });

  it('buildMultiSlabWorkerScript serializes MFSR engine cleanly with zero __name( and handles runFullFrame=false + resetMfsr in worker_threads', async () => {
    const mockZxing = `
      self.ZXingWASM = {
        async prepareZXingModule() {},
        async readBarcodes() { return []; },
      };
    `;
    const workerScript = buildMultiSlabWorkerScript(mockZxing);
    assert.equal(/\b__name\s*\(/.test(workerScript), false, 'worker script must not contain __name(');
    assert.ok(workerScript.includes('__createMfsrEngine'), 'worker script must include serialized MFSR engine');

    const runner = `
      import { parentPort } from 'node:worker_threads';
      globalThis.self = globalThis;
      globalThis.ImageData = class ImageData {
        constructor(a, b, c) {
          if (a instanceof Uint8ClampedArray) {
            this.data = a;
            this.width = b;
            this.height = c ?? (a.length / (4 * b));
          } else {
            this.width = a;
            this.height = b;
            this.data = new Uint8ClampedArray(a * b * 4);
          }
        }
      };
      globalThis.self.postMessage = (m) => parentPort.postMessage(m);
      parentPort.on('message', (data) => {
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

      const { img } = renderSubNyquistSlabFrame({ W: 320, H: 160, labelX: 50, labelY: 30, labelW: 220, labelH: 90, modulePx: 1.4, barH: 20, noiseSigma: 2, seed: 5 });

      const sendScan = async (id) => {
        const copy = new Uint8ClampedArray(img.data).buffer;
        const p = nextMsg();
        worker.postMessage({
          type: 'scan',
          id,
          rgba: copy,
          w: img.width,
          h: img.height,
          opts: {
            allowed: ALL_SCANNER_GRADERS,
            thorough: false,
            scanLabels: false,
            targetRoi: LIVE_TARGET_ROI,
            runFullFrame: false,
          },
        }, [copy]);
        return p;
      };

      const m1 = await sendScan(1);
      assert.equal(m1.type, 'result');
      assert.equal(m1.roiHit, false);
      assert.equal(m1.mfsrFrames, 1);

      const m2 = await sendScan(2);
      assert.equal(m2.type, 'result');
      assert.equal(m2.mfsrFrames, 2);

      // Reset MFSR buffer inside worker -> next scan must start fresh at 1
      worker.postMessage({ type: 'resetMfsr' });
      const m3 = await sendScan(3);
      assert.equal(m3.type, 'result');
      assert.equal(m3.mfsrFrames, 1);
    } finally {
      await worker.terminate();
    }
  });
});
