/**
 * Card Ladder in-page Shadow DOM Slab Scanner Workspace.
 *
 * Mounts centered inside `<section id="content">` (keeping Card Ladder's sidebar & header
 * live), streams 4K->1080p rear camera / Photo / Video Sweep scans, enriches each slab live
 * via `httpcertlookup` -> `httpprofile`, and lets the user stop the camera to review rows,
 * inspect per-grade Pop Reports, export CSV, or save directly to their Collection.
 */
import { el, svgEl } from '../ui/dom.js';
import {
  ALL_SCANNER_GRADERS,
  SCANNER_GRADER_MAP,
  buildCardLadderCertCsv,
  cardLadderCertGrader,
  isValidCardLadderCert,
} from './graders.js';
import { LIVE_TARGET_ROI, createMultiSlabWorkerBridge, measureHorizSharpness } from './multi-slab.js';
import { extractLuckyVideoFrames } from './video.js';
import { SCANNER_WORKSPACE_CSS } from './overlay-styles.js';
import { lookupCardLadderSlab } from '../cardladder/api.js';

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
  const bridge = options.bridge || createMultiSlabWorkerBridge();
  const extractVideoFn = options.extractVideo || extractLuckyVideoFrames;
  const getUserMediaFn = options.getUserMedia !== undefined
    ? options.getUserMedia
    : (typeof navigator !== 'undefined' && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function'
      ? (c) => navigator.mediaDevices.getUserMedia(c)
      : null);

  let closed = false;
  let cameraActive = options.autoStartCamera !== false;
  let saving = false;
  let busyFile = false;
  let stream = null;
  let scanTimer = null;
  let scanInFlight = false;
  let sharpCanvas = null;
  let sharpCtx = null;
  let frameCanvas = null;
  let frameCtx = null;
  let lastFrameW = 0;
  let lastFrameH = 0;
  let reticlePulseTimer = null;
  let activeLookups = 0;
  const lookupQueue = [];
  const expandedKeys = new Set();

  // Ordered oldest->newest internally; getOrderedItems() reverses to newest-first for display
  const itemsByKey = new Map();
  if (Array.isArray(options.initialItems)) {
    for (let i = options.initialItems.length - 1; i >= 0; i--) {
      const raw = options.initialItems[i];
      if (!raw || !raw.grader || !raw.cert) continue;
      const key = `${String(raw.grader).toUpperCase()}:${String(raw.cert).trim()}`;
      if (!itemsByKey.has(key)) {
        itemsByKey.set(key, { ...raw, key });
      }
    }
  }

  const host = el('div', { id: WORKSPACE_HOST_ID });
  const shadow = host.attachShadow({ mode: 'open' });
  const styleNode = el('style', {}, SCANNER_WORKSPACE_CSS);

  // Header
  const statusPill = el('span', { className: 'ws-status-pill' }, cameraActive ? 'Camera Live' : 'Camera Paused');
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
  const closeWorkspaceBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-ghost',
    'aria-label': 'Close Scan Slabs workspace',
    title: 'Close workspace',
  }, makeCloseIcon(16), 'Close');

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
    el('div', { className: 'ws-header-actions' }, stopCameraBtn, resumeCameraBtn, closeWorkspaceBtn),
  );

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
  reticleBox.style.left = `${LIVE_TARGET_ROI.x * 100}%`;
  reticleBox.style.top = `${LIVE_TARGET_ROI.y * 100}%`;
  reticleBox.style.width = `${LIVE_TARGET_ROI.w * 100}%`;
  reticleBox.style.height = `${LIVE_TARGET_ROI.h * 100}%`;
  const reticleLayer = el(
    'div',
    { className: 'ws-reticle-layer', hidden: true, 'aria-hidden': 'true' },
    reticleBox,
  );

  const overlaySvg = svgEl('svg', { class: 'ws-svg', preserveAspectRatio: 'xMidYMid slice' });
  const hintPill = el('div', { className: 'ws-hint' }, 'Starting camera…');
  const fallbackBox = el(
    'div',
    { className: 'ws-fallback', hidden: true },
    makeCameraIcon(),
    el('div', { className: 'ws-fallback-title' }, 'Live camera unavailable'),
    el('div', { className: 'ws-fallback-sub' }, 'Use Photo or Video Sweep below to scan slabs.'),
  );
  const progressLabel = el('div', { className: 'ws-progress-label' }, '');
  const progressFill = el('div', { className: 'ws-progress-fill' });
  const progressBox = el(
    'div',
    { className: 'ws-progress', hidden: true },
    progressLabel,
    el('div', { className: 'ws-progress-track' }, progressFill),
  );
  const stage = el('div', { className: 'ws-stage' }, videoEl, reticleLayer, overlaySvg, hintPill, fallbackBox, progressBox);

  const photoInput = el('input', {
    type: 'file',
    accept: 'image/*',
    capture: 'environment',
    className: 'ws-file-input',
    'aria-label': 'Take photo or upload slab image',
  });
  const photoBtn = el('button', { type: 'button', className: 'ws-btn' }, makeCameraIcon(), 'Photo');
  photoBtn.addEventListener('click', () => photoInput.click());

  const videoInput = el('input', {
    type: 'file',
    accept: 'video/*',
    className: 'ws-file-input',
    'aria-label': 'Upload slab video sweep',
  });
  const videoBtn = el('button', { type: 'button', className: 'ws-btn' }, makeVideoIcon(), 'Video Sweep');
  videoBtn.addEventListener('click', () => videoInput.click());

  const controlsStopBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-stop',
  }, makeStopIcon(), 'Done Scanning');

  const controls = el('div', { className: 'ws-controls' }, photoBtn, photoInput, videoBtn, videoInput, controlsStopBtn);
  const scannerCard = el('div', { className: 'ws-scanner-card' }, stage, controls);

  const noticeBar = el('div', { className: 'ws-notice', hidden: true, role: 'status' });

  // Summary & actions card
  const countLabel = el('span', { className: 'ws-count' }, '0 slabs scanned');
  const totalLabel = el('span', { className: 'ws-total' }, 'Total CL Value: —');
  const skippedLabel = el('span', { className: 'ws-skipped', hidden: true }, '');

  const saveBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-primary ws-btn-save',
    disabled: true,
  }, makeUploadIcon(), 'Save to Collection');
  const exportBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-export',
    disabled: true,
  }, makeDownloadIcon(), 'Export CSV');
  const clearBtn = el('button', {
    type: 'button',
    className: 'ws-btn ws-btn-ghost ws-btn-clear',
    disabled: true,
  }, 'Clear');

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
  const root = el('div', { className: 'ws-root' }, header, scannerCard, noticeBar, summaryCard, listWrap);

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

  function setProgress(visible, label = '', pct = 0) {
    progressBox.hidden = !visible;
    progressLabel.textContent = label;
    progressFill.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  }

  function notifyItemsChange() {
    if (onItemsChange) onItemsChange(getOrderedItems());
  }

  function getOrderedItems() {
    // Newest first (itemsByKey stores oldest->newest; reverse for display)
    return [...itemsByKey.values()].reverse();
  }

  function renderCameraUiState() {
    scannerCard.hidden = !cameraActive;
    stopCameraBtn.hidden = !cameraActive;
    controlsStopBtn.hidden = !cameraActive;
    resumeCameraBtn.hidden = cameraActive;
    statusPill.textContent = cameraActive
      ? 'Camera Live'
      : (itemsByKey.size > 0 ? `${itemsByKey.size} Ready to Review` : 'Camera Paused');
    statusPill.setAttribute('data-state', cameraActive ? 'live' : 'paused');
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
          class: 'ws-box-hit',
          x: String(Math.round(box.x)),
          y: String(Math.round(box.y)),
          width: String(Math.round(box.w)),
          height: String(Math.round(box.h)),
          rx: '8',
        }),
        svgEl('text', {
          class: 'ws-box-tag',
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
          class: 'ws-box-unread',
          x: String(Math.round(lbl.x)),
          y: String(Math.round(lbl.y)),
          width: String(Math.round(lbl.w)),
          height: String(Math.round(lbl.h)),
          rx: '6',
        }),
      );
    }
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
      makeUploadIcon(),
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
          'Point your camera at graded slabs, snap a photo, or upload a video sweep. Each card appears here with live Card Ladder values and Pop Report grades.',
        ),
      );
      return;
    }

    for (const item of items) {
      const d = item.details && item.details.ok ? item.details : null;
      const expanded = expandedKeys.has(item.key);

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
      const thumbWrap = el('div', { className: 'ws-thumb-wrap' }, thumbFrame);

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

      // Outlined grade chip (mirrors `.grade-variation-chip`: e.g. `PSA 9` in grade color) + cert #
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
      if (!item.importable) {
        metaChildren.push(el('span', { className: 'ws-tag-note' }, 'Not on Card Ladder'));
      } else if (item.status === 'error') {
        metaChildren.push(el('span', { className: 'ws-tag-note' }, 'Lookup unavailable'));
      }
      mainChildren.push(el('div', { className: 'ws-row-meta' }, ...metaChildren));

      // Compact key grade value chips (`10: $X · 9: $Y · 8: $Z`)
      if (d && Array.isArray(d.keyGrades) && d.keyGrades.length) {
        const scannedNorm = String(d.grade || '').toLowerCase();
        const chips = d.keyGrades.map((g) => {
          const valStr = g.clValue != null ? formatCurrency(g.clValue) : formatCurrency(g.lastSold);
          const isActive = Boolean(scannedNorm && String(g.grade || '').toLowerCase() === scannedNorm);
          const chipTier = gradeColorTier(g.grade, g.label);
          return el(
            'span',
            {
              className: 'ws-grade-chip',
              dataset: { active: isActive ? 'true' : 'false', gradeTier: chipTier },
            },
            `${g.label}: ${valStr}`,
          );
        });
        mainChildren.push(el('div', { className: 'ws-chips-row' }, ...chips));
      }

      const mainCol = el('div', { className: 'ws-row-main' }, ...mainChildren);
      const contentCol = el('div', { className: 'ws-row-content' }, thumbWrap, mainCol);

      // Right-hand stat columns (mirrors Card Ladder `.fields` with `.stat-item` columns)
      const primaryVal = d && d.clValue != null
        ? formatCurrency(d.clValue)
        : (d && d.lastSold != null ? formatCurrency(d.lastSold) : '—');
      const primaryLabel = d && d.clValue != null
        ? 'CL Value'
        : (d && d.lastSold != null ? 'Last Sold' : (item.status === 'loading' ? 'Loading…' : 'CL Value'));
      const lastSoldVal = d && d.lastSold != null ? formatCurrency(d.lastSold) : '—';
      const popVal = d && d.pop != null ? formatPop(d.pop) : '—';

      const makeStatItem = (labelText, valueText, extraClass = '', isEmpty = false) => el(
        'div',
        { className: 'ws-stat-item' },
        el('label', { className: 'ws-stat-label' }, labelText),
        el(
          'div',
          { className: 'ws-stat-value' },
          el('span', { className: extraClass || 'ws-stat-num', dataset: { empty: isEmpty ? 'true' : 'false' } }, valueText),
        ),
      );

      const fieldsCol = el(
        'div',
        { className: 'ws-fields' },
        makeStatItem(primaryLabel, primaryVal, 'ws-val-main', primaryVal === '—'),
        makeStatItem('Last Sold', lastSoldVal, 'ws-stat-num', lastSoldVal === '—'),
        makeStatItem('Pop', popVal, 'ws-stat-num', popVal === '—'),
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

  function addDetections(detections, candidateLabels = [], frameW = 0, frameH = 0) {
    if (closed) return 0;
    const detList = detections || [];
    const candList = candidateLabels || [];
    if (frameW && frameH) {
      lastFrameW = frameW;
      lastFrameH = frameH;
      renderSvgOverlay(frameW, frameH, detList, candList);
    }

    let addedCount = 0;
    let unsupportedSeen = null;

    for (const det of detList) {
      if (!det || !det.grader || !det.cert) continue;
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
          status: support.ok ? 'loading' : 'unsupported',
          details: null,
        };
        itemsByKey.set(key, record);
        addedCount++;
        if (support.ok) lookupQueue.push(key);
      }
      if (!support.ok) unsupportedSeen = grader;
    }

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
      } else if (added === 0) {
        setHint('All slabs in photo already in list', 'ok');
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

  async function tickLiveCamera() {
    if (closed || !cameraActive || !stream || scanInFlight || busyFile) return;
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

      try {
        const res = await bridge.scan(src, {
          allowed: allowedGraders,
          thorough: false,
          scanLabels: sharp >= 28,
          detectLabels: true,
          targetRoi: LIVE_TARGET_ROI,
          seenKeys: [...itemsByKey.keys()],
        });
        if (!closed && cameraActive) {
          const added = addDetections(res.detections, res.candidateLabels, vw, vh);
          if (added > 0 && res.roiHit) pulseReticle();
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

  function pulseReticle() {
    if (reticlePulseTimer) {
      clearTimeout(reticlePulseTimer);
      reticlePulseTimer = null;
    }
    reticleBox.setAttribute('data-pulse', 'hit');
    reticlePulseTimer = setTimeout(() => {
      reticlePulseTimer = null;
      reticleBox.removeAttribute('data-pulse');
    }, 400);
  }

  function stopCamera() {
    cameraActive = false;
    if (reticlePulseTimer) {
      clearTimeout(reticlePulseTimer);
      reticlePulseTimer = null;
    }
    reticleBox.removeAttribute('data-pulse');
    reticleLayer.hidden = true;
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
    if (sharpCanvas) { sharpCanvas.width = 0; sharpCanvas.height = 0; sharpCanvas = null; sharpCtx = null; }
    if (frameCanvas) { frameCanvas.width = 0; frameCanvas.height = 0; frameCanvas = null; frameCtx = null; }
    clearChildren(overlaySvg);
    renderCameraUiState();
  }

  async function startCamera() {
    if (closed) return;
    cameraActive = true;
    renderCameraUiState();
    videoEl.hidden = false;
    fallbackBox.hidden = true;
    reticleLayer.hidden = true;
    setHint('Starting camera…');

    if (!getUserMediaFn) {
      videoEl.hidden = true;
      fallbackBox.hidden = false;
      reticleLayer.hidden = true;
      setHint('Use Photo or Video Sweep below', 'warn');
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
      videoEl.srcObject = stream;
      if (typeof videoEl.play === 'function') {
        try { await videoEl.play(); } catch { /* autoplay fallback */ }
      }
      if (closed || !cameraActive) return;
      reticleLayer.hidden = false;
      setHint('Center barcode in frame or pan across slabs');
      if (scanTimer) clearInterval(scanTimer);
      scanTimer = setInterval(tickLiveCamera, 280);
    } catch {
      if (closed || !cameraActive) return;
      videoEl.hidden = true;
      fallbackBox.hidden = false;
      reticleLayer.hidden = true;
      setHint('Camera unavailable — use Photo or Video below', 'warn');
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

  photoInput.addEventListener('change', () => {
    const file = photoInput.files && photoInput.files[0];
    if (file) handlePhotoFile(file);
  });
  videoInput.addEventListener('change', () => {
    const file = videoInput.files && videoInput.files[0];
    if (file) handleVideoFile(file);
  });

  stopCameraBtn.addEventListener('click', () => stopCamera());
  controlsStopBtn.addEventListener('click', () => stopCamera());
  resumeCameraBtn.addEventListener('click', () => startCamera());
  closeWorkspaceBtn.addEventListener('click', () => close());

  clearBtn.addEventListener('click', () => {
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
        await onSaveToCollection({
          cards: built.imported,
          csv: built.csv,
          imported: built.imported,
          skipped: built.skipped,
          investment: built.investment,
          notes: built.notes,
        });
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
    stopCamera();
    try { bridge.terminate(); } catch { /* ignore */ }
    if (host.parentNode) host.remove();
    if (onClose) onClose({ items: getOrderedItems(), investment: investmentInput.value.trim(), notes: notesInput.value.trim() });
  }

  // Enqueue any initial items that haven't been looked up yet
  for (const item of itemsByKey.values()) {
    if (item.importable && item.status === 'loading') {
      lookupQueue.push(item.key);
    }
  }

  renderList();
  if (lookupQueue.length) pumpLookupQueue();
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
    handlePhotoFile,
    handleVideoFile,
    setTheme,
    showNotice,
    getState: () => ({
      closed,
      cameraActive,
      items: getOrderedItems(),
      lastFrameW,
      lastFrameH,
      investment: investmentInput.value.trim(),
      notes: notesInput.value.trim(),
    }),
  };
}
