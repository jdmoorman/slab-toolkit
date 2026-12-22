/* global __FEATURE_CL_COLLECTION_SCANNER__, __FEATURE_CL_QUICK_COMPS__ */
import { isFeatureEnabled } from '../features.js';
import { mountCollectionScanner } from './collection-scanner.js';
import { mountQuickCompsScanner } from './quick-comps-scanner.js';

export function runCardLadderPage() {
  typeof __FEATURE_CL_COLLECTION_SCANNER__ !== 'undefined'
    && __FEATURE_CL_COLLECTION_SCANNER__
    && isFeatureEnabled('clCollectionScanner')
    && mountCollectionScanner();

  typeof __FEATURE_CL_QUICK_COMPS__ !== 'undefined'
    && __FEATURE_CL_QUICK_COMPS__
    && isFeatureEnabled('clQuickComps')
    && mountQuickCompsScanner();

  const CL_PENDING_KEY = 'psaCfPendingProfile';
  const CL_PENDING_TTL_MS = 25000;
  const isBailPath = () => /^\/(?:profiles|login|signup|forgot-password)\b/i.test(location.pathname);

  const hasUrlFlag = () => {
    const sp = new URLSearchParams(location.search);
    return sp.get('psa_cf_profile') === '1' || location.hash === '#psa-cf-profile';
  };

  const stripUrlFlag = () => {
    try {
      const u = new URL(location.href);
      let changed = false;
      if (u.searchParams.has('psa_cf_profile')) {
        u.searchParams.delete('psa_cf_profile');
        changed = true;
      }
      if (u.hash === '#psa-cf-profile') {
        u.hash = '';
        changed = true;
      }
      if (changed && typeof history !== 'undefined' && typeof history.replaceState === 'function') {
        history.replaceState(history.state, '', `${u.pathname}${u.search}${u.hash}`);
      }
    } catch (_) {}
  };

  const writePending = () => {
    try { sessionStorage.setItem(CL_PENDING_KEY, String(Date.now())); } catch (_) {}
  };

  const clearPending = () => {
    try { sessionStorage.removeItem(CL_PENDING_KEY); } catch (_) {}
  };

  const readPending = () => {
    try {
      const raw = sessionStorage.getItem(CL_PENDING_KEY);
      if (!raw) return false;
      const ts = Number(raw);
      if (Number.isFinite(ts) && ts > 0 && Date.now() - ts >= 0 && Date.now() - ts < CL_PENDING_TTL_MS) {
        return true;
      }
      sessionStorage.removeItem(CL_PENDING_KEY);
    } catch (_) {}
    return false;
  };

  if (isBailPath()) {
    clearPending();
    if (hasUrlFlag()) stripUrlFlag();
    return;
  }

  if (hasUrlFlag()) {
    writePending();
  } else if (!readPending()) {
    return;
  }

  const parseProfileIdFromSearch = () => {
    const filters = new URLSearchParams(location.search).get('filters') || '';
    for (const part of filters.split('|')) {
      if (part.startsWith('profileId:')) {
        const id = part.slice('profileId:'.length).trim();
        if (id) return id;
      }
    }
    return null;
  };

  const isLookupErrorVisible = () => {
    for (const node of document.querySelectorAll('.toasted')) {
      if (/no information with this cert|invalid cert/i.test(node.textContent || '')) return true;
    }
    return false;
  };

  const isBtnReady = (btn) => {
    if (!btn || !btn.isConnected || btn.disabled) return false;
    if (typeof btn.checkVisibility === 'function') {
      try {
        if (!btn.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } catch (_) {}
    }
    if (typeof getComputedStyle === 'function') {
      const cs = getComputedStyle(btn);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) return false;
    }
    return true;
  };

  let finished = false;
  let mo = null;
  let pollTimer = null;
  let timeoutTimer = null;
  let fallbackTimer = null;
  let profileIdSeenAt = 0;

  const consumeAndStrip = () => {
    clearPending();
    stripUrlFlag();
  };

  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (mo) { mo.disconnect(); mo = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
    window.removeEventListener('popstate', onRouteChange);
    window.removeEventListener('hashchange', onRouteChange);
    window.removeEventListener('pagehide', onPageHide);
  };

  const onPageHide = () => {
    if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
    cleanup();
  };

  const check = () => {
    if (finished) return;
    if (isBailPath() || !readPending() || isLookupErrorVisible()) {
      consumeAndStrip();
      cleanup();
      return;
    }
    const profileId = parseProfileIdFromSearch();
    if (!profileId) return;

    const popBtn = document.querySelector('button.pop-data-button, .pop-data-button');
    if (isBtnReady(popBtn)) {
      consumeAndStrip();
      cleanup();
      popBtn.click();
      fallbackTimer = setTimeout(() => {
        fallbackTimer = null;
        if (!/^\/profiles\//i.test(location.pathname)) {
          location.assign(`/profiles/${encodeURIComponent(profileId)}`);
        }
      }, 600);
      return;
    }

    if (!profileIdSeenAt) profileIdSeenAt = Date.now();
    if (Date.now() - profileIdSeenAt >= 1200) {
      consumeAndStrip();
      cleanup();
      location.assign(`/profiles/${encodeURIComponent(profileId)}`);
    }
  };

  const onRouteChange = () => check();

  if (typeof MutationObserver === 'function' && document.body) {
    mo = new MutationObserver(() => check());
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'disabled'],
    });
  }
  window.addEventListener('popstate', onRouteChange);
  window.addEventListener('hashchange', onRouteChange);
  window.addEventListener('pagehide', onPageHide);
  pollTimer = setInterval(check, 150);
  timeoutTimer = setTimeout(() => {
    consumeAndStrip();
    cleanup();
  }, CL_PENDING_TTL_MS);

  check();
}
