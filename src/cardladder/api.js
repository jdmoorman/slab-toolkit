/**
 * Card Ladder live cert & Pop Report enrichment client (`httpcertlookup` -> `httpprofile`).
 *
 * Runs completely inside the userscript's isolated content world (no `unsafeWindow`,
 * no inline `<script>` injection) by reading Card Ladder's cached Firebase Auth and
 * App Check tokens from same-origin IndexedDB (`https://app.cardladder.com`).
 */
import { cardLadderCertGrader, isValidCardLadderCert } from '../config.js';

export const CL_FUNCTIONS_BASE = 'https://us-central1-cardladder-71d53.cloudfunctions.net';
export const CL_FIREBASE_APP_ID = '1:596818502949:web:25bbe6643409101bd8e6cc';
export const CL_FIREBASE_APP_NAME = '[DEFAULT]';
export const CL_AUTH_IDB_NAME = 'firebaseLocalStorageDb';
export const CL_AUTH_IDB_STORE = 'firebaseLocalStorage';
export const CL_APPCHECK_IDB_NAME = 'firebase-app-check-database';
export const CL_APPCHECK_IDB_STORE = 'firebase-app-check-store';
export const CL_APPCHECK_COMPOSITE_KEY = `${CL_FIREBASE_APP_ID}-${CL_FIREBASE_APP_NAME}`;

const PROFILE_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_CALLABLE_TIMEOUT_MS = 12000;
const TOKEN_EXPIRY_SKEW_MS = 15000;

const profileCache = new Map();
const inflightProfiles = new Map();
const estimateCache = new Map();
const inflightEstimates = new Map();
const collectionCardCache = new Map();
const inflightCollectionCards = new Map();

export function clearProfileCache() {
  profileCache.clear();
  inflightProfiles.clear();
  estimateCache.clear();
  inflightEstimates.clear();
  collectionCardCache.clear();
  inflightCollectionCards.clear();
}

/**
 * Safety guard: returns true only for genuine per-cert PSA CloudFront slab scans
 * (`https://d1htnxwo4o0jhw.cloudfront.net/cert/...`), never generic Card Ladder stock images.
 */
export function isPsaCertScanUrl(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  return /^https?:\/\/[^/\s]*cloudfront\.net\/cert\//i.test(trimmed);
}

function toHttpUrl(val) {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (!trimmed) return null;
  return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : null;
}

/**
 * Open an existing IndexedDB database in read-only fashion without creating a new empty DB
 * if it does not yet exist on the origin.
 */
function openExistingIdb(idb, dbName) {
  if (!idb || typeof idb.open !== 'function') return Promise.resolve(null);
  return new Promise((resolve) => {
    let created = false;
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    let req;
    try {
      req = idb.open(dbName);
    } catch {
      finish(null);
      return;
    }
    req.onupgradeneeded = (ev) => {
      const oldVer = ev && typeof ev.oldVersion === 'number' ? ev.oldVersion : 0;
      if (oldVer === 0) {
        created = true;
        try {
          if (req.transaction && typeof req.transaction.abort === 'function') {
            req.transaction.abort();
          }
        } catch { /* ignore */ }
      }
    };
    req.onsuccess = () => {
      const db = req.result || null;
      if (created) {
        try { if (db && typeof db.close === 'function') db.close(); } catch { /* ignore */ }
        finish(null);
        return;
      }
      finish(db);
    };
    req.onerror = () => finish(null);
    req.onblocked = () => finish(null);
  });
}

function readAllFromStore(db, storeName) {
  if (!db) return Promise.resolve([]);
  return new Promise((resolve) => {
    let closed = false;
    const safeClose = () => {
      if (closed) return;
      closed = true;
      try { if (typeof db.close === 'function') db.close(); } catch { /* ignore */ }
    };
    try {
      if (db.objectStoreNames && typeof db.objectStoreNames.contains === 'function' && !db.objectStoreNames.contains(storeName)) {
        safeClose();
        resolve([]);
        return;
      }
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      if (typeof store.getAll === 'function') {
        const req = store.getAll();
        req.onsuccess = () => {
          const res = Array.isArray(req.result) ? req.result : [];
          safeClose();
          resolve(res);
        };
        req.onerror = () => { safeClose(); resolve([]); };
      } else if (typeof store.openCursor === 'function') {
        const out = [];
        const req = store.openCursor();
        req.onsuccess = (ev) => {
          const cursor = (ev && ev.target && ev.target.result) || req.result;
          if (cursor) {
            out.push(cursor.value);
            cursor.continue();
          } else {
            safeClose();
            resolve(out);
          }
        };
        req.onerror = () => { safeClose(); resolve([]); };
      } else {
        safeClose();
        resolve([]);
      }
    } catch {
      safeClose();
      resolve([]);
    }
  });
}

function readKeyFromStore(db, storeName, key) {
  if (!db) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      if (db.objectStoreNames && typeof db.objectStoreNames.contains === 'function' && !db.objectStoreNames.contains(storeName)) {
        resolve(null);
        return;
      }
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Read the signed-in Card Ladder Firebase Auth ID token from `firebaseLocalStorageDb`.
 * Returns `null` if unavailable or expired.
 */
export async function readFirebaseAuthToken(opts = {}) {
  const idb = opts.indexedDB !== undefined
    ? opts.indexedDB
    : (typeof indexedDB !== 'undefined' ? indexedDB : null);
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const db = await openExistingIdb(idb, CL_AUTH_IDB_NAME);
  if (!db) return null;

  const rows = await readAllFromStore(db, CL_AUTH_IDB_STORE);
  let fallback = null;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const val = row.value && typeof row.value === 'object' ? row.value : row;
    const mgr = val && val.stsTokenManager && typeof val.stsTokenManager === 'object'
      ? val.stsTokenManager
      : null;
    const token = mgr && typeof mgr.accessToken === 'string' && mgr.accessToken.trim()
      ? mgr.accessToken.trim()
      : null;
    if (!token) continue;
    const exp = Number(mgr.expirationTime);
    if (Number.isFinite(exp) && exp > 0) {
      if (now + TOKEN_EXPIRY_SKEW_MS < exp) return token;
      continue;
    }
    if (!fallback) fallback = token;
  }
  return fallback;
}

/**
 * Read Card Ladder's cached Firebase App Check token from `firebase-app-check-database`.
 * Returns `null` if unavailable or expired.
 */
export async function readFirebaseAppCheckToken(opts = {}) {
  const idb = opts.indexedDB !== undefined
    ? opts.indexedDB
    : (typeof indexedDB !== 'undefined' ? indexedDB : null);
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const db = await openExistingIdb(idb, CL_APPCHECK_IDB_NAME);
  if (!db) return null;

  const extractValid = (entry) => {
    if (!entry || typeof entry !== 'object') return null;
    const val = entry.value && typeof entry.value === 'object' ? entry.value : entry;
    const token = typeof val.token === 'string' && val.token.trim() ? val.token.trim() : null;
    if (!token) return null;
    const exp = Number(val.expireTimeMillis);
    if (Number.isFinite(exp) && exp > 0 && now + TOKEN_EXPIRY_SKEW_MS >= exp) {
      return null;
    }
    return token;
  };

  try {
    const direct = await readKeyFromStore(db, CL_APPCHECK_IDB_STORE, CL_APPCHECK_COMPOSITE_KEY);
    const directToken = extractValid(direct);
    if (directToken) {
      try { if (typeof db.close === 'function') db.close(); } catch { /* ignore */ }
      return directToken;
    }
  } catch { /* fall through to scan */ }

  const rows = await readAllFromStore(db, CL_APPCHECK_IDB_STORE);
  for (const row of rows) {
    const tok = extractValid(row);
    if (tok) return tok;
  }
  return null;
}

/** Read both Firebase Auth and App Check tokens from same-origin IndexedDB without throwing. */
export async function readCardLadderTokens(opts = {}) {
  const [authRes, appCheckRes] = await Promise.allSettled([
    readFirebaseAuthToken(opts),
    readFirebaseAppCheckToken(opts),
  ]);
  return {
    authToken: authRes.status === 'fulfilled' ? authRes.value : null,
    appCheckToken: appCheckRes.status === 'fulfilled' ? appCheckRes.value : null,
  };
}

/**
 * Invoke a Card Ladder Firebase HTTPS callable function (`POST .../name`).
 */
export async function callCardLadderFunction(name, payload, opts = {}) {
  const fetchFn = opts.fetch || (typeof fetch === 'function' ? fetch : null);
  if (!fetchFn) {
    throw Object.assign(new Error('fetch is unavailable'), { code: 'unavailable' });
  }
  const tokens = opts.tokens || await readCardLadderTokens(opts);
  const headers = { 'Content-Type': 'application/json' };
  if (tokens && tokens.authToken) {
    headers.Authorization = `Bearer ${tokens.authToken}`;
  }
  if (tokens && tokens.appCheckToken) {
    headers['X-Firebase-AppCheck'] = tokens.appCheckToken;
  }

  const base = opts.baseUrl || CL_FUNCTIONS_BASE;
  const url = `${base}/${encodeURIComponent(name)}`;
  const timeoutMs = opts.timeoutMs || DEFAULT_CALLABLE_TIMEOUT_MS;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let res;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ data: payload == null ? {} : payload }),
      signal: controller ? controller.signal : undefined,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }

  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }

  if (!res.ok) {
    const errMsg = (json && json.error && json.error.message) || `HTTP ${res.status}`;
    const errCode = (json && json.error && json.error.status) || `http_${res.status}`;
    throw Object.assign(new Error(errMsg), { status: res.status, code: errCode });
  }
  if (json && json.error) {
    throw Object.assign(new Error(json.error.message || 'Callable error'), {
      status: res.status,
      code: json.error.status || 'callable_error',
    });
  }
  if (!json || typeof json !== 'object') {
    throw Object.assign(new Error('Empty callable response'), { status: res.status, code: 'invalid_response' });
  }
  const data = json.result !== undefined ? json.result : json.data;
  if (data === undefined) {
    throw Object.assign(new Error('Missing result in callable response'), { status: res.status, code: 'invalid_response' });
  }
  return data;
}

/** Parse a Card Ladder grade code (`'g10'`, `'g9.5'`, `'10'`, `'A'`) into a numeric rank for sorting. */
export function parseGradeRank(grade, label = '') {
  const raw = String(label || grade || '').trim();
  const m = raw.match(/^(?:g|psa|bgs|cgc|sgc)?\s*(\d+(?:\.\d+)?)\b/i);
  if (m) return parseFloat(m[1]);
  if (/^a(?:uth)?$/i.test(raw)) return -1;
  return -2;
}

/** Format a human-readable grade label (`'g10'` -> `'10'`, with optional qualifier/auto suffix). */
export function formatGradeLabel(grade, label = '', qualifierType = null, autographGrade = null) {
  let base = String(label || '').trim();
  if (!base) {
    const raw = String(grade == null ? '' : grade).trim();
    const m = raw.match(/^g(\d+(?:\.\d+)?)$/i);
    base = m ? m[1] : (/^a$/i.test(raw) ? 'Auth' : raw.toUpperCase());
  }
  const parts = [base];
  if (qualifierType) parts.push(String(qualifierType).trim().toUpperCase());
  if (autographGrade) {
    const ag = String(autographGrade).trim().replace(/^g/i, '');
    parts.push(`Auto ${ag}`);
  }
  return parts.filter(Boolean).join(' ');
}

function toFinitePositive(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toFiniteNonNegInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** Normalize a date value (ISO string, epoch ms/s, Date, or Firestore timestamp) into a clean ISO string or null. */
export function normalizeSaleDate(val) {
  if (val == null || val === '') return null;
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? null : val.toISOString();
  }
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return null;
    const ms = val < 1e11 ? val * 1000 : val;
    const dt = new Date(ms);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const dt = new Date(trimmed);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  if (typeof val === 'object') {
    if (typeof val.toDate === 'function') {
      try {
        const dt = val.toDate();
        return dt instanceof Date && !Number.isNaN(dt.getTime()) ? dt.toISOString() : null;
      } catch {
        return null;
      }
    }
    const secs = Number(val._seconds != null ? val._seconds : val.seconds);
    if (Number.isFinite(secs) && secs > 0) {
      const dt = new Date(secs * 1000);
      return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
    }
  }
  return null;
}

/** Normalize a single grade entry from `httpprofile`'s `graders[].grades[]` array. */
export function normalizeProfileGradeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const grade = entry.grade == null ? '' : String(entry.grade).trim();
  if (!grade && !entry.label) return null;
  const label = formatGradeLabel(grade, entry.label);
  const rawDate = entry.lastSaleDate != null
    ? entry.lastSaleDate
    : (entry.lastSoldDate != null ? entry.lastSoldDate : (entry.dateSold != null ? entry.dateSold : entry.date));
  return {
    grade,
    label,
    rank: parseGradeRank(grade, label),
    clValue: toFinitePositive(entry.clValue),
    lastSold: toFinitePositive(entry.price),
    lastSoldDate: normalizeSaleDate(rawDate),
    pop: toFiniteNonNegInt(entry.value),
  };
}

/**
 * Pick up to 3 compact key grade chips (`10`, `9`, `8` — or `10`, `9.5`, `9` when half-grades exist)
 * prioritizing grades that carry a Card Ladder Value or Last Sold price while always retaining
 * the scanned grade when present.
 */
export function selectKeyGrades(allGrades, scannedGrade = '', maxCount = 3) {
  if (!Array.isArray(allGrades) || !allGrades.length) return [];
  const normScanned = String(scannedGrade || '').trim().toLowerCase();
  const valued = allGrades.filter((g) => g && (g.clValue != null || g.lastSold != null));
  const pool = valued.length ? valued : allGrades;

  const picked = [];
  const seen = new Set();
  const add = (item) => {
    if (!item || picked.length >= maxCount) return;
    const key = String(item.grade || item.label).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    picked.push(item);
  };

  // Prefer flagship benchmark grades first (10, 9.5, 9, 8)
  for (const targetRank of [10, 9.5, 9, 8]) {
    const hit = pool.find((g) => g.rank === targetRank);
    if (hit) add(hit);
  }
  // Always ensure the scanned grade itself is included if present in allGrades
  if (normScanned) {
    const scannedEntry = pool.find((g) => String(g.grade || '').toLowerCase() === normScanned)
      || allGrades.find((g) => String(g.grade || '').toLowerCase() === normScanned);
    if (scannedEntry && !seen.has(String(scannedEntry.grade || scannedEntry.label).toLowerCase())) {
      if (picked.length < maxCount) add(scannedEntry);
      else if (picked.length > 0) picked[picked.length - 1] = scannedEntry;
    }
  }
  for (const g of pool) {
    if (picked.length >= maxCount) break;
    add(g);
  }

  picked.sort((a, b) => b.rank - a.rank);
  return picked;
}

/** Resolve the best thumbnail URL from `profile.comboImages` or fallback `profile.image`. */
export function resolveProfileImage(profile, clGrader, grade, popType = 'base') {
  if (!profile || typeof profile !== 'object') return null;
  const combo = profile.comboImages;
  if (combo && typeof combo === 'object' && clGrader && grade != null && grade !== '') {
    const g = String(clGrader).toLowerCase();
    const gr = String(grade);
    const exactKey = `${g}|${gr}|${popType || 'base'}`;
    if (typeof combo[exactKey] === 'string' && combo[exactKey]) return combo[exactKey];
    const baseKey = `${g}|${gr}|base`;
    if (typeof combo[baseKey] === 'string' && combo[baseKey]) return combo[baseKey];
  }
  return typeof profile.image === 'string' && profile.image ? profile.image : null;
}

function buildFallbackLabel(profile, certRes) {
  if (profile && typeof profile.label === 'string' && profile.label.trim()) {
    return profile.label.trim();
  }
  if (certRes && typeof certRes.label === 'string' && certRes.label.trim()) {
    return certRes.label.trim();
  }
  if (profile && typeof profile === 'object') {
    const parts = [
      profile.year,
      profile.set,
      profile.subject,
      profile.variation,
      profile.number ? `#${profile.number}` : '',
    ].filter((p) => p != null && String(p).trim() !== '');
    if (parts.length) return parts.map((p) => String(p).trim()).join(' ');
  }
  return '';
}

async function fetchProfileCached(profileId, opts = {}) {
  const key = String(profileId || '').trim();
  if (!key) return null;
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const useCache = opts.useCache !== false;
  if (useCache) {
    const cached = profileCache.get(key);
    if (cached && now - cached.cachedAt < PROFILE_CACHE_TTL_MS) {
      return cached.data;
    }
    const inflight = inflightProfiles.get(key);
    if (inflight) return inflight;
  }

  const req = callCardLadderFunction('httpprofile', { profileId: key }, opts)
    .then((data) => {
      if (useCache && data && typeof data === 'object') {
        profileCache.set(key, { data, cachedAt: typeof opts.now === 'function' ? opts.now() : Date.now() });
      }
      return data;
    })
    .finally(() => {
      inflightProfiles.delete(key);
    });

  if (useCache) inflightProfiles.set(key, req);
  return req;
}

async function fetchEstimateCached(params, opts = {}) {
  const profileId = String(params && params.profileId || '').trim();
  const grader = String(params && params.grader || '').trim().toLowerCase();
  const grade = String(params && params.grade || '').trim();
  if (!profileId || !grader || !grade) return null;
  const qualifierType = params.qualifierType || null;
  const autographGrade = params.autographGrade || null;
  const key = `${profileId}|${grader}|${grade}|${qualifierType || ''}|${autographGrade || ''}`;
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const useCache = opts.useCache !== false;
  if (useCache) {
    const cached = estimateCache.get(key);
    if (cached && now - cached.cachedAt < PROFILE_CACHE_TTL_MS) {
      return cached.data;
    }
    const inflight = inflightEstimates.get(key);
    if (inflight) return inflight;
  }

  const req = callCardLadderFunction(
    'httpcardestimate',
    { profileId, grader, grade, qualifierType, autographGrade },
    opts,
  )
    .then((data) => {
      if (useCache && data && typeof data === 'object') {
        estimateCache.set(key, { data, cachedAt: typeof opts.now === 'function' ? opts.now() : Date.now() });
      }
      return data;
    })
    .finally(() => {
      inflightEstimates.delete(key);
    });

  if (useCache) inflightEstimates.set(key, req);
  return req;
}

async function fetchCollectionCardCached(grader, cert, opts = {}) {
  const cleanGrader = String(grader || '').trim().toLowerCase();
  const cleanCert = String(cert || '').trim();
  if (!cleanGrader || !cleanCert) return null;
  const key = `${cleanGrader}|${cleanCert}`;
  const now = typeof opts.now === 'function' ? opts.now() : Date.now();
  const useCache = opts.useCache !== false;
  if (useCache) {
    const cached = collectionCardCache.get(key);
    if (cached && now - cached.cachedAt < PROFILE_CACHE_TTL_MS) {
      return cached.data;
    }
    const inflight = inflightCollectionCards.get(key);
    if (inflight) return inflight;
  }

  const req = callCardLadderFunction(
    'httpbuildcollectioncard',
    { cert: cleanCert, grader: cleanGrader },
    opts,
  )
    .then((data) => {
      if (useCache && data && typeof data === 'object') {
        collectionCardCache.set(key, { data, cachedAt: typeof opts.now === 'function' ? opts.now() : Date.now() });
      }
      return data;
    })
    .finally(() => {
      inflightCollectionCards.delete(key);
    });

  if (useCache) inflightCollectionCards.set(key, req);
  return req;
}

/**
 * Look up live Card Ladder card details + full Pop Report + last sale date for a scanned slab:
 *   `httpcertlookup({ cert, grader, includeProfile: true })`
 *     -> parallel `httpprofile({ profileId })` + `httpcardestimate({ profileId, grader, grade })`
 *        (+ `httpbuildcollectioncard({ cert, grader })` for PSA per-cert full-res front/back scans)
 *
 * Always resolves (never rejects) with `{ ok, ... }` so scanning & CSV import are never blocked.
 */
export async function lookupCardLadderSlab(grader, cert, opts = {}) {
  const cleanGrader = String(grader || '').trim().toUpperCase();
  const cleanCert = String(cert == null ? '' : cert).trim();
  const clGrader = cardLadderCertGrader(cleanGrader);

  if (!clGrader) {
    return { ok: false, reason: 'unsupported_grader', grader: cleanGrader, cert: cleanCert };
  }
  if (!isValidCardLadderCert(clGrader, cleanCert)) {
    return { ok: false, reason: 'invalid_cert', grader: cleanGrader, cert: cleanCert, clGrader };
  }

  try {
    const tokens = opts.tokens || await readCardLadderTokens(opts);
    const callOpts = { ...opts, tokens };

    const certRes = await callCardLadderFunction(
      'httpcertlookup',
      { cert: cleanCert, grader: clGrader, includeProfile: true },
      callOpts,
    );
    if (!certRes || typeof certRes !== 'object') {
      return { ok: false, reason: 'not_found', grader: cleanGrader, cert: cleanCert, clGrader };
    }

    const profileId = (certRes.profile && certRes.profile.canonicalProfileId) || certRes.profileId || null;
    const estimateProfileId = certRes.profileId || profileId || null;
    const rawGrade = certRes.grade == null ? '' : String(certRes.grade).trim();
    const qualifierType = certRes.qualifierType || null;
    const autographGrade = certRes.autographGrade || null;
    const popType = qualifierType ? 'qualifier' : (autographGrade ? 'autograph' : 'base');

    let profile = certRes.profile && typeof certRes.profile === 'object' ? certRes.profile : null;
    let estimate = null;
    let collectionCard = null;

    const [profileSettled, estimateSettled, collectionSettled] = await Promise.allSettled([
      profileId ? fetchProfileCached(profileId, callOpts) : Promise.resolve(null),
      estimateProfileId && rawGrade
        ? fetchEstimateCached(
          { profileId: estimateProfileId, grader: clGrader, grade: rawGrade, qualifierType, autographGrade },
          callOpts,
        )
        : Promise.resolve(null),
      clGrader === 'psa'
        ? fetchCollectionCardCached(clGrader, cleanCert, callOpts)
        : Promise.resolve(null),
    ]);
    if (profileSettled.status === 'fulfilled' && profileSettled.value && typeof profileSettled.value === 'object') {
      profile = profileSettled.value;
    }
    if (estimateSettled.status === 'fulfilled' && estimateSettled.value && typeof estimateSettled.value === 'object') {
      estimate = estimateSettled.value;
    }
    if (collectionSettled.status === 'fulfilled' && collectionSettled.value && typeof collectionSettled.value === 'object') {
      collectionCard = collectionSettled.value;
    }

    const gradersArr = profile && Array.isArray(profile.graders) ? profile.graders : [];
    const graderSection = gradersArr.find((g) => g && String(g.grader || '').toLowerCase() === clGrader) || null;
    const rawGradesList = graderSection
      ? (popType === 'qualifier' && Array.isArray(graderSection.qualifierGrades) && graderSection.qualifierGrades.length
        ? graderSection.qualifierGrades
        : (popType === 'autograph' && Array.isArray(graderSection.autoGrades) && graderSection.autoGrades.length
          ? graderSection.autoGrades
          : (Array.isArray(graderSection.grades) ? graderSection.grades : [])))
      : [];

    const allGrades = rawGradesList
      .map(normalizeProfileGradeEntry)
      .filter(Boolean)
      .sort((a, b) => b.rank - a.rank);

    const normRawGrade = rawGrade.toLowerCase();
    const matchedGrade = allGrades.find((g) => g.grade.toLowerCase() === normRawGrade) || null;
    const gradeLabel = formatGradeLabel(
      rawGrade,
      matchedGrade ? matchedGrade.label : '',
      qualifierType,
      autographGrade,
    );
    const label = buildFallbackLabel(profile, certRes);

    if (!label && !profileId && !rawGrade) {
      return { ok: false, reason: 'not_found', grader: cleanGrader, cert: cleanCert, clGrader };
    }

    const gemRate = profile && Number.isFinite(Number(profile.gemRate)) ? Number(profile.gemRate) : null;
    const totalPopulation = profile ? toFiniteNonNegInt(profile.totalPopulation) : null;
    const totalGems = profile ? toFiniteNonNegInt(profile.totalGems) : null;

    const year = profile && profile.year != null ? String(profile.year).trim() : '';
    const set = profile && profile.set != null ? String(profile.set).trim() : '';
    const subject = profile && (profile.subject != null || profile.player != null)
      ? String(profile.subject != null ? profile.subject : profile.player).trim()
      : '';
    const variation = profile && profile.variation != null ? String(profile.variation).trim() : '';
    const number = profile && profile.number != null ? String(profile.number).trim() : '';
    const cardSet = [year, set].filter(Boolean).join(' ').trim();
    const subjectWithVar = subject
      ? (variation && !subject.toLowerCase().includes(variation.toLowerCase()) ? `${subject}-${variation}` : subject)
      : variation;
    const cardName = [subjectWithVar, number ? `#${number}` : ''].filter(Boolean).join(' ').trim();

    const estValue = estimate ? toFinitePositive(estimate.estimatedValue) : null;
    const estLastPrice = estimate ? toFinitePositive(estimate.lastSalePrice) : null;
    const estLastDate = estimate ? normalizeSaleDate(estimate.lastSaleDate) : null;

    const clValue = (matchedGrade && matchedGrade.clValue != null) ? matchedGrade.clValue : estValue;
    const lastSold = (matchedGrade && matchedGrade.lastSold != null) ? matchedGrade.lastSold : estLastPrice;
    const lastSoldDate = estLastDate || (matchedGrade && matchedGrade.lastSoldDate) || null;

    const certFrontImageUrl = toHttpUrl(collectionCard && (collectionCard.imageUrl || collectionCard.image))
      || toHttpUrl(certRes && (certRes.imageUrl || certRes.image))
      || null;
    const certBackImageUrl = toHttpUrl(collectionCard && (collectionCard.imageBackUrl || collectionCard.imageBack))
      || toHttpUrl(certRes && (certRes.imageBackUrl || certRes.imageBack))
      || null;
    const profileImageUrl = resolveProfileImage(profile, clGrader, rawGrade, popType);
    const imageUrl = isPsaCertScanUrl(certFrontImageUrl)
      ? certFrontImageUrl
      : (profileImageUrl || certFrontImageUrl || null);

    return {
      ok: true,
      grader: cleanGrader,
      clGrader,
      cert: cleanCert,
      label: label || `${cleanGrader} #${cleanCert}`,
      year,
      set,
      subject,
      variation,
      number,
      cardSet,
      cardName,
      grade: rawGrade,
      gradeLabel,
      qualifierType,
      autographGrade,
      popType,
      clValue,
      lastSold,
      lastSoldDate,
      pop: matchedGrade ? matchedGrade.pop : null,
      totalPopulation,
      totalGems,
      gemRate,
      imageUrl,
      certFrontImageUrl,
      certBackImageUrl,
      profileId,
      keyGrades: selectKeyGrades(allGrades, rawGrade, 3),
      allGrades,
    };
  } catch (err) {
    return {
      ok: false,
      reason: (err && err.code) || 'lookup_failed',
      error: (err && err.message) || String(err),
      grader: cleanGrader,
      clGrader,
      cert: cleanCert,
    };
  }
}
