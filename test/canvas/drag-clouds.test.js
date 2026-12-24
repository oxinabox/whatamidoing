// While a bundle is dragged, the drawing already shows where a drop right there would leave everything: a cloud it lies over
// moves as a whole, and nothing crosses. The release changes no places, only pins and saves them. The places depend only on
// where the bundles started and where the pointer is, never on the path or the number of frames.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOB_GAP, createLayout, PUSH_AIR, separation } from '../../web/layout.js';
import { blobPolygon, SUB_PAD } from '../../web/blobs.js';
import { cloudClashes } from './clashes.js';
import { overlappingPairs } from './sweep-board.js';
import { settle } from './sweep-helpers.js';

const W = 200, H = 110;
const card = (id, group, x, y, extra = {}) => ({
  id, group, subgroup: null, width: W, height: H, x, y, pinned: false, ...extra,
});
const GROUPS = ['D', 'C', 'F', 'G'].map((id) => ({ id, title: id }));
const TARGET = { x: 660, y: 0 }; // the pointer goes over group C's cloud
const FAR = () => [card('g1', 'G', -3000, 0), card('g2', 'G', -2740, 0)];

// The dropped bundle 'd', alone in its cloud, and the neighbour clouds the pointer lies over.
const ALONE = () => [card('d', 'D', -900, 0)];
const NEIGHBOURS = {
  'body': () => [card('c1', 'C', 900, 0), card('c2', 'C', 1300, 0)],
  'subgroup': () => [card('c1', 'C', 900, 0, { subgroup: 'p' }), card('c3', 'C', 900, 150, { subgroup: 'p' }), card('c2', 'C', 1300, 0, { subgroup: 'q' })],
};
// The pieces of a neighbour that move as one: every card of a piece moves by the same amount.
const PIECES = { 'body': [['c1', 'c2']], 'subgroup': [['c1', 'c3', 'c2']] };

const boardOf = (neighbour) => [...ALONE(), ...NEIGHBOURS[neighbour](), ...FAR()];
const snapOf = (nodes) => new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
const placesOf = (layout, nodes) => new Map(nodes.map((n) => [n.id, layout.placeOf(n)]));

// A layout with the board settled, and the drag of 'd' started.
function started(neighbour) {
  const nodes = boardOf(neighbour);
  const layout = createLayout();
  layout.setGraph(nodes, [], GROUPS);
  settle(layout);
  layout.hold(nodes.find((n) => n.id === 'd'));
  return { nodes, layout, d: nodes.find((n) => n.id === 'd') };
}

const sameSpots = (a, b, label) => {
  for (const [id, p] of a) {
    const q = b.get(id);
    assert.ok(Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6, `${label}: ${id} is at ${p.x}, ${p.y}, not ${q.x}, ${q.y}`);
  }
};

for (const neighbour of Object.keys(NEIGHBOURS)) {
  test(`during a drag over a ${neighbour} cloud, before the release: the cloud moves as a whole and nothing crosses`, () => {
    const { nodes, layout, d } = started(neighbour);
    const before = snapOf(nodes);
    layout.move(d, TARGET.x, TARGET.y);
    settle(layout);
    assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap during the drag');
    assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch during the drag');
    const places = placesOf(layout, nodes);
    for (const piece of PIECES[neighbour]) {
      const moves = piece.map((id) => [places.get(id).x - before.get(id).x, places.get(id).y - before.get(id).y]);
      for (const [dx, dy] of moves) {
        assert.ok(Math.abs(dx - moves[0][0]) < 1e-6 && Math.abs(dy - moves[0][1]) < 1e-6,
          `${piece.join(', ')} did not move as one piece during the drag`);
      }
    }
    assert.ok(Math.abs(d.x - TARGET.x) < 1e-6 && Math.abs(d.y - TARGET.y) < 1e-6, 'the held bundle is not at the pointer');
  });

  test(`at rest, the places a drag over a ${neighbour} cloud shows are the places its release leaves`, () => {
    const { nodes, layout, d } = started(neighbour);
    layout.move(d, TARGET.x, TARGET.y);
    settle(layout);
    const shown = placesOf(layout, nodes);
    layout.release(d);
    settle(layout);
    sameSpots(shown, placesOf(layout, nodes), `released over a ${neighbour} cloud`);
    assert.deepEqual(cloudClashes(nodes, GROUPS), [], 'clouds touch after the release');
  });

  test(`a drag over a ${neighbour} cloud, then back to where it started: every bundle is where it started`, () => {
    const { nodes, layout, d } = started(neighbour);
    const start = snapOf(nodes);
    layout.move(d, TARGET.x, TARGET.y);
    settle(layout);
    layout.move(d, start.get('d').x, start.get('d').y);
    settle(layout);
    sameSpots(start, placesOf(layout, nodes), `back over a ${neighbour} cloud`);
  });

  test(`a drag over a ${neighbour} cloud ends the same by one move or by fifty`, () => {
    const one = started(neighbour);
    const startOne = JSON.stringify(one.nodes.map((n) => [n.id, n.x, n.y]));
    one.layout.move(one.d, TARGET.x, TARGET.y);
    settle(one.layout);
    const at = placesOf(one.layout, one.nodes);

    const fifty = started(neighbour);
    assert.equal(JSON.stringify(fifty.nodes.map((n) => [n.id, n.x, n.y])), startOne, 'the two runs do not start from the same places');
    const from = { x: fifty.d.x, y: fifty.d.y };
    const via = { x: 1000, y: -400 }; // out past the cloud, then in to the pointer: the path is not a straight line
    for (let i = 1; i <= 50; i++) {
      const k = i / 50;
      const [a, b] = k < 0.5 ? [from, via] : [via, TARGET];
      const t = k < 0.5 ? k * 2 : (k - 0.5) * 2;
      fifty.layout.move(fifty.d, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      fifty.layout.step(4);
    }
    settle(fifty.layout);
    sameSpots(at, placesOf(fifty.layout, fifty.nodes), `one move and fifty over a ${neighbour} cloud`);
  });
}

// Found by a search of random boards: bundle c2 (subgroup r) is dragged; its link pulls c3 (no subgroup) along, and the pull
// puts c3 where the body's other part, c1 (subgroup p), now lies. The pieces that hold c2 must stay where the drag put them.
test('a bundle dragged with a pulled neighbour in its body stays at the pointer, and nothing it lands on moves it', () => {
  const card4 = (id, x, y, subgroup) => card(id, 'G', x, y, { subgroup });
  const nodes = [card4('c0', 1133.4253297757937, 215.7435947798871, 'r'), card4('c1', 587.6121363750887, 125.33396207091035, 'p'),
    card4('c2', 897.4363342670899, 219.57726021426618, 'r'), card4('c3', 860.0231668559256, -25.392092438100235, null)];
  const bodies = [{ id: 'G', title: 'G' }];
  const target = { x: 657.4363342670899, y: 139.57726021426618 };
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [{ id: 'c2>c3', source: 'c2', target: 'c3', kind: 'blocked-by', resolved: false }, { id: 'c0>c1', source: 'c0', target: 'c1', kind: 'blocked-by', resolved: false }], bodies);
  settle(layout);
  const c2 = nodes.find((m) => m.id === 'c2');
  layout.hold(c2);
  layout.move(c2, target.x, target.y);
  settle(layout);
  assert.deepEqual([layout.placeOf(c2).x, layout.placeOf(c2).y], [target.x, target.y], 'during the drag, c2 is at the pointer');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap during the drag');
  assert.deepEqual(cloudClashes(nodes, bodies), [], 'clouds touch during the drag');
  layout.release(c2);
  settle(layout);
  assert.deepEqual([c2.x, c2.y], [target.x, target.y], 'after the release, c2 is where it was dropped');
  assert.deepEqual(overlappingPairs(nodes), [], 'cards overlap after the release');
  assert.deepEqual(cloudClashes(nodes, bodies), [], 'clouds touch after the release');
});

// Found in review: two loose cards of G, the first dropped on the second's left: the second must keep PUSH_AIR from the first.
test('a drop that pushes a card aside leaves 10 px between it and the loose card it was pushed against', () => {
  const nodes = [card('a', 'G', 0, 0), card('b', 'G', 500, 0)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], [{ id: 'G', title: 'G' }]);
  settle(layout);
  const [a, b] = nodes;
  layout.hold(a);
  layout.move(a, 295, 0);
  settle(layout);
  layout.release(a);
  settle(layout);
  const apart = Math.abs(a.x - b.x) >= a.width + PUSH_AIR || Math.abs(a.y - b.y) >= a.height + PUSH_AIR;
  assert.ok(apart, `a and b are ${Math.abs(a.x - b.x)} px apart across, less than ${a.width + PUSH_AIR}`);
});

// Geometry a cloud and a bare card are held to, restated here: a card's rectangle, and a cloud's drawn outline (blobPolygon, as the sweeps draw it).
const rectOfNode = (m) => ({ x: m.x - m.width / 2, y: m.y - m.height / 2, width: m.width, height: m.height });
const cardShape = (m) => { const w = m.width / 2, h = m.height / 2; return { x: m.x, y: m.y, poly: [[-w, -h], [w, -h], [w, h], [-w, h]], r: Math.hypot(w, h) }; };
const clearOf = (A, B, gap) => separation(A, B, gap) === null;

// Found in review: C is a loose card of G, inside S's cloud after the drop. A drop must leave it BLOB_GAP clear of S's cloud.
test('a drop that pushes a card aside leaves the loose card of its group outside the subgroup cloud it lies beside', () => {
  const nodes = [card('A', 'G', -500, 600, { subgroup: 'S' }), card('B', 'G', 500, 0, { subgroup: 'S' }), card('C', 'G', 0, 0)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], [{ id: 'G', title: 'G' }]);
  settle(layout);
  const [A] = nodes;
  layout.hold(A);
  layout.move(A, -500, 0);
  settle(layout);
  layout.release(A);
  settle(layout);
  const [, B, C] = nodes;
  const cloud = { x: 0, y: 0, poly: blobPolygon([A, B].map(rectOfNode), SUB_PAD, 8) }; // as drawn
  assert.ok(clearOf(cloud, cardShape(C), BLOB_GAP), `C is ${C.x},${C.y}: inside or too near S's cloud`);
});

// Found in review: a bare card with 33 px clear of a one-card group's cloud is moved by a drop. Its rectangle, not a rounded
// shape, is what it is held to, so a drop that leaves it clear leaves it where it is; a refresh after that drop moves nothing.
test('a bare card 33 px clear of a group cloud stays where it is across a drop and a refresh', () => {
  const nodes = [card('g', 'G', -500, 0), card('f', null, 300, 0)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], [{ id: 'G', title: 'G' }]);
  settle(layout);
  const [g, f] = nodes;
  layout.hold(g);
  layout.move(g, 0, 0);
  settle(layout);
  layout.release(g);
  settle(layout);
  assert.deepEqual([f.x, f.y], [300, 0], 'the bare card moved');
  const before = new Map(nodes.map((m) => [m.id, { x: m.x, y: m.y }]));
  const reloaded = createLayout({ reduced: true }); // a reload: a new layout that has not seen the drop
  reloaded.setGraph(nodes, [], [{ id: 'G', title: 'G' }]);
  reloaded.separate();
  settle(reloaded);
  assert.deepEqual(nodes.map((m) => ({ x: m.x, y: m.y })), nodes.map((m) => before.get(m.id)), 'a refresh moved a card');
});

// Found in review: A and B are linked, in subgroup S with C, which is pinned and clear of everything. Dragging A pulls B, and
// only B: the soft pull is for linked cards, so C stays where it was pinned.
test('a soft pull moves only the linked card in the held card\'s subgroup, not a pinned card beside it', () => {
  const nodes = [card('A', 'G', 0, 0, { subgroup: 'S' }), card('B', 'G', 400, 0, { subgroup: 'S' }), card('C', 'G', 800, 0, { subgroup: 'S', pinned: true })];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [{ id: 'A>B', source: 'A', target: 'B', kind: 'blocked-by', resolved: false }], [{ id: 'G', title: 'G' }]);
  settle(layout);
  const [A, B, C] = nodes;
  layout.hold(A);
  layout.move(A, -200, 0);
  settle(layout);
  assert.ok(Math.abs(B.x - 320) < 1 || Math.abs(layout.placeOf(B).x - 320) < 1, `B is at ${layout.placeOf(B).x}, not pulled 80 px`);
  assert.equal(layout.placeOf(C).x, 800, `C, pinned and unlinked, moved to ${layout.placeOf(C).x}`);
  layout.release(A);
  settle(layout);
  assert.equal(C.x, 800, `after the release, C is at ${C.x}`);
});

// Found in review: a card dragged with three links to loose cards of one group ends differently for each order of the links.
// Every order must end in the same places.
test('the order of a dragged card\'s three links does not change where the drop leaves the cards', () => {
  const links = [['D', 'A'], ['D', 'B'], ['D', 'C']].map(([s, t]) => ({ id: `${s}${t}`, source: s, target: t, kind: 'blocked-by', resolved: false }));
  const permutations = (xs) => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));
  const endings = permutations(links).map((order) => {
    const nodes = [card('D', null, -2000, 0), card('A', 'G', 0, 0), card('B', 'G', 250, 0), card('C', 'G', 650, 0)];
    const layout = createLayout({ reduced: true });
    layout.setGraph(nodes, order, [{ id: 'G', title: 'G' }]);
    settle(layout);
    const [D] = nodes;
    layout.hold(D);
    layout.move(D, -700, 0);
    settle(layout);
    layout.release(D);
    settle(layout);
    return nodes.map((m) => `${m.id} ${m.x.toFixed(3)},${m.y.toFixed(3)}`).join(' | ');
  });
  for (const e of endings) assert.equal(e, endings[0], `an order of the links ends at ${e}, not ${endings[0]}`);
});

// Found in review, as it was written: D linked to A and B, two loose cards of G; the two orders of the links end differently.
test('the order of two links from a dragged card to two loose cards of one group does not change the drop', () => {
  const links = [['D', 'A'], ['D', 'B']].map(([s, t]) => ({ id: `${s}${t}`, source: s, target: t, kind: 'blocked-by', resolved: false }));
  const endings = [links, [...links].reverse()].map((order) => {
    const nodes = [card('D', null, -2000, 0), card('A', 'G', 0, 0), card('B', 'G', 250, 0), card('C', 'G', 650, 0)];
    const layout = createLayout({ reduced: true });
    layout.setGraph(nodes, order, [{ id: 'G', title: 'G' }]);
    settle(layout);
    const [D] = nodes;
    layout.hold(D);
    layout.move(D, -700, 0);
    settle(layout);
    layout.release(D);
    settle(layout);
    return nodes.map((m) => `${m.id} ${m.x.toFixed(3)},${m.y.toFixed(3)}`).join(' | ');
  });
  assert.equal(endings[1], endings[0], `the other order ends at ${endings[1]}`);
});

// Found by the random-board check: the card c3 is pulled along by c1, which is held, and both are in group G. The body's solve
// counted the pulled c3 as held, so the two lay over each other at the pointer. A pulled card is placed as a free piece, so
// c3 is pushed clear of c1 and stays clear after the release.
test("a card that the drag pulls, in the held card's group, is pushed clear of the held card and stays clear", () => {
  const nodes = [
    card('c0', 'G', 475.7, 414.2, { subgroup: 'q' }), card('c1', 'G', -21.5, 643), card('c2', 'G', 39.7, 298, { subgroup: 'q' }),
    card('c3', 'G', -257.5, 643), card('c4', null, 695.7, -10.8), card('c5', 'H', -86.1, -10.8, { subgroup: 'q' }),
    card('c6', 'G', -185.5, 497), card('c7', 'H', -629.3, 100.9), card('c8', 'H', -322.1, 1.4, { subgroup: 'q' }),
  ];
  const links = [
    { id: 'c3>c1', source: 'c3', target: 'c1', kind: 'blocked-by', resolved: false },
    { id: 'c6>c5', source: 'c6', target: 'c5', kind: 'blocked-by', resolved: false },
    { id: 'c6>c1', source: 'c6', target: 'c1', kind: 'blocked-by', resolved: false },
  ];
  const [c1, c3] = [nodes.find((m) => m.id === 'c1'), nodes.find((m) => m.id === 'c3')];
  const airOf = () => Math.max(Math.abs(c1.x - c3.x) - W, Math.abs(c1.y - c3.y) - H);
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, links, GROUPS);
  layout.hold(c1);
  layout.move(c1, -141.51375699742826, 722.9528392200639);
  settle(layout);
  assert.ok(airOf() >= PUSH_AIR - 1e-3, `held: c3 is ${airOf().toFixed(2)} px from c1`);
  layout.release(c1);
  settle(layout);
  assert.ok(airOf() >= PUSH_AIR - 1e-3, `released: c3 is ${airOf().toFixed(2)} px from c1`);
});
