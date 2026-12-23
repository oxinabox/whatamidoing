/* global URL */
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const css = (name) => readFileSync(new URL(`../../web/css/${name}`, import.meta.url), 'utf8');

test('a token that holds a whole border is the whole value where the canvas uses it', () => {
  const borders = [...css('themes/brightflow.css').matchAll(/(--[\w-]+):\s*[\d.]+px\s+(?:solid|dashed|dotted)\b/g)].map((m) => m[1]);
  assert.ok(borders.includes('--border') && borders.includes('--button-border'), `the theme's border tokens: ${borders}`);
  const uses = css('canvas.css').split('\n').filter((line) => borders.some((b) => line.includes(`var(${b})`)));
  assert.ok(uses.length >= 3, 'the buttons, the hints and the minimap have their borders');
  for (const line of uses) assert.match(line.trim(), /^border(-top|-right|-bottom|-left)?: var\(--[\w-]+\);$/);
});

test('a bundle still being placed takes no press, its cards included', () => {
  assert.match(css('canvas.css'), /\.canvas-bundle\.placing \.canvas-cell\s*\{[^}]*pointer-events:\s*none/);
});
