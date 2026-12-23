// What the page draws, as polygons, for the tests to check: each blob's real outline from blobs.js's own blobShape, and
// the pairs of outlines that cross. The layout itself never needs these.
import { blobShape, GROUP_PAD, SUB_PAD } from '../../web/blobs.js';
import { blobsFor } from '../../web/layout.js';

// Each blob's outline as a polygon, from the path blobShape draws, sampled along its cubic pieces.
function outlinePolygon(d) {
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
export function realOutlines(nodes, groups, away = new Set()) {
  return blobsFor(nodes, groups, away).filter((b) => b.rects.length).map((b) => {
    const s = blobShape(b.rects, b.parent === null ? GROUP_PAD : SUB_PAD);
    const poly = outlinePolygon(s.d);
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
    return {
      id: b.id, parent: b.parent, bundles: b.rects.length, poly,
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

const toSegment = (p, a, b) => {
  const x = b[0] - a[0], y = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1)));
  return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y);
};
// The gap between two drawn outlines: 0 when they cross or one holds the other.
export function drawnGap(a, b) {
  if (outlinesClash(a, b, false)) return 0;
  return Math.min(...[[a, b], [b, a]].flatMap(([p, q]) => p.poly.flatMap((v) => q.poly.map((s, i) => toSegment(v, s, q.poly[(i + 1) % q.poly.length])))));
}

// The pairs of blobs whose real outlines cross. A group and its own subgroup may nest; nothing else may touch. A cloud
// of one card may cross any other: it goes with its card, so it is not checked, unless `min` is 1.
export function crossingPairs(nodes, groups, away = new Set(), min = 2) {
  const list = realOutlines(nodes, groups, away).filter((b) => b.bundles >= min);
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    const nested = a.id === b.parent || b.id === a.parent;
    if (outlinesClash(a, b, nested)) out.push(`${a.id}|${b.id}`);
  }
  return out;
}
