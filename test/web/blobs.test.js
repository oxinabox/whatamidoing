import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hull, blobShape, tetherPath, createBlobs, crowded } from '../../web/blobs.js';

const rect = (x, y, width, height) => ({ x, y, width, height });
const corners = (r) => [[r.x, r.y], [r.x + r.width, r.y], [r.x, r.y + r.height], [r.x + r.width, r.y + r.height]];

// The outline as the browser draws it. The path is only M, C and Z, so the test reads it and samples each curve.
function drawnOutline(d) {
  const tokens = d.match(/[MCZ]|-?\d+(?:\.\d+)?/g);
  const pts = [];
  let at = null;
  let i = 0;
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === 'M') {
      at = [Number(tokens[i]), Number(tokens[i + 1])];
      i += 2;
      pts.push(at);
    } else if (cmd === 'C') {
      const n = [0, 1, 2, 3, 4, 5].map((k) => Number(tokens[i + k]));
      i += 6;
      const c1 = [n[0], n[1]];
      const c2 = [n[2], n[3]];
      const end = [n[4], n[5]];
      for (let s = 1; s <= 24; s++) {
        const t = s / 24;
        const u = 1 - t;
        pts.push([0, 1].map((k) => u ** 3 * at[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t ** 3 * end[k]));
      }
      at = end;
    }
  }
  return pts;
}

// Even-odd ray test against the sampled outline polygon.
function inside([px, py], poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function assertHolds(cards, pad) {
  const s = blobShape(cards, pad);
  const poly = drawnOutline(s.d);
  for (const card of cards) {
    for (const c of corners(card)) assert.ok(inside(c, poly), `corner ${c} of ${JSON.stringify(card)} is outside the drawn outline`);
  }
  return s;
}

test('the hull keeps the outer points once, and a line keeps its two ends', () => {
  assert.deepEqual(hull([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5], [0, 0]]), [[0, 0], [1, 0], [1, 1], [0, 1]]);
  assert.deepEqual(hull([[3, 3], [3, 3]]), [[3, 3]]);
  assert.deepEqual(hull([[0, 0], [1, 1], [2, 2]]), [[0, 0], [2, 2]]);
});

test('one card gives a soft pill around it, never NaN', () => {
  const s = assertHolds([rect(100, 100, 240, 100)], 44);
  assert.doesNotMatch(s.d, /NaN/);
  assert.ok(s.left < 100 && s.right > 340);
});

test('a square card with a circle outline holds its corners', () => {
  assertHolds([rect(0, 0, 100, 100)], 8);
});

test('every card corner is inside the drawn outline for a single card', () => {
  assertHolds([rect(100, 100, 240, 100)], 44);
  assertHolds([rect(100, 100, 240, 100)], 8);
});

test('every card corner is inside the drawn outline for a diagonal spread', () => {
  const cards = [rect(0, 0, 240, 100), rect(300, 260, 200, 200), rect(40, 560, 260, 110), rect(560, 40, 240, 110)];
  assertHolds(cards, 44);
  assertHolds(cards, 8);
});

test('two cards on one spot give the same blob as one card', () => {
  const single = blobShape([rect(0, 0, 200, 100)]);
  const double = blobShape([rect(0, 0, 200, 100), rect(0, 0, 200, 100)]);
  assert.doesNotMatch(double.d, /NaN/);
  assert.deepEqual(double, single);
});

test('the outline is cloud-like: scallops along the long edges, not one straight line', () => {
  const s = blobShape([rect(0, 0, 1200, 100)]);
  const curves = s.d.match(/C/g).length;
  assert.ok(curves >= 16, `only ${curves} curves`);
  assert.doesNotMatch(s.d, /L/);
});

// The height of the drawn outline's top edge at x: the highest crossing of the vertical line through x.
function topAt(poly, x) {
  let best = Infinity;
  for (let i = 0; i + 1 < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[i + 1];
    if ((ax - x) * (bx - x) <= 0 && ax !== bx) best = Math.min(best, ay + ((x - ax) * (by - ay)) / (bx - ax));
  }
  return best;
}

test('the title sits on the top of the drawn outline, at the middle of the cards', () => {
  const cards = [rect(0, 0, 240, 100), rect(300, 260, 200, 200), rect(40, 560, 260, 110)];
  const s = blobShape(cards, 44);
  assert.equal(s.crest[0], (0 + 500) / 2, 'the middle of the cards across');
  assert.ok(Math.abs(s.crest[1] - topAt(drawnOutline(s.d), s.crest[0])) < 0.5, 'on the outline there');
  assert.ok(s.crest[1] >= s.top, 'never above the highest point of the outline');
  assert.ok(s.crest[1] < Math.min(...cards.map((c) => c.y)), 'the title is above every card');
});

test('a small move of a card moves the title a little, with no jump', () => {
  const at = (y) => blobShape([rect(0, 0, 240, 110), rect(800, y, 240, 110)], 44).crest;
  const before = at(-0.1);
  const after = at(0.1);
  assert.ok(Math.abs(after[0] - before[0]) < 1e-9, 'the title stays at the middle across');
  assert.ok(Math.abs(after[1] - before[1]) < 1, 'and moves at most a pixel up or down');
  const sideways = blobShape([rect(0, 0, 240, 110), rect(802, 0, 240, 110)], 44).crest;
  assert.ok(Math.abs(sideways[0] - (0 + 1042) / 2) < 1e-9 && Math.abs(sideways[0] - before[0]) < 2, 'a 2 px move shifts it 1 px');
});

test('a subgroup title gives way when it would touch its group title on screen', () => {
  const cards = [rect(0, 0, 240, 110), rect(300, 0, 240, 110)];
  const group = { crest: blobShape(cards, 44).crest, box: [130, 30] };
  const sub = { crest: blobShape(cards, 8).crest, box: [110, 22] };
  assert.ok(Math.abs(group.crest[1] - sub.crest[1] + 36) < 1e-6, 'the subgroup title sits 36 world px lower');
  assert.equal(crowded(sub, group, 1), false, 'clear at zoom 1');
  assert.equal(crowded(sub, group, 0.5), true, 'they touch at zoom 0.5');
  const far = { crest: [2000, sub.crest[1]], box: [110, 22] };
  assert.equal(crowded(far, group, 0.5), false, 'side by side, they do not touch');
});

test('createBlobs needs the titles layer, above the links and below the cards', () => {
  assert.throws(() => createBlobs({}), /titles/);
});

test('a group with no cards has no shape', () => {
  assert.equal(blobShape([]), null);
});

test('a tether runs from the nearest card of the group to the nearest edge of the far card', () => {
  const own = [rect(0, 0, 200, 100), rect(300, 0, 200, 100)];
  assert.equal(tetherPath(own, rect(900, 400, 200, 100)), 'M400 50 L900 400');
});
