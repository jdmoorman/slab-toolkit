/**
 * Option 2: Card Ladder `/sales-history` Quick Comps single-slab scanner integration.
 * Mounts a compact Scan icon button beside the `#` cert button in `.search-area`,
 * opens the Shadow DOM slab scanner in `'quick-comps'` mode, and navigates to Card Ladder's
 * cert lookup URL with `psa_cf_profile=1` so existing auto-Pop-Report navigation chains seamlessly.
 */
import { buildCardLadderTarget } from '../config.js';
import { el } from '../ui/dom.js';
import { makeScanBarcodeIcon, openSlabScannerOverlay } from '../scanner/overlay.js';
import { injectCardLadderScanCss } from './collection-scanner.js';

export const QUICK_COMPS_SCAN_BTN_ID = 'psa-cf-cl-quick-comps-btn';

export function isSalesHistoryPath(pathname) {
  return /^\/sales-history(?:\/|$)/i.test(String(pathname || ''));
}

export function findSalesHistorySearchArea(doc = document) {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  return doc.querySelector('.shared-filters .search-area, .search-area.search-area-filters, .search-area');
}

/** Build the Card Ladder cert lookup URL (with `psa_cf_profile=1`) reusing `buildCardLadderTarget`. */
export function buildQuickCompsUrl(grader, cert) {
  const cleanCert = String(cert == null ? '' : cert).trim();
  const cleanGrader = String(grader == null ? '' : grader).trim().toUpperCase();
  if (!cleanCert || !cleanGrader) return null;
  const target = buildCardLadderTarget({ certs: [cleanCert], grader: cleanGrader }, cleanGrader, '');
  return target && target.mode === 'cert' ? target.url : null;
}

/**
 * Mount a route-aware compact Scan icon button next to `.search-area` on `/sales-history`.
 * Cleans up automatically when leaving `/sales-history` or on `pagehide`.
 */
export function mountQuickCompsScanner(opts = {}) {
  const openOverlay = opts.openOverlay || openSlabScannerOverlay;
  const navigate = opts.navigate || ((url) => location.assign(url));
  let btn = null;
  let overlayHandle = null;
  let tornDown = false;
  let mo = null;

  function unmountButton() {
    if (btn && btn.parentNode) btn.remove();
    btn = null;
    if (overlayHandle) {
      overlayHandle.close();
      overlayHandle = null;
    }
  }

  function sync() {
    if (tornDown) return;
    if (!isSalesHistoryPath(location.pathname)) {
      unmountButton();
      return;
    }
    const searchArea = findSalesHistorySearchArea(document);
    if (!searchArea) {
      if (btn && !btn.isConnected) btn = null;
      return;
    }
    const mountParent = searchArea.parentNode;
    if (!mountParent) return;
    if (btn && btn.isConnected && btn.parentNode === mountParent) return;

    const existing = document.getElementById(QUICK_COMPS_SCAN_BTN_ID);
    if (existing && existing !== btn) existing.remove();

    injectCardLadderScanCss(document);
    btn = el(
      'button',
      {
        id: QUICK_COMPS_SCAN_BTN_ID,
        type: 'button',
        className: 'psa-cf-cl-scan-btn psa-cf-cl-scan-icon',
        title: 'Scan slab barcode or QR for quick comps',
        'aria-label': 'Scan slab for quick comps',
      },
      makeScanBarcodeIcon(18),
    );
    btn.addEventListener('click', () => {
      overlayHandle = openOverlay({
        mode: 'quick-comps',
        onSelect: ({ grader, cert }) => {
          overlayHandle = null;
          const url = buildQuickCompsUrl(grader, cert);
          if (url) navigate(url);
        },
        onClose: () => {
          overlayHandle = null;
        },
      });
    });

    if (searchArea.nextSibling) {
      mountParent.insertBefore(btn, searchArea.nextSibling);
    } else {
      mountParent.appendChild(btn);
    }
  }

  const onRoute = () => sync();
  const onPageHide = (ev) => {
    if (!ev || !ev.persisted) teardown();
  };

  function teardown() {
    if (tornDown) return;
    tornDown = true;
    unmountButton();
    if (mo) { mo.disconnect(); mo = null; }
    window.removeEventListener('popstate', onRoute);
    window.removeEventListener('hashchange', onRoute);
    window.removeEventListener('pageshow', onRoute);
    window.removeEventListener('pagehide', onPageHide);
  }

  const observeRoot = document.body || document.documentElement;
  if (typeof MutationObserver === 'function' && observeRoot) {
    mo = new MutationObserver(() => sync());
    mo.observe(observeRoot, { childList: true, subtree: true });
  }
  window.addEventListener('popstate', onRoute);
  window.addEventListener('hashchange', onRoute);
  window.addEventListener('pageshow', onRoute);
  window.addEventListener('pagehide', onPageHide);
  sync();

  return { sync, teardown };
}
