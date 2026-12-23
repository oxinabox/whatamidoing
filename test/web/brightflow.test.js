import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

// The token list is the one source: css/tokens.md. The theme must declare exactly those tokens.
const tokensMd = readFileSync(new URL('../../css/tokens.md', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../web/css/themes/brightflow.css', import.meta.url), 'utf8');

const listed = new Map([...tokensMd.matchAll(/^\| `(--[a-z-]+)` \| (colour|any) \|/gm)].map((m) => [m[1], m[2]]));

const declared = new Map();
for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) declared.set(m[1], m[2].trim());

const LIGHT_DARK = /light-dark\(\s*(#[0-9a-f]{6})\s*,\s*(#[0-9a-f]{6})\s*\)/gi;

// Resolve light-dark() to one scheme, then list every solid six-digit colour left (alpha forms are skipped).
function hexes(value, scheme) {
  const pick = scheme === 'light' ? 1 : 2;
  const resolved = value.replace(LIGHT_DARK, (...m) => m[pick]);
  return [...resolved.matchAll(/#[0-9a-f]{6}\b/gi)].map((m) => m[0].toLowerCase());
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const cardTurns = ['card-ready', 'card-ci-pending', 'card-ci-failing', 'card-reviewer', 'card-author', 'card-draft', 'card-branch', 'card-ticket', 'card-mine'];
const badges = ['ci-pass', 'ci-fail', 'ci-run', 'ci-none', 'mark-approved'];
const groups = ['my-in-progress', 'my-in-review', 'could-review', 'could-pick-up', 'my-other-prs', 'my-done'];

// [text token, background token] pairs that must reach 4.5:1 in both schemes.
const textPairs = [
  ['--page-ink', '--page-bg'],
  ['--page-ink-soft', '--page-bg'],
  ['--ink', '--panel-bg'],
  ['--ink-soft', '--panel-bg'],
  ['--button-ink', '--button-bg'],
  ['--warn-ink', '--warn-bg'],
  // Link labels are inked on a pill of focus-halo.
  ['--ink', '--focus-halo'],
  ...cardTurns.map((c) => [`--${c}-ink`, `--${c}-bg`]),
  ...badges.map((b) => [`--${b}-ink`, `--${b}-bg`]),
  // The merged branch's icon sits on its own purple state, like the CI icons.
  ['--merged-ink', '--merged-bg'],
  // Group titles sit on the blob fill, so they are tested on every group colour.
  ...groups.map((g) => ['--page-ink', `--group-${g}-bg`]),
  // Title pills: a group's is button ink on a yellow button, a subgroup's is ink on a white card.
  ['--ink', '--card-ticket-bg'],
];

test('the theme declares every token in tokens.md and no other', () => {
  assert.deepEqual([...declared.keys()].sort(), [...listed.keys()].sort());
});

test('every colour token is a light-dark pair of six-digit hex colours', () => {
  for (const [name, kind] of listed) {
    if (kind !== 'colour') continue;
    assert.match(declared.get(name), /^light-dark\(#[0-9a-f]{6}, ?#[0-9a-f]{6}\)$/i, name);
  }
});

// Blob edges and tethers are graphics, not text: 3:1 against the page and against every group fill.
test('the outline reaches 3:1 on the page and on every group fill in both schemes', () => {
  for (const scheme of ['light', 'dark']) {
    const line = hexes(declared.get('--outline'), scheme);
    assert.equal(line.length, 1, `--outline ${scheme} must be one colour`);
    const backgrounds = [declared.get('--page-bg'), ...groups.map((g) => declared.get(`--group-${g}-bg`))];
    for (const value of backgrounds) {
      for (const back of hexes(value, scheme)) {
        const ratio = contrast(line[0], back);
        assert.ok(ratio >= 3, `--outline on ${back} is ${ratio.toFixed(2)} in ${scheme}`);
      }
    }
  }
});

test('every text colour reaches 4.5:1 on its background in both schemes', () => {
  for (const scheme of ['light', 'dark']) {
    for (const [text, bg] of textPairs) {
      const ink = hexes(declared.get(text), scheme);
      assert.equal(ink.length, 1, `${text} ${scheme} must be one colour`);
      const backgrounds = hexes(declared.get(bg), scheme);
      assert.ok(backgrounds.length >= 1, `${bg} ${scheme} has no colour`);
      for (const back of backgrounds) {
        const ratio = contrast(ink[0], back);
        assert.ok(ratio >= 4.5, `${text} on ${bg} (${back}) is ${ratio.toFixed(2)} in ${scheme}`);
      }
    }
  }
});
