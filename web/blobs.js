// Blobs: cloud-like outlines around the cards of a group or subgroup, with the title on the outline's top.
// The outline is the hull of the cards' core corners grown by a radius, and each straight edge is cut into
// scallops that bulge outward. So it holds every card and has no long straight side.
// Titles are candy pills sized in screen pixels: update(blobs, scale) gets the zoom.

const NS = 'http://www.w3.org/2000/svg';
// Room between a group's outline and its cards, and the same for a subgroup.
const GROUP_PAD = 44;
const SUB_PAD = 8;
const SCALLOP = 110; // world length of one scallop along an edge
const BULGE = 0.25; // a scallop bulges out by this share of its own chord
const SAMPLES = 16; // points per piece when sampling the outline
const TITLE = {
  group: { size: 15, height: 30, pad: 14 },
  sub: { size: 12, height: 22, pad: 10 },
};
const SUB_TITLE_MIN_SCALE = 0.5; // subgroup titles hide below this zoom
const f = (v) => Math.round(v * 10) / 10;
const add = (p, v, s) => [p[0] + v[0] * s, p[1] + v[1] * s];
const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

// Andrew's monotone chain. Returns the hull counter-clockwise (in x right, y down coordinates, left turns).
export function hull(points) {
  const unique = [...new Map(points.map((p) => [p.join(','), p])).values()];
  const pts = unique.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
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

// A scallop from p to q, bulging outward along nrm. It is a shallow arc whose bulge is BULGE of its chord.
function bump(p, q, nrm) {
  const half = Math.hypot(q[0] - p[0], q[1] - p[1]) / 2;
  const x = 2 * Math.atan(2 * BULGE); // half the arc's angle, from tan(x / 2) = 2 * bulge / chord
  const R = half / Math.sin(x);
  const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const c = [mid[0] - nrm[0] * R * Math.cos(x), mid[1] - nrm[1] * R * Math.cos(x)];
  return arcPiece(c, R, p, q, 2 * x);
}

// The outline as cubic pieces from its start point, all turning the same way. Corners are arcs of radius r
// about each hull point. Each hull edge is offset by r and cut into scallops.
function outline(pts, r) {
  if (pts.length === 1) {
    const [x, y] = pts[0];
    const ring = [[x + r, y], [x, y + r], [x - r, y], [x, y - r]];
    return { start: ring[0], pieces: ring.map((p, i) => arcPiece([x, y], r, p, ring[(i + 1) % 4], Math.PI / 2)) };
  }
  const n = pts.length;
  const normals = pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return [(q[1] - p[1]) / len, -(q[0] - p[0]) / len];
  });
  const start = add(pts[0], normals[0], r);
  const pieces = [];
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const from = add(pts[i], normals[i], r);
    const to = add(pts[next], normals[i], r);
    const count = Math.max(1, Math.round(Math.hypot(to[0] - from[0], to[1] - from[1]) / SCALLOP));
    for (let j = 0; j < count; j++) pieces.push(bump(lerp(from, to, j / count), lerp(from, to, (j + 1) / count), normals[i]));
    const [a, b] = [normals[i], normals[next]];
    const turn = Math.atan2(Math.abs(a[0] * b[1] - a[1] * b[0]), a[0] * b[0] + a[1] * b[1]);
    pieces.push(arcPiece(pts[next], r, to, add(pts[next], b, r), turn));
  }
  return { start, pieces };
}

// Points along the outline: enough to find its bounds and its topmost point.
function sample(start, pieces) {
  const pts = [start];
  let p0 = start;
  for (const [c1, c2, p1] of pieces) {
    for (let s = 1; s <= SAMPLES; s++) {
      const t = s / SAMPLES;
      const u = 1 - t;
      pts.push([0, 1].map((i) => u ** 3 * p0[i] + 3 * u * u * t * c1[i] + 3 * u * t * t * c2[i] + t ** 3 * p1[i]));
    }
    p0 = p1;
  }
  return pts;
}

function toPath(start, pieces) {
  let d = `M${f(start[0])} ${f(start[1])}`;
  for (const [c1, c2, p1] of pieces) d += ` C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(p1[0])} ${f(p1[1])}`;
  return `${d} Z`;
}

// Shape of one blob from its cards, or null when it has none. d is the outline, left/right/top/bottom its
// bounds, and crest its topmost point, where the title goes.
export function blobShape(rects, pad = GROUP_PAD) {
  if (rects.length === 0) return null;
  const centres = [];
  let reach = 0;
  for (const r of rects) {
    const q = Math.min(r.width, r.height) / 2;
    reach = Math.max(reach, Math.SQRT2 * q);
    const x0 = r.x + q;
    const x1 = r.x + r.width - q;
    const y0 = r.y + q;
    const y1 = r.y + r.height - q;
    centres.push([x0, y0], [x1, y0], [x0, y1], [x1, y1]);
  }
  const { start, pieces } = outline(hull(centres), reach + pad);
  const pts = sample(start, pieces);
  const crest = pts.reduce((best, p) => (p[1] < best[1] ? p : best));
  return {
    d: toPath(start, pieces),
    left: Math.min(...pts.map((p) => p[0])),
    right: Math.max(...pts.map((p) => p[0])),
    top: crest[1],
    bottom: Math.max(...pts.map((p) => p[1])),
    crest,
  };
}

// Path from the nearest card of the blob to the nearest point of a far card.
export function tetherPath(ownRects, far) {
  const fc = [far.x + far.width / 2, far.y + far.height / 2];
  let from = null;
  let best = Infinity;
  for (const r of ownRects) {
    const c = [r.x + r.width / 2, r.y + r.height / 2];
    const dist = Math.hypot(c[0] - fc[0], c[1] - fc[1]);
    if (dist < best) {
      best = dist;
      from = c;
    }
  }
  if (!from) return '';
  const tx = Math.min(Math.max(from[0], far.x), far.x + far.width);
  const ty = Math.min(Math.max(from[1], far.y), far.y + far.height);
  return `M${f(from[0])} ${f(from[1])} L${f(tx)} ${f(ty)}`;
}

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  node.append(...children);
  return node;
}

// svg holds the outlines, under the links. titles is a second svg, placed by the caller between the links and
// the cards: the titles sit above the links and below the cards. It takes no pointer, so clicks pass through.
export function createBlobs(svg, { titles } = {}) {
  if (!titles) throw new TypeError('createBlobs needs { titles }: the svg for the titles, above the links');
  const doc = svg.ownerDocument;
  svg.style.pointerEvents = 'none';
  titles.style.pointerEvents = 'none';
  const groupLayer = el(doc, 'g', { class: 'blobs-groups' });
  const subLayer = el(doc, 'g', { class: 'blobs-subs' });
  const tetherLayer = el(doc, 'g', { class: 'blobs-tethers' });
  const groupTitles = el(doc, 'g', { class: 'blobs-group-titles' });
  const subTitles = el(doc, 'g', { class: 'blobs-sub-titles' });
  svg.append(groupLayer, subLayer, tetherLayer);
  titles.append(groupTitles, subTitles);
  const entries = new Map();

  function build(blob) {
    const sub = blob.parent !== null;
    const size = TITLE[sub ? 'sub' : 'group'];
    const shape = el(doc, 'path', { class: 'shape' });
    const pill = el(doc, 'rect', { class: 'pill', y: -size.height / 2, height: size.height });
    const text = el(doc, 'text', { class: 'blob-text', 'font-size': size.size });
    const title = el(doc, 'g', { class: 'blob-title', 'data-sub': sub ? 'yes' : 'no' }, [pill, text]);
    const g = el(doc, 'g', { class: 'blob', 'data-group': blob.group, 'data-sub': sub ? 'yes' : 'no' }, [shape]);
    (sub ? subLayer : groupLayer).append(g);
    (sub ? subTitles : groupTitles).append(title);
    return { g, shape, title, pill, text, size, tethers: [] };
  }

  function draw(entry, blob, scale) {
    const pad = blob.parent === null ? GROUP_PAD : SUB_PAD;
    const shape = blobShape(blob.rects, pad);
    entry.g.classList.toggle('is-empty', shape === null);
    entry.title.classList.toggle('is-empty', shape === null);
    if (shape) {
      entry.shape.setAttribute('d', shape.d);
      // The title is drawn at 1 / scale, so it keeps its size on screen.
      entry.title.setAttribute('transform', `translate(${f(shape.crest[0])} ${f(shape.crest[1])}) scale(${1 / scale})`);
    }
    entry.title.classList.toggle('is-hidden', blob.parent !== null && scale < SUB_TITLE_MIN_SCALE);
    if (entry.text.textContent !== blob.title) {
      entry.text.textContent = blob.title;
      const width = Math.round(blob.title.length * entry.size.size * 0.62) + 2 * entry.size.pad;
      entry.pill.setAttribute('width', width);
      entry.pill.setAttribute('x', -width / 2);
    }

    const far = blob.tethers ?? [];
    while (entry.tethers.length < far.length) {
      const path = el(doc, 'path', { class: 'tether' });
      tetherLayer.append(path);
      entry.tethers.push(path);
    }
    while (entry.tethers.length > far.length) entry.tethers.pop().remove();
    far.forEach((rect, i) => entry.tethers[i].setAttribute('d', tetherPath(blob.rects, rect)));
  }

  function update(blobs, scale) {
    if (!(scale > 0)) throw new TypeError('update needs scale, the zoom');
    const keep = new Set();
    for (const blob of blobs) {
      keep.add(blob.id);
      let entry = entries.get(blob.id);
      if (!entry) {
        entry = build(blob);
        entries.set(blob.id, entry);
      }
      draw(entry, blob, scale);
    }
    for (const [id, entry] of entries) {
      if (keep.has(id)) continue;
      entry.g.remove();
      entry.title.remove();
      for (const t of entry.tethers) t.remove();
      entries.delete(id);
    }
  }

  return { update };
}
