import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { initials, renderCard, safeUrl, TURNS } from '../web/cards.js';

// A tiny stand-in for the parts of the DOM that cards.js uses, so these tests call renderCard for real.
class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toLowerCase();
    this.children = [];
    this.attributes = {};
    this.dataset = {};
    this.className = '';
    this.id = '';
    this.text = null;
  }

  setAttribute(name, value) {
    if (name === 'class') this.className = String(value);
    else this.attributes[name] = String(value);
  }

  getAttribute(name) {
    if (name === 'class') return this.className;
    return this.attributes[name] ?? null;
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  get textContent() {
    return this.text ?? this.children.map((child) => child.textContent).join('');
  }

  set textContent(value) {
    this.text = String(value);
    this.children = [];
  }
}

globalThis.document = {
  createElement: (tag) => new FakeElement(tag),
  createElementNS: (_ns, tag) => new FakeElement(tag),
};

function findAll(root, keep) {
  const found = [];
  const walk = (node) => {
    if (keep(node)) found.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return found;
}

const withClass = (root, name) => findAll(root, (node) => node.className.split(/\s+/).includes(name));

const board = JSON.parse(await readFile(new URL('./fixtures/board.json', import.meta.url), 'utf8'));
const cardsCss = await readFile(new URL('../web/css/cards.css', import.meta.url), 'utf8');
const cardsJs = await readFile(new URL('../web/cards.js', import.meta.url), 'utf8');
const tokensMd = await readFile(new URL('../css/tokens.md', import.meta.url), 'utf8');

const byId = (id) => {
  const node = board.nodes.find((item) => item.id === id);
  assert.ok(node, `no fixture node ${id}`);
  return node;
};
const render = (id) => renderCard(byId(id));
const describedText = (card) => findAll(card, (node) => node.id === card.getAttribute('aria-describedby'))[0].textContent;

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

test('a PR card links to the PR in a new tab', () => {
  const card = render('pr:acme/rocket#101');
  assert.equal(card.href, 'https://github.com/acme/rocket/pull/101');
  assert.equal(card.target, '_blank');
  assert.equal(card.dataset.id, 'pr:acme/rocket#101');
});

test('every turn shows its full words in the card', () => {
  for (const node of board.nodes.filter((item) => item.kind === 'pr')) {
    const turn = withClass(renderCard(node), 'card-turn')[0];
    assert.equal(turn.textContent, TURNS[node.turn].text, node.id);
  }
  assert.equal(withClass(render('pr:acme/rocket#106'), 'card-turn')[0].textContent, 'Waiting for reviewer');
  assert.equal(withClass(render('pr:acme/rocket#107'), 'card-turn')[0].textContent, 'Waiting for author');
});

test('each turn has its own icon, so the turn is not told by colour alone', () => {
  const icons = Object.keys(TURNS).map((turn) => {
    const card = renderCard({ ...byId('pr:acme/rocket#101'), turn });
    const paths = findAll(withClass(card, 'card-turn')[0], (node) => node.tagName === 'path');
    return paths.map((path) => path.getAttribute('d')).join('|');
  });
  for (const icon of icons) assert.notEqual(icon, '', 'a turn has no icon');
  assert.equal(new Set(icons).size, Object.keys(TURNS).length);
});

test('the short name has kind, number, title, turn, CI and approval', () => {
  assert.equal(render('pr:acme/rocket#106').getAttribute('aria-label'),
    'PR rocket #106, Load the config file. Waiting for reviewer. CI passing.');
  assert.equal(render('pr:acme/rocket#101').getAttribute('aria-label'),
    'PR rocket #101, Retry failed uploads. Ready to merge. Approved. CI passing.');
});

test('the short name leaves out the author, the text and the reviewers', () => {
  const label = render('pr:acme/rocket#108').getAttribute('aria-label');
  for (const part of ['me-user', 'Spacing', 'alex', 'sam', '+30']) assert.ok(!label.includes(part), part);
});

test('the description carries the author, the text, labels, size and every reviewer', () => {
  const text = describedText(render('pr:acme/rocket#108'));
  for (const part of ['acme/rocket #108', 'me-user', 'Spacing and alignment only', '6 comments', '+30', '\u221225',
    'alex: Changes requested', 'review-bot[bot]: Commented', 'sam: Commented']) {
    assert.ok(text.includes(part), part);
  }
  const labelled = describedText(render('pr:acme/rocket#101'));
  assert.ok(labelled.includes('Labels: backend'), labelled);
});

test('ticket and branch names and descriptions', () => {
  assert.equal(render('ticket:ROCK-110').getAttribute('aria-label'), 'Ticket ROCK-110, Clean up logging. Todo.');
  assert.match(describedText(render('ticket:ROCK-101')), /Assigned to you/);
  assert.match(describedText(render('ticket:ROCK-110')), /Unassigned/);
  assert.equal(render('branch:acme/engine:feat/old-api').getAttribute('aria-label'), 'Branch engine feat/old-api. No PR. No CI.');
  assert.equal(render('branch:acme/rocket:feat/done-thing').getAttribute('aria-label'),
    'Branch rocket feat/done-thing. Already merged. CI passing.');
});

test('every reviewer is shown, with no count, however many there are', () => {
  const reviews = Array.from({ length: 7 }, (_, i) => ({ login: `dev${i}`, avatarUrl: null, verdict: 'commented', isBot: false }));
  const card = renderCard({ ...byId('pr:acme/rocket#101'), reviews });
  assert.equal(withClass(card, 'reviewer').length, 7);
  assert.equal(withClass(card, 'more').length, 0);
  assert.ok(withClass(card, 'reviewer-list')[0].textContent.includes('dev6: Commented'));
});

test('the repo shows without its owner, and the full name is on hover', () => {
  const code = withClass(render('pr:acme/rocket#101'), 'code')[0];
  assert.equal(code.textContent, 'rocket #101');
  assert.equal(code.title, 'acme/rocket #101');
  assert.equal(withClass(render('branch:acme/engine:feat/old-api'), 'code')[0].textContent, 'engine');
});

test('reviewer names and verdicts are text, and the CSS shows them on hover and focus', () => {
  const lines = withClass(render('pr:acme/rocket#108'), 'reviewer-line').map((line) => line.textContent);
  assert.deepEqual(lines, ['alex: Changes requested', 'review-bot[bot]: Commented', 'sam: Commented']);
  assert.match(cardsCss, /\.card:hover \.reviewer-list/);
  assert.match(cardsCss, /\.card:focus-visible \.reviewer-list/);
});

test('the description is visually hidden, not dropped', () => {
  assert.match(cardsCss, /\.sr-only \{/);
});

test('empty parts take no space: no description and no labels when there are none', () => {
  const card = renderCard({ ...byId('pr:acme/engine#104'), description: '' });
  assert.equal(withClass(card, 'card-desc').length, 0);
  assert.equal(withClass(card, 'labels').length, 0);
  assert.equal(withClass(render('pr:acme/rocket#101'), 'labels').length, 1);
});

test('a hostile ticket shows its text as text, with no links, pictures or markup', () => {
  const node = {
    id: 'ticket:ROCK-999', kind: 'ticket', title: '<img src="x" onerror="alert(1)"><b>bold</b>', url: 'javascript:alert(1)',
    group: 'my-tasks', subgroup: 'Todo', extra: false, avatarUrl: 'javascript:alert(2)', identifier: 'ROCK-999',
    status: '<i>Todo</i>', statusType: 'unstarted', assignee: '<img src="x">', mine: false, priority: 'Low',
    labels: [{ name: '<script>x</script>', color: '000000' }], description: null,
  };
  const card = renderCard(node);
  const tags = findAll(card, () => true).map((item) => item.tagName);
  for (const tag of ['img', 'b', 'i', 'script']) assert.ok(!tags.includes(tag), tag);
  assert.equal(card.href, undefined);
  assert.equal(card.getAttribute('aria-disabled'), 'true');
  assert.equal(withClass(card, 'card-title')[0].textContent, node.title);
});

test('every fixture node renders a card with a name and a description', () => {
  for (const node of board.nodes) {
    const card = renderCard(node);
    assert.equal(card.dataset.id, node.id);
    assert.ok(card.getAttribute('aria-label').length > 10, node.id);
    assert.ok(describedText(card).length > 10, node.id);
  }
});

test('the card is 200 to 260 px wide', () => {
  const width = Number(cardsCss.match(/\.card \{[^}]*?\bwidth: (\d+)px/)[1]);
  assert.ok(width >= 200 && width <= 260, String(width));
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
