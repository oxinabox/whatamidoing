// The card sweep, seeds 11 to 20. Seeds 1 to 10 and the 16-card cluster are in sweep.test.js; the two files run side by side.
import { test } from 'node:test';
import { installDom } from './fake-dom.js';
import { runAndCheck } from './sweep-cards.js';

const env = installDom();

test('seeds 11 to 20: placed, dragged card by card, saved, shown again, and given new cards', () => {
  runAndCheck(env, Array.from({ length: 10 }, (_, i) => i + 11));
});
