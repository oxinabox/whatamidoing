import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTheme } from '../../web/theme.js';

test('applyTheme sets data-look and points one stylesheet link at the theme file', () => {
  const attrs = {};
  const appended = [];
  const doc = {
    documentElement: { setAttribute: (key, value) => (attrs[key] = value) },
    head: { append: (node) => appended.push(node) },
    getElementById: () => appended[0] ?? null,
    createElement: () => ({}),
  };
  const first = applyTheme(undefined, doc);
  assert.equal(attrs['data-look'], 'brightflow');
  assert.equal(first.href, 'css/themes/brightflow.css');
  assert.equal(first.rel, 'stylesheet');
  const again = applyTheme('brightflow', doc);
  assert.equal(again, first, 'the same link is reused');
  assert.equal(appended.length, 1);
});
