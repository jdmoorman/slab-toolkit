import {
  ALL_GRADERS,
  GRADERS,
  MAX_DEEP_PHOTOS,
  MOBILE,
  certsFromLabelledText,
  log,
  matchedKnownGraders,
  sleep,
  warn,
} from '../config.js';
import { injectCss } from '../ui/dom.js';
import {
  appState,
  inRange,
  isFresh,
  loadCleanCache,
  loadSettings,
  markViewed,
  saveItemCacheEntry,
  store,
} from '../storage.js';
import { scanPhoto } from '../barcode/worker.js';
import { makeCardLadderButton, makeMarketButton } from '../market/popover.js';
import {
  certsFromItemDoc,
  epidOfUrl,
  findItemMediaHost,
  galleryImageIds,
  graderFromItemDoc,
  isExplicitlyUngraded,
  isOwnMutation,
} from './dom.js';
import { appendCertLinks, buildPanel } from './ui.js';

export async function runItemPage(itemId) {
  if (!itemId) return;
  markViewed(itemId);

  const titleEl = document.querySelector('h1.x-item-title__mainTitle, .x-item-title, h1');
  const pageTitle = ((titleEl && titleEl.textContent) || document.title || '').trim();
  const known = matchedKnownGraders(pageTitle);
  const specGrader = graderFromItemDoc(document);

  // Stay invisible on unrelated eBay listings without eagerly parsing the full cache JSON.
  let rawCacheVal;
  let hasRawCache = false;
  let docFound = null;
  const parseRawCache = (raw) => {
    if (raw === undefined || raw === null) return {};
    try {
      return typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch (e) {
      warn('storage read failed', e);
      return {};
    }
  };
  const isUnrelatedCandidate = !known.length && !(specGrader && specGrader.known);
  if (isUnrelatedCandidate) {
    const skipWithoutCache = !!(specGrader && specGrader.unsupported)
      || !(docFound = certsFromItemDoc(document, null, ALL_GRADERS, specGrader)).c.length;
    if (skipWithoutCache) {
      rawCacheVal = await store.getRaw('cache');
      hasRawCache = true;
      if (rawCacheVal === undefined || rawCacheVal === null) return;
      if (typeof rawCacheVal === 'string' && !rawCacheVal.includes(`"${itemId}"`)) return;
    }
  }

  const [rawCache] = await Promise.all([
    hasRawCache ? Promise.resolve(parseRawCache(rawCacheVal)) : store.get('cache', {}),
    loadSettings(),
  ]);
  appState.cache = loadCleanCache(rawCache);
  window.__psaCertFinder = {
    get cache() { return appState.cache; },
    settings: () => appState.settings,
    itemId,
  };

  const cached = appState.cache[itemId];

  // Stay invisible on unrelated eBay listings (non-cards, unsupported graders) unless already cached or cert is in details.
  if (specGrader && specGrader.unsupported && !known.length && !cached) return;

  let allowed;
  let hint = null;
  if (specGrader && specGrader.known) {
    allowed = { [specGrader.known]: true };
    hint = specGrader.known;
  } else if (known.length) {
    allowed = Object.fromEntries(known.map((id) => [id, true]));
    hint = known.length === 1 ? known[0] : null;
  } else {
    allowed = GRADERS.some((g) => appState.settings.graders[g.id]) ? appState.settings.graders : ALL_GRADERS;
  }

  if (!cached && !known.length && !(specGrader && specGrader.known)) {
    if (!docFound) docFound = certsFromItemDoc(document, null, ALL_GRADERS, specGrader);
    if (!docFound.c.length) return;
  }

  injectCss();
  buildPanel();

  const badge = document.createElement('psa-cf-badge');
  badge.className = 'psa-cf-badge';
  const isItemBelow = () => MOBILE || window.innerWidth <= 768;
  const mountItemBadge = () => {
    const host = findItemMediaHost();
    if (!host) return false;
    if (isItemBelow()) {
      if (badge.previousElementSibling !== host) host.insertAdjacentElement('afterend', badge);
    } else {
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
      if (badge.parentElement !== host) host.appendChild(badge);
    }
    return true;
  };
  mountItemBadge();

  // Re-attach if eBay hydrates/replaces the listing photo viewer.
  new MutationObserver((muts) => {
    if (badge.isConnected) return;
    if (muts.every(isOwnMutation)) return;
    mountItemBadge();
  }).observe(document.body, { childList: true, subtree: true });

  let itemState = 'scanning';
  let currentEntry = null;
  let currentErr = '';
  let currentProgress = '';
  const renderItemBadge = (state = itemState, entry = currentEntry, errMsg = currentErr, progress = currentProgress) => {
    itemState = state;
    currentEntry = entry;
    currentErr = errMsg;
    currentProgress = progress;
    if (!badge.isConnected) mountItemBadge();
    let cls = '';
    let title = '';
    const nodes = [];
    if (state === 'scanning') {
      nodes.push(progress ? `Reading cert (${progress})…` : 'Reading cert…');
    } else if (state === 'error') {
      cls = 'psa-cf-error psa-cf-tap';
      nodes.push('Error · tap to retry');
      title = errMsg;
    } else if (entry && entry.c.length) {
      const entryGrader = entry.g || 'PSA';
      if (entryGrader !== 'PSA') {
        const hasRange = appState.settings.min != null || appState.settings.max != null;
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
    } else {
      cls = 'psa-cf-none';
      nodes.push('No cert found');
      title = 'No readable barcode/QR in the photos and no cert number in the listing details.';
    }
    if (state === 'result') {
      const mktCtx = {
        itemId,
        epid: epidOfUrl(location.href),
        title: pageTitle,
        grader: entry && entry.c.length ? (entry.g || 'PSA') : (specGrader && specGrader.known) || hint || null,
        certs: entry && entry.c.length ? entry.c : [],
      };
      nodes.push(makeMarketButton(mktCtx), makeCardLadderButton(mktCtx));
    }
    const belowCls = isItemBelow() ? ' psa-cf-item-below' : '';
    badge.className = cls ? `psa-cf-badge ${cls}${belowCls}` : `psa-cf-badge${belowCls}`;
    badge.title = title;
    badge.replaceChildren(...nodes.map((n) => (typeof n === 'string' ? document.createTextNode(n) : n)));
  };
  appState.onRenderAllExtra = () => renderItemBadge();

  const runScan = async () => {
    renderItemBadge('scanning', null, '', '');
    try {
      // 1. Instant local checks (0 network requests): title and already-loaded listing DOM.
      const fromTitle = certsFromLabelledText(pageTitle, allowed);
      if (fromTitle.c.length) {
        const entry = { g: fromTitle.g, c: fromTitle.c, s: 'listing title', i: (cached && cached.i) || null, d: true, t: Date.now() };
        await saveItemCacheEntry(itemId, entry);
        renderItemBadge('result', entry, '', '');
        return;
      }
      const fromDoc = docFound || certsFromItemDoc(document, null, allowed, specGrader);
      docFound = null;
      if (fromDoc.c.length) {
        const entry = { g: fromDoc.g, c: fromDoc.c, s: 'listing details', i: (cached && cached.i) || null, d: true, t: Date.now() };
        await saveItemCacheEntry(itemId, entry);
        renderItemBadge('result', entry, '', '');
        return;
      }
      if (!known.length && !(specGrader && specGrader.known) && isExplicitlyUngraded(document)) {
        const entry = { g: null, c: [], s: null, i: (cached && cached.i) || null, d: true, t: Date.now() };
        await saveItemCacheEntry(itemId, entry);
        renderItemBadge('result', entry, '', '');
        return;
      }

      // 2. Scan the listing's own gallery photos.
      let galleryIds = galleryImageIds(document);
      if (!galleryIds.length) {
        await sleep(500);
        galleryIds = galleryImageIds(document);
      }
      const canSkipFirst = cached && isFresh(cached) && cached.i && (!known.length || known.every((id) => appState.settings.graders[id]));
      const toScan = (canSkipFirst ? galleryIds.filter((id) => id !== cached.i) : galleryIds).slice(0, MAX_DEEP_PHOTOS + 1);
      let found = { g: null, c: [] };
      let source = null;
      let lastErr = null;
      for (let i = 0; i < toScan.length; i++) {
        if (toScan.length > 1) renderItemBadge('scanning', null, '', `${i + 1}/${toScan.length}`);
        try {
          const res = await scanPhoto(toScan[i], hint, allowed);
          if (res.c.length) {
            found = res;
            source = i === 0 && !canSkipFirst ? 'barcode in main photo' : 'another listing photo';
            break;
          }
        } catch (e) {
          lastErr = e;
          log('item photo scan failed', itemId, toScan[i], e);
        }
      }
      if (!found.c.length && lastErr && toScan.length === 1) throw lastErr;
      const entry = { g: found.g, c: found.c, s: source, i: galleryIds[0] || (cached && cached.i) || null, d: true, t: Date.now() };
      await saveItemCacheEntry(itemId, entry);
      renderItemBadge('result', entry, '', '');
    } catch (e) {
      warn('item page scan failed', itemId, e);
      renderItemBadge('error', null, e && e.message ? e.message : 'scan failed', '');
    }
  };

  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target.closest('a, .psa-cf-mkt-btn')) return;
    e.preventDefault();
    if (itemState === 'error') runScan();
  });

  const cacheGraderConflict = !!(specGrader && specGrader.known && cached && cached.c.length && (cached.g || 'PSA') !== specGrader.known);
  if (cached && isFresh(cached) && !cacheGraderConflict && (cached.c.length > 0 || cached.d)) {
    renderItemBadge('result', cached);
    return;
  }
  await runScan();
}
