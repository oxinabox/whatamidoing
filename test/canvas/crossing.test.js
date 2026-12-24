// A crossing between two clouds, or between two subgroups of one body, is written into the saved records, as a drop can
// leave it. The same board shown again moves nothing, and it survives. A board that differs is settled, and it goes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom } from './fake-dom.js';
import { createPositionStore, signatureOf } from '../../web/layout.js';
import { bundleLayoutNodes, singles } from './sweep-board.js';
import { drawnOverlaps, memoryStorage, mount } from './sweep-helpers.js';

const env = installDom();
const GROUPS = [{ id: 'G', title: 'G' }, { id: 'H', title: 'H' }];
const TRIO = [{ id: 'my-in-progress', title: 'A' }, { id: 'could-pick-up', title: 'B' }, { id: 'my-done', title: 'C' }];
const card = (id, group, subgroup = null, extra = {}) => ({
  id, kind: 'ticket', title: id, url: `https://example.test/${id}`, group, subgroup, width: 240, height: 120, ...extra,
});
// Copies of the cards: the layout moves the nodes it is given, and the fixtures above are shared by every test.
const boardOf = (list, groups = GROUPS, bundles = null) => {
  const nodes = list.map((n) => ({ ...n }));
  return { builtAt: '2026-12-22T10:00:00Z', sources: {}, groups, bundles: bundles ?? singles(nodes), nodes, links: [] };
};
// Group G: `a` alone in subgroup S1, and `b` and `c` in S2. Group H: `h`, with no subgroup.
const CARDS = [card('a', 'G', 'S1'), card('b', 'G', 'S2'), card('c', 'G', 'S2'), card('h', 'H')];
const PLACES = { a: [0, 0], b: [300, 0], c: [300, 200], h: [900, 0] };

// Writes each bundle's place as a pinned save, as a drag leaves it: [x, y, pinned, home, width, height]. The
// board is the one last shown, so its signature is saved with the places.
function savePlaces(storage, board, places) {
  const nodes = bundleLayoutNodes(board);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  createPositionStore(storage).save({
    view: { x: 0, y: 0, k: 1 },
    board: signatureOf(nodes),
    nodes: Object.fromEntries(Object.entries(places).map(([id, [x, y]]) => {
      const n = byId.get(id);
      return [id, [x, y, true, `${n.group ?? ''}/${n.subgroup ?? ''}`, n.width, n.height]];
    })),
  });
}
// What the page draws crossing or overlapping, with each bundle at the centre the canvas reports.
const crossings = (board, shown) => [...drawnOverlaps(bundleLayoutNodes(board).map((n) => ({ ...n, ...shown.at.get(n.id) })), board.groups)];

// Shows `board` at the saved `places`, then `next`: what is drawn crossing before and after, and where each bundle is.
function refresh(board, places, next) {
  const storage = memoryStorage();
  savePlaces(storage, board, places);
  const before = mount(env, storage, board);
  const shown = mount(env, storage, next);
  return { before: crossings(board, before), after: crossings(next, shown), at: shown.at };
}
const xy = (at, id) => [at.get(id).x, at.get(id).y];

test('a crossing a drop leaves survives a plain reload, and nothing moves', () => {
  const board = boardOf(CARDS);
  const { before, at } = refresh(board, PLACES, board);
  for (const [id, place] of Object.entries(PLACES)) assert.deepEqual(xy(at, id), place, `${id} is where it was saved`);
  assert.deepEqual(before, ['G/S1|G/S2'], 'the saved board has the crossing');
});

test('a saved layout with no board signature is settled once, and the next reload moves nothing', () => {
  const board = boardOf(CARDS);
  const storage = memoryStorage();
  savePlaces(storage, board, PLACES);
  const store = createPositionStore(storage);
  const old = store.load();
  delete old.board;
  store.save(old);
  const first = mount(env, storage, board);
  assert.deepEqual(crossings(board, first), []);
  assert.deepEqual(mount(env, storage, board).at, first.at);
});

test('a refresh that grows a bundle in another cluster clears the crossing a drop left', () => {
  // PR `p` joins `h`, so h's bundle grows across two columns. Nothing in group G changed.
  const pr = card('p', 'H', null, { kind: 'pr', height: 144 });
  const bundles = singles(CARDS).map((b) => (b.id === 'h' ? { ...b, prs: ['p'] } : b));
  const { before, after } = refresh(boardOf(CARDS), PLACES, boardOf([...CARDS, pr], GROUPS, bundles));
  assert.deepEqual(before, ['G/S1|G/S2'], 'the crossing is there before the refresh');
  assert.deepEqual(after, []);
});

test('a refresh that only removes a bundle clears a crossing the saved records hold', () => {
  // `h` goes: group H has no card left, and no group changed size.
  const { before, after } = refresh(boardOf(CARDS), PLACES, boardOf(CARDS.filter((n) => n.id !== 'h')));
  assert.deepEqual(before, ['G/S1|G/S2']);
  assert.deepEqual(after, []);
});

test('a refresh that removes one bundle of a group that stays clears the crossing in that group', () => {
  // `e` is a third card in G with no subgroup, far from the crossing. G keeps a, b and c, and so does H.
  const cards = [...CARDS, card('e', 'G')];
  const { before, after } = refresh(boardOf(cards), { ...PLACES, e: [-600, 0] }, boardOf(CARDS));
  assert.deepEqual(before, ['G/S1|G/S2']);
  assert.deepEqual(after, []);
});

// Codex's round 13 boards. The removed bundle is the whole of its group, so no bundle that stays has changed.
test('codex 13.1: removing the last bundle of a group clears the crossing of two one-card subgroups', () => {
  const cards = [card('a', 'my-in-progress', 'Not started'), card('b', 'my-in-progress', 'In progress'), card('c', 'could-pick-up')];
  const { before, after } = refresh(boardOf(cards, TRIO), { a: [0, 0], b: [280, 0], c: [1500, 0] }, boardOf(cards.slice(0, 2), TRIO));
  assert.deepEqual(before, ['my-in-progress/Not started|my-in-progress/In progress']);
  assert.deepEqual(after, []);
});

// Two clouds that did not change cross, saved so; a refresh that grows a card in another group must clear it. At 330 px
// this is codex 13.2. At 371, 50 it is codex 14.2: 2.3 px deep, between the samples the layout takes first.
const APART = [card('a', 'my-in-progress'), card('b', 'could-pick-up'), card('c', 'my-done')];
const C_GROWN = boardOf([APART[0], APART[1], card('c', 'my-done', null, { height: 170 })], TRIO);
for (const [label, b] of [['codex 13.2', [330, 0]], ['codex 14.2', [371, 50]]]) {
  test(`${label}: a refresh that grows a card clears a crossing between two clouds that did not change`, () => {
    const { before, after } = refresh(boardOf(APART, TRIO), { a: [0, 0], b, c: [-900, 0] }, C_GROWN);
    assert.deepEqual(before, ['my-in-progress|could-pick-up'], 'the crossing is there before');
    assert.deepEqual(after, []);
  });
}

// Codex's round 15 boards. Two tickets, each with three draft PRs: each bundle is 492 x 444.
const tall = (id, group) => [card(id, group), ...[1, 2, 3].map((k) => card(`${id}-${k}`, group, null, { kind: 'pr', height: 144 }))];
const tallBoard = (height) => {
  const third = card('c', 'my-done', null, { height });
  const bundles = [...['a', 'b'].map((id) => ({ id, tickets: [id], prs: [1, 2, 3].map((k) => `${id}-${k}`) })), ...singles([third])];
  return boardOf([...tall('a', 'my-in-progress'), ...tall('b', 'could-pick-up'), third], TRIO, bundles);
};
const TALL_AT = { a: [0, 0], b: [481, 580], c: [-1500, 0] };
test('codex 15.1: a crossing between two 492 x 444 bundles is cleared by a refresh that grows a third', () => {
  assert.deepEqual(bundleLayoutNodes(tallBoard(120)).slice(0, 2).map((n) => [n.width, n.height]), [[492, 444], [492, 444]]);
  const { before, after } = refresh(tallBoard(120), TALL_AT, tallBoard(170));
  assert.deepEqual(before, ['my-in-progress|could-pick-up'], 'the crossing is there before');
  assert.deepEqual(after, []);
});

// Codex 15.5: 9.3 px of clear space between two clouds is not a crossing, so a growth elsewhere moves neither.
test('codex 15.5: two drawn clouds 9 px apart are not moved when a third bundle grows', () => {
  const { before, at } = refresh(boardOf(APART, TRIO), { a: [0, 0], b: [387, 0], c: [-900, 0] }, C_GROWN);
  assert.deepEqual(before, []);
  assert.deepEqual([xy(at, 'a'), xy(at, 'b')], [[0, 0], [387, 0]]);
});

// The same inside one body, between sibling subgroups: clear of each other, though closer than BLOB_GAP.
test('two sibling subgroup clouds a few px apart are not moved when a bundle in another group grows', () => {
  const cards = [card('a', 'G', 'S1'), card('b', 'G', 'S2'), card('h', 'H')];
  const grown = boardOf([cards[0], cards[1], card('h', 'H', null, { height: 170 })]);
  const { before, at } = refresh(boardOf(cards), { a: [0, 0], b: [320, 0], h: [900, 0] }, grown);
  assert.deepEqual(before, []);
  assert.deepEqual([xy(at, 'a'), xy(at, 'b')], [[0, 0], [320, 0]]);
});
