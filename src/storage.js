import {
  CACHE_MAX,
  DEEP_GAP_MS,
  DEFAULT_GRADERS,
  DEFAULT_SETTINGS,
  NEG_TTL_MS,
  SCAN_CONCURRENCY,
  STORE_PREFIX,
  VIEWED_MAX,
  sleep,
  warn,
} from './config.js';
import { hasGM4 } from './network.js';

// ---------------------------------------------------------------------------
// Storage (GM storage when available, localStorage otherwise)
// ---------------------------------------------------------------------------
export const store = {
  async getRaw(key) {
    try {
      if (hasGM4('getValue')) return await GM.getValue(STORE_PREFIX + key);
      if (typeof GM_getValue === 'function') return GM_getValue(STORE_PREFIX + key);
      return localStorage.getItem(STORE_PREFIX + key);
    } catch (e) {
      warn('storage read failed', e);
      return undefined;
    }
  },
  async get(key, fallback) {
    try {
      const v = await store.getRaw(key);
      if (v === undefined || v === null) return fallback;
      return typeof v === 'string' ? JSON.parse(v) : v;
    } catch (e) {
      warn('storage read failed', e);
      return fallback;
    }
  },
  async set(key, value) {
    const s = JSON.stringify(value);
    try {
      if (hasGM4('setValue')) await GM.setValue(STORE_PREFIX + key, s);
      else if (typeof GM_setValue === 'function') GM_setValue(STORE_PREFIX + key, s);
      else localStorage.setItem(STORE_PREFIX + key, s);
    } catch (e) {
      warn('storage write failed', e);
    }
  },
};

/** Small IndexedDB key/value store on the eBay origin, used to cache the ~1 MB decoder binary. */
export function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('psa-cert-finder', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('kv', mode);
      const req = fn(tx.objectStore('kv'));
      tx.oncomplete = () => { db.close(); resolve(req && req.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
      tx.onabort = () => { db.close(); reject(tx.error || new Error('idb aborted')); };
    };
  });
}
export const idbGet = (k) => idb('readonly', (s) => s.get(k)).catch(() => null);
export const idbPut = (k, v) => idb('readwrite', (s) => s.put(v, k)).catch(() => null);

// ---------------------------------------------------------------------------
// Shared runtime state & UI hooks (keeps module graph strictly acyclic)
// ---------------------------------------------------------------------------
export const status = { decoder: 'not loaded', deepPaused: false, notice: '' };

export const appState = {
  settings: {
    ...DEFAULT_SETTINGS,
    graders: { ...DEFAULT_GRADERS },
  },
  cache: {}, // itemId -> { c: certs[], s: source, i: imgId, t: time, d: deepDone }
  viewed: {}, // itemId -> timestamp
  onRenderAllExtra: null,
};

export const recsById = new Map(); // itemId -> [rec]
export const elToRec = new WeakMap();
export const anchorToCard = new WeakMap();
export const inflight = new Map(); // itemId -> 'scan' | 'deep'

const uiCallbacks = {
  render: () => {},
  updatePanel: () => {},
};

export function setUiCallbacks(cbs) {
  if (cbs.render) uiCallbacks.render = cbs.render;
  if (cbs.updatePanel) uiCallbacks.updatePanel = cbs.updatePanel;
}

export function notifyPanelUpdate() {
  uiCallbacks.updatePanel();
}

export function notifyRenderRec(rec) {
  uiCallbacks.render(rec);
}

// ---------------------------------------------------------------------------
// Task queues
// ---------------------------------------------------------------------------
export function makeQueue(concurrency, gapMs = 0) {
  const jobs = [];
  let running = 0;
  const pump = () => {
    while (running < concurrency && jobs.length) {
      const { job, resolve, reject } = jobs.shift();
      running++;
      Promise.resolve()
        .then(job)
        .then(resolve, reject)
        .then(() => (gapMs > 0 ? sleep(gapMs) : undefined))
        .then(() => { running--; pump(); notifyPanelUpdate(); });
    }
  };
  return {
    push(job) { jobs.push({ job, resolve: () => {}, reject: (e) => warn('job failed', e) }); pump(); },
    run(job) { return new Promise((resolve, reject) => { jobs.push({ job, resolve, reject }); pump(); }); },
    get size() { return jobs.length + running; },
  };
}

export const scanQueue = makeQueue(SCAN_CONCURRENCY);
export const decodeQueue = makeQueue(1);
export const deepQueue = makeQueue(1, DEEP_GAP_MS);

// ---------------------------------------------------------------------------
// Cache, settings, and viewed persistence
// ---------------------------------------------------------------------------
export const CACHE_EVICT_SLACK = 200;
export const CACHE_SAVE_DEBOUNCE_MS = 4500;
export const VIEWED_SAVE_DEBOUNCE_MS = 1500;

export function loadCleanCache(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v || typeof v !== 'object' || !Array.isArray(v.c)) continue;
    // Drop legacy misclassified 10-digit CGC certs that older versions cached as PSA.
    if ((v.g || 'PSA') === 'PSA' && v.c.some((c) => /^\d{10,}$/.test(c))) continue;
    out[k] = v;
  }
  return out;
}

export function loadCleanViewed(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

export async function loadSettings() {
  const savedSettings = await store.get('settings', {});
  if (savedSettings && typeof savedSettings === 'object') {
    appState.settings = {
      ...DEFAULT_SETTINGS,
      ...appState.settings,
      ...savedSettings,
      centeringGuides: Boolean(savedSettings.centeringGuides),
      graders: {
        ...DEFAULT_GRADERS,
        ...(savedSettings.graders && typeof savedSettings.graders === 'object' ? savedSettings.graders : {}),
      },
    };
    if (savedSettings.englishOnly == null && savedSettings.hideJapanese != null) {
      appState.settings.englishOnly = !!savedSettings.hideJapanese;
    }
  } else {
    appState.settings.centeringGuides = false;
  }
  return appState.settings;
}

export function saveSettings(settings = appState.settings) {
  return store.set('settings', settings);
}

let saveTimer = null;
let saveIdleId = null;
let cacheDirty = false;

export function flushCache() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  if (saveIdleId != null && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(saveIdleId);
    saveIdleId = null;
  }
  if (!cacheDirty) return;
  cacheDirty = false;
  const keys = Object.keys(appState.cache);
  if (keys.length > CACHE_MAX + CACHE_EVICT_SLACK) {
    keys
      .sort((a, b) => (appState.cache[a].t || 0) - (appState.cache[b].t || 0))
      .slice(0, keys.length - CACHE_MAX)
      .forEach((k) => delete appState.cache[k]);
  }
  store.set('cache', appState.cache);
}

export function saveCacheSoon() {
  cacheDirty = true;
  if (saveIdleId != null && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(saveIdleId);
    saveIdleId = null;
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    if (typeof requestIdleCallback === 'function') {
      saveIdleId = requestIdleCallback(() => { saveIdleId = null; flushCache(); }, { timeout: 2000 });
    } else {
      flushCache();
    }
  }, CACHE_SAVE_DEBOUNCE_MS);
}

export async function saveItemCacheEntry(itemId, entry) {
  const latest = loadCleanCache(await store.get('cache', {}));
  Object.assign(appState.cache, latest, { [itemId]: entry });
  const keys = Object.keys(appState.cache);
  if (keys.length > CACHE_MAX + CACHE_EVICT_SLACK) {
    keys
      .sort((a, b) => (appState.cache[a].t || 0) - (appState.cache[b].t || 0))
      .slice(0, keys.length - CACHE_MAX)
      .forEach((k) => delete appState.cache[k]);
  }
  await store.set('cache', appState.cache);
}

const pendingViewed = new Map();
let viewedTimer = null;
let viewedIdleId = null;
let viewedFlushing = false;
let viewedUnloadWired = false;

export async function flushViewed() {
  if (viewedTimer) { clearTimeout(viewedTimer); viewedTimer = null; }
  if (viewedIdleId != null && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(viewedIdleId);
    viewedIdleId = null;
  }
  if (!pendingViewed.size || viewedFlushing) return;
  viewedFlushing = true;
  const batch = new Map(pendingViewed);
  pendingViewed.clear();
  try {
    const latest = loadCleanViewed(await store.get('viewed', {}));
    Object.assign(appState.viewed, latest);
    for (const [id, ts] of batch) {
      if (!(appState.viewed[id] > ts)) appState.viewed[id] = ts;
    }
    for (const [id, ts] of pendingViewed) {
      if (!(appState.viewed[id] > ts)) appState.viewed[id] = ts;
    }
    const keys = Object.keys(appState.viewed);
    if (keys.length > VIEWED_MAX + CACHE_EVICT_SLACK) {
      keys
        .sort((a, b) => (appState.viewed[a] || 0) - (appState.viewed[b] || 0))
        .slice(0, keys.length - VIEWED_MAX)
        .forEach((k) => delete appState.viewed[k]);
    }
    await store.set('viewed', appState.viewed);
  } finally {
    viewedFlushing = false;
    if (pendingViewed.size) flushViewed();
  }
}

export function markViewed(itemId) {
  if (!itemId) return;
  const now = Date.now();
  appState.viewed[itemId] = now;
  pendingViewed.set(itemId, now);
  (recsById.get(itemId) || []).forEach(notifyRenderRec);
  if (!viewedUnloadWired && typeof window !== 'undefined' && typeof document !== 'undefined') {
    viewedUnloadWired = true;
    window.addEventListener('pagehide', () => { flushViewed(); });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushViewed();
    });
  }
  if (viewedIdleId != null && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(viewedIdleId);
    viewedIdleId = null;
  }
  clearTimeout(viewedTimer);
  viewedTimer = setTimeout(() => {
    viewedTimer = null;
    if (typeof requestIdleCallback === 'function') {
      viewedIdleId = requestIdleCallback(() => { viewedIdleId = null; flushViewed(); }, { timeout: 1500 });
    } else {
      flushViewed();
    }
  }, VIEWED_SAVE_DEBOUNCE_MS);
}

export function setResult(itemId, patch) {
  appState.cache[itemId] = { ...(appState.cache[itemId] || { c: [] }), ...patch, t: Date.now() };
  saveCacheSoon();
  (recsById.get(itemId) || []).forEach((rec) => { rec.view = 'result'; rec.msg = ''; notifyRenderRec(rec); });
  notifyPanelUpdate();
}

export function setView(itemId, view, msg = '') {
  (recsById.get(itemId) || []).forEach((rec) => { rec.view = view; rec.msg = msg; notifyRenderRec(rec); });
  notifyPanelUpdate();
}

export function inRange(cert, range = appState.settings) {
  const n = Number(cert);
  const { min, max } = range;
  if (min == null && max == null) return null; // no range configured
  return (min == null || n >= min) && (max == null || n <= max);
}

export function isFresh(entry, now = Date.now()) {
  if (!entry || !Array.isArray(entry.c)) return false;
  // Auto-invalidate any stale cached 9-digit leading-zero PSA collision (e.g. 036685012) so it re-scans cleanly.
  if ((entry.g === 'PSA' || !entry.g) && entry.c.some((c) => /^0\d{8}$/.test(c))) return false;
  return entry.c.length > 0 || now - (entry.t || 0) < NEG_TTL_MS;
}
