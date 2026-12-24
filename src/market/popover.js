import {
  GRADER_MAP,
  buildCardLadderTarget,
  cleanCardQuery,
  fmtMoney,
  fmtSoldDate,
  shortGraderName,
} from '../config.js';
import { el, makeDollarIcon, makeExternalLinkIcon, makeLadderIcon } from '../ui/dom.js';
import {
  PSA_GRADER_ID,
  PSA_GRADE_IDS,
  loadGradeRecentSales,
  loadMarketData,
  marketCache,
} from './api.js';

let marketPop = null;
let marketAnchorBtn = null;
let marketActiveId = null;
let expandedSaleKey = null;
let selectedSalesGrade = null;

export function buildSaleDrawer(sale, fallbackGrader, fallbackGrade) {
  const aspectMap = new Map((sale.aspects || []).map((a) => [a.name.toLowerCase(), a.value]));
  const rawGrader = aspectMap.get('professional grader');
  const rawGrade = aspectMap.get('grade');
  const gradedVal = aspectMap.get('graded');
  const graderShort = rawGrader ? shortGraderName(rawGrader, null) : (fallbackGrader || null);
  const gradeVal = rawGrade || fallbackGrade || '';
  const condLine = graderShort && gradeVal
    ? `Graded - ${graderShort} ${gradeVal}`
    : graderShort
      ? `Graded - ${graderShort}`
      : /^no$/i.test(gradedVal || '')
        ? 'Ungraded'
        : '';

  const total = sale.price != null ? sale.price + (sale.shipping > 0 ? sale.shipping : 0) : null;
  const dt = fmtSoldDate(sale.soldDate);
  const fmtTxt = sale.format === 'AUCTION'
    ? (sale.bidCount ? `Auction · ${sale.bidCount} ${sale.bidCount === 1 ? 'bid' : 'bids'}` : 'Auction')
    : sale.bestOffer ? 'Best Offer' : 'Buy It Now';
  const qtyDate = [`Qty ${sale.quantity || 1}`, dt].filter(Boolean).join(' · ');

  const infoChildren = [
    el('div', { className: 'psa-cf-sale-title' }, sale.title || 'Sold listing'),
    condLine ? el('div', { className: 'psa-cf-sale-sub' }, condLine) : null,
    total != null ? el('div', { className: 'psa-cf-sale-price' }, fmtMoney(total, sale.currency)) : null,
    el('div', { className: 'psa-cf-sale-sub' }, fmtTxt),
    el('div', { className: 'psa-cf-sale-sub' }, qtyDate),
  ];
  if (sale.listingId) {
    infoChildren.push(el(
      'div',
      { className: 'psa-cf-sale-actions' },
      el('a', { className: 'psa-cf-mkt-link', href: `https://www.ebay.com/itm/${sale.listingId}`, target: '_blank', rel: 'noopener noreferrer' }, 'View listing on eBay', makeExternalLinkIcon()),
    ));
  }

  const heroChildren = [];
  if (sale.imageUrl) {
    heroChildren.push(el('img', { className: 'psa-cf-sale-img', src: sale.imageUrl, alt: sale.title || 'Sold card photo', loading: 'lazy' }));
  }
  heroChildren.push(el('div', null, ...infoChildren));
  return el('div', { className: 'psa-cf-sale-drawer' }, el('div', { className: 'psa-cf-sale-hero' }, ...heroChildren));
}

export function ensureMarketPopover() {
  if (marketPop && marketPop.isConnected) return marketPop;
  marketPop = el('div', { id: 'psa-cf-mkt-pop', hidden: true, role: 'dialog', 'aria-label': 'Card market insights' });
  document.body.appendChild(marketPop);
  document.addEventListener('pointerdown', (e) => {
    if (!marketPop || marketPop.hidden) return;
    if (marketPop.contains(e.target) || (e.target && e.target.closest && e.target.closest('.psa-cf-mkt-btn'))) return;
    closeMarketPopover();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && marketPop && !marketPop.hidden) closeMarketPopover();
  });
  window.addEventListener('resize', () => {
    if (marketPop && !marketPop.hidden) positionMarketPopover();
  }, { passive: true });
  return marketPop;
}

export function closeMarketPopover() {
  expandedSaleKey = null;
  selectedSalesGrade = null;
  if (marketAnchorBtn) marketAnchorBtn.setAttribute('aria-expanded', 'false');
  marketAnchorBtn = null;
  marketActiveId = null;
  if (marketPop) marketPop.hidden = true;
}

export function positionMarketPopover() {
  if (!marketPop || marketPop.hidden || !marketAnchorBtn || !marketAnchorBtn.isConnected) return;
  const rect = marketAnchorBtn.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = 12;
  const pw = marketPop.offsetWidth || 360;
  const ph = marketPop.offsetHeight || 240;
  let left = rect.left;
  if (left + pw > vw - pad) left = vw - pad - pw;
  if (left < pad) left = pad;
  let top = rect.bottom + 6;
  if (top + ph > vh - pad && rect.top - 6 - ph >= pad) {
    top = rect.top - 6 - ph;
  } else if (top + ph > vh - pad) {
    top = Math.max(pad, vh - pad - ph);
  }
  marketPop.style.left = `${Math.round(left)}px`;
  marketPop.style.top = `${Math.round(top)}px`;
}

export function renderMarketPopover(ctx, state) {
  const pop = ensureMarketPopover();
  const mkt = state && state.market;
  const popData = state && state.pop;
  const displayTitle = (mkt && mkt.title) || (popData && popData.specTitle) || ctx.title || `Listing #${ctx.itemId}`;
  const graderLabel = (mkt && mkt.ownGrader) || ctx.grader || null;
  const gradeLabel = (mkt && mkt.ownGrade) || null;
  const closeBtn = el('button', { type: 'button', className: 'psa-cf-mkt-close', 'aria-label': 'Close market insights' }, '×');
  closeBtn.addEventListener('click', (e) => { e.stopPropagation(); closeMarketPopover(); });

  const body = [
    el('div', { className: 'psa-cf-mkt-head' }, el('div', { className: 'psa-cf-mkt-title' }, displayTitle), closeBtn),
  ];

  if (!state || (!state.done && !mkt && !state.authRequired && !state.error)) {
    body.push(el('div', { className: 'psa-cf-mkt-msg' }, 'Loading eBay market data…'));
  } else if (state.authRequired) {
    body.push(el('div', { className: 'psa-cf-mkt-msg' }, 'Sign in to eBay to view Price Guide values and recent comps.'));
  } else if (state.error) {
    body.push(el('div', { className: 'psa-cf-mkt-msg' }, `Couldn't load market data (${state.error}).`));
  } else {
    const metaParts = [];
    if (graderLabel) metaParts.push(el('span', { className: 'psa-cf-mkt-chip' }, gradeLabel ? `${graderLabel} ${gradeLabel}` : graderLabel));
    if (popData && popData.total != null) metaParts.push(el('span', null, `Total PSA Pop: ${popData.total.toLocaleString('en-US')}`));
    const firstGraderWin = mkt && mkt.byGrader && mkt.byGrader[0] && mkt.byGrader[0].grades[0] && mkt.byGrader[0].grades[0].windowDays;
    const windowDays = (mkt && mkt.ownGuidance && mkt.ownGuidance.windowDays) || firstGraderWin || 90;
    metaParts.push(el('span', null, `${windowDays}d eBay sales`));
    body.push(el('div', { className: 'psa-cf-mkt-meta' }, ...metaParts));

    const hasAnyPrices = !!(mkt && (mkt.ownGuidance || (mkt.byGrader && mkt.byGrader.length) || (mkt.recentSales && mkt.recentSales.length)));
    if (!hasAnyPrices) {
      body.push(el('div', { className: 'psa-cf-mkt-msg' }, 'No eBay Price Guide sales data found for this listing in the last 90 days.'));
    } else {
      // 1. PSA 10 / 9 / 8 grid (click any populated grade to load its recent sales on demand)
      const psaGroup = (mkt.byGrader || []).find((g) => g.grader === 'PSA');
      const psaMap = new Map((psaGroup ? psaGroup.grades : []).map((g) => [g.grade, g]));
      const activeSalesGrader = selectedSalesGrade ? selectedSalesGrade.grader : graderLabel;
      const activeSalesGrade = selectedSalesGrade ? selectedSalesGrade.grade : gradeLabel;
      const psaSpecs = ['10', '9', '8'].map((gr) => {
        const d = psaMap.get(gr);
        const popCount = popData && popData.byGrade && typeof popData.byGrade[gr] === 'number' ? popData.byGrade[gr] : null;
        let rangeTxt = null;
        if (d && d.min != null && d.max != null) {
          const minTxt = fmtMoney(d.min, d.currency);
          const maxTxt = fmtMoney(d.max, d.currency);
          if (minTxt !== maxTxt) rangeTxt = `${minTxt}–${maxTxt}`;
        }
        return {
          gr,
          d,
          rangeTxt,
          soldTxt: d ? `${d.count} sold` : null,
          popTxt: popCount != null ? `Pop ${popCount.toLocaleString('en-US')}` : null,
        };
      });
      const hasAnyRange = psaSpecs.some((s) => s.rangeTxt);
      const hasAnySold = psaSpecs.some((s) => s.soldTxt);
      const hasAnyPop = psaSpecs.some((s) => s.popTxt);
      const gridCells = psaSpecs.map(({ gr, d, rangeTxt, soldTxt, popTxt }) => {
        const isCur = graderLabel === 'PSA' && gradeLabel === gr;
        const isSelected = activeSalesGrader === 'PSA' && activeSalesGrade === gr;
        const canClick = Boolean(d || isCur);
        const subNodes = [];
        const pushSub = (txt) => subNodes.push(
          el('div', { className: 'psa-cf-mkt-sub-line', 'aria-hidden': txt ? undefined : 'true' }, txt || '\u00A0'),
        );
        if (hasAnyRange) pushSub(rangeTxt);
        if (hasAnySold) pushSub(soldTxt);
        if (hasAnyPop) pushSub(popTxt);
        const cellChildren = [
          el('div', { className: 'psa-cf-mkt-grade' }, `PSA ${gr}`),
          el('div', { className: 'psa-cf-mkt-val' }, d ? fmtMoney(d.amount, d.currency) : '—'),
          subNodes.length ? el('div', { className: 'psa-cf-mkt-sub' }, ...subNodes) : null,
        ];
        if (!canClick) {
          return el('div', { className: `psa-cf-mkt-cell${isSelected ? ' is-selected' : ''}` }, ...cellChildren);
        }
        const cellBtn = el(
          'button',
          {
            type: 'button',
            className: `psa-cf-mkt-cell${isSelected ? ' is-selected' : ''}`,
            'aria-pressed': String(isSelected),
            title: isSelected
              ? (isCur ? `Showing PSA ${gr} recent sales` : `Showing PSA ${gr} recent sales (click to return to ${graderLabel && gradeLabel ? `${graderLabel} ${gradeLabel}` : 'listing'} sales)`)
              : `Load PSA ${gr} recent sales`,
          },
          ...cellChildren,
        );
        cellBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const curEntry = state.gradeSales && state.gradeSales.get(`PSA:${gr}`);
          if (selectedSalesGrade && selectedSalesGrade.grader === 'PSA' && selectedSalesGrade.grade === gr && !isCur && !(curEntry && curEntry.error)) {
            selectedSalesGrade = null;
            expandedSaleKey = null;
            renderMarketPopover(ctx, state);
            return;
          }
          const target = {
            grader: 'PSA',
            grade: gr,
            graderId: (psaGroup && psaGroup.graderId) || PSA_GRADER_ID,
            gradeId: (d && d.gradeId) || PSA_GRADE_IDS[gr] || null,
            windowDays: (d && d.windowDays) || windowDays,
          };
          selectedSalesGrade = target;
          expandedSaleKey = null;
          renderMarketPopover(ctx, state);
          loadGradeRecentSales(ctx.itemId, state, target, (st) => {
            if (marketActiveId === ctx.itemId && marketPop && !marketPop.hidden) {
              renderMarketPopover(ctx, st);
            }
          });
        });
        return cellBtn;
      });
      body.push(el('div', { className: 'psa-cf-mkt-grid' }, ...gridCells));

      // 2. Other grades/graders strip (e.g. CGC 9/8.5, PSA 7, BGS 9)
      const others = [];
      for (const grp of mkt.byGrader || []) {
        for (const gr of grp.grades) {
          if (grp.grader === 'PSA' && (gr.grade === '10' || gr.grade === '9' || gr.grade === '8')) continue;
          const isCur = graderLabel === grp.grader && gradeLabel === gr.grade;
          others.push({ label: `${grp.grader} ${gr.grade}`, val: fmtMoney(gr.amount, gr.currency), count: gr.count, isCur });
        }
      }
      if (others.length) {
        others.sort((a, b) => Number(b.isCur) - Number(a.isCur));
        body.push(el(
          'div',
          { className: 'psa-cf-mkt-others' },
          ...others.slice(0, 6).map((o) => el(
            'span',
            { className: `psa-cf-mkt-other${o.isCur ? ' is-current' : ''}` },
            `${o.label}: ${o.val} (${o.count})`,
          )),
        ));
      }

      // 3. Recent sales list (up to 5)
      const renderSalesList = (sales, saleGrader, saleGrade, saleWinDays) => {
        const suffix = saleGrader && saleGrade ? ` · ${saleGrader} ${saleGrade}` : '';
        if (sales && sales.length) {
          body.push(el('div', { className: 'psa-cf-mkt-sec' }, `Recent sales${suffix}`));
          const compRows = sales.slice(0, 5).map((s, idx) => {
            const dt = fmtSoldDate(s.soldDate);
            const fmtTxt = s.format === 'AUCTION'
              ? (s.bidCount ? `Auction (${s.bidCount} ${s.bidCount === 1 ? 'bid' : 'bids'})` : 'Auction')
              : s.bestOffer ? 'Best Offer' : 'Buy It Now';
            const total = s.price != null ? s.price + (s.shipping > 0 ? s.shipping : 0) : null;
            const totalTxt = fmtMoney(total, s.currency);
            const saleKey = `${ctx.itemId}:${saleGrader || ''}:${saleGrade || ''}:${s.listingId || idx}`;
            const isOpen = expandedSaleKey === saleKey;
            const priceBtn = el(
              'button',
              {
                type: 'button',
                className: 'psa-cf-mkt-comp-btn',
                title: isOpen ? 'Hide sale details' : 'Show sale details',
                'aria-expanded': String(isOpen),
              },
              totalTxt,
            );
            priceBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              expandedSaleKey = expandedSaleKey === saleKey ? null : saleKey;
              renderMarketPopover(ctx, state);
            });
            return el(
              'div',
              { className: 'psa-cf-mkt-comp', title: s.title || undefined },
              el('div', { className: 'psa-cf-mkt-comp-row' }, el('span', { className: 'psa-cf-mkt-comp-meta' }, `${dt || 'Sold'} · ${fmtTxt}`), priceBtn),
              isOpen ? buildSaleDrawer(s, saleGrader, saleGrade) : null,
            );
          });
          body.push(el('div', { className: 'psa-cf-mkt-comps' }, ...compRows));
        } else if (saleGrader && saleGrade) {
          body.push(el('div', { className: 'psa-cf-mkt-msg' }, `No ${saleGrader} ${saleGrade} sales in the last ${saleWinDays} days.`));
        }
      };

      if (selectedSalesGrade) {
        const gradeKey = `${selectedSalesGrade.grader}:${selectedSalesGrade.grade}`;
        const gradeEntry = state.gradeSales && state.gradeSales.get(gradeKey);
        if (!gradeEntry || gradeEntry.loading || (!gradeEntry.done && !gradeEntry.error && !gradeEntry.authRequired)) {
          body.push(el('div', { className: 'psa-cf-mkt-sec' }, `Recent sales · ${selectedSalesGrade.grader} ${selectedSalesGrade.grade}`));
          body.push(el('div', { className: 'psa-cf-mkt-msg' }, `Loading ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales…`));
        } else if (gradeEntry.authRequired) {
          body.push(el('div', { className: 'psa-cf-mkt-msg' }, `Sign in to eBay to view ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales.`));
        } else if (gradeEntry.error) {
          body.push(el('div', { className: 'psa-cf-mkt-msg' }, `Couldn't load ${selectedSalesGrade.grader} ${selectedSalesGrade.grade} sales (${gradeEntry.error}). Tap the grade above to retry.`));
        } else {
          renderSalesList(gradeEntry.sales, selectedSalesGrade.grader, selectedSalesGrade.grade, gradeEntry.windowDays || windowDays);
        }
      } else {
        renderSalesList(mkt.recentSales, graderLabel, gradeLabel, windowDays);
      }
    }
  }

  // Footer actions: Cert verification link(s) + Card Ladder (native cert lookup or ?q= fallback)
  const footItems = [];
  const certGraderId = (ctx.grader && GRADER_MAP[ctx.grader]) ? ctx.grader : 'PSA';
  const certGraderObj = GRADER_MAP[certGraderId] || GRADER_MAP.PSA;
  for (const c of ctx.certs || []) {
    const safeCert = String(c).replace(/[^A-Za-z0-9]/g, '');
    if (!safeCert) continue;
    footItems.push(el(
      'a',
      { className: 'psa-cf-mkt-link', href: certGraderObj.certUrl(safeCert), target: '_blank', rel: 'noopener noreferrer' },
      `${certGraderId}: ${safeCert}`,
      makeExternalLinkIcon(),
    ));
  }
  const clTarget = resolveCardLadderTarget(ctx, mkt, popData, selectedSalesGrade);
  const clLink = el(
    'a',
    {
      className: 'psa-cf-mkt-link',
      href: clTarget.url,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: clTarget.title,
    },
    'Card Ladder',
    makeExternalLinkIcon(),
  );
  clLink.addEventListener('click', (e) => {
    e.stopPropagation();
    if (clTarget.mode === 'query' && clTarget.query && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(clTarget.query).catch(() => {});
      clLink.textContent = 'Copied query · Opening…';
      setTimeout(() => { clLink.replaceChildren('Card Ladder', makeExternalLinkIcon()); }, 1800);
    }
  });
  footItems.push(clLink);
  body.push(el('div', { className: 'psa-cf-mkt-foot' }, ...footItems));

  pop.replaceChildren(...body);
  positionMarketPopover();
}

export function resolveCardLadderTarget(ctx, mkt = null, popData = null, selectedGrade = null) {
  const displayTitle = (mkt && mkt.title) || (popData && popData.specTitle) || (ctx && ctx.title) || (ctx && ctx.itemId ? `Listing #${ctx.itemId}` : '');
  const graderLabel = (mkt && mkt.ownGrader) || (ctx && ctx.grader) || null;
  const gradeLabel = (mkt && mkt.ownGrade) || null;
  const clGrader = selectedGrade ? selectedGrade.grader : graderLabel;
  const clGrade = selectedGrade ? selectedGrade.grade : gradeLabel;
  const clQuery = cleanCardQuery((popData && popData.specTitle) || displayTitle, clGrader, clGrade);
  const target = buildCardLadderTarget(ctx, mkt && mkt.ownGrader, clQuery);
  const title = target.mode === 'cert'
    ? `Open Card Ladder population report for ${target.displayGrader} cert ${target.cert}`
    : target.query
      ? `Search Card Ladder for "${target.query}" (also copies query)`
      : 'Open Card Ladder Sales History';
  return { ...target, title };
}

export function makeCardLadderButton(ctx) {
  const resolveCurrent = () => {
    const cached = ctx && ctx.itemId ? marketCache.get(ctx.itemId) : null;
    return resolveCardLadderTarget(ctx, cached && cached.market, cached && cached.pop, null);
  };
  let current = resolveCurrent();
  const link = el(
    'a',
    {
      className: 'psa-cf-mkt-btn psa-cf-cl-btn',
      href: current.url,
      target: '_blank',
      rel: 'noopener noreferrer',
      title: current.title,
      'aria-label': current.title,
    },
    makeLadderIcon(),
  );
  const syncLink = () => {
    current = resolveCurrent();
    if (link.href !== current.url) link.href = current.url;
    if (link.title !== current.title) {
      link.title = current.title;
      link.setAttribute('aria-label', current.title);
    }
    return current;
  };
  const stopOnly = (e) => { e.stopPropagation(); };
  link.addEventListener('pointerdown', stopOnly);
  link.addEventListener('touchend', stopOnly);
  link.addEventListener('pointerenter', syncLink);
  link.addEventListener('focus', syncLink);
  link.addEventListener('click', (e) => {
    e.stopPropagation();
    const latest = syncLink();
    if (latest.mode === 'query' && latest.query && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(latest.query).catch(() => {});
    }
  });
  return link;
}

export function makeMarketButton(ctx) {
  const isOpen = marketActiveId === ctx.itemId && marketPop && !marketPop.hidden;
  const btn = el(
    'button',
    {
      type: 'button',
      className: 'psa-cf-mkt-btn',
      title: 'View PSA 10/9/8 values, last sold & pop',
      'aria-label': 'View PSA 10/9/8 values, last sold & pop',
      'aria-expanded': String(isOpen),
    },
    makeDollarIcon(),
  );
  if (isOpen) marketAnchorBtn = btn;
  btn.addEventListener('pointerdown', (e) => e.stopPropagation());
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const pop = ensureMarketPopover();
    if (marketActiveId === ctx.itemId && !pop.hidden) {
      closeMarketPopover();
      return;
    }
    expandedSaleKey = null;
    selectedSalesGrade = null;
    if (marketAnchorBtn && marketAnchorBtn !== btn) marketAnchorBtn.setAttribute('aria-expanded', 'false');
    marketAnchorBtn = btn;
    marketActiveId = ctx.itemId;
    btn.setAttribute('aria-expanded', 'true');
    pop.hidden = false;
    const existing = marketCache.get(ctx.itemId);
    renderMarketPopover(ctx, existing || null);
    if (!existing || !existing.done) {
      loadMarketData(ctx.itemId, ctx.epid || null, (st) => {
        if (marketActiveId === ctx.itemId && marketPop && !marketPop.hidden) {
          renderMarketPopover(ctx, st);
        }
      });
    }
  });
  return btn;
}
