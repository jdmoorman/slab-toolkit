/**
 * Pure-DOM automation helpers for Card Ladder `/collection` Cert CSV staging (Option B — Review first):
 *   Visible Add Card button -> visible "Cert CSV" chooser card -> visible Cert-mode
 *   `<input type="file" accept=".csv">` injection -> verify Card Ladder parsed `.output`
 *   and leave the modal open with the "Upload" button ready for user confirmation.
 *
 * Uses zero private Vue internals and walks ancestors to ignore Card Ladder's permanently
 * mounted `v-show` (`style="display: none;"`) closed modals.
 */

const CERT_MODE_RE = /Upload your Graded Certs|Upload Certs|PSA,\s*BGS,\s*SGC/i;
const OUTPUT_SUCCESS_RE = /successfully\s+read\s+in\s+(\d+)/i;
const OUTPUT_ERROR_RE = /missing\s+the\s+following\s+columns|missing\s+some\s+data|not\s+have\s+enough\s+rows|issue\s+with\s+row|error\s+reading\s+your\s+file/i;

export function isCollectionPath(pathname) {
  return /^\/collection(?:\/|$)/i.test(String(pathname || ''));
}

/**
 * Returns true only when `el` and every ancestor (including `.modal-backdrop` / `.modal`)
 * are connected and visibly rendered (not `hidden`, `display: none`, or `visibility: hidden`).
 */
export function isElementVisible(el) {
  if (!el || el.nodeType !== 1) return false;
  if ('isConnected' in el && el.isConnected === false) return false;
  let cur = el;
  while (cur && cur.nodeType === 1) {
    if (cur.hidden === true) return false;
    if (cur.style) {
      const disp = typeof cur.style.display === 'string' ? cur.style.display.trim().toLowerCase() : '';
      if (disp === 'none') return false;
      const vis = typeof cur.style.visibility === 'string' ? cur.style.visibility.trim().toLowerCase() : '';
      if (vis === 'hidden') return false;
    }
    if (typeof getComputedStyle === 'function') {
      try {
        const cs = getComputedStyle(cur);
        if (cs) {
          const disp = typeof cs.display === 'string' ? cs.display.trim().toLowerCase() : '';
          if (disp === 'none') return false;
          const vis = typeof cs.visibility === 'string' ? cs.visibility.trim().toLowerCase() : '';
          if (vis === 'hidden') return false;
        }
      } catch { /* ignore */ }
    }
    cur = cur.parentElement;
  }
  return true;
}

export function findCollectionAddButton(doc = document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  for (const sel of ['.collection-view button.add-card, .collection-view .add-card', 'button.add-card']) {
    const nodes = doc.querySelectorAll(sel);
    for (const node of nodes) {
      if (isElementVisible(node)) return node;
    }
  }
  return null;
}

export function findCertCsvOption(doc = document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const cards = doc.querySelectorAll('.cta-card, button, [role="button"]');
  for (const node of cards) {
    if (!isElementVisible(node)) continue;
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

function findUploadModalRoot(inputEl) {
  if (!inputEl) return null;
  if (typeof inputEl.closest === 'function') {
    const modal = inputEl.closest('.modal, .modal-backdrop, [role="dialog"]');
    if (modal) return modal;
    const uploadWrap = inputEl.closest('.file-upload');
    if (uploadWrap && uploadWrap.parentElement) return uploadWrap.parentElement;
  }
  return inputEl.parentElement || null;
}

/**
 * Confirms Card Ladder's upload modal is in **Cert CSV** mode (`isCertUpload === true`),
 * never regular Collection CSV mode ("Upload Collection" / "Upload your CSV").
 */
export function isCertUploadModal(modalRoot, inputEl = null) {
  const scopes = [];
  if (inputEl && typeof inputEl.closest === 'function') {
    const uploadWrap = inputEl.closest('.file-upload');
    if (uploadWrap) scopes.push(uploadWrap);
  }
  if (modalRoot) scopes.push(modalRoot);
  for (const scope of scopes) {
    const text = String(scope.textContent || '');
    if (CERT_MODE_RE.test(text)) return true;
  }
  return false;
}

export function findCertCsvFileInput(doc = document) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const inputs = doc.querySelectorAll('.file-upload input[type="file"][accept*=".csv"], input[type="file"][accept*=".csv"]');
  for (const input of inputs) {
    if (!isElementVisible(input)) continue;
    const modalRoot = findUploadModalRoot(input);
    if (isCertUploadModal(modalRoot, input)) return input;
  }
  return null;
}

function inspectUploadOutput(modalRoot, doc) {
  const scope = (modalRoot && isElementVisible(modalRoot)) ? modalRoot : doc;
  if (!scope || typeof scope.querySelectorAll !== 'function') return null;
  const loadingNodes = scope.querySelectorAll('.loading');
  for (const loader of loadingNodes) {
    if (isElementVisible(loader)) return null;
  }
  const outputs = scope.querySelectorAll('.output');
  for (const outEl of outputs) {
    if (!isElementVisible(outEl)) continue;
    const paragraphs = typeof outEl.querySelectorAll === 'function' ? outEl.querySelectorAll('p') : [];
    const pTexts = [];
    for (const p of paragraphs) {
      const t = String(p.textContent || '').trim();
      if (t) pTexts.push(t);
    }
    const text = pTexts.length ? pTexts.join(' ') : String(outEl.textContent || '').trim();
    if (!text) continue;

    if (OUTPUT_ERROR_RE.test(text)) {
      return { state: 'error', message: text, element: outEl };
    }
    const successMatch = text.match(OUTPUT_SUCCESS_RE);
    let hasUploadBtn = false;
    if (typeof outEl.querySelectorAll === 'function') {
      const btns = outEl.querySelectorAll('button');
      for (const b of btns) {
        if (isElementVisible(b) && /^\s*Upload\s*$/i.test(b.textContent || '')) {
          hasUploadBtn = true;
          break;
        }
      }
    }
    if (successMatch || hasUploadBtn) {
      return {
        state: 'ready',
        count: successMatch ? parseInt(successMatch[1], 10) : null,
        message: text,
        element: outEl,
      };
    }
    return { state: 'error', message: text, element: outEl };
  }
  return null;
}

export function waitForElement(finder, timeoutMs = 3500, pollMs = 50) {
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
 * Pure-DOM automation for Card Ladder `/collection` (Option B — Review first):
 *   Visible Add Card button -> visible "Cert CSV" option -> visible Cert-mode
 *   `<input type="file" accept=".csv">` injection -> verify `.output` confirmation,
 *   leaving the modal open with "Upload" ready for user confirmation.
 */
export async function automateCardLadderCertCsvUpload(csvText, opts = {}) {
  const doc = opts.document || document;
  const timeoutMs = opts.timeoutMs || 3500;
  const pollMs = opts.pollMs || 40;
  const filename = opts.filename || 'scanned-slabs.csv';

  // Step 1: Open Add Card modal if neither visible Cert CSV chooser nor visible Cert upload input is open
  if (!findCertCsvFileInput(doc) && !findCertCsvOption(doc)) {
    const addBtn = findCollectionAddButton(doc);
    if (!addBtn) {
      return { ok: false, error: 'Could not find visible Card Ladder Add Card button on /collection.' };
    }
    addBtn.click();
  }

  // Step 2: Click visible "Cert CSV" option to open CollectionUploadModal in Cert CSV mode (isCertUpload = true)
  if (!findCertCsvFileInput(doc)) {
    const certCsvBtn = await waitForElement(() => findCertCsvOption(doc), timeoutMs, pollMs);
    if (!certCsvBtn) {
      return { ok: false, error: 'Could not find visible Card Ladder "Cert CSV" option in the Add Card modal.' };
    }
    certCsvBtn.click();
  }

  // Step 3: Wait for visible file upload input inside an open Cert-mode upload modal
  const fileInput = await waitForElement(() => findCertCsvFileInput(doc), timeoutMs, pollMs);
  if (!fileInput) {
    return { ok: false, error: 'Could not find visible Card Ladder Cert CSV file upload input.' };
  }

  // Step 4: Inject File via DataTransfer and dispatch change
  const FileCtor = opts.File || globalThis.File;
  const DataTransferCtor = opts.DataTransfer || globalThis.DataTransfer;
  if (typeof FileCtor !== 'function' || typeof DataTransferCtor !== 'function') {
    return { ok: false, error: 'This browser does not support programmatic File/DataTransfer CSV upload.' };
  }

  const modalRoot = findUploadModalRoot(fileInput);
  try { fileInput.value = ''; } catch { /* some browsers disallow clearing value */ }

  const file = new FileCtor([csvText], filename, { type: 'text/csv' });
  const dt = new DataTransferCtor();
  dt.items.add(file);
  fileInput.files = dt.files;

  const EventCtor = opts.Event || globalThis.Event || ((type, init) => ({ type, ...init }));
  const changeEv = typeof EventCtor === 'function' ? new EventCtor('change', { bubbles: true }) : { type: 'change', bubbles: true };
  fileInput.dispatchEvent(changeEv);

  // Step 5 (Option B — Review first): Confirm Card Ladder parsed the CSV cleanly; NEVER click Upload!
  const parsed = await waitForElement(() => inspectUploadOutput(modalRoot, doc), timeoutMs, pollMs);
  if (!parsed) {
    return {
      ok: false,
      error: 'Timed out waiting for Card Ladder to parse the Cert CSV file.',
      filename,
      input: fileInput,
    };
  }
  if (parsed.state === 'error') {
    return {
      ok: false,
      error: parsed.message || 'Card Ladder rejected the Cert CSV file.',
      filename,
      input: fileInput,
    };
  }

  return {
    ok: true,
    staged: true,
    count: parsed.count,
    message: parsed.message,
    filename,
    file,
    input: fileInput,
  };
}
