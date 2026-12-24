// Bundle layout for the canvas, in two jobs. Job A places a board that has nothing saved, from the inside out: the
// bundles of one repo settle as a loose cluster (d3-force), each cluster's outline becomes a solid piece placed in
// its group, and the groups are placed last. It runs in slices, one per frame. Job B moves one bundle by hand with no
// simulation: the held bundle follows the pointer, its direct links follow softly, and bundles it really overlaps are
// pushed the shortest way. A drop is final, and an outline that would cross another is kept apart by a tether.
// Job C moves a whole cloud by hand (placeAround): every piece's place is worked out from the drag's start alone, and
// each is placed once. The board is made of pieces (piecesOf): a group's body, an away subgroup's cloud, a tethered
// bundle, a bundle with no group. Whatever draws, pushes, saves or is checked reads those pieces.
// New bundles go to the free space nearest their repo. Also the pure helpers the canvas and the tests share: blob
// membership, framing, edge hints and position storage.
// Nodes are plain objects {id, group, subgroup, width, height, x, y, pinned, tether}, one per bundle, with the bundle's
// id; x and y are centres.
// In the page d3 is the vendored global; under node --test it comes from the package.
import { blobOutline, blobPolygon, GROUP_PAD, hull, insidePolygon, SUB_PAD } from './blobs.js';

const d3 = globalThis.d3 ?? (await import('d3'));

export const GAP = 36; // air kept between bundles of a cluster, and the clearance a pushed bundle is left with
export const BLOB_GAP = 24; // air kept between two outlines
export const PUSH_AIR = 10; // air a pushed bundle is left with: enough that two bundles never touch, as little as possible
export const TETHER = 260; // a bundle dropped this far from the rest of its cloud leaves the cloud and hangs on an arm
export const INSETS = { top: 150, right: 210, bottom: 40, left: 40 }; // the controls sit at the top right
// A bundle's tether. NO_TETHER: the bundle is in its cloud (its group's body, or its away subgroup's cloud). GROUP_TETHER:
// the bundle is off its cloud, on one arm to the cloud it belongs to.
export const NO_TETHER = 0, GROUP_TETHER = 2;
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
// An away subgroup is kept off its group's body, on a cloud of its own. The set away holds the ids "group/sub".
const awayOf = (m, away) => m.subgroup != null && away.has(`${m.group}/${m.subgroup}`);
const rectAt = (n, p) => ({ x: p.x - n.width / 2, y: p.y - n.height / 2, width: n.width, height: n.height });
const centreOf = (list) => ({
  x: list.reduce((s, n) => s + n.x, 0) / list.length,
  y: list.reduce((s, n) => s + n.y, 0) / list.length,
});
// True when rect r is TETHER or more from the rects in `rest`, measured from their bounding box.
function farFrom(r, rest) {
  const x0 = Math.min(...rest.map((q) => q.x)), x1 = Math.max(...rest.map((q) => q.x + q.width));
  const y0 = Math.min(...rest.map((q) => q.y)), y1 = Math.max(...rest.map((q) => q.y + q.height));
  const dx = Math.max(x0 - (r.x + r.width), r.x - x1, 0), dy = Math.max(y0 - (r.y + r.height), r.y - y1, 0);
  return Math.hypot(dx, dy) > TETHER;
}

// The one rule for the pieces, run after every change: an away subgroup with no bundle in its cloud is no longer away;
// a group with bundles but no body has its nearest away cloud or tethered bundle made its body again. Moves no bundle.
export function settleBody(nodes, groups, away) {
  for (const g of groups) {
    const members = nodes.filter((n) => n.group === g.id);
    if (!members.length) continue;
    for (const s of subgroupsOf(members)) {
      if (away.has(`${g.id}/${s}`) && !members.some((m) => m.subgroup === s && m.tether === NO_TETHER)) away.delete(`${g.id}/${s}`);
    }
    if (members.some((m) => m.tether === NO_TETHER && !awayOf(m, away))) continue;
    const mid = centreOf(members);
    const options = [
      ...subgroupsOf(members).filter((s) => away.has(`${g.id}/${s}`)).map((s) => ({
        at: centreOf(members.filter((m) => m.subgroup === s)), make: () => away.delete(`${g.id}/${s}`),
      })),
      // A bundle made the body again brings its whole subgroup home, or it would still be off the body.
      ...members.filter((m) => m.tether !== NO_TETHER).map((m) => ({
        at: centreOf([m]), make: () => { m.tether = NO_TETHER; away.delete(`${g.id}/${m.subgroup}`); },
      })),
    ];
    if (!options.length) continue;
    const dist = (o) => Math.hypot(o.at.x - mid.x, o.at.y - mid.y);
    options.reduce((best, o) => (dist(o) < dist(best) ? o : best)).make();
  }
}

// The pieces the board is made of, worked out in this one place: whatever draws, pushes, saves or is checked reads them.
// A group's body is its bundles that are neither tethered nor in an away subgroup. An away subgroup is a cloud of its own,
// with one arm to its group's body. A tethered bundle is a piece of its own. A bundle with no group is a piece of its own.
// Each piece: {id, kind ('body' | 'away' | 'tethered' | 'float'), group, sub, bundles, pad}.
export function piecesOf(nodes, groups, away) {
  const out = [];
  for (const g of groups) {
    const members = nodes.filter((n) => n.group === g.id);
    const body = members.filter((m) => m.tether === NO_TETHER && !awayOf(m, away));
    if (body.length) out.push({ id: g.id, kind: 'body', group: g.id, sub: null, bundles: body, pad: GROUP_PAD });
    for (const s of subgroupsOf(members)) {
      const bundles = members.filter((m) => m.subgroup === s && m.tether === NO_TETHER);
      if (away.has(`${g.id}/${s}`) && bundles.length) out.push({ id: `${g.id}/${s}`, kind: 'away', group: g.id, sub: s, bundles, pad: SUB_PAD });
    }
    for (const m of members) if (m.tether !== NO_TETHER) out.push({ id: m.id, kind: 'tethered', group: g.id, sub: m.subgroup ?? null, bundles: [m], pad: 0 });
  }
  for (const n of nodes) if (n.group == null) out.push({ id: n.id, kind: 'float', group: null, sub: null, bundles: [n], pad: 0 });
  return out;
}

// The blobs that draw: each group's body, with its subgroups that are not away inside it; each away subgroup's cloud;
// and the arms. An away subgroup's arm leaves its group's body, a tethered bundle's leaves the cloud it belongs to.
export function blobGroups(nodes, groups, away = new Set()) {
  const out = [];
  const pieces = piecesOf(nodes, groups, away);
  for (const g of groups) {
    const body = pieces.find((p) => p.kind === 'body' && p.group === g.id);
    if (!body) continue;
    const blob = { id: g.id, title: g.title, group: g.id, parent: null, members: body.bundles, tethers: [], pad: GROUP_PAD };
    out.push(blob);
    const members = nodes.filter((n) => n.group === g.id);
    const clouds = new Map([[null, blob]]);
    for (const s of subgroupsOf(members)) {
      const id = `${g.id}/${s}`, title = s.split('/').pop();
      const cloud = pieces.find((p) => p.id === id && p.kind === 'away');
      if (cloud) {
        const r = unionOf(cloud.bundles.map(rectOf));
        blob.tethers.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height });
        const b = { id, title, group: g.id, parent: g.id, members: cloud.bundles, tethers: [], pad: SUB_PAD };
        clouds.set(s, b);
        out.push(b);
      } else {
        const inBody = members.filter((m) => m.subgroup === s && m.tether === NO_TETHER);
        if (inBody.length) out.push({ id, title, group: g.id, parent: g.id, members: inBody, tethers: [], pad: SUB_PAD });
      }
    }
    for (const p of pieces) {
      if (p.kind !== 'tethered' || p.group !== g.id) continue;
      const m = p.bundles[0];
      (clouds.get(awayOf(m, away) ? m.subgroup : null) ?? blob).tethers.push(m);
    }
  }
  return out;
}

// What each blob draws: its rects, and the rects of its arms.
export function blobsFor(nodes, groups, away = new Set()) {
  return blobGroups(nodes, groups, away).map((b) => ({
    id: b.id, title: b.title, group: b.group, parent: b.parent,
    rects: b.members.map(rectOf), tethers: b.tethers.map(rectOf),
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
function* placeBoard(list, links, groups) {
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
    const at = gid === CENTRE_GROUP ? { x: 0, y: 0 } : seededSpot(k, 900, gid);
    gSolids[k].x = at.x; gSolids[k].y = at.y;
    gSolids[k].fixed = gid === CENTRE_GROUP;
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
    Object.assign(it.n, { x: it.x, y: it.y, pinned: false, tether: NO_TETHER });
    return it.n;
  });
  // Bundles with no group float: each goes to the free spot nearest its linked bundles, after the groups. The clouds are
  // final now, so they are worked out once.
  const { groupSolids, subSolids } = outlinesOf(settled, groups, new Set());
  const clouds = [...groupSolids.values(), ...subSolids.map((s) => s.solid)];
  const floats = items.filter((it) => it.group == null);
  const placedIds = new Set(settled.map((n) => n.id));
  while (floats.length) {
    const it = takeNext(floats, placedIds, links);
    const spot = yield* floatSpot(it.n, settled, clouds, links);
    Object.assign(it.n, { x: spot.x, y: spot.y, pinned: false, tether: NO_TETHER });
    settled.push(it.n);
    placedIds.add(it.id);
  }
}

// A bundle with no group floats: the free spot nearest the middle of its linked bundles (or nearest `from`, when given),
// outside every cloud and clear of every bundle. With no linked bundle it goes to the right of the board. Yields every few spots, so a search is never long.
function* floatSpot(node, others, clouds, links, from = null) {
  const linked = others.filter((o) => links.some((l) => (l.source === node.id && l.target === o.id)
    || (l.target === node.id && l.source === o.id)));
  const anchor = from ?? (linked.length ? centreOf(linked) : cornerRight(others));
  for (let i = 0; i < FAR; i++) {
    if (i % 16 === 15) yield;
    const spot = spiralAt(i, SPIRAL, anchor);
    const c = { ...node, ...spot };
    if (!others.every((o) => clearBy(c, o, GAP))) continue;
    const rect = solidOf([rectOf(c)], 0);
    if (clouds.some((s) => clash(rect, s))) continue;
    return spot;
  }
  return cornerRight(others);
}

// The same search, run to the end: for a new bundle, which is placed in one go.
export function placeFloating(node, nodes, groups, links, away = new Set()) {
  const others = nodes.filter((n) => n !== node);
  const { groupSolids, subSolids } = outlinesOf(others, groups, away);
  return drain(floatSpot(node, others, [...groupSolids.values(), ...subSolids.map((s) => s.solid)], links));
}
// Runs a search generator to its end and returns what it returned.
function drain(gen) {
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

// A free spot for a new bundle: the first spot on a spiral round its repo's cluster where it clears every other
// bundle and its outlines cross none. Past NEAR the spiral goes further out, and the bundle is tethered.
export function placeNew(node, nodes, groups, links = [], away = new Set()) {
  if (node.group == null) return { ...placeFloating(node, nodes, groups, links, away), tether: NO_TETHER };
  const others = nodes.filter((n) => n !== node);
  const repo = others.filter((n) => n.group === node.group && (n.subgroup ?? null) === (node.subgroup ?? null) && n.tether === NO_TETHER);
  const mates = repo.length ? repo : others.filter((n) => n.group === node.group && n.tether === NO_TETHER);
  const anchor = mates.length ? centreOf(mates) : cornerRight(others);
  const solids = outlinesOf(others, groups, away);
  const freeAt = (spot) => {
    const c = { ...node, ...spot };
    return others.every((o) => clearBy(c, o, GAP)) ? c : null;
  };
  for (let i = 0; i < NEAR; i++) {
    const spot = spiralAt(i, SPIRAL, anchor);
    const c = freeAt(spot);
    if (c && outlinesFit(c, others, away, solids)) return { x: spot.x, y: spot.y, tether: NO_TETHER };
  }
  // A group with no bundle in its cloud has no cloud to hang a tether from, so its first bundle is never tethered.
  const tether = mates.length ? GROUP_TETHER : NO_TETHER;
  for (let i = NEAR; i < FAR; i++) {
    const spot = spiralAt(i, SPIRAL, anchor);
    if (freeAt(spot)) return { x: spot.x, y: spot.y, tether };
  }
  return { ...cornerRight(others), tether };
}

// The solids of every body and away cloud on the board, for keeping outlines apart and for floats.
function outlinesOf(nodes, groups, away) {
  const groupSolids = new Map(), subSolids = [];
  for (const p of piecesOf(nodes, groups, away)) {
    if (p.kind === 'body') groupSolids.set(p.group, solidOf(p.bundles.map(rectOf), GROUP_PAD));
    if (p.kind === 'away') subSolids.push({ key: `${p.group}\u0000${p.sub}`, group: p.group, solid: solidOf(p.bundles.map(rectOf), SUB_PAD) });
  }
  return { groupSolids, subSolids };
}

// True when the new bundle's own outline (its group's body, or its away subgroup's cloud, with the bundle in it) crosses none
// of the others, and the bundle is clear of every bundle with no group.
function outlinesFit(c, others, away, { groupSolids, subSolids }) {
  const inAway = awayOf(c, away);
  const mates = others.filter((o) => o.group === c.group && o.tether === NO_TETHER && (inAway ? o.subgroup === c.subgroup : !awayOf(o, away)));
  const own = solidOf([...mates.map(rectOf), rectOf(c)], inAway ? SUB_PAD : GROUP_PAD);
  // Inside its group's body, its subgroup's outline may not spread over a sibling's.
  if (!inAway && c.subgroup != null) {
    const subOf = (s, extra = []) => solidOf([...mates.filter((m) => m.subgroup === s).map(rectOf), ...extra], SUB_PAD);
    const mine = subOf(c.subgroup, [rectOf(c)]);
    if (subgroupsOf(mates).some((s) => s !== c.subgroup && clash(mine, subOf(s)))) return false;
  }
  const key = inAway ? `${c.group}\u0000${c.subgroup}` : null;
  const shapes = [
    ...[...groupSolids].filter(([gid]) => inAway || gid !== c.group).map(([, s]) => s),
    ...subSolids.filter((s) => s.key !== key).map((s) => s.solid),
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

// A cloud's bundles are settled one at a time, so none overlaps another. A body's parts are then placed, so no subgroup's
// cloud crosses a sibling. A body whose inside moved is changed as a whole, so it is checked against every cloud.
function settleInside(cloud) {
  const was = cloud.bundles.map((n) => [n.x, n.y]);
  placeInOrder(cloud.bundles.map((n) => ({ bundles: [n], pad: 0 })));
  if (cloud.kind === 'body') placeInOrder(partsOf(cloud), false);
  if (cloud.bundles.some((n, i) => n.x !== was[i][0] || n.y !== was[i][1])) cloud.forced = true;
}

// A bundle that changed: new, moved to another group or subgroup, or a different size from when it was saved.
const changedOf = (p) => p.forced === true || p.bundles.some((n) => n.changed);

// A piece as it is drawn: its padding, and each bundle's place and size. Two pieces with the same key draw the same outline.
const outlineOf = (p) => `${p.pad}|${p.bundles.map((n) => [n.id, n.x, n.y, n.width, n.height].join()).sort().join(';')}`;

// The order a refresh places pieces in: pinned first, then the ones that changed, then the tallest, then by id.
function orderPieces(pieces) {
  const rank = (p) => [p.fixed ? 0 : 1, p.bundles.some((n) => n.pinned) ? 0 : 1, changedOf(p) ? 0 : 1, -Math.max(...p.bundles.map((n) => n.height))];
  const id = (p) => p.bundles.map((n) => n.id).sort()[0];
  return [...pieces].sort((x, y) => {
    const [rx, ry] = [rank(x), rank(y)];
    return rx[0] - ry[0] || rx[1] - ry[1] || rx[2] - ry[2] || rx[3] - ry[3] || (id(x) < id(y) ? -1 : 1);
  });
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

// A piece's shape as placeInOrder compares it, so every check of drawn clouds uses the same one: a cloud's drawn outline, a
// bundle's rectangle, or a float's hull. Two shapes clash when clash() says so.
function shapeOfRects(rects, pad) {
  if (pad) return drawnShape(rects, pad);
  return rects.length === 1 ? rectShape(rects[0]) : solidOf(rects, 0);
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

// Two pieces that did not change stay, unless their cards overlap or their drawn clouds cross. A changed piece also keeps
// BLOB_GAP from the others, and a piece that has to move counts as changed for the pieces after it.
function placeInOrder(pieces, outlines = true) {
  const placed = [];
  for (const piece of orderPieces(pieces)) {
    const { bundles, pad } = piece;
    const rects = bundles.map(rectOf); // where the piece is now
    // A hull is made only when asked for: most pieces are only compared by their drawn outlines.
    const solid = once(() => (pad ? drawnShape(rects, pad) : piece.kind === 'float' ? solidOf(rects, 0) : rectShape(rects[0])));
    const drawn = pad ? drawnOutline(rects, pad) : null; // only asked of pieces that did not move
    const bundleHit = (dx, dy, q) => bundles.some((n) => q.bundles.some((m) => overlaps({ ...n, x: n.x + dx, y: n.y + dy }, m)));
    // A loose card dropped inside a group's cloud was dropped into that group: any cloud of the group may cover it.
    const outlineHit = (dx, dy, q) => !(q.fixed && piece.kind !== 'tethered' && q.dropInto.has(piece.group)) && (outlines || (pad && q.pad)) && clash(movedSolid(solid(), dx, dy), q.solid());
    const stays = piece.fixed || (changedOf(piece)
      ? !placed.some((q) => bundleHit(0, 0, q) || outlineHit(0, 0, q))
      : !placed.some((q) => bundleHit(0, 0, q) || (q.changed ? outlineHit(0, 0, q) : drawn && q.drawn && cross(drawn, q.drawn))));
    const { dx, dy } = stays ? { dx: 0, dy: 0 } : freeOffset(solid(), (x, y) => placed.some((q) => bundleHit(x, y, q) || outlineHit(x, y, q)), placed);
    for (const n of bundles) { n.x += dx; n.y += dy; }
    placed.push({ solid: once(() => movedSolid(solid(), dx, dy)), drawn, bundles, pad, changed: changedOf(piece) || !stays, fixed: piece.fixed === true, dropInto: piece.dropInto });
  }
}

// The group and subgroup a bundle is in, as one string.
export const homeOf = (n) => `${n.group ?? ''}/${n.subgroup ?? ''}`;

// What makes a board the same board: every bundle's id, group, subgroup and size, in any order.
export const signatureOf = (nodes) => JSON.stringify(nodes.map((n) => [n.id, n.group, n.subgroup ?? null, n.width, n.height]).sort());

// The record the page keeps for each bundle: [x, y, pinned, tether, home, width, height, away]. `away` says the bundle's
// subgroup is away, which is the one place an away subgroup is saved.
export function savedOf(nodes, away = new Set()) {
  return Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y, n.pinned, n.tether ?? NO_TETHER, homeOf(n), n.width, n.height, away.has(homeOf(n))]]));
}

// Job C: a piece as placeAround compares it. `solid` is its outline's shape, used when either side is a cloud; two
// single bundles are compared as the bare rectangles (`rect`), with the bundles' own air. A loose bundle inside its group
// has no outline, so its solid is its rectangle too.
function shapeOf(bundles, at, pad, cloud, loose = false) {
  const rects = bundles.map((n) => rectAt(n, at.get(n)));
  const [r] = rects;
  const w = r.width / 2, h = r.height / 2;
  const rect = cloud ? null : { x: r.x + w, y: r.y + h, poly: [[-w, -h], [w, -h], [w, h], [-w, h]], r: Math.hypot(w, h) };
  return { bundles, cloud, rect, solid: loose ? rect : solidOf(rects, pad), rects, pad };
}
const facing = (a, b) => (a.cloud || b.cloud ? [a.solid, b.solid, BLOB_GAP] : [a.rect, b.rect, PUSH_AIR]);
const touching = (a, b) => {
  const [A, B] = facing(a, b);
  return clash(A, B);
};
// Closer than the air the two keep from each other, or than `air` when given.
const crowding = (a, b, air = null) => {
  const [A, B, gap] = facing(a, b);
  const g = air ?? gap;
  return Math.hypot(A.x - B.x, A.y - B.y) < A.r + B.r + g && separation(A, B, g) !== null;
};
const movedBy = (p, [dx, dy]) => {
  const move = (s) => s && { ...s, x: s.x + dx, y: s.y + dy };
  return { ...p, solid: move(p.solid), rect: move(p.rect), rects: p.rects?.map((r) => ({ ...r, x: r.x + dx, y: r.y + dy })) };
};
// A cloud as touchesOf checks it: its shape, its rectangles and its pad (a float has none: it is its rectangle).
const cloudOf = (kind, group, bundles, pad) => ({
  kind, group, bundles, solid: shapeOfRects(bundles.map(rectOf), pad), rects: bundles.map(rectOf), pad: pad || null, cloud: pad > 0,
  rect: pad > 0 ? null : shapeOfRects(bundles.map(rectOf), 0),
});
// Two pieces cross by their drawn outlines when both are clouds (the check placeInOrder makes for pieces that did not change);
// otherwise they touch by their shapes.
const crossByOutline = (a, b) => (a.cloud && b.cloud && a.pad && b.pad
  ? cross(drawnOutline(a.rects, a.pad), drawnOutline(b.rects, b.pad)) : touching(a, b));

// The moves of piece a that would leave it closer to b than their air, as strips [nx, ny, lo, hi]: the move v does so
// when lo < v.n < hi on every strip. These are the separating axes of the two shapes.
function wallOf(a, b, air = null) {
  const [A, B, facingGap] = facing(a, b);
  const gap = air ?? facingGap;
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
function placeApart(helds, rest, at, free = [], air = null) {
  // With no air, a piece is in the way only where the drawn outlines cross, so a neighbour that is clear of it stays.
  const hit = (a, b) => (air === 0 ? crossByOutline(a, b) : crowding(a, b, air));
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
    if (!free.includes(p) && !moved.some((m) => (air === 0 ? crossByOutline(p, m) : touching(p, m)))) { fixed.push(p); continue; }
    moved = moved.filter((m) => m !== p);
    const walls = [], seen = new Set();
    let v = [0, 0], now = p;
    for (;;) {
      const hits = fixed.filter((f) => !seen.has(f) && hit(now, f));
      if (!hits.length) break;
      for (const f of hits) { seen.add(f); walls.push(wallOf(p, f, air)); }
      v = wayOut(walls);
      now = movedBy(p, v);
    }
    fixed.push(now);
    moved.push(now);
    for (const n of p.bundles) at.set(n, { x: at.get(n).x + v[0], y: at.get(n).y + v[1] });
  }
}

// The bundles a dragged cloud holds: a group's body, or a subgroup's bundles in its cloud.
function heldBy(nodes, away, id) {
  const { group, sub } = blobIdOf(id);
  return nodes.filter((n) => n.group === group && n.tether === NO_TETHER && (sub == null ? !awayOf(n, away) : n.subgroup === sub));
}

// Where every bundle goes when the cloud `id` is dragged by `delta` from the places `starts`, and which subgroups are
// away then. It depends on nothing else: no time, no earlier frames. Holding a subgroup that is near its group, first
// only that group's insides make room (its other subgroups and loose bundles), then the board does.
// Overlaps that were there before the drag stay, unless one of the two is held or moved.
// A held subgroup is away or joined right at TETHER, with no hysteresis: the same drag always ends the same.
// `held` is the bundles that move: the cloud's own by default, or a tethered bundle's, which is its own little cloud.
export function placeAround(nodes, groups, away, starts, id, delta, held = heldBy(nodes, away, id), follow = []) {
  const { group, sub } = blobIdOf(id);
  const at = new Map(starts);
  for (const n of held) at.set(n, { x: starts.get(n).x + delta.x, y: starts.get(n).y + delta.y });
  let now = away;
  if (sub != null) {
    const rest = nodes.filter((n) => n.group === group && n.tether === NO_TETHER && !awayOf(n, away) && n.subgroup !== sub);
    const rects = (bundles) => bundles.map((n) => rectAt(n, at.get(n)));
    now = new Set(away);
    // Far or near is measured from where the rest of the group started, so joining or leaving never feeds back.
    if (rest.length && farFrom(unionOf(rects(held)), rects(rest))) now.add(id);
    else {
      now.delete(id);
      const inner = [
        ...subgroupsOf(rest).map((s) => shapeOf(rest.filter((n) => n.subgroup === s), at, SUB_PAD, true)),
        ...rest.filter((n) => n.subgroup == null).map((n) => shapeOf([n], at, 0, false, true)),
      ];
      placeApart([shapeOf(held, at, SUB_PAD, true)], inner, at);
    }
  }
  placePieces(nodes, groups, now, at, held, follow);
  return { at, away: now };
}

// The board's pieces placed around the pieces that hold the bundles `held`, which stay where they are. A tethered bundle is
// drawn with its little cloud, so it is compared as one.
// `follow` are bundles the drag pulled: their pieces are placed as free pieces (see placeApart).
function placePieces(nodes, groups, away, at, held, follow = []) {
  const board = piecesOf(nodes, groups, away).map((p) => (p.kind === 'tethered'
    ? shapeOf(p.bundles, at, SUB_PAD, true)
    : shapeOf(p.bundles, at, p.pad, p.kind === 'body' || p.kind === 'away')));
  const tops = board.filter((p) => p.bundles.some((b) => held.includes(b)));
  const rest = board.filter((p) => !tops.includes(p));
  // A drop moves a neighbour only as far as it stops touching: the air the layout keeps is for a bundle placed by hand.
  placeApart(tops, rest, at, rest.filter((p) => p.bundles.some((b) => follow.includes(b))), 0);
}

// Job B: one bundle moved by hand. Every bundle's place is worked out from where the bundles were when the drag began and
// where the held bundle is now, never from the last frame: a bundle the held bundle has passed goes back. The held bundle is
// exact; the drawn bundles ease towards their places, and a drop sets them there at once.
// A cloud drag (holdBlob) works its places out the same way, with placeAround, and only its drawing eases after a drop.
export function createLayout({ onEnd = () => {}, reduced = false, away: awayIds = [] } = {}) {
  let nodes = [], links = [], groups = [], byId = new Map(), adj = new Map();
  let away = new Set(awayIds); // the away subgroups, as "group/sub"
  let job = null; // the placement in progress: a generator
  let baseClouds = null; // the clouds where the bundle drag starts: a float is outside all of them then
  let held = null, target = null, followers = [], moving = new Set(), pending = false;
  let starts = new Map(); // node -> {x, y} where it was when the drag began
  let goals = null; // node -> {x, y} where the drag puts it, worked out from the starts
  let easing = false; // some drawn bundle is still on its way to its goal
  let cloud = null; // a cloud drag: {id, bundles (held), starts, away (at the start), delta, pending}
  let sizes = new Map(); // each bundle's size at the last graph
  let piecesBefore = []; // the pieces as they were drawn before the last graph: a card dropped into one of them may lie in it still

  const neighbours = (n) => (adj.get(n.id) ?? []).map((id) => byId.get(id)).filter((m) => m && m !== n);

  // Pushes every bundle that overlaps a bundle in `queue` out of its way, the shortest way, until none overlaps. `fixed`
  // never moves. A pushed bundle keeps PUSH_AIR from the bundle that pushed it. Returns the bundles pushed.
  function resolve(queue, fixed, list) {
    const pushed = new Set();
    let guard = 0;
    while (queue.length && guard++ < 20000) {
      const m = queue.shift();
      for (const c of list) {
        if (c === m || !overlaps(m, c)) continue;
        const [pusher, pushee] = c === fixed ? [c, m] : [m, c];
        const dx = pushee.x - pusher.x, dy = pushee.y - pusher.y;
        const ox = (pusher.width + pushee.width) / 2 + PUSH_AIR - Math.abs(dx);
        const oy = (pusher.height + pushee.height) / 2 + PUSH_AIR - Math.abs(dy);
        if (ox <= oy) pushee.x += (dx < 0 ? -1 : 1) * ox;
        else pushee.y += (dy < 0 ? -1 : 1) * oy;
        pushed.add(pushee);
        queue.push(pushee);
      }
    }
    return pushed;
  }

  // The places for this drag, all from the starts: the held bundle at the pointer, its direct links at FOLLOW of the
  // held bundle's move since the start, then everything it now overlaps pushed out of the way.
  function solve() {
    const h = held, s0 = starts.get(h);
    const dx = target.x - s0.x, dy = target.y - s0.y;
    const shadows = nodes.map((n) => {
      const s = starts.get(n);
      return { n, x: s.x, y: s.y, width: n.width, height: n.height };
    });
    const at = new Map(shadows.map((s) => [s.n, s]));
    const hs = at.get(h);
    hs.x = target.x; hs.y = target.y;
    for (const f of followers) { at.get(f).x += FOLLOW * dx; at.get(f).y += FOLLOW * dy; }
    resolve([hs, ...followers.map((f) => at.get(f))], hs, shadows);
    floatsAside(shadows, hs);
    return shadows;
  }

  // A bundle with no group that the drag's cloud grows over moves out during the drag, the shortest way, as a solid: the
  // clouds are solid too. A bundle moved this way may overlap a bundle, so those are resolved again.
  function floatsAside(shadows, fixed) {
    const floats = shadows.filter((s) => s.n.group == null && s.n !== held);
    if (!floats.length) return;
    const rectBox = (s) => ({ x0: s.x - s.width / 2, y0: s.y - s.height / 2, x1: s.x + s.width / 2, y1: s.y + s.height / 2 });
    for (let pass = 0; pass < 4; pass++) { // shortcut: 4 passes move a bundle out of a cloud the drag grew over; upgrade if a float is left in a cloud during a drag
      // Only the groups with a bundle off its start are worked out again; the others keep their clouds from the start.
      const changed = new Set(shadows.filter((s) => s.n.group != null && (s.x !== starts.get(s.n).x || s.y !== starts.get(s.n).y)).map((s) => s.n.group));
      // A cloud lies within a bundle's reach of its group's bundles: a group with no float near its bundles covers none.
      const near = new Set([...changed].filter((g) => {
        const bs = shadows.filter((s) => s.n.group === g).map(rectBox);
        const box = { x0: Math.min(...bs.map((b) => b.x0)) - 200, y0: Math.min(...bs.map((b) => b.y0)) - 200, x1: Math.max(...bs.map((b) => b.x1)) + 200, y1: Math.max(...bs.map((b) => b.y1)) + 200 };
        return floats.some((f) => boxesOverlap(box, rectBox(f)));
      }));
      const moved = shadows.filter((s) => near.has(s.n.group)).map((s) => ({ ...s.n, x: s.x, y: s.y }));
      const nowClouds = outlinesOf(moved, groups, away);
      const changedNow = [...nowClouds.groupSolids.values(), ...nowClouds.subSolids.map((c) => c.solid)];
      const clouds = [
        ...[...baseClouds.groupSolids].filter(([g]) => !changed.has(g)).map(([, solid]) => solid),
        ...baseClouds.subSolids.filter((s) => !changed.has(s.group)).map((s) => s.solid),
        ...changedNow,
      ];
      const pushed = [];
      for (const s of shadows) {
        if (s.n.group != null || s.n === held) continue;
        const bundle = solidOf([rectOf({ x: s.x, y: s.y, width: s.width, height: s.height })], 0);
        // A float still at its start was outside every cloud then, so only the clouds that changed can cover it.
        const unmoved = s.x === starts.get(s.n).x && s.y === starts.get(s.n).y;
        // Only a bundle the cloud actually covers moves; it then clears the cloud by the air the bundles keep.
        let v = null;
        const cb = boxOf(bundle);
        for (const cl of unmoved ? changedNow : clouds) {
          if (!boxesOverlap(cb, boxOf(cl)) || !separation(bundle, cl, 0)) continue;
          v = separation(bundle, cl, PUSH_AIR);
          break;
        }
        if (!v) continue;
        s.x += v[0];
        s.y += v[1];
        pushed.push(s);
      }
      if (!pushed.length) return;
      resolve(pushed, fixed, shadows);
    }
  }

  // Works out the drag's places and starts easing towards them. Only the bundles that end away from their start move.
  function applyMove() {
    goals = new Map();
    moving = new Set();
    for (const s of solve()) {
      goals.set(s.n, { x: s.x, y: s.y });
      const s0 = starts.get(s.n);
      if (s.x !== s0.x || s.y !== s0.y || s.n === held) moving.add(s.n);
    }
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

  // A bundle is far when it sits TETHER or more from the rest of its cloud: its group's body, or its away subgroup's cloud.
  // A bundle is clear of its own cloud when its little cloud touches neither its group's body (or its away subgroup's cloud).
  // Only a bundle clear of its own cloud is tethered; one that is not belongs to that cloud, whose outline grows round it.
  function clearOfOwn(m) {
    const inAway = awayOf(m, away);
    const own = nodes.filter((k) => k !== m && k.group === m.group && k.tether === NO_TETHER
      && (inAway ? awayOf(k, away) && k.subgroup === m.subgroup : !awayOf(k, away)));
    return own.length === 0 || !clash(shapeOfRects([rectOf(m)], SUB_PAD), shapeOfRects(own.map(rectOf), inAway ? SUB_PAD : GROUP_PAD));
  }
  function farFromCloud(n) {
    const rest = nodes.filter((m) => m !== n && m.group === n.group && m.tether === NO_TETHER
      && awayOf(m, away) === awayOf(n, away) && (!awayOf(n, away) || m.subgroup === n.subgroup));
    return rest.length > 0 && farFrom(rectOf(n), rest.map(rectOf));
  }

  // What a dropped bundle does to the rest: clouds that would cross are tethered, then the dropped bundle's piece stays
  // where it was put and the pieces it touches move aside, as a cloud drag places them. A dropped bundle with no group,
  // or a cloud it lies in, keeps its place; a bundle with no group that a cloud now covers moves out.
  // `pulled` are the bundles the drag pulled along: they keep their places, and their clouds are cleared like any other.
  // Order: the bodies the drop touches are settled inside first, the dropped bundle's and the pulled bundles' parts held,
  // so sibling subgroups and loose bundles make room. Then the pieces outside are placed round the bodies as they now
  // are, the dropped one held. Nothing is settled after that.
  function settleDrop(n, pulled) {
    moving.add(n);
    // A bundle alone in its cloud is never pushed bundle by bundle: its piece is placed whole.
    if (!loneCloudOf(n)) {
      const before = new Map(nodes.map((m) => [m, { x: m.x, y: m.y }]));
      const pushed = resolve([n], n, nodes);
      for (const p of pushed) moving.add(p);
      // A subgroup that resolve pushed moves as a whole: the others in it move by the first pushed bundle's push.
      const done = new Set();
      for (const p of pushed) {
        const key = p.subgroup == null ? null : `${p.group}/${p.subgroup}`;
        if (!key || done.has(key)) continue;
        done.add(key);
        const v = [p.x - before.get(p).x, p.y - before.get(p).y];
        for (const m of nodes) if (m !== n && m !== p && m.group === p.group && m.subgroup === p.subgroup) { m.x = before.get(m).x + v[0]; m.y = before.get(m).y + v[1]; }
      }
    }
    const tethered = settleTethers(n);
    settleBody(nodes, groups, away);
    // A lone away subgroup dropped near its group's body joins it again, as a cloud drag does.
    if (n.group != null && n.tether === NO_TETHER && awayOf(n, away) && loneCloudOf(n)) {
      const rest = nodes.filter((m) => m.group === n.group && m.tether === NO_TETHER && !awayOf(m, away));
      if (rest.length && !farFrom(rectOf(n), rest.map(rectOf))) away.delete(`${n.group}/${n.subgroup}`);
    }
    const fixed = [n, ...pulled];
    // Every body in which anything moved since the drag began (the drag's own pushes, resolve's, the pull's), so a tethered drop
    // still settles the body it pushed.
    const shifted = nodes.filter((m) => m.x !== starts.get(m).x || m.y !== starts.get(m).y);
    const bodies = new Set([...fixed, ...moving, ...shifted].filter((m) => m.group != null && m.tether === NO_TETHER && !awayOf(m, away)).map((m) => m.group));
    // Only the dropped bundle is held inside its body: a pulled bundle stays where the pull put it unless it overlaps.
    for (const g of bodies) settleBodyInside(g, [n]);
    // An away subgroup the drop or the pull reached: its bundles settle apart too.
    const seen = new Set();
    for (const m of fixed) {
      if (m.group == null || m.tether !== NO_TETHER || !awayOf(m, away) || seen.has(m)) continue;
      const cloud = nodes.filter((k) => k.group === m.group && k.subgroup === m.subgroup && k.tether === NO_TETHER);
      for (const k of cloud) seen.add(k);
      settleApart(cloud, [n]);
    }
    if (n.group != null) placeOutside(n, [], pulled);
    // A bundle with no group leaves each body the drop or the pull reached to be placed round it, as a held body.
    else for (const g of bodies) placeOutside(nodes.find((m) => m.group === g && m.tether === NO_TETHER && !awayOf(m, away)), [n], pulled);
    for (const m of tethered) if (m !== n) placeOutside(m, [n], pulled);
    settleBody(nodes, groups, away);
    floatsOut(n);
    takeBackNeedless(n);
    moving = new Set();
  }

  // A subgroup the drag pushed apart is gathered: its bundles go back to where the drag began, or, when the soft pull moved one
  // of them, they move with that pulled bundle. The dropped bundle is never moved here, so the drop settles the subgroup whole.
  function gatherSubgroups(n, pulled) {
    const subs = new Map();
    for (const m of nodes) {
      if (m.group == null || m.subgroup == null) continue;
      const key = `${m.group}/${m.subgroup}`;
      subs.set(key, [...(subs.get(key) ?? []), m]);
    }
    for (const members of subs.values()) {
      const vs = members.filter((m) => m !== n).map((m) => [m.x - starts.get(m).x, m.y - starts.get(m).y]);
      if (vs.every((v) => Math.hypot(v[0] - vs[0][0], v[1] - vs[0][1]) < 0.5)) continue;
      const pull = members.find((m) => pulled.includes(m));
      const by = pull ? [pull.x - starts.get(pull).x, pull.y - starts.get(pull).y] : [0, 0];
      for (const m of members) if (m !== n && !pulled.includes(m)) { m.x = starts.get(m).x + by[0]; m.y = starts.get(m).y + by[1]; }
    }
  }

  // Last step of a drop: each unit of bundles the drop moved (those that moved by one vector) goes back to where it was before
  // the drag, if that touches nothing now. Only movement is taken away, so no overlap comes back. The soft pull's move stays.
  function takeBackNeedless(n) {
    const drop = { x: n.x - starts.get(n).x, y: n.y - starts.get(n).y };
    for (let again = true; again;) {
      again = false;
      const units = [];
      for (const m of nodes) {
        const dx = m.x - starts.get(m).x, dy = m.y - starts.get(m).y;
        if (m === n || Math.hypot(dx, dy) < 0.5) continue;
        const u = units.find((x) => Math.hypot(x.dx - dx, x.dy - dy) < 0.5);
        if (u) u.members.push(m); else units.push({ dx, dy, members: [m] });
      }
      for (const u of units) {
        if (Math.hypot(u.dx - drop.x * FOLLOW, u.dy - drop.y * FOLLOW) < 1) continue;
        const now = u.members.map((m) => [m, m.x, m.y]);
        for (const m of u.members) { m.x = starts.get(m).x; m.y = starts.get(m).y; }
        if (touchesOf(u.members)) for (const [m, x, y] of now) { m.x = x; m.y = y; } else again = true;
      }
    }
  }

  // Whether the bundles `ids` touch now: a card overlapping one of them, or a cloud holding one of them within the air of another
  // cloud (a body's outline and its own subgroups' excepted).
  function touchesOf(ids) {
    if (nodes.some((a) => ids.includes(a) && nodes.some((b) => b !== a && overlaps(a, b)))) return true;
    const clouds = cloudsNow();
    const nested = (c, o) => c.group === o.group && ((c.kind === 'body' && o.kind === 'sub') || (c.kind === 'sub' && o.kind === 'body'));
    return clouds.some((c) => c.bundles.some((b) => ids.includes(b))
      && clouds.some((o) => o !== c && !nested(c, o) && crossByOutline(c, o)));
  }

  // The clouds of the board as drawn, each with its bundles and its solid: bodies, subgroups, away subgroups, little clouds, cards.
  function cloudsNow() {
    const out = piecesOf(nodes, groups, away).map((p) => cloudOf(p.kind, p.group, p.bundles, p.kind === 'body' ? GROUP_PAD : p.kind === 'float' ? 0 : SUB_PAD));
    for (const g of groups) {
      const body = nodes.filter((m) => m.group === g.id && m.tether === NO_TETHER && !awayOf(m, away));
      for (const s of subgroupsOf(body)) {
        const inSub = body.filter((m) => m.subgroup === s);
        out.push(cloudOf('sub', g.id, inSub, SUB_PAD));
      }
    }
    return out;
  }

  // A body settled inside: its parts (each subgroup, each loose bundle) are placed so none crosses or covers a sibling. The
  // parts holding a `fixed` bundle stay where they are. Only the body's own parts move.
  function settleBodyInside(group, fixed) {
    const bundles = nodes.filter((m) => m.group === group && m.tether === NO_TETHER && !awayOf(m, away));
    // Only loose bundles and the dropped bundle's own subgroup step aside one by one; a neighbour's subgroup moves as a part below.
    settleApart(bundles.filter((b) => b.subgroup == null || fixed.some((f) => f.group === b.group && f.subgroup === b.subgroup)), fixed);
    const parts = partsOf({ bundles, group }).map((p) => ({
      ...p, forced: true, fixed: p.bundles.some((b) => fixed.includes(b)), dropInto: new Set(),
    }));
    placeInOrder(parts, false);
  }

  // The bundles of one cloud, each settled apart from the others; those in `fixed` stay where they are.
  function settleApart(bundles, fixed) {
    placeInOrder(bundles.map((b) => ({ bundles: [b], pad: 0, forced: true, fixed: fixed.includes(b), dropInto: new Set() })), false);
  }

  // Places the pieces round bundle m, which stays where it is; the bundles in `also` stay too, and `pulled` are free.
  function placeOutside(m, also, pulled) {
    const here = new Map(nodes.map((b) => [b, { x: b.x, y: b.y }]));
    placePieces(nodes, groups, away, here, [m, ...also], pulled);
    for (const [b, p] of here) { b.x = p.x; b.y = p.y; }
  }

  // The cloud a bundle is alone in, as placeAround holds it: its id, and the bundles it holds when they are not the id's
  // own. Null when it shares its cloud with another bundle: then tethering settles any clash.
  function loneCloudOf(m) {
    if (m.tether !== NO_TETHER) return { id: m.group, held: [m] };
    const inSub = (k) => k.group === m.group && k.tether === NO_TETHER && k.subgroup === m.subgroup;
    if (awayOf(m, away)) return nodes.filter(inSub).length === 1 ? { id: `${m.group}/${m.subgroup}` } : null;
    if (nodes.filter((k) => k.group === m.group && k.tether === NO_TETHER && !awayOf(k, away)).length === 1) return { id: m.group };
    if (m.subgroup != null && nodes.filter((k) => inSub(k) && !awayOf(k, away)).length === 1) return { id: `${m.group}/${m.subgroup}` };
    return null;
  }
  // After a drop, two clouds of two or more bundles may not cross. The first clash is settled by tethering one bundle of
  // the clouds that moved, the dropped bundle first: the tether goes on the bundle, so nothing else has to move. Repeats
  // until no clouds clash, or no moved bundle is left to tether. Returns the bundles tethered. A cloud of one bundle is
  // never tethered: placeOutside moves what touches it instead.
  function settleTethers(dropped) {
    const tethered = [];
    for (let guard = 0; guard < 500; guard++) {
      const pair = firstClash(cloudsOnBoard());
      if (!pair) return tethered;
      const ids = pair.map((c) => c.id);
      const cands = [...moving].filter((m) => m.tether === NO_TETHER && m.group != null && clearOfOwn(m)
        && (ids.includes(m.group) || (m.subgroup != null && ids.includes(`${m.group}/${m.subgroup}`))));
      if (!cands.length) return tethered;
      const pick = cands.includes(dropped) ? dropped : cands[cands.length - 1];
      pick.tether = GROUP_TETHER;
      tethered.push(pick);
    }
    return tethered;
  }
  // The clouds that may cross: each body and away cloud of two or more bundles, and the subgroups drawn inside a body
  // (they may not cross their siblings). A subgroup inside its own body nests in it, so that pair is not checked.
  function cloudsOnBoard() {
    const out = [];
    for (const p of piecesOf(nodes, groups, away)) {
      if ((p.kind === 'body' || p.kind === 'away') && p.bundles.length > 1) {
        out.push({ id: p.id, group: p.group, inBody: false, bundles: p.bundles, solid: shapeOfRects(p.bundles.map(rectOf), p.pad) });
      }
    }
    for (const g of groups) {
      for (const s of subgroupsOf(nodes.filter((n) => n.group === g.id))) {
        const bundles = nodes.filter((n) => n.group === g.id && n.subgroup === s && n.tether === NO_TETHER);
        if (!away.has(`${g.id}/${s}`) && bundles.length > 1) out.push({ id: `${g.id}/${s}`, group: g.id, inBody: true, bundles, solid: solidOf(bundles.map(rectOf), SUB_PAD) });
      }
    }
    return out;
  }
  // After a drop, a bundle with no group that a cloud now covers moves to the free spot nearest its links, as it does at
  // placement. The dropped bundle stays where it was put.
  function floatsOut(dropped) {
    const { groupSolids, subSolids } = outlinesOf(nodes, groups, away);
    const clouds = [...groupSolids.values(), ...subSolids.map((s) => s.solid)];
    for (const f of nodes) {
      if (f.group != null || f === dropped || !clouds.some((s) => clash(solidOf([rectOf(f)], 0), s))) continue;
      const spot = drain(floatSpot(f, nodes.filter((m) => m !== f), clouds, links, { x: f.x, y: f.y })); // the shortest way out of the cloud
      f.x = spot.x;
      f.y = spot.y;
    }
  }
  // The first two clouds that clash, or null.
  function firstClash(list) {
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if ((a.inBody && b.id === a.group) || (b.inBody && a.id === b.group)) continue;
      if (clash(a.solid, b.solid)) return [a, b];
    }
    return null;
  }

  // Works out every bundle's place for the cloud drag and starts easing towards it. The held bundles are drawn at the
  // pointer already, and a subgroup that is now far from its group, or near it again, is drawn so at once.
  function applyCloud() {
    const placed = placeAround(nodes, groups, cloud.away, cloud.starts, cloud.id, cloud.delta);
    away = placed.away;
    goals = placed.at;
    easing = true;
    cloud.pending = false;
  }

  function finishJob() {
    job = null;
    onEnd();
  }

  const layout = {
    setGraph(nextNodes, nextLinks, nextGroups, nextAway) {
      if (cloud) layout.cancelBlob(); // a refresh ends a cloud drag that has not been dropped: the bundles go back
      else if (!held) settleAtGoals(); // a drop whose drawing is still easing is where it was going
      job = null; // a placement still running is for the old graph
      // The clouds as they are drawn before this refresh: the old membership and sizes, and the places they have now.
      piecesBefore = piecesOf(nodes.map((n) => ({ ...n, ...sizes.get(n.id) })), groups, away);
      const drawnBefore = new Set(piecesBefore.map(outlineOf));
      nodes = nextNodes;
      links = nextLinks;
      groups = nextGroups;
      for (const n of nodes) {
        if (sizes.has(n.id) && (sizes.get(n.id).width !== n.width || sizes.get(n.id).height !== n.height)) n.changed = true;
      }
      sizes = new Map(nodes.map((n) => [n.id, { width: n.width, height: n.height, group: n.group, subgroup: n.subgroup }]));
      if (nextAway) away = new Set(nextAway);
      // Saves from before the away set kept a subgroup off its group with DETACHED (3) bundles: that subgroup is away
      // now, with those bundles in its cloud.
      for (const n of nodes) {
        if (n.tether === 3) { away.add(`${n.group}/${n.subgroup}`); n.tether = NO_TETHER; }
        n.tether = n.group == null || !n.tether ? NO_TETHER : GROUP_TETHER;
      }
      settleBody(nodes, groups, away);
      // A cloud whose drawn outline differs from before the refresh is changed, whatever the reason: its bundles are placed again.
      for (const p of piecesOf(nodes, groups, away)) {
        if ((p.kind === 'body' || p.kind === 'away') && !drawnBefore.has(outlineOf(p))) for (const n of p.bundles) n.changed = true;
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
    // The away subgroups, as "group/sub", for saving.
    away() {
      return [...away];
    },
    // Job A: place the bundles from nothing. Runs in slices from step(), and the bundles are not seen until it is done.
    placeAll(list = nodes) {
      job = placeBoard(list, links, groups);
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
      starts = new Map(nodes.map((m) => [m, { x: m.x, y: m.y }]));
      baseClouds = outlinesOf(nodes, groups, away);
      followers = neighbours(n).filter((m) => !m.pinned);
      moving = new Set();
      pending = false;
    },
    move(n, x, y) {
      if (n !== held) return;
      target = { x, y };
      pending = x !== n.x || y !== n.y;
    },
    // The bundle stays exactly where it was dropped, and the places the drag worked out are final at once. What it lies
    // on moves aside, and clouds that would cross are tethered. Saved through onEnd.
    release(n) {
      if (n !== held) return;
      if (pending) applyMove();
      const shown = new Map(nodes.map((m) => [m, { x: m.x, y: m.y }])); // where the bundles are drawn now
      settleAtGoals();
      n.pinned = true;
      n.tether = n.group != null && farFromCloud(n) && clearOfOwn(n) ? GROUP_TETHER : NO_TETHER;
      const pulled = followers;
      held = null;
      followers = [];
      moving = new Set();
      gatherSubgroups(n, pulled);
      settleDrop(n, pulled);
      // The places are final at once, and saved so; the drawing glides from where it is to them, as a cloud drag's does.
      if (!reduced) {
        goals = new Map(nodes.map((m) => [m, { x: m.x, y: m.y }]));
        for (const [m, s] of shown) { m.x = s.x; m.y = s.y; }
        easing = true;
      }
      onEnd([n]); // what the person dragged: what the drop moved besides is placed automatically
    },
    // `same`: the board is as it was when last settled, so nothing moves, whatever the saved records say.
    separate({ same = false } = {}) {
      settleBody(nodes, groups, away);
      if (same) return;
      const pieces = piecesOf(nodes, groups, away).map((p) => (p.kind === 'float' && p.bundles[0].pinned && !changedOf(p) ? { ...p, fixed: true } : p));
      const fixed = pieces.filter((p) => p.fixed);
      if (fixed.length) {
        const clouds = piecesBefore.filter((p) => p.kind === 'body' || p.kind === 'away')
          .map((p) => ({ group: p.group, poly: blobPolygon(p.bundles.map(rectOf), p.pad) }));
        for (const p of fixed) p.dropInto = new Set(clouds.filter((c) => insidePolygon([p.bundles[0].x, p.bundles[0].y], c.poly)).map((c) => c.group));
      }
      for (const p of pieces) if (p.kind === 'body' || p.kind === 'away') settleInside(p);
      placeInOrder(pieces);
    },
    // A cancelled drag: every bundle goes back to where it was when the drag began, and nothing is dropped.
    cancel(n) {
      if (n !== held) return;
      backToStarts();
      held = null;
      followers = [];
      moving = new Set();
      onEnd();
    },
    // A cloud is dragged: `id` is its blob id, a group's body, a subgroup or an away subgroup. Nothing moves until
    // the pointer does.
    holdBlob(id) {
      if (job || held || cloud) return;
      settleAtGoals();
      const bundles = heldBy(nodes, away, id);
      if (!bundles.length) return;
      const starts = new Map(nodes.map((m) => [m, { x: m.x, y: m.y }]));
      cloud = { id, bundles, starts, away, delta: { x: 0, y: 0 }, pending: false };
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
      settleBody(nodes, groups, away);
      onEnd(bundles);
    },
    // A cancelled cloud drag puts every bundle back where the drag began. Nothing was dropped, so nothing is changed.
    cancelBlob() {
      if (!cloud) return;
      for (const [m, s0] of cloud.starts) { m.x = s0.x; m.y = s0.y; }
      away = cloud.away;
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

// The place a stored view and bundle positions live. Version 3 is keyed by bundle, so the saves of version 2 are not read:
// nearly every bundle changed its group.
// {view, nodes: {bundleId: [x, y, pinned, tether, "group/subgroup", width, height, away]}, builtAt: newest board saved,
// board: signatureOf the board last shown and settled}.
export function createPositionStore(storage, key = 'whatamievendoing.canvas.3') {
  const empty = () => ({ view: null, nodes: {} });
  // A record is [x, y, pinned, tether, home, width, height, away], whole or dropped: every field of its kind, and a size above zero.
  const isRecord = (r) => Array.isArray(r) && r.length === 8 && Number.isFinite(r[0]) && Number.isFinite(r[1])
    && typeof r[2] === 'boolean' && [NO_TETHER, GROUP_TETHER].includes(r[3]) && typeof r[4] === 'string'
    && Number.isFinite(r[5]) && r[5] > 0 && Number.isFinite(r[6]) && r[6] > 0 && typeof r[7] === 'boolean';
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
