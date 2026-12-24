// Ungrouped cards: a drop takes back only the movement of a card that need not move. Each ungrouped card is a unit of its own, so two
// cards that move by the same vector but belong to no body are not taken back, or checked, together. Found in review of combine-3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout } from '../../web/layout.js';
import { dropMoves } from './drop-moves.js';
import { settle } from './sweep-helpers.js';

const loose = (id, x) => ({ id, group: null, subgroup: null, width: 200, height: 110, x, y: 0, pinned: false });
const snapOf = (nodes) => new Map(nodes.map((m) => [m.id, { id: m.id, x: m.x, y: m.y, group: m.group, subgroup: m.subgroup }]));

test('three ungrouped cards at 0, 500 and 1000: dropping the first at 500 leaves the third where it was', () => {
  const nodes = [loose('a', 0), loose('b', 500), loose('c', 1000)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], []);
  layout.separate();
  settle(layout);
  layout.hold(nodes[0]);
  layout.move(nodes[0], 500, 0);
  settle(layout);
  layout.release(nodes[0]);
  settle(layout);
  assert.equal(nodes[2].x, 1000, `c need not move, but it is at ${nodes[2].x}`);
});

test('three ungrouped cards that moved by one vector: the one that need not move is reported', () => {
  const before = [loose('a', 0), loose('b', 500), loose('c', 1000)];
  const nodes = [loose('a', 500), loose('b', 710), loose('c', 1210)];
  const { faults } = dropMoves(snapOf(before), nodes, [], nodes[0], new Set(), []);
  assert.ok(faults.some((f) => f.startsWith('c ')), `c should be reported, got ${JSON.stringify(faults)}`);
});
