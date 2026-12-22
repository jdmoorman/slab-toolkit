import {
  ACE_CERT_URL_RE,
  CGC_CERT_URL_RE,
  GRADERS,
  PSA_CERT_URL_RE,
  TAG_CERT_URL_RE,
  cardLadderCertGrader,
  isValidCardLadderCert,
  parseBarcode,
} from '../config.js';

export {
  ACE_CERT_URL_RE,
  CGC_CERT_URL_RE,
  PSA_CERT_URL_RE,
  TAG_CERT_URL_RE,
  cardLadderCertGrader,
  isValidCardLadderCert,
  parseBarcode,
};

// ---------------------------------------------------------------------------
// Extended grader definitions for the live multi-slab scanner
// ---------------------------------------------------------------------------
export const EXTRA_SCANNER_GRADERS = [
  {
    id: 'BGS',
    label: 'BGS',
    defaultOn: true,
    titleRe: /\b(?:BGS|BVG|BECKETT)\b/i,
    certUrl: (c) => `https://www.beckett.com/grading/card-lookup?item_id=${encodeURIComponent(c)}&item_type=BGS`,
  },
  {
    id: 'SGC',
    label: 'SGC',
    defaultOn: true,
    titleRe: /\bSGC\b/i,
    certUrl: (c) => `https://gosgc.com/cert-code-lookup?cert=${encodeURIComponent(c)}`,
  },
];

export const SCANNER_GRADERS = /* @__PURE__ */ (() => [...GRADERS, ...EXTRA_SCANNER_GRADERS])();
export const SCANNER_GRADER_MAP = /* @__PURE__ */ (() => Object.fromEntries(SCANNER_GRADERS.map((g) => [g.id, g])))();
export const ALL_SCANNER_GRADERS = /* @__PURE__ */ (() => Object.fromEntries(SCANNER_GRADERS.map((g) => [g.id, true])))();

// Beckett BGS cert lookup URLs (query param `item_id=...` / `cert=...` or `/cert/...`)
export const BGS_CERT_URL_RE = /beckett\.com\/grading\/(?:(?:card-lookup|pop-report)[^\s]*?[?&](?:item_id|cert(?:_?num|id)?)=|cert\/)(\d{7,10})\b/i;

// SGC cert lookup URLs (`gosgc.com/cert-code-lookup...` or `sgccard.com/cert/...`)
export const SGC_CERT_URL_RE = /(?:go)?sgc(?:card)?\.com\/(?:cert-code-lookup|cert)(?:\/|\?[^\s]*?(?:cert|code|id)=)(\d{7}(?:-\d{1,4})?|\d{4,6}-\d{1,4})\b/i;

/**
 * Parse a live slab barcode or QR payload -> `{ grader, cert }` or `null`.
 *
 * Disambiguation rules across PSA, CGC, BGS, SGC, TAG, and ACE:
 * 1. Explicit cert URLs always take priority (BGS, SGC, TAG, CGC, ACE, PSA).
 * 2. Hyphenated numeric slab barcodes (`/^\d{4,7}-\d{1,4}$/`) map uniquely to SGC.
 * 3. 10-digit leading-zero barcodes (`/^0\d{9}$/`) map uniquely to BGS (preserving
 *    exact printed digits; CGC 10-digit certs start with 1–9).
 * 4. 7-digit bare numeric barcodes (`/^\d{7}$/`): map to SGC when SGC is allowed
 *    (modern PSA certs are 8–9 digits and Card Ladder requires 8–9 digits for PSA),
 *    falling back to PSA 7-digit certs via `parseBarcode` when SGC is disabled.
 * 5. PSA 8–9 digit (`/^\d{8}$/`, `/^[1-9]\d{8}$/`), CGC 10–12 digit (`/^[1-9]\d{9,11}$/`),
 *    and ACE-only 5–9 digit rules delegate directly to `parseBarcode` from `src/config.js`.
 * 6. Non-leading-zero 10-digit BGS certs match BGS when CGC is disabled, and 7–9 digit
 *    BGS certs match BGS only when PSA and SGC are disabled (preventing collisions with
 *    PSA 8–9 digit certs and narrow 1x PSA Code 128-C leading-zero misreads).
 */
export function parseScannerBarcode(rawText, format = '', allowedGraders = null) {
  if (!rawText) return null;
  const text = String(rawText);
  const allowPsa = !allowedGraders || Boolean(allowedGraders.PSA);
  const allowTag = !allowedGraders || Boolean(allowedGraders.TAG);
  const allowCgc = !allowedGraders || Boolean(allowedGraders.CGC);
  const allowAce = !allowedGraders || Boolean(allowedGraders.ACE);
  const allowBgs = !allowedGraders || Boolean(allowedGraders.BGS);
  const allowSgc = !allowedGraders || Boolean(allowedGraders.SGC);
  const normFormat = String(format || '').toLowerCase().replace(/[_-]/g, '');

  // 1. Explicit cert URLs (always unambiguous)
  if (allowBgs) {
    const bgsUrl = text.match(BGS_CERT_URL_RE);
    if (bgsUrl) return { grader: 'BGS', cert: bgsUrl[1] };
  }
  if (allowSgc) {
    const sgcUrl = text.match(SGC_CERT_URL_RE);
    if (sgcUrl) return { grader: 'SGC', cert: sgcUrl[1] };
  }

  const baseAllowed = { PSA: allowPsa, TAG: allowTag, CGC: allowCgc, ACE: allowAce };
  const t = text.trim();
  if (!t) return null;

  // Check TAG / CGC / ACE / PSA URLs via shared parseBarcode before bare-numeric heuristics
  if (/https?:\/\/|taggrading\.com|cgc(?:cards|comics)\.com|acegrading\.com|psacard\.com|cert\//i.test(t)) {
    return parseBarcode(t, baseAllowed);
  }

  // 2. SGC hyphenated numeric barcodes (e.g., 1234567-001 or 123456-01)
  if (allowSgc && /^\d{4,7}-\d{1,4}$/.test(t)) {
    return { grader: 'SGC', cert: t };
  }

  // 3. BGS 10-digit leading-zero barcodes (standard Beckett slab Code 128 / ITF / QR)
  const bgsFormatOk = !normFormat || normFormat === 'code128' || normFormat === 'itf' || normFormat === 'qrcode';
  if (allowBgs && bgsFormatOk && /^0\d{9}$/.test(t)) {
    return { grader: 'BGS', cert: t };
  }

  // 4. SGC 7-digit bare numeric barcodes (disambiguated cleanly from PSA 8-9 digit certs)
  if (allowSgc && /^\d{7}$/.test(t)) {
    return { grader: 'SGC', cert: t };
  }

  // 5. Shared PSA / CGC / ACE / TAG rules (prioritizes PSA 8-9 digit and CGC 10-12 digit)
  const baseHit = parseBarcode(t, baseAllowed);
  if (baseHit) return baseHit;

  // 6. BGS fallbacks when non-colliding graders are disabled
  if (allowBgs && bgsFormatOk) {
    if (!allowCgc && /^\d{10}$/.test(t)) return { grader: 'BGS', cert: t };
    if (!allowPsa && !allowSgc && /^\d{7,9}$/.test(t)) return { grader: 'BGS', cert: t };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Card Ladder Collection Cert CSV Builder (eqe schema)
// ---------------------------------------------------------------------------
export const CARD_LADDER_CSV_HEADERS = /* @__PURE__ */ Object.freeze([
  'Date Purchased',
  'Cert #',
  'Grader',
  'Investment',
  'Notes',
]);

const CL_CSV_GRADER_NAME = /* @__PURE__ */ Object.freeze({
  psa: 'PSA',
  cgc: 'CGC',
  beckett: 'Beckett',
  sgc: 'SGC',
});

/** Neutralize spreadsheet formula triggers (`=`, `+`, `-`, `@`, tab, CR) in untrusted text fields. */
export function sanitizeCsvTextCell(value) {
  if (value == null) return '';
  const str = String(value);
  if (!str) return '';
  if (/^[\t\r ]*[=+\-@]|^[\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/** Escape a single cell per RFC 4180. */
export function escapeCsvCell(value) {
  const str = value == null ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generate an RFC-4180 CSV matching Card Ladder Collection's Cert CSV import schema:
 *   `Date Purchased,Cert #,Grader,Investment,Notes`
 *
 * Supported graders map to Card Ladder values: `PSA`, `CGC`, `Beckett`, `SGC`.
 * Unsupported graders (such as `TAG` or `ACE`), invalid cert numbers, and duplicates
 * are cleanly reported in `skipped` rather than emitting rows that fail upload.
 */
export function buildCardLadderCertCsv(cards, opts = {}) {
  const list = Array.isArray(cards) ? cards : [];
  const lineEnding = opts.lineEnding || '\r\n';
  const dedupe = opts.dedupe !== false;
  const defaultDate = opts.datePurchased == null ? '' : String(opts.datePurchased).trim();
  const defaultInvestment = opts.investment == null ? '' : String(opts.investment).trim();
  const defaultNotes = opts.notes == null ? '' : String(opts.notes);

  const imported = [];
  const skipped = [];
  const seen = new Set();
  const lines = [CARD_LADDER_CSV_HEADERS.map(escapeCsvCell).join(',')];

  for (const card of list) {
    if (!card || typeof card !== 'object') {
      skipped.push({ card, grader: '', cert: '', reason: 'invalid_cert' });
      continue;
    }
    const rawGrader = String(card.grader || '').trim();
    const cert = String(card.cert == null ? '' : card.cert).trim();
    const clGrader = cardLadderCertGrader(rawGrader);
    if (!clGrader) {
      skipped.push({ card, grader: rawGrader.toUpperCase(), cert, reason: 'unsupported_grader' });
      continue;
    }
    if (!isValidCardLadderCert(clGrader, cert)) {
      skipped.push({ card, grader: rawGrader.toUpperCase(), cert, reason: 'invalid_cert' });
      continue;
    }
    const csvGrader = CL_CSV_GRADER_NAME[clGrader];
    const dedupeKey = `${csvGrader}:${cert}`;
    if (dedupe && seen.has(dedupeKey)) {
      skipped.push({ card, grader: rawGrader.toUpperCase(), cert, reason: 'duplicate' });
      continue;
    }
    seen.add(dedupeKey);

    const rawDate = card.datePurchased != null ? String(card.datePurchased).trim() : defaultDate;
    const rawInv = card.investment != null ? String(card.investment).trim() : defaultInvestment;
    const rawNotes = card.notes != null ? String(card.notes) : defaultNotes;

    const safeDate = sanitizeCsvTextCell(rawDate);
    const safeInv = /^\d+(?:\.\d+)?$/.test(rawInv) ? rawInv : sanitizeCsvTextCell(rawInv);
    const safeNotes = sanitizeCsvTextCell(rawNotes);

    lines.push([
      escapeCsvCell(safeDate),
      escapeCsvCell(cert),
      escapeCsvCell(csvGrader),
      escapeCsvCell(safeInv),
      escapeCsvCell(safeNotes),
    ].join(','));

    imported.push({
      cert,
      grader: rawGrader.toUpperCase(),
      csvGrader,
      datePurchased: safeDate,
      investment: safeInv,
      notes: safeNotes,
      card,
    });
  }

  return {
    csv: lines.join(lineEnding),
    imported,
    skipped,
  };
}
