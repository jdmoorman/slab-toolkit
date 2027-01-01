/**
 * Card Ladder in-page Shadow DOM Slab Scanner Workspace.
 *
 * Mounts centered inside `<section id="content">` (keeping Card Ladder's sidebar & header
 * live), streams 4K->1080p rear camera scans, enriches each slab live via
 * `httpcertlookup` -> `httpprofile`, and lets the user stop the camera to review rows,
 * inspect per-grade Pop Reports, export CSV, or stage cards in Card Ladder's Cert CSV modal.
 */
import { el, svgEl } from '../ui/dom.js';
import {
  ALL_SCANNER_GRADERS,
  SCANNER_GRADER_MAP,
  buildCardLadderCertCsv,
  cardLadderCertGrader,
  isValidCardLadderCert,
} from './graders.js';
import { LIVE_TARGET_ROI, createMultiSlabWorkerBridge, getLiveTargetRoi, measureHorizSharpness } from './multi-slab.js';
import { SCANNER_WORKSPACE_CSS } from './overlay-styles.js';
import { isPsaCertScanUrl, lookupCardLadderSlab } from '../cardladder/api.js';
import {
  analyzePsaCenteringUrl,
  formatCompactRatio,
  openCenteringLightbox as openPsaCenteringLightbox,
} from '../psa/centering-inspector.js';

export const WORKSPACE_HOST_ID = 'psa-cf-cl-scanner-workspace';

const CAMERA_CONSTRAINTS_LADDER = [
  { video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false },
  { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
  { video: { facingMode: { ideal: 'environment' } }, audio: false },
  { video: true, audio: false },
];

const LOOKUP_CONCURRENCY = 3;

function makeIcon(paths, size = 18) {
  return svgEl(
    'svg',
    {
      viewBox: '0 0 24 24',
      width: String(size),
      height: String(size),
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    },
    ...paths.map(([tag, attrs]) => svgEl(tag, attrs)),
  );
}

export function makeScanBarcodeIcon(size = 18) {
  return makeIcon([
    ['path', { d: 'M3 7V5a2 2 0 0 1 2-2h2' }],
    ['path', { d: 'M17 3h2a2 2 0 0 1 2 2v2' }],
    ['path', { d: 'M21 17v2a2 2 0 0 1-2 2h-2' }],
    ['path', { d: 'M7 21H5a2 2 0 0 1-2-2v-2' }],
    ['path', { d: 'M8 7v10' }],
    ['path', { d: 'M12 7v10' }],
    ['path', { d: 'M16 7v10' }],
  ], size);
}

function makeCameraIcon() {
  return makeIcon([
    ['path', { d: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z' }],
    ['circle', { cx: '12', cy: '13', r: '3' }],
  ], 16);
}

function makeStopIcon() {
  return makeIcon([
    ['rect', { x: '6', y: '6', width: '12', height: '12', rx: '2' }],
  ], 15);
}

function makeSaveIcon() {
  return makeIcon([
    ['path', { d: 'M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z' }],
    ['path', { d: 'M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7' }],
    ['path', { d: 'M7 3v4a1 1 0 0 0 1 1h7' }],
  ], 15);
}

function makeDownloadIcon() {
  return makeIcon([
    ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
    ['polyline', { points: '7 10 12 15 17 10' }],
    ['line', { x1: '12', x2: '12', y1: '15', y2: '3' }],
  ], 15);
}

function makeExternalIcon() {
  return makeIcon([
    ['path', { d: 'M15 3h6v6' }],
    ['path', { d: 'M10 14 21 3' }],
    ['path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }],
  ], 14);
}

function makeChevronIcon() {
  return makeIcon([
    ['polyline', { points: '6 9 12 15 18 9' }],
  ], 16);
}

function makeCloseIcon(size = 16) {
  return makeIcon([
    ['path', { d: 'M18 6 6 18' }],
    ['path', { d: 'm6 6 12 12' }],
  ], size);
}

function makeFlashlightIcon() {
  return makeIcon([
    ['path', { d: 'M18 6c0 2-2 2-2 4v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V10c0-2-2-2-2-4V2h12z' }],
    ['line', { x1: '6', x2: '18', y1: '6', y2: '6' }],
    ['line', { x1: '12', x2: '12', y1: '12', y2: '12' }],
  ], 15);
}

function makeSettingsIcon() {
  return makeIcon([
    ['path', { d: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z' }],
    ['circle', { cx: '12', cy: '12', r: '3' }],
  ], 15);
}

const SCANNER_SETTINGS_KEY = 'psa_cf_cl_scanner_settings_v1';
const DEFAULT_PSA_GRADES = [10, 9, 8];

function normalizeScannerSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawGrades = Array.isArray(src.psaGrades) ? src.psaGrades : DEFAULT_PSA_GRADES;
  const unique = new Set();
  for (const g of rawGrades) {
    const n = Number(g);
    if (Number.isInteger(n) && n >= 1 && n <= 10) unique.add(n);
  }
  return {
    psaGrades: [...unique].sort((a, b) => b - a),
    showBackFirst: Boolean(src.showBackFirst),
    centeringEnabled: src.centeringEnabled == null ? true : Boolean(src.centeringEnabled),
  };
}

export const SCANNER_ITEMS_KEY = 'psa_cf_cl_scanner_items_v1';

function serializeGradeList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const g of list) {
    if (!g || typeof g !== 'object') continue;
    out.push({
      grade: g.grade != null ? g.grade : null,
      label: g.label != null ? g.label : null,
      rank: g.rank != null ? g.rank : null,
      clValue: g.clValue != null ? g.clValue : null,
      lastSold: g.lastSold != null ? g.lastSold : null,
      lastSoldDate: g.lastSoldDate != null ? g.lastSoldDate : null,
      pop: g.pop != null ? g.pop : null,
    });
  }
  return out;
}

function serializeCenteringSide(side) {
  if (!side || typeof side !== 'object') return null;
  return {
    slab: side.slab || null,
    initialLines: side.initialLines || null,
    lines: side.lines || null,
    metrics: side.metrics || null,
    adjusted: Boolean(side.adjusted),
    note: side.note || null,
    width: Number.isFinite(Number(side.width)) ? Number(side.width) : null,
    height: Number.isFinite(Number(side.height)) ? Number(side.height) : null,
  };
}

function serializeItemDetails(d) {
  if (!d || typeof d !== 'object') return null;
  return {
    ok: Boolean(d.ok),
    grader: d.grader != null ? d.grader : null,
    cert: d.cert != null ? d.cert : null,
    cardName: d.cardName != null ? d.cardName : null,
    cardSet: d.cardSet != null ? d.cardSet : null,
    label: d.label != null ? d.label : null,
    grade: d.grade != null ? d.grade : null,
    gradeLabel: d.gradeLabel != null ? d.gradeLabel : null,
    clValue: d.clValue != null ? d.clValue : null,
    lastSold: d.lastSold != null ? d.lastSold : null,
    lastSoldDate: d.lastSoldDate != null ? d.lastSoldDate : null,
    pop: d.pop != null ? d.pop : null,
    totalPopulation: d.totalPopulation != null ? d.totalPopulation : null,
    totalGems: d.totalGems != null ? d.totalGems : null,
    gemRate: d.gemRate != null ? d.gemRate : null,
    imageUrl: d.imageUrl != null ? d.imageUrl : null,
    certFrontImageUrl: d.certFrontImageUrl != null ? d.certFrontImageUrl : null,
    certBackImageUrl: d.certBackImageUrl != null ? d.certBackImageUrl : null,
    profileId: d.profileId != null ? d.profileId : null,
    keyGrades: serializeGradeList(d.keyGrades),
    allGrades: serializeGradeList(d.allGrades),
    clGrader: d.clGrader != null ? d.clGrader : null,
    qualifierType: d.qualifierType != null ? d.qualifierType : null,
    autographGrade: d.autographGrade != null ? d.autographGrade : null,
    popType: d.popType != null ? d.popType : null,
    reason: d.reason != null ? d.reason : null,
    error: d.error != null ? d.error : null,
  };
}

export function serializeCachedScannerItem(item) {
  if (!item || !item.grader || !item.cert) return null;
  const grader = String(item.grader).trim().toUpperCase();
  const cert = String(item.cert).trim();
  if (!grader || !cert) return null;
  const key = item.key ? String(item.key) : `${grader}:${cert}`;
  const ctr = item.centering && typeof item.centering === 'object' ? item.centering : null;
  const ctrStatus = ctr ? (ctr.status === 'pending' ? 'none' : (ctr.status || 'none')) : null;
  return {
    key,
    grader,
    cert,
    importable: Boolean(item.importable),
    clGrader: item.clGrader != null ? item.clGrader : null,
    certUrl: item.certUrl != null ? item.certUrl : null,
    format: item.format != null ? item.format : null,
    source: item.source != null ? item.source : null,
    status: item.status || (item.importable ? 'loading' : 'unsupported'),
    details: serializeItemDetails(item.details),
    ...(ctr
      ? {
          centering: {
            status: ctrStatus,
            front: serializeCenteringSide(ctr.front),
            back: serializeCenteringSide(ctr.back),
          },
        }
      : {}),
  };
}

function normalizeRestoredItem(raw) {
  if (!raw || !raw.grader || !raw.cert) return null;
  const grader = String(raw.grader).trim().toUpperCase();
  const cert = String(raw.cert).trim();
  if (!grader || !cert) return null;
  const key = `${grader}:${cert}`;
  const support = checkCardLadderSupport(grader, cert);
  const importable = raw.importable !== undefined ? Boolean(raw.importable) : support.ok;
  const details = serializeItemDetails(raw.details);
  const rawStatus = typeof raw.status === 'string' ? raw.status : (importable ? 'loading' : 'unsupported');
  const status = importable && (rawStatus === 'pending' || rawStatus === 'loading' || !details)
    ? 'loading'
    : (importable ? rawStatus : 'unsupported');
  const ctr = raw.centering && typeof raw.centering === 'object'
    ? {
        status: raw.centering.status === 'pending' ? 'none' : (raw.centering.status || 'none'),
        front: serializeCenteringSide(raw.centering.front),
        back: serializeCenteringSide(raw.centering.back),
      }
    : null;
  return {
    key,
    grader,
    cert,
    importable,
    clGrader: raw.clGrader != null ? raw.clGrader : support.clGrader,
    certUrl: raw.certUrl != null ? raw.certUrl : null,
    format: raw.format != null ? raw.format : null,
    source: raw.source != null ? raw.source : null,
    status,
    details,
    ...(ctr ? { centering: ctr } : {}),
  };
}

export function loadCachedScannerItems() {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') return [];
    const raw = localStorage.getItem(SCANNER_ITEMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeRestoredItem).filter(Boolean);
  } catch {
    return [];
  }
}

export function saveCachedScannerItems(items) {
  const list = Array.isArray(items) ? items.map(serializeCachedScannerItem).filter(Boolean) : [];
  try {
    if (typeof localStorage === 'undefined') return;
    if (list.length === 0) {
      if (typeof localStorage.removeItem === 'function') {
        localStorage.removeItem(SCANNER_ITEMS_KEY);
      } else if (typeof localStorage.setItem === 'function') {
        localStorage.setItem(SCANNER_ITEMS_KEY, '[]');
      }
      return;
    }
    if (typeof localStorage.setItem === 'function') {
      localStorage.setItem(SCANNER_ITEMS_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore storage quota or restricted storage errors
  }
}

/** Returns `{ ok, clGrader }` indicating whether Card Ladder accepts this grader + cert format. */
export function checkCardLadderSupport(grader, cert) {
  const clGrader = cardLadderCertGrader(grader);
  if (!clGrader) return { ok: false, clGrader: null };
  return { ok: isValidCardLadderCert(clGrader, String(cert || '').trim()), clGrader };
}

/** Format a USD currency value concisely (`$420`, `$1,250`, `$12.50`). */
export function formatCurrency(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const hasCents = n < 100 && Math.abs(n - Math.round(n)) >= 0.005;
  const fixed = hasCents ? n.toFixed(2) : String(Math.round(n));
  const [intPart, decPart] = fixed.split('.');
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart ? `$${withCommas}.${decPart}` : `$${withCommas}`;
}

export function formatPop(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return '—';
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatPercent(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return '—';
  const pct = n <= 1 ? n * 100 : n;
  return `${pct.toFixed(1).replace(/\.0$/, '')}%`;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Format a sale date in Card Ladder's short `"ll"` style (`Dec 18, 2026`). */
export function formatShortDate(val) {
  if (val == null || val === '') return '—';
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T00:00:00(?:\.0+)?Z?$)/);
    if (ymd) {
      const monthIdx = parseInt(ymd[2], 10) - 1;
      const day = parseInt(ymd[3], 10);
      const year = ymd[1];
      if (monthIdx >= 0 && monthIdx < 12 && day >= 1 && day <= 31) {
        return `${SHORT_MONTHS[monthIdx]} ${day}, ${year}`;
      }
    }
  }
  const dt = val instanceof Date
    ? val
    : (typeof val === 'number' ? new Date(val < 1e11 ? val * 1000 : val) : new Date(val));
  if (Number.isNaN(dt.getTime())) return '—';
  return `${SHORT_MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${dt.getUTCFullYear()}`;
}

/** Map a grade string (`'g9.5'`, `'10'`, `'8'`) to Card Ladder's integer grade color tier (`'10'`..`'1'` or `'other'`). */
export function gradeColorTier(grade, gradeLabel = '') {
  const raw = String(gradeLabel || grade || '').trim();
  const m = raw.match(/^(?:g|psa|bgs|cgc|sgc|tag|ace)?\s*(\d+)(?:\.\d+)?\b/i);
  if (m) {
    const n = parseInt(m[1], 10);
    if (n >= 1 && n <= 10) return String(n);
  }
  return 'other';
}

async function acquireCameraStream(getUserMediaFn) {
  let lastErr = null;
  for (const constraints of CAMERA_CONSTRAINTS_LADDER) {
    try {
      return await getUserMediaFn(constraints);
    } catch (err) {
      lastErr = err;
      if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) {
        throw err;
      }
    }
  }
  throw lastErr || new Error('Camera unavailable');
}

function triggerCsvDownload(csvText, filename = 'cardladder-scanned-slabs.csv') {
  if (typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('CSV download is not supported in this browser.');
  }
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = el('a', { href: url, download: filename });
  link.style.display = 'none';
  (document.body || document.documentElement).appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }, 1000);
  }
}

function clearChildren(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function buildSalesHistoryCertUrl(clGrader, cert) {
  if (!clGrader || !cert) return null;
  return `https://app.cardladder.com/sales-history?cert=${encodeURIComponent(cert)}&grader=${encodeURIComponent(clGrader)}&psa_cf_profile=1`;
}

function buildGraderCertUrl(grader, cert) {
  const g = SCANNER_GRADER_MAP[grader];
  return g && typeof g.certUrl === 'function' ? g.certUrl(cert) : null;
}

/**
 * Create and mount the centered in-page Shadow DOM Slab Scanner Workspace.
 */
export function createScannerWorkspace(options = {}) {
  const mountContainer = options.mountContainer
    || (typeof document !== 'undefined' && (document.getElementById('content') || document.body || document.documentElement));
  const allowedGraders = options.allowedGraders || ALL_SCANNER_GRADERS;
  const onSaveToCollection = typeof options.onSaveToCollection === 'function' ? options.onSaveToCollection : null;
  const onExportCsv = typeof options.onExportCsv === 'function' ? options.onExportCsv : null;
  const onClose = typeof options.onClose === 'function' ? options.onClose : null;
  const onItemsChange = typeof options.onItemsChange === 'function' ? options.onItemsChange : null;
  const lookupSlabFn = options.lookupSlab || lookupCardLadderSlab;
  const analyzeCenteringFn = options.analyzeCentering || analyzePsaCenteringUrl;
  const openCenteringLightboxFn = options.openCenteringLightbox || openPsaCenteringLightbox;
  const bridge = options.bridge || createMultiSlabWorkerBridge();
  const getUserMediaFn = options.getUserMedia !== undefined
    ? options.getUserMedia
    : (typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'
      ? (c) => navigator.mediaDevices.getUserMedia(c)
      : null);

  let closed = false;
  let cameraActive = options.autoStartCamera !== false;
  let saving = false;
  let stream = null;
  let scanTimer = null;
  let scanInFlight = false;
  let sharpCanvas = null;
  let sharpCtx = null;
  let frameCanvas = null;
  let frameCtx = null;
  let lastFrameW = 0;
  let lastFrameH = 0;
  let lastAspectRatio = 0;
  let stageSizeLocked = false;
  let stageOrientationMismatch = false;
  let cameraStartedAt = 0;
  let torchSupported = false;
  let torchOn = false;
  let torchBusy = false;
  let zoomSupported = false;
  let zoomMin = 1;
  let zoomMax = 1;
  let zoomStep = 0;
  let currentZoom = 1;
  let lastAppliedZoom = 1;
  let zoomInFlight = false;
  let pendingZoom = null;
  let pinchActive = false;
  let pinchEngaged = false;
  let pinchStartDist = 0;
  let pinchStartZoom = 1;
  let activeVideoTrack = null;
  let activeLookups = 0;
  const lookupQueue = [];
  let activeCentering = 0;
  let activeLightboxHandle = null;
  let activeLightboxKey = null;
  const centeringQueue = [];
  const expandedKeys = new Set();

  let scannerSettings = loadScannerSettings();
  function loadScannerSettings() {
    if (typeof options.loadSettings === 'function') {
      try {
        return normalizeScannerSettings(options.loadSettings());
      } catch {
        return normalizeScannerSettings(null);
      }
    }
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
        const raw = localStorage.getItem(SCANNER_SETTINGS_KEY);
        return normalizeScannerSettings(raw ? JSON.parse(raw) : null);
      }
    } catch { /* ignore storage restrictions */ }
    return normalizeScannerSettings(null);
  }
  function persistScannerSettings() {
    const snapshot = {
      psaGrades: [...scannerSettings.psaGrades],
      showBackFirst: Boolean(scannerSettings.showBackFirst),
      centeringEnabled: Boolean(scannerSettings.centeringEnabled),
    };
    if (typeof options.saveSettings === 'function') {
      try { options.saveSettings(snapshot); } catch { /* ignore */ }
      return;
    }
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
        localStorage.setItem(SCANNER_SETTINGS_KEY, JSON.stringify(snapshot));
      }
    } catch { /* ignore storage restrictions */ }
  }

  function matchPsaGradeNumber(entry) {
    if (!entry) return null;
    if (Number.isInteger(entry.rank) && entry.rank >= 1 && entry.rank <= 10) return entry.rank;
    const raw = String(entry.grade || entry.label || '').trim();
    const m = raw.match(/^(?:g)?(\d+)$/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 1 && n <= 10) return n;
    }
    return null;
  }

  function selectRowGradeChips(item, d) {
    if (!d) return [];
    const isPsa = String(d.clGrader || item.clGrader || item.grader || '').toLowerCase() === 'psa';
    if (isPsa && Array.isArray(d.allGrades) && d.allGrades.length) {
      const selectedSet = new Set(scannerSettings.psaGrades);
      const scannedNorm = String(d.grade || '').trim().toLowerCase();
      const picked = [];
      const seen = new Set();
      const addEntry = (entry) => {
        if (!entry) return;
        const key = String(entry.grade || entry.label || '').toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        picked.push(entry);
      };

      for (const g of d.allGrades) {
        const num = matchPsaGradeNumber(g);
        if (num != null && selectedSet.has(num)) addEntry(g);
      }

      // Always include the scanned card's own grade chip automatically
      const scannedEntry = scannedNorm
        ? d.allGrades.find((g) => String(g.grade || '').trim().toLowerCase() === scannedNorm)
        : null;
      if (scannedEntry) {
        addEntry(scannedEntry);
      } else if (d.clValue != null) {
        const rankMatch = String(d.gradeLabel || d.grade || '').match(/(\d+(?:\.\d+)?)/);
        const rank = rankMatch ? parseFloat(rankMatch[1]) : 0;
        addEntry({
          grade: d.grade || '',
          label: d.gradeLabel || item.grader,
          rank: Number.isFinite(rank) ? rank : 0,
          clValue: d.clValue,
          lastSold: d.lastSold,
        });
      }

      picked.sort((a, b) => (Number(b.rank) || matchPsaGradeNumber(b) || 0) - (Number(a.rank) || matchPsaGradeNumber(a) || 0));
      return picked;
    }

    if (Array.isArray(d.keyGrades) && d.keyGrades.length) return d.keyGrades;
    if (d.clValue != null) {
      return [{ grade: d.grade || '', label: d.gradeLabel || item.grader, clValue: d.clValue, lastSold: d.lastSold }];
    }
    return [];
  }

  function loadCachedItems() {
    if (typeof options.loadCachedItems === 'function') {
      try {
        const loaded = options.loadCachedItems();
        return Array.isArray(loaded) ? loaded.map(normalizeRestoredItem).filter(Boolean) : [];
      } catch {
        return [];
      }
    }
    return loadCachedScannerItems();
  }
  function persistCachedItems() {
    const snapshot = getOrderedItems().map(serializeCachedScannerItem).filter(Boolean);
    if (typeof options.saveCachedItems === 'function') {
      try { options.saveCachedItems(snapshot); } catch { /* ignore */ }
      return;
    }
    saveCachedScannerItems(snapshot);
  }

  // Ordered oldest->newest internally; getOrderedItems() reverses to newest-first for display
  const itemsByKey = new Map();
  const seedItems = (Array.isArray(options.initialItems) && options.initialItems.length > 0)
    ? options.initialItems.map(normalizeRestoredItem).filter(Boolean)
    : loadCachedItems();
  for (let i = seedItems.length - 1; i >= 0; i--) {
    const item = seedItems[i];
    if (!item || !item.key) continue;
    if (!itemsByKey.has(item.key)) {
      itemsByKey.set(item.key, item);
    }
  }

  const host = el('div', { id: WORKSPACE_HOST_ID });
  host.style.display = 'block';
  host.style.width = '100%';
  host.style.minWidth = '0';
  host.style.flex = '1 0 100%';
  host.style.boxSizing = 'border-box';
  const shadow = host.attachShadow({ mode: 'open' });
  const styleNode = el('style', {}, SCANNER_WORKSPACE_CSS);

  // Header
  const statusPill = el('span', { className: 'ws-status-pill' }, cameraActive ? 'Camera Live' : 'Camera Paused');
  const torchBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-torch',
    hidden: true,
    'aria-pressed': 'false',
    'aria-label': 'Turn flashlight on',
    title: 'Toggle camera flashlight',
  }, makeFlashlightIcon(), 'Torch');
  const stopCameraBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-stop',
    'aria-label': 'Stop camera and review scanned cards',
  }, makeStopIcon(), 'Stop Camera');
  const resumeCameraBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-primary',
    hidden: true,
    'aria-label': 'Resume live camera scanning',
  }, makeCameraIcon(), 'Resume Scanning');
  const settingsBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-settings',
    'aria-expanded': 'false',
    'aria-label': 'Scanner settings',
    title: 'Settings',
  }, makeSettingsIcon());

  const header = el(
    'div',
    { className: 'ws-header' },
    el(
      'div',
      { className: 'ws-title-wrap' },
      makeScanBarcodeIcon(22),
      el('h1', { className: 'ws-title' }, 'Scan Slabs'),
      statusPill,
    ),
    el('div', { className: 'ws-header-actions' }, torchBtn, stopCameraBtn, resumeCameraBtn, settingsBtn),
  );

  // Collapsible Settings Panel
  const gradeToggleBtns = new Map();
  const gradeBtnList = [];
  for (const g of [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) {
    const btn = el('button', {
      type: 'button',
      className: 'ws-settings-grade-btn',
      dataset: { grade: String(g), gradeTier: String(g) },
      'aria-pressed': 'false',
    }, String(g));
    btn.addEventListener('click', () => {
      const nextSet = new Set(scannerSettings.psaGrades);
      if (nextSet.has(g)) nextSet.delete(g);
      else nextSet.add(g);
      scannerSettings = {
        ...scannerSettings,
        psaGrades: [...nextSet].sort((a, b) => b - a),
      };
      persistScannerSettings();
      syncSettingsPanelUi();
      renderList();
    });
    gradeToggleBtns.set(g, btn);
    gradeBtnList.push(btn);
  }
  const showBackFirstBtn = el('button', {
    type: 'button',
    className: 'ws-settings-switch',
    role: 'switch',
    dataset: { setting: 'showBackFirst' },
    'aria-checked': 'false',
    'aria-label': 'Show back first',
    title: 'Opens full-res card view on the back scan when available',
  });
  showBackFirstBtn.addEventListener('click', () => {
    scannerSettings = {
      ...scannerSettings,
      showBackFirst: !scannerSettings.showBackFirst,
    };
    persistScannerSettings();
    syncSettingsPanelUi();
  });
  const centeringEnabledBtn = el('button', {
    type: 'button',
    className: 'ws-settings-switch',
    role: 'switch',
    dataset: { setting: 'centeringEnabled' },
    'aria-checked': 'true',
    'aria-label': 'PSA centering',
    title: 'Measure centering scores and show draggable guides',
  });
  centeringEnabledBtn.addEventListener('click', () => {
    const nextEnabled = !scannerSettings.centeringEnabled;
    scannerSettings = {
      ...scannerSettings,
      centeringEnabled: nextEnabled,
    };
    persistScannerSettings();
    syncSettingsPanelUi();
    if (!nextEnabled) {
      centeringQueue.length = 0;
      for (const item of itemsByKey.values()) {
        if (item.centering && item.centering.status === 'pending') {
          item.centering = {
            status: 'none',
            front: item.centering.front || null,
            back: item.centering.back || null,
          };
        }
      }
      renderList();
    } else {
      for (const item of itemsByKey.values()) {
        if (canInspectCentering(item) && (!item.centering || item.centering.status !== 'ready' || !item.centering.front)) {
          enqueueCenteringForItem(item);
        }
      }
      renderList();
    }
  });
  const settingsPanel = el(
    'div',
    { className: 'ws-settings-panel', hidden: true },
    el('div', { className: 'ws-settings-title' }, 'PSA Grade Values'),
    el('div', { className: 'ws-settings-grades' }, ...gradeBtnList),
    el(
      'div',
      { className: 'ws-settings-row' },
      el(
        'div',
        { className: 'ws-settings-row-text' },
        el('span', { className: 'ws-settings-row-label' }, 'Show back first'),
        el('span', { className: 'ws-settings-row-hint' }, 'Opens full-res card view on the back scan when available'),
      ),
      showBackFirstBtn,
    ),
    el(
      'div',
      { className: 'ws-settings-row' },
      el(
        'div',
        { className: 'ws-settings-row-text' },
        el('span', { className: 'ws-settings-row-label' }, 'PSA centering'),
        el('span', { className: 'ws-settings-row-hint' }, 'Measure centering scores and show draggable guides'),
      ),
      centeringEnabledBtn,
    ),
  );
  function syncSettingsPanelUi() {
    const selected = new Set(scannerSettings.psaGrades);
    for (const [g, btn] of gradeToggleBtns.entries()) {
      const on = selected.has(g);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on) btn.setAttribute('data-active', 'true');
      else btn.removeAttribute('data-active');
    }
    const backFirstOn = Boolean(scannerSettings.showBackFirst);
    showBackFirstBtn.setAttribute('aria-checked', backFirstOn ? 'true' : 'false');
    if (backFirstOn) showBackFirstBtn.setAttribute('data-active', 'true');
    else showBackFirstBtn.removeAttribute('data-active');
    const centeringOn = Boolean(scannerSettings.centeringEnabled);
    centeringEnabledBtn.setAttribute('aria-checked', centeringOn ? 'true' : 'false');
    if (centeringOn) centeringEnabledBtn.setAttribute('data-active', 'true');
    else centeringEnabledBtn.removeAttribute('data-active');
  }
  syncSettingsPanelUi();

  let settingsOpen = false;
  settingsBtn.addEventListener('click', () => {
    settingsOpen = !settingsOpen;
    settingsPanel.hidden = !settingsOpen;
    settingsBtn.setAttribute('aria-expanded', settingsOpen ? 'true' : 'false');
    if (settingsOpen) settingsBtn.setAttribute('data-active', 'true');
    else settingsBtn.removeAttribute('data-active');
  });

  // Viewfinder card
  const videoEl = el('video', { className: 'ws-video', playsinline: '', muted: '', autoplay: '' });
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.autoplay = true;

  const reticleBox = el(
    'div',
    { className: 'ws-reticle-box' },
    el('span', { className: 'ws-reticle-corner', dataset: { pos: 'tl' } }),
    el('span', { className: 'ws-reticle-corner', dataset: { pos: 'tr' } }),
    el('span', { className: 'ws-reticle-corner', dataset: { pos: 'bl' } }),
    el('span', { className: 'ws-reticle-corner', dataset: { pos: 'br' } }),
    el('span', { className: 'ws-reticle-label' }, 'Center barcode here'),
  );
  const reticleLayer = el(
    'div',
    { className: 'ws-reticle-layer', hidden: true, 'aria-hidden': 'true' },
    reticleBox,
  );

  const hintPill = el('div', { className: 'ws-hint' }, 'Starting camera…');
  const zoomPill = el('button', {
    type: 'button',
    className: 'ws-zoom-pill',
    hidden: true,
    'aria-label': 'Camera zoom 1×. Tap to cycle zoom presets.',
    title: 'Tap to cycle zoom (or pinch viewfinder)',
  }, '1×');
  const fallbackBox = el(
    'div',
    { className: 'ws-fallback', hidden: true },
    makeCameraIcon(),
    el('div', { className: 'ws-fallback-title' }, 'Live camera unavailable'),
    el('div', { className: 'ws-fallback-sub' }, 'Check browser camera permissions to scan slabs with your live camera.'),
  );
  const stage = el('div', { className: 'ws-stage' }, videoEl, reticleLayer, hintPill, zoomPill, fallbackBox);
  const scannerCard = el('div', { className: 'ws-scanner-card' }, stage);

  let currentTargetRoi = LIVE_TARGET_ROI;
  function applyReticleRoi(roi) {
    currentTargetRoi = roi || LIVE_TARGET_ROI;
    reticleBox.style.left = `${currentTargetRoi.x * 100}%`;
    reticleBox.style.top = `${currentTargetRoi.y * 100}%`;
    reticleBox.style.width = `${currentTargetRoi.w * 100}%`;
    reticleBox.style.height = `${currentTargetRoi.h * 100}%`;
  }

  function isViewportPortrait() {
    return typeof window !== 'undefined'
      && Number(window.innerWidth) > 0
      && Number(window.innerHeight) > Number(window.innerWidth);
  }
  const isPortraitViewport = isViewportPortrait();
  const defaultAspectRatio = isPortraitViewport ? (3 / 4) : (4 / 3);
  function applyStageAspectRatio(ratio, ratioStr, vw, vh) {
    const clampedRatio = Math.max(0.45, Math.min(2.2, ratio));
    lastAspectRatio = clampedRatio;
    stage.style.setProperty('--ws-aspect', clampedRatio.toFixed(6));
    stage.style.aspectRatio = clampedRatio === ratio ? ratioStr : clampedRatio.toFixed(6);
    stage.setAttribute('data-orientation', clampedRatio < 1 ? 'portrait' : 'landscape');
    const useExactDims = vw && vh && clampedRatio === ratio;
    applyReticleRoi(useExactDims ? getLiveTargetRoi(vw, vh) : getLiveTargetRoi(clampedRatio, 1));
  }
  function syncVideoAspectRatio() {
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    if (!vw || !vh) return;
    const ratio = vw / vh;
    const clampedRatio = Math.max(0.45, Math.min(2.2, ratio));
    const hasViewportDims = typeof window !== 'undefined' && Number(window.innerWidth) > 0 && Number(window.innerHeight) > 0;
    const vpPortrait = isViewportPortrait();
    const matchesViewport = vw === vh ? true : (vpPortrait ? vw < vh : vw > vh);

    if (stageSizeLocked) {
      const withinStartup = cameraStartedAt > 0 && (Date.now() - cameraStartedAt) <= 1500;
      if (stageOrientationMismatch && withinStartup && matchesViewport) {
        stageOrientationMismatch = false;
        applyStageAspectRatio(ratio, `${vw} / ${vh}`, vw, vh);
      }
      return;
    }

    stageSizeLocked = true;
    stageOrientationMismatch = hasViewportDims && vw !== vh && !matchesViewport;

    if (lastAspectRatio > 0 && Math.abs(clampedRatio - lastAspectRatio) <= 0.01) {
      stage.setAttribute('data-orientation', clampedRatio < 1 ? 'portrait' : 'landscape');
      applyReticleRoi(clampedRatio === ratio ? getLiveTargetRoi(vw, vh) : getLiveTargetRoi(clampedRatio, 1));
      return;
    }
    applyStageAspectRatio(ratio, `${vw} / ${vh}`, vw, vh);
  }
  applyStageAspectRatio(defaultAspectRatio, isPortraitViewport ? '3 / 4' : '4 / 3');
  videoEl.addEventListener('loadedmetadata', syncVideoAspectRatio);
  videoEl.addEventListener('resize', syncVideoAspectRatio);

  const noticeBar = el('div', { className: 'ws-notice', hidden: true, role: 'status' });

  // Summary & actions card
  const countLabel = el('span', { className: 'ws-count' }, '0 slabs scanned');
  const totalLabel = el('span', { className: 'ws-total' }, 'Total CL Value: —');
  const skippedLabel = el('span', { className: 'ws-skipped', hidden: true }, '');

  const saveBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-primary ws-btn-save',
    disabled: true,
  }, makeSaveIcon(), 'Save to Collection');
  const exportBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-export',
    disabled: true,
  }, makeDownloadIcon(), 'Export CSV');
  const clearBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-clear',
    disabled: true,
  }, makeCloseIcon(15), 'Clear');

  const investmentInput = el('input', {
    type: 'text',
    inputmode: 'decimal',
    className: 'ws-input',
    placeholder: 'Default investment ($)',
    'aria-label': 'Default investment',
    value: options.initialInvestment || '',
  });
  const notesInput = el('input', {
    type: 'text',
    className: 'ws-input',
    placeholder: 'Default notes (optional)',
    'aria-label': 'Default notes',
    value: options.initialNotes || '',
  });

  const summaryCard = el(
    'div',
    { className: 'ws-summary-card' },
    el(
      'div',
      { className: 'ws-summary-top' },
      el('div', { className: 'ws-metrics' }, countLabel, totalLabel, skippedLabel),
      el('div', { className: 'ws-action-row' }, saveBtn, exportBtn, clearBtn),
    ),
    el('div', { className: 'ws-defaults' }, investmentInput, notesInput),
  );

  const listWrap = el('div', { className: 'ws-list' });
  const root = el('div', { className: 'ws-root' }, header, settingsPanel, scannerCard, noticeBar, summaryCard, listWrap);

  shadow.append(styleNode, root);
  if (mountContainer) mountContainer.appendChild(host);

  function setTheme(theme) {
    if (!theme || typeof theme !== 'object') return;
    if (theme.mode === 'light' || theme.mode === 'dark') {
      host.setAttribute('data-theme', theme.mode);
    }
    const varMap = [
      ['bg', '--ws-bg'],
      ['fg', '--ws-fg'],
      ['card', '--ws-card'],
      ['border', '--ws-border'],
      ['highlight', '--ws-highlight'],
      ['active', '--ws-active'],
      ['inputBg', '--ws-input-bg'],
      ['inputBorder', '--ws-input-border'],
    ];
    for (const [k, cssVar] of varMap) {
      if (theme[k] && host.style && typeof host.style.setProperty === 'function') {
        host.style.setProperty(cssVar, String(theme[k]));
      }
    }
  }

  if (options.theme) setTheme(options.theme);

  function setHint(text, tone = '') {
    hintPill.textContent = text;
    if (tone) hintPill.setAttribute('data-tone', tone);
    else hintPill.removeAttribute('data-tone');
  }

  function showNotice(text, tone = 'warn') {
    if (!text) {
      noticeBar.hidden = true;
      noticeBar.textContent = '';
      noticeBar.removeAttribute('data-tone');
      return;
    }
    noticeBar.textContent = text;
    noticeBar.setAttribute('data-tone', tone);
    noticeBar.hidden = false;
  }

  function notifyItemsChange() {
    persistCachedItems();
    if (onItemsChange) onItemsChange(getOrderedItems());
  }

  function getOrderedItems() {
    // Newest first (itemsByKey stores oldest->newest; reverse for display)
    return [...itemsByKey.values()].reverse();
  }

  function clampZoom(z) {
    return Math.max(zoomMin, Math.min(zoomMax, z));
  }

  function snapZoom(z) {
    const clamped = clampZoom(z);
    if (zoomStep > 0) {
      const stepped = zoomMin + Math.round((clamped - zoomMin) / zoomStep) * zoomStep;
      return Math.round(clampZoom(stepped) * 100) / 100;
    }
    return Math.round(clamped * 100) / 100;
  }

  function formatZoom(z) {
    const rounded = Math.round(Number(z) * 10) / 10;
    if (!Number.isFinite(rounded)) return '1×';
    const str = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return `${str}×`;
  }

  function renderZoomState() {
    zoomPill.hidden = !(cameraActive && zoomSupported);
    const label = formatZoom(currentZoom);
    zoomPill.textContent = label;
    zoomPill.setAttribute('aria-label', `Camera zoom ${label}. Tap to cycle zoom presets.`);
    if (pinchActive && cameraActive && zoomSupported) zoomPill.setAttribute('data-pinching', '1');
    else zoomPill.removeAttribute('data-pinching');
  }

  function renderTorchState() {
    torchBtn.hidden = !(cameraActive && torchSupported);
    torchBtn.setAttribute('aria-pressed', torchOn ? 'true' : 'false');
    torchBtn.setAttribute('aria-label', torchOn ? 'Turn flashlight off' : 'Turn flashlight on');
    if (torchOn) torchBtn.setAttribute('data-active', '1');
    else torchBtn.removeAttribute('data-active');
  }

  function renderCameraUiState() {
    scannerCard.hidden = !cameraActive;
    stopCameraBtn.hidden = !cameraActive;
    resumeCameraBtn.hidden = cameraActive;
    renderTorchState();
    renderZoomState();
    statusPill.textContent = cameraActive
      ? 'Camera Live'
      : (itemsByKey.size > 0 ? `${itemsByKey.size} Ready to Review` : 'Camera Paused');
    statusPill.setAttribute('data-state', cameraActive ? 'live' : 'paused');
  }

  function buildPopReportBody(item) {
    const body = el('div', {
      className: 'ws-row-body',
      hidden: !expandedKeys.has(item.key),
    });

    const d = item.details;
    if (d && d.ok) {
      const statNodes = [];
      if (d.totalPopulation != null) {
        statNodes.push(el('span', {}, 'Total Pop: ', el('strong', {}, formatPop(d.totalPopulation))));
      }
      if (d.gemRate != null) {
        statNodes.push(el('span', {}, 'Gem Rate: ', el('strong', {}, formatPercent(d.gemRate))));
      }
      if (d.pop != null) {
        statNodes.push(el('span', {}, `Grade ${d.gradeLabel || d.grade} Pop: `, el('strong', {}, formatPop(d.pop))));
      }
      if (statNodes.length) {
        body.append(el('div', { className: 'ws-pop-stats' }, ...statNodes));
      }

      if (Array.isArray(d.allGrades) && d.allGrades.length) {
        const thead = el(
          'thead',
          {},
          el('tr', {},
            el('th', {}, 'Grade'),
            el('th', {}, 'CL Value'),
            el('th', {}, 'Last Sold'),
            el('th', {}, 'Pop'),
          ),
        );
        const tbody = el('tbody');
        const scannedNorm = String(d.grade || '').toLowerCase();
        for (const g of d.allGrades) {
          const isScanned = Boolean(scannedNorm && String(g.grade || '').toLowerCase() === scannedNorm);
          tbody.append(
            el(
              'tr',
              { dataset: { scanned: isScanned ? 'true' : 'false' } },
              el('td', {}, `${item.grader} ${g.label}`),
              el('td', {}, formatCurrency(g.clValue)),
              el('td', {}, formatCurrency(g.lastSold)),
              el('td', {}, formatPop(g.pop)),
            ),
          );
        }
        body.append(el('table', { className: 'ws-pop-table' }, thead, tbody));
      }
    } else if (item.status === 'loading') {
      body.append(el('div', { className: 'ws-pop-stats' }, 'Fetching Card Ladder Pop Report…'));
    } else if (!item.importable) {
      body.append(
        el('div', { className: 'ws-pop-stats' }, `${item.grader} is not supported on Card Ladder (PSA, CGC, BGS, and SGC only).`),
      );
    } else {
      body.append(
        el('div', { className: 'ws-pop-stats' }, 'Live Card Ladder details unavailable for this cert — it can still be saved via Cert CSV.'),
      );
    }

    const links = [];
    if (d && d.profileId) {
      links.push(el('a', {
        className: 'ws-text-link',
        href: `https://app.cardladder.com/profiles/${encodeURIComponent(d.profileId)}`,
        target: '_blank',
        rel: 'noopener noreferrer',
      }, 'Open Card Ladder Pop Report ↗'));
    } else if (item.clGrader) {
      const shUrl = buildSalesHistoryCertUrl(item.clGrader, item.cert);
      if (shUrl) {
        links.push(el('a', {
          className: 'ws-text-link',
          href: shUrl,
          target: '_blank',
          rel: 'noopener noreferrer',
        }, 'Search Cert on Card Ladder ↗'));
      }
    }
    const graderUrl = buildGraderCertUrl(item.grader, item.cert);
    if (graderUrl) {
      links.push(el('a', {
        className: 'ws-text-link',
        href: graderUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
      }, `Verify on ${item.grader} ↗`));
    }
    if (links.length) {
      body.append(el('div', { className: 'ws-body-links' }, ...links));
    }
    return body;
  }

  function renderList() {
    const items = getOrderedItems();
    const importable = items.filter((c) => c.importable);
    const skipped = items.filter((c) => !c.importable);

    let totalClValue = 0;
    let valuedCount = 0;
    for (const item of items) {
      const v = item.details && item.details.ok ? item.details.clValue : null;
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        totalClValue += v;
        valuedCount++;
      }
    }

    countLabel.textContent = items.length === 1 ? '1 slab scanned' : `${items.length} slabs scanned`;
    totalLabel.textContent = valuedCount > 0
      ? `Total CL Value: ${formatCurrency(totalClValue)}`
      : 'Total CL Value: —';

    if (skipped.length > 0) {
      const names = [...new Set(skipped.map((s) => s.grader))].join('/');
      skippedLabel.textContent = `· ${skipped.length} non-CL (${names})`;
      skippedLabel.hidden = false;
    } else {
      skippedLabel.hidden = true;
      skippedLabel.textContent = '';
    }

    saveBtn.disabled = saving || importable.length === 0;
    clearChildren(saveBtn);
    saveBtn.append(
      makeSaveIcon(),
      document.createTextNode(
        saving
          ? 'Saving…'
          : (importable.length ? `Save ${importable.length} to Collection` : 'Save to Collection'),
      ),
    );
    exportBtn.disabled = importable.length === 0;
    clearBtn.disabled = items.length === 0;
    renderCameraUiState();

    clearChildren(listWrap);
    if (!items.length) {
      listWrap.append(
        el(
          'div',
          { className: 'ws-empty' },
          'Point your camera at graded slabs. Each card appears here with live Card Ladder values and Pop Report grades.',
        ),
      );
      return;
    }

    for (const item of items) {
      const d = item.details && item.details.ok ? item.details : null;
      const expanded = expandedKeys.has(item.key);
      const inspectable = canInspectCentering(item);

      // Tall vertical graded-slab thumbnail matching Card Ladder's `.card-image .image-container` (padding-bottom: 170%)
      const thumbFrame = el('div', { className: 'ws-thumb-frame' });
      const makePlaceholder = () => el('div', { className: 'ws-thumb-ph' }, makeScanBarcodeIcon(20));
      if (d && d.imageUrl) {
        const img = el('img', {
          className: 'ws-thumb',
          src: d.imageUrl,
          alt: d.label || `${item.grader} #${item.cert}`,
          loading: 'lazy',
        });
        img.addEventListener('error', () => {
          clearChildren(thumbFrame);
          thumbFrame.append(makePlaceholder());
        });
        thumbFrame.append(img);
      } else {
        thumbFrame.append(makePlaceholder());
      }
      let thumbInner = thumbFrame;
      if (inspectable) {
        const thumbBtn = el('button', {
          type: 'button',
          className: 'ws-thumb-btn',
          title: scannerSettings.centeringEnabled ? 'Inspect full-res PSA centering' : 'View full-res PSA scan',
          'aria-label': scannerSettings.centeringEnabled
            ? `Inspect full-res centering for ${d.label || `${item.grader} #${item.cert}`}`
            : `View full-res scan for ${d.label || `${item.grader} #${item.cert}`}`,
        }, thumbFrame);
        thumbBtn.addEventListener('click', (ev) => {
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          openItemCenteringInspector(item);
        });
        thumbInner = thumbBtn;
      }
      const thumbWrap = el('div', { className: 'ws-thumb-wrap' }, thumbInner);

      // Card Info (mirrors Card Ladder `.card-item-info`: `.card-set`, bold `.card-name`, `.chips`)
      const mainChildren = [];
      if (d && d.cardSet) {
        mainChildren.push(el('div', { className: 'ws-card-set' }, d.cardSet));
      }

      const titleText = d
        ? (d.cardName || d.label)
        : (item.status === 'loading' ? `Looking up ${item.grader} #${item.cert}…` : `${item.grader} #${item.cert}`);
      const titleEl = el('div', {
        className: 'ws-row-title',
        dataset: { loading: item.status === 'loading' ? 'true' : 'false' },
      }, titleText);
      mainChildren.push(titleEl);

      // Outlined grade chip (mirrors `.grade-variation-chip`: e.g. `PSA 9` in grade color) + cert # + centering pill
      const gradeText = d && d.gradeLabel ? `${item.grader} ${d.gradeLabel}` : item.grader;
      const tier = d && (d.grade || d.gradeLabel) ? gradeColorTier(d.grade, d.gradeLabel) : 'other';
      const metaChildren = [
        el(
          'span',
          {
            className: 'ws-grade-pill',
            dataset: { gradeTier: tier, grader: item.grader },
          },
          gradeText,
        ),
        el('span', { className: 'ws-cert' }, `#${item.cert}`),
      ];
      if (inspectable && scannerSettings.centeringEnabled) {
        const ctr = item.centering;
        const frontM = ctr && ctr.front && ctr.front.metrics ? ctr.front.metrics : null;
        let ctrBtn = null;
        if (ctr && ctr.status === 'ready' && frontM) {
          const lrTxt = formatCompactRatio(frontM.lr);
          const tbTxt = formatCompactRatio(frontM.tb);
          ctrBtn = el('button', {
            type: 'button',
            className: 'ws-centering-pill',
            dataset: { gradeCls: frontM.gradeCls || '', status: 'ready' },
            title: 'Tap to open full-res centering guides',
            'aria-label': `Front centering ${frontM.gradeLabel}, L/R ${lrTxt}, T/B ${tbTxt}. Open full-res inspector.`,
          }, `Centering: ${frontM.gradeLabel} · ${lrTxt} · ${tbTxt}`);
        } else if (ctr && ctr.status === 'pending') {
          ctrBtn = el('button', {
            type: 'button',
            className: 'ws-centering-pill is-pending',
            dataset: { status: 'pending' },
            title: 'Tap to open full-res centering inspector',
          }, 'Centering…');
        } else if (ctr && ctr.status === 'error') {
          ctrBtn = el('button', {
            type: 'button',
            className: 'ws-centering-pill is-retry',
            dataset: { status: 'error' },
            title: 'Open full-res scan to inspect centering manually',
          }, 'Inspect Centering');
        }
        if (ctrBtn) {
          ctrBtn.addEventListener('click', (ev) => {
            if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
            openItemCenteringInspector(item);
          });
          metaChildren.push(ctrBtn);
        }
      }
      if (!item.importable) {
        metaChildren.push(el('span', { className: 'ws-tag-note' }, 'Not on Card Ladder'));
      } else if (item.status === 'error') {
        metaChildren.push(el('span', { className: 'ws-tag-note' }, 'Lookup unavailable'));
      }
      mainChildren.push(el('div', { className: 'ws-row-meta' }, ...metaChildren));

      // Labeled CL Value grade row (`CL Value: 10: $X  9: $Y  8: $Z`) — sole place CL Value appears per row
      const gradeChipsSource = selectRowGradeChips(item, d);
      if (gradeChipsSource.length) {
        const scannedNorm = String((d && d.grade) || '').trim().toLowerCase();
        const chips = gradeChipsSource.map((g) => {
          const isActive = scannedNorm
            ? String(g.grade || '').trim().toLowerCase() === scannedNorm
            : (gradeChipsSource.length === 1 && d && d.clValue != null);
          const rawVal = g.clValue != null ? g.clValue : (isActive && d && d.clValue != null ? d.clValue : null);
          const valStr = rawVal != null ? formatCurrency(rawVal) : '—';
          const chipTier = gradeColorTier(g.grade, g.label);
          return el(
            'span',
            {
              className: 'ws-grade-chip',
              dataset: { active: isActive ? 'true' : 'false', gradeTier: chipTier },
            },
            el('span', { className: 'ws-chip-grade' }, `${g.label}:`),
            el(
              'span',
              {
                className: isActive ? 'ws-chip-price ws-val-main' : 'ws-chip-price',
                dataset: { empty: valStr === '—' ? 'true' : 'false' },
              },
              valStr,
            ),
          );
        });
        mainChildren.push(
          el(
            'div',
            { className: 'ws-chips-row' },
            el('span', { className: 'ws-cl-label' }, 'CL Value:'),
            ...chips,
          ),
        );
      }

      const mainCol = el('div', { className: 'ws-row-main' }, ...mainChildren);
      const contentCol = el('div', { className: 'ws-row-content' }, thumbWrap, mainCol);

      // Bottom/right 3-column stat strip: Last Sold Date | Last Sold Price | Pop
      const lastSoldDateStr = d && d.lastSoldDate ? formatShortDate(d.lastSoldDate) : '—';
      const lastSoldVal = d && d.lastSold != null ? formatCurrency(d.lastSold) : '—';
      const popVal = d && d.pop != null ? formatPop(d.pop) : '—';

      const makeStatItem = (labelText, valueText, isEmpty = false) => el(
        'div',
        { className: 'ws-stat-item' },
        el('label', { className: 'ws-stat-label' }, labelText),
        el(
          'div',
          { className: 'ws-stat-value' },
          el('span', { className: 'ws-stat-num', dataset: { empty: isEmpty ? 'true' : 'false' } }, valueText),
        ),
      );

      const fieldsCol = el(
        'div',
        { className: 'ws-fields' },
        makeStatItem('Last Sold Date', lastSoldDateStr, lastSoldDateStr === '—'),
        makeStatItem('Last Sold Price', lastSoldVal, lastSoldVal === '—'),
        makeStatItem('Pop', popVal, popVal === '—'),
      );

      const extHref = d && d.profileId
        ? `https://app.cardladder.com/profiles/${encodeURIComponent(d.profileId)}`
        : (item.clGrader ? buildSalesHistoryCertUrl(item.clGrader, item.cert) : buildGraderCertUrl(item.grader, item.cert));
      const extLink = extHref
        ? el('a', {
          className: 'ws-icon-link ws-pop-link',
          href: extHref,
          target: '_blank',
          rel: 'noopener noreferrer',
          title: d && d.profileId ? 'Open Card Ladder Pop Report' : `Look up ${item.grader} #${item.cert}`,
          'aria-label': d && d.profileId ? 'Open Pop Report' : 'Open cert lookup',
        }, makeExternalIcon())
        : null;
      if (extLink) {
        extLink.addEventListener('click', (ev) => {
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        });
      }

      const chevron = el('span', { className: 'ws-chevron', 'aria-hidden': 'true' }, makeChevronIcon());
      const rmBtn = el('button', {
        type: 'button',
        className: 'ws-icon-btn ws-row-rm',
        title: `Remove ${item.grader} #${item.cert}`,
        'aria-label': `Remove ${item.grader} ${item.cert}`,
      }, makeCloseIcon(15));
      rmBtn.addEventListener('click', (ev) => {
        if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
        if (activeLightboxKey === item.key) closeActiveLightbox();
        itemsByKey.delete(item.key);
        expandedKeys.delete(item.key);
        renderList();
        notifyItemsChange();
      });

      const actionsCol = el('div', { className: 'ws-row-actions' }, extLink, chevron, rmBtn);
      const rowHead = el('div', {
        className: 'ws-row-head',
        role: 'button',
        tabindex: '0',
        'aria-expanded': expanded ? 'true' : 'false',
      }, contentCol, fieldsCol, actionsCol);

      const rowBody = buildPopReportBody(item);
      const row = el(
        'div',
        {
          className: 'ws-row',
          dataset: {
            key: item.key,
            expanded: expanded ? 'true' : 'false',
            unsupported: item.importable ? 'false' : 'true',
          },
        },
        rowHead,
        rowBody,
      );

      const toggleExpand = () => {
        if (expandedKeys.has(item.key)) expandedKeys.delete(item.key);
        else expandedKeys.add(item.key);
        const nowExp = expandedKeys.has(item.key);
        row.dataset.expanded = nowExp ? 'true' : 'false';
        rowHead.setAttribute('aria-expanded', nowExp ? 'true' : 'false');
        rowBody.hidden = !nowExp;
      };
      rowHead.addEventListener('click', toggleExpand);
      rowHead.addEventListener('keydown', (ev) => {
        if (ev && (ev.key === 'Enter' || ev.key === ' ')) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          toggleExpand();
        }
      });

      listWrap.append(row);
    }
  }

  function closeActiveLightbox() {
    if (activeLightboxHandle && typeof activeLightboxHandle.close === 'function') {
      try { activeLightboxHandle.close(); } catch { /* ignore */ }
    }
    activeLightboxHandle = null;
    activeLightboxKey = null;
  }

  function canInspectCentering(item) {
    if (!item || String(item.grader || '').toUpperCase() !== 'PSA') return false;
    const d = item.details && item.details.ok ? item.details : null;
    return Boolean(d && isPsaCertScanUrl(d.certFrontImageUrl));
  }

  function enqueueCenteringForItem(item) {
    if (!item) return;
    if (!canInspectCentering(item)) {
      item.centering = { status: 'none', front: null, back: null };
      return;
    }
    if (!scannerSettings.centeringEnabled) return;
    if (item.centering && item.centering.status === 'ready' && item.centering.front) return;
    item.centering = {
      status: 'pending',
      front: (item.centering && item.centering.front) || null,
      back: (item.centering && item.centering.back) || null,
    };
    if (!centeringQueue.includes(item.key)) {
      centeringQueue.push(item.key);
    }
    pumpCenteringQueue();
  }

  function pumpCenteringQueue() {
    if (closed || !scannerSettings.centeringEnabled || activeCentering >= 1 || centeringQueue.length === 0) return;
    const key = centeringQueue.shift();
    const item = itemsByKey.get(key);
    if (!item || !canInspectCentering(item) || (item.centering && item.centering.status === 'ready' && item.centering.front)) {
      pumpCenteringQueue();
      return;
    }
    const frontUrl = item.details.certFrontImageUrl;
    activeCentering++;
    Promise.resolve()
      .then(() => analyzeCenteringFn(frontUrl, 'front'))
      .then((res) => {
        const cur = itemsByKey.get(key);
        if (!cur || closed || !scannerSettings.centeringEnabled) return;
        // Do not overwrite user-adjusted front metrics if they opened the lightbox first
        if (cur.centering && cur.centering.front && cur.centering.front.adjusted) return;
        if (res && res.ok) {
          cur.centering = {
            status: 'ready',
            front: res,
            back: (cur.centering && cur.centering.back) || null,
          };
        } else {
          cur.centering = {
            status: 'error',
            front: (cur.centering && cur.centering.front) || null,
            back: (cur.centering && cur.centering.back) || null,
          };
        }
        renderList();
        notifyItemsChange();
      })
      .catch(() => {
        const cur = itemsByKey.get(key);
        if (!cur || closed || !scannerSettings.centeringEnabled) return;
        if (cur.centering && cur.centering.front && cur.centering.front.adjusted) return;
        cur.centering = {
          status: 'error',
          front: (cur.centering && cur.centering.front) || null,
          back: (cur.centering && cur.centering.back) || null,
        };
        renderList();
        persistCachedItems();
      })
      .finally(() => {
        activeCentering--;
        if (!closed && scannerSettings.centeringEnabled && centeringQueue.length > 0) {
          setTimeout(pumpCenteringQueue, 16);
        }
      });
  }

  function openItemCenteringInspector(item, initialSide) {
    if (closed || !canInspectCentering(item)) return null;
    const d = item.details;
    const key = item.key;
    const backUrl = isPsaCertScanUrl(d.certBackImageUrl) ? d.certBackImageUrl : null;
    const resolvedInitialSide = initialSide === 'back' || initialSide === 'front'
      ? (initialSide === 'back' && backUrl ? 'back' : 'front')
      : (scannerSettings.showBackFirst && backUrl ? 'back' : 'front');
    closeActiveLightbox();
    const handle = openCenteringLightboxFn({
      title: d.cardName || d.label || `${item.grader} #${item.cert}`,
      cert: item.cert,
      grader: item.grader,
      gradeLabel: d.gradeLabel || d.grade || '',
      frontUrl: d.certFrontImageUrl,
      backUrl,
      frontData: item.centering && item.centering.front ? item.centering.front : null,
      backData: item.centering && item.centering.back ? item.centering.back : null,
      initialSide: resolvedInitialSide,
      centeringEnabled: Boolean(scannerSettings.centeringEnabled),
      analyzeUrl: analyzeCenteringFn,
      onMetricsChange: ({ sideKey, data, lines, metrics, adjusted }) => {
        const cur = itemsByKey.get(key);
        if (!cur) return;
        if (!cur.centering) cur.centering = { status: sideKey === 'front' ? 'ready' : 'pending', front: null, back: null };
        const prevSide = cur.centering[sideKey] || {};
        cur.centering[sideKey] = {
          ...prevSide,
          ...(data || {}),
          lines,
          metrics,
          adjusted: Boolean(adjusted),
        };
        if (sideKey === 'front') {
          cur.centering.status = 'ready';
        }
        if (!closed) renderList();
        notifyItemsChange();
      },
      onClose: () => {
        if (activeLightboxHandle === handle) {
          activeLightboxHandle = null;
          activeLightboxKey = null;
        }
      },
    });
    activeLightboxHandle = handle;
    activeLightboxKey = key;
    return handle;
  }

  function pumpLookupQueue() {
    while (!closed && activeLookups < LOOKUP_CONCURRENCY && lookupQueue.length > 0) {
      const key = lookupQueue.shift();
      const item = itemsByKey.get(key);
      if (!item || item.status !== 'loading') continue;
      activeLookups++;
      Promise.resolve()
        .then(() => lookupSlabFn(item.grader, item.cert))
        .then((res) => {
          const cur = itemsByKey.get(key);
          if (!cur) return;
          if (res && res.ok) {
            cur.status = 'loaded';
            cur.details = res;
            enqueueCenteringForItem(cur);
          } else {
            cur.status = 'error';
            cur.details = res || { ok: false, reason: 'lookup_failed' };
          }
          if (!closed) renderList();
          notifyItemsChange();
        })
        .catch(() => {
          const cur = itemsByKey.get(key);
          if (!cur) return;
          cur.status = 'error';
          cur.details = { ok: false, reason: 'lookup_failed' };
          if (!closed) renderList();
          notifyItemsChange();
        })
        .finally(() => {
          activeLookups--;
          pumpLookupQueue();
        });
    }
  }

  function addDetections(detections, _candidateLabels = [], frameW = 0, frameH = 0) {
    if (closed) return 0;
    const detList = detections || [];
    if (frameW && frameH) {
      lastFrameW = frameW;
      lastFrameH = frameH;
    }

    let validCount = 0;
    let addedCount = 0;
    let unsupportedSeen = null;

    for (const det of detList) {
      if (!det || !det.grader || !det.cert) continue;
      validCount++;
      const grader = String(det.grader).trim().toUpperCase();
      const cert = String(det.cert).trim();
      const support = checkCardLadderSupport(grader, cert);
      const key = `${grader}:${cert}`;

      if (!itemsByKey.has(key)) {
        const record = {
          key,
          grader,
          cert,
          importable: support.ok,
          clGrader: support.clGrader,
          certUrl: det.certUrl || null,
          format: det.format || null,
          source: det.source || null,
          status: support.ok ? 'loading' : 'unsupported',
          details: null,
        };
        itemsByKey.set(key, record);
        addedCount++;
        if (support.ok) lookupQueue.push(key);
      }
      if (!support.ok) unsupportedSeen = grader;
    }

    setScanHitActive(validCount > 0);

    if (addedCount > 0) {
      renderList();
      notifyItemsChange();
      setHint(`Scanned ${itemsByKey.size} ${itemsByKey.size === 1 ? 'slab' : 'slabs'}`, 'ok');
      pumpLookupQueue();
    }
    if (unsupportedSeen) {
      showNotice(`${unsupportedSeen} slabs aren't supported on Card Ladder and will be skipped when saving to Collection.`, 'warn');
    }
    return addedCount;
  }

  let roiMissStreak = 0;
  let lastMfsrFrames = 0;

  async function tickLiveCamera() {
    if (closed || !cameraActive || !stream || scanInFlight) return;
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    if (!vw || !vh) return;

    scanInFlight = true;
    try {
      const sW = Math.max(240, Math.round(vw * 0.4));
      const sH = Math.min(200, vh);
      if (!sharpCanvas) {
        sharpCanvas = document.createElement('canvas');
        sharpCtx = sharpCanvas.getContext('2d', { willReadFrequently: true });
      }
      sharpCanvas.width = sW;
      sharpCanvas.height = sH;
      sharpCtx.drawImage(videoEl, 0, 0, sW, sH);
      const sharp = measureHorizSharpness(sharpCtx.getImageData(0, 0, sW, sH)).global;
      if (sharp < 18) {
        setHint('Hold steady — camera moving or out of focus', 'warn');
        return;
      }

      setHint('Pan slowly across slabs…');
      let src = null;
      let releaseBmp = null;
      if (typeof createImageBitmap === 'function') {
        try {
          src = await createImageBitmap(videoEl);
          releaseBmp = () => { try { src.close(); } catch { /* ignore */ } };
        } catch {
          src = null;
        }
      }
      if (!src) {
        if (!frameCanvas) {
          frameCanvas = document.createElement('canvas');
          frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });
        }
        frameCanvas.width = vw;
        frameCanvas.height = vh;
        frameCtx.drawImage(videoEl, 0, 0, vw, vh);
        src = frameCanvas;
      }

      const accumulatingBurst = lastMfsrFrames >= 2 && lastMfsrFrames < 8;
      const runFullFrame = (roiMissStreak >= 5 && !accumulatingBurst) || roiMissStreak >= 11;

      try {
        const res = await bridge.scan(src, {
          allowed: allowedGraders,
          thorough: false,
          scanLabels: sharp >= 28,
          detectLabels: true,
          targetRoi: currentTargetRoi,
          seenKeys: [...itemsByKey.keys()],
          runFullFrame,
        });
        if (!closed && cameraActive) {
          const dets = res && Array.isArray(res.detections) ? res.detections : [];
          if (dets.length) {
            roiMissStreak = 0;
            lastMfsrFrames = 0;
            if (typeof bridge.resetMfsr === 'function') bridge.resetMfsr();
          } else {
            lastMfsrFrames = res && typeof res.mfsrFrames === 'number' ? res.mfsrFrames : 0;
            roiMissStreak = runFullFrame ? 0 : roiMissStreak + 1;
          }
          addDetections(dets, res && res.candidateLabels, vw, vh);
        }
      } finally {
        if (releaseBmp) releaseBmp();
      }
    } catch {
      // Ignore transient frame decode errors in live loop
    } finally {
      scanInFlight = false;
    }
  }

  function setScanHitActive(active) {
    if (active && cameraActive && !closed) {
      stage.classList.add('ws-hit');
      stage.setAttribute('data-hit', '1');
      reticleBox.setAttribute('data-hit', '1');
    } else {
      stage.classList.remove('ws-hit');
      stage.removeAttribute('data-hit');
      reticleBox.removeAttribute('data-hit');
    }
  }

  function stopCamera() {
    cameraActive = false;
    stageSizeLocked = false;
    stageOrientationMismatch = false;
    cameraStartedAt = 0;
    roiMissStreak = 0;
    lastMfsrFrames = 0;
    if (typeof bridge.resetMfsr === 'function') bridge.resetMfsr();
    setScanHitActive(false);
    reticleLayer.hidden = true;
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    const trackToReset = activeVideoTrack;
    const wasTorchOn = torchOn;
    activeVideoTrack = null;
    torchSupported = false;
    torchOn = false;
    torchBusy = false;
    torchBtn.disabled = false;
    zoomSupported = false;
    zoomMin = 1;
    zoomMax = 1;
    zoomStep = 0;
    currentZoom = 1;
    lastAppliedZoom = 1;
    pendingZoom = null;
    pinchActive = false;
    pinchEngaged = false;
    pinchStartDist = 0;
    if (trackToReset && wasTorchOn && typeof trackToReset.applyConstraints === 'function') {
      try {
        Promise.resolve(trackToReset.applyConstraints({ advanced: [{ torch: false }] })).catch(() => {});
      } catch { /* ignore */ }
    }
    if (stream) {
      const tracks = typeof stream.getTracks === 'function' ? stream.getTracks() : [];
      for (const track of tracks) {
        try { track.stop(); } catch { /* ignore */ }
      }
      stream = null;
    }
    videoEl.srcObject = null;
    if (sharpCanvas) { sharpCanvas.width = 0; sharpCanvas.height = 0; sharpCanvas = null; sharpCtx = null; }
    if (frameCanvas) { frameCanvas.width = 0; frameCanvas.height = 0; frameCanvas = null; frameCtx = null; }
    renderCameraUiState();
  }

  async function startCamera() {
    if (closed) return;
    cameraActive = true;
    stageSizeLocked = false;
    stageOrientationMismatch = false;
    cameraStartedAt = Date.now();
    activeVideoTrack = null;
    torchSupported = false;
    torchOn = false;
    torchBusy = false;
    torchBtn.disabled = false;
    zoomSupported = false;
    zoomMin = 1;
    zoomMax = 1;
    zoomStep = 0;
    currentZoom = 1;
    lastAppliedZoom = 1;
    pendingZoom = null;
    pinchActive = false;
    pinchEngaged = false;
    pinchStartDist = 0;
    roiMissStreak = 0;
    lastMfsrFrames = 0;
    if (typeof bridge.resetMfsr === 'function') bridge.resetMfsr();
    renderCameraUiState();
    stage.removeAttribute('data-fallback');
    videoEl.hidden = false;
    fallbackBox.hidden = true;
    reticleLayer.hidden = true;
    setHint('Starting camera…');

    if (!getUserMediaFn) {
      stage.setAttribute('data-fallback', '1');
      videoEl.hidden = true;
      fallbackBox.hidden = false;
      reticleLayer.hidden = true;
      setHint('Camera unavailable', 'warn');
      return;
    }
    try {
      bridge.warm().catch(() => {});
      const mediaStream = await acquireCameraStream(getUserMediaFn);
      if (closed || !cameraActive) {
        for (const t of mediaStream.getTracks ? mediaStream.getTracks() : []) {
          try { t.stop(); } catch { /* ignore */ }
        }
        return;
      }
      stream = mediaStream;
      const videoTrack = typeof mediaStream.getVideoTracks === 'function' ? mediaStream.getVideoTracks()[0] : null;
      let caps = null;
      if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
        try { caps = videoTrack.getCapabilities(); } catch { caps = null; }
      }
      activeVideoTrack = videoTrack || null;
      torchSupported = Boolean(
        videoTrack
        && typeof videoTrack.applyConstraints === 'function'
        && caps
        && caps.torch,
      );
      torchOn = false;
      torchBusy = false;
      renderTorchState();

      const zoomCap = caps && caps.zoom && typeof caps.zoom === 'object' ? caps.zoom : null;
      const minZ = zoomCap ? Number(zoomCap.min) : NaN;
      const maxZ = zoomCap ? Number(zoomCap.max) : NaN;
      const stepZ = zoomCap && Number.isFinite(Number(zoomCap.step)) && Number(zoomCap.step) > 0 ? Number(zoomCap.step) : 0;
      zoomSupported = Boolean(
        videoTrack
        && typeof videoTrack.applyConstraints === 'function'
        && Number.isFinite(minZ)
        && Number.isFinite(maxZ)
        && maxZ > minZ,
      );
      if (zoomSupported) {
        zoomMin = minZ;
        zoomMax = maxZ;
        zoomStep = stepZ;
        let settingsZoom = NaN;
        if (typeof videoTrack.getSettings === 'function') {
          try { settingsZoom = Number(videoTrack.getSettings()?.zoom); } catch { settingsZoom = NaN; }
        }
        currentZoom = snapZoom(Number.isFinite(settingsZoom) ? settingsZoom : 1);
        lastAppliedZoom = currentZoom;
      }
      renderZoomState();

      cameraStartedAt = Date.now();
      videoEl.srcObject = stream;
      if (typeof videoEl.play === 'function') {
        try { await videoEl.play(); } catch { /* autoplay fallback */ }
      }
      if (closed || !cameraActive) return;
      syncVideoAspectRatio();
      reticleLayer.hidden = false;
      setHint('Center barcode in frame or pan across slabs');
      if (scanTimer) clearInterval(scanTimer);
      scanTimer = setInterval(tickLiveCamera, 70);
    } catch {
      if (closed || !cameraActive) return;
      stage.setAttribute('data-fallback', '1');
      videoEl.hidden = true;
      fallbackBox.hidden = false;
      reticleLayer.hidden = true;
      setHint('Camera unavailable', 'warn');
    }
  }

  function buildCurrentCsv() {
    const cards = getOrderedItems().map((c) => ({ grader: c.grader, cert: c.cert }));
    const investment = investmentInput.value.trim();
    const notes = notesInput.value.trim();
    return {
      ...buildCardLadderCertCsv(cards, { investment, notes }),
      investment,
      notes,
    };
  }

  async function flushZoomQueue() {
    if (zoomInFlight) return;
    zoomInFlight = true;
    try {
      while (pendingZoom !== null && !closed && cameraActive && zoomSupported && activeVideoTrack) {
        const target = pendingZoom;
        pendingZoom = null;
        const track = activeVideoTrack;
        if (Math.abs(target - lastAppliedZoom) < 0.005) continue;
        const prevApplied = lastAppliedZoom;
        try {
          await track.applyConstraints({ advanced: [{ zoom: target }] });
          if (closed || !cameraActive || activeVideoTrack !== track) break;
          lastAppliedZoom = target;
          if (Math.abs(target - prevApplied) >= 0.02) {
            roiMissStreak = 0;
            lastMfsrFrames = 0;
            if (typeof bridge.resetMfsr === 'function') bridge.resetMfsr();
          }
        } catch {
          if (!closed && cameraActive && activeVideoTrack === track && pendingZoom === null) {
            currentZoom = lastAppliedZoom;
            renderZoomState();
          }
        }
      }
    } finally {
      pendingZoom = null;
      zoomInFlight = false;
    }
  }

  function queueZoom(rawTarget) {
    if (closed || !cameraActive || !zoomSupported || !activeVideoTrack) return;
    const next = snapZoom(rawTarget);
    if (Math.abs(next - currentZoom) < 0.005 && pendingZoom === null) return;
    currentZoom = next;
    renderZoomState();
    pendingZoom = next;
    if (!zoomInFlight) flushZoomQueue();
  }

  function getTouchDist(touches) {
    if (!touches || touches.length < 2) return 0;
    const dx = (touches[1].clientX || 0) - (touches[0].clientX || 0);
    const dy = (touches[1].clientY || 0) - (touches[0].clientY || 0);
    return Math.hypot(dx, dy);
  }

  const PINCH_DEADBAND_PX = 10;

  function onStageTouchStart(e) {
    if (closed || !cameraActive || !zoomSupported) return;
    if (e.touches && e.touches.length === 2) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      const dist = getTouchDist(e.touches);
      if (dist > 0) {
        pinchActive = true;
        pinchEngaged = false;
        pinchStartDist = dist;
        pinchStartZoom = currentZoom;
        renderZoomState();
      }
    }
  }

  function onStageTouchMove(e) {
    if (closed || !cameraActive || !zoomSupported) return;
    if (e.touches && e.touches.length === 2) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      const dist = getTouchDist(e.touches);
      if (!pinchActive || pinchStartDist <= 0) {
        if (dist > 0) {
          pinchActive = true;
          pinchEngaged = false;
          pinchStartDist = dist;
          pinchStartZoom = currentZoom;
          renderZoomState();
        }
        return;
      }
      if (dist > 0) {
        if (!pinchEngaged) {
          if (Math.abs(dist - pinchStartDist) < PINCH_DEADBAND_PX) return;
          pinchEngaged = true;
          pinchStartDist = dist;
          pinchStartZoom = currentZoom;
          renderZoomState();
          return;
        }
        queueZoom(pinchStartZoom * (dist / pinchStartDist));
      }
    }
  }

  function onStageTouchEnd(e) {
    if (!e.touches || e.touches.length < 2) {
      if (pinchActive || pinchEngaged) {
        pinchActive = false;
        pinchEngaged = false;
        pinchStartDist = 0;
        renderZoomState();
      }
    }
  }

  function onStageGesture(e) {
    if (!closed && cameraActive && zoomSupported && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
  }

  function getZoomPresets() {
    const presets = [1, 2, 3].filter((z) => z >= zoomMin - 1e-6 && z <= zoomMax + 1e-6).map((z) => snapZoom(z));
    const dedup = [];
    for (const p of presets) {
      if (!dedup.some((d) => Math.abs(d - p) < 0.02)) dedup.push(p);
    }
    if (!dedup.length) dedup.push(snapZoom(zoomMin));
    return dedup;
  }

  stage.addEventListener('touchstart', onStageTouchStart, { passive: false });
  stage.addEventListener('touchmove', onStageTouchMove, { passive: false });
  stage.addEventListener('touchend', onStageTouchEnd);
  stage.addEventListener('touchcancel', onStageTouchEnd);
  stage.addEventListener('gesturestart', onStageGesture, { passive: false });
  stage.addEventListener('gesturechange', onStageGesture, { passive: false });

  zoomPill.addEventListener('touchstart', (e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
  }, { passive: true });
  zoomPill.addEventListener('click', (e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    if (closed || !cameraActive || !zoomSupported) return;
    const presets = getZoomPresets();
    const matchIdx = presets.findIndex((p) => Math.abs(p - currentZoom) < 0.05);
    const nextZoom = matchIdx === -1 ? presets[0] : presets[(matchIdx + 1) % presets.length];
    queueZoom(nextZoom);
  });

  torchBtn.addEventListener('click', async () => {
    if (closed || !cameraActive || !torchSupported || !activeVideoTrack || torchBusy) return;
    const prev = torchOn;
    const next = !prev;
    const targetTrack = activeVideoTrack;
    torchBusy = true;
    torchBtn.disabled = true;
    torchOn = next;
    renderTorchState();
    try {
      await targetTrack.applyConstraints({ advanced: [{ torch: next }] });
      if (closed || !cameraActive || activeVideoTrack !== targetTrack) {
        if (torchOn) {
          torchOn = false;
          renderTorchState();
        }
        try {
          await targetTrack.applyConstraints({ advanced: [{ torch: false }] });
        } catch { /* ignore */ }
      }
    } catch {
      if (!closed && cameraActive && activeVideoTrack === targetTrack) {
        torchOn = prev;
        renderTorchState();
      }
    } finally {
      torchBusy = false;
      torchBtn.disabled = false;
    }
  });

  stopCameraBtn.addEventListener('click', () => stopCamera());
  resumeCameraBtn.addEventListener('click', () => startCamera());

  clearBtn.addEventListener('click', () => {
    closeActiveLightbox();
    centeringQueue.length = 0;
    itemsByKey.clear();
    expandedKeys.clear();
    showNotice('');
    renderList();
    notifyItemsChange();
  });

  exportBtn.addEventListener('click', () => {
    const built = buildCurrentCsv();
    if (!built.imported.length) {
      showNotice('No Card Ladder-supported slabs to export.', 'warn');
      return;
    }
    try {
      if (onExportCsv) {
        onExportCsv(built);
      } else {
        triggerCsvDownload(built.csv, 'cardladder-scanned-slabs.csv');
      }
      showNotice(`Exported ${built.imported.length} ${built.imported.length === 1 ? 'slab' : 'slabs'} to CSV.`, 'ok');
    } catch (err) {
      showNotice((err && err.message) || 'Could not export CSV.', 'error');
    }
  });

  saveBtn.addEventListener('click', async () => {
    if (saving || closed) return;
    const built = buildCurrentCsv();
    if (!built.imported.length) {
      showNotice('No Card Ladder-supported slabs to save to Collection.', 'warn');
      return;
    }
    saving = true;
    showNotice('');
    renderList();
    try {
      if (onSaveToCollection) {
        const res = await onSaveToCollection({
          cards: built.imported,
          csv: built.csv,
          imported: built.imported,
          skipped: built.skipped,
          investment: built.investment,
          notes: built.notes,
        });
        if (res && res.ok === false) {
          saving = false;
          if (!closed) {
            renderList();
            showNotice(res.error || 'Failed to hand off CSV to Card Ladder Collection.', 'error');
          }
          return;
        }
      }
      saving = false;
      if (!closed) renderList();
    } catch (err) {
      saving = false;
      if (!closed) {
        renderList();
        showNotice((err && err.message) || 'Failed to hand off CSV to Card Ladder Collection.', 'error');
      }
    }
  });

  function close() {
    if (closed) return;
    closed = true;
    closeActiveLightbox();
    centeringQueue.length = 0;
    videoEl.removeEventListener('loadedmetadata', syncVideoAspectRatio);
    videoEl.removeEventListener('resize', syncVideoAspectRatio);
    stage.removeEventListener('touchstart', onStageTouchStart);
    stage.removeEventListener('touchmove', onStageTouchMove);
    stage.removeEventListener('touchend', onStageTouchEnd);
    stage.removeEventListener('touchcancel', onStageTouchEnd);
    stage.removeEventListener('gesturestart', onStageGesture);
    stage.removeEventListener('gesturechange', onStageGesture);
    stopCamera();
    try { bridge.terminate(); } catch { /* ignore */ }
    if (host.parentNode) host.remove();
    if (onClose) onClose({ items: getOrderedItems(), investment: investmentInput.value.trim(), notes: notesInput.value.trim() });
  }

  // Enqueue any initial items that haven't been looked up or centered yet
  for (const item of itemsByKey.values()) {
    if (item.importable && item.status === 'loading') {
      lookupQueue.push(item.key);
    } else if (scannerSettings.centeringEnabled && canInspectCentering(item) && (!item.centering || item.centering.status !== 'ready')) {
      enqueueCenteringForItem(item);
    }
  }

  renderList();
  if (lookupQueue.length) pumpLookupQueue();
  if (centeringQueue.length) pumpCenteringQueue();
  if (cameraActive) startCamera();
  else renderCameraUiState();

  return {
    host,
    shadowRoot: shadow,
    close,
    stopCamera,
    startCamera,
    resumeScanning: startCamera,
    addDetections,
    setTheme,
    showNotice,
    getState: () => ({
      closed,
      cameraActive,
      torchSupported,
      torchOn,
      zoomSupported,
      zoom: currentZoom,
      settings: {
        psaGrades: [...scannerSettings.psaGrades],
        showBackFirst: Boolean(scannerSettings.showBackFirst),
        centeringEnabled: Boolean(scannerSettings.centeringEnabled),
      },
      items: getOrderedItems(),
      lastFrameW,
      lastFrameH,
      investment: investmentInput.value.trim(),
      notes: notesInput.value.trim(),
    }),
  };
}
