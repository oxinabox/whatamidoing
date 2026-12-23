// The card sweep, seeds 1 to 10 (seeds 11 to 20 are in sweep-b.test.js), and one card dragged through the 16-card cluster.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout, PUSH_AIR } from '../../web/layout.js';
import { installDom } from './fake-dom.js';
import { layoutNode, makeBoard } from './sweep-board.js';
import { runAndCheck } from './sweep-cards.js';
import { settle } from './sweep-helpers.js';

const env = installDom();
const STEP = 10; // px per pointer move

test('seeds 1 to 10: placed, dragged card by card, saved, shown again, and given new cards', () => {
  runAndCheck(env, Array.from({ length: 10 }, (_, i) => i + 1));
});

// One card dragged right through the 16-card cluster and out the far side, to open space. Cards it does not touch at
// the end (its followers aside) must be back where they started: a drag does not leave a trail of pushed cards.
test('a card dragged through the 16-card cluster and out the far side leaves untouched cards where they were', () => {
  const board = makeBoard(1);
  const nodes = board.nodes.map(layoutNode);
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, board.links, board.groups);
  layout.placeAll(nodes);
  settle(layout);
  const clusterIds = new Set(board.nodes.filter((n) => n.title.startsWith('rocket change')).map((n) => n.id));
  const cluster = nodes.filter((n) => clusterIds.has(n.id));
  assert.equal(cluster.length, 16);
  assert.equal(new Set(cluster.map((n) => n.subgroup)).size, 1, 'the 16 cards are one dense cluster in one subgroup');
  const card = cluster.reduce((a, b) => (b.x < a.x ? b : a));
  const right = Math.max(...cluster.map((n) => n.x + n.width / 2));
  const start = new Map(nodes.map((n) => [n, { x: n.x, y: n.y }]));
  const followers = new Set(board.links
    .filter((l) => l.source === card.id || l.target === card.id)
    .map((l) => (l.source === card.id ? l.target : l.source)));
  const touches = (c, m) => Math.abs(c.x - m.x) < (c.width + m.width) / 2 + PUSH_AIR && Math.abs(c.y - m.y) < (c.height + m.height) / 2 + PUSH_AIR;
  // The pointer moves right until it is past the cluster and the card touches no card's start place: that is where it
  // is dropped. (A card's current place can be a push away from its start, so the start is what counts.)
  const y = card.y;
  const atStart = (m) => ({ ...m, x: start.get(m).x, y: start.get(m).y });
  layout.hold(card);
  let endX = card.x;
  for (let x = card.x + STEP; ; x += STEP) {
    layout.move(card, x, y);
    settle(layout);
    endX = x;
    if (x > right && !nodes.some((m) => m !== card && touches({ ...card, x }, atStart(m)))) break;
    assert.ok(x < right + 5000, 'the drag never got clear of the cluster');
  }
  layout.release(card);
  settle(layout);
  assert.ok(Math.abs(card.x - endX) < 0.5 && Math.abs(card.y - y) < 0.5, 'the card is dropped at the pointer');
  const off = nodes.filter((m) => m !== card && !followers.has(m.id)
    && !touches(card, atStart(m)) && Math.hypot(m.x - start.get(m).x, m.y - start.get(m).y) > 0.5);
  assert.deepEqual(off.map((m) => `${m.id} moved ${Math.hypot(m.x - start.get(m).x, m.y - start.get(m).y).toFixed(1)} px`), [],
    'cards the drag does not touch at the end are where they started');
});
