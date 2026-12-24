// The card sweep in the team view: one card dragged through the 16-card cluster in the team view's centre group, at three
// speeds. The loose and subgroup cases are in sweep.test.js; the shared parts are in sweep-helpers.js.
import { test } from 'node:test';
import { backAgainCase, dropOutCase, STEPS } from './sweep-helpers.js';

for (const step of STEPS) {
  test(`team, ${step} px steps: a card dragged through the cluster and dropped out in the open leaves untouched cards where they were, or just outside a cloud that now covers their start`, () => {
    dropOutCase('team', step);
  });
  test(`team, ${step} px steps: dragged through and back to its start, then dropped there, everything is back where it started`, () => {
    backAgainCase('team', step);
  });
}
