import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { initials, renderCard, safeUrl, TURNS, tipPlacement } from '../web/cards.js';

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
  assert.equal(render('pr:acme/rocket#102').getAttribute('aria-label'),
    'PR rocket #102, Show import progress. Approved, waiting for CI. Approved. CI running. Auto-merge on.');
});

// The state icons: one round icon per state, with its tooltip, hidden from a screen reader.
// A tooltip is a list of lines in a .tip, one .tip-line each; its text is the lines joined.
const tipText = (item) => withClass(item, 'tip-line').map((line) => line.textContent).join('\n');
const statesOf = (card) => withClass(card, 'state').map((state) => [state.children[0].getAttribute('data-icon'), tipText(state)]);

// The start of each icon's drawn path, written out here by hand from the Octicons SVG files.
// A blank or wrong icon fails on what it draws, not only on its name.
const DRAWN_START = {
  'check-circle': 'M0 8a8 8 0 1 1 16 0',
  check: 'M13.78 4.22',
  x: 'M3.72 3.72',
  'dot-fill': 'M8 4a4 4 0 1 1 0 8',
  'git-merge': 'M5.45 5.154',
  'file-diff': 'M1 1.75C1 .784',
  comment: 'M1 2.75C1 1.784',
};

function assertDrawn(svg) {
  const name = svg.getAttribute('data-icon');
  const paths = findAll(svg, (node) => node.tagName === 'path').map((path) => path.getAttribute('d'));
  assert.ok(paths.length > 0, `${name} draws no path`);
  assert.ok(paths[0].startsWith(DRAWN_START[name]), `${name} draws "${paths[0].slice(0, 24)}", not its Octicon`);
}

test('every state and reviewer mark draws its own Octicon, not a blank', () => {
  const drawn = new Set();
  for (const id of ['pr:acme/rocket#101', 'pr:acme/rocket#102', 'pr:acme/rocket#103', 'pr:acme/rocket#108', 'branch:acme/rocket:feat/done-thing']) {
    const card = render(id);
    for (const svg of [...withClass(card, 'state'), ...withClass(card, 'mark')].map((item) => item.children[0])) {
      assertDrawn(svg);
      drawn.add(svg.getAttribute('data-icon'));
    }
  }
  assert.deepEqual([...drawn].sort(), Object.keys(DRAWN_START).sort(), 'every Octicon in the table is drawn by some fixture card');
});

test('an approved PR with CI passing shows a check-circle and a check, each with its tooltip', () => {
  const card = render('pr:acme/rocket#101');
  assert.deepEqual(statesOf(card), [['check-circle', 'Approved by alex'], ['check', 'CI passing\n9 passed, 2 skipped']]);
  const svg = withClass(card, 'state')[0].children[0];
  assert.equal(svg.getAttribute('viewBox'), '0 0 16 16', 'Octicons are 16 px');
  assert.ok(svg.className.includes('icon--filled'), 'Octicons are filled, not stroked');
});

test('CI failing shows an x with its tooltip', () => {
  assert.deepEqual(statesOf(render('pr:acme/rocket#103')), [
    ['check-circle', 'Approved by alex'], ['x', 'CI failing\nFailed: lint, test (macos)\n6 passed'],
  ]);
});

test('CI running shows a dot, and auto-merge on shows a merge icon with its tooltip', () => {
  assert.deepEqual(statesOf(render('pr:acme/rocket#102')), [
    ['check-circle', 'Approved by sam'], ['dot-fill', 'CI running\nRunning: build\n4 passed'], ['git-merge', 'Auto-merge is on'],
  ]);
});

test('no CI draws no CI icon, and the spoken name still says No CI', () => {
  const card = render('pr:acme/engine#104');
  assert.deepEqual(statesOf(card), [['check-circle', 'Approved by kim']]);
  assert.match(card.getAttribute('aria-label'), /\. No CI\.$/);
});

test('auto-merge off, or no auto-merge field, shows no merge icon and says nothing', () => {
  const off = { ...byId('pr:acme/rocket#102'), autoMerge: false };
  const missing = { ...byId('pr:acme/rocket#102') };
  delete missing.autoMerge;
  for (const node of [off, missing]) {
    const card = renderCard(node);
    assert.ok(!statesOf(card).some(([icon]) => icon === 'git-merge'));
    assert.doesNotMatch(card.getAttribute('aria-label'), /Auto-merge/);
  }
});

test('the state icons are hidden from a screen reader, and so are their tooltips', () => {
  const card = render('pr:acme/rocket#108');
  assert.equal(withClass(card, 'state').length, 1, '#108 is not approved: CI passing is its one state');
  for (const state of withClass(card, 'state')) assert.equal(state.getAttribute('aria-hidden'), 'true');
  assert.ok(withClass(card, 'tip').length > 0, 'the tooltips exist, so the check below is not empty');
  for (const tip of withClass(card, 'tip')) assert.equal(tip.getAttribute('aria-hidden'), 'true');
});

test('no icon on a card has a native title, so a tooltip is never shown twice; only the repo name keeps one', () => {
  for (const node of board.nodes) {
    const titled = findAll(renderCard(node), (item) => item.getAttribute('title') !== null);
    for (const item of titled) assert.ok(item.className.split(/\s+/).includes('repo'), `${node.id}: ${item.className} has a title`);
  }
});

test('the tooltip on an approved state names everyone who approved, or just Approved when nobody is listed', () => {
  const two = { ...byId('pr:acme/rocket#101'), reviews: [
    { login: 'alex', avatarUrl: null, verdict: 'approved', isBot: false },
    { login: 'sam', avatarUrl: null, verdict: 'approved', isBot: false },
    { login: 'kim', avatarUrl: null, verdict: 'commented', isBot: false },
  ] };
  assert.deepEqual(statesOf(renderCard(two))[0], ['check-circle', 'Approved by alex, sam']);
  assert.deepEqual(statesOf(renderCard({ ...two, reviews: [] }))[0], ['check-circle', 'Approved']);
});

test('each reviewer has a tooltip with only that person: name, colon and verdict', () => {
  const tips = withClass(render('pr:acme/rocket#108'), 'reviewer').map((reviewer) => withClass(reviewer, 'tip-line').map((line) => line.textContent));
  assert.deepEqual(tips, [['alex: Changes requested'], ['review-bot[bot]: Commented'], ['sam: Commented']]);
});

test('the comment count has a tooltip, with 1 comment or N comments', () => {
  const tipOf = (id) => tipText(withClass(render(id), 'comments')[0]);
  assert.equal(tipOf('pr:acme/rocket#101'), '2 comments');
  assert.equal(tipOf('pr:acme/rocket#103'), '1 comment');
  assert.equal(tipOf('pr:acme/engine#104'), '0 comments');
});

// The CI tooltip: the state, then the failed names, then the running names, then the passed and skipped counts.
// A list shows 5 names and then how many more there are, from the full count. Zero parts are left out.
const withCi = (id, ci, checks) => renderCard({ ...byId(id), ci, checks });
const ciLinesOf = (card) => {
  const state = withClass(card, 'state').find((item) => ['check', 'x', 'dot-fill'].includes(item.children[0].getAttribute('data-icon')));
  return withClass(state, 'tip-line').map((line) => line.textContent);
};
const noChecks = { passed: 0, skipped: 0, failed: [], failedCount: 0, running: [], runningCount: 0 };
const counted = (extra) => ({ ...noChecks, ...extra });

test('a passing CI tooltip gives the passed and skipped counts under its state', () => {
  const checks = counted({ passed: 12, skipped: 2 });
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#101', 'SUCCESS', checks)), ['CI passing', '12 passed, 2 skipped']);
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#101', 'SUCCESS', counted({ passed: 10 }))), ['CI passing', '10 passed']);
});

test('a zero count or an empty list leaves out its part, and a card with nothing to count shows only the state', () => {
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#103', 'FAILURE', counted({ failed: ['lint'], failedCount: 1, skipped: 3 }))),
    ['CI failing', 'Failed: lint', '3 skipped']);
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#101', 'SUCCESS', noChecks)), ['CI passing']);
});

test('failed names are listed in one line, and with 5 or fewer nothing more is said', () => {
  const failed = ['lint', 'test (macos)'];
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#103', 'FAILURE', counted({ failed, failedCount: 2, passed: 10 }))),
    ['CI failing', 'Failed: lint, test (macos)', '10 passed']);
  const five = ['lint', 'test (macos)', 'build', 'e2e', 'docs'];
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#103', 'FAILURE', counted({ failed: five, failedCount: 5 }))),
    ['CI failing', 'Failed: lint, test (macos), build, e2e, docs']);
});

test('with more than 5 failed names it shows the first 5 and then how many more, from the full count', () => {
  const seven = ['lint', 'test (macos)', 'build', 'e2e', 'docs', 'types', 'audit'];
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#103', 'FAILURE', counted({ failed: seven, failedCount: 7 }))),
    ['CI failing', 'Failed: lint, test (macos), build, e2e, docs, and 2 more']);
  // The list holds at most 20 names, so the count can be larger than the list.
  const many = Array.from({ length: 20 }, (_, index) => `check ${index + 1}`);
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#103', 'FAILURE', counted({ failed: many, failedCount: 25 }))),
    ['CI failing', 'Failed: check 1, check 2, check 3, check 4, check 5, and 20 more']);
});

test('a running CI with a check already failed shows Failed first, then Running, then the counts', () => {
  const checks = counted({ passed: 10, skipped: 2, failed: ['lint'], failedCount: 1, running: ['build'], runningCount: 1 });
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#102', 'PENDING', checks)),
    ['CI running', 'Failed: lint', 'Running: build', '10 passed, 2 skipped']);
});

test('running names get the same 5-then-more rule', () => {
  const running = ['a', 'b', 'c', 'd', 'e', 'f'];
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#102', 'PENDING', counted({ running, runningCount: 6 }))),
    ['CI running', 'Running: a, b, c, d, e, and 1 more']);
});

test('with checks null, a CI state shows only its first line', () => {
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#103', 'FAILURE', null)), ['CI failing']);
  assert.deepEqual(ciLinesOf(withCi('pr:acme/rocket#102', 'PENDING', null)), ['CI running']);
});

test('a check name is shown as text, never read as markup', () => {
  const checks = counted({ failed: ['<img src=x onerror="alert(1)">'], failedCount: 1 });
  const card = withCi('pr:acme/rocket#103', 'FAILURE', checks);
  const state = withClass(card, 'state').find((item) => item.children[0].getAttribute('data-icon') === 'x');
  assert.ok(!findAll(state, (item) => item.tagName === 'img').length);
  const line = withClass(state, 'tip-line').find((item) => item.textContent.startsWith('Failed:'));
  assert.equal(line.textContent, 'Failed: <img src=x onerror="alert(1)">');
  assert.equal(line.children.length, 0);
});

test('the CI tooltip works on a branch card too, and the spoken name does not change', () => {
  const checks = counted({ failed: ['lint'], failedCount: 1, passed: 4 });
  const branch = 'branch:acme/rocket:feat/done-thing';
  assert.deepEqual(ciLinesOf(withCi(branch, 'FAILURE', checks)), ['CI failing', 'Failed: lint', '4 passed']);
  assert.equal(withCi(branch, 'FAILURE', checks).getAttribute('aria-label'), withCi(branch, 'FAILURE', null).getAttribute('aria-label'));
  assert.equal(withCi('pr:acme/rocket#103', 'FAILURE', checks).getAttribute('aria-label'),
    withCi('pr:acme/rocket#103', 'FAILURE', null).getAttribute('aria-label'));
});

test('a long check name wraps inside the tooltip', () => {
  const tip = declarationsFor('.tip');
  assert.equal(tip['overflow-wrap'], 'anywhere');
  assert.equal(declarationsFor('.tip-line').display, 'block');
});

test('every tooltip is made of plain text lines: a login is never read as markup', () => {
  const node = { ...byId('pr:acme/rocket#108'), reviews: [{ login: '<b>x</b>', avatarUrl: null, verdict: 'approved', isBot: false }] };
  const card = renderCard(node);
  assert.ok(!findAll(card, (item) => item.tagName === 'b').length);
  assert.equal(withClass(card, 'tip-line').some((line) => line.textContent === '<b>x</b>: Approved'), true);
});

test('a reviewer mark shows its verdict icon: file-diff for changes, comment for a comment', () => {
  const marks = withClass(render('pr:acme/rocket#108'), 'mark').map((mark) => mark.children[0].getAttribute('data-icon'));
  assert.deepEqual(marks, ['file-diff', 'comment', 'comment']);
  assert.deepEqual(withClass(render('pr:acme/rocket#101'), 'mark').map((mark) => mark.children[0].getAttribute('data-icon')), ['check']);
});

test('a merged branch shows a git-merge icon with Already merged; a branch with no PR shows its No PR text', () => {
  assert.deepEqual(statesOf(render('branch:acme/rocket:feat/done-thing')), [['git-merge', 'Already merged'], ['check', 'CI passing\n7 passed']]);
  const open = render('branch:acme/engine:feat/old-api');
  assert.deepEqual(statesOf(open), []);
  assert.equal(withClass(open, 'pill')[0].textContent, 'No PR');
});

test('the old label styles are gone, and the auto-merge icon is neutral: not the green or red of CI or approval', () => {
  assert.doesNotMatch(cardsCss, /\.badge(--|\s*\{)/, 'the label styles are removed');
  const rule = cardsCss.match(/\.state--auto-merge \{[^}]*\}/)?.[0] ?? '';
  assert.ok(rule.includes('var(--ci-none-'), 'no neutral rule for the auto-merge icon');
  assert.doesNotMatch(rule, /--ci-pass|--ci-fail|--mark-approved/);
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

test('a ticket with no assignee field is unknown, not unassigned; null still means nobody', () => {
  const outside = {
    id: 'ticket:ROCK-900', kind: 'ticket', title: 'Outside the cycle', url: 'https://linear.app/acme/issue/ROCK-900',
    group: null, extra: true, avatarUrl: null, identifier: 'ROCK-900', status: 'Backlog', statusType: 'backlog',
    mine: false, priority: null, labels: [], description: null,
  };
  const card = renderCard(outside);
  assert.equal(withClass(card, 'login').length, 0, 'no name line');
  assert.equal(withClass(card, 'avatar').length, 0, 'no avatar ring in its place');
  assert.equal(withClass(card, 'card-meta').length, 0, 'no empty row either');
  const spoken = card.getAttribute('aria-describedby') ? describedText(card) : '';
  assert.doesNotMatch(card.textContent + spoken, /assignee|unassigned/i);
  assert.equal(withClass(render('ticket:ROCK-110'), 'login')[0].textContent, 'Unassigned');
});

test('the dev cards use no group the board no longer builds', async () => {
  const devCases = await readFile(new URL('../web/dev/cards-cases.js', import.meta.url), 'utf8');
  assert.doesNotMatch(devCases, /group: 'linked'/);
});

test('every dev card that is not in the fixture says so in its note', async () => {
  const { cases } = await import('../web/dev/cards-cases.js');
  for (const { note, node } of cases) {
    if (!board.nodes.some((item) => item.id === node.id)) {
      assert.match(note, /not in the fixture/, node.id);
    }
  }
});

test('every reviewer is shown, with no count, however many there are', () => {
  const reviews = Array.from({ length: 7 }, (_, i) => ({ login: `dev${i}`, avatarUrl: null, verdict: 'commented', isBot: false }));
  const card = renderCard({ ...byId('pr:acme/rocket#101'), reviews });
  assert.equal(withClass(card, 'reviewer').length, 7);
  assert.equal(withClass(card, 'more').length, 0);
  assert.ok(withClass(card, 'reviewer-list')[0].textContent.includes('dev6: Commented'));
});

test('the repo shows without its owner, and the full name is on hover', () => {
  const repo = withClass(render('pr:acme/rocket#101'), 'repo')[0];
  assert.equal(repo.textContent, 'rocket');
  assert.equal(repo.title, 'acme/rocket');
  assert.equal(withClass(render('branch:acme/engine:feat/old-api'), 'repo')[0].textContent, 'engine');
});

test('the PR number and the ticket id are their own elements, so the CSS can keep them whole', () => {
  assert.equal(withClass(render('pr:acme/rocket#101'), 'keep')[0].textContent, '#101');
  assert.equal(withClass(render('ticket:ROCK-101'), 'keep')[0].textContent, 'ROCK-101');
});

test('reviewer names and verdicts are text in the list shown on hover and focus', () => {
  const lines = withClass(render('pr:acme/rocket#108'), 'reviewer-line').map((line) => line.textContent);
  assert.deepEqual(lines, ['alex: Changes requested', 'review-bot[bot]: Commented', 'sam: Commented']);
});

// The rules are read back as declarations, so a rule that only exists cannot pass.
function declarationsFor(selector) {
  const css = cardsCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const found = {};
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (!selectors.split(',').map((item) => item.trim()).includes(selector)) continue;
    for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon > 0) found[declaration.slice(0, colon).trim()] = declaration.slice(colon + 1).trim();
    }
  }
  return found;
}

test('the reviewer list is hidden until the card is focused by keyboard, then shown as flex; hovering the card shows nothing', () => {
  assert.equal(declarationsFor('.reviewer-list').display, 'none');
  assert.equal(declarationsFor('.card:focus-visible .reviewer-list').display, 'flex');
  assert.deepEqual(declarationsFor('.card:hover .reviewer-list'), {});
});

test('a tooltip is hidden, never takes the pointer, and shows only over its own icon', () => {
  assert.equal(declarationsFor('.tip').display, 'none');
  assert.equal(declarationsFor('.tip')['pointer-events'], 'none');
  for (const icon of ['.state', '.reviewer', '.comments']) assert.equal(declarationsFor(`${icon}:hover > .tip`).display, 'block', icon);
  assert.deepEqual(declarationsFor('.card:hover .tip'), {});
  assert.equal(declarationsFor('.tip')['font-family'], 'var(--font-text)');
});

test('a tip opens below its icon when it would leave the top of the window, and from the other corner at a side edge', () => {
  const win = { width: 1000, height: 800 };
  const inside = { left: 300, right: 500, top: 200, bottom: 260 };
  assert.deepEqual(tipPlacement(inside, 'left', win), { below: false, end: 'left' });
  assert.deepEqual(tipPlacement(inside, 'right', win), { below: false, end: 'right' });
  assert.deepEqual(tipPlacement({ ...inside, top: -4 }, 'left', win), { below: true, end: 'left' });
  assert.deepEqual(tipPlacement({ left: 700, right: 1020, top: 200, bottom: 260 }, 'left', win), { below: false, end: 'right' });
  assert.deepEqual(tipPlacement({ left: -20, right: 200, top: 200, bottom: 260 }, 'right', win), { below: false, end: 'left' });
});

test('reviewer and comment tips open from their right corner, so they stay on the card', () => {
  const opensRight = (item) => withClass(item, 'tip')[0].className.includes('tip-right');
  const card101 = render('pr:acme/rocket#101');
  assert.equal(opensRight(withClass(card101, 'comments')[0]), true, 'the comment tip opens right');
  assert.equal(opensRight(withClass(card101, 'state')[0]), false, 'the approved tip opens left, from its icon');
  for (const reviewer of withClass(render('pr:acme/rocket#108'), 'reviewer')) assert.equal(opensRight(reviewer), true);
});

test('a tip keeps its zoom-1 size on screen when the board is zoomed out, and grows with the board above zoom 1', () => {
  assert.equal(declarationsFor('.tip').transform, 'scale(calc(1 / min(var(--zoom, 1), 1)))');
  assert.equal(declarationsFor('.tip')['transform-origin'], 'left bottom');
  assert.equal(declarationsFor('.tip.tip-right')['transform-origin'], 'right bottom');
  assert.equal(declarationsFor('.tip.tip-below')['transform-origin'], 'left top');
  assert.equal(declarationsFor('.tip.tip-right.tip-below')['transform-origin'], 'right top');
  assert.equal(declarationsFor('.tip.tip-below').top, 'calc(100% + 6px)');
});

test('no tooltip shows while the board is being dragged', () => {
  assert.equal(declarationsFor('.canvas-root.dragging .tip').display, 'none');
});

test('a tooltip uses the look of the reviewers list', () => {
  const list = declarationsFor('.reviewer-list');
  const tip = declarationsFor('.tip');
  for (const property of ['border', 'border-radius', 'background', 'box-shadow', 'color']) assert.equal(tip[property], list[property], property);
});


test('long reviewer names wrap inside the list instead of overflowing it', () => {
  const line = declarationsFor('.reviewer-line');
  assert.notEqual(line['white-space'], 'nowrap');
  assert.equal(line['overflow-wrap'], 'anywhere');
});

test('reviewer avatars do not overlap: no negative margin, and the marks fit in the gap', () => {
  assert.equal(declarationsFor('.reviewer')['margin-left'], undefined);
  const gap = parseFloat(declarationsFor('.reviewers').gap);
  const overhang = -parseFloat(declarationsFor('.mark').right);
  assert.ok(gap > overhang, `gap ${gap} must be bigger than the mark's overhang ${overhang}`);
  assert.equal(parseFloat(declarationsFor('.mark').bottom), -overhang);
});

test('the PR number and the ticket id never shrink or clip; only the repo does', () => {
  const keep = declarationsFor('.keep');
  assert.equal(keep.flex, 'none');
  assert.equal(keep.overflow, undefined);
  const repo = declarationsFor('.repo');
  assert.equal(repo.overflow, 'hidden');
  assert.equal(repo['text-overflow'], 'ellipsis');
});

test('the author never shrinks while the row has room; it ends with an ellipsis only past the row beside the avatar', () => {
  const login = declarationsFor('.login');
  assert.notEqual(login['max-width'], '15ch');
  assert.equal(login['flex-shrink'] ?? (login.flex === 'none' ? '0' : undefined), '0');
  assert.equal(login['text-overflow'], 'ellipsis');
  assert.equal(login['max-width'], 'calc(100% - 26px)');
  assert.equal(declarationsFor('.card-meta')['flex-wrap'], 'wrap');
  const label = declarationsFor('.label');
  assert.equal(label['text-overflow'], 'ellipsis');
  assert.equal(label.overflow, 'hidden');
  assert.equal(label['min-width'], '0');
});

test('the description is visually hidden for sight only, never from assistive technology', () => {
  const srOnly = declarationsFor('.sr-only');
  assert.equal(srOnly.display, undefined);
  assert.equal(srOnly.visibility, undefined);
  assert.equal(srOnly.width, '1px');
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
    group: 'my-in-review', subgroup: 'Todo', extra: false, avatarUrl: 'javascript:alert(2)', identifier: 'ROCK-999',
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

test('every fixture card has a name; a description only when there is something to describe', () => {
  for (const node of board.nodes) {
    const card = renderCard(node);
    assert.equal(card.dataset.id, node.id);
    assert.ok(card.getAttribute('aria-label').length > 10, node.id);
    if (card.getAttribute('aria-describedby')) {
      assert.ok(describedText(card).length > 0, node.id);
    } else {
      assert.equal(withClass(card, 'sr-only').length, 0, node.id);
    }
  }
});

test('a card with nothing to describe has no empty description, but still says what it is and its state', () => {
  const card = render('ticket:ROCK-150');
  assert.equal(card.getAttribute('aria-describedby'), null);
  assert.equal(withClass(card, 'sr-only').length, 0);
  assert.equal(card.getAttribute('aria-label'), 'Ticket ROCK-150, Backfill the old exports. Backlog.');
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
