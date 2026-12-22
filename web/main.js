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
  storage: { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) }, // reading `localStorage` can throw
  reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
});

// Task 18 adds the header and status. Until then a failed load only logs.
// A 503 means the first board is still being built: ask again in 2 seconds, not a minute.
let retry = 0;
async function load() {
  clearTimeout(retry);
  try {
    const res = await fetch('/api/board');
    if (res.status === 503) {
      retry = setTimeout(load, 2000);
      return;
    }
    if (!res.ok) throw new Error(`board ${res.status}`);
    canvas.show(await res.json());
  } catch (err) {
    console.error(err);
  }
}
load();
setInterval(load, 60_000);
