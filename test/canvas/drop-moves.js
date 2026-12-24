// What a drop may move, checked after it. The bundles that moved are grouped by the vector they moved by: a unit. A cloud
// that moved moved as a whole, so its bundles are one unit; the bundles of a cloud that moved apart from the rest are cards
// pushed on their own, and are counted as such. A unit must be needed: put back, with the others as they are, its bundles
// must touch something (a card overlaps one of them, or a cloud they are in comes within the air the layout keeps). The
// soft pull's moves are the drag's, not the drop's, so they are not checked. A drop may push at most CARDS_ALONE cards on
// their own and move at most CARDS_MOVED cards in all.
import { FOLLOW, PUSH_AIR, piecesOf, rectOf, separation, solidOf, touchesAt } from '../../web/layout.js';
import { GROUP_PAD, SUB_PAD } from '../../web/blobs.js';

export const CARDS_MOVED = 25; // most cards one drop may move, counting whole clouds
export const CARDS_ALONE = 15; // most cards one drop may push on their own
const MOVED = 0.5; // px: a bundle that moved more than this moved
const SAME = 0.5; // px: bundles moved by the same vector, to within this

const shift = (m, snap) => [m.x - snap.get(m.id).x, m.y - snap.get(m.id).y];
const movedAt = ([dx, dy]) => Math.hypot(dx, dy) > MOVED;
const sameVector = (a, b, tol = SAME) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;

// The clouds of a board as the layout draws them: each group's body, each subgroup inside a body, and each bundle with no
// group. `ids` are the bundles in it.
function cloudsOf(nodes, groups) {
  const out = [];
  for (const p of piecesOf(nodes, groups)) {
    const ids = p.bundles.map((b) => b.id);
    if (p.kind === 'body') out.push({ name: p.id, kind: 'body', group: p.group, ids, pad: GROUP_PAD });
    else out.push({ name: p.id, kind: 'float', group: null, ids, pad: 0 });
  }
  for (const g of groups) {
    const body = nodes.filter((m) => m.group === g.id);
    for (const s of new Set(body.map((m) => m.subgroup).filter((x) => x != null))) {
      const inSub = body.filter((m) => m.subgroup === s);
      out.push({ name: `${g.id}/${s}`, kind: 'sub', group: g.id, ids: inSub.map((b) => b.id), pad: SUB_PAD });
    }
  }
  return out;
}

// Whether, as the board now stands, a card of `memberIds` overlaps a card, or a cloud holding one of them comes within the air the
// layout keeps of another cloud. The air is the layout's own (pieceOf and crowding), so a unit that is put back and touches
// nothing by it was not needed by the layout's rule.
export function touchesAir(nodes, groups, members) {
  return touchesAt(nodes, groups, new Map(nodes.map((m) => [m, { x: m.x, y: m.y }])), members);
}

// The mates of `n` in its own subgroup whose card, at release, lies within the card air of `n`'s card: they may step aside from
// the dropped bundle, so they are not held to their subgroup's move. `atRelease` maps id to {x, y} just before the release.
export function coveredMates(nodes, n, atRelease) {
  const rect = (m) => rectOf({ ...m, ...atRelease.get(m.id) });
  const here = solidOf([rect(n)], 0);
  return new Set(nodes.filter((m) => m !== n && m.group === n.group && m.subgroup != null && m.subgroup === n.subgroup
    && separation(here, solidOf([rect(m)], 0), PUSH_AIR) !== null).map((m) => m.id));
}

// The bundles the drop's soft pull takes along, as the layout pulls them: each of `followers` (the held bundle's linked,
// unpinned neighbours, see followersOf), or, for one in another subgroup, its whole subgroup.
const pulledBy = (nodes, n, followers) => new Set(followers.flatMap((f) => {
  const ownSub = f.group === n.group && f.subgroup != null && f.subgroup === n.subgroup;
  const members = f.subgroup == null || ownSub ? [f] : nodes.filter((m) => m.group === f.group && m.subgroup === f.subgroup);
  return members.filter((m) => m !== n).map((m) => m.id);
}));

// The held bundle's direct links that the drop pulls: the linked neighbours that are not pinned.
export function followersOf(nodes, links, n) {
  const ids = links.filter((l) => l.source === n.id || l.target === n.id).map((l) => (l.source === n.id ? l.target : l.source));
  return nodes.filter((m) => m !== n && ids.includes(m.id) && !m.pinned);
}

// The faults of a drop of `n`, how many cards moved, and how many of those moved on their own. `snap` maps each bundle's id
// to its state before the drag began: {id, x, y, group, subgroup}.
// `covered` are the mates of `n` that may step aside (see coveredMates). `followers` are the bundles the drop pulls (followersOf).
export function dropMoves(snap, nodes, groups, n, covered = new Set(), followers = []) {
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

  // A bundle the soft pull carried (it moved FOLLOW of the dropped bundle's move, and the drop pulls it) is the drag's, not the
  // drop's. Any other bundle that moved by that vector is checked like the rest.
  const dropMove = shift(n, snap);
  const pullV = [dropMove[0] * FOLLOW, dropMove[1] * FOLLOW];
  const pulled = pulledBy(nodes, n, followers);
  for (const u of units) {
    const members = u.members.filter((m) => !(pulled.has(m.id) && sameVector(u.v, pullV, 1)));
    if (!members.length) continue;
    const memberIds = new Set(members.map((m) => m.id));
    const now = members.map((m) => ({ m, x: m.x, y: m.y }));
    for (const m of members) { const s = snap.get(m.id); m.x = s.x; m.y = s.y; }
    const touch = touchesAir(nodes, groups, members);
    for (const { m, x, y } of now) { m.x = x; m.y = y; }
    if (!touch) faults.push(`${[...memberIds].join(',')} moved without need: put back alone it touches nothing`);
  }

  // Cards that moved on their own: a bundle with no group, or one whose cloud moved apart from the rest of it.
  // A whole cloud counts as one unit, a card pushed on its own as one; a subgroup inside a body that moved whole is in the body.
  const wholeOf = new Set();
  for (const c of cloudsOf(nodes, groups)) {
    if (c.kind === 'float') continue;
    const ms = others.filter((m) => c.ids.includes(m.id));
    const vs = ms.map((m) => shift(m, snap));
    const whole = ms.length && vs.every(movedAt) && vs.every((v) => sameVector(v, vs[0]));
    // The dropped bundle's own subgroup, when it covers a mate, may make room from mate to mate: it then counts as one cloud.
    const ownStepped = covered.size > 0 && c.kind !== 'body' && c.name === `${n.group}/${n.subgroup}` && vs.some(movedAt);
    if (whole || ownStepped) for (const m of ms) wholeOf.add(m.id);
    // Any other subgroup moves as a whole: its bundles moving apart from one another is a split, a fault. The dropped bundle's
    // own subgroup is not held to this: its linked cards follow the soft pull and the others are placed round the dropped one;
    // a move there that was not needed is the unit check's fault above.
    else if (c.kind !== 'body' && vs.some(movedAt) && c.name !== `${n.group}/${n.subgroup}`) faults.push(`${c.name} split: its bundles moved apart`);
  }
  const alone = moved.filter((m) => !wholeOf.has(m.id)).length;
  return { faults, moved: moved.length, alone };
}

// The units a drop moved, for the share check: the cards of one body that moved by the same vector (within SAME px) are one unit,
// a card with a vector of its own is a unit by itself, and a loose card is a unit. Counted by vector, not by body, so a body whose
// cards shift one by one counts each of them.
export function unitsOf(snap, nodes, groups, n) {
  const others = nodes.filter((m) => m !== n);
  let units = 0;
  for (const g of groups) {
    const vectors = [];
    for (const m of others) {
      const v = shift(m, snap);
      if (m.group === g.id && movedAt(v) && !vectors.some((w) => sameVector(w, v))) vectors.push(v);
    }
    units += vectors.length;
  }
  return units + others.filter((m) => m.group == null && movedAt(shift(m, snap))).length;
}
