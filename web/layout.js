// Bundle layout for the canvas. Job A places a board that has nothing saved, from the inside out: the bundles of one repo
// settle as a loose cluster (d3-force), each cluster's outline becomes a solid piece placed in its group, and the groups are
// placed last. It runs in slices, one per frame. Job B moves one bundle by hand with no simulation: the held bundle follows the
// pointer, its direct links follow softly, and bundles it really overlaps are pushed the shortest way. Job C moves a whole cloud
// by hand (placeAround): every piece's place is worked out from the drag's start alone, and each is placed once. A group's cloud
// holds all its bundles, a subgroup's cloud lies inside it, and a bundle with no group is a piece of its own: those are the pieces
// (piecesOf) that draw, push, save and are checked.
// New bundles go to the free space nearest their repo. Also the pure helpers the canvas and the tests share: blob
// membership, framing, edge hints and position storage.
// Nodes are plain objects {id, group, subgroup, width, height, x, y, pinned}, one per bundle, with the bundle's id; x and y are centres.
// In the page d3 is the vendored global; under node --test it comes from the package.
import { blobOutline, blobPolygon, GROUP_PAD, hull, insidePolygon, SUB_PAD } from './blobs.js';

const d3 = globalThis.d3 ?? (await import('d3'));

export const GAP = 36; // air kept between bundles of a cluster, and the clearance a pushed bundle is left with
export const BLOB_GAP = 24; // air kept between two outlines
export const PUSH_AIR = 10; // air a pushed bundle is left with: enough that two bundles never touch, as little as possible
export const INSETS = { top: 150, right: 210, bottom: 40, left: 40 }; // the controls sit at the top right
export const FOLLOW = 0.4; // a linked bundle moves at most this share of the held bundle's move
const SCALLOP = 20; // shortcut: how far blobs.js scallops bulge past the padded outline, copied from blobs.js
const ROUND = 12; // sides of the polygon that stands in for a blob's rounded corners
const GOLDEN = 2.39996; // golden angle in radians, so spiral spots never line up
export const CENTRE_GROUP = 'my-in-progress'; // the group placed in the middle, and the one the start view is set on
const TICKS = { cluster: 300, bundles: 150, groups: 200 };
const SPIRAL = 24, NEAR = 1200, FAR = 4000; // spiral candidates for a new bundle: near ones stay in their outline
const STEP_MS = 4; // ms of layout work per frame, the rest of the 8 ms goes to drawing
const FRAME_MS = 16; // the frame time assumed when a caller gives none
const EASE_MS = 40; // a drawn bundle eases towards its goal with this time constant: 95% of the way in 120 ms
const SNAP = 0.25; // px from its goal at which a drawn bundle is set exactly there, and the easing stops
const WAYS = 72; // directions tried for the shortest way out of the pieces already placed: every 5 degrees

const now = () => globalThis.performance.now();
const hash = (s) => {
  let h = 2166136261;
  for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
};
// A seeded random source, so the same board always gives the same picture.
function seeded(key) {
  let a = hash(key);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rectOf(n) {
  return { x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height };
}

export function unionOf(rects) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width); y1 = Math.max(y1, r.y + r.height);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// Two bundles overlap when their rectangles share any area. Touching edges do not count.
const snapOf = (list) => new Map(list.map((m) => [m, { x: m.x, y: m.y }]));
const overlaps = (a, b) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2;
// Two bundles are clear when they keep `gap` between their rectangles.
const clearBy = (a, b, gap) => Math.abs(a.x - b.x) >= (a.width + b.width) / 2 + gap
  || Math.abs(a.y - b.y) >= (a.height + b.height) / 2 + gap;

// The outline's convex shape, for keeping outlines apart. A blob is the padded hull of its bundles' core corners:
// its corners are arcs of radius `reach + pad` round the hull and its scallops reach SCALLOP further out. A disc of
// that radius round the hull holds the whole outline, and a ROUND-sided polygon that circumscribes the disc holds
// the disc. So two shapes that are apart here have outlines that are apart. The shape is {x, y, poly, r}: x and y
// are its anchor (the mean centre of its bundles), poly is relative to the anchor, r bounds poly.
// Room for the full bumps everywhere keeps the shape stable while the bumps change, at the price of a cloud sometimes
// giving way while the drawn gap is still up to about 30 px more than BLOB_GAP.
export function solidOf(rects, pad) {
  const pts = [];
  let reach = 0, sx = 0, sy = 0;
  for (const r of rects) {
    const q = Math.min(r.width, r.height) / 2;
    reach = Math.max(reach, Math.SQRT2 * q);
    sx += r.x + r.width / 2; sy += r.y + r.height / 2;
    const x0 = r.x + q, x1 = r.x + r.width - q, y0 = r.y + q, y1 = r.y + r.height - q;
    pts.push([x0, y0], [x1, y0], [x0, y1], [x1, y1]);
  }
  const cx = sx / rects.length, cy = sy / rects.length;
  const R = (reach + pad + SCALLOP) / Math.cos(Math.PI / ROUND);
  const ring = [];
  for (const [x, y] of hull(pts)) {
    for (let k = 0; k < ROUND; k++) {
      const a = (2 * Math.PI * k) / ROUND;
      ring.push([x + R * Math.cos(a) - cx, y + R * Math.sin(a) - cy]);
    }
  }
  const poly = hull(ring);
  let r = 0;
  for (const [px, py] of poly) r = Math.max(r, Math.hypot(px, py));
  return { x: cx, y: cy, poly, r };
}

function projectOn(s, ux, uy) {
  let lo = Infinity, hi = -Infinity;
  for (const [px, py] of s.poly) {
    const v = px * ux + py * uy;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const base = s.x * ux + s.y * uy;
  return [lo + base, hi + base];
}

// Each polygon's edge normals, and its extent along each: worked out once per polygon, as a moved solid keeps its polygon.
const axesCache = new WeakMap();
function axesOf(poly) {
  let axes = axesCache.get(poly);
  if (!axes) {
    axes = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (!len) continue;
      const ux = -(q[1] - p[1]) / len, uy = (q[0] - p[0]) / len;
      let lo = Infinity, hi = -Infinity;
      for (const [px, py] of poly) {
        const v = px * ux + py * uy;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      axes.push({ ux, uy, lo, hi });
    }
    axesCache.set(poly, axes);
  }
  return axes;
}
// The low and high ends of a solid along an axis, as it is placed: set by extentOn, so no array is made for each axis.
const ext = { lo: 0, hi: 0 };
function extentOn(s, ux, uy) {
  let lo = Infinity, hi = -Infinity;
  for (const [px, py] of s.poly) {
    const v = px * ux + py * uy;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const base = s.x * ux + s.y * uy;
  ext.lo = lo + base;
  ext.hi = hi + base;
}

// The smallest move of A that leaves it `gap` clear of B, as [dx, dy]; null when they are clear already. Separating
// axis test on the two convex shapes: the axis that needs the least move decides.
export function separation(A, B, gap) {
  let best = null, least = Infinity;
  for (let side = 0; side < 2; side++) {
    const P = side ? B : A, Q = side ? A : B;
    for (const { ux, uy, lo, hi } of axesOf(P.poly)) {
      const pBase = P.x * ux + P.y * uy;
      const p0 = lo + pBase, p1 = hi + pBase;
      extentOn(Q, ux, uy);
      const q0 = ext.lo, q1 = ext.hi;
      const a0 = side ? q0 : p0, a1 = side ? q1 : p1, b0 = side ? p0 : q0, b1 = side ? p1 : q1;
      const up = b1 + gap - a0; // move A along the axis by this to clear B on the far side
      const down = b0 - gap - a1; // or by this to clear it on the near side
      if (up <= 0 || down >= 0) return null;
      const t = up < -down ? up : down;
      if (Math.abs(t) < least) { least = Math.abs(t); best = [ux * t, uy * t]; }
    }
  }
  return best;
}
// Two solids clash when they share area. The boxes are tried first: for convex shapes the box test is exact, so it only saves work.
const clash = (A, B) => Math.hypot(A.x - B.x, A.y - B.y) < A.r + B.r && boxesMeet(A, B) && separation(A, B, 0) !== null;
// A solid's box relative to its anchor, worked out once per polygon: a moved solid keeps its polygon, so its box moves with it.
const relBoxes = new WeakMap();
function relBoxOf(s) {
  let b = relBoxes.get(s.poly);
  if (!b) {
    const xs = s.poly.map(([x]) => x), ys = s.poly.map(([, y]) => y);
    b = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    relBoxes.set(s.poly, b);
  }
  return b;
}
function boxesMeet(A, B) {
  const a = relBoxOf(A), b = relBoxOf(B);
  return A.x + a.x0 < B.x + b.x1 && B.x + b.x0 < A.x + a.x1 && A.y + a.y0 < B.y + b.y1 && B.y + b.y0 < A.y + a.y1;
}
// A solid's bounding box, to skip the separating-axis test for shapes that are far apart.
const boxOf = (s) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [px, py] of s.poly) { x0 = Math.min(x0, s.x + px); y0 = Math.min(y0, s.y + py); x1 = Math.max(x1, s.x + px); y1 = Math.max(y1, s.y + py); }
  return { x0, y0, x1, y1 };
};
const boxesOverlap = (A, B) => A.x0 < B.x1 && B.x0 < A.x1 && A.y0 < B.y1 && B.y0 < A.y1;

// The id of a cloud: its group's id, or the group's id and the subgroup's name joined by a slash.
export function blobIdOf(id) {
  const i = id.indexOf('/');
  return i < 0 ? { group: id, sub: null } : { group: id.slice(0, i), sub: id.slice(i + 1) };
}
const subgroupsOf = (members) => [...new Set(members.map((m) => m.subgroup).filter(Boolean))];
const rectAt = (n, p) => ({ x: p.x - n.width / 2, y: p.y - n.height / 2, width: n.width, height: n.height });
const centreOf = (list) => ({
  x: list.reduce((s, n) => s + n.x, 0) / list.length,
  y: list.reduce((s, n) => s + n.y, 0) / list.length,
});
// The board's pieces: each group's body, which holds all its bundles (a subgroup lies inside it), and each bundle with no group.
// Each piece: {id, kind ('body' | 'float'), group, sub, bundles, pad}.
export function piecesOf(nodes, groups) {
  const out = [];
  for (const g of groups) {
    const bundles = nodes.filter((n) => n.group === g.id);
    if (bundles.length) out.push({ id: g.id, kind: 'body', group: g.id, sub: null, bundles, pad: GROUP_PAD });
  }
  for (const n of nodes) if (n.group == null) out.push({ id: n.id, kind: 'float', group: null, sub: null, bundles: [n], pad: 0 });
  return out;
}

// The blobs that draw: each group's body, and each subgroup's cloud inside it.
export function blobGroups(nodes, groups) {
  const out = [];
  for (const g of groups) {
    const members = nodes.filter((n) => n.group === g.id);
    if (!members.length) continue;
    out.push({ id: g.id, title: g.title, group: g.id, parent: null, members, pad: GROUP_PAD });
    for (const s of subgroupsOf(members)) {
      out.push({ id: `${g.id}/${s}`, title: s.split('/').pop(), group: g.id, parent: g.id, members: members.filter((m) => m.subgroup === s), pad: SUB_PAD });
    }
  }
  return out;
}

// What each blob draws: its rects.
export function blobsFor(nodes, groups) {
  return blobGroups(nodes, groups).map((b) => ({
    id: b.id, title: b.title, group: b.group, parent: b.parent, rects: b.members.map(rectOf),
  }));
}

// Rectangle air for one cluster: two bundles closer than `gap` are pushed apart on the shallower axis, half each.
function airForce(gap) {
  let ns = [];
  const force = () => {
    for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
      const a = ns[i], b = ns[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const ox = (a.width + b.width) / 2 + gap - Math.abs(dx);
      const oy = (a.height + b.height) / 2 + gap - Math.abs(dy);
      if (ox <= 0 || oy <= 0) continue;
      if (ox < oy) {
        const s = ((dx < 0 || (dx === 0 && a.key > b.key) ? -1 : 1) * ox) / 2;
        a.x -= s; b.x += s;
      } else {
        const s = ((dy < 0 || (dy === 0 && a.key > b.key) ? -1 : 1) * oy) / 2;
        a.y -= s; b.y += s;
      }
    }
  };
  force.initialize = (list) => { ns = list; };
  return force;
}

// Rows: in a cluster of ROWS.min bundles or more, no more than ROWS.max may share a top or a left edge within ROWS.near px.
const ROWS = { min: 6, max: 3, near: 20 };
const NUDGE = 30; // px a cluster that lines up is shaken by
// The most bundles that share one top or left edge within ROWS.near px, counting each bundle itself.
function alignedWorst(list) {
  let worst = 0;
  for (const edge of [(s) => s.y - s.height / 2, (s) => s.x - s.width / 2]) {
    const at = list.map(edge);
    for (const v of at) worst = Math.max(worst, at.filter((w) => Math.abs(w - v) <= ROWS.near).length);
  }
  return worst;
}

// Job A, level 1: a repo's bundles settle as a loose cluster. Each bundle starts at a spot seeded by its id, so no two
// line up, and d3-force pulls linked bundles together. Leaves the bundles' x and y relative to the cluster's centre.
function* placeCluster(items, links) {
  const idx = new Set(items.map((it) => it.id));
  const sims = items.map((it, i) => {
    const r = seeded(it.id);
    const a = i * GOLDEN + r() * 0.5, rad = 120 * Math.sqrt(i + 1) + r() * 40;
    return { id: it.id, key: hash(it.id), x: Math.cos(a) * rad, y: Math.sin(a) * rad, width: it.width, height: it.height };
  });
  const pairs = links.filter((l) => idx.has(l.source) && idx.has(l.target)).map((l) => ({ source: l.source, target: l.target }));
  const air = airForce(GAP);
  const sim = d3.forceSimulation(sims).stop()
    .force('air', air)
    .force('link', d3.forceLink(pairs).id((d) => d.id).distance(GAP + 180))
    .force('x', d3.forceX(0).strength(0.03))
    .force('y', d3.forceY(0).strength(0.03));
  for (let t = 0; t < TICKS.cluster; t++) { sim.tick(); yield; }
  // Clears overlaps, a pass at a time, so no single frame carries a long run of them.
  const crowded = () => sims.some((a, i) => sims.some((b, j) => j > i && !clearBy(a, b, GAP - 1)));
  function* settle() {
    for (let t = 0; t < 400 && crowded(); t++) { air(); yield; }
  }
  yield* settle();
  // The person hates rows: a cluster of six or more may not line up, so a cluster that does is nudged, seeded by its
  // bundles, and cleared of overlaps again.
  const nudge = seeded(items.map((it) => it.id).sort().join());
  for (let tries = 0; tries < 80 && sims.length >= ROWS.min && alignedWorst(sims) > ROWS.max; tries++) {
    for (const s of sims) { s.x += (nudge() * 2 - 1) * NUDGE; s.y += (nudge() * 2 - 1) * NUDGE; }
    yield* settle();
  }
  const cx = sims.reduce((s, v) => s + v.x, 0) / sims.length, cy = sims.reduce((s, v) => s + v.y, 0) / sims.length;
  items.forEach((it, i) => { it.x = sims[i].x - cx; it.y = sims[i].y - cy; });
}

// Job A, levels 2 and 3: solid pieces are pushed apart with their outlines kept `gap` clear. Pieces that are linked
// are pulled together by the number of links between them, and all drift gently to the middle. A fixed piece stays.
function* pack(solids, pairs, gap, ticks) {
  const collide = (A, B) => {
    if (Math.hypot(B.x - A.x, B.y - A.y) >= A.r + B.r + gap) return;
    const v = separation(A, B, gap);
    if (!v) return;
    const wa = A.fixed ? 0 : 1, wb = B.fixed ? 0 : 1, tot = wa + wb;
    if (!tot) return;
    A.x += (v[0] * wa) / tot; A.y += (v[1] * wa) / tot;
    B.x -= (v[0] * wb) / tot; B.y -= (v[1] * wb) / tot;
  };
  // One pair at a time, yielding after each, so no slice runs long.
  function* passes(n) {
    for (let pass = 0; pass < n; pass++) for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
      collide(solids[i], solids[j]);
      yield;
    }
  }
  for (let t = 0; t < ticks; t++) {
    for (const p of pairs) {
      const A = solids[p.a], B = solids[p.b];
      const dx = B.x - A.x, dy = B.y - A.y, d = Math.hypot(dx, dy);
      const rest = A.r + B.r + gap;
      if (d <= rest || d === 0) continue;
      const wa = A.fixed ? 0 : 1, wb = B.fixed ? 0 : 1, tot = wa + wb;
      if (!tot) continue;
      const k = (Math.min(0.1, 0.03 * p.w) * (d - rest)) / d;
      A.x += (dx * k * wa) / tot; A.y += (dy * k * wa) / tot;
      B.x -= (dx * k * wb) / tot; B.y -= (dy * k * wb) / tot;
    }
    const mx = solids.reduce((s, v) => s + v.x, 0) / solids.length;
    const my = solids.reduce((s, v) => s + v.y, 0) / solids.length;
    for (const s of solids) if (!s.fixed) { s.x += (mx - s.x) * 0.02; s.y += (my - s.y) * 0.02; }
    yield* passes(2);
  }
  // The last word goes to the air: no two solids may end up closer than the gap.
  for (let t = 0; t < 200; t++) {
    let any = false;
    for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
      const A = solids[i], B = solids[j];
      if (Math.hypot(B.x - A.x, B.y - A.y) < A.r + B.r + gap && separation(A, B, gap)) any = true;
      yield;
    }
    if (!any) break;
    yield* passes(1);
  }
}

// A starting spot on a spiral, seeded by a key, so the start is the same every time.
function seededSpot(i, step, key) {
  const r = seeded(key);
  const a = i * GOLDEN + r() * 0.6;
  const rad = step * Math.sqrt(i + 1) * (0.9 + 0.2 * r());
  return { x: Math.cos(a) * rad, y: Math.sin(a) * rad };
}

const rectsOf = (items) => items.map((it) => ({ x: it.x - it.width / 2, y: it.y - it.height / 2, width: it.width, height: it.height }));
// The links between pieces, as {a, b, w} with piece indices and the number of links w. pairsOf holds the two keys of
// each link, and index maps each key to its piece's index.
const linksBetween = (pairsOf, index) => {
  const acc = new Map();
  for (const [ka, kb] of pairsOf) {
    const i = index.get(ka), j = index.get(kb);
    if (i === undefined || j === undefined || i === j) continue;
    const a = Math.min(i, j), b = Math.max(i, j), key = `${a}|${b}`;
    acc.set(key, { a, b, w: (acc.get(key)?.w ?? 0) + 1 });
  }
  return [...acc.values()];
};

// The next new bundle to place: bundles of a group in the order given, then the bundle with no group that has the most links
// to bundles already placed, ties by id, so the order the bundles came in does not matter.
export function takeNext(queue, placed, links) {
  const linked = (n) => links.filter((l) => (l.source === n.id && placed.has(l.target))
    || (l.target === n.id && placed.has(l.source))).length;
  queue.sort((a, b) => (a.group == null) - (b.group == null)
    || (a.group == null ? linked(b) - linked(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : 0));
  return queue.shift();
}

// Job A: the whole board, level by level. Yields between ticks, so the caller can stop at any frame.
function* placeBoard(list, links, groups, centre) {
  const items = list.map((n) => ({
    n, id: n.id, x: 0, y: 0, bx: 0, by: 0, width: n.width, height: n.height, group: n.group, sub: n.subgroup ?? '',
  }));
  const grouped = items.filter((it) => it.group != null); // bundles with no group float, placed last
  const clusterOf = new Map(); // item id -> its cluster's key, for the links between clusters
  const groupOf = new Map(items.map((it) => [it.id, it.group])); // item id -> its group
  const clusters = new Map();
  for (const it of grouped) {
    const key = `${it.group}\u0000${it.sub}`;
    clusters.set(key, [...(clusters.get(key) ?? []), it]);
  }
  for (const bundles of clusters.values()) yield* placeCluster(bundles, links);

  // Level 2: each group's clusters are solid pieces inside it.
  const byGroup = new Map();
  for (const it of grouped) byGroup.set(it.group, [...(byGroup.get(it.group) ?? []), it]);
  for (const [gid, gItems] of byGroup) {
    const subs = [...new Map(gItems.map((it) => [it.sub, []])).keys()];
    const lists = subs.map((s) => gItems.filter((it) => it.sub === s));
    const solids = lists.map((bundles) => solidOf(rectsOf(bundles), SUB_PAD));
    lists.forEach((bundles, k) => {
      bundles.forEach((it) => { it.bx = it.x - solids[k].x; it.by = it.y - solids[k].y; });
      const at = seededSpot(k, 320, `${gid}\u0000${subs[k]}`);
      solids[k].x = at.x; solids[k].y = at.y;
    });
    subs.forEach((s, k) => lists[k].forEach((it) => clusterOf.set(it.id, `${gid}\u0000${s}`)));
    const index = new Map(subs.map((s) => [`${gid}\u0000${s}`, subs.indexOf(s)]));
    const pairs = links.filter((l) => clusterOf.has(l.source) && clusterOf.has(l.target)
      && groupOf.get(l.source) === gid && groupOf.get(l.target) === gid)
      .map((l) => [clusterOf.get(l.source), clusterOf.get(l.target)]);
    const linked = linksBetween(pairs, index);
    if (solids.length > 1) yield* pack(solids, linked, BLOB_GAP, TICKS.bundles);
    lists.forEach((bundles, k) => bundles.forEach((it) => { it.x = solids[k].x + it.bx; it.y = solids[k].y + it.by; }));
  }

  // Level 3: the groups are solid pieces on the board, the centre group in the middle.
  const groupIds = [...byGroup.keys()];
  const gSolids = groupIds.map((gid) => {
    const bundles = byGroup.get(gid);
    const s = solidOf(rectsOf(bundles), GROUP_PAD);
    bundles.forEach((it) => { it.bx = it.x - s.x; it.by = it.y - s.y; });
    return s;
  });
  groupIds.forEach((gid, k) => {
    const at = gid === centre ? { x: 0, y: 0 } : seededSpot(k, 900, gid);
    gSolids[k].x = at.x; gSolids[k].y = at.y;
    gSolids[k].fixed = gid === centre;
  });
  const gIndex = new Map(groupIds.map((gid, k) => [gid, k]));
  const gPairs = [];
  for (const l of links) {
    const a = groupOf.get(l.source), b = groupOf.get(l.target);
    if (a && b && a !== b) gPairs.push([a, b]);
  }
  if (gSolids.length > 1) yield* pack(gSolids, linksBetween(gPairs, gIndex), BLOB_GAP, TICKS.groups);
  groupIds.forEach((gid, k) => byGroup.get(gid).forEach((it) => { it.x = gSolids[k].x + it.bx; it.y = gSolids[k].y + it.by; }));
  const settled = grouped.map((it) => {
    Object.assign(it.n, { x: it.x, y: it.y, pinned: false });
    return it.n;
  });
  // Bundles with no group float: each goes to the free spot nearest its linked bundles, after the groups. The clouds are
  // final now, so they are worked out once.
  const clouds = [...outlinesOf(settled, groups).values()];
  const floats = items.filter((it) => it.group == null);
  const placedIds = new Set(settled.map((n) => n.id));
  while (floats.length) {
    const it = takeNext(floats, placedIds, links);
    const spot = yield* floatSpot(it.n, settled, clouds, links);
    Object.assign(it.n, { x: spot.x, y: spot.y, pinned: false });
    settled.push(it.n);
    placedIds.add(it.id);
  }
}

// A bundle with no group floats: the free spot nearest the middle of its linked bundles,
// outside every cloud and clear of every bundle. With no linked bundle it goes to the right of the board. Yields every few spots, so a search is never long.
function* floatSpot(node, others, clouds, links) {
  const linked = others.filter((o) => links.some((l) => (l.source === node.id && l.target === o.id)
    || (l.target === node.id && l.source === o.id)));
  const anchor = linked.length ? centreOf(linked) : cornerRight(others);
  for (let i = 0; i < FAR; i++) {
    if (i % 16 === 15) yield;
    const spot = spiralAt(i, SPIRAL, anchor);
    const c = { ...node, ...spot };
    if (!others.every((o) => clearBy(c, o, PUSH_AIR))) continue;
    const rect = solidOf([rectOf(c)], 0);
    if (clouds.some((s) => clash(rect, s))) continue;
    return spot;
  }
  return cornerRight(others);
}

// The same search, run to the end: for a new bundle, which is placed in one go.
export function placeFloating(node, nodes, groups, links) {
  const others = nodes.filter((n) => n !== node);
  return drain(floatSpot(node, others, [...outlinesOf(others, groups).values()], links));
}
// Runs a search generator to its end and returns what it returned.
function drain(gen) {
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

// A free spot for a new bundle: the first spot on a spiral round its repo's cluster where it clears every other bundle and its
// outlines cross none. Past NEAR the spiral takes the nearest free spot, and the cloud grows to take it in.
export function placeNew(node, nodes, groups, links = []) {
  if (node.group == null) return placeFloating(node, nodes, groups, links);
  const others = nodes.filter((n) => n !== node);
  const repo = others.filter((n) => n.group === node.group && (n.subgroup ?? null) === (node.subgroup ?? null));
  const mates = repo.length ? repo : others.filter((n) => n.group === node.group);
  const anchor = mates.length ? centreOf(mates) : cornerRight(others);
  const solids = outlinesOf(others, groups);
  const freeAt = (spot) => {
    const c = { ...node, ...spot };
    return others.every((o) => clearBy(c, o, GAP)) ? c : null;
  };
  for (let i = 0; i < NEAR; i++) {
    const spot = spiralAt(i, SPIRAL, anchor);
    const c = freeAt(spot);
    if (c && outlinesFit(c, others, solids)) return { x: spot.x, y: spot.y };
  }
  for (let i = NEAR; i < FAR; i++) {
    const spot = spiralAt(i, SPIRAL, anchor);
    if (freeAt(spot)) return { x: spot.x, y: spot.y };
  }
  return cornerRight(others);
}

// The solid of every group's body on the board, for keeping outlines apart and for floats.
function outlinesOf(nodes, groups) {
  const groupSolids = new Map();
  for (const p of piecesOf(nodes, groups)) if (p.kind === 'body') groupSolids.set(p.group, solidOf(p.bundles.map(rectOf), GROUP_PAD));
  return groupSolids;
}

// True when the new bundle's own outline (its group's body, with the bundle in it) crosses none of the others, and inside its
// group the subgroup's outline spreads over no sibling's.
function outlinesFit(c, others, groupSolids) {
  const mates = others.filter((o) => o.group === c.group);
  const own = solidOf([...mates.map(rectOf), rectOf(c)], GROUP_PAD);
  if (c.subgroup != null) {
    const subOf = (s, extra = []) => solidOf([...mates.filter((m) => m.subgroup === s).map(rectOf), ...extra], SUB_PAD);
    const mine = subOf(c.subgroup, [rectOf(c)]);
    if (subgroupsOf(mates).some((s) => s !== c.subgroup && clash(mine, subOf(s)))) return false;
  }
  const shapes = [
    ...[...groupSolids].filter(([gid]) => gid !== c.group).map(([, s]) => s),
    ...others.filter((o) => o.group == null).map((o) => solidOf([rectOf(o)], 0)),
  ];
  return !shapes.some((s) => clash(own, s));
}

// Spots on the spiral round a point: the i-th is SPIRAL * sqrt(i) away, at the golden angle from the last.
function spiralAt(i, step, centre) {
  const r = step * Math.sqrt(i), a = i * GOLDEN;
  return { x: centre.x + Math.cos(a) * r, y: centre.y + Math.sin(a) * r };
}

// The right-hand side of everything placed so far, for a group with no bundles yet.
function cornerRight(list) {
  if (!list.length) return { x: 0, y: 0 };
  return {
    x: Math.max(...list.map((n) => n.x + n.width / 2)) + 320,
    y: Math.min(...list.map((n) => n.y)),
  };
}

// A body's parts, once its bundles are apart: each subgroup as a cloud of its own, and each bundle with no subgroup.
function partsOf(body) {
  return [
    ...subgroupsOf(body.bundles).map((s) => ({ bundles: body.bundles.filter((n) => n.subgroup === s), pad: SUB_PAD, group: body.group })),
    ...body.bundles.filter((n) => !n.subgroup).map((n) => ({ bundles: [n], pad: 0, group: body.group })),
  ];
}

// A subgroup's cards are settled among themselves, one at a time, so none overlaps another. Then a body's parts are placed
// against one another with the mixed air: a subgroup moves as a whole, and a loose card keeps BLOB_GAP from a subgroup's cloud.
// A body whose inside moved is changed as a whole, so it is checked against every cloud.
function settleInside(cloud) {
  const was = cloud.bundles.map((n) => [n.x, n.y]);
  for (const s of subgroupsOf(cloud.bundles)) placeInOrder(cloud.bundles.filter((n) => n.subgroup === s).map((n) => ({ bundles: [n], pad: 0 })));
  if (cloud.kind === 'body') placeInOrder(partsOf(cloud));
  if (cloud.bundles.some((n, i) => n.x !== was[i][0] || n.y !== was[i][1])) cloud.forced = true;
}

// A bundle that changed: new, moved to another group or subgroup, or a different size from when it was saved.
const changedOf = (p) => p.forced === true || p.bundles.some((n) => n.changed);

// A piece as it is drawn: its padding, and each bundle's place and size. Two pieces with the same key draw the same outline.
const outlineOf = (p) => `${p.pad}|${p.bundles.map((n) => [n.id, n.x, n.y, n.width, n.height].join()).sort().join(';')}`;

// The order a refresh places pieces in: pinned first, then the ones that changed, then a piece with a bundle that grew, then the
// ones lying on a grown bundle, then the rest, the tallest first, then by id. A piece lying on a grown bundle is placed before the
// rest, so it takes the nearest free spot while the pieces round it are still free: they then move only as far as they need.
function orderPieces(pieces) {
  const grown = pieces.flatMap((p) => p.bundles.filter((n) => n.grew));
  const keyed = pieces.map((p) => {
    const lies = grown.length > 0 && p.bundles.some((n) => grown.some((m) => m !== n && overlaps(m, n)));
    const grows = p.bundles.some((n) => n.grew);
    return {
      p,
      id: p.bundles.map((n) => n.id).sort()[0],
      rank: [p.fixed ? 0 : 1, p.bundles.some((n) => n.pinned) ? 0 : 1, changedOf(p) ? 0 : 1, grows ? 0 : lies ? 1 : 2, -Math.max(...p.bundles.map((n) => n.height))],
    };
  });
  return keyed.sort((x, y) => {
    for (let i = 0; i < x.rank.length; i++) if (x.rank[i] !== y.rank[i]) return x.rank[i] - y.rank[i];
    return x.id < y.id ? -1 : 1;
  }).map((k) => k.p);
}

// A cloud as it is drawn, grown by half of BLOB_GAP and by what its samples may miss of its curve, and taken as its convex
// hull: two such shapes apart keep BLOB_GAP between their drawn outlines. Its anchor is the mean centre of its bundles, as solidOf's is.
function drawnShape(rects, pad) {
  const cx = rects.reduce((s, r) => s + r.x + r.width / 2, 0) / rects.length;
  const cy = rects.reduce((s, r) => s + r.y + r.height / 2, 0) / rects.length;
  const inside = blobOutline(rects, pad + BLOB_GAP / 2).error(8);
  const outline = blobOutline(rects, pad + BLOB_GAP / 2 + inside);
  const poly = hull(outline.polygon(8)).map(([x, y]) => [x - cx, y - cy]);
  return { x: cx, y: cy, poly, r: Math.max(...poly.map(([x, y]) => Math.hypot(x, y))) };
}

// Whether two drawn clouds cross. Their 8-step polygons are tried first: further apart than both can be from their curves,
// the curves cannot cross. A closer pair is measured again with FINE px at most on each side, and that answer decides.
const FINE = 0.5;
// A cloud as that question sees it: its two polygons, each with its box and error, made when first asked for.
function drawnOutline(rects, pad) {
  let outline, coarse, fine;
  const at = (steps) => {
    const poly = outline.polygon(steps);
    const xs = poly.map(([x]) => x), ys = poly.map(([, y]) => y);
    return { poly, err: outline.error(steps), x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  };
  // The box the whole cloud lies in, from its cards alone, as blobs.js builds it: the cards' core corners, grown by the
  // largest corner radius and a scallop's depth.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, reach = 0;
  for (const r of rects) {
    const q = Math.min(r.width, r.height) / 2;
    reach = Math.max(reach, Math.SQRT2 * q);
    x0 = Math.min(x0, r.x + q); y0 = Math.min(y0, r.y + q);
    x1 = Math.max(x1, r.x + r.width - q); y1 = Math.max(y1, r.y + r.height - q);
  }
  const spread = reach + pad + SCALLOP;
  return {
    box: { x0: x0 - spread, y0: y0 - spread, x1: x1 + spread, y1: y1 + spread },
    coarse: () => coarse ??= at((outline = blobOutline(rects, pad), 8)),
    fine: () => fine ??= at(outline.stepsWithin(FINE)),
  };
}
// Whether two polygons come within their errors of each other, or one holds the other: no two clouds compared here nest.
function near(A, B) {
  const reach = A.err + B.err;
  const x0 = Math.max(A.x0, B.x0) - reach, x1 = Math.min(A.x1, B.x1) + reach;
  const y0 = Math.max(A.y0, B.y0) - reach, y1 = Math.min(A.y1, B.y1) + reach;
  if (x0 > x1 || y0 > y1) return false;
  // Two edges within reach both lie where the boxes, grown by it, overlap.
  const edges = (poly) => poly.map((p, i) => [p, poly[(i + 1) % poly.length]])
    .filter(([p, q]) => Math.max(p[0], q[0]) >= x0 && Math.min(p[0], q[0]) <= x1 && Math.max(p[1], q[1]) >= y0 && Math.min(p[1], q[1]) <= y1);
  const eb = edges(B.poly);
  return edges(A.poly).some(([p, q]) => eb.some(([r, s]) => segmentsWithin(p, q, r, s, reach)))
    || insidePolygon(A.poly[0], B.poly) || insidePolygon(B.poly[0], A.poly);
}
const cross = (a, b) => boxesOverlap(a.box, b.box) && near(a.coarse(), b.coarse()) && near(a.fine(), b.fine());
function segmentsWithin(p, q, r, s, reach) {
  if (Math.min(p[0], q[0]) > Math.max(r[0], s[0]) + reach || Math.min(r[0], s[0]) > Math.max(p[0], q[0]) + reach
    || Math.min(p[1], q[1]) > Math.max(r[1], s[1]) + reach || Math.min(r[1], s[1]) > Math.max(p[1], q[1]) + reach) return false;
  const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0) return true;
  const off = (v, a, b) => {
    const x = b[0] - a[0], y = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((v[0] - a[0]) * x + (v[1] - a[1]) * y) / (x * x + y * y || 1)));
    return Math.hypot(v[0] - a[0] - t * x, v[1] - a[1] - t * y);
  };
  return off(p, r, s) <= reach || off(q, r, s) <= reach || off(r, p, q) <= reach || off(s, p, q) <= reach;
}

// A bundle on its own, as a shape: its rectangle, with no blob room round it.
function rectShape(r) {
  const w = r.width / 2, h = r.height / 2;
  return { x: r.x + w, y: r.y + h, poly: [[-w, -h], [w, -h], [w, h], [-w, h]], r: Math.hypot(w, h) };
}

// A piece's shape as the drop and the refresh compare it: a cloud's drawn outline, or a float's solidOf (as placeInOrder
// makes it). Two shapes clash when clash() says so.
// A cloud's drawn shape is worked out from its cards relative to the first one, rounded to 1e-3 px, and then moved to where
// the cards are. So a cloud that is only moved has the same key, and the result never depends on what the cache holds.
const shapes = new Map();
const round3 = (v) => Math.round(v * 1000) / 1000;
function shapeOfRects(rects, pad) {
  if (!pad) return solidOf(rects, 0);
  // Sorted by their own places, so the anchor is the same whatever order the bundles came in (the rectangles have no ids here).
  const sorted = [...rects].sort((a, b) => a.x - b.x || a.y - b.y || a.width - b.width || a.height - b.height);
  const [o] = sorted;
  const rel = sorted.map((r) => ({ x: round3(r.x - o.x), y: round3(r.y - o.y), width: r.width, height: r.height }));
  const key = `${pad}|${rel.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join(';')}`;
  if (!shapes.has(key)) {
    if (shapes.size > 5000) shapes.clear(); // shortcut: a plain cap on the memory, not a least-used one
    shapes.set(key, drawnShape(rel, pad));
  }
  const s = shapes.get(key);
  return { ...s, x: s.x + o.x, y: s.y + o.y }; // a copy: pack moves a solid's x and y, which must not change the cache
}

// The nearest spiral offset `blocked` allows; past the spiral's reach, the offset right of all placed outlines.
function freeOffset(solid, blocked, placed) {
  for (let i = 0; i < FAR; i++) {
    const p = spiralAt(i, SPIRAL, solid);
    const dx = p.x - solid.x, dy = p.y - solid.y;
    if (!blocked(dx, dy)) return { dx, dy };
  }
  const right = Math.max(...placed.map((q) => boxOf(q.solid()).x1));
  return { dx: right + BLOB_GAP - boxOf(solid).x0, dy: 0 };
}

const once = (make) => {
  let made;
  return () => (made ??= make());
};
const movedSolid = (s, dx, dy) => ({ ...s, x: s.x + dx, y: s.y + dy });

// A piece's shape for crowding(): its drawn outline when it is a cloud, or its rectangle when it is a bare card.
const asShape = (s, pad) => ({ cloud: pad > 0, solid: s, rect: pad > 0 ? null : s });
// Two pieces that did not change stay, unless their cards overlap or their drawn clouds cross. A changed piece also keeps
// BLOB_GAP from the others, and a piece that has to move counts as changed for the pieces after it.
function placeInOrder(pieces) {
  const placed = [];
  for (const piece of orderPieces(pieces)) {
    const { bundles, pad } = piece;
    const rects = bundles.map(rectOf); // where the piece is now
    // A hull is made only when asked for: most pieces are only compared by their drawn outlines.
    const solid = once(() => (pad ? shapeOfRects(rects, pad) : rectShape(rects[0]))); // the same shape a drop placed it with
    const drawn = pad ? drawnOutline(rects, pad) : null; // only asked of pieces that did not move
    const bundleHit = (dx, dy, q) => bundles.some((n) => q.bundles.some((m) => overlaps({ ...n, x: n.x + dx, y: n.y + dy }, m)));
    // A loose card dropped inside a group's cloud was dropped into that group: any cloud of the group may cover it.
    const outlineHit = (dx, dy, q) => !(q.fixed && q.dropInto.has(piece.group)) && crowding(asShape(movedSolid(solid(), dx, dy), pad), q.shape());
    const stays = piece.fixed || (changedOf(piece)
      ? !placed.some((q) => bundleHit(0, 0, q) || outlineHit(0, 0, q))
      : !placed.some((q) => bundleHit(0, 0, q) || (q.changed ? outlineHit(0, 0, q) : drawn && q.drawn && cross(drawn, q.drawn))));
    const { dx, dy } = stays ? { dx: 0, dy: 0 } : freeOffset(solid(), (x, y) => placed.some((q) => bundleHit(x, y, q) || outlineHit(x, y, q)), placed);
    for (const n of bundles) { n.x += dx; n.y += dy; }
    placed.push({ solid: once(() => movedSolid(solid(), dx, dy)), shape: once(() => asShape(movedSolid(solid(), dx, dy), pad)), drawn, bundles, pad, changed: changedOf(piece) || !stays, fixed: piece.fixed === true, dropInto: piece.dropInto });
  }
}

// The group and subgroup a bundle is in, as one string.
export const homeOf = (n) => `${n.group ?? ''}/${n.subgroup ?? ''}`;

// What makes a board the same board: every bundle's id, group, subgroup and size, in any order.
export const signatureOf = (nodes) => JSON.stringify(nodes.map((n) => [n.id, n.group, n.subgroup ?? null, n.width, n.height]).sort());

// The record the page keeps for each bundle: [x, y, pinned, home, width, height].
export function savedOf(nodes) {
  return Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y, n.pinned, homeOf(n), n.width, n.height]]));
}

// Job C: a piece as placeAround compares it. `solid` is its outline's shape, used when either side is a cloud; two
// single bundles are compared as the bare rectangles (`rect`), with the bundles' own air. A loose bundle inside its group
// has no outline, so its solid is its rectangle too.
function shapeOf(bundles, at, pad, cloud, loose = false) {
  const rects = bundles.map((n) => rectAt(n, at.get(n)));
  const [r] = rects;
  const rect = cloud ? null : rectShape(r);
  return { bundles, cloud, rect, solid: loose || !pad ? rect : shapeOfRects(rects, pad), rects, pad };
}
// Clouds are compared by their drawn shapes, which already grow BLOB_GAP / 2 each, so two clouds touch at no gap. A bare card
// keeps PUSH_AIR from a card, and BLOB_GAP / 2 from a cloud's shape, which is BLOB_GAP from the cloud as it is drawn.
const facing = (a, b) => {
  if (a.cloud && b.cloud) return [a.solid, b.solid, 0];
  if (a.cloud || b.cloud) return [a.cloud ? a.solid : a.rect, b.cloud ? b.solid : b.rect, BLOB_GAP / 2];
  return [a.rect, b.rect, PUSH_AIR];
};
// Closer than the air the two keep from each other.
export const crowding = (a, b) => {
  const [A, B, gap] = facing(a, b);
  if (Math.hypot(A.x - B.x, A.y - B.y) >= A.r + B.r + gap) return false;
  // Boxes that are `gap` apart on one side are `gap` apart: the costlier separating-axis test is only needed for the rest.
  const p = relBoxOf(A), q = relBoxOf(B);
  if (A.x + p.x1 + gap <= B.x + q.x0 || B.x + q.x1 + gap <= A.x + p.x0 || A.y + p.y1 + gap <= B.y + q.y0 || B.y + q.y1 + gap <= A.y + p.y0) return false;
  return separation(A, B, gap) !== null;
};
const movedBy = (p, [dx, dy]) => {
  const move = (s) => s && { ...s, x: s.x + dx, y: s.y + dy };
  return { ...p, solid: move(p.solid), rect: move(p.rect), rects: p.rects?.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy })) };
};
// A piece's shape, as crowding and touching compare it: rectangles that make one cloud (pad > 0), or one bundle (pad 0).
export function pieceOf(rects, pad) {
  return { cloud: pad > 0, solid: shapeOfRects(rects, pad), rect: pad > 0 ? null : rectShape(rects[0]), rects, pad: pad || null };
}

// The moves of piece a that would leave it closer to b than their air, as strips [nx, ny, lo, hi]: the move v does so
// when lo < v.n < hi on every strip. These are the separating axes of the two shapes.
function wallOf(a, b) {
  const [A, B, gap] = facing(a, b);
  const strips = [];
  for (const P of [A, B]) P.poly.forEach((p, i) => {
    const q = P.poly[(i + 1) % P.poly.length];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (!len) return;
    const nx = -(q[1] - p[1]) / len, ny = (q[0] - p[0]) / len;
    const [a0, a1] = projectOn(A, nx, ny), [b0, b1] = projectOn(B, nx, ny);
    strips.push([nx, ny, b0 - gap - a1, b1 + gap - a0]);
  });
  return strips;
}

// The shortest move that is inside no wall, over WAYS directions: along each, past every wall it runs into.
// shortcut: every wall found searches all the directions again, so a drop into a crowd can pass 60 ms: 164 bundles in
// 100 subgroups took 89 to 126 ms, and a subgroup of 71 bundles dropped on 29 others of its own group up to 86 ms.
// Search only past the newest wall, or skip far pieces, if a board ever gets near such a crowd.
function wayOut(walls) {
  let best = Infinity, way = [0, 0];
  for (let k = 0; k < WAYS; k++) {
    const ux = Math.cos((2 * Math.PI * k) / WAYS), uy = Math.sin((2 * Math.PI * k) / WAYS);
    let t = 0;
    for (let again = true; again && t < best;) {
      again = false;
      for (const wall of walls) {
        let from = -Infinity, to = Infinity;
        for (const [nx, ny, lo, hi] of wall) {
          const d = ux * nx + uy * ny;
          if (Math.abs(d) < 1e-9) { if (lo >= 0 || hi <= 0) from = Infinity; continue; }
          from = Math.max(from, Math.min(lo / d, hi / d));
          to = Math.min(to, Math.max(lo / d, hi / d));
          if (from >= to) break;
        }
        if (from < t && t < to) { t = to + 1e-6; again = true; }
      }
    }
    if (t < best) { best = t; way = [ux * t, uy * t]; }
  }
  return way;
}

// Places each of `rest` once, nearest the held pieces first, and writes what moves into `at`. The held pieces never move.
// A piece stays exactly where it is unless it touches a held piece or one already moved; then it takes the shortest way
// to a place with air from every piece already placed. So it always ends, and what moved touches nothing.
// `free` are pieces that moved already (a linked bundle the drag pulled): they are placed like moved pieces, so they stay
// unless they crowd a piece already placed, and then the pieces they touch move.
function placeApart(helds, rest, at, free = []) {
  const gapTo = (p) => {
    const b = boxOf(p.solid);
    return Math.min(...helds.map((held) => {
      const h = boxOf(held.solid);
      return Math.hypot(Math.max(h.x0 - b.x1, b.x0 - h.x1, 0), Math.max(h.y0 - b.y1, b.y0 - h.y1, 0));
    }));
  };
  const off = (p) => Math.min(...helds.map((held) => Math.hypot(p.solid.x - held.solid.x, p.solid.y - held.solid.y)));
  const fixed = [...helds];
  let moved = [...helds, ...free];
  // The free pieces come first, so the pieces they touch move round them and not the other way about.
  const order = rest.map((q) => [free.includes(q) ? 0 : 1, gapTo(q), off(q), q]).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  for (const p of order.map((v) => v[3])) {
    // Crowding, not touching: touching ignores the air between two bundles, so a piece 3 px from a moved one would stay.
    if (!free.includes(p) && !moved.some((m) => crowding(p, m))) { fixed.push(p); continue; }
    moved = moved.filter((m) => m !== p);
    const walls = [], seen = new Set();
    let v = [0, 0], now = p;
    for (;;) {
      const hits = fixed.filter((f) => !seen.has(f) && crowding(now, f));
      if (!hits.length) break;
      for (const f of hits) { seen.add(f); walls.push(wallOf(p, f)); }
      v = wayOut(walls);
      now = movedBy(p, v);
    }
    fixed.push(now);
    moved.push(now);
    for (const n of p.bundles) at.set(n, { x: at.get(n).x + v[0], y: at.get(n).y + v[1] });
  }
}

// The bundles a dragged cloud holds: a group's body (all its bundles), or a subgroup's bundles.
function heldBy(nodes, id) {
  const { group, sub } = blobIdOf(id);
  return nodes.filter((n) => n.group === group && (sub == null || n.subgroup === sub));
}

// Where every bundle goes when the cloud `id` is dragged by `delta` from the places `starts`. It depends on nothing else: no
// time, no earlier frames. A subgroup dragged within its group's body first makes room for its siblings there; then the board
// makes room for the grown body. The same drag always ends the same.
export function placeAround(nodes, groups, starts, id, delta, held = heldBy(nodes, id), follow = []) {
  const { group, sub } = blobIdOf(id);
  const at = new Map(starts);
  for (const n of held) at.set(n, { x: starts.get(n).x + delta.x, y: starts.get(n).y + delta.y });
  if (sub != null) {
    const rest = nodes.filter((n) => n.group === group && n.subgroup !== sub);
    const inner = [
      ...subgroupsOf(rest).map((s) => shapeOf(rest.filter((n) => n.subgroup === s), at, SUB_PAD, true)),
      ...rest.filter((n) => n.subgroup == null).map((n) => shapeOf([n], at, 0, false, true)),
    ];
    placeApart([shapeOf(held, at, SUB_PAD, true)], inner, at);
  }
  placePieces(nodes, groups, at, held, follow);
  return { at };
}

// The board's pieces placed around the pieces that hold the bundles `held`, which stay where they are.
// `follow` are bundles the drag pulled: their pieces are placed as free pieces (see placeApart).
function placePieces(nodes, groups, at, held, follow = []) {
  const pieces = piecesOf(nodes, groups);
  if (pieces.length < 2) return; // with no other top-level piece, the held one has nothing to be compared with: its outline is not built
  const board = pieces.map((p) => shapeOf(p.bundles, at, p.pad, p.kind === 'body'));
  const tops = board.filter((p) => p.bundles.some((b) => held.includes(b)));
  const rest = board.filter((p) => !tops.includes(p));
  placeApart(tops, rest, at, rest.filter((p) => p.bundles.some((b) => follow.includes(b))));
}

// Where every bundle goes when bundle n is dragged to `target` from the places `starts`, and the bundles in `follow` are
// pulled along. Built like placeAround, and from the starts and the target only: n stays at the target, and in its subgroup
// (or its body) the others are placed apart round it; then the body's parts round n's part; then the board round the body.
function placeDrag(nodes, groups, starts, n, target, follow) {
  const at = new Map(starts);
  at.set(n, target);
  const dx = target.x - starts.get(n).x, dy = target.y - starts.get(n).y;
  // The pulled bundles once each, in id order: the same drop whatever order the links came in.
  const pulled = [...new Set(follow)].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // A pulled bundle takes its subgroup along, so the subgroup is not split; but in the held bundle's own subgroup only the
  // pulled bundle moves, and the others there are placed round it like any other card.
  for (const f of pulled) {
    const ownSub = f.group === n.group && f.subgroup != null && f.subgroup === n.subgroup;
    const members = f.subgroup == null || ownSub ? [f] : nodes.filter((m) => m.group === f.group && m.subgroup === f.subgroup);
    for (const m of members) if (m !== n) at.set(m, { x: starts.get(m).x + FOLLOW * dx, y: starts.get(m).y + FOLLOW * dy });
  }
  // A part is a subgroup's bundles, or a loose bundle alone. The held bundles of one body (n and the pulled ones) are solved
  // together, so the order they come in does not matter: their parts stay where they are, and the parts round them are placed
  // apart from them.
  const partOf = (m, body) => (m.subgroup == null ? [m] : body.filter((k) => k.subgroup === m.subgroup));
  const shapeOfPart = (P) => (P[0].subgroup == null ? shapeOf(P, at, 0, false, true) : shapeOf(P, at, SUB_PAD, true));
  const held = [n, ...pulled];
  for (const g of new Set(held.filter((h) => h.group != null).map((h) => h.group))) {
    const body = nodes.filter((m) => m.group === g);
    const heldHere = held.filter((h) => h.group === g);
    const parts = [];
    for (const h of heldHere) {
      if (!parts.some((Q) => Q.includes(h))) parts.push(partOf(h, body));
    }
    // Inside the held bundle's subgroup, the others are placed apart round it; a pulled one there is free, as below.
    const own = parts.find((P) => P.includes(n));
    if (own && own[0].subgroup != null) {
      const one = (m) => shapeOf([m], at, 0, false, true);
      const others = own.filter((m) => m !== n).map(one);
      placeApart([one(n)], others, at, others.filter((s) => pulled.includes(s.bundles[0])));
    }
    // The part that holds n stays; a part the drag pulled is free, so it is placed first and the rest move round it.
    const inner = body.filter((m) => !parts.flat().includes(m));
    const fixed = parts.filter((P) => P.includes(n)).map(shapeOfPart);
    const free = parts.filter((P) => !P.includes(n)).map(shapeOfPart);
    placeApart(fixed, [
      ...free,
      ...subgroupsOf(inner).map((s) => shapeOf(inner.filter((m) => m.subgroup === s), at, SUB_PAD, true)),
      ...inner.filter((m) => m.subgroup == null).map((m) => shapeOf([m], at, 0, false, true)),
    ], at, free);
  }
  placePieces(nodes, groups, at, [n], pulled);
  takeBackNeedless(nodes, groups, starts, at, n);
  return at;
}

// The board as the rollback and the drop's checks see it: every bundle as a card, and each body and subgroup as a cloud.
// A card's shape is its rectangle, a cloud's its drawn outline, so the same crowding() decides for placing and for taking back.
const shapeAt = (p, at) => shapeOf(p.bundles, at, p.pad, p.pad > 0, p.pad === 0);
function boardShapes(nodes, groups, at) {
  const out = [];
  const tops = piecesOf(nodes, groups).length; // a body's outline is only compared with other top-level pieces
  for (const g of groups) {
    const body = nodes.filter((m) => m.group === g.id);
    if (!body.length) continue;
    if (tops > 1) out.push({ bundles: body, pad: GROUP_PAD });
    for (const s of subgroupsOf(body)) out.push({ bundles: body.filter((m) => m.subgroup === s), pad: SUB_PAD });
  }
  for (const m of nodes) out.push({ bundles: [m], pad: 0 });
  for (const p of out) p.shape = shapeAt(p, at);
  return out;
}

// A cloud and what it holds (a body, its subgroups, its cards) are not checked against one another.
const within = (a, b) => (a.pad > 0 || b.pad > 0) && (a.bundles.every((m) => b.bundles.includes(m)) || b.bundles.every((m) => a.bundles.includes(m)));

// Whether the bundles `ids` touch another piece of the board: a card within PUSH_AIR of another card, or a cloud that holds
// one of them within the air of another piece. Only the pieces holding `ids` are checked; they are compared with every piece.
function touchesIn(shapes, ids) {
  return shapes.some((c) => c.bundles.some((b) => ids.includes(b))
    && shapes.some((o) => o !== c && !within(c, o) && crowding(c.shape, o.shape)));
}
export function touchesAt(nodes, groups, at, ids) {
  return touchesIn(boardShapes(nodes, groups, at), ids);
}

// The body a bundle moved with: its group, or the bundle itself when it has none. Bundles of one body that moved by one vector are
// one unit, and an ungrouped bundle is a unit of its own, so unrelated bundles that share a vector are not taken back together.
export const bodyKey = (m) => (m.group == null ? `card:${m.id}` : `body:${m.group}`);

// Each unit of bundles that moved by one vector (the soft pull's own move excepted) goes back to where it started, when that
// touches nothing. Only movement is taken away, so no overlap comes back.
function takeBackNeedless(nodes, groups, starts, at, n) {
  const shapes = boardShapes(nodes, groups, at);
  const shift = (m) => ({ x: at.get(m).x - starts.get(m).x, y: at.get(m).y - starts.get(m).y });
  const drop = shift(n);
  for (let again = true; again;) {
    again = false;
    const units = [];
    for (const m of nodes) {
      const v = shift(m);
      if (m === n || Math.hypot(v.x, v.y) < 0.5) continue;
      const u = units.find((x) => x.key === bodyKey(m) && Math.hypot(x.v.x - v.x, x.v.y - v.y) < 0.5);
      if (u) u.members.push(m); else units.push({ key: bodyKey(m), v, members: [m] });
    }
    for (const u of units) {
      if (Math.hypot(u.v.x - drop.x * FOLLOW, u.v.y - drop.y * FOLLOW) < 1) continue;
      const back = new Map(at);
      for (const m of u.members) back.set(m, starts.get(m));
      const holding = (p) => p.bundles.some((b) => u.members.includes(b));
      if (touchesIn(shapes.map((p) => (holding(p) ? { ...p, shape: shapeAt(p, back) } : p)), u.members)) continue;
      for (const m of u.members) at.set(m, starts.get(m));
      for (const p of shapes) if (holding(p)) p.shape = shapeAt(p, at);
      again = true;
    }
  }
}

// Job B: one bundle moved by hand. Every bundle's place is worked out from where the bundles were when the drag began and
// where the held bundle is now, never from the last frame: a bundle the held bundle has passed goes back. The held bundle is
// exact; the drawn bundles ease towards their places, and a drop sets them there at once.
// A cloud drag (holdBlob) works its places out the same way, with placeAround, and only its drawing eases after a drop.
export function createLayout({ onEnd = () => {}, reduced = false, centre = CENTRE_GROUP } = {}) {
  let nodes = [], links = [], groups = [], byId = new Map(), adj = new Map();
  let job = null; // the placement in progress: a generator
  let held = null, target = null, followers = [], pending = false;
  let starts = new Map(); // node -> {x, y} where it was when the drag began
  let goals = null; // node -> {x, y} where the drag puts it, worked out from the starts
  let easing = false; // some drawn bundle is still on its way to its goal
  let cloud = null; // a cloud drag: {id, bundles (held), starts, delta, pending}
  let sizes = new Map(); // each bundle's size at the last graph
  let piecesBefore = []; // the pieces as they were drawn before the last graph: a card dropped into one of them may lie in it still

  const neighbours = (n) => (adj.get(n.id) ?? []).map((id) => byId.get(id)).filter((m) => m && m !== n);

  // Works out the drop's places for the drag's pointer and starts easing towards them. Every frame of a drag shows what a
  // drop right there would give, so a release changes no places.
  function applyMove() {
    goals = placeDrag(nodes, groups, starts, held, target, followers);
    held.x = target.x; held.y = target.y;
    easing = true;
    pending = false;
  }

  // Moves every drawn bundle a step towards its goal. The held bundle is not eased. Stops once all are there.
  function ease(dt) {
    const k = reduced ? 1 : 1 - Math.exp(-dt / EASE_MS);
    let left = false;
    for (const n of nodes) {
      const g = goals.get(n);
      if (n === held || !g) continue;
      const dx = g.x - n.x, dy = g.y - n.y;
      if (k === 1 || (Math.abs(dx) < SNAP && Math.abs(dy) < SNAP)) { n.x = g.x; n.y = g.y; continue; }
      n.x += dx * k; n.y += dy * k;
      left = true;
    }
    easing = left;
  }

  // Sets every drawn bundle to its goal at once, and forgets the drag.
  function settleAtGoals() {
    if (goals) for (const n of nodes) if (n !== held && goals.get(n)) { n.x = goals.get(n).x; n.y = goals.get(n).y; }
    goals = null;
    easing = false;
  }
  // Sets every bundle back to where it was when the drag began, and forgets the drag.
  function backToStarts() {
    for (const [m, s0] of starts) { m.x = s0.x; m.y = s0.y; }
    goals = null;
    easing = false;
  }

  // Works out every bundle's place for the cloud drag and starts easing towards it. The held bundles are drawn at the
  // pointer already, and a subgroup that is now far from its group, or near it again, is drawn so at once.
  function applyCloud() {
    goals = placeAround(nodes, groups, cloud.starts, cloud.id, cloud.delta).at;
    easing = true;
    cloud.pending = false;
  }

  function finishJob() {
    job = null;
    onEnd();
  }

  const layout = {
    setGraph(nextNodes, nextLinks, nextGroups) {
      if (cloud) layout.cancelBlob(); // a refresh ends a cloud drag that has not been dropped: the bundles go back
      else if (!held) settleAtGoals(); // a drop whose drawing is still easing is where it was going
      job = null; // a placement still running is for the old graph
      // The clouds as they are drawn before this refresh: the old membership and sizes, and the places they have now.
      piecesBefore = piecesOf(nodes.map((n) => ({ ...n, ...sizes.get(n.id) })), groups);
      const drawnBefore = new Set(piecesBefore.map(outlineOf));
      nodes = nextNodes;
      links = nextLinks;
      groups = nextGroups;
      for (const n of nodes) {
        const was = sizes.get(n.id);
        n.grew = was !== undefined && (n.width > was.width || n.height > was.height); // bigger in a dimension: placed first (orderPieces)
        if (was && (was.width !== n.width || was.height !== n.height)) n.changed = true;
      }
      sizes = new Map(nodes.map((n) => [n.id, { width: n.width, height: n.height, group: n.group, subgroup: n.subgroup }]));
      // A cloud whose drawn outline differs from before the refresh is changed, whatever the reason: its bundles are placed again.
      for (const p of piecesOf(nodes, groups)) {
        if (p.kind === 'body' && !drawnBefore.has(outlineOf(p))) for (const n of p.bundles) n.changed = true;
      }
      byId = new Map(nodes.map((n) => [n.id, n]));
      adj = new Map();
      for (const l of links) {
        adj.set(l.source, [...(adj.get(l.source) ?? []), l.target]);
        adj.set(l.target, [...(adj.get(l.target) ?? []), l.source]);
      }
      if (held && !byId.has(held.id)) { backToStarts(); held = null; followers = []; pending = false; }
    },
    // Ends a drop's easing: every bundle is where it was going.
    settle: settleAtGoals,
    // Job A: place the bundles from nothing. Runs in slices from step(), and the bundles are not seen until it is done.
    placeAll(list = nodes) {
      job = placeBoard(list, links, groups, centre);
    },
    // Job A with the caller's own placing: a generator, run in slices from step() in the same way.
    run(next) {
      job = next;
    },
    // Job B: a drag starts. The bundle's direct links that are not dropped follow it. Every bundle's start is kept.
    hold(n) {
      if (job || cloud) return;
      settleAtGoals();
      held = n;
      target = { x: n.x, y: n.y };
      starts = snapOf(nodes);
      followers = neighbours(n).filter((m) => !m.pinned);
      pending = false;
    },
    move(n, x, y) {
      if (n !== held) return;
      target = { x, y };
      pending = x !== n.x || y !== n.y;
    },
    // The bundle stays exactly where it was dropped, and the places the drag worked out are final at once. Its cloud grows to
    // take it in, and what it lies on moves aside. Saved through onEnd.
    release(n) {
      if (n !== held) return;
      if (pending || !goals) applyMove(); // a press with no move still gets its drop
      // The goals already are the drop's places: the release only pins and saves them.
      if (reduced) settleAtGoals();
      n.pinned = true;
      held = null;
      followers = [];
      onEnd([n]); // what the person dragged: what the drop moved besides is placed automatically
    },
    // `same`: the board is as it was when last settled, so nothing moves, whatever the saved records say.
    separate({ same = false } = {}) {
      if (same) return;
      const pieces = piecesOf(nodes, groups).map((p) => (p.kind === 'float' && p.bundles[0].pinned && !changedOf(p) ? { ...p, fixed: true } : p));
      const fixed = pieces.filter((p) => p.fixed);
      if (fixed.length) {
        const clouds = piecesBefore.filter((p) => p.kind === 'body')
          .map((p) => ({ group: p.group, poly: blobPolygon(p.bundles.map(rectOf), p.pad) }));
        for (const p of fixed) p.dropInto = new Set(clouds.filter((c) => insidePolygon([p.bundles[0].x, p.bundles[0].y], c.poly)).map((c) => c.group));
      }
      for (const p of pieces) if (p.kind === 'body') settleInside(p);
      placeInOrder(pieces);
    },
    // A cancelled drag: every bundle goes back to where it was when the drag began, and nothing is dropped.
    cancel(n) {
      if (n !== held) return;
      backToStarts();
      held = null;
      followers = [];
      onEnd();
    },
    // A cloud is dragged: `id` is its blob id, a group's body or a subgroup. Nothing moves until
    // the pointer does.
    holdBlob(id) {
      if (job || held || cloud) return;
      settleAtGoals();
      const bundles = heldBy(nodes, id);
      if (!bundles.length) return;
      const starts = new Map(nodes.map((m) => [m, { x: m.x, y: m.y }]));
      cloud = { id, bundles, starts, delta: { x: 0, y: 0 }, pending: false };
    },
    // The pointer has moved the cloud this far from where the drag began (px, in the board's units). The held bundles are
    // drawn at the pointer now; the rest follows in the next frame.
    moveBlob(dx, dy) {
      if (!cloud) return;
      cloud.delta = { x: dx, y: dy };
      for (const n of cloud.bundles) {
        const s = cloud.starts.get(n);
        n.x = s.x + dx; n.y = s.y + dy;
      }
      cloud.pending = true;
    },
    // A drop: every place is final at once, and saved at once; only the drawing still eases there.
    releaseBlob() {
      if (!cloud) return;
      if (cloud.pending) applyCloud();
      const { bundles } = cloud;
      for (const n of bundles) n.pinned = true;
      cloud = null;
      onEnd(bundles);
    },
    // A cancelled cloud drag puts every bundle back where the drag began. Nothing was dropped, so nothing is changed.
    cancelBlob() {
      if (!cloud) return;
      for (const [m, s0] of cloud.starts) { m.x = s0.x; m.y = s0.y; }
      cloud = null;
      goals = null;
      easing = false;
      onEnd();
    },
    // A bundle where it will be saved: where the drawing is easing to, or where it is.
    placeOf(n) {
      const g = goals?.get(n);
      return g ? { ...n, x: g.x, y: g.y } : n;
    },
    // Does the layout's work for up to `budget` ms, and eases the drawn bundles `dt` ms on. Returns true when it did
    // any work.
    step(budget = STEP_MS, dt = FRAME_MS) {
      if (job) {
        const t0 = now();
        for (;;) {
          const r = job.next();
          if (r.done) { finishJob(); return true; }
          if (now() - t0 >= budget) return true;
        }
      }
      let did = false;
      if (cloud?.pending) { applyCloud(); did = true; }
      if (pending && held) { applyMove(); did = true; }
      if (easing) { ease(dt); did = true; }
      return did;
    },
    busy() {
      return job !== null || cloud?.pending === true || (held !== null && pending) || easing;
    },
  };
  return layout;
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
export function hintSpots(targets, size, { inset = 16, height = 30, gap = 8, avoid = { right: 0, top: 0 }, blocked = [], keep = [] } = {}) {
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
  // A hint over a bundle hides the bundle's title, so it slides along its edge to the nearest stretch with no bundle under it.
  // Hints are placed one after another, each clear of the hints placed before it (on any edge), with `gap` between.
  const findSpot = (side, w, x, y, obstacles) => {
    const vertical = side === 'left' || side === 'right';
    // Touching is not covering. The thousandth takes up the rounding of a place worked out from an edge.
    const hit = (p) => obstacles.some((b) => p.x + 0.001 < b.x + b.width && b.x + 0.001 < p.x + w
      && p.y + 0.001 < b.y + b.height && b.y + 0.001 < p.y + height);
    const end = vertical ? size.height - inset - height : size.width - inset - w;
    const at = vertical ? y : x;
    // The nearest free place is the one wanted, or against something's edge, or at an end of the screen's edge.
    const places = [at, inset, end, ...obstacles.flatMap((b) => (vertical ? [b.y - height, b.y + b.height] : [b.x - w, b.x + b.width]))];
    for (const v of places.filter((c) => c >= inset && c <= end).sort((a, b) => Math.abs(a - at) - Math.abs(b - at))) {
      const p = vertical ? { x, y: v } : { x: v, y };
      if (!hit(p)) return p;
    }
    return null;
  };
  const spots = new Map();
  const placed = [];
  const corner = { x: size.width - avoid.right, y: 0, width: avoid.right, height: avoid.top }; // the zoom buttons and minimap
  const fixed = [corner, ...keep]; // never covered, unlike blocked, which gives way when a hint has no other place
  for (const [side, list] of Object.entries(sides)) {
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
      const span = side === 'top' || side === 'bottom' ? size.width : size.height;
      const ceil = side === 'top' ? span - avoid.right - inset - h.len / 2 : span - inset - h.len / 2;
      h.at = Math.min(h.at, ceil);
      if (next) h.at = Math.min(h.at, next.at - (next.len + h.len) / 2 - gap);
      next = h;
    }
    for (const h of list) {
      const x = side === 'left' ? inset : side === 'right' ? size.width - inset - h.w : h.at - h.w / 2;
      const y = side === 'top' ? inset : side === 'bottom' ? size.height - inset - height : h.at - height / 2;
      // A hint covering a bundle is better than one covering a hint, so the bundles are cleared first, then only the hints.
      const p = findSpot(side, h.w, x, y, [...blocked, ...fixed, ...placed]) ?? findSpot(side, h.w, x, y, [...fixed, ...placed]);
      if (!p) continue; // no free place: the hint is left out
      placed.push({ x: p.x - gap, y: p.y - gap, width: h.w + 2 * gap, height: height + 2 * gap });
      spots.set(h.id, p);
    }
  }
  return spots;
}

// The place a stored view and bundle positions live. Saves under an older key are not read.
// {view, nodes: {bundleId: [x, y, pinned, "group/subgroup", width, height]}, builtAt: newest board saved,
// board: signatureOf the board last shown and settled}.
export function createPositionStore(storage, key = 'whatamievendoing.canvas.4') {
  const empty = () => ({ view: null, nodes: {} });
  // A record is [x, y, pinned, home, width, height], whole: every field of its kind, and a size above zero.
  const isRecord = (r) => Array.isArray(r) && r.length === 6 && Number.isFinite(r[0]) && Number.isFinite(r[1])
    && typeof r[2] === 'boolean' && typeof r[3] === 'string' && Number.isFinite(r[4]) && r[4] > 0 && Number.isFinite(r[5]) && r[5] > 0;
  return {
    load() {
      try {
        const saved = JSON.parse(storage.getItem(key)) ?? empty();
        return { ...saved, nodes: Object.fromEntries(Object.entries(saved.nodes ?? {}).filter(([, r]) => isRecord(r))) };
      } catch {
        return empty();
      }
    },
    save(state) {
      try {
        storage.setItem(key, JSON.stringify(state));
        return true;
      } catch {
        return false; // storage is full or blocked: the board works on, unsaved
      }
    },
  };
}
