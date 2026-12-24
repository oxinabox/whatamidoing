// The cloud sweep's air check, exact: after every drop of the cloud sweep (same boards, drags and order as sweep-clouds.test.js),
// every pair with a dropped or moved piece keeps its air. A cloud keeps BLOB_GAP from anything; two cards keep PUSH_AIR. The
// gaps are on the drawn curves (outlines.js); a card with no group is its rectangle, as the page draws it. Not all 38 seeds run:
// the seeds are sampled, as the note above the tests says. Only pairs whose boxes are within 24 px are measured exactly.
/* global console */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blobsFor, createLayout, BLOB_GAP, PUSH_AIR } from '../../web/layout.js';
import { LAYOUT_MS, settle } from './sweep-helpers.js';
import { layoutNode, makeBoard, rectOfNode } from './sweep-board.js';
import { curveOf, drawnGap, realOutlines } from './outlines.js';

const DRAG_CLOUD = 400; // px each outline is dragged, as sweep-clouds.test.js
const STEP = 20;
const MOVES_PER_CALL = 4;
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const EPS = 0.5; // px of slack on the air, for the curve's own error
const MEASURE_WITHIN = 24; // px: a pair whose boxes are further apart than this cannot be under its air, so it is not measured

const isCard = (o) => o.id.startsWith('card ');
const needOf = (a, b) => (isCard(a) && isCard(b) ? PUSH_AIR : BLOB_GAP);
// A subgroup lies inside its group's cloud: the one pair the air rule does not cover.
const nested = (a, b) => a.parent === b.id || b.parent === a.id;
// A card as drawn: its rectangle, with the box and error the far-apart test reads.
function cardOf(id, r) {
  const poly = [[r.x, r.y], [r.x + r.width, r.y], [r.x + r.width, r.y + r.height], [r.x, r.y + r.height]];
  return { id, parent: null, bundles: 1, rects: [r], pad: 0, poly, box: { x0: r.x, y0: r.y, x1: r.x + r.width, y1: r.y + r.height }, err: 0, bend: 0 };
}
const polyOf = (o) => (isCard(o) ? o.poly : curveOf(o).poly);
const orient = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
const meet = (p, q, r, s) => orient(r, s, p) * orient(r, s, q) <= 0 && orient(p, q, r) * orient(p, q, s) <= 0;
// Whether v lies inside polygon poly (ray casting).
const holds = (v, poly) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > v[1] !== yj > v[1] && v[0] < ((xj - xi) * (v[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const edgeDist = (v, a, b) => {
  const x = b[0] - a[0], y = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((v[0] - a[0]) * x + (v[1] - a[1]) * y) / (x * x + y * y || 1)));
  return Math.hypot(v[0] - a[0] - t * x, v[1] - a[1] - t * y);
};
// The gap between two polygons: 0 when they cross or one holds the other, else the least vertex-to-edge distance.
function polyGap(P, Q) {
  for (let i = 0; i < P.length; i++) for (let j = 0; j < Q.length; j++) {
    if (meet(P[i], P[(i + 1) % P.length], Q[j], Q[(j + 1) % Q.length])) return 0;
  }
  if (holds(P[0], Q) || holds(Q[0], P)) return 0;
  let g = Infinity;
  for (const [A, B] of [[P, Q], [Q, P]]) for (const v of A) for (let j = 0; j < B.length; j++) g = Math.min(g, edgeDist(v, B[j], B[(j + 1) % B.length]));
  return g;
}
const gapOf = (a, b) => (isCard(a) || isCard(b) ? polyGap(polyOf(a), polyOf(b)) : drawnGap(a, b));
// Boxes further apart than `margin` plus both errors: the exact gap is then more than `margin`.
const farBoxes = (a, b, margin) => {
  const reach = a.err + b.err + margin;
  return a.box.x1 + reach < b.box.x0 || b.box.x1 + reach < a.box.x0 || a.box.y1 + reach < b.box.y0 || b.box.y1 + reach < a.box.y0;
};
const keyOf = (o) => o.rects.map((r) => `${r.x.toFixed(2)},${r.y.toFixed(2)}`).join(';');

// Every drawn outline by id: the clouds as the page draws them, and each card with no group.
function outlinesOf(nodes, groups) {
  const out = new Map();
  for (const o of realOutlines(nodes, groups)) out.set(o.id, o);
  for (const n of nodes) if (n.group == null) out.set(`card ${n.id}`, cardOf(`card ${n.id}`, rectOfNode(n)));
  return out;
}

function runSeeds(seeds) {
  let drops = 0, checks = 0, smallest = Infinity, smallestAt = '';
  const failures = [];
  for (const seed of seeds) {
    const board = makeBoard(seed);
    const groups = board.groups;
    const nodes = board.nodes.map(layoutNode);
    const layout = createLayout({ reduced: true });
    layout.setGraph(nodes, board.links, groups);
    layout.placeAll(nodes);
    settle(layout);
    const targets = blobsFor(nodes, groups).filter((b) => b.rects.length).map((b) => b.id);
    targets.forEach((id, k) => {
      const shown = blobsFor(nodes, groups).find((b) => b.id === id);
      if (!shown) return;
      const beforeO = outlinesOf(nodes, groups);
      const [dx, dy] = DIRS[k % DIRS.length];
      layout.holdBlob(id);
      for (let s = 1; s <= DRAG_CLOUD / STEP; s++) {
        layout.moveBlob(dx * STEP * s, dy * STEP * s);
        if (s % MOVES_PER_CALL === 0 && (s < DRAG_CLOUD / STEP || k % 2)) layout.step(LAYOUT_MS);
      }
      layout.releaseBlob();
      settle(layout);
      drops += 1;
      const afterO = outlinesOf(nodes, groups);
      const label = `seed ${seed} after dragging ${id}`;
      // Dropped: the held outline. Moved: any outline whose drawn rectangles changed.
      const moved = new Set([id]);
      for (const [oid, o] of afterO) if (!beforeO.has(oid) || keyOf(beforeO.get(oid)) !== keyOf(o)) moved.add(oid);
      const ids = [...afterO.keys()];
      for (const mid of moved) {
        const m = afterO.get(mid);
        if (!m) continue;
        for (const oid of ids) {
          if (oid === mid) continue;
          const o = afterO.get(oid);
          if (nested(m, o) || farBoxes(m, o, MEASURE_WITHIN)) continue;
          const g = gapOf(m, o), need = needOf(m, o);
          checks += 1;
          if (g < smallest) { smallest = g; smallestAt = `${label}: ${mid} / ${oid}`; }
          if (g < need - EPS) failures.push(`${label}: ${mid} / ${oid} gap ${g.toFixed(2)} px, needs ${need}`);
        }
      }
    });
  }
  return { drops, checks, smallest, smallestAt, failures };
}

// The seeds that had a pair near its air (1 and 10), plus every fourth other seed of the cloud sweep's 38: all 38 take
// about 12 minutes, too long for npm test. The four parts together are these seeds.
const ALL = Array.from({ length: 38 }, (_, i) => i + 1);
const KEPT = new Set([1, 10]);
const OTHERS = ALL.filter((s) => !KEPT.has(s));
const SEEDS = ALL.filter((s) => KEPT.has(s) || OTHERS.indexOf(s) % 4 === 0);
for (let part = 0; part < 4; part++) {
  const seeds = SEEDS.filter((_, i) => i % 4 === part);
  test(`cloud sweep, seeds ${seeds.join(', ')}: every pair with a dropped or moved piece keeps its air, on the drawn outlines`, () => {
    const r = runSeeds(seeds);
    console.log(`cloud sweep air, seeds ${seeds.join(', ')}: ${r.drops} drops, ${r.checks} pairs checked, smallest exact gap ${r.smallest.toFixed(2)} px at ${r.smallestAt}`);
    assert.ok(r.drops > 0, 'no drops ran');
    assert.deepEqual(r.failures.slice(0, 5), [], `${r.failures.length} pairs under their air`);
  });
}
