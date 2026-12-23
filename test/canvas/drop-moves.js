// What a drop may move, checked after it. The bundles that moved are grouped by the vector they moved by: a unit. A cloud
// that moved moved as a whole, so its bundles are one unit; the bundles of a cloud that moved apart from the rest are cards
// pushed on their own, and are counted as such. A unit must be needed: put back, with the others as they are, its bundles
// must touch something (a card overlaps one of them, or a cloud they are in comes within the air the layout keeps). The
// soft pull's moves are the drag's, not the drop's, so they are not checked. A drop may push at most CARDS_ALONE cards on
// their own and move at most CARDS_MOVED cards in all.
import { BLOB_GAP, FOLLOW, NO_TETHER, PUSH_AIR, piecesOf, rectOf, separation, solidOf } from '../../web/layout.js';
import { GROUP_PAD, SUB_PAD } from '../../web/blobs.js';
import { overlappingPairs } from './sweep-board.js';

export const CARDS_MOVED = 25; // most cards one drop may move, counting whole clouds
export const CARDS_ALONE = 15; // most cards one drop may push on their own
const MOVED = 0.5; // px: a bundle that moved more than this moved
const SAME = 0.5; // px: bundles moved by the same vector, to within this

const shift = (m, snap) => [m.x - snap.get(m.id).x, m.y - snap.get(m.id).y];
const movedAt = ([dx, dy]) => Math.hypot(dx, dy) > MOVED;
const sameVector = (a, b, tol = SAME) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;

// The clouds of a board as the layout draws them: each group's body, each subgroup inside a body, each away subgroup, each
// tethered bundle's little cloud, and each bundle with no group. `ids` are the bundles in it.
function cloudsOf(nodes, groups, away) {
  const out = [];
  for (const p of piecesOf(nodes, groups, away)) {
    const ids = p.bundles.map((b) => b.id);
    if (p.kind === 'body') out.push({ name: p.id, kind: 'body', group: p.group, ids, solid: solidOf(p.bundles.map(rectOf), GROUP_PAD) });
    else if (p.kind === 'away') out.push({ name: p.id, kind: 'away', group: p.group, ids, solid: solidOf(p.bundles.map(rectOf), SUB_PAD) });
    else if (p.kind === 'tethered') out.push({ name: `little ${p.id}`, kind: 'little', group: p.group, ids, solid: solidOf([rectOf(p.bundles[0])], SUB_PAD) });
    else if (p.kind === 'float') out.push({ name: p.id, kind: 'float', group: null, ids, solid: solidOf([rectOf(p.bundles[0])], 0) });
  }
  for (const g of groups) {
    const body = nodes.filter((m) => m.group === g.id && m.tether === NO_TETHER && !(m.subgroup != null && away.has(`${g.id}/${m.subgroup}`)));
    for (const s of new Set(body.map((m) => m.subgroup).filter((x) => x != null))) {
      const inSub = body.filter((m) => m.subgroup === s);
      out.push({ name: `${g.id}/${s}`, kind: 'sub', group: g.id, ids: inSub.map((b) => b.id), solid: solidOf(inSub.map(rectOf), SUB_PAD) });
    }
  }
  return out;
}

// The air the layout keeps between two clouds: BLOB_GAP, or PUSH_AIR between two single cards.
const airOf = (a, b) => (a.kind === 'float' && b.kind === 'float' ? PUSH_AIR : BLOB_GAP);

// Whether a card of `memberIds` overlaps a card, or a cloud holding one of them comes within the air of another cloud, as
// the board now stands. The board is clean after a drop, so a touch found here is one the put-back made.
export function touchesNow(nodes, groups, away, memberIds) {
  const all = cloudsOf(nodes, groups, away);
  const nested = (top, x) => x.group === top.group && ((top.kind === 'body' && x.kind === 'sub') || (top.kind === 'sub' && x.kind === 'body'));
  if (overlappingPairs(nodes).some((p) => p.split('+').some((id) => memberIds.has(id)))) return true;
  return all.some((top) => top.ids.some((id) => memberIds.has(id))
    && all.some((x) => x !== top && !nested(top, x) && separation(top.solid, x.solid, airOf(top, x)) !== null));
}

// The mates of `n` in its own subgroup whose card, at release, lies within the card air of `n`'s card: they may step aside from
// the dropped bundle, so they are not held to their subgroup's move. `atRelease` maps id to {x, y} just before the release.
export function coveredMates(nodes, n, atRelease) {
  const rect = (m) => rectOf({ ...m, ...atRelease.get(m.id) });
  const here = solidOf([rect(n)], 0);
  return new Set(nodes.filter((m) => m !== n && m.group === n.group && m.subgroup != null && m.subgroup === n.subgroup
    && separation(here, solidOf([rect(m)], 0), PUSH_AIR) !== null).map((m) => m.id));
}

// The faults of a drop of `n`, how many cards moved, and how many of those moved on their own. `snap` maps each bundle's id
// to its state before the drag began: {id, x, y, group, subgroup, tether}. `awayAfter` is the away set as the drop left it.
// `covered` are the mates of `n` that may step aside (see coveredMates).
export function dropMoves(snap, nodes, groups, awayAfter, n, covered = new Set()) {
  const faults = [];
  const others = nodes.filter((m) => m !== n);
  const moved = others.filter((m) => movedAt(shift(m, snap)));

  // The bundles that moved, by the vector they moved by.
  const units = [];
  for (const m of moved) {
    const v = shift(m, snap);
    const u = units.find((x) => sameVector(x.v, v));
    if (u) u.members.push(m); else units.push({ v, members: [m] });
  }

  // A unit the soft pull carried (its bundles moved FOLLOW of the dropped bundle's move) is the drag's, not the drop's.
  const dropMove = shift(n, snap);
  for (const u of units) {
    if (sameVector(u.v, [dropMove[0] * FOLLOW, dropMove[1] * FOLLOW], 1)) continue;
    const memberIds = new Set(u.members.map((m) => m.id));
    const now = u.members.map((m) => ({ m, x: m.x, y: m.y }));
    for (const m of u.members) { const s = snap.get(m.id); m.x = s.x; m.y = s.y; }
    const touch = touchesNow(nodes, groups, awayAfter, memberIds);
    for (const { m, x, y } of now) { m.x = x; m.y = y; }
    if (!touch) faults.push(`${[...memberIds].join(',')} moved without need: put back alone it touches nothing`);
  }

  // Cards that moved on their own: a bundle with no group, or one whose cloud moved apart from the rest of it.
  // A whole cloud counts as one unit, a card pushed on its own as one; a subgroup inside a body that moved whole is in the body.
  const wholeOf = new Set();
  const wholeClouds = [];
  for (const c of cloudsOf(nodes, groups, awayAfter)) {
    if (c.kind === 'float') continue;
    const ms = others.filter((m) => c.ids.includes(m.id));
    const vs = ms.map((m) => shift(m, snap));
    const whole = ms.length && vs.every(movedAt) && vs.every((v) => sameVector(v, vs[0]));
    // The dropped bundle's own subgroup, when it covers a mate, may make room from mate to mate: it then counts as one cloud.
    const ownStepped = covered.size > 0 && c.kind !== 'body' && c.kind !== 'little' && c.name === `${n.group}/${n.subgroup}` && vs.some(movedAt);
    if (whole || ownStepped) { for (const m of ms) wholeOf.add(m.id); wholeClouds.push(c); }
    // Any other subgroup or away subgroup moves as a whole: its bundles moving apart from one another is a split, a fault.
    else if (c.kind !== 'body' && c.kind !== 'little' && vs.some(movedAt)) faults.push(`${c.name} split: its bundles moved apart`);
  }
  const alone = moved.filter((m) => !wholeOf.has(m.id)).length;
  const clouds = wholeClouds.filter((c) => !(c.kind === 'sub' && wholeClouds.some((o) => o.kind === 'body' && o.group === c.group))).length;
  return { faults, moved: moved.length, alone, units: clouds + alone };
}
