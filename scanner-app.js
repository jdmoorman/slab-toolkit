/**
 * Standalone Phone Camera & Video Slab Scanner.
 * Uses SlabDecoder (zxing-wasm) and SlabStitcher (256-bit Color-BRIEF real-time 2D stitcher).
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
  const optStitch = $('opt-stitch');
  const dropZone = $('drop-zone');

  const viewCapture = $('view-capture');
  const viewLive = $('view-live');
  const viewProgress = $('view-progress');
  const viewResult = $('view-result');

  const liveVideo = $('live-video');
  const liveOverlay = $('live-overlay');
  const liveHud = $('live-hud');
  const livePanoPip = $('live-pano-pip');
  const livePanoCanvas = $('live-pano-canvas');
  const livePanoCount = $('live-pano-count');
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
  const stitchMeta = $('stitch-meta');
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
  let currentCards = [];
  let unreadLabels = [];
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
  // View & SVG helpers
  // ---------------------------------------------------------------------------
  function showView(which) {
    viewCapture.hidden = which !== 'capture';
    viewLive.hidden = which !== 'live';
    viewProgress.hidden = which !== 'progress';
    viewResult.hidden = which !== 'result';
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

  function clampRect(r, W, H) {
    const x = Math.max(0, Math.min(W - 1, Math.round(r.x)));
    const y = Math.max(0, Math.min(H - 1, Math.round(r.y)));
    const w = Math.max(10, Math.min(W - x, Math.round(r.w)));
    const h = Math.max(10, Math.min(H - y, Math.round(r.h)));
    return { x, y, w, h };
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
        // Partial/narrow PSA label box: keep wider horizontal span so leading digits aren't clipped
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

  function dedupeLabels(labels) {
    const out = [];
    for (const lbl of labels) {
      const cx = lbl.x + lbl.w * 0.5;
      const cy = lbl.y + lbl.h * 0.5;
      const incoming = lbl.ocrCrops ? [...lbl.ocrCrops] : (lbl.ocrCrop ? [lbl.ocrCrop] : []);
      const dup = out.find((o) => {
        const ocx = o.x + o.w * 0.5;
        const ocy = o.y + o.h * 0.5;
        return Math.abs(cx - ocx) < Math.max(o.w, lbl.w) * 0.55 && Math.abs(cy - ocy) < Math.max(o.h, lbl.h) * 0.7;
      });
      if (!dup) {
        const entry = { x: lbl.x, y: lbl.y, w: lbl.w, h: lbl.h, grader: lbl.grader, ocrCrops: incoming.slice(0, 3) };
        out.push(entry);
      } else if (incoming.length) {
        dup.ocrCrops.push(...incoming);
        dup.ocrCrops.sort((a, b) => (b.sharp || 0) - (a.sharp || 0));
        if (dup.ocrCrops.length > 3) dup.ocrCrops.length = 3;
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Single Image Scanning
  // ---------------------------------------------------------------------------
  async function processImageFile(fileOrCanvas, labelName = 'Photo') {
    cancelRequested = false;
    setRecordedVideo(null);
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
      isCancelled: () => cancelRequested,
    });
    if (cancelRequested) { showView('capture'); return; }

    progressBarFill.style.width = '100%';
    progressFound.textContent = `${detections.length} card${detections.length === 1 ? '' : 's'} found`;

    resultCanvas.width = srcCanvas.width;
    resultCanvas.height = srcCanvas.height;
    resultCanvas.getContext('2d').drawImage(srcCanvas, 0, 0);

    currentCards = detections.map((d, idx) => ({
      id: `card_${idx}_${d.grader}_${d.cert}`,
      ...d,
      framesCount: 1,
      thumbUrl: makeCardThumb(resultCanvas, d),
    }));
    unreadLabels = findUnreadLabels(candidateLabels, currentCards);
    currentModeMeta = `Single image · ${resultCanvas.width}×${resultCanvas.height}px · ${currentCards.length} scanned`;
    selectedId = null;

    showView('result');
    fitViewport();
    renderResults();
  }

  // ---------------------------------------------------------------------------
  // Video Scanning + Real-Time Streaming Stitcher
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
    const doStitch = optStitch.checked;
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
    let tracker = null;
    let livePreview = null;
    let thumbCanvas = null;
    let thumbCtx = null;
    let frameCanvas = null;
    let frameCtx = null;
    let sharpCanvas = null;
    let sharpCtx = null;
    let sharpW = 0;
    let sharpH = 0;

    const cachedBlobs = new Map(); // frameIndex -> { blob, hSharp, cancelled }
    const pendingEncodes = [];
    let bestFrameForFallback = { index: 0, timeSec: 0.05, hSharp: -1 };
    let lastStoredPose = null;
    let lastStoredIdx = -1;
    let lastStoredHSharp = -1;

    const initVideoPipeline = (w, h, durationSec) => {
      origW = w;
      origH = h;
      dur = durationSec;
      tracker = window.SlabStitcher.createTracker({
        origW,
        origH,
        maxOutDim: MOBILE ? 2200 : 2800,
      });
      livePreview = window.SlabStitcher.createLivePreview(tracker.TW, tracker.TH);

      thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = tracker.TW;
      thumbCanvas.height = tracker.TH;
      thumbCtx = thumbCanvas.getContext('2d', { willReadFrequently: true });

      frameCanvas = document.createElement('canvas');
      frameCanvas.width = origW;
      frameCanvas.height = origH;
      frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true });

      // Anisotropic sharpness probe (half-res X for full horizontal blur sensitivity, 240px Y for 4x faster GPU readback)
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
      return window.SlabDecoder.measureHorizSharpness(sharpCtx.getImageData(0, 0, sharpW, sharpH));
    };

    const snapshotFrameBlob = (frameIndex, drawFn, hSharp = 0) => {
      const entry = { blob: null, hSharp, cancelled: false };
      cachedBlobs.set(frameIndex, entry);
      const snap = document.createElement('canvas');
      snap.width = origW;
      snap.height = origH;
      drawFn(snap.getContext('2d'), origW, origH);
      const p = new Promise((resolve) => {
        snap.toBlob((blob) => {
          if (blob && !entry.cancelled) entry.blob = blob;
          else cachedBlobs.delete(frameIndex);
          snap.width = 0;
          snap.height = 0;
          resolve();
        }, 'image/jpeg', 0.95);
      });
      pendingEncodes.push(p);
    };

    const cancelCachedBlob = (frameIndex) => {
      const e = cachedBlobs.get(frameIndex);
      if (e) { e.cancelled = true; e.blob = null; }
      cachedBlobs.delete(frameIndex);
    };

    const processStreamedFrame = (t, drawFn, hsObj = null) => {
      const hs = hsObj || probeHorizSharpness(drawFn);
      const hSharp = hs.global;
      drawFn(thumbCtx, tracker.TW, tracker.TH);
      const thumbData = thumbCtx.getImageData(0, 0, tracker.TW, tracker.TH);
      const tr = tracker.addFrame(t, thumbData, hSharp);

      if (hSharp > bestFrameForFallback.hSharp) {
        bestFrameForFallback = { index: tr.frameIndex, timeSec: t, hSharp };
        if (!doStitch) snapshotFrameBlob(tr.frameIndex, drawFn, hSharp);
      }

      if (tr.tracked) {
        if (doStitch) {
          const distFromStored = lastStoredPose
            ? Math.hypot((tr.pose.tx - lastStoredPose.tx) / (tracker.TW * lastStoredPose.s), (tr.pose.ty - lastStoredPose.ty) / (tracker.TH * lastStoredPose.s))
            : 1;
          const scaleFromStored = lastStoredPose ? Math.abs(Math.log(tr.pose.s / lastStoredPose.s)) : 0;
          if (tr.isNewRegion || distFromStored > 0.22 || scaleFromStored > 0.10) {
            livePreview.addTile(thumbCanvas, tr.pose);
            snapshotFrameBlob(tr.frameIndex, drawFn, hSharp);
            lastStoredPose = { ...tr.pose };
            lastStoredIdx = tr.frameIndex;
            lastStoredHSharp = hSharp;
          } else if (hSharp > lastStoredHSharp * 1.06) {
            // Lucky-frame upgrade: replace blurrier frame in this same spatial window!
            if (lastStoredIdx >= 0 && lastStoredHSharp < 110) cancelCachedBlob(lastStoredIdx);
            snapshotFrameBlob(tr.frameIndex, drawFn, hSharp);
            lastStoredIdx = tr.frameIndex;
            lastStoredHSharp = hSharp;
          }
          livePreview.renderTo(progressThumb, tr.pose);
        } else {
          const pctx = progressThumb.getContext('2d');
          pctx.fillStyle = '#0b0e14';
          pctx.fillRect(0, 0, progressThumb.width, progressThumb.height);
          const s = Math.min(progressThumb.width / origW, progressThumb.height / origH);
          pctx.save();
          pctx.translate((progressThumb.width - origW * s) * 0.5, (progressThumb.height - origH * s) * 0.5);
          drawFn(pctx, origW * s, origH * s);
          pctx.restore();
        }
      }
      return tr;
    };

    try {
      // Pass 1A: Zero-drop WebCodecs VideoDecoder (decodes 100% of frames at hardware speed!)
      let decodeBackend = '';
      let decodedFramesTotal = 0;
      if (window.SlabVideo && typeof window.SlabVideo.decodeVideoWithWebCodecs === 'function') {
        progressTitle.textContent = doStitch ? 'Decoding & tracking (WebCodecs)…' : 'Decoding video frames…';
        let wcLastT = -1;
        let wcTracked = 0;
        let wcMinStep = 0.14;
        const wcRes = await window.SlabVideo.decodeVideoWithWebCodecs(file, {
          onMeta: ({ width, height, durationSec }) => {
            initVideoPipeline(width, height, durationSec);
            wcMinStep = Math.max(0.11, Math.min(0.18, durationSec / 105));
          },
          onFrame: (tSec, drawFn, idx, totalSamples) => {
            decodedFramesTotal = idx + 1;
            const hs = probeHorizSharpness(drawFn);
            const isTimeTick = wcLastT < 0 || tSec - wcLastT >= wcMinStep || idx >= totalSamples - 2;
            const isLuckyPeak = tSec - wcLastT >= 0.03 && hs.global > Math.max(68, lastStoredHSharp * 1.12);
            if (isTimeTick || isLuckyPeak) {
              wcLastT = tSec;
              wcTracked++;
              processStreamedFrame(tSec, drawFn, hs);
              const pct = Math.round(5 + Math.min(1, (idx + 1) / Math.max(1, totalSamples)) * 45);
              progressBarFill.style.width = `${pct}%`;
              progressDetail.textContent = `WebCodecs frame ${idx + 1}/${totalSamples} (${wcTracked} tracked · ${tSec.toFixed(1)}s / ${dur.toFixed(1)}s)`;
              progressFound.textContent = `${cachedBlobs.size} lucky tiles captured`;
            }
          },
          isCancelled: () => cancelRequested,
        });
        if (wcRes && wcRes.ok) {
          decodeBackend = `WebCodecs · ${wcRes.decodedCount} frames`;
        } else {
          // Clean partial state before falling back to <video>
          if (livePreview) livePreview.clear();
          cachedBlobs.clear();
          pendingEncodes.length = 0;
          bestFrameForFallback = { index: 0, timeSec: 0.05, hSharp: -1 };
          lastStoredPose = null;
          lastStoredIdx = -1;
          lastStoredHSharp = -1;
          tracker = null;
        }
      }

      if (cancelRequested) {
        if (livePreview) livePreview.clear();
        cachedBlobs.clear();
        showView('capture');
        return;
      }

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
        progressTitle.textContent = doStitch ? 'Streaming & tracking video…' : 'Streaming video frames…';
        let usedSequential = false;
        const minStepSec = Math.max(0.11, Math.min(0.18, dur / 100));

        if (typeof video.requestVideoFrameCallback === 'function') {
          try {
            processStreamedFrame(0.05, drawVideo);
            try { video.playbackRate = 2.5; } catch { try { video.playbackRate = 2.0; } catch { /* default */ } }
            await video.play();

            const seqOk = await new Promise((resolve) => {
              let lastT = 0.05;
              let frameCounter = 1;
              let probedCounter = 1;
              let finished = false;
              const done = (ok) => {
                if (finished) return;
                finished = true;
                clearTimeout(stallTimer);
                clearTimeout(guardTimer);
                video.pause();
                resolve(ok);
              };
              video.addEventListener('ended', () => done(frameCounter >= 4), { once: true });
              let stallTimer = setTimeout(() => done(false), 1500);
              const guardTimer = setTimeout(() => done(frameCounter >= 4), Math.max(15000, dur * 1200));

              const onFrame = (_now, meta) => {
                if (finished || cancelRequested) { done(false); return; }
                clearTimeout(stallTimer);
                stallTimer = setTimeout(() => done(frameCounter >= 4), 2500);
                try {
                  const t = meta.mediaTime;
                  probedCounter++;
                  const hs = probeHorizSharpness(drawVideo);
                  const isTimeTick = lastT < 0 || t - lastT >= minStepSec || t >= dur - 0.12;
                  const isLuckyPeak = t - lastT >= 0.04 && hs.global > Math.max(70, lastStoredHSharp * 1.15);
                  if (isTimeTick || isLuckyPeak) {
                    lastT = t;
                    frameCounter++;
                    processStreamedFrame(t, drawVideo, hs);
                    const pct = Math.round(5 + Math.min(1, t / dur) * 45);
                    progressBarFill.style.width = `${pct}%`;
                    progressDetail.textContent = `Tracking frame ${frameCounter} (${probedCounter} scored · ${t.toFixed(1)}s / ${dur.toFixed(1)}s)`;
                    progressFound.textContent = `${cachedBlobs.size} lucky tiles captured`;
                  }
                  if (video.ended || t >= dur - 0.04) {
                    done(frameCounter >= 4);
                  } else {
                    video.requestVideoFrameCallback(onFrame);
                  }
                } catch (err) {
                  console.warn('[Slab Scanner] sequential frame error', err);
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
          const targetFrames = Math.max(12, Math.min(68, Math.round(dur * 3.2)));
          for (let i = 0; i < targetFrames; i++) {
            if (cancelRequested) { livePreview.clear(); showView('capture'); return; }
            const t = targetFrames === 1 ? 0.05 : 0.05 + ((dur - 0.1) * i) / (targetFrames - 1);
            await seekVideo(video, t);
            processStreamedFrame(t, drawVideo);
            const pct = Math.round(5 + ((i + 1) / targetFrames) * 45);
            progressBarFill.style.width = `${pct}%`;
            progressDetail.textContent = `Tracking frame ${i + 1}/${targetFrames} (${t.toFixed(1)}s / ${dur.toFixed(1)}s)`;
            progressFound.textContent = `${cachedBlobs.size} crisp tiles captured`;
            await sleep(0);
          }
          decodeBackend = 'Seek fallback';
        }
      }

      await Promise.all(pendingEncodes);
      if (livePreview) livePreview.clear();
      if (cancelRequested) { cachedBlobs.clear(); showView('capture'); return; }

      const rawObservations = [];
      const seenCerts = new Set();
      const scannedWorldCenters = [];
      const isRegionAlreadyScanned = (frameIdx) => (lbl) => {
        const wr = tracker.toWorldThumbRect(frameIdx, lbl);
        if (!wr) return false;
        const cx = wr.x + wr.w * 0.5;
        const cy = wr.y + wr.h * 0.5;
        return scannedWorldCenters.some((p) => Math.hypot(p.x - cx, p.y - cy) < p.r);
      };

      let projectedCards = [];
      let panoUnreadLabels = [];

      if (doStitch) {
        progressTitle.textContent = 'Solving panorama alignment…';
        progressDetail.textContent = 'Computing loop closures & global alignment…';
        progressBarFill.style.width = '54%';
        await sleep(0);

        const cachedSet = cachedBlobs.size >= 2 ? new Set(cachedBlobs.keys()) : null;
        const layout = tracker.solveLayout(cachedSet);
        const compositor = window.SlabStitcher.createCompositor(layout);
        const allProjectedLabels = [];
        const attemptedWorldLabels = [];

        progressTitle.textContent = `Scanning & blending ${layout.keyframes.length} keyframes…`;
        for (let k = 0; k < layout.keyframes.length; k++) {
          if (cancelRequested) { cachedBlobs.clear(); showView('capture'); return; }
          const kf = layout.keyframes[k];
          const entry = cachedBlobs.get(kf.frameIndex);
          const blob = entry && entry.blob;
          if (blob && typeof createImageBitmap === 'function') {
            const bmp = await createImageBitmap(blob);
            frameCtx.drawImage(bmp, 0, 0, origW, origH);
            bmp.close();
          } else if (blob) {
            const u = URL.createObjectURL(blob);
            await new Promise((res, rej) => {
              const im = new Image();
              im.onload = () => { frameCtx.drawImage(im, 0, 0, origW, origH); URL.revokeObjectURL(u); res(); };
              im.onerror = (err) => { URL.revokeObjectURL(u); rej(err); };
              im.src = u;
            });
          } else if (video) {
            await seekVideo(video, kf.timeSec);
            frameCtx.drawImage(video, 0, 0, origW, origH);
          } else {
            continue;
          }

          const kfSharp = kf.hSharp || kf.sharpness;
          const skipFn = (lbl) => {
            if (isRegionAlreadyScanned(kf.frameIndex)(lbl)) return true;
            const wr = tracker.toWorldThumbRect(kf.frameIndex, lbl);
            if (!wr) return false;
            const cx = wr.x + wr.w * 0.5;
            const cy = wr.y + wr.h * 0.5;
            const lSharp = Number.isFinite(lbl.localSharp) ? lbl.localSharp : kfSharp;
            // Skip if this physical slab was already attempted at equal or better local sharpness
            const prev = attemptedWorldLabels.find((p) => Math.hypot(p.x - cx, p.y - cy) < p.r);
            if (prev) {
              if (prev.sharp >= lSharp * 0.92) return true;
              prev.sharp = lSharp;
              return false;
            }
            attemptedWorldLabels.push({ x: cx, y: cy, r: Math.max(wr.w, wr.h) * 0.45, sharp: lSharp });
            return false;
          };

          const { detections, candidateLabels } = await window.SlabDecoder.scanMultiSlabCanvas(frameCanvas, {
            allowed: settings.graders,
            thorough: false,
            scanLabels: (kf.hSharp || 0) >= 35 || kf.sharpness >= 60,
            detectLabels: true,
            isRegionAlreadyScanned: skipFn,
            isCancelled: () => cancelRequested,
          });
          for (const det of detections) {
            const cx = (det.slabBox.x + det.slabBox.w * 0.5) / origW - 0.5;
            const cy = (det.slabBox.y + det.slabBox.h * 0.5) / origH - 0.5;
            rawObservations.push({ frameIndex: kf.frameIndex, sharpness: kfSharp, centerScore: 1 - Math.hypot(cx, cy), det });
            seenCerts.add(`${det.grader}:${det.cert}`);
            const lwr = tracker.toWorldThumbRect(kf.frameIndex, det.labelBox || det.slabBox);
            if (lwr) scannedWorldCenters.push({ x: lwr.x + lwr.w * 0.5, y: lwr.y + lwr.h * 0.5, r: Math.max(lwr.w, lwr.h) * 0.45 });
          }
          for (const lbl of candidateLabels) {
            const pl = layout.projectRect(kf.frameIndex, lbl);
            if (pl) {
              allProjectedLabels.push({
                ...pl,
                grader: lbl.grader,
                ocrCrop: extractCertOcrCrop(frameCanvas, lbl),
              });
            }
          }

          compositor.addKeyframe(kf, frameCanvas);
          cachedBlobs.delete(kf.frameIndex);

          const pct = Math.round(56 + ((k + 1) / layout.keyframes.length) * 36);
          progressBarFill.style.width = `${pct}%`;
          progressDetail.textContent = `Scanned & blended keyframe ${k + 1}/${layout.keyframes.length} (${layout.outW}×${layout.outH}px)`;
          progressFound.textContent = `${seenCerts.size} unique card${seenCerts.size === 1 ? '' : 's'} found`;
          await sleep(0);
        }

        // Scan top extra lucky-peak frames (sorted by highest native horizontal sharpness!) for unread slabs
        const kfIdxSet = new Set(layout.keyframes.map((kf) => kf.frameIndex));
        const extraLucky = [...cachedBlobs.entries()]
          .filter(([fi, entry]) => !kfIdxSet.has(fi) && entry && entry.blob && entry.hSharp >= 75)
          .sort((a, b) => b[1].hSharp - a[1].hSharp)
          .slice(0, 12);
        for (const [fi, entry] of extraLucky) {
          if (cancelRequested) break;
          if (typeof createImageBitmap === 'function') {
            const bmp = await createImageBitmap(entry.blob);
            frameCtx.drawImage(bmp, 0, 0, origW, origH);
            bmp.close();
            const skipExtra = (lbl) => {
              if (isRegionAlreadyScanned(fi)(lbl)) return true;
              const wr = tracker.toWorldThumbRect(fi, lbl);
              if (!wr) return false;
              const cx = wr.x + wr.w * 0.5;
              const cy = wr.y + wr.h * 0.5;
              const lSharp = Number.isFinite(lbl.localSharp) ? lbl.localSharp : entry.hSharp;
              const prev = attemptedWorldLabels.find((p) => Math.hypot(p.x - cx, p.y - cy) < p.r);
              if (prev) {
                if (prev.sharp >= lSharp * 0.92) return true;
                prev.sharp = lSharp;
                return false;
              }
              attemptedWorldLabels.push({ x: cx, y: cy, r: Math.max(wr.w, wr.h) * 0.45, sharp: lSharp });
              return false;
            };
            const { detections, candidateLabels: extraLabels } = await window.SlabDecoder.scanMultiSlabCanvas(frameCanvas, {
              allowed: settings.graders,
              thorough: false,
              scanLabels: true,
              detectLabels: true,
              isRegionAlreadyScanned: skipExtra,
              isCancelled: () => cancelRequested,
            });
            for (const det of detections) {
              const cx = (det.slabBox.x + det.slabBox.w * 0.5) / origW - 0.5;
              const cy = (det.slabBox.y + det.slabBox.h * 0.5) / origH - 0.5;
              rawObservations.push({ frameIndex: fi, sharpness: entry.hSharp, centerScore: 1 - Math.hypot(cx, cy), det });
              seenCerts.add(`${det.grader}:${det.cert}`);
              const lwr = tracker.toWorldThumbRect(fi, det.labelBox || det.slabBox);
              if (lwr) scannedWorldCenters.push({ x: lwr.x + lwr.w * 0.5, y: lwr.y + lwr.h * 0.5, r: Math.max(lwr.w, lwr.h) * 0.45 });
            }
            for (const lbl of extraLabels) {
              const pl = layout.projectRect(fi, lbl);
              if (pl) {
                allProjectedLabels.push({
                  ...pl,
                  grader: lbl.grader,
                  ocrCrop: extractCertOcrCrop(frameCanvas, lbl),
                });
              }
            }
          }
        }
        cachedBlobs.clear();
        sharpCanvas.width = 0;
        sharpCanvas.height = 0;

        progressTitle.textContent = 'Finalizing stitched image…';
        progressBarFill.style.width = '96%';
        await sleep(0);
        compositor.finish(resultCanvas);

        const byCert = new Map();
        for (const obs of rawObservations) {
          const pSlab = layout.projectRect(obs.frameIndex, obs.det.slabBox);
          const pBar = layout.projectRect(obs.frameIndex, obs.det.barcodeBox);
          const pLbl = obs.det.labelBox ? layout.projectRect(obs.frameIndex, obs.det.labelBox) : null;
          if (!pSlab || !pBar) continue;
          const key = `${obs.det.grader}:${obs.det.cert}`;
          const score = obs.sharpness * (0.6 + obs.centerScore) + (pLbl ? 50 : 0);
          const prev = byCert.get(key);
          if (!prev) {
            byCert.set(key, {
              ...obs.det,
              slabBox: clampRect(pSlab, resultCanvas.width, resultCanvas.height),
              barcodeBox: clampRect(pBar, resultCanvas.width, resultCanvas.height),
              labelBox: pLbl ? clampRect(pLbl, resultCanvas.width, resultCanvas.height) : null,
              score,
              framesCount: 1,
            });
          } else {
            prev.framesCount++;
            if (score > prev.score) {
              prev.slabBox = clampRect(pSlab, resultCanvas.width, resultCanvas.height);
              prev.barcodeBox = clampRect(pBar, resultCanvas.width, resultCanvas.height);
              prev.labelBox = pLbl ? clampRect(pLbl, resultCanvas.width, resultCanvas.height) : prev.labelBox;
              prev.score = score;
            }
          }
        }

        const panoRes = await window.SlabDecoder.scanMultiSlabCanvas(resultCanvas, {
          allowed: settings.graders,
          thorough: false,
          scanLabels: false,
          detectLabels: true,
        });
        for (const det of panoRes.detections) {
          const key = `${det.grader}:${det.cert}`;
          if (!byCert.has(key)) byCert.set(key, { ...det, framesCount: 1 });
        }

        projectedCards = [...byCert.values()].map((c, idx) => ({
          id: `card_${idx}_${c.grader}_${c.cert}`,
          ...c,
          thumbUrl: makeCardThumb(resultCanvas, c),
        }));

        const mergedLabels = dedupeLabels([...allProjectedLabels, ...panoRes.candidateLabels]);
        panoUnreadLabels = findUnreadLabels(mergedLabels, projectedCards);
        currentModeMeta = `Stitched ${layout.keyframes.length} keyframes (${layout.trackedCount}/${layout.totalFrames} tracked, ${layout.loopClosures} loop closures · ${decodeBackend}) · ${resultCanvas.width}×${resultCanvas.height}px`;
      } else {
        const bestEntry = cachedBlobs.get(bestFrameForFallback.index);
        const bestBlob = bestEntry && bestEntry.blob;
        if (bestBlob && typeof createImageBitmap === 'function') {
          const bmp = await createImageBitmap(bestBlob);
          resultCanvas.width = origW;
          resultCanvas.height = origH;
          resultCanvas.getContext('2d').drawImage(bmp, 0, 0, origW, origH);
          bmp.close();
        } else if (video) {
          await seekVideo(video, bestFrameForFallback.timeSec);
          resultCanvas.width = origW;
          resultCanvas.height = origH;
          resultCanvas.getContext('2d').drawImage(video, 0, 0, origW, origH);
        }
        const { detections, candidateLabels } = await window.SlabDecoder.scanMultiSlabCanvas(resultCanvas, {
          allowed: settings.graders,
          thorough: true,
        });
        cachedBlobs.clear();
        projectedCards = detections.map((c, idx) => ({
          id: `card_${idx}_${c.grader}_${c.cert}`,
          ...c,
          framesCount: 1,
          thumbUrl: makeCardThumb(resultCanvas, c),
        }));
        panoUnreadLabels = findUnreadLabels(candidateLabels, projectedCards);
        currentModeMeta = `Video scan (unstitched · ${decodeBackend}) · ${projectedCards.length} unique cards`;
      }

      if (frameCanvas) { frameCanvas.width = 0; frameCanvas.height = 0; }
      if (thumbCanvas) { thumbCanvas.width = 0; thumbCanvas.height = 0; }
      if (sharpCanvas) { sharpCanvas.width = 0; sharpCanvas.height = 0; }

      currentCards = projectedCards;
      unreadLabels = panoUnreadLabels;
      selectedId = null;

      progressBarFill.style.width = '100%';
      showView('result');
      fitViewport();
      renderResults();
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
  // Optional Lazy-Loaded Multi-Frame Consensus OCR Fallback (Tesseract.js)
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

  function voteOcrReads(reads) {
    if (!reads.length) return null;
    // 1. Exact agreement across >= 2 independent frames
    const counts = new Map();
    for (const r of reads) {
      const prev = counts.get(r.cert) || { n: 0, confSum: 0 };
      prev.n++;
      prev.confSum += r.conf;
      counts.set(r.cert, prev);
    }
    let bestExact = null;
    for (const [cert, info] of counts.entries()) {
      const avgConf = info.confSum / info.n;
      if (info.n >= 2 && avgConf >= 40) {
        if (!bestExact || info.n > bestExact.n || (info.n === bestExact.n && avgConf > bestExact.conf)) {
          bestExact = { cert, conf: avgConf, n: info.n, mode: `${info.n}/${reads.length} frames` };
        }
      }
    }
    if (bestExact) return bestExact;

    // 2. Per-digit majority vote across 3 same-length reads (every digit must have >=2 agreeing frames)
    if (reads.length >= 3) {
      const byLen = new Map();
      for (const r of reads) {
        const arr = byLen.get(r.cert.length) || [];
        arr.push(r);
        byLen.set(r.cert.length, arr);
      }
      for (const [len, arr] of byLen.entries()) {
        if (arr.length < 3) continue;
        let out = '';
        let ok = true;
        for (let p = 0; p < len; p++) {
          const dCnt = {};
          for (const r of arr) dCnt[r.cert[p]] = (dCnt[r.cert[p]] || 0) + 1;
          const top = Object.entries(dCnt).sort((a, b) => b[1] - a[1])[0];
          if (!top || top[1] < 2) { ok = false; break; }
          out += top[0];
        }
        const avgConf = arr.reduce((a, b) => a + b.conf, 0) / arr.length;
        if (ok && avgConf >= 46) return { cert: out, conf: avgConf, n: arr.length, mode: 'digit vote' };
      }
    }

    // 3. Single-crop / high-confidence fallback
    const topSingle = [...reads].sort((a, b) => b.conf - a.conf)[0];
    if (topSingle && topSingle.conf >= 78) {
      return { cert: topSingle.cert, conf: topSingle.conf, n: 1, mode: `${Math.round(topSingle.conf)}%` };
    }
    return null;
  }

  async function runOcrOnUnreadLabels() {
    if (!unreadLabels.length) return;
    btnRunOcr.disabled = true;
    const origText = btnRunOcr.textContent;
    btnRunOcr.textContent = 'Loading neural OCR…';
    try {
      // Prefer PP-OCRv4 neural scene-text ONNX (~10-20ms/crop, cached in IndexedDB), fallback to Tesseract.js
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

      const existingKeys = new Set(currentCards.map((c) => `${c.grader}:${c.cert}`));
      let added = 0;

      for (let i = 0; i < unreadLabels.length; i++) {
        const lbl = unreadLabels[i];
        if (!settings.graders[lbl.grader]) continue;
        btnRunOcr.textContent = `Reading ${i + 1}/${unreadLabels.length}…`;

        // Use native-resolution multi-frame crops when available (video mode), else crop stitched/single canvas
        const crops = (lbl.ocrCrops && lbl.ocrCrops.length)
          ? lbl.ocrCrops.slice(0, 3)
          : [extractCertOcrCrop(resultCanvas, lbl)];

        let voted = null;
        if (useNeural) {
          voted = await window.SlabOcr.recognizeSlabCrops(crops, lbl.grader);
        } else {
          const re = lbl.grader === 'CGC' ? /^\d{10,12}$/ : lbl.grader === 'ACE' ? /^\d{5,9}$/ : /^\d{8,9}$/;
          const reads = [];
          for (const crop of crops) {
            if (!crop || !crop.imgData) continue;
            const iso = window.SlabOcr ? window.SlabOcr.isolateCertLine(crop.imgData, lbl.grader).primary : crop.imgData;
            const up = window.SlabDecoder.lanczosGray(iso, iso.width * 3, iso.height * 3);
            const sharp = window.SlabDecoder.unsharp1D(up, 1.8, 1, 1);
            const prep = window.SlabDecoder.padWhite(window.SlabDecoder.gammaContrast(sharp, 0.80), 24, 16);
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
            if (certTok && conf >= 38) {
              reads.push({ cert: certTok, conf });
              if (reads.length >= 2 && reads.filter((r) => r.cert === certTok).length >= 2) break;
            }
          }
          voted = voteOcrReads(reads);
        }

        if (voted) {
          const parsed = window.SlabDecoder.parseBarcode(voted.cert, settings.graders);
          if (parsed) {
            const key = `${parsed.grader}:${parsed.cert}`;
            if (!existingKeys.has(key)) {
              existingKeys.add(key);
              const g = GRADER_MAP[parsed.grader];
              const slabBox = window.SlabDecoder.estimateSlabBox(parsed.grader, lbl, lbl, resultCanvas.width, resultCanvas.height);
              const card = {
                id: `ocr_${Date.now()}_${i}_${parsed.cert}`,
                grader: parsed.grader,
                cert: parsed.cert,
                certUrl: g ? g.certUrl(parsed.cert) : '#',
                format: `OCR · ${voted.mode}`,
                source: 'ocr',
                barcodeBox: lbl,
                slabBox,
                labelBox: lbl,
                framesCount: voted.n,
                thumbUrl: '',
              };
              card.thumbUrl = makeCardThumb(resultCanvas, card);
              currentCards.push(card);
              added++;
            }
          }
        }
        await sleep(0);
      }

      unreadLabels = findUnreadLabels(unreadLabels, currentCards);
      btnRunOcr.textContent = added ? `Added ${added} via OCR` : 'No new certs read';
      renderResults();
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

    const sorted = [...currentCards].sort((a, b) => {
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

    stitchMeta.textContent = currentModeMeta;

    if (unreadLabels.length > 0) {
      ocrBanner.hidden = false;
      ocrBannerText.textContent = currentCards.length === 0
        ? `Detected ${unreadLabels.length} slab label${unreadLabels.length === 1 ? '' : 's'}, but barcodes were too small to decode in this video.`
        : `${unreadLabels.length} additional slab label${unreadLabels.length === 1 ? '' : 's'} had unreadable barcodes.`;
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

    if (overlayMode !== 'none') {
      for (const { card, cls } of active) {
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
        : unreadLabels.length
          ? `No barcodes decoded yet (${unreadLabels.length} slab labels detected). Try "Read Printed Cert # (OCR)", hold the camera closer, or use Photo mode for dense 9-digit PSA slabs.`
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
      metaLine.textContent = `${statusLabel} · ${card.format}${card.framesCount > 1 ? ` · ${card.framesCount} frames` : ''}`;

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

  function selectCard(id, zoomToCard = false) {
    selectedId = selectedId === id && !zoomToCard ? null : id;
    renderResults();
    const row = resultsList.querySelector(`.card-row[data-id="${CSS.escape(id)}"]`);
    if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (zoomToCard && selectedId) {
      const card = currentCards.find((c) => c.id === selectedId);
      if (card) focusBoxInViewport(card.slabBox);
    }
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

    const endPtr = (e) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) { lastDist = 0; lastMid = null; }
      if (pointers.size === 1) {
        const [rem] = [...pointers.values()];
        dragLast = { x: rem.x, y: rem.y };
      } else {
        dragLast = null;
        viewport.classList.remove('is-dragging');
      }
    };
    viewport.addEventListener('pointerup', endPtr);
    viewport.addEventListener('pointercancel', endPtr);
    window.addEventListener('resize', () => { if (!viewResult.hidden) fitViewport(); });
  }

  // ---------------------------------------------------------------------------
  // Annotated Export
  // ---------------------------------------------------------------------------
  async function exportAnnotatedImage() {
    const W = resultCanvas.width;
    const H = resultCanvas.height;
    if (!W || !H) return;
    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const ctx = out.getContext('2d');
    ctx.drawImage(resultCanvas, 0, 0);

    const borderPx = Math.max(1, Number(settings.borderPx) || 4);
    const badgeScale = Math.min(2.2, Math.max(0.75, Number(settings.badgeScale) || 1.25));
    const strokeW = Math.max(3, Math.round((borderPx / 4) * (Math.max(W, H) / 360)));
    const cornerR = Math.round(Math.max(W, H) / 140);
    const fontSize = Math.max(14, Math.round((Math.max(W, H) / 90) * (badgeScale / 1.3)));

    if (overlayMode !== 'none') {
      for (const card of currentCards) {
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
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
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
  // Real-Time Live Camera Stitch & Scan Mode (getUserMedia)
  // ---------------------------------------------------------------------------
  let liveStream = null;
  let liveLoopActive = false;
  let liveStitchSession = null;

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

      // Enable continuous autofocus where the camera supports it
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
      livePanoPip.hidden = true;
      const vw = liveVideo.videoWidth;
      const vh = liveVideo.videoHeight;
      const resTag = Math.max(vw, vh) >= 3000 ? '4K' : `${vw}×${vh}`;
      liveHud.textContent = `Rear camera (${resTag}) · tap Live Stitch & Scan or Snap Photo`;
      liveLoopActive = true;
      runLiveCameraLoop();
    } catch (e) {
      alert(`Could not open live camera: ${e.message}. Try "Take Photo" or "Record Video".`);
    }
  }

  function releaseLiveSession(sess) {
    if (!sess) return;
    if (sess.preview) sess.preview.clear();
    if (sess.capturedFrames) {
      for (const c of sess.capturedFrames.values()) {
        if (c instanceof HTMLCanvasElement) { c.width = 0; c.height = 0; }
      }
      sess.capturedFrames.clear();
    }
  }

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

  function worldToFrameRect(pose, tracker, origW, origH, wr) {
    if (!pose || !wr) return null;
    const sx = origW / tracker.TW;
    const sy = origH / tracker.TH;
    return {
      x: ((wr.x - pose.tx) / pose.s) * sx,
      y: ((wr.y - pose.ty) / pose.s) * sy,
      w: (wr.w / pose.s) * sx,
      h: (wr.h / pose.s) * sy,
    };
  }

  function renderLiveOverlay(vw, vh, freshDetections, unreadLabelsInFrame, projectedKnownCards = []) {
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

    // 1. Amber dashed outlines for detected-but-still-unread labels (guides user to steady / dodge glare)
    for (const lbl of unreadLabelsInFrame) {
      liveOverlay.append(svgEl('rect', {
        x: lbl.x, y: lbl.y, width: lbl.w, height: lbl.h,
        rx: 10, 'stroke-width': Math.max(3, strokeW - 1),
        class: 'live-unread-box',
      }));
      drawPill(lbl.x, lbl.y, `${lbl.grader} · Hold steady`, 'rgba(180, 83, 9, 0.92)');
    }

    // 2. Previously scanned cards still in frame (projected from world coords -> stay green/blue!)
    const freshKeys = new Set(freshDetections.map((d) => `${d.grader}:${d.cert}`));
    for (const known of projectedKnownCards) {
      if (freshKeys.has(known.key)) continue;
      const b = known.rect;
      if (b.x + b.w < 0 || b.y + b.h < 0 || b.x > vw || b.y > vh) continue;
      liveOverlay.append(svgEl('rect', {
        x: b.x, y: b.y, width: b.w, height: b.h,
        rx: 12, stroke: known.col, 'stroke-width': strokeW,
        class: 'live-scanned-box',
      }));
      drawPill(b.x, b.y, `${known.label} ✓`, known.pillFill);
    }

    // 3. Freshly decoded cards on this frame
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

  function closeLiveCamera() {
    liveLoopActive = false;
    terminateLiveWorker();
    if (liveStitchSession && liveStitchSession.recorder && liveStitchSession.recorder.state !== 'inactive') {
      try { liveStitchSession.recorder.stop(); } catch { /* ignore */ }
      liveStitchSession.recorder = null;
    }
    releaseLiveSession(liveStitchSession);
    liveStitchSession = null;
    if (liveStream) {
      liveStream.getTracks().forEach((t) => t.stop());
      liveStream = null;
    }
    liveVideo.srcObject = null;
    liveOverlay.replaceChildren();
    livePanoPip.hidden = true;
    setLiveHud('Rear camera active');
    btnLiveRec.classList.remove('btn-danger');
    btnLiveRec.classList.add('btn-primary');
    liveRecLabel.textContent = 'Live Stitch & Scan';
  }

  function startLiveStitchSession() {
    const vw = liveVideo.videoWidth;
    const vh = liveVideo.videoHeight;
    if (!vw || !vh) return;
    const tracker = window.SlabStitcher.createTracker({
      origW: vw,
      origH: vh,
      maxOutDim: MOBILE ? 2200 : 2800,
    });
    const preview = window.SlabStitcher.createLivePreview(tracker.TW, tracker.TH);
    setRecordedVideo(null);

    // Record a copy of the live camera stream via MediaRecorder so users can keep/share debug videos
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

    liveStitchSession = {
      origW: vw,
      origH: vh,
      startMs: Date.now(),
      tracker,
      preview,
      recorder,
      recordedMime,
      recordedChunks,
      capturedFrames: new Map(),
      rawObservations: [],
      seenCerts: new Set(),
      scannedWorldCards: new Map(), // key -> { worldRect, label, col, pillFill }
      lastStoredPose: null,
      lastStoredIdx: -1,
      lastStoredHSharp: -1,
      lastScanMs: 0,
      lastHudChangeMs: 0,
    };
    livePanoPip.hidden = false;
    livePanoCount.textContent = '0 cards';
    btnLiveRec.classList.remove('btn-primary');
    btnLiveRec.classList.add('btn-danger');
    liveRecLabel.textContent = 'Finish & Polish';
    setLiveHud('Stitching live… pan slowly across the slabs');
  }

  async function finishLiveStitchSession() {
    const sess = liveStitchSession;
    liveStitchSession = null;
    liveLoopActive = false;
    terminateLiveWorker();

    // Finalize MediaRecorder BEFORE stopping MediaStream tracks so the container tail isn't truncated!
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

    if (!sess || sess.capturedFrames.size === 0) {
      closeLiveCamera();
      showView('capture');
      return;
    }

    showView('progress');
    progressTitle.textContent = 'Polishing live stitch…';
    progressDetail.textContent = 'Solving loop closures & blending crisp keyframes…';
    progressBarFill.style.width = '40%';
    progressFound.textContent = `${sess.seenCerts.size} card${sess.seenCerts.size === 1 ? '' : 's'} scanned live`;
    await sleep(16);

    try {
      const layout = sess.tracker.solveLayout(new Set(sess.capturedFrames.keys()));
      const compositor = window.SlabStitcher.createCompositor(layout);
      const allProjectedLabels = [];
      const scannedWorldCenters = [];
      const attemptedWorldLabels = [];

      // Seed already-decoded live slabs so polish pass focuses on unread slabs
      for (const info of sess.scannedWorldCards.values()) {
        const wr = info.worldRect;
        scannedWorldCenters.push({ x: wr.x + wr.w * 0.5, y: wr.y + wr.h * 0.5, r: Math.max(wr.w, wr.h) * 0.45 });
      }

      for (let k = 0; k < layout.keyframes.length; k++) {
        const kf = layout.keyframes[k];
        const src = sess.capturedFrames.get(kf.frameIndex);
        if (src) {
          compositor.addKeyframe(kf, src);
          const kfSharp = kf.hSharp || kf.sharpness;
          const skipFn = (lbl) => {
            const wr = sess.tracker.toWorldThumbRect(kf.frameIndex, lbl);
            if (!wr) return false;
            const cx = wr.x + wr.w * 0.5;
            const cy = wr.y + wr.h * 0.5;
            if (scannedWorldCenters.some((p) => Math.hypot(p.x - cx, p.y - cy) < p.r)) return true;
            const lSharp = Number.isFinite(lbl.localSharp) ? lbl.localSharp : kfSharp;
            const prev = attemptedWorldLabels.find((p) => Math.hypot(p.x - cx, p.y - cy) < p.r);
            if (prev) {
              if (prev.sharp >= lSharp * 0.92) return true;
              prev.sharp = lSharp;
              return false;
            }
            attemptedWorldLabels.push({ x: cx, y: cy, r: Math.max(wr.w, wr.h) * 0.45, sharp: lSharp });
            return false;
          };

          const { detections, candidateLabels } = await window.SlabDecoder.scanMultiSlabCanvas(src, {
            allowed: settings.graders,
            thorough: false,
            scanLabels: true,
            detectLabels: true,
            isRegionAlreadyScanned: skipFn,
          });
          for (const det of detections) {
            sess.rawObservations.push({ frameIndex: kf.frameIndex, sharpness: kfSharp, centerScore: 0.7, det });
            sess.seenCerts.add(`${det.grader}:${det.cert}`);
            const lwr = sess.tracker.toWorldThumbRect(kf.frameIndex, det.labelBox || det.slabBox);
            if (lwr) scannedWorldCenters.push({ x: lwr.x + lwr.w * 0.5, y: lwr.y + lwr.h * 0.5, r: Math.max(lwr.w, lwr.h) * 0.45 });
          }
          for (const lbl of candidateLabels) {
            const pl = layout.projectRect(kf.frameIndex, lbl);
            if (pl) {
              allProjectedLabels.push({
                ...pl,
                grader: lbl.grader,
                ocrCrop: extractCertOcrCrop(src, lbl),
              });
            }
          }
        }
        progressBarFill.style.width = `${Math.round(45 + ((k + 1) / layout.keyframes.length) * 45)}%`;
        progressFound.textContent = `${sess.seenCerts.size} unique card${sess.seenCerts.size === 1 ? '' : 's'} found`;
        await sleep(0);
      }

      compositor.finish(resultCanvas);

      const byCert = new Map();
      for (const obs of sess.rawObservations) {
        const pSlab = layout.projectRect(obs.frameIndex, obs.det.slabBox);
        const pBar = layout.projectRect(obs.frameIndex, obs.det.barcodeBox);
        const pLbl = obs.det.labelBox ? layout.projectRect(obs.frameIndex, obs.det.labelBox) : null;
        if (!pSlab || !pBar) continue;
        const key = `${obs.det.grader}:${obs.det.cert}`;
        const score = obs.sharpness * (0.6 + obs.centerScore) + (pLbl ? 50 : 0);
        const prev = byCert.get(key);
        if (!prev) {
          byCert.set(key, {
            ...obs.det,
            slabBox: clampRect(pSlab, resultCanvas.width, resultCanvas.height),
            barcodeBox: clampRect(pBar, resultCanvas.width, resultCanvas.height),
            labelBox: pLbl ? clampRect(pLbl, resultCanvas.width, resultCanvas.height) : null,
            score,
            framesCount: 1,
          });
        } else {
          prev.framesCount++;
          if (score > prev.score) {
            prev.slabBox = clampRect(pSlab, resultCanvas.width, resultCanvas.height);
            prev.barcodeBox = clampRect(pBar, resultCanvas.width, resultCanvas.height);
            prev.labelBox = pLbl ? clampRect(pLbl, resultCanvas.width, resultCanvas.height) : prev.labelBox;
            prev.score = score;
          }
        }
      }

      const panoRes = await window.SlabDecoder.scanMultiSlabCanvas(resultCanvas, {
        allowed: settings.graders,
        thorough: false,
        scanLabels: false,
        detectLabels: true,
      });
      for (const det of panoRes.detections) {
        const key = `${det.grader}:${det.cert}`;
        if (!byCert.has(key)) byCert.set(key, { ...det, framesCount: 1 });
      }

      currentCards = [...byCert.values()].map((c, idx) => ({
        id: `live_${idx}_${c.grader}_${c.cert}`,
        ...c,
        thumbUrl: makeCardThumb(resultCanvas, c),
      }));
      unreadLabels = findUnreadLabels(dedupeLabels([...allProjectedLabels, ...panoRes.candidateLabels]), currentCards);
      currentModeMeta = `Live stitched ${layout.keyframes.length} keyframes (${layout.trackedCount} frames tracked, ${layout.loopClosures} loop closures) · ${resultCanvas.width}×${resultCanvas.height}px`;
      selectedId = null;

      progressBarFill.style.width = '100%';
      showView('result');
      fitViewport();
      renderResults();
    } finally {
      releaseLiveSession(sess);
      btnLiveRec.classList.remove('btn-danger');
      btnLiveRec.classList.add('btn-primary');
      liveRecLabel.textContent = 'Live Stitch & Scan';
    }
  }

  async function runLiveCameraLoop() {
    const frameC = document.createElement('canvas');
    const frameCtx = frameC.getContext('2d', { willReadFrequently: true });
    const thumbC = document.createElement('canvas');
    const thumbCtx = thumbC.getContext('2d', { willReadFrequently: true });
    const sharpC = document.createElement('canvas');
    const sharpCtx = sharpC.getContext('2d', { willReadFrequently: true });

    // Pre-warm off-thread live scan worker
    getLiveScanWorker();

    let scanInFlight = false;
    let lastPreviewScanMs = 0;
    let latestDetections = [];
    let latestUnreadLabels = [];
    let latestScanTimeMs = 0;

    const captureLiveTile = (sess, frameIdx, vw, vh, hSharp) => {
      const kfCanvas = document.createElement('canvas');
      const capScale = Math.min(1, (MOBILE ? 2400 : 3200) / Math.max(vw, vh));
      kfCanvas.width = Math.round(vw * capScale);
      kfCanvas.height = Math.round(vh * capScale);
      kfCanvas.getContext('2d').drawImage(frameC, 0, 0, kfCanvas.width, kfCanvas.height);
      sess.capturedFrames.set(frameIdx, kfCanvas);
      sess.lastStoredIdx = frameIdx;
      sess.lastStoredHSharp = hSharp;
    };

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

        // Anisotropic half-res horizontal sharpness probe (~0.8ms)
        const sW = Math.max(240, Math.round(vw * 0.5));
        const sH = Math.min(240, vh);
        if (sharpC.width !== sW || sharpC.height !== sH) {
          sharpC.width = sW;
          sharpC.height = sH;
        }
        sharpCtx.drawImage(frameC, 0, 0, sW, sH);
        const hSharp = window.SlabDecoder.measureHorizSharpness(sharpCtx.getImageData(0, 0, sW, sH)).global;

        const now = Date.now();
        const sess = liveStitchSession;

        if (sess) {
          if (thumbC.width !== sess.tracker.TW || thumbC.height !== sess.tracker.TH) {
            thumbC.width = sess.tracker.TW;
            thumbC.height = sess.tracker.TH;
          }
          thumbCtx.drawImage(frameC, 0, 0, thumbC.width, thumbC.height);
          const thumbData = thumbCtx.getImageData(0, 0, thumbC.width, thumbC.height);
          const tr = sess.tracker.addFrame((now - sess.startMs) / 1000, thumbData, hSharp);

          // Project previously scanned cards into the current frame so confirmed slabs stay green
          const projectedKnown = [];
          if (tr.tracked && tr.pose) {
            for (const [key, info] of sess.scannedWorldCards.entries()) {
              const rect = worldToFrameRect(tr.pose, sess.tracker, vw, vh, info.worldRect);
              if (rect) projectedKnown.push({ key, rect, label: info.label, col: info.col, pillFill: info.pillFill });
            }

            // Lucky-frame capture & upgrade for the current spatial region
            const distFromStored = sess.lastStoredPose
              ? Math.hypot((tr.pose.tx - sess.lastStoredPose.tx) / (sess.tracker.TW * sess.lastStoredPose.s), (tr.pose.ty - sess.lastStoredPose.ty) / (sess.tracker.TH * sess.lastStoredPose.s))
              : 1;
            const scaleFromStored = sess.lastStoredPose ? Math.abs(Math.log(tr.pose.s / sess.lastStoredPose.s)) : 0;

            if (tr.isNewRegion || distFromStored > 0.22 || scaleFromStored > 0.10) {
              sess.preview.addTile(thumbC, tr.pose);
              if (sess.capturedFrames.size < 40) {
                captureLiveTile(sess, tr.frameIndex, vw, vh, hSharp);
                sess.lastStoredPose = { ...tr.pose };
              }
            } else if (hSharp > sess.lastStoredHSharp * 1.08) {
              // Swap in a crisper paused frame for this same spatial window!
              if (sess.lastStoredIdx >= 0 && sess.lastStoredHSharp < 120) {
                const oldC = sess.capturedFrames.get(sess.lastStoredIdx);
                if (oldC) { oldC.width = 0; oldC.height = 0; sess.capturedFrames.delete(sess.lastStoredIdx); }
              }
              if (sess.capturedFrames.size < 40) {
                captureLiveTile(sess, tr.frameIndex, vw, vh, hSharp);
              }
            }
            sess.preview.renderTo(livePanoCanvas, tr.pose);

            // Non-blocking off-thread barcode + unread-label scan dispatch (1 job in flight max)
            const isSteady = tr.motion <= 0.14 && hSharp >= 45;
            if (!scanInFlight && now - sess.lastScanMs >= (isSteady ? 140 : 220)) {
              scanInFlight = true;
              sess.lastScanMs = now;
              const jobFrameIdx = tr.frameIndex;
              const jobPose = { ...tr.pose };
              const jobHSharp = hSharp;
              const jobSess = sess;
              const jobAllowed = { ...settings.graders };

              scanLiveFrameOffThread(frameC, {
                allowed: jobAllowed,
                thorough: false,
                scanLabels: isSteady,
                detectLabels: true,
              }).then(({ detections, candidateLabels }) => {
                if (!liveLoopActive || liveStitchSession !== jobSess) return;
                for (const d of detections) {
                  const cls = classifyCard(d);
                  const col = cls === 'match' ? '#2ea043' : cls === 'norange' ? '#388bfd' : '#8b949e';
                  const pillFill = cls === 'match' ? '#1a7f37' : cls === 'norange' ? '#0969da' : 'rgba(72, 79, 88, 0.92)';
                  const key = `${d.grader}:${d.cert}`;
                  jobSess.seenCerts.add(key);
                  const cx = (d.slabBox.x + d.slabBox.w * 0.5) / vw - 0.5;
                  const cy = (d.slabBox.y + d.slabBox.h * 0.5) / vh - 0.5;
                  jobSess.rawObservations.push({ frameIndex: jobFrameIdx, sharpness: jobHSharp, centerScore: 1 - Math.hypot(cx, cy), det: d });
                  const wr = jobSess.tracker.toWorldThumbRect(jobFrameIdx, d.slabBox);
                  if (wr) {
                    jobSess.preview.addHighlight(wr, col, key);
                    jobSess.scannedWorldCards.set(key, { worldRect: wr, label: `${d.grader} ${d.cert}`, col, pillFill });
                  }
                }
                // Filter out candidate labels that overlap freshly decoded OR previously scanned world cards
                const knownRects = [];
                for (const info of jobSess.scannedWorldCards.values()) {
                  const r = worldToFrameRect(jobPose, jobSess.tracker, vw, vh, info.worldRect);
                  if (r) knownRects.push(r);
                }
                const unread = (candidateLabels || []).filter((lbl) => {
                  const lcx = lbl.x + lbl.w * 0.5;
                  const lcy = lbl.y + lbl.h * 0.5;
                  if (detections.some((d) => {
                    const b = d.labelBox || d.slabBox;
                    return lcx >= b.x - 16 && lcx <= b.x + b.w + 16 && lcy >= b.y - 16 && lcy <= b.y + b.h + 16;
                  })) return false;
                  return !knownRects.some((b) => lcx >= b.x - 16 && lcx <= b.x + b.w + 16 && lcy >= b.y - 16 && lcy <= b.y + b.h + 16);
                });
                latestDetections = detections;
                latestUnreadLabels = unread;
                latestScanTimeMs = Date.now();
                livePanoCount.textContent = `${jobSess.seenCerts.size} card${jobSess.seenCerts.size === 1 ? '' : 's'}`;
                jobSess.preview.renderTo(livePanoCanvas, jobPose);
              }).catch(() => { /* ignore */ }).finally(() => {
                scanInFlight = false;
              });
            }
          }

          // Render live overlay cleanly on every frame (clear stale fresh boxes after 600ms)
          const fresh = now - latestScanTimeMs < 600 ? latestDetections : [];
          const unreadVis = now - latestScanTimeMs < 600 ? latestUnreadLabels : [];
          renderLiveOverlay(vw, vh, fresh, unreadVis, projectedKnown);

          // Real-time pan-speed, focus & unread coaching HUD (with 350ms hysteresis)
          if (now - sess.lastHudChangeMs >= 350) {
            const seen = sess.seenCerts.size;
            const tiles = sess.capturedFrames.size;
            if (!tr.tracked || tr.motion > 0.14) {
              setLiveHud(`Move slower — panning too fast · ${seen} scanned`, 'warn');
            } else if (hSharp < 45) {
              setLiveHud(`Hold steady to focus… · ${seen} scanned`, 'warn');
            } else if (unreadVis.length > 0) {
              setLiveHud(`Hold steady on ${unreadVis.length} amber slab${unreadVis.length === 1 ? '' : 's'} · ${seen} scanned`, 'steady');
            } else if (seen > 0) {
              setLiveHud(`All visible slabs scanned (${seen} total) — pan to next`, 'good');
            } else {
              setLiveHud(`Live stitching · ${tiles} tile${tiles === 1 ? '' : 's'} · aim closer at labels`);
            }
            sess.lastHudChangeMs = now;
          }
        } else if (!scanInFlight && now - lastPreviewScanMs >= 220) {
          // Live preview mode (before tapping Live Stitch & Scan): show amber unread + green/blue decoded boxes!
          scanInFlight = true;
          lastPreviewScanMs = now;
          const isSteady = hSharp >= 45;
          scanLiveFrameOffThread(frameC, {
            allowed: { ...settings.graders },
            thorough: false,
            scanLabels: isSteady,
            detectLabels: true,
          }).then(({ detections, candidateLabels }) => {
            if (!liveLoopActive || liveStitchSession) return;
            const unread = findUnreadLabels(candidateLabels || [], detections);
            renderLiveOverlay(vw, vh, detections, unread, []);
            if (detections.length && !unread.length) {
              setLiveHud(`Scanned: ${detections.map((d) => `${d.grader} ${d.cert}`).join(' · ')}`, 'good');
            } else if (unread.length) {
              setLiveHud(`${detections.length} scanned · hold steady on ${unread.length} amber label${unread.length === 1 ? '' : 's'}`, 'steady');
            } else if (hSharp < 40) {
              setLiveHud('Hold steady to focus · tap Live Stitch & Scan', 'warn');
            }
          }).catch(() => { /* ignore */ }).finally(() => {
            scanInFlight = false;
          });
        }
      }
      const elapsed = performance.now() - t0;
      const targetWait = liveStitchSession ? Math.max(16, 40 - elapsed) : Math.max(40, 120 - elapsed);
      await sleep(targetWait);
    }
    frameC.width = 0;
    frameC.height = 0;
    thumbC.width = 0;
    thumbC.height = 0;
    sharpC.width = 0;
    sharpC.height = 0;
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
    if (liveStitchSession) finishLiveStitchSession();
    else startLiveStitchSession();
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
      unreadLabels,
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
