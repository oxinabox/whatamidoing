// What the page draws, as polygons, for the tests to check: each blob's real outline from blobs.js's own blobShape, and
// the pairs of outlines that cross. The layout itself never needs these.
import { blobPolygon, GROUP_PAD, insidePolygon, SUB_PAD } from '../../web/blobs.js';
import { blobsFor } from '../../web/layout.js';

const LAYOUT_STEPS = 8; // the layout's own sampling of a curve piece
const CURVE_STEPS = 40; // the curve, sampled far finer than the layout samples it, so a crossing the layout misses is seen here
const BAND = 5; // the layout's polygon lies within this of the curve: 3M/256 bounds it (M the largest second difference), 4.1 px measured
const NEAR = 2 * BAND; // polygons this far apart cannot cross on their curves, since each curve is within BAND of its polygon

const boxOf = (poly) => {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};

// Every blob's real outline, as drawn: the cards it holds (tethered cards left out), padded as blobs.js pads. `poly` and `box`
// are the layout's polygon; curveOf gives the fine curve, computed once when it is first asked for.
export function realOutlines(nodes, groups, away = new Set()) {
  return blobsFor(nodes, groups, away).filter((b) => b.rects.length).map((b) => {
    const pad = b.parent === null ? GROUP_PAD : SUB_PAD;
    const poly = blobPolygon(b.rects, pad, LAYOUT_STEPS);
    return { id: b.id, parent: b.parent, bundles: b.rects.length, poly, box: boxOf(poly), rects: b.rects, pad };
  });
}

const curves = new WeakMap();
export function curveOf(o) {
  if (!curves.has(o)) {
    const poly = blobPolygon(o.rects, o.pad, CURVE_STEPS);
    curves.set(o, { poly, box: boxOf(poly) });
  }
  return curves.get(o);
}

const orient = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
function segmentsMeet(p, q, r, s) {
  if (Math.max(p[0], q[0]) < Math.min(r[0], s[0]) || Math.max(r[0], s[0]) < Math.min(p[0], q[0])) return false; // boxes apart in x
  if (Math.max(p[1], q[1]) < Math.min(r[1], s[1]) || Math.max(r[1], s[1]) < Math.min(p[1], q[1])) return false; // or in y
  if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-3 || Math.hypot(s[0] - r[0], s[1] - r[1]) < 1e-3) return false; // a zero-length edge meets nothing
  const d1 = orient(r, s, p), d2 = orient(r, s, q), d3 = orient(p, q, r), d4 = orient(p, q, s);
  return d1 * d2 <= 0 && d3 * d4 <= 0;
}
// The edges of a polygon whose bounding box meets `over`: the only ones that can meet another polygon's edges in it.
function edgesWithin(poly, over) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    if (Math.max(p[0], q[0]) < over.x0 || Math.min(p[0], q[0]) > over.x1) continue;
    if (Math.max(p[1], q[1]) < over.y0 || Math.min(p[1], q[1]) > over.y1) continue;
    out.push([p, q]);
  }
  return out;
}
const overlapOf = (a, b, grow = 0) => ({
  x0: Math.max(a.box.x0, b.box.x0) - grow, y0: Math.max(a.box.y0, b.box.y0) - grow,
  x1: Math.min(a.box.x1, b.box.x1) + grow, y1: Math.min(a.box.y1, b.box.y1) + grow,
});

// Two outlines clash when their edges meet, or one holds the other. Nested blobs are allowed to hold each other.
function outlinesClash(a, b, nested) {
  const over = overlapOf(a, b);
  if (over.x0 > over.x1 || over.y0 > over.y1) return false;
  // Two edges can only meet where the two boxes overlap, so only the edges in that overlap are compared.
  const ea = edgesWithin(a.poly, over), eb = edgesWithin(b.poly, over);
  for (const [p, q] of ea) for (const [r, s] of eb) if (segmentsMeet(p, q, r, s)) return true;
  if (nested) return false;
  return insidePolygon(a.poly[0], b.poly) || insidePolygon(b.poly[0], a.poly);
}

const toSegment = (p, a, b) => {
  const x = b[0] - a[0], y = b[1] - a[1];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1)));
  return Math.hypot(p[0] - a[0] - t * x, p[1] - a[1] - t * y);
};
// The gap between two drawn outlines, on their curves: 0 when they cross or one holds the other.
export function drawnGap(a, b) {
  const [A, B] = [curveOf(a), curveOf(b)];
  if (outlinesClash(A, B, false)) return 0;
  return Math.min(...[[A, B], [B, A]].flatMap(([p, q]) => p.poly.flatMap((v) => q.poly.map((s, i) => toSegment(v, s, q.poly[(i + 1) % q.poly.length])))));
}

// Whether two layout polygons come within NEAR of each other, or meet. Only then do their curves need comparing. A point
// within NEAR of the other polygon lies in the overlap of the boxes, grown by NEAR, so only the edges there are looked at.
function near(a, b) {
  const over = overlapOf(a, b, NEAR);
  if (over.x0 > over.x1 || over.y0 > over.y1) return false;
  const ea = edgesWithin(a.poly, over), eb = edgesWithin(b.poly, over);
  for (const [p, q] of ea) for (const [r, s] of eb) if (segmentsMeet(p, q, r, s)) return true;
  const within = (v, r, s) => v[0] >= Math.min(r[0], s[0]) - NEAR && v[0] <= Math.max(r[0], s[0]) + NEAR
    && v[1] >= Math.min(r[1], s[1]) - NEAR && v[1] <= Math.max(r[1], s[1]) + NEAR && toSegment(v, r, s) < NEAR;
  for (const [p, q] of ea) if (eb.some(([r, s]) => within(p, r, s) || within(q, r, s))) return true;
  for (const [r, s] of eb) if (ea.some(([p, q]) => within(r, p, q) || within(s, p, q))) return true;
  return false;
}

// The pairs of blobs whose real outlines cross. A group and its own subgroup may nest; nothing else may touch. A cloud
// of one card may cross any other: it goes with its card, so it is not checked, unless `min` is 1. Every pair is checked
// on its curves; the layout's polygons decide the pairs far enough apart, and `exact` checks every pair on its curves.
export function crossingPairs(nodes, groups, away = new Set(), min = 2, { exact = false } = {}) {
  const list = realOutlines(nodes, groups, away).filter((b) => b.bundles >= min);
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    const nested = (a.id === b.parent && !away.has(b.id)) || (b.id === a.parent && !away.has(a.id)); // a detached subgroup is not nested
    const fine = exact || near(a, b);
    if (outlinesClash(fine ? curveOf(a) : a, fine ? curveOf(b) : b, nested)) out.push(`${a.id}|${b.id}`);
  }
  return out;
}
