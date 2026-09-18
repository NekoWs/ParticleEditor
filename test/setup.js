/* Vitest 全局假实现：为 import 时就要碰 DOM 的模块提供最小 DOM/window/localStorage。 */
import { vi } from 'vitest';

const dom = {};

function makeEl(tag) {
  return {
    tag: tag || 'div',
    children: [],
    textContent: '',
    value: '',
    className: '',
    dataset: {},
    id: '',
    style: {},
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains() { return false; },
    },
    appendChild(c) { this.children.push(c); if (c && c.id) dom[c.id] = c; return c; },
    append(c) { this.children.push(c); if (c && c.id) dom[c.id] = c; return c; },
    insertBefore(n) { this.children.push(n); if (n && n.id) dom[n.id] = n; return n; },
    addEventListener() {},
    removeEventListener() {},
    set innerHTML(v) { this._html = v; },
    get innerHTML() { return this._html || ''; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    matches() { return false; },
    setPointerCapture() {},
    releasePointerCapture() {},
    remove() {},
    focus() {},
    blur() {},
    get offsetLeft() { return 0; },
    get offsetTop() { return 0; },
    get offsetWidth() { return 100; },
    get offsetHeight() { return 100; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; },
    get clientWidth() { return 100; },
    get clientHeight() { return 100; },
    nextSibling: null,
    parentElement: null,
    firstElementChild: null,
  };
}

// 预建几个「顶层就要碰 DOM」的模块会用到的节点（viewport + body 等）
dom['viewport'] = makeEl('viewport');
dom['viewport'].parentElement = makeEl('layout');
dom['viewport'].nextSibling = null;
dom['body'] = makeEl('body');

vi.stubGlobal('document', {
  getElementById(id) { return dom[id] || null; },
  querySelectorAll() { return []; },
  querySelector() { return null; },
  createElement(tag) { return makeEl(tag); },
  createTextNode(text) { return { textContent: String(text), nodeType: 3 }; },
  body: dom['body'],
  documentElement: { style: {} },
});

vi.stubGlobal('window', {
  addEventListener() {},
  removeEventListener() {},
  innerWidth: 1200,
  innerHeight: 800,
});

vi.stubGlobal('localStorage', {
  getItem() { return null; },
  setItem() {},
  removeItem() {},
});