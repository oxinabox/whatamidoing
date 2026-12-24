// The card sweep, shared by the two sweep files so they run side by side. Each board is placed once, then every card is
// dragged in turn. Then the board is saved to the real store, shown again through the canvas, given three new cards and
// shown again. Each check is on what the person sees: cards that overlap, outlines that cross, groups with cards but no
// cloud, rows of cards, and how far the other cards move.
/* global console */
import assert from 'node:assert/strict';
import { createLayout, createPositionStore, GROUP_TETHER, NO_TETHER, savedOf, signatureOf } from '../../web/layout.js';
import {
  bundleLayoutNodes, bundleLinks, bundled, CARD_WIDTH, layoutNode, makeBoard, singles, subgroupOf, worstRows, ROWS_MAX,
} from './sweep-board.js';
import {
  assertFloatingPlaced, assertSettled, awayOfSaved, CALL_MS, cpuMs, drawnFaults, drawnOverlaps, memoryStorage, mount, newOverlaps, settle,
} from './sweep-helpers.js';
import { touchingNow } from './clashes.js';
import { CARDS_ALONE, CARDS_MOVED, coveredMates, dropMoves } from './drop-moves.js';

const DRAG = 250; // px each card is dragged, then dropped
const STEP = 10; // px per pointer move
const MOVED = 5; // px: a card that moved more than this counts as moved
const MAX_MOVED = CARDS_MOVED; // most other cards that may move during one drop, a whole cloud counted in full (drop-moves.js)
// most old bundles that may move when new cards arrive. The frame makes each bundle 14 px wider and 22 px taller, so more
// neighbours are pushed apart: 16 on seed 3 and 19 on seed 13 with the frame, at most 15 before it.
const MAX_MOVED_ON_NEW = 20;
const SHARE_MOVED = 8; // at least SHARE_LIMIT of the drags move no more than this many cards
// 98.5%, not 99%: on boards shaped like the real one (subgroups only in two groups, so bigger clusters) seeds 1 to 10
// measured 98.8%, with the dragging of before as much as with today's.
const SHARE_LIMIT = 0.985;
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

function runSeed(env, seed, width) {
  const board = bundled(makeBoard(seed, width));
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
    const before = new Map(nodes.map((m) => [m.id, { id: m.id, x: m.x, y: m.y, group: m.group, subgroup: m.subgroup, tether: m.tether }]));
    const sx = n.x, sy = n.y;
    const t0 = cpuMs();
    layout.hold(n);
    for (let s = 1; s <= DRAG / STEP; s++) {
      layout.move(n, sx + dx * STEP * s, sy + dy * STEP * s);
      stats.callMs = Math.max(stats.callMs, settle(layout));
    }
    const atRelease = new Map(nodes.map((m) => [m.id, { x: m.x, y: m.y }]));
    layout.release(n);
    stats.callMs = Math.max(stats.callMs, settle(layout));
    stats.dragMs = Math.max(stats.dragMs, cpuMs() - t0);
    const want = { x: sx + dx * DRAG, y: sy + dy * DRAG };
    const err = Math.hypot(n.x - want.x, n.y - want.y);
    stats.dragErr = Math.max(stats.dragErr, err);
    const check = dropMoves(before, nodes, groups, new Set(layout.away()), n, coveredMates(nodes, n, atRelease));
    stats.dragMoved.push(check.units);
    assert.ok(err <= 0.5, `seed ${seed}: ${n.id} is ${err.toFixed(2)} px from where it was dropped`);
    assertSettled(nodes, groups, layout.away(), `seed ${seed} after dropping ${n.id}`);
    assert.deepEqual(touchingNow(nodes, groups, new Set(layout.away())), [], `seed ${seed} after dropping ${n.id}: things touch`);
    assert.deepEqual(check.faults, [], `seed ${seed} after dropping ${n.id}: a cloud moved wrongly`);
    assert.ok(check.moved <= CARDS_MOVED, `seed ${seed}: dropping ${n.id} moved ${check.moved} other cards (limit ${CARDS_MOVED})`);
    assert.ok(check.alone <= CARDS_ALONE, `seed ${seed}: dropping ${n.id} pushed ${check.alone} cards on their own (limit ${CARDS_ALONE})`);
  });
  assert.ok(stats.callMs <= CALL_MS, `seed ${seed}: a layout call during a drag took ${stats.callMs.toFixed(1)} ms`);

  // Save to the real store, then show the board through the canvas: the same cards at the same places, nothing moves.
  const storage = memoryStorage();
  const store = createPositionStore(storage);
  store.save({ view: { x: 0, y: 0, k: 1 }, board: signatureOf(nodes), nodes: savedOf(nodes, new Set(layout.away())) }); // as the page saves a drop
  const reload = mount(env, storage, board);
  const same = (at) => nodes.every((n) => Math.abs(at.get(n.id).x - n.x) < 0.01 && Math.abs(at.get(n.id).y - n.y) < 0.01);
  assert.ok(same(reload.at), `seed ${seed}: a card moved on reload`);
  assert.ok(reload.longest <= CALL_MS, `seed ${seed}: a layout frame on reload took ${reload.longest.toFixed(1)} ms`);

  // Given three new cards: the old cards stay exactly where they were, and the new ones fit.
  const added = [
    { repo: 'acme/rocket', group: 'my-in-progress' }, { repo: 'acme/brand-new', group: 'could-review' }, { repo: 'acme/orbit', group: 'could-pick-up' },
  ].map((v, k) => ({
    id: `new${k}`, kind: 'pr', title: `new ${k}`, url: `https://example.test/new${k}`, group: v.group, subgroup: subgroupOf(v.group, v.repo, k), width, height: 130,
  }));
  const grownNodes = [...board.nodes, ...added];
  const grownBundles = [...board.bundles, ...singles(added)];
  const before3 = nodes.map((n) => ({ ...n }));
  const grown = mount(env, storage, { ...board, nodes: grownNodes, bundles: grownBundles });
  const movedOld = nodes.filter((n) => Math.abs(grown.at.get(n.id).x - n.x) >= 0.01 || Math.abs(grown.at.get(n.id).y - n.y) >= 0.01).length;
  assert.ok(movedOld <= MAX_MOVED_ON_NEW, `seed ${seed}: ${movedOld} old bundles moved when new cards arrived (limit ${MAX_MOVED_ON_NEW})`);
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
  // The six bundles with PRs whose nearest other bundle is nearest: the tightest rows there are.
  const near = (b) => Math.min(...board.bundles.filter((o) => o !== b).map((o) => Math.hypot(spot(o.id).x - spot(b.id).x, spot(o.id).y - spot(b.id).y)));
  const tight = board.bundles.filter((b) => b.prs.length).sort((p, q) => near(p) - near(q)).slice(0, 6);
  const three = board.bundles.filter((b) => b.prs.length).slice(0, 3);
  assert.equal(three.length, 3, `seed ${seed}: the board has three bundles with PRs to grow`);
  assert.ok(tight.length > 0, `seed ${seed}: the board has bundles in tight rows to grow`);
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

  // Then one-card bundles in a cloud with several subgroups grow into two columns, one refresh at a time: a PR goes in the
  // same subgroup beside its ticket, and the drawn outlines must be clear after each refresh.
  const groupOfNode = new Map(shown.nodes.map((n) => [n.id, n.group]));
  const subsOf = (gid) => new Set(shown.nodes.filter((n) => n.group === gid && n.subgroup != null).map((n) => n.subgroup));
  const lone = shown.bundles.filter((b) => b.tickets.length + b.prs.length === 1
    && subsOf(groupOfNode.get(b.tickets[0] ?? b.prs[0])).size >= 2);
  assert.ok(lone.length > 0, `seed ${seed}: a one-card bundle in a cloud with several subgroups to grow`);
  lone.slice(0, 3).forEach((b, k) => {
    const host = shown.nodes.find((n) => n.id === (b.tickets[0] ?? b.prs[0]));
    const ticketHost = b.tickets.length === 1; // the card that grows gets a card of the other kind beside it
    const kind = ticketHost ? 'pr' : 'ticket';
    // One, three and then five cards of the other kind, so the later two make tall two-column bundles.
    const beside = Array.from({ length: 2 * k + 1 }, (_, i) => ({
      id: `w${k}_${i}`, kind, title: `widened ${k}-${i}`, url: `https://example.test/w${k}_${i}`, group: host.group, subgroup: host.subgroup, width, height: kind === 'pr' ? 144 : 120,
    }));
    const ids = beside.map((c) => c.id);
    const grown = ticketHost ? { ...b, prs: ids } : { ...b, tickets: ids };
    shown = { ...shown, nodes: [...shown.nodes, ...beside], bundles: shown.bundles.map((x) => (x === b ? grown : x)) };
    const mountedW = mount(env, storage, shown);
    const storedW = store.load().nodes;
    const afterW = bundleLayoutNodes(shown).map((n) => {
      const at = mountedW.at.get(n.id);
      return { ...n, x: at.x, y: at.y, tether: storedW[n.id][3] };
    });
    assertSettled(afterW, groups, layout.away(), `seed ${seed} after ${b.id} grew into two columns`);
    assert.deepEqual([...drawnOverlaps(afterW, groups, new Set(layout.away()))], [], `seed ${seed} after ${b.id} grew into two columns: drawn outlines cross`);
    before = afterW;
  });

  // Then a refresh that moves three bundles to another group: each joins its new cloud, with no arm, and no overlap is new.
  const movers = shown.bundles.filter((b) => b.prs.length).slice(3, 6);
  assert.equal(movers.length, 3, `seed ${seed}: three bundles with PRs to move to another group`);
  const groupIdx = (b) => groups.findIndex((g) => g.id === shown.nodes.find((n) => n.id === (b.tickets[0] ?? b.prs[0])).group);
  const target = new Map(movers.map((b) => [b.id, groups[(groupIdx(b) + 1) % groups.length].id]));
  // The subgroup a bundle joins is one the board really has in its new group, as the server sends it; a group with none gets none.
  const subOf = (g) => shown.nodes.find((n) => n.group === g && n.subgroup != null)?.subgroup ?? null;
  const toHome = new Map(movers.flatMap((b) => {
    const home = { group: target.get(b.id), subgroup: subOf(target.get(b.id)) };
    return [...b.tickets, ...b.prs].map((id) => [id, home]);
  }));
  shown = { ...shown, nodes: shown.nodes.map((n) => (toHome.has(n.id) ? { ...n, ...toHome.get(n.id) } : n)) };
  const movedAt = mount(env, storage, shown);
  const storedM = store.load().nodes;
  const afterM = bundleLayoutNodes(shown).map((n) => {
    const at = movedAt.at.get(n.id);
    return { ...n, x: at.x, y: at.y, tether: storedM[n.id][3] };
  });
  assertSettled(afterM, groups, layout.away(), `seed ${seed} after three bundles changed group`);
  assert.deepEqual(newOverlaps(before, afterM, groups, new Set(layout.away()), new Set(layout.away())), [], `seed ${seed} after three bundles changed group: an overlap the refresh made`);
  const faultsM = [...drawnFaults(afterM, groups, layout.away()).keys()];
  for (const b of movers) {
    const was = before.find((n) => n.id === b.id), now = afterM.find((n) => n.id === b.id);
    const sub = subOf(target.get(b.id));
    assert.equal(storedM[b.id][4], `${target.get(b.id)}/${sub ?? ''}`, `seed ${seed}: ${b.id} is saved in its new subgroup`);
    assert.ok(Math.hypot(now.x - was.x, now.y - was.y) > MOVED, `seed ${seed}: ${b.id} did not move to its new cloud`);
    assert.equal(now.tether, NO_TETHER, `seed ${seed}: ${b.id} has an arm`);
    assert.deepEqual(faultsM.filter((f) => f.startsWith(`${b.id} `) && f.includes('is neither inside its cloud')), [], `seed ${seed}: ${b.id} is not in its new cloud`);
    assert.deepEqual(faultsM.filter((f) => f.startsWith(`${b.id} `) && f.includes('is drawn inside')), [], `seed ${seed}: ${b.id} is drawn inside another subgroup`);
  }
  before = afterM;

  // Then a refresh that takes bundles away: two more with PRs, and every bundle of the smallest group, its main cloud too. Each pick must find something. What is left is settled, and no overlap is new.
  const groupOf = new Map(shown.nodes.map((n) => [n.id, n.group]));
  const groupOfBundle = (b) => groupOf.get(b.tickets[0] ?? b.prs[0]);
  const two = shown.bundles.filter((b) => b.prs.length && !three.includes(b)).slice(0, 2);
  const byGroup = groups.map((g) => shown.bundles.filter((b) => groupOfBundle(b) === g.id)).filter((l) => l.length > 0);
  const emptied = byGroup.reduce((a, b) => (b.length < a.length ? b : a)); // the smallest group goes whole, tickets-only bundles too
  assert.equal(two.length, 2, `seed ${seed}: two more bundles with PRs to take away`);
  assert.ok(emptied.length > 0, `seed ${seed}: a group with bundles to take away`);
  const gone = new Set([...two, ...emptied].map((b) => b.id));
  const bundles = shown.bundles.filter((b) => !gone.has(b.id));
  const kept = new Set(bundles.flatMap((b) => [...b.tickets, ...b.prs]));
  const left = {
    ...shown, bundles, nodes: shown.nodes.filter((n) => kept.has(n.id)), links: shown.links.filter((l) => kept.has(l.source) && kept.has(l.target)),
  };
  const awayBefore = new Set(awayOfSaved(store.load().nodes));
  const mountedL = mount(env, storage, left);
  const storedL = store.load();
  const afterL = bundleLayoutNodes(left).map((n) => {
    const at = mountedL.at.get(n.id);
    return { ...n, x: at.x, y: at.y, tether: storedL.nodes[n.id][3] };
  });
  assert.equal(afterL.length, before.length - gone.size, `seed ${seed}: the bundles that went are gone`);
  const group = groupOfBundle(emptied[0]);
  const groupById = new Map(shown.bundles.map((b) => [b.id, groupOfBundle(b)]));
  assert.deepEqual([...mountedL.at.keys()].filter((id) => groupById.get(id) === group), [], `seed ${seed}: ${group} still has bundles on the board`);
  assert.deepEqual(mountedL.blobs.filter((b) => b.group === group && b.rects.length).map((b) => b.id), [], `seed ${seed}: ${group} still has a cloud`);
  assertSettled(afterL, groups, awayOfSaved(storedL.nodes), `seed ${seed} after bundles went`);
  assert.deepEqual(newOverlaps(before, afterL, groups, awayBefore, new Set(awayOfSaved(storedL.nodes))), [], `seed ${seed} after bundles went: an overlap the refresh made`);
  // Reopened from the saved state, the same board moves nothing.
  const reopened = mount(env, storage, left);
  for (const n of afterL) {
    const at = reopened.at.get(n.id);
    assert.ok(Math.abs(at.x - n.x) < 0.01 && Math.abs(at.y - n.y) < 0.01, `seed ${seed}: ${n.id} moved when the page was reopened after bundles went`);
  }
  // The one tether change a removal may make: a group that loses every bundle of its main cloud gets one tethered bundle
  // back into it. Worked out from the state before the removal. A new arm, or any other change, fails.
  const mainBefore = (g) => before.filter((m) => m.group === g && m.tether === NO_TETHER && !(m.subgroup != null && awayBefore.has(`${m.group}/${m.subgroup}`)));
  const cameBack = new Set();
  for (const n of afterL) {
    const was = before.find((m) => m.id === n.id).tether;
    if (n.tether === was) continue;
    const main = mainBefore(n.group);
    assert.ok(was === GROUP_TETHER && n.tether === NO_TETHER && main.length > 0 && main.every((m) => gone.has(m.id)) && !cameBack.has(n.group),
      `seed ${seed}: ${n.id} changed its tether on a removal`);
    cameBack.add(n.group);
  }
  return stats;
}

export function runAndCheck(env, seeds, width = CARD_WIDTH) {
  const t0 = cpuMs();
  const all = seeds.map((s) => runSeed(env, s, width));
  const total = cpuMs() - t0;
  const moved = all.flatMap((s) => s.dragMoved);
  const avg = moved.reduce((a, b) => a + b, 0) / moved.length;
  const worst = Math.max(...moved);
  const within = moved.filter((m) => m <= SHARE_MOVED).length / moved.length;
  const placeMs = Math.max(...all.map((s) => s.placeMs));
  const dragMs = Math.max(...all.map((s) => s.dragMs));
  const dragErr = Math.max(...all.map((s) => s.dragErr));
  console.log(`sweep: ${seeds.length} seeds, ${moved.length} drags`);
  console.log(`sweep: units moved per drag (a whole cloud is one), average ${avg.toFixed(2)}, worst ${worst} (limit ${MAX_MOVED}), ${(within * 100).toFixed(1)}% at ${SHARE_MOVED} or fewer`);
  console.log(`sweep: worst share of a card in a row after placing ${Math.max(...all.map((s) => s.rows))} (limit ${ROWS_MAX})`);
  console.log(`sweep: slowest placement call (layout only) ${placeMs.toFixed(1)} ms, slowest drag, layout only ${dragMs.toFixed(1)} ms, worst drop error ${dragErr.toFixed(3)} px`);
  console.log(`sweep: total ${(total / 1000).toFixed(1)} s`);
  assert.ok(worst <= MAX_MOVED, `a drag moved ${worst} units`);
  assert.ok(within >= SHARE_LIMIT, `only ${(within * 100).toFixed(1)}% of drags moved ${SHARE_MOVED} cards or fewer`);
  assert.ok(total < 30000, `the sweep took ${(total / 1000).toFixed(1)} s`); // was 15 s before cards with no group were moved out of clouds during a drag
}
