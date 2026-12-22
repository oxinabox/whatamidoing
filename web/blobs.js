// Blobs: soft outlines around the cards of a group or subgroup. Title at the top, a tether to each far card.
// The outline is the hull of every card's core corners grown by one radius. One card gives a pill, never a box.

const NS = 'http://www.w3.org/2000/svg';
// A group's padding leaves room for its title above the top of a subgroup, which sits closer to its cards.
export const GROUP_PAD = 44;
export const SUB_PAD = 8;
const TITLE_TOP = 10;
const f = (v) => Math.round(v * 10) / 10;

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

// The outline of hull points grown by radius r: straight edges offset outward, arcs at each corner.
function outline(pts, r) {
  if (pts.length === 1) {
    const [x, y] = pts[0];
    return `M${f(x - r)} ${f(y)} A${f(r)} ${f(r)} 0 1 1 ${f(x + r)} ${f(y)} A${f(r)} ${f(r)} 0 1 1 ${f(x - r)} ${f(y)} Z`;
  }
  const n = pts.length;
  const normals = pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len = Math.hypot(dx, dy) || 1;
    return [dy / len, -dx / len];
  });
  const at = (p, nrm) => `${f(p[0] + nrm[0] * r)} ${f(p[1] + nrm[1] * r)}`;
  let d = `M${at(pts[0], normals[0])}`;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    d += ` L${at(pts[next], normals[i])} A${f(r)} ${f(r)} 0 0 1 ${at(pts[next], normals[next])}`;
  }
  return `${d} Z`;
}

// Shape of one blob from its cards, or null when it has none.
// Returns the path and the bounds, so callers can place the title and check containment.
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
  const radius = reach + pad;
  const pts = hull(centres);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const bounds = {
    left: Math.min(...xs) - radius,
    right: Math.max(...xs) + radius,
    top: Math.min(...ys) - radius,
    bottom: Math.max(...ys) + radius,
  };
  return { d: outline(pts, radius), ...bounds, cx: (bounds.left + bounds.right) / 2 };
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

export function createBlobs(svg) {
  const doc = svg.ownerDocument;
  svg.style.pointerEvents = 'none';
  const groupLayer = el(doc, 'g', { class: 'blobs-groups' });
  const subLayer = el(doc, 'g', { class: 'blobs-subs' });
  const tetherLayer = el(doc, 'g', { class: 'blobs-tethers' });
  svg.append(groupLayer, subLayer, tetherLayer);
  const entries = new Map();

  function build(blob) {
    const shape = el(doc, 'path', { class: 'shape' });
    const title = el(doc, 'text', { class: 'blob-title' });
    const g = el(doc, 'g', { class: 'blob', 'data-group': blob.group, 'data-sub': blob.parent === null ? 'no' : 'yes' }, [shape, title]);
    (blob.parent === null ? groupLayer : subLayer).append(g);
    return { g, shape, title, tethers: [] };
  }

  function draw(entry, blob) {
    const pad = blob.parent === null ? GROUP_PAD : SUB_PAD;
    const shape = blobShape(blob.rects, pad);
    entry.g.classList.toggle('is-empty', shape === null);
    if (shape) {
      entry.shape.setAttribute('d', shape.d);
      entry.title.setAttribute('x', f(shape.cx));
      entry.title.setAttribute('y', f(shape.top + TITLE_TOP));
    }
    if (entry.title.textContent !== blob.title) entry.title.textContent = blob.title;

    const far = blob.tethers ?? [];
    while (entry.tethers.length < far.length) {
      const path = el(doc, 'path', { class: 'tether' });
      tetherLayer.append(path);
      entry.tethers.push(path);
    }
    while (entry.tethers.length > far.length) entry.tethers.pop().remove();
    far.forEach((rect, i) => entry.tethers[i].setAttribute('d', tetherPath(blob.rects, rect)));
  }

  function update(blobs) {
    const keep = new Set();
    for (const blob of blobs) {
      keep.add(blob.id);
      let entry = entries.get(blob.id);
      if (!entry) {
        entry = build(blob);
        entries.set(blob.id, entry);
      }
      draw(entry, blob);
    }
    for (const [id, entry] of entries) {
      if (keep.has(id)) continue;
      entry.g.remove();
      for (const t of entry.tethers) t.remove();
      entries.delete(id);
    }
  }

  return { update };
}
