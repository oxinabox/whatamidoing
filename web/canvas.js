// The board canvas. Bundles float on one field with their groups drawn round them. A bundle is one piece: its tickets
// stand in a column on the left and its PRs in a column on the right. This module owns the view and the bundle
// positions, the only things it stores. It draws the board it is given and never changes it.
// One animation frame does all the work: the layout step, the view's ease or glide, and one paint.
import {
  CENTRE_GROUP, blobsFor, centreRect, createLayout, createPositionStore, fitRect, frameBoth, hintSpots,
  homeOf, placeNew, rectOf, savedOf, signatureOf, takeNext, unionOf,
} from './layout.js';
import { createMinimap } from './minimap.js';
import { linkName, loopBow, loopRoom } from './links.js';
import { createTip } from './tip.js';

const NS = 'http://www.w3.org/2000/svg';
const MIN_FOLLOW_K = 0.9; // a followed link ends at this zoom or more, so the titles stay readable
const MIN_K = 0.1, MAX_K = 2;
const EDGE = 56, EDGE_SPEED = 14; // px band at each edge that pans a dragged bundle, px per frame
const ARROW = 70;
const SLOP = 4; // px a press may move before it counts as a drag
const LAYOUT_MS = 4; // layout work per frame; drawing gets the rest of the 8 ms
const CONTROLS = { right: 210, top: 190 }; // px the zoom buttons and the minimap take at the top right
const HINT = { inset: 0, height: 24, char: 6.4, pad: 16 }; // edge hints: flush with the screen, 12 px text
const CONTROL = 'button, input, textarea, select, .canvas-controls';
const TYPING = /^(input|textarea|select)$/i;
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// The away subgroups the saved records of these bundles say are away: a record counts only for the home it was saved with.
const awayOfRecords = (list, known) => new Set(list
  .filter((n) => n.subgroup != null && known[n.id]?.[4] === homeOf(n) && known[n.id][7])
  .map(homeOf));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const clip = (text) => (text.length > 28 ? `${text.slice(0, 27)}…` : text);
// The cards of a bundle, the tickets' column first.
const cardsOf = (item) => item.columns.flat();
// The frame round a bundle's two columns, in px outside each column's box: the margins canvas.css gives the columns.
// The frame round a two-column bundle, in px: its reach past each column, the 1 px its two halves overlap at the joint, and the
// 3 px border the cards share (the card border of the theme). canvas.css reads them from the --frame-* variables set in arrange.
export const FRAME = { side: 6, top: 6, bottom: 12, join: 1, seam: 3 };
// Where the two columns of a bundle differ in height, the shorter one steps (canvas.css): its frame grows to the taller's
// when the step is under STEP_MIN px, else the frame curves inwards at the step. The columns are centred on each other, so
// the step is the same at the top and at the bottom: half the difference in height.
const STEP_MIN = 24;
function frameStep(item) {
  const [l, r] = item.element.children;
  const diff = l.offsetHeight - r.offsetHeight;
  const step = Math.abs(diff) / 2;
  const grow = step < STEP_MIN ? step : 0;
  item.element.style.setProperty('--step', `${grow ? 0 : step}px`);
  for (const [col, short] of [[l, diff < 0], [r, diff > 0]]) {
    col.classList.toggle('short', step > 0 && short);
    col.style.setProperty('--grow', `${short ? grow : 0}px`);
  }
  return grow;
}
// The places a link may end on a framed card, relative to its bundle, each with its outward normal: its outer side at its
// row, always; the frame's top only above its column's first card, and its bottom only below the last. A link never ends
// at the joint, and no card's row is shared with another's. `grow` moves a shorter column's top and bottom edges.
function outlineSpots(card, column, grow) {
  const outer = column.parentNode.children[0] === column; // tickets stand in the first column, PRs in the second
  const cx = card.dx + card.width / 2, row = card.dy + card.height / 2;
  const top = column.offsetTop - FRAME.top - grow, bottom = column.offsetTop + column.offsetHeight + FRAME.bottom + grow;
  const spots = [{ p: [outer ? column.offsetLeft - FRAME.side : column.offsetLeft + column.offsetWidth + FRAME.side, row], n: [outer ? -1 : 1, 0] }];
  if (column.children[0] === card.cell) spots.push({ p: [cx, top], n: [0, -1] });
  if (column.children[column.children.length - 1] === card.cell) spots.push({ p: [cx, bottom], n: [0, 1] });
  return spots;
}

// `centre` is the group placed in the middle; `storageKey` is where the saved places go. Both are set per view by the page.
export function createCanvas({ root, renderCard, createLinks, createBlobs, storage, reduced = false, reserved = () => null, centre = CENTRE_GROUP, storageKey }) {
  const store = createPositionStore(storage, storageKey);
  const saved = store.load();
  // Open tabs share one saved layout. `known` is each bundle's record as this tab has it, so it can tell what it has
  // changed itself. `seen` is what storage last showed this tab, so it can tell what another tab has changed.
  const known = { ...saved.nodes }, seen = { ...saved.nodes };
  let knownView = saved.view ? { ...saved.view } : null;
  let booted = false; // the first board of this page has been shown
  let view = saved.view ?? { x: 0, y: 0, k: 1 }; // until a start view is chosen, it is the default
  let viewSet = saved.view !== null && saved.view !== undefined;
  const back = [];
  // A bundle is one layout item: its node is what is placed, and its element is what is drawn. A card is what the
  // person sees, focuses and links to: it lives in its bundle's element, and its place there is read when the bundle
  // is measured.
  const items = new Map(); // bundle id -> { id, node, element, columns: [[card]], pose }
  const cards = new Map(); // card id -> { id, data, element, cell, item, dx, dy, width, height, frame, stopSig }
  let groups = [], links = [];
  let sources = null; // the board's account of its sources; null before the first board
  let builtAt; // when the board on the screen was built
  let shownBoard; // signatureOf that board, saved with the places
  let blobList = [], rects = new Map();
  let drawnK = null; // the zoom the cards, blobs and links were last drawn at
  let viewShown = null; // the view the tooltip was last closed for: a change of it closes the tooltip
  let hoverId = null, focusId = null; // card ids
  let dropped = false; // a press that moved: the click that ends it is swallowed
  let gesture = null; // the drag or pan in progress: { nodeId, cancel() }
  let edgeTick = null; // set while a dragged bundle is at the edge of the screen
  let anim = null, glideV = null;
  let frameId = 0, saveTimer = 0;
  let dirty = { nodes: false, view: false };
  let placing = false; // a board is being placed, hidden until it is drawn
  let revealing = false; // the board came to rest: the next drawing sets its places and shows it, in one frame
  let dragging = false; // a bundle is being dragged: nothing is saved and no board is applied until it ends
  let pendingBoard = null; // the newest board given during a drag, applied when the drag ends
  let lastFrame = null; // the time of the last frame, so easing runs on real time
  let runs = new Map(); // hint id -> what it does
  const hints = new Map();

  const svgLayer = () => {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('class', 'canvas-layer');
    return s;
  };
  const world = document.createElement('div');
  world.className = 'canvas-world';
  // Stacking, bottom to top: blobs, links, blob titles, bundles, then the front copies of active links.
  const blobLayer = svgLayer(), lineLayer = svgLayer(), titleLayer = svgLayer(), frontLayer = svgLayer();
  frontLayer.classList.add('canvas-front');
  const bundlesLayer = document.createElement('div');
  bundlesLayer.className = 'canvas-bundles';
  world.append(blobLayer, lineLayer, titleLayer, bundlesLayer, frontLayer);
  const controls = document.createElement('div');
  controls.className = 'canvas-controls';
  const bar = document.createElement('div');
  bar.className = 'canvas-bar';
  root.append(world, controls);
  const tip = createTip(root); // the one tooltip, beside the root so it is above the status pill too

  const layout = createLayout({ onEnd: settled, reduced, centre });
  const blobs = createBlobs(blobLayer, { titles: titleLayer });
  const lines = createLinks(lineLayer, { onFollow: followLink, front: frontLayer });
  const minimap = createMinimap(controls, { onMove: centreAt });

  // The size is read once per frame: read after the frame has written the cards, it forces a layout in mid-frame.
  let frameSize = null;
  const size = () => frameSize ?? { width: root.clientWidth, height: root.clientHeight };
  const toWorld = (cx, cy) => {
    const r = root.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k };
  };
  // The bundle and the card a target is in. A card's cell holds the card and its link stops.
  const bundleOf = (target) => items.get(target?.closest?.('.canvas-bundle')?.dataset.bundle) ?? null;
  const cardOf = (target) => cards.get(target?.closest?.('.canvas-cell')?.dataset.card) ?? null;
  // A card's place: its bundle's place plus its offset inside the bundle, at the size it was measured.
  const cardRect = (card) => {
    const r = rectOf(card.item.node);
    return { x: r.x + card.dx, y: r.y + card.dy, width: card.width, height: card.height };
  };
  // Where a link ends: on a framed card, one of its spots on the frame's outline (see outlineSpots), chosen by links.js; any
  // other card ends on its own rectangle. `row` is the card's middle, where a loop leaves; `ref` its centre.
  const linkRect = (card) => {
    const r = rectOf(card.item.node);
    const spots = card.spots?.map((s) => ({ p: [r.x + s.p[0], r.y + s.p[1]], n: s.n }));
    return {
      x: r.x + card.frame.dx, y: r.y + card.frame.dy, width: card.frame.width, height: card.frame.height,
      row: r.y + card.dy + card.height / 2, ...(spots && { spots, ref: [r.x + card.dx + card.width / 2, r.y + card.dy + card.height / 2] }),
    };
  };
  const rectOfCard = (id) => (cards.has(id) ? cardRect(cards.get(id)) : null);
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
  // Requests coalesce, so a pan costs one paint and a layout tick costs one paint. A board that is placing is hidden
  // and not drawn: the frame it comes to rest draws it and shows it, so no card appears before its place.
  function ask() {
    if (!frameId) frameId = requestAnimationFrame(frame);
  }
  function paint(what) {
    dirty[what] = true;
    ask();
  }
  function frame(now) {
    frameId = 0;
    frameSize = { width: root.clientWidth, height: root.clientHeight }; // read before this frame writes anything
    const dt = Math.min(50, now - (lastFrame ?? now - 16));
    lastFrame = now;
    if (anim) stepAnim(now);
    if (glideV) stepGlide(now);
    if (edgeTick) edgeTick();
    if (layout.step(LAYOUT_MS, dt) && !placing) dirty.nodes = true;
    if (!placing) {
      if (view.k !== drawnK) dirty.nodes = true; // links and blobs take the zoom as soon as it changes
      if (dirty.nodes) drawNodes();
      if (dirty.nodes || dirty.view) drawView();
      dirty = { nodes: false, view: false };
    }
    frameSize = null;
    if (layout.busy() || anim || glideV || edgeTick || dirty.nodes) ask();
  }

  // Bundles, blobs, links and the minimap's cards. Runs only when a bundle moved or changed. A bundle's place is written
  // only when it differs from the last one written.
  function drawNodes() {
    const nodes = [];
    rects = new Map();
    drawnK = view.k;
    for (const item of items.values()) {
      const { node, element } = item;
      nodes.push(node);
      const pose = `translate(${node.x - node.width / 2}px, ${node.y - node.height / 2}px)`;
      if (item.pose !== pose) { item.pose = pose; element.style.transform = pose; }
      for (const card of cardsOf(item)) rects.set(card.id, linkRect(card));
    }
    if (revealing) {
      revealing = false;
      for (const { element } of items.values()) {
        if (!element.classList.contains('placing')) continue;
        element.classList.remove('placing');
        element.classList.add('arriving');
      }
    }
    blobList = blobsFor(nodes, groups, new Set(layout.away()));
    blobs.update(blobList, view.k, { keep: dragging });
    lines.update({ links, rects, activeId: activeId(), scale: view.k });
    minimap.cards([...cards.values()].map((card) => ({ rect: cardRect(card), group: card.item.node.group })));
  }

  // The world's transform, the minimap's frame and the edge hints. A pan or zoom stops here.
  function drawView() {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
    const shown = `${view.x},${view.y},${view.k}`;
    if (shown !== viewShown) { viewShown = shown; tip.hide(); } // a pan or a zoom closes the tooltip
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
    for (const item of items.values()) {
      const { node } = item;
      if (!node.tether) continue;
      const sr = screenOf(rectOf(node));
      if (meets(sr)) continue;
      const label = clip(cardsOf(item)[0].data.title);
      targets.push({ id: `bundle:${node.id}`, label, x: sr.x + sr.width / 2, y: sr.y + sr.height / 2, run: () => jump(centreRect(rectOf(node), view.k, size())) });
    }
    const spots = hintSpots(
      targets.map((t) => ({ id: t.id, x: t.x, y: t.y, w: HINT.pad + HINT.char * t.label.length })),
      s,
      { avoid: CONTROLS, inset: HINT.inset, height: HINT.height, blocked: [...items.values()].map(({ node }) => screenOf(rectOf(node))), keep: [reserved()].filter(Boolean) },
    );
    const shown = targets.filter((t) => spots.has(t.id)); // one with no free place has no hint
    runs = new Map(shown.map((t) => [t.id, t.run]));
    for (const t of shown) {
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
  // Never saves a drag in progress (the drop or cancel saves what it settles on), a board still being placed, or
  // anything before the first board. Only what this tab has changed is written, into what is stored at that moment.
  // Only a board with every source good may forget a bundle: one of either kind may be missing because a source failed.
  // Older never replaces newer. A tab with an older board than the newest one saved writes only what its person has
  // just `dragged`, and forgets nothing. And an automatic place never replaces one that another tab has saved since
  // this tab last read it: that one is taken over with the next board.
  // The saved bundles as a layout graph, with the places and sizes they were saved at. Each record's home is group/sub.
  function savedGraph() {
    return Object.entries(known).filter(([, r]) => r[4] !== undefined && r[5] !== undefined).map(([id, [x, y, pinned, tether, home, width, height]]) => {
      const [group, ...sub] = home.split('/');
      return { id, group: group || null, subgroup: sub.join('/') || null, x, y, pinned, tether, width, height };
    });
  }
  function persist(dragged = []) {
    if (dragging || placing || !sources || !viewSet) return;
    const held = new Set(dragged.map((n) => n.id));
    const stored = store.load();
    // The away flag: a bundle this tab dragged takes the layout's. Any other keeps the flag stored for its home, or, when
    // it joins a home it did not have, the flag an away subgroup has in storage. So a stale tab cannot bring a subgroup back.
    const awayStored = new Set(Object.values(stored.nodes ?? {}).filter((r) => r[7]).map((r) => r[4]));
    const now = savedOf([...items.values()].map(({ node }) => layout.placeOf(node)), new Set(layout.away())); // where a drop is easing to
    for (const [id, record] of Object.entries(now)) {
      if (held.has(id)) continue;
      const own = stored.nodes?.[id];
      record[7] = own?.[4] === record[4] ? own[7] : awayStored.has(record[4]);
    }
    let changed = Object.entries(now).filter(([id, record]) => held.has(id) || !sameJson(known[id], record));
    const failed = Object.values(sources).some((s) => s.error || !s.fetchedAt);
    let gone = failed ? [] : Object.keys(known).filter((id) => !items.has(id));
    const viewChanged = !sameJson(view, knownView);
    const older = Date.parse(builtAt) < Date.parse(stored.builtAt);
    changed = changed.filter(([id]) => held.has(id)
      || (!older && (!stored.nodes?.[id] || sameJson(stored.nodes[id], seen[id]))));
    if (older) gone = [];
    const nodes = { ...stored.nodes, ...Object.fromEntries(changed) };
    for (const id of gone) delete nodes[id];
    // A signature says these places were settled as this board, so it is left only with the places it belongs to: every
    // bundle stored as this tab has it, and not the newer board's from an older one. A tab that writes places it cannot
    // vouch for removes it, and the next opening settles once.
    const vouched = Object.entries(now).every(([id, record]) => sameJson(nodes[id], record)) && (!older || stored.board === shownBoard);
    const board = vouched ? shownBoard : changed.length || gone.length ? undefined : stored.board;
    if (!changed.length && !gone.length && !viewChanged && board === stored.board) return;
    for (const id of gone) delete known[id];
    const wrote = store.save({
      view: viewChanged || !stored.view ? view : stored.view,
      nodes,
      builtAt: older ? stored.builtAt : builtAt,
      board,
    });
    Object.assign(known, Object.fromEntries(changed));
    if (wrote) { // only what this tab wrote: the rest of what is stored it has not taken over yet
      Object.assign(seen, Object.fromEntries(changed));
      for (const id of gone) delete seen[id];
    }
    knownView = { ...view };
  }
  // Takes over what another tab has changed since this one last saw the saved layout. The view stays this tab's own.
  // A write of this tab's own that failed is not such a change: storage then still shows what was seen.
  function takeOver() {
    const stored = store.load();
    const ids = new Set();
    for (const [id, record] of Object.entries(stored.nodes ?? {})) {
      if (sameJson(record, seen[id])) continue;
      seen[id] = known[id] = record;
      ids.add(id);
    }
    return ids;
  }
  // The layout has come to rest, after a first placement or a drop. A placed board is drawn and shown by the next
  // frame, and a board with no stored view starts on the centre group, which is only known now.
  function settled(dragged) {
    if (placing) { placing = false; revealing = true; }
    startView();
    persist(dragged);
  }
  function startView() {
    if (viewSet || !items.size) return;
    const nodes = [...items.values()].map(({ node }) => node);
    const lead = groups.find((g) => g.id === centre && nodes.some((n) => n.group === g.id))
      ?? groups.find((g) => nodes.some((n) => n.group === g.id));
    const rs = lead ? nodes.filter((n) => n.group === lead.id).map(rectOf) : [];
    if (rs.length) view = centreRect(unionOf(rs), 1, size());
    viewSet = true;
  }
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = 0; persist(); }, 300);
  }
  // A save still waiting for its pause is written when the page is hidden: a link to the other view leaves at once, so
  // the timer would never fire. persist still applies its own guards, so a drag in progress is not saved.
  window.addEventListener('pagehide', () => {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    persist();
  });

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
  // From a card's own link (`from` is that card's id), the far end is the other card, even when both are on screen.
  function followLink(link, from = null) {
    const a = rectOfCard(link.source), b = rectOfCard(link.target);
    if (!a || !b) return;
    const s = size();
    const both = frameBoth(a, b, s, MIN_FOLLOW_K);
    if (both) { jump(both); return; }
    const far = from !== null ? (from === link.source ? b : a) : onScreen(b) ? a : b;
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
      if (ev.buttons === 0) return end(ev, false); // no button held: the release was lost (the window lost focus)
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

  // Card press: a plain click is left for the card's own link. Past SLOP it is a drag of the card's bundle: the bundle
  // follows the pointer, and at the edge the view pans with it, so the card stays under the pointer. A pointer cancel
  // or a removed bundle ends the drag where the bundle is.
  function bundleGesture(e, item) {
    const n = item.node, id = e.pointerId;
    const grab = toWorld(e.clientX, e.clientY);
    let off; // from the pointer to the bundle, taken when the drag begins: a refresh may move the bundle under the press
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
    // The edge pan runs only while the pointer is in the edge band: a pointer that rests there keeps panning, and one
    // that rests anywhere else stops the frames.
    const inBand = () => {
      const r = root.getBoundingClientRect();
      return edgeSpeed(pointer.x - r.left, r.width) !== 0 || edgeSpeed(pointer.y - r.top, r.height) !== 0;
    };
    const move = (ev) => {
      if (ev.pointerId !== id) return;
      if (ev.buttons === 0) return end(ev, false); // a lost release ends the drag where the bundle was last held
      pointer = { x: ev.clientX, y: ev.clientY };
      if (!moved) {
        if (Math.hypot(pointer.x - e.clientX, pointer.y - e.clientY) < SLOP) return;
        moved = true;
        dragging = true;
        off = { x: n.x - grab.x, y: n.y - grab.y };
        layout.hold(n);
        item.element.classList.add('dragging');
        root.classList.add('dragging');
      }
      place();
      edgeTick = inBand() ? edge : null;
      paint('nodes');
    };
    // A drop keeps the places the drag worked out. A cancel (pointer cancel, a new press, a removed bundle) puts every
    // bundle back where the drag began. A board given during the drag is applied after either.
    const end = (ev, cancelled = false) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', down);
      gesture = null;
      edgeTick = null;
      if (!moved) return;
      dragging = false;
      item.element.classList.remove('dragging');
      root.classList.remove('dragging');
      if (cancelled) layout.cancel(n);
      else { swallowClick(); layout.release(n); }
      applyPending();
      paint('nodes');
    };
    const up = (ev) => end(ev, false);
    const down = (ev) => end(ev, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', down);
    return {
      nodeId: n.id,
      cancel: () => end({ pointerId: id }, true),
    };
  }

  // A board given during a drag is applied when the drag ends.
  function applyPending() {
    if (!pendingBoard) return;
    const board = pendingBoard;
    pendingBoard = null;
    show(board);
  }

  // Cloud press: a group or subgroup, found by its blob id (data-blob). Past SLOP it is dragged as one piece, and the
  // layout moves what it must. The press only tells the layout how far the pointer has come, in board units.
  function blobGesture(e, id) {
    const pid = e.pointerId;
    const grab = { x: e.clientX, y: e.clientY };
    let pointer = grab;
    let moved = false;
    const move = (ev) => {
      if (ev.pointerId !== pid) return;
      if (ev.buttons === 0) return end(ev, false); // a lost release ends the drag where the cloud was last held
      pointer = { x: ev.clientX, y: ev.clientY };
      if (!moved) {
        if (Math.hypot(pointer.x - grab.x, pointer.y - grab.y) < SLOP) return;
        moved = true;
        dragging = true;
        layout.holdBlob(id);
        root.classList.add('dragging');
      }
      layout.moveBlob((pointer.x - grab.x) / view.k, (pointer.y - grab.y) / view.k);
      paint('nodes');
    };
    const end = (ev, cancelled = false) => {
      if (ev.pointerId !== pid) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', down);
      gesture = null;
      if (!moved) return;
      dragging = false;
      root.classList.remove('dragging');
      if (cancelled) layout.cancelBlob();
      else { swallowClick(); layout.releaseBlob(); }
      applyPending();
      paint('nodes');
    };
    const up = (ev) => end(ev, false);
    const down = (ev) => end(ev, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', down);
    return { nodeId: null, cancel: () => end({ pointerId: pid }, true) };
  }

  // Space held pans from anywhere, as the middle button does. Space on a control still presses that control.
  let spaceDown = false;
  document.addEventListener('keydown', (e) => {
    if (e.key === ' ' && !TYPING.test(e.target.tagName) && !e.target.closest?.(CONTROL)) { spaceDown = true; e.preventDefault(); }
  });
  document.addEventListener('keyup', (e) => { if (e.key === ' ') spaceDown = false; });
  // A key-up that never arrives (the window lost focus, or the page was hidden) ends the Space too.
  window.addEventListener('blur', () => { spaceDown = false; });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') spaceDown = false; });

  root.addEventListener('pointerdown', (e) => {
    tip.hide(); // any press (a drag, a pan, a middle button, Space) closes the tooltip
    if ((e.button !== 0 && e.button !== 1) || e.target.closest?.(CONTROL)) return;
    if (e.button === 1) e.preventDefault(); // the middle button pans; it does not scroll the page
    stopMotion();
    gesture?.cancel();
    dropped = false;
    const panning = e.button === 1 || spaceDown;
    const item = panning ? null : bundleOf(e.target);
    const blob = panning || item ? null : e.target.closest?.('[data-blob]');
    if (item) gesture = bundleGesture(e, item);
    else if (blob) gesture = blobGesture(e, blob.getAttribute('data-blob'));
    else gesture = panGesture(e);
  });
  root.addEventListener('click', (e) => {
    if (!dropped) return;
    dropped = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // The middle button's press pans; its auxclick would open a link in another tab, so that is swallowed too.
  root.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  root.addEventListener('dragstart', (e) => e.preventDefault());
  // A canvas that changes size has other edges for the hints and another frame for the minimap.
  if (globalThis.ResizeObserver) new globalThis.ResizeObserver(() => { tip.hide(); paint('view'); }).observe(root);
  root.addEventListener('wheel', (e) => {
    e.preventDefault();
    tip.hide(); // a wheel closes the tooltip even when a zoom at its limit changes nothing
    stopMotion();
    const r = root.getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (e.ctrlKey) zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * unit * 0.01));
    else pan(-e.deltaX * unit, -e.deltaY * unit);
  }, { passive: false });

  // The tooltip opens over the icon the pointer enters, and closes when the pointer leaves it: two delegated listeners, not one per icon.
  root.addEventListener('pointerover', (e) => tip.enter(e.target, e));
  root.addEventListener('pointermove', (e) => tip.enter(e.target, e)); // a real move over an icon that was closed (by a pan, say) opens it again
  root.addEventListener('pointerout', (e) => tip.leave(e));
  // The active card is the hovered one, or else the focused one. Its links come to the front.
  root.addEventListener('pointerover', (e) => {
    const id = cardOf(e.target)?.id ?? null;
    if (id === hoverId) return;
    hoverId = id;
    paint('nodes');
  });
  root.addEventListener('focusin', (e) => {
    const card = cardOf(e.target);
    if (!card) return;
    focusId = card.id;
    paint('nodes');
    const r = cardRect(card);
    if (!refocusing && !onScreen(r)) animate(centreRect(r, view.k, size()));
  });
  root.addEventListener('focusout', (e) => {
    const card = cardOf(e.target);
    if (!card || cardOf(e.relatedTarget)?.id === card.id) return;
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
    tip.hide();
    stopMotion();
    act();
  });

  // Each card's own links, as buttons after the card in the tab order: Tab goes card, its links, next card.
  // The link itself on the canvas takes no focus. Only the visible stops are rebuilt, and only when they change.
  function syncStops(card) {
    const mine = links.filter((l) => l.source === card.id || l.target === card.id);
    const sig = mine.map((l) => `${l.id}|${linkName(l)}`).join('|');
    if (sig === card.stopSig) return;
    card.stopSig = sig;
    card.cell.lastChild.replaceChildren(...mine.map((link) => {
      const b = document.createElement('button');
      b.className = 'link-stop';
      b.dataset.link = link.id;
      b.textContent = linkName(link);
      b.addEventListener('click', () => followLink(link, card.id));
      return b;
    }));
  }

  // The focus is held by card id and link id, not by element, since a refresh can rebuild either. It is taken once
  // before the board changes and given back once after, so it survives a card moving to another bundle.
  function heldFocus() {
    const card = cardOf(document.activeElement);
    return card ? { card: card.id, link: document.activeElement.dataset.link ?? null } : null;
  }
  function restoreFocus(held) {
    const card = held && cards.get(held.card);
    if (!card) return;
    const target = held.link === null ? card.element
      : [...card.cell.lastChild.children].find((b) => b.dataset.link === held.link); // a link that is gone takes no focus
    refocusing = true;
    target?.focus({ preventScroll: true }); // without the view moving to the card
    refocusing = false;
  }
  let refocusing = false;

  // A bundle's element: its columns, and each card in its cell. The bundle is one layout item.
  function mountBundle(bundle) {
    const element = document.createElement('div');
    element.className = 'canvas-bundle';
    element.dataset.bundle = bundle.id;
    if (placing) element.classList.add('placing'); // hidden like the others until the first placing is done
    bundlesLayer.append(element);
    const node = {
      id: bundle.id, group: bundle.group, subgroup: bundle.subgroup, width: 0, height: 0, x: 0, y: 0, pinned: false, tether: 0,
    };
    const item = { id: bundle.id, node, element, columns: [], pose: '' };
    items.set(bundle.id, item);
    return item;
  }
  // A card in a new cell: the card, then its link stops.
  function mountCard(data) {
    const cell = document.createElement('div');
    cell.className = 'canvas-cell';
    cell.dataset.card = data.id;
    const stops = document.createElement('div');
    stops.className = 'link-stops';
    const element = renderCard(data);
    cell.append(element, stops);
    return { id: data.id, data, element, cell, item: null, dx: 0, dy: 0, width: 0, height: 0, frame: null, stopSig: '' };
  }
  // A card whose data changed gets a new element. The one focused keeps the focus.
  function replaceCard(card, data) {
    const next = renderCard(data);
    card.element.replaceWith(next);
    card.element = next;
    card.data = data;
  }
  // Puts a bundle's cards in its columns: the tickets on the left and the PRs on the right, with no column for none.
  // The cards of the bundle's PR column between a loop's two ends.
  function cardsBetween(item, l) {
    const list = item.columns.find((col) => col.some((c) => c.id === l.source));
    return Math.abs(list.findIndex((c) => c.id === l.source) - list.findIndex((c) => c.id === l.target)) - 1;
  }

  function arrange(item, columns) {
    item.columns = columns;
    item.element.classList.toggle('framed', columns.length === 2);
    for (const [k, v] of Object.entries(FRAME)) item.element.style.setProperty(`--frame-${k}`, `${v}px`);
    item.element.replaceChildren(...columns.map((list) => {
      const column = document.createElement('div');
      column.className = 'canvas-column';
      column.append(...list.map((card) => card.cell));
      return column;
    }));
    for (const card of cardsOf(item)) card.item = item;
  }

  // Places the queued bundles one at a time, each against the bundles that have a place: a bundle still waiting is not
  // a neighbour. Yields after each bundle.
  function* placeWaiting(nodes, queue, bundleLinks, same) {
    const waiting = new Set(queue);
    const placed = new Set(nodes.filter((n) => !waiting.has(n)).map((n) => n.id));
    while (queue.length) {
      const node = takeNext(queue, placed, bundleLinks);
      const spot = placeNew(node, nodes.filter((n) => n === node || !waiting.has(n)), groups, bundleLinks, new Set(layout.away()));
      node.x = spot.x;
      node.y = spot.y;
      waiting.delete(node);
      placed.add(node.id);
      items.get(node.id).element.classList.add('arriving');
      yield;
    }
    layout.separate({ same }); // only now that every bundle has a place, so every bundle counts when a cloud's body is chosen
  }

  // The board in: keeps every bundle whose cards have not changed, adds new bundles and cards, removes gone ones.
  // Saved positions come back exactly. A board with nothing saved is placed from nothing, hidden until it is done.
  // Otherwise a new bundle goes to the free space nearest its repo, a bundle that changed its group or subgroup goes to
  // its new one like a new one, bundles that now lie on each other are moved apart, and nothing else moves.
  function show(board) {
    tip.hide(); // a refresh closes the tooltip
    if (dragging) { pendingBoard = board; return; } // nothing changes under a drag: the drop applies it
    const held = heldFocus();
    groups = board.groups;
    sources = board.sources ?? {};
    builtAt = board.builtAt;
    const data = new Map(board.nodes.map((n) => [n.id, n]));
    const bundles = board.bundles.map((b) => {
      const { group, subgroup } = data.get(b.tickets[0] ?? b.prs[0]);
      const columns = [b.tickets, b.prs].map((ids) => ids.map((id) => data.get(id))).filter((list) => list.length);
      return { id: b.id, group, subgroup: subgroup ?? null, columns };
    });
    const bundleIds = new Set(bundles.map((b) => b.id));
    const cardIds = new Set(board.nodes.map((n) => n.id));
    if (gesture?.nodeId && !bundleIds.has(gesture.nodeId)) gesture.cancel();
    for (const [id, item] of items) {
      if (bundleIds.has(id)) continue;
      item.element.remove();
      items.delete(id);
    }
    for (const [id, card] of cards) {
      if (cardIds.has(id)) continue;
      card.cell.remove();
      cards.delete(id);
    }
    const added = new Set();
    const shown = new Map(); // bundle id -> its home as this page last drew it
    for (const bundle of bundles) {
      let item = items.get(bundle.id);
      if (!item) {
        item = mountBundle(bundle);
        added.add(item.node);
      } else {
        shown.set(bundle.id, homeOf(item.node));
      }
      Object.assign(item.node, { group: bundle.group, subgroup: bundle.subgroup });
      const before = cardsOf(item).map((c) => c.id).join();
      let redrawn = false;
      const columns = bundle.columns.map((list) => list.map((d) => {
        const card = cards.get(d.id);
        if (!card) {
          const fresh = mountCard(d);
          cards.set(d.id, fresh);
          redrawn = true;
          return fresh;
        }
        if (!sameJson(card.data, d)) {
          replaceCard(card, d);
          redrawn = true;
        }
        return card;
      }));
      if (redrawn || columns.flat().map((c) => c.id).join() !== before) arrange(item, columns);
    }
    // A link between two cards of one column loops out past that column: a stack link past the PRs, on the right, and a
    // blocked-by link past the tickets, on the left. The bundle keeps room on that side for its widest loop.
    const columnsOf = new Map(board.bundles.map((b) => [b.id, { tickets: new Set(b.tickets), prs: new Set(b.prs) }]));
    links = board.links.filter((l) => cards.has(l.source) && cards.has(l.target)).map((l) => {
      const item = cards.get(l.source).item;
      const column = l.kind === 'stack' ? 'prs' : l.kind === 'blocked-by' ? 'tickets' : null;
      const cells = column && columnsOf.get(item.id)[column];
      if (!cells?.has(l.source) || !cells.has(l.target)) return l;
      return { ...l, loop: { bow: loopBow(cardsBetween(item, l)), side: column === 'prs' ? 'right' : 'left' } };
    });
    const room = new Map(); // item -> the widest bow on each side
    for (const l of links) {
      if (!l.loop) continue;
      const item = cards.get(l.source).item;
      const sides = room.get(item) ?? { left: 0, right: 0 };
      sides[l.loop.side] = Math.max(sides[l.loop.side], l.loop.bow);
      room.set(item, sides);
    }
    for (const item of items.values()) {
      const sides = room.get(item);
      item.element.style.paddingLeft = sides?.left ? `${loopRoom(sides.left)}px` : '';
      item.element.style.paddingRight = sides?.right ? `${loopRoom(sides.right)}px` : '';
    }
    // The layout pulls bundles together by the links between them. A link inside one bundle has nothing to pull.
    const bundleLinks = links
      .map((l) => ({ source: cards.get(l.source).item.id, target: cards.get(l.target).item.id }))
      .filter((l) => l.source !== l.target);
    for (const item of items.values()) {
      item.node.width = item.element.offsetWidth;
      item.node.height = item.element.offsetHeight;
      const grow = item.columns.length === 2 ? frameStep(item) : 0;
      for (const card of cardsOf(item)) {
        const column = card.cell.parentNode; // the cell's offsets are inside its column, the column's inside the bundle
        card.dx = column.offsetLeft + card.cell.offsetLeft;
        card.dy = column.offsetTop + card.cell.offsetTop;
        card.width = card.element.offsetWidth;
        card.height = card.element.offsetHeight;
        // The frame round a two-column bundle's column, which links end on. A bundle of one column has none.
        card.frame = item.columns.length === 2
          ? { dx: column.offsetLeft - FRAME.side, dy: column.offsetTop - FRAME.top, width: column.offsetWidth + 2 * FRAME.side, height: column.offsetHeight + FRAME.top + FRAME.bottom }
          : { dx: card.dx, dy: card.dy, width: card.width, height: card.height };
        card.spots = item.columns.length === 2 ? outlineSpots(card, column, column.classList.contains('short') ? grow : 0) : null;
        syncStops(card);
      }
    }
    restoreFocus(held);

    const nodes = bundles.map((b) => items.get(b.id).node); // the board's order, so placing is always the same
    layout.settle(); // a drop still easing goes where it was going first, so it cannot undo what is taken over
    const theirs = takeOver(); // never under a drag: the board waits for the drop
    for (const node of nodes) {
      const pos = known[node.id];
      if (!pos || !(added.has(node) || theirs.has(node.id))) continue;
      [node.x, node.y, node.pinned, node.tether] = [pos[0], pos[1], pos[2], pos[3] ?? 0];
    }
    // A bundle whose group or subgroup changed is placed like a new one, pinned or not: its old place was in the old
    // cloud. It changed since this page last drew it, or, when the page has drawn nothing of it yet, since its save.
    // None: a new bundle, or an older save, which counts as unchanged.
    const moved = new Set(nodes.filter((n) => {
      const was = shown.get(n.id) ?? known[n.id]?.[4];
      return was !== undefined && was !== homeOf(n);
    }));
    for (const node of moved) Object.assign(node, { pinned: false, tether: 0 });
    for (const node of nodes) {
      const record = known[node.id];
      node.changed = !record || record[4] === undefined || moved.has(node) || (record[5] !== undefined && (record[5] !== node.width || record[6] !== node.height));
    }
    // The first board of this page is a refresh against the saved layout, so a bundle that went while the page was closed
    // still counts as drawn before.
    if (!booted) { booted = true; layout.setGraph(savedGraph(), [], groups, awayOfRecords(savedGraph(), known)); }
    layout.setGraph(nodes, bundleLinks, groups, awayOfRecords(nodes, known));
    // The same board as was last settled: by this page, with nothing taken over since, or by whoever saved last.
    const signature = signatureOf(nodes);
    const same = (signature === shownBoard && !theirs.size) || signature === store.load().board;
    shownBoard = signature;
    // A board with no saved place at all is placed from nothing, and again if a newer board comes meanwhile. A bundle
    // with a saved place always gets it: then only the others are placed.
    if (!nodes.some((n) => known[n.id]) && (placing || nodes.length)) {
      for (const { element } of items.values()) element.classList.add('placing');
      placing = true;
      layout.placeAll(nodes);
    } else {
      const work = placeWaiting(nodes, nodes.filter((n) => moved.has(n) || !known[n.id]), bundleLinks, same);
      // A first placing that this board ends goes on hidden, a slice a frame: all at once would hold the page for a
      // second or more. Any other board is placed at once.
      if (placing) layout.run(work);
      else Array.from(work);
    }
    if (!layout.busy()) startView();
    persist(); // every board is saved as soon as it is placed: an older save learns its groups at its first opening
    paint('nodes');
  }

  return { show, redraw: () => paint('nodes') }; // redraw: the hints re-read the reserved rectangle when its size changes
}
