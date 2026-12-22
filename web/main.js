import { createCanvas } from './canvas.js';
import { renderCard } from './cards.js';
import { createLinks } from './links.js';
import { createBlobs } from './blobs.js';
import { applyTheme } from './theme.js';

applyTheme('brightflow');
const canvas = createCanvas({
  root: document.querySelector('#canvas'),
  renderCard,
  createLinks,
  createBlobs,
  storage: localStorage,
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
});

// Task 18 adds the header and status. Until then a failed load only logs.
async function load() {
  const res = await fetch('/api/board');
  if (!res.ok) throw new Error(`board ${res.status}`);
  canvas.show(await res.json());
}
load().catch((err) => console.error(err));
setInterval(() => load().catch((err) => console.error(err)), 60_000);
