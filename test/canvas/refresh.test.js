// A refresh that changes cards already on the board: a new group or subgroup, or a bigger card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, FakeEvent } from './fake-dom.js';
import { createCanvas } from '../../web/canvas.js';
import { GROUP_TETHER, NO_TETHER } from '../../web/layout.js';
import { bundleLayoutNodes, floatingInClouds, makeBoard, mulberry32, overlappingPairs, singles, subgroupOf } from './sweep-board.js';
import { awayOfSaved, drawnFaults, drawnOverlaps, memoryStorage, mount, newOverlaps } from './sweep-helpers.js';
import { createBlobs } from '../../web/blobs.js';
import { crossingPairs, drawnPaths, pathCrossings } from './outlines.js';

const env = installDom();
const KEY = 'whatamievendoing.canvas.3';
const GROUPS = [{ id: 'my-in-review', title: 'My tasks' }, { id: 'my-other-prs', title: 'In review' }, { id: 'could-pick-up', title: 'Open todos' }];

const card = (id, group, height = 120, extra = {}) => ({
  id, kind: 'pr', title: id, url: `https://example.test/${id}`, group, subgroup: null, width: 240, height, ...extra,
});
const boardOf = (nodes, groups = GROUPS) => ({ builtAt: '2026-12-22T10:00:00Z', sources: {}, groups, bundles: singles(nodes), nodes, links: [] });
// The card element in a bundle of one: its only column's only cell.
const cardIn = (bundle) => bundle.children[0].children[0].firstChild;

// The canvas on a store that already holds `places` ({id: [x, y, pinned, tether]}), showing `board`.
// A place written as [x, y, pinned, tether] is completed with the home and size of its card on `board`, as a save has them.
const whole = (places, board) => Object.fromEntries(Object.entries(places).map(([id, r]) => {
  const d = board.nodes.find((n) => n.id === id);
  return [id, Array.isArray(r) && r.length === 4 && d ? [...r, `${d.group ?? ''}/${d.subgroup ?? ''}`, d.width, d.height] : r];
}));
// Records with their away flag: true for the homes in `away`, as a save has them.
const flagged = (records, away = []) => Object.fromEntries(Object.entries(records).map(([id, r]) => [id, Array.isArray(r) && r.length === 7 ? [...r, away.includes(r[4])] : r]));
function open(board, places = null, storage = memoryStorage(), { run = true, away = [], draw = false, key = KEY } = {}) {
  if (places) storage.setItem(key, JSON.stringify({ view: { x: 0, y: 0, k: 1 }, nodes: flagged(whole(places, board), away) }));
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
    createBlobs: draw ? createBlobs : () => ({ update() {} }),
    storage,
    reduced: true,
    storageKey: key,
  });
  const world = root.children[0].children.find((c) => c.className === 'canvas-bundles');
  const view = { canvas, storage, root, shown: board, key };
  view.show = (next) => { view.shown = next; canvas.show(next); env.runFrames(); };
  // Each card's centre as the page draws it.
  view.at = () => Object.fromEntries(world.children.map((s) => {
    const [, x, y] = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(s.style.transform);
    const d = view.shown.nodes.find((n) => n.id === s.dataset.bundle);
    return [d.id, [Number(x) + d.width / 2, Number(y) + d.height / 2]];
  }));
  view.slot = (id) => world.children.find((s) => s.dataset.bundle === id);
  // The cards as the layout sees them, with the place and tether that are saved.
  view.nodes = () => view.shown.nodes.map((d) => {
    const [x, y] = view.at()[d.id];
    const [, , pinned, tether] = saved(storage, key).nodes[d.id];
    return { id: d.id, group: d.group, subgroup: d.subgroup, width: d.width, height: d.height, x, y, pinned, tether };
  });
  if (run) view.show(board);
  else canvas.show(board);
  return view;
}
const saved = (storage, key = KEY) => JSON.parse(storage.getItem(key));
const overlapping = (view) => overlappingPairs(view.nodes());
const awayOf = (storage) => awayOfSaved(saved(storage).nodes);
const faults = (view) => [...drawnFaults(view.nodes(), view.shown.groups, awayOf(view.storage)).keys()];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const without = (at, ...ids) => Object.fromEntries(Object.entries(at).filter(([id]) => !ids.includes(id)));

// Two todos on the left, two tasks on the far right, and another group between them: a task cloud that stretched
// back to the left would run over it.
const APART = [
  card('a', 'could-pick-up', 100), card('b', 'could-pick-up', 180), card('c', 'could-pick-up', 130),
  card('mid', 'my-other-prs', 150), card('mid2', 'my-other-prs', 110),
  card('m1', 'my-in-review', 140, { subgroup: 'Todo' }), card('m2', 'my-in-review', 100, { subgroup: 'Todo' }),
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
  view.show(boardOf(change(APART, 'b', { group: 'my-in-review', subgroup: 'In Progress', height: 210 })));
  assert.equal(view.root.children[0].style.transform, camera, 'the view does not move at a refresh');
  assert.deepEqual(without(view.at(), 'b'), without(before, 'b'));
  assert.ok(distance(view.at().b, before.m1) < 600, `the card is by its new group, not at ${view.at().b}`);
  assert.deepEqual(overlapping(view), []);
  assert.deepEqual(faults(view), []);
  assert.deepEqual(saved(view.storage).nodes.b.slice(0, 2), view.at().b, 'the new place is saved');
});

test('a card that changed its subgroup is placed with its new subgroup', () => {
  const nodes = [
    card('t1', 'my-in-review', 100, { subgroup: 'Todo' }), card('t2', 'my-in-review', 160, { subgroup: 'Todo' }),
    card('t3', 'my-in-review', 120, { subgroup: 'Todo' }),
    card('p1', 'my-in-review', 140, { subgroup: 'In Progress' }), card('p2', 'my-in-review', 110, { subgroup: 'In Progress' }),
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

test('a card the person pulled out on a tether leaves its old place for its new cloud, with no arm', () => {
  const view = open(boardOf(APART), { ...APART_AT, b: [0, 900, true, GROUP_TETHER] });
  const before = view.at();
  view.show(boardOf(change(APART, 'b', { group: 'my-in-review', subgroup: 'Todo' })));
  assert.deepEqual(without(view.at(), 'b'), without(before, 'b'));
  assert.ok(distance(view.at().b, view.at().m1) < 600, `it is by its new cloud, at ${view.at().b}`);
  assert.equal(saved(view.storage).nodes.b[3], NO_TETHER);
  assert.deepEqual(overlapping(view), []);
  assert.deepEqual(faults(view), []);
});

test('a tether the person did not make does not hold a card back', () => {
  const view = open(boardOf(APART), { ...APART_AT, b: [0, 900, false, GROUP_TETHER] });
  view.show(boardOf(change(APART, 'b', { group: 'my-in-review', subgroup: 'Todo' })));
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
const COLUMN = [card('top', 'my-in-review', 100), card('under', 'my-in-review', 100), card('last', 'my-in-review', 100), card('far', 'could-pick-up', 100)];
const COLUMN_AT = { top: [0, 0, false, 0], under: [0, 130, false, 0], last: [0, 260, false, 0], far: [900, 0, false, 0] };

test('a card that has grown stays put and pushes what it now lies on, and nothing else', () => {
  const view = open(boardOf(COLUMN), COLUMN_AT);
  view.show(boardOf(change(COLUMN, 'top', { height: 220 })));
  const at = view.at();
  assert.deepEqual(at.top, [0, 0]);
  assert.deepEqual(at.far, [900, 0]);
  assert.ok(at.under[1] > 130 && at.under[1] < 200, `under moved just clear, to ${at.under}`);
  assert.deepEqual(overlapping(view), []);
  assert.ok(saved(view.storage).nodes.under.slice(0, 2).every((v, i) => Math.abs(v - at.under[i]) < 1e-6), 'the push is saved');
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

test('cards that are new or changed at one refresh are placed in the board\'s order', () => {
  const moved = card('b', 'my-in-review', 180, { subgroup: 'Todo' });
  const added = card('n', 'my-in-review', 180, { subgroup: 'Todo' });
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
  const next = change(change(APART, 'b', { group: 'my-in-review', subgroup: 'Todo' }), 'mid', { height: 260 });
  const view = open(boardOf(next), null, first.storage);
  assert.ok(distance(view.at().b, before.m1) < 600, `the card that changed group is by it, not at ${view.at().b}`);
  assert.deepEqual(view.at().mid, before.mid, 'the grown card stays');
  assert.deepEqual(without(view.at(), 'b', 'mid2'), without(before, 'b', 'mid2'));
  assert.deepEqual(overlapping(view), []);
});

// A save from before groups has no home, so it is dropped: the board is placed from nothing.
test('a board whose card changed group, with nothing saved, ends with no cloud crossing and no bundle overlapping, and nothing on a tether', () => {
  const view = open(boardOf(change(APART, 'b', { group: 'my-in-review' })), null);
  assert.deepEqual(crossingPairs(view.nodes(), view.shown.groups, new Set()), [], 'no two clouds cross');
  assert.deepEqual(overlapping(view), []);
  assert.deepEqual(Object.values(saved(view.storage).nodes).map((r) => r[3]), Object.values(APART_AT).map(() => 0), 'pushed, not tethered');
});

// A saved record that is damaged: a null, a home that is not text, and a record for a card that is not on the board.
test('a damaged saved record is dropped, and the page opens as if it were never saved', () => {
  const damaged = { ...without(APART_AT, 'a', 'b'), a: null, b: [0, 200, false, 0, null, 240, 180], ghost: [5, 5, false, 0, 7, 240, 120] };
  const clean = open(boardOf(APART), without(APART_AT, 'a', 'b'));
  const view = open(boardOf(APART), damaged);
  assert.deepEqual(view.at(), clean.at());
  assert.equal(saved(view.storage).nodes.ghost, undefined, 'the damaged record is not kept');
});

test('a press that the refresh moves the card under still drags it from where it now is', () => {
  const view = open(boardOf(APART), APART_AT);
  const down = new FakeEvent('pointerdown', { button: 0, pointerId: 1, clientX: 0, clientY: 200, target: cardIn(view.slot('b')), timeStamp: 0 });
  view.root.dispatchEvent(down);
  view.show(boardOf(change(APART, 'b', { group: 'my-in-review', subgroup: 'Todo' })));
  const moved = view.at().b;
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 30, clientY: 200 }));
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: 30, clientY: 200 }));
  env.runFrames();
  assert.deepEqual(view.at().b, [moved[0] + 30, moved[1]]);
});

test('a board that comes during the first placing starts the placing again with it', () => {
  const { nodes, groups } = makeBoard(1);
  const [first] = nodes.filter((n) => n.group === 'could-pick-up');
  const next = change(nodes, first.id, { group: 'my-in-review', subgroup: 'Todo', height: 260 });
  const view = open(boardOf(nodes, groups), null, memoryStorage(), { run: false });
  env.flush(16);
  assert.ok(view.slot(first.id).classList.contains('placing'), 'the first placing is still going');
  view.show(boardOf(next, groups));
  assert.deepEqual(view.at(), open(boardOf(next, groups)).at());
  assert.deepEqual(overlapping(view), []);
});

test('cards that are still to be placed count when a cloud\'s body is chosen', () => {
  const nodes = [card('q', 'could-pick-up'), card('p', 'could-pick-up'), card('r', 'my-other-prs', 100), card('s', 'my-other-prs', 100)];
  const view = open(boardOf(nodes), {
    q: [0, 0, false, 0], p: [0, 700, true, GROUP_TETHER], r: [800, 0, false, 0], s: [800, 105, false, 0],
  });
  view.show(boardOf(change(change(change(nodes, 'q', { group: 'my-in-review' }), 'p', { group: 'my-in-review' }), 'r', { height: 120 })));
  assert.notDeepEqual(view.at().p, [0, 700], 'the pulled-out card changed group, so it leaves its old place');
  assert.equal(saved(view.storage).nodes.p[3], NO_TETHER, 'and has no arm');
  assert.deepEqual(overlapping(view), []);
});

// Linear's tickets on an older save, with a board on which Linear has failed, then one on which it answers.
const TICKETS = [
  card('ticket:A', 'could-pick-up'), card('ticket:B', 'could-pick-up'),
  card('ticket:M', 'my-in-review', 120, { subgroup: 'Todo' }), card('pr:x', 'my-other-prs'),
];
const TICKETS_AT = { 'ticket:A': [0, 0, false, 0], 'ticket:B': [0, 200, true, 0], 'ticket:M': [900, 0, false, 0], 'pr:x': [1800, 0, false, 0] };
const good = (nodes) => ({ ...boardOf(nodes), sources: { linear: { fetchedAt: '2026-12-22T10:00:00Z', error: null } } });
const failing = (nodes, fetchedAt = null) => ({ ...boardOf(nodes), sources: { linear: { fetchedAt, error: 'Linear did not answer' } } });

test('a source that fails keeps the saved places of its cards, and a change is seen once it answers', () => {
  for (const fetchedAt of [null, '2026-12-21T10:00:00Z']) {
    const storage = memoryStorage();
    storage.setItem(KEY, JSON.stringify({ view: { x: 0, y: 0, k: 1 }, nodes: flagged(whole(TICKETS_AT, good(TICKETS))) }));
    open(failing(TICKETS.filter((n) => n.id === 'pr:x'), fetchedAt), null, storage);
    const back = open(good(TICKETS), null, storage);
    assert.deepEqual(back.at(), Object.fromEntries(Object.entries(TICKETS_AT).map(([id, [x, y]]) => [id, [x, y]])));
    const moved = open(good(change(TICKETS, 'ticket:B', { group: 'my-in-review', subgroup: 'Todo' })), null, storage);
    assert.ok(distance(moved.at()['ticket:B'], [900, 0]) < 600, `B is by its new group, not at ${moved.at()['ticket:B']}`);
  }
});

test('a source that fails and answers again in one session puts its cards back where they were', () => {
  const view = open(good(TICKETS), TICKETS_AT);
  const before = view.at();
  view.show(failing(TICKETS.filter((n) => n.id === 'pr:x')));
  view.show(good(TICKETS));
  assert.deepEqual(view.at(), before);
});

// Three pinned cards, and a board on which Linear has failed and lacks the third: its place is kept, so it is not gone.
const THREE = [card('a', 'my-in-review', 120, { subgroup: 'Not started' }), card('b', 'my-in-review', 120, { subgroup: 'In progress' }), card('c', 'could-pick-up')];
test('reopening a board whose source failed moves nothing, though a card of it is missing', () => {
  const storage = memoryStorage();
  open(good(THREE), { a: [0, 0, true, 0], b: [315, 0, true, 0], c: [1500, 0, true, 0] }, storage);
  const reopened = open(failing(THREE.filter((n) => n.id !== 'c')), null, storage);
  assert.deepEqual(reopened.at(), { a: [0, 0], b: [315, 0] });
});

test('a good answer without a card forgets its place', () => {
  const view = open(good(TICKETS), TICKETS_AT);
  view.show(failing(TICKETS.filter((n) => n.id === 'pr:x')));
  view.show(good(TICKETS.filter((n) => n.id !== 'ticket:A')));
  assert.deepEqual(Object.keys(saved(view.storage).nodes).sort(), ['pr:x', 'ticket:B', 'ticket:M']);
});

// Several cards change group, grow, come and go at once, some of them pulled out, on refreshes and reloads.
function churn(seed) {
  const rand = mulberry32(seed);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const board = makeBoard(seed);
  const groups = board.groups;
  let nodes = board.nodes;
  let view = open(boardOf(nodes, groups));
  const stored = saved(view.storage);
  const right = Math.max(...Object.values(stored.nodes).map(([x]) => x));
  nodes.filter((n) => n.group != null).slice(0, 4).forEach((n, k) => {
    stored.nodes[n.id] = [right + 900 + 600 * k, 0, true, GROUP_TETHER, ...stored.nodes[n.id].slice(4)];
  });
  view.storage.setItem(KEY, JSON.stringify(stored));
  view = open(boardOf(nodes, groups), null, view.storage);
  for (let round = 0; round < 4; round++) {
    const label = `seed ${seed} round ${round}`;
    const pulled = Object.entries(saved(view.storage).nodes).filter(([, r]) => r[2] && r[3] === GROUP_TETHER);
    for (let k = 0; k < 4; k++) {
      const group = pick(groups).id;
      nodes = change(nodes, pick(nodes).id, { group, subgroup: subgroupOf(group, 'acme/rocket', k) });
      const n = pick(nodes);
      nodes = change(nodes, n.id, { height: n.height + 40 + Math.floor(rand() * 80) });
    }
    const gone = new Set([pick(nodes).id, pick(nodes).id]);
    nodes = nodes.filter((n) => !gone.has(n.id));
    for (let k = 0; k < 2; k++) {
      const group = pick(groups).id;
      nodes.splice(Math.floor(rand() * nodes.length), 0, card(`new${round}-${k}`, group, 130, { subgroup: subgroupOf(group, 'acme/new', k) }));
    }
    if (round % 2) view = open(boardOf(nodes, groups), null, view.storage);
    else view.show(boardOf(nodes, groups));
    assert.deepEqual(overlapping(view), [], label);
    // A card that grew without touching anything moves nobody, so two clouds may come to cross. That is not this check.
    assert.deepEqual(faults(view).filter((f) => !f.includes('is drawn inside')), [], label);
    // A pulled-out card whose group or subgroup changed in this round joins its new cloud; the others stay.
    for (const [id, [x, y, , , home]] of pulled) {
      const node = nodes.find((n) => n.id === id);
      if (gone.has(id) || !node || `${node.group ?? ''}/${node.subgroup ?? ''}` !== home) continue;
      assert.deepEqual(view.at()[id], [x, y], `${label}: ${id} was pulled out`);
    }
  }
  return view.at();
}

test('boards that change in every way at once keep every card clear and at home, the same every time', () => {
  for (const seed of [1, 2]) assert.deepEqual(churn(seed), churn(seed), `seed ${seed}`);
});

// Saving. Two cards the person pulled out, one of each source, and four cards nobody has touched.
const MINE_AT = { 'pr:mine': [2400, 1500, true, GROUP_TETHER, 'my-other-prs/', 240, 120], 'ticket:MINE': [3000, 1500, true, GROUP_TETHER, 'could-pick-up/', 240, 120] };
const OTHERS = [card('pr:n1', 'my-other-prs'), card('pr:n2', 'my-other-prs'), card('ticket:n3', 'could-pick-up'), card('ticket:n4', 'could-pick-up')];
const CARDS = [card('pr:mine', 'my-other-prs'), card('ticket:MINE', 'could-pick-up'), ...OTHERS];
const sourced = (nodes, failed = null) => {
  const line = (name) => ({ fetchedAt: '2026-12-22T10:00:00Z', error: failed === name ? 'did not answer' : null });
  return { ...boardOf(nodes), sources: { github: line('github'), linear: line('linear') } };
};
const full = (storage) => Object.assign(storage, { setItem() { throw new Error('QuotaExceededError'); } });

// Presses on `target` and moves by (dx, dy). The returned function lets go.
function press(view, target, dx, dy) {
  const at = (x, y) => ({ button: 0, pointerId: 1, clientX: x, clientY: y, target, timeStamp: 0 });
  view.root.dispatchEvent(new FakeEvent('pointerdown', at(400, 300)));
  env.window.dispatchEvent(new FakeEvent('pointermove', at(400 + dx, 300 + dy)));
  return () => {
    env.window.dispatchEvent(new FakeEvent('pointerup', at(400 + dx, 300 + dy)));
    env.runFrames();
  };
}
const drag = (view, id, dx, dy) => press(view, cardIn(view.slot(id)), dx, dy)();

// A card as the person left it: drawn there, and saved there with its pin and tether.
function assertPlaced(view, id, record, { stored = record.slice(0, 4) } = {}) {
  assert.deepEqual(view.at()[id], record.slice(0, 2), `${id} is drawn where the person put it`);
  assert.deepEqual(saved(view.storage).nodes[id]?.slice(0, 4), stored, `${id} is saved as the person left it`);
}

for (const failed of ['github', 'linear']) {
  for (const during of [true, false]) {
    for (const tabs of [1, 2]) {
      for (const broken of [false, true]) {
        const name = `${failed} fails and answers ${during ? 'during' : 'after'} the first placing, ${tabs} tab(s), storage ${broken ? 'throws' : 'works'}`;
        test(`what the person placed stays: ${name}`, () => {
          const storage = memoryStorage();
          storage.setItem(KEY, JSON.stringify({ view: { x: 0, y: 0, k: 1 }, nodes: flagged(MINE_AT) }));
          if (broken) full(storage);
          // Cards of both kinds can be missing: a pull request may be on the board only because a ticket names it.
          const bad = sourced(OTHERS, failed);
          const views = Array.from({ length: tabs }, () => open(bad, null, storage, { run: !during }));
          for (const view of views) {
            view.shown = sourced(CARDS);
            view.canvas.show(view.shown);
          }
          env.runFrames();
          const [a, b] = views;
          for (const [id, record] of Object.entries(MINE_AT)) assertPlaced(a, id, record);
          assert.ok(CARDS.every((c) => !a.slot(c.id).classList.contains('placing')), 'every card is shown');
          if (!broken) assert.deepEqual(overlapping(a), []);

          const [x, y] = MINE_AT['pr:mine'];
          drag(a, 'pr:mine', 40, 30);
          const dragged = [x + 40, y + 30, true, GROUP_TETHER];
          const kept = broken ? MINE_AT['pr:mine'].slice(0, 4) : dragged;
          b?.show(sourced(CARDS)); // the other tab's ordinary poll
          if (b) assert.deepEqual(b.at()['pr:mine'], kept.slice(0, 2), 'the other tab takes over what was saved');
          b?.show(sourced(OTHERS, failed));
          b?.show(sourced(change(CARDS, 'pr:mine', { height: 150 }))); // the board itself now changes the card
          b?.show(sourced(CARDS));
          a.show(sourced(OTHERS, failed));
          a.show(sourced(CARDS));
          assertPlaced(a, 'pr:mine', dragged, { stored: kept });
          assertPlaced(a, 'ticket:MINE', MINE_AT['ticket:MINE']);
          const reload = open(sourced(CARDS), null, storage);
          assertPlaced(reload, 'pr:mine', kept);
          assertPlaced(reload, 'ticket:MINE', MINE_AT['ticket:MINE']);
        });
      }
    }
  }
}

test('when a saved card arrives during the first placing, the others are placed over later frames', () => {
  const view = open(sourced(OTHERS, 'linear'), MINE_AT, memoryStorage(), { run: false });
  view.canvas.show(sourced(CARDS));
  assert.equal(saved(view.storage).nodes['pr:n1'], undefined, 'not placed all at once, in the call that gave the board');
  assert.ok(view.slot('pr:mine').classList.contains('placing'), 'a card that comes meanwhile is hidden like the others');
  env.runFrames();
  assert.equal(saved(view.storage).nodes['pr:n1'].length, 8);
  assert.ok(CARDS.every((c) => !view.slot(c.id).classList.contains('placing')));
});

const builtAt = (minute, board) => ({ ...board, builtAt: `2026-12-22T10:0${minute}:00Z` });
const LATER = [...CARDS, card('pr:later', 'my-other-prs')];

test('a tab that was still placing does not replace what another tab has saved meanwhile', () => {
  const storage = memoryStorage();
  const frame = globalThis.requestAnimationFrame;
  const held = [];
  globalThis.requestAnimationFrame = (fn) => held.push(fn); // the first tab is in the background: no frames yet
  open(sourced(CARDS), null, storage, { run: false });
  globalThis.requestAnimationFrame = frame;
  const other = open(sourced(CARDS), null, storage);
  drag(other, 'pr:n1', 500, -700);
  const { nodes } = saved(storage);
  held.forEach(frame);
  env.runFrames();
  assert.deepEqual(saved(storage).nodes, nodes);
});

test('a board that waited through a drag does not forget a card that a newer board has brought to another tab', () => {
  const a = open(builtAt(0, sourced(CARDS)), MINE_AT);
  const b = open(builtAt(0, sourced(CARDS)), null, a.storage);
  const drop = press(b, cardIn(b.slot('ticket:MINE')), -40, 30);
  b.show(builtAt(1, sourced(CARDS)));
  a.show(builtAt(2, sourced(LATER)));
  const record = saved(a.storage).nodes['pr:later'];
  drop();
  assert.deepEqual(saved(a.storage).nodes['pr:later'], record);
  assert.deepEqual(saved(a.storage).nodes['ticket:MINE'].slice(0, 2), [2960, 1530], 'the drag is saved');
});

test('a tab with an older board saves what its person drags, and nothing else', () => {
  const a = open(builtAt(0, sourced(CARDS)), MINE_AT);
  const b = open(builtAt(0, sourced(CARDS)), null, a.storage);
  a.show(builtAt(2, sourced(LATER)));
  const before = saved(a.storage);
  b.show(builtAt(1, sourced(change(CARDS.filter((n) => n.id !== 'ticket:n4'), 'pr:n1', { group: 'could-pick-up' }))));
  assert.deepEqual(saved(a.storage).nodes, before.nodes, 'a re-homed and a missing card are left as saved');
  drag(b, 'pr:mine', 40, 30);
  assert.deepEqual(saved(a.storage).nodes, { ...before.nodes, 'pr:mine': [2440, 1530, true, GROUP_TETHER, 'my-other-prs/', 240, 120, false] });
  assert.equal(saved(a.storage).builtAt, '2026-12-22T10:02:00Z');
});

test('a card pushed by a drag does not replace the place another tab has given it since', () => {
  const a = open(sourced(CARDS), MINE_AT);
  const b = open(sourced(CARDS), null, a.storage);
  drag(a, 'pr:mine', 500, -400);
  drag(b, 'ticket:MINE', -600, 0); // onto where the second tab still has it
  assert.notDeepEqual(b.at()['pr:mine'], [2400, 1500], 'it was pushed here');
  assert.deepEqual(saved(a.storage).nodes['pr:mine'].slice(0, 2), [2900, 1100]);
  assert.deepEqual(saved(a.storage).nodes['ticket:MINE'].slice(0, 2), [2400, 1500]);
  b.show(sourced(CARDS));
  assert.deepEqual(b.at()['pr:mine'], [2900, 1100], 'taken over with the next board');
});

test('a board that changes nothing writes nothing', () => {
  const view = open(sourced(CARDS), MINE_AT);
  let writes = 0;
  const { setItem } = view.storage;
  view.storage.setItem = (k, v) => { writes++; setItem(k, v); };
  view.show(sourced(CARDS));
  view.show(sourced(CARDS, 'linear'));
  view.show(sourced(CARDS));
  assert.equal(writes, 0);
});

test('two tabs each keep what the other one dragged', () => {
  const a = open(sourced(CARDS), MINE_AT);
  const b = open(sourced(CARDS), null, a.storage);
  drag(a, 'pr:mine', 40, 30);
  drag(b, 'ticket:MINE', -40, 30);
  b.show(sourced(CARDS));
  a.show(sourced(CARDS));
  assert.deepEqual(saved(a.storage).nodes['pr:mine'].slice(0, 2), [2440, 1530]);
  assert.deepEqual(saved(a.storage).nodes['ticket:MINE'].slice(0, 2), [2960, 1530]);
});

test('a tab that has not heard of a drag takes it over before the board changes that card', () => {
  const a = open(sourced(CARDS), MINE_AT);
  const b = open(sourced(CARDS), null, a.storage);
  drag(a, 'pr:mine', 40, 30);
  b.show(sourced(CARDS));
  assert.deepEqual(b.at()['pr:mine'], [2440, 1530], 'the other tab took the drag over before the board changes the card');
  b.show(sourced(change(CARDS, 'pr:mine', { group: 'could-pick-up' }))); // a new group: it joins that cloud, with no arm
  const near = b.nodes().filter((n) => n.id !== 'pr:mine').sort((p, q) => distance([p.x, p.y], b.at()['pr:mine']) - distance([q.x, q.y], b.at()['pr:mine']))[0];
  assert.equal(near.group, 'could-pick-up', `its nearest bundle is in its new group: ${near.id}`);
  assert.deepEqual(saved(a.storage).nodes['pr:mine'].slice(0, 5), [b.at()['pr:mine'][0], b.at()['pr:mine'][1], false, NO_TETHER, 'could-pick-up/']);
});

test('a board that arrives during a drag takes over the other tab after the drop', () => {
  const a = open(sourced(CARDS), MINE_AT);
  const b = open(sourced(CARDS), null, a.storage);
  drag(a, 'pr:mine', 40, 30);
  const drop = press(b, cardIn(b.slot('ticket:MINE')), -40, 30);
  b.show(sourced(CARDS));
  assert.deepEqual(b.at()['pr:mine'], [2400, 1500], 'nothing is taken over under a drag');
  drop();
  assert.deepEqual(b.at()['pr:mine'], [2440, 1530]);
  assert.deepEqual(b.at()['ticket:MINE'], [2960, 1530]);
});

test('whoever drags a card last wins', () => {
  const a = open(sourced(CARDS), MINE_AT);
  const b = open(sourced(CARDS), null, a.storage);
  drag(a, 'pr:mine', 40, 30);
  drag(b, 'pr:mine', -40, -30); // from where the second tab still has it
  for (const view of [a, b]) view.show(sourced(CARDS));
  assert.deepEqual([a.at()['pr:mine'], b.at()['pr:mine']], [[2360, 1470], [2360, 1470]]);
  assert.deepEqual(saved(a.storage).nodes['pr:mine'].slice(0, 2), [2360, 1470]);
});

test('a board that arrives while a dropped cloud is still easing does not undo what is taken over', () => {
  const a = open(sourced(CARDS), MINE_AT);
  const b = open(sourced(CARDS), null, a.storage);
  drag(a, 'pr:mine', 40, 30);
  const cloud = env.document.createElement('path');
  cloud.setAttribute('data-blob', 'could-pick-up');
  b.root.append(cloud);
  const drop = press(b, cloud, -200, -200);
  b.show(sourced(CARDS));
  drop(); // the waiting board is applied at once, before a frame has eased anything
  assert.deepEqual(b.at()['pr:mine'], [2440, 1530]);
  assert.deepEqual(saved(a.storage).nodes['pr:mine'].slice(0, 2), [2440, 1530]);
});

test('with storage blocked, the board works, and what is dragged stays while the page is open', () => {
  const refuse = () => { throw new Error('SecurityError'); };
  const view = open(sourced(CARDS), null, { getItem: refuse, setItem: refuse });
  drag(view, 'pr:mine', 40, 30);
  const dropped = view.at()['pr:mine'];
  view.show(sourced(OTHERS, 'linear'));
  view.show(sourced(CARDS));
  assert.deepEqual(view.at()['pr:mine'], dropped);
});

test('a card that another tab has already placed goes to that place', () => {
  const a = open(sourced(CARDS), MINE_AT);
  const b = open(sourced(CARDS), null, a.storage);
  const more = [...CARDS, card('pr:later', 'my-other-prs')];
  a.show(sourced(more));
  drag(a, 'pr:later', 500, -700);
  const record = saved(a.storage).nodes['pr:later'];
  b.show(sourced(more));
  assert.deepEqual(b.at()['pr:later'], record.slice(0, 2));
  assert.deepEqual(saved(a.storage).nodes['pr:later'], record);
});

test("another tab's view and away cloud are not overwritten by a drag", () => {
  const view = open(sourced(CARDS), MINE_AT);
  const other = saved(view.storage);
  other.view = { x: -300, y: 50, k: 0.5 };
  other.nodes['ticket:done'] = [0, 0, false, 0, 'my-in-review/Done', 240, 120, true]; // a bundle is saved away in that subgroup
  view.storage.setItem(KEY, JSON.stringify(other));
  drag(view, 'pr:mine', 40, 30);
  assert.deepEqual(saved(view.storage).view, other.view);
  assert.deepEqual(awayOf(view.storage), ['my-in-review/Done']);
});

test('a pinned card that grew stays where it was placed, and the taller card it now overlaps moves aside', () => {
  const base = [card('mid', 'my-in-review', 120), card('tall', 'my-in-review', 220)];
  const view = open(boardOf(base), { mid: [0, 0, true, 0], tall: [300, 0, false, 0] });
  view.show(boardOf(change(base, 'mid', { width: 496 })));
  assert.deepEqual(view.at().mid, [0, 0], 'the placed card did not move because it grew');
  assert.deepEqual(overlapping(view), []);
  assert.notDeepEqual(view.at().tall, [300, 0], 'the other card moved aside');
});

test('a card that grows into another cloud, without touching a card, leaves no two clouds crossing', () => {
  const pairs = [card('a', 'my-in-review', 120), card('a2', 'my-in-review', 120), card('b', 'my-other-prs', 120), card('b2', 'my-other-prs', 120)];
  const view = open(boardOf(pairs), { a: [0, 0, true, 0], a2: [0, 200, true, 0], b: [440, 0, true, 0], b2: [440, 200, true, 0] });
  assert.deepEqual(crossingPairs(view.nodes(), view.shown.groups, new Set()), [], 'the clouds start apart');
  view.show(boardOf(change(pairs, 'a', { width: 496 })));
  assert.deepEqual(overlapping(view), []);
  assert.deepEqual(crossingPairs(view.nodes(), view.shown.groups, new Set(awayOf(view.storage))), [], 'the clouds do not cross');
  assert.deepEqual(Object.values(saved(view.storage).nodes).map((r) => r[3]), [0, 0, 0, 0], 'pushed, not tethered');
});

const crossing = (view) => crossingPairs(view.nodes(), view.shown.groups, new Set(awayOf(view.storage)), 1);

test('a cloud of one card that grows at a refresh does not cross the cloud beside it', () => {
  const nodes = [card('a', 'could-pick-up', 120), card('b', 'my-other-prs', 120)];
  const view = open(boardOf(nodes), { a: [0, 0, false, 0], b: [440, 0, false, 0] });
  view.show(boardOf(change(nodes, 'a', { width: 496 })));
  assert.deepEqual(crossing(view), []);
  assert.deepEqual(overlapping(view), []);
});

test('a card with no group that the person dropped inside a cloud stays there, and an unchanged refresh moves nothing', () => {
  const nodes = [card('a', 'my-in-review', 120), card('f', null, 120), card('a2', 'my-in-review', 120)];
  const view = open(boardOf(nodes), { a: [0, 0, false, 0], f: [0, 200, true, 0], a2: [0, 400, false, 0] });
  const before = view.at();
  view.show(boardOf(nodes));
  assert.deepEqual(view.at(), before, 'nothing moved');
  assert.deepEqual(view.at().f, [0, 200]);
});

test('a cloud that a widening card pushes into a pinned bundle moves clear, and the pinned bundle stays where it was dropped', () => {
  const nodes = [card('x1', 'my-in-review', 120), card('x2', 'my-in-review', 120), card('y', 'could-pick-up', 120)];
  const view = open(boardOf(nodes), { x1: [0, 0, false, 0], x2: [0, 200, false, 0], y: [730, 0, true, 0] });
  view.show(boardOf(change(nodes, 'x1', { width: 1200 })));
  assert.deepEqual(view.at().y, [730, 0], 'the pinned bundle did not move');
  assert.notDeepEqual(view.at().x1, [0, 0], 'the cloud that grew moved');
  assert.deepEqual(crossing(view), []);
  assert.deepEqual(overlapping(view), []);
});

test('exact reproduction 5: a new bundle joins a group whose card with no group lies between its bundles, and is saved with no tether', () => {
  const g = 'my-in-review';
  const nodes = [card('a0', g), card('a200', g), card('z200', null), card('new', g)];
  const view = open(boardOf(nodes), {
    a0: [0, 0, true, 0, g + '/', 240, 120], a200: [0, 400, true, 0, g + '/', 240, 120], z200: [0, 200, true, 0, '/', 240, 120],
  });
  assert.equal(saved(view.storage).nodes.new[3], 0, 'the new bundle is saved with no tether');
});

test('a pinned card with no group, just outside a cloud, is not covered when the cloud grows towards it', () => {
  const nodes = [card('a', 'my-in-review', 120), card('a2', 'my-in-review', 120), card('f', null, 120)];
  const view = open(boardOf(nodes), { a: [0, 0, false, 0], a2: [0, 200, false, 0], f: [400, 100, true, 0] });
  view.show(boardOf(change(nodes, 'a', { width: 496 })));
  assert.deepEqual(view.at().f, [400, 100], 'the card did not move');
  assert.deepEqual(overlapping(view), []);
  assert.deepEqual(floatingInClouds(view.nodes(), view.shown.groups, new Set(awayOf(view.storage))), []);
});

test('a card with no group dropped inside a cloud stays there when the cloud grows around it', () => {
  const nodes = [card('a', 'my-in-review', 120), card('a2', 'my-in-review', 120), card('f', null, 120)];
  const view = open(boardOf(nodes), { a: [0, 0, false, 0], a2: [0, 300, false, 0], f: [0, 150, true, 0] });
  view.show(boardOf(change(nodes, 'a', { width: 496 })));
  assert.deepEqual(view.at().f, [0, 150], 'the card stays where it was dropped');
  assert.deepEqual(overlapping(view), []);
});

// Codex's round 4 inputs, as they were given: 240 x 120 bundles, with their centres. A detached subgroup is one that
// the page keeps away from its group's body.
test('codex 1: removing the last bundle of a main body promotes its detached subgroup, and the cloud that is now main keeps clear', () => {
  const g = 'my-in-review';
  const nodes = [card('A', g, 120, { subgroup: 'x' }), card('B', g, 120, { subgroup: 'y' }), card('C', 'my-other-prs')];
  const view = open(boardOf(nodes), { A: [0, 0, true, 0, `${g}/x`, 240, 120], B: [900, 0, true, 0, `${g}/y`, 240, 120], C: [360, 0, true, 0, 'my-other-prs/', 240, 120] }, memoryStorage(), { away: [`${g}/x`] });
  const before = view.nodes();
  view.show(boardOf(nodes.filter((n) => n.id !== 'B')));
  assert.deepEqual(newOverlaps(before, view.nodes(), GROUPS, new Set([`${g}/x`]), new Set(awayOf(view.storage))), []);
});

test('codex 2: a loose card dropped inside a group\'s cloud may be covered by one of its subgroups, and it does not move', () => {
  const g = 'my-in-review';
  const nodes = [card('X', g, 120, { subgroup: 'x' }), card('Y', g, 120, { subgroup: 'y' }), card('L', null)];
  const view = open(boardOf(nodes), { X: [0, 0, false, 0, `${g}/x`, 240, 120], Y: [900, 0, false, 0, `${g}/y`, 240, 120], L: [375, 0, true, 0, '/', 240, 120] });
  const before = view.nodes();
  view.show(boardOf(change(nodes, 'X', { width: 496 })));
  assert.deepEqual(view.at().L, [375, 0], 'the card stays where it was dropped');
  assert.deepEqual(newOverlaps(before, view.nodes(), GROUPS, new Set(), new Set(awayOf(view.storage))), []);
});

// Codex's round 5 input: a detached subgroup is the only thing left in its group's main body once the bundle beside it
// goes. The page is closed, PR 2 is merged, and the page is reopened: the cloud that is now main must clear the ticket.
const ORG = (id, group, x, sub) => card(id, group, 120, { subgroup: sub });
test('codex 1 on reopen: the bundle that went while the page was closed is still the before state, so the cloud it leaves clears its neighbour', () => {
  const nodes = [ORG('PR1', 'my-other-prs', 120, 'org/one'), ORG('PR2', 'my-other-prs', 120, 'org/two'), card('T', 'could-pick-up', 120)];
  const storage = memoryStorage();
  open(boardOf(nodes), { PR1: [0, 0, true, 0, 'my-other-prs/org/one', 240, 120], PR2: [900, 0, true, 0, 'my-other-prs/org/two', 240, 120], T: [360, 0, true, 0, 'could-pick-up/', 240, 120] }, storage, { away: ['my-other-prs/org/one'] });
  const reopened = open(boardOf(nodes.filter((n) => n.id !== 'PR2')), null, storage);
  assert.deepEqual([...drawnOverlaps(reopened.nodes(), GROUPS, new Set(awayOf(storage)))], []);
});

// Two repos in my-other-prs: org/one is detached (away), org/two is in the body. org/one's only PR goes, then a new PR
// in org/one comes.
const DETACHED = 'my-other-prs/org/one';
const repos = (...ids) => [card('PR1', 'my-other-prs', 120, { subgroup: 'org/one' }), card('PR2', 'my-other-prs', 120, { subgroup: 'org/two' }), card('T', 'could-pick-up', 120), ...ids];
const DETACHED_AT = { PR1: [0, 0, true, 0, DETACHED, 240, 120], PR2: [900, 0, true, 0, 'my-other-prs/org/two', 240, 120], T: [360, 0, true, 0, 'could-pick-up/', 240, 120] };

test('an away subgroup is forgotten with its last bundle, and a new bundle in that repo joins the main cloud', () => {
  const storage = memoryStorage();
  const view = open(boardOf(repos()), DETACHED_AT, storage, { away: [DETACHED] });
  view.show(boardOf(repos().filter((n) => n.id !== 'PR1')));
  assert.deepEqual(awayOf(storage), [], 'the subgroup is no longer saved as away');
  view.show(boardOf(repos(card('PR3', 'my-other-prs', 120, { subgroup: 'org/one' }))));
  assert.deepEqual(awayOf(storage), [], 'a new bundle in that repo is not away');
  assert.equal(saved(storage).nodes.PR3[3], 0, 'it is in the main cloud, not on an arm');
});

test('a new bundle that joins a subgroup saved as away is saved away too', () => {
  const storage = memoryStorage();
  const view = open(boardOf(repos()), DETACHED_AT, storage, { away: [DETACHED] });
  view.show(boardOf(repos(card('PR3', 'my-other-prs', 120, { subgroup: 'org/one' }))));
  assert.equal(saved(storage).nodes.PR3[7], true, 'the new bundle carries the away flag');
  assert.deepEqual(awayOf(storage), [DETACHED]);
});

test('another tab that still shows the subgroup away does not bring it back', () => {
  const storage = memoryStorage();
  const view = open(boardOf(repos()), DETACHED_AT, storage, { away: [DETACHED] });
  const other = open(boardOf(repos()), null, storage);
  view.show(boardOf(repos().filter((n) => n.id !== 'PR1')));
  other.show(boardOf(repos(card('PR4', 'could-pick-up', 120))));
  assert.deepEqual(awayOf(storage), []);
});

test('a failed refresh does not forget an away subgroup', () => {
  const storage = memoryStorage();
  const view = open(boardOf(repos()), DETACHED_AT, storage, { away: [DETACHED] });
  view.show({ ...boardOf(repos().filter((n) => n.id !== 'PR1')), sources: { linear: { fetchedAt: null, error: 'Linear did not answer' } } });
  assert.deepEqual(awayOf(storage), [DETACHED]);
});

test('an older board does not forget an away subgroup', () => {
  const storage = memoryStorage();
  storage.setItem(KEY, JSON.stringify({ view: { x: 0, y: 0, k: 1 }, nodes: flagged(DETACHED_AT, [DETACHED]), builtAt: '2026-12-22T10:02:00Z' }));
  const older = open(builtAt(1, boardOf(repos())), null, storage);
  older.show(builtAt(1, boardOf(repos().filter((n) => n.id !== 'PR1'))));
  assert.deepEqual(awayOf(storage), [DETACHED]);
});

test('reopening an unchanged board moves nothing', () => {
  const nodes = [card('a', 'my-in-review', 120), card('a2', 'my-in-review', 120, { subgroup: 'x' }), card('f', null, 120)];
  const storage = memoryStorage();
  const first = open(boardOf(nodes), { a: [0, 0, false, 0], a2: [0, 200, false, 0], f: [400, 100, true, 0] }, storage);
  const at = first.at();
  assert.deepEqual(open(boardOf(nodes), null, storage).at(), at);
});

// Away keys, as a newer and an older tab see them. `IN` is a detached subgroup, `NOT` the main body beside it.
const IN = 'my-in-review/In progress';
const pair = (...extra) => [card('IN1', 'my-in-review', 120, { subgroup: 'In progress' }), card('NOT1', 'my-in-review', 120, { subgroup: 'Not started' }), card('D1', 'could-pick-up', 120), ...extra];
const PAIR_AT = { IN1: [0, 0, true, 0, IN, 240, 120], NOT1: [900, 0, false, 0, 'my-in-review/Not started', 240, 120], D1: [1800, 0, false, 0, 'could-pick-up/', 240, 120] };
// Storage with `places` saved, away keys `away`, and the board saved at minute 2.
function savedAt(places, away) {
  const storage = memoryStorage();
  storage.setItem(KEY, JSON.stringify({ view: { x: 0, y: 0, k: 1 }, nodes: flagged(places, away), builtAt: '2026-12-22T10:02:00Z' }));
  return storage;
}

test('an older tab that drags a card keeps the newer tab\'s away subgroup, which it has promoted to its body', () => {
  const storage = savedAt(PAIR_AT, [IN]);
  const older = open(builtAt(1, boardOf(pair().filter((n) => n.id !== 'NOT1'))), null, storage);
  drag(older, 'D1', 40, 30);
  assert.deepEqual(awayOf(storage), [IN]);
  older.show(builtAt(3, good(pair())));
  assert.deepEqual(awayOf(storage), [IN], 'back away once the older tab has a newer board');
});

test('a failed refresh that empties a body keeps the away subgroup, and recovery brings it back away', () => {
  const storage = savedAt(PAIR_AT, [IN]);
  const view = open(boardOf(pair()), null, storage);
  view.show(builtAt(3, failing(pair().filter((n) => n.id !== 'NOT1'))));
  assert.deepEqual(awayOf(storage), [IN], 'kept while the source has failed');
  view.show(builtAt(4, good(pair())));
  assert.deepEqual(awayOf(storage), [IN], 'back away after recovery');
  assert.deepEqual(overlapping(view), []);
});

test('a subgroup whose last bundle changes group is forgotten, and a new bundle in that subgroup is not away', () => {
  const storage = savedAt(PAIR_AT, [IN]);
  const view = open(boardOf(pair()), null, storage);
  view.show(builtAt(3, good(change(pair(), 'IN1', { group: 'could-pick-up', subgroup: null }))));
  assert.deepEqual(awayOf(storage), [], 'the subgroup is no longer away');
  view.show(builtAt(4, good([...change(pair(), 'IN1', { group: 'could-pick-up', subgroup: null }), card('IN2', 'my-in-review', 120, { subgroup: 'In progress' })])));
  assert.deepEqual(awayOf(storage), [], 'a new bundle in it is not away');
  assert.equal(saved(storage).nodes.IN2[3], 0, 'it is in the main cloud');
});

// A saved record is kept only when it is whole: eight fields, of the right kinds, with a size above zero.
const WHOLE = [0, 0, false, 0, 'my-in-review/', 240, 120, false];
const BAD_RECORDS = {
  'a null': null, 'a string': 'x', 'an object': {}, 'two numbers': [123, 456], 'six fields': [0, 0, false, 0, 'my-in-review/', 240],
  'nine fields': [...WHOLE, 1], 'an x that is null': [null, 0, false, 0, 'my-in-review/', 240, 120], 'an x that is a string': ['0', 0, false, 0, 'my-in-review/', 240, 120],
  'an away flag that is a number': [0, 0, false, 0, 'my-in-review/', 240, 120, 1],
  'a pinned string': [0, 0, 'false', 0, 'my-in-review/', 240, 120], 'a tether string': [0, 0, false, '0', 'my-in-review/', 240, 120],
  'a tether of 1': [0, 0, false, 1, 'my-in-review/', 240, 120], 'a tether of 3': [0, 0, false, 3, 'my-in-review/', 240, 120],
  'a home that is null': [0, 0, false, 0, null, 240, 120], 'a home that is a number': [0, 0, false, 0, 7, 240, 120],
  'a width of 0': [0, 0, false, 0, 'my-in-review/', 0, 120], 'a negative height': [0, 0, false, 0, 'my-in-review/', 240, -120],
  'a height that is null': [0, 0, false, 0, 'my-in-review/', 240, null],
};
for (const [label, bad] of Object.entries(BAD_RECORDS)) {
  test(`a saved record with ${label} is dropped, and the page opens as if it were never saved`, () => {
    const nodes = [card('a', 'my-in-review', 120), card('b', 'my-in-review', 120, { subgroup: 'x' })];
    const places = { a: bad, b: [0, 200, false, 0, 'my-in-review/x', 240, 120] };
    const clean = open(boardOf(nodes), without(places, 'a'));
    const view = open(boardOf(nodes), places);
    assert.deepEqual(view.at(), clean.at());
    assert.notDeepEqual(saved(view.storage).nodes.a, bad, 'the damaged record is not kept');
  });
}

// A bundle moves to another group (APART's b) or to another subgroup in one group (SUB's t1). It moves live, or the page
// opens on the new board with the old places saved, or the page first shows an older board where the bundle is still
// at its old home, while the save already has the new home.
const SUB = [
  card('t1', 'my-in-review', 100, { subgroup: 'Todo' }), card('t2', 'my-in-review', 160, { subgroup: 'Todo' }),
  card('t3', 'my-in-review', 120, { subgroup: 'Todo' }),
  card('p1', 'my-in-review', 140, { subgroup: 'In Progress' }), card('p2', 'my-in-review', 110, { subgroup: 'In Progress' }),
];
const SUB_AT = { t1: [0, 0, false, 0], t2: [0, 190, false, 0], t3: [0, 390, false, 0], p1: [560, 0, false, 0], p2: [560, 190, false, 0] };
const MOVES = {
  group: { nodes: APART, id: 'b', patch: { group: 'my-in-review', subgroup: 'Todo' }, places: APART_AT, cloud: 'm1' },
  subgroup: { nodes: SUB, id: 't1', patch: { subgroup: 'In Progress' }, places: SUB_AT, cloud: 'p1' },
};
function moving(move, pinned, how) {
  const { nodes, id, patch, places, cloud } = MOVES[move];
  const before = boardOf(nodes), after = boardOf(change(nodes, id, patch));
  const at = { ...places, [id]: [...places[id].slice(0, 2), pinned, pinned ? GROUP_TETHER : 0] }; // pinned: pulled out on a tether
  const oldAt = [at[id][0] + nodes.find((n) => n.id === id).width / 2, at[id][1] + nodes.find((n) => n.id === id).height / 2];
  const storage = memoryStorage();
  const saveAs = how === 'older' ? after : before; // the home the save has
  storage.setItem(KEY, JSON.stringify({
    ...(how === 'older' ? { builtAt: '2026-12-22T10:03:00Z' } : {}), view: { x: 0, y: 0, k: 1 }, nodes: flagged(whole(at, saveAs)),
  }));
  if (how === 'reopen') return { view: open(after, null, storage), id, cloud, oldAt, groups: after.groups };
  if (how === 'live') {
    const view = open(before, null, storage);
    view.show(after);
    return { view, id, cloud, oldAt, groups: after.groups };
  }
  const view = open(builtAt(2, before), null, storage);
  view.show(builtAt(4, after));
  return { view, id, cloud, oldAt, groups: after.groups };
}
for (const move of ['group', 'subgroup']) for (const pinned of [false, true]) for (const how of ['live', 'reopen', 'older']) {
  test(`a ${move} change, ${pinned ? 'pinned' : 'unpinned'}, ${how}: the bundle leaves its old place and joins its new cloud`, () => {
    const { view, id, cloud, oldAt, groups } = moving(move, pinned, how);
    const at = view.at();
    assert.ok(distance(at[id], oldAt) > 300, `it is not at its old place: ${at[id]}, was ${oldAt}`);
    assert.ok(distance(at[id], at[cloud]) < 600, `it is by its new cloud: ${at[id]}, and ${cloud} at ${at[cloud]}`);
    assert.deepEqual(overlapping(view), []);
    assert.deepEqual(crossingPairs(view.nodes(), groups, new Set(), 1), []);
    assert.deepEqual(faults(view), []);
  });
}

// The exact input of Codex's round 8 review: an older board shows A in Not started, then the current board has it back
// in In progress, and the save already says In progress.
test('codex 8: a bundle shown in an older board\'s subgroup comes back to its own subgroup on the current board', () => {
  const g = 'my-in-progress';
  const groups = [{ id: g, title: 'My Inprogress/TODO' }];
  const ticket = (id, subgroup) => card(id, g, 120, { kind: 'ticket', subgroup });
  const A = ticket('ticket:A-1', 'In progress'), B = ticket('ticket:B-2', 'Not started'), X = ticket('ticket:X-4', 'In progress');
  const storage = memoryStorage();
  storage.setItem(KEY, JSON.stringify({
    builtAt: '2026-12-22T10:03:00Z', view: { x: 0, y: 0, k: 1 },
    nodes: flagged({
      'ticket:A-1': [0, 400, false, 0, 'my-in-progress/In progress', 240, 120],
      'ticket:B-2': [1500, 0, false, 0, 'my-in-progress/Not started', 240, 120],
      'ticket:X-4': [0, 0, false, 0, 'my-in-progress/In progress', 240, 120],
    }),
  }));
  const view = open(builtAt(2, boardOf([{ ...A, subgroup: 'Not started' }, B, X], groups)), null, storage);
  view.show(builtAt(4, boardOf([A, B, X], groups)));
  assert.deepEqual(crossingPairs(view.nodes(), groups, new Set(), 1), [], 'no crossing of In progress and Not started');
  assert.deepEqual(overlapping(view), []);
  assert.ok(distance(view.at()['ticket:A-1'], view.at()['ticket:X-4']) < 600, `A is by X, at ${view.at()['ticket:A-1']}`);
});

// The in-progress groups have no subgroups now. A save from before still has the old subgroups in its homes: it must open
// clean, with every card drawn, none overlapping, and no subgroup kept as a cloud of its own.
test('a board saved with the old In progress subgroups opens clean: every card drawn, no overlap, no subgroup cloud kept', () => {
  const g = 'my-in-progress';
  const groups = [{ id: g, title: 'My Inprogress/TODO' }];
  const ticket = (id) => card(id, g, 120, { kind: 'ticket', subgroup: null });
  const nodes = [ticket('ticket:A-1'), ticket('ticket:B-2'), ticket('ticket:C-3'), ticket('ticket:D-4')];
  const old = ['In progress', 'PR back on me', 'Not started', 'PR ready to merge'].map((s) => `${g}/${s}`);
  const storage = memoryStorage();
  storage.setItem(KEY, JSON.stringify({
    builtAt: '2026-12-22T10:00:00Z', view: { x: 0, y: 0, k: 1 },
    nodes: flagged({
      'ticket:A-1': [0, 0, false, 0, old[0], 240, 120],
      'ticket:B-2': [400, 0, false, 0, old[1], 240, 120],
      'ticket:C-3': [0, 400, false, 0, old[2], 240, 120],
      'ticket:D-4': [400, 400, false, 0, old[3], 240, 120],
    }, old),
  }));
  const view = open(builtAt(2, boardOf(nodes, groups)), null, storage);
  assert.equal(Object.keys(view.at()).length, 4, 'every card is drawn');
  assert.deepEqual(overlapping(view), []);
  const kept = saved(storage).nodes;
  assert.deepEqual(Object.keys(kept).sort(), ['ticket:A-1', 'ticket:B-2', 'ticket:C-3', 'ticket:D-4'], 'all four saved places are kept');
  const records = Object.values(kept);
  assert.ok(records.every((r) => r[4] === `${g}/`), 'every place is now in the group, with no subgroup');
  assert.ok(records.every((r) => r[7] === false), 'no subgroup is kept as away');
});

// The same for Team: its saved places are under their own key, and its old subgroups are gone the same way.
test('a Team board saved with the old In progress subgroups opens clean under its own key: four places kept, none overlapping, no subgroup kept', () => {
  const TEAM_KEY = 'whatamievendoing.canvas.3.team';
  const g = 'team-in-progress';
  const groups = [{ id: g, title: 'In progress' }];
  const ticket = (id) => card(id, g, 120, { kind: 'ticket', subgroup: null });
  const nodes = [ticket('ticket:A-1'), ticket('ticket:B-2'), ticket('ticket:C-3'), ticket('ticket:D-4')];
  const old = ['PR back with author', 'PR ready to merge', 'In progress', 'Not started'].map((s) => `${g}/${s}`);
  const storage = memoryStorage();
  storage.setItem(TEAM_KEY, JSON.stringify({
    builtAt: '2026-12-22T10:00:00Z', view: { x: 0, y: 0, k: 1 },
    nodes: flagged({
      'ticket:A-1': [0, 0, false, 0, old[0], 240, 120],
      'ticket:B-2': [400, 0, false, 0, old[1], 240, 120],
      'ticket:C-3': [0, 400, false, 0, old[2], 240, 120],
      'ticket:D-4': [400, 400, false, 0, old[3], 240, 120],
    }, old),
  }));
  const view = open(builtAt(2, boardOf(nodes, groups)), null, storage, { key: TEAM_KEY });
  assert.equal(Object.keys(view.at()).length, 4, 'every card is drawn');
  assert.deepEqual(overlapping(view), []);
  const kept = saved(storage, TEAM_KEY).nodes;
  assert.deepEqual(Object.keys(kept).sort(), ['ticket:A-1', 'ticket:B-2', 'ticket:C-3', 'ticket:D-4'], 'all four saved places are kept');
  const records = Object.values(kept);
  assert.ok(records.every((r) => r[4] === `${g}/`), 'every place is now in the group, with no subgroup');
  assert.ok(records.every((r) => r[7] === false), 'no subgroup is kept as away');
});

// Codex's rounds 14 and 15. A source fails and a bundle goes missing, its place kept. The person drags another bundle up to
// a third one. The same board shown again moves nothing, live or reopened, whatever records are kept.
const dragTo = (view, id, x, y) => drag(view, id, x - view.at()[id][0], y - view.at()[id][1]);
const under = (id, subgroup) => card(id, 'my-in-review', 120, { subgroup });
const KEPT = {
  'codex 14.1: the missing card has a group of its own': {
    nodes: [card('a', 'my-in-review'), card('gone', 'my-other-prs'), card('b', 'could-pick-up')], places: { a: [0, 0], b: [400, 0], gone: [1500, 0] }, to: 315,
  },
  'codex 15.3: the missing card belongs to a subgroup that stays': {
    nodes: [under('a', 'Not started'), under('gone', 'Not started'), under('b', 'In progress')], places: { a: [0, 0], gone: [-400, 0], b: [400, 0] }, to: 315,
  },
};
for (const [label, { nodes, places, to }] of Object.entries(KEPT)) {
  test(`${label}: the same board again moves nothing`, () => {
    const storage = memoryStorage();
    const pinned = Object.fromEntries(Object.entries(places).map(([id, [x, y]]) => [id, [x, y, true, 0]]));
    const view = open(good(nodes), pinned, storage);
    const down = failing(nodes.filter((n) => n.id !== 'gone'));
    view.show(down);
    dragTo(view, 'b', to, 0);
    const dropped = view.at();
    view.show(down);
    assert.deepEqual(view.at(), dropped, 'live');
    assert.deepEqual(open(down, null, storage).at(), dropped, 'reopened');
    assert.ok(saved(storage).nodes.gone, 'its place is kept');
  });
}

// Codex 15.4: the drop makes a crossing while the card is missing. The answer that confirms it is gone shows the same board,
// so the crossing stays until the board differs: drops stop making crossings elsewhere.
test('a crossing a drop made while a source was down stays while the board stays the same, and goes when it differs', () => {
  const nodes = [under('a', 'Not started'), card('gone', 'my-other-prs'), under('b', 'In progress'), card('far', 'could-pick-up')];
  const storage = memoryStorage();
  const view = open(good(nodes), { a: [0, 0, true, 0], gone: [1500, 0, true, 0], b: [400, 0, true, 0], far: [-1500, 0, true, 0] }, storage);
  const without = nodes.filter((n) => n.id !== 'gone');
  view.show(failing(without));
  dragTo(view, 'b', 280, 0);
  const dropped = view.at();
  assert.equal(crossing(view).length, 1, 'the drop left the two subgroups crossing');
  view.show(good(without));
  assert.deepEqual(view.at(), dropped, 'recovered without it: the board on the screen did not change');
  assert.equal(saved(storage).nodes.gone, undefined, 'its place is forgotten');
  assert.deepEqual(open(good(without), null, storage).at(), dropped, 'and reopened');
  view.show(good(change(without, 'far', { height: 170 })));
  assert.deepEqual(crossing(view), [], 'a changed board is settled');
});

test('a source that fails, answers and fails again: each new board is settled, and each reopen moves nothing', () => {
  const nodes = [under('a', 'Not started'), card('gone', 'my-other-prs', 200), under('b', 'In progress')];
  const storage = memoryStorage();
  const view = open(good(nodes), { a: [0, 0, false, 0], gone: [900, 0, false, 0], b: [500, 0, false, 0] }, storage);
  const down = failing(nodes.filter((n) => n.id !== 'gone'));
  const check = (board, label) => {
    view.show(board);
    assert.deepEqual(overlapping(view), [], `${label}: cards overlap`);
    assert.deepEqual(crossing(view), [], `${label}: clouds cross`);
    assert.deepEqual(open(board, null, storage).at(), view.at(), `${label}: a reopen moves cards`);
  };
  check(down, 'failed');
  dragTo(view, 'b', 900, 0); // onto the missing card's kept place
  check(good(nodes), 'answered again');
  check(down, 'failed again');
  check(good(nodes), 'and answered');
});

// Codex's round 16. A tab may only leave a board signature that belongs to the places it writes.
const TODOS = [card('a', 'could-pick-up', 120, { kind: 'ticket' }), card('b', 'could-pick-up', 120, { kind: 'ticket' })];
const TODOS_AT = { a: [0, 0, true, 0], b: [600, 0, true, 0] };
const overlapsOf = (board, storage) => {
  const shown = mount(env, storage, board);
  return [...drawnOverlaps(bundleLayoutNodes(board).map((n) => ({ ...n, ...shown.at.get(n.id) })), board.groups, new Set())];
};
test('codex 16.1: a tab with an older board drags, and the newer board opens with nothing overlapping', () => {
  const storage = memoryStorage();
  const older = open(boardOf(TODOS), TODOS_AT, storage);
  const tab = open(boardOf(TODOS), null, storage);
  const pr = card('p', 'could-pick-up', 144);
  const newer = builtAt(3, { ...boardOf([...TODOS, pr]), bundles: [{ id: 'a', tickets: ['a'], prs: ['p'] }, ...singles([TODOS[1]])] });
  tab.canvas.show(newer);
  env.runFrames();
  dragTo(older, 'b', 300, 0);
  assert.deepEqual(overlapsOf(newer, storage), []);
});

test('two tabs on one board, each dragging without having seen the other: the next opening has nothing overlapping', () => {
  const storage = memoryStorage();
  const one = open(boardOf(TODOS), TODOS_AT, storage);
  const two = open(boardOf(TODOS), null, storage);
  dragTo(one, 'a', 1200, 0);
  dragTo(two, 'b', 1200, 0);
  assert.deepEqual(overlapsOf(boardOf(TODOS), storage), []);
});

test('a drag keeps the board signature, in one tab and in a tab with an older copy of the same board', () => {
  const storage = memoryStorage();
  open(builtAt(3, boardOf(TODOS)), TODOS_AT, storage);
  const signature = saved(storage).board;
  assert.ok(signature);
  const older = open(builtAt(1, boardOf(TODOS)), null, storage);
  dragTo(older, 'b', 900, 0);
  assert.equal(saved(storage).board, signature);
});

// Codex 16.2: a cloud keeps its scallop counts while it is dragged, and nothing else. A refresh draws what the layout worked
// out, as a new opening does. Two tickets with two draft PRs each, 492 px wide; the first was 340 px tall and is now 310.
test('codex 16.2: after a refresh the clouds drawn do not cross, though one was drawn taller before', () => {
  const groups = [{ id: 'my-in-progress', title: 'A' }, { id: 'could-pick-up', title: 'B' }, { id: 'my-done', title: 'C' }];
  const two = (id, group, height) => [card(id, group, 120), card(`${id}1`, group, Math.floor(height / 2)), card(`${id}2`, group, Math.ceil(height / 2))];
  const board = (a, c) => {
    const third = card('c', 'my-done', c);
    const bundles = [...['a', 'b'].map((id) => ({ id, tickets: [id], prs: [`${id}1`, `${id}2`] })), ...singles([third])];
    return { ...boardOf([], groups), nodes: [...two('a', 'my-in-progress', a), ...two('b', 'could-pick-up', 295), third], bundles };
  };
  const at = (storage, id) => saved(storage).nodes[id].slice(0, 2);
  const storage = memoryStorage();
  const view = open(board(325, 120), { a: [0, 0, true, 0], b: [1500, 0, true, 0], c: [-1500, 0, true, 0] }, storage, { draw: true });
  view.show(board(295, 120));
  assert.deepEqual([saved(storage).nodes.a[5], saved(storage).nodes.a[6]], [492, 310]);
  const other = open(board(295, 120), null, storage);
  const [x, y] = at(storage, 'b');
  drag(other, 'b', 45 - x, 560 - y);
  view.show(board(295, 170));
  assert.deepEqual([at(storage, 'a'), at(storage, 'b')], [[0, 0], [45, 560]], 'the two are clear, so neither moves');
  assert.equal(drawnPaths(view.root).length, 3);
  assert.deepEqual(pathCrossings(drawnPaths(view.root)), []);
});

// The kept count is what stops a drag from flickering: a scallop's edge that goes back and forth over the length where the
// count would round the other way stays as it is, until the drop.
test('a drag keeps each cloud\'s scallops while its edge wavers, and the drop draws what a new opening draws', () => {
  const nodes = [card('a', 'my-in-review'), card('b', 'my-in-review')];
  const storage = memoryStorage();
  const view = open(boardOf(nodes), { a: [0, 0, true, 0], b: [372, 0, true, 0] }, storage, { draw: true });
  const pieces = () => drawnPaths(view.root)[0].d.split(' C').length;
  const card1 = cardIn(view.slot('b'));
  const at = (x) => ({ pointerId: 1, button: 0, clientX: x, clientY: 300, target: card1 });
  view.root.dispatchEvent(new FakeEvent('pointerdown', at(400)));
  const seen = [];
  for (const dx of [8, 1, 8, 1, 8, 1, 8]) {
    env.window.dispatchEvent(new FakeEvent('pointermove', at(400 + dx)));
    env.runFrames();
    seen.push(pieces());
  }
  env.window.dispatchEvent(new FakeEvent('pointerup', at(408)));
  env.runFrames();
  assert.equal(new Set(seen).size, 1, `the outline flickered: ${seen}`);
  const fresh = open(boardOf(nodes), null, storage, { draw: true });
  assert.deepEqual(drawnPaths(view.root), drawnPaths(fresh.root));
});
