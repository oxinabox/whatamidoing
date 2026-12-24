// A bundle on the canvas is one piece: its tickets in a column on the left, its PRs in a column on the right, and it moves
// as one. Each card keeps its own rectangle, so links, focus and the link stops still belong to one card.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, FakeEvent } from './fake-dom.js';
import { createCanvas, FRAME } from '../../web/canvas.js';
import { linkCurve, LOOP_BOW, LOOP_ROOM, loopBow, loopRoom } from '../../web/links.js';
import { memoryStorage } from './sweep-helpers.js';

const env = installDom();
const KEY = 'whatamievendoing.canvas.4';
const GROUPS = [{ id: 'my-in-progress', title: 'Mine' }, { id: 'could-review', title: 'Could review' }];
const GAP = 0; // the two columns of a bundle touch

const card = (id, kind, extra = {}) => ({
  id, kind, title: id, url: `https://example.test/${id}`, group: 'my-in-progress', subgroup: null, extra: false,
  avatarUrl: null, width: 240, height: 100, ...extra,
});
const boardOf = (nodes, bundles, links = []) => ({ builtAt: '2026-12-22T10:00:00Z', sources: {}, groups: GROUPS, nodes, bundles, links });
const link = (source, target) => ({ id: `stack:${source}->${target}`, source, target, kind: 'stack' });

// A fresh canvas on `storage`. The rectangles the links are drawn at are kept in `seen`.
function open(storage = memoryStorage(), extra = {}) {
  const root = env.newRoot();
  const seen = {};
  const canvas = createCanvas({
    ...extra,
    root,
    renderCard: (data) => {
      const el = env.document.createElement('a');
      el.className = 'card';
      el.size = { width: data.width, height: data.height };
      el.textContent = data.id;
      return el;
    },
    createLinks: (svg, { onFollow }) => {
      seen.follow = onFollow;
      return { update: (o) => { seen.rects = o.rects; seen.links = o.links; } };
    },
    createBlobs: () => ({ update() {} }),
    storage,
    reduced: true,
  });
  const cards = root.children[0].children.find((c) => c.className === 'canvas-bundles');
  const show = (board) => { canvas.show(board); env.runFrames(); };
  return { canvas, root, cards, seen, storage, show };
}

const bundleOf = (cards, id) => cards.children.find((b) => b.dataset.bundle === id);
const columnsOf = (bundle) => bundle.children;
const cellsOf = (bundle) => columnsOf(bundle).flatMap((column) => column.children);
const cardEl = (bundle, id) => cellsOf(bundle).find((cell) => cell.firstChild.textContent === id).firstChild;
const topLeft = (el) => {
  const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(el.style.transform);
  return { x: Number(m[1]), y: Number(m[2]) };
};
const centreOf = (bundle) => {
  const t = topLeft(bundle);
  return { x: t.x + bundle.offsetWidth / 2, y: t.y + bundle.offsetHeight / 2 };
};
const sameCentre = (a, b) => Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;

// Pointer events on one card, dragged by (dx, dy) and dropped.
function dragCard(root, target, dx, dy) {
  const at = { x: 700, y: 450 }; // away from the edge band, which pans the view
  root.dispatchEvent(new FakeEvent('pointerdown', { pointerId: 1, button: 0, clientX: at.x, clientY: at.y, timeStamp: 0, target }));
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: at.x + 10, clientY: at.y, timeStamp: 10 }));
  env.flush(16);
  env.window.dispatchEvent(new FakeEvent('pointermove', { pointerId: 1, clientX: at.x + dx, clientY: at.y + dy, timeStamp: 20 }));
  env.flush(32);
  env.window.dispatchEvent(new FakeEvent('pointerup', { pointerId: 1, clientX: at.x + dx, clientY: at.y + dy, timeStamp: 40 }));
  env.runFrames();
}

test('a bundle of two tickets and three PRs is one piece: tickets on the left, PRs on the right, centred on each other', () => {
  const nodes = [card('T1', 'ticket'), card('T2', 'ticket'), card('P1', 'pr'), card('P2', 'pr'), card('P3', 'pr')];
  const view = open();
  view.show(boardOf(nodes, [{ id: 'T1', tickets: ['T1', 'T2'], prs: ['P1', 'P2', 'P3'] }]));

  assert.equal(view.cards.children.length, 1, 'one layout item for the bundle');
  const bundle = bundleOf(view.cards, 'T1');
  assert.equal(columnsOf(bundle).length, 2);
  assert.deepEqual(columnsOf(bundle)[0].children.map((c) => c.firstChild.textContent), ['T1', 'T2']);
  assert.deepEqual(columnsOf(bundle)[1].children.map((c) => c.firstChild.textContent), ['P1', 'P2', 'P3']);
  const r = view.seen.rects;
  assert.ok(r.get('P1').x === r.get('T1').x + r.get('T1').width - 2 * FRAME.side, 'the two frames overlap by their sides, so no gap shows between the columns');
  assert.ok(r.get('T2').x === r.get('T1').x, 'tickets share a column');
  assert.ok(r.get('P3').x === r.get('P1').x, 'PRs share a column');
  const centre = (ids) => ids.reduce((s, id) => s + r.get(id).y + r.get(id).height / 2, 0) / ids.length;
  assert.ok(Math.abs(centre(['T1', 'T2']) - centre(['P1', 'P2', 'P3'])) < 0.01, 'the two columns are centred on each other');
});

test('a pair is one bundle: a ticket beside its PR, and no line is drawn between them', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  assert.equal(view.cards.children.length, 1);
  const bundle = bundleOf(view.cards, 'T1');
  assert.equal(bundle.offsetWidth, 240 + GAP + 240 + 2 * FRAME.side);
  assert.equal(view.seen.rects.get('P1').x - view.seen.rects.get('T1').x, 240 + GAP);
  assert.deepEqual(view.seen.links, [], 'the renderer gets no link for the pair');
});

test('two columns are one framed piece: they touch, and the frame lies inside the bundle\'s size', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  const bundle = bundleOf(view.cards, 'T1');
  const r = view.seen.rects;
  assert.equal(r.get('P1').x, r.get('T1').x + 240, 'the PR frame starts 14 px inside the ticket frame\'s right edge');
  const origin = topLeft(bundle);
  const t = r.get('T1'), p = r.get('P1');
  assert.equal(t.x - origin.x, 0, 'the frame\'s left edge is the bundle\'s');
  assert.equal(origin.x + bundle.offsetWidth - (p.x + p.width), 0, 'and its right edge');
  assert.equal(t.y - origin.y, 0, 'its top edge');
  assert.equal(origin.y + bundle.offsetHeight - (t.y + t.height), 0, 'and its bottom, so the frame fills the bundle\'s size');
  assert.equal(t.height, 100 + FRAME.top + FRAME.bottom, 'a card\'s height, with the frame\'s top and foot');
});

test('the cards in a column touch: the card below overlaps the one above by their shared 3 px border', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('T2', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1', 'T2'], prs: ['P1'] }]));
  const [top, below] = columnsOf(bundleOf(view.cards, 'T1'))[0].children;
  assert.equal(below.offsetTop - top.offsetTop, 100 - FRAME.seam, 'no gap between them: the next card starts 3 px above the foot of this one');
});

test('a framed card offers its outer side at its row, and the top or bottom of the frame where it ends its column', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('T2', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1', 'T2'], prs: ['P1'] }]));
  const r = view.seen.rects;
  const sides = (id) => r.get(id).spots.map((s) => s.n.join(','));
  assert.deepEqual(sides('T1'), ['-1,0', '0,-1'], 'the first ticket: its left side, and the top above it, not the joint');
  assert.deepEqual(sides('T2'), ['-1,0', '0,1'], 'the last ticket: its left side, and the bottom below it');
  assert.deepEqual(sides('P1'), ['1,0', '0,-1', '0,1'], 'the only PR is the first and the last, so its top and bottom are both free');
  assert.deepEqual(r.get('T1').spots[0].p, [r.get('T1').x, r.get('T1').row], 'the left side is the frame\'s outer edge, at the ticket\'s row');
});

test('a link to a card on the right of a ticket ends on the ticket\'s outline, never at the joint under the PR column', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  const t = view.seen.rects.get('T1');
  const blocker = { x: 2000, y: t.row, width: 240, height: 100, row: t.row };
  const [x, y] = startOf(linkCurve(t, blocker));
  const joint = t.x + t.width - FRAME.side;
  assert.ok(x < joint, `the line ends at x ${x}, left of the joint at ${joint}`);
  assert.ok(x === t.x || y === t.y || y === t.y + t.height, 'and on the frame\'s outline: its outer side, its top or its bottom');
});

test('two PRs in one column that link to the same card on their right get two lines, each from its own row', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr'), card('P2', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1', 'P2'] }]));
  const [p1, p2] = [view.seen.rects.get('P1'), view.seen.rects.get('P2')];
  const other = { x: 2000, y: 0, width: 240, height: 100, row: 50 };
  const [, y1] = startOf(linkCurve(p1, other));
  const [, y2] = startOf(linkCurve(p2, other));
  assert.notEqual(y1, y2, 'their lines do not start at one place');
});

test('three tickets on two PRs, both PRs stacked on one card above: their two lines do not start at one place', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('T2', 'ticket'), card('T3', 'ticket'), card('P1', 'pr'), card('P2', 'pr')], [{ id: 'T1', tickets: ['T1', 'T2', 'T3'], prs: ['P1', 'P2'] }]));
  const [p1, p2] = [view.seen.rects.get('P1'), view.seen.rects.get('P2')];
  const above = { x: p1.x, y: p1.y - 500, width: 240, height: 100, row: p1.y - 450 };
  assert.notDeepEqual(startOf(linkCurve(p1, above)), startOf(linkCurve(p2, above)), 'the lower PR does not leave from the upper PR\'s place');
});

const startOf = (curve) => curve.d.match(/^M(-?[\d.]+) (-?[\d.]+)/).slice(1).map(Number);

test('where the columns of a bundle differ in height, the shorter one is marked short and the bundle carries the step', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr'), card('P2', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1', 'P2'] }]));
  const bundle = bundleOf(view.cards, 'T1');
  const [tickets, prs] = columnsOf(bundle);
  assert.ok(tickets.classList.contains('short'), 'the ticket column is the shorter one: 100 px against 197');
  assert.ok(!prs.classList.contains('short'));
  assert.equal(bundle.style['--step'], '48.5px', 'the step is half the difference, on each of the top and the bottom');
  assert.equal(tickets.style['--grow'], '0px', 'and a step this big is curved, not grown over');
});

test('a step under 24 px is no step: the shorter column\'s frame grows to meet the taller one\'s', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('T2', 'ticket'), card('P1', 'pr', { height: 170 })], [{ id: 'T1', tickets: ['T1', 'T2'], prs: ['P1'] }]));
  const bundle = bundleOf(view.cards, 'T1');
  const [tickets, prs] = columnsOf(bundle);
  assert.ok(prs.classList.contains('short'), 'the PR column is the shorter one: 170 px against 197');
  assert.ok(!tickets.classList.contains('short'));
  assert.equal(prs.style['--grow'], '13.5px', 'the step is 27 px, so the frame grows by half of it, 13.5 px, at the top and the bottom');
  assert.equal(bundle.style['--step'], '0px', 'and nothing curves');
});

test('columns of the same height have no step and no short one', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  const bundle = bundleOf(view.cards, 'T1');
  for (const column of columnsOf(bundle)) assert.equal(column.classList.contains('short'), false);
  assert.equal(bundle.style['--step'], '0px');
});

test('a stack link between two PRs in one bundle reaches the renderer, from one card to the other', () => {
  const view = open();
  view.show(boardOf(
    [card('T1', 'ticket'), card('P1', 'pr'), card('P2', 'pr')],
    [{ id: 'T1', tickets: ['T1'], prs: ['P1', 'P2'] }],
    [link('P1', 'P2')],
  ));
  const [drawn] = view.seen.links;
  assert.deepEqual(view.seen.links.map((l) => l.id), ['stack:P1->P2']);
  assert.equal(drawn.source, 'P1');
  assert.equal(drawn.target, 'P2');
  assert.ok(view.seen.rects.get('P2').row > view.seen.rects.get('P1').row, 'the target sits under the source, so the line runs down the column');
});

test('a bundle of one card is just its card: one column, one cell', () => {
  const view = open();
  view.show(boardOf([card('P1', 'pr')], [{ id: 'P1', tickets: [], prs: ['P1'] }]));
  const bundle = bundleOf(view.cards, 'P1');
  assert.equal(columnsOf(bundle).length, 1);
  assert.equal(bundle.offsetWidth, 240);
  assert.equal(view.seen.rects.get('P1').width, 240);
});

test('dragging a card drags its whole bundle, whichever card it is', () => {
  const view = open(memoryStorage());
  view.storage.setItem(KEY, JSON.stringify({ view: { x: 0, y: 0, k: 1 }, nodes: { T1: [0, 0, false, 'my-in-progress/', 240, 100] } }));
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  const start = centreOf(bundleOf(view.cards, 'T1'));
  const before = { t: { ...view.seen.rects.get('T1') }, p: { ...view.seen.rects.get('P1') } };
  dragCard(view.root, cardEl(bundleOf(view.cards, 'T1'), 'P1'), 60, 0);
  const moved = centreOf(bundleOf(view.cards, 'T1'));
  assert.equal(moved.x - start.x, 60, 'dragged by the PR, the bundle moved with the pointer');
  assert.equal(moved.y - start.y, 0);
  const t = view.seen.rects.get('T1'), p = view.seen.rects.get('P1');
  assert.equal(t.x - before.t.x, 60, 'the ticket moved with the bundle');
  assert.equal(p.x - before.p.x, 60, 'and so did the PR');

  const again = { t: { ...view.seen.rects.get('T1') }, p: { ...view.seen.rects.get('P1') } };
  dragCard(view.root, cardEl(bundleOf(view.cards, 'T1'), 'T1'), 0, 60);
  assert.equal(view.seen.rects.get('T1').y - again.t.y, 60, 'dragged by the ticket, the ticket moved down');
  assert.equal(view.seen.rects.get('P1').y - again.p.y, 60, 'and the PR went down with it');
});

test('a link ends on the frame of its card\'s column, at the card\'s row, so its arrowhead shows', () => {
  const view = open();
  view.show(boardOf(
    [card('T1', 'ticket'), card('P1', 'pr'), card('P2', 'pr')],
    [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }, { id: 'P2', tickets: [], prs: ['P2'] }],
    [link('P1', 'P2')],
  ));
  const r = view.seen.rects;
  const origin = topLeft(bundleOf(view.cards, 'T1'));
  assert.equal(r.get('T1').x, origin.x, 'the ticket\'s frame starts at the bundle\'s edge');
  assert.equal(r.get('P1').x, origin.x + 240, 'the PR\'s frame starts where the ticket column ends');
  assert.equal(r.get('P1').width, 240 + 2 * FRAME.side, 'it is the whole PR column with its frame');
  assert.equal(r.get('P1').row - r.get('P1').y, FRAME.top + 50, 'its row is the card\'s middle, inside the frame');
  assert.equal(r.get('P2').width, 240, 'a bundle of one card has no frame: its own rectangle');
  assert.deepEqual(view.seen.links.map((l) => l.id), ['stack:P1->P2'], 'the renderer gets the link');
  const [drawn] = view.seen.links;
  assert.ok(r.has(drawn.source) && r.has(drawn.target), 'both ends are drawn at their cards');
});

test('a stack link between two PRs of one bundle loops out past their column, and the bundle leaves room for it', () => {
  const view = open();
  view.show(boardOf(
    [card('T1', 'ticket'), card('P1', 'pr'), card('P2', 'pr')],
    [{ id: 'T1', tickets: ['T1'], prs: ['P1', 'P2'] }],
    [link('P1', 'P2')],
  ));
  assert.deepEqual(view.seen.links[0].loop, { bow: LOOP_BOW, side: 'right' }, 'the renderer is told how far the link loops, and on which side');
  assert.equal(bundleOf(view.cards, 'T1').offsetWidth, 240 + 240 + 2 * FRAME.side + LOOP_ROOM, 'the bundle is its columns plus the loop\'s room');
});

test('a blocked-by link between two tickets of one bundle loops out on the left of the ticket column, with room kept for it', () => {
  const view = open();
  view.show(boardOf(
    [card('T1', 'ticket'), card('T2', 'ticket'), card('P1', 'pr')],
    [{ id: 'T1', tickets: ['T1', 'T2'], prs: ['P1'] }],
    [{ id: 'blocked-by:T2->T1', source: 'T2', target: 'T1', kind: 'blocked-by' }],
  ));
  const [drawn] = view.seen.links;
  assert.deepEqual(drawn.loop, { bow: LOOP_BOW, side: 'left' }, 'it loops out to the left, past the tickets');
  const origin = topLeft(bundleOf(view.cards, 'T1'));
  const r = view.seen.rects;
  assert.equal(r.get('T1').x - origin.x, LOOP_ROOM, 'the ticket column starts after the loop\'s room');
  assert.equal(bundleOf(view.cards, 'T1').offsetWidth, LOOP_ROOM + 240 + 240 + 2 * FRAME.side, 'the bundle is its columns, the frame and the room');
});

test('a loop over more cards bows further, and the bundle leaves room for the widest', () => {
  const view = open();
  view.show(boardOf(
    [card('T1', 'ticket'), card('P201', 'pr'), card('P202', 'pr'), card('P203', 'pr')],
    [{ id: 'T1', tickets: ['T1'], prs: ['P201', 'P202', 'P203'] }],
    [link('P202', 'P201'), link('P203', 'P201')],
  ));
  const bow = Object.fromEntries(view.seen.links.map((l) => [l.id, l.loop?.bow]));
  assert.equal(bow['stack:P202->P201'], loopBow(0), 'over no card between, the usual bow');
  assert.equal(bow['stack:P203->P201'], loopBow(1), 'over 202, one card between, a bow further out');
  assert.equal(bundleOf(view.cards, 'T1').offsetWidth, 240 + 240 + 2 * FRAME.side + loopRoom(loopBow(1)), 'the bundle leaves room for the widest loop');
});

test('a stack link between two bundles does not loop', () => {
  const view = open();
  view.show(boardOf(
    [card('T1', 'ticket'), card('P1', 'pr'), card('P2', 'pr')],
    [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }, { id: 'T2', tickets: [], prs: ['P2'] }],
    [link('P1', 'P2')],
  ));
  assert.notEqual(view.seen.links[0].loop, true, 'no loop');
  assert.equal(bundleOf(view.cards, 'T1').offsetWidth, 240 + 240 + 2 * FRAME.side, 'no room is reserved');
});

test('a card added to a bundle on refresh joins its column, and the bundle keeps its place', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  const before = centreOf(bundleOf(view.cards, 'T1'));
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr'), card('P2', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1', 'P2'] }]));
  const bundle = bundleOf(view.cards, 'T1');
  assert.equal(view.cards.children.length, 1, 'still one bundle');
  assert.ok(sameCentre(centreOf(bundle), before), 'the bundle is still centred where it was');
  assert.equal(columnsOf(bundle)[1].children.length, 2, 'the PR column holds both PRs');
  assert.ok(view.seen.rects.get('P2').row > view.seen.rects.get('P1').row, 'the new PR is under the first');
});

test('focus stays on a card in a bundle through a refresh that rebuilds it', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  const focused = cardEl(bundleOf(view.cards, 'T1'), 'P1');
  focused.focus();
  const changed = { ...card('P1', 'pr'), title: 'a new title' };
  view.show(boardOf([card('T1', 'ticket'), changed], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  const now = cardEl(bundleOf(view.cards, 'T1'), 'P1');
  assert.notEqual(now, focused, 'the card was rebuilt');
  assert.equal(env.document.activeElement, now, 'the rebuilt card has the focus');
});

test('a bundle is saved under its id, and comes back where it was on reload', () => {
  const storage = memoryStorage();
  const first = open(storage);
  first.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  dragCard(first.root, cardEl(bundleOf(first.cards, 'T1'), 'P1'), 80, 40);
  const placed = centreOf(bundleOf(first.cards, 'T1'));
  env.runFrames();
  const saved = JSON.parse(storage.getItem(KEY));
  assert.deepEqual(Object.keys(saved.nodes), ['T1'], 'one record, keyed by the bundle id');

  const reload = open(storage);
  reload.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  assert.ok(sameCentre(centreOf(bundleOf(reload.cards, 'T1')), placed), 'the bundle is where it was dropped');
});

test('saves under the old key are not read', () => {
  const storage = memoryStorage();
  // A valid record in the current form, so only the key keeps it from being read.
  storage.setItem('whatamievendoing.canvas.3', JSON.stringify({ view: { x: 0, y: 0, k: 1 }, nodes: { T1: [9000, 9000, true, 'my-in-progress/', 240, 100] } }));
  const view = open(storage);
  view.show(boardOf([card('T1', 'ticket')], [{ id: 'T1', tickets: ['T1'], prs: [] }]));
  assert.ok(Math.abs(centreOf(bundleOf(view.cards, 'T1')).x - 9000) > 1, 'the bundle was not put where the old save said');
});

test('a focused PR that a refresh moves into a bundle of its own keeps the focus', () => {
  const view = open();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  const focused = cardEl(bundleOf(view.cards, 'T1'), 'P1');
  focused.focus();
  view.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: [] }, { id: 'P1', tickets: [], prs: ['P1'] }]));
  assert.equal(view.cards.children.length, 2, 'two bundles now');
  assert.equal(env.document.activeElement, cardEl(bundleOf(view.cards, 'P1'), 'P1'), 'the PR, in its new bundle, has the focus');
});

test('a focused link stop keeps the focus when its card moves to another bundle on refresh', () => {
  const view = open();
  const nodes = [card('P1', 'pr'), card('P2', 'pr'), card('P3', 'pr')];
  view.show(boardOf(nodes, [{ id: 'P1', tickets: [], prs: ['P1', 'P2'] }, { id: 'P3', tickets: [], prs: ['P3'] }], [link('P1', 'P2')]));
  const all = (n) => [n, ...n.children.flatMap(all)];
  const stop = () => all(view.cards).find((n) => n.dataset?.link === 'stack:P1->P2');
  stop().focus();
  view.show(boardOf(nodes, [{ id: 'P2', tickets: [], prs: ['P2'] }, { id: 'P3', tickets: [], prs: ['P3', 'P1'] }], [link('P1', 'P2')]));
  assert.ok(stop(), 'the link stop is still there');
  assert.equal(env.document.activeElement, stop(), 'the same link stop has the focus after the refresh');
});

test("the team view saves its places under its own key, and the me view's key is left alone", () => {
  const storage = memoryStorage();
  const team = open(storage, { storageKey: 'whatamievendoing.canvas.4.team' });
  team.show(boardOf([card('T1', 'ticket'), card('P1', 'pr')], [{ id: 'T1', tickets: ['T1'], prs: ['P1'] }]));
  dragCard(team.root, cardEl(bundleOf(team.cards, 'T1'), 'P1'), 80, 40);
  env.runFrames();
  assert.equal(storage.getItem(KEY), null, 'nothing under the me key');
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem('whatamievendoing.canvas.4.team')).nodes), ['T1']);
});
