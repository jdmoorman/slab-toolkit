/**
 * Minimal, Trusted-Types-safe Shadow DOM live slab scanner overlay for Card Ladder.
 * Supports two lean modes:
 * - `mode: 'collection'`: multi-slab live tray + optional default Investment/Notes + "Import N Slabs" CTA
 * - `mode: 'quick-comps'`: single-slab lock for PSA/CGC/BGS/SGC -> immediately stops camera, closes, and invokes `onSelect`
 *
 * Supports 4K live camera (`getUserMedia`), Photo capture/upload, and Video Sweep (`extractLuckyVideoFrames`).
 */
import { el, svgEl } from '../ui/dom.js';
import {
  ALL_SCANNER_GRADERS,
  buildCardLadderCertCsv,
  cardLadderCertGrader,
  isValidCardLadderCert,
} from './graders.js';
import { createMultiSlabWorkerBridge, measureHorizSharpness } from './multi-slab.js';
import { extractLuckyVideoFrames } from './video.js';
import { SCANNER_OVERLAY_CSS } from './overlay-styles.js';

export const OVERLAY_HOST_ID = 'psa-cf-slab-scanner-host';

const CAMERA_CONSTRAINTS_LADDER = [
  { video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false },
  { video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false },
  { video: { facingMode: { ideal: 'environment' } }, audio: false },
  { video: true, audio: false },
];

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

function makeCloseIcon() {
  return makeIcon([
    ['path', { d: 'M18 6 6 18' }],
    ['path', { d: 'm6 6 12 12' }],
  ], 18);
}

function makeCameraIcon() {
  return makeIcon([
    ['path', { d: 'M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z' }],
    ['circle', { cx: '12', cy: '13', r: '3' }],
  ], 16);
}

function makeVideoIcon() {
  return makeIcon([
    ['path', { d: 'm16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5' }],
    ['rect', { x: '2', y: '6', width: '14', height: '12', rx: '2' }],
  ], 16);
}

function makeUploadIcon() {
  return makeIcon([
    ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
    ['polyline', { points: '17 8 12 3 7 8' }],
    ['line', { x1: '12', x2: '12', y1: '3', y2: '15' }],
  ], 15);
}

/** Returns `{ ok, clGrader }` indicating whether Card Ladder accepts this grader + cert format. */
export function checkCardLadderSupport(grader, cert) {
  const clGrader = cardLadderCertGrader(grader);
  if (!clGrader) return { ok: false, clGrader: null };
  return { ok: isValidCardLadderCert(clGrader, String(cert || '').trim()), clGrader };
}

async function decodeImageFile(file) {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(file);
    return {
      src: bmp,
      w: bmp.width,
      h: bmp.height,
      release: () => { try { bmp.close(); } catch { /* ignore */ } },
    };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const node = new Image();
      node.onload = () => resolve(node);
      node.onerror = () => reject(new Error('Could not decode image'));
      node.src = url;
    });
    return {
      src: img,
      w: img.naturalWidth || img.width,
      h: img.naturalHeight || img.height,
      release: () => { img.src = ''; URL.revokeObjectURL(url); },
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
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

let activeOverlay = null;

/**
 * Open the full-screen Shadow DOM slab scanner overlay.
 */
export function openSlabScannerOverlay(options = {}) {
  if (activeOverlay) {
    activeOverlay.close();
  }

  const mode = options.mode === 'quick-comps' ? 'quick-comps' : 'collection';
  const allowedGraders = options.allowedGraders || ALL_SCANNER_GRADERS;
  const onImport = typeof options.onImport === 'function' ? options.onImport : null;
  const onSelect = typeof options.onSelect === 'function' ? options.onSelect : null;
  const onClose = typeof options.onClose === 'function' ? options.onClose : null;
  const bridge = options.bridge || createMultiSlabWorkerBridge();
  const extractVideoFn = options.extractVideo || extractLuckyVideoFrames;
  const getUserMediaFn = options.getUserMedia
    || (typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'
      ? (c) => navigator.mediaDevices.getUserMedia(c)
      : null);

  let closed = false;
  let importing = false;
  let busyFile = false;
  let stream = null;
  let scanTimer = null;
  let scanInFlight = false;
  let sharpCanvas = null;
  let sharpCtx = null;
  let frameCanvas = null;
  let frameCtx = null;
  let lastDetections = [];
  let lastCandidateLabels = [];
  let lastFrameW = 0;
  let lastFrameH = 0;
  const scannedByKey = new Map(); // `${grader}:${cert}` -> { grader, cert, importable, clGrader }

  // Body scroll lock (restore exact previous inline value on close)
  const prevBodyOverflow = document.body ? document.body.style.overflow : '';
  if (document.body) document.body.style.overflow = 'hidden';

  const host = el('div', { id: OVERLAY_HOST_ID, dataset: { mode } });
  const shadow = host.attachShadow({ mode: 'open' });
  const styleNode = el('style', {}, SCANNER_OVERLAY_CSS);

  const statusPill = el('span', { className: 'ov-pill' }, mode === 'quick-comps' ? 'Quick Comps' : 'Collection');
  const closeBtn = el('button', {
    type: 'button',
    className: 'ov-close',
    'aria-label': 'Close slab scanner',
    title: 'Close (Esc)',
  }, makeCloseIcon());

  const header = el(
    'div',
    { className: 'ov-header' },
    el(
      'div',
      { className: 'ov-title-wrap' },
      makeScanBarcodeIcon(18),
      el('h2', { className: 'ov-title' }, mode === 'quick-comps' ? 'Scan Slab for Comps' : 'Scan Slabs to Collection'),
      statusPill,
    ),
    closeBtn,
  );

  const videoEl = el('video', { className: 'ov-video', playsinline: '', muted: '', autoplay: '' });
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.autoplay = true;

  const overlaySvg = svgEl('svg', { class: 'ov-svg', preserveAspectRatio: 'xMidYMid slice' });
  const hintPill = el('div', { className: 'ov-hint' }, 'Starting camera…');

  const fallbackBox = el(
    'div',
    { className: 'ov-fallback', hidden: true },
    makeCameraIcon(),
    el('div', { className: 'ov-fallback-title' }, 'Live camera unavailable'),
    el('div', { className: 'ov-fallback-sub' }, 'Use Take Photo or Video Sweep below to scan slabs.'),
  );

  const progressLabel = el('div', { className: 'ov-progress-label' }, '');
  const progressFill = el('div', { className: 'ov-progress-fill' });
  const progressBox = el(
    'div',
    { className: 'ov-progress', hidden: true },
    progressLabel,
    el('div', { className: 'ov-progress-track' }, progressFill),
  );

  const stage = el('div', { className: 'ov-stage' }, videoEl, overlaySvg, hintPill, fallbackBox, progressBox);

  const noticeBar = el('div', { className: 'ov-notice', hidden: true, role: 'status' });

  const photoInput = el('input', {
    type: 'file',
    accept: 'image/*',
    capture: 'environment',
    className: 'ov-file-input',
    'aria-label': 'Take photo or upload slab image',
  });
  const photoBtn = el('button', { type: 'button', className: 'ov-btn' }, makeCameraIcon(), 'Photo');
  photoBtn.addEventListener('click', () => photoInput.click());

  const videoInput = el('input', {
    type: 'file',
    accept: 'video/*',
    className: 'ov-file-input',
    'aria-label': 'Upload slab video sweep',
  });
  const videoBtn = el('button', { type: 'button', className: 'ov-btn' }, makeVideoIcon(), 'Video Sweep');
  videoBtn.addEventListener('click', () => videoInput.click());

  const controls = el('div', { className: 'ov-controls' }, photoBtn, photoInput, videoBtn, videoInput);

  // Collection mode tray vs quick-comps footer
  let traySummary = null;
  let traySkipped = null;
  let clearBtn = null;
  let chipsWrap = null;
  let investmentInput = null;
  let notesInput = null;
  let importBtn = null;
  let footerNode = null;

  if (mode === 'collection') {
    traySummary = el('span', { className: 'ov-tray-summary' }, '0 slabs scanned');
    traySkipped = el('span', { className: 'ov-tray-skipped', hidden: true });
    clearBtn = el('button', { type: 'button', className: 'ov-tray-clear', hidden: true }, 'Clear');
    chipsWrap = el('div', { className: 'ov-chips' }, el('span', { className: 'ov-empty' }, 'Point at slabs, take a photo, or upload a video sweep.'));
    investmentInput = el('input', {
      type: 'text',
      inputmode: 'decimal',
      className: 'ov-input',
      placeholder: 'Investment ($)',
      'aria-label': 'Default investment',
    });
    notesInput = el('input', {
      type: 'text',
      className: 'ov-input',
      placeholder: 'Notes (optional)',
      'aria-label': 'Default notes',
    });
    importBtn = el('button', { type: 'button', className: 'ov-btn ov-btn-primary', disabled: true }, makeUploadIcon(), 'Import 0 Slabs');

    footerNode = el(
      'div',
      { className: 'ov-tray' },
      el('div', { className: 'ov-tray-head' }, el('div', {}, traySummary, traySkipped), clearBtn),
      chipsWrap,
      el('div', { className: 'ov-defaults' }, investmentInput, notesInput, importBtn),
    );
  } else {
    footerNode = el(
      'div',
      { className: 'ov-quick-foot' },
      'Point at any PSA, CGC, BGS, or SGC slab — or use Photo / Video Sweep above.',
    );
  }

  const root = el('div', { className: 'ov-root' }, header, stage, noticeBar, controls, footerNode);
  shadow.append(styleNode, root);
  (document.body || document.documentElement).appendChild(host);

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

  function setProgress(visible, label = '', pct = 0) {
    progressBox.hidden = !visible;
    progressLabel.textContent = label;
    progressFill.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  }

  function clearChildren(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function renderSvgOverlay(w, h, detections, candidateLabels) {
    clearChildren(overlaySvg);
    if (!w || !h) return;
    overlaySvg.setAttribute('viewBox', `0 0 ${w} ${h}`);

    const hitBoxes = [];
    const seen = new Set();
    for (const det of detections || []) {
      const box = det.slabBox || det.barcodeBox;
      if (!box) continue;
      const key = det.grader && det.cert ? `${det.grader}:${det.cert}` : null;
      if (key) {
        if (seen.has(key)) continue;
        seen.add(key);
      }
      hitBoxes.push(box);
      overlaySvg.append(
        svgEl('rect', {
          class: 'ov-box-hit',
          x: String(Math.round(box.x)),
          y: String(Math.round(box.y)),
          width: String(Math.round(box.w)),
          height: String(Math.round(box.h)),
          rx: '8',
        }),
        svgEl('text', {
          class: 'ov-box-tag',
          x: String(Math.round(box.x + 8)),
          y: String(Math.max(18, Math.round(box.y + 20))),
        }, `${det.grader} #${det.cert}`),
      );
    }

    for (const lbl of candidateLabels || []) {
      const cx = lbl.x + lbl.w * 0.5;
      const cy = lbl.y + lbl.h * 0.5;
      const covered = hitBoxes.some((b) => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h);
      if (covered) continue;
      overlaySvg.append(
        svgEl('rect', {
          class: 'ov-box-unread',
          x: String(Math.round(lbl.x)),
          y: String(Math.round(lbl.y)),
          width: String(Math.round(lbl.w)),
          height: String(Math.round(lbl.h)),
          rx: '6',
        }),
      );
    }
  }

  function renderTray() {
    if (mode !== 'collection') return;
    const all = [...scannedByKey.values()];
    const importable = all.filter((c) => c.importable);
    const skipped = all.filter((c) => !c.importable);

    traySummary.textContent = importable.length === 1
      ? '1 slab ready for Card Ladder'
      : `${importable.length} slabs ready for Card Ladder`;

    if (skipped.length > 0) {
      const graders = [...new Set(skipped.map((s) => s.grader))].join('/');
      traySkipped.textContent = `· ${skipped.length} non-importable (${graders})`;
      traySkipped.hidden = false;
    } else {
      traySkipped.hidden = true;
      traySkipped.textContent = '';
    }

    clearBtn.hidden = all.length === 0;
    importBtn.disabled = importing || importable.length === 0;
    clearChildren(importBtn);
    importBtn.append(
      makeUploadIcon(),
      document.createTextNode(
        importing
          ? 'Importing…'
          : `Import ${importable.length} ${importable.length === 1 ? 'Slab' : 'Slabs'}`,
      ),
    );

    clearChildren(chipsWrap);
    if (!all.length) {
      chipsWrap.append(el('span', { className: 'ov-empty' }, 'Point at slabs, take a photo, or upload a video sweep.'));
      return;
    }
    for (const item of all) {
      const key = `${item.grader}:${item.cert}`;
      const rmBtn = el('button', {
        type: 'button',
        className: 'ov-chip-rm',
        'aria-label': `Remove ${item.grader} ${item.cert}`,
      }, '×');
      rmBtn.addEventListener('click', () => {
        scannedByKey.delete(key);
        renderTray();
      });
      const chip = el(
        'span',
        {
          className: 'ov-chip',
          dataset: { key, unsupported: item.importable ? 'false' : 'true' },
          title: item.importable ? `${item.grader} #${item.cert}` : `${item.grader} is not supported by Card Ladder Cert CSV`,
        },
        el('span', { className: 'ov-grader', dataset: { grader: item.grader } }, item.grader),
        document.createTextNode(item.cert),
        rmBtn,
      );
      chipsWrap.append(chip);
    }
  }

  function addDetections(detections, candidateLabels = [], frameW = 0, frameH = 0) {
    if (closed) return 0;
    lastDetections = detections || [];
    lastCandidateLabels = candidateLabels || [];
    if (frameW && frameH) {
      lastFrameW = frameW;
      lastFrameH = frameH;
      renderSvgOverlay(frameW, frameH, lastDetections, lastCandidateLabels);
    }

    let addedCount = 0;
    let unsupportedSeen = null;

    for (const det of lastDetections) {
      if (!det || !det.grader || !det.cert) continue;
      const grader = String(det.grader).trim().toUpperCase();
      const cert = String(det.cert).trim();
      const support = checkCardLadderSupport(grader, cert);

      if (mode === 'quick-comps') {
        if (support.ok) {
          close();
          if (onSelect) onSelect({ grader, cert, clGrader: support.clGrader });
          return 1;
        }
        unsupportedSeen = grader;
        continue;
      }

      const key = `${grader}:${cert}`;
      if (!scannedByKey.has(key)) {
        scannedByKey.set(key, { grader, cert, importable: support.ok, clGrader: support.clGrader });
        addedCount++;
      }
      if (!support.ok) unsupportedSeen = grader;
    }

    if (mode === 'quick-comps' && unsupportedSeen) {
      showNotice(`${unsupportedSeen} slabs aren't supported by Card Ladder cert lookup (PSA, CGC, BGS, SGC only).`, 'warn');
    } else if (mode === 'collection') {
      if (addedCount > 0) {
        renderTray();
        setHint(`Locked ${scannedByKey.size} ${scannedByKey.size === 1 ? 'slab' : 'slabs'}`, 'ok');
      }
      if (unsupportedSeen) {
        showNotice(`${unsupportedSeen} slabs will be skipped on import — Card Ladder Cert CSV supports PSA, CGC, BGS, and SGC.`, 'warn');
      }
    }
    return addedCount;
  }

  async function handlePhotoFile(file) {
    if (!file || closed || busyFile) return;
    busyFile = true;
    showNotice('');
    setProgress(true, 'Scanning photo…', 35);
    let photo = null;
    try {
      photo = await decodeImageFile(file);
      const res = await bridge.scan(photo.src, {
        allowed: allowedGraders,
        thorough: true,
        scanLabels: true,
        detectLabels: true,
      });
      if (closed) return;
      const added = addDetections(res.detections, res.candidateLabels, photo.w, photo.h);
      if (closed) return;
      if (!res.detections.length) {
        showNotice('No readable slab barcodes found in that photo. Try a sharper angle or closer crop.', 'warn');
      } else if (mode === 'collection' && added === 0) {
        setHint('All slabs in photo already in tray', 'ok');
      }
    } catch (err) {
      if (!closed) showNotice(`Photo scan failed: ${(err && err.message) || String(err)}`, 'error');
    } finally {
      if (photo) photo.release();
      busyFile = false;
      if (!closed) setProgress(false);
      photoInput.value = '';
    }
  }

  async function handleVideoFile(file) {
    if (!file || closed || busyFile) return;
    busyFile = true;
    showNotice('');
    setProgress(true, 'Selecting sharpest frames from video…', 8);
    try {
      const extracted = await extractVideoFn(file, {
        isCancelled: () => closed,
        onProgress: (p) => {
          if (closed) return;
          const frac = p.total > 0 ? p.current / p.total : (p.durationSec > 0 ? p.timeSec / p.durationSec : 0.25);
          setProgress(true, `Analyzing video (${p.selectedCount} sharp frames)…`, 8 + frac * 42);
        },
      });
      if (closed) return;
      if (!extracted || !extracted.ok || !extracted.frames || !extracted.frames.length) {
        showNotice('Could not extract usable frames from that video.', 'warn');
        return;
      }

      let totalFound = 0;
      for (let i = 0; i < extracted.frames.length; i++) {
        if (closed) return;
        const f = extracted.frames[i];
        setProgress(
          true,
          `Scanning sharp frame ${i + 1} / ${extracted.frames.length}…`,
          50 + ((i + 1) / extracted.frames.length) * 50,
        );
        let frameObj = null;
        try {
          frameObj = f.src
            ? { src: f.src, w: f.src.width || extracted.width, h: f.src.height || extracted.height, release: () => {} }
            : await decodeImageFile(f.blob);
          const res = await bridge.scan(frameObj.src, {
            allowed: allowedGraders,
            thorough: false,
            scanLabels: (f.hSharp || 0) >= 30,
            detectLabels: true,
          });
          if (closed) return;
          totalFound += res.detections.length;
          addDetections(res.detections, res.candidateLabels, frameObj.w, frameObj.h);
          if (closed) return;
        } finally {
          if (frameObj) frameObj.release();
        }
      }
      if (!closed && totalFound === 0) {
        showNotice('No readable slab barcodes found in that video sweep. Pan slower and hold steady over labels.', 'warn');
      }
    } catch (err) {
      if (!closed) showNotice(`Video sweep failed: ${(err && err.message) || String(err)}`, 'error');
    } finally {
      busyFile = false;
      if (!closed) setProgress(false);
      videoInput.value = '';
    }
  }

  photoInput.addEventListener('change', () => {
    const file = photoInput.files && photoInput.files[0];
    if (file) handlePhotoFile(file);
  });

  videoInput.addEventListener('change', () => {
    const file = videoInput.files && videoInput.files[0];
    if (file) handleVideoFile(file);
  });

  if (mode === 'collection') {
    clearBtn.addEventListener('click', () => {
      scannedByKey.clear();
      showNotice('');
      renderTray();
    });

    importBtn.addEventListener('click', async () => {
      if (importing || closed) return;
      const cards = [...scannedByKey.values()].map((c) => ({ grader: c.grader, cert: c.cert }));
      const investment = investmentInput.value.trim();
      const notes = notesInput.value.trim();
      const built = buildCardLadderCertCsv(cards, { investment, notes });
      if (!built.imported.length) {
        showNotice('No Card Ladder-supported slabs to import.', 'warn');
        return;
      }
      importing = true;
      showNotice('');
      renderTray();
      try {
        if (onImport) {
          await onImport({
            cards: built.imported,
            csv: built.csv,
            imported: built.imported,
            skipped: built.skipped,
            investment,
            notes,
          });
        }
        if (!closed) close();
      } catch (err) {
        importing = false;
        if (!closed) {
          renderTray();
          showNotice((err && err.message) || 'Failed to hand off CSV to Card Ladder.', 'error');
        }
      }
    });
  }

  async function tickLiveCamera() {
    if (closed || !stream || scanInFlight || busyFile) return;
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    if (!vw || !vh) return;

    scanInFlight = true;
    try {
      // Fast sharpness probe to coach user to hold steady on blurry frames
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

      setHint(mode === 'quick-comps' ? 'Scanning slab…' : 'Pan slowly across slabs…');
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

      try {
        const res = await bridge.scan(src, {
          allowed: allowedGraders,
          thorough: false,
          scanLabels: sharp >= 28,
          detectLabels: true,
        });
        if (!closed) addDetections(res.detections, res.candidateLabels, vw, vh);
      } finally {
        if (releaseBmp) releaseBmp();
      }
    } catch {
      // Ignore transient frame decode errors in live loop
    } finally {
      scanInFlight = false;
    }
  }

  async function startCamera() {
    if (!getUserMediaFn) {
      videoEl.hidden = true;
      fallbackBox.hidden = false;
      setHint('Use Photo or Video Sweep below', 'warn');
      return;
    }
    try {
      bridge.warm().catch(() => {});
      const mediaStream = await acquireCameraStream(getUserMediaFn);
      if (closed) {
        for (const t of mediaStream.getTracks ? mediaStream.getTracks() : []) {
          try { t.stop(); } catch { /* ignore */ }
        }
        return;
      }
      stream = mediaStream;
      videoEl.srcObject = stream;
      if (typeof videoEl.play === 'function') {
        try { await videoEl.play(); } catch { /* autoplay policy fallback */ }
      }
      if (closed) return;
      setHint(mode === 'quick-comps' ? 'Point at a slab barcode or QR' : 'Pan slowly across slabs');
      scanTimer = setInterval(tickLiveCamera, 280);
    } catch {
      if (closed) return;
      videoEl.hidden = true;
      fallbackBox.hidden = false;
      setHint('Camera unavailable — use Photo or Video below', 'warn');
    }
  }

  function onKeyDown(ev) {
    if (ev && ev.key === 'Escape') {
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      close();
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    if (activeOverlay === handle) activeOverlay = null;
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    if (stream) {
      const tracks = typeof stream.getTracks === 'function' ? stream.getTracks() : [];
      for (const track of tracks) {
        try { track.stop(); } catch { /* ignore */ }
      }
      stream = null;
    }
    videoEl.srcObject = null;
    if (sharpCanvas) { sharpCanvas.width = 0; sharpCanvas.height = 0; sharpCanvas = null; }
    if (frameCanvas) { frameCanvas.width = 0; frameCanvas.height = 0; frameCanvas = null; }
    try { bridge.terminate(); } catch { /* ignore */ }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('keydown', onKeyDown, true);
    }
    if (document.body) document.body.style.overflow = prevBodyOverflow;
    if (host.parentNode) host.remove();
    if (onClose) onClose();
  }

  closeBtn.addEventListener('click', close);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', onKeyDown, true);
  }

  const handle = {
    host,
    shadowRoot: shadow,
    close,
    addDetections,
    handlePhotoFile,
    handleVideoFile,
    getState: () => ({
      closed,
      mode,
      scanned: [...scannedByKey.values()],
      lastFrameW,
      lastFrameH,
    }),
  };

  activeOverlay = handle;
  startCamera();
  return handle;
}
