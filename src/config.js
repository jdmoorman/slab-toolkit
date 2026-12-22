// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
export const ZXING_VERSION = '3.1.8';
export const ZXING_JS_URL = `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXING_VERSION}/dist/iife/reader/index.js`;
export const WASM_URL = `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXING_VERSION}/dist/reader/zxing_reader.wasm`;
export const WASM_SHA256 = '8451d7fe72f3d8e9ced56c7b6805e8bab88a0c218bfcd25c47c0a999e8188f3d';
export const STORE_PREFIX = 'psaCertFinder.';
export const CACHE_MAX = 4000; // listings remembered
export const VIEWED_MAX = 10000; // viewed listings remembered
export const NEG_TTL_MS = 7 * 24 * 3600 * 1000; // re-check "no cert found" listings after a week
export const MOBILE = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
export const IS_WATCHLIST = typeof location !== 'undefined' && /^\/(?:mye\/myebay\/(?:v2\/)?watchlist|myb\/WatchList)/i.test(location.pathname);
export const SCAN_CONCURRENCY = MOBILE ? 2 : 3; // parallel photo downloads/decodes
export const DEEP_GAP_MS = 1500; // pause between listing-page fetches (be polite to eBay)
export const MAX_DEEP_PHOTOS = 5; // extra photos to try per listing during deep scan
export const LOOKAHEAD_PX = 400; // start scanning cards slightly before they scroll into view
export const IMG_TIMEOUT_MS = 15000;
export const ITEM_TIMEOUT_MS = 20000;
export const WASM_TIMEOUT_MS = 30000;
export const WORKER_INIT_TIMEOUT_MS = 15000;
export const WORKER_JOB_TIMEOUT_MS = 45000;
export const MAX_NO_IMG_TRIES = 2;

export const ZX_OPTIONS = {
  formats: ['Code128', 'ITF', 'QRCode'], // PSA: Code128 (9-digit certs), ITF (older 8-digit), QR on slab backs
  tryHarder: true,
  tryRotate: false,
  tryInvert: false,
  tryDownscale: false,
  maxNumberOfSymbols: 8,
};

export const imgUrl = (id, ext = 'webp') => `https://i.ebayimg.com/images/g/${id}/s-l1600.${ext}`;
export const log = (...a) => console.debug('[Slab Toolkit]', ...a);
export const warn = (...a) => console.warn('[Slab Toolkit]', ...a);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Supported graders (add new graders here to extend the capsule toggle UI)
// ---------------------------------------------------------------------------
export const GRADERS = [
  {
    id: 'PSA',
    label: 'PSA',
    defaultOn: true,
    titleRe: /\bPSA\b/i,
    certUrl: (c) => `https://www.psacard.com/cert/${c}/psa`,
  },
  {
    id: 'TAG',
    label: 'TAG',
    defaultOn: false,
    titleRe: /\bTAG(?!\s+TEAM\b)(?:\s+POK[EÉ]MON)?\s*(?:10|[1-9](?:\.5)?|GEM|MINT|PRISTINE|GRADED|SLAB)\b/i,
    certUrl: (c) => `https://my.taggrading.com/card/${c}`,
  },
  {
    id: 'CGC',
    label: 'CGC',
    defaultOn: false,
    titleRe: /\bCGC\b/i,
    certUrl: (c) => `https://www.cgccards.com/certlookup/${c}/`,
  },
  {
    id: 'ACE',
    label: 'ACE',
    defaultOn: false,
    titleRe: /\bACE(?!\s+(?:SPEC|TRAINER)\b)(?:\s+(?:GRAD(?:ED|ING)|10|[1-9](?:\.5)?|GEM|MINT|PRISTINE|SLAB|NM|EX|LP)\b)|\bPOP\s*\d+\s+ACE\b/i,
    certUrl: (c) => `https://acegrading.com/cert/${c}`,
  },
];
export const GRADER_MAP = Object.fromEntries(GRADERS.map((g) => [g.id, g]));
export const DEFAULT_GRADERS = Object.fromEntries(GRADERS.map((g) => [g.id, g.defaultOn]));
export const ALL_GRADERS = Object.fromEntries(GRADERS.map((g) => [g.id, true]));
export const DEFAULT_SETTINGS = {
  min: null,
  max: null,
  badgeScale: 1.5,
  borderPx: 0,
  englishOnly: false,
  dimViewed: false,
  centeringGuides: false,
  graders: { ...DEFAULT_GRADERS },
};

// ---------------------------------------------------------------------------
// Cert number parsing
// ---------------------------------------------------------------------------
export const PSA_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{7,9})\b/gi;
export const PSA_CERT_SPEC_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{7,10})\b/gi;
export const TAG_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*([A-Z]\d{7})\b/gi;
export const CGC_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{10,12})\b/gi;
export const CGC_CERT_SPEC_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{8,12})\b/gi;
export const ACE_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{5,9})\b/gi;
export const PSA_CERT_URL_RE = /(?:^|psacard\.com\/)cert\/(\d{7,10})\b/i;
export const TAG_CERT_URL_RE = /taggrading\.com\/card\/([A-Z]\d{7})\b/i;
export const CGC_CERT_URL_RE = /cgc(?:cards|comics)\.com\/certlookup\/(\d{7,12})\b/i;
export const ACE_CERT_URL_RE = /acegrading\.com\/(?:cert|verify)\/(\d{5,9})\b/i;

/** A barcode payload -> { grader, cert } or null. */
export function parseBarcode(text, allowed) {
  if (!text) return null;
  const allowPsa = !allowed || allowed.PSA;
  const allowTag = !allowed || allowed.TAG;
  const allowCgc = !allowed || allowed.CGC;
  const allowAce = !allowed || allowed.ACE;
  if (allowTag) {
    const tagUrl = text.match(TAG_CERT_URL_RE);
    if (tagUrl) return { grader: 'TAG', cert: tagUrl[1].toUpperCase() };
  }
  if (allowCgc) {
    const cgcUrl = text.match(CGC_CERT_URL_RE);
    if (cgcUrl) return { grader: 'CGC', cert: cgcUrl[1] };
  }
  if (allowAce) {
    const aceUrl = text.match(ACE_CERT_URL_RE);
    if (aceUrl) return { grader: 'ACE', cert: aceUrl[1] };
  }
  if (allowPsa) {
    const psaUrl = text.match(PSA_CERT_URL_RE);
    if (psaUrl) return { grader: 'PSA', cert: psaUrl[1] };
  }
  const t = text.trim();
  if (allowCgc && /^\d{10,12}$/.test(t)) return { grader: 'CGC', cert: t };
  if (allowAce && !allowPsa && !allowCgc && /^\d{5,9}$/.test(t)) return { grader: 'ACE', cert: t };
  if (allowPsa && /^(?:[1-9]\d{8}|\d{7,8})$/.test(t)) return { grader: 'PSA', cert: t };
  return null;
}

/** Legacy helper returning just the cert string (kept for test harness compatibility). */
export function certFromBarcode(text) {
  const r = parseBarcode(text, ALL_GRADERS);
  return r ? r.cert : null;
}

/** Cert numbers explicitly labelled in free text ("Cert #12345678", "Certification Number: …"). */
export function certsFromLabelledText(text, allowed, explicitGrader = null) {
  const str = text || '';
  if (explicitGrader) {
    const out = new Set();
    if (explicitGrader === 'TAG') {
      for (const m of str.matchAll(TAG_CERT_LABEL_RE)) out.add(m[1].toUpperCase());
      for (const m of str.matchAll(new RegExp(TAG_CERT_URL_RE.source, 'gi'))) out.add(m[1].toUpperCase());
    } else if (explicitGrader === 'CGC') {
      for (const m of str.matchAll(new RegExp(CGC_CERT_URL_RE.source, 'gi'))) out.add(m[1]);
      for (const m of str.matchAll(CGC_CERT_SPEC_RE)) out.add(m[1]);
    } else if (explicitGrader === 'ACE') {
      for (const m of str.matchAll(new RegExp(ACE_CERT_URL_RE.source, 'gi'))) out.add(m[1]);
      for (const m of str.matchAll(ACE_CERT_LABEL_RE)) out.add(m[1]);
    } else if (explicitGrader === 'PSA') {
      for (const m of str.matchAll(new RegExp(PSA_CERT_URL_RE.source, 'gi'))) out.add(m[1]);
      for (const m of str.matchAll(PSA_CERT_SPEC_RE)) out.add(m[1]);
    }
    return out.size ? { g: explicitGrader, c: [...out] } : { g: null, c: [] };
  }
  if (!allowed || allowed.TAG) {
    const out = new Set();
    for (const m of str.matchAll(TAG_CERT_LABEL_RE)) out.add(m[1].toUpperCase());
    for (const m of str.matchAll(new RegExp(TAG_CERT_URL_RE.source, 'gi'))) out.add(m[1].toUpperCase());
    if (out.size) return { g: 'TAG', c: [...out] };
  }
  if (!allowed || allowed.CGC) {
    const out = new Set();
    for (const m of str.matchAll(new RegExp(CGC_CERT_URL_RE.source, 'gi'))) out.add(m[1]);
    const re = (!allowed || !allowed.PSA) ? CGC_CERT_SPEC_RE : CGC_CERT_LABEL_RE;
    for (const m of str.matchAll(re)) out.add(m[1]);
    if (out.size) return { g: 'CGC', c: [...out] };
  }
  if (!allowed || allowed.ACE) {
    const out = new Set();
    for (const m of str.matchAll(new RegExp(ACE_CERT_URL_RE.source, 'gi'))) out.add(m[1]);
    if (!allowed || (!allowed.PSA && !allowed.CGC)) {
      for (const m of str.matchAll(ACE_CERT_LABEL_RE)) out.add(m[1]);
    }
    if (out.size) return { g: 'ACE', c: [...out] };
  }
  if (!allowed || allowed.PSA) {
    const out = new Set();
    for (const m of str.matchAll(new RegExp(PSA_CERT_URL_RE.source, 'gi'))) out.add(m[1]);
    for (const m of str.matchAll(PSA_CERT_LABEL_RE)) out.add(m[1]);
    if (out.size) return { g: 'PSA', c: [...out] };
  }
  return { g: null, c: [] };
}

// ---------------------------------------------------------------------------
// eBay image ids
// ---------------------------------------------------------------------------
export const IMG_G_RE = /i\.ebayimg\.com\/(?:thumbs\/)?images\/g\/([A-Za-z0-9~_-]{6,})\/s-l\d+/g;
export const IMG_Z_RE = /i\.ebayimg\.com\/\d+\/s\/[A-Za-z0-9=_-]+\/z\/([A-Za-z0-9~_-]{6,})\//g;
export const HASH_G_RE = /[?&]hash=[^&#]*:g:([A-Za-z0-9~_-]{6,})(?:[&#]|$)/;

export function imageIdsIn(str) {
  const ids = [];
  for (const re of [IMG_G_RE, IMG_Z_RE]) {
    for (const m of (str || '').matchAll(re)) {
      if (!ids.includes(m[1])) ids.push(m[1]);
    }
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Title / language / cert range helpers
// ---------------------------------------------------------------------------
export const NON_ENGLISH_RE = /\b(chinese|dutch|french|german|indonesian|italian|japanese|jpn|jp|korean|polish|portuguese|russian|spanish|thai)\b/i;
export const UNSUPPORTED_GRADER_RE = /\b(BGS|BECKETT|SGC|CSG|ARS|HGA|PCG)\b/i;

export function nonEnglishLang(title) {
  const m = (title || '').match(NON_ENGLISH_RE);
  if (!m) return null;
  const w = m[1].toLowerCase();
  return w === 'jp' || w === 'jpn' ? 'Japanese' : w[0].toUpperCase() + w.slice(1);
}

export function matchedKnownGraders(title) {
  if (!title) return [];
  return GRADERS.filter((g) => g.titleRe.test(title)).map((g) => g.id);
}

export function parseCert(v) {
  const d = String(v || '').replace(/[^\d]/g, '');
  return d ? Number(d) : null;
}

// ---------------------------------------------------------------------------
// Formatting & Card Ladder URL builders
// ---------------------------------------------------------------------------
export function shortGraderName(name, id) {
  if (id === '275010' || /\bPSA\b|Professional\s+Sports\s+Authenticator/i.test(name || '')) return 'PSA';
  if (id === '275015' || /\bCGC\b|Certified\s+Guaranty\s+Company/i.test(name || '')) return 'CGC';
  if (id === '275013' || /\bBGS\b|Beckett/i.test(name || '')) return 'BGS';
  if (id === '275012' || /\bSGC\b|Sportscard\s+Guaranty/i.test(name || '')) return 'SGC';
  if (/\bTAG\b|Technical\s+Authentication/i.test(name || '')) return 'TAG';
  if (/\bACE\b/i.test(name || '')) return 'ACE';
  return (name || '').replace(/\s*\([^)]*\)/g, '').trim() || 'Graded';
}

export function fmtMoney(amount, currency = 'USD') {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const cur = String(currency || 'USD').toUpperCase();
  const rounded = Math.round(n);
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: cur,
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(rounded);
  } catch {
    return `$${rounded.toLocaleString('en-US')}`;
  }
}

export function fmtSoldDate(iso) {
  if (!iso) return '';
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dt = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function cleanCardQuery(rawTitle, grader, grade) {
  let q = String(rawTitle || '')
    .replace(/\b(?:PSA|CGC|BGS|SGC|TAG|ACE)\s*(?:10|[1-9](?:\.5)?)\b/gi, ' ')
    .replace(/\b(?:GEM\s*MINT|MINT|NM-?MT|EX-?MT|POP\s*\d+|CERT\s*#?\s*[A-Z]?\d+|ENGLISH|CARD|TCG|POK[EÉ]MON\s+TCG)\b/gi, ' ')
    .replace(/[^\w\s/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (grader && grade) q = `${q} ${grader} ${grade}`.trim();
  return q || String(rawTitle || '').trim();
}

export function cardLadderCertGrader(rawGrader) {
  const g = String(rawGrader || '').trim().toUpperCase();
  if (g === 'PSA') return 'psa';
  if (g === 'CGC' || g === 'CSG') return 'cgc';
  if (g === 'BGS' || g === 'BVG' || g === 'BECKETT') return 'beckett';
  if (g === 'SGC') return 'sgc';
  return null;
}

export function isValidCardLadderCert(clGrader, cert) {
  if (!clGrader || !cert) return false;
  if (clGrader === 'psa') return /^\d{8,9}$/.test(cert);
  if (clGrader === 'cgc') return /^\d+$/.test(cert);
  if (clGrader === 'beckett') return /^\d+$/.test(cert);
  if (clGrader === 'sgc') return /^[\d-]+$/.test(cert) && /\d/.test(cert);
  return false;
}

export function buildCardLadderTarget(ctx, ownGrader, clQuery) {
  const certs = Array.isArray(ctx && ctx.certs) ? ctx.certs : [];
  if (certs.length === 1) {
    const cert = String(certs[0] == null ? '' : certs[0]).trim();
    const slabGrader = (ctx && ctx.grader) || ownGrader || 'PSA';
    const clCertGrader = cardLadderCertGrader(slabGrader);
    if (isValidCardLadderCert(clCertGrader, cert)) {
      return {
        mode: 'cert',
        cert,
        grader: clCertGrader,
        displayGrader: String(slabGrader).trim().toUpperCase(),
        url: `https://app.cardladder.com/sales-history?cert=${encodeURIComponent(cert)}&grader=${clCertGrader}&psa_cf_profile=1`,
      };
    }
  }
  const q = String(clQuery || '').trim();
  return {
    mode: 'query',
    cert: null,
    grader: null,
    displayGrader: null,
    query: q,
    url: q ? `https://app.cardladder.com/sales-history?q=${encodeURIComponent(q)}` : 'https://app.cardladder.com/sales-history',
  };
}
