// A search for a counterexample to "do two drawn clouds cross?", over random outlines: bundles of one card, tall two-column
// ones and wide ones, at both card widths, one or two to a cloud, as two groups or as two subgroups of one. The second cloud
// is put near where it just touches the first, a little inside or a little outside. After a settle nothing may cross, and
// two clouds with clear space between them may not move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout } from '../../web/layout.js';
import { mulberry32, overlappingPairs } from './sweep-board.js';
import { crossingPairs, drawnGap, realOutlines } from './outlines.js';

const CASES = 60; // of each width
const CLEAR = 2; // px of drawn gap from which nothing may move: the layout measures to 0.5 px on each side

// A bundle's size: one card, or two columns of up to seven cards, as canvas.css draws them.
function sizeOf(rand, width) {
  const kind = rand();
  if (kind < 0.3) return { width, height: 100 + Math.floor(rand() * 91) };
  const cards = 1 + Math.floor(rand() * 7);
  return { width: 2 * width + 12 + (kind > 0.85 ? 160 : 0), height: cards * 144 - 3 * (cards - 1) + 18 };
}

function caseOf(seed, width) {
  const rand = mulberry32(seed * 7919 + width);
  const siblings = rand() < 0.4;
  const groups = [{ id: 'G', title: 'G' }, { id: 'H', title: 'H' }];
  const cloud = (name) => {
    const home = siblings ? { group: 'G', subgroup: name } : { group: name, subgroup: null };
    const first = { id: `${name}1`, ...home, ...sizeOf(rand, width), x: 0, y: 0, pinned: false, tether: 0 };
    if (rand() < 0.7) return [first];
    const second = { id: `${name}2`, ...home, ...sizeOf(rand, width), pinned: false, tether: 0 };
    return [first, { ...second, x: (rand() - 0.5) * 200, y: (first.height + second.height) / 2 + 12 + rand() * 60 }];
  };
  const a = cloud(siblings ? 'S' : 'G'), b = cloud(siblings ? 'T' : 'H');
  const nodes = [...a, ...b];
  const ids = siblings ? ['G/S', 'G/T'] : ['G', 'H'];
  const gap = () => {
    const outlines = realOutlines(nodes, groups);
    return drawnGap(...ids.map((id) => outlines.find((o) => o.id === id)));
  };
  const angle = rand() * 2 * Math.PI;
  let at = 0;
  const put = (d) => {
    for (const n of b) { n.x += (d - at) * Math.cos(angle); n.y += (d - at) * Math.sin(angle); }
    at = d;
  };
  let lo = 0, hi = 6000; // bisects for the distance where the two clouds just touch
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) / 2;
    put(mid);
    if (crossingPairs(nodes, groups, new Set(), 1).includes(ids.join('|'))) lo = mid; else hi = mid;
  }
  put(hi + (rand() < 0.5 ? -1 : 1) * rand() * rand() * 30);
  return { nodes, groups, gap: gap() };
}

for (const width of [240, 328]) {
  test(`${CASES} random pairs of clouds with ${width} px cards: after a settle none cross, and clear ones stay`, () => {
    let crossed = 0, clear = 0;
    for (let seed = 1; seed <= CASES; seed++) {
      const { nodes, groups, gap } = caseOf(seed, width);
      const label = `seed ${seed}, ${gap.toFixed(1)} px apart`;
      const shortcut = crossingPairs(nodes, groups, new Set(), 1);
      assert.deepEqual(shortcut, crossingPairs(nodes, groups, new Set(), 1, { exact: true }), `${label}: the checker's short cut`);
      if (overlappingPairs(nodes).length) continue;
      const layout = createLayout({ reduced: true });
      layout.setGraph(nodes, [], groups);
      for (const n of nodes) n.changed = false; // the canvas gives each bundle its own flag on every show
      layout.setGraph(nodes, [], groups);
      const before = nodes.map(({ x, y }) => [x, y]);
      layout.separate();
      assert.deepEqual(crossingPairs(nodes, groups, new Set(), 1, { exact: true }), [], `${label}: clouds still cross`);
      if (gap > CLEAR) {
        clear += 1;
        assert.deepEqual(nodes.map(({ x, y }) => [x, y]), before, `${label}: moved although clear`);
      } else if (shortcut.length) crossed += 1;
    }
    assert.ok(crossed > CASES / 5 && clear > CASES / 5, `${crossed} crossing and ${clear} clear pairs were tried`);
  });
}
