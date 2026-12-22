import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hull, blobShape, tetherPath } from '../../web/blobs.js';

const rect = (x, y, width, height) => ({ x, y, width, height });

test('the hull keeps the outer points once, and a line keeps its two ends', () => {
  assert.deepEqual(hull([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5], [0, 0]]), [[0, 0], [1, 0], [1, 1], [0, 1]]);
  assert.deepEqual(hull([[3, 3], [3, 3]]), [[3, 3]]);
  assert.deepEqual(hull([[0, 0], [1, 1], [2, 2]]), [[0, 0], [2, 2]]);
});

test('one card gives a curved pill around it, with room above for the title', () => {
  const card = rect(100, 100, 240, 100);
  const s = blobShape([card]);
  assert.doesNotMatch(s.d, /NaN/);
  assert.match(s.d, / A/, 'the outline is curved');
  assert.ok(s.left < card.x && s.right > card.x + card.width);
  assert.ok(s.top + 32 <= card.y, 'a title fits above the card');
});

test('two cards on one spot give the same blob as one card', () => {
  const single = blobShape([rect(0, 0, 200, 100)]);
  const double = blobShape([rect(0, 0, 200, 100), rect(0, 0, 200, 100)]);
  assert.doesNotMatch(double.d, /NaN/);
  assert.deepEqual(double, single);
});

test('the outline holds every card, with room for the title above the highest one', () => {
  const cards = [rect(0, 0, 240, 100), rect(300, 60, 200, 200), rect(40, 260, 260, 260)];
  const s = blobShape(cards);
  for (const c of cards) {
    assert.ok(s.left <= c.x && s.right >= c.x + c.width, 'holds the card sideways');
    assert.ok(s.top <= c.y && s.bottom >= c.y + c.height, 'holds the card up and down');
  }
  assert.ok(s.top + 32 <= Math.min(...cards.map((c) => c.y)));
});

test('a group with no cards has no shape', () => {
  assert.equal(blobShape([]), null);
});

test('a tether runs from the nearest card of the group to the nearest edge of the far card', () => {
  const own = [rect(0, 0, 200, 100), rect(300, 0, 200, 100)];
  assert.equal(tetherPath(own, rect(900, 400, 200, 100)), 'M400 50 L900 400');
});
