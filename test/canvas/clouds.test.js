// The cloud model, one case at a time: what a drag moves, what a drop keeps, what is drawn afterwards, and what a
// reload brings back. The checks read what is drawn (assertDrawn), not the rule that makes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOB_GAP, blobsFor, createLayout, GROUP_TETHER, NO_TETHER, placeNew, savedOf, separation, solidOf } from '../../web/layout.js';
import { SUB_PAD } from '../../web/blobs.js';
import { drawnGap, realOutlines } from './outlines.js';
import { mulberry32, overlappingPairs, rectOfNode } from './sweep-board.js';
import { assertDrawn, assertFloatingPlaced, assertSettled, drawnFaults, faultsOf, settle, touchingPairs } from './sweep-helpers.js';

const W = 200, H = 110;
const card = (id, group, x, y, extra = {}) => ({
  id, group, subgroup: null, width: W, height: H, x, y, pinned: false, tether: NO_TETHER, ...extra,
});
const inSub = (id, group, subgroup, x, y) => card(id, group, x, y, { subgroup });
const groups = (...ids) => ids.map((id) => ({ id, title: id }));
const byId = (nodes, id) => nodes.find((n) => n.id === id);
const where = (nodes) => Object.fromEntries(nodes.map((n) => [n.id, [n.x, n.y, n.tether]]));

// Drags a cloud (blob id) by (dx, dy) in steps, settles it, drops it and settles again.
function dragCloud(layout, id, dx, dy, steps = 20) {
  layout.holdBlob(id);
  for (let s = 1; s <= steps; s++) {
    layout.moveBlob((dx * s) / steps, (dy * s) / steps);
    settle(layout);
  }
  layout.releaseBlob();
  settle(layout);
}
// Drags one card to (x, y) and drops it.
function dragCard(layout, n, x, y) {
  layout.hold(n);
  layout.move(n, x, y);
  settle(layout);
  layout.release(n);
  settle(layout);
}

test('a group\'s body dragged far away moves exactly with the pointer, and nothing else moves by even 1 px', () => {
  const nodes = [card('a1', 'A', 0, 0), card('a2', 'A', 260, 0), card('b1', 'B', 900, 0), card('b2', 'B', 1160, 0), card('f', null, 450, -400)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('A', 'B'));
  const before = where(nodes);
  dragCloud(layout, 'A', -2000, 0);
  assert.equal(byId(nodes, 'a1').x, -2000, 'the body follows the pointer exactly');
  assert.equal(byId(nodes, 'a2').x, -1740);
  for (const id of ['b1', 'b2', 'f']) {
    const [x, y] = before[id];
    assert.deepEqual([byId(nodes, id).x, byId(nodes, id).y], [x, y], `${id} did not move`);
  }
});

test('a cloud that grows over a card with no group pushes it out, the shortest way, during the drag', () => {
  const nodes = [card('a1', 'A', 0, 0), card('a2', 'A', 260, 0), card('f', null, 130, 200)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('A'));
  dragCloud(layout, 'A', 0, 150);
  assert.equal(byId(nodes, 'a1').y, 150, 'the body is where the pointer put it');
  const label = 'after the drop';
  assertSettled(nodes, groups('A'), layout.away(), label);
  assertFloatingPlaced(nodes, groups('A'), layout.away(), label);
});

test('a subgroup dragged far from its group is away: its own cloud, one arm to the body; a card dragged out, a card added, the body\'s cards removed, and a reload each keep what is drawn right', () => {
  // Subgroup S is away from group P's body: its cards s1, s2 sit apart, and it hangs on the body by one arm.
  let nodes = [
    card('p1', 'P', 0, 0), card('p2', 'P', 260, 0), card('p3', 'P', 0, 200),
    inSub('s1', 'P', 'S', 800, 0), inSub('s2', 'P', 'S', 1060, 0),
  ];
  const layout = createLayout({ reduced: true, away: ['P/S'] });
  layout.setGraph(nodes, [], groups('P'));
  settle(layout);
  const step = (what) => {
    assertDrawn(nodes, groups('P'), layout.away(), what);
    assertSettled(nodes, groups('P'), layout.away(), what);
  };
  step('after the subgroup is set away');
  assert.ok(blobsFor(nodes, groups('P'), new Set(layout.away())).some((b) => b.id === 'P/S' && b.parent === 'P'), 'S has its own cloud');

  dragCloud(layout, 'P/S', 0, 300);
  assert.equal(byId(nodes, 's1').y, 300, 'the subgroup moved with the pointer');
  step('after the subgroup is dragged');
  assert.deepEqual(layout.away(), ['P/S'], 'still away');

  dragCard(layout, byId(nodes, 's1'), 800, -800);
  assert.equal(byId(nodes, 's1').tether, GROUP_TETHER, 's1 is dropped away from S and hangs on an arm');
  step('after a card is dragged out of S');

  const s3 = inSub('s3', 'P', 'S', 0, 0);
  s3.tether = NO_TETHER;
  const at = placeNew(s3, nodes, groups('P'), [], new Set(layout.away()));
  Object.assign(s3, { x: at.x, y: at.y, tether: at.tether });
  nodes = [...nodes, s3];
  layout.setGraph(nodes, [], groups('P'));
  settle(layout);
  step('after a card is added to S');
  const reload = () => {
    const saved = savedOf(nodes);
    const restored = nodes.map((n) => ({ ...n, x: saved[n.id][0], y: saved[n.id][1], tether: saved[n.id][3] }));
    const again = createLayout({ reduced: true, away: layout.away() });
    again.setGraph(restored, [], groups('P'));
    assert.deepEqual(blobsFor(restored, groups('P'), new Set(again.away())), blobsFor(nodes, groups('P'), new Set(layout.away())),
      'the drawn picture is the same after a reload');
  };
  assert.deepEqual(layout.away(), ['P/S'], 'S is away when the board is reloaded');
  reload();

  nodes = nodes.filter((n) => !['p1', 'p2', 'p3'].includes(n.id));
  layout.setGraph(nodes, [], groups('P'));
  settle(layout);
  step('after the body\'s cards are removed');
  assert.deepEqual(layout.away(), [], 'with no body left, S is the body again');
  reload();
});

test('a cancelled cloud drag puts every card back where it began, and changes no away subgroup', () => {
  const nodes = [card('a1', 'A', 0, 0), inSub('a2', 'A', 'S', 900, 0)];
  const layout = createLayout({ reduced: true, away: ['A/S'] });
  layout.setGraph(nodes, [], groups('A'));
  const before = where(nodes);
  layout.holdBlob('A');
  layout.moveBlob(300, 0);
  settle(layout);
  layout.cancelBlob();
  settle(layout);
  assert.deepEqual(where(nodes), before);
  assert.deepEqual(layout.away(), ['A/S']);
});

test('a held cloud is at the pointer after every move, before the layout has worked anything out', () => {
  const nodes = [card('a1', 'A', 0, 0), card('a2', 'A', 260, 0), card('b1', 'B', 500, 0), card('b2', 'B', 760, 0)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('A', 'B'));
  layout.holdBlob('A');
  for (let s = 1; s <= 5; s++) {
    layout.moveBlob(120 * s, 0);
    assert.equal(byId(nodes, 'a1').x, 120 * s, `after move ${s}, a1 is at the pointer`);
    assert.equal(byId(nodes, 'a2').x, 260 + 120 * s, `after move ${s}, a2 is at the pointer`);
  }
  layout.step(4);
  assert.equal(byId(nodes, 'a1').x, 600, 'a frame\'s work leaves the held cloud at the pointer');
  settle(layout);
  assert.equal(byId(nodes, 'a1').x, 600);
  layout.releaseBlob();
});

test('a drop is final at once: saved once, at once, with the places the drawing then eases to', () => {
  const nodes = [card('a1', 'A', 0, 0), card('a2', 'A', 260, 0), card('b1', 'B', 500, 0), card('b2', 'B', 760, 0)];
  let ends = 0, saved = null;
  const layout = createLayout({ onEnd: () => { ends += 1; saved = savedOf(nodes.map((n) => layout.placeOf(n))); } });
  layout.setGraph(nodes, [], groups('A', 'B'));
  layout.holdBlob('A');
  layout.moveBlob(330, 0);
  layout.releaseBlob();
  assert.equal(ends, 1, 'saved with the drop, not later');
  assert.equal(byId(nodes, 'a1').x, 330, 'the held cloud stays where it was dropped');
  settle(layout);
  assert.equal(ends, 1);
  assert.deepEqual(savedOf(nodes), saved, 'what was saved is where the drawing came to rest');
  assertSettled(nodes, groups('A', 'B'), layout.away(), 'after the drop');
});

// Cards of one repo that is a group: eight one-card subgroups in a grid, with other groups round them.
function oneCardRepo() {
  const at = [[0, 0], [360, 0], [720, 0], [0, 260], [360, 260], [720, 260], [0, 520], [360, 520]];
  const inG = at.map(([x, y], i) => inSub(`g${i}`, 'G', `r${i}`, x, y));
  const around = [card('b', 'B', 720 + 420, 260), card('c', 'C', 360, 520 + 500), card('d', 'D', -500, 0), card('e', 'E', 0, -500)];
  return [...inG, ...around];
}
const solidAt = (list, pad) => solidOf(list.map(rectOfNode), pad);
const touches = (a, b) => separation(a, b, 0) !== null;
// A cloud may move only if what is drawn of it came this close to what is drawn of the held cloud or of a moved one:
// the air, plus both clouds' bumps at their full height (20 px each, blobs.js), for which the layout keeps room.
const NEAR_ENOUGH = BLOB_GAP + 2 * 20;

// Drops the cloud `id` and checks, on the drawn outlines alone, that every other cloud that moved had reason to.
function assertMovedForReason(nodes, gs, layout, id, dx, dy, label) {
  const outlines = () => new Map(realOutlines(nodes, gs, new Set(layout.away())).map((o) => [o.id, o]));
  const before = outlines();
  dragCloud(layout, id, dx, dy);
  const after = outlines();
  const moved = [...after.keys()].filter((k) => k !== id && before.has(k)
    && (Math.abs(after.get(k).box.x0 - before.get(k).box.x0) > 0.5 || Math.abs(after.get(k).box.y0 - before.get(k).box.y0) > 0.5));
  for (const k of moved) {
    const own = id.startsWith(`${k}/`); // the held subgroup's own group grows round it
    const causes = [id, ...moved].filter((c) => c !== k && !c.startsWith(`${k}/`) && !k.startsWith(`${c}/`));
    const gap = Math.min(...causes.map((c) => drawnGap(before.get(k), after.get(c))));
    assert.ok(own || gap < NEAR_ENOUGH, `${label}: ${k} moved, and nothing came nearer it than ${gap.toFixed(0)} px`);
  }
}

test('a cloud moves only when the drawn gap to the dragged one got small: two single cards, side by side', () => {
  for (let dx = 0; dx <= 100; dx += 2) {
    const nodes = [card('a', 'A', 0, 0), card('b', 'B', 480, 0)].map((n) => ({ ...n, width: 240, height: 130 }));
    const layout = createLayout({ reduced: true });
    layout.setGraph(nodes, [], groups('A', 'B'));
    assertMovedForReason(nodes, groups('A', 'B'), layout, 'A', dx, 0, `dragged ${dx}`);
  }
});

for (const [name, id, dx, dy] of [['outwards', 'G/r5', 60, 0], ['towards a sibling', 'G/r4', 60, 0]]) {
  test(`a one-card subgroup moved 60 px ${name}: only what it, or the grown cloud, really touches moves`, () => {
    const nodes = oneCardRepo();
    const layout = createLayout({ reduced: true });
    const gs = groups('G', 'B', 'C', 'D', 'E');
    layout.setGraph(nodes, [], gs);
    const start = new Map(nodes.map((n) => [n.id, { ...n }]));
    const held = id.split('/')[1].replace('r', 'g');
    assertMovedForReason(nodes, gs, layout, id, dx, dy, name);
    assert.equal(byId(nodes, held).x, start.get(held).x + dx, 'the held card is where it was dropped');
    for (const n of nodes) {
      if (n.id === held) continue;
      const moved = Math.hypot(n.x - start.get(n.id).x, n.y - start.get(n.id).y);
      assert.ok(moved < 250, `${n.id} moved ${moved.toFixed(0)} px`);
    }
    assertSettled(nodes, gs, layout.away(), name);
  });
}

test('a subgroup dropped right on a sibling: both stay whole, and no cards overlap', () => {
  for (const frames of [true, false]) {
    const nodes = [inSub('a', 'g', 'r1', 0, 0), inSub('b', 'g', 'r2', 400, 0)].map((n) => ({ ...n, width: 240, height: 130 }));
    const layout = createLayout();
    layout.setGraph(nodes, [], groups('g'));
    layout.holdBlob('g/r1');
    for (let s = 1; s <= 20; s++) {
      layout.moveBlob(20 * s, 0);
      if (frames) layout.step(4, 16);
    }
    layout.releaseBlob();
    settle(layout);
    assert.deepEqual([byId(nodes, 'a').x, byId(nodes, 'a').y], [400, 0], 'the dropped one stays where it was dropped');
    assert.deepEqual(overlappingPairs(nodes), [], `frames during the drag: ${frames}`);
    assertSettled(nodes, groups('g'), layout.away(), 'after the drop');
  }
});

test('the same drag gives exactly the same places, however many pointer moves, however fast the frames and however little time they give', () => {
  const run = (moves, stepEvery, dt, budget = 4) => {
    const nodes = [
      inSub('a1', 'A', 'r1', 0, 0), inSub('a2', 'A', 'r1', 260, 0), inSub('a3', 'A', 'r2', 620, 0), card('a4', 'A', 0, 320),
      card('b1', 'B', 1150, 0), card('b2', 'B', 1150, 300), card('c1', 'C', 300, 900),
    ];
    const layout = createLayout();
    layout.setGraph(nodes, [], groups('A', 'B', 'C'));
    layout.holdBlob('A/r1');
    for (let s = 1; s <= moves; s++) {
      layout.moveBlob((420 * s) / moves, (60 * s) / moves);
      if (s % stepEvery === 0) layout.step(budget, dt);
    }
    layout.releaseBlob();
    settle(layout);
    return where(nodes);
  };
  const want = run(1, 1, 16);
  for (const [moves, stepEvery, dt, budget] of [[5, 1, 4], [5, 5, 50], [60, 1, 16], [60, 7, 50], [60, 1, 16, 0.01], [5, 1, 16, 50]]) {
    assert.deepEqual(run(moves, stepEvery, dt, budget), want, `${moves} moves, a frame every ${stepEvery}, ${dt} ms, budget ${budget}`);
  }
});

test('another cloud or a card is grabbed in the frame after a drop, and a refresh or cancel is safe at any point', () => {
  const nodes = [card('a1', 'A', 0, 0), card('a2', 'A', 260, 0), card('b1', 'B', 800, 0), card('b2', 'B', 1060, 0)];
  const layout = createLayout();
  const gs = groups('A', 'B');
  layout.setGraph(nodes, [], gs);
  const drop = (id, dx, dy) => {
    layout.holdBlob(id);
    layout.moveBlob(dx, dy);
    layout.releaseBlob();
    layout.step(4, 16);
  };
  drop('A', 500, 0);
  const b = byId(nodes, 'b1');
  const at = { ...layout.placeOf(b) };
  layout.holdBlob('B');
  layout.moveBlob(0, 700);
  assert.deepEqual([b.x, b.y], [at.x, at.y + 700], 'the other cloud moves from its final place');
  layout.releaseBlob();
  layout.step(4, 16);
  const a = byId(nodes, 'a1');
  // Drops a cloud right on another, so that one is still easing away when the next thing happens.
  const dropOnto = (id, mine, theirs) => {
    settle(layout);
    drop(id, theirs.x - mine.x, theirs.y - mine.y);
    assert.ok(layout.busy(), 'the drop is still easing');
  };
  dropOnto('B', b, a);
  const from = layout.placeOf(a).x;
  layout.hold(a);
  layout.move(a, from - 900, a.y);
  layout.release(a);
  settle(layout);
  assert.equal(a.x, from - 900, 'the card grabbed right after the drop was really dragged');
  assert.deepEqual(overlappingPairs(nodes), []);

  for (const end of ['cancel', 'refresh']) {
    const before = where(nodes);
    layout.holdBlob('A');
    layout.moveBlob(0, 500);
    layout.step(4, 16);
    if (end === 'cancel') layout.cancelBlob(); else layout.setGraph(nodes, [], gs);
    settle(layout);
    assert.deepEqual(where(nodes), before, `${end} in the middle of a drag puts everything back`);

    dropOnto('A', byId(nodes, 'a2'), b);
    const final = savedOf(nodes.map((n) => layout.placeOf(n)));
    if (end === 'cancel') layout.cancelBlob(); else layout.setGraph(nodes, [], gs);
    settle(layout);
    assert.deepEqual(savedOf(nodes), final, `${end} right after a drop keeps the drop`);
  }
});

test('during a drag, a subgroup far from its group is drawn away, with its arm, and comes back when it is near', () => {
  const nodes = [card('p1', 'P', 0, 0), card('p2', 'P', 260, 0), inSub('s1', 'P', 'S', 0, 300), inSub('s2', 'P', 'S', 260, 300)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('P'));
  const drawn = () => blobsFor(nodes, groups('P'), new Set(layout.away()));
  layout.holdBlob('P/S');
  layout.moveBlob(0, 900);
  layout.step(4);
  assert.deepEqual(layout.away(), ['P/S'], 'away before the drop');
  assert.equal(drawn().find((b) => b.id === 'P').tethers.length, 1, 'the arm is drawn before the drop');
  assert.equal(drawn().find((b) => b.id === 'P/S').rects[0].y, 1200 - H / 2);
  layout.moveBlob(0, 40);
  layout.step(4);
  assert.deepEqual(layout.away(), [], 'near again, it has joined');
  assert.equal(drawn().find((b) => b.id === 'P').tethers.length, 0);
  layout.moveBlob(0, 900);
  layout.step(4);
  layout.cancelBlob();
  assert.deepEqual(layout.away(), [], 'a cancel takes it back');
});

test('a drag leaves alone what already lay over another cloud, where neither is touched', () => {
  // The tethered card t lies over B's cloud, which is allowed: it goes with its card. A is dragged far from both.
  const nodes = [card('a1', 'A', -2000, 0), card('b1', 'B', 0, 0), card('b2', 'B', 260, 0), card('c1', 'C', 2000, 0),
    card('t', 'C', 130, 140, { tether: GROUP_TETHER })];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('A', 'B', 'C'));
  const before = where(nodes);
  dragCloud(layout, 'A', 0, 100);
  for (const id of ['b1', 'b2', 'c1', 't']) assert.deepEqual(where(nodes)[id], before[id], `${id} did not move`);
});

test('a subgroup saved as detached by the old version comes back with its cloud', () => {
  const nodes = [card('a', 'g', 0, 0), inSub('s1', 'g', 'S', 900, 0)];
  nodes[1].tether = 3;
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('g'));
  assert.deepEqual(layout.away(), ['g/S']);
  assert.equal(nodes[1].tether, NO_TETHER);
});

test('the sweep counts a new crossing of a one-card cloud as a fault, and an old overlap nobody moved as none', () => {
  // A's and B's clouds cross from the start. C has one card, far off, and then comes onto B's cloud.
  const nodes = [card('a1', 'A', 0, 0), card('a2', 'A', 260, 0), card('b1', 'B', 100, 150), card('b2', 'B', 360, 150), card('c', 'C', 2000, 150)];
  const gs = groups('A', 'B', 'C');
  const start = new Map(nodes.map((n) => [n, { x: n.x, y: n.y }]));
  const before = touchingPairs(nodes, gs, []);
  assert.deepEqual([...before.keys()], ['A|B']);
  byId(nodes, 'c').x = 1500;
  assert.deepEqual(faultsOf(before, touchingPairs(nodes, gs, []), start), []);
  byId(nodes, 'c').x = 620;
  assert.deepEqual(faultsOf(before, touchingPairs(nodes, gs, []), start), ['B|C']);
});

test('the sweep\'s drawn check counts only what is new or has moved, not what was already so', () => {
  // b's outline holds a's centre from the start. c is another group, far off.
  const nodes = [card('a', 'A', 0, 0), card('b', 'B', 0, 120), card('c', 'C', 2000, 0)];
  const gs = groups('A', 'B', 'C');
  const start = new Map(nodes.map((n) => [n, { x: n.x, y: n.y }]));
  const before = drawnFaults(nodes, gs, []);
  assert.ok(before.size > 0);
  byId(nodes, 'c').x += 400;
  assert.deepEqual(faultsOf(before, drawnFaults(nodes, gs, []), start), []);
  Object.assign(byId(nodes, 'c'), { x: 0, y: -60 });
  assert.ok(faultsOf(before, drawnFaults(nodes, gs, []), start).some((f) => f.includes(' C')), 'c on a is a new fault');
});

// A group with cards always has a body with a cloud that draws, whatever an older save left it with.
const hasBody = (nodes, layout, gid) => blobsFor(nodes, groups(gid), new Set(layout.away()))
  .some((b) => b.parent === null && b.rects.length > 0);

test('an old save with every card off the group\'s body still gets a visible cloud', () => {
  const nodes = [inSub('s0', 'A', 'S', 0, 0), inSub('s1', 'A', 'S', 1000, 0), inSub('t', 'A', 'T', 2000, 0)];
  [3, 2, 3].forEach((tether, i) => { nodes[i].tether = tether; });
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('A'));
  assert.ok(hasBody(nodes, layout, 'A'), `no body; away: ${layout.away()}`);
});

test('any mix of saved tethers and away subgroups leaves every group a visible cloud', () => {
  const rand = mulberry32(7);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  for (let run = 0; run < 500; run++) {
    const nodes = Array.from({ length: 1 + Math.floor(rand() * 6) }, (_, i) => {
      const n = card(`c${i}`, 'A', Math.floor(rand() * 3000), Math.floor(rand() * 2000), { subgroup: pick(['S', 'T', 'U', null]) });
      n.tether = n.subgroup ? pick([0, 2, 3]) : pick([0, 2]);
      return n;
    });
    const saved = JSON.stringify(nodes.map((n) => [n.subgroup, n.x, n.y, n.tether]));
    const layout = createLayout({ away: ['S', 'T', 'U'].filter(() => rand() < 0.5).map((s) => `A/${s}`) });
    layout.setGraph(nodes, [], groups('A'));
    assert.ok(hasBody(nodes, layout, 'A'), `run ${run}: ${saved}, away ${layout.away()}`);
  }
});

test('a pinned bundle with BLOB_GAP of free space round its drawn outline keeps its place, on a reopen and on a refresh', () => {
  const pr = inSub('pr', 'M', 'S', 0, 0);
  pr.pinned = true;
  const rock = card('rock', 'C', 380, 0, { pinned: true });
  const all = groups('M', 'C');
  const layout = createLayout({ away: ['M/S'] }); // the only bundle of M is away, so it comes home as M's body
  layout.setGraph([pr, rock], [], all);
  layout.separate(); // as the board does after each refresh
  settle(layout);
  const gap = () => {
    const outlines = realOutlines([pr, rock], all, new Set(layout.away()));
    return drawnGap(outlines.find((o) => o.id === 'M'), outlines.find((o) => o.id === 'C'));
  };
  assert.ok(gap() >= BLOB_GAP, `the drawn gap is ${gap()}, so the bundle has room`);
  assert.equal(rock.x, 380, 'the reopen does not move the pinned bundle');
  layout.setGraph([pr, rock], [], all);
  layout.separate();
  settle(layout);
  assert.equal(rock.x, 380, 'a refresh does not move the pinned bundle');
});

test('a new card in a subgroup does not spread its cloud over a sibling', () => {
  const nodes = [inSub('s', 'g', 'S', 0, 0), inSub('t', 'g', 'T', 0, -300), inSub('u', 'g', 'U', 0, 300)];
  const added = inSub('n', 'g', 'S', 0, 0);
  const at = placeNew(added, [...nodes, added], groups('g'));
  Object.assign(added, { x: at.x, y: at.y });
  const own = solidAt([nodes[0], added], SUB_PAD);
  for (const sib of [nodes[1], nodes[2]]) assert.equal(touches(own, solidAt([sib], SUB_PAD)), false, `over ${sib.id}`);
});

test('linked cards with no group are placed the same, whatever order they come in', () => {
  const place = (order) => {
    const ga = card('ga', 'A', 0, 0);
    const f1 = card('f1', null, 0, 0), f2 = card('f2', null, 0, 0);
    const links = [{ source: 'f2', target: 'ga' }, { source: 'f1', target: 'f2' }]
      .map((l) => ({ ...l, id: `${l.source}>${l.target}`, kind: 'blocked-by', resolved: false }));
    const nodes = order.map((id) => ({ ga, f1, f2 })[id]);
    const layout = createLayout({ reduced: true });
    layout.setGraph(nodes, links, groups('A'));
    layout.placeAll(nodes);
    settle(layout);
    return { f1: [f1.x, f1.y], f2: [f2.x, f2.y] };
  };
  const a = place(['ga', 'f1', 'f2']);
  const b = place(['f1', 'f2', 'ga']);
  assert.deepEqual(a, b, 'the same places, whatever the order');
  assert.ok(Math.hypot(a.f1[0] - a.f2[0], a.f1[1] - a.f2[1]) < 600, 'the chain stays together, near its linked cards');
});
