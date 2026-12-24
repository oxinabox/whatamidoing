// Random small boards, one drop each (and every order of the drop's links), checked for what the sweeps missed: cards too close
// to one another or to a cloud they are not in, a drop that moves a bundle it need not, a drop that depends on the order of
// its links, and a refresh after a drop that moves anything. The air rules are restated here from the constants, so the check
// does not use the layout's own rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOB_GAP, createLayout, PUSH_AIR } from '../../web/layout.js';
import { coveredMates, dropMoves, followersOf } from './drop-moves.js';
import { drawnGap, flatOutline, outlineOf } from './outlines.js';
import { crossingPairs, mulberry32 } from './sweep-board.js';
import { settle } from './sweep-helpers.js';

const GROUPS = [{ id: 'G', title: 'G' }, { id: 'H', title: 'H' }];
const MOVE = 0.5; // px: a card that moved more than this moved, and a placed card that is off its pointer by more than this is wrong

const positionsOf = (nodes) => new Map(nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
const rectsOf = (nodes, pos, ids) => nodes.filter((m) => ids.has(m.id)).map((m) => ({ x: pos.get(m.id).x - m.width / 2, y: pos.get(m.id).y - m.height / 2, width: m.width, height: m.height }));
const rectOfCard = (m, pos) => ({ x: pos.get(m.id).x - m.width / 2, y: pos.get(m.id).y - m.height / 2, width: m.width, height: m.height });

// Keys of the pairs too close as `pos` stands: two cards with less than PUSH_AIR between them, and a cloud with a card outside it
// with less than BLOB_GAP between the drawn cloud and the card.
function closeKeys(nodes, pos) {
  const keys = new Set();
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j], p = pos.get(a.id), q = pos.get(b.id);
      const clear = Math.abs(p.x - q.x) >= (a.width + b.width) / 2 + PUSH_AIR || Math.abs(p.y - q.y) >= (a.height + b.height) / 2 + PUSH_AIR;
      if (!clear) keys.add(`card ${a.id}|${b.id}`);
    }
  }
  const clouds = [];
  for (const g of GROUPS) {
    const body = nodes.filter((m) => m.group === g.id);
    if (!body.length) continue;
    clouds.push({ name: `body ${g.id}`, pad: 44, ids: new Set(body.map((m) => m.id)) });
    for (const s of new Set(body.map((m) => m.subgroup).filter((x) => x != null))) {
      clouds.push({ name: `sub ${g.id}/${s}`, pad: 8, ids: new Set(body.filter((m) => m.subgroup === s).map((m) => m.id)) });
    }
  }
  for (const c of clouds) {
    const outline = outlineOf(c.name, null, rectsOf(nodes, pos, c.ids), c.pad); // the cloud as drawn
    for (const m of nodes) {
      if (c.ids.has(m.id) || drawnGap(flatOutline(m.id, rectOfCard(m, pos)), outline) >= BLOB_GAP) continue;
      keys.add(`${c.name}|${m.id}`);
    }
  }
  return keys;
}

const permutations = (xs) => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

// One drop on a layout made from `nodes` (already at `pos`): the dragged bundle is held, moved to `target`, released.
function drop(nodes, links, pos, n, target) {
  for (const m of nodes) { m.x = pos.get(m.id).x; m.y = pos.get(m.id).y; }
  const layout = createLayout({ reduced: true });
  layout.setGraph(nodes, links, GROUPS);
  layout.hold(n);
  layout.move(n, target.x, target.y);
  settle(layout);
  const pointer = layout.placeOf(n);
  const atRelease = positionsOf(nodes);
  layout.release(n);
  settle(layout);
  return { pointer, atRelease, after: positionsOf(nodes), layout };
}

function boardOf(rand) {
  const count = 4 + Math.floor(rand() * 6);
  const nodes = [];
  for (let i = 0; i < count; i++) {
    const r = rand();
    const group = r < 0.75 ? 'G' : r < 0.9 ? 'H' : null;
    const subgroup = group && rand() < 0.6 ? (rand() < 0.5 ? 'p' : 'q') : null;
    nodes.push({ id: `c${i}`, group, subgroup, width: 200, height: 110, x: Math.round(rand() * 8) * 260, y: Math.round(rand() * 4) * 150, pinned: false });
  }
  // Half the links start at one hub card, so that a dragged card often has two or three links (the order check needs them).
  const hub = Math.floor(rand() * count);
  const links = [];
  for (let k = 0; k < 4; k++) {
    const a = rand() < 0.5 ? hub : Math.floor(rand() * count), b = Math.floor(rand() * count);
    if (a !== b) links.push({ id: `l${k}`, source: `c${a}`, target: `c${b}`, kind: 'blocked-by', resolved: false });
  }
  return { nodes, links };
}

test('random boards: no drop leaves cards or a cloud too close, moves a bundle it need not, depends on link order, or is moved by a refresh', () => {
  const faults = { pointer: [], card: [], cloud: [], cross: [], needless: [], order: [], refresh: [], grow: [], split: [], inputOrder: [] };
  let drops = 0;
  for (let seed = 1; seed <= 3; seed++) {
    const rand = mulberry32(seed);
    for (let b = 0; b < 10; b++) {
      const { nodes, links } = boardOf(rand);
      const layout = createLayout({ reduced: true });
      layout.setGraph(nodes, links, GROUPS);
      layout.placeAll(nodes);
      settle(layout);
      for (let d = 0; d < 5; d++) {
        const n = nodes[Math.floor(rand() * nodes.length)];
        const target = { x: n.x + (Math.floor(rand() * 17) - 8) * 40, y: n.y + (Math.floor(rand() * 9) - 4) * 40 };
        const before = positionsOf(nodes);
        const tag = `seed ${seed} board ${b} drop ${d} (${n.id})`;
        drops += 1;
        const main = drop(nodes, links, before, n, target);
        if (Math.hypot(main.pointer.x - target.x, main.pointer.y - target.y) > MOVE) faults.pointer.push(tag);
        const close = (pos) => closeKeys(nodes, pos);
        const crossed = (pos) => {
          for (const m of nodes) { m.x = pos.get(m.id).x; m.y = pos.get(m.id).y; }
          return new Set(crossingPairs(nodes, GROUPS).map((p) => JSON.stringify(p)));
        };
        const crossedBefore = crossed(before), crossedNow = crossed(main.after);
        for (const k of crossedNow) if (!crossedBefore.has(k)) faults.cross.push(`${tag}: new crossing ${k}`);
        const was = close(before), now = close(main.after);
        for (const k of now) if (!was.has(k)) (k.startsWith('card') ? faults.card : faults.cloud).push(`${tag}: ${k}`);
        for (const [id, p] of main.after) { nodes.find((m) => m.id === id).x = p.x; nodes.find((m) => m.id === id).y = p.y; }
        const snap = new Map(nodes.map((m) => [m.id, { id: m.id, x: before.get(m.id).x, y: before.get(m.id).y, group: m.group, subgroup: m.subgroup }]));
        for (const f of dropMoves(snap, nodes, GROUPS, n, coveredMates(nodes, n, main.atRelease), followersOf(nodes, links, n)).faults) faults.needless.push(`${tag}: ${f}`);
        // The same drop with each order of the links must end where the first one did.
        const linksOf = links.filter((l) => l.source === n.id || l.target === n.id);
        if (linksOf.length >= 2) {
          for (const order of permutations(linksOf)) {
            const others = links.filter((l) => !linksOf.includes(l));
            const copies = nodes.map((m) => ({ ...m }));
            const again = drop(copies, [...order, ...others], before, copies.find((m) => m.id === n.id), target);
            for (const m of nodes) {
              const p = again.after.get(m.id), q = main.after.get(m.id);
              if (Math.hypot(p.x - q.x, p.y - q.y) > MOVE) { faults.order.push(`${tag}: ${m.id} ends differently with links ${order.map((l) => l.id).join(',')}`); break; }
            }
          }
        }
        // A refresh after the drop must not move anything.
        const settledAt = positionsOf(nodes);
        const reloaded = createLayout({ reduced: true }); // a reload: a new layout that has not seen the drop
        reloaded.setGraph(nodes, links, GROUPS);
        reloaded.separate();
        settle(reloaded);
        for (const m of nodes) {
          const p = settledAt.get(m.id);
          if (Math.hypot(m.x - p.x, m.y - p.y) > MOVE) {
            const near = nodes.filter((o) => o !== m).map((o) => {
              const q = settledAt.get(o.id);
              const gx = Math.abs(p.x - q.x) - (m.width + o.width) / 2, gy = Math.abs(p.y - q.y) - (m.height + o.height) / 2;
              return { o, gap: Math.max(gx, gy) };
            }).sort((a, b) => a.gap - b.gap)[0];
            faults.refresh.push(`${tag}: refresh moved ${m.id} (${m.group}/${m.subgroup}) from ${p.x.toFixed(1)},${p.y.toFixed(1)} to ${m.x.toFixed(1)},${m.y.toFixed(1)}; nearest ${near.o.id} (${near.o.group}/${near.o.subgroup}) gap ${near.gap.toFixed(3)}`);
            break;
          }
        }
        // Some cards grow and some shrink in one refresh, as when bundles gain or lose a column, on a layout that has seen the board.
        // The new board keeps the air and the crossings it had, a subgroup with no changed card moves only as a whole, and the
        // places do not depend on the order the bundles come in.
        const live = createLayout({ reduced: true });
        live.setGraph(nodes, links, GROUPS);
        live.separate();
        settle(live);
        const liveBefore = positionsOf(nodes);
        const sizesBefore = new Map(nodes.map((m) => [m.id, { width: m.width, height: m.height }]));
        const closeBefore = closeKeys(nodes, liveBefore), crossBefore = crossed(liveBefore);
        const changes = new Map();
        for (let k = 0, count = 1 + Math.floor(rand() * 3); k < count; k++) {
          const m = nodes[Math.floor(rand() * nodes.length)];
          const dim = rand() < 0.5 ? 'width' : 'height';
          const step = rand() < 0.6 ? 40 * (1 + Math.floor(rand() * 3)) : -20 * (1 + Math.floor(rand() * 2));
          changes.set(m.id, { ...changes.get(m.id), ...sizesBefore.get(m.id), [dim]: sizesBefore.get(m.id)[dim] + step });
        }
        // The refresh from the board as it was, with the bundles in `order`: the sizes change, and the places are refreshed.
        const refreshIn = (order) => {
          for (const m of nodes) { m.x = liveBefore.get(m.id).x; m.y = liveBefore.get(m.id).y; Object.assign(m, sizesBefore.get(m.id)); }
          const fresh = createLayout({ reduced: true });
          fresh.setGraph(order, links, GROUPS);
          fresh.separate();
          settle(fresh);
          for (const m of nodes) Object.assign(m, changes.get(m.id) ?? {});
          fresh.setGraph(order, links, GROUPS);
          fresh.separate();
          settle(fresh);
          return positionsOf(nodes);
        };
        const grown = refreshIn(nodes);
        const reversed = refreshIn([...nodes].reverse());
        const resized = [...changes.keys()].join(',');
        for (const m of nodes) {
          const p = grown.get(m.id), q = reversed.get(m.id);
          if (Math.hypot(p.x - q.x, p.y - q.y) > MOVE) {
            faults.inputOrder.push(`${tag} resizes ${resized}: ${m.id} is at ${p.x.toFixed(2)},${p.y.toFixed(2)} in one order and ${q.x.toFixed(2)},${q.y.toFixed(2)} in the other`);
            break;
          }
        }
        for (const m of nodes) { m.x = grown.get(m.id).x; m.y = grown.get(m.id).y; }
        for (const k of closeKeys(nodes, grown)) if (!closeBefore.has(k)) faults.grow.push(`${tag} resizes ${resized}: ${k}`);
        for (const k of crossed(grown)) if (!crossBefore.has(k)) faults.grow.push(`${tag} resizes ${resized}: new crossing ${k}`);
        const subs = new Set(nodes.filter((m) => m.group && m.subgroup != null).map((m) => `${m.group}/${m.subgroup}`));
        for (const key of subs) {
          const members = nodes.filter((m) => `${m.group}/${m.subgroup}` === key);
          if (members.some((m) => changes.has(m.id))) continue;
          const moves = members.map((m) => [grown.get(m.id).x - liveBefore.get(m.id).x, grown.get(m.id).y - liveBefore.get(m.id).y]);
          if (moves.some(([x, y]) => Math.hypot(x - moves[0][0], y - moves[0][1]) > MOVE)) faults.split.push(`${tag} resizes ${resized}: ${key} moved apart`);
        }
      }
    }
  }
  const counts = Object.entries(faults).map(([kind, list]) => `${kind} ${list.length}`).join(', ');
  const all = Object.values(faults).flat();
  assert.deepEqual(all.slice(0, 10), [], `${drops} drops, ${all.length} faults (${counts})`);
});
