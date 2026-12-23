// A small stand-in for the browser, enough for canvas.js and minimap.js to run under node --test:
// elements with children, classes, attributes and listeners, plus an animation-frame queue the test drives.
import { FRAME } from '../../web/canvas.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
// A bundle's layout as canvas.css gives it. Two columns touch, each with the margin that holds its frame, and their cards
// are 10 px apart; one column has no frame and its cards are 12 px apart. The columns are centred on each other. A loop's
// room is the bundle's inline padding, on either side. The fake has no CSS, so the offsets are worked out here, the way
// the browser gives them: a cell's offset is inside its column, a column's inside the bundle.
function bundleLayout(bundle) {
  if (!bundle?.classList?.contains('canvas-bundle')) return null;
  const framed = bundle.children.length === 2;
  const gap = framed ? -FRAME.seam : 12; // a framed column's cards overlap by their shared border
  const columns = bundle.children.map((column, i) => {
    const cells = column.children;
    const width = Math.max(0, ...cells.map((c) => c.offsetWidth));
    const height = cells.reduce((sum, c) => sum + c.offsetHeight, 0) + gap * Math.max(0, cells.length - 1);
    const margin = framed
      ? { top: FRAME.top, bottom: FRAME.bottom, left: i === 0 ? FRAME.side : 0, right: i === 1 ? FRAME.side : 0 }
      : { top: 0, bottom: 0, left: 0, right: 0 };
    return { column, cells, width, height, margin };
  });
  const outer = (c) => c.height + c.margin.top + c.margin.bottom;
  const height = Math.max(0, ...columns.map(outer));
  const cols = new Map();
  const at = new Map();
  let left = parseFloat(bundle.style.paddingLeft) || 0;
  for (const c of columns) {
    cols.set(c.column, { left: left + c.margin.left, top: (height - outer(c)) / 2 + c.margin.top, width: c.width, height: c.height });
    let top = 0;
    for (const cell of c.cells) {
      at.set(cell, { top });
      top += cell.offsetHeight + gap;
    }
    left += c.margin.left + c.width + c.margin.right;
  }
  const room = parseFloat(bundle.style.paddingRight) || 0;
  return { width: left + room, height, cols, at };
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
    this.style = { setProperty(name, value) { this[name] = value; } }; // custom properties kept as keys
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
    if (this.classList.contains('canvas-column')) return bundleLayout(this.parentNode)?.cols.get(this)?.width ?? 0;
    return this.firstChild?.offsetWidth ?? 0;
  }

  get offsetHeight() {
    if (this.size) return this.size.height;
    if (this.classList.contains('canvas-bundle')) return bundleLayout(this).height;
    if (this.classList.contains('canvas-column')) return bundleLayout(this.parentNode)?.cols.get(this)?.height ?? 0;
    return this.firstChild?.offsetHeight ?? 0;
  }

  // Offsets as the browser gives them: a column's from its bundle, a cell's from its column (so 0 across).
  get offsetLeft() {
    return bundleLayout(this.parentNode)?.cols.get(this)?.left ?? 0;
  }

  get offsetTop() {
    return bundleLayout(this.parentNode)?.cols.get(this)?.top ?? bundleLayout(this.parentNode?.parentNode)?.at.get(this)?.top ?? 0;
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
