// The card sweep with 328 px cards, one seed: the widest cards the page draws. The 240 px seeds are in sweep.test.js and
// sweep-b.test.js. Seed 9 is the one that a refresh of wide cards used to leave with an overlap.
import { test } from 'node:test';
import { installDom } from './fake-dom.js';
import { runAndCheck } from './sweep-cards.js';

const env = installDom();

test('seed 9 with 328 px cards: placed, dragged card by card, saved, shown again, and given new cards', () => {
  runAndCheck(env, [9], 328);
});
