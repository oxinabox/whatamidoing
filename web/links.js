// Links between cards: smooth curves from the nearest side of each card.
// The geometry is pure (tested in node). createLinks reuses one element per link on every frame.

const NS = 'http://www.w3.org/2000/svg';
const f = (v) => Math.round(v * 10) / 10;
let instances = 0;

const centre = (r) => [r.x + r.width / 2, r.y + r.height / 2];

// The side of a rect nearest to a point, as its midpoint and outward normal.
export function nearestSide(rect, [px, py]) {
  const { x, y, width: w, height: h } = rect;
  const sides = [
    { p: [x + w / 2, y], n: [0, -1] },
    { p: [x + w / 2, y + h], n: [0, 1] },
    { p: [x, y + h / 2], n: [-1, 0] },
    { p: [x + w, y + h / 2], n: [1, 0] },
  ];
  const dist = (s) => Math.hypot(s.p[0] - px, s.p[1] - py);
  return sides.reduce((best, s) => (dist(s) < dist(best) ? s : best));
}

// Cubic curve between the nearest sides of two cards. Control points leave each side along its normal,
// so the line leaves square. Two cards on one spot give a small loop, never NaN.
export function linkCurve(from, to) {
  const a = nearestSide(from, centre(to));
  const b = nearestSide(to, centre(from));
  const gap = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]);
  const k = Math.min(180, Math.max(24, gap * 0.45));
  const c1 = [a.p[0] + a.n[0] * k, a.p[1] + a.n[1] * k];
  const c2 = [b.p[0] + b.n[0] * k, b.p[1] + b.n[1] * k];
  const mid = [0, 1].map((i) => (a.p[i] + 3 * c1[i] + 3 * c2[i] + b.p[i]) / 8);
  const d = `M${f(a.p[0])} ${f(a.p[1])} C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(b.p[0])} ${f(b.p[1])}`;
  return { d, mid };
}

// A branch id is branch:owner/repo:name. Other ids are shown after their prefix.
export function nameOf(id) {
  if (id.startsWith('ticket:')) return id.slice(7);
  if (id.startsWith('pr:')) return id.slice(3);
  if (id.startsWith('branch:')) {
    const rest = id.slice(7);
    const i = rest.indexOf(':');
    return i < 0 ? rest : `${rest.slice(i + 1)} in ${rest.slice(0, i)}`;
  }
  return id;
}

export function linkName(link) {
  const a = nameOf(link.source);
  const b = nameOf(link.target);
  if (link.kind === 'blocked-by') return `${a} is blocked by ${b}${link.resolved ? ', which is finished' : ''}`;
  if (link.kind === 'stack') return `${a} is stacked on ${b}`;
  return `${a} is linked to ${b}`;
}

const LABEL = { 'blocked-by': 'blocked by', stack: 'stacked on', 'ticket-pr': 'linked PR' };
const isDone = (link) => link.kind === 'blocked-by' && link.resolved === true;
const sigOf = (link) => `${link.kind}|${isDone(link)}|${linkName(link)}`;

function labelFor(link) {
  if (isDone(link)) return 'blocked by · done';
  return LABEL[link.kind] ?? link.kind;
}

// Which marker a link uses: a blocker's arrow changes colour once it is finished.
function markerKey(link) {
  if (link.kind === 'stack') return 'stack';
  if (link.kind === 'ticket-pr') return 'ticket';
  return isDone(link) ? 'done' : 'blocked';
}

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  node.append(...children);
  return node;
}

function arrow(doc, id, cls) {
  const path = el(doc, 'path', { class: cls, d: 'M0 0 L10 5 L0 10 z' });
  return el(doc, 'marker', { id, viewBox: '0 0 10 10', refX: 10, refY: 5, markerWidth: 3.2, markerHeight: 3.2, markerUnits: 'strokeWidth', orient: 'auto-start-reverse' }, [path]);
}

function dot(doc, id, cls) {
  const circle = el(doc, 'circle', { class: cls, cx: 5, cy: 5, r: 5 });
  return el(doc, 'marker', { id, viewBox: '0 0 10 10', refX: 5, refY: 5, markerWidth: 2.4, markerHeight: 2.4, markerUnits: 'strokeWidth' }, [circle]);
}

// Sets a label's text and sizes its pill to fit, roughly, at 13px.
function writeLabel(label, text) {
  label.querySelector('.label-text').textContent = text;
  const width = Math.round(text.length * 7.6) + 22;
  const pill = label.querySelector('.pill');
  pill.setAttribute('width', width);
  pill.setAttribute('x', -width / 2);
}

// svg holds every link, under the cards. front (optional) is a second svg placed above the cards. A link that
// is active (its card is hovered or focused) or hovered or focused itself is copied there, so it comes to the
// front. Without front the copies go into svg.
export function createLinks(svg, { onFollow, front: frontSvg = svg }) {
  const doc = svg.ownerDocument;
  const prefix = `links-${(instances += 1)}`;
  const under = el(doc, 'g', { class: 'links-under' });
  const front = el(doc, 'g', { class: 'links-front', 'aria-hidden': 'true' });
  const defs = el(doc, 'defs', {}, [
    arrow(doc, `${prefix}-blocked`, 'mk-blocked'),
    arrow(doc, `${prefix}-done`, 'mk-done'),
    arrow(doc, `${prefix}-stack`, 'mk-stack'),
    dot(doc, `${prefix}-ticket`, 'mk-ticket'),
  ]);
  svg.style.pointerEvents = 'none';
  frontSvg.style.pointerEvents = 'none';
  svg.append(defs, under);
  frontSvg.append(front);
  const entries = new Map();
  let last = { rects: new Map(), activeId: null };

  function style(entry) {
    const { link } = entry;
    entry.sig = sigOf(link);
    const attr = link.kind === 'stack' ? 'marker-end' : 'marker-start';
    const marker = `url(#${prefix}-${markerKey(link)})`;
    const done = isDone(link) ? 'yes' : 'no';
    const text = labelFor(link);
    entry.g.dataset.kind = link.kind;
    entry.g.dataset.done = done;
    entry.g.setAttribute('aria-label', linkName(link));
    entry.line.setAttribute(attr, marker);
    writeLabel(entry.label, text);
    if (entry.clone) {
      entry.clone.dataset.kind = link.kind;
      entry.clone.dataset.done = done;
      entry.clone.querySelector('.line').setAttribute(attr, marker);
      writeLabel(entry.clone.querySelector('.label'), text);
    }
  }

  function build(link) {
    const halo = el(doc, 'path', { class: 'halo' });
    const focus = el(doc, 'path', { class: 'focus' });
    const line = el(doc, 'path', { class: 'line' });
    const tick = el(doc, 'path', { class: 'tick' });
    const hit = el(doc, 'path', { class: 'hit' });
    const text = el(doc, 'text', { class: 'label-text' });
    const pill = el(doc, 'rect', { class: 'pill', y: -13, height: 26, rx: 13 });
    const label = el(doc, 'g', { class: 'label' }, [pill, text]);
    const g = el(doc, 'g', { class: 'link', tabindex: '-1', role: 'button' }, [halo, focus, line, tick, hit, label]);
    const entry = { link, g, line, tick, hit, halo, focus, label, clone: null, sig: '', hovered: false };
    g.addEventListener('click', () => onFollow(entry.link));
    g.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      onFollow(entry.link);
    });
    g.addEventListener('pointerenter', () => hover(entry, true));
    g.addEventListener('pointerleave', () => hover(entry, false));
    g.addEventListener('focus', () => hover(entry, true));
    g.addEventListener('blur', () => hover(entry, false));
    return entry;
  }

  function hover(entry, on) {
    entry.hovered = on;
    place(entry, last.rects, last.activeId);
  }

  // The visual copy of a link that is active, hovered or focused. It sits above the cards and takes no pointer.
  function syncClone(entry, show, d) {
    if (show && !entry.clone) {
      const line = el(doc, 'path', { class: 'line' });
      const label = entry.label.cloneNode(true);
      entry.clone = el(doc, 'g', { class: 'link is-clone', 'aria-hidden': 'true' }, [line, label]);
      front.append(entry.clone);
      style(entry);
    }
    if (!show && entry.clone) {
      entry.clone.remove();
      entry.clone = null;
    }
    if (entry.clone) {
      entry.clone.querySelector('.line').setAttribute('d', d);
      entry.clone.querySelector('.label').setAttribute('transform', entry.label.getAttribute('transform'));
    }
  }

  function place(entry, rects, activeId) {
    const { link } = entry;
    const from = rects.get(link.source);
    const to = rects.get(link.target);
    const touches = activeId !== null && (link.source === activeId || link.target === activeId);
    entry.g.classList.toggle('is-missing', !from || !to);
    entry.g.classList.toggle('is-active', touches);
    entry.g.classList.toggle('is-dim', activeId !== null && !touches);
    if (!from || !to) {
      syncClone(entry, false, '');
      return;
    }
    const { d, mid } = linkCurve(from, to);
    for (const path of [entry.halo, entry.focus, entry.line, entry.hit]) path.setAttribute('d', d);
    const [mx, my] = mid.map(f);
    entry.tick.setAttribute('d', `M${f(mx - 5)} ${f(my)} l3.5 3.5 l6.5 -7`);
    entry.label.setAttribute('transform', `translate(${mx} ${my})`);
    syncClone(entry, touches || entry.hovered, d);
  }

  function update({ links, rects, activeId = null }) {
    last = { rects, activeId };
    const keep = new Set();
    let prev = null;
    for (const link of links) {
      let entry = entries.get(link.id);
      if (!entry) {
        entry = build(link);
        entries.set(link.id, entry);
        under.insertBefore(entry.g, prev ? prev.g.nextSibling : under.firstChild);
      }
      entry.link = link;
      keep.add(link.id);
      prev = entry;
      if (entry.sig !== sigOf(link)) style(entry);
      place(entry, rects, activeId);
    }
    for (const [id, entry] of entries) {
      if (keep.has(id)) continue;
      entry.g.remove();
      entry.clone?.remove();
      entries.delete(id);
    }
  }

  return { update };
}
