// Links between cards: smooth curves from the nearest side of each card.
// createLinks(svg, { onFollow, front }) returns { update({ links, rects, activeId, scale }) }:
//   svg       holds the links, under the cards.
//   front     a second svg above the cards. The active card's links, and any link under the pointer or
//             keyboard focus, are copied there so they come to the front. Required.
//   onFollow  called with the link on a click, or Enter on it.
//   links     [{ id, source, target, kind: 'blocked-by' | 'stack', resolved? }]
//   rects     Map of card id to { x, y, width, height }, in world units.
//   activeId  the hovered or focused card, or null.
//   scale     the zoom. Lines keep a minimum width on screen; labels and ticks keep their size.
// update() runs every frame and reuses one element per link. The geometry is pure (tested in node).

const NS = 'http://www.w3.org/2000/svg';
const f = (v) => Math.round(v * 10) / 10;
let instances = 0;

const centre = (r) => [r.x + r.width / 2, r.y + r.height / 2];

// The end of a link on a rect nearest to a point, as its point and outward normal. A framed card's rect has `spots`, its
// places on the frame's outline, which are the choices; any other rect's are its four side midpoints.
export function nearestSide(rect, [px, py]) {
  const { x, y, width: w, height: h } = rect;
  const sides = rect.spots ?? [
    { p: [x + w / 2, y], n: [0, -1] },
    { p: [x + w / 2, y + h], n: [0, 1] },
    { p: [x, y + h / 2], n: [-1, 0] },
    { p: [x + w, y + h / 2], n: [1, 0] },
  ];
  const dist = (s) => Math.hypot(s.p[0] - px, s.p[1] - py);
  return sides.reduce((best, s) => (dist(s) < dist(best) ? s : best));
}

// Cubic curve between the nearest sides of two cards, each judged from the other's centre (`ref`). Control points leave
// each side along its normal, so the line leaves square. Two cards on one spot give a small loop, never NaN. A loop is { bow, side } (below).
export function linkCurve(from, to, loop) {
  if (loop) return loopCurve(from, to, loop);
  const a = nearestSide(from, to.ref ?? centre(to));
  const b = nearestSide(to, from.ref ?? centre(from));
  const gap = Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1]);
  const k = Math.min(180, Math.max(24, gap * 0.45));
  const c1 = [a.p[0] + a.n[0] * k, a.p[1] + a.n[1] * k];
  const c2 = [b.p[0] + b.n[0] * k, b.p[1] + b.n[1] * k];
  const mid = [0, 1].map((i) => (a.p[i] + 3 * c1[i] + 3 * c2[i] + b.p[i]) / 8);
  const d = `M${f(a.p[0])} ${f(a.p[1])} C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(b.p[0])} ${f(b.p[1])}`;
  return { d, mid };
}

// A stack link between two PRs of one bundle loops out to the right of the bundle's PR column, and a blocked-by link
// between two of its tickets loops out to the left of the ticket column, instead of between the cards. A loop bows
// `loopBow(cards between its ends)` past the column, so a loop over more cards bows further and the loops nest. The
// bundle leaves `loopRoom(widest bow)` on that side for them and their labels.
export const LOOP_BOW = 56;
export const LOOP_STEP = 80;
const LOOP_AIR = 24; // room past a loop's reach, for its label
export const LOOP_ROOM = LOOP_BOW + LOOP_AIR;
export const loopBow = (between) => LOOP_BOW + LOOP_STEP * between;
export const loopRoom = (bow) => bow + LOOP_AIR;

// The loop: leaves the column's edge on its side of the source and enters the same edge of the target, each at its
// card's row (`row`, when the rect is a frame that spans its column). The two sides are the same curve mirrored.
function loopCurve(from, to, { bow, side }) {
  const s = side === 'left' ? -1 : 1;
  const edge = (r) => (s > 0 ? r.x + r.width : r.x);
  const a = [edge(from), from.row ?? from.y + from.height / 2];
  const b = [edge(to), to.row ?? to.y + to.height / 2];
  const loopX = s > 0 ? Math.max(a[0], b[0]) : Math.min(a[0], b[0]);
  // Control points at 4/3 of the bow put the curve's middle exactly `bow` past the column.
  const c = loopX + s * (bow * 4) / 3;
  const d = `M${f(a[0])} ${f(a[1])} C${f(c)} ${f(a[1])} ${f(c)} ${f(b[1])} ${f(b[0])} ${f(b[1])}`;
  return { d, mid: [(a[0] + 6 * c + b[0]) / 8, (a[1] + b[1]) / 2] };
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

const LABEL = { 'blocked-by': 'blocked by', stack: 'stacked on' };
const isDone = (link) => link.kind === 'blocked-by' && link.resolved === true;
const sigOf = (link) => `${link.kind}|${isDone(link)}|${linkName(link)}`;

function labelFor(link) {
  if (isDone(link)) return 'blocked by · done';
  return LABEL[link.kind] ?? link.kind;
}

// Which style a link has: a blocker's colour and arrow change once it is finished.
function styleKey(link) {
  if (link.kind === 'stack') return 'stack';
  return isDone(link) ? 'done' : 'blocked';
}

// Each style's width in world units at zoom 1, the least it keeps on screen in px, and its dash pattern.
const LINE = {
  blocked: { width: 7, min: 4, dash: null },
  done: { width: 3, min: 2.5, dash: null },
  stack: { width: 4, min: 3, dash: [16, 5, 3, 5] },
};
// The focus ring and its halo sit around the line at every zoom: the ring is 8 px wider than the line, the halo
// 6 px wider than that. The invisible hit stroke is 24 px.
const RING_GAP_PX = 8;
const HALO_GAP_PX = 14;
const HIT_PX = 24;

// A line as drawn at this zoom: its width in world units, its dash pattern scaled to match, and the widths of
// the focus ring and halo around it.
export function lineStyle(link, scale) {
  const spec = LINE[styleKey(link)];
  const width = Math.max(spec.width, spec.min / scale);
  const k = width / spec.width;
  return {
    width,
    dash: spec.dash ? spec.dash.map((v) => f(v * k)).join(' ') : 'none',
    ring: width + RING_GAP_PX / scale,
    halo: width + HALO_GAP_PX / scale,
  };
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

// Sets a label's text and sizes its pill to fit, roughly, at 13px.
function writeLabel(label, text) {
  label.querySelector('.label-text').textContent = text;
  const width = Math.round(text.length * 7.6) + 22;
  const pill = label.querySelector('.pill');
  pill.setAttribute('width', width);
  pill.setAttribute('x', -width / 2);
}

function setLine(path, d, ls) {
  path.setAttribute('d', d);
  path.setAttribute('stroke-width', ls.width);
  path.setAttribute('stroke-dasharray', ls.dash);
}

export function createLinks(svg, { onFollow, front: above }) {
  if (!above) throw new TypeError('createLinks needs { front }: the svg above the cards');
  const doc = svg.ownerDocument;
  const prefix = `links-${(instances += 1)}`;
  const underLayer = el(doc, 'g', { class: 'links-under' });
  const frontLayer = el(doc, 'g', { class: 'links-front', 'aria-hidden': 'true' });
  const defs = el(doc, 'defs', {}, [
    arrow(doc, `${prefix}-blocked`, 'mk-blocked'),
    arrow(doc, `${prefix}-done`, 'mk-done'),
    arrow(doc, `${prefix}-stack`, 'mk-stack'),
  ]);
  svg.style.pointerEvents = 'none';
  above.style.pointerEvents = 'none';
  svg.append(defs, underLayer);
  above.append(frontLayer);
  const entries = new Map();
  let last = { rects: new Map(), activeId: null, scale: 1 };

  function style(entry) {
    const { link } = entry;
    entry.sig = sigOf(link);
    const attr = link.kind === 'stack' ? 'marker-end' : 'marker-start';
    const marker = `url(#${prefix}-${styleKey(link)})`;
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
    const ring = el(doc, 'path', { class: 'ring' });
    const line = el(doc, 'path', { class: 'line' });
    const hit = el(doc, 'path', { class: 'hit' });
    const tick = el(doc, 'path', { class: 'tick', d: 'M-5 0 L-1.5 3.5 L5 -3.5' });
    const text = el(doc, 'text', { class: 'label-text' });
    const pill = el(doc, 'rect', { class: 'pill', y: -13, height: 26 });
    const label = el(doc, 'g', { class: 'label' }, [pill, text]);
    const mark = el(doc, 'g', { class: 'mark' }, [tick, label]);
    const g = el(doc, 'g', { class: 'link', tabindex: '-1', role: 'button' }, [halo, ring, line, hit, mark]);
    const entry = { link, g, line, hit, halo, ring, mark, label, clone: null, sig: '', pointed: false, focused: false };
    g.addEventListener('click', () => onFollow(entry.link));
    g.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      onFollow(entry.link);
    });
    g.addEventListener('pointerenter', () => setState(entry, 'pointed', true));
    g.addEventListener('pointerleave', () => setState(entry, 'pointed', false));
    g.addEventListener('focus', () => setState(entry, 'focused', true));
    g.addEventListener('blur', () => setState(entry, 'focused', false));
    return entry;
  }

  // Pointer and keyboard are kept apart, so leaving a link with the pointer does not drop its focus.
  function setState(entry, key, on) {
    entry[key] = on;
    place(entry, last);
  }

  // The visual copy of a link that is active, under the pointer or focused. It sits above the cards and takes no pointer.
  function syncClone(entry, show, d, ls) {
    if (show && !entry.clone) {
      entry.clone = el(doc, 'g', { class: 'link is-clone', 'aria-hidden': 'true' }, [el(doc, 'path', { class: 'line' }), entry.mark.cloneNode(true)]);
      frontLayer.append(entry.clone);
      style(entry);
    }
    if (!show && entry.clone) {
      entry.clone.remove();
      entry.clone = null;
    }
    if (entry.clone) {
      setLine(entry.clone.querySelector('.line'), d, ls);
      entry.clone.querySelector('.mark').setAttribute('transform', entry.mark.getAttribute('transform'));
    }
  }

  function place(entry, { rects, activeId, scale }) {
    const { link } = entry;
    const from = rects.get(link.source);
    const to = rects.get(link.target);
    const touches = activeId !== null && (link.source === activeId || link.target === activeId);
    entry.g.classList.toggle('is-missing', !from || !to);
    entry.g.classList.toggle('is-active', touches);
    entry.g.classList.toggle('is-dim', activeId !== null && !touches);
    if (!from || !to) {
      syncClone(entry, false);
      return;
    }
    const { d, mid } = linkCurve(from, to, link.loop);
    const ls = lineStyle(link, scale);
    setLine(entry.line, d, ls);
    entry.halo.setAttribute('d', d);
    entry.ring.setAttribute('d', d);
    entry.hit.setAttribute('d', d);
    entry.halo.setAttribute('stroke-width', ls.halo);
    entry.ring.setAttribute('stroke-width', ls.ring);
    entry.hit.setAttribute('stroke-width', HIT_PX / scale);
    // The tick and label are drawn at 1 / scale, so they keep their size on screen.
    entry.mark.setAttribute('transform', `translate(${f(mid[0])} ${f(mid[1])}) scale(${1 / scale})`);
    syncClone(entry, touches || entry.pointed || entry.focused, d, ls);
  }

  function update({ links, rects, activeId = null, scale }) {
    if (!(scale > 0)) throw new TypeError('update needs scale, the zoom');
    last = { rects, activeId, scale };
    const keep = new Set();
    let prev = null;
    for (const link of links) {
      let entry = entries.get(link.id);
      if (!entry) {
        entry = build(link);
        entries.set(link.id, entry);
        underLayer.insertBefore(entry.g, prev ? prev.g.nextSibling : underLayer.firstChild);
      }
      entry.link = link;
      keep.add(link.id);
      prev = entry;
      if (entry.sig !== sigOf(link)) style(entry);
      place(entry, last);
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
