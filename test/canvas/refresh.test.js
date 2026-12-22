// A refresh that changes cards already on the board: a new group or subgroup, or a bigger card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, FakeEvent } from './fake-dom.js';
import { createCanvas } from '../../web/canvas.js';
import { GROUP_TETHER, NO_TETHER } from '../../web/layout.js';
import { makeBoard, mulberry32, overlappingPairs } from './sweep-board.js';
import { drawnFaults, memoryStorage } from './sweep-helpers.js';

const env = installDom();
const KEY = 'whatamidoing.canvas.2';
const GROUPS = [{ id: 'my-tasks', title: 'My tasks' }, { id: 'in-review', title: 'In review' }, { id: 'open-todos', title: 'Open todos' }];

const card = (id, group, height = 120, extra = {}) => ({
  id, kind: 'pr', title: id, url: `https://example.test/${id}`, group, subgroup: null, width: 240, height, ...extra,
});
const boardOf = (nodes, groups = GROUPS) => ({ builtAt: '2026-12-22T10:00:00Z', sources: {}, groups, nodes, links: [] });

// The canvas on a store that already holds `places` ({id: [x, y, pinned, tether]}), showing `board`.
function open(board, places = null, storage = memoryStorage()) {
  if (places) storage.setItem(KEY, JSON.stringify({ view: { x: 0, y: 0, k: 1 }, nodes: places, away: [] }));
  const root = env.newRoot();
  const canvas = createCanvas({
    root,
    renderCard: (data) => {
      const el = env.document.createElement('a');
      el.className = 'card';
      el.size = { width: data.width, height: data.height };
      el.textContent = data.id;
      return el;
    },
    createLinks: () => ({ update() {} }),
    createBlobs: () => ({ update() {} }),
    storage,
    reduced: true,
  });
  const world = root.children[0].children.find((c) => c.className === 'canvas-cards');
  const view = { canvas, storage, root, shown: board };
  view.show = (next) => { view.shown = next; canvas.show(next); env.runFrames(); };
  // Each card's centre as the page draws it.
  view.at = () => Object.fromEntries(world.children.map((s) => {
    const [, x, y] = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(s.style.transform);
    const d = view.shown.nodes.find((n) => n.id === s.firstChild.textContent);
    return [d.id, [Number(x) + d.width / 2, Number(y) + d.height / 2]];
  }));
  view.slot = (id) => world.children.find((s) => s.firstChild.textContent === id);
  // The cards as the layout sees them, with the place and tether that are saved.
  view.nodes = () => view.shown.nodes.map((d) => {
    const [x, y] = view.at()[d.id];
    return { id: d.id, group: d.group, subgroup: d.subgroup, width: d.width, height: d.height, x, y, tether: saved(storage).nodes[d.id][3] };
  });
  view.show(board);
  return view;
}
const saved = (storage) => JSON.parse(storage.getItem(KEY));
const overlapping = (view) => overlappingPairs(view.nodes());
const faults = (view) => [...drawnFaults(view.nodes(), view.shown.groups, saved(view.storage).away).keys()];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const without = (at, ...ids) => Object.fromEntries(Object.entries(at).filter(([id]) => !ids.includes(id)));

// Two todos on the left, two tasks on the far right, and another group between them: a task cloud that stretched
// back to the left would run over it.
const APART = [
  card('a', 'open-todos', 100), card('b', 'open-todos', 180), card('c', 'open-todos', 130),
  card('mid', 'in-review', 150), card('mid2', 'in-review', 110),
  card('m1', 'my-tasks', 140, { subgroup: 'Todo' }), card('m2', 'my-tasks', 100, { subgroup: 'Todo' }),
];
const APART_AT = {
  a: [0, 0, false, 0], b: [0, 200, false, 0], c: [0, 420, false, 0],
  mid: [800, 0, false, 0], mid2: [800, 220, false, 0],
  m1: [1600, 0, false, 0], m2: [1600, 200, false, 0],
};
const change = (nodes, id, patch) => nodes.map((n) => (n.id === id ? { ...n, ...patch } : n));

test('a card that changed its group at a refresh goes into its new cloud, and nothing else moves', () => {
  const view = open(boardOf(APART), APART_AT);
  const before = view.at();
  const camera = view.root.children[0].style.transform;
  view.show(boardOf(change(APART, 'b', { group: 'my-tasks', subgroup: 'In Progress', height: 210 })));
  assert.equal(view.root.children[0].style.transform, camera, 'the view does not move at a refresh');
  assert.deepEqual(without(view.at(), 'b'), without(before, 'b'));
  assert.ok(distance(view.at().b, before.m1) < 600, `the card is by its new group, not at ${view.at().b}`);
  assert.deepEqual(overlapping(view), []);
  assert.deepEqual(faults(view), []);
  assert.deepEqual(saved(view.storage).nodes.b.slice(0, 2), view.at().b, 'the new place is saved');
});

test('a card that changed its subgroup is placed with its new subgroup', () => {
  const nodes = [
    card('t1', 'my-tasks', 100, { subgroup: 'Todo' }), card('t2', 'my-tasks', 160, { subgroup: 'Todo' }),
    card('t3', 'my-tasks', 120, { subgroup: 'Todo' }),
    card('p1', 'my-tasks', 140, { subgroup: 'In Progress' }), card('p2', 'my-tasks', 110, { subgroup: 'In Progress' }),
  ];
  const view = open(boardOf(nodes), {
    t1: [0, 0, false, 0], t2: [0, 190, false, 0], t3: [0, 390, false, 0], p1: [560, 0, false, 0], p2: [560, 190, false, 0],
  });
  const before = view.at();
  view.show(boardOf(change(nodes, 't1', { subgroup: 'In Progress' })));
  assert.deepEqual(without(view.at(), 't1'), without(before, 't1'));
  assert.ok(view.at().t1[0] > 280, `the card is with its new subgroup, not at ${view.at().t1}`);
  assert.deepEqual(overlapping(view), []);
  assert.deepEqual(faults(view), []);
});

test('a card the person pulled out on a tether stays where it is, and its arm goes to the new cloud', () => {
  const view = open(boardOf(APART), { ...APART_AT, b: [0, 900, true, GROUP_TETHER] });
  const before = view.at();
  view.show(boardOf(change(APART, 'b', { group: 'my-tasks', subgroup: 'Todo' })));
  assert.deepEqual(view.at(), before);
  assert.equal(saved(view.storage).nodes.b[3], GROUP_TETHER);
  assert.deepEqual(faults(view), []);
});

test('a tether the person did not make does not hold a card back', () => {
  const view = open(boardOf(APART), { ...APART_AT, b: [0, 900, false, GROUP_TETHER] });
  view.show(boardOf(change(APART, 'b', { group: 'my-tasks', subgroup: 'Todo' })));
  assert.ok(distance(view.at().b, view.at().m1) < 600, `${view.at().b}`);
  assert.equal(saved(view.storage).nodes.b[3], NO_TETHER);
  assert.deepEqual(faults(view), []);
});

test('a tethered card that loses its group is placed like a new one', () => {
  const view = open(boardOf(APART), { ...APART_AT, b: [1600, 400, true, GROUP_TETHER] });
  view.show(boardOf(change(APART, 'b', { group: null })));
  assert.deepEqual(overlapping(view), []);
  assert.ok(distance(view.at().b, [1600, 400]) > 0, 'it was in the task cloud, and a card with no group floats outside every cloud');
});

// One column of cards close together and one well away from it.
const COLUMN = [card('top', 'my-tasks', 100), card('under', 'my-tasks', 100), card('last', 'my-tasks', 100), card('far', 'open-todos', 100)];
const COLUMN_AT = { top: [0, 0, false, 0], under: [0, 130, false, 0], last: [0, 260, false, 0], far: [900, 0, false, 0] };

test('a card that has grown stays put and pushes what it now lies on, and nothing else', () => {
  const view = open(boardOf(COLUMN), COLUMN_AT);
  view.show(boardOf(change(COLUMN, 'top', { height: 220 })));
  const at = view.at();
  assert.deepEqual(at.top, [0, 0]);
  assert.deepEqual(at.far, [900, 0]);
  assert.ok(at.under[1] > 130 && at.under[1] < 200, `under moved just clear, to ${at.under}`);
  assert.deepEqual(overlapping(view), []);
  assert.deepEqual(saved(view.storage).nodes.under.slice(0, 2), at.under, 'the push is saved');
});

test('a card that grew without touching another moves nobody', () => {
  const view = open(boardOf(COLUMN), COLUMN_AT);
  const before = view.at();
  view.show(boardOf(change(COLUMN, 'top', { height: 150 })));
  assert.deepEqual(view.at(), before);
});

test('of two cards found lying on each other the taller stays, whether or not the board changed', () => {
  const view = open(boardOf(change(COLUMN, 'under', { height: 160 })), { ...COLUMN_AT, under: [0, 60, true, 0] });
  assert.deepEqual(view.at().under, [0, 60]);
  assert.ok(view.at().top[1] < 0, `the shorter card moved, to ${view.at().top}`);
  assert.deepEqual(view.at().far, [900, 0]);
  assert.deepEqual(overlapping(view), []);
});

test('a reload with some cards missing keeps their saved places', () => {
  const first = open(boardOf(COLUMN), COLUMN_AT);
  first.show(boardOf(change(COLUMN, 'top', { title: 'new title' })));
  const stored = saved(first.storage).nodes;
  open(boardOf(COLUMN.filter((n) => n.id !== 'far')), null, first.storage);
  assert.deepEqual(saved(first.storage).nodes.far, stored.far);
});

test('cards that are new or changed at one refresh are placed in the board\'s order', () => {
  const moved = card('b', 'my-tasks', 180, { subgroup: 'Todo' });
  const added = card('n', 'my-tasks', 180, { subgroup: 'Todo' });
  const places = (first, second) => {
    const view = open(boardOf(APART), APART_AT);
    view.show(boardOf([first, ...APART.filter((n) => n.id !== 'b'), second]));
    return view.at();
  };
  const one = places(added, moved), other = places(moved, added);
  assert.deepEqual(one.n, other.b, 'the first in the board takes the first spot');
  assert.deepEqual(one.b, other.n);
});

test('what changed while the page was closed is handled when it opens', () => {
  const first = open(boardOf(APART), APART_AT);
  first.show(boardOf(change(APART, 'mid', { title: 'saved again' })));
  const before = first.at();
  const next = change(change(APART, 'b', { group: 'my-tasks', subgroup: 'Todo' }), 'mid', { height: 260 });
  const view = open(boardOf(next), null, first.storage);
  assert.ok(distance(view.at().b, before.m1) < 600, `the card that changed group is by it, not at ${view.at().b}`);
  assert.deepEqual(view.at().mid, before.mid, 'the grown card stays');
  assert.deepEqual(without(view.at(), 'b', 'mid2'), without(before, 'b', 'mid2'));
  assert.deepEqual(overlapping(view), []);
});

test('a save from before groups were kept moves nothing', () => {
  const view = open(boardOf(change(APART, 'b', { group: 'my-tasks' })), APART_AT);
  assert.deepEqual(view.at(), Object.fromEntries(Object.entries(APART_AT).map(([id, [x, y]]) => [id, [x, y]])));
});

test('a press that the refresh moves the card under still drags it from where it now is', () => {
  const view = open(boardOf(APART), APART_AT);
  const down = new FakeEvent('pointerdown', { button: 0, pointerId: 1, clientX: 0, clientY: 200, target: view.slot('b').firstChild, timeStamp: 0 });
  view.root.dispatchEvent(down);
  view.show(boardOf(change(APART, 'b', { group: 'my-tasks', subgroup: 'Todo' })));
  const moved = view.at().b;
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 30, clientY: 200 }));
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: 30, clientY: 200 }));
  env.runFrames();
  assert.deepEqual(view.at().b, [moved[0] + 30, moved[1]]);
});

test('many refreshes that grow cards and change their groups never leave two cards on each other', () => {
  for (let seed = 1; seed <= 3; seed++) {
    const rand = mulberry32(seed);
    const board = makeBoard(seed);
    const view = open(boardOf(board.nodes, board.groups));
    let nodes = board.nodes;
    for (let round = 0; round < 6; round++) {
      const before = view.at();
      const changed = new Set();
      const grows = round % 2 === 0;
      for (let k = 0; k < 4; k++) {
        const n = nodes[Math.floor(rand() * nodes.length)];
        const to = board.groups[Math.floor(rand() * board.groups.length)].id;
        nodes = change(nodes, n.id, grows ? { height: n.height + 40 + Math.floor(rand() * 80) } : { group: to });
        changed.add(n.id);
      }
      view.show(boardOf(nodes, board.groups));
      assert.deepEqual(overlapping(view), [], `seed ${seed} round ${round}`);
      if (!grows) assert.deepEqual(without(view.at(), ...changed), without(before, ...changed), `seed ${seed} round ${round}`);
    }
  }
});
