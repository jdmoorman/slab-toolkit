import {
  ALL_GRADERS,
  GRADERS,
  HASH_G_RE,
  IS_WATCHLIST,
  ITEM_TIMEOUT_MS,
  LOOKAHEAD_PX,
  UNSUPPORTED_GRADER_RE,
  certsFromLabelledText,
  imageIdsIn,
  matchedKnownGraders,
} from '../config.js';
import { fetchWithTimeout } from '../network.js';
import { appState, elToRec } from '../storage.js';

// ---------------------------------------------------------------------------
// Item-page DOM parsing & bot-check detection
// ---------------------------------------------------------------------------
export function looksLikeBotCheck(res, html) {
  if (res.status === 403 || res.status === 429) return true;
  if (/splashui|captcha/i.test(res.url || '')) return true;
  const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || '';
  return /security measure|pardon our interruption|access denied|verify/i.test(title);
}

export const ITEM_SPECIFICS_SEL = [
  '[data-testid="ux-layout-section-evo"]',
  '.ux-layout-section--features',
  '.ux-layout-section-evo__item',
  '[data-testid*="item-specifics"]',
  '[class*="item-specifics"]',
  '#viTabs_0_is',
  '.ux-labels-values',
].join(',');

export const ITEM_OWN_TEXT_SEL = [
  'h1.x-item-title__mainTitle',
  '.x-item-title',
  '[data-testid="d-item-description"]',
  '.d-item-description',
  '.x-item-description',
  '#desc_div',
].join(',');

export const EXCLUDED_ITEM_SECTIONS = 'script, style, noscript, a[href*="/itm/"], .similar-items, [class*="merch"], [data-testid*="merch"], [class*="recommendations"], [class*="feedback"], [data-testid*="feedback"], [class*="fdbk"]';

export function extractVisibleText(root) {
  if (!root) return '';
  const doc = root.ownerDocument || root;
  const parts = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (parent && parent.closest(EXCLUDED_ITEM_SECTIONS)) continue;
    const t = node.nodeValue.trim();
    if (t) parts.push(t);
  }
  return parts.join(' ');
}

export function parseProfessionalGrader(raw) {
  const s = (raw || '').trim();
  if (!s || /^(?:none|n\/?a|ungraded|no|not\s+graded|-+)$/i.test(s)) return null;
  if (/\bPSA\b|Professional\s+Sports\s+Authenticator/i.test(s)) return { known: 'PSA', raw: s };
  if (/\bCGC\b|Certified\s+Guaranty\s+Company/i.test(s)) return { known: 'CGC', raw: s };
  if (/\bTAG\b|Technical\s+Authentication/i.test(s)) return { known: 'TAG', raw: s };
  if (/\bACE\b/i.test(s)) return { known: 'ACE', raw: s };
  return { known: null, unsupported: s };
}

export function graderFromItemDoc(doc, html = null) {
  const labels = doc.querySelectorAll('.ux-labels-values__labels, dt');
  for (const lbl of labels) {
    if (lbl.closest(EXCLUDED_ITEM_SECTIONS)) continue;
    if (!/^Professional\s+Grader:?$/i.test(extractVisibleText(lbl))) continue;
    const val = lbl.nextElementSibling || (lbl.parentElement && lbl.parentElement.querySelector('.ux-labels-values__values, dd'));
    if (!val) continue;
    const parsed = parseProfessionalGrader(extractVisibleText(val));
    if (parsed) return parsed;
  }
  const jsonSources = html != null
    ? [html]
    : [...doc.querySelectorAll('script')].map((s) => s.textContent || '').filter((t) => t.includes('Professional Grader'));
  for (const src of jsonSources) {
    for (const m of src.matchAll(/"Professional Grader"[\s\S]{0,160}?"values"[\s\S]{0,120}?"(?:text|value)"\s*:\s*"([^"]{2,80})"/gi)) {
      const parsed = parseProfessionalGrader(m[1]);
      if (parsed) return parsed;
    }
  }
  return null;
}

export function isExplicitlyUngraded(doc) {
  const specNodes = [...doc.querySelectorAll(ITEM_SPECIFICS_SEL)];
  if (!specNodes.length) return false;
  const specText = specNodes.map(extractVisibleText).join(' ');
  return /\bGraded\s*:?\s*No\b/i.test(specText) && !/\bGraded\s*-\s*(?:PSA|TAG|CGC|ACE)\b/i.test(specText);
}

export function certsFromItemDoc(doc, html = null, allowed = appState.settings.graders, specGrader = undefined) {
  const grader = specGrader === undefined ? graderFromItemDoc(doc, html) : specGrader;
  if (grader && grader.unsupported) return { g: null, c: [] };
  const explicit = grader && grader.known ? grader.known : null;
  const effectiveAllowed = explicit ? { [explicit]: true } : allowed;

  // 1. Structured Item Specifics only (avoids leaking certs from seller feedback or recommended carousels).
  const specNodes = [...doc.querySelectorAll(ITEM_SPECIFICS_SEL)];
  if (specNodes.length) {
    const specText = specNodes.map(extractVisibleText).join(' ');
    const fromSpecs = certsFromLabelledText(specText, effectiveAllowed, explicit);
    if (fromSpecs.c.length) return fromSpecs;
  }

  // 2. Item specifics JSON inside <script> (sometimes absent from initial SSR markup).
  const jsonSources = html != null
    ? [html]
    : [...doc.querySelectorAll('script')].map((s) => s.textContent || '').filter((t) => t.includes('Certification Number'));
  const jsonCerts = (re, upper = false) => {
    const certs = new Set();
    for (const src of jsonSources) {
      for (const m of src.matchAll(re)) certs.add(upper ? m[1].toUpperCase() : m[1]);
    }
    return [...certs];
  };
  if (effectiveAllowed.TAG) {
    const c = jsonCerts(/"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"([A-Z]\d{7})"/gi, true);
    if (c.length) return { g: 'TAG', c };
  }
  if (effectiveAllowed.CGC) {
    const re = explicit === 'CGC' || !effectiveAllowed.PSA
      ? /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{8,12})"/gi
      : /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{10,12})"/gi;
    const c = jsonCerts(re);
    if (c.length) return { g: 'CGC', c };
  }
  if (effectiveAllowed.ACE && (explicit === 'ACE' || (!effectiveAllowed.PSA && !effectiveAllowed.CGC))) {
    const c = jsonCerts(/"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{5,9})"/gi);
    if (c.length) return { g: 'ACE', c };
  }
  if (effectiveAllowed.PSA) {
    const re = explicit === 'PSA'
      ? /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{7,10})"/gi
      : /"Certification Number"[[\]{},\s":a-zA-Z_-]{0,120}?"(\d{7,9})"/gi;
    const c = jsonCerts(re);
    if (c.length) return { g: 'PSA', c };
  }

  // 3. Fallback: listing's own title + seller description only (never feedback or merch widgets).
  const ownNodes = [...doc.querySelectorAll(ITEM_OWN_TEXT_SEL)];
  if (ownNodes.length) {
    const ownText = ownNodes.map(extractVisibleText).join(' ');
    const fromOwn = certsFromLabelledText(ownText, effectiveAllowed, explicit);
    if (fromOwn.c.length) return fromOwn;
  }
  return { g: null, c: [] };
}

/** Photo ids from the listing's own gallery only (never "similar items" further down the page). */
export function galleryImageIds(doc) {
  const ids = [];
  const add = (list) => list.forEach((id) => { if (!ids.includes(id)) ids.push(id); });
  const gallerySel = [
    '.ux-image-carousel',
    '.ux-image-carousel-item',
    '.ux-image-filmstrip-carousel',
    '.ux-image-grid',
    '[class*="image-carousel"]',
    '[class*="picture-panel"]',
    '#PicturePanel',
    '.vi-image-gallery',
  ].join(',');
  const topLevel = [];
  for (const n of doc.querySelectorAll(gallerySel)) {
    if (!topLevel.some((anc) => anc.contains(n))) topLevel.push(n);
  }
  topLevel.forEach((n) => add(imageIdsIn(n.outerHTML)));
  doc.querySelectorAll('script[type="application/ld+json"]').forEach((s) => {
    try {
      const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        if (Array.isArray(o)) return o.forEach(walk);
        if (/Product/i.test(o['@type'] || '') && o.image) add(imageIdsIn(JSON.stringify(o.image)));
        Object.values(o).forEach((v) => typeof v === 'object' && walk(v));
      };
      walk(JSON.parse(s.textContent));
    } catch { /* ignore malformed JSON-LD */ }
  });
  const og = doc.querySelector('meta[property="og:image"]');
  if (og) add(imageIdsIn(og.getAttribute('content')));
  return ids;
}

export async function fetchItemPage(itemId) {
  const url = `https://www.ebay.com/itm/${itemId}`;
  const res = await fetchWithTimeout(url, { credentials: 'include' }, ITEM_TIMEOUT_MS);
  const html = await res.text();
  if (looksLikeBotCheck(res, html)) {
    const e = new Error('eBay asked for a verification check');
    e.botCheck = true;
    throw e;
  }
  if (!res.ok) {
    const e = new Error(`listing page HTTP ${res.status}`);
    e.httpStatus = res.status;
    throw e;
  }
  return html;
}

// ---------------------------------------------------------------------------
// Finding listing cards on the page (layout-agnostic: single /itm/ listing container)
// ---------------------------------------------------------------------------
export const ITEM_RE = /\/itm\/(?:[^/?#]*\/)?(\d{9,15})(?:[/?#]|$)/;
export const CARD_MARKER_SEL = '.s-card, .s-item, .su-item-card, .s-item-card, .m-item-3';
export const TITLE_SEL = '.s-card__title, .s-item__title, .su-item-card__title, .m-item-3-col__title, [role="heading"]';
export const MEDIA_SEL = '.su-card-container__media, .s-card__media-wrapper, .su-media-container, .s-item__image-section, .s-item__image, .m-item-3-col__column--image, .m-item-3-col__column--imageResize';
export const ITEM_MEDIA_SEL = [
  '.ux-image-carousel-container',
  '.ux-image-grid-container',
  '.ux-image-carousel',
  '#PicturePanel',
  '.vi-image-gallery',
  '[class*="picture-panel"]',
  '[class*="image-carousel"]',
].join(',');

export function itemIdOf(a) {
  const m = (a.getAttribute('href') || '').match(ITEM_RE);
  return m ? m[1] : null;
}

export function epidOfUrl(href) {
  const m = (href || '').match(/[?&]epid=(\d{5,15})(?:[&#]|$)/i);
  return m ? m[1] : null;
}

export function singleItemId(elNode, itemId) {
  const ids = new Set();
  for (const a of elNode.querySelectorAll('a[href*="/itm/"]')) {
    const id = itemIdOf(a);
    if (id) {
      ids.add(id);
      if (ids.size > 1) return false;
    }
  }
  return ids.size === 1 && ids.has(itemId);
}

/** All eBay photo ids present on a card (img/source attributes + link `hash=...:g:<id>` fallback). */
export function cardImageIds(card) {
  const ids = [];
  const add = (id) => { if (id && !ids.includes(id)) ids.push(id); };
  for (const node of card.querySelectorAll('img, source')) {
    for (const attr of node.attributes) imageIdsIn(attr.value).forEach(add);
  }
  for (const a of card.querySelectorAll('a[href*="/itm/"]')) {
    const m = (a.getAttribute('href') || '').match(HASH_G_RE);
    if (m) add(m[1]);
  }
  return ids;
}

/** The whole listing card for a link: avoids picking an inner carousel photo slide <li>. */
export function cardFor(a, itemId) {
  const byId = a.closest('[data-listingid]');
  if (byId) {
    if (elToRec.has(byId)) return byId;
    if (singleItemId(byId, itemId)) return byId;
  }
  const marked = a.closest(CARD_MARKER_SEL);
  if (marked) {
    if (elToRec.has(marked)) return marked;
    if (singleItemId(marked, itemId)) return marked;
  }
  let best = null;
  for (let cur = a.parentElement; cur && cur !== document.body; cur = cur.parentElement) {
    if (elToRec.has(cur)) return cur;
    if (!singleItemId(cur, itemId)) break;
    if (cur.tagName === 'LI' || cur.matches('[data-listingid]')) best = cur;
  }
  return best;
}

export function isNearViewport(node, vw, vh) {
  const r = node.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  const h = vh === undefined ? (window.innerHeight || document.documentElement.clientHeight || 0) : vh;
  const w = vw === undefined ? (window.innerWidth || document.documentElement.clientWidth || 0) : vw;
  return r.bottom >= -LOOKAHEAD_PX && r.top <= h + LOOKAHEAD_PX && r.right >= 0 && r.left <= w;
}

export function findItemMediaHost() {
  for (const sel of ITEM_MEDIA_SEL.split(',')) {
    const node = document.querySelector(sel.trim());
    if (node) return node;
  }
  const img = document.querySelector('img[src*="ebayimg.com/images/g/"]');
  return img && img.parentElement ? img.parentElement : null;
}

export function isOurNode(n) {
  return n && n.nodeType === 1 && (n.matches('.psa-cf-badge, #psa-cf-panel, #psa-cf-fab, #psa-cf-mkt-pop') || !!n.closest('.psa-cf-badge, #psa-cf-panel, #psa-cf-fab, #psa-cf-mkt-pop'));
}

export function isOwnMutation(m) {
  if (isOurNode(m.target)) return true;
  // Ignore pure insertions of our own badge/panel, but never ignore removals (e.g. eBay wiping a badge).
  return m.type === 'childList' && m.addedNodes.length > 0 && m.removedNodes.length === 0 && [...m.addedNodes].every(isOurNode);
}

// ---------------------------------------------------------------------------
// Grader / title filter helpers
// ---------------------------------------------------------------------------
export function allowedGradersFor(title, graders = appState.settings.graders, isWatchlist = IS_WATCHLIST) {
  const known = matchedKnownGraders(title);
  if (isWatchlist) {
    return known.length ? Object.fromEntries(known.map((id) => [id, true])) : ALL_GRADERS;
  }
  const matchedEnabled = known.filter((id) => graders[id]);
  return matchedEnabled.length ? Object.fromEntries(matchedEnabled.map((id) => [id, true])) : graders;
}

/** Returns the grader label if this listing is excluded by the current grader toggles, or null if allowed. */
export function excludedGrader(title, graders = appState.settings.graders, isWatchlist = IS_WATCHLIST) {
  const known = matchedKnownGraders(title);
  if (isWatchlist) {
    if (known.length) return null;
    const m = (title || '').match(UNSUPPORTED_GRADER_RE);
    return m ? m[1].toUpperCase() : null;
  }
  if (!GRADERS.some((g) => graders[g.id])) return 'Off';
  if (known.length) {
    return known.some((id) => graders[id]) ? null : known[0];
  }
  const m = (title || '').match(UNSUPPORTED_GRADER_RE);
  return m ? m[1].toUpperCase() : null;
}

/** Returns a preferred enabled grader id from the title (e.g. 'TAG' or 'PSA'), or null. */
export function hintGrader(title, graders = appState.settings.graders, isWatchlist = IS_WATCHLIST) {
  const allowed = allowedGradersFor(title, graders, isWatchlist);
  const known = matchedKnownGraders(title).filter((id) => allowed[id]);
  return known.length === 1 ? known[0] : null;
}
