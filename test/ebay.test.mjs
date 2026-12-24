import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowser } from './helpers/mock-dom.mjs';
import { DEFAULT_GRADERS, DEFAULT_SETTINGS, STORE_PREFIX } from '../src/config.js';
import {
  appState,
  elToRec,
  flushCache,
  flushViewed,
  inflight,
  recsById,
  setUiCallbacks,
} from '../src/storage.js';
import {
  allowedGradersFor,
  cardFor,
  cardImageIds,
  certsFromItemDoc,
  epidOfUrl,
  excludedGrader,
  galleryImageIds,
  graderFromItemDoc,
  hintGrader,
  isExplicitlyUngraded,
  itemIdOf,
  looksLikeBotCheck,
  singleItemId,
} from '../src/ebay/dom.js';
import { applyAppearance, buildPanel, mountBadges, render, setScannerHooks } from '../src/ebay/ui.js';
import { findCards, scanVisibleIdle } from '../src/ebay/scanner.js';
import { runItemPage } from '../src/ebay/item-page.js';

describe('ebay/dom: item discovery, doc parsing, and title filters', () => {
  let env;
  beforeEach(() => {
    env = installMockBrowser();
    appState.settings = {
      ...DEFAULT_SETTINGS,
      graders: { ...DEFAULT_GRADERS },
    };
    appState.cache = {};
    appState.viewed = {};
    recsById.clear();
    inflight.clear();
  });
  afterEach(() => {
    env.restore();
  });

  it('extracts itemId, epid, singleItemId, cardImageIds, and resolves cardFor', () => {
    const doc = env.document;
    const card = doc.createElement('li');
    card.className = 's-item';
    const media = doc.createElement('div');
    media.className = 's-item__image';
    const img = doc.createElement('img');
    img.setAttribute('src', 'https://i.ebayimg.com/images/g/abc12345/s-l500.webp');
    media.appendChild(img);
    const a = doc.createElement('a');
    a.setAttribute('href', 'https://www.ebay.com/itm/Charizard/123456789012?epid=776655&hash=item1:g:xyz98765');
    a.textContent = 'Charizard PSA 10';
    card.append(media, a);
    doc.body.appendChild(card);

    assert.equal(itemIdOf(a), '123456789012');
    assert.equal(epidOfUrl(a.getAttribute('href')), '776655');
    assert.equal(singleItemId(card, '123456789012'), true);
    assert.deepEqual(cardImageIds(card), ['abc12345', 'xyz98765']);
    assert.equal(cardFor(a, '123456789012'), card);

    // Multi-listing container returns false for singleItemId
    const a2 = doc.createElement('a');
    a2.setAttribute('href', 'https://www.ebay.com/itm/999888777666');
    doc.body.appendChild(a2);
    assert.equal(singleItemId(doc.body, '123456789012'), false);
  });

  it('graderFromItemDoc, certsFromItemDoc, isExplicitlyUngraded, and galleryImageIds ignore excluded sections', () => {
    const doc = env.document;
    const specs = doc.createElement('div');
    specs.className = 'ux-labels-values';
    const lbl = doc.createElement('div');
    lbl.className = 'ux-labels-values__labels';
    lbl.textContent = 'Professional Grader';
    const val = doc.createElement('div');
    val.className = 'ux-labels-values__values';
    val.textContent = 'Professional Sports Authenticator (PSA)';
    const certLbl = doc.createElement('div');
    certLbl.textContent = 'Certification Number: 87654321';
    specs.append(lbl, val, certLbl);

    // Feedback noise that must be ignored
    const feedback = doc.createElement('div');
    feedback.className = 'feedback-box';
    feedback.textContent = 'Cert #99999999';

    // Gallery with duplicate image ids + JSON-LD + og:image
    const gal = doc.createElement('div');
    gal.className = 'ux-image-carousel';
    const gImg = doc.createElement('img');
    gImg.setAttribute('src', 'https://i.ebayimg.com/images/g/galIMG01/s-l1600.jpg');
    gal.appendChild(gImg);
    const ld = doc.createElement('script');
    ld.setAttribute('type', 'application/ld+json');
    ld.textContent = JSON.stringify({
      '@type': 'Product',
      image: [
        'https://i.ebayimg.com/images/g/galIMG01/s-l1600.jpg',
        'https://i.ebayimg.com/images/g/galIMG02/s-l1600.jpg',
      ],
    });
    const og = doc.createElement('meta');
    og.setAttribute('property', 'og:image');
    og.setAttribute('content', 'https://i.ebayimg.com/images/g/galIMG03/s-l1600.jpg');

    doc.body.append(specs, feedback, gal, ld, og);

    assert.deepEqual(graderFromItemDoc(doc), { known: 'PSA', raw: 'Professional Sports Authenticator (PSA)' });
    assert.deepEqual(certsFromItemDoc(doc), { g: 'PSA', c: ['87654321'] });
    assert.equal(isExplicitlyUngraded(doc), false);
    assert.deepEqual(galleryImageIds(doc), ['galIMG01', 'galIMG02', 'galIMG03']);

    // Explicitly ungraded check
    const rawSpecs = doc.createElement('div');
    rawSpecs.className = 'ux-labels-values';
    rawSpecs.textContent = 'Graded: No';
    doc.body.replaceChildren(rawSpecs);
    assert.equal(isExplicitlyUngraded(doc), true);
  });

  it('looksLikeBotCheck flags 403/429, captcha URLs, and security challenge titles', () => {
    assert.equal(looksLikeBotCheck({ status: 403, url: 'https://www.ebay.com/itm/1' }, ''), true);
    assert.equal(looksLikeBotCheck({ status: 429, url: 'https://www.ebay.com/itm/1' }, ''), true);
    assert.equal(looksLikeBotCheck({ status: 200, url: 'https://www.ebay.com/splashui/captcha' }, ''), true);
    assert.equal(looksLikeBotCheck({ status: 200, url: 'https://www.ebay.com/itm/1' }, '<title>Pardon Our Interruption</title>'), true);
    assert.equal(looksLikeBotCheck({ status: 200, url: 'https://www.ebay.com/itm/1' }, '<title>Charizard PSA 10</title>'), false);
  });

  it('allowedGradersFor, excludedGrader, and hintGrader respect toggles and watchlist mode', () => {
    const psaOnly = { PSA: true, TAG: false, CGC: false, ACE: false };
    assert.equal(excludedGrader('Charizard PSA 10', psaOnly, false), null);
    assert.equal(excludedGrader('Charizard CGC 10', psaOnly, false), 'CGC');
    assert.equal(excludedGrader('Charizard BGS 9.5', psaOnly, false), 'BGS');
    assert.equal(excludedGrader('Charizard CGC 10', psaOnly, true), null); // watchlist allows all supported graders
    assert.equal(excludedGrader('Charizard BGS 9.5', psaOnly, true), 'BGS');
    assert.equal(excludedGrader('Charizard PSA 10', { PSA: false, TAG: false, CGC: false, ACE: false }, false), 'Off');

    assert.deepEqual(allowedGradersFor('Charizard CGC 10', { PSA: true, CGC: true, TAG: false, ACE: false }, false), { CGC: true });
    assert.equal(hintGrader('Charizard CGC 10', { PSA: true, CGC: true, TAG: false, ACE: false }, false), 'CGC');
    assert.equal(hintGrader('Charizard PSA 10 CGC 10', { PSA: true, CGC: true, TAG: false, ACE: false }, false), null);
  });
});

describe('ebay/ui + scanner + item-page: badges, findCards, scanVisibleIdle, runItemPage', () => {
  let env;
  beforeEach(() => {
    env = installMockBrowser();
    appState.settings = {
      ...DEFAULT_SETTINGS,
      graders: { ...DEFAULT_GRADERS },
    };
    appState.cache = {};
    appState.viewed = {};
    recsById.clear();
    inflight.clear();
    setUiCallbacks({ render, updatePanel: () => {} });
    setScannerHooks({ start: () => {}, enqueueDeep: () => {}, observeCard: () => {}, scanVisibleIdle: () => {} });
  });
  afterEach(async () => {
    flushCache();
    await flushViewed();
    env.restore();
  });

  it('mountBadges batches DOM reads/writes and render shows "Checking listing soon…" for deepQueued', () => {
    const doc = env.document;
    const cards = [];
    for (const id of ['1000000001', '1000000002']) {
      const card = doc.createElement('li');
      card.className = 's-item';
      const media = doc.createElement('div');
      media.className = 's-item__image';
      // Stale badge to verify cleanup
      media.appendChild(doc.createElement('psa-cf-badge'));
      card.appendChild(media);
      doc.body.appendChild(card);
      cards.push({ el: card, itemId: id, title: 'Charizard PSA 10', view: 'deepQueued', msg: '' });
    }
    mountBadges(cards);
    for (const rec of cards) {
      assert.ok(rec.badge && rec.badge.isConnected);
      assert.equal(rec.el.querySelectorAll('psa-cf-badge').length, 1);
      assert.equal(rec.badge.textContent, 'Checking listing soon…');
      assert.equal(rec.el.querySelector('.s-item__image').style.position, 'relative');
    }
  });

  it('findCards discovers cards, mounts badges, and scanVisibleIdle starts visible title-cert cards', () => {
    const doc = env.document;
    const card = doc.createElement('li');
    card.className = 's-item';
    card.setRect({ left: 10, top: 50, width: 220, height: 300 });
    const media = doc.createElement('div');
    media.className = 's-item__image';
    const a = doc.createElement('a');
    a.setAttribute('href', 'https://www.ebay.com/itm/2000000001');
    const title = doc.createElement('div');
    title.className = 's-item__title';
    title.textContent = 'Pikachu PSA 10 Cert #87654321';
    card.append(media, a, title);
    doc.body.appendChild(card);

    findCards();
    assert.equal(recsById.has('2000000001'), true);
    const rec = elToRec.get(card);
    assert.ok(rec && rec.badge);
    // Title had explicit cert -> immediately resolved and cached without network
    assert.deepEqual(appState.cache['2000000001'].c, ['87654321']);
    assert.ok(rec.badge.textContent.includes('PSA: 87654321'));
    const searchMktBtn = rec.badge.querySelector('button.psa-cf-mkt-btn');
    const searchClBtn = rec.badge.querySelector('a.psa-cf-mkt-btn.psa-cf-cl-btn');
    assert.ok(searchMktBtn, 'expected $ market insights button on search badge');
    assert.ok(searchClBtn, 'expected Card Ladder button beside $ on search badge');
    assert.equal(searchMktBtn.nextElementSibling, searchClBtn);
    assert.equal(searchClBtn.href, 'https://app.cardladder.com/sales-history?cert=87654321&grader=psa&psa_cf_profile=1');

    // Also verify scanVisibleIdle handles an explicitly idle visible card
    rec.view = 'idle';
    scanVisibleIdle();
    assert.equal(rec.view, 'result');
  });

  it('runItemPage stays invisible on unrelated non-graded listings and resolves cert from title on PSA listings', async () => {
    const doc = env.document;
    // Unrelated listing -> no badge injected
    const h1 = doc.createElement('h1');
    h1.className = 'x-item-title__mainTitle';
    h1.textContent = 'Vintage Coffee Mug';
    doc.body.appendChild(h1);
    await runItemPage('3000000001');
    assert.equal(doc.querySelector('psa-cf-badge'), null);

    // Graded listing with cert in title -> mounts badge with cert link + market button
    doc.body.replaceChildren();
    const h1Psa = doc.createElement('h1');
    h1Psa.className = 'x-item-title__mainTitle';
    h1Psa.textContent = 'Charizard PSA 10 Cert #12345678';
    const carousel = doc.createElement('div');
    carousel.className = 'ux-image-carousel-container';
    doc.body.append(h1Psa, carousel);

    await runItemPage('3000000002');
    const badge = doc.querySelector('psa-cf-badge');
    assert.ok(badge, 'expected badge on graded item page');
    assert.ok(badge.textContent.includes('PSA: 12345678'));
    const certAnchor = badge.querySelector('a');
    assert.equal(certAnchor.href, 'https://www.psacard.com/cert/12345678/psa');
    const itemMktBtn = badge.querySelector('button.psa-cf-mkt-btn');
    const itemClBtn = badge.querySelector('a.psa-cf-mkt-btn.psa-cf-cl-btn');
    assert.ok(itemMktBtn, 'expected market insights button');
    assert.ok(itemClBtn, 'expected Card Ladder button beside $ on item page badge');
    assert.equal(itemMktBtn.nextElementSibling, itemClBtn);
    assert.equal(itemClBtn.href, 'https://app.cardladder.com/sales-history?cert=12345678&grader=psa&psa_cf_profile=1');
  });

  it('buildPanel and applyAppearance default borderPx to 0px (off) and allow opting in via slider', () => {
    const doc = env.document;
    buildPanel();

    const borderInput = doc.getElementById('psa-cf-border');
    const borderLabel = doc.querySelector('label[for="psa-cf-border"] .psa-cf-scale-val');
    assert.ok(borderInput, 'expected border size slider');
    assert.equal(appState.settings.borderPx, 0);
    assert.equal(borderInput.value, '0');
    assert.equal(borderLabel.textContent, '0px (off)');
    assert.equal(doc.documentElement.style.getPropertyValue('--psa-cf-border'), '0px');

    // Invalid/undefined borderPx falls back to 0, not 4
    appState.settings.borderPx = undefined;
    applyAppearance();
    assert.equal(appState.settings.borderPx, 0);
    assert.equal(doc.documentElement.style.getPropertyValue('--psa-cf-border'), '0px');

    // Opting in via the Border size slider updates CSS variable, label, and persisted settings
    borderInput.value = '4';
    borderInput.dispatchEvent({ type: 'input', target: borderInput });
    assert.equal(appState.settings.borderPx, 4);
    assert.equal(borderLabel.textContent, '4px');
    assert.equal(doc.documentElement.style.getPropertyValue('--psa-cf-border'), '4px');
    assert.equal(JSON.parse(env.localStorage.getItem(`${STORE_PREFIX}settings`)).borderPx, 4);

    // Sliding back to 0 preserves 0 without falsy coercion
    borderInput.value = '0';
    borderInput.dispatchEvent({ type: 'input', target: borderInput });
    assert.equal(appState.settings.borderPx, 0);
    assert.equal(borderLabel.textContent, '0px (off)');
    assert.equal(doc.documentElement.style.getPropertyValue('--psa-cf-border'), '0px');
    assert.equal(JSON.parse(env.localStorage.getItem(`${STORE_PREFIX}settings`)).borderPx, 0);
  });

  it('hides PSA from/to row when PSA grader is disabled and preserves min/max when toggled back on', () => {
    const doc = env.document;
    appState.settings.min = 90000000;
    appState.settings.max = 50000000; // inverted to also verify rangeWarn hides when PSA is off
    buildPanel();

    const fab = doc.getElementById('psa-cf-fab');
    const rangeRow = doc.querySelector('#psa-cf-panel .psa-cf-row');
    const rangeWarn = doc.querySelector('#psa-cf-panel .psa-cf-warn');
    const minInput = doc.getElementById('psa-cf-min');
    const maxInput = doc.getElementById('psa-cf-max');
    const pills = doc.querySelectorAll('#psa-cf-panel .psa-cf-pill');
    const psaPill = pills.find((b) => b.textContent === 'PSA');
    const tagPill = pills.find((b) => b.textContent === 'TAG');

    // Open panel with PSA enabled
    fab.click();
    assert.equal(rangeRow.hidden, false);
    assert.equal(rangeWarn.hidden, false);
    assert.equal(String(minInput.value), '90000000');
    assert.equal(String(maxInput.value), '50000000');

    // Toggle PSA off -> row + warning hide, min/max stay intact in settings & inputs
    psaPill.click();
    assert.equal(appState.settings.graders.PSA, false);
    assert.equal(rangeRow.hidden, true);
    assert.equal(rangeWarn.hidden, true);
    assert.equal(appState.settings.min, 90000000);
    assert.equal(appState.settings.max, 50000000);
    assert.equal(String(minInput.value), '90000000');
    assert.equal(String(maxInput.value), '50000000');
    const savedOff = JSON.parse(env.localStorage.getItem(`${STORE_PREFIX}settings`));
    assert.equal(savedOff.min, 90000000);
    assert.equal(savedOff.max, 50000000);

    // Toggling another grader keeps PSA range row hidden
    tagPill.click();
    assert.equal(rangeRow.hidden, true);

    // Toggle PSA back on -> row + warning reappear with min/max preserved
    psaPill.click();
    assert.equal(appState.settings.graders.PSA, true);
    assert.equal(rangeRow.hidden, false);
    assert.equal(rangeWarn.hidden, false);
    assert.equal(appState.settings.min, 90000000);
    assert.equal(appState.settings.max, 50000000);
    assert.equal(String(minInput.value), '90000000');
    assert.equal(String(maxInput.value), '50000000');
  });

  it('starts with PSA from/to row hidden when loaded with PSA: false and reveals it when enabled', () => {
    const doc = env.document;
    appState.settings.graders = { PSA: false, TAG: true, CGC: false, ACE: false };
    appState.settings.min = 40000000;
    appState.settings.max = 80000000;
    buildPanel();

    const fab = doc.getElementById('psa-cf-fab');
    const rangeRow = doc.querySelector('#psa-cf-panel .psa-cf-row');
    const minInput = doc.getElementById('psa-cf-min');
    const maxInput = doc.getElementById('psa-cf-max');
    const psaPill = doc.querySelectorAll('#psa-cf-panel .psa-cf-pill').find((b) => b.textContent === 'PSA');

    assert.equal(rangeRow.hidden, true);
    fab.click();
    assert.equal(rangeRow.hidden, true);
    assert.equal(String(minInput.value), '40000000');
    assert.equal(String(maxInput.value), '80000000');

    psaPill.click();
    assert.equal(rangeRow.hidden, false);
    assert.equal(String(minInput.value), '40000000');
    assert.equal(String(maxInput.value), '80000000');
  });

  it('PSA centering guides toggle defaults unchecked and persists true/false via saveSettings', () => {
    const doc = env.document;
    buildPanel();

    const fab = doc.getElementById('psa-cf-fab');
    const centeringToggle = doc.getElementById('psa-cf-centering');
    assert.ok(centeringToggle, 'expected PSA centering guides checkbox');
    assert.equal(centeringToggle.checked, false);
    assert.equal(appState.settings.centeringGuides, false);

    centeringToggle.checked = true;
    centeringToggle.dispatchEvent({ type: 'change', target: centeringToggle });
    assert.equal(appState.settings.centeringGuides, true);
    assert.equal(JSON.parse(env.localStorage.getItem(`${STORE_PREFIX}settings`)).centeringGuides, true);

    centeringToggle.checked = false;
    centeringToggle.dispatchEvent({ type: 'change', target: centeringToggle });
    assert.equal(appState.settings.centeringGuides, false);
    assert.equal(JSON.parse(env.localStorage.getItem(`${STORE_PREFIX}settings`)).centeringGuides, false);

    appState.settings.centeringGuides = true;
    fab.click();
    assert.equal(centeringToggle.checked, true);
  });
});
