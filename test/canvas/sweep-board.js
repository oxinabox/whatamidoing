// A made-up board for the sweep and the browser check: 58 cards in 13 repos and 6 groups, one repo with 16
// cards, 18 links, cards 240 wide (or `width`) and 100 to 190 high. The same seed always gives the same board.
// The checks here measure what the person sees: outline polygons from blobs.js's own blobShape, and
// strict card overlap, not the layout's internal spacing.
import { blobsFor } from '../../web/layout.js';
import { apartBoxes, drawnGap, outlineOf, realOutlines } from './outlines.js';
import { LOOP_ROOM } from '../../web/links.js';
import { FRAME } from '../../web/canvas.js';

export const ROWS_WINDOW = 20; // px: cards whose top or left edges are this close count as sharing an edge
export const ROWS_MAX = 3; // most cards of a cluster of 6 or more that may share one edge

// The board's bundles when every card is a bundle of its own: a ticket alone, a PR alone, or a branch alone.
export const singles = (nodes) => nodes.map((n) => ({
  id: n.id, tickets: n.kind === 'ticket' ? [n.id] : [], prs: n.kind === 'ticket' ? [] : [n.id],
}));

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REPOS = [
  'acme/rocket', 'acme/orbit', 'acme/comet', 'acme/nova', 'acme/quasar', 'acme/pulsar', 'acme/nebula',
  'acme/galaxy', 'acme/meteor', 'acme/lunar', 'acme/solar', 'acme/zenith', 'acme/apex',
];
// The six groups of the real board, in the order src/model/board.js gives them.
const GROUPS = [
  { id: 'my-in-progress', title: 'My Inprogress/TODO' },
  { id: 'my-in-review', title: 'My stuff in review' },
  { id: 'could-review', title: 'Could review' },
  { id: 'could-pick-up', title: 'Could pick up' },
  { id: 'my-other-prs', title: 'My Other CBH PRs' },
  { id: 'my-done', title: 'My Done' },
];

// The subgroups the real rules give (src/model/grouping.js). My Other CBH PRs groups by repo; My Done and Could pick up
// have none.
const SUBGROUPS = {
  'my-in-progress': ['PR back on me', 'PR ready to merge', 'In progress', 'Not started'],
  'my-in-review': ['Needs first review', 'Needs re-review', 'Outside of github'],
  'could-review': ['Needs reviewer', 'I am reviewer', 'Someone else'],
};
export function subgroupOf(group, repo, n) {
  if (group === 'my-other-prs') return repo;
  const states = SUBGROUPS[group];
  return states ? states[n % states.length] : null;
}

// The fields a ticket card needs besides its identity and placement.
const TICKET_FIELDS = { status: 'In Progress', mine: false, assignee: null, labels: [], description: '', priority: null };

export const CARD_WIDTH = 240; // px: the width of a card on the sweep board

// Board data in the shape canvas.show() takes: nodes with a group and a subgroup, and links.
export function makeBoard(seed, width = CARD_WIDTH) {
  const rand = mulberry32(seed);
  const sizes = Array(12).fill(2); // the repos after the big one: 2 to 6 cards each, 42 cards in all
  for (let left = 18; left > 0;) {
    const i = Math.floor(rand() * sizes.length);
    if (sizes[i] < 6) { sizes[i] += 1; left -= 1; }
  }
  const repoSizes = [16, ...sizes];
  const repoGroup = REPOS.map((_, i) => (i === 0 ? 0 : i <= 4 ? i : Math.floor(rand() * GROUPS.length)));
  const nodes = [];
  REPOS.forEach((repo, r) => {
    for (let k = 0; k < repoSizes[r]; k++) {
      const id = `c${nodes.length}`;
      const group = GROUPS[repoGroup[r]].id;
      // Could review holds only PRs; the other groups mix in tickets, as the real board does.
      const kind = group !== 'could-review' && rand() < 0.4 ? 'ticket' : 'pr';
      nodes.push({
        id, kind, title: `${repo.split('/')[1]} change ${k + 1}`, url: `https://example.test/${id}`,
        group, subgroup: subgroupOf(group, repo, r), width, height: 100 + Math.floor(rand() * 91),
        ...(kind === 'ticket' ? { ...TICKET_FIELDS, identifier: id.toUpperCase() } : {}),
      });
    }
  });
  // Six cards with no group: they float, near the cards they link to.
  for (let k = 0; k < 6; k++) {
    const id = `f${k}`;
    nodes.push({
      id, kind: 'pr', title: `floating ${k + 1}`, url: `https://example.test/${id}`, group: null, subgroup: null,
      extra: true, width, height: 100 + Math.floor(rand() * 91),
    });
  }
  // The order the cards are dragged in: shuffled, so no repo is always first.
  for (let i = nodes.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [nodes[i], nodes[j]] = [nodes[j], nodes[i]];
  }
  const links = [];
  const seen = new Set();
  while (links.length < 18) {
    const a = Math.floor(rand() * nodes.length), b = Math.floor(rand() * nodes.length);
    const key = a < b ? `${a}-${b}` : `${b}-${a}`;
    if (a === b || seen.has(key)) continue;
    seen.add(key);
    links.push({ id: `blocked-by:${nodes[a].id}->${nodes[b].id}`, source: nodes[a].id, target: nodes[b].id, kind: 'blocked-by', resolved: false });
  }
  return { groups: GROUPS, bundles: singles(nodes), nodes, links };
}

// The layout's view of a board card: a centre, a size and the placement fields, all at rest.
export function layoutNode(data) {
  return {
    id: data.id, group: data.group, subgroup: data.subgroup ?? null, width: data.width, height: data.height,
    x: 0, y: 0, pinned: false, held: false, tether: 0,
  };
}

// The cards of each group and subgroup in runs of up to three, as bundles: the tickets of a run go in the left column
// and its PRs in the right. Cards with no group are runs too. The board keeps its cards and links.
export function bundled(board) {
  const runs = new Map();
  for (const n of board.nodes) {
    const key = `${n.group}/${n.subgroup ?? ''}`;
    runs.set(key, [...(runs.get(key) ?? []), n]);
  }
  const bundles = [];
  for (const list of runs.values()) {
    for (let i = 0; i < list.length; i += 3) {
      const run = list.slice(i, i + 3);
      const tickets = run.filter((n) => n.kind === 'ticket').map((n) => n.id);
      const prs = run.filter((n) => n.kind === 'pr').map((n) => n.id);
      bundles.push({ id: (tickets[0] ?? prs[0]), tickets, prs });
    }
  }
  return { ...board, bundles };
}

// The layout's view of each bundle: its size as the page draws it (the columns touching, a frame round two of them,
// and a loop's room), its group and subgroup, and the placement fields, all at rest. The numbers are canvas.css's.
export function bundleLayoutNodes(board) {
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  return board.bundles.map((b) => {
    const columns = [b.tickets, b.prs].filter((ids) => ids.length).map((ids) => ids.map((id) => byId.get(id)));
    const framed = columns.length === 2;
    const loops = board.links.some((l) => l.kind === 'stack' && b.prs.includes(l.source) && b.prs.includes(l.target));
    const leftLoops = board.links.some((l) => l.kind === 'blocked-by' && b.tickets.includes(l.source) && b.tickets.includes(l.target));
    const width = columns.reduce((sum, col) => sum + Math.max(...col.map((n) => n.width)), 0) + (framed ? 2 * FRAME.side : 0)
      + (loops ? LOOP_ROOM : 0) + (leftLoops ? LOOP_ROOM : 0);
    const height = Math.max(...columns.map((col) => col.reduce((sum, n) => sum + n.height, 0) + (framed ? -FRAME.seam : 12) * (col.length - 1)))
      + (framed ? FRAME.top + FRAME.bottom : 0);
    const first = byId.get(b.tickets[0] ?? b.prs[0]);
    return {
      id: b.id, group: first.group, subgroup: first.subgroup ?? null, width, height, x: 0, y: 0, pinned: false, held: false, tether: 0,
    };
  });
}

// The links between bundles: a card's link from one bundle to another, with each end named by its bundle. A link inside
// one bundle is left out: the layout pulls bundles, not cards.
export function bundleLinks(board) {
  const bundleOf = new Map(board.bundles.flatMap((b) => [...b.tickets, ...b.prs].map((id) => [id, b.id])));
  return board.links
    .map((l) => ({ ...l, source: bundleOf.get(l.source), target: bundleOf.get(l.target) }))
    .filter((l) => l.source !== l.target);
}

export const rectOfNode = (n) => ({ x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height });

// Two cards overlap when their rectangles share any area. Touching edges do not count.
export function cardsOverlap(a, b) {
  return Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2;
}

export function overlappingPairs(nodes) {
  const out = [];
  for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
    if (cardsOverlap(nodes[i], nodes[j])) out.push(`${nodes[i].id}+${nodes[j].id}`);
  }
  return out;
}

// The worst count of cards in one cluster (group and repo) that share a top or a left edge within the window,
// counting the card itself. Only clusters of 6 or more cards are measured.
export function worstRows(nodes) {
  const clusters = new Map();
  for (const n of nodes) {
    if (n.group == null) continue; // cards with no group are not a repo's cluster
    const key = `${n.group}/${n.subgroup ?? ''}`;
    clusters.set(key, [...(clusters.get(key) ?? []), n]);
  }
  let worst = 0;
  for (const list of clusters.values()) {
    if (list.length < 6) continue;
    for (const edge of [(n) => n.y - n.height / 2, (n) => n.x - n.width / 2]) {
      const at = list.map(edge);
      for (const v of at) worst = Math.max(worst, at.filter((w) => Math.abs(w - v) <= ROWS_WINDOW).length);
    }
  }
  return worst;
}

export { crossingPairs, realOutlines } from './outlines.js';

// The cards with no group that touch a cloud, as drawn: a card floats outside every cloud, so none may cross or hold one
// (drawnGap 0). A card 17 px outside a cloud's drawn outline is not inside it, though its solid shape would say so.
export function floatingInClouds(nodes, groups, away = new Set()) {
  const outs = realOutlines(nodes, groups, away);
  return nodes.filter((n) => n.group == null)
    .filter((n) => {
      const card = outlineOf(`card ${n.id}`, null, [rectOfNode(n)], 0);
      return outs.some((o) => !apartBoxes(card, o) && drawnGap(card, o) === 0);
    })
    .map((n) => n.id);
}
// The groups that have cards but no cloud: a group whose cards are all tethered off its outline has lost its cloud.
export function cloudlessGroups(nodes, groups, away = new Set()) {
  const clouds = new Set(blobsFor(nodes, groups, away).filter((b) => b.parent === null).map((b) => b.group));
  return groups.filter((g) => nodes.some((n) => n.group === g.id) && !clouds.has(g.id)).map((g) => g.id);
}
