import {
  GRADERS,
  GRADER_MAP,
  IS_WATCHLIST,
  nonEnglishLang,
  parseCert,
} from '../config.js';
import { el } from '../ui/dom.js';
import {
  appState,
  inRange,
  inflight,
  recsById,
  saveSettings,
  setUiCallbacks,
  status,
} from '../storage.js';
import { makeCardLadderButton, makeMarketButton } from '../market/popover.js';
import {
  MEDIA_SEL,
  allowedGradersFor,
  cardImageIds,
  excludedGrader,
  hintGrader,
} from './dom.js';

// Scanner callbacks registered by src/ebay/scanner.js to keep module graph acyclic.
const scannerHooks = {
  start: () => {},
  enqueueDeep: () => {},
  observeCard: () => {},
  scanVisibleIdle: () => {},
};

export function setScannerHooks(hooks) {
  if (hooks.start) scannerHooks.start = hooks.start;
  if (hooks.enqueueDeep) scannerHooks.enqueueDeep = hooks.enqueueDeep;
  if (hooks.observeCard) scannerHooks.observeCard = hooks.observeCard;
  if (hooks.scanVisibleIdle) scannerHooks.scanVisibleIdle = hooks.scanVisibleIdle;
}

// ---------------------------------------------------------------------------
// UI: badges
// ---------------------------------------------------------------------------
export function appendCertLinks(nodes, certs, graderId) {
  const grader = GRADER_MAP[graderId] || GRADER_MAP.PSA;
  certs.forEach((c, idx) => {
    if (idx > 0) nodes.push(', ');
    const safeCert = String(c).replace(/[^A-Za-z0-9]/g, '');
    nodes.push(el('a', {
      href: grader.certUrl(safeCert),
      target: '_blank',
      rel: 'noopener noreferrer',
    }, safeCert));
  });
}

export function render(rec) {
  const b = rec.badge;
  if (!b) return;
  const { settings, cache, viewed } = appState;
  const entry = cache[rec.itemId];
  let cls = '';
  let title = '';
  const nodes = [];
  const entryGrader = (entry && entry.g) || 'PSA';
  const excl = excludedGrader(rec.title);
  const lang = !IS_WATCHLIST && settings.englishOnly ? nonEnglishLang(rec.title) : null;
  let hideBadge = false;
  if (excl && excl !== 'Off') {
    cls = 'psa-cf-none';
    nodes.push(excl);
    if (entry && entry.c.length) { nodes.push(': '); appendCertLinks(nodes, entry.c, entryGrader); }
    title = `Skipped: listing title indicates ${excl}.`;
  } else if (lang) {
    cls = 'psa-cf-none';
    nodes.push(lang);
    if (entry && entry.c.length) { nodes.push(': '); appendCertLinks(nodes, entry.c, entryGrader); }
    title = `Filtered out: listing title indicates ${lang}.`;
  } else if (!IS_WATCHLIST && settings.dimViewed && viewed[rec.itemId]) {
    cls = 'psa-cf-none';
    nodes.push('Viewed');
    if (entry && entry.c.length) { nodes.push(': '); appendCertLinks(nodes, entry.c, entryGrader); }
    title = 'Already viewed.';
  } else if (excl === 'Off') {
    hideBadge = true;
  } else switch (rec.view) {
    case 'idle':
    case 'queued':
    case 'waitingImg':
      nodes.push('Scanning…');
      break;
    case 'scanning':
      nodes.push('Reading cert…');
      break;
    case 'deepQueued':
      nodes.push('Checking listing soon…');
      title = 'No cert found in thumbnail; queued to check the listing details and additional photos.';
      break;
    case 'deep':
      nodes.push('Checking listing…');
      break;
    case 'error':
      cls = 'psa-cf-error psa-cf-tap';
      nodes.push('Error · tap to retry');
      title = rec.msg || '';
      break;
    default: {
      if (!entry) {
        nodes.push('Scanning…');
        break;
      }
      if (entry.c.length) {
        if (IS_WATCHLIST) {
          cls = 'psa-cf-norange';
          nodes.push(`${entryGrader}: `);
          appendCertLinks(nodes, entry.c, entryGrader);
          title = `Found via ${entry.s || 'scan'}. Tap the number to open the ${entryGrader} cert page.`;
        } else if (!settings.graders[entryGrader]) {
          cls = 'psa-cf-none';
          nodes.push(`${entryGrader}: `);
          appendCertLinks(nodes, entry.c, entryGrader);
          title = `${entryGrader} is turned off.`;
        } else if (entryGrader !== 'PSA') {
          const hasRange = settings.min != null || settings.max != null;
          cls = hasRange ? 'psa-cf-match' : 'psa-cf-norange';
          nodes.push(`${entryGrader}: `);
          appendCertLinks(nodes, entry.c, entryGrader);
          title = `Found via ${entry.s || 'scan'}. Tap the number to open the ${entryGrader} cert page.`;
        } else {
          const flags = entry.c.map((c) => inRange(c));
          const anyMatch = flags.some((f) => f === true);
          cls = flags[0] === null ? 'psa-cf-norange' : anyMatch ? 'psa-cf-match' : 'psa-cf-nomatch';
          const prefix = flags[0] === null || anyMatch ? 'PSA: ' : 'Out of range: ';
          nodes.push(prefix);
          appendCertLinks(nodes, entry.c, 'PSA');
          title = `Found via ${entry.s || 'scan'}. Tap the number to verify on psacard.com.`;
        }
      } else if (entry.d) {
        cls = 'psa-cf-none';
        nodes.push('No cert found');
        title = 'No readable barcode/QR in the photos and no cert number in the listing details.';
      } else {
        cls = 'psa-cf-none psa-cf-tap';
        nodes.push(status.deepPaused ? 'No cert in photo (listing checks paused)' : 'No cert in photo · tap to check listing');
      }
    }
  }
  const canShowMkt = !hideBadge && rec.itemId && (
    (entry && entry.c.length > 0)
    || rec.view === 'result'
    || (excl && excl !== 'Off')
    || !!lang
    || (!IS_WATCHLIST && settings.dimViewed && !!viewed[rec.itemId])
  );
  if (canShowMkt) {
    const mktCtx = {
      itemId: rec.itemId,
      epid: rec.epid || null,
      title: rec.title,
      grader: entry && entry.c.length ? entryGrader : null,
      certs: entry && entry.c.length ? entry.c : [],
    };
    nodes.push(makeMarketButton(mktCtx), makeCardLadderButton(mktCtx));
  }
  b.className = cls ? `psa-cf-badge ${cls}` : 'psa-cf-badge';
  b.title = title;
  b.replaceChildren(...nodes.map((n) => (typeof n === 'string' ? document.createTextNode(n) : n)));
  if (IS_WATCHLIST) {
    b.hidden = !!(excl && !(entry && entry.c.length));
    rec.el.classList.remove('psa-cf-card-match', 'psa-cf-card-nomatch', 'psa-cf-reveal', 'psa-cf-card-norange');
  } else {
    b.hidden = hideBadge;
    const isNoMatch = !hideBadge && (b.classList.contains('psa-cf-nomatch') || b.classList.contains('psa-cf-none'));
    rec.el.classList.toggle('psa-cf-card-match', !hideBadge && b.classList.contains('psa-cf-match'));
    rec.el.classList.toggle('psa-cf-card-nomatch', isNoMatch);
    if (!isNoMatch) rec.el.classList.remove('psa-cf-reveal');
    rec.el.classList.toggle('psa-cf-card-norange', !hideBadge && b.classList.contains('psa-cf-norange'));
  }
}

export function renderAll() {
  recsById.forEach((recs) => recs.forEach(render));
  if (appState.onRenderAllExtra) appState.onRenderAllExtra();
}

export function mountBadges(recs) {
  // Phase 1: DOM queries and style reads only (avoids per-card forced layout).
  const plan = [];
  for (const rec of recs) {
    const stale = [];
    for (const n of rec.el.querySelectorAll('psa-cf-badge')) {
      if (n !== rec.badge) stale.push(n);
    }
    const media = rec.el.querySelector(MEDIA_SEL);
    const img = media ? null : rec.el.querySelector('img');
    const link = img && img.closest('a');
    const host = media || (link && rec.el.contains(link) && link.parentElement ? link.parentElement : img ? img.parentElement : rec.el);
    const needsRelative = getComputedStyle(host).position === 'static';
    plan.push({ rec, stale, host, needsRelative });
  }
  // Phase 2: DOM mutations and badge rendering.
  for (const { rec, stale, host, needsRelative } of plan) {
    // Remove any stale badges left over from cloned cards or saved DOM snapshots.
    for (const n of stale) n.remove();
    if (needsRelative) host.style.position = 'relative';
    const badge = document.createElement('psa-cf-badge'); // custom tag: eBay styles `.su-image > div` to fill the photo
    badge.className = 'psa-cf-badge';
    badge.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target.closest('a, .psa-cf-mkt-btn')) return; // cert link or action button handles its own click
      e.preventDefault();
      const entry = appState.cache[rec.itemId];
      if (rec.view === 'result' && entry && !entry.c.length && !entry.d && !inflight.has(rec.itemId)) {
        status.deepPaused = false;
        scannerHooks.enqueueDeep(rec.itemId, cardImageIds(rec.el), hintGrader(rec.title), allowedGradersFor(rec.title));
      } else if (rec.view === 'error') {
        if (entry && !entry.c.length && !entry.d) {
          status.deepPaused = false;
          scannerHooks.enqueueDeep(rec.itemId, cardImageIds(rec.el), hintGrader(rec.title), allowedGradersFor(rec.title));
        } else {
          rec.noImgTries = 0;
          scannerHooks.start(rec);
        }
      }
    });
    host.appendChild(badge);
    rec.badge = badge;
    render(rec);
  }
}

export function mountBadge(rec) {
  mountBadges([rec]);
}

// ---------------------------------------------------------------------------
// UI: floating button + settings panel
// ---------------------------------------------------------------------------
let fab = null;
let panel = null;
let ui = null;

export function applyAppearance() {
  const { settings } = appState;
  const n = Number(settings.badgeScale);
  const scale = Number.isFinite(n) ? Math.min(2.5, Math.max(0.75, n)) : 1.5;
  settings.badgeScale = scale;
  document.documentElement.style.setProperty('--psa-cf-scale', String(scale));
  if (ui && ui.scaleVal) ui.scaleVal.textContent = `${scale.toFixed(2).replace(/\.?0+$/, '')}×`;

  const rawBorder = settings.borderPx;
  const b = rawBorder == null ? 0 : Number(rawBorder);
  const borderPx = Number.isFinite(b) ? Math.min(10, Math.max(0, Math.round(b))) : 0;
  settings.borderPx = borderPx;
  document.documentElement.style.setProperty('--psa-cf-border', `${borderPx}px`);
  if (ui && ui.borderVal) ui.borderVal.textContent = borderPx === 0 ? '0px (off)' : `${borderPx}px`;
}

export function updatePanel() {
  if (!ui || !panel || panel.hidden) return;
  const { settings } = appState;
  const psaOn = !!(settings.graders && settings.graders.PSA);
  if (ui.rangeRow) ui.rangeRow.hidden = !psaOn;
  const inverted = psaOn && settings.min != null && settings.max != null && settings.min > settings.max;
  ui.rangeWarn.hidden = !inverted;
  if (inverted) ui.rangeWarn.textContent = 'Note: "PSA from" is greater than "PSA to", so nothing can match.';
  if (ui.centeringGuidesInput) ui.centeringGuidesInput.checked = !!settings.centeringGuides;
  ui.noticeEl.textContent = status.notice;
}

export function buildPanel() {
  const { settings } = appState;
  setUiCallbacks({ render, updatePanel });

  fab = el('button', { id: 'psa-cf-fab', type: 'button' }, 'PSA Certs');
  const minInput = el('input', { id: 'psa-cf-min', type: 'text', inputmode: 'numeric', placeholder: 'no minimum', autocomplete: 'off' });
  const maxInput = el('input', { id: 'psa-cf-max', type: 'text', inputmode: 'numeric', placeholder: 'no maximum', autocomplete: 'off' });
  const rangeRow = el(
    'div',
    { className: 'psa-cf-row' },
    el('div', null, el('label', { htmlFor: 'psa-cf-min' }, 'PSA from'), minInput),
    el('div', null, el('label', { htmlFor: 'psa-cf-max' }, 'PSA to'), maxInput),
  );
  const rangeWarn = el('div', { className: 'psa-cf-warn', hidden: true });
  const scaleVal = el('span', { className: 'psa-cf-scale-val' });
  const scaleInput = el('input', { id: 'psa-cf-scale', type: 'range', min: '0.75', max: '2.5', step: '0.05' });
  const borderVal = el('span', { className: 'psa-cf-scale-val' });
  const borderInput = el('input', { id: 'psa-cf-border', type: 'range', min: '0', max: '10', step: '1' });
  const englishOnlyInput = el('input', { id: 'psa-cf-enonly', type: 'checkbox' });
  const dimViewedInput = el('input', { id: 'psa-cf-dimviewed', type: 'checkbox' });
  const centeringGuidesInput = el('input', { id: 'psa-cf-centering', type: 'checkbox' });
  const noticeEl = el('div', { className: 'psa-cf-notice' });
  const closeBtn = el('button', { type: 'button', id: 'psa-cf-close' }, 'Close');

  const pillButtons = GRADERS.map((g) => {
    const btn = el('button', {
      type: 'button',
      className: 'psa-cf-pill',
      'aria-pressed': String(!!settings.graders[g.id]),
    }, g.label);
    btn.addEventListener('click', () => {
      const next = !appState.settings.graders[g.id];
      appState.settings.graders[g.id] = next;
      btn.setAttribute('aria-pressed', String(next));
      if (g.id === 'PSA') rangeRow.hidden = !next;
      saveSettings();
      if (next) {
        recsById.forEach((recs) => recs.forEach((rec) => {
          if (rec.view === 'excluded' && !excludedGrader(rec.title)) {
            rec.view = 'idle';
            scannerHooks.observeCard(rec.el);
          }
        }));
        scannerHooks.scanVisibleIdle();
      }
      renderAll();
      updatePanel();
    });
    return btn;
  });

  panel = el(
    'div',
    { id: 'psa-cf-panel', hidden: true },
    el('h2', null, 'Slab Toolkit'),
    el('label', null, 'Graders'),
    el('div', { className: 'psa-cf-pills' }, pillButtons),
    rangeRow,
    rangeWarn,
    el('label', { htmlFor: 'psa-cf-scale', className: 'psa-cf-scale-head' }, el('span', null, 'Badge size'), scaleVal),
    scaleInput,
    el('label', { htmlFor: 'psa-cf-border', className: 'psa-cf-scale-head' }, el('span', null, 'Border size'), borderVal),
    borderInput,
    el('label', { className: 'psa-cf-check' }, englishOnlyInput, el('span', null, 'English Only')),
    el('label', { className: 'psa-cf-check' }, dimViewedInput, el('span', null, 'Hide viewed')),
    el('label', {
      className: 'psa-cf-check',
      title: 'Show draggable centering guides on psacard.com/cert/* pages',
    }, centeringGuidesInput, el('span', null, 'PSA centering guides')),
    noticeEl,
    el('div', { className: 'psa-cf-buttons' }, closeBtn),
  );
  document.body.append(panel, fab);
  ui = {
    rangeRow,
    minInput,
    maxInput,
    rangeWarn,
    scaleInput,
    scaleVal,
    borderInput,
    borderVal,
    englishOnlyInput,
    dimViewedInput,
    centeringGuidesInput,
    noticeEl,
  };

  minInput.value = settings.min ?? '';
  maxInput.value = settings.max ?? '';
  rangeRow.hidden = !(settings.graders && settings.graders.PSA);
  applyAppearance();
  scaleInput.value = String(settings.badgeScale);
  borderInput.value = String(settings.borderPx);
  englishOnlyInput.checked = !!settings.englishOnly;
  dimViewedInput.checked = !!settings.dimViewed;
  centeringGuidesInput.checked = !!settings.centeringGuides;

  fab.addEventListener('click', () => { panel.hidden = !panel.hidden; updatePanel(); });
  closeBtn.addEventListener('click', () => { panel.hidden = true; });
  document.addEventListener('pointerdown', (e) => {
    if (panel.hidden) return;
    if (panel.contains(e.target) || fab.contains(e.target)) return;
    panel.hidden = true;
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) panel.hidden = true;
  });

  const onRange = () => {
    appState.settings.min = parseCert(minInput.value);
    appState.settings.max = parseCert(maxInput.value);
    saveSettings();
    renderAll();
    updatePanel();
  };
  minInput.addEventListener('input', onRange);
  maxInput.addEventListener('input', onRange);

  scaleInput.addEventListener('input', () => {
    appState.settings.badgeScale = Number(scaleInput.value);
    applyAppearance();
    saveSettings();
  });

  borderInput.addEventListener('input', () => {
    appState.settings.borderPx = Number(borderInput.value);
    applyAppearance();
    saveSettings();
  });

  englishOnlyInput.addEventListener('change', (e) => {
    appState.settings.englishOnly = e.target.checked;
    saveSettings();
    if (!appState.settings.englishOnly) {
      recsById.forEach((recs) => recs.forEach((rec) => {
        if (rec.view === 'nonEnglish') {
          rec.view = 'idle';
          scannerHooks.observeCard(rec.el);
        }
      }));
      scannerHooks.scanVisibleIdle();
    }
    renderAll();
  });

  dimViewedInput.addEventListener('change', (e) => {
    appState.settings.dimViewed = e.target.checked;
    saveSettings();
    renderAll();
  });

  centeringGuidesInput.addEventListener('change', (e) => {
    appState.settings.centeringGuides = e.target.checked;
    saveSettings();
  });
}

export function setupTouchReveal() {
  let timer = null;
  let revealed = null;
  let activeCard = null;
  let moved = false;
  let toggledByHold = false;
  let startX = 0;
  let startY = 0;
  const cancelTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
  const clearRevealed = () => {
    if (revealed) {
      revealed.classList.remove('psa-cf-reveal');
      revealed = null;
    }
  };
  const toggleCard = (card) => {
    if (revealed === card) {
      clearRevealed();
    } else {
      clearRevealed();
      card.classList.add('psa-cf-reveal');
      revealed = card;
    }
  };
  document.addEventListener('touchstart', (e) => {
    cancelTimer();
    activeCard = null;
    moved = false;
    toggledByHold = false;
    if (e.touches.length !== 1) return;
    if (e.target && e.target.closest && e.target.closest('.psa-cf-mkt-btn, #psa-cf-mkt-pop')) return;
    const card = e.target && e.target.closest && e.target.closest('.psa-cf-card-nomatch');
    if (revealed && revealed !== card) clearRevealed();
    if (!card) return;
    activeCard = card;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    timer = setTimeout(() => {
      timer = null;
      if (!moved && activeCard === card) {
        toggleCard(card);
        toggledByHold = true;
      }
    }, 400);
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!activeCard || e.touches.length !== 1) { moved = true; cancelTimer(); return; }
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (dx * dx + dy * dy > 100) { moved = true; cancelTimer(); } // >10px movement = scroll
  }, { passive: true });
  document.addEventListener('touchend', () => {
    cancelTimer();
    if (activeCard && !moved && !toggledByHold) toggleCard(activeCard);
    activeCard = null;
  }, { passive: true });
  document.addEventListener('touchcancel', () => {
    cancelTimer();
    activeCard = null;
    moved = true;
  }, { passive: true });
}
