// A crossing between two subgroups of one body (a one-card subgroup over its sibling) is written into the saved records,
// as a drop leaves it. A plain reload moves nothing, and it survives. A refresh that grows a bundle in another cluster
// settles the body inside, and the crossing is gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fake-dom.js';
import { createPositionStore } from '../../web/layout.js';
import { bundleLayoutNodes, singles } from './sweep-board.js';
import { drawnOverlaps, memoryStorage, mount } from './sweep-helpers.js';

const env = installDom();
const GROUPS = [{ id: 'G', title: 'G' }, { id: 'H', title: 'H' }];
const card = (id, group, subgroup, extra = {}) => ({
  id, kind: 'ticket', title: id, url: `https://example.test/${id}`, group, subgroup, width: 240, height: 120, ...extra,
});
// Group G: `a` alone in subgroup S1, and `b` and `c` in S2. Group H: `h`, with no subgroup, which a PR joins later.
const CARDS = [card('a', 'G', 'S1'), card('b', 'G', 'S2'), card('c', 'G', 'S2'), card('h', 'H', null)];
const PLACES = { a: [0, 0], b: [300, 0], c: [300, 200], h: [900, 0] };
const boardOf = (nodes, bundles = singles(nodes)) => ({ builtAt: '2026-12-22T10:00:00Z', sources: {}, groups: GROUPS, bundles, nodes, links: [] });

// Writes each card's place as a pinned save, as a drag leaves it: [x, y, pinned, tether, home, width, height, away].
function savePlaces(storage, board, places) {
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  createPositionStore(storage).save({
    view: { x: 0, y: 0, k: 1 },
    nodes: Object.fromEntries(Object.entries(places).map(([id, [x, y]]) => {
      const n = byId.get(id);
      return [id, [x, y, true, 0, `${n.group ?? ''}/${n.subgroup ?? ''}`, n.width, n.height, false]];
    })),
  });
}
// The bundles as the page draws them: each bundle's centre, as the canvas reports it.
const drawnNodes = (board, shown) => bundleLayoutNodes(board).map((n) => ({ ...n, x: shown.at.get(n.id).x, y: shown.at.get(n.id).y }));

test('a crossing a drop leaves survives a plain reload, and nothing moves', () => {
  const board = boardOf(CARDS);
  const storage = memoryStorage();
  savePlaces(storage, board, PLACES);
  const shown = mount(env, storage, board);
  for (const [id, [x, y]] of Object.entries(PLACES)) {
    assert.deepEqual([shown.at.get(id).x, shown.at.get(id).y], [x, y], `${id} is where it was saved`);
  }
  assert.deepEqual([...drawnOverlaps(drawnNodes(board, shown), GROUPS, new Set())], ['G/S1|G/S2'], 'the saved board has the crossing');
});

test('a refresh that grows a bundle in another cluster clears the crossing a drop left', () => {
  const board = boardOf(CARDS);
  const storage = memoryStorage();
  savePlaces(storage, board, PLACES);
  const before = mount(env, storage, board);
  assert.deepEqual([...drawnOverlaps(drawnNodes(board, before), GROUPS, new Set())], ['G/S1|G/S2'], 'the crossing is there before the refresh');

  // PR `p` joins `h`, so h's bundle grows across two columns. Nothing in group G changed.
  const pr = card('p', 'H', null, { kind: 'pr', height: 144 });
  const grownNodes = [...CARDS, pr];
  const bundles = singles(CARDS).map((b) => (b.id === 'h' ? { ...b, prs: ['p'] } : b));
  const grown = boardOf(grownNodes, bundles);
  const shown = mount(env, storage, grown);
  assert.deepEqual([...drawnOverlaps(drawnNodes(grown, shown), GROUPS, new Set())], [], 'after the refresh nothing crosses');
});

// Saved records that hold a crossing, and a refresh that removes a bundle: the crossing must go, whatever is left.
const ONE_CARD_CROSSING = ['G/S1|G/S2'];
test('a refresh that only removes a bundle clears a crossing the saved records hold', () => {
  const board = boardOf(CARDS);
  const storage = memoryStorage();
  savePlaces(storage, board, PLACES);
  const before = mount(env, storage, board);
  assert.deepEqual([...drawnOverlaps(drawnNodes(board, before), GROUPS, new Set())], ONE_CARD_CROSSING, 'the crossing is there before');

  // `h` goes: group H has no card left, and no group changed size.
  const less = boardOf(CARDS.filter((n) => n.id !== 'h'));
  const shown = mount(env, storage, less);
  assert.deepEqual([...drawnOverlaps(drawnNodes(less, shown), GROUPS, new Set())], [], 'after the removal nothing crosses');
});

test('a refresh that removes one bundle of a group that stays clears the crossing in that group', () => {
  // `e` is a third card in G with no subgroup, far from the crossing. G keeps a, b and c, and so does H.
  const cards = [...CARDS, card('e', 'G', null)];
  const places = { ...PLACES, e: [-600, 0] };
  const board = boardOf(cards);
  const storage = memoryStorage();
  savePlaces(storage, board, places);
  const before = mount(env, storage, board);
  assert.deepEqual([...drawnOverlaps(drawnNodes(board, before), GROUPS, new Set())], ONE_CARD_CROSSING, 'the crossing is there before');

  const less = boardOf(cards.filter((n) => n.id !== 'e'));
  const shown = mount(env, storage, less);
  assert.deepEqual([...drawnOverlaps(drawnNodes(less, shown), GROUPS, new Set())], [], 'after the removal nothing crosses');
});

// Two groups that cross in the saved records, and a card in a third group that grows. The two groups did not change, so
// the refresh must still clear the crossing between them.
test('a refresh that grows a card in a third group clears a crossing between two other groups', () => {
  const THREE = [...GROUPS, { id: 'K', title: 'K' }];
  const two = [card('a', 'G', null), card('b', 'H', null), card('k', 'K', null)];
  const board = { ...boardOf(two), groups: THREE };
  const storage = memoryStorage();
  savePlaces(storage, board, { a: [0, 0], b: [330, 0], k: [2000, 0] });
  const before = mount(env, storage, board);
  assert.deepEqual([...drawnOverlaps(drawnNodes(board, before), THREE, new Set())], ['G|H'], 'the groups cross before');

  const grown = { ...boardOf([two[0], two[1], card('k', 'K', null, { height: 170 })]), groups: THREE };
  const shown = mount(env, storage, grown);
  assert.deepEqual([...drawnOverlaps(drawnNodes(grown, shown), THREE, new Set())], [], 'after the growth nothing crosses');
});

// Codex's board: two clouds that did not change cross, saved so; a refresh that grows a card in another group must clear it.
// The crossing is 2.2 px deep, between the samples the layout takes, so the check must compare the curves finer than that.
const TRIO = [{ id: 'my-in-progress', title: 'A' }, { id: 'could-pick-up', title: 'B' }, { id: 'my-done', title: 'C' }];
test('a refresh that grows a card clears a crossing between two clouds that did not change', () => {
  const start = [card('a', 'my-in-progress', null), card('b', 'could-pick-up', null), card('c', 'my-done', null)];
  const board = { ...boardOf(start), groups: TRIO };
  const storage = memoryStorage();
  savePlaces(storage, board, { a: [0, 0], b: [371, 50], c: [-900, 0] });
  const shown = mount(env, storage, board);
  assert.deepEqual([...drawnOverlaps(drawnNodes(board, shown), TRIO, new Set())], ['my-in-progress|could-pick-up'], 'the crossing is there before');

  const grown = { ...boardOf([start[0], start[1], card('c', 'my-done', null, { height: 170 })]), groups: TRIO };
  const after = mount(env, storage, grown);
  assert.deepEqual([...drawnOverlaps(drawnNodes(grown, after), TRIO, new Set())], [], 'after the growth nothing crosses');
});
