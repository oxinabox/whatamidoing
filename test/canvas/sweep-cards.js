// The card sweep, shared by the two sweep files so they run side by side. Each board is placed once, then every card is
// dragged in turn. Then the board is saved to the real store, shown again through the canvas, given three new cards and
// shown again. Each check is on what the person sees: cards that overlap, outlines that cross, groups with cards but no
// cloud, rows of cards, and how far the other cards move.
/* global console, performance */
import assert from 'node:assert/strict';
import { crossingPairs } from './outlines.js';
import { createLayout, createPositionStore, savedOf } from '../../web/layout.js';
import {
  bundleLayoutNodes, bundleLinks, bundled, floatingInClouds, layoutNode, makeBoard, singles, subgroupOf, worstRows, ROWS_MAX,
} from './sweep-board.js';
import {
  assertFloatingPlaced, assertSettled, CALL_MS, memoryStorage, mount, settle,
} from './sweep-helpers.js';

const DRAG = 250; // px each card is dragged, then dropped
const STEP = 10; // px per pointer move
const MOVED = 5; // px: a card that moved more than this counts as moved
const MAX_MOVED = 15; // most other cards that may move during one drag
const SHARE_MOVED = 8; // at least SHARE_LIMIT of the drags move no more than this many cards
// 98.5%, not 99%: on boards shaped like the real one (subgroups only in two groups, so bigger clusters) seeds 1 to 10
// measured 98.8%, with the dragging of before as much as with today's.
const SHARE_LIMIT = 0.985;
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function runSeed(env, seed) {
  const board = bundled(makeBoard(seed));
  const groups = board.groups;
  const nodes = bundleLayoutNodes(board);
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, bundleLinks(board), groups);
  const stats = { seed, placeMs: 0, dragMoved: [], dragMs: 0, dragErr: 0, callMs: 0, rows: 0 };

  // Job A: place the board from nothing.
  layout.placeAll(nodes);
  stats.placeMs = settle(layout);
  assert.ok(stats.placeMs <= CALL_MS, `seed ${seed}: a layout call took ${stats.placeMs.toFixed(1)} ms`);
  assertSettled(nodes, groups, layout.away(), `seed ${seed} after placing`);
  assertFloatingPlaced(nodes, groups, layout.away(), `seed ${seed} after placing`);
  stats.rows = worstRows(nodes);
  assert.ok(stats.rows <= ROWS_MAX, `seed ${seed}: ${stats.rows} cards share an edge in one cluster after placing`);

  // Job B: each bundle in turn, dragged 250 px and dropped. The board carries on from each drop to the next.
  const insideDrops = new Map(); // a card with no group dropped inside a cloud, and the place it was dropped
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
    if (n.group == null && floatingInClouds(nodes, groups, new Set(layout.away())).includes(n.id)) insideDrops.set(n.id, { x: n.x, y: n.y });
    const want = { x: sx + dx * DRAG, y: sy + dy * DRAG };
    const err = Math.hypot(n.x - want.x, n.y - want.y);
    stats.dragErr = Math.max(stats.dragErr, err);
    const moved = nodes.filter((m) => m !== n && Math.hypot(m.x - before.get(m.id).x, m.y - before.get(m.id).y) > MOVED).length;
    stats.dragMoved.push(moved);
    assert.ok(err <= 0.5, `seed ${seed}: ${n.id} is ${err.toFixed(2)} px from where it was dropped`);
    assertSettled(nodes, groups, layout.away(), `seed ${seed} after dropping ${n.id}`);
    assert.ok(moved <= MAX_MOVED, `seed ${seed}: dropping ${n.id} moved ${moved} other cards`);
  });
  assert.ok(stats.callMs <= CALL_MS, `seed ${seed}: a layout call during a drag took ${stats.callMs.toFixed(1)} ms`);

  // Save to the real store, then show the board through the canvas: the same cards at the same places, nothing moves.
  const storage = memoryStorage();
  const store = createPositionStore(storage);
  store.save({ view: { x: 0, y: 0, k: 1 }, nodes: savedOf(nodes), away: layout.away() });
  const reload = mount(env, storage, board);
  const same = (at) => nodes.every((n) => Math.abs(at.get(n.id).x - n.x) < 0.01 && Math.abs(at.get(n.id).y - n.y) < 0.01);
  assert.ok(same(reload.at), `seed ${seed}: a card moved on reload`);
  assert.ok(reload.longest <= CALL_MS, `seed ${seed}: a layout frame on reload took ${reload.longest.toFixed(1)} ms`);

  // Given three new cards: the old cards stay exactly where they were, and the new ones fit.
  const added = [
    { repo: 'acme/rocket', group: 'my-in-progress' }, { repo: 'acme/brand-new', group: 'could-review' }, { repo: 'acme/orbit', group: 'could-pick-up' },
  ].map((v, k) => ({
    id: `new${k}`, kind: 'pr', title: `new ${k}`, url: `https://example.test/new${k}`, group: v.group, subgroup: subgroupOf(v.group, v.repo, k), width: 240, height: 130,
  }));
  const grownNodes = [...board.nodes, ...added];
  const grownBundles = [...board.bundles, ...singles(added)];
  const grown = mount(env, storage, { ...board, nodes: grownNodes, bundles: grownBundles });
  const movedOld = nodes.filter((n) => Math.abs(grown.at.get(n.id).x - n.x) >= 0.01 || Math.abs(grown.at.get(n.id).y - n.y) >= 0.01).length;
  assert.ok(movedOld <= MAX_MOVED, `seed ${seed}: ${movedOld} old bundles moved when new cards arrived (limit ${MAX_MOVED})`);
  const stored = store.load().nodes;
  const after = [...bundleLayoutNodes(board), ...added.map(layoutNode)].map((n) => {
    const at = grown.at.get(n.id);
    return { ...n, x: at.x, y: at.y, tether: stored[n.id][3] };
  });
  assertSettled(after, groups, layout.away(), `seed ${seed} with three new cards`);
  // A card with no group that the person dropped inside a cloud may stay there, but only where it was dropped
  // (layout.release keeps it in place). Every other card with no group must be outside the clouds.
  const at = new Map(after.map((n) => [n.id, n]));
  const strays = floatingInClouds(after, groups, new Set(layout.away())).filter((id) => {
    const drop = insideDrops.get(id);
    return !(stored[id]?.[2] === true || (drop && Math.hypot(at.get(id).x - drop.x, at.get(id).y - drop.y) < 0.5));
  });
  assert.deepEqual(strays, [], `seed ${seed} with three new cards: a card with no group is inside a cloud`);

  // Then up to six bundles in tight rows each grow a PR as wide as 496 px, on a refresh. Bundles may move to make room;
  // at the end nothing overlaps (but a card with no group dropped in place), no two clouds cross, single-card ones too,
  // and no bundle's tether has changed.
  const spot = (id) => grown.at.get(id);
  const tight = board.bundles.filter((b) => b.prs.length && board.bundles.some((o) => o !== b
    && Math.abs(spot(o.id).y - spot(b.id).y) < 150 && Math.abs(spot(o.id).x - spot(b.id).x) < 320)).slice(0, 6);
  const extra = tight.map((b, k) => {
    const host = grownNodes.find((n) => n.id === b.prs[0]);
    return {
      id: `g${k}`, kind: 'pr', title: `grew ${k}`, url: `https://example.test/g${k}`, group: host.group, subgroup: host.subgroup, width: 496, height: 130,
    };
  });
  const more = new Map(tight.map((b, k) => [b.id, `g${k}`]));
  const bigBoard = {
    ...board,
    nodes: [...grownNodes, ...extra],
    bundles: grownBundles.map((b) => (more.has(b.id) ? { ...b, prs: [...b.prs, more.get(b.id)] } : b)),
  };
  const big = mount(env, storage, bigBoard);
  const bigStored = store.load().nodes;
  const grownAfter = bundleLayoutNodes(bigBoard).map((n) => {
    const at = big.at.get(n.id);
    return { ...n, x: at.x, y: at.y, tether: bigStored[n.id][3] };
  });
  assertSettled(grownAfter, groups, layout.away(), `seed ${seed} after ${tight.length} bundles grew`, { exempt: new Set(insideDrops.keys()) });
  const touched = new Set(tight.flatMap((b) => {
    const host = grownNodes.find((n) => n.id === b.prs[0]);
    return [host.group, `${host.group}/${host.subgroup}`];
  }));
  assert.deepEqual(crossingPairs(grownAfter, groups, new Set(layout.away()), 1).filter((p) => p.split('|').some((id) => touched.has(id))), [], `seed ${seed}: a cloud that grew crosses another`);
  for (const n of grownAfter) if (stored[n.id]) assert.equal(n.tether, stored[n.id][3], `seed ${seed}: ${n.id} changed its tether on a refresh`);
  const grownAt = new Map(grownAfter.map((n) => [n.id, n]));
  const grownStrays = floatingInClouds(grownAfter, groups, new Set(layout.away())).filter((id) => {
    const drop = insideDrops.get(id);
    return !(bigStored[id]?.[2] === true || (drop && Math.hypot(grownAt.get(id).x - drop.x, grownAt.get(id).y - drop.y) < 0.5));
  });
  assert.deepEqual(grownStrays, [], `seed ${seed} after three bundles grew: a card with no group is inside a cloud`);
  return stats;
}

export function runAndCheck(env, seeds) {
  const t0 = performance.now();
  const all = seeds.map((s) => runSeed(env, s));
  const total = performance.now() - t0;
  const moved = all.flatMap((s) => s.dragMoved);
  const avg = moved.reduce((a, b) => a + b, 0) / moved.length;
  const worst = Math.max(...moved);
  const within = moved.filter((m) => m <= SHARE_MOVED).length / moved.length;
  const placeMs = Math.max(...all.map((s) => s.placeMs));
  const dragMs = Math.max(...all.map((s) => s.dragMs));
  const dragErr = Math.max(...all.map((s) => s.dragErr));
  console.log(`sweep: ${seeds.length} seeds, ${moved.length} drags`);
  console.log(`sweep: other cards moved per drag, average ${avg.toFixed(2)}, worst ${worst} (limit ${MAX_MOVED}), ${(within * 100).toFixed(1)}% at ${SHARE_MOVED} or fewer`);
  console.log(`sweep: worst share of a card in a row after placing ${Math.max(...all.map((s) => s.rows))} (limit ${ROWS_MAX})`);
  console.log(`sweep: slowest placement call (layout only) ${placeMs.toFixed(1)} ms, slowest drag, layout only ${dragMs.toFixed(1)} ms, worst drop error ${dragErr.toFixed(3)} px`);
  console.log(`sweep: total ${(total / 1000).toFixed(1)} s`);
  assert.ok(worst <= MAX_MOVED, `a drag moved ${worst} other cards`);
  assert.ok(within >= SHARE_LIMIT, `only ${(within * 100).toFixed(1)}% of drags moved ${SHARE_MOVED} cards or fewer`);
  assert.ok(total < 30000, `the sweep took ${(total / 1000).toFixed(1)} s`); // was 15 s before cards with no group were moved out of clouds during a drag
}
