import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { PolyImageData, installMockBrowser } from './helpers/mock-dom.mjs';
import { STORE_PREFIX } from '../src/config.js';
import {
  buildInitialLines,
  cloneCenteringLines,
  computeCenteringMetrics,
  fetchImageBufferTryLarge,
  findClosestCenteringLine,
  populateDraggableSvgLines,
  resetCenteringLines,
  runPsaCertPage,
} from '../src/psa/cert-page.js';

function makeSlabPixels(side, W = 300, H = 500) {
  const data = new Uint8ClampedArray(W * H * 4);
  const setPx = (x, y, r, g, b) => {
    const i = (y * W + x) * 4;
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x < 20 || x > 280 || y < 15 || y > 485) { setPx(x, y, 248, 248, 248); continue; }
      if (side === 'front' && y >= 35 && y <= 110 && x >= 40 && x <= 260) {
        const red = y < 48 || y > 97 || x < 52 || x > 248;
        setPx(x, y, red ? 210 : 240, red ? 25 : 240, red ? 30 : 240);
        continue;
      }
      if (x >= 50 && x <= 250 && y >= 135 && y <= 445) {
        const inArt = x >= 66 && x <= 234 && y >= 152 && y <= 428;
        if (side === 'front') setPx(x, y, inArt ? 40 : 235, inArt ? 80 : 200, inArt ? 140 : 45);
        else setPx(x, y, inArt ? 165 : 22, inArt ? 195 : 48, inArt ? 225 : 128);
        continue;
      }
      setPx(x, y, 178, 180, 184);
    }
  }
  return new PolyImageData(data, W, H);
}

describe('psa/cert-page: pure centering helpers and _next/image hi-res unwrapping', () => {
  let env;
  beforeEach(() => {
    env = installMockBrowser({ url: 'https://www.psacard.com/cert/12345678/psa' });
  });
  after(() => {
    if (env) env.restore();
  });

  it('computeCenteringMetrics grades front vs back thresholds accurately and resetCenteringLines restores auto lines', () => {
    const slab = { x0: 40, x1: 560, y0: 30, y1: 970, w: 520, h: 940 };
    const lines = buildInitialLines(null, 600, 1000, 'front');
    const orig = cloneCenteringLines(lines);
    const mFront = computeCenteringMetrics(lines, slab, 'front');
    assert.deepEqual(mFront.lr, [50, 50]);
    assert.equal(mFront.gradeLabel, 'PSA 10');

    // Back 70/30 still qualifies for PSA 10 (<=75%) while front 70/30 is PSA 7
    const offLines = cloneCenteringLines(lines);
    offLines.L.in.a = offLines.L.out.a + 35;
    offLines.R.in.a = offLines.R.out.a - 15;
    assert.equal(computeCenteringMetrics(offLines, slab, 'front').gradeLabel, 'PSA 7');
    assert.equal(computeCenteringMetrics(offLines, slab, 'back').gradeLabel, 'PSA 10');

    const state = { autoLines: orig, curLines: offLines, adjusted: true, slab };
    const hit = findClosestCenteringLine(state, { x: offLines.L.out.a + 2, y: 500 }, 10);
    assert.deepEqual({ side: hit.side, kind: hit.kind }, { side: 'L', kind: 'out' });

    resetCenteringLines(state);
    assert.equal(state.adjusted, false);
    assert.deepEqual(state.curLines, orig);
  });

  it('fetchImageBufferTryLarge unwraps /_next/image and prefers full-res over /small/', async () => {
    const requested = [];
    globalThis.GM = {
      xmlHttpRequest: ({ url, onload }) => {
        requested.push(url);
        onload({ status: 200, response: new Uint8Array(8192).buffer });
      },
    };
    const nextUrl = 'https://www.psacard.com/_next/image?url=https%3A%2F%2Fd1htnxwo4o0jhw.cloudfront.net%2Fcert%2F12345678%2Fsmall%2Ffront.jpg&w=640&q=75';
    const res = await fetchImageBufferTryLarge(nextUrl);
    assert.equal(res.hiRes, true);
    assert.equal(res.url, 'https://d1htnxwo4o0jhw.cloudfront.net/cert/12345678/front.jpg');
    assert.equal(requested[0], 'https://d1htnxwo4o0jhw.cloudfront.net/cert/12345678/front.jpg');
    env.restore();
    env = null;
  });

  it('populateDraggableSvgLines aborts & reverts line + adjusted state when a 2nd touch lands or pointercancel fires, commits normal 1-finger drags, and cleans up window listeners', () => {
    const doc = env.document;
    const win = env.window;
    const activeWinListeners = new Map();
    const origAdd = win.addEventListener.bind(win);
    const origRemove = win.removeEventListener.bind(win);
    win.addEventListener = (type, fn, opts) => {
      const cap = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
      if (!activeWinListeners.has(type)) activeWinListeners.set(type, []);
      activeWinListeners.get(type).push({ fn, cap });
      return origAdd(type, fn, opts);
    };
    win.removeEventListener = (type, fn, opts) => {
      const cap = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
      const list = activeWinListeners.get(type);
      if (list) {
        const idx = list.findIndex((e) => e.fn === fn && e.cap === cap);
        if (idx >= 0) list.splice(idx, 1);
      }
      return origRemove(type, fn, opts);
    };

    const slab = { x0: 40, x1: 560, y0: 30, y1: 970, w: 520, h: 940 };
    const autoLines = buildInitialLines(null, 600, 1000, 'front');
    let notifyCount = 0;
    const state = {
      width: 600,
      height: 1000,
      slab,
      sideKey: 'front',
      showOverlay: true,
      adjusted: false,
      src: 'https://d1htnxwo4o0jhw.cloudfront.net/cert/12345678/front.jpg',
      autoLines: cloneCenteringLines(autoLines),
      curLines: cloneCenteringLines(autoLines),
      notify: () => { notifyCount++; },
    };

    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 600 1000');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setRect({ left: 0, top: 0, width: 300, height: 500 });
    doc.body.appendChild(svg);

    const sync = populateDraggableSvgLines(svg, state, { inline: false, mountRoot: doc.body });
    try {
      const lOutGrp = svg.querySelector('.psa-cf-ctr-line-grp[data-side="L"][data-kind="out"]');
      assert.ok(lOutGrp, 'expected L.out draggable line group');

      const origA = state.curLines.L.out.a;
      const startClientX = origA / 2; // 300px wide maps 600 viewBox units -> 2:1

      // 1. Start single-finger touch drag on L.out and move it +5px (+10 viewBox units, within border range)
      const p1Down = { type: 'pointerdown', pointerType: 'touch', pointerId: 1, isPrimary: true, button: 0, clientX: startClientX, clientY: 250, cancelable: true };
      win.dispatchEvent(p1Down);
      lOutGrp.dispatchEvent(p1Down);
      assert.equal(sync.isDragging(), true);

      win.dispatchEvent({ type: 'pointermove', pointerType: 'touch', pointerId: 1, clientX: startClientX + 5, clientY: 250, cancelable: true });
      assert.ok(Math.abs(state.curLines.L.out.a - (origA + 10)) < 0.01, 'line should follow 1-finger touch drag');
      assert.equal(state.adjusted, true);

      // 2. Second finger lands (pinch start) -> must immediately abort drag & revert line + adjusted!
      win.dispatchEvent({ type: 'pointerdown', pointerType: 'touch', pointerId: 2, isPrimary: false, button: 0, clientX: 200, clientY: 250 });
      assert.equal(sync.isDragging(), false, '2nd touch must abort active line drag');
      assert.equal(state.curLines.L.out.a, origA, '2nd touch must revert line to exact pre-drag position');
      assert.equal(state.adjusted, false, '2nd touch must revert state.adjusted to false');
      assert.equal(lOutGrp.classList.contains('is-dragging'), false);
      assert.ok(notifyCount >= 2, 'revert must notify listeners to refresh HUD/row');

      // Secondary touch hitting a line while 2 fingers are down must be ignored
      lOutGrp.dispatchEvent({ type: 'pointerdown', pointerType: 'touch', pointerId: 2, isPrimary: false, button: 0, clientX: startClientX, clientY: 250 });
      assert.equal(sync.isDragging(), false);

      // Lift both fingers
      win.dispatchEvent({ type: 'pointerup', pointerType: 'touch', pointerId: 2 });
      win.dispatchEvent({ type: 'pointerup', pointerType: 'touch', pointerId: 1 });

      // 3. pointercancel mid-drag also reverts cleanly
      const p3Down = { type: 'pointerdown', pointerType: 'touch', pointerId: 3, isPrimary: true, button: 0, clientX: startClientX, clientY: 250, cancelable: true };
      win.dispatchEvent(p3Down);
      lOutGrp.dispatchEvent(p3Down);
      assert.equal(sync.isDragging(), true);
      win.dispatchEvent({ type: 'pointermove', pointerType: 'touch', pointerId: 3, clientX: startClientX + 5, clientY: 250, cancelable: true });
      assert.notEqual(state.curLines.L.out.a, origA);
      win.dispatchEvent({ type: 'pointercancel', pointerType: 'touch', pointerId: 3 });
      assert.equal(sync.isDragging(), false);
      assert.equal(state.curLines.L.out.a, origA, 'pointercancel must revert line');
      assert.equal(state.adjusted, false, 'pointercancel must revert state.adjusted');

      // 4. Normal 1-finger drag + pointerup commits the adjusted line
      const p4Down = { type: 'pointerdown', pointerType: 'touch', pointerId: 4, isPrimary: true, button: 0, clientX: startClientX, clientY: 250, cancelable: true };
      win.dispatchEvent(p4Down);
      lOutGrp.dispatchEvent(p4Down);
      win.dispatchEvent({ type: 'pointermove', pointerType: 'touch', pointerId: 4, clientX: startClientX + 4, clientY: 250, cancelable: true });
      win.dispatchEvent({ type: 'pointerup', pointerType: 'touch', pointerId: 4 });
      assert.equal(sync.isDragging(), false);
      assert.ok(Math.abs(state.curLines.L.out.a - (origA + 8)) < 0.01, 'normal pointerup should commit drag');
      assert.equal(state.adjusted, true);
    } finally {
      // 5. destroy() removes all global capture listeners
      sync.destroy();
    }
    for (const evt of ['pointerdown', 'pointerup', 'pointercancel', 'touchstart']) {
      assert.equal((activeWinListeners.get(evt) || []).length, 0, `${evt} window listener must be cleaned up on destroy()`);
    }
    env.restore();
    env = null;
  });
});

describe('psa/cert-page: runPsaCertPage end-to-end (front/back, loupe, painted rect, /departments guard)', () => {
  let env;
  let origImage;
  let origCreateObjUrl;
  let origRevokeObjUrl;
  const frontPixels = makeSlabPixels('front', 300, 500);
  const backPixels = makeSlabPixels('back', 300, 500);
  const blobSideByUrl = new Map();
  let objSeq = 1;

  before(() => {
    env = installMockBrowser({ url: 'https://www.psacard.com/cert/12345678/psa/departments' });
    origImage = globalThis.Image;
    origCreateObjUrl = URL.createObjectURL;
    origRevokeObjUrl = URL.revokeObjectURL;

    URL.createObjectURL = (blob) => {
      const u = `blob:psa-test/${objSeq++}`;
      blobSideByUrl.set(u, blob._side || 'front');
      return u;
    };
    URL.revokeObjectURL = (u) => { blobSideByUrl.delete(u); };

    // Intercept Blob to tag front vs back from the ArrayBuffer sentinel byte
    const OrigBlob = globalThis.Blob;
    globalThis.Blob = class TaggedBlob extends OrigBlob {
      constructor(parts, opts) {
        super(parts, opts);
        const first = parts && parts[0];
        if (first instanceof ArrayBuffer) {
          this._side = new Uint8Array(first)[0] === 2 ? 'back' : 'front';
        }
      }
    };
    env._origBlob = OrigBlob;

    globalThis.Image = class MockImage {
      constructor() {
        this.naturalWidth = 300;
        this.naturalHeight = 500;
        this._src = '';
      }
      set src(v) {
        this._src = v;
        this._side = blobSideByUrl.get(v) || 'front';
        queueMicrotask(() => { if (this.onload) this.onload(); });
      }
      get src() { return this._src; }
    };

    // Route canvas drawImage -> getImageData to return exact front or back synthetic slab pixels
    const origCreateEl = env.document.createElement.bind(env.document);
    env.document.createElement = (tag) => {
      const node = origCreateEl(tag);
      if (String(tag).toLowerCase() === 'canvas') {
        let lastSide = 'front';
        node.getContext = () => ({
          drawImage(img) { lastSide = (img && img._side) || 'front'; },
          getImageData(_x, _y, w, h) {
            const src = lastSide === 'back' ? backPixels : frontPixels;
            const out = new PolyImageData(w, h);
            for (let y = 0; y < h; y++) {
              const sy = Math.min(src.height - 1, Math.floor((y / h) * src.height));
              for (let x = 0; x < w; x++) {
                const sx = Math.min(src.width - 1, Math.floor((x / w) * src.width));
                const si = (sy * src.width + sx) * 4;
                const di = (y * w + x) * 4;
                out.data[di] = src.data[si];
                out.data[di + 1] = src.data[si + 1];
                out.data[di + 2] = src.data[si + 2];
                out.data[di + 3] = 255;
              }
            }
            return out;
          },
        });
      }
      return node;
    };

    globalThis.GM = {
      xmlHttpRequest: ({ url, onload }) => {
        const buf = new Uint8Array(6000);
        buf[0] = /back/i.test(url) ? 2 : 1;
        onload({ status: 200, response: buf.buffer });
      },
    };
  });

  after(() => {
    globalThis.Image = origImage;
    globalThis.Blob = env._origBlob;
    URL.createObjectURL = origCreateObjUrl;
    URL.revokeObjectURL = origRevokeObjUrl;
    env.restore();
  });

  it('guards /departments, activates on SPA navigation to /psa with front/back discovery when centeringGuides is enabled, hides back lines by default while back hover loupe works within painted rect, and cleans up on popstate back', async () => {
    const doc = env.document;
    doc.body.replaceChildren();
    env.localStorage.clear();
    env.localStorage.setItem(`${STORE_PREFIX}settings`, JSON.stringify({ centeringGuides: true }));
    env.location.setUrl('https://www.psacard.com/cert/12345678/psa/departments');

    const row = doc.createElement('div');
    row.className = 'cert-gallery';
    const frontWrap = doc.createElement('div');
    const backWrap = doc.createElement('div');

    const frontImg = doc.createElement('img');
    frontImg.setAttribute('itemprop', 'contentUrl');
    frontImg.setAttribute('src', 'https://www.psacard.com/_next/image?url=https%3A%2F%2Fd1htnxwo4o0jhw.cloudfront.net%2Fcert%2F12345678%2Fsmall%2Ffront.jpg&w=640&q=75');
    frontImg.naturalWidth = 300;
    frontImg.naturalHeight = 500;
    frontImg._computedStyle = { objectFit: 'contain' };
    // Wide 400x500 box with 300x500 aspect -> painted rect is x=[50..350], y=[0..500]
    frontImg.setRect({ left: 0, top: 0, width: 400, height: 500 });

    const backImg = doc.createElement('img');
    backImg.setAttribute('itemprop', 'contentUrl');
    backImg.setAttribute('src', 'https://d1htnxwo4o0jhw.cloudfront.net/cert/12345678/small/back.jpg');
    backImg.naturalWidth = 300;
    backImg.naturalHeight = 500;
    backImg._computedStyle = { objectFit: 'contain' };
    // Box left=420..820 (w=400, h=500) -> painted rect is x=[470..770], y=[0..500]
    backImg.setRect({ left: 420, top: 0, width: 400, height: 500 });

    frontWrap.appendChild(frontImg);
    backWrap.appendChild(backImg);
    row.append(frontWrap, backWrap);
    doc.body.appendChild(row);

    // 1. Start on /departments -> must NOT attach overlays or insert centering bar
    await runPsaCertPage();
    assert.equal(doc.getElementById('psa-cf-psa-bar'), null);
    assert.equal(doc.querySelectorAll('.psa-cf-psa-svg').length, 0);

    // 2. SPA-navigate to /cert/12345678/psa and fire mutation -> discovers both front & back
    env.location.setUrl('https://www.psacard.com/cert/12345678/psa');
    env.triggerMutation([{ type: 'childList', target: doc.body, addedNodes: [row], removedNodes: [] }]);
    await new Promise((r) => setTimeout(r, 40));

    const bar = doc.getElementById('psa-cf-psa-bar');
    assert.ok(bar, 'expected centering bar after navigating to /psa');
    const cards = bar.querySelectorAll('.psa-cf-psa-card');
    assert.equal(cards.length, 2, 'expected Front and Back centering cards');

    const frontSvg = frontWrap.querySelector('.psa-cf-psa-svg');
    const backSvg = backWrap.querySelector('.psa-cf-psa-svg');
    assert.ok(frontSvg && backSvg, 'expected SVG overlays on both front and back');
    // Front overlay visible by default; Back overlay hidden by default
    assert.notEqual(frontSvg.style.display, 'none');
    assert.equal(backSvg.style.display, 'none');
    const backCard = cards.find((c) => c.textContent.includes('Back Centering'));
    const backToggle = backCard.querySelector('.psa-cf-psa-btn');
    assert.equal(backToggle.textContent, 'Show');
    backToggle.click();
    assert.notEqual(backSvg.style.display, 'none');
    assert.equal(backToggle.textContent, 'Hide');
    backToggle.click();
    assert.equal(backSvg.style.display, 'none');
    assert.equal(backToggle.textContent, 'Show');

    // 3. Hover over back painted rect [470..770] -> zoom loupe MUST appear (without guide lines)
    env.window.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 600, clientY: 250, target: backImg });
    const loupe = doc.getElementById('psa-cf-loupe');
    assert.ok(loupe, 'expected centering loupe element');
    assert.equal(loupe.hidden, false, 'back hover loupe should show inside painted rect even when back lines are hidden');

    // 4. Hover in letterbox padding OUTSIDE back painted rect (clientX=430 is inside box [420..820] but outside painted [470..770]) -> loupe hides!
    env.window.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 430, clientY: 250, target: backImg });
    assert.equal(loupe.hidden, true, 'loupe must hide outside getPaintedImgRect letterbox bounds');

    // 5. Hover back inside painted rect then scroll -> scroll hides loupe
    env.window.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 600, clientY: 250, target: backImg });
    assert.equal(loupe.hidden, false);
    env.window.dispatchEvent({ type: 'scroll' });
    assert.equal(loupe.hidden, true, 'scroll must hide hover loupe');

    // 6. popstate back to /departments -> cleans up overlays & removes bar
    env.location.setUrl('https://www.psacard.com/cert/12345678/psa/departments');
    env.window.dispatchEvent({ type: 'popstate' });
    assert.equal(doc.getElementById('psa-cf-psa-bar'), null);
    assert.equal(doc.querySelectorAll('.psa-cf-psa-svg').length, 0);
  });

  it('defaults centeringGuides to false: upgrades front/back to full-res and enables inline/lightbox hover loupe without creating centering SVGs or bar', async () => {
    const doc = env.document;
    doc.body.replaceChildren();
    env.localStorage.clear();
    env.location.setUrl('https://www.psacard.com/cert/12345678/psa/departments');

    const row = doc.createElement('div');
    row.className = 'cert-gallery';
    const frontWrap = doc.createElement('div');
    const backWrap = doc.createElement('div');

    const frontImg = doc.createElement('img');
    frontImg.setAttribute('itemprop', 'contentUrl');
    frontImg.setAttribute('src', 'https://www.psacard.com/_next/image?url=https%3A%2F%2Fd1htnxwo4o0jhw.cloudfront.net%2Fcert%2F12345678%2Fsmall%2Ffront.jpg&w=640&q=75');
    frontImg.setAttribute('srcset', 'small.jpg 1x');
    frontImg.naturalWidth = 300;
    frontImg.naturalHeight = 500;
    frontImg._computedStyle = { objectFit: 'contain' };
    frontImg.setRect({ left: 0, top: 0, width: 400, height: 500 });

    const backImg = doc.createElement('img');
    backImg.setAttribute('itemprop', 'contentUrl');
    backImg.setAttribute('src', 'https://d1htnxwo4o0jhw.cloudfront.net/cert/12345678/small/back.jpg');
    backImg.naturalWidth = 300;
    backImg.naturalHeight = 500;
    backImg._computedStyle = { objectFit: 'contain' };
    backImg.setRect({ left: 420, top: 0, width: 400, height: 500 });

    frontWrap.appendChild(frontImg);
    backWrap.appendChild(backImg);
    row.append(frontWrap, backWrap);
    doc.body.appendChild(row);

    await runPsaCertPage();
    env.location.setUrl('https://www.psacard.com/cert/12345678/psa');
    env.triggerMutation([{ type: 'childList', target: doc.body, addedNodes: [row], removedNodes: [] }]);
    await new Promise((r) => setTimeout(r, 40));

    // Full-res upgrade ran on both front & back, while zero centering UI was injected
    assert.equal(frontImg.src, 'https://d1htnxwo4o0jhw.cloudfront.net/cert/12345678/front.jpg');
    assert.equal(frontImg.getAttribute('srcset'), null);
    assert.equal(backImg.src, 'https://d1htnxwo4o0jhw.cloudfront.net/cert/12345678/back.jpg');
    assert.equal(doc.querySelectorAll('.psa-cf-psa-svg').length, 0);
    assert.equal(doc.getElementById('psa-cf-psa-bar'), null);
    assert.equal(frontWrap.dataset.psaCfDragGuard, undefined);

    // Front hover loupe works within painted rect [50..350] with no lines or badge
    env.window.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 200, clientY: 250, target: frontImg });
    const loupe = doc.getElementById('psa-cf-loupe');
    assert.ok(loupe, 'expected hover loupe');
    assert.equal(loupe.hidden, false);
    assert.equal(loupe.querySelector('.psa-cf-loupe-badge').hidden, true);
    for (const ln of loupe.querySelectorAll('.psa-cf-loupe-svg line')) {
      assert.equal(ln.style.display, 'none');
    }

    // Back hover loupe works within painted rect [470..770] and hides outside painted bounds
    env.window.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 600, clientY: 250, target: backImg });
    assert.equal(loupe.hidden, false);
    env.window.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 430, clientY: 250, target: backImg });
    assert.equal(loupe.hidden, true);

    // Lightbox modal hover loupe works without injecting lightbox SVG or HUD
    const dlg = doc.createElement('dialog');
    const lbImg = doc.createElement('img');
    lbImg.setAttribute('src', 'https://d1htnxwo4o0jhw.cloudfront.net/cert/12345678/front.jpg');
    lbImg.naturalWidth = 300;
    lbImg.naturalHeight = 500;
    lbImg._computedStyle = { objectFit: 'contain' };
    lbImg.setRect({ left: 100, top: 20, width: 400, height: 600 });
    dlg.appendChild(lbImg);
    doc.body.appendChild(dlg);
    env.triggerMutation([{ type: 'childList', target: doc.body, addedNodes: [dlg], removedNodes: [] }]);

    assert.equal(doc.querySelectorAll('.psa-cf-lb-svg').length, 0);
    assert.equal(doc.getElementById('psa-cf-lb-hud'), null);

    env.window.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 300, clientY: 320, target: lbImg });
    assert.equal(loupe.hidden, false);
    assert.equal(loupe.parentNode, dlg);

    env.location.setUrl('https://www.psacard.com/cert/12345678/psa/departments');
    env.window.dispatchEvent({ type: 'popstate' });
    assert.equal(loupe.hidden, true);
  });
});
