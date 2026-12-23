// The cloud sweep: 38 made-up boards. Every outline drawn on a board (a group's body, a subgroup's cloud) is dragged 400 px
// by its cloud, one after another, with the pointer running ahead of the layout. The drag's targets come from what is
// drawn, and every check reads what is drawn too. After each move the held cloud is at the pointer. After each drop it
// is where the drag started plus how far it went, and what is drawn is checked again. Nothing touches that did not before
// the drag, one-card clouds included, and what moved touches nothing.
/* global console, performance */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blobsFor, createLayout, createPositionStore, piecesOf, savedOf } from '../../web/layout.js';
import { installDom } from './fake-dom.js';
import { cloudlessGroups, layoutNode, makeBoard, mulberry32 } from './sweep-board.js';
import {
  assertDrawn, assertFloatingPlaced, CALL_MS, cardsOf, drawnFaults, faultsOf, LAYOUT_MS, memoryStorage, mount, settle,
  touchingPairs,
} from './sweep-helpers.js';

const env = installDom();
const SEEDS = Array.from({ length: 38 }, (_, i) => i + 1); // about 360 drops
const DRAG_CLOUD = 400; // px each outline is dragged, then dropped
const STEP = 20; // px per pointer move
const MOVES_PER_CALL = 4; // pointer moves between two turns of the layout: the pointer runs ahead of the calculation
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const MAX_FAILED = 0.05; // at most this share of drops may fail one of the other checks of what is drawn
const CALL_P95_MS = 8; // 95 in 100 layout calls, the release included, take less than this

// What the drawn picture is, for a reload to be compared with: each outline's id, parent, rects and arms.
const rectList = (rects) => rects.map((r) => [r.x, r.y, r.width, r.height]);
const pictureOf = (blobs) => blobs.map((b) => ({ id: b.id, parent: b.parent, rects: rectList(b.rects), arms: rectList(b.tethers) }));

test('38 seeded boards: every drawn outline dragged 400 px by its cloud, and what is drawn checked after each drop', () => {
  let drops = 0, failed = 0, touching = 0, stale = 0, missed = 0, pieces = 0, longestMount = 0;
  const calls = [], failures = [], shifts = [];
  const timed = (call) => {
    const t0 = performance.now();
    call();
    calls.push(performance.now() - t0);
  };
  for (const seed of SEEDS) {
    const board = makeBoard(seed);
    const groups = board.groups;
    const nodes = board.nodes.map(layoutNode);
    const layout = createLayout({ reduced: true });
    layout.setGraph(nodes, board.links, groups);
    layout.placeAll(nodes);
    settle(layout);
    assertDrawn(nodes, groups, layout.away(), `seed ${seed} placed`);

    const targets = blobsFor(nodes, groups, new Set(layout.away())).filter((b) => b.rects.length).map((b) => b.id);
    targets.forEach((id, k) => {
      const shown = blobsFor(nodes, groups, new Set(layout.away())).find((b) => b.id === id);
      if (!shown) return; // an earlier drop has taken this outline away
      const members = cardsOf(nodes, shown);
      const start = new Map(nodes.map((n) => [n, { x: n.x, y: n.y }]));
      // What is not held, piece by piece. Inside the held cloud's own body, each subgroup and loose card is its own.
      const others = piecesOf(nodes, groups, new Set(layout.away())).flatMap((p) => {
        const rest = p.bundles.filter((n) => !members.includes(n));
        return rest.length === p.bundles.length ? [rest] : Object.values(Object.groupBy(rest, (n) => n.subgroup ?? n.id));
      });
      pieces = Math.max(pieces, others.length + 1);
      const [dx, dy] = DIRS[k % DIRS.length];
      const want = members.map((n) => ({ n, x: start.get(n).x + dx * DRAG_CLOUD, y: start.get(n).y + dy * DRAG_CLOUD }));
      const touched = touchingPairs(nodes, groups, layout.away());
      const drawn = drawnFaults(nodes, groups, layout.away());
      timed(() => layout.holdBlob(id));
      for (let s = 1; s <= DRAG_CLOUD / STEP; s++) {
        layout.moveBlob(dx * STEP * s, dy * STEP * s);
        for (const n of members) {
          const at = start.get(n);
          assert.ok(Math.abs(n.x - (at.x + dx * STEP * s)) < 1e-6 && Math.abs(n.y - (at.y + dy * STEP * s)) < 1e-6,
            `seed ${seed}: ${n.id} is not at the pointer straight after a move, while dragging ${id}`);
        }
        // Every other drop is released before the last frame, so the release itself has to work the places out.
        if (s % MOVES_PER_CALL === 0 && (s < DRAG_CLOUD / STEP || k % 2)) timed(() => layout.step(LAYOUT_MS));
      }
      timed(() => layout.releaseBlob());
      settle(layout);
      drops += 1;
      if (want.some(({ n, x, y }) => Math.abs(n.x - x) > 1e-6 || Math.abs(n.y - y) > 1e-6)) missed += 1;
      for (const cards of others) {
        const by = Math.max(0, ...cards.map((n) => Math.hypot(n.x - start.get(n).x, n.y - start.get(n).y)));
        if (by > 0.5) shifts.push(by);
      }
      const away = layout.away();
      const label = `seed ${seed} after dragging ${id}`;
      const now = touchingPairs(nodes, groups, away);
      const faults = faultsOf(touched, now, start);
      stale += now.size - faults.length;
      if (faults.length) {
        touching += 1;
        failures.push(`${label}: ${faults.join(', ')} touch`);
      }
      try {
        assert.deepEqual(cloudlessGroups(nodes, groups, new Set(away)), [], `${label}: a group with cards has no cloud`);
        assert.deepEqual(nodes.filter((n) => n.group == null && n.tether !== 0), [], `${label}: a card with no group is tethered`);
        assert.deepEqual(faultsOf(drawn, drawnFaults(nodes, groups, away), start), [], `${label}: drawn wrongly`);
        assertFloatingPlaced(nodes, groups, away, label);
      } catch (e) {
        failed += 1;
        failures.push(e.message.split('\n')[0]);
      }
    });

    // Saved, then shown again through the canvas: the same places, tethers, away subgroups and drawn picture.
    const before = pictureOf(blobsFor(nodes, groups, new Set(layout.away())));
    const storage = memoryStorage();
    createPositionStore(storage).save({ view: { x: 0, y: 0, k: 1 }, nodes: savedOf(nodes), away: layout.away() });
    const shown = mount(env, storage, board);
    for (const n of nodes) {
      const at = shown.at.get(n.id);
      assert.ok(Math.abs(at.x - n.x) < 0.01 && Math.abs(at.y - n.y) < 0.01, `seed ${seed}: ${n.id} moved on reload`);
    }
    assert.deepEqual(pictureOf(shown.blobs), before, `seed ${seed}: the drawn picture changed on reload`);
    longestMount = Math.max(longestMount, shown.longest);
  }
  calls.sort((a, b) => a - b);
  const p95 = calls[Math.floor(calls.length * 0.95)], longest = Math.max(calls.at(-1), longestMount);
  const mean = shifts.reduce((a, b) => a + b, 0) / shifts.length, worst = Math.max(...shifts);
  console.log(`cloud sweep: ${drops} drops, ${touching} touching, ${missed} not where dropped, ${failed} failing a check of what is drawn`);
  console.log(`cloud sweep: ${stale} old touching pairs left as they were (counted after each drop)`);
  console.log(`cloud sweep: up to ${pieces} pieces; ${shifts.length} other pieces moved, average ${mean.toFixed(0)} px, worst ${worst.toFixed(0)} px, ${(shifts.length / drops).toFixed(1)} a drop`);
  console.log(`cloud sweep: ${calls.length} layout calls, 95% under ${p95.toFixed(1)} ms, slowest ${longest.toFixed(1)} ms`);
  assert.ok(drops >= 100, `only ${drops} cloud drops ran`);
  assert.equal(touching, 0, `${touching} of ${drops} drops left clouds or cards touching: ${failures.slice(0, 5).join('; ')}`);
  assert.equal(missed, 0, `${missed} of ${drops} drops did not end where they were dropped`);
  assert.ok(failed / drops <= MAX_FAILED, `${failed} of ${drops} drops failed: ${failures.slice(0, 5).join('; ')}`);
  assert.ok(p95 < CALL_P95_MS, `95% of layout calls took up to ${p95.toFixed(1)} ms`);
  assert.ok(longest <= CALL_MS, `a layout call took ${longest.toFixed(1)} ms`);
});

test('a large board, 100 cards in 30 subgroups and 6 groups: a drop before the last frame stays under the ceiling', () => {
  const rand = mulberry32(1);
  const groups = Array.from({ length: 6 }, (_, g) => ({ id: `g${g}`, title: `g${g}` }));
  const nodes = Array.from({ length: 100 }, (_, i) => layoutNode({
    id: `c${i}`, group: `g${(i % 30) % 6}`, subgroup: `acme/r${i % 30}`, width: 240, height: 100 + Math.floor(rand() * 91),
  }));
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups);
  layout.placeAll(nodes);
  settle(layout);
  let longest = 0;
  const ids = blobsFor(nodes, groups).map((b) => b.id);
  assert.equal(ids.length, 36);
  ids.forEach((id, k) => {
    const [dx, dy] = DIRS[k % DIRS.length];
    layout.holdBlob(id);
    layout.moveBlob(dx * DRAG_CLOUD, dy * DRAG_CLOUD);
    const t0 = performance.now();
    layout.releaseBlob();
    longest = Math.max(longest, performance.now() - t0);
    settle(layout);
  });
  console.log(`large board: ${ids.length} drops, slowest release ${longest.toFixed(1)} ms`);
  assert.ok(longest <= CALL_MS, `a release took ${longest.toFixed(1)} ms`);
});
