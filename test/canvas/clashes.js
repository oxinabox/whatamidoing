// What is drawn touching, after a drop: every pair of clouds that crosses (single-bundle clouds and tethered little clouds
// included) and every pair of cards that overlaps. Pairs are 'a|b' for clouds and 'a+b' for cards. A tethered bundle's
// little cloud is named 'little <bundle id>'.
import { NO_TETHER } from '../../web/layout.js';
import { SUB_PAD } from '../../web/blobs.js';
import { crossingPairs, drawnGap, outlineOf, realOutlines } from './outlines.js';
import { overlappingPairs, rectOfNode } from './sweep-board.js';

// The little cloud a tethered bundle draws round its card: the same outline armPath draws.
export function littleOf(n) {
  return outlineOf(`little ${n.id}`, null, [rectOfNode(n)], SUB_PAD);
}

// Every pair of clouds that touches as drawn, by the checker that the crossing search uses (exact): the groups' and
// subgroups' outlines (single-bundle ones too), and each tethered bundle's little cloud against every other cloud.
export function cloudClashes(nodes, groups, away) {
  const littles = nodes.filter((n) => n.group != null && n.tether !== NO_TETHER).map(littleOf);
  const out = [...crossingPairs(nodes, groups, away, 1, { exact: true })];
  const clouds = realOutlines(nodes, groups, away);
  littles.forEach((l, i) => {
    for (const o of [...clouds, ...littles.slice(i + 1)]) {
      // Coarse boxes further apart than their errors have curves further apart too: no gap of 0, so no curves are compared.
      if (apart(l, o)) continue;
      if (drawnGap(l, o) === 0) out.push(`${l.id}|${o.id}`);
    }
  });
  return out;
}
const apart = (a, b) => {
  const reach = a.err + b.err;
  return a.box.x1 + reach < b.box.x0 || b.box.x1 + reach < a.box.x0 || a.box.y1 + reach < b.box.y0 || b.box.y1 + reach < a.box.y0;
};

// Everything that touches as drawn: clouds crossing and cards overlapping.
export function touchingNow(nodes, groups, away) {
  return [...cloudClashes(nodes, groups, away), ...overlappingPairs(nodes)];
}
