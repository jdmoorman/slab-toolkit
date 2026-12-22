// ==UserScript==
// @name         eBay PSA Cert Finder
// @namespace    https://github.com/jdmoorman/ebay-psa-cert-userscript
// @version      0.10.0
// @description  Reads graded cert numbers on eBay, shows market insights, and overlays draggable front/back centering guides on PSA cert pages.
// @author       jdmoorman
// @license      MIT
// @match        https://www.ebay.com/sch/*
// @match        https://www.ebay.com/b/*
// @match        https://www.ebay.com/itm/*
// @match        https://www.ebay.com/mye/myebay/watchlist*
// @match        https://www.ebay.com/mye/myebay/v2/watchlist*
// @match        https://www.ebay.com/myb/WatchList*
// @match        https://www.psacard.com/cert/*
// @match        https://www.psacard.com/*/cert/*
// @match        https://app.cardladder.com/*
// @require      https://cdn.jsdelivr.net/npm/zxing-wasm@3.1.8/dist/iife/reader/index.js
// @grant        GM.xmlHttpRequest
// @grant        GM_xmlhttpRequest
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      cdn.jsdelivr.net
// @connect      i.ebayimg.com
// @connect      www.ebay.com
// @connect      d1htnxwo4o0jhw.cloudfront.net
// @run-at       document-idle
// @noframes
// @downloadURL  https://raw.githubusercontent.com/jdmoorman/ebay-psa-cert-userscript/main/ebay-psa-cert-finder.user.js
// @updateURL    https://raw.githubusercontent.com/jdmoorman/ebay-psa-cert-userscript/main/ebay-psa-cert-finder.user.js
// ==/UserScript==

/* global ZXingWASM, GM, GM_xmlhttpRequest, GM_getValue, GM_setValue */

(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // Config
  // ---------------------------------------------------------------------------
  const ZXING_VERSION = '3.1.8';
  const ZXING_JS_URL = `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXING_VERSION}/dist/iife/reader/index.js`;
  const WASM_URL = `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXING_VERSION}/dist/reader/zxing_reader.wasm`;
  const WASM_SHA256 = '8451d7fe72f3d8e9ced56c7b6805e8bab88a0c218bfcd25c47c0a999e8188f3d';
  const STORE_PREFIX = 'psaCertFinder.';
  const CACHE_MAX = 4000; // listings remembered
  const VIEWED_MAX = 10000; // viewed listings remembered
  const NEG_TTL_MS = 7 * 24 * 3600 * 1000; // re-check "no cert found" listings after a week
  const MOBILE = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const IS_WATCHLIST = /^\/(?:mye\/myebay\/(?:v2\/)?watchlist|myb\/WatchList)/i.test(location.pathname);
  const SCAN_CONCURRENCY = MOBILE ? 2 : 3; // parallel photo downloads/decodes
  const DEEP_GAP_MS = 1500; // pause between listing-page fetches (be polite to eBay)
  const MAX_DEEP_PHOTOS = 5; // extra photos to try per listing during deep scan
  const LOOKAHEAD_PX = 400; // start scanning cards slightly before they scroll into view
  const IMG_TIMEOUT_MS = 15000;
  const ITEM_TIMEOUT_MS = 20000;
  const WASM_TIMEOUT_MS = 30000;
  const WORKER_INIT_TIMEOUT_MS = 15000;
  const WORKER_JOB_TIMEOUT_MS = 45000;
  const MAX_NO_IMG_TRIES = 2;

  const imgUrl = (id, ext = 'webp') => `https://i.ebayimg.com/images/g/${id}/s-l1600.${ext}`;
  const log = (...a) => console.debug('[PSA Cert Finder]', ...a);
  const warn = (...a) => console.warn('[PSA Cert Finder]', ...a);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------------------------------------------------------------------------
  // Tiny DOM builder (avoids innerHTML for safety and Trusted Types compatibility)
  // ---------------------------------------------------------------------------
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null) continue;
        if (k === 'className') node.className = v;
        else if (k === 'dataset') Object.assign(node.dataset, v);
        else if (k in node && k !== 'list' && k !== 'type') node[k] = v;
        else node.setAttribute(k, String(v));
      }
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      node.append(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return node;
  }

  function svgEl(tag, attrs, ...children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    }
    for (const c of children) if (c) node.append(c);
    return node;
  }

  function makeDollarIcon() {
    return svgEl(
      'svg',
      { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
      svgEl('path', { d: 'M12 2v20' }),
      svgEl('path', { d: 'M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6' }),
    );
  }

  function makeExternalLinkIcon() {
    return svgEl(
      'svg',
      { class: 'psa-cf-ext-icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
      svgEl('path', { d: 'M15 3h6v6' }),
      svgEl('path', { d: 'M10 14 21 3' }),
      svgEl('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }),
    );
  }

  // ---------------------------------------------------------------------------
  // Supported graders (add new graders here to extend the capsule toggle UI)
  // ---------------------------------------------------------------------------
  const GRADERS = [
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
  const GRADER_MAP = Object.fromEntries(GRADERS.map((g) => [g.id, g]));
  const DEFAULT_GRADERS = Object.fromEntries(GRADERS.map((g) => [g.id, g.defaultOn]));
  const ALL_GRADERS = Object.fromEntries(GRADERS.map((g) => [g.id, true]));

  // ---------------------------------------------------------------------------
  // Cert number parsing
  // ---------------------------------------------------------------------------
  const PSA_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{7,9})\b/gi;
  const PSA_CERT_SPEC_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{7,10})\b/gi;
  const TAG_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*([A-Z]\d{7})\b/gi;
  const CGC_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{10,12})\b/gi;
  const CGC_CERT_SPEC_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{8,12})\b/gi;
  const ACE_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{5,9})\b/gi;
  const PSA_CERT_URL_RE = /(?:^|psacard\.com\/)cert\/(\d{7,10})\b/i;
  const TAG_CERT_URL_RE = /taggrading\.com\/card\/([A-Z]\d{7})\b/i;
  const CGC_CERT_URL_RE = /cgc(?:cards|comics)\.com\/certlookup\/(\d{7,12})\b/i;
  const ACE_CERT_URL_RE = /acegrading\.com\/(?:cert|verify)\/(\d{5,9})\b/i;

  /** A barcode payload -> { grader, cert } or null. */
  function parseBarcode(text, allowed) {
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
  function certFromBarcode(text) {
    const r = parseBarcode(text, ALL_GRADERS);
    return r ? r.cert : null;
  }

  /** Cert numbers explicitly labelled in free text ("Cert #12345678", "Certification Number: …"). */
  function certsFromLabelledText(text, allowed, explicitGrader = null) {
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
  const IMG_G_RE = /i\.ebayimg\.com\/(?:thumbs\/)?images\/g\/([A-Za-z0-9~_-]{6,})\/s-l\d+/g;
  const IMG_Z_RE = /i\.ebayimg\.com\/\d+\/s\/[A-Za-z0-9=_-]+\/z\/([A-Za-z0-9~_-]{6,})\//g;
  const HASH_G_RE = /[?&]hash=[^&#]*:g:([A-Za-z0-9~_-]{6,})(?:[&#]|$)/;

  function imageIdsIn(str) {
    const ids = [];
    for (const re of [IMG_G_RE, IMG_Z_RE]) {
      for (const m of (str || '').matchAll(re)) {
        if (!ids.includes(m[1])) ids.push(m[1]);
      }
    }
    return ids;
  }

  // ---------------------------------------------------------------------------
  // Storage (GM storage when available, localStorage otherwise)
  // ---------------------------------------------------------------------------
  const hasGM4 = (fn) => typeof GM !== 'undefined' && GM && typeof GM[fn] === 'function';

  const store = {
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
  function idb(mode, fn) {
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
  const idbGet = (k) => idb('readonly', (s) => s.get(k)).catch(() => null);
  const idbPut = (k, v) => idb('readwrite', (s) => s.put(v, k)).catch(() => null);

  // ---------------------------------------------------------------------------
  // Network helpers
  // ---------------------------------------------------------------------------
  function httpError(status, url) {
    const err = new Error(`HTTP ${status} for ${url}`);
    err.httpStatus = status;
    return err;
  }

  /** Cross-origin GET via the userscript manager (not subject to eBay's page CSP). */
  function gmRequest(url, responseType = 'text', timeoutMs = IMG_TIMEOUT_MS) {
    const fn = hasGM4('xmlHttpRequest')
      ? GM.xmlHttpRequest
      : typeof GM_xmlhttpRequest === 'function'
        ? GM_xmlhttpRequest
        : null;
    if (!fn) return Promise.reject(new Error('GM.xmlHttpRequest unavailable'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (ok, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        (ok ? resolve : reject)(val);
      };
      // Guard timer in case a manager ignores the timeout option or drops callbacks.
      const guard = setTimeout(() => done(false, new Error(`timeout for ${url}`)), timeoutMs + 2000);
      try {
        const ret = fn({
          method: 'GET',
          url,
          responseType,
          timeout: timeoutMs,
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) {
              done(true, responseType === 'text' ? res.responseText : res.response);
            } else {
              done(false, httpError(res.status, url));
            }
          },
          onerror: () => done(false, new Error(`network error for ${url}`)),
          ontimeout: () => done(false, new Error(`timeout for ${url}`)),
          onabort: () => done(false, new Error(`request aborted for ${url}`)),
        });
        if (ret && typeof ret.catch === 'function') ret.catch((e) => done(false, e));
      } catch (e) {
        done(false, e);
      }
    });
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = ITEM_TIMEOUT_MS) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      return await fetch(url, ctrl ? { ...options, signal: ctrl.signal } : options);
    } catch (e) {
      if (e && e.name === 'AbortError') throw new Error(`timeout for ${url}`);
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Copy anything buffer-like into a plain ArrayBuffer owned by this realm. */
  function toArrayBuffer(x) {
    if (!x) throw new Error('empty response');
    const u8 = ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x);
    return u8.slice().buffer;
  }

  async function sha256Hex(buf) {
    if (!(window.crypto && crypto.subtle)) return null;
    const h = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ---------------------------------------------------------------------------
  // Barcode decoder (zxing-wasm, with the browser's BarcodeDetector as a fallback)
  // ---------------------------------------------------------------------------
  const ZX_OPTIONS = {
    formats: ['Code128', 'ITF', 'QRCode'], // PSA: Code128 (9-digit certs), ITF (older 8-digit), QR on slab backs
    tryHarder: true,
    tryRotate: false,
    tryInvert: false,
    tryDownscale: false,
    maxNumberOfSymbols: 8,
  };

  const status = { decoder: 'not loaded', deepPaused: false, notice: '' };

  async function loadWasm() {
    const key = `zxing_reader_${ZXING_VERSION}`;
    const cached = await idbGet(key);
    if (cached && cached.byteLength > 100000) return toArrayBuffer(cached);
    let buf;
    try {
      buf = toArrayBuffer(await gmRequest(WASM_URL, 'arraybuffer', WASM_TIMEOUT_MS));
    } catch (e) {
      log('GM download of decoder failed, trying fetch()', e);
      const res = await fetchWithTimeout(WASM_URL, {}, WASM_TIMEOUT_MS);
      if (!res.ok) throw new Error(`decoder download failed: HTTP ${res.status}`);
      buf = await res.arrayBuffer();
    }
    const hex = await sha256Hex(buf);
    if (hex && hex !== WASM_SHA256) throw new Error('decoder download was corrupted (checksum mismatch)');
    idbPut(key, buf);
    return buf;
  }

  async function loadZxingJs() {
    const key = `zxing_reader_js_${ZXING_VERSION}`;
    const cached = await idbGet(key);
    if (typeof cached === 'string' && cached.length > 10000 && cached.includes('ZXingWASM')) return cached;
    let code;
    try {
      code = await gmRequest(ZXING_JS_URL, 'text', WASM_TIMEOUT_MS);
    } catch (e) {
      log('GM download of decoder JS failed, trying fetch()', e);
      const res = await fetchWithTimeout(ZXING_JS_URL, {}, WASM_TIMEOUT_MS);
      if (!res.ok) throw new Error(`decoder JS download failed: HTTP ${res.status}`);
      code = await res.text();
    }
    if (typeof code !== 'string' || code.length <= 10000 || !code.includes('ZXingWASM')) {
      throw new Error('decoder JS download was invalid');
    }
    idbPut(key, code);
    return code;
  }

  let decoderPromise = null;
  function getDecoder() {
    if (decoderPromise) return decoderPromise;
    decoderPromise = (async () => {
      let zxErr = null;
      if (typeof ZXingWASM !== 'undefined') {
        try {
          status.decoder = 'loading…';
          updatePanel();
          const wasmBinary = await loadWasm();
          await ZXingWASM.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
          status.decoder = 'ready (zxing)';
          updatePanel();
          return {
            read: async (imageData, extra) => {
              const res = await ZXingWASM.readBarcodes(imageData, { ...ZX_OPTIONS, ...extra });
              return res.map((r) => r.text);
            },
            readDetailed: async (imageData, extra) => {
              const res = await ZXingWASM.readBarcodes(imageData, { ...ZX_OPTIONS, ...extra });
              return res.map((r) => ({
                text: r.text,
                format: r.format || '',
                lineCount: r.lineCount || 0,
                position: r.position || null,
              }));
            },
          };
        } catch (e) {
          zxErr = e;
          warn('zxing failed to initialise', e);
        }
      } else {
        zxErr = new Error('zxing library did not load (@require)');
      }
      if ('BarcodeDetector' in window) {
        try {
          const supported = await window.BarcodeDetector.getSupportedFormats();
          const formats = ['code_128', 'itf', 'qr_code'].filter((f) => supported.includes(f));
          if (formats.length) {
            const det = new window.BarcodeDetector({ formats });
            status.decoder = `ready (built-in; zxing failed: ${zxErr && zxErr.message})`;
            updatePanel();
            return {
              read: async (imageData) => (await det.detect(imageData)).map((b) => b.rawValue),
              readDetailed: async (imageData) => (await det.detect(imageData)).map((b) => {
                const bb = b.boundingBox;
                return {
                  text: b.rawValue,
                  format: b.format === 'qr_code' ? 'QRCode' : (b.format || ''),
                  lineCount: 10,
                  position: bb ? {
                    topLeft: { x: bb.x, y: bb.y },
                    topRight: { x: bb.x + bb.width, y: bb.y },
                    bottomRight: { x: bb.x + bb.width, y: bb.y + bb.height },
                    bottomLeft: { x: bb.x, y: bb.y + bb.height },
                  } : null,
                };
              }),
            };
          }
        } catch (e) {
          warn('built-in BarcodeDetector failed', e);
        }
      }
      status.decoder = `FAILED: ${zxErr && zxErr.message}`;
      updatePanel();
      decoderPromise = null; // allow subsequent retries if network recovers
      throw zxErr || new Error('no barcode decoder available');
    })();
    return decoderPromise;
  }

  // ---------------------------------------------------------------------------
  // Image loading + decoding pipeline
  // ---------------------------------------------------------------------------
  const work = document.createElement('canvas');
  const wctx = work.getContext('2d', { willReadFrequently: true });
  let activeScans = 0;

  function releaseWorkCanvas() {
    if (activeScans === 0) {
      work.width = 0;
      work.height = 0;
    }
  }

  function loadImg(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous'; // i.ebayimg.com sends Access-Control-Allow-Origin: *
      img.decoding = 'async';
      const timer = setTimeout(() => { img.src = ''; reject(new Error('image load timed out')); }, IMG_TIMEOUT_MS);
      img.onload = () => { clearTimeout(timer); resolve(img); };
      img.onerror = () => { clearTimeout(timer); reject(new Error('image failed to load')); };
      img.src = url;
    });
  }

  const readableOrigins = new Set();
  function originOf(url) {
    try { return new URL(url, location.href).origin; } catch { return ''; }
  }

  function canReadPixels(src, url) {
    const origin = url ? originOf(url) : '';
    if (origin && readableOrigins.has(origin) && (src.naturalWidth || src.width) > 0) return true;
    try {
      work.width = work.height = 1;
      wctx.drawImage(src, 0, 0, 1, 1);
      wctx.getImageData(0, 0, 1, 1);
      if (origin) readableOrigins.add(origin);
      return true;
    } catch {
      return false;
    }
  }

  async function decodePhotoBlob(buf) {
    const blob = new Blob([buf]);
    if (typeof createImageBitmap === 'function') {
      const bmp = await createImageBitmap(blob);
      return { src: bmp, w: bmp.width, h: bmp.height, isBitmap: true, release: () => bmp.close && bmp.close() };
    }
    const blobUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImg(blobUrl);
      return { src: img, w: img.naturalWidth, h: img.naturalHeight, isBitmap: false, release: () => { img.src = ''; URL.revokeObjectURL(blobUrl); } };
    } catch (e) {
      URL.revokeObjectURL(blobUrl);
      throw e;
    }
  }

  /** Full-size listing photo as something drawable on a canvas. */
  async function loadPhoto(imgId) {
    const webpUrl = imgUrl(imgId, 'webp');
    try {
      const img = await loadImg(webpUrl);
      if (typeof createImageBitmap === 'function') {
        try {
          const bmp = await createImageBitmap(img);
          img.src = '';
          if (canReadPixels(bmp, webpUrl)) {
            return { src: bmp, w: bmp.width, h: bmp.height, isBitmap: true, release: () => bmp.close && bmp.close() };
          }
          if (bmp.close) bmp.close();
        } catch {
          // Fall back to direct <img> readback below if createImageBitmap is rejected.
        }
      }
      if (img.src && canReadPixels(img, webpUrl)) {
        return { src: img, w: img.naturalWidth, h: img.naturalHeight, isBitmap: false, release: () => { img.src = ''; } };
      }
      img.src = '';
    } catch (e) {
      log('plain image load failed, falling back to GM request', imgId, e);
    }
    try {
      const buf = toArrayBuffer(await gmRequest(webpUrl, 'arraybuffer', IMG_TIMEOUT_MS));
      return await decodePhotoBlob(buf);
    } catch (e) {
      // Some older eBay photos only exist as .jpg, not .webp.
      if (e && e.httpStatus === 404) {
        const jpgUrl = imgUrl(imgId, 'jpg');
        try {
          const buf = toArrayBuffer(await gmRequest(jpgUrl, 'arraybuffer', IMG_TIMEOUT_MS));
          return await decodePhotoBlob(buf);
        } catch {
          throw e; // preserve original 404 error
        }
      }
      throw e;
    }
  }

  let lastScrollAt = 0;
  const SCROLL_YIELD_WINDOW_MS = 180;
  const SCROLL_PAUSE_MS = 32;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('scroll', () => { lastScrollAt = Date.now(); }, { passive: true });
  }

  /** Yield cleanly between decode passes, pausing briefly during active scrolling to keep frames smooth. */
  function yieldDecode() {
    if (lastScrollAt > 0 && Date.now() - lastScrollAt < SCROLL_YIELD_WINDOW_MS) {
      if (typeof requestAnimationFrame === 'function') {
        return new Promise((r) => requestAnimationFrame(() => setTimeout(r, SCROLL_PAUSE_MS)));
      }
      return sleep(SCROLL_PAUSE_MS);
    }
    if (typeof scheduler !== 'undefined' && scheduler && typeof scheduler.yield === 'function') {
      return scheduler.yield();
    }
    return sleep(0);
  }

  /**
   * Self-contained pixel preprocessing & barcode/QR scanning pipeline factory.
   * Serialized into the persistent Blob Web Worker via `.toString()` so main-thread fallback
   * and off-thread worker paths share one bit-exact implementation with zero code drift.
   */
  function createScanPipeline(env) {
    const { drawRegion, yieldDecode: yieldStep, parseBarcode: parseCode } = env;

    const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;
    const GRAY_PACK32 = new Uint32Array(256);
    for (let i = 0; i < 256; i++) GRAY_PACK32[i] = (0xFF000000 | (i << 16) | (i << 8) | i) >>> 0;

    /** Crop region r (source pixels) scaled by `scale` -> ImageData. `sharp` uses a Lanczos-3 resample (crisper bars). */
    function grab(src, r, scale, sharp = false) {
      let w = Math.max(1, Math.round(r.w * scale));
      let h = Math.max(1, Math.round(r.h * scale));
      const maxPx = 6e6; // stay well inside iOS canvas limits
      if (w * h > maxPx) {
        const k = Math.sqrt(maxPx / (w * h));
        w = Math.round(w * k);
        h = Math.round(h * k);
      }
      if (sharp) {
        const sx = Math.max(0, Math.floor(r.x));
        const sy = Math.max(0, Math.floor(r.y));
        const sw = Math.max(1, Math.min(Math.round(r.w), (src.naturalWidth || src.width) - sx));
        const sh = Math.max(1, Math.min(Math.round(r.h), (src.naturalHeight || src.height) - sy));
        return lanczosGray(drawRegion(src, sx, sy, sw, sh, sw, sh, false), w, h);
      }
      return drawRegion(src, r.x, r.y, r.w, r.h, w, h, true);
    }

    /** Separable Lanczos-3 resize of an RGBA ImageData to a grayscale ImageData of size w x h. */
    function lanczosGray(img, w, h) {
      const { width: sw, height: sh, data } = img;
      const gray = new Float32Array(sw * sh);
      for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
        gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
      }
      const kernel = (x) => {
        if (x === 0) return 1;
        if (x <= -3 || x >= 3) return 0;
        const px = Math.PI * x;
        return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
      };
      const weights = (srcLen, dstLen) => {
        const ratio = srcLen / dstLen;
        const support = 3 * Math.max(1, ratio);
        const fscale = Math.max(1, ratio);
        const idx = new Int32Array(dstLen);
        const off = new Int32Array(dstLen);
        const lens = new Int32Array(dstLen);
        const maxTaps = Math.min(srcLen, Math.ceil(2 * support) + 2);
        const wts = new Float32Array(dstLen * maxTaps);
        let cursor = 0;
        for (let d = 0; d < dstLen; d++) {
          const center = (d + 0.5) * ratio - 0.5;
          const lo = Math.max(0, Math.ceil(center - support));
          const hi = Math.min(srcLen - 1, Math.floor(center + support));
          const len = hi - lo + 1;
          let sum = 0;
          for (let k = 0; k < len; k++) {
            const v = kernel((lo + k - center) / fscale);
            wts[cursor + k] = v;
            sum += v;
          }
          const inv = 1 / (sum || 1);
          for (let k = 0; k < len; k++) wts[cursor + k] *= inv;
          idx[d] = lo;
          off[d] = cursor;
          lens[d] = len;
          cursor += len;
        }
        return { idx, off, lens, wts };
      };
      const hx = weights(sw, w);
      const hIdx = hx.idx;
      const hOff = hx.off;
      const hLen = hx.lens;
      const hWts = hx.wts;
      const tmp = new Float32Array(w * sh);
      for (let y = 0; y < sh; y++) {
        const row = y * sw;
        const dstRow = y * w;
        for (let x = 0; x < w; x++) {
          const gi = row + hIdx[x];
          const wo = hOff[x];
          const count = hLen[x];
          if (count === 6) {
            tmp[dstRow + x] = 0
              + gray[gi] * hWts[wo]
              + gray[gi + 1] * hWts[wo + 1]
              + gray[gi + 2] * hWts[wo + 2]
              + gray[gi + 3] * hWts[wo + 3]
              + gray[gi + 4] * hWts[wo + 4]
              + gray[gi + 5] * hWts[wo + 5];
          } else {
            let acc = 0;
            for (let k = 0; k < count; k++) acc += gray[gi + k] * hWts[wo + k];
            tmp[dstRow + x] = acc;
          }
        }
      }
      const vy = weights(sh, h);
      const vIdx = vy.idx;
      const vOff = vy.off;
      const vLen = vy.lens;
      const vWts = vy.wts;
      const out = new ImageData(w, h);
      const rowAcc = new Float64Array(w);
      const o32 = IS_LITTLE_ENDIAN ? new Uint32Array(out.data.buffer) : null;
      const o = out.data;
      for (let y = 0; y < h; y++) {
        const lo = vIdx[y];
        const wo = vOff[y];
        const count = vLen[y];
        const wk0 = vWts[wo];
        const s0 = lo * w;
        for (let x = 0; x < w; x++) rowAcc[x] = 0 + tmp[s0 + x] * wk0;
        for (let k = 1; k < count; k++) {
          const wk = vWts[wo + k];
          const sk = (lo + k) * w;
          for (let x = 0; x < w; x++) rowAcc[x] += tmp[sk + x] * wk;
        }
        if (o32) {
          const dstRow = y * w;
          for (let x = 0; x < w; x++) {
            const acc = rowAcc[x];
            let u;
            if (acc <= 0) u = 0;
            else if (acc >= 255) u = 255;
            else {
              const f = acc | 0;
              const frac = acc - f;
              u = frac < 0.5 ? f : frac > 0.5 ? f + 1 : f + (f & 1);
            }
            o32[dstRow + x] = GRAY_PACK32[u];
          }
        } else {
          let j = y * w * 4;
          for (let x = 0; x < w; x++, j += 4) {
            const acc = rowAcc[x];
            const v = acc < 0 ? 0 : acc > 255 ? 255 : acc;
            o[j] = o[j + 1] = o[j + 2] = v;
            o[j + 3] = 255;
          }
        }
      }
      out._isGray = true;
      return out;
    }

    /** Locate the red PSA label border in the top 60% of the photo (on a downscaled copy). */
    function findLabel(src, W, H) {
      const SW = 480;
      const k = SW / W;
      const SH = Math.max(1, Math.round(H * 0.6 * k));
      const d = drawRegion(src, 0, 0, W, H * 0.6, SW, SH, false).data;
      const isRed = (i) => d[i] > 140 && d[i] - d[i + 1] > 70 && d[i] - d[i + 2] > 60;
      const thr = SW * 0.12;
      let top = -1;
      let bottom = -1;
      for (let y = 0; y < SH; y++) {
        let c = 0;
        for (let x = 0, i = y * SW * 4; x < SW; x++, i += 4) if (isRed(i)) c++;
        if (c > thr) {
          if (top < 0) top = y;
          bottom = y;
        }
      }
      if (top < 0 || bottom - top < SH * 0.05) return null;
      let left = SW;
      let right = 0;
      for (let y = top; y <= bottom; y++) {
        for (let x = 0, i = y * SW * 4; x < SW; x++, i += 4) {
          if (isRed(i)) {
            if (x < left) left = x;
            if (x > right) right = x;
          }
        }
      }
      const pad = (bottom - top) * 0.1;
      const x0 = Math.max(0, Math.floor((left - pad) / k));
      const y0 = Math.max(0, Math.floor((top - pad) / k));
      const x1 = Math.min(W, Math.ceil((right + 1 + pad) / k));
      const y1 = Math.min(H, Math.ceil((bottom + 1 + pad) / k));
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }

    const INV_GAMMA_LUTS = new Map();
    function invGamma(imgData, exp) {
      let entry = INV_GAMMA_LUTS.get(exp);
      if (!entry) {
        const lut = new Uint8Array(256);
        const lut32 = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
          const v = Math.round((1 - (i / 255) ** exp) * 255);
          lut[i] = v;
          lut32[i] = GRAY_PACK32[v];
        }
        entry = { lut, lut32 };
        INV_GAMMA_LUTS.set(exp, entry);
      }
      const { lut, lut32 } = entry;
      const src = imgData.data;
      const out = new ImageData(imgData.width, imgData.height);
      if (IS_LITTLE_ENDIAN && (src.byteOffset & 3) === 0 && (src.byteLength & 3) === 0) {
        const d32 = new Uint32Array(out.data.buffer);
        const n = d32.length;
        if (imgData._isGray) {
          const s32 = new Uint32Array(src.buffer, src.byteOffset, n);
          for (let p = 0; p < n; p++) d32[p] = lut32[s32[p] & 0xFF];
        } else {
          for (let p = 0, i = 0; p < n; p++, i += 4) {
            d32[p] = lut32[(src[i] * 77 + src[i + 1] * 150 + src[i + 2] * 29) >> 8];
          }
        }
      } else {
        const dst = out.data;
        for (let i = 0; i < src.length; i += 4) {
          const luma = imgData._isGray ? src[i] : ((src[i] * 77 + src[i + 1] * 150 + src[i + 2] * 29) >> 8);
          const v = lut[luma];
          dst[i] = dst[i + 1] = dst[i + 2] = v;
          dst[i + 3] = 255;
        }
      }
      out._isGray = true;
      return out;
    }

    function unsharp(imgData, amount = 1.5) {
      const { width: w, height: h, data: s } = imgData;
      const n = w * h;
      const g = new Uint8Array(n);
      if (imgData._isGray) {
        if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
          const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
          for (let i = 0; i < n; i++) g[i] = s32[i] & 0xFF;
        } else {
          for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = s[j];
        }
      } else {
        for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (s[j] * 77 + s[j + 1] * 150 + s[j + 2] * 29) >> 8;
      }
      const out = new ImageData(w, h);
      const d32 = IS_LITTLE_ENDIAN ? new Uint32Array(out.data.buffer) : null;
      const d = out.data;
      const wm1 = w - 1;
      const hm1 = h - 1;
      for (let y = 0; y < h; y++) {
        const ymW = (y > 0 ? y - 1 : 0) * w;
        const yW = y * w;
        const ypW = (y < hm1 ? y + 1 : hm1) * w;
        if (d32) {
          {
            const xp = wm1 > 0 ? 1 : 0;
            const cur = g[yW];
            const blur = (
              g[ymW] + 2 * g[ymW] + g[ymW + xp]
              + 2 * cur + 4 * cur + 2 * g[yW + xp]
              + g[ypW] + 2 * g[ypW] + g[ypW + xp]
            ) * 0.0625;
            let v = Math.round(cur + amount * (cur - blur));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            d32[yW] = GRAY_PACK32[v];
          }
          for (let x = 1; x < wm1; x++) {
            const cur = g[yW + x];
            const blur = (
              g[ymW + x - 1] + 2 * g[ymW + x] + g[ymW + x + 1]
              + 2 * g[yW + x - 1] + 4 * cur + 2 * g[yW + x + 1]
              + g[ypW + x - 1] + 2 * g[ypW + x] + g[ypW + x + 1]
            ) * 0.0625;
            let v = Math.round(cur + amount * (cur - blur));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            d32[yW + x] = GRAY_PACK32[v];
          }
          if (wm1 > 0) {
            const xm = wm1 - 1;
            const cur = g[yW + wm1];
            const blur = (
              g[ymW + xm] + 2 * g[ymW + wm1] + g[ymW + wm1]
              + 2 * g[yW + xm] + 4 * cur + 2 * cur
              + g[ypW + xm] + 2 * g[ypW + wm1] + g[ypW + wm1]
            ) * 0.0625;
            let v = Math.round(cur + amount * (cur - blur));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            d32[yW + wm1] = GRAY_PACK32[v];
          }
        } else {
          for (let x = 0; x < w; x++) {
            const xm = x > 0 ? x - 1 : 0;
            const xp = x < wm1 ? x + 1 : wm1;
            const idx = yW + x;
            const blur = (
              g[ymW + xm] + 2 * g[ymW + x] + g[ymW + xp]
              + 2 * g[yW + xm] + 4 * g[idx] + 2 * g[yW + xp]
              + g[ypW + xm] + 2 * g[ypW + x] + g[ypW + xp]
            ) * 0.0625;
            const v = Math.max(0, Math.min(255, Math.round(g[idx] + amount * (g[idx] - blur))));
            const j = idx * 4;
            d[j] = d[j + 1] = d[j + 2] = v;
            d[j + 3] = 255;
          }
        }
      }
      out._isGray = true;
      return out;
    }

    /** Extract the red channel as grayscale so bright red PSA borders turn white and restore barcode quiet zones. */
    function redChannel(imgData) {
      const { width: w, height: h, data: s } = imgData;
      const out = new ImageData(w, h);
      if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
        const n = w * h;
        const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
        const d32 = new Uint32Array(out.data.buffer);
        for (let p = 0; p < n; p++) d32[p] = GRAY_PACK32[s32[p] & 0xFF];
      } else {
        const d = out.data;
        for (let i = 0; i < s.length; i += 4) {
          const v = s[i];
          d[i] = d[i + 1] = d[i + 2] = v;
          d[i + 3] = 255;
        }
      }
      out._isGray = true;
      return out;
    }

    /** Horizontal unsharp + vertical smoothing (radius `vRad`) tailored for low-res / noisy 1D vertical barcodes. */
    function unsharp1D(imgData, amount = 2, useRed = false, vRad = 1) {
      const { width: w, height: h, data: s } = imgData;
      const n = w * h;
      const g = new Uint8Array(n);
      if (useRed || imgData._isGray) {
        if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
          const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
          for (let i = 0; i < n; i++) g[i] = s32[i] & 0xFF;
        } else {
          for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = s[j];
        }
      } else {
        for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (s[j] * 77 + s[j + 1] * 150 + s[j + 2] * 29) >> 8;
      }
      const out = new ImageData(w, h);
      const d32 = IS_LITTLE_ENDIAN ? new Uint32Array(out.data.buffer) : null;
      const d = out.data;
      const row = new Float32Array(w);
      const wm1 = w - 1;
      const hm1 = h - 1;
      const emitRow = (yW) => {
        if (d32) {
          {
            const cur = row[0];
            const xp = wm1 > 0 ? 1 : 0;
            const blur = (cur + 2 * cur + row[xp]) * 0.25;
            let v = Math.round(cur + amount * (cur - blur));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            d32[yW] = GRAY_PACK32[v];
          }
          for (let x = 1; x < wm1; x++) {
            const cur = row[x];
            const blur = (row[x - 1] + 2 * cur + row[x + 1]) * 0.25;
            let v = Math.round(cur + amount * (cur - blur));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            d32[yW + x] = GRAY_PACK32[v];
          }
          if (wm1 > 0) {
            const cur = row[wm1];
            const blur = (row[wm1 - 1] + 2 * cur + cur) * 0.25;
            let v = Math.round(cur + amount * (cur - blur));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            d32[yW + wm1] = GRAY_PACK32[v];
          }
        } else {
          for (let x = 0; x < w; x++) {
            const xm = x > 0 ? x - 1 : 0;
            const xp = x < wm1 ? x + 1 : wm1;
            const cur = row[x];
            const blur = (row[xm] + 2 * cur + row[xp]) * 0.25;
            const v = Math.max(0, Math.min(255, Math.round(cur + amount * (cur - blur))));
            const j = (yW + x) * 4;
            d[j] = d[j + 1] = d[j + 2] = v;
            d[j + 3] = 255;
          }
        }
      };

      if (vRad <= 1) {
        for (let y = 0; y < h; y++) {
          const ymW = (y > 0 ? y - 1 : 0) * w;
          const yW = y * w;
          const ypW = (y < hm1 ? y + 1 : hm1) * w;
          for (let x = 0; x < w; x++) {
            row[x] = (g[ymW + x] + 2 * g[yW + x] + g[ypW + x]) * 0.25;
          }
          emitRow(yW);
        }
      } else {
        const colSum = new Int32Array(w);
        let y0 = 0;
        let y1 = vRad < hm1 ? vRad : hm1;
        for (let yy = 0; yy <= y1; yy++) {
          const off = yy * w;
          for (let x = 0; x < w; x++) colSum[x] += g[off + x];
        }
        for (let y = 0; y < h; y++) {
          if (y > 0) {
            const ny0 = y - vRad > 0 ? y - vRad : 0;
            const ny1 = y + vRad < hm1 ? y + vRad : hm1;
            if (ny0 > y0) {
              const off = y0 * w;
              for (let x = 0; x < w; x++) colSum[x] -= g[off + x];
            }
            if (ny1 > y1) {
              const off = ny1 * w;
              for (let x = 0; x < w; x++) colSum[x] += g[off + x];
            }
            y0 = ny0;
            y1 = ny1;
          }
          const inv = 1 / (y1 - y0 + 1);
          for (let x = 0; x < w; x++) row[x] = colSum[x] * inv;
          emitRow(y * w);
        }
      }
      out._isGray = true;
      return out;
    }

    /**
     * CGC black-label slabs place their 10-digit Code 128 barcode ~5px from the solid black left frame,
     * which violates Code 128's quiet-zone requirement. Crop just inside the bright silver/white label
     * interior and pad clean white quiet zones on both sides.
     */
    function cgcQuietZoneCrop(topImg) {
      const { width: W, height: H, data: s } = topImg;
      let bestY0 = -1;
      let bestY1 = -1;
      const leftEdges = [];
      for (let y = Math.round(H * 0.15); y < H; y += 2) {
        let darkRun = 0;
        let brightRun = 0;
        let leftEdge = -1;
        let brightCount = 0;
        for (let x = Math.round(W * 0.04); x < Math.round(W * 0.85); x++) {
          const i = (y * W + x) * 4;
          const lum = (s[i] * 77 + s[i + 1] * 150 + s[i + 2] * 29) >> 8;
          if (lum > 130) brightCount++;
          if (leftEdge < 0) {
            if (lum < 90) {
              darkRun++;
              brightRun = 0;
            } else if (lum > 135 && darkRun >= 4) {
              brightRun++;
              if (brightRun >= 4) leftEdge = x - brightRun + 1;
            } else if (brightRun === 0) {
              darkRun = 0;
            }
          }
        }
        if (leftEdge >= 0 && brightCount > W * 0.25) {
          if (bestY0 < 0) bestY0 = y;
          bestY1 = y;
          leftEdges.push(leftEdge);
        }
      }
      if (leftEdges.length < 6) return null;
      leftEdges.sort((a, b) => a - b);
      const x0 = leftEdges[Math.floor(leftEdges.length * 0.75)] + 2;
      const x1 = Math.min(W, Math.round(x0 + W * 0.65));
      const y0 = Math.max(0, bestY0 - 6);
      const y1 = Math.min(H, bestY1 + 10);
      const sw = x1 - x0;
      const sh = y1 - y0;
      if (sw < 60 || sh < 20) return null;
      const pad = 48;
      const dw = sw + pad * 2;
      const out = new ImageData(dw, sh);
      out.data.fill(255);
      for (let y = 0; y < sh; y++) {
        const srcOff = ((y0 + y) * W + x0) * 4;
        out.data.set(s.subarray(srcOff, srcOff + sw * 4), (y * dw + pad) * 4);
      }
      return out;
    }

    async function scanCgcBarcode(dec, src, W, H) {
      const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.42) };
      const topLeft = { x: 0, y: 0, w: Math.round(W * 0.72), h: Math.round(H * 0.42) };
      const base = { formats: ['Code128', 'QRCode'], tryRotate: false, tryInvert: false, tryDownscale: false };
      const qrOpts = { formats: ['QRCode'], tryRotate: true, tryInvert: true, tryDownscale: true };
      const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { CGC: true })).filter(Boolean).map((r) => r.cert))];

      // 1. Fast native top-42% passes (Code 128 front barcode + crisp back-of-slab QR).
      const topImg = grab(src, top, 1, false);
      for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
        const certs = extract(await dec.read(topImg, extra));
        if (certs.length) return certs;
      }
      await yieldStep();

      const topSharp = unsharp1D(topImg, 1.5, false, 1);
      for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
        const certs = extract(await dec.read(topSharp, extra));
        if (certs.length) return certs;
      }
      await yieldStep();

      // 2. Back-of-slab QR pass at native 1x (~5ms; CGC QRs sit top-center or top-right on the back).
      for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
        const certs = extract(await dec.read(topImg, { ...qrOpts, binarizer }));
        if (certs.length) return certs;
      }
      await yieldStep();

      // 3. CGC black-label quiet-zone crop (strips tight black left border and adds clean white quiet zone).
      const qz = cgcQuietZoneCrop(topImg);
      if (qz) {
        for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
          const certs = extract(await dec.read(qz, extra));
          if (certs.length) return certs;
        }
        await yieldStep();

        let dw = qz.width * 2;
        let dh = qz.height * 2;
        if (dw * dh > 6e6) { const k = Math.sqrt(6e6 / (dw * dh)); dw = Math.round(dw * k); dh = Math.round(dh * k); }
        const qz2x = lanczosGray(qz, dw, dh);
        for (const getImg of [() => qz2x, () => unsharp1D(qz2x, 2, false, 3)]) {
          const imgData = getImg();
          for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
            const certs = extract(await dec.read(imgData, extra));
            if (certs.length) return certs;
          }
          await yieldStep();
        }
      }

      // 4. Upscaled top-left Code 128 + back-of-slab top QR fallback.
      const tl2x = grab(src, topLeft, 2, true);
      for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
        const certs = extract(await dec.read(tl2x, extra));
        if (certs.length) return certs;
      }
      await yieldStep();

      const top2x = grab(src, top, 2, true);
      for (const getImg of [() => top2x, () => unsharp(top2x, 1.5)]) {
        const imgData = getImg();
        for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
          const certs = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
          if (certs.length) return certs;
        }
        await yieldStep();
      }

      const fullData = grab(src, { x: 0, y: 0, w: W, h: H }, 1, false);
      return extract(await dec.read(fullData, { ...base, tryRotate: true, tryInvert: true, tryDownscale: true }));
    }

    async function scanAceBarcode(dec, src, W, H) {
      const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.42) };
      const topLeft = { x: 0, y: 0, w: Math.round(W * 0.72), h: Math.round(H * 0.45) };
      const base = { formats: ['Code39', 'QRCode'], tryRotate: false, tryInvert: false, tryDownscale: false };
      const qrOpts = { formats: ['QRCode'], tryRotate: true, tryInvert: true, tryDownscale: true };
      const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { ACE: true })).filter(Boolean).map((r) => r.cert))];

      // 1. Fast native top-42% passes (front Code 39 barcode + crisp back-of-slab QR).
      const topImg = grab(src, top, 1, false);
      for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
        const certs = extract(await dec.read(topImg, extra));
        if (certs.length) return certs;
      }
      await yieldStep();

      const topSharp = unsharp1D(topImg, 1.5, false, 1);
      for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
        const certs = extract(await dec.read(topSharp, extra));
        if (certs.length) return certs;
      }
      await yieldStep();

      // 2. Back-of-slab QR pass at native 1x (~5ms; ACE QRs sit top-left on the back).
      const tl1x = grab(src, topLeft, 1, false);
      for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
        const certs = extract(await dec.read(tl1x, { ...qrOpts, binarizer }));
        if (certs.length) return certs;
      }
      await yieldStep();

      // 3. Upscaled top-left 2x Lanczos + strong 1D unsharp (restores narrow 1.1px/module Code 39 gaps) + back QR.
      const tl2x = grab(src, topLeft, 2, true);
      for (const getImg of [() => tl2x, () => unsharp1D(tl2x, 2, false, 1), () => unsharp1D(tl2x, 5, false, 1), () => unsharp1D(tl2x, 2, false, 3)]) {
        const imgData = getImg();
        for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
          const certs = extract(await dec.read(imgData, extra));
          if (certs.length) return certs;
        }
        await yieldStep();
      }

      for (const getImg of [() => tl2x, () => unsharp(tl2x, 1.5)]) {
        const imgData = getImg();
        for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
          const certs = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
          if (certs.length) return certs;
        }
        await yieldStep();
      }

      const fullData = grab(src, { x: 0, y: 0, w: W, h: H }, 1, false);
      return extract(await dec.read(fullData, { ...base, tryRotate: true, tryInvert: true, tryDownscale: true }));
    }

    async function scanTagQr(dec, src, W, H) {
      const topRight = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.45) };
      const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.45) };
      const base = { formats: ['QRCode'], tryRotate: true, tryDownscale: true };
      const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { TAG: true })).filter(Boolean).map((r) => r.cert))];

      // Fast native pass first (handles crisp direct photos in ~10ms).
      const nativeData = grab(src, topRight, 1, false);
      for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
        const certs = extract(await dec.read(nativeData, { ...base, tryInvert: true, binarizer }));
        if (certs.length) return certs;
      }
      await yieldStep();

      // TAG slabs etch frosted white QR codes on clear acrylic, so bright modules bloom wider than dark gaps.
      // Inverted power curves (1 - (L/255)^exp) shrink white bloom back to 1:1 module width and invert to black-on-white.
      // Try upper-right first (fast for centered slabs), then full top 45% for left-shifted slabs (e.g. timestamp notes on right).
      for (const [region, scales] of [[topRight, [2, 3]], [top, [2, 3]]]) {
        for (const scale of scales) {
          const imgData = grab(src, region, scale, true);
          for (const exp of [2.2, 3.2, 4.5]) {
            const certs = extract(await dec.read(invGamma(imgData, exp), { ...base, tryInvert: false, binarizer: 'LocalAverage' }));
            if (certs.length) return certs;
          }
          if (scale === 2) {
            for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
              const certs = extract(await dec.read(imgData, { ...base, tryInvert: true, binarizer }));
              if (certs.length) return certs;
            }
          }
          await yieldStep();
        }
      }

      // Last resort for soft-focus or low-seated slabs: 3x3 unsharp mask on upper-right 55%.
      const topRightTall = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.55) };
      for (const scale of [2, 3]) {
        const sharpData = unsharp(grab(src, topRightTall, scale, true), 1.5);
        for (const exp of [2.2, 3.2]) {
          const certs = extract(await dec.read(invGamma(sharpData, exp), { ...base, tryInvert: false, binarizer: 'LocalAverage' }));
          if (certs.length) return certs;
        }
        await yieldStep();
      }
      return [];
    }

    async function scanPsaBarcode(dec, src, W, H) {
      const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.4) };
      const full = { x: 0, y: 0, w: W, h: H };
      let labelChecked = false;
      let labelCache = null;
      const getLabel = () => {
        if (!labelChecked) {
          labelChecked = true;
          labelCache = findLabel(src, W, H);
        }
        return labelCache;
      };
      const extract = (texts) => {
        const psa = [...new Set(texts.map((t) => parseCode(t, { PSA: true })).filter(Boolean).map((r) => r.cert))];
        if (psa.length) return { g: 'PSA', c: psa };
        // If a non-PSA slab (e.g. CGC 10-digit black label without "CGC" in the title) decoded here,
        // classify it accurately right away instead of mislabeling or wasting fallback passes.
        for (const t of texts) {
          const other = parseCode(t, { TAG: true, CGC: true, ACE: true });
          if (!other) continue;
          if (other.grader === 'CGC' && /^\d{10,12}$/.test(t.trim()) && getLabel()) continue;
          const allOther = [...new Set(texts.map((x) => parseCode(x, { [other.grader]: true })).filter(Boolean).map((r) => r.cert))];
          if (allOther.length) return { g: other.grader, c: allOther };
        }
        return null;
      };

      const readDetailed = async (imgData, extra) => (
        typeof dec.readDetailed === 'function'
          ? dec.readDetailed(imgData, extra)
          : (await dec.read(imgData, extra)).map((text) => ({ text, format: '', lineCount: 10, position: null }))
      );

      // Narrow or low-lineCount 1D barcodes at 1x (< ~2.5px/module) can hit Code 128-C mod-103 checksum
      // collisions (e.g. 136185012 -> 036685012, 181783686 -> 380783686). Re-read the tight barcode box
      // at 2x/3x Lanczos (~1-2ms) across LocalAverage + FixedThreshold to eliminate 1x quantization errors.
      const readAndExtract = async (imgData, region, scale = 1, extra = undefined) => {
        const syms = await readDetailed(imgData, extra);
        if (!syms.length) return null;

        // QR codes carry Reed-Solomon error correction; trust immediately without 1D re-verification.
        const qrPsa = [...new Set(
          syms.filter((r) => r.format === 'QRCode').map((r) => parseCode(r.text, { PSA: true })).filter(Boolean).map((r) => r.cert),
        )];
        if (qrPsa.length) return { g: 'PSA', c: qrPsa };

        const oneD = syms.filter((r) => r.format !== 'QRCode' && /^\d{7,9}$/.test((r.text || '').trim()));
        if (oneD.length && scale < 2 && region) {
          const parsedValid = [...new Set(oneD.map((r) => parseCode(r.text, { PSA: true })).filter(Boolean).map((r) => r.cert))];
          const minW = Math.min(...oneD.map((r) => (r.position ? Math.abs(r.position.topRight.x - r.position.topLeft.x) : 999)));
          const maxLC = Math.max(...oneD.map((r) => r.lineCount || 0));
          if (parsedValid.length !== 1 || minW < 260 || maxLC < 6) {
            const pos = oneD[0].position;
            if (pos) {
              const xs = [pos.topLeft.x, pos.topRight.x, pos.bottomRight.x, pos.bottomLeft.x].map((v) => region.x + v / scale);
              const ys = [pos.topLeft.y, pos.topRight.y, pos.bottomRight.y, pos.bottomLeft.y].map((v) => region.y + v / scale);
              const bx0 = Math.max(0, Math.floor(Math.min(...xs) - 28));
              const by0 = Math.max(0, Math.floor(Math.min(...ys) - 20));
              const bx1 = Math.min(W, Math.ceil(Math.max(...xs) + 28));
              const by1 = Math.min(H, Math.ceil(Math.max(...ys) + 20));
              const bw = bx1 - bx0;
              const bh = by1 - by0;
              if (bw >= 20 && bh >= 10) {
                const upScale = bw < 200 ? 3 : 2;
                const upImg = grab(src, { x: bx0, y: by0, w: bw, h: bh }, upScale, true);
                const votes = new Map();
                for (const bin of ['LocalAverage', 'FixedThreshold']) {
                  const vSyms = await readDetailed(upImg, { binarizer: bin });
                  for (const vr of vSyms) {
                    const p = parseCode(vr.text, { PSA: true });
                    if (p) votes.set(p.cert, (votes.get(p.cert) || 0) + (vr.lineCount || 1));
                  }
                }
                if (votes.size) {
                  const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
                  return { g: 'PSA', c: [best] };
                }
                if (maxLC < 3) return null; // drop unconfirmed 2-scanline 1x hit; let 2x/3x passes decode cleanly
              }
            }
          }
        }

        return extract(syms.map((r) => r.text));
      };

      // 1. Fast native-scale top-40% passes (4-9ms each; resolves ~84% of all slabs before any upscaling).
      const topColor = grab(src, top, 1, false);
      for (const getImg of [() => topColor, () => redChannel(topColor), () => unsharp1D(topColor, 1.5, true)]) {
        const hit = await readAndExtract(getImg(), top, 1);
        if (hit) return hit;
        await yieldStep(); // let the page breathe between attempts
      }

      // 2. Red-border label crop (fast ~8ms at 1x, then 2x Lanczos reused for 1D unsharp).
      //    If no red front border is found (e.g. back-of-slab photo), try a fast ~5ms native QR pass on top-right first.
      const topRight = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.45) };
      const qrOpts = { formats: ['QRCode'], tryRotate: true, tryInvert: true, tryDownscale: true };
      const label = getLabel();
      if (label) {
        const label1x = grab(src, label, 1, false);
        for (const extra of [undefined, { binarizer: 'FixedThreshold' }]) {
          const hit = await readAndExtract(label1x, label, 1, extra);
          if (hit) return hit;
        }
        await yieldStep();

        const label2x = grab(src, label, 2, true);
        for (const getImg of [() => label2x, () => unsharp1D(label2x, 1.5)]) {
          const imgData = getImg();
          for (const extra of [undefined, { binarizer: 'FixedThreshold' }]) {
            const hit = await readAndExtract(imgData, label, 2, extra);
            if (hit) return hit;
          }
          await yieldStep();
        }
      } else {
        const qr1x = grab(src, topRight, 1, false);
        for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
          const hit = extract(await dec.read(qr1x, { ...qrOpts, binarizer }));
          if (hit) return hit;
        }
        await yieldStep();
      }

      // 3. Medium-cost top-40% fallbacks (only reached by ~9% of listings).
      {
        const hit = await readAndExtract(unsharp1D(topColor, 3, true), top, 1);
        if (hit) return hit;
        await yieldStep();
      }
      for (const scale of [1.5, 1.25]) {
        const hit = await readAndExtract(grab(src, top, scale, true), top, scale);
        if (hit) return hit;
        await yieldStep();
      }

      // 4. Heavy specialist fallbacks (tight 9-digit front barcodes, or small/soft back-of-slab QRs).
      if (label) {
        const sharp3x = unsharp1D(grab(src, label, 3, true), 3);
        for (const extra of [undefined, { binarizer: 'FixedThreshold' }]) {
          const hit = await readAndExtract(sharp3x, label, 3, extra);
          if (hit) return hit;
        }
        await yieldStep();
      } else {
        const qr2x = grab(src, topRight, 2, true);
        for (const getImg of [() => qr2x, () => unsharp(qr2x, 1.5)]) {
          const imgData = getImg();
          for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
            const hit = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
            if (hit) return hit;
          }
          await yieldStep();
        }
      }

      // 5. Full-frame rotated fallback (handles sideways slabs and QRs anywhere in the frame).
      const fullData = grab(src, full, 1.5, false);
      for (const extra of [
        { tryRotate: true, tryDownscale: true, tryInvert: true },
        { tryRotate: true, tryDownscale: true, binarizer: 'FixedThreshold' },
      ]) {
        const hit = await readAndExtract(fullData, full, 1.5, extra);
        if (hit) return hit;
      }
      return null;
    }

    async function runGraderOrder(dec, src, W, H, order) {
      for (const g of order) {
        if (g === 'PSA') {
          const hit = await scanPsaBarcode(dec, src, W, H);
          if (hit && hit.c.length) return hit;
          continue;
        }
        const certs = g === 'TAG'
          ? await scanTagQr(dec, src, W, H)
          : g === 'CGC'
            ? await scanCgcBarcode(dec, src, W, H)
            : await scanAceBarcode(dec, src, W, H);
        if (certs.length) return { g, c: certs };
      }
      return { g: null, c: [] };
    }

    return {
      grab,
      lanczosGray,
      findLabel,
      invGamma,
      unsharp,
      redChannel,
      unsharp1D,
      cgcQuietZoneCrop,
      scanCgcBarcode,
      scanAceBarcode,
      scanTagQr,
      scanPsaBarcode,
      runGraderOrder,
    };
  }

  function drawRegionMainThread(src, sx, sy, sw, sh, dw, dh, smooth) {
    work.width = dw;
    work.height = dh;
    if (smooth) {
      wctx.imageSmoothingEnabled = true;
      wctx.imageSmoothingQuality = 'high';
    }
    wctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
    return wctx.getImageData(0, 0, dw, dh);
  }

  const mainPipeline = createScanPipeline({
    drawRegion: drawRegionMainThread,
    yieldDecode,
    parseBarcode,
  });
  const {
    grab,
    lanczosGray,
    findLabel,
    invGamma,
    unsharp,
    redChannel,
    unsharp1D,
    cgcQuietZoneCrop,
    scanCgcBarcode,
    scanAceBarcode,
    scanTagQr,
    scanPsaBarcode,
  } = mainPipeline;

  async function decodePhotoMainThread(dec, photo, order) {
    activeScans++;
    try {
      return await mainPipeline.runGraderOrder(dec, photo.src, photo.w, photo.h, order);
    } finally {
      activeScans--;
      releaseWorkCanvas();
    }
  }

  // ---------------------------------------------------------------------------
  // Persistent Blob Web Worker offload (with automatic main-thread fallback)
  // ---------------------------------------------------------------------------
  function buildWorkerScript(zxingJsCode) {
    const workerMain = () => {
      const PSA_CERT_URL_RE = new RegExp(__PSA_URL_SRC__, 'i');
      const TAG_CERT_URL_RE = new RegExp(__TAG_URL_SRC__, 'i');
      const CGC_CERT_URL_RE = new RegExp(__CGC_URL_SRC__, 'i');
      const ACE_CERT_URL_RE = new RegExp(__ACE_URL_SRC__, 'i');
      /* __PARSE_BARCODE__ */
      /* __CREATE_PIPELINE__ */

      let owork = null;
      let owctx = null;
      let hasOffscreen2d = false;
      try {
        if (typeof OffscreenCanvas === 'function') {
          owork = new OffscreenCanvas(1, 1);
          owctx = owork.getContext('2d', { willReadFrequently: true });
          hasOffscreen2d = !!owctx;
        }
      } catch {
        owork = null;
        owctx = null;
        hasOffscreen2d = false;
      }

      function drawFromRgba(src, sx, sy, sw, sh, dw, dh) {
        const SW = src.width;
        const SH = src.height;
        const s = src.data;
        const out = new ImageData(dw, dh);
        const d = out.data;
        if (sw === dw && sh === dh && sx >= 0 && sy >= 0 && sx + sw <= SW && sy + sh <= SH && (sx | 0) === sx && (sy | 0) === sy) {
          const rowBytes = dw * 4;
          for (let y = 0; y < dh; y++) {
            const srcOff = ((sy + y) * SW + sx) * 4;
            d.set(s.subarray(srcOff, srcOff + rowBytes), y * rowBytes);
          }
          return out;
        }
        const scaleX = sw / dw;
        const scaleY = sh / dh;
        for (let y = 0; y < dh; y++) {
          const fy = sy + (y + 0.5) * scaleY - 0.5;
          const y0 = Math.max(0, Math.min(SH - 1, Math.floor(fy)));
          const y1 = Math.min(SH - 1, y0 + 1);
          const wy = Math.max(0, Math.min(1, fy - y0));
          const iy = 1 - wy;
          const r0 = y0 * SW;
          const r1 = y1 * SW;
          let di = y * dw * 4;
          for (let x = 0; x < dw; x++, di += 4) {
            const fx = sx + (x + 0.5) * scaleX - 0.5;
            const x0 = Math.max(0, Math.min(SW - 1, Math.floor(fx)));
            const x1 = Math.min(SW - 1, x0 + 1);
            const wx = Math.max(0, Math.min(1, fx - x0));
            const ix = 1 - wx;
            const i00 = (r0 + x0) * 4;
            const i10 = (r0 + x1) * 4;
            const i01 = (r1 + x0) * 4;
            const i11 = (r1 + x1) * 4;
            const w00 = ix * iy;
            const w10 = wx * iy;
            const w01 = ix * wy;
            const w11 = wx * wy;
            d[di] = Math.round(s[i00] * w00 + s[i10] * w10 + s[i01] * w01 + s[i11] * w11);
            d[di + 1] = Math.round(s[i00 + 1] * w00 + s[i10 + 1] * w10 + s[i01 + 1] * w01 + s[i11 + 1] * w11);
            d[di + 2] = Math.round(s[i00 + 2] * w00 + s[i10 + 2] * w10 + s[i01 + 2] * w01 + s[i11 + 2] * w11);
            d[di + 3] = 255;
          }
        }
        return out;
      }

      function drawRegionWorker(src, sx, sy, sw, sh, dw, dh, smooth) {
        if (src && src._rgba) return drawFromRgba(src, sx, sy, sw, sh, dw, dh);
        owork.width = dw;
        owork.height = dh;
        if (smooth) {
          owctx.imageSmoothingEnabled = true;
          owctx.imageSmoothingQuality = 'high';
        }
        owctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
        return owctx.getImageData(0, 0, dw, dh);
      }

      const pipeline = createScanPipeline({
        drawRegion: drawRegionWorker,
        yieldDecode: () => Promise.resolve(),
        parseBarcode,
      });

      let dec = null;
      let jobChain = Promise.resolve();

      self.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === 'init') {
          (async () => {
            const zx = (typeof ZXingWASM !== 'undefined' && ZXingWASM) || self.ZXingWASM;
            if (!zx || typeof zx.prepareZXingModule !== 'function') {
              throw new Error('ZXingWASM unavailable in worker');
            }
            const baseOpts = msg.zxOptions || {};
            await zx.prepareZXingModule({ overrides: { wasmBinary: msg.wasmBinary }, fireImmediately: true });
            dec = {
              read: async (imageData, extra) => {
                const res = await zx.readBarcodes(imageData, { ...baseOpts, ...extra });
                return res.map((r) => r.text);
              },
              readDetailed: async (imageData, extra) => {
                const res = await zx.readBarcodes(imageData, { ...baseOpts, ...extra });
                return res.map((r) => ({
                  text: r.text,
                  format: r.format || '',
                  lineCount: r.lineCount || 0,
                  position: r.position || null,
                }));
              },
            };
            self.postMessage({ type: 'ready', offscreen2d: hasOffscreen2d });
          })().catch((err) => {
            self.postMessage({ type: 'initError', message: (err && err.message) || String(err) });
          });
          return;
        }
        if (msg.type === 'scan') {
          jobChain = jobChain.then(async () => {
            try {
              if (!dec) throw new Error('worker decoder not initialized');
              const src = msg.bmp || { _rgba: true, width: msg.w, height: msg.h, data: new Uint8ClampedArray(msg.rgba) };
              const res = await pipeline.runGraderOrder(dec, src, msg.w, msg.h, msg.order || []);
              self.postMessage({ type: 'result', id: msg.id, res });
            } catch (err) {
              self.postMessage({ type: 'error', id: msg.id, message: (err && err.message) || String(err) });
            } finally {
              if (msg.bmp && typeof msg.bmp.close === 'function') {
                try { msg.bmp.close(); } catch { /* ignore */ }
              }
              if (owork) { owork.width = 0; owork.height = 0; }
            }
          });
        }
      };
    };

    const body = workerMain.toString()
      .replace('__PSA_URL_SRC__', JSON.stringify(PSA_CERT_URL_RE.source))
      .replace('__TAG_URL_SRC__', JSON.stringify(TAG_CERT_URL_RE.source))
      .replace('__CGC_URL_SRC__', JSON.stringify(CGC_CERT_URL_RE.source))
      .replace('__ACE_URL_SRC__', JSON.stringify(ACE_CERT_URL_RE.source))
      .replace('/* __PARSE_BARCODE__ */', parseBarcode.toString())
      .replace('/* __CREATE_PIPELINE__ */', createScanPipeline.toString());

    return `${zxingJsCode}\n;(${body})();\n`;
  }

  let workerPromise = null;
  let workerDisabled = false;
  let activeWorker = null;
  let workerCleanupWired = false;

  function teardownWorker(reason) {
    if (activeWorker) {
      try { activeWorker.terminate(); } catch { /* ignore */ }
      activeWorker = null;
    }
    if (reason) log('decode worker disabled, using main-thread fallback:', reason);
  }

  function getWorkerDecoder() {
    if (workerDisabled) return Promise.resolve(null);
    if (workerPromise) return workerPromise;
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      workerDisabled = true;
      return Promise.resolve(null);
    }
    workerPromise = (async () => {
      let worker = null;
      let blobUrl = null;
      try {
        status.decoder = 'loading…';
        updatePanel();
        const [zxingJsCode, wasmBinary] = await Promise.all([loadZxingJs(), loadWasm()]);
        const script = buildWorkerScript(zxingJsCode);
        blobUrl = URL.createObjectURL(new Blob([script], { type: 'application/javascript' }));
        worker = new Worker(blobUrl);
        URL.revokeObjectURL(blobUrl);
        blobUrl = null;

        const caps = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('worker init timed out')), WORKER_INIT_TIMEOUT_MS);
          const onMsg = (ev) => {
            const d = ev.data;
            if (!d) return;
            if (d.type === 'ready') {
              clearTimeout(timer);
              worker.removeEventListener('message', onMsg);
              worker.removeEventListener('error', onErr);
              resolve({ offscreen2d: !!d.offscreen2d });
            } else if (d.type === 'initError') {
              clearTimeout(timer);
              worker.removeEventListener('message', onMsg);
              worker.removeEventListener('error', onErr);
              reject(new Error(d.message || 'worker init error'));
            }
          };
          const onErr = (ev) => {
            clearTimeout(timer);
            worker.removeEventListener('message', onMsg);
            worker.removeEventListener('error', onErr);
            reject(new Error((ev && ev.message) || 'worker error during init'));
          };
          worker.addEventListener('message', onMsg);
          worker.addEventListener('error', onErr);
          const wasmCopy = wasmBinary.slice(0);
          worker.postMessage({ type: 'init', wasmBinary: wasmCopy, zxOptions: ZX_OPTIONS }, [wasmCopy]);
        });

        activeWorker = worker;
        if (!workerCleanupWired && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          workerCleanupWired = true;
          window.addEventListener('pagehide', () => teardownWorker());
        }

        let nextId = 1;
        const pending = new Map();
        const failAll = (msg) => {
          workerDisabled = true;
          workerPromise = Promise.resolve(null);
          teardownWorker(msg);
          for (const [, entry] of pending) {
            clearTimeout(entry.timer);
            const err = new Error(msg);
            err._workerFatal = true;
            entry.reject(err);
          }
          pending.clear();
        };

        worker.addEventListener('message', (ev) => {
          const d = ev.data;
          if (!d || d.id == null) return;
          const entry = pending.get(d.id);
          if (!entry) return;
          pending.delete(d.id);
          clearTimeout(entry.timer);
          if (d.type === 'result') entry.resolve(d.res);
          else entry.reject(new Error(d.message || 'worker scan error'));
        });
        worker.addEventListener('error', (ev) => failAll((ev && ev.message) || 'worker crashed'));
        worker.addEventListener('messageerror', () => failAll('worker messageerror'));

        status.decoder = 'ready (zxing worker)';
        updatePanel();
        return {
          caps,
          scan(photo, order) {
            if (workerDisabled || !activeWorker) {
              const err = new Error('worker unavailable');
              err._workerFatal = true;
              return Promise.reject(err);
            }
            const id = nextId++;
            return new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                failAll('worker scan timed out');
              }, WORKER_JOB_TIMEOUT_MS);
              pending.set(id, { resolve, reject, timer });
              try {
                if (caps.offscreen2d && photo.isBitmap) {
                  photo.transferred = true;
                  worker.postMessage({ type: 'scan', id, bmp: photo.src, w: photo.w, h: photo.h, order }, [photo.src]);
                } else {
                  work.width = photo.w;
                  work.height = photo.h;
                  wctx.drawImage(photo.src, 0, 0, photo.w, photo.h);
                  const raw = wctx.getImageData(0, 0, photo.w, photo.h);
                  if (activeScans === 0) { work.width = 0; work.height = 0; }
                  const buf = raw.data.buffer;
                  worker.postMessage({ type: 'scan', id, rgba: buf, w: photo.w, h: photo.h, order }, [buf]);
                }
              } catch (e) {
                photo.transferred = false;
                failAll((e && e.message) || 'worker postMessage failed');
              }
            });
          },
        };
      } catch (e) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        if (worker) { try { worker.terminate(); } catch { /* ignore */ } }
        workerDisabled = true;
        workerPromise = Promise.resolve(null);
        log('decode worker unavailable, falling back to main thread', e);
        return null;
      }
    })();
    return workerPromise;
  }

  function warmDecoder() {
    getWorkerDecoder()
      .then((wc) => { if (!wc) return getDecoder(); })
      .catch(() => getDecoder().catch(() => {}));
  }

  /**
   * Try progressively more expensive crops/scales until a cert barcode/QR is read.
   * Runs enabled grader pipelines, prioritizing `hintGrader` when known from the title.
   */
  async function scanPhoto(imgId, hintGrader = null, allowed = settings.graders) {
    const order = [];
    if (hintGrader && allowed[hintGrader]) order.push(hintGrader);
    for (const g of GRADERS) {
      if (allowed[g.id] && !order.includes(g.id)) order.push(g.id);
    }
    if (!order.length) return { g: null, c: [] };

    const [workerClient, photo] = await Promise.all([
      getWorkerDecoder().catch(() => null),
      loadPhoto(imgId),
    ]);
    let released = false;
    const releasePhoto = () => {
      if (!released) {
        released = true;
        photo.release();
      }
    };
    try {
      if (workerClient) {
        try {
          return await workerClient.scan(photo, order);
        } catch (e) {
          if (!e || !e._workerFatal) throw e;
          warn('worker scan failed, falling back to main thread', e);
          if (photo.transferred) {
            releasePhoto();
            const dec = await getDecoder();
            const retryPhoto = await loadPhoto(imgId);
            try {
              return await decodeQueue.run(() => decodePhotoMainThread(dec, retryPhoto, order));
            } finally {
              retryPhoto.release();
            }
          }
        }
      }
      const dec = await getDecoder();
      return await decodeQueue.run(() => decodePhotoMainThread(dec, photo, order));
    } finally {
      releasePhoto();
    }
  }

  // ---------------------------------------------------------------------------
  // Deep scan: the listing page (item specifics + other photos)
  // ---------------------------------------------------------------------------
  function looksLikeBotCheck(res, html) {
    if (res.status === 403 || res.status === 429) return true;
    if (/splashui|captcha/i.test(res.url || '')) return true;
    const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '';
    return /security measure|pardon our interruption|access denied|verify/i.test(title);
  }

  const ITEM_SPECIFICS_SEL = [
    '[data-testid="ux-layout-section-evo"]',
    '.ux-layout-section--features',
    '.ux-layout-section-evo__item',
    '[data-testid*="item-specifics"]',
    '[class*="item-specifics"]',
    '#viTabs_0_is',
    '.ux-labels-values',
  ].join(',');

  const ITEM_OWN_TEXT_SEL = [
    'h1.x-item-title__mainTitle',
    '.x-item-title',
    '[data-testid="d-item-description"]',
    '.d-item-description',
    '.x-item-description',
    '#desc_div',
  ].join(',');

  const EXCLUDED_ITEM_SECTIONS = 'script, style, noscript, a[href*="/itm/"], .similar-items, [class*="merch"], [data-testid*="merch"], [class*="recommendations"], [class*="feedback"], [data-testid*="feedback"], [class*="fdbk"]';

  function extractVisibleText(root) {
    if (!root) return '';
    const doc = root.ownerDocument || root;
    const parts = [];
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (parent && parent.closest(EXCLUDED_ITEM_SECTIONS)) continue;
      const t = node.nodeValue.trim();
      if (t) parts.push(t);
    }
    return parts.join(' ');
  }

  function parseProfessionalGrader(raw) {
    const s = (raw || '').trim();
    if (!s || /^(?:none|n\/?a|ungraded|no|not\s+graded|-+)$/i.test(s)) return null;
    if (/\bPSA\b|Professional\s+Sports\s+Authenticator/i.test(s)) return { known: 'PSA', raw: s };
    if (/\bCGC\b|Certified\s+Guaranty\s+Company/i.test(s)) return { known: 'CGC', raw: s };
    if (/\bTAG\b|Technical\s+Authentication/i.test(s)) return { known: 'TAG', raw: s };
    if (/\bACE\b/i.test(s)) return { known: 'ACE', raw: s };
    return { known: null, unsupported: s };
  }

  function graderFromItemDoc(doc, html = null) {
    const labels = doc.querySelectorAll('.ux-labels-values__labels, dt');
    for (const lbl of labels) {
      if (lbl.closest(EXCLUDED_ITEM_SECTIONS)) continue;
      if (!/^Professional\s+Grader:?$/i.test(extractVisibleText(lbl))) continue;
      const val = lbl.nextElementSibling || (lbl.parentElement && lbl.parentElement.querySelector('.ux-labels-values__values, dd'));
      if (!val) continue;
      const parsed = parseProfessionalGrader(extractVisibleText(val));
      if (parsed) return parsed;
    }
    const jsonSources = html != null
      ? [html]
      : [...doc.querySelectorAll('script')].map((s) => s.textContent || '').filter((t) => t.includes('Professional Grader'));
    for (const src of jsonSources) {
      for (const m of src.matchAll(/"Professional Grader"[\s\S]{0,160}?"values"[\s\S]{0,120}?"(?:text|value)"\s*:\s*"([^"]{2,80})"/gi)) {
        const parsed = parseProfessionalGrader(m[1]);
        if (parsed) return parsed;
      }
    }
    return null;
  }

  function isExplicitlyUngraded(doc) {
    const specNodes = [...doc.querySelectorAll(ITEM_SPECIFICS_SEL)];
    if (!specNodes.length) return false;
    const specText = specNodes.map(extractVisibleText).join(' ');
    return /\bGraded\s*:?\s*No\b/i.test(specText) && !/\bGraded\s*-\s*(?:PSA|TAG|CGC|ACE)\b/i.test(specText);
  }

  function certsFromItemDoc(doc, html = null, allowed = settings.graders, specGrader = undefined) {
    const grader = specGrader === undefined ? graderFromItemDoc(doc, html) : specGrader;
    if (grader && grader.unsupported) return { g: null, c: [] };
    const explicit = grader && grader.known ? grader.known : null;
    const effectiveAllowed = explicit ? { [explicit]: true } : allowed;

    // 1. Structured Item Specifics only (avoids leaking certs from seller feedback or recommended carousels).
    const specNodes = [...doc.querySelectorAll(ITEM_SPECIFICS_SEL)];
    if (specNodes.length) {
      const specText = specNodes.map(extractVisibleText).join(' ');
      const fromSpecs = certsFromLabelledText(specText, effectiveAllowed, explicit);
      if (fromSpecs.c.length) return fromSpecs;
    }

    // 2. Item specifics JSON inside <script> (sometimes absent from initial SSR markup).
    const jsonSources = html != null
      ? [html]
      : [...doc.querySelectorAll('script')].map((s) => s.textContent || '').filter((t) => t.includes('Certification Number'));
    const jsonCerts = (re, upper = false) => {
      const certs = new Set();
      for (const src of jsonSources) {
        for (const m of src.matchAll(re)) certs.add(upper ? m[1].toUpperCase() : m[1]);
      }
      return [...certs];
    };
    if (effectiveAllowed.TAG) {
      const c = jsonCerts(/"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"([A-Z]\d{7})"/gi, true);
      if (c.length) return { g: 'TAG', c };
    }
    if (effectiveAllowed.CGC) {
      const re = explicit === 'CGC' || !effectiveAllowed.PSA
        ? /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{8,12})"/gi
        : /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{10,12})"/gi;
      const c = jsonCerts(re);
      if (c.length) return { g: 'CGC', c };
    }
    if (effectiveAllowed.ACE && (explicit === 'ACE' || (!effectiveAllowed.PSA && !effectiveAllowed.CGC))) {
      const c = jsonCerts(/"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{5,9})"/gi);
      if (c.length) return { g: 'ACE', c };
    }
    if (effectiveAllowed.PSA) {
      const re = explicit === 'PSA'
        ? /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{7,10})"/gi
        : /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{7,9})"/gi;
      const c = jsonCerts(re);
      if (c.length) return { g: 'PSA', c };
    }

    // 3. Fallback: listing's own title + seller description only (never feedback or merch widgets).
    const ownNodes = [...doc.querySelectorAll(ITEM_OWN_TEXT_SEL)];
    if (ownNodes.length) {
      const ownText = ownNodes.map(extractVisibleText).join(' ');
      const fromOwn = certsFromLabelledText(ownText, effectiveAllowed, explicit);
      if (fromOwn.c.length) return fromOwn;
    }
    return { g: null, c: [] };
  }

  /** Photo ids from the listing's own gallery only (never "similar items" further down the page). */
  function galleryImageIds(doc) {
    const ids = [];
    const add = (list) => list.forEach((id) => { if (!ids.includes(id)) ids.push(id); });
    const gallerySel = [
      '.ux-image-carousel',
      '.ux-image-carousel-item',
      '.ux-image-filmstrip-carousel',
      '.ux-image-grid',
      '[class*="image-carousel"]',
      '[class*="picture-panel"]',
      '#PicturePanel',
      '.vi-image-gallery',
    ].join(',');
    const topLevel = [];
    for (const n of doc.querySelectorAll(gallerySel)) {
      if (!topLevel.some((anc) => anc.contains(n))) topLevel.push(n);
    }
    topLevel.forEach((n) => add(imageIdsIn(n.outerHTML)));
    doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
      try {
        const walk = (o) => {
          if (!o || typeof o !== 'object') return;
          if (Array.isArray(o)) return o.forEach(walk);
          if (/Product/i.test(o['@type'] || '') && o.image) add(imageIdsIn(JSON.stringify(o.image)));
          Object.values(o).forEach((v) => typeof v === 'object' && walk(v));
        };
        walk(JSON.parse(s.textContent));
      } catch { /* ignore malformed JSON-LD */ }
    });
    const og = doc.querySelector('meta[property="og:image"]');
    if (og) add(imageIdsIn(og.getAttribute('content')));
    return ids;
  }

  async function fetchItemPage(itemId) {
    const url = `https://www.ebay.com/itm/${itemId}`;
    const res = await fetchWithTimeout(url, { credentials: 'include' }, ITEM_TIMEOUT_MS);
    const html = await res.text();
    if (looksLikeBotCheck(res, html)) {
      const e = new Error('eBay asked for a verification check');
      e.botCheck = true;
      throw e;
    }
    if (!res.ok) {
      const e = new Error(`listing page HTTP ${res.status}`);
      e.httpStatus = res.status;
      throw e;
    }
    return html;
  }

  async function deepScan(itemId, triedImgIds, hintGrader = null, allowed = settings.graders) {
    const html = await fetchItemPage(itemId);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const specGrader = graderFromItemDoc(doc, html);
    if (specGrader && specGrader.unsupported) return { g: null, c: [], s: null };
    const effectiveAllowed = specGrader && specGrader.known ? { [specGrader.known]: true } : allowed;
    const effectiveHint = (specGrader && specGrader.known) || hintGrader;
    const fromText = certsFromItemDoc(doc, html, effectiveAllowed, specGrader);
    if (fromText.c.length) return { g: fromText.g, c: fromText.c, s: 'listing details' };
    if (!effectiveHint && isExplicitlyUngraded(doc)) return { g: null, c: [], s: null };
    if (specGrader && specGrader.known && !allowed[specGrader.known]) return { g: null, c: [], s: null };
    const tried = new Set(triedImgIds || []);
    const photos = galleryImageIds(doc).filter((id) => !tried.has(id)).slice(0, MAX_DEEP_PHOTOS);
    for (const photoId of photos) {
      const res = await scanPhoto(photoId, effectiveHint, effectiveAllowed);
      if (res.c.length) return { g: res.g, c: res.c, s: 'another listing photo' };
    }
    return { g: null, c: [], s: null };
  }

  // ---------------------------------------------------------------------------
  // Task queues
  // ---------------------------------------------------------------------------
  function makeQueue(concurrency, gapMs = 0) {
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
          .then(() => { running--; pump(); updatePanel(); });
      }
    };
    return {
      push(job) { jobs.push({ job, resolve: () => {}, reject: (e) => warn('job failed', e) }); pump(); },
      run(job) { return new Promise((resolve, reject) => { jobs.push({ job, resolve, reject }); pump(); }); },
      get size() { return jobs.length + running; },
    };
  }
  const scanQueue = makeQueue(SCAN_CONCURRENCY);
  const decodeQueue = makeQueue(1);
  const deepQueue = makeQueue(1, DEEP_GAP_MS);

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  const CACHE_EVICT_SLACK = 200;
  const CACHE_SAVE_DEBOUNCE_MS = 4500;
  const VIEWED_SAVE_DEBOUNCE_MS = 1500;

  let settings = { min: null, max: null, badgeScale: 1.5, borderPx: 4, englishOnly: false, dimViewed: false, graders: { ...DEFAULT_GRADERS } };
  let cache = {}; // itemId -> { c: certs[], s: source, i: imgId, t: time, d: deepDone }
  let viewed = {}; // itemId -> timestamp
  const recsById = new Map(); // itemId -> [rec]
  const elToRec = new WeakMap();
  const anchorToCard = new WeakMap();
  const inflight = new Map(); // itemId -> 'scan' | 'deep'

  let saveTimer = null;
  let saveIdleId = null;
  let cacheDirty = false;
  function flushCache() {
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (saveIdleId != null && typeof cancelIdleCallback === 'function') {
      cancelIdleCallback(saveIdleId);
      saveIdleId = null;
    }
    if (!cacheDirty) return;
    cacheDirty = false;
    const keys = Object.keys(cache);
    if (keys.length > CACHE_MAX + CACHE_EVICT_SLACK) {
      keys
        .sort((a, b) => (cache[a].t || 0) - (cache[b].t || 0))
        .slice(0, keys.length - CACHE_MAX)
        .forEach((k) => delete cache[k]);
    }
    store.set('cache', cache);
  }

  function loadCleanViewed(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
    return out;
  }

  const pendingViewed = new Map();
  let viewedTimer = null;
  let viewedIdleId = null;
  let viewedFlushing = false;
  let viewedUnloadWired = false;

  async function flushViewed() {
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
      Object.assign(viewed, latest);
      for (const [id, ts] of batch) {
        if (!(viewed[id] > ts)) viewed[id] = ts;
      }
      for (const [id, ts] of pendingViewed) {
        if (!(viewed[id] > ts)) viewed[id] = ts;
      }
      const keys = Object.keys(viewed);
      if (keys.length > VIEWED_MAX + CACHE_EVICT_SLACK) {
        keys
          .sort((a, b) => (viewed[a] || 0) - (viewed[b] || 0))
          .slice(0, keys.length - VIEWED_MAX)
          .forEach((k) => delete viewed[k]);
      }
      await store.set('viewed', viewed);
    } finally {
      viewedFlushing = false;
      if (pendingViewed.size) flushViewed();
    }
  }

  function markViewed(itemId) {
    if (!itemId) return;
    const now = Date.now();
    viewed[itemId] = now;
    pendingViewed.set(itemId, now);
    (recsById.get(itemId) || []).forEach(render);
    if (!viewedUnloadWired) {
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

  function saveCacheSoon() {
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

  function setResult(itemId, patch) {
    cache[itemId] = { ...(cache[itemId] || { c: [] }), ...patch, t: Date.now() };
    saveCacheSoon();
    (recsById.get(itemId) || []).forEach((rec) => { rec.view = 'result'; rec.msg = ''; render(rec); });
    updatePanel();
  }

  function setView(itemId, view, msg = '') {
    (recsById.get(itemId) || []).forEach((rec) => { rec.view = view; rec.msg = msg; render(rec); });
    updatePanel();
  }

  function inRange(cert) {
    const n = Number(cert);
    const { min, max } = settings;
    if (min == null && max == null) return null; // no range configured
    return (min == null || n >= min) && (max == null || n <= max);
  }

  // ---------------------------------------------------------------------------
  // Finding listing cards on the page (layout-agnostic: single /itm/ listing container)
  // ---------------------------------------------------------------------------
  const ITEM_RE = /\/itm\/(?:[^/?#]*\/)?(\d{9,15})(?:[/?#]|$)/;
  const CARD_MARKER_SEL = '.s-card, .s-item, .su-item-card, .s-item-card, .m-item-3';
  const TITLE_SEL = '.s-card__title, .s-item__title, .su-item-card__title, .m-item-3-col__title, [role="heading"]';
  const MEDIA_SEL = '.su-card-container__media, .s-card__media-wrapper, .su-media-container, .s-item__image-section, .s-item__image, .m-item-3-col__column--image, .m-item-3-col__column--imageResize';
  const ITEM_MEDIA_SEL = [
    '.ux-image-carousel-container',
    '.ux-image-grid-container',
    '.ux-image-carousel',
    '#PicturePanel',
    '.vi-image-gallery',
    '[class*="picture-panel"]',
    '[class*="image-carousel"]',
  ].join(',');

  function itemIdOf(a) {
    const m = (a.getAttribute('href') || '').match(ITEM_RE);
    return m ? m[1] : null;
  }

  function epidOfUrl(href) {
    const m = (href || '').match(/[?&]epid=(\d{5,15})(?:[&#]|$)/i);
    return m ? m[1] : null;
  }

  function singleItemId(elNode, itemId) {
    const ids = new Set();
    for (const a of elNode.querySelectorAll('a[href*="/itm/"]')) {
      const id = itemIdOf(a);
      if (id) {
        ids.add(id);
        if (ids.size > 1) return false;
      }
    }
    return ids.size === 1 && ids.has(itemId);
  }

  /** All eBay photo ids present on a card (img/source attributes + link `hash=...:g:<id>` fallback). */
  function cardImageIds(card) {
    const ids = [];
    const add = (id) => { if (id && !ids.includes(id)) ids.push(id); };
    for (const node of card.querySelectorAll('img, source')) {
      for (const attr of node.attributes) imageIdsIn(attr.value).forEach(add);
    }
    for (const a of card.querySelectorAll('a[href*="/itm/"]')) {
      const m = (a.getAttribute('href') || '').match(HASH_G_RE);
      if (m) add(m[1]);
    }
    return ids;
  }

  /** The whole listing card for a link: avoids picking an inner carousel photo slide <li>. */
  function cardFor(a, itemId) {
    const byId = a.closest('[data-listingid]');
    if (byId) {
      if (elToRec.has(byId)) return byId;
      if (singleItemId(byId, itemId)) return byId;
    }
    const marked = a.closest(CARD_MARKER_SEL);
    if (marked) {
      if (elToRec.has(marked)) return marked;
      if (singleItemId(marked, itemId)) return marked;
    }
    let best = null;
    for (let cur = a.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
      if (elToRec.has(cur)) return cur;
      if (!singleItemId(cur, itemId)) break;
      if (cur.tagName === 'LI' || cur.matches('[data-listingid]')) best = cur;
    }
    return best;
  }

  function isNearViewport(node, vw, vh) {
    const r = node.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const h = vh === undefined ? (window.innerHeight || document.documentElement.clientHeight || 0) : vh;
    const w = vw === undefined ? (window.innerWidth || document.documentElement.clientWidth || 0) : vw;
    return r.bottom >= -LOOKAHEAD_PX && r.top <= h + LOOKAHEAD_PX && r.right >= 0 && r.left <= w;
  }

  function scanVisibleIdle() {
    const toStartIdle = [];
    const toStartWaiting = [];
    let vw = 0;
    let vh = 0;
    let hasVp = false;
    recsById.forEach((recs) => {
      for (const rec of recs) {
        if (rec.view !== 'idle' && rec.view !== 'waitingImg') continue;
        if (!rec.el.isConnected) continue;
        if (rec.view === 'idle') {
          if (!hasVp) {
            vh = window.innerHeight || document.documentElement.clientHeight || 0;
            vw = window.innerWidth || document.documentElement.clientWidth || 0;
            hasVp = true;
          }
          if (isNearViewport(rec.el, vw, vh)) toStartIdle.push(rec);
        } else if (cardImageIds(rec.el).length) {
          toStartWaiting.push(rec);
        }
      }
    });
    if (!toStartIdle.length && !toStartWaiting.length) return;
    for (const rec of toStartIdle) {
      io.unobserve(rec.el);
      start(rec);
    }
    for (const rec of toStartWaiting) start(rec);
  }

  function pruneDisconnected() {
    recsById.forEach((recs, id) => {
      for (let i = recs.length - 1; i >= 0; i--) {
        if (!recs[i].el.isConnected) {
          io.unobserve(recs[i].el);
          recs.splice(i, 1);
        }
      }
      if (!recs.length) recsById.delete(id);
    });
  }

  function findCards() {
    pruneDisconnected();
    const toMount = [];
    // Re-attach badges that eBay wiped while hydrating/re-rendering a card.
    recsById.forEach((recs) => recs.forEach((rec) => {
      if (rec.el.isConnected && (!rec.badge || !rec.badge.isConnected)) toMount.push(rec);
    }));
    for (const a of document.querySelectorAll('a[href*="/itm/"]')) {
      const knownCard = anchorToCard.get(a);
      if (knownCard && knownCard.isConnected && elToRec.has(knownCard)) continue;
      const itemId = itemIdOf(a);
      if (!itemId || a.closest('[aria-hidden="true"], #psa-cf-panel, #psa-cf-mkt-pop')) continue;
      if (IS_WATCHLIST && a.closest('.carousel__container, .carousel__list, [class*="merch"], [data-testid*="merch"]')) continue;
      const card = cardFor(a, itemId);
      if (!card) continue;
      anchorToCard.set(a, card);
      if (elToRec.has(card)) continue;
      const titleEl = card.querySelector(TITLE_SEL);
      const rec = {
        el: card,
        itemId,
        epid: epidOfUrl(a.getAttribute('href')),
        title: (titleEl || a).textContent.trim(),
        view: 'idle',
        msg: '',
        noImgTries: 0,
      };
      elToRec.set(card, rec);
      if (!recsById.has(itemId)) recsById.set(itemId, []);
      recsById.get(itemId).push(rec);
      toMount.push(rec);
      io.observe(card);
    }
    if (toMount.length) mountBadges(toMount);
    scanVisibleIdle();
    updatePanel();
  }

  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const rec = elToRec.get(e.target);
      if (rec && rec.el.isConnected) start(rec);
    }
  }, { rootMargin: `${LOOKAHEAD_PX}px 0px` });

  // ---------------------------------------------------------------------------
  // Per-listing workflow
  // ---------------------------------------------------------------------------
  function isFresh(entry) {
    if (!entry || !Array.isArray(entry.c)) return false;
    // Auto-invalidate any stale cached 9-digit leading-zero PSA collision (e.g. 036685012) so it re-scans cleanly.
    if ((entry.g === 'PSA' || !entry.g) && entry.c.some((c) => /^0\d{8}$/.test(c))) return false;
    return entry.c.length > 0 || Date.now() - (entry.t || 0) < NEG_TTL_MS;
  }

  const NON_ENGLISH_RE = /\b(chinese|dutch|french|german|indonesian|italian|japanese|jpn|jp|korean|polish|portuguese|russian|spanish|thai)\b/i;
  const UNSUPPORTED_GRADER_RE = /\b(BGS|BECKETT|SGC|CSG|ARS|HGA|PCG)\b/i;

  function nonEnglishLang(title) {
    const m = (title || '').match(NON_ENGLISH_RE);
    if (!m) return null;
    const w = m[1].toLowerCase();
    return w === 'jp' || w === 'jpn' ? 'Japanese' : w[0].toUpperCase() + w.slice(1);
  }

  function matchedKnownGraders(title) {
    if (!title) return [];
    return GRADERS.filter((g) => g.titleRe.test(title)).map((g) => g.id);
  }

  function allowedGradersFor(title) {
    const known = matchedKnownGraders(title);
    if (IS_WATCHLIST) {
      return known.length ? Object.fromEntries(known.map((id) => [id, true])) : ALL_GRADERS;
    }
    const matchedEnabled = known.filter((id) => settings.graders[id]);
    return matchedEnabled.length ? Object.fromEntries(matchedEnabled.map((id) => [id, true])) : settings.graders;
  }

  /** Returns the grader label if this listing is excluded by the current grader toggles, or null if allowed. */
  function excludedGrader(title) {
    const known = matchedKnownGraders(title);
    if (IS_WATCHLIST) {
      if (known.length) return null;
      const m = (title || '').match(UNSUPPORTED_GRADER_RE);
      return m ? m[1].toUpperCase() : null;
    }
    if (!GRADERS.some((g) => settings.graders[g.id])) return 'Off';
    if (known.length) {
      return known.some((id) => settings.graders[id]) ? null : known[0];
    }
    const m = (title || '').match(UNSUPPORTED_GRADER_RE);
    return m ? m[1].toUpperCase() : null;
  }

  /** Returns a preferred enabled grader id from the title (e.g. 'TAG' or 'PSA'), or null. */
  function hintGrader(title) {
    const allowed = allowedGradersFor(title);
    const known = matchedKnownGraders(title).filter((id) => allowed[id]);
    return known.length === 1 ? known[0] : null;
  }

  function start(rec) {
    const { itemId } = rec;
    const excl = excludedGrader(rec.title);
    if (excl) {
      rec.view = 'excluded';
      rec.msg = excl;
      render(rec);
      updatePanel();
      return;
    }
    const lang = !IS_WATCHLIST && settings.englishOnly ? nonEnglishLang(rec.title) : null;
    if (lang) {
      rec.view = 'nonEnglish';
      rec.msg = lang;
      render(rec);
      return;
    }
    const allowed = allowedGradersFor(rec.title);
    const imgIds = cardImageIds(rec.el);
    const imgId = imgIds[0] || null;
    const cached = cache[itemId];
    const cacheGraderMismatch = IS_WATCHLIST && cached && !cached.c.length && Object.keys(allowed).some((id) => allowed[id] && !settings.graders[id]);
    if (cached && isFresh(cached) && !cacheGraderMismatch && (!imgId || !cached.i || cached.i === imgId)) {
      rec.view = 'result';
      rec.msg = '';
      render(rec);
      if (!cached.c.length && !cached.d) enqueueDeep(itemId, imgIds, hintGrader(rec.title), allowed);
      return;
    }
    if (inflight.has(itemId)) {
      const active = (recsById.get(itemId) || []).find((r) => r !== rec && r.view !== 'idle');
      if (active) { rec.view = active.view; rec.msg = active.msg; render(rec); }
      return;
    }
    const fromTitle = certsFromLabelledText(rec.title, allowed);
    if (fromTitle.c.length) {
      setResult(itemId, { g: fromTitle.g, c: fromTitle.c, s: 'listing title', i: imgId });
      return;
    }
    inflight.set(itemId, 'scan');
    setView(itemId, 'queued');
    scanQueue.push(() => scanMain(rec));
  }

  async function scanMain(rec) {
    const { itemId } = rec;
    const allowed = allowedGradersFor(rec.title);
    const hint = hintGrader(rec.title);
    try {
      let imgIds = cardImageIds(rec.el);
      for (let i = 0; !imgIds.length && i < 3; i++) {
        await sleep(500);
        imgIds = cardImageIds(rec.el);
      }
      if (!imgIds.length) {
        inflight.delete(itemId);
        rec.noImgTries = (rec.noImgTries || 0) + 1;
        if (rec.noImgTries < MAX_NO_IMG_TRIES) {
          // Wait for a DOM mutation (e.g. lazy image load) instead of spinning IntersectionObserver.
          setView(itemId, 'waitingImg');
          return;
        }
        setResult(itemId, { g: null, c: [], s: null, i: null, d: false });
        enqueueDeep(itemId, [], hint, allowed);
        return;
      }

      setView(itemId, 'scanning');
      const tried = [];
      let found = { g: null, c: [] };
      let source = null;
      const toTry = imgIds.slice(0, MAX_DEEP_PHOTOS + 1);
      for (let i = 0; i < toTry.length; i++) {
        tried.push(toTry[i]);
        try {
          const res = await scanPhoto(toTry[i], hint, allowed);
          if (res.c.length) {
            found = res;
            source = i === 0 ? 'barcode in main photo' : 'another card photo';
            break;
          }
        } catch (e) {
          if (i === 0 && toTry.length === 1) throw e;
          log('card photo scan failed', itemId, toTry[i], e);
          if (i === toTry.length - 1 && !found.c.length) throw e;
        }
      }

      setResult(itemId, { g: found.g, c: found.c, s: source, i: imgIds[0], d: false });
      inflight.delete(itemId);
      if (!found.c.length) enqueueDeep(itemId, tried, hint, allowed);
    } catch (e) {
      inflight.delete(itemId);
      warn('scan failed', itemId, e);
      setView(itemId, 'error', e.message);
    }
  }

  function enqueueDeep(itemId, triedImgIds, hint = null, allowed = settings.graders) {
    if (inflight.has(itemId) || status.deepPaused) return;
    inflight.set(itemId, 'deep');
    setView(itemId, 'deepQueued');
    deepQueue.push(async () => {
      try {
        if (status.deepPaused) { setView(itemId, 'result'); return; }
        setView(itemId, 'deep');
        const tried = triedImgIds && triedImgIds.length
          ? triedImgIds
          : cache[itemId] && cache[itemId].i
            ? [cache[itemId].i]
            : [];
        const r = await deepScan(itemId, tried, hint, allowed);
        setResult(itemId, { g: r.g, c: r.c, s: r.s, d: true });
      } catch (e) {
        if (e && e.botCheck) {
          status.deepPaused = true;
          status.notice = 'eBay asked for a verification check, so listing checks are paused. Open any listing normally to clear it, then reload this page.';
          warn('deep scan paused (bot check)', itemId, e);
          setView(itemId, 'result');
        } else if (e && (e.httpStatus === 404 || e.httpStatus === 410)) {
          warn('deep scan failed', itemId, e);
          setResult(itemId, { c: [], s: null, d: true, e: e.message });
        } else {
          // Transient network/timeout/5xx error: keep tappable to retry without poisoning the cache.
          warn('deep scan failed (transient)', itemId, e);
          setView(itemId, 'error', e && e.message ? e.message : 'listing check failed');
        }
      } finally {
        inflight.delete(itemId);
        updatePanel();
      }
    });
  }

  // ---------------------------------------------------------------------------
  // UI: badges
  // ---------------------------------------------------------------------------
  const CSS = `
  .psa-cf-badge{display:block!important;position:absolute!important;top:6px!important;left:6px!important;right:auto!important;bottom:auto!important;
    width:auto!important;height:auto!important;z-index:10;max-width:calc(100% - 12px);box-sizing:border-box;
    font:600 calc(12px * var(--psa-cf-scale, 1.5))/1.25 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
    padding:calc(4px * var(--psa-cf-scale, 1.5)) calc(7px * var(--psa-cf-scale, 1.5));border-radius:calc(6px * var(--psa-cf-scale, 1.5));
    color:#fff;background:rgba(0,0,0,.55);box-shadow:0 1px 3px rgba(0,0,0,.3);pointer-events:auto;cursor:default;
    white-space:normal;word-break:break-word;letter-spacing:.1px}
  .psa-cf-badge[hidden]{display:none!important}
  .psa-cf-badge a{color:inherit;text-decoration:underline;text-underline-offset:2px}
  .psa-cf-badge a .psa-cf-ext-icon{display:inline-block;width:.82em;height:.82em;vertical-align:-.1em;margin-left:.22em;opacity:.9}
  .psa-cf-mkt-btn{display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;margin-left:5px;padding:0;
    width:1.35em;height:1.35em;border-radius:999px;border:1px solid rgba(255,255,255,.45);background:rgba(255,255,255,.16);
    color:inherit;cursor:pointer;line-height:1;flex-shrink:0;transition:background .12s ease,border-color .12s ease}
  .psa-cf-mkt-btn:hover,.psa-cf-mkt-btn[aria-expanded="true"]{background:rgba(255,255,255,.32);border-color:rgba(255,255,255,.85)}
  .psa-cf-mkt-btn svg{width:.85em;height:.85em;display:block}
  .psa-cf-psa-svg{position:absolute;left:0;top:0;pointer-events:none;touch-action:none;user-select:none;-webkit-user-select:none;z-index:5;overflow:visible}
  .psa-cf-psa-svg .psa-cf-ctr-line-grp{pointer-events:all;touch-action:none}
  .psa-cf-psa-svg .psa-cf-ctr-hit,.psa-cf-psa-svg .psa-cf-ctr-vis,.psa-cf-psa-svg .psa-cf-ctr-handle{pointer-events:all}
  .psa-cf-psa-svg .psa-cf-ctr-line-grp.is-lr{cursor:ew-resize}
  .psa-cf-psa-svg .psa-cf-ctr-line-grp.is-tb{cursor:ns-resize}
  .psa-cf-psa-svg.psa-cf-hover-lr .psa-cf-ctr-line-grp{cursor:ew-resize}
  .psa-cf-psa-svg.psa-cf-hover-tb .psa-cf-ctr-line-grp{cursor:ns-resize}
  .psa-cf-psa-svg .psa-cf-ctr-handle{opacity:.9;transition:r .1s ease,opacity .1s ease}
  .psa-cf-psa-svg .psa-cf-ctr-line-grp.is-hovered .psa-cf-ctr-vis,.psa-cf-psa-svg .psa-cf-ctr-line-grp.is-dragging .psa-cf-ctr-vis{stroke-width:9}
  .psa-cf-psa-svg .psa-cf-ctr-line-grp.is-hovered .psa-cf-ctr-handle,.psa-cf-psa-svg .psa-cf-ctr-line-grp.is-dragging .psa-cf-ctr-handle{opacity:1;r:19}
  #psa-cf-psa-bar{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;width:100%;margin:12px 0 18px;box-sizing:border-box;
    font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#1f2328}
  .psa-cf-psa-card{background:#fff;border:1px solid #d0d7de;border-radius:10px;padding:10px 12px;box-shadow:0 1px 3px rgba(0,0,0,.06);
    display:flex;flex-direction:column;gap:6px;box-sizing:border-box}
  .psa-cf-psa-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
  .psa-cf-psa-side{font-size:13px;font-weight:700;color:#1f2328}
  .psa-cf-psa-grade{font-size:11.5px;font-weight:700;padding:2px 8px;border-radius:999px;border:1px solid #d8dee4;background:#f6f8fa;color:#1f2328}
  .psa-cf-psa-grade.is-g10{background:#dafbe1;border-color:#4ac26b;color:#116329}
  .psa-cf-psa-grade.is-g9{background:#ddf4ff;border-color:#54aeff;color:#0550ae}
  .psa-cf-psa-grade.is-g8{background:#fff8c5;border-color:#d4a72c;color:#7d4e00}
  .psa-cf-psa-grade.is-g7{background:#fff1e5;border-color:#fb8f44;color:#953800}
  .psa-cf-psa-grade.is-poor{background:#ffebe9;border-color:#ff8182;color:#a40e26}
  .psa-cf-psa-metrics{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:13px;font-weight:600;
    font-variant-numeric:tabular-nums;color:#24292f}
  .psa-cf-psa-metric{white-space:nowrap}
  .psa-cf-psa-note{font-size:11.5px;color:#9a6700;background:#fff8c5;border:1px solid #eed278;border-radius:6px;padding:3px 7px}
  .psa-cf-psa-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px}
  .psa-cf-psa-btn{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;padding:4px 9px;border-radius:6px;
    border:1px solid #d0d7de;background:#f6f8fa;color:#1f2328;cursor:pointer;line-height:1.25}
  .psa-cf-psa-btn:hover:not(:disabled){background:#eaeef2}
  .psa-cf-psa-btn:disabled{opacity:.45;cursor:default}
  .psa-cf-psa-btn svg{width:13px;height:13px;flex-shrink:0}
  .psa-cf-psa-status{font-size:12.5px;color:#59636e;padding:6px 2px}
  .psa-cf-lb-svg{position:fixed;pointer-events:none;touch-action:none;user-select:none;-webkit-user-select:none;z-index:2147483645;overflow:visible}
  .psa-cf-lb-svg .psa-cf-ctr-line-grp{pointer-events:all;touch-action:none}
  .psa-cf-lb-svg .psa-cf-ctr-hit,.psa-cf-lb-svg .psa-cf-ctr-vis,.psa-cf-lb-svg .psa-cf-ctr-handle{pointer-events:all}
  .psa-cf-lb-svg .psa-cf-ctr-line-grp.is-lr{cursor:ew-resize}
  .psa-cf-lb-svg .psa-cf-ctr-line-grp.is-tb{cursor:ns-resize}
  .psa-cf-lb-svg.psa-cf-hover-lr .psa-cf-ctr-line-grp{cursor:ew-resize}
  .psa-cf-lb-svg.psa-cf-hover-tb .psa-cf-ctr-line-grp{cursor:ns-resize}
  .psa-cf-lb-svg .psa-cf-ctr-handle{opacity:.9;transition:r .1s ease,opacity .1s ease}
  .psa-cf-lb-svg .psa-cf-ctr-line-grp.is-hovered .psa-cf-ctr-vis,.psa-cf-lb-svg .psa-cf-ctr-line-grp.is-dragging .psa-cf-ctr-vis{stroke-width:6}
  .psa-cf-lb-svg .psa-cf-ctr-line-grp.is-hovered .psa-cf-ctr-handle,.psa-cf-lb-svg .psa-cf-ctr-line-grp.is-dragging .psa-cf-ctr-handle{opacity:1;r:14}
  #psa-cf-lb-hud{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483646;
    display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap;max-width:calc(100vw - 24px);box-sizing:border-box;
    background:rgba(15,18,22,.92);color:#f0f6fc;border:1px solid rgba(255,255,255,.18);border-radius:10px;padding:8px 12px;
    box-shadow:0 8px 28px rgba(0,0,0,.45);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
    font:13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;pointer-events:auto}
  #psa-cf-lb-hud .psa-cf-lb-side{font-weight:700;color:#fff;white-space:nowrap}
  #psa-cf-lb-hud .psa-cf-lb-metric{font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap;color:#e6edf3}
  #psa-cf-lb-hud .psa-cf-lb-sub{font-size:11.5px;color:#9da7b3;margin-left:4px;font-weight:500}
  #psa-cf-lb-hud .psa-cf-lb-actions{display:flex;align-items:center;gap:6px}
  #psa-cf-lb-hud .psa-cf-lb-btn{font-size:12px;font-weight:600;padding:4px 9px;border-radius:6px;
    border:1px solid rgba(255,255,255,.24);background:rgba(255,255,255,.1);color:#f0f6fc;cursor:pointer;line-height:1.2}
  #psa-cf-lb-hud .psa-cf-lb-btn:hover:not(:disabled){background:rgba(255,255,255,.2)}
  #psa-cf-lb-hud .psa-cf-lb-btn:disabled{opacity:.4;cursor:default}
  #psa-cf-loupe{position:fixed;width:168px;height:168px;box-sizing:border-box;border-radius:12px;overflow:hidden;pointer-events:none!important;z-index:2147483647;
    background:#141619;border:2px solid rgba(255,255,255,.92);box-shadow:0 0 0 1px rgba(0,0,0,.65),0 10px 28px rgba(0,0,0,.48)}
  #psa-cf-loupe *{pointer-events:none!important}
  .psa-cf-lb-active div[style*="background-image"][style*="cloudfront.net/cert/"]{display:none!important}
  #psa-cf-loupe[hidden]{display:none}
  #psa-cf-loupe .psa-cf-loupe-svg{display:block;width:100%;height:100%}
  #psa-cf-loupe .psa-cf-loupe-badge{position:absolute;left:50%;bottom:5px;transform:translateX(-50%);white-space:nowrap;
    padding:2px 6px;border-radius:999px;background:rgba(15,18,22,.86);color:#fff;border:1px solid rgba(255,255,255,.2);
    font:700 11px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;font-variant-numeric:tabular-nums}
  #psa-cf-mkt-pop{position:fixed;z-index:2147483647;width:min(368px,calc(100vw - 24px));max-height:min(80vh,540px);overflow-y:auto;box-sizing:border-box;
    background:#fff;color:#1f2328;border-radius:12px;border:1px solid #d0d7de;box-shadow:0 10px 30px rgba(0,0,0,.28);padding:12px 14px;
    font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
  #psa-cf-mkt-pop[hidden]{display:none}
  #psa-cf-mkt-pop .psa-cf-mkt-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:8px}
  #psa-cf-mkt-pop .psa-cf-mkt-title{font-size:13.5px;font-weight:700;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  #psa-cf-mkt-pop .psa-cf-mkt-close{border:0;background:transparent;color:#59636e;font-size:18px;line-height:1;padding:0 2px;cursor:pointer;flex-shrink:0}
  #psa-cf-mkt-pop .psa-cf-mkt-close:hover{color:#1f2328}
  #psa-cf-mkt-pop .psa-cf-mkt-meta{display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:11.5px;color:#59636e;margin-bottom:9px}
  #psa-cf-mkt-pop .psa-cf-mkt-chip{background:#eef2f6;color:#1f2328;font-weight:600;padding:2px 7px;border-radius:999px}
  #psa-cf-mkt-pop .psa-cf-mkt-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-bottom:9px}
  #psa-cf-mkt-pop .psa-cf-mkt-cell{display:flex;flex-direction:column;align-items:center;justify-content:flex-start;width:100%;box-sizing:border-box;
    font:inherit;color:inherit;background:#f6f8fa;border:1px solid #d8dee4;border-radius:8px;padding:6px 5px;text-align:center;
    transition:background .12s ease,border-color .12s ease}
  #psa-cf-mkt-pop button.psa-cf-mkt-cell{cursor:pointer}
  #psa-cf-mkt-pop button.psa-cf-mkt-cell:hover{background:#eef6ff;border-color:#54aeff}
  #psa-cf-mkt-pop .psa-cf-mkt-cell.is-selected{background:#eef6ff;border-color:#0969da;box-shadow:inset 0 0 0 1px #0969da}
  #psa-cf-mkt-pop .psa-cf-mkt-grade{font-size:11px;font-weight:700;color:#59636e;margin-bottom:2px}
  #psa-cf-mkt-pop .psa-cf-mkt-cell.is-selected .psa-cf-mkt-grade{color:#0969da}
  #psa-cf-mkt-pop .psa-cf-mkt-val{font-size:14px;font-weight:700;color:#1f2328;line-height:1.2}
  #psa-cf-mkt-pop .psa-cf-mkt-sub{display:flex;flex-direction:column;gap:1px;font-size:10.5px;color:#59636e;margin-top:3px;line-height:1.3}
  #psa-cf-mkt-pop .psa-cf-mkt-sub-line{white-space:nowrap;min-height:1.3em}
  #psa-cf-mkt-pop .psa-cf-mkt-others{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:9px}
  #psa-cf-mkt-pop .psa-cf-mkt-other{font-size:11px;background:#f6f8fa;border:1px solid #d8dee4;border-radius:6px;padding:2px 6px;color:#1f2328}
  #psa-cf-mkt-pop .psa-cf-mkt-other.is-current{background:#eef6ff;border-color:#0969da;font-weight:600}
  #psa-cf-mkt-pop .psa-cf-mkt-sec{font-size:11px;font-weight:700;color:#59636e;text-transform:uppercase;letter-spacing:.3px;margin:6px 0 4px}
  #psa-cf-mkt-pop .psa-cf-mkt-comps{display:flex;flex-direction:column;gap:4px;margin-bottom:9px}
  #psa-cf-mkt-pop .psa-cf-mkt-comp{font-size:12px;padding:4px 0;border-bottom:1px solid #eef1f4}
  #psa-cf-mkt-pop .psa-cf-mkt-comp:last-child{border-bottom:0}
  #psa-cf-mkt-pop .psa-cf-mkt-comp-row{display:flex;justify-content:space-between;align-items:baseline;gap:8px}
  #psa-cf-mkt-pop .psa-cf-mkt-comp-btn{border:0;background:transparent;padding:1px 4px;margin:-1px -4px;border-radius:4px;color:#0969da;font:600 12px/1.3 inherit;cursor:pointer;white-space:nowrap}
  #psa-cf-mkt-pop .psa-cf-mkt-comp-btn:hover,#psa-cf-mkt-pop .psa-cf-mkt-comp-btn[aria-expanded="true"]{background:#eef6ff;text-decoration:underline}
  #psa-cf-mkt-pop .psa-cf-mkt-comp-meta{color:#59636e;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  #psa-cf-mkt-pop .psa-cf-sale-drawer{margin-top:6px;padding:8px;background:#f6f8fa;border:1px solid #d8dee4;border-radius:8px}
  #psa-cf-mkt-pop .psa-cf-sale-hero{display:flex;gap:9px;align-items:flex-start}
  #psa-cf-mkt-pop .psa-cf-sale-img{width:72px;height:96px;object-fit:contain;background:#fff;border:1px solid #d8dee4;border-radius:6px;flex-shrink:0}
  #psa-cf-mkt-pop .psa-cf-sale-title{font-size:12px;font-weight:700;line-height:1.3;margin-bottom:3px;word-break:break-word;color:#1f2328}
  #psa-cf-mkt-pop .psa-cf-sale-price{font-size:13.5px;font-weight:700;color:#1f2328;margin-top:3px}
  #psa-cf-mkt-pop .psa-cf-sale-sub{font-size:11px;color:#59636e;margin-top:2px}
  #psa-cf-mkt-pop .psa-cf-sale-actions{margin-top:6px;display:flex;gap:6px;flex-wrap:wrap}
  #psa-cf-mkt-pop .psa-cf-mkt-msg{font-size:12.5px;color:#59636e;padding:6px 0 8px}
  #psa-cf-mkt-pop .psa-cf-mkt-foot{display:flex;gap:6px;flex-wrap:wrap;padding-top:8px;border-top:1px solid #eef1f4}
  #psa-cf-mkt-pop .psa-cf-mkt-link{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;padding:5px 9px;border-radius:6px;
    border:1px solid #d0d7de;background:#f6f8fa;color:#1f2328;text-decoration:none;cursor:pointer}
  #psa-cf-mkt-pop .psa-cf-mkt-link:hover{background:#eaeef2}
  #psa-cf-mkt-pop .psa-cf-mkt-link .psa-cf-ext-icon{width:1em;height:1em;flex-shrink:0;opacity:.8}
  .psa-cf-badge.psa-cf-match{background:#1a7f37}
  .psa-cf-badge.psa-cf-nomatch{background:rgba(90,90,90,.7)}
  .psa-cf-badge.psa-cf-norange{background:#0969da}
  .psa-cf-badge.psa-cf-none{background:rgba(90,90,90,.7)}
  .psa-cf-badge.psa-cf-error{background:#9a6700}
  .psa-cf-badge.psa-cf-tap{cursor:pointer}
  @media (pointer: coarse), (max-width: 768px){
    .psa-cf-badge{position:static!important;top:auto!important;left:auto!important;margin:6px 0 0!important;max-width:100%!important;width:fit-content!important;z-index:auto}
    .psa-cf-badge.psa-cf-item-below{margin:6px 12px 10px!important}
    .m-item-3-col__column--image:has(> .psa-cf-badge),.m-item-3-col__column--imageResize:has(> .psa-cf-badge){height:auto!important}
  }
  .psa-cf-card-match{outline:var(--psa-cf-border, 4px) solid #1a7f37!important;outline-offset:calc(-1 * var(--psa-cf-border, 4px));border-radius:10px}
  .psa-cf-card-nomatch{opacity:.28;filter:grayscale(65%);transition:opacity .15s ease,filter .15s ease}
  @media (hover: hover) and (pointer: fine){.psa-cf-card-nomatch:hover{opacity:.75;filter:grayscale(15%)}}
  .psa-cf-card-nomatch.psa-cf-reveal{opacity:.75;filter:grayscale(15%)}
  .psa-cf-card-norange{outline:var(--psa-cf-border, 4px) solid #0969da!important;outline-offset:calc(-1 * var(--psa-cf-border, 4px));border-radius:10px}
  #psa-cf-fab{position:fixed;right:12px;bottom:calc(12px + env(safe-area-inset-bottom, 0px));z-index:2147483646;border:0;border-radius:20px;padding:9px 14px;
    font:700 14px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#fff;background:#1f2328;
    box-shadow:0 2px 8px rgba(0,0,0,.35);cursor:pointer}
  #psa-cf-panel{position:fixed;right:12px;bottom:calc(58px + env(safe-area-inset-bottom, 0px));z-index:2147483647;width:min(340px,calc(100vw - 24px));box-sizing:border-box;
    background:#fff;color:#1f2328;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.3);padding:14px 16px;
    font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}
  #psa-cf-panel[hidden]{display:none}
  #psa-cf-panel h2{font-size:16px;margin:0 0 10px}
  #psa-cf-panel label{display:block;margin:8px 0 2px;font-weight:600}
  #psa-cf-panel .psa-cf-row{display:flex;gap:8px}
  #psa-cf-panel .psa-cf-row > div{flex:1}
  #psa-cf-panel input[type=text]{width:100%;box-sizing:border-box;font-size:16px;padding:6px 8px;border:1px solid #d0d7de;border-radius:6px}
  #psa-cf-panel input[type=range]{width:100%;margin:4px 0 0;cursor:pointer}
  #psa-cf-panel .psa-cf-scale-head{display:flex;justify-content:space-between;align-items:baseline}
  #psa-cf-panel .psa-cf-scale-val{font-size:13px;color:#59636e;font-weight:400}
  #psa-cf-panel .psa-cf-check{display:flex;gap:8px;align-items:center;font-weight:600;margin-top:10px;cursor:pointer}
  #psa-cf-panel .psa-cf-pills{display:flex;flex-wrap:wrap;gap:6px;margin:4px 0 4px}
  #psa-cf-panel .psa-cf-pill{font-size:13px;font-weight:600;padding:5px 12px;border-radius:999px;border:1px solid #d0d7de;background:#f6f8fa;color:#59636e;cursor:pointer}
  #psa-cf-panel .psa-cf-pill[aria-pressed="true"]{background:#1f2328;color:#fff;border-color:#1f2328}
  #psa-cf-panel .psa-cf-warn{color:#9a6700;font-size:12px;margin-top:4px}
  #psa-cf-panel .psa-cf-notice{margin-top:8px;font-size:13px;color:#9a6700}
  #psa-cf-panel .psa-cf-buttons{display:flex;gap:8px;margin-top:12px}
  #psa-cf-panel button{font-size:14px;padding:6px 10px;border-radius:6px;border:1px solid #d0d7de;background:#f6f8fa;cursor:pointer}
  `;

  function injectCss() {
    if (document.getElementById('psa-cf-style')) return;
    const style = document.createElement('style');
    style.id = 'psa-cf-style';
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function mountBadges(recs) {
    // Phase 1: DOM queries and style reads only (avoids per-card forced layout).
    const plan = [];
    for (const rec of recs) {
      const stale = [];
      for (const n of rec.el.querySelectorAll('psa-cf-badge')) {
        if (n !== rec.badge) stale.push(n);
      }
      const media = rec.el.querySelector(MEDIA_SEL);
      const img = media ? null : rec.el.querySelector('img');
      const link = img && img.closest('a');
      const host = media || (link && rec.el.contains(link) && link.parentElement ? link.parentElement : img ? img.parentElement : rec.el);
      const needsRelative = getComputedStyle(host).position === 'static';
      plan.push({ rec, stale, host, needsRelative });
    }
    // Phase 2: DOM mutations and badge rendering.
    for (const { rec, stale, host, needsRelative } of plan) {
      // Remove any stale badges left over from cloned cards or saved DOM snapshots.
      for (const n of stale) n.remove();
      if (needsRelative) host.style.position = 'relative';
      const badge = document.createElement('psa-cf-badge'); // custom tag: eBay styles `.su-image > div` to fill the photo
      badge.className = 'psa-cf-badge';
      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        if (e.target.closest('a, .psa-cf-mkt-btn')) return; // cert link or action button handles its own click
        e.preventDefault();
        const entry = cache[rec.itemId];
        if (rec.view === 'result' && entry && !entry.c.length && !entry.d && !inflight.has(rec.itemId)) {
          status.deepPaused = false;
          enqueueDeep(rec.itemId, cardImageIds(rec.el), hintGrader(rec.title), allowedGradersFor(rec.title));
        } else if (rec.view === 'error') {
          if (entry && !entry.c.length && !entry.d) {
            status.deepPaused = false;
            enqueueDeep(rec.itemId, cardImageIds(rec.el), hintGrader(rec.title), allowedGradersFor(rec.title));
          } else {
            rec.noImgTries = 0;
            start(rec);
          }
        }
      });
      host.appendChild(badge);
      rec.badge = badge;
      render(rec);
    }
  }

  function mountBadge(rec) {
    mountBadges([rec]);
  }

  function appendCertLinks(nodes, certs, graderId) {
    const grader = GRADER_MAP[graderId] || GRADER_MAP.PSA;
    certs.forEach((c, idx) => {
      if (idx > 0) nodes.push(', ');
      const safeCert = String(c).replace(/[^A-Za-z0-9]/g, '');
      nodes.push(el('a', {
        href: grader.certUrl(safeCert),
        target: '_blank',
        rel: 'noopener noreferrer',
      }, safeCert));
    });
  }

  // ---------------------------------------------------------------------------
  // On-click Market Insights (eBay /wcs/get-market-data + /wcs/get-multi-grader-pop-report)
  // ---------------------------------------------------------------------------
  const marketCache = new Map(); // itemId -> { done, market, pop, gradeSales, authRequired, error }
  const PSA_GRADER_ID = '275010';
  const PSA_GRADE_IDS = { 10: '275020', 9: '275022', 8: '275024' };
  let marketPop = null;
  let marketAnchorBtn = null;
  let marketActiveId = null;
  let expandedSaleKey = null;
  let selectedSalesGrade = null;
  let wcsApolloSrt = null;
  let wcsApolloSrtPromise = null;

  const OTHER_GRADE_SALES_QUERY = `query getItemDataWithListingId($includeInfo: Boolean = false, $includeItemGradePriceGuidance: Boolean = false, $includeItemGradeRecommendations: Boolean = false, $includeItemGradeMetricsTrends: Boolean = false, $includeItemGradeListings: Boolean = false, $includeOtherGradePriceGuidance: Boolean = false, $includeOtherGradeRecommendations: Boolean = false, $includeOtherGradeMetricsTrends: Boolean = false, $includeOtherGradeListings: Boolean = false, $includeUngradedCondition: Boolean = false, $includeMarketplaceListings: Boolean = false, $listingInput: ListingV2ByIdInput!, $upgInput: TradingCardViewItemGuidanceInput!, $marketplaceListingInput: PriceGuidanceMarketplaceListingsInput!, $priceGuidanceListingsInput: PriceGuidanceListingsInput!, $suggestedPriceType: SuggestedPriceType = MEDIAN_PRICE, $tradingCardPriceGuidanceGraderFilter: TradingCardPriceGuidanceGraderFilter!) {
  listingV2ById(listingInput: $listingInput) {
    listing {
      ...ListingInfoFragment @include(if: $includeInfo)
      items {
        autoTagProduct {
          id
        }
        itemCollectiblePriceGuidance {
          tradingCardsOnViewItem(input: $upgInput) {
            priceGuidance @include(if: $includeItemGradePriceGuidance) {
              ...UnifiedPriceGuidanceResultFragment
            }
            priceGuidanceByUngradedCondition @include(if: $includeUngradedCondition) {
              ...UnifiedPriceGuidanceOtherGradeResultFragment
            }
            priceGuidanceByGradingCompany(input: $tradingCardPriceGuidanceGraderFilter) @include(if: $includeOtherGradePriceGuidance) {
              ...GraderPriceGuidanceFragment
            }
          }
        }
      }
    }
  }
}

fragment ListingInfoFragment on ListingV2 {
  listingId
  category {
    primaryCategory {
      id
    }
  }
  photos {
    ebayPictureUrl
  }
  sellerProduct {
    title
    epid {
      id
    }
  }
  itemCondition {
    id
    displayName
    itemConditionDescriptors {
      conditionDescriptor {
        id
        displayName
      }
      conditionDescriptorValues {
        id
        displayName
      }
    }
  }
}

fragment UnifiedPriceGuidanceResultFragment on PriceGuidanceResult {
  recommendations @include(if: $includeItemGradeRecommendations) {
    fixedPrice {
      ...PriceGuidanceSuggestionFragment
    }
    auction(suggestedPriceType: $suggestedPriceType) {
      ...PriceGuidanceSuggestionFragment
    }
    soldPriceRange {
      minPrice {
        ...ConvertedPriceFragment
      }
      maxPrice {
        ...ConvertedPriceFragment
      }
    }
  }
  metricsTrends @include(if: $includeItemGradeMetricsTrends) {
    medianPrice {
      ...ConvertedPriceFragment
    }
    itemSoldCount
    soldDate
  }
  ... @include(if: $includeItemGradeListings) {
    listings(priceGuidanceListingsInput: $priceGuidanceListingsInput) @skip(if: $includeMarketplaceListings) {
      ...PriceGuidanceItemMetricFragment
    }
    marketplaceListings(input: $marketplaceListingInput) @include(if: $includeMarketplaceListings) {
      ...PriceGuidanceMarketplaceListingMetricFragment
    }
  }
  meta {
    totalTransactions
    totalUnitSold
    totalSellers
    dateWindowAppliedInDays
  }
}

fragment PriceGuidanceSuggestionFragment on PriceGuidanceSuggestion {
  suggestedPrice {
    ...ConvertedPriceFragment
  }
}

fragment ConvertedPriceFragment on ConvertedPrice {
  original {
    ...PriceFragment
  }
  converted {
    ...PriceFragment
  }
}

fragment PriceFragment on Price {
  amount
  currency
}

fragment PriceGuidanceItemMetricFragment on PriceGuidanceItemMetric {
  proofPoint {
    ...PriceGuidanceProofPointFragment
  }
  price {
    ...ConvertedPriceFragment
  }
  shippingCost {
    ...ConvertedPriceFragment
  }
  soldDate
}

fragment PriceGuidanceProofPointFragment on PriceGuidanceProofPoint {
  listingId
  title
  image {
    url
    height
    width
  }
  mskuDetails {
    recommendedTradingCardProduct {
      id
      title
      imageUrls
    }
    variationId
  }
  listingFormat
  condition {
    id
    categoryId
  }
  aspects {
    displayName
    aspectValues
  }
  status
  bestOffer
  bidCount
  quantity
  source
}

fragment PriceGuidanceMarketplaceListingMetricFragment on PriceGuidanceMarketplaceListingMetric {
  proofPoint {
    ...PriceGuidanceProofPointFragment
  }
  price {
    original {
      ...AmountFragment
    }
    converted {
      ...AmountFragment
    }
  }
  shippingCost {
    original {
      ...AmountFragment
    }
    converted {
      ...AmountFragment
    }
  }
  soldDate
}

fragment AmountFragment on Amount {
  value
  currency
}

fragment GraderPriceGuidanceFragment on TradingCardPriceGuidanceGraderStats {
  grader {
    id
    displayName
  }
  grades {
    grade {
      id
      displayName
    }
    priceGuidance {
      ...UnifiedPriceGuidanceOtherGradeResultFragment
    }
  }
}

fragment UnifiedPriceGuidanceOtherGradeResultFragment on PriceGuidanceResult {
  recommendations @include(if: $includeOtherGradeRecommendations) {
    fixedPrice {
      ...PriceGuidanceSuggestionFragment
    }
    auction(suggestedPriceType: $suggestedPriceType) {
      ...PriceGuidanceSuggestionFragment
    }
    soldPriceRange {
      minPrice {
        ...ConvertedPriceFragment
      }
      maxPrice {
        ...ConvertedPriceFragment
      }
    }
  }
  metricsTrends @include(if: $includeOtherGradeMetricsTrends) {
    medianPrice {
      ...ConvertedPriceFragment
    }
    itemSoldCount
    soldDate
  }
  ... @include(if: $includeOtherGradeListings) {
    listings(priceGuidanceListingsInput: $priceGuidanceListingsInput) @skip(if: $includeMarketplaceListings) {
      ...PriceGuidanceItemMetricFragment
    }
    marketplaceListings(input: $marketplaceListingInput) @include(if: $includeMarketplaceListings) {
      ...PriceGuidanceMarketplaceListingMetricFragment
    }
  }
  meta {
    totalTransactions
    totalUnitSold
    totalSellers
    dateWindowAppliedInDays
  }
}`;

  function shortGraderName(name, id) {
    if (id === '275010' || /\bPSA\b|Professional\s+Sports\s+Authenticator/i.test(name || '')) return 'PSA';
    if (id === '275015' || /\bCGC\b|Certified\s+Guaranty\s+Company/i.test(name || '')) return 'CGC';
    if (id === '275013' || /\bBGS\b|Beckett/i.test(name || '')) return 'BGS';
    if (id === '275012' || /\bSGC\b|Sportscard\s+Guaranty/i.test(name || '')) return 'SGC';
    if (/\bTAG\b|Technical\s+Authentication/i.test(name || '')) return 'TAG';
    if (/\bACE\b/i.test(name || '')) return 'ACE';
    return (name || '').replace(/\s*\([^)]*\)/g, '').trim() || 'Graded';
  }

  function fmtMoney(amount, currency = 'USD') {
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

  function fmtSoldDate(iso) {
    if (!iso) return '';
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    const dt = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : new Date(iso);
    if (Number.isNaN(dt.getTime())) return String(iso);
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }

  function cleanCardQuery(rawTitle, grader, grade) {
    let q = String(rawTitle || '')
      .replace(/\b(?:PSA|CGC|BGS|SGC|TAG|ACE)\s*(?:10|[1-9](?:\.5)?)\b/gi, ' ')
      .replace(/\b(?:GEM\s*MINT|MINT|NM-?MT|EX-?MT|POP\s*\d+|CERT\s*#?\s*[A-Z]?\d+|ENGLISH|CARD|TCG|POK[EÉ]MON\s+TCG)\b/gi, ' ')
      .replace(/[^\w\s/-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (grader && grade) q = `${q} ${grader} ${grade}`.trim();
    return q || String(rawTitle || '').trim();
  }

  function cardLadderCertGrader(rawGrader) {
    const g = String(rawGrader || '').trim().toUpperCase();
    if (g === 'PSA') return 'psa';
    if (g === 'CGC' || g === 'CSG') return 'cgc';
    if (g === 'BGS' || g === 'BVG' || g === 'BECKETT') return 'beckett';
    if (g === 'SGC') return 'sgc';
    return null;
  }

  function isValidCardLadderCert(clGrader, cert) {
    if (!clGrader || !cert) return false;
    if (clGrader === 'psa') return /^\d{8,9}$/.test(cert);
    if (clGrader === 'cgc') return /^\d+$/.test(cert);
    if (clGrader === 'beckett') return /^\d+$/.test(cert);
    if (clGrader === 'sgc') return /^[\d-]+$/.test(cert) && /\d/.test(cert);
    return false;
  }

  function buildCardLadderTarget(ctx, ownGrader, clQuery) {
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

  function parseMoneyField(field) {
    const obj = field && (field.converted || field.original || field);
    if (!obj || typeof obj !== 'object') return null;
    const raw = obj.amount != null ? obj.amount : obj.value;
    if (raw == null || raw === '') return null;
    const n = Number(raw);
    return Number.isFinite(n) ? { amount: n, currency: obj.currency || 'USD' } : null;
  }

  function parseSoldListings(rows) {
    return (Array.isArray(rows) ? rows : [])
      .map((row) => {
        if (!row) return null;
        const pp = row.proofPoint || {};
        const p = parseMoneyField(row.price);
        const sh = parseMoneyField(row.shippingCost);
        const mskuProd = pp.mskuDetails && pp.mskuDetails.recommendedTradingCardProduct;
        const rawImg = (pp.image && pp.image.url) || (mskuProd && Array.isArray(mskuProd.imageUrls) && mskuProd.imageUrls[0]) || '';
        const imgUrl = typeof rawImg === 'string' && /^https:\/\//i.test(rawImg) ? rawImg : null;
        const aspects = Array.isArray(pp.aspects)
          ? pp.aspects
            .filter((a) => a && a.displayName && Array.isArray(a.aspectValues) && a.aspectValues.length)
            .map((a) => ({ name: String(a.displayName).trim(), value: a.aspectValues.join(', ').trim() }))
          : [];
        return {
          listingId: pp.listingId || null,
          title: pp.title || (mskuProd && mskuProd.title) || '',
          imageUrl: imgUrl,
          soldDate: row.soldDate || '',
          price: p ? p.amount : null,
          currency: (p && p.currency) || (sh && sh.currency) || 'USD',
          shipping: sh ? sh.amount : 0,
          format: pp.listingFormat || (Number(pp.bidCount || 0) > 0 ? 'AUCTION' : ''),
          bestOffer: !!pp.bestOffer,
          bidCount: Number(pp.bidCount || 0),
          quantity: Number(pp.quantity || 1),
          aspects,
        };
      })
      .filter((s) => s && (s.price != null || s.soldDate))
      .sort((a, b) => String(b.soldDate).localeCompare(String(a.soldDate)));
  }

  function parseMarketPayload(json) {
    const listing = json && json.data && json.data.listingV2ById && json.data.listingV2ById.listing;
    if (!listing) return null;
    const item0 = Array.isArray(listing.items) ? listing.items[0] : null;
    const epid = (listing.sellerProduct && listing.sellerProduct.epid && listing.sellerProduct.epid.id)
      || (item0 && item0.autoTagProduct && item0.autoTagProduct.id)
      || null;
    const categoryId = (listing.category && listing.category.primaryCategory && listing.category.primaryCategory.id) || '183454';
    const conditionId = (listing.itemCondition && listing.itemCondition.id) || '2750';
    const title = (listing.sellerProduct && listing.sellerProduct.title) || '';

    let ownGrader = null;
    let ownGrade = null;
    const descs = (listing.itemCondition && listing.itemCondition.itemConditionDescriptors) || [];
    for (const d of descs) {
      const cid = d && d.conditionDescriptor && d.conditionDescriptor.id;
      const val = Array.isArray(d && d.conditionDescriptorValues) ? d.conditionDescriptorValues[0] : null;
      if (!val) continue;
      if (cid === '27501') ownGrader = shortGraderName(val.displayName, val.id);
      if (cid === '27502') ownGrade = String(val.displayName || '').trim();
    }

    const tc = item0 && item0.itemCollectiblePriceGuidance && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem;
    const extractGuidance = (pg) => {
      if (!pg) return null;
      const rec = pg.recommendations || {};
      const sug = (rec.fixedPrice && rec.fixedPrice.suggestedPrice && rec.fixedPrice.suggestedPrice.original)
        || (rec.auction && rec.auction.suggestedPrice && rec.auction.suggestedPrice.original)
        || null;
      const rng = rec.soldPriceRange || {};
      const min = rng.minPrice && rng.minPrice.original;
      const max = rng.maxPrice && rng.maxPrice.original;
      const meta = pg.meta || {};
      const count = Number(meta.totalTransactions || meta.totalUnitSold || 0);
      if (!sug && !count) return null;
      return {
        amount: sug ? Number(sug.amount) : null,
        currency: (sug && sug.currency) || (min && min.currency) || 'USD',
        min: min ? Number(min.amount) : null,
        max: max ? Number(max.amount) : null,
        count,
        windowDays: Number(meta.dateWindowAppliedInDays || 90),
      };
    };

    const ownPg = tc && tc.priceGuidance;
    const ownGuidance = extractGuidance(ownPg);
    const recentSales = parseSoldListings(ownPg && ownPg.listings);

    const raw = extractGuidance(tc && tc.priceGuidanceByUngradedCondition);
    const byGrader = ((tc && tc.priceGuidanceByGradingCompany) || []).map((g) => ({
      grader: shortGraderName(g.grader && g.grader.displayName, g.grader && g.grader.id),
      graderId: (g.grader && g.grader.id) || null,
      grades: (g.grades || [])
        .map((gr) => {
          const stats = extractGuidance(gr.priceGuidance);
          if (!stats) return null;
          return {
            grade: String((gr.grade && gr.grade.displayName) || '').trim(),
            gradeId: (gr.grade && gr.grade.id) || null,
            ...stats,
          };
        })
        .filter(Boolean),
    })).filter((g) => g.grades.length);

    return { epid, categoryId, conditionId, title, ownGrader, ownGrade, ownGuidance, recentSales, raw, byGrader };
  }

  function parsePopPayload(json) {
    const entry = json && Array.isArray(json.input) ? json.input[0] : null;
    if (!entry) return null;
    const specTitle = (entry.specificationProperty && entry.specificationProperty.description) || '';
    const psa = (entry.populationReports || []).find((r) => r && r.professionalGrader === 'PSA');
    if (!psa) return specTitle ? { specTitle, byGrade: null, total: null, updatedAt: null } : null;
    const d = psa.populationReportDetail || {};
    const byGrade = {
      10: d.grade10, 9: d.grade9, 8: d.grade8, 7: d.grade7, 6: d.grade6,
      5: d.grade5, 4: d.grade4, 3: d.grade3, 2: d.grade2, 1.5: d.grade1pt5, 1: d.grade1, Auth: d.auth,
    };
    const total = psa.certifiedTradingCardPopulationStatistics && psa.certifiedTradingCardPopulationStatistics.populationOfAllGrades;
    return { specTitle, byGrade, total: typeof total === 'number' ? total : null, updatedAt: psa.lastUpdatedAt || null };
  }

  async function fetchJsonSameOrigin(url, extraHeaders = {}) {
    const res = await fetchWithTimeout(
      url,
      { credentials: 'include', headers: { accept: 'application/json', ...extraHeaders } },
      ITEM_TIMEOUT_MS,
    );
    if (res.status === 401 || res.status === 403 || /signin\.ebay\./i.test(res.url || '')) {
      return { authRequired: true };
    }
    if (!res.ok) throw httpError(res.status, url);
    const ct = (res.headers && res.headers.get('content-type')) || '';
    if (!ct.includes('json')) {
      const txt = await res.text();
      if (/signin|Sign in to your account/i.test(txt)) return { authRequired: true };
      try { return { json: JSON.parse(txt) }; } catch { return { authRequired: true }; }
    }
    return { json: await res.json() };
  }

  async function loadMarketData(itemId, knownEpid, onUpdate) {
    const cached = marketCache.get(itemId);
    if (cached && cached.done) return cached;
    const state = { done: false, market: null, pop: null, gradeSales: new Map(), authRequired: false, error: null };
    marketCache.set(itemId, state);

    const fetchPop = async (epid, catId = '183454', condId = '2750') => {
      if (!epid) return;
      try {
        const popUrl = `https://www.ebay.com/wcs/get-multi-grader-pop-report?epid=${encodeURIComponent(epid)}&categoryId=${encodeURIComponent(catId)}&marketplaceId=EBAY-US&conditionId=${encodeURIComponent(condId)}`;
        const r = await fetchJsonSameOrigin(popUrl);
        if (r.json) {
          state.pop = parsePopPayload(r.json);
          if (onUpdate) onUpdate(state);
        }
      } catch (e) {
        log('pop report fetch failed', itemId, e);
      }
    };

    try {
      const mktUrl = `https://www.ebay.com/wcs/get-market-data/listing-id?listingid=${encodeURIComponent(itemId)}`;
      const popPromise = knownEpid ? fetchPop(knownEpid) : null;
      const mktRes = await fetchJsonSameOrigin(mktUrl);
      if (mktRes.authRequired) {
        state.authRequired = true;
      } else {
        state.market = parseMarketPayload(mktRes.json);
        if (state.market && state.market.ownGrader && state.market.ownGrade) {
          state.gradeSales.set(`${state.market.ownGrader}:${state.market.ownGrade}`, {
            done: true,
            loading: false,
            sales: state.market.recentSales || [],
            windowDays: (state.market.ownGuidance && state.market.ownGuidance.windowDays) || 90,
            authRequired: false,
            error: null,
          });
        }
      }
      if (onUpdate) onUpdate(state);
      const discoveredEpid = state.market && state.market.epid;
      if (!popPromise && discoveredEpid) {
        await fetchPop(discoveredEpid, state.market.categoryId, state.market.conditionId);
      } else if (popPromise) {
        await popPromise;
      }
    } catch (e) {
      warn('market insights fetch failed', itemId, e);
      state.error = (e && e.message) || 'Failed to load market insights';
      marketCache.delete(itemId); // allow retrying transient failures
    } finally {
      state.done = !state.error;
      if (onUpdate) onUpdate(state);
    }
    return state;
  }

  function extractApolloCsrfToken(html) {
    if (!html) return null;
    // 1. Direct JSON / escaped JSON
    const direct = html.match(/\\?"apolloCsrfToken\\?"\s*:\s*\\?"([^"\\]{16,})\\?"/);
    if (direct && direct[1]) return direct[1];

    // 2. React Router v7 turbo-stream (streamController.enqueue("..."))
    let stream = '';
    const enqueueRe = /streamController\.enqueue\(\s*("(?:\\.|[^"\\])*")\s*\)/g;
    let m;
    while ((m = enqueueRe.exec(html)) !== null) {
      try {
        stream += JSON.parse(m[1]);
      } catch {
        // Handle non-JSON escapes such as \' if present in JS string literals
        try { stream += JSON.parse(m[1].replace(/\\'/g, "'")); } catch {}
      }
    }
    if (stream) {
      const values = [];
      for (const rawLine of stream.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        const jsonPart = /^[PE]\d+:/.test(line) ? line.slice(line.indexOf(':') + 1) : line;
        try {
          const parsed = JSON.parse(jsonPart);
          if (Array.isArray(parsed)) {
            for (const item of parsed) values.push(item);
          }
        } catch {}
      }
      const keyIdx = values.indexOf('apolloCsrfToken');
      if (keyIdx >= 0) {
        const prop = `_${keyIdx}`;
        for (const item of values) {
          if (item && typeof item === 'object' && !Array.isArray(item) && typeof item[prop] === 'number') {
            const val = values[item[prop]];
            if (typeof val === 'string' && val.length >= 16) return val;
          }
        }
        const next = values[keyIdx + 1];
        if (typeof next === 'string' && /^[0-9a-f]{32,}$/i.test(next)) return next;
      }
    }

    // 3. Fallback: adjacent turbo-stream tuple ("apolloCsrfToken","<hex>") anywhere in SSR payload
    const adj = html.match(/\\?"apolloCsrfToken\\?"\s*,\s*\\?"([0-9a-f]{40,})\\?"/i);
    if (adj && adj[1]) return adj[1];
    return null;
  }

  async function getWcsApolloSrt(itemId, forceRefresh = false) {
    if (!forceRefresh && wcsApolloSrt) return { token: wcsApolloSrt };
    if (!forceRefresh && window.__apolloCompatClient && window.__apolloCompatClient.headers && window.__apolloCompatClient.headers.srt) {
      wcsApolloSrt = String(window.__apolloCompatClient.headers.srt);
      return { token: wcsApolloSrt };
    }
    if (wcsApolloSrtPromise) return wcsApolloSrtPromise;
    wcsApolloSrtPromise = (async () => {
      const url = `https://www.ebay.com/wcs/unified-module/listing-id?reload=0&pageid=4429486&eventfamily=ITM&listingid=${encodeURIComponent(itemId)}`;
      const res = await fetchWithTimeout(url, { credentials: 'include', headers: { accept: 'text/html' } }, ITEM_TIMEOUT_MS);
      if (res.status === 401 || res.status === 403 || /signin\.ebay\./i.test(res.url || '')) {
        return { authRequired: true };
      }
      if (!res.ok) throw httpError(res.status, url);
      const html = await res.text();
      if (/Sign in to your account/i.test(html) && !html.includes('apolloCsrfToken')) {
        return { authRequired: true };
      }
      const token = extractApolloCsrfToken(html);
      if (!token) {
        warn('apolloCsrfToken not found in unified-module HTML', {
          len: html.length,
          hasKey: html.includes('apolloCsrfToken'),
          hasStream: html.includes('streamController.enqueue'),
          hasForbbiden: html.includes('Forbbiden'),
        });
        throw new Error(html.includes('Forbbiden') ? 'eBay rejected insights token request' : 'Missing eBay insights token');
      }
      wcsApolloSrt = token;
      return { token: wcsApolloSrt };
    })().finally(() => {
      wcsApolloSrtPromise = null;
    });
    return wcsApolloSrtPromise;
  }

  async function postWcsApollo(itemId, query, variables) {
    const hadCached = !!wcsApolloSrt;
    const attempt = async (forceRefresh) => {
      const tok = await getWcsApolloSrt(itemId, forceRefresh);
      if (tok.authRequired) return { authRequired: true };
      const url = 'https://www.ebay.com/wcs/apollo';
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          credentials: 'include',
          headers: { accept: 'application/json', 'content-type': 'application/json', srt: tok.token },
          body: JSON.stringify({ query, variables }),
        },
        ITEM_TIMEOUT_MS,
      );
      if (res.status === 401 || res.status === 403 || /signin\.ebay\./i.test(res.url || '')) {
        return { authRequired: true, status: res.status };
      }
      if (!res.ok) throw httpError(res.status, url);
      const ct = (res.headers && res.headers.get('content-type')) || '';
      if (!ct.includes('json')) {
        const txt = await res.text();
        if (/signin|Sign in to your account/i.test(txt)) return { authRequired: true };
        try { return { json: JSON.parse(txt) }; } catch { throw new Error('Unexpected non-JSON response'); }
      }
      return { json: await res.json() };
    };
    let res = await attempt(false);
    if (res.authRequired && hadCached) {
      wcsApolloSrt = null;
      res = await attempt(true);
    }
    return res;
  }

  async function loadGradeRecentSales(itemId, state, target, onUpdate) {
    if (!state || !state.market || !target) return null;
    const key = `${target.grader}:${target.grade}`;
    if (!state.gradeSales) state.gradeSales = new Map();
    const existing = state.gradeSales.get(key);
    if (existing && ((existing.done && !existing.error) || existing.loading)) return existing;

    const entry = {
      done: false,
      loading: true,
      sales: [],
      windowDays: target.windowDays || 90,
      authRequired: false,
      error: null,
    };
    state.gradeSales.set(key, entry);
    if (onUpdate) onUpdate(state);

    try {
      const graderId = String(target.graderId || PSA_GRADER_ID);
      const gradeId = String(target.gradeId || PSA_GRADE_IDS[target.grade] || '');
      const listInput = {
        pagination: { maxPageSize: 5, pageIndex: 0 },
        sortBy: 'DATE_LAST_SOLD_DESC',
      };
      const variables = {
        includeInfo: false,
        includeItemGradePriceGuidance: false,
        includeItemGradeRecommendations: false,
        includeItemGradeMetricsTrends: false,
        includeItemGradeListings: false,
        includeOtherGradePriceGuidance: true,
        includeOtherGradeRecommendations: true,
        includeOtherGradeMetricsTrends: false,
        includeOtherGradeListings: true,
        includeUngradedCondition: false,
        includeMarketplaceListings: false,
        listingInput: { listingId: String(itemId) },
        upgInput: {
          timeWindow: { daysToLookBack: Number(target.windowDays || 90) },
          listingFormat: ['AUCTION', 'BIN'],
          timezone: 'America/Los_Angeles',
          dynamicDateRangeLookupEnabled: true,
          sources: ['EBAY'],
        },
        marketplaceListingInput: listInput,
        priceGuidanceListingsInput: listInput,
        suggestedPriceType: 'MEDIAN_PRICE',
        tradingCardPriceGuidanceGraderFilter: {
          graderGradeFilters: [{ graderId, gradeIds: [gradeId] }],
        },
      };
      const res = await postWcsApollo(itemId, OTHER_GRADE_SALES_QUERY, variables);
      if (res.authRequired) {
        entry.authRequired = true;
      } else {
        const json = res.json;
        if (json && !json.data && Array.isArray(json.errors) && json.errors.length) {
          throw new Error((json.errors[0] && json.errors[0].message) || 'eBay GraphQL error');
        }
        const item0 = json && json.data && json.data.listingV2ById && json.data.listingV2ById.listing
          && Array.isArray(json.data.listingV2ById.listing.items)
          && json.data.listingV2ById.listing.items[0];
        const byCo = (item0 && item0.itemCollectiblePriceGuidance
          && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem
          && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem.priceGuidanceByGradingCompany) || [];
        const co = byCo.find((g) => g && g.grader && String(g.grader.id) === graderId) || byCo[0];
        const grades = (co && co.grades) || [];
        const gr = grades.find((x) => x && x.grade && String(x.grade.id) === gradeId) || grades[0];
        const pg = gr && gr.priceGuidance;
        entry.sales = parseSoldListings(pg && pg.listings);
        const appliedDays = pg && pg.meta && Number(pg.meta.dateWindowAppliedInDays);
        if (appliedDays > 0) entry.windowDays = appliedDays;
      }
    } catch (e) {
      warn('grade sales fetch failed', itemId, key, e);
      entry.error = (e && e.message) || 'Failed to load sales';
    } finally {
      entry.loading = false;
      entry.done = !entry.error;
      if (onUpdate) onUpdate(state);
    }
    return entry;
  }

  function buildSaleDrawer(sale, fallbackGrader, fallbackGrade) {
    const aspectMap = new Map((sale.aspects || []).map((a) => [a.name.toLowerCase(), a.value]));
    const rawGrader = aspectMap.get('professional grader');
    const rawGrade = aspectMap.get('grade');
    const gradedVal = aspectMap.get('graded');
    const graderShort = rawGrader ? shortGraderName(rawGrader, null) : (fallbackGrader || null);
    const gradeVal = rawGrade || fallbackGrade || '';
    const condLine = graderShort && gradeVal
      ? `Graded - ${graderShort} ${gradeVal}`
      : graderShort
        ? `Graded - ${graderShort}`
        : /^no$/i.test(gradedVal || '')
          ? 'Ungraded'
          : '';

    const total = sale.price != null ? sale.price + (sale.shipping > 0 ? sale.shipping : 0) : null;
    const dt = fmtSoldDate(sale.soldDate);
    const fmtTxt = sale.format === 'AUCTION'
      ? (sale.bidCount ? `Auction · ${sale.bidCount} ${sale.bidCount === 1 ? 'bid' : 'bids'}` : 'Auction')
      : sale.bestOffer ? 'Best Offer' : 'Buy It Now';
    const qtyDate = [`Qty ${sale.quantity || 1}`, dt].filter(Boolean).join(' · ');

    const infoChildren = [
      el('div', { className: 'psa-cf-sale-title' }, sale.title || 'Sold listing'),
      condLine ? el('div', { className: 'psa-cf-sale-sub' }, condLine) : null,
      total != null ? el('div', { className: 'psa-cf-sale-price' }, fmtMoney(total, sale.currency)) : null,
      el('div', { className: 'psa-cf-sale-sub' }, fmtTxt),
      el('div', { className: 'psa-cf-sale-sub' }, qtyDate),
    ];
    if (sale.listingId) {
      infoChildren.push(el(
        'div',
        { className: 'psa-cf-sale-actions' },
        el('a', { className: 'psa-cf-mkt-link', href: `https://www.ebay.com/itm/${sale.listingId}`, target: '_blank', rel: 'noopener noreferrer' }, 'View listing on eBay', makeExternalLinkIcon()),
      ));
    }

    const heroChildren = [];
    if (sale.imageUrl) {
      heroChildren.push(el('img', { className: 'psa-cf-sale-img', src: sale.imageUrl, alt: sale.title || 'Sold card photo', loading: 'lazy' }));
    }
    heroChildren.push(el('div', null, ...infoChildren));
    return el('div', { className: 'psa-cf-sale-drawer' }, el('div', { className: 'psa-cf-sale-hero' }, ...heroChildren));
  }

  function ensureMarketPopover() {
    if (marketPop && marketPop.isConnected) return marketPop;
    marketPop = el('div', { id: 'psa-cf-mkt-pop', hidden: true, role: 'dialog', 'aria-label': 'Card market insights' });
    document.body.appendChild(marketPop);
    document.addEventListener('pointerdown', (e) => {
      if (!marketPop || marketPop.hidden) return;
      if (marketPop.contains(e.target) || (e.target && e.target.closest && e.target.closest('.psa-cf-mkt-btn'))) return;
      closeMarketPopover();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && marketPop && !marketPop.hidden) closeMarketPopover();
    });
    window.addEventListener('resize', () => {
      if (marketPop && !marketPop.hidden) positionMarketPopover();
    }, { passive: true });
    return marketPop;
  }

  function closeMarketPopover() {
    expandedSaleKey = null;
    selectedSalesGrade = null;
    if (marketAnchorBtn) marketAnchorBtn.setAttribute('aria-expanded', 'false');
    marketAnchorBtn = null;
    marketActiveId = null;
    if (marketPop) marketPop.hidden = true;
  }

  function positionMarketPopover() {
    if (!marketPop || marketPop.hidden || !marketAnchorBtn || !marketAnchorBtn.isConnected) return;
    const rect = marketAnchorBtn.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 12;
    const pw = marketPop.offsetWidth || 360;
    const ph = marketPop.offsetHeight || 240;
    let left = rect.left;
    if (left + pw > vw - pad) left = vw - pad - pw;
    if (left < pad) left = pad;
    let top = rect.bottom + 6;
    if (top + ph > vh - pad && rect.top - 6 - ph >= pad) {
      top = rect.top - 6 - ph;
    } else if (top + ph > vh - pad) {
      top = Math.max(pad, vh - pad - ph);
    }
    marketPop.style.left = `${Math.round(left)}px`;
    marketPop.style.top = `${Math.round(top)}px`;
  }

  function renderMarketPopover(ctx, state) {
    const pop = ensureMarketPopover();
    const mkt = state && state.market;
    const popData = state && state.pop;
    const displayTitle = (mkt && mkt.title) || (popData && popData.specTitle) || ctx.title || `Listing #${ctx.itemId}`;
    const graderLabel = (mkt && mkt.ownGrader) || ctx.grader || null;
    const gradeLabel = (mkt && mkt.ownGrade) || null;
    const closeBtn = el('button', { type: 'button', className: 'psa-cf-mkt-close', 'aria-label': 'Close market insights' }, '×');
    closeBtn.addEventListener('click', (e) => { e.stopPropagation(); closeMarketPopover(); });

    const body = [
      el('div', { className: 'psa-cf-mkt-head' }, el('div', { className: 'psa-cf-mkt-title' }, displayTitle), closeBtn),
    ];

    if (!state || (!state.done && !mkt && !state.authRequired && !state.error)) {
      body.push(el('div', { className: 'psa-cf-mkt-msg' }, 'Loading eBay market data…'));
    } else if (state.authRequired) {
      body.push(el('div', { className: 'psa-cf-mkt-msg' }, 'Sign in to eBay to view Price Guide values and recent comps.'));
    } else if (state.error) {
      body.push(el('div', { className: 'psa-cf-mkt-msg' }, `Couldn't load market data (${state.error}).`));
    } else {
      const metaParts = [];
      if (graderLabel) metaParts.push(el('span', { className: 'psa-cf-mkt-chip' }, gradeLabel ? `${graderLabel} ${gradeLabel}` : graderLabel));
      if (popData && popData.total != null) metaParts.push(el('span', null, `Total PSA Pop: ${popData.total.toLocaleString('en-US')}`));
      const firstGraderWin = mkt && mkt.byGrader && mkt.byGrader[0] && mkt.byGrader[0].grades[0] && mkt.byGrader[0].grades[0].windowDays;
      const windowDays = (mkt && mkt.ownGuidance && mkt.ownGuidance.windowDays) || firstGraderWin || 90;
      metaParts.push(el('span', null, `${windowDays}d eBay sales`));
      body.push(el('div', { className: 'psa-cf-mkt-meta' }, ...metaParts));

      const hasAnyPrices = !!(mkt && (mkt.ownGuidance || (mkt.byGrader && mkt.byGrader.length) || (mkt.recentSales && mkt.recentSales.length)));
      if (!hasAnyPrices) {
        body.push(el('div', { className: 'psa-cf-mkt-msg' }, 'No eBay Price Guide sales data found for this listing in the last 90 days.'));
      } else {
        // 1. PSA 10 / 9 / 8 grid (click any populated grade to load its recent sales on demand)
        const psaGroup = (mkt.byGrader || []).find((g) => g.grader === 'PSA');
        const psaMap = new Map((psaGroup ? psaGroup.grades : []).map((g) => [g.grade, g]));
        const activeSalesGrader = selectedSalesGrade ? selectedSalesGrade.grader : graderLabel;
        const activeSalesGrade = selectedSalesGrade ? selectedSalesGrade.grade : gradeLabel;
        const psaSpecs = ['10', '9', '8'].map((gr) => {
          const d = psaMap.get(gr);
          const popCount = popData && popData.byGrade && typeof popData.byGrade[gr] === 'number' ? popData.byGrade[gr] : null;
          let rangeTxt = null;
          if (d && d.min != null && d.max != null) {
            const minTxt = fmtMoney(d.min, d.currency);
            const maxTxt = fmtMoney(d.max, d.currency);
            if (minTxt !== maxTxt) rangeTxt = `${minTxt}–${maxTxt}`;
          }
          return {
            gr,
            d,
            rangeTxt,
            soldTxt: d ? `${d.count} sold` : null,
            popTxt: popCount != null ? `Pop ${popCount.toLocaleString('en-US')}` : null,
          };
        });
        const hasAnyRange = psaSpecs.some((s) => s.rangeTxt);
        const hasAnySold = psaSpecs.some((s) => s.soldTxt);
        const hasAnyPop = psaSpecs.some((s) => s.popTxt);
        const gridCells = psaSpecs.map(({ gr, d, rangeTxt, soldTxt, popTxt }) => {
          const isCur = graderLabel === 'PSA' && gradeLabel === gr;
          const isSelected = activeSalesGrader === 'PSA' && activeSalesGrade === gr;
          const canClick = Boolean(d || isCur);
          const subNodes = [];
          const pushSub = (txt) => subNodes.push(
            el('div', { className: 'psa-cf-mkt-sub-line', 'aria-hidden': txt ? undefined : 'true' }, txt || '\u00A0'),
          );
          if (hasAnyRange) pushSub(rangeTxt);
          if (hasAnySold) pushSub(soldTxt);
          if (hasAnyPop) pushSub(popTxt);
          const cellChildren = [
            el('div', { className: 'psa-cf-mkt-grade' }, `PSA ${gr}`),
            el('div', { className: 'psa-cf-mkt-val' }, d ? fmtMoney(d.amount, d.currency) : '—'),
            subNodes.length ? el('div', { className: 'psa-cf-mkt-sub' }, ...subNodes) : null,
          ];
          if (!canClick) {
            return el('div', { className: `psa-cf-mkt-cell${isSelected ? ' is-selected' : ''}` }, ...cellChildren);
          }
          const cellBtn = el(
            'button',
            {
              type: 'button',
              className: `psa-cf-mkt-cell${isSelected ? ' is-selected' : ''}`,
              'aria-pressed': String(isSelected),
              title: isSelected
                ? (isCur ? `Showing PSA ${gr} recent sales` : `Showing PSA ${gr} recent sales (click to return to ${graderLabel && gradeLabel ? `${graderLabel} ${gradeLabel}` : 'listing'} sales)`)
                : `Load PSA ${gr} recent sales`,
            },
            ...cellChildren,
          );
          cellBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const curEntry = state.gradeSales && state.gradeSales.get(`PSA:${gr}`);
            if (selectedSalesGrade && selectedSalesGrade.grader === 'PSA' && selectedSalesGrade.grade === gr && !isCur && !(curEntry && curEntry.error)) {
              selectedSalesGrade = null;
              expandedSaleKey = null;
              renderMarketPopover(ctx, state);
              return;
            }
            const target = {
              grader: 'PSA',
              grade: gr,
              graderId: (psaGroup && psaGroup.graderId) || PSA_GRADER_ID,
              gradeId: (d && d.gradeId) || PSA_GRADE_IDS[gr] || null,
              windowDays: (d && d.windowDays) || windowDays,
            };
            selectedSalesGrade = target;
            expandedSaleKey = null;
            renderMarketPopover(ctx, state);
            loadGradeRecentSales(ctx.itemId, state, target, (st) => {
              if (marketActiveId === ctx.itemId && marketPop && !marketPop.hidden) {
                renderMarketPopover(ctx, st);
              }
            });
          });
          return cellBtn;
        });
        body.push(el('div', { className: 'psa-cf-mkt-grid' }, ...gridCells));

        // 2. Other grades/graders strip (e.g. CGC 9/8.5, PSA 7, BGS 9)
        const others = [];
        for (const grp of mkt.byGrader || []) {
          for (const gr of grp.grades) {
            if (grp.grader === 'PSA' && (gr.grade === '10' || gr.grade === '9' || gr.grade === '8')) continue;
            const isCur = graderLabel === grp.grader && gradeLabel === gr.grade;
            others.push({ label: `${grp.grader} ${gr.grade}`, val: fmtMoney(gr.amount, gr.currency), count: gr.count, isCur });
          }
        }
        if (others.length) {
          others.sort((a, b) => Number(b.isCur) - Number(a.isCur));
          body.push(el(
            'div',
            { className: 'psa-cf-mkt-others' },
            ...others.slice(0, 6).map((o) => el(
              'span',
              { className: `psa-cf-mkt-other${o.isCur ? ' is-current' : ''}` },
              `${o.label}: ${o.val} (${o.count})`,
            )),
          ));
        }

        // 3. Recent sales list (up to 5)
        const renderSalesList = (sales, saleGrader, saleGrade, saleWinDays) => {
          const suffix = saleGrader && saleGrade ? ` · ${saleGrader} ${saleGrade}` : '';
          if (sales && sales.length) {
            body.push(el('div', { className: 'psa-cf-mkt-sec' }, `Recent sales${suffix}`));
            const compRows = sales.slice(0, 5).map((s, idx) => {
              const dt = fmtSoldDate(s.soldDate);
              const fmtTxt = s.format === 'AUCTION'
                ? (s.bidCount ? `Auction (${s.bidCount} ${s.bidCount === 1 ? 'bid' : 'bids'})` : 'Auction')
                : s.bestOffer ? 'Best Offer' : 'Buy It Now';
              const total = s.price != null ? s.price + (s.shipping > 0 ? s.shipping : 0) : null;
              const totalTxt = fmtMoney(total, s.currency);
              const saleKey = `${ctx.itemId}:${saleGrader || ''}:${saleGrade || ''}:${s.listingId || idx}`;
              const isOpen = expandedSaleKey === saleKey;
              const priceBtn = el(
                'button',
                {
                  type: 'button',
                  className: 'psa-cf-mkt-comp-btn',
                  title: isOpen ? 'Hide sale details' : 'Show sale details',
                  'aria-expanded': String(isOpen),
                },
                totalTxt,
              );
              priceBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                expandedSaleKey = expandedSaleKey === saleKey ? null : saleKey;
                renderMarketPopover(ctx, state);
              });
              return el(
                'div',
                { className: 'psa-cf-mkt-comp', title: s.title || undefined },
                el('div', { className: 'psa-cf-mkt-comp-row' }, el('span', { className: 'psa-cf-mkt-comp-meta' }, `${dt || 'Sold'} · ${fmtTxt}`), priceBtn),
                isOpen ? buildSaleDrawer(s, saleGrader, saleGrade) : null,
              );
            });
            body.push(el('div', { className: 'psa-cf-mkt-comps' }, ...compRows));
          } else if (saleGrader && saleGrade) {
            body.push(el('div', { className: 'psa-cf-mkt-msg' }, `No ${saleGrader} ${saleGrade} sales in the last ${saleWinDays} days.`));
          }
        };

        if (selectedSalesGrade) {
          const gradeKey = `${selectedSalesGrade.grader}:${selectedSalesGrade.grade}`;
          const gradeEntry = state.gradeSales && state.gradeSales.get(gradeKey);
          if (!gradeEntry || gradeEntry.loading || (!gradeEntry.done && !gradeEntry.error && !gradeEntry.authRequired)) {
            body.push(el('div', { className: 'psa-cf-mkt-sec' }, `Recent sales · ${selectedSalesGrade.grader} ${selectedSalesGrade.grade}`));
            body.push(el('div', { className: 'psa-cf-mkt-msg' }, `Loading ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales…`));
          } else if (gradeEntry.authRequired) {
            body.push(el('div', { className: 'psa-cf-mkt-msg' }, `Sign in to eBay to view ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales.`));
          } else if (gradeEntry.error) {
            body.push(el('div', { className: 'psa-cf-mkt-msg' }, `Couldn't load ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales (${gradeEntry.error}). Tap the grade above to retry.`));
          } else {
            renderSalesList(gradeEntry.sales, selectedSalesGrade.grader, selectedSalesGrade.grade, gradeEntry.windowDays || windowDays);
          }
        } else {
          renderSalesList(mkt.recentSales, graderLabel, gradeLabel, windowDays);
        }
      }
    }

    // Footer actions: Cert verification link(s) + Card Ladder (native cert lookup or ?q= fallback)
    const footItems = [];
    const certGraderId = (ctx.grader && GRADER_MAP[ctx.grader]) ? ctx.grader : 'PSA';
    const certGraderObj = GRADER_MAP[certGraderId] || GRADER_MAP.PSA;
    for (const c of ctx.certs || []) {
      const safeCert = String(c).replace(/[^A-Za-z0-9]/g, '');
      if (!safeCert) continue;
      footItems.push(el(
        'a',
        { className: 'psa-cf-mkt-link', href: certGraderObj.certUrl(safeCert), target: '_blank', rel: 'noopener noreferrer' },
        `${certGraderId}: ${safeCert}`,
        makeExternalLinkIcon(),
      ));
    }
    const clGrader = selectedSalesGrade ? selectedSalesGrade.grader : graderLabel;
    const clGrade = selectedSalesGrade ? selectedSalesGrade.grade : gradeLabel;
    const clQuery = cleanCardQuery((popData && popData.specTitle) || displayTitle, clGrader, clGrade);
    const clTarget = buildCardLadderTarget(ctx, mkt && mkt.ownGrader, clQuery);
    const clTitle = clTarget.mode === 'cert'
      ? `Open Card Ladder population report for ${clTarget.displayGrader} cert ${clTarget.cert}`
      : clTarget.query
        ? `Search Card Ladder for "${clTarget.query}" (also copies query)`
        : 'Open Card Ladder Sales History';
    const clLink = el(
      'a',
      {
        className: 'psa-cf-mkt-link',
        href: clTarget.url,
        target: '_blank',
        rel: 'noopener noreferrer',
        title: clTitle,
      },
      'Card Ladder',
      makeExternalLinkIcon(),
    );
    clLink.addEventListener('click', (e) => {
      e.stopPropagation();
      if (clTarget.mode === 'query' && clTarget.query && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(clTarget.query).catch(() => {});
        clLink.textContent = 'Copied query · Opening…';
        setTimeout(() => { clLink.replaceChildren('Card Ladder', makeExternalLinkIcon()); }, 1800);
      }
    });
    footItems.push(clLink);
    body.push(el('div', { className: 'psa-cf-mkt-foot' }, ...footItems));

    pop.replaceChildren(...body);
    positionMarketPopover();
  }

  function makeMarketButton(ctx) {
    const isOpen = marketActiveId === ctx.itemId && marketPop && !marketPop.hidden;
    const btn = el(
      'button',
      {
        type: 'button',
        className: 'psa-cf-mkt-btn',
        title: 'View PSA 10/9/8 values, last sold & pop',
        'aria-label': 'View PSA 10/9/8 values, last sold & pop',
        'aria-expanded': String(isOpen),
      },
      makeDollarIcon(),
    );
    if (isOpen) marketAnchorBtn = btn;
    btn.addEventListener('pointerdown', (e) => e.stopPropagation());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pop = ensureMarketPopover();
      if (marketActiveId === ctx.itemId && !pop.hidden) {
        closeMarketPopover();
        return;
      }
      expandedSaleKey = null;
      selectedSalesGrade = null;
      if (marketAnchorBtn && marketAnchorBtn !== btn) marketAnchorBtn.setAttribute('aria-expanded', 'false');
      marketAnchorBtn = btn;
      marketActiveId = ctx.itemId;
      btn.setAttribute('aria-expanded', 'true');
      pop.hidden = false;
      const existing = marketCache.get(ctx.itemId);
      renderMarketPopover(ctx, existing || null);
      if (!existing || !existing.done) {
        loadMarketData(ctx.itemId, ctx.epid || null, (st) => {
          if (marketActiveId === ctx.itemId && marketPop && !marketPop.hidden) {
            renderMarketPopover(ctx, st);
          }
        });
      }
    });
    return btn;
  }

  // ---------------------------------------------------------------------------
  // Pure-JS Front + Back Centering Analyzer (v12_clean / v11_final — zero deps)
  // ---------------------------------------------------------------------------
  const CenteringEngine = (() => {
    function clamp(v, lo, hi) {
      return v < lo ? lo : v > hi ? hi : v;
    }
    
    function median(arr) {
      if (!arr.length) return 0;
      const s = Float64Array.from(arr).sort();
      const mid = s.length >> 1;
      return s.length & 1 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
    }
    
    function quantile(arr, q) {
      if (!arr.length) return 0;
      const s = Float64Array.from(arr).sort();
      const pos = clamp(q, 0, 1) * (s.length - 1);
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
    }
    
    // Perceptual weighted RGB distance (fast, zero-alloc)
    function rgbDist(r1, g1, b1, r2, g2, b2) {
      const dr = r1 - r2;
      const dg = g1 - g2;
      const db = b1 - b2;
      return Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db) * 1.732;
    }
    
    function luma(r, g, b) {
      return 0.299 * r + 0.587 * g + 0.114 * b;
    }
    
    // Sample averaged RGB over a small perpendicular strip (reduces JPEG/holo noise)
    function sampleStripRGB(data, W, H, x, y, alongX, halfSpan = 2) {
      let r = 0, g = 0, b = 0, n = 0;
      if (alongX) {
        const xi = clamp(Math.round(x), 0, W - 1);
        const y0 = clamp(Math.round(y) - halfSpan, 0, H - 1);
        const y1 = clamp(Math.round(y) + halfSpan, 0, H - 1);
        for (let yy = y0; yy <= y1; yy++) {
          const i = (yy * W + xi) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
      } else {
        const yi = clamp(Math.round(y), 0, H - 1);
        const x0 = clamp(Math.round(x) - halfSpan, 0, W - 1);
        const x1 = clamp(Math.round(x) + halfSpan, 0, W - 1);
        for (let xx = x0; xx <= x1; xx++) {
          const i = (yi * W + xx) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        }
      }
      return n ? [r / n, g / n, b / n] : [0, 0, 0];
    }
    
    // Robust line fit pos = a + b * t (Theil-Sen slope + trimmed OLS refit)
    function robustLineFit(pts, inlierTol = 2.5) {
      if (!pts.length) return null;
      if (pts.length < 3) {
        const a = median(pts.map((p) => p.pos));
        return { a, b: 0, inlierFrac: 1, mad: 0, count: pts.length, inliers: pts };
      }
      const slopes = [];
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const dt = pts[j].t - pts[i].t;
          if (Math.abs(dt) < 1e-6) continue;
          slopes.push((pts[j].pos - pts[i].pos) / dt);
        }
      }
      let b = slopes.length ? median(slopes) : 0;
      // Clamp extreme physically impossible card tilt (> 6 degrees -> |b| > 0.105)
      b = clamp(b, -0.105, 0.105);
      let a = median(pts.map((p) => p.pos - b * p.t));
      const res0 = pts.map((p) => Math.abs(p.pos - (a + b * p.t)));
      const mad0 = median(res0);
      const tol = Math.min(4.0, Math.max(inlierTol, mad0 * 2.0));
      const inliers = pts.filter((p) => Math.abs(p.pos - (a + b * p.t)) <= tol);
      if (inliers.length >= 3) {
        let mt = 0, mp = 0;
        for (const p of inliers) { mt += p.t; mp += p.pos; }
        mt /= inliers.length; mp /= inliers.length;
        let num = 0, den = 0;
        for (const p of inliers) {
          const dt = p.t - mt;
          num += dt * (p.pos - mp);
          den += dt * dt;
        }
        if (den > 1e-6) {
          b = clamp(num / den, -0.105, 0.105);
          a = mp - b * mt;
        }
      }
      const res = inliers.map((p) => Math.abs(p.pos - (a + b * p.t)));
      return {
        a,
        b,
        inlierFrac: inliers.length / pts.length,
        mad: median(res),
        count: inliers.length,
        total: pts.length,
        pts,
        at(t) { return this.a + this.b * t; },
      };
    }
    
    // Fit intercept `a` for a line `pos = a + b * t` with a fixed rigid slope `b`
    function fitLineWithFixedSlope(pts, b, inlierTol = 2.0) {
      if (!pts || !pts.length) return null;
      const rawA = pts.map((p) => p.pos - b * p.t);
      let a = median(rawA);
      const res0 = rawA.map((v) => Math.abs(v - a));
      const mad0 = median(res0);
      const tol = Math.min(4.0, Math.max(inlierTol, mad0 * 2.0));
      const inliers = pts.filter((p) => Math.abs((p.pos - b * p.t) - a) <= tol);
      if (inliers.length >= 3) {
        let sum = 0;
        for (const p of inliers) sum += p.pos - b * p.t;
        a = sum / inliers.length;
      }
      const res = inliers.map((p) => Math.abs((p.pos - b * p.t) - a));
      return {
        a,
        b,
        inlierFrac: inliers.length / pts.length,
        mad: median(res),
        count: inliers.length,
        total: pts.length,
        pts,
        at(t) { return this.a + this.b * t; },
      };
    }
    
    // Estimate a single shared rigid-rectangle clockwise rotation angle theta (rad ≈ tan(theta))
    // from L/R/T/B line fits: L/R have slope -theta, T/B have slope +theta.
    function solveRigidCardAngle(fitsMap) {
      const samples = [];
      for (const side of ["L", "R", "T", "B"]) {
        const f = fitsMap[side];
        if (!f || f.count < 6) continue;
        const isLR = side === "L" || side === "R";
        const theta = isLR ? -f.b : f.b;
        const w = (isLR ? 1.35 : 1.0) * f.inlierFrac * (f.count / Math.max(f.total || 25, 1)) / (f.mad + 0.35);
        samples.push({ theta, w });
      }
      if (!samples.length) return 0;
      samples.sort((a, b) => a.theta - b.theta);
      const totalW = samples.reduce((s, x) => s + x.w, 0);
      let acc = 0;
      let med = samples[0].theta;
      for (const s of samples) {
        acc += s.w;
        if (acc >= totalW * 0.5) { med = s.theta; break; }
      }
      // Weighted average of sides agreeing within 0.006 rad (~0.35 deg) of weighted median
      let num = 0, den = 0;
      for (const s of samples) {
        if (Math.abs(s.theta - med) <= 0.006) {
          num += s.theta * s.w;
          den += s.w;
        }
      }
      return clamp(den > 0 ? num / den : med, -0.085, 0.085);
    }
    
    // Runaway-free initial skew estimator for one side:
    // Computes the median RGB profile of the first third and last third of slices along the side,
    // finds the outer edge peak near kCenter (+-22px) in each third, and returns the exact linear slope dk/dt.
    // Works cleanly up to +-3.5 deg tilt with ZERO feedback runaway!
    function estimateSideInitialSlope(profs, fracs, slab, isLR, kCenter, findMedEdgeFn) {
      const n = profs.length;
      const third = Math.max(4, Math.floor(n / 3));
      const subMed = (sliceProfs) => {
        const steps = sliceProfs[0].steps;
        const R = new Float64Array(steps), G = new Float64Array(steps), B = new Float64Array(steps);
        for (let k = 0; k < steps; k++) {
          R[k] = median(sliceProfs.map((p) => p.R[k]));
          G[k] = median(sliceProfs.map((p) => p.G[k]));
          B[k] = median(sliceProfs.map((p) => p.B[k]));
        }
        return { coords: sliceProfs[0].coords, R, G, B, dir: sliceProfs[0].dir, steps };
      };
      const pStart = subMed(profs.slice(0, third));
      const pEnd = subMed(profs.slice(n - third));
      const kStart = findMedEdgeFn(pStart, kCenter);
      const kEnd = findMedEdgeFn(pEnd, kCenter);
      if (kStart < 0 || kEnd < 0) return null;
      const getT = (i) => (isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i]);
      const tStart = 0.5 * (getT(0) + getT(third - 1));
      const tEnd = 0.5 * (getT(n - third) + getT(n - 1));
      const dt = tEnd - tStart;
      if (Math.abs(dt) < 40) return null;
      const posStart = pStart.coords[0] + pStart.dir * kStart;
      const posEnd = pEnd.coords[0] + pEnd.dir * kEnd;
      return { b: clamp((posEnd - posStart) / dt, -0.085, 0.085), count: 10, total: 10, inlierFrac: 1, mad: 0.8 };
    }
    
    // Find the outer bounding box of the PSA slab inside the image (handles tight/loose/white-bg scans)
    function detectSlabBox(img) {
      const { width: W, height: H, data } = img;
      // Estimate background RGB from image corners
      const bgR = [], bgG = [], bgB = [];
      const cw = Math.max(4, Math.round(W * 0.015));
      const ch = Math.max(4, Math.round(H * 0.01));
      for (const [x0, y0] of [[0, 0], [W - cw, 0], [0, H - ch], [W - cw, H - ch]]) {
        for (let y = y0; y < y0 + ch; y += 2) {
          for (let x = x0; x < x0 + cw; x += 2) {
            const i = (y * W + x) * 4;
            bgR.push(data[i]); bgG.push(data[i + 1]); bgB.push(data[i + 2]);
          }
        }
      }
      const br = median(bgR), bg = median(bgG), bb = median(bgB);
      const bgLuma = luma(br, bg, bb);
    
      // Walk inward from each edge along 9 rays across the middle 50% of the slab
      const findEdge = (side) => {
        const hits = [];
        for (let k = 0; k < 9; k++) {
          const frac = 0.28 + (0.44 * k) / 8;
          if (side === "L" || side === "R") {
            const y = Math.round(H * frac);
            const start = side === "L" ? 0 : W - 1;
            const step = side === "L" ? 1 : -1;
            const limit = Math.round(W * 0.15);
            for (let d = 0; d < limit; d++) {
              const x = start + step * d;
              const i = (y * W + x) * 4;
              if (rgbDist(data[i], data[i + 1], data[i + 2], br, bg, bb) > 22) {
                hits.push(x);
                break;
              }
            }
          } else {
            const x = Math.round(W * frac);
            const start = side === "T" ? 0 : H - 1;
            const step = side === "T" ? 1 : -1;
            const limit = Math.round(H * 0.12);
            for (let d = 0; d < limit; d++) {
              const y = start + step * d;
              const i = (y * W + x) * 4;
              if (rgbDist(data[i], data[i + 1], data[i + 2], br, bg, bb) > 22) {
                hits.push(y);
                break;
              }
            }
          }
        }
        if (hits.length < 4) {
          return side === "L" ? 0 : side === "R" ? W - 1 : side === "T" ? 0 : H - 1;
        }
        return median(hits);
      };
    
      const x0 = findEdge("L");
      const x1 = findEdge("R");
      const y0 = findEdge("T");
      const y1 = findEdge("B");
      const sw = x1 - x0;
      const sh = y1 - y0;
      // Sanity check: slab should span at least 75% of the hi-res PSA-aspect frame
      if (sw < W * 0.72 || sh < H * 0.75) {
        return { x0: 0, x1: W - 1, y0: 0, y1: H - 1, w: W, h: H, bgLuma };
      }
      return { x0, x1, y0, y1, w: sw, h: sh, bgLuma };
    }
    
    // Smooth a 1D Float64Array with a small [1,2,1]/4 kernel
    function smooth1D(arr, passes = 1) {
      let cur = Float64Array.from(arr);
      const n = cur.length;
      for (let p = 0; p < passes; p++) {
        const next = new Float64Array(n);
        next[0] = cur[0];
        next[n - 1] = cur[n - 1];
        for (let i = 1; i < n - 1; i++) {
          next[i] = 0.25 * cur[i - 1] + 0.5 * cur[i] + 0.25 * cur[i + 1];
        }
        cur = next;
      }
      return cur;
    }
    
    // Sub-pixel peak refinement around index idx of a 1D signal (parabolic fit)
    function refinePeak(sig, idx) {
      if (idx <= 0 || idx >= sig.length - 1) return idx;
      const y0 = sig[idx - 1], y1 = sig[idx], y2 = sig[idx + 1];
      const denom = 2 * (y0 - 2 * y1 + y2);
      if (Math.abs(denom) < 1e-9) return idx;
      const delta = clamp((y0 - y2) / denom, -0.5, 0.5);
      return idx + delta;
    }
    
    // Extract a 1D RGB profile along a slice normal to one of the 4 card sides
    // Returns arrays { coords, R, G, B } indexed 0..len-1 moving INWARD from outside the slab rail toward card interior.
    function extractInwardProfile(data, W, H, slab, side, fracAlong, halfSpan = 2) {
      // Normalized search intervals relative to slab box:
      // Outer card edge sits around ~0.09..0.14 from L/R, ~0.25..0.30 from T, ~0.05..0.11 from B
      // Inner border edge sits ~25..55px inward from outer card edge (~0.03..0.07 of slab W/H)
      let xStart, yStart, dx, dy, steps, alongX;
      if (side === "L") {
        xStart = Math.round(slab.x0 + slab.w * 0.06);
        yStart = Math.round(slab.y0 + slab.h * fracAlong);
        dx = 1; dy = 0;
        steps = Math.round(slab.w * 0.19); // 0.06 .. 0.25
        alongX = true;
      } else if (side === "R") {
        xStart = Math.round(slab.x1 - slab.w * 0.06);
        yStart = Math.round(slab.y0 + slab.h * fracAlong);
        dx = -1; dy = 0;
        steps = Math.round(slab.w * 0.19);
        alongX = true;
      } else if (side === "T") {
        xStart = Math.round(slab.x0 + slab.w * fracAlong);
        yStart = Math.round(slab.y0 + slab.h * 0.22);
        dx = 0; dy = 1;
        steps = Math.round(slab.h * 0.14); // 0.22 .. 0.36
        alongX = false;
      } else {
        xStart = Math.round(slab.x0 + slab.w * fracAlong);
        yStart = Math.round(slab.y1 - slab.h * 0.03);
        dx = 0; dy = -1;
        steps = Math.round(slab.h * 0.14); // 0.97 .. 0.83
        alongX = false;
      }
    
      const R = new Float64Array(steps);
      const G = new Float64Array(steps);
      const B = new Float64Array(steps);
      const coords = new Float64Array(steps);
      for (let k = 0; k < steps; k++) {
        const x = xStart + dx * k;
        const y = yStart + dy * k;
        const [r, g, b] = sampleStripRGB(data, W, H, x, y, alongX, halfSpan);
        R[k] = r; G[k] = g; B[k] = b;
        coords[k] = alongX ? x : y;
      }
      return { coords, R, G, B, dir: alongX ? dx : dy, steps };
    }
    
    // Compute the median RGB profile across the MIDDLE ~55% of slices (minimizes skew blur when tilted up to +-3 deg!)
    // while retaining all full-span slices in `profs` for outward diagonal skew tracking.
    function medianSideProfile(data, W, H, slab, side, fracs, halfSpan = 2) {
      const profs = fracs.map((f) => extractInwardProfile(data, W, H, slab, side, f, halfSpan));
      const steps = profs[0].steps;
      const i0 = Math.floor(profs.length * 0.22);
      const i1 = Math.ceil(profs.length * 0.78);
      const midProfs = profs.slice(i0, i1);
      const R = new Float64Array(steps);
      const G = new Float64Array(steps);
      const B = new Float64Array(steps);
      for (let k = 0; k < steps; k++) {
        R[k] = median(midProfs.map((p) => p.R[k]));
        G[k] = median(midProfs.map((p) => p.G[k]));
        B[k] = median(midProfs.map((p) => p.B[k]));
      }
      return { coords: profs[0].coords, R, G, B, dir: profs[0].dir, steps, profs };
    }
    
    function blueSat(r, g, b) {
      return (b - r) / Math.max(b, 25);
    }
    
    function goldSat(r, g, b) {
      return (r - b) / Math.max(r, 25);
    }
    
    // Estimate the solid border color on a Pokémon card back across all 4 sides
    function classifyBackAndBorderColor(sideMedians, slab) {
      // Scan inward from the slab rail on each median profile to find sustained chromatic pixels
      const bluePixels = [];
      const goldPixels = [];
      const allMid = [];
      for (const side of ["L", "R", "T", "B"]) {
        const m = sideMedians[side];
        const span = side === "L" || side === "R" ? slab.w : slab.h;
        const k0 = clamp(Math.round(span * 0.035), 2, m.steps - 10);
        const k1 = clamp(Math.round(span * 0.095), k0 + 4, m.steps - 4);
        for (let k = k0; k <= k1; k++) {
          const r = m.R[k], g = m.G[k], b = m.B[k];
          allMid.push([r, g, b]);
          if (blueSat(r, g, b) > 0.28 && b > 30 && luma(r, g, b) < 150) bluePixels.push([r, g, b]);
          if (goldSat(r, g, b) > 0.16 && r > 85) goldPixels.push([r, g, b]);
        }
      }
    
      let backType = "other_back";
      let borderRGB;
      if (bluePixels.length >= 20 && bluePixels.length >= goldPixels.length) {
        backType = "english_blue";
        bluePixels.sort((a, b) => luma(a[0], a[1], a[2]) - luma(b[0], b[1], b[2]));
        const darkHalf = bluePixels.slice(0, Math.max(10, Math.floor(bluePixels.length * 0.65)));
        borderRGB = [
          median(darkHalf.map((p) => p[0])),
          median(darkHalf.map((p) => p[1])),
          median(darkHalf.map((p) => p[2])),
        ];
      } else if (goldPixels.length >= 16) {
        backType = "japanese_modern";
        borderRGB = [
          median(goldPixels.map((p) => p[0])),
          median(goldPixels.map((p) => p[1])),
          median(goldPixels.map((p) => p[2])),
        ];
      } else {
        borderRGB = [
          median(allMid.map((p) => p[0])),
          median(allMid.map((p) => p[1])),
          median(allMid.map((p) => p[2])),
        ];
        if (luma(borderRGB[0], borderRGB[1], borderRGB[2]) < 75) backType = "japanese_vintage";
      }
      return { backType, borderRGB };
    }
    
    // Compute 1D directional color gradient along an inward profile
    function profileGrad(sR, sG, sB) {
      const n = sR.length;
      const g = new Float64Array(n);
      for (let k = 2; k < n - 2; k++) {
        const dr = sR[k + 1] - sR[k - 1];
        const dg = sG[k + 1] - sG[k - 1];
        const db = sB[k + 1] - sB[k - 1];
        g[k] = Math.sqrt(dr * dr + dg * dg + db * db) * 0.5;
      }
      return g;
    }
    
    // Stage 1: Locate approximate outer card edge kOutMed on the side's MEDIAN profile by walking INWARD
    // from the slab rail until hitting the FIRST sustained border band (cannot jump into interior artwork!).
    // Constrained to the physical PSA slab-well window so outer rim reflections never fool the detector.
    function findMedianBackOuterEdge(medProf, backType, spanPx, side, borderRGB) {
      const { R, G, B, steps } = medProf;
      const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
      const grad = profileGrad(sR, sG, sB);
    
      // Physical PSA slab-well bounds (profiles start at L/R=0.06, T=0.22, B=0.03)
      // Keep L/R kMin tight (0.006*spanPx) so tightly-cropped slabs (e.g. W=909 where edge sits at 0.068*slabW) aren't clipped!
      const kMin = clamp(Math.round(spanPx * (side === "B" ? 0.036 : side === "T" ? 0.022 : 0.006)), 3, steps - 25);
      const kMax = clamp(Math.round(spanPx * (side === "B" ? 0.112 : 0.105)), kMin + 8, steps - 15);
      const runLen = 10; // must stay in border color for at least 10 consecutive pixels
    
      if (backType === "english_blue") {
        // Pass 1: Collect all distinct sustained dark-blue runs inside [kMin..kMax]
        // Reject any early translucent blue plastic reflection followed by a slab gap before the real card border!
        const runs = [];
        for (let k = kMin; k <= kMax; k++) {
          let ok = true;
          let satSum = 0, rSum = 0, gSum = 0, bSum = 0;
          for (let j = 0; j < runLen && k + j < steps; j++) {
            const r = sR[k + j], g = sG[k + j], b = sB[k + j];
            const bs = blueSat(r, g, b);
            const lm = luma(r, g, b);
            // Allow up to lm=172 when clearly blue (bs>=0.28) so bright backlit retaining-bar stripes don't split the border!
            if (bs < 0.28 || b < 30 || lm > 172) { ok = false; break; }
            satSum += bs; rSum += r; gSum += g; bSum += b;
          }
          if (ok) {
            // On bottom (B), if a mildly glare-washed blue strip (bs>=0.14, lm<=168) extends 3..14px immediately outside k
            // right up to a blinding-white retaining bar (lm>=225, bs<0.06, e.g. Venusaur/Crawdaunt), walk back to its true entry!
            let kStart = k;
            let walked = 0;
            if (side === "B") {
              while (kStart > kMin && walked < 14) {
                const prev = kStart - 1;
                const pr = sR[prev], pg = sG[prev], pb = sB[prev];
                const pbs = blueSat(pr, pg, pb), plm = luma(pr, pg, pb);
                if (pbs >= 0.14 && pb >= 60 && plm <= 168) { kStart = prev; walked++; }
                else break;
              }
              if (walked >= 3) {
                let hasWhiteBar = false;
                for (let b = 1; b <= 5; b++) {
                  const bi = Math.max(1, kStart - b);
                  if (luma(sR[bi], sG[bi], sB[bi]) >= 225 && blueSat(sR[bi], sG[bi], sB[bi]) < 0.08) {
                    hasWhiteBar = true;
                    break;
                  }
                }
                if (!hasWhiteBar) kStart = k;
              } else {
                kStart = k;
              }
            }
            let pk = kStart, bestG = -1;
            for (let j = Math.max(kMin - 2, kStart - 4); j <= Math.min(steps - 3, kStart + 2); j++) {
              if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
            }
            const kRef = refinePeak(grad, pk);
            const avgR = rSum / runLen, avgG = gSum / runLen, avgB = bSum / runLen;
            const distBorder = borderRGB ? rgbDist(avgR, avgG, avgB, borderRGB[0], borderRGB[1], borderRGB[2]) : 0;
            if (!runs.length || kRef - runs[runs.length - 1].k >= 8) {
              runs.push({ k: kRef, avgSat: satSum / runLen, distBorder, glareEntry: kStart < k });
            }
            // Advance past this continuous run; break on dark slab gaps (b<34), bright plastic highlights,
            // OR bright slab retaining-lip spikes (>runMinLum + 38 with reduced blueSat, e.g. 117565585885 bottom lip!)
            let runMinLum = 255;
            while (k <= kMax) {
              const r = sR[k], g = sG[k], b = sB[k];
              const lm = luma(r, g, b), bs = blueSat(r, g, b);
              if (lm < runMinLum) runMinLum = lm;
              if (bs < 0.24 || b < 34 || lm > 172 || (lm > 135 && bs < 0.30) || (lm > Math.max(runMinLum + 38, 76) && bs < 0.58)) break;
              k++;
            }
          }
        }
        const tryGlarePass = (searchMax) => {
          // Pass 2: Glare-tolerant fallback (washed-out or bright-glare blue border, e.g. Medicham/Zekrom/Growlithe)
          // Require a clear jump in blueSat (or drop in luma) vs preceding slab pixels so neutral white/gray plastic never matches!
          for (let k = kMin; k <= searchMax; k++) {
            let ok = true;
            let satSum = 0;
            for (let j = 0; j < runLen && k + j < steps; j++) {
              const r = sR[k + j], g = sG[k + j], b = sB[k + j];
              const bs = blueSat(r, g, b);
              if (bs < 0.14 || b < 45 || luma(r, g, b) > 225) { ok = false; break; }
              satSum += bs;
            }
            if (!ok) continue;
            // Verify preceding slab pixels were noticeably less blue OR noticeably brighter
            const preIdx = Math.max(1, k - 6);
            const preBs = blueSat(sR[preIdx], sG[preIdx], sB[preIdx]);
            const preLum = luma(sR[preIdx], sG[preIdx], sB[preIdx]);
            const curLum = luma(sR[k + 4], sG[k + 4], sB[k + 4]);
            if (satSum / runLen - preBs < 0.08 && preLum - curLum < 25) continue;
            let pk = k, bestG = -1;
            for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
              if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
            }
            return { k: refinePeak(grad, pk), glare: true };
          }
          return null;
        };
    
        if (runs.length) {
          // Pick the first run that is NOT a plastic reflection before a slab gap/lip + deeper card-colored run
          let chosen = runs[0];
          for (let i = 0; i < runs.length - 1; i++) {
            const rA = runs[i], rB = runs[i + 1];
            let hasSlabGap = false;
            for (let k = Math.round(rA.k) + 3; k < Math.round(rB.k); k++) {
              const lm = luma(sR[k], sG[k], sB[k]);
              const bs = blueSat(sR[k], sG[k], sB[k]);
              if (
                (lm < 24 && sB[k] < 42) ||
                bs < 0.18 ||
                (lm > 120 && bs < 0.32) ||
                (lm > 72 && bs < 0.55 && rB.avgSat >= rA.avgSat + 0.08)
              ) {
                hasSlabGap = true;
                break;
              }
            }
            const muchBetterBorder = rA.distBorder > 45 && rB.distBorder < rA.distBorder - 20;
            if ((hasSlabGap && rB.avgSat >= rA.avgSat - 0.05) || muchBetterBorder) {
              chosen = rB;
            } else {
              break;
            }
          }
          // If Pass 1 only found a deep interior blue past the physical slab-well edge (e.g. glare-washed border
          // with bSat ~0.22 on Growlithe/Surfing Pikachu/Celebrations Pikachu, where Pass 1 jumps to k > 0.09*spanPx),
          // check Pass 2 in the outer well first!
          const deepThresh = spanPx * 0.085;
          if (chosen.k > deepThresh) {
            const glareHit = tryGlarePass(Math.min(Math.round(chosen.k) - 15, Math.round(spanPx * 0.070)));
            if (glareHit) return glareHit;
          }
          return { k: chosen.k, glare: Boolean(chosen.glareEntry) };
        }
        return tryGlarePass(kMax);
      }
    
      if (backType === "japanese_modern") {
        // Pass 1: First sustained run of warm gold (supports darker/olive holo gold like Ancient Mew bottom border)
        for (let k = kMin; k <= kMax; k++) {
          let hits = 0;
          for (let j = 0; j < 9 && k + j < steps; j++) {
            const r = sR[k + j], g = sG[k + j], b = sB[k + j];
            if (goldSat(r, g, b) >= 0.14 && r >= 55) hits++;
          }
          if (hits >= 7 && goldSat(sR[k], sG[k], sB[k]) >= 0.12 && sR[k] >= 55) {
            let pk = k, bestG = -1;
            for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
              if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
            }
            return { k: refinePeak(grad, pk), glare: false };
          }
        }
        // Pass 2: Bright scanner-sheen champagne gold fallback (e.g. Terastal Fest Leafeon L/R where overexposure
        // drops goldSat to ~0.05..0.11 while remaining visibly warmer & brighter than the cool dark slab gap)
        for (let k = kMin; k <= kMax; k++) {
          let hits = 0;
          for (let j = 0; j < 9 && k + j < steps; j++) {
            const r = sR[k + j], g = sG[k + j], b = sB[k + j];
            if (goldSat(r, g, b) >= 0.04 && r >= 175 && r - b >= 8) hits++;
          }
          if (hits >= 7 && goldSat(sR[k], sG[k], sB[k]) >= 0.03 && sR[k] >= 170) {
            const preIdx = Math.max(1, k - 5);
            const preGs = goldSat(sR[preIdx], sG[preIdx], sB[preIdx]);
            const preLum = luma(sR[preIdx], sG[preIdx], sB[preIdx]);
            const curLum = luma(sR[k + 4], sG[k + 4], sB[k + 4]);
            if (preGs > 0.02 && curLum - preLum < 35) continue;
            let pk = k, bestG = -1;
            for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
              if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
            }
            return { k: refinePeak(grad, pk), glare: true };
          }
        }
        return null;
      }
    
      // Fallback (vintage dark navy): darkest sustained plateau after slab bright lip
      for (let k = kMin; k <= kMax; k++) {
        let ok = true;
        for (let j = 0; j < runLen && k + j < steps; j++) {
          if (luma(sR[k + j], sG[k + j], sB[k + j]) > 65) { ok = false; break; }
        }
        if (ok) {
          let pk = k, bestG = -1;
          for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
            if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
          }
          return { k: refinePeak(grad, pk), glare: false };
        }
      }
      return null;
    }
    
    // Stage 1b: Locate approximate inner border edge kInMed on the side's MEDIAN profile starting from kOutMed
    function findMedianBackInnerEdge(medProf, backType, kOutMed, spanPx) {
      const { R, G, B, steps } = medProf;
      const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
      const grad = profileGrad(sR, sG, sB);
    
      const k0 = Math.round(kOutMed);
      if (backType === "japanese_modern") {
        // Symmetric R - B == 0 crossover inside [k0 + 12 .. k0 + 0.11*spanPx]
        const hi = Math.min(steps - 3, Math.round(k0 + spanPx * 0.11));
        for (let k = Math.max(3, k0 + 8); k <= hi; k++) {
          const prev = sR[k - 1] - sB[k - 1];
          const cur = sR[k] - sB[k];
          if (prev >= 0 && cur < 0) return (k - 1) + prev / (prev - cur);
        }
        return -1;
      }
    
      // Measure the flat border plateau color over [k0 + 6 .. k0 + 18] (guaranteed inside the outer border!)
      const p0 = clamp(k0 + 6, 2, steps - 5);
      const p1 = clamp(k0 + 18, p0 + 3, steps - 4);
      const locR = median(Array.from(sR.slice(p0, p1 + 1)));
      const locG = median(Array.from(sG.slice(p0, p1 + 1)));
      const locB = median(Array.from(sB.slice(p0, p1 + 1)));
      const locLum = luma(locR, locG, locB);
    
      // Inner light-blue frame always creates a positive luminance step (dark blue -> lighter blue frame)
      // Keep sMax at 0.075*spanPx (~71px on L/R) and cap stepThresh at 14 so the bright white Pokeball swirl deeper inside
      // never drowns out a thinner vintage pinstripe inner border (e.g. 2000 Gym Challenge)!
      const sMin = clamp(k0 + 15, p0 + 4, steps - 5);
      const sMax = clamp(Math.round(k0 + spanPx * 0.078), sMin + 4, steps - 4);
    
      // Positive inward luma derivative (lightening edge)
      const posDLum = new Float64Array(steps);
      for (let k = 2; k < steps - 2; k++) {
        const lPrev = luma(sR[k - 2], sG[k - 2], sB[k - 2]);
        const lNext = luma(sR[k + 2], sG[k + 2], sB[k + 2]);
        posDLum[k] = Math.max(0, lNext - lPrev);
      }
    
      // Find the FIRST strong positive luma/color step leaving the dark border plateau
      let maxStep = 0;
      for (let k = sMin; k <= sMax; k++) {
        if (posDLum[k] > maxStep) maxStep = posDLum[k];
      }
      const glareBorder = locLum > 90;
      const stepThresh = Math.min(14, Math.max(glareBorder ? 3.5 : 5.5, maxStep * 0.30));
    
      for (let k = sMin; k <= sMax; k++) {
        const k4 = Math.min(steps - 2, k + 4);
        const dRgb = rgbDist(sR[k + 2], sG[k + 2], sB[k + 2], locR, locG, locB);
        const dL2 = luma(sR[k + 2], sG[k + 2], sB[k + 2]) - locLum;
        // Handle thin dark pinstripe immediately before the inner frame (e.g. Seedot R): luma dips < locLum-4 at k-2 then rises > locLum+3 at k+4
        const pinstripeDip = !glareBorder && luma(sR[k - 2], sG[k - 2], sB[k - 2]) < locLum - 4 && luma(sR[k4], sG[k4], sB[k4]) > locLum + 3;
        if ((posDLum[k] >= stepThresh && (dL2 > (glareBorder ? 3.0 : 5) || pinstripeDip)) || (dRgb > (glareBorder ? 14 : 22) && dL2 > 3.5)) {
          let pk = k, bestG = -1;
          for (let j = Math.max(sMin, k - 2); j <= Math.min(sMax, k + 4); j++) {
            const sc = posDLum[j] + 0.5 * grad[j];
            if (sc > bestG) { bestG = sc; pk = j; }
          }
          return refinePeak(grad, pk);
        }
      }
    
      // Fallback for partial-glare sides (e.g. phone glare covering half the slices):
      // Vote across individual slices for the sharpest lightening step d in [15 .. 0.095*spanPx]
      if (medProf.profs) {
        const dMin = 15;
        const dMax = Math.min(steps - k0 - 4, Math.round(spanPx * 0.095));
        if (dMax > dMin + 4) {
          const votes = new Float64Array(dMax - dMin + 1);
          for (const p of medProf.profs) {
            const pr = smooth1D(p.R, 1), pg = smooth1D(p.G, 1), pb = smooth1D(p.B, 1);
            const pgr = profileGrad(pr, pg, pb);
            for (let d = dMin; d <= dMax; d++) {
              const k = k0 + d;
              const dL = luma(pr[k + 2], pg[k + 2], pb[k + 2]) - luma(pr[k - 2], pg[k - 2], pb[k - 2]);
              if (dL > 4 && pgr[k] > 3) {
                votes[d - dMin] += Math.min(25, dL + 0.4 * pgr[k]);
              }
            }
          }
          const sv = smooth1D(votes, 1);
          let bestDi = -1, bestV = 0;
          for (let i = 0; i < sv.length; i++) {
            if (sv[i] > bestV) { bestV = sv[i]; bestDi = i; }
          }
          if (bestDi >= 0 && bestV >= medProf.profs.length * 2.5) {
            return k0 + dMin + refinePeak(sv, bestDi);
          }
        }
      }
      return -1;
    }
    
    // Stage 2: Tight-window per-slice refinement locked around (kOutMed, kInMed)
    function findBackEdgesOnProfile(prof, backType, kOutMed, kInMed, spanPx, glare = false, win = 5, borderRGB = null) {
      const { coords, R, G, B, dir, steps } = prof;
      const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
      const grad = profileGrad(sR, sG, sB);
    
      // 1. Refine kOut asymmetrically: tight backward bound (-min(win,4)) on english_blue prevents jumping back onto plastic rim (Squirtle),
      // while japanese_modern (Ancient Mew gold) keeps full win so darker gold rims aren't clipped inward.
      const backWin = backType === "english_blue" ? Math.min(win, 4) : Math.max(win, 8);
      const inWin = Math.max(win, 8);
      const oMin = clamp(Math.round(kOutMed) - backWin, 2, steps - 12);
      const oMax = clamp(Math.round(kOutMed) + inWin, oMin + 2, steps - 8);
      let kOut = -1;
    
      if (backType === "english_blue") {
        // Scale first-pass minSat & maxLum with the card's actual dark-blue border so deep royal-blue backs (e.g. Squirtle)
        // don't stop 2px early on bright cool-gray plastic rim glow (lum ~125, bSat ~0.40), while falling back cleanly on washed-out sides!
        const borderSat = borderRGB ? blueSat(borderRGB[0], borderRGB[1], borderRGB[2]) : 0.6;
        const passes = glare
          ? [[0.14, 228]]
          : [[clamp(borderSat * 0.52, 0.26, 0.46), 174], [0.24, 174]];
        const minB = 26;
        for (const [minSat, maxLum] of passes) {
          for (let k = oMin; k <= oMax; k++) {
            let ok = true;
            for (let j = 0; j < 6 && k + j < steps; j++) {
              const r = sR[k + j], g = sG[k + j], b = sB[k + j];
              if (blueSat(r, g, b) < minSat || b < minB || luma(r, g, b) > maxLum) { ok = false; break; }
            }
            if (ok) {
              // Center on the edge right at card entry [k-2..k+1] (avoid reaching -3px out onto bright white plastic rail!)
              let pk = k, bestG = -1;
              for (let j = Math.max(2, k - 2); j <= Math.min(steps - 3, k + 1); j++) {
                if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
              }
              kOut = refinePeak(grad, pk);
              break;
            }
          }
          if (kOut >= 0) break;
        }
      } else if (backType === "japanese_modern") {
        const gMin = glare ? 0.035 : 0.12;
        const gEntry = glare ? 0.025 : 0.10;
        const rMin = glare ? 160 : 52;
        for (let k = oMin; k <= oMax; k++) {
          let hits = 0;
          for (let j = 0; j < 6 && k + j < steps; j++) {
            const r = sR[k + j], g = sG[k + j], b = sB[k + j];
            if (goldSat(r, g, b) >= gMin && r >= rMin) hits++;
          }
          if (hits >= 5 && goldSat(sR[k], sG[k], sB[k]) >= gEntry && sR[k] >= rMin) {
            let pk = k, bestG = -1;
            for (let j = Math.max(2, k - 3); j <= Math.min(steps - 3, k + 2); j++) {
              if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
            }
            kOut = refinePeak(grad, pk);
            break;
          }
        }
      } else {
        let pk = oMin, bestG = -1;
        for (let k = oMin; k <= oMax; k++) {
          if (grad[k] > bestG) { bestG = grad[k]; pk = k; }
        }
        kOut = bestG > 3 ? refinePeak(grad, pk) : -1;
      }
      if (kOut < 0) return null;
    
      // 2. Refine kIn within [kInMed - 10 .. kInMed + 10] (if kInMed >= 0; caller may pass -1 for outer-only pass!)
      if (kInMed < 0) {
        return { kOut, kIn: -1, outPos: coords[0] + dir * kOut, inPos: NaN, margin: -1 };
      }
      const iMin = clamp(Math.round(kInMed) - 10, Math.round(kOut) + 10, steps - 4);
      const iMax = clamp(Math.round(kInMed) + 10, iMin + 2, steps - 3);
      let kIn = -1;
    
      if (backType === "japanese_modern") {
        for (let k = Math.max(3, iMin); k <= iMax; k++) {
          const prev = sR[k - 1] - sB[k - 1];
          const cur = sR[k] - sB[k];
          if (prev >= 0 && cur < 0) {
            kIn = (k - 1) + prev / (prev - cur);
            break;
          }
        }
      } else {
        // Strongest positive luma jump (dark border -> light inner frame) in tight window around kInMed
        let pk = -1, bestSc = 0;
        for (let k = iMin; k <= iMax; k++) {
          const lPrev = luma(sR[k - 2], sG[k - 2], sB[k - 2]);
          const lNext = luma(sR[k + 2], sG[k + 2], sB[k + 2]);
          const dL = lNext - lPrev;
          if (dL <= 1.5) continue;
          const sc = dL + 0.4 * grad[k];
          if (sc > bestSc) { bestSc = sc; pk = k; }
        }
        if (pk >= 0 && bestSc >= 4) {
          kIn = refinePeak(grad, pk);
        }
      }
      if (kIn < 0) return null;
    
      const margin = kIn - kOut;
      if (margin < 10 || margin > spanPx * 0.11) return null;
      return {
        kOut,
        kIn,
        outPos: coords[0] + dir * kOut,
        inPos: coords[0] + dir * kIn,
        margin,
      };
    }
    
    // White-swirl-landmark inner-border detector for standard English Pokemon card backs (`english_blue`).
    // Every English back has high-contrast bright white swirl clouds touching the dark-blue margin at:
    //   - Top-right (R: y ~ 0.31..0.44, T: x ~ 0.56..0.82)
    //   - Bottom-left (L: y ~ 0.74..0.88, B: x ~ 0.18..0.44)
    // Aligning all full-span slices by the already-fitted outer edge `outFit` cancels tilt and lets these
    // +100..+180 luma white-swirl walls dominate over dark-blue-on-dark-blue middle regions (fixing Dark Alakazam,
    // Corphish, Seedot, etc.) while requiring sustained post-edge brightness (blocking thin slab-lip spikes!).
    function findEnglishBackInnerSwirl(profs, outFit, fracs, slab, isLR, spanPx, glare) {
      const dMin = 18;
      const dMax = Math.round(spanPx * (isLR ? 0.068 : 0.048)); // <=64px L/R, <=76px T/B
      const dLen = dMax - dMin + 1;
      if (dLen < 8) return null;
    
      const sliceData = [];
      for (let i = 0; i < profs.length; i++) {
        const prof = profs[i];
        const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
        const outPos = outFit.at(t);
        const kOut = (outPos - prof.coords[0]) * prof.dir;
        const k0 = Math.round(kOut);
        if (k0 < 2 || k0 + dMax + 11 >= prof.steps) continue;
        const sR = smooth1D(prof.R, 1), sG = smooth1D(prof.G, 1), sB = smooth1D(prof.B, 1);
        const grad = profileGrad(sR, sG, sB);
        const lum = new Float64Array(prof.steps);
        for (let k = 0; k < prof.steps; k++) lum[k] = luma(sR[k], sG[k], sB[k]);
    
        const b0 = k0 + 6, b1 = Math.min(prof.steps - 6, k0 + 15);
        const borderLum = median(Array.from(lum.slice(b0, b1 + 1)));
        sliceData.push({ t, outPos, kOut, sR, sG, sB, grad, lum, borderLum, dir: prof.dir, coord0: prof.coords[0] });
      }
      if (sliceData.length < 8) return null;
    
      const scores = new Float64Array(dLen);
      const preMaxDiff = glare ? 32 : 34;
      const dLMin = glare ? 7 : 11;
      const farMin = glare ? 6 : 9;
    
      for (let di = 0; di < dLen; di++) {
        const d = dMin + di;
        let sum = 0;
        for (const sd of sliceData) {
          const k = Math.round(sd.kOut + d);
          const preLum = 0.25 * (sd.lum[k - 5] + sd.lum[k - 4] + sd.lum[k - 3] + sd.lum[k - 2]);
          // Border continuity gate: must still be in the dark-blue border immediately before k (blocks jumping
          // deeper into the Pokeball swirl after already crossing the white-swirl inner margin!)
          if (preLum > sd.borderLum + preMaxDiff || sd.lum[k - 3] > sd.borderLum + preMaxDiff + 8) continue;
    
          const postLum = 0.2 * (sd.lum[k + 2] + sd.lum[k + 3] + sd.lum[k + 4] + sd.lum[k + 5] + sd.lum[k + 6]);
          const postFar = 0.2 * (sd.lum[k + 5] + sd.lum[k + 6] + sd.lum[k + 7] + sd.lum[k + 8] + sd.lum[k + 9]);
          const dL = postLum - preLum;
          if (dL < dLMin || postFar - sd.borderLum < farMin || sd.grad[k] < 3.5) continue;
    
          // Strongly weight bright white-swirl cliffs (dL >= 40) over faint dark-blue texture
          const w = Math.min(130, dL) * (dL >= 40 ? 1.8 : 0.65);
          sum += w;
        }
        scores[di] = sum;
      }
    
      const sScores = smooth1D(scores, 1);
      let bestDi = -1, bestSc = 0;
      for (let di = 0; di < dLen; di++) {
        if (sScores[di] > bestSc) { bestSc = sScores[di]; bestDi = di; }
      }
      if (bestDi < 0 || bestSc < sliceData.length * 14) return null;
    
      const dMed = dMin + refinePeak(sScores, bestDi);
    
      // Refine per-slice inner edge tightly around dMed (+-6px), only keeping slices with a clear positive step
      const inPts = [];
      const sliceDLMin = glare ? 3.0 : 5.5;
      for (const sd of sliceData) {
        const kLo = Math.max(Math.round(sd.kOut) + 12, Math.round(sd.kOut + dMed) - 6);
        const kHi = Math.min(sd.lum.length - 6, Math.round(sd.kOut + dMed) + 6);
        let pk = -1, bestG = 0;
        for (let k = kLo; k <= kHi; k++) {
          const preL = (sd.lum[k - 4] + sd.lum[k - 3] + sd.lum[k - 2]) / 3;
          const postL = (sd.lum[k + 2] + sd.lum[k + 3] + sd.lum[k + 4]) / 3;
          const dL = postL - preL;
          if (dL < sliceDLMin || sd.grad[k] < 3.5) continue;
          const sc = dL + 0.5 * sd.grad[k];
          if (sc > bestG) { bestG = sc; pk = k; }
        }
        if (pk >= 0) {
          const kIn = refinePeak(sd.grad, pk);
          inPts.push({ t: sd.t, pos: sd.coord0 + sd.dir * kIn });
        }
      }
      if (inPts.length < 6) return null;
      const inFit = robustLineFit(inPts, 2.0);
      if (!inFit || inFit.count < 6) return null;
      return { inFit, inPts, dMed };
    }
    
    function analyzeBack(img) {
      const { width: W, height: H, data } = img;
      const slab = detectSlabBox(img);
    
      // Sample 31 LR slices across [0.31..0.88] and 29 TB slices across [0.18..0.82] so we directly capture
      // BOTH bright white-swirl margin walls (top-right on R/T and bottom-left on L/B) while staying inside rounded corners!
      const nLR = 31, nTB = 29;
      const fracsLR = Array.from({ length: nLR }, (_, i) => 0.31 + (0.57 * i) / (nLR - 1));
      const fracsTB = Array.from({ length: nTB }, (_, i) => 0.18 + (0.64 * i) / (nTB - 1));
    
      const sideMedians = {
        L: medianSideProfile(data, W, H, slab, "L", fracsLR),
        R: medianSideProfile(data, W, H, slab, "R", fracsLR),
        T: medianSideProfile(data, W, H, slab, "T", fracsTB),
        B: medianSideProfile(data, W, H, slab, "B", fracsTB),
      };
    
      const { backType, borderRGB } = classifyBackAndBorderColor(sideMedians, slab);
    
      // Stage 1: Locate median outer edge on each side + runaway-free 3-band coarse skew estimate
      const medInfo = {};
      const initSlopes = {};
      for (const side of ["L", "R", "T", "B"]) {
        const isLR = side === "L" || side === "R";
        const spanPx = isLR ? slab.w : slab.h;
        const fracs = isLR ? fracsLR : fracsTB;
        const med = sideMedians[side];
        const outRes = findMedianBackOuterEdge(med, backType, spanPx, side, borderRGB);
        if (!outRes) { medInfo[side] = null; continue; }
        const kOutMed = outRes.k;
        const kInMed = backType === "english_blue" ? -1 : findMedianBackInnerEdge(med, backType, kOutMed, spanPx);
        if (backType !== "english_blue" && kInMed < 0) { medInfo[side] = null; continue; }
        medInfo[side] = { kOutMed, kInMed, marginMed: kInMed >= 0 ? kInMed - kOutMed : -1, glare: outRes.glare, spanPx, fracs, isLR };
    
        // Estimate coarse slope across first-third vs last-third sub-medians (within +-18px of kOutMed)
        initSlopes[side] = estimateSideInitialSlope(med.profs, fracs, slab, isLR, kOutMed, (subProf, kC) => {
          const r = findBackEdgesOnProfile(subProf, backType, kC, -1, spanPx, outRes.glare, 18, borderRGB);
          return r ? r.kOut : -1;
        });
      }
    
      const theta0 = solveRigidCardAngle(initSlopes);
    
      // Stage 2: Per-slice refinement — fit outer edges across all slices first, then use white-swirl-aligned
      // inner-border detection on english_blue (with fallback to median inner edge on extreme-glare sides)!
      const rawSides = {};
      for (const side of ["L", "R", "T", "B"]) {
        const info = medInfo[side];
        if (!info) { rawSides[side] = null; continue; }
        const { kOutMed, marginMed, glare, spanPx, fracs, isLR } = info;
        const med = sideMedians[side];
        const b0 = initSlopes[side] ? initSlopes[side].b : (isLR ? -theta0 : theta0);
        const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
    
        if (backType === "english_blue") {
          const outPts = [];
          for (let i = 0; i < med.profs.length; i++) {
            const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
            const kPred = kOutMed + med.dir * b0 * (t - midT);
            const hit = findBackEdgesOnProfile(med.profs[i], backType, kPred, -1, spanPx, glare, 5, borderRGB);
            if (hit) outPts.push({ t, pos: hit.outPos });
          }
          const outFit = robustLineFit(outPts, 2.0);
          if (!outFit || outFit.count < 8) { rawSides[side] = null; continue; }
    
          const swirl = findEnglishBackInnerSwirl(med.profs, outFit, fracs, slab, isLR, spanPx, glare);
          if (swirl) {
            rawSides[side] = { outFit, inFit: swirl.inFit, outPts, inPts: swirl.inPts };
            continue;
          }
          // Fallback to median inner-edge finder if white-swirl signal was washed out by heavy glare
          const kInFallback = findMedianBackInnerEdge(med, backType, kOutMed, spanPx);
          if (kInFallback < 0) { rawSides[side] = null; continue; }
          const fbMargin = kInFallback - kOutMed;
          const inPts = [];
          for (let i = 0; i < med.profs.length; i++) {
            const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
            const kPred = (outFit.at(t) - med.profs[i].coords[0]) * med.profs[i].dir;
            const hit = findBackEdgesOnProfile(med.profs[i], backType, kPred, kPred + fbMargin, spanPx, glare, 5, borderRGB);
            if (hit) inPts.push({ t, pos: hit.inPos });
          }
          const inFit = robustLineFit(inPts, 2.0);
          if (!inFit || inFit.count < 6) { rawSides[side] = null; continue; }
          rawSides[side] = { outFit, inFit, outPts, inPts };
          continue;
        }
    
        const outPts = [];
        const inPts = [];
        for (let i = 0; i < med.profs.length; i++) {
          const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
          const kPred = kOutMed + med.dir * b0 * (t - midT);
          const hit = findBackEdgesOnProfile(med.profs[i], backType, kPred, kPred + marginMed, spanPx, glare, 5, borderRGB);
          if (!hit) continue;
          outPts.push({ t, pos: hit.outPos });
          inPts.push({ t, pos: hit.inPos });
        }
        const outFit = robustLineFit(outPts, 2.0);
        const inFit = robustLineFit(inPts, 2.0);
        if (!outFit || !inFit || outFit.count < 7 || inFit.count < 7) {
          rawSides[side] = null;
          continue;
        }
        rawSides[side] = { outFit, inFit, outPts, inPts };
      }
    
      // Stage 3: Compute clean midpoint positions with internal tilt alignment, then emit axis-aligned (0° skew) lines
      const outFitMap = Object.fromEntries(["L", "R", "T", "B"].map((s) => [s, rawSides[s]?.outFit || null]));
      const thetaOut = solveRigidCardAngle(outFitMap);
    
      const sides = {};
      for (const side of ["L", "R", "T", "B"]) {
        const raw = rawSides[side];
        if (!raw) { sides[side] = null; continue; }
        const isLR = side === "L" || side === "R";
        const bRef = isLR ? -thetaOut : thetaOut;
        const outRef = fitLineWithFixedSlope(raw.outPts, bRef, 2.0);
        const inRef = fitLineWithFixedSlope(raw.inPts, bRef, 2.0);
        if (!outRef || !inRef || outRef.count < 7 || inRef.count < 6) {
          sides[side] = null;
          continue;
        }
        const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
        const outMid = outRef.at(midT);
        const inMid = inRef.at(midT);
        const outFit = { ...outRef, a: outMid, b: 0, at() { return this.a; } };
        const inFit = { ...inRef, a: inMid, b: 0, at() { return this.a; } };
        const rawMargin = Math.abs(inMid - outMid);
        sides[side] = {
          outFit,
          inFit,
          outMid,
          inMid,
          margin: rawMargin,
          slope: 0,
          inlierFrac: Math.min(outFit.inlierFrac, inFit.inlierFrac),
          mad: Math.max(outFit.mad, inFit.mad),
          hits: Math.min(outFit.count, inFit.count),
        };
      }
    
      if (!sides.L || !sides.R || !sides.T || !sides.B) {
        return { ok: false, reason: "missing_side", backType, borderRGB, slab, sides };
      }
    
      const cardW = sides.R.outMid - sides.L.outMid;
      const cardH = sides.B.outMid - sides.T.outMid;
      const aspect = cardW / cardH; // true Pokemon card = 63/88 = 0.7159
      const aspectErr = Math.abs(aspect - 63 / 88);
    
      const lrSum = sides.L.margin + sides.R.margin;
      const tbSum = sides.T.margin + sides.B.margin;
      const lrLeft = sides.L.margin / lrSum;
      const lrRight = sides.R.margin / lrSum;
      const tbTop = sides.T.margin / tbSum;
      const tbBottom = sides.B.margin / tbSum;
    
      const lrBorderFrac = lrSum / cardW; // ~0.095..0.115 on English backs
      const tbBorderFrac = tbSum / cardH;
    
      // Compute overall confidence (0..1)
      const minInlier = Math.min(sides.L.inlierFrac, sides.R.inlierFrac, sides.T.inlierFrac, sides.B.inlierFrac);
      const maxMad = Math.max(sides.L.mad, sides.R.mad, sides.T.mad, sides.B.mad);
      const ok = aspectErr < 0.04 && minInlier >= 0.32 && maxMad < 3.5;
    
      return {
        ok,
        reason: ok ? null : aspectErr >= 0.04 ? `bad_aspect(${aspect.toFixed(3)})` : `noisy(inlier=${minInlier.toFixed(2)},mad=${maxMad.toFixed(2)})`,
        backType,
        borderRGB: borderRGB.map((v) => Math.round(v)),
        slab,
        cardW: +cardW.toFixed(1),
        cardH: +cardH.toFixed(1),
        aspect: +aspect.toFixed(4),
        rotationDeg: 0,
        printTwistDeg: 0,
        lrBorderFrac: +lrBorderFrac.toFixed(4),
        tbBorderFrac: +tbBorderFrac.toFixed(4),
        margins: {
          L: +sides.L.margin.toFixed(2),
          R: +sides.R.margin.toFixed(2),
          T: +sides.T.margin.toFixed(2),
          B: +sides.B.margin.toFixed(2),
        },
        lr: [+(lrLeft * 100).toFixed(1), +(lrRight * 100).toFixed(1)],
        tb: [+(tbTop * 100).toFixed(1), +(tbBottom * 100).toFixed(1)],
        worst: +Math.max(lrLeft * 100, lrRight * 100, tbTop * 100, tbBottom * 100).toFixed(1),
        confidence: +clamp(minInlier * (1 - maxMad / 8) * (1 - aspectErr * 10), 0, 1).toFixed(3),
        sides,
      };
    }
    
    // =============================================================================
    // FRONT CENTERING ANALYZER
    // Handles yellow borders (vintage/XY/SM/SWSH), silver/gray borders (SV/Mega/JP/EX/V/IR/SIR),
    // holo/textured borders, and white-bg or dark-bg PSA scans.
    // =============================================================================
    
    function yellowSat(r, g, b) {
      const rg = 0.5 * (r + g);
      return (rg - b) / Math.max(rg, 30);
    }
    
    // Physical PSA slab well outer-edge priors (measured across 198 verified PSA slabs):
    // L: 0.1073*slabW, R: 0.1079*slabW, T: 0.2687*slabH, B: 0.0807*slabH
    // Profile starts at: L/R=0.06*slabW, T=0.22*slabH, B=0.03*slabH
    function frontWellPrior(side, spanPx) {
      if (side === "L" || side === "R") {
        return { kExp: spanPx * 0.048, kMin: Math.round(spanPx * 0.022), kMax: Math.round(spanPx * 0.088), sigma: spanPx * 0.022 };
      }
      if (side === "T") {
        // Keep kMax at 0.074*slabH (~117px) so interior title bars (~130px) never steal the outer top edge!
        return { kExp: spanPx * 0.049, kMin: Math.round(spanPx * 0.024), kMax: Math.round(spanPx * 0.074), sigma: spanPx * 0.020 };
      }
      // Keep kMax at 0.076*slabH (~121px) so open-bottom banners (e.g. Carddass at ~144px) never steal outer B!
      return { kExp: spanPx * 0.051, kMin: Math.round(spanPx * 0.026), kMax: Math.round(spanPx * 0.076), sigma: spanPx * 0.020 };
    }
    
    // Classify front border color & style (yellow vs silver/dark_metallic):
    // Primary path samples the standard PSA slab-well border band [kExp+6..kExp+20] (proven zero-regression on modern slabs).
    // Only when that band looks like dark neutral slab plastic (e.g. older 26M-cert deeper PSA slabs like Poliwrath #3)
    // does it scan inward past the deeper outer edge peak to inspect the true card border!
    function classifyFrontBorder(sideMedians, slab) {
      const cand = [];
      for (const side of ["L", "R", "T", "B"]) {
        const m = sideMedians[side];
        const span = side === "L" || side === "R" ? slab.w : slab.h;
        const pr = frontWellPrior(side, span);
        const k0 = clamp(Math.round(pr.kExp) + 6, 4, m.steps - 14);
        const k1 = clamp(Math.round(pr.kExp) + 20, k0 + 4, m.steps - 6);
        for (let k = k0; k <= k1; k++) {
          cand.push([m.R[k], m.G[k], m.B[k]]);
        }
      }
      let cR = median(cand.map((p) => p[0]));
      let cG = median(cand.map((p) => p[1]));
      let cB = median(cand.map((p) => p[2]));
      let ySat = yellowSat(cR, cG, cB);
      let cLum = luma(cR, cG, cB);
    
      // Surgical deeper-slab fallback: ONLY triggers when [kExp+6..kExp+20] sampled mid-gray neutral slab plastic (cLum 55..95)
      // AND all 4 sides have a flat, solid bright yellow border right inside a deeper outer edge (e.g. older 26M-cert Poliwrath #3).
      // Never triggers on genuine dark_silver / black-border cards!
      if (cLum >= 50 && cLum < 95 && Math.abs(cR - cB) < 14) {
        const deepCand = [];
        const deepPk = {};
        let deepYellowSides = 0;
        for (const side of ["L", "R", "T", "B"]) {
          const m = sideMedians[side];
          const span = side === "L" || side === "R" ? slab.w : slab.h;
          const pr = frontWellPrior(side, span);
          const sR = smooth1D(m.R, 1), sG = smooth1D(m.G, 1), sB = smooth1D(m.B, 1);
          const grad = profileGrad(sR, sG, sB);
          const kLo = clamp(Math.round(pr.kExp) + 6, 4, m.steps - 20);
          const kHi = clamp(pr.kMax + 10, kLo + 6, m.steps - 14);
          let pk = -1, bestSc = 0;
          for (let k = kLo; k <= kHi; k++) {
            const preL = luma(sR[Math.max(0, k - 2)], sG[Math.max(0, k - 2)], sB[Math.max(0, k - 2)]);
            const postL = luma(sR[Math.min(m.steps - 1, k + 6)], sG[Math.min(m.steps - 1, k + 6)], sB[Math.min(m.steps - 1, k + 6)]);
            if (postL - preL < 35) continue;
            let platG = 0;
            for (let j = 4; j <= 11; j++) platG += grad[Math.min(m.steps - 2, k + j)];
            platG /= 8;
            if (platG > 6) continue;
            const sc = Math.min(32, grad[k]) + (postL - preL) * 0.3 - 1.2 * platG;
            if (sc > bestSc) { bestSc = sc; pk = k; }
          }
          if (pk >= 0) {
            const k0 = clamp(pk + 5, 4, m.steps - 14);
            const k1 = clamp(pk + 16, k0 + 4, m.steps - 5);
            const rM = median(Array.from(m.R.slice(k0, k1 + 1)));
            const gM = median(Array.from(m.G.slice(k0, k1 + 1)));
            const bM = median(Array.from(m.B.slice(k0, k1 + 1)));
            if (yellowSat(rM, gM, bM) > 0.30 && rM > 125 && gM > 105) {
              deepYellowSides++;
              deepPk[side] = m.coords[0] + m.dir * pk;
              for (let k = k0; k <= k1; k++) deepCand.push([m.R[k], m.G[k], m.B[k]]);
            }
          }
        }
        // Pure geometry check: a real outer card has aspect 63/88 ≈ 0.716, whereas an interior card body
        // inside a black-bordered card has aspect (63-5.2)/(88-5.2) ≈ 0.698! Requiring aspect >= 0.707 blocks interior bodies.
        const deepAsp = deepYellowSides === 4 ? (deepPk.R - deepPk.L) / Math.max(1, deepPk.B - deepPk.T) : 0;
        if (deepYellowSides === 4 && deepCand.length >= 24 && deepAsp >= 0.707 && deepAsp <= 0.730) {
          cR = median(deepCand.map((p) => p[0]));
          cG = median(deepCand.map((p) => p[1]));
          cB = median(deepCand.map((p) => p[2]));
          ySat = yellowSat(cR, cG, cB);
          cLum = luma(cR, cG, cB);
        }
      }
    
      const borderType = ySat > 0.20 && cR > 105 && cG > 85 ? "yellow" : (cLum < 105 ? "dark_silver" : "silver");
      return { borderType, borderRGB: [cR, cG, cB] };
    }
    
    // Stage 1a (Front): Collect candidate outer card edge positions inside the tight PSA slab-well window.
    // Shared yellow-border outer edge localizer: prevents jumping outward onto a clear PSA acrylic bumper
    // (either a warm-tinted bumper highlight separated by a sharp dark seam valley, or bright neutral bumper glare).
    function refineYellowOuter(R, G, B, sR, sG, sB, grad, k, steps, minK = 2) {
      for (let v = k; v <= Math.min(steps - 4, k + 3); v++) {
        const vLum = luma(R[v], G[v], B[v]);
        const prePeak = Math.max(v >= 1 ? luma(R[v - 1], G[v - 1], B[v - 1]) : 0, v >= 2 ? luma(R[v - 2], G[v - 2], B[v - 2]) : 0);
        const postPeak = Math.max(luma(R[v + 1], G[v + 1], B[v + 1]), luma(R[v + 2], G[v + 2], B[v + 2]));
        const postYSat = Math.max(yellowSat(R[v + 1], G[v + 1], B[v + 1]), yellowSat(R[v + 2], G[v + 2], B[v + 2]));
        if (prePeak - vLum >= 28 && postPeak - vLum >= 28 && postYSat >= 0.22) return v;
      }
      let brightNeutral = 0;
      for (let j = Math.max(0, k - 3); j <= k - 1; j++) {
        if (luma(sR[j], sG[j], sB[j]) > 140 && yellowSat(sR[j], sG[j], sB[j]) < 0.13) brightNeutral++;
      }
      if (brightNeutral >= 2) {
        const yC = new Float64Array(steps);
        const dyC = new Float64Array(steps);
        for (let i = 0; i < steps; i++) yC[i] = Math.max(0, 0.5 * (sR[i] + sG[i]) - sB[i]);
        for (let i = 2; i < steps - 2; i++) dyC[i] = Math.max(0, 0.5 * (yC[i + 1] - yC[i - 1]));
        let pk = k, bestC = -1;
        for (let j = Math.max(minK, k - 1); j <= Math.min(steps - 3, k + 2); j++) {
          if (dyC[j] > bestC) { bestC = dyC[j]; pk = j; }
        }
        return bestC > 2 ? (refinePeak(dyC, pk) - 0.5) : k;
      }
      let pk = k, bestG = -1;
      for (let j = Math.max(minK, k - 3); j <= Math.min(steps - 3, k + 2); j++) {
        if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
      }
      return refinePeak(grad, pk);
    }
    
    // Handles the PSA slab's 3-layer molding signature (outer dark groove -> bright plastic lip -> inner dark seam -> card border)
    // so we never get trapped on the outer slab groove or jump onto the inner border!
    function findFrontOuterCandidates(medProf, side, borderRGB, borderType, spanPx) {
      const { R, G, B, steps } = medProf;
      const [cR, cG, cB] = borderRGB;
      const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
      const grad = profileGrad(sR, sG, sB);
      const lum = new Float64Array(steps);
      for (let k = 0; k < steps; k++) lum[k] = luma(sR[k], sG[k], sB[k]);
    
      const pr = frontWellPrior(side, spanPx);
      const kMin = clamp(pr.kMin, 3, steps - 24);
      const kMax = clamp(pr.kMax, kMin + 6, steps - 16);
    
      const cands = [];
    
      // Candidate A (Yellow borders): first sustained yellow entry inside [kMin .. kMax]
      if (borderType === "yellow") {
        for (let k = kMin; k <= kMax; k++) {
          let ok = true;
          for (let j = 0; j < 7 && k + j < steps; j++) {
            if (yellowSat(sR[k + j], sG[k + j], sB[k + j]) < 0.15 || sR[k + j] < 90) { ok = false; break; }
          }
          if (ok) {
            cands.push({ k: refineYellowOuter(R, G, B, sR, sG, sB, grad, k, steps, Math.max(2, kMin - 2)), score: 45 });
            break;
          }
        }
      }
    
      // Candidate B (Universal): Find local peaks of edge+seam score inside [kMin .. kMax]
      // Note: cap grad contribution so the huge outer black slab groove (grad=70) cannot drown out the true card seam (grad=18)!
      const rawSc = new Float64Array(steps);
      for (let k = kMin; k <= kMax; k++) {
        // 10px flat border check immediately inside k ([k+3..k+12])
        let platGrad = 0, platDist = 0, platLum = 0;
        for (let j = 3; j <= 12; j++) {
          const idx = Math.min(steps - 2, k + j);
          platGrad += grad[idx];
          platDist += rgbDist(sR[idx], sG[idx], sB[idx], cR, cG, cB);
          platLum += lum[idx];
        }
        platGrad /= 10; platDist /= 10; platLum /= 10;
    
        // Penalize ONLY if there is STILL a genuinely dark slab groove INSIDE [k+2..k+10] (lum < 95 AND >45 darker than plateau)
        // Avoids falsely penalizing bright holo/specular retaining-bar ripples (lum ~150..180) on bright silver borders!
        let innerMinLum = 255;
        for (let j = 2; j <= 10; j++) {
          const idx = Math.min(steps - 2, k + j);
          if (lum[idx] < innerMinLum) innerMinLum = lum[idx];
        }
        const stillOnSlabPenalty = (borderType !== "dark_silver" && innerMinLum < 95 && innerMinLum < platLum - 45) ? 18 : 0;
    
        // Local seam valley immediately outside k ([k-3..k])
        let preMinLum = 255, preMaxLum = 0;
        for (let j = -3; j <= 0; j++) {
          const l = lum[Math.max(0, k + j)];
          if (l < preMinLum) preMinLum = l;
          if (l > preMaxLum) preMaxLum = l;
        }
        const seamDip = borderType === "dark_silver"
          ? Math.min(28, Math.max(0, preMaxLum - platLum) * 0.5)
          : Math.min(28, Math.max(0, platLum - preMinLum) * 0.6);
    
        const cappedGrad = Math.min(24, grad[k]);
        if (cappedGrad + seamDip < 4) continue;
    
        // Gentle additive position penalty instead of harsh multiplicative Gaussian (so shifted scans like Noctowl survive!)
        const dz = (k - pr.kExp) / pr.sigma;
        const priorPen = Math.min(18, 4.0 * dz * dz);
        rawSc[k] = (cappedGrad + seamDip) - priorPen - 1.4 * platGrad - 0.10 * platDist - stillOnSlabPenalty;
      }
    
      // Extract up to 5 well-separated local maxima (min 4px apart)
      const peaks = [];
      for (let k = kMin + 1; k < kMax; k++) {
        if (rawSc[k] > 0 && rawSc[k] >= rawSc[k - 1] && rawSc[k] >= rawSc[k + 1]) {
          peaks.push({ k: refinePeak(grad, k), score: rawSc[k] });
        }
      }
      peaks.sort((a, b) => b.score - a.score);
      for (const p of peaks) {
        if (cands.every((c) => Math.abs(c.k - p.k) >= 4)) {
          cands.push(p);
          if (cands.length >= 5) break;
        }
      }
      return cands;
    }
    
    // Jointly pick the best (kL, kR, kT, kB) outer rectangle using PSA slab physical dimensions:
    // cardW/slabW ≈ 0.7851, cardH/slabH ≈ 0.6505, cardW/cardH ≈ 63/88 = 0.7159
    function selectJointOuterRect(candMap, sideMedians, slab) {
      const { L, R, T, B } = candMap;
      if (!L.length || !R.length || !T.length || !B.length) return null;
      let best = null;
      let bestScore = -1e9;
      for (const cL of L) {
        const xL = sideMedians.L.coords[0] + sideMedians.L.dir * cL.k;
        for (const cR of R) {
          const xR = sideMedians.R.coords[0] + sideMedians.R.dir * cR.k;
          const wFrac = (xR - xL) / slab.w;
          if (wFrac < 0.71 || wFrac > 0.83) continue;
          for (const cT of T) {
            const yT = sideMedians.T.coords[0] + sideMedians.T.dir * cT.k;
            for (const cB of B) {
              const yB = sideMedians.B.coords[0] + sideMedians.B.dir * cB.k;
              const hFrac = (yB - yT) / slab.h;
              if (hFrac < 0.58 || hFrac > 0.70) continue;
              const aspect = (xR - xL) / (yB - yT);
              const aspErrStd = Math.abs(aspect - 63 / 88);
              // Only allow vintage Topsun/Carddass 59/86 (0.686) aspect when card is genuinely narrower (wFrac < 0.755)
              const isNarrowVintage = wFrac < 0.755 && hFrac >= 0.620 && hFrac <= 0.660;
              const aspErr = isNarrowVintage ? Math.min(aspErrStd, Math.abs(aspect - 59 / 86) + 0.006) : aspErrStd;
              if (aspErr > 0.045) continue;
              const wPen = Math.abs(wFrac - 0.785) * (isNarrowVintage ? 180 : 320);
              const hPen = Math.abs(hFrac - 0.6505) * 550;
              const aPen = aspErr * 1400;
              const total = cL.score + cR.score + cT.score + cB.score - wPen - hPen - aPen;
              if (total > bestScore) {
                bestScore = total;
                best = { L: cL.k, R: cR.k, T: cT.k, B: cB.k };
              }
            }
          }
        }
      }
      return best;
    }
    
    // Stage 1b (Front): Per-slice tight refinement of outer card edge locked within [kOutMed - win .. kOutMed + win]
    function findFrontOuterEdgeOnProfile(prof, borderType, kOutMed, win = 6) {
      const { coords, R, G, B, dir, steps } = prof;
      const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
      const grad = profileGrad(sR, sG, sB);
      const k0 = Math.round(kOutMed);
      const oMin = clamp(k0 - win, 2, steps - 14);
      const oMax = clamp(k0 + win, oMin + 2, steps - 10);
    
      if (borderType === "yellow") {
        for (let k = oMin; k <= oMax; k++) {
          let ok = true;
          for (let j = 0; j < 6 && k + j < steps; j++) {
            if (yellowSat(sR[k + j], sG[k + j], sB[k + j]) < 0.14 || sR[k + j] < 85) { ok = false; break; }
          }
          if (ok) {
            const kOut = refineYellowOuter(R, G, B, sR, sG, sB, grad, k, steps, 2);
            return { kOut, outPos: coords[0] + dir * kOut };
          }
        }
        // Fall through to generic gradient-based outer edge finder when one side of a reverse-foil yellow card
        // is holo-shifted greenish/silver (e.g. Corphish B)!
      }
    
      let pk = -1, bestSc = 0;
      for (let k = oMin; k <= oMax; k++) {
        let postGrad = 0;
        for (let j = 3; j <= 10; j++) postGrad += grad[Math.min(steps - 2, k + j)];
        postGrad /= 8;
        const prox = 1 - (0.30 / Math.max(win, 5)) * Math.abs(k - kOutMed);
        // Cap postGrad penalty so speckled holo borders (e.g. Call of Legends SL10) don't zero out a crisp outer edge!
        const sc = Math.max(0.5, Math.min(30, grad[k]) - 0.45 * Math.min(postGrad, 35)) * prox;
        if (sc > bestSc) { bestSc = sc; pk = k; }
      }
      if (pk < 0 || grad[pk] < 3.0) return null;
      const kOut = refinePeak(grad, pk);
      return { kOut, outPos: coords[0] + dir * kOut };
    }
    
    // Stage 2 (Front): Outer-edge-aligned coherent inner-border detector.
    // Aligns all slices by their fitted outer edge (automatically canceling card tilt!),
    // then aggregates BOTH anchor-based departure AND local pre-vs-post step transitions as a function of distance d.
    // Local pre-vs-post step handles slab bevel shadows (e.g. Swampert XY) AND rainbow holo color gradients (e.g. JP 151)!
    function findFrontInnerMarginCoherent(profs, outFit, fracs, slab, isLR, borderType, spanPx) {
      const dMin = Math.max(12, Math.round(spanPx * (isLR ? 0.015 : 0.011)));
      // Cap dMax tightly enough (<=64px L/R, <=70px T/B) to cover even 75/25 miscuts while blocking deep interior art-box lines!
      const dMax = Math.round(spanPx * (isLR ? 0.068 : 0.044));
      const dLen = dMax - dMin + 1;
    
      const sliceData = [];
      for (let i = 0; i < profs.length; i++) {
        const prof = profs[i];
        const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
        const outPos = outFit.at(t);
        const kOut = (outPos - prof.coords[0]) * prof.dir;
        const k0 = Math.round(kOut);
        if (k0 < 2 || k0 + dMax + 6 >= prof.steps) continue;
    
        const sR = smooth1D(prof.R, 1), sG = smooth1D(prof.G, 1), sB = smooth1D(prof.B, 1);
        const grad = profileGrad(sR, sG, sB);
    
        // Local border reference RGB right inside the outer edge (d = 6..14)
        const b0 = k0 + 6, b1 = Math.min(prof.steps - 4, k0 + 14);
        const bR = median(Array.from(sR.slice(b0, b1 + 1)));
        const bG = median(Array.from(sG.slice(b0, b1 + 1)));
        const bB = median(Array.from(sB.slice(b0, b1 + 1)));
        const bNoise = median(Array.from({ length: b1 - b0 + 1 }, (_, j) => rgbDist(sR[b0 + j], sG[b0 + j], sB[b0 + j], bR, bG, bB)));
    
        sliceData.push({ t, outPos, kOut, sR, sG, sB, grad, bR, bG, bB, bNoise, dir: prof.dir, coord0: prof.coords[0] });
      }
      if (sliceData.length < 8) return null;
    
      // Score each candidate margin d in [dMin..dMax] by counting coherent transitions across all slices:
      // Supports solid flat borders, bevel-shaded borders (Swampert L), holo rainbow gradients (Gengar B), and hairline borders.
      const cohScore = new Float64Array(dLen);
      for (let di = 0; di < dLen; di++) {
        const d = dMin + di;
        let votes = 0;
        let gradSum = 0;
        for (const sd of sliceData) {
          const k = Math.round(sd.kOut + d);
          const thresh = clamp(sd.bNoise * 2.2 + 10, 14, 34);
    
          let preR = 0, preG = 0, preB = 0, postR = 0, postG = 0, postB = 0;
          let preAnchor = 0, postAnchor = 0;
          for (let j = 2; j <= 5; j++) {
            const r1 = sd.sR[k - j], g1 = sd.sG[k - j], b1 = sd.sB[k - j];
            const r2 = sd.sR[k + j], g2 = sd.sG[k + j], b2 = sd.sB[k + j];
            preR += r1; preG += g1; preB += b1;
            postR += r2; postG += g2; postB += b2;
            preAnchor += rgbDist(r1, g1, b1, sd.bR, sd.bG, sd.bB);
            postAnchor += rgbDist(r2, g2, b2, sd.bR, sd.bG, sd.bB);
          }
          preR *= 0.25; preG *= 0.25; preB *= 0.25;
          postR *= 0.25; postG *= 0.25; postB *= 0.25;
          preAnchor *= 0.25; postAnchor *= 0.25;
    
          let preSpread = 0;
          for (let j = 2; j <= 5; j++) {
            preSpread += rgbDist(sd.sR[k - j], sd.sG[k - j], sd.sB[k - j], preR, preG, preB);
          }
          preSpread *= 0.25;
    
          const anchorStep = postAnchor - preAnchor;
          const localStep = rgbDist(preR, preG, preB, postR, postG, postB);
    
          const isAnchorStep = preAnchor < thresh * 1.25 && postAnchor > thresh && anchorStep > 7;
          const isLocalStep = preSpread < clamp(sd.bNoise * 2.2 + 14, 16, 32) && localStep > Math.max(thresh * 1.15, 22) && sd.grad[k] >= 6;
          const isHairline = preAnchor < thresh * 1.1 && sd.grad[k] >= 12;
    
          if (isAnchorStep || isLocalStep || isHairline) {
            votes += (isAnchorStep || isLocalStep) ? 1 : 0.65;
            gradSum += Math.min(sd.grad[k], 45);
          }
        }
        const voteFrac = votes / sliceData.length;
        cohScore[di] = voteFrac * (gradSum / sliceData.length + 10 * voteFrac);
      }
    
      const sCoh = smooth1D(cohScore, 1);
      let maxCoh = 0;
      for (let di = 0; di < dLen; di++) if (sCoh[di] > maxCoh) maxCoh = sCoh[di];
      if (maxCoh < 1.2) return null;
    
      // Return top 3 well-separated coherent margin candidates (strict 0.42 cutoff prevents weak interior art lines from competing!)
      const candidates = [];
      for (let di = 1; di < dLen - 1; di++) {
        if (sCoh[di] >= maxCoh * 0.42 && sCoh[di] >= sCoh[di - 1] && sCoh[di] >= sCoh[di + 1]) {
          candidates.push({ dMed: dMin + refinePeak(sCoh, di), score: sCoh[di] });
        }
      }
      candidates.sort((a, b) => b.score - a.score);
      const topCands = [];
      for (const c of candidates) {
        if (topCands.every((x) => Math.abs(x.dMed - c.dMed) >= 5)) {
          topCands.push(c);
          if (topCands.length >= 3) break;
        }
      }
      if (!topCands.length) return null;
    
      const refineCandidate = (cand) => {
        const dMed = cand.dMed;
        const inPts = [];
        for (const sd of sliceData) {
          const kLo = Math.max(Math.round(sd.kOut) + 10, Math.round(sd.kOut + dMed) - 5);
          const kHi = Math.min(sd.sR.length - 5, Math.round(sd.kOut + dMed) + 5);
          let pk = -1, bestG = 0;
          const thresh = clamp(sd.bNoise * 2.0 + 9, 14, 32);
          for (let k = kLo; k <= kHi; k++) {
            const postAnchor = rgbDist(sd.sR[k + 2], sd.sG[k + 2], sd.sB[k + 2], sd.bR, sd.bG, sd.bB);
            const localJump = rgbDist(sd.sR[k - 3], sd.sG[k - 3], sd.sB[k - 3], sd.sR[k + 3], sd.sG[k + 3], sd.sB[k + 3]);
            if (postAnchor < thresh * 0.7 && localJump < thresh && sd.grad[k] < 12) continue;
            if (sd.grad[k] > bestG) { bestG = sd.grad[k]; pk = k; }
          }
          if (pk >= 0 && bestG >= 4) {
            const kIn = refinePeak(sd.grad, pk);
            inPts.push({ t: sd.t, pos: sd.coord0 + sd.dir * kIn });
          }
        }
        const inFit = inPts.length >= 6 ? robustLineFit(inPts, 2.0) : null;
        if (!inFit || inFit.count < 6) {
          const dir = sliceData[0].dir;
          return {
            inFit: {
              a: outFit.a + dir * dMed,
              b: outFit.b,
              inlierFrac: 0.5,
              mad: 1.5,
              count: sliceData.length,
              total: sliceData.length,
              at(t) { return this.a + this.b * t; },
            },
            dMed,
            peakScore: cand.score,
          };
        }
        return { inFit, dMed, peakScore: cand.score };
      };
    
      return { topCands, refineCandidate };
    }
    
    function analyzeFront(img) {
      const { width: W, height: H, data } = img;
      const slab = detectSlabBox(img);
    
      const N = 29;
      const fracsLR = Array.from({ length: N }, (_, i) => 0.36 + (0.47 * i) / (N - 1));
      const fracsTB = Array.from({ length: N }, (_, i) => 0.21 + (0.58 * i) / (N - 1));
    
      const sideMedians = {
        L: medianSideProfile(data, W, H, slab, "L", fracsLR),
        R: medianSideProfile(data, W, H, slab, "R", fracsLR),
        T: medianSideProfile(data, W, H, slab, "T", fracsTB),
        B: medianSideProfile(data, W, H, slab, "B", fracsTB),
      };
    
      const { borderType, borderRGB } = classifyFrontBorder(sideMedians, slab);
    
      // Stage 1: Multi-candidate outer edges + joint physical PSA slab rectangle selection!
      const candMap = {};
      for (const side of ["L", "R", "T", "B"]) {
        const spanPx = side === "L" || side === "R" ? slab.w : slab.h;
        candMap[side] = findFrontOuterCandidates(sideMedians[side], side, borderRGB, borderType, spanPx);
      }
      let jointOuter = selectJointOuterRect(candMap, sideMedians, slab);
    
      // 3-of-4-side aspect-ratio recovery: if exactly 1 outer side had no candidates,
      // predict its exact position via cardW/cardH = 63/88 and locate the strongest local edge within +-12px!
      if (!jointOuter) {
        const missing = ["L", "R", "T", "B"].filter((s) => !candMap[s].length);
        if (missing.length === 1) {
          const m = missing[0];
          const topOf = (s) => sideMedians[s].coords[0] + sideMedians[s].dir * candMap[s][0].k;
          let estPos = null;
          if (m === "L") estPos = topOf("R") - (topOf("B") - topOf("T")) * (63 / 88);
          else if (m === "R") estPos = topOf("L") + (topOf("B") - topOf("T")) * (63 / 88);
          else if (m === "T") estPos = topOf("B") - (topOf("R") - topOf("L")) * (88 / 63);
          else estPos = topOf("T") + (topOf("R") - topOf("L")) * (88 / 63);
    
          const med = sideMedians[m];
          const kEst = (estPos - med.coords[0]) * med.dir;
          if (kEst >= 4 && kEst < med.steps - 16) {
            const sR = smooth1D(med.R, 1), sG = smooth1D(med.G, 1), sB = smooth1D(med.B, 1);
            const grad = profileGrad(sR, sG, sB);
            const lo = clamp(Math.round(kEst) - 12, 3, med.steps - 16);
            const hi = clamp(Math.round(kEst) + 12, lo + 2, med.steps - 12);
            let pk = -1, bestG = 0;
            for (let k = lo; k <= hi; k++) {
              if (grad[k] > bestG) { bestG = grad[k]; pk = k; }
            }
            if (pk >= 0 && bestG >= 6) {
              candMap[m] = [{ k: refinePeak(grad, pk), score: Math.min(25, bestG) }];
              jointOuter = selectJointOuterRect(candMap, sideMedians, slab);
            }
          }
        }
      }
    
      const outFits = {};
      const outPtsMap = {};
      const innerBags = {};
    
      // Pass 0: Runaway-free 3-band coarse skew estimate across all 4 sides (handles up to +-3.5 deg card tilt!)
      const kOutMedMap = {};
      const initSlopes = {};
      for (const side of ["L", "R", "T", "B"]) {
        const isLR = side === "L" || side === "R";
        const fracs = isLR ? fracsLR : fracsTB;
        const med = sideMedians[side];
        const kOutMed = jointOuter ? jointOuter[side] : (candMap[side][0] ? candMap[side][0].k : -1);
        kOutMedMap[side] = kOutMed;
        if (kOutMed < 0) continue;
        initSlopes[side] = estimateSideInitialSlope(med.profs, fracs, slab, isLR, kOutMed, (subProf, kC) => {
          const h = findFrontOuterEdgeOnProfile(subProf, borderType, kC, 16);
          return h ? h.kOut : -1;
        });
      }
      const theta0 = solveRigidCardAngle(initSlopes);
    
      // Pass 1: Per-slice outer edge fit centered tightly (+-6px) along the tilted edge predicted by theta0!
      for (const side of ["L", "R", "T", "B"]) {
        const isLR = side === "L" || side === "R";
        const fracs = isLR ? fracsLR : fracsTB;
        const med = sideMedians[side];
        const kOutMed = kOutMedMap[side];
        if (kOutMed < 0) { outFits[side] = null; continue; }
        const b0 = isLR ? -theta0 : theta0;
        const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
        const outPts = [];
        for (let i = 0; i < med.profs.length; i++) {
          const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
          const kPred = kOutMed + med.dir * b0 * (t - midT);
          const h = findFrontOuterEdgeOnProfile(med.profs[i], borderType, kPred, 6);
          if (h) outPts.push({ t, pos: h.outPos });
        }
        const outFit = robustLineFit(outPts, 2.0);
        if (!outFit || outFit.count < 8) { outFits[side] = null; continue; }
        outFits[side] = outFit;
        outPtsMap[side] = outPts;
      }
    
      // Pass 2: Solve global rigid rotation angle thetaOut for clean internal slice alignment
      const thetaOut = solveRigidCardAngle(outFits);
      for (const side of ["L", "R", "T", "B"]) {
        if (!outFits[side]) continue;
        const isLR = side === "L" || side === "R";
        const fracs = isLR ? fracsLR : fracsTB;
        const med = sideMedians[side];
        const b = isLR ? -thetaOut : thetaOut;
        const locked0 = fitLineWithFixedSlope(outPtsMap[side], b, 2.0);
        if (!locked0) continue;
        const refPts = [];
        for (let i = 0; i < med.profs.length; i++) {
          const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
          const kPred = (locked0.at(t) - med.profs[i].coords[0]) * med.profs[i].dir;
          const h = findFrontOuterEdgeOnProfile(med.profs[i], borderType, kPred, 5);
          if (h) refPts.push({ t, pos: h.outPos });
        }
        const locked = refPts.length >= 8 ? fitLineWithFixedSlope(refPts, b, 2.0) : locked0;
        if (locked && locked.count >= 8) {
          outFits[side] = locked;
          outPtsMap[side] = refPts;
        }
      }
    
      // Unified PSA open-notch outer-edge calibration for any side (L, R, T, B):
      // Clear retaining bumpers cover the middle of each card edge and can distort outer edge detection,
      // while right past each end of the bumper (between the rounded corner curve and the bumper tip)
      // the straight card edge stands out cleanly against the pitch-black corner well.
      // Top/Bottom outer edge calibration via the open PSA slab corner notches (x ≈ 5% and 95% of cardW,
      // where the acrylic bumper ends cleanly and the true card top/bottom edge is exposed without distortion).
      if (outFits.L && outFits.R && outFits.T && outFits.B) {
        const midY0 = slab.y0 + slab.h * 0.595;
        const midX0 = slab.x0 + slab.w * 0.5;
        const xL = outFits.L.at(midY0);
        const cardW0 = outFits.R.at(midY0) - xL;
        const calibrateNotchTB = (side, dir) => {
          const fit = outFits[side];
          const leftFracs = [0.048, 0.051, 0.054];
          const rightFracs = [0.946, 0.949, 0.952];
          const sampleSide = (fracs) => {
            const shifts = [];
            for (const f of fracs) {
              const x = clamp(Math.round(xL + cardW0 * f), 2, W - 3);
              const yPred = fit.at(x);
              let bestY = null, bestSc = -1e9;
              for (let dy = -12; dy <= 12; dy++) {
                const y = Math.round(yPred) + dir * dy;
                if (y < 4 || y >= H - 4) continue;
                let oR = 0, oG = 0, oB = 0, iR = 0, iG = 0, iB = 0;
                for (let k = 1; k <= 3; k++) {
                  const io = ((y - dir * k) * W + x) * 4;
                  const ii = ((y + dir * k) * W + x) * 4;
                  oR += data[io]; oG += data[io + 1]; oB += data[io + 2];
                  iR += data[ii]; iG += data[ii + 1]; iB += data[ii + 2];
                }
                oR /= 3; oG /= 3; oB /= 3; iR /= 3; iG /= 3; iB /= 3;
                const oL = luma(oR, oG, oB), iL = luma(iR, iG, iB);
                const diff = Math.hypot(iR - oR, iG - oG, iB - oB);
                const sc = diff + (borderType !== "dark_silver" ? Math.max(0, iL - oL) * 0.5 : 0);
                if (sc > bestSc) { bestSc = sc; bestY = y; }
              }
              if (bestY !== null && bestSc > 45) shifts.push(bestY - yPred);
            }
            return shifts;
          };
          const lShifts = sampleSide(leftFracs);
          const rShifts = sampleSide(rightFracs);
          if (lShifts.length < 2 || rShifts.length < 2) return null;
          const lMed = median(lShifts), rMed = median(rShifts);
          if (Math.abs(lMed - rMed) > 3.0) return null;
          const all = [...lShifts, ...rShifts];
          const sh = median(all);
          const mad = median(all.map((v) => Math.abs(v - sh)));
          if (mad > 1.5 || Math.abs(sh) > 12) return null;
          return sh;
        };
    
        const shT = calibrateNotchTB("T", 1);
        const shB = calibrateNotchTB("B", -1);
        const curT = outFits.T.at(midX0), curB = outFits.B.at(midX0);
        const newT = curT + (shT ?? 0);
        const newB = curB + (shB ?? 0);
        const oldErr = Math.abs(cardW0 / (curB - curT) - 63 / 88);
        const newErr = Math.abs(cardW0 / (newB - newT) - 63 / 88);
        if ((shT !== null || shB !== null) && (newErr <= 0.018 || newErr <= oldErr + 0.005)) {
          if (shT !== null) outFits.T.a += shT;
          if (shB !== null) outFits.B.a += shB;
        }
      }
    
      // Adaptive perpendicular window averaging for inner margins:
      // Clean/flat borders keep sharp 5px strips (avoiding copyright-text smearing), while high-texture foil/holo
      // borders (e.g. Legendary Collection fireworks, glitter/foil borders with noise >= 18) average a dense
      // 33px vertical band on L/R or 23px horizontal band on T/B to average out holo sparkles.
      for (const side of ["L", "R", "T", "B"]) {
        if (!outFits[side]) continue;
        const isLR = side === "L" || side === "R";
        const spanPx = isLR ? slab.w : slab.h;
        const fracs = isLR ? fracsLR : fracsTB;
        const baseProfs = sideMedians[side].profs;
        const noises = [];
        for (let si = 0; si < baseProfs.length; si++) {
          const p = baseProfs[si];
          const t = isLR ? slab.y0 + slab.h * fracs[si] : slab.x0 + slab.w * fracs[si];
          const k0 = Math.round((outFits[side].at(t) - p.coords[0]) * p.dir);
          if (k0 < 2 || k0 + 18 >= p.steps) continue;
          const b0 = k0 + 6, b1 = Math.min(p.steps - 4, k0 + 14);
          const bR = median(Array.from(p.R.slice(b0, b1 + 1)));
          const bG = median(Array.from(p.G.slice(b0, b1 + 1)));
          const bB = median(Array.from(p.B.slice(b0, b1 + 1)));
          noises.push(median(Array.from({ length: b1 - b0 + 1 }, (_, j) => rgbDist(p.R[b0 + j], p.G[b0 + j], p.B[b0 + j], bR, bG, bB))));
        }
        const sideNoise = noises.length ? median(noises) : 0;
        const useProfs = sideNoise >= 18
          ? fracs.map((f) => extractInwardProfile(data, W, H, slab, side, f, isLR ? 16 : 11))
          : baseProfs;
        innerBags[side] = findFrontInnerMarginCoherent(useProfs, outFits[side], fracs, slab, isLR, borderType, spanPx);
      }
    
      // Pairwise inner-border selection for (L, R) and (T, B) using physical Pokemon front border-sum prior:
      // L+R total front border is ~7.5% of cardW (range 5.5%..10.5%); T+B is ~6.4% of cardH (range 4.8%..9.5%)
      const sides = {};
      const midY = slab.y0 + slab.h * 0.595;
      const midX = slab.x0 + slab.w * 0.5;
      const estCardW = outFits.L && outFits.R ? outFits.R.at(midY) - outFits.L.at(midY) : slab.w * 0.785;
      const estCardH = outFits.T && outFits.B ? outFits.B.at(midX) - outFits.T.at(midX) : slab.h * 0.651;
    
      const pickPair = (sA, sB, cardDim, expSumFrac, minSumFrac, maxSumFrac) => {
        const bagA = innerBags[sA], bagB = innerBags[sB];
        if (!bagA || !bagB) {
          if (bagA) innerBags[sA].chosen = bagA.refineCandidate(bagA.topCands[0]);
          if (bagB) innerBags[sB].chosen = bagB.refineCandidate(bagB.topCands[0]);
          return;
        }
        const maxA = bagA.topCands[0].score;
        const maxB = bagB.topCands[0].score;
        let bestPair = [bagA.topCands[0], bagB.topCands[0]];
        let bestSc = -1e9;
        for (const cA of bagA.topCands) {
          for (const cB of bagB.topCands) {
            const sumD = cA.dMed + cB.dMed;
            const sumFrac = sumD / cardDim;
            const normSc = cA.score / maxA + cB.score / maxB;
            let sumBonus = 0;
            if (sumFrac >= minSumFrac && sumFrac <= maxSumFrac) {
              sumBonus = 0.7 - Math.abs(sumFrac - expSumFrac) * 8;
            } else {
              sumBonus = -1.2 - Math.abs(sumFrac - expSumFrac) * 12;
            }
            // Penalize extreme >70/30 asymmetry (kills 12-15px holo sparkles paired with a 40px border like Pikachu Classic / Machoke LC)
            const worstRatio = Math.max(cA.dMed, cB.dMed) / Math.max(1, sumD);
            const asymPen = worstRatio > 0.70 ? (worstRatio - 0.70) * 8.0 : 0;
            // Keep strong preference for first/outermost border edge over deeper interior card boxes (e.g. Poliwrath B.in)
            const outerPref = -0.008 * sumD;
            const total = normSc + sumBonus + outerPref - asymPen;
            if (total > bestSc) { bestSc = total; bestPair = [cA, cB]; }
          }
        }
        bagA.chosen = bagA.refineCandidate(bestPair[0]);
        bagB.chosen = bagB.refineCandidate(bestPair[1]);
      };
    
      pickPair("L", "R", estCardW, borderType === "yellow" ? 0.082 : 0.072, 0.052, 0.120);
    
      // If T exists and B has no inner border (open-bottom cards like 1997 Carddass where bottom is a banner),
      // pick the T inner-border candidate that best matches the L/R border width instead of grabbing an upper logo!
      if (innerBags.T && !innerBags.B && innerBags.L?.chosen && innerBags.R?.chosen) {
        const refLR = 0.5 * (innerBags.L.chosen.dMed + innerBags.R.chosen.dMed);
        const maxT = innerBags.T.topCands[0].score;
        let bestC = innerBags.T.topCands[0], bestSc = -1e9;
        for (const c of innerBags.T.topCands) {
          const sc = c.score / maxT - Math.abs(c.dMed - refLR) * 0.045;
          if (sc > bestSc) { bestSc = sc; bestC = c; }
        }
        innerBags.T.chosen = innerBags.T.refineCandidate(bestC);
      } else {
        pickPair("T", "B", estCardH, borderType === "yellow" ? 0.070 : 0.062, 0.044, 0.105);
      }
    
      // Left/Right outer edge outward-bound calibration via the short open corner notches just past the ends
      // of the vertical PSA bumpers (y ≈ 3.5..8.5% and 91.5..96.5% of cardH). Applied after inner-margin pairing
      // so inner-border selection stays stable; only shifts outward when a bumper pushed the edge inward.
      if (outFits.L && outFits.R && outFits.T && outFits.B && borderType !== "dark_silver") {
        const yT0 = outFits.T.at(midX);
        const cardH0 = outFits.B.at(midX) - yT0;
        const calibrateNotchLR = (side, dir) => {
          const fit = outFits[side];
          const r = 18;
          const scanRange = (fromTop, fStart) => {
            const y0 = Math.round(yT0 + cardH0 * (fromTop ? fStart : (1 - fStart)));
            const y1 = Math.round(yT0 + cardH0 * (fromTop ? 0.085 : 0.915));
            const step = fromTop ? 1 : -1;
            const rows = [];
            let hitBumper = false;
            for (let y = y0; fromTop ? y <= y1 : y >= y1; y += step) {
              if (y < 2 || y >= H - 2) continue;
              const xPred = fit.at(y);
              const base = Math.round(xPred);
              const lum = new Float64Array(2 * r + 1);
              for (let d = -r; d <= r; d++) {
                const x = base + dir * d;
                if (x < 0 || x >= W) { lum[d + r] = 128; continue; }
                const ii = (y * W + x) * 4;
                lum[d + r] = luma(data[ii], data[ii + 1], data[ii + 2]);
              }
              let bestD = null, bestG = 0;
              for (let d = -14; d <= 9; d++) {
                const idx = d + r;
                const preL = 0.5 * (lum[idx - 2] + lum[idx - 3]);
                const postL = 0.5 * (lum[idx + 2] + lum[idx + 3]);
                const g = postL - preL;
                if (preL < 45 && postL > 85 && g > bestG) { bestG = g; bestD = d; }
              }
              let maxOutNear = 0;
              if (bestD !== null) {
                for (let k = 2; k <= 6; k++) {
                  const p = base + dir * (bestD - k);
                  if (p < 0 || p >= W) continue;
                  const ii = (y * W + p) * 4;
                  const l = luma(data[ii], data[ii + 1], data[ii + 2]);
                  if (l > maxOutNear) maxOutNear = l;
                }
              }
              if (bestD === null || maxOutNear >= 50) {
                if (rows.length >= 3) { hitBumper = true; break; }
                continue;
              }
              const idx = bestD + r;
              const preL = 0.5 * (lum[idx - 2] + lum[idx - 3]);
              const postL = 0.5 * (lum[idx + 2] + lum[idx + 3]);
              const midL = 0.5 * (preL + postL);
              let sub = bestD;
              for (let d = bestD - 2; d <= bestD + 1; d++) {
                const a = lum[d + r], b = lum[d + 1 + r];
                if (a <= midL && b >= midL && b > a) { sub = d + (midL - a) / (b - a); break; }
              }
              const shRow = (base + dir * sub) - xPred;
              rows.push({ sh: shRow, inward: dir * shRow });
            }
            const clean = hitBumper && rows.length >= 5 ? rows.slice(0, rows.length - 2) : rows;
            if (clean.length < 3) return null;
            const tail = clean.slice(Math.max(0, clean.length - 5));
            const medIn = median(tail.map((x) => x.inward));
            const flat = tail.filter((x) => Math.abs(x.inward - medIn) <= 0.75);
            if (flat.length < 3) return null;
            const last3 = tail.slice(-3);
            const slope3 = Math.abs(last3[2].inward - last3[0].inward);
            if (slope3 > 0.85) return null;
            return { sh: median(flat.map((x) => x.sh)), n: clean.length, flatN: flat.length, slope3 };
          };
          // Prefer the straight zone past the corner curve (0.035); only reach closer to the corner (0.024)
          // when a low- or high-riding card pushes the acrylic bumper right up to 0.035 (e.g. Hitmonlee LC).
          const scanEnd = (fromTop) => scanRange(fromTop, 0.035) || scanRange(fromTop, 0.024);
          const top = scanEnd(true);
          const bot = scanEnd(false);
          let sh = null;
          if (top && bot) {
            if (Math.abs(top.sh - bot.sh) > 5.5) return null;
            sh = 0.5 * (top.sh + bot.sh);
          } else if (top || bot) {
            // Single-notch fallback when one end is completely occluded by the bumper (requires high flatness)
            const one = top || bot;
            if (one.n < 5 || one.flatN < 4 || one.slope3 > 0.65) return null;
            sh = one.sh;
          } else {
            return null;
          }
          return dir * sh < 0 && Math.abs(sh) <= 11.5 ? sh : null;
        };
    
        const shL = calibrateNotchLR("L", 1);
        const shR = calibrateNotchLR("R", -1);
        if (shL !== null || shR !== null) {
          const curL = outFits.L.at(midY), curR = outFits.R.at(midY);
          const newL = curL + (shL ?? 0), newR = curR + (shR ?? 0);
          const oldLR = Math.abs((curR - curL) / cardH0 - 63 / 88);
          const newLR = Math.abs((newR - newL) / cardH0 - 63 / 88);
          if (newLR <= 0.012 || newLR <= oldLR + 0.004) {
            if (shL !== null) outFits.L.a += shL;
            if (shR !== null) outFits.R.a += shR;
          }
        }
      }
    
      // Emit axis-aligned (0° skew) outer & inner indicator lines centered on each side's exact midpoint
      for (const side of ["L", "R", "T", "B"]) {
        const calOut = outFits[side];
        const chosen = innerBags[side]?.chosen;
        if (!calOut || !chosen) { sides[side] = null; continue; }
        const isLR = side === "L" || side === "R";
        const midT = isLR ? midY : midX;
        const bRef = isLR ? -thetaOut : thetaOut;
        const outMid = calOut.at(midT);
        const inRef = chosen.inFit.pts && chosen.inFit.pts.length >= 6
          ? (fitLineWithFixedSlope(chosen.inFit.pts, bRef, 2.0) || chosen.inFit)
          : chosen.inFit;
        const inMid = inRef.at(midT);
        const outFit = { ...calOut, a: outMid, b: 0, at() { return this.a; } };
        const inFit = { ...inRef, a: inMid, b: 0, at() { return this.a; } };
        const rawMargin = Math.abs(inMid - outMid);
    
        sides[side] = {
          outFit,
          inFit,
          outMid,
          inMid,
          margin: rawMargin,
          slope: 0,
          inlierFrac: Math.min(outFit.inlierFrac, inFit.inlierFrac),
          mad: Math.max(outFit.mad, inFit.mad),
          peakScore: +chosen.peakScore.toFixed(2),
          hits: Math.min(outFit.count, inFit.count),
        };
      }
    
      // Open-bottom 3-border card support (e.g. 1997 Carddass): L, R, T all have clean borders AND outer B edge exists,
      // but bottom has no inner frame border (banner/artwork extends to bottom edge). Compare T margin against avg(L, R)!
      const openBottom = Boolean(sides.L && sides.R && sides.T && !sides.B && outFits.B);
      if (!openBottom && (!sides.L || !sides.R || !sides.T || !sides.B)) {
        return { ok: false, reason: "missing_side", borderType, borderRGB: borderRGB.map((v) => Math.round(v)), slab, sides };
      }
    
      const cardW = sides.R.outMid - sides.L.outMid;
      const cardH = (openBottom ? outFits.B.at(midX) : sides.B.outMid) - sides.T.outMid;
      const aspect = cardW / cardH;
      const aspectErr = Math.min(Math.abs(aspect - 63 / 88), Math.abs(aspect - 59 / 86));
    
      const lrSum = sides.L.margin + sides.R.margin;
      const refLR = 0.5 * lrSum;
      const effBotMargin = openBottom ? refLR : sides.B.margin;
      const tbSum = sides.T.margin + effBotMargin;
      const lrLeft = sides.L.margin / lrSum;
      const lrRight = sides.R.margin / lrSum;
      const tbTop = sides.T.margin / tbSum;
      const tbBottom = effBotMargin / tbSum;
    
      const lrBorderFrac = lrSum / cardW;
      const tbBorderFrac = tbSum / cardH;
    
      const activeSides = openBottom ? [sides.L, sides.R, sides.T] : [sides.L, sides.R, sides.T, sides.B];
      const minInlier = Math.min(...activeSides.map((s) => s.inlierFrac));
      const maxMad = Math.max(...activeSides.map((s) => s.mad));
      const ok = aspectErr < 0.045 && minInlier >= 0.32 && maxMad < 3.5;
    
      return {
        ok,
        reason: ok ? null : aspectErr >= 0.045 ? `bad_aspect(${aspect.toFixed(3)})` : `noisy(inlier=${minInlier.toFixed(2)},mad=${maxMad.toFixed(2)})`,
        mode: openBottom ? "open_bottom_3side" : "standard_4side",
        borderType,
        borderRGB: borderRGB.map((v) => Math.round(v)),
        slab,
        cardW: +cardW.toFixed(1),
        cardH: +cardH.toFixed(1),
        aspect: +aspect.toFixed(4),
        rotationDeg: 0,
        printTwistDeg: 0,
        lrBorderFrac: +lrBorderFrac.toFixed(4),
        tbBorderFrac: +tbBorderFrac.toFixed(4),
        margins: {
          L: +sides.L.margin.toFixed(2),
          R: +sides.R.margin.toFixed(2),
          T: +sides.T.margin.toFixed(2),
          B: openBottom ? null : +sides.B.margin.toFixed(2),
        },
        lr: [+(lrLeft * 100).toFixed(1), +(lrRight * 100).toFixed(1)],
        tb: [+(tbTop * 100).toFixed(1), +(tbBottom * 100).toFixed(1)],
        worst: +Math.max(lrLeft * 100, lrRight * 100, tbTop * 100, tbBottom * 100).toFixed(1),
        confidence: +clamp(minInlier * (1 - maxMad / 8) * (1 - aspectErr * 10), 0, 1).toFixed(3),
        sides: openBottom ? { ...sides, B: { outFit: { ...outFits.B, a: outFits.B.at(midX), b: 0, at() { return this.a; } }, inFit: null, outMid: outFits.B.at(midX), inMid: null, margin: null, slope: 0, inlierFrac: outFits.B.inlierFrac, mad: outFits.B.mad, hits: outFits.B.count } } : sides,
      };
    }
    
    // Auto-detect whether a PSA slab scan is the front (red PSA header) or back (blue/black header + QR)
    function detectSlabSide(img) {
      const { width: W, height: H, data } = img;
      const y0 = Math.round(H * 0.04), y1 = Math.round(H * 0.18);
      const x0 = Math.round(W * 0.08), x1 = Math.round(W * 0.92);
      let red = 0, total = 0;
      for (let y = y0; y < y1; y += 2) {
        for (let x = x0; x < x1; x += 2) {
          const i = (y * W + x) * 4;
          const r = data[i], g = data[i + 1], b = data[i + 2];
          if (r > 140 && r - g > 55 && r - b > 55) red++;
          total++;
        }
      }
      return total && red / total > 0.015 ? "front" : "back";
    }
    
    // Convenience entry point for browser / CLI: auto-detects front vs back or uses explicit side
    function analyzeCentering(img, side = "auto") {
      const resolved = side === "auto" ? detectSlabSide(img) : side;
      const res = resolved === "front" ? analyzeFront(img) : analyzeBack(img);
      return { side: resolved, ...res };
    }

    return { detectSlabBox, analyzeFront, analyzeBack, detectSlabSide, analyzeCentering };
  })();

  // ---------------------------------------------------------------------------
  // PSA Cert Page Front + Back Centering Overlays (inline + native lightbox)
  // ---------------------------------------------------------------------------
  function decodeBlobToCanvas(buf, targetH = 1600) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([buf]);
      const objUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const nw = img.naturalWidth || img.width;
          const nh = img.naturalHeight || img.height;
          if (!nw || !nh) throw new Error('empty image dimensions');
          const scale = targetH / nh;
          const W = Math.max(1, Math.round(nw * scale));
          const H = targetH;
          const canvas = document.createElement('canvas');
          canvas.width = W;
          canvas.height = H;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, W, H);
          const imageData = ctx.getImageData(0, 0, W, H);
          resolve({ width: W, height: H, data: imageData.data, natW: nw, natH: nh });
        } catch (e) {
          reject(e);
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error('image decode failed'));
      };
      img.src = objUrl;
    });
  }

  async function fetchImageBufferTryLarge(url) {
    let baseUrl = url;
    try {
      const u = new URL(url, location.href);
      const inner = u.searchParams.get('url');
      if (inner && /cloudfront\.net\/cert\//i.test(inner)) baseUrl = inner;
    } catch (_) {}
    const candidates = [];
    const origUrl = baseUrl.replace(/\/(?:small|medium|large)\//i, '/');
    if (origUrl !== baseUrl) candidates.push(origUrl);
    const largeUrl = baseUrl.replace(/\/small\//i, '/large/');
    if (largeUrl !== baseUrl && !candidates.includes(largeUrl)) candidates.push(largeUrl);
    if (baseUrl !== url && !candidates.includes(baseUrl)) candidates.push(baseUrl);
    for (const cand of candidates) {
      try {
        const buf = toArrayBuffer(await gmRequest(cand, 'arraybuffer', IMG_TIMEOUT_MS));
        if (buf.byteLength > 4000) return { buf, url: cand, hiRes: true };
      } catch (e) {
        log('PSA hi-res variant unavailable, trying next', cand, e);
      }
    }
    const buf = toArrayBuffer(await gmRequest(url, 'arraybuffer', IMG_TIMEOUT_MS));
    return { buf, url, hiRes: !/\/small\//i.test(url) };
  }

  function buildInitialLines(res, W, H, sideKey) {
    const slab = (res && res.slab) || { x0: 0, x1: W - 1, y0: 0, y1: H - 1, w: W, h: H };
    const midY = slab.y0 + slab.h * 0.595;
    const midX = slab.x0 + slab.w * 0.5;
    const defOut = {
      L: slab.x0 + slab.w * 0.11,
      R: slab.x1 - slab.w * 0.11,
      T: slab.y0 + slab.h * 0.27,
      B: slab.y0 + slab.h * 0.92,
    };
    const defMarginLR = slab.w * (sideKey === 'back' ? 0.042 : 0.036);
    const defMarginTB = slab.h * (sideKey === 'back' ? 0.028 : 0.022);
    const lines = {};
    for (const s of ['L', 'R', 'T', 'B']) {
      const sd = res && res.sides && res.sides[s];
      const isLR = s === 'L' || s === 'R';
      const sign = (s === 'L' || s === 'T') ? 1 : -1;
      const defM = isLR ? defMarginLR : defMarginTB;
      const outB = sd && sd.outFit && Number.isFinite(sd.outFit.b) ? sd.outFit.b : 0;
      const outA = sd && sd.outFit && Number.isFinite(sd.outFit.a) ? (sd.outFit.a + 0.5) : defOut[s];
      const inB = sd && sd.inFit && Number.isFinite(sd.inFit.b) ? sd.inFit.b : outB;
      const inA = sd && sd.inFit && Number.isFinite(sd.inFit.a) ? (sd.inFit.a + 0.5) : (outA + sign * defM);
      lines[s] = { out: { a: outA, b: outB }, in: { a: inA, b: inB } };
    }
    const at = (ln, t) => ln.a + ln.b * t;
    if (at(lines.L.in, midY) <= at(lines.L.out, midY) + 4) lines.L.in.a = lines.L.out.a + defMarginLR;
    if (at(lines.R.in, midY) >= at(lines.R.out, midY) - 4) lines.R.in.a = lines.R.out.a - defMarginLR;
    if (at(lines.T.in, midX) <= at(lines.T.out, midX) + 4) lines.T.in.a = lines.T.out.a + defMarginTB;
    if (at(lines.B.in, midX) >= at(lines.B.out, midX) - 4) lines.B.in.a = lines.B.out.a - defMarginTB;
    return lines;
  }

  function cloneCenteringLines(lines) {
    const out = {};
    for (const s of ['L', 'R', 'T', 'B']) {
      out[s] = { out: { ...lines[s].out }, in: { ...lines[s].in } };
    }
    return out;
  }

  function computeCenteringMetrics(lines, slab, sideKey = 'front') {
    const midY = slab.y0 + slab.h * 0.595;
    const midX = slab.x0 + slab.w * 0.5;
    const at = (ln, t) => ln.a + ln.b * t;
    const cosL = 1 / Math.sqrt(1 + lines.L.out.b * lines.L.out.b);
    const cosR = 1 / Math.sqrt(1 + lines.R.out.b * lines.R.out.b);
    const cosT = 1 / Math.sqrt(1 + lines.T.out.b * lines.T.out.b);
    const cosB = 1 / Math.sqrt(1 + lines.B.out.b * lines.B.out.b);
    const mL = Math.max(0.5, (at(lines.L.in, midY) - at(lines.L.out, midY)) * cosL);
    const mR = Math.max(0.5, (at(lines.R.out, midY) - at(lines.R.in, midY)) * cosR);
    const mT = Math.max(0.5, (at(lines.T.in, midX) - at(lines.T.out, midX)) * cosT);
    const mB = Math.max(0.5, (at(lines.B.out, midX) - at(lines.B.in, midX)) * cosB);
    const lrL = (mL / (mL + mR)) * 100;
    const lrR = 100 - lrL;
    const tbT = (mT / (mT + mB)) * 100;
    const tbB = 100 - tbT;
    const worst = Math.max(lrL, lrR, tbT, tbB);
    let gradeLabel = '< PSA 7';
    let gradeCls = 'is-poor';
    if (sideKey === 'back') {
      if (worst <= 75.05) { gradeLabel = 'PSA 10'; gradeCls = 'is-g10'; }
      else if (worst <= 90.05) { gradeLabel = 'PSA 9/8/7'; gradeCls = 'is-g9'; }
    } else {
      if (worst <= 55.05) { gradeLabel = 'PSA 10'; gradeCls = 'is-g10'; }
      else if (worst <= 60.05) { gradeLabel = 'PSA 9'; gradeCls = 'is-g9'; }
      else if (worst <= 65.05) { gradeLabel = 'PSA 8'; gradeCls = 'is-g8'; }
      else if (worst <= 70.05) { gradeLabel = 'PSA 7'; gradeCls = 'is-g7'; }
    }
    return {
      mL, mR, mT, mB,
      lr: [+lrL.toFixed(1), +lrR.toFixed(1)],
      tb: [+tbT.toFixed(1), +tbB.toFixed(1)],
      worst: +worst.toFixed(1),
      gradeLabel,
      gradeCls,
    };
  }

  function resetCenteringLines(state) {
    if (!state || !state.autoLines) return;
    if (!state.curLines) {
      state.curLines = cloneCenteringLines(state.autoLines);
    } else {
      for (const s of ['L', 'R', 'T', 'B']) {
        state.curLines[s].out.a = state.autoLines[s].out.a;
        state.curLines[s].out.b = state.autoLines[s].out.b;
        state.curLines[s].in.a = state.autoLines[s].in.a;
        state.curLines[s].in.b = state.autoLines[s].in.b;
      }
    }
    state.adjusted = false;
  }

  let loupeBox = null;
  let loupeSvg = null;
  let loupeImg = null;
  let loupeReticle = null;
  let loupeBadge = null;
  let loupeLines = null;
  let loupeOwner = null;
  let loupeOwnerState = null;
  let loupeDragging = false;
  const loupeTargets = new Set(); // { svg, state, imgEl, clientToSvg, isLightbox }
  let loupeHoverBound = false;

  function hideCenteringLoupe(owner) {
    if (owner && loupeOwner && loupeOwner !== owner) return;
    if (owner === 'hover' && loupeDragging) return;
    loupeOwner = null;
    loupeOwnerState = null;
    if (loupeBox) loupeBox.hidden = true;
  }

  function isLoupeTargetVisible(node) {
    if (!node || !node.isConnected) return false;
    if (typeof node.checkVisibility === 'function') {
      try {
        if (!node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } catch (_) {}
    }
    if (typeof getComputedStyle === 'function') {
      const cs = getComputedStyle(node);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0)) return false;
    }
    return true;
  }

  function findClosestCenteringLine(state, p, maxDist) {
    if (!state || !state.curLines || !state.slab) return null;
    const { slab, curLines } = state;
    const ySpan1 = slab.y0 + slab.h * 0.24;
    const ySpan2 = slab.y0 + slab.h * 0.95;
    const xSpan1 = slab.x0 + slab.w * 0.08;
    const xSpan2 = slab.x0 + slab.w * 0.92;
    let best = null;
    for (const side of ['L', 'R', 'T', 'B']) {
      const isLR = side === 'L' || side === 'R';
      if (isLR && (p.y < ySpan1 - 12 || p.y > ySpan2 + 12)) continue;
      if (!isLR && (p.x < xSpan1 - 12 || p.x > xSpan2 + 12)) continue;
      for (const kind of ['out', 'in']) {
        const ln = curLines[side][kind];
        const raw = isLR ? Math.abs(p.x - (ln.a + ln.b * p.y)) : Math.abs(p.y - (ln.a + ln.b * p.x));
        const dist = raw / Math.sqrt(1 + ln.b * ln.b);
        if (dist <= maxDist && (!best || dist < best.dist)) {
          best = { side, kind, dist };
        }
      }
    }
    return best;
  }

  function ensureLoupeHoverTracker() {
    if (loupeHoverBound) return;
    loupeHoverBound = true;
    const clearAllHovers = () => {
      for (const t of loupeTargets) {
        if (t.setHover) t.setHover(null, null);
      }
    };
    window.addEventListener('pointermove', (e) => {
      if (loupeDragging || e.pointerType === 'touch') return;
      if (e.target && typeof e.target.closest === 'function' && e.target.closest('#psa-cf-lb-hud, #psa-cf-psa-bar, #psa-cf-mkt-pop, #psa-cf-panel')) {
        clearAllHovers();
        hideCenteringLoupe('hover');
        return;
      }
      let hasLightbox = false;
      for (const t of loupeTargets) {
        if (t.isLightbox && t.svg.isConnected && isLoupeTargetVisible(t.imgEl || t.svg)) { hasLightbox = true; break; }
      }
      let matched = null;
      for (const t of [...loupeTargets]) {
        if (!t.svg.isConnected) { loupeTargets.delete(t); continue; }
        if (hasLightbox && !t.isLightbox) continue;
        if (!t.state.width || !t.state.height) continue;
        const targetImg = t.imgEl || t.state.imgEl;
        if (targetImg && !isLoupeTargetVisible(targetImg)) continue;
        const r = t.getRect ? t.getRect() : t.svg.getBoundingClientRect();
        if (!r || !r.width || !r.height) continue;
        const right = typeof r.right === 'number' ? r.right : r.left + r.width;
        const bottom = typeof r.bottom === 'number' ? r.bottom : r.top + r.height;
        if (e.clientX < r.left || e.clientX > right || e.clientY < r.top || e.clientY > bottom) continue;
        const p = {
          x: ((e.clientX - r.left) / r.width) * t.state.width,
          y: ((e.clientY - r.top) / r.height) * t.state.height,
        };
        const hitThresh = t.isLightbox ? 22 : 28;
        const near = t.state.showOverlay ? findClosestCenteringLine(t.state, p, hitThresh) : null;
        matched = { t, side: near ? near.side : null, kind: near ? near.kind : null, p };
        break;
      }
      for (const t of loupeTargets) {
        if (!t.setHover) continue;
        if (matched && t === matched.t) t.setHover(matched.side, matched.kind);
        else t.setHover(null, null);
      }
      if (matched) {
        const mountRoot = (typeof matched.t.svg.closest === 'function' && matched.t.svg.closest('dialog')) || document.body;
        showCenteringLoupe(matched.t.state, matched.side, matched.kind, matched.p, e.clientX, e.clientY, false, mountRoot, 'hover');
      } else {
        hideCenteringLoupe('hover');
      }
    }, { capture: true, passive: true });
    window.addEventListener('scroll', () => {
      if (loupeDragging) return;
      clearAllHovers();
      hideCenteringLoupe('hover');
    }, { capture: true, passive: true });
    if (document && typeof document.addEventListener === 'function') {
      document.addEventListener('mouseleave', () => { clearAllHovers(); hideCenteringLoupe('hover'); });
    }
  }

  function ensureCenteringLoupe(mountRoot) {
    const parent = mountRoot || document.body;
    if (!loupeBox) {
      loupeSvg = svgEl('svg', {
        class: 'psa-cf-loupe-svg',
        preserveAspectRatio: 'xMidYMid slice',
      });
      loupeImg = svgEl('image', { x: '0', y: '0', preserveAspectRatio: 'none' });
      loupeSvg.appendChild(loupeImg);
      loupeLines = {};
      for (const s of ['L', 'R', 'T', 'B']) {
        for (const k of ['out', 'in']) {
          const ln = svgEl('line', {
            stroke: k === 'out' ? '#00ff00' : '#ff00ff',
            'stroke-width': '1.05',
            'stroke-dasharray': '4 4',
            'stroke-linecap': 'butt',
          });
          loupeSvg.appendChild(ln);
          loupeLines[`${s}.${k}`] = ln;
        }
      }
      loupeReticle = svgEl('circle', {
        r: '3.6',
        fill: 'none',
        stroke: 'rgba(255,255,255,0.45)',
        'stroke-width': '0.85',
      });
      loupeSvg.appendChild(loupeReticle);
      loupeBadge = el('div', { className: 'psa-cf-loupe-badge' });
      loupeBox = el('div', { id: 'psa-cf-loupe', hidden: true }, loupeSvg, loupeBadge);
      window.addEventListener('blur', () => { loupeDragging = false; hideCenteringLoupe(); });
    }
    if (loupeBox.parentNode !== parent && parent && typeof parent.appendChild === 'function') {
      parent.appendChild(loupeBox);
    }
    return loupeBox;
  }

  function showCenteringLoupe(state, side, kind, svgPt, clientX, clientY, isDragging, mountRoot, owner) {
    if (!state || !state.curLines || !state.slab || !state.width || !state.height) return;
    const href = state.src || (state.imgEl && (state.imgEl.currentSrc || state.imgEl.src)) || '';
    if (!href) return;
    const box = ensureCenteringLoupe(mountRoot);
    loupeOwner = owner || null;
    loupeOwnerState = state;
    const { width: W, height: H, slab } = state;
    if (loupeImg.getAttribute('href') !== href) loupeImg.setAttribute('href', href);
    if (loupeImg.getAttribute('width') !== String(W)) loupeImg.setAttribute('width', String(W));
    if (loupeImg.getAttribute('height') !== String(H)) loupeImg.setAttribute('height', String(H));

    const at = (ln, t) => ln.a + ln.b * t;
    const hasSide = !!(side && kind && state.curLines[side] && state.curLines[side][kind]);
    const isLR = side === 'L' || side === 'R';
    const cx = Math.min(W, Math.max(0, svgPt.x));
    const cy = Math.min(H, Math.max(0, svgPt.y));

    const win = 96;
    const half = win / 2;
    loupeSvg.setAttribute('viewBox', `${(cx - half).toFixed(2)} ${(cy - half).toFixed(2)} ${win} ${win}`);

    const showLines = !!state.showOverlay;
    const ySpan1 = slab.y0 + slab.h * 0.24;
    const ySpan2 = slab.y0 + slab.h * 0.95;
    const xSpan1 = slab.x0 + slab.w * 0.08;
    const xSpan2 = slab.x0 + slab.w * 0.92;
    for (const s of ['L', 'R', 'T', 'B']) {
      const sLR = s === 'L' || s === 'R';
      for (const k of ['out', 'in']) {
        const ln = state.curLines[s][k];
        const elLn = loupeLines[`${s}.${k}`];
        if (!elLn) continue;
        elLn.style.display = showLines ? '' : 'none';
        if (!showLines) continue;
        if (sLR) {
          elLn.setAttribute('x1', at(ln, ySpan1).toFixed(2));
          elLn.setAttribute('y1', ySpan1.toFixed(2));
          elLn.setAttribute('x2', at(ln, ySpan2).toFixed(2));
          elLn.setAttribute('y2', ySpan2.toFixed(2));
        } else {
          elLn.setAttribute('x1', xSpan1.toFixed(2));
          elLn.setAttribute('y1', at(ln, xSpan1).toFixed(2));
          elLn.setAttribute('x2', xSpan2.toFixed(2));
          elLn.setAttribute('y2', at(ln, xSpan2).toFixed(2));
        }
        elLn.setAttribute('opacity', hasSide && s === side && k === kind ? '1' : '0.75');
      }
    }
    loupeReticle.setAttribute('cx', cx.toFixed(2));
    loupeReticle.setAttribute('cy', cy.toFixed(2));

    if (hasSide && showLines) {
      const m = computeCenteringMetrics(state.curLines, slab, state.sideKey);
      loupeBadge.textContent = isLR
        ? `L/R ${m.lr[0].toFixed(1)} / ${m.lr[1].toFixed(1)}`
        : `T/B ${m.tb[0].toFixed(1)} / ${m.tb[1].toFixed(1)}`;
      loupeBadge.hidden = false;
    } else {
      loupeBadge.hidden = true;
    }

    const size = 168;
    const pad = 8;
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    const left = Math.min(vw - size - pad, Math.max(pad, clientX - size / 2));
    const top = Math.min(vh - size - pad, Math.max(pad, clientY - size / 2));
    box.style.left = `${Math.round(left)}px`;
    box.style.top = `${Math.round(top)}px`;
    box.hidden = false;
  }

  /**
   * Build the 8 interactive draggable SVG indicator lines for a centering state.
   * Shared by both the inline PSA image overlay and PSA's native lightbox so both stay 100% synced.
   */
  function populateDraggableSvgLines(svg, state, opts = {}) {
    const { width: W, height: H, slab } = state;
    const innerColor = '#ff00ff';
    const isInline = !!opts.inline;
    const strokeW = isInline ? 6.5 : 4.2;
    const hitW = isInline ? 46 : 34;
    const handleR = isInline ? 15 : 11;
    const ySpan1 = slab.y0 + slab.h * 0.24;
    const ySpan2 = slab.y0 + slab.h * 0.95;
    const xSpan1 = slab.x0 + slab.w * 0.08;
    const xSpan2 = slab.x0 + slab.w * 0.92;
    const midY = slab.y0 + slab.h * 0.595;
    const midX = slab.x0 + slab.w * 0.5;
    const at = (ln, t) => ln.a + ln.b * t;

    const lineEls = {};
    const syncLine = (side, kind) => {
      const lines = state.curLines;
      if (!lines || !lines[side]) return;
      const ln = lines[side][kind];
      const els = lineEls[`${side}.${kind}`];
      if (!els) return;
      const isLR = side === 'L' || side === 'R';
      const hFrac = kind === 'out' ? 0.36 : 0.64;
      if (isLR) {
        const x1 = at(ln, ySpan1);
        const x2 = at(ln, ySpan2);
        const hy = ySpan1 + (ySpan2 - ySpan1) * hFrac;
        const hx = at(ln, hy);
        for (const node of [els.vis, els.hit]) {
          node.setAttribute('x1', x1.toFixed(1));
          node.setAttribute('y1', ySpan1.toFixed(1));
          node.setAttribute('x2', x2.toFixed(1));
          node.setAttribute('y2', ySpan2.toFixed(1));
        }
        els.handle.setAttribute('cx', hx.toFixed(1));
        els.handle.setAttribute('cy', hy.toFixed(1));
      } else {
        const y1 = at(ln, xSpan1);
        const y2 = at(ln, xSpan2);
        const hx = xSpan1 + (xSpan2 - xSpan1) * hFrac;
        const hy = at(ln, hx);
        for (const node of [els.vis, els.hit]) {
          node.setAttribute('x1', xSpan1.toFixed(1));
          node.setAttribute('y1', y1.toFixed(1));
          node.setAttribute('x2', xSpan2.toFixed(1));
          node.setAttribute('y2', y2.toFixed(1));
        }
        els.handle.setAttribute('cx', hx.toFixed(1));
        els.handle.setAttribute('cy', hy.toFixed(1));
      }
    };

    const syncAll = () => {
      for (const s of ['L', 'R', 'T', 'B']) {
        syncLine(s, 'out');
        syncLine(s, 'in');
      }
    };

    const clientToSvg = (clientX, clientY) => {
      const rect = svg.getBoundingClientRect();
      const vb = svg.viewBox && svg.viewBox.baseVal;
      if (rect.width > 0 && rect.height > 0 && vb && vb.width > 0 && vb.height > 0) {
        const par = (svg.getAttribute('preserveAspectRatio') || '').trim();
        if (par === 'none') {
          return {
            x: vb.x + ((clientX - rect.left) / rect.width) * vb.width,
            y: vb.y + ((clientY - rect.top) / rect.height) * vb.height,
          };
        }
        const scale = Math.min(rect.width / vb.width, rect.height / vb.height);
        const renW = vb.width * scale;
        const renH = vb.height * scale;
        const offX = rect.left + (rect.width - renW) / 2;
        const offY = rect.top + (rect.height - renH) / 2;
        return {
          x: vb.x + (clientX - offX) / scale,
          y: vb.y + (clientY - offY) / scale,
        };
      }
      const ctm = svg.getScreenCTM();
      if (!ctm) return { x: 0, y: 0 };
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const res = pt.matrixTransform(ctm.inverse());
      return { x: res.x, y: res.y };
    };

    const clampLineA = (side, kind, nextA) => {
      const lines = state.curLines;
      const isLR = side === 'L' || side === 'R';
      const mid = isLR ? midY : midX;
      const b = lines[side][kind].b;
      const nextMid = nextA + b * mid;
      const minGap = 4;
      let lo = 4;
      let hi = (isLR ? W : H) - 4;
      if (side === 'L' && kind === 'out') hi = at(lines.L.in, mid) - minGap;
      else if (side === 'L' && kind === 'in') { lo = at(lines.L.out, mid) + minGap; hi = at(lines.R.in, mid) - 20; }
      else if (side === 'R' && kind === 'in') { lo = at(lines.L.in, mid) + 20; hi = at(lines.R.out, mid) - minGap; }
      else if (side === 'R' && kind === 'out') lo = at(lines.R.in, mid) + minGap;
      else if (side === 'T' && kind === 'out') hi = at(lines.T.in, mid) - minGap;
      else if (side === 'T' && kind === 'in') { lo = at(lines.T.out, mid) + minGap; hi = at(lines.B.in, mid) - 20; }
      else if (side === 'B' && kind === 'in') { lo = at(lines.T.in, mid) + 20; hi = at(lines.B.out, mid) - minGap; }
      else if (side === 'B' && kind === 'out') lo = at(lines.B.in, mid) + minGap;
      const clampedMid = Math.min(hi, Math.max(lo, nextMid));
      return clampedMid - b * mid;
    };

    let hoveredKey = null;
    const setHover = (side, kind) => {
      const nextKey = side && kind ? `${side}.${kind}` : null;
      if (nextKey === hoveredKey) return;
      if (hoveredKey && lineEls[hoveredKey]) lineEls[hoveredKey].grp.classList.remove('is-hovered');
      hoveredKey = nextKey;
      if (hoveredKey && lineEls[hoveredKey]) lineEls[hoveredKey].grp.classList.add('is-hovered');
      svg.classList.toggle('psa-cf-hover-lr', !!(side && (side === 'L' || side === 'R')));
      svg.classList.toggle('psa-cf-hover-tb', !!(side && (side === 'T' || side === 'B')));
    };

    const getLoupeMount = () => (typeof svg.closest === 'function' && svg.closest('dialog')) || document.body;
    let activeDrag = null;
    const onMove = (e) => {
      if (!activeDrag || (activeDrag.pointerId != null && e.pointerId != null && e.pointerId !== activeDrag.pointerId)) return;
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      const { side, kind, isLR, grp, startCoord, origA } = activeDrag;
      const p = clientToSvg(e.clientX, e.clientY);
      const delta = (isLR ? p.x : p.y) - startCoord;
      state.curLines[side][kind].a = clampLineA(side, kind, origA + delta);
      state.adjusted = true;
      syncLine(side, kind);
      if (state.notify) state.notify();
      if (opts.onChange) opts.onChange();
      showCenteringLoupe(state, side, kind, p, e.clientX, e.clientY, true, getLoupeMount(), grp);
    };
    const onUp = (e) => {
      if (!activeDrag || (activeDrag.pointerId != null && e.pointerId != null && e.pointerId !== activeDrag.pointerId)) return;
      e.stopPropagation();
      const { grp, captureEl, pointerId } = activeDrag;
      grp.classList.remove('is-dragging');
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      try { captureEl.releasePointerCapture(pointerId); } catch (_) {}
      activeDrag = null;
      loupeDragging = false;
      hideCenteringLoupe(grp);
      if (opts.onDragEnd) opts.onDragEnd();
    };

    for (const side of ['L', 'R', 'T', 'B']) {
      const isLR = side === 'L' || side === 'R';
      for (const kind of ['out', 'in']) {
        const color = kind === 'out' ? '#00ff00' : innerColor;
        const grp = svgEl('g', {
          class: `psa-cf-ctr-line-grp ${isLR ? 'is-lr' : 'is-tb'}`,
          'data-side': side,
          'data-kind': kind,
        });
        const vis = svgEl('line', {
          class: 'psa-cf-ctr-vis',
          stroke: color,
          'stroke-width': String(strokeW),
          'stroke-dasharray': '26 26',
          'stroke-linecap': 'butt',
        });
        const hit = svgEl('line', {
          class: 'psa-cf-ctr-hit',
          stroke: 'transparent',
          'stroke-width': String(hitW),
        });
        const handle = svgEl('circle', {
          class: 'psa-cf-ctr-handle',
          r: String(handleR),
          fill: color,
          stroke: '#111',
          'stroke-width': '2.5',
        });
        grp.append(vis, hit, handle);
        svg.appendChild(grp);
        lineEls[`${side}.${kind}`] = { vis, hit, handle, grp };
        syncLine(side, kind);

        const onDown = (e) => {
          if (e.button && e.button !== 0) return;
          if (e.cancelable) e.preventDefault();
          e.stopPropagation();
          const p0 = clientToSvg(e.clientX, e.clientY);
          // Break ties at perpendicular/adjacent intersections by strictly closest line, not SVG paint order
          const closest = findClosestCenteringLine(state, p0, hitW * 0.75);
          const pickSide = closest ? closest.side : side;
          const pickKind = closest ? closest.kind : kind;
          const pickIsLR = pickSide === 'L' || pickSide === 'R';
          const pickGrp = (lineEls[`${pickSide}.${pickKind}`] && lineEls[`${pickSide}.${pickKind}`].grp) || grp;
          setHover(pickSide, pickKind);
          activeDrag = {
            side: pickSide,
            kind: pickKind,
            isLR: pickIsLR,
            grp: pickGrp,
            captureEl: grp,
            pointerId: e.pointerId,
            startCoord: pickIsLR ? p0.x : p0.y,
            origA: state.curLines[pickSide][pickKind].a,
          };
          loupeDragging = true;
          pickGrp.classList.add('is-dragging');
          if (opts.onDragStart) opts.onDragStart();
          try { grp.setPointerCapture(e.pointerId); } catch (_) {}
          showCenteringLoupe(state, pickSide, pickKind, p0, e.clientX, e.clientY, true, getLoupeMount(), pickGrp);
          window.addEventListener('pointermove', onMove, { capture: true, passive: false });
          window.addEventListener('pointerup', onUp, true);
          window.addEventListener('pointercancel', onUp, true);
        };
        const blockEvt = (e) => {
          e.preventDefault();
          e.stopPropagation();
        };
        const stopProp = (e) => {
          e.stopPropagation();
        };
        grp.addEventListener('pointerdown', onDown);
        grp.addEventListener('mousedown', stopProp);
        grp.addEventListener('mouseup', stopProp);
        grp.addEventListener('dragstart', blockEvt);
        grp.addEventListener('click', blockEvt);
      }
    }

    const loupeEntry = { svg, state, imgEl: opts.imgEl || (state && state.imgEl) || null, clientToSvg, getRect: opts.getRect || null, setHover, isLightbox: !isInline };
    loupeTargets.add(loupeEntry);
    ensureLoupeHoverTracker();

    return {
      syncAll,
      destroy: () => { loupeTargets.delete(loupeEntry); },
    };
  }

  async function runPsaCertPage() {
    injectCss();
    const processedImgs = new WeakMap(); // imgEl -> state
    const activeStates = new Set();
    const stateByKey = new Map(); // normalized cert img key -> state
    let currentRow = null;
    let activeLightbox = null; // { imgEl, srcKey, state, container, svg, hud, sync, refresh, rafId, dragGuard }

    const certImgKey = (url) => {
      if (!url) return '';
      try {
        const u = new URL(url, location.href);
        const m = u.pathname.match(/\/cert\/(\d+)\/(?:(?:small|medium|large|original|full)\/)?([^/?#]+)/i);
        if (m) return `${m[1]}/${m[2]}`;
        const inner = u.searchParams.get('url');
        if (inner) return certImgKey(inner);
        return u.pathname;
      } catch (_) {
        return String(url);
      }
    };

    const getModalContainer = (node) => {
      if (!node) return null;
      const dlg = node.closest('dialog, [role="dialog"], [aria-modal="true"]');
      if (dlg) return dlg;
      let fixedTop = null;
      for (let p = node.parentElement; p && p !== document.body; p = p.parentElement) {
        if (getComputedStyle(p).position === 'fixed') fixedTop = p;
      }
      return fixedTop;
    };

    const isInModalOverlay = (node) => {
      if (!node) return false;
      return !!getModalContainer(node);
    };

    const findCertImages = () => {
      const isCandidate = (img) => {
        if (isInModalOverlay(img)) return false;
        if (typeof getComputedStyle === 'function' && getComputedStyle(img).display === 'none') return false;
        const r = typeof img.getBoundingClientRect === 'function' ? img.getBoundingClientRect() : null;
        if (r && r.width > 0 && r.height > 0 && (r.width < 80 || r.height < 80)) return false;
        return true;
      };
      const primary = [...document.querySelectorAll('img[itemprop="contentUrl"][src*="cloudfront.net/cert/"], img[itemprop="contentUrl"][src*="cert%2F"]')]
        .filter(isCandidate);
      const all = [...document.querySelectorAll('img[src*="cloudfront.net/cert/"], img[src*="cert%2F"]')]
        .filter(isCandidate);
      if (!primary.length) return all;
      const seen = new Set(primary);
      const out = [...primary];
      for (const img of all) {
        if (!seen.has(img)) {
          seen.add(img);
          out.push(img);
        }
      }
      return out;
    };

    const findLightboxImage = () => {
      const candidates = [...document.querySelectorAll('img[src*="cloudfront.net/cert/"], img[src*="cert%2F"]')]
        .filter((img) => isInModalOverlay(img));
      let best = null;
      let bestArea = 0;
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      for (const img of candidates) {
        const cs = getComputedStyle(img);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
        const r = img.getBoundingClientRect();
        if (r.width < 160 || r.height < 200) continue;
        const visW = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
        const visH = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
        const area = visW * visH;
        if (area > bestArea) {
          bestArea = area;
          best = img;
        }
      }
      return best;
    };

    const getPaintedImgRect = (img) => {
      const r = img.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      const fit = getComputedStyle(img).objectFit;
      if (!nw || !nh || !fit || fit === 'fill' || fit === 'none') {
        return box(r.left, r.top, r.width, r.height);
      }
      if (fit === 'scale-down' && nw <= r.width && nh <= r.height) {
        return box(r.left + (r.width - nw) / 2, r.top + (r.height - nh) / 2, nw, nh);
      }
      const imgAspect = nw / nh;
      const boxAspect = r.width / r.height;
      if (fit === 'contain' || fit === 'scale-down') {
        if (imgAspect > boxAspect) {
          const h = r.width / imgAspect;
          return box(r.left, r.top + (r.height - h) / 2, r.width, h);
        }
        const w = r.height * imgAspect;
        return box(r.left + (r.width - w) / 2, r.top, w, r.height);
      }
      return box(r.left, r.top, r.width, r.height);
    };

    const cleanupLightbox = () => {
      if (!activeLightbox) return;
      const lb = activeLightbox;
      activeLightbox = null;
      hideCenteringLoupe();
      if (lb.sync && lb.sync.destroy) lb.sync.destroy();
      if (lb.rafId) cancelAnimationFrame(lb.rafId);
      if (lb.svg && lb.svg.parentNode) lb.svg.remove();
      if (lb.hud && lb.hud.parentNode) lb.hud.remove();
      if (lb.container && lb.dragGuard) lb.container.removeEventListener('click', lb.dragGuard, true);
      if (lb.container) lb.container.classList.remove('psa-cf-lb-active');
      if (lb.state && lb.state.lbRefresh === lb.refresh) lb.state.lbRefresh = null;
    };

    const attachLightboxOverlay = (lbImg, state, srcKey) => {
      cleanupLightbox();
      const container = getModalContainer(lbImg) || document.body;
      container.classList.add('psa-cf-lb-active');
      const svg = svgEl('svg', {
        class: 'psa-cf-lb-svg',
        viewBox: `0 0 ${state.width} ${state.height}`,
        preserveAspectRatio: 'none',
      });
      if (!state.showOverlay) svg.style.display = 'none';

      let lbJustDraggedAt = 0;
      const dragGuard = (e) => {
        if (Date.now() - lbJustDraggedAt < 350) {
          e.preventDefault();
          e.stopPropagation();
        }
      };
      container.addEventListener('click', dragGuard, true);

      const sync = populateDraggableSvgLines(svg, state, {
        inline: false,
        imgEl: lbImg,
        getRect: () => getPaintedImgRect(lbImg),
        onDragStart: () => { lbJustDraggedAt = Date.now(); },
        onDragEnd: () => { lbJustDraggedAt = Date.now(); },
      });

      const sideLabel = state.sideKey === 'back' ? 'Back' : 'Front';
      const gradeBadge = el('span', { className: 'psa-cf-psa-grade' });
      const lrText = el('span');
      const lrSub = el('span', { className: 'psa-cf-lb-sub' });
      const tbText = el('span');
      const tbSub = el('span', { className: 'psa-cf-lb-sub' });

      const toggleBtn = el('button', { type: 'button', className: 'psa-cf-lb-btn' }, state.showOverlay ? 'Hide' : 'Show');
      toggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.showOverlay = !state.showOverlay;
        if (state.notify) state.notify();
      });

      const resetBtn = el('button', { type: 'button', className: 'psa-cf-lb-btn' }, 'Reset');
      resetBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        resetCenteringLines(state);
        if (state.notify) state.notify();
      });

      const hud = el(
        'div',
        { id: 'psa-cf-lb-hud' },
        el('span', { className: 'psa-cf-lb-side' }, `${sideLabel}`),
        gradeBadge,
        el('span', { className: 'psa-cf-lb-metric' }, lrText, lrSub),
        el('span', { className: 'psa-cf-lb-metric' }, tbText, tbSub),
        el('div', { className: 'psa-cf-lb-actions' }, toggleBtn, resetBtn),
      );
      hud.addEventListener('pointerdown', (e) => e.stopPropagation());
      hud.addEventListener('click', (e) => e.stopPropagation());

      const refresh = () => {
        const m = computeCenteringMetrics(state.curLines, state.slab, state.sideKey);
        gradeBadge.textContent = m.gradeLabel;
        gradeBadge.className = `psa-cf-psa-grade ${m.gradeCls}`;
        lrText.textContent = `L/R ${m.lr[0].toFixed(1)} / ${m.lr[1].toFixed(1)}`;
        lrSub.textContent = `(${Math.round(m.mL)}/${Math.round(m.mR)}px)`;
        tbText.textContent = `T/B ${m.tb[0].toFixed(1)} / ${m.tb[1].toFixed(1)}`;
        tbSub.textContent = `(${Math.round(m.mT)}/${Math.round(m.mB)}px)`;
        resetBtn.disabled = !state.adjusted;
        svg.style.display = state.showOverlay ? '' : 'none';
        if (!state.showOverlay && loupeDragging && loupeOwnerState === state) {
          loupeDragging = false;
          hideCenteringLoupe();
        }
        toggleBtn.textContent = state.showOverlay ? 'Hide' : 'Show';
        sync.syncAll();
      };
      state.lbRefresh = refresh;

      container.appendChild(svg);
      container.appendChild(hud);
      refresh();

      let lastRect = null;
      const syncRect = () => {
        if (!activeLightbox || activeLightbox.svg !== svg) return;
        if (!lbImg.isConnected) {
          cleanupLightbox();
          return;
        }
        const curKey = certImgKey(lbImg.currentSrc || lbImg.src || '');
        if (curKey && curKey !== srcKey) {
          const nextState = stateByKey.get(curKey);
          if (nextState && nextState.ready) {
            attachLightboxOverlay(lbImg, nextState, curKey);
            return;
          }
          cleanupLightbox();
          return;
        }
        const rect = getPaintedImgRect(lbImg);
        if (!rect || rect.width < 100 || rect.height < 120) {
          svg.style.visibility = 'hidden';
        } else {
          svg.style.visibility = '';
          if (
            !lastRect
            || Math.abs(rect.left - lastRect.left) > 0.25
            || Math.abs(rect.top - lastRect.top) > 0.25
            || Math.abs(rect.width - lastRect.width) > 0.25
            || Math.abs(rect.height - lastRect.height) > 0.25
          ) {
            lastRect = rect;
            svg.style.left = `${rect.left}px`;
            svg.style.top = `${rect.top}px`;
            svg.style.width = `${rect.width}px`;
            svg.style.height = `${rect.height}px`;
          }
        }
        activeLightbox.rafId = requestAnimationFrame(syncRect);
      };

      activeLightbox = { imgEl: lbImg, srcKey, state, container, svg, hud, sync, refresh, rafId: 0, dragGuard };
      syncRect();
    };

    const syncLightbox = () => {
      const lbImg = findLightboxImage();
      if (!lbImg) {
        cleanupLightbox();
        return;
      }
      const key = certImgKey(lbImg.currentSrc || lbImg.src || '');
      let st = key ? stateByKey.get(key) : null;
      if (!st) {
        // Fallback if PSA uses an alternate image filename in the lightbox
        const readyList = [...activeStates].filter((s) => s.ready);
        if (readyList.length === 1) st = readyList[0];
      }
      if (!st || !st.ready) {
        cleanupLightbox();
        return;
      }
      if (activeLightbox && activeLightbox.imgEl === lbImg && activeLightbox.state === st && activeLightbox.srcKey === key) {
        return;
      }
      attachLightboxOverlay(lbImg, st, key);
    };

    const cleanupState = (st) => {
      if (!st) return;
      st.cancelled = true;
      if (st.imgEl && processedImgs.get(st.imgEl) === st) processedImgs.delete(st.imgEl);
      if (loupeOwnerState === st) {
        loupeDragging = false;
        hideCenteringLoupe();
      }
      if (st.imgKey && stateByKey.get(st.imgKey) === st) stateByKey.delete(st.imgKey);
      if (st.cleanupInlinePos) st.cleanupInlinePos();
      if (st.inlineSync && st.inlineSync.destroy) st.inlineSync.destroy();
      if (st.svgEl && st.svgEl.parentNode) st.svgEl.remove();
      if (st.cardEl && st.cardEl.parentNode) st.cardEl.remove();
      if (activeLightbox && activeLightbox.state === st) cleanupLightbox();
      activeStates.delete(st);
    };

    const ensureSummaryBar = (imgRow) => {
      let bar = document.getElementById('psa-cf-psa-bar');
      if (bar && bar.isConnected && currentRow && currentRow.isConnected) return bar;
      if (bar && bar.parentNode) bar.remove();
      bar = el('div', { id: 'psa-cf-psa-bar' });
      currentRow = imgRow;
      if (imgRow && imgRow.parentElement) {
        imgRow.parentElement.insertBefore(bar, imgRow.nextSibling);
      } else {
        document.body.appendChild(bar);
      }
      return bar;
    };

    const attachToImage = async (imgEl, idx) => {
      const src = imgEl.getAttribute('src') || imgEl.currentSrc || imgEl.src || '';
      if (!src) return;
      const imgKey = certImgKey(src);
      const prev = processedImgs.get(imgEl);
      if (prev) {
        if (prev.src === src || (imgKey && prev.imgKey === imgKey)) return;
        cleanupState(prev);
      }
      const host = imgEl.closest('button') || imgEl.parentElement;
      if (!host) return;
      if (getComputedStyle(host).position === 'static') host.style.position = 'relative';

      const imgRow = host.parentElement;
      const bar = ensureSummaryBar(imgRow);
      const cardEl = el('div', { className: 'psa-cf-psa-card' }, el('div', { className: 'psa-cf-psa-status' }, `Measuring image ${idx + 1}…`));
      bar.appendChild(cardEl);

      const state = {
        imgEl,
        src,
        imgKey,
        host,
        cardEl,
        cancelled: false,
        ready: false,
        sideKey: idx === 1 ? 'back' : 'front',
        showOverlay: true,
        adjusted: false,
        hiRes: false,
        note: null,
        width: 0,
        height: 0,
        slab: null,
        autoLines: null,
        curLines: null,
        res: null,
        svgEl: null,
        inlineSync: null,
        cleanupInlinePos: null,
        lbRefresh: null,
        justDraggedAt: 0,
        notify: null,
      };
      processedImgs.set(imgEl, state);
      activeStates.add(state);
      if (imgKey) stateByKey.set(imgKey, state);

      // Block PSA's native lightbox button click right after dragging any indicator line
      if (!host.dataset.psaCfDragGuard) {
        host.dataset.psaCfDragGuard = '1';
        host.addEventListener('click', (e) => {
          for (const im of host.querySelectorAll('img')) {
            const cur = processedImgs.get(im);
            if (cur && Date.now() - cur.justDraggedAt < 300) {
              e.preventDefault();
              e.stopPropagation();
              break;
            }
          }
        }, true);
      }

      try {
        const fetched = await fetchImageBufferTryLarge(src);
        if (state.cancelled || !imgEl.isConnected) return;
        state.hiRes = !!fetched.hiRes;
        const decoded = await decodeBlobToCanvas(fetched.buf, 1600);
        if (state.cancelled || !imgEl.isConnected) return;
        const detectedSide = CenteringEngine.detectSlabSide(decoded);
        state.sideKey = detectedSide;
        state.showOverlay = detectedSide !== 'back';
        const res = detectedSide === 'back'
          ? CenteringEngine.analyzeBack({ width: decoded.width, height: decoded.height, data: decoded.data })
          : CenteringEngine.analyzeFront({ width: decoded.width, height: decoded.height, data: decoded.data });
        const slab = res.slab || CenteringEngine.detectSlabBox({ width: decoded.width, height: decoded.height, data: decoded.data });
        state.width = decoded.width;
        state.height = decoded.height;
        state.slab = slab;
        state.res = res;
        state.autoLines = buildInitialLines(res, decoded.width, decoded.height, detectedSide);
        state.curLines = cloneCenteringLines(state.autoLines);
        state.ready = true;
        if (!res.ok) {
          state.note = 'Auto-detect was uncertain — drag lines to adjust.';
        } else if (res.confidence < 0.45) {
          state.note = 'Lower-confidence fit — drag lines to refine if needed.';
        }
        // Upgrade the page thumbnail directly to PSA's full-resolution scan so inline & lightbox match 1:1
        if (state.hiRes && fetched.url && fetched.url !== src) {
          state.src = fetched.url;
          const fetchedKey = certImgKey(fetched.url);
          if (fetchedKey && !stateByKey.has(fetchedKey)) stateByKey.set(fetchedKey, state);
          imgEl.removeAttribute('srcset');
          imgEl.src = fetched.url;
        }
      } catch (e) {
        if (state.cancelled || !imgEl.isConnected) return;
        warn('PSA page centering failed', src, e);
        cardEl.replaceChildren(el('div', { className: 'psa-cf-psa-status' }, `Could not measure image ${idx + 1}.`));
        return;
      }

      if (state.cancelled || !imgEl.isConnected) return;

      // Mount draggable SVG overlay locked to imgEl's exact painted box (even when flex siblings differ in height)
      const svg = svgEl('svg', {
        class: 'psa-cf-psa-svg',
        viewBox: `0 0 ${state.width} ${state.height}`,
        preserveAspectRatio: 'none',
      });
      state.svgEl = svg;
      state.inlineSync = populateDraggableSvgLines(svg, state, {
        inline: true,
        imgEl,
        getRect: () => getPaintedImgRect(imgEl),
        onDragStart: () => { state.justDraggedAt = Date.now(); },
        onDragEnd: () => { state.justDraggedAt = Date.now(); },
      });
      host.appendChild(svg);

      const syncInlinePos = () => {
        if (state.cancelled || !imgEl.isConnected || !host.isConnected || !svg.isConnected) return;
        const ir = getPaintedImgRect(imgEl);
        if (!ir) return;
        const hr = host.getBoundingClientRect();
        svg.style.left = `${ir.left - hr.left - host.clientLeft}px`;
        svg.style.top = `${ir.top - hr.top - host.clientTop}px`;
        svg.style.width = `${ir.width}px`;
        svg.style.height = `${ir.height}px`;
      };
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(syncInlinePos) : null;
      if (ro) {
        ro.observe(imgEl);
        ro.observe(host);
      }
      imgEl.addEventListener('load', syncInlinePos);
      window.addEventListener('resize', syncInlinePos, { passive: true });
      state.cleanupInlinePos = () => {
        if (ro) ro.disconnect();
        imgEl.removeEventListener('load', syncInlinePos);
        window.removeEventListener('resize', syncInlinePos);
      };
      syncInlinePos();

      // Build compact live summary card directly beneath the PSA image
      const sideLabel = state.sideKey === 'back' ? 'Back' : 'Front';
      const gradeBadge = el('span', { className: 'psa-cf-psa-grade' });
      const lrLine = el('div', { className: 'psa-cf-psa-metric' });
      const tbLine = el('div', { className: 'psa-cf-psa-metric' });
      const noteEl = state.note ? el('div', { className: 'psa-cf-psa-note' }, state.note) : null;

      const toggleBtn = el('button', { type: 'button', className: 'psa-cf-psa-btn' }, 'Hide');
      toggleBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.showOverlay = !state.showOverlay;
        if (state.notify) state.notify();
      });

      const resetBtn = el('button', { type: 'button', className: 'psa-cf-psa-btn' }, 'Reset');
      resetBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        resetCenteringLines(state);
        if (state.notify) state.notify();
      });

      const refreshCard = () => {
        const m = computeCenteringMetrics(state.curLines, state.slab, state.sideKey);
        gradeBadge.textContent = m.gradeLabel;
        gradeBadge.className = `psa-cf-psa-grade ${m.gradeCls}`;
        lrLine.textContent = `L/R ${m.lr[0].toFixed(1)} / ${m.lr[1].toFixed(1)}`;
        tbLine.textContent = `T/B ${m.tb[0].toFixed(1)} / ${m.tb[1].toFixed(1)}`;
        resetBtn.disabled = !state.adjusted;
        svg.style.display = state.showOverlay ? '' : 'none';
        if (!state.showOverlay && loupeDragging && loupeOwnerState === state) {
          loupeDragging = false;
          hideCenteringLoupe();
        }
        toggleBtn.textContent = state.showOverlay ? 'Hide' : 'Show';
        syncInlinePos();
        if (state.inlineSync) state.inlineSync.syncAll();
        if (state.lbRefresh) state.lbRefresh();
      };
      state.notify = refreshCard;
      refreshCard();

      cardEl.replaceChildren(
        el(
          'div',
          { className: 'psa-cf-psa-card-head' },
          el('span', { className: 'psa-cf-psa-side' }, `${sideLabel} Centering`),
          gradeBadge,
        ),
        el('div', { className: 'psa-cf-psa-metrics' }, lrLine, tbLine),
        ...(noteEl ? [noteEl] : []),
        el('div', { className: 'psa-cf-psa-actions' }, toggleBtn, resetBtn),
      );

      syncLightbox();
    };

    const isDepartmentsPage = () => /\/departments(?:\/|$)/i.test(location.pathname);

    const scanDom = () => {
      if (isDepartmentsPage()) {
        for (const st of [...activeStates]) cleanupState(st);
        cleanupLightbox();
        const bar = document.getElementById('psa-cf-psa-bar');
        if (bar) bar.remove();
        currentRow = null;
        return;
      }
      for (const st of [...activeStates]) {
        if (!st.imgEl.isConnected) cleanupState(st);
      }
      const imgs = findCertImages();
      imgs.forEach((img, idx) => { attachToImage(img, idx); });
      const bar = document.getElementById('psa-cf-psa-bar');
      if (bar && !bar.childElementCount) bar.remove();
      syncLightbox();
    };

    const isOwnPsaNode = (n) => {
      const node = n && n.nodeType === 1 ? n : n && n.parentElement;
      return !!(node && node.closest('#psa-cf-psa-bar, #psa-cf-lb-hud, #psa-cf-loupe, .psa-cf-psa-svg, .psa-cf-lb-svg'));
    };
    const isOwnPsaMutation = (m) => {
      if (isOwnPsaNode(m.target)) return true;
      if (m.type === 'childList') {
        const nodes = [...m.addedNodes, ...m.removedNodes];
        if (nodes.length && nodes.every(isOwnPsaNode)) return true;
      }
      return false;
    };

    scanDom();
    window.addEventListener('popstate', scanDom);
    const mo = new MutationObserver((muts) => {
      if (muts.every(isOwnPsaMutation)) return;
      scanDom();
    });
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'class', 'style', 'hidden', 'open', 'aria-hidden'],
    });
    log('PSA cert centering active');
  }

  function render(rec) {
    const b = rec.badge;
    if (!b) return;
    const entry = cache[rec.itemId];
    let cls = '';
    let title = '';
    const nodes = [];
    const entryGrader = (entry && entry.g) || 'PSA';
    const excl = excludedGrader(rec.title);
    const lang = !IS_WATCHLIST && settings.englishOnly ? nonEnglishLang(rec.title) : null;
    let hideBadge = false;
    if (excl && excl !== 'Off') {
      cls = 'psa-cf-none';
      nodes.push(excl);
      if (entry && entry.c.length) { nodes.push(': '); appendCertLinks(nodes, entry.c, entryGrader); }
      title = `Skipped: listing title indicates ${excl}.`;
    } else if (lang) {
      cls = 'psa-cf-none';
      nodes.push(lang);
      if (entry && entry.c.length) { nodes.push(': '); appendCertLinks(nodes, entry.c, entryGrader); }
      title = `Filtered out: listing title indicates ${lang}.`;
    } else if (!IS_WATCHLIST && settings.dimViewed && viewed[rec.itemId]) {
      cls = 'psa-cf-none';
      nodes.push('Viewed');
      if (entry && entry.c.length) { nodes.push(': '); appendCertLinks(nodes, entry.c, entryGrader); }
      title = 'Already viewed.';
    } else if (excl === 'Off') {
      hideBadge = true;
    } else switch (rec.view) {
      case 'idle':
      case 'queued':
      case 'waitingImg':
        nodes.push('Scanning…');
        break;
      case 'scanning':
        nodes.push('Reading cert…');
        break;
      case 'deepQueued':
        nodes.push('Checking listing soon…');
        title = 'No cert found in thumbnail; queued to check the listing details and additional photos.';
        break;
      case 'deep':
        nodes.push('Checking listing…');
        break;
      case 'error':
        cls = 'psa-cf-error psa-cf-tap';
        nodes.push('Error · tap to retry');
        title = rec.msg || '';
        break;
      default: {
        if (!entry) {
          nodes.push('Scanning…');
          break;
        }
        if (entry.c.length) {
          if (IS_WATCHLIST) {
            cls = 'psa-cf-norange';
            nodes.push(`${entryGrader}: `);
            appendCertLinks(nodes, entry.c, entryGrader);
            title = `Found via ${entry.s || 'scan'}. Tap the number to open the ${entryGrader} cert page.`;
          } else if (!settings.graders[entryGrader]) {
            cls = 'psa-cf-none';
            nodes.push(`${entryGrader}: `);
            appendCertLinks(nodes, entry.c, entryGrader);
            title = `${entryGrader} is turned off.`;
          } else if (entryGrader !== 'PSA') {
            const hasRange = settings.min != null || settings.max != null;
            cls = hasRange ? 'psa-cf-match' : 'psa-cf-norange';
            nodes.push(`${entryGrader}: `);
            appendCertLinks(nodes, entry.c, entryGrader);
            title = `Found via ${entry.s || 'scan'}. Tap the number to open the ${entryGrader} cert page.`;
          } else {
            const flags = entry.c.map(inRange);
            const anyMatch = flags.some((f) => f === true);
            cls = flags[0] === null ? 'psa-cf-norange' : anyMatch ? 'psa-cf-match' : 'psa-cf-nomatch';
            const prefix = flags[0] === null || anyMatch ? 'PSA: ' : 'Out of range: ';
            nodes.push(prefix);
            appendCertLinks(nodes, entry.c, 'PSA');
            title = `Found via ${entry.s || 'scan'}. Tap the number to verify on psacard.com.`;
          }
        } else if (entry.d) {
          cls = 'psa-cf-none';
          nodes.push('No cert found');
          title = 'No readable barcode/QR in the photos and no cert number in the listing details.';
        } else {
          cls = 'psa-cf-none psa-cf-tap';
          nodes.push(status.deepPaused ? 'No cert in photo (listing checks paused)' : 'No cert in photo · tap to check listing');
        }
      }
    }
    const canShowMkt = !hideBadge && rec.itemId && (
      (entry && entry.c.length > 0)
      || rec.view === 'result'
      || (excl && excl !== 'Off')
      || !!lang
      || (!IS_WATCHLIST && settings.dimViewed && !!viewed[rec.itemId])
    );
    if (canShowMkt) {
      nodes.push(makeMarketButton({
        itemId: rec.itemId,
        epid: rec.epid || null,
        title: rec.title,
        grader: entry && entry.c.length ? entryGrader : null,
        certs: entry && entry.c.length ? entry.c : [],
      }));
    }
    b.className = cls ? `psa-cf-badge ${cls}` : 'psa-cf-badge';
    b.title = title;
    b.replaceChildren(...nodes.map((n) => (typeof n === 'string' ? document.createTextNode(n) : n)));
    if (IS_WATCHLIST) {
      b.hidden = !!(excl && !(entry && entry.c.length));
      rec.el.classList.remove('psa-cf-card-match', 'psa-cf-card-nomatch', 'psa-cf-reveal', 'psa-cf-card-norange');
    } else {
      b.hidden = hideBadge;
      const isNoMatch = !hideBadge && (b.classList.contains('psa-cf-nomatch') || b.classList.contains('psa-cf-none'));
      rec.el.classList.toggle('psa-cf-card-match', !hideBadge && b.classList.contains('psa-cf-match'));
      rec.el.classList.toggle('psa-cf-card-nomatch', isNoMatch);
      if (!isNoMatch) rec.el.classList.remove('psa-cf-reveal');
      rec.el.classList.toggle('psa-cf-card-norange', !hideBadge && b.classList.contains('psa-cf-norange'));
    }
  }

  let onRenderAllExtra = null;
  const renderAll = () => {
    recsById.forEach((recs) => recs.forEach(render));
    if (onRenderAllExtra) onRenderAllExtra();
  };

  // ---------------------------------------------------------------------------
  // UI: floating button + settings panel
  // ---------------------------------------------------------------------------
  let fab = null;
  let panel = null;
  let ui = null;

  function parseCert(v) {
    const d = String(v || '').replace(/[^\d]/g, '');
    return d ? Number(d) : null;
  }

  function applyAppearance() {
    const n = Number(settings.badgeScale);
    const scale = Number.isFinite(n) ? Math.min(2.5, Math.max(0.75, n)) : 1.5;
    settings.badgeScale = scale;
    document.documentElement.style.setProperty('--psa-cf-scale', String(scale));
    if (ui && ui.scaleVal) ui.scaleVal.textContent = `${scale.toFixed(2).replace(/\.?0+$/, '')}×`;

    const b = Number(settings.borderPx);
    const borderPx = Number.isFinite(b) ? Math.min(10, Math.max(0, Math.round(b))) : 4;
    settings.borderPx = borderPx;
    document.documentElement.style.setProperty('--psa-cf-border', `${borderPx}px`);
    if (ui && ui.borderVal) ui.borderVal.textContent = borderPx === 0 ? '0px (off)' : `${borderPx}px`;
  }

  function buildPanel() {
    fab = el('button', { id: 'psa-cf-fab', type: 'button' }, 'PSA Certs');
    const minInput = el('input', { id: 'psa-cf-min', type: 'text', inputmode: 'numeric', placeholder: 'no minimum', autocomplete: 'off' });
    const maxInput = el('input', { id: 'psa-cf-max', type: 'text', inputmode: 'numeric', placeholder: 'no maximum', autocomplete: 'off' });
    const rangeWarn = el('div', { className: 'psa-cf-warn', hidden: true });
    const scaleVal = el('span', { className: 'psa-cf-scale-val' });
    const scaleInput = el('input', { id: 'psa-cf-scale', type: 'range', min: '0.75', max: '2.5', step: '0.05' });
    const borderVal = el('span', { className: 'psa-cf-scale-val' });
    const borderInput = el('input', { id: 'psa-cf-border', type: 'range', min: '0', max: '10', step: '1' });
    const englishOnlyInput = el('input', { id: 'psa-cf-enonly', type: 'checkbox' });
    const dimViewedInput = el('input', { id: 'psa-cf-dimviewed', type: 'checkbox' });
    const noticeEl = el('div', { className: 'psa-cf-notice' });
    const closeBtn = el('button', { type: 'button', id: 'psa-cf-close' }, 'Close');

    const pillButtons = GRADERS.map((g) => {
      const btn = el('button', {
        type: 'button',
        className: 'psa-cf-pill',
        'aria-pressed': String(!!settings.graders[g.id]),
      }, g.label);
      btn.addEventListener('click', () => {
        const next = !settings.graders[g.id];
        settings.graders[g.id] = next;
        btn.setAttribute('aria-pressed', String(next));
        store.set('settings', settings);
        if (next) {
          recsById.forEach((recs) => recs.forEach((rec) => {
            if (rec.view === 'excluded' && !excludedGrader(rec.title)) {
              rec.view = 'idle';
              io.observe(rec.el);
            }
          }));
          scanVisibleIdle();
        }
        renderAll();
      });
      return btn;
    });

    panel = el(
      'div',
      { id: 'psa-cf-panel', hidden: true },
      el('h2', null, 'PSA Cert Finder'),
      el('label', null, 'Graders'),
      el('div', { className: 'psa-cf-pills' }, pillButtons),
      el(
        'div',
        { className: 'psa-cf-row' },
        el('div', null, el('label', { htmlFor: 'psa-cf-min' }, 'PSA from'), minInput),
        el('div', null, el('label', { htmlFor: 'psa-cf-max' }, 'PSA to'), maxInput),
      ),
      rangeWarn,
      el('label', { htmlFor: 'psa-cf-scale', className: 'psa-cf-scale-head' }, el('span', null, 'Badge size'), scaleVal),
      scaleInput,
      el('label', { htmlFor: 'psa-cf-border', className: 'psa-cf-scale-head' }, el('span', null, 'Border size'), borderVal),
      borderInput,
      el('label', { className: 'psa-cf-check' }, englishOnlyInput, el('span', null, 'English Only')),
      el('label', { className: 'psa-cf-check' }, dimViewedInput, el('span', null, 'Hide viewed')),
      noticeEl,
      el('div', { className: 'psa-cf-buttons' }, closeBtn),
    );
    document.body.append(panel, fab);
    ui = { minInput, maxInput, rangeWarn, scaleInput, scaleVal, borderInput, borderVal, englishOnlyInput, dimViewedInput, noticeEl };

    minInput.value = settings.min ?? '';
    maxInput.value = settings.max ?? '';
    applyAppearance();
    scaleInput.value = String(settings.badgeScale);
    borderInput.value = String(settings.borderPx);
    englishOnlyInput.checked = !!settings.englishOnly;
    dimViewedInput.checked = !!settings.dimViewed;

    fab.addEventListener('click', () => { panel.hidden = !panel.hidden; updatePanel(); });
    closeBtn.addEventListener('click', () => { panel.hidden = true; });
    document.addEventListener('pointerdown', (e) => {
      if (panel.hidden) return;
      if (panel.contains(e.target) || fab.contains(e.target)) return;
      panel.hidden = true;
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !panel.hidden) panel.hidden = true;
    });

    const onRange = () => {
      settings.min = parseCert(minInput.value);
      settings.max = parseCert(maxInput.value);
      store.set('settings', settings);
      renderAll();
      updatePanel();
    };
    minInput.addEventListener('input', onRange);
    maxInput.addEventListener('input', onRange);

    scaleInput.addEventListener('input', () => {
      settings.badgeScale = Number(scaleInput.value);
      applyAppearance();
      store.set('settings', settings);
    });

    borderInput.addEventListener('input', () => {
      settings.borderPx = Number(borderInput.value);
      applyAppearance();
      store.set('settings', settings);
    });

    englishOnlyInput.addEventListener('change', (e) => {
      settings.englishOnly = e.target.checked;
      store.set('settings', settings);
      if (!settings.englishOnly) {
        recsById.forEach((recs) => recs.forEach((rec) => {
          if (rec.view === 'nonEnglish') {
            rec.view = 'idle';
            io.observe(rec.el);
          }
        }));
        scanVisibleIdle();
      }
      renderAll();
    });

    dimViewedInput.addEventListener('change', (e) => {
      settings.dimViewed = e.target.checked;
      store.set('settings', settings);
      renderAll();
    });
  }

  function updatePanel() {
    if (!ui || !panel || panel.hidden) return;
    const inverted = settings.min != null && settings.max != null && settings.min > settings.max;
    ui.rangeWarn.hidden = !inverted;
    if (inverted) ui.rangeWarn.textContent = 'Note: "PSA from" is greater than "PSA to", so nothing can match.';
    ui.noticeEl.textContent = status.notice;
  }

  // ---------------------------------------------------------------------------
  // Observers & boot
  // ---------------------------------------------------------------------------
  function isOurNode(n) {
    return n && n.nodeType === 1 && (n.matches('.psa-cf-badge, #psa-cf-panel, #psa-cf-fab, #psa-cf-mkt-pop') || !!n.closest('.psa-cf-badge, #psa-cf-panel, #psa-cf-fab, #psa-cf-mkt-pop'));
  }

  function isOwnMutation(m) {
    if (isOurNode(m.target)) return true;
    // Ignore pure insertions of our own badge/panel, but never ignore removals (e.g. eBay wiping a badge).
    return m.type === 'childList' && m.addedNodes.length > 0 && m.removedNodes.length === 0 && [...m.addedNodes].every(isOurNode);
  }

  function loadCleanCache(raw) {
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

  function setupTouchReveal() {
    let timer = null;
    let revealed = null;
    let activeCard = null;
    let moved = false;
    let toggledByHold = false;
    let startX = 0;
    let startY = 0;
    const cancelTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };
    const clearRevealed = () => {
      if (revealed) {
        revealed.classList.remove('psa-cf-reveal');
        revealed = null;
      }
    };
    const toggleCard = (card) => {
      if (revealed === card) {
        clearRevealed();
      } else {
        clearRevealed();
        card.classList.add('psa-cf-reveal');
        revealed = card;
      }
    };
    document.addEventListener('touchstart', (e) => {
      cancelTimer();
      activeCard = null;
      moved = false;
      toggledByHold = false;
      if (e.touches.length !== 1) return;
      if (e.target && e.target.closest && e.target.closest('.psa-cf-mkt-btn, #psa-cf-mkt-pop')) return;
      const card = e.target && e.target.closest && e.target.closest('.psa-cf-card-nomatch');
      if (revealed && revealed !== card) clearRevealed();
      if (!card) return;
      activeCard = card;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      timer = setTimeout(() => {
        timer = null;
        if (!moved && activeCard === card) {
          toggleCard(card);
          toggledByHold = true;
        }
      }, 400);
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (!activeCard || e.touches.length !== 1) { moved = true; cancelTimer(); return; }
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (dx * dx + dy * dy > 100) { moved = true; cancelTimer(); } // >10px movement = scroll
    }, { passive: true });
    document.addEventListener('touchend', () => {
      cancelTimer();
      if (activeCard && !moved && !toggledByHold) toggleCard(activeCard);
      activeCard = null;
    }, { passive: true });
    document.addEventListener('touchcancel', () => {
      cancelTimer();
      activeCard = null;
      moved = true;
    }, { passive: true });
  }

  function setupViewedTracking() {
    const onNav = (e) => {
      if (e.type === 'auxclick' && e.button !== 1) return;
      const a = e.target && e.target.closest && e.target.closest('a[href*="/itm/"]');
      if (!a || a.closest('.psa-cf-badge, #psa-cf-panel, #psa-cf-mkt-pop')) return;
      const id = itemIdOf(a);
      if (id) markViewed(id);
    };
    document.addEventListener('click', onNav, true);
    document.addEventListener('auxclick', onNav, true);
    let syncInflight = false;
    let lastSyncAt = 0;
    const syncViewed = async () => {
      const now = Date.now();
      if (syncInflight || now - lastSyncAt < 300) return;
      syncInflight = true;
      lastSyncAt = now;
      try {
        const latest = loadCleanViewed(await store.get('viewed', {}));
        const changedIds = [];
        for (const [k, v] of Object.entries(latest)) {
          if (viewed[k] !== v) {
            viewed[k] = v;
            changedIds.push(k);
          }
        }
        if (changedIds.length && settings.dimViewed) {
          for (const id of changedIds) {
            (recsById.get(id) || []).forEach(render);
          }
          if (onRenderAllExtra) onRenderAllExtra();
        }
      } finally {
        syncInflight = false;
      }
    };
    window.addEventListener('focus', syncViewed);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncViewed();
    });
  }

  async function loadSettings() {
    const savedSettings = await store.get('settings', {});
    if (savedSettings && typeof savedSettings === 'object') {
      settings = {
        ...settings,
        ...savedSettings,
        graders: { ...DEFAULT_GRADERS, ...(savedSettings.graders && typeof savedSettings.graders === 'object' ? savedSettings.graders : {}) },
      };
      if (savedSettings.englishOnly == null && savedSettings.hideJapanese != null) {
        settings.englishOnly = !!savedSettings.hideJapanese;
      }
    }
  }

  async function saveItemCacheEntry(itemId, entry) {
    const latest = loadCleanCache(await store.get('cache', {}));
    Object.assign(cache, latest, { [itemId]: entry });
    const keys = Object.keys(cache);
    if (keys.length > CACHE_MAX + CACHE_EVICT_SLACK) {
      keys
        .sort((a, b) => (cache[a].t || 0) - (cache[b].t || 0))
        .slice(0, keys.length - CACHE_MAX)
        .forEach((k) => delete cache[k]);
    }
    await store.set('cache', cache);
  }

  function findItemMediaHost() {
    for (const sel of ITEM_MEDIA_SEL.split(',')) {
      const node = document.querySelector(sel.trim());
      if (node) return node;
    }
    const img = document.querySelector('img[src*="ebayimg.com/images/g/"]');
    return img && img.parentElement ? img.parentElement : null;
  }

  async function runItemPage(itemId) {
    if (!itemId) return;
    markViewed(itemId);

    const titleEl = document.querySelector('h1.x-item-title__mainTitle, .x-item-title, h1');
    const pageTitle = ((titleEl && titleEl.textContent) || document.title || '').trim();
    const known = matchedKnownGraders(pageTitle);
    const specGrader = graderFromItemDoc(document);

    // Stay invisible on unrelated eBay listings without eagerly parsing the full cache JSON.
    let rawCacheVal;
    let hasRawCache = false;
    let docFound = null;
    const parseRawCache = (raw) => {
      if (raw === undefined || raw === null) return {};
      try {
        return typeof raw === 'string' ? JSON.parse(raw) : raw;
      } catch (e) {
        warn('storage read failed', e);
        return {};
      }
    };
    const isUnrelatedCandidate = !known.length && !(specGrader && specGrader.known);
    if (isUnrelatedCandidate) {
      const skipWithoutCache = !!(specGrader && specGrader.unsupported)
        || !(docFound = certsFromItemDoc(document, null, ALL_GRADERS, specGrader)).c.length;
      if (skipWithoutCache) {
        rawCacheVal = await store.getRaw('cache');
        hasRawCache = true;
        if (rawCacheVal === undefined || rawCacheVal === null) return;
        if (typeof rawCacheVal === 'string' && !rawCacheVal.includes(`"${itemId}"`)) return;
      }
    }

    const [rawCache] = await Promise.all([
      hasRawCache ? Promise.resolve(parseRawCache(rawCacheVal)) : store.get('cache', {}),
      loadSettings(),
    ]);
    cache = loadCleanCache(rawCache);
    window.__psaCertFinder = {
      get cache() { return cache; },
      settings: () => settings,
      itemId,
    };

    const cached = cache[itemId];

    // Stay invisible on unrelated eBay listings (non-cards, unsupported graders) unless already cached or cert is in details.
    if (specGrader && specGrader.unsupported && !known.length && !cached) return;

    let allowed;
    let hint = null;
    if (specGrader && specGrader.known) {
      allowed = { [specGrader.known]: true };
      hint = specGrader.known;
    } else if (known.length) {
      allowed = Object.fromEntries(known.map((id) => [id, true]));
      hint = known.length === 1 ? known[0] : null;
    } else {
      allowed = GRADERS.some((g) => settings.graders[g.id]) ? settings.graders : ALL_GRADERS;
    }

    if (!cached && !known.length && !(specGrader && specGrader.known)) {
      if (!docFound) docFound = certsFromItemDoc(document, null, ALL_GRADERS, specGrader);
      if (!docFound.c.length) return;
    }

    injectCss();
    buildPanel();

    const badge = document.createElement('psa-cf-badge');
    badge.className = 'psa-cf-badge';
    const isItemBelow = () => MOBILE || window.innerWidth <= 768;
    const mountItemBadge = () => {
      const host = findItemMediaHost();
      if (!host) return false;
      if (isItemBelow()) {
        if (badge.previousElementSibling !== host) host.insertAdjacentElement('afterend', badge);
      } else {
        if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
        if (badge.parentElement !== host) host.appendChild(badge);
      }
      return true;
    };
    mountItemBadge();

    // Re-attach if eBay hydrates/replaces the listing photo viewer.
    new MutationObserver((muts) => {
      if (badge.isConnected) return;
      if (muts.every(isOwnMutation)) return;
      mountItemBadge();
    }).observe(document.body, { childList: true, subtree: true });

    let itemState = 'scanning';
    let currentEntry = null;
    let currentErr = '';
    let currentProgress = '';
    const renderItemBadge = (state = itemState, entry = currentEntry, errMsg = currentErr, progress = currentProgress) => {
      itemState = state;
      currentEntry = entry;
      currentErr = errMsg;
      currentProgress = progress;
      if (!badge.isConnected) mountItemBadge();
      let cls = '';
      let title = '';
      const nodes = [];
      if (state === 'scanning') {
        nodes.push(progress ? `Reading cert (${progress})…` : 'Reading cert…');
      } else if (state === 'error') {
        cls = 'psa-cf-error psa-cf-tap';
        nodes.push('Error · tap to retry');
        title = errMsg;
      } else if (entry && entry.c.length) {
        const entryGrader = entry.g || 'PSA';
        if (entryGrader !== 'PSA') {
          const hasRange = settings.min != null || settings.max != null;
          cls = hasRange ? 'psa-cf-match' : 'psa-cf-norange';
          nodes.push(`${entryGrader}: `);
          appendCertLinks(nodes, entry.c, entryGrader);
          title = `Found via ${entry.s || 'scan'}. Tap the number to open the ${entryGrader} cert page.`;
        } else {
          const flags = entry.c.map(inRange);
          const anyMatch = flags.some((f) => f === true);
          cls = flags[0] === null ? 'psa-cf-norange' : anyMatch ? 'psa-cf-match' : 'psa-cf-nomatch';
          const prefix = flags[0] === null || anyMatch ? 'PSA: ' : 'Out of range: ';
          nodes.push(prefix);
          appendCertLinks(nodes, entry.c, 'PSA');
          title = `Found via ${entry.s || 'scan'}. Tap the number to verify on psacard.com.`;
        }
      } else {
        cls = 'psa-cf-none';
        nodes.push('No cert found');
        title = 'No readable barcode/QR in the photos and no cert number in the listing details.';
      }
      if (state === 'result') {
        nodes.push(makeMarketButton({
          itemId,
          epid: epidOfUrl(location.href),
          title: pageTitle,
          grader: entry && entry.c.length ? (entry.g || 'PSA') : (specGrader && specGrader.known) || hint || null,
          certs: entry && entry.c.length ? entry.c : [],
        }));
      }
      const belowCls = isItemBelow() ? ' psa-cf-item-below' : '';
      badge.className = cls ? `psa-cf-badge ${cls}${belowCls}` : `psa-cf-badge${belowCls}`;
      badge.title = title;
      badge.replaceChildren(...nodes.map((n) => (typeof n === 'string' ? document.createTextNode(n) : n)));
    };
    onRenderAllExtra = () => renderItemBadge();

    const runScan = async () => {
      renderItemBadge('scanning', null, '', '');
      try {
        // 1. Instant local checks (0 network requests): title and already-loaded listing DOM.
        const fromTitle = certsFromLabelledText(pageTitle, allowed);
        if (fromTitle.c.length) {
          const entry = { g: fromTitle.g, c: fromTitle.c, s: 'listing title', i: (cached && cached.i) || null, d: true, t: Date.now() };
          await saveItemCacheEntry(itemId, entry);
          renderItemBadge('result', entry, '', '');
          return;
        }
        const fromDoc = docFound || certsFromItemDoc(document, null, allowed, specGrader);
        docFound = null;
        if (fromDoc.c.length) {
          const entry = { g: fromDoc.g, c: fromDoc.c, s: 'listing details', i: (cached && cached.i) || null, d: true, t: Date.now() };
          await saveItemCacheEntry(itemId, entry);
          renderItemBadge('result', entry, '', '');
          return;
        }
        if (!known.length && !(specGrader && specGrader.known) && isExplicitlyUngraded(document)) {
          const entry = { g: null, c: [], s: null, i: (cached && cached.i) || null, d: true, t: Date.now() };
          await saveItemCacheEntry(itemId, entry);
          renderItemBadge('result', entry, '', '');
          return;
        }

        // 2. Scan the listing's own gallery photos.
        let galleryIds = galleryImageIds(document);
        if (!galleryIds.length) {
          await sleep(500);
          galleryIds = galleryImageIds(document);
        }
        const canSkipFirst = cached && isFresh(cached) && cached.i && (!known.length || known.every((id) => settings.graders[id]));
        const toScan = (canSkipFirst ? galleryIds.filter((id) => id !== cached.i) : galleryIds).slice(0, MAX_DEEP_PHOTOS + 1);
        let found = { g: null, c: [] };
        let source = null;
        let lastErr = null;
        for (let i = 0; i < toScan.length; i++) {
          if (toScan.length > 1) renderItemBadge('scanning', null, '', `${i + 1}/${toScan.length}`);
          try {
            const res = await scanPhoto(toScan[i], hint, allowed);
            if (res.c.length) {
              found = res;
              source = i === 0 && !canSkipFirst ? 'barcode in main photo' : 'another listing photo';
              break;
            }
          } catch (e) {
            lastErr = e;
            log('item photo scan failed', itemId, toScan[i], e);
          }
        }
        if (!found.c.length && lastErr && toScan.length === 1) throw lastErr;
        const entry = { g: found.g, c: found.c, s: source, i: galleryIds[0] || (cached && cached.i) || null, d: true, t: Date.now() };
        await saveItemCacheEntry(itemId, entry);
        renderItemBadge('result', entry, '', '');
      } catch (e) {
        warn('item page scan failed', itemId, e);
        renderItemBadge('error', null, e && e.message ? e.message : 'scan failed', '');
      }
    };

    badge.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target.closest('a, .psa-cf-mkt-btn')) return;
      e.preventDefault();
      if (itemState === 'error') runScan();
    });

    const cacheGraderConflict = !!(specGrader && specGrader.known && cached && cached.c.length && (cached.g || 'PSA') !== specGrader.known);
    if (cached && isFresh(cached) && !cacheGraderConflict && (cached.c.length > 0 || cached.d)) {
      renderItemBadge('result', cached);
      return;
    }
    await runScan();
  }

  function runCardLadderPage() {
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

  async function main() {
    if (/^app\.cardladder\.com$/i.test(location.hostname)) {
      runCardLadderPage();
      return;
    }
    if (/(?:^|\.)psacard\.com$/i.test(location.hostname)) {
      await runPsaCertPage();
      return;
    }
    if (/^\/itm\//.test(location.pathname)) {
      const m = location.pathname.match(ITEM_RE);
      await runItemPage(m ? m[1] : null);
      return;
    }
    await loadSettings();
    cache = loadCleanCache(await store.get('cache', {}));
    viewed = loadCleanViewed(await store.get('viewed', {}));
    injectCss();
    buildPanel();
    if (!IS_WATCHLIST) setupTouchReveal();
    setupViewedTracking();
    findCards();

    // Non-starving throttle: continuous DOM churn during scrolling won't delay card detection forever.
    let findTimer = null;
    const scheduleFindCards = () => {
      if (findTimer) return;
      findTimer = setTimeout(() => { findTimer = null; findCards(); }, 250);
    };

    new MutationObserver((muts) => {
      if (muts.every(isOwnMutation)) return;
      scheduleFindCards();
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-hidden', 'src', 'srcset', 'data-src', 'data-defer-load'],
    });

    // Passive scroll fallback catches cards whose IntersectionObserver was bypassed by hydration/layout shifts.
    let scrollTimer = null;
    const onScroll = () => {
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => { scrollTimer = null; scanVisibleIdle(); }, 250);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', flushCache);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushCache(); });

    warmDecoder(); // warm up the off-thread worker decoder while the first photos download
    window.__psaCertFinder = {
      get cache() { return cache; },
      settings: () => settings,
      status,
      recsById,
      _debug: { loadPhoto, findLabel, grab, getDecoder, getWorkerDecoder, certFromBarcode, cardImageIds, findCards },
    };
    log('started', { cards: recsById.size, mobile: MOBILE });
  }

  main().catch((e) => warn('failed to start', e));
})();
