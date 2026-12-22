// Minimap: every card as a block in its group's colour, and the view as a frame. A fixed size. Click or drag
// inside it to move the view. It takes focus and has a name; the page's arrow keys move the view.
const W = 180, H = 120, PAD = 80;
const NS = 'http://www.w3.org/2000/svg';

export function createMinimap(host, { onMove }) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'canvas-minimap-svg');
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', 'Minimap of the board: click or drag to move the view, or use the arrow keys');
  svg.setAttribute('tabindex', '0');
  const frame = document.createElementNS(NS, 'rect');
  frame.setAttribute('class', 'frame');
  svg.append(frame);
  host.append(svg);
  let dots = [];
  let cards = null; // the bounds of the cards, when there are any
  let map = { x: 0, y: 0, s: 1 }; // the world point at the top left, and screen pixels per world px

  // Shows `box` centred, in the minimap's own shape, so blocks are not stretched.
  function showBox(b) {
    const vw = Math.max(b.width, (b.height * W) / H), vh = (vw * H) / W;
    const x = b.x + b.width / 2 - vw / 2, y = b.y + b.height / 2 - vh / 2;
    svg.setAttribute('viewBox', `${x} ${y} ${vw} ${vh}`);
    map = { x, y, s: W / vw };
  }

  function fit(view, size) {
    const f = { x: -view.x / view.k, y: -view.y / view.k, width: size.width / view.k, height: size.height / view.k };
    frame.setAttribute('x', f.x);
    frame.setAttribute('y', f.y);
    frame.setAttribute('width', f.width);
    frame.setAttribute('height', f.height);
    const b = cards ? union(cards, f) : f;
    showBox({ x: b.x - PAD, y: b.y - PAD, width: b.width + 2 * PAD, height: b.height + 2 * PAD });
  }

  // Cards: [{ rect, group }]. Only called when the cards change; the frame that follows fits the view to them.
  function update(list) {
    while (dots.length < list.length) {
      const d = document.createElementNS(NS, 'rect');
      d.setAttribute('class', 'card-dot');
      svg.insertBefore(d, frame);
      dots.push(d);
    }
    while (dots.length > list.length) dots.pop().remove();
    list.forEach(({ rect, group }, i) => {
      const d = dots[i];
      d.setAttribute('x', rect.x);
      d.setAttribute('y', rect.y);
      d.setAttribute('width', rect.width);
      d.setAttribute('height', rect.height);
      d.setAttribute('data-group', group ?? 'none'); // a card with no group is a neutral dot
    });
    cards = list.length ? boundsOf(list.map((l) => l.rect)) : null;
  }

  const toWorld = (e) => {
    const r = svg.getBoundingClientRect();
    return { x: map.x + (e.clientX - r.left) / map.s, y: map.y + (e.clientY - r.top) / map.s };
  };
  svg.addEventListener('pointerdown', (e) => {
    svg.setPointerCapture(e.pointerId);
    const p = toWorld(e);
    onMove(p.x, p.y);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!svg.hasPointerCapture(e.pointerId)) return;
    const p = toWorld(e);
    onMove(p.x, p.y);
  });

  return { cards: update, frame: (view, size) => fit(view, size) };
}

function boundsOf(rects) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.width); y1 = Math.max(y1, r.y + r.height);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function union(a, b) {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width), y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
