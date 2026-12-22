// Card layout for the canvas. A d3-force simulation that moves only the loose cards: all of them in the
// first layout, and while a card is held, its linked cards and the ones it bumps into. Every other card stays
// where it was settled. Also the pure helpers the canvas and the tests share: blobs, placing a new card,
// framing, edge hints and position storage.
// Nodes are plain objects {id, group, subgroup, width, height, x, y, fx, fy, pinned, held, tethered, loose};
// x and y are centres. In the page d3 is the vendored global; under node --test it comes from the package.
import { blobShape, GROUP_PAD, SUB_PAD } from './blobs.js';

const d3 = globalThis.d3 ?? (await import('d3'));

export const GAP = 36; // space kept between cards
export const BLOB_GAP = 24; // space kept between two blobs
export const TETHER = 260; // a dropped card this far from the anchored cards of its group leaves the blob
export const INSETS = { top: 150, right: 210, bottom: 40, left: 40 }; // the controls sit at the top right
const GOLDEN = 2.39996; // golden angle in radians, so spiral spots never line up
const PLACE_STEP = 40, PLACE_TRIES = 400;
const SETTLE_TICKS = 1500; // extra ticks allowed while cards still clash, then the layout stops anyway

export function rectOf(n) {
  return { x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height };
}

export function unionOf(rects) {
  const b = boundsOf(rects);
  return { x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 };
}

function boundsOf(rects) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width); y1 = Math.max(y1, r.y + r.height);
  }
  return { x0, y0, x1, y1 };
}

const overlaps = (a, b, gap = 0) => a.x < b.x + b.width + gap && b.x < a.x + a.width + gap
  && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
const boxOverlaps = (a, b, gap) => a.left < b.right + gap && b.left < a.right + gap
  && a.top < b.bottom + gap && b.top < a.bottom + gap;
// A subgroup's blob sits inside its group's blob, so the two are never compared.
const nested = (a, b) => a.id === b.parent || b.id === a.parent;

// The space two cards keep. Inside one subgroup it is GAP. Across subgroups, or across groups, it is enough that
// their blob outlines cannot meet: an outline reaches past its cards by the pad plus the rounding of the corners.
// Keeping the cards apart therefore keeps the blobs apart, with no separate push between blobs.
export function spacingFor(nodes) {
  let maxQ = 0, minQ = Infinity;
  for (const n of nodes) {
    const q = Math.min(n.width, n.height) / 2;
    maxQ = Math.max(maxQ, q);
    minQ = Math.min(minQ, q);
  }
  if (!nodes.length) minQ = 0;
  const reach = (pad) => Math.SQRT2 * maxQ + pad - minQ;
  return { same: GAP, sub: 2 * reach(SUB_PAD) + BLOB_GAP, group: 2 * reach(GROUP_PAD) + BLOB_GAP };
}
export function gapBetween(a, b, sp) {
  if (a.group !== b.group) return sp.group;
  return (a.subgroup ?? null) === (b.subgroup ?? null) ? sp.same : sp.sub;
}

function distanceTo(rect, box) {
  const dx = Math.max(box.x0 - (rect.x + rect.width), rect.x - box.x1, 0);
  const dy = Math.max(box.y0 - (rect.y + rect.height), rect.y - box.y1, 0);
  return Math.hypot(dx, dy);
}

// Splits a group's cards into those inside its blob and the tethered ones: a dropped or held card that sits
// TETHER or more from the anchored cards. Anchors are cards neither dropped nor held, so a card dropped far
// away keeps its tether while the rest of the group moves.
export function splitMembers(members) {
  const pick = (test) => members.filter(test);
  let anchors = pick((m) => !m.held && !m.pinned && !m.tethered);
  if (!anchors.length) anchors = pick((m) => !m.tethered);
  if (!anchors.length) anchors = members;
  const box = boundsOf(anchors.map(rectOf));
  const inside = [], tethered = [];
  for (const m of members) {
    (m.pinned || m.held) && distanceTo(rectOf(m), box) > TETHER ? tethered.push(m) : inside.push(m);
  }
  return { inside, tethered };
}

// The blobs with the cards each holds: one per group, one per subgroup inside it.
export function blobGroups(nodes, groups) {
  const out = [];
  for (const g of groups) {
    const members = nodes.filter((n) => n.group === g.id);
    if (!members.length) continue;
    const { inside, tethered } = splitMembers(members);
    out.push({ id: g.id, title: g.title, group: g.id, parent: null, members: inside, tethers: tethered, pad: GROUP_PAD });
    for (const s of [...new Set(members.map((m) => m.subgroup).filter(Boolean))]) {
      const sub = splitMembers(members.filter((m) => m.subgroup === s));
      out.push({ id: `${g.id}/${s}`, title: s, group: g.id, parent: g.id, members: sub.inside, tethers: sub.tethered, pad: SUB_PAD });
    }
  }
  return out;
}

// What the blob draws: the rects of its cards and of its tethered cards.
export function blobsFor(nodes, groups) {
  return blobGroups(nodes, groups).map((b) => ({
    id: b.id, title: b.title, group: b.group, parent: b.parent,
    rects: b.members.map(rectOf), tethers: b.tethers.map(rectOf),
  }));
}

// Every non-empty blob with the bounds of its outline, as the layout compares them.
function blobList(nodes, groups) {
  const out = [];
  for (const b of blobGroups(nodes, groups)) {
    if (!b.members.length) continue;
    const s = blobShape(b.members.map(rectOf), b.pad);
    out.push({ b, box: { left: s.left, right: s.right, top: s.top, bottom: s.bottom } });
  }
  return out;
}

// The cards a move may loosen: the seeds, every card one of them overlaps, and every card of a blob whose
// outline meets a loose blob's. Repeats until nothing more joins, so no frozen card ends up in a clash.
// Dropped cards never loosen; they are obstacles.
function looseSet(nodes, seeds, sp) {
  const loose = new Set(seeds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const a of [...loose]) {
      for (const n of nodes) {
        if (loose.has(n) || n.pinned) continue;
        if (overlaps(rectOf(a), rectOf(n), gapBetween(a, n, sp))) { loose.add(n); grew = true; }
      }
    }
  }
  return loose;
}

// True while a loose card is still closer to a card than its spacing. The simulation runs until this is false.
function clashing(nodes, loose, sp) {
  for (const a of loose) for (const n of nodes) {
    if (n !== a && overlaps(rectOf(a), rectOf(n), gapBetween(a, n, sp) - 0.5)) return true;
  }
  return false;
}

// Rectangle collision: pushes cards closer than their spacing apart along the shallower axis. A fixed card (fx
// set) does not move; the other card takes the whole push.
function rectCollide(gapOf) {
  let ns = [];
  const force = () => {
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
      const a = ns[i], b = ns[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const gap = gapOf(a, b);
      const ox = (a.width + b.width) / 2 + gap - Math.abs(dx), oy = (a.height + b.height) / 2 + gap - Math.abs(dy);
      if (ox <= 0 || oy <= 0) continue;
      const wa = a.fx == null ? 1 : 0, wb = b.fx == null ? 1 : 0, tot = wa + wb;
      if (!tot) continue;
      if (ox < oy) {
        const s = (dx < 0 ? -1 : 1) * ox;
        a.x -= (s * wa) / tot; b.x += (s * wb) / tot;
      } else {
        const s = (dy < 0 ? -1 : 1) * oy;
        a.y -= (s * wa) / tot; b.y += (s * wb) / tot;
      }
    }
  };
  force.initialize = (nodes) => { ns = nodes; };
  return force;
}

// Loose cards drift toward the middle of their subgroup (or group), so one repo's cards sit together.
function cohesion(k) {
  let ns = [];
  const key = (n) => `${n.group}/${n.subgroup ?? ''}`;
  const force = (alpha) => {
    const sums = new Map();
    for (const n of ns) {
      const s = sums.get(key(n)) ?? { x: 0, y: 0, n: 0 };
      s.x += n.x; s.y += n.y; s.n += 1;
      sums.set(key(n), s);
    }
    for (const n of ns) {
      const s = sums.get(key(n));
      if (n.fx != null || s.n < 2) continue;
      n.vx += (s.x / s.n - n.x) * k * alpha;
      n.vy += (s.y / s.n - n.y) * k * alpha;
    }
  };
  force.initialize = (nodes) => { ns = nodes; };
  return force;
}

function markTethers(nodes, groups) {
  for (const g of groups) {
    const members = nodes.filter((n) => n.group === g.id);
    if (!members.length) continue;
    const { tethered } = splitMembers(members);
    for (const m of members) m.tethered = tethered.includes(m);
  }
}

// The simulation. setGraph gives it the cards and links and freezes them where they are. loosen starts a first
// layout, hold / move / release follow a drag, and step runs the work for a time budget. onEnd runs when the
// layout has come to rest, and the cards are frozen again.
export function createLayout({ reduced = false, onEnd = () => {} } = {}) {
  let nodes = [], linkList = [], groups = [];
  let sp = spacingFor([]); // the space cards keep, from the sizes on the board
  let busy = false;
  let settling = new Set(); // loose cards kept loose while a drop settles
  let extra = 0;
  let boost = 0.05; // link strength: gentle at rest, harder while a card is held
  const linkForce = d3.forceLink().id((d) => d.id).distance(60).strength(boost);
  const sim = d3.forceSimulation().stop()
    .alphaDecay(reduced ? 0.1 : 0.05)
    .velocityDecay(0.4)
    .force('collide', rectCollide((a, b) => gapBetween(a, b, sp)))
    .force('cohesion', cohesion(0.15))
    .force('link', linkForce);

  const heldNodes = () => nodes.filter((n) => n.held);

  function seeds() {
    const held = heldNodes();
    const ids = new Set(held.map((n) => n.id));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const near = [];
    for (const l of linkList) {
      if (ids.has(l.source)) near.push(byId.get(l.target));
      if (ids.has(l.target)) near.push(byId.get(l.source));
    }
    return [...held, ...near.filter((n) => n && (!n.pinned || n.held)), ...settling];
  }

  // Sets which cards move this tick. A card that stops being loose is frozen where it is.
  function refresh() {
    const loose = looseSet(nodes, seeds(), sp);
    for (const n of nodes) {
      if (n.held) continue;
      const want = loose.has(n) && !n.pinned;
      if (want && !n.loose) { n.loose = true; n.fx = null; n.fy = null; }
      else if (!want && n.loose) { n.loose = false; n.fx = n.x; n.fy = n.y; n.vx = 0; n.vy = 0; }
    }
    return loose;
  }

  function tick() {
    const loose = refresh();
    sim.tick();
    if (heldNodes().length || sim.alpha() > sim.alphaMin()) return;
    if (clashing(nodes, loose, sp) && extra < SETTLE_TICKS) {
      extra += 1;
      sim.alpha(0.02);
      return;
    }
    finish();
  }

  function finish() {
    busy = false;
    settling = new Set();
    extra = 0;
    for (const n of nodes) {
      if (n.held) continue;
      n.loose = false; n.fx = n.x; n.fy = n.y; n.vx = 0; n.vy = 0;
    }
    markTethers(nodes, groups);
    onEnd();
  }

  function setBoost(v) {
    boost = v;
    linkForce.strength(boost);
  }

  return {
    setGraph(nextNodes, nextLinks, nextGroups) {
      nodes = nextNodes;
      linkList = nextLinks;
      groups = nextGroups;
      sp = spacingFor(nodes);
      settling = new Set([...settling].filter((n) => nodes.includes(n)));
      for (const n of nodes) {
        if (n.held) continue;
        n.loose = false; n.fx = n.x; n.fy = n.y;
      }
      sim.nodes(nodes);
      linkForce.links(nextLinks.map((l) => ({ source: l.source, target: l.target })));
      markTethers(nodes, groups);
    },
    // A first layout: these cards move until the layout settles.
    loosen(list) {
      settling = new Set(list);
      busy = true;
      extra = 0;
      sim.alpha(1);
    },
    hold(n) {
      n.held = true; n.fx = n.x; n.fy = n.y;
      setBoost(0.6);
      busy = true;
      extra = 0;
      sim.alpha(Math.max(sim.alpha(), 0.3)).alphaTarget(0.3);
    },
    move(n, x, y) {
      n.fx = x; n.fy = y;
    },
    // The card stays where it was put, and the cards it loosened settle, then freeze.
    release(n) {
      if (n.fx != null) { n.x = n.fx; n.y = n.fy; }
      n.held = false; n.pinned = true; n.loose = false;
      n.fx = n.x; n.fy = n.y;
      settling = new Set(nodes.filter((m) => m.loose));
      setBoost(0.05);
      sim.alphaTarget(0);
      busy = true;
      extra = 0;
    },
    // Runs the layout for up to `budget` ms (at least one tick). Returns true while more work is left.
    step(budget = 8) {
      if (!busy) return false;
      const t0 = globalThis.performance.now();
      do {
        tick();
      } while (busy && globalThis.performance.now() - t0 < budget);
      return busy;
    },
    state() {
      return { busy, boost, loose: nodes.filter((n) => n.loose).length };
    },
  };
}

// Starting spots for a first layout: each group on a spiral, its subgroups round it, its cards round them.
// They overlap at first; the first layout's simulation sorts them out on screen.
export function startSpots(nodes, groups) {
  groups.forEach((g, gi) => {
    const members = nodes.filter((n) => n.group === g.id);
    if (!members.length) return;
    const anchor = spiralAt(gi, 900);
    const subs = [...new Set(members.map((m) => m.subgroup ?? ''))];
    subs.forEach((s, si) => {
      const at = s === '' ? anchor : spiralAt(si, 320, anchor);
      members.filter((m) => (m.subgroup ?? '') === s).forEach((m, i) => Object.assign(m, spiralAt(i, 110, at)));
    });
  });
}

function spiralAt(i, step, centre = { x: 0, y: 0 }) {
  const r = step * Math.sqrt(i), a = i * GOLDEN;
  return { x: centre.x + Math.cos(a) * r, y: centre.y + Math.sin(a) * r };
}

const centroid = (list) => ({
  x: list.reduce((s, n) => s + n.x, 0) / list.length,
  y: list.reduce((s, n) => s + n.y, 0) / list.length,
});

// The right-hand side of everything placed so far, for a group with no cards yet.
function cornerRight(list) {
  if (!list.length) return { x: 0, y: 0 };
  return {
    x: Math.max(...list.map((n) => n.x + n.width / 2)) + 320,
    y: Math.min(...list.map((n) => n.y)),
  };
}

// True when a candidate overlaps no card and its blobs stay apart from every other blob.
function fits(cand, others, groups) {
  const r = rectOf(cand);
  const s = spacingFor([...others, cand]);
  if (others.some((o) => overlaps(r, rectOf(o), gapBetween(cand, o, s)))) return false;
  const list = blobList([...others, cand], groups);
  return list.filter(({ b }) => b.members.includes(cand)).every(({ b, box }) => list.every(
    (o) => o.b === b || nested(b, o.b) || !boxOverlaps(box, o.box, BLOB_GAP),
  ));
}

// A free spot for a new card: the first on a spiral round the middle of its group where it fits. Groups with
// no cards yet start to the right of everything. Only the new card is placed; nothing else moves.
export function placeNew(node, nodes, groups) {
  const others = nodes.filter((n) => n !== node);
  const mates = others.filter((n) => n.group === node.group);
  const anchor = mates.length ? centroid(mates) : cornerRight(others);
  for (let i = 0; i < PLACE_TRIES; i++) {
    const spot = spiralAt(i, PLACE_STEP, anchor);
    if (fits({ ...node, ...spot }, others, groups)) return spot;
  }
  return cornerRight(others);
}

// Centres a rect in the free part of the screen (inside INSETS) at zoom k.
export function centreRect(rect, k, size, insets = INSETS) {
  const w = size.width - insets.left - insets.right, h = size.height - insets.top - insets.bottom;
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  return { k, x: insets.left + w / 2 - cx * k, y: insets.top + h / 2 - cy * k };
}

// The view ({x, y, k}, screen = world * k + x) that shows a rect in the free part of a viewport of `size`.
export function fitRect(rect, size, { maxK = 1, insets = INSETS } = {}) {
  const w = size.width - insets.left - insets.right, h = size.height - insets.top - insets.bottom;
  const k = Math.max(0.05, Math.min(maxK, w / rect.width, h / rect.height));
  return centreRect(rect, k, size, insets);
}

// Frames two rects together, or returns null when that would need a scale below minK (unreadable titles).
export function frameBoth(a, b, size, minK, insets = INSETS) {
  const v = fitRect(unionOf([a, b]), size, { maxK: 1, insets });
  return v.k >= minK ? v : null;
}

// Where the edge hints go. Each target is a point on screen with a label width `w`. A hint sits where the ray
// from the middle of the screen to its target meets the edge, and hints on one edge are spread out so none
// covers another. Returns a Map of target id to the hint's top-left corner.
// `avoid` is the top-right block the controls take: {right, top} in px. Hints keep out of it.
export function hintSpots(targets, size, { inset = 16, height = 30, gap = 8, avoid = { right: 0, top: 0 } } = {}) {
  const cx = size.width / 2, cy = size.height / 2;
  const sides = { top: [], bottom: [], left: [], right: [] };
  for (const t of targets) {
    const dx = t.x - cx, dy = t.y - cy;
    const sx = dx === 0 ? Infinity : (size.width / 2 - inset) / Math.abs(dx);
    const sy = dy === 0 ? Infinity : (size.height / 2 - inset) / Math.abs(dy);
    const s = Math.min(sx, sy);
    const side = sx <= sy ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'top' : 'bottom');
    const vertical = side === 'left' || side === 'right';
    sides[side].push({ id: t.id, w: t.w, len: vertical ? height : t.w, at: vertical ? cy + dy * s : cx + dx * s });
  }
  const spots = new Map();
  for (const [side, list] of Object.entries(sides)) {
    const vertical = side === 'left' || side === 'right';
    const span = vertical ? size.height : size.width;
    list.sort((a, b) => a.at - b.at);
    let prev = null;
    for (const h of list) {
      const floor = side === 'right' ? avoid.top + gap + h.len / 2 : inset + h.len / 2;
      h.at = Math.max(h.at, floor);
      if (prev) h.at = Math.max(h.at, prev.at + (prev.len + h.len) / 2 + gap);
      prev = h;
    }
    let next = null;
    for (let i = list.length - 1; i >= 0; i--) {
      const h = list[i];
      const ceil = side === 'top' ? span - avoid.right - inset - h.len / 2 : span - inset - h.len / 2;
      h.at = Math.min(h.at, ceil);
      if (next) h.at = Math.min(h.at, next.at - (next.len + h.len) / 2 - gap);
      next = h;
    }
    for (const h of list) {
      const x = side === 'left' ? inset : side === 'right' ? size.width - inset - h.w : h.at - h.w / 2;
      const y = side === 'top' ? inset : side === 'bottom' ? size.height - inset - height : h.at - height / 2;
      spots.set(h.id, { x, y });
    }
  }
  return spots;
}

// The place a stored view and card positions live: {view, nodes: {id: [x, y, pinned]}}, under one key.
export function createPositionStore(storage, key = 'whatamidoing.canvas') {
  const empty = () => ({ view: null, nodes: {} });
  return {
    load() {
      try {
        return JSON.parse(storage.getItem(key)) ?? empty();
      } catch {
        return empty();
      }
    },
    save(state) {
      storage.setItem(key, JSON.stringify(state));
    },
  };
}
