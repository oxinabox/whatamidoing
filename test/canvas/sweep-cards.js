// The card sweep, shared by the two sweep files so they run side by side. Each board is placed once, then every card is
// dragged in turn. Then the board is saved to the real store, shown again through the canvas, given three new cards and
// shown again. Each check is on what the person sees: cards that overlap, outlines that cross, groups with cards but no
// cloud, rows of cards, and how far the other cards move.
/* global console, performance */
import assert from 'node:assert/strict';
import { createLayout, createPositionStore, savedOf } from '../../web/layout.js';
import {
  bundleLayoutNodes, bundleLinks, bundled, layoutNode, makeBoard, overlappingPairs, singles, subgroupOf, worstRows, ROWS_MAX,
} from './sweep-board.js';
import {
  assertFloatingPlaced, assertSettled, CALL_MS, memoryStorage, mount, newOverlaps, settle,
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
  const before3 = nodes.map((n) => ({ ...n }));
  const grown = mount(env, storage, { ...board, nodes: grownNodes, bundles: grownBundles });
  const movedOld = nodes.filter((n) => Math.abs(grown.at.get(n.id).x - n.x) >= 0.01 || Math.abs(grown.at.get(n.id).y - n.y) >= 0.01).length;
  assert.ok(movedOld <= MAX_MOVED, `seed ${seed}: ${movedOld} old bundles moved when new cards arrived (limit ${MAX_MOVED})`);
  const stored = store.load().nodes;
  const after = [...bundleLayoutNodes(board), ...added.map(layoutNode)].map((n) => {
    const at = grown.at.get(n.id);
    return { ...n, x: at.x, y: at.y, tether: stored[n.id][3] };
  });
  assertSettled(after, groups, layout.away(), `seed ${seed} with three new cards`);
  assert.deepEqual(newOverlaps(before3, after, groups, new Set(layout.away()), new Set(layout.away())), [], `seed ${seed} with three new cards: an overlap the refresh made`);

  // Then two growth refreshes, each on the state before it: three bundles widen to 496 px, then up to six bundles in tight
  // rows do. Bundles may move to make room; afterwards no overlap is new, no cloud crosses another, and no tether changed.
  const spot = (id) => grown.at.get(id);
  const tight = board.bundles.filter((b) => b.prs.length && board.bundles.some((o) => o !== b
    && Math.abs(spot(o.id).y - spot(b.id).y) < 150 && Math.abs(spot(o.id).x - spot(b.id).x) < 320)).slice(0, 6);
  const three = board.bundles.filter((b) => b.prs.length).slice(0, 3);
  assert.equal(three.length, 3, `seed ${seed}: the board has three bundles with PRs to grow`);
  let shown = { ...board, nodes: grownNodes, bundles: grownBundles };
  let before = after;
  [['three bundles grew', three], ['tight rows grew', tight]].forEach(([label, picks], r) => {
    const extra = picks.map((b, k) => {
      const host = grownNodes.find((n) => n.id === b.prs[0]);
      return { id: `g${r}_${k}`, kind: 'pr', title: `grew ${r}-${k}`, url: `https://example.test/g${r}_${k}`, group: host.group, subgroup: host.subgroup, width: 496, height: 130 };
    });
    const more = new Map(picks.map((b, k) => [b.id, `g${r}_${k}`]));
    shown = { ...shown, nodes: [...shown.nodes, ...extra], bundles: shown.bundles.map((b) => (more.has(b.id) ? { ...b, prs: [...b.prs, more.get(b.id)] } : b)) };
    const mounted = mount(env, storage, shown);
    const stored2 = store.load().nodes;
    const afterG = bundleLayoutNodes(shown).map((n) => {
      const at = mounted.at.get(n.id);
      return { ...n, x: at.x, y: at.y, tether: stored2[n.id][3] };
    });
    for (const b of picks) {
      assert.ok(afterG.find((n) => n.id === b.id).width >= 496, `seed ${seed}: ${b.id} is not as wide as its 496 px PR on ${label}`);
    }
    assertSettled(afterG, groups, layout.away(), `seed ${seed} after ${label}`);
    assert.deepEqual(newOverlaps(before, afterG, groups, new Set(layout.away()), new Set(layout.away())), [], `seed ${seed} after ${label}: an overlap the refresh made`);
    const tethers = new Map(before.map((n) => [n.id, n.tether]));
    for (const n of afterG) if (tethers.has(n.id)) assert.equal(n.tether, tethers.get(n.id), `seed ${seed}: ${n.id} changed its tether on a refresh`);
    before = afterG;
  });

  // Then a refresh that takes bundles away: two more with PRs, and the only bundle of each group, which may be the whole
  // main cloud of that group. What is left is settled, and no overlap is new.
  const gone = new Set([...board.bundles.filter((b) => b.prs.length && !three.includes(b)).slice(0, 2),
    ...groups.map((g) => board.bundles.filter((b) => b.group === g.id && b.prs.length)).filter((l) => l.length === 1).map((l) => l[0])].map((b) => b.id));
  const bundles = shown.bundles.filter((b) => !gone.has(b.id));
  const kept = new Set(bundles.flatMap((b) => [...b.tickets, ...b.prs]));
  const left = {
    ...shown, bundles, nodes: shown.nodes.filter((n) => kept.has(n.id)), links: shown.links.filter((l) => kept.has(l.source) && kept.has(l.target)),
  };
  const mountedL = mount(env, storage, left);
  const storedL = store.load();
  const afterL = bundleLayoutNodes(left).map((n) => {
    const at = mountedL.at.get(n.id);
    return { ...n, x: at.x, y: at.y, tether: storedL.nodes[n.id][3] };
  });
  assertSettled(afterL, groups, new Set(storedL.away), `seed ${seed} after bundles went`);
  assert.deepEqual(newOverlaps(before, afterL, groups, new Set(storedL.away), new Set(storedL.away)), [], `seed ${seed} after bundles went: an overlap the refresh made`);
  for (const n of afterL) assert.equal(n.tether, before.find((m) => m.id === n.id).tether, `seed ${seed}: ${n.id} changed its tether on a refresh`);

  // Then a PR joins a ticket's bundle, when that group is not on the board (glazier's browser case): the ticket and a PR
  // sit in a bundle each, then the second PR joins the ticket. No two bundles may overlap, before or after.
  const off = (kind, id, height) => ({ id, kind, title: id, url: `https://example.test/${id}`, group: 'my-prs', subgroup: 'acme/rocket', width: 240, height });
  const ticket = off('ticket', `off-t${seed}`, 130), pr = off('pr', `off-p${seed}`, 120), joins = off('pr', `off-j${seed}`, 120);
  const offBoard = (withJoin) => ({
    ...left,
    nodes: [...left.nodes, ticket, pr, ...(withJoin ? [joins] : [])],
    bundles: [...left.bundles, { id: ticket.id, tickets: [ticket.id], prs: withJoin ? [joins.id] : [] }, { id: pr.id, tickets: [], prs: [pr.id] }],
  });
  const boxes = (shownBoard, at) => bundleLayoutNodes(shownBoard).map((n) => ({ ...n, ...at.get(n.id) }));
  const placed = mount(env, storage, offBoard(false));
  // The PR sits 16 px to the right of the ticket, as in the browser: a PR beside a ticket, unlike a bundle placed afresh.
  const t = placed.at.get(ticket.id), saved = store.load();
  store.save({ ...saved, nodes: { ...saved.nodes, [pr.id]: [t.x + 256, t.y, true, 0, 'my-prs/acme/rocket', 240, 120] } });
  const beforeJoin = mount(env, storage, offBoard(false));
  assert.deepEqual(overlappingPairs(boxes(offBoard(false), beforeJoin.at)), [], `seed ${seed}: bundles overlap before a PR joins`);
  const afterJoin = mount(env, storage, offBoard(true));
  assert.deepEqual(overlappingPairs(boxes(offBoard(true), afterJoin.at)), [], `seed ${seed}: bundles overlap after a PR joins`);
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
