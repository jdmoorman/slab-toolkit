/**
 * Pure-DOM automation helpers for Card Ladder `/collection` Cert CSV upload:
 *   Add Card button -> "Cert CSV" chooser card -> `<input type="file" accept=".csv">` injection.
 * Uses zero private Vue internals and throws a clear error if any modal element is missing.
 */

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
 * Pure-DOM automation for Card Ladder `/collection`:
 *   Add Card button -> "Cert CSV" chooser card -> `<input type="file" accept=".csv">` injection.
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
