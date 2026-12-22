import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { URL } from 'node:url';

// The link and blob styles paint only with tokens: no colour literal, no font family or corner radius of their own.
const files = ['web/css/links.css', 'web/dev/links.html', 'web/links.js', 'web/blobs.js'];
const RULES = [
  // A colour never follows a word character or a slash, so ids such as acme/rocket#120 do not count.
  [/(?<![\w/])#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i, 'a colour literal'],
  [/font-family:\s*(?!var\()\S/, 'a font family that is not a token'],
  [/radius:\s*\d|\brx(?:\s*[:=]\s*)\d/, 'a corner radius that is not a token'],
];

for (const file of files) {
  test(`${file} paints only with tokens`, () => {
    const text = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    for (const [pattern, what] of RULES) assert.doesNotMatch(text, pattern, what);
  });
}

// `--border` and `--button-border` are whole borders (width, style and colour, as tokens.md says), so a border that
// uses one must be that token alone: `2px solid var(--button-border)` would put a second width and style in front.
test('every page stylesheet uses a whole-border token as the whole border value', () => {
  const bad = [];
  for (const name of readdirSync(new URL('../../web/css/', import.meta.url))) {
    if (!name.endsWith('.css')) continue;
    const text = readFileSync(new URL(`../../web/css/${name}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, prop, value] of text.matchAll(/\b(border(?:-(?:top|right|bottom|left))?):([^;}]*)/g)) {
      if (/var\(--(?:button-)?border\)/.test(value) && !/^\s*var\(--(?:button-)?border\)\s*$/.test(value)) {
        bad.push(`${name}: ${prop}:${value.trimEnd()}`);
      }
    }
  }
  assert.deepEqual(bad, [], 'a whole-border token has something in front of it');
});
