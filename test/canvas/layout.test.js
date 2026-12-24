import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blobsFor, createLayout, fitRect, frameBoth, GAP, hintSpots, PUSH_AIR,
  BLOB_GAP, placeNew, savedOf, pieceOf,
} from '../../web/layout.js';
import { GROUP_PAD, SUB_PAD } from '../../web/blobs.js';
import { crossingPairs, floatingInClouds, overlappingPairs } from './sweep-board.js';
import { drawnGap, flatOutline, outlineOf, realOutlines } from './outlines.js';
import { newOverlaps } from './sweep-helpers.js';

const W = 200, H = 110;
const card = (id, group, x, y, extra = {}) => ({
  id, group, subgroup: null, width: W, height: H, x, y, pinned: false, held: false, ...extra,
});
const groups = (...ids) => ids.map((id) => ({ id, title: id }));
const link = (source, target) => ({ id: `${source}>${target}`, source, target, kind: 'blocked-by', resolved: false });

// Runs the layout's work until it is at rest, one slice at a time.
function rest(layout) {
  for (let guard = 0; layout.step(1000); guard++) if (guard > 5000) throw new Error('the layout never came to rest');
}

test('placing a board leaves no overlapping cards and no crossing outlines', () => {
  const nodes = [
    ...[0, 1, 2, 3].map((i) => card(`a${i}`, 'A', 0, 0, { subgroup: 'x' })),
    ...[0, 1, 2, 3].map((i) => card(`b${i}`, 'A', 0, 0, { subgroup: 'y' })),
    ...[0, 1, 2].map((i) => card(`c${i}`, 'B', 0, 0, { subgroup: 'z' })),
  ];
  const links = [link('a0', 'b0'), link('a1', 'c0')];
  const layout = createLayout();
  layout.setGraph(nodes, links, groups('A', 'B'));
  layout.placeAll(nodes);
  rest(layout);
  assert.deepEqual(overlappingPairs(nodes), []);
  assert.deepEqual(crossingPairs(nodes, groups('A', 'B')), []);
});

test('a board is hidden while it is placed, and the layout reports when it is done', () => {
  const nodes = [card('a', 'g', 0, 0), card('b', 'g', 0, 0)];
  let ended = 0;
  const layout = createLayout({ onEnd: () => { ended += 1; } });
  layout.setGraph(nodes, [], groups('g'));
  layout.placeAll(nodes);
  assert.equal(layout.busy(), true);
  rest(layout);
  assert.equal(layout.busy(), false);
  assert.equal(ended, 1);
});

test('the centre group is placed at the origin', () => {
  const nodes = [card('a', 'my-in-progress', 0, 0), card('b', 'other', 0, 0)];
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('my-in-progress', 'other'));
  layout.placeAll(nodes);
  rest(layout);
  assert.ok(Math.abs(nodes[0].x) < 1e-9 && Math.abs(nodes[0].y) < 1e-9);
});

test('the team view centres its own group, team-in-progress, and not my-in-progress', () => {
  const nodes = [card('a', 'my-in-progress', 0, 0), card('b', 'team-in-progress', 0, 0)];
  const layout = createLayout({ centre: 'team-in-progress' });
  layout.setGraph(nodes, [], groups('my-in-progress', 'team-in-progress'));
  layout.placeAll(nodes);
  rest(layout);
  assert.ok(Math.abs(nodes[1].x) < 1e-9 && Math.abs(nodes[1].y) < 1e-9);
  assert.ok(Math.hypot(nodes[0].x, nodes[0].y) > 1, 'the Me group is not at the origin');
});

test('a held card goes exactly under the pointer, and a card with no overlap does not move', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 300, 0), far = card('far', 'g', 2000, 2000);
  const layout = createLayout();
  layout.setGraph([a, b, far], [], groups('g'));
  layout.hold(a);
  layout.move(a, 40.5, -12.25);
  layout.step(1000);
  assert.equal(a.x, 40.5);
  assert.equal(a.y, -12.25);
  assert.deepEqual([far.x, far.y], [2000, 2000]);
});

test('no pointer movement and nothing to push means no work', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 600, 0);
  const layout = createLayout();
  layout.setGraph([a, b], [], groups('g'));
  layout.hold(a);
  assert.equal(layout.step(1000), false, 'holding without a move does nothing');
  layout.move(a, 0, 0);
  assert.equal(layout.step(1000), false, 'a pointer that did not move does nothing');
});

test("a linked card follows softly: at most 40% of the held card's move in any step", () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 600, 0);
  const layout = createLayout();
  layout.setGraph([a, b], [link('a', 'b')], groups('g'));
  layout.hold(a);
  const bx0 = b.x;
  layout.move(a, 100, 0); // the held card moves 100 px
  layout.step(1000);
  const moved = Math.abs(b.x - bx0);
  assert.ok(moved > 0, 'the linked card follows');
  assert.ok(moved <= 0.4 * 100 + 1e-9, `the linked card moved ${moved} px for a 100 px move`);
});

test('a card with no link to the held card is never pulled by a drag', () => {
  const a = card('a', 'g', 0, 0), linked = card('l', 'g', 0, 300), other = card('o', 'g', 600, 0);
  const layout = createLayout();
  layout.setGraph([a, linked, other], [link('a', 'l')], groups('g'));
  layout.hold(a);
  for (let s = 1; s <= 20; s++) { layout.move(a, s * 15, 0); layout.step(1000); }
  assert.deepEqual([other.x, other.y], [600, 0]);
});

test('a dropped card is not pulled by a drag, but is pushed out of the way when the held card lands on it', () => {
  const a = card('a', 'g', 0, 0), dropped = card('d', 'g', 0, 300, { pinned: true });
  const layout = createLayout();
  layout.setGraph([a, dropped], [link('a', 'd')], groups('g'));
  layout.hold(a);
  layout.move(a, 60, 0);
  layout.step(1000);
  assert.deepEqual([dropped.x, dropped.y], [0, 300], 'the dropped card is not pulled');
  layout.move(a, 0, 290); // onto the dropped card
  layout.step(1000);
  layout.release(a);
  rest(layout);
  assert.equal(a.x, 0);
  assert.equal(a.y, 290);
  assert.deepEqual(overlappingPairs([a, dropped]), [], 'the card it landed on was pushed aside');
});

test('a drop stays exactly where it was put, and the card it lies on moves aside', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 300, 0);
  const layout = createLayout();
  layout.setGraph([a, b], [], groups('g'));
  layout.hold(a);
  layout.move(a, 300, 0);
  layout.release(a);
  assert.equal(a.x, 300);
  assert.equal(a.y, 0);
  assert.equal(a.pinned, true);
  // The places are final at once; the drawing may still glide there, so the final places are read through placeOf.
  assert.deepEqual(overlappingPairs([a, b].map((n) => layout.placeOf(n))), []);
});

test('a subgroup outline that would cross a sibling makes the sibling room, and the card stays in its group', () => {
  const X = [0, 1, 2].map((i) => card(`x${i}`, 'g', 100 + i * 220, 100, { subgroup: 'x' }));
  const Y = [0, 1, 2].map((i) => card(`y${i}`, 'g', 100 + i * 220, 400, { subgroup: 'y' }));
  const nodes = [...X, ...Y];
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('g'));
  layout.placeAll(nodes);
  rest(layout);
  const drag = X[2];
  layout.hold(drag);
  layout.move(drag, drag.x, 400 - 30);
  layout.release(drag);
  layout.settle(); // the drawing glides to the final places, which are the ones checked
  assert.deepEqual(crossingPairs(nodes, groups('g')), []);
});

test('a new card goes to the free space nearest its repo, and overlaps nothing', () => {
  const repoA = [0, 1, 2].map((i) => card(`a${i}`, 'g', i * 230, 0, { subgroup: 'acme/a' }));
  const repoB = [0, 1].map((i) => card(`b${i}`, 'g', 2000 + i * 230, 0, { subgroup: 'acme/b' }));
  const nodes = [...repoA, ...repoB];
  const fresh = card('new', 'g', 0, 0, { subgroup: 'acme/a' });
  const spot = placeNew(fresh, nodes, groups('g'));
  assert.ok(Math.abs(spot.x - 230) < Math.abs(spot.x - 2115), 'the new card sits by its own repo, not the far one');
  assert.deepEqual(overlappingPairs([...nodes, { ...fresh, ...spot }]), []);
});

test('a new card does not cross another group\'s outline', () => {
  const near = [0, 1].map((i) => card(`h${i}`, 'h', 240 + i * 230, 0));
  const repo = [0, 1].map((i) => card(`g${i}`, 'g', i * 230, 300, { subgroup: 'acme/g' }));
  const fresh = card('new', 'g', 0, 0, { subgroup: 'acme/g' });
  const spot = placeNew(fresh, [...near, ...repo], groups('g', 'h'));
  const placed = { ...fresh, ...spot };
  assert.deepEqual(crossingPairs([...near, ...repo, placed], groups('g', 'h')), []);
});

test('blob titles show the last part of a repo name', () => {
  const nodes = [card('a', 'g', 0, 0, { subgroup: 'acme/rocket' })];
  const titles = blobsFor(nodes, groups('g')).map((b) => b.title);
  assert.ok(titles.includes('rocket'));
});

test('blob pads and the gap are the ones the page draws with', () => {
  assert.equal(GROUP_PAD, 44);
  assert.equal(SUB_PAD, 8);
  assert.equal(GAP, 36);
});

test('framing keeps a readable zoom, or refuses to', () => {
  const size = { width: 1440, height: 900 };
  const near = { x: 0, y: 0, width: W, height: H };
  const far = { x: 6000, y: 2500, width: W, height: H };
  assert.equal(frameBoth(near, far, size, 0.9), null, 'too far apart to frame both at a readable size');
  const pair = frameBoth(near, { x: 500, y: 60, width: W, height: H }, size, 0.9);
  assert.ok(pair && pair.k >= 0.9, 'a near pair frames at a readable size');
  assert.ok(fitRect(far, size, { maxK: 1 }).k > 0);
});

test('edge hints on one edge are spread out and sit on the side of their group', () => {
  const size = { width: 1440, height: 900 };
  const targets = [
    { id: 'a', x: -300, y: 440, w: 120 },
    { id: 'b', x: -300, y: 450, w: 120 },
    { id: 'c', x: -300, y: 460, w: 120 },
    { id: 'far-right', x: 2000, y: 450, w: 120 },
  ];
  const spots = hintSpots(targets, size);
  const left = ['a', 'b', 'c'].map((id) => spots.get(id));
  assert.ok(left.every((p) => p.x === 16), 'they sit on the left edge');
  const ys = left.map((p) => p.y).sort((p, q) => p - q);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] >= 30 + 8, 'hints on one edge do not overlap');
  assert.equal(spots.get('far-right').x, size.width - 16 - 120, 'a group on the right sits on the right edge');
});

test('an edge hint over a card slides along its edge to a clear stretch', () => {
  const size = { width: 1440, height: 900 };
  const card = { x: 0, y: 380, width: 200, height: 140 }; // covers the left edge where the hint wants to go
  const spot = hintSpots([{ id: 'a', x: -300, y: 450, w: 120 }], size, { inset: 0, height: 24, blocked: [card] }).get('a');
  assert.equal(spot.x, 0, 'still flush with the left edge');
  const hit = spot.y < card.y + card.height && card.y < spot.y + 24;
  assert.equal(hit, false, 'and clear of the card');
});

test('edge hints can sit flush with the screen edge', () => {
  const size = { width: 1440, height: 900 };
  const spots = hintSpots([{ id: 'a', x: -300, y: 440, w: 120 }], size, { inset: 0, height: 24 });
  assert.equal(spots.get('a').x, 0);
});

test('a drawn card eases towards its place over frames, and a drop sets every card there at once', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 300, 0);
  const layout = createLayout();
  layout.setGraph([a, b], [], groups('g'));
  layout.hold(a);
  layout.move(a, 150, 0); // a overlaps b; the shorter way out is along x, so b goes right
  layout.step(1000, 16);
  const firstFrame = b.x;
  assert.ok(firstFrame > 300, 'b is on its way');
  let frames = 1;
  while (layout.step(1000, 16)) frames += 1;
  const goalB = b.x;
  assert.ok(goalB > firstFrame, 'b is pushed further than one frame takes it');
  assert.ok(Math.abs(goalB - (300 + (200 + PUSH_AIR - 150))) < 1e-3, 'b is pushed the least it must'); // wayOut leaves 1e-6 px of slack
  assert.ok(frames > 2 && frames < 40, `easing took ${frames} frames`);
  assert.equal(a.x, 150, 'the held card is exact, not eased');
  layout.release(a);
  assert.equal(a.x, 150);
  assert.equal(b.x, goalB, 'a drop sets the pushed card at its place');
});

test('a drop while the cards are still easing sets them at their final places, and saves those', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 300, 0);
  let saved = null;
  const layout = createLayout({ onEnd: () => { saved = savedOf([a, b].map((n) => layout.placeOf(n))); } });
  layout.setGraph([a, b], [], groups('g'));
  layout.hold(a);
  layout.move(a, 150, 0);
  layout.step(1000, 16);
  const place = 300 + (200 + PUSH_AIR - 150);
  assert.ok(b.x > 300 && b.x < place, 'b is still easing');
  layout.release(a);
  assert.ok(Math.abs(layout.placeOf(b).x - place) < 1e-3, 'b is at its place at once');
  assert.ok(Math.abs(saved.b[0] - place) < 1e-3 && saved.b[1] === 0 && saved.b[2] === false && saved.b[3] === 'g/', 'and saved there');
  layout.settle();
  assert.ok(Math.abs(b.x - place) < 1e-3, 'and drawn there once the glide ends');
  assert.equal(layout.busy(), false);
});

test('a card the held card has passed goes back to where it was', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 300, 0);
  const layout = createLayout({ reduced: true });
  layout.setGraph([a, b], [], groups('g'));
  layout.hold(a);
  layout.move(a, 150, 0); // pushes b along x
  layout.step(1000, 16);
  assert.ok(b.x > 300);
  layout.move(a, 800, 0); // past b: b is no longer in the way
  layout.step(1000, 16);
  assert.deepEqual([b.x, b.y], [300, 0]);
});

test('a cancelled drag puts every card back where the drag began', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 300, 0);
  const layout = createLayout({ reduced: true });
  layout.setGraph([a, b], [], groups('g'));
  layout.hold(a);
  layout.move(a, 250, 0);
  layout.step(1000, 16);
  layout.cancel(a);
  assert.deepEqual([a.x, a.y, b.x, b.y], [0, 0, 300, 0]);
  assert.equal(a.pinned, false);
  assert.equal(layout.busy(), false);
});

test('a card with no group floats near the cards it links to, outside every cloud, and a drag keeps it outside', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 300, 0);
  const f = card('f', null, 0, 0), h = card('h', null, 0, 0);
  const layout = createLayout();
  layout.setGraph([a, b, f, h], [link('f', 'a'), link('h', 'f')], groups('g'));
  layout.placeAll([a, b, f, h]);
  rest(layout);
  assert.deepEqual(overlappingPairs([a, b, f, h]), [], 'nothing overlaps');
  assert.deepEqual(floatingInClouds([a, b, f, h], groups('g')), [], 'the cards with no group are outside the cloud');
  assert.ok(Math.hypot(f.x - a.x, f.y - a.y) < 500 && Math.hypot(h.x - a.x, h.y - a.y) < 700, 'they sit near what they link to');
  layout.hold(f);
  layout.move(f, 2000, 0);
  rest(layout);
  layout.release(f);
  rest(layout);
  assert.equal(f.x, 2000);
});

test('a group dragged by its cloud moves exactly with the pointer, and the cloud it meets steps aside', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 220, 0), x = card('x', 'h', 440, 0);
  const layout = createLayout();
  layout.setGraph([a, b, x], [], groups('g', 'h'));
  layout.holdBlob('g');
  layout.moveBlob(150, 0);
  rest(layout);
  assert.equal(a.x, 150, 'the first card is exactly where the pointer put it');
  assert.equal(b.x, 370, 'the second card moved with it, exactly');
  assert.ok(x.x > 440, 'the other group steps aside');
  assert.deepEqual(overlappingPairs([a, b, x]), []);
  layout.releaseBlob();
  rest(layout);
  assert.deepEqual(crossingPairs([a, b, x], groups('g', 'h')), [], 'the clouds do not cross');
  assert.equal(a.pinned, true, 'the moved cards are saved as placed');
});

test('a cloud moved by a whole offset has the same outline, moved by that offset', () => {
  const rects = [{ x: 0, y: 0, width: 200, height: 110 }, { x: 260, y: 40, width: 200, height: 110 }];
  const a = pieceOf(rects, 44).solid;
  const b = pieceOf(rects.map((r) => ({ ...r, x: r.x + 1234.5, y: r.y - 77.25 })), 44).solid;
  assert.ok(Math.abs(b.x - a.x - 1234.5) < 1e-9 && Math.abs(b.y - a.y + 77.25) < 1e-9, 'the centre moved by the offset');
  assert.deepEqual(b.poly, a.poly, 'the outline is the same');
  assert.ok(Math.abs(b.r - a.r) < 1e-9);
});

test('a dropped card that lands back in its group stays where it was dropped, and nothing overlaps', () => {
  const members = [0, 1, 2, 3].map((i) => card(`a${i}`, 'A', 100 + (i % 2) * 220, 100 + Math.floor(i / 2) * 130));
  const layout = createLayout();
  layout.setGraph(members, [], groups('A'));
  layout.hold(members[0]);
  layout.move(members[0], 320, 290);
  layout.release(members[0]);
  rest(layout);
  assert.deepEqual([members[0].x, members[0].y], [320, 290]);
  assert.deepEqual(overlappingPairs(members), []);
});

test('a cancelled cloud drag puts every card back where it began', () => {
  const sa = card('a', 'g', 0, 0, { subgroup: 'r1' }), sb = card('b', 'g', 220, 0, { subgroup: 'r1' });
  const loose = card('l', 'g', 0, 300);
  const layout = createLayout();
  layout.setGraph([sa, sb, loose], [], groups('g'));
  layout.holdBlob('g/r1');
  layout.moveBlob(0, 900);
  rest(layout);
  layout.cancelBlob();
  assert.deepEqual([sa.x, sa.y, sb.x, sb.y, loose.x, loose.y], [0, 0, 220, 0, 0, 300]);
  assert.equal(layout.busy(), false);
});

// Two hints aimed at the same stretch of one edge, with a card on it: each takes its own clear place, and no two cover
// each other, or the card.
test('edge hints aimed at the same stretch never land on each other', () => {
  const size = { width: 1440, height: 900 };
  const card = { x: 0, y: 420, width: 200, height: 170 };
  const below = { x: 0, y: 590, width: 200, height: 170 }; // only the stretch above the first card is free
  const targets = [{ id: 'a', x: -300, y: 440, w: 120 }, { id: 'b', x: -300, y: 440, w: 120 }];
  const spots = hintSpots(targets, size, { inset: 0, height: 30, blocked: [card, below] });
  const a = spots.get('a'), b = spots.get('b');
  const hits = (p, q) => p.x < q.x + 120 && q.x < p.x + 120 && p.y < q.y + 30 && q.y < p.y + 30;
  assert.equal(hits(a, b), false, 'the two hints do not cover each other');
  assert.equal(hits(a, card), false, 'the first hint is clear of the card');
  assert.equal(hits(b, card), false, 'the second hint is clear of the card');
});

test('a hint with no free place is left out, not put over what may not be covered', () => {
  const size = { width: 480, height: 800 };
  const pill = { x: 0, y: 0, width: 480, height: 40 }; // takes the whole top edge
  const targets = [{ id: 'up', x: 240, y: -500, w: 120 }, { id: 'down', x: 240, y: 2000, w: 120 }];
  const spots = hintSpots(targets, size, { inset: 0, height: 24, keep: [pill] });
  assert.deepEqual([...spots.keys()], ['down']);
});

test('a hint takes a free place only a few px wide, between two things it may not cover', () => {
  const size = { width: 480, height: 800 };
  const pill = { x: 0, y: 0, width: 187, height: 40 }; // with the controls at 270, an 80 px hint fits from 187 to 190
  const spot = hintSpots([{ id: 'a', x: 192, y: -400, w: 80 }], size, { inset: 0, height: 24, avoid: { right: 210, top: 190 }, keep: [pill] }).get('a');
  assert.ok(spot, 'the hint is shown');
  assert.ok(spot.x >= 187 && spot.x <= 190 && spot.y === 0, `at ${spot.x}, ${spot.y}`);
});

// A hint pushed along the right edge by a card below it stays out of the top-right corner the controls take.
test('an edge hint slid along the right edge stays clear of the corner controls', () => {
  const size = { width: 1440, height: 900 };
  const card = { x: 1240, y: 190, width: 200, height: 710 }; // blocks everything under the controls; only above is free
  const spot = hintSpots([{ id: 'a', x: 2000, y: 170, w: 120 }], size, { inset: 0, height: 24, avoid: { right: 210, top: 190 }, blocked: [card] }).get('a');
  const inCorner = spot.x + 120 > size.width - 210 && spot.y < 190;
  assert.equal(inCorner, false, `not under the zoom buttons and minimap (at ${spot.x}, ${spot.y})`);
});

// A card with no group that a drag's cloud grows over moves out during the drag, the shortest way, not on the drop.
test('a card with no group a card drag pushes into a cloud moves out during the drag, not on the drop', () => {
  const a = card('a', 'g', 0, 0), b = card('b', 'g', 0, 600), c = card('c', 'g', 500, 0), f = card('f', null, 450, 600);
  const nodes = [a, b, c, f];
  const layout = createLayout();
  layout.setGraph(nodes, [], groups('g'));
  assert.deepEqual(floatingInClouds(nodes, groups('g')), [], 'it starts outside the cloud');
  layout.hold(c);
  layout.move(c, 500, 900);
  rest(layout);
  assert.deepEqual(floatingInClouds(nodes, groups('g')), [], 'during the drag it is outside the cloud');
  assert.deepEqual(overlappingPairs(nodes), [], 'and nothing overlaps');
});

// Codex's round 3 inputs, as they were given: no subgroups, and a card with no group that the person pinned.
const bare = (id, group, x, y, width = 240, pinned = false) => ({ id, group, x, y, width, height: 120, pinned });

test('a pinned card with no group just outside a cloud: the cloud grows, moves clear of it, and nothing overlaps', () => {
  const nodes = [bare('g', 'a', 0, 0), bare('f', null, 375, 0, 240, true)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('a'));
  layout.separate();
  const before = nodes.map((n) => ({ ...n }));
  nodes[0].width = 496;
  layout.setGraph(nodes, [], groups('a'));
  layout.separate();
  assert.deepEqual(newOverlaps(before, nodes, groups('a')), []);
});

test('a card with no group dropped inside one cloud: that cloud may grow round it, but another cloud grows clear of it', () => {
  const nodes = [bare('a1', 'a', 0, -200), bare('a2', 'a', 0, 200), bare('f', null, 0, 0, 240, true), bare('b1', 'b', 405, 0, 240, true)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('a', 'b'));
  layout.separate();
  const before = nodes.map((n) => ({ ...n }));
  nodes[3].width = 496;
  layout.setGraph(nodes, [], groups('a', 'b'));
  layout.separate();
  assert.deepEqual(newOverlaps(before, nodes, groups('a', 'b')), []);
});

test('exact reproduction 1: the middle of three clouds widens between pinned outer ones, and no two clouds cross', () => {
  const three = groups('a', 'b', 'c');
  const nodes = [
    bare('a0', 'a', 0, 0, 240, true), bare('a200', 'a', 0, 200, 240, true),
    bare('b0', 'b', 480, 0), bare('b200', 'b', 480, 200),
    bare('c0', 'c', 960, 0, 240, true), bare('c200', 'c', 960, 200, 240, true),
  ];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], three);
  assert.deepEqual(crossingPairs(nodes, three), []);
  nodes[2].width = nodes[3].width = 496;
  layout.setGraph(nodes, [], three);
  layout.separate();
  assert.deepEqual(crossingPairs(nodes, three), []);
});

// Codex's round 4 checker inputs: a detached subgroup, and a refresh that removes part of a cloud.
test('codex 4: a refresh that removes a bundle from a cloud does not hide the crossing that cloud still makes', () => {
  const b = (id, group, x, y) => ({ id, group, subgroup: null, x, y, width: 240, height: 120, pinned: true });
  const before = [b('a1', 'G', 0, 0), b('a2', 'G', 0, 350), b('c', 'H', 350, 0)];
  const after = [before[0], before[2]];
  assert.deepEqual(newOverlaps(before, after, groups('G', 'H')), ['G|H']);
});

// Two clouds that do not cross, closer than BLOB_GAP but farther than twice the margin, and a card elsewhere that grows: on
// a refresh they are compared on their curves, and that gap is not too close. Nothing moves.
test('two clouds closer than BLOB_GAP and not crossing do not move when a card elsewhere grows', () => {
  const nodes = [bare('a', 'G', 0, 0), bare('b', 'H', 394, 0), bare('c', 'K', 2000, 0)];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('G', 'H', 'K'));
  layout.separate();
  Object.assign(nodes[1], { x: 397, y: -34 }); // as saved by hand: a settle keeps more air than this
  const outs = realOutlines(nodes, groups('G', 'H', 'K'));
  const gap = drawnGap(outs.find((o) => o.id === 'G'), outs.find((o) => o.id === 'H'));
  assert.ok(gap > 10 && gap < BLOB_GAP, `the clouds are ${gap.toFixed(1)} px apart: more than twice the margin, less than BLOB_GAP`);
  const before = nodes.map((n) => ({ ...n }));
  for (const n of nodes) n.changed = false; // the canvas gives each bundle its own flag on every show
  nodes[2].height = 170;
  layout.setGraph(nodes, [], groups('G', 'H', 'K'));
  layout.separate();
  assert.deepEqual(nodes.map(({ x, y }) => [x, y]), before.map(({ x, y }) => [x, y]));
});

// Codex 16.3: the air a changed cloud keeps comes on top of what its samples may miss of its curve. Two tickets, each with a
// stack loop: the second gets a fourth PR and grows towards the first, which is pinned.
test('a big cloud that grew keeps BLOB_GAP of drawn air from the cloud beside it', () => {
  const nodes = [bare('a', 'a', 0, 0, 652, true), bare('b', 'b', 631, 752, 652, true)];
  nodes[0].height = 585;
  nodes[1].height = 444;
  const all = groups('a', 'b');
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], all);
  layout.separate();
  for (const n of nodes) n.changed = false;
  nodes[1].height = 585;
  layout.setGraph(nodes, [], all);
  layout.separate();
  const [a, b] = realOutlines(nodes, all);
  assert.ok(drawnGap(a, b) >= BLOB_GAP, `the drawn gap is ${drawnGap(a, b).toFixed(2)} px`);
});

// Codex round 2, P1 and P2: a card grows in a refresh. A loose card keeps BLOB_GAP of drawn air from a subgroup's cloud, and a
// subgroup moves only as a whole, so its members keep their places among one another.
const cardAt = (id, subgroup, x, y, width = 240) => ({ id, group: 'G', subgroup, x, y, width, height: 110, pinned: false });
const rectOfCard = (m) => ({ x: m.x - m.width / 2, y: m.y - m.height / 2, width: m.width, height: m.height });
function refreshAfterGrowth(nodes, id, width) {
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('G'));
  layout.separate();
  rest(layout);
  nodes.find((m) => m.id === id).width = width;
  layout.setGraph(nodes, [], groups('G'));
  layout.separate();
  rest(layout);
  return nodes;
}

test('codex 2 P1: a card that grows pushes a loose card next to a subgroup clear of its cloud, 24 px of drawn air', () => {
  const nodes = refreshAfterGrowth([cardAt('A', null, 0, 0), cardAt('B', null, 371, 0), cardAt('C', 'S', 396, 186)], 'A', 492);
  const cloudS = outlineOf('G/S', 'G', [rectOfCard(nodes[2])], SUB_PAD);
  const gap = drawnGap(flatOutline('B', rectOfCard(nodes[1])), cloudS);
  assert.ok(gap >= BLOB_GAP, `B is ${gap.toFixed(2)} px from the drawn cloud of S, not ${BLOB_GAP}`);
});

test('codex 2 P2: a card that grows pushes a subgroup as a whole: its two members keep their places among one another', () => {
  const nodes = refreshAfterGrowth([cardAt('A', null, 0, 0), cardAt('B', 'S', 371, 0), cardAt('C', 'S', 700, 0)], 'A', 492);
  const [b, c] = [nodes[1], nodes[2]];
  assert.equal(c.x - b.x, 329, `B and C were 329 px apart; now ${c.x - b.x} px`);
  assert.equal(c.y - b.y, 0, 'and level with one another');
  const cloudS = outlineOf('G/S', 'G', [rectOfCard(b), rectOfCard(c)], SUB_PAD);
  const gap = drawnGap(flatOutline('A', rectOfCard(nodes[0])), cloudS);
  assert.ok(gap >= BLOB_GAP, `A is ${gap.toFixed(2)} px from the drawn cloud of S, not ${BLOB_GAP}`);
});

// Codex round 3, P2 (input order): the places a refresh gives must not depend on the order the bundles come in.
test('codex 3 order: a refresh gives the same places whichever order the bundles come in', () => {
  const refreshed = (reversed) => {
    const nodes = [cardAt('A', 'S', 0, 0), cardAt('B', 'S', 300, 27.25), cardAt('C', null, 150, 500), cardAt('D', null, 1500, 0)];
    const layout = createLayout({ reduced: true });
    layout.setGraph(nodes, [], groups('G'));
    layout.separate();
    rest(layout);
    const c = nodes[2];
    layout.hold(c);
    layout.move(c, 150, 100);
    rest(layout);
    layout.release(c);
    rest(layout);
    nodes[3].height = 120;
    layout.setGraph(reversed ? [...nodes].reverse() : nodes, [], groups('G'));
    layout.separate();
    rest(layout);
    return nodes;
  };
  const forward = refreshed(false), backward = refreshed(true);
  for (const [i, n] of forward.entries()) {
    const m = backward[i];
    assert.ok(Math.hypot(n.x - m.x, n.y - m.y) < 0.5, `${n.id} is at ${n.x.toFixed(2)}, ${n.y.toFixed(2)} in one order and ${m.x.toFixed(2)}, ${m.y.toFixed(2)} in the other`);
  }
});

// Codex round 3, P2 (shrink): a card that only shrinks is not placed first, so the card under a growing one moves no further than it must.
test('codex 3 shrink: a card that shrinks beside a growing one does not send the card under the grown one far away', () => {
  const top = { id: 'top', group: 'G', subgroup: null, x: 0, y: 0, width: 240, height: 100, pinned: false };
  const under = { id: 'under', group: 'G', subgroup: null, x: 0, y: 130, width: 240, height: 100, pinned: false };
  const last = { id: 'last', group: 'G', subgroup: null, x: 0, y: 260, width: 240, height: 120, pinned: false };
  const nodes = [top, under, last];
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, [], groups('G'));
  layout.separate();
  rest(layout);
  top.height = 220;
  last.height = 100;
  layout.setGraph(nodes, [], groups('G'));
  layout.separate();
  rest(layout);
  assert.ok(under.y - 50 >= top.y + 110 + PUSH_AIR, `under is not PUSH_AIR clear of the grown top: ${under.y}`);
  assert.ok(under.y - 130 <= 60, `under moved too far: from 130 to ${under.y.toFixed(2)}`);
  assert.ok(last.y - 260 <= 60, `last moved too far: from 260 to ${last.y.toFixed(2)}`);
});
