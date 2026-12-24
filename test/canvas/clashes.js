// What is drawn touching, after a drop: every pair of clouds that crosses and every pair of cards that overlaps. Pairs are
// 'a|b' for clouds and 'a+b' for cards.
import { crossingPairs } from './outlines.js';
import { overlappingPairs } from './sweep-board.js';

// Every pair of clouds that touches as drawn, by the checker that the crossing search uses (exact): the groups' and
// subgroups' outlines, single-bundle ones too.
export function cloudClashes(nodes, groups) {
  return crossingPairs(nodes, groups, 1, { exact: true });
}

// Everything that touches as drawn: clouds crossing and cards overlapping.
export function touchingNow(nodes, groups) {
  return [...cloudClashes(nodes, groups), ...overlappingPairs(nodes)];
}
