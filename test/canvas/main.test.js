// The page's entry point, in a browser that blocks storage: there, reading `localStorage` itself throws.
// Also the theme: the first board waits until the theme's stylesheet has loaded (or failed), because the cards are
// measured with their border and font.
/* global URL, setImmediate */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installDom, FakeEvent } from './fake-dom.js';
import { buildBoard } from '../../src/model/board.js';

const load = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'));
// The server sends every view. The page shows the one its address asks for.
const served = buildBoard({
  github: load('github'), linear: load('linear'), errors: { github: null, linear: null }, now: '2026-12-22T09:20:00.000Z',
});
const settle = () => new Promise((done) => setImmediate(done));

// Starts the page on a fresh fake document, where the board answers at once. Each scenario gets its own copy of
// main.js, since a module runs once per URL. `search` is the page's address, as in `?view=team`.
async function start(scenario, search = '') {
  const env = installDom();
  const { document } = env;
  const root = env.newRoot();
  for (const tag of ['html', 'head', 'body']) document[tag === 'html' ? 'documentElement' : tag] = document.createElement(tag);
  document.getElementById = () => null;
  document.querySelector = () => root;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
  globalThis.location = { search };
  globalThis.matchMedia = () => ({ matches: true });
  globalThis.setInterval = () => 0; // the page asks again every minute, which would keep these tests running
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => served });
  await import(`../../web/main.js?${scenario}`);
  const theme = document.head.children.find((c) => c.id === 'theme-css');
  // No frame is run: drawing needs more of a browser than the fake one.
  // A card is a cell in a column of its bundle.
  const cards = () => {
    const [world] = root.children;
    const bundles = world.children.find((c) => c.className === 'canvas-bundles').children;
    return bundles.flatMap((b) => b.children.flatMap((column) => column.children)).length;
  };
  return { theme, cards };
}

test('with storage blocked by the browser, every card of the board is still put on the canvas', async () => {
  const { theme, cards } = await start('blocked');
  await settle();
  theme.dispatchEvent(new FakeEvent('load'));
  await settle();
  assert.equal(cards(), served.views.me.nodes.length, 'every card is on the canvas');
});

test('the first board waits until the theme stylesheet has loaded', async () => {
  const { theme, cards } = await start('late');
  await settle();
  assert.equal(cards(), 0, 'no card is drawn before the theme is in place');
  theme.dispatchEvent(new FakeEvent('load'));
  await settle();
  assert.equal(cards(), served.views.me.nodes.length, 'the cards come once it has loaded');
});

test('a theme that fails to load does not leave the page empty: the board is shown anyway', async () => {
  const { theme, cards } = await start('failed');
  await settle();
  theme.dispatchEvent(new FakeEvent('error'));
  await settle();
  assert.equal(cards(), served.views.me.nodes.length, 'every card is on the canvas');
});

test('the address ?view=team puts the team view on the canvas, and no other', async () => {
  const { theme, cards } = await start('team', '?view=team');
  await settle();
  theme.dispatchEvent(new FakeEvent('load'));
  await settle();
  assert.equal(cards(), served.views.team.nodes.length, 'every team card is on the canvas');
  assert.notEqual(served.views.team.nodes.length, served.views.me.nodes.length, 'the two views differ in size');
});
