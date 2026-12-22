#!/usr/bin/env node
/**
 * Reproducible, zero-dependency generator for the Slab Toolkit demo animation.
 *
 * Reads locally cached, pre-optimized card images from assets/demo-cards/*.jpg
 * and embeds them as base64 data URIs inside fake PSA-style acrylic slabs and
 * fake eBay listing tiles so the generated SVG is 100% offline-reproducible
 * and plays natively inside GitHub README.md <img> tags and all modern browsers.
 *
 * Outputs:
 *   1. assets/demo.svg — self-contained animated SVG (pure CSS @keyframes,
 *      zero <script>, zero external network URLs).
 *   2. Optional interactive HTML preview (--preview [outputPath]) with Play/Pause,
 *      Restart, Speed (0.5x / 1x / 1.5x), and live 6-beat timeline scrubber.
 *
 * Usage:
 *   node scripts/generate-demo.mjs
 *   node scripts/generate-demo.mjs --preview scratch/slab_toolkit_demo_preview.html
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const CARDS_DIR = path.join(ROOT_DIR, 'assets', 'demo-cards');

// ---------------------------------------------------------------------------
// DEMO_CONFIG — Single source of truth for all visual & choreography knobs
// ---------------------------------------------------------------------------
export const DEMO_CONFIG = {
  // Stage dimensions (pixels / SVG viewBox)
  width: 960,
  height: 580,

  // Full 6-beat animation loop length in seconds
  durationSec: 14.0,

  // Normalized timing stops (0..100 % of durationSec):
  //   Beat 1 (0–14.6%):    Zoomed-in hero Charizard + barcode scan sweep (~2.04s)
  //   Beat 2 (14.6–22.5%): Cert revealed without filter -> BLUE badge (#0969da), 0px border (~1.11s)
  //   Beat 3 (22.5–39.7%): Zoom out to full 4x2 unfiltered grid (7 blue PSA slabs + 1 raw card) (~2.41s)
  //   Beat 4 (39.7–58.9%): Slab Toolkit panel opens; user types PSA from & PSA to range (~2.69s)
  //   Beat 5 (58.9–68.7%): Panel closes; 2 in-range flip BLUE->GREEN, 5 dim + ~0.70s pause (~1.37s)
  //   Beat 6 (68.7–100%):  Near-linear 1.90s scroll down to Rows 3–4 + live scan + ~1.09s hold & 0.74s loop
  beats: {
    beat1End: 14.6,
    scanSweepStart: 2.2,
    scanSweepMid: 8.0,
    scanSweepEnd: 13.4,
    barcodeLockStart: 13.4,
    barcodeLockPeak: 15.0,
    barcodeLockFade: 21.6,
    heroRevealAt: 14.6,

    zoomOutStart: 22.5,
    zoomOutEnd: 33.9,
    gridStaggerStart: 25.4,
    gridStaggerStep: 1.38,
    fabRevealStart: 31.2,
    fabRevealEnd: 35.2,
    beat3End: 39.7,

    panelOpenStart: 40.1,
    panelOpenEnd: 43.7,
    fromTypeStart: 44.6,
    fromTypeEnd: 50.8,
    toTypeStart: 51.8,
    toTypeEnd: 58.0,
    beat4End: 58.9,

    filterApplyAt: 58.9,
    panelCloseStart: 60.4,
    panelCloseEnd: 63.7,
    beat5End: 68.7,

    scrollStart: 68.7,
    scrollEnd: 82.3,
    row34StaggerStart: 75.4,
    row34StaggerStep: 1.25,

    holdEnd: 94.7,
    loopVeilIn: 97.0,
    loopResetAt: 97.4,
    loopVeilOutStart: 97.8,
    loopEnd: 100.0,
  },

  // Camera framing & scroll settings
  camera: {
    heroCardIndex: 1, // 0..7 in top 4x2 grid (1 = Row 0, Col 1 -> centered with neighbors peeking)
    heroZoom: 2.30,   // Hero close-up scale factor
    gridZoom: 1.0,    // Full 4x2 grid scale factor
    heroOffsetX: 0,
    heroOffsetY: 2,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    scrollEasing: 'cubic-bezier(0.20, 0.08, 0.80, 0.92)', // gentle feathering with steady near-linear glide
  },

  // Grid geometry (4 columns x 4 rows; 2 rows visible per viewport, scroll reveals Rows 3–4)
  layout: {
    headerHeight: 78,
    gridTop: 88,
    gridMarginX: 24,
    cols: 4,
    rows: 4,
    visibleRows: 2,
    gapX: 16,
    gapY: 14,
    cardHeight: 226,
    cardRadius: 10,
    scrollDistance: 480, // 2 * (cardHeight + gapY) = exact 2-row page scroll
  },

  // Simulated eBay search & Slab Toolkit filter range applied in Beat 4
  searchQuery: 'pokemon holo psa 9',
  resultCount: 128,
  psaRange: {
    min: 140000000,
    max: 150000000,
  },

  // Exact Slab Toolkit UI tokens from src/ui/dom.js and src/ebay/ui.js
  ui: {
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif',
    monoFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    noRangeBlue: '#0969da',   // .psa-cf-norange
    matchGreen: '#1a7f37',    // .psa-cf-match
    matchBorderPx: 0,         // 0 = off (matches Slab Toolkit's 0px default)
    scanBadgeBg: 'rgba(0, 0, 0, 0.60)',
    mutedBadgeBg: 'rgba(90, 90, 90, 0.76)',
    badgeText: '#ffffff',
    dimmedOpacity: 0.30,      // matches .psa-cf-card-nomatch (.28)
    dimmedGrayscale: '65%',   // matches .psa-cf-card-nomatch grayscale(65%)
    fabBg: '#1f2328',
    fabLabel: 'PSA Certs',
    ebayBlue: '#3665f3',
    pageBg: '#f7f8fa',
    cardBg: '#ffffff',
    cardBorder: '#e2e6ea',
    photoBg: '#f1f3f6',
  },

  // 16 classic WOTC/Neo Pokemon cards (4 rows x 4 cols) inside fake slabs & fake eBay listings.
  // Rows 0–1 (idx 0..7): visible initially; Rows 2–3 (idx 8..15): revealed on Beat 6 scroll down.
  // slabStyle: 'psa' (fake PSA acrylic slab) | 'raw' (raw card in clear toploader -> No cert found)
  cards: [
    // --- Row 0 ---
    {
      id: 'blastoise',
      imageFile: 'blastoise.jpg',
      year: '1999',
      name: 'Blastoise',
      cardNum: '#2',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Base Set #2', 'Blastoise Holo PSA 9 Mint'],
      price: '$685.00',
      shipping: 'Free shipping · Buy It Now',
      cert: '84129043',
      slabStyle: 'psa',
      staggerOrder: 1,
    },
    {
      id: 'charizard',
      imageFile: 'charizard.jpg',
      year: '1999',
      name: 'Charizard',
      cardNum: '#4',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Base Set #4', 'Charizard Holo PSA 9 Mint'],
      price: '$2,450.00',
      shipping: '+$14.95 shipping · Buy It Now',
      cert: '142857190',
      slabStyle: 'psa',
      staggerOrder: 0, // Hero card (in-range match #1)
    },
    {
      id: 'venusaur',
      imageFile: 'venusaur.jpg',
      year: '1999',
      name: 'Venusaur',
      cardNum: '#15',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Base Set #15', 'Venusaur Holo PSA 9 Mint'],
      price: '$440.00',
      shipping: 'Free shipping · or Best Offer',
      cert: '91204988',
      slabStyle: 'psa',
      staggerOrder: 2,
    },
    {
      id: 'gengar',
      imageFile: 'gengar.jpg',
      year: '1999',
      name: 'Gengar',
      cardNum: '#5',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Fossil #5', 'Gengar Holo PSA 9 Mint'],
      price: '$395.00',
      shipping: '+$5.95 shipping · Buy It Now',
      cert: '73518422',
      slabStyle: 'psa',
      staggerOrder: 4,
    },

    // --- Row 1 ---
    {
      id: 'umbreon',
      imageFile: 'umbreon.jpg',
      year: '2001',
      name: 'Umbreon',
      cardNum: '#13',
      gradeLabel: 'MINT 9',
      titleLines: ['2001 Neo Discovery #13', 'Umbreon Holo PSA 9 Mint'],
      price: '$820.00',
      shipping: '+$7.50 shipping · Buy It Now',
      cert: '69541207',
      slabStyle: 'psa',
      staggerOrder: 3,
    },
    {
      id: 'mewtwo',
      imageFile: 'mewtwo.jpg',
      year: '1999',
      name: 'Mewtwo',
      cardNum: '#10',
      gradeLabel: 'RAW',
      titleLines: ['1999 Pokemon Base Set #10', 'Mewtwo Holo NM (PSA 9?)'],
      price: '$215.00',
      shipping: 'Free shipping · or Best Offer',
      cert: null,
      slabStyle: 'raw',
      staggerOrder: 5,
    },
    {
      id: 'lugia',
      imageFile: 'lugia.jpg',
      year: '2000',
      name: 'Lugia',
      cardNum: '#9',
      gradeLabel: 'MINT 9',
      titleLines: ['2000 Pokemon Neo Genesis #9', 'Lugia Holo PSA 9 Mint'],
      price: '$1,290.00',
      shipping: 'Free shipping · Buy It Now',
      cert: '148302115',
      slabStyle: 'psa',
      staggerOrder: 6, // In-range match #2
    },
    {
      id: 'shining-gyarados',
      imageFile: 'shining-gyarados.jpg',
      year: '2001',
      name: 'Shining Gyarados',
      cardNum: '#65',
      gradeLabel: 'MINT 9',
      titleLines: ['2001 Neo Revelation #65', 'Shining Gyarados PSA 9'],
      price: '$1,150.00',
      shipping: '+$9.95 shipping · Buy It Now',
      cert: '157203194',
      slabStyle: 'psa',
      staggerOrder: 7,
    },

    // --- Row 2 (revealed on Beat 6 scroll down) ---
    {
      id: 'alakazam',
      imageFile: 'alakazam.jpg',
      year: '1999',
      name: 'Alakazam',
      cardNum: '#1',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Base Set #1', 'Alakazam Holo PSA 9 Mint'],
      price: '$265.00',
      shipping: 'Free shipping · Buy It Now',
      cert: '61820495',
      slabStyle: 'psa',
      staggerOrder: 1,
    },
    {
      id: 'dragonite',
      imageFile: 'dragonite.jpg',
      year: '1999',
      name: 'Dragonite',
      cardNum: '#4',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Fossil #4', 'Dragonite Holo PSA 9 Mint'],
      price: '$495.00',
      shipping: 'Free shipping · Buy It Now',
      cert: '144920381',
      slabStyle: 'psa',
      staggerOrder: 2, // In-range match #3
    },
    {
      id: 'jolteon',
      imageFile: 'jolteon.jpg',
      year: '1999',
      name: 'Jolteon',
      cardNum: '#4',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Jungle #4', 'Jolteon Holo PSA 9 Mint'],
      price: '$240.00',
      shipping: '+$4.99 shipping · Buy It Now',
      cert: '119402873',
      slabStyle: 'psa',
      staggerOrder: 3,
    },
    {
      id: 'zapdos',
      imageFile: 'zapdos.jpg',
      year: '1999',
      name: 'Zapdos',
      cardNum: '#16',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Base Set #16', 'Zapdos Holo PSA 9 Mint'],
      price: '$290.00',
      shipping: 'Free shipping · or Best Offer',
      cert: '88410294',
      slabStyle: 'psa',
      staggerOrder: 4,
    },

    // --- Row 3 (revealed on Beat 6 scroll down) ---
    {
      id: 'flareon',
      imageFile: 'flareon.jpg',
      year: '1999',
      name: 'Flareon',
      cardNum: '#3',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Jungle #3', 'Flareon Holo PSA 9 Mint'],
      price: '$235.00',
      shipping: '+$4.95 shipping · Buy It Now',
      cert: '97310542',
      slabStyle: 'psa',
      staggerOrder: 5,
    },
    {
      id: 'gyarados',
      imageFile: 'gyarados.jpg',
      year: '1999',
      name: 'Gyarados',
      cardNum: '#6',
      gradeLabel: 'RAW',
      titleLines: ['1999 Pokemon Base Set #6', 'Gyarados Holo NM (PSA 9?)'],
      price: '$145.00',
      shipping: 'Free shipping · or Best Offer',
      cert: null,
      slabStyle: 'raw',
      staggerOrder: 6,
    },
    {
      id: 'vaporeon',
      imageFile: 'vaporeon.jpg',
      year: '1999',
      name: 'Vaporeon',
      cardNum: '#12',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Jungle #12', 'Vaporeon Holo PSA 9 Mint'],
      price: '$275.00',
      shipping: 'Free shipping · Buy It Now',
      cert: '146719024',
      slabStyle: 'psa',
      staggerOrder: 7, // In-range match #4 (unobstructed in Col 2)
    },
    {
      id: 'raichu',
      imageFile: 'raichu.jpg',
      year: '1999',
      name: 'Raichu',
      cardNum: '#14',
      gradeLabel: 'MINT 9',
      titleLines: ['1999 Pokemon Base Set #14', 'Raichu Holo PSA 9 Mint'],
      price: '$310.00',
      shipping: '+$5.45 shipping · Buy It Now',
      cert: '163049182',
      slabStyle: 'psa',
      staggerOrder: 8,
    },
  ],
};

// ---------------------------------------------------------------------------
// Pure deterministic helpers
// ---------------------------------------------------------------------------
function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmt(n, decimals = 2) {
  const s = Number(n).toFixed(decimals);
  return s.replace(/\.?0+$/, '') || '0';
}

function formatNum(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Load a local optimized JPEG from assets/demo-cards/ as a deterministic base64 data URI.
 */
function loadCardDataUri(imageFile) {
  const fullPath = path.join(CARDS_DIR, imageFile);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Missing local card image: ${fullPath}`);
  }
  const buf = fs.readFileSync(fullPath);
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}

/**
 * Cross-platform conservative text width estimator for system sans-serif fonts.
 */
function measureText(text, fontSize, weight = 600) {
  const narrow = new Set('ijlItf1.,:;!| '.split(''));
  const wide = new Set('mwMWGOQ@#%–—'.split(''));
  let units = 0;
  for (const ch of String(text)) {
    if (narrow.has(ch)) units += 0.36;
    else if (wide.has(ch)) units += 0.88;
    else if (ch === '…') units += 1.05;
    else if (ch >= '0' && ch <= '9') units += 0.62;
    else if (ch >= 'A' && ch <= 'Z') units += 0.72;
    else units += 0.59;
  }
  const weightBoost = weight >= 700 ? 1.07 : 1.04;
  return units * fontSize * weightBoost;
}

/**
 * Deterministic Code-128-style barcode bar layout from a cert string.
 */
function generateBarcodeBars(seedStr, totalWidth) {
  const str = String(seedStr || '00000000');
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const modules = [2, 1, 1, 2, 1, 2];
  for (let i = 0; i < 16; i++) {
    hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
    const barW = 1 + (hash % 3);
    hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
    const spW = 1 + (hash % 2);
    modules.push(barW, spW);
  }
  modules.push(2, 1, 2, 1, 2);

  const sum = modules.reduce((a, b) => a + b, 0);
  const unit = totalWidth / sum;
  const bars = [];
  let cursor = 0;
  for (let i = 0; i < modules.length; i++) {
    const w = modules[i] * unit;
    if (i % 2 === 0) {
      bars.push({ x: cursor, w: Math.max(0.55, w) });
    }
    cursor += w;
  }
  return bars;
}

/**
 * Compute grid card bounding boxes (all 4 rows) and hero camera transform coordinates.
 */
function computeGeometry(cfg) {
  const { width, height, layout, camera } = cfg;
  const usableW = width - layout.gridMarginX * 2 - layout.gapX * (layout.cols - 1);
  const cardW = usableW / layout.cols;
  const cardH = layout.cardHeight;

  const rects = cfg.cards.map((_, idx) => {
    const col = idx % layout.cols;
    const row = Math.floor(idx / layout.cols);
    const x = layout.gridMarginX + col * (cardW + layout.gapX);
    const y = layout.gridTop + row * (cardH + layout.gapY);
    return { x, y, w: cardW, h: cardH, cx: x + cardW / 2, cy: y + cardH / 2, col, row };
  });

  const hero = rects[camera.heroCardIndex];
  const s = camera.heroZoom;
  const targetX = width / 2 + (camera.heroOffsetX || 0);
  const targetY = height / 2 + (camera.heroOffsetY || 0);
  const heroTx = targetX - s * hero.cx;
  const heroTy = targetY - s * hero.cy;

  return { cardW, cardH, rects, hero, heroTx, heroTy };
}

/**
 * Resolve each card's unfiltered (Beat 2/3) and filtered (Beat 5/6) badge state.
 */
function resolveCardStates(card, cfg) {
  if (!card.cert || card.slabStyle === 'raw') {
    return {
      hasCert: false,
      unfiltered: { prefix: 'No cert found', cert: '', bg: cfg.ui.mutedBadgeBg, showDollar: true },
      filtered: { prefix: 'No cert found', cert: '', bg: cfg.ui.mutedBadgeBg, showDollar: true },
      isMatch: false,
      dimWhenUnfiltered: true,
      dimWhenFiltered: true,
    };
  }
  const num = Number(card.cert);
  const inRange = num >= cfg.psaRange.min && num <= cfg.psaRange.max;
  return {
    hasCert: true,
    unfiltered: { prefix: 'PSA: ', cert: card.cert, bg: cfg.ui.noRangeBlue, showDollar: true },
    filtered: inRange
      ? { prefix: 'PSA: ', cert: card.cert, bg: cfg.ui.matchGreen, showDollar: true }
      : { prefix: 'Out of range: ', cert: card.cert, bg: cfg.ui.mutedBadgeBg, showDollar: true },
    isMatch: inRange,
    dimWhenUnfiltered: false,
    dimWhenFiltered: !inRange,
  };
}

// ---------------------------------------------------------------------------
// Fake PSA acrylic slab & raw toploader renderers wrapping real card JPEGs
// ---------------------------------------------------------------------------
function renderSlab(card, dataUri, cfg, isHero) {
  const slabW = 84;
  const slabH = 134;

  // Real Pokemon TCG card aspect ratio is 63x88mm (0.716); 66x92 = 0.717 -> zero cropping!
  const cardW = 66;
  const cardH = 92;
  const cardX = (slabW - cardW) / 2; // 9

  if (card.slabStyle === 'raw') {
    // Raw ungraded card inside a clear penny sleeve & blue-tinted rigid toploader (no PSA label/barcode)
    const loaderW = 74;
    const loaderH = 104;
    const loaderX = (slabW - loaderW) / 2;
    const loaderY = 18;
    const imgX = loaderX + (loaderW - cardW) / 2;
    const imgY = loaderY + 7;

    return `
      <g filter="url(#slab-shadow)">
        <!-- Clear rigid toploader outer sleeve -->
        <rect x="${loaderX}" y="${loaderY}" width="${loaderW}" height="${loaderH}" rx="3.2" fill="#e8f1fb" fill-opacity="0.72" stroke="#93c5fd" stroke-width="1.1"/>
        <!-- Inner recessed sleeve edge -->
        <rect x="${loaderX + 2.5}" y="${loaderY + 2.5}" width="${loaderW - 5}" height="${loaderH - 5}" rx="2" fill="#ffffff" fill-opacity="0.45" stroke="#bfdbfe" stroke-width="0.7"/>
        <!-- Top opening lip -->
        <line x1="${loaderX + 3}" y1="${loaderY + 4.5}" x2="${loaderX + loaderW - 3}" y2="${loaderY + 4.5}" stroke="#60a5fa" stroke-width="0.6" opacity="0.55"/>
        <!-- Actual Pokemon card image -->
        <g transform="translate(${imgX}, ${imgY})">
          <image href="${dataUri}" x="0" y="0" width="${cardW}" height="${cardH}" preserveAspectRatio="xMidYMid slice" clip-path="url(#card-img-clip)"/>
          <rect x="0" y="0" width="${cardW}" height="${cardH}" rx="2.6" fill="none" stroke="rgba(15,23,42,0.18)" stroke-width="0.5"/>
        </g>
        <!-- Soft plastic toploader reflection sheen -->
        <path d="M${loaderX + 3} ${loaderY + 3} L${loaderX + 26} ${loaderY + 3} L${loaderX + 10} ${loaderY + loaderH - 3} L${loaderX + 3} ${loaderY + loaderH - 3} Z" fill="#ffffff" opacity="0.16"/>
      </g>`;
  }

  // Fake PSA-style acrylic slab with crisp red-bordered white flip label & miniature Code 128 barcode
  const barcodeW = 54;
  const barcodeBars = generateBarcodeBars(card.cert || '99418273', barcodeW);
  const barcodeRects = barcodeBars
    .map((b) => `<rect x="${fmt(b.x, 2)}" y="0" width="${fmt(b.w, 2)}" height="6.2" fill="#111827"/>`)
    .join('');

  const heroScanEffects = isHero
    ? `
      <!-- Animated optical laser sweep across hero PSA barcode label during Beat 1 -->
      <g clip-path="url(#hero-label-clip)">
        <g class="hero-laser">
          <rect x="-14" y="0" width="14" height="26" fill="url(#laser-trail)"/>
          <line x1="0" y1="0" x2="0" y2="26" stroke="#0969da" stroke-width="1.5" opacity="0.95"/>
          <line x1="0" y1="0" x2="0" y2="26" stroke="#bae6fd" stroke-width="0.6"/>
        </g>
      </g>
      <!-- Crisp blue barcode lock highlight box on Beat 2 decode -->
      <rect class="hero-barcode-lock" x="5.5" y="15.5" width="59" height="9.2" rx="1.4" fill="rgba(9,105,218,0.20)" stroke="#0969da" stroke-width="1.2"/>
    `
    : '';

  const labelTitle = `${card.year} ${card.name.toUpperCase()}`;

  return `
    <g filter="url(#slab-shadow)">
      <!-- Clear outer acrylic case -->
      <rect x="0" y="0" width="${slabW}" height="${slabH}" rx="5.5" fill="url(#acrylic-case)" stroke="#cbd5e1" stroke-width="1.1"/>
      <rect x="3" y="3" width="${slabW - 6}" height="${slabH - 6}" rx="3.5" fill="none" stroke="#ffffff" stroke-width="0.9" opacity="0.9"/>
      <!-- Corner ultrasonic weld tabs -->
      <path d="M3 10 L3 4.5 Q3 3 4.5 3 L10 3" fill="none" stroke="#94a3b8" stroke-width="0.7" opacity="0.5"/>
      <path d="M74 3 L79.5 3 Q81 3 81 4.5 L81 10" fill="none" stroke="#94a3b8" stroke-width="0.7" opacity="0.5"/>
      <path d="M3 124 L3 129.5 Q3 131 4.5 131 L10 131" fill="none" stroke="#94a3b8" stroke-width="0.7" opacity="0.5"/>
      <path d="M74 131 L79.5 131 Q81 131 81 129.5 L81 124" fill="none" stroke="#94a3b8" stroke-width="0.7" opacity="0.5"/>

      <!-- Red-bordered white top flip label (70 x 26) -->
      <g transform="translate(7, 7)">
        <rect x="0" y="0" width="70" height="26" rx="1.8" fill="#ffffff" stroke="#cc1f2b" stroke-width="2.1"/>
        <rect x="2.1" y="2.1" width="65.8" height="21.8" rx="0.8" fill="none" stroke="#cc1f2b" stroke-width="0.4" opacity="0.45"/>
        <text x="4.5" y="7.8" font-size="3.4" font-weight="700" fill="#111827" font-family="${esc(cfg.ui.fontFamily)}">${esc(labelTitle)}</text>
        <text x="65.5" y="7.8" font-size="3.8" font-weight="800" fill="#111827" text-anchor="end" font-family="${esc(cfg.ui.fontFamily)}">${esc(card.gradeLabel)}</text>
        <text x="4.5" y="12.6" font-size="3.1" font-weight="600" fill="#475569" font-family="${esc(cfg.ui.fontFamily)}">${esc(card.cardNum)} HOLO</text>
        <text x="65.5" y="12.6" font-size="3.4" font-weight="700" fill="#1e293b" text-anchor="end" font-family="${esc(cfg.ui.monoFamily)}">${esc(card.cert)}</text>
        <g transform="translate(8, 17)">
          ${barcodeRects}
        </g>
        ${heroScanEffects}
      </g>

      <!-- Recessed card tray holding the actual Pokemon card -->
      <rect x="${cardX - 1.5}" y="35.5" width="${cardW + 3}" height="${cardH + 3}" rx="3.4" fill="#f8fafc" stroke="#cbd5e1" stroke-width="0.75"/>
      <g transform="translate(${cardX}, 37)">
        <image href="${dataUri}" x="0" y="0" width="${cardW}" height="${cardH}" preserveAspectRatio="xMidYMid slice" clip-path="url(#card-img-clip)"/>
        <rect x="0" y="0" width="${cardW}" height="${cardH}" rx="2.6" fill="none" stroke="rgba(15,23,42,0.16)" stroke-width="0.5"/>
      </g>

      <!-- Subtle diagonal acrylic reflection sheen -->
      <path d="M5 4 L29 4 L8 130 L5 130 Z" fill="#ffffff" opacity="0.13"/>
    </g>`;
}

/**
 * Render a Slab Toolkit badge pill (exact style from src/ui/dom.js).
 */
function renderBadgePill({ prefix, cert, bg, showDollar, isScanning }, cfg) {
  const fontSize = 9.8;
  const padX = 7.2;
  const h = 19;
  const r = 5.5;
  const dollarSize = 13.0;
  const dollarGap = 5.0;

  const prefixW = measureText(prefix, fontSize, 600);
  const certW = cert ? measureText(cert, fontSize, 600) : 0;
  const dotSpace = isScanning ? 9.5 : 0;
  const textW = prefixW + certW;
  const pillW = Math.ceil(
    padX * 2 + dotSpace + textW + (showDollar ? dollarGap + dollarSize : 0) + 4,
  );

  const textStartX = padX + dotSpace;

  const scanDot = isScanning
    ? `<circle class="scan-dot" cx="${fmt(padX + 2.6)}" cy="${fmt(h / 2)}" r="2.3" fill="#58a6ff"/>`
    : '';

  const textContent = cert
    ? `${esc(prefix)}<tspan text-decoration="underline">${esc(cert)}</tspan>`
    : esc(prefix);

  // Exact $ icon from makeDollarIcon() in src/ui/dom.js
  const dollarBtnX = pillW - padX - dollarSize + 1.5;
  const dollarBtnY = (h - dollarSize) / 2;
  const dollarBtn = showDollar
    ? `
      <g transform="translate(${fmt(dollarBtnX)}, ${fmt(dollarBtnY)})">
        <circle cx="${fmt(dollarSize / 2)}" cy="${fmt(dollarSize / 2)}" r="${fmt(dollarSize / 2 - 0.5)}" fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.48)" stroke-width="0.95"/>
        <g transform="translate(2.35, 2.35) scale(0.345)" fill="none" stroke="#ffffff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 2v20"/>
          <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>
        </g>
      </g>`
    : '';

  return `
    <g filter="url(#badge-shadow)">
      <rect x="0" y="0" width="${pillW}" height="${h}" rx="${r}" fill="${bg}"/>
      ${scanDot}
      <text x="${fmt(textStartX)}" y="12.9" font-size="${fontSize}" font-weight="600" letter-spacing="0.1" fill="${cfg.ui.badgeText}" font-family="${esc(cfg.ui.fontFamily)}">${textContent}</text>
      ${dollarBtn}
    </g>`;
}

// ---------------------------------------------------------------------------
// Authentic Slab Toolkit floating settings panel (Beat 4)
// Matches #psa-cf-panel from src/ui/dom.js & buildPanel() from src/ebay/ui.js
// ---------------------------------------------------------------------------
function renderSettingsPanel(cfg) {
  const { width, height, ui, psaRange } = cfg;
  const panelW = 292;
  const panelH = 266;
  const panelX = width - panelW - 16;
  const panelY = height - panelH - 58;

  const minStr = String(psaRange.min);
  const maxStr = String(psaRange.max);
  const fieldW = 124;
  const fieldH = 28;
  const graders = [
    { label: 'PSA', active: true, w: 46 },
    { label: 'TAG', active: false, w: 46 },
    { label: 'CGC', active: false, w: 48 },
    { label: 'ACE', active: false, w: 46 },
  ];

  let pillX = 16;
  const pillsSvg = graders
    .map((g) => {
      const out = `
        <g transform="translate(${pillX}, 56)">
          <rect x="0" y="0" width="${g.w}" height="24" rx="12" fill="${g.active ? '#1f2328' : '#f6f8fa'}" stroke="${g.active ? '#1f2328' : '#d0d7de'}" stroke-width="1"/>
          <text x="${g.w / 2}" y="15.5" font-size="11.5" font-weight="600" fill="${g.active ? '#ffffff' : '#59636e'}" text-anchor="middle" font-family="${esc(ui.fontFamily)}">${g.label}</text>
        </g>`;
      pillX += g.w + 6;
      return out;
    })
    .join('');

  return `
    <!-- Floating Slab Toolkit settings panel (exact #psa-cf-panel layout from src/ebay/ui.js) -->
    <g id="psa-panel">
      <g transform="translate(${panelX}, ${panelY})">
        <rect x="0" y="0" width="${panelW}" height="${panelH}" rx="12" fill="#ffffff" stroke="#d0d7de" stroke-width="1" filter="url(#panel-shadow)"/>

        <text x="16" y="27" font-size="15.5" font-weight="700" fill="#1f2328" font-family="${esc(ui.fontFamily)}">Slab Toolkit</text>
        <text x="16" y="48" font-size="11.5" font-weight="600" fill="#1f2328" font-family="${esc(ui.fontFamily)}">Graders</text>
        ${pillsSvg}

        <text x="16" y="102" font-size="11.5" font-weight="600" fill="#1f2328" font-family="${esc(ui.fontFamily)}">PSA from</text>
        <text x="152" y="102" font-size="11.5" font-weight="600" fill="#1f2328" font-family="${esc(ui.fontFamily)}">PSA to</text>

        <!-- PSA from input -->
        <g transform="translate(16, 108)">
          <rect x="0" y="0" width="${fieldW}" height="${fieldH}" rx="6" fill="#ffffff" stroke="#d0d7de" stroke-width="1"/>
          <rect class="input-from-focus" x="0" y="0" width="${fieldW}" height="${fieldH}" rx="6" fill="none" stroke="${ui.noRangeBlue}" stroke-width="2"/>
          <text class="input-from-ph" x="8" y="18.2" font-size="12" fill="#8b949e" font-family="${esc(ui.fontFamily)}">no minimum</text>
          <g clip-path="url(#input-field-clip)">
            <text class="input-from-val" x="8" y="18.2" font-size="12.5" font-weight="600" fill="#1f2328" font-family="${esc(ui.monoFamily)}">${esc(minStr)}</text>
            <g class="input-from-mask">
              <rect x="8" y="3" width="110" height="22" fill="#ffffff"/>
              <rect class="input-from-caret" x="8.5" y="6" width="1.6" height="16" rx="0.6" fill="${ui.noRangeBlue}"/>
            </g>
          </g>
        </g>

        <!-- PSA to input -->
        <g transform="translate(152, 108)">
          <rect x="0" y="0" width="${fieldW}" height="${fieldH}" rx="6" fill="#ffffff" stroke="#d0d7de" stroke-width="1"/>
          <rect class="input-to-focus" x="0" y="0" width="${fieldW}" height="${fieldH}" rx="6" fill="none" stroke="${ui.noRangeBlue}" stroke-width="2"/>
          <text class="input-to-ph" x="8" y="18.2" font-size="12" fill="#8b949e" font-family="${esc(ui.fontFamily)}">no maximum</text>
          <g clip-path="url(#input-field-clip)">
            <text class="input-to-val" x="8" y="18.2" font-size="12.5" font-weight="600" fill="#1f2328" font-family="${esc(ui.monoFamily)}">${esc(maxStr)}</text>
            <g class="input-to-mask">
              <rect x="8" y="3" width="110" height="22" fill="#ffffff"/>
              <rect class="input-to-caret" x="8.5" y="6" width="1.6" height="16" rx="0.6" fill="${ui.noRangeBlue}"/>
            </g>
          </g>
        </g>

        <!-- Badge size & Border size controls -->
        <text x="16" y="158" font-size="11.5" font-weight="600" fill="#1f2328" font-family="${esc(ui.fontFamily)}">Badge size</text>
        <text x="${panelW - 16}" y="158" font-size="11" fill="#59636e" text-anchor="end" font-family="${esc(ui.fontFamily)}">1.5×</text>
        <rect x="16" y="165" width="${panelW - 32}" height="4" rx="2" fill="#e5e7eb"/>
        <rect x="16" y="165" width="112" height="4" rx="2" fill="${ui.noRangeBlue}"/>
        <circle cx="128" cy="167" r="6" fill="#ffffff" stroke="${ui.noRangeBlue}" stroke-width="2"/>

        <text x="16" y="191" font-size="11.5" font-weight="600" fill="#1f2328" font-family="${esc(ui.fontFamily)}">Border size</text>
        <text x="${panelW - 16}" y="191" font-size="11" fill="#59636e" text-anchor="end" font-family="${esc(ui.fontFamily)}">${ui.matchBorderPx === 0 ? '0px (off)' : `${ui.matchBorderPx}px`}</text>
        <rect x="16" y="198" width="${panelW - 32}" height="4" rx="2" fill="#e5e7eb"/>
        ${
          ui.matchBorderPx > 0
            ? `<rect x="16" y="198" width="${Math.round(((panelW - 32) * Math.min(10, ui.matchBorderPx)) / 10)}" height="4" rx="2" fill="${ui.noRangeBlue}"/>`
            : ''
        }
        <circle cx="${16 + Math.round(((panelW - 32) * Math.min(10, Math.max(0, ui.matchBorderPx))) / 10)}" cy="200" r="6" fill="#ffffff" stroke="${ui.noRangeBlue}" stroke-width="2"/>

        <g transform="translate(16, 222)">
          <rect x="0" y="0" width="58" height="28" rx="6" fill="#f6f8fa" stroke="#d0d7de" stroke-width="1"/>
          <text x="29" y="18" font-size="12" font-weight="600" fill="#1f2328" text-anchor="middle" font-family="${esc(ui.fontFamily)}">Close</text>
        </g>
      </g>
    </g>`;
}

// ---------------------------------------------------------------------------
// CSS @keyframes generator (pure CSS, zero JS, 100% browser-consistent)
// ---------------------------------------------------------------------------
function buildAnimationCss(cfg, geom) {
  const b = cfg.beats;
  const d = `${cfg.durationSec}s`;
  const heroTransform = `translate(${fmt(geom.heroTx, 2)}px, ${fmt(geom.heroTy, 2)}px) scale(${fmt(cfg.camera.heroZoom, 3)})`;
  const gridTransform = `translate(0px, 0px) scale(${fmt(cfg.camera.gridZoom, 3)})`;
  const scrollDist = cfg.layout.scrollDistance;
  const resetPre = fmt(b.loopResetAt - 0.15, 2);
  const resetAt = fmt(b.loopResetAt, 2);

  const heroIdx = cfg.camera.heroCardIndex;
  const fApply = b.filterApplyAt;
  const useBorders = cfg.ui.matchBorderPx > 0;

  // Per-card choreography CSS for all 16 cards (Rows 0–1 unfiltered->filtered; Rows 2–3 scan on scroll!)
  const cardCss = cfg.cards
    .map((card, idx) => {
      const st = resolveCardStates(card, cfg);
      const isHero = idx === heroIdx;
      const isBelowFold = idx >= cfg.layout.cols * cfg.layout.visibleRows;
      const rules = [];

      if (isBelowFold) {
        // Rows 2–3: start in Scanning... as they scroll into view (mimicking IntersectionObserver),
        // then resolve directly into their filtered state (green match or dimmed out-of-range / raw)!
        const tStart = b.row34StaggerStart + (card.staggerOrder - 1) * b.row34StaggerStep;
        const tSwap = fmt(tStart, 2);
        const tSwapOut = fmt(tStart + 0.45, 2);
        const tPopMid = fmt(tStart + 1.35, 2);
        const tPopEnd = fmt(tStart + 2.35, 2);
        const tDimEnd = fmt(tStart + 2.8, 2);

        rules.push(`
@keyframes c${idx}-scan-out {
  0%, ${tSwap}% { opacity: 1; }
  ${tSwapOut}%, ${resetPre}% { opacity: 0; }
  ${resetAt}%, 100% { opacity: 1; }
}
.card-${idx}-badge-scan {
  animation: c${idx}-scan-out ${d} linear infinite;
}
@keyframes c${idx}-final-badge {
  0%, ${tSwapOut}% { opacity: 0; transform: translate(0px, -2px) scale(0.92); }
  ${tPopMid}% { opacity: 1; transform: translate(0px, 0px) scale(1.04); }
  ${tPopEnd}%, ${resetPre}% { opacity: 1; transform: translate(0px, 0px) scale(1); }
  ${resetAt}%, 100% { opacity: 0; transform: translate(0px, -2px) scale(0.92); }
}
.card-${idx}-badge-final {
  opacity: 0;
  transform-origin: 0px 0px;
  animation: c${idx}-final-badge ${d} ease-out infinite;
}`);

        if (st.dimWhenFiltered) {
          rules.push(`
@keyframes c${idx}-dim {
  0%, ${tSwapOut}% { opacity: 1; filter: grayscale(0%); }
  ${tDimEnd}%, ${resetPre}% { opacity: ${cfg.ui.dimmedOpacity}; filter: grayscale(${cfg.ui.dimmedGrayscale}); }
  ${resetAt}%, 100% { opacity: 1; filter: grayscale(0%); }
}
.card-${idx}-body {
  animation: c${idx}-dim ${d} ease-out infinite;
}`);
        } else if (st.isMatch && useBorders) {
          rules.push(`
@keyframes c${idx}-border-green {
  0%, ${tSwapOut}% { opacity: 0; }
  ${tPopEnd}%, ${resetPre}% { opacity: 1; }
  ${resetAt}%, 100% { opacity: 0; }
}
.card-${idx}-border-green {
  opacity: 0;
  animation: c${idx}-border-green ${d} ease-out infinite;
}`);
        }
        return rules.join('\n');
      }

      // Rows 0–1: Beat 2/3 unfiltered blue (or raw dimmed) -> Beat 5 filtered green / dimmed out-of-range
      const tStart = isHero
        ? b.heroRevealAt
        : b.gridStaggerStart + (card.staggerOrder - 1) * b.gridStaggerStep;
      const tSwap = fmt(tStart, 2);
      const tSwapOut = fmt(tStart + 0.45, 2);
      const tPopMid = fmt(tStart + 1.35, 2);
      const tPopEnd = fmt(tStart + 2.35, 2);
      const tDim3End = fmt(tStart + 2.75, 2);

      const fOffset = isHero ? 0 : (idx % 4) * 0.28 + Math.floor(idx / 4) * 0.35;
      const fStart = fmt(fApply + fOffset, 2);
      const fOut = fmt(fApply + fOffset + 0.45, 2);
      const fMid = fmt(fApply + fOffset + 1.35, 2);
      const fEnd = fmt(fApply + fOffset + 2.35, 2);
      const fDimEnd = fmt(fApply + fOffset + 3.1, 2);

      rules.push(`
@keyframes c${idx}-scan-out {
  0%, ${tSwap}% { opacity: 1; }
  ${tSwapOut}%, ${resetPre}% { opacity: 0; }
  ${resetAt}%, 100% { opacity: 1; }
}
.card-${idx}-badge-scan {
  animation: c${idx}-scan-out ${d} linear infinite;
}`);

      if (st.hasCert) {
        rules.push(`
@keyframes c${idx}-blue-badge {
  0%, ${tSwapOut}% { opacity: 0; transform: translate(0px, -2px) scale(0.92); }
  ${tPopMid}% { opacity: 1; transform: translate(0px, 0px) scale(1.04); }
  ${tPopEnd}%, ${fStart}% { opacity: 1; transform: translate(0px, 0px) scale(1); }
  ${fOut}%, ${resetPre}% { opacity: 0; transform: translate(0px, 0px) scale(0.96); }
  ${resetAt}%, 100% { opacity: 0; transform: translate(0px, -2px) scale(0.92); }
}
.card-${idx}-badge-blue {
  opacity: 0;
  transform-origin: 0px 0px;
  animation: c${idx}-blue-badge ${d} ease-out infinite;
}`);

        if (useBorders) {
          rules.push(`
@keyframes c${idx}-border-blue {
  0%, ${tSwapOut}% { opacity: 0; }
  ${tPopEnd}%, ${fStart}% { opacity: 1; }
  ${fOut}%, ${resetPre}% { opacity: 0; }
  ${resetAt}%, 100% { opacity: 0; }
}
.card-${idx}-border-blue {
  opacity: 0;
  animation: c${idx}-border-blue ${d} ease-out infinite;
}`);
        }

        rules.push(`
@keyframes c${idx}-final-badge {
  0%, ${fOut}% { opacity: 0; transform: translate(0px, -2px) scale(0.92); }
  ${fMid}% { opacity: 1; transform: translate(0px, 0px) scale(1.04); }
  ${fEnd}%, ${resetPre}% { opacity: 1; transform: translate(0px, 0px) scale(1); }
  ${resetAt}%, 100% { opacity: 0; transform: translate(0px, -2px) scale(0.92); }
}
.card-${idx}-badge-final {
  opacity: 0;
  transform-origin: 0px 0px;
  animation: c${idx}-final-badge ${d} ease-out infinite;
}`);

        if (st.isMatch && useBorders) {
          rules.push(`
@keyframes c${idx}-border-green {
  0%, ${fOut}% { opacity: 0; }
  ${fEnd}%, ${resetPre}% { opacity: 1; }
  ${resetAt}%, 100% { opacity: 0; }
}
.card-${idx}-border-green {
  opacity: 0;
  animation: c${idx}-border-green ${d} ease-out infinite;
}`);
        } else if (st.dimWhenFiltered) {
          rules.push(`
@keyframes c${idx}-dim {
  0%, ${fStart}% { opacity: 1; filter: grayscale(0%); }
  ${fDimEnd}%, ${resetPre}% { opacity: ${cfg.ui.dimmedOpacity}; filter: grayscale(${cfg.ui.dimmedGrayscale}); }
  ${resetAt}%, 100% { opacity: 1; filter: grayscale(0%); }
}
.card-${idx}-body {
  animation: c${idx}-dim ${d} ease-out infinite;
}`);
        }
      } else {
        // Raw ungraded card in Rows 0–1 (No cert found): resolves and dims in Beat 3
        rules.push(`
@keyframes c${idx}-nocert-badge {
  0%, ${tSwapOut}% { opacity: 0; transform: translate(0px, -2px) scale(0.93); }
  ${tPopMid}% { opacity: 1; transform: translate(0px, 0px) scale(1.03); }
  ${tPopEnd}%, ${resetPre}% { opacity: 1; transform: translate(0px, 0px) scale(1); }
  ${resetAt}%, 100% { opacity: 0; transform: translate(0px, -2px) scale(0.93); }
}
.card-${idx}-badge-blue {
  opacity: 0;
  transform-origin: 0px 0px;
  animation: c${idx}-nocert-badge ${d} ease-out infinite;
}
@keyframes c${idx}-dim {
  0%, ${tSwapOut}% { opacity: 1; filter: grayscale(0%); }
  ${tDim3End}%, ${resetPre}% { opacity: ${cfg.ui.dimmedOpacity}; filter: grayscale(${cfg.ui.dimmedGrayscale}); }
  ${resetAt}%, 100% { opacity: 1; filter: grayscale(0%); }
}
.card-${idx}-body {
  animation: c${idx}-dim ${d} ease-out infinite;
}`);
      }

      return rules.join('\n');
    })
    .join('\n');

  const minLen = String(cfg.psaRange.min).length;
  const maxLen = String(cfg.psaRange.max).length;
  // Monospace 12.5px advance ~7.52px/char -> exact digit-boundary steps
  const fromSlidePx = fmt(minLen * 7.52, 2);
  const toSlidePx = fmt(maxLen * 7.52, 2);

  return `
* { box-sizing: border-box; }
svg text { user-select: none; -webkit-user-select: none; }

/* Master camera: zero-origin translate()+scale() guarantees identical rendering in Chrome, Firefox, Safari */
#camera {
  transform-origin: 0px 0px;
  animation: camera-move ${d} linear infinite;
}
@keyframes camera-move {
  0%, ${fmt(b.zoomOutStart)}% {
    transform: ${heroTransform};
    animation-timing-function: ${cfg.camera.easing};
  }
  ${fmt(b.zoomOutEnd)}%, ${resetPre}% {
    transform: ${gridTransform};
    animation-timing-function: step-end;
  }
  ${resetAt}%, 100% {
    transform: ${heroTransform};
  }
}

/* Beat 6: Smooth scroll down to reveal Rows 3 & 4 below sticky header */
#grid-scroll {
  transform-origin: 0px 0px;
  animation: grid-scroll-down ${d} linear infinite;
}
@keyframes grid-scroll-down {
  0%, ${fmt(b.scrollStart)}% {
    transform: translate(0px, 0px);
    animation-timing-function: ${cfg.camera.scrollEasing};
  }
  ${fmt(b.scrollEnd)}%, ${resetPre}% {
    transform: translate(0px, -${scrollDist}px);
    animation-timing-function: step-end;
  }
  ${resetAt}%, 100% {
    transform: translate(0px, 0px);
  }
}

/* Subtle animated right-edge scrollbar thumb synced with Beat 6 scroll */
#scrollbar-thumb {
  opacity: 0;
  transform-origin: 0px 0px;
  animation: scrollbar-move ${d} linear infinite;
}
@keyframes scrollbar-move {
  0%, ${fmt(b.scrollStart - 1.2)}% {
    opacity: 0;
    transform: translate(0px, 0px);
  }
  ${fmt(b.scrollStart)}% {
    opacity: 0.78;
    transform: translate(0px, 0px);
    animation-timing-function: ${cfg.camera.scrollEasing};
  }
  ${fmt(b.scrollEnd)}% {
    opacity: 0.78;
    transform: translate(0px, 244px);
  }
  ${fmt(b.scrollEnd + 4)}%, ${resetPre}% {
    opacity: 0.28;
    transform: translate(0px, 244px);
    animation-timing-function: step-end;
  }
  ${resetAt}%, 100% {
    opacity: 0;
    transform: translate(0px, 0px);
  }
}

/* Scanning indicator dot pulse */
.scan-dot {
  animation: dot-pulse 1.1s ease-in-out infinite;
}
@keyframes dot-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}

/* Beat 1: Optical laser sweep across hero PSA barcode label */
.hero-laser {
  transform-origin: 0px 0px;
  opacity: 0;
  animation: laser-sweep ${d} linear infinite;
}
@keyframes laser-sweep {
  0%, ${fmt(b.scanSweepStart - 0.6)}% { opacity: 0; transform: translate(3px, 0px); }
  ${fmt(b.scanSweepStart)}% { opacity: 0.95; transform: translate(3px, 0px); animation-timing-function: ease-in-out; }
  ${fmt(b.scanSweepMid)}% { opacity: 0.95; transform: translate(67px, 0px); animation-timing-function: ease-in-out; }
  ${fmt(b.scanSweepEnd - 0.35)}% { opacity: 0.9; transform: translate(10px, 0px); }
  ${fmt(b.scanSweepEnd + 0.5)}%, 100% { opacity: 0; transform: translate(10px, 0px); }
}

/* Beat 2: Barcode lock highlight */
.hero-barcode-lock {
  opacity: 0;
  animation: barcode-lock ${d} ease-out infinite;
}
@keyframes barcode-lock {
  0%, ${fmt(b.barcodeLockStart)}% { opacity: 0; }
  ${fmt(b.barcodeLockPeak)}% { opacity: 1; }
  ${fmt(b.barcodeLockPeak + 2.6)}% { opacity: 0.85; }
  ${fmt(b.barcodeLockFade)}%, 100% { opacity: 0; }
}

/* Floating "PSA Certs" button: enters during Beat 3, tactile press on Beat 4 panel open */
#psa-fab {
  opacity: 0;
  transform-origin: 896px 547px;
  animation: fab-reveal ${d} ease-out infinite;
}
@keyframes fab-reveal {
  0%, ${fmt(b.fabRevealStart)}% { opacity: 0; transform: translate(0px, 8px) scale(1); }
  ${fmt(b.fabRevealEnd)}%, ${fmt(b.panelOpenStart - 0.4)}% { opacity: 1; transform: translate(0px, 0px) scale(1); }
  ${fmt(b.panelOpenStart + 0.35)}% { opacity: 1; transform: translate(0px, 0px) scale(0.93); }
  ${fmt(b.panelOpenStart + 1.1)}%, ${resetPre}% { opacity: 1; transform: translate(0px, 0px) scale(1); }
  ${resetAt}%, 100% { opacity: 0; transform: translate(0px, 8px) scale(1); }
}

/* Beat 4: Floating Slab Toolkit settings panel opens above PSA Certs, closes cleanly in Beat 5 */
#psa-panel {
  opacity: 0;
  transform-origin: 0px 0px;
  animation: panel-pop ${d} ease-out infinite;
}
@keyframes panel-pop {
  0%, ${fmt(b.panelOpenStart)}% { opacity: 0; transform: translate(0px, 12px); }
  ${fmt(b.panelOpenEnd)}%, ${fmt(b.panelCloseStart)}% { opacity: 1; transform: translate(0px, 0px); }
  ${fmt(b.panelCloseEnd)}%, 100% { opacity: 0; transform: translate(0px, 10px); }
}

/* Beat 4: PSA from input focus, placeholder hide, stepped typing reveal & caret */
.input-from-focus {
  opacity: 0;
  animation: from-focus ${d} linear infinite;
}
@keyframes from-focus {
  0%, ${fmt(b.fromTypeStart - 0.5)}% { opacity: 0; }
  ${fmt(b.fromTypeStart)}%, ${fmt(b.fromTypeEnd + 0.35)}% { opacity: 1; }
  ${fmt(b.fromTypeEnd + 0.75)}%, 100% { opacity: 0; }
}
.input-from-ph {
  opacity: 1;
  animation: from-ph ${d} step-end infinite;
}
@keyframes from-ph {
  0%, ${fmt(b.fromTypeStart)}% { opacity: 1; }
  ${fmt(b.fromTypeStart + 0.08)}%, ${resetPre}% { opacity: 0; }
  ${resetAt}%, 100% { opacity: 1; }
}
.input-from-val {
  opacity: 0;
  animation: from-val ${d} step-end infinite;
}
@keyframes from-val {
  0%, ${fmt(b.fromTypeStart)}% { opacity: 0; }
  ${fmt(b.fromTypeStart + 0.08)}%, ${resetPre}% { opacity: 1; }
  ${resetAt}%, 100% { opacity: 0; }
}
.input-from-mask {
  transform-origin: 0px 0px;
  animation: from-type ${d} linear infinite;
}
@keyframes from-type {
  0%, ${fmt(b.fromTypeStart)}% {
    transform: translate(0px, 0px);
    animation-timing-function: steps(${minLen}, end);
  }
  ${fmt(b.fromTypeEnd)}%, ${resetPre}% {
    transform: translate(${fromSlidePx}px, 0px);
    animation-timing-function: step-end;
  }
  ${resetAt}%, 100% {
    transform: translate(0px, 0px);
  }
}
.input-from-caret {
  opacity: 0;
  animation: from-caret ${d} linear infinite;
}
@keyframes from-caret {
  0%, ${fmt(b.fromTypeStart - 0.4)}% { opacity: 0; }
  ${fmt(b.fromTypeStart)}%, ${fmt(b.fromTypeEnd + 0.25)}% { opacity: 1; }
  ${fmt(b.fromTypeEnd + 0.5)}%, 100% { opacity: 0; }
}

/* Beat 4: PSA to input focus, placeholder hide, stepped typing reveal & caret */
.input-to-focus {
  opacity: 0;
  animation: to-focus ${d} linear infinite;
}
@keyframes to-focus {
  0%, ${fmt(b.toTypeStart - 0.5)}% { opacity: 0; }
  ${fmt(b.toTypeStart)}%, ${fmt(b.toTypeEnd + 0.45)}% { opacity: 1; }
  ${fmt(b.toTypeEnd + 0.9)}%, 100% { opacity: 0; }
}
.input-to-ph {
  opacity: 1;
  animation: to-ph ${d} step-end infinite;
}
@keyframes to-ph {
  0%, ${fmt(b.toTypeStart)}% { opacity: 1; }
  ${fmt(b.toTypeStart + 0.08)}%, ${resetPre}% { opacity: 0; }
  ${resetAt}%, 100% { opacity: 1; }
}
.input-to-val {
  opacity: 0;
  animation: to-val ${d} step-end infinite;
}
@keyframes to-val {
  0%, ${fmt(b.toTypeStart)}% { opacity: 0; }
  ${fmt(b.toTypeStart + 0.08)}%, ${resetPre}% { opacity: 1; }
  ${resetAt}%, 100% { opacity: 0; }
}
.input-to-mask {
  transform-origin: 0px 0px;
  animation: to-type ${d} linear infinite;
}
@keyframes to-type {
  0%, ${fmt(b.toTypeStart)}% {
    transform: translate(0px, 0px);
    animation-timing-function: steps(${maxLen}, end);
  }
  ${fmt(b.toTypeEnd)}%, ${resetPre}% {
    transform: translate(${toSlidePx}px, 0px);
    animation-timing-function: step-end;
  }
  ${resetAt}%, 100% {
    transform: translate(0px, 0px);
  }
}
.input-to-caret {
  opacity: 0;
  animation: to-caret ${d} linear infinite;
}
@keyframes to-caret {
  0%, ${fmt(b.toTypeStart - 0.4)}% { opacity: 0; }
  ${fmt(b.toTypeStart)}%, ${fmt(b.toTypeEnd + 0.3)}% { opacity: 1; }
  ${fmt(b.toTypeEnd + 0.55)}%, 100% { opacity: 0; }
}

/* Sub-header active filter pill appears cleanly when range filter applies in Beat 5 */
#header-range-pill {
  opacity: 0;
  transform-origin: 0px 0px;
  animation: range-pill-in ${d} ease-out infinite;
}
@keyframes range-pill-in {
  0%, ${fmt(b.filterApplyAt)}% { opacity: 0; transform: translate(0px, -3px); }
  ${fmt(b.filterApplyAt + 2.0)}%, ${resetPre}% { opacity: 1; transform: translate(0px, 0px); }
  ${resetAt}%, 100% { opacity: 0; transform: translate(0px, -3px); }
}

/* Seamless crossfade curtain for clean loop back to Beat 1 */
#loop-veil {
  opacity: 0;
  pointer-events: none;
  animation: loop-crossfade ${d} ease-in-out infinite;
}
@keyframes loop-crossfade {
  0%, ${fmt(b.holdEnd)}% { opacity: 0; }
  ${fmt(b.loopVeilIn)}%, ${fmt(b.loopVeilOutStart)}% { opacity: 1; }
  100% { opacity: 0; }
}

${cardCss}
`;
}

// ---------------------------------------------------------------------------
// Scene SVG builders
// ---------------------------------------------------------------------------
function renderHeader(cfg) {
  const { width, ui, searchQuery, resultCount, psaRange } = cfg;
  const rangeLabel = `PSA ${formatNum(psaRange.min)} – ${formatNum(psaRange.max)}`;
  const rangePillW = Math.ceil(measureText(rangeLabel, 10.2, 600) + 28);
  const sortW = 108;
  const rangeX = width - 24 - sortW - 10 - rangePillW;

  return `
    <!-- Sticky eBay-inspired light-mode search header -->
    <g id="search-header">
      <rect x="0" y="0" width="${width}" height="50" fill="#ffffff"/>
      <line x1="0" y1="50" x2="${width}" y2="50" stroke="#e5e7eb" stroke-width="1"/>

      <g transform="translate(24, 15)">
        <rect x="0" y="2" width="12" height="16" rx="3" fill="#e53238"/>
        <rect x="14" y="5" width="12" height="13" rx="3" fill="#0064d2"/>
        <rect x="28" y="2" width="12" height="16" rx="3" fill="#f5af02"/>
        <rect x="42" y="5" width="12" height="13" rx="3" fill="#86b817"/>
      </g>

      <rect x="94" y="9" width="744" height="32" rx="16" fill="#f8f9fa" stroke="#cbd5e1" stroke-width="1.2"/>
      <g transform="translate(108, 17.5)" fill="none" stroke="#64748b" stroke-width="1.8" stroke-linecap="round">
        <circle cx="6.2" cy="6.2" r="5"/>
        <line x1="10" y1="10" x2="13.5" y2="13.5"/>
      </g>
      <text x="130" y="29.5" font-size="13" font-weight="500" fill="#111827" font-family="${esc(ui.fontFamily)}">${esc(searchQuery)}</text>
      <line x1="726" y1="15" x2="726" y2="35" stroke="#d8dee4" stroke-width="1"/>
      <text x="738" y="29" font-size="11" font-weight="500" fill="#59636e" font-family="${esc(ui.fontFamily)}">Trading Cards ▾</text>

      <rect x="846" y="9" width="90" height="32" rx="16" fill="${ui.ebayBlue}"/>
      <text x="891" y="29.5" font-size="12.5" font-weight="700" fill="#ffffff" text-anchor="middle" font-family="${esc(ui.fontFamily)}">Search</text>

      <rect x="0" y="50" width="${width}" height="28" fill="#fbfcfd"/>
      <line x1="0" y1="78" x2="${width}" y2="78" stroke="#e5e7eb" stroke-width="1"/>
      <text x="24" y="68" font-size="11.5" fill="#59636e" font-family="${esc(ui.fontFamily)}">
        <tspan font-weight="700" fill="#1f2328">${esc(resultCount)} results</tspan> for <tspan font-weight="600" fill="#1f2328">${esc(searchQuery)}</tspan>
      </text>

      <g id="header-range-pill">
        <g transform="translate(${rangeX}, 54.5)">
          <rect x="0" y="0" width="${rangePillW}" height="19" rx="9.5" fill="#dafbe1" stroke="#4ac26b" stroke-width="0.9"/>
          <circle cx="9.5" cy="9.5" r="3" fill="${ui.matchGreen}"/>
          <text x="17" y="13.2" font-size="10.2" font-weight="600" fill="#116329" font-family="${esc(ui.fontFamily)}">${esc(rangeLabel)}</text>
        </g>
      </g>

      <g transform="translate(${width - 24 - sortW}, 54.5)">
        <rect x="0" y="0" width="${sortW}" height="19" rx="9.5" fill="#ffffff" stroke="#d0d7de" stroke-width="0.9"/>
        <text x="${sortW / 2}" y="13.2" font-size="10.2" font-weight="600" fill="#334155" text-anchor="middle" font-family="${esc(ui.fontFamily)}">Sort: Best Match ▾</text>
      </g>
    </g>`;
}

function renderCard(card, idx, rect, dataUri, cfg) {
  const { ui, layout } = cfg;
  const isHero = idx === cfg.camera.heroCardIndex;
  const isBelowFold = idx >= layout.cols * layout.visibleRows;
  const st = resolveCardStates(card, cfg);
  const mediaPad = 6;
  const mediaW = rect.w - mediaPad * 2;
  const mediaH = 148;
  const slabScale = 0.86;
  const slabX = mediaPad + (mediaW - 84 * slabScale) / 2;
  const slabY = 33.5;

  const scanningBadge = renderBadgePill(
    { prefix: 'Scanning…', cert: '', bg: ui.scanBadgeBg, showDollar: false, isScanning: true },
    cfg,
  );
  const unfilteredBadge = !isBelowFold
    ? renderBadgePill({ ...st.unfiltered, isScanning: false }, cfg)
    : '';
  const filteredBadge =
    isBelowFold || st.hasCert
      ? renderBadgePill({ ...st.filtered, isScanning: false }, cfg)
      : '';

  const bordersSvg =
    st.hasCert && ui.matchBorderPx > 0
      ? `
      ${
        !isBelowFold
          ? `<rect class="card-${idx}-border-blue" x="${ui.matchBorderPx / 2}" y="${ui.matchBorderPx / 2}" width="${rect.w - ui.matchBorderPx}" height="${rect.h - ui.matchBorderPx}" rx="${layout.cardRadius}" fill="none" stroke="${ui.noRangeBlue}" stroke-width="${ui.matchBorderPx}"/>`
          : ''
      }
      ${
        st.isMatch
          ? `<rect class="card-${idx}-border-green" x="${ui.matchBorderPx / 2}" y="${ui.matchBorderPx / 2}" width="${rect.w - ui.matchBorderPx}" height="${rect.h - ui.matchBorderPx}" rx="${layout.cardRadius}" fill="none" stroke="${ui.matchGreen}" stroke-width="${ui.matchBorderPx}"/>`
          : ''
      }`
      : '';

  return `
    <g id="card-${esc(card.id)}" transform="translate(${fmt(rect.x)}, ${fmt(rect.y)})">
      <g class="card-${idx}-body">
        <rect x="0" y="0" width="${rect.w}" height="${rect.h}" rx="${layout.cardRadius}" fill="${ui.cardBg}" stroke="${ui.cardBorder}" stroke-width="1" filter="url(#card-shadow)"/>
        <rect x="${mediaPad}" y="${mediaPad}" width="${mediaW}" height="${mediaH}" rx="7" fill="url(#photo-well-bg)"/>

        <!-- Fake slab / raw toploader wrapping the real Pokemon card image -->
        <g transform="translate(${fmt(slabX)}, ${fmt(slabY)}) scale(${slabScale})">
          ${renderSlab(card, dataUri, cfg, isHero)}
        </g>

        <!-- Slab Toolkit top-left overlay badge -->
        <g transform="translate(${mediaPad + 5}, ${mediaPad + 4})">
          <g class="card-${idx}-badge-scan">
            ${scanningBadge}
          </g>
          ${
            unfilteredBadge
              ? `<g class="card-${idx}-badge-blue">${unfilteredBadge}</g>`
              : ''
          }
          ${
            filteredBadge
              ? `<g class="card-${idx}-badge-final">${filteredBadge}</g>`
              : ''
          }
        </g>

        <!-- Fake eBay listing title, price & shipping -->
        <text x="10" y="168" font-size="11" font-weight="500" fill="#191919" font-family="${esc(ui.fontFamily)}">${esc(card.titleLines[0])}</text>
        <text x="10" y="181" font-size="11" font-weight="500" fill="#191919" font-family="${esc(ui.fontFamily)}">${esc(card.titleLines[1])}</text>
        <text x="10" y="200" font-size="14.5" font-weight="700" fill="#111827" font-family="${esc(ui.fontFamily)}">${esc(card.price)}</text>
        <text x="10" y="215" font-size="9.8" font-weight="500" fill="#59636e" font-family="${esc(ui.fontFamily)}">${esc(card.shipping)}</text>
      </g>
      ${bordersSvg}
    </g>`;
}

function renderFloatingFab(cfg) {
  const { width, height, ui } = cfg;
  const fabW = Math.ceil(measureText(ui.fabLabel, 13.5, 700) + 28);
  const fabH = 34;
  const fabX = width - fabW - 16;
  const fabY = height - fabH - 16;

  return `
    <!-- Floating Slab Toolkit "PSA Certs" button (exact style from #psa-cf-fab) -->
    <g id="psa-fab">
      <g transform="translate(${fabX}, ${fabY})" filter="url(#fab-shadow)">
        <rect x="0" y="0" width="${fabW}" height="${fabH}" rx="17" fill="${ui.fabBg}"/>
        <text x="${fmt(fabW / 2)}" y="21.8" font-size="13.5" font-weight="700" fill="#ffffff" text-anchor="middle" font-family="${esc(ui.fontFamily)}">${esc(ui.fabLabel)}</text>
      </g>
    </g>`;
}

export function generateDemoSvg(cfg = DEMO_CONFIG) {
  const geom = computeGeometry(cfg);
  const css = buildAnimationCss(cfg, geom);

  const cardsSvg = cfg.cards
    .map((card, idx) => {
      const dataUri = loadCardDataUri(card.imageFile);
      return renderCard(card, idx, geom.rects[idx], dataUri, cfg);
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${cfg.width} ${cfg.height}" width="${cfg.width}" height="${cfg.height}" role="img" aria-labelledby="demo-title demo-desc">
  <title id="demo-title">Slab Toolkit Demo — PSA Cert Scanning, Live Range Filtering, and Scroll-to-Scan on eBay</title>
  <desc id="demo-desc">Animated product walkthrough showing Slab Toolkit scanning a PSA slab barcode to display a blue no-filter cert badge, zooming out to a 4 by 2 grid of unfiltered blue PSA listings, opening the Slab Toolkit panel to enter a PSA cert range filter, immediately highlighting in-range slabs in green while dimming out-of-range listings, and scrolling down to reveal and scan additional rows of listings.</desc>
  <defs>
    <clipPath id="stage-clip">
      <rect x="0" y="0" width="${cfg.width}" height="${cfg.height}" rx="12"/>
    </clipPath>
    <clipPath id="grid-viewport-clip">
      <rect x="0" y="${cfg.layout.headerHeight}" width="${cfg.width}" height="${cfg.height - cfg.layout.headerHeight}"/>
    </clipPath>
    <clipPath id="card-img-clip">
      <rect x="0" y="0" width="66" height="92" rx="2.6"/>
    </clipPath>
    <clipPath id="hero-label-clip">
      <rect x="1.5" y="1.5" width="67" height="23" rx="1"/>
    </clipPath>
    <clipPath id="input-field-clip">
      <rect x="2" y="2" width="120" height="24" rx="4"/>
    </clipPath>

    <radialGradient id="photo-well-bg" cx="50%" cy="42%" r="65%">
      <stop offset="0%" stop-color="#f8fafc"/>
      <stop offset="100%" stop-color="${cfg.ui.photoBg}"/>
    </radialGradient>

    <linearGradient id="acrylic-case" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="48%" stop-color="#eef2f6"/>
      <stop offset="100%" stop-color="#e2e8f0"/>
    </linearGradient>

    <linearGradient id="laser-trail" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#0969da" stop-opacity="0"/>
      <stop offset="100%" stop-color="#0969da" stop-opacity="0.38"/>
    </linearGradient>

    <filter id="card-shadow" x="-6%" y="-6%" width="112%" height="116%">
      <feDropShadow dx="0" dy="1.5" stdDeviation="2.2" flood-color="#0f172a" flood-opacity="0.06"/>
    </filter>
    <filter id="slab-shadow" x="-14%" y="-10%" width="128%" height="124%">
      <feDropShadow dx="0" dy="2.5" stdDeviation="3.2" flood-color="#0f172a" flood-opacity="0.16"/>
    </filter>
    <filter id="badge-shadow" x="-8%" y="-15%" width="118%" height="145%">
      <feDropShadow dx="0" dy="1" stdDeviation="1.6" flood-color="#000000" flood-opacity="0.30"/>
    </filter>
    <filter id="fab-shadow" x="-14%" y="-20%" width="128%" height="155%">
      <feDropShadow dx="0" dy="2.5" stdDeviation="4" flood-color="#000000" flood-opacity="0.35"/>
    </filter>
    <filter id="panel-shadow" x="-14%" y="-12%" width="128%" height="128%">
      <feDropShadow dx="0" dy="8" stdDeviation="12" flood-color="#000000" flood-opacity="0.28"/>
    </filter>
  </defs>

  <style><![CDATA[${css}]]></style>

  <!-- Clipped rounded viewport so the SVG frames crisply on both light and dark README themes -->
  <g clip-path="url(#stage-clip)">
    <rect x="0" y="0" width="${cfg.width}" height="${cfg.height}" fill="${cfg.ui.pageBg}"/>

    <!-- Animated camera world -->
    <g id="camera">
      <rect x="0" y="0" width="${cfg.width}" height="${cfg.height}" fill="${cfg.ui.pageBg}"/>

      <!-- Scrollable 4-row listing grid clipped cleanly below the sticky search header -->
      <g clip-path="url(#grid-viewport-clip)">
        <g id="grid-scroll">
          ${cardsSvg}
        </g>
      </g>

      <!-- Sticky search bar header stays pinned above scrolling listings -->
      ${renderHeader(cfg)}
    </g>

    <!-- Subtle animated right-edge scrollbar thumb during Beat 6 scroll -->
    <rect id="scrollbar-thumb" x="${cfg.width - 10}" y="${cfg.layout.headerHeight + 6}" width="5.5" height="240" rx="2.75" fill="#64748b"/>

    <!-- Viewport-anchored Slab Toolkit settings panel (Beat 4) & floating "PSA Certs" FAB -->
    ${renderSettingsPanel(cfg)}
    ${renderFloatingFab(cfg)}

    <!-- Smooth loop crossfade curtain -->
    <rect id="loop-veil" x="0" y="0" width="${cfg.width}" height="${cfg.height}" fill="${cfg.ui.pageBg}"/>
  </g>

  <!-- Crisp outer window border -->
  <rect x="0.5" y="0.5" width="${cfg.width - 1}" height="${cfg.height - 1}" rx="11.5" fill="none" stroke="#d0d7de" stroke-width="1"/>
</svg>
`;
}

// ---------------------------------------------------------------------------
// Interactive HTML Preview Wrapper (compact inline-safe, zero external deps)
// ---------------------------------------------------------------------------
export function generatePreviewHtml(svgContent, cfg = DEMO_CONFIG) {
  const b = cfg.beats;
  const beatsMeta = [
    { id: 1, name: 'Scan Hero', start: 0, end: b.beat1End, desc: 'Zoomed-in Charizard slab + barcode scan' },
    { id: 2, name: 'Cert (Blue)', start: b.beat1End, end: b.zoomOutStart, desc: 'No filter yet: blue PSA badge & $ button' },
    { id: 3, name: 'All Blue Grid', start: b.zoomOutStart, end: b.beat3End, desc: 'Zoom out to unfiltered 4×2 grid' },
    { id: 4, name: 'Set Range', start: b.beat3End, end: b.beat4End, desc: 'Open Slab Toolkit & type PSA from / to' },
    { id: 5, name: 'Filter Live', start: b.beat4End, end: b.beat5End, desc: 'Matches turn green; out-of-range dim' },
    { id: 6, name: 'Scroll & Loop', start: b.beat5End, end: 100, desc: 'Scroll down to Rows 3–4 + live scan & loop' },
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Slab Toolkit — Demo Animation Preview</title>
<style>
  :root {
    color-scheme: dark;
    --bg: #0d1117;
    --panel: #161b22;
    --border: #30363d;
    --text: #e6edf3;
    --muted: #8b949e;
    --green: #1a7f37;
    --green-hi: #2ea043;
    --blue: #58a6ff;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 10px 10px 12px;
  }
  .shell {
    width: 100%;
    max-width: 988px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .brand {
    display: flex;
    align-items: baseline;
    gap: 8px;
    flex-wrap: wrap;
  }
  .brand h1 {
    margin: 0;
    font-size: 15px;
    font-weight: 700;
    letter-spacing: -0.2px;
  }
  .brand .meta, .topbar .meta {
    font-size: 11.5px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .stage-frame {
    background: #090c10;
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 10px;
    box-shadow: 0 12px 34px rgba(0, 0, 0, 0.45);
  }
  .stage-wrap {
    width: 100%;
    max-width: ${cfg.width}px;
    margin: 0 auto;
    border-radius: 12px;
    overflow: hidden;
    line-height: 0;
  }
  .stage-wrap > svg {
    width: 100%;
    height: auto;
    display: block;
  }
  .controls-card {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 9px;
  }
  .controls-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .btn-group {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  button {
    appearance: none;
    border: 1px solid var(--border);
    background: #21262d;
    color: var(--text);
    font: 600 12.5px/1 inherit;
    padding: 7px 12px;
    border-radius: 7px;
    cursor: pointer;
    transition: background 0.12s ease, border-color 0.12s ease;
  }
  button:hover {
    background: #30363d;
    border-color: #8b949e;
  }
  button.primary {
    background: var(--green);
    border-color: var(--green-hi);
    color: #ffffff;
    min-width: 76px;
  }
  button.primary:hover {
    background: var(--green-hi);
  }
  button.speed.is-active {
    background: #1f6feb;
    border-color: var(--blue);
    color: #ffffff;
  }
  .time-readout {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .time-readout strong {
    color: var(--text);
  }
  .timeline {
    position: relative;
    height: 9px;
    border-radius: 999px;
    background: #0d1117;
    border: 1px solid var(--border);
    overflow: hidden;
    cursor: pointer;
  }
  .timeline-fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 0%;
    background: linear-gradient(90deg, #0969da 0%, #0969da ${Math.round(b.filterApplyAt - 3)}%, var(--green) ${Math.round(b.filterApplyAt + 5)}%, #3fb950 100%);
    border-radius: 999px;
    pointer-events: none;
  }
  .beats {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 6px;
  }
  .beat-pill {
    text-align: left;
    padding: 6px 8px;
    border-radius: 7px;
    background: #0d1117;
    border: 1px solid var(--border);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .beat-pill .b-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    font-size: 11px;
    font-weight: 700;
    color: var(--text);
  }
  .beat-pill .b-range {
    font-size: 10px;
    font-weight: 500;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .beat-pill .b-desc {
    font-size: 10.5px;
    color: var(--muted);
    line-height: 1.25;
  }
  .beat-pill.is-active {
    border-color: #3fb950;
    background: rgba(26, 127, 55, 0.16);
  }
  .beat-pill.is-active .b-head {
    color: #56d364;
  }
  @media (max-width: 820px) {
    .beats { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  }
  @media (max-width: 520px) {
    .beats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
</head>
<body>
  <div class="shell">
    <div class="topbar">
      <div class="brand">
        <h1>Slab Toolkit — Demo Animation Preview</h1>
        <span class="meta">${cfg.width}×${cfg.height} · ${cfg.durationSec}s · 16 real cards in fake slabs · Unfiltered → PSA ${formatNum(cfg.psaRange.min)}–${formatNum(cfg.psaRange.max)} + Scroll</span>
      </div>
      <span class="meta">Space: Play/Pause · Click timeline or beat to scrub</span>
    </div>

    <div class="stage-frame">
      <div class="stage-wrap" id="stageWrap">
        ${svgContent}
      </div>
    </div>

    <div class="controls-card">
      <div class="controls-row">
        <div class="btn-group">
          <button type="button" class="primary" id="playBtn">Pause</button>
          <button type="button" id="restartBtn">Restart</button>
        </div>

        <div class="time-readout" id="timeReadout">
          <strong id="beatLabel">Beat 1: Scan Hero</strong> · <span id="timeVal">0.00s</span> / ${cfg.durationSec.toFixed(2)}s (<span id="pctVal">0%</span>)
        </div>

        <div class="btn-group" aria-label="Playback speed">
          <button type="button" class="speed" data-speed="0.5">0.5×</button>
          <button type="button" class="speed is-active" data-speed="1">1×</button>
          <button type="button" class="speed" data-speed="1.5">1.5×</button>
        </div>
      </div>

      <div class="timeline" id="timeline" role="slider" aria-label="Animation progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <div class="timeline-fill" id="timelineFill"></div>
      </div>

      <div class="beats" id="beatsGrid">
        ${beatsMeta
          .map(
            (bm) => `
          <button type="button" class="beat-pill" data-beat="${bm.id}" data-start="${bm.start}">
            <span class="b-head"><span>${bm.id}. ${esc(bm.name)}</span><span class="b-range">${Math.round(bm.start)}–${Math.round(bm.end)}%</span></span>
            <span class="b-desc">${esc(bm.desc)}</span>
          </button>`,
          )
          .join('')}
      </div>
    </div>
  </div>

  <script>
  (() => {
    const DURATION_MS = ${Math.round(cfg.durationSec * 1000)};
    const BEATS = ${JSON.stringify(beatsMeta)};
    const stageWrap = document.getElementById('stageWrap');
    const svg = stageWrap.querySelector('svg');
    const playBtn = document.getElementById('playBtn');
    const restartBtn = document.getElementById('restartBtn');
    const speedBtns = Array.from(document.querySelectorAll('button.speed'));
    const beatBtns = Array.from(document.querySelectorAll('button.beat-pill'));
    const timeline = document.getElementById('timeline');
    const timelineFill = document.getElementById('timelineFill');
    const beatLabel = document.getElementById('beatLabel');
    const timeVal = document.getElementById('timeVal');
    const pctVal = document.getElementById('pctVal');

    let isPaused = false;
    let speed = 1;

    function getSvgAnims() {
      return svg && typeof svg.getAnimations === 'function'
        ? svg.getAnimations({ subtree: true })
        : [];
    }

    function getCameraAnim() {
      const cam = svg.querySelector('#camera');
      if (cam && typeof cam.getAnimations === 'function') {
        const list = cam.getAnimations();
        if (list.length) return list[0];
      }
      return getSvgAnims()[0] || null;
    }

    function setPaused(next) {
      isPaused = next;
      playBtn.textContent = isPaused ? 'Play' : 'Pause';
      for (const anim of getSvgAnims()) {
        if (isPaused) anim.pause();
        else anim.play();
      }
    }

    function setSpeed(nextSpeed) {
      speed = nextSpeed;
      speedBtns.forEach((btn) => {
        btn.classList.toggle('is-active', Number(btn.dataset.speed) === speed);
      });
      for (const anim of getSvgAnims()) {
        anim.playbackRate = speed;
      }
    }

    function seekToMs(ms) {
      const target = Math.max(0, Math.min(DURATION_MS - 1, ms));
      for (const anim of getSvgAnims()) {
        anim.currentTime = target;
      }
      updateHud(target);
    }

    function restart() {
      seekToMs(0);
      if (isPaused) setPaused(false);
    }

    function updateHud(overrideMs) {
      const cam = getCameraAnim();
      let ms = overrideMs;
      if (ms == null) {
        ms = cam && typeof cam.currentTime === 'number'
          ? ((cam.currentTime % DURATION_MS) + DURATION_MS) % DURATION_MS
          : 0;
      }
      const pct = (ms / DURATION_MS) * 100;
      timelineFill.style.width = pct.toFixed(2) + '%';
      timeline.setAttribute('aria-valuenow', String(Math.round(pct)));
      timeVal.textContent = (ms / 1000).toFixed(2) + 's';
      pctVal.textContent = Math.round(pct) + '%';

      const active = BEATS.find((b) => pct >= b.start && pct < b.end) || BEATS[BEATS.length - 1];
      beatLabel.textContent = 'Beat ' + active.id + ': ' + active.name;
      beatBtns.forEach((btn) => {
        btn.classList.toggle('is-active', Number(btn.dataset.beat) === active.id);
      });
    }

    playBtn.addEventListener('click', () => setPaused(!isPaused));
    restartBtn.addEventListener('click', restart);
    speedBtns.forEach((btn) => {
      btn.addEventListener('click', () => setSpeed(Number(btn.dataset.speed)));
    });
    beatBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const startPct = Number(btn.dataset.start);
        seekToMs((startPct / 100) * DURATION_MS + 40);
      });
    });

    timeline.addEventListener('click', (e) => {
      const rect = timeline.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      seekToMs(ratio * DURATION_MS);
    });

    document.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !e.target.closest('button')) {
        e.preventDefault();
        setPaused(!isPaused);
      }
    });

    function tick() {
      updateHud();
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  })();
  </script>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// CLI entrypoint
// ---------------------------------------------------------------------------
function main(argv) {
  let previewPath = null;
  let outPath = path.join(ROOT_DIR, 'assets', 'demo.svg');

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out' && argv[i + 1]) {
      outPath = path.resolve(argv[++i]);
    } else if (arg === '--preview') {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        previewPath = path.resolve(next);
        i++;
      } else {
        previewPath = path.join(ROOT_DIR, 'scratch', 'slab_toolkit_demo_preview.html');
      }
    }
  }

  const svg = generateDemoSvg(DEMO_CONFIG);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, svg, 'utf8');
  console.log(`Wrote ${outPath} (${Buffer.byteLength(svg, 'utf8')} bytes)`);

  if (previewPath) {
    const html = generatePreviewHtml(svg, DEMO_CONFIG);
    fs.mkdirSync(path.dirname(previewPath), { recursive: true });
    fs.writeFileSync(previewPath, html, 'utf8');
    console.log(`Wrote ${previewPath} (${Buffer.byteLength(html, 'utf8')} bytes)`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main(process.argv.slice(2));
}
