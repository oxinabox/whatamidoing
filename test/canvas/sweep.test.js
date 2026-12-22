// The proof for the board layout: 20 made-up boards, placed once, then every card dragged in turn. Then the board is
// saved to the real store, shown again through the canvas, given three new cards and shown again. Each check is on
// what the person sees: cards that overlap, outlines that cross, groups with cards but no cloud, rows of cards, and
// how far the other cards move.
/* global console, performance */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blobIdOf, createLayout, createPositionStore, GROUP_TETHER, PUSH_AIR, savedOf,
} from '../../web/layout.js';
import { createCanvas } from '../../web/canvas.js';
import { installDom } from './fake-dom.js';
import {
  makeBoard, layoutNode, crossingPairs, overlappingPairs, worstRows, cloudlessGroups, floatingInClouds, ROWS_MAX,
} from './sweep-board.js';

const env = installDom();
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const DRAG = 250; // px each card is dragged, then dropped
const STEP = 10; // px per pointer move
const MOVED = 5; // px: a card that moved more than this counts as moved
const MAX_MOVED = 15; // most other cards that may move during one drag
const SHARE_MOVED = 8; // at least SHARE_LIMIT of the drags move no more than this many cards
const SHARE_LIMIT = 0.99;
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const DRAG_CLOUD = 400; // px each group or subgroup is dragged by its cloud, then dropped
const reverts = { count: 0, drops: 0 }; // cloud drops that went back to where the drag began, out of all drops
const LAYOUT_MS = 4; // the canvas gives the layout this much of each frame
const CALL_MS = 8; // one layout call may not take longer than this. Timing here is the layout only: the whole frame is timed in a browser, by hand (see PR.md)

// Runs the layout's work until it is at rest, one call at a time, as the frames do. Returns the longest call in ms.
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

// The checks every settled board must pass: no card overlaps another, no two clouds cross (a cloud of one card is
// exempt, it goes with its card), and every group with cards has its cloud.
function assertSettled(nodes, groups, label) {
  assert.deepEqual(overlappingPairs(nodes), [], `${label}: cards overlap`);
  assert.deepEqual(crossingPairs(nodes, groups), [], `${label}: outlines cross`);
  assert.deepEqual(cloudlessGroups(nodes, groups), [], `${label}: a group with cards has no cloud`);
  assert.deepEqual(nodes.filter((n) => n.group == null && n.tether !== 0).map((n) => n.id), [], `${label}: a card with no group is tethered`);
}

// Cards with no group are placed outside every cloud, and a drop or a cloud's drag moves them out of any cloud it
// reaches.
function assertFloatingPlaced(nodes, groups, label) {
  assert.deepEqual(floatingInClouds(nodes, groups), [], `${label}: a card with no group is inside a cloud`);
}

// A store in memory with the browser's getItem and setItem.
function memoryStorage() {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)) };
}

// The canvas, on a real store: shows the board, runs its frames, and reports each card's centre as the page draws it.
// Returns the longest single frame's layout work in ms. Blobs and links are empty here, so nothing is drawn: this times the layout.
function mount(storage, board) {
  const root = env.newRoot();
  const canvas = createCanvas({
    root,
    renderCard: (data) => {
      const el = env.document.createElement('a');
      el.className = 'card';
      el.size = { width: data.width, height: data.height };
      el.textContent = data.id;
      return el;
    },
    createLinks: () => ({ update() {} }),
    createBlobs: () => ({ update() {} }),
    storage,
    reduced: true,
  });
  canvas.show(board);
  let longest = 0, t = 0;
  for (let guard = 0; env.pending() && guard < 20000; guard++) {
    const t0 = performance.now();
    env.flush((t += 16));
    longest = Math.max(longest, performance.now() - t0);
  }
  const cards = root.children[0].children.find((c) => c.className === 'canvas-cards');
  const at = new Map();
  for (const s of cards.children) {
    const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(s.style.transform);
    const id = s.firstChild.textContent;
    const d = board.nodes.find((x) => x.id === id);
    at.set(id, { x: Number(m[1]) + d.width / 2, y: Number(m[2]) + d.height / 2 });
  }
  return { at, longest };
}

function runSeed(seed) {
  const board = makeBoard(seed);
  const groups = board.groups;
  const nodes = board.nodes.map(layoutNode);
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, board.links, groups);
  const stats = { seed, placeMs: 0, dragMoved: [], dragMs: 0, dragErr: 0, callMs: 0, rows: 0 };

  // Job A: place the board from nothing.
  layout.placeAll(nodes);
  stats.placeMs = settle(layout);
  assert.ok(stats.placeMs <= CALL_MS, `seed ${seed}: a layout call took ${stats.placeMs.toFixed(1)} ms`);
  assertSettled(nodes, groups, `seed ${seed} after placing`);
  assertFloatingPlaced(nodes, groups, `seed ${seed} after placing`);
  stats.rows = worstRows(nodes);
  assert.ok(stats.rows <= ROWS_MAX, `seed ${seed}: ${stats.rows} cards share an edge in one cluster after placing`);

  // Job B: each card in turn, dragged 250 px and dropped. The board carries on from each drop to the next.
  nodes.forEach((n, i) => {
    const [dx, dy] = DIRS[i % DIRS.length];
    const before = new Map(nodes.map((m) => [m.id, { x: m.x, y: m.y }]));
    const sx = n.x, sy = n.y;
    const t0 = performance.now();
    layout.hold(n);
    for (let s = 1; s <= DRAG / STEP; s++) {
      layout.move(n, sx + dx * STEP * s, sy + dy * STEP * s);
      stats.callMs = Math.max(stats.callMs, settle(layout));
    }
    layout.release(n);
    stats.callMs = Math.max(stats.callMs, settle(layout));
    stats.dragMs = Math.max(stats.dragMs, performance.now() - t0);
    const want = { x: sx + dx * DRAG, y: sy + dy * DRAG };
    const err = Math.hypot(n.x - want.x, n.y - want.y);
    stats.dragErr = Math.max(stats.dragErr, err);
    const moved = nodes.filter((m) => m !== n && Math.hypot(m.x - before.get(m.id).x, m.y - before.get(m.id).y) > MOVED).length;
    stats.dragMoved.push(moved);
    assert.ok(err <= 0.5, `seed ${seed}: ${n.id} is ${err.toFixed(2)} px from where it was dropped`);
    assertSettled(nodes, groups, `seed ${seed} after dropping ${n.id}`);
    assert.ok(moved <= MAX_MOVED, `seed ${seed}: dropping ${n.id} moved ${moved} other cards`);
  });
  assert.ok(stats.callMs <= CALL_MS, `seed ${seed}: a layout call during a drag took ${stats.callMs.toFixed(1)} ms`);

  // Save to the real store, then show the board through the canvas: the same cards at the same places, nothing moves.
  const storage = memoryStorage();
  const store = createPositionStore(storage);
  store.save({ view: { x: 0, y: 0, k: 1 }, nodes: savedOf(nodes) });
  const reload = mount(storage, board);
  const same = (at) => nodes.every((n) => Math.abs(at.get(n.id).x - n.x) < 0.01 && Math.abs(at.get(n.id).y - n.y) < 0.01);
  assert.ok(same(reload.at), `seed ${seed}: a card moved on reload`);
  assert.ok(reload.longest <= CALL_MS, `seed ${seed}: a layout frame on reload took ${reload.longest.toFixed(1)} ms`);

  // Given three new cards: the old cards stay exactly where they were, and the new ones fit.
  const added = [
    { repo: 'acme/rocket', group: 'my-prs' }, { repo: 'acme/brand-new', group: 'could-review' }, { repo: 'acme/orbit', group: 'open-todos' },
  ].map((v, k) => ({
    id: `new${k}`, kind: 'pr', title: `new ${k}`, url: `https://example.test/new${k}`, group: v.group, subgroup: v.repo, width: 240, height: 130,
  }));
  const grown = mount(storage, { ...board, nodes: [...board.nodes, ...added] });
  assert.ok(same(grown.at), `seed ${seed}: an old card moved when new cards arrived`);
  const stored = store.load().nodes;
  const after = [...board.nodes.map(layoutNode), ...added.map(layoutNode)].map((n) => {
    const at = grown.at.get(n.id);
    return { ...n, x: at.x, y: at.y, tether: stored[n.id][3] };
  });
  assertSettled(after, groups, `seed ${seed} with three new cards`);
  assertFloatingPlaced(after, groups, `seed ${seed} with three new cards`);
  return stats;
}

test('20 seeded boards: placed, dragged card by card, saved, shown again, and given new cards', () => {
  const t0 = performance.now();
  const all = SEEDS.map(runSeed);
  const total = performance.now() - t0;
  const moved = all.flatMap((s) => s.dragMoved);
  const avg = moved.reduce((a, b) => a + b, 0) / moved.length;
  const worst = Math.max(...moved);
  const within = moved.filter((m) => m <= SHARE_MOVED).length / moved.length;
  const placeMs = Math.max(...all.map((s) => s.placeMs));
  const dragMs = Math.max(...all.map((s) => s.dragMs));
  const dragErr = Math.max(...all.map((s) => s.dragErr));
  console.log(`sweep: ${SEEDS.length} seeds, ${moved.length} drags`);
  console.log(`sweep: other cards moved per drag, average ${avg.toFixed(2)}, worst ${worst} (limit ${MAX_MOVED}), ${(within * 100).toFixed(1)}% at ${SHARE_MOVED} or fewer`);
  console.log(`sweep: worst share of a card in a row after placing ${Math.max(...all.map((s) => s.rows))} (limit ${ROWS_MAX})`);
  console.log(`sweep: slowest placement call (layout only) ${placeMs.toFixed(1)} ms, slowest drag, layout only ${dragMs.toFixed(1)} ms, worst drop error ${dragErr.toFixed(3)} px`);
  console.log(`sweep: total ${(total / 1000).toFixed(1)} s`);
  assert.ok(worst <= MAX_MOVED, `a drag moved ${worst} other cards`);
  assert.ok(within >= SHARE_LIMIT, `only ${(within * 100).toFixed(1)}% of drags moved ${SHARE_MOVED} cards or fewer`);
  assert.ok(total < 30000, `the sweep took ${(total / 1000).toFixed(1)} s`); // was 15 s before cards with no group were moved out of clouds during a drag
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

// Every group and every subgroup dragged 400 px by its cloud, one after another, on each board. The cards of the cloud
// move exactly with the pointer, nothing overlaps or crosses, no group loses its cloud, every frame of the drag is as
// quick as a card's, and the board saves and comes back the same through the canvas.
test('20 seeded boards: every group and every subgroup dragged 400 px by its cloud', () => {
  for (const seed of SEEDS) {
    const board = makeBoard(seed);
    const groups = board.groups;
    const nodes = board.nodes.map(layoutNode);
    const layout = createLayout({ reduced: true });
    layout.setGraph(nodes, board.links, groups);
    layout.placeAll(nodes);
    settle(layout);
    const ids = [
      ...groups.map((g) => g.id),
      ...[...new Set(nodes.filter((n) => n.subgroup).map((n) => `${n.group}/${n.subgroup}`))],
    ];
    let callMs = 0;
    ids.forEach((id, k) => {
      const { group, sub } = blobIdOf(id);
      // The cards the cloud holds: a card tethered off its group on its own is not part of the cloud.
      const members = nodes.filter((n) => n.group === group && (sub === null || n.subgroup === sub) && n.tether !== GROUP_TETHER);
      const start = new Map(members.map((n) => [n, { x: n.x, y: n.y }]));
      const [dx, dy] = DIRS[k % DIRS.length];
      layout.holdBlob(id);
      for (let s = 1; s <= DRAG_CLOUD / STEP; s++) {
        layout.moveBlob(dx * STEP * s, dy * STEP * s);
        callMs = Math.max(callMs, settle(layout));
      }
      layout.releaseBlob();
      callMs = Math.max(callMs, settle(layout));
      // A drop that would tangle two clouds goes back to where the drag began; that is counted, not passed as a move.
      const back = members.every((n) => Math.hypot(n.x - start.get(n).x, n.y - start.get(n).y) < 0.5);
      reverts.drops += 1;
      if (back) reverts.count += 1;
      else {
        for (const n of members) {
          const s0 = start.get(n);
          const off = Math.hypot(n.x - s0.x - dx * DRAG_CLOUD, n.y - s0.y - dy * DRAG_CLOUD);
          assert.ok(off <= 0.5, `seed ${seed}: ${n.id} is ${off.toFixed(2)} px from where the cloud ${id} put it`);
        }
      }
      assertSettled(nodes, groups, `seed ${seed} after dragging ${id}`);
      assertFloatingPlaced(nodes, groups, `seed ${seed} after dragging ${id}`);
    });
    assert.ok(callMs <= CALL_MS, `seed ${seed}: a layout call while dragging a cloud took ${callMs.toFixed(1)} ms`);

    // Saved, then shown again through the canvas: the same cards, places and tethers.
    const storage = memoryStorage();
    createPositionStore(storage).save({ view: { x: 0, y: 0, k: 1 }, nodes: savedOf(nodes) });
    const shown = mount(storage, board);
    for (const n of nodes) {
      const at = shown.at.get(n.id);
      assert.ok(Math.abs(at.x - n.x) < 0.01 && Math.abs(at.y - n.y) < 0.01, `seed ${seed}: ${n.id} moved on reload`);
      assert.equal(createPositionStore(storage).load().nodes[n.id][3], n.tether, `seed ${seed}: ${n.id} kept its tether`);
    }
    assert.ok(shown.longest <= CALL_MS, `seed ${seed}: a layout frame on reload took ${shown.longest.toFixed(1)} ms`);
  }
  console.log(`sweep clouds: ${SEEDS.length} boards, ${reverts.drops} cloud drops, ${reverts.count} went back to where the drag began`);
});
