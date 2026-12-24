// The card sweep, seeds 1 to 10 (seeds 11 to 20 are in sweep-b.test.js), and one card dragged through the 16-card cluster
// (loose and in a subgroup; the team view's centre is in sweep-team.test.js).
import { test } from 'node:test';
import { installDom } from './fake-dom.js';
import { runAndCheck } from './sweep-cards.js';
import { backAgainCase, dropOutCase, STEPS } from './sweep-helpers.js';

const env = installDom();

test('seeds 1 to 10: placed, dragged card by card, saved, shown again, and given new cards', () => {
  runAndCheck(env, Array.from({ length: 10 }, (_, i) => i + 1));
});

for (const variant of ['loose', 'subgroup']) {
  for (const step of STEPS) {
    test(`${variant}, ${step} px steps: a card dragged through the cluster and dropped out in the open leaves untouched cards where they were, or just outside a cloud that now covers their start`, () => {
      dropOutCase(variant, step);
    });
    test(`${variant}, ${step} px steps: dragged through and back to its start, then dropped there, everything is back where it started`, () => {
      backAgainCase(variant, step);
    });
  }
}
