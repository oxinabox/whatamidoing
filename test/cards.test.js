import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { cardLabel, initials, safeUrl, TURNS } from '../web/cards.js';

const board = JSON.parse(await readFile(new URL('./fixtures/board.json', import.meta.url), 'utf8'));
const tokensMd = await readFile(new URL('../css/tokens.md', import.meta.url), 'utf8');
const cardsCss = await readFile(new URL('../web/css/cards.css', import.meta.url), 'utf8');
const cardsJs = await readFile(new URL('../web/cards.js', import.meta.url), 'utf8');

const byId = (id) => board.nodes.find((node) => node.id === id);

test('only http(s) URLs become links', () => {
  assert.equal(safeUrl('https://github.com/acme/rocket/pull/101'), 'https://github.com/acme/rocket/pull/101');
  assert.equal(safeUrl('http://example.com/x'), 'http://example.com/x');
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', '/relative', '', null, 42]) {
    assert.equal(safeUrl(bad), null, String(bad));
  }
});

test('initials come from names and logins', () => {
  assert.equal(initials('me-user'), 'MU');
  assert.equal(initials('review-bot[bot]'), 'RB');
  assert.equal(initials('Kim'), 'K');
  assert.equal(initials(null), '?');
});

test('every turn in the fixture has its full words and icon', () => {
  const turns = new Set(board.nodes.filter((node) => node.kind === 'pr').map((node) => node.turn));
  for (const turn of turns) assert.ok(TURNS[turn], turn);
  assert.equal(TURNS.reviewer.text, 'Waiting for reviewer');
  assert.equal(TURNS.author.text, 'Waiting for author');
});

test('every fixture node has a readable label', () => {
  for (const node of board.nodes) {
    assert.ok(cardLabel(node).length > 10, node.id);
  }
});

test('labels say who has to act, who reviewed and what is missing', () => {
  assert.match(cardLabel(byId('pr:acme/rocket#106')), /Waiting for reviewer/);
  assert.match(cardLabel(byId('pr:acme/rocket#108')), /alex changes requested/);
  assert.match(cardLabel(byId('ticket:ROCK-101')), /Assigned to you/);
  assert.match(cardLabel(byId('ticket:ROCK-110')), /Unassigned/);
  assert.match(cardLabel(byId('branch:acme/engine:feat/old-api')), /No PR/);
  assert.match(cardLabel(byId('branch:acme/rocket:feat/done-thing')), /Already merged/);
});

test('the card code sets text only and paints only with tokens from css/tokens.md', () => {
  assert.doesNotMatch(cardsJs, /innerHTML|insertAdjacentHTML|outerHTML/);

  const listed = new Set([...tokensMd.matchAll(/^\| `--([a-z-]+)`/gm)].map((match) => match[1]));
  const used = [...cardsCss.matchAll(/var\(--([a-z-]+)\)/g)].map((match) => match[1]);
  assert.ok(used.length > 0);
  for (const name of used) assert.ok(listed.has(name), name);
  const rules = cardsCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|(?<![\w-])(white|black|transparent|red|green|blue|gray|grey|orange)(?![\w-])/i);
});
