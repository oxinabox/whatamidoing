// The proof for the board layout: 20 made-up boards, placed once, then every card dragged in turn, then saved,
// reloaded and given three new cards. Each check is on what the person sees: cards that overlap, outlines that
// cross, rows of cards, and how far the other cards move.
/* global console, performance */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout, placeNew, PUSH_AIR } from '../../web/layout.js';
import {
  makeBoard, layoutNode, crossingPairs, overlappingPairs, worstRows, ROWS_MAX,
} from './sweep-board.js';

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const DRAG = 250; // px each card is dragged, then dropped
const STEP = 10; // px per pointer move
const MOVED = 5; // px: a card that moved more than this counts as moved
const MAX_MOVED = 8; // most other cards that may move during one drag
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const LAYOUT_MS = 4; // the canvas gives the layout this much of each frame
const CALL_MS = 8; // a whole frame may not take longer than this for the layout's work

// Runs the layout's work until it is at rest, one call at a time, as the frames do. Returns the longest call.
function settle(layout) {
  let longest = 0;
  for (let guard = 0; ; guard++) {
    const t0 = performance.now();
    const busy = layout.step(LAYOUT_MS);
    longest = Math.max(longest, performance.now() - t0);
    if (!busy) return longest;
    assert.ok(guard < 100000, 'the layout never came to rest');
  }
}

function runSeed(seed) {
  const board = makeBoard(seed);
  const groups = board.groups;
  const nodes = board.nodes.map(layoutNode);
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, board.links, groups);
  const stats = { seed, placeMs: 0, dragMoved: [], dragMs: 0, dragErr: 0 };

  // Job A: place the board from nothing.
  layout.placeAll(nodes);
  stats.placeMs = settle(layout);
  assert.ok(stats.placeMs <= CALL_MS, `seed ${seed}: a layout call took ${stats.placeMs.toFixed(1)} ms`);
  const placed = { overlaps: overlappingPairs(nodes), crossings: crossingPairs(nodes, groups), rows: worstRows(nodes) };
  assert.deepEqual(placed.overlaps, [], `seed ${seed}: cards overlap after placing`);
  assert.deepEqual(placed.crossings, [], `seed ${seed}: outlines cross after placing`);
  assert.ok(placed.rows <= ROWS_MAX, `seed ${seed}: ${placed.rows} cards share an edge in one cluster after placing`);
  stats.rows = placed.rows;

  // Job B: each card in turn, dragged 250 px and dropped. The board carries on from each drop to the next.
  nodes.forEach((n, i) => {
    const [dx, dy] = DIRS[i % DIRS.length];
    const before = new Map(nodes.map((m) => [m.id, { x: m.x, y: m.y }]));
    const sx = n.x, sy = n.y;
    const t0 = performance.now();
    layout.hold(n);
    for (let s = 1; s <= DRAG / STEP; s++) {
      layout.move(n, sx + dx * STEP * s, sy + dy * STEP * s);
      settle(layout);
    }
    layout.release(n);
    settle(layout);
    stats.dragMs = Math.max(stats.dragMs, performance.now() - t0);
    const want = { x: sx + dx * DRAG, y: sy + dy * DRAG };
    const err = Math.hypot(n.x - want.x, n.y - want.y);
    stats.dragErr = Math.max(stats.dragErr, err);
    const moved = nodes.filter((m) => m !== n && Math.hypot(m.x - before.get(m.id).x, m.y - before.get(m.id).y) > MOVED).length;
    stats.dragMoved.push(moved);
    assert.ok(err <= 0.5, `seed ${seed}: ${n.id} is ${err.toFixed(2)} px from where it was dropped`);
    assert.deepEqual(overlappingPairs(nodes), [], `seed ${seed}: cards overlap after dropping ${n.id}`);
    assert.deepEqual(crossingPairs(nodes, groups), [], `seed ${seed}: outlines cross after dropping ${n.id}`);
    assert.ok(moved <= MAX_MOVED, `seed ${seed}: dropping ${n.id} moved ${moved} other cards`);
  });

  // Save, then reload: the same cards at the same places, and nothing moves on load.
  const saved = nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, pinned: n.pinned, tether: n.tether ?? 0 }));
  const reloaded = board.nodes.map((data) => {
    const s = saved.find((v) => v.id === data.id);
    return { ...layoutNode(data), x: s.x, y: s.y, pinned: s.pinned, tether: s.tether };
  });
  const layout2 = createLayout({ reduced: true });
  layout2.setGraph(reloaded, board.links, groups);
  settle(layout2);
  const same = (list) => list.every((n) => {
    const s = saved.find((v) => v.id === n.id);
    return n.x === s.x && n.y === s.y && n.pinned === s.pinned && (n.tether ?? 0) === s.tether;
  });
  assert.ok(same(reloaded), `seed ${seed}: a card moved on reload`);

  // Reload with three new cards: the old cards stay exactly where they were.
  const repos = ['acme/rocket', 'acme/brand-new', 'acme/orbit'];
  const groupsFor = ['my-prs', 'could-review', 'open-todos'];
  const existing = reloaded.slice();
  repos.forEach((repo, k) => {
    const node = { ...layoutNode({ id: `new${k}`, group: groupsFor[k], subgroup: repo, width: 240, height: 130 }) };
    const spot = placeNew(node, existing, groups);
    node.x = spot.x;
    node.y = spot.y;
    node.tether = spot.tether ?? 0;
    existing.push(node);
  });
  layout2.setGraph(existing, board.links, groups);
  assert.ok(same(reloaded), `seed ${seed}: an old card moved when new cards arrived`);
  assert.deepEqual(overlappingPairs(existing), [], `seed ${seed}: a new card overlaps another`);
  assert.deepEqual(crossingPairs(existing, groups), [], `seed ${seed}: a new card's outline crosses another`);
  return stats;
}

test('20 seeded boards: placed, dragged card by card, saved, reloaded, and given new cards', () => {
  const t0 = performance.now();
  const all = SEEDS.map(runSeed);
  const total = performance.now() - t0;
  const moved = all.flatMap((s) => s.dragMoved);
  const avg = moved.reduce((a, b) => a + b, 0) / moved.length;
  const worst = Math.max(...moved);
  const placeMs = Math.max(...all.map((s) => s.placeMs));
  const dragMs = Math.max(...all.map((s) => s.dragMs));
  const dragErr = Math.max(...all.map((s) => s.dragErr));
  console.log(`sweep: ${SEEDS.length} seeds, ${moved.length} drags`);
  console.log(`sweep: other cards moved per drag, average ${avg.toFixed(2)}, worst ${worst} (limit ${MAX_MOVED})`);
  console.log(`sweep: worst share of a card in a row after placing ${Math.max(...all.map((s) => s.rows))} (limit ${ROWS_MAX})`);
  console.log(`sweep: slowest placement call ${placeMs.toFixed(1)} ms, slowest whole drag ${dragMs.toFixed(1)} ms, worst drop error ${dragErr.toFixed(3)} px`);
  console.log(`sweep: total ${(total / 1000).toFixed(1)} s`);
  assert.ok(total < 20000, `the sweep took ${(total / 1000).toFixed(1)} s`);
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
  const cluster = nodes.filter((n) => n.subgroup === 'acme/rocket');
  assert.equal(cluster.length, 16);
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
