import { IMG_TIMEOUT_MS, ITEM_TIMEOUT_MS } from './config.js';

export const hasGM4 = (fn) => typeof GM !== 'undefined' && GM && typeof GM[fn] === 'function';

// ---------------------------------------------------------------------------
// Network helpers
// ---------------------------------------------------------------------------
export function httpError(status, url) {
  const err = new Error(`HTTP ${status} for ${url}`);
  err.httpStatus = status;
  return err;
}

/** Cross-origin GET via the userscript manager (not subject to eBay's page CSP). */
export function gmRequest(url, responseType = 'text', timeoutMs = IMG_TIMEOUT_MS) {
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

export async function fetchWithTimeout(url, options = {}, timeoutMs = ITEM_TIMEOUT_MS) {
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
export function toArrayBuffer(x) {
  if (!x) throw new Error('empty response');
  const u8 = ArrayBuffer.isView(x) ? new Uint8Array(x.buffer, x.byteOffset, x.byteLength) : new Uint8Array(x);
  return u8.slice().buffer;
}

export async function sha256Hex(buf) {
  const cryptoObj = typeof globalThis !== 'undefined' && globalThis.crypto;
  if (!(cryptoObj && cryptoObj.subtle)) return null;
  const h = await cryptoObj.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
