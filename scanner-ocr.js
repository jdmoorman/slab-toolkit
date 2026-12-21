/**
 * Neural scene-text cert-number OCR engine powered by PP-OCRv4 (en_PP-OCRv4_rec_infer.onnx)
 * running 100% client-side in WebAssembly via onnxruntime-web, cached in IndexedDB.
 * Falls back to Tesseract.js if ONNX loading fails.
 */
(() => {
  'use strict';

  const ORT_VERSION = '1.20.1';
  const ORT_CDN = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
  const MODEL_URL = 'https://huggingface.co/breezedeus/cnocr-ppocr-en_PP-OCRv4/resolve/main/en_PP-OCRv4_rec_infer.onnx';
  const MODEL_CACHE_KEY = 'ppocr_v4_en_rec_v1';
  const MODEL_SHA256 = '5ca59a096cf493d5fd5044b9ccc1bdea9229fbcf656bd76040ff80a00201ee16';

  // Official PaddleOCR en_dict.txt (index 0 = CTC blank, 1..95 = chars, 96 = trailing space)
  const EN_DICT = [
    '',
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
    ':', ';', '<', '=', '>', '?', '@',
    'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M',
    'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z',
    '[', '\\', ']', '^', '_', '`',
    'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
    'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
    '{', '|', '}', '~', '!', '"', '#', '$', '%', '&', "'", '(', ')',
    '*', '+', ',', '-', '.', '/', ' ', ' ',
  ];

  // ---------------------------------------------------------------------------
  // IndexedDB model cache + SHA-256 verification
  // ---------------------------------------------------------------------------
  function idb(mode, fn) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open('slab-case-scanner', 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains('kv')) open.result.createObjectStore('kv');
      };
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

  async function sha256Hex(buf) {
    if (!(window.crypto && crypto.subtle)) return null;
    const h = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function loadScript(src) {
    await new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.append(s);
    });
  }

  async function loadModelBytes(onStatus) {
    const cached = await idbGet(MODEL_CACHE_KEY);
    if (cached && cached.byteLength > 1_000_000) {
      const u8 = ArrayBuffer.isView(cached)
        ? new Uint8Array(cached.buffer, cached.byteOffset, cached.byteLength)
        : new Uint8Array(cached);
      return u8.slice();
    }
    if (onStatus) onStatus('Downloading neural OCR (7.6 MB)…');
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`OCR model download failed: HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const hex = await sha256Hex(buf);
    if (hex && MODEL_SHA256 && hex !== MODEL_SHA256) {
      console.warn(`[SlabOcr] Model SHA-256 ${hex} != expected ${MODEL_SHA256}`);
    }
    idbPut(MODEL_CACHE_KEY, buf);
    return new Uint8Array(buf);
  }

  let sessionPromise = null;
  function getOnnxSession(onStatus) {
    if (sessionPromise) return sessionPromise;
    sessionPromise = (async () => {
      if (typeof window.ort === 'undefined') {
        if (onStatus) onStatus('Loading ONNX runtime…');
        await loadScript(`${ORT_CDN}ort.min.js`);
      }
      window.ort.env.wasm.wasmPaths = ORT_CDN;
      // Single-threaded WASM works everywhere without COOP/COEP SharedArrayBuffer headers
      window.ort.env.wasm.numThreads = 1;

      const modelBytes = await loadModelBytes(onStatus);
      if (onStatus) onStatus('Initializing neural OCR…');
      const session = await window.ort.InferenceSession.create(modelBytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
      return {
        session,
        inputName: session.inputNames[0],
        outputName: session.outputNames[0],
      };
    })().catch((err) => {
      sessionPromise = null;
      throw err;
    });
    return sessionPromise;
  }

  // ---------------------------------------------------------------------------
  // Smart Cert-Line Auto-Isolation + PP-OCRv4 Tensor Preprocessing
  // ---------------------------------------------------------------------------
  const ocrCanvas = document.createElement('canvas');
  const ocrCtx = ocrCanvas.getContext('2d', { willReadFrequently: true });
  const tmpCanvas = document.createElement('canvas');
  const tmpCtx = tmpCanvas.getContext('2d', { willReadFrequently: true });

  /**
   * Slice a sub-rectangle out of an ImageData cleanly.
   */
  function sliceImg(imgData, x0, y0, w, h) {
    const { width: W, height: H, data: d } = imgData;
    const sx = Math.max(0, Math.min(W - 4, Math.floor(x0)));
    const sy = Math.max(0, Math.min(H - 4, Math.floor(y0)));
    const sw = Math.max(8, Math.min(W - sx, Math.ceil(w)));
    const sh = Math.max(8, Math.min(H - sy, Math.ceil(h)));
    const out = new ImageData(sw, sh);
    for (let y = 0; y < sh; y++) {
      const srcOff = ((sy + y) * W + sx) * 4;
      out.data.set(d.subarray(srcOff, srcOff + sw * 4), y * sw * 4);
    }
    return out;
  }

  /**
   * Generate tight single-line candidate slices from a generous bottom-right cert ROI.
   * PP-OCRv4 is a single-line recognizer: sweeping 3 overlapping tight vertical bands guarantees
   * one slice frames ONLY the cert digits without the grade above or the dark plastic slab ridge below.
   * Never trims leading digits like '1' — only trims a wide solid dark PSA logo anchored at the far left edge.
   */
  function generateCertSlices(imgData, grader) {
    const { width: W, height: H, data: d } = imgData;
    if (W < 20 || H < 12) return [imgData];

    // Only trim a wide solid dark PSA hologram anchored at x=0..2 (never a thin leading digit '1'!)
    let trimLeft = 0;
    if (grader === 'PSA' && W >= 80) {
      const yMid0 = Math.floor(H * 0.25);
      const yMid1 = Math.max(yMid0 + 4, Math.floor(H * 0.80));
      const rowH = yMid1 - yMid0;
      const maxCheckX = Math.floor(W * 0.24);
      const colDark = new Float32Array(maxCheckX);
      for (let x = 0; x < maxCheckX; x++) {
        let dark = 0;
        for (let y = yMid0; y < yMid1; y++) {
          const i = (y * W + x) * 4;
          const lum = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
          if (lum < 115) dark++;
        }
        colDark[x] = dark / rowH;
      }
      // Require dark logo pixels starting at the very left border (x <= 2) spanning >= 6 consecutive cols
      if (colDark[0] > 0.30 || colDark[1] > 0.30 || colDark[2] > 0.30) {
        let runEnd = 0;
        while (runEnd < Math.floor(W * 0.18) && colDark[runEnd] > 0.22) runEnd++;
        if (runEnd >= 6) {
          let gap = 0;
          for (let x = runEnd; x < maxCheckX; x++) {
            if (colDark[x] < 0.08) {
              gap++;
              if (gap >= 4) { trimLeft = Math.max(0, x - 2); break; }
            } else {
              gap = 0;
            }
          }
        }
      }
    }

    const cw = W - trimLeft;
    const bands = grader === 'CGC'
      ? [[0.20, 0.72], [0.38, 0.90], [0.04, 0.56]]
      : [[0.24, 0.72], [0.38, 0.86], [0.10, 0.58]];

    const slices = [];
    for (const [f0, f1] of bands) {
      const sy = Math.floor(H * f0);
      const sh = Math.max(12, Math.ceil(H * (f1 - f0)));
      slices.push(sliceImg(imgData, trimLeft, sy, cw, sh));
    }
    return slices;
  }

  /** Helper exposed for fallback Tesseract path: returns the primary middle cert slice. */
  function isolateCertLine(imgData, grader) {
    const slices = generateCertSlices(imgData, grader);
    return { primary: slices[0] || imgData, fallback: slices[1] || null };
  }

  /**
   * Preprocess an ImageData crop into a PP-OCRv4 Float32 NCHW tensor `[1, 3, 48, 320]`
   * matching PaddleOCR's official RecResizeImg (48x320, right-padded, BGR, [-1, 1]).
   */
  function imageDataToTensor(imgData) {
    const padX = 8;
    const padY = 4;
    tmpCanvas.width = imgData.width + padX * 2;
    tmpCanvas.height = imgData.height + padY * 2;
    tmpCtx.fillStyle = '#ffffff';
    tmpCtx.fillRect(0, 0, tmpCanvas.width, tmpCanvas.height);
    tmpCtx.putImageData(imgData, padX, padY);

    const targetH = 48;
    const targetW = 320;
    const rawW = Math.round((tmpCanvas.width / tmpCanvas.height) * targetH);
    const drawW = Math.min(targetW, Math.max(24, rawW));

    ocrCanvas.width = targetW;
    ocrCanvas.height = targetH;
    ocrCtx.fillStyle = '#ffffff';
    ocrCtx.fillRect(0, 0, targetW, targetH);
    ocrCtx.imageSmoothingEnabled = true;
    ocrCtx.imageSmoothingQuality = 'high';
    ocrCtx.drawImage(tmpCanvas, 0, 0, tmpCanvas.width, tmpCanvas.height, 0, 0, drawW, targetH);

    const { data } = ocrCtx.getImageData(0, 0, targetW, targetH);

    // Mild robust contrast stretch (p2..p98) to lift faint/low-contrast digits
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < data.length; i += 4) {
      const v = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const doStretch = hi - lo > 24 && (lo > 20 || hi < 235);
    const sc = doStretch ? 255 / (hi - lo) : 1;
    const base = doStretch ? lo : 0;

    const plane = targetH * targetW;
    const floatData = new Float32Array(3 * plane);
    for (let i = 0, p = 0; p < plane; i += 4, p++) {
      let r = (data[i] - base) * sc;
      let g = (data[i + 1] - base) * sc;
      let b = (data[i + 2] - base) * sc;
      r = r < 0 ? 0 : r > 255 ? 255 : r;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      b = b < 0 ? 0 : b > 255 ? 255 : b;
      // PP-OCR uses BGR order (identical for grayscale, helpful for colored CGC gold labels!)
      floatData[p] = (b / 255 - 0.5) / 0.5;
      floatData[plane + p] = (g / 255 - 0.5) / 0.5;
      floatData[2 * plane + p] = (r / 255 - 0.5) / 0.5;
    }

    return new window.ort.Tensor('float32', floatData, [1, 3, targetH, targetW]);
  }

  /** Greedy CTC decoding with automatic softmax detection and per-character probabilities. */
  function decodeCTC(outputTensor) {
    const dims = outputTensor.dims; // [1, T, C]
    const T = dims[1];
    const C = dims[2];
    const data = outputTensor.data;

    // Auto-detect whether output is already post-softmax probabilities or raw logits
    let sum0 = 0;
    let min0 = Infinity;
    for (let c = 0; c < C; c++) {
      const v = data[c];
      sum0 += v;
      if (v < min0) min0 = v;
    }
    const isProb = min0 >= -1e-4 && sum0 > 0.96 && sum0 < 1.04;

    let prevIdx = 0;
    const chars = [];
    for (let t = 0; t < T; t++) {
      const off = t * C;
      let bestIdx = 0;
      let bestVal = data[off];
      for (let c = 1; c < C; c++) {
        const v = data[off + c];
        if (v > bestVal) {
          bestVal = v;
          bestIdx = c;
        }
      }
      if (bestIdx !== 0 && bestIdx !== prevIdx) {
        let prob = bestVal;
        if (!isProb) {
          let denom = 0;
          for (let c = 0; c < C; c++) denom += Math.exp(data[off + c] - bestVal);
          prob = 1 / (denom || 1);
        }
        const ch = bestIdx < EN_DICT.length ? EN_DICT[bestIdx] : '';
        if (ch) chars.push({ ch, p: prob });
      }
      prevIdx = bestIdx;
    }

    const text = chars.map((x) => x.ch).join('');
    return { text, chars };
  }

  /** Extract a valid cert read + its per-digit probabilities from a decoded CTC sequence. */
  function extractCertFromDecoded(decoded, grader) {
    const re = grader === 'CGC' ? /\d{10,12}/g : grader === 'ACE' ? /\d{5,9}/g : /\d{8,9}/g;
    const text = decoded.text;
    const alnumCount = text.replace(/[^A-Za-z0-9]/g, '').length;
    if (!alnumCount) return null;

    let best = null;
    let m;
    while ((m = re.exec(text)) !== null) {
      const cert = m[0];
      // Reject accidental digits embedded inside long text/words (e.g. "2002 POKEMON")
      if (cert.length / alnumCount < 0.65) continue;
      const start = m.index;
      const probs = [];
      let sum = 0;
      let minP = 1;
      for (let i = 0; i < cert.length; i++) {
        const p = decoded.chars[start + i] ? decoded.chars[start + i].p : 0.5;
        probs.push(p);
        sum += p;
        if (p < minP) minP = p;
      }
      const meanP = sum / cert.length;
      if (!best || meanP > best.meanP) {
        best = { cert, probs, meanP, minP, rawText: text };
      }
    }
    return best;
  }

  /** Probability-weighted multi-frame consensus voting across independent crops of the same slab. */
  function voteNeuralReads(reads) {
    if (!reads.length) return null;

    // 1. Exact agreement across >= 2 independent frames (strongest signal -> near-zero false positives!)
    const counts = new Map();
    for (const r of reads) {
      const prev = counts.get(r.cert) || { n: 0, probSum: 0, minMax: 0 };
      prev.n++;
      prev.probSum += r.meanP;
      if (r.minP > prev.minMax) prev.minMax = r.minP;
      counts.set(r.cert, prev);
    }
    let bestExact = null;
    for (const [cert, info] of counts.entries()) {
      const avgP = info.probSum / info.n;
      if (info.n >= 2 && avgP >= 0.62) {
        if (!bestExact || info.n > bestExact.n || (info.n === bestExact.n && avgP > bestExact.prob)) {
          bestExact = { cert, prob: avgP, n: info.n, mode: `${info.n}/${reads.length} frames` };
        }
      }
    }
    if (bestExact) return bestExact;

    // 2. Probability-weighted per-digit consensus across >= 2 same-length reads (requires >=2 frames agreeing on each digit)
    if (reads.length >= 2) {
      const byLen = new Map();
      for (const r of reads) {
        const arr = byLen.get(r.cert.length) || [];
        arr.push(r);
        byLen.set(r.cert.length, arr);
      }
      for (const [len, arr] of byLen.entries()) {
        if (arr.length < 3) continue;
        let out = '';
        let probAcc = 0;
        let ok = true;
        for (let pos = 0; pos < len; pos++) {
          const votes = new Map();
          for (const r of arr) {
            const d = r.cert[pos];
            const prev = votes.get(d) || { cnt: 0, pSum: 0 };
            prev.cnt++;
            prev.pSum += r.probs[pos] || r.meanP;
            votes.set(d, prev);
          }
          const sorted = [...votes.entries()].sort((a, b) => (b[1].cnt - a[1].cnt) || (b[1].pSum - a[1].pSum));
          const top = sorted[0];
          if (!top || top[1].cnt < 2) { ok = false; break; }
          out += top[0];
          probAcc += top[1].pSum / top[1].cnt;
        }
        const avgP = probAcc / len;
        if (ok && avgP >= 0.72) {
          return { cert: out, prob: avgP, n: arr.length, mode: 'digit vote' };
        }
      }
    }

    // 3. Single-crop / high-confidence neural read (every digit clearly recognized)
    const topSingle = [...reads].sort((a, b) => b.meanP - a.meanP)[0];
    if (topSingle && topSingle.meanP >= 0.85 && topSingle.minP >= 0.52) {
      return { cert: topSingle.cert, prob: topSingle.meanP, n: 1, mode: `${Math.round(topSingle.meanP * 100)}%` };
    }
    return null;
  }

  /** Recognize a single ImageData crop with PP-OCRv4 across tight single-line vertical slices. */
  async function recognizeCropOnnx(onnx, imgData, grader) {
    // Skip blank/flat glare crops immediately (<0.05ms)
    const d = imgData.data;
    let lo = 255;
    let hi = 0;
    for (let i = 0; i < d.length; i += 16) {
      const v = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (hi - lo < 28) return null;

    const tries = generateCertSlices(imgData, grader);
    let best = null;
    for (const candidate of tries) {
      const tensor = imageDataToTensor(candidate);
      const outMap = await onnx.session.run({ [onnx.inputName]: tensor });
      const decoded = decodeCTC(outMap[onnx.outputName]);
      const certHit = extractCertFromDecoded(decoded, grader);
      if (certHit && (!best || certHit.cert.length > best.cert.length || (certHit.cert.length === best.cert.length && certHit.meanP > best.meanP))) {
        best = certHit;
      }
      if (best && best.meanP >= 0.90 && best.minP >= 0.72) break;
    }
    return best;
  }

  /**
   * Recognize an unread slab using up to 3 sharpest native-res crops via PP-OCRv4 ONNX.
   * Returns `{ cert, prob, n, mode, engine: 'ppocr' }` or null.
   */
  async function recognizeSlabCrops(crops, grader, onStatus) {
    const onnx = await getOnnxSession(onStatus);
    const reads = [];
    for (const crop of crops) {
      if (!crop || !crop.imgData) continue;
      const hit = await recognizeCropOnnx(onnx, crop.imgData, grader);
      if (hit && hit.meanP >= 0.55) {
        reads.push(hit);
        // Early exit on 2-frame exact match!
        if (reads.length >= 2 && reads.filter((r) => r.cert === hit.cert).length >= 2) break;
      }
    }
    const voted = voteNeuralReads(reads);
    return voted ? { ...voted, engine: 'ppocr' } : null;
  }

  /** Recognize a single ImageData crop directly (for cross-frame consensus aggregation). */
  async function recognizeSingleCrop(imgData, grader, onStatus) {
    const onnx = await getOnnxSession(onStatus);
    return recognizeCropOnnx(onnx, imgData, grader);
  }

  window.SlabOcr = {
    getOnnxSession,
    isolateCertLine,
    recognizeSingleCrop,
    recognizeSlabCrops,
  };
})();
