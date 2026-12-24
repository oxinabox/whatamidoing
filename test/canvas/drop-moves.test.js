// The drop checker excuses the soft pull's move only for the bundles the drop really pulls: its linked, unpinned neighbours.
// Codex round 2: a card with no link that moves by the pull's vector is a fault, not the drag's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropMoves, followersOf } from './drop-moves.js';

const groups = [{ id: 'G', title: 'G' }];
const card = (id, x) => ({ id, group: 'G', subgroup: 'S', x, y: 0, width: 200, height: 110, pinned: false });
const link = (source, target) => ({ id: `${source}>${target}`, source, target, kind: 'blocked-by', resolved: false });
const snapOf = (nodes) => new Map(nodes.map((m) => [m.id, { id: m.id, x: m.x, y: m.y, group: m.group, subgroup: m.subgroup }]));

// A, B and C in one subgroup at rest. A is dragged to -200; B moves to 320, which is 40% of A's move and so the soft pull's move.
function dragged() {
  const before = [card('A', 0), card('B', 400), card('C', 800)];
  const snap = snapOf(before);
  const nodes = before.map((m) => ({ ...m }));
  nodes[0].x = -200;
  nodes[1].x = 320;
  return { snap, nodes };
}

test('a card with no link that moves by the soft pull\'s vector is reported: the drop did not pull it', () => {
  const { snap, nodes } = dragged();
  const { faults } = dropMoves(snap, nodes, groups, nodes[0], new Set(), []);
  assert.ok(faults.some((f) => f.startsWith('B ')), `expected B to be reported, got ${JSON.stringify(faults)}`);
});

test('a linked card that moves by the soft pull\'s vector is excused: the drop pulled it', () => {
  const { snap, nodes } = dragged();
  const followers = followersOf(nodes, [link('A', 'B')], nodes[0]);
  assert.deepEqual(followers.map((m) => m.id), ['B']);
  assert.deepEqual(dropMoves(snap, nodes, groups, nodes[0], new Set(), followers).faults, []);
});

test('a linked card that is pinned is not a follower', () => {
  const { nodes } = dragged();
  nodes[1].pinned = true;
  assert.deepEqual(followersOf(nodes, [link('A', 'B')], nodes[0]), []);
});
