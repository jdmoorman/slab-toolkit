// ---------------------------------------------------------------------------
// Pure-JS Front + Back Centering Analyzer (v12_clean / v11_final — zero deps)
// ---------------------------------------------------------------------------
export const CenteringEngine = (() => {
  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }
  
  function median(arr) {
    if (!arr.length) return 0;
    const s = Float64Array.from(arr).sort();
    const mid = s.length >> 1;
    return s.length & 1 ? s[mid] : 0.5 * (s[mid - 1] + s[mid]);
  }
  
  function quantile(arr, q) {
    if (!arr.length) return 0;
    const s = Float64Array.from(arr).sort();
    const pos = clamp(q, 0, 1) * (s.length - 1);
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return lo === hi ? s[lo] : s[lo] + (s[hi] - s[lo]) * (pos - lo);
  }
  
  // Perceptual weighted RGB distance (fast, zero-alloc)
  function rgbDist(r1, g1, b1, r2, g2, b2) {
    const dr = r1 - r2;
    const dg = g1 - g2;
    const db = b1 - b2;
    return Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db) * 1.732;
  }
  
  function luma(r, g, b) {
    return 0.299 * r + 0.587 * g + 0.114 * b;
  }
  
  // Sample averaged RGB over a small perpendicular strip (reduces JPEG/holo noise)
  function sampleStripRGB(data, W, H, x, y, alongX, halfSpan = 2) {
    let r = 0, g = 0, b = 0, n = 0;
    if (alongX) {
      const xi = clamp(Math.round(x), 0, W - 1);
      const y0 = clamp(Math.round(y) - halfSpan, 0, H - 1);
      const y1 = clamp(Math.round(y) + halfSpan, 0, H - 1);
      for (let yy = y0; yy <= y1; yy++) {
        const i = (yy * W + xi) * 4;
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
      }
    } else {
      const yi = clamp(Math.round(y), 0, H - 1);
      const x0 = clamp(Math.round(x) - halfSpan, 0, W - 1);
      const x1 = clamp(Math.round(x) + halfSpan, 0, W - 1);
      for (let xx = x0; xx <= x1; xx++) {
        const i = (yi * W + xx) * 4;
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
      }
    }
    return n ? [r / n, g / n, b / n] : [0, 0, 0];
  }
  
  // Robust line fit pos = a + b * t (Theil-Sen slope + trimmed OLS refit)
  function robustLineFit(pts, inlierTol = 2.5) {
    if (!pts.length) return null;
    if (pts.length < 3) {
      const a = median(pts.map((p) => p.pos));
      return { a, b: 0, inlierFrac: 1, mad: 0, count: pts.length, inliers: pts };
    }
    const slopes = [];
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const dt = pts[j].t - pts[i].t;
        if (Math.abs(dt) < 1e-6) continue;
        slopes.push((pts[j].pos - pts[i].pos) / dt);
      }
    }
    let b = slopes.length ? median(slopes) : 0;
    // Clamp extreme physically impossible card tilt (> 6 degrees -> |b| > 0.105)
    b = clamp(b, -0.105, 0.105);
    let a = median(pts.map((p) => p.pos - b * p.t));
    const res0 = pts.map((p) => Math.abs(p.pos - (a + b * p.t)));
    const mad0 = median(res0);
    const tol = Math.min(4.0, Math.max(inlierTol, mad0 * 2.0));
    const inliers = pts.filter((p) => Math.abs(p.pos - (a + b * p.t)) <= tol);
    if (inliers.length >= 3) {
      let mt = 0, mp = 0;
      for (const p of inliers) { mt += p.t; mp += p.pos; }
      mt /= inliers.length; mp /= inliers.length;
      let num = 0, den = 0;
      for (const p of inliers) {
        const dt = p.t - mt;
        num += dt * (p.pos - mp);
        den += dt * dt;
      }
      if (den > 1e-6) {
        b = clamp(num / den, -0.105, 0.105);
        a = mp - b * mt;
      }
    }
    const res = inliers.map((p) => Math.abs(p.pos - (a + b * p.t)));
    return {
      a,
      b,
      inlierFrac: inliers.length / pts.length,
      mad: median(res),
      count: inliers.length,
      total: pts.length,
      pts,
      at(t) { return this.a + this.b * t; },
    };
  }
  
  // Fit intercept `a` for a line `pos = a + b * t` with a fixed rigid slope `b`
  function fitLineWithFixedSlope(pts, b, inlierTol = 2.0) {
    if (!pts || !pts.length) return null;
    const rawA = pts.map((p) => p.pos - b * p.t);
    let a = median(rawA);
    const res0 = rawA.map((v) => Math.abs(v - a));
    const mad0 = median(res0);
    const tol = Math.min(4.0, Math.max(inlierTol, mad0 * 2.0));
    const inliers = pts.filter((p) => Math.abs((p.pos - b * p.t) - a) <= tol);
    if (inliers.length >= 3) {
      let sum = 0;
      for (const p of inliers) sum += p.pos - b * p.t;
      a = sum / inliers.length;
    }
    const res = inliers.map((p) => Math.abs((p.pos - b * p.t) - a));
    return {
      a,
      b,
      inlierFrac: inliers.length / pts.length,
      mad: median(res),
      count: inliers.length,
      total: pts.length,
      pts,
      at(t) { return this.a + this.b * t; },
    };
  }
  
  // Estimate a single shared rigid-rectangle clockwise rotation angle theta (rad ≈ tan(theta))
  // from L/R/T/B line fits: L/R have slope -theta, T/B have slope +theta.
  function solveRigidCardAngle(fitsMap) {
    const samples = [];
    for (const side of ["L", "R", "T", "B"]) {
      const f = fitsMap[side];
      if (!f || f.count < 6) continue;
      const isLR = side === "L" || side === "R";
      const theta = isLR ? -f.b : f.b;
      const w = (isLR ? 1.35 : 1.0) * f.inlierFrac * (f.count / Math.max(f.total || 25, 1)) / (f.mad + 0.35);
      samples.push({ theta, w });
    }
    if (!samples.length) return 0;
    samples.sort((a, b) => a.theta - b.theta);
    const totalW = samples.reduce((s, x) => s + x.w, 0);
    let acc = 0;
    let med = samples[0].theta;
    for (const s of samples) {
      acc += s.w;
      if (acc >= totalW * 0.5) { med = s.theta; break; }
    }
    // Weighted average of sides agreeing within 0.006 rad (~0.35 deg) of weighted median
    let num = 0, den = 0;
    for (const s of samples) {
      if (Math.abs(s.theta - med) <= 0.006) {
        num += s.theta * s.w;
        den += s.w;
      }
    }
    return clamp(den > 0 ? num / den : med, -0.085, 0.085);
  }
  
  // Runaway-free initial skew estimator for one side:
  // Computes the median RGB profile of the first third and last third of slices along the side,
  // finds the outer edge peak near kCenter (+-22px) in each third, and returns the exact linear slope dk/dt.
  // Works cleanly up to +-3.5 deg tilt with ZERO feedback runaway!
  function estimateSideInitialSlope(profs, fracs, slab, isLR, kCenter, findMedEdgeFn) {
    const n = profs.length;
    const third = Math.max(4, Math.floor(n / 3));
    const subMed = (sliceProfs) => {
      const steps = sliceProfs[0].steps;
      const R = new Float64Array(steps), G = new Float64Array(steps), B = new Float64Array(steps);
      for (let k = 0; k < steps; k++) {
        R[k] = median(sliceProfs.map((p) => p.R[k]));
        G[k] = median(sliceProfs.map((p) => p.G[k]));
        B[k] = median(sliceProfs.map((p) => p.B[k]));
      }
      return { coords: sliceProfs[0].coords, R, G, B, dir: sliceProfs[0].dir, steps };
    };
    const pStart = subMed(profs.slice(0, third));
    const pEnd = subMed(profs.slice(n - third));
    const kStart = findMedEdgeFn(pStart, kCenter);
    const kEnd = findMedEdgeFn(pEnd, kCenter);
    if (kStart < 0 || kEnd < 0) return null;
    const getT = (i) => (isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i]);
    const tStart = 0.5 * (getT(0) + getT(third - 1));
    const tEnd = 0.5 * (getT(n - third) + getT(n - 1));
    const dt = tEnd - tStart;
    if (Math.abs(dt) < 40) return null;
    const posStart = pStart.coords[0] + pStart.dir * kStart;
    const posEnd = pEnd.coords[0] + pEnd.dir * kEnd;
    return { b: clamp((posEnd - posStart) / dt, -0.085, 0.085), count: 10, total: 10, inlierFrac: 1, mad: 0.8 };
  }
  
  // Find the outer bounding box of the PSA slab inside the image (handles tight/loose/white-bg scans)
  function detectSlabBox(img) {
    const { width: W, height: H, data } = img;
    // Estimate background RGB from image corners
    const bgR = [], bgG = [], bgB = [];
    const cw = Math.max(4, Math.round(W * 0.015));
    const ch = Math.max(4, Math.round(H * 0.01));
    for (const [x0, y0] of [[0, 0], [W - cw, 0], [0, H - ch], [W - cw, H - ch]]) {
      for (let y = y0; y < y0 + ch; y += 2) {
        for (let x = x0; x < x0 + cw; x += 2) {
          const i = (y * W + x) * 4;
          bgR.push(data[i]); bgG.push(data[i + 1]); bgB.push(data[i + 2]);
        }
      }
    }
    const br = median(bgR), bg = median(bgG), bb = median(bgB);
    const bgLuma = luma(br, bg, bb);
  
    // Walk inward from each edge along 9 rays across the middle 50% of the slab
    const findEdge = (side) => {
      const hits = [];
      for (let k = 0; k < 9; k++) {
        const frac = 0.28 + (0.44 * k) / 8;
        if (side === "L" || side === "R") {
          const y = Math.round(H * frac);
          const start = side === "L" ? 0 : W - 1;
          const step = side === "L" ? 1 : -1;
          const limit = Math.round(W * 0.15);
          for (let d = 0; d < limit; d++) {
            const x = start + step * d;
            const i = (y * W + x) * 4;
            if (rgbDist(data[i], data[i + 1], data[i + 2], br, bg, bb) > 22) {
              hits.push(x);
              break;
            }
          }
        } else {
          const x = Math.round(W * frac);
          const start = side === "T" ? 0 : H - 1;
          const step = side === "T" ? 1 : -1;
          const limit = Math.round(H * 0.12);
          for (let d = 0; d < limit; d++) {
            const y = start + step * d;
            const i = (y * W + x) * 4;
            if (rgbDist(data[i], data[i + 1], data[i + 2], br, bg, bb) > 22) {
              hits.push(y);
              break;
            }
          }
        }
      }
      if (hits.length < 4) {
        return side === "L" ? 0 : side === "R" ? W - 1 : side === "T" ? 0 : H - 1;
      }
      return median(hits);
    };
  
    const x0 = findEdge("L");
    const x1 = findEdge("R");
    const y0 = findEdge("T");
    const y1 = findEdge("B");
    const sw = x1 - x0;
    const sh = y1 - y0;
    // Sanity check: slab should span at least 75% of the hi-res PSA-aspect frame
    if (sw < W * 0.72 || sh < H * 0.75) {
      return { x0: 0, x1: W - 1, y0: 0, y1: H - 1, w: W, h: H, bgLuma };
    }
    return { x0, x1, y0, y1, w: sw, h: sh, bgLuma };
  }
  
  // Smooth a 1D Float64Array with a small [1,2,1]/4 kernel
  function smooth1D(arr, passes = 1) {
    let cur = Float64Array.from(arr);
    const n = cur.length;
    for (let p = 0; p < passes; p++) {
      const next = new Float64Array(n);
      next[0] = cur[0];
      next[n - 1] = cur[n - 1];
      for (let i = 1; i < n - 1; i++) {
        next[i] = 0.25 * cur[i - 1] + 0.5 * cur[i] + 0.25 * cur[i + 1];
      }
      cur = next;
    }
    return cur;
  }
  
  // Sub-pixel peak refinement around index idx of a 1D signal (parabolic fit)
  function refinePeak(sig, idx) {
    if (idx <= 0 || idx >= sig.length - 1) return idx;
    const y0 = sig[idx - 1], y1 = sig[idx], y2 = sig[idx + 1];
    const denom = 2 * (y0 - 2 * y1 + y2);
    if (Math.abs(denom) < 1e-9) return idx;
    const delta = clamp((y0 - y2) / denom, -0.5, 0.5);
    return idx + delta;
  }
  
  // Extract a 1D RGB profile along a slice normal to one of the 4 card sides
  // Returns arrays { coords, R, G, B } indexed 0..len-1 moving INWARD from outside the slab rail toward card interior.
  function extractInwardProfile(data, W, H, slab, side, fracAlong, halfSpan = 2) {
    // Normalized search intervals relative to slab box:
    // Outer card edge sits around ~0.09..0.14 from L/R, ~0.25..0.30 from T, ~0.05..0.11 from B
    // Inner border edge sits ~25..55px inward from outer card edge (~0.03..0.07 of slab W/H)
    let xStart, yStart, dx, dy, steps, alongX;
    if (side === "L") {
      xStart = Math.round(slab.x0 + slab.w * 0.06);
      yStart = Math.round(slab.y0 + slab.h * fracAlong);
      dx = 1; dy = 0;
      steps = Math.round(slab.w * 0.19); // 0.06 .. 0.25
      alongX = true;
    } else if (side === "R") {
      xStart = Math.round(slab.x1 - slab.w * 0.06);
      yStart = Math.round(slab.y0 + slab.h * fracAlong);
      dx = -1; dy = 0;
      steps = Math.round(slab.w * 0.19);
      alongX = true;
    } else if (side === "T") {
      xStart = Math.round(slab.x0 + slab.w * fracAlong);
      yStart = Math.round(slab.y0 + slab.h * 0.22);
      dx = 0; dy = 1;
      steps = Math.round(slab.h * 0.14); // 0.22 .. 0.36
      alongX = false;
    } else {
      xStart = Math.round(slab.x0 + slab.w * fracAlong);
      yStart = Math.round(slab.y1 - slab.h * 0.03);
      dx = 0; dy = -1;
      steps = Math.round(slab.h * 0.14); // 0.97 .. 0.83
      alongX = false;
    }
  
    const R = new Float64Array(steps);
    const G = new Float64Array(steps);
    const B = new Float64Array(steps);
    const coords = new Float64Array(steps);
    for (let k = 0; k < steps; k++) {
      const x = xStart + dx * k;
      const y = yStart + dy * k;
      const [r, g, b] = sampleStripRGB(data, W, H, x, y, alongX, halfSpan);
      R[k] = r; G[k] = g; B[k] = b;
      coords[k] = alongX ? x : y;
    }
    return { coords, R, G, B, dir: alongX ? dx : dy, steps };
  }
  
  // Compute the median RGB profile across the MIDDLE ~55% of slices (minimizes skew blur when tilted up to +-3 deg!)
  // while retaining all full-span slices in `profs` for outward diagonal skew tracking.
  function medianSideProfile(data, W, H, slab, side, fracs, halfSpan = 2) {
    const profs = fracs.map((f) => extractInwardProfile(data, W, H, slab, side, f, halfSpan));
    const steps = profs[0].steps;
    const i0 = Math.floor(profs.length * 0.22);
    const i1 = Math.ceil(profs.length * 0.78);
    const midProfs = profs.slice(i0, i1);
    const R = new Float64Array(steps);
    const G = new Float64Array(steps);
    const B = new Float64Array(steps);
    for (let k = 0; k < steps; k++) {
      R[k] = median(midProfs.map((p) => p.R[k]));
      G[k] = median(midProfs.map((p) => p.G[k]));
      B[k] = median(midProfs.map((p) => p.B[k]));
    }
    return { coords: profs[0].coords, R, G, B, dir: profs[0].dir, steps, profs };
  }
  
  function blueSat(r, g, b) {
    return (b - r) / Math.max(b, 25);
  }
  
  function goldSat(r, g, b) {
    return (r - b) / Math.max(r, 25);
  }
  
  // Estimate the solid border color on a Pokémon card back across all 4 sides
  function classifyBackAndBorderColor(sideMedians, slab) {
    // Scan inward from the slab rail on each median profile to find sustained chromatic pixels
    const bluePixels = [];
    const goldPixels = [];
    const allMid = [];
    for (const side of ["L", "R", "T", "B"]) {
      const m = sideMedians[side];
      const span = side === "L" || side === "R" ? slab.w : slab.h;
      const k0 = clamp(Math.round(span * 0.035), 2, m.steps - 10);
      const k1 = clamp(Math.round(span * 0.095), k0 + 4, m.steps - 4);
      for (let k = k0; k <= k1; k++) {
        const r = m.R[k], g = m.G[k], b = m.B[k];
        allMid.push([r, g, b]);
        if (blueSat(r, g, b) > 0.28 && b > 30 && luma(r, g, b) < 150) bluePixels.push([r, g, b]);
        if (goldSat(r, g, b) > 0.16 && r > 85) goldPixels.push([r, g, b]);
      }
    }
  
    let backType = "other_back";
    let borderRGB;
    if (bluePixels.length >= 20 && bluePixels.length >= goldPixels.length) {
      backType = "english_blue";
      bluePixels.sort((a, b) => luma(a[0], a[1], a[2]) - luma(b[0], b[1], b[2]));
      const darkHalf = bluePixels.slice(0, Math.max(10, Math.floor(bluePixels.length * 0.65)));
      borderRGB = [
        median(darkHalf.map((p) => p[0])),
        median(darkHalf.map((p) => p[1])),
        median(darkHalf.map((p) => p[2])),
      ];
    } else if (goldPixels.length >= 16) {
      backType = "japanese_modern";
      borderRGB = [
        median(goldPixels.map((p) => p[0])),
        median(goldPixels.map((p) => p[1])),
        median(goldPixels.map((p) => p[2])),
      ];
    } else {
      borderRGB = [
        median(allMid.map((p) => p[0])),
        median(allMid.map((p) => p[1])),
        median(allMid.map((p) => p[2])),
      ];
      if (luma(borderRGB[0], borderRGB[1], borderRGB[2]) < 75) backType = "japanese_vintage";
    }
    return { backType, borderRGB };
  }
  
  // Compute 1D directional color gradient along an inward profile
  function profileGrad(sR, sG, sB) {
    const n = sR.length;
    const g = new Float64Array(n);
    for (let k = 2; k < n - 2; k++) {
      const dr = sR[k + 1] - sR[k - 1];
      const dg = sG[k + 1] - sG[k - 1];
      const db = sB[k + 1] - sB[k - 1];
      g[k] = Math.sqrt(dr * dr + dg * dg + db * db) * 0.5;
    }
    return g;
  }
  
  // Stage 1: Locate approximate outer card edge kOutMed on the side's MEDIAN profile by walking INWARD
  // from the slab rail until hitting the FIRST sustained border band (cannot jump into interior artwork!).
  // Constrained to the physical PSA slab-well window so outer rim reflections never fool the detector.
  function findMedianBackOuterEdge(medProf, backType, spanPx, side, borderRGB) {
    const { R, G, B, steps } = medProf;
    const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
    const grad = profileGrad(sR, sG, sB);
  
    // Physical PSA slab-well bounds (profiles start at L/R=0.06, T=0.22, B=0.03)
    // Keep L/R kMin tight (0.006*spanPx) so tightly-cropped slabs (e.g. W=909 where edge sits at 0.068*slabW) aren't clipped!
    const kMin = clamp(Math.round(spanPx * (side === "B" ? 0.036 : side === "T" ? 0.022 : 0.006)), 3, steps - 25);
    const kMax = clamp(Math.round(spanPx * (side === "B" ? 0.112 : 0.105)), kMin + 8, steps - 15);
    const runLen = 10; // must stay in border color for at least 10 consecutive pixels
  
    if (backType === "english_blue") {
      // Pass 1: Collect all distinct sustained dark-blue runs inside [kMin..kMax]
      // Reject any early translucent blue plastic reflection followed by a slab gap before the real card border!
      const runs = [];
      for (let k = kMin; k <= kMax; k++) {
        let ok = true;
        let satSum = 0, rSum = 0, gSum = 0, bSum = 0;
        for (let j = 0; j < runLen && k + j < steps; j++) {
          const r = sR[k + j], g = sG[k + j], b = sB[k + j];
          const bs = blueSat(r, g, b);
          const lm = luma(r, g, b);
          // Allow up to lm=172 when clearly blue (bs>=0.28) so bright backlit retaining-bar stripes don't split the border!
          if (bs < 0.28 || b < 30 || lm > 172) { ok = false; break; }
          satSum += bs; rSum += r; gSum += g; bSum += b;
        }
        if (ok) {
          // On bottom (B), if a mildly glare-washed blue strip (bs>=0.14, lm<=168) extends 3..14px immediately outside k
          // right up to a blinding-white retaining bar (lm>=225, bs<0.06, e.g. Venusaur/Crawdaunt), walk back to its true entry!
          let kStart = k;
          let walked = 0;
          if (side === "B") {
            while (kStart > kMin && walked < 14) {
              const prev = kStart - 1;
              const pr = sR[prev], pg = sG[prev], pb = sB[prev];
              const pbs = blueSat(pr, pg, pb), plm = luma(pr, pg, pb);
              if (pbs >= 0.14 && pb >= 60 && plm <= 168) { kStart = prev; walked++; }
              else break;
            }
            if (walked >= 3) {
              let hasWhiteBar = false;
              for (let b = 1; b <= 5; b++) {
                const bi = Math.max(1, kStart - b);
                if (luma(sR[bi], sG[bi], sB[bi]) >= 225 && blueSat(sR[bi], sG[bi], sB[bi]) < 0.08) {
                  hasWhiteBar = true;
                  break;
                }
              }
              if (!hasWhiteBar) kStart = k;
            } else {
              kStart = k;
            }
          }
          let pk = kStart, bestG = -1;
          for (let j = Math.max(kMin - 2, kStart - 4); j <= Math.min(steps - 3, kStart + 2); j++) {
            if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
          }
          const kRef = refinePeak(grad, pk);
          const avgR = rSum / runLen, avgG = gSum / runLen, avgB = bSum / runLen;
          const distBorder = borderRGB ? rgbDist(avgR, avgG, avgB, borderRGB[0], borderRGB[1], borderRGB[2]) : 0;
          if (!runs.length || kRef - runs[runs.length - 1].k >= 8) {
            runs.push({ k: kRef, avgSat: satSum / runLen, distBorder, glareEntry: kStart < k });
          }
          // Advance past this continuous run; break on dark slab gaps (b<34), bright plastic highlights,
          // OR bright slab retaining-lip spikes (>runMinLum + 38 with reduced blueSat, e.g. 117565585885 bottom lip!)
          let runMinLum = 255;
          while (k <= kMax) {
            const r = sR[k], g = sG[k], b = sB[k];
            const lm = luma(r, g, b), bs = blueSat(r, g, b);
            if (lm < runMinLum) runMinLum = lm;
            if (bs < 0.24 || b < 34 || lm > 172 || (lm > 135 && bs < 0.30) || (lm > Math.max(runMinLum + 38, 76) && bs < 0.58)) break;
            k++;
          }
        }
      }
      const tryGlarePass = (searchMax) => {
        // Pass 2: Glare-tolerant fallback (washed-out or bright-glare blue border, e.g. Medicham/Zekrom/Growlithe)
        // Require a clear jump in blueSat (or drop in luma) vs preceding slab pixels so neutral white/gray plastic never matches!
        for (let k = kMin; k <= searchMax; k++) {
          let ok = true;
          let satSum = 0;
          for (let j = 0; j < runLen && k + j < steps; j++) {
            const r = sR[k + j], g = sG[k + j], b = sB[k + j];
            const bs = blueSat(r, g, b);
            if (bs < 0.14 || b < 45 || luma(r, g, b) > 225) { ok = false; break; }
            satSum += bs;
          }
          if (!ok) continue;
          // Verify preceding slab pixels were noticeably less blue OR noticeably brighter
          const preIdx = Math.max(1, k - 6);
          const preBs = blueSat(sR[preIdx], sG[preIdx], sB[preIdx]);
          const preLum = luma(sR[preIdx], sG[preIdx], sB[preIdx]);
          const curLum = luma(sR[k + 4], sG[k + 4], sB[k + 4]);
          if (satSum / runLen - preBs < 0.08 && preLum - curLum < 25) continue;
          let pk = k, bestG = -1;
          for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
            if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
          }
          return { k: refinePeak(grad, pk), glare: true };
        }
        return null;
      };
  
      if (runs.length) {
        // Pick the first run that is NOT a plastic reflection before a slab gap/lip + deeper card-colored run
        let chosen = runs[0];
        for (let i = 0; i < runs.length - 1; i++) {
          const rA = runs[i], rB = runs[i + 1];
          let hasSlabGap = false;
          for (let k = Math.round(rA.k) + 3; k < Math.round(rB.k); k++) {
            const lm = luma(sR[k], sG[k], sB[k]);
            const bs = blueSat(sR[k], sG[k], sB[k]);
            if (
              (lm < 24 && sB[k] < 42) ||
              bs < 0.18 ||
              (lm > 120 && bs < 0.32) ||
              (lm > 72 && bs < 0.55 && rB.avgSat >= rA.avgSat + 0.08)
            ) {
              hasSlabGap = true;
              break;
            }
          }
          const muchBetterBorder = rA.distBorder > 45 && rB.distBorder < rA.distBorder - 20;
          if ((hasSlabGap && rB.avgSat >= rA.avgSat - 0.05) || muchBetterBorder) {
            chosen = rB;
          } else {
            break;
          }
        }
        // If Pass 1 only found a deep interior blue past the physical slab-well edge (e.g. glare-washed border
        // with bSat ~0.22 on Growlithe/Surfing Pikachu/Celebrations Pikachu, where Pass 1 jumps to k > 0.09*spanPx),
        // check Pass 2 in the outer well first!
        const deepThresh = spanPx * 0.085;
        if (chosen.k > deepThresh) {
          const glareHit = tryGlarePass(Math.min(Math.round(chosen.k) - 15, Math.round(spanPx * 0.070)));
          if (glareHit) return glareHit;
        }
        return { k: chosen.k, glare: Boolean(chosen.glareEntry) };
      }
      return tryGlarePass(kMax);
    }
  
    if (backType === "japanese_modern") {
      // Pass 1: First sustained run of warm gold (supports darker/olive holo gold like Ancient Mew bottom border)
      for (let k = kMin; k <= kMax; k++) {
        let hits = 0;
        for (let j = 0; j < 9 && k + j < steps; j++) {
          const r = sR[k + j], g = sG[k + j], b = sB[k + j];
          if (goldSat(r, g, b) >= 0.14 && r >= 55) hits++;
        }
        if (hits >= 7 && goldSat(sR[k], sG[k], sB[k]) >= 0.12 && sR[k] >= 55) {
          let pk = k, bestG = -1;
          for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
            if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
          }
          return { k: refinePeak(grad, pk), glare: false };
        }
      }
      // Pass 2: Bright scanner-sheen champagne gold fallback (e.g. Terastal Fest Leafeon L/R where overexposure
      // drops goldSat to ~0.05..0.11 while remaining visibly warmer & brighter than the cool dark slab gap)
      for (let k = kMin; k <= kMax; k++) {
        let hits = 0;
        for (let j = 0; j < 9 && k + j < steps; j++) {
          const r = sR[k + j], g = sG[k + j], b = sB[k + j];
          if (goldSat(r, g, b) >= 0.04 && r >= 175 && r - b >= 8) hits++;
        }
        if (hits >= 7 && goldSat(sR[k], sG[k], sB[k]) >= 0.03 && sR[k] >= 170) {
          const preIdx = Math.max(1, k - 5);
          const preGs = goldSat(sR[preIdx], sG[preIdx], sB[preIdx]);
          const preLum = luma(sR[preIdx], sG[preIdx], sB[preIdx]);
          const curLum = luma(sR[k + 4], sG[k + 4], sB[k + 4]);
          if (preGs > 0.02 && curLum - preLum < 35) continue;
          let pk = k, bestG = -1;
          for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
            if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
          }
          return { k: refinePeak(grad, pk), glare: true };
        }
      }
      return null;
    }
  
    // Fallback (vintage dark navy): darkest sustained plateau after slab bright lip
    for (let k = kMin; k <= kMax; k++) {
      let ok = true;
      for (let j = 0; j < runLen && k + j < steps; j++) {
        if (luma(sR[k + j], sG[k + j], sB[k + j]) > 65) { ok = false; break; }
      }
      if (ok) {
        let pk = k, bestG = -1;
        for (let j = Math.max(kMin - 2, k - 4); j <= Math.min(steps - 3, k + 2); j++) {
          if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
        }
        return { k: refinePeak(grad, pk), glare: false };
      }
    }
    return null;
  }
  
  // Stage 1b: Locate approximate inner border edge kInMed on the side's MEDIAN profile starting from kOutMed
  function findMedianBackInnerEdge(medProf, backType, kOutMed, spanPx) {
    const { R, G, B, steps } = medProf;
    const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
    const grad = profileGrad(sR, sG, sB);
  
    const k0 = Math.round(kOutMed);
    if (backType === "japanese_modern") {
      // Symmetric R - B == 0 crossover inside [k0 + 12 .. k0 + 0.11*spanPx]
      const hi = Math.min(steps - 3, Math.round(k0 + spanPx * 0.11));
      for (let k = Math.max(3, k0 + 8); k <= hi; k++) {
        const prev = sR[k - 1] - sB[k - 1];
        const cur = sR[k] - sB[k];
        if (prev >= 0 && cur < 0) return (k - 1) + prev / (prev - cur);
      }
      return -1;
    }
  
    // Measure the flat border plateau color over [k0 + 6 .. k0 + 18] (guaranteed inside the outer border!)
    const p0 = clamp(k0 + 6, 2, steps - 5);
    const p1 = clamp(k0 + 18, p0 + 3, steps - 4);
    const locR = median(Array.from(sR.slice(p0, p1 + 1)));
    const locG = median(Array.from(sG.slice(p0, p1 + 1)));
    const locB = median(Array.from(sB.slice(p0, p1 + 1)));
    const locLum = luma(locR, locG, locB);
  
    // Inner light-blue frame always creates a positive luminance step (dark blue -> lighter blue frame)
    // Keep sMax at 0.075*spanPx (~71px on L/R) and cap stepThresh at 14 so the bright white Pokeball swirl deeper inside
    // never drowns out a thinner vintage pinstripe inner border (e.g. 2000 Gym Challenge)!
    const sMin = clamp(k0 + 15, p0 + 4, steps - 5);
    const sMax = clamp(Math.round(k0 + spanPx * 0.078), sMin + 4, steps - 4);
  
    // Positive inward luma derivative (lightening edge)
    const posDLum = new Float64Array(steps);
    for (let k = 2; k < steps - 2; k++) {
      const lPrev = luma(sR[k - 2], sG[k - 2], sB[k - 2]);
      const lNext = luma(sR[k + 2], sG[k + 2], sB[k + 2]);
      posDLum[k] = Math.max(0, lNext - lPrev);
    }
  
    // Find the FIRST strong positive luma/color step leaving the dark border plateau
    let maxStep = 0;
    for (let k = sMin; k <= sMax; k++) {
      if (posDLum[k] > maxStep) maxStep = posDLum[k];
    }
    const glareBorder = locLum > 90;
    const stepThresh = Math.min(14, Math.max(glareBorder ? 3.5 : 5.5, maxStep * 0.30));
  
    for (let k = sMin; k <= sMax; k++) {
      const k4 = Math.min(steps - 2, k + 4);
      const dRgb = rgbDist(sR[k + 2], sG[k + 2], sB[k + 2], locR, locG, locB);
      const dL2 = luma(sR[k + 2], sG[k + 2], sB[k + 2]) - locLum;
      // Handle thin dark pinstripe immediately before the inner frame (e.g. Seedot R): luma dips < locLum-4 at k-2 then rises > locLum+3 at k+4
      const pinstripeDip = !glareBorder && luma(sR[k - 2], sG[k - 2], sB[k - 2]) < locLum - 4 && luma(sR[k4], sG[k4], sB[k4]) > locLum + 3;
      if ((posDLum[k] >= stepThresh && (dL2 > (glareBorder ? 3.0 : 5) || pinstripeDip)) || (dRgb > (glareBorder ? 14 : 22) && dL2 > 3.5)) {
        let pk = k, bestG = -1;
        for (let j = Math.max(sMin, k - 2); j <= Math.min(sMax, k + 4); j++) {
          const sc = posDLum[j] + 0.5 * grad[j];
          if (sc > bestG) { bestG = sc; pk = j; }
        }
        return refinePeak(grad, pk);
      }
    }
  
    // Fallback for partial-glare sides (e.g. phone glare covering half the slices):
    // Vote across individual slices for the sharpest lightening step d in [15 .. 0.095*spanPx]
    if (medProf.profs) {
      const dMin = 15;
      const dMax = Math.min(steps - k0 - 4, Math.round(spanPx * 0.095));
      if (dMax > dMin + 4) {
        const votes = new Float64Array(dMax - dMin + 1);
        for (const p of medProf.profs) {
          const pr = smooth1D(p.R, 1), pg = smooth1D(p.G, 1), pb = smooth1D(p.B, 1);
          const pgr = profileGrad(pr, pg, pb);
          for (let d = dMin; d <= dMax; d++) {
            const k = k0 + d;
            const dL = luma(pr[k + 2], pg[k + 2], pb[k + 2]) - luma(pr[k - 2], pg[k - 2], pb[k - 2]);
            if (dL > 4 && pgr[k] > 3) {
              votes[d - dMin] += Math.min(25, dL + 0.4 * pgr[k]);
            }
          }
        }
        const sv = smooth1D(votes, 1);
        let bestDi = -1, bestV = 0;
        for (let i = 0; i < sv.length; i++) {
          if (sv[i] > bestV) { bestV = sv[i]; bestDi = i; }
        }
        if (bestDi >= 0 && bestV >= medProf.profs.length * 2.5) {
          return k0 + dMin + refinePeak(sv, bestDi);
        }
      }
    }
    return -1;
  }
  
  // Stage 2: Tight-window per-slice refinement locked around (kOutMed, kInMed)
  function findBackEdgesOnProfile(prof, backType, kOutMed, kInMed, spanPx, glare = false, win = 5, borderRGB = null) {
    const { coords, R, G, B, dir, steps } = prof;
    const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
    const grad = profileGrad(sR, sG, sB);
  
    // 1. Refine kOut asymmetrically: tight backward bound (-min(win,4)) on english_blue prevents jumping back onto plastic rim (Squirtle),
    // while japanese_modern (Ancient Mew gold) keeps full win so darker gold rims aren't clipped inward.
    const backWin = backType === "english_blue" ? Math.min(win, 4) : Math.max(win, 8);
    const inWin = Math.max(win, 8);
    const oMin = clamp(Math.round(kOutMed) - backWin, 2, steps - 12);
    const oMax = clamp(Math.round(kOutMed) + inWin, oMin + 2, steps - 8);
    let kOut = -1;
  
    if (backType === "english_blue") {
      // Scale first-pass minSat & maxLum with the card's actual dark-blue border so deep royal-blue backs (e.g. Squirtle)
      // don't stop 2px early on bright cool-gray plastic rim glow (lum ~125, bSat ~0.40), while falling back cleanly on washed-out sides!
      const borderSat = borderRGB ? blueSat(borderRGB[0], borderRGB[1], borderRGB[2]) : 0.6;
      const passes = glare
        ? [[0.14, 228]]
        : [[clamp(borderSat * 0.52, 0.26, 0.46), 174], [0.24, 174]];
      const minB = 26;
      for (const [minSat, maxLum] of passes) {
        for (let k = oMin; k <= oMax; k++) {
          let ok = true;
          for (let j = 0; j < 6 && k + j < steps; j++) {
            const r = sR[k + j], g = sG[k + j], b = sB[k + j];
            if (blueSat(r, g, b) < minSat || b < minB || luma(r, g, b) > maxLum) { ok = false; break; }
          }
          if (ok) {
            // Center on the edge right at card entry [k-2..k+1] (avoid reaching -3px out onto bright white plastic rail!)
            let pk = k, bestG = -1;
            for (let j = Math.max(2, k - 2); j <= Math.min(steps - 3, k + 1); j++) {
              if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
            }
            kOut = refinePeak(grad, pk);
            break;
          }
        }
        if (kOut >= 0) break;
      }
    } else if (backType === "japanese_modern") {
      const gMin = glare ? 0.035 : 0.12;
      const gEntry = glare ? 0.025 : 0.10;
      const rMin = glare ? 160 : 52;
      for (let k = oMin; k <= oMax; k++) {
        let hits = 0;
        for (let j = 0; j < 6 && k + j < steps; j++) {
          const r = sR[k + j], g = sG[k + j], b = sB[k + j];
          if (goldSat(r, g, b) >= gMin && r >= rMin) hits++;
        }
        if (hits >= 5 && goldSat(sR[k], sG[k], sB[k]) >= gEntry && sR[k] >= rMin) {
          let pk = k, bestG = -1;
          for (let j = Math.max(2, k - 3); j <= Math.min(steps - 3, k + 2); j++) {
            if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
          }
          kOut = refinePeak(grad, pk);
          break;
        }
      }
    } else {
      let pk = oMin, bestG = -1;
      for (let k = oMin; k <= oMax; k++) {
        if (grad[k] > bestG) { bestG = grad[k]; pk = k; }
      }
      kOut = bestG > 3 ? refinePeak(grad, pk) : -1;
    }
    if (kOut < 0) return null;
  
    // 2. Refine kIn within [kInMed - 10 .. kInMed + 10] (if kInMed >= 0; caller may pass -1 for outer-only pass!)
    if (kInMed < 0) {
      return { kOut, kIn: -1, outPos: coords[0] + dir * kOut, inPos: NaN, margin: -1 };
    }
    const iMin = clamp(Math.round(kInMed) - 10, Math.round(kOut) + 10, steps - 4);
    const iMax = clamp(Math.round(kInMed) + 10, iMin + 2, steps - 3);
    let kIn = -1;
  
    if (backType === "japanese_modern") {
      for (let k = Math.max(3, iMin); k <= iMax; k++) {
        const prev = sR[k - 1] - sB[k - 1];
        const cur = sR[k] - sB[k];
        if (prev >= 0 && cur < 0) {
          kIn = (k - 1) + prev / (prev - cur);
          break;
        }
      }
    } else {
      // Strongest positive luma jump (dark border -> light inner frame) in tight window around kInMed
      let pk = -1, bestSc = 0;
      for (let k = iMin; k <= iMax; k++) {
        const lPrev = luma(sR[k - 2], sG[k - 2], sB[k - 2]);
        const lNext = luma(sR[k + 2], sG[k + 2], sB[k + 2]);
        const dL = lNext - lPrev;
        if (dL <= 1.5) continue;
        const sc = dL + 0.4 * grad[k];
        if (sc > bestSc) { bestSc = sc; pk = k; }
      }
      if (pk >= 0 && bestSc >= 4) {
        kIn = refinePeak(grad, pk);
      }
    }
    if (kIn < 0) return null;
  
    const margin = kIn - kOut;
    if (margin < 10 || margin > spanPx * 0.11) return null;
    return {
      kOut,
      kIn,
      outPos: coords[0] + dir * kOut,
      inPos: coords[0] + dir * kIn,
      margin,
    };
  }
  
  // White-swirl-landmark inner-border detector for standard English Pokemon card backs (`english_blue`).
  // Every English back has high-contrast bright white swirl clouds touching the dark-blue margin at:
  //   - Top-right (R: y ~ 0.31..0.44, T: x ~ 0.56..0.82)
  //   - Bottom-left (L: y ~ 0.74..0.88, B: x ~ 0.18..0.44)
  // Aligning all full-span slices by the already-fitted outer edge `outFit` cancels tilt and lets these
  // +100..+180 luma white-swirl walls dominate over dark-blue-on-dark-blue middle regions (fixing Dark Alakazam,
  // Corphish, Seedot, etc.) while requiring sustained post-edge brightness (blocking thin slab-lip spikes!).
  function findEnglishBackInnerSwirl(profs, outFit, fracs, slab, isLR, spanPx, glare) {
    const dMin = 18;
    const dMax = Math.round(spanPx * (isLR ? 0.068 : 0.048)); // <=64px L/R, <=76px T/B
    const dLen = dMax - dMin + 1;
    if (dLen < 8) return null;
  
    const sliceData = [];
    for (let i = 0; i < profs.length; i++) {
      const prof = profs[i];
      const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
      const outPos = outFit.at(t);
      const kOut = (outPos - prof.coords[0]) * prof.dir;
      const k0 = Math.round(kOut);
      if (k0 < 2 || k0 + dMax + 11 >= prof.steps) continue;
      const sR = smooth1D(prof.R, 1), sG = smooth1D(prof.G, 1), sB = smooth1D(prof.B, 1);
      const grad = profileGrad(sR, sG, sB);
      const lum = new Float64Array(prof.steps);
      for (let k = 0; k < prof.steps; k++) lum[k] = luma(sR[k], sG[k], sB[k]);
  
      const b0 = k0 + 6, b1 = Math.min(prof.steps - 6, k0 + 15);
      const borderLum = median(Array.from(lum.slice(b0, b1 + 1)));
      sliceData.push({ t, outPos, kOut, sR, sG, sB, grad, lum, borderLum, dir: prof.dir, coord0: prof.coords[0] });
    }
    if (sliceData.length < 8) return null;
  
    const scores = new Float64Array(dLen);
    const preMaxDiff = glare ? 32 : 34;
    const dLMin = glare ? 7 : 11;
    const farMin = glare ? 6 : 9;
  
    for (let di = 0; di < dLen; di++) {
      const d = dMin + di;
      let sum = 0;
      for (const sd of sliceData) {
        const k = Math.round(sd.kOut + d);
        const preLum = 0.25 * (sd.lum[k - 5] + sd.lum[k - 4] + sd.lum[k - 3] + sd.lum[k - 2]);
        // Border continuity gate: must still be in the dark-blue border immediately before k (blocks jumping
        // deeper into the Pokeball swirl after already crossing the white-swirl inner margin!)
        if (preLum > sd.borderLum + preMaxDiff || sd.lum[k - 3] > sd.borderLum + preMaxDiff + 8) continue;
  
        const postLum = 0.2 * (sd.lum[k + 2] + sd.lum[k + 3] + sd.lum[k + 4] + sd.lum[k + 5] + sd.lum[k + 6]);
        const postFar = 0.2 * (sd.lum[k + 5] + sd.lum[k + 6] + sd.lum[k + 7] + sd.lum[k + 8] + sd.lum[k + 9]);
        const dL = postLum - preLum;
        if (dL < dLMin || postFar - sd.borderLum < farMin || sd.grad[k] < 3.5) continue;
  
        // Strongly weight bright white-swirl cliffs (dL >= 40) over faint dark-blue texture
        const w = Math.min(130, dL) * (dL >= 40 ? 1.8 : 0.65);
        sum += w;
      }
      scores[di] = sum;
    }
  
    const sScores = smooth1D(scores, 1);
    let bestDi = -1, bestSc = 0;
    for (let di = 0; di < dLen; di++) {
      if (sScores[di] > bestSc) { bestSc = sScores[di]; bestDi = di; }
    }
    if (bestDi < 0 || bestSc < sliceData.length * 14) return null;
  
    const dMed = dMin + refinePeak(sScores, bestDi);
  
    // Refine per-slice inner edge tightly around dMed (+-6px), only keeping slices with a clear positive step
    const inPts = [];
    const sliceDLMin = glare ? 3.0 : 5.5;
    for (const sd of sliceData) {
      const kLo = Math.max(Math.round(sd.kOut) + 12, Math.round(sd.kOut + dMed) - 6);
      const kHi = Math.min(sd.lum.length - 6, Math.round(sd.kOut + dMed) + 6);
      let pk = -1, bestG = 0;
      for (let k = kLo; k <= kHi; k++) {
        const preL = (sd.lum[k - 4] + sd.lum[k - 3] + sd.lum[k - 2]) / 3;
        const postL = (sd.lum[k + 2] + sd.lum[k + 3] + sd.lum[k + 4]) / 3;
        const dL = postL - preL;
        if (dL < sliceDLMin || sd.grad[k] < 3.5) continue;
        const sc = dL + 0.5 * sd.grad[k];
        if (sc > bestG) { bestG = sc; pk = k; }
      }
      if (pk >= 0) {
        const kIn = refinePeak(sd.grad, pk);
        inPts.push({ t: sd.t, pos: sd.coord0 + sd.dir * kIn });
      }
    }
    if (inPts.length < 6) return null;
    const inFit = robustLineFit(inPts, 2.0);
    if (!inFit || inFit.count < 6) return null;
    return { inFit, inPts, dMed };
  }
  
  function analyzeBack(img) {
    const { width: W, height: H, data } = img;
    const slab = detectSlabBox(img);
  
    // Sample 31 LR slices across [0.31..0.88] and 29 TB slices across [0.18..0.82] so we directly capture
    // BOTH bright white-swirl margin walls (top-right on R/T and bottom-left on L/B) while staying inside rounded corners!
    const nLR = 31, nTB = 29;
    const fracsLR = Array.from({ length: nLR }, (_, i) => 0.31 + (0.57 * i) / (nLR - 1));
    const fracsTB = Array.from({ length: nTB }, (_, i) => 0.18 + (0.64 * i) / (nTB - 1));
  
    const sideMedians = {
      L: medianSideProfile(data, W, H, slab, "L", fracsLR),
      R: medianSideProfile(data, W, H, slab, "R", fracsLR),
      T: medianSideProfile(data, W, H, slab, "T", fracsTB),
      B: medianSideProfile(data, W, H, slab, "B", fracsTB),
    };
  
    const { backType, borderRGB } = classifyBackAndBorderColor(sideMedians, slab);
  
    // Stage 1: Locate median outer edge on each side + runaway-free 3-band coarse skew estimate
    const medInfo = {};
    const initSlopes = {};
    for (const side of ["L", "R", "T", "B"]) {
      const isLR = side === "L" || side === "R";
      const spanPx = isLR ? slab.w : slab.h;
      const fracs = isLR ? fracsLR : fracsTB;
      const med = sideMedians[side];
      const outRes = findMedianBackOuterEdge(med, backType, spanPx, side, borderRGB);
      if (!outRes) { medInfo[side] = null; continue; }
      const kOutMed = outRes.k;
      const kInMed = backType === "english_blue" ? -1 : findMedianBackInnerEdge(med, backType, kOutMed, spanPx);
      if (backType !== "english_blue" && kInMed < 0) { medInfo[side] = null; continue; }
      medInfo[side] = { kOutMed, kInMed, marginMed: kInMed >= 0 ? kInMed - kOutMed : -1, glare: outRes.glare, spanPx, fracs, isLR };
  
      // Estimate coarse slope across first-third vs last-third sub-medians (within +-18px of kOutMed)
      initSlopes[side] = estimateSideInitialSlope(med.profs, fracs, slab, isLR, kOutMed, (subProf, kC) => {
        const r = findBackEdgesOnProfile(subProf, backType, kC, -1, spanPx, outRes.glare, 18, borderRGB);
        return r ? r.kOut : -1;
      });
    }
  
    const theta0 = solveRigidCardAngle(initSlopes);
  
    // Stage 2: Per-slice refinement — fit outer edges across all slices first, then use white-swirl-aligned
    // inner-border detection on english_blue (with fallback to median inner edge on extreme-glare sides)!
    const rawSides = {};
    for (const side of ["L", "R", "T", "B"]) {
      const info = medInfo[side];
      if (!info) { rawSides[side] = null; continue; }
      const { kOutMed, marginMed, glare, spanPx, fracs, isLR } = info;
      const med = sideMedians[side];
      const b0 = initSlopes[side] ? initSlopes[side].b : (isLR ? -theta0 : theta0);
      const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
  
      if (backType === "english_blue") {
        const outPts = [];
        for (let i = 0; i < med.profs.length; i++) {
          const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
          const kPred = kOutMed + med.dir * b0 * (t - midT);
          const hit = findBackEdgesOnProfile(med.profs[i], backType, kPred, -1, spanPx, glare, 5, borderRGB);
          if (hit) outPts.push({ t, pos: hit.outPos });
        }
        const outFit = robustLineFit(outPts, 2.0);
        if (!outFit || outFit.count < 8) { rawSides[side] = null; continue; }
  
        const swirl = findEnglishBackInnerSwirl(med.profs, outFit, fracs, slab, isLR, spanPx, glare);
        if (swirl) {
          rawSides[side] = { outFit, inFit: swirl.inFit, outPts, inPts: swirl.inPts };
          continue;
        }
        // Fallback to median inner-edge finder if white-swirl signal was washed out by heavy glare
        const kInFallback = findMedianBackInnerEdge(med, backType, kOutMed, spanPx);
        if (kInFallback < 0) { rawSides[side] = null; continue; }
        const fbMargin = kInFallback - kOutMed;
        const inPts = [];
        for (let i = 0; i < med.profs.length; i++) {
          const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
          const kPred = (outFit.at(t) - med.profs[i].coords[0]) * med.profs[i].dir;
          const hit = findBackEdgesOnProfile(med.profs[i], backType, kPred, kPred + fbMargin, spanPx, glare, 5, borderRGB);
          if (hit) inPts.push({ t, pos: hit.inPos });
        }
        const inFit = robustLineFit(inPts, 2.0);
        if (!inFit || inFit.count < 6) { rawSides[side] = null; continue; }
        rawSides[side] = { outFit, inFit, outPts, inPts };
        continue;
      }
  
      const outPts = [];
      const inPts = [];
      for (let i = 0; i < med.profs.length; i++) {
        const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
        const kPred = kOutMed + med.dir * b0 * (t - midT);
        const hit = findBackEdgesOnProfile(med.profs[i], backType, kPred, kPred + marginMed, spanPx, glare, 5, borderRGB);
        if (!hit) continue;
        outPts.push({ t, pos: hit.outPos });
        inPts.push({ t, pos: hit.inPos });
      }
      const outFit = robustLineFit(outPts, 2.0);
      const inFit = robustLineFit(inPts, 2.0);
      if (!outFit || !inFit || outFit.count < 7 || inFit.count < 7) {
        rawSides[side] = null;
        continue;
      }
      rawSides[side] = { outFit, inFit, outPts, inPts };
    }
  
    // Stage 3: Compute clean midpoint positions with internal tilt alignment, then emit axis-aligned (0° skew) lines
    const outFitMap = Object.fromEntries(["L", "R", "T", "B"].map((s) => [s, rawSides[s]?.outFit || null]));
    const thetaOut = solveRigidCardAngle(outFitMap);
  
    const sides = {};
    for (const side of ["L", "R", "T", "B"]) {
      const raw = rawSides[side];
      if (!raw) { sides[side] = null; continue; }
      const isLR = side === "L" || side === "R";
      const bRef = isLR ? -thetaOut : thetaOut;
      const outRef = fitLineWithFixedSlope(raw.outPts, bRef, 2.0);
      const inRef = fitLineWithFixedSlope(raw.inPts, bRef, 2.0);
      if (!outRef || !inRef || outRef.count < 7 || inRef.count < 6) {
        sides[side] = null;
        continue;
      }
      const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
      const outMid = outRef.at(midT);
      const inMid = inRef.at(midT);
      const outFit = { ...outRef, a: outMid, b: 0, at() { return this.a; } };
      const inFit = { ...inRef, a: inMid, b: 0, at() { return this.a; } };
      const rawMargin = Math.abs(inMid - outMid);
      sides[side] = {
        outFit,
        inFit,
        outMid,
        inMid,
        margin: rawMargin,
        slope: 0,
        inlierFrac: Math.min(outFit.inlierFrac, inFit.inlierFrac),
        mad: Math.max(outFit.mad, inFit.mad),
        hits: Math.min(outFit.count, inFit.count),
      };
    }
  
    if (!sides.L || !sides.R || !sides.T || !sides.B) {
      return { ok: false, reason: "missing_side", backType, borderRGB, slab, sides };
    }
  
    const cardW = sides.R.outMid - sides.L.outMid;
    const cardH = sides.B.outMid - sides.T.outMid;
    const aspect = cardW / cardH; // true Pokemon card = 63/88 = 0.7159
    const aspectErr = Math.abs(aspect - 63 / 88);
  
    const lrSum = sides.L.margin + sides.R.margin;
    const tbSum = sides.T.margin + sides.B.margin;
    const lrLeft = sides.L.margin / lrSum;
    const lrRight = sides.R.margin / lrSum;
    const tbTop = sides.T.margin / tbSum;
    const tbBottom = sides.B.margin / tbSum;
  
    const lrBorderFrac = lrSum / cardW; // ~0.095..0.115 on English backs
    const tbBorderFrac = tbSum / cardH;
  
    // Compute overall confidence (0..1)
    const minInlier = Math.min(sides.L.inlierFrac, sides.R.inlierFrac, sides.T.inlierFrac, sides.B.inlierFrac);
    const maxMad = Math.max(sides.L.mad, sides.R.mad, sides.T.mad, sides.B.mad);
    const ok = aspectErr < 0.04 && minInlier >= 0.32 && maxMad < 3.5;
  
    return {
      ok,
      reason: ok ? null : aspectErr >= 0.04 ? `bad_aspect(${aspect.toFixed(3)})` : `noisy(inlier=${minInlier.toFixed(2)},mad=${maxMad.toFixed(2)})`,
      backType,
      borderRGB: borderRGB.map((v) => Math.round(v)),
      slab,
      cardW: +cardW.toFixed(1),
      cardH: +cardH.toFixed(1),
      aspect: +aspect.toFixed(4),
      rotationDeg: 0,
      printTwistDeg: 0,
      lrBorderFrac: +lrBorderFrac.toFixed(4),
      tbBorderFrac: +tbBorderFrac.toFixed(4),
      margins: {
        L: +sides.L.margin.toFixed(2),
        R: +sides.R.margin.toFixed(2),
        T: +sides.T.margin.toFixed(2),
        B: +sides.B.margin.toFixed(2),
      },
      lr: [+(lrLeft * 100).toFixed(1), +(lrRight * 100).toFixed(1)],
      tb: [+(tbTop * 100).toFixed(1), +(tbBottom * 100).toFixed(1)],
      worst: +Math.max(lrLeft * 100, lrRight * 100, tbTop * 100, tbBottom * 100).toFixed(1),
      confidence: +clamp(minInlier * (1 - maxMad / 8) * (1 - aspectErr * 10), 0, 1).toFixed(3),
      sides,
    };
  }
  
  // =============================================================================
  // FRONT CENTERING ANALYZER
  // Handles yellow borders (vintage/XY/SM/SWSH), silver/gray borders (SV/Mega/JP/EX/V/IR/SIR),
  // holo/textured borders, and white-bg or dark-bg PSA scans.
  // =============================================================================
  
  function yellowSat(r, g, b) {
    const rg = 0.5 * (r + g);
    return (rg - b) / Math.max(rg, 30);
  }
  
  // Physical PSA slab well outer-edge priors (measured across 198 verified PSA slabs):
  // L: 0.1073*slabW, R: 0.1079*slabW, T: 0.2687*slabH, B: 0.0807*slabH
  // Profile starts at: L/R=0.06*slabW, T=0.22*slabH, B=0.03*slabH
  function frontWellPrior(side, spanPx) {
    if (side === "L" || side === "R") {
      return { kExp: spanPx * 0.048, kMin: Math.round(spanPx * 0.022), kMax: Math.round(spanPx * 0.088), sigma: spanPx * 0.022 };
    }
    if (side === "T") {
      // Keep kMax at 0.074*slabH (~117px) so interior title bars (~130px) never steal the outer top edge!
      return { kExp: spanPx * 0.049, kMin: Math.round(spanPx * 0.024), kMax: Math.round(spanPx * 0.074), sigma: spanPx * 0.020 };
    }
    // Keep kMax at 0.076*slabH (~121px) so open-bottom banners (e.g. Carddass at ~144px) never steal outer B!
    return { kExp: spanPx * 0.051, kMin: Math.round(spanPx * 0.026), kMax: Math.round(spanPx * 0.076), sigma: spanPx * 0.020 };
  }
  
  // Classify front border color & style (yellow vs silver/dark_metallic):
  // Primary path samples the standard PSA slab-well border band [kExp+6..kExp+20] (proven zero-regression on modern slabs).
  // Only when that band looks like dark neutral slab plastic (e.g. older 26M-cert deeper PSA slabs like Poliwrath #3)
  // does it scan inward past the deeper outer edge peak to inspect the true card border!
  function classifyFrontBorder(sideMedians, slab) {
    const cand = [];
    for (const side of ["L", "R", "T", "B"]) {
      const m = sideMedians[side];
      const span = side === "L" || side === "R" ? slab.w : slab.h;
      const pr = frontWellPrior(side, span);
      const k0 = clamp(Math.round(pr.kExp) + 6, 4, m.steps - 14);
      const k1 = clamp(Math.round(pr.kExp) + 20, k0 + 4, m.steps - 6);
      for (let k = k0; k <= k1; k++) {
        cand.push([m.R[k], m.G[k], m.B[k]]);
      }
    }
    let cR = median(cand.map((p) => p[0]));
    let cG = median(cand.map((p) => p[1]));
    let cB = median(cand.map((p) => p[2]));
    let ySat = yellowSat(cR, cG, cB);
    let cLum = luma(cR, cG, cB);
  
    // Surgical deeper-slab fallback: ONLY triggers when [kExp+6..kExp+20] sampled mid-gray neutral slab plastic (cLum 55..95)
    // AND all 4 sides have a flat, solid bright yellow border right inside a deeper outer edge (e.g. older 26M-cert Poliwrath #3).
    // Never triggers on genuine dark_silver / black-border cards!
    if (cLum >= 50 && cLum < 95 && Math.abs(cR - cB) < 14) {
      const deepCand = [];
      const deepPk = {};
      let deepYellowSides = 0;
      for (const side of ["L", "R", "T", "B"]) {
        const m = sideMedians[side];
        const span = side === "L" || side === "R" ? slab.w : slab.h;
        const pr = frontWellPrior(side, span);
        const sR = smooth1D(m.R, 1), sG = smooth1D(m.G, 1), sB = smooth1D(m.B, 1);
        const grad = profileGrad(sR, sG, sB);
        const kLo = clamp(Math.round(pr.kExp) + 6, 4, m.steps - 20);
        const kHi = clamp(pr.kMax + 10, kLo + 6, m.steps - 14);
        let pk = -1, bestSc = 0;
        for (let k = kLo; k <= kHi; k++) {
          const preL = luma(sR[Math.max(0, k - 2)], sG[Math.max(0, k - 2)], sB[Math.max(0, k - 2)]);
          const postL = luma(sR[Math.min(m.steps - 1, k + 6)], sG[Math.min(m.steps - 1, k + 6)], sB[Math.min(m.steps - 1, k + 6)]);
          if (postL - preL < 35) continue;
          let platG = 0;
          for (let j = 4; j <= 11; j++) platG += grad[Math.min(m.steps - 2, k + j)];
          platG /= 8;
          if (platG > 6) continue;
          const sc = Math.min(32, grad[k]) + (postL - preL) * 0.3 - 1.2 * platG;
          if (sc > bestSc) { bestSc = sc; pk = k; }
        }
        if (pk >= 0) {
          const k0 = clamp(pk + 5, 4, m.steps - 14);
          const k1 = clamp(pk + 16, k0 + 4, m.steps - 5);
          const rM = median(Array.from(m.R.slice(k0, k1 + 1)));
          const gM = median(Array.from(m.G.slice(k0, k1 + 1)));
          const bM = median(Array.from(m.B.slice(k0, k1 + 1)));
          if (yellowSat(rM, gM, bM) > 0.30 && rM > 125 && gM > 105) {
            deepYellowSides++;
            deepPk[side] = m.coords[0] + m.dir * pk;
            for (let k = k0; k <= k1; k++) deepCand.push([m.R[k], m.G[k], m.B[k]]);
          }
        }
      }
      // Pure geometry check: a real outer card has aspect 63/88 ≈ 0.716, whereas an interior card body
      // inside a black-bordered card has aspect (63-5.2)/(88-5.2) ≈ 0.698! Requiring aspect >= 0.707 blocks interior bodies.
      const deepAsp = deepYellowSides === 4 ? (deepPk.R - deepPk.L) / Math.max(1, deepPk.B - deepPk.T) : 0;
      if (deepYellowSides === 4 && deepCand.length >= 24 && deepAsp >= 0.707 && deepAsp <= 0.730) {
        cR = median(deepCand.map((p) => p[0]));
        cG = median(deepCand.map((p) => p[1]));
        cB = median(deepCand.map((p) => p[2]));
        ySat = yellowSat(cR, cG, cB);
        cLum = luma(cR, cG, cB);
      }
    }
  
    const borderType = ySat > 0.20 && cR > 105 && cG > 85 ? "yellow" : (cLum < 105 ? "dark_silver" : "silver");
    return { borderType, borderRGB: [cR, cG, cB] };
  }
  
  // Stage 1a (Front): Collect candidate outer card edge positions inside the tight PSA slab-well window.
  // Shared yellow-border outer edge localizer: prevents jumping outward onto a clear PSA acrylic bumper
  // (either a warm-tinted bumper highlight separated by a sharp dark seam valley, or bright neutral bumper glare).
  function refineYellowOuter(R, G, B, sR, sG, sB, grad, k, steps, minK = 2) {
    for (let v = k; v <= Math.min(steps - 4, k + 3); v++) {
      const vLum = luma(R[v], G[v], B[v]);
      const prePeak = Math.max(v >= 1 ? luma(R[v - 1], G[v - 1], B[v - 1]) : 0, v >= 2 ? luma(R[v - 2], G[v - 2], B[v - 2]) : 0);
      const postPeak = Math.max(luma(R[v + 1], G[v + 1], B[v + 1]), luma(R[v + 2], G[v + 2], B[v + 2]));
      const postYSat = Math.max(yellowSat(R[v + 1], G[v + 1], B[v + 1]), yellowSat(R[v + 2], G[v + 2], B[v + 2]));
      if (prePeak - vLum >= 28 && postPeak - vLum >= 28 && postYSat >= 0.22) return v;
    }
    let brightNeutral = 0;
    for (let j = Math.max(0, k - 3); j <= k - 1; j++) {
      if (luma(sR[j], sG[j], sB[j]) > 140 && yellowSat(sR[j], sG[j], sB[j]) < 0.13) brightNeutral++;
    }
    if (brightNeutral >= 2) {
      const yC = new Float64Array(steps);
      const dyC = new Float64Array(steps);
      for (let i = 0; i < steps; i++) yC[i] = Math.max(0, 0.5 * (sR[i] + sG[i]) - sB[i]);
      for (let i = 2; i < steps - 2; i++) dyC[i] = Math.max(0, 0.5 * (yC[i + 1] - yC[i - 1]));
      let pk = k, bestC = -1;
      for (let j = Math.max(minK, k - 1); j <= Math.min(steps - 3, k + 2); j++) {
        if (dyC[j] > bestC) { bestC = dyC[j]; pk = j; }
      }
      return bestC > 2 ? (refinePeak(dyC, pk) - 0.5) : k;
    }
    let pk = k, bestG = -1;
    for (let j = Math.max(minK, k - 3); j <= Math.min(steps - 3, k + 2); j++) {
      if (grad[j] > bestG) { bestG = grad[j]; pk = j; }
    }
    return refinePeak(grad, pk);
  }
  
  // Handles the PSA slab's 3-layer molding signature (outer dark groove -> bright plastic lip -> inner dark seam -> card border)
  // so we never get trapped on the outer slab groove or jump onto the inner border!
  function findFrontOuterCandidates(medProf, side, borderRGB, borderType, spanPx) {
    const { R, G, B, steps } = medProf;
    const [cR, cG, cB] = borderRGB;
    const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
    const grad = profileGrad(sR, sG, sB);
    const lum = new Float64Array(steps);
    for (let k = 0; k < steps; k++) lum[k] = luma(sR[k], sG[k], sB[k]);
  
    const pr = frontWellPrior(side, spanPx);
    const kMin = clamp(pr.kMin, 3, steps - 24);
    const kMax = clamp(pr.kMax, kMin + 6, steps - 16);
  
    const cands = [];
  
    // Candidate A (Yellow borders): first sustained yellow entry inside [kMin .. kMax]
    if (borderType === "yellow") {
      for (let k = kMin; k <= kMax; k++) {
        let ok = true;
        for (let j = 0; j < 7 && k + j < steps; j++) {
          if (yellowSat(sR[k + j], sG[k + j], sB[k + j]) < 0.15 || sR[k + j] < 90) { ok = false; break; }
        }
        if (ok) {
          cands.push({ k: refineYellowOuter(R, G, B, sR, sG, sB, grad, k, steps, Math.max(2, kMin - 2)), score: 45 });
          break;
        }
      }
    }
  
    // Candidate B (Universal): Find local peaks of edge+seam score inside [kMin .. kMax]
    // Note: cap grad contribution so the huge outer black slab groove (grad=70) cannot drown out the true card seam (grad=18)!
    const rawSc = new Float64Array(steps);
    for (let k = kMin; k <= kMax; k++) {
      // 10px flat border check immediately inside k ([k+3..k+12])
      let platGrad = 0, platDist = 0, platLum = 0;
      for (let j = 3; j <= 12; j++) {
        const idx = Math.min(steps - 2, k + j);
        platGrad += grad[idx];
        platDist += rgbDist(sR[idx], sG[idx], sB[idx], cR, cG, cB);
        platLum += lum[idx];
      }
      platGrad /= 10; platDist /= 10; platLum /= 10;
  
      // Penalize ONLY if there is STILL a genuinely dark slab groove INSIDE [k+2..k+10] (lum < 95 AND >45 darker than plateau)
      // Avoids falsely penalizing bright holo/specular retaining-bar ripples (lum ~150..180) on bright silver borders!
      let innerMinLum = 255;
      for (let j = 2; j <= 10; j++) {
        const idx = Math.min(steps - 2, k + j);
        if (lum[idx] < innerMinLum) innerMinLum = lum[idx];
      }
      const stillOnSlabPenalty = (borderType !== "dark_silver" && innerMinLum < 95 && innerMinLum < platLum - 45) ? 18 : 0;
  
      // Local seam valley immediately outside k ([k-3..k])
      let preMinLum = 255, preMaxLum = 0;
      for (let j = -3; j <= 0; j++) {
        const l = lum[Math.max(0, k + j)];
        if (l < preMinLum) preMinLum = l;
        if (l > preMaxLum) preMaxLum = l;
      }
      const seamDip = borderType === "dark_silver"
        ? Math.min(28, Math.max(0, preMaxLum - platLum) * 0.5)
        : Math.min(28, Math.max(0, platLum - preMinLum) * 0.6);
  
      const cappedGrad = Math.min(24, grad[k]);
      if (cappedGrad + seamDip < 4) continue;
  
      // Gentle additive position penalty instead of harsh multiplicative Gaussian (so shifted scans like Noctowl survive!)
      const dz = (k - pr.kExp) / pr.sigma;
      const priorPen = Math.min(18, 4.0 * dz * dz);
      rawSc[k] = (cappedGrad + seamDip) - priorPen - 1.4 * platGrad - 0.10 * platDist - stillOnSlabPenalty;
    }
  
    // Extract up to 5 well-separated local maxima (min 4px apart)
    const peaks = [];
    for (let k = kMin + 1; k < kMax; k++) {
      if (rawSc[k] > 0 && rawSc[k] >= rawSc[k - 1] && rawSc[k] >= rawSc[k + 1]) {
        peaks.push({ k: refinePeak(grad, k), score: rawSc[k] });
      }
    }
    peaks.sort((a, b) => b.score - a.score);
    for (const p of peaks) {
      if (cands.every((c) => Math.abs(c.k - p.k) >= 4)) {
        cands.push(p);
        if (cands.length >= 5) break;
      }
    }
    return cands;
  }
  
  // Jointly pick the best (kL, kR, kT, kB) outer rectangle using PSA slab physical dimensions:
  // cardW/slabW ≈ 0.7851, cardH/slabH ≈ 0.6505, cardW/cardH ≈ 63/88 = 0.7159
  function selectJointOuterRect(candMap, sideMedians, slab) {
    const { L, R, T, B } = candMap;
    if (!L.length || !R.length || !T.length || !B.length) return null;
    let best = null;
    let bestScore = -1e9;
    for (const cL of L) {
      const xL = sideMedians.L.coords[0] + sideMedians.L.dir * cL.k;
      for (const cR of R) {
        const xR = sideMedians.R.coords[0] + sideMedians.R.dir * cR.k;
        const wFrac = (xR - xL) / slab.w;
        if (wFrac < 0.71 || wFrac > 0.83) continue;
        for (const cT of T) {
          const yT = sideMedians.T.coords[0] + sideMedians.T.dir * cT.k;
          for (const cB of B) {
            const yB = sideMedians.B.coords[0] + sideMedians.B.dir * cB.k;
            const hFrac = (yB - yT) / slab.h;
            if (hFrac < 0.58 || hFrac > 0.70) continue;
            const aspect = (xR - xL) / (yB - yT);
            const aspErrStd = Math.abs(aspect - 63 / 88);
            // Only allow vintage Topsun/Carddass 59/86 (0.686) aspect when card is genuinely narrower (wFrac < 0.755)
            const isNarrowVintage = wFrac < 0.755 && hFrac >= 0.620 && hFrac <= 0.660;
            const aspErr = isNarrowVintage ? Math.min(aspErrStd, Math.abs(aspect - 59 / 86) + 0.006) : aspErrStd;
            if (aspErr > 0.045) continue;
            const wPen = Math.abs(wFrac - 0.785) * (isNarrowVintage ? 180 : 320);
            const hPen = Math.abs(hFrac - 0.6505) * 550;
            const aPen = aspErr * 1400;
            const total = cL.score + cR.score + cT.score + cB.score - wPen - hPen - aPen;
            if (total > bestScore) {
              bestScore = total;
              best = { L: cL.k, R: cR.k, T: cT.k, B: cB.k };
            }
          }
        }
      }
    }
    return best;
  }
  
  // Stage 1b (Front): Per-slice tight refinement of outer card edge locked within [kOutMed - win .. kOutMed + win]
  function findFrontOuterEdgeOnProfile(prof, borderType, kOutMed, win = 6) {
    const { coords, R, G, B, dir, steps } = prof;
    const sR = smooth1D(R, 1), sG = smooth1D(G, 1), sB = smooth1D(B, 1);
    const grad = profileGrad(sR, sG, sB);
    const k0 = Math.round(kOutMed);
    const oMin = clamp(k0 - win, 2, steps - 14);
    const oMax = clamp(k0 + win, oMin + 2, steps - 10);
  
    if (borderType === "yellow") {
      for (let k = oMin; k <= oMax; k++) {
        let ok = true;
        for (let j = 0; j < 6 && k + j < steps; j++) {
          if (yellowSat(sR[k + j], sG[k + j], sB[k + j]) < 0.14 || sR[k + j] < 85) { ok = false; break; }
        }
        if (ok) {
          const kOut = refineYellowOuter(R, G, B, sR, sG, sB, grad, k, steps, 2);
          return { kOut, outPos: coords[0] + dir * kOut };
        }
      }
      // Fall through to generic gradient-based outer edge finder when one side of a reverse-foil yellow card
      // is holo-shifted greenish/silver (e.g. Corphish B)!
    }
  
    let pk = -1, bestSc = 0;
    for (let k = oMin; k <= oMax; k++) {
      let postGrad = 0;
      for (let j = 3; j <= 10; j++) postGrad += grad[Math.min(steps - 2, k + j)];
      postGrad /= 8;
      const prox = 1 - (0.30 / Math.max(win, 5)) * Math.abs(k - kOutMed);
      // Cap postGrad penalty so speckled holo borders (e.g. Call of Legends SL10) don't zero out a crisp outer edge!
      const sc = Math.max(0.5, Math.min(30, grad[k]) - 0.45 * Math.min(postGrad, 35)) * prox;
      if (sc > bestSc) { bestSc = sc; pk = k; }
    }
    if (pk < 0 || grad[pk] < 3.0) return null;
    const kOut = refinePeak(grad, pk);
    return { kOut, outPos: coords[0] + dir * kOut };
  }
  
  // Stage 2 (Front): Outer-edge-aligned coherent inner-border detector.
  // Aligns all slices by their fitted outer edge (automatically canceling card tilt!),
  // then aggregates BOTH anchor-based departure AND local pre-vs-post step transitions as a function of distance d.
  // Local pre-vs-post step handles slab bevel shadows (e.g. Swampert XY) AND rainbow holo color gradients (e.g. JP 151)!
  function findFrontInnerMarginCoherent(profs, outFit, fracs, slab, isLR, borderType, spanPx) {
    const dMin = Math.max(12, Math.round(spanPx * (isLR ? 0.015 : 0.011)));
    // Cap dMax tightly enough (<=64px L/R, <=70px T/B) to cover even 75/25 miscuts while blocking deep interior art-box lines!
    const dMax = Math.round(spanPx * (isLR ? 0.068 : 0.044));
    const dLen = dMax - dMin + 1;
  
    const sliceData = [];
    for (let i = 0; i < profs.length; i++) {
      const prof = profs[i];
      const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
      const outPos = outFit.at(t);
      const kOut = (outPos - prof.coords[0]) * prof.dir;
      const k0 = Math.round(kOut);
      if (k0 < 2 || k0 + dMax + 6 >= prof.steps) continue;
  
      const sR = smooth1D(prof.R, 1), sG = smooth1D(prof.G, 1), sB = smooth1D(prof.B, 1);
      const grad = profileGrad(sR, sG, sB);
  
      // Local border reference RGB right inside the outer edge (d = 6..14)
      const b0 = k0 + 6, b1 = Math.min(prof.steps - 4, k0 + 14);
      const bR = median(Array.from(sR.slice(b0, b1 + 1)));
      const bG = median(Array.from(sG.slice(b0, b1 + 1)));
      const bB = median(Array.from(sB.slice(b0, b1 + 1)));
      const bNoise = median(Array.from({ length: b1 - b0 + 1 }, (_, j) => rgbDist(sR[b0 + j], sG[b0 + j], sB[b0 + j], bR, bG, bB)));
  
      sliceData.push({ t, outPos, kOut, sR, sG, sB, grad, bR, bG, bB, bNoise, dir: prof.dir, coord0: prof.coords[0] });
    }
    if (sliceData.length < 8) return null;
  
    // Score each candidate margin d in [dMin..dMax] by counting coherent transitions across all slices:
    // Supports solid flat borders, bevel-shaded borders (Swampert L), holo rainbow gradients (Gengar B), and hairline borders.
    const cohScore = new Float64Array(dLen);
    for (let di = 0; di < dLen; di++) {
      const d = dMin + di;
      let votes = 0;
      let gradSum = 0;
      for (const sd of sliceData) {
        const k = Math.round(sd.kOut + d);
        const thresh = clamp(sd.bNoise * 2.2 + 10, 14, 34);
  
        let preR = 0, preG = 0, preB = 0, postR = 0, postG = 0, postB = 0;
        let preAnchor = 0, postAnchor = 0;
        for (let j = 2; j <= 5; j++) {
          const r1 = sd.sR[k - j], g1 = sd.sG[k - j], b1 = sd.sB[k - j];
          const r2 = sd.sR[k + j], g2 = sd.sG[k + j], b2 = sd.sB[k + j];
          preR += r1; preG += g1; preB += b1;
          postR += r2; postG += g2; postB += b2;
          preAnchor += rgbDist(r1, g1, b1, sd.bR, sd.bG, sd.bB);
          postAnchor += rgbDist(r2, g2, b2, sd.bR, sd.bG, sd.bB);
        }
        preR *= 0.25; preG *= 0.25; preB *= 0.25;
        postR *= 0.25; postG *= 0.25; postB *= 0.25;
        preAnchor *= 0.25; postAnchor *= 0.25;
  
        let preSpread = 0;
        for (let j = 2; j <= 5; j++) {
          preSpread += rgbDist(sd.sR[k - j], sd.sG[k - j], sd.sB[k - j], preR, preG, preB);
        }
        preSpread *= 0.25;
  
        const anchorStep = postAnchor - preAnchor;
        const localStep = rgbDist(preR, preG, preB, postR, postG, postB);
  
        const isAnchorStep = preAnchor < thresh * 1.25 && postAnchor > thresh && anchorStep > 7;
        const isLocalStep = preSpread < clamp(sd.bNoise * 2.2 + 14, 16, 32) && localStep > Math.max(thresh * 1.15, 22) && sd.grad[k] >= 6;
        const isHairline = preAnchor < thresh * 1.1 && sd.grad[k] >= 12;
  
        if (isAnchorStep || isLocalStep || isHairline) {
          votes += (isAnchorStep || isLocalStep) ? 1 : 0.65;
          gradSum += Math.min(sd.grad[k], 45);
        }
      }
      const voteFrac = votes / sliceData.length;
      cohScore[di] = voteFrac * (gradSum / sliceData.length + 10 * voteFrac);
    }
  
    const sCoh = smooth1D(cohScore, 1);
    let maxCoh = 0;
    for (let di = 0; di < dLen; di++) if (sCoh[di] > maxCoh) maxCoh = sCoh[di];
    if (maxCoh < 1.2) return null;
  
    // Return top 3 well-separated coherent margin candidates (strict 0.42 cutoff prevents weak interior art lines from competing!)
    const candidates = [];
    for (let di = 1; di < dLen - 1; di++) {
      if (sCoh[di] >= maxCoh * 0.42 && sCoh[di] >= sCoh[di - 1] && sCoh[di] >= sCoh[di + 1]) {
        candidates.push({ dMed: dMin + refinePeak(sCoh, di), score: sCoh[di] });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const topCands = [];
    for (const c of candidates) {
      if (topCands.every((x) => Math.abs(x.dMed - c.dMed) >= 5)) {
        topCands.push(c);
        if (topCands.length >= 3) break;
      }
    }
    if (!topCands.length) return null;
  
    const refineCandidate = (cand) => {
      const dMed = cand.dMed;
      const inPts = [];
      for (const sd of sliceData) {
        const kLo = Math.max(Math.round(sd.kOut) + 10, Math.round(sd.kOut + dMed) - 5);
        const kHi = Math.min(sd.sR.length - 5, Math.round(sd.kOut + dMed) + 5);
        let pk = -1, bestG = 0;
        const thresh = clamp(sd.bNoise * 2.0 + 9, 14, 32);
        for (let k = kLo; k <= kHi; k++) {
          const postAnchor = rgbDist(sd.sR[k + 2], sd.sG[k + 2], sd.sB[k + 2], sd.bR, sd.bG, sd.bB);
          const localJump = rgbDist(sd.sR[k - 3], sd.sG[k - 3], sd.sB[k - 3], sd.sR[k + 3], sd.sG[k + 3], sd.sB[k + 3]);
          if (postAnchor < thresh * 0.7 && localJump < thresh && sd.grad[k] < 12) continue;
          if (sd.grad[k] > bestG) { bestG = sd.grad[k]; pk = k; }
        }
        if (pk >= 0 && bestG >= 4) {
          const kIn = refinePeak(sd.grad, pk);
          inPts.push({ t: sd.t, pos: sd.coord0 + sd.dir * kIn });
        }
      }
      const inFit = inPts.length >= 6 ? robustLineFit(inPts, 2.0) : null;
      if (!inFit || inFit.count < 6) {
        const dir = sliceData[0].dir;
        return {
          inFit: {
            a: outFit.a + dir * dMed,
            b: outFit.b,
            inlierFrac: 0.5,
            mad: 1.5,
            count: sliceData.length,
            total: sliceData.length,
            at(t) { return this.a + this.b * t; },
          },
          dMed,
          peakScore: cand.score,
        };
      }
      return { inFit, dMed, peakScore: cand.score };
    };
  
    return { topCands, refineCandidate };
  }
  
  function analyzeFront(img) {
    const { width: W, height: H, data } = img;
    const slab = detectSlabBox(img);
  
    const N = 29;
    const fracsLR = Array.from({ length: N }, (_, i) => 0.36 + (0.47 * i) / (N - 1));
    const fracsTB = Array.from({ length: N }, (_, i) => 0.21 + (0.58 * i) / (N - 1));
  
    const sideMedians = {
      L: medianSideProfile(data, W, H, slab, "L", fracsLR),
      R: medianSideProfile(data, W, H, slab, "R", fracsLR),
      T: medianSideProfile(data, W, H, slab, "T", fracsTB),
      B: medianSideProfile(data, W, H, slab, "B", fracsTB),
    };
  
    const { borderType, borderRGB } = classifyFrontBorder(sideMedians, slab);
  
    // Stage 1: Multi-candidate outer edges + joint physical PSA slab rectangle selection!
    const candMap = {};
    for (const side of ["L", "R", "T", "B"]) {
      const spanPx = side === "L" || side === "R" ? slab.w : slab.h;
      candMap[side] = findFrontOuterCandidates(sideMedians[side], side, borderRGB, borderType, spanPx);
    }
    let jointOuter = selectJointOuterRect(candMap, sideMedians, slab);
  
    // 3-of-4-side aspect-ratio recovery: if exactly 1 outer side had no candidates,
    // predict its exact position via cardW/cardH = 63/88 and locate the strongest local edge within +-12px!
    if (!jointOuter) {
      const missing = ["L", "R", "T", "B"].filter((s) => !candMap[s].length);
      if (missing.length === 1) {
        const m = missing[0];
        const topOf = (s) => sideMedians[s].coords[0] + sideMedians[s].dir * candMap[s][0].k;
        let estPos = null;
        if (m === "L") estPos = topOf("R") - (topOf("B") - topOf("T")) * (63 / 88);
        else if (m === "R") estPos = topOf("L") + (topOf("B") - topOf("T")) * (63 / 88);
        else if (m === "T") estPos = topOf("B") - (topOf("R") - topOf("L")) * (88 / 63);
        else estPos = topOf("T") + (topOf("R") - topOf("L")) * (88 / 63);
  
        const med = sideMedians[m];
        const kEst = (estPos - med.coords[0]) * med.dir;
        if (kEst >= 4 && kEst < med.steps - 16) {
          const sR = smooth1D(med.R, 1), sG = smooth1D(med.G, 1), sB = smooth1D(med.B, 1);
          const grad = profileGrad(sR, sG, sB);
          const lo = clamp(Math.round(kEst) - 12, 3, med.steps - 16);
          const hi = clamp(Math.round(kEst) + 12, lo + 2, med.steps - 12);
          let pk = -1, bestG = 0;
          for (let k = lo; k <= hi; k++) {
            if (grad[k] > bestG) { bestG = grad[k]; pk = k; }
          }
          if (pk >= 0 && bestG >= 6) {
            candMap[m] = [{ k: refinePeak(grad, pk), score: Math.min(25, bestG) }];
            jointOuter = selectJointOuterRect(candMap, sideMedians, slab);
          }
        }
      }
    }
  
    const outFits = {};
    const outPtsMap = {};
    const innerBags = {};
  
    // Pass 0: Runaway-free 3-band coarse skew estimate across all 4 sides (handles up to +-3.5 deg card tilt!)
    const kOutMedMap = {};
    const initSlopes = {};
    for (const side of ["L", "R", "T", "B"]) {
      const isLR = side === "L" || side === "R";
      const fracs = isLR ? fracsLR : fracsTB;
      const med = sideMedians[side];
      const kOutMed = jointOuter ? jointOuter[side] : (candMap[side][0] ? candMap[side][0].k : -1);
      kOutMedMap[side] = kOutMed;
      if (kOutMed < 0) continue;
      initSlopes[side] = estimateSideInitialSlope(med.profs, fracs, slab, isLR, kOutMed, (subProf, kC) => {
        const h = findFrontOuterEdgeOnProfile(subProf, borderType, kC, 16);
        return h ? h.kOut : -1;
      });
    }
    const theta0 = solveRigidCardAngle(initSlopes);
  
    // Pass 1: Per-slice outer edge fit centered tightly (+-6px) along the tilted edge predicted by theta0!
    for (const side of ["L", "R", "T", "B"]) {
      const isLR = side === "L" || side === "R";
      const fracs = isLR ? fracsLR : fracsTB;
      const med = sideMedians[side];
      const kOutMed = kOutMedMap[side];
      if (kOutMed < 0) { outFits[side] = null; continue; }
      const b0 = isLR ? -theta0 : theta0;
      const midT = isLR ? slab.y0 + slab.h * 0.595 : slab.x0 + slab.w * 0.5;
      const outPts = [];
      for (let i = 0; i < med.profs.length; i++) {
        const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
        const kPred = kOutMed + med.dir * b0 * (t - midT);
        const h = findFrontOuterEdgeOnProfile(med.profs[i], borderType, kPred, 6);
        if (h) outPts.push({ t, pos: h.outPos });
      }
      const outFit = robustLineFit(outPts, 2.0);
      if (!outFit || outFit.count < 8) { outFits[side] = null; continue; }
      outFits[side] = outFit;
      outPtsMap[side] = outPts;
    }
  
    // Pass 2: Solve global rigid rotation angle thetaOut for clean internal slice alignment
    const thetaOut = solveRigidCardAngle(outFits);
    for (const side of ["L", "R", "T", "B"]) {
      if (!outFits[side]) continue;
      const isLR = side === "L" || side === "R";
      const fracs = isLR ? fracsLR : fracsTB;
      const med = sideMedians[side];
      const b = isLR ? -thetaOut : thetaOut;
      const locked0 = fitLineWithFixedSlope(outPtsMap[side], b, 2.0);
      if (!locked0) continue;
      const refPts = [];
      for (let i = 0; i < med.profs.length; i++) {
        const t = isLR ? slab.y0 + slab.h * fracs[i] : slab.x0 + slab.w * fracs[i];
        const kPred = (locked0.at(t) - med.profs[i].coords[0]) * med.profs[i].dir;
        const h = findFrontOuterEdgeOnProfile(med.profs[i], borderType, kPred, 5);
        if (h) refPts.push({ t, pos: h.outPos });
      }
      const locked = refPts.length >= 8 ? fitLineWithFixedSlope(refPts, b, 2.0) : locked0;
      if (locked && locked.count >= 8) {
        outFits[side] = locked;
        outPtsMap[side] = refPts;
      }
    }
  
    // Unified PSA open-notch outer-edge calibration for any side (L, R, T, B):
    // Clear retaining bumpers cover the middle of each card edge and can distort outer edge detection,
    // while right past each end of the bumper (between the rounded corner curve and the bumper tip)
    // the straight card edge stands out cleanly against the pitch-black corner well.
    // Top/Bottom outer edge calibration via the open PSA slab corner notches (x ≈ 5% and 95% of cardW,
    // where the acrylic bumper ends cleanly and the true card top/bottom edge is exposed without distortion).
    if (outFits.L && outFits.R && outFits.T && outFits.B) {
      const midY0 = slab.y0 + slab.h * 0.595;
      const midX0 = slab.x0 + slab.w * 0.5;
      const xL = outFits.L.at(midY0);
      const cardW0 = outFits.R.at(midY0) - xL;
      const calibrateNotchTB = (side, dir) => {
        const fit = outFits[side];
        const leftFracs = [0.048, 0.051, 0.054];
        const rightFracs = [0.946, 0.949, 0.952];
        const sampleSide = (fracs) => {
          const shifts = [];
          for (const f of fracs) {
            const x = clamp(Math.round(xL + cardW0 * f), 2, W - 3);
            const yPred = fit.at(x);
            let bestY = null, bestSc = -1e9;
            for (let dy = -12; dy <= 12; dy++) {
              const y = Math.round(yPred) + dir * dy;
              if (y < 4 || y >= H - 4) continue;
              let oR = 0, oG = 0, oB = 0, iR = 0, iG = 0, iB = 0;
              for (let k = 1; k <= 3; k++) {
                const io = ((y - dir * k) * W + x) * 4;
                const ii = ((y + dir * k) * W + x) * 4;
                oR += data[io]; oG += data[io + 1]; oB += data[io + 2];
                iR += data[ii]; iG += data[ii + 1]; iB += data[ii + 2];
              }
              oR /= 3; oG /= 3; oB /= 3; iR /= 3; iG /= 3; iB /= 3;
              const oL = luma(oR, oG, oB), iL = luma(iR, iG, iB);
              const diff = Math.hypot(iR - oR, iG - oG, iB - oB);
              const sc = diff + (borderType !== "dark_silver" ? Math.max(0, iL - oL) * 0.5 : 0);
              if (sc > bestSc) { bestSc = sc; bestY = y; }
            }
            if (bestY !== null && bestSc > 45) shifts.push(bestY - yPred);
          }
          return shifts;
        };
        const lShifts = sampleSide(leftFracs);
        const rShifts = sampleSide(rightFracs);
        if (lShifts.length < 2 || rShifts.length < 2) return null;
        const lMed = median(lShifts), rMed = median(rShifts);
        if (Math.abs(lMed - rMed) > 3.0) return null;
        const all = [...lShifts, ...rShifts];
        const sh = median(all);
        const mad = median(all.map((v) => Math.abs(v - sh)));
        if (mad > 1.5 || Math.abs(sh) > 12) return null;
        return sh;
      };
  
      const shT = calibrateNotchTB("T", 1);
      const shB = calibrateNotchTB("B", -1);
      const curT = outFits.T.at(midX0), curB = outFits.B.at(midX0);
      const newT = curT + (shT ?? 0);
      const newB = curB + (shB ?? 0);
      const oldErr = Math.abs(cardW0 / (curB - curT) - 63 / 88);
      const newErr = Math.abs(cardW0 / (newB - newT) - 63 / 88);
      if ((shT !== null || shB !== null) && (newErr <= 0.018 || newErr <= oldErr + 0.005)) {
        if (shT !== null) outFits.T.a += shT;
        if (shB !== null) outFits.B.a += shB;
      }
    }
  
    // Adaptive perpendicular window averaging for inner margins:
    // Clean/flat borders keep sharp 5px strips (avoiding copyright-text smearing), while high-texture foil/holo
    // borders (e.g. Legendary Collection fireworks, glitter/foil borders with noise >= 18) average a dense
    // 33px vertical band on L/R or 23px horizontal band on T/B to average out holo sparkles.
    for (const side of ["L", "R", "T", "B"]) {
      if (!outFits[side]) continue;
      const isLR = side === "L" || side === "R";
      const spanPx = isLR ? slab.w : slab.h;
      const fracs = isLR ? fracsLR : fracsTB;
      const baseProfs = sideMedians[side].profs;
      const noises = [];
      for (let si = 0; si < baseProfs.length; si++) {
        const p = baseProfs[si];
        const t = isLR ? slab.y0 + slab.h * fracs[si] : slab.x0 + slab.w * fracs[si];
        const k0 = Math.round((outFits[side].at(t) - p.coords[0]) * p.dir);
        if (k0 < 2 || k0 + 18 >= p.steps) continue;
        const b0 = k0 + 6, b1 = Math.min(p.steps - 4, k0 + 14);
        const bR = median(Array.from(p.R.slice(b0, b1 + 1)));
        const bG = median(Array.from(p.G.slice(b0, b1 + 1)));
        const bB = median(Array.from(p.B.slice(b0, b1 + 1)));
        noises.push(median(Array.from({ length: b1 - b0 + 1 }, (_, j) => rgbDist(p.R[b0 + j], p.G[b0 + j], p.B[b0 + j], bR, bG, bB))));
      }
      const sideNoise = noises.length ? median(noises) : 0;
      const useProfs = sideNoise >= 18
        ? fracs.map((f) => extractInwardProfile(data, W, H, slab, side, f, isLR ? 16 : 11))
        : baseProfs;
      innerBags[side] = findFrontInnerMarginCoherent(useProfs, outFits[side], fracs, slab, isLR, borderType, spanPx);
    }
  
    // Pairwise inner-border selection for (L, R) and (T, B) using physical Pokemon front border-sum prior:
    // L+R total front border is ~7.5% of cardW (range 5.5%..10.5%); T+B is ~6.4% of cardH (range 4.8%..9.5%)
    const sides = {};
    const midY = slab.y0 + slab.h * 0.595;
    const midX = slab.x0 + slab.w * 0.5;
    const estCardW = outFits.L && outFits.R ? outFits.R.at(midY) - outFits.L.at(midY) : slab.w * 0.785;
    const estCardH = outFits.T && outFits.B ? outFits.B.at(midX) - outFits.T.at(midX) : slab.h * 0.651;
  
    const pickPair = (sA, sB, cardDim, expSumFrac, minSumFrac, maxSumFrac) => {
      const bagA = innerBags[sA], bagB = innerBags[sB];
      if (!bagA || !bagB) {
        if (bagA) innerBags[sA].chosen = bagA.refineCandidate(bagA.topCands[0]);
        if (bagB) innerBags[sB].chosen = bagB.refineCandidate(bagB.topCands[0]);
        return;
      }
      const maxA = bagA.topCands[0].score;
      const maxB = bagB.topCands[0].score;
      let bestPair = [bagA.topCands[0], bagB.topCands[0]];
      let bestSc = -1e9;
      for (const cA of bagA.topCands) {
        for (const cB of bagB.topCands) {
          const sumD = cA.dMed + cB.dMed;
          const sumFrac = sumD / cardDim;
          const normSc = cA.score / maxA + cB.score / maxB;
          let sumBonus = 0;
          if (sumFrac >= minSumFrac && sumFrac <= maxSumFrac) {
            sumBonus = 0.7 - Math.abs(sumFrac - expSumFrac) * 8;
          } else {
            sumBonus = -1.2 - Math.abs(sumFrac - expSumFrac) * 12;
          }
          // Penalize extreme >70/30 asymmetry (kills 12-15px holo sparkles paired with a 40px border like Pikachu Classic / Machoke LC)
          const worstRatio = Math.max(cA.dMed, cB.dMed) / Math.max(1, sumD);
          const asymPen = worstRatio > 0.70 ? (worstRatio - 0.70) * 8.0 : 0;
          // Keep strong preference for first/outermost border edge over deeper interior card boxes (e.g. Poliwrath B.in)
          const outerPref = -0.008 * sumD;
          const total = normSc + sumBonus + outerPref - asymPen;
          if (total > bestSc) { bestSc = total; bestPair = [cA, cB]; }
        }
      }
      bagA.chosen = bagA.refineCandidate(bestPair[0]);
      bagB.chosen = bagB.refineCandidate(bestPair[1]);
    };
  
    pickPair("L", "R", estCardW, borderType === "yellow" ? 0.082 : 0.072, 0.052, 0.120);
  
    // If T exists and B has no inner border (open-bottom cards like 1997 Carddass where bottom is a banner),
    // pick the T inner-border candidate that best matches the L/R border width instead of grabbing an upper logo!
    if (innerBags.T && !innerBags.B && innerBags.L?.chosen && innerBags.R?.chosen) {
      const refLR = 0.5 * (innerBags.L.chosen.dMed + innerBags.R.chosen.dMed);
      const maxT = innerBags.T.topCands[0].score;
      let bestC = innerBags.T.topCands[0], bestSc = -1e9;
      for (const c of innerBags.T.topCands) {
        const sc = c.score / maxT - Math.abs(c.dMed - refLR) * 0.045;
        if (sc > bestSc) { bestSc = sc; bestC = c; }
      }
      innerBags.T.chosen = innerBags.T.refineCandidate(bestC);
    } else {
      pickPair("T", "B", estCardH, borderType === "yellow" ? 0.070 : 0.062, 0.044, 0.105);
    }
  
    // Left/Right outer edge outward-bound calibration via the short open corner notches just past the ends
    // of the vertical PSA bumpers (y ≈ 3.5..8.5% and 91.5..96.5% of cardH). Applied after inner-margin pairing
    // so inner-border selection stays stable; only shifts outward when a bumper pushed the edge inward.
    if (outFits.L && outFits.R && outFits.T && outFits.B && borderType !== "dark_silver") {
      const yT0 = outFits.T.at(midX);
      const cardH0 = outFits.B.at(midX) - yT0;
      const calibrateNotchLR = (side, dir) => {
        const fit = outFits[side];
        const r = 18;
        const scanRange = (fromTop, fStart) => {
          const y0 = Math.round(yT0 + cardH0 * (fromTop ? fStart : (1 - fStart)));
          const y1 = Math.round(yT0 + cardH0 * (fromTop ? 0.085 : 0.915));
          const step = fromTop ? 1 : -1;
          const rows = [];
          let hitBumper = false;
          for (let y = y0; fromTop ? y <= y1 : y >= y1; y += step) {
            if (y < 2 || y >= H - 2) continue;
            const xPred = fit.at(y);
            const base = Math.round(xPred);
            const lum = new Float64Array(2 * r + 1);
            for (let d = -r; d <= r; d++) {
              const x = base + dir * d;
              if (x < 0 || x >= W) { lum[d + r] = 128; continue; }
              const ii = (y * W + x) * 4;
              lum[d + r] = luma(data[ii], data[ii + 1], data[ii + 2]);
            }
            let bestD = null, bestG = 0;
            for (let d = -14; d <= 9; d++) {
              const idx = d + r;
              const preL = 0.5 * (lum[idx - 2] + lum[idx - 3]);
              const postL = 0.5 * (lum[idx + 2] + lum[idx + 3]);
              const g = postL - preL;
              if (preL < 45 && postL > 85 && g > bestG) { bestG = g; bestD = d; }
            }
            let maxOutNear = 0;
            if (bestD !== null) {
              for (let k = 2; k <= 6; k++) {
                const p = base + dir * (bestD - k);
                if (p < 0 || p >= W) continue;
                const ii = (y * W + p) * 4;
                const l = luma(data[ii], data[ii + 1], data[ii + 2]);
                if (l > maxOutNear) maxOutNear = l;
              }
            }
            if (bestD === null || maxOutNear >= 50) {
              if (rows.length >= 3) { hitBumper = true; break; }
              continue;
            }
            const idx = bestD + r;
            const preL = 0.5 * (lum[idx - 2] + lum[idx - 3]);
            const postL = 0.5 * (lum[idx + 2] + lum[idx + 3]);
            const midL = 0.5 * (preL + postL);
            let sub = bestD;
            for (let d = bestD - 2; d <= bestD + 1; d++) {
              const a = lum[d + r], b = lum[d + 1 + r];
              if (a <= midL && b >= midL && b > a) { sub = d + (midL - a) / (b - a); break; }
            }
            const shRow = (base + dir * sub) - xPred;
            rows.push({ sh: shRow, inward: dir * shRow });
          }
          const clean = hitBumper && rows.length >= 5 ? rows.slice(0, rows.length - 2) : rows;
          if (clean.length < 3) return null;
          const tail = clean.slice(Math.max(0, clean.length - 5));
          const medIn = median(tail.map((x) => x.inward));
          const flat = tail.filter((x) => Math.abs(x.inward - medIn) <= 0.75);
          if (flat.length < 3) return null;
          const last3 = tail.slice(-3);
          const slope3 = Math.abs(last3[2].inward - last3[0].inward);
          if (slope3 > 0.85) return null;
          return { sh: median(flat.map((x) => x.sh)), n: clean.length, flatN: flat.length, slope3 };
        };
        // Prefer the straight zone past the corner curve (0.035); only reach closer to the corner (0.024)
        // when a low- or high-riding card pushes the acrylic bumper right up to 0.035 (e.g. Hitmonlee LC).
        const scanEnd = (fromTop) => scanRange(fromTop, 0.035) || scanRange(fromTop, 0.024);
        const top = scanEnd(true);
        const bot = scanEnd(false);
        let sh = null;
        if (top && bot) {
          if (Math.abs(top.sh - bot.sh) > 5.5) return null;
          sh = 0.5 * (top.sh + bot.sh);
        } else if (top || bot) {
          // Single-notch fallback when one end is completely occluded by the bumper (requires high flatness)
          const one = top || bot;
          if (one.n < 5 || one.flatN < 4 || one.slope3 > 0.65) return null;
          sh = one.sh;
        } else {
          return null;
        }
        return dir * sh < 0 && Math.abs(sh) <= 11.5 ? sh : null;
      };
  
      const shL = calibrateNotchLR("L", 1);
      const shR = calibrateNotchLR("R", -1);
      if (shL !== null || shR !== null) {
        const curL = outFits.L.at(midY), curR = outFits.R.at(midY);
        const newL = curL + (shL ?? 0), newR = curR + (shR ?? 0);
        const oldLR = Math.abs((curR - curL) / cardH0 - 63 / 88);
        const newLR = Math.abs((newR - newL) / cardH0 - 63 / 88);
        if (newLR <= 0.012 || newLR <= oldLR + 0.004) {
          if (shL !== null) outFits.L.a += shL;
          if (shR !== null) outFits.R.a += shR;
        }
      }
    }
  
    // Emit axis-aligned (0° skew) outer & inner indicator lines centered on each side's exact midpoint
    for (const side of ["L", "R", "T", "B"]) {
      const calOut = outFits[side];
      const chosen = innerBags[side]?.chosen;
      if (!calOut || !chosen) { sides[side] = null; continue; }
      const isLR = side === "L" || side === "R";
      const midT = isLR ? midY : midX;
      const bRef = isLR ? -thetaOut : thetaOut;
      const outMid = calOut.at(midT);
      const inRef = chosen.inFit.pts && chosen.inFit.pts.length >= 6
        ? (fitLineWithFixedSlope(chosen.inFit.pts, bRef, 2.0) || chosen.inFit)
        : chosen.inFit;
      const inMid = inRef.at(midT);
      const outFit = { ...calOut, a: outMid, b: 0, at() { return this.a; } };
      const inFit = { ...inRef, a: inMid, b: 0, at() { return this.a; } };
      const rawMargin = Math.abs(inMid - outMid);
  
      sides[side] = {
        outFit,
        inFit,
        outMid,
        inMid,
        margin: rawMargin,
        slope: 0,
        inlierFrac: Math.min(outFit.inlierFrac, inFit.inlierFrac),
        mad: Math.max(outFit.mad, inFit.mad),
        peakScore: +chosen.peakScore.toFixed(2),
        hits: Math.min(outFit.count, inFit.count),
      };
    }
  
    // Open-bottom 3-border card support (e.g. 1997 Carddass): L, R, T all have clean borders AND outer B edge exists,
    // but bottom has no inner frame border (banner/artwork extends to bottom edge). Compare T margin against avg(L, R)!
    const openBottom = Boolean(sides.L && sides.R && sides.T && !sides.B && outFits.B);
    if (!openBottom && (!sides.L || !sides.R || !sides.T || !sides.B)) {
      return { ok: false, reason: "missing_side", borderType, borderRGB: borderRGB.map((v) => Math.round(v)), slab, sides };
    }
  
    const cardW = sides.R.outMid - sides.L.outMid;
    const cardH = (openBottom ? outFits.B.at(midX) : sides.B.outMid) - sides.T.outMid;
    const aspect = cardW / cardH;
    const aspectErr = Math.min(Math.abs(aspect - 63 / 88), Math.abs(aspect - 59 / 86));
  
    const lrSum = sides.L.margin + sides.R.margin;
    const refLR = 0.5 * lrSum;
    const effBotMargin = openBottom ? refLR : sides.B.margin;
    const tbSum = sides.T.margin + effBotMargin;
    const lrLeft = sides.L.margin / lrSum;
    const lrRight = sides.R.margin / lrSum;
    const tbTop = sides.T.margin / tbSum;
    const tbBottom = effBotMargin / tbSum;
  
    const lrBorderFrac = lrSum / cardW;
    const tbBorderFrac = tbSum / cardH;
  
    const activeSides = openBottom ? [sides.L, sides.R, sides.T] : [sides.L, sides.R, sides.T, sides.B];
    const minInlier = Math.min(...activeSides.map((s) => s.inlierFrac));
    const maxMad = Math.max(...activeSides.map((s) => s.mad));
    const ok = aspectErr < 0.045 && minInlier >= 0.32 && maxMad < 3.5;
  
    return {
      ok,
      reason: ok ? null : aspectErr >= 0.045 ? `bad_aspect(${aspect.toFixed(3)})` : `noisy(inlier=${minInlier.toFixed(2)},mad=${maxMad.toFixed(2)})`,
      mode: openBottom ? "open_bottom_3side" : "standard_4side",
      borderType,
      borderRGB: borderRGB.map((v) => Math.round(v)),
      slab,
      cardW: +cardW.toFixed(1),
      cardH: +cardH.toFixed(1),
      aspect: +aspect.toFixed(4),
      rotationDeg: 0,
      printTwistDeg: 0,
      lrBorderFrac: +lrBorderFrac.toFixed(4),
      tbBorderFrac: +tbBorderFrac.toFixed(4),
      margins: {
        L: +sides.L.margin.toFixed(2),
        R: +sides.R.margin.toFixed(2),
        T: +sides.T.margin.toFixed(2),
        B: openBottom ? null : +sides.B.margin.toFixed(2),
      },
      lr: [+(lrLeft * 100).toFixed(1), +(lrRight * 100).toFixed(1)],
      tb: [+(tbTop * 100).toFixed(1), +(tbBottom * 100).toFixed(1)],
      worst: +Math.max(lrLeft * 100, lrRight * 100, tbTop * 100, tbBottom * 100).toFixed(1),
      confidence: +clamp(minInlier * (1 - maxMad / 8) * (1 - aspectErr * 10), 0, 1).toFixed(3),
      sides: openBottom ? { ...sides, B: { outFit: { ...outFits.B, a: outFits.B.at(midX), b: 0, at() { return this.a; } }, inFit: null, outMid: outFits.B.at(midX), inMid: null, margin: null, slope: 0, inlierFrac: outFits.B.inlierFrac, mad: outFits.B.mad, hits: outFits.B.count } } : sides,
    };
  }
  
  // Auto-detect whether a PSA slab scan is the front (red PSA header) or back (blue/black header + QR)
  function detectSlabSide(img) {
    const { width: W, height: H, data } = img;
    const y0 = Math.round(H * 0.04), y1 = Math.round(H * 0.18);
    const x0 = Math.round(W * 0.08), x1 = Math.round(W * 0.92);
    let red = 0, total = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const i = (y * W + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (r > 140 && r - g > 55 && r - b > 55) red++;
        total++;
      }
    }
    return total && red / total > 0.015 ? "front" : "back";
  }
  
  // Convenience entry point for browser / CLI: auto-detects front vs back or uses explicit side
  function analyzeCentering(img, side = "auto") {
    const resolved = side === "auto" ? detectSlabSide(img) : side;
    const res = resolved === "front" ? analyzeFront(img) : analyzeBack(img);
    return { side: resolved, ...res };
  }

  return { detectSlabBox, analyzeFront, analyzeBack, detectSlabSide, analyzeCentering };
})();
