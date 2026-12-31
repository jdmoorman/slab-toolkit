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
  const centeringEnabled = opts.centeringEnabled !== false;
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
  let pinchState = null; // { startDist, startZoom, startTx, startTy, startMidX, startMidY }
  let panState = null;   // { kind: 'touch'|'mouse', startX, startY, startTx, startTy, moved }

  const imgEl = el('img', {
    className: 'psa-cf-cl-lb-img',
    alt: `${title} (${currentSide})`,
    hidden: true,
    draggable: false,
  });
  const mediaWrap = el('div', { className: 'psa-cf-cl-lb-media', hidden: true }, imgEl);
  const statusEl = el('div', { className: 'psa-cf-cl-lb-status' }, 'Loading full-res scan…');
  const stage = el('div', { className: 'psa-cf-cl-lb-stage' }, mediaWrap, statusEl);

  // Bottom HUD reuses `#psa-cf-lb-hud` so existing PSA HUD CSS + hover-loupe suppression work seamlessly
  const hudSideEl = el('span', { className: 'psa-cf-lb-side', hidden: !centeringEnabled }, currentSide === 'back' ? 'Back' : 'Front');
  const hudGradeEl = el('span', { className: 'psa-cf-psa-grade', hidden: !centeringEnabled }, '—');
  const hudLrEl = el('span', { className: 'psa-cf-lb-metric', hidden: !centeringEnabled }, 'L/R —');
  const hudTbEl = el('span', { className: 'psa-cf-lb-metric', hidden: !centeringEnabled }, 'T/B —');
  const hudNoteEl = el('span', { className: 'psa-cf-cl-lb-note', hidden: true });
  const zoomResetBtn = el('button', {
    type: 'button',
    className: 'psa-cf-cl-lb-zoom-btn',
    hidden: true,
    title: 'Reset zoom to 1×',
    'aria-label': 'Reset zoom to 1×',
  }, '1.0×');
  const toggleBtn = el('button', { type: 'button', className: 'psa-cf-lb-btn', hidden: !centeringEnabled }, showOverlayBySide[currentSide] !== false ? 'Hide Guides' : 'Show Guides');
  const resetBtn = el('button', { type: 'button', className: 'psa-cf-lb-btn', disabled: true, hidden: !centeringEnabled }, 'Reset');
  const hud = el(
    'div',
    { id: 'psa-cf-lb-hud', className: 'psa-cf-cl-lb-hud psa-cf-lb-hud', hidden: !centeringEnabled },
    hudSideEl,
    hudGradeEl,
    hudLrEl,
    hudTbEl,
    hudNoteEl,
    el('div', { className: 'psa-cf-lb-actions' }, zoomResetBtn, toggleBtn, resetBtn),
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

  function isLineDragging() {
    return Boolean(activeOverlay && activeOverlay.sync && typeof activeOverlay.sync.isDragging === 'function' && activeOverlay.sync.isDragging());
  }

  function isLineTarget(node) {
    return Boolean(node && typeof node.closest === 'function' && node.closest('.psa-cf-ctr-line-grp'));
  }

  function clampZoomVal(z) {
    return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number.isFinite(z) ? z : 1));
  }

  function getStageCenter() {
    const r = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
    if (r && r.width > 0 && r.height > 0) {
      return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
    }
    const vw = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 400;
    const vh = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 700;
    return { cx: vw / 2, cy: vh / 2, w: vw, h: vh };
  }

  function clampPan(nx, ny, z) {
    if (z <= 1.001) return { x: 0, y: 0 };
    const baseW = fittedW || (typeof mediaWrap.getBoundingClientRect === 'function' ? mediaWrap.getBoundingClientRect().width / z : 0) || 320;
    const baseH = fittedH || (typeof mediaWrap.getBoundingClientRect === 'function' ? mediaWrap.getBoundingClientRect().height / z : 0) || 520;
    const maxX = Math.max(48, (baseW * (z - 1)) / 2 + 48);
    const maxY = Math.max(48, (baseH * (z - 1)) / 2 + 48);
    return {
      x: Math.max(-maxX, Math.min(maxX, Number.isFinite(nx) ? nx : 0)),
      y: Math.max(-maxY, Math.min(maxY, Number.isFinite(ny) ? ny : 0)),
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
      mediaWrap.setAttribute('data-zoomed', '1');
    } else {
      mediaWrap.style.transform = '';
      mediaWrap.removeAttribute('data-zoomed');
    }
    if (panState && panState.moved) mediaWrap.setAttribute('data-panning', '1');
    else mediaWrap.removeAttribute('data-panning');

    const zoomed = zoom > 1.02;
    zoomResetBtn.hidden = !zoomed;
    if (zoomed) {
      const label = `${zoom.toFixed(1)}×`;
      zoomResetBtn.textContent = label;
      zoomResetBtn.setAttribute('aria-label', `Zoom ${label}. Tap to reset to 1×.`);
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
    const natW = (imgEl.naturalWidth || 0) || (st && st.width) || 0;
    const natH = (imgEl.naturalHeight || 0) || (st && st.height) || 0;
    const sr = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : null;
    if (!natW || !natH || !sr || sr.width <= 0 || sr.height <= 0) {
      fittedW = 0;
      fittedH = 0;
      mediaWrap.removeAttribute('data-fitted');
      mediaWrap.style.width = '';
      mediaWrap.style.height = '';
      return;
    }
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(stage) : null;
    const padL = cs ? (parseFloat(cs.paddingLeft) || 0) : 0;
    const padR = cs ? (parseFloat(cs.paddingRight) || 0) : 0;
    const padT = cs ? (parseFloat(cs.paddingTop) || 0) : 0;
    const padB = cs ? (parseFloat(cs.paddingBottom) || 0) : 0;
    const availW = Math.max(40, sr.width - padL - padR);
    const availH = Math.max(40, sr.height - padT - padB);
    const scale = Math.min(availW / natW, availH / natH);
    fittedW = Math.max(40, Math.round(natW * scale * 10) / 10);
    fittedH = Math.max(40, Math.round(natH * scale * 10) / 10);
    mediaWrap.style.width = `${fittedW}px`;
    mediaWrap.style.height = `${fittedH}px`;
    mediaWrap.setAttribute('data-fitted', '1');
    applyTransform();
  }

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
      if (activeOverlay.vv && typeof activeOverlay.vv.removeEventListener === 'function') {
        activeOverlay.vv.removeEventListener('resize', activeOverlay.onResize);
      }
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
    if (!centeringEnabled) {
      hud.hidden = zoom <= 1.02;
      return;
    }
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

  function mountMediaLayout(svg = null, sync = null, state = null) {
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(fitMediaBox) : null;
    if (ro) {
      ro.observe(stage);
    }
    const vv = typeof window !== 'undefined' && window.visualViewport ? window.visualViewport : null;
    const onLoad = () => {
      fitMediaBox();
      if (sync) sync.syncAll();
    };
    const onResize = () => fitMediaBox();
    imgEl.addEventListener('load', onLoad);
    window.addEventListener('resize', onResize, { passive: true });
    if (vv && typeof vv.addEventListener === 'function') {
      vv.addEventListener('resize', onResize, { passive: true });
    }

    let rafId = 0;
    if (typeof requestAnimationFrame === 'function') {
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
      notify: () => refreshHud(true),
    };
    activeState = state;

    // Co-mounted inside `.psa-cf-cl-lb-media` with `position: absolute; inset: 0; width: 100%; height: 100%`
    // so img + SVG share one single GPU transform and can never desync under pinch-to-zoom.
    const svg = svgEl('svg', {
      class: 'psa-cf-lb-svg psa-cf-cl-lb-svg',
      viewBox: `0 0 ${state.width} ${state.height}`,
      preserveAspectRatio: 'none',
    });
    mediaWrap.appendChild(svg);

    const sync = populateDraggableSvgLines(svg, state, {
      inline: false,
      imgEl,
      getRect: () => getPaintedImgRect(imgEl),
      mountRoot: document.body,
    });

    mountMediaLayout(svg, sync, state);
  }

  async function loadSide(side) {
    const targetSide = side === 'back' && backUrl ? 'back' : 'front';
    const targetUrl = targetSide === 'back' ? backUrl : frontUrl;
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
    statusEl.textContent = (!centeringEnabled || existingData)
      ? `Loading full-res ${targetSide} scan…`
      : `Analyzing ${targetSide} centering…`;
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
            // Fall back to direct image URL if GM arraybuffer fetch fails inside lightbox
          }
        }
        if (closed || myReq !== reqSeq) return;
        const finalSrc = displaySrc || targetUrl;
        imgEl.src = finalSrc;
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
    if (side === 'back' && !backUrl) return Promise.resolve();
    if (side === currentSide && (activeState || activeOverlay)) return Promise.resolve();
    return loadSide(side);
  }

  // Dedicated lightbox pinch-to-zoom (1x-6x), 1-finger pan, wheel zoom, and double-tap zoom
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
        startMidY: midY,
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
          kind: 'touch',
          startX: t.clientX,
          startY: t.clientY,
          startTx: tx,
          startTy: ty,
          moved: false,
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
          startMidY: midY,
        };
      }
      const nextZoom = clampZoomVal(pinchState.startZoom * (dist / pinchState.startDist));
      const { cx, cy } = getStageCenter();
      const ratio = nextZoom / (pinchState.startZoom || 1);
      const startDx = pinchState.startMidX - cx;
      const startDy = pinchState.startMidY - cy;
      tx = (midX - cx) - (startDx - pinchState.startTx) * ratio;
      ty = (midY - cy) - (startDy - pinchState.startTy) * ratio;
      zoom = nextZoom;
      lastGestureAt = Date.now();
      applyTransform();
      return;
    }
    if (panState && panState.kind === 'touch' && e.touches.length === 1 && !isLineDragging()) {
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
      // Smoothly transition remaining single finger into pan if still zoomed in
      if (remaining === 1 && zoom > 1.02 && !isLineDragging()) {
        const t = e.touches[0];
        panState = { kind: 'touch', startX: t.clientX, startY: t.clientY, startTx: tx, startTy: ty, moved: true };
      } else {
        panState = null;
      }
      applyTransform();
    } else if (remaining === 0 && panState && panState.kind === 'touch') {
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
    const factor = Math.exp(-e.deltaY * 0.0025);
    zoomAroundPoint(zoom * factor, e.clientX, e.clientY);
  };

  const onMousePanMove = (e) => {
    if (!panState || panState.kind !== 'mouse') return;
    if (isLineDragging()) {
      panState = null;
      window.removeEventListener('pointermove', onMousePanMove, true);
      window.removeEventListener('pointerup', onMousePanEnd, true);
      window.removeEventListener('pointercancel', onMousePanEnd, true);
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
    if (panState && panState.kind === 'mouse' && panState.moved) {
      lastGestureAt = Date.now();
    }
    panState = null;
    window.removeEventListener('pointermove', onMousePanMove, true);
    window.removeEventListener('pointerup', onMousePanEnd, true);
    window.removeEventListener('pointercancel', onMousePanEnd, true);
    applyTransform();
  };

  const onStagePointerDown = (e) => {
    if (closed || !e || e.pointerType === 'touch' || (e.button && e.button !== 0)) return;
    if (zoom <= 1.02 || isLineDragging() || isLineTarget(e.target)) return;
    if (e.cancelable) e.preventDefault();
    panState = {
      kind: 'mouse',
      startX: e.clientX,
      startY: e.clientY,
      startTx: tx,
      startTy: ty,
      moved: false,
    };
    window.addEventListener('pointermove', onMousePanMove, true);
    window.addEventListener('pointerup', onMousePanEnd, true);
    window.addEventListener('pointercancel', onMousePanEnd, true);
  };

  stage.addEventListener('touchstart', onStageTouchStart, { passive: false });
  stage.addEventListener('touchmove', onStageTouchMove, { passive: false });
  stage.addEventListener('touchend', onStageTouchEnd);
  stage.addEventListener('touchcancel', onStageTouchEnd);
  stage.addEventListener('gesturestart', onStageGesture, { passive: false });
  stage.addEventListener('gesturechange', onStageGesture, { passive: false });
  stage.addEventListener('wheel', onStageWheel, { passive: false });
  stage.addEventListener('pointerdown', onStagePointerDown);

  frontTabBtn.addEventListener('click', () => switchSide('front'));
  if (backTabBtn) {
    backTabBtn.addEventListener('click', () => switchSide('back'));
  }

  zoomResetBtn.addEventListener('click', (e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    resetZoom();
  });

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
    if (Date.now() - lastGestureAt < 250) return;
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
    stage.removeEventListener('touchstart', onStageTouchStart);
    stage.removeEventListener('touchmove', onStageTouchMove);
    stage.removeEventListener('touchend', onStageTouchEnd);
    stage.removeEventListener('touchcancel', onStageTouchEnd);
    stage.removeEventListener('gesturestart', onStageGesture);
    stage.removeEventListener('gesturechange', onStageGesture);
    stage.removeEventListener('wheel', onStageWheel);
    stage.removeEventListener('pointerdown', onStagePointerDown);
    window.removeEventListener('pointermove', onMousePanMove, true);
    window.removeEventListener('pointerup', onMousePanEnd, true);
    window.removeEventListener('pointercancel', onMousePanEnd, true);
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
    resetZoom,
    getState: () => ({
      closed,
      centeringEnabled,
      side: currentSide,
      showOverlay: centeringEnabled ? (activeState ? activeState.showOverlay : showOverlayBySide[currentSide]) : false,
      adjusted: activeState ? Boolean(activeState.adjusted) : false,
      zoom,
      tx,
      ty,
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
