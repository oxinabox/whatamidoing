/* global setTimeout */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, FakeEvent } from './fake-dom.js';
import { createCanvas } from '../../web/canvas.js';
import { GAP } from '../../web/layout.js';
import { singles } from './sweep-board.js';

const env = installDom();
const KEY = 'whatamievendoing.canvas.3';
const GROUPS = [{ id: 'g', title: 'Group G' }, { id: 'h', title: 'Group H' }];
const CARD = { width: 200, height: 110 };

function renderCard(data) {
  const el = env.document.createElement('a');
  el.className = 'card';
  el.size = { ...CARD };
  el.textContent = data.title;
  return el;
}

const node = (id, group, extra = {}) => ({
  id, kind: 'pr', title: id, url: `https://example.test/${id}`, group, subgroup: null, extra: false, avatarUrl: null, ...extra,
});
const boardOf = (nodes, links = []) => ({ builtAt: '2026-12-22T10:00:00Z', sources: {}, groups: GROUPS, bundles: singles(nodes), nodes, links });
const link = (source, target) => ({ id: `blocked-by:${source}->${target}`, source, target, kind: 'blocked-by', resolved: false });

// A saved place written as [x, y, pinned, tether] is completed as a save has it: the home and size of its card.
const HOME = { a: 'g/', b: 'g/', far: 'h/' };
const whole = (nodes) => Object.fromEntries(Object.entries(nodes).map(([id, [x, y, pinned = false, tether = 0]]) => [id, [x, y, pinned, tether, HOME[id], CARD.width, CARD.height, false]]));
function storageOf(state = null) {
  const map = new Map();
  if (state) map.set(KEY, JSON.stringify(state.nodes ? { ...state, nodes: whole(state.nodes) } : state));
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)) };
}
const saved = (storage) => JSON.parse(storage.map.get(KEY));

function makeCanvas(storage, { reduced = false, reserved } = {}) {
  const root = env.newRoot();
  const seen = { blobUpdates: 0, blobK: null, linkK: null, follow: null };
  const canvas = createCanvas({
    root,
    renderCard,
    createLinks: (svg, opts) => {
      seen.follow = opts.onFollow;
      return { update(o) { seen.linkK = o.scale; } };
    },
    createBlobs: () => ({ update(list, k) { seen.blobUpdates += 1; seen.blobK = k; } }),
    storage,
    reduced,
    reserved,
  });
  const world = root.children[0];
  const cards = world.children.find((c) => c.className === 'canvas-bundles');
  return { canvas, root, seen, world, cards, controls: root.children[1] };
}

const bundleOf = (cards, id) => cards.children.find((s) => s.dataset.bundle === id);
// A bundle of one card: its only column's only cell, which holds the card and then its link stops.
const cellOf = (bundle) => bundle.children[0].children[0];
const cardIn = (bundle) => cellOf(bundle).firstChild;
const stopsIn = (bundle) => cellOf(bundle).lastChild;
const topLeft = (slot) => {
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(slot.style.transform);
  return { x: Number(m[1]), y: Number(m[2]) };
};
const centreOf = (slot) => {
  const t = topLeft(slot);
  return { x: t.x + CARD.width / 2, y: t.y + CARD.height / 2 };
};
const transformsOf = (cards) => cards.children.map((s) => `${s.dataset.bundle}:${s.style.transform}`).sort();
const worldOf = (world) => {
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\) scale\(([\d.e-]+)\)/.exec(world.style.transform);
  return { x: Number(m[1]), y: Number(m[2]), k: Number(m[3]) };
};
const apart = (a, b) => Math.abs(a.x - b.x) >= CARD.width + GAP - 1 || Math.abs(a.y - b.y) >= CARD.height + GAP - 1;

test('the first board is laid out on screen, after it has been painted', () => {
  const { canvas } = makeCanvas(storageOf());
  canvas.show(boardOf([node('a', 'g'), node('b', 'g'), node('c', 'h')]));
  assert.ok(env.pending() > 0, 'the layout is left to the frames, not run before the first paint');
  env.runFrames();
  assert.equal(env.pending(), 0, 'the layout comes to rest');
});

test('a reload starts from the saved positions exactly', () => {
  const storage = storageOf();
  const nodes = [node('a', 'g'), node('b', 'g'), node('c', 'h')];
  const links = [link('a', 'b')];
  const first = makeCanvas(storage);
  first.canvas.show(boardOf(nodes, links));
  env.runFrames();
  const before = transformsOf(first.cards);

  const reload = makeCanvas(storage);
  reload.canvas.show(boardOf(nodes, links));
  env.runFrames();
  assert.deepEqual(transformsOf(reload.cards), before);
});

test('a new card is placed near its group, and the settled cards do not move', () => {
  const storage = storageOf();
  const first = makeCanvas(storage);
  const nodes = [node('a', 'g'), node('b', 'g'), node('c', 'g'), node('x', 'h')];
  first.canvas.show(boardOf(nodes));
  env.runFrames();
  const before = Object.fromEntries(first.cards.children.map((s) => [s.dataset.bundle, topLeft(s)]));

  first.canvas.show(boardOf([...nodes, node('new', 'g')]));
  env.runFrames();
  for (const id of ['a', 'b', 'c', 'x']) {
    assert.deepEqual(topLeft(bundleOf(first.cards, id)), before[id], `${id} did not move`);
  }
  const placed = centreOf(bundleOf(first.cards, 'new'));
  const mates = ['a', 'b', 'c'].map((id) => centreOf(bundleOf(first.cards, id)));
  const mid = { x: mates.reduce((s, p) => s + p.x, 0) / 3, y: mates.reduce((s, p) => s + p.y, 0) / 3 };
  assert.ok(Math.hypot(placed.x - mid.x, placed.y - mid.y) < 500, 'the new card is near its group');
  for (const id of ['a', 'b', 'c', 'x']) {
    assert.ok(apart(placed, centreOf(bundleOf(first.cards, id))), `the new card does not overlap ${id}`);
  }
});

test('following a link to a card off screen ends with both ends in view at a readable zoom', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [300, 300, false], b: [5000, 2600, false] },
  });
  const { canvas, seen, world } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')], [link('a', 'b')]));
  const before = world.style.transform;
  seen.follow(link('a', 'b'));
  env.runFrames();
  assert.notEqual(world.style.transform, before, 'the view moved');
  const v = worldOf(world);
  assert.ok(v.k >= 0.9, `zoom ${v.k} keeps titles readable`);
  const far = { x: 5000 + CARD.width / 2, y: 2600 + CARD.height / 2 };
  const sx = far.x * v.k + v.x, sy = far.y * v.k + v.y;
  assert.ok(sx >= 0 && sx <= 1440 && sy >= 0 && sy <= 900, 'the far card is on screen');
});

test('following a link whose ends are both on screen still ends at a readable zoom', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 0.3 },
    nodes: { a: [100, 100, false], b: [600, 400, false] },
  });
  const { canvas, seen, world } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')], [link('a', 'b')]));
  seen.follow(link('a', 'b'));
  env.runFrames();
  assert.ok(worldOf(world).k >= 0.9);
});

test('a pan moves only the world: no card, blob or link is redrawn', () => {
  const storage = storageOf();
  const { canvas, root, seen, world, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  const blobsBefore = seen.blobUpdates;
  const cardsBefore = transformsOf(cards);
  const worldBefore = world.style.transform;
  root.dispatchEvent(new FakeEvent('wheel', { deltaX: 0, deltaY: 60, deltaMode: 0, ctrlKey: false, clientX: 10, clientY: 10 }));
  env.runFrames();
  assert.equal(seen.blobUpdates, blobsBefore);
  assert.deepEqual(transformsOf(cards), cardsBefore);
  assert.notEqual(world.style.transform, worldBefore);
});

test('a card dropped onto another stays where it was dropped and pushes the other aside', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [0, 450, false], b: [400, 450, false] },
  });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  const aCard = cardIn(bundleOf(cards, 'a'));
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: aCard }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 60, clientY: 450, timeStamp: 10 }));
  env.flush(16);
  for (const x of [120, 200, 300, 400]) {
    env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: x, clientY: 450, timeStamp: 20 }));
    env.flush(32);
  }
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: 400, clientY: 450, timeStamp: 40 }));
  env.runFrames();
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 4), [400, 450, true, 0]);
  const b = centreOf(bundleOf(cards, 'b'));
  assert.ok(Math.abs(400 - b.x) >= CARD.width || Math.abs(450 - b.y) >= CARD.height, 'the card it landed on was pushed aside');
});

test('a pointer cancel ends the drag, and nothing keeps running', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false], b: [400, 450, false] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  const aCard = cardIn(bundleOf(cards, 'a'));
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: aCard }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 90, clientY: 450, timeStamp: 10 }));
  env.flush(16);
  env.window.dispatchEvent(new FakeEvent('pointercancel', { pointerId: 1, timeStamp: 20 }));
  env.runFrames();
  assert.equal(env.pending(), 0);
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 4), [0, 450, false, 0], 'the card goes back to where the drag began, not dropped');
  assert.deepEqual(topLeft(bundleOf(cards, 'a')), { x: -CARD.width / 2, y: 450 - CARD.height / 2 });
});

test('removing a card during its drag ends the drag', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false], b: [400, 450, false] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  const aCard = cardIn(bundleOf(cards, 'a'));
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: aCard }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 90, clientY: 450, timeStamp: 10 }));
  env.flush(16);
  canvas.show(boardOf([node('b', 'g')]));
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: 90, clientY: 450, timeStamp: 20 }));
  env.runFrames();
  assert.equal(env.pending(), 0);
  assert.equal(bundleOf(cards, 'a'), undefined, 'the removed card is gone');
});

test('a card keeps its links in its own cell, so Tab goes card, its links, then the next card', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 0, false], b: [400, 0, false] } });
  const { canvas, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')], [link('a', 'b')]));
  const bundle = bundleOf(cards, 'a');
  assert.deepEqual(cellOf(bundle).children.map((c) => c.className), ['card', 'link-stops']);
  assert.equal(stopsIn(bundle).children.length, 1);
  assert.equal(stopsIn(bundle).children[0].textContent, 'a is blocked by b');
  assert.equal(stopsIn(bundle).children[0].className, 'link-stop');
});

test('the minimap takes focus and has a name', () => {
  const { controls } = makeCanvas(storageOf());
  const svg = controls.children.find((c) => c.localName === 'svg');
  assert.equal(svg.getAttribute('tabindex'), '0');
  assert.match(svg.getAttribute('aria-label'), /arrow keys/);
});

test('a zoom hands the new scale to the links and blobs in the same frame', () => {
  const { canvas, root, seen, world } = makeCanvas(storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: {} }));
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')], [link('a', 'b')]));
  env.runFrames();
  root.dispatchEvent(new FakeEvent('wheel', { deltaX: 0, deltaY: -40, deltaMode: 0, ctrlKey: true, clientX: 10, clientY: 10 }));
  env.flush(16);
  const k = worldOf(world).k;
  assert.notEqual(k, 1);
  assert.equal(seen.linkK, k, 'the links drew at the new zoom');
  assert.equal(seen.blobK, k, 'the blobs drew at the new zoom');
});

test('the first placement does real work in frames: cards move off the origin and end visible', () => {
  const { canvas, cards } = makeCanvas(storageOf());
  canvas.show(boardOf([node('a', 'g'), node('b', 'g'), node('c', 'h')]));
  assert.ok(cards.children.every((s) => s.classList.contains('placing')), 'hidden while placed');
  env.runFrames();
  const spots = cards.children.map(topLeft);
  assert.ok(new Set(spots.map((p) => `${p.x},${p.y}`)).size === 3, 'the cards were moved apart by the frames');
  assert.ok(cards.children.every((s) => !s.classList.contains('placing') && s.classList.contains('arriving')), 'shown after placing');
});

test('a placed board shows all its cards in the frame their places are set, never before', () => {
  const { canvas, cards } = makeCanvas(storageOf());
  canvas.show(boardOf([node('a', 'g'), node('b', 'g'), node('c', 'h')]));
  let t = 0;
  for (let guard = 0; env.pending() && guard < 5000; guard++) {
    env.flush((t += 16));
    const shown = cards.children.filter((s) => !s.classList.contains('placing'));
    if (!shown.length) continue;
    // The first frame that shows any card shows all of them, each already at its place.
    assert.equal(shown.length, cards.children.length, 'every card shows in the same frame');
    assert.ok(shown.every((s) => s.style.transform.startsWith('translate(')), 'each card had its place when it showed');
    break;
  }
  assert.ok(cards.children.every((s) => !s.classList.contains('placing')), 'the board was shown');
});

test('a tether saved with a card comes back on reload, and the card is still hinted from the screen', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [5000, 2600, true, 2], b: [0, 0, false, 0] },
  });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 4), [5000, 2600, true, 2]);
  assert.deepEqual(topLeft(bundleOf(cards, 'a')), { x: 5000 - CARD.width / 2, y: 2600 - CARD.height / 2 });
  const hint = root.children.find((c) => c.dataset?.key === 'bundle:a');
  assert.ok(hint, 'the tethered card that is off screen has an edge hint');
});

test('following a link from one end lands on the OTHER end', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [300, 300, false, 0], b: [5000, 2600, false, 0] },
  });
  const { canvas, world, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')], [link('a', 'b')]));
  env.runFrames();
  const before = worldOf(world);
  // a is on screen; its link stop leads to b, which starts off screen.
  const stop = stopsIn(bundleOf(cards, 'a')).children[0];
  stop.dispatchEvent(new FakeEvent('click'));
  env.runFrames();
  const v = worldOf(world);
  assert.notDeepEqual([v.x, v.y], [before.x, before.y], 'the view moved');
  const b = centreOf(bundleOf(cards, 'b'));
  const sx = b.x * v.k + v.x, sy = b.y * v.k + v.y;
  assert.ok(v.k >= 0.9, `zoom ${v.k} keeps titles readable`);
  assert.ok(sx >= 0 && sx <= 1440 && sy >= 0 && sy <= 900, 'the other card is on screen');
});

test('focusing a card that is off screen brings it into view', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [5000, 2600, false, 0] } });
  const { canvas, root, world, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  root.dispatchEvent(new FakeEvent('focusin', { target: cardIn(bundleOf(cards, 'a')) }));
  env.runFrames();
  const v = worldOf(world);
  const c = centreOf(bundleOf(cards, 'a'));
  const sx = c.x * v.k + v.x, sy = c.y * v.k + v.y;
  assert.ok(sx >= 0 && sx <= 1440 && sy >= 0 && sy <= 900, 'the focused card is on screen');
});

test('the click that ends a drag is swallowed, and a later click is not', async () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [400, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  const aCard = cardIn(bundleOf(cards, 'a'));
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: aCard }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 90, clientY: 450, timeStamp: 10 }));
  env.flush(16);
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: 90, clientY: 450, timeStamp: 20 }));
  const ending = new FakeEvent('click', { target: aCard });
  root.dispatchEvent(ending);
  assert.equal(ending.defaultPrevented, true, 'the click that ends the drag is swallowed');
  await new Promise((r) => setTimeout(r, 5));
  const later = new FakeEvent('click', { target: aCard });
  root.dispatchEvent(later);
  assert.equal(later.defaultPrevented, false, 'a later click on the card works');
});

test('a press that does not move is a plain click, not swallowed', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  const aCard = cardIn(bundleOf(cards, 'a'));
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: aCard }));
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: 0, clientY: 450, timeStamp: 5 }));
  const click = new FakeEvent('click', { target: aCard });
  root.dispatchEvent(click);
  assert.equal(click.defaultPrevented, false);
});

const down = (root, a, x, y) => root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: x, clientY: y, timeStamp: 0, target: cardIn(a) }));
const moveTo = (x, y, t = 10) => env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: x, clientY: y, timeStamp: t }));
const up = (x, y) => env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: x, clientY: y, timeStamp: 40 }));

test('a drag whose pointer rests keeps no frames running once the cards have settled', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [400, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  down(root, bundleOf(cards, 'a'), 0, 450);
  moveTo(90, 450);
  env.runFrames();
  assert.equal(env.pending(), 0, 'a still pointer requests no more frames');
  up(90, 450);
  env.runFrames();
});

test('a drag held in the edge band keeps panning the view', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [700, 450, false, 0] } });
  const { canvas, root, world, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  down(root, bundleOf(cards, 'a'), 700, 450);
  moveTo(1420, 450);
  const before = world.style.transform;
  env.flush(16);
  env.flush(32);
  assert.notEqual(world.style.transform, before, 'the view pans while the card rests at the edge');
  assert.ok(env.pending() > 0, 'frames keep running while the pointer is in the band');
  up(1420, 450);
  env.runFrames();
});

test('a card dropped far from its group is saved with a tether', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [400, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  down(root, bundleOf(cards, 'a'), 0, 450);
  moveTo(90, 450, 5);
  env.flush(16);
  moveTo(1300, 450, 20);
  env.runFrames();
  up(1300, 450);
  env.runFrames();
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 4), [1300, 450, true, 2], 'the far card is saved pinned, with a group tether');
});

test('a board given during a drag waits for the drop, then shows', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [400, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  down(root, bundleOf(cards, 'a'), 0, 450);
  moveTo(90, 450);
  env.flush(16);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g'), node('c', 'g')]));
  canvas.show(boardOf([node('b', 'g'), node('c', 'g')]));
  assert.ok(bundleOf(cards, 'a'), 'nothing changes under the drag');
  moveTo(140, 450, 20);
  env.flush(32);
  up(140, 450);
  env.runFrames();
  assert.equal(bundleOf(cards, 'a'), undefined, 'the drop applies the newest board');
  assert.ok(bundleOf(cards, 'c'), 'the new card is there');
});

test('nothing is saved while a card is being dragged; the drop saves its places', async () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [400, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  down(root, bundleOf(cards, 'a'), 0, 450);
  moveTo(90, 450);
  env.runFrames();
  root.dispatchEvent(new FakeEvent('wheel', { deltaX: 0, deltaY: 60, deltaMode: 0, ctrlKey: false, clientX: 10, clientY: 10 }));
  await new Promise((r) => setTimeout(r, 350));
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 4), [0, 450, false, 0], 'the pending save did not write the drag');
  up(90, 450);
  env.runFrames();
  assert.equal(saved({ map: storage.map }).nodes.a[2], true, 'the drop saved the card');
});

test('two new cards given together each find a place of their own, not the origin', () => {
  const storage = storageOf();
  const first = makeCanvas(storage);
  const nodes = [node('a', 'g'), node('b', 'g'), node('c', 'h')];
  first.canvas.show(boardOf(nodes));
  env.runFrames();
  first.canvas.show(boardOf([...nodes, node('n1', 'g'), node('n2', 'g')]));
  env.runFrames();
  const n1 = centreOf(bundleOf(first.cards, 'n1')), n2 = centreOf(bundleOf(first.cards, 'n2'));
  assert.ok(apart(n1, n2), 'the two new cards do not overlap');
  for (const id of ['a', 'b', 'c']) assert.ok(apart(n1, centreOf(bundleOf(first.cards, id))), `n1 does not overlap ${id}`);
  for (const id of ['a', 'b', 'c']) assert.ok(apart(n2, centreOf(bundleOf(first.cards, id))), `n2 does not overlap ${id}`);
  assert.ok(topLeft(bundleOf(first.cards, 'n1')).x !== 0 || topLeft(bundleOf(first.cards, 'n1')).y !== 0, 'n1 is not at the origin');
});

// The group's cards are far from the origin. A waiting card still at the origin must not count as one of its mates and
// pull the new cards back towards it.
test('new cards join their group where the group is, far from the origin', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [2000, 1500, true, 0], b: [2250, 1500, true, 0] },
  });
  const { canvas, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  canvas.show(boardOf([node('a', 'g'), node('b', 'g'), node('n1', 'g'), node('n2', 'g')]));
  env.runFrames();
  for (const id of ['n1', 'n2']) {
    const c = centreOf(bundleOf(cards, id));
    const near = Math.min(...['a', 'b'].map((o) => { const m = centreOf(bundleOf(cards, o)); return Math.hypot(c.x - m.x, c.y - m.y); }));
    assert.ok(near < 400, `${id} is ${Math.round(near)} px from the nearest card of its group`);
  }
});

// f1 links to f2, which links to a card on the board: f2 is placed first, however they arrive.
test('new cards with no group that arrive together are placed nearest their links, whatever order they come in', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [0, 0, true, 0], far: [5000, 0, true, 0] },
  });
  const { canvas, cards } = makeCanvas(storage);
  const old = [node('a', 'g'), node('far', 'h')];
  canvas.show(boardOf(old));
  env.runFrames();
  canvas.show(boardOf([...old, node('f1', null), node('f2', null)], [link('f1', 'f2'), link('f2', 'a')]));
  env.runFrames();
  const f1 = centreOf(bundleOf(cards, 'f1')), f2 = centreOf(bundleOf(cards, 'f2'));
  assert.ok(Math.hypot(f1.x - f2.x, f1.y - f2.y) < 700, `f1 is ${Math.round(Math.hypot(f1.x - f2.x, f1.y - f2.y))} px from f2`);
});

// A cloud's element, as blobs.js will mark it: a path or title carrying its blob id.
const blobEl = (id) => {
  const el = env.document.createElement('path');
  el.setAttribute('data-blob', id);
  return el;
};

test('pressing a cloud and moving drags the whole group with the pointer, cards and all', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [220, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: blobEl('g') }));
  moveTo(40, 450, 5);
  env.flush(16);
  moveTo(190, 450, 20);
  env.runFrames();
  up(190, 450);
  env.runFrames();
  const s = saved({ map: storage.map }).nodes;
  assert.deepEqual([s.a[0], s.b[0]], [190, 410], 'both cards moved by the pointer\'s 190 px');
  assert.equal(s.a[2], true, 'the moved card is saved as placed');
  assert.deepEqual(topLeft(bundleOf(cards, 'a')), { x: 190 - CARD.width / 2, y: 450 - CARD.height / 2 });
});

test('a cloud pressed without moving does nothing, and its click is not swallowed', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0] } });
  const { canvas, root } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  const el = blobEl('g');
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: el }));
  up(0, 450);
  const click = new FakeEvent('click', { target: el });
  root.dispatchEvent(click);
  assert.equal(click.defaultPrevented, false);
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 4), [0, 450, false, 0]);
});

test('the middle button pans from over a card, and leaves the card where it is', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0] } });
  const { canvas, root, world, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  const before = worldOf(world);
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 2, button: 1, clientX: 100, clientY: 100, timeStamp: 0, target: cardIn(bundleOf(cards, 'a')) }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 2, clientX: 160, clientY: 130, timeStamp: 10 }));
  env.flush(16);
  const after = worldOf(world);
  assert.deepEqual([after.x - before.x, after.y - before.y], [60, 30], 'the view panned with the pointer');
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 2, clientX: 160, clientY: 130, timeStamp: 20 }));
  env.runFrames();
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 4), [0, 450, false, 0], 'the card did not move');
});

test('a cloud drag ended by a pointer cancel puts every card back and saves the old places', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [220, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: blobEl('g') }));
  moveTo(40, 450, 5);
  env.flush(16);
  moveTo(190, 450, 20);
  env.runFrames();
  env.window.dispatchEvent(new FakeEvent('pointercancel', { pointerId: 1, timeStamp: 30 }));
  env.runFrames();
  assert.equal(env.pending(), 0);
  assert.deepEqual(topLeft(bundleOf(cards, 'a')), { x: -CARD.width / 2, y: 450 - CARD.height / 2 }, 'the cloud is back where it began');
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 4), [0, 450, false, 0], 'and nothing was dropped');
});

test('a board given during a cloud drag waits for the drop, then shows with the cloud where it was dropped', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [220, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: blobEl('g') }));
  moveTo(40, 450, 5);
  env.flush(16);
  moveTo(190, 450, 20);
  env.runFrames();
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  up(190, 450);
  env.runFrames();
  const s = saved({ map: storage.map }).nodes;
  assert.deepEqual([s.a[0], s.b[0]], [190, 410], 'the drop is saved, and the refresh did not undo it');
  assert.deepEqual(topLeft(bundleOf(cards, 'a')), { x: 190 - CARD.width / 2, y: 450 - CARD.height / 2 });
});

// A Space held down, then the window loses focus or the page is hidden before its key-up arrives.
const spaceHeldThen = (root, after) => {
  env.document.dispatchEvent(new FakeEvent('keydown', { key: ' ', target: root, timeStamp: 0 }));
  after();
};
test('losing the window focus ends a held Space, so a card drag moves the card and not the view', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0] } });
  const { canvas, root, world, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  spaceHeldThen(root, () => env.window.dispatchEvent(new FakeEvent('blur', { timeStamp: 1 })));
  const view = worldOf(world);
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 2, target: cardIn(bundleOf(cards, 'a')) }));
  moveTo(90, 450, 10);
  env.flush(16);
  up(90, 450);
  env.runFrames();
  assert.deepEqual(worldOf(world), view, 'the view did not pan');
  assert.equal(saved({ map: storage.map }).nodes.a[0], 90, 'the card moved with the pointer');
});
test('a page hidden while Space is held ends the held Space, so a card drag moves the card', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0] } });
  const { canvas, root, world, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  spaceHeldThen(root, () => {
    env.document.visibilityState = 'hidden';
    env.document.dispatchEvent(new FakeEvent('visibilitychange', { timeStamp: 1 }));
  });
  const view = worldOf(world);
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 2, target: cardIn(bundleOf(cards, 'a')) }));
  moveTo(90, 450, 10);
  env.flush(16);
  up(90, 450);
  env.runFrames();
  assert.deepEqual(worldOf(world), view, 'the view did not pan');
  assert.equal(saved({ map: storage.map }).nodes.a[0], 90, 'the card moved with the pointer');
});

test('the middle button\'s auxclick over a card is swallowed too, so no link opens in another tab', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  const link = cardIn(bundleOf(cards, 'a'));
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 2, button: 1, clientX: 100, clientY: 100, timeStamp: 0, target: link }));
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 2, clientX: 100, clientY: 100, timeStamp: 20 }));
  env.runFrames();
  const aux = new FakeEvent('auxclick', { button: 1, target: link, timeStamp: 21 });
  root.dispatchEvent(aux);
  assert.equal(aux.defaultPrevented, true);
});

test('an edge hint stays clear of the reserved rectangle in the top left, read when hints are drawn', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [-300, -102, true, 2], b: [0, 0, false, 0] },
  });
  const pill = { x: 0, y: 0, width: 300, height: 120 };
  const { canvas, root } = makeCanvas(storage, { reserved: () => pill });
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  const hint = root.children.find((c) => c.dataset?.key === 'bundle:a');
  assert.ok(hint, 'the card off screen to the left has an edge hint');
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(hint.style.transform);
  const y = Number(m[2]);
  const HINT_HEIGHT = 24; // HINT.height in canvas.js
  assert.ok(y >= pill.y + pill.height || y + HINT_HEIGHT <= pill.y, `hint at y ${y} clears the rectangle`);
});

test('a hint with no free place is not shown, and comes back when there is room', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [-300, -102, true, 2], b: [0, 0, false, 0] },
  });
  let pill = { x: 0, y: 0, width: 5000, height: 5000 };
  const { canvas, root } = makeCanvas(storage, { reserved: () => pill });
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  const hint = () => root.children.find((c) => c.dataset?.key === 'bundle:a');
  assert.equal(hint(), undefined);
  pill = null;
  canvas.redraw();
  env.runFrames();
  assert.ok(hint(), 'with room again, the hint is back');
});

test('a canvas that changes size redraws its hints and the minimap frame', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [5000, 450, true, 2], b: [300, 450, false, 0] } });
  const { canvas, root, controls } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  const hintX = () => Number(/translate\((-?[\d.e-]+)px/.exec(root.children.find((c) => c.dataset?.key === 'bundle:a').style.transform)[1]);
  const frame = controls.children.at(-1).children.at(-1);
  assert.ok(hintX() > 1000, 'the hint is at the right edge');
  env.resize(root, 600, 700);
  env.runFrames();
  assert.ok(hintX() < 600, `the hint is inside the new width, not at ${hintX()}`);
  assert.deepEqual([frame.getAttribute('width'), frame.getAttribute('height')], ['600', '700']);
});

const tickets = (status) => [node('a', 'g', { title: 'a', status }), node('b', 'g', { title: 'b' })];
const blocked = (resolved) => [{ ...link('a', 'b'), resolved }];

test('a refresh that rebuilds the focused card leaves the focus on it, and does not move the view', () => {
  const { canvas, root, world, cards } = makeCanvas(storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [200, 450, false, 0], b: [600, 450, false, 0] } }));
  canvas.show(boardOf(tickets('pending'), blocked(false)));
  env.runFrames();
  cardIn(bundleOf(cards, 'a')).focus();
  root.dispatchEvent(new FakeEvent('wheel', { deltaX: 4000, deltaY: 0, deltaMode: 0 })); // the card is now off the screen
  env.runFrames();
  const view = worldOf(world);
  const before = cardIn(bundleOf(cards, 'a'));
  canvas.show(boardOf(tickets('passing'), blocked(false)));
  env.runFrames();
  assert.notEqual(cardIn(bundleOf(cards, 'a')), before, 'the card was rebuilt');
  assert.equal(env.document.activeElement, cardIn(bundleOf(cards, 'a')));
  assert.deepEqual(worldOf(world), view);
});

test('a refresh that rebuilds the link buttons leaves the focus on the same link, and on nothing when it is gone', () => {
  const { canvas, cards } = makeCanvas(storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [200, 450, false, 0], b: [600, 450, false, 0] } }));
  canvas.show(boardOf(tickets('x'), blocked(false)));
  env.runFrames();
  const stops = () => stopsIn(bundleOf(cards, 'a')).children;
  stops()[0].focus();
  const before = stops()[0];
  canvas.show(boardOf(tickets('x'), blocked(true)));
  env.runFrames();
  assert.notEqual(stops()[0], before, 'the button was rebuilt');
  assert.equal(env.document.activeElement, stops()[0]);
  canvas.show(boardOf(tickets('x')));
  env.runFrames();
  assert.equal(env.document.activeElement, null);
});

test('redraw re-reads the reserved rectangle, so a pill that changed size moves the hints without a pan', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [-300, -102, true, 2], b: [0, 0, false, 0] },
  });
  let pill = null;
  const { canvas, root } = makeCanvas(storage, { reserved: () => pill });
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  pill = { x: 0, y: 0, width: 300, height: 120 };
  canvas.redraw();
  env.runFrames();
  const hint = root.children.find((c) => c.dataset?.key === 'bundle:a');
  const y = Number(/translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(hint.style.transform)[2]);
  assert.ok(y >= pill.height || y + 24 <= pill.y, `hint at y ${y} clears the rectangle after redraw`);
});

// A move that reports the buttons held: a mouse with none held after a lost release, or a touch or pen still in contact (1).
const held = (id, x, y, buttons, t = 10) => env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: id, buttons, clientX: x, clientY: y, timeStamp: t }));

test('a card drag whose release was lost ends at the place it was last held, and a held button keeps it going', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  down(root, bundleOf(cards, 'a'), 0, 450);
  held(1, 90, 450, 1);
  env.runFrames();
  assert.deepEqual(topLeft(bundleOf(cards, 'a')), { x: 90 - CARD.width / 2, y: 450 - CARD.height / 2 }, 'a held button drags it');
  held(1, 300, 450, 0, 30);
  assert.equal(root.classList.contains('dragging'), false, 'the drag ended');
  env.runFrames();
  assert.deepEqual(saved({ map: storage.map }).nodes.a.slice(0, 3), [90, 450, true], 'saved where it was last held, not where the lost move was');
  held(1, 400, 450, 1, 40);
  env.runFrames();
  assert.deepEqual(topLeft(bundleOf(cards, 'a')), { x: 90 - CARD.width / 2, y: 450 - CARD.height / 2 }, 'a move after the drag ended moves nothing');
});

test('a cloud drag whose release was lost ends at its last held place', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [220, 450, false, 0] } });
  const { canvas, root } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: blobEl('g') }));
  held(1, 190, 450, 1, 20);
  held(1, 300, 450, 0, 30);
  assert.equal(root.classList.contains('dragging'), false, 'the drag ended');
  env.runFrames();
  const s = saved({ map: storage.map }).nodes;
  assert.deepEqual([s.a[0], s.b[0]], [190, 410], 'both cards stay at the last held place');
});

test('a pan whose release was lost stops panning', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g')]));
  env.runFrames();
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 2, button: 1, clientX: 100, clientY: 100, timeStamp: 0, target: cardIn(bundleOf(cards, 'a')) }));
  held(2, 160, 130, 1);
  assert.equal(root.classList.contains('panning'), true, 'panning while held');
  held(2, 300, 300, 0, 20);
  assert.equal(root.classList.contains('panning'), false, 'the pan ended');
});

test('a pan just before the page is hidden is saved then, not left to the pause, so following the other view keeps it', () => {
  const storage = storageOf();
  const { canvas, root } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  const before = saved(storage).view;
  root.dispatchEvent(new FakeEvent('wheel', { deltaX: 0, deltaY: 60, deltaMode: 0, ctrlKey: false, clientX: 10, clientY: 10 }));
  assert.deepEqual(saved(storage).view, before, 'the pan is not saved yet: the pause has not run out');
  env.window.dispatchEvent(new FakeEvent('pagehide'));
  assert.notDeepEqual(saved(storage).view, before, 'the pan is in storage when the page is hidden');
});

const wheelPan = (root) => root.dispatchEvent(new FakeEvent('wheel', { deltaX: 0, deltaY: 60, deltaMode: 0, ctrlKey: false, clientX: 10, clientY: 10 }));
const pageHide = () => env.window.dispatchEvent(new FakeEvent('pagehide'));
const pageShow = () => env.window.dispatchEvent(new FakeEvent('pageshow'));

test('a save whose pause has already run is not run again when the page is hidden mid-glide', async () => {
  const storage = storageOf();
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  const before = storage.map.get(KEY);
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 2, button: 1, clientX: 100, clientY: 100, timeStamp: 0, target: cardIn(bundleOf(cards, 'a')) }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 2, buttons: 1, clientX: 160, clientY: 130, timeStamp: 10 }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 2, buttons: 1, clientX: 220, clientY: 160, timeStamp: 20 }));
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 2, clientX: 220, clientY: 160, timeStamp: 30 }));
  env.flush(16);
  env.flush(32);
  await new Promise((r) => setTimeout(r, 350)); // the pause after the pan runs, mid-glide: it saves the view then
  const paused = storage.map.get(KEY);
  assert.notEqual(paused, before, 'the pause saved the view mid-glide');
  env.flush(48);
  env.flush(64);
  assert.ok(env.pending() > 0, 'the glide is still going, with nothing pending');
  pageHide();
  assert.equal(storage.map.get(KEY), paused, 'the view the glide has reached since is not saved');
});

test('a save pending during a card drag is not written when the page is hidden; the drop still saves', async () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false, 0], b: [400, 450, false, 0] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  down(root, bundleOf(cards, 'a'), 0, 450);
  moveTo(90, 450);
  env.runFrames();
  const during = storage.map.get(KEY);
  wheelPan(root);
  pageHide();
  assert.equal(storage.map.get(KEY), during, 'the drag is not written');
  up(90, 450);
  env.runFrames();
  assert.equal(saved({ map: storage.map }).nodes.a[2], true, 'the drop saved the card');
});

test('a save pending while cards with no saved place are being placed is not written when the page is hidden', () => {
  const storage = storageOf();
  const { canvas, root } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  const before = storage.map.get(KEY);
  canvas.show(boardOf([node('c', 'g'), node('d', 'g')])); // all new: placed again, hidden until drawn
  wheelPan(root);
  pageHide();
  assert.equal(storage.map.get(KEY), before, 'the cards still being placed are not saved');
});

test('after the page is hidden and shown again, the next pan is saved', async () => {
  const storage = storageOf();
  const { canvas, root } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  env.runFrames();
  wheelPan(root);
  pageHide();
  pageShow();
  const afterHide = storage.map.get(KEY);
  wheelPan(root);
  await new Promise((r) => setTimeout(r, 350));
  assert.notEqual(storage.map.get(KEY), afterHide, 'the pan after showing again is saved');
});
