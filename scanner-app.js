/**
 * Standalone Phone Camera & Video Slab Scanner.
 * Uses SlabDecoder (zxing-wasm), SlabVideo (WebCodecs), and SlabOcr (PP-OCRv4 ONNX).
 */
(() => {
  'use strict';

  const MOBILE = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const SETTINGS_STORAGE_KEY = 'slabCaseScanner.settings';

  const { GRADERS, GRADER_MAP, ALL_GRADERS } = window.SlabDecoder;

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const decoderPill = $('decoder-pill');
  const graderPillsEl = $('grader-pills');
  const rangeMinEl = $('range-min');
  const rangeMaxEl = $('range-max');
  const btnSettings = $('btn-settings');
  const settingsPanel = $('settings-panel');
  const badgeScaleInput = $('setting-badge-scale');
  const badgeScaleVal = $('setting-badge-val');
  const borderPxInput = $('setting-border-px');
  const borderPxVal = $('setting-border-val');
  const rangeWarnEl = $('setting-range-warn');

  const inputPhoto = $('input-photo');
  const inputVideo = $('input-video');
  const inputFile = $('input-file');
  const dropZone = $('drop-zone');

  const viewCapture = $('view-capture');
  const viewLive = $('view-live');
  const viewProgress = $('view-progress');
  const viewResult = $('view-result');

  const liveVideo = $('live-video');
  const liveOverlay = $('live-overlay');
  const liveHud = $('live-hud');
  const liveCountPill = $('live-count-pill');
  const btnLiveRec = $('btn-live-rec');
  const liveRecLabel = $('live-rec-label');

  const progressThumb = $('progress-thumb');
  const progressTitle = $('progress-title');
  const progressDetail = $('progress-detail');
  const progressBarFill = $('progress-bar-fill');
  const progressFound = $('progress-found');

  const viewport = $('viewport');
  const stage = $('stage');
  const resultCanvas = $('result-canvas');
  const highlightSvg = $('highlight-svg');
  const highlightBadges = $('highlight-badges');
  const scanMeta = $('scan-meta');
  const frameNav = $('frame-nav');
  const frameNavLabel = $('frame-nav-label');
  const btnFramePrev = $('btn-frame-prev');
  const btnFrameNext = $('btn-frame-next');
  const ocrBanner = $('ocr-banner');
  const ocrBannerText = $('ocr-banner-text');
  const btnRunOcr = $('btn-run-ocr');
  const btnExportVideo = $('btn-export-video');
  const btnExportVideoLabel = $('btn-export-video-label');

  const resultsSub = $('results-sub');
  const resultsList = $('results-list');
  const cntAll = $('cnt-all');
  const cntMatch = $('cnt-match');
  const cntNomatch = $('cnt-nomatch');

  // App state
  let settings = loadSettings();
  let cancelRequested = false;
  let overlayMode = 'all'; // 'all' | 'match' | 'none'
  let listFilter = 'all'; // 'all' | 'match' | 'nomatch'
  let selectedId = null;
  let resultFrames = []; // [{ id, label, timeSec, width, height, hSharp, canvas, blob, unreadLabels }]
  let activeFrameIdx = 0;
  let currentCards = [];
  let currentModeMeta = '';
  let lastRecordedVideo = null; // { blob, filename, mimeType }

  const view = { scale: 1, x: 0, y: 0, minScale: 0.1, maxScale: 6 };

  const scratch = document.createElement('canvas');
  const sctx = scratch.getContext('2d', { willReadFrequently: true });

  // ---------------------------------------------------------------------------
  // Settings persistence & UI
  // ---------------------------------------------------------------------------
  function loadSettings() {
    const defaults = {
      min: null,
      max: null,
      badgeScale: 1.25,
      borderPx: 4,
      graders: { ...ALL_GRADERS },
    };
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return {
        ...defaults,
        ...parsed,
        graders: { ...ALL_GRADERS, ...(parsed.graders && typeof parsed.graders === 'object' ? parsed.graders : {}) },
      };
    } catch {
      return defaults;
    }
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
  }

  function parseCertNum(v) {
    const d = String(v || '').replace(/[^\d]/g, '');
    return d ? Number(d) : null;
  }

  function classifyCard(card) {
    const hasRange = settings.min != null || settings.max != null;
    if (card.grader !== 'PSA') return hasRange ? 'match' : 'norange';
    if (!hasRange) return 'norange';
    const n = Number(card.cert);
    const ok = (settings.min == null || n >= settings.min) && (settings.max == null || n <= settings.max);
    return ok ? 'match' : 'nomatch';
  }

  function updateSettingsUI() {
    if (document.activeElement !== rangeMinEl) rangeMinEl.value = settings.min ?? '';
    if (document.activeElement !== rangeMaxEl) rangeMaxEl.value = settings.max ?? '';
    badgeScaleInput.value = String(settings.badgeScale);
    badgeScaleVal.textContent = `${Number(settings.badgeScale).toFixed(2).replace(/\.?0+$/, '')}×`;
    borderPxInput.value = String(settings.borderPx);
    borderPxVal.textContent = `${settings.borderPx}px`;
    const inverted = settings.min != null && settings.max != null && settings.min > settings.max;
    rangeWarnEl.hidden = !inverted;

    for (const g of GRADERS) {
      const btn = graderPillsEl.querySelector(`.grader-pill[data-grader="${g.id}"]`);
      if (btn) btn.setAttribute('aria-pressed', String(!!settings.graders[g.id]));
    }
  }

  function initSettingsAndDecoder() {
    for (const g of GRADERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'grader-pill';
      btn.dataset.grader = g.id;
      btn.textContent = g.label;
      btn.setAttribute('aria-pressed', String(!!settings.graders[g.id]));
      btn.addEventListener('click', () => {
        settings.graders[g.id] = !settings.graders[g.id];
        saveSettings();
        updateSettingsUI();
        renderResults();
      });
      graderPillsEl.append(btn);
    }

    const onRange = () => {
      settings.min = parseCertNum(rangeMinEl.value);
      settings.max = parseCertNum(rangeMaxEl.value);
      saveSettings();
      updateSettingsUI();
      renderResults();
    };
    rangeMinEl.addEventListener('input', onRange);
    rangeMaxEl.addEventListener('input', onRange);

    badgeScaleInput.addEventListener('input', () => {
      settings.badgeScale = Number(badgeScaleInput.value);
      saveSettings();
      updateSettingsUI();
      renderResults();
    });
    borderPxInput.addEventListener('input', () => {
      settings.borderPx = Math.round(Number(borderPxInput.value));
      saveSettings();
      updateSettingsUI();
      renderResults();
    });

    const togglePanel = (open) => {
      settingsPanel.hidden = !open;
      btnSettings.setAttribute('aria-expanded', String(open));
    };
    btnSettings.addEventListener('click', (e) => {
      e.stopPropagation();
      togglePanel(settingsPanel.hidden);
    });
    $('btn-close-settings').addEventListener('click', () => togglePanel(false));
    $('btn-clear-range').addEventListener('click', () => {
      settings.min = null;
      settings.max = null;
      rangeMinEl.value = '';
      rangeMaxEl.value = '';
      saveSettings();
      updateSettingsUI();
      renderResults();
    });
    document.addEventListener('pointerdown', (e) => {
      if (settingsPanel.hidden) return;
      if (settingsPanel.contains(e.target) || btnSettings.contains(e.target)) return;
      togglePanel(false);
    }, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !settingsPanel.hidden) togglePanel(false);
    });

    updateSettingsUI();

    decoderPill.textContent = 'Loading WASM…';
    window.SlabDecoder.getDecoder()
      .then((dec) => {
        decoderPill.textContent = dec.engine === 'zxing' ? 'Decoder ready' : 'Built-in decoder';
        decoderPill.classList.add('is-ready');
      })
      .catch((e) => {
        console.error('[Slab Scanner] decoder init failed', e);
        decoderPill.textContent = 'Decoder error';
        decoderPill.classList.add('is-err');
      });
  }

  // ---------------------------------------------------------------------------
  // View, Frame & SVG helpers
  // ---------------------------------------------------------------------------
  function showView(which) {
    viewCapture.hidden = which !== 'capture';
    viewLive.hidden = which !== 'live';
    viewProgress.hidden = which !== 'progress';
    viewResult.hidden = which !== 'result';
  }

  function releaseResultFrames() {
    for (const f of resultFrames) {
      if (f.canvas) { f.canvas.width = 0; f.canvas.height = 0; f.canvas = null; }
      f.blob = null;
      f.unreadLabels = [];
    }
    resultFrames = [];
    activeFrameIdx = 0;
  }

  function svgEl(tag, attrs = {}) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  }

  function makeExtIcon() {
    const svg = svgEl('svg', {
      class: 'icon',
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2.2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true',
    });
    svg.append(
      svgEl('path', { d: 'M15 3h6v6' }),
      svgEl('path', { d: 'M10 14 21 3' }),
      svgEl('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }),
    );
    return svg;
  }

  function makeCardThumb(canvas, card) {
    const box = card.labelBox || {
      x: card.slabBox.x,
      y: card.slabBox.y,
      w: card.slabBox.w,
      h: Math.max(30, card.slabBox.h * 0.24),
    };
    const sx = Math.max(0, Math.floor(box.x - 4));
    const sy = Math.max(0, Math.floor(box.y - 4));
    const sw = Math.max(10, Math.min(canvas.width - sx, Math.round(box.w + 8)));
    const sh = Math.max(10, Math.min(canvas.height - sy, Math.round(box.h + 8)));
    const tw = 160;
    const th = Math.max(36, Math.min(120, Math.round((sh / sw) * tw)));
    scratch.width = tw;
    scratch.height = th;
    sctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, tw, th);
    return scratch.toDataURL('image/jpeg', 0.8);
  }

  function findUnreadLabels(labels, cards) {
    return labels.filter((lbl) => {
      const lcx = lbl.x + lbl.w * 0.5;
      const lcy = lbl.y + lbl.h * 0.5;
      return !cards.some((c) => {
        const b = c.labelBox || c.slabBox;
        return lcx >= b.x - 16 && lcx <= b.x + b.w + 16 && lcy >= b.y - 16 && lcy <= b.y + b.h + 16;
      });
    });
  }

  function extractCertOcrCrop(srcCanvas, lbl) {
    const W = srcCanvas.width;
    const H = srcCanvas.height;
    const aspect = lbl.w / (lbl.h || 1);
    const rawRoi = lbl.grader === 'CGC'
      ? { x: lbl.x + lbl.w * 0.48, y: lbl.y + lbl.h * 0.62, w: lbl.w * 0.54, h: lbl.h * 0.38 }
      : aspect < 2.2
        ? { x: lbl.x + lbl.w * 0.12, y: lbl.y + lbl.h * 0.52, w: lbl.w * 0.90, h: lbl.h * 0.48 }
        : { x: lbl.x + lbl.w * 0.46, y: lbl.y + lbl.h * 0.52, w: lbl.w * 0.56, h: lbl.h * 0.48 };
    const x = Math.max(0, Math.min(W - 4, Math.floor(rawRoi.x)));
    const y = Math.max(0, Math.min(H - 4, Math.floor(rawRoi.y)));
    const w = Math.max(8, Math.min(W - x, Math.ceil(rawRoi.w)));
    const h = Math.max(8, Math.min(H - y, Math.ceil(rawRoi.h)));
    const img = window.SlabDecoder.grab(srcCanvas, { x, y, w, h }, 1, false);
    return {
      imgData: lbl.grader === 'PSA' ? window.SlabDecoder.redChannel(img) : img,
      sharp: Number.isFinite(lbl.localSharp) ? lbl.localSharp : 0,
    };
  }

  async function drawFrameToCanvas(frame, targetCanvas) {
    if (!frame) return;
    if (frame.canvas) {
      targetCanvas.width = frame.canvas.width;
      targetCanvas.height = frame.canvas.height;
      targetCanvas.getContext('2d').drawImage(frame.canvas, 0, 0);
      return;
    }
    if (frame.blob) {
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(frame.blob);
        targetCanvas.width = bmp.width;
        targetCanvas.height = bmp.height;
        targetCanvas.getContext('2d').drawImage(bmp, 0, 0);
        bmp.close();
      } else {
        const u = URL.createObjectURL(frame.blob);
        await new Promise((res, rej) => {
          const im = new Image();
          im.onload = () => {
            targetCanvas.width = im.naturalWidth;
            targetCanvas.height = im.naturalHeight;
            targetCanvas.getContext('2d').drawImage(im, 0, 0);
            URL.revokeObjectURL(u);
            res();
          };
          im.onerror = (err) => { URL.revokeObjectURL(u); rej(err); };
          im.src = u;
        });
      }
    }
  }

  let frameRenderToken = 0;
  async function showResultFrame(idx, doFit = true) {
    if (!resultFrames.length) return;
    const token = ++frameRenderToken;
    activeFrameIdx = Math.max(0, Math.min(resultFrames.length - 1, idx));
    const frame = resultFrames[activeFrameIdx];
    await drawFrameToCanvas(frame, resultCanvas);
    if (token !== frameRenderToken) return;
    if (doFit) fitViewport();
    renderResults();
  }

  async function presentResultView(startIdx) {
    if (resultFrames.length) {
      activeFrameIdx = Math.max(0, Math.min(resultFrames.length - 1, startIdx));
      await drawFrameToCanvas(resultFrames[activeFrameIdx], resultCanvas);
    }
    showView('result');
    fitViewport();
    renderResults();
  }

  function getTotalUnreadCount() {
    return resultFrames.reduce((sum, f) => sum + (f.unreadLabels ? f.unreadLabels.length : 0), 0);
  }

  // ---------------------------------------------------------------------------
  // Single Image Scanning
  // ---------------------------------------------------------------------------
  async function processImageFile(fileOrCanvas, labelName = 'Photo') {
    cancelRequested = false;
    setRecordedVideo(null);
    releaseResultFrames();
    showView('progress');
    progressTitle.textContent = `Scanning ${labelName}…`;
    progressDetail.textContent = 'Preparing image…';
    progressBarFill.style.width = '15%';
    progressFound.textContent = '0 cards found';

    let srcCanvas;
    if (fileOrCanvas instanceof HTMLCanvasElement) {
      srcCanvas = fileOrCanvas;
    } else {
      const bmp = typeof createImageBitmap === 'function'
        ? await createImageBitmap(fileOrCanvas)
        : await new Promise((resolve, reject) => {
            const url = URL.createObjectURL(fileOrCanvas);
            const img = new Image();
            img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
            img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
            img.src = url;
          });
      const natW = bmp.naturalWidth || bmp.width;
      const natH = bmp.naturalHeight || bmp.height;
      const maxDim = MOBILE ? 2800 : 3800;
      const scale = Math.min(1, maxDim / Math.max(natW, natH));
      srcCanvas = document.createElement('canvas');
      srcCanvas.width = Math.round(natW * scale);
      srcCanvas.height = Math.round(natH * scale);
      srcCanvas.getContext('2d').drawImage(bmp, 0, 0, srcCanvas.width, srcCanvas.height);
      if (bmp.close) bmp.close();
    }

    progressThumb.width = 640;
    progressThumb.height = 360;
    const pctx = progressThumb.getContext('2d');
    pctx.fillStyle = '#0b0e14';
    pctx.fillRect(0, 0, 640, 360);
    const sc = Math.min(640 / srcCanvas.width, 360 / srcCanvas.height);
    pctx.drawImage(srcCanvas, (640 - srcCanvas.width * sc) * 0.5, (360 - srcCanvas.height * sc) * 0.5, srcCanvas.width * sc, srcCanvas.height * sc);

    progressDetail.textContent = 'Detecting slabs & decoding barcodes…';
    progressBarFill.style.width = '45%';

    const { detections, candidateLabels } = await window.SlabDecoder.scanMultiSlabCanvas(srcCanvas, {
      allowed: settings.graders,
      thorough: true,
      scanLabels: true,
      detectLabels: true,
      isCancelled: () => cancelRequested,
    });
    if (cancelRequested) { showView('capture'); return; }

    progressBarFill.style.width = '100%';
    progressFound.textContent = `${detections.length} card${detections.length === 1 ? '' : 's'} found`;

    const frameId = 'photo_0';
    currentCards = detections.map((d, idx) => ({
      id: `card_${idx}_${d.grader}_${d.cert}`,
      ...d,
      frameId,
      timeSec: 0,
      framesCount: 1,
      thumbUrl: makeCardThumb(srcCanvas, d),
    }));

    const unread = findUnreadLabels(candidateLabels, currentCards).map((lbl) => ({
      ...lbl,
      ocrCrop: extractCertOcrCrop(srcCanvas, lbl),
    }));

    resultFrames = [{
      id: frameId,
      label: labelName,
      timeSec: 0,
      width: srcCanvas.width,
      height: srcCanvas.height,
      hSharp: 999,
      canvas: srcCanvas,
      blob: null,
      unreadLabels: unread,
    }];
    activeFrameIdx = 0;
    currentModeMeta = `Single image · ${srcCanvas.width}×${srcCanvas.height}px · ${currentCards.length} scanned`;
    selectedId = null;

    await presentResultView(0);
  }

  // ---------------------------------------------------------------------------
  // Video Scanning (Zero-Drop WebCodecs Lucky-Frame Scanner — No Stitching)
  // ---------------------------------------------------------------------------
  function seekVideo(video, timeSec) {
    return new Promise((resolve, reject) => {
      const target = Math.max(0, Math.min(video.duration - 0.01, timeSec));
      if (Math.abs(video.currentTime - target) < 0.008 && video.readyState >= 2) {
        resolve();
        return;
      }
      let settled = false;
      const done = (ok, err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onErr);
        (ok ? resolve : reject)(err);
      };
      const onSeeked = () => done(true);
      const onErr = () => done(false, new Error('Video seek failed'));
      const timer = setTimeout(() => done(true), 4000);
      video.addEventListener('seeked', onSeeked, { once: true });
      video.addEventListener('error', onErr, { once: true });
      video.currentTime = target;
    });
  }

  async function processVideoFile(file) {
    cancelRequested = false;
    setRecordedVideo(null);
    releaseResultFrames();
    showView('progress');
    progressTitle.textContent = 'Loading video…';
    progressDetail.textContent = file.name || 'Recorded video';
    progressBarFill.style.width = '4%';
    progressFound.textContent = '0 cards found';

    let blobUrl = null;
    let video = null;

    let origW = 0;
    let origH = 0;
    let dur = 0;
    let winCount = 24;
    let winSec = 0.5;
    let frameCanvas = null;
    let frameCtx = null;
    let sharpCanvas = null;
    let sharpCtx = null;
    let sharpW = 0;
    let sharpH = 0;

    // Best (sharpest) lucky frame per time window: winIdx -> { winIdx, timeSec, hSharp, blob, pending }
    const windows = new Map();
    const pendingEncodes = [];

    const initVideoPipeline = (w, h, durationSec) => {
      origW = w;
      origH = h;
      dur = durationSec;
      winCount = Math.max(8, Math.min(44, Math.round(dur / 0.42)));
      winSec = dur / winCount;

      frameCanvas = document.createElement('canvas');
      frameCanvas.width = origW;
      frameCanvas.height = origH;
      frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });

      // Anisotropic half-res X, 240px Y sharpness probe (<1ms/frame)
      sharpW = Math.max(240, Math.round(origW * 0.5));
      sharpH = Math.min(240, origH);
      sharpCanvas = document.createElement('canvas');
      sharpCanvas.width = sharpW;
      sharpCanvas.height = sharpH;
      sharpCtx = sharpCanvas.getContext('2d', { willReadFrequently: true });

      progressThumb.width = 640;
      progressThumb.height = 360;
    };

    const probeHorizSharpness = (drawFn) => {
      drawFn(sharpCtx, sharpW, sharpH);
      return window.SlabDecoder.measureHorizSharpness(sharpCtx.getImageData(0, 0, sharpW, sharpH)).global;
    };

    const drawProgressPreview = (drawFn) => {
      const pctx = progressThumb.getContext('2d');
      pctx.fillStyle = '#0b0e14';
      pctx.fillRect(0, 0, progressThumb.width, progressThumb.height);
      const s = Math.min(progressThumb.width / origW, progressThumb.height / origH);
      pctx.save();
      pctx.translate((progressThumb.width - origW * s) * 0.5, (progressThumb.height - origH * s) * 0.5);
      drawFn(pctx, origW * s, origH * s);
      pctx.restore();
    };

    const considerWindowFrame = (tSec, drawFn, hSharp) => {
      const wIdx = Math.max(0, Math.min(winCount - 1, Math.floor(tSec / winSec)));
      const prev = windows.get(wIdx);
      if (prev && hSharp <= prev.hSharp * 1.05) return false;

      if (prev) prev.cancelled = true;
      const entry = { winIdx: wIdx, timeSec: tSec, hSharp, blob: null, cancelled: false };
      windows.set(wIdx, entry);

      const snap = document.createElement('canvas');
      snap.width = origW;
      snap.height = origH;
      drawFn(snap.getContext('2d'), origW, origH);
      const p = new Promise((resolve) => {
        snap.toBlob((blob) => {
          if (blob && !entry.cancelled) entry.blob = blob;
          snap.width = 0;
          snap.height = 0;
          resolve();
        }, 'image/jpeg', 0.95);
      });
      pendingEncodes.push(p);
      return true;
    };

    try {
      let decodeBackend = '';

      // Pass 1A: Zero-drop WebCodecs VideoDecoder (scores 100% of frames at hardware speed)
      if (window.SlabVideo && typeof window.SlabVideo.decodeVideoWithWebCodecs === 'function') {
        progressTitle.textContent = 'Selecting sharpest frames (WebCodecs)…';
        let lastPreviewIdx = -10;
        const wcRes = await window.SlabVideo.decodeVideoWithWebCodecs(file, {
          onMeta: ({ width, height, durationSec }) => initVideoPipeline(width, height, durationSec),
          onFrame: (tSec, drawFn, idx, totalSamples) => {
            const hSharp = probeHorizSharpness(drawFn);
            const upgraded = considerWindowFrame(tSec, drawFn, hSharp);
            if (upgraded || idx - lastPreviewIdx >= 15) {
              lastPreviewIdx = idx;
              drawProgressPreview(drawFn);
              const pct = Math.round(5 + Math.min(1, (idx + 1) / Math.max(1, totalSamples)) * 40);
              progressBarFill.style.width = `${pct}%`;
              progressDetail.textContent = `Scoring frame ${idx + 1}/${totalSamples} (${tSec.toFixed(1)}s / ${dur.toFixed(1)}s)`;
              progressFound.textContent = `${windows.size} lucky frames selected`;
            }
          },
          isCancelled: () => cancelRequested,
        });
        if (wcRes && wcRes.ok) {
          decodeBackend = `WebCodecs · ${wcRes.decodedCount} frames`;
        } else {
          windows.clear();
          pendingEncodes.length = 0;
        }
      }

      if (cancelRequested) { windows.clear(); showView('capture'); return; }

      // Pass 1B: Fallback to <video> sequential requestVideoFrameCallback / seekVideo
      if (!decodeBackend) {
        blobUrl = URL.createObjectURL(file);
        video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.style.width = '2px';
        video.style.height = '2px';
        const videoStage = $('video-stage');
        if (videoStage) videoStage.append(video);
        video.src = blobUrl;

        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Video load timed out')), 20000);
          video.onloadedmetadata = () => { clearTimeout(timer); resolve(); };
          video.onerror = () => { clearTimeout(timer); reject(new Error('Browser could not decode this video format')); };
        });
        await seekVideo(video, 0.05);

        if (!video.videoWidth || !video.videoHeight || !Number.isFinite(video.duration) || video.duration <= 0) {
          throw new Error('Invalid video dimensions or duration');
        }
        initVideoPipeline(video.videoWidth, video.videoHeight, video.duration);

        const drawVideo = (ctx, w, h) => ctx.drawImage(video, 0, 0, w, h);
        progressTitle.textContent = 'Selecting sharpest frames…';
        let usedSequential = false;

        if (typeof video.requestVideoFrameCallback === 'function') {
          try {
            considerWindowFrame(0.05, drawVideo, probeHorizSharpness(drawVideo));
            try { video.playbackRate = 2.5; } catch { try { video.playbackRate = 2.0; } catch { /* default */ } }
            await video.play();

            const seqOk = await new Promise((resolve) => {
              let scored = 1;
              let finished = false;
              const done = (ok) => {
                if (finished) return;
                finished = true;
                clearTimeout(stallTimer);
                clearTimeout(guardTimer);
                video.pause();
                resolve(ok);
              };
              video.addEventListener('ended', () => done(scored >= 4), { once: true });
              let stallTimer = setTimeout(() => done(false), 1500);
              const guardTimer = setTimeout(() => done(scored >= 4), Math.max(15000, dur * 1200));

              const onFrame = (_now, meta) => {
                if (finished || cancelRequested) { done(false); return; }
                clearTimeout(stallTimer);
                stallTimer = setTimeout(() => done(scored >= 4), 2500);
                try {
                  const t = meta.mediaTime;
                  scored++;
                  const hSharp = probeHorizSharpness(drawVideo);
                  if (considerWindowFrame(t, drawVideo, hSharp) || (scored & 7) === 0) {
                    drawProgressPreview(drawVideo);
                    const pct = Math.round(5 + Math.min(1, t / dur) * 40);
                    progressBarFill.style.width = `${pct}%`;
                    progressDetail.textContent = `Scored ${scored} frames (${t.toFixed(1)}s / ${dur.toFixed(1)}s)`;
                    progressFound.textContent = `${windows.size} lucky frames selected`;
                  }
                  if (video.ended || t >= dur - 0.04) done(scored >= 4);
                  else video.requestVideoFrameCallback(onFrame);
                } catch {
                  done(false);
                }
              };
              video.requestVideoFrameCallback(onFrame);
            });
            usedSequential = seqOk;
            if (seqOk) decodeBackend = 'Streaming';
          } catch {
            usedSequential = false;
          }
        }

        if (!usedSequential) {
          const targetFrames = Math.max(10, Math.min(40, Math.round(dur * 2.2)));
          for (let i = 0; i < targetFrames; i++) {
            if (cancelRequested) { windows.clear(); showView('capture'); return; }
            const t = targetFrames === 1 ? 0.05 : 0.05 + ((dur - 0.1) * i) / (targetFrames - 1);
            await seekVideo(video, t);
            const hSharp = probeHorizSharpness(drawVideo);
            considerWindowFrame(t, drawVideo, hSharp);
            drawProgressPreview(drawVideo);
            progressBarFill.style.width = `${Math.round(5 + ((i + 1) / targetFrames) * 40)}%`;
            progressDetail.textContent = `Sampling frame ${i + 1}/${targetFrames} (${t.toFixed(1)}s / ${dur.toFixed(1)}s)`;
            progressFound.textContent = `${windows.size} lucky frames selected`;
            await sleep(0);
          }
          decodeBackend = 'Seek fallback';
        }
      }

      await Promise.all(pendingEncodes);
      if (cancelRequested) { windows.clear(); showView('capture'); return; }

      // Filter to crisp lucky windows (always keeping at least the top 10 sharpest windows)
      const allWins = [...windows.values()].filter((w) => w.blob);
      const sharpRank = [...allWins].sort((a, b) => b.hSharp - a.hSharp);
      const minKeepSharp = sharpRank[Math.min(sharpRank.length - 1, 9)] ? Math.min(35, sharpRank[Math.min(sharpRank.length - 1, 9)].hSharp) : 0;
      const scanWins = allWins
        .filter((w) => w.hSharp >= minKeepSharp)
        .sort((a, b) => a.timeSec - b.timeSec);

      // Pass 2: Scan every crisp lucky frame for barcodes & extract native-res OCR crops for unread labels
      progressTitle.textContent = `Scanning ${scanWins.length} sharp frames…`;
      const byCert = new Map();
      const scannedFrames = [];

      for (let i = 0; i < scanWins.length; i++) {
        if (cancelRequested) { windows.clear(); showView('capture'); return; }
        const w = scanWins[i];
        await drawFrameToCanvas({ blob: w.blob }, frameCanvas);
        drawProgressPreview((ctx, dw, dh) => ctx.drawImage(frameCanvas, 0, 0, dw, dh));

        const { detections, candidateLabels } = await window.SlabDecoder.scanMultiSlabCanvas(frameCanvas, {
          allowed: settings.graders,
          thorough: false,
          scanLabels: w.hSharp >= 30,
          detectLabels: true,
          isCancelled: () => cancelRequested,
        });

        const frameId = `vid_f_${w.winIdx}`;
        for (const det of detections) {
          const cx = (det.slabBox.x + det.slabBox.w * 0.5) / origW - 0.5;
          const cy = (det.slabBox.y + det.slabBox.h * 0.5) / origH - 0.5;
          const score = w.hSharp * (0.6 + (1 - Math.hypot(cx, cy))) + (det.labelBox ? 50 : 0);
          const key = `${det.grader}:${det.cert}`;
          const prev = byCert.get(key);
          if (!prev) {
            byCert.set(key, {
              ...det,
              frameId,
              timeSec: w.timeSec,
              score,
              framesCount: 1,
              thumbUrl: makeCardThumb(frameCanvas, det),
            });
          } else {
            prev.framesCount++;
            if (score > prev.score) {
              prev.slabBox = det.slabBox;
              prev.barcodeBox = det.barcodeBox;
              prev.labelBox = det.labelBox || prev.labelBox;
              prev.frameId = frameId;
              prev.timeSec = w.timeSec;
              prev.score = score;
              prev.thumbUrl = makeCardThumb(frameCanvas, det);
            }
          }
        }

        const unread = findUnreadLabels(candidateLabels, detections).map((lbl) => ({
          ...lbl,
          ocrCrop: extractCertOcrCrop(frameCanvas, lbl),
        }));

        scannedFrames.push({
          id: frameId,
          label: `${w.timeSec.toFixed(1)}s`,
          timeSec: w.timeSec,
          width: origW,
          height: origH,
          hSharp: w.hSharp,
          canvas: null,
          blob: w.blob,
          detCount: detections.length,
          unreadLabels: unread,
        });

        const pct = Math.round(46 + ((i + 1) / Math.max(1, scanWins.length)) * 52);
        progressBarFill.style.width = `${pct}%`;
        progressDetail.textContent = `Scanned frame ${i + 1}/${scanWins.length} (${w.timeSec.toFixed(1)}s)`;
        progressFound.textContent = `${byCert.size} unique card${byCert.size === 1 ? '' : 's'} found`;
        await sleep(0);
      }

      windows.clear();
      if (frameCanvas) { frameCanvas.width = 0; frameCanvas.height = 0; }
      if (sharpCanvas) { sharpCanvas.width = 0; sharpCanvas.height = 0; }

      // Keep every frame that holds a decoded card's best view + up to 20 sharpest unread-label frames for OCR
      const cardFrameIds = new Set([...byCert.values()].map((c) => c.frameId));
      const extraUnreadFrames = scannedFrames
        .filter((f) => !cardFrameIds.has(f.id) && f.unreadLabels.length > 0)
        .sort((a, b) => b.hSharp - a.hSharp)
        .slice(0, 20);
      const keepIds = new Set([...cardFrameIds, ...extraUnreadFrames.map((f) => f.id)]);
      if (keepIds.size === 0 && scannedFrames.length > 0) {
        const sharpest = [...scannedFrames].sort((a, b) => b.hSharp - a.hSharp)[0];
        keepIds.add(sharpest.id);
      }
      resultFrames = scannedFrames.filter((f) => keepIds.has(f.id));

      currentCards = [...byCert.values()].map((c, idx) => ({
        id: `card_${idx}_${c.grader}_${c.cert}`,
        ...c,
      }));

      // Default active frame: frame containing the most decoded cards (or sharpest frame if 0)
      let startIdx = 0;
      let bestFrameScore = -1;
      for (let i = 0; i < resultFrames.length; i++) {
        const f = resultFrames[i];
        const ownCards = currentCards.filter((c) => c.frameId === f.id).length;
        const sc = ownCards * 10000 + f.hSharp;
        if (sc > bestFrameScore) { bestFrameScore = sc; startIdx = i; }
      }

      currentModeMeta = `Scanned ${scanWins.length} sharp frames (${decodeBackend}) · ${origW}×${origH}px`;
      selectedId = null;

      progressBarFill.style.width = '100%';
      await presentResultView(startIdx);
    } finally {
      if (video) {
        video.pause();
        video.src = '';
        video.remove();
      }
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    }
  }

  // ---------------------------------------------------------------------------
  // Optional Lazy-Loaded Neural Multi-Frame Consensus OCR (PP-OCRv4 + Tesseract fallback)
  // ---------------------------------------------------------------------------
  let tesseractWorkerPromise = null;
  function loadTesseractWorker() {
    if (tesseractWorkerPromise) return tesseractWorkerPromise;
    tesseractWorkerPromise = (async () => {
      if (typeof window.Tesseract === 'undefined') {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
          s.onload = resolve;
          s.onerror = () => reject(new Error('Failed to load Tesseract.js'));
          document.head.append(s);
        });
      }
      const worker = await window.Tesseract.createWorker('eng', 1);
      await worker.setParameters({
        tessedit_char_whitelist: '0123456789',
        tessedit_pageseg_mode: '6',
      });
      return worker;
    })();
    return tesseractWorkerPromise;
  }

  async function runOcrOnUnreadLabels() {
    const totalUnread = getTotalUnreadCount();
    if (!totalUnread) return;
    btnRunOcr.disabled = true;
    const origText = btnRunOcr.textContent;
    btnRunOcr.textContent = 'Loading neural OCR…';
    try {
      let useNeural = false;
      let tesseractWorker = null;
      if (window.SlabOcr && typeof window.SlabOcr.getOnnxSession === 'function') {
        try {
          await window.SlabOcr.getOnnxSession((status) => { btnRunOcr.textContent = status; });
          useNeural = true;
        } catch (err) {
          console.warn('[Slab Scanner] Neural OCR init failed, falling back to Tesseract.js', err);
        }
      }
      if (!useNeural) {
        btnRunOcr.textContent = 'Loading Tesseract OCR…';
        tesseractWorker = await loadTesseractWorker();
      }

      // Gather unread label crops across all captured frames, sorted sharpest-first (cap at 90 crops for speed)
      const tasks = [];
      for (const frame of resultFrames) {
        if (!frame.unreadLabels || !frame.unreadLabels.length) continue;
        for (const lbl of frame.unreadLabels) {
          if (!settings.graders[lbl.grader]) continue;
          if (!lbl.ocrCrop || !lbl.ocrCrop.imgData) continue;
          tasks.push({ frame, lbl, sharp: lbl.ocrCrop.sharp || frame.hSharp || 0 });
        }
      }
      tasks.sort((a, b) => b.sharp - a.sharp);
      const selectedTasks = tasks.slice(0, 90);

      // Aggregate reads by `${grader}:${cert}` across all frames for cross-frame consensus voting!
      const readsByKey = new Map();

      for (let i = 0; i < selectedTasks.length; i++) {
        const { frame, lbl, sharp } = selectedTasks[i];
        if ((i & 3) === 0 || i === selectedTasks.length - 1) {
          btnRunOcr.textContent = `Reading ${i + 1}/${selectedTasks.length}…`;
        }

        let hit = null;
        if (useNeural) {
          hit = await window.SlabOcr.recognizeSingleCrop(lbl.ocrCrop.imgData, lbl.grader);
        } else {
          const re = lbl.grader === 'CGC' ? /^\d{10,12}$/ : lbl.grader === 'ACE' ? /^\d{5,9}$/ : /^\d{8,9}$/;
          const iso = window.SlabOcr ? window.SlabOcr.isolateCertLine(lbl.ocrCrop.imgData, lbl.grader).primary : lbl.ocrCrop.imgData;
          const up = window.SlabDecoder.lanczosGray(iso, iso.width * 3, iso.height * 3);
          const sh = window.SlabDecoder.unsharp1D(up, 1.8, 1, 1);
          const prep = window.SlabDecoder.padWhite(window.SlabDecoder.gammaContrast(sh, 0.80), 24, 16);
          scratch.width = prep.width;
          scratch.height = prep.height;
          sctx.putImageData(prep, 0, 0);
          const { data } = await tesseractWorker.recognize(scratch);
          const lines = (data && data.text ? data.text : '')
            .split(/[\r\n]+/)
            .map((ln) => ln.replace(/\D+/g, ''))
            .filter((tok) => re.test(tok));
          const certTok = lines.length ? lines[lines.length - 1] : null;
          const conf = data && typeof data.confidence === 'number' ? data.confidence : 0;
          if (certTok && conf >= 45) {
            hit = { cert: certTok, meanP: conf / 100, minP: conf / 100 };
          }
        }

        if (hit && hit.meanP >= 0.58) {
          const parsed = window.SlabDecoder.parseBarcode(hit.cert, settings.graders);
          if (parsed) {
            const key = `${parsed.grader}:${parsed.cert}`;
            const arr = readsByKey.get(key) || [];
            arr.push({ parsed, hit, frame, lbl, sharp });
            readsByKey.set(key, arr);
          }
        }
        if ((i & 3) === 3) await sleep(0);
      }

      // Accept cards that either (a) appeared on >= 2 distinct frames with good avg prob, OR (b) hit >= 86% calibrated confidence
      const existingKeys = new Set(currentCards.map((c) => `${c.grader}:${c.cert}`));
      const thumbCanvas = document.createElement('canvas');
      let thumbFrameId = null;
      let added = 0;

      for (const [key, arr] of readsByKey.entries()) {
        if (existingKeys.has(key)) continue;
        const distinctFrames = new Set(arr.map((a) => a.frame.id)).size;
        const avgP = arr.reduce((s, a) => s + a.hit.meanP, 0) / arr.length;
        const best = [...arr].sort((a, b) => (b.hit.meanP * 1000 + b.sharp) - (a.hit.meanP * 1000 + a.sharp))[0];

        let mode = null;
        if (distinctFrames >= 2 && avgP >= 0.65) {
          mode = `${distinctFrames} frames`;
        } else if (best.hit.meanP >= 0.86 && best.hit.minP >= 0.54) {
          mode = `${Math.round(best.hit.meanP * 100)}%`;
        }
        if (!mode) continue;

        existingKeys.add(key);
        const { parsed, frame, lbl } = best;
        if (thumbFrameId !== frame.id) {
          await drawFrameToCanvas(frame, thumbCanvas);
          thumbFrameId = frame.id;
        }
        const g = GRADER_MAP[parsed.grader];
        const slabBox = window.SlabDecoder.estimateSlabBox(parsed.grader, lbl, lbl, frame.width, frame.height);
        const card = {
          id: `ocr_${Date.now()}_${added}_${parsed.cert}`,
          grader: parsed.grader,
          cert: parsed.cert,
          certUrl: g ? g.certUrl(parsed.cert) : '#',
          format: `OCR · ${mode}`,
          source: 'ocr',
          frameId: frame.id,
          timeSec: frame.timeSec,
          barcodeBox: lbl,
          slabBox,
          labelBox: lbl,
          framesCount: distinctFrames,
          thumbUrl: '',
        };
        card.thumbUrl = makeCardThumb(thumbCanvas, card);
        currentCards.push(card);
        added++;
      }

      thumbCanvas.width = 0;
      thumbCanvas.height = 0;

      // Remove matched labels from frames' unread lists
      for (const frame of resultFrames) {
        const frameCards = currentCards.filter((c) => c.frameId === frame.id);
        frame.unreadLabels = findUnreadLabels(frame.unreadLabels || [], frameCards);
      }

      // If active frame currently had 0 cards and OCR added cards, jump to the frame with the most cards!
      const activeFrame = resultFrames[activeFrameIdx];
      if (added > 0 && activeFrame && currentCards.filter((c) => c.frameId === activeFrame.id).length === 0) {
        let bestIdx = activeFrameIdx;
        let bestCnt = 0;
        for (let i = 0; i < resultFrames.length; i++) {
          const cnt = currentCards.filter((c) => c.frameId === resultFrames[i].id).length;
          if (cnt > bestCnt) { bestCnt = cnt; bestIdx = i; }
        }
        await showResultFrame(bestIdx, true);
      } else {
        renderResults();
      }

      btnRunOcr.textContent = added ? `Added ${added} via OCR` : 'No new certs read';
      setTimeout(() => { btnRunOcr.textContent = origText; btnRunOcr.disabled = false; }, 2200);
    } catch (e) {
      console.error('[Slab Scanner] OCR failed', e);
      btnRunOcr.textContent = 'OCR failed';
      setTimeout(() => { btnRunOcr.textContent = origText; btnRunOcr.disabled = false; }, 2200);
    }
  }

  // ---------------------------------------------------------------------------
  // Results Rendering
  // ---------------------------------------------------------------------------
  function renderResults() {
    if (viewResult.hidden) return;
    const borderPx = Math.max(1, Number(settings.borderPx) || 4);
    const badgeScale = Math.min(2.2, Math.max(0.75, Number(settings.badgeScale) || 1.25));
    const activeFrame = resultFrames[activeFrameIdx] || null;
    const activeFrameId = activeFrame ? activeFrame.id : null;

    // Sort cards chronologically (for multi-frame scans) then top-to-bottom / left-to-right within each frame
    const sorted = [...currentCards].sort((a, b) => {
      if (a.timeSec !== b.timeSec) return (a.timeSec || 0) - (b.timeSec || 0);
      const rowTol = Math.max(a.slabBox.h, b.slabBox.h) * 0.45;
      if (Math.abs(a.slabBox.y - b.slabBox.y) > rowTol) return a.slabBox.y - b.slabBox.y;
      return a.slabBox.x - b.slabBox.x;
    });

    const enriched = sorted.map((c) => ({ card: c, cls: classifyCard(c), enabled: !!settings.graders[c.grader] }));
    const active = enriched.filter((e) => e.enabled);
    const matchCount = active.filter((e) => e.cls === 'match').length;
    const nomatchCount = active.filter((e) => e.cls === 'nomatch').length;

    cntAll.textContent = String(active.length);
    cntMatch.textContent = String(matchCount);
    cntNomatch.textContent = String(nomatchCount);

    const hasRange = settings.min != null || settings.max != null;
    resultsSub.textContent = hasRange
      ? `${active.length} scanned · ${matchCount} in range · ${nomatchCount} out`
      : `${active.length} card${active.length === 1 ? '' : 's'} scanned`;

    scanMeta.textContent = currentModeMeta;

    // Frame switcher UI for multi-frame video / live scans
    if (resultFrames.length > 1 && activeFrame) {
      const cardsOnFrame = active.filter(({ card }) => card.frameId === activeFrameId).length;
      frameNav.hidden = false;
      frameNavLabel.textContent = `Frame ${activeFrameIdx + 1} / ${resultFrames.length} · ${activeFrame.label}${cardsOnFrame ? ` (${cardsOnFrame})` : ''}`;
      btnFramePrev.disabled = activeFrameIdx <= 0;
      btnFrameNext.disabled = activeFrameIdx >= resultFrames.length - 1;
    } else {
      frameNav.hidden = true;
    }

    const totalUnread = getTotalUnreadCount();
    if (totalUnread > 0) {
      ocrBanner.hidden = false;
      ocrBannerText.textContent = currentCards.length === 0
        ? `Detected unread slab labels across ${resultFrames.length} crisp frame${resultFrames.length === 1 ? '' : 's'}, but barcodes could not decode.`
        : `Additional unread slab labels detected — run neural OCR to read printed cert numbers.`;
    } else {
      ocrBanner.hidden = true;
    }

    const W = resultCanvas.width;
    const H = resultCanvas.height;
    highlightSvg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    highlightSvg.replaceChildren();
    highlightBadges.replaceChildren();

    const strokeW = Math.max(3, Math.round((borderPx / 4) * (Math.max(W, H) / 360)));
    const cornerR = Math.round(Math.max(W, H) / 140);

    // Draw overlays ONLY for cards belonging to the currently displayed frame
    if (overlayMode !== 'none' && activeFrameId) {
      for (const { card, cls } of active) {
        if (card.frameId !== activeFrameId) continue;
        if (overlayMode === 'match' && cls === 'nomatch') continue;
        const b = card.slabBox;
        const rect = svgEl('rect', {
          x: b.x,
          y: b.y,
          width: b.w,
          height: b.h,
          rx: cornerR,
          ry: cornerR,
          'stroke-width': strokeW,
          class: `slab-rect is-${cls}${selectedId === card.id ? ' is-selected' : ''}`,
        });
        rect.addEventListener('click', (e) => {
          e.stopPropagation();
          selectCard(card.id, false);
        });
        highlightSvg.append(rect);

        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = `canvas-badge is-${cls}${selectedId === card.id ? ' is-selected' : ''}`;
        const pillFontScale = (Math.max(W, H) / 1350) * (badgeScale / 1.35);
        pill.style.left = `${b.x + b.w * 0.5}px`;
        pill.style.top = `${Math.max(24, b.y)}px`;
        pill.style.transform = `translate(-50%, -100%) scale(${Math.max(0.7, Math.min(2.6, pillFontScale)).toFixed(2)})`;
        pill.textContent = `${card.grader} ${card.cert}`;
        if (card.source === 'ocr') {
          const tag = document.createElement('span');
          tag.className = 'ocr-tag';
          tag.textContent = 'OCR';
          pill.append(tag);
        }
        pill.addEventListener('click', (e) => {
          e.stopPropagation();
          selectCard(card.id, false);
        });
        highlightBadges.append(pill);
      }
    }

    const listItems = active.filter(({ cls }) => {
      if (listFilter === 'match') return cls === 'match';
      if (listFilter === 'nomatch') return cls === 'nomatch';
      return true;
    });

    resultsList.replaceChildren();
    if (!listItems.length) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = active.length
        ? 'No cards match this filter tab.'
        : totalUnread
          ? 'No barcodes decoded yet. Try "Read Printed Cert # (OCR)", hold the camera closer, or shoot in 4K.'
          : 'No slab barcodes found. Try getting closer, reducing glass glare, or toggling graders above.';
      resultsList.append(empty);
      return;
    }

    for (const { card, cls } of listItems) {
      const row = document.createElement('div');
      row.className = `card-row is-${cls}${selectedId === card.id ? ' is-selected' : ''}`;
      row.dataset.id = card.id;

      const thumb = document.createElement('img');
      thumb.className = 'card-thumb';
      thumb.src = card.thumbUrl;
      thumb.alt = `${card.grader} ${card.cert}`;

      const info = document.createElement('div');
      info.className = 'card-info';

      const titleLine = document.createElement('div');
      titleLine.className = 'card-title-line';
      const chip = document.createElement('span');
      chip.className = `card-grader-chip is-${cls}`;
      chip.textContent = card.grader;
      const certSpan = document.createElement('span');
      certSpan.textContent = card.cert;
      titleLine.append(chip, certSpan);

      const metaLine = document.createElement('div');
      metaLine.className = 'card-meta-line';
      const statusLabel = cls === 'match' ? 'In range' : cls === 'nomatch' ? 'Out of range' : 'Scanned';
      const timeTag = resultFrames.length > 1 && Number.isFinite(card.timeSec) ? ` · ${card.timeSec.toFixed(1)}s` : '';
      metaLine.textContent = `${statusLabel} · ${card.format}${card.framesCount > 1 ? ` · ${card.framesCount} frames` : ''}${timeTag}`;

      const actions = document.createElement('div');
      actions.className = 'card-actions';

      const g = GRADER_MAP[card.grader];
      const verifyLink = document.createElement('a');
      verifyLink.className = 'card-link';
      verifyLink.href = card.certUrl || (g ? g.certUrl(card.cert) : '#');
      verifyLink.target = '_blank';
      verifyLink.rel = 'noopener noreferrer';
      verifyLink.textContent = `Verify ${card.grader}`;
      verifyLink.append(makeExtIcon());
      verifyLink.addEventListener('click', (e) => e.stopPropagation());

      const ebayLink = document.createElement('a');
      ebayLink.className = 'card-link';
      ebayLink.href = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(`${card.grader} ${card.cert}`)}`;
      ebayLink.target = '_blank';
      ebayLink.rel = 'noopener noreferrer';
      ebayLink.textContent = 'eBay';
      ebayLink.append(makeExtIcon());
      ebayLink.addEventListener('click', (e) => e.stopPropagation());

      actions.append(verifyLink, ebayLink);
      info.append(titleLine, metaLine, actions);
      row.append(thumb, info);
      row.addEventListener('click', () => selectCard(card.id, true));
      resultsList.append(row);
    }
  }

  async function selectCard(id, zoomToCard = false) {
    selectedId = selectedId === id && !zoomToCard ? null : id;
    const card = selectedId ? currentCards.find((c) => c.id === selectedId) : null;
    if (card && card.frameId) {
      const targetIdx = resultFrames.findIndex((f) => f.id === card.frameId);
      if (targetIdx >= 0 && targetIdx !== activeFrameIdx) {
        await showResultFrame(targetIdx, false);
      } else {
        renderResults();
      }
    } else {
      renderResults();
    }
    const row = resultsList.querySelector(`.card-row[data-id="${CSS.escape(id)}"]`);
    if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (zoomToCard && card) focusBoxInViewport(card.slabBox);
  }

  // ---------------------------------------------------------------------------
  // Pan & Zoom Viewport
  // ---------------------------------------------------------------------------
  function applyTransform() {
    stage.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  }

  function fitViewport() {
    const vw = viewport.clientWidth || 1;
    const vh = viewport.clientHeight || 1;
    const cw = resultCanvas.width || 1;
    const ch = resultCanvas.height || 1;
    const pad = 24;
    const s = Math.min((vw - pad) / cw, (vh - pad) / ch, 1.5);
    view.minScale = Math.min(0.15, s * 0.5);
    view.scale = s;
    view.x = (vw - cw * s) * 0.5;
    view.y = (vh - ch * s) * 0.5;
    applyTransform();
  }

  function focusBoxInViewport(box) {
    const vw = viewport.clientWidth || 1;
    const vh = viewport.clientHeight || 1;
    const targetScale = Math.max(view.scale, Math.min(2.2, Math.min(vw / (box.w * 2.4), vh / (box.h * 2.0))));
    view.scale = Math.max(view.minScale, Math.min(view.maxScale, targetScale));
    view.x = vw * 0.5 - (box.x + box.w * 0.5) * view.scale;
    view.y = vh * 0.5 - (box.y + box.h * 0.5) * view.scale;
    applyTransform();
  }

  function zoomAt(factor, clientX, clientY) {
    const rect = viewport.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const nextScale = Math.max(view.minScale, Math.min(view.maxScale, view.scale * factor));
    const ratio = nextScale / view.scale;
    view.x = px - (px - view.x) * ratio;
    view.y = py - (py - view.y) * ratio;
    view.scale = nextScale;
    applyTransform();
  }

  function setupViewportGestures() {
    viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomAt(e.deltaY < 0 ? 1.14 : 1 / 1.14, e.clientX, e.clientY);
    }, { passive: false });

    const pointers = new Map();
    let lastDist = 0;
    let lastMid = null;
    let dragLast = null;

    viewport.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.canvas-badge, .ocr-banner')) return;
      viewport.setPointerCapture(e.pointerId);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1) {
        dragLast = { x: e.clientX, y: e.clientY };
        viewport.classList.add('is-dragging');
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        lastDist = Math.hypot(b.x - a.x, b.y - a.y);
        lastMid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      }
    });

    viewport.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 1 && dragLast) {
        view.x += e.clientX - dragLast.x;
        view.y += e.clientY - dragLast.y;
        dragLast = { x: e.clientX, y: e.clientY };
        applyTransform();
      } else if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
        if (lastDist > 0 && lastMid) {
          view.x += mid.x - lastMid.x;
          view.y += mid.y - lastMid.y;
          zoomAt(dist / lastDist, mid.x, mid.y);
        }
        lastDist = dist;
        lastMid = mid;
      }
    });

    const release = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) { lastDist = 0; lastMid = null; }
      if (pointers.size === 1) {
        const p = [...pointers.values()][0];
        dragLast = { x: p.x, y: p.y };
      } else if (pointers.size === 0) {
        dragLast = null;
        viewport.classList.remove('is-dragging');
      }
    };
    viewport.addEventListener('pointerup', release);
    viewport.addEventListener('pointercancel', release);
    window.addEventListener('resize', () => { if (!viewResult.hidden) fitViewport(); });
  }

  // ---------------------------------------------------------------------------
  // Export Annotated Frame & Recorded Live Video
  // ---------------------------------------------------------------------------
  async function exportAnnotatedImage() {
    const W = resultCanvas.width;
    const H = resultCanvas.height;
    if (!W || !H) return;
    const activeFrame = resultFrames[activeFrameIdx];
    const activeFrameId = activeFrame ? activeFrame.id : null;

    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const ctx = out.getContext('2d');
    ctx.drawImage(resultCanvas, 0, 0);

    if (overlayMode !== 'none' && activeFrameId) {
      const borderPx = Math.max(1, Number(settings.borderPx) || 4);
      const badgeScale = Math.min(2.2, Math.max(0.75, Number(settings.badgeScale) || 1.25));
      const strokeW = Math.max(3, Math.round((borderPx / 4) * (Math.max(W, H) / 360)));
      const cornerR = Math.round(Math.max(W, H) / 140);
      const fontSize = Math.max(16, Math.round((Math.max(W, H) / 72) * (badgeScale / 1.3)));

      for (const card of currentCards) {
        if (card.frameId !== activeFrameId) continue;
        if (!settings.graders[card.grader]) continue;
        const cls = classifyCard(card);
        if (overlayMode === 'match' && cls === 'nomatch') continue;
        const b = card.slabBox;

        ctx.save();
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(b.x, b.y, b.w, b.h, cornerR);
        else ctx.rect(b.x, b.y, b.w, b.h);
        ctx.fillStyle = cls === 'match'
          ? 'rgba(46, 160, 67, 0.14)'
          : cls === 'norange'
            ? 'rgba(56, 139, 253, 0.14)'
            : 'rgba(13, 17, 23, 0.44)';
        ctx.fill();
        ctx.lineWidth = strokeW;
        ctx.strokeStyle = cls === 'match' ? '#2ea043' : cls === 'norange' ? '#388bfd' : 'rgba(139, 148, 158, 0.85)';
        ctx.stroke();

        const label = `${card.grader} ${card.cert}${card.source === 'ocr' ? ' (OCR)' : ''}`;
        ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
        const padX = Math.round(fontSize * 0.55);
        const padY = Math.round(fontSize * 0.32);
        const tw = ctx.measureText(label).width;
        const pw = tw + padX * 2;
        const ph = fontSize + padY * 2;
        const px = Math.max(4, Math.min(W - pw - 4, b.x + (b.w - pw) * 0.5));
        const py = Math.max(4, b.y - ph - 6);

        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(px, py, pw, ph, Math.round(fontSize * 0.4));
        else ctx.rect(px, py, pw, ph);
        ctx.fillStyle = cls === 'match' ? '#1a7f37' : cls === 'norange' ? '#0969da' : 'rgba(72, 79, 88, 0.92)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(255,255,255,0.45)';
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, px + padX, py + ph * 0.52);
        ctx.restore();
      }
    }

    const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/jpeg', 0.92));
    out.width = 0;
    out.height = 0;
    if (!blob) return;

    const filename = `slab-scan-${Date.now()}.jpg`;
    if (MOBILE && navigator.canShare) {
      const shareFile = new File([blob], filename, { type: 'image/jpeg' });
      if (navigator.canShare({ files: [shareFile] })) {
        try {
          await navigator.share({ files: [shareFile], title: 'Slab Case Scan' });
          return;
        } catch { /* fallback to download */ }
      }
    }
    downloadBlob(blob, filename);
  }

  function formatBytesMB(bytes) {
    if (!bytes) return '';
    return bytes >= 1024 * 1024
      ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function setRecordedVideo(rec) {
    lastRecordedVideo = rec && rec.blob && rec.blob.size > 0 ? rec : null;
    if (!btnExportVideo) return;
    if (lastRecordedVideo) {
      btnExportVideo.hidden = false;
      if (btnExportVideoLabel) {
        btnExportVideoLabel.textContent = `Save Video (${formatBytesMB(lastRecordedVideo.blob.size)})`;
      }
    } else {
      btnExportVideo.hidden = true;
      if (btnExportVideoLabel) btnExportVideoLabel.textContent = 'Save Video';
    }
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  async function exportRecordedVideo() {
    if (!lastRecordedVideo || !lastRecordedVideo.blob) return;
    const { blob, filename, mimeType } = lastRecordedVideo;
    if (MOBILE && navigator.canShare) {
      try {
        const shareFile = new File([blob], filename, { type: mimeType || blob.type || 'video/mp4' });
        if (navigator.canShare({ files: [shareFile] })) {
          await navigator.share({ files: [shareFile], title: 'Slab Case Live Recording' });
          return;
        }
      } catch (e) {
        if (e && e.name === 'AbortError') return;
      }
    }
    downloadBlob(blob, filename);
  }

  function pickRecorderMime() {
    if (typeof window.MediaRecorder !== 'function') return null;
    const candidates = [
      'video/mp4;codecs=hvc1',
      'video/mp4;codecs=avc1.42E01E',
      'video/mp4;codecs=avc1',
      'video/mp4',
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    for (const m of candidates) {
      try {
        if (window.MediaRecorder.isTypeSupported(m)) return m;
      } catch { /* ignore */ }
    }
    return '';
  }

  function makeLiveVideoFilename(mimeType) {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const ext = /mp4/i.test(mimeType || '') ? 'mp4' : 'webm';
    return `slab-live-${stamp}.${ext}`;
  }

  async function stopLiveRecorder(sess, keepVideo = true) {
    if (!sess || !sess.recorder) return null;
    const rec = sess.recorder;
    sess.recorder = null;
    if (rec.state !== 'inactive') {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve(); } };
        const timer = setTimeout(finish, 1800);
        rec.addEventListener('stop', finish, { once: true });
        try { rec.stop(); } catch { finish(); }
      });
    }
    if (!keepVideo || !sess.recordedChunks || !sess.recordedChunks.length) return null;
    const mimeType = sess.recordedMime || (sess.recordedChunks[0] && sess.recordedChunks[0].type) || 'video/webm';
    const blob = new Blob(sess.recordedChunks, { type: mimeType });
    sess.recordedChunks = [];
    if (!blob.size) return null;
    return { blob, mimeType, filename: makeLiveVideoFilename(mimeType) };
  }

  // ---------------------------------------------------------------------------
  // Real-Time 4K Live Camera Scanner (Off-Thread Web Worker + Video Recording)
  // ---------------------------------------------------------------------------
  let liveStream = null;
  let liveLoopActive = false;
  let liveScanSession = null;

  let liveWorker = null;
  let liveWorkerFailed = false;
  let liveWorkerReqId = 0;
  const liveWorkerPending = new Map();

  function getLiveScanWorker() {
    if (liveWorkerFailed) return null;
    if (liveWorker) return liveWorker;
    if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
      liveWorkerFailed = true;
      return null;
    }
    try {
      const w = new Worker('scanner-worker.js');
      w.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg || msg.type !== 'result') return;
        const p = liveWorkerPending.get(msg.id);
        if (p) {
          liveWorkerPending.delete(msg.id);
          p.resolve({ detections: msg.detections || [], candidateLabels: msg.candidateLabels || [] });
        }
      };
      w.onerror = () => {
        liveWorkerFailed = true;
        for (const p of liveWorkerPending.values()) p.reject(new Error('worker error'));
        liveWorkerPending.clear();
        try { w.terminate(); } catch { /* ignore */ }
        if (liveWorker === w) liveWorker = null;
      };
      w.postMessage({ type: 'init' });
      liveWorker = w;
      return w;
    } catch {
      liveWorkerFailed = true;
      return null;
    }
  }

  async function scanLiveFrameOffThread(canvas, opts) {
    const w = getLiveScanWorker();
    if (w) {
      try {
        const bitmap = await createImageBitmap(canvas);
        const id = ++liveWorkerReqId;
        return await new Promise((resolve, reject) => {
          liveWorkerPending.set(id, { resolve, reject });
          w.postMessage({
            type: 'scan',
            id,
            bitmap,
            allowed: opts.allowed,
            scanLabels: !!opts.scanLabels,
            detectLabels: opts.detectLabels !== false,
            thorough: !!opts.thorough,
          }, [bitmap]);
        });
      } catch { /* fall back to main thread */ }
    }
    return window.SlabDecoder.scanMultiSlabCanvas(canvas, opts);
  }

  function terminateLiveWorker() {
    for (const p of liveWorkerPending.values()) p.resolve({ detections: [], candidateLabels: [] });
    liveWorkerPending.clear();
    if (liveWorker) {
      try { liveWorker.terminate(); } catch { /* ignore */ }
      liveWorker = null;
    }
  }

  function setLiveHud(text, stateClass = '') {
    liveHud.textContent = text;
    liveHud.classList.toggle('is-warn', stateClass === 'warn');
    liveHud.classList.toggle('is-steady', stateClass === 'steady');
    liveHud.classList.toggle('is-good', stateClass === 'good');
  }

  function renderLiveOverlay(vw, vh, freshDetections, unreadLabelsInFrame) {
    liveOverlay.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    liveOverlay.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    liveOverlay.replaceChildren();

    const refDim = Math.max(vw, vh);
    const strokeW = Math.max(4, Math.round(refDim / 280));
    const fontSize = Math.max(20, Math.round(refDim / 48));
    const padX = Math.round(fontSize * 0.5);
    const pillH = Math.round(fontSize * 1.48);

    const drawPill = (x, y, label, fill) => {
      const estW = Math.round(label.length * fontSize * 0.58 + padX * 2);
      const px = Math.max(4, Math.min(vw - estW - 4, x));
      const py = Math.max(4, y - pillH - 6);
      liveOverlay.append(svgEl('rect', {
        x: px, y: py, width: estW, height: pillH,
        fill, class: 'live-tag-bg',
      }));
      const txt = svgEl('text', {
        x: px + padX, y: py + pillH * 0.52,
        'font-size': fontSize,
        class: 'live-tag-text',
      });
      txt.textContent = label;
      liveOverlay.append(txt);
    };

    for (const lbl of unreadLabelsInFrame) {
      liveOverlay.append(svgEl('rect', {
        x: lbl.x, y: lbl.y, width: lbl.w, height: lbl.h,
        rx: 10, 'stroke-width': Math.max(3, strokeW - 1),
        class: 'live-unread-box',
      }));
      drawPill(lbl.x, lbl.y, `${lbl.grader} · Hold steady`, 'rgba(180, 83, 9, 0.92)');
    }

    for (const d of freshDetections) {
      const cls = classifyCard(d);
      const col = cls === 'match' ? '#2ea043' : cls === 'norange' ? '#388bfd' : '#8b949e';
      const pillFill = cls === 'match' ? '#1a7f37' : cls === 'norange' ? '#0969da' : 'rgba(72, 79, 88, 0.92)';
      liveOverlay.append(svgEl('rect', {
        x: d.slabBox.x, y: d.slabBox.y, width: d.slabBox.w, height: d.slabBox.h,
        rx: 12, stroke: col, 'stroke-width': strokeW,
        class: 'live-scanned-box',
      }));
      drawPill(d.slabBox.x, d.slabBox.y, `${d.grader} ${d.cert}`, pillFill);
    }
  }

  async function openLiveCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      alert('Live camera requires HTTPS (or localhost). Use "Take Photo" or "Record Video" instead!');
      return;
    }
    try {
      const constraintTiers = [
        { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 }, frameRate: { ideal: 30 } },
        { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        { facingMode: { ideal: 'environment' } },
      ];
      let stream = null;
      let lastErr = null;
      for (const videoConstraints of constraintTiers) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!stream) throw lastErr || new Error('Camera access denied');
      liveStream = stream;

      const track = liveStream.getVideoTracks()[0];
      if (track && typeof track.getCapabilities === 'function') {
        try {
          const caps = track.getCapabilities();
          if (caps && Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
          }
        } catch { /* optional */ }
      }

      liveVideo.srcObject = liveStream;
      await liveVideo.play();
      showView('live');
      if (liveCountPill) liveCountPill.hidden = true;
      const vw = liveVideo.videoWidth;
      const vh = liveVideo.videoHeight;
      const resTag = Math.max(vw, vh) >= 3000 ? '4K' : `${vw}×${vh}`;
      setLiveHud(`Rear camera (${resTag}) · tap Start Live Scan or Snap Photo`);
      liveLoopActive = true;
      runLiveCameraLoop();
    } catch (e) {
      alert(`Could not open live camera: ${e.message}. Try "Take Photo" or "Record Video".`);
    }
  }

  function releaseLiveSession(sess) {
    if (!sess) return;
    if (sess.frames) {
      for (const f of sess.frames.values()) {
        if (f.canvas) { f.canvas.width = 0; f.canvas.height = 0; f.canvas = null; }
      }
      sess.frames.clear();
    }
  }

  function closeLiveCamera() {
    liveLoopActive = false;
    terminateLiveWorker();
    if (liveScanSession && liveScanSession.recorder && liveScanSession.recorder.state !== 'inactive') {
      try { liveScanSession.recorder.stop(); } catch { /* ignore */ }
      liveScanSession.recorder = null;
    }
    releaseLiveSession(liveScanSession);
    liveScanSession = null;
    if (liveStream) {
      liveStream.getTracks().forEach((t) => t.stop());
      liveStream = null;
    }
    liveVideo.srcObject = null;
    liveOverlay.replaceChildren();
    if (liveCountPill) liveCountPill.hidden = true;
    setLiveHud('Rear camera active');
    btnLiveRec.classList.remove('btn-danger');
    btnLiveRec.classList.add('btn-primary');
    liveRecLabel.textContent = 'Start Live Scan';
  }

  function startLiveScanSession() {
    const vw = liveVideo.videoWidth;
    const vh = liveVideo.videoHeight;
    if (!vw || !vh) return;
    setRecordedVideo(null);

    // Record a full-resolution copy of the live camera stream for debugging/sharing
    let recorder = null;
    let recordedMime = '';
    const recordedChunks = [];
    if (typeof window.MediaRecorder === 'function' && liveStream) {
      try {
        const mime = pickRecorderMime();
        const opts = { videoBitsPerSecond: Math.max(vw, vh) >= 3000 ? 14_000_000 : 8_000_000 };
        if (mime) opts.mimeType = mime;
        recorder = new window.MediaRecorder(liveStream, opts);
        recordedMime = recorder.mimeType || mime || 'video/webm';
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
        };
        recorder.start(500);
      } catch (e) {
        console.warn('[Slab Scanner] Live MediaRecorder unavailable', e);
        recorder = null;
      }
    }

    liveScanSession = {
      origW: vw,
      origH: vh,
      startMs: Date.now(),
      recorder,
      recordedMime,
      recordedChunks,
      frames: new Map(), // frameId -> { id, label, timeSec, width, height, hSharp, canvas, unreadLabels }
      byCert: new Map(),
      frameSeq: 0,
      lastScanMs: 0,
      lastUnreadSnapMs: 0,
      lastHudChangeMs: 0,
      scansCompleted: 0,
    };
    if (liveCountPill) {
      liveCountPill.hidden = false;
      liveCountPill.textContent = '0 cards scanned';
    }
    btnLiveRec.classList.remove('btn-primary');
    btnLiveRec.classList.add('btn-danger');
    liveRecLabel.textContent = 'Finish Scan';
    setLiveHud('Scanning live… pan slowly and pause on amber labels');
  }

  async function finishLiveScanSession() {
    const sess = liveScanSession;
    liveScanSession = null;
    liveLoopActive = false;
    terminateLiveWorker();

    // Finalize MediaRecorder BEFORE stopping MediaStream tracks
    const recordedVideo = await stopLiveRecorder(sess, true);
    if (recordedVideo) {
      setRecordedVideo(recordedVideo);
      if (!MOBILE) downloadBlob(recordedVideo.blob, recordedVideo.filename);
    }

    if (liveStream) {
      liveStream.getTracks().forEach((t) => t.stop());
      liveStream = null;
    }
    liveVideo.srcObject = null;
    if (liveCountPill) liveCountPill.hidden = true;
    btnLiveRec.classList.remove('btn-danger');
    btnLiveRec.classList.add('btn-primary');
    liveRecLabel.textContent = 'Start Live Scan';

    if (!sess || sess.frames.size === 0) {
      releaseLiveSession(sess);
      showView('capture');
      return;
    }

    releaseResultFrames();
    const usedFrameIds = new Set([...sess.byCert.values()].map((c) => c.frameId));
    const allFrames = [...sess.frames.values()];
    const unreadKeep = allFrames
      .filter((f) => !usedFrameIds.has(f.id) && f.unreadLabels && f.unreadLabels.length > 0)
      .sort((a, b) => b.hSharp - a.hSharp)
      .slice(0, 12);
    const keepSet = new Set([...usedFrameIds, ...unreadKeep.map((f) => f.id)]);
    if (keepSet.size === 0 && allFrames.length > 0) {
      keepSet.add([...allFrames].sort((a, b) => b.hSharp - a.hSharp)[0].id);
    }

    // Transfer ownership of kept frame canvases to resultFrames; free unused canvases
    resultFrames = [];
    for (const f of allFrames) {
      if (keepSet.has(f.id)) {
        resultFrames.push({ ...f, blob: null });
      } else if (f.canvas) {
        f.canvas.width = 0;
        f.canvas.height = 0;
      }
    }
    resultFrames.sort((a, b) => a.timeSec - b.timeSec);
    sess.frames.clear();

    currentCards = [...sess.byCert.values()].map((c, idx) => ({
      id: `live_${idx}_${c.grader}_${c.cert}`,
      ...c,
    }));

    let startIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < resultFrames.length; i++) {
      const f = resultFrames[i];
      const own = currentCards.filter((c) => c.frameId === f.id).length;
      const sc = own * 10000 + f.hSharp;
      if (sc > bestScore) { bestScore = sc; startIdx = i; }
    }

    const durSec = ((Date.now() - sess.startMs) / 1000).toFixed(1);
    currentModeMeta = `Live scan (${durSec}s · ${sess.scansCompleted} scans · ${resultFrames.length} frame${resultFrames.length === 1 ? '' : 's'} kept) · ${sess.origW}×${sess.origH}px`;
    selectedId = null;

    await presentResultView(startIdx);
  }

  async function runLiveCameraLoop() {
    const frameC = document.createElement('canvas');
    const frameCtx = frameC.getContext('2d', { willReadFrequently: true });
    const sharpC = document.createElement('canvas');
    const sharpCtx = sharpC.getContext('2d', { willReadFrequently: true });
    const motionC = document.createElement('canvas');
    motionC.width = 96;
    motionC.height = 96;
    const motionCtx = motionC.getContext('2d', { willReadFrequently: true });
    let prevMotionLuma = null;

    getLiveScanWorker();

    let scanInFlight = false;
    let lastPreviewScanMs = 0;
    let latestDetections = [];
    let latestUnreadLabels = [];
    let latestScanTimeMs = 0;

    const cloneFrameCanvas = (src, vw, vh) => {
      const c = document.createElement('canvas');
      const capScale = Math.min(1, (MOBILE ? 2400 : 3200) / Math.max(vw, vh));
      c.width = Math.round(vw * capScale);
      c.height = Math.round(vh * capScale);
      c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
      return { canvas: c, scale: capScale };
    };

    const scaleRect = (r, s) => (r && s !== 1
      ? { x: r.x * s, y: r.y * s, w: r.w * s, h: r.h * s }
      : r);

    while (liveLoopActive) {
      const t0 = performance.now();
      if (liveVideo.readyState >= 2 && liveVideo.videoWidth > 0) {
        const vw = liveVideo.videoWidth;
        const vh = liveVideo.videoHeight;
        if (frameC.width !== vw || frameC.height !== vh) {
          frameC.width = vw;
          frameC.height = vh;
        }
        frameCtx.drawImage(liveVideo, 0, 0, vw, vh);

        // Anisotropic horizontal sharpness probe (~0.8ms)
        const sW = Math.max(240, Math.round(vw * 0.5));
        const sH = Math.min(240, vh);
        if (sharpC.width !== sW || sharpC.height !== sH) {
          sharpC.width = sW;
          sharpC.height = sH;
        }
        sharpCtx.drawImage(frameC, 0, 0, sW, sH);
        const hSharp = window.SlabDecoder.measureHorizSharpness(sharpCtx.getImageData(0, 0, sW, sH)).global;

        // Cheap 96x96 luma frame-difference motion meter (~0.1ms, no stitcher needed!)
        motionCtx.drawImage(frameC, 0, 0, 96, 96);
        const md = motionCtx.getImageData(0, 0, 96, 96).data;
        const curLuma = new Uint8Array(96 * 96);
        let diffSum = 0;
        for (let i = 0, j = 0; i < curLuma.length; i++, j += 4) {
          const l = (md[j] * 77 + md[j + 1] * 150 + md[j + 2] * 29) >> 8;
          curLuma[i] = l;
          if (prevMotionLuma) diffSum += Math.abs(l - prevMotionLuma[i]);
        }
        const motionScore = prevMotionLuma ? diffSum / curLuma.length : 0;
        prevMotionLuma = curLuma;

        const now = Date.now();
        const sess = liveScanSession;

        if (sess) {
          const isSteady = motionScore < 14 && hSharp >= 45;
          if (!scanInFlight && now - sess.lastScanMs >= (isSteady ? 140 : 220)) {
            scanInFlight = true;
            sess.lastScanMs = now;
            const jobSess = sess;
            const jobTimeSec = (now - sess.startMs) / 1000;
            const jobHSharp = hSharp;
            const jobSnap = cloneFrameCanvas(frameC, vw, vh);

            scanLiveFrameOffThread(frameC, {
              allowed: { ...settings.graders },
              thorough: false,
              scanLabels: isSteady,
              detectLabels: true,
            }).then(({ detections, candidateLabels }) => {
              if (!liveLoopActive || liveScanSession !== jobSess) {
                jobSnap.canvas.width = 0;
                jobSnap.canvas.height = 0;
                return;
              }
              jobSess.scansCompleted++;
              const unread = findUnreadLabels(candidateLabels || [], detections);
              let keptSnap = false;
              const frameId = `live_f_${++jobSess.frameSeq}`;

              const ensureFrameSaved = () => {
                if (!keptSnap) {
                  keptSnap = true;
                  const unreadScaled = unread.map((u) => {
                    const su = { ...scaleRect(u, jobSnap.scale), grader: u.grader, localSharp: u.localSharp };
                    return { ...su, ocrCrop: extractCertOcrCrop(jobSnap.canvas, su) };
                  });
                  jobSess.frames.set(frameId, {
                    id: frameId,
                    label: `${jobTimeSec.toFixed(1)}s`,
                    timeSec: jobTimeSec,
                    width: jobSnap.canvas.width,
                    height: jobSnap.canvas.height,
                    hSharp: jobHSharp,
                    canvas: jobSnap.canvas,
                    unreadLabels: unreadScaled,
                  });
                }
              };

              for (const det of detections) {
                const key = `${det.grader}:${det.cert}`;
                const cx = (det.slabBox.x + det.slabBox.w * 0.5) / vw - 0.5;
                const cy = (det.slabBox.y + det.slabBox.h * 0.5) / vh - 0.5;
                const score = jobHSharp * (0.6 + (1 - Math.hypot(cx, cy))) + (det.labelBox ? 50 : 0);
                const prev = jobSess.byCert.get(key);
                if (!prev || score > prev.score) {
                  ensureFrameSaved();
                  const sSlab = scaleRect(det.slabBox, jobSnap.scale);
                  const sBar = scaleRect(det.barcodeBox, jobSnap.scale);
                  const sLbl = scaleRect(det.labelBox, jobSnap.scale);
                  const cardObj = {
                    ...det,
                    slabBox: sSlab,
                    barcodeBox: sBar,
                    labelBox: sLbl,
                    frameId,
                    timeSec: jobTimeSec,
                    score,
                    framesCount: prev ? prev.framesCount + 1 : 1,
                    thumbUrl: makeCardThumb(jobSnap.canvas, { slabBox: sSlab, labelBox: sLbl }),
                  };
                  jobSess.byCert.set(key, cardObj);
                } else {
                  prev.framesCount++;
                }
              }

              // Also save periodic sharp frames with unread labels (for optional post-scan neural OCR)
              if (!keptSnap && unread.length > 0 && jobHSharp >= 55 && jobSess.frames.size < 32 && Date.now() - jobSess.lastUnreadSnapMs >= 900) {
                jobSess.lastUnreadSnapMs = Date.now();
                ensureFrameSaved();
              }

              // Always keep at least 1 frame so Finish Scan shows something even if 0 cards decoded
              if (!keptSnap && jobSess.frames.size === 0) {
                ensureFrameSaved();
              }

              if (!keptSnap) {
                jobSnap.canvas.width = 0;
                jobSnap.canvas.height = 0;
              }

              latestDetections = detections;
              latestUnreadLabels = unread;
              latestScanTimeMs = Date.now();
              if (liveCountPill) {
                const n = jobSess.byCert.size;
                liveCountPill.textContent = `${n} card${n === 1 ? '' : 's'} scanned`;
              }
            }).catch(() => {
              jobSnap.canvas.width = 0;
              jobSnap.canvas.height = 0;
            }).finally(() => {
              scanInFlight = false;
            });
          }

          const fresh = now - latestScanTimeMs < 650 ? latestDetections : [];
          const unreadVis = now - latestScanTimeMs < 650 ? latestUnreadLabels : [];
          renderLiveOverlay(vw, vh, fresh, unreadVis);

          if (now - sess.lastHudChangeMs >= 350) {
            const seen = sess.byCert.size;
            if (motionScore >= 16) {
              setLiveHud(`Move slower — panning too fast · ${seen} scanned`, 'warn');
            } else if (hSharp < 45) {
              setLiveHud(`Hold steady to focus… · ${seen} scanned`, 'warn');
            } else if (unreadVis.length > 0) {
              setLiveHud(`Hold steady on ${unreadVis.length} amber slab${unreadVis.length === 1 ? '' : 's'} · ${seen} scanned`, 'steady');
            } else if (seen > 0) {
              setLiveHud(`All visible slabs scanned (${seen} total) — pan to next`, 'good');
            } else {
              setLiveHud('Scanning live… aim closer at slab labels');
            }
            sess.lastHudChangeMs = now;
          }
        } else if (!scanInFlight && now - lastPreviewScanMs >= 220) {
          scanInFlight = true;
          lastPreviewScanMs = now;
          const isSteady = hSharp >= 45 && motionScore < 14;
          scanLiveFrameOffThread(frameC, {
            allowed: { ...settings.graders },
            thorough: false,
            scanLabels: isSteady,
            detectLabels: true,
          }).then(({ detections, candidateLabels }) => {
            if (!liveLoopActive || liveScanSession) return;
            const unread = findUnreadLabels(candidateLabels || [], detections);
            renderLiveOverlay(vw, vh, detections, unread);
            if (detections.length && !unread.length) {
              setLiveHud(`Scanned: ${detections.map((d) => `${d.grader} ${d.cert}`).join(' · ')}`, 'good');
            } else if (unread.length) {
              setLiveHud(`${detections.length} scanned · hold steady on ${unread.length} amber label${unread.length === 1 ? '' : 's'}`, 'steady');
            } else if (hSharp < 40) {
              setLiveHud('Hold steady to focus · tap Start Live Scan', 'warn');
            }
          }).catch(() => { /* ignore */ }).finally(() => {
            scanInFlight = false;
          });
        }
      }
      const elapsed = performance.now() - t0;
      const targetWait = liveScanSession ? Math.max(16, 40 - elapsed) : Math.max(40, 120 - elapsed);
      await sleep(targetWait);
    }
    frameC.width = 0;
    frameC.height = 0;
    sharpC.width = 0;
    sharpC.height = 0;
    motionC.width = 0;
    motionC.height = 0;
  }

  function snapLivePhoto() {
    if (!liveVideo.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = liveVideo.videoWidth;
    c.height = liveVideo.videoHeight;
    c.getContext('2d').drawImage(liveVideo, 0, 0, c.width, c.height);
    closeLiveCamera();
    processImageFile(c, 'Camera Snapshot');
  }

  function toggleLiveRecord() {
    if (liveScanSession) finishLiveScanSession();
    else startLiveScanSession();
  }

  // ---------------------------------------------------------------------------
  // Event Wiring
  // ---------------------------------------------------------------------------
  function handleFile(file) {
    if (!file) return;
    const type = (file.type || '').toLowerCase();
    const name = (file.name || '').toLowerCase();
    const isVideo = type.startsWith('video/') || /\.(mov|mp4|m4v|webm|mkv)$/i.test(name);
    if (isVideo) {
      processVideoFile(file).catch((e) => {
        console.error(e);
        alert(`Video scan failed: ${e.message}`);
        showView('capture');
      });
    } else {
      processImageFile(file, file.name || 'Photo').catch((e) => {
        console.error(e);
        alert(`Photo scan failed: ${e.message}`);
        showView('capture');
      });
    }
  }

  function bindEvents() {
    $('btn-take-photo').addEventListener('click', () => { inputPhoto.value = ''; inputPhoto.click(); });
    $('btn-record-video').addEventListener('click', () => { inputVideo.value = ''; inputVideo.click(); });
    $('btn-choose-file').addEventListener('click', () => { inputFile.value = ''; inputFile.click(); });
    $('btn-live-camera').addEventListener('click', openLiveCamera);

    inputPhoto.addEventListener('change', () => handleFile(inputPhoto.files[0]));
    inputVideo.addEventListener('change', () => handleFile(inputVideo.files[0]));
    inputFile.addEventListener('change', () => handleFile(inputFile.files[0]));

    ['dragenter', 'dragover'].forEach((ev) => {
      dropZone.addEventListener(ev, (e) => { e.preventDefault(); dropZone.classList.add('is-dragover'); });
    });
    ['dragleave', 'drop'].forEach((ev) => {
      dropZone.addEventListener(ev, (e) => { e.preventDefault(); dropZone.classList.remove('is-dragover'); });
    });
    dropZone.addEventListener('drop', (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleFile(f);
    });

    $('btn-live-close').addEventListener('click', () => { closeLiveCamera(); showView('capture'); });
    $('btn-live-snap').addEventListener('click', snapLivePhoto);
    btnLiveRec.addEventListener('click', toggleLiveRecord);

    $('btn-cancel-scan').addEventListener('click', () => { cancelRequested = true; });
    $('btn-new-scan').addEventListener('click', () => showView('capture'));

    btnFramePrev.addEventListener('click', () => { if (activeFrameIdx > 0) showResultFrame(activeFrameIdx - 1, true); });
    btnFrameNext.addEventListener('click', () => { if (activeFrameIdx < resultFrames.length - 1) showResultFrame(activeFrameIdx + 1, true); });

    $('btn-zoom-in').addEventListener('click', () => {
      const r = viewport.getBoundingClientRect();
      zoomAt(1.3, r.left + r.width * 0.5, r.top + r.height * 0.5);
    });
    $('btn-zoom-out').addEventListener('click', () => {
      const r = viewport.getBoundingClientRect();
      zoomAt(1 / 1.3, r.left + r.width * 0.5, r.top + r.height * 0.5);
    });
    $('btn-zoom-fit').addEventListener('click', fitViewport);
    $('btn-export').addEventListener('click', exportAnnotatedImage);
    if (btnExportVideo) btnExportVideo.addEventListener('click', exportRecordedVideo);
    btnRunOcr.addEventListener('click', runOcrOnUnreadLabels);

    document.querySelectorAll('.seg-btn[data-overlay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        overlayMode = btn.dataset.overlay;
        document.querySelectorAll('.seg-btn[data-overlay]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderResults();
      });
    });

    document.querySelectorAll('.tab-btn[data-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        listFilter = btn.dataset.filter;
        document.querySelectorAll('.tab-btn[data-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderResults();
      });
    });

    $('btn-copy-all').addEventListener('click', async () => {
      const lines = currentCards
        .filter((c) => settings.graders[c.grader])
        .filter((c) => listFilter === 'all' || classifyCard(c) === listFilter)
        .map((c) => `${c.grader} ${c.cert}`);
      if (!lines.length) return;
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        const btn = $('btn-copy-all');
        const prev = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = prev; }, 1400);
      } catch { /* ignore */ }
    });

    setupViewportGestures();
  }

  window.__slabScanner = {
    processVideoFile,
    processImageFile,
    runOcrOnUnreadLabels,
    getResults: () => ({
      cards: currentCards,
      unreadLabelsCount: getTotalUnreadCount(),
      framesCount: resultFrames.length,
      width: resultCanvas.width,
      height: resultCanvas.height,
      meta: currentModeMeta,
      recordedVideo: lastRecordedVideo
        ? { size: lastRecordedVideo.blob.size, mimeType: lastRecordedVideo.mimeType, filename: lastRecordedVideo.filename }
        : null,
    }),
  };

  bindEvents();
  initSettingsAndDecoder();
})();
