import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { nearestSide, linkCurve, nameOf, linkName, lineStyle, createLinks, LOOP_BOW, loopBow, loopRoom } from '../../web/links.js';

const rect = (x, y, width, height) => ({ x, y, width, height });
// The points of a path "M x y C x1 y1 x2 y2 x3 y3", sampled along its length.
function sample(d) {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = d.match(/-?[\d.]+/g).map(Number);
  const at = (t) => {
    const u = 1 - t;
    const p = (a, b, c, e) => u ** 3 * a + 3 * u * u * t * b + 3 * u * t * t * c + t ** 3 * e;
    return [p(x0, x1, x2, x3), p(y0, y1, y2, y3)];
  };
  return Array.from({ length: 101 }, (_, i) => at(i / 100));
}
const stack = { kind: 'stack', source: 'pr:acme/rocket#120', target: 'pr:acme/rocket#121' };
const done = { kind: 'blocked-by', source: 'ticket:ROCK-101', target: 'ticket:ROCK-133', resolved: true };
const blocked = { kind: 'blocked-by', source: 'a', target: 'b' };

test('lines keep a minimum width on screen as the zoom drops', () => {
  assert.equal(lineStyle(blocked, 1).width, 7);
  assert.equal(lineStyle(stack, 0.4).width, 7.5, '3 px on screen at zoom 0.4');
  assert.equal(lineStyle(done, 0.4).width, 6.25);
  assert.equal(lineStyle(done, 1).width, 3);
});

test('dashes grow with the width, so a dotted line stays dotted when it is widened', () => {
  assert.equal(lineStyle(stack, 1).dash, '16 5 3 5');
  assert.equal(lineStyle(stack, 0.4).dash, '30 9.4 5.6 9.4');
  assert.equal(lineStyle(blocked, 0.4).dash, 'none');
});

test('the focus ring and halo always show around the line, at every zoom', () => {
  for (const scale of [0.2, 0.4, 1, 2, 3]) {
    for (const link of [stack, done, blocked]) {
      const ls = lineStyle(link, scale);
      assert.ok(ls.ring * scale - ls.width * scale >= 8 - 1e-9, `ring clears the line by 8 px at zoom ${scale}`);
      assert.ok(ls.halo > ls.ring, 'the halo is outside the ring');
    }
  }
});

test('a highlighted link stays clickable: only its front copy ignores the pointer', () => {
  const css = readFileSync(new URL('../../web/css/links.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.link\.is-active[^{]*\{[^}]*pointer-events: none/, 'the link under the card keeps its hit area');
  assert.match(css, /\.link\.is-clone[^{]*\{[^}]*pointer-events: none/, 'the copy in front takes no press');
});

test('the dev board follows the rules: a branch with no PR has no group, and nobody else\'s finished ticket shows', () => {
  const html = readFileSync(new URL('../../web/dev/links.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /id: 'group:branches'/, 'feat/old-api is in no group');
  assert.doesNotMatch(html, /ROCK-131/, 'ROCK-131 is someone else\'s finished ticket, so it is not shown');
});

test('createLinks needs the front svg above the cards', () => {
  assert.throws(() => createLinks({}, { onFollow() {} }), /front/);
});

test('the nearest side is the one facing the other card', () => {
  const a = rect(0, 0, 200, 100);
  assert.deepEqual(nearestSide(a, [600, 50]).n, [1, 0]);
  assert.deepEqual(nearestSide(a, [100, -400]).n, [0, -1]);
  assert.deepEqual(nearestSide(a, [-300, 40]).n, [-1, 0]);
  assert.deepEqual(nearestSide(a, [100, 500]).n, [0, 1]);
});

test('a link leaves the facing side of one card and enters the facing side of the other', () => {
  const { d } = linkCurve(rect(0, 0, 200, 100), rect(500, 200, 200, 100));
  assert.match(d, /^M200 50 C/);
  assert.match(d, / 500 250$/);
});

test('a stack link inside one bundle leaves and enters the right edges and bows out to the right of the column', () => {
  const from = rect(0, 0, 240, 100);
  const to = rect(0, 150, 240, 100);
  const { d, mid } = linkCurve(from, to, { bow: LOOP_BOW, side: 'right' });
  const pts = sample(d);
  const xs = pts.map(([x]) => x);
  assert.deepEqual(pts[0], [240, 50], 'leaves the right edge of the source');
  assert.deepEqual(pts[100], [240, 200], 'enters the right edge of the target');
  assert.ok(Math.min(...xs) >= 240 - 0.5, 'never goes back over the column');
  assert.ok(Math.abs(Math.max(...xs) - (240 + LOOP_BOW)) < 1, 'bows out to LOOP_BOW past the column');
  assert.ok(Math.abs(mid[0] - (240 + LOOP_BOW)) < 1 && Math.abs(mid[1] - 125) < 1, 'the label sits at the middle of the curve');
});

test('a blocked-by loop inside the ticket column leaves the left edge and bows out to the left, mirrored from a stack loop', () => {
  // Both rects are a frame spanning their column (200 wide, 300 tall), with the cards' rows inside it.
  const from = { ...rect(100, 0, 200, 300), row: 50 };
  const to = { ...rect(100, 0, 200, 300), row: 250 };
  const left = linkCurve(from, to, { bow: LOOP_BOW, side: 'left' });
  const right = linkCurve(from, to, { bow: LOOP_BOW, side: 'right' });
  const pts = sample(left.d);
  assert.deepEqual(pts[0], [100, 50], 'leaves the left edge, at the source\'s row');
  assert.deepEqual(pts[100], [100, 250], 'enters the left edge, at the target\'s row');
  assert.ok(Math.min(...pts.map(([x]) => x)) < 100 - LOOP_BOW + 1, 'bows out to LOOP_BOW past the left edge');
  assert.ok(Math.max(...pts.map(([x]) => x)) <= 100 + 0.5, 'never goes back over the column');
  assert.ok(Math.abs(left.mid[0] - (100 - LOOP_BOW)) < 1, 'the label sits LOOP_BOW past the left edge');
  assert.ok(Math.abs(right.mid[0] - (300 + LOOP_BOW)) < 1, 'the right loop is the mirror, past the right edge');
});

test('a bundle keeps its widest loop\'s reach plus 24 px: three PRs leave 160 px, not twice the reach', () => {
  assert.equal(loopBow(1), 136, 'the loop over one card between reaches 136 px');
  assert.equal(loopRoom(loopBow(1)), 160);
  assert.equal(loopRoom(LOOP_BOW), 80, 'over no card between: 56 px reach and 24 px more');
});

test('three cards in a column: the loop over two cards bows further, and the loop under it stays clickable', () => {
  const cards = { P201: rect(0, 0, 240, 120), P202: rect(0, 132, 240, 120), P203: rect(0, 264, 240, 120) };
  const inner = linkCurve(cards.P202, cards.P201, { bow: loopBow(0), side: 'right' });
  const outer = linkCurve(cards.P203, cards.P201, { bow: loopBow(1), side: 'right' });
  // Held at zoom 1, where the hit stroke is HIT_PX / 2 = 12 px on screen and 12 world units. At zoom 0.1 the stroke is 120
  // world units wide, so the inner loop lies within the outer one's stroke: nobody picks one out there, and this test
  // makes no claim about it.
  const CLICK_HALF = 12; // half of the hit stroke, HIT_PX / 2 in web/links.js
  const near = (p, pts) => Math.min(...pts.map(([x, y]) => Math.hypot(x - p[0], y - p[1])));
  assert.ok(near(inner.mid, sample(outer.d)) > CLICK_HALF, 'the inner loop\'s widest point is not under the outer loop');
  assert.ok(near(outer.mid, sample(inner.d)) > CLICK_HALF, 'the outer loop\'s widest point is not under the inner loop');
});

test('two cards on one spot give a finite loop out of the top side', () => {
  const { d, mid } = linkCurve(rect(0, 0, 200, 100), rect(0, 0, 200, 100));
  assert.doesNotMatch(d, /NaN/);
  assert.ok(mid.every(Number.isFinite));
  assert.ok(mid[1] < 0, 'the loop bulges up, out of the top side');
});

test('ids read as the names people know', () => {
  assert.equal(nameOf('ticket:ROCK-101'), 'ROCK-101');
  assert.equal(nameOf('pr:acme/rocket#102'), 'acme/rocket#102');
  assert.equal(nameOf('branch:acme/rocket:feat/old-api'), 'feat/old-api in acme/rocket');
});

test('link names say what the link means', () => {
  assert.equal(
    linkName({ kind: 'blocked-by', source: 'ticket:ROCK-101', target: 'ticket:ROCK-130', resolved: false }),
    'ROCK-101 is blocked by ROCK-130',
  );
  assert.equal(
    linkName({ kind: 'blocked-by', source: 'ticket:ROCK-101', target: 'ticket:ROCK-133', resolved: true }),
    'ROCK-101 is blocked by ROCK-133, which is finished',
  );
  assert.equal(
    linkName({ kind: 'stack', source: 'pr:acme/rocket#120', target: 'pr:acme/rocket#121' }),
    'acme/rocket#120 is stacked on acme/rocket#121',
  );
});
