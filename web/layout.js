// Card layout for the canvas: a d3-force simulation with rectangle collision, linked cards pulling
// each other, and whole groups pushing each other apart. Also the pure helpers the canvas and the
// tests share: blob membership, framing, and position storage.
// Nodes are plain objects {id, group, subgroup, width, height, x, y, fx, fy, pinned, held}; x and y are centres.
// In the page d3 is the vendored global; under node --test it comes from the package.
const d3 = globalThis.d3 ?? (await import('d3'));

export const GAP = 14; // space kept between cards
export const TETHER = 260; // a pinned card this far from its group's other cards leaves the blob

export function rectOf(n) {
  return { x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height };
}

function boundsOf(rects) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width); y1 = Math.max(y1, r.y + r.height);
  }
  return { x0, y0, x1, y1 };
}

function distanceTo(rect, box) {
  const dx = Math.max(box.x0 - (rect.x + rect.width), rect.x - box.x1, 0);
  const dy = Math.max(box.y0 - (rect.y + rect.height), rect.y - box.y1, 0);
  return Math.hypot(dx, dy);
}

// Splits a group's cards into those inside its blob and tethered ones: dropped (or held) cards
// that sit TETHER or more away from the rest of the group.
export function splitMembers(members) {
  const anchored = members.filter((m) => !(m.pinned || m.held));
  if (!anchored.length) return { inside: members, tethered: [] };
  const box = boundsOf(anchored.map(rectOf));
  const inside = [], tethered = [];
  for (const m of members) {
    (m.pinned || m.held) && distanceTo(rectOf(m), box) > TETHER ? tethered.push(m) : inside.push(m);
  }
  return { inside, tethered };
}

// The blobs for the board: one per group, one per subgroup inside it. Each has the rects of its
// cards and the rects of its tethered cards.
export function blobsFor(nodes, groups) {
  const out = [];
  for (const g of groups) {
    const members = nodes.filter((n) => n.group === g.id);
    if (!members.length) continue;
    const { inside, tethered } = splitMembers(members);
    out.push({ id: g.id, title: g.title, group: g.id, parent: null, rects: inside.map(rectOf), tethers: tethered.map(rectOf) });
    for (const s of [...new Set(members.map((m) => m.subgroup).filter(Boolean))]) {
      const sub = splitMembers(members.filter((m) => m.subgroup === s));
      out.push({ id: `${g.id}/${s}`, title: s, group: g.id, parent: g.id, rects: sub.inside.map(rectOf), tethers: sub.tethered.map(rectOf) });
    }
  }
  return out;
}

// Rectangle collision: pushes overlapping cards apart along the shallower axis. A fixed card
// (fx set) does not move; the other card takes the whole push.
function rectCollide(gap) {
  let ns = [];
  const force = () => {
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < ns.length; i++) for (let j = i + 1; j < ns.length; j++) {
      const a = ns[i], b = ns[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const ox = (a.width + b.width) / 2 + gap - Math.abs(dx), oy = (a.height + b.height) / 2 + gap - Math.abs(dy);
      if (ox <= 0 || oy <= 0) continue;
      const wa = a.fx == null ? 1 : 0, wb = b.fx == null ? 1 : 0, tot = wa + wb;
      if (!tot) continue;
      if (ox < oy) {
        const s = (dx < 0 ? -1 : 1) * ox;
        a.x -= (s * wa) / tot; b.x += (s * wb) / tot;
      } else {
        const s = (dy < 0 ? -1 : 1) * oy;
        a.y -= (s * wa) / tot; b.y += (s * wb) / tot;
      }
    }
  };
  force.initialize = (nodes) => (ns = nodes);
  return force;
}

// Whole groups push each other apart: if two groups' blobs would overlap, their free cards move apart.
function groupPush(gap) {
  let ns = [];
  const force = () => {
    const byGroup = new Map();
    for (const n of ns) byGroup.set(n.group, [...(byGroup.get(n.group) ?? []), n]);
    const boxes = [...byGroup.values()].map((members) => {
      const inside = splitMembers(members).inside;
      return { members: inside, box: boundsOf(inside.map(rectOf)) };
    }).filter((b) => b.members.length);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      const ox = Math.min(a.box.x1, b.box.x1) - Math.max(a.box.x0, b.box.x0) + gap;
      const oy = Math.min(a.box.y1, b.box.y1) - Math.max(a.box.y0, b.box.y0) + gap;
      if (ox <= 0 || oy <= 0) continue;
      const axis = ox < oy ? 'x' : 'y';
      const centre = (r) => (axis === 'x' ? (r.x0 + r.x1) / 2 : (r.y0 + r.y1) / 2);
      // Damped: a full push each tick overshoots while links pull members back, and the spread runs away.
      const amount = ((axis === 'x' ? ox : oy) / 2) * 0.3;
      const dir = centre(a.box) <= centre(b.box) ? -1 : 1;
      for (const m of a.members) if (m.fx == null) m[axis] += dir * amount;
      for (const m of b.members) if (m.fx == null) m[axis] -= dir * amount;
    }
  };
  force.initialize = (nodes) => (ns = nodes);
  return force;
}

// The simulation. `setGraph` gives it the cards and links; `hold` / `move` / `release` follow a drag;
// `settle` wakes it for a while. onTick runs on each frame of movement, onEnd when it stops.
export function createLayout({ reduced = false, onTick = () => {}, onEnd = () => {} } = {}) {
  let boost = 0.05; // link strength: gentle at rest, harder while a card is held
  const sim = d3.forceSimulation()
    .stop()
    .alphaDecay(reduced ? 0.08 : 0.04)
    .velocityDecay(0.4)
    .force('collide', rectCollide(GAP))
    .force('groups', groupPush(40))
    .force('homeX', d3.forceX((d) => d.homeX).strength(0.03)) // weak: groups stay roughly in their place
    .force('homeY', d3.forceY((d) => d.homeY).strength(0.03))
    .force('charge', d3.forceManyBody().strength(-25).distanceMax(220))
    // A rest length near zero makes a link a pull only; at 200 it pushed linked cards apart.
    .force('link', d3.forceLink().id((d) => d.id).distance(60).strength(() => boost))
    .on('tick', onTick)
    .on('end', onEnd);

  return {
    setGraph(nodes, links) {
      for (const n of nodes) { n.homeX ??= n.x; n.homeY ??= n.y; }
      sim.nodes(nodes);
      sim.force('link').links(links.map((l) => ({ source: l.source, target: l.target })));
    },
    hold(n) {
      n.held = true; n.fx = n.x; n.fy = n.y;
      boost = 0.6;
      sim.alpha(Math.max(sim.alpha(), 0.3)).alphaTarget(0.3).restart();
    },
    move(n, x, y) {
      n.fx = x; n.fy = y;
    },
    release(n) {
      n.held = false;
      if (!n.pinned) { n.fx = null; n.fy = null; }
      boost = 0.05;
      sim.alphaTarget(0);
    },
    settle(alpha = 0.6) {
      sim.alpha(Math.max(sim.alpha(), alpha)).restart();
    },
    // runs ticks synchronously (used by the tests and to finish a settle in one go)
    tick(n = 1) {
      sim.tick(n);
    },
  };
}

// The view ({x, y, k}, screen = world * k + x) that shows a rect centred in a viewport of `size`.
export function fitRect(rect, size, { maxK = 1, pad = 60 } = {}) {
  const k = Math.max(0.05, Math.min(maxK, (size.width - 2 * pad) / rect.width, (size.height - 2 * pad) / rect.height));
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  return { k, x: size.width / 2 - cx * k, y: size.height / 2 - cy * k };
}

export function unionOf(rects) {
  const b = boundsOf(rects);
  return { x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 };
}

// Frames two rects together, or returns null when that would need a scale below minK (unreadable titles).
export function frameBoth(a, b, size, minK, pad = 60) {
  const v = fitRect(unionOf([a, b]), size, { maxK: 1, pad });
  return v.k >= minK ? v : null;
}

// The place a stored view and card positions live: {view, nodes: {id: [x, y, pinned]}}, under one key.
export function createPositionStore(storage, key = 'whatamidoing.canvas') {
  const empty = () => ({ view: null, nodes: {} });
  return {
    load() {
      try {
        return JSON.parse(storage.getItem(key)) ?? empty();
      } catch {
        return empty();
      }
    },
    save(state) {
      storage.setItem(key, JSON.stringify(state));
    },
  };
}
