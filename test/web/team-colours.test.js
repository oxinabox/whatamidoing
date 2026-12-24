import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

const css = (name) => readFileSync(new URL(`../../web/css/${name}`, import.meta.url), 'utf8');
const links = css('links.css');
const canvas = css('canvas.css');
const theme = css('themes/brightflow.css');

// Team groups take the colour of the me group that they stand for. No new colour token is made for them.
const SAME_COLOUR = [
  ['team-in-progress', 'my-in-progress'],
  ['team-in-review', 'my-in-review'],
  ['team-sprint-backlog', 'could-pick-up'],
  ['team-other-prs', 'my-other-prs'],
  ['team-done', 'my-done'],
];

test('each team group paints its cloud with the colour of its me group, in links.css', () => {
  for (const [team, mine] of SAME_COLOUR) {
    assert.match(links, new RegExp(`\\.paint\\[data-group="${team}"\\] \\{ fill: var\\(--group-${mine}-bg\\); \\}`), team);
  }
});

test('each team group paints its minimap dot with the colour of its me group, in canvas.css', () => {
  for (const [team, mine] of SAME_COLOUR) {
    assert.match(canvas, new RegExp(`\\.canvas-minimap-svg \\.card-dot\\[data-group="${team}"\\] \\{ fill: var\\(--group-${mine}-bg\\); \\}`), team);
  }
});

test('the colours the team groups use are the theme\'s own: no team colour token is declared', () => {
  assert.doesNotMatch(theme, /--group-team-/);
  assert.doesNotMatch(links + canvas, /--group-team-/);
});
