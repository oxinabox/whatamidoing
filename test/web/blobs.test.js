import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { hull, blobShape, nearestCentre, armShape, createBlobs, crowded } from '../../web/blobs.js';

const rect = (x, y, width, height) => ({ x, y, width, height });
const corners = (r) => [[r.x, r.y], [r.x + r.width, r.y], [r.x, r.y + r.height], [r.x + r.width, r.y + r.height]];

// The outline as the browser draws it. The path is only M, C and Z, so the test reads it and samples each curve.
function drawnOutline(d, steps = 24) {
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
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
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

// The same test as inside(), on plain numbers, for the sweeps that run it thousands of times.
function allInside(points, poly) {
  const n = poly.length;
  const xs = poly.map((p) => p[0]);
  const ys = poly.map((p) => p[1]);
  for (const [px, py] of points) {
    let hit = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      if (ys[i] > py !== ys[j] > py && px < ((xs[j] - xs[i]) * (py - ys[i])) / (ys[j] - ys[i]) + xs[i]) hit = !hit;
    }
    if (!hit) return false;
  }
  return true;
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
  // The scallop counts are keyed by corner, so they can differ in key while the shape is the same.
  assert.equal(double.d, single.d);
  assert.deepEqual(double.crest, single.crest);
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
  // The scallops bulge out by at most about a quarter of their chord, so the title is near the drawn top.
  assert.ok(Math.abs(s.crest[1] - topAt(drawnOutline(s.d), s.crest[0])) <= 25, 'on the outline there');
  assert.ok(s.crest[1] < Math.min(...cards.map((c) => c.y)), 'the title is above every card');
});

test('the title height comes from the plain padded outline, 14 px above it', () => {
  // One 240x110 card: its core is 55 down from the top, and the padded radius is 55 * sqrt(2) + 44.
  const r = 55 * Math.SQRT2 + 44;
  assert.ok(Math.abs(blobShape([rect(0, 0, 240, 110)], 44).crest[1] - (55 - r - 14)) < 1e-9);
});

// The moving card of a sweep, beside a fixed card of the same height.
const fixed = rect(0, 0, 240, 110);
const moving = (axis, p) => (axis === 'x' ? rect(p, 0, 240, 110) : rect(0, p, 240, 110));

// The largest move of the title between two steps of a sweep, carrying the scallop counts through the sweep.
function largestHop(axis, positions) {
  let counts = null;
  let last = null;
  let worst = 0;
  for (const p of positions) {
    const s = blobShape([fixed, moving(axis, p)], 44, counts);
    counts = s.counts;
    if (last) worst = Math.max(worst, Math.hypot(s.crest[0] - last[0], s.crest[1] - last[1]));
    last = s.crest;
  }
  return worst;
}

test('the title never hops while a card is dragged 1500 px, either way and on either axis', () => {
  const up = Array.from({ length: 3001 }, (_, i) => i * 0.5);
  const down = up.toReversed();
  for (const axis of ['x', 'y']) {
    for (const path of [up, down]) {
      assert.ok(largestHop(axis, path) <= 2, `a hop on the ${axis} axis going ${path[0] === 0 ? 'out' : 'back'}`);
    }
  }
});

test('a subgroup never sticks out past its group, at any step of a sweep', () => {
  const up = Array.from({ length: 3001 }, (_, i) => i * 0.5);
  const down = up.toReversed();
  for (const axis of ['x', 'y']) {
    for (const path of [up, down]) {
      // The group holds both cards. Two subgroups: the moving card alone, and both cards.
      let groupCounts = null;
      const subs = [{ counts: null, cards: (p) => [moving(axis, p)] }, { counts: null, cards: (p) => [fixed, moving(axis, p)] }];
      for (const p of path) {
        const group = blobShape([fixed, moving(axis, p)], 44, groupCounts);
        groupCounts = group.counts;
        const outer = drawnOutline(group.d);
        for (const sub of subs) {
          const s = blobShape(sub.cards(p), 8, sub.counts);
          sub.counts = s.counts;
          // 8 points a curve still includes each curve's midpoint, and the margin is 16 px, far above the error.
          const inner = drawnOutline(s.d, 8);
          assert.ok(allInside(inner, outer), `a subgroup point is outside its group at ${axis} ${p}`);
        }
      }
    }
  }
});

test('a subgroup stays inside its group on a layout where a long scallop used to leak', () => {
  const cards = [
    rect(138, 177, 240, 110),
    rect(512, 363, 240, 110),
    rect(299, 146, 240, 110),
    rect(749, 164, 240, 110),
    rect(26, 198, 240, 110),
  ];
  const group = blobShape(cards, 44);
  const sub = blobShape(cards.slice(0, 3), 8);
  assert.ok(allInside(drawnOutline(sub.d), drawnOutline(group.d)));
});

test('a scallop count does not flip back and forth at a rounding boundary', () => {
  // The top and bottom edges are 130 + p long: 1.495 and 1.505 scallops of ideal count, either side of 1.5.
  let counts = null;
  const pieces = [];
  for (const p of [34.5, 35.5, 34.5, 35.5, 34.5]) {
    const s = blobShape([fixed, moving('x', p)], 44, counts);
    counts = s.counts;
    pieces.push(s.d.match(/C/g).length);
  }
  assert.ok(pieces.every((n) => n === pieces[0]), `the count changed: ${pieces}`);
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

test('a tether starts at the centre of the nearest card of the group', () => {
  const own = [rect(0, 0, 200, 100), rect(300, 0, 200, 100)];
  assert.deepEqual(nearestCentre(own, rect(900, 400, 200, 100)), [400, 50]);
});

// The arm's d is two closed subpaths, the capsule and the far cloud. The fill is their union, so a point is drawn
// if it is inside either one.
const subpaths = (d) => d.split(/ (?=M)/).map((p) => drawnOutline(p));
const inUnion = (p, parts) => parts.some((poly) => inside(p, poly));

test('a tether arm is a thick cloud: its middle is filled, and the far card sits in the far cloud', () => {
  const far = rect(900, 400, 200, 100);
  const parts = subpaths(armShape([0, 0], far).d);
  assert.equal(parts.length, 2);
  // The arm runs from (0, 0) to the far card's centre (1000, 450). Half its width off the line, it is still filled.
  for (const side of [-1, 1]) assert.ok(inUnion([450, 202.5 + side * 15], parts), `side ${side}`);
  for (const c of corners(far)) assert.ok(inUnion(c, parts), `far corner ${c}`);
});

test('a group arm is a solid edge, never dashed like a link: only a subgroup arm is dashed', () => {
  const css = readFileSync(new URL('../../web/css/links.css', import.meta.url), 'utf8');
  const solid = css.match(/\.arm-rim \{[^}]*\}/)[0];
  assert.doesNotMatch(solid, /dasharray/);
  assert.match(css, /\.arm-rim\[data-sub="yes"\] \{[^}]*dasharray/);
});

test('a cloud and its title take the press; the arms and rims never do', () => {
  const css = readFileSync(new URL('../../web/css/links.css', import.meta.url), 'utf8');
  assert.match(css, /\.blob-body, \.blob-title \{ pointer-events: visiblePainted; cursor: grab; \}/);
  assert.match(css, /\.paint \{[^}]*pointer-events: none/);
  assert.match(css, /\.blob-rim, \.arm-rim \{[^}]*pointer-events: none/);
});

test('the arm and its far cloud turn the same way, so the fill is their union', () => {
  const [capsule, cloud] = subpaths(armShape([0, 0], rect(900, 400, 200, 100)).d);
  const area = (poly) => poly.reduce((s, [x, y], i) => {
    const [x2, y2] = poly[(i + 1) % poly.length];
    return s + (x * y2 - x2 * y);
  }, 0);
  assert.equal(Math.sign(area(capsule)), Math.sign(area(cloud)));
});

test('a tether arm keeps its scallop counts while the far card moves in small steps', () => {
  let prev = null;
  const counts = [];
  for (let step = 0; step <= 40; step += 1) {
    const shape = armShape([0, 0], rect(900 + step * 0.5, 400, 200, 100), prev);
    prev = shape.counts;
    counts.push(JSON.stringify(shape.counts.map((m) => [...m.entries()])));
  }
  assert.equal(new Set(counts).size, 1, 'the counts never change over a 20 px move');
});
