import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowser } from './helpers/mock-dom.mjs';
import { httpError, sha256Hex, toArrayBuffer } from '../src/network.js';
import {
  CACHE_MAX,
  DEFAULT_GRADERS,
  DEFAULT_SETTINGS,
  NEG_TTL_MS,
  STORE_PREFIX,
} from '../src/config.js';
import {
  appState,
  flushCache,
  flushViewed,
  inRange,
  isFresh,
  loadCleanCache,
  loadCleanViewed,
  loadSettings,
  makeQueue,
  markViewed,
  recsById,
  saveCacheSoon,
  saveSettings,
  setUiCallbacks,
} from '../src/storage.js';

describe('network helpers', () => {
  it('httpError sets message and numeric httpStatus', () => {
    const err = httpError(404, 'https://example.com/a');
    assert.equal(err.message, 'HTTP 404 for https://example.com/a');
    assert.equal(err.httpStatus, 404);
  });

  it('toArrayBuffer copies ArrayBuffer and typed array slices cleanly and throws on empty', () => {
    const raw = new Uint8Array([10, 20, 30, 40, 50]);
    const sub = raw.subarray(1, 4);
    const ab = toArrayBuffer(sub);
    assert.ok(ab instanceof ArrayBuffer);
    assert.deepEqual([...new Uint8Array(ab)], [20, 30, 40]);
    raw[2] = 99;
    assert.deepEqual([...new Uint8Array(ab)], [20, 30, 40]); // detached copy
    assert.throws(() => toArrayBuffer(null), /empty response/);
  });

  it('sha256Hex hashes an ArrayBuffer to lowercase 64-hex', async () => {
    const buf = new TextEncoder().encode('abc').buffer;
    const hex = await sha256Hex(buf);
    assert.equal(hex, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('storage & queues', () => {
  let env;
  beforeEach(() => {
    env = installMockBrowser();
    appState.settings = {
      ...DEFAULT_SETTINGS,
      graders: { ...DEFAULT_GRADERS },
    };
    appState.cache = {};
    appState.viewed = {};
    recsById.clear();
    setUiCallbacks({ render: () => {}, updatePanel: () => {} });
  });
  afterEach(() => {
    flushCache();
    env.restore();
  });

  it('makeQueue enforces concurrency limit and preserves completion values', async () => {
    const q = makeQueue(2);
    let active = 0;
    let peak = 0;
    const job = (v) => async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return v * 2;
    };
    const results = await Promise.all([1, 2, 3, 4, 5].map((v) => q.run(job(v))));
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(results, [2, 4, 6, 8, 10]);
    assert.equal(peak, 2);
    assert.equal(q.size, 0);
  });

  it('loadCleanCache drops invalid entries and legacy 10-digit PSA entries', () => {
    const clean = loadCleanCache({
      bad1: null,
      bad2: { c: 'not-array' },
      legacyCgcAsPsa: { c: ['4012345678'], t: 100 },
      explicitPsa10: { g: 'PSA', c: ['4012345678'], t: 100 },
      validCgc10: { g: 'CGC', c: ['4012345678'], t: 100 },
      validPsa8: { g: 'PSA', c: ['12345678'], t: 200 },
    });
    assert.deepEqual(Object.keys(clean).sort(), ['validCgc10', 'validPsa8']);
    assert.deepEqual(loadCleanCache([]), {});
    assert.deepEqual(loadCleanCache(null), {});
  });

  it('loadCleanViewed keeps only finite numeric timestamps', () => {
    const clean = loadCleanViewed({ a: 1700000000000, b: 'nope', c: NaN, d: Infinity, e: 42 });
    assert.deepEqual(clean, { a: 1700000000000, e: 42 });
    assert.deepEqual(loadCleanViewed(null), {});
  });

  it('loadSettings merges saved graders with defaults, defaults centeringGuides to false and borderPx to 0, and saveSettings persists cleanly', async () => {
    assert.equal(appState.settings.borderPx, 0);
    assert.equal(appState.settings.centeringGuides, false);
    env.localStorage.setItem(
      `${STORE_PREFIX}settings`,
      JSON.stringify({ min: 50000000, hideJapanese: true, graders: { TAG: true } }),
    );
    await loadSettings();
    assert.equal(appState.settings.min, 50000000);
    assert.equal(appState.settings.borderPx, 0);
    assert.equal(appState.settings.centeringGuides, false);
    assert.equal(appState.settings.englishOnly, true);
    assert.deepEqual(appState.settings.graders, { PSA: true, TAG: true, CGC: false, ACE: false });

    env.localStorage.setItem(`${STORE_PREFIX}settings`, JSON.stringify({ borderPx: 5, centeringGuides: true }));
    await loadSettings();
    assert.equal(appState.settings.borderPx, 5);
    assert.equal(appState.settings.centeringGuides, true);

    env.localStorage.setItem(`${STORE_PREFIX}settings`, JSON.stringify({ borderPx: 0 }));
    await loadSettings();
    assert.equal(appState.settings.borderPx, 0);
    assert.equal(appState.settings.centeringGuides, false);

    appState.settings.centeringGuides = true;
    await saveSettings();
    assert.equal(JSON.parse(env.localStorage.getItem(`${STORE_PREFIX}settings`)).centeringGuides, true);
  });

  it('flushCache persists dirty cache and evicts oldest entries past CACHE_MAX + slack', () => {
    for (let i = 0; i < CACHE_MAX + 250; i++) {
      appState.cache[`item_${i}`] = { c: ['12345678'], t: i + 1 };
    }
    saveCacheSoon();
    flushCache();
    assert.equal(Object.keys(appState.cache).length, CACHE_MAX);
    assert.equal(appState.cache.item_0, undefined);
    assert.ok(appState.cache[`item_${CACHE_MAX + 249}`]);
    const persisted = JSON.parse(env.localStorage.getItem(`${STORE_PREFIX}cache`));
    assert.equal(Object.keys(persisted).length, CACHE_MAX);
  });

  it('markViewed updates viewed state, triggers render callback, and merges on flushViewed', async () => {
    const rendered = [];
    const fakeRec = { itemId: '999999999' };
    recsById.set('999999999', [fakeRec]);
    setUiCallbacks({ render: (r) => rendered.push(r) });

    env.localStorage.setItem(`${STORE_PREFIX}viewed`, JSON.stringify({ '111111111': 12345 }));
    markViewed('999999999');
    assert.equal(rendered.length, 1);
    assert.equal(rendered[0], fakeRec);
    await flushViewed();
    const persisted = JSON.parse(env.localStorage.getItem(`${STORE_PREFIX}viewed`));
    assert.equal(persisted['111111111'], 12345);
    assert.ok(typeof persisted['999999999'] === 'number' && persisted['999999999'] > 0);
  });

  it('inRange checks min/max bounds and returns null when unconfigured', () => {
    assert.equal(inRange('50000000', { min: null, max: null }), null);
    assert.equal(inRange('50000000', { min: 40000000, max: 60000000 }), true);
    assert.equal(inRange('70000000', { min: 40000000, max: 60000000 }), false);
    assert.equal(inRange('40000000', { min: 40000000, max: null }), true);
    assert.equal(inRange('39999999', { min: 40000000, max: null }), false);
  });

  it('isFresh invalidates leading-zero 9-digit PSA entries and expires old negative entries', () => {
    const now = 1_000_000_000_000;
    assert.equal(isFresh({ g: 'PSA', c: ['123456789'], t: 0 }, now), true);
    assert.equal(isFresh({ g: 'PSA', c: ['036685012'], t: now }, now), false);
    assert.equal(isFresh({ c: ['036685012'], t: now }, now), false);
    assert.equal(isFresh({ g: 'PSA', c: [], t: now - NEG_TTL_MS + 1000 }, now), true);
    assert.equal(isFresh({ g: 'PSA', c: [], t: now - NEG_TTL_MS - 1000 }, now), false);
    assert.equal(isFresh(null, now), false);
  });
});
