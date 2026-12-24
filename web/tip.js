// The one tooltip of the board. It sits beside the canvas root, not in it: the root is its own stacking context, so a
// tooltip inside it could not rise above the status pill. It is fixed to the window, so no card, frame, link or control
// can cover it, and it keeps its size at every zoom. It opens over an icon that carries lines (its data-tip attribute,
// a JSON list), is placed once when the pointer enters the icon, and closes when the pointer leaves it or canvas.js
// closes it. It never takes the pointer, and it stays shut from a press until the button is released.
const ICON = '.state, .reviewer, .comments, .points';
const GAP = 6, PAD = 8; // px between the icon and the tooltip, and the least the tooltip keeps from the window's edge
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const linesOf = (icon) => JSON.parse(icon.getAttribute('data-tip') ?? '[]');
const same = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1];

export function createTip(root) {
  const el = document.createElement('div');
  el.className = 'card-tip';
  el.setAttribute('aria-hidden', 'true'); // the icon's card says the same for a screen reader
  root.parentNode?.append(el); // beside the root, as the comment above says
  let icon = null; // the icon the tooltip is open over
  let at = null; // where the pointer was last
  let closedAt = null; // where the pointer was when a pan, zoom or press closed it: the board moving under a still pointer does not reopen it

  function hide() {
    if (!icon) return;
    closedAt = at;
    icon = null;
    el.classList.remove('open');
    root.classList.remove('tip-open');
  }

  // Fills the tooltip with the icon's lines, then places it above the icon, or below when there is no room above,
  // and clamps it inside the window on all four sides. The box is measured once it is shown, so it is its real size.
  function show(target) {
    icon = target;
    el.textContent = '';
    for (const text of linesOf(target)) {
      const line = document.createElement('div');
      line.className = 'card-tip-line';
      line.textContent = text;
      el.append(line);
    }
    el.classList.add('open');
    root.classList.add('tip-open');
    const r = root.getBoundingClientRect();
    const a = target.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    let top = a.top - GAP - h;
    if (top < r.top + PAD) top = a.bottom + GAP;
    const left = a.left + (a.width - w) / 2;
    el.style.left = `${clamp(left, r.left + PAD, r.left + r.width - w - PAD)}px`;
    el.style.top = `${clamp(top, r.top + PAD, r.top + r.height - h - PAD)}px`;
  }

  return {
    el,
    hide,
    // The pointer entered something, or moved. Entering the icon that is already open does nothing, so a move inside it
    // never re-places it. A move to the pixel a pan or zoom closed it at is the browser's own, so it does not reopen it.
    // A move with a button held (a press, then a drag, a pan or a middle button) never opens it.
    enter(target, e) {
      const here = e ? [e.clientX, e.clientY] : at;
      at = here;
      const found = target.closest?.(ICON);
      if (!found || found === icon || same(closedAt, here)) return;
      if (e?.buttons || root.classList.contains('panning') || root.classList.contains('dragging') || !linesOf(found).length) {
        hide();
        return;
      }
      closedAt = null;
      show(found);
    },
    // The pointer left something. It closes only when it leaves the icon it is open over, and a later move is a real one.
    leave(e) {
      if (icon && e.relatedTarget?.closest?.(ICON) !== icon) {
        hide();
        closedAt = null;
      }
    },
  };
}
