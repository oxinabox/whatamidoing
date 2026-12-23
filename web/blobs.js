// Blobs: cloud-like outlines around the cards of a group or subgroup, with the title on the outline's top.
// The outline is the hull of the cards' core corners grown by a radius, and each straight edge is cut into
// scallops that bulge outward. So it holds every card and has no long straight side.
// The title sits on the outline's top, at the middle of the cards. It is a candy pill sized in screen pixels:
// update(blobs, scale) gets the zoom. A subgroup's title hides when it would touch its group's title.
// A card outside the group is joined by a tether arm: a fluffy arm of the same outline, growing out of the cloud.

const NS = 'http://www.w3.org/2000/svg';
// Room between a group's outline and its cards, and the same for a subgroup.
export const GROUP_PAD = 44;
export const SUB_PAD = 8;
const SCALLOP = 110; // world length of one scallop along an edge
const BULGE = 0.25; // a scallop bulges out by this share of its own chord
// The deepest a scallop sticks out. A subgroup's padding is 36 less than its group's (44 against 8), and the
// group's outline is at least that much further out, so a scallop this deep never takes a subgroup past its group.
const SCALLOP_DEPTH = 20;
const SAMPLES = 16; // points per piece when scanning the outline
const TITLE = {
  group: { size: 15, height: 30, pad: 14 },
  sub: { size: 12, height: 22, pad: 10 },
};
const SUB_TITLE_MIN_SCALE = 0.5; // subgroup titles hide below this zoom
// A group's title shrinks as the zoom falls below TITLE_SHRINK_FROM: 1 per unit of zoom, down to TITLE_MIN_SHARE of
// its size, and never a font smaller than TITLE_MIN_PX on screen.
const TITLE_SHRINK_FROM = 0.6;
const TITLE_MIN_SHARE = 0.7;
const TITLE_MIN_PX = 11;
// The title sits this far above the plain padded outline, about the middle of the scallops, which bulge out
// by up to a quarter of their chord. The height comes from the plain outline, so scallops never move it.
const TITLE_LIFT = 14;
const CROWD_GAP = 4; // screen px a subgroup title keeps clear of its group's title
// A tether arm is a capsule of this radius, from a card of the group to the far card, with a small cloud round the far card.
const ARM_PAD = 30;
const f =(v) => Math.round(v * 10) / 10;
const add = (p, v, s) => [p[0] + v[0] * s, p[1] + v[1] * s];
const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

// Andrew's monotone chain. Returns the hull counter-clockwise (in x right, y down coordinates, left turns).
export function hull(points) {
  // Of equal points the last given is kept: the sort is stable, and a scallop's count is remembered by that very point.
  const pts = points.toSorted((a, b) => a[0] - b[0] || a[1] - b[1])
    .filter((p, i, all) => i === all.length - 1 || p[0] !== all[i + 1][0] || p[1] !== all[i + 1][1]);
  if (pts.length <= 2) return pts;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (const p of pts.toReversed()) {
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

// One cubic piece [control 1, control 2, end] of a circle about c, from p0 to p1, turning by delta radians.
function arcPiece(c, r, p0, p1, delta) {
  const a0 = Math.atan2(p0[1] - c[1], p0[0] - c[0]);
  const a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0]);
  const k = (4 / 3) * Math.tan(delta / 4) * r;
  return [
    [p0[0] - k * Math.sin(a0), p0[1] + k * Math.cos(a0)],
    [p1[0] + k * Math.sin(a1), p1[1] - k * Math.cos(a1)],
    p1,
  ];
}

// A scallop from p to q, bulging outward along nrm. It is a shallow arc whose depth is BULGE of its chord,
// but never more than SCALLOP_DEPTH, however long the edge is.
function bump(p, q, nrm) {
  const chord = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const depth = Math.min(BULGE * chord, SCALLOP_DEPTH);
  const x = 2 * Math.atan((2 * depth) / chord); // half the arc's angle, from tan(x / 2) = 2 * depth / chord
  const R = chord / 2 / Math.sin(x);
  const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const c = [mid[0] - nrm[0] * R * Math.cos(x), mid[1] - nrm[1] * R * Math.cos(x)];
  return arcPiece(c, R, p, q, 2 * x);
}

// Adds the scallop from p to q, unless it is under a pixel: a stub that short is invisible, and its rounding can
// give NaN. Every scallop, on a cloud or an arm, is drawn here.
function pushScallop(pieces, p, q, nrm) {
  if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 1) return;
  pieces.push(bump(p, q, nrm));
}

// The outward unit normal of each hull edge, which leaves from that hull point.
function outwardNormals(pts) {
  const n = pts.length;
  return pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return [(q[1] - p[1]) / len, -(q[0] - p[0]) / len];
  });
}

// The positive turn from one edge's normal to the next, which is how far the corner arc sweeps.
function cornerTurn(a, b) {
  return Math.atan2(Math.abs(a[0] * b[1] - a[1] * b[0]), a[0] * b[0] + a[1] * b[1]);
}

// The scallop count of one hull edge. It is kept from the last draw while the ideal count stays within 1 of it,
// so a drag does not make the whole edge pop each time the count would round the other way.
function scallopCount(ideal, kept) {
  if (kept !== undefined && Math.abs(ideal - kept) <= 1) return kept;
  return Math.max(1, Math.round(ideal));
}

// The outline as cubic pieces from its start point, all turning the same way. Corners are arcs of radius r
// about each hull point. Each hull edge is offset by r and cut into scallops. idOf maps a hull point to its
// index among the cards' corners, so each edge keeps its count by its start point; prev holds the last counts.
function outline(pts, r, idOf, prev) {
  if (pts.length === 1) {
    const [x, y] = pts[0];
    const ring = [[x + r, y], [x, y + r], [x - r, y], [x, y - r]];
    return { start: ring[0], pieces: ring.map((p, i) => arcPiece([x, y], r, p, ring[(i + 1) % 4], Math.PI / 2)), counts: new Map() };
  }
  const n = pts.length;
  const normals = outwardNormals(pts);
  const start = add(pts[0], normals[0], r);
  const pieces = [];
  const counts = new Map();
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const from = add(pts[i], normals[i], r);
    const to = add(pts[next], normals[i], r);
    const key = idOf.get(pts[i]);
    const count = scallopCount(Math.hypot(to[0] - from[0], to[1] - from[1]) / SCALLOP, prev?.get(key));
    counts.set(key, count);
    for (let j = 0; j < count; j++) pushScallop(pieces, lerp(from, to, j / count), lerp(from, to, (j + 1) / count), normals[i]);
    pieces.push(arcPiece(pts[next], r, to, add(pts[next], normals[next], r), cornerTurn(normals[i], normals[next])));
  }
  return { start, pieces, counts };
}

// The top of the plain padded outline at x = cx, before any scallops: the highest crossing of the vertical line
// through cx with the offset edges and the corner arcs. It is continuous as the cards move.
function plainTop(pts, r, cx) {
  if (pts.length === 1) return pts[0][1] - r; // all the cards share one corner point, so cx is its x
  const n = pts.length;
  const normals = outwardNormals(pts);
  let best = Infinity;
  const crossing = (ax, ay, bx, by) => {
    if ((ax - cx) * (bx - cx) <= 0) best = Math.min(best, ax === bx ? Math.min(ay, by) : ay + ((cx - ax) * (by - ay)) / (bx - ax));
  };
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const a = add(pts[i], normals[i], r);
    const b = add(pts[next], normals[i], r);
    crossing(a[0], a[1], b[0], b[1]);
    // The corner arc at pts[next], sampled as the outline draws it.
    const turn = cornerTurn(normals[i], normals[next]);
    const [c1, c2, e] = arcPiece(pts[next], r, b, add(pts[next], normals[next], r), turn);
    let ax = b[0];
    let ay = b[1];
    for (let s = 1; s <= SAMPLES; s++) {
      const t = s / SAMPLES;
      const u = 1 - t;
      const x = u * u * u * b[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * e[0];
      const y = u * u * u * b[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * e[1];
      crossing(ax, ay, x, y);
      ax = x;
      ay = y;
    }
  }
  return best;
}

// One pass over the outline, in plain numbers so it allocates nothing. Gives the bounds.
function scan(start, pieces) {
  let left = start[0];
  let right = start[0];
  let top = start[1];
  let bottom = start[1];
  let x0 = start[0];
  let y0 = start[1];
  for (const piece of pieces) {
    const [c1, c2, p1] = piece;
    for (let s = 1; s <= SAMPLES; s++) {
      const t = s / SAMPLES;
      const u = 1 - t;
      const a = u * u * u;
      const b = 3 * u * u * t;
      const c = 3 * u * t * t;
      const d = t * t * t;
      const x = a * x0 + b * c1[0] + c * c2[0] + d * p1[0];
      const y = a * y0 + b * c1[1] + c * c2[1] + d * p1[1];
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    x0 = p1[0];
    y0 = p1[1];
  }
  return { left, right, top, bottom };
}

function toPath(start, pieces) {
  let d = `M${f(start[0])} ${f(start[1])}`;
  for (const [c1, c2, p1] of pieces) d += ` C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p1[0])} ${f(p1[1])}`;
  return `${d} Z`;
}

// The outline of the cards' core corners grown by pad, with its hull and radius. Shared by a blob and an arm's cloud.
function outlineOf(rects, pad, prev) {
  const centres = [];
  const idOf = new Map();
  let reach = 0;
  for (const r of rects) {
    const q = Math.min(r.width, r.height) / 2;
    reach = Math.max(reach, Math.SQRT2 * q);
    const x0 = r.x + q;
    const x1 = r.x + r.width - q;
    const y0 = r.y + q;
    const y1 = r.y + r.height - q;
    for (const p of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
      idOf.set(p, centres.length);
      centres.push(p);
    }
  }
  const pts = hull(centres);
  const radius = reach + pad;
  return { pts, radius, ...outline(pts, radius, idOf, prev) };
}

// Shape of one blob from its cards, or null when it has none. d is the outline, left/right/top/bottom its
// bounds, and crest the title's point: the middle of the cards, TITLE_LIFT above the plain outline's top there.
// prev is the counts from the last draw (see scallopCount); counts is what this draw used.
// The outline blobShape draws, with its path's own rounded numbers, so it can be sampled at any number of steps along each
// cubic piece. It skips what only drawing needs: the path's text, the bounds and the title's point.
export function blobOutline(rects, pad) {
  const { start, pieces } = outlineOf(rects, pad);
  const nums = [start, ...pieces.flat()].flat().map(f);
  // The largest second difference of any piece's points: a piece's second derivative is at most 6 times it.
  let bend = 0;
  for (let i = 0; i + 7 < nums.length; i += 6) {
    const [ax, ay, bx, by, cx, cy, dx, dy] = nums.slice(i, i + 8);
    bend = Math.max(bend, Math.hypot(ax - 2 * bx + cx, ay - 2 * by + cy), Math.hypot(bx - 2 * cx + dx, by - 2 * cy + dy));
  }
  return {
    // The furthest the polygon of `steps` can lie from the curve: a chord over a step h is within h*h/8 of the second derivative.
    error: (steps) => (3 * bend) / (4 * steps * steps),
    // The fewest steps whose error is at most `most`.
    stepsWithin: (most) => Math.max(1, Math.ceil(Math.sqrt((3 * bend) / (4 * most)))),
    polygon(steps) {
      let px = nums[0], py = nums[1];
      const poly = [[px, py]];
      for (let i = 2; i + 5 < nums.length; i += 6) {
        const [c1x, c1y, c2x, c2y, ex, ey] = nums.slice(i, i + 6);
        for (let s = 1; s <= steps; s++) {
          const t = s / steps, u = 1 - t;
          poly.push([
            u * u * u * px + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * ex,
            u * u * u * py + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * ey,
          ]);
        }
        px = ex;
        py = ey;
      }
      return poly;
    },
  };
}
// The outline as a polygon, 8 steps a piece unless told otherwise.
export const blobPolygon = (rects, pad, steps = 8) => blobOutline(rects, pad).polygon(steps);

// Whether a point is inside a polygon (even-odd rule).
export function insidePolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function blobShape(rects, pad = GROUP_PAD, prev = null) {
  if (rects.length === 0) return null;
  const { pts, radius, start, pieces, counts } = outlineOf(rects, pad, prev);
  let minX = Infinity;
  let maxX = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    maxX = Math.max(maxX, r.x + r.width);
  }
  const cx = (minX + maxX) / 2;
  const s = scan(start, pieces);
  const crestY = plainTop(pts, radius, cx) - TITLE_LIFT;
  return { d: toPath(start, pieces), left: s.left, right: s.right, top: s.top, bottom: s.bottom, crest: [cx, crestY], counts };
}

// The share of its size a group's title is drawn at, at this zoom. Its font never drops below TITLE_MIN_PX.
export function groupTitleShare(zoom) {
  const share = Math.min(1, Math.max(TITLE_MIN_SHARE, 1 - (TITLE_SHRINK_FROM - zoom)));
  return Math.max(TITLE_MIN_PX, TITLE.group.size * share) / TITLE.group.size;
}

// Whether a subgroup's title would touch its group's title on screen. a and b have crest (world) and box
// ([width, height] in px, which is screen px because the title is drawn at 1 / scale).
export function crowded(a, b, scale) {
  const dx = Math.abs(a.crest[0] - b.crest[0]) * scale;
  const dy = Math.abs(a.crest[1] - b.crest[1]) * scale;
  return dx < (a.box[0] + b.box[0]) / 2 + CROWD_GAP && dy < (a.box[1] + b.box[1]) / 2 + CROWD_GAP;
}

const centreOf = (r) => [r.x + r.width / 2, r.y + r.height / 2];

// The point of a convex hull nearest to p: p itself when p is inside, else the nearest point of an edge. It moves
// continuously with p, so a tether's start never jumps. A hull of one or two points has no inside.
export function nearestOnHull(poly, p) {
  if (poly.length === 1) return poly[0];
  let inside = poly.length >= 3;
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    if (ex * (p[1] - a[1]) - ey * (p[0] - a[0]) < 0) inside = false;
    const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / (ex * ex + ey * ey || 1)));
    const q = [a[0] + ex * t, a[1] + ey * t];
    const dist = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (dist < bestDist) {
      bestDist = dist;
      best = q;
    }
  }
  return inside ? p : best;
}

// The capsule from a to b, of radius ARM_PAD. Its edges are cut every SCALLOP from a, so a longer capsule only adds
// scallops at b, which the far cloud covers. Empty when a and b coincide: the far cloud is then the whole arm.
function capsulePath(a, b) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 1e-6) return '';
  const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
  const n = [u[1], -u[0]];
  const count = Math.ceil(len / SCALLOP);
  const at = (d, side) => [a[0] + u[0] * d + n[0] * side * ARM_PAD, a[1] + u[1] * d + n[1] * side * ARM_PAD];
  const cut = (j) => Math.min(j * SCALLOP, len);
  const pieces = [];
  for (let j = 0; j < count; j++) pushScallop(pieces, at(cut(j), 1), at(cut(j + 1), 1), n);
  pieces.push(arcPiece(b, ARM_PAD, at(len, 1), at(len, -1), Math.PI));
  for (let j = count - 1; j >= 0; j--) pushScallop(pieces, at(cut(j + 1), -1), at(cut(j), -1), [-n[0], -n[1]]);
  pieces.push(arcPiece(a, ARM_PAD, at(0, -1), at(0, 1), Math.PI));
  return toPath(at(0, 1), pieces);
}

// A tether arm as one d: the capsule from its start to the far card's centre, and a small cloud round the far card.
// Both fill as one shape. Nothing here depends on the last draw, so an arm never inherits another's geometry.
export function armPath(start, far) {
  const cloud = outlineOf([far], SUB_PAD, null);
  return `${capsulePath(start, centreOf(far))} ${toPath(cloud.start, cloud.pieces)}`.trimStart();
}

// Whether the rects and the padding are the ones an entry was last drawn with. Allocates nothing.
function sameRects(key, rects, pad) {
  if (key === null || key.length !== rects.length * 4 + 1 || key[key.length - 1] !== pad) return false;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    const k = i * 4;
    if (key[k] !== r.x || key[k + 1] !== r.y || key[k + 2] !== r.width || key[k + 3] !== r.height) return false;
  }
  return true;
}

function rectsKey(rects, pad) {
  const key = new Float64Array(rects.length * 4 + 1);
  rects.forEach((r, i) => {
    key[i * 4] = r.x;
    key[i * 4 + 1] = r.y;
    key[i * 4 + 2] = r.width;
    key[i * 4 + 3] = r.height;
  });
  key[key.length - 1] = pad;
  return key;
}

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  node.append(...children);
  return node;
}

// svg holds the outlines and the arms, under the links. Bottom to top: the group rims and arms, the group bodies,
// the subgroup arm rims, the subgroup bodies and dashed rims, and the subgroup arms. A group's arms sit under every
// body. A subgroup's arm rim sits over the group bodies, so its outline shows where it crosses another cloud, and
// its arm paint sits over its own rim. titles is a second svg, placed by the caller between the links and the cards:
// the titles sit above the links and below the cards. Clouds and titles take the press, arms do not.
export function createBlobs(svg, { titles } = {}) {
  if (!titles) throw new TypeError('createBlobs needs { titles }: the svg for the titles, above the links');
  const doc = svg.ownerDocument;
  svg.style.pointerEvents = 'none';
  titles.style.pointerEvents = 'none';
  const rimLayer = el(doc, 'g', { class: 'blobs-rims' });
  const groupArmLayer = el(doc, 'g', { class: 'blobs-group-arms' });
  const groupLayer = el(doc, 'g', { class: 'blobs-groups' });
  const subArmRimLayer = el(doc, 'g', { class: 'blobs-sub-arm-rims' });
  const subLayer = el(doc, 'g', { class: 'blobs-subs' });
  const subArmLayer = el(doc, 'g', { class: 'blobs-sub-arms' });
  const groupTitles = el(doc, 'g', { class: 'blobs-group-titles' });
  const subTitles = el(doc, 'g', { class: 'blobs-sub-titles' });
  svg.append(rimLayer, groupArmLayer, groupLayer, subArmRimLayer, subLayer, subArmLayer);
  titles.append(groupTitles, subTitles);
  const entries = new Map();
  let frame = 0;

  function build(blob) {
    const sub = blob.parent !== null;
    const size = TITLE[sub ? 'sub' : 'group'];
    const body = el(doc, 'path', { class: 'paint blob-body', 'data-group': blob.group, 'data-blob': blob.id });
    const rim = el(doc, 'path', { class: 'blob-rim', 'data-sub': sub ? 'yes' : 'no' });
    const pill = el(doc, 'rect', { class: 'pill', y: -size.height / 2, height: size.height });
    const text = el(doc, 'text', { class: 'blob-text', 'font-size': size.size });
    const title = el(doc, 'g', { class: 'blob-title', 'data-sub': sub ? 'yes' : 'no', 'data-blob': blob.id }, [pill, text]);
    if (sub) {
      subLayer.append(body, rim);
    } else {
      groupLayer.append(body);
      rimLayer.append(rim);
    }
    (sub ? subTitles : groupTitles).append(title);
    return { body, rim, title, pill, text, size, arms: [], hull: null, key: null, geom: null, counts: null, kept: false, scale: 0, crest: null, width: 0, box: [0, 0], seen: 0 };
  }

  // An arm is a rim, under the bodies, and a paint, at its own level. The rim is what shows past the arm's edge.
  function newArm(sub, group) {
    const rim = el(doc, 'path', { class: 'arm-rim', 'data-sub': sub ? 'yes' : 'no' });
    const paint = el(doc, 'path', { class: 'paint', 'data-group': group });
    (sub ? subArmRimLayer : rimLayer).append(rim);
    (sub ? subArmLayer : groupArmLayer).append(paint);
    return { rim, paint, far: null };
  }

  function removeArm(arm) {
    arm.rim.remove();
    arm.paint.remove();
  }

  // Whether an arm was last drawn to this far card. Allocates nothing.
  function sameFar(far, rect) {
    return far !== null && far[0] === rect.x && far[1] === rect.y && far[2] === rect.width && far[3] === rect.height;
  }

  // Redraws only what changed: the outline when the cards move, the title's transform when the zoom does. Scallop counts are
  // kept from the last draw only with `keep`, for a drag. Without it the outline is the one a new page draws, which is what
  // the layout works with, so a cloud last drawn with kept counts is drawn again.
  function draw(entry, blob, scale, keep) {
    const pad = blob.parent === null ? GROUP_PAD : SUB_PAD;
    let moved = false;
    if ((entry.kept && !keep) || !sameRects(entry.key, blob.rects, pad)) {
      moved = true;
      entry.kept = keep;
      entry.key = rectsKey(blob.rects, pad);
      entry.geom = blobShape(blob.rects, pad, keep ? entry.counts : null);
      entry.counts = entry.geom ? entry.geom.counts : null;
      entry.crest = entry.geom ? entry.geom.crest : null;
      const d = entry.geom ? entry.geom.d : '';
      entry.body.setAttribute('d', d);
      entry.rim.setAttribute('d', d);
      entry.title.classList.toggle('is-empty', entry.geom === null);
    }
    // The title is drawn at its screen size over scale, so it keeps that size on screen. A group's shrinks when zoomed out.
    const shrink = blob.parent === null ? groupTitleShare(scale) : 1;
    let textChanged = false;
    if (entry.text.textContent !== blob.title) {
      textChanged = true;
      entry.text.textContent = blob.title;
      const width = Math.round(blob.title.length * entry.size.size * 0.62) + 2 * entry.size.pad;
      entry.pill.setAttribute('width', width);
      entry.pill.setAttribute('x', -width / 2);
      entry.width = width;
    }
    if (entry.geom && (moved || textChanged || entry.scale !== scale)) {
      entry.title.setAttribute('transform', `translate(${f(entry.crest[0])} ${f(entry.crest[1])}) scale(${shrink / scale})`);
      entry.box = [entry.width * shrink, entry.size.height * shrink];
      entry.scale = scale;
    }
    entry.title.classList.toggle('is-hidden', blob.parent !== null && scale < SUB_TITLE_MIN_SCALE);

    // An arm needs a card to start from, so a blob with no shape has none. Its start is on the cards' hull, which is
    // only worked out again when the cards moved. An arm whose far card did not move is skipped before that.
    const far = (entry.geom && blob.tethers) || [];
    while (entry.arms.length > far.length) removeArm(entry.arms.pop());
    while (entry.arms.length < far.length) entry.arms.push(newArm(blob.parent !== null, blob.group));
    if (moved) entry.hull = null;
    far.forEach((rect, i) => {
      const arm = entry.arms[i];
      if (!moved && sameFar(arm.far, rect)) return;
      entry.hull ??= hull(blob.rects.map(centreOf));
      arm.far = Float64Array.of(rect.x, rect.y, rect.width, rect.height);
      const d = armPath(nearestOnHull(entry.hull, centreOf(rect)), rect);
      arm.rim.setAttribute('d', d);
      arm.paint.setAttribute('d', d);
    });
  }

  function update(blobs, scale, { keep = false } = {}) {
    if (!(scale > 0)) throw new TypeError('update needs scale, the zoom');
    frame += 1;
    for (const blob of blobs) {
      let entry = entries.get(blob.id);
      if (!entry) {
        entry = build(blob);
        entries.set(blob.id, entry);
      }
      entry.seen = frame;
      draw(entry, blob, scale, keep);
    }
    // A subgroup's title gives way when it would touch its group's title.
    for (const blob of blobs) {
      if (blob.parent === null) continue;
      const sub = entries.get(blob.id);
      const group = entries.get(blob.parent);
      const touching = Boolean(sub.crest && group?.crest && crowded(sub, group, scale));
      sub.title.classList.toggle('is-crowded', touching);
    }
    for (const [id, entry] of entries) {
      if (entry.seen === frame) continue;
      entry.body.remove();
      entry.rim.remove();
      entry.title.remove();
      for (const arm of entry.arms) removeArm(arm);
      entries.delete(id);
    }
  }

  return { update };
}
