import { createCanvas } from './canvas.js';
import { renderCard } from './cards.js';
import { createLinks } from './links.js';
import { createBlobs } from './blobs.js';
import { applyTheme } from './theme.js';
import { createStatus } from './status.js';

// The cards are measured with their border and font, so the first board waits for the theme's stylesheet to load or
// fail. The pill does not wait. A failed theme still shows the board, unstyled, rather than an empty page.
const theme = applyTheme('brightflow');
const themed = new Promise((done) => {
  theme.addEventListener('load', done);
  theme.addEventListener('error', done);
});
const status = createStatus({ onBoard: (board) => themed.then(() => canvas.show(board)), onResize: () => canvas.redraw() });
const canvas = createCanvas({
  root: document.querySelector('#canvas'),
  renderCard,
  createLinks,
  createBlobs,
  storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) }, // reading `localStorage` can throw
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
  reserved: () => status.rect(), // the status pill: hints keep clear of it
});
status.load();
