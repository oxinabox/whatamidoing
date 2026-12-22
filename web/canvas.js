// The board canvas. Cards float on one field with their groups drawn round them. This module owns the
// view and the card positions, the only things it stores. It draws the board it is given and never changes it.
import {
  blobsFor, createLayout, createPositionStore, fitRect, frameBoth, GAP, rectOf, unionOf,
} from './layout.js';
import { createMinimap } from './minimap.js';

const NS = 'http://www.w3.org/2000/svg';
const TITLE_PX = 14; // cards.js sets card titles at this size at zoom 1
const MIN_TITLE_PX = 12; // a followed link keeps titles at least this big on screen
const MIN_FOLLOW_K = MIN_TITLE_PX / TITLE_PX;
const MIN_K = 0.1, MAX_K = 2;
const EDGE = 56, EDGE_SPEED = 14; // px band at each edge that pans a dragged card, px per frame
const ARROW = 70;
const SLOP = 4; // px a press may move before it counts as a drag
const WRAP = 2200; // home rows wrap at this width, in world px
const SHELF_GAP = 2 * GAP + 40;
const HINT_INSET = 16, HINT_BOTTOM = 160; // the bottom strip is kept clear of hints, so cards there show
const CONTROL = 'button, input, textarea, select, .canvas-controls';
const TYPING = /^(input|textarea|select)$/i;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createCanvas({ root, renderCard, createLinks, createBlobs, storage, reduced = false }) {
  const store = createPositionStore(storage);
  const saved = store.load();
  const known = saved.nodes ?? {};
  let view = saved.view ?? null;
  const back = [];
  const items = new Map(); // id -> { data, node, slot }
  let groups = [], links = [];
  let activeId = null;
  let dropped = false; // a drag just ended, so the click that follows is swallowed
  let glideId = 0, saveTimer = 0;

  const svgLayer = () => {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('class', 'canvas-layer');
    return s;
  };
  const world = document.createElement('div');
  world.className = 'canvas-world';
  // Stacking, bottom to top: blobs, links, cards, then the front copies of active links.
  const blobLayer = svgLayer(), lineLayer = svgLayer(), frontLayer = svgLayer();
  const cardsLayer = document.createElement('div');
  cardsLayer.className = 'canvas-cards';
  world.append(blobLayer, lineLayer, cardsLayer, frontLayer);
  const controls = document.createElement('div');
  controls.className = 'canvas-controls';
  const bar = document.createElement('div');
  bar.className = 'canvas-bar';
  root.append(world, controls);

  const layout = createLayout({ reduced, onTick: draw, onEnd: persist });
  const blobs = createBlobs(blobLayer);
  const lines = createLinks(lineLayer, { onFollow: followLink, front: frontLayer });
  const minimap = createMinimap(controls, {
    onMove: (x, y) => { view = centreView({ x, y, width: 0, height: 0 }, view.k); draw(); scheduleSave(); },
  });
  const hints = new Map();

  const size = () => ({ width: root.clientWidth, height: root.clientHeight });
  const toWorld = (cx, cy) => {
    const r = root.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k };
  };
  const itemOf = (target) => {
    const slot = target.closest?.('.canvas-slot');
    for (const item of items.values()) if (item.slot === slot) return item;
    return null;
  };
  const nodeRect = (id) => (items.has(id) ? rectOf(items.get(id).node) : null);
  const onScreen = (r) => {
    const s = size();
    const x = r.x * view.k + view.x, y = r.y * view.k + view.y;
    return x >= 0 && y >= 0 && x + r.width * view.k <= s.width && y + r.height * view.k <= s.height;
  };
  const centreView = (r, k) => {
    const s = size();
    return { k, x: s.width / 2 - (r.x + r.width / 2) * k, y: s.height / 2 - (r.y + r.height / 2) * k };
  };

  for (const [label, name, fn] of [
    ['\u2212', 'Zoom out', () => zoomCentre(1 / 1.25)],
    ['+', 'Zoom in', () => zoomCentre(1.25)],
    ['All', 'Show all (0)', showAll],
    ['Back', 'Back to the last view (b)', goBack],
  ]) {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = name;
    b.setAttribute('aria-label', name);
    b.addEventListener('click', fn);
    bar.append(b);
  }
  controls.prepend(bar);

  // Drawing. The sim calls draw on every tick; gestures call it on every move.
  function draw() {
    const nodes = [], rects = new Map();
    for (const { node, slot } of items.values()) {
      nodes.push(node);
      slot.style.transform = `translate(${node.x - node.width / 2}px, ${node.y - node.height / 2}px)`;
      rects.set(node.id, rectOf(node));
    }
    const bl = blobsFor(nodes, groups);
    blobs.update(bl);
    lines.update({ links, rects, activeId });
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    minimap.update({ rects: [...rects.values()], view, size: size() });
    updateHints(bl);
  }

  function updateHints(bl) {
    const s = size();
    const shown = new Set();
    for (const g of groups) {
      const rs = bl.filter((b) => !b.parent && b.group === g.id).flatMap((b) => b.rects);
      if (!rs.length) continue;
      const r = unionOf(rs);
      const x = r.x * view.k + view.x, y = r.y * view.k + view.y;
      if (onScreen(r) || (x + r.width * view.k > 0 && y + r.height * view.k > 0 && x < s.width && y < s.height)) continue;
      let hint = hints.get(g.id);
      if (!hint) {
        hint = document.createElement('button');
        hint.className = 'canvas-hint';
        hint.textContent = g.title;
        hint.addEventListener('click', () => goGroup(g.id));
        hints.set(g.id, hint);
        root.append(hint);
      }
      const cx = x + (r.width * view.k) / 2, cy = y + (r.height * view.k) / 2;
      hint.style.transform = `translate(${clamp(cx, HINT_INSET, s.width - 180)}px, ${clamp(cy, HINT_INSET, s.height - HINT_BOTTOM - 34)}px)`;
      shown.add(g.id);
    }
    for (const [id, hint] of hints) if (!shown.has(id)) { hint.remove(); hints.delete(id); }
  }

  // The view: applied in draw, saved with a short delay so a drag does not write on every move.
  function persist() {
    const nodes = {};
    for (const { node } of items.values()) nodes[node.id] = [node.x, node.y, node.pinned];
    store.save({ view, nodes });
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 300);
  }

  function stopGlide() {
    if (glideId) cancelAnimationFrame(glideId);
    glideId = 0;
  }
  // A flick carries the view on, slowing down. Velocity is px per ms.
  function glide(vx, vy) {
    if (reduced || Math.hypot(vx, vy) < 0.05) return;
    let last = null;
    const step = (t) => {
      const dt = last === null ? 16 : Math.min(64, t - last);
      last = t;
      view.x += vx * dt; view.y += vy * dt;
      const f = 0.996 ** dt;
      vx *= f; vy *= f;
      draw();
      if (Math.hypot(vx, vy) < 0.02) { glideId = 0; scheduleSave(); return; }
      glideId = requestAnimationFrame(step);
    };
    glideId = requestAnimationFrame(step);
  }
  function flick(samples, now) {
    const recent = samples.filter((s) => now - s.t <= 80);
    if (recent.length < 2) return [0, 0];
    const a = recent[0], b = recent[recent.length - 1];
    const dt = b.t - a.t || 1;
    return [(b.x - a.x) / dt, (b.y - a.y) / dt];
  }

  // Moves the view to `to` over a short ease. Jumps are the only things that go to Back.
  function animate(to) {
    stopGlide();
    if (reduced) { view = to; draw(); scheduleSave(); return; }
    const from = { ...view };
    let t0 = null;
    const step = (t) => {
      if (t0 === null) t0 = t;
      const p = Math.min(1, (t - t0) / 320), e = 1 - (1 - p) ** 3;
      view = {
        k: from.k + (to.k - from.k) * e,
        x: from.x + (to.x - from.x) * e,
        y: from.y + (to.y - from.y) * e,
      };
      draw();
      if (p < 1) glideId = requestAnimationFrame(step);
      else { glideId = 0; scheduleSave(); }
    };
    glideId = requestAnimationFrame(step);
  }
  function jump(to) {
    back.push({ ...view });
    animate(to);
  }
  function goBack() {
    const prev = back.pop();
    if (prev) animate(prev);
  }
  function showAll() {
    const rs = [...items.values()].map((i) => rectOf(i.node));
    if (rs.length) jump(fitRect(unionOf(rs), size(), { maxK: 1 }));
  }
  function goGroup(id) {
    const rs = blobsFor([...items.values()].map((i) => i.node), groups)
      .filter((b) => !b.parent && b.group === id).flatMap((b) => b.rects);
    if (rs.length) jump(fitRect(unionOf(rs), size(), { maxK: 1 }));
  }
  // A link is followed to its end that is off screen. Both ends on screen: nothing to follow.
  function followLink(link) {
    const far = onScreen(nodeRect(link.target)) ? link.source : link.target;
    const near = far === link.target ? link.source : link.target;
    follow(far, near);
  }
  function follow(toId, fromId) {
    const to = nodeRect(toId);
    if (!to || onScreen(to)) return;
    const from = fromId ? nodeRect(fromId) : null;
    const both = from && frameBoth(from, to, size(), MIN_FOLLOW_K);
    jump(both || centreView(to, Math.max(view.k, MIN_FOLLOW_K)));
  }
  function zoomAt(sx, sy, f) {
    const k = clamp(view.k * f, MIN_K, MAX_K);
    const wx = (sx - view.x) / view.k, wy = (sy - view.y) / view.k;
    view = { k, x: sx - wx * k, y: sy - wy * k };
    draw();
    scheduleSave();
  }
  function zoomCentre(f) {
    const s = size();
    zoomAt(s.width / 2, s.height / 2, f);
  }
  function pan(dx, dy) {
    view.x += dx; view.y += dy;
    draw();
    scheduleSave();
  }

  // Background press: pans. Starts at once, so an inside-group press pans too.
  function panStart(e) {
    let last = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    const samples = [last];
    root.classList.add('panning');
    const move = (ev) => {
      view.x += ev.clientX - last.x; view.y += ev.clientY - last.y;
      last = { x: ev.clientX, y: ev.clientY, t: ev.timeStamp };
      samples.push(last);
      if (samples.length > 10) samples.shift();
      draw();
    };
    const up = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      root.classList.remove('panning');
      glide(...flick(samples, ev.timeStamp));
      scheduleSave();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // Card press: a plain click is left for the card's own link. Past SLOP it is a drag: the card follows
  // the pointer, and at the edge the view pans with it, so the card stays under the pointer.
  function cardStart(e, item) {
    const n = item.node;
    const grab = toWorld(e.clientX, e.clientY);
    const off = { x: n.x - grab.x, y: n.y - grab.y };
    let pointer = { x: e.clientX, y: e.clientY };
    let moved = false, edge = 0;
    const place = () => {
      const w = toWorld(pointer.x, pointer.y);
      layout.move(n, w.x + off.x, w.y + off.y);
    };
    const edgeStep = () => {
      const r = root.getBoundingClientRect();
      const vx = edgeSpeed(pointer.x - r.left, r.width), vy = edgeSpeed(pointer.y - r.top, r.height);
      if (vx || vy) { view.x += vx; view.y += vy; place(); draw(); }
      edge = requestAnimationFrame(edgeStep);
    };
    const move = (ev) => {
      pointer = { x: ev.clientX, y: ev.clientY };
      if (!moved) {
        if (Math.hypot(pointer.x - e.clientX, pointer.y - e.clientY) < SLOP) return;
        moved = true;
        layout.hold(n);
        item.slot.classList.add('dragging');
        root.classList.add('dragging');
        edge = requestAnimationFrame(edgeStep);
      }
      place();
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      cancelAnimationFrame(edge);
      if (!moved) return;
      n.pinned = true; // dropped cards stay where they were put
      layout.release(n);
      item.slot.classList.remove('dragging');
      root.classList.remove('dragging');
      dropped = true;
      persist();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }
  function edgeSpeed(p, len) {
    if (p < EDGE) return ((EDGE - p) / EDGE) * EDGE_SPEED;
    if (p > len - EDGE) return -((p - (len - EDGE)) / EDGE) * EDGE_SPEED;
    return 0;
  }

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest(CONTROL)) return;
    stopGlide();
    dropped = false;
    const item = itemOf(e.target);
    if (item) cardStart(e, item);
    else panStart(e);
  });
  root.addEventListener('click', (e) => {
    if (!dropped) return;
    dropped = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  root.addEventListener('dragstart', (e) => e.preventDefault());
  root.addEventListener('wheel', (e) => {
    e.preventDefault();
    stopGlide();
    const r = root.getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * unit * 0.01));
    else pan(-e.deltaX * unit, -e.deltaY * unit);
  }, { passive: false });

  function setActive(id) {
    if (id === activeId) return;
    activeId = id;
    draw();
  }
  root.addEventListener('pointerover', (e) => setActive(itemOf(e.target)?.node.id ?? null));
  root.addEventListener('focusin', (e) => {
    const item = itemOf(e.target);
    if (!item) return;
    setActive(item.node.id);
    const r = rectOf(item.node);
    if (!onScreen(r)) animate(centreView(r, view.k));
  });

  const keys = new Map([
    ['ArrowLeft', () => pan(ARROW, 0)],
    ['ArrowRight', () => pan(-ARROW, 0)],
    ['ArrowUp', () => pan(0, ARROW)],
    ['ArrowDown', () => pan(0, -ARROW)],
    ['+', () => zoomCentre(1.25)],
    ['=', () => zoomCentre(1.25)],
    ['-', () => zoomCentre(1 / 1.25)],
    ['0', showAll],
    ['b', goBack],
    ['B', goBack],
  ]);
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || TYPING.test(e.target.tagName)) return;
    const act = keys.get(e.key);
    if (!act) return;
    e.preventDefault();
    act();
  });

  // Home spots: each group gets a block on a shelf, sized to its cards. A new card starts on a spiral
  // round its block's centre; the sim then spreads it out.
  function homesFor(byGroup, cell) {
    const out = new Map();
    let x = 0, y = 0, rowH = 0;
    for (const g of groups) {
      const members = byGroup.get(g.id);
      if (!members) continue;
      const cols = Math.ceil(Math.sqrt(members.length));
      const w = cols * cell.w, h = Math.ceil(members.length / cols) * cell.h;
      if (x > 0 && x + w > WRAP) { x = 0; y += rowH + SHELF_GAP; rowH = 0; }
      out.set(g.id, { x: x + w / 2, y: y + h / 2 });
      x += w + SHELF_GAP;
      rowH = Math.max(rowH, h);
    }
    return out;
  }
  const spot = (home, i, cell) => {
    const r = Math.sqrt(i) * Math.max(cell.w, cell.h) * 0.6, a = i * 2.39996;
    return { x: home.x + Math.cos(a) * r, y: home.y + Math.sin(a) * r };
  };

  // The board in: keeps every card whose data has not changed, adds new cards, removes gone ones.
  // Saved positions come back exactly; only cards with no saved position are placed and settled.
  function show(board) {
    groups = board.groups;
    const ids = new Set(board.nodes.map((n) => n.id));
    for (const [id, item] of items) if (!ids.has(id)) { item.slot.remove(); items.delete(id); }
    const created = new Set();
    for (const data of board.nodes) {
      const item = items.get(data.id);
      if (item && sameJson(item.data, data)) continue;
      const slot = document.createElement('div');
      slot.className = 'canvas-slot';
      slot.append(renderCard(data));
      cardsLayer.append(slot);
      if (item) {
        item.slot.replaceWith(slot);
        item.slot = slot;
        item.data = data;
        Object.assign(item.node, { group: data.group, subgroup: data.subgroup ?? null });
      } else {
        const node = { id: data.id, group: data.group, subgroup: data.subgroup ?? null, width: 0, height: 0, x: 0, y: 0, fx: null, fy: null, pinned: false, held: false };
        items.set(data.id, { data, node, slot });
        created.add(data.id);
      }
    }

    const all = [...items.values()];
    for (const it of all) { it.node.width = it.slot.offsetWidth; it.node.height = it.slot.offsetHeight; }
    const byGroup = new Map();
    for (const { node } of all) byGroup.set(node.group, [...(byGroup.get(node.group) ?? []), node]);
    const cell = all.reduce((c, { node }) => ({ w: Math.max(c.w, node.width + GAP), h: Math.max(c.h, node.height + GAP) }), { w: 0, h: 0 });
    const homes = homesFor(byGroup, cell);

    let needSim = false;
    for (const { node } of all) {
      const home = homes.get(node.group) ?? { x: 0, y: 0 };
      node.homeX = home.x;
      node.homeY = home.y;
      if (!created.has(node.id)) continue;
      const pos = known[node.id];
      if (pos) {
        [node.x, node.y, node.pinned] = pos;
        if (node.pinned) { node.fx = node.x; node.fy = node.y; }
      } else {
        const s = spot(home, byGroup.get(node.group).indexOf(node), cell);
        node.x = s.x; node.y = s.y;
        needSim = true;
      }
    }

    const nodes = all.map((i) => i.node);
    links = board.links.filter((l) => items.has(l.source) && items.has(l.target));
    layout.setGraph(nodes, links);

    const firstLoad = !view;
    if (firstLoad) view = { x: 0, y: 0, k: 1 };
    if (needSim) layout.settle(1);
    if (firstLoad) {
      // Settle now, so the first view frames where the cards end up, not where they start.
      if (needSim) layout.tick(300);
      const first = groups.find((g) => byGroup.has(g.id));
      const target = first ? unionOf(byGroup.get(first.id).map(rectOf)) : { x: 0, y: 0, width: 0, height: 0 };
      view = centreView(target, 1);
    }
    draw();
    scheduleSave();
  }

  return { show };
}
