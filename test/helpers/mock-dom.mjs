/**
 * Minimal, zero-dependency DOM & browser environment shim for fast deterministic node:test suites.
 */

export class PolyImageData {
  constructor(dataOrWidth, widthOrHeight, maybeHeight) {
    if (dataOrWidth instanceof Uint8ClampedArray) {
      this.data = dataOrWidth;
      this.width = widthOrHeight;
      this.height = maybeHeight ?? (dataOrWidth.length / (4 * widthOrHeight));
    } else {
      this.width = dataOrWidth;
      this.height = widthOrHeight;
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
    }
  }
}

export function ensureImageData() {
  if (typeof globalThis.ImageData !== 'function') {
    globalThis.ImageData = PolyImageData;
  }
  return globalThis.ImageData;
}

class ClassList {
  constructor(el) {
    this._el = el;
  }
  _set() {
    const raw = this._el._attrs.get('class') || '';
    return new Set(raw.split(/\s+/).filter(Boolean));
  }
  _save(set) {
    const val = [...set].join(' ');
    if (val) this._el._attrs.set('class', val);
    else this._el._attrs.delete('class');
  }
  add(...names) {
    const s = this._set();
    for (const n of names) if (n) s.add(n);
    this._save(s);
  }
  remove(...names) {
    const s = this._set();
    for (const n of names) s.delete(n);
    this._save(s);
  }
  toggle(name, force) {
    const s = this._set();
    const has = s.has(name);
    const next = force === undefined ? !has : !!force;
    if (next) s.add(name);
    else s.delete(name);
    this._save(s);
    return next;
  }
  contains(name) {
    return this._set().has(name);
  }
}

function splitTopLevel(str, delim) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      cur += ch;
      if (ch === quote && str[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '[' || ch === '(') { depth++; cur += ch; continue; }
    if (ch === ']' || ch === ')') { depth--; cur += ch; continue; }
    if (depth === 0 && ch === delim) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function matchesSimpleSelector(el, sel) {
  if (!el || el.nodeType !== 1) return false;
  let rest = sel.trim();
  if (!rest || rest === '*') return true;

  // Extract attribute selectors [...]
  const attrs = [];
  rest = rest.replace(/\[([^\]]+)\]/g, (_, inner) => {
    attrs.push(inner.trim());
    return '';
  });

  // Extract tag, #id, .class tokens
  const tagMatch = rest.match(/^[A-Za-z][A-Za-z0-9_-]*/);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  for (const m of rest.matchAll(/#([A-Za-z0-9_-]+)/g)) {
    if (el.id !== m[1]) return false;
  }
  for (const m of rest.matchAll(/\.([A-Za-z0-9_-]+)/g)) {
    if (!el.classList.contains(m[1])) return false;
  }

  for (const expr of attrs) {
    const m = expr.match(/^([A-Za-z0-9_:-]+)\s*(?:(\*?=|\^=|\$=)\s*(?:"([^"]*)"|'([^']*)'|([^\s]+)))?$/);
    if (!m) return false;
    const [, name, op, dq, sq, bare] = m;
    const val = el.getAttribute(name);
    if (!op) {
      if (val === null) return false;
    } else {
      const target = dq ?? sq ?? bare ?? '';
      if (val === null) return false;
      if (op === '=' && val !== target) return false;
      if (op === '*=' && !val.includes(target)) return false;
      if (op === '^=' && !val.startsWith(target)) return false;
      if (op === '$=' && !val.endsWith(target)) return false;
    }
  }
  return true;
}

function matchesSelectorPart(el, part) {
  // Support simple combinators: `>` (direct child) and whitespace (descendant)
  const tokens = [];
  let cur = '';
  let depth = 0;
  let quote = null;
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '[') { depth++; cur += ch; continue; }
    if (ch === ']') { depth--; cur += ch; continue; }
    if (depth === 0 && (ch === '>' || /\s/.test(ch))) {
      if (cur) { tokens.push(cur); cur = ''; }
      if (ch === '>') tokens.push('>');
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  if (!tokens.length) return false;

  let idx = tokens.length - 1;
  if (!matchesSimpleSelector(el, tokens[idx])) return false;
  idx--;
  let curEl = el;
  while (idx >= 0) {
    if (tokens[idx] === '>') {
      idx--;
      curEl = curEl.parentElement;
      if (!curEl || !matchesSimpleSelector(curEl, tokens[idx])) return false;
      idx--;
    } else {
      let anc = curEl.parentElement;
      let found = null;
      while (anc) {
        if (matchesSimpleSelector(anc, tokens[idx])) { found = anc; break; }
        anc = anc.parentElement;
      }
      if (!found) return false;
      curEl = found;
      idx--;
    }
  }
  return true;
}

export function matchesSelector(el, selector) {
  if (!el || el.nodeType !== 1 || !selector) return false;
  return splitTopLevel(selector, ',').some((part) => matchesSelectorPart(el, part));
}

export class MockTextNode {
  constructor(text, ownerDocument) {
    this.nodeType = 3;
    this.nodeValue = String(text);
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  get textContent() {
    return this.nodeValue;
  }
  set textContent(v) {
    this.nodeValue = String(v);
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
}

export class MockElement {
  constructor(tagName, ownerDocument, namespaceURI = null) {
    this.nodeType = 1;
    this.tagName = String(tagName).toUpperCase();
    this.localName = String(tagName).toLowerCase();
    this.namespaceURI = namespaceURI;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this._attrs = new Map();
    this._listeners = new Map();
    this._rect = { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 };
    this._computedStyle = {};
    this.classList = new ClassList(this);
    const props = {};
    this.style = new Proxy(props, {
      get: (target, prop) => {
        if (prop === 'setProperty') return (k, v) => { target[k] = String(v); };
        if (prop === 'getPropertyValue') return (k) => target[k] || '';
        return target[prop] ?? '';
      },
      set: (target, prop, val) => {
        target[prop] = val;
        return true;
      },
    });
    this.dataset = new Proxy({}, {
      get: (_, prop) => {
        const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        return this._attrs.get(attr);
      },
      set: (_, prop, val) => {
        const attr = 'data-' + String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
        this._attrs.set(attr, String(val));
        return true;
      },
    });
    this.hidden = false;
    this.disabled = false;
    this.checked = false;
    this.value = '';
    this.naturalWidth = 0;
    this.naturalHeight = 0;
    this.width = 0;
    this.height = 0;
    this.offsetWidth = 0;
    this.offsetHeight = 0;
    this.complete = true;
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }
  get childElementCount() {
    return this.children.length;
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get firstElementChild() {
    return this.children[0] || null;
  }
  get nextSibling() {
    if (!this.parentNode) return null;
    const sibs = this.parentNode.childNodes;
    const idx = sibs.indexOf(this);
    return idx >= 0 && idx < sibs.length - 1 ? sibs[idx + 1] : null;
  }
  attachShadow({ mode = 'open' } = {}) {
    const sr = new MockElement('shadow-root', this.ownerDocument);
    sr.mode = mode;
    sr.host = this;
    this.shadowRoot = sr;
    return sr;
  }
  get previousElementSibling() {
    if (!this.parentNode) return null;
    const sibs = this.parentNode.children;
    const idx = sibs.indexOf(this);
    return idx > 0 ? sibs[idx - 1] : null;
  }
  get nextElementSibling() {
    if (!this.parentNode) return null;
    const sibs = this.parentNode.children;
    const idx = sibs.indexOf(this);
    return idx >= 0 && idx < sibs.length - 1 ? sibs[idx + 1] : null;
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur === this.ownerDocument || cur === this.ownerDocument.documentElement) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  get id() { return this._attrs.get('id') || ''; }
  set id(v) { this._attrs.set('id', String(v)); }

  get className() { return this._attrs.get('class') || ''; }
  set className(v) { this._attrs.set('class', String(v)); }

  get href() { return this._attrs.get('href') || ''; }
  set href(v) { this._attrs.set('href', String(v)); }

  get src() { return this._attrs.get('src') || ''; }
  set src(v) { this._attrs.set('src', String(v)); }

  get currentSrc() { return this._attrs.get('src') || ''; }

  get title() { return this._attrs.get('title') || ''; }
  set title(v) { this._attrs.set('title', String(v)); }

  get htmlFor() { return this._attrs.get('for') || ''; }
  set htmlFor(v) { this._attrs.set('for', String(v)); }

  get target() { return this._attrs.get('target') || ''; }
  set target(v) { this._attrs.set('target', String(v)); }

  get rel() { return this._attrs.get('rel') || ''; }
  set rel(v) { this._attrs.set('rel', String(v)); }

  get alt() { return this._attrs.get('alt') || ''; }
  set alt(v) { this._attrs.set('alt', String(v)); }

  get attributes() {
    return [...this._attrs.entries()].map(([name, value]) => ({ name, value }));
  }

  setAttribute(name, value) {
    this._attrs.set(String(name), String(value));
  }
  getAttribute(name) {
    return this._attrs.has(String(name)) ? this._attrs.get(String(name)) : null;
  }
  removeAttribute(name) {
    this._attrs.delete(String(name));
  }
  hasAttribute(name) {
    return this._attrs.has(String(name));
  }

  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(val) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (val !== '' && val != null) {
      const tn = new MockTextNode(val, this.ownerDocument);
      tn.parentNode = this;
      this.childNodes.push(tn);
    }
  }

  get outerHTML() {
    const tag = this.localName;
    const attrs = [...this._attrs.entries()]
      .map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`)
      .join('');
    const inner = this.childNodes
      .map((c) => (c.nodeType === 3 ? c.nodeValue : c.outerHTML))
      .join('');
    return `<${tag}${attrs}>${inner}</${tag}>`;
  }

  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(newNode, refNode) {
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    newNode.parentNode = this;
    if (!refNode) {
      this.childNodes.push(newNode);
      return newNode;
    }
    const idx = this.childNodes.indexOf(refNode);
    if (idx >= 0) this.childNodes.splice(idx, 0, newNode);
    else this.childNodes.push(newNode);
    return newNode;
  }
  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  append(...nodes) {
    for (const n of nodes) {
      if (n == null) continue;
      if (typeof n === 'string' || typeof n === 'number') {
        this.appendChild(new MockTextNode(n, this.ownerDocument));
      } else {
        this.appendChild(n);
      }
    }
  }
  replaceChildren(...nodes) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...nodes);
  }
  insertAdjacentElement(pos, el) {
    if (!this.parentNode) return null;
    if (el.parentNode) el.parentNode.removeChild(el);
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx < 0) return null;
    el.parentNode = this.parentNode;
    if (pos === 'beforebegin') this.parentNode.childNodes.splice(idx, 0, el);
    else if (pos === 'afterend') this.parentNode.childNodes.splice(idx + 1, 0, el);
    return el;
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  contains(node) {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  matches(sel) {
    return matchesSelector(this, sel);
  }
  closest(sel) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (matchesSelector(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel) {
    const out = [];
    const visit = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 1) {
          if (matchesSelector(c, sel)) out.push(c);
          visit(c);
        }
      }
    };
    visit(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  getBoundingClientRect() {
    return { ...this._rect };
  }
  setRect({ left = 0, top = 0, width = 100, height = 100 }) {
    this._rect = { left, top, width, height, right: left + width, bottom: top + height };
  }
  checkVisibility() {
    return this.isConnected && !this.hidden && this.style.display !== 'none';
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  get viewBox() {
    const raw = this.getAttribute('viewBox') || '';
    const [x = 0, y = 0, width = 0, height = 0] = raw.trim().split(/\s+/).map(Number);
    return { baseVal: { x, y, width, height } };
  }
  addEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push({ fn, capture });
  }
  removeEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
    const list = this._listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((e) => e.fn === fn && e.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev) {
    ev.target = ev.target || this;
    ev.preventDefault = ev.preventDefault || (() => { ev.defaultPrevented = true; });
    ev.stopPropagation = ev.stopPropagation || (() => { ev._stopped = true; });
    const ancestors = [];
    for (let p = this.parentNode; p; p = p.parentNode) {
      if (p._listeners) ancestors.push(p);
    }
    // Capture phase (root -> parent)
    for (let i = ancestors.length - 1; i >= 0 && !ev._stopped; i--) {
      const node = ancestors[i];
      for (const { fn, capture } of [...(node._listeners.get(ev.type) || [])]) {
        if (capture && !ev._stopped) fn.call(node, ev);
      }
    }
    // Target phase
    if (!ev._stopped) {
      for (const { fn } of [...(this._listeners.get(ev.type) || [])]) {
        if (!ev._stopped) fn.call(this, ev);
      }
    }
    // Bubble phase (parent -> root)
    if (ev.bubbles && !ev._stopped) {
      for (let i = 0; i < ancestors.length && !ev._stopped; i++) {
        const node = ancestors[i];
        for (const { fn, capture } of [...(node._listeners.get(ev.type) || [])]) {
          if (!capture && !ev._stopped) fn.call(node, ev);
        }
      }
    }
    return !ev.defaultPrevented;
  }
  click() {
    return this.dispatchEvent({ type: 'click', target: this, bubbles: true });
  }
  getContext() {
    const self = this;
    return {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
      drawImage() {},
      getImageData: (_x, _y, w, h) => new PolyImageData(w || self.width || 1, h || self.height || 1),
    };
  }
}

export class MockDocument {
  constructor() {
    this.nodeType = 9;
    this.documentElement = new MockElement('html', this);
    this.documentElement.parentNode = this;
    this.head = new MockElement('head', this);
    this.body = new MockElement('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.title = '';
    this.visibilityState = 'visible';
    this._listeners = new Map();
  }
  createElement(tag) {
    return new MockElement(tag, this);
  }
  createElementNS(ns, tag) {
    return new MockElement(tag, this, ns);
  }
  createTextNode(text) {
    return new MockTextNode(text, this);
  }
  getElementById(id) {
    return this.documentElement.querySelector(`#${id}`);
  }
  querySelector(sel) {
    return this.documentElement.querySelector(sel);
  }
  querySelectorAll(sel) {
    return this.documentElement.querySelectorAll(sel);
  }
  createTreeWalker(root, whatToShow) {
    const nodes = [];
    const visit = (n) => {
      for (const c of n.childNodes || []) {
        if (whatToShow === 4 && c.nodeType === 3) nodes.push(c);
        else if (whatToShow !== 4) nodes.push(c);
        visit(c);
      }
    };
    visit(root);
    let idx = -1;
    return {
      nextNode() {
        idx++;
        return idx < nodes.length ? nodes[idx] : null;
      },
    };
  }
  addEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push({ fn, capture });
  }
  removeEventListener(type, fn, opts) {
    const capture = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
    const list = this._listeners.get(type);
    if (!list) return;
    const idx = list.findIndex((e) => e.fn === fn && e.capture === capture);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev) {
    ev.preventDefault = ev.preventDefault || (() => { ev.defaultPrevented = true; });
    ev.stopPropagation = ev.stopPropagation || (() => { ev._stopped = true; });
    for (const { fn } of [...(this._listeners.get(ev.type) || [])]) {
      fn.call(this, ev);
    }
  }
}

export function installMockBrowser(opts = {}) {
  ensureImageData();
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    location: globalThis.location,
    history: globalThis.history,
    sessionStorage: globalThis.sessionStorage,
    localStorage: globalThis.localStorage,
    getComputedStyle: globalThis.getComputedStyle,
    NodeFilter: globalThis.NodeFilter,
    MutationObserver: globalThis.MutationObserver,
    IntersectionObserver: globalThis.IntersectionObserver,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    GM: globalThis.GM,
  };

  const doc = new MockDocument();
  const url = new URL(opts.url || 'https://www.ebay.com/sch/i.html');
  const loc = {
    _url: url,
    assigned: [],
    get href() { return this._url.href; },
    set href(v) { this._url = new URL(v, this._url.href); },
    get hostname() { return this._url.hostname; },
    get pathname() { return this._url.pathname; },
    get search() { return this._url.search; },
    get hash() { return this._url.hash; },
    get origin() { return this._url.origin; },
    assign(next) {
      this.assigned.push(String(next));
      this._url = new URL(next, this._url.href);
    },
    setUrl(next) {
      this._url = new URL(next, this._url.href);
    },
  };

  const hist = {
    state: null,
    replaced: [],
    replaceState(state, _title, nextUrl) {
      this.state = state;
      this.replaced.push(nextUrl);
      loc.setUrl(nextUrl);
    },
  };

  const makeStore = () => {
    const map = new Map();
    return {
      _map: map,
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: (k) => { map.delete(k); },
      clear: () => { map.clear(); },
    };
  };

  const ss = makeStore();
  const ls = makeStore();
  const winListeners = new Map();

  const moInstances = [];
  class MockMutationObserver {
    constructor(cb) { this.cb = cb; this.target = null; moInstances.push(this); }
    observe(target) { this.target = target; }
    disconnect() { this.target = null; }
  }

  const ioInstances = [];
  class MockIntersectionObserver {
    constructor(cb, options) { this.cb = cb; this.options = options; this.observed = new Set(); ioInstances.push(this); }
    observe(el) { this.observed.add(el); }
    unobserve(el) { this.observed.delete(el); }
    disconnect() { this.observed.clear(); }
  }

  class MockResizeObserver {
    constructor(cb) { this.cb = cb; }
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const win = {
    innerWidth: opts.innerWidth ?? 1280,
    innerHeight: opts.innerHeight ?? 800,
    document: doc,
    location: loc,
    history: hist,
    sessionStorage: ss,
    localStorage: ls,
    matchMedia: () => ({ matches: false }),
    addEventListener(type, fn, o) {
      const capture = typeof o === 'boolean' ? o : !!(o && o.capture);
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push({ fn, capture });
    },
    removeEventListener(type, fn, o) {
      const capture = typeof o === 'boolean' ? o : !!(o && o.capture);
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.findIndex((e) => e.fn === fn && e.capture === capture);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      ev.preventDefault = ev.preventDefault || (() => { ev.defaultPrevented = true; });
      ev.stopPropagation = ev.stopPropagation || (() => { ev._stopped = true; });
      for (const { fn } of [...(winListeners.get(ev.type) || [])]) {
        fn.call(win, ev);
      }
    },
  };

  const getCS = (el) => ({
    position: (el && el.style && el.style.position) || (el && el._computedStyle && el._computedStyle.position) || 'static',
    display: (el && el.style && el.style.display) || (el && el._computedStyle && el._computedStyle.display) || 'block',
    visibility: (el && el.style && el.style.visibility) || (el && el._computedStyle && el._computedStyle.visibility) || 'visible',
    opacity: (el && el.style && el.style.opacity) || (el && el._computedStyle && el._computedStyle.opacity) || '1',
    objectFit: (el && el.style && el.style.objectFit) || (el && el._computedStyle && el._computedStyle.objectFit) || 'fill',
    getPropertyValue: (prop) => (
      (el && el.style && typeof el.style.getPropertyValue === 'function' && el.style.getPropertyValue(prop))
      || (el && el._computedStyle && el._computedStyle[prop])
      || ''
    ),
  });

  globalThis.window = win;
  globalThis.document = doc;
  globalThis.location = loc;
  globalThis.history = hist;
  globalThis.sessionStorage = ss;
  globalThis.localStorage = ls;
  globalThis.getComputedStyle = getCS;
  globalThis.NodeFilter = { SHOW_TEXT: 4 };
  globalThis.MutationObserver = MockMutationObserver;
  globalThis.IntersectionObserver = MockIntersectionObserver;
  globalThis.ResizeObserver = MockResizeObserver;
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
  if (opts.GM !== undefined) globalThis.GM = opts.GM;
  else delete globalThis.GM;

  return {
    window: win,
    document: doc,
    location: loc,
    history: hist,
    sessionStorage: ss,
    localStorage: ls,
    moInstances,
    ioInstances,
    triggerMutation(muts = [{ type: 'childList', target: doc.body, addedNodes: [], removedNodes: [] }]) {
      for (const mo of [...moInstances]) {
        if (mo.target) mo.cb(muts);
      }
    },
    triggerIntersection(entries) {
      for (const io of [...ioInstances]) {
        io.cb(entries);
      }
    },
    restore() {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete globalThis[k];
        else globalThis[k] = v;
      }
    },
  };
}
