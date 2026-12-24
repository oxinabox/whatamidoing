// Two boards from sawyer's two-tab search (seeds 65 and 116, 240 px cards), as literal data: each bundle's centre before the drag,
// and the bundle drag that made a crossing. After the drop nothing may cross, and a reload of the places it leaves moves nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout, NO_TETHER } from '../../web/layout.js';
import { crossingPairs } from './outlines.js';
import { settle } from './sweep-helpers.js';

const node = (id, group, subgroup, width, height, x, y, pinned = false) => ({
  id, group, subgroup, width, height, x, y, pinned, tether: NO_TETHER, changed: false,
});
const GROUPS = [{ id: 'G', title: 'G' }, { id: 'H', title: 'H' }, { id: 'K', title: 'K' }];

// Lays the board out as the page does when it is opened: the saved places, settled once.
function openAt(nodes) {
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], GROUPS);
  layout.separate();
  settle(layout);
  return layout;
}

// Drags `id` by (dx, dy) as one bundle drag, drops it, and returns the layout.
function drop(nodes, id, dx, dy) {
  const layout = openAt(nodes);
  const n = nodes.find((m) => m.id === id);
  layout.hold(n);
  layout.move(n, n.x + dx, n.y + dy);
  settle(layout);
  layout.release(n);
  settle(layout);
  return layout;
}

// A plain reload of the places the drop left: each bundle as saved, pinned where the drop put it. The board is the same, so
// nothing is settled (as the page does when the board it shows is the one it saved).
function reload(nodes) {
  const again = nodes.map((m) => node(m.id, m.group, m.subgroup, m.width, m.height, m.x, m.y, m.pinned));
  const layout = createLayout({ reduced: true });
  layout.setGraph(again, [], GROUPS);
  layout.separate({ same: true });
  settle(layout);
  return { again, away: new Set(layout.away()) };
}

const away = new Set();

test('seed 65: a bundle dragged onto another group\'s cloud leaves no cloud crossing, and a reload keeps it clear', () => {
  const nodes = [
    node('c1', 'K', null, 240, 140, -367.09, -89.73),
    node('c2', 'K', null, 240, 313, -643.08, -85.24),
    node('c3', 'G', null, 240, 262, 70.27, -408.33),
    node('c4', 'H', 's1', 240, 125, 188.9, 78.79),
  ];
  assert.deepEqual(crossingPairs(nodes, GROUPS, away, 1, { exact: true }), [], 'the board starts clear');
  const layout = drop(nodes, 'c3', -144.71, 53.82);
  assert.deepEqual(crossingPairs(nodes, GROUPS, new Set(layout.away()), 1, { exact: true }), [], 'after the drop: nothing crosses');
  const dropped = nodes.map((m) => [m.x, m.y]);
  const { again, away: awayAgain } = reload(nodes);
  assert.deepEqual(crossingPairs(again, GROUPS, awayAgain, 1, { exact: true }), [], 'after a reload: nothing crosses');
  assert.deepEqual(again.map((m) => [m.x, m.y]), dropped, 'after a reload: nothing moved');
});

test('seed 116: a bundle dragged into a cloud of another group leaves no cloud crossing, and a reload keeps it clear', () => {
  const nodes = [
    node('c0', 'K', 's1', 240, 143, 708.46, 19.92),
    node('c1', 'H', 's1', 240, 221, -116.58, -447.35, true),
    node('c3', 'K', 's1', 240, 358, 432.47, 24.06),
    node('c4', 'G', 's2', 240, 396, -67.39, -994.44),
    node('c5', 'K', null, 240, 359, -0.89, 23.19),
    node('c6', 'G', 's2', 240, 236, -363.61, -996.94),
  ];
  assert.deepEqual(crossingPairs(nodes, GROUPS, away, 1, { exact: true }), [], 'the board starts clear');
  const layout = drop(nodes, 'c5', 32.78, -91.73);
  assert.deepEqual(crossingPairs(nodes, GROUPS, new Set(layout.away()), 1, { exact: true }), [], 'after the drop: nothing crosses');
  const dropped = nodes.map((m) => [m.x, m.y]);
  const { again, away: awayAgain } = reload(nodes);
  assert.deepEqual(crossingPairs(again, GROUPS, awayAgain, 1, { exact: true }), [], 'after a reload: nothing crosses');
  assert.deepEqual(again.map((m) => [m.x, m.y]), dropped, 'after a reload: nothing moved');
});
