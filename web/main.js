import { createCanvas } from './canvas.js';
import { renderCard } from './cards.js';
import { createLinks } from './links.js';
import { createBlobs } from './blobs.js';
import { applyTheme } from './theme.js';
import { createStatus } from './status.js';

applyTheme('brightflow');
const status = createStatus({ onBoard: (board) => canvas.show(board), onResize: () => canvas.redraw() });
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
