// Minimap: every card as a small rectangle, the screen as a frame. Click or drag inside it to move the view.
const MAX_W = 180, MAX_H = 120, PAD = 120;
const NS = 'http://www.w3.org/2000/svg';

export function createMinimap(el, { onMove }) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'canvas-minimap-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Minimap of the board');
  const frame = document.createElementNS(NS, 'rect');
  frame.setAttribute('class', 'frame');
  svg.append(frame);
  el.append(svg);
  let dots = [], last = null;

  function update({ rects, view, size }) {
    if (!rects.length || !size.width) return;
    const fx = -view.x / view.k, fy = -view.y / view.k, fw = size.width / view.k, fh = size.height / view.k;
    const x0 = Math.min(fx, ...rects.map((r) => r.x)) - PAD / 4, y0 = Math.min(fy, ...rects.map((r) => r.y)) - PAD / 4;
    const x1 = Math.max(fx + fw, ...rects.map((r) => r.x + r.width)) + PAD / 4;
    const y1 = Math.max(fy + fh, ...rects.map((r) => r.y + r.height)) + PAD / 4;
    const bw = x1 - x0, bh = y1 - y0, s = Math.min(MAX_W / bw, MAX_H / bh);
    svg.setAttribute('width', bw * s);
    svg.setAttribute('height', bh * s);
    svg.setAttribute('viewBox', `${x0} ${y0} ${bw} ${bh}`);
    while (dots.length < rects.length) {
      const d = document.createElementNS(NS, 'rect');
      d.setAttribute('class', 'card-dot');
      svg.insertBefore(d, frame);
      dots.push(d);
    }
    while (dots.length > rects.length) dots.pop().remove();
    rects.forEach((r, i) => {
      dots[i].setAttribute('x', r.x); dots[i].setAttribute('y', r.y);
      dots[i].setAttribute('width', r.width); dots[i].setAttribute('height', r.height);
    });
    frame.setAttribute('x', fx); frame.setAttribute('y', fy);
    frame.setAttribute('width', fw); frame.setAttribute('height', fh);
    last = { x0, y0, s };
  }

  const toWorld = (e) => {
    const r = svg.getBoundingClientRect();
    return { x: last.x0 + (e.clientX - r.left) / last.s, y: last.y0 + (e.clientY - r.top) / last.s };
  };
  svg.addEventListener('pointerdown', (e) => {
    if (!last) return;
    svg.setPointerCapture(e.pointerId);
    const p = toWorld(e);
    onMove(p.x, p.y);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!last || !svg.hasPointerCapture(e.pointerId)) return;
    const p = toWorld(e);
    onMove(p.x, p.y);
  });

  return { update };
}
