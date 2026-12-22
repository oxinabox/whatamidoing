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

test('a notice with no data shows on the source line, with no tickets and no error', () => {
  const noCycle = { fetchedAt: '2026-12-22T09:10:00.000Z', source: 'linear-api', notice: 'Linear has no active cycle right now.' };
  const built = buildBoard({ github, linear: noCycle, errors: { github: null, linear: null }, now: NOW });
  const withoutTickets = buildBoard({ github, linear: null, errors: { github: null, linear: null }, now: NOW });
  assert.deepEqual(built.sources.linear, { fetchedAt: noCycle.fetchedAt, error: null, notice: noCycle.notice });
  assert.deepEqual(built.nodes, withoutTickets.nodes);
  assert.deepEqual(built.links, withoutTickets.links);
});

test('a snapshot with no data and an error shows its time and the error, with no notice', () => {
  const kept = { fetchedAt: '2026-12-22T09:10:00.000Z', source: 'linear-api' };
  const built = buildBoard({ github, linear: kept, errors: { github: null, linear: 'Linear could not be reached' }, now: NOW });
  assert.deepEqual(built.sources.linear, { fetchedAt: kept.fetchedAt, error: 'Linear could not be reached' });
});

test('with a stale Linear snapshot the board keeps the old data and shows the error', () => {
  const errors = { github: null, linear: boardStale.sources.linear.error };
  assert.deepEqual(buildBoard({ github, linear, errors, now: NOW }), boardStale);
});

test('a blocker outside the cycle has no assignee field at all, so nobody is named and null still means nobody', () => {
  const built = buildBoard({ github, linear, errors: { github: null, linear: null }, now: NOW });
  const blocker = built.nodes.find((n) => n.id === 'ticket:ROCK-150');
  assert.equal('assignee' in blocker, false);
  assert.equal(built.nodes.find((n) => n.id === 'ticket:ROCK-110').assignee, null);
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

const buildChanged = (edit) => {
  const changed = JSON.parse(JSON.stringify(linear));
  edit(changed.data.issues.nodes);
  return buildBoard({ github, linear: changed, errors: { github: null, linear: null }, now: NOW });
};
const issueOf = (nodes, identifier) => nodes.find((i) => i.identifier === identifier);

test("somebody else's ticket named In Review but completed is not shown, and has no link", () => {
  const built = buildChanged((nodes) => {
    issueOf(nodes, 'ROCK-120').state = { name: 'In Review', type: 'completed' };
  });
  assert.equal(built.nodes.some((n) => n.id === 'ticket:ROCK-120'), false);
  assert.equal(built.links.some((l) => l.source === 'ticket:ROCK-120'), false);
});

test('a canceled blocker outside the cycle is not shown, and has no link', () => {
  const built = buildChanged((nodes) => {
    issueOf(nodes, 'ROCK-101').inverseRelations.nodes.push({
      type: 'blocks',
      issue: { id: 'lin_903', identifier: 'ROCK-903', title: 'Dropped idea', url: 'https://linear.app/acme/issue/ROCK-903', state: { name: 'Canceled', type: 'canceled' } },
    });
  });
  assert.equal(built.nodes.some((n) => n.id === 'ticket:ROCK-903'), false);
  assert.equal(built.links.some((l) => l.target === 'ticket:ROCK-903'), false);
});

test("somebody else's blocker finished in the cycle is not shown, even when its relation says unfinished", () => {
  const built = buildChanged((nodes) => {
    issueOf(nodes, 'ROCK-110').inverseRelations.nodes[0].issue.state = { name: 'In Progress', type: 'started' };
  });
  assert.equal(built.nodes.some((n) => n.id === 'ticket:ROCK-131'), false);
  assert.equal(built.links.some((l) => l.target === 'ticket:ROCK-131'), false);
});

test("the viewer's own finished blocker keeps resolved true, even when its relation says unfinished", () => {
  const built = buildChanged((nodes) => {
    issueOf(nodes, 'ROCK-101').inverseRelations.nodes.find((r) => r.issue.identifier === 'ROCK-133').issue.state = { name: 'In Progress', type: 'started' };
  });
  assert.equal(built.nodes.find((n) => n.id === 'ticket:ROCK-133').group, 'my-tasks');
  assert.equal(built.links.find((l) => l.id === 'blocked-by:ticket:ROCK-101->ticket:ROCK-133').resolved, true);
});

// ROCK-103 and ROCK-110 both name the outside blocker ROCK-150, with the given states. reversed flips the page order.
const twoBlockers = (firstState, secondState, reversed) => buildChanged((nodes) => {
  issueOf(nodes, 'ROCK-103').inverseRelations.nodes.find((r) => r.issue.identifier === 'ROCK-150').issue.state = firstState;
  issueOf(nodes, 'ROCK-110').inverseRelations.nodes.push({
    type: 'blocks',
    issue: { id: 'lin_150', identifier: 'ROCK-150', title: 'Backfill the old exports', url: 'https://linear.app/acme/issue/ROCK-150', state: secondState },
  });
  if (reversed) nodes.reverse();
});

test('two tickets name one outside blocker, one backlog and one completed: it is not shown and has no links, in either order', () => {
  const backlog = { name: 'Backlog', type: 'backlog' };
  const done = { name: 'Done', type: 'completed' };
  for (const reversed of [false, true]) {
    for (const [a, b] of [[backlog, done], [done, backlog]]) {
      const built = twoBlockers(a, b, reversed);
      assert.equal(built.nodes.some((n) => n.id === 'ticket:ROCK-150'), false);
      assert.equal(built.links.some((l) => l.target === 'ticket:ROCK-150'), false);
    }
  }
});

test('two tickets name one unfinished outside blocker with different states: one card, and both links unresolved, in either order', () => {
  const backlog = { name: 'Backlog', type: 'backlog' };
  const todo = { name: 'Todo', type: 'unstarted' };
  for (const reversed of [false, true]) {
    for (const [a, b] of [[backlog, todo], [todo, backlog]]) {
      const built = twoBlockers(a, b, reversed);
      assert.equal(built.nodes.filter((n) => n.id === 'ticket:ROCK-150').length, 1);
      const links = built.links.filter((l) => l.target === 'ticket:ROCK-150');
      assert.deepEqual(links.map((l) => [l.source, l.resolved]), [['ticket:ROCK-103', false], ['ticket:ROCK-110', false]]);
    }
  }
});

test("a finished relation from a hidden ticket still settles the blocker: ROCK-111 (someone else's) says ROCK-150 is completed, so it is not shown, in either order", () => {
  for (const reversed of [false, true]) {
    const built = buildChanged((nodes) => {
      issueOf(nodes, 'ROCK-111').inverseRelations.nodes.push({
        type: 'blocks',
        issue: { id: 'lin_150', identifier: 'ROCK-150', title: 'Backfill the old exports', url: 'https://linear.app/acme/issue/ROCK-150', state: { name: 'Done', type: 'completed' } },
      });
      issueOf(nodes, 'ROCK-103').inverseRelations.nodes.find((r) => r.issue.identifier === 'ROCK-150').issue.state = { name: 'Backlog', type: 'backlog' };
      if (reversed) nodes.reverse();
    });
    assert.equal(built.nodes.some((n) => n.id === 'ticket:ROCK-150'), false);
    assert.equal(built.links.some((l) => l.target === 'ticket:ROCK-150'), false);
  }
});

test('with no GitHub snapshot the board is tickets only, and says why', () => {
  const built = buildBoard({ github: null, linear, errors: { github: 'GitHub did not answer', linear: null }, now: NOW });
  assert.equal(built.sources.github.fetchedAt, null);
  assert.equal(built.sources.github.error, 'GitHub did not answer');
  assert.ok(built.nodes.length > 0);
  assert.ok(built.nodes.every((n) => n.kind === 'ticket'));
  assert.deepEqual(built.links.filter((l) => l.kind === 'ticket-pr'), []);
});
