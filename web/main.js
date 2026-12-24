import { createCanvas } from './canvas.js';
import { renderCard } from './cards.js';
import { createLinks } from './links.js';
import { createBlobs } from './blobs.js';
import { applyTheme } from './theme.js';
import { createStatus } from './status.js';
import { viewOf, VIEWS } from './view.js';

// The view is read from the address once. The board the server sends has every view; the canvas gets this one, in the
// shape it has always had.
const view = viewOf(location.search);
const shownOf = (board) => ({ builtAt: board.builtAt, sources: board.sources, ...board.views[view] });

// The cards are measured with their border and font, so the first board waits for the theme's stylesheet to load or
// fail. The pill does not wait. A failed theme still shows the board, unstyled, rather than an empty page.
const theme = applyTheme('brightflow');
const themed = new Promise((done) => {
  theme.addEventListener('load', done);
  theme.addEventListener('error', done);
});
const status = createStatus({ view, onBoard: (board) => themed.then(() => canvas.show(shownOf(board))), onResize: () => canvas.redraw() });
const canvas = createCanvas({
  root: document.querySelector('#canvas'),
  renderCard,
  createLinks,
  createBlobs,
  storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) }, // reading `localStorage` can throw
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
  reserved: () => status.rect(), // the status pill: hints keep clear of it
  centre: VIEWS[view].centre,
  storageKey: VIEWS[view].storageKey,
});
status.load();
