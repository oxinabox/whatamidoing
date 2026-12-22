// The cloud model, one case at a time: what a drag moves, what a drop keeps, what is drawn afterwards, and what a
// reload brings back. The checks read what is drawn (assertDrawn), not the rule that makes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blobsFor, createLayout, GROUP_TETHER, NO_TETHER, placeNew, savedOf } from '../../web/layout.js';
import { assertDrawn, assertFloatingPlaced, assertSettled, settle } from './sweep-helpers.js';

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

  nodes = nodes.filter((n) => !['p1', 'p2', 'p3'].includes(n.id));
  layout.setGraph(nodes, [], groups('P'));
  settle(layout);
  step('after the body\'s cards are removed');
  assert.deepEqual(layout.away(), [], 'with no body left, S is the body again');

  const picture = blobsFor(nodes, groups('P'), new Set(layout.away()));
  const saved = savedOf(nodes);
  const reloaded = createLayout({ reduced: true, away: layout.away() });
  reloaded.setGraph(nodes.map((n) => ({ ...n, x: saved[n.id][0], y: saved[n.id][1], tether: saved[n.id][3] })), [], groups('P'));
  assert.deepEqual(blobsFor(nodes, groups('P'), new Set(reloaded.away())), picture, 'the drawn picture is the same after a reload');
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

test('a drop leaves the held cloud exactly where it was dropped, and the drop is saved only when the rest has settled', () => {
  const nodes = [card('a1', 'A', 0, 0), card('a2', 'A', 260, 0), card('b1', 'B', 500, 0), card('b2', 'B', 760, 0)];
  let ends = 0;
  const layout = createLayout({ reduced: true, onEnd: () => { ends += 1; } });
  layout.setGraph(nodes, [], groups('A', 'B'));
  layout.holdBlob('A');
  layout.moveBlob(330, 0);
  settle(layout);
  layout.releaseBlob();
  assert.equal(byId(nodes, 'a1').x, 330, 'the held cloud stays where it was dropped');
  assert.equal(ends, 0, 'nothing is saved while the rest is still moving');
  settle(layout);
  assert.equal(ends, 1, 'saved once, when the rest has come to rest');
  assert.equal(byId(nodes, 'a1').x, 330, 'and the held cloud is still where it was dropped');
  assertSettled(nodes, groups('A', 'B'), layout.away(), 'after the drop');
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
