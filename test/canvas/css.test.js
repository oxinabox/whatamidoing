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

test('only a bundle with two columns has a frame, and the frame takes a press, which drags the bundle', () => {
  const framed = [...css('canvas.css').matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].trim()).filter((s) => s.includes('::before'));
  assert.ok(framed.length > 0, 'the frame is drawn');
  for (const selector of framed) assert.match(selector, /:has\(\.canvas-column \+ \.canvas-column\)/, selector);
  assert.match(css('canvas.css'), /\.canvas-column::before\s*\{[^}]*pointer-events:\s*auto/);
});

test('the cards of a framed column touch: the card after the first overlaps the one above by its border, with no shadow or bob', () => {
  const rules = css('canvas.css');
  assert.match(rules, /:has\(\.canvas-column \+ \.canvas-column\) \.canvas-cell \+ \.canvas-cell \{[^}]*margin-top: -3px/);
  const framedCard = rules.match(/:has\(\.canvas-column \+ \.canvas-column\) \.canvas-cell > \.card \{([^}]*)\}/)?.[1] ?? '';
  assert.match(framedCard, /box-shadow: none/);
  assert.match(framedCard, /animation: none/);
});

test('a bundle still being placed takes no press, its cards included', () => {
  assert.match(css('canvas.css'), /\.canvas-bundle\.placing \.canvas-cell\s*\{[^}]*pointer-events:\s*none/);
});
