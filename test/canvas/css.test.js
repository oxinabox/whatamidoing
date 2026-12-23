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

test('only a framed bundle has a frame, and the frame takes a press, which drags the bundle', () => {
  const framed = [...css('canvas.css').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].trim()).filter((s) => s.includes('::before'));
  assert.ok(framed.length > 0, 'the frame is drawn');
  for (const selector of framed) assert.match(selector, /^\.framed /, selector);
  assert.match(css('canvas.css'), /\.canvas-column::before\s*\{[^}]*pointer-events:\s*auto/);
  assert.doesNotMatch(css('canvas.css'), /:has\(/, 'the class says it, so no selector asks the browser');
});

test('the cards of a framed column touch: the card after the first overlaps the one above by its border, with no shadow or bob', () => {
  const rules = css('canvas.css');
  assert.match(rules, /\.framed \.canvas-cell \+ \.canvas-cell \{[^}]*margin-top: calc\(-1 \* var\(--frame-seam\)\)/);
  const framedCard = rules.match(/\.framed \.canvas-cell > \.card \{([^}]*)\}/)?.[1] ?? '';
  assert.match(framedCard, /box-shadow: none/);
  assert.match(framedCard, /animation: none/);
});

test('a focused card\'s bundle comes above the front link copies and its cell above a hovered neighbour; a framed card does not lift on hover', () => {
  const rules = css('canvas.css');
  assert.match(rules, /\.canvas-bundle:focus-within \{ z-index: 4; \}/, 'above the front layer, which is z-index 3');
  assert.match(rules, /\.canvas-cell:focus-within \{ z-index: 3; \}/, 'above a hovered card, which is z-index 2');
  assert.match(rules, /\.framed \.card:hover \{ transform: none; \}/, 'the shared border stays where it is');
});

test('the frame\'s numbers are the variables the canvas sets, not literals in the CSS', () => {
  const rules = css('canvas.css');
  for (const literal of [/margin: 7px/, /-7px/, /-15px/, /margin-top: -3px/]) assert.doesNotMatch(rules, literal);
  assert.match(rules, /var\(--frame-side\)/);
});

test('the frame steps where the columns differ: the tall column\'s joint is round, the short one\'s is square, and the short one curves at each step', () => {
  const rules = css('canvas.css');
  assert.match(rules, /--fillet: min\(var\(--bundle-step-radius\), var\(--step, 0px\) \* \.45\)/, 'the curve is a fraction of the step, at most the token');
  assert.match(rules, /\.canvas-column\.short \{[^}]*--joint: 0px/, 'the short column\'s joint is square');
  assert.match(rules, /\.canvas-column\.short::after \{/, 'the short column draws its curves');
  assert.match(rules, /radial-gradient\(circle at var\(--side\) 0,[^;]*var\(--fillet\)/, 'the top curve, centred on the frame\'s corner');
  assert.match(rules, /radial-gradient\(circle at var\(--side\) 100%,[^;]*var\(--fillet\)/, 'the bottom curve');
});

test('a bundle still being placed takes no press, its cards included', () => {
  assert.match(css('canvas.css'), /\.canvas-bundle\.placing \.canvas-cell\s*\{[^}]*pointer-events:\s*none/);
});
