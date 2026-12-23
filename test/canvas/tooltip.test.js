// The one tooltip of the board, through the canvas: it opens on an icon, sits where it fits inside the window, closes on
// every kind of move and on a refresh, and never takes the pointer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installDom, FakeEvent } from './fake-dom.js';
import { createCanvas } from '../../web/canvas.js';
import { singles } from './sweep-board.js';

// Each test gets a fresh document: a canvas listens on the document, and a listener left by an earlier test would stop a key here.
let env = installDom();
const GROUPS = [{ id: 'g', title: 'Group G' }];
const CARD = { width: 200, height: 110 };

// A card with one icon whose lines are its tooltip. The icons are kept by id, so a test can place and hover them.
function setup({ lines = { a: ['Approved by alex'], b: ['CI passing'] }, width = 1440, height = 900 } = {}) {
  env = installDom();
  const root = env.newRoot(width, height);
  const icons = {};
  const renderCard = (data) => {
    const card = env.document.createElement('a');
    card.className = 'card';
    card.size = { ...CARD };
    const icon = env.document.createElement('span');
    icon.className = 'state';
    icon.setAttribute('data-tip', JSON.stringify(lines[data.id] ?? ['Line']));
    card.append(icon);
    icons[data.id] = icon;
    return card;
  };
  const storage = { getItem: () => null, setItem() {} };
  const canvas = createCanvas({
    root,
    renderCard,
    createLinks: () => ({ update() {} }),
    createBlobs: () => ({ update() {} }),
    storage,
    reduced: true,
  });
  const node = (id) => ({ id, kind: 'pr', title: id, url: `https://example.test/${id}`, group: 'g', subgroup: null, extra: false, avatarUrl: null });
  const board = (ids = ['a', 'b']) => {
    const nodes = ids.map(node);
    return { builtAt: '2026-12-22T10:00:00Z', sources: {}, groups: GROUPS, bundles: singles(nodes), nodes, links: [] };
  };
  canvas.show(board());
  env.runFrames();
  const tip = root.children.find((c) => c.classList.contains('card-tip'));
  tip.size = { width: 200, height: 40 };
  return { root, canvas, icons, tip, board, world: root.children[0] };
}

const place = (icon, left, top, width = 22, height = 22) => {
  icon.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height });
};
// A pointer's place is the icon's own corner, moved by dx: a move to the same place is the browser's own, not a real move.
const at = (icon, dx = 0) => { const r = icon.getBoundingClientRect(); return { clientX: r.left + 5 + dx, clientY: r.top + 5 }; };
const hover = (root, icon, dx = 0) => root.dispatchEvent(new FakeEvent('pointerover', { target: icon, relatedTarget: null, ...at(icon, dx) }));
const moveOn = (root, icon, dx = 0) => root.dispatchEvent(new FakeEvent('pointermove', { target: icon, relatedTarget: null, ...at(icon, dx) }));
const leave = (root, icon) => root.dispatchEvent(new FakeEvent('pointerout', { target: icon, relatedTarget: null }));
const isOpen = (tip) => tip.classList.contains('open');
const linesOf = (tip) => tip.children.map((line) => line.textContent);

test('hovering an icon opens the one tooltip with that icon\'s lines, and the root says a tooltip is open', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 400);
  hover(root, icons.a);
  assert.equal(isOpen(tip), true);
  assert.deepEqual(linesOf(tip), ['Approved by alex']);
  assert.equal(root.classList.contains('tip-open'), true);
});

test('an icon with no lines opens nothing', () => {
  const { root, icons, tip } = setup({ lines: { a: [], b: ['CI passing'] } });
  place(icons.a, 600, 400);
  hover(root, icons.a);
  assert.equal(isOpen(tip), false);
});

test('it opens above its icon when there is room, and below it when there is none above', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 300);
  hover(root, icons.a);
  assert.equal(tip.style.top, '254px', 'above: 300 - 6 gap - 40 tall');
  leave(root, icons.a);
  place(icons.a, 600, 20);
  hover(root, icons.a);
  assert.equal(tip.style.top, '48px', 'below: 20 + 22 icon + 6 gap');
});

test('it is kept inside the window on all four sides, for any place and size of icon and tooltip', () => {
  const { root, icons, tip } = setup({ width: 1440, height: 900 });
  const W = 1440;
  const H = 900;
  const sizes = [{ width: 200, height: 40 }, { width: 240, height: 120 }, { width: 240, height: 700 }];
  const spots = [[0, 0], [1, 1], [W - 22, H - 22], [W - 1, 0], [0, H - 1], [700, 2], [700, H - 30], [W / 2, H / 2]];
  for (const size of sizes) {
    tip.size = size;
    for (const [x, y] of spots) {
      place(icons.a, x, y);
      hover(root, icons.a);
      const left = parseFloat(tip.style.left);
      const top = parseFloat(tip.style.top);
      assert.ok(left >= 8 && left + size.width <= W - 8, `left ${left} for icon at ${x},${y} size ${size.width}`);
      assert.ok(top >= 8 && top + size.height <= H - 8, `top ${top} for icon at ${x},${y} size ${size.height}`);
      leave(root, icons.a);
    }
  }
});

test('in a small window a wide tooltip stays inside, on the side that has room', () => {
  const { root, icons, tip } = setup({ width: 360, height: 600 });
  tip.size = { width: 242, height: 150 };
  place(icons.a, 340, 300);
  hover(root, icons.a);
  const left = parseFloat(tip.style.left);
  assert.ok(left >= 8 && left + 242 <= 360 - 8, String(left));
});

test('four long lines show as four lines of text, never as markup', () => {
  const long = 'a-very-long-reviewer-login-name-that-keeps-going <b>x</b>';
  const { root, icons, tip } = setup({ lines: { a: [long, long, long, long], b: [] } });
  place(icons.a, 600, 400);
  hover(root, icons.a);
  assert.deepEqual(linesOf(tip), [long, long, long, long]);
  assert.ok(tip.children.every((line) => line.children.length === 0), 'a line is text, with no element in it');
});

test('leaving the icon closes it', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 400);
  hover(root, icons.a);
  leave(root, icons.a);
  assert.equal(isOpen(tip), false);
  assert.equal(root.classList.contains('tip-open'), false);
});

test('a pan closes it, and it stays closed until the pointer moves over an icon again', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 400);
  hover(root, icons.a);
  env.document.dispatchEvent(new FakeEvent('keydown', { key: 'ArrowLeft', target: root, timeStamp: 0 }));
  env.runFrames();
  assert.equal(isOpen(tip), false, 'a pan moves the icon away from the tooltip');
  env.runFrames();
  assert.equal(isOpen(tip), false, 'nothing reopens it without a pointer move');
  moveOn(root, icons.a, 1);
  assert.equal(isOpen(tip), true, 'the next pointer move over the icon opens it again, though the pointer never left it');
});

test('a zoom that leaves the pointer on the icon does not reopen it: a move to the same place is the browser\'s own, a real move reopens', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 400);
  hover(root, icons.a);
  root.dispatchEvent(new FakeEvent('wheel', { deltaX: 0, deltaY: -40, deltaMode: 0, ctrlKey: true, ...at(icons.a) }));
  env.runFrames();
  assert.equal(isOpen(tip), false);
  moveOn(root, icons.a); // the browser's own move, to the pixel the zoom closed it at
  assert.equal(isOpen(tip), false);
  moveOn(root, icons.a, 1);
  assert.equal(isOpen(tip), true);
});

test('a wheel closes it even when the zoom is at its limit and changes nothing', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 400);
  hover(root, icons.a);
  root.dispatchEvent(new FakeEvent('wheel', { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: true, clientX: 10, clientY: 10 }));
  assert.equal(isOpen(tip), false);
});

test('a zoom closes it', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 400);
  hover(root, icons.a);
  root.dispatchEvent(new FakeEvent('wheel', { deltaX: 0, deltaY: -40, deltaMode: 0, ctrlKey: true, clientX: 10, clientY: 10 }));
  env.runFrames();
  assert.equal(isOpen(tip), false);
});

test('a press on the board closes it, whatever the press does: a drag, a pan, or a middle button', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 400);
  hover(root, icons.a);
  root.dispatchEvent(new FakeEvent('pointerdown', { button: 1, buttons: 4, pointerId: 3, clientX: 10, clientY: 10, target: root, timeStamp: 0 }));
  assert.equal(isOpen(tip), false);
});

test('a window resize closes it, and so does a refresh with a new board', () => {
  const { root, icons, tip, canvas, board } = setup();
  place(icons.a, 600, 400);
  hover(root, icons.a);
  env.resize(root, 1000, 700);
  assert.equal(isOpen(tip), false, 'resize');
  hover(root, icons.a); // the browser's own move, to the same place: still closed
  assert.equal(isOpen(tip), false);
  moveOn(root, icons.a, 1);
  assert.equal(isOpen(tip), true);
  canvas.show(board(['a', 'b']));
  assert.equal(isOpen(tip), false, 'refresh');
});

test('it does not open while the board is being panned or dragged', () => {
  const { root, icons, tip } = setup();
  place(icons.a, 600, 400);
  root.classList.add('panning');
  hover(root, icons.a);
  assert.equal(isOpen(tip), false, 'panning');
  root.classList.remove('panning');
  root.classList.add('dragging');
  hover(root, icons.a);
  assert.equal(isOpen(tip), false, 'dragging');
});

test('the tooltip is a child of the root, not of the zoomed world, and no icon has a listener of its own', () => {
  const { root, icons, tip, world } = setup();
  assert.ok(root.children.includes(tip));
  assert.ok(!world.children.includes(tip));
  assert.equal(icons.a.listeners.size, 0, 'one delegated listener on the root serves every icon');
});
