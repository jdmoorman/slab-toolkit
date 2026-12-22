import {
  ITEM_TIMEOUT_MS,
  buildCardLadderTarget,
  cardLadderCertGrader,
  cleanCardQuery,
  fmtMoney,
  fmtSoldDate,
  isValidCardLadderCert,
  log,
  shortGraderName,
  warn,
} from '../config.js';
import { fetchWithTimeout, httpError } from '../network.js';

export {
  buildCardLadderTarget,
  cardLadderCertGrader,
  cleanCardQuery,
  fmtMoney,
  fmtSoldDate,
  isValidCardLadderCert,
  shortGraderName,
};

// ---------------------------------------------------------------------------
// On-click Market Insights (eBay /wcs/get-market-data + /wcs/get-multi-grader-pop-report)
// ---------------------------------------------------------------------------
export const marketCache = new Map(); // itemId -> { done, market, pop, gradeSales, authRequired, error }
export const PSA_GRADER_ID = '275010';
export const PSA_GRADE_IDS = { 10: '275020', 9: '275022', 8: '275024' };
let wcsApolloSrt = null;
let wcsApolloSrtPromise = null;

export const OTHER_GRADE_SALES_QUERY = `query getItemDataWithListingId($includeInfo: Boolean = false, $includeItemGradePriceGuidance: Boolean = false, $includeItemGradeRecommendations: Boolean = false, $includeItemGradeMetricsTrends: Boolean = false, $includeItemGradeListings: Boolean = false, $includeOtherGradePriceGuidance: Boolean = false, $includeOtherGradeRecommendations: Boolean = false, $includeOtherGradeMetricsTrends: Boolean = false, $includeOtherGradeListings: Boolean = false, $includeUngradedCondition: Boolean = false, $includeMarketplaceListings: Boolean = false, $listingInput: ListingV2ByIdInput!, $upgInput: TradingCardViewItemGuidanceInput!, $marketplaceListingInput: PriceGuidanceMarketplaceListingsInput!, $priceGuidanceListingsInput: PriceGuidanceListingsInput!, $suggestedPriceType: SuggestedPriceType = MEDIAN_PRICE, $tradingCardPriceGuidanceGraderFilter: TradingCardPriceGuidanceGraderFilter!) {
listingV2ById(listingInput: $listingInput) {
  listing {
    ...ListingInfoFragment @include(if: $includeInfo)
    items {
      autoTagProduct {
        id
      }
      itemCollectiblePriceGuidance {
        tradingCardsOnViewItem(input: $upgInput) {
          priceGuidance @include(if: $includeItemGradePriceGuidance) {
            ...UnifiedPriceGuidanceResultFragment
          }
          priceGuidanceByUngradedCondition @include(if: $includeUngradedCondition) {
            ...UnifiedPriceGuidanceOtherGradeResultFragment
          }
          priceGuidanceByGradingCompany(input: $tradingCardPriceGuidanceGraderFilter) @include(if: $includeOtherGradePriceGuidance) {
            ...GraderPriceGuidanceFragment
          }
        }
      }
    }
  }
}
}

fragment ListingInfoFragment on ListingV2 {
listingId
category {
  primaryCategory {
    id
  }
}
photos {
  ebayPictureUrl
}
sellerProduct {
  title
  epid {
    id
  }
}
itemCondition {
  id
  displayName
  itemConditionDescriptors {
    conditionDescriptor {
      id
      displayName
    }
    conditionDescriptorValues {
      id
      displayName
    }
  }
}
}

fragment UnifiedPriceGuidanceResultFragment on PriceGuidanceResult {
recommendations @include(if: $includeItemGradeRecommendations) {
  fixedPrice {
    ...PriceGuidanceSuggestionFragment
  }
  auction(suggestedPriceType: $suggestedPriceType) {
    ...PriceGuidanceSuggestionFragment
  }
  soldPriceRange {
    minPrice {
      ...ConvertedPriceFragment
    }
    maxPrice {
      ...ConvertedPriceFragment
    }
  }
}
metricsTrends @include(if: $includeItemGradeMetricsTrends) {
  medianPrice {
    ...ConvertedPriceFragment
  }
  itemSoldCount
  soldDate
}
... @include(if: $includeItemGradeListings) {
  listings(priceGuidanceListingsInput: $priceGuidanceListingsInput) @skip(if: $includeMarketplaceListings) {
    ...PriceGuidanceItemMetricFragment
  }
  marketplaceListings(input: $marketplaceListingInput) @include(if: $includeMarketplaceListings) {
    ...PriceGuidanceMarketplaceListingMetricFragment
  }
}
meta {
  totalTransactions
  totalUnitSold
  totalSellers
  dateWindowAppliedInDays
}
}

fragment PriceGuidanceSuggestionFragment on PriceGuidanceSuggestion {
suggestedPrice {
  ...ConvertedPriceFragment
}
}

fragment ConvertedPriceFragment on ConvertedPrice {
original {
  ...PriceFragment
}
converted {
  ...PriceFragment
}
}

fragment PriceFragment on Price {
amount
currency
}

fragment PriceGuidanceItemMetricFragment on PriceGuidanceItemMetric {
proofPoint {
  ...PriceGuidanceProofPointFragment
}
price {
  ...ConvertedPriceFragment
}
shippingCost {
  ...ConvertedPriceFragment
}
soldDate
}

fragment PriceGuidanceProofPointFragment on PriceGuidanceProofPoint {
listingId
title
image {
  url
  height
  width
}
mskuDetails {
  recommendedTradingCardProduct {
    id
    title
    imageUrls
  }
  variationId
}
listingFormat
condition {
  id
  categoryId
}
aspects {
  displayName
  aspectValues
}
status
bestOffer
bidCount
quantity
source
}

fragment PriceGuidanceMarketplaceListingMetricFragment on PriceGuidanceMarketplaceListingMetric {
proofPoint {
  ...PriceGuidanceProofPointFragment
}
price {
  original {
    ...AmountFragment
  }
  converted {
    ...AmountFragment
  }
}
shippingCost {
  original {
    ...AmountFragment
  }
  converted {
    ...AmountFragment
  }
}
soldDate
}

fragment AmountFragment on Amount {
value
currency
}

fragment GraderPriceGuidanceFragment on TradingCardPriceGuidanceGraderStats {
grader {
  id
  displayName
}
grades {
  grade {
    id
    displayName
  }
  priceGuidance {
    ...UnifiedPriceGuidanceOtherGradeResultFragment
  }
}
}

fragment UnifiedPriceGuidanceOtherGradeResultFragment on PriceGuidanceResult {
recommendations @include(if: $includeOtherGradeRecommendations) {
  fixedPrice {
    ...PriceGuidanceSuggestionFragment
  }
  auction(suggestedPriceType: $suggestedPriceType) {
    ...PriceGuidanceSuggestionFragment
  }
  soldPriceRange {
    minPrice {
      ...ConvertedPriceFragment
    }
    maxPrice {
      ...ConvertedPriceFragment
    }
  }
}
metricsTrends @include(if: $includeOtherGradeMetricsTrends) {
  medianPrice {
    ...ConvertedPriceFragment
  }
  itemSoldCount
  soldDate
}
... @include(if: $includeOtherGradeListings) {
  listings(priceGuidanceListingsInput: $priceGuidanceListingsInput) @skip(if: $includeMarketplaceListings) {
    ...PriceGuidanceItemMetricFragment
  }
  marketplaceListings(input: $marketplaceListingInput) @include(if: $includeMarketplaceListings) {
    ...PriceGuidanceMarketplaceListingMetricFragment
  }
}
meta {
  totalTransactions
  totalUnitSold
  totalSellers
  dateWindowAppliedInDays
}
}`;

export function parseMoneyField(field) {
  const obj = field && (field.converted || field.original || field);
  if (!obj || typeof obj !== 'object') return null;
  const raw = obj.amount != null ? obj.amount : obj.value;
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? { amount: n, currency: obj.currency || 'USD' } : null;
}

export function parseSoldListings(rows) {
  return (Array.isArray(rows) ? rows : [])
    .map((row) => {
      if (!row) return null;
      const pp = row.proofPoint || {};
      const p = parseMoneyField(row.price);
      const sh = parseMoneyField(row.shippingCost);
      const mskuProd = pp.mskuDetails && pp.mskuDetails.recommendedTradingCardProduct;
      const rawImg = (pp.image && pp.image.url) || (mskuProd && Array.isArray(mskuProd.imageUrls) && mskuProd.imageUrls[0]) || '';
      const imgUrl = typeof rawImg === 'string' && /^https:\/\//i.test(rawImg) ? rawImg : null;
      const aspects = Array.isArray(pp.aspects)
        ? pp.aspects
          .filter((a) => a && a.displayName && Array.isArray(a.aspectValues) && a.aspectValues.length)
          .map((a) => ({ name: String(a.displayName).trim(), value: a.aspectValues.join(', ').trim() }))
        : [];
      return {
        listingId: pp.listingId || null,
        title: pp.title || (mskuProd && mskuProd.title) || '',
        imageUrl: imgUrl,
        soldDate: row.soldDate || '',
        price: p ? p.amount : null,
        currency: (p && p.currency) || (sh && sh.currency) || 'USD',
        shipping: sh ? sh.amount : 0,
        format: pp.listingFormat || (Number(pp.bidCount || 0) > 0 ? 'AUCTION' : ''),
        bestOffer: !!pp.bestOffer,
        bidCount: Number(pp.bidCount || 0),
        quantity: Number(pp.quantity || 1),
        aspects,
      };
    })
    .filter((s) => s && (s.price != null || s.soldDate))
    .sort((a, b) => String(b.soldDate).localeCompare(String(a.soldDate)));
}

export function parseMarketPayload(json) {
  const listing = json && json.data && json.data.listingV2ById && json.data.listingV2ById.listing;
  if (!listing) return null;
  const item0 = Array.isArray(listing.items) ? listing.items[0] : null;
  const epid = (listing.sellerProduct && listing.sellerProduct.epid && listing.sellerProduct.epid.id)
    || (item0 && item0.autoTagProduct && item0.autoTagProduct.id)
    || null;
  const categoryId = (listing.category && listing.category.primaryCategory && listing.category.primaryCategory.id) || '183454';
  const conditionId = (listing.itemCondition && listing.itemCondition.id) || '2750';
  const title = (listing.sellerProduct && listing.sellerProduct.title) || '';

  let ownGrader = null;
  let ownGrade = null;
  const descs = (listing.itemCondition && listing.itemCondition.itemConditionDescriptors) || [];
  for (const d of descs) {
    const cid = d && d.conditionDescriptor && d.conditionDescriptor.id;
    const val = Array.isArray(d && d.conditionDescriptorValues) ? d.conditionDescriptorValues[0] : null;
    if (!val) continue;
    if (cid === '27501') ownGrader = shortGraderName(val.displayName, val.id);
    if (cid === '27502') ownGrade = String(val.displayName || '').trim();
  }

  const tc = item0 && item0.itemCollectiblePriceGuidance && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem;
  const extractGuidance = (pg) => {
    if (!pg) return null;
    const rec = pg.recommendations || {};
    const sug = (rec.fixedPrice && rec.fixedPrice.suggestedPrice && rec.fixedPrice.suggestedPrice.original)
      || (rec.auction && rec.auction.suggestedPrice && rec.auction.suggestedPrice.original)
      || null;
    const rng = rec.soldPriceRange || {};
    const min = rng.minPrice && rng.minPrice.original;
    const max = rng.maxPrice && rng.maxPrice.original;
    const meta = pg.meta || {};
    const count = Number(meta.totalTransactions || meta.totalUnitSold || 0);
    if (!sug && !count) return null;
    return {
      amount: sug ? Number(sug.amount) : null,
      currency: (sug && sug.currency) || (min && min.currency) || 'USD',
      min: min ? Number(min.amount) : null,
      max: max ? Number(max.amount) : null,
      count,
      windowDays: Number(meta.dateWindowAppliedInDays || 90),
    };
  };

  const ownPg = tc && tc.priceGuidance;
  const ownGuidance = extractGuidance(ownPg);
  const recentSales = parseSoldListings(ownPg && ownPg.listings);

  const raw = extractGuidance(tc && tc.priceGuidanceByUngradedCondition);
  const byGrader = ((tc && tc.priceGuidanceByGradingCompany) || []).map((g) => ({
    grader: shortGraderName(g.grader && g.grader.displayName, g.grader && g.grader.id),
    graderId: (g.grader && g.grader.id) || null,
    grades: (g.grades || [])
      .map((gr) => {
        const stats = extractGuidance(gr.priceGuidance);
        if (!stats) return null;
        return {
          grade: String((gr.grade && gr.grade.displayName) || '').trim(),
          gradeId: (gr.grade && gr.grade.id) || null,
          ...stats,
        };
      })
      .filter(Boolean),
  })).filter((g) => g.grades.length);

  return { epid, categoryId, conditionId, title, ownGrader, ownGrade, ownGuidance, recentSales, raw, byGrader };
}

export function parsePopPayload(json) {
  const entry = json && Array.isArray(json.input) ? json.input[0] : null;
  if (!entry) return null;
  const specTitle = (entry.specificationProperty && entry.specificationProperty.description) || '';
  const psa = (entry.populationReports || []).find((r) => r && r.professionalGrader === 'PSA');
  if (!psa) return specTitle ? { specTitle, byGrade: null, total: null, updatedAt: null } : null;
  const d = psa.populationReportDetail || {};
  const byGrade = {
    10: d.grade10, 9: d.grade9, 8: d.grade8, 7: d.grade7, 6: d.grade6,
    5: d.grade5, 4: d.grade4, 3: d.grade3, 2: d.grade2, 1.5: d.grade1pt5, 1: d.grade1, Auth: d.auth,
  };
  const total = psa.certifiedTradingCardPopulationStatistics && psa.certifiedTradingCardPopulationStatistics.populationOfAllGrades;
  return { specTitle, byGrade, total: typeof total === 'number' ? total : null, updatedAt: psa.lastUpdatedAt || null };
}

export async function fetchJsonSameOrigin(url, extraHeaders = {}) {
  const res = await fetchWithTimeout(
    url,
    { credentials: 'include', headers: { accept: 'application/json', ...extraHeaders } },
    ITEM_TIMEOUT_MS,
  );
  if (res.status === 401 || res.status === 403 || /signin\.ebay\./i.test(res.url || '')) {
    return { authRequired: true };
  }
  if (!res.ok) throw httpError(res.status, url);
  const ct = (res.headers && res.headers.get('content-type')) || '';
  if (!ct.includes('json')) {
    const txt = await res.text();
    if (/signin|Sign in to your account/i.test(txt)) return { authRequired: true };
    try { return { json: JSON.parse(txt) }; } catch { return { authRequired: true }; }
  }
  return { json: await res.json() };
}

export async function loadMarketData(itemId, knownEpid, onUpdate) {
  const cached = marketCache.get(itemId);
  if (cached && cached.done) return cached;
  const state = { done: false, market: null, pop: null, gradeSales: new Map(), authRequired: false, error: null };
  marketCache.set(itemId, state);

  const fetchPop = async (epid, catId = '183454', condId = '2750') => {
    if (!epid) return;
    try {
      const popUrl = `https://www.ebay.com/wcs/get-multi-grader-pop-report?epid=${encodeURIComponent(epid)}&categoryId=${encodeURIComponent(catId)}&marketplaceId=EBAY-US&conditionId=${encodeURIComponent(condId)}`;
      const r = await fetchJsonSameOrigin(popUrl);
      if (r.json) {
        state.pop = parsePopPayload(r.json);
        if (onUpdate) onUpdate(state);
      }
    } catch (e) {
      log('pop report fetch failed', itemId, e);
    }
  };

  try {
    const mktUrl = `https://www.ebay.com/wcs/get-market-data/listing-id?listingid=${encodeURIComponent(itemId)}`;
    const popPromise = knownEpid ? fetchPop(knownEpid) : null;
    const mktRes = await fetchJsonSameOrigin(mktUrl);
    if (mktRes.authRequired) {
      state.authRequired = true;
    } else {
      state.market = parseMarketPayload(mktRes.json);
      if (state.market && state.market.ownGrader && state.market.ownGrade) {
        state.gradeSales.set(`${state.market.ownGrader}:${state.market.ownGrade}`, {
          done: true,
          loading: false,
          sales: state.market.recentSales || [],
          windowDays: (state.market.ownGuidance && state.market.ownGuidance.windowDays) || 90,
          authRequired: false,
          error: null,
        });
      }
    }
    if (onUpdate) onUpdate(state);
    const discoveredEpid = state.market && state.market.epid;
    if (!popPromise && discoveredEpid) {
      await fetchPop(discoveredEpid, state.market.categoryId, state.market.conditionId);
    } else if (popPromise) {
      await popPromise;
    }
  } catch (e) {
    warn('market insights fetch failed', itemId, e);
    state.error = (e && e.message) || 'Failed to load market insights';
    marketCache.delete(itemId); // allow retrying transient failures
  } finally {
    state.done = !state.error;
    if (onUpdate) onUpdate(state);
  }
  return state;
}

export function extractApolloCsrfToken(html) {
  if (!html) return null;
  // 1. Direct JSON / escaped JSON
  const direct = html.match(/\\?"apolloCsrfToken\\?"\s*:\s*\\?"([^"\\]{16,})\\?"/);
  if (direct && direct[1]) return direct[1];

  // 2. React Router v7 turbo-stream (streamController.enqueue("..."))
  let stream = '';
  const enqueueRe = /streamController\.enqueue\(\s*("(?:\\.|[^"\\])*")\s*\)/g;
  let m;
  while ((m = enqueueRe.exec(html)) !== null) {
    try {
      stream += JSON.parse(m[1]);
    } catch {
      // Handle non-JSON escapes such as \' if present in JS string literals
      try { stream += JSON.parse(m[1].replace(/\\'/g, "'")); } catch {}
    }
  }
  if (stream) {
    const values = [];
    for (const rawLine of stream.split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const jsonPart = /^[PE]\d+:/.test(line) ? line.slice(line.indexOf(':') + 1) : line;
      try {
        const parsed = JSON.parse(jsonPart);
        if (Array.isArray(parsed)) {
          for (const item of parsed) values.push(item);
        }
      } catch {}
    }
    const keyIdx = values.indexOf('apolloCsrfToken');
    if (keyIdx >= 0) {
      const prop = `_${keyIdx}`;
      for (const item of values) {
        if (item && typeof item === 'object' && !Array.isArray(item) && typeof item[prop] === 'number') {
          const val = values[item[prop]];
          if (typeof val === 'string' && val.length >= 16) return val;
        }
      }
      const next = values[keyIdx + 1];
      if (typeof next === 'string' && /^[0-9a-f]{32,}$/i.test(next)) return next;
    }
  }

  // 3. Fallback: adjacent turbo-stream tuple ("apolloCsrfToken","<hex>") anywhere in SSR payload
  const adj = html.match(/\\?"apolloCsrfToken\\?"\s*,\s*\\?"([0-9a-f]{40,})\\?"/i);
  if (adj && adj[1]) return adj[1];
  return null;
}

export async function getWcsApolloSrt(itemId, forceRefresh = false) {
  if (!forceRefresh && wcsApolloSrt) return { token: wcsApolloSrt };
  if (!forceRefresh && window.__apolloCompatClient && window.__apolloCompatClient.headers && window.__apolloCompatClient.headers.srt) {
    wcsApolloSrt = String(window.__apolloCompatClient.headers.srt);
    return { token: wcsApolloSrt };
  }
  if (wcsApolloSrtPromise) return wcsApolloSrtPromise;
  wcsApolloSrtPromise = (async () => {
    const url = `https://www.ebay.com/wcs/unified-module/listing-id?reload=0&pageid=4429486&eventfamily=ITM&listingid=${encodeURIComponent(itemId)}`;
    const res = await fetchWithTimeout(url, { credentials: 'include', headers: { accept: 'text/html' } }, ITEM_TIMEOUT_MS);
    if (res.status === 401 || res.status === 403 || /signin\.ebay\./i.test(res.url || '')) {
      return { authRequired: true };
    }
    if (!res.ok) throw httpError(res.status, url);
    const html = await res.text();
    if (/Sign in to your account/i.test(html) && !html.includes('apolloCsrfToken')) {
      return { authRequired: true };
    }
    const token = extractApolloCsrfToken(html);
    if (!token) {
      warn('apolloCsrfToken not found in unified-module HTML', {
        len: html.length,
        hasKey: html.includes('apolloCsrfToken'),
        hasStream: html.includes('streamController.enqueue'),
        hasForbbiden: html.includes('Forbbiden'),
      });
      throw new Error(html.includes('Forbbiden') ? 'eBay rejected insights token request' : 'Missing eBay insights token');
    }
    wcsApolloSrt = token;
    return { token: wcsApolloSrt };
  })().finally(() => {
    wcsApolloSrtPromise = null;
  });
  return wcsApolloSrtPromise;
}

export async function postWcsApollo(itemId, query, variables) {
  const hadCached = !!wcsApolloSrt;
  const attempt = async (forceRefresh) => {
    const tok = await getWcsApolloSrt(itemId, forceRefresh);
    if (tok.authRequired) return { authRequired: true };
    const url = 'https://www.ebay.com/wcs/apollo';
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'include',
        headers: { accept: 'application/json', 'content-type': 'application/json', srt: tok.token },
        body: JSON.stringify({ query, variables }),
      },
      ITEM_TIMEOUT_MS,
    );
    if (res.status === 401 || res.status === 403 || /signin\.ebay\./i.test(res.url || '')) {
      return { authRequired: true, status: res.status };
    }
    if (!res.ok) throw httpError(res.status, url);
    const ct = (res.headers && res.headers.get('content-type')) || '';
    if (!ct.includes('json')) {
      const txt = await res.text();
      if (/signin|Sign in to your account/i.test(txt)) return { authRequired: true };
      try { return { json: JSON.parse(txt) }; } catch { throw new Error('Unexpected non-JSON response'); }
    }
    return { json: await res.json() };
  };
  let res = await attempt(false);
  if (res.authRequired && hadCached) {
    wcsApolloSrt = null;
    res = await attempt(true);
  }
  return res;
}

export async function loadGradeRecentSales(itemId, state, target, onUpdate) {
  if (!state || !state.market || !target) return null;
  const key = `${target.grader}:${target.grade}`;
  if (!state.gradeSales) state.gradeSales = new Map();
  const existing = state.gradeSales.get(key);
  if (existing && ((existing.done && !existing.error) || existing.loading)) return existing;

  const entry = {
    done: false,
    loading: true,
    sales: [],
    windowDays: target.windowDays || 90,
    authRequired: false,
    error: null,
  };
  state.gradeSales.set(key, entry);
  if (onUpdate) onUpdate(state);

  try {
    const graderId = String(target.graderId || PSA_GRADER_ID);
    const gradeId = String(target.gradeId || PSA_GRADE_IDS[target.grade] || '');
    const listInput = {
      pagination: { maxPageSize: 5, pageIndex: 0 },
      sortBy: 'DATE_LAST_SOLD_DESC',
    };
    const variables = {
      includeInfo: false,
      includeItemGradePriceGuidance: false,
      includeItemGradeRecommendations: false,
      includeItemGradeMetricsTrends: false,
      includeItemGradeListings: false,
      includeOtherGradePriceGuidance: true,
      includeOtherGradeRecommendations: true,
      includeOtherGradeMetricsTrends: false,
      includeOtherGradeListings: true,
      includeUngradedCondition: false,
      includeMarketplaceListings: false,
      listingInput: { listingId: String(itemId) },
      upgInput: {
        timeWindow: { daysToLookBack: Number(target.windowDays || 90) },
        listingFormat: ['AUCTION', 'BIN'],
        timezone: 'America/Los_Angeles',
        dynamicDateRangeLookupEnabled: true,
        sources: ['EBAY'],
      },
      marketplaceListingInput: listInput,
      priceGuidanceListingsInput: listInput,
      suggestedPriceType: 'MEDIAN_PRICE',
      tradingCardPriceGuidanceGraderFilter: {
        graderGradeFilters: [{ graderId, gradeIds: [gradeId] }],
      },
    };
    const res = await postWcsApollo(itemId, OTHER_GRADE_SALES_QUERY, variables);
    if (res.authRequired) {
      entry.authRequired = true;
    } else {
      const json = res.json;
      if (json && !json.data && Array.isArray(json.errors) && json.errors.length) {
        throw new Error((json.errors[0] && json.errors[0].message) || 'eBay GraphQL error');
      }
      const item0 = json && json.data && json.data.listingV2ById && json.data.listingV2ById.listing
        && Array.isArray(json.data.listingV2ById.listing.items)
        && json.data.listingV2ById.listing.items[0];
      const byCo = (item0 && item0.itemCollectiblePriceGuidance
        && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem
        && item0.itemCollectiblePriceGuidance.tradingCardsOnViewItem.priceGuidanceByGradingCompany) || [];
      const co = byCo.find((g) => g && g.grader && String(g.grader.id) === graderId) || byCo[0];
      const grades = (co && co.grades) || [];
      const gr = grades.find((x) => x && x.grade && String(x.grade.id) === gradeId) || grades[0];
      const pg = gr && gr.priceGuidance;
      entry.sales = parseSoldListings(pg && pg.listings);
      const appliedDays = pg && pg.meta && Number(pg.meta.dateWindowAppliedInDays);
      if (appliedDays > 0) entry.windowDays = appliedDays;
    }
  } catch (e) {
    warn('grade sales fetch failed', itemId, key, e);
    entry.error = (e && e.message) || 'Failed to load sales';
  } finally {
    entry.loading = false;
    entry.done = !entry.error;
    if (onUpdate) onUpdate(state);
  }
  return entry;
}
