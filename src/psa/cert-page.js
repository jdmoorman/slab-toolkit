import { IMG_TIMEOUT_MS, log, warn } from '../config.js';
import { el, injectCss, svgEl } from '../ui/dom.js';
import { gmRequest, toArrayBuffer } from '../network.js';
import { loadSettings } from '../storage.js';
import { CenteringEngine } from '../centering/engine.js';

// ---------------------------------------------------------------------------
// PSA Cert Page Full-Res Upgrade, Hover Loupe & Optional Centering Overlays
// ---------------------------------------------------------------------------
export function readImageDimensions(buf, targetH = 1600) {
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
        resolve({ width: Math.max(1, Math.round(nw * scale)), height: targetH, natW: nw, natH: nh });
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

export function decodeBlobToCanvas(buf, targetH = 1600) {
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

export async function fetchImageBufferTryLarge(url) {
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

export function buildInitialLines(res, W, H, sideKey) {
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

export function cloneCenteringLines(lines) {
  const out = {};
  for (const s of ['L', 'R', 'T', 'B']) {
    out[s] = { out: { ...lines[s].out }, in: { ...lines[s].in } };
  }
  return out;
}

export function computeCenteringMetrics(lines, slab, sideKey = 'front') {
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

export function resetCenteringLines(state) {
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
let loupeHoverWin = null;
let activePsaCertCleanup = null;

export function hideCenteringLoupe(owner) {
  if (owner && loupeOwner && loupeOwner !== owner) return;
  if (owner === 'hover' && loupeDragging) return;
  loupeOwner = null;
  loupeOwnerState = null;
  if (loupeBox) loupeBox.hidden = true;
}

export function isLoupeTargetVisible(node) {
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

export function findClosestCenteringLine(state, p, maxDist) {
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

export function ensureLoupeHoverTracker() {
  if (loupeHoverWin === window) return;
  loupeHoverWin = window;
  const clearAllHovers = () => {
    for (const t of loupeTargets) {
      if (t.setHover) t.setHover(null, null);
    }
  };
  window.addEventListener('pointermove', (e) => {
    if (loupeDragging || e.pointerType === 'touch') return;
    if (e.target && typeof e.target.closest === 'function' && e.target.closest('#psa-cf-lb-hud, #psa-cf-psa-bar, #psa-cf-mkt-pop, #psa-cf-panel, .psa-cf-cl-lb-head')) {
      clearAllHovers();
      hideCenteringLoupe('hover');
      return;
    }
    let hasLightbox = false;
    for (const t of loupeTargets) {
      const anchorNode = t.svg || t.imgEl;
      if (t.isLightbox && anchorNode && anchorNode.isConnected && isLoupeTargetVisible(t.imgEl || t.svg)) { hasLightbox = true; break; }
    }
    let matched = null;
    for (const t of [...loupeTargets]) {
      const anchorNode = t.svg || t.imgEl;
      if (!anchorNode || !anchorNode.isConnected) { loupeTargets.delete(t); continue; }
      if (hasLightbox && !t.isLightbox) continue;
      if (!t.state.width || !t.state.height) continue;
      const targetImg = t.imgEl || t.state.imgEl;
      if (targetImg && !isLoupeTargetVisible(targetImg)) continue;
      const r = t.getRect ? t.getRect() : anchorNode.getBoundingClientRect();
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
      const anchorNode = matched.t.svg || matched.t.imgEl;
      const mountRoot = (anchorNode && typeof anchorNode.closest === 'function' && anchorNode.closest('dialog')) || document.body;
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

export function ensureCenteringLoupe(mountRoot) {
  const parent = mountRoot || document.body;
  if (!loupeBox || (loupeBox.ownerDocument && loupeBox.ownerDocument !== document)) {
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

export function showCenteringLoupe(state, side, kind, svgPt, clientX, clientY, isDragging, mountRoot, owner) {
  if (!state || !state.width || !state.height) return;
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
  const showLines = !!(state.showOverlay && state.curLines && slab);
  const hasSide = showLines && !!(side && kind && state.curLines[side] && state.curLines[side][kind]);
  const isLR = side === 'L' || side === 'R';
  const cx = Math.min(W, Math.max(0, svgPt.x));
  const cy = Math.min(H, Math.max(0, svgPt.y));

  const win = 96;
  const half = win / 2;
  loupeSvg.setAttribute('viewBox', `${(cx - half).toFixed(2)} ${(cy - half).toFixed(2)} ${win} ${win}`);

  if (showLines) {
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
        elLn.style.display = '';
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
  } else {
    for (const s of ['L', 'R', 'T', 'B']) {
      for (const k of ['out', 'in']) {
        const elLn = loupeLines[`${s}.${k}`];
        if (elLn) elLn.style.display = 'none';
      }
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
export function populateDraggableSvgLines(svg, state, opts = {}) {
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

  const getLoupeMount = () => opts.mountRoot || (typeof svg.closest === 'function' && svg.closest('dialog')) || document.body;
  const activeTouchPointers = new Set();
  let activeDrag = null;

  const abortActiveDrag = (revert) => {
    if (!activeDrag) return;
    const { side, kind, grp, captureEl, pointerId, origA, origAdjusted } = activeDrag;
    activeDrag = null;
    grp.classList.remove('is-dragging');
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', onUp, true);
    try { captureEl.releasePointerCapture(pointerId); } catch (_) {}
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
    if (!e || e.pointerType !== 'touch' || e.pointerId == null) return;
    if (e.isPrimary === true && !activeDrag) activeTouchPointers.clear();
    activeTouchPointers.add(e.pointerId);
    // Second finger landed (pinch-to-zoom) -> immediately abort & revert any single-finger line drag
    if (activeTouchPointers.size >= 2 && activeDrag) {
      abortActiveDrag(true);
    }
  };
  const onGlobalPointerEnd = (e) => {
    if (!e || e.pointerType !== 'touch' || e.pointerId == null) return;
    activeTouchPointers.delete(e.pointerId);
  };
  const onGlobalTouchStart = (e) => {
    if (e && e.touches && e.touches.length >= 2 && activeDrag) {
      abortActiveDrag(true);
    }
  };
  window.addEventListener('pointerdown', onGlobalPointerDown, { capture: true, passive: true });
  window.addEventListener('pointerup', onGlobalPointerEnd, { capture: true, passive: true });
  window.addEventListener('pointercancel', onGlobalPointerEnd, { capture: true, passive: true });
  window.addEventListener('touchstart', onGlobalTouchStart, { capture: true, passive: true });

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
    if (!activeDrag || (activeDrag.pointerId != null && e.pointerId != null && e.pointerId !== activeDrag.pointerId)) return;
    if (e && e.pointerType === 'touch' && e.pointerId != null) {
      activeTouchPointers.delete(e.pointerId);
    }
    if (typeof e.stopPropagation === 'function') e.stopPropagation();
    abortActiveDrag(e.type === 'pointercancel');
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
        if (e.pointerType === 'touch') {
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
          origAdjusted: Boolean(state.adjusted),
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
    isDragging: () => Boolean(activeDrag),
    destroy: () => {
      abortActiveDrag(false);
      activeTouchPointers.clear();
      window.removeEventListener('pointerdown', onGlobalPointerDown, true);
      window.removeEventListener('pointerup', onGlobalPointerEnd, true);
      window.removeEventListener('pointercancel', onGlobalPointerEnd, true);
      window.removeEventListener('touchstart', onGlobalTouchStart, true);
      loupeTargets.delete(loupeEntry);
    },
  };
}

export async function runPsaCertPage() {
  if (activePsaCertCleanup) {
    activePsaCertCleanup();
    activePsaCertCleanup = null;
  }
  injectCss();
  const settings = await loadSettings();
  const guidesEnabled = !!(settings && settings.centeringGuides);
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
    if (!guidesEnabled) {
      const loupeEntry = { svg: null, state, imgEl: lbImg, getRect: () => getPaintedImgRect(lbImg), isLightbox: true };
      loupeTargets.add(loupeEntry);
      ensureLoupeHoverTracker();
      activeLightbox = {
        imgEl: lbImg,
        srcKey,
        state,
        container,
        svg: null,
        hud: null,
        sync: { destroy: () => { loupeTargets.delete(loupeEntry); } },
        refresh: null,
        rafId: 0,
        dragGuard: null,
      };
      return;
    }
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

    const getFixedContainingOffset = (node) => {
      if (!node || node === document.body || node === document.documentElement || typeof getComputedStyle !== 'function') {
        return { x: 0, y: 0 };
      }
      const cs = getComputedStyle(node);
      if (!cs) return { x: 0, y: 0 };
      const hasCb =
        (cs.transform && cs.transform !== 'none')
        || (cs.backdropFilter && cs.backdropFilter !== 'none')
        || (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none')
        || (cs.filter && cs.filter !== 'none')
        || (cs.perspective && cs.perspective !== 'none')
        || (cs.contain && /(?:layout|paint|strict|content)/.test(cs.contain));
      if (!hasCb || typeof node.getBoundingClientRect !== 'function') return { x: 0, y: 0 };
      const cr = node.getBoundingClientRect();
      return {
        x: cr.left + (node.clientLeft || 0),
        y: cr.top + (node.clientTop || 0),
      };
    };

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
        const off = getFixedContainingOffset(container);
        const left = rect.left - off.x;
        const top = rect.top - off.y;
        if (
          !lastRect
          || Math.abs(left - lastRect.left) > 0.25
          || Math.abs(top - lastRect.top) > 0.25
          || Math.abs(rect.width - lastRect.width) > 0.25
          || Math.abs(rect.height - lastRect.height) > 0.25
        ) {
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
    if (guidesEnabled && getComputedStyle(host).position === 'static') host.style.position = 'relative';

    let cardEl = null;
    if (guidesEnabled) {
      const imgRow = host.parentElement;
      const bar = ensureSummaryBar(imgRow);
      cardEl = el('div', { className: 'psa-cf-psa-card' }, el('div', { className: 'psa-cf-psa-status' }, `Measuring image ${idx + 1}…`));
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
      sideKey: idx === 1 ? 'back' : 'front',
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
      notify: null,
    };
    processedImgs.set(imgEl, state);
    activeStates.add(state);
    if (imgKey) stateByKey.set(imgKey, state);

    // Block PSA's native lightbox button click right after dragging any indicator line
    if (guidesEnabled && !host.dataset.psaCfDragGuard) {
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
      if (!guidesEnabled) {
        const dims = await readImageDimensions(fetched.buf, 1600);
        if (state.cancelled || !imgEl.isConnected) return;
        state.width = dims.width;
        state.height = dims.height;
        state.showOverlay = false;
        state.ready = true;
        // Upgrade the page thumbnail directly to PSA's full-resolution scan so inline & lightbox match 1:1
        if (state.hiRes && fetched.url && fetched.url !== src) {
          state.src = fetched.url;
          const fetchedKey = certImgKey(fetched.url);
          if (fetchedKey && !stateByKey.has(fetchedKey)) stateByKey.set(fetchedKey, state);
          imgEl.removeAttribute('srcset');
          imgEl.src = fetched.url;
        }
        const loupeEntry = { svg: null, state, imgEl, getRect: () => getPaintedImgRect(imgEl), isLightbox: false };
        loupeTargets.add(loupeEntry);
        ensureLoupeHoverTracker();
        state.inlineSync = { destroy: () => { loupeTargets.delete(loupeEntry); } };
        syncLightbox();
        return;
      }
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
      warn('PSA page upgrade/centering failed', src, e);
      if (cardEl) cardEl.replaceChildren(el('div', { className: 'psa-cf-psa-status' }, `Could not measure image ${idx + 1}.`));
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
    const vv = typeof window !== 'undefined' && window.visualViewport ? window.visualViewport : null;
    imgEl.addEventListener('load', syncInlinePos);
    window.addEventListener('resize', syncInlinePos, { passive: true });
    if (vv && typeof vv.addEventListener === 'function') {
      vv.addEventListener('resize', syncInlinePos, { passive: true });
      vv.addEventListener('scroll', syncInlinePos, { passive: true });
    }
    state.cleanupInlinePos = () => {
      if (ro) ro.disconnect();
      imgEl.removeEventListener('load', syncInlinePos);
      window.removeEventListener('resize', syncInlinePos);
      if (vv && typeof vv.removeEventListener === 'function') {
        vv.removeEventListener('resize', syncInlinePos);
        vv.removeEventListener('scroll', syncInlinePos);
      }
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
  activePsaCertCleanup = () => {
    mo.disconnect();
    window.removeEventListener('popstate', scanDom);
    for (const st of [...activeStates]) cleanupState(st);
    cleanupLightbox();
    const bar = document.getElementById('psa-cf-psa-bar');
    if (bar) bar.remove();
    currentRow = null;
  };
  log('PSA cert centering active');
}
