// The card sweep, seeds 1 to 10 (seeds 11 to 20 are in sweep-b.test.js), and one card dragged through the 16-card cluster.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOB_GAP, createLayout, PUSH_AIR, piecesOf, rectOf, separation, solidOf } from '../../web/layout.js';
import { installDom } from './fake-dom.js';
import { drawnGap, flatOutline, outlineOf } from './outlines.js';
import { layoutNode, makeBoard } from './sweep-board.js';
import { runAndCheck } from './sweep-cards.js';
import { settle } from './sweep-helpers.js';

const env = installDom();
const TOLERANCE = 2; // px a card may go beyond its shortest way out of a cloud
const STEPS = [2, 10, 40]; // px per pointer move: slow, normal, fast

// Where the 16-card cluster sits: loose in the centre group, in a subgroup of it, or in the team view's centre group.
const CASES = {
  loose: { group: 'my-in-progress', subgroup: null, centre: 'my-in-progress' },
  subgroup: { group: 'my-in-progress', subgroup: 'PR back on me', centre: 'my-in-progress' },
  team: { group: 'team-in-progress', subgroup: null, centre: 'team-in-progress' },
};

test('seeds 1 to 10: placed, dragged card by card, saved, shown again, and given new cards', () => {
  runAndCheck(env, Array.from({ length: 10 }, (_, i) => i + 1));
});

const touches = (c, m) => Math.abs(c.x - m.x) < (c.width + m.width) / 2 + PUSH_AIR && Math.abs(c.y - m.y) < (c.height + m.height) / 2 + PUSH_AIR;
const moved = (m, start) => Math.hypot(m.x - start.get(m).x, m.y - start.get(m).y);

// The board with the cluster placed, and the card to drag: the cluster's leftmost card.
function arrange(variant) {
  const { group, subgroup, centre } = CASES[variant];
  const board = makeBoard(1);
  const clusterIds = new Set(board.nodes.filter((n) => n.title.startsWith('rocket change')).map((n) => n.id));
  for (const n of board.nodes) if (clusterIds.has(n.id)) Object.assign(n, { group, subgroup });
  const groups = variant === 'team' ? [...board.groups, { id: 'team-in-progress', title: 'In Progress/TODO' }] : board.groups;
  const nodes = board.nodes.map(layoutNode);
  const layout = createLayout({ reduced: true, centre });
  layout.setGraph(nodes, board.links, groups);
  layout.placeAll(nodes);
  settle(layout);
  const cluster = nodes.filter((n) => clusterIds.has(n.id));
  assert.equal(cluster.length, 16);
  assert.equal(new Set(cluster.map((n) => `${n.group}/${n.subgroup}`)).size, 1, 'the 16 cards are one dense cluster');
  const card = cluster.reduce((a, b) => (b.x < a.x ? b : a));
  const followers = new Set(board.links.filter((l) => l.source === card.id || l.target === card.id)
    .map((l) => (l.source === card.id ? l.target : l.source)));
  const start = new Map(nodes.map((n) => [n, { x: n.x, y: n.y }]));
  return {
    nodes, groups, layout, card, followers, start, y: card.y,
    right: Math.max(...cluster.map((n) => n.x + n.width / 2)),
  };
}

// The pointer moves right, through the cluster and out, until the card is past it and touches no card's start place.
// Returns the x it stopped at.
function sweepOut(s, step) {
  const { layout, card, y, start } = s;
  const atStart = (m) => ({ ...m, x: start.get(m).x, y: start.get(m).y });
  layout.hold(card);
  for (let x = card.x + step; ; x += step) {
    layout.move(card, x, y);
    settle(layout);
    if (x > s.right && !s.nodes.some((m) => m !== card && touches({ ...card, x }, atStart(m)))) return x;
    assert.ok(x < s.right + 5000, 'the drag never got clear of the cluster');
  }
}

// The clouds of the final board: each body and away cloud, with its bundles.
const cloudsOf = (s) => piecesOf(s.nodes, s.groups)
  .filter((p) => p.kind === 'body' || p.kind === 'away')
  .map((p) => ({ members: p.bundles, pad: p.pad, solid: solidOf(p.bundles.map(rectOf), p.pad), outline: outlineOf(p.id, null, p.bundles.map(rectOf), p.pad) }));
const solidAt = (m, x, y) => solidOf([rectOf({ ...m, x, y })], 0);
const shiftOf = (m, start) => [m.x - start.get(m).x, m.y - start.get(m).y];
// The vector a body moved by, when every card of it (but the dropped one) moved by that same vector; null otherwise.
function wholeMoveOf(s, group) {
  const body = s.nodes.filter((n) => n.group === group && n !== s.card);
  if (!body.length) return null;
  const v = shiftOf(body[0], s.start);
  if (Math.hypot(...v) <= 0.5) return null;
  return body.every((n) => {
    const w = shiftOf(n, s.start);
    return Math.hypot(w[0] - v[0], w[1] - v[1]) <= 0.5;
  }) ? v : null;
}
// The way out of the clouds for a body as one piece: its cards' start rectangles as one solid, pushed out of the other clouds.
function bodyWayOf(s, group, clouds) {
  const body = s.nodes.filter((n) => n.group === group && n !== s.card);
  const own = clouds.find((c) => c.members.includes(body[0]));
  const solid = solidOf(body.map((n) => rectOf({ ...n, ...s.start.get(n) })), own.pad);
  const pushes = clouds.filter((c) => c !== own).map((c) => separation(solid, c.solid, PUSH_AIR)).filter(Boolean);
  return Math.max(0, ...pushes.map((v) => Math.hypot(...v)));
}
// The clouds that cover a card's start, with the usual air. A card's own cloud does not count.
const coveringOf = (s, m, clouds) => clouds.filter((c) => !c.members.includes(m)
  && separation(solidAt(m, s.start.get(m).x, s.start.get(m).y), c.solid, PUSH_AIR));

for (const variant of Object.keys(CASES)) {
  for (const step of STEPS) {
    test(`${variant}, ${step} px steps: a card dragged through the cluster and dropped out in the open leaves untouched cards where they were, or just outside a cloud that now covers their start`, () => {
      const s = arrange(variant);
      const atX = sweepOut(s, step);
      s.layout.release(s.card);
      settle(s.layout);
      assert.ok(Math.abs(s.card.x - atX) < 0.5 && Math.abs(s.card.y - s.y) < 0.5, 'the card is dropped at the pointer');
      const clouds = cloudsOf(s);
      const rest = s.nodes.filter((m) => m !== s.card && !s.followers.has(m.id) && !touches(s.card, { ...m, ...s.start.get(m) }));
      const free = rest.filter((m) => coveringOf(s, m, clouds).length === 0);
      const covered = rest.filter((m) => !free.includes(m));
      assert.ok(free.length >= 15, `${free.length} untouched cards have a free start, so the check is not empty`);
      // A body that holds a covered card may move as one piece, by one vector: then it may go no further than its own way out.
      const bodies = [...new Set(covered.map((m) => m.group).filter((g) => g != null))].filter((g) => wholeMoveOf(s, g));
      for (const g of bodies) {
        const v = wholeMoveOf(s, g), way = bodyWayOf(s, g, clouds);
        assert.ok(Math.hypot(...v) <= way + TOLERANCE, `${g} moved ${Math.hypot(...v).toFixed(1)} px as one piece, its shortest way out as one piece is ${way.toFixed(1)} px`);
      }
      // A free card may move only with such a body: the same vector, the whole body moved, and the body holds a covered card.
      for (const m of free) {
        if (moved(m, s.start) < 0.5) continue;
        assert.ok(bodies.includes(m.group), `${m.id} has a free start and moved ${moved(m, s.start).toFixed(1)} px, not with a whole body that holds a covered card`);
      }
      if (variant !== 'subgroup') assert.ok(covered.some((m) => m.id === 'f4'), 'f4, a loose card, has its start covered by the final cloud');
      for (const m of covered) {
        // The drawn gap, as random-boards measures it: a card outside a cloud keeps BLOB_GAP of drawn air from it.
        assert.ok(clouds.every((c) => c.members.includes(m) || drawnGap(flatOutline(m.id, rectOf(m)), c.outline) >= BLOB_GAP), `${m.id} ends outside every cloud`);
        if (bodies.includes(m.group)) continue; // its body moved as one piece, bounded above
        const at = s.start.get(m);
        const way = Math.max(...coveringOf(s, m, clouds).map((c) => Math.hypot(...separation(solidAt(m, at.x, at.y), c.solid, PUSH_AIR))));
        assert.ok(moved(m, s.start) <= way + TOLERANCE, `${m.id} moved ${moved(m, s.start).toFixed(1)} px, its shortest way out is ${way.toFixed(1)} px`);
      }
    });

    test(`${variant}, ${step} px steps: dragged through and back to its start, then dropped there, everything is back where it started`, () => {
      const s = arrange(variant);
      const endX = sweepOut(s, step);
      const startX = s.start.get(s.card).x;
      for (let x = endX - step; x > startX; x -= step) {
        s.layout.move(s.card, x, s.y);
        settle(s.layout);
      }
      s.layout.move(s.card, startX, s.y);
      settle(s.layout);
      s.layout.release(s.card);
      settle(s.layout);
      const off = s.nodes.filter((m) => moved(m, s.start) > 0.5).map((m) => `${m.id} moved ${moved(m, s.start).toFixed(1)} px`);
      assert.deepEqual(off, [], 'every card, the dragged one too, is back where it started');
    });
  }
}
