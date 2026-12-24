import { join } from 'node:path';
import { buildBoard } from './model/board.js';
import { readHidden } from './hidden-labels.js';
import { createStore } from './store.js';

// The store the server reads from. It reads config.json under `root` once, at start, and every board it builds hides
// those labels. A change to config.json needs a restart.
export async function createBoardStore({ root, loadGithub, loadLinear, intervalMs }) {
  const hidden = await readHidden({ path: join(root, 'config.json') });
  return createStore({
    loadGithub,
    loadLinear,
    build: (args) => buildBoard({ ...args, hidden }),
    intervalMs,
  });
}
