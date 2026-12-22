import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowser } from './helpers/mock-dom.mjs';
import { runCardLadderPage } from '../src/cardladder/page.js';

describe('cardladder/page: runCardLadderPage one-shot auto-navigation', () => {
  let env;
  beforeEach(() => {
    env = null;
  });
  afterEach(() => {
    if (env) {
      env.window.dispatchEvent({ type: 'pagehide' });
      env.restore();
    }
  });

  it('auto-clicks pop-data-button on /sales-history?psa_cf_profile=1 and clears pending flag + strips URL param BEFORE click (Back-button safe)', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    env = installMockBrowser({
      url: 'https://app.cardladder.com/sales-history?cert=123456789&grader=psa&psa_cf_profile=1&filters=profileId:prof_42',
    });
    const btn = env.document.createElement('button');
    btn.className = 'pop-data-button';
    let stateAtClick = null;
    btn.addEventListener('click', () => {
      stateAtClick = {
        pending: env.sessionStorage.getItem('psaCfPendingProfile'),
        search: env.location.search,
      };
      // Simulate Vue Router navigating to /profiles/prof_42 on click
      env.location.setUrl('https://app.cardladder.com/profiles/prof_42');
    });
    env.document.body.appendChild(btn);

    runCardLadderPage();

    assert.ok(stateAtClick, 'expected pop-data-button to be clicked');
    assert.equal(stateAtClick.pending, null, 'pending flag must be cleared before clicking');
    assert.ok(!stateAtClick.search.includes('psa_cf_profile'), 'psa_cf_profile param must be stripped before clicking');
    assert.equal(env.history.replaced.length, 1);

    // Advance past 600ms fallback -> no redundant location.assign because route already moved to /profiles/
    t.mock.timers.tick(700);
    assert.equal(env.location.assigned.length, 0);
  });

  it('bails out and clears pending state when Card Ladder shows an invalid-cert toast error', () => {
    env = installMockBrowser({
      url: 'https://app.cardladder.com/sales-history?cert=00000000&grader=psa&psa_cf_profile=1',
    });
    const toast = env.document.createElement('div');
    toast.className = 'toasted';
    toast.textContent = 'No information with this cert';
    env.document.body.appendChild(toast);

    runCardLadderPage();

    assert.equal(env.sessionStorage.getItem('psaCfPendingProfile'), null);
    assert.ok(!env.location.search.includes('psa_cf_profile'));
    assert.equal(env.location.assigned.length, 0);
  });

  it('bails out immediately on /profiles/* paths and strips any leftover URL flag', () => {
    env = installMockBrowser({
      url: 'https://app.cardladder.com/profiles/prof_42?psa_cf_profile=1',
    });
    env.sessionStorage.setItem('psaCfPendingProfile', String(Date.now()));

    runCardLadderPage();

    assert.equal(env.sessionStorage.getItem('psaCfPendingProfile'), null);
    assert.equal(env.location.search, '');
    assert.equal(env.location.assigned.length, 0);
  });

  it('ignores stale expired sessionStorage flags and stays a complete no-op during normal browsing', () => {
    env = installMockBrowser({
      url: 'https://app.cardladder.com/sales-history?filters=profileId:prof_99',
    });
    // Expired timestamp (older than 25s TTL)
    env.sessionStorage.setItem('psaCfPendingProfile', String(Date.now() - 60000));
    let clicked = false;
    const btn = env.document.createElement('button');
    btn.className = 'pop-data-button';
    btn.addEventListener('click', () => { clicked = true; });
    env.document.body.appendChild(btn);

    runCardLadderPage();

    assert.equal(clicked, false);
    assert.equal(env.sessionStorage.getItem('psaCfPendingProfile'), null);
    assert.equal(env.location.assigned.length, 0);

    // Normal browsing with no flag at all -> no-op
    runCardLadderPage();
    assert.equal(clicked, false);
    assert.equal(env.location.assigned.length, 0);
  });

  it('falls back to direct location.assign(/profiles/<id>) after button-wait grace period if button never appears', async () => {
    env = installMockBrowser({
      url: 'https://app.cardladder.com/sales-history?cert=123456789&grader=psa&psa_cf_profile=1&filters=profileId:abc%20123',
    });
    const origNow = Date.now;
    let fakeNow = 1_000_000;
    Date.now = () => fakeNow;
    try {
      runCardLadderPage();
      assert.equal(env.location.assigned.length, 0);
      fakeNow += 1300;
      env.triggerMutation();
      assert.deepEqual(env.location.assigned, ['/profiles/abc%20123']);
      assert.equal(env.sessionStorage.getItem('psaCfPendingProfile'), null);
    } finally {
      Date.now = origNow;
    }
  });
});
