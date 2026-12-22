// Card layout for the canvas, in two jobs. Job A places a board that has nothing saved, from the inside out: the
// cards of one repo settle as a loose cluster (d3-force), each cluster's outline becomes a solid piece placed in
// its group, and the groups are placed last. It runs in slices, one per frame. Job B moves one card by hand with no
// simulation: the held card follows the pointer, its direct links follow softly, and cards it really overlaps are
// pushed the shortest way. A drop is final, and an outline that would cross another is kept apart by a tether.
// Job C moves a whole cloud by hand. The board is made of pieces (piecesOf): a group's body, an away subgroup's cloud,
// a tethered card, a card with no group. Whatever draws, pushes, saves or is checked reads those pieces.
// New cards go to the free space nearest their repo. Also the pure helpers the canvas and the tests share: blob
// membership, framing, edge hints and position storage.
// Nodes are plain objects {id, group, subgroup, width, height, x, y, pinned, tether}; x and y are centres.
// In the page d3 is the vendored global; under node --test it comes from the package.
import { blobShape, GROUP_PAD, SUB_PAD, hull } from './blobs.js';

const d3 = globalThis.d3 ?? (await import('d3'));

export const GAP = 36; // air kept between cards of a cluster, and the clearance a pushed card is left with
export const BLOB_GAP = 24; // air kept between two outlines
export const PUSH_AIR = 10; // air a pushed card is left with: enough that two cards never touch, as little as possible
export const TETHER = 260; // a card dropped this far from the rest of its cloud leaves the cloud and hangs on an arm
export const INSETS = { top: 150, right: 210, bottom: 40, left: 40 }; // the controls sit at the top right
// A card's tether. NO_TETHER: the card is in its cloud (its group's body, or its away subgroup's cloud). GROUP_TETHER:
// the card is off its cloud, on one arm to the cloud it belongs to.
export const NO_TETHER = 0, GROUP_TETHER = 2;
export const FOLLOW = 0.4; // a linked card moves at most this share of the held card's move
const SCALLOP = 20; // shortcut: how far blobs.js scallops bulge past the padded outline, copied from blobs.js
const ROUND = 12; // sides of the polygon that stands in for a blob's rounded corners
const GOLDEN = 2.39996; // golden angle in radians, so spiral spots never line up
export const CENTRE_GROUP = 'my-prs'; // the group placed in the middle, and the one the start view is set on
const TICKS = { cluster: 300, cards: 150, groups: 200 };
const SPIRAL = 24, NEAR = 1200, FAR = 4000; // spiral candidates for a new card: near ones stay in their outline
const STEP_MS = 4; // ms of layout work per frame, the rest of the 8 ms goes to drawing
const FRAME_MS = 16; // the frame time assumed when a caller gives none
const EASE_MS = 40; // a drawn card eases towards its goal with this time constant: 95% of the way in 120 ms
const SNAP = 0.25; // px from its goal at which a drawn card is set exactly there, and the easing stops
const SHOVES = 30; // passes the pieces are shoved in before a cloud drag's places are final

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

// Two cards overlap when their rectangles share any area. Touching edges do not count.
const overlaps = (a, b) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2;
// Two cards are clear when they keep `gap` between their rectangles.
const clearBy = (a, b, gap) => Math.abs(a.x - b.x) >= (a.width + b.width) / 2 + gap
  || Math.abs(a.y - b.y) >= (a.height + b.height) / 2 + gap;

// The outline's convex shape, for keeping outlines apart. A blob is the padded hull of its cards' core corners:
// its corners are arcs of radius `reach + pad` round the hull and its scallops reach SCALLOP further out. A disc of
// that radius round the hull holds the whole outline, and a ROUND-sided polygon that circumscribes the disc holds
// the disc. So two shapes that are apart here have outlines that are apart. The shape is {x, y, poly, r}: x and y
// are its anchor (the mean centre of its cards), poly is relative to the anchor, r bounds poly.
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

// The smallest move of A that leaves it `gap` clear of B, as [dx, dy]; null when they are clear already. Separating
// axis test on the two convex shapes: the axis that needs the least move decides.
export function separation(A, B, gap) {
  let best = null, least = Infinity;
  for (const P of [A, B]) {
    const n = P.poly.length;
    for (let i = 0; i < n; i++) {
      const p = P.poly[i], q = P.poly[(i + 1) % n];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (!len) continue;
      const ux = -(q[1] - p[1]) / len, uy = (q[0] - p[0]) / len;
      const [a0, a1] = projectOn(A, ux, uy), [b0, b1] = projectOn(B, ux, uy);
      const up = b1 + gap - a0; // move A along the axis by this to clear B on the far side
      const down = b0 - gap - a1; // or by this to clear it on the near side
      if (up <= 0 || down >= 0) return null;
      const t = up < -down ? up : down;
      if (Math.abs(t) < least) { least = Math.abs(t); best = [ux * t, uy * t]; }
    }
  }
  return best;
}
const clash = (A, B) => Math.hypot(A.x - B.x, A.y - B.y) < A.r + B.r && separation(A, B, 0) !== null;

// Each blob's outline as a polygon, from the path blobShape draws, sampled along its cubic pieces.
export function outlinePolygon(d) {
  const nums = d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g).map(Number);
  let px = nums[0], py = nums[1];
  const poly = [[px, py]];
  for (let i = 2; i + 5 < nums.length; i += 6) {
    const [c1x, c1y, c2x, c2y, ex, ey] = nums.slice(i, i + 6);
    for (let s = 1; s <= 8; s++) {
      const t = s / 8, u = 1 - t;
      poly.push([
        u * u * u * px + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex,
        u * u * u * py + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey,
      ]);
    }
    px = ex;
    py = ey;
  }
  return poly;
}

// Every blob's real outline, as drawn: the cards it holds (tethered cards left out), padded as blobs.js pads.
export function realOutlines(nodes, groups, away = new Set()) {
  return blobsFor(nodes, groups, away).filter((b) => b.rects.length).map((b) => {
    const s = blobShape(b.rects, b.parent === null ? GROUP_PAD : SUB_PAD);
    const poly = outlinePolygon(s.d);
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
    return {
      id: b.id, parent: b.parent, cards: b.rects.length, poly,
      box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
    };
  });
}

const orient = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
function segmentsMeet(p, q, r, s) {
  if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-3 || Math.hypot(s[0] - r[0], s[1] - r[1]) < 1e-3) return false; // a zero-length edge meets nothing
  const d1 = orient(r, s, p), d2 = orient(r, s, q), d3 = orient(p, q, r), d4 = orient(p, q, s);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}
function insidePolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Two outlines clash when their edges meet, or one holds the other. Nested blobs are allowed to hold each other.
function outlinesClash(a, b, nested) {
  const over = {
    x0: Math.max(a.box.x0, b.box.x0), y0: Math.max(a.box.y0, b.box.y0),
    x1: Math.min(a.box.x1, b.box.x1), y1: Math.min(a.box.y1, b.box.y1),
  };
  if (over.x0 > over.x1 || over.y0 > over.y1) return false;
  // Two edges can only meet where the two boxes overlap, so only the edges in that overlap are compared.
  const edgesIn = (poly) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      if (Math.max(p[0], q[0]) < over.x0 || Math.min(p[0], q[0]) > over.x1) continue;
      if (Math.max(p[1], q[1]) < over.y0 || Math.min(p[1], q[1]) > over.y1) continue;
      out.push([p, q]);
    }
    return out;
  };
  const ea = edgesIn(a.poly), eb = edgesIn(b.poly);
  for (const [p, q] of ea) for (const [r, s] of eb) if (segmentsMeet(p, q, r, s)) return true;
  if (nested) return false;
  return insidePolygon(a.poly[0], b.poly) || insidePolygon(b.poly[0], a.poly);
}

// The pairs of blobs whose real outlines cross. A group and its own subgroup may nest; nothing else may touch. A cloud
// of one card may cross any other: it goes with its card, so it is not checked.
export function crossingPairs(nodes, groups, away = new Set()) {
  const list = realOutlines(nodes, groups, away).filter((b) => b.cards > 1);
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    const nested = a.id === b.parent || b.id === a.parent;
    if (outlinesClash(a, b, nested)) out.push(`${a.id}|${b.id}`);
  }
  return out;
}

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

// The one rule for the pieces, run after every change: an away subgroup with no card in its cloud is no longer away;
// a group with cards but no body has its nearest away cloud or tethered card made its body again. Moves no card.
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
      ...members.filter((m) => m.tether !== NO_TETHER).map((m) => ({ at: centreOf([m]), make: () => { m.tether = NO_TETHER; } })),
    ];
    if (!options.length) continue;
    const dist = (o) => Math.hypot(o.at.x - mid.x, o.at.y - mid.y);
    options.reduce((best, o) => (dist(o) < dist(best) ? o : best)).make();
  }
}

// The pieces the board is made of, worked out in this one place: whatever draws, pushes, saves or is checked reads them.
// A group's body is its cards that are neither tethered nor in an away subgroup. An away subgroup is a cloud of its own,
// with one arm to its group's body. A tethered card is a piece of its own. A card with no group is a piece of its own.
// Each piece: {id, kind ('body' | 'away' | 'card' | 'float'), group, sub, cards, pad}.
export function piecesOf(nodes, groups, away) {
  const out = [];
  for (const g of groups) {
    const members = nodes.filter((n) => n.group === g.id);
    const body = members.filter((m) => m.tether === NO_TETHER && !awayOf(m, away));
    if (body.length) out.push({ id: g.id, kind: 'body', group: g.id, sub: null, cards: body, pad: GROUP_PAD });
    for (const s of subgroupsOf(members)) {
      const cards = members.filter((m) => m.subgroup === s && m.tether === NO_TETHER);
      if (away.has(`${g.id}/${s}`) && cards.length) out.push({ id: `${g.id}/${s}`, kind: 'away', group: g.id, sub: s, cards, pad: SUB_PAD });
    }
    for (const m of members) if (m.tether !== NO_TETHER) out.push({ id: m.id, kind: 'card', group: g.id, sub: m.subgroup ?? null, cards: [m], pad: 0 });
  }
  for (const n of nodes) if (n.group == null) out.push({ id: n.id, kind: 'float', group: null, sub: null, cards: [n], pad: 0 });
  return out;
}

// The blobs that draw: each group's body, with its subgroups that are not away inside it; each away subgroup's cloud;
// and the arms. An away subgroup's arm leaves its group's body, a tethered card's leaves the cloud it belongs to.
export function blobGroups(nodes, groups, away = new Set()) {
  const out = [];
  const pieces = piecesOf(nodes, groups, away);
  for (const g of groups) {
    const body = pieces.find((p) => p.kind === 'body' && p.group === g.id);
    if (!body) continue;
    const blob = { id: g.id, title: g.title, group: g.id, parent: null, members: body.cards, tethers: [], pad: GROUP_PAD };
    out.push(blob);
    const members = nodes.filter((n) => n.group === g.id);
    const clouds = new Map([[null, blob]]);
    for (const s of subgroupsOf(members)) {
      const id = `${g.id}/${s}`, title = s.split('/').pop();
      const cloud = pieces.find((p) => p.id === id && p.kind === 'away');
      if (cloud) {
        const r = unionOf(cloud.cards.map(rectOf));
        blob.tethers.push({ x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height });
        const b = { id, title, group: g.id, parent: g.id, members: cloud.cards, tethers: [], pad: SUB_PAD };
        clouds.set(s, b);
        out.push(b);
      } else {
        const inBody = members.filter((m) => m.subgroup === s && m.tether === NO_TETHER);
        if (inBody.length) out.push({ id, title, group: g.id, parent: g.id, members: inBody, tethers: [], pad: SUB_PAD });
      }
    }
    for (const p of pieces) {
      if (p.kind !== 'card' || p.group !== g.id) continue;
      const m = p.cards[0];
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

// Rectangle air for one cluster: two cards closer than `gap` are pushed apart on the shallower axis, half each.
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

// Rows: in a cluster of ROWS.min cards or more, no more than ROWS.max may share a top or a left edge within ROWS.near px.
const ROWS = { min: 6, max: 3, near: 20 };
const NUDGE = 30; // px a cluster that lines up is shaken by
// The most cards that share one top or left edge within ROWS.near px, counting each card itself.
function alignedWorst(list) {
  let worst = 0;
  for (const edge of [(s) => s.y - s.height / 2, (s) => s.x - s.width / 2]) {
    const at = list.map(edge);
    for (const v of at) worst = Math.max(worst, at.filter((w) => Math.abs(w - v) <= ROWS.near).length);
  }
  return worst;
}

// Job A, level 1: a repo's cards settle as a loose cluster. Each card starts at a spot seeded by its id, so no two
// line up, and d3-force pulls linked cards together. Leaves the cards' x and y relative to the cluster's centre.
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
  // cards, and cleared of overlaps again.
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

// Job A: the whole board, level by level. Yields between ticks, so the caller can stop at any frame.
function* placeBoard(list, links, groups) {
  const items = list.map((n) => ({
    n, id: n.id, x: 0, y: 0, bx: 0, by: 0, width: n.width, height: n.height, group: n.group, sub: n.subgroup ?? '',
  }));
  const grouped = items.filter((it) => it.group != null); // cards with no group float, placed last
  const clusterOf = new Map(); // item id -> its cluster's key, for the links between clusters
  const groupOf = new Map(items.map((it) => [it.id, it.group])); // item id -> its group
  const clusters = new Map();
  for (const it of grouped) {
    const key = `${it.group}\u0000${it.sub}`;
    clusters.set(key, [...(clusters.get(key) ?? []), it]);
  }
  for (const cards of clusters.values()) yield* placeCluster(cards, links);

  // Level 2: each group's clusters are solid pieces inside it.
  const byGroup = new Map();
  for (const it of grouped) byGroup.set(it.group, [...(byGroup.get(it.group) ?? []), it]);
  for (const [gid, gItems] of byGroup) {
    const subs = [...new Map(gItems.map((it) => [it.sub, []])).keys()];
    const lists = subs.map((s) => gItems.filter((it) => it.sub === s));
    const solids = lists.map((cards) => solidOf(rectsOf(cards), SUB_PAD));
    lists.forEach((cards, k) => {
      cards.forEach((it) => { it.bx = it.x - solids[k].x; it.by = it.y - solids[k].y; });
      const at = seededSpot(k, 320, `${gid}\u0000${subs[k]}`);
      solids[k].x = at.x; solids[k].y = at.y;
    });
    subs.forEach((s, k) => lists[k].forEach((it) => clusterOf.set(it.id, `${gid}\u0000${s}`)));
    const index = new Map(subs.map((s) => [`${gid}\u0000${s}`, subs.indexOf(s)]));
    const pairs = links.filter((l) => clusterOf.has(l.source) && clusterOf.has(l.target)
      && groupOf.get(l.source) === gid && groupOf.get(l.target) === gid)
      .map((l) => [clusterOf.get(l.source), clusterOf.get(l.target)]);
    const linked = linksBetween(pairs, index);
    if (solids.length > 1) yield* pack(solids, linked, BLOB_GAP, TICKS.cards);
    lists.forEach((cards, k) => cards.forEach((it) => { it.x = solids[k].x + it.bx; it.y = solids[k].y + it.by; }));
  }

  // Level 3: the groups are solid pieces on the board, the centre group in the middle.
  const groupIds = [...byGroup.keys()];
  const gSolids = groupIds.map((gid) => {
    const cards = byGroup.get(gid);
    const s = solidOf(rectsOf(cards), GROUP_PAD);
    cards.forEach((it) => { it.bx = it.x - s.x; it.by = it.y - s.y; });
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
  // Cards with no group float: each goes to the free spot nearest its linked cards, after the groups. The clouds are
  // final now, so they are worked out once. The card with the most links to cards already placed goes first, ties by
  // id, so the order the cards came in does not matter.
  const { groupSolids, subSolids } = outlinesOf(settled, groups, new Set());
  const clouds = [...groupSolids.values(), ...subSolids.map((s) => s.solid)];
  const floats = items.filter((it) => it.group == null);
  const placedIds = new Set(settled.map((n) => n.id));
  const linkedPlaced = (it) => links.filter((l) => (l.source === it.id && placedIds.has(l.target))
    || (l.target === it.id && placedIds.has(l.source))).length;
  while (floats.length) {
    floats.sort((a, b) => linkedPlaced(b) - linkedPlaced(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const it = floats.shift();
    const spot = yield* floatSpot(it.n, settled, clouds, links);
    Object.assign(it.n, { x: spot.x, y: spot.y, pinned: false, tether: NO_TETHER });
    settled.push(it.n);
    placedIds.add(it.id);
  }
}

// A card with no group floats: the free spot nearest the middle of its linked cards, outside every cloud and clear of
// every card. With no linked card it goes to the right of the board. Yields every few spots, so a search is never long.
function* floatSpot(node, others, clouds, links) {
  const linked = others.filter((o) => links.some((l) => (l.source === node.id && l.target === o.id)
    || (l.target === node.id && l.source === o.id)));
  const anchor = linked.length ? centroid(linked) : cornerRight(others);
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

// The same search, run to the end: for a new card, which is placed in one go.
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

// A free spot for a new card: the first spot on a spiral round its repo's cluster where it clears every other
// card and its outlines cross none. Past NEAR the spiral goes further out, and the card is tethered.
export function placeNew(node, nodes, groups, links = [], away = new Set()) {
  if (node.group == null) return { ...placeFloating(node, nodes, groups, links, away), tether: NO_TETHER };
  const others = nodes.filter((n) => n !== node);
  const repo = others.filter((n) => n.group === node.group && (n.subgroup ?? null) === (node.subgroup ?? null) && n.tether === NO_TETHER);
  const mates = repo.length ? repo : others.filter((n) => n.group === node.group && n.tether === NO_TETHER);
  const anchor = mates.length ? centroid(mates) : cornerRight(others);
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
  // A group with no card in its cloud has no cloud to hang a tether from, so its first card is never tethered.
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
    if (p.kind === 'body') groupSolids.set(p.group, solidOf(p.cards.map(rectOf), GROUP_PAD));
    if (p.kind === 'away') subSolids.push({ key: `${p.group}\u0000${p.sub}`, group: p.group, solid: solidOf(p.cards.map(rectOf), SUB_PAD) });
  }
  return { groupSolids, subSolids };
}

// True when the new card's own outline (its group's body, or its away subgroup's cloud, with the card in it) crosses none
// of the others, and the card is clear of every card with no group.
function outlinesFit(c, others, away, { groupSolids, subSolids }) {
  const inAway = awayOf(c, away);
  const mates = others.filter((o) => o.group === c.group && o.tether === NO_TETHER && (inAway ? o.subgroup === c.subgroup : !awayOf(o, away)));
  const own = solidOf([...mates.map(rectOf), rectOf(c)], inAway ? SUB_PAD : GROUP_PAD);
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

// The record the page keeps for each card: [x, y, pinned, tether].
export function savedOf(nodes) {
  return Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y, n.pinned, n.tether ?? NO_TETHER]]));
}

// Job B: one card moved by hand. Every card's place is worked out from where the cards were when the drag began and
// where the held card is now, never from the last frame: a card the held card has passed goes back. The held card is
// exact; the drawn cards ease towards their places, and a drop sets them there at once.
// Job C, the clouds: see holdBlob. A cloud is a piece, and a card's drag and a cloud's drag share the same rules.
export function createLayout({ onEnd = () => {}, reduced = false, away: awayIds = [] } = {}) {
  let nodes = [], links = [], groups = [], byId = new Map(), adj = new Map();
  let away = new Set(awayIds); // the away subgroups, as "group/sub"
  let job = null; // the placement in progress: a generator
  let baseClouds = null; // the clouds where the card drag starts: a float is outside all of them then
  let held = null, target = null, followers = [], moving = new Set(), pending = false;
  let starts = new Map(); // node -> {x, y} where it was when the drag began
  let goals = null; // node -> {x, y} where the drag puts it, worked out from the starts
  let easing = false; // some drawn card is still on its way to its goal
  let cloud = null; // a cloud drag: see holdBlob

  const neighbours = (n) => (adj.get(n.id) ?? []).map((id) => byId.get(id)).filter((m) => m && m !== n);

  // Pushes every card that overlaps a card in `queue` out of its way, the shortest way, until none overlaps. `fixed`
  // never moves. A pushed card keeps PUSH_AIR from the card that pushed it. Returns the cards pushed.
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

  // The places for this drag, all from the starts: the held card at the pointer, its direct links at FOLLOW of the
  // held card's move since the start, then everything it now overlaps pushed out of the way.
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

  // A card with no group that the drag's cloud grows over moves out during the drag, the shortest way, as a solid: the
  // clouds are solid too. A card moved this way may overlap a card, so those are resolved again.
  // A solid's bounding box, to skip the separating-axis test for shapes that are far apart.
  const boxOf = (s) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [px, py] of s.poly) { x0 = Math.min(x0, s.x + px); y0 = Math.min(y0, s.y + py); x1 = Math.max(x1, s.x + px); y1 = Math.max(y1, s.y + py); }
    return { x0, y0, x1, y1 };
  };
  const boxesOverlap = (A, B) => A.x0 < B.x1 && B.x0 < A.x1 && A.y0 < B.y1 && B.y0 < A.y1;
  function floatsAside(shadows, fixed) {
    const floats = shadows.filter((s) => s.n.group == null && s.n !== held);
    if (!floats.length) return;
    const rectBox = (s) => ({ x0: s.x - s.width / 2, y0: s.y - s.height / 2, x1: s.x + s.width / 2, y1: s.y + s.height / 2 });
    for (let pass = 0; pass < 4; pass++) { // shortcut: 4 passes move a card out of a cloud the drag grew over; upgrade if a float is left in a cloud during a drag
      // Only the groups with a card off its start are worked out again; the others keep their clouds from the start.
      const changed = new Set(shadows.filter((s) => s.n.group != null && (s.x !== starts.get(s.n).x || s.y !== starts.get(s.n).y)).map((s) => s.n.group));
      // A cloud lies within a card's reach of its group's cards: a group with no float near its cards covers none.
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
        const card = solidOf([rectOf({ x: s.x, y: s.y, width: s.width, height: s.height })], 0);
        // A float still at its start was outside every cloud then, so only the clouds that changed can cover it.
        const unmoved = s.x === starts.get(s.n).x && s.y === starts.get(s.n).y;
        // Only a card the cloud actually covers moves; it then clears the cloud by the air the cards keep.
        let v = null;
        const cb = boxOf(card);
        for (const cl of unmoved ? changedNow : clouds) {
          if (!boxesOverlap(cb, boxOf(cl)) || !separation(card, cl, 0)) continue;
          v = separation(card, cl, PUSH_AIR);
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

  // Works out the drag's places and starts easing towards them. Only the cards that end away from their start move.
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

  // Moves every drawn card a step towards its goal. The held card is not eased. Stops once all are there.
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

  // Sets every drawn card to its goal at once, and forgets the drag.
  function settleAtGoals() {
    if (goals) for (const n of nodes) if (n !== held && goals.get(n)) { n.x = goals.get(n).x; n.y = goals.get(n).y; }
    goals = null;
    easing = false;
  }
  // Sets every card back to where it was when the drag began, and forgets the drag.
  function backToStarts() {
    for (const [m, s0] of starts) { m.x = s0.x; m.y = s0.y; }
    goals = null;
    easing = false;
  }

  // A card is far when it sits TETHER or more from the rest of its cloud: its group's body, or its away subgroup's cloud.
  function farFromCloud(n) {
    const rest = nodes.filter((m) => m !== n && m.group === n.group && m.tether === NO_TETHER
      && awayOf(m, away) === awayOf(n, away) && (!awayOf(n, away) || m.subgroup === n.subgroup));
    return rest.length > 0 && farFrom(rectOf(n), rest.map(rectOf));
  }

  // After a drop, two clouds may not cross. The first clash is settled by tethering one card of the clouds that moved,
  // the dropped card first: the tether goes on the card, so nothing else has to move. Repeats until no clouds clash, or
  // no moved card is left to tether. A cloud of one card may cross another: the cloud goes with it, so it is not checked.
  function settleTethers(dropped) {
    for (let guard = 0; guard < 500; guard++) {
      const pair = firstClash(cloudsOnBoard());
      if (!pair) return;
      const ids = pair.map((c) => c.id);
      const cands = [...moving].filter((m) => m.tether === NO_TETHER && m.group != null
        && (ids.includes(m.group) || (m.subgroup != null && ids.includes(`${m.group}/${m.subgroup}`))));
      if (!cands.length) return;
      const pick = cands.includes(dropped) ? dropped : cands[cands.length - 1];
      pick.tether = GROUP_TETHER;
    }
  }
  // The clouds that may cross: each body and away cloud of two or more cards, and the subgroups drawn inside a body
  // (they may not cross their siblings). A subgroup inside its own body nests in it, so that pair is not checked.
  function cloudsOnBoard() {
    const out = [];
    for (const p of piecesOf(nodes, groups, away)) {
      if ((p.kind === 'body' || p.kind === 'away') && p.cards.length > 1) {
        out.push({ id: p.id, group: p.group, inBody: false, solid: solidOf(p.cards.map(rectOf), p.pad) });
      }
    }
    for (const g of groups) {
      for (const s of subgroupsOf(nodes.filter((n) => n.group === g.id))) {
        const cards = nodes.filter((n) => n.group === g.id && n.subgroup === s && n.tether === NO_TETHER);
        if (!away.has(`${g.id}/${s}`) && cards.length > 1) out.push({ id: `${g.id}/${s}`, group: g.id, inBody: true, solid: solidOf(cards.map(rectOf), SUB_PAD) });
      }
    }
    return out;
  }
  // After a drop, a card with no group that a cloud now covers moves to the free spot nearest its links, as it does at
  // placement. The dropped card stays where it was put.
  function floatsOut(dropped) {
    const { groupSolids, subSolids } = outlinesOf(nodes, groups, away);
    const clouds = [...groupSolids.values(), ...subSolids.map((s) => s.solid)];
    for (const f of nodes) {
      if (f.group != null || f === dropped || !clouds.some((s) => clash(solidOf([rectOf(f)], 0), s))) continue;
      const spot = drain(floatSpot(f, nodes.filter((m) => m !== f), clouds, links));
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

  // The pieces for a cloud drag, with the held piece the one that holds the anchor card. Every calculation works from the
  // places at the drag's start (c.starts), so a drop does not depend on how the frames fell during the drag.
  function planCloud(c, set) {
    c.pieces = piecesOf(nodes, groups, set);
    c.h = c.pieces.findIndex((p) => p.cards.includes(c.anchor));
    c.pending = true;
    c.solve = null;
  }
  // A calculation of one place for the held piece: every piece is shoved from its start, the held piece by the move.
  // A piece is pushed only when it really touches the held piece or a piece already pushed, the same rule as for cards,
  // with the clouds solid. Yields after each pair it checks, so a long calculation never holds one frame. Returns the
  // places of the pieces that are not held, which the frames ease to.
  function* solveBlob(c, delta) {
    const { pieces, h, starts: s0 } = c;
    const cur = pieces.map((p) => solidOf(p.cards.map((n) => rectAt(n, s0.get(n))), p.pad));
    const shift = pieces.map(() => ({ x: 0, y: 0 }));
    shift[h] = { x: delta.x, y: delta.y };
    cur[h].x += delta.x; cur[h].y += delta.y;
    const shoveBy = (i, v) => { shift[i].x += v[0]; shift[i].y += v[1]; cur[i].x += v[0]; cur[i].y += v[1]; };
    const near = (A, B) => Math.hypot(A.x - B.x, A.y - B.y) < A.r + B.r + BLOB_GAP;
    const order = [h]; // the held piece, then each piece pushed, in the order they were pushed
    for (let pass = 0; pass < SHOVES; pass++) {
      let again = false;
      for (let k = 0; k < order.length; k++) {
        const a = order[k];
        for (let b = 0; b < pieces.length; b++) {
          if (b === a) continue;
          if (near(cur[a], cur[b])) {
            if (b === h) {
              const v = separation(cur[a], cur[b], BLOB_GAP); // the held piece does not move: the piece pushed gives way
              if (v) { shoveBy(a, v); again = true; }
            } else {
              const v = separation(cur[b], cur[a], BLOB_GAP);
              if (v) { shoveBy(b, v); again = true; if (!order.includes(b)) order.push(b); }
            }
          }
          yield;
        }
      }
      if (!again) break;
    }
    const places = new Map();
    pieces.forEach((p, i) => {
      if (i === h) return;
      for (const n of p.cards) places.set(n, { x: s0.get(n).x + shift[i].x, y: s0.get(n).y + shift[i].y });
    });
    return places;
  }

  // Finishes a cloud drop once the rest has settled: the rules for tethers and away subgroups run, a float the cloud covers
  // moves out, the moved cards are saved as placed, and the layout is saved.
  function finishCloud() {
    settleBody(nodes, groups, away);
    floatsOut(null);
    for (const n of cloud.pieces[cloud.h]?.cards ?? []) n.pinned = true;
    cloud = null;
    goals = null;
    easing = false;
    onEnd();
  }

  function finishJob() {
    job = null;
    onEnd();
  }

  const layout = {
    setGraph(nextNodes, nextLinks, nextGroups, nextAway) {
      if (cloud && !cloud.dropped) layout.cancelBlob(); // a refresh ends a drag that has not been dropped: the cards go back
      while (cloud) layout.step(Infinity, 1e9); // a drop still settling is finished at once
      nodes = nextNodes;
      links = nextLinks;
      groups = nextGroups;
      if (nextAway) away = new Set(nextAway);
      // Saves from before the away set kept a subgroup off its group with DETACHED cards: that subgroup is away now.
      for (const n of nodes) {
        if (n.tether === 3) away.add(`${n.group}/${n.subgroup}`);
        n.tether = n.group == null || !n.tether ? NO_TETHER : GROUP_TETHER;
      }
      settleBody(nodes, groups, away);
      byId = new Map(nodes.map((n) => [n.id, n]));
      adj = new Map();
      for (const l of links) {
        adj.set(l.source, [...(adj.get(l.source) ?? []), l.target]);
        adj.set(l.target, [...(adj.get(l.target) ?? []), l.source]);
      }
      if (held && !byId.has(held.id)) { backToStarts(); held = null; followers = []; pending = false; }
    },
    // The away subgroups, as "group/sub", for saving.
    away() {
      return [...away];
    },
    // Job A: place the cards from nothing. Runs in slices from step(), and the cards are not seen until it is done.
    placeAll(list = nodes) {
      job = placeBoard(list, links, groups);
    },
    // Job B: a drag starts. The card's direct links that are not dropped follow it. Every card's start is kept.
    hold(n) {
      if (job || cloud) return;
      held = n;
      target = { x: n.x, y: n.y };
      starts = new Map(nodes.map((m) => [m, { x: m.x, y: m.y }]));
      baseClouds = outlinesOf(nodes, groups, away);
      followers = neighbours(n).filter((m) => !m.pinned);
      moving = new Set();
      goals = null;
      easing = false;
      pending = false;
    },
    move(n, x, y) {
      if (n !== held) return;
      target = { x, y };
      pending = x !== n.x || y !== n.y;
    },
    // The card stays exactly where it was dropped, and the places the drag worked out are final at once. What it lies
    // on moves aside, and clouds that would cross are tethered. Saved through onEnd.
    release(n) {
      if (n !== held) return;
      if (pending) applyMove();
      settleAtGoals();
      n.pinned = true;
      n.tether = n.group != null && farFromCloud(n) ? GROUP_TETHER : NO_TETHER;
      held = null;
      followers = [];
      moving.add(n);
      for (const p of resolve([n], n, nodes)) moving.add(p);
      settleTethers(n);
      settleBody(nodes, groups, away);
      floatsOut(n);
      moving = new Set();
      onEnd();
    },
    // A cancelled drag: every card goes back to where it was when the drag began, and nothing is dropped.
    cancel(n) {
      if (n !== held) return;
      backToStarts();
      held = null;
      followers = [];
      moving = new Set();
      onEnd();
    },
    // A cloud is dragged: `id` is its blob id, a group's body or an away subgroup. A subgroup that is not away is lifted
    // off its group's body for the drag, so it moves as a piece of its own. Nothing moves until the pointer does.
    holdBlob(id) {
      if (job || held || cloud) return;
      const { sub } = blobIdOf(id);
      const lift = sub != null && !away.has(id);
      const set = lift ? new Set([...away, id]) : away;
      const piece = piecesOf(nodes, groups, set).find((p) => p.id === id && (p.kind === 'body' || p.kind === 'away'));
      if (!piece) return;
      cloud = {
        id, anchor: piece.cards[0], dropped: false, pieces: null, h: -1, delta: { x: 0, y: 0 }, pending: false, solve: null,
        starts: new Map(nodes.map((m) => [m, { x: m.x, y: m.y }])),
      };
      planCloud(cloud, set);
    },
    // The pointer has moved the cloud this far from where the drag began (px, in the board's units). The held piece is
    // drawn at the pointer now; the rest follows in the frames.
    moveBlob(dx, dy) {
      if (!cloud || cloud.dropped) return;
      cloud.delta = { x: dx, y: dy };
      for (const n of cloud.pieces[cloud.h].cards) {
        const s = cloud.starts.get(n);
        n.x = s.x + dx; n.y = s.y + dy;
      }
      cloud.pending = true;
    },
    // A drop: the held piece stays exactly where it was dropped. A subgroup dragged far from its group's body is away
    // from it; one dropped near it joins the body. The rest settles over the frames, and the drop is saved then.
    releaseBlob() {
      if (!cloud || cloud.dropped) return;
      const c = cloud;
      c.dropped = true;
      const moved = c.pieces[c.h].cards;
      const { sub } = blobIdOf(c.id);
      if (sub != null) {
        const rest = nodes.filter((m) => m.group === c.pieces[c.h].group && m.tether === NO_TETHER && !awayOf(m, away) && !moved.includes(m)).map(rectOf);
        if (rest.length > 0 && farFrom(unionOf(moved.map(rectOf)), rest)) away.add(c.id);
        else away.delete(c.id);
      }
      settleBody(nodes, groups, away);
      // The rest settles from where it is now, with the held piece at the drop: a calculation from the drag's start would
      // have to undo the whole drag in one go, and it does not settle in the passes allowed.
      c.starts = new Map(nodes.map((m) => [m, { x: m.x, y: m.y }]));
      c.delta = { x: 0, y: 0 };
      planCloud(c, away);
      if (c.h < 0) finishCloud();
    },
    // A cancelled cloud drag puts every card back where the drag began. Nothing was dropped, so nothing is changed.
    cancelBlob() {
      if (!cloud || cloud.dropped) return;
      for (const [m, s0] of cloud.starts) { m.x = s0.x; m.y = s0.y; }
      cloud = null;
      goals = null;
      easing = false;
      onEnd();
    },
    // Does the layout's work for up to `budget` ms, and eases the drawn cards `dt` ms on. Returns true when it did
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
      if (cloud && (cloud.pending || cloud.solve || cloud.dropped)) {
        const t0 = now();
        if (!cloud.solve && cloud.pending) { cloud.solve = solveBlob(cloud, { ...cloud.delta }); cloud.pending = false; }
        while (cloud.solve) {
          const r = cloud.solve.next();
          if (r.done) { goals = r.value; easing = true; cloud.solve = null; break; }
          if (now() - t0 >= budget) break;
        }
        did = true;
        if (cloud.dropped && !cloud.solve && !cloud.pending && !easing) finishCloud();
      }
      if (pending && held) { applyMove(); did = true; }
      if (easing) { ease(dt); did = true; }
      return did;
    },
    busy() {
      return job !== null || (cloud !== null && (cloud.pending || cloud.solve !== null || cloud.dropped || easing))
        || (held !== null && (pending || easing));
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
  // A hint over a card hides the card's title, so it slides along its edge to the nearest stretch with no card under it.
  // Hints are placed one after another, each clear of the hints placed before it (on any edge), with `gap` between.
  const SLIDE = 8; // px per slide
  const findSpot = (side, w, x, y, obstacles) => {
    const vertical = side === 'left' || side === 'right';
    const hit = (p) => obstacles.some((b) => p.x < b.x + b.width && b.x < p.x + w && p.y < b.y + b.height && b.y < p.y + height);
    const end = vertical ? size.height - inset - height : size.width - inset - w;
    const at = vertical ? y : x;
    for (let d = 0; d <= end; d += SLIDE) {
      for (const v of [at - d, at + d]) {
        if (v < inset || v > end) continue;
        const p = vertical ? { x, y: v } : { x: v, y };
        if (!hit(p)) return p;
      }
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
      // A hint covering a card is better than one covering a hint, so the cards are cleared first, then only the hints.
      const p = findSpot(side, h.w, x, y, [...blocked, ...fixed, ...placed]) ?? findSpot(side, h.w, x, y, [...fixed, ...placed]) ?? { x, y };
      placed.push({ x: p.x - gap, y: p.y - gap, width: h.w + 2 * gap, height: height + 2 * gap });
      spots.set(h.id, p);
    }
  }
  return spots;
}

// The place a stored view and card positions live: {view, nodes: {id: [x, y, pinned, tether]}, away: ["group/sub"]}.
export function createPositionStore(storage, key = 'whatamidoing.canvas.2') {
  const empty = () => ({ view: null, nodes: {}, away: [] });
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
