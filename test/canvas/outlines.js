// What the page draws, as polygons, for the tests to check: each blob's real outline from blobs.js's own blobShape, and
// the pairs of outlines that cross. The layout itself never needs these.
import { blobPolygon, blobShape, GROUP_PAD, insidePolygon, SUB_PAD } from '../../web/blobs.js';
import { blobsFor } from '../../web/layout.js';

const COARSE_STEPS = 8; // samples a curve piece, for telling apart the pairs that are far from each other
const CURVE_STEPS = 40; // at least this many for a closer pair, and more where the outline needs them
const CURVE_ERROR = 0.5; // px such a polygon may lie from its curve

// The largest second difference of a cubic piece's points, read from the path the page draws. A chord over 1/s of a piece
// lies within 6 * bend / (8 s s) of it: the worst of this outline's own polygons, not a figure measured on examples.
function bendOf(rects, pad) {
  const n = blobShape(rects, pad).d.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number);
  let bend = 0;
  for (let i = 0; i + 7 < n.length; i += 6) {
    for (const j of [i, i + 2]) bend = Math.max(bend, Math.hypot(n[j] - 2 * n[j + 2] + n[j + 4], n[j + 1] - 2 * n[j + 3] + n[j + 5]));
  }
  return bend;
}
const errorOf = (bend, steps) => (6 * bend) / (8 * steps * steps);

const boxOf = (poly) => {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};

// Every blob's real outline, as drawn: the cards it holds, padded as blobs.js pads. `poly` and `box`
// are the coarse polygon, within `err` of the curve; curveOf gives the fine one, computed once when it is first asked for.
export function realOutlines(nodes, groups) {
  return blobsFor(nodes, groups).filter((b) => b.rects.length).map((b) => outlineOf(b.id, b.parent, b.rects, b.parent === null ? GROUP_PAD : SUB_PAD));
}

// One cloud's outline as realOutlines makes it: `rects` padded by `pad`.
export function outlineOf(id, parent, rects, pad) {
  const poly = blobPolygon(rects, pad, COARSE_STEPS);
  const bend = bendOf(rects, pad);
  return { id, parent, bundles: rects.length, poly, box: boxOf(poly), bend, err: errorOf(bend, COARSE_STEPS), rects, pad };
}

// A bare card as it is drawn: its rectangle, not a blob with bulges round it.
export function flatOutline(id, rect) {
  const { x, y, width: w, height: h } = rect;
  const poly = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  return { id, parent: null, bundles: 1, poly, box: boxOf(poly), bend: 0, err: 0, rects: [rect], pad: 0, flat: true };
}

const curves = new WeakMap();
export function curveOf(o) {
  if (o.flat) return o;
  if (!curves.has(o)) {
    const steps = Math.max(CURVE_STEPS, Math.ceil(Math.sqrt((6 * o.bend) / (8 * CURVE_ERROR))));
    const poly = blobPolygon(o.rects, o.pad, steps);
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
// Whether two outlines' coarse boxes are further apart than their errors: then their curves are apart too, so no gap is 0.
export function apartBoxes(a, b) {
  const reach = a.err + b.err;
  return a.box.x1 + reach < b.box.x0 || b.box.x1 + reach < a.box.x0 || a.box.y1 + reach < b.box.y0 || b.box.y1 + reach < a.box.y0;
}
// The gap between two drawn outlines, on their curves: 0 when they cross or one holds the other.
export function drawnGap(a, b) {
  const [A, B] = [curveOf(a), curveOf(b)];
  if (outlinesClash(A, B, false)) return 0;
  let gap = Infinity; // a loop, not Math.min of them all: two big outlines have more pairs than a call takes arguments
  for (const [p, q] of [[A, B], [B, A]]) for (const v of p.poly) q.poly.forEach((s, i) => { gap = Math.min(gap, toSegment(v, s, q.poly[(i + 1) % q.poly.length])); });
  return gap;
}

// Whether two coarse polygons come within their errors of each other, or meet. Only then do their curves need comparing. A
// point that close to the other polygon lies in the overlap of the boxes, grown so, so only the edges there are looked at.
function near(a, b) {
  const reach = a.err + b.err;
  const over = overlapOf(a, b, reach);
  if (over.x0 > over.x1 || over.y0 > over.y1) return false;
  const ea = edgesWithin(a.poly, over), eb = edgesWithin(b.poly, over);
  for (const [p, q] of ea) for (const [r, s] of eb) if (segmentsMeet(p, q, r, s)) return true;
  const within = (v, r, s) => v[0] >= Math.min(r[0], s[0]) - reach && v[0] <= Math.max(r[0], s[0]) + reach
    && v[1] >= Math.min(r[1], s[1]) - reach && v[1] <= Math.max(r[1], s[1]) + reach && toSegment(v, r, s) <= reach;
  for (const [p, q] of ea) if (eb.some(([r, s]) => within(p, r, s) || within(q, r, s))) return true;
  for (const [r, s] of eb) if (ea.some(([p, q]) => within(r, p, q) || within(s, p, q))) return true;
  return false;
}

// The pairs of blobs whose real outlines cross. A group and its own subgroup may nest; nothing else may touch. A cloud
// of one card may cross any other: it goes with its card, so it is not checked, unless `min` is 1. Every pair is checked
// on its curves; the coarse polygons decide the pairs far enough apart, and `exact` checks every pair on its curves.
export function crossingPairs(nodes, groups, min = 2, { exact = false } = {}) {
  const list = realOutlines(nodes, groups).filter((b) => b.bundles >= min);
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    const nested = a.id === b.parent || b.id === a.parent;
    const fine = exact || near(a, b);
    if (outlinesClash(fine ? curveOf(a) : a, fine ? curveOf(b) : b, nested)) out.push(`${a.id}|${b.id}`);
  }
  return out;
}

// Every cloud's path as the page has drawn it, read from the DOM under `root`: [{id, d}]. createBlobs keeps a cloud's
// scallop counts from draw to draw, so during a drag this can differ from the outline worked out from its cards.
export function drawnPaths(root) {
  const here = root.classList?.contains('blob-body') ? [{ id: root.getAttribute('data-blob'), d: root.getAttribute('d') }] : [];
  return [...here, ...root.children.flatMap(drawnPaths)];
}
// The pairs of drawn paths that cross, sampled CURVE_STEPS a piece. A group and its own subgroup (`group/sub`) may nest.
export function pathCrossings(paths) {
  const list = paths.map(({ id, d }) => {
    const n = d.match(/-?[\d.]+(?:e-?\d+)?/g).map(Number);
    const poly = [];
    for (let i = 0; i + 7 < n.length; i += 6) {
      for (let s = 1; s <= CURVE_STEPS; s++) {
        const t = s / CURVE_STEPS, u = 1 - t;
        poly.push([0, 1].map((k) => u * u * u * n[i + k] + 3 * u * u * t * n[i + 2 + k] + 3 * u * t * t * n[i + 4 + k] + t * t * t * n[i + 6 + k]));
      }
    }
    return { id, poly, box: boxOf(poly) };
  });
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const [a, b] = [list[i], list[j]];
    if (outlinesClash(a, b, b.id.startsWith(`${a.id}/`) || a.id.startsWith(`${b.id}/`))) out.push(`${a.id}|${b.id}`);
  }
  return out;
}
