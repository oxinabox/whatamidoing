import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blobsFor,
  createLayout,
  fitRect,
  frameBoth,
  GAP,
  hintSpots,
  placeNew,
  rectOf,
  splitMembers,
  startSpots,
  TETHER,
} from '../../web/layout.js';
import { GROUP_PAD, hull, SUB_PAD } from '../../web/blobs.js';

const W = 200, H = 110;
const card = (id, group, x, y, extra = {}) => ({
  id, group, subgroup: null, width: W, height: H, x, y, fx: null, fy: null, pinned: false, held: false, ...extra,
});
const groups = (...ids) => ids.map((id) => ({ id, title: id }));

function overlapping(a, b, gap = 0) {
  const ra = rectOf(a), rb = rectOf(b);
  return ra.x < rb.x + rb.width + gap && rb.x < ra.x + ra.width + gap && ra.y < rb.y + rb.height + gap && rb.y < ra.y + ra.height + gap;
}

// A blob's outline is the convex hull of its core points, grown by a radius (see blobShape). Two outlines
// overlap exactly when the hulls are closer than the two radii added together, so that is what is measured.
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function segmentDistance(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
// A single card's hull is a segment, which has no inside.
const insideHull = (p, hullPts) => hullPts.length >= 3
  && hullPts.every((a, i) => cross(a, hullPts[(i + 1) % hullPts.length], p) >= 0);
function hullDistance(P, Q) {
  if (P.some((p) => insideHull(p, Q)) || Q.some((q) => insideHull(q, P))) return 0;
  let best = Infinity;
  for (const [X, Y] of [[P, Q], [Q, P]]) {
    for (const p of X) for (let i = 0; i < Y.length; i++) best = Math.min(best, segmentDistance(p, Y[i], Y[(i + 1) % Y.length]));
  }
  return best;
}
function outlineOf(rects, pad) {
  const pts = [], reaches = [];
  for (const r of rects) {
    const q = Math.min(r.width, r.height) / 2;
    reaches.push(Math.SQRT2 * q);
    pts.push([r.x + q, r.y + q], [r.x + r.width - q, r.y + q], [r.x + q, r.y + r.height - q], [r.x + r.width - q, r.y + r.height - q]);
  }
  return { hull: hull(pts), radius: Math.max(...reaches) + pad };
}
// The blob pairs (not parent and child) whose outlines overlap, as the page draws them.
function outlinesClash(nodes, groupList) {
  const list = blobsFor(nodes, groupList).filter((b) => b.rects.length).map((b) => ({
    id: b.id, parent: b.parent, ...outlineOf(b.rects, b.parent === null ? GROUP_PAD : SUB_PAD),
  }));
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.id === b.parent || b.id === a.parent) continue;
    if (hullDistance(a.hull, b.hull) < a.radius + b.radius) return `${a.id} and ${b.id}`;
  }
  return null;
}

// Runs the layout until it comes to rest, as the page does over frames.
function restLayout(layout) {
  let guard = 0;
  while (layout.step(1000)) {
    if (++guard > 5000) throw new Error('the layout never came to rest');
  }
}
// Runs a few ticks while a card is held.
function ticks(layout, n = 40) {
  for (let i = 0; i < n; i++) layout.step(0);
}

test('the first layout leaves no card overlapping another', () => {
  const nodes = Array.from({ length: 24 }, (_, i) => card(`n${i}`, i % 2 ? 'a' : 'b', 100 + (i % 3), 100 + (i % 2)));
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('a', 'b'));
  layout.loosen(nodes);
  restLayout(layout);
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    assert.equal(overlapping(nodes[i], nodes[j], GAP - 1), false, `${nodes[i].id} and ${nodes[j].id} overlap`);
  }
});

test('two groups that start on top of each other end with apart blobs', () => {
  const nodes = [card('a', 'A', 0, 0), card('b', 'B', 240, 0)];
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('A', 'B'));
  layout.loosen(nodes);
  restLayout(layout);
  assert.equal(outlinesClash(nodes, groups('A', 'B')), null);
});

test('subgroups of one group do not overlap each other after the first layout', () => {
  const nodes = [
    ...[0, 1, 2, 3].map((i) => card(`x${i}`, 'g', 0 + (i % 2) * 210, 0 + Math.floor(i / 2) * 120, { subgroup: 'repo-x' })),
    ...[0, 1, 2, 3].map((i) => card(`y${i}`, 'g', 230 + (i % 2) * 210, 0 + Math.floor(i / 2) * 120, { subgroup: 'repo-y' })),
  ];
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('g'));
  layout.loosen(nodes);
  restLayout(layout);
  assert.equal(outlinesClash(nodes, groups('g')), null);
});

test('startSpots puts the cards of one subgroup close together', () => {
  const nodes = [
    ...[0, 1, 2].map((i) => card(`x${i}`, 'g', 0, 0, { subgroup: 'x' })),
    ...[0, 1, 2].map((i) => card(`y${i}`, 'g', 0, 0, { subgroup: 'y' })),
  ];
  startSpots(nodes, groups('g'));
  const mean = (list) => ({ x: list.reduce((s, n) => s + n.x, 0) / list.length, y: list.reduce((s, n) => s + n.y, 0) / list.length });
  const xs = nodes.filter((n) => n.subgroup === 'x'), ys = nodes.filter((n) => n.subgroup === 'y');
  const gap = Math.hypot(mean(xs).x - mean(ys).x, mean(xs).y - mean(ys).y);
  assert.ok(gap > 200, 'the two subgroups start apart');
  assert.ok(xs.every((n) => Math.hypot(n.x - mean(xs).x, n.y - mean(xs).y) < 300), 'one subgroup starts together');
});

test('a dropped card stays where it was put and pushes the card it lands on aside', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 300, 0);
  const layout = createLayout();
  layout.setGraph([a, b], [], groups('g'));
  layout.loosen([a, b]);
  restLayout(layout);
  const target = { x: b.x, y: b.y };
  layout.hold(a);
  layout.move(a, target.x, target.y); // on top of b
  ticks(layout);
  layout.release(a);
  restLayout(layout);
  assert.equal(a.x, target.x);
  assert.equal(a.y, target.y);
  assert.equal(a.pinned, true);
  assert.equal(overlapping(a, b, GAP - 1), false, 'the card that was landed on was pushed aside');
});

test('cards far from a drag do not move at all', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 240, 0), far = card('far', 'h', 3000, 3000);
  const layout = createLayout();
  layout.setGraph([a, b, far], [{ source: 'a', target: 'b' }], groups('g', 'h'));
  layout.loosen([a, b, far]);
  restLayout(layout);
  const before = [far.x, far.y];
  layout.hold(a);
  layout.move(a, 500, 80);
  ticks(layout, 120);
  layout.release(a);
  restLayout(layout);
  assert.deepEqual([far.x, far.y], before);
});

test('a card dropped far outside its group leaves the blob and keeps a tether, and the blobs stay apart', () => {
  const members = [0, 1, 2, 3, 4].map((i) => card(`a${i}`, 'A', 100 + (i % 3) * 220, 100 + Math.floor(i / 3) * 130));
  const others = [0, 1, 2, 3, 4].map((i) => card(`b${i}`, 'B', 900 + (i % 3) * 220, 100 + Math.floor(i / 3) * 130));
  const nodes = [...members, ...others];
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('A', 'B'));
  layout.loosen(nodes);
  restLayout(layout);
  const drag = members[0];
  layout.hold(drag);
  layout.move(drag, 1800, 500);
  ticks(layout);
  layout.release(drag);
  restLayout(layout);
  const [blobA] = blobsFor(nodes, groups('A', 'B')).filter((b) => b.id === 'A');
  assert.equal(blobA.tethers.length, 1, 'the far card keeps its tether');
  assert.equal(blobA.rects.length, 4);
  assert.equal(outlinesClash(nodes, groups('A', 'B')), null, 'no overlapping blobs after the far drag');
});

test('a dropped card that lands in another blob leaves the blobs apart', () => {
  const members = [0, 1, 2, 3, 4].map((i) => card(`a${i}`, 'A', 100 + (i % 3) * 220, 100 + Math.floor(i / 3) * 130));
  const others = [0, 1, 2, 3, 4].map((i) => card(`b${i}`, 'B', 900 + (i % 3) * 220, 100 + Math.floor(i / 3) * 130));
  const nodes = [...members, ...others];
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('A', 'B'));
  layout.loosen(nodes);
  restLayout(layout);
  const drag = members[0];
  const landOn = { x: others[0].x, y: others[0].y };
  layout.hold(drag);
  layout.move(drag, landOn.x, landOn.y); // onto the first card of B
  ticks(layout, 120);
  layout.release(drag);
  restLayout(layout);
  assert.equal(drag.pinned, true);
  assert.equal(outlinesClash(nodes, groups('A', 'B')), null, 'no overlapping blobs after the drop');
});

test('a tether survives moving the other card of its group', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 240, 0);
  const layout = createLayout();
  layout.setGraph([a, b], [], groups('g'));
  layout.loosen([a, b]);
  restLayout(layout);
  layout.hold(a);
  layout.move(a, 1000, 0);
  ticks(layout);
  layout.release(a);
  restLayout(layout);
  layout.hold(b);
  layout.move(b, 140, 60);
  ticks(layout);
  layout.release(b);
  restLayout(layout);
  const [blob] = blobsFor([a, b], groups('g'));
  assert.deepEqual(blob.tethers.map((r) => r.x), [rectOf(a).x], 'a is still tethered');
  assert.equal(blob.rects.length, 1, 'b is inside the blob');
});

test('the link pull goes back to rest after a drop', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 240, 0);
  const layout = createLayout();
  layout.setGraph([a, b], [{ source: 'a', target: 'b' }], groups('g'));
  layout.hold(a);
  assert.equal(layout.state().boost, 0.6, 'a held card pulls its links harder');
  layout.setGraph([a, b], [{ source: 'a', target: 'b' }], groups('g'));
  assert.equal(layout.state().boost, 0.6, 'a refresh during the drag keeps the pull');
  layout.release(a);
  assert.equal(layout.state().boost, 0.05, 'the pull is back at rest after the drop');
  restLayout(layout);
});

test('a new card is placed near its group without overlapping, and blobs stay apart', () => {
  const group = [0, 1, 2].map((i) => card(`g${i}`, 'g', 0 + i * 220, 0));
  const other = card('h0', 'h', 1100, 0);
  const nodes = [...group, other];
  const fresh = card('new', 'g', 0, 0);
  const spot = placeNew(fresh, nodes, groups('g', 'h'));
  const placed = { ...fresh, ...spot };
  const all = [...nodes, placed];
  assert.equal(all.some((n) => n !== placed && overlapping(n, placed, GAP - 1)), false, 'no card overlaps the new one');
  const mid = { x: 220, y: 0 };
  assert.ok(Math.hypot(spot.x - mid.x, spot.y - mid.y) < 500, 'the new card is near its group');
  assert.equal(outlinesClash(all, groups('g', 'h')), null, 'the group blobs stay apart');
});

test('edge hints on one edge are spread out and sit on the side of their group', () => {
  const size = { width: 1440, height: 900 };
  const targets = [
    { id: 'a', x: -300, y: 440, w: 120 },
    { id: 'b', x: -300, y: 450, w: 120 },
    { id: 'c', x: -300, y: 460, w: 120 },
    { id: 'far-right', x: 2000, y: 450, w: 120 },
  ];
  const spots = hintSpots(targets, size);
  const left = ['a', 'b', 'c'].map((id) => spots.get(id));
  assert.ok(left.every((p) => p.x === 16), 'they sit on the left edge');
  const ys = left.map((p) => p.y).sort((p, q) => p - q);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] >= 30 + 8, 'hints on one edge do not overlap');
  assert.equal(spots.get('far-right').x, size.width - 16 - 120, 'a group on the right sits on the right edge');
});

test('a followed link frames both ends at a readable size, or refuses to', () => {
  const size = { width: 1440, height: 900 };
  const near = { x: 0, y: 0, width: W, height: H };
  const far = { x: 6000, y: 2500, width: W, height: H };
  assert.equal(frameBoth(near, far, size, 0.9), null, 'too far apart to frame both at a readable size');
  const pair = frameBoth(near, { x: 500, y: 60, width: W, height: H }, size, 0.9);
  assert.ok(pair && pair.k >= 0.9, 'a near pair frames at a readable size');
  const view = fitRect(far, size, { maxK: 1 });
  assert.ok(view.k > 0);
});

test('blob pads are the ones the page draws with', () => {
  assert.equal(GROUP_PAD, 44);
  assert.equal(SUB_PAD, 8);
  assert.equal(TETHER, 260);
  const lone = [card('a', 'g', 900, 0, { pinned: true, fx: 900, fy: 0 })];
  assert.equal(splitMembers(lone).inside.length, 1, 'a lone dropped card is its own anchor, so it stays inside');
});
