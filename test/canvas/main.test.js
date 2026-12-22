// The page's entry point, in a browser that blocks storage: there, reading `localStorage` itself throws.
/* global URL, setImmediate */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installDom } from './fake-dom.js';

const board = JSON.parse(readFileSync(new URL('../fixtures/board.json', import.meta.url), 'utf8'));

test('with storage blocked by the browser, every card of the board is still put on the canvas', async () => {
  const env = installDom();
  const { document } = env;
  const root = env.newRoot();
  for (const tag of ['html', 'head', 'body']) document[tag === 'html' ? 'documentElement' : tag] = document.createElement(tag);
  document.getElementById = () => null;
  document.querySelector = () => root;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.setInterval = () => 0; // the page asks again every minute, which would keep this test running
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => board });
  await import('../../web/main.js');
  await new Promise((done) => setImmediate(done));
  // No frame is run: drawing needs more of a browser than the fake one, and the refresh tests draw on blocked storage.
  const [world] = root.children;
  const cards = world.children.find((c) => c.className === 'canvas-cards');
  assert.equal(cards.children.length, board.nodes.length, 'every card is on the canvas');
});
