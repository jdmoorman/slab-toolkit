/**
 * Option 1: Card Ladder `/collection` Cert CSV batch slab scanner integration.
 * Mounts a compact "Scan Slabs" button next to Card Ladder's `+` Add button on `/collection`,
 * opens the Shadow DOM slab scanner in `'collection'` mode, and hands off the generated
 * Card Ladder Cert CSV to Card Ladder's native Cert CSV upload modal via pure DOM automation.
 */
import { el } from '../ui/dom.js';
import { makeScanBarcodeIcon, openSlabScannerOverlay } from '../scanner/overlay.js';

export const COLLECTION_SCAN_BTN_ID = 'psa-cf-cl-collection-scan-btn';
export const CL_SCAN_STYLE_ID = 'psa-cf-cl-scan-style';

const CL_SCAN_BUTTON_CSS = `
.psa-cf-cl-scan-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;
  border:1px solid rgba(52,190,139,.45);background:rgba(52,190,139,.14);color:inherit;
  border-radius:8px;cursor:pointer;font:600 13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
  transition:background .12s ease,border-color .12s ease,color .12s ease;box-sizing:border-box;flex-shrink:0}
.psa-cf-cl-scan-btn:hover{background:rgba(52,190,139,.26);border-color:#34be8b}
.psa-cf-cl-scan-btn svg{width:16px;height:16px;color:#34be8b;flex-shrink:0;display:block}
.psa-cf-cl-scan-pill{height:34px;padding:0 10px;white-space:nowrap}
.psa-cf-cl-scan-pill:not(:last-child){margin-right:20px}
.psa-cf-cl-scan-icon{width:38px;height:38px;padding:0;border-radius:7px}
.psa-cf-cl-scan-icon:not(:last-child){margin-right:10px}
@media (max-width:599px){.psa-cf-cl-scan-pill{height:32px;padding:0 8px;font-size:12px;gap:4px}.psa-cf-cl-scan-pill:not(:last-child){margin-right:12px}}
`;

export function injectCardLadderScanCss(doc = document) {
  if (!doc || doc.getElementById(CL_SCAN_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = CL_SCAN_STYLE_ID;
  style.textContent = CL_SCAN_BUTTON_CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

export function isCollectionPath(pathname) {
  return /^\/collection(?:\/|$)/i.test(String(pathname || ''));
}

export function findCollectionAddButton(doc = document) {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  return doc.querySelector('.collection-view button.add-card, .collection-view .add-card');
}

export function findCertCsvOption(doc = document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const cards = doc.querySelectorAll('.cta-card, button, [role="button"]');
  for (const node of cards) {
    const heading = typeof node.querySelector === 'function' ? node.querySelector('h5, h4, h3') : null;
    if (heading && /^\s*Cert CSV\s*$/i.test(heading.textContent || '')) {
      return node;
    }
    if (/^\s*Cert CSV\s*$/i.test(node.textContent || '')) {
      return node;
    }
  }
  return null;
}

export function findCertCsvFileInput(doc = document) {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  return doc.querySelector('.file-upload input[type="file"][accept*=".csv"], input[type="file"][accept*=".csv"]');
}

function waitForElement(finder, timeoutMs = 3500, pollMs = 50) {
  const immediate = finder();
  if (immediate) return Promise.resolve(immediate);
  return new Promise((resolve) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const hit = finder();
      if (hit) {
        clearInterval(timer);
        resolve(hit);
      } else if (Date.now() - start >= timeoutMs) {
        clearInterval(timer);
        resolve(null);
      }
    }, pollMs);
  });
}

/**
 * Pure-DOM automation for Card Ladder `/collection`:
 *   Add Card button -> "Cert CSV" chooser card -> `<input type="file" accept=".csv">` injection.
 * Uses zero private Vue internals and throws a clear error if any modal element is missing.
 */
export async function automateCardLadderCertCsvUpload(csvText, opts = {}) {
  const doc = opts.document || document;
  const timeoutMs = opts.timeoutMs || 3500;
  const pollMs = opts.pollMs || 40;
  const filename = opts.filename || 'scanned-slabs.csv';

  if (!findCertCsvFileInput(doc) && !findCertCsvOption(doc)) {
    const addBtn = findCollectionAddButton(doc);
    if (!addBtn) {
      throw new Error('Could not find Card Ladder Add Card button on /collection.');
    }
    addBtn.click();
  }

  if (!findCertCsvFileInput(doc)) {
    const certCsvBtn = await waitForElement(() => findCertCsvOption(doc), timeoutMs, pollMs);
    if (!certCsvBtn) {
      throw new Error('Could not find Card Ladder "Cert CSV" option in the Add Card modal.');
    }
    certCsvBtn.click();
  }

  const fileInput = await waitForElement(() => findCertCsvFileInput(doc), timeoutMs, pollMs);
  if (!fileInput) {
    throw new Error('Could not find Card Ladder Cert CSV file upload input.');
  }

  const FileCtor = opts.File || globalThis.File;
  const DataTransferCtor = opts.DataTransfer || globalThis.DataTransfer;
  if (typeof FileCtor !== 'function' || typeof DataTransferCtor !== 'function') {
    throw new Error('This browser does not support programmatic File/DataTransfer CSV upload.');
  }

  const file = new FileCtor([csvText], filename, { type: 'text/csv' });
  const dt = new DataTransferCtor();
  dt.items.add(file);
  fileInput.files = dt.files;

  const EventCtor = opts.Event || globalThis.Event || ((type, init) => ({ type, ...init }));
  const changeEv = typeof EventCtor === 'function' ? new EventCtor('change', { bubbles: true }) : { type: 'change', bubbles: true };
  fileInput.dispatchEvent(changeEv);

  return { ok: true, filename, file, input: fileInput };
}

/**
 * Mount a route-aware "Scan Slabs" button on Card Ladder `/collection`.
 * Cleans up automatically when navigating away from `/collection` or on `pagehide`.
 */
export function mountCollectionScanner(opts = {}) {
  const openOverlay = opts.openOverlay || openSlabScannerOverlay;
  const automate = opts.automateUpload || automateCardLadderCertCsvUpload;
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
    if (!isCollectionPath(location.pathname)) {
      unmountButton();
      return;
    }
    const addBtn = findCollectionAddButton(document);
    if (!addBtn || !addBtn.parentNode) {
      if (btn && !btn.isConnected) btn = null;
      return;
    }
    if (btn && btn.isConnected && btn.parentNode === addBtn.parentNode) return;
    const existing = document.getElementById(COLLECTION_SCAN_BTN_ID);
    if (existing && existing !== btn) existing.remove();

    injectCardLadderScanCss(document);
    btn = el(
      'button',
      {
        id: COLLECTION_SCAN_BTN_ID,
        type: 'button',
        className: 'psa-cf-cl-scan-btn psa-cf-cl-scan-pill',
        title: 'Scan graded slabs to bulk import via Cert CSV',
        'aria-label': 'Scan Slabs',
      },
      makeScanBarcodeIcon(16),
      'Scan Slabs',
    );
    btn.addEventListener('click', () => {
      overlayHandle = openOverlay({
        mode: 'collection',
        onImport: async ({ csv }) => {
          await automate(csv, opts);
        },
        onClose: () => {
          overlayHandle = null;
        },
      });
    });
    addBtn.parentNode.insertBefore(btn, addBtn);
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
