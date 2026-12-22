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
  storage: localStorage,
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
  reserved: () => status.rect(), // the status pill: hints keep clear of it
});
status.load();
setInterval(status.load, 60_000);
