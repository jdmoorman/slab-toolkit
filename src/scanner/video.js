/**
 * Zero-dependency ISO-BMFF (MP4 / QuickTime MOV) demuxer, WebCodecs VideoDecoder streamer,
 * and `<video>` requestVideoFrameCallback/seek lucky-frame extractor.
 * Decodes frames sequentially at full hardware/decoder speed with iPhone `tkhd` rotation
 * handling and bounded per-window JPEG frame memory.
 */
import { sleep } from '../config.js';
import { measureHorizSharpness } from './multi-slab.js';

function fourcc(u8, off) {
  return String.fromCharCode(u8[off], u8[off + 1], u8[off + 2], u8[off + 3]);
}

function hex2(n) {
  return (n & 0xff).toString(16).padStart(2, '0').toUpperCase();
}

function bitReverse32(v) {
  let r = 0;
  for (let i = 0; i < 32; i++) {
    r = (r << 1) | ((v >>> i) & 1);
  }
  return r >>> 0;
}

/** Iterate child ISO-BMFF boxes within `[start, end)`. */
export function readBoxes(dv, u8, start, end) {
  const out = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = dv.getUint32(pos, false);
    const type = fourcc(u8, pos + 4);
    let hdr = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      const hi = dv.getUint32(pos + 8, false);
      const lo = dv.getUint32(pos + 12, false);
      size = hi * 4294967296 + lo;
      hdr = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < hdr || pos + size > end) break;
    out.push({ type, start: pos, dataStart: pos + hdr, end: pos + size });
    pos += size;
  }
  return out;
}

function findBox(boxes, type) {
  return boxes.find((b) => b.type === type) || null;
}

/** Build ISO/IEC 14496-15 WebCodecs HEVC codec string from `hvcC` payload. */
export function buildHevcCodec(format, hvcc) {
  if (!hvcc || hvcc.length < 13) return `${format}.1.6.L120.90`;
  const b1 = hvcc[1];
  const space = ['', 'A', 'B', 'C'][(b1 >> 6) & 3];
  const tier = (b1 & 0x20) ? 'H' : 'L';
  const profileIdc = b1 & 0x1f;
  const compatRaw = ((hvcc[2] << 24) | (hvcc[3] << 16) | (hvcc[4] << 8) | hvcc[5]) >>> 0;
  const compatRev = bitReverse32(compatRaw).toString(16).toUpperCase();
  const levelIdc = hvcc[12];
  const constraints = [];
  for (let i = 6; i < 12; i++) constraints.push(hvcc[i]);
  while (constraints.length > 1 && constraints[constraints.length - 1] === 0) constraints.pop();
  const constrStr = constraints.map((c) => c.toString(16).toUpperCase()).join('.');
  return `${format}.${space}${profileIdc}.${compatRev}.${tier}${levelIdc}.${constrStr}`;
}

/** Build WebCodecs AVC codec string from `avcC` payload. */
export function buildAvcCodec(format, avcc) {
  if (!avcc || avcc.length < 4) return `${format}.640028`;
  return `${format}.${hex2(avcc[1])}${hex2(avcc[2])}${hex2(avcc[3])}`;
}

/** Parse display rotation degrees (`0`, `90`, `180`, `270`) from `tkhd` transformation matrix. */
export function parseTkhdRotation(dv, box) {
  if (!dv || !box || box.dataStart + 4 > box.end) return 0;
  const version = dv.getUint8(box.dataStart);
  const matrixOff = box.dataStart + 4 + (version === 1 ? 32 : 20) + 16;
  if (matrixOff + 36 > box.end) return 0;
  const a = dv.getInt32(matrixOff, false) / 65536;
  const b = dv.getInt32(matrixOff + 4, false) / 65536;
  if (a === 0 && b === 0) return 0;
  const deg = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  return ((deg % 360) + 360) % 360;
}

/**
 * Parse an MP4 or QuickTime MOV `ArrayBuffer` (or `ArrayBufferView`) and return the primary
 * video track metadata + sample table, or `null` when invalid or unsupported.
 */
export function demuxMp4(input) {
  if (!input) return null;
  let u8;
  let dv;
  if (input instanceof ArrayBuffer) {
    if (input.byteLength < 8) return null;
    u8 = new Uint8Array(input);
    dv = new DataView(input);
  } else if (ArrayBuffer.isView(input) && input.byteLength >= 8) {
    u8 = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    dv = new DataView(input.buffer, input.byteOffset, input.byteLength);
  } else {
    return null;
  }

  const top = readBoxes(dv, u8, 0, u8.length);
  const moov = findBox(top, 'moov');
  if (!moov) return null;

  const moovChildren = readBoxes(dv, u8, moov.dataStart, moov.end);
  for (const trak of moovChildren) {
    if (trak.type !== 'trak') continue;
    const trakChildren = readBoxes(dv, u8, trak.dataStart, trak.end);
    const tkhd = findBox(trakChildren, 'tkhd');
    const mdia = findBox(trakChildren, 'mdia');
    if (!mdia) continue;

    const mdiaChildren = readBoxes(dv, u8, mdia.dataStart, mdia.end);
    const hdlr = findBox(mdiaChildren, 'hdlr');
    if (!hdlr || hdlr.dataStart + 12 > hdlr.end) continue;
    if (fourcc(u8, hdlr.dataStart + 8) !== 'vide') continue;

    const mdhd = findBox(mdiaChildren, 'mdhd');
    const minf = findBox(mdiaChildren, 'minf');
    if (!mdhd || !minf || mdhd.dataStart + 1 > mdhd.end) continue;

    const mdhdVer = dv.getUint8(mdhd.dataStart);
    const minMdhdBytes = mdhdVer === 1 ? 32 : 20;
    if (mdhd.dataStart + minMdhdBytes > mdhd.end) continue;
    const timescale = dv.getUint32(mdhd.dataStart + 4 + (mdhdVer === 1 ? 16 : 8), false) || 30000;
    const mdhdDur = mdhdVer === 1
      ? (dv.getUint32(mdhd.dataStart + 24, false) * 4294967296 + dv.getUint32(mdhd.dataStart + 28, false))
      : dv.getUint32(mdhd.dataStart + 16, false);

    const minfChildren = readBoxes(dv, u8, minf.dataStart, minf.end);
    const stbl = findBox(minfChildren, 'stbl');
    if (!stbl) continue;
    const stblChildren = readBoxes(dv, u8, stbl.dataStart, stbl.end);

    const stsd = findBox(stblChildren, 'stsd');
    const stts = findBox(stblChildren, 'stts');
    const ctts = findBox(stblChildren, 'ctts');
    const stss = findBox(stblChildren, 'stss');
    const stsc = findBox(stblChildren, 'stsc');
    const stsz = findBox(stblChildren, 'stsz');
    const stco = findBox(stblChildren, 'stco');
    const co64 = findBox(stblChildren, 'co64');
    if (!stsd || !stts || !stsc || !stsz || (!stco && !co64)) continue;

    // Parse visual sample entry inside stsd
    const entryOff = stsd.dataStart + 8;
    if (entryOff + 86 > stsd.end) continue;
    const entrySize = dv.getUint32(entryOff, false);
    const format = fourcc(u8, entryOff + 4);
    const codedWidth = dv.getUint16(entryOff + 8 + 24, false);
    const codedHeight = dv.getUint16(entryOff + 8 + 26, false);
    const entryEnd = Math.min(stsd.end, entryOff + entrySize);
    const entryChildren = readBoxes(dv, u8, entryOff + 86, entryEnd);

    let codec = null;
    let description = null;
    if (format === 'hvc1' || format === 'hev1') {
      const hvccBox = findBox(entryChildren, 'hvcC');
      if (!hvccBox) continue;
      description = u8.slice(hvccBox.dataStart, hvccBox.end);
      codec = buildHevcCodec(format, description);
    } else if (format === 'avc1' || format === 'avc3') {
      const avccBox = findBox(entryChildren, 'avcC');
      if (!avccBox) continue;
      description = u8.slice(avccBox.dataStart, avccBox.end);
      codec = buildAvcCodec(format, description);
    } else {
      continue;
    }

    // Parse stsz (sample sizes)
    if (stsz.dataStart + 12 > stsz.end) continue;
    const uniformSize = dv.getUint32(stsz.dataStart + 4, false);
    const sampleCount = dv.getUint32(stsz.dataStart + 8, false);
    if (!sampleCount || sampleCount > 50000) continue;
    const sizes = new Uint32Array(sampleCount);
    if (uniformSize > 0) {
      sizes.fill(uniformSize);
    } else {
      if (stsz.dataStart + 12 + sampleCount * 4 > stsz.end) continue;
      for (let i = 0; i < sampleCount; i++) {
        sizes[i] = dv.getUint32(stsz.dataStart + 12 + i * 4, false);
      }
    }

    // Parse chunk offsets (stco or co64)
    const chunkOffsets = [];
    if (stco) {
      if (stco.dataStart + 8 > stco.end) continue;
      const n = dv.getUint32(stco.dataStart + 4, false);
      if (stco.dataStart + 8 + n * 4 > stco.end) continue;
      for (let i = 0; i < n; i++) chunkOffsets.push(dv.getUint32(stco.dataStart + 8 + i * 4, false));
    } else if (co64) {
      if (co64.dataStart + 8 > co64.end) continue;
      const n = dv.getUint32(co64.dataStart + 4, false);
      if (co64.dataStart + 8 + n * 8 > co64.end) continue;
      for (let i = 0; i < n; i++) {
        const hi = dv.getUint32(co64.dataStart + 8 + i * 8, false);
        const lo = dv.getUint32(co64.dataStart + 12 + i * 8, false);
        chunkOffsets.push(hi * 4294967296 + lo);
      }
    }

    // Parse stsc (sample-to-chunk) -> byte offset per sample
    if (stsc.dataStart + 8 > stsc.end) continue;
    const stscCount = dv.getUint32(stsc.dataStart + 4, false);
    if (!stscCount || stsc.dataStart + 8 + stscCount * 12 > stsc.end) continue;
    const stscEntries = [];
    for (let i = 0; i < stscCount; i++) {
      stscEntries.push({
        firstChunk: dv.getUint32(stsc.dataStart + 8 + i * 12, false),
        samplesPerChunk: dv.getUint32(stsc.dataStart + 12 + i * 12, false),
      });
    }
    const offsets = new Float64Array(sampleCount);
    let sIdx = 0;
    for (let c = 0; c < chunkOffsets.length && sIdx < sampleCount; c++) {
      const chunkNum = c + 1;
      let spc = stscEntries[0].samplesPerChunk;
      for (let e = 0; e < stscEntries.length; e++) {
        if (stscEntries[e].firstChunk <= chunkNum) spc = stscEntries[e].samplesPerChunk;
        else break;
      }
      let off = chunkOffsets[c];
      for (let k = 0; k < spc && sIdx < sampleCount; k++) {
        offsets[sIdx] = off;
        off += sizes[sIdx];
        sIdx++;
      }
    }

    // Parse stts -> DTS and duration per sample
    if (stts.dataStart + 8 > stts.end) continue;
    const sttsCount = dv.getUint32(stts.dataStart + 4, false);
    if (stts.dataStart + 8 + sttsCount * 8 > stts.end) continue;
    const dts = new Float64Array(sampleCount);
    const durs = new Uint32Array(sampleCount);
    let curDts = 0;
    let idx = 0;
    for (let i = 0; i < sttsCount && idx < sampleCount; i++) {
      const cnt = dv.getUint32(stts.dataStart + 8 + i * 8, false);
      const delta = dv.getUint32(stts.dataStart + 12 + i * 8, false);
      for (let k = 0; k < cnt && idx < sampleCount; k++) {
        dts[idx] = curDts;
        durs[idx] = delta;
        curDts += delta;
        idx++;
      }
    }

    // Parse ctts -> PTS offsets (handle signed v1 & QuickTime negative offsets)
    const pts = new Float64Array(sampleCount);
    pts.set(dts);
    if (ctts && ctts.dataStart + 8 <= ctts.end) {
      const cttsCount = dv.getUint32(ctts.dataStart + 4, false);
      if (ctts.dataStart + 8 + cttsCount * 8 <= ctts.end) {
        let ci = 0;
        for (let i = 0; i < cttsCount && ci < sampleCount; i++) {
          const cnt = dv.getUint32(ctts.dataStart + 8 + i * 8, false);
          const off = dv.getInt32(ctts.dataStart + 12 + i * 8, false);
          for (let k = 0; k < cnt && ci < sampleCount; k++) {
            pts[ci] = dts[ci] + off;
            ci++;
          }
        }
      }
    }
    let minPts = pts[0] || 0;
    for (let i = 1; i < sampleCount; i++) if (pts[i] < minPts) minPts = pts[i];

    // Parse stss -> keyframe set
    const keySet = new Set();
    if (stss && stss.dataStart + 8 <= stss.end) {
      const n = dv.getUint32(stss.dataStart + 4, false);
      const safeN = Math.min(n, Math.floor((stss.end - (stss.dataStart + 8)) / 4));
      for (let i = 0; i < safeN; i++) keySet.add(dv.getUint32(stss.dataStart + 8 + i * 4, false) - 1);
    } else {
      for (let i = 0; i < sampleCount; i++) keySet.add(i);
    }

    const samples = new Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      samples[i] = {
        offset: offsets[i],
        size: sizes[i],
        isKey: keySet.has(i),
        timestampUs: Math.round(((pts[i] - minPts) / timescale) * 1e6),
        durationUs: Math.round((durs[i] / timescale) * 1e6),
      };
    }

    const rotation = tkhd ? parseTkhdRotation(dv, tkhd) : 0;
    const swap = rotation === 90 || rotation === 270;
    const width = swap ? codedHeight : codedWidth;
    const height = swap ? codedWidth : codedHeight;
    const durationSec = mdhdDur > 0 ? mdhdDur / timescale : (curDts / timescale);

    return {
      codec,
      description,
      codedWidth,
      codedHeight,
      width,
      height,
      rotation,
      durationSec,
      samples,
      u8,
    };
  }
  return null;
}

/** Draw a VideoFrame to a target canvas context, applying `tkhd` rotation when non-zero. */
export function drawRotatedFrame(ctx, frame, dstW, dstH, rotation) {
  if (!rotation) {
    ctx.drawImage(frame, 0, 0, dstW, dstH);
    return;
  }
  ctx.save();
  if (rotation === 90) {
    ctx.translate(dstW, 0);
    ctx.rotate(Math.PI * 0.5);
    ctx.drawImage(frame, 0, 0, dstH, dstW);
  } else if (rotation === 180) {
    ctx.translate(dstW, dstH);
    ctx.rotate(Math.PI);
    ctx.drawImage(frame, 0, 0, dstW, dstH);
  } else if (rotation === 270) {
    ctx.translate(0, dstH);
    ctx.rotate(-Math.PI * 0.5);
    ctx.drawImage(frame, 0, 0, dstH, dstW);
  } else {
    ctx.drawImage(frame, 0, 0, dstW, dstH);
  }
  ctx.restore();
}

/**
 * Stream EVERY frame of an MP4/MOV File via WebCodecs `VideoDecoder` (zero dropped frames).
 * Calls `onFrame(timeSec, drawToCanvasFn, frameIdx, totalFrames)` for each decoded `VideoFrame`.
 * Returns `{ ok: true, decodedCount, width, height, durationSec, codec }` or `{ ok: false, reason }`.
 */
export async function decodeVideoWithWebCodecs(file, { onMeta, onFrame, isCancelled } = {}) {
  const VideoDecoderCtor = globalThis.VideoDecoder;
  const EncodedVideoChunkCtor = globalThis.EncodedVideoChunk;
  if (typeof VideoDecoderCtor !== 'function' || typeof EncodedVideoChunkCtor !== 'function') {
    return { ok: false, reason: 'WebCodecs unavailable' };
  }
  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (e) {
    return { ok: false, reason: `read failed: ${e.message}` };
  }
  const track = demuxMp4(buffer);
  if (!track || !track.samples.length) {
    return { ok: false, reason: 'Not a supported MP4/MOV track' };
  }

  const baseConfig = {
    codec: track.codec,
    codedWidth: track.codedWidth,
    codedHeight: track.codedHeight,
    description: track.description,
  };
  let supportedConfig = null;
  for (const hw of ['prefer-hardware', 'no-preference']) {
    try {
      const res = await VideoDecoderCtor.isConfigSupported({ ...baseConfig, hardwareAcceleration: hw });
      if (res && res.supported) {
        supportedConfig = res.config;
        break;
      }
    } catch { /* try next */ }
  }
  if (!supportedConfig) {
    return { ok: false, reason: `Codec ${track.codec} not supported by VideoDecoder` };
  }

  if (onMeta) {
    onMeta({
      width: track.width,
      height: track.height,
      durationSec: track.durationSec,
      totalSamples: track.samples.length,
      codec: track.codec,
    });
  }

  let decodeErr = null;
  let decodedCount = 0;
  const totalSamples = track.samples.length;

  const decoder = new VideoDecoderCtor({
    output(frame) {
      try {
        if (isCancelled && isCancelled()) {
          frame.close();
          return;
        }
        const tSec = Math.max(0, (frame.timestamp || 0) / 1e6);
        const idx = decodedCount++;
        const drawFn = (ctx, w, h) => drawRotatedFrame(ctx, frame, w, h, track.rotation);
        if (onFrame) onFrame(tSec, drawFn, idx, totalSamples);
      } catch (err) {
        decodeErr = decodeErr || err;
      } finally {
        try { frame.close(); } catch { /* already closed */ }
      }
    },
    error(err) {
      decodeErr = decodeErr || err;
    },
  });

  try {
    decoder.configure(supportedConfig);
    for (let i = 0; i < totalSamples; i++) {
      if (decodeErr || (isCancelled && isCancelled())) break;
      const s = track.samples[i];
      if (s.offset + s.size > track.u8.length) continue;
      // First chunk fed to VideoDecoder must be a keyframe
      if (i === 0 && !s.isKey) continue;
      while (decoder.decodeQueueSize >= 8 && !decodeErr && !(isCancelled && isCancelled())) {
        await sleep(1);
      }
      if (decodeErr || (isCancelled && isCancelled())) break;
      const data = track.u8.subarray(s.offset, s.offset + s.size);
      decoder.decode(new EncodedVideoChunkCtor({
        type: s.isKey ? 'key' : 'delta',
        timestamp: s.timestampUs,
        duration: s.durationUs,
        data,
      }));
      if ((i & 15) === 15) await sleep(0);
    }
    if (!decodeErr && !(isCancelled && isCancelled())) {
      await decoder.flush();
    }
  } catch (e) {
    decodeErr = decodeErr || e;
  } finally {
    try { decoder.close(); } catch { /* ignore */ }
  }

  if (decodeErr || decodedCount < 4) {
    return { ok: false, reason: decodeErr ? decodeErr.message : 'Too few frames decoded' };
  }
  return {
    ok: true,
    decodedCount,
    width: track.width,
    height: track.height,
    durationSec: track.durationSec,
    codec: track.codec,
  };
}

// ---------------------------------------------------------------------------
// Lucky-frame window selection & <video> requestVideoFrameCallback/seek fallback
// ---------------------------------------------------------------------------
export function computeLuckyWindowPlan(durationSec, opts = {}) {
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 1;
  const minWindows = opts.minWindows || 8;
  const maxWindows = opts.maxWindows || 44;
  const targetWindowSec = opts.targetWindowSec || 0.42;
  const winCount = Math.max(minWindows, Math.min(maxWindows, Math.round(dur / targetWindowSec)));
  const winSec = dur / winCount;
  return { winCount, winSec, durationSec: dur };
}

/**
 * Stateful bounded lucky-frame selector keeping at most 1 sharpest frame per time window.
 */
export function createLuckyFrameSelector(durationSec, opts = {}) {
  const plan = computeLuckyWindowPlan(durationSec, opts);
  const upgradeRatio = opts.upgradeRatio || 1.05;
  const windows = new Map();

  function consider(timeSec, hSharp, extra = {}) {
    const t = Math.max(0, Number(timeSec) || 0);
    const wIdx = Math.max(0, Math.min(plan.winCount - 1, Math.floor(t / plan.winSec)));
    const prev = windows.get(wIdx);
    if (prev && hSharp <= prev.hSharp * upgradeRatio) {
      return { upgraded: false, winIdx: wIdx, replaced: null, entry: prev };
    }
    if (prev) prev.cancelled = true;
    const entry = { winIdx: wIdx, timeSec: t, hSharp, cancelled: false, ...extra };
    windows.set(wIdx, entry);
    return { upgraded: true, winIdx: wIdx, replaced: prev || null, entry };
  }

  function selectCrispWindows({ minKeep = 10, sharpFloor = 35, requireBlob = false } = {}) {
    const allWins = [...windows.values()].filter((w) => !w.cancelled && (!requireBlob || Boolean(w.blob)));
    if (!allWins.length) return [];
    const sharpRank = [...allWins].sort((a, b) => b.hSharp - a.hSharp);
    const anchor = sharpRank[Math.min(sharpRank.length - 1, Math.max(0, minKeep - 1))];
    const minKeepSharp = anchor ? Math.min(sharpFloor, anchor.hSharp) : 0;
    return allWins
      .filter((w) => w.hSharp >= minKeepSharp)
      .sort((a, b) => a.timeSec - b.timeSec);
  }

  return {
    plan,
    windows,
    consider,
    selectCrispWindows,
    size: () => windows.size,
    clear: () => {
      for (const w of windows.values()) w.cancelled = true;
      windows.clear();
    },
  };
}

/** Seek an HTMLVideoElement to `timeSec` and wait for the decoded frame to settle. */
export function seekVideo(video, timeSec, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const target = Math.max(0, Math.min(Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.02) : timeSec, timeSec));
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
      if (err) reject(err);
      else resolve();
    };
    const onSeeked = () => finish(null);
    const onError = () => finish(new Error('Video seek failed'));
    const timer = setTimeout(() => finish(null), timeoutMs);
    video.addEventListener('seeked', onSeeked, { once: true });
    video.addEventListener('error', onError, { once: true });
    try {
      video.currentTime = target;
    } catch (e) {
      finish(e);
    }
  });
}

/**
 * Extract crisp lucky frames from a video File using WebCodecs first, falling back to
 * `<video>` `requestVideoFrameCallback` streaming and finally bounded seek sampling.
 * Releases replaced canvas/blob references immediately to keep mobile memory bounded.
 */
export async function extractLuckyVideoFrames(file, opts = {}) {
  const isCancelled = opts.isCancelled || (() => false);
  const onMeta = opts.onMeta || null;
  const onProgress = opts.onProgress || null;
  const jpegQuality = opts.jpegQuality || 0.95;

  let blobUrl = null;
  let video = null;
  let sharpCanvas = null;
  let sharpCtx = null;
  let sharpW = 0;
  let sharpH = 0;
  let origW = 0;
  let origH = 0;
  let dur = 0;
  let selector = null;
  const pendingEncodes = [];

  const initPipeline = (w, h, durationSec) => {
    origW = w;
    origH = h;
    dur = durationSec;
    selector = createLuckyFrameSelector(dur, opts);
    sharpW = Math.max(240, Math.round(origW * 0.5));
    sharpH = Math.min(240, origH);
    sharpCanvas = document.createElement('canvas');
    sharpCanvas.width = sharpW;
    sharpCanvas.height = sharpH;
    sharpCtx = sharpCanvas.getContext('2d', { willReadFrequently: true });
    if (onMeta) onMeta({ width: origW, height: origH, durationSec: dur, winCount: selector.plan.winCount });
  };

  const probeHorizSharpness = (drawFn) => {
    drawFn(sharpCtx, sharpW, sharpH);
    return measureHorizSharpness(sharpCtx.getImageData(0, 0, sharpW, sharpH)).global;
  };

  const considerWindowFrame = (tSec, drawFn, hSharp) => {
    const res = selector.consider(tSec, hSharp, { blob: null });
    if (!res.upgraded) return false;
    if (res.replaced) res.replaced.blob = null;
    const entry = res.entry;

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
      }, 'image/jpeg', jpegQuality);
    });
    pendingEncodes.push(p);
    return true;
  };

  try {
    let backend = '';

    // Pass 1A: Zero-drop WebCodecs VideoDecoder
    if (typeof globalThis.VideoDecoder === 'function') {
      let lastPreviewIdx = -10;
      const wcRes = await decodeVideoWithWebCodecs(file, {
        onMeta: ({ width, height, durationSec }) => initPipeline(width, height, durationSec),
        onFrame: (tSec, drawFn, idx, totalSamples) => {
          const hSharp = probeHorizSharpness(drawFn);
          const upgraded = considerWindowFrame(tSec, drawFn, hSharp);
          if (onProgress && (upgraded || idx - lastPreviewIdx >= 15)) {
            lastPreviewIdx = idx;
            onProgress({
              phase: 'webcodecs',
              current: idx + 1,
              total: totalSamples,
              timeSec: tSec,
              durationSec: dur,
              selectedCount: selector.size(),
              drawPreview: drawFn,
            });
          }
        },
        isCancelled,
      });
      if (wcRes && wcRes.ok) {
        backend = `WebCodecs (${wcRes.decodedCount} frames)`;
      } else {
        if (selector) selector.clear();
        pendingEncodes.length = 0;
      }
    }

    if (isCancelled()) return { ok: false, cancelled: true, frames: [] };

    // Pass 1B: Fallback to <video> sequential requestVideoFrameCallback / seekVideo
    if (!backend) {
      blobUrl = URL.createObjectURL(file);
      video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.style.width = '2px';
      video.style.height = '2px';
      if (opts.stageElement) opts.stageElement.append(video);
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
      initPipeline(video.videoWidth, video.videoHeight, video.duration);

      const drawVideo = (ctx, w, h) => ctx.drawImage(video, 0, 0, w, h);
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
              try { video.pause(); } catch { /* ignore */ }
              resolve(ok);
            };
            video.addEventListener('ended', () => done(scored >= 4), { once: true });
            let stallTimer = setTimeout(() => done(false), 1500);
            const guardTimer = setTimeout(() => done(scored >= 4), Math.max(15000, dur * 1200));

            const onFrame = (_now, meta) => {
              if (finished || isCancelled()) { done(false); return; }
              clearTimeout(stallTimer);
              stallTimer = setTimeout(() => done(scored >= 4), 2500);
              try {
                const t = meta.mediaTime;
                scored++;
                const hSharp = probeHorizSharpness(drawVideo);
                const upgraded = considerWindowFrame(t, drawVideo, hSharp);
                if (onProgress && (upgraded || (scored & 7) === 0)) {
                  onProgress({
                    phase: 'streaming',
                    current: scored,
                    total: 0,
                    timeSec: t,
                    durationSec: dur,
                    selectedCount: selector.size(),
                    drawPreview: drawVideo,
                  });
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
          if (seqOk) backend = 'Streaming';
        } catch {
          usedSequential = false;
        }
      }

      if (!usedSequential && !isCancelled()) {
        const targetFrames = Math.max(10, Math.min(40, Math.round(dur * 2.2)));
        for (let i = 0; i < targetFrames; i++) {
          if (isCancelled()) return { ok: false, cancelled: true, frames: [] };
          const t = targetFrames === 1 ? 0.05 : 0.05 + ((dur - 0.1) * i) / (targetFrames - 1);
          await seekVideo(video, t);
          const hSharp = probeHorizSharpness(drawVideo);
          considerWindowFrame(t, drawVideo, hSharp);
          if (onProgress) {
            onProgress({
              phase: 'seek',
              current: i + 1,
              total: targetFrames,
              timeSec: t,
              durationSec: dur,
              selectedCount: selector.size(),
              drawPreview: drawVideo,
            });
          }
          await sleep(0);
        }
        backend = 'Seek fallback';
      }
    }

    await Promise.all(pendingEncodes);
    if (isCancelled()) return { ok: false, cancelled: true, frames: [] };

    const frames = selector
      ? selector.selectCrispWindows({
          minKeep: opts.minKeep || 10,
          sharpFloor: opts.sharpFloor || 35,
          requireBlob: true,
        })
      : [];

    return {
      ok: true,
      backend,
      width: origW,
      height: origH,
      durationSec: dur,
      frames,
    };
  } finally {
    if (sharpCanvas) {
      sharpCanvas.width = 0;
      sharpCanvas.height = 0;
    }
    if (video) {
      try { video.pause(); } catch { /* ignore */ }
      try { video.removeAttribute('src'); video.load(); } catch { /* ignore */ }
      try { video.remove(); } catch { /* ignore */ }
    }
    if (blobUrl) {
      try { URL.revokeObjectURL(blobUrl); } catch { /* ignore */ }
    }
  }
}
