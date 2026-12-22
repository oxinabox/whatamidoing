import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { nearestSide, linkCurve, nameOf, linkName, lineStyle, createLinks } from '../../web/links.js';

const rect = (x, y, width, height) => ({ x, y, width, height });
const ticket = { kind: 'ticket-pr', source: 'ticket:ROCK-102', target: 'pr:acme/rocket#102' };
const stack = { kind: 'stack', source: 'pr:acme/rocket#120', target: 'pr:acme/rocket#121' };
const done = { kind: 'blocked-by', source: 'ticket:ROCK-101', target: 'ticket:ROCK-120', resolved: true };

test('lines keep a minimum width on screen as the zoom drops', () => {
  assert.equal(lineStyle(ticket, 1).width, 2.5);
  assert.equal(lineStyle(ticket, 0.4).width, 6.25, '2.5 px on screen at zoom 0.4');
  assert.equal(lineStyle(done, 0.4).width, 6.25);
  assert.equal(lineStyle(done, 1).width, 3);
});

test('dashes grow with the width, so a dotted line stays dotted when it is widened', () => {
  assert.equal(lineStyle(stack, 1).dash, '16 5 3 5');
  assert.equal(lineStyle(ticket, 1).dash, '1 7');
  assert.equal(lineStyle(ticket, 0.4).dash, '2.5 17.5');
  assert.equal(lineStyle({ kind: 'blocked-by', source: 'a', target: 'b' }, 0.4).dash, 'none');
});

test('the focus ring and halo always show around the line, at every zoom', () => {
  for (const scale of [0.2, 0.4, 1, 2, 3]) {
    for (const link of [ticket, stack, done, { kind: 'blocked-by', source: 'a', target: 'b' }]) {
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
    linkName({ kind: 'blocked-by', source: 'ticket:ROCK-101', target: 'ticket:ROCK-120', resolved: true }),
    'ROCK-101 is blocked by ROCK-120, which is finished',
  );
  assert.equal(
    linkName({ kind: 'stack', source: 'pr:acme/rocket#120', target: 'pr:acme/rocket#121' }),
    'acme/rocket#120 is stacked on acme/rocket#121',
  );
  assert.equal(
    linkName({ kind: 'ticket-pr', source: 'ticket:ROCK-102', target: 'pr:acme/rocket#102' }),
    'ROCK-102 is linked to acme/rocket#102',
  );
});
