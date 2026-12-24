import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowser } from './helpers/mock-dom.mjs';
import {
  OVERLAY_HOST_ID,
  openSlabScannerOverlay,
} from '../src/scanner/overlay.js';
import { SCANNER_OVERLAY_CSS } from '../src/scanner/overlay-styles.js';
import {
  CL_SCAN_STYLE_ID,
  COLLECTION_SCAN_BTN_ID,
  automateCardLadderCertCsvUpload,
  mountCollectionScanner,
} from '../src/cardladder/collection-scanner.js';
import {
  QUICK_COMPS_SCAN_BTN_ID,
  buildQuickCompsUrl,
  mountQuickCompsScanner,
} from '../src/cardladder/quick-comps-scanner.js';

class MockDataTransfer {
  constructor() {
    this._files = [];
    this.items = {
      add: (file) => { this._files.push(file); },
    };
  }
  get files() {
    return this._files;
  }
}

class MockFile {
  constructor(parts, name, opts = {}) {
    this.parts = parts;
    this.name = name;
    this.type = opts.type || '';
  }
  async text() {
    return this.parts.join('');
  }
}

function makeFakeBridge(scanImpl = async () => ({ detections: [], candidateLabels: [] })) {
  let terminated = 0;
  let warmed = 0;
  return {
    get terminated() { return terminated; },
    get warmed() { return warmed; },
    warm: async () => { warmed++; return 'main'; },
    scan: scanImpl,
    terminate: () => { terminated++; },
    isWorkerActive: () => false,
  };
}

describe('scanner/overlay: Shadow DOM lifecycle, collection tray, quick-comps & media inputs', () => {
  let env;
  beforeEach(() => { env = null; });
  afterEach(() => {
    if (env) {
      env.window.dispatchEvent({ type: 'pagehide' });
      env.restore();
    }
  });

  it('mounts isolated Shadow DOM, locks body scroll, stops camera tracks + worker on Escape close', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/collection' });
    env.document.body.style.overflow = 'auto';

    let trackStopped = 0;
    const fakeStream = {
      getTracks: () => [{ stop: () => { trackStopped++; } }],
    };
    const bridge = makeFakeBridge();
    let closedCalled = 0;

    const handle = openSlabScannerOverlay({
      mode: 'collection',
      bridge,
      getUserMedia: async () => fakeStream,
      onClose: () => { closedCalled++; },
    });

    // Wait a microtask for startCamera() to attach fakeStream
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(env.document.body.style.overflow, 'hidden');
    assert.ok(env.document.getElementById(OVERLAY_HOST_ID));
    assert.ok(handle.shadowRoot, 'overlay must use Shadow DOM');
    const styleNode = handle.shadowRoot.querySelector('style');
    assert.ok(styleNode && styleNode.textContent === SCANNER_OVERLAY_CSS);

    // Escape closes overlay and restores body scroll + tears down camera & worker
    env.window.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });

    assert.equal(handle.getState().closed, true);
    assert.equal(closedCalled, 1);
    assert.equal(trackStopped, 1);
    assert.equal(bridge.terminated, 1);
    assert.equal(env.document.body.style.overflow, 'auto');
    assert.equal(env.document.getElementById(OVERLAY_HOST_ID), null);
  });

  it('collection mode deduplicates slabs, reports TAG/ACE non-importable, removes chips, and exports CSV with defaults', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/collection' });
    const bridge = makeFakeBridge();
    let importedPayload = null;

    const handle = openSlabScannerOverlay({
      mode: 'collection',
      bridge,
      getUserMedia: async () => { throw Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }); },
      onImport: async (payload) => { importedPayload = payload; },
    });
    await new Promise((r) => setTimeout(r, 0));

    // Camera denied -> fallback notice visible
    assert.equal(handle.shadowRoot.querySelector('.ov-fallback').hidden, false);

    // Feed detections including duplicate PSA, BGS, and unsupported TAG + unread candidate label
    handle.addDetections(
      [
        { grader: 'PSA', cert: '123456789', slabBox: { x: 10, y: 10, w: 100, h: 160 } },
        { grader: 'PSA', cert: '123456789', slabBox: { x: 10, y: 10, w: 100, h: 160 } },
        { grader: 'BGS', cert: '0015432109', slabBox: { x: 130, y: 10, w: 100, h: 160 } },
        { grader: 'TAG', cert: 'A1234567', slabBox: { x: 250, y: 10, w: 100, h: 160 } },
      ],
      [{ x: 400, y: 20, w: 120, h: 40, grader: 'PSA' }],
      800,
      600,
    );

    assert.equal(handle.getState().scanned.length, 3);
    assert.equal(handle.shadowRoot.querySelectorAll('.ov-box-hit').length, 3);
    assert.equal(handle.shadowRoot.querySelectorAll('.ov-box-unread').length, 1);
    assert.match(handle.shadowRoot.querySelector('.ov-tray-summary').textContent, /2 slabs ready/);
    assert.match(handle.shadowRoot.querySelector('.ov-tray-skipped').textContent, /1 non-importable \(TAG\)/);

    // Remove BGS chip via × button
    const chips = handle.shadowRoot.querySelectorAll('.ov-chip');
    assert.equal(chips.length, 3);
    const bgsChip = chips.find((c) => c.dataset.key === 'BGS:0015432109');
    bgsChip.querySelector('.ov-chip-rm').click();
    assert.equal(handle.getState().scanned.length, 2);

    // Fill optional Investment & Notes and click Import
    const inputs = handle.shadowRoot.querySelectorAll('.ov-input');
    inputs[0].value = '175';
    inputs[1].value = 'Card show pickup';

    const importBtn = handle.shadowRoot.querySelector('.ov-btn-primary');
    assert.match(importBtn.textContent, /Import 1 Slab/);
    importBtn.click();

    await new Promise((r) => setTimeout(r, 10));
    assert.ok(importedPayload, 'onImport should be invoked');
    assert.equal(importedPayload.imported.length, 1);
    assert.equal(importedPayload.skipped.length, 1);
    assert.equal(importedPayload.skipped[0].grader, 'TAG');
    assert.match(importedPayload.csv, /Date Purchased,Cert #,Grader,Investment,Notes/);
    assert.match(importedPayload.csv, /,123456789,PSA,175,Card show pickup/);
    assert.equal(handle.getState().closed, true, 'overlay closes after successful import');
  });

  it('quick-comps mode rejects TAG/ACE with inline notice and immediately locks + closes on PSA/CGC/BGS/SGC', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/sales-history' });
    let trackStopped = 0;
    const bridge = makeFakeBridge();
    let selected = null;

    const handle = openSlabScannerOverlay({
      mode: 'quick-comps',
      bridge,
      getUserMedia: async () => ({ getTracks: () => [{ stop: () => { trackStopped++; } }] }),
      onSelect: (hit) => { selected = hit; },
    });
    await Promise.resolve();
    await Promise.resolve();

    // TAG slab -> stays open and shows inline notice
    handle.addDetections([{ grader: 'TAG', cert: 'A1234567' }], [], 640, 480);
    assert.equal(selected, null);
    assert.equal(handle.getState().closed, false);
    assert.equal(handle.shadowRoot.querySelector('.ov-notice').hidden, false);
    assert.match(handle.shadowRoot.querySelector('.ov-notice').textContent, /TAG/);

    // BGS slab -> locks immediately, stops camera + worker, closes overlay, calls onSelect
    handle.addDetections([{ grader: 'BGS', cert: '0015432109' }], [], 640, 480);
    assert.deepEqual(selected, { grader: 'BGS', cert: '0015432109', clGrader: 'beckett' });
    assert.equal(handle.getState().closed, true);
    assert.equal(trackStopped, 1);
    assert.equal(bridge.terminated, 1);
  });

  it('handles Photo and Video Sweep file inputs cleanly even when camera is unavailable', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/collection' });
    const origCreateBitmap = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async () => ({ width: 400, height: 300, close() {} });

    let scanCall = 0;
    const bridge = makeFakeBridge(async () => {
      scanCall++;
      if (scanCall === 1) {
        return { detections: [{ grader: 'PSA', cert: '87654321' }], candidateLabels: [] };
      }
      return { detections: [{ grader: 'CGC', cert: '4012345678' }], candidateLabels: [] };
    });

    const handle = openSlabScannerOverlay({
      mode: 'collection',
      bridge,
      getUserMedia: null,
      extractVideo: async () => ({
        ok: true,
        width: 400,
        height: 300,
        frames: [{ winIdx: 0, timeSec: 0.5, hSharp: 60, src: { width: 400, height: 300 } }],
      }),
    });

    try {
      await handle.handlePhotoFile(new MockFile(['img'], 'slab.jpg', { type: 'image/jpeg' }));
      await handle.handleVideoFile(new MockFile(['vid'], 'sweep.mov', { type: 'video/quicktime' }));

      assert.deepEqual(
        handle.getState().scanned.map((s) => `${s.grader}:${s.cert}`),
        ['PSA:87654321', 'CGC:4012345678'],
      );
    } finally {
      handle.close();
      if (origCreateBitmap === undefined) delete globalThis.createImageBitmap;
      else globalThis.createImageBitmap = origCreateBitmap;
    }
  });
});

describe('cardladder/collection-scanner: Option 1 /collection mount & pure-DOM Cert CSV upload', () => {
  let env;
  beforeEach(() => { env = null; });
  afterEach(() => {
    if (env) {
      env.window.dispatchEvent({ type: 'pagehide' });
      env.restore();
    }
  });

  function buildCollectionDom(doc) {
    const view = doc.createElement('div');
    view.className = 'collection-view';
    const actions = doc.createElement('div');
    actions.className = 'align';
    const addBtn = doc.createElement('button');
    addBtn.className = 'icon-button add-card';
    actions.appendChild(addBtn);
    view.appendChild(actions);
    doc.body.appendChild(view);
    return { view, actions, addBtn };
  }

  it('mounts Scan Slabs button on /collection and unmounts cleanly on SPA route leave', () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/collection' });
    const { actions, addBtn } = buildCollectionDom(env.document);

    const ctl = mountCollectionScanner({ openOverlay: () => ({ close() {} }) });
    const scanBtn = env.document.getElementById(COLLECTION_SCAN_BTN_ID);
    assert.ok(scanBtn, 'Scan Slabs button should mount on /collection');
    assert.equal(scanBtn.parentNode, actions);
    assert.equal(scanBtn.nextSibling, addBtn, 'Scan Slabs button should sit directly beside Add Card button');
    const styleEl = env.document.getElementById(CL_SCAN_STYLE_ID);
    assert.ok(styleEl, 'Card Ladder scan button CSS should be injected');
    assert.match(styleEl.textContent, /\.psa-cf-cl-scan-pill:not\(:last-child\)\{margin-right:20px\}/);
    assert.match(styleEl.textContent, /\.psa-cf-cl-scan-icon:not\(:last-child\)\{margin-right:10px\}/);

    // bfcache-persisted pagehide must not tear down the scanner
    env.window.dispatchEvent({ type: 'pagehide', persisted: true });
    assert.ok(env.document.getElementById(COLLECTION_SCAN_BTN_ID), 'button must survive persisted pagehide');

    // Navigate away to /sales-history via SPA route change
    env.location.setUrl('https://app.cardladder.com/sales-history');
    env.window.dispatchEvent({ type: 'popstate' });
    assert.equal(env.document.getElementById(COLLECTION_SCAN_BTN_ID), null, 'button must unmount off /collection');

    // Navigate back to /collection -> remounts cleanly
    env.location.setUrl('https://app.cardladder.com/collection');
    env.window.dispatchEvent({ type: 'popstate' });
    assert.ok(env.document.getElementById(COLLECTION_SCAN_BTN_ID));
    ctl.teardown();
    assert.equal(env.document.getElementById(COLLECTION_SCAN_BTN_ID), null);
  });

  it('automates Add Card -> Cert CSV -> DataTransfer File injection + change event via pure DOM', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/collection' });
    const { addBtn } = buildCollectionDom(env.document);

    let receivedCsv = null;
    let receivedFileName = null;

    // Simulate Card Ladder's Add Card chooser modal opening on Add click
    addBtn.addEventListener('click', () => {
      const modal = env.document.createElement('div');
      modal.className = 'other-options';
      const certCsvCard = env.document.createElement('div');
      certCsvCard.className = 'cta-card card';
      const h5 = env.document.createElement('h5');
      h5.textContent = 'Cert CSV';
      certCsvCard.appendChild(h5);
      modal.appendChild(certCsvCard);
      env.document.body.appendChild(modal);

      // Simulate Cert CSV upload modal opening on Cert CSV card click
      certCsvCard.addEventListener('click', () => {
        const uploadWrap = env.document.createElement('div');
        uploadWrap.className = 'file-upload';
        const input = env.document.createElement('input');
        input.setAttribute('type', 'file');
        input.setAttribute('accept', '.csv');
        input.addEventListener('change', async () => {
          const f = input.files && input.files[0];
          if (f) {
            receivedFileName = f.name;
            receivedCsv = await f.text();
          }
        });
        uploadWrap.appendChild(input);
        env.document.body.appendChild(uploadWrap);
      });
    });

    const csv = 'Date Purchased,Cert #,Grader,Investment,Notes\r\n,123456789,PSA,100,Show\r\n,0015432109,Beckett,,';
    const res = await automateCardLadderCertCsvUpload(csv, {
      document: env.document,
      File: MockFile,
      DataTransfer: MockDataTransfer,
      Event: class MockEvent { constructor(type, init) { this.type = type; Object.assign(this, init); } },
      timeoutMs: 500,
      pollMs: 5,
    });

    await Promise.resolve();
    assert.equal(res.ok, true);
    assert.equal(receivedFileName, 'scanned-slabs.csv');
    assert.equal(receivedCsv, csv);
  });

  it('throws a clear error when Card Ladder Cert CSV modal is not present', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/collection' });
    buildCollectionDom(env.document);

    await assert.rejects(
      () => automateCardLadderCertCsvUpload('Date Purchased,Cert #,Grader,Investment,Notes', {
        document: env.document,
        File: MockFile,
        DataTransfer: MockDataTransfer,
        timeoutMs: 80,
        pollMs: 10,
      }),
      /Cert CSV/i,
    );
  });
});

describe('cardladder/quick-comps-scanner: Option 2 /sales-history mount & single-slab navigation', () => {
  let env;
  beforeEach(() => { env = null; });
  afterEach(() => {
    if (env) {
      env.window.dispatchEvent({ type: 'pagehide' });
      env.restore();
    }
  });

  it('mounts Scan icon button beside .search-area on /sales-history, navigates on scan, and unmounts on route leave', () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/sales-history' });
    const sf = env.document.createElement('div');
    sf.className = 'shared-filters';
    const align = env.document.createElement('div');
    align.className = 'align';
    const searchArea = env.document.createElement('div');
    searchArea.className = 'search-area search-area-filters';
    const tuneWrap = env.document.createElement('div');
    align.append(searchArea, tuneWrap);
    sf.appendChild(align);
    env.document.body.appendChild(sf);

    let openedOpts = null;
    const ctl = mountQuickCompsScanner({
      openOverlay: (opts) => { openedOpts = opts; return { close() {} }; },
    });

    const btn = env.document.getElementById(QUICK_COMPS_SCAN_BTN_ID);
    assert.ok(btn, 'Scan icon button should mount on /sales-history');
    assert.equal(btn.parentNode, align);
    assert.equal(searchArea.nextSibling, btn);

    btn.click();
    assert.ok(openedOpts && openedOpts.mode === 'quick-comps');

    // Simulate decoding a Beckett BGS slab -> navigates to sales-history?cert=...&grader=beckett&psa_cf_profile=1
    openedOpts.onSelect({ grader: 'BGS', cert: '0015432109', clGrader: 'beckett' });
    assert.deepEqual(env.location.assigned, [
      'https://app.cardladder.com/sales-history?cert=0015432109&grader=beckett&psa_cf_profile=1',
    ]);

    // Verify URL builder for all 4 Card Ladder graders + TAG rejection
    assert.equal(buildQuickCompsUrl('PSA', '123456789'), 'https://app.cardladder.com/sales-history?cert=123456789&grader=psa&psa_cf_profile=1');
    assert.equal(buildQuickCompsUrl('CGC', '4012345678'), 'https://app.cardladder.com/sales-history?cert=4012345678&grader=cgc&psa_cf_profile=1');
    assert.equal(buildQuickCompsUrl('SGC', '1234567-001'), 'https://app.cardladder.com/sales-history?cert=1234567-001&grader=sgc&psa_cf_profile=1');
    assert.equal(buildQuickCompsUrl('TAG', 'A1234567'), null);

    // bfcache-persisted pagehide must not tear down the quick-comps scanner
    env.window.dispatchEvent({ type: 'pagehide', persisted: true });
    assert.ok(env.document.getElementById(QUICK_COMPS_SCAN_BTN_ID), 'button must survive persisted pagehide');

    // Leave /sales-history -> button unmounts
    env.location.setUrl('https://app.cardladder.com/profiles/prof_1');
    env.window.dispatchEvent({ type: 'popstate' });
    assert.equal(env.document.getElementById(QUICK_COMPS_SCAN_BTN_ID), null);
    ctl.teardown();
  });

  it('respects runtime localStorage flag overrides ("0" disables mounting even when compiled in)', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/sales-history' });
    const sf = env.document.createElement('div');
    sf.className = 'shared-filters';
    const align = env.document.createElement('div');
    const searchArea = env.document.createElement('div');
    searchArea.className = 'search-area search-area-filters';
    align.appendChild(searchArea);
    sf.appendChild(align);
    env.document.body.appendChild(sf);

    globalThis.__FEATURE_CL_COLLECTION_SCANNER__ = true;
    globalThis.__FEATURE_CL_QUICK_COMPS__ = true;
    try {
      // Disable via localStorage override
      env.localStorage.setItem('psa_cf_flag_clQuickComps', '0');
      env.localStorage.setItem('psa_cf_flag_clCollectionScanner', '0');

      const pageMod = await import(`../src/cardladder/page.js?flag_gate=${Date.now()}`);
      pageMod.runCardLadderPage();
      assert.equal(env.document.getElementById(QUICK_COMPS_SCAN_BTN_ID), null, 'quick-comps must stay off when localStorage flag=0');

      // Re-enable via localStorage override -> mounts cleanly!
      env.localStorage.setItem('psa_cf_flag_clQuickComps', '1');
      pageMod.runCardLadderPage();
      assert.ok(env.document.getElementById(QUICK_COMPS_SCAN_BTN_ID), 'quick-comps should mount when compiled in and localStorage flag=1');
    } finally {
      delete globalThis.__FEATURE_CL_COLLECTION_SCANNER__;
      delete globalThis.__FEATURE_CL_QUICK_COMPS__;
    }
  });
});
