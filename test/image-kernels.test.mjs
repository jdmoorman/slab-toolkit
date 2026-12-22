import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ensureImageData } from './helpers/mock-dom.mjs';
import {
  cgcQuietZoneCrop,
  createImageKernels,
  invGamma,
  lanczosGray,
  redChannel,
  unsharp,
  unsharp1D,
} from '../src/image/kernels.js';

const ImageDataCtor = ensureImageData();

function makeImg(w, h, fillFn) {
  const img = new ImageDataCtor(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b, a = 255] = fillFn(x, y);
      const i = (y * w + x) * 4;
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = a;
    }
  }
  return img;
}

describe('image/kernels: pure RGBA preprocessing filters', () => {
  it('lanczosGray resizes constant and odd-dimension images cleanly with _isGray=true and clamped bounds', () => {
    const flat = makeImg(17, 13, () => [100, 150, 200]);
    const out = lanczosGray(flat, 35, 27);
    assert.equal(out.width, 35);
    assert.equal(out.height, 27);
    assert.equal(out._isGray, true);
    const expected = Math.round(0.299 * 100 + 0.587 * 150 + 0.114 * 200);
    for (let i = 0; i < out.data.length; i += 4) {
      assert.ok(Math.abs(out.data[i] - expected) <= 1);
      assert.equal(out.data[i], out.data[i + 1]);
      assert.equal(out.data[i], out.data[i + 2]);
      assert.equal(out.data[i + 3], 255);
    }

    // Extreme black/white step must clamp cleanly to [0, 255]
    const step = makeImg(16, 8, (x) => (x < 8 ? [0, 0, 0] : [255, 255, 255]));
    const stepOut = lanczosGray(step, 32, 16);
    for (let i = 0; i < stepOut.data.length; i += 4) {
      assert.ok(stepOut.data[i] >= 0 && stepOut.data[i] <= 255);
      assert.equal(stepOut.data[i + 3], 255);
    }
  });

  it('invGamma produces identical results on color gray vs _isGray fast path and respects 0/255 endpoints', () => {
    const colorGray = makeImg(15, 9, (x, y) => {
      const v = ((x * 19 + y * 23) % 256);
      return [v, v, v];
    });
    const taggedGray = new ImageDataCtor(new Uint8ClampedArray(colorGray.data), colorGray.width, colorGray.height);
    taggedGray._isGray = true;

    const outColor = invGamma(colorGray, 2.2);
    const outGray = invGamma(taggedGray, 2.2);
    assert.equal(outColor._isGray, true);
    assert.equal(outGray._isGray, true);
    assert.deepEqual(outColor.data, outGray.data);

    // 0 -> 255, 255 -> 0
    const bounds = makeImg(2, 1, (x) => (x === 0 ? [0, 0, 0] : [255, 255, 255]));
    const boundsOut = invGamma(bounds, 3.2);
    assert.equal(boundsOut.data[0], 255);
    assert.equal(boundsOut.data[4], 0);
  });

  it('redChannel extracts only the red channel as grayscale (turning red borders bright white)', () => {
    const img = makeImg(5, 3, (x) => (x % 2 === 0 ? [220, 20, 30] : [15, 240, 250]));
    const out = redChannel(img);
    assert.equal(out._isGray, true);
    assert.equal(out.data[0], 220);
    assert.equal(out.data[1], 220);
    assert.equal(out.data[2], 220);
    assert.equal(out.data[3], 255);
    assert.equal(out.data[4], 15);
    assert.equal(out.data[5], 15);
    assert.equal(out.data[6], 15);
  });

  it('unsharp sharpens edges, preserves flat regions, and handles 1x1 edge dimensions', () => {
    const flat = makeImg(7, 5, () => [120, 120, 120]);
    const flatOut = unsharp(flat, 1.5);
    assert.equal(flatOut._isGray, true);
    for (let i = 0; i < flatOut.data.length; i += 4) assert.equal(flatOut.data[i], 120);

    const edge = makeImg(7, 5, (x) => (x < 3 ? [60, 60, 60] : [180, 180, 180]));
    const sharp = unsharp(edge, 1.5);
    // Pixel right before bright step gets pushed darker; pixel right after gets pushed brighter
    const before = sharp.data[(2 * 7 + 2) * 4];
    const after = sharp.data[(2 * 7 + 3) * 4];
    assert.ok(before < 60, `expected < 60, got ${before}`);
    assert.ok(after > 180, `expected > 180, got ${after}`);

    const tiny = makeImg(1, 1, () => [88, 88, 88]);
    const tinyOut = unsharp(tiny, 2.0);
    assert.equal(tinyOut.data[0], 88);
  });

  it('unsharp1D enhances horizontal bar contrast for both vRad=1 and vRad=3', () => {
    const bars = makeImg(12, 9, (x) => (x % 2 === 0 ? [80, 80, 80] : [160, 160, 160]));
    const s1 = unsharp1D(bars, 2, false, 1);
    const s3 = unsharp1D(bars, 2, false, 3);
    assert.equal(s1._isGray, true);
    assert.equal(s3._isGray, true);
    // Alternating vertical bars should gain contrast (darker darks, brighter lights)
    assert.ok(s1.data[(4 * 12 + 2) * 4] < 80);
    assert.ok(s1.data[(4 * 12 + 3) * 4] > 160);
    assert.deepEqual(s1.data, s3.data);
  });

  it('cgcQuietZoneCrop strips dark black left frame and pads 48px white quiet zones on both sides', () => {
    const W = 240;
    const H = 100;
    const img = makeImg(W, H, (x, y) => {
      if (y >= 20 && y <= 80 && x >= 15 && x < 40) return [20, 20, 20]; // black left border
      if (y >= 20 && y <= 80 && x >= 40 && x <= 200) return [220, 220, 220]; // bright silver label
      return [110, 110, 110];
    });
    const cropped = cgcQuietZoneCrop(img);
    assert.ok(cropped, 'expected valid CGC quiet-zone crop');
    // Left and right 48px margins must be pure white (255)
    assert.equal(cropped.data[0], 255);
    assert.equal(cropped.data[1], 255);
    assert.equal(cropped.data[2], 255);
    const rightMarginIdx = (Math.floor(cropped.height / 2) * cropped.width + (cropped.width - 1)) * 4;
    assert.equal(cropped.data[rightMarginIdx], 255);
    assert.equal(cgcQuietZoneCrop(makeImg(100, 50, () => [100, 100, 100])), null);
  });

  it('createImageKernels findLabel locates red PSA label box and returns null when absent', () => {
    const W = 480;
    const H = 600;
    const redLabelSrc = makeImg(W, H, (x, y) => {
      if (y >= 40 && y <= 140 && x >= 80 && x <= 400) return [220, 25, 30];
      return [240, 240, 240];
    });
    const drawRegion = (src, sx, sy, sw, sh, dw, dh) => {
      const out = new ImageDataCtor(dw, dh);
      for (let y = 0; y < dh; y++) {
        const srcY = Math.min(src.height - 1, Math.floor(sy + (y / dh) * sh));
        for (let x = 0; x < dw; x++) {
          const srcX = Math.min(src.width - 1, Math.floor(sx + (x / dw) * sw));
          const si = (srcY * src.width + srcX) * 4;
          const di = (y * dw + x) * 4;
          out.data[di] = src.data[si];
          out.data[di + 1] = src.data[si + 1];
          out.data[di + 2] = src.data[si + 2];
          out.data[di + 3] = 255;
        }
      }
      return out;
    };
    const kernels = createImageKernels(drawRegion);
    const box = kernels.findLabel(redLabelSrc, W, H);
    assert.ok(box, 'expected red label box');
    assert.ok(box.x <= 80 && box.x + box.w >= 400);
    assert.ok(box.y <= 40 && box.y + box.h >= 140);

    const graySrc = makeImg(W, H, () => [180, 180, 180]);
    assert.equal(kernels.findLabel(graySrc, W, H), null);
  });
});
