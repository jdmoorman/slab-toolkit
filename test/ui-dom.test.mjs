import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowser } from './helpers/mock-dom.mjs';
import {
  CSS,
  el,
  injectCss,
  makeDollarIcon,
  makeExternalLinkIcon,
  makeLadderIcon,
  svgEl,
} from '../src/ui/dom.js';

describe('ui/dom: Trusted-Types-safe DOM & SVG builders', () => {
  let env;
  beforeEach(() => {
    env = installMockBrowser();
  });
  afterEach(() => {
    env.restore();
  });

  it('el builds elements with className, dataset, properties, attributes, and flattened text/element children', () => {
    const child = el('span', { className: 'inner' }, 'hello');
    const node = el(
      'div',
      { id: 'box', className: 'a b', dataset: { itemId: '123' }, 'aria-label': 'Card', title: 'Tip', ignored: null },
      ['prefix ', child, null, false, 42],
    );
    assert.equal(node.tagName, 'DIV');
    assert.equal(node.id, 'box');
    assert.equal(node.className, 'a b');
    assert.equal(node.dataset.itemId, '123');
    assert.equal(node.getAttribute('aria-label'), 'Card');
    assert.equal(node.title, 'Tip');
    assert.equal(node.textContent, 'prefix hello42');
    assert.equal(node.children.length, 1);
    assert.equal(node.children[0].className, 'inner');
  });

  it('el keeps `type` as an HTML attribute so input/button type works reliably', () => {
    const btn = el('button', { type: 'button' }, 'Click');
    assert.equal(btn.getAttribute('type'), 'button');
  });

  it('svgEl creates namespaced SVG nodes and Lucide icon helpers emit valid SVG icons', () => {
    const g = svgEl('g', { class: 'grp' }, svgEl('line', { x1: '0', y1: '0', x2: '10', y2: '10' }), null);
    assert.equal(g.namespaceURI, 'http://www.w3.org/2000/svg');
    assert.equal(g.children.length, 1);
    assert.equal(g.children[0].getAttribute('x2'), '10');

    const dollar = makeDollarIcon();
    assert.equal(dollar.tagName, 'SVG');
    assert.equal(dollar.getAttribute('viewBox'), '0 0 24 24');
    assert.equal(dollar.getAttribute('aria-hidden'), 'true');
    assert.equal(dollar.children.length, 2);

    const ladder = makeLadderIcon();
    assert.equal(ladder.tagName, 'SVG');
    assert.equal(ladder.getAttribute('viewBox'), '0 0 24 24');
    assert.equal(ladder.getAttribute('aria-hidden'), 'true');
    assert.equal(ladder.children.length, 5);

    const ext = makeExternalLinkIcon();
    assert.equal(ext.tagName, 'SVG');
    assert.equal(ext.getAttribute('class'), 'psa-cf-ext-icon');
    assert.equal(ext.children.length, 3);
  });

  it('injectCss appends a single <style id="psa-cf-style"> idempotently with 0px border fallback', () => {
    assert.equal(env.document.getElementById('psa-cf-style'), null);
    injectCss();
    const first = env.document.getElementById('psa-cf-style');
    assert.ok(first);
    assert.equal(first.textContent, CSS);
    assert.ok(CSS.includes('var(--psa-cf-border, 0px)'));
    assert.equal(CSS.includes('var(--psa-cf-border, 4px)'), false);
    assert.ok(CSS.includes('#psa-cf-panel .psa-cf-row[hidden]{display:none}'));
    assert.ok(CSS.includes('.psa-cf-badge a.psa-cf-cl-btn') && CSS.includes('text-decoration:none'));
    injectCss();
    assert.equal(env.document.querySelectorAll('#psa-cf-style').length, 1);
  });
});
