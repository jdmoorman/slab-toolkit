import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowser } from './helpers/mock-dom.mjs';
import {
  extractApolloCsrfToken,
  marketCache,
  parseMarketPayload,
  parseMoneyField,
  parsePopPayload,
  parseSoldListings,
} from '../src/market/api.js';
import {
  buildSaleDrawer,
  closeMarketPopover,
  makeCardLadderButton,
  renderMarketPopover,
  resolveCardLadderTarget,
} from '../src/market/popover.js';

describe('market/api: payload & CSRF parsers', () => {
  it('parseMoneyField handles converted, original, and direct shapes', () => {
    assert.deepEqual(parseMoneyField({ converted: { amount: '125.5', currency: 'USD' } }), { amount: 125.5, currency: 'USD' });
    assert.deepEqual(parseMoneyField({ original: { value: 90, currency: 'GBP' } }), { amount: 90, currency: 'GBP' });
    assert.equal(parseMoneyField({ amount: '' }), null);
    assert.equal(parseMoneyField(null), null);
  });

  it('parseSoldListings filters invalid rows, sanitizes image URLs to https, and sorts newest first', () => {
    const rows = [
      null,
      {
        soldDate: '2026-01-10T00:00:00Z',
        price: { original: { amount: 200, currency: 'USD' } },
        shippingCost: { original: { amount: 5, currency: 'USD' } },
        proofPoint: {
          listingId: '111',
          title: 'Older Sale',
          image: { url: 'http://insecure.example/img.jpg' },
          bidCount: 3,
          aspects: [{ displayName: 'Grade', aspectValues: ['10'] }],
        },
      },
      {
        soldDate: '2026-02-15T00:00:00Z',
        price: { original: { amount: 250, currency: 'USD' } },
        proofPoint: {
          listingId: '222',
          title: 'Newer Sale',
          image: { url: 'https://i.ebayimg.com/images/g/abc123/s-l500.jpg' },
          bestOffer: true,
          listingFormat: 'FIXED_PRICE',
          aspects: [{ displayName: 'Professional Grader', aspectValues: ['PSA'] }],
        },
      },
    ];
    const parsed = parseSoldListings(rows);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].listingId, '222');
    assert.equal(parsed[0].imageUrl, 'https://i.ebayimg.com/images/g/abc123/s-l500.jpg');
    assert.equal(parsed[0].bestOffer, true);
    assert.equal(parsed[1].listingId, '111');
    assert.equal(parsed[1].imageUrl, null); // non-https dropped
    assert.equal(parsed[1].format, 'AUCTION');
    assert.equal(parsed[1].shipping, 5);
  });

  it('parseMarketPayload extracts epid, own grader/grade, guidance, sales, and byGrader tiers', () => {
    const json = {
      data: {
        listingV2ById: {
          listing: {
            sellerProduct: { title: 'Charizard Base Set #4', epid: { id: '998877' } },
            category: { primaryCategory: { id: '183454' } },
            itemCondition: {
              id: '2750',
              itemConditionDescriptors: [
                { conditionDescriptor: { id: '27501' }, conditionDescriptorValues: [{ id: '275010', displayName: 'Professional Sports Authenticator (PSA)' }] },
                { conditionDescriptor: { id: '27502' }, conditionDescriptorValues: [{ displayName: '9' }] },
              ],
            },
            items: [{
              itemCollectiblePriceGuidance: {
                tradingCardsOnViewItem: {
                  priceGuidance: {
                    recommendations: {
                      fixedPrice: { suggestedPrice: { original: { amount: 450, currency: 'USD' } } },
                      soldPriceRange: {
                        minPrice: { original: { amount: 400, currency: 'USD' } },
                        maxPrice: { original: { amount: 520, currency: 'USD' } },
                      },
                    },
                    meta: { totalTransactions: 12, dateWindowAppliedInDays: 90 },
                    listings: [{ soldDate: '2026-02-01', price: { original: { amount: 460, currency: 'USD' } }, proofPoint: { listingId: '555', title: 'Comp 1' } }],
                  },
                  priceGuidanceByGradingCompany: [{
                    grader: { id: '275010', displayName: 'PSA' },
                    grades: [
                      {
                        grade: { id: '275020', displayName: '10' },
                        priceGuidance: {
                          recommendations: { fixedPrice: { suggestedPrice: { original: { amount: 1200, currency: 'USD' } } } },
                          meta: { totalTransactions: 4, dateWindowAppliedInDays: 90 },
                        },
                      },
                      {
                        grade: { id: '275022', displayName: '9' },
                        priceGuidance: {
                          recommendations: { fixedPrice: { suggestedPrice: { original: { amount: 450, currency: 'USD' } } } },
                          meta: { totalTransactions: 12, dateWindowAppliedInDays: 90 },
                        },
                      },
                    ],
                  }],
                },
              },
            }],
          },
        },
      },
    };
    const m = parseMarketPayload(json);
    assert.equal(m.epid, '998877');
    assert.equal(m.ownGrader, 'PSA');
    assert.equal(m.ownGrade, '9');
    assert.equal(m.ownGuidance.amount, 450);
    assert.equal(m.recentSales.length, 1);
    assert.equal(m.byGrader.length, 1);
    assert.equal(m.byGrader[0].grades.length, 2);
  });

  it('parsePopPayload parses PSA grade distribution and total population', () => {
    const pop = parsePopPayload({
      input: [{
        specificationProperty: { description: 'Charizard Holo #4' },
        populationReports: [{
          professionalGrader: 'PSA',
          lastUpdatedAt: '2026-02-01',
          populationReportDetail: { grade10: 120, grade9: 950, grade8: 1500, grade1pt5: 2, auth: 5 },
          certifiedTradingCardPopulationStatistics: { populationOfAllGrades: 3000 },
        }],
      }],
    });
    assert.equal(pop.specTitle, 'Charizard Holo #4');
    assert.equal(pop.total, 3000);
    assert.equal(pop.byGrade[10], 120);
    assert.equal(pop.byGrade[9], 950);
    assert.equal(pop.byGrade[1.5], 2);
    assert.equal(pop.byGrade.Auth, 5);
    assert.equal(parsePopPayload({}), null);
  });

  it('extractApolloCsrfToken supports direct JSON, turbo-stream indexed refs, and adjacent tuple fallback', () => {
    const tok1 = 'abcdef0123456789abcdef0123456789';
    assert.equal(extractApolloCsrfToken(`{"apolloCsrfToken":"${tok1}"}`), tok1);

    const tok2 = '11223344556677889900aabbccddeeff00112233';
    const streamPayload = JSON.stringify(['root', { _2: 3 }, 'apolloCsrfToken', tok2]);
    const html2 = `<script>streamController.enqueue(${JSON.stringify(`P1:${streamPayload}\n`)})</script>`;
    assert.equal(extractApolloCsrfToken(html2), tok2);

    const tok3 = '0123456789abcdef0123456789abcdef0123456789abcdef';
    assert.equal(extractApolloCsrfToken(`["apolloCsrfToken","${tok3}"]`), tok3);
    assert.equal(extractApolloCsrfToken('<html>no token</html>'), null);
  });
});

describe('market/popover: UI rendering', () => {
  let env;
  beforeEach(() => {
    env = installMockBrowser();
  });
  afterEach(() => {
    closeMarketPopover();
    marketCache.clear();
    const pop = env.document.getElementById('psa-cf-mkt-pop');
    if (pop) pop.remove();
    env.restore();
  });

  it('renders Card Ladder cert deep-link when 1 valid cert exists, and ?q= fallback otherwise', () => {
    const state = {
      done: true,
      market: {
        title: 'Pikachu Illustrator',
        ownGrader: 'PSA',
        ownGrade: '9',
        ownGuidance: { amount: 500, currency: 'USD', count: 3, windowDays: 90 },
        recentSales: [],
        byGrader: [
          { grader: 'PSA', graderId: '275010', grades: [{ grade: '9', gradeId: '275022', amount: 500, currency: 'USD', count: 3, windowDays: 90 }] },
          { grader: 'CGC', graderId: '275015', grades: [{ grade: '9.5', gradeId: '1', amount: 420, currency: 'USD', count: 2, windowDays: 90 }] },
        ],
      },
      pop: { specTitle: 'Pikachu', total: 100, byGrade: { 10: 10, 9: 40, 8: 50 } },
      gradeSales: new Map(),
      authRequired: false,
      error: null,
    };

    renderMarketPopover({ itemId: '123456789', title: 'Pikachu', grader: 'PSA', certs: ['123456789'] }, state);
    const pop = env.document.getElementById('psa-cf-mkt-pop');
    const links = pop.querySelectorAll('a.psa-cf-mkt-link');
    const clLink = links.find((a) => a.textContent.includes('Card Ladder'));
    assert.ok(clLink);
    assert.equal(clLink.href, 'https://app.cardladder.com/sales-history?cert=123456789&grader=psa&psa_cf_profile=1');
    const certLink = links.find((a) => a.textContent.includes('PSA: 123456789'));
    assert.equal(certLink.href, 'https://www.psacard.com/cert/123456789/psa');

    // Without cert -> falls back to ?q=
    renderMarketPopover({ itemId: '123456789', title: 'Pikachu', grader: 'PSA', certs: [] }, state);
    const clQueryLink = pop.querySelectorAll('a.psa-cf-mkt-link').find((a) => a.textContent.includes('Card Ladder'));
    assert.ok(clQueryLink.href.startsWith('https://app.cardladder.com/sales-history?q='));
  });

  it('makeCardLadderButton matches popover target, updates from marketCache, stops propagation without preventDefault, and copies ?q= query', () => {
    const certCtx = { itemId: '777', title: 'Charizard PSA 10', grader: 'PSA', certs: ['123456789'] };
    const certBtn = makeCardLadderButton(certCtx);
    const certTarget = resolveCardLadderTarget(certCtx, null, null, null);
    assert.equal(certBtn.tagName, 'A');
    assert.equal(certBtn.className, 'psa-cf-mkt-btn psa-cf-cl-btn');
    assert.equal(certBtn.target, '_blank');
    assert.equal(certBtn.rel, 'noopener noreferrer');
    assert.equal(certBtn.href, certTarget.url);
    assert.equal(certBtn.title, certTarget.title);
    assert.equal(certBtn.getAttribute('aria-label'), certTarget.title);
    assert.equal(certBtn.querySelector('svg').children.length, 5);

    // Without cert -> ?q= fallback, enriches from marketCache on hover/focus/click, and copies query
    const copied = [];
    const origNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { clipboard: { writeText: (t) => { copied.push(t); return Promise.resolve(); } } },
    });
    try {
      const qCtx = { itemId: '888', title: 'Charizard PSA 9', grader: 'PSA', certs: [] };
      const qBtn = makeCardLadderButton(qCtx);
      assert.equal(qBtn.href, resolveCardLadderTarget(qCtx, null, null, null).url);

      // Populate marketCache after button creation; pointerenter syncs href/title
      const cachedState = {
        done: true,
        market: { title: 'Charizard Base Set #4', ownGrader: 'PSA', ownGrade: '9' },
        pop: { specTitle: 'Charizard Holo #4' },
      };
      marketCache.set('888', cachedState);
      renderMarketPopover(qCtx, cachedState);
      const popLink = env.document.getElementById('psa-cf-mkt-pop').querySelectorAll('a.psa-cf-mkt-link').find((a) => a.textContent.includes('Card Ladder'));

      qBtn.dispatchEvent({ type: 'pointerenter', target: qBtn });
      assert.equal(qBtn.href, popLink.href);
      assert.equal(qBtn.title, popLink.title);
      assert.equal(qBtn.getAttribute('aria-label'), popLink.title);

      // pointerdown, touchend, click stop propagation without preventing default navigation
      for (const type of ['pointerdown', 'touchend']) {
        const ev = { type, target: qBtn };
        qBtn.dispatchEvent(ev);
        assert.equal(ev._stopped, true);
        assert.equal(ev.defaultPrevented, undefined);
      }
      const clickEv = { type: 'click', target: qBtn };
      qBtn.dispatchEvent(clickEv);
      assert.equal(clickEv._stopped, true);
      assert.equal(clickEv.defaultPrevented, undefined);
      assert.deepEqual(copied, ['Charizard Holo 4 PSA 9']);
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    }
  });

  it('prioritizes current non-PSA grade pill first in the other-grades strip', () => {
    const state = {
      done: true,
      market: {
        title: 'Umbreon',
        ownGrader: 'CGC',
        ownGrade: '9.5',
        ownGuidance: { amount: 300, currency: 'USD', count: 2, windowDays: 90 },
        recentSales: [],
        byGrader: [
          { grader: 'BGS', grades: [{ grade: '9', amount: 280, currency: 'USD', count: 5, windowDays: 90 }] },
          { grader: 'CGC', grades: [{ grade: '9.5', amount: 300, currency: 'USD', count: 2, windowDays: 90 }] },
        ],
      },
      pop: null,
      gradeSales: new Map(),
    };
    renderMarketPopover({ itemId: '1', title: 'Umbreon', grader: 'CGC', certs: [] }, state);
    const pills = env.document.getElementById('psa-cf-mkt-pop').querySelectorAll('.psa-cf-mkt-other');
    assert.equal(pills.length, 2);
    assert.ok(pills[0].classList.contains('is-current'));
    assert.ok(pills[0].textContent.startsWith('CGC 9.5:'));
  });

  it('buildSaleDrawer renders title, condition, total price, format, and eBay listing link', () => {
    const drawer = buildSaleDrawer({
      listingId: '333444555',
      title: 'Charizard PSA 10',
      imageUrl: 'https://i.ebayimg.com/images/g/abc123/s-l500.jpg',
      soldDate: '2026-02-10',
      price: 500,
      shipping: 10,
      currency: 'USD',
      format: 'AUCTION',
      bidCount: 7,
      quantity: 1,
      aspects: [
        { name: 'Professional Grader', value: 'Professional Sports Authenticator (PSA)' },
        { name: 'Grade', value: '10' },
      ],
    }, 'PSA', '10');
    assert.equal(drawer.className, 'psa-cf-sale-drawer');
    assert.ok(drawer.textContent.includes('Graded - PSA 10'));
    assert.ok(drawer.textContent.includes('$510'));
    assert.ok(drawer.textContent.includes('Auction · 7 bids'));
    const link = drawer.querySelector('a.psa-cf-mkt-link');
    assert.equal(link.href, 'https://www.ebay.com/itm/333444555');
  });
});
