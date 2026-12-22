// A made-up board for the sweep and the browser check: 58 cards in 13 repos and 6 groups, one repo with 16
// cards, 18 links, cards 240 wide and 100 to 190 high. The same seed always gives the same board.
// The checks here measure what the person sees: outline polygons from blobs.js's own blobShape, and
// strict card overlap, not the layout's internal spacing.
import { blobsFor, separation, solidOf } from '../../web/layout.js';
import { blobShape, GROUP_PAD, SUB_PAD } from '../../web/blobs.js';

export const ROWS_WINDOW = 20; // px: cards whose top or left edges are this close count as sharing an edge
export const ROWS_MAX = 3; // most cards of a cluster of 6 or more that may share one edge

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
// The six groups of the real board, in the order docs/data-shapes.md gives them.
const GROUPS = [
  { id: 'my-prs', title: 'My CBH PRs' },
  { id: 'could-review', title: 'Things I could Review' },
  { id: 'my-tasks', title: 'My tasks' },
  { id: 'open-todos', title: 'Open todos' },
  { id: 'in-review', title: 'In review' },
];

// Board data in the shape canvas.show() takes: nodes with a group and a repo (subgroup), and links.
export function makeBoard(seed) {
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
      nodes.push({
        id, kind: 'pr', title: `${repo.split('/')[1]} change ${k + 1}`, url: `https://example.test/${id}`,
        group: GROUPS[repoGroup[r]].id, subgroup: repo, width: 240, height: 100 + Math.floor(rand() * 91),
      });
    }
  });
  // Six cards with no group: they float, near the cards they link to.
  for (let k = 0; k < 6; k++) {
    const id = `f${k}`;
    nodes.push({
      id, kind: 'pr', title: `floating ${k + 1}`, url: `https://example.test/${id}`, group: null, subgroup: null,
      extra: true, width: 240, height: 100 + Math.floor(rand() * 91),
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
  return { groups: GROUPS, nodes, links };
}

// The layout's view of a board card: a centre, a size and the placement fields, all at rest.
export function layoutNode(data) {
  return {
    id: data.id, group: data.group, subgroup: data.subgroup ?? null, width: data.width, height: data.height,
    x: 0, y: 0, pinned: false, held: false, tether: 0,
  };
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

// Each blob's outline as a polygon, from the path blobShape draws, sampled along its cubic pieces.
export function outlinePolygon(d) {
  const nums = d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g).map(Number);
  let px = nums[0], py = nums[1];
  const poly = [[px, py]];
  for (let i = 2; i + 5 < nums.length; i += 6) {
    const [c1x, c1y, c2x, c2y, ex, ey] = nums.slice(i, i + 6);
    for (let s = 1; s <= 8; s++) {
      const t = s / 8, u = 1 - t;
      poly.push([
        u * u * u * px + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex,
        u * u * u * py + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey,
      ]);
    }
    px = ex;
    py = ey;
  }
  return poly;
}

// Every blob's real outline, as drawn: the cards it holds (tethered cards left out), padded as blobs.js pads.
export function realOutlines(nodes, groups) {
  return blobsFor(nodes, groups).filter((b) => b.rects.length).map((b) => {
    const s = blobShape(b.rects, b.parent === null ? GROUP_PAD : SUB_PAD);
    const poly = outlinePolygon(s.d);
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
    return {
      id: b.id, parent: b.parent, cards: b.rects.length, poly,
      box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
    };
  });
}

const orient = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
function segmentsMeet(p, q, r, s) {
  if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-3 || Math.hypot(s[0] - r[0], s[1] - r[1]) < 1e-3) return false; // a zero-length edge meets nothing
  const d1 = orient(r, s, p), d2 = orient(r, s, q), d3 = orient(p, q, r), d4 = orient(p, q, s);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}
function insidePolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
// Two outlines clash when their edges meet, or one holds the other. Nested blobs are allowed to hold each other.
function outlinesClash(a, b, nested) {
  const over = {
    x0: Math.max(a.box.x0, b.box.x0), y0: Math.max(a.box.y0, b.box.y0),
    x1: Math.min(a.box.x1, b.box.x1), y1: Math.min(a.box.y1, b.box.y1),
  };
  if (over.x0 > over.x1 || over.y0 > over.y1) return false;
  // Two edges can only meet where the two boxes overlap, so only the edges in that overlap are compared.
  const edgesIn = (poly) => {
    const out = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      if (Math.max(p[0], q[0]) < over.x0 || Math.min(p[0], q[0]) > over.x1) continue;
      if (Math.max(p[1], q[1]) < over.y0 || Math.min(p[1], q[1]) > over.y1) continue;
      out.push([p, q]);
    }
    return out;
  };
  const ea = edgesIn(a.poly), eb = edgesIn(b.poly);
  for (const [p, q] of ea) for (const [r, s] of eb) if (segmentsMeet(p, q, r, s)) return true;
  if (nested) return false;
  return insidePolygon(a.poly[0], b.poly) || insidePolygon(b.poly[0], a.poly);
}

// The pairs of blobs whose real outlines cross. A group and its own subgroup may nest; nothing else may touch. A cloud
// of one card may cross any other: it goes with its card, so it is not checked.
export function crossingPairs(nodes, groups) {
  const list = realOutlines(nodes, groups).filter((b) => b.cards > 1);
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    const nested = a.id === b.parent || b.id === a.parent;
    if (outlinesClash(a, b, nested)) out.push(`${a.id}|${b.id}`);
  }
  return out;
}
// The cards with no group that touch a cloud. A card with no group floats outside every cloud.
export function floatingInClouds(nodes, groups) {
  const clouds = blobsFor(nodes, groups).filter((b) => b.rects.length)
    .map((b) => solidOf(b.rects, b.parent === null ? GROUP_PAD : SUB_PAD));
  return nodes.filter((n) => n.group == null)
    .filter((n) => clouds.some((c) => separation(solidOf([rectOfNode(n)], 0), c, 0) !== null))
    .map((n) => n.id);
}
// The groups that have cards but no cloud: a group whose cards are all tethered off its outline has lost its cloud.
export function cloudlessGroups(nodes, groups) {
  const clouds = new Set(blobsFor(nodes, groups).filter((b) => b.parent === null).map((b) => b.group));
  return groups.filter((g) => nodes.some((n) => n.group === g.id) && !clouds.has(g.id)).map((g) => g.id);
}
