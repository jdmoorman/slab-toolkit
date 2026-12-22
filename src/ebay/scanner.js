import {
  IS_WATCHLIST,
  LOOKAHEAD_PX,
  MAX_DEEP_PHOTOS,
  MAX_NO_IMG_TRIES,
  MOBILE,
  certFromBarcode,
  certsFromLabelledText,
  log,
  nonEnglishLang,
  sleep,
  warn,
} from '../config.js';
import { injectCss } from '../ui/dom.js';
import {
  anchorToCard,
  appState,
  deepQueue,
  elToRec,
  flushCache,
  inflight,
  isFresh,
  loadCleanCache,
  loadCleanViewed,
  loadSettings,
  markViewed,
  recsById,
  scanQueue,
  setResult,
  setUiCallbacks,
  setView,
  status,
  store,
} from '../storage.js';
import {
  findLabel,
  getDecoder,
  getWorkerDecoder,
  grab,
  loadPhoto,
  scanPhoto,
  warmDecoder,
} from '../barcode/worker.js';
import {
  TITLE_SEL,
  allowedGradersFor,
  cardFor,
  cardImageIds,
  certsFromItemDoc,
  epidOfUrl,
  excludedGrader,
  fetchItemPage,
  galleryImageIds,
  graderFromItemDoc,
  hintGrader,
  isExplicitlyUngraded,
  isNearViewport,
  isOwnMutation,
  itemIdOf,
} from './dom.js';
import {
  buildPanel,
  mountBadges,
  render,
  setScannerHooks,
  setupTouchReveal,
  updatePanel,
} from './ui.js';

// ---------------------------------------------------------------------------
// Deep scan: the listing page (item specifics + other photos)
// ---------------------------------------------------------------------------
export async function deepScan(itemId, triedImgIds, hint = null, allowed = appState.settings.graders) {
  const html = await fetchItemPage(itemId);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const specGrader = graderFromItemDoc(doc, html);
  if (specGrader && specGrader.unsupported) return { g: null, c: [], s: null };
  const effectiveAllowed = specGrader && specGrader.known ? { [specGrader.known]: true } : allowed;
  const effectiveHint = (specGrader && specGrader.known) || hint;
  const fromText = certsFromItemDoc(doc, html, effectiveAllowed, specGrader);
  if (fromText.c.length) return { g: fromText.g, c: fromText.c, s: 'listing details' };
  if (!effectiveHint && isExplicitlyUngraded(doc)) return { g: null, c: [], s: null };
  if (specGrader && specGrader.known && !allowed[specGrader.known]) return { g: null, c: [], s: null };
  const tried = new Set(triedImgIds || []);
  const photos = galleryImageIds(doc).filter((id) => !tried.has(id)).slice(0, MAX_DEEP_PHOTOS);
  for (const photoId of photos) {
    const res = await scanPhoto(photoId, effectiveHint, effectiveAllowed);
    if (res.c.length) return { g: res.g, c: res.c, s: 'another listing photo' };
  }
  return { g: null, c: [], s: null };
}

// ---------------------------------------------------------------------------
// Lazy IntersectionObserver (avoids top-level browser dependency in tests)
// ---------------------------------------------------------------------------
let io = null;
function getIntersectionObserver() {
  if (!io) {
    io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        const rec = elToRec.get(e.target);
        if (rec && rec.el.isConnected) start(rec);
      }
    }, { rootMargin: `${LOOKAHEAD_PX}px 0px` });
  }
  return io;
}

// ---------------------------------------------------------------------------
// Per-listing workflow
// ---------------------------------------------------------------------------
export function enqueueDeep(itemId, triedImgIds, hint = null, allowed = appState.settings.graders) {
  if (inflight.has(itemId) || status.deepPaused) return;
  inflight.set(itemId, 'deep');
  setView(itemId, 'deepQueued');
  deepQueue.push(async () => {
    try {
      if (status.deepPaused) { setView(itemId, 'result'); return; }
      setView(itemId, 'deep');
      const cached = appState.cache[itemId];
      const tried = triedImgIds && triedImgIds.length
        ? triedImgIds
        : cached && cached.i
          ? [cached.i]
          : [];
      const r = await deepScan(itemId, tried, hint, allowed);
      setResult(itemId, { g: r.g, c: r.c, s: r.s, d: true });
    } catch (e) {
      if (e && e.botCheck) {
        status.deepPaused = true;
        status.notice = 'eBay asked for a verification check, so listing checks are paused. Open any listing normally to clear it, then reload this page.';
        warn('deep scan paused (bot check)', itemId, e);
        setView(itemId, 'result');
      } else if (e && (e.httpStatus === 404 || e.httpStatus === 410)) {
        warn('deep scan failed', itemId, e);
        setResult(itemId, { c: [], s: null, d: true, e: e.message });
      } else {
        // Transient network/timeout/5xx error: keep tappable to retry without poisoning the cache.
        warn('deep scan failed (transient)', itemId, e);
        setView(itemId, 'error', e && e.message ? e.message : 'listing check failed');
      }
    } finally {
      inflight.delete(itemId);
      updatePanel();
    }
  });
}

export async function scanMain(rec) {
  const { itemId } = rec;
  const allowed = allowedGradersFor(rec.title);
  const hint = hintGrader(rec.title);
  try {
    let imgIds = cardImageIds(rec.el);
    for (let i = 0; !imgIds.length && i < 3; i++) {
      await sleep(500);
      imgIds = cardImageIds(rec.el);
    }
    if (!imgIds.length) {
      inflight.delete(itemId);
      rec.noImgTries = (rec.noImgTries || 0) + 1;
      if (rec.noImgTries < MAX_NO_IMG_TRIES) {
        // Wait for a DOM mutation (e.g. lazy image load) instead of spinning IntersectionObserver.
        setView(itemId, 'waitingImg');
        return;
      }
      setResult(itemId, { g: null, c: [], s: null, i: null, d: false });
      enqueueDeep(itemId, [], hint, allowed);
      return;
    }

    setView(itemId, 'scanning');
    const tried = [];
    let found = { g: null, c: [] };
    let source = null;
    const toTry = imgIds.slice(0, MAX_DEEP_PHOTOS + 1);
    for (let i = 0; i < toTry.length; i++) {
      tried.push(toTry[i]);
      try {
        const res = await scanPhoto(toTry[i], hint, allowed);
        if (res.c.length) {
          found = res;
          source = i === 0 ? 'barcode in main photo' : 'another card photo';
          break;
        }
      } catch (e) {
        if (i === 0 && toTry.length === 1) throw e;
        log('card photo scan failed', itemId, toTry[i], e);
        if (i === toTry.length - 1 && !found.c.length) throw e;
      }
    }

    setResult(itemId, { g: found.g, c: found.c, s: source, i: imgIds[0], d: false });
    inflight.delete(itemId);
    if (!found.c.length) enqueueDeep(itemId, tried, hint, allowed);
  } catch (e) {
    inflight.delete(itemId);
    warn('scan failed', itemId, e);
    setView(itemId, 'error', e.message);
  }
}

export function start(rec) {
  const { itemId } = rec;
  const { settings, cache } = appState;
  const excl = excludedGrader(rec.title);
  if (excl) {
    rec.view = 'excluded';
    rec.msg = excl;
    render(rec);
    updatePanel();
    return;
  }
  const lang = !IS_WATCHLIST && settings.englishOnly ? nonEnglishLang(rec.title) : null;
  if (lang) {
    rec.view = 'nonEnglish';
    rec.msg = lang;
    render(rec);
    return;
  }
  const allowed = allowedGradersFor(rec.title);
  const imgIds = cardImageIds(rec.el);
  const imgId = imgIds[0] || null;
  const cached = cache[itemId];
  const cacheGraderMismatch = IS_WATCHLIST && cached && !cached.c.length && Object.keys(allowed).some((id) => allowed[id] && !settings.graders[id]);
  if (cached && isFresh(cached) && !cacheGraderMismatch && (!imgId || !cached.i || cached.i === imgId)) {
    rec.view = 'result';
    rec.msg = '';
    render(rec);
    if (!cached.c.length && !cached.d) enqueueDeep(itemId, imgIds, hintGrader(rec.title), allowed);
    return;
  }
  if (inflight.has(itemId)) {
    const active = (recsById.get(itemId) || []).find((r) => r !== rec && r.view !== 'idle');
    if (active) { rec.view = active.view; rec.msg = active.msg; render(rec); }
    return;
  }
  const fromTitle = certsFromLabelledText(rec.title, allowed);
  if (fromTitle.c.length) {
    setResult(itemId, { g: fromTitle.g, c: fromTitle.c, s: 'listing title', i: imgId });
    return;
  }
  inflight.set(itemId, 'scan');
  setView(itemId, 'queued');
  scanQueue.push(() => scanMain(rec));
}

export function scanVisibleIdle() {
  const toStartIdle = [];
  const toStartWaiting = [];
  let vw = 0;
  let vh = 0;
  let hasVp = false;
  recsById.forEach((recs) => {
    for (const rec of recs) {
      if (rec.view !== 'idle' && rec.view !== 'waitingImg') continue;
      if (!rec.el.isConnected) continue;
      if (rec.view === 'idle') {
        if (!hasVp) {
          vh = window.innerHeight || document.documentElement.clientHeight || 0;
          vw = window.innerWidth || document.documentElement.clientWidth || 0;
          hasVp = true;
        }
        if (isNearViewport(rec.el, vw, vh)) toStartIdle.push(rec);
      } else if (cardImageIds(rec.el).length) {
        toStartWaiting.push(rec);
      }
    }
  });
  if (!toStartIdle.length && !toStartWaiting.length) return;
  const observer = getIntersectionObserver();
  for (const rec of toStartIdle) {
    observer.unobserve(rec.el);
    start(rec);
  }
  for (const rec of toStartWaiting) start(rec);
}

export function pruneDisconnected() {
  const observer = getIntersectionObserver();
  recsById.forEach((recs, id) => {
    for (let i = recs.length - 1; i >= 0; i--) {
      if (!recs[i].el.isConnected) {
        observer.unobserve(recs[i].el);
        recs.splice(i, 1);
      }
    }
    if (!recs.length) recsById.delete(id);
  });
}

export function findCards() {
  pruneDisconnected();
  const observer = getIntersectionObserver();
  const toMount = [];
  // Re-attach badges that eBay wiped while hydrating/re-rendering a card.
  recsById.forEach((recs) => recs.forEach((rec) => {
    if (rec.el.isConnected && (!rec.badge || !rec.badge.isConnected)) toMount.push(rec);
  }));
  for (const a of document.querySelectorAll('a[href*="/itm/"]')) {
    const knownCard = anchorToCard.get(a);
    if (knownCard && knownCard.isConnected && elToRec.has(knownCard)) continue;
    const itemId = itemIdOf(a);
    if (!itemId || a.closest('[aria-hidden="true"], #psa-cf-panel, #psa-cf-mkt-pop')) continue;
    if (IS_WATCHLIST && a.closest('.carousel__container, .carousel__list, [class*="merch"], [data-testid*="merch"]')) continue;
    const card = cardFor(a, itemId);
    if (!card) continue;
    anchorToCard.set(a, card);
    if (elToRec.has(card)) continue;
    const titleEl = card.querySelector(TITLE_SEL);
    const rec = {
      el: card,
      itemId,
      epid: epidOfUrl(a.getAttribute('href')),
      title: (titleEl || a).textContent.trim(),
      view: 'idle',
      msg: '',
      noImgTries: 0,
    };
    elToRec.set(card, rec);
    if (!recsById.has(itemId)) recsById.set(itemId, []);
    recsById.get(itemId).push(rec);
    toMount.push(rec);
    observer.observe(card);
  }
  if (toMount.length) mountBadges(toMount);
  scanVisibleIdle();
  updatePanel();
}

export function setupViewedTracking() {
  const onNav = (e) => {
    if (e.type === 'auxclick' && e.button !== 1) return;
    const a = e.target && e.target.closest && e.target.closest('a[href*="/itm/"]');
    if (!a || a.closest('.psa-cf-badge, #psa-cf-panel, #psa-cf-mkt-pop')) return;
    const id = itemIdOf(a);
    if (id) markViewed(id);
  };
  document.addEventListener('click', onNav, true);
  document.addEventListener('auxclick', onNav, true);
  let syncInflight = false;
  let lastSyncAt = 0;
  const syncViewed = async () => {
    const now = Date.now();
    if (syncInflight || now - lastSyncAt < 300) return;
    syncInflight = true;
    lastSyncAt = now;
    try {
      const latest = loadCleanViewed(await store.get('viewed', {}));
      const changedIds = [];
      for (const [k, v] of Object.entries(latest)) {
        if (appState.viewed[k] !== v) {
          appState.viewed[k] = v;
          changedIds.push(k);
        }
      }
      if (changedIds.length && appState.settings.dimViewed) {
        for (const id of changedIds) {
          (recsById.get(id) || []).forEach(render);
        }
        if (appState.onRenderAllExtra) appState.onRenderAllExtra();
      }
    } finally {
      syncInflight = false;
    }
  };
  window.addEventListener('focus', syncViewed);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncViewed();
  });
}

export async function runSearchOrWatchlistPage() {
  setUiCallbacks({ render, updatePanel });
  setScannerHooks({
    start,
    enqueueDeep,
    observeCard: (elNode) => getIntersectionObserver().observe(elNode),
    scanVisibleIdle,
  });

  await loadSettings();
  appState.cache = loadCleanCache(await store.get('cache', {}));
  appState.viewed = loadCleanViewed(await store.get('viewed', {}));
  injectCss();
  buildPanel();
  if (!IS_WATCHLIST) setupTouchReveal();
  setupViewedTracking();
  findCards();

  // Non-starving throttle: continuous DOM churn during scrolling won't delay card detection forever.
  let findTimer = null;
  const scheduleFindCards = () => {
    if (findTimer) return;
    findTimer = setTimeout(() => { findTimer = null; findCards(); }, 250);
  };

  new MutationObserver((muts) => {
    if (muts.every(isOwnMutation)) return;
    scheduleFindCards();
  }).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-hidden', 'src', 'srcset', 'data-src', 'data-defer-load'],
  });

  // Passive scroll fallback catches cards whose IntersectionObserver was bypassed by hydration/layout shifts.
  let scrollTimer = null;
  const onScroll = () => {
    if (scrollTimer) return;
    scrollTimer = setTimeout(() => { scrollTimer = null; scanVisibleIdle(); }, 250);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('pagehide', flushCache);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushCache(); });

  warmDecoder(); // warm up the off-thread worker decoder while the first photos download
  window.__psaCertFinder = {
    get cache() { return appState.cache; },
    settings: () => appState.settings,
    status,
    recsById,
    _debug: { loadPhoto, findLabel, grab, getDecoder, getWorkerDecoder, certFromBarcode, cardImageIds, findCards },
  };
  log('started', { cards: recsById.size, mobile: MOBILE });
}
