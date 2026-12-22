// The cloud sweep: 20 made-up boards. Every outline drawn on a board (a group's body, a subgroup's cloud) is dragged 400 px
// by its cloud, one after another, with the pointer running ahead of the layout. The drag's targets come from what is
// drawn, and every check reads what is drawn too. After each move the held cloud is at the pointer. After each drop it
// stays where it was put, the rest settles, and what is drawn is checked again.
/* global console, performance */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blobsFor, createLayout, createPositionStore, crossingPairs, savedOf } from '../../web/layout.js';
import { installDom } from './fake-dom.js';
import { layoutNode, makeBoard } from './sweep-board.js';
import {
  assertDrawn, assertFloatingPlaced, assertSettled, CALL_MS, LAYOUT_MS, memoryStorage, mount, settle,
} from './sweep-helpers.js';

const env = installDom();
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const DRAG_CLOUD = 400; // px each outline is dragged, then dropped
const STEP = 20; // px per pointer move
const MOVES_PER_CALL = 4; // pointer moves between two turns of the layout: the pointer runs ahead of the calculation
const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const MAX_FAILED = 0.05; // at most this share of drops may end unsettled, or not where they were dropped
const MAX_TOUCHING = 0.01; // at most this share of drops may leave two clouds touching

// The cards a drawn outline holds: the ones whose centres are on its rects.
const cardsOf = (nodes, blob) => nodes.filter((n) => blob.rects.some((r) => Math.abs(r.x + r.width / 2 - n.x) < 0.5
  && Math.abs(r.y + r.height / 2 - n.y) < 0.5));

// What the drawn picture is, for a reload to be compared with: each outline's id, parent and rects.
const pictureOf = (blobs) => blobs.map((b) => ({ id: b.id, parent: b.parent, rects: b.rects.map((r) => [r.x, r.y, r.width, r.height]) }));

test('20 seeded boards: every drawn outline dragged 400 px by its cloud, and what is drawn checked after each drop', () => {
  let drops = 0, failed = 0, touching = 0, longest = 0;
  const failures = [];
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
      const start = new Map(members.map((n) => [n, { x: n.x, y: n.y }]));
      const [dx, dy] = DIRS[k % DIRS.length];
      layout.holdBlob(id);
      for (let s = 1; s <= DRAG_CLOUD / STEP; s++) {
        layout.moveBlob(dx * STEP * s, dy * STEP * s);
        for (const n of members) {
          const at = start.get(n);
          assert.ok(Math.abs(n.x - (at.x + dx * STEP * s)) < 1e-6 && Math.abs(n.y - (at.y + dy * STEP * s)) < 1e-6,
            `seed ${seed}: ${n.id} is not at the pointer straight after a move, while dragging ${id}`);
        }
        if (s % MOVES_PER_CALL === 0) {
          const t0 = performance.now();
          layout.step(LAYOUT_MS);
          longest = Math.max(longest, performance.now() - t0);
        }
      }
      layout.releaseBlob();
      const dropped = members.map((n) => ({ n, x: n.x, y: n.y }));
      longest = Math.max(longest, settle(layout));
      for (const { n, x, y } of dropped) {
        assert.ok(Math.abs(n.x - x) < 1e-6 && Math.abs(n.y - y) < 1e-6, `seed ${seed}: ${n.id} moved after its drop, while dragging ${id}`);
      }
      drops += 1;
      const label = `seed ${seed} after dragging ${id}`;
      try {
        assertSettled(nodes, groups, layout.away(), label);
        assertDrawn(nodes, groups, layout.away(), label);
        assertFloatingPlaced(nodes, groups, layout.away(), label);
      } catch (e) {
        failed += 1;
        failures.push(e.message.split('\n')[0]);
      }
      if (crossingPairs(nodes, groups, new Set(layout.away())).length) touching += 1;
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
    longest = Math.max(longest, shown.longest);
  }
  const share = failed / drops;
  console.log(`cloud sweep: ${drops} drops, ${failed} unsettled or not where dropped, ${touching} touching; slowest call ${longest.toFixed(1)} ms`);
  assert.ok(drops >= 100, `only ${drops} cloud drops ran`);
  assert.ok(share <= MAX_FAILED, `${failed} of ${drops} drops ended unsettled or not where dropped: ${failures.slice(0, 5).join('; ')}`);
  assert.ok(touching / drops <= MAX_TOUCHING, `${touching} of ${drops} drops left two clouds touching`);
  assert.ok(longest <= CALL_MS, `a layout call took ${longest.toFixed(1)} ms`);
});
