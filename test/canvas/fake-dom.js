// A small stand-in for the browser, enough for canvas.js and minimap.js to run under node --test:
// elements with children, classes, attributes and listeners, plus an animation-frame queue the test drives.
const SVG_NS = 'http://www.w3.org/2000/svg';
// A bundle's layout as canvas.css gives it: its columns side by side, each column's cells stacked, and the columns
// centred on each other. The gaps are the ones canvas.css sets. The fake has no CSS, so the offsets are worked out here.
import { LOOP_ROOM } from '../../web/links.js';
const COLUMN_GAP = 16, CELL_GAP = 12;
function bundleLayout(bundle) {
  if (!bundle?.classList?.contains('canvas-bundle')) return null;
  const columns = bundle.children.map((column) => {
    const cells = column.children;
    const width = Math.max(0, ...cells.map((c) => c.offsetWidth));
    const height = cells.reduce((sum, c) => sum + c.offsetHeight, 0) + CELL_GAP * Math.max(0, cells.length - 1);
    return { cells, width, height };
  });
  const height = Math.max(0, ...columns.map((c) => c.height));
  const at = new Map();
  let left = 0;
  for (const column of columns) {
    let top = (height - column.height) / 2;
    for (const cell of column.cells) {
      at.set(cell, { left, top });
      top += cell.offsetHeight + CELL_GAP;
    }
    left += column.width + COLUMN_GAP;
  }
  // A bundle with a stack loop keeps LOOP_ROOM on its right, as canvas.css pads it.
  const room = bundle.classList.contains('has-loop') ? LOOP_ROOM : 0;
  return { width: Math.max(0, left - COLUMN_GAP) + room, height, at };
}

class FakeEvent {
  constructor(type, props = {}) {
    this.type = type;
    this.defaultPrevented = false;
    Object.assign(this, props);
  }

  preventDefault() {
    this.defaultPrevented = true;
  }

  stopPropagation() {}
}

class FakeTarget {
  constructor() {
    this.listeners = new Map();
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }

  dispatchEvent(event) {
    for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn(event);
    return !event.defaultPrevented;
  }
}

class FakeElement extends FakeTarget {
  constructor(tag, ns) {
    super();
    this.localName = tag;
    this.namespaceURI = ns;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this.text = '';
    this.size = null; // a measured size, for a card's box
  }

  get ownerDocument() {
    return globalThis.document;
  }

  get className() {
    return this.attributes.class ?? '';
  }

  set className(value) {
    this.attributes.class = String(value);
  }

  get classList() {
    const self = this;
    const names = () => (self.attributes.class ?? '').split(/\s+/).filter(Boolean);
    return {
      add: (...list) => { self.attributes.class = [...new Set([...names(), ...list])].join(' '); },
      remove: (...list) => { self.attributes.class = names().filter((n) => !list.includes(n)).join(' '); },
      toggle(name, force) {
        const on = force ?? !names().includes(name);
        if (on) this.add(name); else this.remove(name);
        return on;
      },
      contains: (name) => names().includes(name),
    };
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  getAttribute(name) {
    return this.attributes[name] ?? null;
  }

  get textContent() {
    return this.children.length ? this.children.map((c) => c.textContent).join('') : this.text;
  }

  set textContent(value) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.text = String(value);
  }

  get firstChild() {
    return this.children[0] ?? null;
  }

  get lastChild() {
    return this.children.at(-1) ?? null;
  }

  get offsetWidth() {
    if (this.size) return this.size.width;
    if (this.classList.contains('canvas-bundle')) return bundleLayout(this).width;
    return this.firstChild?.offsetWidth ?? 0;
  }

  get offsetHeight() {
    if (this.size) return this.size.height;
    if (this.classList.contains('canvas-bundle')) return bundleLayout(this).height;
    return this.firstChild?.offsetHeight ?? 0;
  }

  // Offsets are from the bundle element, as the browser gives them for a card's cell.
  get offsetLeft() {
    return bundleLayout(this.parentNode?.parentNode)?.at.get(this)?.left ?? 0;
  }

  get offsetTop() {
    return bundleLayout(this.parentNode?.parentNode)?.at.get(this)?.top ?? 0;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.clientWidth ?? 0, height: this.clientHeight ?? 0 };
  }

  setPointerCapture() {}

  hasPointerCapture() {
    return false;
  }

  insertBefore(node, ref) {
    node.remove();
    node.parentNode = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(node);
    else this.children.splice(i, 0, node);
    return node;
  }

  append(...nodes) {
    for (const n of nodes) this.insertBefore(n, null);
  }

  prepend(...nodes) {
    for (const n of [...nodes].reverse()) {
      n.remove();
      n.parentNode = this;
      this.children.unshift(n);
    }
  }

  replaceChildren(...nodes) {
    for (const c of [...this.children]) c.remove();
    this.append(...nodes);
  }

  // Focus as the browser has it: focusin reaches the ancestors, and removing the focused element (or one around it)
  // takes the focus away with a focusout.
  focus() {
    globalThis.document.activeElement = this;
    this.bubble(new FakeEvent('focusin', { target: this, relatedTarget: null }));
  }

  bubble(event) {
    for (let n = this; n; n = n.parentNode) n.dispatchEvent(event);
  }

  remove() {
    if (!this.parentNode) return;
    for (let n = globalThis.document.activeElement; n; n = n.parentNode) {
      if (n !== this) continue;
      const had = globalThis.document.activeElement;
      globalThis.document.activeElement = null;
      had.bubble(new FakeEvent('focusout', { target: had, relatedTarget: null }));
    }
    this.parentNode.children = this.parentNode.children.filter((c) => c !== this);
    this.parentNode = null;
  }

  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent) return;
    const i = parent.children.indexOf(this);
    this.remove();
    node.remove();
    node.parentNode = parent;
    parent.children.splice(i, 0, node);
  }

  matches(selector) {
    return selector.split(',').some((part) => {
      const s = part.trim();
      if (s.startsWith('[')) return this.getAttribute(s.slice(1, -1)) !== null;
      return s.startsWith('.') ? this.classList.contains(s.slice(1)) : this.localName === s;
    });
  }

  closest(selector) {
    for (let n = this; n; n = n.parentNode) if (n.matches(selector)) return n;
    return null;
  }
}

class FakeDocument extends FakeTarget {
  createElement(tag) {
    return new FakeElement(tag, 'http://www.w3.org/1999/xhtml');
  }

  createElementNS(ns, tag) {
    return new FakeElement(tag, ns);
  }
}

// Installs the globals the page uses. Frames are queued by requestAnimationFrame and run by flush(time).
export function installDom() {
  const document = new FakeDocument();
  const window = new FakeTarget();
  const queue = [];
  globalThis.document = document;
  globalThis.window = window;
  globalThis.requestAnimationFrame = (fn) => { queue.push(fn); return queue.length; };
  globalThis.cancelAnimationFrame = () => {};
  const observers = [];
  globalThis.ResizeObserver = class {
    constructor(fn) { this.fn = fn; }
    observe(el) { observers.push({ el, fn: this.fn }); }
  };
  return {
    document,
    window,
    // The element takes a new size, and whoever observes it hears of it.
    resize(root, width, height) {
      root.clientWidth = width;
      root.clientHeight = height;
      for (const o of observers) if (o.el === root) o.fn([{ target: root }]);
    },
    newRoot(width = 1440, height = 900) {
      const root = document.createElement('div');
      root.clientWidth = width;
      root.clientHeight = height;
      return root;
    },
    // Runs one batch of queued frames at `time`. Frames queued by those frames wait for the next call.
    flush(time) {
      const batch = queue.splice(0);
      for (const fn of batch) fn(time);
      return batch.length;
    },
    pending: () => queue.length,
    // Runs frames until none are queued, as the browser would. Returns the last time used.
    runFrames(start = 0, limit = 20000) {
      let t = start;
      for (let i = 0; i < limit && queue.length; i++) {
        t += 16;
        this.flush(t);
      }
      return t;
    },
  };
}

export { FakeEvent, SVG_NS };
