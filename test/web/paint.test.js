import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
