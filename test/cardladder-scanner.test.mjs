import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowser } from './helpers/mock-dom.mjs';
import {
  CL_APPCHECK_COMPOSITE_KEY,
  CL_APPCHECK_IDB_NAME,
  CL_APPCHECK_IDB_STORE,
  CL_AUTH_IDB_NAME,
  CL_AUTH_IDB_STORE,
  clearProfileCache,
  isPsaCertScanUrl,
  lookupCardLadderSlab,
  normalizeSaleDate,
  readCardLadderTokens,
  readFirebaseAppCheckToken,
  readFirebaseAuthToken,
  selectKeyGrades,
} from '../src/cardladder/api.js';
import {
  analyzePsaCenteringUrl,
  formatCompactRatio,
  openCenteringLightbox,
} from '../src/psa/centering-inspector.js';
import {
  SCANNER_ITEMS_KEY,
  WORKSPACE_HOST_ID,
  createScannerWorkspace,
  formatCurrency,
  formatShortDate,
  gradeColorTier,
  loadCachedScannerItems,
} from '../src/scanner/overlay.js';
import { LIVE_TARGET_ROI, getLiveTargetRoi } from '../src/scanner/multi-slab.js';
import { SCANNER_WORKSPACE_CSS } from '../src/scanner/overlay-styles.js';
import {
  SIDEBAR_SCAN_BTN_ID,
  SIDEBAR_SCAN_STYLE_ID,
  mountSidebarScanner,
  readCardLadderTheme,
} from '../src/cardladder/sidebar-scanner.js';
import {
  automateCardLadderCertCsvUpload,
  findCertCsvFileInput,
  findCertCsvOption,
  isElementVisible,
} from '../src/cardladder/collection-scanner.js';
import { CSS as DOM_CSS } from '../src/ui/dom.js';

function makeFakeBridge(scanImpl = async () => ({ detections: [], candidateLabels: [] })) {
  let terminated = 0;
  let warmed = 0;
  let mfsrResets = 0;
  return {
    get terminated() { return terminated; },
    get warmed() { return warmed; },
    get mfsrResets() { return mfsrResets; },
    warm: async () => { warmed++; return 'main'; },
    scan: scanImpl,
    resetMfsr: () => { mfsrResets++; },
    terminate: () => { terminated++; },
    isWorkerActive: () => false,
  };
}

function makeMockIndexedDB(dbs = {}) {
  let abortedCreations = 0;
  return {
    get abortedCreations() { return abortedCreations; },
    open(name) {
      const req = { result: null, transaction: { abort() { abortedCreations++; } } };
      queueMicrotask(() => {
        if (!Object.prototype.hasOwnProperty.call(dbs, name)) {
          if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ oldVersion: 0 });
          if (typeof req.onerror === 'function') req.onerror({});
          return;
        }
        const stores = dbs[name];
        const db = {
          closed: false,
          objectStoreNames: { contains: (s) => Object.prototype.hasOwnProperty.call(stores, s) },
          close() { this.closed = true; },
          transaction(storeName) {
            const entries = stores[storeName] || {};
            return {
              objectStore() {
                return {
                  get(key) {
                    const r = { result: entries[key] };
                    queueMicrotask(() => { if (typeof r.onsuccess === 'function') r.onsuccess({ target: r }); });
                    return r;
                  },
                  getAll() {
                    const r = { result: Object.values(entries) };
                    queueMicrotask(() => { if (typeof r.onsuccess === 'function') r.onsuccess({ target: r }); });
                    return r;
                  },
                };
              },
            };
          },
        };
        req.result = db;
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      });
      return req;
    },
  };
}

function makeSampleProfileResponse(profileId = 'prof_charizard') {
  return {
    id: profileId,
    label: '1999 Pokemon Base Set Charizard Holo #4',
    year: '1999',
    set: 'Pokemon Base Set',
    subject: 'Charizard',
    variation: 'Holo',
    number: '4',
    image: 'https://img.cardladder.com/default-charizard.jpg',
    comboImages: {
      'psa|g10|base': 'https://img.cardladder.com/psa10-charizard.jpg',
      'psa|g9|base': 'https://img.cardladder.com/psa9-charizard.jpg',
    },
    totalPopulation: 4200,
    totalGems: 121,
    gemRate: 0.0288,
    graders: [
      {
        grader: 'psa',
        graderId: '544051',
        grades: [
          { grade: 'g10', label: '10', clValue: 11500, price: 11200, value: 121 },
          { grade: 'g9', label: '9', clValue: 1850, price: 1790, value: 642 },
          { grade: 'g8', label: '8', clValue: 610, price: 590, value: 1240 },
          { grade: 'g7', label: '7', clValue: 340, price: 325, value: 890 },
        ],
      },
    ],
  };
}

function buildCardLadderShell(doc, opts = {}) {
  const app = doc.createElement('div');
  app.id = 'app';
  if (opts.collapsed) app.classList.add('nav-collapsed');
  if (opts.dark !== false) doc.body.classList.add('dark');
  doc.body.style.setProperty('--theme-background', opts.dark === false ? '#FFFFFF' : '#13151B');
  doc.body.style.setProperty('--theme-color', opts.dark === false ? '#09090B' : '#F0F6FC');

  const nav = doc.createElement('nav');
  if (opts.drawerOpen) nav.classList.add('open');

  const makeNavLink = (href, label) => {
    const a = doc.createElement('a');
    a.className = `nav-item${opts.collapsed ? ' collapsed' : ''}`;
    a.href = href;
    const tw = doc.createElement('div');
    tw.className = 'text-wrapper';
    tw.textContent = label;
    a.appendChild(tw);
    return a;
  };

  const dashLink = makeNavLink('https://app.cardladder.com/dashboard', 'Dashboard');
  const colLink = makeNavLink('https://app.cardladder.com/collection', 'Collection');
  const salesLink = makeNavLink('https://app.cardladder.com/sales-history', 'Sales');
  const collapseBtn = doc.createElement('button');
  collapseBtn.className = 'nav-item collapse-toggle medium-up';
  nav.append(dashLink, colLink, salesLink, collapseBtn);

  const main = doc.createElement('main');
  const header = doc.createElement('header');
  const menuBtn = doc.createElement('button');
  menuBtn.className = 'menu icon-button';
  header.appendChild(menuBtn);

  const content = doc.createElement('section');
  content.id = 'content';
  const mask = doc.createElement('div');
  mask.className = 'mask';
  const panelView = doc.createElement('div');
  panelView.className = 'panel-view';
  content.append(mask, panelView);

  main.append(header, content);
  app.append(nav, main);
  doc.body.appendChild(app);

  return { app, nav, dashLink, colLink, salesLink, collapseBtn, header, menuBtn, content, mask, panelView };
}

describe('cardladder/api: same-origin IDB token reader & httpcertlookup -> httpprofile client', () => {
  beforeEach(() => {
    clearProfileCache();
  });

  it('reads unexpired Firebase Auth & App Check tokens from IndexedDB and ignores expired or missing DBs', async () => {
    const now = () => 1_700_000_000_000;
    const idb = makeMockIndexedDB({
      [CL_AUTH_IDB_NAME]: {
        [CL_AUTH_IDB_STORE]: {
          k1: { value: { stsTokenManager: { accessToken: 'auth_live_tok', expirationTime: now() + 3600_000 } } },
        },
      },
      [CL_APPCHECK_IDB_NAME]: {
        [CL_APPCHECK_IDB_STORE]: {
          [CL_APPCHECK_COMPOSITE_KEY]: {
            compositeKey: CL_APPCHECK_COMPOSITE_KEY,
            value: { token: 'appcheck_live_tok', expireTimeMillis: now() + 1800_000 },
          },
        },
      },
    });

    const tokens = await readCardLadderTokens({ indexedDB: idb, now });
    assert.deepEqual(tokens, { authToken: 'auth_live_tok', appCheckToken: 'appcheck_live_tok' });

    // Expired tokens return null
    const later = () => 1_700_010_000_000;
    assert.equal(await readFirebaseAuthToken({ indexedDB: idb, now: later }), null);
    assert.equal(await readFirebaseAppCheckToken({ indexedDB: idb, now: later }), null);

    // Missing DB aborts creation and returns nulls cleanly
    const emptyIdb = makeMockIndexedDB({});
    const missing = await readCardLadderTokens({ indexedDB: emptyIdb, now });
    assert.deepEqual(missing, { authToken: null, appCheckToken: null });
    assert.equal(emptyIdb.abortedCreations, 2);
  });

  it('chains httpcertlookup -> httpprofile, caches profile by canonicalProfileId, and handles unsupported graders', async () => {
    const calls = [];
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, data: body.data });
      if (url.endsWith('/httpcertlookup')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              label: 'Fallback Label',
              profileId: 'psa-544051',
              grader: 'psa',
              grade: 'g9',
              profile: { canonicalProfileId: 'prof_charizard' },
            },
          }),
        };
      }
      if (url.endsWith('/httpprofile')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ result: makeSampleProfileResponse(body.data.profileId) }),
        };
      }
      if (url.endsWith('/httpcardestimate')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              estimatedValue: 1850,
              lastSalePrice: 1790,
              lastSaleDate: '2026-12-18',
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({ error: { message: 'Not found' } }) };
    };

    const res1 = await lookupCardLadderSlab('PSA', '123456789', {
      fetch: mockFetch,
      tokens: { authToken: 'jwt_1', appCheckToken: 'ac_1' },
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.label, '1999 Pokemon Base Set Charizard Holo #4');
    assert.equal(res1.cardSet, '1999 Pokemon Base Set');
    assert.equal(res1.cardName, 'Charizard-Holo #4');
    assert.equal(res1.gradeLabel, '9');
    assert.equal(res1.clValue, 1850);
    assert.equal(res1.lastSold, 1790);
    assert.equal(res1.lastSoldDate, '2026-12-18');
    assert.equal(res1.pop, 642);
    assert.equal(res1.totalPopulation, 4200);
    assert.equal(res1.gemRate, 0.0288);
    assert.equal(res1.imageUrl, 'https://img.cardladder.com/psa9-charizard.jpg');
    assert.equal(res1.profileId, 'prof_charizard');
    assert.deepEqual(res1.keyGrades.map((g) => g.label), ['10', '9', '8']);
    assert.equal(res1.allGrades.length, 4);
    assert.equal(calls[0].headers.Authorization, 'Bearer jwt_1');
    assert.equal(calls[0].headers['X-Firebase-AppCheck'], 'ac_1');
    assert.equal(calls.filter((c) => c.url.endsWith('/httpprofile')).length, 1);
    assert.equal(calls.filter((c) => c.url.endsWith('/httpcardestimate')).length, 1);

    // Second cert with same canonicalProfileId + grade hits both profile & estimate caches
    const res2 = await lookupCardLadderSlab('PSA', '987654321', {
      fetch: mockFetch,
      tokens: { authToken: 'jwt_1', appCheckToken: 'ac_1' },
    });
    assert.equal(res2.ok, true);
    assert.equal(res2.lastSoldDate, '2026-12-18');
    assert.equal(calls.filter((c) => c.url.endsWith('/httpprofile')).length, 1);
    assert.equal(calls.filter((c) => c.url.endsWith('/httpcardestimate')).length, 1);

    // normalizeSaleDate handles ISO date strings, epoch ms, Firestore timestamps, and invalid values
    assert.equal(normalizeSaleDate('2026-12-18'), '2026-12-18');
    assert.equal(normalizeSaleDate({ _seconds: 1766016000 }), '2025-12-18T00:00:00.000Z');
    assert.equal(normalizeSaleDate('not-a-date'), null);
    assert.equal(normalizeSaleDate(null), null);

    // TAG is not supported on Card Ladder -> fast local skip without network call
    const tagRes = await lookupCardLadderSlab('TAG', 'A1234567', { fetch: mockFetch, tokens: {} });
    assert.equal(tagRes.ok, false);
    assert.equal(tagRes.reason, 'unsupported_grader');

    // selectKeyGrades handles half grades cleanly
    const keyHalf = selectKeyGrades([
      { grade: 'g10', label: '10', rank: 10, clValue: 1000, lastSold: null, pop: 5 },
      { grade: 'g9.5', label: '9.5', rank: 9.5, clValue: 450, lastSold: null, pop: 40 },
      { grade: 'g9', label: '9', rank: 9, clValue: 220, lastSold: null, pop: 120 },
      { grade: 'g8.5', label: '8.5', rank: 8.5, clValue: 130, lastSold: null, pop: 90 },
    ], 'g9.5', 3);
    assert.deepEqual(keyHalf.map((g) => g.label), ['10', '9.5', '9']);
  });
});

describe('scanner/overlay: centered Shadow DOM workspace, stop/resume camera, live Pop Report rows & actions', () => {
  let env;
  beforeEach(() => { env = null; });
  afterEach(() => {
    if (env) {
      env.window.dispatchEvent({ type: 'pagehide' });
      env.restore();
    }
  });

  it('mounts inside #content, supports Stop Camera -> Resume Scanning, enriches rows live with expandable Pop Report, and runs Save/Export/Clear', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard', innerWidth: 390, innerHeight: 844 });
    const { content } = buildCardLadderShell(env.document);

    let trackStopped = 0;
    let cameraStarts = 0;
    const fakeGetUserMedia = async () => {
      cameraStarts++;
      return { getTracks: () => [{ stop: () => { trackStopped++; } }] };
    };
    const bridge = makeFakeBridge();

    const lookupSlab = async (grader, cert) => {
      if (grader === 'PSA' && cert === '123456789') {
        return {
          ok: true,
          grader: 'PSA',
          clGrader: 'psa',
          cert,
          label: '1999 Pokemon Base Set Charizard Holo #4',
          cardSet: '1999 Pokemon Base Set',
          cardName: 'Charizard-Holo #4',
          grade: 'g9',
          gradeLabel: '9',
          clValue: 1850,
          lastSold: 1790,
          lastSoldDate: '2026-12-18',
          pop: 642,
          totalPopulation: 4200,
          gemRate: 0.0288,
          imageUrl: 'https://img.cardladder.com/psa9.jpg',
          profileId: 'prof_charizard',
          keyGrades: [
            { grade: 'g10', label: '10', clValue: 11500, lastSold: 11200, pop: 121 },
            { grade: 'g9', label: '9', clValue: 1850, lastSold: 1790, pop: 642 },
            { grade: 'g8', label: '8', clValue: 610, lastSold: 590, pop: 1240 },
          ],
          allGrades: [
            { grade: 'g10', label: '10', clValue: 11500, lastSold: 11200, pop: 121 },
            { grade: 'g9', label: '9', clValue: 1850, lastSold: 1790, pop: 642 },
            { grade: 'g8', label: '8', clValue: 610, lastSold: 590, pop: 1240 },
          ],
        };
      }
      return { ok: false, reason: 'not_found', grader, cert };
    };

    let savedPayload = null;
    let exportedPayload = null;

    const ws = createScannerWorkspace({
      mountContainer: content,
      bridge,
      getUserMedia: fakeGetUserMedia,
      lookupSlab,
      onSaveToCollection: async (payload) => { savedPayload = payload; return { ok: true }; },
      onExportCsv: (payload) => { exportedPayload = payload; },
    });

    try {
      await Promise.resolve();
      await Promise.resolve();

      assert.ok(env.document.getElementById(WORKSPACE_HOST_ID));
      assert.equal(ws.host.parentNode, content);
      assert.equal(ws.shadowRoot.querySelector('style').textContent, SCANNER_WORKSPACE_CSS);
      assert.match(SCANNER_WORKSPACE_CSS, /\[hidden\]\s*\{\s*display:\s*none\s*!important;\s*\}/);
      assert.match(SCANNER_WORKSPACE_CSS, /transition:\s*opacity\s+450ms\s+ease-out;/);
      assert.match(SCANNER_WORKSPACE_CSS, /transition:\s*border-color\s+450ms\s+ease-out/);
      assert.match(SCANNER_WORKSPACE_CSS, /\.ws-video\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;[^}]*object-fit:\s*contain;[^}]*z-index:\s*0;/);
      assert.match(SCANNER_WORKSPACE_CSS, /\.ws-reticle-layer\s*\{[^}]*z-index:\s*1;/);
      assert.doesNotMatch(SCANNER_WORKSPACE_CSS, /object-fit:\s*cover/);
      assert.doesNotMatch(SCANNER_WORKSPACE_CSS, /svh/);
      assert.match(SCANNER_WORKSPACE_CSS, /:host\s*\{[^}]*flex:\s*1\s+0\s+100%;/);
      assert.match(SCANNER_WORKSPACE_CSS, /\.ws-scanner-card\s*\{[^}]*flex-shrink:\s*0;/);
      assert.match(SCANNER_WORKSPACE_CSS, /\.ws-stage\s*\{[^}]*flex-shrink:\s*0;/);
      assert.match(SCANNER_WORKSPACE_CSS, /\.ws-btn-clear\s*\{[^}]*background:\s*#dc2626;[^}]*color:\s*#ffffff;/);
      const clearBtnEl = ws.shadowRoot.querySelector('.ws-btn-clear');
      assert.equal(clearBtnEl.classList.contains('ws-btn-ghost'), false);
      assert.ok(clearBtnEl.querySelector('svg'), 'Clear button should contain Lucide X SVG icon');
      assert.equal(clearBtnEl.textContent, 'Clear');
      assert.equal(ws.host.style.width, '100%');
      assert.equal(ws.host.style.flex, '1 0 100%');
      assert.equal(cameraStarts, 1);

      const scannerCard = ws.shadowRoot.querySelector('.ws-scanner-card');
      const stageEl = ws.shadowRoot.querySelector('.ws-stage');
      const videoEl = ws.shadowRoot.querySelector('.ws-video');
      const reticleLayer = ws.shadowRoot.querySelector('.ws-reticle-layer');
      const reticleBox = ws.shadowRoot.querySelector('.ws-reticle-box');
      assert.ok(reticleLayer && reticleBox, 'reticle layer & box should render inside viewfinder');
      assert.equal(stageEl.style.aspectRatio, '3 / 4');
      assert.equal(stageEl.style.getPropertyValue('--ws-aspect'), (3 / 4).toFixed(6));

      const defaultRoi = getLiveTargetRoi(3, 4);
      assert.equal(reticleBox.style.width, `${defaultRoi.w * 100}%`);
      assert.equal(reticleBox.style.height, `${defaultRoi.h * 100}%`);

      // Portrait iPhone camera metadata locks stage aspect-ratio once per session and updates barcode reticle ROI cleanly
      videoEl.videoWidth = 1080;
      videoEl.videoHeight = 1920;
      videoEl.dispatchEvent({ type: 'loadedmetadata' });
      assert.equal(stageEl.style.aspectRatio, '1080 / 1920');
      assert.equal(stageEl.style.getPropertyValue('--ws-aspect'), '0.562500');
      assert.equal(stageEl.getAttribute('data-orientation'), 'portrait');
      const portraitRoi = getLiveTargetRoi(1080, 1920);
      assert.ok(portraitRoi.y >= 0.12 && portraitRoi.y + portraitRoi.h <= 0.4001);
      assert.ok(portraitRoi.y + portraitRoi.h / 2 < 0.5);
      assert.equal(reticleBox.style.left, `${portraitRoi.x * 100}%`);
      assert.equal(reticleBox.style.top, `${portraitRoi.y * 100}%`);
      assert.equal(reticleBox.style.width, `${portraitRoi.w * 100}%`);
      assert.equal(reticleBox.style.height, `${portraitRoi.h * 100}%`);

      // Mid-session loadedmetadata/resize events (e.g. lens switch, pinch-zoom, or Safari resize) must NOT resize stage
      videoEl.videoWidth = 1920;
      videoEl.videoHeight = 1080;
      videoEl.dispatchEvent({ type: 'loadedmetadata' });
      assert.equal(stageEl.style.aspectRatio, '1080 / 1920');
      assert.equal(stageEl.getAttribute('data-orientation'), 'portrait');

      videoEl.videoWidth = 320;
      videoEl.videoHeight = 240;
      videoEl.dispatchEvent({ type: 'resize' });
      assert.equal(stageEl.style.aspectRatio, '1080 / 1920', 'mid-session resize must not alter locked stage aspectRatio');

      const stopBtns = ws.shadowRoot.querySelectorAll('.ws-btn-stop');
      const stopBtn = stopBtns[0];
      const resumeBtn = ws.shadowRoot.querySelector('.ws-header .ws-btn-primary');
      assert.equal(stopBtns.length, 1, 'should render only a single Stop Camera button');
      assert.equal(ws.shadowRoot.querySelector('.ws-controls'), null, 'Photo/Video/Done controls bar should be removed');
      assert.equal(ws.shadowRoot.querySelectorAll('input[type="file"]').length, 0, 'no file inputs should be rendered');
      assert.equal(ws.shadowRoot.querySelector('.ws-btn-close'), null, 'workspace header must not render .ws-btn-close');
      assert.equal(
        ws.shadowRoot.querySelectorAll('.ws-header-actions button').some((b) => b.textContent.includes('Close')),
        false,
        'workspace header must not render a Close button',
      );
      assert.equal(scannerCard.hidden, false);
      assert.equal(stopBtn.hidden, false);
      assert.equal(resumeBtn.hidden, true);

      // Target reticle stays visible and stays locked to 9:16 portrait ROI while camera is active
      assert.equal(reticleLayer.hidden, false);
      assert.equal(reticleBox.style.left, `${portraitRoi.x * 100}%`);
      assert.equal(reticleBox.style.top, `${portraitRoi.y * 100}%`);
      assert.equal(reticleBox.style.width, `${portraitRoi.w * 100}%`);
      assert.equal(reticleBox.style.height, `${portraitRoi.h * 100}%`);
      assert.deepEqual(
        ws.shadowRoot.querySelectorAll('.ws-reticle-corner').map((c) => c.dataset.pos),
        ['tl', 'tr', 'bl', 'br'],
      );
      assert.equal(ws.shadowRoot.querySelector('.ws-reticle-label').textContent, 'Center barcode here');

      // Feed detections: PSA (enrichable), duplicate PSA, BGS (lookup fails gracefully), TAG (non-CL)
      const stage = ws.shadowRoot.querySelector('.ws-stage');
      ws.addDetections(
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

      assert.equal(stage.querySelectorAll('svg.ws-svg, rect, .ws-box-hit, .ws-box-unread, .ws-box-tag').length, 0);
      assert.equal(stage.classList.contains('ws-hit'), true, 'viewfinder stage should turn green on scan');
      assert.equal(stage.getAttribute('data-hit'), '1');
      assert.equal(reticleBox.getAttribute('data-hit'), '1');

      // Wait for async enrichment lookups to resolve
      await new Promise((r) => setTimeout(r, 15));

      assert.equal(ws.getState().items.length, 3);
      assert.match(ws.shadowRoot.querySelector('.ws-total').textContent, /\$1,850/);
      assert.match(ws.shadowRoot.querySelector('.ws-skipped').textContent, /1 non-CL \(TAG\)/);

      // Duplicate-only frame while barcode remains in view keeps green active
      ws.addDetections([{ grader: 'PSA', cert: '123456789', slabBox: { x: 10, y: 10, w: 100, h: 160 } }], [], 800, 600);
      assert.equal(stage.classList.contains('ws-hit'), true, 'duplicate frame while barcode is in view should stay green');
      assert.equal(stage.getAttribute('data-hit'), '1');
      assert.equal(reticleBox.getAttribute('data-hit'), '1');

      // Zero-detection frame when barcode leaves view clears active state so CSS fades out over 450ms
      ws.addDetections([], [], 800, 600);
      assert.equal(stage.classList.contains('ws-hit'), false, 'zero-detection frame should clear green hit class');
      assert.equal(stage.hasAttribute('data-hit'), false);
      assert.equal(reticleBox.hasAttribute('data-hit'), false);

      const psaRow = ws.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === 'PSA:123456789');
      assert.ok(psaRow, 'PSA row should be rendered');
      assert.ok(psaRow.querySelector('.ws-thumb-frame .ws-thumb'), 'vertical 1:1.70 slab frame should wrap thumbnail');
      assert.equal(psaRow.querySelector('.ws-card-set').textContent, '1999 Pokemon Base Set');
      assert.equal(psaRow.querySelector('.ws-row-title').textContent, 'Charizard-Holo #4');
      assert.equal(psaRow.querySelector('.ws-grade-pill').textContent, 'PSA 9');
      assert.equal(psaRow.querySelector('.ws-grade-pill').dataset.gradeTier, '9');
      assert.equal(psaRow.querySelector('.ws-cl-label').textContent, 'CL Value:');
      assert.equal(psaRow.querySelector('.ws-val-main').textContent, formatCurrency(1850));
      assert.equal(psaRow.querySelectorAll('.ws-grade-chip').length, 3);
      assert.equal(psaRow.querySelector('.ws-fields .ws-val-main'), null, 'CL Value must not be duplicated in .ws-fields');
      assert.deepEqual(
        psaRow.querySelectorAll('.ws-fields .ws-stat-label').map((l) => l.textContent),
        ['Last Sold Date', 'Last Sold Price', 'Pop'],
      );
      assert.deepEqual(
        psaRow.querySelectorAll('.ws-fields .ws-stat-value span').map((s) => s.textContent),
        ['Dec 18, 2026', '$1,790', '642'],
      );
      assert.equal(psaRow.querySelector('.ws-pop-link').href, 'https://app.cardladder.com/profiles/prof_charizard');

      assert.equal(formatShortDate('2026-12-18'), 'Dec 18, 2026');
      assert.equal(formatShortDate('2026-01-05T15:30:00.000Z'), 'Jan 5, 2026');
      assert.equal(formatShortDate(null), '—');
      assert.equal(gradeColorTier('g10', '10'), '10');
      assert.equal(gradeColorTier('g9.5', '9.5'), '9');
      assert.equal(gradeColorTier('g8', '8'), '8');
      assert.equal(gradeColorTier('A', 'Auth'), 'other');

      // Tap row to expand inline Pop Report table
      assert.equal(psaRow.querySelector('.ws-row-body').hidden, true);
      psaRow.querySelector('.ws-row-head').click();
      assert.equal(psaRow.dataset.expanded, 'true');
      assert.equal(psaRow.querySelector('.ws-row-body').hidden, false);
      assert.equal(psaRow.querySelectorAll('.ws-pop-table tbody tr').length, 3);

      // Re-activate green hit state, then Stop Camera -> clears green immediately, stops tracks, hides viewfinder
      ws.addDetections([{ grader: 'PSA', cert: '123456789' }], [], 800, 600);
      assert.equal(stage.classList.contains('ws-hit'), true);
      stopBtn.click();
      assert.equal(stage.classList.contains('ws-hit'), false, 'Stop Camera should clear green hit state immediately');
      assert.equal(stage.hasAttribute('data-hit'), false);
      assert.equal(reticleBox.hasAttribute('data-hit'), false);
      assert.equal(trackStopped, 1);
      assert.equal(ws.getState().cameraActive, false);
      assert.equal(scannerCard.hidden, true);
      assert.equal(stopBtn.hidden, true);
      assert.equal(resumeBtn.hidden, false);
      assert.equal(reticleLayer.hidden, true);

      // Resume Scanning -> re-expands viewfinder, shows Stop Camera & reticle, hides Resume Scanning, unlocks aspect lock for new stream
      videoEl.videoWidth = 0;
      videoEl.videoHeight = 0;
      resumeBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(cameraStarts, 2);
      assert.equal(ws.getState().cameraActive, true);
      assert.equal(scannerCard.hidden, false);
      assert.equal(stopBtn.hidden, false);
      assert.equal(resumeBtn.hidden, true);
      assert.equal(reticleLayer.hidden, false);

      // Fresh stream locks once to 16:9 landscape and updates reticle ROI; subsequent mid-session resize is ignored
      videoEl.videoWidth = 1920;
      videoEl.videoHeight = 1080;
      videoEl.dispatchEvent({ type: 'loadedmetadata' });
      assert.equal(stageEl.style.aspectRatio, '1920 / 1080');
      assert.equal(stageEl.getAttribute('data-orientation'), 'landscape');
      const landscapeRoi = getLiveTargetRoi(1920, 1080);
      assert.equal(reticleBox.style.left, `${landscapeRoi.x * 100}%`);
      assert.equal(reticleBox.style.top, `${landscapeRoi.y * 100}%`);
      assert.equal(reticleBox.style.width, `${landscapeRoi.w * 100}%`);
      assert.equal(reticleBox.style.height, `${landscapeRoi.h * 100}%`);

      videoEl.videoWidth = 640;
      videoEl.videoHeight = 480;
      videoEl.dispatchEvent({ type: 'resize' });
      assert.equal(stageEl.style.aspectRatio, '1920 / 1080');

      // Remove BGS row via × button (without expanding/affecting other rows)
      const bgsRow = ws.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === 'BGS:0015432109');
      bgsRow.querySelector('.ws-row-rm').click();
      assert.equal(ws.getState().items.length, 2);

      // Fill optional Investment & Notes, test primary Save to Collection (floppy icon) & secondary Export CSV (download icon)
      const inputs = ws.shadowRoot.querySelectorAll('.ws-input');
      inputs[0].value = '1750';
      inputs[1].value = 'Card show';

      const saveBtn = ws.shadowRoot.querySelector('.ws-btn-save');
      assert.ok(saveBtn && saveBtn.classList.contains('ws-btn-primary'), 'Save to Collection should be primary button');
      assert.equal(saveBtn.textContent.trim(), 'Save to Collection', 'Save to Collection must not include scanned item count');
      assert.match(SCANNER_WORKSPACE_CSS, /\.ws-action-row\s*\{[^}]*flex-wrap:\s*nowrap;/);
      const saveSvg = saveBtn.querySelector('svg');
      assert.ok(saveSvg && saveSvg.querySelector('path[d*="M15.2 3"]'), 'Save to Collection must include Lucide floppy save icon');
      saveBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.ok(savedPayload);
      assert.match(savedPayload.csv, /,123456789,PSA,1750,Card show/);
      assert.equal(savedPayload.imported.length, 1);

      const exportBtn = ws.shadowRoot.querySelector('.ws-btn-export');
      assert.ok(exportBtn);
      assert.equal(exportBtn.classList.contains('ws-btn-primary'), false, 'Export CSV should be secondary button');
      assert.ok(exportBtn.querySelector('svg polyline[points="7 10 12 15 17 10"]'), 'Export CSV must include Lucide download icon');
      exportBtn.click();
      assert.ok(exportedPayload);
      assert.match(exportedPayload.csv, /,123456789,PSA,1750,Card show/);
      assert.equal(exportedPayload.imported.length, 1);
      assert.equal(exportedPayload.skipped.length, 1);
      assert.equal(exportedPayload.skipped[0].grader, 'TAG');

      ws.close();
      assert.equal(ws.getState().closed, true);
      assert.equal(trackStopped, 2);
      assert.equal(bridge.terminated, 1);
    } finally {
      if (!ws.getState().closed) ws.close();
    }
  });

  it('clamps extreme transient camera aspect ratios to [0.45, 2.2] and unlocks only on camera restart', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard', innerWidth: 390, innerHeight: 844 });
    const { content } = buildCardLadderShell(env.document);
    const bridge = makeFakeBridge();
    const ws = createScannerWorkspace({
      mountContainer: content,
      bridge,
      getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }),
      lookupSlab: async () => ({ ok: false }),
    });

    try {
      await Promise.resolve();
      await Promise.resolve();

      const stageEl = ws.shadowRoot.querySelector('.ws-stage');
      const videoEl = ws.shadowRoot.querySelector('.ws-video');
      const stopBtn = ws.shadowRoot.querySelector('.ws-btn-stop');
      const resumeBtn = ws.shadowRoot.querySelector('.ws-header .ws-btn-primary');

      videoEl.videoWidth = 100;
      videoEl.videoHeight = 1000;
      videoEl.dispatchEvent({ type: 'loadedmetadata' });
      assert.equal(stageEl.style.getPropertyValue('--ws-aspect'), '0.450000');
      assert.equal(stageEl.getAttribute('data-orientation'), 'portrait');

      // Subsequent wide frame is ignored while locked
      videoEl.videoWidth = 3000;
      videoEl.videoHeight = 1000;
      videoEl.dispatchEvent({ type: 'resize' });
      assert.equal(stageEl.style.getPropertyValue('--ws-aspect'), '0.450000');

      // Restart camera to unlock and clamp upper bound 2.2
      stopBtn.click();
      videoEl.videoWidth = 0;
      videoEl.videoHeight = 0;
      resumeBtn.click();
      await Promise.resolve();
      await Promise.resolve();

      videoEl.videoWidth = 3000;
      videoEl.videoHeight = 1000;
      videoEl.dispatchEvent({ type: 'loadedmetadata' });
      assert.equal(stageEl.style.getPropertyValue('--ws-aspect'), '2.200000');
      assert.equal(stageEl.getAttribute('data-orientation'), 'landscape');
    } finally {
      if (!ws.getState().closed) ws.close();
    }
  });

  it('corrects a transient startup orientation mismatch once within 1500ms of startCamera and ignores subsequent mid-session resizes', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard', innerWidth: 390, innerHeight: 844 });
    const { content } = buildCardLadderShell(env.document);
    const bridge = makeFakeBridge();
    const origNow = Date.now;
    let fakeNow = 10000;
    Date.now = () => fakeNow;

    let ws;
    try {
      ws = createScannerWorkspace({
        mountContainer: content,
        bridge,
        getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }),
        lookupSlab: async () => ({ ok: false }),
      });

      await Promise.resolve();
      await Promise.resolve();

      const stageEl = ws.shadowRoot.querySelector('.ws-stage');
      const videoEl = ws.shadowRoot.querySelector('.ws-video');
      const reticleBox = ws.shadowRoot.querySelector('.ws-reticle-box');

      // Initial transient unrotated landscape frame arrives on portrait viewport at t+50ms
      fakeNow = 10050;
      videoEl.videoWidth = 1920;
      videoEl.videoHeight = 1080;
      videoEl.dispatchEvent({ type: 'loadedmetadata' });
      assert.equal(stageEl.style.aspectRatio, '1920 / 1080');
      assert.equal(stageEl.getAttribute('data-orientation'), 'landscape');

      // Safari delivers rotated portrait frame on resize within 1500ms -> corrects once to portrait and locks
      fakeNow = 10200;
      videoEl.videoWidth = 2160;
      videoEl.videoHeight = 3840;
      videoEl.dispatchEvent({ type: 'resize' });
      assert.equal(stageEl.style.aspectRatio, '2160 / 3840');
      assert.equal(stageEl.getAttribute('data-orientation'), 'portrait');
      const portraitRoi = getLiveTargetRoi(2160, 3840);
      assert.equal(reticleBox.style.width, `${portraitRoi.w * 100}%`);
      assert.equal(reticleBox.style.height, `${portraitRoi.h * 100}%`);

      // Further resizes (even still within 1500ms) must be permanently ignored for this session
      fakeNow = 10400;
      videoEl.videoWidth = 1280;
      videoEl.videoHeight = 720;
      videoEl.dispatchEvent({ type: 'resize' });
      assert.equal(stageEl.style.aspectRatio, '2160 / 3840');

      // After restarting camera, a mismatch arriving >1500ms after startup stays locked
      const stopBtn = ws.shadowRoot.querySelector('.ws-btn-stop');
      const resumeBtn = ws.shadowRoot.querySelector('.ws-header .ws-btn-primary');
      stopBtn.click();
      videoEl.videoWidth = 0;
      videoEl.videoHeight = 0;
      fakeNow = 20000;
      resumeBtn.click();
      await Promise.resolve();
      await Promise.resolve();

      videoEl.videoWidth = 1920;
      videoEl.videoHeight = 1080;
      videoEl.dispatchEvent({ type: 'loadedmetadata' });
      assert.equal(stageEl.style.aspectRatio, '1920 / 1080');

      fakeNow = 22000; // >1500ms elapsed
      videoEl.videoWidth = 1080;
      videoEl.videoHeight = 1920;
      videoEl.dispatchEvent({ type: 'resize' });
      assert.equal(stageEl.style.aspectRatio, '1920 / 1080', 'expired >1500ms startup window must not unlock stage');
    } finally {
      if (ws && !ws.getState().closed) ws.close();
      Date.now = origNow;
    }
  });

  it('shows camera-unavailable fallback cleanly without rendering Photo/Video Sweep controls', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { content } = buildCardLadderShell(env.document);
    const bridge = makeFakeBridge();

    const ws = createScannerWorkspace({
      mountContainer: content,
      bridge,
      getUserMedia: null,
      lookupSlab: async (grader, cert) => ({ ok: false, reason: 'offline', grader, cert }),
    });

    try {
      assert.equal(ws.shadowRoot.querySelector('.ws-stage').getAttribute('data-fallback'), '1');
      assert.equal(ws.shadowRoot.querySelector('.ws-reticle-layer').hidden, true);
      assert.equal(ws.shadowRoot.querySelector('.ws-video').hidden, true);
      assert.equal(ws.shadowRoot.querySelector('.ws-fallback').hidden, false);
      assert.equal(ws.shadowRoot.querySelectorAll('input[type="file"]').length, 0);
      assert.equal(ws.shadowRoot.querySelectorAll('.ws-btn-stop').length, 1);

      // Stopping camera collapses the fallback card cleanly and shows Resume Scanning
      ws.shadowRoot.querySelector('.ws-btn-stop').click();
      assert.equal(ws.shadowRoot.querySelector('.ws-scanner-card').hidden, true);
      assert.equal(ws.shadowRoot.querySelector('.ws-btn-stop').hidden, true);
      assert.equal(ws.shadowRoot.querySelector('.ws-header .ws-btn-primary').hidden, false);
    } finally {
      ws.close();
    }
  });

  it('syncs reticleBox.style and bridge.scan targetRoi to getLiveTargetRoi on portrait loadedmetadata', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { content } = buildCardLadderShell(env.document);

    const origCreateElement = env.document.createElement.bind(env.document);
    env.document.createElement = (tag, ...rest) => {
      const node = origCreateElement(tag, ...rest);
      if (String(tag).toLowerCase() === 'canvas') {
        const origGetCtx = node.getContext.bind(node);
        node.getContext = (type, ...args) => {
          const ctx = origGetCtx(type, ...args);
          const origGetImg = ctx.getImageData.bind(ctx);
          ctx.getImageData = (x, y, w, h) => {
            const img = origGetImg(x, y, w, h);
            for (let row = 0; row < h; row++) {
              for (let col = 0; col < w; col++) {
                const v = (Math.floor(col / 2) % 2 === 0) ? 0 : 255;
                const idx = (row * w + col) * 4;
                img.data[idx] = v;
                img.data[idx + 1] = v;
                img.data[idx + 2] = v;
                img.data[idx + 3] = 255;
              }
            }
            return img;
          };
          return ctx;
        };
      }
      return node;
    };

    let scannedTargetRoi = null;
    const bridge = makeFakeBridge(async (_src, opts) => {
      scannedTargetRoi = opts.targetRoi;
      return { detections: [], candidateLabels: [] };
    });

    const ws = createScannerWorkspace({
      mountContainer: content,
      bridge,
      getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }),
      lookupSlab: async (grader, cert) => ({ ok: false, reason: 'offline', grader, cert }),
    });

    try {
      await Promise.resolve();
      await Promise.resolve();

      const videoEl = ws.shadowRoot.querySelector('.ws-video');
      const reticleBox = ws.shadowRoot.querySelector('.ws-reticle-box');
      videoEl.videoWidth = 1080;
      videoEl.videoHeight = 1920;
      videoEl.dispatchEvent({ type: 'loadedmetadata' });

      const expected = getLiveTargetRoi(1080, 1920);
      assert.equal(reticleBox.style.left, `${expected.x * 100}%`);
      assert.equal(reticleBox.style.top, `${expected.y * 100}%`);
      assert.equal(reticleBox.style.width, `${expected.w * 100}%`);
      assert.equal(reticleBox.style.height, `${expected.h * 100}%`);

      await new Promise((r) => setTimeout(r, 330));
      assert.deepEqual(scannedTargetRoi, expected);
    } finally {
      ws.close();
    }
  });

  it('reveals Torch button only when supported, toggles constraints, reverts on error, and resets on stopCamera', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { content } = buildCardLadderShell(env.document);

    // 1. Unsupported track (torch: false) keeps Torch hidden
    const wsUnsupported = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: async () => {
        const track = { getCapabilities: () => ({ torch: false }), applyConstraints: async () => {}, stop: () => {} };
        return { getTracks: () => [track], getVideoTracks: () => [track] };
      },
    });
    try {
      await Promise.resolve();
      await Promise.resolve();
      const torchBtn = wsUnsupported.shadowRoot.querySelector('.ws-btn-torch');
      assert.ok(torchBtn, 'torch button should exist in header');
      assert.equal(torchBtn.hidden, true);
      assert.equal(wsUnsupported.getState().torchSupported, false);
    } finally {
      wsUnsupported.close();
    }

    // 2. Supported track reveals Torch, toggles cleanly, guards concurrent clicks, reverts on error, and turns off before stop()
    const events = [];
    let rejectNext = false;
    let resolvePending = null;
    const track = {
      getCapabilities: () => ({ torch: true }),
      applyConstraints: (constraints) => {
        events.push({ type: 'apply', constraints });
        if (rejectNext) {
          rejectNext = false;
          return Promise.reject(new Error('Hardware busy'));
        }
        if (resolvePending === 'defer') {
          return new Promise((r) => { resolvePending = r; });
        }
        return Promise.resolve();
      },
      stop: () => { events.push({ type: 'stop' }); },
    };

    const ws = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: async () => ({ getTracks: () => [track], getVideoTracks: () => [track] }),
    });

    try {
      await Promise.resolve();
      await Promise.resolve();

      const torchBtn = ws.shadowRoot.querySelector('.ws-btn-torch');
      assert.equal(torchBtn.hidden, false);
      assert.equal(torchBtn.getAttribute('aria-pressed'), 'false');
      assert.equal(torchBtn.hasAttribute('data-active'), false);
      assert.equal(ws.getState().torchSupported, true);
      assert.equal(ws.getState().torchOn, false);

      // Toggle ON (with concurrent click guard while applyConstraints is pending)
      resolvePending = 'defer';
      torchBtn.click();
      assert.equal(torchBtn.disabled, true);
      torchBtn.click(); // ignored while in-flight
      assert.equal(events.length, 1);
      assert.deepEqual(events[0], { type: 'apply', constraints: { advanced: [{ torch: true }] } });
      resolvePending();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(torchBtn.disabled, false);
      assert.equal(torchBtn.getAttribute('aria-pressed'), 'true');
      assert.equal(torchBtn.getAttribute('data-active'), '1');
      assert.equal(ws.getState().torchOn, true);

      // Toggle OFF
      torchBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.deepEqual(events[1], { type: 'apply', constraints: { advanced: [{ torch: false }] } });
      assert.equal(torchBtn.getAttribute('aria-pressed'), 'false');
      assert.equal(torchBtn.hasAttribute('data-active'), false);
      assert.equal(ws.getState().torchOn, false);

      // Rejection reverts state gracefully
      rejectNext = true;
      torchBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(torchBtn.getAttribute('aria-pressed'), 'false');
      assert.equal(torchBtn.hasAttribute('data-active'), false);
      assert.equal(ws.getState().torchOn, false);

      // Turn ON, then Stop Camera -> applies torch:false BEFORE stop() and hides button
      torchBtn.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(ws.getState().torchOn, true);

      const evStart = events.length;
      ws.stopCamera();
      assert.equal(torchBtn.hidden, true);
      assert.equal(torchBtn.getAttribute('aria-pressed'), 'false');
      assert.equal(torchBtn.hasAttribute('data-active'), false);
      assert.equal(ws.getState().torchOn, false);
      assert.equal(ws.getState().torchSupported, false);
      assert.deepEqual(events.slice(evStart), [
        { type: 'apply', constraints: { advanced: [{ torch: false }] } },
        { type: 'stop' },
      ]);
    } finally {
      ws.close();
    }
  });

  it('supports native pinch-to-zoom with coalesced constraints, MFSR reset, preset pill cycling, and listener cleanup', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { content } = buildCardLadderShell(env.document);
    assert.match(SCANNER_WORKSPACE_CSS, /\.ws-stage\s*\{[^}]*touch-action:\s*pan-y;/);

    // 1. Zoom pill stays hidden when track has no zoom capability
    const wsNoZoom = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: async () => {
        const track = { getCapabilities: () => ({ torch: false }), applyConstraints: async () => {}, stop: () => {} };
        return { getTracks: () => [track], getVideoTracks: () => [track] };
      },
    });
    try {
      await Promise.resolve();
      await Promise.resolve();
      const pill = wsNoZoom.shadowRoot.querySelector('.ws-zoom-pill');
      assert.ok(pill);
      assert.equal(pill.hidden, true);
      assert.equal(wsNoZoom.getState().zoomSupported, false);
    } finally {
      wsNoZoom.close();
    }

    // 2. Supported zoom capability enables pinch-to-zoom, coalesced applyConstraints, MFSR reset, and pill preset cycling
    const appliedZooms = [];
    let inFlight = 0;
    let maxInFlight = 0;
    let resolveDeferred = null;
    const track = {
      getCapabilities: () => ({ zoom: { min: 0.5, max: 10, step: 0.1 } }),
      getSettings: () => ({ zoom: 1 }),
      applyConstraints: async (constraints) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const z = constraints?.advanced?.[0]?.zoom;
        appliedZooms.push(z);
        if (resolveDeferred === 'defer') {
          await new Promise((r) => { resolveDeferred = r; });
        }
        inFlight--;
      },
      stop: () => {},
    };
    const bridge = makeFakeBridge();
    const ws = createScannerWorkspace({
      mountContainer: content,
      bridge,
      getUserMedia: async () => ({ getTracks: () => [track], getVideoTracks: () => [track] }),
    });

    try {
      await Promise.resolve();
      await Promise.resolve();

      const stage = ws.shadowRoot.querySelector('.ws-stage');
      const pill = ws.shadowRoot.querySelector('.ws-zoom-pill');
      assert.equal(pill.hidden, false);
      assert.equal(pill.textContent, '1×');
      assert.equal(ws.getState().zoomSupported, true);
      assert.equal(ws.getState().zoom, 1);

      const resetsBefore = bridge.mfsrResets;
      const makeTouchEv = (type, p1, p2) => {
        let prevented = 0;
        return {
          type,
          touches: p2 ? [p1, p2] : (p1 ? [p1] : []),
          preventDefault() {
            prevented++;
            this.defaultPrevented = true;
          },
          get preventedCount() { return prevented; },
        };
      };

      // Safari gesture events prevented
      const gStart = makeTouchEv('gesturestart');
      stage.dispatchEvent(gStart);
      assert.equal(gStart.preventedCount, 1);

      // 2-finger pinch start (dist = 100)
      const tStart = makeTouchEv('touchstart', { clientX: 0, clientY: 0 }, { clientX: 100, clientY: 0 });
      stage.dispatchEvent(tStart);
      assert.equal(tStart.preventedCount, 1);
      assert.equal(pill.getAttribute('data-pinching'), '1');

      // Deadband (< 10px delta) prevents Safari page-zoom without triggering applyConstraints or changing zoom
      const tJitter = makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 107, clientY: 0 });
      stage.dispatchEvent(tJitter);
      assert.equal(tJitter.preventedCount, 1);
      assert.deepEqual(appliedZooms, [], 'sub-10px pinch jitter must not call applyConstraints');
      assert.equal(ws.getState().zoom, 1);

      // Crossing >= 10px deadband re-anchors cleanly from 1.0x with zero sudden jump
      const tCross = makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 110, clientY: 0 });
      stage.dispatchEvent(tCross);
      assert.equal(tCross.preventedCount, 1);
      assert.deepEqual(appliedZooms, [], 'crossing deadband re-anchors without jumping');
      assert.equal(ws.getState().zoom, 1);

      // Coalesced rapid touchmoves while first applyConstraints is pending:
      // Move 1 -> 1.4x (154/110); Move 2 -> 1.8x (198/110); Move 3 -> 2.3x (253/110, coalesced to latest!)
      resolveDeferred = 'defer';
      const tMove1 = makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 154, clientY: 0 });
      const tMove2 = makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 198, clientY: 0 });
      const tMove3 = makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 253, clientY: 0 });
      stage.dispatchEvent(tMove1);
      stage.dispatchEvent(tMove2);
      stage.dispatchEvent(tMove3);
      assert.equal(tMove1.preventedCount, 1);
      assert.deepEqual(appliedZooms, [1.4], 'should not overlap applyConstraints while first is in flight');
      assert.equal(pill.textContent, '2.3×');

      // Resolve deferred first call -> queue drains latest pendingZoom (2.3)
      const wake = resolveDeferred;
      resolveDeferred = null;
      wake();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(maxInFlight, 1);
      assert.deepEqual(appliedZooms, [1.4, 2.3]);
      assert.equal(ws.getState().zoom, 2.3);
      assert.ok(bridge.mfsrResets >= resetsBefore + 2, 'zoom changes should reset MFSR');

      // Clamping upper & lower bounds
      stage.dispatchEvent(makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 3000, clientY: 0 }));
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(ws.getState().zoom, 10);
      assert.equal(pill.textContent, '10×');

      stage.dispatchEvent(makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 10, clientY: 0 }));
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(ws.getState().zoom, 0.5);
      assert.equal(pill.textContent, '0.5×');

      // Pinch end clears data-pinching; 1-finger transition does not jump
      stage.dispatchEvent(makeTouchEv('touchend', { clientX: 0, clientY: 0 }));
      assert.equal(pill.hasAttribute('data-pinching'), false);
      assert.equal(ws.getState().zoom, 0.5);

      // Zoom to custom 1.6x (cross 10px deadband at 110, then 0.5 * 352 / 110 = 1.6), then tap pill -> snaps back to 1×
      stage.dispatchEvent(makeTouchEv('touchstart', { clientX: 0, clientY: 0 }, { clientX: 100, clientY: 0 }));
      stage.dispatchEvent(makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 110, clientY: 0 }));
      stage.dispatchEvent(makeTouchEv('touchmove', { clientX: 0, clientY: 0 }, { clientX: 352, clientY: 0 }));
      stage.dispatchEvent(makeTouchEv('touchend'));
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(ws.getState().zoom, 1.6);

      pill.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(ws.getState().zoom, 1);
      assert.equal(pill.textContent, '1×');

      pill.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(ws.getState().zoom, 2);
      assert.equal(pill.textContent, '2×');

      pill.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(ws.getState().zoom, 3);
      assert.equal(pill.textContent, '3×');

      pill.click();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(ws.getState().zoom, 1);
      assert.equal(pill.textContent, '1×');

      // stopCamera hides pill; close removes stage touch/gesture listeners
      ws.stopCamera();
      assert.equal(pill.hidden, true);
      assert.equal(ws.getState().zoomSupported, false);

      ws.close();
      for (const evt of ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'gesturestart', 'gesturechange']) {
        assert.equal((stage._listeners.get(evt) || []).length, 0, `${evt} listener should be removed on close()`);
      }
    } finally {
      ws.close();
    }
  });

  it('configures PSA Grade Values via gear settings panel, persists choices, always keeps scanned grade, and preserves CGC keyGrades', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { content } = buildCardLadderShell(env.document);

    let persisted = null;
    const allPsaGrades = [
      { grade: 'g10', label: '10', rank: 10, clValue: 11500, lastSold: 11200, pop: 121 },
      { grade: 'g9', label: '9', rank: 9, clValue: 1850, lastSold: 1790, pop: 642 },
      { grade: 'g8', label: '8', rank: 8, clValue: 610, lastSold: 590, pop: 1240 },
      { grade: 'g7', label: '7', rank: 7, clValue: 340, lastSold: 325, pop: 880 },
      { grade: 'g6', label: '6', rank: 6, clValue: null, lastSold: 210, pop: 510 },
      { grade: 'g5', label: '5', rank: 5, clValue: 145, lastSold: 140, pop: 320 },
    ];
    let lookupCalls = 0;
    const lookupSlab = async (grader, cert) => {
      lookupCalls++;
      if (grader === 'PSA' && cert === '55555555') {
        return {
          ok: true,
          grader: 'PSA',
          clGrader: 'psa',
          cert,
          label: '1999 Pokemon Base Set Blastoise #2',
          cardSet: '1999 Pokemon Base Set',
          cardName: 'Blastoise #2',
          grade: 'g5',
          gradeLabel: '5',
          clValue: 145,
          lastSold: 140,
          lastSoldDate: '2026-12-10',
          pop: 320,
          keyGrades: allPsaGrades.slice(0, 3),
          allGrades: allPsaGrades,
        };
      }
      if (grader === 'CGC' && cert === '4012345678') {
        return {
          ok: true,
          grader: 'CGC',
          clGrader: 'cgc',
          cert,
          label: '1999 Pokemon Base Set Venusaur #15',
          cardSet: '1999 Pokemon Base Set',
          cardName: 'Venusaur #15',
          grade: 'g9.5',
          gradeLabel: '9.5',
          clValue: 920,
          lastSold: 900,
          lastSoldDate: '2026-12-11',
          pop: 95,
          keyGrades: [
            { grade: 'g10', label: '10', rank: 10, clValue: 2800 },
            { grade: 'g9.5', label: '9.5', rank: 9.5, clValue: 920 },
            { grade: 'g9', label: '9', rank: 9, clValue: 550 },
          ],
          allGrades: [
            { grade: 'g10', label: '10', rank: 10, clValue: 2800 },
            { grade: 'g9.5', label: '9.5', rank: 9.5, clValue: 920 },
            { grade: 'g9', label: '9', rank: 9, clValue: 550 },
          ],
        };
      }
      return { ok: false, reason: 'not_found', grader, cert };
    };

    const ws1 = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      loadSettings: () => persisted,
      saveSettings: (next) => { persisted = next; },
    });

    try {
      const settingsBtn = ws1.shadowRoot.querySelector('.ws-btn-settings');
      const settingsPanel = ws1.shadowRoot.querySelector('.ws-settings-panel');
      assert.ok(settingsBtn && settingsPanel);
      assert.equal(settingsPanel.hidden, true);
      assert.equal(settingsBtn.getAttribute('aria-expanded'), 'false');
      assert.equal(settingsPanel.querySelectorAll('input[type="checkbox"]').length, 0, 'settings panel must not render a checkbox');
      assert.deepEqual(ws1.getState().settings, { psaGrades: [10, 9, 8], showBackFirst: false, centeringEnabled: true });

      // Open panel -> shows 10..1 pills with 10, 9, 8 active + Show back first off + PSA centering on
      settingsBtn.click();
      assert.equal(settingsPanel.hidden, false);
      assert.equal(settingsBtn.getAttribute('aria-expanded'), 'true');
      const gradeBtns = settingsPanel.querySelectorAll('.ws-settings-grade-btn');
      assert.deepEqual(gradeBtns.map((b) => b.textContent), ['10', '9', '8', '7', '6', '5', '4', '3', '2', '1']);
      assert.deepEqual(
        gradeBtns.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent),
        ['10', '9', '8'],
      );
      const backFirstSwitch = settingsPanel.querySelector('.ws-settings-switch[data-setting="showBackFirst"]');
      assert.ok(backFirstSwitch, 'Show back first switch should be rendered in settings panel');
      assert.equal(backFirstSwitch.getAttribute('role'), 'switch');
      assert.equal(backFirstSwitch.getAttribute('aria-checked'), 'false');

      const centeringSwitch = settingsPanel.querySelector('.ws-settings-switch[data-setting="centeringEnabled"]');
      assert.ok(centeringSwitch, 'PSA centering switch should be rendered in settings panel');
      assert.equal(centeringSwitch.getAttribute('role'), 'switch');
      assert.equal(centeringSwitch.getAttribute('aria-checked'), 'true');
      assert.equal(centeringSwitch.getAttribute('data-active'), 'true');

      // Scan PSA 5 and CGC 9.5
      ws1.addDetections([
        { grader: 'PSA', cert: '55555555' },
        { grader: 'CGC', cert: '4012345678' },
      ]);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(lookupCalls, 2);

      const getChipLabels = (rowKey) => {
        const row = ws1.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === rowKey);
        return row.querySelectorAll('.ws-chip-grade').map((el) => el.textContent);
      };
      const getChipActive = (rowKey) => {
        const row = ws1.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === rowKey);
        return row.querySelectorAll('.ws-grade-chip').map((el) => el.dataset.active);
      };

      // Default [10, 9, 8] + automatically included scanned grade 5
      assert.deepEqual(getChipLabels('PSA:55555555'), ['10:', '9:', '8:', '5:']);
      assert.deepEqual(getChipActive('PSA:55555555'), ['false', 'false', 'false', 'true']);
      assert.deepEqual(getChipLabels('CGC:4012345678'), ['10:', '9.5:', '9:']);

      // Enable 7 and 6, disable 8 -> live re-render with zero extra lookups, persisted cleanly
      const btnFor = (g) => gradeBtns.find((b) => b.dataset.grade === String(g));
      btnFor(7).click();
      btnFor(6).click();
      btnFor(8).click();
      assert.equal(lookupCalls, 2, 'changing grade settings must not re-fetch lookups');
      assert.deepEqual(persisted, { psaGrades: [10, 9, 7, 6], showBackFirst: false, centeringEnabled: true });
      assert.deepEqual(getChipLabels('PSA:55555555'), ['10:', '9:', '7:', '6:', '5:']);

      const psaRow = ws1.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === 'PSA:55555555');
      const chip6 = psaRow.querySelectorAll('.ws-grade-chip').find((c) => c.querySelector('.ws-chip-grade').textContent === '6:');
      assert.equal(chip6.querySelector('.ws-chip-price').textContent, '—');
      assert.deepEqual(getChipLabels('CGC:4012345678'), ['10:', '9.5:', '9:'], 'non-PSA rows stay unaffected');

      // Even if all grade pills are toggled off, the scanned card's own grade chip (5:) still renders automatically
      for (const g of [10, 9, 7, 6]) btnFor(g).click();
      assert.deepEqual(persisted, { psaGrades: [], showBackFirst: false, centeringEnabled: true });
      assert.deepEqual(getChipLabels('PSA:55555555'), ['5:']);
      assert.deepEqual(getChipActive('PSA:55555555'), ['true']);

      // Restore [10, 7], toggle Show back first ON, and toggle PSA centering OFF for reload persistence test
      btnFor(10).click();
      btnFor(7).click();
      backFirstSwitch.click();
      centeringSwitch.click();
      assert.equal(backFirstSwitch.getAttribute('aria-checked'), 'true');
      assert.equal(backFirstSwitch.getAttribute('data-active'), 'true');
      assert.equal(centeringSwitch.getAttribute('aria-checked'), 'false');
      assert.equal(centeringSwitch.hasAttribute('data-active'), false);
      assert.deepEqual(persisted, { psaGrades: [10, 7], showBackFirst: true, centeringEnabled: false });
    } finally {
      ws1.close();
    }

    // Mount fresh workspace -> restores saved [10, 7], showBackFirst: true, and centeringEnabled: false automatically
    const ws2 = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      loadSettings: () => persisted,
      saveSettings: (next) => { persisted = next; },
    });
    try {
      assert.deepEqual(ws2.getState().settings, { psaGrades: [10, 7], showBackFirst: true, centeringEnabled: false });
      const ws2BackSwitch = ws2.shadowRoot.querySelector('.ws-settings-switch[data-setting="showBackFirst"]');
      const ws2CtrSwitch = ws2.shadowRoot.querySelector('.ws-settings-switch[data-setting="centeringEnabled"]');
      assert.equal(ws2BackSwitch.getAttribute('aria-checked'), 'true');
      assert.equal(ws2CtrSwitch.getAttribute('aria-checked'), 'false');
      ws2.addDetections([{ grader: 'PSA', cert: '55555555' }]);
      await new Promise((r) => setTimeout(r, 20));
      const psaRow2 = ws2.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === 'PSA:55555555');
      assert.deepEqual(
        psaRow2.querySelectorAll('.ws-chip-grade').map((el) => el.textContent),
        ['10:', '7:', '5:'],
      );
    } finally {
      ws2.close();
    }

    // Legacy persisted settings missing showBackFirst & centeringEnabled normalize safely (false / true)
    const ws3 = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      loadSettings: () => ({ psaGrades: [10, 9] }),
      saveSettings: (next) => { persisted = next; },
    });
    try {
      assert.deepEqual(ws3.getState().settings, { psaGrades: [10, 9], showBackFirst: false, centeringEnabled: true });
    } finally {
      ws3.close();
    }
  });

  it('caches scanned items across close/reload/save, retries pending lookups, updates on single remove, clears only on Clear, and recovers from corrupt storage', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { content } = buildCardLadderShell(env.document);

    const frontImg = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/111/front.jpg';
    const backImg = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/111/back.jpg';
    let lookupCalls = [];
    let centeringCalls = [];
    let exportedCount = 0;

    const lookupSlab = async (grader, cert) => {
      lookupCalls.push(`${grader}:${cert}`);
      if (cert === '11111111') {
        return {
          ok: true, grader: 'PSA', clGrader: 'psa', cert, cardSet: '1999 Base Set', cardName: 'Charizard #4',
          label: '1999 Base Set Charizard #4', grade: 'g9', gradeLabel: '9', clValue: 1850, lastSold: 1800,
          lastSoldDate: '2026-12-20', pop: 500, totalPopulation: 4000, gemRate: 0.03,
          imageUrl: frontImg, certFrontImageUrl: frontImg, certBackImageUrl: backImg, profileId: 'prof_1',
          keyGrades: [{ grade: 'g9', label: '9', rank: 9, clValue: 1850 }],
          allGrades: [{ grade: 'g9', label: '9', rank: 9, clValue: 1850, lastSold: 1800, pop: 500 }],
        };
      }
      if (cert === '22222222') {
        return {
          ok: true, grader: 'PSA', clGrader: 'psa', cert, cardSet: '1999 Base Set', cardName: 'Blastoise #2',
          label: '1999 Base Set Blastoise #2', grade: 'g10', gradeLabel: '10', clValue: 3200,
          imageUrl: 'https://img.cardladder.com/blastoise.jpg', certFrontImageUrl: null, certBackImageUrl: null,
          keyGrades: [{ grade: 'g10', label: '10', rank: 10, clValue: 3200 }], allGrades: [],
        };
      }
      return { ok: false, reason: 'not_found', grader, cert };
    };

    const analyzeCentering = async (url, sideKey) => {
      centeringCalls.push(`${sideKey}:${url}`);
      return {
        ok: true,
        sideKey,
        blobUrl: 'blob:ephemeral-must-not-persist',
        buf: new ArrayBuffer(8),
        domRef: { nodeType: 1 },
        width: 960,
        height: 1600,
        slab: { x0: 40, x1: 920, y0: 40, y1: 1560, w: 880, h: 1520 },
        initialLines: { L: { out: { a: 140, b: 0 }, in: { a: 180, b: 0 } }, R: { out: { a: 820, b: 0 }, in: { a: 780, b: 0 } }, T: { out: { a: 450, b: 0 }, in: { a: 490, b: 0 } }, B: { out: { a: 1440, b: 0 }, in: { a: 1400, b: 0 } } },
        lines: { L: { out: { a: 140, b: 0 }, in: { a: 180, b: 0 } }, R: { out: { a: 820, b: 0 }, in: { a: 780, b: 0 } }, T: { out: { a: 450, b: 0 }, in: { a: 490, b: 0 } }, B: { out: { a: 1440, b: 0 }, in: { a: 1400, b: 0 } } },
        metrics: { lr: [50.0, 50.0], tb: [50.0, 50.0], worst: 50.0, gradeLabel: 'PSA 10', gradeCls: 'is-g10' },
        adjusted: false,
        note: null,
      };
    };

    // 1. Scan 2 items, resolve lookups & centering, Export CSV, then close() -> cache stays intact
    const ws1 = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      analyzeCentering,
      onExportCsv: () => { exportedCount++; },
    });
    try {
      ws1.addDetections([
        { grader: 'PSA', cert: '11111111' },
        { grader: 'PSA', cert: '22222222' },
      ]);
      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual(lookupCalls, ['PSA:11111111', 'PSA:22222222']);
      assert.deepEqual(centeringCalls, [`front:${frontImg}`]);

      assert.equal(ws1.shadowRoot.querySelector('.ws-btn-save').disabled, false);
      ws1.shadowRoot.querySelector('.ws-btn-export').click();
      assert.equal(exportedCount, 1);

      const rawSaved = env.window.localStorage.getItem(SCANNER_ITEMS_KEY);
      assert.ok(rawSaved, 'localStorage should contain cached scans');
      assert.equal(rawSaved.includes('blob:'), false, 'must never persist blob: URLs');
      assert.equal(rawSaved.includes('domRef'), false, 'must never persist unknown non-JSON fields');
      const parsed = JSON.parse(rawSaved);
      assert.deepEqual(parsed.map((x) => x.key), ['PSA:22222222', 'PSA:11111111']);
      assert.equal(parsed[1].centering.front.metrics.gradeLabel, 'PSA 10');
    } finally {
      ws1.close();
    }
    assert.ok(env.window.localStorage.getItem(SCANNER_ITEMS_KEY), 'close() must NOT clear cached scans');

    // 2. Mount fresh workspace -> restores items in order, UI totals/buttons ready, zero duplicate re-scan, zero redundant lookups
    lookupCalls = [];
    centeringCalls = [];
    const ws2 = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      analyzeCentering,
    });
    try {
      await new Promise((r) => setTimeout(r, 25));
      assert.deepEqual(lookupCalls, [], 'already-loaded cached items must not re-fetch');
      assert.deepEqual(centeringCalls, [], 'already-centered cached items must not re-analyze');
      assert.deepEqual(ws2.getState().items.map((x) => x.key), ['PSA:22222222', 'PSA:11111111']);
      assert.match(ws2.shadowRoot.querySelector('.ws-total').textContent, /\$5,050/);
      assert.equal(ws2.shadowRoot.querySelector('.ws-btn-save').disabled, false);
      assert.equal(ws2.shadowRoot.querySelector('.ws-btn-save').classList.contains('ws-btn-primary'), true);
      assert.equal(ws2.shadowRoot.querySelector('.ws-btn-export').disabled, false);
      assert.equal(ws2.shadowRoot.querySelector('.ws-btn-export').classList.contains('ws-btn-primary'), false);
      assert.equal(
        ws2.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === 'PSA:11111111').querySelector('.ws-centering-pill').textContent,
        'Centering: PSA 10 · 50/50 · 50/50',
      );
      // Duplicate scan detection is ignored
      const addedDup = ws2.addDetections([{ grader: 'PSA', cert: '11111111' }]);
      assert.equal(addedDup, 0);

      // Single-item remove updates localStorage cleanly
      const row2 = ws2.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === 'PSA:22222222');
      row2.querySelector('.ws-row-rm').click();
      assert.deepEqual(
        JSON.parse(env.window.localStorage.getItem(SCANNER_ITEMS_KEY)).map((x) => x.key),
        ['PSA:11111111'],
      );

      // Clear empties the list AND removes persisted storage so next workspace mounts empty
      ws2.shadowRoot.querySelector('.ws-btn-clear').click();
      assert.equal(ws2.getState().items.length, 0);
      assert.equal(env.window.localStorage.getItem(SCANNER_ITEMS_KEY), null);
    } finally {
      ws2.close();
    }

    const wsAfterClear = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      analyzeCentering,
    });
    try {
      assert.equal(wsAfterClear.getState().items.length, 0);
    } finally {
      wsAfterClear.close();
    }

    // 3. Restoring a pending item re-triggers its Card Ladder lookup & front centering automatically
    env.window.localStorage.setItem(SCANNER_ITEMS_KEY, JSON.stringify([
      { key: 'PSA:11111111', grader: 'PSA', cert: '11111111', importable: true, status: 'pending', details: null },
    ]));
    lookupCalls = [];
    centeringCalls = [];
    const wsPending = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      analyzeCentering,
    });
    try {
      await new Promise((r) => setTimeout(r, 35));
      assert.deepEqual(lookupCalls, ['PSA:11111111']);
      assert.deepEqual(centeringCalls, [`front:${frontImg}`]);
      assert.equal(wsPending.getState().items[0].status, 'loaded');
      assert.equal(wsPending.getState().items[0].centering.status, 'ready');
    } finally {
      wsPending.close();
    }

    // 4. Corrupted JSON in localStorage degrades gracefully to empty list without throwing
    env.window.localStorage.setItem(SCANNER_ITEMS_KEY, '{not-valid-json[');
    assert.deepEqual(loadCachedScannerItems(), []);
    const wsCorrupt = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      analyzeCentering,
    });
    try {
      assert.equal(wsCorrupt.getState().items.length, 0);
    } finally {
      wsCorrupt.close();
    }
  });
});

describe('cardladder/sidebar-scanner: nav injection, drawer dismiss, persistent scan cache & Option B Save to Collection', () => {
  let env;
  beforeEach(() => { env = null; });
  afterEach(() => {
    if (env) {
      env.window.dispatchEvent({ type: 'pagehide' });
      env.restore();
    }
  });

  class MockFile {
    constructor(parts, name, opts = {}) {
      this._text = parts.map((p) => String(p)).join('');
      this.name = name;
      this.type = opts.type || '';
      this.size = this._text.length;
    }
    async text() { return this._text; }
  }

  class MockDataTransfer {
    constructor() {
      const files = [];
      this.files = files;
      this.items = { add: (f) => { files.push(f); } };
    }
  }

  /**
   * Mirrors Card Ladder's real `/collection` DOM where BOTH `CollectionEditModal` ("Cert CSV")
   * and `CollectionUploadModal` (`<input type="file" accept=".csv">`, default regular mode
   * "Upload your CSV") are permanently mounted in the DOM with `v-show` (`style="display: none;"`).
   */
  function mountRealisticCollectionDom(doc, panelView, opts = {}) {
    const view = doc.createElement('div');
    view.className = 'collection-view';
    const addBtn = doc.createElement('button');
    addBtn.className = 'add-card icon-button';
    view.appendChild(addBtn);

    // 1. Permanently mounted closed CollectionEditModal (v-show display:none)
    const editBackdrop = doc.createElement('div');
    editBackdrop.className = 'modal-backdrop backdrop full';
    editBackdrop.style.display = 'none';
    const editModal = doc.createElement('div');
    editModal.className = 'modal full';
    editModal.setAttribute('role', 'dialog');
    editModal.style.display = 'none';
    const certCsvCard = doc.createElement('div');
    certCsvCard.className = 'cta-card card';
    const certH5 = doc.createElement('h5');
    certH5.textContent = 'Cert CSV';
    certCsvCard.appendChild(certH5);
    editModal.appendChild(certCsvCard);
    editBackdrop.appendChild(editModal);

    // 2. Permanently mounted closed CollectionUploadModal (v-show display:none, starts in regular CSV mode!)
    const uploadBackdrop = doc.createElement('div');
    uploadBackdrop.className = 'modal-backdrop backdrop full';
    uploadBackdrop.style.display = 'none';
    const uploadModal = doc.createElement('div');
    uploadModal.className = 'modal full';
    uploadModal.setAttribute('role', 'dialog');
    uploadModal.style.display = 'none';
    const uploadHeader = doc.createElement('header');
    uploadHeader.className = 'modal-header';
    const uploadTitle = doc.createElement('h4');
    uploadTitle.textContent = 'Upload Collection';
    uploadHeader.appendChild(uploadTitle);
    const uploadBody = doc.createElement('section');
    uploadBody.className = 'modal-body';
    const uploadDesc = doc.createElement('p');
    uploadDesc.className = 'description';
    uploadDesc.textContent = 'In order to get your collection uploaded accurately we need you to format your spreadsheet.';
    const fileUploadWrap = doc.createElement('div');
    fileUploadWrap.className = 'file-upload';
    const fileInput = doc.createElement('input');
    fileInput.setAttribute('type', 'file');
    fileInput.setAttribute('accept', '.csv');
    const placeholder = doc.createElement('div');
    placeholder.className = 'placeholder';
    placeholder.textContent = 'Upload your CSV';
    fileUploadWrap.append(fileInput, placeholder);
    uploadBody.append(uploadDesc, fileUploadWrap);
    uploadModal.append(uploadHeader, uploadBody);
    uploadBackdrop.appendChild(uploadModal);

    view.append(editBackdrop, uploadBackdrop);
    panelView.appendChild(view);

    const state = {
      addClicks: 0,
      certCsvClicks: 0,
      uploadBtnClicks: 0,
      isCertUpload: false,
      receivedFileName: null,
      receivedCsv: null,
      uploadBtn: null,
      editBackdrop,
      uploadBackdrop,
      fileInput,
      addBtn,
      certCsvCard,
    };

    addBtn.addEventListener('click', () => {
      state.addClicks++;
      if (!opts.blockEditModal) {
        editBackdrop.style.display = '';
        editModal.style.display = '';
      }
    });

    certCsvCard.addEventListener('click', () => {
      state.certCsvClicks++;
      editBackdrop.style.display = 'none';
      editModal.style.display = 'none';
      state.isCertUpload = true;
      uploadTitle.textContent = 'Upload Certs';
      uploadDesc.textContent = 'In order to get your PSA, BGS, SGC or CGC cards uploaded accurately we need you to format your spreadsheet.';
      placeholder.textContent = 'Upload your Graded Certs';
      uploadBackdrop.style.display = '';
      uploadModal.style.display = '';
    });

    fileInput.addEventListener('change', async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      state.receivedFileName = f.name;
      state.receivedCsv = await f.text();

      const oldOut = uploadBody.querySelector('.output');
      if (oldOut) oldOut.remove();

      const outDiv = doc.createElement('div');
      outDiv.className = 'output';
      const p = doc.createElement('p');
      if (!state.isCertUpload) {
        p.textContent = 'You are missing the following columns: Player, Year, Set, Category, Condition';
        outDiv.appendChild(p);
      } else if (opts.validationError) {
        p.textContent = opts.validationError;
        outDiv.appendChild(p);
      } else {
        const rows = state.receivedCsv.trim().split(/\r?\n/).length - 1;
        p.textContent = `We successfully read in ${rows} cards for you to upload`;
        const upBtn = doc.createElement('button');
        upBtn.className = 'btn primary';
        upBtn.textContent = ' Upload ';
        upBtn.addEventListener('click', () => { state.uploadBtnClicks++; });
        state.uploadBtn = upBtn;
        fileUploadWrap.style.display = 'none';
        outDiv.append(p, upBtn);
      }
      uploadBody.insertBefore(outDiv, fileUploadWrap);
    });

    return state;
  }

  it('injects Scan Slabs after Collection nav item, mirrors collapsed state, dismisses mobile drawer, and preserves list across nav switches', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/sales-history' });
    const { app, nav, dashLink, colLink, salesLink, mask, panelView } = buildCardLadderShell(env.document, {
      collapsed: true,
      drawerOpen: true,
      dark: true,
    });

    let maskClicked = 0;
    mask.addEventListener('click', () => {
      maskClicked++;
      nav.classList.remove('open');
    });

    const theme = readCardLadderTheme(env.document);
    assert.equal(theme.mode, 'dark');
    assert.equal(theme.bg, '#13151B');

    let navTracksStopped = 0;
    const ctl = mountSidebarScanner({
      workspaceOptions: {
        bridge: makeFakeBridge(),
        getUserMedia: async () => ({
          getTracks: () => [{ stop: () => { navTracksStopped++; } }],
          getVideoTracks: () => [],
        }),
        lookupSlab: async (grader, cert) => ({ ok: false, reason: 'offline', grader, cert }),
      },
    });

    const navBtn = env.document.getElementById(SIDEBAR_SCAN_BTN_ID);
    assert.ok(navBtn, 'Scan Slabs button must mount in #app > nav');
    assert.ok(env.document.getElementById(SIDEBAR_SCAN_STYLE_ID), 'sidebar CSS must be injected');
    assert.equal(navBtn.parentNode, nav);
    assert.equal(colLink.nextSibling, navBtn, 'Scan Slabs must sit directly after Collection link');
    assert.equal(navBtn.classList.contains('collapsed'), true, 'must mirror collapsed sidebar state');

    // Expanding sidebar removes collapsed class on next sync
    app.classList.remove('nav-collapsed');
    dashLink.classList.remove('collapsed');
    colLink.classList.remove('collapsed');
    salesLink.classList.remove('collapsed');
    ctl.sync();
    assert.equal(navBtn.classList.contains('collapsed'), false);

    // Click Scan Slabs -> dismisses mobile drawer, hides .panel-view, mounts workspace without header Close button
    navBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(maskClicked, 1, 'mobile drawer mask should be clicked to dismiss drawer');
    assert.equal(panelView.style.display, 'none');
    assert.equal(navBtn.classList.contains('psa-cf-cl-nav-active'), true);

    const ws = ctl.getWorkspace();
    assert.ok(ws);
    assert.equal(ws.shadowRoot.querySelector('.ws-btn-close'), null);
    ws.addDetections([{ grader: 'PSA', cert: '123456789' }], [], 640, 480);
    assert.equal(ctl.getPreservedItems().length, 1);

    // Clicking another sidebar nav link closes workspace, stops camera, restores .panel-view, and keeps cached scans intact
    salesLink.click();
    assert.equal(ctl.getWorkspace(), null);
    assert.equal(navTracksStopped, 1, 'navigating away via sidebar must stop active camera');
    assert.equal(panelView.style.display, '');
    assert.equal(navBtn.classList.contains('psa-cf-cl-nav-active'), false);
    assert.equal(ctl.getPreservedItems().length, 1);
    assert.ok(env.window.localStorage.getItem(SCANNER_ITEMS_KEY), 'navigating away via sidebar must preserve cached scans');

    // Re-opening Scan Slabs restores the preserved card list cleanly
    navBtn.click();
    assert.deepEqual(
      ctl.getWorkspace().getState().items.map((i) => i.key),
      ['PSA:123456789'],
    );

    // bfcache-persisted pagehide must NOT tear down the sidebar scanner
    env.window.dispatchEvent({ type: 'pagehide', persisted: true });
    assert.ok(env.document.getElementById(SIDEBAR_SCAN_BTN_ID));

    ctl.teardown();
    assert.equal(env.document.getElementById(SIDEBAR_SCAN_BTN_ID), null);
    assert.equal(panelView.style.display, '');
  });

  it('ignores hidden v-show modals, stages Cert CSV for review without clicking Upload, and keeps localStorage scans cached until Clear', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { colLink, panelView } = buildCardLadderShell(env.document);

    let clState = null;
    colLink.addEventListener('click', () => {
      env.location.setUrl('https://app.cardladder.com/collection');
      clState = mountRealisticCollectionDom(env.document, panelView);
    });

    const ctl = mountSidebarScanner({
      File: MockFile,
      DataTransfer: MockDataTransfer,
      Event: class MockEvent { constructor(type, init) { this.type = type; Object.assign(this, init); } },
      timeoutMs: 500,
      pollMs: 5,
      workspaceOptions: {
        bridge: makeFakeBridge(),
        getUserMedia: null,
        lookupSlab: async (grader, cert) => ({ ok: false, reason: 'offline', grader, cert }),
      },
    });

    env.document.getElementById(SIDEBAR_SCAN_BTN_ID).click();
    const ws = ctl.getWorkspace();
    const saveBtn = ws.shadowRoot.querySelector('.ws-btn-save');
    const exportBtn = ws.shadowRoot.querySelector('.ws-btn-export');
    const clearBtn = ws.shadowRoot.querySelector('.ws-btn-clear');
    assert.ok(saveBtn && saveBtn.classList.contains('ws-btn-primary'), 'Save to Collection should be primary action');
    assert.ok(saveBtn.querySelector('svg path[d*="M15.2 3"]'), 'Save to Collection should have floppy icon');
    assert.ok(exportBtn && !exportBtn.classList.contains('ws-btn-primary'), 'Export CSV should be secondary action');
    assert.ok(exportBtn.querySelector('svg polyline[points="7 10 12 15 17 10"]'), 'Export CSV should have download icon');
    assert.ok(clearBtn && clearBtn.querySelector('svg'), 'Clear should keep red button with X icon');

    ws.addDetections([
      { grader: 'PSA', cert: '123456789' },
      { grader: 'BGS', cert: '0015432109' },
    ], [], 640, 480);

    saveBtn.click();
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(env.location.pathname, '/collection');
    assert.equal(ctl.getWorkspace(), null, 'workspace closes to reveal staged Card Ladder modal');
    assert.equal(panelView.style.display, '', '.panel-view restored for /collection');
    assert.ok(clState, 'Collection DOM mounted');
    // Must click through real v-show hidden modals (NOT skip straight to hidden input!)
    assert.equal(clState.addClicks, 1, 'must click visible Add Card button despite hidden v-show modals');
    assert.equal(clState.certCsvClicks, 1, 'must click visible Cert CSV option to enable Cert mode');
    assert.equal(clState.isCertUpload, true, 'upload modal must be in Cert CSV mode');
    assert.equal(isElementVisible(clState.uploadBackdrop), true, 'upload modal must stay open for user review');
    assert.equal(clState.receivedFileName, 'scanned-slabs.csv');
    assert.match(clState.receivedCsv, /123456789,PSA/);
    assert.match(clState.receivedCsv, /0015432109,Beckett/);
    assert.equal(clState.uploadBtnClicks, 0, 'Option B review-first must NEVER auto-click Upload');
    assert.ok(clState.uploadBtn && isElementVisible(clState.uploadBtn), 'Upload button must be visible and ready for user confirmation');

    // CRITICAL: Save to Collection must NEVER clear preservedItems or localStorage cache!
    assert.equal(ctl.getPreservedItems().length, 2, 'Save to Collection must preserve scanned items');
    assert.equal(env.document.querySelector(`#${SIDEBAR_SCAN_BTN_ID} .psa-cf-cl-nav-count`).textContent, '2');
    assert.deepEqual(
      JSON.parse(env.window.localStorage.getItem(SCANNER_ITEMS_KEY)).map((x) => x.key),
      ['BGS:0015432109', 'PSA:123456789'],
      'localStorage cached scans must remain intact after Save to Collection',
    );
    ctl.teardown();

    // Fresh sidebar mount (simulating reload) still has cached scans until user explicitly presses Clear
    const ctl2 = mountSidebarScanner({
      workspaceOptions: {
        bridge: makeFakeBridge(),
        getUserMedia: null,
        lookupSlab: async (grader, cert) => ({ ok: false, reason: 'offline', grader, cert }),
      },
    });
    assert.equal(ctl2.getPreservedItems().length, 2);
    env.document.getElementById(SIDEBAR_SCAN_BTN_ID).click();
    ctl2.getWorkspace().shadowRoot.querySelector('.ws-btn-clear').click();
    assert.equal(ctl2.getPreservedItems().length, 0);
    assert.equal(env.window.localStorage.getItem(SCANNER_ITEMS_KEY), null);
    ctl2.teardown();
  });

  it('rejects regular non-Cert CSV upload modal and returns { ok: false, error } cleanly on Card Ladder validation error or missing Cert CSV option', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/collection' });
    const { panelView } = buildCardLadderShell(env.document);

    // 1. Pre-mounted hidden v-show modals must NOT match visibility finders
    const clState = mountRealisticCollectionDom(env.document, panelView, {
      validationError: 'You are missing the following columns: Cert #, Grader',
    });
    assert.equal(findCertCsvOption(env.document), null, 'hidden v-show Cert CSV card must be ignored');
    assert.equal(findCertCsvFileInput(env.document), null, 'hidden v-show file input must be ignored');

    // Even if upload modal is opened in REGULAR Collection CSV mode ("Upload your CSV"), findCertCsvFileInput must reject it!
    clState.uploadBackdrop.style.display = '';
    clState.uploadBackdrop.querySelector('.modal').style.display = '';
    assert.equal(findCertCsvFileInput(env.document), null, 'regular Upload Collection modal must never be mistaken for Cert CSV mode');
    clState.uploadBackdrop.style.display = 'none';
    clState.uploadBackdrop.querySelector('.modal').style.display = 'none';

    // 2. Card Ladder validation error in .output returns { ok: false, error } cleanly
    const valRes = await automateCardLadderCertCsvUpload('Date Purchased,Cert #,Grader,Investment,Notes\r\n,123456789,PSA,,', {
      document: env.document,
      File: MockFile,
      DataTransfer: MockDataTransfer,
      Event: class MockEvent { constructor(type, init) { this.type = type; Object.assign(this, init); } },
      timeoutMs: 120,
      pollMs: 10,
    });
    assert.equal(valRes.ok, false);
    assert.match(valRes.error, /missing the following columns/i);

    // 3. Missing visible Cert CSV modal times out with { ok: false, error } cleanly
    panelView.replaceChildren();
    mountRealisticCollectionDom(env.document, panelView, { blockEditModal: true });
    const missRes = await automateCardLadderCertCsvUpload('Date Purchased,Cert #,Grader,Investment,Notes\r\n,123456789,PSA,,', {
      document: env.document,
      File: MockFile,
      DataTransfer: MockDataTransfer,
      timeoutMs: 80,
      pollMs: 10,
    });
    assert.equal(missRes.ok, false);
    assert.match(missRes.error, /Cert CSV/i);
  });
});

describe('cardladder/centering: per-cert PSA scans, concurrency-1 queue, row score badge & full-res lightbox', () => {
  let env;
  beforeEach(() => clearProfileCache());
  afterEach(() => {
    if (env) {
      env.restore();
      env = null;
    }
  });

  it('isPsaCertScanUrl accepts only genuine PSA CloudFront cert scan URLs and rejects stock Card Ladder images', () => {
    assert.equal(isPsaCertScanUrl('https://d1htnxwo4o0jhw.cloudfront.net/cert/225321547/B2qwfJ54-EChxhNY9TNlJQ.jpg'), true);
    assert.equal(isPsaCertScanUrl('https://d1htnxwo4o0jhw.cloudfront.net/cert/225321547/small/B2qwfJ54.jpg'), true);
    assert.equal(isPsaCertScanUrl('https://cdn.cardladder.com/cards/zard.jpg'), false);
    assert.equal(isPsaCertScanUrl('https://storage.googleapis.com/cardladder/cards/123.jpg'), false);
    assert.equal(isPsaCertScanUrl('javascript:alert(1)'), false);
    assert.equal(isPsaCertScanUrl(''), false);
    assert.equal(isPsaCertScanUrl(null), false);
    assert.equal(formatCompactRatio([51.2, 48.8]), '51/49');
    assert.equal(formatCompactRatio([50.4, 49.6]), '50/50');
  });

  it('lookupCardLadderSlab fetches httpbuildcollectioncard for PSA, surfaces cert front/back scans, and degrades cleanly on error', async () => {
    const frontScan = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/225321547/B2qwfJ54-EChxhNY9TNlJQ.jpg';
    const backScan = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/225321547/BACK-hash123.jpg';
    const calledFns = [];

    const mockFetch = async (url, init) => {
      const fnName = String(url).split('/').pop();
      const body = JSON.parse(init.body);
      calledFns.push({ fnName, data: body.data });

      if (fnName === 'httpcertlookup') {
        if (body.data.grader === 'cgc') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              result: {
                profileId: 'prof_cgc',
                grader: 'cgc',
                grade: 'g9.5',
                label: '1999 Pokemon Venusaur',
              },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              profileId: 'prof_charizard',
              grader: 'psa',
              grade: 'g9',
              label: '1999 Pokemon Base Set Charizard #4',
            },
          }),
        };
      }
      if (fnName === 'httpprofile') {
        return { ok: true, status: 200, json: async () => ({ result: makeSampleProfileResponse(body.data.profileId) }) };
      }
      if (fnName === 'httpcardestimate') {
        return { ok: true, status: 200, json: async () => ({ result: { estimatedValue: 1850, lastSalePrice: 1790, lastSaleDate: '2026-12-18' } }) };
      }
      if (fnName === 'httpbuildcollectioncard') {
        if (body.data.cert === '99999999') {
          return { ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              imageUrl: frontScan,
              imageBackUrl: backScan,
            },
          }),
        };
      }
      throw new Error(`unexpected ${url}`);
    };

    // 1. PSA slab gets per-cert front/back scan URLs and prefers certFrontImageUrl over stock profile image
    const psa = await lookupCardLadderSlab('PSA', '123456789', {
      fetch: mockFetch,
      tokens: { authToken: 'a', appCheckToken: 'b' },
    });
    assert.equal(psa.ok, true);
    assert.equal(psa.certFrontImageUrl, frontScan);
    assert.equal(psa.certBackImageUrl, backScan);
    assert.equal(psa.imageUrl, frontScan, 'should prefer genuine PSA cert scan URL for thumbnail');
    assert.ok(calledFns.some((c) => c.fnName === 'httpbuildcollectioncard' && c.data.cert === '123456789'));

    // 2. PSA slab degrades gracefully when httpbuildcollectioncard fails -> still returns stock profile image
    const psaFallback = await lookupCardLadderSlab('PSA', '99999999', {
      fetch: mockFetch,
      tokens: { authToken: 'a', appCheckToken: 'b' },
    });
    assert.equal(psaFallback.ok, true);
    assert.equal(psaFallback.certFrontImageUrl, null);
    assert.equal(psaFallback.certBackImageUrl, null);
    assert.equal(psaFallback.imageUrl, 'https://img.cardladder.com/psa9-charizard.jpg');

    // 3. Non-PSA slab (CGC) does NOT call httpbuildcollectioncard
    calledFns.length = 0;
    const cgc = await lookupCardLadderSlab('CGC', '4012345678', {
      fetch: mockFetch,
      tokens: { authToken: 'a', appCheckToken: 'b' },
    });
    assert.equal(cgc.ok, true);
    assert.equal(calledFns.some((c) => c.fnName === 'httpbuildcollectioncard'), false);
  });

  it('runs concurrency-1 background front centering for PSA cert scans, skips non-PSA/stock-only, opens lightbox without toggling expand, and syncs live edits', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { content } = buildCardLadderShell(env.document);

    const frontA = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/111/frontA.jpg';
    const backA = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/111/backA.jpg';
    const frontB = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/222/frontB.jpg';

    const lookupSlab = async (grader, cert) => {
      if (grader === 'PSA' && cert === '11111111') {
        return {
          ok: true, grader: 'PSA', clGrader: 'psa', cert, label: 'Card A', cardName: 'Card A', grade: 'g10', gradeLabel: '10',
          clValue: 500, imageUrl: frontA, certFrontImageUrl: frontA, certBackImageUrl: backA, keyGrades: [], allGrades: [],
        };
      }
      if (grader === 'PSA' && cert === '22222222') {
        return {
          ok: true, grader: 'PSA', clGrader: 'psa', cert, label: 'Card B', cardName: 'Card B', grade: 'g9', gradeLabel: '9',
          clValue: 250, imageUrl: frontB, certFrontImageUrl: frontB, certBackImageUrl: null, keyGrades: [], allGrades: [],
        };
      }
      if (grader === 'PSA' && cert === '33333333') {
        return {
          ok: true, grader: 'PSA', clGrader: 'psa', cert, label: 'Stock Only PSA', cardName: 'Stock Only PSA', grade: 'g8', gradeLabel: '8',
          clValue: 100, imageUrl: 'https://cdn.cardladder.com/cards/stock.jpg', certFrontImageUrl: 'https://cdn.cardladder.com/cards/stock.jpg', certBackImageUrl: null, keyGrades: [], allGrades: [],
        };
      }
      return {
        ok: true, grader: 'CGC', clGrader: 'cgc', cert, label: 'CGC Card', cardName: 'CGC Card', grade: 'g9.5', gradeLabel: '9.5',
        clValue: 300, imageUrl: frontA, certFrontImageUrl: frontA, certBackImageUrl: null, keyGrades: [], allGrades: [],
      };
    };

    let inFlight = 0;
    let maxInFlight = 0;
    const analyzedUrls = [];
    const makeSummary = (sideKey, lr, tb, gradeLabel, gradeCls) => ({
      ok: true,
      sideKey,
      width: 960,
      height: 1600,
      naturalWidth: 1440,
      naturalHeight: 2400,
      slab: { x0: 40, x1: 920, y0: 40, y1: 1560, w: 880, h: 1520 },
      initialLines: {
        L: { out: { a: 140, b: 0 }, in: { a: 180, b: 0 } },
        R: { out: { a: 820, b: 0 }, in: { a: 782, b: 0 } },
        T: { out: { a: 450, b: 0 }, in: { a: 492, b: 0 } },
        B: { out: { a: 1440, b: 0 }, in: { a: 1401, b: 0 } },
      },
      lines: {
        L: { out: { a: 140, b: 0 }, in: { a: 180, b: 0 } },
        R: { out: { a: 820, b: 0 }, in: { a: 782, b: 0 } },
        T: { out: { a: 450, b: 0 }, in: { a: 492, b: 0 } },
        B: { out: { a: 1440, b: 0 }, in: { a: 1401, b: 0 } },
      },
      metrics: { lr, tb, worst: Math.max(...lr, ...tb), gradeLabel, gradeCls },
      adjusted: false,
    });

    const analyzeCentering = async (url, sideKey) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      analyzedUrls.push(`${sideKey}:${url}`);
      await new Promise((r) => setTimeout(r, 15));
      inFlight--;
      return url === frontA
        ? makeSummary('front', [51.2, 48.8], [52.1, 47.9], 'PSA 10', 'is-g10')
        : makeSummary('front', [57.8, 42.2], [53.0, 47.0], 'PSA 9', 'is-g9');
    };

    const openedLightboxes = [];
    const openLightboxSpy = (opts) => {
      const rec = { opts, closed: false };
      openedLightboxes.push(rec);
      return { close: () => { rec.closed = true; } };
    };

    const ws = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      lookupSlab,
      analyzeCentering,
      openCenteringLightbox: openLightboxSpy,
    });

    try {
      ws.addDetections([
        { grader: 'PSA', cert: '11111111' },
        { grader: 'PSA', cert: '22222222' },
        { grader: 'PSA', cert: '33333333' },
        { grader: 'CGC', cert: '4012345678' },
      ]);
      await new Promise((r) => setTimeout(r, 110));

      assert.equal(maxInFlight, 1, 'centering queue must enforce concurrency = 1');
      assert.deepEqual(analyzedUrls, [`front:${frontA}`, `front:${frontB}`], 'should only analyze PSA slabs with genuine CloudFront cert scans');

      const findRow = (key) => ws.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === key);
      const rowA = findRow('PSA:11111111');
      const rowB = findRow('PSA:22222222');
      const rowStock = findRow('PSA:33333333');
      const rowCgc = findRow('CGC:4012345678');

      const pillA = rowA.querySelector('.ws-centering-pill');
      assert.ok(pillA, 'PSA card A should display centering score pill');
      assert.equal(pillA.textContent, 'Centering: PSA 10 · 51/49 · 52/48');
      assert.equal(pillA.dataset.gradeCls, 'is-g10');

      const pillB = rowB.querySelector('.ws-centering-pill');
      assert.ok(pillB);
      assert.equal(pillB.textContent, 'Centering: PSA 9 · 58/42 · 53/47');
      assert.equal(pillB.dataset.gradeCls, 'is-g9');

      assert.equal(rowStock.querySelector('.ws-centering-pill'), null, 'stock-only PSA card must not show centering pill');
      assert.equal(rowStock.querySelector('.ws-thumb-btn'), null, 'stock-only PSA card must not have clickable centering thumbnail');
      assert.equal(rowCgc.querySelector('.ws-centering-pill'), null, 'non-PSA card must not show centering pill');

      // Clicking centering pill opens lightbox on front by default WITHOUT toggling row expand drawer
      pillA.click();
      assert.equal(openedLightboxes.length, 1);
      assert.equal(openedLightboxes[0].opts.frontUrl, frontA);
      assert.equal(openedLightboxes[0].opts.backUrl, backA);
      assert.equal(openedLightboxes[0].opts.initialSide, 'front');
      assert.equal(rowA.dataset.expanded, 'false', 'clicking centering pill must not expand Pop Report drawer');

      // Clicking thumbnail also opens lightbox on front by default WITHOUT toggling row expand drawer
      rowA.querySelector('.ws-thumb-btn').click();
      assert.equal(openedLightboxes.length, 2);
      assert.equal(openedLightboxes[0].closed, true, 'opening second lightbox closes previous');
      assert.equal(openedLightboxes[1].opts.initialSide, 'front');
      assert.equal(rowA.dataset.expanded, 'false', 'clicking thumbnail must not expand Pop Report drawer');

      // Live manual drag callback from lightbox updates row badge immediately
      openedLightboxes[1].opts.onMetricsChange({
        sideKey: 'front',
        data: openedLightboxes[1].opts.frontData,
        lines: openedLightboxes[1].opts.frontData.lines,
        metrics: { lr: [58.4, 41.6], tb: [52.1, 47.9], worst: 58.4, gradeLabel: 'PSA 9', gradeCls: 'is-g9' },
        adjusted: true,
      });
      const updatedPillA = findRow('PSA:11111111').querySelector('.ws-centering-pill');
      assert.equal(updatedPillA.textContent, 'Centering: PSA 9 · 58/42 · 52/48');
      assert.equal(updatedPillA.dataset.gradeCls, 'is-g9');

      // Enable Show back first -> list thumbnails remain front image, while tapping Card A opens on 'back' and Card B (no backUrl) falls back to 'front'
      ws.shadowRoot.querySelector('.ws-settings-switch').click();
      assert.equal(ws.getState().settings.showBackFirst, true);
      assert.equal(findRow('PSA:11111111').querySelector('.ws-thumb').src, frontA);

      findRow('PSA:11111111').querySelector('.ws-centering-pill').click();
      assert.equal(openedLightboxes.length, 3);
      assert.equal(openedLightboxes[2].opts.initialSide, 'back');

      findRow('PSA:11111111').querySelector('.ws-thumb-btn').click();
      assert.equal(openedLightboxes.length, 4);
      assert.equal(openedLightboxes[3].opts.initialSide, 'back');

      rowB.querySelector('.ws-thumb-btn').click();
      assert.equal(openedLightboxes.length, 5);
      assert.equal(openedLightboxes[4].opts.backUrl, null);
      assert.equal(openedLightboxes[4].opts.initialSide, 'front');
    } finally {
      ws.close();
    }
    assert.equal(openedLightboxes[4].closed, true, 'workspace close must close active centering lightbox');
  });

  it('disables background centering analysis and badges when PSA centering is toggled off while keeping full-res scans and lightbox active, and re-enables cleanly', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const { content } = buildCardLadderShell(env.document);

    const frontA = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/111/frontA.jpg';
    const backA = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/111/backA.jpg';
    const frontB = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/222/frontB.jpg';

    let persisted = { psaGrades: [10, 9, 8], showBackFirst: false, centeringEnabled: false };
    const analyzedUrls = [];
    const openedLightboxes = [];

    const ws = createScannerWorkspace({
      mountContainer: content,
      bridge: makeFakeBridge(),
      getUserMedia: null,
      loadSettings: () => persisted,
      saveSettings: (next) => { persisted = next; },
      lookupSlab: async (grader, cert) => {
        if (cert === '11111111') {
          return {
            ok: true, grader: 'PSA', clGrader: 'psa', cert, label: 'Card A', cardName: 'Card A', grade: 'g10', gradeLabel: '10',
            clValue: 500, imageUrl: frontA, certFrontImageUrl: frontA, certBackImageUrl: backA, keyGrades: [], allGrades: [],
          };
        }
        return {
          ok: true, grader: 'PSA', clGrader: 'psa', cert, label: 'Card B', cardName: 'Card B', grade: 'g9', gradeLabel: '9',
          clValue: 250, imageUrl: frontB, certFrontImageUrl: frontB, certBackImageUrl: null, keyGrades: [], allGrades: [],
        };
      },
      analyzeCentering: async (url, sideKey) => {
        analyzedUrls.push(`${sideKey}:${url}`);
        await new Promise((r) => setTimeout(r, 15));
        return {
          ok: true,
          sideKey,
          width: 960,
          height: 1600,
          slab: { x0: 40, x1: 920, y0: 40, y1: 1560, w: 880, h: 1520 },
          initialLines: { L: { out: { a: 140, b: 0 }, in: { a: 180, b: 0 } }, R: { out: { a: 820, b: 0 }, in: { a: 780, b: 0 } }, T: { out: { a: 450, b: 0 }, in: { a: 490, b: 0 } }, B: { out: { a: 1440, b: 0 }, in: { a: 1400, b: 0 } } },
          lines: { L: { out: { a: 140, b: 0 }, in: { a: 180, b: 0 } }, R: { out: { a: 820, b: 0 }, in: { a: 780, b: 0 } }, T: { out: { a: 450, b: 0 }, in: { a: 490, b: 0 } }, B: { out: { a: 1440, b: 0 }, in: { a: 1400, b: 0 } } },
          metrics: { lr: [50.0, 50.0], tb: [50.0, 50.0], worst: 50.0, gradeLabel: 'PSA 10', gradeCls: 'is-g10' },
          adjusted: false,
        };
      },
      openCenteringLightbox: (opts) => {
        const rec = { opts, closed: false };
        openedLightboxes.push(rec);
        return { close: () => { rec.closed = true; } };
      },
    });

    try {
      ws.addDetections([
        { grader: 'PSA', cert: '11111111' },
        { grader: 'PSA', cert: '22222222' },
      ]);
      await new Promise((r) => setTimeout(r, 60));

      assert.deepEqual(analyzedUrls, [], 'must NOT run background centering when centeringEnabled is false');
      const findRow = (k) => ws.shadowRoot.querySelectorAll('.ws-row').find((r) => r.dataset.key === k);
      const rowA = findRow('PSA:11111111');
      assert.equal(rowA.querySelector('.ws-thumb').src, frontA, 'must keep per-cert front thumbnail');
      assert.equal(rowA.querySelector('.ws-centering-pill'), null, 'must hide centering badge on rows');

      // Thumbnail click still opens full-res lightbox with centeringEnabled: false
      rowA.querySelector('.ws-thumb-btn').click();
      assert.equal(openedLightboxes.length, 1);
      assert.equal(openedLightboxes[0].opts.frontUrl, frontA);
      assert.equal(openedLightboxes[0].opts.backUrl, backA);
      assert.equal(openedLightboxes[0].opts.centeringEnabled, false);

      // Toggle PSA centering ON -> immediately enqueues & resolves centering for already-scanned cards
      const ctrSwitch = ws.shadowRoot.querySelector('.ws-settings-switch[data-setting="centeringEnabled"]');
      ctrSwitch.click();
      assert.equal(ws.getState().settings.centeringEnabled, true);
      assert.equal(persisted.centeringEnabled, true);

      // While first card is in flight, toggling OFF cancels the second queued card cleanly
      await Promise.resolve();
      assert.equal(analyzedUrls.length, 1);
      ctrSwitch.click();
      assert.equal(ws.getState().settings.centeringEnabled, false);
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(analyzedUrls.length, 1, 'cancelling mid-queue must skip remaining queued cards');
      assert.equal(findRow('PSA:11111111').querySelector('.ws-centering-pill'), null, 'pills stay hidden while disabled');

      // Toggle ON again and let all cards finish analyzing
      ctrSwitch.click();
      await new Promise((r) => setTimeout(r, 90));
      assert.equal(analyzedUrls.length, 3);
      assert.ok(findRow('PSA:11111111').querySelector('.ws-centering-pill'), 'row A centering pill appears once re-enabled');
      assert.ok(findRow('PSA:22222222').querySelector('.ws-centering-pill'), 'row B centering pill appears once re-enabled');
    } finally {
      ws.close();
    }
  });

  it('analyzePsaCenteringUrl guards against stock URLs and openCenteringLightbox handles Front/Back lazy analysis, Reset, Escape close, and blob URL cleanup', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });

    // Stock URL rejected cleanly
    const rejected = await analyzePsaCenteringUrl('https://cdn.cardladder.com/cards/zard.jpg', 'front');
    assert.deepEqual(rejected, { ok: false, reason: 'no_cert_scan' });

    // Track URL.createObjectURL / revokeObjectURL lifecycle
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createdBlobs = [];
    const revokedBlobs = [];
    let blobSeq = 0;
    URL.createObjectURL = () => {
      const u = `blob:mock-${++blobSeq}`;
      createdBlobs.push(u);
      return u;
    };
    URL.revokeObjectURL = (u) => { revokedBlobs.push(u); };

    try {
      const frontUrl = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/555/front.jpg';
      const backUrl = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/555/back.jpg';
      const slab = { x0: 40, x1: 920, y0: 40, y1: 1560, w: 880, h: 1520 };
      const mkLines = (inL) => ({
        L: { out: { a: 140, b: 0 }, in: { a: inL, b: 0 } },
        R: { out: { a: 820, b: 0 }, in: { a: 780, b: 0 } },
        T: { out: { a: 450, b: 0 }, in: { a: 490, b: 0 } },
        B: { out: { a: 1440, b: 0 }, in: { a: 1400, b: 0 } },
      });

      const analyzeCalls = [];
      const metricEvents = [];
      const frontData = {
        ok: true,
        sideKey: 'front',
        url: frontUrl,
        width: 960,
        height: 1600,
        slab,
        initialLines: mkLines(180), // 50/50
        lines: mkLines(196),        // manually dragged off-center
        metrics: { lr: [58.3, 41.7], tb: [50.0, 50.0], worst: 58.3, gradeLabel: 'PSA 9', gradeCls: 'is-g9' },
        adjusted: true,
      };

      const lb = openCenteringLightbox({
        title: '1999 Charizard #4',
        cert: '123456789',
        gradeLabel: '9',
        frontUrl,
        backUrl,
        frontData,
        fetchImage: async (u) => ({ buf: new Uint8Array([1, 2, 3, 4]).buffer, url: u, hiRes: true }),
        analyzeUrl: async (u, sideKey, opts) => {
          analyzeCalls.push(`${sideKey}:${u}`);
          const blobUrl = opts && opts.returnBlobUrl ? URL.createObjectURL(new Blob([new Uint8Array([5, 6])])) : null;
          return {
            ok: true,
            sideKey,
            url: u,
            width: 960,
            height: 1600,
            slab,
            initialLines: mkLines(180),
            lines: mkLines(180),
            metrics: { lr: [50.0, 50.0], tb: [50.0, 50.0], worst: 50.0, gradeLabel: 'PSA 10', gradeCls: 'is-g10' },
            adjusted: false,
            ...(blobUrl ? { blobUrl } : {}),
          };
        },
        onMetricsChange: (ev) => metricEvents.push(ev),
      });

      await new Promise((r) => setTimeout(r, 20));
      assert.ok(env.document.getElementById('psa-cf-cl-lb'), 'lightbox mounted in light DOM');
      assert.match(DOM_CSS, /#psa-cf-cl-lb \.psa-cf-cl-lb-stage\{[^}]*flex:1 1 0;min-height:0;/);
      assert.match(DOM_CSS, /#psa-cf-cl-lb \.psa-cf-lb-hud\{[^}]*position:static;[^}]*transform:none;[^}]*flex:0 0 auto;/);
      assert.doesNotMatch(DOM_CSS, /\.psa-cf-cl-lb-stage\{[^}]*(78px|92px)/);
      assert.equal(lb.modal.children.length, 3);
      assert.equal(lb.modal.children[0].className, 'psa-cf-cl-lb-head');
      assert.equal(lb.modal.children[1].className, 'psa-cf-cl-lb-stage');
      assert.equal(lb.modal.children[2].id, 'psa-cf-lb-hud');
      assert.ok(lb.modal.children[2].classList.contains('psa-cf-lb-hud'));
      assert.equal(analyzeCalls.length, 0, 'existing frontData must not re-run analyzer');
      assert.equal(createdBlobs.length, 1, 'front blob URL created');
      assert.equal(lb.modal.querySelector('.psa-cf-cl-lb-img').src, 'blob:mock-1');
      assert.ok(lb.modal.querySelector('.psa-cf-lb-svg'), 'draggable SVG guides mounted');
      assert.equal(lb.modal.querySelector('#psa-cf-lb-hud .psa-cf-psa-grade').textContent, 'PSA 9');

      // Toggle Hide Guides / Show Guides
      const [toggleBtn, resetBtn] = lb.modal.querySelectorAll('#psa-cf-lb-hud .psa-cf-lb-btn');
      assert.equal(toggleBtn.textContent, 'Hide Guides');
      toggleBtn.click();
      assert.equal(toggleBtn.textContent, 'Show Guides');
      assert.equal(lb.getState().showOverlay, false);
      toggleBtn.click();
      assert.equal(lb.getState().showOverlay, true);

      // Reset restores auto 50/50 lines and fires onMetricsChange with PSA 10
      assert.equal(resetBtn.disabled, false);
      resetBtn.click();
      assert.equal(resetBtn.disabled, true);
      assert.equal(lb.modal.querySelector('#psa-cf-lb-hud .psa-cf-psa-grade').textContent, 'PSA 10');
      assert.equal(metricEvents.length, 1);
      assert.equal(metricEvents[0].sideKey, 'front');
      assert.equal(metricEvents[0].adjusted, false);

      // Switch to Back tab -> lazily analyzes Back scan once and starts with guides hidden by default
      const frontTab = lb.modal.querySelectorAll('.psa-cf-cl-lb-tab').find((b) => b.dataset.side === 'front');
      const backTab = lb.modal.querySelectorAll('.psa-cf-cl-lb-tab').find((b) => b.dataset.side === 'back');
      assert.ok(frontTab && backTab);
      backTab.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(analyzeCalls, [`back:${backUrl}`]);
      assert.equal(lb.getState().side, 'back');
      assert.equal(lb.getState().showOverlay, false, 'back centering guides must be hidden by default');
      assert.equal(toggleBtn.textContent, 'Show Guides');
      assert.equal(lb.modal.querySelector('.psa-cf-lb-svg').style.display, 'none');
      assert.equal(createdBlobs.length, 2, 'back blob URL created');
      assert.equal(lb.modal.querySelector('.psa-cf-cl-lb-img').src, 'blob:mock-2');

      // Clicking Show Guides on Back reveals back guides while keeping Front state independent
      toggleBtn.click();
      assert.equal(lb.getState().showOverlay, true);
      assert.equal(toggleBtn.textContent, 'Hide Guides');
      assert.notEqual(lb.modal.querySelector('.psa-cf-lb-svg').style.display, 'none');

      // Switching back to Front hides/shows according to Front's own preserved state, and switching back to Back remembers Back's state
      frontTab.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(lb.getState().side, 'front');
      assert.equal(lb.getState().showOverlay, true);
      toggleBtn.click();
      assert.equal(lb.getState().showOverlay, false);

      backTab.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(lb.getState().side, 'back');
      assert.equal(lb.getState().showOverlay, true, 'back side should preserve its toggled visibility independently of front');

      // Press Escape -> closes modal, removes from DOM, and revokes ALL created blob URLs
      env.window.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {}, stopPropagation() {} });
      assert.equal(lb.getState().closed, true);
      assert.equal(env.document.getElementById('psa-cf-cl-lb'), null);
      assert.deepEqual(revokedBlobs.sort(), [...createdBlobs].sort(), 'all created blob URLs must be revoked on close');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('openCenteringLightbox supports initialSide: "back" immediately without loading front first, keeps Back guides hidden by default, and falls back to "front" without backUrl', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard' });
    const frontUrl = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/777/front.jpg';
    const backUrl = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/777/back.jpg';
    const slab = { x0: 40, x1: 920, y0: 40, y1: 1560, w: 880, h: 1520 };
    const mkLines = () => ({
      L: { out: { a: 140, b: 0 }, in: { a: 180, b: 0 } },
      R: { out: { a: 820, b: 0 }, in: { a: 780, b: 0 } },
      T: { out: { a: 450, b: 0 }, in: { a: 490, b: 0 } },
      B: { out: { a: 1440, b: 0 }, in: { a: 1400, b: 0 } },
    });

    const analyzeCalls = [];
    const fetchCalls = [];
    const lb = openCenteringLightbox({
      title: '1999 Blastoise #2',
      cert: '77777777',
      gradeLabel: '9',
      frontUrl,
      backUrl,
      initialSide: 'back',
      fetchImage: async (u) => {
        fetchCalls.push(u);
        return { buf: new Uint8Array([1, 2, 3]).buffer, url: u, hiRes: true };
      },
      analyzeUrl: async (u, sideKey) => {
        analyzeCalls.push(`${sideKey}:${u}`);
        return {
          ok: true,
          sideKey,
          url: u,
          width: 960,
          height: 1600,
          slab,
          initialLines: mkLines(),
          lines: mkLines(),
          metrics: { lr: [50.0, 50.0], tb: [50.0, 50.0], worst: 50.0, gradeLabel: 'PSA 10', gradeCls: 'is-g10' },
          adjusted: false,
        };
      },
    });

    // Immediately highlights Back tab and HUD label before async load completes
    const frontTab = lb.modal.querySelectorAll('.psa-cf-cl-lb-tab').find((b) => b.dataset.side === 'front');
    const backTab = lb.modal.querySelectorAll('.psa-cf-cl-lb-tab').find((b) => b.dataset.side === 'back');
    assert.equal(backTab.getAttribute('aria-selected'), 'true');
    assert.equal(frontTab.getAttribute('aria-selected'), 'false');
    assert.equal(lb.modal.querySelector('#psa-cf-lb-hud .psa-cf-lb-side').textContent, 'Back');

    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(analyzeCalls, [`back:${backUrl}`], 'must analyze/load back scan immediately without loading front first');
    assert.deepEqual(fetchCalls, []);
    assert.equal(lb.getState().side, 'back');
    assert.equal(lb.modal.querySelector('.psa-cf-cl-lb-img').src, backUrl);
    assert.equal(lb.getState().showOverlay, false, 'back centering guides must stay hidden by default');
    const toggleBtn = lb.modal.querySelectorAll('#psa-cf-lb-hud .psa-cf-lb-btn')[0];
    assert.equal(toggleBtn.textContent, 'Show Guides');
    assert.equal(lb.modal.querySelector('.psa-cf-lb-svg').style.display, 'none');

    // Switching to Front lazily analyzes frontUrl and shows Front guides visible by default
    frontTab.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(analyzeCalls, [`back:${backUrl}`, `front:${frontUrl}`]);
    assert.equal(lb.getState().side, 'front');
    assert.equal(frontTab.getAttribute('aria-selected'), 'true');
    assert.equal(lb.modal.querySelector('.psa-cf-cl-lb-img').src, frontUrl);
    assert.equal(lb.getState().showOverlay, true);
    assert.equal(toggleBtn.textContent, 'Hide Guides');
    assert.notEqual(lb.modal.querySelector('.psa-cf-lb-svg').style.display, 'none');
    lb.close();

    // Without backUrl, initialSide: 'back' falls back seamlessly to 'front'
    const fallbackAnalyzeCalls = [];
    const lbFallback = openCenteringLightbox({
      title: 'Front Only',
      cert: '88888888',
      frontUrl,
      backUrl: null,
      initialSide: 'back',
      analyzeUrl: async (u, sideKey) => {
        fallbackAnalyzeCalls.push(`${sideKey}:${u}`);
        return {
          ok: true,
          sideKey,
          url: u,
          width: 960,
          height: 1600,
          slab,
          initialLines: mkLines(),
          lines: mkLines(),
          metrics: { lr: [50.0, 50.0], tb: [50.0, 50.0], worst: 50.0, gradeLabel: 'PSA 10', gradeCls: 'is-g10' },
          adjusted: false,
        };
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(lbFallback.getState().side, 'front');
    assert.deepEqual(fallbackAnalyzeCalls, [`front:${frontUrl}`]);
    assert.equal(lbFallback.getState().showOverlay, true);
    lbFallback.close();
  });

  it('openCenteringLightbox with centeringEnabled: false loads full-res Front & Back blob images, supports Front/Back switching and pinch-zoom, and runs zero centering analysis/SVG/HUD', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard', innerWidth: 390, innerHeight: 844 });

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createdBlobs = [];
    const revokedBlobs = [];
    let blobSeq = 0;
    URL.createObjectURL = () => {
      const u = `blob:fullres-${++blobSeq}`;
      createdBlobs.push(u);
      return u;
    };
    URL.revokeObjectURL = (u) => { revokedBlobs.push(u); };

    try {
      const frontUrl = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/999/front.jpg';
      const backUrl = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/999/back.jpg';
      const analyzeCalls = [];
      const fetchCalls = [];

      const lb = openCenteringLightbox({
        title: '1999 Venusaur #15',
        cert: '99999999',
        gradeLabel: '9',
        frontUrl,
        backUrl,
        centeringEnabled: false,
        fetchImage: async (u) => {
          fetchCalls.push(u);
          return { buf: new Uint8Array([1, 2, 3, 4]).buffer, url: u, hiRes: true };
        },
        analyzeUrl: async (u, sideKey) => {
          analyzeCalls.push(`${sideKey}:${u}`);
          throw new Error('analyzeUrl must not be called when centeringEnabled is false');
        },
      });

      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(analyzeCalls, [], 'zero analyzeUrl calls when centeringEnabled is false');
      assert.deepEqual(fetchCalls, [frontUrl]);
      assert.equal(lb.getState().centeringEnabled, false);
      assert.equal(lb.getState().side, 'front');
      assert.equal(lb.getState().showOverlay, false);

      const img = lb.modal.querySelector('.psa-cf-cl-lb-img');
      const stage = lb.modal.querySelector('.psa-cf-cl-lb-stage');
      const hud = lb.modal.querySelector('#psa-cf-lb-hud');
      const zoomResetBtn = lb.modal.querySelector('.psa-cf-cl-lb-zoom-btn');
      assert.equal(img.src, 'blob:fullres-1');
      assert.equal(lb.modal.querySelectorAll('.psa-cf-lb-svg').length, 0, 'must render zero SVG centering guides');
      assert.equal(hud.hidden, true, 'HUD bar must stay hidden at 1x when centeringEnabled is false');
      assert.equal(hud.querySelector('.psa-cf-lb-side').hidden, true);
      assert.equal(hud.querySelector('.psa-cf-psa-grade').hidden, true);
      for (const btn of hud.querySelectorAll('.psa-cf-lb-btn')) {
        assert.equal(btn.hidden, true);
      }

      // Pinch-to-zoom still works and reveals only the compact zoom reset button
      stage.getBoundingClientRect = () => ({ left: 0, top: 60, width: 390, height: 700, right: 390, bottom: 760 });
      stage.dispatchEvent({
        type: 'touchstart',
        cancelable: true,
        touches: [{ clientX: 150, clientY: 360 }, { clientX: 250, clientY: 360 }],
        preventDefault() {},
      });
      stage.dispatchEvent({
        type: 'touchmove',
        cancelable: true,
        touches: [{ clientX: 100, clientY: 360 }, { clientX: 300, clientY: 360 }],
        preventDefault() {},
      });
      stage.dispatchEvent({ type: 'touchend', touches: [] });
      assert.ok(lb.getState().zoom > 1.5);
      assert.equal(hud.hidden, false, 'HUD wrapper becomes visible only to host zoomResetBtn when zoomed');
      assert.equal(zoomResetBtn.hidden, false);
      assert.equal(hud.querySelector('.psa-cf-lb-side').hidden, true, 'centering HUD labels stay hidden while zoomed');

      zoomResetBtn.click();
      assert.equal(lb.getState().zoom, 1);
      assert.equal(hud.hidden, true, 'HUD wrapper hides again once zoom resets to 1x');

      // Switch to Back tab -> fetches back full-res blob URL cleanly without running analyzeUrl
      const backTab = lb.modal.querySelectorAll('.psa-cf-cl-lb-tab').find((b) => b.dataset.side === 'back');
      backTab.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(analyzeCalls, []);
      assert.deepEqual(fetchCalls, [frontUrl, backUrl]);
      assert.equal(lb.getState().side, 'back');
      assert.equal(img.src, 'blob:fullres-2');
      assert.equal(lb.modal.querySelectorAll('.psa-cf-lb-svg').length, 0);

      lb.close();
      assert.deepEqual(revokedBlobs.sort(), [...createdBlobs].sort(), 'all full-res blob URLs revoked on close');
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('openCenteringLightbox co-transforms img + SVG inside .psa-cf-cl-lb-media, supports 1x-6x pinch-zoom, 1-finger pan, HUD reset, side-switch reset, and cleans up all listeners', async () => {
    env = installMockBrowser({ url: 'https://app.cardladder.com/dashboard', innerWidth: 390, innerHeight: 844 });

    const activeWinListeners = new Map();
    const origAdd = env.window.addEventListener.bind(env.window);
    const origRemove = env.window.removeEventListener.bind(env.window);
    env.window.addEventListener = (type, fn, opts) => {
      const cap = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
      if (!activeWinListeners.has(type)) activeWinListeners.set(type, []);
      activeWinListeners.get(type).push({ fn, cap });
      return origAdd(type, fn, opts);
    };
    env.window.removeEventListener = (type, fn, opts) => {
      const cap = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
      const list = activeWinListeners.get(type);
      if (list) {
        const idx = list.findIndex((e) => e.fn === fn && e.cap === cap);
        if (idx >= 0) list.splice(idx, 1);
      }
      return origRemove(type, fn, opts);
    };

    const frontUrl = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/777/front.jpg';
    const backUrl = 'https://d1htnxwo4o0jhw.cloudfront.net/cert/777/back.jpg';
    const slab = { x0: 40, x1: 920, y0: 40, y1: 1560, w: 880, h: 1520 };
    const lines = {
      L: { out: { a: 140, b: 0 }, in: { a: 180, b: 0 } },
      R: { out: { a: 820, b: 0 }, in: { a: 780, b: 0 } },
      T: { out: { a: 450, b: 0 }, in: { a: 490, b: 0 } },
      B: { out: { a: 1440, b: 0 }, in: { a: 1400, b: 0 } },
    };
    const mkSide = (sideKey, url) => ({
      ok: true,
      sideKey,
      url,
      width: 960,
      height: 1600,
      slab,
      initialLines: lines,
      lines,
      metrics: { lr: [50, 50], tb: [50, 50], worst: 50, gradeLabel: 'PSA 10', gradeCls: 'is-g10' },
      adjusted: false,
    });

    const lb = openCenteringLightbox({
      title: 'Pinch Test Card',
      cert: '77777777',
      gradeLabel: '10',
      frontUrl,
      backUrl,
      frontData: mkSide('front', frontUrl),
      backData: mkSide('back', backUrl),
      fetchImage: async () => null,
    });

    try {
      await new Promise((r) => setTimeout(r, 20));
      const stage = lb.modal.querySelector('.psa-cf-cl-lb-stage');
      const mediaWrap = lb.modal.querySelector('.psa-cf-cl-lb-media');
      const img = lb.modal.querySelector('.psa-cf-cl-lb-img');
      const svg = lb.modal.querySelector('.psa-cf-cl-lb-svg');
      const zoomBtn = lb.modal.querySelector('.psa-cf-cl-lb-zoom-btn');
      assert.ok(stage && mediaWrap && img && svg && zoomBtn);

      // Co-mounted wrapper: img and svg are direct siblings inside .psa-cf-cl-lb-media
      assert.equal(img.parentNode, mediaWrap);
      assert.equal(svg.parentNode, mediaWrap);
      assert.equal(svg.classList.contains('psa-cf-lb-svg'), true);
      assert.equal(zoomBtn.hidden, true);
      assert.equal(lb.getState().zoom, 1);

      stage.setRect({ left: 0, top: 60, width: 390, height: 680 });
      const makeTouchEv = (type, ...pts) => {
        let prevented = 0;
        return {
          type,
          target: img,
          touches: pts,
          cancelable: true,
          preventDefault() { prevented++; this.defaultPrevented = true; },
          get preventedCount() { return prevented; },
        };
      };

      // Safari gesturestart/gesturechange are prevented so page never zooms behind modal
      const gStart = makeTouchEv('gesturestart');
      stage.dispatchEvent(gStart);
      assert.equal(gStart.preventedCount, 1);
      const gChange = makeTouchEv('gesturechange');
      stage.dispatchEvent(gChange);
      assert.equal(gChange.preventedCount, 1);

      // 2-finger pinch: 100px -> 250px scales mediaWrap (img + svg together) to 2.5x
      stage.dispatchEvent(makeTouchEv('touchstart', { clientX: 145, clientY: 400 }, { clientX: 245, clientY: 400 }));
      stage.dispatchEvent(makeTouchEv('touchmove', { clientX: 70, clientY: 400 }, { clientX: 320, clientY: 400 }));
      assert.ok(Math.abs(lb.getState().zoom - 2.5) < 0.05, `expected ~2.5x zoom, got ${lb.getState().zoom}`);
      assert.match(mediaWrap.style.transform, /translate3d\(.*\) scale\(2\.500\)/);
      assert.equal(mediaWrap.getAttribute('data-zoomed'), '1');
      assert.equal(zoomBtn.hidden, false);
      assert.equal(zoomBtn.textContent, '2.5×');
      assert.equal(svg.parentNode, mediaWrap, 'SVG stays co-transformed inside mediaWrap during pinch');

      // Clamped at MAX_ZOOM (6x)
      stage.dispatchEvent(makeTouchEv('touchmove', { clientX: -255, clientY: 400 }, { clientX: 645, clientY: 400 }));
      assert.equal(lb.getState().zoom, 6);
      assert.equal(zoomBtn.textContent, '6.0×');
      stage.dispatchEvent(makeTouchEv('touchend'));

      // 1-finger pan while zoomed > 1x translates tx/ty
      const beforePan = lb.getState();
      stage.dispatchEvent(makeTouchEv('touchstart', { clientX: 200, clientY: 400 }));
      stage.dispatchEvent(makeTouchEv('touchmove', { clientX: 160, clientY: 430 }));
      stage.dispatchEvent(makeTouchEv('touchend'));
      const afterPan = lb.getState();
      assert.equal(afterPan.tx, beforePan.tx - 40, '1-finger pan should update tx by exact delta');
      assert.equal(afterPan.ty, beforePan.ty + 30, '1-finger pan should update ty by exact delta');

      // Tapping HUD zoom-reset button snaps cleanly back to 1x
      zoomBtn.click();
      assert.equal(lb.getState().zoom, 1);
      assert.equal(lb.getState().tx, 0);
      assert.equal(lb.getState().ty, 0);
      assert.equal(mediaWrap.style.transform, '');
      assert.equal(zoomBtn.hidden, true);

      // Zoom in again, then switch to Back tab -> resets zoom cleanly to 1x
      stage.dispatchEvent(makeTouchEv('touchstart', { clientX: 145, clientY: 400 }, { clientX: 245, clientY: 400 }));
      stage.dispatchEvent(makeTouchEv('touchmove', { clientX: 95, clientY: 400 }, { clientX: 295, clientY: 400 }));
      stage.dispatchEvent(makeTouchEv('touchend'));
      assert.ok(lb.getState().zoom > 1.9);

      const backTab = lb.modal.querySelectorAll('.psa-cf-cl-lb-tab').find((b) => b.dataset.side === 'back');
      backTab.click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(lb.getState().side, 'back');
      assert.equal(lb.getState().zoom, 1, 'switching sides must reset zoom to 1x');
      assert.equal(zoomBtn.hidden, true);

      // Close removes all stage gesture/touch/wheel/pointer listeners & window listeners
      lb.close();
      for (const evt of ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'gesturestart', 'gesturechange', 'wheel', 'pointerdown']) {
        assert.equal((stage._listeners.get(evt) || []).length, 0, `${evt} stage listener must be cleaned up on close()`);
      }
      for (const evt of ['keydown', 'pointerdown', 'pointerup', 'pointercancel', 'touchstart', 'resize']) {
        assert.equal((activeWinListeners.get(evt) || []).length, 0, `${evt} window listener must be cleaned up on close()`);
      }
    } finally {
      lb.close();
    }
  });
});

