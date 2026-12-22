// The board canvas. Cards float on one field with their groups drawn round them. This module owns the
// view and the card positions, the only things it stores. It draws the board it is given and never changes it.
// One animation frame does all the work: the layout step, the view's ease or glide, and one paint.
import {
  blobsFor, centreRect, createLayout, createPositionStore, fitRect, frameBoth, hintSpots, placeNew,
  rectOf, startSpots, unionOf,
} from './layout.js';
import { createMinimap } from './minimap.js';
import { linkName } from './links.js';

const NS = 'http://www.w3.org/2000/svg';
const MIN_FOLLOW_K = 0.9; // a followed link ends at this zoom or more, so the titles stay readable
const MIN_K = 0.1, MAX_K = 2;
const EDGE = 56, EDGE_SPEED = 14; // px band at each edge that pans a dragged card, px per frame
const ARROW = 70;
const SLOP = 4; // px a press may move before it counts as a drag
const FRAME_MS = 8; // layout work per frame
const CONTROLS = { right: 210, top: 190 }; // px the zoom buttons and the minimap take at the top right
const CONTROL = 'button, input, textarea, select, .canvas-controls';
const TYPING = /^(input|textarea|select)$/i;
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clip = (text) => (text.length > 28 ? `${text.slice(0, 27)}…` : text);

export function createCanvas({ root, renderCard, createLinks, createBlobs, storage, reduced = false }) {
  const store = createPositionStore(storage);
  const saved = store.load();
  let known = saved.nodes ?? {};
  let view = saved.view ?? null;
  const back = [];
  const items = new Map(); // id -> { data, node, slot, stopSig }
  let groups = [], links = [];
  let blobList = [], rects = new Map();
  let hoverId = null, focusId = null;
  let dropped = false; // a press that moved: the click that ends it is swallowed
  let gesture = null; // the drag or pan in progress: { nodeId, cancel() }
  let edgeTick = null; // set while a dragged card is at the edge of the screen
  let anim = null, glideV = null;
  let frameId = 0, saveTimer = 0;
  let dirty = { nodes: false, view: false };
  let runs = new Map(); // hint id -> what it does
  const hints = new Map();

  const svgLayer = () => {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('class', 'canvas-layer');
    return s;
  };
  const world = document.createElement('div');
  world.className = 'canvas-world';
  // Stacking, bottom to top: blobs, links, blob titles, cards, then the front copies of active links.
  const blobLayer = svgLayer(), lineLayer = svgLayer(), titleLayer = svgLayer(), frontLayer = svgLayer();
  const cardsLayer = document.createElement('div');
  cardsLayer.className = 'canvas-cards';
  world.append(blobLayer, lineLayer, titleLayer, cardsLayer, frontLayer);
  const controls = document.createElement('div');
  controls.className = 'canvas-controls';
  const bar = document.createElement('div');
  bar.className = 'canvas-bar';
  root.append(world, controls);

  const layout = createLayout({ reduced, onEnd: persist });
  const blobs = createBlobs(blobLayer, { titles: titleLayer });
  const lines = createLinks(lineLayer, { onFollow: followLink, front: frontLayer });
  const minimap = createMinimap(controls, { onMove: centreAt });

  const size = () => ({ width: root.clientWidth, height: root.clientHeight });
  const toWorld = (cx, cy) => {
    const r = root.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k };
  };
  const itemOf = (target) => {
    const slot = target?.closest?.('.canvas-slot');
    if (!slot) return null;
    for (const item of items.values()) if (item.slot === slot) return item;
    return null;
  };
  const nodeRect = (id) => (items.has(id) ? rectOf(items.get(id).node) : null);
  const screenOf = (r) => ({ x: r.x * view.k + view.x, y: r.y * view.k + view.y, width: r.width * view.k, height: r.height * view.k });
  const onScreen = (r) => {
    const s = screenOf(r), w = size();
    return s.x >= 0 && s.y >= 0 && s.x + s.width <= w.width && s.y + s.height <= w.height;
  };
  const activeId = () => hoverId ?? focusId;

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
    b.addEventListener('click', () => { stopMotion(); fn(); });
    bar.append(b);
  }
  controls.prepend(bar);

  // One frame does the work: the view's ease or glide, the edge pan, the layout step, then one paint.
  // Requests coalesce, so a pan costs one paint and a layout tick costs one paint.
  function ask() {
    if (!frameId) frameId = requestAnimationFrame(frame);
  }
  function paint(what) {
    dirty[what] = true;
    ask();
  }
  function frame(now) {
    frameId = 0;
    if (anim) stepAnim(now);
    if (glideV) stepGlide(now);
    if (edgeTick) edgeTick();
    // A frame that ends the layout still paints: its last tick is the position that is saved.
    const working = layout.state().busy;
    const busy = layout.step(FRAME_MS);
    if (working || busy) dirty.nodes = true;
    if (dirty.nodes) drawNodes();
    if (dirty.nodes || dirty.view) drawView();
    dirty = { nodes: false, view: false };
    if (busy || anim || glideV || edgeTick) ask();
  }

  // Cards, blobs, links and the minimap's cards. Runs only when a card moved or changed.
  function drawNodes() {
    const nodes = [];
    rects = new Map();
    for (const { node, slot } of items.values()) {
      nodes.push(node);
      slot.style.transform = `translate(${node.x - node.width / 2}px, ${node.y - node.height / 2}px)`;
      rects.set(node.id, rectOf(node));
    }
    blobList = blobsFor(nodes, groups);
    blobs.update(blobList, view.k);
    lines.update({ links, rects, activeId: activeId(), scale: view.k });
    minimap.cards([...items.values()].map(({ node }) => ({ rect: rectOf(node), group: node.group })), view, size());
  }

  // The world's transform, the minimap's frame and the edge hints. A pan or zoom stops here.
  function drawView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    minimap.frame(view, size());
    drawHints();
  }

  function drawHints() {
    const s = size();
    const targets = [];
    const meets = (r) => r.x < s.width && r.x + r.width > 0 && r.y < s.height && r.y + r.height > 0;
    for (const g of groups) {
      const rs = blobList.filter((b) => !b.parent && b.group === g.id).flatMap((b) => b.rects);
      if (!rs.length) continue;
      const sr = screenOf(unionOf(rs));
      if (meets(sr)) continue;
      targets.push({ id: `group:${g.id}`, label: g.title, x: sr.x + sr.width / 2, y: sr.y + sr.height / 2, run: () => goGroup(g.id) });
    }
    for (const { node, data } of items.values()) {
      if (!node.tethered) continue;
      const sr = screenOf(rectOf(node));
      if (meets(sr)) continue;
      targets.push({ id: `card:${node.id}`, label: clip(data.title), x: sr.x + sr.width / 2, y: sr.y + sr.height / 2, run: () => jump(centreRect(rectOf(node), view.k, size())) });
    }
    const spots = hintSpots(targets.map((t) => ({ id: t.id, x: t.x, y: t.y, w: 24 + 7.2 * t.label.length })), s, { avoid: CONTROLS });
    runs = new Map(targets.map((t) => [t.id, t.run]));
    for (const t of targets) {
      let hint = hints.get(t.id);
      if (!hint) {
        hint = document.createElement('button');
        hint.className = 'canvas-hint';
        hint.dataset.key = t.id;
        hint.addEventListener('click', () => runs.get(hint.dataset.key)?.());
        hints.set(t.id, hint);
        root.append(hint);
      }
      hint.textContent = t.label;
      const p = spots.get(t.id);
      hint.style.transform = `translate(${p.x}px, ${p.y}px)`;
    }
    for (const [id, hint] of hints) {
      if (runs.has(id)) continue;
      hint.remove();
      hints.delete(id);
    }
  }

  // The view is saved after a short pause, so a drag does not write on every move.
  function persist() {
    const nodes = {};
    for (const { node } of items.values()) nodes[node.id] = [node.x, node.y, node.pinned];
    known = nodes;
    if (view) store.save({ view, nodes });
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, 300);
  }

  function stopMotion() {
    anim = null;
    glideV = null;
  }
  // A flick carries the view on, slowing down. Velocity is px per ms.
  function startGlide(vx, vy) {
    if (reduced || Math.hypot(vx, vy) < 0.05) { scheduleSave(); return; }
    glideV = { vx, vy, last: null };
    ask();
  }
  function stepGlide(now) {
    const g = glideV;
    const dt = g.last === null ? 16 : Math.min(64, now - g.last);
    g.last = now;
    view.x += g.vx * dt;
    view.y += g.vy * dt;
    const f = 0.996 ** dt;
    g.vx *= f;
    g.vy *= f;
    dirty.view = true;
    if (Math.hypot(g.vx, g.vy) < 0.02) { glideV = null; scheduleSave(); }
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
    glideV = null;
    if (reduced) { view = { ...to }; paint('view'); scheduleSave(); return; }
    anim = { from: { ...view }, to, t0: null };
    ask();
  }
  function stepAnim(now) {
    const a = anim;
    if (a.t0 === null) a.t0 = now;
    const p = Math.min(1, (now - a.t0) / 320), e = 1 - (1 - p) ** 3;
    view = {
      k: a.from.k + (a.to.k - a.from.k) * e,
      x: a.from.x + (a.to.x - a.from.x) * e,
      y: a.from.y + (a.to.y - a.from.y) * e,
    };
    dirty.view = true;
    if (p >= 1) { anim = null; scheduleSave(); }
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
    const rs = blobList.filter((b) => !b.parent && b.group === id).flatMap((b) => b.rects);
    if (rs.length) jump(fitRect(unionOf(rs), size(), { maxK: 1 }));
  }
  function centreAt(x, y) {
    stopMotion();
    view = centreRect({ x, y, width: 0, height: 0 }, view.k, size());
    paint('view');
    scheduleSave();
  }
  // A followed link always ends with readable titles: both ends framed at 0.9 zoom or more, or the far end
  // centred at that zoom. Back returns to where the press started.
  function followLink(link) {
    const a = nodeRect(link.source), b = nodeRect(link.target);
    if (!a || !b) return;
    const s = size();
    const both = frameBoth(a, b, s, MIN_FOLLOW_K);
    if (both) { jump(both); return; }
    const far = onScreen(b) ? a : b;
    jump(centreRect(far, Math.max(view.k, MIN_FOLLOW_K), s));
  }

  function zoomAt(sx, sy, f) {
    const k = clamp(view.k * f, MIN_K, MAX_K);
    const wx = (sx - view.x) / view.k, wy = (sy - view.y) / view.k;
    view = { k, x: sx - wx * k, y: sy - wy * k };
    paint('view');
    scheduleSave();
  }
  function zoomCentre(f) {
    const s = size();
    zoomAt(s.width / 2, s.height / 2, f);
  }
  function pan(dx, dy) {
    view.x += dx;
    view.y += dy;
    paint('view');
    scheduleSave();
  }

  function swallowClick() {
    dropped = true;
    setTimeout(() => { dropped = false; }, 0); // the click that ends a press comes at once, or not at all
  }

  // Background press: pans at once. A press that moves past SLOP swallows the click that ends it, so a pan
  // that starts on a link does not follow it.
  function panGesture(e) {
    const id = e.pointerId;
    let last = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    const samples = [last];
    let moved = false;
    root.classList.add('panning');
    const move = (ev) => {
      if (ev.pointerId !== id) return;
      if (!moved && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) >= SLOP) moved = true;
      view.x += ev.clientX - last.x;
      view.y += ev.clientY - last.y;
      last = { x: ev.clientX, y: ev.clientY, t: ev.timeStamp };
      samples.push(last);
      if (samples.length > 10) samples.shift();
      paint('view');
    };
    const end = (ev, cancelled) => {
      if (ev.pointerId !== id) return;
      detach();
      root.classList.remove('panning');
      gesture = null;
      if (moved) swallowClick();
      if (!cancelled) startGlide(...flick(samples, ev.timeStamp));
      scheduleSave();
    };
    const up = (ev) => end(ev, false);
    const cancel = (ev) => end(ev, true);
    const detach = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    return { cancel: () => end({ pointerId: id, timeStamp: last.t }, true) };
  }

  function edgeSpeed(p, len) {
    if (p < EDGE) return ((EDGE - p) / EDGE) * EDGE_SPEED;
    if (p > len - EDGE) return -((p - (len - EDGE)) / EDGE) * EDGE_SPEED;
    return 0;
  }

  // Card press: a plain click is left for the card's own link. Past SLOP it is a drag: the card follows the
  // pointer, and at the edge the view pans with it, so the card stays under the pointer. A pointer cancel
  // or a removed card ends the drag where the card is.
  function cardGesture(e, item) {
    const n = item.node, id = e.pointerId;
    const grab = toWorld(e.clientX, e.clientY);
    const off = { x: n.x - grab.x, y: n.y - grab.y };
    let pointer = { x: e.clientX, y: e.clientY };
    let moved = false;
    const place = () => {
      const w = toWorld(pointer.x, pointer.y);
      layout.move(n, w.x + off.x, w.y + off.y);
    };
    const edge = () => {
      const r = root.getBoundingClientRect();
      const vx = edgeSpeed(pointer.x - r.left, r.width), vy = edgeSpeed(pointer.y - r.top, r.height);
      if (!vx && !vy) return;
      view.x += vx;
      view.y += vy;
      dirty.view = true;
      place();
    };
    const move = (ev) => {
      if (ev.pointerId !== id) return;
      pointer = { x: ev.clientX, y: ev.clientY };
      if (!moved) {
        if (Math.hypot(pointer.x - e.clientX, pointer.y - e.clientY) < SLOP) return;
        moved = true;
        layout.hold(n);
        item.slot.classList.add('dragging');
        root.classList.add('dragging');
        edgeTick = edge;
      }
      place();
      paint('nodes');
    };
    const end = (ev) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      gesture = null;
      edgeTick = null;
      if (!moved) return;
      item.slot.classList.remove('dragging');
      root.classList.remove('dragging');
      swallowClick();
      layout.release(n);
      paint('nodes');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return {
      nodeId: n.id,
      cancel: () => end({ pointerId: id }),
    };
  }

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest?.(CONTROL)) return;
    stopMotion();
    gesture?.cancel();
    dropped = false;
    const item = itemOf(e.target);
    gesture = item ? cardGesture(e, item) : panGesture(e);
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
    stopMotion();
    const r = root.getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * unit * 0.01));
    else pan(-e.deltaX * unit, -e.deltaY * unit);
  }, { passive: false });

  // The active card is the hovered one, or else the focused one. Its links come to the front.
  root.addEventListener('pointerover', (e) => {
    const id = itemOf(e.target)?.node.id ?? null;
    if (id === hoverId) return;
    hoverId = id;
    paint('nodes');
  });
  root.addEventListener('focusin', (e) => {
    const item = itemOf(e.target);
    if (!item) return;
    focusId = item.node.id;
    paint('nodes');
    const r = rectOf(item.node);
    if (!onScreen(r)) animate(centreRect(r, view.k, size()));
  });
  root.addEventListener('focusout', (e) => {
    const item = itemOf(e.target);
    if (!item || itemOf(e.relatedTarget)?.node.id === item.node.id) return;
    focusId = null;
    paint('nodes');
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
    stopMotion();
    act();
  });

  // Each card's own links, as buttons after the card in the tab order: Tab goes card, its links, next card.
  // The link itself on the canvas takes no focus. Only the visible stops are rebuilt, and only when they change.
  function syncStops(item) {
    const mine = links.filter((l) => l.source === item.node.id || l.target === item.node.id);
    const sig = mine.map((l) => `${l.id}|${linkName(l)}`).join('|');
    if (sig === item.stopSig) return;
    item.stopSig = sig;
    const stops = item.slot.lastChild;
    stops.replaceChildren(...mine.map((link) => {
      const b = document.createElement('button');
      b.className = 'link-stop';
      b.textContent = linkName(link);
      b.addEventListener('click', () => followLink(link));
      return b;
    }));
  }

  function mountSlot(data) {
    const slot = document.createElement('div');
    slot.className = 'canvas-slot';
    const stops = document.createElement('div');
    stops.className = 'link-stops';
    slot.append(renderCard(data), stops);
    cardsLayer.append(slot);
    return slot;
  }

  // The board in: keeps every card whose data has not changed, adds new cards, removes gone ones.
  // Saved positions come back exactly. A new card is placed near its group and nothing else moves. The first
  // board is laid out by the simulation, on screen, after it has been painted.
  function show(board) {
    groups = board.groups;
    const first = items.size === 0;
    const ids = new Set(board.nodes.map((n) => n.id));
    if (gesture?.nodeId && !ids.has(gesture.nodeId)) gesture.cancel();
    for (const [id, item] of items) {
      if (ids.has(id)) continue;
      item.slot.remove();
      items.delete(id);
    }
    const added = [];
    for (const data of board.nodes) {
      const item = items.get(data.id);
      if (item) {
        if (sameJson(item.data, data)) continue;
        item.slot.firstChild.replaceWith(renderCard(data));
        item.data = data;
        Object.assign(item.node, { group: data.group, subgroup: data.subgroup ?? null });
        continue;
      }
      const node = {
        id: data.id, group: data.group, subgroup: data.subgroup ?? null, width: 0, height: 0,
        x: 0, y: 0, fx: null, fy: null, pinned: false, held: false, loose: false,
      };
      const slot = mountSlot(data);
      items.set(data.id, { data, node, slot, stopSig: '' });
      added.push(node);
    }
    links = board.links.filter((l) => items.has(l.source) && items.has(l.target));
    const nodes = [...items.values()].map((i) => i.node);
    for (const item of items.values()) {
      item.node.width = item.slot.offsetWidth;
      item.node.height = item.slot.offsetHeight;
      syncStops(item);
    }

    const fresh = [];
    for (const node of added) {
      const pos = known[node.id];
      if (pos) [node.x, node.y, node.pinned] = pos;
      else fresh.push(node);
    }
    if (fresh.length && first) startSpots(fresh, groups);
    if (fresh.length && !first) {
      const placed = nodes.filter((n) => !fresh.includes(n));
      for (const node of fresh) {
        const spot = placeNew(node, placed, groups);
        node.x = spot.x;
        node.y = spot.y;
        placed.push(node);
      }
    }
    layout.setGraph(nodes, links, groups);
    if (fresh.length && first) layout.loosen(fresh);

    if (!view) {
      const lead = groups.find((g) => nodes.some((n) => n.group === g.id));
      const rs = lead ? nodes.filter((n) => n.group === lead.id).map(rectOf) : [];
      view = rs.length ? centreRect(unionOf(rs), 1, size()) : { x: 0, y: 0, k: 1 };
    }
    paint('nodes');
    scheduleSave();
  }

  return { show };
}
