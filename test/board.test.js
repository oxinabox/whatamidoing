import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { buildBoard as buildBoardViews } from '../src/model/board.js';

const load = async (name) => JSON.parse(await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

const github = await load('github');
const linear = await load('linear');
const board = await load('board');
const boardNoLinear = await load('board-linear-error');
const boardStale = await load('board-stale-linear');
const NOW = board.builtAt;

// The me view in the shape the board had before the team view. The fixtures keep that shape, so the me view is checked
// against the old fixture's content, unchanged.
const buildBoard = (args) => {
  const { views, ...rest } = buildBoardViews(args);
  return { ...rest, ...views.me };
};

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

test("a ticket's estimate goes through to its node in both views: a number, 0, or null when Linear has none", () => {
  const built = buildBoardViews({ github, linear, errors: { github: null, linear: null }, now: NOW });
  for (const view of ['me', 'team']) {
    assert.equal(nodeNamed(built.views[view], 'ticket:ROCK-102').estimate, 8, view);
    assert.equal(nodeNamed(built.views[view], 'ticket:ROCK-133').estimate, 0, view);
    assert.equal(nodeNamed(built.views[view], 'ticket:ROCK-110').estimate, null, view);
  }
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
  assert.equal(built.nodes.find((n) => n.id === 'ticket:ROCK-133').group, 'my-done');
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
});

// Small snapshots written out in each test. The viewer is me-user, and Me in Linear.
const T0 = '2026-12-22T09:00:00.000Z';
const ME = { id: 'usr_me', name: 'Me', avatarUrl: null };
const SAM = { id: 'usr_sam', name: 'Sam', avatarUrl: null };
const REPO = { name: 'rocket', nameWithOwner: 'acme/rocket', defaultBranchRef: { name: 'main' } };
const STARTED = { name: 'In Progress', type: 'started' };
const DONE = { name: 'Done', type: 'completed' };
const BACKLOG = { name: 'Backlog', type: 'backlog' };

const pr = (number, fields = {}) => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/acme/rocket/pull/${number}`,
  isCrossRepository: false,
  bodyText: '',
  isDraft: false,
  createdAt: T0,
  updatedAt: T0,
  additions: 1,
  deletions: 1,
  baseRefName: 'main',
  headRefName: `branch-${number}`,
  author: { __typename: 'User', login: 'alex', avatarUrl: null },
  comments: { totalCount: 0 },
  commentAuthors: [],
  labels: { nodes: [] },
  repository: REPO,
  ci: 'SUCCESS',
  autoMerge: false,
  timelineItems: { nodes: [] },
  pushes: [],
  stack: null,
  ...fields,
});
const mine = { author: { __typename: 'User', login: 'me-user', avatarUrl: null } };

const issue = (identifier, fields = {}) => ({
  id: `lin_${identifier}`,
  identifier,
  title: identifier,
  url: `https://linear.app/acme/issue/${identifier}`,
  description: null,
  priority: 2,
  priorityLabel: 'High',
  estimate: null,
  dueDate: null,
  updatedAt: T0,
  state: { name: 'Todo', type: 'unstarted' },
  assignee: null,
  labels: { nodes: [] },
  project: null,
  relations: { nodes: [] },
  inverseRelations: { nodes: [] },
  attachments: { nodes: [] },
  ...fields,
});
const attachedTo = (...numbers) => numbers.map((n) => ({
  sourceType: 'github',
  title: `PR ${n}`,
  url: `https://github.com/acme/rocket/pull/${n}`,
}));
// `identifier` blocks the ticket that the relation is on.
const blockedBy = (identifier, state) => ({
  type: 'blocks',
  issue: { id: `lin_${identifier}`, identifier, title: identifier, url: `https://linear.app/acme/issue/${identifier}`, state },
});

const boardOf = ({ prs = [], branches = [], issues = [] }) => buildBoard({
  github: { fetchedAt: T0, viewer: { login: 'me-user' }, prs, branches },
  linear: {
    fetchedAt: T0,
    source: 'test',
    data: {
      viewer: { id: 'usr_me', name: 'Me' },
      cycle: { id: 'cyc', name: 'Cycle', number: 1, startsAt: T0, endsAt: T0 },
      issues: { nodes: issues },
    },
  },
  errors: { github: null, linear: null },
  now: NOW,
});
const nodeNamed = (built, id) => built.nodes.find((n) => n.id === id);
const linkOf = (built, kind, source, target) => built.links.find((l) => l.kind === kind && l.source === source && l.target === target);

test('the board has the six groups, in order', () => {
  assert.deepEqual(boardOf({}).groups.map((g) => g.id), [
    'my-in-progress', 'my-in-review', 'could-review', 'could-pick-up', 'my-other-prs', 'my-done',
  ]);
});

const bundleNamed = (built, id) => built.bundles.find((b) => b.id === id);

test('a chain of tickets and PRs is one bundle, and all of it shares its group and subgroup', () => {
  const built = boardOf({
    prs: [pr(1, mine), pr(2, mine), pr(3, mine)],
    issues: [
      issue('ROCK-2', { assignee: ME, state: STARTED, attachments: { nodes: attachedTo(2, 3) } }),
      issue('ROCK-1', { assignee: ME, state: STARTED, attachments: { nodes: attachedTo(1, 2) } }),
    ],
  });
  assert.deepEqual(bundleNamed(built, 'ticket:ROCK-1'), {
    id: 'ticket:ROCK-1',
    tickets: ['ticket:ROCK-1', 'ticket:ROCK-2'],
    prs: ['pr:acme/rocket#1', 'pr:acme/rocket#2', 'pr:acme/rocket#3'],
  });
  for (const id of ['ticket:ROCK-1', 'ticket:ROCK-2', 'pr:acme/rocket#1', 'pr:acme/rocket#2', 'pr:acme/rocket#3']) {
    const node = nodeNamed(built, id);
    assert.equal(node.group, 'my-in-review', id);
    assert.equal(node.subgroup, 'Needs first review', id);
    assert.equal(node.extra, false, id);
  }
});

test('a PR sits by the average position of its tickets, so one shared between two tickets goes between them', () => {
  const built = boardOf({
    prs: [pr(1, mine), pr(2, mine), pr(3, mine)],
    issues: [
      issue('ROCK-2', { assignee: ME, state: STARTED, attachments: { nodes: attachedTo(2, 3) } }),
      issue('ROCK-1', { assignee: ME, state: STARTED, attachments: { nodes: attachedTo(1, 3) } }),
    ],
  });
  assert.deepEqual(bundleNamed(built, 'ticket:ROCK-1'), {
    id: 'ticket:ROCK-1',
    tickets: ['ticket:ROCK-1', 'ticket:ROCK-2'],
    prs: ['pr:acme/rocket#1', 'pr:acme/rocket#3', 'pr:acme/rocket#2'],
  });
});

test('a PR with no ticket is a bundle of one, in its repo subgroup', () => {
  const built = boardOf({ prs: [pr(5, mine)] });
  assert.deepEqual(bundleNamed(built, 'pr:acme/rocket#5'), { id: 'pr:acme/rocket#5', tickets: [], prs: ['pr:acme/rocket#5'] });
  const node = nodeNamed(built, 'pr:acme/rocket#5');
  assert.equal(node.group, 'my-other-prs');
  assert.equal(node.subgroup, 'acme/rocket');
});

test("a bundle that is neither grouped nor context is not on the board: someone else's started ticket", () => {
  const built = boardOf({ issues: [issue('ROCK-9', { assignee: SAM, state: STARTED })] });
  assert.deepEqual(built.nodes, []);
  assert.deepEqual(built.links, []);
});

test('an unfinished blocker of a grouped ticket shows as context, one step only, and brings no further blockers', () => {
  const built = boardOf({
    issues: [
      issue('ROCK-1', {
        assignee: ME,
        state: STARTED,
        inverseRelations: { nodes: [blockedBy('ROCK-2', STARTED), blockedBy('ROCK-9', BACKLOG)] },
      }),
      issue('ROCK-2', { assignee: SAM, state: STARTED, inverseRelations: { nodes: [blockedBy('ROCK-3', STARTED)] } }),
      issue('ROCK-3', { assignee: SAM, state: STARTED }),
    ],
  });
  assert.equal(nodeNamed(built, 'ticket:ROCK-1').group, 'my-in-progress');
  assert.equal(nodeNamed(built, 'ticket:ROCK-2').extra, true);
  assert.equal(nodeNamed(built, 'ticket:ROCK-2').group, null);
  assert.equal(nodeNamed(built, 'ticket:ROCK-9').extra, true);
  assert.equal(nodeNamed(built, 'ticket:ROCK-3'), undefined);
  assert.equal(linkOf(built, 'blocked-by', 'ticket:ROCK-1', 'ticket:ROCK-2').resolved, false);
  assert.equal(linkOf(built, 'blocked-by', 'ticket:ROCK-1', 'ticket:ROCK-9').resolved, false);
  assert.deepEqual(bundleNamed(built, 'ticket:ROCK-9'), { id: 'ticket:ROCK-9', tickets: ['ticket:ROCK-9'], prs: [] });
  assert.equal(bundleNamed(built, 'ticket:ROCK-3'), undefined);
});

test('a context ticket brings its whole bundle along', () => {
  const built = boardOf({
    prs: [pr(7)],
    issues: [
      issue('ROCK-1', { assignee: ME, state: STARTED, inverseRelations: { nodes: [blockedBy('ROCK-2', STARTED)] } }),
      issue('ROCK-2', { assignee: SAM, state: STARTED, attachments: { nodes: attachedTo(7) } }),
    ],
  });
  assert.deepEqual(bundleNamed(built, 'ticket:ROCK-2'), {
    id: 'ticket:ROCK-2',
    tickets: ['ticket:ROCK-2'],
    prs: ['pr:acme/rocket#7'],
  });
  for (const id of ['ticket:ROCK-2', 'pr:acme/rocket#7']) {
    assert.equal(nodeNamed(built, id).extra, true, id);
    assert.equal(nodeNamed(built, id).group, null, id);
  }
});

test('an unfinished ticket of this cycle blocked by a grouped ticket is context, whoever it belongs to', () => {
  const built = boardOf({
    issues: [
      issue('ROCK-1', { assignee: ME, state: STARTED }),
      issue('ROCK-4', { assignee: SAM, state: STARTED, inverseRelations: { nodes: [blockedBy('ROCK-1', STARTED)] } }),
    ],
  });
  assert.equal(nodeNamed(built, 'ticket:ROCK-4').extra, true);
  assert.equal(linkOf(built, 'blocked-by', 'ticket:ROCK-4', 'ticket:ROCK-1').resolved, false);
});

test("a finished blocker that is mine is shown and resolved; someone else's finished blocker is not shown", () => {
  const built = boardOf({
    issues: [
      issue('ROCK-1', {
        assignee: ME,
        state: STARTED,
        inverseRelations: { nodes: [blockedBy('ROCK-5', DONE), blockedBy('ROCK-6', DONE)] },
      }),
      issue('ROCK-5', { assignee: ME, state: DONE }),
      issue('ROCK-6', { assignee: SAM, state: DONE }),
    ],
  });
  assert.equal(nodeNamed(built, 'ticket:ROCK-5').group, 'my-done');
  assert.equal(linkOf(built, 'blocked-by', 'ticket:ROCK-1', 'ticket:ROCK-5').resolved, true);
  assert.equal(nodeNamed(built, 'ticket:ROCK-6'), undefined);
  assert.equal(linkOf(built, 'blocked-by', 'ticket:ROCK-1', 'ticket:ROCK-6'), undefined);
});

test('a PR and a branch node carry their checks as they are', () => {
  const checks = { passed: 3, skipped: 1, failed: ['lint'], failedCount: 1, running: [], runningCount: 0 };
  const branch = { repository: REPO, name: 'feat/x', headCommit: { message: 'm', author: { name: 'Ann', login: null, avatarUrl: null }, committedDate: T0 }, ci: 'FAILURE', checks, mergedPr: null };
  const built = boardOf({ prs: [pr(12, { ...mine, ci: 'FAILURE', checks, baseRefName: 'feat/x' })], branches: [branch] });
  assert.deepEqual(nodeNamed(built, 'pr:acme/rocket#12').checks, checks);
  assert.deepEqual(nodeNamed(built, 'branch:acme/rocket:feat/x').checks, checks);
});

test('a snapshot saved before checks existed still builds, and its nodes have checks null', () => {
  const branch = { repository: REPO, name: 'feat/old', headCommit: { message: 'm', author: { name: 'Ann', login: null, avatarUrl: null }, committedDate: T0 }, ci: 'SUCCESS', mergedPr: null };
  const built = boardOf({ prs: [pr(13, { ...mine, baseRefName: 'feat/old' })], branches: [branch] });
  assert.equal(nodeNamed(built, 'pr:acme/rocket#13').checks, null);
  assert.equal(nodeNamed(built, 'branch:acme/rocket:feat/old').checks, null);
});

test('a PR node carries its auto-merge flag, on or off', () => {
  const built = boardOf({ prs: [pr(10, { ...mine, autoMerge: true }), pr(11, mine)] });
  assert.equal(nodeNamed(built, 'pr:acme/rocket#10').autoMerge, true);
  assert.equal(nodeNamed(built, 'pr:acme/rocket#11').autoMerge, false);
});

test('a stack from a grouped PR is context: the PR under it, and the branch under that', () => {
  const branch = {
    name: 'feat/base',
    repository: REPO,
    headCommit: { message: '', author: { name: 'Alex', login: 'alex', avatarUrl: null }, committedDate: T0 },
    ci: null,
    mergedPr: null,
  };
  const built = boardOf({
    prs: [pr(10, { ...mine, baseRefName: 'branch-11' }), pr(11, { baseRefName: 'feat/base' })],
    branches: [branch],
  });
  assert.equal(nodeNamed(built, 'pr:acme/rocket#10').group, 'my-other-prs');
  assert.equal(nodeNamed(built, 'pr:acme/rocket#11').extra, true);
  assert.equal(nodeNamed(built, 'branch:acme/rocket:feat/base').extra, true);
  assert.deepEqual(bundleNamed(built, 'branch:acme/rocket:feat/base'), {
    id: 'branch:acme/rocket:feat/base',
    tickets: [],
    prs: ['branch:acme/rocket:feat/base'],
  });
  assert.ok(linkOf(built, 'stack', 'pr:acme/rocket#10', 'pr:acme/rocket#11'));
  assert.ok(linkOf(built, 'stack', 'pr:acme/rocket#11', 'branch:acme/rocket:feat/base'));
});

test('a stack context PR does not bring in the blockers of its tickets: ROCK-9 is not shown', () => {
  const built = boardOf({
    prs: [pr(10, { ...mine, baseRefName: 'branch-11' }), pr(11)],
    issues: [
      issue('ROCK-8', { assignee: SAM, state: STARTED, attachments: { nodes: attachedTo(11) }, inverseRelations: { nodes: [blockedBy('ROCK-9', STARTED)] } }),
    ],
  });
  assert.equal(nodeNamed(built, 'pr:acme/rocket#11').extra, true);
  assert.equal(nodeNamed(built, 'ticket:ROCK-8').extra, true);
  assert.equal(nodeNamed(built, 'ticket:ROCK-9'), undefined);
});

test('a blocked context ticket does not bring in the tickets it blocks: ROCK-5 is not shown', () => {
  const built = boardOf({
    issues: [
      issue('ROCK-1', { assignee: ME, state: STARTED }),
      issue('ROCK-4', { assignee: SAM, state: STARTED, inverseRelations: { nodes: [blockedBy('ROCK-1', STARTED)] } }),
      issue('ROCK-5', { assignee: SAM, state: STARTED, inverseRelations: { nodes: [blockedBy('ROCK-4', STARTED)] } }),
    ],
  });
  assert.equal(nodeNamed(built, 'ticket:ROCK-4').extra, true);
  assert.equal(nodeNamed(built, 'ticket:ROCK-5'), undefined);
});

test('a context ticket does not bring in the stack of its PR: PR 8 is not shown', () => {
  const built = boardOf({
    prs: [pr(7, { baseRefName: 'branch-8' }), pr(8)],
    issues: [
      issue('ROCK-1', { assignee: ME, state: STARTED, inverseRelations: { nodes: [blockedBy('ROCK-2', STARTED)] } }),
      issue('ROCK-2', { assignee: SAM, state: STARTED, attachments: { nodes: attachedTo(7) } }),
    ],
  });
  assert.equal(nodeNamed(built, 'pr:acme/rocket#7').extra, true);
  assert.equal(nodeNamed(built, 'pr:acme/rocket#8'), undefined);
});

test('a PR node carries its conflicts as the snapshot has them, and null for a snapshot saved before conflicts existed', () => {
  const conflicts = { base: 'main', files: ['docs/setup.md'], count: 1 };
  const withOne = { ...github, prs: github.prs.map((pr) => (pr.number === 121 ? { ...pr, conflicts } : pr)) };
  const built = buildBoard({ github: withOne, linear, errors: { github: null, linear: null }, now: NOW });
  const node = built.nodes.find((n) => n.id === 'pr:acme/rocket#121');
  assert.deepEqual(node.conflicts, conflicts);
  const older = { ...github, prs: github.prs.map((pr) => ({ ...pr, conflicts: undefined })) };
  const built2 = buildBoard({ github: older, linear, errors: { github: null, linear: null }, now: NOW });
  assert.ok(built2.nodes.filter((n) => n.kind === 'pr').every((n) => n.conflicts === null));
});

// ---- the team view: the same board for everyone, grouped by the team chart ----

const find = (list, predicate, what) => {
  const found = list.find(predicate);
  assert.ok(found, `missing input: ${what}`);
  return found;
};
const prs = github.prs;
const cycle = linear.data.issues.nodes;
const teamBoard = (g, l) => buildBoardViews({ github: g, linear: l, errors: { github: null, linear: null }, now: NOW }).views.team;
const team = teamBoard(github, linear);
const teamNode = (id) => find(team.nodes, (n) => n.id === id, `team node ${id}`);
const TEAM_GROUP_IDS = ['team-in-progress', 'team-in-review', 'team-sprint-backlog', 'team-other-prs', 'team-done'];

test('the team view has the five groups, titled as the team chart, in its order', () => {
  assert.deepEqual(team.groups, [
    { id: 'team-in-progress', title: 'In Progress/TODO' },
    { id: 'team-in-review', title: 'In Review' },
    { id: 'team-sprint-backlog', title: 'Sprint backlog' },
    { id: 'team-other-prs', title: 'Other CBH PRs' },
    { id: 'team-done', title: 'Done' },
  ]);
});

test('the team view has no mine node, and every group is a team group or none', () => {
  assert.ok(team.nodes.length > 0);
  assert.ok(team.nodes.every((n) => !n.mine));
  assert.ok(team.nodes.every((n) => n.group === null || TEAM_GROUP_IDS.includes(n.group)));
});

test('the team view is the same for two different viewers', () => {
  const otherLinear = JSON.parse(JSON.stringify(linear));
  otherLinear.data.viewer = { id: 'usr_someone_else', name: 'Someone else' };
  const otherGithub = { ...github, viewer: { login: 'someone-else' } };
  assert.deepEqual(teamBoard(otherGithub, otherLinear), team);
});

test('team arrow: an unassigned to-do with nothing started is Sprint backlog, with no subgroup', () => {
  assert.deepEqual([teamNode('ticket:ROCK-110').group, teamNode('ticket:ROCK-110').subgroup], ['team-sprint-backlog', null]);
});

test('team arrow: a to-do assigned to someone else, not started, is In Progress/TODO, Not started', () => {
  assert.deepEqual([teamNode('ticket:ROCK-111').group, teamNode('ticket:ROCK-111').subgroup], ['team-in-progress', 'Not started']);
});

test('team arrow: an In Review ticket with no PR is In Review, Outside of github', () => {
  assert.deepEqual([teamNode('ticket:ROCK-121').group, teamNode('ticket:ROCK-121').subgroup], ['team-in-review', 'Outside of github']);
});

test('team arrow: a PR with no ticket in the cycle is Other CBH PRs, with its repo as subgroup', () => {
  const fork = find(github.prs, (p) => p.number === 160, 'PR #160');
  assert.deepEqual([teamNode('pr:acme/rocket#160').group, teamNode('pr:acme/rocket#160').subgroup],
    ['team-other-prs', fork.repository.nameWithOwner]);
});

test('team mixed: ROCK-102 and its two PRs, one of them back with its author, are In Progress/TODO, PR back with author', () => {
  for (const id of ['ticket:ROCK-102', 'pr:acme/rocket#102', 'pr:acme/rocket#103']) {
    assert.deepEqual([teamNode(id).group, teamNode(id).subgroup], ['team-in-progress', 'PR back with author'], id);
  }
});

// Every id in every bundle's columns, with its repeats: a card drawn twice in one bundle is counted twice.
const columnIds = (view) => view.bundles.flatMap((b) => [...b.tickets, ...b.prs]);
const countOf = (list, id) => list.filter((x) => x === id).length;

test('team: every ticket in the cycle is on the team board exactly once, as a node and as a bundle card', () => {
  const ids = columnIds(team);
  for (const issue of cycle) {
    const id = `ticket:${issue.identifier}`;
    assert.equal(team.nodes.filter((n) => n.id === id).length, 1, `node ${id}`);
    assert.equal(countOf(ids, id), 1, `bundle card ${id}`);
  }
});

test('team: every open PR is on the team board exactly once, as a node and as a bundle card', () => {
  const ids = columnIds(team);
  for (const p of prs) {
    const id = `pr:${p.repository.nameWithOwner}#${p.number}`;
    assert.equal(team.nodes.filter((n) => n.id === id).length, 1, `node ${id}`);
    assert.equal(countOf(ids, id), 1, `bundle card ${id}`);
  }
});

test('team: the backlog blocker outside the cycle keeps its place as context, and its link is unresolved', () => {
  assert.deepEqual([teamNode('ticket:ROCK-150').group, teamNode('ticket:ROCK-150').extra], [null, true]);
  const link = team.links.find((l) => l.kind === 'blocked-by' && l.source === 'ticket:ROCK-103' && l.target === 'ticket:ROCK-150');
  assert.equal(link.resolved, false);
});

test('team: every stack link the me board shows is on the team board too, since the team view shows every PR', () => {
  const stacks = (view) => view.links.filter((l) => l.kind === 'stack').map((l) => l.id);
  const meStacks = stacks(buildBoard({ github, linear, errors: { github: null, linear: null }, now: NOW }));
  assert.ok(meStacks.length > 0, 'the fixtures have stacks');
  const teamStacks = new Set(stacks(team));
  assert.deepEqual(meStacks.filter((id) => !teamStacks.has(id)), []);
});

test('team mixed, on a real board: an unassigned to-do and an assigned one, both attached to one draft PR, are one In progress bundle', () => {
  const changed = JSON.parse(JSON.stringify(linear));
  const draft = { sourceType: 'github', title: 'acme/rocket#105', url: 'https://github.com/acme/rocket/pull/105' };
  for (const identifier of ['ROCK-110', 'ROCK-111']) issueOf(changed.data.issues.nodes, identifier).attachments.nodes.push(draft);
  const v = buildBoardViews({ github, linear: changed, errors: { github: null, linear: null }, now: NOW }).views.team;
  const shared = v.bundles.find((b) => b.prs.includes('pr:acme/rocket#105'));
  assert.ok(shared.tickets.includes('ticket:ROCK-110') && shared.tickets.includes('ticket:ROCK-111'), 'one bundle with both tickets');
  for (const id of ['ticket:ROCK-110', 'ticket:ROCK-111', 'pr:acme/rocket#105']) {
    const node = find(v.nodes, (n) => n.id === id, id);
    assert.deepEqual([node.group, node.subgroup], ['team-in-progress', 'In progress'], id);
  }
});
