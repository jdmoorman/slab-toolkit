// ==UserScript==
// @name         Slab Toolkit
// @namespace    https://github.com/jdmoorman/slab-toolkit
// @version      0.12.1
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
// @downloadURL  https://raw.githubusercontent.com/jdmoorman/slab-toolkit/main/slab-toolkit.user.js
// @updateURL    https://raw.githubusercontent.com/jdmoorman/slab-toolkit/main/slab-toolkit.user.js
// ==/UserScript==

/* global ZXingWASM, GM, GM_xmlhttpRequest, GM_getValue, GM_setValue */

(() => {
  'use strict';
  // src/config.js
  var ZXING_VERSION = "3.1.8";
  var ZXING_JS_URL = `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXING_VERSION}/dist/iife/reader/index.js`;
  var WASM_URL = `https://cdn.jsdelivr.net/npm/zxing-wasm@${ZXING_VERSION}/dist/reader/zxing_reader.wasm`;
  var WASM_SHA256 = "8451d7fe72f3d8e9ced56c7b6805e8bab88a0c218bfcd25c47c0a999e8188f3d";
  var STORE_PREFIX = "psaCertFinder.";
  var CACHE_MAX = 4e3;
  var VIEWED_MAX = 1e4;
  var NEG_TTL_MS = 7 * 24 * 3600 * 1e3;
  var MOBILE = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  var IS_WATCHLIST = typeof location !== "undefined" && /^\/(?:mye\/myebay\/(?:v2\/)?watchlist|myb\/WatchList)/i.test(location.pathname);
  var SCAN_CONCURRENCY = MOBILE ? 2 : 3;
  var DEEP_GAP_MS = 1500;
  var MAX_DEEP_PHOTOS = 5;
  var LOOKAHEAD_PX = 400;
  var IMG_TIMEOUT_MS = 15e3;
  var ITEM_TIMEOUT_MS = 2e4;
  var WASM_TIMEOUT_MS = 3e4;
  var WORKER_INIT_TIMEOUT_MS = 15e3;
  var WORKER_JOB_TIMEOUT_MS = 45e3;
  var MAX_NO_IMG_TRIES = 2;
  var ZX_OPTIONS = {
    formats: ["Code128", "ITF", "QRCode"],
    // PSA: Code128 (9-digit certs), ITF (older 8-digit), QR on slab backs
    tryHarder: true,
    tryRotate: false,
    tryInvert: false,
    tryDownscale: false,
    maxNumberOfSymbols: 8
  };
  var imgUrl = (id, ext = "webp") => `https://i.ebayimg.com/images/g/${id}/s-l1600.${ext}`;
  var log = (...a) => console.debug("[Slab Toolkit]", ...a);
  var warn = (...a) => console.warn("[Slab Toolkit]", ...a);
  var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  var GRADERS = [
    {
      id: "PSA",
      label: "PSA",
      defaultOn: true,
      titleRe: /\bPSA\b/i,
      certUrl: (c) => `https://www.psacard.com/cert/${c}/psa`
    },
    {
      id: "TAG",
      label: "TAG",
      defaultOn: false,
      titleRe: /\bTAG(?!\s+TEAM\b)(?:\s+POK[EÉ]MON)?\s*(?:10|[1-9](?:\.5)?|GEM|MINT|PRISTINE|GRADED|SLAB)\b/i,
      certUrl: (c) => `https://my.taggrading.com/card/${c}`
    },
    {
      id: "CGC",
      label: "CGC",
      defaultOn: false,
      titleRe: /\bCGC\b/i,
      certUrl: (c) => `https://www.cgccards.com/certlookup/${c}/`
    },
    {
      id: "ACE",
      label: "ACE",
      defaultOn: false,
      titleRe: /\bACE(?!\s+(?:SPEC|TRAINER)\b)(?:\s+(?:GRAD(?:ED|ING)|10|[1-9](?:\.5)?|GEM|MINT|PRISTINE|SLAB|NM|EX|LP)\b)|\bPOP\s*\d+\s+ACE\b/i,
      certUrl: (c) => `https://acegrading.com/cert/${c}`
    }
  ];
  var GRADER_MAP = Object.fromEntries(GRADERS.map((g) => [g.id, g]));
  var DEFAULT_GRADERS = Object.fromEntries(GRADERS.map((g) => [g.id, g.defaultOn]));
  var ALL_GRADERS = Object.fromEntries(GRADERS.map((g) => [g.id, true]));
  var DEFAULT_SETTINGS = {
    min: null,
    max: null,
    badgeScale: 1.5,
    borderPx: 0,
    englishOnly: false,
    dimViewed: false,
    centeringGuides: false,
    graders: { ...DEFAULT_GRADERS }
  };
  var PSA_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{7,9})\b/gi;
  var PSA_CERT_SPEC_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{7,10})\b/gi;
  var TAG_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*([A-Z]\d{7})\b/gi;
  var CGC_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{10,12})\b/gi;
  var CGC_CERT_SPEC_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{8,12})\b/gi;
  var ACE_CERT_LABEL_RE = /\bcert(?:ification)?\.?\s*(?:number|num\.?|no\.?|#)?\s*[:#]?\s*(\d{5,9})\b/gi;
  var PSA_CERT_URL_RE = /(?:^|psacard\.com\/)cert\/(\d{7,10})\b/i;
  var TAG_CERT_URL_RE = /taggrading\.com\/card\/([A-Z]\d{7})\b/i;
  var CGC_CERT_URL_RE = /cgc(?:cards|comics)\.com\/certlookup\/(\d{7,12})\b/i;
  var ACE_CERT_URL_RE = /acegrading\.com\/(?:cert|verify)\/(\d{5,9})\b/i;
  function parseBarcode(text, allowed) {
    if (!text) return null;
    const allowPsa = !allowed || allowed.PSA;
    const allowTag = !allowed || allowed.TAG;
    const allowCgc = !allowed || allowed.CGC;
    const allowAce = !allowed || allowed.ACE;
    if (allowTag) {
      const tagUrl = text.match(TAG_CERT_URL_RE);
      if (tagUrl) return { grader: "TAG", cert: tagUrl[1].toUpperCase() };
    }
    if (allowCgc) {
      const cgcUrl = text.match(CGC_CERT_URL_RE);
      if (cgcUrl) return { grader: "CGC", cert: cgcUrl[1] };
    }
    if (allowAce) {
      const aceUrl = text.match(ACE_CERT_URL_RE);
      if (aceUrl) return { grader: "ACE", cert: aceUrl[1] };
    }
    if (allowPsa) {
      const psaUrl = text.match(PSA_CERT_URL_RE);
      if (psaUrl) return { grader: "PSA", cert: psaUrl[1] };
    }
    const t = text.trim();
    if (allowCgc && /^\d{10,12}$/.test(t)) return { grader: "CGC", cert: t };
    if (allowAce && !allowPsa && !allowCgc && /^\d{5,9}$/.test(t)) return { grader: "ACE", cert: t };
    if (allowPsa && /^(?:[1-9]\d{8}|\d{7,8})$/.test(t)) return { grader: "PSA", cert: t };
    return null;
  }
  function certFromBarcode(text) {
    const r = parseBarcode(text, ALL_GRADERS);
    return r ? r.cert : null;
  }
  function certsFromLabelledText(text, allowed, explicitGrader = null) {
    const str = text || "";
    if (explicitGrader) {
      const out = /* @__PURE__ */ new Set();
      if (explicitGrader === "TAG") {
        for (const m of str.matchAll(TAG_CERT_LABEL_RE)) out.add(m[1].toUpperCase());
        for (const m of str.matchAll(new RegExp(TAG_CERT_URL_RE.source, "gi"))) out.add(m[1].toUpperCase());
      } else if (explicitGrader === "CGC") {
        for (const m of str.matchAll(new RegExp(CGC_CERT_URL_RE.source, "gi"))) out.add(m[1]);
        for (const m of str.matchAll(CGC_CERT_SPEC_RE)) out.add(m[1]);
      } else if (explicitGrader === "ACE") {
        for (const m of str.matchAll(new RegExp(ACE_CERT_URL_RE.source, "gi"))) out.add(m[1]);
        for (const m of str.matchAll(ACE_CERT_LABEL_RE)) out.add(m[1]);
      } else if (explicitGrader === "PSA") {
        for (const m of str.matchAll(new RegExp(PSA_CERT_URL_RE.source, "gi"))) out.add(m[1]);
        for (const m of str.matchAll(PSA_CERT_SPEC_RE)) out.add(m[1]);
      }
      return out.size ? { g: explicitGrader, c: [...out] } : { g: null, c: [] };
    }
    if (!allowed || allowed.TAG) {
      const out = /* @__PURE__ */ new Set();
      for (const m of str.matchAll(TAG_CERT_LABEL_RE)) out.add(m[1].toUpperCase());
      for (const m of str.matchAll(new RegExp(TAG_CERT_URL_RE.source, "gi"))) out.add(m[1].toUpperCase());
      if (out.size) return { g: "TAG", c: [...out] };
    }
    if (!allowed || allowed.CGC) {
      const out = /* @__PURE__ */ new Set();
      for (const m of str.matchAll(new RegExp(CGC_CERT_URL_RE.source, "gi"))) out.add(m[1]);
      const re = !allowed || !allowed.PSA ? CGC_CERT_SPEC_RE : CGC_CERT_LABEL_RE;
      for (const m of str.matchAll(re)) out.add(m[1]);
      if (out.size) return { g: "CGC", c: [...out] };
    }
    if (!allowed || allowed.ACE) {
      const out = /* @__PURE__ */ new Set();
      for (const m of str.matchAll(new RegExp(ACE_CERT_URL_RE.source, "gi"))) out.add(m[1]);
      if (!allowed || !allowed.PSA && !allowed.CGC) {
        for (const m of str.matchAll(ACE_CERT_LABEL_RE)) out.add(m[1]);
      }
      if (out.size) return { g: "ACE", c: [...out] };
    }
    if (!allowed || allowed.PSA) {
      const out = /* @__PURE__ */ new Set();
      for (const m of str.matchAll(new RegExp(PSA_CERT_URL_RE.source, "gi"))) out.add(m[1]);
      for (const m of str.matchAll(PSA_CERT_LABEL_RE)) out.add(m[1]);
      if (out.size) return { g: "PSA", c: [...out] };
    }
    return { g: null, c: [] };
  }
  var IMG_G_RE = /i\.ebayimg\.com\/(?:thumbs\/)?images\/g\/([A-Za-z0-9~_-]{6,})\/s-l\d+/g;
  var IMG_Z_RE = /i\.ebayimg\.com\/\d+\/s\/[A-Za-z0-9=_-]+\/z\/([A-Za-z0-9~_-]{6,})\//g;
  var HASH_G_RE = /[?&]hash=[^&#]*:g:([A-Za-z0-9~_-]{6,})(?:[&#]|$)/;
  function imageIdsIn(str) {
    const ids = [];
    for (const re of [IMG_G_RE, IMG_Z_RE]) {
      for (const m of (str || "").matchAll(re)) {
        if (!ids.includes(m[1])) ids.push(m[1]);
      }
    }
    return ids;
  }
  var NON_ENGLISH_RE = /\b(chinese|dutch|french|german|indonesian|italian|japanese|jpn|jp|korean|polish|portuguese|russian|spanish|thai)\b/i;
  var UNSUPPORTED_GRADER_RE = /\b(BGS|BECKETT|SGC|CSG|ARS|HGA|PCG)\b/i;
  function nonEnglishLang(title) {
    const m = (title || "").match(NON_ENGLISH_RE);
    if (!m) return null;
    const w = m[1].toLowerCase();
    return w === "jp" || w === "jpn" ? "Japanese" : w[0].toUpperCase() + w.slice(1);
  }
  function matchedKnownGraders(title) {
    if (!title) return [];
    return GRADERS.filter((g) => g.titleRe.test(title)).map((g) => g.id);
  }
  function parseCert(v) {
    const d = String(v || "").replace(/[^\d]/g, "");
    return d ? Number(d) : null;
  }
  function shortGraderName(name, id) {
    if (id === "275010" || /\bPSA\b|Professional\s+Sports\s+Authenticator/i.test(name || "")) return "PSA";
    if (id === "275015" || /\bCGC\b|Certified\s+Guaranty\s+Company/i.test(name || "")) return "CGC";
    if (id === "275013" || /\bBGS\b|Beckett/i.test(name || "")) return "BGS";
    if (id === "275012" || /\bSGC\b|Sportscard\s+Guaranty/i.test(name || "")) return "SGC";
    if (/\bTAG\b|Technical\s+Authentication/i.test(name || "")) return "TAG";
    if (/\bACE\b/i.test(name || "")) return "ACE";
    return (name || "").replace(/\s*\([^)]*\)/g, "").trim() || "Graded";
  }
  function fmtMoney(amount, currency = "USD") {
    const n = Number(amount);
    if (!Number.isFinite(n) || n <= 0) return "—";
    const cur = String(currency || "USD").toUpperCase();
    const rounded = Math.round(n);
    try {
      return new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: cur,
        currencyDisplay: "narrowSymbol",
        minimumFractionDigits: 0,
        maximumFractionDigits: 0
      }).format(rounded);
    } catch {
      return `$${rounded.toLocaleString("en-US")}`;
    }
  }
  function fmtSoldDate(iso) {
    if (!iso) return "";
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    const dt = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : new Date(iso);
    if (Number.isNaN(dt.getTime())) return String(iso);
    return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  }
  function cleanCardQuery(rawTitle, grader, grade) {
    let q = String(rawTitle || "").replace(/\b(?:PSA|CGC|BGS|SGC|TAG|ACE)\s*(?:10|[1-9](?:\.5)?)\b/gi, " ").replace(/\b(?:GEM\s*MINT|MINT|NM-?MT|EX-?MT|POP\s*\d+|CERT\s*#?\s*[A-Z]?\d+|ENGLISH|CARD|TCG|POK[EÉ]MON\s+TCG)\b/gi, " ").replace(/[^\w\s/-]/g, " ").replace(/\s+/g, " ").trim();
    if (grader && grade) q = `${q} ${grader} ${grade}`.trim();
    return q || String(rawTitle || "").trim();
  }
  function cardLadderCertGrader(rawGrader) {
    const g = String(rawGrader || "").trim().toUpperCase();
    if (g === "PSA") return "psa";
    if (g === "CGC" || g === "CSG") return "cgc";
    if (g === "BGS" || g === "BVG" || g === "BECKETT") return "beckett";
    if (g === "SGC") return "sgc";
    return null;
  }
  function isValidCardLadderCert(clGrader, cert) {
    if (!clGrader || !cert) return false;
    if (clGrader === "psa") return /^\d{8,9}$/.test(cert);
    if (clGrader === "cgc") return /^\d+$/.test(cert);
    if (clGrader === "beckett") return /^\d+$/.test(cert);
    if (clGrader === "sgc") return /^[\d-]+$/.test(cert) && /\d/.test(cert);
    return false;
  }
  function buildCardLadderTarget(ctx, ownGrader, clQuery) {
    const certs = Array.isArray(ctx && ctx.certs) ? ctx.certs : [];
    if (certs.length === 1) {
      const cert = String(certs[0] == null ? "" : certs[0]).trim();
      const slabGrader = ctx && ctx.grader || ownGrader || "PSA";
      const clCertGrader = cardLadderCertGrader(slabGrader);
      if (isValidCardLadderCert(clCertGrader, cert)) {
        return {
          mode: "cert",
          cert,
          grader: clCertGrader,
          displayGrader: String(slabGrader).trim().toUpperCase(),
          url: `https://app.cardladder.com/sales-history?cert=${encodeURIComponent(cert)}&grader=${clCertGrader}&psa_cf_profile=1`
        };
      }
    }
    const q = String(clQuery || "").trim();
    return {
      mode: "query",
      cert: null,
      grader: null,
      displayGrader: null,
      query: q,
      url: q ? `https://app.cardladder.com/sales-history?q=${encodeURIComponent(q)}` : "https://app.cardladder.com/sales-history"
    };
  }

  // src/network.js
  var hasGM4 = (fn) => typeof GM !== "undefined" && GM && typeof GM[fn] === "function";
  function httpError(status2, url) {
    const err = new Error(`HTTP ${status2} for ${url}`);
    err.httpStatus = status2;
    return err;
  }
  function gmRequest(url, responseType = "text", timeoutMs = IMG_TIMEOUT_MS) {
    const fn = hasGM4("xmlHttpRequest") ? GM.xmlHttpRequest : typeof GM_xmlhttpRequest === "function" ? GM_xmlhttpRequest : null;
    if (!fn) return Promise.reject(new Error("GM.xmlHttpRequest unavailable"));
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (ok, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        (ok ? resolve : reject)(val);
      };
      const guard = setTimeout(() => done(false, new Error(`timeout for ${url}`)), timeoutMs + 2e3);
      try {
        const ret = fn({
          method: "GET",
          url,
          responseType,
          timeout: timeoutMs,
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) {
              done(true, responseType === "text" ? res.responseText : res.response);
            } else {
              done(false, httpError(res.status, url));
            }
          },
          onerror: () => done(false, new Error(`network error for ${url}`)),
          ontimeout: () => done(false, new Error(`timeout for ${url}`)),
          onabort: () => done(false, new Error(`request aborted for ${url}`))
        });
        if (ret && typeof ret.catch === "function") ret.catch((e) => done(false, e));
      } catch (e) {
        done(false, e);
      }
    });
  }
  async function fetchWithTimeout(url, options = {}, timeoutMs = ITEM_TIMEOUT_MS) {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      return await fetch(url, ctrl ? { ...options, signal: ctrl.signal } : options);
    } catch (e) {
      if (e && e.name === "AbortError") throw new Error(`timeout for ${url}`);
      throw e;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  function toArrayBuffer(x) {
    if (!x) throw new Error("empty response");
    const u8 = ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x);
    return u8.slice().buffer;
  }
  async function sha256Hex(buf) {
    const cryptoObj = typeof globalThis !== "undefined" && globalThis.crypto;
    if (!(cryptoObj && cryptoObj.subtle)) return null;
    const h = await cryptoObj.subtle.digest("SHA-256", buf);
    return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  // src/storage.js
  var store = {
    async getRaw(key) {
      try {
        if (hasGM4("getValue")) return await GM.getValue(STORE_PREFIX + key);
        if (typeof GM_getValue === "function") return GM_getValue(STORE_PREFIX + key);
        return localStorage.getItem(STORE_PREFIX + key);
      } catch (e) {
        warn("storage read failed", e);
        return void 0;
      }
    },
    async get(key, fallback) {
      try {
        const v = await store.getRaw(key);
        if (v === void 0 || v === null) return fallback;
        return typeof v === "string" ? JSON.parse(v) : v;
      } catch (e) {
        warn("storage read failed", e);
        return fallback;
      }
    },
    async set(key, value) {
      const s = JSON.stringify(value);
      try {
        if (hasGM4("setValue")) await GM.setValue(STORE_PREFIX + key, s);
        else if (typeof GM_setValue === "function") GM_setValue(STORE_PREFIX + key, s);
        else localStorage.setItem(STORE_PREFIX + key, s);
      } catch (e) {
        warn("storage write failed", e);
      }
    }
  };
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("psa-cert-finder", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("kv");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("kv", mode);
        const req = fn(tx.objectStore("kv"));
        tx.oncomplete = () => {
          db.close();
          resolve(req && req.result);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error || new Error("idb aborted"));
        };
      };
    });
  }
  var idbGet = (k) => idb("readonly", (s) => s.get(k)).catch(() => null);
  var idbPut = (k, v) => idb("readwrite", (s) => s.put(v, k)).catch(() => null);
  var status = { decoder: "not loaded", deepPaused: false, notice: "" };
  var appState = {
    settings: {
      ...DEFAULT_SETTINGS,
      graders: { ...DEFAULT_GRADERS }
    },
    cache: {},
    // itemId -> { c: certs[], s: source, i: imgId, t: time, d: deepDone }
    viewed: {},
    // itemId -> timestamp
    onRenderAllExtra: null
  };
  var recsById = /* @__PURE__ */ new Map();
  var elToRec = /* @__PURE__ */ new WeakMap();
  var anchorToCard = /* @__PURE__ */ new WeakMap();
  var inflight = /* @__PURE__ */ new Map();
  var uiCallbacks = {
    render: () => {
    },
    updatePanel: () => {
    }
  };
  function setUiCallbacks(cbs) {
    if (cbs.render) uiCallbacks.render = cbs.render;
    if (cbs.updatePanel) uiCallbacks.updatePanel = cbs.updatePanel;
  }
  function notifyPanelUpdate() {
    uiCallbacks.updatePanel();
  }
  function notifyRenderRec(rec) {
    uiCallbacks.render(rec);
  }
  function makeQueue(concurrency, gapMs = 0) {
    const jobs = [];
    let running = 0;
    const pump = () => {
      while (running < concurrency && jobs.length) {
        const { job, resolve, reject } = jobs.shift();
        running++;
        Promise.resolve().then(job).then(resolve, reject).then(() => gapMs > 0 ? sleep(gapMs) : void 0).then(() => {
          running--;
          pump();
          notifyPanelUpdate();
        });
      }
    };
    return {
      push(job) {
        jobs.push({ job, resolve: () => {
        }, reject: (e) => warn("job failed", e) });
        pump();
      },
      run(job) {
        return new Promise((resolve, reject) => {
          jobs.push({ job, resolve, reject });
          pump();
        });
      },
      get size() {
        return jobs.length + running;
      }
    };
  }
  var scanQueue = makeQueue(SCAN_CONCURRENCY);
  var decodeQueue = makeQueue(1);
  var deepQueue = makeQueue(1, DEEP_GAP_MS);
  var CACHE_EVICT_SLACK = 200;
  var CACHE_SAVE_DEBOUNCE_MS = 4500;
  var VIEWED_SAVE_DEBOUNCE_MS = 1500;
  function loadCleanCache(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!v || typeof v !== "object" || !Array.isArray(v.c)) continue;
      if ((v.g || "PSA") === "PSA" && v.c.some((c) => /^\d{10,}$/.test(c))) continue;
      out[k] = v;
    }
    return out;
  }
  function loadCleanViewed(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
    return out;
  }
  async function loadSettings() {
    const savedSettings = await store.get("settings", {});
    if (savedSettings && typeof savedSettings === "object") {
      appState.settings = {
        ...DEFAULT_SETTINGS,
        ...appState.settings,
        ...savedSettings,
        centeringGuides: Boolean(savedSettings.centeringGuides),
        graders: {
          ...DEFAULT_GRADERS,
          ...savedSettings.graders && typeof savedSettings.graders === "object" ? savedSettings.graders : {}
        }
      };
      if (savedSettings.englishOnly == null && savedSettings.hideJapanese != null) {
        appState.settings.englishOnly = !!savedSettings.hideJapanese;
      }
    } else {
      appState.settings.centeringGuides = false;
    }
    return appState.settings;
  }
  function saveSettings(settings = appState.settings) {
    return store.set("settings", settings);
  }
  var saveTimer = null;
  var saveIdleId = null;
  var cacheDirty = false;
  function flushCache() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (saveIdleId != null && typeof cancelIdleCallback === "function") {
      cancelIdleCallback(saveIdleId);
      saveIdleId = null;
    }
    if (!cacheDirty) return;
    cacheDirty = false;
    const keys = Object.keys(appState.cache);
    if (keys.length > CACHE_MAX + CACHE_EVICT_SLACK) {
      keys.sort((a, b) => (appState.cache[a].t || 0) - (appState.cache[b].t || 0)).slice(0, keys.length - CACHE_MAX).forEach((k) => delete appState.cache[k]);
    }
    store.set("cache", appState.cache);
  }
  function saveCacheSoon() {
    cacheDirty = true;
    if (saveIdleId != null && typeof cancelIdleCallback === "function") {
      cancelIdleCallback(saveIdleId);
      saveIdleId = null;
    }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (typeof requestIdleCallback === "function") {
        saveIdleId = requestIdleCallback(() => {
          saveIdleId = null;
          flushCache();
        }, { timeout: 2e3 });
      } else {
        flushCache();
      }
    }, CACHE_SAVE_DEBOUNCE_MS);
  }
  async function saveItemCacheEntry(itemId, entry) {
    const latest = loadCleanCache(await store.get("cache", {}));
    Object.assign(appState.cache, latest, { [itemId]: entry });
    const keys = Object.keys(appState.cache);
    if (keys.length > CACHE_MAX + CACHE_EVICT_SLACK) {
      keys.sort((a, b) => (appState.cache[a].t || 0) - (appState.cache[b].t || 0)).slice(0, keys.length - CACHE_MAX).forEach((k) => delete appState.cache[k]);
    }
    await store.set("cache", appState.cache);
  }
  var pendingViewed = /* @__PURE__ */ new Map();
  var viewedTimer = null;
  var viewedIdleId = null;
  var viewedFlushing = false;
  var viewedUnloadWired = false;
  async function flushViewed() {
    if (viewedTimer) {
      clearTimeout(viewedTimer);
      viewedTimer = null;
    }
    if (viewedIdleId != null && typeof cancelIdleCallback === "function") {
      cancelIdleCallback(viewedIdleId);
      viewedIdleId = null;
    }
    if (!pendingViewed.size || viewedFlushing) return;
    viewedFlushing = true;
    const batch = new Map(pendingViewed);
    pendingViewed.clear();
    try {
      const latest = loadCleanViewed(await store.get("viewed", {}));
      Object.assign(appState.viewed, latest);
      for (const [id, ts] of batch) {
        if (!(appState.viewed[id] > ts)) appState.viewed[id] = ts;
      }
      for (const [id, ts] of pendingViewed) {
        if (!(appState.viewed[id] > ts)) appState.viewed[id] = ts;
      }
      const keys = Object.keys(appState.viewed);
      if (keys.length > VIEWED_MAX + CACHE_EVICT_SLACK) {
        keys.sort((a, b) => (appState.viewed[a] || 0) - (appState.viewed[b] || 0)).slice(0, keys.length - VIEWED_MAX).forEach((k) => delete appState.viewed[k]);
      }
      await store.set("viewed", appState.viewed);
    } finally {
      viewedFlushing = false;
      if (pendingViewed.size) flushViewed();
    }
  }
  function markViewed(itemId) {
    if (!itemId) return;
    const now = Date.now();
    appState.viewed[itemId] = now;
    pendingViewed.set(itemId, now);
    (recsById.get(itemId) || []).forEach(notifyRenderRec);
    if (!viewedUnloadWired && typeof window !== "undefined" && typeof document !== "undefined") {
      viewedUnloadWired = true;
      window.addEventListener("pagehide", () => {
        flushViewed();
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flushViewed();
      });
    }
    if (viewedIdleId != null && typeof cancelIdleCallback === "function") {
      cancelIdleCallback(viewedIdleId);
      viewedIdleId = null;
    }
    clearTimeout(viewedTimer);
    viewedTimer = setTimeout(() => {
      viewedTimer = null;
      if (typeof requestIdleCallback === "function") {
        viewedIdleId = requestIdleCallback(() => {
          viewedIdleId = null;
          flushViewed();
        }, { timeout: 1500 });
      } else {
        flushViewed();
      }
    }, VIEWED_SAVE_DEBOUNCE_MS);
  }
  function setResult(itemId, patch) {
    appState.cache[itemId] = { ...appState.cache[itemId] || { c: [] }, ...patch, t: Date.now() };
    saveCacheSoon();
    (recsById.get(itemId) || []).forEach((rec) => {
      rec.view = "result";
      rec.msg = "";
      notifyRenderRec(rec);
    });
    notifyPanelUpdate();
  }
  function setView(itemId, view, msg = "") {
    (recsById.get(itemId) || []).forEach((rec) => {
      rec.view = view;
      rec.msg = msg;
      notifyRenderRec(rec);
    });
    notifyPanelUpdate();
  }
  function inRange(cert, range = appState.settings) {
    const n = Number(cert);
    const { min, max } = range;
    if (min == null && max == null) return null;
    return (min == null || n >= min) && (max == null || n <= max);
  }
  function isFresh(entry, now = Date.now()) {
    if (!entry || !Array.isArray(entry.c)) return false;
    if ((entry.g === "PSA" || !entry.g) && entry.c.some((c) => /^0\d{8}$/.test(c))) return false;
    return entry.c.length > 0 || now - (entry.t || 0) < NEG_TTL_MS;
  }

  // src/ebay/dom.js
  function looksLikeBotCheck(res, html) {
    if (res.status === 403 || res.status === 429) return true;
    if (/splashui|captcha/i.test(res.url || "")) return true;
    const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || "";
    return /security measure|pardon our interruption|access denied|verify/i.test(title);
  }
  var ITEM_SPECIFICS_SEL = [
    '[data-testid="ux-layout-section-evo"]',
    ".ux-layout-section--features",
    ".ux-layout-section-evo__item",
    '[data-testid*="item-specifics"]',
    '[class*="item-specifics"]',
    "#viTabs_0_is",
    ".ux-labels-values"
  ].join(",");
  var ITEM_OWN_TEXT_SEL = [
    "h1.x-item-title__mainTitle",
    ".x-item-title",
    '[data-testid="d-item-description"]',
    ".d-item-description",
    ".x-item-description",
    "#desc_div"
  ].join(",");
  var EXCLUDED_ITEM_SECTIONS = 'script, style, noscript, a[href*="/itm/"], .similar-items, [class*="merch"], [data-testid*="merch"], [class*="recommendations"], [class*="feedback"], [data-testid*="feedback"], [class*="fdbk"]';
  function extractVisibleText(root) {
    if (!root) return "";
    const doc = root.ownerDocument || root;
    const parts = [];
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while (node = walker.nextNode()) {
      const parent = node.parentElement;
      if (parent && parent.closest(EXCLUDED_ITEM_SECTIONS)) continue;
      const t = node.nodeValue.trim();
      if (t) parts.push(t);
    }
    return parts.join(" ");
  }
  function parseProfessionalGrader(raw) {
    const s = (raw || "").trim();
    if (!s || /^(?:none|n\/?a|ungraded|no|not\s+graded|-+)$/i.test(s)) return null;
    if (/\bPSA\b|Professional\s+Sports\s+Authenticator/i.test(s)) return { known: "PSA", raw: s };
    if (/\bCGC\b|Certified\s+Guaranty\s+Company/i.test(s)) return { known: "CGC", raw: s };
    if (/\bTAG\b|Technical\s+Authentication/i.test(s)) return { known: "TAG", raw: s };
    if (/\bACE\b/i.test(s)) return { known: "ACE", raw: s };
    return { known: null, unsupported: s };
  }
  function graderFromItemDoc(doc, html = null) {
    const labels = doc.querySelectorAll(".ux-labels-values__labels, dt");
    for (const lbl of labels) {
      if (lbl.closest(EXCLUDED_ITEM_SECTIONS)) continue;
      if (!/^Professional\s+Grader:?$/i.test(extractVisibleText(lbl))) continue;
      const val = lbl.nextElementSibling || lbl.parentElement && lbl.parentElement.querySelector(".ux-labels-values__values, dd");
      if (!val) continue;
      const parsed = parseProfessionalGrader(extractVisibleText(val));
      if (parsed) return parsed;
    }
    const jsonSources = html != null ? [html] : [...doc.querySelectorAll("script")].map((s) => s.textContent || "").filter((t) => t.includes("Professional Grader"));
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
    const specText = specNodes.map(extractVisibleText).join(" ");
    return /\bGraded\s*:?\s*No\b/i.test(specText) && !/\bGraded\s*-\s*(?:PSA|TAG|CGC|ACE)\b/i.test(specText);
  }
  function certsFromItemDoc(doc, html = null, allowed = appState.settings.graders, specGrader = void 0) {
    const grader = specGrader === void 0 ? graderFromItemDoc(doc, html) : specGrader;
    if (grader && grader.unsupported) return { g: null, c: [] };
    const explicit = grader && grader.known ? grader.known : null;
    const effectiveAllowed = explicit ? { [explicit]: true } : allowed;
    const specNodes = [...doc.querySelectorAll(ITEM_SPECIFICS_SEL)];
    if (specNodes.length) {
      const specText = specNodes.map(extractVisibleText).join(" ");
      const fromSpecs = certsFromLabelledText(specText, effectiveAllowed, explicit);
      if (fromSpecs.c.length) return fromSpecs;
    }
    const jsonSources = html != null ? [html] : [...doc.querySelectorAll("script")].map((s) => s.textContent || "").filter((t) => t.includes("Certification Number"));
    const jsonCerts = (re, upper = false) => {
      const certs = /* @__PURE__ */ new Set();
      for (const src of jsonSources) {
        for (const m of src.matchAll(re)) certs.add(upper ? m[1].toUpperCase() : m[1]);
      }
      return [...certs];
    };
    if (effectiveAllowed.TAG) {
      const c = jsonCerts(/"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"([A-Z]\d{7})"/gi, true);
      if (c.length) return { g: "TAG", c };
    }
    if (effectiveAllowed.CGC) {
      const re = explicit === "CGC" || !effectiveAllowed.PSA ? /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{8,12})"/gi : /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{10,12})"/gi;
      const c = jsonCerts(re);
      if (c.length) return { g: "CGC", c };
    }
    if (effectiveAllowed.ACE && (explicit === "ACE" || !effectiveAllowed.PSA && !effectiveAllowed.CGC)) {
      const c = jsonCerts(/"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{5,9})"/gi);
      if (c.length) return { g: "ACE", c };
    }
    if (effectiveAllowed.PSA) {
      const re = explicit === "PSA" ? /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{7,10})"/gi : /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{7,9})"/gi;
      const c = jsonCerts(re);
      if (c.length) return { g: "PSA", c };
    }
    const ownNodes = [...doc.querySelectorAll(ITEM_OWN_TEXT_SEL)];
    if (ownNodes.length) {
      const ownText = ownNodes.map(extractVisibleText).join(" ");
      const fromOwn = certsFromLabelledText(ownText, effectiveAllowed, explicit);
      if (fromOwn.c.length) return fromOwn;
    }
    return { g: null, c: [] };
  }
  function galleryImageIds(doc) {
    const ids = [];
    const add = (list) => list.forEach((id) => {
      if (!ids.includes(id)) ids.push(id);
    });
    const gallerySel = [
      ".ux-image-carousel",
      ".ux-image-carousel-item",
      ".ux-image-filmstrip-carousel",
      ".ux-image-grid",
      '[class*="image-carousel"]',
      '[class*="picture-panel"]',
      "#PicturePanel",
      ".vi-image-gallery"
    ].join(",");
    const topLevel = [];
    for (const n of doc.querySelectorAll(gallerySel)) {
      if (!topLevel.some((anc) => anc.contains(n))) topLevel.push(n);
    }
    topLevel.forEach((n) => add(imageIdsIn(n.outerHTML)));
    doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
      try {
        const walk = (o) => {
          if (!o || typeof o !== "object") return;
          if (Array.isArray(o)) return o.forEach(walk);
          if (/Product/i.test(o["@type"] || "") && o.image) add(imageIdsIn(JSON.stringify(o.image)));
          Object.values(o).forEach((v) => typeof v === "object" && walk(v));
        };
        walk(JSON.parse(s.textContent));
      } catch {
      }
    });
    const og = doc.querySelector('meta[property="og:image"]');
    if (og) add(imageIdsIn(og.getAttribute("content")));
    return ids;
  }
  async function fetchItemPage(itemId) {
    const url = `https://www.ebay.com/itm/${itemId}`;
    const res = await fetchWithTimeout(url, { credentials: "include" }, ITEM_TIMEOUT_MS);
    const html = await res.text();
    if (looksLikeBotCheck(res, html)) {
      const e = new Error("eBay asked for a verification check");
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
  var ITEM_RE = /\/itm\/(?:[^/?#]*\/)?(\d{9,15})(?:[/?#]|$)/;
  var CARD_MARKER_SEL = ".s-card, .s-item, .su-item-card, .s-item-card, .m-item-3";
  var TITLE_SEL = '.s-card__title, .s-item__title, .su-item-card__title, .m-item-3-col__title, [role="heading"]';
  var MEDIA_SEL = ".su-card-container__media, .s-card__media-wrapper, .su-media-container, .s-item__image-section, .s-item__image, .m-item-3-col__column--image, .m-item-3-col__column--imageResize";
  var ITEM_MEDIA_SEL = [
    ".ux-image-carousel-container",
    ".ux-image-grid-container",
    ".ux-image-carousel",
    "#PicturePanel",
    ".vi-image-gallery",
    '[class*="picture-panel"]',
    '[class*="image-carousel"]'
  ].join(",");
  function itemIdOf(a) {
    const m = (a.getAttribute("href") || "").match(ITEM_RE);
    return m ? m[1] : null;
  }
  function epidOfUrl(href) {
    const m = (href || "").match(/[?&]epid=(\d{5,15})(?:[&#]|$)/i);
    return m ? m[1] : null;
  }
  function singleItemId(elNode, itemId) {
    const ids = /* @__PURE__ */ new Set();
    for (const a of elNode.querySelectorAll('a[href*="/itm/"]')) {
      const id = itemIdOf(a);
      if (id) {
        ids.add(id);
        if (ids.size > 1) return false;
      }
    }
    return ids.size === 1 && ids.has(itemId);
  }
  function cardImageIds(card) {
    const ids = [];
    const add = (id) => {
      if (id && !ids.includes(id)) ids.push(id);
    };
    for (const node of card.querySelectorAll("img, source")) {
      for (const attr of node.attributes) imageIdsIn(attr.value).forEach(add);
    }
    for (const a of card.querySelectorAll('a[href*="/itm/"]')) {
      const m = (a.getAttribute("href") || "").match(HASH_G_RE);
      if (m) add(m[1]);
    }
    return ids;
  }
  function cardFor(a, itemId) {
    const byId = a.closest("[data-listingid]");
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
      if (cur.tagName === "LI" || cur.matches("[data-listingid]")) best = cur;
    }
    return best;
  }
  function isNearViewport(node, vw, vh) {
    const r = node.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const h = vh === void 0 ? window.innerHeight || document.documentElement.clientHeight || 0 : vh;
    const w = vw === void 0 ? window.innerWidth || document.documentElement.clientWidth || 0 : vw;
    return r.bottom >= -LOOKAHEAD_PX && r.top <= h + LOOKAHEAD_PX && r.right >= 0 && r.left <= w;
  }
  function findItemMediaHost() {
    for (const sel of ITEM_MEDIA_SEL.split(",")) {
      const node = document.querySelector(sel.trim());
      if (node) return node;
    }
    const img = document.querySelector('img[src*="ebayimg.com/images/g/"]');
    return img && img.parentElement ? img.parentElement : null;
  }
  function isOurNode(n) {
    return n && n.nodeType === 1 && (n.matches(".psa-cf-badge, #psa-cf-panel, #psa-cf-fab, #psa-cf-mkt-pop") || !!n.closest(".psa-cf-badge, #psa-cf-panel, #psa-cf-fab, #psa-cf-mkt-pop"));
  }
  function isOwnMutation(m) {
    if (isOurNode(m.target)) return true;
    return m.type === "childList" && m.addedNodes.length > 0 && m.removedNodes.length === 0 && [...m.addedNodes].every(isOurNode);
  }
  function allowedGradersFor(title, graders = appState.settings.graders, isWatchlist = IS_WATCHLIST) {
    const known = matchedKnownGraders(title);
    if (isWatchlist) {
      return known.length ? Object.fromEntries(known.map((id) => [id, true])) : ALL_GRADERS;
    }
    const matchedEnabled = known.filter((id) => graders[id]);
    return matchedEnabled.length ? Object.fromEntries(matchedEnabled.map((id) => [id, true])) : graders;
  }
  function excludedGrader(title, graders = appState.settings.graders, isWatchlist = IS_WATCHLIST) {
    const known = matchedKnownGraders(title);
    if (isWatchlist) {
      if (known.length) return null;
      const m2 = (title || "").match(UNSUPPORTED_GRADER_RE);
      return m2 ? m2[1].toUpperCase() : null;
    }
    if (!GRADERS.some((g) => graders[g.id])) return "Off";
    if (known.length) {
      return known.some((id) => graders[id]) ? null : known[0];
    }
    const m = (title || "").match(UNSUPPORTED_GRADER_RE);
    return m ? m[1].toUpperCase() : null;
  }
  function hintGrader(title, graders = appState.settings.graders, isWatchlist = IS_WATCHLIST) {
    const allowed = allowedGradersFor(title, graders, isWatchlist);
    const known = matchedKnownGraders(title).filter((id) => allowed[id]);
    return known.length === 1 ? known[0] : null;
  }

  // src/ui/dom.js
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null) continue;
        if (k === "className") node.className = v;
        else if (k === "dataset") Object.assign(node.dataset, v);
        else if (k in node && k !== "list" && k !== "type") node[k] = v;
        else node.setAttribute(k, String(v));
      }
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      node.append(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
    }
    return node;
  }
  function svgEl(tag, attrs, ...children) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    }
    for (const c of children) if (c) node.append(c);
    return node;
  }
  function makeDollarIcon() {
    return svgEl(
      "svg",
      { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.4", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
      svgEl("path", { d: "M12 2v20" }),
      svgEl("path", { d: "M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" })
    );
  }
  function makeLadderIcon() {
    return svgEl(
      "svg",
      { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
      svgEl("path", { d: "M7 3v18" }),
      svgEl("path", { d: "M17 3v18" }),
      svgEl("path", { d: "M7 7h10" }),
      svgEl("path", { d: "M7 12h10" }),
      svgEl("path", { d: "M7 17h10" })
    );
  }
  function makeExternalLinkIcon() {
    return svgEl(
      "svg",
      { class: "psa-cf-ext-icon", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
      svgEl("path", { d: "M15 3h6v6" }),
      svgEl("path", { d: "M10 14 21 3" }),
      svgEl("path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" })
    );
  }
  var CSS = `
.psa-cf-badge{display:block!important;position:absolute!important;top:6px!important;left:6px!important;right:auto!important;bottom:auto!important;
  width:auto!important;height:auto!important;z-index:10;max-width:calc(100% - 12px);box-sizing:border-box;
  font:600 calc(12px * var(--psa-cf-scale, 1.5))/1.25 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
  padding:calc(4px * var(--psa-cf-scale, 1.5)) calc(7px * var(--psa-cf-scale, 1.5));border-radius:calc(6px * var(--psa-cf-scale, 1.5));
  color:#fff;background:rgba(0,0,0,.55);box-shadow:0 1px 3px rgba(0,0,0,.3);pointer-events:auto;cursor:default;
  white-space:normal;word-break:break-word;letter-spacing:.1px}
.psa-cf-badge[hidden]{display:none!important}
.psa-cf-badge a{color:inherit;text-decoration:underline;text-underline-offset:2px}
.psa-cf-badge a .psa-cf-ext-icon{display:inline-block;width:.82em;height:.82em;vertical-align:-.1em;margin-left:.22em;opacity:.9}
.psa-cf-mkt-btn,.psa-cf-badge a.psa-cf-cl-btn,a.psa-cf-cl-btn{display:inline-flex;align-items:center;justify-content:center;vertical-align:middle;margin-left:5px;padding:0;box-sizing:border-box;
  width:1.35em;height:1.35em;border-radius:999px;border:1px solid rgba(255,255,255,.45);background:rgba(255,255,255,.16);
  color:inherit;text-decoration:none;cursor:pointer;line-height:1;flex-shrink:0;transition:background .12s ease,border-color .12s ease}
.psa-cf-mkt-btn:hover,.psa-cf-mkt-btn[aria-expanded="true"],.psa-cf-badge a.psa-cf-cl-btn:hover,a.psa-cf-cl-btn:hover{background:rgba(255,255,255,.32);border-color:rgba(255,255,255,.85)}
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
#psa-cf-cl-lb{position:fixed;inset:0;z-index:2147483644;display:flex;flex-direction:column;background:rgba(9,12,16,.92);
  backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);color:#f0f6fc;
  font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;box-sizing:border-box}
#psa-cf-cl-lb[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;
  background:rgba(15,18,22,.9);border-bottom:1px solid rgba(255,255,255,.14);flex:0 0 auto;z-index:2}
#psa-cf-cl-lb .psa-cf-cl-lb-title-wrap{min-width:0;display:flex;flex-direction:column;gap:2px}
#psa-cf-cl-lb .psa-cf-cl-lb-title{font-size:14.5px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#psa-cf-cl-lb .psa-cf-cl-lb-sub{font-size:12px;color:#9da7b3;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
#psa-cf-cl-lb .psa-cf-cl-lb-tabs{display:inline-flex;align-items:center;gap:4px;padding:3px;border-radius:9px;
  background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14);flex-shrink:0}
#psa-cf-cl-lb .psa-cf-cl-lb-tab{border:0;background:transparent;color:#c9d1d9;font:600 12.5px/1.2 inherit;
  padding:5px 12px;border-radius:6px;cursor:pointer;transition:background .12s ease,color .12s ease}
#psa-cf-cl-lb .psa-cf-cl-lb-tab[aria-selected="true"]{background:#34be8b;color:#081611;font-weight:700}
#psa-cf-cl-lb .psa-cf-cl-lb-tab:hover:not([aria-selected="true"]){background:rgba(255,255,255,.1);color:#fff}
#psa-cf-cl-lb .psa-cf-cl-lb-close{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;
  border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.08);color:#f0f6fc;font-size:18px;line-height:1;cursor:pointer;flex-shrink:0}
#psa-cf-cl-lb .psa-cf-cl-lb-close:hover{background:rgba(255,255,255,.18)}
#psa-cf-cl-lb .psa-cf-cl-lb-stage{position:relative;flex:1 1 0;min-height:0;display:flex;align-items:center;justify-content:center;
  padding:14px 16px;box-sizing:border-box;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none}
#psa-cf-cl-lb .psa-cf-cl-lb-media{position:relative;display:inline-block;line-height:0;max-width:100%;max-height:100%;
  transform-origin:center center;will-change:transform;touch-action:none}
#psa-cf-cl-lb .psa-cf-cl-lb-media[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-media[data-zoomed="1"]{cursor:grab}
#psa-cf-cl-lb .psa-cf-cl-lb-media[data-panning="1"]{cursor:grabbing}
#psa-cf-cl-lb .psa-cf-cl-lb-img{max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;display:block;
  user-select:none;-webkit-user-select:none;border-radius:6px;box-shadow:0 12px 40px rgba(0,0,0,.55)}
#psa-cf-cl-lb .psa-cf-cl-lb-media[data-fitted="1"] > .psa-cf-cl-lb-img{width:100%;height:100%;max-width:none;max-height:none;object-fit:fill}
#psa-cf-cl-lb .psa-cf-cl-lb-img[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-media > .psa-cf-cl-lb-svg{position:absolute;inset:0;left:0;top:0;width:100%;height:100%;z-index:2}
#psa-cf-cl-lb .psa-cf-cl-lb-zoom-btn{font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;padding:4px 9px;border-radius:999px;
  border:1px solid rgba(52,190,139,.55);background:rgba(52,190,139,.18);color:#6ee7b7;cursor:pointer;line-height:1.2}
#psa-cf-cl-lb .psa-cf-cl-lb-zoom-btn:hover{background:rgba(52,190,139,.28)}
#psa-cf-cl-lb .psa-cf-cl-lb-zoom-btn[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-status{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);padding:10px 16px;
  border-radius:10px;background:rgba(15,18,22,.88);border:1px solid rgba(255,255,255,.16);color:#e6edf3;
  font-size:13.5px;font-weight:600;text-align:center;max-width:calc(100% - 32px)}
#psa-cf-cl-lb .psa-cf-cl-lb-status[hidden]{display:none!important}
#psa-cf-cl-lb .psa-cf-cl-lb-note{font-size:11.5px;color:#fcd34d;font-weight:600;white-space:nowrap}
#psa-cf-cl-lb .psa-cf-lb-hud{position:static;left:auto;bottom:auto;transform:none;z-index:2;
  flex:0 0 auto;align-self:center;width:fit-content;max-width:calc(100% - 24px);
  margin:0 12px calc(12px + env(safe-area-inset-bottom, 0px))}
#psa-cf-cl-lb .psa-cf-lb-hud[hidden],#psa-cf-cl-lb .psa-cf-lb-hud [hidden]{display:none!important}
@media (max-width: 640px){
  #psa-cf-cl-lb .psa-cf-cl-lb-head{padding:8px 10px;gap:8px;flex-wrap:wrap}
  #psa-cf-cl-lb .psa-cf-cl-lb-stage{padding:10px 8px}
  #psa-cf-cl-lb .psa-cf-lb-hud{max-width:calc(100% - 16px);margin:0 8px calc(8px + env(safe-area-inset-bottom, 0px));padding:7px 10px;gap:8px}
}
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
.psa-cf-card-match{outline:var(--psa-cf-border, 0px) solid #1a7f37!important;outline-offset:calc(-1 * var(--psa-cf-border, 0px));border-radius:10px}
.psa-cf-card-nomatch{opacity:.28;filter:grayscale(65%);transition:opacity .15s ease,filter .15s ease}
@media (hover: hover) and (pointer: fine){.psa-cf-card-nomatch:hover{opacity:.75;filter:grayscale(15%)}}
.psa-cf-card-nomatch.psa-cf-reveal{opacity:.75;filter:grayscale(15%)}
.psa-cf-card-norange{outline:var(--psa-cf-border, 0px) solid #0969da!important;outline-offset:calc(-1 * var(--psa-cf-border, 0px));border-radius:10px}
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
#psa-cf-panel .psa-cf-row[hidden]{display:none}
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
    if (document.getElementById("psa-cf-style")) return;
    const style = document.createElement("style");
    style.id = "psa-cf-style";
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  // src/image/kernels.js
  function createImageKernels(drawRegion) {
    const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([16909060]).buffer)[0] === 4;
    const GRAY_PACK32 = new Uint32Array(256);
    for (let i = 0; i < 256; i++) GRAY_PACK32[i] = (4278190080 | i << 16 | i << 8 | i) >>> 0;
    function grab2(src, r, scale, sharp = false) {
      let w = Math.max(1, Math.round(r.w * scale));
      let h = Math.max(1, Math.round(r.h * scale));
      const maxPx = 6e6;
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
        return lanczosGray2(drawRegion(src, sx, sy, sw, sh, sw, sh, false), w, h);
      }
      return drawRegion(src, r.x, r.y, r.w, r.h, w, h, true);
    }
    function lanczosGray2(img, w, h) {
      const { width: sw, height: sh, data } = img;
      const gray = new Float32Array(sw * sh);
      for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
        gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
      }
      const kernel = (x) => {
        if (x === 0) return 1;
        if (x <= -3 || x >= 3) return 0;
        const px = Math.PI * x;
        return 3 * Math.sin(px) * Math.sin(px / 3) / (px * px);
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
            tmp[dstRow + x] = 0 + gray[gi] * hWts[wo] + gray[gi + 1] * hWts[wo + 1] + gray[gi + 2] * hWts[wo + 2] + gray[gi + 3] * hWts[wo + 3] + gray[gi + 4] * hWts[wo + 4] + gray[gi + 5] * hWts[wo + 5];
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
    function findLabel2(src, W, H) {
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
    const INV_GAMMA_LUTS = /* @__PURE__ */ new Map();
    function invGamma2(imgData, exp) {
      let entry = INV_GAMMA_LUTS.get(exp);
      if (!entry) {
        const lut2 = new Uint8Array(256);
        const lut322 = new Uint32Array(256);
        for (let i = 0; i < 256; i++) {
          const v = Math.round((1 - (i / 255) ** exp) * 255);
          lut2[i] = v;
          lut322[i] = GRAY_PACK32[v];
        }
        entry = { lut: lut2, lut32: lut322 };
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
          for (let p = 0; p < n; p++) d32[p] = lut32[s32[p] & 255];
        } else {
          for (let p = 0, i = 0; p < n; p++, i += 4) {
            d32[p] = lut32[src[i] * 77 + src[i + 1] * 150 + src[i + 2] * 29 >> 8];
          }
        }
      } else {
        const dst = out.data;
        for (let i = 0; i < src.length; i += 4) {
          const luma = imgData._isGray ? src[i] : src[i] * 77 + src[i + 1] * 150 + src[i + 2] * 29 >> 8;
          const v = lut[luma];
          dst[i] = dst[i + 1] = dst[i + 2] = v;
          dst[i + 3] = 255;
        }
      }
      out._isGray = true;
      return out;
    }
    function unsharp2(imgData, amount = 1.5) {
      const { width: w, height: h, data: s } = imgData;
      const n = w * h;
      const g = new Uint8Array(n);
      if (imgData._isGray) {
        if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
          const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
          for (let i = 0; i < n; i++) g[i] = s32[i] & 255;
        } else {
          for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = s[j];
        }
      } else {
        for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = s[j] * 77 + s[j + 1] * 150 + s[j + 2] * 29 >> 8;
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
            const blur = (g[ymW] + 2 * g[ymW] + g[ymW + xp] + 2 * cur + 4 * cur + 2 * g[yW + xp] + g[ypW] + 2 * g[ypW] + g[ypW + xp]) * 0.0625;
            let v = Math.round(cur + amount * (cur - blur));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            d32[yW] = GRAY_PACK32[v];
          }
          for (let x = 1; x < wm1; x++) {
            const cur = g[yW + x];
            const blur = (g[ymW + x - 1] + 2 * g[ymW + x] + g[ymW + x + 1] + 2 * g[yW + x - 1] + 4 * cur + 2 * g[yW + x + 1] + g[ypW + x - 1] + 2 * g[ypW + x] + g[ypW + x + 1]) * 0.0625;
            let v = Math.round(cur + amount * (cur - blur));
            if (v < 0) v = 0;
            else if (v > 255) v = 255;
            d32[yW + x] = GRAY_PACK32[v];
          }
          if (wm1 > 0) {
            const xm = wm1 - 1;
            const cur = g[yW + wm1];
            const blur = (g[ymW + xm] + 2 * g[ymW + wm1] + g[ymW + wm1] + 2 * g[yW + xm] + 4 * cur + 2 * cur + g[ypW + xm] + 2 * g[ypW + wm1] + g[ypW + wm1]) * 0.0625;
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
            const blur = (g[ymW + xm] + 2 * g[ymW + x] + g[ymW + xp] + 2 * g[yW + xm] + 4 * g[idx] + 2 * g[yW + xp] + g[ypW + xm] + 2 * g[ypW + x] + g[ypW + xp]) * 0.0625;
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
    function redChannel2(imgData) {
      const { width: w, height: h, data: s } = imgData;
      const out = new ImageData(w, h);
      if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
        const n = w * h;
        const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
        const d32 = new Uint32Array(out.data.buffer);
        for (let p = 0; p < n; p++) d32[p] = GRAY_PACK32[s32[p] & 255];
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
    function unsharp1D2(imgData, amount = 2, useRed = false, vRad = 1) {
      const { width: w, height: h, data: s } = imgData;
      const n = w * h;
      const g = new Uint8Array(n);
      if (useRed || imgData._isGray) {
        if (IS_LITTLE_ENDIAN && (s.byteOffset & 3) === 0 && (s.byteLength & 3) === 0) {
          const s32 = new Uint32Array(s.buffer, s.byteOffset, n);
          for (let i = 0; i < n; i++) g[i] = s32[i] & 255;
        } else {
          for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = s[j];
        }
      } else {
        for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = s[j] * 77 + s[j + 1] * 150 + s[j + 2] * 29 >> 8;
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
    function cgcQuietZoneCrop2(topImg) {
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
          const lum = s[i] * 77 + s[i + 1] * 150 + s[i + 2] * 29 >> 8;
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
    return {
      grab: grab2,
      lanczosGray: lanczosGray2,
      findLabel: findLabel2,
      invGamma: invGamma2,
      unsharp: unsharp2,
      redChannel: redChannel2,
      unsharp1D: unsharp1D2,
      cgcQuietZoneCrop: cgcQuietZoneCrop2
    };
  }
  var pureKernels = createImageKernels(() => {
    throw new Error("drawRegion is required for grab/findLabel");
  });
  var {
    lanczosGray,
    invGamma,
    unsharp,
    redChannel,
    unsharp1D,
    cgcQuietZoneCrop
  } = pureKernels;

  // src/barcode/pipeline.js
  function createScanPipelineRaw(env) {
    const { drawRegion, yieldDecode: yieldStep, parseBarcode: parseCode, createKernels } = env;
    const {
      grab: grab2,
      lanczosGray: lanczosGray2,
      findLabel: findLabel2,
      invGamma: invGamma2,
      unsharp: unsharp2,
      redChannel: redChannel2,
      unsharp1D: unsharp1D2,
      cgcQuietZoneCrop: cgcQuietZoneCrop2
    } = createKernels(drawRegion);
    async function scanCgcBarcode(dec, src, W, H) {
      const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.42) };
      const topLeft = { x: 0, y: 0, w: Math.round(W * 0.72), h: Math.round(H * 0.42) };
      const base = { formats: ["Code128", "QRCode"], tryRotate: false, tryInvert: false, tryDownscale: false };
      const qrOpts = { formats: ["QRCode"], tryRotate: true, tryInvert: true, tryDownscale: true };
      const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { CGC: true })).filter(Boolean).map((r) => r.cert))];
      const topImg = grab2(src, top, 1, false);
      for (const extra of [base, { ...base, binarizer: "FixedThreshold" }]) {
        const certs = extract(await dec.read(topImg, extra));
        if (certs.length) return certs;
      }
      await yieldStep();
      const topSharp = unsharp1D2(topImg, 1.5, false, 1);
      for (const extra of [base, { ...base, binarizer: "FixedThreshold" }]) {
        const certs = extract(await dec.read(topSharp, extra));
        if (certs.length) return certs;
      }
      await yieldStep();
      for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
        const certs = extract(await dec.read(topImg, { ...qrOpts, binarizer }));
        if (certs.length) return certs;
      }
      await yieldStep();
      const qz = cgcQuietZoneCrop2(topImg);
      if (qz) {
        for (const extra of [base, { ...base, binarizer: "FixedThreshold" }]) {
          const certs = extract(await dec.read(qz, extra));
          if (certs.length) return certs;
        }
        await yieldStep();
        let dw = qz.width * 2;
        let dh = qz.height * 2;
        if (dw * dh > 6e6) {
          const k = Math.sqrt(6e6 / (dw * dh));
          dw = Math.round(dw * k);
          dh = Math.round(dh * k);
        }
        const qz2x = lanczosGray2(qz, dw, dh);
        for (const getImg of [() => qz2x, () => unsharp1D2(qz2x, 2, false, 3)]) {
          const imgData = getImg();
          for (const extra of [base, { ...base, binarizer: "FixedThreshold" }]) {
            const certs = extract(await dec.read(imgData, extra));
            if (certs.length) return certs;
          }
          await yieldStep();
        }
      }
      const tl2x = grab2(src, topLeft, 2, true);
      for (const extra of [base, { ...base, binarizer: "FixedThreshold" }]) {
        const certs = extract(await dec.read(tl2x, extra));
        if (certs.length) return certs;
      }
      await yieldStep();
      const top2x = grab2(src, top, 2, true);
      for (const getImg of [() => top2x, () => unsharp2(top2x, 1.5)]) {
        const imgData = getImg();
        for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
          const certs = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
          if (certs.length) return certs;
        }
        await yieldStep();
      }
      const fullData = grab2(src, { x: 0, y: 0, w: W, h: H }, 1, false);
      return extract(await dec.read(fullData, { ...base, tryRotate: true, tryInvert: true, tryDownscale: true }));
    }
    async function scanAceBarcode(dec, src, W, H) {
      const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.42) };
      const topLeft = { x: 0, y: 0, w: Math.round(W * 0.72), h: Math.round(H * 0.45) };
      const base = { formats: ["Code39", "QRCode"], tryRotate: false, tryInvert: false, tryDownscale: false };
      const qrOpts = { formats: ["QRCode"], tryRotate: true, tryInvert: true, tryDownscale: true };
      const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { ACE: true })).filter(Boolean).map((r) => r.cert))];
      const topImg = grab2(src, top, 1, false);
      for (const extra of [base, { ...base, binarizer: "FixedThreshold" }]) {
        const certs = extract(await dec.read(topImg, extra));
        if (certs.length) return certs;
      }
      await yieldStep();
      const topSharp = unsharp1D2(topImg, 1.5, false, 1);
      for (const extra of [base, { ...base, binarizer: "FixedThreshold" }]) {
        const certs = extract(await dec.read(topSharp, extra));
        if (certs.length) return certs;
      }
      await yieldStep();
      const tl1x = grab2(src, topLeft, 1, false);
      for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
        const certs = extract(await dec.read(tl1x, { ...qrOpts, binarizer }));
        if (certs.length) return certs;
      }
      await yieldStep();
      const tl2x = grab2(src, topLeft, 2, true);
      for (const getImg of [() => tl2x, () => unsharp1D2(tl2x, 2, false, 1), () => unsharp1D2(tl2x, 5, false, 1), () => unsharp1D2(tl2x, 2, false, 3)]) {
        const imgData = getImg();
        for (const extra of [base, { ...base, binarizer: "FixedThreshold" }]) {
          const certs = extract(await dec.read(imgData, extra));
          if (certs.length) return certs;
        }
        await yieldStep();
      }
      for (const getImg of [() => tl2x, () => unsharp2(tl2x, 1.5)]) {
        const imgData = getImg();
        for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
          const certs = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
          if (certs.length) return certs;
        }
        await yieldStep();
      }
      const fullData = grab2(src, { x: 0, y: 0, w: W, h: H }, 1, false);
      return extract(await dec.read(fullData, { ...base, tryRotate: true, tryInvert: true, tryDownscale: true }));
    }
    async function scanTagQr(dec, src, W, H) {
      const topRight = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.45) };
      const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.45) };
      const base = { formats: ["QRCode"], tryRotate: true, tryDownscale: true };
      const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { TAG: true })).filter(Boolean).map((r) => r.cert))];
      const nativeData = grab2(src, topRight, 1, false);
      for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
        const certs = extract(await dec.read(nativeData, { ...base, tryInvert: true, binarizer }));
        if (certs.length) return certs;
      }
      await yieldStep();
      for (const [region, scales] of [[topRight, [2, 3]], [top, [2, 3]]]) {
        for (const scale of scales) {
          const imgData = grab2(src, region, scale, true);
          for (const exp of [2.2, 3.2, 4.5]) {
            const certs = extract(await dec.read(invGamma2(imgData, exp), { ...base, tryInvert: false, binarizer: "LocalAverage" }));
            if (certs.length) return certs;
          }
          if (scale === 2) {
            for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
              const certs = extract(await dec.read(imgData, { ...base, tryInvert: true, binarizer }));
              if (certs.length) return certs;
            }
          }
          await yieldStep();
        }
      }
      const topRightTall = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.55) };
      for (const scale of [2, 3]) {
        const sharpData = unsharp2(grab2(src, topRightTall, scale, true), 1.5);
        for (const exp of [2.2, 3.2]) {
          const certs = extract(await dec.read(invGamma2(sharpData, exp), { ...base, tryInvert: false, binarizer: "LocalAverage" }));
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
          labelCache = findLabel2(src, W, H);
        }
        return labelCache;
      };
      const extract = (texts) => {
        const psa = [...new Set(texts.map((t) => parseCode(t, { PSA: true })).filter(Boolean).map((r) => r.cert))];
        if (psa.length) return { g: "PSA", c: psa };
        for (const t of texts) {
          const other = parseCode(t, { TAG: true, CGC: true, ACE: true });
          if (!other) continue;
          if (other.grader === "CGC" && /^\d{10,12}$/.test(t.trim()) && getLabel()) continue;
          const allOther = [...new Set(texts.map((x) => parseCode(x, { [other.grader]: true })).filter(Boolean).map((r) => r.cert))];
          if (allOther.length) return { g: other.grader, c: allOther };
        }
        return null;
      };
      const readDetailed = async (imgData, extra) => typeof dec.readDetailed === "function" ? dec.readDetailed(imgData, extra) : (await dec.read(imgData, extra)).map((text) => ({ text, format: "", lineCount: 10, position: null }));
      const readAndExtract = async (imgData, region, scale = 1, extra = void 0) => {
        const syms = await readDetailed(imgData, extra);
        if (!syms.length) return null;
        const qrPsa = [...new Set(
          syms.filter((r) => r.format === "QRCode").map((r) => parseCode(r.text, { PSA: true })).filter(Boolean).map((r) => r.cert)
        )];
        if (qrPsa.length) return { g: "PSA", c: qrPsa };
        const oneD = syms.filter((r) => r.format !== "QRCode" && /^\d{7,9}$/.test((r.text || "").trim()));
        if (oneD.length && scale < 2 && region) {
          const parsedValid = [...new Set(oneD.map((r) => parseCode(r.text, { PSA: true })).filter(Boolean).map((r) => r.cert))];
          const minW = Math.min(...oneD.map((r) => r.position ? Math.abs(r.position.topRight.x - r.position.topLeft.x) : 999));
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
                const upImg = grab2(src, { x: bx0, y: by0, w: bw, h: bh }, upScale, true);
                const votes = /* @__PURE__ */ new Map();
                for (const bin of ["LocalAverage", "FixedThreshold"]) {
                  const vSyms = await readDetailed(upImg, { binarizer: bin });
                  for (const vr of vSyms) {
                    const p = parseCode(vr.text, { PSA: true });
                    if (p) votes.set(p.cert, (votes.get(p.cert) || 0) + (vr.lineCount || 1));
                  }
                }
                if (votes.size) {
                  const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
                  return { g: "PSA", c: [best] };
                }
                if (maxLC < 3) return null;
              }
            }
          }
        }
        return extract(syms.map((r) => r.text));
      };
      const topColor = grab2(src, top, 1, false);
      for (const getImg of [() => topColor, () => redChannel2(topColor), () => unsharp1D2(topColor, 1.5, true)]) {
        const hit = await readAndExtract(getImg(), top, 1);
        if (hit) return hit;
        await yieldStep();
      }
      const topRight = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.45) };
      const qrOpts = { formats: ["QRCode"], tryRotate: true, tryInvert: true, tryDownscale: true };
      const label = getLabel();
      if (label) {
        const label1x = grab2(src, label, 1, false);
        for (const extra of [void 0, { binarizer: "FixedThreshold" }]) {
          const hit = await readAndExtract(label1x, label, 1, extra);
          if (hit) return hit;
        }
        await yieldStep();
        const label2x = grab2(src, label, 2, true);
        for (const getImg of [() => label2x, () => unsharp1D2(label2x, 1.5)]) {
          const imgData = getImg();
          for (const extra of [void 0, { binarizer: "FixedThreshold" }]) {
            const hit = await readAndExtract(imgData, label, 2, extra);
            if (hit) return hit;
          }
          await yieldStep();
        }
      } else {
        const qr1x = grab2(src, topRight, 1, false);
        for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
          const hit = extract(await dec.read(qr1x, { ...qrOpts, binarizer }));
          if (hit) return hit;
        }
        await yieldStep();
      }
      {
        const hit = await readAndExtract(unsharp1D2(topColor, 3, true), top, 1);
        if (hit) return hit;
        await yieldStep();
      }
      for (const scale of [1.5, 1.25]) {
        const hit = await readAndExtract(grab2(src, top, scale, true), top, scale);
        if (hit) return hit;
        await yieldStep();
      }
      if (label) {
        const sharp3x = unsharp1D2(grab2(src, label, 3, true), 3);
        for (const extra of [void 0, { binarizer: "FixedThreshold" }]) {
          const hit = await readAndExtract(sharp3x, label, 3, extra);
          if (hit) return hit;
        }
        await yieldStep();
      } else {
        const qr2x = grab2(src, topRight, 2, true);
        for (const getImg of [() => qr2x, () => unsharp2(qr2x, 1.5)]) {
          const imgData = getImg();
          for (const binarizer of ["LocalAverage", "GlobalHistogram"]) {
            const hit = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
            if (hit) return hit;
          }
          await yieldStep();
        }
      }
      const fullData = grab2(src, full, 1.5, false);
      for (const extra of [
        { tryRotate: true, tryDownscale: true, tryInvert: true },
        { tryRotate: true, tryDownscale: true, binarizer: "FixedThreshold" }
      ]) {
        const hit = await readAndExtract(fullData, full, 1.5, extra);
        if (hit) return hit;
      }
      return null;
    }
    async function runGraderOrder(dec, src, W, H, order) {
      for (const g of order) {
        if (g === "PSA") {
          const hit = await scanPsaBarcode(dec, src, W, H);
          if (hit && hit.c.length) return hit;
          continue;
        }
        const certs = g === "TAG" ? await scanTagQr(dec, src, W, H) : g === "CGC" ? await scanCgcBarcode(dec, src, W, H) : await scanAceBarcode(dec, src, W, H);
        if (certs.length) return { g, c: certs };
      }
      return { g: null, c: [] };
    }
    return {
      grab: grab2,
      lanczosGray: lanczosGray2,
      findLabel: findLabel2,
      invGamma: invGamma2,
      unsharp: unsharp2,
      redChannel: redChannel2,
      unsharp1D: unsharp1D2,
      cgcQuietZoneCrop: cgcQuietZoneCrop2,
      scanCgcBarcode,
      scanAceBarcode,
      scanTagQr,
      scanPsaBarcode,
      runGraderOrder
    };
  }
  function createScanPipeline(env) {
    return createScanPipelineRaw({ createKernels: createImageKernels, ...env });
  }

  // src/barcode/worker.js
  async function loadWasm() {
    const key = `zxing_reader_${ZXING_VERSION}`;
    const cached = await idbGet(key);
    if (cached && cached.byteLength > 1e5) return toArrayBuffer(cached);
    let buf;
    try {
      buf = toArrayBuffer(await gmRequest(WASM_URL, "arraybuffer", WASM_TIMEOUT_MS));
    } catch (e) {
      log("GM download of decoder failed, trying fetch()", e);
      const res = await fetchWithTimeout(WASM_URL, {}, WASM_TIMEOUT_MS);
      if (!res.ok) throw new Error(`decoder download failed: HTTP ${res.status}`);
      buf = await res.arrayBuffer();
    }
    const hex = await sha256Hex(buf);
    if (hex && hex !== WASM_SHA256) throw new Error("decoder download was corrupted (checksum mismatch)");
    idbPut(key, buf);
    return buf;
  }
  async function loadZxingJs() {
    const key = `zxing_reader_js_${ZXING_VERSION}`;
    const cached = await idbGet(key);
    if (typeof cached === "string" && cached.length > 1e4 && cached.includes("ZXingWASM")) return cached;
    let code;
    try {
      code = await gmRequest(ZXING_JS_URL, "text", WASM_TIMEOUT_MS);
    } catch (e) {
      log("GM download of decoder JS failed, trying fetch()", e);
      const res = await fetchWithTimeout(ZXING_JS_URL, {}, WASM_TIMEOUT_MS);
      if (!res.ok) throw new Error(`decoder JS download failed: HTTP ${res.status}`);
      code = await res.text();
    }
    if (typeof code !== "string" || code.length <= 1e4 || !code.includes("ZXingWASM")) {
      throw new Error("decoder JS download was invalid");
    }
    idbPut(key, code);
    return code;
  }
  var decoderPromise = null;
  function getDecoder() {
    if (decoderPromise) return decoderPromise;
    decoderPromise = (async () => {
      let zxErr = null;
      if (typeof ZXingWASM !== "undefined") {
        try {
          status.decoder = "loading…";
          notifyPanelUpdate();
          const wasmBinary = await loadWasm();
          await ZXingWASM.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
          status.decoder = "ready (zxing)";
          notifyPanelUpdate();
          return {
            read: async (imageData, extra) => {
              const res = await ZXingWASM.readBarcodes(imageData, { ...ZX_OPTIONS, ...extra });
              return res.map((r) => r.text);
            },
            readDetailed: async (imageData, extra) => {
              const res = await ZXingWASM.readBarcodes(imageData, { ...ZX_OPTIONS, ...extra });
              return res.map((r) => ({
                text: r.text,
                format: r.format || "",
                lineCount: r.lineCount || 0,
                position: r.position || null
              }));
            }
          };
        } catch (e) {
          zxErr = e;
          warn("zxing failed to initialise", e);
        }
      } else {
        zxErr = new Error("zxing library did not load (@require)");
      }
      if (typeof window !== "undefined" && "BarcodeDetector" in window) {
        try {
          const supported = await window.BarcodeDetector.getSupportedFormats();
          const formats = ["code_128", "itf", "qr_code"].filter((f) => supported.includes(f));
          if (formats.length) {
            const det = new window.BarcodeDetector({ formats });
            status.decoder = `ready (built-in; zxing failed: ${zxErr && zxErr.message})`;
            notifyPanelUpdate();
            return {
              read: async (imageData) => (await det.detect(imageData)).map((b) => b.rawValue),
              readDetailed: async (imageData) => (await det.detect(imageData)).map((b) => {
                const bb = b.boundingBox;
                return {
                  text: b.rawValue,
                  format: b.format === "qr_code" ? "QRCode" : b.format || "",
                  lineCount: 10,
                  position: bb ? {
                    topLeft: { x: bb.x, y: bb.y },
                    topRight: { x: bb.x + bb.width, y: bb.y },
                    bottomRight: { x: bb.x + bb.width, y: bb.y + bb.height },
                    bottomLeft: { x: bb.x, y: bb.y + bb.height }
                  } : null
                };
              })
            };
          }
        } catch (e) {
          warn("built-in BarcodeDetector failed", e);
        }
      }
      status.decoder = `FAILED: ${zxErr && zxErr.message}`;
      notifyPanelUpdate();
      decoderPromise = null;
      throw zxErr || new Error("no barcode decoder available");
    })();
    return decoderPromise;
  }
  var work = null;
  var wctx = null;
  var activeScans = 0;
  function getWorkCanvas() {
    if (!work) {
      work = document.createElement("canvas");
      wctx = work.getContext("2d", { willReadFrequently: true });
    }
    return { work, wctx };
  }
  function releaseWorkCanvas() {
    if (activeScans === 0 && work) {
      work.width = 0;
      work.height = 0;
    }
  }
  function loadImg(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      const timer = setTimeout(() => {
        img.src = "";
        reject(new Error("image load timed out"));
      }, IMG_TIMEOUT_MS);
      img.onload = () => {
        clearTimeout(timer);
        resolve(img);
      };
      img.onerror = () => {
        clearTimeout(timer);
        reject(new Error("image failed to load"));
      };
      img.src = url;
    });
  }
  var readableOrigins = /* @__PURE__ */ new Set();
  function originOf(url) {
    try {
      return new URL(url, typeof location !== "undefined" ? location.href : void 0).origin;
    } catch {
      return "";
    }
  }
  function canReadPixels(src, url) {
    const origin = url ? originOf(url) : "";
    if (origin && readableOrigins.has(origin) && (src.naturalWidth || src.width) > 0) return true;
    try {
      const { work: c, wctx: ctx } = getWorkCanvas();
      c.width = c.height = 1;
      ctx.drawImage(src, 0, 0, 1, 1);
      ctx.getImageData(0, 0, 1, 1);
      if (origin) readableOrigins.add(origin);
      return true;
    } catch {
      return false;
    }
  }
  async function decodePhotoBlob(buf) {
    const blob = new Blob([buf]);
    if (typeof createImageBitmap === "function") {
      const bmp = await createImageBitmap(blob);
      return { src: bmp, w: bmp.width, h: bmp.height, isBitmap: true, release: () => bmp.close && bmp.close() };
    }
    const blobUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImg(blobUrl);
      return { src: img, w: img.naturalWidth, h: img.naturalHeight, isBitmap: false, release: () => {
        img.src = "";
        URL.revokeObjectURL(blobUrl);
      } };
    } catch (e) {
      URL.revokeObjectURL(blobUrl);
      throw e;
    }
  }
  async function loadPhoto(imgId) {
    const webpUrl = imgUrl(imgId, "webp");
    try {
      const img = await loadImg(webpUrl);
      if (typeof createImageBitmap === "function") {
        try {
          const bmp = await createImageBitmap(img);
          img.src = "";
          if (canReadPixels(bmp, webpUrl)) {
            return { src: bmp, w: bmp.width, h: bmp.height, isBitmap: true, release: () => bmp.close && bmp.close() };
          }
          if (bmp.close) bmp.close();
        } catch {
        }
      }
      if (img.src && canReadPixels(img, webpUrl)) {
        return { src: img, w: img.naturalWidth, h: img.naturalHeight, isBitmap: false, release: () => {
          img.src = "";
        } };
      }
      img.src = "";
    } catch (e) {
      log("plain image load failed, falling back to GM request", imgId, e);
    }
    try {
      const buf = toArrayBuffer(await gmRequest(webpUrl, "arraybuffer", IMG_TIMEOUT_MS));
      return await decodePhotoBlob(buf);
    } catch (e) {
      if (e && e.httpStatus === 404) {
        const jpgUrl = imgUrl(imgId, "jpg");
        try {
          const buf = toArrayBuffer(await gmRequest(jpgUrl, "arraybuffer", IMG_TIMEOUT_MS));
          return await decodePhotoBlob(buf);
        } catch {
          throw e;
        }
      }
      throw e;
    }
  }
  var lastScrollAt = 0;
  var SCROLL_YIELD_WINDOW_MS = 180;
  var SCROLL_PAUSE_MS = 32;
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("scroll", () => {
      lastScrollAt = Date.now();
    }, { passive: true });
  }
  function yieldDecode() {
    if (lastScrollAt > 0 && Date.now() - lastScrollAt < SCROLL_YIELD_WINDOW_MS) {
      if (typeof requestAnimationFrame === "function") {
        return new Promise((r) => requestAnimationFrame(() => setTimeout(r, SCROLL_PAUSE_MS)));
      }
      return sleep(SCROLL_PAUSE_MS);
    }
    if (typeof scheduler !== "undefined" && scheduler && typeof scheduler.yield === "function") {
      return scheduler.yield();
    }
    return sleep(0);
  }
  function drawRegionMainThread(src, sx, sy, sw, sh, dw, dh, smooth) {
    const { work: c, wctx: ctx } = getWorkCanvas();
    c.width = dw;
    c.height = dh;
    if (smooth) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
    }
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
    return ctx.getImageData(0, 0, dw, dh);
  }
  var mainPipeline = createScanPipeline({
    drawRegion: drawRegionMainThread,
    yieldDecode,
    parseBarcode
  });
  var {
    grab,
    findLabel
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
  function buildWorkerScript(zxingJsCode) {
    const workerMain = (createPipelineFn, createKernelsFn, parseBarcodeFn) => {
      let owork = null;
      let owctx = null;
      let hasOffscreen2d = false;
      try {
        if (typeof OffscreenCanvas === "function") {
          owork = new OffscreenCanvas(1, 1);
          owctx = owork.getContext("2d", { willReadFrequently: true });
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
          owctx.imageSmoothingQuality = "high";
        }
        owctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
        return owctx.getImageData(0, 0, dw, dh);
      }
      const pipeline = createPipelineFn({
        drawRegion: drawRegionWorker,
        yieldDecode: () => Promise.resolve(),
        parseBarcode: parseBarcodeFn,
        createKernels: createKernelsFn
      });
      let dec = null;
      let jobChain = Promise.resolve();
      self.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === "init") {
          (async () => {
            const zx = typeof ZXingWASM !== "undefined" && ZXingWASM || self.ZXingWASM;
            if (!zx || typeof zx.prepareZXingModule !== "function") {
              throw new Error("ZXingWASM unavailable in worker");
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
                  format: r.format || "",
                  lineCount: r.lineCount || 0,
                  position: r.position || null
                }));
              }
            };
            self.postMessage({ type: "ready", offscreen2d: hasOffscreen2d });
          })().catch((err) => {
            self.postMessage({ type: "initError", message: err && err.message || String(err) });
          });
          return;
        }
        if (msg.type === "scan") {
          jobChain = jobChain.then(async () => {
            try {
              if (!dec) throw new Error("worker decoder not initialized");
              const src = msg.bmp || { _rgba: true, width: msg.w, height: msg.h, data: new Uint8ClampedArray(msg.rgba) };
              const res = await pipeline.runGraderOrder(dec, src, msg.w, msg.h, msg.order || []);
              self.postMessage({ type: "result", id: msg.id, res });
            } catch (err) {
              self.postMessage({ type: "error", id: msg.id, message: err && err.message || String(err) });
            } finally {
              if (msg.bmp && typeof msg.bmp.close === "function") {
                try {
                  msg.bmp.close();
                } catch {
                }
              }
              if (owork) {
                owork.width = 0;
                owork.height = 0;
              }
            }
          });
        }
      };
    };
    const preamble = [
      `const PSA_CERT_URL_RE = new RegExp(${JSON.stringify(PSA_CERT_URL_RE.source)}, 'i');`,
      `const TAG_CERT_URL_RE = new RegExp(${JSON.stringify(TAG_CERT_URL_RE.source)}, 'i');`,
      `const CGC_CERT_URL_RE = new RegExp(${JSON.stringify(CGC_CERT_URL_RE.source)}, 'i');`,
      `const ACE_CERT_URL_RE = new RegExp(${JSON.stringify(ACE_CERT_URL_RE.source)}, 'i');`,
      `const __parseBarcode = (${parseBarcode.toString()});`,
      `const __createImageKernels = (${createImageKernels.toString()});`,
      `const __createScanPipeline = (${createScanPipelineRaw.toString()});`
    ].join("\n");
    return `${zxingJsCode}
;(() => {
${preamble}
;(${workerMain.toString()})(__createScanPipeline, __createImageKernels, __parseBarcode);
})();
`;
  }
  var workerPromise = null;
  var workerDisabled = false;
  var activeWorker = null;
  var workerCleanupWired = false;
  function teardownWorker(reason) {
    if (activeWorker) {
      try {
        activeWorker.terminate();
      } catch {
      }
      activeWorker = null;
    }
    if (reason) log("decode worker disabled, using main-thread fallback:", reason);
  }
  function getWorkerDecoder() {
    if (workerDisabled) return Promise.resolve(null);
    if (workerPromise) return workerPromise;
    if (typeof Worker !== "function" || typeof Blob !== "function" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      workerDisabled = true;
      return Promise.resolve(null);
    }
    workerPromise = (async () => {
      let worker = null;
      let blobUrl = null;
      try {
        status.decoder = "loading…";
        notifyPanelUpdate();
        const [zxingJsCode, wasmBinary] = await Promise.all([loadZxingJs(), loadWasm()]);
        const script = buildWorkerScript(zxingJsCode);
        blobUrl = URL.createObjectURL(new Blob([script], { type: "application/javascript" }));
        worker = new Worker(blobUrl);
        URL.revokeObjectURL(blobUrl);
        blobUrl = null;
        const caps = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("worker init timed out")), WORKER_INIT_TIMEOUT_MS);
          const onMsg = (ev) => {
            const d = ev.data;
            if (!d) return;
            if (d.type === "ready") {
              clearTimeout(timer);
              worker.removeEventListener("message", onMsg);
              worker.removeEventListener("error", onErr);
              resolve({ offscreen2d: !!d.offscreen2d });
            } else if (d.type === "initError") {
              clearTimeout(timer);
              worker.removeEventListener("message", onMsg);
              worker.removeEventListener("error", onErr);
              reject(new Error(d.message || "worker init error"));
            }
          };
          const onErr = (ev) => {
            clearTimeout(timer);
            worker.removeEventListener("message", onMsg);
            worker.removeEventListener("error", onErr);
            reject(new Error(ev && ev.message || "worker error during init"));
          };
          worker.addEventListener("message", onMsg);
          worker.addEventListener("error", onErr);
          const wasmCopy = wasmBinary.slice(0);
          worker.postMessage({ type: "init", wasmBinary: wasmCopy, zxOptions: ZX_OPTIONS }, [wasmCopy]);
        });
        activeWorker = worker;
        if (!workerCleanupWired && typeof window !== "undefined" && typeof window.addEventListener === "function") {
          workerCleanupWired = true;
          window.addEventListener("pagehide", () => teardownWorker());
        }
        let nextId = 1;
        const pending = /* @__PURE__ */ new Map();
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
        worker.addEventListener("message", (ev) => {
          const d = ev.data;
          if (!d || d.id == null) return;
          const entry = pending.get(d.id);
          if (!entry) return;
          pending.delete(d.id);
          clearTimeout(entry.timer);
          if (d.type === "result") entry.resolve(d.res);
          else entry.reject(new Error(d.message || "worker scan error"));
        });
        worker.addEventListener("error", (ev) => failAll(ev && ev.message || "worker crashed"));
        worker.addEventListener("messageerror", () => failAll("worker messageerror"));
        status.decoder = "ready (zxing worker)";
        notifyPanelUpdate();
        return {
          caps,
          scan(photo, order) {
            if (workerDisabled || !activeWorker) {
              const err = new Error("worker unavailable");
              err._workerFatal = true;
              return Promise.reject(err);
            }
            const id = nextId++;
            return new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                failAll("worker scan timed out");
              }, WORKER_JOB_TIMEOUT_MS);
              pending.set(id, { resolve, reject, timer });
              try {
                if (caps.offscreen2d && photo.isBitmap) {
                  photo.transferred = true;
                  worker.postMessage({ type: "scan", id, bmp: photo.src, w: photo.w, h: photo.h, order }, [photo.src]);
                } else {
                  const { work: c, wctx: ctx } = getWorkCanvas();
                  c.width = photo.w;
                  c.height = photo.h;
                  ctx.drawImage(photo.src, 0, 0, photo.w, photo.h);
                  const raw = ctx.getImageData(0, 0, photo.w, photo.h);
                  if (activeScans === 0) {
                    c.width = 0;
                    c.height = 0;
                  }
                  const buf = raw.data.buffer;
                  worker.postMessage({ type: "scan", id, rgba: buf, w: photo.w, h: photo.h, order }, [buf]);
                }
              } catch (e) {
                photo.transferred = false;
                failAll(e && e.message || "worker postMessage failed");
              }
            });
          }
        };
      } catch (e) {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        if (worker) {
          try {
            worker.terminate();
          } catch {
          }
        }
        workerDisabled = true;
        workerPromise = Promise.resolve(null);
        log("decode worker unavailable, falling back to main thread", e);
        return null;
      }
    })();
    return workerPromise;
  }
  function warmDecoder() {
    getWorkerDecoder().then((wc) => {
      if (!wc) return getDecoder();
    }).catch(() => getDecoder().catch(() => {
    }));
  }
  async function scanPhoto(imgId, hintGrader2 = null, allowed = appState.settings.graders) {
    const order = [];
    if (hintGrader2 && allowed[hintGrader2]) order.push(hintGrader2);
    for (const g of GRADERS) {
      if (allowed[g.id] && !order.includes(g.id)) order.push(g.id);
    }
    if (!order.length) return { g: null, c: [] };
    const [workerClient, photo] = await Promise.all([
      getWorkerDecoder().catch(() => null),
      loadPhoto(imgId)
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
          warn("worker scan failed, falling back to main thread", e);
          if (photo.transferred) {
            releasePhoto();
            const dec2 = await getDecoder();
            const retryPhoto = await loadPhoto(imgId);
            try {
              return await decodeQueue.run(() => decodePhotoMainThread(dec2, retryPhoto, order));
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

  // src/market/api.js
  var marketCache = /* @__PURE__ */ new Map();
  var PSA_GRADER_ID = "275010";
  var PSA_GRADE_IDS = { 10: "275020", 9: "275022", 8: "275024" };
  var wcsApolloSrt = null;
  var wcsApolloSrtPromise = null;
  var OTHER_GRADE_SALES_QUERY = `query getItemDataWithListingId($includeInfo: Boolean = false, $includeItemGradePriceGuidance: Boolean = false, $includeItemGradeRecommendations: Boolean = false, $includeItemGradeMetricsTrends: Boolean = false, $includeItemGradeListings: Boolean = false, $includeOtherGradePriceGuidance: Boolean = false, $includeOtherGradeRecommendations: Boolean = false, $includeOtherGradeMetricsTrends: Boolean = false, $includeOtherGradeListings: Boolean = false, $includeUngradedCondition: Boolean = false, $includeMarketplaceListings: Boolean = false, $listingInput: ListingV2ByIdInput!, $upgInput: TradingCardViewItemGuidanceInput!, $marketplaceListingInput: PriceGuidanceMarketplaceListingsInput!, $priceGuidanceListingsInput: PriceGuidanceListingsInput!, $suggestedPriceType: SuggestedPriceType = MEDIAN_PRICE, $tradingCardPriceGuidanceGraderFilter: TradingCardPriceGuidanceGraderFilter!) {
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
  function parseMoneyField(field) {
    const obj = field && (field.converted || field.original || field);
    if (!obj || typeof obj !== "object") return null;
    const raw = obj.amount != null ? obj.amount : obj.value;
    if (raw == null || raw === "") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? { amount: n, currency: obj.currency || "USD" } : null;
  }
  function parseSoldListings(rows) {
    return (Array.isArray(rows) ? rows : []).map((row) => {
      if (!row) return null;
      const pp = row.proofPoint || {};
      const p = parseMoneyField(row.price);
      const sh = parseMoneyField(row.shippingCost);
      const mskuProd = pp.mskuDetails && pp.mskuDetails.recommendedTradingCardProduct;
      const rawImg = pp.image && pp.image.url || mskuProd && Array.isArray(mskuProd.imageUrls) && mskuProd.imageUrls[0] || "";
      const imgUrl2 = typeof rawImg === "string" && /^https:\/\//i.test(rawImg) ? rawImg : null;
      const aspects = Array.isArray(pp.aspects) ? pp.aspects.filter((a) => a && a.displayName && Array.isArray(a.aspectValues) && a.aspectValues.length).map((a) => ({ name: String(a.displayName).trim(), value: a.aspectValues.join(", ").trim() })) : [];
      return {
        listingId: pp.listingId || null,
        title: pp.title || mskuProd && mskuProd.title || "",
        imageUrl: imgUrl2,
        soldDate: row.soldDate || "",
        price: p ? p.amount : null,
        currency: p && p.currency || sh && sh.currency || "USD",
        shipping: sh ? sh.amount : 0,
        format: pp.listingFormat || (Number(pp.bidCount || 0) > 0 ? "AUCTION" : ""),
        bestOffer: !!pp.bestOffer,
        bidCount: Number(pp.bidCount || 0),
        quantity: Number(pp.quantity || 1),
        aspects
      };
    }).filter((s) => s && (s.price != null || s.soldDate)).sort((a, b) => String(b.soldDate).localeCompare(String(a.soldDate)));
  }
  function parseMarketPayload(json) {
    const listing = json && json.data && json.data.listingV2ById && json.data.listingV2ById.listing;
    if (!listing) return null;
    const item0 = Array.isArray(listing.items) ? listing.items[0] : null;
    const epid = listing.sellerProduct && listing.sellerProduct.epid && listing.sellerProduct.epid.id || item0 && item0.autoTagProduct && item0.autoTagProduct.id || null;
    const categoryId = listing.category && listing.category.primaryCategory && listing.category.primaryCategory.id || "183454";
    const conditionId = listing.itemCondition && listing.itemCondition.id || "2750";
    const title = listing.sellerProduct && listing.sellerProduct.title || "";
    let ownGrader = null;
    let ownGrade = null;
    const descs = listing.itemCondition && listing.itemCondition.itemConditionDescriptors || [];
    for (const d of descs) {
      const cid = d && d.conditionDescriptor && d.conditionDescriptor.id;
      const val = Array.isArray(d && d.conditionDescriptorValues) ? d.conditionDescriptorValues[0] : null;
      if (!val) continue;
      if (cid === "27501") ownGrader = shortGraderName(val.displayName, val.id);
      if (cid === "27502") ownGrade = String(val.displayName || "").trim();
    }
    const tc = item0 && item0.itemCollectiblePriceGuidance && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem;
    const extractGuidance = (pg) => {
      if (!pg) return null;
      const rec = pg.recommendations || {};
      const sug = rec.fixedPrice && rec.fixedPrice.suggestedPrice && rec.fixedPrice.suggestedPrice.original || rec.auction && rec.auction.suggestedPrice && rec.auction.suggestedPrice.original || null;
      const rng = rec.soldPriceRange || {};
      const min = rng.minPrice && rng.minPrice.original;
      const max = rng.maxPrice && rng.maxPrice.original;
      const meta = pg.meta || {};
      const count = Number(meta.totalTransactions || meta.totalUnitSold || 0);
      if (!sug && !count) return null;
      return {
        amount: sug ? Number(sug.amount) : null,
        currency: sug && sug.currency || min && min.currency || "USD",
        min: min ? Number(min.amount) : null,
        max: max ? Number(max.amount) : null,
        count,
        windowDays: Number(meta.dateWindowAppliedInDays || 90)
      };
    };
    const ownPg = tc && tc.priceGuidance;
    const ownGuidance = extractGuidance(ownPg);
    const recentSales = parseSoldListings(ownPg && ownPg.listings);
    const raw = extractGuidance(tc && tc.priceGuidanceByUngradedCondition);
    const byGrader = (tc && tc.priceGuidanceByGradingCompany || []).map((g) => ({
      grader: shortGraderName(g.grader && g.grader.displayName, g.grader && g.grader.id),
      graderId: g.grader && g.grader.id || null,
      grades: (g.grades || []).map((gr) => {
        const stats = extractGuidance(gr.priceGuidance);
        if (!stats) return null;
        return {
          grade: String(gr.grade && gr.grade.displayName || "").trim(),
          gradeId: gr.grade && gr.grade.id || null,
          ...stats
        };
      }).filter(Boolean)
    })).filter((g) => g.grades.length);
    return { epid, categoryId, conditionId, title, ownGrader, ownGrade, ownGuidance, recentSales, raw, byGrader };
  }
  function parsePopPayload(json) {
    const entry = json && Array.isArray(json.input) ? json.input[0] : null;
    if (!entry) return null;
    const specTitle = entry.specificationProperty && entry.specificationProperty.description || "";
    const psa = (entry.populationReports || []).find((r) => r && r.professionalGrader === "PSA");
    if (!psa) return specTitle ? { specTitle, byGrade: null, total: null, updatedAt: null } : null;
    const d = psa.populationReportDetail || {};
    const byGrade = {
      10: d.grade10,
      9: d.grade9,
      8: d.grade8,
      7: d.grade7,
      6: d.grade6,
      5: d.grade5,
      4: d.grade4,
      3: d.grade3,
      2: d.grade2,
      1.5: d.grade1pt5,
      1: d.grade1,
      Auth: d.auth
    };
    const total = psa.certifiedTradingCardPopulationStatistics && psa.certifiedTradingCardPopulationStatistics.populationOfAllGrades;
    return { specTitle, byGrade, total: typeof total === "number" ? total : null, updatedAt: psa.lastUpdatedAt || null };
  }
  async function fetchJsonSameOrigin(url, extraHeaders = {}) {
    const res = await fetchWithTimeout(
      url,
      { credentials: "include", headers: { accept: "application/json", ...extraHeaders } },
      ITEM_TIMEOUT_MS
    );
    if (res.status === 401 || res.status === 403 || /signin\.ebay\./i.test(res.url || "")) {
      return { authRequired: true };
    }
    if (!res.ok) throw httpError(res.status, url);
    const ct = res.headers && res.headers.get("content-type") || "";
    if (!ct.includes("json")) {
      const txt = await res.text();
      if (/signin|Sign in to your account/i.test(txt)) return { authRequired: true };
      try {
        return { json: JSON.parse(txt) };
      } catch {
        return { authRequired: true };
      }
    }
    return { json: await res.json() };
  }
  async function loadMarketData(itemId, knownEpid, onUpdate) {
    const cached = marketCache.get(itemId);
    if (cached && cached.done) return cached;
    const state = { done: false, market: null, pop: null, gradeSales: /* @__PURE__ */ new Map(), authRequired: false, error: null };
    marketCache.set(itemId, state);
    const fetchPop = async (epid, catId = "183454", condId = "2750") => {
      if (!epid) return;
      try {
        const popUrl = `https://www.ebay.com/wcs/get-multi-grader-pop-report?epid=${encodeURIComponent(epid)}&categoryId=${encodeURIComponent(catId)}&marketplaceId=EBAY-US&conditionId=${encodeURIComponent(condId)}`;
        const r = await fetchJsonSameOrigin(popUrl);
        if (r.json) {
          state.pop = parsePopPayload(r.json);
          if (onUpdate) onUpdate(state);
        }
      } catch (e) {
        log("pop report fetch failed", itemId, e);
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
            windowDays: state.market.ownGuidance && state.market.ownGuidance.windowDays || 90,
            authRequired: false,
            error: null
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
      warn("market insights fetch failed", itemId, e);
      state.error = e && e.message || "Failed to load market insights";
      marketCache.delete(itemId);
    } finally {
      state.done = !state.error;
      if (onUpdate) onUpdate(state);
    }
    return state;
  }
  function extractApolloCsrfToken(html) {
    if (!html) return null;
    const direct = html.match(/\\?"apolloCsrfToken\\?"\s*:\s*\\?"([^"\\]{16,})\\?"/);
    if (direct && direct[1]) return direct[1];
    let stream = "";
    const enqueueRe = /streamController\.enqueue\(\s*("(?:\\.|[^"\\])*")\s*\)/g;
    let m;
    while ((m = enqueueRe.exec(html)) !== null) {
      try {
        stream += JSON.parse(m[1]);
      } catch {
        try {
          stream += JSON.parse(m[1].replace(/\\'/g, "'"));
        } catch {
        }
      }
    }
    if (stream) {
      const values = [];
      for (const rawLine of stream.split("\n")) {
        const line = rawLine.trim();
        if (!line) continue;
        const jsonPart = /^[PE]\d+:/.test(line) ? line.slice(line.indexOf(":") + 1) : line;
        try {
          const parsed = JSON.parse(jsonPart);
          if (Array.isArray(parsed)) {
            for (const item of parsed) values.push(item);
          }
        } catch {
        }
      }
      const keyIdx = values.indexOf("apolloCsrfToken");
      if (keyIdx >= 0) {
        const prop = `_${keyIdx}`;
        for (const item of values) {
          if (item && typeof item === "object" && !Array.isArray(item) && typeof item[prop] === "number") {
            const val = values[item[prop]];
            if (typeof val === "string" && val.length >= 16) return val;
          }
        }
        const next = values[keyIdx + 1];
        if (typeof next === "string" && /^[0-9a-f]{32,}$/i.test(next)) return next;
      }
    }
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
      const res = await fetchWithTimeout(url, { credentials: "include", headers: { accept: "text/html" } }, ITEM_TIMEOUT_MS);
      if (res.status === 401 || res.status === 403 || /signin\.ebay\./i.test(res.url || "")) {
        return { authRequired: true };
      }
      if (!res.ok) throw httpError(res.status, url);
      const html = await res.text();
      if (/Sign in to your account/i.test(html) && !html.includes("apolloCsrfToken")) {
        return { authRequired: true };
      }
      const token = extractApolloCsrfToken(html);
      if (!token) {
        warn("apolloCsrfToken not found in unified-module HTML", {
          len: html.length,
          hasKey: html.includes("apolloCsrfToken"),
          hasStream: html.includes("streamController.enqueue"),
          hasForbbiden: html.includes("Forbbiden")
        });
        throw new Error(html.includes("Forbbiden") ? "eBay rejected insights token request" : "Missing eBay insights token");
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
      const url = "https://www.ebay.com/wcs/apollo";
      const res2 = await fetchWithTimeout(
        url,
        {
          method: "POST",
          credentials: "include",
          headers: { accept: "application/json", "content-type": "application/json", srt: tok.token },
          body: JSON.stringify({ query, variables })
        },
        ITEM_TIMEOUT_MS
      );
      if (res2.status === 401 || res2.status === 403 || /signin\.ebay\./i.test(res2.url || "")) {
        return { authRequired: true, status: res2.status };
      }
      if (!res2.ok) throw httpError(res2.status, url);
      const ct = res2.headers && res2.headers.get("content-type") || "";
      if (!ct.includes("json")) {
        const txt = await res2.text();
        if (/signin|Sign in to your account/i.test(txt)) return { authRequired: true };
        try {
          return { json: JSON.parse(txt) };
        } catch {
          throw new Error("Unexpected non-JSON response");
        }
      }
      return { json: await res2.json() };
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
    if (!state.gradeSales) state.gradeSales = /* @__PURE__ */ new Map();
    const existing = state.gradeSales.get(key);
    if (existing && (existing.done && !existing.error || existing.loading)) return existing;
    const entry = {
      done: false,
      loading: true,
      sales: [],
      windowDays: target.windowDays || 90,
      authRequired: false,
      error: null
    };
    state.gradeSales.set(key, entry);
    if (onUpdate) onUpdate(state);
    try {
      const graderId = String(target.graderId || PSA_GRADER_ID);
      const gradeId = String(target.gradeId || PSA_GRADE_IDS[target.grade] || "");
      const listInput = {
        pagination: { maxPageSize: 5, pageIndex: 0 },
        sortBy: "DATE_LAST_SOLD_DESC"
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
          listingFormat: ["AUCTION", "BIN"],
          timezone: "America/Los_Angeles",
          dynamicDateRangeLookupEnabled: true,
          sources: ["EBAY"]
        },
        marketplaceListingInput: listInput,
        priceGuidanceListingsInput: listInput,
        suggestedPriceType: "MEDIAN_PRICE",
        tradingCardPriceGuidanceGraderFilter: {
          graderGradeFilters: [{ graderId, gradeIds: [gradeId] }]
        }
      };
      const res = await postWcsApollo(itemId, OTHER_GRADE_SALES_QUERY, variables);
      if (res.authRequired) {
        entry.authRequired = true;
      } else {
        const json = res.json;
        if (json && !json.data && Array.isArray(json.errors) && json.errors.length) {
          throw new Error(json.errors[0] && json.errors[0].message || "eBay GraphQL error");
        }
        const item0 = json && json.data && json.data.listingV2ById && json.data.listingV2ById.listing && Array.isArray(json.data.listingV2ById.listing.items) && json.data.listingV2ById.listing.items[0];
        const byCo = item0 && item0.itemCollectiblePriceGuidance && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem.priceGuidanceByGradingCompany || [];
        const co = byCo.find((g) => g && g.grader && String(g.grader.id) === graderId) || byCo[0];
        const grades = co && co.grades || [];
        const gr = grades.find((x) => x && x.grade && String(x.grade.id) === gradeId) || grades[0];
        const pg = gr && gr.priceGuidance;
        entry.sales = parseSoldListings(pg && pg.listings);
        const appliedDays = pg && pg.meta && Number(pg.meta.dateWindowAppliedInDays);
        if (appliedDays > 0) entry.windowDays = appliedDays;
      }
    } catch (e) {
      warn("grade sales fetch failed", itemId, key, e);
      entry.error = e && e.message || "Failed to load sales";
    } finally {
      entry.loading = false;
      entry.done = !entry.error;
      if (onUpdate) onUpdate(state);
    }
    return entry;
  }

  // src/market/popover.js
  var marketPop = null;
  var marketAnchorBtn = null;
  var marketActiveId = null;
  var expandedSaleKey = null;
  var selectedSalesGrade = null;
  function buildSaleDrawer(sale, fallbackGrader, fallbackGrade) {
    const aspectMap = new Map((sale.aspects || []).map((a) => [a.name.toLowerCase(), a.value]));
    const rawGrader = aspectMap.get("professional grader");
    const rawGrade = aspectMap.get("grade");
    const gradedVal = aspectMap.get("graded");
    const graderShort = rawGrader ? shortGraderName(rawGrader, null) : fallbackGrader || null;
    const gradeVal = rawGrade || fallbackGrade || "";
    const condLine = graderShort && gradeVal ? `Graded - ${graderShort} ${gradeVal}` : graderShort ? `Graded - ${graderShort}` : /^no$/i.test(gradedVal || "") ? "Ungraded" : "";
    const total = sale.price != null ? sale.price + (sale.shipping > 0 ? sale.shipping : 0) : null;
    const dt = fmtSoldDate(sale.soldDate);
    const fmtTxt = sale.format === "AUCTION" ? sale.bidCount ? `Auction · ${sale.bidCount} ${sale.bidCount === 1 ? "bid" : "bids"}` : "Auction" : sale.bestOffer ? "Best Offer" : "Buy It Now";
    const qtyDate = [`Qty ${sale.quantity || 1}`, dt].filter(Boolean).join(" · ");
    const infoChildren = [
      el("div", { className: "psa-cf-sale-title" }, sale.title || "Sold listing"),
      condLine ? el("div", { className: "psa-cf-sale-sub" }, condLine) : null,
      total != null ? el("div", { className: "psa-cf-sale-price" }, fmtMoney(total, sale.currency)) : null,
      el("div", { className: "psa-cf-sale-sub" }, fmtTxt),
      el("div", { className: "psa-cf-sale-sub" }, qtyDate)
    ];
    if (sale.listingId) {
      infoChildren.push(el(
        "div",
        { className: "psa-cf-sale-actions" },
        el("a", { className: "psa-cf-mkt-link", href: `https://www.ebay.com/itm/${sale.listingId}`, target: "_blank", rel: "noopener noreferrer" }, "View listing on eBay", makeExternalLinkIcon())
      ));
    }
    const heroChildren = [];
    if (sale.imageUrl) {
      heroChildren.push(el("img", { className: "psa-cf-sale-img", src: sale.imageUrl, alt: sale.title || "Sold card photo", loading: "lazy" }));
    }
    heroChildren.push(el("div", null, ...infoChildren));
    return el("div", { className: "psa-cf-sale-drawer" }, el("div", { className: "psa-cf-sale-hero" }, ...heroChildren));
  }
  function ensureMarketPopover() {
    if (marketPop && marketPop.isConnected) return marketPop;
    marketPop = el("div", { id: "psa-cf-mkt-pop", hidden: true, role: "dialog", "aria-label": "Card market insights" });
    document.body.appendChild(marketPop);
    document.addEventListener("pointerdown", (e) => {
      if (!marketPop || marketPop.hidden) return;
      if (marketPop.contains(e.target) || e.target && e.target.closest && e.target.closest(".psa-cf-mkt-btn")) return;
      closeMarketPopover();
    }, true);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && marketPop && !marketPop.hidden) closeMarketPopover();
    });
    window.addEventListener("resize", () => {
      if (marketPop && !marketPop.hidden) positionMarketPopover();
    }, { passive: true });
    return marketPop;
  }
  function closeMarketPopover() {
    expandedSaleKey = null;
    selectedSalesGrade = null;
    if (marketAnchorBtn) marketAnchorBtn.setAttribute("aria-expanded", "false");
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
    const displayTitle = mkt && mkt.title || popData && popData.specTitle || ctx.title || `Listing #${ctx.itemId}`;
    const graderLabel = mkt && mkt.ownGrader || ctx.grader || null;
    const gradeLabel = mkt && mkt.ownGrade || null;
    const closeBtn = el("button", { type: "button", className: "psa-cf-mkt-close", "aria-label": "Close market insights" }, "×");
    closeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      closeMarketPopover();
    });
    const body = [
      el("div", { className: "psa-cf-mkt-head" }, el("div", { className: "psa-cf-mkt-title" }, displayTitle), closeBtn)
    ];
    if (!state || !state.done && !mkt && !state.authRequired && !state.error) {
      body.push(el("div", { className: "psa-cf-mkt-msg" }, "Loading eBay market data…"));
    } else if (state.authRequired) {
      body.push(el("div", { className: "psa-cf-mkt-msg" }, "Sign in to eBay to view Price Guide values and recent comps."));
    } else if (state.error) {
      body.push(el("div", { className: "psa-cf-mkt-msg" }, `Couldn't load market data (${state.error}).`));
    } else {
      const metaParts = [];
      if (graderLabel) metaParts.push(el("span", { className: "psa-cf-mkt-chip" }, gradeLabel ? `${graderLabel} ${gradeLabel}` : graderLabel));
      if (popData && popData.total != null) metaParts.push(el("span", null, `Total PSA Pop: ${popData.total.toLocaleString("en-US")}`));
      const firstGraderWin = mkt && mkt.byGrader && mkt.byGrader[0] && mkt.byGrader[0].grades[0] && mkt.byGrader[0].grades[0].windowDays;
      const windowDays = mkt && mkt.ownGuidance && mkt.ownGuidance.windowDays || firstGraderWin || 90;
      metaParts.push(el("span", null, `${windowDays}d eBay sales`));
      body.push(el("div", { className: "psa-cf-mkt-meta" }, ...metaParts));
      const hasAnyPrices = !!(mkt && (mkt.ownGuidance || mkt.byGrader && mkt.byGrader.length || mkt.recentSales && mkt.recentSales.length));
      if (!hasAnyPrices) {
        body.push(el("div", { className: "psa-cf-mkt-msg" }, "No eBay Price Guide sales data found for this listing in the last 90 days."));
      } else {
        const psaGroup = (mkt.byGrader || []).find((g) => g.grader === "PSA");
        const psaMap = new Map((psaGroup ? psaGroup.grades : []).map((g) => [g.grade, g]));
        const activeSalesGrader = selectedSalesGrade ? selectedSalesGrade.grader : graderLabel;
        const activeSalesGrade = selectedSalesGrade ? selectedSalesGrade.grade : gradeLabel;
        const psaSpecs = ["10", "9", "8"].map((gr) => {
          const d = psaMap.get(gr);
          const popCount = popData && popData.byGrade && typeof popData.byGrade[gr] === "number" ? popData.byGrade[gr] : null;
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
            popTxt: popCount != null ? `Pop ${popCount.toLocaleString("en-US")}` : null
          };
        });
        const hasAnyRange = psaSpecs.some((s) => s.rangeTxt);
        const hasAnySold = psaSpecs.some((s) => s.soldTxt);
        const hasAnyPop = psaSpecs.some((s) => s.popTxt);
        const gridCells = psaSpecs.map(({ gr, d, rangeTxt, soldTxt, popTxt }) => {
          const isCur = graderLabel === "PSA" && gradeLabel === gr;
          const isSelected = activeSalesGrader === "PSA" && activeSalesGrade === gr;
          const canClick = Boolean(d || isCur);
          const subNodes = [];
          const pushSub = (txt) => subNodes.push(
            el("div", { className: "psa-cf-mkt-sub-line", "aria-hidden": txt ? void 0 : "true" }, txt || " ")
          );
          if (hasAnyRange) pushSub(rangeTxt);
          if (hasAnySold) pushSub(soldTxt);
          if (hasAnyPop) pushSub(popTxt);
          const cellChildren = [
            el("div", { className: "psa-cf-mkt-grade" }, `PSA ${gr}`),
            el("div", { className: "psa-cf-mkt-val" }, d ? fmtMoney(d.amount, d.currency) : "—"),
            subNodes.length ? el("div", { className: "psa-cf-mkt-sub" }, ...subNodes) : null
          ];
          if (!canClick) {
            return el("div", { className: `psa-cf-mkt-cell${isSelected ? " is-selected" : ""}` }, ...cellChildren);
          }
          const cellBtn = el(
            "button",
            {
              type: "button",
              className: `psa-cf-mkt-cell${isSelected ? " is-selected" : ""}`,
              "aria-pressed": String(isSelected),
              title: isSelected ? isCur ? `Showing PSA ${gr} recent sales` : `Showing PSA ${gr} recent sales (click to return to ${graderLabel && gradeLabel ? `${graderLabel} ${gradeLabel}` : "listing"} sales)` : `Load PSA ${gr} recent sales`
            },
            ...cellChildren
          );
          cellBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const curEntry = state.gradeSales && state.gradeSales.get(`PSA:${gr}`);
            if (selectedSalesGrade && selectedSalesGrade.grader === "PSA" && selectedSalesGrade.grade === gr && !isCur && !(curEntry && curEntry.error)) {
              selectedSalesGrade = null;
              expandedSaleKey = null;
              renderMarketPopover(ctx, state);
              return;
            }
            const target = {
              grader: "PSA",
              grade: gr,
              graderId: psaGroup && psaGroup.graderId || PSA_GRADER_ID,
              gradeId: d && d.gradeId || PSA_GRADE_IDS[gr] || null,
              windowDays: d && d.windowDays || windowDays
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
        body.push(el("div", { className: "psa-cf-mkt-grid" }, ...gridCells));
        const others = [];
        for (const grp of mkt.byGrader || []) {
          for (const gr of grp.grades) {
            if (grp.grader === "PSA" && (gr.grade === "10" || gr.grade === "9" || gr.grade === "8")) continue;
            const isCur = graderLabel === grp.grader && gradeLabel === gr.grade;
            others.push({ label: `${grp.grader} ${gr.grade}`, val: fmtMoney(gr.amount, gr.currency), count: gr.count, isCur });
          }
        }
        if (others.length) {
          others.sort((a, b) => Number(b.isCur) - Number(a.isCur));
          body.push(el(
            "div",
            { className: "psa-cf-mkt-others" },
            ...others.slice(0, 6).map((o) => el(
              "span",
              { className: `psa-cf-mkt-other${o.isCur ? " is-current" : ""}` },
              `${o.label}: ${o.val} (${o.count})`
            ))
          ));
        }
        const renderSalesList = (sales, saleGrader, saleGrade, saleWinDays) => {
          const suffix = saleGrader && saleGrade ? ` · ${saleGrader} ${saleGrade}` : "";
          if (sales && sales.length) {
            body.push(el("div", { className: "psa-cf-mkt-sec" }, `Recent sales${suffix}`));
            const compRows = sales.slice(0, 5).map((s, idx) => {
              const dt = fmtSoldDate(s.soldDate);
              const fmtTxt = s.format === "AUCTION" ? s.bidCount ? `Auction (${s.bidCount} ${s.bidCount === 1 ? "bid" : "bids"})` : "Auction" : s.bestOffer ? "Best Offer" : "Buy It Now";
              const total = s.price != null ? s.price + (s.shipping > 0 ? s.shipping : 0) : null;
              const totalTxt = fmtMoney(total, s.currency);
              const saleKey = `${ctx.itemId}:${saleGrader || ""}:${saleGrade || ""}:${s.listingId || idx}`;
              const isOpen = expandedSaleKey === saleKey;
              const priceBtn = el(
                "button",
                {
                  type: "button",
                  className: "psa-cf-mkt-comp-btn",
                  title: isOpen ? "Hide sale details" : "Show sale details",
                  "aria-expanded": String(isOpen)
                },
                totalTxt
              );
              priceBtn.addEventListener("click", (e) => {
                e.stopPropagation();
                expandedSaleKey = expandedSaleKey === saleKey ? null : saleKey;
                renderMarketPopover(ctx, state);
              });
              return el(
                "div",
                { className: "psa-cf-mkt-comp", title: s.title || void 0 },
                el("div", { className: "psa-cf-mkt-comp-row" }, el("span", { className: "psa-cf-mkt-comp-meta" }, `${dt || "Sold"} · ${fmtTxt}`), priceBtn),
                isOpen ? buildSaleDrawer(s, saleGrader, saleGrade) : null
              );
            });
            body.push(el("div", { className: "psa-cf-mkt-comps" }, ...compRows));
          } else if (saleGrader && saleGrade) {
            body.push(el("div", { className: "psa-cf-mkt-msg" }, `No ${saleGrader} ${saleGrade} sales in the last ${saleWinDays} days.`));
          }
        };
        if (selectedSalesGrade) {
          const gradeKey = `${selectedSalesGrade.grader}:${selectedSalesGrade.grade}`;
          const gradeEntry = state.gradeSales && state.gradeSales.get(gradeKey);
          if (!gradeEntry || gradeEntry.loading || !gradeEntry.done && !gradeEntry.error && !gradeEntry.authRequired) {
            body.push(el("div", { className: "psa-cf-mkt-sec" }, `Recent sales · ${selectedSalesGrade.grader} ${selectedSalesGrade.grade}`));
            body.push(el("div", { className: "psa-cf-mkt-msg" }, `Loading ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales…`));
          } else if (gradeEntry.authRequired) {
            body.push(el("div", { className: "psa-cf-mkt-msg" }, `Sign in to eBay to view ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales.`));
          } else if (gradeEntry.error) {
            body.push(el("div", { className: "psa-cf-mkt-msg" }, `Couldn't load ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales (${gradeEntry.error}). Tap the grade above to retry.`));
          } else {
            renderSalesList(gradeEntry.sales, selectedSalesGrade.grader, selectedSalesGrade.grade, gradeEntry.windowDays || windowDays);
          }
        } else {
          renderSalesList(mkt.recentSales, graderLabel, gradeLabel, windowDays);
        }
      }
    }
    const footItems = [];
    const certGraderId = ctx.grader && GRADER_MAP[ctx.grader] ? ctx.grader : "PSA";
    const certGraderObj = GRADER_MAP[certGraderId] || GRADER_MAP.PSA;
    for (const c of ctx.certs || []) {
      const safeCert = String(c).replace(/[^A-Za-z0-9]/g, "");
      if (!safeCert) continue;
      footItems.push(el(
        "a",
        { className: "psa-cf-mkt-link", href: certGraderObj.certUrl(safeCert), target: "_blank", rel: "noopener noreferrer" },
        `${certGraderId}: ${safeCert}`,
        makeExternalLinkIcon()
      ));
    }
    const clTarget = resolveCardLadderTarget(ctx, mkt, popData, selectedSalesGrade);
    const clLink = el(
      "a",
      {
        className: "psa-cf-mkt-link",
        href: clTarget.url,
        target: "_blank",
        rel: "noopener noreferrer",
        title: clTarget.title
      },
      "Card Ladder",
      makeExternalLinkIcon()
    );
    clLink.addEventListener("click", (e) => {
      e.stopPropagation();
      if (clTarget.mode === "query" && clTarget.query && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(clTarget.query).catch(() => {
        });
        clLink.textContent = "Copied query · Opening…";
        setTimeout(() => {
          clLink.replaceChildren("Card Ladder", makeExternalLinkIcon());
        }, 1800);
      }
    });
    footItems.push(clLink);
    body.push(el("div", { className: "psa-cf-mkt-foot" }, ...footItems));
    pop.replaceChildren(...body);
    positionMarketPopover();
  }
  function resolveCardLadderTarget(ctx, mkt = null, popData = null, selectedGrade = null) {
    const displayTitle = mkt && mkt.title || popData && popData.specTitle || ctx && ctx.title || (ctx && ctx.itemId ? `Listing #${ctx.itemId}` : "");
    const graderLabel = mkt && mkt.ownGrader || ctx && ctx.grader || null;
    const gradeLabel = mkt && mkt.ownGrade || null;
    const clGrader = selectedGrade ? selectedGrade.grader : graderLabel;
    const clGrade = selectedGrade ? selectedGrade.grade : gradeLabel;
    const clQuery = cleanCardQuery(popData && popData.specTitle || displayTitle, clGrader, clGrade);
    const target = buildCardLadderTarget(ctx, mkt && mkt.ownGrader, clQuery);
    const title = target.mode === "cert" ? `Open Card Ladder population report for ${target.displayGrader} cert ${target.cert}` : target.query ? `Search Card Ladder for "${target.query}" (also copies query)` : "Open Card Ladder Sales History";
    return { ...target, title };
  }
  function makeCardLadderButton(ctx) {
    const resolveCurrent = () => {
      const cached = ctx && ctx.itemId ? marketCache.get(ctx.itemId) : null;
      return resolveCardLadderTarget(ctx, cached && cached.market, cached && cached.pop, null);
    };
    let current = resolveCurrent();
    const link = el(
      "a",
      {
        className: "psa-cf-mkt-btn psa-cf-cl-btn",
        href: current.url,
        target: "_blank",
        rel: "noopener noreferrer",
        title: current.title,
        "aria-label": current.title
      },
      makeLadderIcon()
    );
    const syncLink = () => {
      current = resolveCurrent();
      if (link.href !== current.url) link.href = current.url;
      if (link.title !== current.title) {
        link.title = current.title;
        link.setAttribute("aria-label", current.title);
      }
      return current;
    };
    const stopOnly = (e) => {
      e.stopPropagation();
    };
    link.addEventListener("pointerdown", stopOnly);
    link.addEventListener("touchend", stopOnly);
    link.addEventListener("pointerenter", syncLink);
    link.addEventListener("focus", syncLink);
    link.addEventListener("click", (e) => {
      e.stopPropagation();
      const latest = syncLink();
      if (latest.mode === "query" && latest.query && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(latest.query).catch(() => {
        });
      }
    });
    return link;
  }
  function makeMarketButton(ctx) {
    const isOpen = marketActiveId === ctx.itemId && marketPop && !marketPop.hidden;
    const btn = el(
      "button",
      {
        type: "button",
        className: "psa-cf-mkt-btn",
        title: "View PSA 10/9/8 values, last sold & pop",
        "aria-label": "View PSA 10/9/8 values, last sold & pop",
        "aria-expanded": String(isOpen)
      },
      makeDollarIcon()
    );
    if (isOpen) marketAnchorBtn = btn;
    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const pop = ensureMarketPopover();
      if (marketActiveId === ctx.itemId && !pop.hidden) {
        closeMarketPopover();
        return;
      }
      expandedSaleKey = null;
      selectedSalesGrade = null;
      if (marketAnchorBtn && marketAnchorBtn !== btn) marketAnchorBtn.setAttribute("aria-expanded", "false");
      marketAnchorBtn = btn;
      marketActiveId = ctx.itemId;
      btn.setAttribute("aria-expanded", "true");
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

  // src/ebay/ui.js
  var scannerHooks = {
    start: () => {
    },
    enqueueDeep: () => {
    },
    observeCard: () => {
    },
    scanVisibleIdle: () => {
    }
  };
  function setScannerHooks(hooks) {
    if (hooks.start) scannerHooks.start = hooks.start;
    if (hooks.enqueueDeep) scannerHooks.enqueueDeep = hooks.enqueueDeep;
    if (hooks.observeCard) scannerHooks.observeCard = hooks.observeCard;
    if (hooks.scanVisibleIdle) scannerHooks.scanVisibleIdle = hooks.scanVisibleIdle;
  }
  function appendCertLinks(nodes, certs, graderId) {
    const grader = GRADER_MAP[graderId] || GRADER_MAP.PSA;
    certs.forEach((c, idx) => {
      if (idx > 0) nodes.push(", ");
      const safeCert = String(c).replace(/[^A-Za-z0-9]/g, "");
      nodes.push(el("a", {
        href: grader.certUrl(safeCert),
        target: "_blank",
        rel: "noopener noreferrer"
      }, safeCert));
    });
  }
  function render(rec) {
    const b = rec.badge;
    if (!b) return;
    const { settings, cache, viewed } = appState;
    const entry = cache[rec.itemId];
    let cls = "";
    let title = "";
    const nodes = [];
    const entryGrader = entry && entry.g || "PSA";
    const excl = excludedGrader(rec.title);
    const lang = !IS_WATCHLIST && settings.englishOnly ? nonEnglishLang(rec.title) : null;
    let hideBadge = false;
    if (excl && excl !== "Off") {
      cls = "psa-cf-none";
      nodes.push(excl);
      if (entry && entry.c.length) {
        nodes.push(": ");
        appendCertLinks(nodes, entry.c, entryGrader);
      }
      title = `Skipped: listing title indicates ${excl}.`;
    } else if (lang) {
      cls = "psa-cf-none";
      nodes.push(lang);
      if (entry && entry.c.length) {
        nodes.push(": ");
        appendCertLinks(nodes, entry.c, entryGrader);
      }
      title = `Filtered out: listing title indicates ${lang}.`;
    } else if (!IS_WATCHLIST && settings.dimViewed && viewed[rec.itemId]) {
      cls = "psa-cf-none";
      nodes.push("Viewed");
      if (entry && entry.c.length) {
        nodes.push(": ");
        appendCertLinks(nodes, entry.c, entryGrader);
      }
      title = "Already viewed.";
    } else if (excl === "Off") {
      hideBadge = true;
    } else switch (rec.view) {
      case "idle":
      case "queued":
      case "waitingImg":
        nodes.push("Scanning…");
        break;
      case "scanning":
        nodes.push("Reading cert…");
        break;
      case "deepQueued":
        nodes.push("Checking listing soon…");
        title = "No cert found in thumbnail; queued to check the listing details and additional photos.";
        break;
      case "deep":
        nodes.push("Checking listing…");
        break;
      case "error":
        cls = "psa-cf-error psa-cf-tap";
        nodes.push("Error · tap to retry");
        title = rec.msg || "";
        break;
      default: {
        if (!entry) {
          nodes.push("Scanning…");
          break;
        }
        if (entry.c.length) {
          if (IS_WATCHLIST) {
            cls = "psa-cf-norange";
            nodes.push(`${entryGrader}: `);
            appendCertLinks(nodes, entry.c, entryGrader);
            title = `Found via ${entry.s || "scan"}. Tap the number to open the ${entryGrader} cert page.`;
          } else if (!settings.graders[entryGrader]) {
            cls = "psa-cf-none";
            nodes.push(`${entryGrader}: `);
            appendCertLinks(nodes, entry.c, entryGrader);
            title = `${entryGrader} is turned off.`;
          } else if (entryGrader !== "PSA") {
            const hasRange = settings.min != null || settings.max != null;
            cls = hasRange ? "psa-cf-match" : "psa-cf-norange";
            nodes.push(`${entryGrader}: `);
            appendCertLinks(nodes, entry.c, entryGrader);
            title = `Found via ${entry.s || "scan"}. Tap the number to open the ${entryGrader} cert page.`;
          } else {
            const flags = entry.c.map((c) => inRange(c));
            const anyMatch = flags.some((f) => f === true);
            cls = flags[0] === null ? "psa-cf-norange" : anyMatch ? "psa-cf-match" : "psa-cf-nomatch";
            const prefix = flags[0] === null || anyMatch ? "PSA: " : "Out of range: ";
            nodes.push(prefix);
            appendCertLinks(nodes, entry.c, "PSA");
            title = `Found via ${entry.s || "scan"}. Tap the number to verify on psacard.com.`;
          }
        } else if (entry.d) {
          cls = "psa-cf-none";
          nodes.push("No cert found");
          title = "No readable barcode/QR in the photos and no cert number in the listing details.";
        } else {
          cls = "psa-cf-none psa-cf-tap";
          nodes.push(status.deepPaused ? "No cert in photo (listing checks paused)" : "No cert in photo · tap to check listing");
        }
      }
    }
    const canShowMkt = !hideBadge && rec.itemId && (entry && entry.c.length > 0 || rec.view === "result" || excl && excl !== "Off" || !!lang || !IS_WATCHLIST && settings.dimViewed && !!viewed[rec.itemId]);
    if (canShowMkt) {
      const mktCtx = {
        itemId: rec.itemId,
        epid: rec.epid || null,
        title: rec.title,
        grader: entry && entry.c.length ? entryGrader : null,
        certs: entry && entry.c.length ? entry.c : []
      };
      nodes.push(makeMarketButton(mktCtx), makeCardLadderButton(mktCtx));
    }
    b.className = cls ? `psa-cf-badge ${cls}` : "psa-cf-badge";
    b.title = title;
    b.replaceChildren(...nodes.map((n) => typeof n === "string" ? document.createTextNode(n) : n));
    if (IS_WATCHLIST) {
      b.hidden = !!(excl && !(entry && entry.c.length));
      rec.el.classList.remove("psa-cf-card-match", "psa-cf-card-nomatch", "psa-cf-reveal", "psa-cf-card-norange");
    } else {
      b.hidden = hideBadge;
      const isNoMatch = !hideBadge && (b.classList.contains("psa-cf-nomatch") || b.classList.contains("psa-cf-none"));
      rec.el.classList.toggle("psa-cf-card-match", !hideBadge && b.classList.contains("psa-cf-match"));
      rec.el.classList.toggle("psa-cf-card-nomatch", isNoMatch);
      if (!isNoMatch) rec.el.classList.remove("psa-cf-reveal");
      rec.el.classList.toggle("psa-cf-card-norange", !hideBadge && b.classList.contains("psa-cf-norange"));
    }
  }
  function renderAll() {
    recsById.forEach((recs) => recs.forEach(render));
    if (appState.onRenderAllExtra) appState.onRenderAllExtra();
  }
  function mountBadges(recs) {
    const plan = [];
    for (const rec of recs) {
      const stale = [];
      for (const n of rec.el.querySelectorAll("psa-cf-badge")) {
        if (n !== rec.badge) stale.push(n);
      }
      const media = rec.el.querySelector(MEDIA_SEL);
      const img = media ? null : rec.el.querySelector("img");
      const link = img && img.closest("a");
      const host = media || (link && rec.el.contains(link) && link.parentElement ? link.parentElement : img ? img.parentElement : rec.el);
      const needsRelative = getComputedStyle(host).position === "static";
      plan.push({ rec, stale, host, needsRelative });
    }
    for (const { rec, stale, host, needsRelative } of plan) {
      for (const n of stale) n.remove();
      if (needsRelative) host.style.position = "relative";
      const badge = document.createElement("psa-cf-badge");
      badge.className = "psa-cf-badge";
      badge.addEventListener("click", (e) => {
        e.stopPropagation();
        if (e.target.closest("a, .psa-cf-mkt-btn")) return;
        e.preventDefault();
        const entry = appState.cache[rec.itemId];
        if (rec.view === "result" && entry && !entry.c.length && !entry.d && !inflight.has(rec.itemId)) {
          status.deepPaused = false;
          scannerHooks.enqueueDeep(rec.itemId, cardImageIds(rec.el), hintGrader(rec.title), allowedGradersFor(rec.title));
        } else if (rec.view === "error") {
          if (entry && !entry.c.length && !entry.d) {
            status.deepPaused = false;
            scannerHooks.enqueueDeep(rec.itemId, cardImageIds(rec.el), hintGrader(rec.title), allowedGradersFor(rec.title));
          } else {
            rec.noImgTries = 0;
            scannerHooks.start(rec);
          }
        }
      });
      host.appendChild(badge);
      rec.badge = badge;
      render(rec);
    }
  }
  var fab = null;
  var panel = null;
  var ui = null;
  function applyAppearance() {
    const { settings } = appState;
    const n = Number(settings.badgeScale);
    const scale = Number.isFinite(n) ? Math.min(2.5, Math.max(0.75, n)) : 1.5;
    settings.badgeScale = scale;
    document.documentElement.style.setProperty("--psa-cf-scale", String(scale));
    if (ui && ui.scaleVal) ui.scaleVal.textContent = `${scale.toFixed(2).replace(/\.?0+$/, "")}×`;
    const rawBorder = settings.borderPx;
    const b = rawBorder == null ? 0 : Number(rawBorder);
    const borderPx = Number.isFinite(b) ? Math.min(10, Math.max(0, Math.round(b))) : 0;
    settings.borderPx = borderPx;
    document.documentElement.style.setProperty("--psa-cf-border", `${borderPx}px`);
    if (ui && ui.borderVal) ui.borderVal.textContent = borderPx === 0 ? "0px (off)" : `${borderPx}px`;
  }
  function updatePanel() {
    if (!ui || !panel || panel.hidden) return;
    const { settings } = appState;
    const psaOn = !!(settings.graders && settings.graders.PSA);
    if (ui.rangeRow) ui.rangeRow.hidden = !psaOn;
    const inverted = psaOn && settings.min != null && settings.max != null && settings.min > settings.max;
    ui.rangeWarn.hidden = !inverted;
    if (inverted) ui.rangeWarn.textContent = 'Note: "PSA from" is greater than "PSA to", so nothing can match.';
    if (ui.centeringGuidesInput) ui.centeringGuidesInput.checked = !!settings.centeringGuides;
    ui.noticeEl.textContent = status.notice;
  }
  function buildPanel() {
    const { settings } = appState;
    setUiCallbacks({ render, updatePanel });
    fab = el("button", { id: "psa-cf-fab", type: "button" }, "PSA Certs");
    const minInput = el("input", { id: "psa-cf-min", type: "text", inputmode: "numeric", placeholder: "no minimum", autocomplete: "off" });
    const maxInput = el("input", { id: "psa-cf-max", type: "text", inputmode: "numeric", placeholder: "no maximum", autocomplete: "off" });
    const rangeRow = el(
      "div",
      { className: "psa-cf-row" },
      el("div", null, el("label", { htmlFor: "psa-cf-min" }, "PSA from"), minInput),
      el("div", null, el("label", { htmlFor: "psa-cf-max" }, "PSA to"), maxInput)
    );
    const rangeWarn = el("div", { className: "psa-cf-warn", hidden: true });
    const scaleVal = el("span", { className: "psa-cf-scale-val" });
    const scaleInput = el("input", { id: "psa-cf-scale", type: "range", min: "0.75", max: "2.5", step: "0.05" });
    const borderVal = el("span", { className: "psa-cf-scale-val" });
    const borderInput = el("input", { id: "psa-cf-border", type: "range", min: "0", max: "10", step: "1" });
    const englishOnlyInput = el("input", { id: "psa-cf-enonly", type: "checkbox" });
    const dimViewedInput = el("input", { id: "psa-cf-dimviewed", type: "checkbox" });
    const centeringGuidesInput = el("input", { id: "psa-cf-centering", type: "checkbox" });
    const noticeEl = el("div", { className: "psa-cf-notice" });
    const closeBtn = el("button", { type: "button", id: "psa-cf-close" }, "Close");
    const pillButtons = GRADERS.map((g) => {
      const btn = el("button", {
        type: "button",
        className: "psa-cf-pill",
        "aria-pressed": String(!!settings.graders[g.id])
      }, g.label);
      btn.addEventListener("click", () => {
        const next = !appState.settings.graders[g.id];
        appState.settings.graders[g.id] = next;
        btn.setAttribute("aria-pressed", String(next));
        if (g.id === "PSA") rangeRow.hidden = !next;
        saveSettings();
        if (next) {
          recsById.forEach((recs) => recs.forEach((rec) => {
            if (rec.view === "excluded" && !excludedGrader(rec.title)) {
              rec.view = "idle";
              scannerHooks.observeCard(rec.el);
            }
          }));
          scannerHooks.scanVisibleIdle();
        }
        renderAll();
        updatePanel();
      });
      return btn;
    });
    panel = el(
      "div",
      { id: "psa-cf-panel", hidden: true },
      el("h2", null, "Slab Toolkit"),
      el("label", null, "Graders"),
      el("div", { className: "psa-cf-pills" }, pillButtons),
      rangeRow,
      rangeWarn,
      el("label", { htmlFor: "psa-cf-scale", className: "psa-cf-scale-head" }, el("span", null, "Badge size"), scaleVal),
      scaleInput,
      el("label", { htmlFor: "psa-cf-border", className: "psa-cf-scale-head" }, el("span", null, "Border size"), borderVal),
      borderInput,
      el("label", { className: "psa-cf-check" }, englishOnlyInput, el("span", null, "English Only")),
      el("label", { className: "psa-cf-check" }, dimViewedInput, el("span", null, "Hide viewed")),
      el("label", {
        className: "psa-cf-check",
        title: "Show draggable centering guides on psacard.com/cert/* pages"
      }, centeringGuidesInput, el("span", null, "PSA centering guides")),
      noticeEl,
      el("div", { className: "psa-cf-buttons" }, closeBtn)
    );
    document.body.append(panel, fab);
    ui = {
      rangeRow,
      minInput,
      maxInput,
      rangeWarn,
      scaleInput,
      scaleVal,
      borderInput,
      borderVal,
      englishOnlyInput,
      dimViewedInput,
      centeringGuidesInput,
      noticeEl
    };
    minInput.value = settings.min ?? "";
    maxInput.value = settings.max ?? "";
    rangeRow.hidden = !(settings.graders && settings.graders.PSA);
    applyAppearance();
    scaleInput.value = String(settings.badgeScale);
    borderInput.value = String(settings.borderPx);
    englishOnlyInput.checked = !!settings.englishOnly;
    dimViewedInput.checked = !!settings.dimViewed;
    centeringGuidesInput.checked = !!settings.centeringGuides;
    fab.addEventListener("click", () => {
      panel.hidden = !panel.hidden;
      updatePanel();
    });
    closeBtn.addEventListener("click", () => {
      panel.hidden = true;
    });
    document.addEventListener("pointerdown", (e) => {
      if (panel.hidden) return;
      if (panel.contains(e.target) || fab.contains(e.target)) return;
      panel.hidden = true;
    }, true);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !panel.hidden) panel.hidden = true;
    });
    const onRange = () => {
      appState.settings.min = parseCert(minInput.value);
      appState.settings.max = parseCert(maxInput.value);
      saveSettings();
      renderAll();
      updatePanel();
    };
    minInput.addEventListener("input", onRange);
    maxInput.addEventListener("input", onRange);
    scaleInput.addEventListener("input", () => {
      appState.settings.badgeScale = Number(scaleInput.value);
      applyAppearance();
      saveSettings();
    });
    borderInput.addEventListener("input", () => {
      appState.settings.borderPx = Number(borderInput.value);
      applyAppearance();
      saveSettings();
    });
    englishOnlyInput.addEventListener("change", (e) => {
      appState.settings.englishOnly = e.target.checked;
      saveSettings();
      if (!appState.settings.englishOnly) {
        recsById.forEach((recs) => recs.forEach((rec) => {
          if (rec.view === "nonEnglish") {
            rec.view = "idle";
            scannerHooks.observeCard(rec.el);
          }
        }));
        scannerHooks.scanVisibleIdle();
      }
      renderAll();
    });
    dimViewedInput.addEventListener("change", (e) => {
      appState.settings.dimViewed = e.target.checked;
      saveSettings();
      renderAll();
    });
    centeringGuidesInput.addEventListener("change", (e) => {
      appState.settings.centeringGuides = e.target.checked;
      saveSettings();
    });
  }
  function setupTouchReveal() {
    let timer = null;
    let revealed = null;
    let activeCard = null;
    let moved = false;
    let toggledByHold = false;
    let startX = 0;
    let startY = 0;
    const cancelTimer = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const clearRevealed = () => {
      if (revealed) {
        revealed.classList.remove("psa-cf-reveal");
        revealed = null;
      }
    };
    const toggleCard = (card) => {
      if (revealed === card) {
        clearRevealed();
      } else {
        clearRevealed();
        card.classList.add("psa-cf-reveal");
        revealed = card;
      }
    };
    document.addEventListener("touchstart", (e) => {
      cancelTimer();
      activeCard = null;
      moved = false;
      toggledByHold = false;
      if (e.touches.length !== 1) return;
      if (e.target && e.target.closest && e.target.closest(".psa-cf-mkt-btn, #psa-cf-mkt-pop")) return;
      const card = e.target && e.target.closest && e.target.closest(".psa-cf-card-nomatch");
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
    document.addEventListener("touchmove", (e) => {
      if (!activeCard || e.touches.length !== 1) {
        moved = true;
        cancelTimer();
        return;
      }
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (dx * dx + dy * dy > 100) {
        moved = true;
        cancelTimer();
      }
    }, { passive: true });
    document.addEventListener("touchend", () => {
      cancelTimer();
      if (activeCard && !moved && !toggledByHold) toggleCard(activeCard);
      activeCard = null;
    }, { passive: true });
    document.addEventListener("touchcancel", () => {
      cancelTimer();
      activeCard = null;
      moved = true;
    }, { passive: true });
  }

  // src/ebay/item-page.js
  async function runItemPage(itemId) {
    if (!itemId) return;
    markViewed(itemId);
    const titleEl = document.querySelector("h1.x-item-title__mainTitle, .x-item-title, h1");
    const pageTitle = (titleEl && titleEl.textContent || document.title || "").trim();
    const known = matchedKnownGraders(pageTitle);
    const specGrader = graderFromItemDoc(document);
    let rawCacheVal;
    let hasRawCache = false;
    let docFound = null;
    const parseRawCache = (raw) => {
      if (raw === void 0 || raw === null) return {};
      try {
        return typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch (e) {
        warn("storage read failed", e);
        return {};
      }
    };
    const isUnrelatedCandidate = !known.length && !(specGrader && specGrader.known);
    if (isUnrelatedCandidate) {
      const skipWithoutCache = !!(specGrader && specGrader.unsupported) || !(docFound = certsFromItemDoc(document, null, ALL_GRADERS, specGrader)).c.length;
      if (skipWithoutCache) {
        rawCacheVal = await store.getRaw("cache");
        hasRawCache = true;
        if (rawCacheVal === void 0 || rawCacheVal === null) return;
        if (typeof rawCacheVal === "string" && !rawCacheVal.includes(`"${itemId}"`)) return;
      }
    }
    const [rawCache] = await Promise.all([
      hasRawCache ? Promise.resolve(parseRawCache(rawCacheVal)) : store.get("cache", {}),
      loadSettings()
    ]);
    appState.cache = loadCleanCache(rawCache);
    window.__psaCertFinder = {
      get cache() {
        return appState.cache;
      },
      settings: () => appState.settings,
      itemId
    };
    const cached = appState.cache[itemId];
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
      allowed = GRADERS.some((g) => appState.settings.graders[g.id]) ? appState.settings.graders : ALL_GRADERS;
    }
    if (!cached && !known.length && !(specGrader && specGrader.known)) {
      if (!docFound) docFound = certsFromItemDoc(document, null, ALL_GRADERS, specGrader);
      if (!docFound.c.length) return;
    }
    injectCss();
    buildPanel();
    const badge = document.createElement("psa-cf-badge");
    badge.className = "psa-cf-badge";
    const isItemBelow = () => MOBILE || window.innerWidth <= 768;
    const mountItemBadge = () => {
      const host = findItemMediaHost();
      if (!host) return false;
      if (isItemBelow()) {
        if (badge.previousElementSibling !== host) host.insertAdjacentElement("afterend", badge);
      } else {
        if (getComputedStyle(host).position === "static") host.style.position = "relative";
        if (badge.parentElement !== host) host.appendChild(badge);
      }
      return true;
    };
    mountItemBadge();
    new MutationObserver((muts) => {
      if (badge.isConnected) return;
      if (muts.every(isOwnMutation)) return;
      mountItemBadge();
    }).observe(document.body, { childList: true, subtree: true });
    let itemState = "scanning";
    let currentEntry = null;
    let currentErr = "";
    let currentProgress = "";
    const renderItemBadge = (state = itemState, entry = currentEntry, errMsg = currentErr, progress = currentProgress) => {
      itemState = state;
      currentEntry = entry;
      currentErr = errMsg;
      currentProgress = progress;
      if (!badge.isConnected) mountItemBadge();
      let cls = "";
      let title = "";
      const nodes = [];
      if (state === "scanning") {
        nodes.push(progress ? `Reading cert (${progress})…` : "Reading cert…");
      } else if (state === "error") {
        cls = "psa-cf-error psa-cf-tap";
        nodes.push("Error · tap to retry");
        title = errMsg;
      } else if (entry && entry.c.length) {
        const entryGrader = entry.g || "PSA";
        if (entryGrader !== "PSA") {
          const hasRange = appState.settings.min != null || appState.settings.max != null;
          cls = hasRange ? "psa-cf-match" : "psa-cf-norange";
          nodes.push(`${entryGrader}: `);
          appendCertLinks(nodes, entry.c, entryGrader);
          title = `Found via ${entry.s || "scan"}. Tap the number to open the ${entryGrader} cert page.`;
        } else {
          const flags = entry.c.map((c) => inRange(c));
          const anyMatch = flags.some((f) => f === true);
          cls = flags[0] === null ? "psa-cf-norange" : anyMatch ? "psa-cf-match" : "psa-cf-nomatch";
          const prefix = flags[0] === null || anyMatch ? "PSA: " : "Out of range: ";
          nodes.push(prefix);
          appendCertLinks(nodes, entry.c, "PSA");
          title = `Found via ${entry.s || "scan"}. Tap the number to verify on psacard.com.`;
        }
      } else {
        cls = "psa-cf-none";
        nodes.push("No cert found");
        title = "No readable barcode/QR in the photos and no cert number in the listing details.";
      }
      if (state === "result") {
        const mktCtx = {
          itemId,
          epid: epidOfUrl(location.href),
          title: pageTitle,
          grader: entry && entry.c.length ? entry.g || "PSA" : specGrader && specGrader.known || hint || null,
          certs: entry && entry.c.length ? entry.c : []
        };
        nodes.push(makeMarketButton(mktCtx), makeCardLadderButton(mktCtx));
      }
      const belowCls = isItemBelow() ? " psa-cf-item-below" : "";
      badge.className = cls ? `psa-cf-badge ${cls}${belowCls}` : `psa-cf-badge${belowCls}`;
      badge.title = title;
      badge.replaceChildren(...nodes.map((n) => typeof n === "string" ? document.createTextNode(n) : n));
    };
    appState.onRenderAllExtra = () => renderItemBadge();
    const runScan = async () => {
      renderItemBadge("scanning", null, "", "");
      try {
        const fromTitle = certsFromLabelledText(pageTitle, allowed);
        if (fromTitle.c.length) {
          const entry2 = { g: fromTitle.g, c: fromTitle.c, s: "listing title", i: cached && cached.i || null, d: true, t: Date.now() };
          await saveItemCacheEntry(itemId, entry2);
          renderItemBadge("result", entry2, "", "");
          return;
        }
        const fromDoc = docFound || certsFromItemDoc(document, null, allowed, specGrader);
        docFound = null;
        if (fromDoc.c.length) {
          const entry2 = { g: fromDoc.g, c: fromDoc.c, s: "listing details", i: cached && cached.i || null, d: true, t: Date.now() };
          await saveItemCacheEntry(itemId, entry2);
          renderItemBadge("result", entry2, "", "");
          return;
        }
        if (!known.length && !(specGrader && specGrader.known) && isExplicitlyUngraded(document)) {
          const entry2 = { g: null, c: [], s: null, i: cached && cached.i || null, d: true, t: Date.now() };
          await saveItemCacheEntry(itemId, entry2);
          renderItemBadge("result", entry2, "", "");
          return;
        }
        let galleryIds = galleryImageIds(document);
        if (!galleryIds.length) {
          await sleep(500);
          galleryIds = galleryImageIds(document);
        }
        const canSkipFirst = cached && isFresh(cached) && cached.i && (!known.length || known.every((id) => appState.settings.graders[id]));
        const toScan = (canSkipFirst ? galleryIds.filter((id) => id !== cached.i) : galleryIds).slice(0, MAX_DEEP_PHOTOS + 1);
        let found = { g: null, c: [] };
        let source = null;
        let lastErr = null;
        for (let i = 0; i < toScan.length; i++) {
          if (toScan.length > 1) renderItemBadge("scanning", null, "", `${i + 1}/${toScan.length}`);
          try {
            const res = await scanPhoto(toScan[i], hint, allowed);
            if (res.c.length) {
              found = res;
              source = i === 0 && !canSkipFirst ? "barcode in main photo" : "another listing photo";
              break;
            }
          } catch (e) {
            lastErr = e;
            log("item photo scan failed", itemId, toScan[i], e);
          }
        }
        if (!found.c.length && lastErr && toScan.length === 1) throw lastErr;
        const entry = { g: found.g, c: found.c, s: source, i: galleryIds[0] || cached && cached.i || null, d: true, t: Date.now() };
        await saveItemCacheEntry(itemId, entry);
        renderItemBadge("result", entry, "", "");
      } catch (e) {
        warn("item page scan failed", itemId, e);
        renderItemBadge("error", null, e && e.message ? e.message : "scan failed", "");
      }
    };
    badge.addEventListener("click", (e) => {
      e.stopPropagation();
      if (e.target.closest("a, .psa-cf-mkt-btn")) return;
      e.preventDefault();
      if (itemState === "error") runScan();
    });
    const cacheGraderConflict = !!(specGrader && specGrader.known && cached && cached.c.length && (cached.g || "PSA") !== specGrader.known);
    if (cached && isFresh(cached) && !cacheGraderConflict && (cached.c.length > 0 || cached.d)) {
      renderItemBadge("result", cached);
      return;
    }
    await runScan();
  }

  // src/ebay/scanner.js
  async function deepScan(itemId, triedImgIds, hint = null, allowed = appState.settings.graders) {
    const html = await fetchItemPage(itemId);
    const doc = new DOMParser().parseFromString(html, "text/html");
    const specGrader = graderFromItemDoc(doc, html);
    if (specGrader && specGrader.unsupported) return { g: null, c: [], s: null };
    const effectiveAllowed = specGrader && specGrader.known ? { [specGrader.known]: true } : allowed;
    const effectiveHint = specGrader && specGrader.known || hint;
    const fromText = certsFromItemDoc(doc, html, effectiveAllowed, specGrader);
    if (fromText.c.length) return { g: fromText.g, c: fromText.c, s: "listing details" };
    if (!effectiveHint && isExplicitlyUngraded(doc)) return { g: null, c: [], s: null };
    if (specGrader && specGrader.known && !allowed[specGrader.known]) return { g: null, c: [], s: null };
    const tried = new Set(triedImgIds || []);
    const photos = galleryImageIds(doc).filter((id) => !tried.has(id)).slice(0, MAX_DEEP_PHOTOS);
    for (const photoId of photos) {
      const res = await scanPhoto(photoId, effectiveHint, effectiveAllowed);
      if (res.c.length) return { g: res.g, c: res.c, s: "another listing photo" };
    }
    return { g: null, c: [], s: null };
  }
  var io = null;
  function getIntersectionObserver() {
    if (!io) {
      io = new IntersectionObserver((entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          io.unobserve(e.target);
          const rec = elToRec.get(e.target);
          if (rec && rec.el.isConnected) start(rec);
        }
      }, { rootMargin: `${LOOKAHEAD_PX}px 0px` });
    }
    return io;
  }
  function enqueueDeep(itemId, triedImgIds, hint = null, allowed = appState.settings.graders) {
    if (inflight.has(itemId) || status.deepPaused) return;
    inflight.set(itemId, "deep");
    setView(itemId, "deepQueued");
    deepQueue.push(async () => {
      try {
        if (status.deepPaused) {
          setView(itemId, "result");
          return;
        }
        setView(itemId, "deep");
        const cached = appState.cache[itemId];
        const tried = triedImgIds && triedImgIds.length ? triedImgIds : cached && cached.i ? [cached.i] : [];
        const r = await deepScan(itemId, tried, hint, allowed);
        setResult(itemId, { g: r.g, c: r.c, s: r.s, d: true });
      } catch (e) {
        if (e && e.botCheck) {
          status.deepPaused = true;
          status.notice = "eBay asked for a verification check, so listing checks are paused. Open any listing normally to clear it, then reload this page.";
          warn("deep scan paused (bot check)", itemId, e);
          setView(itemId, "result");
        } else if (e && (e.httpStatus === 404 || e.httpStatus === 410)) {
          warn("deep scan failed", itemId, e);
          setResult(itemId, { c: [], s: null, d: true, e: e.message });
        } else {
          warn("deep scan failed (transient)", itemId, e);
          setView(itemId, "error", e && e.message ? e.message : "listing check failed");
        }
      } finally {
        inflight.delete(itemId);
        updatePanel();
      }
    });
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
          setView(itemId, "waitingImg");
          return;
        }
        setResult(itemId, { g: null, c: [], s: null, i: null, d: false });
        enqueueDeep(itemId, [], hint, allowed);
        return;
      }
      setView(itemId, "scanning");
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
            source = i === 0 ? "barcode in main photo" : "another card photo";
            break;
          }
        } catch (e) {
          if (i === 0 && toTry.length === 1) throw e;
          log("card photo scan failed", itemId, toTry[i], e);
          if (i === toTry.length - 1 && !found.c.length) throw e;
        }
      }
      setResult(itemId, { g: found.g, c: found.c, s: source, i: imgIds[0], d: false });
      inflight.delete(itemId);
      if (!found.c.length) enqueueDeep(itemId, tried, hint, allowed);
    } catch (e) {
      inflight.delete(itemId);
      warn("scan failed", itemId, e);
      setView(itemId, "error", e.message);
    }
  }
  function start(rec) {
    const { itemId } = rec;
    const { settings, cache } = appState;
    const excl = excludedGrader(rec.title);
    if (excl) {
      rec.view = "excluded";
      rec.msg = excl;
      render(rec);
      updatePanel();
      return;
    }
    const lang = !IS_WATCHLIST && settings.englishOnly ? nonEnglishLang(rec.title) : null;
    if (lang) {
      rec.view = "nonEnglish";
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
      rec.view = "result";
      rec.msg = "";
      render(rec);
      if (!cached.c.length && !cached.d) enqueueDeep(itemId, imgIds, hintGrader(rec.title), allowed);
      return;
    }
    if (inflight.has(itemId)) {
      const active = (recsById.get(itemId) || []).find((r) => r !== rec && r.view !== "idle");
      if (active) {
        rec.view = active.view;
        rec.msg = active.msg;
        render(rec);
      }
      return;
    }
    const fromTitle = certsFromLabelledText(rec.title, allowed);
    if (fromTitle.c.length) {
      setResult(itemId, { g: fromTitle.g, c: fromTitle.c, s: "listing title", i: imgId });
      return;
    }
    inflight.set(itemId, "scan");
    setView(itemId, "queued");
    scanQueue.push(() => scanMain(rec));
  }
  function scanVisibleIdle() {
    const toStartIdle = [];
    const toStartWaiting = [];
    let vw = 0;
    let vh = 0;
    let hasVp = false;
    recsById.forEach((recs) => {
      for (const rec of recs) {
        if (rec.view !== "idle" && rec.view !== "waitingImg") continue;
        if (!rec.el.isConnected) continue;
        if (rec.view === "idle") {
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
    const observer = getIntersectionObserver();
    for (const rec of toStartIdle) {
      observer.unobserve(rec.el);
      start(rec);
    }
    for (const rec of toStartWaiting) start(rec);
  }
  function pruneDisconnected() {
    const observer = getIntersectionObserver();
    recsById.forEach((recs, id) => {
      for (let i = recs.length - 1; i >= 0; i--) {
        if (!recs[i].el.isConnected) {
          observer.unobserve(recs[i].el);
          recs.splice(i, 1);
        }
      }
      if (!recs.length) recsById.delete(id);
    });
  }
  function findCards() {
    pruneDisconnected();
    const observer = getIntersectionObserver();
    const toMount = [];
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
        epid: epidOfUrl(a.getAttribute("href")),
        title: (titleEl || a).textContent.trim(),
        view: "idle",
        msg: "",
        noImgTries: 0
      };
      elToRec.set(card, rec);
      if (!recsById.has(itemId)) recsById.set(itemId, []);
      recsById.get(itemId).push(rec);
      toMount.push(rec);
      observer.observe(card);
    }
    if (toMount.length) mountBadges(toMount);
    scanVisibleIdle();
    updatePanel();
  }
  function setupViewedTracking() {
    const onNav = (e) => {
      if (e.type === "auxclick" && e.button !== 1) return;
      const a = e.target && e.target.closest && e.target.closest('a[href*="/itm/"]');
      if (!a || a.closest(".psa-cf-badge, #psa-cf-panel, #psa-cf-mkt-pop")) return;
      const id = itemIdOf(a);
      if (id) markViewed(id);
    };
    document.addEventListener("click", onNav, true);
    document.addEventListener("auxclick", onNav, true);
    let syncInflight = false;
    let lastSyncAt = 0;
    const syncViewed = async () => {
      const now = Date.now();
      if (syncInflight || now - lastSyncAt < 300) return;
      syncInflight = true;
      lastSyncAt = now;
      try {
        const latest = loadCleanViewed(await store.get("viewed", {}));
        const changedIds = [];
        for (const [k, v] of Object.entries(latest)) {
          if (appState.viewed[k] !== v) {
            appState.viewed[k] = v;
            changedIds.push(k);
          }
        }
        if (changedIds.length && appState.settings.dimViewed) {
          for (const id of changedIds) {
            (recsById.get(id) || []).forEach(render);
          }
          if (appState.onRenderAllExtra) appState.onRenderAllExtra();
        }
      } finally {
        syncInflight = false;
      }
    };
    window.addEventListener("focus", syncViewed);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") syncViewed();
    });
  }
  async function runSearchOrWatchlistPage() {
    setUiCallbacks({ render, updatePanel });
    setScannerHooks({
      start,
      enqueueDeep,
      observeCard: (elNode) => getIntersectionObserver().observe(elNode),
      scanVisibleIdle
    });
    await loadSettings();
    appState.cache = loadCleanCache(await store.get("cache", {}));
    appState.viewed = loadCleanViewed(await store.get("viewed", {}));
    injectCss();
    buildPanel();
    if (!IS_WATCHLIST) setupTouchReveal();
    setupViewedTracking();
    findCards();
    let findTimer = null;
    const scheduleFindCards = () => {
      if (findTimer) return;
      findTimer = setTimeout(() => {
        findTimer = null;
        findCards();
      }, 250);
    };
    new MutationObserver((muts) => {
      if (muts.every(isOwnMutation)) return;
      scheduleFindCards();
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-hidden", "src", "srcset", "data-src", "data-defer-load"]
    });
    let scrollTimer = null;
    const onScroll = () => {
      if (scrollTimer) return;
      scrollTimer = setTimeout(() => {
        scrollTimer = null;
        scanVisibleIdle();
      }, 250);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("pagehide", flushCache);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushCache();
    });
    warmDecoder();
    window.__psaCertFinder = {
      get cache() {
        return appState.cache;
      },
      settings: () => appState.settings,
      status,
      recsById,
      _debug: { loadPhoto, findLabel, grab, getDecoder, getWorkerDecoder, certFromBarcode, cardImageIds, findCards }
    };
    log("started", { cards: recsById.size, mobile: MOBILE });
  }

  // src/centering/engine.js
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
    function rgbDist(r1, g1, b1, r2, g2, b2) {
      const dr = r1 - r2;
      const dg = g1 - g2;
      const db = b1 - b2;
      return Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db) * 1.732;
    }
    function luma(r, g, b) {
      return 0.299 * r + 0.587 * g + 0.114 * b;
    }
    function sampleStripRGB(data, W, H, x, y, alongX, halfSpan = 2) {
      let r = 0, g = 0, b = 0, n = 0;
      if (alongX) {
        const xi = clamp(Math.round(x), 0, W - 1);
        const y0 = clamp(Math.round(y) - halfSpan, 0, H - 1);
        const y1 = clamp(Math.round(y) + halfSpan, 0, H - 1);
        for (let yy = y0; yy <= y1; yy++) {
          const i = (yy * W + xi) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          n++;
        }
      } else {
        const yi = clamp(Math.round(y), 0, H - 1);
        const x0 = clamp(Math.round(x) - halfSpan, 0, W - 1);
        const x1 = clamp(Math.round(x) + halfSpan, 0, W - 1);
        for (let xx = x0; xx <= x1; xx++) {
          const i = (yi * W + xx) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          n++;
        }
      }
      return n ? [r / n, g / n, b / n] : [0, 0, 0];
    }
    function robustLineFit(pts, inlierTol = 2.5) {
      if (!pts.length) return null;
      if (pts.length < 3) {
        const a2 = median(pts.map((p) => p.pos));
        return { a: a2, b: 0, inlierFrac: 1, mad: 0, count: pts.length, inliers: pts };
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
      b = clamp(b, -0.105, 0.105);
      let a = median(pts.map((p) => p.pos - b * p.t));
      const res0 = pts.map((p) => Math.abs(p.pos - (a + b * p.t)));
      const mad0 = median(res0);
      const tol = Math.min(4, Math.max(inlierTol, mad0 * 2));
      const inliers = pts.filter((p) => Math.abs(p.pos - (a + b * p.t)) <= tol);
      if (inliers.length >= 3) {
        let mt = 0, mp = 0;
        for (const p of inliers) {
          mt += p.t;
          mp += p.pos;
        }
        mt /= inliers.length;
        mp /= inliers.length;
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
        at(t) {
          return this.a + this.b * t;
        }
      };
    }
    function fitLineWithFixedSlope(pts, b, inlierTol = 2) {
      if (!pts || !pts.length) return null;
      const rawA = pts.map((p) => p.pos - b * p.t);
      let a = median(rawA);
      const res0 = rawA.map((v) => Math.abs(v - a));
      const mad0 = median(res0);
      const tol = Math.min(4, Math.max(inlierTol, mad0 * 2));
      const inliers = pts.filter((p) => Math.abs(p.pos - b * p.t - a) <= tol);
      if (inliers.length >= 3) {
        let sum = 0;
        for (const p of inliers) sum += p.pos - b * p.t;
        a = sum / inliers.length;
      }
      const res = inliers.map((p) => Math.abs(p.pos - b * p.t - a));
      return {
        a,
        b,
        inlierFrac: inliers.length / pts.length,
        mad: median(res),
        count: inliers.length,
        total: pts.length,
        pts,
        at(t) {
          return this.a + this.b * t;
        }
      };
    }
    function solveRigidCardAngle(fitsMap) {
      const samples = [];
      for (const side of ["L", "R", "T", "B"]) {
        const f = fitsMap[side];
        if (!f || f.count < 6) continue;
        const isLR = side === "L" || side === "R";
        const theta = isLR ? -f.b : f.b;
        const w = (isLR ? 1.35 : 1) * f.inlierFrac * (f.count / Math.max(f.total || 25, 1)) / (f.mad + 0.35);
        samples.push({ theta, w });
      }
      if (!samples.length) return 0;
      samples.sort((a, b) => a.theta - b.theta);
      const totalW = samples.reduce((s, x) => s + x.w, 0);
      let acc = 0;
      let med = samples[0].theta;
      for (const s of samples) {
        acc += s.w;
        if (acc >= totalW * 0.5) {
          med = s.theta;
          break;
        }
      }
      let num = 0, den = 0;
      for (const s of samples) {
        if (Math.abs(s.theta - med) <= 6e-3) {
          num += s.theta * s.w;
          den += s.w;
        }
      }
      return clamp(den > 0 ? num / den : med, -0.085, 0.085);
    }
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
      const getT = (i) => isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
      const tStart = 0.5 * (getT(0) + getT(third - 1));
      const tEnd = 0.5 * (getT(n - third) + getT(n - 1));
      const dt = tEnd - tStart;
      if (Math.abs(dt) < 40) return null;
      const posStart = pStart.coords[0] + pStart.dir * kStart;
      const posEnd = pEnd.coords[0] + pEnd.dir * kEnd;
      return { b: clamp((posEnd - posStart) / dt, -0.085, 0.085), count: 10, total: 10, inlierFrac: 1, mad: 0.8 };
    }
    function detectSlabBox(img) {
      const { width: W, height: H, data } = img;
      const bgR = [], bgG = [], bgB = [];
      const cw = Math.max(4, Math.round(W * 0.015));
      const ch = Math.max(4, Math.round(H * 0.01));
      for (const [x02, y02] of [[0, 0], [W - cw, 0], [0, H - ch], [W - cw, H - ch]]) {
        for (let y = y02; y < y02 + ch; y += 2) {
          for (let x = x02; x < x02 + cw; x += 2) {
            const i = (y * W + x) * 4;
            bgR.push(data[i]);
            bgG.push(data[i + 1]);
            bgB.push(data[i + 2]);
          }
        }
      }
      const br = median(bgR), bg = median(bgG), bb = median(bgB);
      const bgLuma = luma(br, bg, bb);
      const findEdge = (side) => {
        const hits = [];
        for (let k = 0; k < 9; k++) {
          const frac = 0.28 + 0.44 * k / 8;
          if (side === "L" || side === "R") {
            const y = Math.round(H * frac);
            const start2 = side === "L" ? 0 : W - 1;
            const step = side === "L" ? 1 : -1;
            const limit = Math.round(W * 0.15);
            for (let d = 0; d < limit; d++) {
              const x = start2 + step * d;
              const i = (y * W + x) * 4;
              if (rgbDist(data[i], data[i + 1], data[i + 2], br, bg, bb) > 22) {
                hits.push(x);
                break;
              }
            }
          } else {
            const x = Math.round(W * frac);
            const start2 = side === "T" ? 0 : H - 1;
            const step = side === "T" ? 1 : -1;
            const limit = Math.round(H * 0.12);
            for (let d = 0; d < limit; d++) {
              const y = start2 + step * d;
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
      if (sw < W * 0.72 || sh < H * 0.75) {
        return { x0: 0, x1: W - 1, y0: 0, y1: H - 1, w: W, h: H, bgLuma };
      }
      return { x0, x1, y0, y1, w: sw, h: sh, bgLuma };
    }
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
    function refinePeak(sig, idx) {
      if (idx <= 0 || idx >= sig.length - 1) return idx;
      const y0 = sig[idx - 1], y1 = sig[idx], y2 = sig[idx + 1];
      const denom = 2 * (y0 - 2 * y1 + y2);
      if (Math.abs(denom) < 1e-9) return idx;
      const delta = clamp((y0 - y2) / denom, -0.5, 0.5);
      return idx + delta;
    }
    function extractInwardProfile(data, W, H, slab, side, fracAlong, halfSpan = 2) {
      let xStart, yStart, dx, dy, steps, alongX;
      if (side === "L") {
        xStart = Math.round(slab.x0 + slab.w * 0.06);
        yStart = Math.round(slab.y0 + slab.h * fracAlong);
        dx = 1;
        dy = 0;
        steps = Math.round(slab.w * 0.19);
        alongX = true;
      } else if (side === "R") {
        xStart = Math.round(slab.x1 - slab.w * 0.06);
        yStart = Math.round(slab.y0 + slab.h * fracAlong);
        dx = -1;
        dy = 0;
        steps = Math.round(slab.w * 0.19);
        alongX = true;
      } else if (side === "T") {
        xStart = Math.round(slab.x0 + slab.w * fracAlong);
        yStart = Math.round(slab.y0 + slab.h * 0.22);
        dx = 0;
        dy = 1;
        steps = Math.round(slab.h * 0.14);
        alongX = false;
      } else {
        xStart = Math.round(slab.x0 + slab.w * fracAlong);
        yStart = Math.round(slab.y1 - slab.h * 0.03);
        dx = 0;
        dy = -1;
        steps = Math.round(slab.h * 0.14);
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
        R[k] = r;
        G[k] = g;
        B[k] = b;
        coords[k] = alongX ? x : y;
      }
      return { coords, R, G, B, dir: alongX ? dx : dy, steps };
    }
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
    function classifyBackAndBorderColor(sideMedians, slab) {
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
          median(darkHalf.map((p) => p[2]))
        ];
      } else if (goldPixels.length >= 16) {
        backType = "japanese_modern";
        borderRGB = [
          median(goldPixels.map((p) => p[0])),
          median(goldPixels.map((p) => p[1])),
          median(goldPixels.map((p) => p[2]))
        ];
      } else {
        borderRGB = [
          median(allMid.map((p) => p[0])),
          median(allMid.map((p) => p[1])),
          median(allMid.map((p) => p[2]))
        ];
        if (luma(borderRGB[0], borderRGB[1], borderRGB[2]) < 75) backType = "japanese_vintage";
      }
      return { backType, borderRGB };
    }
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
    function findMedianBackOuterEdge(medProf, backType, spanPx, side, borderRGB) {
      const { R, G, B, steps } = medProf;
      const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
      const grad = profileGrad(sR, sG, sB);
      const kMin = clamp(Math.round(spanPx * (side === "B" ? 0.036 : side === "T" ? 0.022 : 6e-3)), 3, steps - 25);
      const kMax = clamp(Math.round(spanPx * (side === "B" ? 0.112 : 0.105)), kMin + 8, steps - 15);
      const runLen = 10;
      if (backType === "english_blue") {
        const runs = [];
        for (let k = kMin; k <= kMax; k++) {
          let ok = true;
          let satSum = 0, rSum = 0, gSum = 0, bSum = 0;
          for (let j = 0; j < runLen && k + j < steps; j++) {
            const r = sR[k + j], g = sG[k + j], b = sB[k + j];
            const bs = blueSat(r, g, b);
            const lm = luma(r, g, b);
            if (bs < 0.28 || b < 30 || lm > 172) {
              ok = false;
              break;
            }
            satSum += bs;
            rSum += r;
            gSum += g;
            bSum += b;
          }
          if (ok) {
            let kStart = k;
            let walked = 0;
            if (side === "B") {
              while (kStart > kMin && walked < 14) {
                const prev = kStart - 1;
                const pr = sR[prev], pg = sG[prev], pb = sB[prev];
                const pbs = blueSat(pr, pg, pb), plm = luma(pr, pg, pb);
                if (pbs >= 0.14 && pb >= 60 && plm <= 168) {
                  kStart = prev;
                  walked++;
                } else break;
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
              if (grad[j] > bestG) {
                bestG = grad[j];
                pk = j;
              }
            }
            const kRef = refinePeak(grad, pk);
            const avgR = rSum / runLen, avgG = gSum / runLen, avgB = bSum / runLen;
            const distBorder = borderRGB ? rgbDist(avgR, avgG, avgB, borderRGB[0], borderRGB[1], borderRGB[2]) : 0;
            if (!runs.length || kRef - runs[runs.length - 1].k >= 8) {
              runs.push({ k: kRef, avgSat: satSum / runLen, distBorder, glareEntry: kStart < k });
            }
            let runMinLum = 255;
            while (k <= kMax) {
              const r = sR[k], g = sG[k], b = sB[k];
              const lm = luma(r, g, b), bs = blueSat(r, g, b);
              if (lm < runMinLum) runMinLum = lm;
              if (bs < 0.24 || b < 34 || lm > 172 || lm > 135 && bs < 0.3 || lm > Math.max(runMinLum + 38, 76) && bs < 0.58) break;
              k++;
            }
          }
        }
        const tryGlarePass = (searchMax) => {
          for (let k = kMin; k <= searchMax; k++) {
            let ok = true;
            let satSum = 0;
            for (let j = 0; j < runLen && k + j < steps; j++) {
              const r = sR[k + j], g = sG[k + j], b = sB[k + j];
              const bs = blueSat(r, g, b);
              if (bs < 0.14 || b < 45 || luma(r, g, b) > 225) {
                ok = false;
                break;
              }
              satSum += bs;
            }
            if (!ok) continue;
            const preIdx = Math.max(1, k - 6);
            const preBs = blueSat(sR[preIdx], sG[preIdx], sB[preIdx]);
            const preLum = luma(sR[preIdx], sG[preIdx], sB[preIdx]);
            const curLum = luma(sR[k + 4], sG[k + 4], sB[k + 4]);
            if (satSum / runLen - preBs < 0.08 && preLum - curLum < 25) continue;
            let pk = k, bestG = -1;
            for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
              if (grad[j] > bestG) {
                bestG = grad[j];
                pk = j;
              }
            }
            return { k: refinePeak(grad, pk), glare: true };
          }
          return null;
        };
        if (runs.length) {
          let chosen = runs[0];
          for (let i = 0; i < runs.length - 1; i++) {
            const rA = runs[i], rB = runs[i + 1];
            let hasSlabGap = false;
            for (let k = Math.round(rA.k) + 3; k < Math.round(rB.k); k++) {
              const lm = luma(sR[k], sG[k], sB[k]);
              const bs = blueSat(sR[k], sG[k], sB[k]);
              if (lm < 24 && sB[k] < 42 || bs < 0.18 || lm > 120 && bs < 0.32 || lm > 72 && bs < 0.55 && rB.avgSat >= rA.avgSat + 0.08) {
                hasSlabGap = true;
                break;
              }
            }
            const muchBetterBorder = rA.distBorder > 45 && rB.distBorder < rA.distBorder - 20;
            if (hasSlabGap && rB.avgSat >= rA.avgSat - 0.05 || muchBetterBorder) {
              chosen = rB;
            } else {
              break;
            }
          }
          const deepThresh = spanPx * 0.085;
          if (chosen.k > deepThresh) {
            const glareHit = tryGlarePass(Math.min(Math.round(chosen.k) - 15, Math.round(spanPx * 0.07)));
            if (glareHit) return glareHit;
          }
          return { k: chosen.k, glare: Boolean(chosen.glareEntry) };
        }
        return tryGlarePass(kMax);
      }
      if (backType === "japanese_modern") {
        for (let k = kMin; k <= kMax; k++) {
          let hits = 0;
          for (let j = 0; j < 9 && k + j < steps; j++) {
            const r = sR[k + j], g = sG[k + j], b = sB[k + j];
            if (goldSat(r, g, b) >= 0.14 && r >= 55) hits++;
          }
          if (hits >= 7 && goldSat(sR[k], sG[k], sB[k]) >= 0.12 && sR[k] >= 55) {
            let pk = k, bestG = -1;
            for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
              if (grad[j] > bestG) {
                bestG = grad[j];
                pk = j;
              }
            }
            return { k: refinePeak(grad, pk), glare: false };
          }
        }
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
              if (grad[j] > bestG) {
                bestG = grad[j];
                pk = j;
              }
            }
            return { k: refinePeak(grad, pk), glare: true };
          }
        }
        return null;
      }
      for (let k = kMin; k <= kMax; k++) {
        let ok = true;
        for (let j = 0; j < runLen && k + j < steps; j++) {
          if (luma(sR[k + j], sG[k + j], sB[k + j]) > 65) {
            ok = false;
            break;
          }
        }
        if (ok) {
          let pk = k, bestG = -1;
          for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
            if (grad[j] > bestG) {
              bestG = grad[j];
              pk = j;
            }
          }
          return { k: refinePeak(grad, pk), glare: false };
        }
      }
      return null;
    }
    function findMedianBackInnerEdge(medProf, backType, kOutMed, spanPx) {
      const { R, G, B, steps } = medProf;
      const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
      const grad = profileGrad(sR, sG, sB);
      const k0 = Math.round(kOutMed);
      if (backType === "japanese_modern") {
        const hi = Math.min(steps - 3, Math.round(k0 + spanPx * 0.11));
        for (let k = Math.max(3, k0 + 8); k <= hi; k++) {
          const prev = sR[k - 1] - sB[k - 1];
          const cur = sR[k] - sB[k];
          if (prev >= 0 && cur < 0) return k - 1 + prev / (prev - cur);
        }
        return -1;
      }
      const p0 = clamp(k0 + 6, 2, steps - 5);
      const p1 = clamp(k0 + 18, p0 + 3, steps - 4);
      const locR = median(Array.from(sR.slice(p0, p1 + 1)));
      const locG = median(Array.from(sG.slice(p0, p1 + 1)));
      const locB = median(Array.from(sB.slice(p0, p1 + 1)));
      const locLum = luma(locR, locG, locB);
      const sMin = clamp(k0 + 15, p0 + 4, steps - 5);
      const sMax = clamp(Math.round(k0 + spanPx * 0.078), sMin + 4, steps - 4);
      const posDLum = new Float64Array(steps);
      for (let k = 2; k < steps - 2; k++) {
        const lPrev = luma(sR[k - 2], sG[k - 2], sB[k - 2]);
        const lNext = luma(sR[k + 2], sG[k + 2], sB[k + 2]);
        posDLum[k] = Math.max(0, lNext - lPrev);
      }
      let maxStep = 0;
      for (let k = sMin; k <= sMax; k++) {
        if (posDLum[k] > maxStep) maxStep = posDLum[k];
      }
      const glareBorder = locLum > 90;
      const stepThresh = Math.min(14, Math.max(glareBorder ? 3.5 : 5.5, maxStep * 0.3));
      for (let k = sMin; k <= sMax; k++) {
        const k4 = Math.min(steps - 2, k + 4);
        const dRgb = rgbDist(sR[k + 2], sG[k + 2], sB[k + 2], locR, locG, locB);
        const dL2 = luma(sR[k + 2], sG[k + 2], sB[k + 2]) - locLum;
        const pinstripeDip = !glareBorder && luma(sR[k - 2], sG[k - 2], sB[k - 2]) < locLum - 4 && luma(sR[k4], sG[k4], sB[k4]) > locLum + 3;
        if (posDLum[k] >= stepThresh && (dL2 > (glareBorder ? 3 : 5) || pinstripeDip) || dRgb > (glareBorder ? 14 : 22) && dL2 > 3.5) {
          let pk = k, bestG = -1;
          for (let j = Math.max(sMin, k - 2); j <= Math.min(sMax, k + 4); j++) {
            const sc = posDLum[j] + 0.5 * grad[j];
            if (sc > bestG) {
              bestG = sc;
              pk = j;
            }
          }
          return refinePeak(grad, pk);
        }
      }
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
            if (sv[i] > bestV) {
              bestV = sv[i];
              bestDi = i;
            }
          }
          if (bestDi >= 0 && bestV >= medProf.profs.length * 2.5) {
            return k0 + dMin + refinePeak(sv, bestDi);
          }
        }
      }
      return -1;
    }
    function findBackEdgesOnProfile(prof, backType, kOutMed, kInMed, spanPx, glare = false, win = 5, borderRGB = null) {
      const { coords, R, G, B, dir, steps } = prof;
      const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
      const grad = profileGrad(sR, sG, sB);
      const backWin = backType === "english_blue" ? Math.min(win, 4) : Math.max(win, 8);
      const inWin = Math.max(win, 8);
      const oMin = clamp(Math.round(kOutMed) - backWin, 2, steps - 12);
      const oMax = clamp(Math.round(kOutMed) + inWin, oMin + 2, steps - 8);
      let kOut = -1;
      if (backType === "english_blue") {
        const borderSat = borderRGB ? blueSat(borderRGB[0], borderRGB[1], borderRGB[2]) : 0.6;
        const passes = glare ? [[0.14, 228]] : [[clamp(borderSat * 0.52, 0.26, 0.46), 174], [0.24, 174]];
        const minB = 26;
        for (const [minSat, maxLum] of passes) {
          for (let k = oMin; k <= oMax; k++) {
            let ok = true;
            for (let j = 0; j < 6 && k + j < steps; j++) {
              const r = sR[k + j], g = sG[k + j], b = sB[k + j];
              if (blueSat(r, g, b) < minSat || b < minB || luma(r, g, b) > maxLum) {
                ok = false;
                break;
              }
            }
            if (ok) {
              let pk = k, bestG = -1;
              for (let j = Math.max(2, k - 2); j <= Math.min(steps - 3, k + 1); j++) {
                if (grad[j] > bestG) {
                  bestG = grad[j];
                  pk = j;
                }
              }
              kOut = refinePeak(grad, pk);
              break;
            }
          }
          if (kOut >= 0) break;
        }
      } else if (backType === "japanese_modern") {
        const gMin = glare ? 0.035 : 0.12;
        const gEntry = glare ? 0.025 : 0.1;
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
              if (grad[j] > bestG) {
                bestG = grad[j];
                pk = j;
              }
            }
            kOut = refinePeak(grad, pk);
            break;
          }
        }
      } else {
        let pk = oMin, bestG = -1;
        for (let k = oMin; k <= oMax; k++) {
          if (grad[k] > bestG) {
            bestG = grad[k];
            pk = k;
          }
        }
        kOut = bestG > 3 ? refinePeak(grad, pk) : -1;
      }
      if (kOut < 0) return null;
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
            kIn = k - 1 + prev / (prev - cur);
            break;
          }
        }
      } else {
        let pk = -1, bestSc = 0;
        for (let k = iMin; k <= iMax; k++) {
          const lPrev = luma(sR[k - 2], sG[k - 2], sB[k - 2]);
          const lNext = luma(sR[k + 2], sG[k + 2], sB[k + 2]);
          const dL = lNext - lPrev;
          if (dL <= 1.5) continue;
          const sc = dL + 0.4 * grad[k];
          if (sc > bestSc) {
            bestSc = sc;
            pk = k;
          }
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
        margin
      };
    }
    function findEnglishBackInnerSwirl(profs, outFit, fracs, slab, isLR, spanPx, glare) {
      const dMin = 18;
      const dMax = Math.round(spanPx * (isLR ? 0.068 : 0.048));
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
          if (preLum > sd.borderLum + preMaxDiff || sd.lum[k - 3] > sd.borderLum + preMaxDiff + 8) continue;
          const postLum = 0.2 * (sd.lum[k + 2] + sd.lum[k + 3] + sd.lum[k + 4] + sd.lum[k + 5] + sd.lum[k + 6]);
          const postFar = 0.2 * (sd.lum[k + 5] + sd.lum[k + 6] + sd.lum[k + 7] + sd.lum[k + 8] + sd.lum[k + 9]);
          const dL = postLum - preLum;
          if (dL < dLMin || postFar - sd.borderLum < farMin || sd.grad[k] < 3.5) continue;
          const w = Math.min(130, dL) * (dL >= 40 ? 1.8 : 0.65);
          sum += w;
        }
        scores[di] = sum;
      }
      const sScores = smooth1D(scores, 1);
      let bestDi = -1, bestSc = 0;
      for (let di = 0; di < dLen; di++) {
        if (sScores[di] > bestSc) {
          bestSc = sScores[di];
          bestDi = di;
        }
      }
      if (bestDi < 0 || bestSc < sliceData.length * 14) return null;
      const dMed = dMin + refinePeak(sScores, bestDi);
      const inPts = [];
      const sliceDLMin = glare ? 3 : 5.5;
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
          if (sc > bestG) {
            bestG = sc;
            pk = k;
          }
        }
        if (pk >= 0) {
          const kIn = refinePeak(sd.grad, pk);
          inPts.push({ t: sd.t, pos: sd.coord0 + sd.dir * kIn });
        }
      }
      if (inPts.length < 6) return null;
      const inFit = robustLineFit(inPts, 2);
      if (!inFit || inFit.count < 6) return null;
      return { inFit, inPts, dMed };
    }
    function analyzeBack(img) {
      const { width: W, height: H, data } = img;
      const slab = detectSlabBox(img);
      const nLR = 31, nTB = 29;
      const fracsLR = Array.from({ length: nLR }, (_, i) => 0.31 + 0.57 * i / (nLR - 1));
      const fracsTB = Array.from({ length: nTB }, (_, i) => 0.18 + 0.64 * i / (nTB - 1));
      const sideMedians = {
        L: medianSideProfile(data, W, H, slab, "L", fracsLR),
        R: medianSideProfile(data, W, H, slab, "R", fracsLR),
        T: medianSideProfile(data, W, H, slab, "T", fracsTB),
        B: medianSideProfile(data, W, H, slab, "B", fracsTB)
      };
      const { backType, borderRGB } = classifyBackAndBorderColor(sideMedians, slab);
      const medInfo = {};
      const initSlopes = {};
      for (const side of ["L", "R", "T", "B"]) {
        const isLR = side === "L" || side === "R";
        const spanPx = isLR ? slab.w : slab.h;
        const fracs = isLR ? fracsLR : fracsTB;
        const med = sideMedians[side];
        const outRes = findMedianBackOuterEdge(med, backType, spanPx, side, borderRGB);
        if (!outRes) {
          medInfo[side] = null;
          continue;
        }
        const kOutMed = outRes.k;
        const kInMed = backType === "english_blue" ? -1 : findMedianBackInnerEdge(med, backType, kOutMed, spanPx);
        if (backType !== "english_blue" && kInMed < 0) {
          medInfo[side] = null;
          continue;
        }
        medInfo[side] = { kOutMed, kInMed, marginMed: kInMed >= 0 ? kInMed - kOutMed : -1, glare: outRes.glare, spanPx, fracs, isLR };
        initSlopes[side] = estimateSideInitialSlope(med.profs, fracs, slab, isLR, kOutMed, (subProf, kC) => {
          const r = findBackEdgesOnProfile(subProf, backType, kC, -1, spanPx, outRes.glare, 18, borderRGB);
          return r ? r.kOut : -1;
        });
      }
      const theta0 = solveRigidCardAngle(initSlopes);
      const rawSides = {};
      for (const side of ["L", "R", "T", "B"]) {
        const info = medInfo[side];
        if (!info) {
          rawSides[side] = null;
          continue;
        }
        const { kOutMed, marginMed, glare, spanPx, fracs, isLR } = info;
        const med = sideMedians[side];
        const b0 = initSlopes[side] ? initSlopes[side].b : isLR ? -theta0 : theta0;
        const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
        if (backType === "english_blue") {
          const outPts2 = [];
          for (let i = 0; i < med.profs.length; i++) {
            const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
            const kPred = kOutMed + med.dir * b0 * (t - midT);
            const hit = findBackEdgesOnProfile(med.profs[i], backType, kPred, -1, spanPx, glare, 5, borderRGB);
            if (hit) outPts2.push({ t, pos: hit.outPos });
          }
          const outFit2 = robustLineFit(outPts2, 2);
          if (!outFit2 || outFit2.count < 8) {
            rawSides[side] = null;
            continue;
          }
          const swirl = findEnglishBackInnerSwirl(med.profs, outFit2, fracs, slab, isLR, spanPx, glare);
          if (swirl) {
            rawSides[side] = { outFit: outFit2, inFit: swirl.inFit, outPts: outPts2, inPts: swirl.inPts };
            continue;
          }
          const kInFallback = findMedianBackInnerEdge(med, backType, kOutMed, spanPx);
          if (kInFallback < 0) {
            rawSides[side] = null;
            continue;
          }
          const fbMargin = kInFallback - kOutMed;
          const inPts2 = [];
          for (let i = 0; i < med.profs.length; i++) {
            const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
            const kPred = (outFit2.at(t) - med.profs[i].coords[0]) * med.profs[i].dir;
            const hit = findBackEdgesOnProfile(med.profs[i], backType, kPred, kPred + fbMargin, spanPx, glare, 5, borderRGB);
            if (hit) inPts2.push({ t, pos: hit.inPos });
          }
          const inFit2 = robustLineFit(inPts2, 2);
          if (!inFit2 || inFit2.count < 6) {
            rawSides[side] = null;
            continue;
          }
          rawSides[side] = { outFit: outFit2, inFit: inFit2, outPts: outPts2, inPts: inPts2 };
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
        const outFit = robustLineFit(outPts, 2);
        const inFit = robustLineFit(inPts, 2);
        if (!outFit || !inFit || outFit.count < 7 || inFit.count < 7) {
          rawSides[side] = null;
          continue;
        }
        rawSides[side] = { outFit, inFit, outPts, inPts };
      }
      const outFitMap = Object.fromEntries(["L", "R", "T", "B"].map((s) => [s, rawSides[s]?.outFit || null]));
      const thetaOut = solveRigidCardAngle(outFitMap);
      const sides = {};
      for (const side of ["L", "R", "T", "B"]) {
        const raw = rawSides[side];
        if (!raw) {
          sides[side] = null;
          continue;
        }
        const isLR = side === "L" || side === "R";
        const bRef = isLR ? -thetaOut : thetaOut;
        const outRef = fitLineWithFixedSlope(raw.outPts, bRef, 2);
        const inRef = fitLineWithFixedSlope(raw.inPts, bRef, 2);
        if (!outRef || !inRef || outRef.count < 7 || inRef.count < 6) {
          sides[side] = null;
          continue;
        }
        const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
        const outMid = outRef.at(midT);
        const inMid = inRef.at(midT);
        const outFit = { ...outRef, a: outMid, b: 0, at() {
          return this.a;
        } };
        const inFit = { ...inRef, a: inMid, b: 0, at() {
          return this.a;
        } };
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
          hits: Math.min(outFit.count, inFit.count)
        };
      }
      if (!sides.L || !sides.R || !sides.T || !sides.B) {
        return { ok: false, reason: "missing_side", backType, borderRGB, slab, sides };
      }
      const cardW = sides.R.outMid - sides.L.outMid;
      const cardH = sides.B.outMid - sides.T.outMid;
      const aspect = cardW / cardH;
      const aspectErr = Math.abs(aspect - 63 / 88);
      const lrSum = sides.L.margin + sides.R.margin;
      const tbSum = sides.T.margin + sides.B.margin;
      const lrLeft = sides.L.margin / lrSum;
      const lrRight = sides.R.margin / lrSum;
      const tbTop = sides.T.margin / tbSum;
      const tbBottom = sides.B.margin / tbSum;
      const lrBorderFrac = lrSum / cardW;
      const tbBorderFrac = tbSum / cardH;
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
          B: +sides.B.margin.toFixed(2)
        },
        lr: [+(lrLeft * 100).toFixed(1), +(lrRight * 100).toFixed(1)],
        tb: [+(tbTop * 100).toFixed(1), +(tbBottom * 100).toFixed(1)],
        worst: +Math.max(lrLeft * 100, lrRight * 100, tbTop * 100, tbBottom * 100).toFixed(1),
        confidence: +clamp(minInlier * (1 - maxMad / 8) * (1 - aspectErr * 10), 0, 1).toFixed(3),
        sides
      };
    }
    function yellowSat(r, g, b) {
      const rg = 0.5 * (r + g);
      return (rg - b) / Math.max(rg, 30);
    }
    function frontWellPrior(side, spanPx) {
      if (side === "L" || side === "R") {
        return { kExp: spanPx * 0.048, kMin: Math.round(spanPx * 0.022), kMax: Math.round(spanPx * 0.088), sigma: spanPx * 0.022 };
      }
      if (side === "T") {
        return { kExp: spanPx * 0.049, kMin: Math.round(spanPx * 0.024), kMax: Math.round(spanPx * 0.074), sigma: spanPx * 0.02 };
      }
      return { kExp: spanPx * 0.051, kMin: Math.round(spanPx * 0.026), kMax: Math.round(spanPx * 0.076), sigma: spanPx * 0.02 };
    }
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
            if (sc > bestSc) {
              bestSc = sc;
              pk = k;
            }
          }
          if (pk >= 0) {
            const k0 = clamp(pk + 5, 4, m.steps - 14);
            const k1 = clamp(pk + 16, k0 + 4, m.steps - 5);
            const rM = median(Array.from(m.R.slice(k0, k1 + 1)));
            const gM = median(Array.from(m.G.slice(k0, k1 + 1)));
            const bM = median(Array.from(m.B.slice(k0, k1 + 1)));
            if (yellowSat(rM, gM, bM) > 0.3 && rM > 125 && gM > 105) {
              deepYellowSides++;
              deepPk[side] = m.coords[0] + m.dir * pk;
              for (let k = k0; k <= k1; k++) deepCand.push([m.R[k], m.G[k], m.B[k]]);
            }
          }
        }
        const deepAsp = deepYellowSides === 4 ? (deepPk.R - deepPk.L) / Math.max(1, deepPk.B - deepPk.T) : 0;
        if (deepYellowSides === 4 && deepCand.length >= 24 && deepAsp >= 0.707 && deepAsp <= 0.73) {
          cR = median(deepCand.map((p) => p[0]));
          cG = median(deepCand.map((p) => p[1]));
          cB = median(deepCand.map((p) => p[2]));
          ySat = yellowSat(cR, cG, cB);
          cLum = luma(cR, cG, cB);
        }
      }
      const borderType = ySat > 0.2 && cR > 105 && cG > 85 ? "yellow" : cLum < 105 ? "dark_silver" : "silver";
      return { borderType, borderRGB: [cR, cG, cB] };
    }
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
        let pk2 = k, bestC = -1;
        for (let j = Math.max(minK, k - 1); j <= Math.min(steps - 3, k + 2); j++) {
          if (dyC[j] > bestC) {
            bestC = dyC[j];
            pk2 = j;
          }
        }
        return bestC > 2 ? refinePeak(dyC, pk2) - 0.5 : k;
      }
      let pk = k, bestG = -1;
      for (let j = Math.max(minK, k - 3); j <= Math.min(steps - 3, k + 2); j++) {
        if (grad[j] > bestG) {
          bestG = grad[j];
          pk = j;
        }
      }
      return refinePeak(grad, pk);
    }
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
      if (borderType === "yellow") {
        for (let k = kMin; k <= kMax; k++) {
          let ok = true;
          for (let j = 0; j < 7 && k + j < steps; j++) {
            if (yellowSat(sR[k + j], sG[k + j], sB[k + j]) < 0.15 || sR[k + j] < 90) {
              ok = false;
              break;
            }
          }
          if (ok) {
            cands.push({ k: refineYellowOuter(R, G, B, sR, sG, sB, grad, k, steps, Math.max(2, kMin - 2)), score: 45 });
            break;
          }
        }
      }
      const rawSc = new Float64Array(steps);
      for (let k = kMin; k <= kMax; k++) {
        let platGrad = 0, platDist = 0, platLum = 0;
        for (let j = 3; j <= 12; j++) {
          const idx = Math.min(steps - 2, k + j);
          platGrad += grad[idx];
          platDist += rgbDist(sR[idx], sG[idx], sB[idx], cR, cG, cB);
          platLum += lum[idx];
        }
        platGrad /= 10;
        platDist /= 10;
        platLum /= 10;
        let innerMinLum = 255;
        for (let j = 2; j <= 10; j++) {
          const idx = Math.min(steps - 2, k + j);
          if (lum[idx] < innerMinLum) innerMinLum = lum[idx];
        }
        const stillOnSlabPenalty = borderType !== "dark_silver" && innerMinLum < 95 && innerMinLum < platLum - 45 ? 18 : 0;
        let preMinLum = 255, preMaxLum = 0;
        for (let j = -3; j <= 0; j++) {
          const l = lum[Math.max(0, k + j)];
          if (l < preMinLum) preMinLum = l;
          if (l > preMaxLum) preMaxLum = l;
        }
        const seamDip = borderType === "dark_silver" ? Math.min(28, Math.max(0, preMaxLum - platLum) * 0.5) : Math.min(28, Math.max(0, platLum - preMinLum) * 0.6);
        const cappedGrad = Math.min(24, grad[k]);
        if (cappedGrad + seamDip < 4) continue;
        const dz = (k - pr.kExp) / pr.sigma;
        const priorPen = Math.min(18, 4 * dz * dz);
        rawSc[k] = cappedGrad + seamDip - priorPen - 1.4 * platGrad - 0.1 * platDist - stillOnSlabPenalty;
      }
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
              if (hFrac < 0.58 || hFrac > 0.7) continue;
              const aspect = (xR - xL) / (yB - yT);
              const aspErrStd = Math.abs(aspect - 63 / 88);
              const isNarrowVintage = wFrac < 0.755 && hFrac >= 0.62 && hFrac <= 0.66;
              const aspErr = isNarrowVintage ? Math.min(aspErrStd, Math.abs(aspect - 59 / 86) + 6e-3) : aspErrStd;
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
            if (yellowSat(sR[k + j], sG[k + j], sB[k + j]) < 0.14 || sR[k + j] < 85) {
              ok = false;
              break;
            }
          }
          if (ok) {
            const kOut2 = refineYellowOuter(R, G, B, sR, sG, sB, grad, k, steps, 2);
            return { kOut: kOut2, outPos: coords[0] + dir * kOut2 };
          }
        }
      }
      let pk = -1, bestSc = 0;
      for (let k = oMin; k <= oMax; k++) {
        let postGrad = 0;
        for (let j = 3; j <= 10; j++) postGrad += grad[Math.min(steps - 2, k + j)];
        postGrad /= 8;
        const prox = 1 - 0.3 / Math.max(win, 5) * Math.abs(k - kOutMed);
        const sc = Math.max(0.5, Math.min(30, grad[k]) - 0.45 * Math.min(postGrad, 35)) * prox;
        if (sc > bestSc) {
          bestSc = sc;
          pk = k;
        }
      }
      if (pk < 0 || grad[pk] < 3) return null;
      const kOut = refinePeak(grad, pk);
      return { kOut, outPos: coords[0] + dir * kOut };
    }
    function findFrontInnerMarginCoherent(profs, outFit, fracs, slab, isLR, borderType, spanPx) {
      const dMin = Math.max(12, Math.round(spanPx * (isLR ? 0.015 : 0.011)));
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
        const b0 = k0 + 6, b1 = Math.min(prof.steps - 4, k0 + 14);
        const bR = median(Array.from(sR.slice(b0, b1 + 1)));
        const bG = median(Array.from(sG.slice(b0, b1 + 1)));
        const bB = median(Array.from(sB.slice(b0, b1 + 1)));
        const bNoise = median(Array.from({ length: b1 - b0 + 1 }, (_, j) => rgbDist(sR[b0 + j], sG[b0 + j], sB[b0 + j], bR, bG, bB)));
        sliceData.push({ t, outPos, kOut, sR, sG, sB, grad, bR, bG, bB, bNoise, dir: prof.dir, coord0: prof.coords[0] });
      }
      if (sliceData.length < 8) return null;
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
            preR += r1;
            preG += g1;
            preB += b1;
            postR += r2;
            postG += g2;
            postB += b2;
            preAnchor += rgbDist(r1, g1, b1, sd.bR, sd.bG, sd.bB);
            postAnchor += rgbDist(r2, g2, b2, sd.bR, sd.bG, sd.bB);
          }
          preR *= 0.25;
          preG *= 0.25;
          preB *= 0.25;
          postR *= 0.25;
          postG *= 0.25;
          postB *= 0.25;
          preAnchor *= 0.25;
          postAnchor *= 0.25;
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
            votes += isAnchorStep || isLocalStep ? 1 : 0.65;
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
          const thresh = clamp(sd.bNoise * 2 + 9, 14, 32);
          for (let k = kLo; k <= kHi; k++) {
            const postAnchor = rgbDist(sd.sR[k + 2], sd.sG[k + 2], sd.sB[k + 2], sd.bR, sd.bG, sd.bB);
            const localJump = rgbDist(sd.sR[k - 3], sd.sG[k - 3], sd.sB[k - 3], sd.sR[k + 3], sd.sG[k + 3], sd.sB[k + 3]);
            if (postAnchor < thresh * 0.7 && localJump < thresh && sd.grad[k] < 12) continue;
            if (sd.grad[k] > bestG) {
              bestG = sd.grad[k];
              pk = k;
            }
          }
          if (pk >= 0 && bestG >= 4) {
            const kIn = refinePeak(sd.grad, pk);
            inPts.push({ t: sd.t, pos: sd.coord0 + sd.dir * kIn });
          }
        }
        const inFit = inPts.length >= 6 ? robustLineFit(inPts, 2) : null;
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
              at(t) {
                return this.a + this.b * t;
              }
            },
            dMed,
            peakScore: cand.score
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
      const fracsLR = Array.from({ length: N }, (_, i) => 0.36 + 0.47 * i / (N - 1));
      const fracsTB = Array.from({ length: N }, (_, i) => 0.21 + 0.58 * i / (N - 1));
      const sideMedians = {
        L: medianSideProfile(data, W, H, slab, "L", fracsLR),
        R: medianSideProfile(data, W, H, slab, "R", fracsLR),
        T: medianSideProfile(data, W, H, slab, "T", fracsTB),
        B: medianSideProfile(data, W, H, slab, "B", fracsTB)
      };
      const { borderType, borderRGB } = classifyFrontBorder(sideMedians, slab);
      const candMap = {};
      for (const side of ["L", "R", "T", "B"]) {
        const spanPx = side === "L" || side === "R" ? slab.w : slab.h;
        candMap[side] = findFrontOuterCandidates(sideMedians[side], side, borderRGB, borderType, spanPx);
      }
      let jointOuter = selectJointOuterRect(candMap, sideMedians, slab);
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
              if (grad[k] > bestG) {
                bestG = grad[k];
                pk = k;
              }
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
      const kOutMedMap = {};
      const initSlopes = {};
      for (const side of ["L", "R", "T", "B"]) {
        const isLR = side === "L" || side === "R";
        const fracs = isLR ? fracsLR : fracsTB;
        const med = sideMedians[side];
        const kOutMed = jointOuter ? jointOuter[side] : candMap[side][0] ? candMap[side][0].k : -1;
        kOutMedMap[side] = kOutMed;
        if (kOutMed < 0) continue;
        initSlopes[side] = estimateSideInitialSlope(med.profs, fracs, slab, isLR, kOutMed, (subProf, kC) => {
          const h = findFrontOuterEdgeOnProfile(subProf, borderType, kC, 16);
          return h ? h.kOut : -1;
        });
      }
      const theta0 = solveRigidCardAngle(initSlopes);
      for (const side of ["L", "R", "T", "B"]) {
        const isLR = side === "L" || side === "R";
        const fracs = isLR ? fracsLR : fracsTB;
        const med = sideMedians[side];
        const kOutMed = kOutMedMap[side];
        if (kOutMed < 0) {
          outFits[side] = null;
          continue;
        }
        const b0 = isLR ? -theta0 : theta0;
        const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
        const outPts = [];
        for (let i = 0; i < med.profs.length; i++) {
          const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
          const kPred = kOutMed + med.dir * b0 * (t - midT);
          const h = findFrontOuterEdgeOnProfile(med.profs[i], borderType, kPred, 6);
          if (h) outPts.push({ t, pos: h.outPos });
        }
        const outFit = robustLineFit(outPts, 2);
        if (!outFit || outFit.count < 8) {
          outFits[side] = null;
          continue;
        }
        outFits[side] = outFit;
        outPtsMap[side] = outPts;
      }
      const thetaOut = solveRigidCardAngle(outFits);
      for (const side of ["L", "R", "T", "B"]) {
        if (!outFits[side]) continue;
        const isLR = side === "L" || side === "R";
        const fracs = isLR ? fracsLR : fracsTB;
        const med = sideMedians[side];
        const b = isLR ? -thetaOut : thetaOut;
        const locked0 = fitLineWithFixedSlope(outPtsMap[side], b, 2);
        if (!locked0) continue;
        const refPts = [];
        for (let i = 0; i < med.profs.length; i++) {
          const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
          const kPred = (locked0.at(t) - med.profs[i].coords[0]) * med.profs[i].dir;
          const h = findFrontOuterEdgeOnProfile(med.profs[i], borderType, kPred, 5);
          if (h) refPts.push({ t, pos: h.outPos });
        }
        const locked = refPts.length >= 8 ? fitLineWithFixedSlope(refPts, b, 2) : locked0;
        if (locked && locked.count >= 8) {
          outFits[side] = locked;
          outPtsMap[side] = refPts;
        }
      }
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
                  const io2 = ((y - dir * k) * W + x) * 4;
                  const ii = ((y + dir * k) * W + x) * 4;
                  oR += data[io2];
                  oG += data[io2 + 1];
                  oB += data[io2 + 2];
                  iR += data[ii];
                  iG += data[ii + 1];
                  iB += data[ii + 2];
                }
                oR /= 3;
                oG /= 3;
                oB /= 3;
                iR /= 3;
                iG /= 3;
                iB /= 3;
                const oL = luma(oR, oG, oB), iL = luma(iR, iG, iB);
                const diff = Math.hypot(iR - oR, iG - oG, iB - oB);
                const sc = diff + (borderType !== "dark_silver" ? Math.max(0, iL - oL) * 0.5 : 0);
                if (sc > bestSc) {
                  bestSc = sc;
                  bestY = y;
                }
              }
              if (bestY !== null && bestSc > 45) shifts.push(bestY - yPred);
            }
            return shifts;
          };
          const lShifts = sampleSide(leftFracs);
          const rShifts = sampleSide(rightFracs);
          if (lShifts.length < 2 || rShifts.length < 2) return null;
          const lMed = median(lShifts), rMed = median(rShifts);
          if (Math.abs(lMed - rMed) > 3) return null;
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
        if ((shT !== null || shB !== null) && (newErr <= 0.018 || newErr <= oldErr + 5e-3)) {
          if (shT !== null) outFits.T.a += shT;
          if (shB !== null) outFits.B.a += shB;
        }
      }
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
        const useProfs = sideNoise >= 18 ? fracs.map((f) => extractInwardProfile(data, W, H, slab, side, f, isLR ? 16 : 11)) : baseProfs;
        innerBags[side] = findFrontInnerMarginCoherent(useProfs, outFits[side], fracs, slab, isLR, borderType, spanPx);
      }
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
            const worstRatio = Math.max(cA.dMed, cB.dMed) / Math.max(1, sumD);
            const asymPen = worstRatio > 0.7 ? (worstRatio - 0.7) * 8 : 0;
            const outerPref = -8e-3 * sumD;
            const total = normSc + sumBonus + outerPref - asymPen;
            if (total > bestSc) {
              bestSc = total;
              bestPair = [cA, cB];
            }
          }
        }
        bagA.chosen = bagA.refineCandidate(bestPair[0]);
        bagB.chosen = bagB.refineCandidate(bestPair[1]);
      };
      pickPair("L", "R", estCardW, borderType === "yellow" ? 0.082 : 0.072, 0.052, 0.12);
      if (innerBags.T && !innerBags.B && innerBags.L?.chosen && innerBags.R?.chosen) {
        const refLR2 = 0.5 * (innerBags.L.chosen.dMed + innerBags.R.chosen.dMed);
        const maxT = innerBags.T.topCands[0].score;
        let bestC = innerBags.T.topCands[0], bestSc = -1e9;
        for (const c of innerBags.T.topCands) {
          const sc = c.score / maxT - Math.abs(c.dMed - refLR2) * 0.045;
          if (sc > bestSc) {
            bestSc = sc;
            bestC = c;
          }
        }
        innerBags.T.chosen = innerBags.T.refineCandidate(bestC);
      } else {
        pickPair("T", "B", estCardH, borderType === "yellow" ? 0.07 : 0.062, 0.044, 0.105);
      }
      if (outFits.L && outFits.R && outFits.T && outFits.B && borderType !== "dark_silver") {
        const yT0 = outFits.T.at(midX);
        const cardH0 = outFits.B.at(midX) - yT0;
        const calibrateNotchLR = (side, dir) => {
          const fit = outFits[side];
          const r = 18;
          const scanRange = (fromTop, fStart) => {
            const y0 = Math.round(yT0 + cardH0 * (fromTop ? fStart : 1 - fStart));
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
                if (x < 0 || x >= W) {
                  lum[d + r] = 128;
                  continue;
                }
                const ii = (y * W + x) * 4;
                lum[d + r] = luma(data[ii], data[ii + 1], data[ii + 2]);
              }
              let bestD = null, bestG = 0;
              for (let d = -14; d <= 9; d++) {
                const idx2 = d + r;
                const preL2 = 0.5 * (lum[idx2 - 2] + lum[idx2 - 3]);
                const postL2 = 0.5 * (lum[idx2 + 2] + lum[idx2 + 3]);
                const g = postL2 - preL2;
                if (preL2 < 45 && postL2 > 85 && g > bestG) {
                  bestG = g;
                  bestD = d;
                }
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
                if (rows.length >= 3) {
                  hitBumper = true;
                  break;
                }
                continue;
              }
              const idx = bestD + r;
              const preL = 0.5 * (lum[idx - 2] + lum[idx - 3]);
              const postL = 0.5 * (lum[idx + 2] + lum[idx + 3]);
              const midL = 0.5 * (preL + postL);
              let sub = bestD;
              for (let d = bestD - 2; d <= bestD + 1; d++) {
                const a = lum[d + r], b = lum[d + 1 + r];
                if (a <= midL && b >= midL && b > a) {
                  sub = d + (midL - a) / (b - a);
                  break;
                }
              }
              const shRow = base + dir * sub - xPred;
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
          const scanEnd = (fromTop) => scanRange(fromTop, 0.035) || scanRange(fromTop, 0.024);
          const top = scanEnd(true);
          const bot = scanEnd(false);
          let sh = null;
          if (top && bot) {
            if (Math.abs(top.sh - bot.sh) > 5.5) return null;
            sh = 0.5 * (top.sh + bot.sh);
          } else if (top || bot) {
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
          if (newLR <= 0.012 || newLR <= oldLR + 4e-3) {
            if (shL !== null) outFits.L.a += shL;
            if (shR !== null) outFits.R.a += shR;
          }
        }
      }
      for (const side of ["L", "R", "T", "B"]) {
        const calOut = outFits[side];
        const chosen = innerBags[side]?.chosen;
        if (!calOut || !chosen) {
          sides[side] = null;
          continue;
        }
        const isLR = side === "L" || side === "R";
        const midT = isLR ? midY : midX;
        const bRef = isLR ? -thetaOut : thetaOut;
        const outMid = calOut.at(midT);
        const inRef = chosen.inFit.pts && chosen.inFit.pts.length >= 6 ? fitLineWithFixedSlope(chosen.inFit.pts, bRef, 2) || chosen.inFit : chosen.inFit;
        const inMid = inRef.at(midT);
        const outFit = { ...calOut, a: outMid, b: 0, at() {
          return this.a;
        } };
        const inFit = { ...inRef, a: inMid, b: 0, at() {
          return this.a;
        } };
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
          hits: Math.min(outFit.count, inFit.count)
        };
      }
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
          B: openBottom ? null : +sides.B.margin.toFixed(2)
        },
        lr: [+(lrLeft * 100).toFixed(1), +(lrRight * 100).toFixed(1)],
        tb: [+(tbTop * 100).toFixed(1), +(tbBottom * 100).toFixed(1)],
        worst: +Math.max(lrLeft * 100, lrRight * 100, tbTop * 100, tbBottom * 100).toFixed(1),
        confidence: +clamp(minInlier * (1 - maxMad / 8) * (1 - aspectErr * 10), 0, 1).toFixed(3),
        sides: openBottom ? { ...sides, B: { outFit: { ...outFits.B, a: outFits.B.at(midX), b: 0, at() {
          return this.a;
        } }, inFit: null, outMid: outFits.B.at(midX), inMid: null, margin: null, slope: 0, inlierFrac: outFits.B.inlierFrac, mad: outFits.B.mad, hits: outFits.B.count } } : sides
      };
    }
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
    function analyzeCentering(img, side = "auto") {
      const resolved = side === "auto" ? detectSlabSide(img) : side;
      const res = resolved === "front" ? analyzeFront(img) : analyzeBack(img);
      return { side: resolved, ...res };
    }
    return { detectSlabBox, analyzeFront, analyzeBack, detectSlabSide, analyzeCentering };
  })();

  // src/psa/cert-page.js
  function readImageDimensions(buf, targetH = 1600) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([buf]);
      const objUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const nw = img.naturalWidth || img.width;
          const nh = img.naturalHeight || img.height;
          if (!nw || !nh) throw new Error("empty image dimensions");
          const scale = targetH / nh;
          resolve({ width: Math.max(1, Math.round(nw * scale)), height: targetH, natW: nw, natH: nh });
        } catch (e) {
          reject(e);
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error("image decode failed"));
      };
      img.src = objUrl;
    });
  }
  function decodeBlobToCanvas(buf, targetH = 1600) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([buf]);
      const objUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        try {
          const nw = img.naturalWidth || img.width;
          const nh = img.naturalHeight || img.height;
          if (!nw || !nh) throw new Error("empty image dimensions");
          const scale = targetH / nh;
          const W = Math.max(1, Math.round(nw * scale));
          const H = targetH;
          const canvas = document.createElement("canvas");
          canvas.width = W;
          canvas.height = H;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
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
        reject(new Error("image decode failed"));
      };
      img.src = objUrl;
    });
  }
  async function fetchImageBufferTryLarge(url) {
    let baseUrl = url;
    try {
      const u = new URL(url, location.href);
      const inner = u.searchParams.get("url");
      if (inner && /cloudfront\.net\/cert\//i.test(inner)) baseUrl = inner;
    } catch (_) {
    }
    const candidates = [];
    const origUrl = baseUrl.replace(/\/(?:small|medium|large)\//i, "/");
    if (origUrl !== baseUrl) candidates.push(origUrl);
    const largeUrl = baseUrl.replace(/\/small\//i, "/large/");
    if (largeUrl !== baseUrl && !candidates.includes(largeUrl)) candidates.push(largeUrl);
    if (baseUrl !== url && !candidates.includes(baseUrl)) candidates.push(baseUrl);
    for (const cand of candidates) {
      try {
        const buf2 = toArrayBuffer(await gmRequest(cand, "arraybuffer", IMG_TIMEOUT_MS));
        if (buf2.byteLength > 4e3) return { buf: buf2, url: cand, hiRes: true };
      } catch (e) {
        log("PSA hi-res variant unavailable, trying next", cand, e);
      }
    }
    const buf = toArrayBuffer(await gmRequest(url, "arraybuffer", IMG_TIMEOUT_MS));
    return { buf, url, hiRes: !/\/small\//i.test(url) };
  }
  function buildInitialLines(res, W, H, sideKey) {
    const slab = res && res.slab || { x0: 0, x1: W - 1, y0: 0, y1: H - 1, w: W, h: H };
    const midY = slab.y0 + slab.h * 0.595;
    const midX = slab.x0 + slab.w * 0.5;
    const defOut = {
      L: slab.x0 + slab.w * 0.11,
      R: slab.x1 - slab.w * 0.11,
      T: slab.y0 + slab.h * 0.27,
      B: slab.y0 + slab.h * 0.92
    };
    const defMarginLR = slab.w * (sideKey === "back" ? 0.042 : 0.036);
    const defMarginTB = slab.h * (sideKey === "back" ? 0.028 : 0.022);
    const lines = {};
    for (const s of ["L", "R", "T", "B"]) {
      const sd = res && res.sides && res.sides[s];
      const isLR = s === "L" || s === "R";
      const sign = s === "L" || s === "T" ? 1 : -1;
      const defM = isLR ? defMarginLR : defMarginTB;
      const outB = sd && sd.outFit && Number.isFinite(sd.outFit.b) ? sd.outFit.b : 0;
      const outA = sd && sd.outFit && Number.isFinite(sd.outFit.a) ? sd.outFit.a + 0.5 : defOut[s];
      const inB = sd && sd.inFit && Number.isFinite(sd.inFit.b) ? sd.inFit.b : outB;
      const inA = sd && sd.inFit && Number.isFinite(sd.inFit.a) ? sd.inFit.a + 0.5 : outA + sign * defM;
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
    for (const s of ["L", "R", "T", "B"]) {
      out[s] = { out: { ...lines[s].out }, in: { ...lines[s].in } };
    }
    return out;
  }
  function computeCenteringMetrics(lines, slab, sideKey = "front") {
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
    const lrL = mL / (mL + mR) * 100;
    const lrR = 100 - lrL;
    const tbT = mT / (mT + mB) * 100;
    const tbB = 100 - tbT;
    const worst = Math.max(lrL, lrR, tbT, tbB);
    let gradeLabel = "< PSA 7";
    let gradeCls = "is-poor";
    if (sideKey === "back") {
      if (worst <= 75.05) {
        gradeLabel = "PSA 10";
        gradeCls = "is-g10";
      } else if (worst <= 90.05) {
        gradeLabel = "PSA 9/8/7";
        gradeCls = "is-g9";
      }
    } else {
      if (worst <= 55.05) {
        gradeLabel = "PSA 10";
        gradeCls = "is-g10";
      } else if (worst <= 60.05) {
        gradeLabel = "PSA 9";
        gradeCls = "is-g9";
      } else if (worst <= 65.05) {
        gradeLabel = "PSA 8";
        gradeCls = "is-g8";
      } else if (worst <= 70.05) {
        gradeLabel = "PSA 7";
        gradeCls = "is-g7";
      }
    }
    return {
      mL,
      mR,
      mT,
      mB,
      lr: [+lrL.toFixed(1), +lrR.toFixed(1)],
      tb: [+tbT.toFixed(1), +tbB.toFixed(1)],
      worst: +worst.toFixed(1),
      gradeLabel,
      gradeCls
    };
  }
  function resetCenteringLines(state) {
    if (!state || !state.autoLines) return;
    if (!state.curLines) {
      state.curLines = cloneCenteringLines(state.autoLines);
    } else {
      for (const s of ["L", "R", "T", "B"]) {
        state.curLines[s].out.a = state.autoLines[s].out.a;
        state.curLines[s].out.b = state.autoLines[s].out.b;
        state.curLines[s].in.a = state.autoLines[s].in.a;
        state.curLines[s].in.b = state.autoLines[s].in.b;
      }
    }
    state.adjusted = false;
  }
  var loupeBox = null;
  var loupeSvg = null;
  var loupeImg = null;
  var loupeReticle = null;
  var loupeBadge = null;
  var loupeLines = null;
  var loupeOwner = null;
  var loupeOwnerState = null;
  var loupeDragging = false;
  var loupeTargets = /* @__PURE__ */ new Set();
  var loupeHoverWin = null;
  var activePsaCertCleanup = null;
  function hideCenteringLoupe(owner) {
    if (owner && loupeOwner && loupeOwner !== owner) return;
    if (owner === "hover" && loupeDragging) return;
    loupeOwner = null;
    loupeOwnerState = null;
    if (loupeBox) loupeBox.hidden = true;
  }
  function isLoupeTargetVisible(node) {
    if (!node || !node.isConnected) return false;
    if (typeof node.checkVisibility === "function") {
      try {
        if (!node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } catch (_) {
      }
    }
    if (typeof getComputedStyle === "function") {
      const cs = getComputedStyle(node);
      if (cs && (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0)) return false;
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
    for (const side of ["L", "R", "T", "B"]) {
      const isLR = side === "L" || side === "R";
      if (isLR && (p.y < ySpan1 - 12 || p.y > ySpan2 + 12)) continue;
      if (!isLR && (p.x < xSpan1 - 12 || p.x > xSpan2 + 12)) continue;
      for (const kind of ["out", "in"]) {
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
    if (loupeHoverWin === window) return;
    loupeHoverWin = window;
    const clearAllHovers = () => {
      for (const t of loupeTargets) {
        if (t.setHover) t.setHover(null, null);
      }
    };
    window.addEventListener("pointermove", (e) => {
      if (loupeDragging || e.pointerType === "touch") return;
      if (e.target && typeof e.target.closest === "function" && e.target.closest("#psa-cf-lb-hud, #psa-cf-psa-bar, #psa-cf-mkt-pop, #psa-cf-panel, .psa-cf-cl-lb-head")) {
        clearAllHovers();
        hideCenteringLoupe("hover");
        return;
      }
      let hasLightbox = false;
      for (const t of loupeTargets) {
        const anchorNode = t.svg || t.imgEl;
        if (t.isLightbox && anchorNode && anchorNode.isConnected && isLoupeTargetVisible(t.imgEl || t.svg)) {
          hasLightbox = true;
          break;
        }
      }
      let matched = null;
      for (const t of [...loupeTargets]) {
        const anchorNode = t.svg || t.imgEl;
        if (!anchorNode || !anchorNode.isConnected) {
          loupeTargets.delete(t);
          continue;
        }
        if (hasLightbox && !t.isLightbox) continue;
        if (!t.state.width || !t.state.height) continue;
        const targetImg = t.imgEl || t.state.imgEl;
        if (targetImg && !isLoupeTargetVisible(targetImg)) continue;
        const r = t.getRect ? t.getRect() : anchorNode.getBoundingClientRect();
        if (!r || !r.width || !r.height) continue;
        const right = typeof r.right === "number" ? r.right : r.left + r.width;
        const bottom = typeof r.bottom === "number" ? r.bottom : r.top + r.height;
        if (e.clientX < r.left || e.clientX > right || e.clientY < r.top || e.clientY > bottom) continue;
        const p = {
          x: (e.clientX - r.left) / r.width * t.state.width,
          y: (e.clientY - r.top) / r.height * t.state.height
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
        const anchorNode = matched.t.svg || matched.t.imgEl;
        const mountRoot = anchorNode && typeof anchorNode.closest === "function" && anchorNode.closest("dialog") || document.body;
        showCenteringLoupe(matched.t.state, matched.side, matched.kind, matched.p, e.clientX, e.clientY, false, mountRoot, "hover");
      } else {
        hideCenteringLoupe("hover");
      }
    }, { capture: true, passive: true });
    window.addEventListener("scroll", () => {
      if (loupeDragging) return;
      clearAllHovers();
      hideCenteringLoupe("hover");
    }, { capture: true, passive: true });
    if (document && typeof document.addEventListener === "function") {
      document.addEventListener("mouseleave", () => {
        clearAllHovers();
        hideCenteringLoupe("hover");
      });
    }
  }
  function ensureCenteringLoupe(mountRoot) {
    const parent = mountRoot || document.body;
    if (!loupeBox || loupeBox.ownerDocument && loupeBox.ownerDocument !== document) {
      loupeSvg = svgEl("svg", {
        class: "psa-cf-loupe-svg",
        preserveAspectRatio: "xMidYMid slice"
      });
      loupeImg = svgEl("image", { x: "0", y: "0", preserveAspectRatio: "none" });
      loupeSvg.appendChild(loupeImg);
      loupeLines = {};
      for (const s of ["L", "R", "T", "B"]) {
        for (const k of ["out", "in"]) {
          const ln = svgEl("line", {
            stroke: k === "out" ? "#00ff00" : "#ff00ff",
            "stroke-width": "1.05",
            "stroke-dasharray": "4 4",
            "stroke-linecap": "butt"
          });
          loupeSvg.appendChild(ln);
          loupeLines[`${s}.${k}`] = ln;
        }
      }
      loupeReticle = svgEl("circle", {
        r: "3.6",
        fill: "none",
        stroke: "rgba(255,255,255,0.45)",
        "stroke-width": "0.85"
      });
      loupeSvg.appendChild(loupeReticle);
      loupeBadge = el("div", { className: "psa-cf-loupe-badge" });
      loupeBox = el("div", { id: "psa-cf-loupe", hidden: true }, loupeSvg, loupeBadge);
      window.addEventListener("blur", () => {
        loupeDragging = false;
        hideCenteringLoupe();
      });
    }
    if (loupeBox.parentNode !== parent && parent && typeof parent.appendChild === "function") {
      parent.appendChild(loupeBox);
    }
    return loupeBox;
  }
  function showCenteringLoupe(state, side, kind, svgPt, clientX, clientY, isDragging, mountRoot, owner) {
    if (!state || !state.width || !state.height) return;
    const href = state.src || state.imgEl && (state.imgEl.currentSrc || state.imgEl.src) || "";
    if (!href) return;
    const box = ensureCenteringLoupe(mountRoot);
    loupeOwner = owner || null;
    loupeOwnerState = state;
    const { width: W, height: H, slab } = state;
    if (loupeImg.getAttribute("href") !== href) loupeImg.setAttribute("href", href);
    if (loupeImg.getAttribute("width") !== String(W)) loupeImg.setAttribute("width", String(W));
    if (loupeImg.getAttribute("height") !== String(H)) loupeImg.setAttribute("height", String(H));
    const at = (ln, t) => ln.a + ln.b * t;
    const showLines = !!(state.showOverlay && state.curLines && slab);
    const hasSide = showLines && !!(side && kind && state.curLines[side] && state.curLines[side][kind]);
    const isLR = side === "L" || side === "R";
    const cx = Math.min(W, Math.max(0, svgPt.x));
    const cy = Math.min(H, Math.max(0, svgPt.y));
    const win = 96;
    const half = win / 2;
    loupeSvg.setAttribute("viewBox", `${(cx - half).toFixed(2)} ${(cy - half).toFixed(2)} ${win} ${win}`);
    if (showLines) {
      const ySpan1 = slab.y0 + slab.h * 0.24;
      const ySpan2 = slab.y0 + slab.h * 0.95;
      const xSpan1 = slab.x0 + slab.w * 0.08;
      const xSpan2 = slab.x0 + slab.w * 0.92;
      for (const s of ["L", "R", "T", "B"]) {
        const sLR = s === "L" || s === "R";
        for (const k of ["out", "in"]) {
          const ln = state.curLines[s][k];
          const elLn = loupeLines[`${s}.${k}`];
          if (!elLn) continue;
          elLn.style.display = "";
          if (sLR) {
            elLn.setAttribute("x1", at(ln, ySpan1).toFixed(2));
            elLn.setAttribute("y1", ySpan1.toFixed(2));
            elLn.setAttribute("x2", at(ln, ySpan2).toFixed(2));
            elLn.setAttribute("y2", ySpan2.toFixed(2));
          } else {
            elLn.setAttribute("x1", xSpan1.toFixed(2));
            elLn.setAttribute("y1", at(ln, xSpan1).toFixed(2));
            elLn.setAttribute("x2", xSpan2.toFixed(2));
            elLn.setAttribute("y2", at(ln, xSpan2).toFixed(2));
          }
          elLn.setAttribute("opacity", hasSide && s === side && k === kind ? "1" : "0.75");
        }
      }
    } else {
      for (const s of ["L", "R", "T", "B"]) {
        for (const k of ["out", "in"]) {
          const elLn = loupeLines[`${s}.${k}`];
          if (elLn) elLn.style.display = "none";
        }
      }
    }
    loupeReticle.setAttribute("cx", cx.toFixed(2));
    loupeReticle.setAttribute("cy", cy.toFixed(2));
    if (hasSide && showLines) {
      const m = computeCenteringMetrics(state.curLines, slab, state.sideKey);
      loupeBadge.textContent = isLR ? `L/R ${m.lr[0].toFixed(1)} / ${m.lr[1].toFixed(1)}` : `T/B ${m.tb[0].toFixed(1)} / ${m.tb[1].toFixed(1)}`;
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
  function populateDraggableSvgLines(svg, state, opts = {}) {
    const { width: W, height: H, slab } = state;
    const innerColor = "#ff00ff";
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
      const isLR = side === "L" || side === "R";
      const hFrac = kind === "out" ? 0.36 : 0.64;
      if (isLR) {
        const x1 = at(ln, ySpan1);
        const x2 = at(ln, ySpan2);
        const hy = ySpan1 + (ySpan2 - ySpan1) * hFrac;
        const hx = at(ln, hy);
        for (const node of [els.vis, els.hit]) {
          node.setAttribute("x1", x1.toFixed(1));
          node.setAttribute("y1", ySpan1.toFixed(1));
          node.setAttribute("x2", x2.toFixed(1));
          node.setAttribute("y2", ySpan2.toFixed(1));
        }
        els.handle.setAttribute("cx", hx.toFixed(1));
        els.handle.setAttribute("cy", hy.toFixed(1));
      } else {
        const y1 = at(ln, xSpan1);
        const y2 = at(ln, xSpan2);
        const hx = xSpan1 + (xSpan2 - xSpan1) * hFrac;
        const hy = at(ln, hx);
        for (const node of [els.vis, els.hit]) {
          node.setAttribute("x1", xSpan1.toFixed(1));
          node.setAttribute("y1", y1.toFixed(1));
          node.setAttribute("x2", xSpan2.toFixed(1));
          node.setAttribute("y2", y2.toFixed(1));
        }
        els.handle.setAttribute("cx", hx.toFixed(1));
        els.handle.setAttribute("cy", hy.toFixed(1));
      }
    };
    const syncAll = () => {
      for (const s of ["L", "R", "T", "B"]) {
        syncLine(s, "out");
        syncLine(s, "in");
      }
    };
    const clientToSvg = (clientX, clientY) => {
      const rect = svg.getBoundingClientRect();
      const vb = svg.viewBox && svg.viewBox.baseVal;
      if (rect.width > 0 && rect.height > 0 && vb && vb.width > 0 && vb.height > 0) {
        const par = (svg.getAttribute("preserveAspectRatio") || "").trim();
        if (par === "none") {
          return {
            x: vb.x + (clientX - rect.left) / rect.width * vb.width,
            y: vb.y + (clientY - rect.top) / rect.height * vb.height
          };
        }
        const scale = Math.min(rect.width / vb.width, rect.height / vb.height);
        const renW = vb.width * scale;
        const renH = vb.height * scale;
        const offX = rect.left + (rect.width - renW) / 2;
        const offY = rect.top + (rect.height - renH) / 2;
        return {
          x: vb.x + (clientX - offX) / scale,
          y: vb.y + (clientY - offY) / scale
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
      const isLR = side === "L" || side === "R";
      const mid = isLR ? midY : midX;
      const b = lines[side][kind].b;
      const nextMid = nextA + b * mid;
      const minGap = 4;
      let lo = 4;
      let hi = (isLR ? W : H) - 4;
      if (side === "L" && kind === "out") hi = at(lines.L.in, mid) - minGap;
      else if (side === "L" && kind === "in") {
        lo = at(lines.L.out, mid) + minGap;
        hi = at(lines.R.in, mid) - 20;
      } else if (side === "R" && kind === "in") {
        lo = at(lines.L.in, mid) + 20;
        hi = at(lines.R.out, mid) - minGap;
      } else if (side === "R" && kind === "out") lo = at(lines.R.in, mid) + minGap;
      else if (side === "T" && kind === "out") hi = at(lines.T.in, mid) - minGap;
      else if (side === "T" && kind === "in") {
        lo = at(lines.T.out, mid) + minGap;
        hi = at(lines.B.in, mid) - 20;
      } else if (side === "B" && kind === "in") {
        lo = at(lines.T.in, mid) + 20;
        hi = at(lines.B.out, mid) - minGap;
      } else if (side === "B" && kind === "out") lo = at(lines.B.in, mid) + minGap;
      const clampedMid = Math.min(hi, Math.max(lo, nextMid));
      return clampedMid - b * mid;
    };
    let hoveredKey = null;
    const setHover = (side, kind) => {
      const nextKey = side && kind ? `${side}.${kind}` : null;
      if (nextKey === hoveredKey) return;
      if (hoveredKey && lineEls[hoveredKey]) lineEls[hoveredKey].grp.classList.remove("is-hovered");
      hoveredKey = nextKey;
      if (hoveredKey && lineEls[hoveredKey]) lineEls[hoveredKey].grp.classList.add("is-hovered");
      svg.classList.toggle("psa-cf-hover-lr", !!(side && (side === "L" || side === "R")));
      svg.classList.toggle("psa-cf-hover-tb", !!(side && (side === "T" || side === "B")));
    };
    const getLoupeMount = () => opts.mountRoot || typeof svg.closest === "function" && svg.closest("dialog") || document.body;
    const activeTouchPointers = /* @__PURE__ */ new Set();
    let activeDrag = null;
    const abortActiveDrag = (revert) => {
      if (!activeDrag) return;
      const { side, kind, grp, captureEl, pointerId, origA, origAdjusted } = activeDrag;
      activeDrag = null;
      grp.classList.remove("is-dragging");
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      try {
        captureEl.releasePointerCapture(pointerId);
      } catch (_) {
      }
      loupeDragging = false;
      hideCenteringLoupe(grp);
      if (revert) {
        state.curLines[side][kind].a = origA;
        state.adjusted = origAdjusted;
        syncLine(side, kind);
        if (state.notify) state.notify();
        if (opts.onChange) opts.onChange();
      }
      if (opts.onDragEnd) opts.onDragEnd();
    };
    const onGlobalPointerDown = (e) => {
      if (!e || e.pointerType !== "touch" || e.pointerId == null) return;
      if (e.isPrimary === true && !activeDrag) activeTouchPointers.clear();
      activeTouchPointers.add(e.pointerId);
      if (activeTouchPointers.size >= 2 && activeDrag) {
        abortActiveDrag(true);
      }
    };
    const onGlobalPointerEnd = (e) => {
      if (!e || e.pointerType !== "touch" || e.pointerId == null) return;
      activeTouchPointers.delete(e.pointerId);
    };
    const onGlobalTouchStart = (e) => {
      if (e && e.touches && e.touches.length >= 2 && activeDrag) {
        abortActiveDrag(true);
      }
    };
    window.addEventListener("pointerdown", onGlobalPointerDown, { capture: true, passive: true });
    window.addEventListener("pointerup", onGlobalPointerEnd, { capture: true, passive: true });
    window.addEventListener("pointercancel", onGlobalPointerEnd, { capture: true, passive: true });
    window.addEventListener("touchstart", onGlobalTouchStart, { capture: true, passive: true });
    const onMove = (e) => {
      if (!activeDrag) return;
      if (activeTouchPointers.size >= 2) {
        abortActiveDrag(true);
        return;
      }
      if (activeDrag.pointerId != null && e.pointerId != null && e.pointerId !== activeDrag.pointerId) return;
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
      if (!activeDrag || activeDrag.pointerId != null && e.pointerId != null && e.pointerId !== activeDrag.pointerId) return;
      if (e && e.pointerType === "touch" && e.pointerId != null) {
        activeTouchPointers.delete(e.pointerId);
      }
      if (typeof e.stopPropagation === "function") e.stopPropagation();
      abortActiveDrag(e.type === "pointercancel");
    };
    for (const side of ["L", "R", "T", "B"]) {
      const isLR = side === "L" || side === "R";
      for (const kind of ["out", "in"]) {
        const color = kind === "out" ? "#00ff00" : innerColor;
        const grp = svgEl("g", {
          class: `psa-cf-ctr-line-grp ${isLR ? "is-lr" : "is-tb"}`,
          "data-side": side,
          "data-kind": kind
        });
        const vis = svgEl("line", {
          class: "psa-cf-ctr-vis",
          stroke: color,
          "stroke-width": String(strokeW),
          "stroke-dasharray": "26 26",
          "stroke-linecap": "butt"
        });
        const hit = svgEl("line", {
          class: "psa-cf-ctr-hit",
          stroke: "transparent",
          "stroke-width": String(hitW)
        });
        const handle = svgEl("circle", {
          class: "psa-cf-ctr-handle",
          r: String(handleR),
          fill: color,
          stroke: "#111",
          "stroke-width": "2.5"
        });
        grp.append(vis, hit, handle);
        svg.appendChild(grp);
        lineEls[`${side}.${kind}`] = { vis, hit, handle, grp };
        syncLine(side, kind);
        const onDown = (e) => {
          if (e.button && e.button !== 0) return;
          if (e.pointerType === "touch") {
            if (e.pointerId != null) activeTouchPointers.add(e.pointerId);
            if (e.isPrimary === false || activeTouchPointers.size >= 2) {
              if (activeDrag) abortActiveDrag(true);
              return;
            }
          }
          if (activeDrag) {
            abortActiveDrag(true);
            return;
          }
          if (e.cancelable) e.preventDefault();
          e.stopPropagation();
          const p0 = clientToSvg(e.clientX, e.clientY);
          const closest = findClosestCenteringLine(state, p0, hitW * 0.75);
          const pickSide = closest ? closest.side : side;
          const pickKind = closest ? closest.kind : kind;
          const pickIsLR = pickSide === "L" || pickSide === "R";
          const pickGrp = lineEls[`${pickSide}.${pickKind}`] && lineEls[`${pickSide}.${pickKind}`].grp || grp;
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
            origAdjusted: Boolean(state.adjusted)
          };
          loupeDragging = true;
          pickGrp.classList.add("is-dragging");
          if (opts.onDragStart) opts.onDragStart();
          try {
            grp.setPointerCapture(e.pointerId);
          } catch (_) {
          }
          showCenteringLoupe(state, pickSide, pickKind, p0, e.clientX, e.clientY, true, getLoupeMount(), pickGrp);
          window.addEventListener("pointermove", onMove, { capture: true, passive: false });
          window.addEventListener("pointerup", onUp, true);
          window.addEventListener("pointercancel", onUp, true);
        };
        const blockEvt = (e) => {
          e.preventDefault();
          e.stopPropagation();
        };
        const stopProp = (e) => {
          e.stopPropagation();
        };
        grp.addEventListener("pointerdown", onDown);
        grp.addEventListener("mousedown", stopProp);
        grp.addEventListener("mouseup", stopProp);
        grp.addEventListener("dragstart", blockEvt);
        grp.addEventListener("click", blockEvt);
      }
    }
    const loupeEntry = { svg, state, imgEl: opts.imgEl || state && state.imgEl || null, clientToSvg, getRect: opts.getRect || null, setHover, isLightbox: !isInline };
    loupeTargets.add(loupeEntry);
    ensureLoupeHoverTracker();
    return {
      syncAll,
      isDragging: () => Boolean(activeDrag),
      destroy: () => {
        abortActiveDrag(false);
        activeTouchPointers.clear();
        window.removeEventListener("pointerdown", onGlobalPointerDown, true);
        window.removeEventListener("pointerup", onGlobalPointerEnd, true);
        window.removeEventListener("pointercancel", onGlobalPointerEnd, true);
        window.removeEventListener("touchstart", onGlobalTouchStart, true);
        loupeTargets.delete(loupeEntry);
      }
    };
  }
  async function runPsaCertPage() {
    if (activePsaCertCleanup) {
      activePsaCertCleanup();
      activePsaCertCleanup = null;
    }
    injectCss();
    const settings = await loadSettings();
    const guidesEnabled = !!(settings && settings.centeringGuides);
    const processedImgs = /* @__PURE__ */ new WeakMap();
    const activeStates = /* @__PURE__ */ new Set();
    const stateByKey = /* @__PURE__ */ new Map();
    let currentRow = null;
    let activeLightbox = null;
    const certImgKey = (url) => {
      if (!url) return "";
      try {
        const u = new URL(url, location.href);
        const m = u.pathname.match(/\/cert\/(\d+)\/(?:(?:small|medium|large|original|full)\/)?([^/?#]+)/i);
        if (m) return `${m[1]}/${m[2]}`;
        const inner = u.searchParams.get("url");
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
        if (getComputedStyle(p).position === "fixed") fixedTop = p;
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
        if (typeof getComputedStyle === "function" && getComputedStyle(img).display === "none") return false;
        const r = typeof img.getBoundingClientRect === "function" ? img.getBoundingClientRect() : null;
        if (r && r.width > 0 && r.height > 0 && (r.width < 80 || r.height < 80)) return false;
        return true;
      };
      const primary = [...document.querySelectorAll('img[itemprop="contentUrl"][src*="cloudfront.net/cert/"], img[itemprop="contentUrl"][src*="cert%2F"]')].filter(isCandidate);
      const all = [...document.querySelectorAll('img[src*="cloudfront.net/cert/"], img[src*="cert%2F"]')].filter(isCandidate);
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
      const candidates = [...document.querySelectorAll('img[src*="cloudfront.net/cert/"], img[src*="cert%2F"]')].filter((img) => isInModalOverlay(img));
      let best = null;
      let bestArea = 0;
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      for (const img of candidates) {
        const cs = getComputedStyle(img);
        if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0) continue;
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
    const getPaintedImgRect2 = (img) => {
      const r = img.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
      const nw = img.naturalWidth || 0;
      const nh = img.naturalHeight || 0;
      const fit = getComputedStyle(img).objectFit;
      if (!nw || !nh || !fit || fit === "fill" || fit === "none") {
        return box(r.left, r.top, r.width, r.height);
      }
      if (fit === "scale-down" && nw <= r.width && nh <= r.height) {
        return box(r.left + (r.width - nw) / 2, r.top + (r.height - nh) / 2, nw, nh);
      }
      const imgAspect = nw / nh;
      const boxAspect = r.width / r.height;
      if (fit === "contain" || fit === "scale-down") {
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
      if (lb.container && lb.dragGuard) lb.container.removeEventListener("click", lb.dragGuard, true);
      if (lb.container) lb.container.classList.remove("psa-cf-lb-active");
      if (lb.state && lb.state.lbRefresh === lb.refresh) lb.state.lbRefresh = null;
    };
    const attachLightboxOverlay = (lbImg, state, srcKey) => {
      cleanupLightbox();
      const container = getModalContainer(lbImg) || document.body;
      container.classList.add("psa-cf-lb-active");
      if (!guidesEnabled) {
        const loupeEntry = { svg: null, state, imgEl: lbImg, getRect: () => getPaintedImgRect2(lbImg), isLightbox: true };
        loupeTargets.add(loupeEntry);
        ensureLoupeHoverTracker();
        activeLightbox = {
          imgEl: lbImg,
          srcKey,
          state,
          container,
          svg: null,
          hud: null,
          sync: { destroy: () => {
            loupeTargets.delete(loupeEntry);
          } },
          refresh: null,
          rafId: 0,
          dragGuard: null
        };
        return;
      }
      const svg = svgEl("svg", {
        class: "psa-cf-lb-svg",
        viewBox: `0 0 ${state.width} ${state.height}`,
        preserveAspectRatio: "none"
      });
      if (!state.showOverlay) svg.style.display = "none";
      let lbJustDraggedAt = 0;
      const dragGuard = (e) => {
        if (Date.now() - lbJustDraggedAt < 350) {
          e.preventDefault();
          e.stopPropagation();
        }
      };
      container.addEventListener("click", dragGuard, true);
      const sync = populateDraggableSvgLines(svg, state, {
        inline: false,
        imgEl: lbImg,
        getRect: () => getPaintedImgRect2(lbImg),
        onDragStart: () => {
          lbJustDraggedAt = Date.now();
        },
        onDragEnd: () => {
          lbJustDraggedAt = Date.now();
        }
      });
      const sideLabel = state.sideKey === "back" ? "Back" : "Front";
      const gradeBadge = el("span", { className: "psa-cf-psa-grade" });
      const lrText = el("span");
      const lrSub = el("span", { className: "psa-cf-lb-sub" });
      const tbText = el("span");
      const tbSub = el("span", { className: "psa-cf-lb-sub" });
      const toggleBtn = el("button", { type: "button", className: "psa-cf-lb-btn" }, state.showOverlay ? "Hide" : "Show");
      toggleBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.showOverlay = !state.showOverlay;
        if (state.notify) state.notify();
      });
      const resetBtn = el("button", { type: "button", className: "psa-cf-lb-btn" }, "Reset");
      resetBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resetCenteringLines(state);
        if (state.notify) state.notify();
      });
      const hud = el(
        "div",
        { id: "psa-cf-lb-hud" },
        el("span", { className: "psa-cf-lb-side" }, `${sideLabel}`),
        gradeBadge,
        el("span", { className: "psa-cf-lb-metric" }, lrText, lrSub),
        el("span", { className: "psa-cf-lb-metric" }, tbText, tbSub),
        el("div", { className: "psa-cf-lb-actions" }, toggleBtn, resetBtn)
      );
      hud.addEventListener("pointerdown", (e) => e.stopPropagation());
      hud.addEventListener("click", (e) => e.stopPropagation());
      const refresh = () => {
        const m = computeCenteringMetrics(state.curLines, state.slab, state.sideKey);
        gradeBadge.textContent = m.gradeLabel;
        gradeBadge.className = `psa-cf-psa-grade ${m.gradeCls}`;
        lrText.textContent = `L/R ${m.lr[0].toFixed(1)} / ${m.lr[1].toFixed(1)}`;
        lrSub.textContent = `(${Math.round(m.mL)}/${Math.round(m.mR)}px)`;
        tbText.textContent = `T/B ${m.tb[0].toFixed(1)} / ${m.tb[1].toFixed(1)}`;
        tbSub.textContent = `(${Math.round(m.mT)}/${Math.round(m.mB)}px)`;
        resetBtn.disabled = !state.adjusted;
        svg.style.display = state.showOverlay ? "" : "none";
        if (!state.showOverlay && loupeDragging && loupeOwnerState === state) {
          loupeDragging = false;
          hideCenteringLoupe();
        }
        toggleBtn.textContent = state.showOverlay ? "Hide" : "Show";
        sync.syncAll();
      };
      state.lbRefresh = refresh;
      container.appendChild(svg);
      container.appendChild(hud);
      refresh();
      const getFixedContainingOffset = (node) => {
        if (!node || node === document.body || node === document.documentElement || typeof getComputedStyle !== "function") {
          return { x: 0, y: 0 };
        }
        const cs = getComputedStyle(node);
        if (!cs) return { x: 0, y: 0 };
        const hasCb = cs.transform && cs.transform !== "none" || cs.backdropFilter && cs.backdropFilter !== "none" || cs.webkitBackdropFilter && cs.webkitBackdropFilter !== "none" || cs.filter && cs.filter !== "none" || cs.perspective && cs.perspective !== "none" || cs.contain && /(?:layout|paint|strict|content)/.test(cs.contain);
        if (!hasCb || typeof node.getBoundingClientRect !== "function") return { x: 0, y: 0 };
        const cr = node.getBoundingClientRect();
        return {
          x: cr.left + (node.clientLeft || 0),
          y: cr.top + (node.clientTop || 0)
        };
      };
      let lastRect = null;
      const syncRect = () => {
        if (!activeLightbox || activeLightbox.svg !== svg) return;
        if (!lbImg.isConnected) {
          cleanupLightbox();
          return;
        }
        const curKey = certImgKey(lbImg.currentSrc || lbImg.src || "");
        if (curKey && curKey !== srcKey) {
          const nextState = stateByKey.get(curKey);
          if (nextState && nextState.ready) {
            attachLightboxOverlay(lbImg, nextState, curKey);
            return;
          }
          cleanupLightbox();
          return;
        }
        const rect = getPaintedImgRect2(lbImg);
        if (!rect || rect.width < 100 || rect.height < 120) {
          svg.style.visibility = "hidden";
        } else {
          svg.style.visibility = "";
          const off = getFixedContainingOffset(container);
          const left = rect.left - off.x;
          const top = rect.top - off.y;
          if (!lastRect || Math.abs(left - lastRect.left) > 0.25 || Math.abs(top - lastRect.top) > 0.25 || Math.abs(rect.width - lastRect.width) > 0.25 || Math.abs(rect.height - lastRect.height) > 0.25) {
            lastRect = { left, top, width: rect.width, height: rect.height };
            svg.style.left = `${left}px`;
            svg.style.top = `${top}px`;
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
      const key = certImgKey(lbImg.currentSrc || lbImg.src || "");
      let st = key ? stateByKey.get(key) : null;
      if (!st) {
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
      let bar = document.getElementById("psa-cf-psa-bar");
      if (bar && bar.isConnected && currentRow && currentRow.isConnected) return bar;
      if (bar && bar.parentNode) bar.remove();
      bar = el("div", { id: "psa-cf-psa-bar" });
      currentRow = imgRow;
      if (imgRow && imgRow.parentElement) {
        imgRow.parentElement.insertBefore(bar, imgRow.nextSibling);
      } else {
        document.body.appendChild(bar);
      }
      return bar;
    };
    const attachToImage = async (imgEl, idx) => {
      const src = imgEl.getAttribute("src") || imgEl.currentSrc || imgEl.src || "";
      if (!src) return;
      const imgKey = certImgKey(src);
      const prev = processedImgs.get(imgEl);
      if (prev) {
        if (prev.src === src || imgKey && prev.imgKey === imgKey) return;
        cleanupState(prev);
      }
      const host = imgEl.closest("button") || imgEl.parentElement;
      if (!host) return;
      if (guidesEnabled && getComputedStyle(host).position === "static") host.style.position = "relative";
      let cardEl = null;
      if (guidesEnabled) {
        const imgRow = host.parentElement;
        const bar = ensureSummaryBar(imgRow);
        cardEl = el("div", { className: "psa-cf-psa-card" }, el("div", { className: "psa-cf-psa-status" }, `Measuring image ${idx + 1}…`));
        bar.appendChild(cardEl);
      }
      const state = {
        imgEl,
        src,
        imgKey,
        host,
        cardEl,
        cancelled: false,
        ready: false,
        sideKey: idx === 1 ? "back" : "front",
        showOverlay: guidesEnabled,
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
        notify: null
      };
      processedImgs.set(imgEl, state);
      activeStates.add(state);
      if (imgKey) stateByKey.set(imgKey, state);
      if (guidesEnabled && !host.dataset.psaCfDragGuard) {
        host.dataset.psaCfDragGuard = "1";
        host.addEventListener("click", (e) => {
          for (const im of host.querySelectorAll("img")) {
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
        if (!guidesEnabled) {
          const dims = await readImageDimensions(fetched.buf, 1600);
          if (state.cancelled || !imgEl.isConnected) return;
          state.width = dims.width;
          state.height = dims.height;
          state.showOverlay = false;
          state.ready = true;
          if (state.hiRes && fetched.url && fetched.url !== src) {
            state.src = fetched.url;
            const fetchedKey = certImgKey(fetched.url);
            if (fetchedKey && !stateByKey.has(fetchedKey)) stateByKey.set(fetchedKey, state);
            imgEl.removeAttribute("srcset");
            imgEl.src = fetched.url;
          }
          const loupeEntry = { svg: null, state, imgEl, getRect: () => getPaintedImgRect2(imgEl), isLightbox: false };
          loupeTargets.add(loupeEntry);
          ensureLoupeHoverTracker();
          state.inlineSync = { destroy: () => {
            loupeTargets.delete(loupeEntry);
          } };
          syncLightbox();
          return;
        }
        const decoded = await decodeBlobToCanvas(fetched.buf, 1600);
        if (state.cancelled || !imgEl.isConnected) return;
        const detectedSide = CenteringEngine.detectSlabSide(decoded);
        state.sideKey = detectedSide;
        state.showOverlay = detectedSide !== "back";
        const res = detectedSide === "back" ? CenteringEngine.analyzeBack({ width: decoded.width, height: decoded.height, data: decoded.data }) : CenteringEngine.analyzeFront({ width: decoded.width, height: decoded.height, data: decoded.data });
        const slab = res.slab || CenteringEngine.detectSlabBox({ width: decoded.width, height: decoded.height, data: decoded.data });
        state.width = decoded.width;
        state.height = decoded.height;
        state.slab = slab;
        state.res = res;
        state.autoLines = buildInitialLines(res, decoded.width, decoded.height, detectedSide);
        state.curLines = cloneCenteringLines(state.autoLines);
        state.ready = true;
        if (!res.ok) {
          state.note = "Auto-detect was uncertain — drag lines to adjust.";
        } else if (res.confidence < 0.45) {
          state.note = "Lower-confidence fit — drag lines to refine if needed.";
        }
        if (state.hiRes && fetched.url && fetched.url !== src) {
          state.src = fetched.url;
          const fetchedKey = certImgKey(fetched.url);
          if (fetchedKey && !stateByKey.has(fetchedKey)) stateByKey.set(fetchedKey, state);
          imgEl.removeAttribute("srcset");
          imgEl.src = fetched.url;
        }
      } catch (e) {
        if (state.cancelled || !imgEl.isConnected) return;
        warn("PSA page upgrade/centering failed", src, e);
        if (cardEl) cardEl.replaceChildren(el("div", { className: "psa-cf-psa-status" }, `Could not measure image ${idx + 1}.`));
        return;
      }
      if (state.cancelled || !imgEl.isConnected) return;
      const svg = svgEl("svg", {
        class: "psa-cf-psa-svg",
        viewBox: `0 0 ${state.width} ${state.height}`,
        preserveAspectRatio: "none"
      });
      state.svgEl = svg;
      state.inlineSync = populateDraggableSvgLines(svg, state, {
        inline: true,
        imgEl,
        getRect: () => getPaintedImgRect2(imgEl),
        onDragStart: () => {
          state.justDraggedAt = Date.now();
        },
        onDragEnd: () => {
          state.justDraggedAt = Date.now();
        }
      });
      host.appendChild(svg);
      const syncInlinePos = () => {
        if (state.cancelled || !imgEl.isConnected || !host.isConnected || !svg.isConnected) return;
        const ir = getPaintedImgRect2(imgEl);
        if (!ir) return;
        const hr = host.getBoundingClientRect();
        svg.style.left = `${ir.left - hr.left - host.clientLeft}px`;
        svg.style.top = `${ir.top - hr.top - host.clientTop}px`;
        svg.style.width = `${ir.width}px`;
        svg.style.height = `${ir.height}px`;
      };
      const ro = typeof ResizeObserver === "function" ? new ResizeObserver(syncInlinePos) : null;
      if (ro) {
        ro.observe(imgEl);
        ro.observe(host);
      }
      const vv = typeof window !== "undefined" && window.visualViewport ? window.visualViewport : null;
      imgEl.addEventListener("load", syncInlinePos);
      window.addEventListener("resize", syncInlinePos, { passive: true });
      if (vv && typeof vv.addEventListener === "function") {
        vv.addEventListener("resize", syncInlinePos, { passive: true });
        vv.addEventListener("scroll", syncInlinePos, { passive: true });
      }
      state.cleanupInlinePos = () => {
        if (ro) ro.disconnect();
        imgEl.removeEventListener("load", syncInlinePos);
        window.removeEventListener("resize", syncInlinePos);
        if (vv && typeof vv.removeEventListener === "function") {
          vv.removeEventListener("resize", syncInlinePos);
          vv.removeEventListener("scroll", syncInlinePos);
        }
      };
      syncInlinePos();
      const sideLabel = state.sideKey === "back" ? "Back" : "Front";
      const gradeBadge = el("span", { className: "psa-cf-psa-grade" });
      const lrLine = el("div", { className: "psa-cf-psa-metric" });
      const tbLine = el("div", { className: "psa-cf-psa-metric" });
      const noteEl = state.note ? el("div", { className: "psa-cf-psa-note" }, state.note) : null;
      const toggleBtn = el("button", { type: "button", className: "psa-cf-psa-btn" }, "Hide");
      toggleBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.showOverlay = !state.showOverlay;
        if (state.notify) state.notify();
      });
      const resetBtn = el("button", { type: "button", className: "psa-cf-psa-btn" }, "Reset");
      resetBtn.addEventListener("click", (e) => {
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
        svg.style.display = state.showOverlay ? "" : "none";
        if (!state.showOverlay && loupeDragging && loupeOwnerState === state) {
          loupeDragging = false;
          hideCenteringLoupe();
        }
        toggleBtn.textContent = state.showOverlay ? "Hide" : "Show";
        syncInlinePos();
        if (state.inlineSync) state.inlineSync.syncAll();
        if (state.lbRefresh) state.lbRefresh();
      };
      state.notify = refreshCard;
      refreshCard();
      cardEl.replaceChildren(
        el(
          "div",
          { className: "psa-cf-psa-card-head" },
          el("span", { className: "psa-cf-psa-side" }, `${sideLabel} Centering`),
          gradeBadge
        ),
        el("div", { className: "psa-cf-psa-metrics" }, lrLine, tbLine),
        ...noteEl ? [noteEl] : [],
        el("div", { className: "psa-cf-psa-actions" }, toggleBtn, resetBtn)
      );
      syncLightbox();
    };
    const isDepartmentsPage = () => /\/departments(?:\/|$)/i.test(location.pathname);
    const scanDom = () => {
      if (isDepartmentsPage()) {
        for (const st of [...activeStates]) cleanupState(st);
        cleanupLightbox();
        const bar2 = document.getElementById("psa-cf-psa-bar");
        if (bar2) bar2.remove();
        currentRow = null;
        return;
      }
      for (const st of [...activeStates]) {
        if (!st.imgEl.isConnected) cleanupState(st);
      }
      const imgs = findCertImages();
      imgs.forEach((img, idx) => {
        attachToImage(img, idx);
      });
      const bar = document.getElementById("psa-cf-psa-bar");
      if (bar && !bar.childElementCount) bar.remove();
      syncLightbox();
    };
    const isOwnPsaNode = (n) => {
      const node = n && n.nodeType === 1 ? n : n && n.parentElement;
      return !!(node && node.closest("#psa-cf-psa-bar, #psa-cf-lb-hud, #psa-cf-loupe, .psa-cf-psa-svg, .psa-cf-lb-svg"));
    };
    const isOwnPsaMutation = (m) => {
      if (isOwnPsaNode(m.target)) return true;
      if (m.type === "childList") {
        const nodes = [...m.addedNodes, ...m.removedNodes];
        if (nodes.length && nodes.every(isOwnPsaNode)) return true;
      }
      return false;
    };
    scanDom();
    window.addEventListener("popstate", scanDom);
    const mo = new MutationObserver((muts) => {
      if (muts.every(isOwnPsaMutation)) return;
      scanDom();
    });
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "class", "style", "hidden", "open", "aria-hidden"]
    });
    activePsaCertCleanup = () => {
      mo.disconnect();
      window.removeEventListener("popstate", scanDom);
      for (const st of [...activeStates]) cleanupState(st);
      cleanupLightbox();
      const bar = document.getElementById("psa-cf-psa-bar");
      if (bar) bar.remove();
      currentRow = null;
    };
    log("PSA cert centering active");
  }

  // src/scanner/graders.js
  var EXTRA_SCANNER_GRADERS = [
    {
      id: "BGS",
      label: "BGS",
      defaultOn: true,
      titleRe: /\b(?:BGS|BVG|BECKETT)\b/i,
      certUrl: (c) => `https://www.beckett.com/grading/card-lookup?item_id=${encodeURIComponent(c)}&item_type=BGS`
    },
    {
      id: "SGC",
      label: "SGC",
      defaultOn: true,
      titleRe: /\bSGC\b/i,
      certUrl: (c) => `https://gosgc.com/cert-code-lookup?cert=${encodeURIComponent(c)}`
    }
  ];
  var SCANNER_GRADERS = /* @__PURE__ */ (() => [...GRADERS, ...EXTRA_SCANNER_GRADERS])();
  var SCANNER_GRADER_MAP = /* @__PURE__ */ (() => Object.fromEntries(SCANNER_GRADERS.map((g) => [g.id, g])))();
  var ALL_SCANNER_GRADERS = /* @__PURE__ */ (() => Object.fromEntries(SCANNER_GRADERS.map((g) => [g.id, true])))();
  var BGS_CERT_URL_RE = /beckett\.com\/grading\/(?:(?:card-lookup|pop-report)[^\s]*?[?&](?:item_id|cert(?:_?num|id)?)=|cert\/)(\d{7,10})\b/i;
  var SGC_CERT_URL_RE = /(?:go)?sgc(?:card)?\.com\/(?:cert-code-lookup|cert)(?:\/|\?[^\s]*?(?:cert|code|id)=)(\d{7}(?:-\d{1,4})?|\d{4,6}-\d{1,4})\b/i;
  function parseScannerBarcode(rawText, format = "", allowedGraders = null) {
    if (!rawText) return null;
    const text = String(rawText);
    const allowPsa = !allowedGraders || Boolean(allowedGraders.PSA);
    const allowTag = !allowedGraders || Boolean(allowedGraders.TAG);
    const allowCgc = !allowedGraders || Boolean(allowedGraders.CGC);
    const allowAce = !allowedGraders || Boolean(allowedGraders.ACE);
    const allowBgs = !allowedGraders || Boolean(allowedGraders.BGS);
    const allowSgc = !allowedGraders || Boolean(allowedGraders.SGC);
    const normFormat = String(format || "").toLowerCase().replace(/[_-]/g, "");
    if (allowBgs) {
      const bgsUrl = text.match(BGS_CERT_URL_RE);
      if (bgsUrl) return { grader: "BGS", cert: bgsUrl[1] };
    }
    if (allowSgc) {
      const sgcUrl = text.match(SGC_CERT_URL_RE);
      if (sgcUrl) return { grader: "SGC", cert: sgcUrl[1] };
    }
    const baseAllowed = { PSA: allowPsa, TAG: allowTag, CGC: allowCgc, ACE: allowAce };
    const t = text.trim();
    if (!t) return null;
    if (/https?:\/\/|taggrading\.com|cgc(?:cards|comics)\.com|acegrading\.com|psacard\.com|cert\//i.test(t)) {
      return parseBarcode(t, baseAllowed);
    }
    if (allowSgc && /^\d{4,7}-\d{1,4}$/.test(t)) {
      return { grader: "SGC", cert: t };
    }
    const bgsFormatOk = !normFormat || normFormat === "code128" || normFormat === "itf" || normFormat === "qrcode";
    if (allowBgs && bgsFormatOk && /^0\d{9}$/.test(t)) {
      return { grader: "BGS", cert: t };
    }
    if (allowSgc && /^\d{7}$/.test(t)) {
      return { grader: "SGC", cert: t };
    }
    const baseHit = parseBarcode(t, baseAllowed);
    if (baseHit) return baseHit;
    if (allowBgs && bgsFormatOk) {
      if (!allowCgc && /^\d{10}$/.test(t)) return { grader: "BGS", cert: t };
      if (!allowPsa && !allowSgc && /^\d{7,9}$/.test(t)) return { grader: "BGS", cert: t };
    }
    return null;
  }
  var CARD_LADDER_CSV_HEADERS = /* @__PURE__ */ Object.freeze([
    "Date Purchased",
    "Cert #",
    "Grader",
    "Investment",
    "Notes"
  ]);
  var CL_CSV_GRADER_NAME = /* @__PURE__ */ Object.freeze({
    psa: "PSA",
    cgc: "CGC",
    beckett: "Beckett",
    sgc: "SGC"
  });
  function sanitizeCsvTextCell(value) {
    if (value == null) return "";
    const str = String(value);
    if (!str) return "";
    if (/^[\t\r ]*[=+\-@]|^[\t\r]/.test(str)) {
      return `'${str}`;
    }
    return str;
  }
  function escapeCsvCell(value) {
    const str = value == null ? "" : String(value);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }
  function buildCardLadderCertCsv(cards, opts = {}) {
    const list = Array.isArray(cards) ? cards : [];
    const lineEnding = opts.lineEnding || "\r\n";
    const dedupe = opts.dedupe !== false;
    const defaultDate = opts.datePurchased == null ? "" : String(opts.datePurchased).trim();
    const defaultInvestment = opts.investment == null ? "" : String(opts.investment).trim();
    const defaultNotes = opts.notes == null ? "" : String(opts.notes);
    const imported = [];
    const skipped = [];
    const seen = /* @__PURE__ */ new Set();
    const lines = [CARD_LADDER_CSV_HEADERS.map(escapeCsvCell).join(",")];
    for (const card of list) {
      if (!card || typeof card !== "object") {
        skipped.push({ card, grader: "", cert: "", reason: "invalid_cert" });
        continue;
      }
      const rawGrader = String(card.grader || "").trim();
      const cert = String(card.cert == null ? "" : card.cert).trim();
      const clGrader = cardLadderCertGrader(rawGrader);
      if (!clGrader) {
        skipped.push({ card, grader: rawGrader.toUpperCase(), cert, reason: "unsupported_grader" });
        continue;
      }
      if (!isValidCardLadderCert(clGrader, cert)) {
        skipped.push({ card, grader: rawGrader.toUpperCase(), cert, reason: "invalid_cert" });
        continue;
      }
      const csvGrader = CL_CSV_GRADER_NAME[clGrader];
      const dedupeKey = `${csvGrader}:${cert}`;
      if (dedupe && seen.has(dedupeKey)) {
        skipped.push({ card, grader: rawGrader.toUpperCase(), cert, reason: "duplicate" });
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
        escapeCsvCell(safeNotes)
      ].join(","));
      imported.push({
        cert,
        grader: rawGrader.toUpperCase(),
        csvGrader,
        datePurchased: safeDate,
        investment: safeInv,
        notes: safeNotes,
        card
      });
    }
    return {
      csv: lines.join(lineEnding),
      imported,
      skipped
    };
  }

  // src/scanner/mfsr.js
  function createMfsrEngine() {
    function clamp(v, lo, hi) {
      return v < lo ? lo : v > hi ? hi : v;
    }
    function rgbaToGrayLuma2(imgData, useRed) {
      const d = imgData.data;
      const n = imgData.width * imgData.height;
      const out = new Uint8Array(n);
      if (useRed) {
        for (let i = 0, p = 0; p < n; i += 4, p++) out[p] = d[i];
      } else {
        for (let i = 0, p = 0; p < n; i += 4, p++) {
          out[p] = 54 * d[i] + 183 * d[i + 1] + 19 * d[i + 2] + 128 >> 8;
        }
      }
      return out;
    }
    function contrastStretchGray2(arr, pLo, pHi) {
      const loFrac = pLo == null ? 0.02 : pLo;
      const hiFrac = pHi == null ? 0.98 : pHi;
      const hist = new Uint32Array(256);
      const n = arr.length;
      for (let i = 0; i < n; i++) {
        const v = arr[i];
        hist[v <= 0 ? 0 : v >= 255 ? 255 : v + 0.5 | 0]++;
      }
      let acc = 0;
      let lo = 0;
      let hi = 255;
      let gotLo = false;
      const loTarget = n * loFrac;
      const hiTarget = n * hiFrac;
      for (let i = 0; i < 256; i++) {
        acc += hist[i];
        if (!gotLo && acc >= loTarget) {
          lo = i;
          gotLo = true;
        }
        if (acc >= hiTarget) {
          hi = i;
          break;
        }
      }
      const span = hi > lo ? hi - lo : 1;
      const scale = 255 / span;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const v = (arr[i] - lo) * scale;
        out[i] = v <= 0 ? 0 : v >= 255 ? 255 : v;
      }
      return { data: out, lo, hi };
    }
    function makeGaussianKernel1D(sigma) {
      const s = Math.max(0.3, Number(sigma) || 0.85);
      const rad = Math.max(1, Math.ceil(s * 2.5));
      const ker = new Float32Array(rad * 2 + 1);
      const inv2s2 = 1 / (2 * s * s);
      let sum = 0;
      for (let i = -rad; i <= rad; i++) {
        const v = Math.exp(-(i * i) * inv2s2);
        ker[i + rad] = v;
        sum += v;
      }
      for (let i = 0; i < ker.length; i++) ker[i] /= sum;
      return { ker, rad };
    }
    function convolve1DHorizontal(src, w, ker, rad, dst) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let i = -rad; i <= rad; i++) {
          let xx = x + i;
          if (xx < 0) xx = 0;
          else if (xx >= w) xx = w - 1;
          acc += src[xx] * ker[i + rad];
        }
        dst[x] = acc;
      }
    }
    function deconv1DRL2(arr, w, h, sigma, iters) {
      const width = Math.max(1, w | 0);
      const height = Math.max(1, h | 0);
      const iterations = Math.max(1, iters == null ? 10 : iters | 0);
      const { ker, rad } = makeGaussianKernel1D(sigma == null ? 1.7 : sigma);
      const out = new Float32Array(width * height);
      const obs = new Float32Array(width);
      const est = new Float32Array(width);
      const blur = new Float32Array(width);
      const ratio = new Float32Array(width);
      const corr = new Float32Array(width);
      for (let y = 0; y < height; y++) {
        const row = y * width;
        for (let x = 0; x < width; x++) {
          const v = Number(arr[row + x]);
          const safe = Number.isFinite(v) ? clamp(v, 1, 255) : 1;
          obs[x] = safe;
          est[x] = safe;
        }
        for (let it = 0; it < iterations; it++) {
          convolve1DHorizontal(est, width, ker, rad, blur);
          for (let x = 0; x < width; x++) {
            ratio[x] = obs[x] / (blur[x] > 1e-3 ? blur[x] : 1e-3);
          }
          convolve1DHorizontal(ratio, width, ker, rad, corr);
          for (let x = 0; x < width; x++) {
            const nv = est[x] * corr[x];
            est[x] = nv <= 0 ? 0 : nv >= 255 ? 255 : nv;
          }
        }
        out.set(est, row);
      }
      return out;
    }
    function lanczos3(x) {
      const ax = x < 0 ? -x : x;
      if (ax < 1e-6) return 1;
      if (ax >= 3) return 0;
      const px = Math.PI * ax;
      return 3 * Math.sin(px) * Math.sin(px / 3) / (px * px);
    }
    function upsample1DLanczos(src, sw, scale) {
      const dw = Math.max(2, Math.round(sw * scale));
      const out = new Float32Array(dw);
      for (let x = 0; x < dw; x++) {
        const sx = (x + 0.5) / scale - 0.5;
        const i0 = Math.floor(sx) - 2;
        const i1 = Math.floor(sx) + 3;
        let acc = 0;
        let wsum = 0;
        for (let i = i0; i <= i1; i++) {
          const k = lanczos3(sx - i);
          const ci = i < 0 ? 0 : i >= sw ? sw - 1 : i;
          acc += src[ci] * k;
          wsum += k;
        }
        const v = acc / (wsum || 1);
        out[x] = v <= 0 ? 0 : v >= 255 ? 255 : v;
      }
      return out;
    }
    function upsample2DLanczos(src, sw, sh, scale) {
      const dw = Math.max(2, Math.round(sw * scale));
      const dh = Math.max(2, Math.round(sh * scale));
      const tmp = new Float32Array(dw * sh);
      for (let x = 0; x < dw; x++) {
        const sx = (x + 0.5) / scale - 0.5;
        const i0 = Math.floor(sx) - 2;
        const i1 = Math.floor(sx) + 3;
        const idxs = [];
        const wts = [];
        let wsum = 0;
        for (let i = i0; i <= i1; i++) {
          const k = lanczos3(sx - i);
          idxs.push(i < 0 ? 0 : i >= sw ? sw - 1 : i);
          wts.push(k);
          wsum += k;
        }
        const invW = 1 / (wsum || 1);
        for (let y = 0; y < sh; y++) {
          const row = y * sw;
          let acc = 0;
          for (let t = 0; t < idxs.length; t++) acc += src[row + idxs[t]] * wts[t];
          tmp[y * dw + x] = acc * invW;
        }
      }
      const out = new Float32Array(dw * dh);
      for (let y = 0; y < dh; y++) {
        const sy = (y + 0.5) / scale - 0.5;
        const j0 = Math.floor(sy) - 2;
        const j1 = Math.floor(sy) + 3;
        const idxs = [];
        const wts = [];
        let wsum = 0;
        for (let j = j0; j <= j1; j++) {
          const k = lanczos3(sy - j);
          idxs.push(j < 0 ? 0 : j >= sh ? sh - 1 : j);
          wts.push(k);
          wsum += k;
        }
        const invW = 1 / (wsum || 1);
        const drow = y * dw;
        for (let x = 0; x < dw; x++) {
          let acc = 0;
          for (let t = 0; t < idxs.length; t++) acc += tmp[idxs[t] * dw + x] * wts[t];
          const v = acc * invW;
          out[drow + x] = v <= 0 ? 0 : v >= 255 ? 255 : v;
        }
      }
      return { data: out, width: dw, height: dh };
    }
    function toPaddedBarcodeImageData2(arr, w, h, padX, padY, threshold) {
      const px = padX == null ? Math.max(20, Math.round(w * 0.08)) : padX;
      const py = padY == null ? 10 : padY;
      const ow = w + px * 2;
      const oh = h + py * 2;
      const out = new ImageData(ow, oh);
      const d = out.data;
      d.fill(255);
      const hasThresh = threshold != null;
      for (let y = 0; y < h; y++) {
        const srow = y * w;
        const drow = (y + py) * ow + px;
        for (let x = 0; x < w; x++) {
          let v = arr[srow + x];
          if (hasThresh) v = v >= threshold ? 255 : 0;
          else v = v <= 0 ? 0 : v >= 255 ? 255 : v + 0.5 | 0;
          const o = (drow + x) * 4;
          d[o] = v;
          d[o + 1] = v;
          d[o + 2] = v;
          d[o + 3] = 255;
        }
      }
      return out;
    }
    function profile1DToImageData2(prof, stripH, padX, padY, threshold) {
      const w = prof.length;
      const h = stripH || 40;
      const px = padX == null ? Math.max(24, Math.round(w * 0.08)) : padX;
      const py = padY == null ? 8 : padY;
      const ow = w + px * 2;
      const oh = h + py * 2;
      const out = new ImageData(ow, oh);
      const d = out.data;
      d.fill(255);
      const hasThresh = threshold != null;
      const rowBytes = new Uint8ClampedArray(w * 4);
      for (let x = 0; x < w; x++) {
        let v = prof[x];
        if (hasThresh) v = v >= threshold ? 255 : 0;
        else v = v <= 0 ? 0 : v >= 255 ? 255 : v + 0.5 | 0;
        const o = x * 4;
        rowBytes[o] = v;
        rowBytes[o + 1] = v;
        rowBytes[o + 2] = v;
        rowBytes[o + 3] = 255;
      }
      for (let y = 0; y < h; y++) {
        d.set(rowBytes, ((y + py) * ow + px) * 4);
      }
      return out;
    }
    function locateBarcodePatchInRoi2(gray, w, h, maxCandidates) {
      const maxOut = maxCandidates == null ? 2 : maxCandidates;
      if (!gray || w < 64 || h < 20) return [];
      const cw = w >= 900 ? 8 : w >= 420 ? 6 : 4;
      const ch = h >= 320 ? 4 : h >= 160 ? 3 : 2;
      const gw = Math.floor(w / cw);
      const gh = Math.floor(h / ch);
      if (gw < 8 || gh < 4) return [];
      const cells = new Float32Array(gw * gh);
      const stepX = cw >= 6 ? 2 : 1;
      const stepY = ch >= 4 ? 2 : 1;
      let maxCell = 0;
      for (let gy = 0; gy < gh; gy++) {
        const y0 = Math.max(1, gy * ch);
        const y1 = Math.min(h - 2, (gy + 1) * ch);
        for (let gx = 0; gx < gw; gx++) {
          const x0 = Math.max(1, gx * cw);
          const x1 = Math.min(w - 2, (gx + 1) * cw);
          let acc = 0;
          let cnt = 0;
          for (let y = y0; y < y1; y += stepY) {
            const row = y * w;
            const rUp = row - w;
            const rDn = row + w;
            for (let x = x0; x < x1; x += stepX) {
              const dx = gray[row + x + 1] - gray[row + x - 1];
              const dy = gray[rDn + x] - gray[rUp + x];
              const adx = dx < 0 ? -dx : dx;
              const ady = dy < 0 ? -dy : dy;
              const aniso = adx - 1.35 * ady;
              if (aniso > 4) acc += aniso;
              cnt++;
            }
          }
          const val = cnt ? acc / cnt : 0;
          cells[gy * gw + gx] = val;
          if (val > maxCell) maxCell = val;
        }
      }
      if (maxCell < 5.5) return [];
      const smooth = new Float32Array(gw * gh);
      let smoothMax = 0;
      for (let gy = 0; gy < gh; gy++) {
        const row = gy * gw;
        for (let gx = 0; gx < gw; gx++) {
          let s = cells[row + gx] * 2;
          let wt = 2;
          if (gx > 0) {
            s += cells[row + gx - 1];
            wt++;
          }
          if (gx + 1 < gw) {
            s += cells[row + gx + 1];
            wt++;
          }
          if (gx > 1) {
            s += cells[row + gx - 2] * 0.5;
            wt += 0.5;
          }
          if (gx + 2 < gw) {
            s += cells[row + gx + 2] * 0.5;
            wt += 0.5;
          }
          const v = s / wt;
          smooth[row + gx] = v;
          if (v > smoothMax) smoothMax = v;
        }
      }
      const thresh = Math.max(4.5, smoothMax * 0.34);
      const visited = new Uint8Array(gw * gh);
      const rawBoxes = [];
      const stackX = new Int32Array(gw * gh);
      const stackY = new Int32Array(gw * gh);
      for (let gy = 0; gy < gh; gy++) {
        for (let gx = 0; gx < gw; gx++) {
          const startIdx = gy * gw + gx;
          if (visited[startIdx] || smooth[startIdx] < thresh) continue;
          visited[startIdx] = 1;
          let sp = 0;
          stackX[sp] = gx;
          stackY[sp] = gy;
          sp++;
          let minX = gx, maxX = gx, minY = gy, maxY = gy;
          let sumScore = 0;
          let cellCount = 0;
          while (sp > 0) {
            sp--;
            const cx = stackX[sp];
            const cy = stackY[sp];
            const idx = cy * gw + cx;
            sumScore += smooth[idx];
            cellCount++;
            if (cx < minX) minX = cx;
            if (cx > maxX) maxX = cx;
            if (cy < minY) minY = cy;
            if (cy > maxY) maxY = cy;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= gh) continue;
              const nRow = ny * gw;
              for (let dx = -2; dx <= 2; dx++) {
                if (dx === 0 && dy === 0) continue;
                if (dy !== 0 && (dx < -1 || dx > 1)) continue;
                const nx = cx + dx;
                if (nx < 0 || nx >= gw) continue;
                const nIdx = nRow + nx;
                if (!visited[nIdx] && smooth[nIdx] >= thresh * 0.85) {
                  visited[nIdx] = 1;
                  stackX[sp] = nx;
                  stackY[sp] = ny;
                  sp++;
                }
              }
            }
          }
          const bx0 = minX * cw;
          const by0 = minY * ch;
          const bw0 = Math.min(w - bx0, (maxX - minX + 1) * cw);
          const bh0 = Math.min(h - by0, (maxY - minY + 1) * ch);
          const aspect = bw0 / (bh0 || 1);
          const fill = cellCount / ((maxX - minX + 1) * (maxY - minY + 1));
          if (bw0 < 72 || bh0 < 12 || bw0 > w * 0.88 || bh0 > h * 0.65) continue;
          if (aspect < 2 || aspect > 15 || fill < 0.35) continue;
          const meanAniso = sumScore / (cellCount || 1);
          let lumaSum = 0;
          let lumaCnt = 0;
          const lyStep = Math.max(2, Math.floor(bh0 / 6));
          const lxStep = Math.max(4, Math.floor(bw0 / 16));
          for (let y = by0; y < by0 + bh0; y += lyStep) {
            const row = y * w;
            for (let x = bx0; x < bx0 + bw0; x += lxStep) {
              lumaSum += gray[row + x];
              lumaCnt++;
            }
          }
          const meanLuma = lumaCnt ? lumaSum / lumaCnt : 0;
          const brightBonus = clamp((meanLuma - 55) / 40, 0.4, 1.25);
          const sizeFactor = Math.sqrt(Math.min(cellCount, 80));
          rawBoxes.push({
            x: bx0,
            y: by0,
            w: bw0,
            h: bh0,
            score: meanAniso * sizeFactor * Math.min(1.4, fill + 0.3) * brightBonus
          });
        }
      }
      if (!rawBoxes.length) return [];
      rawBoxes.sort((a, b) => b.score - a.score);
      const refined = [];
      for (const cand of rawBoxes) {
        if (refined.length >= maxOut) break;
        let dup = false;
        for (const prev of refined) {
          const ix0 = Math.max(prev.barBox.x, cand.x);
          const iy0 = Math.max(prev.barBox.y, cand.y);
          const ix1 = Math.min(prev.barBox.x + prev.barBox.w, cand.x + cand.w);
          const iy1 = Math.min(prev.barBox.y + prev.barBox.h, cand.y + cand.h);
          if (ix1 > ix0 && iy1 > iy0) {
            const inter = (ix1 - ix0) * (iy1 - iy0);
            if (inter > 0.35 * Math.min(prev.barBox.w * prev.barBox.h, cand.w * cand.h)) {
              dup = true;
              break;
            }
          }
        }
        if (dup) continue;
        const ry0 = Math.max(1, cand.y - 6);
        const ry1 = Math.min(h - 2, cand.y + cand.h + 6);
        const rx0 = Math.max(1, cand.x);
        const rx1 = Math.min(w - 2, cand.x + cand.w);
        const rowE = new Float32Array(ry1 - ry0 + 1);
        let maxRowE = 0;
        let peakRow = 0;
        for (let y = ry0; y <= ry1; y++) {
          const row = y * w;
          const rUp = row - w;
          const rDn = row + w;
          let e = 0;
          for (let x = rx0; x < rx1; x++) {
            const dx = Math.abs(gray[row + x + 1] - gray[row + x - 1]);
            const dy = Math.abs(gray[rDn + x] - gray[rUp + x]);
            const a = dx - 1.3 * dy;
            if (a > 3) e += a;
          }
          const idx = y - ry0;
          rowE[idx] = e;
          if (e > maxRowE) {
            maxRowE = e;
            peakRow = idx;
          }
        }
        let topY = cand.y;
        let botY = cand.y + cand.h - 1;
        if (maxRowE > 0) {
          const rowCut = maxRowE * 0.3;
          let t = peakRow;
          while (t > 0 && rowE[t - 1] >= rowCut) t--;
          let b = peakRow;
          while (b + 1 < rowE.length && rowE[b + 1] >= rowCut) b++;
          topY = ry0 + t;
          botY = ry0 + b;
        }
        const tightH = Math.max(14, botY - topY + 1);
        const colStart = Math.max(1, cand.x - Math.round(cand.w * 0.08));
        const colEnd = Math.min(w - 2, cand.x + cand.w + Math.round(cand.w * 0.08));
        const colE = new Float32Array(colEnd - colStart + 1);
        let maxColE = 0;
        const yInner0 = topY + Math.floor(tightH * 0.15);
        const yInner1 = botY - Math.floor(tightH * 0.15);
        for (let x = colStart; x <= colEnd; x++) {
          let e = 0;
          for (let y = yInner0; y <= yInner1; y++) {
            const dx = Math.abs(gray[y * w + x + 1] - gray[y * w + x - 1]);
            e += dx;
          }
          colE[x - colStart] = e;
          if (e > maxColE) maxColE = e;
        }
        let leftX = cand.x;
        let rightX = cand.x + cand.w - 1;
        if (maxColE > 0) {
          const colCut = maxColE * 0.25;
          let lx = 0;
          while (lx < colE.length && colE[lx] < colCut) lx++;
          let rx = colE.length - 1;
          while (rx > lx && colE[rx] < colCut) rx--;
          if (rx - lx >= 56) {
            leftX = colStart + lx;
            rightX = colStart + rx;
          }
        }
        const barSpanW = Math.max(60, rightX - leftX + 1);
        const qzX = Math.max(4, Math.min(12, Math.round(barSpanW * 0.05)));
        const bx = Math.max(0, leftX - qzX);
        const bw = Math.min(w - bx, barSpanW + qzX * 2);
        const by = Math.max(0, topY - 2);
        const bh = Math.min(h - by, tightH + 4);
        const regPadX = w > 120 ? 14 : 2;
        const regPadY = h > 80 ? 14 : 2;
        const maxRegW = Math.max(32, w - regPadX * 2);
        const maxRegH = Math.max(24, h - regPadY * 2);
        const wantRegW = Math.min(maxRegW, Math.min(440, Math.max(bw + 60, Math.round(bw * 2.4))));
        const wantRegH = Math.min(maxRegH, Math.min(170, Math.max(bh + 64, Math.round(bh * 4.5))));
        const regX = clamp(Math.round(bx - Math.round(bw * 0.14)), regPadX, Math.max(regPadX, w - regPadX - wantRegW));
        const regY = clamp(Math.round(by - Math.round(wantRegH * 0.72)), regPadY, Math.max(regPadY, h - regPadY - wantRegH));
        const regW = Math.min(w - regX, wantRegW);
        const regH = Math.min(h - regY, wantRegH);
        refined.push({
          barBox: { x: bx, y: by, w: bw, h: bh },
          regBox: { x: regX, y: regY, w: regW, h: regH },
          score: cand.score
        });
      }
      return refined;
    }
    function measurePatchSharpness(gray, w, h, box) {
      const x0 = Math.max(1, box.x);
      const y0 = Math.max(1, box.y);
      const x1 = Math.min(w - 2, box.x + box.w);
      const y1 = Math.min(h - 2, box.y + box.h);
      let sum = 0;
      let cnt = 0;
      for (let y = y0; y < y1; y += 2) {
        const row = y * w;
        for (let x = x0; x < x1; x += 2) {
          const g = gray[row + x + 1] - gray[row + x - 1];
          sum += g * g;
          cnt++;
        }
      }
      return cnt ? Math.sqrt(sum / cnt) : 0;
    }
    function sampleBilinearGray(gray, w, h, x, y) {
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) {
        return gray[clamp(Math.round(y), 0, h - 1) * w + clamp(Math.round(x), 0, w - 1)];
      }
      const fx = x - x0;
      const fy = y - y0;
      const r0 = y0 * w + x0;
      const r1 = r0 + w;
      return gray[r0] * (1 - fx) * (1 - fy) + gray[r0 + 1] * fx * (1 - fy) + gray[r1] * (1 - fx) * fy + gray[r1 + 1] * fx * fy;
    }
    function registerFrameToRef(refGray, curGray, w, h, regBox, searchRad, initTx, initTy) {
      const rx = regBox.x;
      const ry = regBox.y;
      const rw = regBox.w;
      const rh = regBox.h;
      const rad = searchRad == null ? 14 : searchRad;
      const baseTx = Math.round(initTx || 0);
      const baseTy = Math.round(initTy || 0);
      let bestDx = baseTx;
      let bestDy = baseTy;
      let bestSad = Infinity;
      const coarseStride = rad > 6 ? 4 : 3;
      for (let dy = baseTy - rad; dy <= baseTy + rad; dy += 2) {
        if (ry + dy < 1 || ry + dy + rh >= h - 1) continue;
        for (let dx = baseTx - rad; dx <= baseTx + rad; dx += 2) {
          if (rx + dx < 1 || rx + dx + rw >= w - 1) continue;
          let sad = 0;
          for (let y = 0; y < rh; y += coarseStride) {
            const r0 = (ry + y) * w + rx;
            const r1 = (ry + y + dy) * w + rx + dx;
            for (let x = 0; x < rw; x += coarseStride) {
              const d = refGray[r0 + x] - curGray[r1 + x];
              sad += d < 0 ? -d : d;
            }
          }
          if (sad < bestSad) {
            bestSad = sad;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
      let bDx = bestDx;
      let bDy = bestDy;
      bestSad = Infinity;
      for (let dy = bDy - 2; dy <= bDy + 2; dy++) {
        if (ry + dy < 1 || ry + dy + rh >= h - 1) continue;
        for (let dx = bDx - 2; dx <= bDx + 2; dx++) {
          if (rx + dx < 1 || rx + dx + rw >= w - 1) continue;
          let sad = 0;
          for (let y = 0; y < rh; y += 2) {
            const r0 = (ry + y) * w + rx;
            const r1 = (ry + y + dy) * w + rx + dx;
            for (let x = 0; x < rw; x += 2) {
              const d = refGray[r0 + x] - curGray[r1 + x];
              sad += d < 0 ? -d : d;
            }
          }
          if (sad < bestSad) {
            bestSad = sad;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
      let tx = bestDx;
      let ty = bestDy;
      for (let it = 0; it < 6; it++) {
        let sumT = 0;
        let sumI = 0;
        let cnt = 0;
        for (let y = 2; y < rh - 2; y += 2) {
          const r0 = (ry + y) * w + rx;
          for (let x = 2; x < rw - 2; x += 2) {
            sumT += refGray[r0 + x];
            sumI += sampleBilinearGray(curGray, w, h, rx + x + tx, ry + y + ty);
            cnt++;
          }
        }
        const meanDiff = (sumI - sumT) / (cnt || 1);
        let h00 = 0, h01 = 0, h11 = 0, g0 = 0, g1 = 0;
        for (let y = 2; y < rh - 2; y += 2) {
          const r0 = (ry + y) * w + rx;
          for (let x = 2; x < rw - 2; x += 2) {
            const gx = (refGray[r0 + x + 1] - refGray[r0 + x - 1]) * 0.5;
            const gy = (refGray[r0 + x + w] - refGray[r0 + x - w]) * 0.5;
            const iv = sampleBilinearGray(curGray, w, h, rx + x + tx, ry + y + ty);
            const err = iv - meanDiff - refGray[r0 + x];
            h00 += gx * gx;
            h01 += gx * gy;
            h11 += gy * gy;
            g0 += gx * err;
            g1 += gy * err;
          }
        }
        const det = h00 * h11 - h01 * h01;
        if (Math.abs(det) < 1e-5) break;
        const dtx = -(h11 * g0 - h01 * g1) / det;
        const dty = -(h00 * g1 - h01 * g0) / det;
        if (!Number.isFinite(dtx) || !Number.isFinite(dty)) break;
        tx += clamp(dtx, -2, 2);
        ty += clamp(dty, -2, 2);
        if (Math.hypot(dtx, dty) < 8e-3) break;
      }
      let sT = 0, sI = 0, sTT = 0, sII = 0, sTI = 0, n = 0;
      for (let y = 2; y < rh - 2; y += 2) {
        const r0 = (ry + y) * w + rx;
        for (let x = 2; x < rw - 2; x += 2) {
          const tv = refGray[r0 + x];
          const iv = sampleBilinearGray(curGray, w, h, rx + x + tx, ry + y + ty);
          sT += tv;
          sI += iv;
          sTT += tv * tv;
          sII += iv * iv;
          sTI += tv * iv;
          n++;
        }
      }
      const mT = sT / (n || 1);
      const mI = sI / (n || 1);
      const vT = sTT / (n || 1) - mT * mT;
      const vI = sII / (n || 1) - mI * mI;
      const ncc = vT > 1e-4 && vI > 1e-4 ? (sTI / (n || 1) - mT * mI) / Math.sqrt(vT * vI) : 0;
      return { tx, ty, ncc };
    }
    function estimateBarTiltSlope(gray, w, h, barBox) {
      const bx = barBox.x;
      const by = barBox.y;
      const bw = barBox.w;
      const bh = barBox.h;
      const yStart = Math.round(bh * 0.15);
      const yEnd = Math.max(yStart, Math.round(bh * 0.85));
      const yMid = (yStart + yEnd) * 0.5;
      if (yEnd - yStart < 4 || bw < 40) return 0;
      let bestSlope = 0;
      let bestScore = -1;
      const prof = new Float32Array(bw);
      for (let si = -6; si <= 6; si++) {
        const slope = si * 0.02;
        for (let x = 0; x < bw; x++) {
          let acc = 0;
          let cnt = 0;
          for (let ry = yStart; ry <= yEnd; ry += 2) {
            const gy = by + ry;
            if (gy < 0 || gy >= h) continue;
            const fx = bx + x + (ry - yMid) * slope;
            const x0 = Math.floor(fx);
            if (x0 < 0 || x0 >= w - 1) continue;
            const t = fx - x0;
            const row = gy * w + x0;
            acc += gray[row] * (1 - t) + gray[row + 1] * t;
            cnt++;
          }
          prof[x] = cnt ? acc / cnt : 128;
        }
        let energy = 0;
        for (let x = 1; x < bw; x++) {
          const d = prof[x] - prof[x - 1];
          energy += d * d;
        }
        if (energy > bestScore) {
          bestScore = energy;
          bestSlope = slope;
        }
      }
      return bestSlope;
    }
    function buildSingleFrame1DRlProfile2(gray, w, h, barBox, scale) {
      const s = scale || 3;
      const bx = barBox.x;
      const by = barBox.y;
      const bw = barBox.w;
      const bh = barBox.h;
      const yStart = Math.round(bh * 0.15);
      const yEnd = Math.max(yStart, Math.round(bh * 0.85));
      const yMid = (yStart + yEnd) * 0.5;
      const slope = estimateBarTiltSlope(gray, w, h, barBox);
      const row1d = new Float32Array(bw);
      for (let x = 0; x < bw; x++) {
        let acc = 0;
        let cnt = 0;
        for (let ry = yStart; ry <= yEnd; ry++) {
          const gy = by + ry;
          if (gy < 0 || gy >= h) continue;
          const fx = bx + x + (ry - yMid) * slope;
          const x0 = Math.floor(fx);
          if (x0 < 0 || x0 >= w - 1) continue;
          const t = fx - x0;
          const row = gy * w + x0;
          acc += gray[row] * (1 - t) + gray[row + 1] * t;
          cnt++;
        }
        row1d[x] = cnt ? acc / cnt : 128;
      }
      const up = upsample1DLanczos(row1d, bw, s);
      const stretched = contrastStretchGray2(up, 0.02, 0.98).data;
      const deconv = deconv1DRL2(stretched, stretched.length, 1, 0.88 * s, 10);
      return contrastStretchGray2(deconv, 0.01, 0.99).data;
    }
    function fuse1DBarcodeIbp2(alignedFrames, w, h, barBox, scale) {
      const s = scale || 3;
      const bx = barBox.x;
      const by = barBox.y;
      const bw = barBox.w;
      const bh = barBox.h;
      const hw = bw * s;
      const acc = new Float32Array(hw);
      const wAcc = new Float32Array(hw);
      const yStart = Math.round(bh * 0.15);
      const yEnd = Math.max(yStart, Math.round(bh * 0.85));
      const yMid = (yStart + yEnd) * 0.5;
      const slope = estimateBarTiltSlope(alignedFrames[0].gray, w, h, barBox);
      const refGray = alignedFrames[0].gray;
      const refRow = new Float32Array(bw);
      for (let x = 0; x < bw; x++) {
        let ra = 0;
        let rc = 0;
        for (let ry = yStart; ry <= yEnd; ry++) {
          const gy = by + ry;
          if (gy < 0 || gy >= h) continue;
          const fx = bx + x + (ry - yMid) * slope;
          const x0 = Math.floor(fx);
          if (x0 < 0 || x0 >= w - 1) continue;
          const t = fx - x0;
          const row = gy * w + x0;
          ra += refGray[row] * (1 - t) + refGray[row + 1] * t;
          rc++;
        }
        refRow[x] = rc ? ra / rc : 128;
      }
      const refUp = upsample1DLanczos(refRow, bw, s);
      const rowCount = yEnd - yStart + 1;
      const maxObs = alignedFrames.length * rowCount * bw;
      const obsU = new Float32Array(maxObs);
      const obsV = new Float32Array(maxObs);
      const obsW = new Float32Array(maxObs);
      let obsN = 0;
      const splatSigma = 0.65;
      const splatRad = 2;
      const inv2s2 = 1 / (2 * splatSigma * splatSigma);
      for (let k = 0; k < alignedFrames.length; k++) {
        const f = alignedFrames[k];
        const gray = f.gray;
        const dx = f.tx;
        const dy = f.ty;
        const wt = f.weight || 1;
        for (let ry = yStart; ry <= yEnd; ry++) {
          const cy = Math.round(by + ry + dy);
          if (cy < 0 || cy >= h) continue;
          const shearX = (ry - yMid) * slope;
          const row = cy * w;
          for (let rx = 0; rx < bw; rx++) {
            const cxi = Math.round(bx + rx + dx + shearX);
            if (cxi < 0 || cxi >= w) continue;
            const u = (cxi - dx - shearX - bx + 0.5) * s - 0.5;
            if (u < 0 || u > hw - 1) continue;
            const val = gray[row + cxi];
            obsU[obsN] = u;
            obsV[obsN] = val;
            obsW[obsN] = wt;
            obsN++;
            const u0 = Math.max(0, Math.floor(u - splatRad));
            const u1 = Math.min(hw - 1, Math.ceil(u + splatRad));
            for (let uu = u0; uu <= u1; uu++) {
              const du = uu - u;
              const kk = Math.exp(-(du * du) * inv2s2) * wt;
              acc[uu] += val * kk;
              wAcc[uu] += kk;
            }
          }
        }
      }
      const prof = new Float32Array(hw);
      for (let x = 0; x < hw; x++) prof[x] = wAcc[x] > 1e-5 ? acc[x] / wAcc[x] : refUp[x];
      const { ker: kPsf, rad: rPsf } = makeGaussianKernel1D(0.8 * s);
      const { ker: kBp, rad: rBp } = makeGaussianKernel1D(0.55 * s);
      const blur = new Float32Array(hw);
      const eAcc = new Float32Array(hw);
      const eW = new Float32Array(hw);
      const delta = new Float32Array(hw);
      const bp = new Float32Array(hw);
      for (let it = 0; it < 8; it++) {
        convolve1DHorizontal(prof, hw, kPsf, rPsf, blur);
        eAcc.fill(0);
        eW.fill(0);
        for (let j = 0; j < obsN; j++) {
          const u = obsU[j];
          const u0 = u | 0;
          const fu = u - u0;
          const u1 = u0 + 1 < hw ? u0 + 1 : hw - 1;
          const sim = blur[u0] * (1 - fu) + blur[u1] * fu;
          const diff = clamp(obsV[j] - sim, -25, 25);
          const wt = obsW[j];
          eAcc[u0] += diff * (1 - fu) * wt;
          eW[u0] += (1 - fu) * wt;
          eAcc[u1] += diff * fu * wt;
          eW[u1] += fu * wt;
        }
        for (let x = 0; x < hw; x++) delta[x] = eW[x] > 1e-5 ? eAcc[x] / eW[x] : 0;
        convolve1DHorizontal(delta, hw, kBp, rBp, bp);
        for (let x = 0; x < hw; x++) prof[x] = clamp(prof[x] + 0.5 * bp[x], 0, 255);
      }
      const stretched = contrastStretchGray2(prof, 0.02, 0.98).data;
      const rl = deconv1DRL2(stretched, hw, 1, 0.88 * s, 10);
      return contrastStretchGray2(rl, 0.01, 0.99).data;
    }
    function gaussianBlur2D(src, w, h, sigma) {
      const { ker, rad } = makeGaussianKernel1D(sigma);
      const tmp = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          let s = 0;
          for (let i = -rad; i <= rad; i++) {
            let xx = x + i;
            if (xx < 0) xx = 0;
            else if (xx >= w) xx = w - 1;
            s += src[row + xx] * ker[i + rad];
          }
          tmp[row + x] = s;
        }
      }
      const out = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let s = 0;
          for (let i = -rad; i <= rad; i++) {
            let yy = y + i;
            if (yy < 0) yy = 0;
            else if (yy >= h) yy = h - 1;
            s += tmp[yy * w + x] * ker[i + rad];
          }
          out[y * w + x] = s;
        }
      }
      return out;
    }
    function blurRowsHorizontal(src, w, h, ker, rad, dst) {
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          let s = 0;
          for (let i = -rad; i <= rad; i++) {
            let xx = x + i;
            if (xx < 0) xx = 0;
            else if (xx >= w) xx = w - 1;
            s += src[row + xx] * ker[i + rad];
          }
          dst[row + x] = s;
        }
      }
    }
    function fuse2DBarcodeIbp2(alignedFrames, w, h, barBox, scale) {
      const s = scale || 2;
      const bx = barBox.x;
      const bw = barBox.w;
      const bh = Math.min(barBox.h, 28);
      const by = barBox.y + Math.floor((barBox.h - bh) * 0.5);
      const hw = bw * s;
      const hh = bh * s;
      const nHr = hw * hh;
      const acc = new Float32Array(nHr);
      const wAcc = new Float32Array(nHr);
      const refGray = alignedFrames[0].gray;
      const refUp = new Float32Array(nHr);
      for (let v = 0; v < hh; v++) {
        const sy = clamp(by + (v + 0.5) / s - 0.5, 0, h - 1);
        const hrow = v * hw;
        for (let u = 0; u < hw; u++) {
          const sx = clamp(bx + (u + 0.5) / s - 0.5, 0, w - 1);
          refUp[hrow + u] = sampleBilinearGray(refGray, w, h, sx, sy);
        }
      }
      const invRad = 1 / 1.45;
      for (let k = 0; k < alignedFrames.length; k++) {
        const f = alignedFrames[k];
        const gray = f.gray;
        const dx = f.tx;
        const dy = f.ty;
        const wt = f.weight || 1;
        const x0 = Math.max(0, Math.floor(bx + dx - 1));
        const x1 = Math.min(w - 1, Math.ceil(bx + bw + dx + 1));
        const y0 = Math.max(0, Math.floor(by + dy - 1));
        const y1 = Math.min(h - 1, Math.ceil(by + bh + dy + 1));
        for (let cy = y0; cy <= y1; cy++) {
          const v = (cy - dy - by + 0.5) * s - 0.5;
          if (v < -1.45 || v > hh - 1 + 1.45) continue;
          const v0 = Math.max(0, Math.floor(v - 1.45));
          const v1 = Math.min(hh - 1, Math.ceil(v + 1.45));
          const row = cy * w;
          for (let cx = x0; cx <= x1; cx++) {
            const u = (cx - dx - bx + 0.5) * s - 0.5;
            if (u < -1.45 || u > hw - 1 + 1.45) continue;
            const val = gray[row + cx];
            const u0 = Math.max(0, Math.floor(u - 1.45));
            const u1 = Math.min(hw - 1, Math.ceil(u + 1.45));
            for (let vv = v0; vv <= v1; vv++) {
              const wy = 1 - Math.abs(vv - v) * invRad;
              if (wy <= 0) continue;
              const wyW = wy * wt;
              const hrow = vv * hw;
              for (let uu = u0; uu <= u1; uu++) {
                const wx = 1 - Math.abs(uu - u) * invRad;
                if (wx <= 0) continue;
                const kk = wx * wyW;
                acc[hrow + uu] += val * kk;
                wAcc[hrow + uu] += kk;
              }
            }
          }
        }
      }
      const hr = new Float32Array(nHr);
      for (let i = 0; i < nHr; i++) hr[i] = wAcc[i] > 1e-5 ? acc[i] / wAcc[i] : refUp[i];
      const { ker: kPsf, rad: rPsf } = makeGaussianKernel1D(0.85 * s);
      const { ker: kBp, rad: rBp } = makeGaussianKernel1D(0.6 * s);
      const blurred = new Float32Array(nHr);
      const errAcc = new Float32Array(nHr);
      const errW = new Float32Array(nHr);
      const delta = new Float32Array(nHr);
      const bp = new Float32Array(nHr);
      for (let it = 0; it < 3; it++) {
        blurRowsHorizontal(hr, hw, hh, kPsf, rPsf, blurred);
        errAcc.fill(0);
        errW.fill(0);
        for (let k = 0; k < alignedFrames.length; k++) {
          const f = alignedFrames[k];
          const gray = f.gray;
          const dx = f.tx;
          const dy = f.ty;
          const wt = f.weight || 1;
          for (let ly = 0; ly < bh; ly++) {
            const cyi = Math.round(by + ly + dy);
            if (cyi < 0 || cyi >= h) continue;
            const v = (cyi - dy - by + 0.5) * s - 0.5;
            if (v < 0 || v > hh - 1) continue;
            const v0 = v | 0;
            const fv = v - v0;
            const v1 = v0 + 1 < hh ? v0 + 1 : hh - 1;
            const r0 = v0 * hw;
            const r1 = v1 * hw;
            const wy0 = (1 - fv) * wt;
            const wy1 = fv * wt;
            const row = cyi * w;
            for (let lx = 0; lx < bw; lx++) {
              const cxi = Math.round(bx + lx + dx);
              if (cxi < 0 || cxi >= w) continue;
              const u = (cxi - dx - bx + 0.5) * s - 0.5;
              if (u < 0 || u > hw - 1) continue;
              const u0 = u | 0;
              const fu = u - u0;
              const u1 = u0 + 1 < hw ? u0 + 1 : hw - 1;
              const sim = (blurred[r0 + u0] * (1 - fu) + blurred[r0 + u1] * fu) * (1 - fv) + (blurred[r1 + u0] * (1 - fu) + blurred[r1 + u1] * fu) * fv;
              const diff = clamp(gray[row + cxi] - sim, -25, 25);
              const w00 = (1 - fu) * wy0;
              const w10 = fu * wy0;
              const w01 = (1 - fu) * wy1;
              const w11 = fu * wy1;
              errAcc[r0 + u0] += diff * w00;
              errW[r0 + u0] += w00;
              errAcc[r0 + u1] += diff * w10;
              errW[r0 + u1] += w10;
              errAcc[r1 + u0] += diff * w01;
              errW[r1 + u0] += w01;
              errAcc[r1 + u1] += diff * w11;
              errW[r1 + u1] += w11;
            }
          }
        }
        for (let i = 0; i < nHr; i++) delta[i] = errW[i] > 1e-5 ? errAcc[i] / errW[i] : 0;
        blurRowsHorizontal(delta, hw, hh, kBp, rBp, bp);
        for (let i = 0; i < nHr; i++) hr[i] = clamp(hr[i] + 0.48 * bp[i], 0, 255);
      }
      const stretched = contrastStretchGray2(hr, 0.02, 0.98).data;
      const rl = deconv1DRL2(stretched, hw, hh, 0.88 * s, 10);
      return { data: contrastStretchGray2(rl, 0.01, 0.99).data, width: hw, height: hh };
    }
    function createRoiMfsrSession2(options) {
      const opts = options || {};
      const maxFrames = Math.max(4, Math.min(12, opts.maxFrames || 8));
      const minFrames = Math.max(3, Math.min(maxFrames, opts.minFrames || 4));
      const maxStepPx = opts.maxStepPx || 10;
      const minStepNcc = opts.minStepNcc || 0.72;
      const minBurstNcc = opts.minBurstNcc || 0.82;
      let ring = [];
      let roiSig = "";
      function reset() {
        ring = [];
        roiSig = "";
      }
      function pushFrame(entry) {
        const { gray, w, h, rx, ry, cand, cands } = entry;
        const candList = Array.isArray(cands) && cands.length ? cands.slice(0, 2) : cand ? [cand] : [];
        const primaryCand = cand || candList[0] || null;
        const sig = `${w}x${h}@${Math.round((rx || 0) / 4)},${Math.round((ry || 0) / 4)}`;
        if (roiSig && roiSig !== sig) {
          ring = [];
        }
        roiSig = sig;
        const sharp = primaryCand && primaryCand.barBox ? measurePatchSharpness(gray, w, h, primaryCand.barBox) : measurePatchSharpness(gray, w, h, { x: Math.round(w * 0.15), y: Math.round(h * 0.15), w: Math.round(w * 0.7), h: Math.round(h * 0.7) });
        let cumTx = 0;
        let cumTy = 0;
        if (ring.length > 0) {
          const prev = ring[ring.length - 1];
          const gateBox = primaryCand && primaryCand.regBox || prev.cand && prev.cand.regBox || {
            x: Math.round(w * 0.15),
            y: Math.round(h * 0.15),
            w: Math.min(360, Math.round(w * 0.7)),
            h: Math.min(160, Math.round(h * 0.7))
          };
          const step = registerFrameToRef(prev.gray, gray, w, h, gateBox, Math.min(14, Math.ceil(maxStepPx + 4)), 0, 0);
          const shiftMag = Math.hypot(step.tx, step.ty);
          if (shiftMag > maxStepPx || step.ncc < minStepNcc) {
            ring = [{ gray, w, h, rx, ry, cand: primaryCand, cands: candList, sharp, cumTx: 0, cumTy: 0 }];
            return { buffered: ring.length, resetReason: shiftMag > maxStepPx ? "motion" : "scene", shiftMag };
          }
          let sumSharp = 0;
          for (let i = 0; i < ring.length; i++) sumSharp += ring[i].sharp;
          const avgSharp = sumSharp / ring.length;
          if (avgSharp > 2 && sharp < avgSharp * 0.55) {
            return { buffered: ring.length, skippedBlur: true, shiftMag };
          }
          cumTx = prev.cumTx + step.tx;
          cumTy = prev.cumTy + step.ty;
        }
        ring.push({ gray, w, h, rx, ry, cand: primaryCand, cands: candList, sharp, cumTx, cumTy });
        if (ring.length > maxFrames) ring.shift();
        return { buffered: ring.length, skippedBlur: false };
      }
      function buildAlignedBurst(refCand, candIndex) {
        if (ring.length < minFrames) return null;
        const cIdx = candIndex || 0;
        let refIdx = ring.length - 1;
        let bestSharp = -1;
        for (let i = 0; i < ring.length; i++) {
          const c = ring[i].cands && ring[i].cands[cIdx] || (cIdx === 0 ? ring[i].cand || refCand : null);
          if (c && ring[i].sharp > bestSharp) {
            bestSharp = ring[i].sharp;
            refIdx = i;
          }
        }
        const ref = ring[refIdx];
        const cand = ref.cands && ref.cands[cIdx] || (cIdx === 0 ? ref.cand || refCand : null);
        if (!cand || !cand.barBox || !cand.regBox) return null;
        const aligned = [{ gray: ref.gray, tx: 0, ty: 0, ncc: 1, weight: 1 }];
        for (let i = 0; i < ring.length; i++) {
          if (i === refIdx) continue;
          const f = ring[i];
          const guessTx = f.cumTx - ref.cumTx;
          const guessTy = f.cumTy - ref.cumTy;
          const al = registerFrameToRef(ref.gray, f.gray, ref.w, ref.h, cand.regBox, 8, guessTx, guessTy);
          if (al.ncc >= minBurstNcc && Math.hypot(al.tx, al.ty) <= 28) {
            const sw = bestSharp > 0 ? clamp(f.sharp / bestSharp, 0.25, 1) : 1;
            aligned.push({ gray: f.gray, tx: al.tx, ty: al.ty, ncc: al.ncc, weight: sw * sw });
          }
        }
        if (aligned.length < minFrames) return null;
        return { ref, cand, aligned };
      }
      return {
        reset,
        pushFrame,
        buildAlignedBurst,
        size: () => ring.length,
        maxFrames,
        minFrames
      };
    }
    return {
      rgbaToGrayLuma: rgbaToGrayLuma2,
      contrastStretchGray: contrastStretchGray2,
      deconv1DRL: deconv1DRL2,
      upsample1DLanczos,
      upsample2DLanczos,
      toPaddedBarcodeImageData: toPaddedBarcodeImageData2,
      profile1DToImageData: profile1DToImageData2,
      locateBarcodePatchInRoi: locateBarcodePatchInRoi2,
      measurePatchSharpness,
      registerFrameToRef,
      buildSingleFrame1DRlProfile: buildSingleFrame1DRlProfile2,
      fuse1DBarcodeIbp: fuse1DBarcodeIbp2,
      fuse2DBarcodeIbp: fuse2DBarcodeIbp2,
      createRoiMfsrSession: createRoiMfsrSession2
    };
  }
  var defaultMfsr = createMfsrEngine();
  var rgbaToGrayLuma = defaultMfsr.rgbaToGrayLuma;
  var contrastStretchGray = defaultMfsr.contrastStretchGray;
  var deconv1DRL = defaultMfsr.deconv1DRL;
  var locateBarcodePatchInRoi = defaultMfsr.locateBarcodePatchInRoi;
  var createRoiMfsrSession = defaultMfsr.createRoiMfsrSession;
  var buildSingleFrame1DRlProfile = defaultMfsr.buildSingleFrame1DRlProfile;
  var fuse1DBarcodeIbp = defaultMfsr.fuse1DBarcodeIbp;
  var fuse2DBarcodeIbp = defaultMfsr.fuse2DBarcodeIbp;
  var profile1DToImageData = defaultMfsr.profile1DToImageData;
  var toPaddedBarcodeImageData = defaultMfsr.toPaddedBarcodeImageData;

  // src/scanner/multi-slab.js
  var MULTI_SLAB_ZX_OPTIONS = /* @__PURE__ */ Object.freeze({
    formats: ["Code128", "ITF", "Code39", "QRCode"],
    tryHarder: true,
    tryRotate: false,
    tryInvert: false,
    tryDownscale: false,
    maxNumberOfSymbols: 32
  });
  var LIVE_TARGET_ROI = /* @__PURE__ */ Object.freeze({
    x: 0.14,
    y: 0.32,
    w: 0.72,
    h: 0.36
  });
  function getLiveTargetRoi(width, height) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return LIVE_TARGET_ROI;
    }
    const aspect = width / height;
    const round4 = (n) => Math.round(n * 1e4) / 1e4;
    const isLandscape = aspect >= 1.2;
    const w = isLandscape ? 0.72 : 0.82;
    const h = isLandscape ? Math.max(0.24, Math.min(0.38, w * aspect / 3.2)) : Math.max(0.14, Math.min(0.34, w * aspect / 3.1));
    const wRound = round4(w);
    const hRound = round4(h);
    const y = isLandscape ? Math.max(0.12, Math.min(Math.max(0.12, 0.5 - hRound), 0.3 - hRound / 2)) : Math.max(0.12, Math.min(Math.max(0.12, 0.4 - hRound), 0.25 - hRound / 2));
    return {
      x: round4((1 - wRound) / 2),
      y: round4(y),
      w: wRound,
      h: hRound
    };
  }
  function defaultCertUrl(grader, cert) {
    const entry = SCANNER_GRADER_MAP[grader];
    return entry ? entry.certUrl(cert) : "#";
  }
  function createMultiSlabScannerRaw(env) {
    const {
      drawRegion,
      createKernels,
      createMfsr,
      parseBarcode: parseCode,
      certUrl,
      yieldDecode: yieldStep = () => Promise.resolve()
    } = env;
    const kernels = createKernels(drawRegion);
    const { grab: grab2, lanczosGray: lanczosGray2, redChannel: redChannel2, unsharp1D: unsharp1D2, invGamma: invGamma2 } = kernels;
    const mfsr = typeof createMfsr === "function" ? createMfsr() : null;
    const mfsrSession = mfsr ? mfsr.createRoiMfsrSession() : null;
    const DEFAULT_ALLOWED = {
      PSA: true,
      TAG: true,
      CGC: true,
      ACE: true,
      BGS: true,
      SGC: true
    };
    function resolveCertUrl(grader, cert) {
      if (typeof certUrl === "function") return certUrl(grader, cert);
      if (grader === "PSA") return `https://www.psacard.com/cert/${cert}/psa`;
      if (grader === "TAG") return `https://my.taggrading.com/card/${cert}`;
      if (grader === "CGC") return `https://www.cgccards.com/certlookup/${cert}/`;
      if (grader === "ACE") return `https://acegrading.com/cert/${cert}`;
      if (grader === "BGS") return `https://www.beckett.com/grading/card-lookup?item_id=${encodeURIComponent(cert)}&item_type=BGS`;
      if (grader === "SGC") return `https://gosgc.com/cert-code-lookup?cert=${encodeURIComponent(cert)}`;
      return "#";
    }
    function measureHorizSharpness2(imgData) {
      const { width: w, height: h, data: s } = imgData;
      const stepY = Math.max(4, Math.floor(h / 28));
      const stepX = Math.max(2, Math.floor(w / 270));
      const tileSum = new Float64Array(9);
      const tileCnt = new Int32Array(9);
      let totalSum = 0;
      let totalCnt = 0;
      for (let y = stepY; y < h - stepY; y += stepY) {
        const ty = Math.min(2, Math.floor(y * 3 / h));
        const row = y * w * 4;
        for (let x = 2; x < w - 2; x += stepX) {
          const p0 = row + (x - 1) * 4;
          const p1 = row + (x + 1) * 4;
          const g0 = s[p0] * 77 + s[p0 + 1] * 150 + s[p0 + 2] * 29 >> 8;
          const g1 = s[p1] * 77 + s[p1 + 1] * 150 + s[p1 + 2] * 29 >> 8;
          const d = g1 - g0;
          const e = d * d;
          totalSum += e;
          totalCnt++;
          const tx = Math.min(2, Math.floor(x * 3 / w));
          const ti = ty * 3 + tx;
          tileSum[ti] += e;
          tileCnt[ti]++;
        }
      }
      const tiles = new Float32Array(9);
      let maxTile = 0;
      for (let i = 0; i < 9; i++) {
        const v = tileCnt[i] ? tileSum[i] / tileCnt[i] : 0;
        tiles[i] = v;
        if (v > maxTile) maxTile = v;
      }
      return { global: totalCnt ? totalSum / totalCnt : 0, maxTile, tiles };
    }
    const GAMMA_LUTS = /* @__PURE__ */ new Map();
    function gammaContrast(imgData, gamma = 0.5) {
      let lut = GAMMA_LUTS.get(gamma);
      if (!lut) {
        lut = new Uint8Array(256);
        for (let i = 0; i < 256; i++) lut[i] = Math.round((i / 255) ** gamma * 255);
        GAMMA_LUTS.set(gamma, lut);
      }
      const { width: w, height: h, data: s } = imgData;
      let lo = 255;
      let hi = 0;
      for (let i = 0; i < s.length; i += 4) {
        const v = s[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const span = hi > lo + 16 ? 255 / (hi - lo) : 1;
      const base = hi > lo + 16 ? lo : 0;
      const out = new ImageData(w, h);
      const d = out.data;
      for (let i = 0; i < s.length; i += 4) {
        let idx = Math.round((s[i] - base) * span);
        if (idx < 0) idx = 0;
        else if (idx > 255) idx = 255;
        const v = lut[idx];
        d[i] = d[i + 1] = d[i + 2] = v;
        d[i + 3] = 255;
      }
      out._isGray = true;
      return out;
    }
    function padWhite(imgData, padX = 36, padY = 10) {
      const { width: sw, height: sh, data: s } = imgData;
      const dw = sw + padX * 2;
      const dh = sh + padY * 2;
      const out = new ImageData(dw, dh);
      out.data.fill(255);
      for (let y = 0; y < sh; y++) {
        const srcOff = y * sw * 4;
        const dstOff = ((y + padY) * dw + padX) * 4;
        out.data.set(s.subarray(srcOff, srcOff + sw * 4), dstOff);
      }
      if (imgData._isGray) out._isGray = true;
      return out;
    }
    function detectCandidateLabels(imgData, allowed = DEFAULT_ALLOWED) {
      const { width: W, height: H, data: d } = imgData;
      const step = Math.max(2, Math.round(Math.max(W, H) / 480));
      const sw = Math.floor(W / step);
      const sh = Math.floor(H / step);
      const n = sw * sh;
      if (n <= 0) return [];
      const wantBright = Boolean(allowed.CGC || allowed.SGC || allowed.BGS);
      const redMask = new Uint8Array(n);
      const brightMask = new Uint8Array(n);
      const lum = new Uint8Array(n);
      for (let y = 0; y < sh; y++) {
        const sy = y * step;
        for (let x = 0; x < sw; x++) {
          const i = (sy * W + x * step) * 4;
          const r = d[i];
          const g = d[i + 1];
          const b = d[i + 2];
          const l = r * 77 + g * 150 + b * 29 >> 8;
          const idx = y * sw + x;
          lum[idx] = l;
          if (allowed.PSA && r > 110 && r - g > 40 && r - b > 35) redMask[idx] = 1;
          if (wantBright) {
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            if (l > 115 && (sat < 50 || r > b && r - g < 50 && g - b < 95)) brightMask[idx] = 1;
          }
        }
      }
      const labels = [];
      const vis = new Uint8Array(n);
      const qx = new Int32Array(n);
      const qy = new Int32Array(n);
      if (allowed.PSA) {
        const dil = new Uint8Array(n);
        const rad = 2;
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            if (!redMask[y * sw + x]) continue;
            const y0 = Math.max(0, y - rad);
            const y1 = Math.min(sh - 1, y + rad);
            const x0 = Math.max(0, x - rad);
            const x1 = Math.min(sw - 1, x + rad);
            for (let yy = y0; yy <= y1; yy++) {
              const row = yy * sw;
              for (let xx = x0; xx <= x1; xx++) dil[row + xx] = 1;
            }
          }
        }
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            const idx = y * sw + x;
            if (!dil[idx] || vis[idx]) continue;
            let head = 0;
            let tail = 0;
            qx[tail] = x;
            qy[tail] = y;
            tail++;
            vis[idx] = 1;
            let x0 = x;
            let x1 = x;
            let y0 = y;
            let y1 = y;
            let redCnt = 0;
            while (head < tail) {
              const cx = qx[head];
              const cy = qy[head];
              head++;
              if (redMask[cy * sw + cx]) redCnt++;
              if (cx < x0) x0 = cx;
              if (cx > x1) x1 = cx;
              if (cy < y0) y0 = cy;
              if (cy > y1) y1 = cy;
              if (cx > 0 && dil[cy * sw + cx - 1] && !vis[cy * sw + cx - 1]) {
                vis[cy * sw + cx - 1] = 1;
                qx[tail] = cx - 1;
                qy[tail] = cy;
                tail++;
              }
              if (cx + 1 < sw && dil[cy * sw + cx + 1] && !vis[cy * sw + cx + 1]) {
                vis[cy * sw + cx + 1] = 1;
                qx[tail] = cx + 1;
                qy[tail] = cy;
                tail++;
              }
              if (cy > 0 && dil[(cy - 1) * sw + cx] && !vis[(cy - 1) * sw + cx]) {
                vis[(cy - 1) * sw + cx] = 1;
                qx[tail] = cx;
                qy[tail] = cy - 1;
                tail++;
              }
              if (cy + 1 < sh && dil[(cy + 1) * sw + cx] && !vis[(cy + 1) * sw + cx]) {
                vis[(cy + 1) * sw + cx] = 1;
                qx[tail] = cx;
                qy[tail] = cy + 1;
                tail++;
              }
            }
            const bw = (x1 - x0 + 1) * step;
            const bh = (y1 - y0 + 1) * step;
            const aspect = bw / (bh || 1);
            if (bw >= 110 && bh >= 32 && bh <= H * 0.34 && aspect >= 1.5 && redCnt >= 20) {
              const splits = aspect > 4.6 ? Math.round(aspect / 3) : 1;
              const subW = bw / splits;
              for (let k = 0; k < splits; k++) {
                const sx0 = Math.floor(x0 + k * (x1 - x0 + 1) / splits);
                const sx1 = Math.min(sw - 1, Math.floor(x0 + (k + 1) * (x1 - x0 + 1) / splits));
                const ix0 = Math.min(sx1, sx0 + Math.max(2, Math.round((sx1 - sx0) * 0.16)));
                const ix1 = Math.max(ix0, sx1 - Math.max(2, Math.round((sx1 - sx0) * 0.16)));
                const iy0 = Math.min(y1, y0 + Math.max(2, Math.round((y1 - y0) * 0.22)));
                const iy1 = Math.max(iy0, y1 - Math.max(2, Math.round((y1 - y0) * 0.22)));
                let lightNeutral = 0;
                let redInterior = 0;
                let intCnt = 0;
                for (let yy = iy0; yy <= iy1; yy++) {
                  for (let xx = ix0; xx <= ix1; xx++) {
                    const ci = yy * sw + xx;
                    intCnt++;
                    if (redMask[ci]) {
                      redInterior++;
                      continue;
                    }
                    const pi = (yy * step * W + xx * step) * 4;
                    const sat = Math.max(d[pi], d[pi + 1], d[pi + 2]) - Math.min(d[pi], d[pi + 1], d[pi + 2]);
                    if (lum[ci] > 115 && sat < 65) lightNeutral++;
                  }
                }
                if (intCnt < 6 || lightNeutral / intCnt < 0.38 || redInterior / intCnt > 0.35) continue;
                const lx = Math.max(0, Math.floor(x0 * step + k * subW));
                const ly = Math.max(0, Math.floor(y0 * step));
                const lw = Math.min(W - lx, Math.ceil(subW));
                const lh = Math.min(H - ly, Math.ceil(bh));
                if (lw >= 90 && lh >= 28) labels.push({ x: lx, y: ly, w: lw, h: lh, grader: "PSA" });
              }
            }
          }
        }
      }
      if (wantBright) {
        vis.fill(0);
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            const idx = y * sw + x;
            if (!brightMask[idx] || vis[idx]) continue;
            let head = 0;
            let tail = 0;
            qx[tail] = x;
            qy[tail] = y;
            tail++;
            vis[idx] = 1;
            let x0 = x;
            let x1 = x;
            let y0 = y;
            let y1 = y;
            let cnt = 0;
            while (head < tail) {
              const cx = qx[head];
              const cy = qy[head];
              head++;
              cnt++;
              if (cx < x0) x0 = cx;
              if (cx > x1) x1 = cx;
              if (cy < y0) y0 = cy;
              if (cy > y1) y1 = cy;
              if (cx > 0 && brightMask[cy * sw + cx - 1] && !vis[cy * sw + cx - 1]) {
                vis[cy * sw + cx - 1] = 1;
                qx[tail] = cx - 1;
                qy[tail] = cy;
                tail++;
              }
              if (cx + 1 < sw && brightMask[cy * sw + cx + 1] && !vis[cy * sw + cx + 1]) {
                vis[cy * sw + cx + 1] = 1;
                qx[tail] = cx + 1;
                qy[tail] = cy;
                tail++;
              }
              if (cy > 0 && brightMask[(cy - 1) * sw + cx] && !vis[(cy - 1) * sw + cx]) {
                vis[(cy - 1) * sw + cx] = 1;
                qx[tail] = cx;
                qy[tail] = cy - 1;
                tail++;
              }
              if (cy + 1 < sh && brightMask[(cy + 1) * sw + cx] && !vis[(cy + 1) * sw + cx]) {
                vis[(cy + 1) * sw + cx] = 1;
                qx[tail] = cx;
                qy[tail] = cy + 1;
                tail++;
              }
            }
            const bw = (x1 - x0 + 1) * step;
            const bh = (y1 - y0 + 1) * step;
            const fill = cnt / ((x1 - x0 + 1) * (y1 - y0 + 1));
            const aspect = bw / (bh || 1);
            if (bw >= 135 && bw <= W * 0.85 && bh >= 42 && bh <= H * 0.3 && aspect >= 1.5 && aspect <= 5.5 && fill > 0.45) {
              let darkAbove = 0;
              let checkN = 0;
              const ay = Math.max(0, y0 - 4);
              for (let xx = x0; xx <= x1; xx += 2) {
                checkN++;
                if (lum[ay * sw + xx] < 115) darkAbove++;
              }
              const darkAboveRatio = checkN > 0 ? darkAbove / checkN : 0;
              let darkSides = 0;
              let sideN = 0;
              const lxCheck = Math.max(0, x0 - 4);
              const rxCheck = Math.min(sw - 1, x1 + 4);
              for (let yy = y0; yy <= y1; yy += 2) {
                sideN += 2;
                if (lum[yy * sw + lxCheck] < 90) darkSides++;
                if (lum[yy * sw + rxCheck] < 90) darkSides++;
              }
              const darkSidesRatio = sideN > 0 ? darkSides / sideN : 0;
              if (darkAboveRatio >= 0.4) {
                const rx = x0 * step;
                const ry = y0 * step;
                const overlapsPsa = labels.some((l) => l.grader === "PSA" && rx < l.x + l.w && rx + bw > l.x && ry < l.y + l.h && ry + bh > l.y);
                if (!overlapsPsa) {
                  let grader = null;
                  if (allowed.SGC && darkSidesRatio >= 0.65 && (!allowed.CGC || darkAboveRatio >= 0.65)) {
                    grader = "SGC";
                  } else if (allowed.CGC) {
                    grader = "CGC";
                  } else if (allowed.SGC) {
                    grader = "SGC";
                  } else if (allowed.BGS) {
                    grader = "BGS";
                  }
                  if (grader) {
                    labels.push({ x: rx, y: ry, w: bw, h: bh, grader });
                  }
                }
              }
            }
          }
        }
      }
      return labels;
    }
    function estimateSlabBox(grader, barcodeBox, labelBox, W, H) {
      let x;
      let y;
      let w;
      let h;
      if (labelBox && labelBox.w > 40) {
        w = labelBox.w * 1.14;
        h = w * 1.66;
        x = labelBox.x - w * 0.07;
        y = labelBox.y - h * (grader === "CGC" ? 0.08 : 0.05);
      } else {
        const bw = Math.max(20, barcodeBox.w);
        const bh = Math.max(12, barcodeBox.h);
        const isQr = Math.abs(bw - bh) < Math.max(bw, bh) * 0.35;
        if (isQr) {
          w = bw / 0.17;
          h = w * 1.66;
          x = grader === "TAG" ? barcodeBox.x - w * 0.72 : barcodeBox.x - w * 0.42;
          y = barcodeBox.y - h * 0.07;
        } else {
          w = bw / 0.36;
          h = w * 1.66;
          x = barcodeBox.x - w * (grader === "CGC" ? 0.12 : 0.11);
          y = barcodeBox.y - h * (grader === "CGC" ? 0.16 : 0.13);
        }
      }
      const cx = Math.max(0, Math.min(W - 1, Math.round(x)));
      const cy = Math.max(0, Math.min(H - 1, Math.round(y)));
      const cw = Math.max(10, Math.min(W - cx, Math.round(w - (cx - x))));
      const ch = Math.max(10, Math.min(H - cy, Math.round(h - (cy - y))));
      return { x: cx, y: cy, w: cw, h: ch };
    }
    async function scanMultiSlabCanvas(dec, src, opts = {}) {
      const allowed = opts.allowed || DEFAULT_ALLOWED;
      const thorough = opts.thorough !== false;
      const scanLabels = opts.scanLabels !== false;
      const isRegionAlreadyScanned = opts.isRegionAlreadyScanned || null;
      const isCancelled = opts.isCancelled || (() => false);
      const targetRoi = opts.targetRoi && typeof opts.targetRoi === "object" && Number.isFinite(opts.targetRoi.x) && Number.isFinite(opts.targetRoi.y) && Number.isFinite(opts.targetRoi.w) && Number.isFinite(opts.targetRoi.h) && opts.targetRoi.w > 0 && opts.targetRoi.h > 0 ? opts.targetRoi : null;
      const seenSet = Array.isArray(opts.seenKeys) && opts.seenKeys.length ? new Set(opts.seenKeys) : null;
      const W = src.naturalWidth || src.width;
      const H = src.naturalHeight || src.height;
      const formats = [];
      if (allowed.PSA || allowed.CGC || allowed.BGS || allowed.SGC) formats.push("Code128");
      if (allowed.PSA || allowed.BGS) formats.push("ITF");
      if (allowed.ACE || allowed.SGC) formats.push("Code39");
      if (allowed.PSA || allowed.CGC || allowed.TAG || allowed.ACE || allowed.BGS || allowed.SGC) formats.push("QRCode");
      const uniqueFormats = [...new Set(formats)];
      if (!uniqueFormats.length) return { detections: [], candidateLabels: [], roiHit: false };
      let candidateLabels = [];
      const hitsByKey = /* @__PURE__ */ new Map();
      const hasNewHit = () => {
        for (const key of hitsByKey.keys()) {
          if (!seenSet || !seenSet.has(key)) return true;
        }
        return false;
      };
      const recordHit = (parsed, format, pos, offX, offY, scaleX, scaleY, matchedLabel = null) => {
        if (!parsed || !pos || !pos.topLeft) return;
        const pts = [pos.topLeft, pos.topRight, pos.bottomRight, pos.bottomLeft].filter(Boolean).map((p) => ({ x: p.x / scaleX + offX, y: p.y / scaleY + offY }));
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        const bx = Math.min(...xs);
        const by = Math.min(...ys);
        const barcodeBox = {
          x: bx,
          y: by,
          w: Math.max(4, Math.max(...xs) - bx),
          h: Math.max(4, Math.max(...ys) - by),
          quad: pts
        };
        const cx = bx + barcodeBox.w * 0.5;
        const cy = by + barcodeBox.h * 0.5;
        const lbl = matchedLabel || candidateLabels.find((l) => cx >= l.x - 16 && cx <= l.x + l.w + 16 && cy >= l.y - 16 && cy <= l.y + l.h + 16) || null;
        const slabBox = estimateSlabBox(parsed.grader, barcodeBox, lbl, W, H);
        const key = `${parsed.grader}:${parsed.cert}`;
        const existing = hitsByKey.get(key);
        if (!existing || !existing.labelBox && lbl) {
          hitsByKey.set(key, {
            grader: parsed.grader,
            cert: parsed.cert,
            certUrl: resolveCertUrl(parsed.grader, parsed.cert),
            format: format || "Barcode",
            source: "barcode",
            barcodeBox,
            slabBox,
            labelBox: lbl
          });
        }
      };
      if (targetRoi && !isCancelled()) {
        const rx = Math.max(0, Math.min(W - 1, Math.floor(W * targetRoi.x)));
        const ry = Math.max(0, Math.min(H - 1, Math.floor(H * targetRoi.y)));
        const rw = Math.max(16, Math.min(W - rx, Math.ceil(W * targetRoi.w)));
        const rh = Math.max(16, Math.min(H - ry, Math.ceil(H * targetRoi.h)));
        const roiImg = grab2(src, { x: rx, y: ry, w: rw, h: rh }, 1, false);
        const rScaleX = roiImg.width / rw;
        const rScaleY = roiImg.height / rh;
        const roiBaseOpts = {
          formats: uniqueFormats,
          tryHarder: true,
          tryRotate: false,
          tryInvert: false,
          tryDownscale: true,
          maxNumberOfSymbols: 12
        };
        const deepRoiPass = opts.runFullFrame !== false;
        const roiNativeRes = await dec.readDetailed(roiImg, roiBaseOpts);
        for (const r of roiNativeRes) {
          const parsed = parseCode(r.text, r.format, allowed);
          if (parsed) recordHit(parsed, r.format, r.position, rx, ry, rScaleX, rScaleY);
        }
        if (hasNewHit()) {
          if (mfsrSession) mfsrSession.reset();
          return { detections: [...hitsByKey.values()], candidateLabels: [], roiHit: true };
        }
        let roiRed = null;
        if (deepRoiPass && allowed.PSA && !isCancelled()) {
          roiRed = redChannel2(roiImg);
          const roiRedRes = await dec.readDetailed(roiRed, roiBaseOpts);
          for (const r of roiRedRes) {
            const parsed = parseCode(r.text, r.format, allowed);
            if (parsed) recordHit(parsed, r.format, r.position, rx, ry, rScaleX, rScaleY);
          }
          if (hasNewHit()) {
            if (mfsrSession) mfsrSession.reset();
            return { detections: [...hitsByKey.values()], candidateLabels: [], roiHit: true };
          }
        }
        if (deepRoiPass && !isCancelled()) {
          const roiPadX = 24;
          const roiPadY = 8;
          const roiChan = allowed.PSA ? roiRed || redChannel2(roiImg) : roiImg;
          const roiEnhanced = gammaContrast(unsharp1D2(padWhite(roiChan, roiPadX, roiPadY), 2, false, 1), 0.5);
          const offX = rx - roiPadX / rScaleX;
          const offY = ry - roiPadY / rScaleY;
          for (const bin of ["LocalAverage", "FixedThreshold"]) {
            const enhRes = await dec.readDetailed(roiEnhanced, {
              ...roiBaseOpts,
              tryDownscale: false,
              minLineCount: 2,
              binarizer: bin
            });
            for (const r of enhRes) {
              const parsed = parseCode(r.text, r.format, allowed);
              if (parsed) recordHit(parsed, r.format, r.position, offX, offY, rScaleX, rScaleY);
            }
            if (hasNewHit()) {
              if (mfsrSession) mfsrSession.reset();
              return { detections: [...hitsByKey.values()], candidateLabels: [], roiHit: true };
            }
          }
        }
        if (deepRoiPass && !isCancelled()) {
          const roiRawLabels = detectCandidateLabels(roiImg, allowed);
          const roiLabels = roiRawLabels.map((l) => ({
            x: Math.round(rx + l.x / rScaleX),
            y: Math.round(ry + l.y / rScaleY),
            w: Math.round(l.w / rScaleX),
            h: Math.round(l.h / rScaleY),
            grader: l.grader
          }));
          if (roiLabels.length) {
            candidateLabels = roiLabels;
            const roiLabelOpts = {
              formats: uniqueFormats,
              tryHarder: true,
              tryRotate: false,
              tryInvert: false,
              tryDownscale: false,
              minLineCount: 2,
              maxNumberOfSymbols: 6
            };
            for (const lbl of roiLabels) {
              if (isCancelled()) break;
              const isPsa = lbl.grader === "PSA";
              const isCgc = lbl.grader === "CGC";
              const cropRect = isCgc ? {
                x: Math.min(W - 1, lbl.x + 6),
                y: Math.max(0, Math.floor(lbl.y + lbl.h * 0.42)),
                w: Math.max(16, lbl.w - 12),
                h: Math.max(16, Math.ceil(lbl.h * 0.6))
              } : {
                x: Math.max(0, lbl.x - 4),
                y: Math.max(0, Math.floor(lbl.y + lbl.h * 0.26)),
                w: Math.min(W - Math.max(0, lbl.x - 4), lbl.w + 8),
                h: Math.min(H - Math.max(0, Math.floor(lbl.y + lbl.h * 0.26)), Math.ceil(lbl.h * 0.76))
              };
              const scale = 2;
              const padX = 36;
              const padY = 10;
              const rawCrop = grab2(src, cropRect, 1, false);
              const chanCrop = isPsa ? redChannel2(rawCrop) : rawCrop;
              const padded = padWhite(chanCrop, padX, padY);
              const up = lanczosGray2(padded, Math.round(padded.width * scale), Math.round(padded.height * scale));
              const sharpUp = gammaContrast(unsharp1D2(up, 2, false, 1), 0.5);
              for (const bin of ["LocalAverage", "FixedThreshold"]) {
                const res = await dec.readDetailed(sharpUp, { ...roiLabelOpts, binarizer: bin });
                for (const r of res) {
                  const parsed = parseCode(r.text, r.format, allowed);
                  if (parsed) recordHit(parsed, r.format, r.position, cropRect.x - padX, cropRect.y - padY, scale, scale, lbl);
                }
                if (hasNewHit()) {
                  if (mfsrSession) mfsrSession.reset();
                  return { detections: [...hitsByKey.values()], candidateLabels: roiLabels, roiHit: true };
                }
              }
            }
          }
        }
        const oneDFormats = uniqueFormats.filter((f) => f !== "QRCode");
        if (mfsr && oneDFormats.length && !isCancelled() && roiImg.width >= 64 && roiImg.height >= 20) {
          const roiGray = mfsr.rgbaToGrayLuma(roiImg, false);
          const locatedCands = mfsr.locateBarcodePatchInRoi(roiGray, roiImg.width, roiImg.height, 3);
          const rlDecodeOpts = {
            formats: oneDFormats,
            tryHarder: true,
            tryRotate: false,
            tryInvert: false,
            tryDownscale: false,
            minLineCount: 2,
            maxNumberOfSymbols: 6
          };
          for (const cand of locatedCands) {
            if (isCancelled()) break;
            const bb = cand.barBox;
            const s1d = bb.w < 240 ? 3 : 2;
            const prof = mfsr.buildSingleFrame1DRlProfile(roiGray, roiImg.width, roiImg.height, bb, s1d);
            const padX = Math.max(24, Math.round(prof.length * 0.08));
            const padY = 8;
            const offX = rx + (bb.x - padX / s1d) / rScaleX;
            const offY = ry + bb.y / rScaleY;
            for (const th of [null, 124, 140]) {
              const stripImg = mfsr.profile1DToImageData(prof, 40, padX, padY, th);
              const res = await dec.readDetailed(stripImg, {
                ...rlDecodeOpts,
                binarizer: th == null ? "LocalAverage" : "FixedThreshold"
              });
              for (const r of res) {
                const parsed = parseCode(r.text, r.format, allowed);
                if (parsed) recordHit(parsed, r.format, r.position, offX, offY, s1d * rScaleX, rScaleY);
              }
              if (hasNewHit()) {
                if (mfsrSession) mfsrSession.reset();
                return { detections: [...hitsByKey.values()], candidateLabels, roiHit: true, rlHit: true };
              }
            }
          }
          if (mfsrSession && opts.enableMfsr !== false && !isCancelled()) {
            mfsrSession.pushFrame({
              gray: roiGray,
              w: roiImg.width,
              h: roiImg.height,
              rx,
              ry,
              cand: locatedCands[0] || null,
              cands: locatedCands
            });
            if (mfsrSession.size() >= mfsrSession.minFrames) {
              for (let cIdx = 0; cIdx < 2 && !isCancelled(); cIdx++) {
                const burst = mfsrSession.buildAlignedBurst(cIdx === 0 ? locatedCands[0] || null : null, cIdx);
                if (!burst) continue;
                const bb = burst.cand.barBox;
                const refW = burst.ref.w;
                const refH = burst.ref.h;
                if (bb.w <= 320 && bb.h <= 64) {
                  const fused2d = mfsr.fuse2DBarcodeIbp(burst.aligned, refW, refH, bb, 2);
                  const padX2d = Math.max(24, Math.round(fused2d.width * 0.08));
                  const padY2d = 10;
                  const offX2d = rx + (bb.x - padX2d / 2) / rScaleX;
                  const offY2d = ry + (bb.y - padY2d / 2) / rScaleY;
                  for (const th of [null, 116, 132]) {
                    const img2d = mfsr.toPaddedBarcodeImageData(fused2d.data, fused2d.width, fused2d.height, padX2d, padY2d, th);
                    const res = await dec.readDetailed(img2d, {
                      ...rlDecodeOpts,
                      binarizer: th == null ? "LocalAverage" : "FixedThreshold"
                    });
                    for (const r of res) {
                      const parsed = parseCode(r.text, r.format, allowed);
                      if (parsed) recordHit(parsed, r.format, r.position, offX2d, offY2d, 2 * rScaleX, 2 * rScaleY);
                    }
                    if (hasNewHit()) {
                      mfsrSession.reset();
                      return { detections: [...hitsByKey.values()], candidateLabels, roiHit: true, mfsrHit: true };
                    }
                  }
                }
                if (!isCancelled() && cIdx === 0) {
                  const s1d = bb.w < 260 ? 3 : 2;
                  const profMfsr = mfsr.fuse1DBarcodeIbp(burst.aligned, refW, refH, bb, s1d);
                  const padX1d = Math.max(24, Math.round(profMfsr.length * 0.08));
                  const padY1d = 8;
                  const offX1d = rx + (bb.x - padX1d / s1d) / rScaleX;
                  const offY1d = ry + bb.y / rScaleY;
                  for (const th of [null, 124, 140]) {
                    const stripImg = mfsr.profile1DToImageData(profMfsr, 44, padX1d, padY1d, th);
                    const res = await dec.readDetailed(stripImg, {
                      ...rlDecodeOpts,
                      binarizer: th == null ? "LocalAverage" : "FixedThreshold"
                    });
                    for (const r of res) {
                      const parsed = parseCode(r.text, r.format, allowed);
                      if (parsed) recordHit(parsed, r.format, r.position, offX1d, offY1d, s1d * rScaleX, rScaleY);
                    }
                    if (hasNewHit()) {
                      mfsrSession.reset();
                      return { detections: [...hitsByKey.values()], candidateLabels, roiHit: true, mfsrHit: true };
                    }
                  }
                }
              }
            }
          }
        }
        if (deepRoiPass && allowed.TAG && !isCancelled()) {
          const tagScale = rw < 900 ? 2 : 1;
          const tagUp = tagScale > 1 ? grab2(src, { x: rx, y: ry, w: rw, h: rh }, tagScale, true) : roiImg;
          const tScaleX = tagUp.width / rw;
          const tScaleY = tagUp.height / rh;
          const tagOpts = {
            formats: ["QRCode"],
            tryHarder: true,
            tryRotate: true,
            tryInvert: false,
            tryDownscale: true,
            maxNumberOfSymbols: 8,
            binarizer: "LocalAverage"
          };
          for (const exp of [2.4, 3.6]) {
            const res = await dec.readDetailed(invGamma2(tagUp, exp), tagOpts);
            for (const r of res) {
              const parsed = parseCode(r.text, r.format, { TAG: true });
              if (parsed) recordHit(parsed, r.format, r.position, rx, ry, tScaleX, tScaleY);
            }
            if (hasNewHit()) {
              if (mfsrSession) mfsrSession.reset();
              return { detections: [...hitsByKey.values()], candidateLabels, roiHit: true };
            }
          }
        }
        if (opts.runFullFrame === false) {
          return {
            detections: [...hitsByKey.values()],
            candidateLabels,
            roiHit: false,
            mfsrFrames: mfsrSession ? mfsrSession.size() : 0
          };
        }
        await yieldStep();
      }
      const fullImg = grab2(src, { x: 0, y: 0, w: W, h: H }, 1, false);
      const fw = fullImg.width;
      const fh = fullImg.height;
      const fScaleX = fw / W;
      const fScaleY = fh / H;
      const rawLabels = scanLabels || opts.detectLabels ? detectCandidateLabels(fullImg, allowed) : [];
      const measureLabelSharp = (l) => {
        const x0 = Math.max(1, Math.floor(l.x));
        const y0 = Math.max(0, Math.floor(l.y + l.h * 0.25));
        const x1 = Math.min(fw - 2, Math.ceil(l.x + l.w));
        const y1 = Math.min(fh - 1, Math.ceil(l.y + l.h * 0.95));
        const d = fullImg.data;
        let sum = 0;
        let cnt = 0;
        for (let y = y0; y < y1; y += 2) {
          const row = y * fw * 4;
          for (let x = x0; x < x1; x += 2) {
            const p0 = row + (x - 1) * 4;
            const p1 = row + (x + 1) * 4;
            const diff = d[p1] - d[p0];
            sum += diff * diff;
            cnt++;
          }
        }
        return cnt ? sum / cnt : 0;
      };
      candidateLabels = rawLabels.map((l) => {
        const localSharp = measureLabelSharp(l);
        return fw === W && fh === H ? { ...l, localSharp } : {
          x: Math.round(l.x / fScaleX),
          y: Math.round(l.y / fScaleY),
          w: Math.round(l.w / fScaleX),
          h: Math.round(l.h / fScaleY),
          grader: l.grader,
          localSharp
        };
      });
      const baseOpts = {
        formats: uniqueFormats,
        tryHarder: true,
        tryRotate: thorough,
        tryInvert: false,
        tryDownscale: true,
        maxNumberOfSymbols: 32
      };
      const bandH = Math.min(fh, Math.max(480, Math.round(fh * 0.44)));
      const stepY = Math.max(200, Math.round(bandH * 0.68));
      for (let top = 0; top < fh; top += stepY) {
        if (isCancelled()) break;
        const h = Math.min(bandH, fh - top);
        const slice = fullImg.data.subarray(top * fw * 4, (top + h) * fw * 4);
        const band = new ImageData(slice, fw, h);
        const res = await dec.readDetailed(band, baseOpts);
        for (const r of res) {
          const parsed = parseCode(r.text, r.format, allowed);
          if (parsed) recordHit(parsed, r.format, r.position, 0, top / fScaleY, fScaleX, fScaleY);
        }
        if (allowed.PSA) {
          const redRes = await dec.readDetailed(redChannel2(band), { ...baseOpts, tryRotate: false });
          for (const r of redRes) {
            const parsed = parseCode(r.text, r.format, allowed);
            if (parsed) recordHit(parsed, r.format, r.position, 0, top / fScaleY, fScaleX, fScaleY);
          }
        }
        if (top + h >= fh) break;
        await yieldStep();
      }
      if (scanLabels && candidateLabels.length) {
        const labelOpts = {
          formats: uniqueFormats,
          tryHarder: true,
          tryRotate: false,
          tryInvert: false,
          tryDownscale: false,
          minLineCount: 2,
          maxNumberOfSymbols: 6
        };
        for (const lbl of candidateLabels) {
          if (isCancelled()) break;
          const alreadyHit = [...hitsByKey.values()].some((h) => {
            const cx = h.barcodeBox.x + h.barcodeBox.w * 0.5;
            const cy = h.barcodeBox.y + h.barcodeBox.h * 0.5;
            return cx >= lbl.x - 10 && cx <= lbl.x + lbl.w + 10 && cy >= lbl.y - 10 && cy <= lbl.y + lbl.h + 10;
          });
          if (alreadyHit) continue;
          if (isRegionAlreadyScanned && isRegionAlreadyScanned(lbl)) continue;
          const isPsa = lbl.grader === "PSA";
          const isCgc = lbl.grader === "CGC";
          const cropRect = isCgc ? {
            x: Math.min(W - 1, lbl.x + 6),
            y: Math.max(0, Math.floor(lbl.y + lbl.h * 0.42)),
            w: Math.max(16, lbl.w - 12),
            h: Math.max(16, Math.ceil(lbl.h * 0.6))
          } : {
            x: Math.max(0, lbl.x - 4),
            y: Math.max(0, Math.floor(lbl.y + lbl.h * 0.26)),
            w: Math.min(W - Math.max(0, lbl.x - 4), lbl.w + 8),
            h: Math.min(H - Math.max(0, Math.floor(lbl.y + lbl.h * 0.26)), Math.ceil(lbl.h * 0.76))
          };
          const scale = lbl.w < 420 ? 3 : 2;
          const padX = 36;
          const padY = 10;
          const rawCrop = grab2(src, cropRect, 1, false);
          const chanCrop = isPsa ? redChannel2(rawCrop) : rawCrop;
          const padded = padWhite(chanCrop, padX, padY);
          const up = lanczosGray2(padded, Math.round(padded.width * scale), Math.round(padded.height * scale));
          const sharp1 = unsharp1D2(up, 2, false, 1);
          const gamma1 = gammaContrast(sharp1, 0.5);
          const rowAvgUp = gammaContrast(unsharp1D2(up, 3.8, false, Math.round(scale * 1.5)), 0.5);
          let foundInLabel = false;
          const cands = thorough ? [gamma1, rowAvgUp, sharp1, up] : [gamma1, rowAvgUp, sharp1];
          for (const cand of cands) {
            for (const bin of ["LocalAverage", "FixedThreshold"]) {
              const res = await dec.readDetailed(cand, { ...labelOpts, binarizer: bin });
              for (const r of res) {
                const parsed = parseCode(r.text, r.format, allowed);
                if (!parsed) continue;
                recordHit(parsed, r.format, r.position, cropRect.x - padX, cropRect.y - padY, scale, scale, lbl);
                foundInLabel = true;
              }
              if (foundInLabel) break;
            }
            if (foundInLabel) break;
          }
          await yieldStep();
        }
      }
      if (thorough && allowed.TAG) {
        const tagOpts = {
          formats: ["QRCode"],
          tryHarder: true,
          tryRotate: true,
          tryInvert: false,
          tryDownscale: true,
          maxNumberOfSymbols: 16
        };
        const scale = W < 1600 ? 2 : 1;
        const qrBandH = Math.min(H, Math.round(H * 0.55));
        for (let top = 0; top < H; top += Math.max(200, Math.round(qrBandH * 0.75))) {
          if (isCancelled()) break;
          const h = Math.min(qrBandH, H - top);
          const up = grab2(src, { x: 0, y: top, w: W, h }, scale, scale > 1);
          for (const exp of [2.4, 3.6]) {
            const res = await dec.readDetailed(invGamma2(up, exp), { ...tagOpts, binarizer: "LocalAverage" });
            for (const r of res) {
              const parsed = parseCode(r.text, r.format, { TAG: true });
              if (parsed) recordHit(parsed, r.format, r.position, 0, top, scale, scale);
            }
          }
          if (top + h >= H) break;
          await yieldStep();
        }
      }
      return { detections: [...hitsByKey.values()], candidateLabels, roiHit: false };
    }
    return {
      grab: grab2,
      lanczosGray: lanczosGray2,
      redChannel: redChannel2,
      unsharp1D: unsharp1D2,
      invGamma: invGamma2,
      measureHorizSharpness: measureHorizSharpness2,
      gammaContrast,
      padWhite,
      detectCandidateLabels,
      estimateSlabBox,
      scanMultiSlabCanvas,
      resetMfsr: () => {
        if (mfsrSession) mfsrSession.reset();
      },
      getMfsrBufferSize: () => mfsrSession ? mfsrSession.size() : 0
    };
  }
  function createMultiSlabScanner(env = {}) {
    return createMultiSlabScannerRaw({
      createKernels: createImageKernels,
      createMfsr: createMfsrEngine,
      parseBarcode: parseScannerBarcode,
      certUrl: defaultCertUrl,
      yieldDecode: () => Promise.resolve(),
      ...env
    });
  }
  var pureScannerInstance = null;
  function getPureScanner() {
    if (!pureScannerInstance) {
      pureScannerInstance = createMultiSlabScanner({
        drawRegion: () => {
          throw new Error("drawRegion is required for grab/scanMultiSlabCanvas");
        }
      });
    }
    return pureScannerInstance;
  }
  function measureHorizSharpness(imgData) {
    return getPureScanner().measureHorizSharpness(imgData);
  }
  function buildMultiSlabWorkerScript(zxingJsCode) {
    const workerMain = (createScannerFn, createKernelsFn, createMfsrFn, parseCodeFn) => {
      let owork = null;
      let owctx = null;
      let hasOffscreen2d = false;
      try {
        if (typeof OffscreenCanvas === "function") {
          owork = new OffscreenCanvas(1, 1);
          owctx = owork.getContext("2d", { willReadFrequently: true });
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
          owctx.imageSmoothingQuality = "high";
        }
        owctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
        return owctx.getImageData(0, 0, dw, dh);
      }
      const scanner = createScannerFn({
        drawRegion: drawRegionWorker,
        createKernels: createKernelsFn,
        createMfsr: createMfsrFn,
        parseBarcode: parseCodeFn,
        yieldDecode: () => Promise.resolve()
      });
      let dec = null;
      let jobChain = Promise.resolve();
      self.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg) return;
        if (msg.type === "init") {
          (async () => {
            const zx = typeof ZXingWASM !== "undefined" && ZXingWASM || self.ZXingWASM;
            if (!zx || typeof zx.prepareZXingModule !== "function") {
              throw new Error("ZXingWASM unavailable in multi-slab worker");
            }
            const baseOpts = msg.zxOptions || {};
            await zx.prepareZXingModule({ overrides: { wasmBinary: msg.wasmBinary }, fireImmediately: true });
            dec = {
              readDetailed: async (imageData, extra) => {
                const res = await zx.readBarcodes(imageData, { ...baseOpts, ...extra });
                return res.map((r) => ({
                  text: r.text,
                  format: r.format || "",
                  lineCount: r.lineCount || 0,
                  position: r.position || null
                }));
              }
            };
            self.postMessage({ type: "ready", offscreen2d: hasOffscreen2d });
          })().catch((err) => {
            self.postMessage({ type: "initError", message: err && err.message || String(err) });
          });
          return;
        }
        if (msg.type === "resetMfsr") {
          jobChain = jobChain.then(() => {
            if (scanner && typeof scanner.resetMfsr === "function") scanner.resetMfsr();
          });
          return;
        }
        if (msg.type === "scan") {
          jobChain = jobChain.then(async () => {
            try {
              if (!dec) throw new Error("multi-slab worker decoder not initialized");
              const src = msg.bmp || { _rgba: true, width: msg.w, height: msg.h, data: new Uint8ClampedArray(msg.rgba) };
              const res = await scanner.scanMultiSlabCanvas(dec, src, msg.opts || {});
              self.postMessage({
                type: "result",
                id: msg.id,
                detections: res.detections,
                candidateLabels: res.candidateLabels,
                roiHit: Boolean(res.roiHit),
                mfsrHit: Boolean(res.mfsrHit),
                rlHit: Boolean(res.rlHit),
                mfsrFrames: typeof res.mfsrFrames === "number" ? res.mfsrFrames : 0
              });
            } catch (err) {
              self.postMessage({ type: "error", id: msg.id, message: err && err.message || String(err) });
            } finally {
              if (msg.bmp && typeof msg.bmp.close === "function") {
                try {
                  msg.bmp.close();
                } catch {
                }
              }
              if (owork) {
                owork.width = 0;
                owork.height = 0;
              }
            }
          });
        }
      };
    };
    const preamble = [
      `const PSA_CERT_URL_RE = new RegExp(${JSON.stringify(PSA_CERT_URL_RE.source)}, 'i');`,
      `const TAG_CERT_URL_RE = new RegExp(${JSON.stringify(TAG_CERT_URL_RE.source)}, 'i');`,
      `const CGC_CERT_URL_RE = new RegExp(${JSON.stringify(CGC_CERT_URL_RE.source)}, 'i');`,
      `const ACE_CERT_URL_RE = new RegExp(${JSON.stringify(ACE_CERT_URL_RE.source)}, 'i');`,
      `const BGS_CERT_URL_RE = new RegExp(${JSON.stringify(BGS_CERT_URL_RE.source)}, 'i');`,
      `const SGC_CERT_URL_RE = new RegExp(${JSON.stringify(SGC_CERT_URL_RE.source)}, 'i');`,
      `const parseBarcode = (${parseBarcode.toString()});`,
      `const __parseScannerBarcode = (${parseScannerBarcode.toString()});`,
      `const __createImageKernels = (${createImageKernels.toString()});`,
      `const __createMfsrEngine = (${createMfsrEngine.toString()});`,
      `const __createMultiSlabScanner = (${createMultiSlabScannerRaw.toString()});`
    ].join("\n");
    return `${zxingJsCode}
;(() => {
${preamble}
;(${workerMain.toString()})(__createMultiSlabScanner, __createImageKernels, __createMfsrEngine, __parseScannerBarcode);
})();
`;
  }
  function extractRgbaBuffer(src) {
    if (src && src.data instanceof Uint8ClampedArray) {
      const copy = new Uint8ClampedArray(src.data);
      return { buf: copy.buffer, w: src.width, h: src.height };
    }
    const w = src.naturalWidth || src.width;
    const h = src.naturalHeight || src.height;
    const imgData = drawRegionMainThread(src, 0, 0, w, h, w, h, false);
    releaseWorkCanvas();
    return { buf: imgData.data.buffer, w, h };
  }
  function createMultiSlabWorkerBridge(options = {}) {
    const loadJs = options.loadZxingJs || loadZxingJs;
    const loadBin = options.loadWasm || loadWasm;
    const getMainDecoder = options.getDecoder || getDecoder;
    const initTimeoutMs = options.initTimeoutMs || WORKER_INIT_TIMEOUT_MS;
    const jobTimeoutMs = options.jobTimeoutMs || WORKER_JOB_TIMEOUT_MS;
    let workerPromise2 = null;
    let workerDisabled2 = false;
    let activeWorker2 = null;
    let nextId = 1;
    const pending = /* @__PURE__ */ new Map();
    const mainScanner = createMultiSlabScanner({
      drawRegion: (src, sx, sy, sw, sh, dw, dh, smooth) => {
        if (src && src.data instanceof Uint8ClampedArray) {
          if (sx === 0 && sy === 0 && sw === src.width && sh === src.height && dw === src.width && dh === src.height) {
            return new ImageData(new Uint8ClampedArray(src.data), dw, dh);
          }
          const out = new ImageData(dw, dh);
          const sxScale = sw / dw;
          const syScale = sh / dh;
          for (let y = 0; y < dh; y++) {
            const y0 = Math.max(0, Math.min(src.height - 1, Math.floor(sy + y * syScale)));
            for (let x = 0; x < dw; x++) {
              const x0 = Math.max(0, Math.min(src.width - 1, Math.floor(sx + x * sxScale)));
              const si = (y0 * src.width + x0) * 4;
              const di = (y * dw + x) * 4;
              out.data[di] = src.data[si];
              out.data[di + 1] = src.data[si + 1];
              out.data[di + 2] = src.data[si + 2];
              out.data[di + 3] = 255;
            }
          }
          return out;
        }
        return drawRegionMainThread(src, sx, sy, sw, sh, dw, dh, smooth);
      },
      yieldDecode
    });
    function terminate(reason) {
      if (activeWorker2) {
        try {
          activeWorker2.terminate();
        } catch {
        }
        activeWorker2 = null;
      }
      mainScanner.resetMfsr();
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        const err = new Error(reason || "multi-slab worker terminated");
        err._workerFatal = true;
        entry.reject(err);
      }
      pending.clear();
      if (reason) log("multi-slab worker disabled, using main-thread fallback:", reason);
    }
    function resetMfsr() {
      mainScanner.resetMfsr();
      if (activeWorker2 && !workerDisabled2) {
        try {
          activeWorker2.postMessage({ type: "resetMfsr" });
        } catch {
        }
      }
    }
    function ensureWorker() {
      if (workerDisabled2) return Promise.resolve(null);
      if (workerPromise2) return workerPromise2;
      if (typeof Worker !== "function" || typeof Blob !== "function" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        workerDisabled2 = true;
        return Promise.resolve(null);
      }
      workerPromise2 = (async () => {
        let worker = null;
        let blobUrl = null;
        try {
          const [zxingJsCode, wasmBinary] = await Promise.all([loadJs(), loadBin()]);
          const script = buildMultiSlabWorkerScript(zxingJsCode);
          blobUrl = URL.createObjectURL(new Blob([script], { type: "application/javascript" }));
          worker = new Worker(blobUrl);
          URL.revokeObjectURL(blobUrl);
          blobUrl = null;
          const caps = await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("multi-slab worker init timed out")), initTimeoutMs);
            const onMsg = (ev) => {
              const d = ev.data;
              if (!d) return;
              if (d.type === "ready") {
                clearTimeout(timer);
                worker.removeEventListener("message", onMsg);
                worker.removeEventListener("error", onErr);
                resolve({ offscreen2d: !!d.offscreen2d });
              } else if (d.type === "initError") {
                clearTimeout(timer);
                worker.removeEventListener("message", onMsg);
                worker.removeEventListener("error", onErr);
                reject(new Error(d.message || "multi-slab worker init error"));
              }
            };
            const onErr = (ev) => {
              clearTimeout(timer);
              worker.removeEventListener("message", onMsg);
              worker.removeEventListener("error", onErr);
              reject(new Error(ev && ev.message || "multi-slab worker error during init"));
            };
            worker.addEventListener("message", onMsg);
            worker.addEventListener("error", onErr);
            const wasmCopy = wasmBinary.slice(0);
            worker.postMessage({ type: "init", wasmBinary: wasmCopy, zxOptions: MULTI_SLAB_ZX_OPTIONS }, [wasmCopy]);
          });
          activeWorker2 = worker;
          const failAll = (msg) => {
            workerDisabled2 = true;
            workerPromise2 = Promise.resolve(null);
            terminate(msg);
          };
          worker.addEventListener("message", (ev) => {
            const d = ev.data;
            if (!d || d.id == null) return;
            const entry = pending.get(d.id);
            if (!entry) return;
            pending.delete(d.id);
            clearTimeout(entry.timer);
            if (d.type === "result") {
              entry.resolve({
                detections: d.detections || [],
                candidateLabels: d.candidateLabels || [],
                roiHit: Boolean(d.roiHit),
                mfsrHit: Boolean(d.mfsrHit),
                rlHit: Boolean(d.rlHit),
                mfsrFrames: typeof d.mfsrFrames === "number" ? d.mfsrFrames : 0,
                backend: "worker"
              });
            } else {
              entry.reject(new Error(d.message || "multi-slab worker scan error"));
            }
          });
          worker.addEventListener("error", (ev) => failAll(ev && ev.message || "multi-slab worker crashed"));
          worker.addEventListener("messageerror", () => failAll("multi-slab worker messageerror"));
          return { worker, caps };
        } catch (e) {
          if (blobUrl) URL.revokeObjectURL(blobUrl);
          if (worker) {
            try {
              worker.terminate();
            } catch {
            }
          }
          workerDisabled2 = true;
          workerPromise2 = Promise.resolve(null);
          log("multi-slab worker unavailable, falling back to main thread", e);
          return null;
        }
      })();
      return workerPromise2;
    }
    async function scanOnMainThread(src, scanOpts) {
      const dec = await getMainDecoder();
      try {
        const res = await mainScanner.scanMultiSlabCanvas(dec, src, {
          allowed: ALL_SCANNER_GRADERS,
          ...scanOpts
        });
        return { ...res, backend: "main" };
      } finally {
        releaseWorkCanvas();
      }
    }
    async function scan(src, scanOpts = {}) {
      const opts = {
        allowed: scanOpts.allowed || ALL_SCANNER_GRADERS,
        thorough: scanOpts.thorough !== false,
        scanLabels: scanOpts.scanLabels !== false,
        detectLabels: Boolean(scanOpts.detectLabels),
        targetRoi: scanOpts.targetRoi || null,
        seenKeys: Array.isArray(scanOpts.seenKeys) ? scanOpts.seenKeys : null,
        runFullFrame: scanOpts.runFullFrame !== false,
        enableMfsr: scanOpts.enableMfsr !== false
      };
      const wc = await ensureWorker().catch(() => null);
      if (wc && activeWorker2 && !workerDisabled2) {
        const id = nextId++;
        const isBitmap = typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap;
        try {
          return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              workerDisabled2 = true;
              workerPromise2 = Promise.resolve(null);
              terminate("multi-slab worker scan timed out");
            }, jobTimeoutMs);
            pending.set(id, { resolve, reject, timer });
            try {
              if (wc.caps.offscreen2d && isBitmap) {
                activeWorker2.postMessage({ type: "scan", id, bmp: src, w: src.width, h: src.height, opts }, [src]);
              } else {
                const { buf, w, h } = extractRgbaBuffer(src);
                activeWorker2.postMessage({ type: "scan", id, rgba: buf, w, h, opts }, [buf]);
              }
            } catch (e) {
              pending.delete(id);
              clearTimeout(timer);
              const err = new Error(e && e.message || "multi-slab worker postMessage failed");
              err._workerFatal = true;
              reject(err);
            }
          });
        } catch (e) {
          if (!e || !e._workerFatal) throw e;
          warn("multi-slab worker failed, falling back to main thread", e);
          if (isBitmap) throw e;
        }
      }
      return scanOnMainThread(src, opts);
    }
    return {
      warm: () => ensureWorker().then((wc) => wc ? "worker" : getMainDecoder().then(() => "main")),
      scan,
      resetMfsr,
      terminate: () => {
        workerDisabled2 = true;
        workerPromise2 = Promise.resolve(null);
        terminate();
      },
      isWorkerActive: () => Boolean(activeWorker2 && !workerDisabled2)
    };
  }

  // src/scanner/overlay-styles.js
  var SCANNER_WORKSPACE_CSS = `
:host {
  all: initial;
  display: block;
  width: 100%;
  min-width: 0;
  flex: 1 0 100%;
  box-sizing: border-box;
  font-family: Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
  color: var(--ws-fg, #ffffff);
  background: var(--ws-bg, #09090b);
  -webkit-font-smoothing: antialiased;
  --ws-bg: #09090b;
  --ws-fg: #ffffff;
  --ws-muted: #9e9ea5;
  --ws-card: #1c1c20;
  --ws-surface: rgba(255, 255, 255, 0.04);
  --ws-surface-hover: rgba(54, 54, 64, 0.7);
  --ws-highlight: rgba(54, 54, 64, 0.4);
  --ws-border: rgba(54, 54, 64, 0.45);
  --ws-active: rgba(54, 54, 64, 0.6);
  --ws-input-bg: #09090b;
  --ws-input-border: #363640;
  --ws-accent: #34be8b;
  --ws-accent-hover: #3fd09a;
  --ws-accent-fg: #062117;
  --ws-warn-bg: rgba(245, 158, 11, 0.15);
  --ws-warn-border: rgba(245, 158, 11, 0.4);
  --ws-warn-fg: #fbbf24;
  --ws-err-bg: rgba(239, 68, 68, 0.15);
  --ws-err-border: rgba(239, 68, 68, 0.42);
  --ws-err-fg: #f87171;
}
:host([data-theme="light"]) {
  --ws-bg: #ffffff;
  --ws-fg: #09090b;
  --ws-muted: #64748b;
  --ws-card: #ffffff;
  --ws-surface: #f4f5f7;
  --ws-surface-hover: #e7e7ea;
  --ws-highlight: rgba(9, 9, 11, 0.05);
  --ws-border: #e7e7ea;
  --ws-active: #e5fdf4;
  --ws-input-bg: #ffffff;
  --ws-input-border: #c2c2c7;
  --ws-warn-bg: rgba(245, 158, 11, 0.12);
  --ws-warn-border: rgba(217, 119, 6, 0.35);
  --ws-warn-fg: #b45309;
  --ws-err-bg: rgba(239, 68, 68, 0.1);
  --ws-err-border: rgba(220, 38, 38, 0.35);
  --ws-err-fg: #b91c1c;
}
*, *::before, *::after {
  box-sizing: border-box;
}
[hidden] {
  display: none !important;
}
.ws-root {
  width: 100%;
  min-width: 0;
  max-width: 1080px;
  margin: 0 auto;
  padding: 28px 24px 48px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  color: var(--ws-fg);
  box-sizing: border-box;
}
.ws-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ws-title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.ws-title-wrap svg {
  width: 22px;
  height: 22px;
  color: var(--ws-accent);
  flex-shrink: 0;
}
.ws-title {
  margin: 0;
  font-size: 24px;
  font-weight: 800;
  letter-spacing: -0.01em;
  line-height: 1.2;
}
.ws-status-pill {
  font-size: 11.5px;
  font-weight: 700;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--ws-active);
  color: var(--ws-accent);
  border: 1px solid rgba(52, 190, 139, 0.35);
  white-space: nowrap;
}
.ws-status-pill[data-state="paused"] {
  background: var(--ws-surface);
  color: var(--ws-muted);
  border-color: var(--ws-border);
}
.ws-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ws-scanner-card {
  width: 100%;
  min-width: 0;
  max-width: 760px;
  margin: 0 auto;
  background: #07090e;
  border: 1px solid var(--ws-border);
  border-radius: 14px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  align-items: center;
  flex-shrink: 0;
  box-sizing: border-box;
}
.ws-scanner-card[hidden] {
  display: none;
}
.ws-stage {
  position: relative;
  width: 100%;
  min-width: 0;
  max-width: 520px;
  flex-shrink: 0;
  aspect-ratio: var(--ws-aspect, 4 / 3);
  min-height: 200px;
  background: #07090e;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: pan-y;
}
.ws-stage[data-orientation="portrait"] {
  max-width: 420px;
}
.ws-stage[data-fallback="1"] {
  max-width: 100%;
}
.ws-video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
  z-index: 0;
}
.ws-video[hidden] {
  display: none;
}
.ws-stage::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 3;
  border-radius: inherit;
  box-shadow: inset 0 0 0 3px #2ecc71, inset 0 0 28px rgba(46, 204, 113, 0.38);
  opacity: 0;
  transition: opacity 450ms ease-out;
}
.ws-stage.ws-hit::after,
.ws-stage[data-hit="1"]::after {
  opacity: 1;
  transition: opacity 100ms ease-out;
}
.ws-reticle-layer {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  overflow: hidden;
}
.ws-reticle-layer[hidden] {
  display: none;
}
.ws-reticle-box {
  position: absolute;
  border: 1.5px solid rgba(255, 255, 255, 0.38);
  border-radius: 10px;
  box-shadow: 0 0 0 9999px rgba(5, 7, 10, 0.32);
  transition: border-color 450ms ease-out, box-shadow 450ms ease-out;
}
.ws-stage.ws-hit .ws-reticle-box,
.ws-stage[data-hit="1"] .ws-reticle-box,
.ws-reticle-box[data-hit="1"] {
  border-color: #2ecc71;
  box-shadow: 0 0 0 9999px rgba(5, 7, 10, 0.32), inset 0 0 0 2px rgba(46, 204, 113, 0.45), 0 0 18px rgba(46, 204, 113, 0.45);
  transition: border-color 100ms ease-out, box-shadow 100ms ease-out;
}
.ws-reticle-corner {
  position: absolute;
  width: 18px;
  height: 18px;
  border-color: rgba(255, 255, 255, 0.9);
  border-style: solid;
  border-width: 0;
  transition: border-color 450ms ease-out;
}
.ws-stage.ws-hit .ws-reticle-corner,
.ws-stage[data-hit="1"] .ws-reticle-corner,
.ws-reticle-box[data-hit="1"] .ws-reticle-corner {
  border-color: #2ecc71;
  transition: border-color 100ms ease-out;
}
.ws-reticle-corner[data-pos="tl"] { top: -2px; left: -2px; border-top-width: 3px; border-left-width: 3px; border-top-left-radius: 10px; }
.ws-reticle-corner[data-pos="tr"] { top: -2px; right: -2px; border-top-width: 3px; border-right-width: 3px; border-top-right-radius: 10px; }
.ws-reticle-corner[data-pos="bl"] { bottom: -2px; left: -2px; border-bottom-width: 3px; border-left-width: 3px; border-bottom-left-radius: 10px; }
.ws-reticle-corner[data-pos="br"] { bottom: -2px; right: -2px; border-bottom-width: 3px; border-right-width: 3px; border-bottom-right-radius: 10px; }
.ws-reticle-label {
  position: absolute;
  left: 50%;
  bottom: -24px;
  transform: translateX(-50%);
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(11, 14, 20, 0.72);
  color: rgba(240, 246, 252, 0.9);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.ws-hint {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2;
  max-width: calc(100% - 28px);
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(11, 14, 20, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.18);
  color: #e6edf3;
  font-size: 12px;
  font-weight: 600;
  text-align: center;
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  pointer-events: none;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-hint[data-tone="warn"] {
  border-color: rgba(245, 158, 11, 0.6);
  color: #fcd34d;
}
.ws-hint[data-tone="ok"] {
  border-color: rgba(52, 190, 139, 0.65);
  color: #6ee7b7;
}
.ws-zoom-pill {
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 4;
  padding: 5px 11px;
  border-radius: 999px;
  background: rgba(11, 14, 20, 0.82);
  border: 1px solid rgba(255, 255, 255, 0.22);
  color: #f0f6fc;
  font: 700 12px/1.2 inherit;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, transform 0.12s ease;
}
.ws-zoom-pill:hover {
  background: rgba(20, 25, 34, 0.92);
  border-color: rgba(255, 255, 255, 0.38);
}
.ws-zoom-pill[data-pinching="1"] {
  border-color: var(--ws-accent);
  color: var(--ws-accent);
  transform: scale(1.06);
}
.ws-fallback {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  text-align: center;
  color: #9da7b3;
  max-width: 360px;
}
.ws-fallback[hidden] {
  display: none;
}
.ws-fallback svg {
  width: 36px;
  height: 36px;
  color: #6e7681;
}
.ws-fallback-title {
  font-size: 14px;
  font-weight: 700;
  color: #e6edf3;
}
.ws-fallback-sub {
  font-size: 12.5px;
  line-height: 1.45;
}
.ws-notice {
  padding: 9px 14px;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  background: var(--ws-warn-bg);
  border: 1px solid var(--ws-warn-border);
  color: var(--ws-warn-fg);
}
.ws-notice[data-tone="error"] {
  background: var(--ws-err-bg);
  border-color: var(--ws-err-border);
  color: var(--ws-err-fg);
}
.ws-notice[data-tone="ok"] {
  background: var(--ws-active);
  border-color: rgba(52, 190, 139, 0.45);
  color: var(--ws-accent);
}
.ws-notice[hidden] {
  display: none;
}
.ws-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 8px 13px;
  border-radius: 9px;
  border: 1px solid var(--ws-border);
  background: var(--ws-surface);
  color: var(--ws-fg);
  font: 600 13px/1.2 inherit;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease;
  white-space: nowrap;
}
.ws-btn:hover:not(:disabled) {
  background: var(--ws-surface-hover);
}
.ws-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
.ws-btn svg {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
}
.ws-btn-primary {
  background: var(--ws-accent);
  border-color: var(--ws-accent);
  color: var(--ws-accent-fg);
  font-weight: 700;
}
.ws-btn-primary:hover:not(:disabled) {
  background: var(--ws-accent-hover);
  border-color: var(--ws-accent-hover);
}
.ws-btn-stop {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.4);
  color: var(--ws-err-fg);
}
.ws-btn-stop:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.24);
}
.ws-btn-ghost {
  background: transparent;
  border-color: transparent;
  color: var(--ws-muted);
  padding: 8px 10px;
}
.ws-btn-ghost:hover:not(:disabled) {
  color: var(--ws-fg);
  background: var(--ws-surface);
}
.ws-btn-clear {
  background: #dc2626;
  border-color: #ef4444;
  color: #ffffff;
  font-weight: 700;
}
.ws-btn-clear:hover:not(:disabled),
.ws-btn-clear:active:not(:disabled) {
  background: #b91c1c;
  border-color: #dc2626;
}
.ws-btn-torch[data-active="1"] {
  background: rgba(245, 158, 11, 0.18);
  border-color: rgba(245, 158, 11, 0.55);
  color: var(--ws-warn-fg);
}
.ws-btn-torch[data-active="1"]:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.28);
}
.ws-btn-settings {
  padding: 8px 10px;
}
.ws-btn-settings[data-active="true"] {
  background: var(--ws-active);
  border-color: var(--ws-accent);
  color: var(--ws-accent);
}
.ws-settings-panel {
  background: var(--ws-card);
  border: 1px solid var(--ws-border);
  border-radius: 12px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ws-settings-panel[hidden] {
  display: none;
}
.ws-settings-title {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ws-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.ws-settings-grades {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ws-settings-grade-btn {
  --grade-color: var(--ws-fg);
  appearance: none;
  min-width: 34px;
  padding: 5px 9px;
  border-radius: 7px;
  border: 1px solid var(--ws-input-border);
  background: var(--ws-surface);
  color: var(--ws-muted);
  font: 700 12.5px/1.2 inherit;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}
.ws-settings-grade-btn[data-grade-tier="10"] { --grade-color: #9B59B6; }
.ws-settings-grade-btn[data-grade-tier="9"] { --grade-color: #3398DB; }
.ws-settings-grade-btn[data-grade-tier="8"] { --grade-color: #33D5DB; }
.ws-settings-grade-btn[data-grade-tier="7"] { --grade-color: #34BE8B; }
.ws-settings-grade-btn[data-grade-tier="6"] { --grade-color: #6CCB73; }
.ws-settings-grade-btn[data-grade-tier="5"] { --grade-color: #89BE34; }
.ws-settings-grade-btn[data-grade-tier="4"] { --grade-color: #E8BB24; }
.ws-settings-grade-btn[data-grade-tier="3"] { --grade-color: #FF9957; }
.ws-settings-grade-btn[data-grade-tier="2"] { --grade-color: #EB4A4A; }
.ws-settings-grade-btn[data-grade-tier="1"] { --grade-color: #B24F4F; }
.ws-settings-grade-btn[data-active="true"] {
  border-color: var(--grade-color);
  background: var(--ws-active);
  color: var(--grade-color);
}
.ws-settings-grade-btn:hover {
  border-color: var(--grade-color);
  color: var(--ws-fg);
}
.ws-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--ws-border);
}
.ws-settings-row-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ws-settings-row-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--ws-fg);
}
.ws-settings-row-hint {
  font-size: 11.5px;
  color: var(--ws-muted);
}
.ws-settings-switch {
  appearance: none;
  position: relative;
  flex-shrink: 0;
  width: 40px;
  height: 22px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--ws-input-border);
  background: var(--ws-surface);
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.ws-settings-switch::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--ws-muted);
  transition: transform 0.16s ease, background 0.16s ease;
}
.ws-settings-switch[data-active="true"] {
  background: var(--ws-accent);
  border-color: var(--ws-accent);
}
.ws-settings-switch[data-active="true"]::after {
  transform: translateX(18px);
  background: #ffffff;
}
.ws-summary-card {
  background: var(--ws-card);
  border: 1px solid var(--ws-border);
  border-radius: 14px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.ws-summary-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ws-metrics {
  display: flex;
  align-items: baseline;
  gap: 14px;
  flex-wrap: wrap;
}
.ws-count {
  font-size: 14px;
  font-weight: 700;
  color: var(--ws-fg);
}
.ws-total {
  font-size: 14px;
  font-weight: 700;
  color: var(--ws-accent);
  font-variant-numeric: tabular-nums;
}
.ws-skipped {
  font-size: 12px;
  font-weight: 600;
  color: var(--ws-warn-fg);
}
.ws-skipped[hidden] {
  display: none;
}
.ws-action-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  max-width: 100%;
}
.ws-defaults {
  display: grid;
  grid-template-columns: minmax(110px, 150px) minmax(0, 1fr);
  gap: 8px;
  align-items: center;
}
.ws-input {
  width: 100%;
  min-width: 0;
  padding: 8px 11px;
  border-radius: 8px;
  border: 1px solid var(--ws-input-border);
  background: var(--ws-input-bg);
  color: var(--ws-fg);
  font: 500 13px/1.2 inherit;
}
.ws-input::placeholder {
  color: var(--ws-muted);
}
.ws-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--ws-border);
  border-bottom: 1px solid var(--ws-border);
}
.ws-list:has(.ws-empty) {
  border-top: 0;
  border-bottom: 0;
}
.ws-empty {
  padding: 36px 20px;
  border-radius: 12px;
  border: 1px dashed var(--ws-border);
  text-align: center;
  color: var(--ws-muted);
  font-size: 13.5px;
  line-height: 1.5;
}
.ws-row {
  background: transparent;
  transition: background-color 0.12s ease;
}
.ws-row + .ws-row {
  border-top: 1px solid var(--ws-border);
}
.ws-row[data-unsupported="true"] {
  border-left: 3px solid var(--ws-warn-fg);
}
.ws-row-head {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 3.6fr) minmax(0, 3.1fr) auto;
  align-items: center;
  gap: 20px;
  padding: 18px 20px;
  color: var(--ws-fg);
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease;
}
.ws-row-head:hover {
  background-color: var(--ws-highlight);
}
.ws-row[data-expanded="true"] .ws-row-head {
  background-color: var(--ws-active);
}
.ws-row-content {
  --ws-img-w: 58px;
  display: grid;
  grid-template-columns: var(--ws-img-w) minmax(0, 1fr);
  align-items: center;
  gap: 18px;
  min-width: 0;
}
.ws-thumb-wrap {
  width: var(--ws-img-w);
  flex-shrink: 0;
}
.ws-thumb-btn {
  display: block;
  width: 100%;
  padding: 0;
  margin: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  border-radius: 5px;
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.ws-thumb-btn:hover,
.ws-thumb-btn:focus-visible {
  transform: scale(1.03);
  box-shadow: 0 0 0 2px var(--ws-accent);
  outline: none;
}
.ws-thumb-frame {
  position: relative;
  width: 100%;
  padding-bottom: 170%;
  overflow: hidden;
  border-radius: 4px;
}
.ws-thumb {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}
.ws-thumb-ph {
  position: absolute;
  inset: 0;
  border-radius: 4px;
  background: var(--ws-surface);
  border: 1px solid var(--ws-border);
  color: var(--ws-muted);
  display: flex;
  align-items: center;
  justify-content: center;
}
.ws-thumb-ph svg {
  width: 20px;
  height: 20px;
}
.ws-row-main {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ws-card-set {
  font-size: 13.5px;
  font-weight: 400;
  color: var(--ws-muted);
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-row-title {
  font-size: 19px;
  font-weight: 700;
  color: var(--ws-fg);
  line-height: 1.25;
  margin-bottom: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ws-row-title[data-loading="true"] {
  font-size: 15px;
  color: var(--ws-muted);
  font-weight: 600;
}
.ws-row-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--ws-muted);
}
.ws-grade-pill, .ws-grade-chip {
  --grade-color: var(--ws-fg);
}
.ws-grade-pill[data-grade-tier="10"], .ws-grade-chip[data-grade-tier="10"] { --grade-color: #9B59B6; }
.ws-grade-pill[data-grade-tier="9"], .ws-grade-chip[data-grade-tier="9"] { --grade-color: #3398DB; }
.ws-grade-pill[data-grade-tier="8"], .ws-grade-chip[data-grade-tier="8"] { --grade-color: #33D5DB; }
.ws-grade-pill[data-grade-tier="7"], .ws-grade-chip[data-grade-tier="7"] { --grade-color: #34BE8B; }
.ws-grade-pill[data-grade-tier="6"], .ws-grade-chip[data-grade-tier="6"] { --grade-color: #6CCB73; }
.ws-grade-pill[data-grade-tier="5"], .ws-grade-chip[data-grade-tier="5"] { --grade-color: #89BE34; }
.ws-grade-pill[data-grade-tier="4"], .ws-grade-chip[data-grade-tier="4"] { --grade-color: #E8BB24; }
.ws-grade-pill[data-grade-tier="3"], .ws-grade-chip[data-grade-tier="3"] { --grade-color: #FF9957; }
.ws-grade-pill[data-grade-tier="2"], .ws-grade-chip[data-grade-tier="2"] { --grade-color: #EB4A4A; }
.ws-grade-pill[data-grade-tier="1"], .ws-grade-chip[data-grade-tier="1"] { --grade-color: #B24F4F; }
.ws-grade-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 7px;
  border: 1px solid var(--grade-color);
  background-color: transparent;
  color: var(--grade-color);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.35;
  white-space: nowrap;
}
.ws-grade-pill[data-grade-tier="other"] {
  border-color: var(--ws-input-border);
  color: var(--ws-fg);
}
.ws-cert {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--ws-muted);
}
.ws-tag-note {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ws-warn-fg);
}
.ws-centering-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  border: 1px solid var(--ws-border);
  background: var(--ws-surface);
  color: var(--ws-fg);
  font: 700 12px/1.3 inherit;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: filter 0.12s ease, border-color 0.12s ease;
}
.ws-centering-pill:hover {
  filter: brightness(1.06);
}
.ws-centering-pill[data-grade-cls="is-g10"] {
  background: rgba(52, 190, 139, 0.16);
  border-color: rgba(52, 190, 139, 0.55);
  color: #34be8b;
}
.ws-centering-pill[data-grade-cls="is-g9"] {
  background: rgba(51, 152, 219, 0.16);
  border-color: rgba(51, 152, 219, 0.55);
  color: #58a6ff;
}
.ws-centering-pill[data-grade-cls="is-g8"] {
  background: rgba(232, 187, 36, 0.16);
  border-color: rgba(232, 187, 36, 0.55);
  color: #e8bb24;
}
.ws-centering-pill[data-grade-cls="is-g7"] {
  background: rgba(255, 153, 87, 0.16);
  border-color: rgba(255, 153, 87, 0.55);
  color: #ff9957;
}
.ws-centering-pill[data-grade-cls="is-poor"] {
  background: rgba(235, 74, 74, 0.16);
  border-color: rgba(235, 74, 74, 0.55);
  color: #f87171;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-g10"] {
  background: #dafbe1;
  border-color: #4ac26b;
  color: #116329;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-g9"] {
  background: #ddf4ff;
  border-color: #54aeff;
  color: #0550ae;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-g8"] {
  background: #fff8c5;
  border-color: #d4a72c;
  color: #7d4e00;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-g7"] {
  background: #fff1e5;
  border-color: #fb8f44;
  color: #953800;
}
:host([data-theme="light"]) .ws-centering-pill[data-grade-cls="is-poor"] {
  background: #ffebe9;
  border-color: #ff8182;
  color: #a40e26;
}
.ws-centering-pill.is-pending,
.ws-centering-pill.is-retry {
  font-weight: 600;
  color: var(--ws-muted);
}
.ws-chips-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
  margin-top: 4px;
}
.ws-cl-label {
  font-size: 13px;
  font-weight: 700;
  color: var(--ws-muted);
  white-space: nowrap;
}
.ws-grade-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 7px;
  background: var(--ws-surface);
  border: 1px solid var(--ws-border);
  color: var(--ws-muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ws-chip-grade {
  font-size: 13px;
  font-weight: 700;
  color: var(--ws-muted);
}
.ws-chip-price {
  font-family: Poppins, Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
  color: var(--ws-fg);
}
.ws-grade-chip[data-active="true"] {
  border-color: var(--grade-color);
  background: var(--ws-active);
}
.ws-grade-chip[data-active="true"] .ws-chip-grade,
.ws-grade-chip[data-active="true"] .ws-chip-price {
  color: var(--grade-color);
}
.ws-chip-price[data-empty="true"] {
  color: var(--ws-muted);
  font-weight: 600;
}
.ws-fields {
  overflow: hidden;
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr) minmax(0, 0.7fr);
  align-items: center;
  gap: 18px;
  text-align: right;
  min-width: 0;
}
.ws-stat-item {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: inline-flex;
  flex-direction: column;
  align-items: flex-end;
  max-width: 100%;
  min-width: 0;
}
.ws-stat-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ws-muted);
  line-height: 1.25;
  margin-bottom: 2px;
  white-space: nowrap;
}
.ws-stat-value {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  max-width: 100%;
}
.ws-stat-num {
  font-family: Poppins, Lato, -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--ws-fg);
}
.ws-stat-num[data-empty="true"] {
  color: var(--ws-muted);
  font-weight: 600;
}
.ws-row-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.ws-icon-link, .ws-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ws-muted);
  cursor: pointer;
  text-decoration: none;
  flex-shrink: 0;
}
.ws-icon-link:hover, .ws-icon-btn:hover {
  background: var(--ws-surface-hover);
  color: var(--ws-fg);
}
.ws-icon-link svg, .ws-icon-btn svg {
  width: 15px;
  height: 15px;
}
.ws-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  color: var(--ws-muted);
  transition: transform 0.15s ease;
}
.ws-row[data-expanded="true"] .ws-chevron {
  transform: rotate(180deg);
}
.ws-row-body {
  border-top: 1px solid var(--ws-border);
  padding: 14px 20px 18px;
  background: var(--ws-surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ws-row-body[hidden] {
  display: none;
}
.ws-pop-stats {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 12.5px;
  color: var(--ws-muted);
  font-variant-numeric: tabular-nums;
}
.ws-pop-stats strong {
  color: var(--ws-fg);
}
.ws-pop-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
.ws-pop-table th {
  text-align: left;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ws-muted);
  padding: 6px 8px;
  border-bottom: 1px solid var(--ws-border);
}
.ws-pop-table th:not(:first-child),
.ws-pop-table td:not(:first-child) {
  text-align: right;
}
.ws-pop-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--ws-border);
  color: var(--ws-fg);
}
.ws-pop-table tr:last-child td {
  border-bottom: 0;
}
.ws-pop-table tr[data-scanned="true"] td {
  background: var(--ws-active);
  font-weight: 700;
  color: var(--ws-accent);
}
.ws-body-links {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.ws-text-link {
  color: var(--ws-accent);
  text-decoration: none;
  font-weight: 700;
}
.ws-text-link:hover {
  text-decoration: underline;
}
@media (max-width: 960px) {
  .ws-row-head {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 14px 12px;
    padding: 16px;
  }
  .ws-row-content {
    --ws-img-w: 54px;
    gap: 14px;
  }
  .ws-row-actions {
    align-self: start;
  }
  .ws-fields {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 24px;
    padding-left: calc(54px + 14px);
    text-align: left;
  }
  .ws-fields .ws-stat-item {
    align-items: flex-start;
  }
  .ws-fields .ws-stat-value {
    justify-content: flex-start;
  }
  .ws-fields .ws-stat-item:last-child {
    margin-left: auto;
    align-items: flex-end;
    text-align: right;
  }
  .ws-fields .ws-stat-item:last-child .ws-stat-value {
    justify-content: flex-end;
  }
}
@media (max-width: 599px) {
  .ws-root {
    padding: 16px 12px 36px;
    gap: 14px;
  }
  .ws-title {
    font-size: 20px;
  }
  .ws-summary-card {
    padding: 12px;
  }
  .ws-action-row {
    gap: 6px;
  }
  .ws-action-row .ws-btn {
    padding: 7px 9px;
    gap: 4px;
    font-size: 12px;
    white-space: nowrap;
    flex: 0 1 auto;
    min-width: 0;
  }
  .ws-action-row .ws-btn svg {
    width: 14px;
    height: 14px;
  }
  .ws-defaults {
    grid-template-columns: 1fr;
  }
  .ws-row-head {
    padding: 14px 10px;
    gap: 12px 8px;
  }
  .ws-card-set {
    font-size: 12.5px;
  }
  .ws-row-title {
    font-size: 16px;
    white-space: normal;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
  }
  .ws-grade-pill {
    font-size: 12px;
    padding: 2px 8px;
  }
  .ws-chip-price {
    font-size: 14.5px;
  }
  .ws-fields {
    padding-left: 0;
    gap: 14px;
  }
  .ws-stat-num {
    font-size: 17px;
  }
  .ws-row-body {
    padding: 12px 10px 14px;
  }
}
@media (max-width: 399px) {
  .ws-action-row .ws-btn {
    padding: 7px 7px;
    font-size: 11.5px;
  }
}
`;

  // src/cardladder/api.js
  var CL_FUNCTIONS_BASE = "https://us-central1-cardladder-71d53.cloudfunctions.net";
  var CL_FIREBASE_APP_ID = "1:596818502949:web:25bbe6643409101bd8e6cc";
  var CL_FIREBASE_APP_NAME = "[DEFAULT]";
  var CL_AUTH_IDB_NAME = "firebaseLocalStorageDb";
  var CL_AUTH_IDB_STORE = "firebaseLocalStorage";
  var CL_APPCHECK_IDB_NAME = "firebase-app-check-database";
  var CL_APPCHECK_IDB_STORE = "firebase-app-check-store";
  var CL_APPCHECK_COMPOSITE_KEY = `${CL_FIREBASE_APP_ID}-${CL_FIREBASE_APP_NAME}`;
  var PROFILE_CACHE_TTL_MS = 10 * 60 * 1e3;
  var DEFAULT_CALLABLE_TIMEOUT_MS = 12e3;
  var TOKEN_EXPIRY_SKEW_MS = 15e3;
  var profileCache = /* @__PURE__ */ new Map();
  var inflightProfiles = /* @__PURE__ */ new Map();
  var estimateCache = /* @__PURE__ */ new Map();
  var inflightEstimates = /* @__PURE__ */ new Map();
  var collectionCardCache = /* @__PURE__ */ new Map();
  var inflightCollectionCards = /* @__PURE__ */ new Map();
  function isPsaCertScanUrl(url) {
    if (typeof url !== "string") return false;
    const trimmed = url.trim();
    if (!trimmed) return false;
    return /^https?:\/\/[^/\s]*cloudfront\.net\/cert\//i.test(trimmed);
  }
  function toHttpUrl(val) {
    if (typeof val !== "string") return null;
    const trimmed = val.trim();
    if (!trimmed) return null;
    return /^https?:\/\/\S+$/i.test(trimmed) ? trimmed : null;
  }
  function openExistingIdb(idb2, dbName) {
    if (!idb2 || typeof idb2.open !== "function") return Promise.resolve(null);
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
        req = idb2.open(dbName);
      } catch {
        finish(null);
        return;
      }
      req.onupgradeneeded = (ev) => {
        const oldVer = ev && typeof ev.oldVersion === "number" ? ev.oldVersion : 0;
        if (oldVer === 0) {
          created = true;
          try {
            if (req.transaction && typeof req.transaction.abort === "function") {
              req.transaction.abort();
            }
          } catch {
          }
        }
      };
      req.onsuccess = () => {
        const db = req.result || null;
        if (created) {
          try {
            if (db && typeof db.close === "function") db.close();
          } catch {
          }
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
        try {
          if (typeof db.close === "function") db.close();
        } catch {
        }
      };
      try {
        if (db.objectStoreNames && typeof db.objectStoreNames.contains === "function" && !db.objectStoreNames.contains(storeName)) {
          safeClose();
          resolve([]);
          return;
        }
        const tx = db.transaction(storeName, "readonly");
        const store2 = tx.objectStore(storeName);
        if (typeof store2.getAll === "function") {
          const req = store2.getAll();
          req.onsuccess = () => {
            const res = Array.isArray(req.result) ? req.result : [];
            safeClose();
            resolve(res);
          };
          req.onerror = () => {
            safeClose();
            resolve([]);
          };
        } else if (typeof store2.openCursor === "function") {
          const out = [];
          const req = store2.openCursor();
          req.onsuccess = (ev) => {
            const cursor = ev && ev.target && ev.target.result || req.result;
            if (cursor) {
              out.push(cursor.value);
              cursor.continue();
            } else {
              safeClose();
              resolve(out);
            }
          };
          req.onerror = () => {
            safeClose();
            resolve([]);
          };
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
        if (db.objectStoreNames && typeof db.objectStoreNames.contains === "function" && !db.objectStoreNames.contains(storeName)) {
          resolve(null);
          return;
        }
        const tx = db.transaction(storeName, "readonly");
        const store2 = tx.objectStore(storeName);
        const req = store2.get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  async function readFirebaseAuthToken(opts = {}) {
    const idb2 = opts.indexedDB !== void 0 ? opts.indexedDB : typeof indexedDB !== "undefined" ? indexedDB : null;
    const now = typeof opts.now === "function" ? opts.now() : Date.now();
    const db = await openExistingIdb(idb2, CL_AUTH_IDB_NAME);
    if (!db) return null;
    const rows = await readAllFromStore(db, CL_AUTH_IDB_STORE);
    let fallback = null;
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const val = row.value && typeof row.value === "object" ? row.value : row;
      const mgr = val && val.stsTokenManager && typeof val.stsTokenManager === "object" ? val.stsTokenManager : null;
      const token = mgr && typeof mgr.accessToken === "string" && mgr.accessToken.trim() ? mgr.accessToken.trim() : null;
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
  async function readFirebaseAppCheckToken(opts = {}) {
    const idb2 = opts.indexedDB !== void 0 ? opts.indexedDB : typeof indexedDB !== "undefined" ? indexedDB : null;
    const now = typeof opts.now === "function" ? opts.now() : Date.now();
    const db = await openExistingIdb(idb2, CL_APPCHECK_IDB_NAME);
    if (!db) return null;
    const extractValid = (entry) => {
      if (!entry || typeof entry !== "object") return null;
      const val = entry.value && typeof entry.value === "object" ? entry.value : entry;
      const token = typeof val.token === "string" && val.token.trim() ? val.token.trim() : null;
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
        try {
          if (typeof db.close === "function") db.close();
        } catch {
        }
        return directToken;
      }
    } catch {
    }
    const rows = await readAllFromStore(db, CL_APPCHECK_IDB_STORE);
    for (const row of rows) {
      const tok = extractValid(row);
      if (tok) return tok;
    }
    return null;
  }
  async function readCardLadderTokens(opts = {}) {
    const [authRes, appCheckRes] = await Promise.allSettled([
      readFirebaseAuthToken(opts),
      readFirebaseAppCheckToken(opts)
    ]);
    return {
      authToken: authRes.status === "fulfilled" ? authRes.value : null,
      appCheckToken: appCheckRes.status === "fulfilled" ? appCheckRes.value : null
    };
  }
  async function callCardLadderFunction(name, payload, opts = {}) {
    const fetchFn = opts.fetch || (typeof fetch === "function" ? fetch : null);
    if (!fetchFn) {
      throw Object.assign(new Error("fetch is unavailable"), { code: "unavailable" });
    }
    const tokens = opts.tokens || await readCardLadderTokens(opts);
    const headers = { "Content-Type": "application/json" };
    if (tokens && tokens.authToken) {
      headers.Authorization = `Bearer ${tokens.authToken}`;
    }
    if (tokens && tokens.appCheckToken) {
      headers["X-Firebase-AppCheck"] = tokens.appCheckToken;
    }
    const base = opts.baseUrl || CL_FUNCTIONS_BASE;
    const url = `${base}/${encodeURIComponent(name)}`;
    const timeoutMs = opts.timeoutMs || DEFAULT_CALLABLE_TIMEOUT_MS;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    let res;
    try {
      res = await fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ data: payload == null ? {} : payload }),
        signal: controller ? controller.signal : void 0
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
      const errMsg = json && json.error && json.error.message || `HTTP ${res.status}`;
      const errCode = json && json.error && json.error.status || `http_${res.status}`;
      throw Object.assign(new Error(errMsg), { status: res.status, code: errCode });
    }
    if (json && json.error) {
      throw Object.assign(new Error(json.error.message || "Callable error"), {
        status: res.status,
        code: json.error.status || "callable_error"
      });
    }
    if (!json || typeof json !== "object") {
      throw Object.assign(new Error("Empty callable response"), { status: res.status, code: "invalid_response" });
    }
    const data = json.result !== void 0 ? json.result : json.data;
    if (data === void 0) {
      throw Object.assign(new Error("Missing result in callable response"), { status: res.status, code: "invalid_response" });
    }
    return data;
  }
  function parseGradeRank(grade, label = "") {
    const raw = String(label || grade || "").trim();
    const m = raw.match(/^(?:g|psa|bgs|cgc|sgc)?\s*(\d+(?:\.\d+)?)\b/i);
    if (m) return parseFloat(m[1]);
    if (/^a(?:uth)?$/i.test(raw)) return -1;
    return -2;
  }
  function formatGradeLabel(grade, label = "", qualifierType = null, autographGrade = null) {
    let base = String(label || "").trim();
    if (!base) {
      const raw = String(grade == null ? "" : grade).trim();
      const m = raw.match(/^g(\d+(?:\.\d+)?)$/i);
      base = m ? m[1] : /^a$/i.test(raw) ? "Auth" : raw.toUpperCase();
    }
    const parts = [base];
    if (qualifierType) parts.push(String(qualifierType).trim().toUpperCase());
    if (autographGrade) {
      const ag = String(autographGrade).trim().replace(/^g/i, "");
      parts.push(`Auto ${ag}`);
    }
    return parts.filter(Boolean).join(" ");
  }
  function toFinitePositive(val) {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  function toFiniteNonNegInt(val) {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  }
  function normalizeSaleDate(val) {
    if (val == null || val === "") return null;
    if (val instanceof Date) {
      return Number.isNaN(val.getTime()) ? null : val.toISOString();
    }
    if (typeof val === "number") {
      if (!Number.isFinite(val) || val <= 0) return null;
      const ms = val < 1e11 ? val * 1e3 : val;
      const dt = new Date(ms);
      return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
    }
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (!trimmed) return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
      const dt = new Date(trimmed);
      return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
    }
    if (typeof val === "object") {
      if (typeof val.toDate === "function") {
        try {
          const dt = val.toDate();
          return dt instanceof Date && !Number.isNaN(dt.getTime()) ? dt.toISOString() : null;
        } catch {
          return null;
        }
      }
      const secs = Number(val._seconds != null ? val._seconds : val.seconds);
      if (Number.isFinite(secs) && secs > 0) {
        const dt = new Date(secs * 1e3);
        return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
      }
    }
    return null;
  }
  function normalizeProfileGradeEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    const grade = entry.grade == null ? "" : String(entry.grade).trim();
    if (!grade && !entry.label) return null;
    const label = formatGradeLabel(grade, entry.label);
    const rawDate = entry.lastSaleDate != null ? entry.lastSaleDate : entry.lastSoldDate != null ? entry.lastSoldDate : entry.dateSold != null ? entry.dateSold : entry.date;
    return {
      grade,
      label,
      rank: parseGradeRank(grade, label),
      clValue: toFinitePositive(entry.clValue),
      lastSold: toFinitePositive(entry.price),
      lastSoldDate: normalizeSaleDate(rawDate),
      pop: toFiniteNonNegInt(entry.value)
    };
  }
  function selectKeyGrades(allGrades, scannedGrade = "", maxCount = 3) {
    if (!Array.isArray(allGrades) || !allGrades.length) return [];
    const normScanned = String(scannedGrade || "").trim().toLowerCase();
    const valued = allGrades.filter((g) => g && (g.clValue != null || g.lastSold != null));
    const pool = valued.length ? valued : allGrades;
    const picked = [];
    const seen = /* @__PURE__ */ new Set();
    const add = (item) => {
      if (!item || picked.length >= maxCount) return;
      const key = String(item.grade || item.label).toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      picked.push(item);
    };
    for (const targetRank of [10, 9.5, 9, 8]) {
      const hit = pool.find((g) => g.rank === targetRank);
      if (hit) add(hit);
    }
    if (normScanned) {
      const scannedEntry = pool.find((g) => String(g.grade || "").toLowerCase() === normScanned) || allGrades.find((g) => String(g.grade || "").toLowerCase() === normScanned);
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
  function resolveProfileImage(profile, clGrader, grade, popType = "base") {
    if (!profile || typeof profile !== "object") return null;
    const combo = profile.comboImages;
    if (combo && typeof combo === "object" && clGrader && grade != null && grade !== "") {
      const g = String(clGrader).toLowerCase();
      const gr = String(grade);
      const exactKey = `${g}|${gr}|${popType || "base"}`;
      if (typeof combo[exactKey] === "string" && combo[exactKey]) return combo[exactKey];
      const baseKey = `${g}|${gr}|base`;
      if (typeof combo[baseKey] === "string" && combo[baseKey]) return combo[baseKey];
    }
    return typeof profile.image === "string" && profile.image ? profile.image : null;
  }
  function buildFallbackLabel(profile, certRes) {
    if (profile && typeof profile.label === "string" && profile.label.trim()) {
      return profile.label.trim();
    }
    if (certRes && typeof certRes.label === "string" && certRes.label.trim()) {
      return certRes.label.trim();
    }
    if (profile && typeof profile === "object") {
      const parts = [
        profile.year,
        profile.set,
        profile.subject,
        profile.variation,
        profile.number ? `#${profile.number}` : ""
      ].filter((p) => p != null && String(p).trim() !== "");
      if (parts.length) return parts.map((p) => String(p).trim()).join(" ");
    }
    return "";
  }
  async function fetchProfileCached(profileId, opts = {}) {
    const key = String(profileId || "").trim();
    if (!key) return null;
    const now = typeof opts.now === "function" ? opts.now() : Date.now();
    const useCache = opts.useCache !== false;
    if (useCache) {
      const cached = profileCache.get(key);
      if (cached && now - cached.cachedAt < PROFILE_CACHE_TTL_MS) {
        return cached.data;
      }
      const inflight2 = inflightProfiles.get(key);
      if (inflight2) return inflight2;
    }
    const req = callCardLadderFunction("httpprofile", { profileId: key }, opts).then((data) => {
      if (useCache && data && typeof data === "object") {
        profileCache.set(key, { data, cachedAt: typeof opts.now === "function" ? opts.now() : Date.now() });
      }
      return data;
    }).finally(() => {
      inflightProfiles.delete(key);
    });
    if (useCache) inflightProfiles.set(key, req);
    return req;
  }
  async function fetchEstimateCached(params, opts = {}) {
    const profileId = String(params && params.profileId || "").trim();
    const grader = String(params && params.grader || "").trim().toLowerCase();
    const grade = String(params && params.grade || "").trim();
    if (!profileId || !grader || !grade) return null;
    const qualifierType = params.qualifierType || null;
    const autographGrade = params.autographGrade || null;
    const key = `${profileId}|${grader}|${grade}|${qualifierType || ""}|${autographGrade || ""}`;
    const now = typeof opts.now === "function" ? opts.now() : Date.now();
    const useCache = opts.useCache !== false;
    if (useCache) {
      const cached = estimateCache.get(key);
      if (cached && now - cached.cachedAt < PROFILE_CACHE_TTL_MS) {
        return cached.data;
      }
      const inflight2 = inflightEstimates.get(key);
      if (inflight2) return inflight2;
    }
    const req = callCardLadderFunction(
      "httpcardestimate",
      { profileId, grader, grade, qualifierType, autographGrade },
      opts
    ).then((data) => {
      if (useCache && data && typeof data === "object") {
        estimateCache.set(key, { data, cachedAt: typeof opts.now === "function" ? opts.now() : Date.now() });
      }
      return data;
    }).finally(() => {
      inflightEstimates.delete(key);
    });
    if (useCache) inflightEstimates.set(key, req);
    return req;
  }
  async function fetchCollectionCardCached(grader, cert, opts = {}) {
    const cleanGrader = String(grader || "").trim().toLowerCase();
    const cleanCert = String(cert || "").trim();
    if (!cleanGrader || !cleanCert) return null;
    const key = `${cleanGrader}|${cleanCert}`;
    const now = typeof opts.now === "function" ? opts.now() : Date.now();
    const useCache = opts.useCache !== false;
    if (useCache) {
      const cached = collectionCardCache.get(key);
      if (cached && now - cached.cachedAt < PROFILE_CACHE_TTL_MS) {
        return cached.data;
      }
      const inflight2 = inflightCollectionCards.get(key);
      if (inflight2) return inflight2;
    }
    const req = callCardLadderFunction(
      "httpbuildcollectioncard",
      { cert: cleanCert, grader: cleanGrader },
      opts
    ).then((data) => {
      if (useCache && data && typeof data === "object") {
        collectionCardCache.set(key, { data, cachedAt: typeof opts.now === "function" ? opts.now() : Date.now() });
      }
      return data;
    }).finally(() => {
      inflightCollectionCards.delete(key);
    });
    if (useCache) inflightCollectionCards.set(key, req);
    return req;
  }
  async function lookupCardLadderSlab(grader, cert, opts = {}) {
    const cleanGrader = String(grader || "").trim().toUpperCase();
    const cleanCert = String(cert == null ? "" : cert).trim();
    const clGrader = cardLadderCertGrader(cleanGrader);
    if (!clGrader) {
      return { ok: false, reason: "unsupported_grader", grader: cleanGrader, cert: cleanCert };
    }
    if (!isValidCardLadderCert(clGrader, cleanCert)) {
      return { ok: false, reason: "invalid_cert", grader: cleanGrader, cert: cleanCert, clGrader };
    }
    try {
      const tokens = opts.tokens || await readCardLadderTokens(opts);
      const callOpts = { ...opts, tokens };
      const certRes = await callCardLadderFunction(
        "httpcertlookup",
        { cert: cleanCert, grader: clGrader, includeProfile: true },
        callOpts
      );
      if (!certRes || typeof certRes !== "object") {
        return { ok: false, reason: "not_found", grader: cleanGrader, cert: cleanCert, clGrader };
      }
      const profileId = certRes.profile && certRes.profile.canonicalProfileId || certRes.profileId || null;
      const estimateProfileId = certRes.profileId || profileId || null;
      const rawGrade = certRes.grade == null ? "" : String(certRes.grade).trim();
      const qualifierType = certRes.qualifierType || null;
      const autographGrade = certRes.autographGrade || null;
      const popType = qualifierType ? "qualifier" : autographGrade ? "autograph" : "base";
      let profile = certRes.profile && typeof certRes.profile === "object" ? certRes.profile : null;
      let estimate = null;
      let collectionCard = null;
      const [profileSettled, estimateSettled, collectionSettled] = await Promise.allSettled([
        profileId ? fetchProfileCached(profileId, callOpts) : Promise.resolve(null),
        estimateProfileId && rawGrade ? fetchEstimateCached(
          { profileId: estimateProfileId, grader: clGrader, grade: rawGrade, qualifierType, autographGrade },
          callOpts
        ) : Promise.resolve(null),
        clGrader === "psa" ? fetchCollectionCardCached(clGrader, cleanCert, callOpts) : Promise.resolve(null)
      ]);
      if (profileSettled.status === "fulfilled" && profileSettled.value && typeof profileSettled.value === "object") {
        profile = profileSettled.value;
      }
      if (estimateSettled.status === "fulfilled" && estimateSettled.value && typeof estimateSettled.value === "object") {
        estimate = estimateSettled.value;
      }
      if (collectionSettled.status === "fulfilled" && collectionSettled.value && typeof collectionSettled.value === "object") {
        collectionCard = collectionSettled.value;
      }
      const gradersArr = profile && Array.isArray(profile.graders) ? profile.graders : [];
      const graderSection = gradersArr.find((g) => g && String(g.grader || "").toLowerCase() === clGrader) || null;
      const rawGradesList = graderSection ? popType === "qualifier" && Array.isArray(graderSection.qualifierGrades) && graderSection.qualifierGrades.length ? graderSection.qualifierGrades : popType === "autograph" && Array.isArray(graderSection.autoGrades) && graderSection.autoGrades.length ? graderSection.autoGrades : Array.isArray(graderSection.grades) ? graderSection.grades : [] : [];
      const allGrades = rawGradesList.map(normalizeProfileGradeEntry).filter(Boolean).sort((a, b) => b.rank - a.rank);
      const normRawGrade = rawGrade.toLowerCase();
      const matchedGrade = allGrades.find((g) => g.grade.toLowerCase() === normRawGrade) || null;
      const gradeLabel = formatGradeLabel(
        rawGrade,
        matchedGrade ? matchedGrade.label : "",
        qualifierType,
        autographGrade
      );
      const label = buildFallbackLabel(profile, certRes);
      if (!label && !profileId && !rawGrade) {
        return { ok: false, reason: "not_found", grader: cleanGrader, cert: cleanCert, clGrader };
      }
      const gemRate = profile && Number.isFinite(Number(profile.gemRate)) ? Number(profile.gemRate) : null;
      const totalPopulation = profile ? toFiniteNonNegInt(profile.totalPopulation) : null;
      const totalGems = profile ? toFiniteNonNegInt(profile.totalGems) : null;
      const year = profile && profile.year != null ? String(profile.year).trim() : "";
      const set = profile && profile.set != null ? String(profile.set).trim() : "";
      const subject = profile && (profile.subject != null || profile.player != null) ? String(profile.subject != null ? profile.subject : profile.player).trim() : "";
      const variation = profile && profile.variation != null ? String(profile.variation).trim() : "";
      const number = profile && profile.number != null ? String(profile.number).trim() : "";
      const cardSet = [year, set].filter(Boolean).join(" ").trim();
      const subjectWithVar = subject ? variation && !subject.toLowerCase().includes(variation.toLowerCase()) ? `${subject}-${variation}` : subject : variation;
      const cardName = [subjectWithVar, number ? `#${number}` : ""].filter(Boolean).join(" ").trim();
      const estValue = estimate ? toFinitePositive(estimate.estimatedValue) : null;
      const estLastPrice = estimate ? toFinitePositive(estimate.lastSalePrice) : null;
      const estLastDate = estimate ? normalizeSaleDate(estimate.lastSaleDate) : null;
      const clValue = matchedGrade && matchedGrade.clValue != null ? matchedGrade.clValue : estValue;
      const lastSold = matchedGrade && matchedGrade.lastSold != null ? matchedGrade.lastSold : estLastPrice;
      const lastSoldDate = estLastDate || matchedGrade && matchedGrade.lastSoldDate || null;
      const certFrontImageUrl = toHttpUrl(collectionCard && (collectionCard.imageUrl || collectionCard.image)) || toHttpUrl(certRes && (certRes.imageUrl || certRes.image)) || null;
      const certBackImageUrl = toHttpUrl(collectionCard && (collectionCard.imageBackUrl || collectionCard.imageBack)) || toHttpUrl(certRes && (certRes.imageBackUrl || certRes.imageBack)) || null;
      const profileImageUrl = resolveProfileImage(profile, clGrader, rawGrade, popType);
      const imageUrl = isPsaCertScanUrl(certFrontImageUrl) ? certFrontImageUrl : profileImageUrl || certFrontImageUrl || null;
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
        allGrades
      };
    } catch (err) {
      return {
        ok: false,
        reason: err && err.code || "lookup_failed",
        error: err && err.message || String(err),
        grader: cleanGrader,
        clGrader,
        cert: cleanCert
      };
    }
  }

  // src/psa/centering-inspector.js
  var activeInspector = null;
  function createBlobUrl(buf) {
    if (!buf || typeof Blob === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      return null;
    }
    try {
      return URL.createObjectURL(new Blob([buf]));
    } catch {
      return null;
    }
  }
  function revokeBlobUrl(url) {
    if (!url || typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") return;
    try {
      URL.revokeObjectURL(url);
    } catch {
    }
  }
  function getPaintedImgRect(img) {
    if (!img || typeof img.getBoundingClientRect !== "function") return null;
    const r = img.getBoundingClientRect();
    if (!r || !r.width || !r.height) return null;
    const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
    const nw = img.naturalWidth || 0;
    const nh = img.naturalHeight || 0;
    const fit = typeof getComputedStyle === "function" ? getComputedStyle(img).objectFit : "";
    if (!nw || !nh || !fit || fit === "fill" || fit === "none") {
      return box(r.left, r.top, r.width, r.height);
    }
    if (fit === "scale-down" && nw <= r.width && nh <= r.height) {
      return box(r.left + (r.width - nw) / 2, r.top + (r.height - nh) / 2, nw, nh);
    }
    if (fit === "contain" || fit === "scale-down") {
      const imgAR = nw / nh;
      const boxAR = r.width / r.height;
      let w = r.width;
      let h = r.height;
      if (imgAR > boxAR) h = w / imgAR;
      else w = h * imgAR;
      return box(r.left + (r.width - w) / 2, r.top + (r.height - h) / 2, w, h);
    }
    return box(r.left, r.top, r.width, r.height);
  }
  async function analyzePsaCenteringUrl(url, sideKey = "front", opts = {}) {
    const cleanUrl = typeof url === "string" ? url.trim() : "";
    const allowAny = Boolean(opts.allowAnyUrl || opts.decodeImage);
    if (!cleanUrl || !allowAny && !isPsaCertScanUrl(cleanUrl)) {
      return { ok: false, reason: "no_cert_scan" };
    }
    const fetchImage = opts.fetchImage || fetchImageBufferTryLarge;
    const decodeImage = opts.decodeImage || decodeBlobToCanvas;
    const targetH = opts.targetH || 1600;
    let fetched;
    try {
      fetched = await fetchImage(cleanUrl);
    } catch (err) {
      return {
        ok: false,
        reason: "fetch_failed",
        error: err && err.message || String(err)
      };
    }
    if (!fetched || !fetched.buf) {
      return { ok: false, reason: "fetch_failed" };
    }
    let decoded;
    try {
      decoded = await decodeImage(fetched.buf, targetH);
    } catch (err) {
      return {
        ok: false,
        reason: "decode_failed",
        error: err && err.message || String(err)
      };
    }
    if (!decoded || !decoded.width || !decoded.height || !decoded.data) {
      return { ok: false, reason: "decode_failed" };
    }
    const resolvedSide = sideKey === "auto" ? CenteringEngine.detectSlabSide(decoded) : sideKey === "back" ? "back" : "front";
    const imgInput = { width: decoded.width, height: decoded.height, data: decoded.data };
    const res = resolvedSide === "back" ? CenteringEngine.analyzeBack(imgInput) : CenteringEngine.analyzeFront(imgInput);
    const slab = res && res.slab || CenteringEngine.detectSlabBox(imgInput);
    const initialLines = buildInitialLines(res, decoded.width, decoded.height, resolvedSide);
    const lines = cloneCenteringLines(initialLines);
    const metrics = computeCenteringMetrics(lines, slab, resolvedSide);
    const note = !res || !res.ok ? "Auto-detect was uncertain — drag lines to adjust." : res.confidence < 0.45 ? "Lower-confidence fit — drag lines to refine if needed." : null;
    const out = {
      ok: true,
      sideKey: resolvedSide,
      url: fetched.url || cleanUrl,
      hiRes: Boolean(fetched.hiRes),
      width: decoded.width,
      height: decoded.height,
      naturalWidth: decoded.natW || decoded.width,
      naturalHeight: decoded.natH || decoded.height,
      slab,
      res: {
        ok: Boolean(res && res.ok),
        confidence: res && typeof res.confidence === "number" ? res.confidence : 0,
        reason: res && res.reason || null,
        borderType: res && res.borderType || null,
        mode: res && res.mode || null
      },
      initialLines,
      lines,
      metrics,
      adjusted: false,
      note
    };
    if (opts.returnBlobUrl) {
      out.blobUrl = createBlobUrl(fetched.buf);
    }
    return out;
  }
  function formatCompactRatio(pair) {
    if (!Array.isArray(pair) || pair.length < 2) return "—";
    const a = Math.max(0, Math.min(100, Math.round(Number(pair[0]))));
    if (!Number.isFinite(a)) return "—";
    return `${a}/${100 - a}`;
  }
  function openCenteringLightbox(opts = {}) {
    if (activeInspector) {
      try {
        activeInspector.close();
      } catch {
      }
      activeInspector = null;
    }
    injectCss();
    const title = String(opts.title || "").trim() || "PSA Slab";
    const cert = String(opts.cert || "").trim();
    const gradeLabel = String(opts.gradeLabel || "").trim();
    const frontUrl = typeof opts.frontUrl === "string" && opts.frontUrl.trim() ? opts.frontUrl.trim() : null;
    const backUrl = typeof opts.backUrl === "string" && opts.backUrl.trim() ? opts.backUrl.trim() : null;
    const analyzeUrl = opts.analyzeUrl || analyzePsaCenteringUrl;
    const fetchImage = opts.fetchImage || fetchImageBufferTryLarge;
    const centeringEnabled = opts.centeringEnabled !== false;
    const onMetricsChange = typeof opts.onMetricsChange === "function" ? opts.onMetricsChange : null;
    const onClose = typeof opts.onClose === "function" ? opts.onClose : null;
    const sideData = {
      front: opts.frontData ? { ...opts.frontData } : null,
      back: opts.backData ? { ...opts.backData } : null
    };
    const sideBlobUrls = { front: null, back: null };
    const showOverlayBySide = { front: true, back: false };
    let currentSide = opts.initialSide === "back" && backUrl ? "back" : "front";
    let closed = false;
    let reqSeq = 0;
    let activeOverlay = null;
    let activeState = null;
    const titleEl = el("div", { className: "psa-cf-cl-lb-title" }, title);
    const subParts = [];
    if (gradeLabel) subParts.push(`PSA ${gradeLabel}`);
    if (cert) subParts.push(`#${cert}`);
    const subEl = el("div", { className: "psa-cf-cl-lb-sub" }, subParts.join(" · "));
    const titleWrap = el("div", { className: "psa-cf-cl-lb-title-wrap" }, titleEl, subEl);
    const frontTabBtn = el("button", {
      type: "button",
      className: "psa-cf-cl-lb-tab",
      role: "tab",
      "aria-selected": currentSide === "front" ? "true" : "false",
      dataset: { side: "front" }
    }, "Front");
    const backTabBtn = backUrl ? el("button", {
      type: "button",
      className: "psa-cf-cl-lb-tab",
      role: "tab",
      "aria-selected": currentSide === "back" ? "true" : "false",
      dataset: { side: "back" }
    }, "Back") : null;
    const tabsWrap = backTabBtn ? el("div", { className: "psa-cf-cl-lb-tabs", role: "tablist", "aria-label": "Card side" }, frontTabBtn, backTabBtn) : null;
    const closeBtn = el("button", {
      type: "button",
      className: "psa-cf-cl-lb-close",
      "aria-label": "Close centering inspector",
      title: "Close (Esc)"
    }, "×");
    const head = el("div", { className: "psa-cf-cl-lb-head" }, titleWrap, tabsWrap, closeBtn);
    const MIN_ZOOM = 1;
    const MAX_ZOOM = 6;
    const DOUBLE_TAP_ZOOM = 2.5;
    let zoom = 1;
    let tx = 0;
    let ty = 0;
    let fittedW = 0;
    let fittedH = 0;
    let lastGestureAt = 0;
    let lastTapAt = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let pinchState = null;
    let panState = null;
    const imgEl = el("img", {
      className: "psa-cf-cl-lb-img",
      alt: `${title} (${currentSide})`,
      hidden: true,
      draggable: false
    });
    const mediaWrap = el("div", { className: "psa-cf-cl-lb-media", hidden: true }, imgEl);
    const statusEl = el("div", { className: "psa-cf-cl-lb-status" }, "Loading full-res scan…");
    const stage = el("div", { className: "psa-cf-cl-lb-stage" }, mediaWrap, statusEl);
    const hudSideEl = el("span", { className: "psa-cf-lb-side", hidden: !centeringEnabled }, currentSide === "back" ? "Back" : "Front");
    const hudGradeEl = el("span", { className: "psa-cf-psa-grade", hidden: !centeringEnabled }, "—");
    const hudLrEl = el("span", { className: "psa-cf-lb-metric", hidden: !centeringEnabled }, "L/R —");
    const hudTbEl = el("span", { className: "psa-cf-lb-metric", hidden: !centeringEnabled }, "T/B —");
    const hudNoteEl = el("span", { className: "psa-cf-cl-lb-note", hidden: true });
    const zoomResetBtn = el("button", {
      type: "button",
      className: "psa-cf-cl-lb-zoom-btn",
      hidden: true,
      title: "Reset zoom to 1×",
      "aria-label": "Reset zoom to 1×"
    }, "1.0×");
    const toggleBtn = el("button", { type: "button", className: "psa-cf-lb-btn", hidden: !centeringEnabled }, showOverlayBySide[currentSide] !== false ? "Hide Guides" : "Show Guides");
    const resetBtn = el("button", { type: "button", className: "psa-cf-lb-btn", disabled: true, hidden: !centeringEnabled }, "Reset");
    const hud = el(
      "div",
      { id: "psa-cf-lb-hud", className: "psa-cf-cl-lb-hud psa-cf-lb-hud", hidden: !centeringEnabled },
      hudSideEl,
      hudGradeEl,
      hudLrEl,
      hudTbEl,
      hudNoteEl,
      el("div", { className: "psa-cf-lb-actions" }, zoomResetBtn, toggleBtn, resetBtn)
    );
    const modal = el(
      "div",
      {
        id: "psa-cf-cl-lb",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": `${title} Centering Inspector`
      },
      head,
      stage,
      hud
    );
    function isLineDragging() {
      return Boolean(activeOverlay && activeOverlay.sync && typeof activeOverlay.sync.isDragging === "function" && activeOverlay.sync.isDragging());
    }
    function isLineTarget(node) {
      return Boolean(node && typeof node.closest === "function" && node.closest(".psa-cf-ctr-line-grp"));
    }
    function clampZoomVal(z) {
      return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number.isFinite(z) ? z : 1));
    }
    function getStageCenter() {
      const r = typeof stage.getBoundingClientRect === "function" ? stage.getBoundingClientRect() : null;
      if (r && r.width > 0 && r.height > 0) {
        return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
      }
      const vw = typeof window !== "undefined" && window.innerWidth ? window.innerWidth : 400;
      const vh = typeof window !== "undefined" && window.innerHeight ? window.innerHeight : 700;
      return { cx: vw / 2, cy: vh / 2, w: vw, h: vh };
    }
    function clampPan(nx, ny, z) {
      if (z <= 1.001) return { x: 0, y: 0 };
      const baseW = fittedW || (typeof mediaWrap.getBoundingClientRect === "function" ? mediaWrap.getBoundingClientRect().width / z : 0) || 320;
      const baseH = fittedH || (typeof mediaWrap.getBoundingClientRect === "function" ? mediaWrap.getBoundingClientRect().height / z : 0) || 520;
      const maxX = Math.max(48, baseW * (z - 1) / 2 + 48);
      const maxY = Math.max(48, baseH * (z - 1) / 2 + 48);
      return {
        x: Math.max(-maxX, Math.min(maxX, Number.isFinite(nx) ? nx : 0)),
        y: Math.max(-maxY, Math.min(maxY, Number.isFinite(ny) ? ny : 0))
      };
    }
    function applyTransform() {
      if (zoom <= 1.005) {
        zoom = 1;
        tx = 0;
        ty = 0;
      } else {
        const clamped = clampPan(tx, ty, zoom);
        tx = clamped.x;
        ty = clamped.y;
      }
      if (zoom > 1.005 || tx !== 0 || ty !== 0) {
        mediaWrap.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${zoom.toFixed(3)})`;
        mediaWrap.setAttribute("data-zoomed", "1");
      } else {
        mediaWrap.style.transform = "";
        mediaWrap.removeAttribute("data-zoomed");
      }
      if (panState && panState.moved) mediaWrap.setAttribute("data-panning", "1");
      else mediaWrap.removeAttribute("data-panning");
      const zoomed = zoom > 1.02;
      zoomResetBtn.hidden = !zoomed;
      if (zoomed) {
        const label = `${zoom.toFixed(1)}×`;
        zoomResetBtn.textContent = label;
        zoomResetBtn.setAttribute("aria-label", `Zoom ${label}. Tap to reset to 1×.`);
      }
      if (!centeringEnabled) {
        hud.hidden = !zoomed;
      }
    }
    function resetZoom() {
      zoom = 1;
      tx = 0;
      ty = 0;
      pinchState = null;
      panState = null;
      applyTransform();
    }
    function zoomAroundPoint(nextZoom, clientX, clientY) {
      const clamped = clampZoomVal(nextZoom);
      const { cx, cy } = getStageCenter();
      const dx = (Number.isFinite(clientX) ? clientX : cx) - cx;
      const dy = (Number.isFinite(clientY) ? clientY : cy) - cy;
      const ratio = clamped / (zoom || 1);
      tx = dx - (dx - tx) * ratio;
      ty = dy - (dy - ty) * ratio;
      zoom = clamped;
      applyTransform();
    }
    function fitMediaBox() {
      if (closed) return;
      const st = activeState;
      const natW = imgEl.naturalWidth || 0 || st && st.width || 0;
      const natH = imgEl.naturalHeight || 0 || st && st.height || 0;
      const sr = typeof stage.getBoundingClientRect === "function" ? stage.getBoundingClientRect() : null;
      if (!natW || !natH || !sr || sr.width <= 0 || sr.height <= 0) {
        fittedW = 0;
        fittedH = 0;
        mediaWrap.removeAttribute("data-fitted");
        mediaWrap.style.width = "";
        mediaWrap.style.height = "";
        return;
      }
      const cs = typeof getComputedStyle === "function" ? getComputedStyle(stage) : null;
      const padL = cs ? parseFloat(cs.paddingLeft) || 0 : 0;
      const padR = cs ? parseFloat(cs.paddingRight) || 0 : 0;
      const padT = cs ? parseFloat(cs.paddingTop) || 0 : 0;
      const padB = cs ? parseFloat(cs.paddingBottom) || 0 : 0;
      const availW = Math.max(40, sr.width - padL - padR);
      const availH = Math.max(40, sr.height - padT - padB);
      const scale = Math.min(availW / natW, availH / natH);
      fittedW = Math.max(40, Math.round(natW * scale * 10) / 10);
      fittedH = Math.max(40, Math.round(natH * scale * 10) / 10);
      mediaWrap.style.width = `${fittedW}px`;
      mediaWrap.style.height = `${fittedH}px`;
      mediaWrap.setAttribute("data-fitted", "1");
      applyTransform();
    }
    function cleanupActiveOverlay() {
      if (!activeOverlay) return;
      if (activeOverlay.rafId && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(activeOverlay.rafId);
      }
      if (activeOverlay.ro) {
        try {
          activeOverlay.ro.disconnect();
        } catch {
        }
      }
      if (activeOverlay.onResize) {
        window.removeEventListener("resize", activeOverlay.onResize);
        if (activeOverlay.vv && typeof activeOverlay.vv.removeEventListener === "function") {
          activeOverlay.vv.removeEventListener("resize", activeOverlay.onResize);
        }
      }
      if (activeOverlay.onLoad) {
        imgEl.removeEventListener("load", activeOverlay.onLoad);
      }
      if (activeOverlay.sync && typeof activeOverlay.sync.destroy === "function") {
        activeOverlay.sync.destroy();
      }
      if (activeOverlay.svg && activeOverlay.svg.parentNode) {
        activeOverlay.svg.remove();
      }
      hideCenteringLoupe();
      activeOverlay = null;
      activeState = null;
    }
    function updateTabSelection() {
      frontTabBtn.setAttribute("aria-selected", currentSide === "front" ? "true" : "false");
      if (backTabBtn) {
        backTabBtn.setAttribute("aria-selected", currentSide === "back" ? "true" : "false");
      }
      hudSideEl.textContent = currentSide === "back" ? "Back" : "Front";
    }
    function refreshHud(notifyParent = false) {
      if (!centeringEnabled) {
        hud.hidden = zoom <= 1.02;
        return;
      }
      const st = activeState;
      hudSideEl.textContent = currentSide === "back" ? "Back" : "Front";
      if (!st || !st.curLines || !st.slab) {
        hudGradeEl.textContent = "—";
        hudGradeEl.className = "psa-cf-psa-grade";
        hudLrEl.textContent = "L/R —";
        hudTbEl.textContent = "T/B —";
        hudNoteEl.hidden = true;
        toggleBtn.disabled = true;
        toggleBtn.textContent = showOverlayBySide[currentSide] !== false ? "Hide Guides" : "Show Guides";
        resetBtn.disabled = true;
        return;
      }
      const metrics = computeCenteringMetrics(st.curLines, st.slab, st.sideKey);
      hudGradeEl.textContent = metrics.gradeLabel;
      hudGradeEl.className = `psa-cf-psa-grade ${metrics.gradeCls}`;
      hudLrEl.textContent = `L/R ${metrics.lr[0].toFixed(1)} / ${metrics.lr[1].toFixed(1)}`;
      hudTbEl.textContent = `T/B ${metrics.tb[0].toFixed(1)} / ${metrics.tb[1].toFixed(1)}`;
      if (st.note && !st.adjusted) {
        hudNoteEl.textContent = st.note;
        hudNoteEl.hidden = false;
      } else {
        hudNoteEl.hidden = true;
      }
      toggleBtn.disabled = false;
      toggleBtn.textContent = st.showOverlay ? "Hide Guides" : "Show Guides";
      resetBtn.disabled = !st.adjusted;
      if (activeOverlay && activeOverlay.svg) {
        activeOverlay.svg.style.display = st.showOverlay ? "" : "none";
        if (activeOverlay.sync) activeOverlay.sync.syncAll();
      }
      if (!st.showOverlay) hideCenteringLoupe();
      const curData = sideData[st.sideKey];
      if (curData) {
        curData.lines = cloneCenteringLines(st.curLines);
        curData.metrics = metrics;
        curData.adjusted = Boolean(st.adjusted);
      }
      if (notifyParent && onMetricsChange) {
        onMetricsChange({
          sideKey: st.sideKey,
          data: curData,
          lines: cloneCenteringLines(st.curLines),
          metrics,
          adjusted: Boolean(st.adjusted)
        });
      }
    }
    function mountMediaLayout(svg = null, sync = null, state = null) {
      const ro = typeof ResizeObserver === "function" ? new ResizeObserver(fitMediaBox) : null;
      if (ro) {
        ro.observe(stage);
      }
      const vv = typeof window !== "undefined" && window.visualViewport ? window.visualViewport : null;
      const onLoad = () => {
        fitMediaBox();
        if (sync) sync.syncAll();
      };
      const onResize = () => fitMediaBox();
      imgEl.addEventListener("load", onLoad);
      window.addEventListener("resize", onResize, { passive: true });
      if (vv && typeof vv.addEventListener === "function") {
        vv.addEventListener("resize", onResize, { passive: true });
      }
      let rafId = 0;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => {
          fitMediaBox();
          if (sync) sync.syncAll();
        });
      }
      activeOverlay = { svg, sync, state, rafId, ro, vv, onLoad, onResize };
      fitMediaBox();
      refreshHud(false);
    }
    function mountInteractiveOverlay(data, srcForLoupe) {
      cleanupActiveOverlay();
      if (closed || !centeringEnabled || !data || !data.slab || !data.width || !data.height) return;
      const autoLines = cloneCenteringLines(data.initialLines || data.lines);
      const curLines = cloneCenteringLines(data.lines || data.initialLines);
      const resolvedSide = data.sideKey || currentSide;
      const state = {
        imgEl,
        src: srcForLoupe,
        sideKey: resolvedSide,
        showOverlay: showOverlayBySide[resolvedSide] !== false,
        adjusted: Boolean(data.adjusted),
        note: data.note || null,
        width: data.width,
        height: data.height,
        slab: data.slab,
        autoLines,
        curLines,
        ready: true,
        notify: () => refreshHud(true)
      };
      activeState = state;
      const svg = svgEl("svg", {
        class: "psa-cf-lb-svg psa-cf-cl-lb-svg",
        viewBox: `0 0 ${state.width} ${state.height}`,
        preserveAspectRatio: "none"
      });
      mediaWrap.appendChild(svg);
      const sync = populateDraggableSvgLines(svg, state, {
        inline: false,
        imgEl,
        getRect: () => getPaintedImgRect(imgEl),
        mountRoot: document.body
      });
      mountMediaLayout(svg, sync, state);
    }
    async function loadSide(side) {
      const targetSide = side === "back" && backUrl ? "back" : "front";
      const targetUrl = targetSide === "back" ? backUrl : frontUrl;
      currentSide = targetSide;
      resetZoom();
      updateTabSelection();
      cleanupActiveOverlay();
      refreshHud(false);
      if (!targetUrl) {
        mediaWrap.hidden = true;
        imgEl.hidden = true;
        statusEl.textContent = `No full-res ${targetSide} scan available for this cert.`;
        statusEl.hidden = false;
        return;
      }
      const myReq = ++reqSeq;
      const existingData = centeringEnabled ? sideData[targetSide] : null;
      mediaWrap.hidden = true;
      imgEl.hidden = true;
      imgEl.alt = `${title} (${targetSide})`;
      statusEl.textContent = !centeringEnabled || existingData ? `Loading full-res ${targetSide} scan…` : `Analyzing ${targetSide} centering…`;
      statusEl.hidden = false;
      try {
        let data = existingData;
        let displaySrc = sideBlobUrls[targetSide];
        if (!centeringEnabled) {
          if (!displaySrc) {
            try {
              const fetched = await fetchImage(targetUrl);
              if (closed || myReq !== reqSeq) return;
              if (fetched && fetched.buf) {
                const blobUrl = createBlobUrl(fetched.buf);
                if (blobUrl) {
                  sideBlobUrls[targetSide] = blobUrl;
                  displaySrc = blobUrl;
                }
              }
            } catch {
            }
          }
          if (closed || myReq !== reqSeq) return;
          const finalSrc2 = displaySrc || targetUrl;
          imgEl.src = finalSrc2;
          imgEl.hidden = false;
          mediaWrap.hidden = false;
          statusEl.hidden = true;
          mountMediaLayout(null, null, null);
          return;
        }
        if (!data) {
          const res = await analyzeUrl(targetUrl, targetSide, { returnBlobUrl: true, fetchImage });
          if (closed || myReq !== reqSeq) {
            if (res && res.blobUrl) revokeBlobUrl(res.blobUrl);
            return;
          }
          if (!res || !res.ok) {
            statusEl.textContent = `Could not analyze ${targetSide} scan.`;
            statusEl.hidden = false;
            return;
          }
          const { blobUrl, ...summary } = res;
          sideData[targetSide] = summary;
          data = summary;
          if (blobUrl) {
            if (sideBlobUrls[targetSide]) revokeBlobUrl(sideBlobUrls[targetSide]);
            sideBlobUrls[targetSide] = blobUrl;
            displaySrc = blobUrl;
          }
          if (onMetricsChange) {
            onMetricsChange({
              sideKey: targetSide,
              data: summary,
              lines: cloneCenteringLines(summary.lines),
              metrics: summary.metrics,
              adjusted: Boolean(summary.adjusted)
            });
          }
        } else if (!displaySrc) {
          try {
            const fetched = await fetchImage(data.url || targetUrl);
            if (closed || myReq !== reqSeq) return;
            if (fetched && fetched.buf) {
              const blobUrl = createBlobUrl(fetched.buf);
              if (blobUrl) {
                sideBlobUrls[targetSide] = blobUrl;
                displaySrc = blobUrl;
              }
            }
          } catch {
          }
        }
        if (closed || myReq !== reqSeq) return;
        const finalSrc = displaySrc || data && data.url || targetUrl;
        imgEl.src = finalSrc;
        imgEl.hidden = false;
        mediaWrap.hidden = false;
        statusEl.hidden = true;
        mountInteractiveOverlay(data, finalSrc);
      } catch {
        if (closed || myReq !== reqSeq) return;
        statusEl.textContent = `Could not load ${targetSide} scan.`;
        statusEl.hidden = false;
      }
    }
    function switchSide(side) {
      if (closed) return Promise.resolve();
      if (side === "back" && !backUrl) return Promise.resolve();
      if (side === currentSide && (activeState || activeOverlay)) return Promise.resolve();
      return loadSide(side);
    }
    const onStageTouchStart = (e) => {
      if (closed || !e || !e.touches || mediaWrap.hidden) return;
      if (e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        pinchState = {
          startDist: Math.max(10, dist),
          startZoom: zoom,
          startTx: tx,
          startTy: ty,
          startMidX: midX,
          startMidY: midY
        };
        panState = null;
        lastTapAt = 0;
        lastGestureAt = Date.now();
        hideCenteringLoupe();
        return;
      }
      if (e.touches.length === 1) {
        if (isLineDragging() || isLineTarget(e.target)) return;
        const t = e.touches[0];
        const now = Date.now();
        if (now - lastTapAt < 300 && Math.hypot(t.clientX - lastTapX, t.clientY - lastTapY) < 28) {
          if (e.cancelable) e.preventDefault();
          lastTapAt = 0;
          lastGestureAt = now;
          if (zoom > 1.05) resetZoom();
          else zoomAroundPoint(DOUBLE_TAP_ZOOM, t.clientX, t.clientY);
          return;
        }
        lastTapAt = now;
        lastTapX = t.clientX;
        lastTapY = t.clientY;
        if (zoom > 1.02) {
          panState = {
            kind: "touch",
            startX: t.clientX,
            startY: t.clientY,
            startTx: tx,
            startTy: ty,
            moved: false
          };
        }
      }
    };
    const onStageTouchMove = (e) => {
      if (closed || !e || !e.touches) return;
      if (e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
        const midX = (t0.clientX + t1.clientX) / 2;
        const midY = (t0.clientY + t1.clientY) / 2;
        if (!pinchState) {
          pinchState = {
            startDist: Math.max(10, dist),
            startZoom: zoom,
            startTx: tx,
            startTy: ty,
            startMidX: midX,
            startMidY: midY
          };
        }
        const nextZoom = clampZoomVal(pinchState.startZoom * (dist / pinchState.startDist));
        const { cx, cy } = getStageCenter();
        const ratio = nextZoom / (pinchState.startZoom || 1);
        const startDx = pinchState.startMidX - cx;
        const startDy = pinchState.startMidY - cy;
        tx = midX - cx - (startDx - pinchState.startTx) * ratio;
        ty = midY - cy - (startDy - pinchState.startTy) * ratio;
        zoom = nextZoom;
        lastGestureAt = Date.now();
        applyTransform();
        return;
      }
      if (panState && panState.kind === "touch" && e.touches.length === 1 && !isLineDragging()) {
        if (e.cancelable) e.preventDefault();
        const t = e.touches[0];
        const dx = t.clientX - panState.startX;
        const dy = t.clientY - panState.startY;
        if (Math.hypot(dx, dy) > 3) panState.moved = true;
        tx = panState.startTx + dx;
        ty = panState.startTy + dy;
        lastGestureAt = Date.now();
        applyTransform();
      }
    };
    const onStageTouchEnd = (e) => {
      const remaining = e && e.touches ? e.touches.length : 0;
      if (pinchState && remaining < 2) {
        pinchState = null;
        lastGestureAt = Date.now();
        if (remaining === 1 && zoom > 1.02 && !isLineDragging()) {
          const t = e.touches[0];
          panState = { kind: "touch", startX: t.clientX, startY: t.clientY, startTx: tx, startTy: ty, moved: true };
        } else {
          panState = null;
        }
        applyTransform();
      } else if (remaining === 0 && panState && panState.kind === "touch") {
        if (panState.moved) lastGestureAt = Date.now();
        panState = null;
        applyTransform();
      }
    };
    const onStageGesture = (e) => {
      if (e && e.cancelable) e.preventDefault();
    };
    const onStageWheel = (e) => {
      if (closed || mediaWrap.hidden) return;
      if (e.cancelable) e.preventDefault();
      const factor = Math.exp(-e.deltaY * 25e-4);
      zoomAroundPoint(zoom * factor, e.clientX, e.clientY);
    };
    const onMousePanMove = (e) => {
      if (!panState || panState.kind !== "mouse") return;
      if (isLineDragging()) {
        panState = null;
        window.removeEventListener("pointermove", onMousePanMove, true);
        window.removeEventListener("pointerup", onMousePanEnd, true);
        window.removeEventListener("pointercancel", onMousePanEnd, true);
        applyTransform();
        return;
      }
      const dx = e.clientX - panState.startX;
      const dy = e.clientY - panState.startY;
      if (Math.hypot(dx, dy) > 3) panState.moved = true;
      tx = panState.startTx + dx;
      ty = panState.startTy + dy;
      lastGestureAt = Date.now();
      applyTransform();
    };
    const onMousePanEnd = () => {
      if (panState && panState.kind === "mouse" && panState.moved) {
        lastGestureAt = Date.now();
      }
      panState = null;
      window.removeEventListener("pointermove", onMousePanMove, true);
      window.removeEventListener("pointerup", onMousePanEnd, true);
      window.removeEventListener("pointercancel", onMousePanEnd, true);
      applyTransform();
    };
    const onStagePointerDown = (e) => {
      if (closed || !e || e.pointerType === "touch" || e.button && e.button !== 0) return;
      if (zoom <= 1.02 || isLineDragging() || isLineTarget(e.target)) return;
      if (e.cancelable) e.preventDefault();
      panState = {
        kind: "mouse",
        startX: e.clientX,
        startY: e.clientY,
        startTx: tx,
        startTy: ty,
        moved: false
      };
      window.addEventListener("pointermove", onMousePanMove, true);
      window.addEventListener("pointerup", onMousePanEnd, true);
      window.addEventListener("pointercancel", onMousePanEnd, true);
    };
    stage.addEventListener("touchstart", onStageTouchStart, { passive: false });
    stage.addEventListener("touchmove", onStageTouchMove, { passive: false });
    stage.addEventListener("touchend", onStageTouchEnd);
    stage.addEventListener("touchcancel", onStageTouchEnd);
    stage.addEventListener("gesturestart", onStageGesture, { passive: false });
    stage.addEventListener("gesturechange", onStageGesture, { passive: false });
    stage.addEventListener("wheel", onStageWheel, { passive: false });
    stage.addEventListener("pointerdown", onStagePointerDown);
    frontTabBtn.addEventListener("click", () => switchSide("front"));
    if (backTabBtn) {
      backTabBtn.addEventListener("click", () => switchSide("back"));
    }
    zoomResetBtn.addEventListener("click", (e) => {
      if (e && typeof e.stopPropagation === "function") e.stopPropagation();
      resetZoom();
    });
    toggleBtn.addEventListener("click", (e) => {
      if (e && typeof e.stopPropagation === "function") e.stopPropagation();
      if (!activeState) return;
      activeState.showOverlay = !activeState.showOverlay;
      showOverlayBySide[activeState.sideKey || currentSide] = activeState.showOverlay;
      refreshHud(false);
    });
    resetBtn.addEventListener("click", (e) => {
      if (e && typeof e.stopPropagation === "function") e.stopPropagation();
      if (!activeState) return;
      resetCenteringLines(activeState);
      refreshHud(true);
    });
    const onBackdropClick = (e) => {
      if (Date.now() - lastGestureAt < 250) return;
      if (e && (e.target === modal || e.target === stage)) {
        close();
      }
    };
    modal.addEventListener("click", onBackdropClick);
    closeBtn.addEventListener("click", () => close());
    const onKeyDown = (e) => {
      if (e && e.key === "Escape") {
        if (typeof e.preventDefault === "function") e.preventDefault();
        if (typeof e.stopPropagation === "function") e.stopPropagation();
        close();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    function close() {
      if (closed) return;
      closed = true;
      reqSeq++;
      stage.removeEventListener("touchstart", onStageTouchStart);
      stage.removeEventListener("touchmove", onStageTouchMove);
      stage.removeEventListener("touchend", onStageTouchEnd);
      stage.removeEventListener("touchcancel", onStageTouchEnd);
      stage.removeEventListener("gesturestart", onStageGesture);
      stage.removeEventListener("gesturechange", onStageGesture);
      stage.removeEventListener("wheel", onStageWheel);
      stage.removeEventListener("pointerdown", onStagePointerDown);
      window.removeEventListener("pointermove", onMousePanMove, true);
      window.removeEventListener("pointerup", onMousePanEnd, true);
      window.removeEventListener("pointercancel", onMousePanEnd, true);
      window.removeEventListener("keydown", onKeyDown, true);
      modal.removeEventListener("click", onBackdropClick);
      cleanupActiveOverlay();
      if (sideBlobUrls.front) {
        revokeBlobUrl(sideBlobUrls.front);
        sideBlobUrls.front = null;
      }
      if (sideBlobUrls.back) {
        revokeBlobUrl(sideBlobUrls.back);
        sideBlobUrls.back = null;
      }
      if (modal.parentNode) modal.remove();
      if (activeInspector === handle) activeInspector = null;
      if (onClose) onClose();
    }
    (document.body || document.documentElement).appendChild(modal);
    const handle = {
      modal,
      close,
      switchSide,
      resetZoom,
      getState: () => ({
        closed,
        centeringEnabled,
        side: currentSide,
        showOverlay: centeringEnabled ? activeState ? activeState.showOverlay : showOverlayBySide[currentSide] : false,
        adjusted: activeState ? Boolean(activeState.adjusted) : false,
        zoom,
        tx,
        ty,
        front: sideData.front,
        back: sideData.back,
        metrics: activeState && activeState.curLines && activeState.slab ? computeCenteringMetrics(activeState.curLines, activeState.slab, activeState.sideKey) : null
      })
    };
    activeInspector = handle;
    loadSide(currentSide);
    return handle;
  }

  // src/scanner/overlay.js
  var WORKSPACE_HOST_ID = "psa-cf-cl-scanner-workspace";
  var CAMERA_CONSTRAINTS_LADDER = [
    { video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false },
    { video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
    { video: { facingMode: { ideal: "environment" } }, audio: false },
    { video: true, audio: false }
  ];
  var LOOKUP_CONCURRENCY = 3;
  function makeIcon(paths, size = 18) {
    return svgEl(
      "svg",
      {
        viewBox: "0 0 24 24",
        width: String(size),
        height: String(size),
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true"
      },
      ...paths.map(([tag, attrs]) => svgEl(tag, attrs))
    );
  }
  function makeScanBarcodeIcon(size = 18) {
    return makeIcon([
      ["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }],
      ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }],
      ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }],
      ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }],
      ["path", { d: "M8 7v10" }],
      ["path", { d: "M12 7v10" }],
      ["path", { d: "M16 7v10" }]
    ], size);
  }
  function makeCameraIcon() {
    return makeIcon([
      ["path", { d: "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" }],
      ["circle", { cx: "12", cy: "13", r: "3" }]
    ], 16);
  }
  function makeStopIcon() {
    return makeIcon([
      ["rect", { x: "6", y: "6", width: "12", height: "12", rx: "2" }]
    ], 15);
  }
  function makeSaveIcon() {
    return makeIcon([
      ["path", { d: "M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" }],
      ["path", { d: "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7" }],
      ["path", { d: "M7 3v4a1 1 0 0 0 1 1h7" }]
    ], 15);
  }
  function makeDownloadIcon() {
    return makeIcon([
      ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
      ["polyline", { points: "7 10 12 15 17 10" }],
      ["line", { x1: "12", x2: "12", y1: "15", y2: "3" }]
    ], 15);
  }
  function makeExternalIcon() {
    return makeIcon([
      ["path", { d: "M15 3h6v6" }],
      ["path", { d: "M10 14 21 3" }],
      ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }]
    ], 14);
  }
  function makeChevronIcon() {
    return makeIcon([
      ["polyline", { points: "6 9 12 15 18 9" }]
    ], 16);
  }
  function makeCloseIcon(size = 16) {
    return makeIcon([
      ["path", { d: "M18 6 6 18" }],
      ["path", { d: "m6 6 12 12" }]
    ], size);
  }
  function makeFlashlightIcon() {
    return makeIcon([
      ["path", { d: "M18 6c0 2-2 2-2 4v10a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V10c0-2-2-2-2-4V2h12z" }],
      ["line", { x1: "6", x2: "18", y1: "6", y2: "6" }],
      ["line", { x1: "12", x2: "12", y1: "12", y2: "12" }]
    ], 15);
  }
  function makeSettingsIcon() {
    return makeIcon([
      ["path", { d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" }],
      ["circle", { cx: "12", cy: "12", r: "3" }]
    ], 15);
  }
  var SCANNER_SETTINGS_KEY = "psa_cf_cl_scanner_settings_v1";
  var DEFAULT_PSA_GRADES = [10, 9, 8];
  function normalizeScannerSettings(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const rawGrades = Array.isArray(src.psaGrades) ? src.psaGrades : DEFAULT_PSA_GRADES;
    const unique = /* @__PURE__ */ new Set();
    for (const g of rawGrades) {
      const n = Number(g);
      if (Number.isInteger(n) && n >= 1 && n <= 10) unique.add(n);
    }
    return {
      psaGrades: [...unique].sort((a, b) => b - a),
      showBackFirst: Boolean(src.showBackFirst),
      centeringEnabled: src.centeringEnabled == null ? true : Boolean(src.centeringEnabled)
    };
  }
  var SCANNER_ITEMS_KEY = "psa_cf_cl_scanner_items_v1";
  function serializeGradeList(list) {
    if (!Array.isArray(list)) return [];
    const out = [];
    for (const g of list) {
      if (!g || typeof g !== "object") continue;
      out.push({
        grade: g.grade != null ? g.grade : null,
        label: g.label != null ? g.label : null,
        rank: g.rank != null ? g.rank : null,
        clValue: g.clValue != null ? g.clValue : null,
        lastSold: g.lastSold != null ? g.lastSold : null,
        lastSoldDate: g.lastSoldDate != null ? g.lastSoldDate : null,
        pop: g.pop != null ? g.pop : null
      });
    }
    return out;
  }
  function serializeCenteringSide(side) {
    if (!side || typeof side !== "object") return null;
    return {
      slab: side.slab || null,
      initialLines: side.initialLines || null,
      lines: side.lines || null,
      metrics: side.metrics || null,
      adjusted: Boolean(side.adjusted),
      note: side.note || null,
      width: Number.isFinite(Number(side.width)) ? Number(side.width) : null,
      height: Number.isFinite(Number(side.height)) ? Number(side.height) : null
    };
  }
  function serializeItemDetails(d) {
    if (!d || typeof d !== "object") return null;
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
      error: d.error != null ? d.error : null
    };
  }
  function serializeCachedScannerItem(item) {
    if (!item || !item.grader || !item.cert) return null;
    const grader = String(item.grader).trim().toUpperCase();
    const cert = String(item.cert).trim();
    if (!grader || !cert) return null;
    const key = item.key ? String(item.key) : `${grader}:${cert}`;
    const ctr = item.centering && typeof item.centering === "object" ? item.centering : null;
    const ctrStatus = ctr ? ctr.status === "pending" ? "none" : ctr.status || "none" : null;
    return {
      key,
      grader,
      cert,
      importable: Boolean(item.importable),
      clGrader: item.clGrader != null ? item.clGrader : null,
      certUrl: item.certUrl != null ? item.certUrl : null,
      format: item.format != null ? item.format : null,
      source: item.source != null ? item.source : null,
      status: item.status || (item.importable ? "loading" : "unsupported"),
      details: serializeItemDetails(item.details),
      ...ctr ? {
        centering: {
          status: ctrStatus,
          front: serializeCenteringSide(ctr.front),
          back: serializeCenteringSide(ctr.back)
        }
      } : {}
    };
  }
  function normalizeRestoredItem(raw) {
    if (!raw || !raw.grader || !raw.cert) return null;
    const grader = String(raw.grader).trim().toUpperCase();
    const cert = String(raw.cert).trim();
    if (!grader || !cert) return null;
    const key = `${grader}:${cert}`;
    const support = checkCardLadderSupport(grader, cert);
    const importable = raw.importable !== void 0 ? Boolean(raw.importable) : support.ok;
    const details = serializeItemDetails(raw.details);
    const rawStatus = typeof raw.status === "string" ? raw.status : importable ? "loading" : "unsupported";
    const status2 = importable && (rawStatus === "pending" || rawStatus === "loading" || !details) ? "loading" : importable ? rawStatus : "unsupported";
    const ctr = raw.centering && typeof raw.centering === "object" ? {
      status: raw.centering.status === "pending" ? "none" : raw.centering.status || "none",
      front: serializeCenteringSide(raw.centering.front),
      back: serializeCenteringSide(raw.centering.back)
    } : null;
    return {
      key,
      grader,
      cert,
      importable,
      clGrader: raw.clGrader != null ? raw.clGrader : support.clGrader,
      certUrl: raw.certUrl != null ? raw.certUrl : null,
      format: raw.format != null ? raw.format : null,
      source: raw.source != null ? raw.source : null,
      status: status2,
      details,
      ...ctr ? { centering: ctr } : {}
    };
  }
  function loadCachedScannerItems() {
    try {
      if (typeof localStorage === "undefined" || typeof localStorage.getItem !== "function") return [];
      const raw = localStorage.getItem(SCANNER_ITEMS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.map(normalizeRestoredItem).filter(Boolean);
    } catch {
      return [];
    }
  }
  function saveCachedScannerItems(items) {
    const list = Array.isArray(items) ? items.map(serializeCachedScannerItem).filter(Boolean) : [];
    try {
      if (typeof localStorage === "undefined") return;
      if (list.length === 0) {
        if (typeof localStorage.removeItem === "function") {
          localStorage.removeItem(SCANNER_ITEMS_KEY);
        } else if (typeof localStorage.setItem === "function") {
          localStorage.setItem(SCANNER_ITEMS_KEY, "[]");
        }
        return;
      }
      if (typeof localStorage.setItem === "function") {
        localStorage.setItem(SCANNER_ITEMS_KEY, JSON.stringify(list));
      }
    } catch {
    }
  }
  function checkCardLadderSupport(grader, cert) {
    const clGrader = cardLadderCertGrader(grader);
    if (!clGrader) return { ok: false, clGrader: null };
    return { ok: isValidCardLadderCert(clGrader, String(cert || "").trim()), clGrader };
  }
  function formatCurrency(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return "—";
    const hasCents = n < 100 && Math.abs(n - Math.round(n)) >= 5e-3;
    const fixed = hasCents ? n.toFixed(2) : String(Math.round(n));
    const [intPart, decPart] = fixed.split(".");
    const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return decPart ? `$${withCommas}.${decPart}` : `$${withCommas}`;
  }
  function formatPop(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return "—";
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }
  function formatPercent(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return "—";
    const pct = n <= 1 ? n * 100 : n;
    return `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  }
  var SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function formatShortDate(val) {
    if (val == null || val === "") return "—";
    if (typeof val === "string") {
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
    const dt = val instanceof Date ? val : typeof val === "number" ? new Date(val < 1e11 ? val * 1e3 : val) : new Date(val);
    if (Number.isNaN(dt.getTime())) return "—";
    return `${SHORT_MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${dt.getUTCFullYear()}`;
  }
  function gradeColorTier(grade, gradeLabel = "") {
    const raw = String(gradeLabel || grade || "").trim();
    const m = raw.match(/^(?:g|psa|bgs|cgc|sgc|tag|ace)?\s*(\d+)(?:\.\d+)?\b/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 1 && n <= 10) return String(n);
    }
    return "other";
  }
  async function acquireCameraStream(getUserMediaFn) {
    let lastErr = null;
    for (const constraints of CAMERA_CONSTRAINTS_LADDER) {
      try {
        return await getUserMediaFn(constraints);
      } catch (err) {
        lastErr = err;
        if (err && (err.name === "NotAllowedError" || err.name === "SecurityError")) {
          throw err;
        }
      }
    }
    throw lastErr || new Error("Camera unavailable");
  }
  function triggerCsvDownload(csvText, filename = "cardladder-scanned-slabs.csv") {
    if (typeof Blob !== "function" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
      throw new Error("CSV download is not supported in this browser.");
    }
    const blob = new Blob([csvText], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = el("a", { href: url, download: filename });
    link.style.display = "none";
    (document.body || document.documentElement).appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch {
        }
      }, 1e3);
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
    return g && typeof g.certUrl === "function" ? g.certUrl(cert) : null;
  }
  function createScannerWorkspace(options = {}) {
    const mountContainer = options.mountContainer || typeof document !== "undefined" && (document.getElementById("content") || document.body || document.documentElement);
    const allowedGraders = options.allowedGraders || ALL_SCANNER_GRADERS;
    const onSaveToCollection = typeof options.onSaveToCollection === "function" ? options.onSaveToCollection : null;
    const onExportCsv = typeof options.onExportCsv === "function" ? options.onExportCsv : null;
    const onClose = typeof options.onClose === "function" ? options.onClose : null;
    const onItemsChange = typeof options.onItemsChange === "function" ? options.onItemsChange : null;
    const lookupSlabFn = options.lookupSlab || lookupCardLadderSlab;
    const analyzeCenteringFn = options.analyzeCentering || analyzePsaCenteringUrl;
    const openCenteringLightboxFn = options.openCenteringLightbox || openCenteringLightbox;
    const bridge = options.bridge || createMultiSlabWorkerBridge();
    const getUserMediaFn = options.getUserMedia !== void 0 ? options.getUserMedia : typeof navigator !== "undefined" && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function" ? (c) => navigator.mediaDevices.getUserMedia(c) : null;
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
    const expandedKeys = /* @__PURE__ */ new Set();
    let scannerSettings = loadScannerSettings();
    function loadScannerSettings() {
      if (typeof options.loadSettings === "function") {
        try {
          return normalizeScannerSettings(options.loadSettings());
        } catch {
          return normalizeScannerSettings(null);
        }
      }
      try {
        if (typeof localStorage !== "undefined" && typeof localStorage.getItem === "function") {
          const raw = localStorage.getItem(SCANNER_SETTINGS_KEY);
          return normalizeScannerSettings(raw ? JSON.parse(raw) : null);
        }
      } catch {
      }
      return normalizeScannerSettings(null);
    }
    function persistScannerSettings() {
      const snapshot = {
        psaGrades: [...scannerSettings.psaGrades],
        showBackFirst: Boolean(scannerSettings.showBackFirst),
        centeringEnabled: Boolean(scannerSettings.centeringEnabled)
      };
      if (typeof options.saveSettings === "function") {
        try {
          options.saveSettings(snapshot);
        } catch {
        }
        return;
      }
      try {
        if (typeof localStorage !== "undefined" && typeof localStorage.setItem === "function") {
          localStorage.setItem(SCANNER_SETTINGS_KEY, JSON.stringify(snapshot));
        }
      } catch {
      }
    }
    function matchPsaGradeNumber(entry) {
      if (!entry) return null;
      if (Number.isInteger(entry.rank) && entry.rank >= 1 && entry.rank <= 10) return entry.rank;
      const raw = String(entry.grade || entry.label || "").trim();
      const m = raw.match(/^(?:g)?(\d+)$/i);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n >= 1 && n <= 10) return n;
      }
      return null;
    }
    function selectRowGradeChips(item, d) {
      if (!d) return [];
      const isPsa = String(d.clGrader || item.clGrader || item.grader || "").toLowerCase() === "psa";
      if (isPsa && Array.isArray(d.allGrades) && d.allGrades.length) {
        const selectedSet = new Set(scannerSettings.psaGrades);
        const scannedNorm = String(d.grade || "").trim().toLowerCase();
        const picked = [];
        const seen = /* @__PURE__ */ new Set();
        const addEntry = (entry) => {
          if (!entry) return;
          const key = String(entry.grade || entry.label || "").toLowerCase();
          if (!key || seen.has(key)) return;
          seen.add(key);
          picked.push(entry);
        };
        for (const g of d.allGrades) {
          const num = matchPsaGradeNumber(g);
          if (num != null && selectedSet.has(num)) addEntry(g);
        }
        const scannedEntry = scannedNorm ? d.allGrades.find((g) => String(g.grade || "").trim().toLowerCase() === scannedNorm) : null;
        if (scannedEntry) {
          addEntry(scannedEntry);
        } else if (d.clValue != null) {
          const rankMatch = String(d.gradeLabel || d.grade || "").match(/(\d+(?:\.\d+)?)/);
          const rank = rankMatch ? parseFloat(rankMatch[1]) : 0;
          addEntry({
            grade: d.grade || "",
            label: d.gradeLabel || item.grader,
            rank: Number.isFinite(rank) ? rank : 0,
            clValue: d.clValue,
            lastSold: d.lastSold
          });
        }
        picked.sort((a, b) => (Number(b.rank) || matchPsaGradeNumber(b) || 0) - (Number(a.rank) || matchPsaGradeNumber(a) || 0));
        return picked;
      }
      if (Array.isArray(d.keyGrades) && d.keyGrades.length) return d.keyGrades;
      if (d.clValue != null) {
        return [{ grade: d.grade || "", label: d.gradeLabel || item.grader, clValue: d.clValue, lastSold: d.lastSold }];
      }
      return [];
    }
    function loadCachedItems() {
      if (typeof options.loadCachedItems === "function") {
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
      if (typeof options.saveCachedItems === "function") {
        try {
          options.saveCachedItems(snapshot);
        } catch {
        }
        return;
      }
      saveCachedScannerItems(snapshot);
    }
    const itemsByKey = /* @__PURE__ */ new Map();
    const seedItems = Array.isArray(options.initialItems) && options.initialItems.length > 0 ? options.initialItems.map(normalizeRestoredItem).filter(Boolean) : loadCachedItems();
    for (let i = seedItems.length - 1; i >= 0; i--) {
      const item = seedItems[i];
      if (!item || !item.key) continue;
      if (!itemsByKey.has(item.key)) {
        itemsByKey.set(item.key, item);
      }
    }
    const host = el("div", { id: WORKSPACE_HOST_ID });
    host.style.display = "block";
    host.style.width = "100%";
    host.style.minWidth = "0";
    host.style.flex = "1 0 100%";
    host.style.boxSizing = "border-box";
    const shadow = host.attachShadow({ mode: "open" });
    const styleNode = el("style", {}, SCANNER_WORKSPACE_CSS);
    const statusPill = el("span", { className: "ws-status-pill" }, cameraActive ? "Camera Live" : "Camera Paused");
    const torchBtn = el("button", {
      type: "button",
      className: "ws-btn ws-btn-torch",
      hidden: true,
      "aria-pressed": "false",
      "aria-label": "Turn flashlight on",
      title: "Toggle camera flashlight"
    }, makeFlashlightIcon(), "Torch");
    const stopCameraBtn = el("button", {
      type: "button",
      className: "ws-btn ws-btn-stop",
      "aria-label": "Stop camera and review scanned cards"
    }, makeStopIcon(), "Stop Camera");
    const resumeCameraBtn = el("button", {
      type: "button",
      className: "ws-btn ws-btn-primary",
      hidden: true,
      "aria-label": "Resume live camera scanning"
    }, makeCameraIcon(), "Resume Scanning");
    const settingsBtn = el("button", {
      type: "button",
      className: "ws-btn ws-btn-settings",
      "aria-expanded": "false",
      "aria-label": "Scanner settings",
      title: "Settings"
    }, makeSettingsIcon());
    const header = el(
      "div",
      { className: "ws-header" },
      el(
        "div",
        { className: "ws-title-wrap" },
        makeScanBarcodeIcon(22),
        el("h1", { className: "ws-title" }, "Scan Slabs"),
        statusPill
      ),
      el("div", { className: "ws-header-actions" }, torchBtn, stopCameraBtn, resumeCameraBtn, settingsBtn)
    );
    const gradeToggleBtns = /* @__PURE__ */ new Map();
    const gradeBtnList = [];
    for (const g of [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) {
      const btn = el("button", {
        type: "button",
        className: "ws-settings-grade-btn",
        dataset: { grade: String(g), gradeTier: String(g) },
        "aria-pressed": "false"
      }, String(g));
      btn.addEventListener("click", () => {
        const nextSet = new Set(scannerSettings.psaGrades);
        if (nextSet.has(g)) nextSet.delete(g);
        else nextSet.add(g);
        scannerSettings = {
          ...scannerSettings,
          psaGrades: [...nextSet].sort((a, b) => b - a)
        };
        persistScannerSettings();
        syncSettingsPanelUi();
        renderList();
      });
      gradeToggleBtns.set(g, btn);
      gradeBtnList.push(btn);
    }
    const showBackFirstBtn = el("button", {
      type: "button",
      className: "ws-settings-switch",
      role: "switch",
      dataset: { setting: "showBackFirst" },
      "aria-checked": "false",
      "aria-label": "Show back first",
      title: "Opens full-res card view on the back scan when available"
    });
    showBackFirstBtn.addEventListener("click", () => {
      scannerSettings = {
        ...scannerSettings,
        showBackFirst: !scannerSettings.showBackFirst
      };
      persistScannerSettings();
      syncSettingsPanelUi();
    });
    const centeringEnabledBtn = el("button", {
      type: "button",
      className: "ws-settings-switch",
      role: "switch",
      dataset: { setting: "centeringEnabled" },
      "aria-checked": "true",
      "aria-label": "PSA centering",
      title: "Measure centering scores and show draggable guides"
    });
    centeringEnabledBtn.addEventListener("click", () => {
      const nextEnabled = !scannerSettings.centeringEnabled;
      scannerSettings = {
        ...scannerSettings,
        centeringEnabled: nextEnabled
      };
      persistScannerSettings();
      syncSettingsPanelUi();
      if (!nextEnabled) {
        centeringQueue.length = 0;
        for (const item of itemsByKey.values()) {
          if (item.centering && item.centering.status === "pending") {
            item.centering = {
              status: "none",
              front: item.centering.front || null,
              back: item.centering.back || null
            };
          }
        }
        renderList();
      } else {
        for (const item of itemsByKey.values()) {
          if (canInspectCentering(item) && (!item.centering || item.centering.status !== "ready" || !item.centering.front)) {
            enqueueCenteringForItem(item);
          }
        }
        renderList();
      }
    });
    const settingsPanel = el(
      "div",
      { className: "ws-settings-panel", hidden: true },
      el("div", { className: "ws-settings-title" }, "PSA Grade Values"),
      el("div", { className: "ws-settings-grades" }, ...gradeBtnList),
      el(
        "div",
        { className: "ws-settings-row" },
        el(
          "div",
          { className: "ws-settings-row-text" },
          el("span", { className: "ws-settings-row-label" }, "Show back first"),
          el("span", { className: "ws-settings-row-hint" }, "Opens full-res card view on the back scan when available")
        ),
        showBackFirstBtn
      ),
      el(
        "div",
        { className: "ws-settings-row" },
        el(
          "div",
          { className: "ws-settings-row-text" },
          el("span", { className: "ws-settings-row-label" }, "PSA centering"),
          el("span", { className: "ws-settings-row-hint" }, "Measure centering scores and show draggable guides")
        ),
        centeringEnabledBtn
      )
    );
    function syncSettingsPanelUi() {
      const selected = new Set(scannerSettings.psaGrades);
      for (const [g, btn] of gradeToggleBtns.entries()) {
        const on = selected.has(g);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        if (on) btn.setAttribute("data-active", "true");
        else btn.removeAttribute("data-active");
      }
      const backFirstOn = Boolean(scannerSettings.showBackFirst);
      showBackFirstBtn.setAttribute("aria-checked", backFirstOn ? "true" : "false");
      if (backFirstOn) showBackFirstBtn.setAttribute("data-active", "true");
      else showBackFirstBtn.removeAttribute("data-active");
      const centeringOn = Boolean(scannerSettings.centeringEnabled);
      centeringEnabledBtn.setAttribute("aria-checked", centeringOn ? "true" : "false");
      if (centeringOn) centeringEnabledBtn.setAttribute("data-active", "true");
      else centeringEnabledBtn.removeAttribute("data-active");
    }
    syncSettingsPanelUi();
    let settingsOpen = false;
    settingsBtn.addEventListener("click", () => {
      settingsOpen = !settingsOpen;
      settingsPanel.hidden = !settingsOpen;
      settingsBtn.setAttribute("aria-expanded", settingsOpen ? "true" : "false");
      if (settingsOpen) settingsBtn.setAttribute("data-active", "true");
      else settingsBtn.removeAttribute("data-active");
    });
    const videoEl = el("video", { className: "ws-video", playsinline: "", muted: "", autoplay: "" });
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.autoplay = true;
    const reticleBox = el(
      "div",
      { className: "ws-reticle-box" },
      el("span", { className: "ws-reticle-corner", dataset: { pos: "tl" } }),
      el("span", { className: "ws-reticle-corner", dataset: { pos: "tr" } }),
      el("span", { className: "ws-reticle-corner", dataset: { pos: "bl" } }),
      el("span", { className: "ws-reticle-corner", dataset: { pos: "br" } }),
      el("span", { className: "ws-reticle-label" }, "Center barcode here")
    );
    const reticleLayer = el(
      "div",
      { className: "ws-reticle-layer", hidden: true, "aria-hidden": "true" },
      reticleBox
    );
    const hintPill = el("div", { className: "ws-hint" }, "Starting camera…");
    const zoomPill = el("button", {
      type: "button",
      className: "ws-zoom-pill",
      hidden: true,
      "aria-label": "Camera zoom 1×. Tap to cycle zoom presets.",
      title: "Tap to cycle zoom (or pinch viewfinder)"
    }, "1×");
    const fallbackBox = el(
      "div",
      { className: "ws-fallback", hidden: true },
      makeCameraIcon(),
      el("div", { className: "ws-fallback-title" }, "Live camera unavailable"),
      el("div", { className: "ws-fallback-sub" }, "Check browser camera permissions to scan slabs with your live camera.")
    );
    const stage = el("div", { className: "ws-stage" }, videoEl, reticleLayer, hintPill, zoomPill, fallbackBox);
    const scannerCard = el("div", { className: "ws-scanner-card" }, stage);
    let currentTargetRoi = LIVE_TARGET_ROI;
    function applyReticleRoi(roi) {
      currentTargetRoi = roi || LIVE_TARGET_ROI;
      reticleBox.style.left = `${currentTargetRoi.x * 100}%`;
      reticleBox.style.top = `${currentTargetRoi.y * 100}%`;
      reticleBox.style.width = `${currentTargetRoi.w * 100}%`;
      reticleBox.style.height = `${currentTargetRoi.h * 100}%`;
    }
    function isViewportPortrait() {
      return typeof window !== "undefined" && Number(window.innerWidth) > 0 && Number(window.innerHeight) > Number(window.innerWidth);
    }
    const isPortraitViewport = isViewportPortrait();
    const defaultAspectRatio = isPortraitViewport ? 3 / 4 : 4 / 3;
    function applyStageAspectRatio(ratio, ratioStr, vw, vh) {
      const clampedRatio = Math.max(0.45, Math.min(2.2, ratio));
      lastAspectRatio = clampedRatio;
      stage.style.setProperty("--ws-aspect", clampedRatio.toFixed(6));
      stage.style.aspectRatio = clampedRatio === ratio ? ratioStr : clampedRatio.toFixed(6);
      stage.setAttribute("data-orientation", clampedRatio < 1 ? "portrait" : "landscape");
      const useExactDims = vw && vh && clampedRatio === ratio;
      applyReticleRoi(useExactDims ? getLiveTargetRoi(vw, vh) : getLiveTargetRoi(clampedRatio, 1));
    }
    function syncVideoAspectRatio() {
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      if (!vw || !vh) return;
      const ratio = vw / vh;
      const clampedRatio = Math.max(0.45, Math.min(2.2, ratio));
      const hasViewportDims = typeof window !== "undefined" && Number(window.innerWidth) > 0 && Number(window.innerHeight) > 0;
      const vpPortrait = isViewportPortrait();
      const matchesViewport = vw === vh ? true : vpPortrait ? vw < vh : vw > vh;
      if (stageSizeLocked) {
        const withinStartup = cameraStartedAt > 0 && Date.now() - cameraStartedAt <= 1500;
        if (stageOrientationMismatch && withinStartup && matchesViewport) {
          stageOrientationMismatch = false;
          applyStageAspectRatio(ratio, `${vw} / ${vh}`, vw, vh);
        }
        return;
      }
      stageSizeLocked = true;
      stageOrientationMismatch = hasViewportDims && vw !== vh && !matchesViewport;
      if (lastAspectRatio > 0 && Math.abs(clampedRatio - lastAspectRatio) <= 0.01) {
        stage.setAttribute("data-orientation", clampedRatio < 1 ? "portrait" : "landscape");
        applyReticleRoi(clampedRatio === ratio ? getLiveTargetRoi(vw, vh) : getLiveTargetRoi(clampedRatio, 1));
        return;
      }
      applyStageAspectRatio(ratio, `${vw} / ${vh}`, vw, vh);
    }
    applyStageAspectRatio(defaultAspectRatio, isPortraitViewport ? "3 / 4" : "4 / 3");
    videoEl.addEventListener("loadedmetadata", syncVideoAspectRatio);
    videoEl.addEventListener("resize", syncVideoAspectRatio);
    const noticeBar = el("div", { className: "ws-notice", hidden: true, role: "status" });
    const countLabel = el("span", { className: "ws-count" }, "0 slabs scanned");
    const totalLabel = el("span", { className: "ws-total" }, "Total CL Value: —");
    const skippedLabel = el("span", { className: "ws-skipped", hidden: true }, "");
    const saveBtn = el("button", {
      type: "button",
      className: "ws-btn ws-btn-primary ws-btn-save",
      disabled: true
    }, makeSaveIcon(), "Save to Collection");
    const exportBtn = el("button", {
      type: "button",
      className: "ws-btn ws-btn-export",
      disabled: true
    }, makeDownloadIcon(), "Export CSV");
    const clearBtn = el("button", {
      type: "button",
      className: "ws-btn ws-btn-clear",
      disabled: true
    }, makeCloseIcon(15), "Clear");
    const investmentInput = el("input", {
      type: "text",
      inputmode: "decimal",
      className: "ws-input",
      placeholder: "Default investment ($)",
      "aria-label": "Default investment",
      value: options.initialInvestment || ""
    });
    const notesInput = el("input", {
      type: "text",
      className: "ws-input",
      placeholder: "Default notes (optional)",
      "aria-label": "Default notes",
      value: options.initialNotes || ""
    });
    const summaryCard = el(
      "div",
      { className: "ws-summary-card" },
      el(
        "div",
        { className: "ws-summary-top" },
        el("div", { className: "ws-metrics" }, countLabel, totalLabel, skippedLabel),
        el("div", { className: "ws-action-row" }, saveBtn, exportBtn, clearBtn)
      ),
      el("div", { className: "ws-defaults" }, investmentInput, notesInput)
    );
    const listWrap = el("div", { className: "ws-list" });
    const root = el("div", { className: "ws-root" }, header, settingsPanel, scannerCard, noticeBar, summaryCard, listWrap);
    shadow.append(styleNode, root);
    if (mountContainer) mountContainer.appendChild(host);
    function setTheme(theme) {
      if (!theme || typeof theme !== "object") return;
      if (theme.mode === "light" || theme.mode === "dark") {
        host.setAttribute("data-theme", theme.mode);
      }
      const varMap = [
        ["bg", "--ws-bg"],
        ["fg", "--ws-fg"],
        ["card", "--ws-card"],
        ["border", "--ws-border"],
        ["highlight", "--ws-highlight"],
        ["active", "--ws-active"],
        ["inputBg", "--ws-input-bg"],
        ["inputBorder", "--ws-input-border"]
      ];
      for (const [k, cssVar] of varMap) {
        if (theme[k] && host.style && typeof host.style.setProperty === "function") {
          host.style.setProperty(cssVar, String(theme[k]));
        }
      }
    }
    if (options.theme) setTheme(options.theme);
    function setHint(text, tone = "") {
      hintPill.textContent = text;
      if (tone) hintPill.setAttribute("data-tone", tone);
      else hintPill.removeAttribute("data-tone");
    }
    function showNotice(text, tone = "warn") {
      if (!text) {
        noticeBar.hidden = true;
        noticeBar.textContent = "";
        noticeBar.removeAttribute("data-tone");
        return;
      }
      noticeBar.textContent = text;
      noticeBar.setAttribute("data-tone", tone);
      noticeBar.hidden = false;
    }
    function notifyItemsChange() {
      persistCachedItems();
      if (onItemsChange) onItemsChange(getOrderedItems());
    }
    function getOrderedItems() {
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
      if (!Number.isFinite(rounded)) return "1×";
      const str = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
      return `${str}×`;
    }
    function renderZoomState() {
      zoomPill.hidden = !(cameraActive && zoomSupported);
      const label = formatZoom(currentZoom);
      zoomPill.textContent = label;
      zoomPill.setAttribute("aria-label", `Camera zoom ${label}. Tap to cycle zoom presets.`);
      if (pinchActive && cameraActive && zoomSupported) zoomPill.setAttribute("data-pinching", "1");
      else zoomPill.removeAttribute("data-pinching");
    }
    function renderTorchState() {
      torchBtn.hidden = !(cameraActive && torchSupported);
      torchBtn.setAttribute("aria-pressed", torchOn ? "true" : "false");
      torchBtn.setAttribute("aria-label", torchOn ? "Turn flashlight off" : "Turn flashlight on");
      if (torchOn) torchBtn.setAttribute("data-active", "1");
      else torchBtn.removeAttribute("data-active");
    }
    function renderCameraUiState() {
      scannerCard.hidden = !cameraActive;
      stopCameraBtn.hidden = !cameraActive;
      resumeCameraBtn.hidden = cameraActive;
      renderTorchState();
      renderZoomState();
      statusPill.textContent = cameraActive ? "Camera Live" : itemsByKey.size > 0 ? `${itemsByKey.size} Ready to Review` : "Camera Paused";
      statusPill.setAttribute("data-state", cameraActive ? "live" : "paused");
    }
    function buildPopReportBody(item) {
      const body = el("div", {
        className: "ws-row-body",
        hidden: !expandedKeys.has(item.key)
      });
      const d = item.details;
      if (d && d.ok) {
        const statNodes = [];
        if (d.totalPopulation != null) {
          statNodes.push(el("span", {}, "Total Pop: ", el("strong", {}, formatPop(d.totalPopulation))));
        }
        if (d.gemRate != null) {
          statNodes.push(el("span", {}, "Gem Rate: ", el("strong", {}, formatPercent(d.gemRate))));
        }
        if (d.pop != null) {
          statNodes.push(el("span", {}, `Grade ${d.gradeLabel || d.grade} Pop: `, el("strong", {}, formatPop(d.pop))));
        }
        if (statNodes.length) {
          body.append(el("div", { className: "ws-pop-stats" }, ...statNodes));
        }
        if (Array.isArray(d.allGrades) && d.allGrades.length) {
          const thead = el(
            "thead",
            {},
            el(
              "tr",
              {},
              el("th", {}, "Grade"),
              el("th", {}, "CL Value"),
              el("th", {}, "Last Sold"),
              el("th", {}, "Pop")
            )
          );
          const tbody = el("tbody");
          const scannedNorm = String(d.grade || "").toLowerCase();
          for (const g of d.allGrades) {
            const isScanned = Boolean(scannedNorm && String(g.grade || "").toLowerCase() === scannedNorm);
            tbody.append(
              el(
                "tr",
                { dataset: { scanned: isScanned ? "true" : "false" } },
                el("td", {}, `${item.grader} ${g.label}`),
                el("td", {}, formatCurrency(g.clValue)),
                el("td", {}, formatCurrency(g.lastSold)),
                el("td", {}, formatPop(g.pop))
              )
            );
          }
          body.append(el("table", { className: "ws-pop-table" }, thead, tbody));
        }
      } else if (item.status === "loading") {
        body.append(el("div", { className: "ws-pop-stats" }, "Fetching Card Ladder Pop Report…"));
      } else if (!item.importable) {
        body.append(
          el("div", { className: "ws-pop-stats" }, `${item.grader} is not supported on Card Ladder (PSA, CGC, BGS, and SGC only).`)
        );
      } else {
        body.append(
          el("div", { className: "ws-pop-stats" }, "Live Card Ladder details unavailable for this cert — it can still be saved via Cert CSV.")
        );
      }
      const links = [];
      if (d && d.profileId) {
        links.push(el("a", {
          className: "ws-text-link",
          href: `https://app.cardladder.com/profiles/${encodeURIComponent(d.profileId)}`,
          target: "_blank",
          rel: "noopener noreferrer"
        }, "Open Card Ladder Pop Report ↗"));
      } else if (item.clGrader) {
        const shUrl = buildSalesHistoryCertUrl(item.clGrader, item.cert);
        if (shUrl) {
          links.push(el("a", {
            className: "ws-text-link",
            href: shUrl,
            target: "_blank",
            rel: "noopener noreferrer"
          }, "Search Cert on Card Ladder ↗"));
        }
      }
      const graderUrl = buildGraderCertUrl(item.grader, item.cert);
      if (graderUrl) {
        links.push(el("a", {
          className: "ws-text-link",
          href: graderUrl,
          target: "_blank",
          rel: "noopener noreferrer"
        }, `Verify on ${item.grader} ↗`));
      }
      if (links.length) {
        body.append(el("div", { className: "ws-body-links" }, ...links));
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
        if (typeof v === "number" && Number.isFinite(v) && v > 0) {
          totalClValue += v;
          valuedCount++;
        }
      }
      countLabel.textContent = items.length === 1 ? "1 slab scanned" : `${items.length} slabs scanned`;
      totalLabel.textContent = valuedCount > 0 ? `Total CL Value: ${formatCurrency(totalClValue)}` : "Total CL Value: —";
      if (skipped.length > 0) {
        const names = [...new Set(skipped.map((s) => s.grader))].join("/");
        skippedLabel.textContent = `· ${skipped.length} non-CL (${names})`;
        skippedLabel.hidden = false;
      } else {
        skippedLabel.hidden = true;
        skippedLabel.textContent = "";
      }
      saveBtn.disabled = saving || importable.length === 0;
      clearChildren(saveBtn);
      saveBtn.append(
        makeSaveIcon(),
        document.createTextNode(saving ? "Saving…" : "Save to Collection")
      );
      exportBtn.disabled = importable.length === 0;
      clearBtn.disabled = items.length === 0;
      renderCameraUiState();
      clearChildren(listWrap);
      if (!items.length) {
        listWrap.append(
          el(
            "div",
            { className: "ws-empty" },
            "Point your camera at graded slabs. Each card appears here with live Card Ladder values and Pop Report grades."
          )
        );
        return;
      }
      for (const item of items) {
        const d = item.details && item.details.ok ? item.details : null;
        const expanded = expandedKeys.has(item.key);
        const inspectable = canInspectCentering(item);
        const thumbFrame = el("div", { className: "ws-thumb-frame" });
        const makePlaceholder = () => el("div", { className: "ws-thumb-ph" }, makeScanBarcodeIcon(20));
        if (d && d.imageUrl) {
          const img = el("img", {
            className: "ws-thumb",
            src: d.imageUrl,
            alt: d.label || `${item.grader} #${item.cert}`,
            loading: "lazy"
          });
          img.addEventListener("error", () => {
            clearChildren(thumbFrame);
            thumbFrame.append(makePlaceholder());
          });
          thumbFrame.append(img);
        } else {
          thumbFrame.append(makePlaceholder());
        }
        let thumbInner = thumbFrame;
        if (inspectable) {
          const thumbBtn = el("button", {
            type: "button",
            className: "ws-thumb-btn",
            title: scannerSettings.centeringEnabled ? "Inspect full-res PSA centering" : "View full-res PSA scan",
            "aria-label": scannerSettings.centeringEnabled ? `Inspect full-res centering for ${d.label || `${item.grader} #${item.cert}`}` : `View full-res scan for ${d.label || `${item.grader} #${item.cert}`}`
          }, thumbFrame);
          thumbBtn.addEventListener("click", (ev) => {
            if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
            openItemCenteringInspector(item);
          });
          thumbInner = thumbBtn;
        }
        const thumbWrap = el("div", { className: "ws-thumb-wrap" }, thumbInner);
        const mainChildren = [];
        if (d && d.cardSet) {
          mainChildren.push(el("div", { className: "ws-card-set" }, d.cardSet));
        }
        const titleText = d ? d.cardName || d.label : item.status === "loading" ? `Looking up ${item.grader} #${item.cert}…` : `${item.grader} #${item.cert}`;
        const titleEl = el("div", {
          className: "ws-row-title",
          dataset: { loading: item.status === "loading" ? "true" : "false" }
        }, titleText);
        mainChildren.push(titleEl);
        const gradeText = d && d.gradeLabel ? `${item.grader} ${d.gradeLabel}` : item.grader;
        const tier = d && (d.grade || d.gradeLabel) ? gradeColorTier(d.grade, d.gradeLabel) : "other";
        const metaChildren = [
          el(
            "span",
            {
              className: "ws-grade-pill",
              dataset: { gradeTier: tier, grader: item.grader }
            },
            gradeText
          ),
          el("span", { className: "ws-cert" }, `#${item.cert}`)
        ];
        if (inspectable && scannerSettings.centeringEnabled) {
          const ctr = item.centering;
          const frontM = ctr && ctr.front && ctr.front.metrics ? ctr.front.metrics : null;
          let ctrBtn = null;
          if (ctr && ctr.status === "ready" && frontM) {
            const lrTxt = formatCompactRatio(frontM.lr);
            const tbTxt = formatCompactRatio(frontM.tb);
            ctrBtn = el("button", {
              type: "button",
              className: "ws-centering-pill",
              dataset: { gradeCls: frontM.gradeCls || "", status: "ready" },
              title: "Tap to open full-res centering guides",
              "aria-label": `Front centering ${frontM.gradeLabel}, L/R ${lrTxt}, T/B ${tbTxt}. Open full-res inspector.`
            }, `Centering: ${frontM.gradeLabel} · ${lrTxt} · ${tbTxt}`);
          } else if (ctr && ctr.status === "pending") {
            ctrBtn = el("button", {
              type: "button",
              className: "ws-centering-pill is-pending",
              dataset: { status: "pending" },
              title: "Tap to open full-res centering inspector"
            }, "Centering…");
          } else if (ctr && ctr.status === "error") {
            ctrBtn = el("button", {
              type: "button",
              className: "ws-centering-pill is-retry",
              dataset: { status: "error" },
              title: "Open full-res scan to inspect centering manually"
            }, "Inspect Centering");
          }
          if (ctrBtn) {
            ctrBtn.addEventListener("click", (ev) => {
              if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
              openItemCenteringInspector(item);
            });
            metaChildren.push(ctrBtn);
          }
        }
        if (!item.importable) {
          metaChildren.push(el("span", { className: "ws-tag-note" }, "Not on Card Ladder"));
        } else if (item.status === "error") {
          metaChildren.push(el("span", { className: "ws-tag-note" }, "Lookup unavailable"));
        }
        mainChildren.push(el("div", { className: "ws-row-meta" }, ...metaChildren));
        const gradeChipsSource = selectRowGradeChips(item, d);
        if (gradeChipsSource.length) {
          const scannedNorm = String(d && d.grade || "").trim().toLowerCase();
          const chips = gradeChipsSource.map((g) => {
            const isActive = scannedNorm ? String(g.grade || "").trim().toLowerCase() === scannedNorm : gradeChipsSource.length === 1 && d && d.clValue != null;
            const rawVal = g.clValue != null ? g.clValue : isActive && d && d.clValue != null ? d.clValue : null;
            const valStr = rawVal != null ? formatCurrency(rawVal) : "—";
            const chipTier = gradeColorTier(g.grade, g.label);
            return el(
              "span",
              {
                className: "ws-grade-chip",
                dataset: { active: isActive ? "true" : "false", gradeTier: chipTier }
              },
              el("span", { className: "ws-chip-grade" }, `${g.label}:`),
              el(
                "span",
                {
                  className: isActive ? "ws-chip-price ws-val-main" : "ws-chip-price",
                  dataset: { empty: valStr === "—" ? "true" : "false" }
                },
                valStr
              )
            );
          });
          mainChildren.push(
            el(
              "div",
              { className: "ws-chips-row" },
              el("span", { className: "ws-cl-label" }, "CL Value:"),
              ...chips
            )
          );
        }
        const mainCol = el("div", { className: "ws-row-main" }, ...mainChildren);
        const contentCol = el("div", { className: "ws-row-content" }, thumbWrap, mainCol);
        const lastSoldDateStr = d && d.lastSoldDate ? formatShortDate(d.lastSoldDate) : "—";
        const lastSoldVal = d && d.lastSold != null ? formatCurrency(d.lastSold) : "—";
        const popVal = d && d.pop != null ? formatPop(d.pop) : "—";
        const makeStatItem = (labelText, valueText, isEmpty = false) => el(
          "div",
          { className: "ws-stat-item" },
          el("label", { className: "ws-stat-label" }, labelText),
          el(
            "div",
            { className: "ws-stat-value" },
            el("span", { className: "ws-stat-num", dataset: { empty: isEmpty ? "true" : "false" } }, valueText)
          )
        );
        const fieldsCol = el(
          "div",
          { className: "ws-fields" },
          makeStatItem("Last Sold Date", lastSoldDateStr, lastSoldDateStr === "—"),
          makeStatItem("Last Sold Price", lastSoldVal, lastSoldVal === "—"),
          makeStatItem("Pop", popVal, popVal === "—")
        );
        const extHref = d && d.profileId ? `https://app.cardladder.com/profiles/${encodeURIComponent(d.profileId)}` : item.clGrader ? buildSalesHistoryCertUrl(item.clGrader, item.cert) : buildGraderCertUrl(item.grader, item.cert);
        const extLink = extHref ? el("a", {
          className: "ws-icon-link ws-pop-link",
          href: extHref,
          target: "_blank",
          rel: "noopener noreferrer",
          title: d && d.profileId ? "Open Card Ladder Pop Report" : `Look up ${item.grader} #${item.cert}`,
          "aria-label": d && d.profileId ? "Open Pop Report" : "Open cert lookup"
        }, makeExternalIcon()) : null;
        if (extLink) {
          extLink.addEventListener("click", (ev) => {
            if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
          });
        }
        const chevron = el("span", { className: "ws-chevron", "aria-hidden": "true" }, makeChevronIcon());
        const rmBtn = el("button", {
          type: "button",
          className: "ws-icon-btn ws-row-rm",
          title: `Remove ${item.grader} #${item.cert}`,
          "aria-label": `Remove ${item.grader} ${item.cert}`
        }, makeCloseIcon(15));
        rmBtn.addEventListener("click", (ev) => {
          if (ev && typeof ev.stopPropagation === "function") ev.stopPropagation();
          if (activeLightboxKey === item.key) closeActiveLightbox();
          itemsByKey.delete(item.key);
          expandedKeys.delete(item.key);
          renderList();
          notifyItemsChange();
        });
        const actionsCol = el("div", { className: "ws-row-actions" }, extLink, chevron, rmBtn);
        const rowHead = el("div", {
          className: "ws-row-head",
          role: "button",
          tabindex: "0",
          "aria-expanded": expanded ? "true" : "false"
        }, contentCol, fieldsCol, actionsCol);
        const rowBody = buildPopReportBody(item);
        const row = el(
          "div",
          {
            className: "ws-row",
            dataset: {
              key: item.key,
              expanded: expanded ? "true" : "false",
              unsupported: item.importable ? "false" : "true"
            }
          },
          rowHead,
          rowBody
        );
        const toggleExpand = () => {
          if (expandedKeys.has(item.key)) expandedKeys.delete(item.key);
          else expandedKeys.add(item.key);
          const nowExp = expandedKeys.has(item.key);
          row.dataset.expanded = nowExp ? "true" : "false";
          rowHead.setAttribute("aria-expanded", nowExp ? "true" : "false");
          rowBody.hidden = !nowExp;
        };
        rowHead.addEventListener("click", toggleExpand);
        rowHead.addEventListener("keydown", (ev) => {
          if (ev && (ev.key === "Enter" || ev.key === " ")) {
            if (typeof ev.preventDefault === "function") ev.preventDefault();
            toggleExpand();
          }
        });
        listWrap.append(row);
      }
    }
    function closeActiveLightbox() {
      if (activeLightboxHandle && typeof activeLightboxHandle.close === "function") {
        try {
          activeLightboxHandle.close();
        } catch {
        }
      }
      activeLightboxHandle = null;
      activeLightboxKey = null;
    }
    function canInspectCentering(item) {
      if (!item || String(item.grader || "").toUpperCase() !== "PSA") return false;
      const d = item.details && item.details.ok ? item.details : null;
      return Boolean(d && isPsaCertScanUrl(d.certFrontImageUrl));
    }
    function enqueueCenteringForItem(item) {
      if (!item) return;
      if (!canInspectCentering(item)) {
        item.centering = { status: "none", front: null, back: null };
        return;
      }
      if (!scannerSettings.centeringEnabled) return;
      if (item.centering && item.centering.status === "ready" && item.centering.front) return;
      item.centering = {
        status: "pending",
        front: item.centering && item.centering.front || null,
        back: item.centering && item.centering.back || null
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
      if (!item || !canInspectCentering(item) || item.centering && item.centering.status === "ready" && item.centering.front) {
        pumpCenteringQueue();
        return;
      }
      const frontUrl = item.details.certFrontImageUrl;
      activeCentering++;
      Promise.resolve().then(() => analyzeCenteringFn(frontUrl, "front")).then((res) => {
        const cur = itemsByKey.get(key);
        if (!cur || closed || !scannerSettings.centeringEnabled) return;
        if (cur.centering && cur.centering.front && cur.centering.front.adjusted) return;
        if (res && res.ok) {
          cur.centering = {
            status: "ready",
            front: res,
            back: cur.centering && cur.centering.back || null
          };
        } else {
          cur.centering = {
            status: "error",
            front: cur.centering && cur.centering.front || null,
            back: cur.centering && cur.centering.back || null
          };
        }
        renderList();
        notifyItemsChange();
      }).catch(() => {
        const cur = itemsByKey.get(key);
        if (!cur || closed || !scannerSettings.centeringEnabled) return;
        if (cur.centering && cur.centering.front && cur.centering.front.adjusted) return;
        cur.centering = {
          status: "error",
          front: cur.centering && cur.centering.front || null,
          back: cur.centering && cur.centering.back || null
        };
        renderList();
        persistCachedItems();
      }).finally(() => {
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
      const resolvedInitialSide = initialSide === "back" || initialSide === "front" ? initialSide === "back" && backUrl ? "back" : "front" : scannerSettings.showBackFirst && backUrl ? "back" : "front";
      closeActiveLightbox();
      const handle = openCenteringLightboxFn({
        title: d.cardName || d.label || `${item.grader} #${item.cert}`,
        cert: item.cert,
        grader: item.grader,
        gradeLabel: d.gradeLabel || d.grade || "",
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
          if (!cur.centering) cur.centering = { status: sideKey === "front" ? "ready" : "pending", front: null, back: null };
          const prevSide = cur.centering[sideKey] || {};
          cur.centering[sideKey] = {
            ...prevSide,
            ...data || {},
            lines,
            metrics,
            adjusted: Boolean(adjusted)
          };
          if (sideKey === "front") {
            cur.centering.status = "ready";
          }
          if (!closed) renderList();
          notifyItemsChange();
        },
        onClose: () => {
          if (activeLightboxHandle === handle) {
            activeLightboxHandle = null;
            activeLightboxKey = null;
          }
        }
      });
      activeLightboxHandle = handle;
      activeLightboxKey = key;
      return handle;
    }
    function pumpLookupQueue() {
      while (!closed && activeLookups < LOOKUP_CONCURRENCY && lookupQueue.length > 0) {
        const key = lookupQueue.shift();
        const item = itemsByKey.get(key);
        if (!item || item.status !== "loading") continue;
        activeLookups++;
        Promise.resolve().then(() => lookupSlabFn(item.grader, item.cert)).then((res) => {
          const cur = itemsByKey.get(key);
          if (!cur) return;
          if (res && res.ok) {
            cur.status = "loaded";
            cur.details = res;
            enqueueCenteringForItem(cur);
          } else {
            cur.status = "error";
            cur.details = res || { ok: false, reason: "lookup_failed" };
          }
          if (!closed) renderList();
          notifyItemsChange();
        }).catch(() => {
          const cur = itemsByKey.get(key);
          if (!cur) return;
          cur.status = "error";
          cur.details = { ok: false, reason: "lookup_failed" };
          if (!closed) renderList();
          notifyItemsChange();
        }).finally(() => {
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
            status: support.ok ? "loading" : "unsupported",
            details: null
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
        setHint(`Scanned ${itemsByKey.size} ${itemsByKey.size === 1 ? "slab" : "slabs"}`, "ok");
        pumpLookupQueue();
      }
      if (unsupportedSeen) {
        showNotice(`${unsupportedSeen} slabs aren't supported on Card Ladder and will be skipped when saving to Collection.`, "warn");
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
          sharpCanvas = document.createElement("canvas");
          sharpCtx = sharpCanvas.getContext("2d", { willReadFrequently: true });
        }
        sharpCanvas.width = sW;
        sharpCanvas.height = sH;
        sharpCtx.drawImage(videoEl, 0, 0, sW, sH);
        const sharp = measureHorizSharpness(sharpCtx.getImageData(0, 0, sW, sH)).global;
        if (sharp < 18) {
          setHint("Hold steady — camera moving or out of focus", "warn");
          return;
        }
        setHint("Pan slowly across slabs…");
        let src = null;
        let releaseBmp = null;
        if (typeof createImageBitmap === "function") {
          try {
            src = await createImageBitmap(videoEl);
            releaseBmp = () => {
              try {
                src.close();
              } catch {
              }
            };
          } catch {
            src = null;
          }
        }
        if (!src) {
          if (!frameCanvas) {
            frameCanvas = document.createElement("canvas");
            frameCtx = frameCanvas.getContext("2d", { willReadFrequently: true });
          }
          frameCanvas.width = vw;
          frameCanvas.height = vh;
          frameCtx.drawImage(videoEl, 0, 0, vw, vh);
          src = frameCanvas;
        }
        const accumulatingBurst = lastMfsrFrames >= 2 && lastMfsrFrames < 8;
        const runFullFrame = roiMissStreak >= 5 && !accumulatingBurst || roiMissStreak >= 11;
        try {
          const res = await bridge.scan(src, {
            allowed: allowedGraders,
            thorough: false,
            scanLabels: sharp >= 28,
            detectLabels: true,
            targetRoi: currentTargetRoi,
            seenKeys: [...itemsByKey.keys()],
            runFullFrame
          });
          if (!closed && cameraActive) {
            const dets = res && Array.isArray(res.detections) ? res.detections : [];
            if (dets.length) {
              roiMissStreak = 0;
              lastMfsrFrames = 0;
              if (typeof bridge.resetMfsr === "function") bridge.resetMfsr();
            } else {
              lastMfsrFrames = res && typeof res.mfsrFrames === "number" ? res.mfsrFrames : 0;
              roiMissStreak = runFullFrame ? 0 : roiMissStreak + 1;
            }
            addDetections(dets, res && res.candidateLabels, vw, vh);
          }
        } finally {
          if (releaseBmp) releaseBmp();
        }
      } catch {
      } finally {
        scanInFlight = false;
      }
    }
    function setScanHitActive(active) {
      if (active && cameraActive && !closed) {
        stage.classList.add("ws-hit");
        stage.setAttribute("data-hit", "1");
        reticleBox.setAttribute("data-hit", "1");
      } else {
        stage.classList.remove("ws-hit");
        stage.removeAttribute("data-hit");
        reticleBox.removeAttribute("data-hit");
      }
    }
    function stopCamera() {
      cameraActive = false;
      stageSizeLocked = false;
      stageOrientationMismatch = false;
      cameraStartedAt = 0;
      roiMissStreak = 0;
      lastMfsrFrames = 0;
      if (typeof bridge.resetMfsr === "function") bridge.resetMfsr();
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
      if (trackToReset && wasTorchOn && typeof trackToReset.applyConstraints === "function") {
        try {
          Promise.resolve(trackToReset.applyConstraints({ advanced: [{ torch: false }] })).catch(() => {
          });
        } catch {
        }
      }
      if (stream) {
        const tracks = typeof stream.getTracks === "function" ? stream.getTracks() : [];
        for (const track of tracks) {
          try {
            track.stop();
          } catch {
          }
        }
        stream = null;
      }
      videoEl.srcObject = null;
      if (sharpCanvas) {
        sharpCanvas.width = 0;
        sharpCanvas.height = 0;
        sharpCanvas = null;
        sharpCtx = null;
      }
      if (frameCanvas) {
        frameCanvas.width = 0;
        frameCanvas.height = 0;
        frameCanvas = null;
        frameCtx = null;
      }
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
      if (typeof bridge.resetMfsr === "function") bridge.resetMfsr();
      renderCameraUiState();
      stage.removeAttribute("data-fallback");
      videoEl.hidden = false;
      fallbackBox.hidden = true;
      reticleLayer.hidden = true;
      setHint("Starting camera…");
      if (!getUserMediaFn) {
        stage.setAttribute("data-fallback", "1");
        videoEl.hidden = true;
        fallbackBox.hidden = false;
        reticleLayer.hidden = true;
        setHint("Camera unavailable", "warn");
        return;
      }
      try {
        bridge.warm().catch(() => {
        });
        const mediaStream = await acquireCameraStream(getUserMediaFn);
        if (closed || !cameraActive) {
          for (const t of mediaStream.getTracks ? mediaStream.getTracks() : []) {
            try {
              t.stop();
            } catch {
            }
          }
          return;
        }
        stream = mediaStream;
        const videoTrack = typeof mediaStream.getVideoTracks === "function" ? mediaStream.getVideoTracks()[0] : null;
        let caps = null;
        if (videoTrack && typeof videoTrack.getCapabilities === "function") {
          try {
            caps = videoTrack.getCapabilities();
          } catch {
            caps = null;
          }
        }
        activeVideoTrack = videoTrack || null;
        torchSupported = Boolean(
          videoTrack && typeof videoTrack.applyConstraints === "function" && caps && caps.torch
        );
        torchOn = false;
        torchBusy = false;
        renderTorchState();
        const zoomCap = caps && caps.zoom && typeof caps.zoom === "object" ? caps.zoom : null;
        const minZ = zoomCap ? Number(zoomCap.min) : NaN;
        const maxZ = zoomCap ? Number(zoomCap.max) : NaN;
        const stepZ = zoomCap && Number.isFinite(Number(zoomCap.step)) && Number(zoomCap.step) > 0 ? Number(zoomCap.step) : 0;
        zoomSupported = Boolean(
          videoTrack && typeof videoTrack.applyConstraints === "function" && Number.isFinite(minZ) && Number.isFinite(maxZ) && maxZ > minZ
        );
        if (zoomSupported) {
          zoomMin = minZ;
          zoomMax = maxZ;
          zoomStep = stepZ;
          let settingsZoom = NaN;
          if (typeof videoTrack.getSettings === "function") {
            try {
              settingsZoom = Number(videoTrack.getSettings()?.zoom);
            } catch {
              settingsZoom = NaN;
            }
          }
          currentZoom = snapZoom(Number.isFinite(settingsZoom) ? settingsZoom : 1);
          lastAppliedZoom = currentZoom;
        }
        renderZoomState();
        cameraStartedAt = Date.now();
        videoEl.srcObject = stream;
        if (typeof videoEl.play === "function") {
          try {
            await videoEl.play();
          } catch {
          }
        }
        if (closed || !cameraActive) return;
        syncVideoAspectRatio();
        reticleLayer.hidden = false;
        setHint("Center barcode in frame or pan across slabs");
        if (scanTimer) clearInterval(scanTimer);
        scanTimer = setInterval(tickLiveCamera, 70);
      } catch {
        if (closed || !cameraActive) return;
        stage.setAttribute("data-fallback", "1");
        videoEl.hidden = true;
        fallbackBox.hidden = false;
        reticleLayer.hidden = true;
        setHint("Camera unavailable", "warn");
      }
    }
    function buildCurrentCsv() {
      const cards = getOrderedItems().map((c) => ({ grader: c.grader, cert: c.cert }));
      const investment = investmentInput.value.trim();
      const notes = notesInput.value.trim();
      return {
        ...buildCardLadderCertCsv(cards, { investment, notes }),
        investment,
        notes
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
          if (Math.abs(target - lastAppliedZoom) < 5e-3) continue;
          const prevApplied = lastAppliedZoom;
          try {
            await track.applyConstraints({ advanced: [{ zoom: target }] });
            if (closed || !cameraActive || activeVideoTrack !== track) break;
            lastAppliedZoom = target;
            if (Math.abs(target - prevApplied) >= 0.02) {
              roiMissStreak = 0;
              lastMfsrFrames = 0;
              if (typeof bridge.resetMfsr === "function") bridge.resetMfsr();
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
      if (Math.abs(next - currentZoom) < 5e-3 && pendingZoom === null) return;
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
        if (typeof e.preventDefault === "function") e.preventDefault();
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
        if (typeof e.preventDefault === "function") e.preventDefault();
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
      if (!closed && cameraActive && zoomSupported && typeof e.preventDefault === "function") {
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
    stage.addEventListener("touchstart", onStageTouchStart, { passive: false });
    stage.addEventListener("touchmove", onStageTouchMove, { passive: false });
    stage.addEventListener("touchend", onStageTouchEnd);
    stage.addEventListener("touchcancel", onStageTouchEnd);
    stage.addEventListener("gesturestart", onStageGesture, { passive: false });
    stage.addEventListener("gesturechange", onStageGesture, { passive: false });
    zoomPill.addEventListener("touchstart", (e) => {
      if (e && typeof e.stopPropagation === "function") e.stopPropagation();
    }, { passive: true });
    zoomPill.addEventListener("click", (e) => {
      if (e && typeof e.stopPropagation === "function") e.stopPropagation();
      if (closed || !cameraActive || !zoomSupported) return;
      const presets = getZoomPresets();
      const matchIdx = presets.findIndex((p) => Math.abs(p - currentZoom) < 0.05);
      const nextZoom = matchIdx === -1 ? presets[0] : presets[(matchIdx + 1) % presets.length];
      queueZoom(nextZoom);
    });
    torchBtn.addEventListener("click", async () => {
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
          } catch {
          }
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
    stopCameraBtn.addEventListener("click", () => stopCamera());
    resumeCameraBtn.addEventListener("click", () => startCamera());
    clearBtn.addEventListener("click", () => {
      closeActiveLightbox();
      centeringQueue.length = 0;
      itemsByKey.clear();
      expandedKeys.clear();
      showNotice("");
      renderList();
      notifyItemsChange();
    });
    exportBtn.addEventListener("click", () => {
      const built = buildCurrentCsv();
      if (!built.imported.length) {
        showNotice("No Card Ladder-supported slabs to export.", "warn");
        return;
      }
      try {
        if (onExportCsv) {
          onExportCsv(built);
        } else {
          triggerCsvDownload(built.csv, "cardladder-scanned-slabs.csv");
        }
        showNotice(`Exported ${built.imported.length} ${built.imported.length === 1 ? "slab" : "slabs"} to CSV.`, "ok");
      } catch (err) {
        showNotice(err && err.message || "Could not export CSV.", "error");
      }
    });
    saveBtn.addEventListener("click", async () => {
      if (saving || closed) return;
      const built = buildCurrentCsv();
      if (!built.imported.length) {
        showNotice("No Card Ladder-supported slabs to save to Collection.", "warn");
        return;
      }
      saving = true;
      showNotice("");
      renderList();
      try {
        if (onSaveToCollection) {
          const res = await onSaveToCollection({
            cards: built.imported,
            csv: built.csv,
            imported: built.imported,
            skipped: built.skipped,
            investment: built.investment,
            notes: built.notes
          });
          if (res && res.ok === false) {
            saving = false;
            if (!closed) {
              renderList();
              showNotice(res.error || "Failed to hand off CSV to Card Ladder Collection.", "error");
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
          showNotice(err && err.message || "Failed to hand off CSV to Card Ladder Collection.", "error");
        }
      }
    });
    function close() {
      if (closed) return;
      closed = true;
      closeActiveLightbox();
      centeringQueue.length = 0;
      videoEl.removeEventListener("loadedmetadata", syncVideoAspectRatio);
      videoEl.removeEventListener("resize", syncVideoAspectRatio);
      stage.removeEventListener("touchstart", onStageTouchStart);
      stage.removeEventListener("touchmove", onStageTouchMove);
      stage.removeEventListener("touchend", onStageTouchEnd);
      stage.removeEventListener("touchcancel", onStageTouchEnd);
      stage.removeEventListener("gesturestart", onStageGesture);
      stage.removeEventListener("gesturechange", onStageGesture);
      stopCamera();
      try {
        bridge.terminate();
      } catch {
      }
      if (host.parentNode) host.remove();
      if (onClose) onClose({ items: getOrderedItems(), investment: investmentInput.value.trim(), notes: notesInput.value.trim() });
    }
    for (const item of itemsByKey.values()) {
      if (item.importable && item.status === "loading") {
        lookupQueue.push(item.key);
      } else if (scannerSettings.centeringEnabled && canInspectCentering(item) && (!item.centering || item.centering.status !== "ready")) {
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
          centeringEnabled: Boolean(scannerSettings.centeringEnabled)
        },
        items: getOrderedItems(),
        lastFrameW,
        lastFrameH,
        investment: investmentInput.value.trim(),
        notes: notesInput.value.trim()
      })
    };
  }

  // src/cardladder/collection-scanner.js
  var CERT_MODE_RE = /Upload your Graded Certs|Upload Certs|PSA,\s*BGS,\s*SGC/i;
  var OUTPUT_SUCCESS_RE = /successfully\s+read\s+in\s+(\d+)/i;
  var OUTPUT_ERROR_RE = /missing\s+the\s+following\s+columns|missing\s+some\s+data|not\s+have\s+enough\s+rows|issue\s+with\s+row|error\s+reading\s+your\s+file/i;
  function isCollectionPath(pathname) {
    return /^\/collection(?:\/|$)/i.test(String(pathname || ""));
  }
  function isElementVisible(el2) {
    if (!el2 || el2.nodeType !== 1) return false;
    if ("isConnected" in el2 && el2.isConnected === false) return false;
    let cur = el2;
    while (cur && cur.nodeType === 1) {
      if (cur.hidden === true) return false;
      if (cur.style) {
        const disp = typeof cur.style.display === "string" ? cur.style.display.trim().toLowerCase() : "";
        if (disp === "none") return false;
        const vis = typeof cur.style.visibility === "string" ? cur.style.visibility.trim().toLowerCase() : "";
        if (vis === "hidden") return false;
      }
      if (typeof getComputedStyle === "function") {
        try {
          const cs = getComputedStyle(cur);
          if (cs) {
            const disp = typeof cs.display === "string" ? cs.display.trim().toLowerCase() : "";
            if (disp === "none") return false;
            const vis = typeof cs.visibility === "string" ? cs.visibility.trim().toLowerCase() : "";
            if (vis === "hidden") return false;
          }
        } catch {
        }
      }
      cur = cur.parentElement;
    }
    return true;
  }
  function findCollectionAddButton(doc = document) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    for (const sel of [".collection-view button.add-card, .collection-view .add-card", "button.add-card"]) {
      const nodes = doc.querySelectorAll(sel);
      for (const node of nodes) {
        if (isElementVisible(node)) return node;
      }
    }
    return null;
  }
  function findCertCsvOption(doc = document) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const cards = doc.querySelectorAll('.cta-card, button, [role="button"]');
    for (const node of cards) {
      if (!isElementVisible(node)) continue;
      const heading = typeof node.querySelector === "function" ? node.querySelector("h5, h4, h3") : null;
      if (heading && /^\s*Cert CSV\s*$/i.test(heading.textContent || "")) {
        return node;
      }
      if (/^\s*Cert CSV\s*$/i.test(node.textContent || "")) {
        return node;
      }
    }
    return null;
  }
  function findUploadModalRoot(inputEl) {
    if (!inputEl) return null;
    if (typeof inputEl.closest === "function") {
      const modal = inputEl.closest('.modal, .modal-backdrop, [role="dialog"]');
      if (modal) return modal;
      const uploadWrap = inputEl.closest(".file-upload");
      if (uploadWrap && uploadWrap.parentElement) return uploadWrap.parentElement;
    }
    return inputEl.parentElement || null;
  }
  function isCertUploadModal(modalRoot, inputEl = null) {
    const scopes = [];
    if (inputEl && typeof inputEl.closest === "function") {
      const uploadWrap = inputEl.closest(".file-upload");
      if (uploadWrap) scopes.push(uploadWrap);
    }
    if (modalRoot) scopes.push(modalRoot);
    for (const scope of scopes) {
      const text = String(scope.textContent || "");
      if (CERT_MODE_RE.test(text)) return true;
    }
    return false;
  }
  function findCertCsvFileInput(doc = document) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    const inputs = doc.querySelectorAll('.file-upload input[type="file"][accept*=".csv"], input[type="file"][accept*=".csv"]');
    for (const input of inputs) {
      if (!isElementVisible(input)) continue;
      const modalRoot = findUploadModalRoot(input);
      if (isCertUploadModal(modalRoot, input)) return input;
    }
    return null;
  }
  function inspectUploadOutput(modalRoot, doc) {
    const scope = modalRoot && isElementVisible(modalRoot) ? modalRoot : doc;
    if (!scope || typeof scope.querySelectorAll !== "function") return null;
    const loadingNodes = scope.querySelectorAll(".loading");
    for (const loader of loadingNodes) {
      if (isElementVisible(loader)) return null;
    }
    const outputs = scope.querySelectorAll(".output");
    for (const outEl of outputs) {
      if (!isElementVisible(outEl)) continue;
      const paragraphs = typeof outEl.querySelectorAll === "function" ? outEl.querySelectorAll("p") : [];
      const pTexts = [];
      for (const p of paragraphs) {
        const t = String(p.textContent || "").trim();
        if (t) pTexts.push(t);
      }
      const text = pTexts.length ? pTexts.join(" ") : String(outEl.textContent || "").trim();
      if (!text) continue;
      if (OUTPUT_ERROR_RE.test(text)) {
        return { state: "error", message: text, element: outEl };
      }
      const successMatch = text.match(OUTPUT_SUCCESS_RE);
      let hasUploadBtn = false;
      if (typeof outEl.querySelectorAll === "function") {
        const btns = outEl.querySelectorAll("button");
        for (const b of btns) {
          if (isElementVisible(b) && /^\s*Upload\s*$/i.test(b.textContent || "")) {
            hasUploadBtn = true;
            break;
          }
        }
      }
      if (successMatch || hasUploadBtn) {
        return {
          state: "ready",
          count: successMatch ? parseInt(successMatch[1], 10) : null,
          message: text,
          element: outEl
        };
      }
      return { state: "error", message: text, element: outEl };
    }
    return null;
  }
  function waitForElement(finder, timeoutMs = 3500, pollMs = 50) {
    const immediate = finder();
    if (immediate) return Promise.resolve(immediate);
    return new Promise((resolve) => {
      const start2 = Date.now();
      const timer = setInterval(() => {
        const hit = finder();
        if (hit) {
          clearInterval(timer);
          resolve(hit);
        } else if (Date.now() - start2 >= timeoutMs) {
          clearInterval(timer);
          resolve(null);
        }
      }, pollMs);
    });
  }
  async function automateCardLadderCertCsvUpload(csvText, opts = {}) {
    const doc = opts.document || document;
    const timeoutMs = opts.timeoutMs || 3500;
    const pollMs = opts.pollMs || 40;
    const filename = opts.filename || "scanned-slabs.csv";
    if (!findCertCsvFileInput(doc) && !findCertCsvOption(doc)) {
      const addBtn = findCollectionAddButton(doc);
      if (!addBtn) {
        return { ok: false, error: "Could not find visible Card Ladder Add Card button on /collection." };
      }
      addBtn.click();
    }
    if (!findCertCsvFileInput(doc)) {
      const certCsvBtn = await waitForElement(() => findCertCsvOption(doc), timeoutMs, pollMs);
      if (!certCsvBtn) {
        return { ok: false, error: 'Could not find visible Card Ladder "Cert CSV" option in the Add Card modal.' };
      }
      certCsvBtn.click();
    }
    const fileInput = await waitForElement(() => findCertCsvFileInput(doc), timeoutMs, pollMs);
    if (!fileInput) {
      return { ok: false, error: "Could not find visible Card Ladder Cert CSV file upload input." };
    }
    const FileCtor = opts.File || globalThis.File;
    const DataTransferCtor = opts.DataTransfer || globalThis.DataTransfer;
    if (typeof FileCtor !== "function" || typeof DataTransferCtor !== "function") {
      return { ok: false, error: "This browser does not support programmatic File/DataTransfer CSV upload." };
    }
    const modalRoot = findUploadModalRoot(fileInput);
    try {
      fileInput.value = "";
    } catch {
    }
    const file = new FileCtor([csvText], filename, { type: "text/csv" });
    const dt = new DataTransferCtor();
    dt.items.add(file);
    fileInput.files = dt.files;
    const EventCtor = opts.Event || globalThis.Event || ((type, init) => ({ type, ...init }));
    const changeEv = typeof EventCtor === "function" ? new EventCtor("change", { bubbles: true }) : { type: "change", bubbles: true };
    fileInput.dispatchEvent(changeEv);
    const parsed = await waitForElement(() => inspectUploadOutput(modalRoot, doc), timeoutMs, pollMs);
    if (!parsed) {
      return {
        ok: false,
        error: "Timed out waiting for Card Ladder to parse the Cert CSV file.",
        filename,
        input: fileInput
      };
    }
    if (parsed.state === "error") {
      return {
        ok: false,
        error: parsed.message || "Card Ladder rejected the Cert CSV file.",
        filename,
        input: fileInput
      };
    }
    return {
      ok: true,
      staged: true,
      count: parsed.count,
      message: parsed.message,
      filename,
      file,
      input: fileInput
    };
  }

  // src/cardladder/sidebar-scanner.js
  var SIDEBAR_SCAN_BTN_ID = "psa-cf-cl-nav-scan-btn";
  var SIDEBAR_SCAN_STYLE_ID = "psa-cf-cl-nav-scan-style";
  var SIDEBAR_NAV_CSS = `
#${SIDEBAR_SCAN_BTN_ID}{width:100%;display:flex;align-items:center;justify-content:space-between;
  padding:10px;color:var(--theme-color,inherit);text-decoration:none!important;border-radius:7px;
  margin-bottom:5px;background-color:transparent;border:none;text-align:left;cursor:pointer;
  line-height:24px;font-family:inherit;font-size:16px;box-sizing:border-box}
#${SIDEBAR_SCAN_BTN_ID}:hover{background-color:var(--theme-highlight,rgba(128,128,128,.08))}
#${SIDEBAR_SCAN_BTN_ID}.psa-cf-cl-nav-active{background-color:var(--theme-active,rgba(52,190,139,.14))}
#${SIDEBAR_SCAN_BTN_ID} .psa-cf-cl-nav-icon{width:24px;height:24px;margin-right:15px;color:#34be8b;flex-shrink:0;display:block}
#${SIDEBAR_SCAN_BTN_ID} .text-wrapper{flex:1;min-width:0}
#${SIDEBAR_SCAN_BTN_ID} .text{font-weight:700;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#${SIDEBAR_SCAN_BTN_ID} .psa-cf-cl-nav-count{font-size:11px;font-weight:700;padding:1px 6px;border-radius:999px;
  background:rgba(52,190,139,.18);color:#34be8b;line-height:1.4}
#${SIDEBAR_SCAN_BTN_ID} .psa-cf-cl-nav-count[hidden]{display:none}
@media (min-width:900px){
  #${SIDEBAR_SCAN_BTN_ID}.collapsed{justify-content:center}
  #${SIDEBAR_SCAN_BTN_ID}.collapsed .psa-cf-cl-nav-icon{margin-right:0}
  #${SIDEBAR_SCAN_BTN_ID}.collapsed .text-wrapper,
  #${SIDEBAR_SCAN_BTN_ID}.collapsed .slot-wrapper{display:none}
}
`;
  function injectSidebarScanCss(doc = document) {
    if (!doc || doc.getElementById(SIDEBAR_SCAN_STYLE_ID)) return;
    const style = doc.createElement("style");
    style.id = SIDEBAR_SCAN_STYLE_ID;
    style.textContent = SIDEBAR_NAV_CSS;
    (doc.head || doc.documentElement).appendChild(style);
  }
  function findSidebarNav(doc = document) {
    if (!doc || typeof doc.querySelector !== "function") return null;
    return doc.querySelector("#app > nav, nav");
  }
  function findCollectionNavLink(doc = document) {
    if (!doc || typeof doc.querySelector !== "function") return null;
    return doc.querySelector('#app > nav a.nav-item[href*="/collection"], nav a.nav-item[href*="/collection"]');
  }
  function findContentContainer(doc = document) {
    if (!doc || typeof doc.getElementById !== "function") return null;
    return doc.getElementById("content") || (typeof doc.querySelector === "function" ? doc.querySelector("main section#content, section#content") : null);
  }
  function readCardLadderTheme(doc = document) {
    const body = doc && doc.body;
    const isDark = Boolean(body && body.classList && body.classList.contains("dark"));
    const theme = { mode: isDark ? "dark" : "light" };
    if (body && typeof getComputedStyle === "function") {
      try {
        const cs = getComputedStyle(body);
        if (cs && typeof cs.getPropertyValue === "function") {
          const readVar = (name) => (cs.getPropertyValue(name) || "").trim();
          const bg = readVar("--theme-background");
          const fg = readVar("--theme-color");
          const card = readVar("--theme-card");
          const border = readVar("--theme-border");
          const highlight = readVar("--theme-highlight");
          const active = readVar("--theme-active");
          const inputBg = readVar("--theme-input");
          const inputBorder = readVar("--theme-input-border");
          if (bg) theme.bg = bg;
          if (fg) theme.fg = fg;
          if (card) theme.card = card;
          if (border) theme.border = border;
          if (highlight) theme.highlight = highlight;
          if (active) theme.active = active;
          if (inputBg) theme.inputBg = inputBg;
          if (inputBorder) theme.inputBorder = inputBorder;
        }
      } catch {
      }
    }
    return theme;
  }
  function isSidebarCollapsed(doc, nav) {
    const app = doc && typeof doc.getElementById === "function" ? doc.getElementById("app") : null;
    if (app && app.classList && app.classList.contains("nav-collapsed")) return true;
    if (nav && typeof nav.querySelector === "function") {
      const collapsedSibling = nav.querySelector("a.nav-item.collapsed");
      if (collapsedSibling) return true;
    }
    return false;
  }
  function dismissMobileDrawer(doc, nav) {
    if (!nav || !nav.classList || !nav.classList.contains("open")) return;
    const mask = doc.querySelector("#content > .mask, .mask");
    if (mask && typeof mask.click === "function") {
      mask.click();
      return;
    }
    const menuBtn = doc.querySelector("header button.menu, header .menu");
    if (menuBtn && typeof menuBtn.click === "function") {
      menuBtn.click();
    }
  }
  function mountSidebarScanner(opts = {}) {
    const createWorkspace = opts.createWorkspace || createScannerWorkspace;
    const automate = opts.automateUpload || automateCardLadderCertCsvUpload;
    const timeoutMs = opts.timeoutMs || 5e3;
    const pollMs = opts.pollMs || 50;
    let navBtn = null;
    let navCountBadge = null;
    let boundNav = null;
    let workspace = null;
    let hiddenPanelView = null;
    let prevPanelDisplay = "";
    let preservedItems = [];
    try {
      if (opts.workspaceOptions && Array.isArray(opts.workspaceOptions.initialItems) && opts.workspaceOptions.initialItems.length > 0) {
        preservedItems = [...opts.workspaceOptions.initialItems];
      } else if (opts.workspaceOptions && typeof opts.workspaceOptions.loadCachedItems === "function") {
        const loaded = opts.workspaceOptions.loadCachedItems();
        if (Array.isArray(loaded)) preservedItems = loaded;
      } else {
        preservedItems = loadCachedScannerItems();
      }
    } catch {
      preservedItems = [];
    }
    let preservedInvestment = "";
    let preservedNotes = "";
    let tornDown = false;
    let mo = null;
    function updateNavCount() {
      if (!navCountBadge) return;
      const count = workspace ? workspace.getState().items.length : preservedItems.length;
      if (count > 0) {
        navCountBadge.textContent = String(count);
        navCountBadge.hidden = false;
      } else {
        navCountBadge.textContent = "";
        navCountBadge.hidden = true;
      }
    }
    function restorePanelView() {
      if (hiddenPanelView) {
        hiddenPanelView.style.display = prevPanelDisplay;
        hiddenPanelView = null;
        prevPanelDisplay = "";
      }
    }
    function closeWorkspace() {
      if (!workspace) return;
      const cur = workspace;
      workspace = null;
      const snap = cur.getState();
      preservedItems = snap.items;
      preservedInvestment = snap.investment;
      preservedNotes = snap.notes;
      cur.close();
      restorePanelView();
      if (navBtn) navBtn.classList.remove("psa-cf-cl-nav-active");
      updateNavCount();
    }
    async function handleSaveToCollection(payload) {
      const csv = payload && payload.csv;
      if (!csv) return { ok: false, error: "No Cert CSV data to save." };
      const backupItems = workspace ? workspace.getState().items : [...preservedItems];
      const backupInv = payload.investment || "";
      const backupNotes = payload.notes || "";
      closeWorkspace();
      if (!isCollectionPath(location.pathname)) {
        const colLink = findCollectionNavLink(document);
        if (colLink && typeof colLink.click === "function") {
          colLink.click();
        } else {
          location.assign("/collection");
        }
        const addBtn = await waitForElement(() => findCollectionAddButton(document), timeoutMs, pollMs);
        if (!addBtn) {
          preservedItems = backupItems;
          preservedInvestment = backupInv;
          preservedNotes = backupNotes;
          openWorkspace({ autoStartCamera: false });
          if (workspace) {
            workspace.showNotice("Could not reach Card Ladder Collection page — your scanned list is still safe here.", "error");
          }
          return { ok: false, error: "Could not find visible Card Ladder Add Card button on /collection." };
        }
      }
      try {
        const res = await automate(csv, opts);
        if (res && res.ok === false) {
          preservedItems = backupItems;
          preservedInvestment = backupInv;
          preservedNotes = backupNotes;
          openWorkspace({ autoStartCamera: false });
          if (workspace) {
            workspace.showNotice(res.error || "Failed to stage Cert CSV in Card Ladder Collection.", "error");
          }
          return res;
        }
        updateNavCount();
        return res || { ok: true };
      } catch (err) {
        preservedItems = backupItems;
        preservedInvestment = backupInv;
        preservedNotes = backupNotes;
        openWorkspace({ autoStartCamera: false });
        if (workspace) {
          workspace.showNotice(err && err.message || "Failed to stage Cert CSV in Card Ladder Collection.", "error");
        }
        throw err;
      }
    }
    function openWorkspace(extraOpts = {}) {
      if (tornDown) return null;
      const nav = findSidebarNav(document);
      dismissMobileDrawer(document, nav);
      if (workspace) {
        if (extraOpts.autoStartCamera !== false && !workspace.getState().cameraActive) {
          workspace.resumeScanning();
        }
        return workspace;
      }
      const content = findContentContainer(document);
      if (!content) return null;
      const panelView = content.querySelector(".panel-view");
      if (panelView) {
        hiddenPanelView = panelView;
        prevPanelDisplay = panelView.style.display || "";
        panelView.style.display = "none";
      }
      workspace = createWorkspace({
        ...opts.workspaceOptions,
        mountContainer: content,
        theme: readCardLadderTheme(document),
        initialItems: preservedItems,
        initialInvestment: preservedInvestment,
        initialNotes: preservedNotes,
        autoStartCamera: extraOpts.autoStartCamera !== void 0 ? extraOpts.autoStartCamera : true,
        onItemsChange: (items) => {
          preservedItems = items;
          updateNavCount();
        },
        onSaveToCollection: handleSaveToCollection,
        onClose: (snap) => {
          if (snap) {
            preservedItems = snap.items || preservedItems;
            preservedInvestment = snap.investment ?? preservedInvestment;
            preservedNotes = snap.notes ?? preservedNotes;
          }
          workspace = null;
          restorePanelView();
          if (navBtn) navBtn.classList.remove("psa-cf-cl-nav-active");
          updateNavCount();
        }
      });
      if (navBtn) navBtn.classList.add("psa-cf-cl-nav-active");
      updateNavCount();
      return workspace;
    }
    function onNavCaptureClick(ev) {
      if (!workspace || !ev || !ev.target) return;
      const target = ev.target;
      const clickedNavItem = typeof target.closest === "function" ? target.closest("a.nav-item") : null;
      if (clickedNavItem && clickedNavItem.id !== SIDEBAR_SCAN_BTN_ID) {
        closeWorkspace();
      }
    }
    function syncNavBinding(nav) {
      if (boundNav === nav) return;
      if (boundNav) {
        boundNav.removeEventListener("click", onNavCaptureClick, true);
        boundNav = null;
      }
      if (nav) {
        nav.addEventListener("click", onNavCaptureClick, true);
        boundNav = nav;
      }
    }
    function sync() {
      if (tornDown) return;
      const nav = findSidebarNav(document);
      syncNavBinding(nav);
      if (workspace) {
        workspace.setTheme(readCardLadderTheme(document));
      }
      if (!nav) {
        if (navBtn && !navBtn.isConnected) {
          navBtn = null;
          navCountBadge = null;
        }
        return;
      }
      const collapsed = isSidebarCollapsed(document, nav);
      if (navBtn && navBtn.isConnected && navBtn.parentNode === nav) {
        navBtn.classList.toggle("collapsed", collapsed);
        navBtn.title = collapsed ? "Scan Slabs" : "";
        return;
      }
      const existing = document.getElementById(SIDEBAR_SCAN_BTN_ID);
      if (existing && existing !== navBtn) existing.remove();
      injectSidebarScanCss(document);
      const icon = makeScanBarcodeIcon(22);
      icon.setAttribute("class", "icon psa-cf-cl-nav-icon");
      navCountBadge = el("span", { className: "psa-cf-cl-nav-count", hidden: true });
      navBtn = el(
        "button",
        {
          id: SIDEBAR_SCAN_BTN_ID,
          type: "button",
          className: `nav-item psa-cf-cl-nav-item${collapsed ? " collapsed" : ""}${workspace ? " psa-cf-cl-nav-active" : ""}`,
          title: collapsed ? "Scan Slabs" : "",
          "aria-label": "Scan Slabs"
        },
        icon,
        el("div", { className: "text-wrapper" }, el("div", { className: "text secondary-font" }, "Scan Slabs")),
        el("span", { className: "slot-wrapper" }, navCountBadge)
      );
      navBtn.addEventListener("click", () => openWorkspace());
      const colLink = findCollectionNavLink(document);
      if (colLink && colLink.parentNode === nav) {
        if (colLink.nextSibling) nav.insertBefore(navBtn, colLink.nextSibling);
        else nav.appendChild(navBtn);
      } else {
        const collapseBtn = nav.querySelector("button.collapse-toggle");
        if (collapseBtn && collapseBtn.parentNode === nav) {
          nav.insertBefore(navBtn, collapseBtn);
        } else {
          nav.appendChild(navBtn);
        }
      }
      updateNavCount();
    }
    const onPopState = () => {
      if (workspace) closeWorkspace();
      sync();
    };
    const onPageShow = () => sync();
    const onPageHide = (ev) => {
      if (!ev || !ev.persisted) teardown();
    };
    function teardown() {
      if (tornDown) return;
      tornDown = true;
      closeWorkspace();
      syncNavBinding(null);
      if (navBtn && navBtn.parentNode) navBtn.remove();
      navBtn = null;
      navCountBadge = null;
      if (mo) {
        mo.disconnect();
        mo = null;
      }
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("pagehide", onPageHide);
    }
    const observeRoot = document.body || document.documentElement;
    if (typeof MutationObserver === "function" && observeRoot) {
      mo = new MutationObserver(() => sync());
      mo.observe(observeRoot, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class"]
      });
    }
    window.addEventListener("popstate", onPopState);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("pagehide", onPageHide);
    sync();
    return {
      sync,
      openWorkspace,
      closeWorkspace,
      teardown,
      getWorkspace: () => workspace,
      getPreservedItems: () => [...preservedItems]
    };
  }

  // src/cardladder/page.js
  function runCardLadderPage() {
    mountSidebarScanner();
    const CL_PENDING_KEY = "psaCfPendingProfile";
    const CL_PENDING_TTL_MS = 25e3;
    const isBailPath = () => /^\/(?:profiles|login|signup|forgot-password)\b/i.test(location.pathname);
    const hasUrlFlag = () => {
      const sp = new URLSearchParams(location.search);
      return sp.get("psa_cf_profile") === "1" || location.hash === "#psa-cf-profile";
    };
    const stripUrlFlag = () => {
      try {
        const u = new URL(location.href);
        let changed = false;
        if (u.searchParams.has("psa_cf_profile")) {
          u.searchParams.delete("psa_cf_profile");
          changed = true;
        }
        if (u.hash === "#psa-cf-profile") {
          u.hash = "";
          changed = true;
        }
        if (changed && typeof history !== "undefined" && typeof history.replaceState === "function") {
          history.replaceState(history.state, "", `${u.pathname}${u.search}${u.hash}`);
        }
      } catch (_) {
      }
    };
    const writePending = () => {
      try {
        sessionStorage.setItem(CL_PENDING_KEY, String(Date.now()));
      } catch (_) {
      }
    };
    const clearPending = () => {
      try {
        sessionStorage.removeItem(CL_PENDING_KEY);
      } catch (_) {
      }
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
      } catch (_) {
      }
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
      const filters = new URLSearchParams(location.search).get("filters") || "";
      for (const part of filters.split("|")) {
        if (part.startsWith("profileId:")) {
          const id = part.slice("profileId:".length).trim();
          if (id) return id;
        }
      }
      return null;
    };
    const isLookupErrorVisible = () => {
      for (const node of document.querySelectorAll(".toasted")) {
        if (/no information with this cert|invalid cert/i.test(node.textContent || "")) return true;
      }
      return false;
    };
    const isBtnReady = (btn) => {
      if (!btn || !btn.isConnected || btn.disabled) return false;
      if (typeof btn.checkVisibility === "function") {
        try {
          if (!btn.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        } catch (_) {
        }
      }
      if (typeof getComputedStyle === "function") {
        const cs = getComputedStyle(btn);
        if (cs && (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) === 0)) return false;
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
      if (mo) {
        mo.disconnect();
        mo = null;
      }
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      window.removeEventListener("popstate", onRouteChange);
      window.removeEventListener("hashchange", onRouteChange);
      window.removeEventListener("pagehide", onPageHide);
    };
    const onPageHide = () => {
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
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
      const popBtn = document.querySelector("button.pop-data-button, .pop-data-button");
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
    if (typeof MutationObserver === "function" && document.body) {
      mo = new MutationObserver(() => check());
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "class", "hidden", "disabled"]
      });
    }
    window.addEventListener("popstate", onRouteChange);
    window.addEventListener("hashchange", onRouteChange);
    window.addEventListener("pagehide", onPageHide);
    pollTimer = setInterval(check, 150);
    timeoutTimer = setTimeout(() => {
      consumeAndStrip();
      cleanup();
    }, CL_PENDING_TTL_MS);
    check();
  }

  // src/index.js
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
    await runSearchOrWatchlistPage();
  }
  main().catch((e) => warn("failed to start", e));
})();
