// A bundle dropped alone in its cloud (its group's cloud, its subgroup's, its away cloud, or its little tethered cloud)
// takes that cloud with it. After the drop no two drawn clouds touch, the dropped bundle is exactly where the pointer
// left it, every cloud it lands on moves as a whole, and a cloud nothing touches does not move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout, FOLLOW, GROUP_TETHER, NO_TETHER, rectOf } from '../../web/layout.js';
import { blobPolygon, SUB_PAD } from '../../web/blobs.js';
import { crossingPairs, drawnGap, realOutlines } from './outlines.js';
import { overlappingPairs } from './sweep-board.js';
import { settle } from './sweep-helpers.js';

const W = 200, H = 110;
const card = (id, group, x, y, extra = {}) => ({
  id, group, subgroup: null, width: W, height: H, x, y, pinned: false, tether: NO_TETHER, ...extra,
});
const GROUPS = ['D', 'C', 'F', 'G'].map((id) => ({ id, title: id }));
const TARGET = { x: 660, y: 0 }; // where the dropped bundle goes: its cloud lands on the neighbour's, 40 px from its cards
const FAR = [card('g1', 'G', -3000, 0), card('g2', 'G', -2740, 0)]; // nothing touches these: they must not move
const link = (source, target) => ({ id: `${source}>${target}`, source, target, kind: 'blocked-by', resolved: false });

// The dropped bundle 'd', alone in its cloud, with what else is in its group, and where it starts.
const ALONE = {
  'group': () => [card('d', 'D', -900, 0)],
  'subgroup': () => [card('e', 'D', 380, 0, { subgroup: 'y' }), card('d', 'D', 380, 220, { subgroup: 'x' })],
  'away': () => [card('e', 'D', -900, 0, { subgroup: 'y' }), card('d', 'D', -900, 300, { subgroup: 'x' })],
  'tethered': () => [card('e', 'D', -900, 0, { subgroup: 'y' }), card('d', 'D', -900, 600, { subgroup: 'x', tether: GROUP_TETHER })],
};
const ALONE_AWAY = { 'away': ['D/x'] };

// The clouds the drop lands on: group C's body, a subgroup inside it, an away subgroup, or a tethered bundle's little cloud.
const NEIGHBOURS = {
  'body': [card('c1', 'C', 900, 0), card('c2', 'C', 1300, 0)],
  'subgroup': [card('c1', 'C', 900, 0, { subgroup: 'p' }), card('c3', 'C', 900, 150, { subgroup: 'p' }), card('c2', 'C', 1300, 0, { subgroup: 'q' })],
  'away': [card('c1', 'C', 900, 0, { subgroup: 'r' }), card('c3', 'C', 900, 150, { subgroup: 'r' }), card('c2', 'C', 1300, 0, { subgroup: 'q' })],
  'little': [card('t', 'C', 900, 0, { tether: GROUP_TETHER }), card('c2', 'C', 1900, 0)],
};
const NEIGHBOUR_AWAY = { 'away': ['C/r'] };
// The pieces of each neighbour that must move as one: every card of a piece moves by the same amount.
const PIECES = {
  'body': [['c1', 'c2']],
  'subgroup': [['c1', 'c3', 'c2']],
  'away': [['c1', 'c3'], ['c2']],
  'little': [['t'], ['c2']],
};

// The little cloud a tethered bundle draws round its card: the same outline armPath draws, as a polygon.
function littleOf(n) {
  const poly = blobPolygon([rectOf(n)], SUB_PAD);
  const xs = poly.map(([x]) => x), ys = poly.map(([, y]) => y);
  return { id: `little ${n.id}`, parent: null, bundles: 1, poly, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
}
// Every pair of clouds that touches as drawn: the groups' and subgroups' outlines, and each tethered bundle's little cloud.
function cloudClashes(nodes, groups, away) {
  const littles = nodes.filter((n) => n.group != null && n.tether !== NO_TETHER).map(littleOf);
  const out = [...crossingPairs(nodes, groups, away, 1)];
  littles.forEach((l, i) => {
    for (const o of [...realOutlines(nodes, groups, away), ...littles.slice(i + 1)]) {
      if (drawnGap(l, o) === 0) out.push(`${l.id}|${o.id}`);
    }
  });
  return out;
}

// Drags `n` to the target, drops it there and settles, as the pointer does.
function dropOn(layout, n, target) {
  layout.hold(n);
  layout.move(n, target.x, target.y);
  settle(layout);
  layout.release(n);
  settle(layout);
}

// Checks what a drop of the lone bundle `d` must leave: it is where the pointer dropped it, no cards or clouds touch,
// the neighbour's pieces each moved as a whole, and the far cloud did not move.
function assertDropLeaves(nodes, layout, before, neighbour, label) {
  const d = nodes.find((n) => n.id === 'd');
  assert.ok(Math.abs(d.x - TARGET.x) < 1e-6 && Math.abs(d.y - TARGET.y) < 1e-6,
    `${label}: the dropped bundle is at ${d.x}, ${d.y}, not where it was dropped`);
  assert.deepEqual(overlappingPairs(nodes), [], `${label}: cards overlap`);
  assert.deepEqual(cloudClashes(nodes, GROUPS, new Set(layout.away())), [], `${label}: clouds touch after the drop`);
  for (const piece of PIECES[neighbour]) {
    const moves = piece.map((id) => {
      const n = nodes.find((m) => m.id === id), b = before.get(id);
      return [n.x - b.x, n.y - b.y];
    });
    for (const [dx, dy] of moves) {
      assert.ok(Math.abs(dx - moves[0][0]) < 1e-6 && Math.abs(dy - moves[0][1]) < 1e-6,
        `${label}: ${piece.join(', ')} did not move as one piece`);
    }
  }
  for (const f of FAR) assert.deepEqual([nodes.find((m) => m.id === f.id).x, nodes.find((m) => m.id === f.id).y], [f.x, f.y], `${label}: ${f.id} moved`);
}

for (const alone of Object.keys(ALONE)) {
  for (const neighbour of Object.keys(NEIGHBOURS)) {
    test(`a bundle alone in its ${alone} cloud, dropped on a ${neighbour} cloud: no clouds touch, and the dropped bundle stays where it was dropped`, () => {
      const away = [...(ALONE_AWAY[alone] ?? []), ...(NEIGHBOUR_AWAY[neighbour] ?? [])];
      const nodes = [...ALONE[alone](), ...NEIGHBOURS[neighbour], ...FAR];
      const layout = createLayout({ reduced: true });
      layout.setGraph(nodes, [], GROUPS, away);
      settle(layout);
      const label = `${alone} dropped on ${neighbour}`;
      assert.deepEqual(cloudClashes(nodes, GROUPS, new Set(away)), [], `${label}: the board starts with clouds touching`);
      const before = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
      dropOn(layout, nodes.find((n) => n.id === 'd'), TARGET);
      assertDropLeaves(nodes, layout, before, neighbour, label);
    });
  }
}

test('a bundle alone in its cloud, dropped between two clouds: both move, each as a whole, and no clouds touch', () => {
  const nodes = [
    card('d', 'D', -900, 0), card('f1', 'F', 380, 0), card('f2', 'F', 80, 0), card('c1', 'C', 900, 0), card('c2', 'C', 1300, 0), ...FAR,
  ];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], GROUPS, []);
  settle(layout);
  assert.deepEqual(cloudClashes(nodes, GROUPS, new Set()), [], 'the board starts with clouds touching');
  const before = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  dropOn(layout, nodes.find((n) => n.id === 'd'), TARGET);
  const d = nodes.find((n) => n.id === 'd');
  assert.ok(Math.abs(d.x - TARGET.x) < 1e-6 && Math.abs(d.y - TARGET.y) < 1e-6, 'the dropped bundle is where it was dropped');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap');
  assert.deepEqual(cloudClashes(nodes, GROUPS, new Set()), [], 'clouds touch after the drop');
  for (const piece of [['f1', 'f2'], ['c1', 'c2']]) {
    const [a, b] = piece.map((id) => [nodes.find((m) => m.id === id), before.get(id)]);
    assert.ok(Math.abs((a[0].x - a[1].x) - (b[0].x - b[1].x)) < 1e-6 && Math.abs((a[0].y - a[1].y) - (b[0].y - b[1].y)) < 1e-6,
      `${piece.join(', ')} did not move as one piece`);
  }
});

// A drop's places are final at once, and saved so; only the drawing glides there, from where it was on the last drag frame.
test('a drop glides: the drawing stays where it was until settled, and the places saved are final at once', () => {
  const nodes = [card('d', 'D', -900, 0), card('c1', 'C', 900, 0), card('c2', 'C', 1300, 0), ...FAR];
  const layout = createLayout({ reduced: false });
  layout.setGraph(nodes, [], GROUPS, []);
  settle(layout);
  const d = nodes.find((n) => n.id === 'd');
  layout.hold(d);
  layout.move(d, TARGET.x, TARGET.y);
  settle(layout);
  const shown = nodes.map((n) => ({ x: n.x, y: n.y }));
  layout.release(d);
  assert.deepEqual(nodes.map((n) => ({ x: n.x, y: n.y })), shown, 'the drawing moved at once');
  const saved = nodes.map((n) => layout.placeOf(n));
  assert.ok(saved.some((p, i) => p.x !== shown[i].x || p.y !== shown[i].y), 'nothing moved, so there is no glide to test');
  settle(layout);
  assert.deepEqual(nodes.map((n) => ({ x: n.x, y: n.y })), saved.map((p) => ({ x: p.x, y: p.y })), 'the glide did not end where it was saved');
});

// A lone bundle's drag pulls its linked bundles softly, as before: a linked bundle in another cluster, with no cloud in the
// way, ends where the pull put it. The drop does not change that.
test('a linked bundle in another cluster stays where the soft pull put it when a lone bundle is dropped, with no cloud in the way', () => {
  const nodes = [card('d', 'D', -900, 0), card('f', 'F', -900, 600), ...FAR];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [link('d', 'f')], GROUPS, []);
  settle(layout);
  dropOn(layout, nodes.find((n) => n.id === 'd'), TARGET);
  const f = nodes.find((n) => n.id === 'f');
  const pulled = { x: -900 + FOLLOW * (TARGET.x + 900), y: 600 + FOLLOW * (TARGET.y - 0) };
  assert.ok(Math.abs(f.x - pulled.x) < 1e-6 && Math.abs(f.y - pulled.y) < 1e-6, `f is at ${f.x}, ${f.y}, not ${pulled.x}, ${pulled.y}`);
  assert.deepEqual(cloudClashes(nodes, GROUPS, new Set(layout.away())), [], 'clouds touch after the drop');
});

// The soft pull can carry a linked bundle's cloud over another cloud: the drop clears that, as it clears any cloud a drop
// lands on. The dropped bundle stays where it was dropped.
test('a linked bundle whose cloud the soft pull carries over another cloud: after the drop no clouds touch', () => {
  const nodes = [card('d', 'D', -900, 0), card('f', 'F', -300, 300), card('x', 'C', 550, 300), ...FAR];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [link('d', 'f')], GROUPS, []);
  settle(layout);
  assert.deepEqual(cloudClashes(nodes, GROUPS, new Set()), [], 'the board starts with clouds touching');
  dropOn(layout, nodes.find((n) => n.id === 'd'), TARGET);
  const d = nodes.find((n) => n.id === 'd');
  assert.ok(Math.abs(d.x - TARGET.x) < 1e-6 && Math.abs(d.y - TARGET.y) < 1e-6, 'the dropped bundle is where it was dropped');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap');
  assert.deepEqual(cloudClashes(nodes, GROUPS, new Set(layout.away())), [], 'clouds touch after the drop');
});
