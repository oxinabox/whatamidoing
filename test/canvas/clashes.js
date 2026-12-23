// What is drawn touching, after a drop: every pair of clouds that crosses (single-bundle clouds and tethered little clouds
// included) and every pair of cards that overlaps. Pairs are 'a|b' for clouds and 'a+b' for cards. A tethered bundle's
// little cloud is named 'little <bundle id>'.
import { NO_TETHER } from '../../web/layout.js';
import { blobPolygon, SUB_PAD } from '../../web/blobs.js';
import { crossingPairs, drawnGap, realOutlines } from './outlines.js';
import { overlappingPairs, rectOfNode } from './sweep-board.js';

// The little cloud a tethered bundle draws round its card: the same outline armPath draws, as a polygon.
export function littleOf(n) {
  const poly = blobPolygon([rectOfNode(n)], SUB_PAD);
  const xs = poly.map(([x]) => x), ys = poly.map(([, y]) => y);
  return { id: `little ${n.id}`, parent: null, bundles: 1, poly, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
}

// Every pair of clouds that touches as drawn: the groups' and subgroups' outlines (single-bundle ones too), and each
// tethered bundle's little cloud against every other cloud.
export function cloudClashes(nodes, groups, away) {
  const littles = nodes.filter((n) => n.group != null && n.tether !== NO_TETHER).map(littleOf);
  const out = [...crossingPairs(nodes, groups, away, 1)];
  littles.forEach((l, i) => {
    for (const o of [...realOutlines(nodes, groups, away), ...littles.slice(i + 1)]) {
      if (drawnGap(l, o) === 0) out.push(`${l.id}|${o.id}`);
    }
  });
  return out;
}

// Everything that touches as drawn: clouds crossing and cards overlapping.
export function touchingNow(nodes, groups, away) {
  return [...cloudClashes(nodes, groups, away), ...overlappingPairs(nodes)];
}
