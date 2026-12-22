import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, FakeEvent } from './fake-dom.js';
import { createCanvas } from '../../web/canvas.js';
import { GAP } from '../../web/layout.js';

const env = installDom();
const KEY = 'whatamidoing.canvas';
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
const boardOf = (nodes, links = []) => ({ builtAt: '2026-12-22T10:00:00Z', sources: {}, groups: GROUPS, nodes, links });
const link = (source, target) => ({ id: `blocked-by:${source}->${target}`, source, target, kind: 'blocked-by', resolved: false });

function storageOf(state = null) {
  const map = new Map();
  if (state) map.set(KEY, JSON.stringify(state));
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)) };
}
const saved = (storage) => JSON.parse(storage.map.get(KEY));

function makeCanvas(storage, { reduced = false } = {}) {
  const root = env.newRoot();
  const seen = { blobUpdates: 0, follow: null };
  const canvas = createCanvas({
    root,
    renderCard,
    createLinks: (svg, opts) => {
      seen.follow = opts.onFollow;
      return { update() {} };
    },
    createBlobs: () => ({ update() { seen.blobUpdates += 1; } }),
    storage,
    reduced,
  });
  const world = root.children[0];
  const cards = world.children.find((c) => c.className === 'canvas-cards');
  return { canvas, root, seen, world, cards, controls: root.children[1] };
}

const slotOf = (cards, id) => cards.children.find((s) => s.firstChild.textContent === id);
const topLeft = (slot) => {
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(slot.style.transform);
  return { x: Number(m[1]), y: Number(m[2]) };
};
const centreOf = (slot) => {
  const t = topLeft(slot);
  return { x: t.x + CARD.width / 2, y: t.y + CARD.height / 2 };
};
const transformsOf = (cards) => cards.children.map((s) => `${s.firstChild.textContent}:${s.style.transform}`).sort();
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
  const before = Object.fromEntries(first.cards.children.map((s) => [s.firstChild.textContent, topLeft(s)]));

  first.canvas.show(boardOf([...nodes, node('new', 'g')]));
  env.runFrames();
  for (const id of ['a', 'b', 'c', 'x']) {
    assert.deepEqual(topLeft(slotOf(first.cards, id)), before[id], `${id} did not move`);
  }
  const placed = centreOf(slotOf(first.cards, 'new'));
  const mates = ['a', 'b', 'c'].map((id) => centreOf(slotOf(first.cards, id)));
  const mid = { x: mates.reduce((s, p) => s + p.x, 0) / 3, y: mates.reduce((s, p) => s + p.y, 0) / 3 };
  assert.ok(Math.hypot(placed.x - mid.x, placed.y - mid.y) < 500, 'the new card is near its group');
  for (const id of ['a', 'b', 'c', 'x']) {
    assert.ok(apart(placed, centreOf(slotOf(first.cards, id))), `the new card does not overlap ${id}`);
  }
});

test('following a link to a card off screen ends with both ends in view at a readable zoom', () => {
  const storage = storageOf({
    view: { x: 0, y: 0, k: 1 },
    nodes: { a: [300, 300, false], b: [5000, 2600, false] },
  });
  const { canvas, seen, world } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')], [link('a', 'b')]));
  seen.follow(link('a', 'b'));
  env.runFrames();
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
  const aCard = slotOf(cards, 'a').firstChild;
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: aCard }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 60, clientY: 450, timeStamp: 10 }));
  env.flush(16);
  for (const x of [120, 200, 300, 400]) {
    env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: x, clientY: 450, timeStamp: 20 }));
    env.flush(32);
  }
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: 400, clientY: 450, timeStamp: 40 }));
  env.runFrames();
  assert.deepEqual(saved({ map: storage.map }).nodes.a, [400, 450, true]);
  const b = centreOf(slotOf(cards, 'b'));
  assert.ok(apart({ x: 400, y: 450 }, b), 'the card it landed on was pushed aside');
});

test('a pointer cancel ends the drag, and nothing keeps running', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false], b: [400, 450, false] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  const aCard = slotOf(cards, 'a').firstChild;
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: aCard }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 90, clientY: 450, timeStamp: 10 }));
  env.flush(16);
  env.window.dispatchEvent(new FakeEvent('pointercancel', { pointerId: 1, timeStamp: 20 }));
  env.runFrames();
  assert.equal(env.pending(), 0);
  assert.equal(saved({ map: storage.map }).nodes.a[2], true, 'the card is left where it was');
});

test('removing a card during its drag ends the drag', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 450, false], b: [400, 450, false] } });
  const { canvas, root, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')]));
  const aCard = slotOf(cards, 'a').firstChild;
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: 0, clientY: 450, timeStamp: 0, target: aCard }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: 90, clientY: 450, timeStamp: 10 }));
  env.flush(16);
  canvas.show(boardOf([node('b', 'g')]));
  env.runFrames();
  assert.equal(env.pending(), 0);
});

test('a card keeps its links in its own slot, so Tab goes card, its links, then the next card', () => {
  const storage = storageOf({ view: { x: 0, y: 0, k: 1 }, nodes: { a: [0, 0, false], b: [400, 0, false] } });
  const { canvas, cards } = makeCanvas(storage);
  canvas.show(boardOf([node('a', 'g'), node('b', 'g')], [link('a', 'b')]));
  const slot = slotOf(cards, 'a');
  assert.deepEqual(slot.children.map((c) => c.className), ['card', 'link-stops']);
  assert.equal(slot.lastChild.children.length, 1);
  assert.equal(slot.lastChild.children[0].textContent, 'a is blocked by b');
  assert.equal(slot.lastChild.children[0].className, 'link-stop');
});

test('the minimap takes focus and has a name', () => {
  const { controls } = makeCanvas(storageOf());
  const svg = controls.children.find((c) => c.localName === 'svg');
  assert.equal(svg.getAttribute('tabindex'), '0');
  assert.match(svg.getAttribute('aria-label'), /arrow keys/);
});
