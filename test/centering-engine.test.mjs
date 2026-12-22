import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CenteringEngine } from '../src/centering/engine.js';

/**
 * Synthesizes a clean PSA slab photo (front or back) with known exact border widths in pixels.
 */
function makeSyntheticPsaSlab({
  side = 'front',
  W = 600,
  H = 1000,
  slab = { x0: 40, x1: 560, y0: 30, y1: 970 },
  card = { x0: 100, x1: 500, y0: 270, y1: 890 },
  margins = { L: 24, R: 24, T: 26, B: 26 },
}) {
  const data = new Uint8ClampedArray(W * H * 4);
  const setPx = (x, y, r, g, b) => {
    const i = (y * W + x) * 4;
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  };
  const art = {
    x0: card.x0 + margins.L,
    x1: card.x1 - margins.R,
    y0: card.y0 + margins.T,
    y1: card.y1 - margins.B,
  };
  const lblY0 = slab.y0 + Math.round((slab.y1 - slab.y0) * 0.04);
  const lblY1 = slab.y0 + Math.round((slab.y1 - slab.y0) * 0.19);
  const lblX0 = slab.x0 + Math.round((slab.x1 - slab.x0) * 0.08);
  const lblX1 = slab.x1 - Math.round((slab.x1 - slab.x0) * 0.08);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x < slab.x0 || x > slab.x1 || y < slab.y0 || y > slab.y1) {
        setPx(x, y, 248, 248, 248); // white scan background
        continue;
      }
      if (side === 'front' && y >= lblY0 && y <= lblY1 && x >= lblX0 && x <= lblX1) {
        const isRedBorder = y < lblY0 + 14 || y > lblY1 - 14 || x < lblX0 + 14 || x > lblX1 - 14;
        setPx(x, y, isRedBorder ? 205 : 242, isRedBorder ? 25 : 242, isRedBorder ? 30 : 242);
        continue;
      }
      if (x >= card.x0 && x <= card.x1 && y >= card.y0 && y <= card.y1) {
        const inArt = x >= art.x0 && x <= art.x1 && y >= art.y0 && y <= art.y1;
        if (side === 'front') {
          if (inArt) {
            // Varied rich interior artwork so inner-margin contrast is realistic
            setPx(x, y, 30 + ((x * 3) % 40), 75 + ((y * 5) % 45), 145);
          } else {
            setPx(x, y, 238, 204, 48); // classic yellow Pokemon border
          }
        } else {
          if (inArt) {
            setPx(x, y, 165, 195, 225); // light blue inner Pokemon swirl area
          } else {
            setPx(x, y, 20, 48, 128); // dark blue English Pokemon back border
          }
        }
        continue;
      }
      setPx(x, y, 178, 180, 184); // clear slab acrylic gray
    }
  }
  return { width: W, height: H, data };
}

describe('centering/engine: CenteringEngine front & back analysis', () => {
  it('detects slab box and auto-classifies front vs back slabs accurately', () => {
    const frontImg = makeSyntheticPsaSlab({ side: 'front' });
    const backImg = makeSyntheticPsaSlab({ side: 'back' });

    const box = CenteringEngine.detectSlabBox(frontImg);
    assert.ok(Math.abs(box.x0 - 40) <= 3, `x0=${box.x0}`);
    assert.ok(Math.abs(box.x1 - 560) <= 3, `x1=${box.x1}`);
    assert.ok(Math.abs(box.y0 - 30) <= 3, `y0=${box.y0}`);
    assert.ok(Math.abs(box.y1 - 970) <= 3, `y1=${box.y1}`);

    assert.equal(CenteringEngine.detectSlabSide(frontImg), 'front');
    assert.equal(CenteringEngine.detectSlabSide(backImg), 'back');
  });

  it('produces 0° axis-aligned lines and ~50/50 ratios on a centered front slab', () => {
    const img = makeSyntheticPsaSlab({
      side: 'front',
      margins: { L: 24, R: 24, T: 26, B: 26 },
    });
    const res = CenteringEngine.analyzeCentering(img, 'auto');
    assert.equal(res.side, 'front');
    assert.equal(res.rotationDeg, 0);
    assert.equal(res.printTwistDeg, 0);
    for (const s of ['L', 'R', 'T', 'B']) {
      assert.equal(res.sides[s].outFit.b, 0);
      assert.equal(res.sides[s].inFit.b, 0);
    }
    assert.ok(Math.abs(res.lr[0] - 50) <= 3, `front centered LR=${res.lr}`);
    assert.ok(Math.abs(res.tb[0] - 50) <= 3, `front centered TB=${res.tb}`);
    assert.equal(res.lr[0] + res.lr[1], 100);
    assert.equal(res.tb[0] + res.tb[1], 100);
  });

  it('tracks off-center front card ratios accurately (65/35 L/R, 60/40 T/B)', () => {
    const img = makeSyntheticPsaSlab({
      side: 'front',
      margins: { L: 31, R: 17, T: 31, B: 21 },
    });
    const res = CenteringEngine.analyzeCentering(img, 'front');
    assert.equal(res.side, 'front');
    assert.equal(res.rotationDeg, 0);
    assert.ok(res.lr[0] > 60 && res.lr[0] < 70, `expected ~65/35 LR, got ${res.lr}`);
    assert.ok(res.tb[0] > 55 && res.tb[0] < 65, `expected ~60/40 TB, got ${res.tb}`);
  });

  it('analyzes centered and off-center back slabs accurately with 0° lines', () => {
    const centeredBack = makeSyntheticPsaSlab({
      side: 'back',
      margins: { L: 26, R: 26, T: 28, B: 28 },
    });
    const r1 = CenteringEngine.analyzeCentering(centeredBack, 'auto');
    assert.equal(r1.side, 'back');
    for (const s of ['L', 'R', 'T', 'B']) {
      assert.equal(r1.sides[s].outFit.b, 0);
      assert.equal(r1.sides[s].inFit.b, 0);
    }
    assert.ok(Math.abs(r1.lr[0] - 50) <= 4, `back centered LR=${r1.lr}`);
    assert.ok(Math.abs(r1.tb[0] - 50) <= 4, `back centered TB=${r1.tb}`);

    const offBack = makeSyntheticPsaSlab({
      side: 'back',
      margins: { L: 36, R: 18, T: 20, B: 36 },
    });
    const r2 = CenteringEngine.analyzeCentering(offBack, 'back');
    assert.equal(r2.side, 'back');
    assert.ok(r2.lr[0] > 60, `expected right-shifted back LR > 60, got ${r2.lr}`);
    assert.ok(r2.tb[1] > 58, `expected bottom-heavy back TB[1] > 58, got ${r2.tb}`);
  });

  it('handles blank / low-contrast images gracefully without throwing', () => {
    const W = 200;
    const H = 320;
    const blank = { width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(255) };
    const frontRes = CenteringEngine.analyzeCentering(blank, 'front');
    const backRes = CenteringEngine.analyzeCentering(blank, 'back');
    assert.ok(frontRes && frontRes.slab);
    assert.ok(backRes && backRes.slab);
  });
});
