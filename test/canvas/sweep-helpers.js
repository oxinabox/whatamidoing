// Shared by the sweeps: running the layout to rest the way the frames do, the checks every settled board passes, what
// is drawn (read back from the canvas's own blob list), and a store in memory.
/* global process */
import assert from 'node:assert/strict';
import { BLOB_GAP, blobsFor, createLayout, PUSH_AIR, piecesOf, rectOf, separation, solidOf } from '../../web/layout.js';
import { createCanvas } from '../../web/canvas.js';
import { insidePolygon } from '../../web/blobs.js';
import { crossingPairs, curveOf, drawnGap, flatOutline, outlineOf, realOutlines } from './outlines.js';
import { cloudlessGroups, floatingInClouds, layoutNode, makeBoard, overlappingPairs } from './sweep-board.js';

export const LAYOUT_MS = 4; // the canvas gives the layout this much of each frame
export const CALL_MS = 500; // one layout call may not take longer than this: a runaway, not a frame budget (the slowest seen is about 30 ms). Its CPU time counts V8's own threads too.
// The CPU time this process has used, in ms. A busy computer makes wall-clock time longer; the work a call does does not change.
export const cpuMs = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

// Runs the layout's work until it is at rest, one call at a time, as the frames do. Returns the longest call in ms.
export function settle(layout) {
  let longest = 0;
  for (let guard = 0; ; guard++) {
    const t0 = cpuMs();
    const busy = layout.step(LAYOUT_MS);
    longest = Math.max(longest, cpuMs() - t0);
    if (!busy) return longest;
    assert.ok(guard < 100000, 'the layout never came to rest');
  }
}

// The checks every settled board must pass: no card overlaps another, no two clouds cross (`min` is the fewest cards a cloud
// needs to be checked), and every group with cards has its cloud.
export function assertSettled(nodes, groups, label, { min = 2 } = {}) {
  assert.deepEqual(overlappingPairs(nodes), [], `${label}: cards overlap`);
  assert.deepEqual(crossingPairs(nodes, groups, min), [], `${label}: outlines cross`);
  assert.deepEqual(cloudlessGroups(nodes, groups), [], `${label}: a group with cards has no cloud`);
}

// The cards a drawn outline holds: the ones whose centres are on its rects.
export const cardsOf = (nodes, blob) => nodes.filter((n) => blob.rects.some((r) => Math.abs(r.x + r.width / 2 - n.x) < 0.5
  && Math.abs(r.y + r.height / 2 - n.y) < 0.5));

// Every pair that touches, two drawn outlines (one-card ones too) or two cards, each with the cards of both.
export function touchingPairs(nodes, groups) {
  const blobs = new Map(blobsFor(nodes, groups).map((b) => [b.id, cardsOf(nodes, b)]));
  return new Map([
    ...crossingPairs(nodes, groups, 1).map((p) => [p.split('|').sort().join('|'), { cards: p.split('|').flatMap((id) => blobs.get(id)) }]),
    ...overlappingPairs(nodes).map((p) => [p, { cards: nodes.filter((n) => p.split('+').includes(n.id)) }]),
  ]);
}
// Of the pairs touching now, the ones a drag may not leave: they did not touch before it, or a card of theirs has moved
// from where `start` had it.
export function faultsOf(before, now, start) {
  const moved = (n) => Math.hypot(n.x - start.get(n).x, n.y - start.get(n).y) > 1e-6;
  return [...now].filter(([pair, { cards }]) => !before.has(pair) || cards.some(moved)).map(([pair]) => pair);
}

// Cards with no group are outside every cloud.
export function assertFloatingPlaced(nodes, groups, label) {
  assert.deepEqual(floatingInClouds(nodes, groups), [], `${label}: a card with no group is inside a cloud`);
}

// What is drawn, checked against the drawing alone, not against the rule that made it. Each card's centre lies inside the
// outline of its own group, or of its own subgroup. It lies in no other group's outline, and in no other subgroup's outline
// of its group. A subgroup's cards lie inside its group's outline.
export function assertDrawn(nodes, groups, label) {
  assert.deepEqual([...drawnFaults(nodes, groups).keys()], [], `${label}: drawn wrongly`);
}
// What is drawn wrongly, each fault with the cards it is about, so faultsOf() can compare before and after a drag.
export function drawnFaults(nodes, groups) {
  const faults = new Map();
  const blobs = blobsFor(nodes, groups);
  const outlines = realOutlines(nodes, groups);
  const polyOf = new Map(outlines.map((o) => [o.id, curveOf(o).poly]));
  const inside = (p, id) => {
    const poly = polyOf.get(id);
    if (!poly) return false;
    let hit = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) hit = !hit;
    }
    return hit;
  };
  for (const n of nodes) {
    if (n.group == null) continue;
    const ids = blobs.map((b) => b.id).filter((id) => inside({ x: n.x, y: n.y }, id));
    const own = `${n.group}/${n.subgroup}`;
    const foreign = blobs.filter((b) => ids.includes(b.id) && (b.group !== n.group || (b.parent !== null && b.id !== own)));
    for (const b of foreign) faults.set(`${n.id} is drawn inside ${b.id}`, { kind: 'foreign', cards: [n, ...cardsOf(nodes, b)] });
    const drawnHome = ids.includes(n.group) || (n.subgroup != null && ids.includes(own));
    if (!drawnHome) faults.set(`${n.id} is not inside its own cloud`, { kind: 'home', cards: [n] });
  }
  for (const b of blobs) {
    if (b.parent === null || !b.rects.length) continue;
    const outside = b.rects.some((r) => !inside({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, b.parent));
    if (outside) faults.set(`subgroup ${b.id} is outside its group`, { kind: 'outside', cards: cardsOf(nodes, b) });
  }
  return faults;
}

// A store in memory with the browser's getItem and setItem.
export function memoryStorage() {
  const map = new Map();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)) };
}

// The canvas, on a real store: shows the board, runs its frames, and reports each card's centre as the page draws it,
// and the blob list it was given last. Returns the longest single frame's layout work in ms.
export function mount(env, storage, board) {
  const root = env.newRoot();
  let blobs = [];
  const canvas = createCanvas({
    root,
    renderCard: (data) => {
      const el = env.document.createElement('a');
      el.className = 'card';
      el.size = { width: data.width, height: data.height };
      el.textContent = data.id;
      return el;
    },
    createLinks: () => ({ update() {} }),
    createBlobs: () => ({ update(list) { blobs = list; } }),
    storage,
    reduced: true,
  });
  canvas.show(board);
  let longest = 0, t = 0;
  for (let guard = 0; env.pending() && guard < 20000; guard++) {
    const t0 = cpuMs();
    env.flush((t += 16));
    longest = Math.max(longest, cpuMs() - t0);
  }
  const cards = root.children[0].children.find((c) => c.className === 'canvas-bundles');
  // Each bundle's centre, as the page draws it: its element's place and size.
  const at = new Map();
  for (const s of cards.children) {
    const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(s.style.transform);
    at.set(s.dataset.bundle, { x: Number(m[1]) + s.offsetWidth / 2, y: Number(m[2]) + s.offsetHeight / 2 });
  }
  return { at, longest, blobs };
}

// What the page draws over itself, by drawn outlines: two cards that overlap, two clouds that cross (one-card ones too),
// and a card with no group that a cloud's drawn outline covers. Pairs are 'a+b', 'A|B' and 'card>cloud'.
export function drawnOverlaps(nodes, groups) {
  const out = new Set([...overlappingPairs(nodes), ...crossingPairs(nodes, groups, 1)]);
  const clouds = realOutlines(nodes, groups);
  for (const n of nodes.filter((m) => m.group == null)) {
    const x0 = n.x - n.width / 2, y0 = n.y - n.height / 2;
    // A cloud whose box is further than 10 px from the card cannot reach it: its curve is only looked at when it could.
    for (const c of clouds) {
      const near = c.box.x0 - 10 <= x0 + n.width && x0 <= c.box.x1 + 10 && c.box.y0 - 10 <= y0 + n.height && y0 <= c.box.y1 + 10;
      if (near && coversRect(curveOf(c).poly, n)) out.add(`${n.id}>${c.id}`);
    }
  }
  return out;
}

// Whether a drawn outline and a card's rectangle share any point: a corner of one inside the other, or an edge crossing.
function coversRect(poly, n) {
  const x0 = n.x - n.width / 2, y0 = n.y - n.height / 2;
  if (poly.some(([x, y]) => x > x0 && x < x0 + n.width && y > y0 && y < y0 + n.height)) return true;
  for (let i = 0; i <= 4; i++) for (let j = 0; j <= 4; j++) {
    if (insidePolygon([x0 + (n.width * i) / 4, y0 + (n.height * j) / 4], poly)) return true;
  }
  return false;
}

// The overlaps a refresh leaves that it made: each one either did not overlap before, or a card in it moved, resized or
// changed group, or a cloud in it draws a different outline. The one allowed overlap is a pinned card with no group that
// lay inside its group's body before the refresh and has not moved: that group's clouds may cover it. Returns the pairs
// that break this.
export function newOverlaps(before, after, groups) {
  const was = new Map(before.map((n) => [n.id, n]));
  const now = new Map(after.map((n) => [n.id, n]));
  const moved = (id) => {
    const b = was.get(id), a = now.get(id);
    return !b || !a || Math.abs(a.x - b.x) > 0.01 || Math.abs(a.y - b.y) > 0.01 || a.width !== b.width || a.height !== b.height
      || a.group !== b.group || (a.subgroup ?? null) !== (b.subgroup ?? null);
  };
  const shape = (outlines) => new Map(outlines.map((c) => [c.id, JSON.stringify(curveOf(c).poly.map(([x, y]) => [Math.round(x * 100), Math.round(y * 100)]))]));
  const beforeOutlines = realOutlines(before, groups);
  const beforeOutline = shape(beforeOutlines);
  const beforeClouds = new Map(beforeOutlines.map((c) => [c.id, curveOf(c).poly]));
  const afterOutlines = realOutlines(after, groups);
  const afterOutline = shape(afterOutlines);
  const groupOf = new Map(afterOutlines.map((c) => [c.id, c.parent ?? c.id]));
  // A cloud is changed when its drawn outline differs: a card in it moved, joined or left, or it grew or shrank.
  const changed = (cloud) => beforeOutline.get(cloud) !== afterOutline.get(cloud);
  const beforePairs = drawnOverlaps(before, groups);
  return [...drawnOverlaps(after, groups)].filter((pair) => {
    if (pair.includes('>')) {
      const [card, cloud] = pair.split('>');
      const b = was.get(card);
      const body = groupOf.get(cloud);
      if (b?.pinned && !moved(card) && beforeClouds.has(body) && insidePolygon([b.x, b.y], beforeClouds.get(body))) return false;
      return !beforePairs.has(pair) || moved(card) || changed(cloud);
    }
    if (pair.includes('|')) return !beforePairs.has(pair) || pair.split('|').some(changed);
    return !beforePairs.has(pair) || pair.split('+').some(moved);
  });
}

// The sweeps of a card through a 16-card cluster (sweep.test.js for loose and subgroup, sweep-team.test.js for team) share these:
// the board with the cluster, the drag through it, the clouds of the final board, and the checks on where the cards end up.
export const TOLERANCE = 2; // px a card may go beyond its shortest way out of a cloud
export const STEPS = [2, 10, 40]; // px per pointer move: slow, normal, fast
// The layout tries a limited set of directions, so a body it moves as one piece may end this far over its shortest way out
// (measured: up to 6.5 px over, in the team sweep, by a search in 1 px and 5 degree steps).
export const BODY_SLACK = 7; // px
// Where the 16-card cluster sits: loose in the centre group, in a subgroup of it, or in the team view's centre group.
export const CASES = {
  loose: { group: 'my-in-progress', subgroup: null, centre: 'my-in-progress' },
  subgroup: { group: 'my-in-progress', subgroup: 'PR back on me', centre: 'my-in-progress' },
  team: { group: 'team-in-progress', subgroup: null, centre: 'team-in-progress' },
};

export const touches = (c, m) => Math.abs(c.x - m.x) < (c.width + m.width) / 2 + PUSH_AIR && Math.abs(c.y - m.y) < (c.height + m.height) / 2 + PUSH_AIR;
export const movedFrom = (m, start) => Math.hypot(m.x - start.get(m).x, m.y - start.get(m).y);

// The board with the cluster placed, and the card to drag: the cluster's leftmost card.
export function arrange(variant) {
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
export function sweepOut(s, step) {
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
export const cloudsOf = (s) => piecesOf(s.nodes, s.groups)
  .filter((p) => p.kind === 'body' || p.kind === 'away')
  .map((p) => ({ members: p.bundles, pad: p.pad, solid: solidOf(p.bundles.map(rectOf), p.pad), outline: outlineOf(p.id, null, p.bundles.map(rectOf), p.pad) }));
export const solidAt = (m, x, y) => solidOf([rectOf({ ...m, x, y })], 0);
export const shiftOf = (m, start) => [m.x - start.get(m).x, m.y - start.get(m).y];
// The vector a body moved by, when every card of it (but the dropped one) moved by that same vector; null otherwise.
export function wholeMoveOf(s, group) {
  const body = s.nodes.filter((n) => n.group === group && n !== s.card);
  if (!body.length) return null;
  const v = shiftOf(body[0], s.start);
  if (Math.hypot(...v) <= 0.5) return null;
  return body.every((n) => {
    const w = shiftOf(n, s.start);
    return Math.hypot(w[0] - v[0], w[1] - v[1]) <= 0.5;
  }) ? v : null;
}
// Whether a body moved as one piece could have moved less: searched plainly, in each direction (every 5 degrees), for a distance
// shorter than `move - BODY_SLACK` at which its drawn outline is BLOB_GAP clear of every other cloud and loose card at once.
// Returns the least such distance found, or null when none clears.
export function shorterWayOf(s, group, clouds, move) {
  const body = s.nodes.filter((n) => n.group === group && n !== s.card);
  const own = clouds.find((c) => c.members.includes(body[0]));
  const start = outlineOf(group, null, body.map((n) => rectOf({ ...n, ...s.start.get(n) })), own.pad);
  // An obstacle whose box is further from the body's start than the move and the gap cannot come within the gap of the body.
  const reach = move + BLOB_GAP;
  const within = (box) => box.x0 < start.box.x1 + reach && box.x1 > start.box.x0 - reach
    && box.y0 < start.box.y1 + reach && box.y1 > start.box.y0 - reach;
  const nearClouds = clouds.filter((c) => c !== own && within(c.outline.box));
  const boxOf = (r) => ({ x0: r.x, x1: r.x + r.width, y0: r.y, y1: r.y + r.height });
  const looseNear = s.nodes.filter((n) => n.group == null && within(boxOf(rectOf(n))));
  const near = [...nearClouds.map((c) => c.outline), ...looseNear.map((n) => flatOutline(n.id, rectOf(n)))];
  // A cloud's outline holds each of its cards, and a loose card is its own rectangle: so a body card within BLOB_GAP of one of
  // these rectangles is within BLOB_GAP of the outline too, and that position is refused without drawing the outline.
  const holds = [...nearClouds.flatMap((c) => c.members.map(rectOf)), ...looseNear.map(rectOf)];
  const gapRects = (a, b) => Math.hypot(Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width)), Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height)));
  const clearAt = (t, a) => {
    const rects = body.map((n) => {
      const r = rectOf({ ...n, ...s.start.get(n) });
      return { ...r, x: r.x + t * Math.cos(a), y: r.y + t * Math.sin(a) };
    });
    if (rects.some((r) => holds.some((h) => gapRects(r, h) < BLOB_GAP))) return false;
    const outline = outlineOf(group, null, rects, own.pad);
    return near.every((o) => drawnGap(outline, o) >= BLOB_GAP);
  };
  let least = move - BODY_SLACK;
  for (let deg = 0; deg < 360; deg += 5) {
    const a = (deg * Math.PI) / 180;
    for (let t = 0; t < least; t += 1) {
      if (clearAt(t, a)) { least = t; break; }
    }
  }
  return least < move - BODY_SLACK ? least : null;
}
// The clouds that cover a card's start: its rectangle at its start is less than BLOB_GAP clear of the cloud, drawn (the same measure
// as the end check). A card's own cloud does not count.
export const coveringOf = (s, m, clouds) => clouds.filter((c) => !c.members.includes(m)
  && drawnGap(flatOutline(m.id, rectOf({ ...m, ...s.start.get(m) })), c.outline) < BLOB_GAP);

// One drag out of the cluster and a drop in the open: the untouched cards stay where they were, and a covered card stands just
// outside a cloud, or moves with its whole body (bounded by the body's own way out).
export function dropOutCase(variant, step) {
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
    const move = Math.hypot(...wholeMoveOf(s, g));
    const shorter = shorterWayOf(s, g, clouds, move);
    assert.ok(shorter === null, `${g} moved ${move.toFixed(1)} px as one piece, but it clears at ${shorter?.toFixed(1)} px (its shortest way out, less ${BODY_SLACK} px)`);
  }
  // A free card may move only with such a body: the same vector, the whole body moved, and the body holds a covered card.
  for (const m of free) {
    if (movedFrom(m, s.start) < 0.5) continue;
    assert.ok(bodies.includes(m.group), `${m.id} has a free start and moved ${movedFrom(m, s.start).toFixed(1)} px, not with a whole body that holds a covered card`);
  }
  // In the team view f4 is not covered; the cluster's covered card there is in the could-pick-up body, which the bound above checks.
  if (variant === 'loose') assert.ok(covered.some((m) => m.id === 'f4'), 'f4, a loose card, has its start covered by the final cloud');
  if (variant === 'team') assert.ok(covered.length > 0, 'a card has its start covered by the final team cloud, so the covered check is not empty');
  for (const m of covered) {
    // The drawn gap, as random-boards measures it: a card outside a cloud keeps BLOB_GAP of drawn air from it.
    assert.ok(clouds.every((c) => c.members.includes(m) || drawnGap(flatOutline(m.id, rectOf(m)), c.outline) >= BLOB_GAP), `${m.id} ends outside every cloud`);
    if (bodies.includes(m.group)) continue; // its body moved as one piece, bounded above
    const at = s.start.get(m);
    const way = Math.max(0, ...coveringOf(s, m, clouds).map((c) => { const v = separation(solidAt(m, at.x, at.y), c.solid, PUSH_AIR); return v ? Math.hypot(...v) : 0; }));
    assert.ok(movedFrom(m, s.start) <= way + TOLERANCE, `${m.id} moved ${movedFrom(m, s.start).toFixed(1)} px, its shortest way out is ${way.toFixed(1)} px`);
  }
}

// One drag out of the cluster, back to the start, and a drop there: every card, the dragged one too, is back where it started.
export function backAgainCase(variant, step) {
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
  const off = s.nodes.filter((m) => movedFrom(m, s.start) > 0.5).map((m) => `${m.id} moved ${movedFrom(m, s.start).toFixed(1)} px`);
  assert.deepEqual(off, [], 'every card, the dragged one too, is back where it started');
}
