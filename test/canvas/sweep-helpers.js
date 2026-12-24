// Shared by the sweeps: running the layout to rest the way the frames do, the checks every settled board passes, what
// is drawn (read back from the canvas's own blob list), and a store in memory.
/* global process */
import assert from 'node:assert/strict';
import { blobsFor } from '../../web/layout.js';
import { createCanvas } from '../../web/canvas.js';
import { insidePolygon } from '../../web/blobs.js';
import { crossingPairs, curveOf, realOutlines } from './outlines.js';
import { cloudlessGroups, floatingInClouds, overlappingPairs } from './sweep-board.js';

export const LAYOUT_MS = 4; // the canvas gives the layout this much of each frame
export const CALL_MS = 200; // one layout call may not take longer than this: a runaway, not a frame budget. Its CPU time counts V8's own threads too.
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

// The checks every settled board must pass: no card overlaps another
// dropped in place), no two clouds cross (`min` is the fewest cards a cloud needs to be checked), every group with cards
// has its cloud, and a card with no group is not tethered.
// The away subgroups a save holds: the homes of the records that say their bundle's subgroup is away.
export const awayOfSaved = (records) => [...new Set(Object.values(records).filter((r) => r[7]).map((r) => r[4]))];
export function assertSettled(nodes, groups, awayIds, label, { min = 2 } = {}) {
  const away = new Set(awayIds);
  assert.deepEqual(overlappingPairs(nodes), [], `${label}: cards overlap`);
  assert.deepEqual(crossingPairs(nodes, groups, away, min), [], `${label}: outlines cross`);
  assert.deepEqual(cloudlessGroups(nodes, groups, away), [], `${label}: a group with cards has no cloud`);
  assert.deepEqual(nodes.filter((n) => n.group == null && n.tether !== 0).map((n) => n.id), [], `${label}: a card with no group is tethered`);
}

// The cards a drawn outline holds: the ones whose centres are on its rects.
export const cardsOf = (nodes, blob) => nodes.filter((n) => blob.rects.some((r) => Math.abs(r.x + r.width / 2 - n.x) < 0.5
  && Math.abs(r.y + r.height / 2 - n.y) < 0.5));

// Every pair that touches, two drawn outlines (one-card ones too) or two cards, each with the cards of both.
export function touchingPairs(nodes, groups, awayIds) {
  const away = new Set(awayIds);
  const blobs = new Map(blobsFor(nodes, groups, away).map((b) => [b.id, cardsOf(nodes, b)]));
  return new Map([
    ...crossingPairs(nodes, groups, away, 1).map((p) => [p.split('|').sort().join('|'), p.split('|').flatMap((id) => blobs.get(id))]),
    ...overlappingPairs(nodes).map((p) => [p, nodes.filter((n) => p.split('+').includes(n.id))]),
  ]);
}
// Of the pairs touching now, the ones a drag may not leave: they did not touch before it, or a card of theirs has moved
// from where `start` had it.
export function faultsOf(before, now, start) {
  const moved = (n) => Math.hypot(n.x - start.get(n).x, n.y - start.get(n).y) > 1e-6;
  return [...now].filter(([pair, cards]) => !before.has(pair) || cards.some(moved)).map(([pair]) => pair);
}

// Cards with no group are outside every cloud.
export function assertFloatingPlaced(nodes, groups, awayIds, label) {
  const away = new Set(awayIds);
  assert.deepEqual(floatingInClouds(nodes, groups, away), [], `${label}: a card with no group is inside a cloud`);
}

// What is drawn, checked against the drawing alone, not against the rule that made it. Each card's centre lies inside
// the outlines of its own group, or of its own subgroup, or it hangs on an arm. It lies in no other group's outline,
// and in no other subgroup's outline of its group. An away subgroup (one whose cards lie outside its group's outline)
// has its arm to its group's outline.
export function assertDrawn(nodes, groups, awayIds, label) {
  assert.deepEqual([...drawnFaults(nodes, groups, awayIds).keys()], [], `${label}: drawn wrongly`);
}
// What is drawn wrongly, each fault with the cards it is about, so faultsOf() can compare before and after a drag.
export function drawnFaults(nodes, groups, awayIds) {
  const faults = new Map();
  const away = new Set(awayIds);
  const blobs = blobsFor(nodes, groups, away);
  const outlines = realOutlines(nodes, groups, away);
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
  const arms = blobs.flatMap((b) => b.tethers);
  const onArm = (n) => arms.some((r) => Math.abs(r.x + r.width / 2 - n.x) < 0.5 && Math.abs(r.y + r.height / 2 - n.y) < 0.5);
  for (const n of nodes) {
    if (n.group == null) continue;
    const ids = blobs.map((b) => b.id).filter((id) => inside({ x: n.x, y: n.y }, id));
    const own = `${n.group}/${n.subgroup}`;
    const foreign = blobs.filter((b) => ids.includes(b.id) && (b.group !== n.group || (b.parent !== null && b.id !== own)));
    for (const b of foreign) faults.set(`${n.id} is drawn inside ${b.id}`, [n, ...cardsOf(nodes, b)]);
    const drawnHome = ids.includes(n.group) || (n.subgroup != null && ids.includes(own));
    if (!drawnHome && !onArm(n)) faults.set(`${n.id} is neither inside its cloud nor on an arm`, [n]);
  }
  for (const b of blobs) {
    if (b.parent === null || !b.rects.length) continue;
    const body = blobs.find((x) => x.id === b.parent);
    const outside = b.rects.some((r) => !inside({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, b.parent));
    if (!outside) continue;
    const box = b.rects.reduce((u, r) => ({ x0: Math.min(u.x0, r.x), y0: Math.min(u.y0, r.y), x1: Math.max(u.x1, r.x + r.width), y1: Math.max(u.y1, r.y + r.height) }),
      { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
    const arm = body?.tethers.some((r) => Math.abs(r.x + r.width / 2 - (box.x0 + box.x1) / 2) < 0.5 && Math.abs(r.y + r.height / 2 - (box.y0 + box.y1) / 2) < 0.5);
    if (!arm) faults.set(`away subgroup ${b.id} has no arm to ${b.parent}`, cardsOf(nodes, b));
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
export function drawnOverlaps(nodes, groups, away = new Set()) {
  const out = new Set([...overlappingPairs(nodes), ...crossingPairs(nodes, groups, away, 1)]);
  const clouds = realOutlines(nodes, groups, away);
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
export function newOverlaps(before, after, groups, awayBefore = new Set(), awayAfter = new Set()) {
  const was = new Map(before.map((n) => [n.id, n]));
  const now = new Map(after.map((n) => [n.id, n]));
  const moved = (id) => {
    const b = was.get(id), a = now.get(id);
    return !b || !a || Math.abs(a.x - b.x) > 0.01 || Math.abs(a.y - b.y) > 0.01 || a.width !== b.width || a.height !== b.height
      || a.group !== b.group || (a.subgroup ?? null) !== (b.subgroup ?? null);
  };
  const shape = (outlines) => new Map(outlines.map((c) => [c.id, JSON.stringify(curveOf(c).poly.map(([x, y]) => [Math.round(x * 100), Math.round(y * 100)]))]));
  const beforeOutlines = realOutlines(before, groups, awayBefore);
  const beforeOutline = shape(beforeOutlines);
  const beforeClouds = new Map(beforeOutlines.map((c) => [c.id, curveOf(c).poly]));
  const afterOutlines = realOutlines(after, groups, awayAfter);
  const afterOutline = shape(afterOutlines);
  const groupOf = new Map(afterOutlines.map((c) => [c.id, c.parent ?? c.id]));
  // A cloud is changed when its drawn outline differs: a card in it moved, joined or left, or it grew or shrank.
  const changed = (cloud) => beforeOutline.get(cloud) !== afterOutline.get(cloud);
  const beforePairs = drawnOverlaps(before, groups, awayBefore);
  return [...drawnOverlaps(after, groups, awayAfter)].filter((pair) => {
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
