/**
 * Shared PSA Centering analyzer and full-resolution interactive Lightbox Inspector.
 *
 * Reuses `CenteringEngine` (`src/centering/engine.js`) and the draggable SVG guides +
 * magnifier loupe from `src/psa/cert-page.js` inside a dedicated light-DOM modal so it works
 * identically from Card Ladder's Shadow DOM scanner workspace (desktop & iPhone Safari).
 */
import { el, injectCss, svgEl } from '../ui/dom.js';
import { CenteringEngine } from '../centering/engine.js';
import { isPsaCertScanUrl } from '../cardladder/api.js';
import {
  buildInitialLines,
  cloneCenteringLines,
  computeCenteringMetrics,
  decodeBlobToCanvas,
  fetchImageBufferTryLarge,
  hideCenteringLoupe,
  populateDraggableSvgLines,
  resetCenteringLines,
} from './cert-page.js';

let activeInspector = null;

function createBlobUrl(buf) {
  if (!buf || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  try {
    return URL.createObjectURL(new Blob([buf]));
  } catch {
    return null;
  }
}

function revokeBlobUrl(url) {
  if (!url || typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return;
  try {
    URL.revokeObjectURL(url);
  } catch { /* ignore */ }
}

function getPaintedImgRect(img) {
  if (!img || typeof img.getBoundingClientRect !== 'function') return null;
  const r = img.getBoundingClientRect();
  if (!r || !r.width || !r.height) return null;
  const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
  const nw = img.naturalWidth || 0;
  const nh = img.naturalHeight || 0;
  const fit = typeof getComputedStyle === 'function' ? getComputedStyle(img).objectFit : '';
  if (!nw || !nh || !fit || fit === 'fill' || fit === 'none') {
    return box(r.left, r.top, r.width, r.height);
  }
  if (fit === 'scale-down' && nw <= r.width && nh <= r.height) {
    return box(r.left + (r.width - nw) / 2, r.top + (r.height - nh) / 2, nw, nh);
  }
  if (fit === 'contain' || fit === 'scale-down') {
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

/**
 * Fetch, decode, and run `CenteringEngine` on a genuine per-cert PSA CloudFront slab scan URL.
 *
 * Keeps memory footprint tiny on mobile Safari by never retaining raw `ArrayBuffer` or `ImageData`
 * pixels on the returned summary. Pass `opts.returnBlobUrl = true` only when immediately displaying
 * the scan inside the lightbox (caller is responsible for revoking `blobUrl`).
 */
export async function analyzePsaCenteringUrl(url, sideKey = 'front', opts = {}) {
  const cleanUrl = typeof url === 'string' ? url.trim() : '';
  const allowAny = Boolean(opts.allowAnyUrl || opts.decodeImage);
  if (!cleanUrl || (!allowAny && !isPsaCertScanUrl(cleanUrl))) {
    return { ok: false, reason: 'no_cert_scan' };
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
      reason: 'fetch_failed',
      error: (err && err.message) || String(err),
    };
  }
  if (!fetched || !fetched.buf) {
    return { ok: false, reason: 'fetch_failed' };
  }

  let decoded;
  try {
    decoded = await decodeImage(fetched.buf, targetH);
  } catch (err) {
    return {
      ok: false,
      reason: 'decode_failed',
      error: (err && err.message) || String(err),
    };
  }
  if (!decoded || !decoded.width || !decoded.height || !decoded.data) {
    return { ok: false, reason: 'decode_failed' };
  }

  const resolvedSide = sideKey === 'auto'
    ? CenteringEngine.detectSlabSide(decoded)
    : (sideKey === 'back' ? 'back' : 'front');
  const imgInput = { width: decoded.width, height: decoded.height, data: decoded.data };
  const res = resolvedSide === 'back'
    ? CenteringEngine.analyzeBack(imgInput)
    : CenteringEngine.analyzeFront(imgInput);
  const slab = (res && res.slab) || CenteringEngine.detectSlabBox(imgInput);
  const initialLines = buildInitialLines(res, decoded.width, decoded.height, resolvedSide);
  const lines = cloneCenteringLines(initialLines);
  const metrics = computeCenteringMetrics(lines, slab, resolvedSide);
  const note = !res || !res.ok
    ? 'Auto-detect was uncertain — drag lines to adjust.'
    : (res.confidence < 0.45 ? 'Lower-confidence fit — drag lines to refine if needed.' : null);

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
      confidence: res && typeof res.confidence === 'number' ? res.confidence : 0,
      reason: (res && res.reason) || null,
      borderType: (res && res.borderType) || null,
      mode: (res && res.mode) || null,
    },
    initialLines,
    lines,
    metrics,
    adjusted: false,
    note,
  };

  if (opts.returnBlobUrl) {
    out.blobUrl = createBlobUrl(fetched.buf);
  }
  return out;
}

/**
 * Format a compact centering ratio pair (e.g. `[51.2, 48.8]` -> `"51/49"`), guaranteed to sum to 100.
 */
export function formatCompactRatio(pair) {
  if (!Array.isArray(pair) || pair.length < 2) return '—';
  const a = Math.max(0, Math.min(100, Math.round(Number(pair[0]))));
  if (!Number.isFinite(a)) return '—';
  return `${a}/${100 - a}`;
}

/**
 * Open a dedicated light-DOM full-resolution PSA Centering Inspector lightbox with Front/Back
 * switching, draggable green/magenta guide lines, magnifier loupe, and live metric sync.
 */
export function openCenteringLightbox(opts = {}) {
  if (activeInspector) {
    try { activeInspector.close(); } catch { /* ignore */ }
    activeInspector = null;
  }

  injectCss();

  const title = String(opts.title || '').trim() || 'PSA Slab';
  const cert = String(opts.cert || '').trim();
  const gradeLabel = String(opts.gradeLabel || '').trim();
  const frontUrl = typeof opts.frontUrl === 'string' && opts.frontUrl.trim() ? opts.frontUrl.trim() : null;
  const backUrl = typeof opts.backUrl === 'string' && opts.backUrl.trim() ? opts.backUrl.trim() : null;
  const analyzeUrl = opts.analyzeUrl || analyzePsaCenteringUrl;
  const fetchImage = opts.fetchImage || fetchImageBufferTryLarge;
  const onMetricsChange = typeof opts.onMetricsChange === 'function' ? opts.onMetricsChange : null;
  const onClose = typeof opts.onClose === 'function' ? opts.onClose : null;

  const sideData = {
    front: opts.frontData ? { ...opts.frontData } : null,
    back: opts.backData ? { ...opts.backData } : null,
  };
  const sideBlobUrls = { front: null, back: null };
  const showOverlayBySide = { front: true, back: false };

  let currentSide = opts.initialSide === 'back' && backUrl ? 'back' : 'front';
  let closed = false;
  let reqSeq = 0;
  let activeOverlay = null; // { svg, sync, state, rafId, ro }
  let activeState = null;

  const titleEl = el('div', { className: 'psa-cf-cl-lb-title' }, title);
  const subParts = [];
  if (gradeLabel) subParts.push(`PSA ${gradeLabel}`);
  if (cert) subParts.push(`#${cert}`);
  const subEl = el('div', { className: 'psa-cf-cl-lb-sub' }, subParts.join(' · '));
  const titleWrap = el('div', { className: 'psa-cf-cl-lb-title-wrap' }, titleEl, subEl);

  const frontTabBtn = el('button', {
    type: 'button',
    className: 'psa-cf-cl-lb-tab',
    role: 'tab',
    'aria-selected': currentSide === 'front' ? 'true' : 'false',
    dataset: { side: 'front' },
  }, 'Front');
  const backTabBtn = backUrl
    ? el('button', {
      type: 'button',
      className: 'psa-cf-cl-lb-tab',
      role: 'tab',
      'aria-selected': currentSide === 'back' ? 'true' : 'false',
      dataset: { side: 'back' },
    }, 'Back')
    : null;
  const tabsWrap = backTabBtn
    ? el('div', { className: 'psa-cf-cl-lb-tabs', role: 'tablist', 'aria-label': 'Card side' }, frontTabBtn, backTabBtn)
    : null;

  const closeBtn = el('button', {
    type: 'button',
    className: 'psa-cf-cl-lb-close',
    'aria-label': 'Close centering inspector',
    title: 'Close (Esc)',
  }, '×');

  const head = el('div', { className: 'psa-cf-cl-lb-head' }, titleWrap, tabsWrap, closeBtn);

  const imgEl = el('img', {
    className: 'psa-cf-cl-lb-img',
    alt: `${title} (${currentSide})`,
    hidden: true,
    draggable: false,
  });
  const statusEl = el('div', { className: 'psa-cf-cl-lb-status' }, 'Loading full-res scan…');
  const stage = el('div', { className: 'psa-cf-cl-lb-stage' }, imgEl, statusEl);

  // Bottom HUD reuses `#psa-cf-lb-hud` so existing PSA HUD CSS + hover-loupe suppression work seamlessly
  const hudSideEl = el('span', { className: 'psa-cf-lb-side' }, 'Front');
  const hudGradeEl = el('span', { className: 'psa-cf-psa-grade' }, '—');
  const hudLrEl = el('span', { className: 'psa-cf-lb-metric' }, 'L/R —');
  const hudTbEl = el('span', { className: 'psa-cf-lb-metric' }, 'T/B —');
  const hudNoteEl = el('span', { className: 'psa-cf-cl-lb-note', hidden: true });
  const toggleBtn = el('button', { type: 'button', className: 'psa-cf-lb-btn' }, showOverlayBySide[currentSide] !== false ? 'Hide Guides' : 'Show Guides');
  const resetBtn = el('button', { type: 'button', className: 'psa-cf-lb-btn', disabled: true }, 'Reset');
  const hud = el(
    'div',
    { id: 'psa-cf-lb-hud', className: 'psa-cf-cl-lb-hud' },
    hudSideEl,
    hudGradeEl,
    hudLrEl,
    hudTbEl,
    hudNoteEl,
    el('div', { className: 'psa-cf-lb-actions' }, toggleBtn, resetBtn),
  );

  const modal = el(
    'div',
    {
      id: 'psa-cf-cl-lb',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': `${title} Centering Inspector`,
    },
    head,
    stage,
    hud,
  );

  function cleanupActiveOverlay() {
    if (!activeOverlay) return;
    if (activeOverlay.rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(activeOverlay.rafId);
    }
    if (activeOverlay.ro) {
      try { activeOverlay.ro.disconnect(); } catch { /* ignore */ }
    }
    if (activeOverlay.onResize) {
      window.removeEventListener('resize', activeOverlay.onResize);
    }
    if (activeOverlay.onLoad) {
      imgEl.removeEventListener('load', activeOverlay.onLoad);
    }
    if (activeOverlay.sync && typeof activeOverlay.sync.destroy === 'function') {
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
    frontTabBtn.setAttribute('aria-selected', currentSide === 'front' ? 'true' : 'false');
    if (backTabBtn) {
      backTabBtn.setAttribute('aria-selected', currentSide === 'back' ? 'true' : 'false');
    }
    hudSideEl.textContent = currentSide === 'back' ? 'Back' : 'Front';
  }

  function refreshHud(notifyParent = false) {
    const st = activeState;
    hudSideEl.textContent = currentSide === 'back' ? 'Back' : 'Front';
    if (!st || !st.curLines || !st.slab) {
      hudGradeEl.textContent = '—';
      hudGradeEl.className = 'psa-cf-psa-grade';
      hudLrEl.textContent = 'L/R —';
      hudTbEl.textContent = 'T/B —';
      hudNoteEl.hidden = true;
      toggleBtn.disabled = true;
      toggleBtn.textContent = showOverlayBySide[currentSide] !== false ? 'Hide Guides' : 'Show Guides';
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
    toggleBtn.textContent = st.showOverlay ? 'Hide Guides' : 'Show Guides';
    resetBtn.disabled = !st.adjusted;
    if (activeOverlay && activeOverlay.svg) {
      activeOverlay.svg.style.display = st.showOverlay ? '' : 'none';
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
        adjusted: Boolean(st.adjusted),
      });
    }
  }

  function mountInteractiveOverlay(data, srcForLoupe) {
    cleanupActiveOverlay();
    if (closed || !data || !data.slab || !data.width || !data.height) return;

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
      notify: () => refreshHud(true),
    };
    activeState = state;

    const svg = svgEl('svg', {
      class: 'psa-cf-lb-svg',
      viewBox: `0 0 ${state.width} ${state.height}`,
      preserveAspectRatio: 'none',
    });
    modal.appendChild(svg);

    const sync = populateDraggableSvgLines(svg, state, {
      inline: false,
      imgEl,
      getRect: () => getPaintedImgRect(imgEl),
      mountRoot: document.body,
    });

    const syncRect = () => {
      if (closed || !activeOverlay || activeOverlay.svg !== svg) return;
      const rect = getPaintedImgRect(imgEl);
      if (!rect || rect.width < 40 || rect.height < 40) {
        svg.style.visibility = 'hidden';
        return;
      }
      svg.style.visibility = '';
      svg.style.left = `${rect.left}px`;
      svg.style.top = `${rect.top}px`;
      svg.style.width = `${rect.width}px`;
      svg.style.height = `${rect.height}px`;
    };

    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(syncRect) : null;
    if (ro) {
      ro.observe(imgEl);
      ro.observe(stage);
    }
    const onLoad = () => {
      syncRect();
      if (sync) sync.syncAll();
    };
    const onResize = () => syncRect();
    imgEl.addEventListener('load', onLoad);
    window.addEventListener('resize', onResize, { passive: true });

    let rafId = 0;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        syncRect();
        if (sync) sync.syncAll();
      });
    }

    activeOverlay = { svg, sync, state, rafId, ro, onLoad, onResize };
    syncRect();
    refreshHud(false);
  }

  async function loadSide(side) {
    const targetSide = side === 'back' && backUrl ? 'back' : 'front';
    const targetUrl = targetSide === 'back' ? backUrl : frontUrl;
    currentSide = targetSide;
    updateTabSelection();
    cleanupActiveOverlay();
    refreshHud(false);

    if (!targetUrl) {
      imgEl.hidden = true;
      statusEl.textContent = `No full-res ${targetSide} scan available for this cert.`;
      statusEl.hidden = false;
      return;
    }

    const myReq = ++reqSeq;
    const existingData = sideData[targetSide];
    imgEl.hidden = true;
    imgEl.alt = `${title} (${targetSide})`;
    statusEl.textContent = existingData
      ? `Loading full-res ${targetSide} scan…`
      : `Analyzing ${targetSide} centering…`;
    statusEl.hidden = false;

    try {
      let data = existingData;
      let displaySrc = sideBlobUrls[targetSide];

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
            adjusted: Boolean(summary.adjusted),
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
          // Fall back to direct image URL if GM arraybuffer fetch fails inside lightbox
        }
      }

      if (closed || myReq !== reqSeq) return;
      const finalSrc = displaySrc || (data && data.url) || targetUrl;
      imgEl.src = finalSrc;
      imgEl.hidden = false;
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
    if (side === 'back' && !backUrl) return Promise.resolve();
    if (side === currentSide && activeState) return Promise.resolve();
    return loadSide(side);
  }

  frontTabBtn.addEventListener('click', () => switchSide('front'));
  if (backTabBtn) {
    backTabBtn.addEventListener('click', () => switchSide('back'));
  }

  toggleBtn.addEventListener('click', (e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    if (!activeState) return;
    activeState.showOverlay = !activeState.showOverlay;
    showOverlayBySide[activeState.sideKey || currentSide] = activeState.showOverlay;
    refreshHud(false);
  });

  resetBtn.addEventListener('click', (e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    if (!activeState) return;
    resetCenteringLines(activeState);
    refreshHud(true);
  });

  const onBackdropClick = (e) => {
    if (e && (e.target === modal || e.target === stage)) {
      close();
    }
  };
  modal.addEventListener('click', onBackdropClick);
  closeBtn.addEventListener('click', () => close());

  const onKeyDown = (e) => {
    if (e && e.key === 'Escape') {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      close();
    }
  };
  window.addEventListener('keydown', onKeyDown, true);

  function close() {
    if (closed) return;
    closed = true;
    reqSeq++;
    window.removeEventListener('keydown', onKeyDown, true);
    modal.removeEventListener('click', onBackdropClick);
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
    getState: () => ({
      closed,
      side: currentSide,
      showOverlay: activeState ? activeState.showOverlay : showOverlayBySide[currentSide],
      adjusted: activeState ? Boolean(activeState.adjusted) : false,
      front: sideData.front,
      back: sideData.back,
      metrics: activeState && activeState.curLines && activeState.slab
        ? computeCenteringMetrics(activeState.curLines, activeState.slab, activeState.sideKey)
        : null,
    }),
  };
  activeInspector = handle;

  // Kick off initial side load asynchronously
  loadSide(currentSide);

  return handle;
}
