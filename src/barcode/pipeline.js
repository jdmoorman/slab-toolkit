import { createImageKernels } from '../image/kernels.js';

/**
 * Self-contained barcode/QR scanning pipeline factory (PSA, TAG, CGC, ACE).
 * Serialized into the persistent Blob Web Worker via `.toString()` alongside `createImageKernels`
 * so main-thread fallback and off-thread worker paths share one bit-exact implementation.
 */
export function createScanPipelineRaw(env) {
  const { drawRegion, yieldDecode: yieldStep, parseBarcode: parseCode, createKernels } = env;
  const {
    grab,
    lanczosGray,
    findLabel,
    invGamma,
    unsharp,
    redChannel,
    unsharp1D,
    cgcQuietZoneCrop,
  } = createKernels(drawRegion);

  async function scanCgcBarcode(dec, src, W, H) {
    const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.42) };
    const topLeft = { x: 0, y: 0, w: Math.round(W * 0.72), h: Math.round(H * 0.42) };
    const base = { formats: ['Code128', 'QRCode'], tryRotate: false, tryInvert: false, tryDownscale: false };
    const qrOpts = { formats: ['QRCode'], tryRotate: true, tryInvert: true, tryDownscale: true };
    const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { CGC: true })).filter(Boolean).map((r) => r.cert))];

    // 1. Fast native top-42% passes (Code 128 front barcode + crisp back-of-slab QR).
    const topImg = grab(src, top, 1, false);
    for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
      const certs = extract(await dec.read(topImg, extra));
      if (certs.length) return certs;
    }
    await yieldStep();

    const topSharp = unsharp1D(topImg, 1.5, false, 1);
    for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
      const certs = extract(await dec.read(topSharp, extra));
      if (certs.length) return certs;
    }
    await yieldStep();

    // 2. Back-of-slab QR pass at native 1x (~5ms; CGC QRs sit top-center or top-right on the back).
    for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
      const certs = extract(await dec.read(topImg, { ...qrOpts, binarizer }));
      if (certs.length) return certs;
    }
    await yieldStep();

    // 3. CGC black-label quiet-zone crop (strips tight black left border and adds clean white quiet zone).
    const qz = cgcQuietZoneCrop(topImg);
    if (qz) {
      for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
        const certs = extract(await dec.read(qz, extra));
        if (certs.length) return certs;
      }
      await yieldStep();

      let dw = qz.width * 2;
      let dh = qz.height * 2;
      if (dw * dh > 6e6) { const k = Math.sqrt(6e6 / (dw * dh)); dw = Math.round(dw * k); dh = Math.round(dh * k); }
      const qz2x = lanczosGray(qz, dw, dh);
      for (const getImg of [() => qz2x, () => unsharp1D(qz2x, 2, false, 3)]) {
        const imgData = getImg();
        for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
          const certs = extract(await dec.read(imgData, extra));
          if (certs.length) return certs;
        }
        await yieldStep();
      }
    }

    // 4. Upscaled top-left Code 128 + back-of-slab top QR fallback.
    const tl2x = grab(src, topLeft, 2, true);
    for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
      const certs = extract(await dec.read(tl2x, extra));
      if (certs.length) return certs;
    }
    await yieldStep();

    const top2x = grab(src, top, 2, true);
    for (const getImg of [() => top2x, () => unsharp(top2x, 1.5)]) {
      const imgData = getImg();
      for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
        const certs = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
        if (certs.length) return certs;
      }
      await yieldStep();
    }

    const fullData = grab(src, { x: 0, y: 0, w: W, h: H }, 1, false);
    return extract(await dec.read(fullData, { ...base, tryRotate: true, tryInvert: true, tryDownscale: true }));
  }

  async function scanAceBarcode(dec, src, W, H) {
    const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.42) };
    const topLeft = { x: 0, y: 0, w: Math.round(W * 0.72), h: Math.round(H * 0.45) };
    const base = { formats: ['Code39', 'QRCode'], tryRotate: false, tryInvert: false, tryDownscale: false };
    const qrOpts = { formats: ['QRCode'], tryRotate: true, tryInvert: true, tryDownscale: true };
    const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { ACE: true })).filter(Boolean).map((r) => r.cert))];

    // 1. Fast native top-42% passes (front Code 39 barcode + crisp back-of-slab QR).
    const topImg = grab(src, top, 1, false);
    for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
      const certs = extract(await dec.read(topImg, extra));
      if (certs.length) return certs;
    }
    await yieldStep();

    const topSharp = unsharp1D(topImg, 1.5, false, 1);
    for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
      const certs = extract(await dec.read(topSharp, extra));
      if (certs.length) return certs;
    }
    await yieldStep();

    // 2. Back-of-slab QR pass at native 1x (~5ms; ACE QRs sit top-left on the back).
    const tl1x = grab(src, topLeft, 1, false);
    for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
      const certs = extract(await dec.read(tl1x, { ...qrOpts, binarizer }));
      if (certs.length) return certs;
    }
    await yieldStep();

    // 3. Upscaled top-left 2x Lanczos + strong 1D unsharp (restores narrow 1.1px/module Code 39 gaps) + back QR.
    const tl2x = grab(src, topLeft, 2, true);
    for (const getImg of [() => tl2x, () => unsharp1D(tl2x, 2, false, 1), () => unsharp1D(tl2x, 5, false, 1), () => unsharp1D(tl2x, 2, false, 3)]) {
      const imgData = getImg();
      for (const extra of [base, { ...base, binarizer: 'FixedThreshold' }]) {
        const certs = extract(await dec.read(imgData, extra));
        if (certs.length) return certs;
      }
      await yieldStep();
    }

    for (const getImg of [() => tl2x, () => unsharp(tl2x, 1.5)]) {
      const imgData = getImg();
      for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
        const certs = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
        if (certs.length) return certs;
      }
      await yieldStep();
    }

    const fullData = grab(src, { x: 0, y: 0, w: W, h: H }, 1, false);
    return extract(await dec.read(fullData, { ...base, tryRotate: true, tryInvert: true, tryDownscale: true }));
  }

  async function scanTagQr(dec, src, W, H) {
    const topRight = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.45) };
    const top = { x: 0, y: 0, w: W, h: Math.round(H * 0.45) };
    const base = { formats: ['QRCode'], tryRotate: true, tryDownscale: true };
    const extract = (texts) => [...new Set(texts.map((t) => parseCode(t, { TAG: true })).filter(Boolean).map((r) => r.cert))];

    // Fast native pass first (handles crisp direct photos in ~10ms).
    const nativeData = grab(src, topRight, 1, false);
    for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
      const certs = extract(await dec.read(nativeData, { ...base, tryInvert: true, binarizer }));
      if (certs.length) return certs;
    }
    await yieldStep();

    // TAG slabs etch frosted white QR codes on clear acrylic, so bright modules bloom wider than dark gaps.
    // Inverted power curves (1 - (L/255)^exp) shrink white bloom back to 1:1 module width and invert to black-on-white.
    // Try upper-right first (fast for centered slabs), then full top 45% for left-shifted slabs (e.g. timestamp notes on right).
    for (const [region, scales] of [[topRight, [2, 3]], [top, [2, 3]]]) {
      for (const scale of scales) {
        const imgData = grab(src, region, scale, true);
        for (const exp of [2.2, 3.2, 4.5]) {
          const certs = extract(await dec.read(invGamma(imgData, exp), { ...base, tryInvert: false, binarizer: 'LocalAverage' }));
          if (certs.length) return certs;
        }
        if (scale === 2) {
          for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
            const certs = extract(await dec.read(imgData, { ...base, tryInvert: true, binarizer }));
            if (certs.length) return certs;
          }
        }
        await yieldStep();
      }
    }

    // Last resort for soft-focus or low-seated slabs: 3x3 unsharp mask on upper-right 55%.
    const topRightTall = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.55) };
    for (const scale of [2, 3]) {
      const sharpData = unsharp(grab(src, topRightTall, scale, true), 1.5);
      for (const exp of [2.2, 3.2]) {
        const certs = extract(await dec.read(invGamma(sharpData, exp), { ...base, tryInvert: false, binarizer: 'LocalAverage' }));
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
        labelCache = findLabel(src, W, H);
      }
      return labelCache;
    };
    const extract = (texts) => {
      const psa = [...new Set(texts.map((t) => parseCode(t, { PSA: true })).filter(Boolean).map((r) => r.cert))];
      if (psa.length) return { g: 'PSA', c: psa };
      // If a non-PSA slab (e.g. CGC 10-digit black label without "CGC" in the title) decoded here,
      // classify it accurately right away instead of mislabeling or wasting fallback passes.
      for (const t of texts) {
        const other = parseCode(t, { TAG: true, CGC: true, ACE: true });
        if (!other) continue;
        if (other.grader === 'CGC' && /^\d{10,12}$/.test(t.trim()) && getLabel()) continue;
        const allOther = [...new Set(texts.map((x) => parseCode(x, { [other.grader]: true })).filter(Boolean).map((r) => r.cert))];
        if (allOther.length) return { g: other.grader, c: allOther };
      }
      return null;
    };

    const readDetailed = async (imgData, extra) => (
      typeof dec.readDetailed === 'function'
        ? dec.readDetailed(imgData, extra)
        : (await dec.read(imgData, extra)).map((text) => ({ text, format: '', lineCount: 10, position: null }))
    );

    // Narrow or low-lineCount 1D barcodes at 1x (< ~2.5px/module) can hit Code 128-C mod-103 checksum
    // collisions (e.g. 136185012 -> 036685012, 181783686 -> 380783686). Re-read the tight barcode box
    // at 2x/3x Lanczos (~1-2ms) across LocalAverage + FixedThreshold to eliminate 1x quantization errors.
    const readAndExtract = async (imgData, region, scale = 1, extra = undefined) => {
      const syms = await readDetailed(imgData, extra);
      if (!syms.length) return null;

      // QR codes carry Reed-Solomon error correction; trust immediately without 1D re-verification.
      const qrPsa = [...new Set(
        syms.filter((r) => r.format === 'QRCode').map((r) => parseCode(r.text, { PSA: true })).filter(Boolean).map((r) => r.cert),
      )];
      if (qrPsa.length) return { g: 'PSA', c: qrPsa };

      const oneD = syms.filter((r) => r.format !== 'QRCode' && /^\d{7,9}$/.test((r.text || '').trim()));
      if (oneD.length && scale < 2 && region) {
        const parsedValid = [...new Set(oneD.map((r) => parseCode(r.text, { PSA: true })).filter(Boolean).map((r) => r.cert))];
        const minW = Math.min(...oneD.map((r) => (r.position ? Math.abs(r.position.topRight.x - r.position.topLeft.x) : 999)));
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
              const upImg = grab(src, { x: bx0, y: by0, w: bw, h: bh }, upScale, true);
              const votes = new Map();
              for (const bin of ['LocalAverage', 'FixedThreshold']) {
                const vSyms = await readDetailed(upImg, { binarizer: bin });
                for (const vr of vSyms) {
                  const p = parseCode(vr.text, { PSA: true });
                  if (p) votes.set(p.cert, (votes.get(p.cert) || 0) + (vr.lineCount || 1));
                }
              }
              if (votes.size) {
                const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
                return { g: 'PSA', c: [best] };
              }
              if (maxLC < 3) return null; // drop unconfirmed 2-scanline 1x hit; let 2x/3x passes decode cleanly
            }
          }
        }
      }

      return extract(syms.map((r) => r.text));
    };

    // 1. Fast native-scale top-40% passes (4-9ms each; resolves ~84% of all slabs before any upscaling).
    const topColor = grab(src, top, 1, false);
    for (const getImg of [() => topColor, () => redChannel(topColor), () => unsharp1D(topColor, 1.5, true)]) {
      const hit = await readAndExtract(getImg(), top, 1);
      if (hit) return hit;
      await yieldStep(); // let the page breathe between attempts
    }

    // 2. Red-border label crop (fast ~8ms at 1x, then 2x Lanczos reused for 1D unsharp).
    //    If no red front border is found (e.g. back-of-slab photo), try a fast ~5ms native QR pass on top-right first.
    const topRight = { x: Math.round(W * 0.38), y: 0, w: W - Math.round(W * 0.38), h: Math.round(H * 0.45) };
    const qrOpts = { formats: ['QRCode'], tryRotate: true, tryInvert: true, tryDownscale: true };
    const label = getLabel();
    if (label) {
      const label1x = grab(src, label, 1, false);
      for (const extra of [undefined, { binarizer: 'FixedThreshold' }]) {
        const hit = await readAndExtract(label1x, label, 1, extra);
        if (hit) return hit;
      }
      await yieldStep();

      const label2x = grab(src, label, 2, true);
      for (const getImg of [() => label2x, () => unsharp1D(label2x, 1.5)]) {
        const imgData = getImg();
        for (const extra of [undefined, { binarizer: 'FixedThreshold' }]) {
          const hit = await readAndExtract(imgData, label, 2, extra);
          if (hit) return hit;
        }
        await yieldStep();
      }
    } else {
      const qr1x = grab(src, topRight, 1, false);
      for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
        const hit = extract(await dec.read(qr1x, { ...qrOpts, binarizer }));
        if (hit) return hit;
      }
      await yieldStep();
    }

    // 3. Medium-cost top-40% fallbacks (only reached by ~9% of listings).
    {
      const hit = await readAndExtract(unsharp1D(topColor, 3, true), top, 1);
      if (hit) return hit;
      await yieldStep();
    }
    for (const scale of [1.5, 1.25]) {
      const hit = await readAndExtract(grab(src, top, scale, true), top, scale);
      if (hit) return hit;
      await yieldStep();
    }

    // 4. Heavy specialist fallbacks (tight 9-digit front barcodes, or small/soft back-of-slab QRs).
    if (label) {
      const sharp3x = unsharp1D(grab(src, label, 3, true), 3);
      for (const extra of [undefined, { binarizer: 'FixedThreshold' }]) {
        const hit = await readAndExtract(sharp3x, label, 3, extra);
        if (hit) return hit;
      }
      await yieldStep();
    } else {
      const qr2x = grab(src, topRight, 2, true);
      for (const getImg of [() => qr2x, () => unsharp(qr2x, 1.5)]) {
        const imgData = getImg();
        for (const binarizer of ['LocalAverage', 'GlobalHistogram']) {
          const hit = extract(await dec.read(imgData, { ...qrOpts, binarizer }));
          if (hit) return hit;
        }
        await yieldStep();
      }
    }

    // 5. Full-frame rotated fallback (handles sideways slabs and QRs anywhere in the frame).
    const fullData = grab(src, full, 1.5, false);
    for (const extra of [
      { tryRotate: true, tryDownscale: true, tryInvert: true },
      { tryRotate: true, tryDownscale: true, binarizer: 'FixedThreshold' },
    ]) {
      const hit = await readAndExtract(fullData, full, 1.5, extra);
      if (hit) return hit;
    }
    return null;
  }

  async function runGraderOrder(dec, src, W, H, order) {
    for (const g of order) {
      if (g === 'PSA') {
        const hit = await scanPsaBarcode(dec, src, W, H);
        if (hit && hit.c.length) return hit;
        continue;
      }
      const certs = g === 'TAG'
        ? await scanTagQr(dec, src, W, H)
        : g === 'CGC'
          ? await scanCgcBarcode(dec, src, W, H)
          : await scanAceBarcode(dec, src, W, H);
      if (certs.length) return { g, c: certs };
    }
    return { g: null, c: [] };
  }

  return {
    grab,
    lanczosGray,
    findLabel,
    invGamma,
    unsharp,
    redChannel,
    unsharp1D,
    cgcQuietZoneCrop,
    scanCgcBarcode,
    scanAceBarcode,
    scanTagQr,
    scanPsaBarcode,
    runGraderOrder,
  };
}

export function createScanPipeline(env) {
  return createScanPipelineRaw({ createKernels: createImageKernels, ...env });
}
