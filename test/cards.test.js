import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { conflictLines, initials, renderCard, safeUrl, TURNS } from '../web/cards.js';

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
const statusCss = await readFile(new URL('../web/css/status.css', import.meta.url), 'utf8');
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

// The state icons: one round icon per state, hidden from a screen reader. Its tooltip lines are carried in data-tip.
const tipLines = (item) => JSON.parse(item.getAttribute('data-tip') ?? '[]');
const tipText = (item) => tipLines(item).join('\n');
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
  alert: 'M6.457 1.047',
};

function assertDrawn(svg) {
  const name = svg.getAttribute('data-icon');
  const paths = findAll(svg, (node) => node.tagName === 'path').map((path) => path.getAttribute('d'));
  assert.ok(paths.length > 0, `${name} draws no path`);
  assert.ok(paths[0].startsWith(DRAWN_START[name]), `${name} draws "${paths[0].slice(0, 24)}", not its Octicon`);
}

test('every state and reviewer mark draws its own Octicon, not a blank', () => {
  const drawn = new Set();
  for (const id of ['pr:acme/rocket#101', 'pr:acme/rocket#102', 'pr:acme/rocket#103', 'pr:acme/rocket#108', 'pr:acme/rocket#121', 'branch:acme/rocket:feat/done-thing']) {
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

test('the state icons are hidden from a screen reader; their lines are carried in data-tip for the canvas', () => {
  const card = render('pr:acme/rocket#108');
  assert.equal(withClass(card, 'state').length, 1, '#108 is not approved: CI passing is its one state');
  for (const state of withClass(card, 'state')) assert.equal(state.getAttribute('aria-hidden'), 'true');
  assert.deepEqual(tipLines(withClass(card, 'state')[0]), ['CI passing', '4 passed']);
});

test('no card draws a tooltip of its own: the canvas shows the one tooltip for the whole board', () => {
  for (const node of board.nodes) {
    assert.equal(findAll(renderCard(node), (item) => item.className.split(/\s+/).includes('tip')).length, 0, node.id);
    assert.equal(findAll(renderCard(node), (item) => item.getAttribute('title') !== null && !item.className.split(/\s+/).includes('repo')).length, 0, node.id);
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

test('each reviewer carries a line with only that person: name, colon and verdict', () => {
  const lines = withClass(render('pr:acme/rocket#108'), 'reviewer').map((reviewer) => tipLines(reviewer));
  assert.deepEqual(lines, [['alex: Changes requested'], ['review-bot[bot]: Commented'], ['sam: Commented']]);
});

test('the comment count carries 1 comment or N comments', () => {
  const linesOf = (id) => tipLines(withClass(render(id), 'comments')[0]);
  assert.deepEqual(linesOf('pr:acme/rocket#101'), ['2 comments']);
  assert.deepEqual(linesOf('pr:acme/rocket#103'), ['1 comment']);
  assert.deepEqual(linesOf('pr:acme/engine#104'), ['0 comments']);
});

// The CI tooltip: the state, then the failed names, then the running names, then the passed and skipped counts.
// A list shows 5 names and then how many more there are, from the full count. Zero parts are left out.
const withCi = (id, ci, checks) => renderCard({ ...byId(id), ci, checks });
const ciLinesOf = (card) => {
  const state = withClass(card, 'state').find((item) => ['check', 'x', 'dot-fill'].includes(item.children[0].getAttribute('data-icon')));
  return tipLines(state);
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
  assert.deepEqual(tipLines(state).filter((line) => line.startsWith('Failed:')), ['Failed: <img src=x onerror="alert(1)">']);
  assert.equal(state.children.length, 1, 'the state holds its icon only, and the name never reaches it');
});

test('the CI tooltip works on a branch card too, and the spoken name does not change', () => {
  const checks = counted({ failed: ['lint'], failedCount: 1, passed: 4 });
  const branch = 'branch:acme/rocket:feat/done-thing';
  assert.deepEqual(ciLinesOf(withCi(branch, 'FAILURE', checks)), ['CI failing', 'Failed: lint', '4 passed']);
  assert.equal(withCi(branch, 'FAILURE', checks).getAttribute('aria-label'), withCi(branch, 'FAILURE', null).getAttribute('aria-label'));
  assert.equal(withCi('pr:acme/rocket#103', 'FAILURE', checks).getAttribute('aria-label'),
    withCi('pr:acme/rocket#103', 'FAILURE', null).getAttribute('aria-label'));
});

test('every tooltip line is plain text: a login is never read as markup', () => {
  const node = { ...byId('pr:acme/rocket#108'), reviews: [{ login: '<b>x</b>', avatarUrl: null, verdict: 'approved', isBot: false }] };
  const card = renderCard(node);
  assert.ok(!findAll(card, (item) => item.tagName === 'b').length);
  assert.deepEqual(tipLines(withClass(card, 'reviewer')[0]), ['<b>x</b>: Approved']);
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

// A ticket card with its estimate set to `estimate`, the rest as in the fixture.
const withEstimate = (id, estimate) => renderCard({ ...byId(id), estimate });
const pointsOf = (card) => withClass(card, 'points');

test('a ticket shows its points as a badge, last in its first row, with the words as its tooltip and in the name', () => {
  const card = withEstimate('ticket:ROCK-102', 8);
  const [badge] = pointsOf(card);
  assert.equal(badge.textContent, '8');
  assert.deepEqual(tipLines(badge), ['8 points']);
  assert.equal(badge.getAttribute('aria-hidden'), 'true');
  assert.equal(withClass(card, 'card-head')[0].children.at(-1), badge);
  assert.equal(card.getAttribute('aria-label'), 'Ticket ROCK-102, Show import progress. In Review. 8 points.');
});

test('the points words: 0 is shown, 1 is singular, 3 and 0.5 are plural, 13 is a number too', () => {
  const cases = [[0, '0', '0 points'], [1, '1', '1 point'], [3, '3', '3 points'], [0.5, '0.5', '0.5 points'], [13, '13', '13 points']];
  for (const [estimate, number, words] of cases) {
    const [badge] = pointsOf(withEstimate('ticket:ROCK-102', estimate));
    assert.equal(badge.textContent, number, String(estimate));
    assert.deepEqual(tipLines(badge), [words], String(estimate));
  }
});

test('the card name says the points once, for 0, 0.5, 1 and 3, and the description does not say them again', () => {
  for (const [estimate, words] of [[0, '0 points'], [0.5, '0.5 points'], [1, '1 point'], [3, '3 points']]) {
    const card = withEstimate('ticket:ROCK-102', estimate);
    assert.equal(card.getAttribute('aria-label'), `Ticket ROCK-102, Show import progress. In Review. ${words}.`, String(estimate));
    assert.doesNotMatch(describedText(card), /point/, String(estimate));
  }
});

test('no estimate gives no badge at all; so does a blocker from outside the cycle; the card is the same as before', () => {
  assert.equal(pointsOf(render('ticket:ROCK-110')).length, 0, 'null estimate');
  assert.equal(pointsOf(withEstimate('ticket:ROCK-110', undefined)).length, 0, 'missing estimate');
  assert.equal(pointsOf(render('ticket:ROCK-150')).length, 0, 'blocker outside the cycle');
  assert.equal(render('ticket:ROCK-110').getAttribute('aria-label'), 'Ticket ROCK-110, Clean up logging. Todo.');
});

test('PR and branch cards have no points badge', () => {
  for (const id of ['pr:acme/rocket#101', 'pr:acme/rocket#106', 'branch:acme/engine:feat/old-api']) {
    assert.equal(pointsOf(render(id)).length, 0, id);
  }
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

test('the one tooltip is hidden until the canvas opens it, never takes the pointer, and is styled like the reviewers list', () => {
  assert.equal(declarationsFor('.card-tip').display, 'none');
  assert.equal(declarationsFor('.card-tip.open').display, 'block');
  assert.equal(declarationsFor('.card-tip')['pointer-events'], 'none');
  assert.equal(declarationsFor('.card-tip')['font-family'], 'var(--font-text)');
  const list = declarationsFor('.reviewer-list');
  const tip = declarationsFor('.card-tip');
  for (const property of ['border', 'border-radius', 'background', 'box-shadow', 'color']) assert.equal(tip[property], list[property], property);
});

test('the tooltip is above the status pill, which sits beside the canvas, so it is fixed beside the root too', () => {
  const statusZ = Number(/\.board-chrome \{[^}]*z-index: (\d+)/.exec(statusCss)[1]); // the chrome is the fixed root of the pill and the switch
  assert.ok(Number(declarationsFor('.card-tip')['z-index']) > statusZ, 'z-index of the tooltip beats the status pill');
  assert.equal(declarationsFor('.card-tip').position, 'fixed', 'a root is its own stacking context; a tooltip beside it is not inside it');
});

test('the points badge sits at the right end of the first row and never wraps or shrinks', () => {
  const points = declarationsFor('.points');
  assert.equal(points['margin-left'], 'auto');
  assert.equal(points.flex, 'none');
  assert.equal(points['white-space'], 'nowrap');
});

test('a verdict mark sits on its own reviewer: the reviewer is its positioned box, not the card', () => {
  assert.equal(declarationsFor('.reviewer').position, 'relative');
  assert.equal(declarationsFor('.mark').position, 'absolute');
});

test('while a tooltip is open the reviewers list is hidden, and the list never takes the pointer', () => {
  assert.equal(declarationsFor('.canvas-root.tip-open .reviewer-list').display, 'none');
  assert.equal(declarationsFor('.reviewer-list')['pointer-events'], 'none');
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

test('a ticket with every label hidden, so no labels at all, has no labels row and no Labels text', () => {
  const card = renderCard({ ...byId('ticket:ROCK-101'), labels: [] });
  assert.equal(withClass(card, 'labels').length, 0);
  assert.ok(!describedText(card).includes('Labels:'), describedText(card));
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

// The merge conflict tooltip, as lines. A PR's files come from GitHub's compare, so the lines are checked as text.
const conflict = (paths, count = paths.length) => ({ base: 'main', files: paths, count });
const pathsIn = (folder, n, file = 'x.js') => Array.from({ length: n }, (_, i) => `${folder}/${file.replace('x', `x${i}`)}`);

test('the conflict tooltip names the branch first, and with no file list it says only that', () => {
  assert.deepEqual(conflictLines({ base: 'main', files: null, count: null }), ['Conflicts with main']);
  assert.deepEqual(conflictLines({ base: 'release/2', files: [], count: 0 }), ['Conflicts with release/2']);
});

test('1 and 5 files are each listed by path under "In:"', () => {
  assert.deepEqual(conflictLines(conflict(['a.js'])), ['Conflicts with main', 'In:', 'a.js']);
  const five = ['src/a.js', 'src/b.js', 'docs/c.md', 'x.json', 'y.ts'];
  assert.deepEqual(conflictLines(conflict(five)), ['Conflicts with main', 'In:', ...five]);
});

test('6 files in one folder give the count and one line for that folder', () => {
  assert.deepEqual(conflictLines(conflict(pathsIn('src/api', 6))), ['Conflicts with main', '6 files:', 'src/api: 6 files']);
});

test('more than 5 files in 3 folders give one line per folder, biggest first, ties by name', () => {
  const paths = [...pathsIn('web', 2), ...pathsIn('src/api', 8), ...pathsIn('docs', 2)].reverse();
  assert.deepEqual(conflictLines(conflict(paths)), [
    'Conflicts with main', '12 files:', 'src/api: 8 files', 'docs: 2 files', 'web: 2 files',
  ]);
});

test('4 folders that all sit in one top-level folder: the top-level folder is shown instead', () => {
  const paths = ['src/a/x.js', 'src/a/y.js', 'src/b/x.js', 'src/c/x.js', 'src/d/x.js', 'src/d/y.js'];
  assert.deepEqual(conflictLines(conflict(paths)), ['Conflicts with main', '6 files:', 'src: 6 files']);
});

test('more folders than 3 at both levels give only the count of files and folders', () => {
  const sizes = [5, 4, 3, 3, 2, 2, 2, 1, 1];
  const paths = sizes.flatMap((n, i) => pathsIn(`t${i}/d${i}`, n));
  assert.equal(paths.length, 23);
  assert.deepEqual(conflictLines(conflict(paths)), ['Conflicts with main', '23 files in 9 folders']);
});

test('files in the root are counted under (root)', () => {
  const paths = ['README.md', 'LICENSE', 'src/a.js', 'src/b.js', 'src/c.js', 'src/d.js'];
  assert.deepEqual(conflictLines(conflict(paths)), ['Conflicts with main', '6 files:', 'src: 4 files', '(root): 2 files']);
});

test('a long path keeps its first folder and its whole file name, and shows the middle as an ellipsis', () => {
  const long = 'packages/alpha/src/components/forms/deep/nested/folder/WidgetSettingsPanel.tsx';
  const [, , line] = conflictLines(conflict([long]));
  assert.equal(line, 'packages/…/forms/deep/nested/folder/WidgetSettingsPanel.tsx');
  assert.ok(line.length <= 60);
});

test('a file name too long to fit is kept whole, and a short path is not changed', () => {
  const name = `${'N'.repeat(80)}.js`;
  const [, , long] = conflictLines(conflict([`a/${name}`]));
  assert.equal(long, `…/${name}`);
  assert.deepEqual(conflictLines(conflict(['docs/setup.md'])).slice(2), ['docs/setup.md']);
});

test('markup-like names are plain text in the lines, never read as markup', () => {
  const evil = ['<img src=x onerror=alert(1)>.js', 'a/"><script>x</script>.md'];
  assert.deepEqual(conflictLines(conflict(evil)), ['Conflicts with main', 'In:', ...evil]);
});

test('a list cut at 1000 files gives the count alone, since the folders of the rest are not known', () => {
  const thousand = pathsIn('src', 1000);
  assert.deepEqual(conflictLines({ base: 'main', files: thousand, count: 1200 }), ['Conflicts with main', '1200 files']);
});

test('a list of 1000 files or fewer still gets its folder lines, however big', () => {
  const thousand = pathsIn('src', 1000);
  assert.deepEqual(conflictLines({ base: 'main', files: thousand, count: 1000 }), ['Conflicts with main', '1000 files:', 'src: 1000 files']);
});

test('a PR that conflicts shows an alert icon in the failing red, with its tooltip, and its spoken name says so', () => {
  const card = render('pr:acme/rocket#121');
  assert.deepEqual(statesOf(card).find(([icon]) => icon === 'alert'), [
    'alert', 'Conflicts with main\nIn:\ndocs/setup.md\nsrc/api/client.js',
  ]);
  assert.equal(withClass(card, 'state--conflict').length, 1);
  assert.match(card.getAttribute('aria-label'), / CI passing\. Merge conflict\.$/);
});

test('a PR with no conflicts, or none worked out, shows no conflict icon and its name says nothing of it', () => {
  for (const conflicts of [null, undefined]) {
    const node = { ...byId('pr:acme/rocket#121'), conflicts };
    const card = renderCard(node);
    assert.ok(!statesOf(card).some(([icon]) => icon === 'alert'));
    assert.doesNotMatch(card.getAttribute('aria-label'), /conflict/i);
  }
});

test('the conflict state uses the failing-CI red, so it reads as a problem', () => {
  assert.match(cardsCss, /\.state--conflict \{ background: var\(--ci-fail-bg\); color: var\(--ci-fail-ink\); \}/);
});
