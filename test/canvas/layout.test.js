import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blobsFor,
  createLayout,
  createPositionStore,
  fitRect,
  frameBoth,
  rectOf,
  splitMembers,
  TETHER,
} from '../../web/layout.js';

const W = 200, H = 110;
const card = (id, group, x, y, extra = {}) => ({ id, group, subgroup: null, width: W, height: H, x, y, fx: null, fy: null, pinned: false, held: false, ...extra });

function overlapping(a, b, gap = 0) {
  const ra = rectOf(a), rb = rectOf(b);
  return ra.x < rb.x + rb.width + gap && rb.x < ra.x + ra.width + gap && ra.y < rb.y + rb.height + gap && rb.y < ra.y + ra.height + gap;
}

test('cards never overlap after settling, however they start', () => {
  const nodes = Array.from({ length: 24 }, (_, i) => card(`n${i}`, i % 2 ? 'a' : 'b', 100 + (i % 3), 100 + (i % 2)));
  const layout = createLayout();
  layout.setGraph(nodes, []);
  layout.tick(400);
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    assert.equal(overlapping(nodes[i], nodes[j]), false, `${nodes[i].id} and ${nodes[j].id} overlap`);
  }
});

test('a dropped card stays where it was put', () => {
  const a = card('a', 'g', 300, 200), b = card('b', 'g', 320, 200);
  const layout = createLayout();
  layout.setGraph([a, b], [{ source: 'a', target: 'b' }]);
  layout.hold(a);
  layout.move(a, 700, 260);
  layout.tick(40);
  a.pinned = true; // set before release, as the canvas does
  layout.release(a);
  layout.settle(0.6);
  layout.tick(300);
  assert.equal(a.x, 700);
  assert.equal(a.y, 260);
});

test('linked cards are pulled after their partner is dropped, the partner stays', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 800, 0);
  const layout = createLayout();
  layout.setGraph([a, b], [{ source: 'a', target: 'b' }]);
  a.pinned = true;
  a.fx = 0; a.fy = 0;
  layout.tick(300);
  assert.equal(a.x, 0);
  assert.ok(b.x < 800, 'the linked card moved toward the dropped one');
});

test('cards that were already there keep their place while new cards settle', () => {
  const old = card('old', 'g', 400, 300);
  const fresh = card('fresh', 'g', 410, 300);
  old.fx = old.x; old.fy = old.y; // frozen while the new card is placed
  const layout = createLayout();
  layout.setGraph([old, fresh], []);
  layout.tick(300);
  assert.equal(old.x, 400);
  assert.equal(old.y, 300);
  assert.equal(overlapping(old, fresh), false);
});

test('a card dropped far outside its group leaves the blob and gets a tether', () => {
  const members = [card('a', 'g', 0, 0), card('b', 'g', 240, 0), card('c', 'g', 0, 150)];
  const far = card('far', 'g', 900, 0, { pinned: true, fx: 900, fy: 0 });
  const { inside, tethered } = splitMembers([...members, far]);
  assert.deepEqual(tethered.map((n) => n.id), ['far']);
  assert.equal(inside.length, 3);
  assert.ok(TETHER < 900);
  const [blob] = blobsFor([...members, far], [{ id: 'g', title: 'Group' }]);
  assert.equal(blob.rects.length, 3);
  assert.equal(blob.tethers.length, 1);
});

test('no overlapping blobs after a far drag', () => {
  const groupA = [0, 1, 2, 3, 4].map((i) => card(`a${i}`, 'A', 100 + (i % 3) * 220, 100 + Math.floor(i / 3) * 130));
  const groupB = [0, 1, 2, 3, 4].map((i) => card(`b${i}`, 'B', 900 + (i % 3) * 220, 100 + Math.floor(i / 3) * 130));
  const nodes = [...groupA, ...groupB];
  const layout = createLayout();
  layout.setGraph(nodes, []);
  layout.tick(300);
  // drag one card of A well outside A, to the far side of B
  const drag = groupA[0];
  layout.hold(drag);
  layout.move(drag, 1800, 500);
  layout.tick(200);
  drag.pinned = true; // set before release, as the canvas does
  layout.release(drag);
  layout.settle(0.6);
  layout.tick(400);
  const groups = blobsFor(nodes, [{ id: 'A', title: 'A' }, { id: 'B', title: 'B' }]).filter((b) => !b.parent);
  const [a, b] = groups.map((g) => {
    const rects = g.rects;
    const x0 = Math.min(...rects.map((r) => r.x)), x1 = Math.max(...rects.map((r) => r.x + r.width));
    const y0 = Math.min(...rects.map((r) => r.y)), y1 = Math.max(...rects.map((r) => r.y + r.height));
    return { x0, x1, y0, y1 };
  });
  const apart = a.x1 <= b.x0 || b.x1 <= a.x0 || a.y1 <= b.y0 || b.y1 <= a.y0;
  assert.ok(apart, 'the two groups blobs do not overlap');
});

test('a link followed to a card off screen brings that card into view', () => {
  const size = { width: 1440, height: 900 };
  const near = { x: 0, y: 0, width: W, height: H };
  const far = { x: 6000, y: 2500, width: W, height: H };
  const minK = 12 / 14; // titles stay 12px or more on screen
  assert.equal(frameBoth(near, far, size, minK), null, 'too far apart to frame both at a readable size');
  const pair = frameBoth(near, { x: 500, y: 60, width: W, height: H }, size, minK);
  assert.ok(pair && pair.k >= minK, 'a near pair frames at a readable size');
  const view = fitRect(far, size, { maxK: 1 });
  const onScreen = {
    x0: far.x * view.k + view.x, y0: far.y * view.k + view.y,
    x1: (far.x + W) * view.k + view.x, y1: (far.y + H) * view.k + view.y,
  };
  assert.ok(onScreen.x0 >= 0 && onScreen.y0 >= 0 && onScreen.x1 <= size.width && onScreen.y1 <= size.height);
});

test('positions are identical after a reload', () => {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) };
  const nodes = [card('a', 'g', 123.456, 78.9), card('b', 'g', 401.25, 310.5, { pinned: true, fx: 500.125, fy: 77 })];
  const layout = createLayout();
  layout.setGraph(nodes, []);
  layout.tick(200);
  const saved = Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y, n.pinned]]));
  createPositionStore(storage).save({ view: { x: -40, y: 12, k: 1.25 }, nodes: saved });

  const reloaded = createPositionStore(storage).load();
  assert.deepEqual(reloaded.view, { x: -40, y: 12, k: 1.25 });
  for (const n of nodes) {
    const [x, y, pinned] = reloaded.nodes[n.id];
    assert.equal(x, n.x);
    assert.equal(y, n.y);
    assert.equal(pinned, n.pinned);
  }
});
