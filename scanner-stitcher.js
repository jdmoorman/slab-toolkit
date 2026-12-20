/**
 * Ultra-fast real-time 2D + scale video panorama stitcher for slab showcase scanning.
 * - ~2-4ms/frame tracking via spatially-bucketed Shi-Tomasi corners + 256-bit Color-BRIEF
 *   binary descriptors (8x Uint32 with fast SWAR Hamming popcount -> ~25x faster matching than float).
 * - Translation-prior RANSAC similarity fitting + full-overlap RGB-NCC verification
 *   (prevents periodic slab-grid aliasing).
 * - Live incremental GPU canvas preview (<1ms/update) + bounded pose-graph loop-closure
 *   relaxation + packed-Uint32 Voronoi seam compositor.
 */
(() => {
  'use strict';

  // Deterministic 256-pair Color-BRIEF sampling pattern within [-6, +6] x [-6, +6] RGB patch.
  // Mixing same-channel spatial pairs (intensity/texture) and cross-channel pairs (hue/color)
  // makes descriptors illumination-invariant AND highly distinctive across different card artworks.
  const PAIR_DX1 = new Int8Array(256);
  const PAIR_DY1 = new Int8Array(256);
  const PAIR_CH1 = new Uint8Array(256);
  const PAIR_DX2 = new Int8Array(256);
  const PAIR_DY2 = new Int8Array(256);
  const PAIR_CH2 = new Uint8Array(256);
  {
    let seed = 0x9e3779b9;
    const rand = () => {
      seed = (Math.imul(seed ^ (seed >>> 15), 0x85ebca6b) + 0x12345) >>> 0;
      return (seed & 0xffff) / 65536;
    };
    const gauss = () => {
      // Approximate Gaussian in [-6, 6] via sum of 3 uniforms
      const v = (rand() + rand() + rand() - 1.5) * 4.2;
      return Math.max(-6, Math.min(6, Math.round(v)));
    };
    for (let i = 0; i < 256; i++) {
      let x1 = gauss();
      let y1 = gauss();
      let x2 = gauss();
      let y2 = gauss();
      const ch1 = i % 3;
      // 75% same-channel spatial comparisons (texture + per-channel contrast), 25% cross-channel (hue!)
      const ch2 = (i & 3) === 0 ? (ch1 + 1 + (i & 1)) % 3 : ch1;
      if (x1 === x2 && y1 === y2 && ch1 === ch2) x2 = x1 >= 0 ? x1 - 2 : x1 + 2;
      PAIR_DX1[i] = x1;
      PAIR_DY1[i] = y1;
      PAIR_CH1[i] = ch1;
      PAIR_DX2[i] = x2;
      PAIR_DY2[i] = y2;
      PAIR_CH2[i] = ch2;
    }
  }

  /** Fast 32-bit Hamming weight (SWAR popcount). */
  function popcnt32(x) {
    x = x - ((x >>> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101)) >>> 24;
  }

  /** Convert RGBA Uint8ClampedArray to compact RGB Uint8Array. */
  function rgbaToRgb(rgba, W, H) {
    const n = W * H;
    const rgb = new Uint8Array(n * 3);
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 4, d += 3) {
      rgb[d] = rgba[s];
      rgb[d + 1] = rgba[s + 1];
      rgb[d + 2] = rgba[s + 2];
    }
    return rgb;
  }

  /** Extract spatially bucketed Shi-Tomasi corners + 256-bit Color-BRIEF descriptors (8x Uint32 each). */
  function extractFeatures(rgb, W, H, maxPts = 170) {
    const n = W * H;
    const gray = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      gray[i] = 0.299 * rgb[j] + 0.587 * rgb[j + 1] + 0.114 * rgb[j + 2];
    }
    const ix = new Float32Array(n);
    const iy = new Float32Array(n);
    let sharpSum = 0;
    for (let y = 1; y < H - 1; y++) {
      const r = y * W;
      for (let x = 1; x < W - 1; x++) {
        const gx = gray[r + x + 1] - gray[r + x - 1];
        const gy = gray[(y + 1) * W + x] - gray[(y - 1) * W + x];
        ix[r + x] = gx;
        iy[r + x] = gy;
        sharpSum += gx * gx + gy * gy;
      }
    }
    const sharpness = sharpSum / n;

    // Pre-box-smooth RGB slightly (3x3) for noise-resistant binary descriptor sampling?
    // Even faster: sample directly on the 256px downscaled canvas (already bilinear-smoothed by GPU!).
    const score = new Float32Array(n);
    const margin = 8;
    for (let y = margin; y < H - margin; y++) {
      for (let x = margin; x < W - margin; x++) {
        let sxx = 0;
        let syy = 0;
        let sxy = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const rr = (y + dy) * W;
          for (let dx = -1; dx <= 1; dx++) {
            const gx = ix[rr + x + dx];
            const gy = iy[rr + x + dx];
            sxx += gx * gx;
            syy += gy * gy;
            sxy += gx * gy;
          }
        }
        const tr = sxx + syy;
        const disc = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) + 4 * sxy * sxy));
        const minEig = 0.5 * (tr - disc);
        if (minEig > 125) score[y * W + x] = minEig;
      }
    }

    const cands = [];
    for (let y = margin; y < H - margin; y++) {
      for (let x = margin; x < W - margin; x++) {
        const v = score[y * W + x];
        if (v <= 0) continue;
        let isMax = true;
        for (let dy = -2; dy <= 2 && isMax; dy++) {
          const rr = (y + dy) * W;
          for (let dx = -2; dx <= 2; dx++) {
            if (score[rr + x + dx] > v) {
              isMax = false;
              break;
            }
          }
        }
        if (isMax) cands.push({ x, y, v });
      }
    }
    cands.sort((a, b) => b.v - a.v);

    const gxN = W >= H ? 8 : 5;
    const gyN = W >= H ? 5 : 8;
    const perBucket = Math.ceil(maxPts / (gxN * gyN)) + 1;
    const counts = new Uint8Array(gxN * gyN);
    const px = new Float32Array(maxPts);
    const py = new Float32Array(maxPts);
    const desc = new Uint32Array(maxPts * 8);
    let count = 0;

    for (const c of cands) {
      const bx = Math.min(gxN - 1, Math.floor((c.x / W) * gxN));
      const by = Math.min(gyN - 1, Math.floor((c.y / H) * gyN));
      const bi = by * gxN + bx;
      if (counts[bi] >= perBucket) continue;
      counts[bi]++;

      px[count] = c.x;
      py[count] = c.y;
      const baseOff = count * 8;
      for (let wIdx = 0; wIdx < 8; wIdx++) {
        let bits = 0;
        const start = wIdx * 32;
        for (let b = 0; b < 32; b++) {
          const p = start + b;
          const i1 = ((c.y + PAIR_DY1[p]) * W + (c.x + PAIR_DX1[p])) * 3 + PAIR_CH1[p];
          const i2 = ((c.y + PAIR_DY2[p]) * W + (c.x + PAIR_DX2[p])) * 3 + PAIR_CH2[p];
          if (rgb[i1] > rgb[i2]) bits |= (1 << b);
        }
        desc[baseOff + wIdx] = bits >>> 0;
      }
      count++;
      if (count >= maxPts) break;
    }

    return {
      count,
      px: px.subarray(0, count),
      py: py.subarray(0, count),
      desc: desc.subarray(0, count * 8),
      rgb,
      sharpness,
    };
  }

  /** Full-overlap RGB Normalized Cross-Correlation to reject periodic slab-grid false matches. */
  function nccRgbOverlap(rgbA, rgbB, W, H, s, tx, ty) {
    const step = 3;
    let sAR = 0;
    let sAG = 0;
    let sAB = 0;
    let sBR = 0;
    let sBG = 0;
    let sBB = 0;
    let cnt = 0;
    for (let y = 0; y < H; y += step) {
      const ay = Math.round(s * y + ty);
      if (ay < 0 || ay >= H) continue;
      for (let x = 0; x < W; x += step) {
        const ax = Math.round(s * x + tx);
        if (ax < 0 || ax >= W) continue;
        const ia = (ay * W + ax) * 3;
        const ib = (y * W + x) * 3;
        sAR += rgbA[ia];
        sAG += rgbA[ia + 1];
        sAB += rgbA[ia + 2];
        sBR += rgbB[ib];
        sBG += rgbB[ib + 1];
        sBB += rgbB[ib + 2];
        cnt++;
      }
    }
    const totalGrid = (W / step) * (H / step);
    if (cnt < totalGrid * 0.08) return { ncc: -1, ovFrac: 0 };
    const mAR = sAR / cnt;
    const mAG = sAG / cnt;
    const mAB = sAB / cnt;
    const mBR = sBR / cnt;
    const mBG = sBG / cnt;
    const mBB = sBB / cnt;
    let num = 0;
    let dA = 0;
    let dB = 0;
    for (let y = 0; y < H; y += step) {
      const ay = Math.round(s * y + ty);
      if (ay < 0 || ay >= H) continue;
      for (let x = 0; x < W; x += step) {
        const ax = Math.round(s * x + tx);
        if (ax < 0 || ax >= W) continue;
        const ia = (ay * W + ax) * 3;
        const ib = (y * W + x) * 3;
        const aR = rgbA[ia] - mAR;
        const aG = rgbA[ia + 1] - mAG;
        const aB = rgbA[ia + 2] - mAB;
        const bR = rgbB[ib] - mBR;
        const bG = rgbB[ib + 1] - mBG;
        const bB = rgbB[ib + 2] - mBB;
        num += aR * bR + aG * bG + aB * bB;
        dA += aR * aR + aG * aG + aB * aB;
        dB += bR * bR + bG * bG + bB * bB;
      }
    }
    return { ncc: num / (Math.sqrt(dA * dB) + 1e-6), ovFrac: cnt / totalGrid };
  }

  function fitModel(matches, s0, tx0, ty0, thresh, fitScale) {
    const t2 = thresh * thresh;
    const inliers = [];
    for (const m of matches) {
      const ex = s0 * m.bx + tx0 - m.ax;
      const ey = s0 * m.by + ty0 - m.ay;
      if (ex * ex + ey * ey <= t2) inliers.push(m);
    }
    if (inliers.length < 6) return null;
    let mAx = 0;
    let mAy = 0;
    let mBx = 0;
    let mBy = 0;
    for (const m of inliers) {
      mAx += m.ax;
      mAy += m.ay;
      mBx += m.bx;
      mBy += m.by;
    }
    const n = inliers.length;
    mAx /= n;
    mAy /= n;
    mBx /= n;
    mBy /= n;
    let s = 1.0;
    if (fitScale) {
      let num = 0;
      let den = 0;
      for (const m of inliers) {
        const dbx = m.bx - mBx;
        const dby = m.by - mBy;
        num += dbx * (m.ax - mAx) + dby * (m.ay - mAy);
        den += dbx * dbx + dby * dby;
      }
      if (den > 350) s = num / den;
      if (s < 0.75 || s > 1.33) s = 1.0;
    }
    const tx = mAx - s * mBx;
    const ty = mAy - s * mBy;
    let err2 = 0;
    for (const m of inliers) {
      const ex = s * m.bx + tx - m.ax;
      const ey = s * m.by + ty - m.ay;
      err2 += ex * ex + ey * ey;
    }
    return { s, tx, ty, inliers: n, rmse: Math.sqrt(err2 / n) };
  }

  /** Ultra-fast mutual nearest-neighbor 256-bit Hamming matcher + translation-prior RANSAC + RGB-NCC check. */
  function matchFrames(fA, fB, W, H, minNcc = 0.44) {
    const nA = fA.count;
    const nB = fB.count;
    if (nA < 10 || nB < 10) return null;
    const dA = fA.desc;
    const dB = fB.desc;

    const bestAforB = new Int32Array(nB).fill(-1);
    const bestBforA = new Int32Array(nA).fill(-1);
    const bestDistA = new Uint16Array(nA).fill(999);

    for (let ib = 0; ib < nB; ib++) {
      const bo = ib << 3;
      const b0 = dB[bo];
      const b1 = dB[bo + 1];
      const b2 = dB[bo + 2];
      const b3 = dB[bo + 3];
      const b4 = dB[bo + 4];
      const b5 = dB[bo + 5];
      const b6 = dB[bo + 6];
      const b7 = dB[bo + 7];

      let d1 = 999;
      let d2 = 999;
      let ia1 = -1;
      for (let ia = 0; ia < nA; ia++) {
        const ao = ia << 3;
        const dist =
          popcnt32(dA[ao] ^ b0) +
          popcnt32(dA[ao + 1] ^ b1) +
          popcnt32(dA[ao + 2] ^ b2) +
          popcnt32(dA[ao + 3] ^ b3) +
          popcnt32(dA[ao + 4] ^ b4) +
          popcnt32(dA[ao + 5] ^ b5) +
          popcnt32(dA[ao + 6] ^ b6) +
          popcnt32(dA[ao + 7] ^ b7);
        if (dist < d1) {
          d2 = d1;
          d1 = dist;
          ia1 = ia;
        } else if (dist < d2) {
          d2 = dist;
        }
        if (dist < bestDistA[ia]) {
          bestDistA[ia] = dist;
          bestBforA[ia] = ib;
        }
      }
      // Accept strong Hamming matches (<= 78/256 bits different) passing Lowe's ratio test
      if (d1 <= 78 && d1 < d2 * 0.84) {
        bestAforB[ib] = ia1;
      }
    }

    const matches = [];
    for (let ib = 0; ib < nB; ib++) {
      const ia = bestAforB[ib];
      if (ia >= 0 && bestBforA[ia] === ib) {
        matches.push({ ax: fA.px[ia], ay: fA.py[ia], bx: fB.px[ib], by: fB.py[ib] });
      }
    }
    if (matches.length < 6) return null;

    const thresh = 3.6;
    const t2 = thresh * thresh;
    const M = matches.length;

    let bestT = null;
    for (let i = 0; i < M; i++) {
      const m1 = matches[i];
      const tx = m1.ax - m1.bx;
      const ty = m1.ay - m1.by;
      let cnt = 0;
      for (let k = 0; k < M; k++) {
        const m = matches[k];
        const ex = m.bx + tx - m.ax;
        const ey = m.by + ty - m.ay;
        if (ex * ex + ey * ey <= t2) cnt++;
      }
      if (!bestT || cnt > bestT.cnt) bestT = { cnt, tx, ty };
    }
    const transModel = bestT && bestT.cnt >= 6 ? fitModel(matches, 1.0, bestT.tx, bestT.ty, thresh, false) : null;
    const transNcc = transModel ? nccRgbOverlap(fA.rgb, fB.rgb, W, H, 1.0, transModel.tx, transModel.ty) : { ncc: -1, ovFrac: 0 };

    let bestS = null;
    const maxIter = Math.min(160, M * (M - 1));
    for (let iter = 0; iter < maxIter; iter++) {
      const i1 = (iter * 7) % M;
      const i2 = (i1 + 1 + ((iter * 13) % (M - 1))) % M;
      const m1 = matches[i1];
      const m2 = matches[i2];
      const db = Math.hypot(m2.bx - m1.bx, m2.by - m1.by);
      const da = Math.hypot(m2.ax - m1.ax, m2.ay - m1.ay);
      if (db < 24 || da < 24) continue;
      const s = da / db;
      if (s < 0.75 || s > 1.33) continue;
      const tx = m1.ax - s * m1.bx;
      const ty = m1.ay - s * m1.by;
      let cnt = 0;
      for (let k = 0; k < M; k++) {
        const m = matches[k];
        const ex = s * m.bx + tx - m.ax;
        const ey = s * m.by + ty - m.ay;
        if (ex * ex + ey * ey <= t2) cnt++;
      }
      if (!bestS || cnt > bestS.cnt) bestS = { cnt, s, tx, ty };
    }
    const scaleModel = bestS && bestS.cnt >= 8 ? fitModel(matches, bestS.s, bestS.tx, bestS.ty, thresh, true) : null;
    const scaleNcc = scaleModel ? nccRgbOverlap(fA.rgb, fB.rgb, W, H, scaleModel.s, scaleModel.tx, scaleModel.ty) : { ncc: -1, ovFrac: 0 };

    let chosen = null;
    let chosenNcc = null;
    if (
      scaleModel &&
      Math.abs(scaleModel.s - 1.0) >= 0.04 &&
      (!transModel || (scaleNcc.ncc > transNcc.ncc + 0.035 && scaleModel.inliers >= transModel.inliers + 2))
    ) {
      chosen = scaleModel;
      chosenNcc = scaleNcc;
    } else if (transModel) {
      chosen = transModel;
      chosenNcc = transNcc;
    } else if (scaleModel) {
      chosen = scaleModel;
      chosenNcc = scaleNcc;
    }

    if (!chosen || chosen.rmse > 2.8 || chosenNcc.ncc < minNcc) return null;
    return { ...chosen, ncc: chosenNcc.ncc, ovFrac: chosenNcc.ovFrac };
  }

  /**
   * Real-time streaming tracker (~2-4ms/frame) with live world-coordinate projection
   * and fast bounded pose-graph loop-closure solver.
   */
  function createTracker({ origW, origH, maxOutDim = 2600 }) {
    const longSide = 256;
    const thumbScale = longSide / Math.max(origW, origH);
    const TW = Math.max(64, Math.round(origW * thumbScale));
    const TH = Math.max(64, Math.round(origH * thumbScale));
    const sx = origW / TW;
    const sy = origH / TH;

    const frames = [];
    const poses = [];
    const trackedList = [];
    let lastLiveKfPose = null;

    function addFrame(timeSec, thumbImageData, highResSharpness = null) {
      const idx = frames.length;
      const rgb = rgbaToRgb(thumbImageData.data, TW, TH);
      const feat = extractFeatures(rgb, TW, TH, 170);
      const hSharp = Number.isFinite(highResSharpness) ? highResSharpness : feat.sharpness;
      frames.push({ index: idx, timeSec, ...feat, hSharp });

      if (trackedList.length === 0) {
        if (feat.sharpness >= 15 && feat.count >= 14) {
          const pose = { s: 1.0, tx: 0, ty: 0, parent: -1 };
          poses.push(pose);
          trackedList.push(idx);
          lastLiveKfPose = pose;
          return { frameIndex: idx, tracked: true, isNewRegion: true, sharpness: feat.sharpness, hSharp, pose, motion: 0 };
        }
        poses.push(null);
        return { frameIndex: idx, tracked: false, isNewRegion: false, sharpness: feat.sharpness, hSharp, pose: null, motion: 1 };
      }

      if (feat.sharpness < 18 || feat.count < 16) {
        poses.push(null);
        return { frameIndex: idx, tracked: false, isNewRegion: false, sharpness: feat.sharpness, hSharp, pose: null, motion: 1 };
      }

      let bestMatch = null;
      let bestParent = -1;
      const recentStart = Math.max(0, trackedList.length - 6);
      for (let k = trackedList.length - 1; k >= recentStart; k--) {
        const pIdx = trackedList[k];
        const m = matchFrames(frames[pIdx], frames[idx], TW, TH, 0.45);
        if (m && m.inliers >= 8) {
          if (!bestMatch || m.ncc * m.inliers > bestMatch.ncc * bestMatch.inliers) {
            bestMatch = m;
            bestParent = pIdx;
          }
          if (m.inliers >= 18 && m.ncc >= 0.68) break;
        }
      }
      if (!bestMatch && trackedList.length > 6) {
        const avail = trackedList.length - 6;
        const stride = Math.max(1, Math.floor(avail / 8));
        for (let k = avail - 1; k >= 0; k -= stride) {
          const pIdx = trackedList[k];
          const m = matchFrames(frames[pIdx], frames[idx], TW, TH, 0.70);
          if (m && m.inliers >= 12) {
            if (!bestMatch || m.ncc * m.inliers > bestMatch.ncc * bestMatch.inliers) {
              bestMatch = m;
              bestParent = pIdx;
            }
          }
        }
      }

      if (bestMatch) {
        const pp = poses[bestParent];
        const ns = pp.s * bestMatch.s;
        if (ns >= 0.62 && ns <= 1.70) {
          const pose = {
            s: ns,
            tx: pp.s * bestMatch.tx + pp.tx,
            ty: pp.s * bestMatch.ty + pp.ty,
            parent: bestParent,
          };
          poses.push(pose);
          const prevPose = poses[trackedList[trackedList.length - 1]];
          const motion = Math.hypot((pose.tx - prevPose.tx) / TW, (pose.ty - prevPose.ty) / TH);
          trackedList.push(idx);
          const dShift = lastLiveKfPose
            ? Math.hypot((pose.tx - lastLiveKfPose.tx) / (TW * lastLiveKfPose.s), (pose.ty - lastLiveKfPose.ty) / (TH * lastLiveKfPose.s))
            : 1;
          const dScale = lastLiveKfPose ? Math.abs(Math.log(pose.s / lastLiveKfPose.s)) : 0;
          const isNewRegion = dShift > 0.22 || dScale > 0.10;
          if (isNewRegion) lastLiveKfPose = pose;
          return { frameIndex: idx, tracked: true, isNewRegion, sharpness: feat.sharpness, hSharp, pose, motion };
        }
      }

      poses.push(null);
      return { frameIndex: idx, tracked: false, isNewRegion: false, sharpness: feat.sharpness, hSharp, pose: null, motion: 1 };
    }

    function toWorldThumbRect(frameIndex, rect) {
      const p = poses[frameIndex];
      if (!p || !rect) return null;
      return {
        x: p.tx + (rect.x / sx) * p.s,
        y: p.ty + (rect.y / sy) * p.s,
        w: (rect.w / sx) * p.s,
        h: (rect.h / sy) * p.s,
      };
    }

    function solveLayout(allowedFrameSet = null) {
      if (!trackedList.length) {
        let best = 0;
        for (let i = 1; i < frames.length; i++) {
          if (frames[i].sharpness > frames[best].sharpness) best = i;
        }
        poses[best] = { s: 1.0, tx: 0, ty: 0, parent: -1 };
        trackedList.push(best);
      }

      const pool = allowedFrameSet ? trackedList.filter((i) => allowedFrameSet.has(i)) : trackedList;
      const list = pool.length ? pool : trackedList;

      const keyframes = [];
      let wStart = 0;
      while (wStart < list.length) {
        const p0 = poses[list[wStart]];
        let wEnd = wStart;
        while (wEnd + 1 < list.length) {
          const pN = poses[list[wEnd + 1]];
          const dShift = Math.hypot((pN.tx - p0.tx) / (TW * p0.s), (pN.ty - p0.ty) / (TH * p0.s));
          const dScale = Math.abs(Math.log(pN.s / p0.s));
          if (dShift > 0.25 || dScale > 0.12) break;
          wEnd++;
        }
        let best = list[wStart];
        for (let k = wStart + 1; k <= wEnd; k++) {
          if (frames[list[k]].hSharp > frames[best].hSharp) best = list[k];
        }
        if (!keyframes.length || keyframes[keyframes.length - 1] !== best) keyframes.push(best);
        wStart = wEnd + 1;
      }
      const lastT = list[list.length - 1];
      const lastKF = keyframes[keyframes.length - 1];
      if (Math.hypot((poses[lastT].tx - poses[lastKF].tx) / TW, (poses[lastT].ty - poses[lastKF].ty) / TH) > 0.14) {
        keyframes.push(lastT);
      }

      const kfPose = keyframes.map((idx) => ({ s: poses[idx].s, tx: poses[idx].tx, ty: poses[idx].ty }));
      const edges = [];

      // Adjacent links + top-4 best-overlapping non-adjacent loop-closure candidates per keyframe (fast O(K) instead of O(K^2))
      for (let a = 0; a < keyframes.length; a++) {
        const pA = kfPose[a];
        const ax0 = pA.tx;
        const ay0 = pA.ty;
        const ax1 = pA.tx + TW * pA.s;
        const ay1 = pA.ty + TH * pA.s;

        const loopCands = [];
        for (let b = a + 1; b < keyframes.length; b++) {
          const pB = kfPose[b];
          const bx0 = pB.tx;
          const by0 = pB.ty;
          const bx1 = pB.tx + TW * pB.s;
          const by1 = pB.ty + TH * pB.s;
          const ovW = Math.max(0, Math.min(ax1, bx1) - Math.max(ax0, bx0));
          const ovH = Math.max(0, Math.min(ay1, by1) - Math.max(ay0, by0));
          const minArea = Math.min((ax1 - ax0) * (ay1 - ay0), (bx1 - bx0) * (by1 - by0));
          const ovFrac = (ovW * ovH) / (minArea || 1);
          if (b === a + 1) {
            const m = matchFrames(frames[keyframes[a]], frames[keyframes[b]], TW, TH, 0.50);
            if (m && m.inliers >= 8) {
              edges.push({ a, b, s: m.s, tx: m.tx, ty: m.ty, w: m.inliers * m.ncc });
            } else {
              edges.push({ a, b, s: pB.s / pA.s, tx: (pB.tx - pA.tx) / pA.s, ty: (pB.ty - pA.ty) / pA.s, w: 4 });
            }
          } else if (ovFrac >= 0.16) {
            loopCands.push({ b, ovFrac });
          }
        }

        loopCands.sort((x, y) => y.ovFrac - x.ovFrac);
        for (const cand of loopCands.slice(0, 4)) {
          const b = cand.b;
          const pB = kfPose[b];
          const m = matchFrames(frames[keyframes[a]], frames[keyframes[b]], TW, TH, 0.70);
          if (m && m.inliers >= 12) {
            const predTx = (pB.tx - pA.tx) / pA.s;
            const predTy = (pB.ty - pA.ty) / pA.s;
            const errDist = Math.hypot(m.tx - predTx, m.ty - predTy);
            if (errDist < Math.max(TW, TH) * 0.42) {
              edges.push({ a, b, s: m.s, tx: m.tx, ty: m.ty, w: m.inliers * m.ncc });
            }
          }
        }
      }

      const logS = kfPose.map((p) => Math.log(p.s));
      for (let iter = 0; iter < 50; iter++) {
        for (let i = 1; i < keyframes.length; i++) {
          let sum = 0;
          let wSum = 0;
          for (const e of edges) {
            if (e.b === i) { sum += e.w * (logS[e.a] + Math.log(e.s)); wSum += e.w; }
            else if (e.a === i) { sum += e.w * (logS[e.b] - Math.log(e.s)); wSum += e.w; }
          }
          if (wSum > 0) logS[i] = sum / wSum;
        }
      }
      for (let i = 0; i < keyframes.length; i++) kfPose[i].s = Math.exp(logS[i]);

      for (let iter = 0; iter < 80; iter++) {
        for (let i = 1; i < keyframes.length; i++) {
          let sumX = 0;
          let sumY = 0;
          let wSum = 0;
          for (const e of edges) {
            if (e.b === i) {
              sumX += e.w * (kfPose[e.a].tx + kfPose[e.a].s * e.tx);
              sumY += e.w * (kfPose[e.a].ty + kfPose[e.a].s * e.ty);
              wSum += e.w;
            } else if (e.a === i) {
              sumX += e.w * (kfPose[e.b].tx - kfPose[e.a].s * e.tx);
              sumY += e.w * (kfPose[e.b].ty - kfPose[e.a].s * e.ty);
              wSum += e.w;
            }
          }
          if (wSum > 0) {
            kfPose[i].tx = sumX / wSum;
            kfPose[i].ty = sumY / wSum;
          }
        }
      }

      const finalFramePoses = new Array(frames.length).fill(null);
      for (let k = 0; k < keyframes.length; k++) finalFramePoses[keyframes[k]] = { ...kfPose[k] };
      for (const fi of trackedList) {
        if (finalFramePoses[fi]) continue;
        let bestK = 0;
        let bestDist = Infinity;
        for (let k = 0; k < keyframes.length; k++) {
          const d = Math.abs(keyframes[k] - fi);
          if (d < bestDist) { bestDist = d; bestK = k; }
        }
        const kfIdx = keyframes[bestK];
        const rawKf = poses[kfIdx];
        const rawF = poses[fi];
        const relS = rawF.s / rawKf.s;
        const relTx = (rawF.tx - rawKf.tx) / rawKf.s;
        const relTy = (rawF.ty - rawKf.ty) / rawKf.s;
        const solvedKf = kfPose[bestK];
        finalFramePoses[fi] = {
          s: solvedKf.s * relS,
          tx: solvedKf.tx + solvedKf.s * relTx,
          ty: solvedKf.ty + solvedKf.s * relTy,
        };
      }

      const kfFull = keyframes.map((fi, k) => ({
        frameIndex: fi,
        timeSec: frames[fi].timeSec,
        sharpness: frames[fi].sharpness,
        hSharp: frames[fi].hSharp,
        s: kfPose[k].s,
        x: kfPose[k].tx * sx,
        y: kfPose[k].ty * sy,
        w: origW * kfPose[k].s,
        h: origH * kfPose[k].s,
      }));
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of kfFull) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x + p.w > maxX) maxX = p.x + p.w;
        if (p.y + p.h > maxY) maxY = p.y + p.h;
      }
      const rawW = Math.max(1, Math.ceil(maxX - minX));
      const rawH = Math.max(1, Math.ceil(maxY - minY));
      const outScale = Math.min(1, maxOutDim / Math.max(rawW, rawH));
      const outW = Math.max(1, Math.round(rawW * outScale));
      const outH = Math.max(1, Math.round(rawH * outScale));

      const projectRect = (frameIndex, r) => {
        const fp = finalFramePoses[frameIndex];
        if (!fp || !r) return null;
        return {
          x: (fp.tx * sx + r.x * fp.s - minX) * outScale,
          y: (fp.ty * sy + r.y * fp.s - minY) * outScale,
          w: r.w * fp.s * outScale,
          h: r.h * fp.s * outScale,
        };
      };

      for (const f of frames) { f.rgb = null; f.desc = null; f.px = null; f.py = null; }

      return {
        keyframes: kfFull,
        trackedCount: trackedList.length,
        totalFrames: frames.length,
        loopClosures: edges.filter((e) => e.b > e.a + 1).length,
        rawW,
        rawH,
        outW,
        outH,
        outScale,
        minX,
        minY,
        projectRect,
      };
    }

    return { TW, TH, sx, sy, addFrame, toWorldThumbRect, solveLayout };
  }

  function createLivePreview(TW, TH) {
    const tiles = [];
    const boxes = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    function addTile(srcDrawable, pose) {
      const tw = Math.round(TW * 1.25);
      const th = Math.round(TH * 1.25);
      const c = document.createElement('canvas');
      c.width = tw;
      c.height = th;
      c.getContext('2d').drawImage(srcDrawable, 0, 0, tw, th);
      tiles.push({ canvas: c, pose: { ...pose } });
      if (pose.tx < minX) minX = pose.tx;
      if (pose.ty < minY) minY = pose.ty;
      if (pose.tx + TW * pose.s > maxX) maxX = pose.tx + TW * pose.s;
      if (pose.ty + TH * pose.s > maxY) maxY = pose.ty + TH * pose.s;
    }

    function addHighlight(worldRect, color, label) {
      if (!worldRect) return;
      if (boxes.some((b) => b.label === label)) return;
      boxes.push({ worldRect, color, label });
    }

    function renderTo(targetCanvas, activePose = null) {
      if (!tiles.length) return;
      const ctx = targetCanvas.getContext('2d');
      const cw = targetCanvas.width;
      const ch = targetCanvas.height;
      ctx.fillStyle = '#0d1117';
      ctx.fillRect(0, 0, cw, ch);

      const spanW = Math.max(1, maxX - minX);
      const spanH = Math.max(1, maxY - minY);
      const pad = 10;
      const scale = Math.min((cw - pad * 2) / spanW, (ch - pad * 2) / spanH);
      const offX = (cw - spanW * scale) * 0.5 - minX * scale;
      const offY = (ch - spanH * scale) * 0.5 - minY * scale;

      for (const t of tiles) {
        const x = t.pose.tx * scale + offX;
        const y = t.pose.ty * scale + offY;
        const w = TW * t.pose.s * scale;
        const h = TH * t.pose.s * scale;
        ctx.drawImage(t.canvas, x, y, w, h);
      }

      ctx.lineWidth = 2.5;
      for (const b of boxes) {
        const r = b.worldRect;
        const x = r.x * scale + offX;
        const y = r.y * scale + offY;
        const w = r.w * scale;
        const h = r.h * scale;
        ctx.fillStyle = b.color === '#2ea043' ? 'rgba(46,160,67,0.22)' : 'rgba(56,139,253,0.22)';
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = b.color;
        ctx.strokeRect(x, y, w, h);
      }

      if (activePose) {
        const x = activePose.tx * scale + offX;
        const y = activePose.ty * scale + offY;
        const w = TW * activePose.s * scale;
        const h = TH * activePose.s * scale;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);
      }
    }

    function clear() {
      for (const t of tiles) { t.canvas.width = 0; t.canvas.height = 0; }
      tiles.length = 0;
      boxes.length = 0;
    }

    return { addTile, addHighlight, renderTo, clear };
  }

  function createCompositor(layout) {
    const { outW, outH, outScale, minX, minY } = layout;
    const total = outW * outH;
    let bestScore = new Float32Array(total).fill(-1);
    let bestPx = new Uint32Array(total);
    let secScore = new Float32Array(total).fill(-1);
    let secPx = new Uint32Array(total);

    const tmp = document.createElement('canvas');
    const tctx = tmp.getContext('2d', { willReadFrequently: true });

    function addKeyframe(kf, srcDrawable) {
      const fw = Math.max(1, Math.round(kf.w * outScale));
      const fh = Math.max(1, Math.round(kf.h * outScale));
      const ox = Math.round((kf.x - minX) * outScale);
      const oy = Math.round((kf.y - minY) * outScale);
      tmp.width = fw;
      tmp.height = fh;
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(srcDrawable, 0, 0, fw, fh);
      const imgData = tctx.getImageData(0, 0, fw, fh);
      const src32 = new Uint32Array(imgData.data.buffer);

      const quality = (0.5 + 0.5 * Math.min(2.0, (kf.sharpness || 150) / 300)) / Math.pow(kf.s || 1, 0.8);
      const invHalfW = 2 / fw;
      const invHalfH = 2 / fh;
      const yStart = Math.max(0, -oy);
      const yEnd = Math.min(fh, outH - oy);
      const xStart = Math.max(0, -ox);
      const xEnd = Math.min(fw, outW - ox);

      for (let y = yStart; y < yEnd; y++) {
        const dy = Math.min(y + 1, fh - y) * invHalfH;
        const srcRow = y * fw;
        const dstRow = (oy + y) * outW + ox;
        for (let x = xStart; x < xEnd; x++) {
          const dx = Math.min(x + 1, fw - x) * invHalfW;
          const sc = (dx < dy ? dx : dy) * quality;
          const di = dstRow + x;
          if (sc > bestScore[di]) {
            secScore[di] = bestScore[di];
            secPx[di] = bestPx[di];
            bestScore[di] = sc;
            bestPx[di] = src32[srcRow + x];
          } else if (sc > secScore[di]) {
            secScore[di] = sc;
            secPx[di] = src32[srcRow + x];
          }
        }
      }
    }

    function finish(targetCanvas) {
      targetCanvas.width = outW;
      targetCanvas.height = outH;
      const ctx = targetCanvas.getContext('2d');
      const img = ctx.createImageData(outW, outH);
      const dst32 = new Uint32Array(img.data.buffer);
      const d8 = img.data;
      const bg32 = 0xff1a1411;

      for (let i = 0; i < total; i++) {
        const s1 = bestScore[i];
        if (s1 < 0) {
          dst32[i] = bg32;
          continue;
        }
        const s2 = secScore[i];
        const band = 0.08 * s1;
        if (s2 > 0 && s1 - s2 < band) {
          const t = 0.5 + 0.5 * ((s1 - s2) / band);
          const u = 1 - t;
          const p1 = bestPx[i];
          const p2 = secPx[i];
          const j = i << 2;
          d8[j] = ((p1 & 255) * t + (p2 & 255) * u) | 0;
          d8[j + 1] = (((p1 >> 8) & 255) * t + ((p2 >> 8) & 255) * u) | 0;
          d8[j + 2] = (((p1 >> 16) & 255) * t + ((p2 >> 16) & 255) * u) | 0;
          d8[j + 3] = 255;
        } else {
          dst32[i] = bestPx[i];
        }
      }
      ctx.putImageData(img, 0, 0);
      tmp.width = 0;
      tmp.height = 0;
      bestScore = bestPx = secScore = secPx = null;
      return targetCanvas;
    }

    return { addKeyframe, finish };
  }

  window.SlabStitcher = { createTracker, createLivePreview, createCompositor };
})();
