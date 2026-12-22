import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearestSide, linkCurve, nameOf, linkName } from '../../web/links.js';

const rect = (x, y, width, height) => ({ x, y, width, height });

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
    linkName({ kind: 'blocked-by', source: 'ticket:ROCK-110', target: 'ticket:ROCK-131', resolved: true }),
    'ROCK-110 is blocked by ROCK-131, which is finished',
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
