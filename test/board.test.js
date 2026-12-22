import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { buildBoard } from '../src/model/board.js';

const load = async (name) => JSON.parse(await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

const github = await load('github');
const linear = await load('linear');
const board = await load('board');
const boardNoLinear = await load('board-linear-error');
const boardStale = await load('board-stale-linear');
const NOW = board.builtAt;

test('the two snapshots build exactly board.json', () => {
  const built = buildBoard({ github, linear, errors: { github: null, linear: null }, now: NOW });
  assert.deepEqual(built, board);
});

test('with no Linear snapshot the board keeps the GitHub nodes, drops the tickets and says why', () => {
  const errors = { github: null, linear: boardNoLinear.sources.linear.error };
  assert.deepEqual(buildBoard({ github, linear: null, errors, now: NOW }), boardNoLinear);
});

test('with a stale Linear snapshot the board keeps the old data and shows the error', () => {
  const errors = { github: null, linear: boardStale.sources.linear.error };
  assert.deepEqual(buildBoard({ github, linear, errors, now: NOW }), boardStale);
});

test('a blocker outside the cycle is built from its relation, with the null fields', () => {
  const changed = JSON.parse(JSON.stringify(linear));
  const blocker = {
    id: 'lin_999',
    identifier: 'ROCK-999',
    title: 'Out of cycle',
    url: 'https://linear.app/acme/issue/ROCK-999',
    state: { name: 'Todo', type: 'unstarted' },
  };
  changed.data.issues.nodes.find((i) => i.identifier === 'ROCK-101')
    .inverseRelations.nodes.push({ type: 'blocks', issue: blocker });
  const built = buildBoard({ github, linear: changed, errors: { github: null, linear: null }, now: NOW });
  assert.deepEqual(built.nodes.find((n) => n.id === 'ticket:ROCK-999'), {
    id: 'ticket:ROCK-999',
    kind: 'ticket',
    title: 'Out of cycle',
    url: 'https://linear.app/acme/issue/ROCK-999',
    group: null,
    subgroup: null,
    extra: true,
    avatarUrl: null,
    identifier: 'ROCK-999',
    status: 'Todo',
    statusType: 'unstarted',
    assignee: null,
    mine: false,
    priority: null,
    labels: [],
    description: null,
  });
  assert.ok(built.links.some((l) => l.kind === 'blocked-by' && l.source === 'ticket:ROCK-101'
    && l.target === 'ticket:ROCK-999' && l.resolved === false));
});

test('a branch name with # is encoded in its compare URL, and its slashes are kept', () => {
  const changed = JSON.parse(JSON.stringify(github));
  for (const pr of changed.prs) {
    if (pr.number === 122 && pr.repository.nameWithOwner === 'acme/rocket') pr.baseRefName = 'feat/issue#42';
  }
  for (const b of changed.branches) {
    if (b.name === 'feat/old-api' && b.repository.nameWithOwner === 'acme/rocket') b.name = 'feat/issue#42';
  }
  const built = buildBoard({ github: changed, linear, errors: { github: null, linear: null }, now: NOW });
  const node = built.nodes.find((n) => n.id === 'branch:acme/rocket:feat/issue#42');
  assert.equal(node.url, 'https://github.com/acme/rocket/compare/main...feat/issue%2342');
});

test('a duplicate blocker counts as finished, so it is not shown; a backlog blocker is shown and unresolved', () => {
  const changed = JSON.parse(JSON.stringify(linear));
  const blocker = (identifier, type) => ({
    type: 'blocks',
    issue: { id: identifier, identifier, title: identifier, url: `https://linear.app/acme/issue/${identifier}`, state: { name: type, type } },
  });
  changed.data.issues.nodes.find((i) => i.identifier === 'ROCK-101').inverseRelations.nodes.push(
    blocker('ROCK-901', 'duplicate'),
    blocker('ROCK-902', 'backlog'),
  );
  const built = buildBoard({ github, linear: changed, errors: { github: null, linear: null }, now: NOW });
  assert.equal(built.nodes.some((n) => n.id === 'ticket:ROCK-901'), false);
  assert.equal(built.links.some((l) => l.target === 'ticket:ROCK-901'), false);
  const backlog = built.links.find((l) => l.kind === 'blocked-by' && l.source === 'ticket:ROCK-101' && l.target === 'ticket:ROCK-902');
  assert.equal(backlog.resolved, false);
});

test('a branch whose head commit has no name or login is authored by unknown', () => {
  const changed = JSON.parse(JSON.stringify(github));
  for (const b of changed.branches) {
    if (b.name === 'feat/old-api' && b.repository.nameWithOwner === 'acme/rocket') {
      b.headCommit.author = { name: null, login: null, avatarUrl: null };
    }
  }
  const built = buildBoard({ github: changed, linear, errors: { github: null, linear: null }, now: NOW });
  assert.equal(built.nodes.find((n) => n.id === 'branch:acme/rocket:feat/old-api').author, 'unknown');
});

test('with no GitHub snapshot the board is tickets only, and says why', () => {
  const built = buildBoard({ github: null, linear, errors: { github: 'GitHub did not answer', linear: null }, now: NOW });
  assert.equal(built.sources.github.fetchedAt, null);
  assert.equal(built.sources.github.error, 'GitHub did not answer');
  assert.ok(built.nodes.length > 0);
  assert.ok(built.nodes.every((n) => n.kind === 'ticket'));
  assert.deepEqual(built.links.filter((l) => l.kind === 'ticket-pr'), []);
});
