import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { hull, blobShape, nearestOnHull, armPath, createBlobs, crowded, groupTitleShare } from '../../web/blobs.js';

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

test('a tether starts on the hull of the group cards, at the point nearest the far card', () => {
  const two = hull([[0, 0], [600, 0]]);
  assert.deepEqual(nearestOnHull(two, [300, 1000]), [300, 0]);
  assert.deepEqual(nearestOnHull(hull([[0, 0], [600, 0], [600, 300], [0, 300]]), [300, 150]), [300, 150], 'inside, it is the far centre');
});

test('a tether start does not jump when the far card moves 0.2 px across the middle of two cards', () => {
  const two = hull([[0, 0], [600, 0]]);
  const before = nearestOnHull(two, [299.9, 1000]);
  const after = nearestOnHull(two, [300.1, 1000]);
  assert.ok(Math.hypot(after[0] - before[0], after[1] - before[1]) < 0.3);
});

test('an arm never gives NaN, not even when its far card sits on its start or has no size', () => {
  const start = hull([[2.8, 5.6]]); // the overlapping cards of the old NaN case: their centres differ by rounding
  for (const far of [rect(-97.2, -44.4, 200, 100), rect(50, 50, 0, 0), rect(2.8, 5.6, 0, 0), rect(-17.2, -4.4, 40, 20)]) {
    const d = armPath(nearestOnHull(start, centreOf(far)), far);
    assert.doesNotMatch(d, /NaN|Infinity/);
    assert.ok(d.length > 0);
  }
});

test('an arm of almost no length draws just the small cloud', () => {
  const far = rect(900, 400, 200, 100);
  assert.equal(subpaths(armPath([1000 - 1e-9, 450], far)).length, 1);
});

// The centre of a card, as the tests need it.
const centreOf = (r) => [r.x + r.width / 2, r.y + r.height / 2];

// The arm's d is two closed subpaths, the capsule and the far cloud. The fill is their union, so a point is drawn
// if it is inside either one.
const subpaths = (d) => d.split(/ (?=M)/).map((p) => drawnOutline(p));
const inUnion = (p, parts) => parts.some((poly) => inside(p, poly));

test('a tether arm is a thick cloud: its middle is filled, and the far card sits in the far cloud', () => {
  const far = rect(900, 400, 200, 100);
  const parts = subpaths(armPath([0, 0], far));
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
  const [capsule, cloud] = subpaths(armPath([0, 0], rect(900, 400, 200, 100)));
  const area = (poly) => poly.reduce((s, [x, y], i) => {
    const [x2, y2] = poly[(i + 1) % poly.length];
    return s + (x * y2 - x2 * y);
  }, 0);
  assert.equal(Math.sign(area(capsule)), Math.sign(area(cloud)));
});

// The numbers of a path's d, in order. Comparing these compares coordinates, not characters.
const numbers = (d) => (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);

test('a longer arm adds scallops only at its far end, so its start has the same coordinates', () => {
  // Both far cards lie on the ray from (0, 0), so the arm keeps its direction and only its length grows.
  const short = armPath([0, 0], rect(900, 400, 200, 100)); // centre (1000, 450)
  const long = armPath([0, 0], rect(1000, 445, 200, 100)); // centre (1100, 495): the same ray, 10% longer
  assert.notEqual(short, long, 'a longer arm draws a different path');
  const a = numbers(short);
  const b = numbers(long);
  const n = Math.min(a.length, b.length);
  let same = 0;
  while (same < n && Math.abs(a[same] - b[same]) < 0.2) same += 1;
  // The start and the first nine scallops, which are whole and so identical, are 2 + 9 * 6 coordinates.
  assert.ok(same >= 56, `only ${same} coordinates agree`);
});

// Seeded, so every run draws the same arms.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("Codex's case: a last scallop of almost no length is skipped, so the arm has no NaN", () => {
  // The length is 220.00000000000003, so a third scallop would start and end on one point after rounding.
  const d = armPath([0, 0], rect(-282.38826596210924, -173.02243876356425, 200, 100));
  assert.doesNotMatch(d, /NaN|Infinity/);
});

test('10,000 seeded arms, half with lengths of exact multiples of the scallop, have no NaN', () => {
  const rand = seeded(7);
  for (let i = 0; i < 10000; i++) {
    const start = [rand() * 1000 - 500, rand() * 1000 - 500];
    const theta = rand() * 2 * Math.PI;
    let len = rand() * 5000;
    if (i % 2 === 0) len = (1 + Math.floor(rand() * 40)) * 110;
    else if (i % 5 === 1) len = rand() * 1e-3;
    const centre = [start[0] + Math.cos(theta) * len, start[1] + Math.sin(theta) * len];
    const d = armPath(start, rect(centre[0] - 100, centre[1] - 50, 200, 100));
    if (/NaN|Infinity/.test(d)) assert.fail(`arm ${i} gives NaN: ${d.slice(0, 120)}`);
  }
});

test('a cloud body and its title carry exactly their blob id, and an arm carries none', () => {
  const doc = fakeDocument();
  const svg = doc.createElementNS('svg', 'svg');
  const titles = doc.createElementNS('svg', 'svg');
  const draw = createBlobs(svg, { titles });
  const cards = [rect(0, 0, 240, 110), rect(300, 0, 240, 110)];
  draw.update([
    { id: 'group:my-in-progress', title: 'Mine', group: 'my-in-progress', parent: null, rects: cards, tethers: [rect(900, 400, 200, 100)] },
    { id: 'sub:my-in-progress:acme', title: 'Sub', group: 'my-in-progress', parent: 'group:my-in-progress', rects: [cards[0]], tethers: [rect(-600, 0, 200, 100)] },
  ], 1);
  const all = (n) => [n, ...n.children.flatMap(all)];
  const ids = (nodes) => nodes.map((n) => n.getAttribute('data-blob'));
  assert.deepEqual(ids(all(svg).filter((n) => n.classes.has('blob-body'))), ['group:my-in-progress', 'sub:my-in-progress:acme']);
  assert.deepEqual(ids(all(titles).filter((n) => n.classes.has('blob-title'))), ['group:my-in-progress', 'sub:my-in-progress:acme']);
  const arms = all(svg).filter((n) => n.classes.has('arm-rim') || (n.classes.has('paint') && !n.classes.has('blob-body')));
  assert.equal(arms.length, 4, 'two arms, each a rim and a paint');
  assert.deepEqual(ids(arms), [null, null, null, null]);
});

test('removing one tether keeps its blob: body and title stay, and both paths of that arm go', () => {
  const doc = fakeDocument();
  const svg = doc.createElementNS('svg', 'svg');
  const titles = doc.createElementNS('svg', 'svg');
  const draw = createBlobs(svg, { titles });
  const cards = [rect(0, 0, 240, 110), rect(300, 0, 240, 110)];
  const far1 = rect(900, 400, 200, 100);
  const far2 = rect(-600, 300, 200, 100);
  const blob = (tethers) => ({ id: 'group:my-in-progress', title: 'Mine', group: 'my-in-progress', parent: null, rects: cards, tethers });
  const all = (n) => [n, ...n.children.flatMap(all)];
  draw.update([blob([far1, far2])], 1);
  assert.equal(all(svg).filter((n) => n.classes.has('arm-rim')).length, 2);
  draw.update([blob([far1])], 1);
  const rims = all(svg).filter((n) => n.classes.has('arm-rim'));
  const paints = all(svg).filter((n) => n.classes.has('paint') && !n.classes.has('blob-body'));
  assert.equal(rims.length, 1, 'one arm rim is left');
  assert.equal(paints.length, 1, 'one arm paint is left');
  assert.equal(rims[0].getAttribute('d'), armPath(nearestOnHull(hull(cards.map(centreOf)), centreOf(far1)), far1));
  assert.equal(all(svg).filter((n) => n.classes.has('blob-body')).length, 1);
  assert.equal(all(titles).filter((n) => n.classes.has('blob-title')).length, 1);
});

test('a drawn arm starts at the nearest point of the cards hull to its far card', () => {
  // The hull of the two card centres is the segment from (120, 55) to (420, 55). The arm's outline starts ARM_PAD =
  // 30 px out from the hull point nearest its far card. A far card at (1000, 450) is nearest the end (420, 55); one
  // at (270, 450) is nearest the middle (270, 55), which no card centre is, so only the hull can give it.
  const cases = [
    { far: rect(900, 400, 200, 100), start: [420, 55] },
    { far: rect(170, 400, 200, 100), start: [270, 55] },
  ];
  for (const { far, start } of cases) {
    const doc = fakeDocument();
    const svg = doc.createElementNS('svg', 'svg');
    const titles = doc.createElementNS('svg', 'svg');
    const draw = createBlobs(svg, { titles });
    draw.update([{ id: 'g', title: 'Mine', group: 'my-in-progress', parent: null, rects: [rect(0, 0, 240, 110), rect(300, 0, 240, 110)], tethers: [far] }], 1);
    const rim = svg.children.flatMap((g) => g.children).find((n) => n.classes.has('arm-rim'));
    const [x, y] = numbers(rim.getAttribute('d'));
    assert.ok(Math.abs(Math.hypot(x - start[0], y - start[1]) - 30) < 0.2, `far ${far.x}: the outline starts at ${x}, ${y}, not ${start}`);
  }
});

test('an arm does not jump as its far card goes all the way round the group and in and out, 1 px a step', () => {
  const cards = [rect(0, 0, 240, 110), rect(300, 0, 240, 110), rect(0, 150, 240, 110), rect(300, 150, 240, 110)];
  const shape = hull(cards.map(centreOf));
  const [cx, cy] = [270, 205];
  // Round the group at 500 px, then in to 80 px and back out, each step 1 px along the path.
  const path = [];
  for (let i = 0; i <= Math.round(2 * Math.PI * 500); i += 1) path.push([cx + 500 * Math.cos(i / 500), cy + 500 * Math.sin(i / 500)]);
  for (let r = 500; r >= 80; r -= 1) path.push([cx + r, cy]);
  for (let r = 80; r <= 500; r += 1) path.push([cx + r, cy]);
  let prev = null;
  let worst = 0;
  for (const centre of path) {
    const far = rect(centre[0] - 100, centre[1] - 50, 200, 100);
    const join = nearestOnHull(shape, centre);
    const d = armPath(join, far);
    assert.doesNotMatch(d, /NaN|Infinity/);
    if (prev) worst = Math.max(worst, Math.hypot(join[0] - prev[0], join[1] - prev[1]));
    prev = join;
  }
  assert.ok(worst <= 5, `the start moved ${worst.toFixed(2)} px in one step`);
});

// A small stand-in for the DOM, enough for createBlobs: elements with attributes, classes and children.
function fakeDocument() {
  const doc = { writes: 0 };
  class Node {
    constructor(tag) {
      this.tagName = tag;
      this.ownerDocument = doc;
      this.attrs = new Map();
      this.classes = new Set();
      this.children = [];
      this.parent = null;
      this.style = {};
      this.textContent = '';
      this.classList = { toggle: (c, on = !this.classes.has(c)) => (on ? this.classes.add(c) : this.classes.delete(c)) };
    }

    setAttribute(key, value) {
      doc.writes += 1;
      this.attrs.set(key, String(value));
      if (key === 'class') this.classes = new Set(String(value).split(' '));
    }

    getAttribute(key) {
      return this.attrs.has(key) ? this.attrs.get(key) : null;
    }

    append(...nodes) {
      for (const node of nodes) {
        node.remove();
        node.parent = this;
        this.children.push(node);
      }
    }

    remove() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  doc.createElementNS = (ns, tag) => new Node(tag);
  return doc;
}

test('a tether renders as a rim and a paint in the right layers, is not redrawn while unchanged, and goes with its tether', () => {
  const doc = fakeDocument();
  const svg = doc.createElementNS('svg', 'svg');
  const titles = doc.createElementNS('svg', 'svg');
  const draw = createBlobs(svg, { titles });
  const cards = [rect(0, 0, 240, 110), rect(300, 0, 240, 110)];
  const far = rect(900, 400, 200, 100);
  const farSub = rect(-600, 0, 200, 100);
  const blobs = [
    { id: 'A', title: 'Mine', group: 'my-in-progress', parent: null, rects: cards, tethers: [far] },
    { id: 'S', title: 'Sub', group: 'my-in-progress', parent: 'A', rects: [cards[0]], tethers: [farSub] },
  ];
  draw.update(blobs, 1);
  const layer = (cls) => svg.children.find((n) => n.classes.has(cls)).children;
  const find = (nodes, cls) => nodes.filter((n) => n.classes.has(cls));

  assert.deepEqual(svg.children.map((n) => n.classes.values().next().value), ['blobs-rims', 'blobs-group-arms', 'blobs-groups', 'blobs-sub-arm-rims', 'blobs-subs', 'blobs-sub-arms']);
  // A group's arm rim is under the group bodies; a subgroup's arm rim is over them and under its own body.
  assert.equal(find(layer('blobs-rims'), 'arm-rim').length, 1);
  assert.equal(find(layer('blobs-sub-arm-rims'), 'arm-rim').length, 1);
  assert.equal(find(layer('blobs-sub-arm-rims'), 'arm-rim')[0].getAttribute('data-sub'), 'yes');
  assert.equal(find(layer('blobs-subs'), 'blob-body').length, 1);
  // Each arm has its paint too, and the rim and paint carry the same outline, which covers the far card.
  for (const [rimLayer, paintLayer] of [['blobs-rims', 'blobs-group-arms'], ['blobs-sub-arm-rims', 'blobs-sub-arms']]) {
    const rim = find(layer(rimLayer), 'arm-rim')[0];
    const paint = find(layer(paintLayer), 'paint')[0];
    assert.ok(rim.getAttribute('d').length > 0 && paint.getAttribute('d') === rim.getAttribute('d'));
  }
  const parts = subpaths(find(layer('blobs-group-arms'), 'paint')[0].getAttribute('d'));
  for (const c of corners(far)) assert.ok(inUnion(c, parts), `far corner ${c}`);

  // Nothing is redrawn while nothing moves.
  const writes = doc.writes;
  draw.update(blobs, 1);
  assert.equal(doc.writes, writes, 'an unchanged update writes nothing');

  // Removing the tethers and the blobs takes every rim and paint away.
  draw.update([], 1);
  for (const n of [...svg.children, ...titles.children]) assert.equal(n.children.length, 0, n.classes.values().next().value);
});

test('a group title shrinks below zoom 0.6, to 70% of its size at most, and its font never drops under 11 px', () => {
  assert.equal(groupTitleShare(1), 1);
  assert.equal(groupTitleShare(0.6), 1);
  assert.ok(Math.abs(groupTitleShare(0.45) * 15 - 12.75) < 1e-9, '15 px at zoom 0.45 is 12.75 px, 85%');
  let last = 0;
  for (let z = 0.01; z <= 1.0001; z += 0.01) {
    const share = groupTitleShare(z);
    assert.ok(share >= last - 1e-12, `grows with zoom, at ${z}`);
    assert.ok(share * 15 >= 11 - 1e-9, `font ${share * 15} px at ${z}`);
    assert.ok(share >= 0.7 - 1e-12, `at least 70% of its size, at ${z}`);
    last = share;
  }
  assert.ok(Math.abs(groupTitleShare(0.1) * 15 - 11) < 1e-9, 'the floor is 11 px, however far out');
});

test('at zoom 0.3 a group title is drawn at its shrunk size, and a subgroup title keeps its size', () => {
  const doc = fakeDocument();
  const svg = doc.createElementNS('svg', 'svg');
  const titles = doc.createElementNS('svg', 'svg');
  const draw = createBlobs(svg, { titles });
  const cards = [rect(0, 0, 240, 110), rect(300, 0, 240, 110)];
  draw.update([
    { id: 'group:a', title: 'Mine', group: 'my-in-progress', parent: null, rects: cards, tethers: [] },
    { id: 'sub:a', title: 'Sub', group: 'my-in-progress', parent: 'group:a', rects: [cards[0]], tethers: [] },
  ], 0.3);
  const all = (n) => [n, ...n.children.flatMap(all)];
  const titleOf = (id) => all(titles).find((n) => n.classes.has('blob-title') && n.getAttribute('data-blob') === id);
  const scaleOf = (n) => Number(n.getAttribute('transform').match(/scale\(([^)]+)\)/)[1]);
  assert.ok(Math.abs(scaleOf(titleOf('group:a')) - (11 / 15) / 0.3) < 1e-9, 'the group title is 11 px, not 10.5');
  assert.ok(Math.abs(scaleOf(titleOf('sub:a')) - 1 / 0.3) < 1e-9, 'the subgroup title is unchanged');
});

// The font a group's title is drawn at on screen: its font, over the title's own transform, times the zoom.
function drawnFontOf(titles, id, zoom) {
  const flatten = (n) => [n, ...n.children.flatMap(flatten)];
  const title = flatten(titles).find((n) => n.classes.has('blob-title') && n.getAttribute('data-blob') === id);
  const text = flatten(title).find((n) => n.classes.has('blob-text'));
  const scale = Number(title.getAttribute('transform').match(/scale\(([^)]+)\)/)[1]);
  return Number(text.getAttribute('font-size')) * scale * zoom;
}

test('a title drawn at zoom 1 and then updated to 0.3 shows 11 px text, not its zoom 1 size', () => {
  const doc = fakeDocument();
  const svg = doc.createElementNS('svg', 'svg');
  const titles = doc.createElementNS('svg', 'svg');
  const draw = createBlobs(svg, { titles });
  const blobs = [{ id: 'group:a', title: 'Mine', group: 'my-in-progress', parent: null, rects: [rect(0, 0, 240, 110)], tethers: [] }];
  draw.update(blobs, 1);
  assert.ok(Math.abs(drawnFontOf(titles, 'group:a', 1) - 15) < 1e-9);
  draw.update(blobs, 0.3);
  assert.ok(Math.abs(drawnFontOf(titles, 'group:a', 0.3) - 11) < 1e-9, `font ${drawnFontOf(titles, 'group:a', 0.3)}`);
});

test('at zoom 0.5 a subgroup title is not crowded by its group title, with the shrunken group box', () => {
  // The group title is 58.5 px wide at zoom 0.5 (65 * 0.9), the subgroup title 42 px. Their centres are 56 px apart,
  // which clears the 54.25 px they need. With the unshrunk 65 px box they would need 57.5 px, and would hide.
  const doc = fakeDocument();
  const svg = doc.createElementNS('svg', 'svg');
  const titles = doc.createElementNS('svg', 'svg');
  const draw = createBlobs(svg, { titles });
  const cards = [rect(0, 0, 240, 110), rect(224, 0, 240, 110)];
  draw.update([
    { id: 'group:a', title: 'Mine', group: 'my-in-progress', parent: null, rects: cards, tethers: [] },
    { id: 'sub:a', title: 'Sub', group: 'my-in-progress', parent: 'group:a', rects: [cards[0]], tethers: [] },
  ], 0.5);
  const flatten = (n) => [n, ...n.children.flatMap(flatten)];
  const sub = flatten(titles).find((n) => n.classes.has('blob-title') && n.getAttribute('data-blob') === 'sub:a');
  assert.equal(sub.classes.has('is-crowded'), false);
});

test('the drawn group title does not jump between zoom 0.5999 and 0.6', () => {
  const doc = fakeDocument();
  const svg = doc.createElementNS('svg', 'svg');
  const titles = doc.createElementNS('svg', 'svg');
  const draw = createBlobs(svg, { titles });
  const blobs = [{ id: 'group:a', title: 'Mine', group: 'my-in-progress', parent: null, rects: [rect(0, 0, 240, 110)], tethers: [] }];
  draw.update(blobs, 0.5999);
  const before = drawnFontOf(titles, 'group:a', 0.5999);
  draw.update(blobs, 0.6);
  const after = drawnFontOf(titles, 'group:a', 0.6);
  assert.ok(Math.abs(after - before) < 0.01, `${before} px at 0.5999, ${after} px at 0.6`);
});
