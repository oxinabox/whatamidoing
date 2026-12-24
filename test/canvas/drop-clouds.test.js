// A bundle dropped alone in its cloud (its group's cloud or its subgroup's) takes that cloud with it. After the drop no two
// drawn clouds touch, the dropped bundle is exactly where the pointer left it, every cloud it lands on moves as a whole, and
// a cloud nothing touches does not move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout, FOLLOW } from '../../web/layout.js';
import { cloudClashes } from './clashes.js';
import { overlappingPairs } from './sweep-board.js';
import { settle } from './sweep-helpers.js';
import { realOutlines } from './outlines.js';
import { insidePolygon } from '../../web/blobs.js';

const W = 200, H = 110;
const card = (id, group, x, y, extra = {}) => ({
  id, group, subgroup: null, width: W, height: H, x, y, pinned: false, ...extra,
});
const GROUPS = ['D', 'C', 'F', 'G'].map((id) => ({ id, title: id }));
const TARGET = { x: 660, y: 0 }; // where the dropped bundle goes: its cloud lands on the neighbour's, 40 px from its cards
const FAR = () => [card('g1', 'G', -3000, 0), card('g2', 'G', -2740, 0)]; // nothing touches these: they must not move
const link = (source, target) => ({ id: `${source}>${target}`, source, target, kind: 'blocked-by', resolved: false });

// The dropped bundle 'd', alone in its cloud, with what else is in its group, and where it starts.
const ALONE = {
  'group': () => [card('d', 'D', -900, 0)],
  'subgroup': () => [card('e', 'D', 380, 0, { subgroup: 'y' }), card('d', 'D', 380, 220, { subgroup: 'x' })],
};

// The clouds the drop lands on: group C's body, or a subgroup inside it.
const NEIGHBOURS = {
  'body': () => [card('c1', 'C', 900, 0), card('c2', 'C', 1300, 0)],
  'subgroup': () => [card('c1', 'C', 900, 0, { subgroup: 'p' }), card('c3', 'C', 900, 150, { subgroup: 'p' }), card('c2', 'C', 1300, 0, { subgroup: 'q' })],
};
// The pieces of each neighbour that must move as one: every card of a piece moves by the same amount.
const PIECES = {
  'body': [['c1', 'c2']],
  'subgroup': [['c1', 'c3', 'c2']],
};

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
function assertDropLeaves(nodes, before, neighbour, label) {
  const d = nodes.find((n) => n.id === 'd');
  assert.ok(Math.abs(d.x - TARGET.x) < 1e-6 && Math.abs(d.y - TARGET.y) < 1e-6,
    `${label}: the dropped bundle is at ${d.x}, ${d.y}, not where it was dropped`);
  assert.deepEqual(overlappingPairs(nodes), [], `${label}: cards overlap`);
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], `${label}: clouds touch after the drop`);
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
  for (const f of FAR()) { const m = nodes.find((n) => n.id === f.id); assert.deepEqual([m.x, m.y], [before.get(f.id).x, before.get(f.id).y], `${label}: ${f.id} moved`); }
}

for (const alone of Object.keys(ALONE)) {
  for (const neighbour of Object.keys(NEIGHBOURS)) {
    test(`a bundle alone in its ${alone} cloud, dropped on a ${neighbour} cloud: no clouds touch, and the dropped bundle stays where it was dropped`, () => {
      const nodes = [...ALONE[alone](), ...NEIGHBOURS[neighbour](), ...FAR()];
      const layout = createLayout({ reduced: true });
      layout.setGraph(nodes, [], GROUPS);
      settle(layout);
      const label = `${alone} dropped on ${neighbour}`;
      assert.deepEqual(cloudClashes(nodes, GROUPS), [], `${label}: the board starts with clouds touching`);
      const before = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
      dropOn(layout, nodes.find((n) => n.id === 'd'), TARGET);
      assertDropLeaves(nodes, before, neighbour, label);
    });
  }
}

test('a bundle alone in its cloud, dropped between two clouds: both move, each as a whole, and no clouds touch', () => {
  const nodes = [
    card('d', 'D', -900, 0), card('f1', 'F', 380, 0), card('f2', 'F', 80, 0), card('c1', 'C', 900, 0), card('c2', 'C', 1300, 0), ...FAR(),
  ];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], GROUPS);
  settle(layout);
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'the board starts with clouds touching');
  const before = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  dropOn(layout, nodes.find((n) => n.id === 'd'), TARGET);
  const d = nodes.find((n) => n.id === 'd');
  assert.ok(Math.abs(d.x - TARGET.x) < 1e-6 && Math.abs(d.y - TARGET.y) < 1e-6, 'the dropped bundle is where it was dropped');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap');
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch after the drop');
  for (const piece of [['f1', 'f2'], ['c1', 'c2']]) {
    const [a, b] = piece.map((id) => [nodes.find((m) => m.id === id), before.get(id)]);
    assert.ok(Math.abs((a[0].x - a[1].x) - (b[0].x - b[1].x)) < 1e-6 && Math.abs((a[0].y - a[1].y) - (b[0].y - b[1].y)) < 1e-6,
      `${piece.join(', ')} did not move as one piece`);
  }
});

// A drop's places are final at once, and saved so; only the drawing glides there, from where it was on the last drag frame.
test('a drop glides: the drawing eases to the places during the drag, and a release changes nothing but the pins', () => {
  const nodes = [card('d', 'D', -900, 0), card('c1', 'C', 900, 0), card('c2', 'C', 1300, 0), ...FAR()];
  const layout = createLayout({ reduced: false });
  layout.setGraph(nodes, [], GROUPS);
  settle(layout);
  const d = nodes.find((n) => n.id === 'd');
  const c1 = nodes.find((n) => n.id === 'c1');
  const was = { x: c1.x, y: c1.y };
  layout.hold(d);
  layout.move(d, TARGET.x, TARGET.y);
  layout.step(4); // the first frame: the drawing starts to ease
  const goal = layout.placeOf(c1);
  assert.ok(goal.x !== was.x || goal.y !== was.y, 'the drop moved nothing, so there is no glide to test');
  assert.ok(Math.abs(c1.x - goal.x) > 0.5 || Math.abs(c1.y - goal.y) > 0.5, 'the drawing is already at its goal');
  settle(layout);
  const shown = nodes.map((n) => ({ x: n.x, y: n.y }));
  assert.deepEqual(nodes.map((n) => ({ x: layout.placeOf(n).x, y: layout.placeOf(n).y })), shown, 'the drawing did not end at the places');
  layout.release(d);
  assert.deepEqual(nodes.map((n) => ({ x: n.x, y: n.y })), shown, 'the release moved the drawing');
  assert.deepEqual(nodes.map((n) => ({ x: layout.placeOf(n).x, y: layout.placeOf(n).y })), shown, 'the release moved the places');
  assert.ok(d.pinned, 'the dropped bundle is not pinned');
});

// A lone bundle's drag pulls its linked bundles softly, as before: a linked bundle in another cluster, with no cloud in the
// way, ends where the pull put it. The drop does not change that.
test('a linked bundle in another cluster stays where the soft pull put it when a lone bundle is dropped, with no cloud in the way', () => {
  const nodes = [card('d', 'D', -900, 0), card('f', 'F', -900, 600), ...FAR()];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [link('d', 'f')], GROUPS);
  settle(layout);
  dropOn(layout, nodes.find((n) => n.id === 'd'), TARGET);
  const f = nodes.find((n) => n.id === 'f');
  const pulled = { x: -900 + FOLLOW * (TARGET.x + 900), y: 600 + FOLLOW * (TARGET.y - 0) };
  assert.ok(Math.abs(f.x - pulled.x) < 1e-6 && Math.abs(f.y - pulled.y) < 1e-6, `f is at ${f.x}, ${f.y}, not ${pulled.x}, ${pulled.y}`);
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch after the drop');
});

// The soft pull can carry a linked bundle's cloud over another cloud: the drop clears that, as it clears any cloud a drop
// lands on. The dropped bundle stays where it was dropped.
test('a linked bundle whose cloud the soft pull carries over another cloud: after the drop no clouds touch', () => {
  const nodes = [card('d', 'D', -900, 0), card('f', 'F', -300, 300), card('x', 'C', 550, 300), ...FAR()];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [link('d', 'f')], GROUPS);
  settle(layout);
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'the board starts with clouds touching');
  dropOn(layout, nodes.find((n) => n.id === 'd'), TARGET);
  const d = nodes.find((n) => n.id === 'd');
  assert.ok(Math.abs(d.x - TARGET.x) < 1e-6 && Math.abs(d.y - TARGET.y) < 1e-6, 'the dropped bundle is where it was dropped');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap');
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch after the drop');
});

// Far drops: a bundle dropped 1500 px from its group stays where it was dropped, and the cloud it is in grows to hold it.
const FAR_AT = { x: 600, y: 0 }; // 1500 px from the cards of group D at x = -900
const bodyOf = (nodes, id) => realOutlines(nodes, GROUPS).find((o) => o.id === id && o.parent == null);
const at = (nodes, id) => nodes.find((n) => n.id === id);

test('a bundle dropped 1500 px from its group stays where it was dropped, and its group cloud grows to hold it', () => {
  const nodes = [card('d', 'D', -900, 0), card('e', 'D', -660, 0), ...FAR()];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], GROUPS);
  settle(layout);
  const widthBefore = bodyOf(nodes, 'D').box.x1 - bodyOf(nodes, 'D').box.x0;
  dropOn(layout, at(nodes, 'd'), FAR_AT);
  const d = at(nodes, 'd');
  assert.ok(Math.abs(d.x - FAR_AT.x) < 1e-6 && Math.abs(d.y - FAR_AT.y) < 1e-6, `d is at ${d.x}, ${d.y}, not where it was dropped`);
  assert.ok(insidePolygon([d.x, d.y], bodyOf(nodes, 'D').poly), 'the cloud of D holds the dropped bundle');
  assert.ok(bodyOf(nodes, 'D').box.x1 - bodyOf(nodes, 'D').box.x0 > widthBefore, 'the cloud grew');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap');
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch after the drop');
});

test('a cluster lying between a far-dropped bundle and its group moves out as a whole, and nothing crosses', () => {
  const nodes = [card('d', 'D', -900, 0), card('f1', 'F', 380, 0), card('f2', 'F', 80, 0), ...FAR()];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], GROUPS);
  settle(layout);
  const before = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  dropOn(layout, at(nodes, 'd'), FAR_AT);
  assert.ok(insidePolygon([FAR_AT.x, FAR_AT.y], bodyOf(nodes, 'D').poly), 'the cloud of D holds the dropped bundle');
  const [f1, f2] = ['f1', 'f2'].map((id) => [at(nodes, id).x - before.get(id).x, at(nodes, id).y - before.get(id).y]);
  assert.ok(Math.abs(f1[0] - f2[0]) < 1e-6 && Math.abs(f1[1] - f2[1]) < 1e-6, 'f1 and f2 moved by different amounts');
  assert.ok(Math.hypot(f1[0], f1[1]) > 0, 'the cluster moved');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap');
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch after the drop');
});

test('a subgroup bundle dropped 1500 px from its group: its subgroup cloud holds it, the cluster in between moves out whole, and nothing crosses', () => {
  const nodes = [card('e', 'D', -900, 0, { subgroup: 'y' }), card('d', 'D', -900, 300, { subgroup: 'x' }), card('f1', 'F', 380, 0), card('f2', 'F', 80, 0), ...FAR()];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], GROUPS);
  settle(layout);
  const before = new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  dropOn(layout, at(nodes, 'd'), { x: FAR_AT.x, y: 300 });
  const d = at(nodes, 'd');
  assert.ok(Math.abs(d.x - FAR_AT.x) < 1e-6 && Math.abs(d.y - 300) < 1e-6, `d is at ${d.x}, ${d.y}, not where it was dropped`);
  const sub = realOutlines(nodes, GROUPS).filter((o) => o.parent === 'D' && insidePolygon([d.x, d.y], o.poly));
  assert.equal(sub.length, 1, 'the subgroup cloud of x holds the dropped bundle');
  const [f1, f2] = ['f1', 'f2'].map((id) => [at(nodes, id).x - before.get(id).x, at(nodes, id).y - before.get(id).y]);
  assert.ok(Math.abs(f1[0] - f2[0]) < 1e-6 && Math.abs(f1[1] - f2[1]) < 1e-6, 'f1 and f2 moved by different amounts');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap');
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch after the drop');
});

test('after a far drop, a reload and a refresh with the same board move nothing', () => {
  const nodes = [card('d', 'D', -900, 0), card('e', 'D', -660, 0), ...FAR()];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], GROUPS);
  settle(layout);
  dropOn(layout, at(nodes, 'd'), FAR_AT);
  const dropped = nodes.map((n) => [n.x, n.y]);
  const again = nodes.map((n) => ({ ...n }));
  const reloaded = createLayout({ reduced: true });
  reloaded.setGraph(again, [], GROUPS);
  reloaded.separate();
  settle(reloaded);
  assert.deepEqual(again.map((n) => [n.x, n.y]), dropped, 'the reload moved something');
  reloaded.setGraph(again, [], GROUPS);
  reloaded.separate();
  settle(reloaded);
  assert.deepEqual(again.map((n) => [n.x, n.y]), dropped, 'the refresh moved something');
});

test('dragging the far bundle back makes its group cloud small again', () => {
  const nodes = [card('d', 'D', -900, 0), card('e', 'D', -660, 0), ...FAR()];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], GROUPS);
  settle(layout);
  const widthAtStart = bodyOf(nodes, 'D').box.x1 - bodyOf(nodes, 'D').box.x0;
  dropOn(layout, at(nodes, 'd'), FAR_AT);
  const widthFar = bodyOf(nodes, 'D').box.x1 - bodyOf(nodes, 'D').box.x0;
  assert.ok(widthFar > widthAtStart, 'the cloud grew for the far bundle');
  dropOn(layout, at(nodes, 'd'), { x: -900, y: 0 });
  const widthBack = bodyOf(nodes, 'D').box.x1 - bodyOf(nodes, 'D').box.x0;
  assert.ok(Math.abs(widthBack - widthAtStart) < 1e-6, `the cloud is ${widthBack} px wide, not ${widthAtStart} px as it was`);
  assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch after the drop back');
});
