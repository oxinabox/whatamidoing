import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';

const load = async (name) => JSON.parse(await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

const github = await load('github');
const linear = await load('linear');
const board = await load('board');

const TURNS = ['ready', 'ci-pending', 'ci-failing', 'reviewer', 'author', 'draft'];
const CI_VALUES = ['SUCCESS', 'FAILURE', 'PENDING', null];
const NODE_KINDS = ['pr', 'ticket', 'branch'];
const LINK_KINDS = ['ticket-pr', 'blocked-by', 'stack'];
const VERDICTS = ['approved', 'changes', 'commented'];

const boardPrs = board.nodes.filter((n) => n.kind === 'pr');
const boardTickets = board.nodes.filter((n) => n.kind === 'ticket');
const boardBranches = board.nodes.filter((n) => n.kind === 'branch');
const openPrUrls = new Set(github.prs.map((p) => p.url));
const cycleIssues = linear.data.issues.nodes;
const find = (list, predicate, what) => {
  const found = list.find(predicate);
  assert.ok(found, `missing case: ${what}`);
  return found;
};
const linksFrom = (id) => board.links.filter((l) => l.source === id);
const linksTo = (id) => board.links.filter((l) => l.target === id);

test('all three fixtures parse into the expected top-level shape', () => {
  assert.ok(Array.isArray(github.prs) && Array.isArray(github.branches));
  assert.ok(Array.isArray(cycleIssues));
  assert.ok(Array.isArray(board.groups) && Array.isArray(board.nodes) && Array.isArray(board.links));
});

test('board node ids are unique', () => {
  const ids = board.nodes.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('every link source and target exists as a board node', () => {
  const ids = new Set(board.nodes.map((n) => n.id));
  for (const link of board.links) {
    assert.ok(ids.has(link.source), `link ${link.id} has a missing source`);
    assert.ok(ids.has(link.target), `link ${link.id} has a missing target`);
  }
});

test('every node group exists in groups', () => {
  const groups = new Set(board.groups.map((g) => g.id));
  for (const node of board.nodes) assert.ok(groups.has(node.group), `node ${node.id} has an unknown group`);
});

test('every turn, ci, kind, verdict and link kind value is allowed', () => {
  for (const node of board.nodes) {
    assert.ok(NODE_KINDS.includes(node.kind), `node ${node.id} has kind ${node.kind}`);
    if (node.kind === 'pr') {
      assert.ok(TURNS.includes(node.turn), `node ${node.id} has turn ${node.turn}`);
      assert.ok(CI_VALUES.includes(node.ci), `node ${node.id} has ci ${node.ci}`);
      for (const review of node.reviews) assert.ok(VERDICTS.includes(review.verdict));
    }
  }
  for (const pr of github.prs) assert.ok(CI_VALUES.includes(pr.ci), `PR ${pr.number} has ci ${pr.ci}`);
  for (const link of board.links) assert.ok(LINK_KINDS.includes(link.kind), `link ${link.id} has kind ${link.kind}`);
});

test('each turn value appears on a board PR', () => {
  for (const turn of TURNS) find(boardPrs, (n) => n.turn === turn, `turn ${turn}`);
});

test('each ci value appears on a PR in the GitHub snapshot', () => {
  for (const ci of CI_VALUES) find(github.prs, (p) => p.ci === ci, `ci ${ci}`);
});

test('a PR with approval but no CI is ready', () => {
  const node = find(boardPrs, (n) => n.approved && n.ci === null, 'approval but no CI');
  assert.equal(node.turn, 'ready');
});

test('a PR with reviews from two people and a bot', () => {
  find(
    boardPrs,
    (n) => n.reviews.filter((r) => !r.isBot).length >= 2 && n.reviews.some((r) => r.isBot),
    'two people and a bot',
  );
});

test('a reviewer who approved after requesting changes', () => {
  find(
    github.prs,
    (p) => {
      const reviews = p.timelineItems.nodes.filter((n) => n.__typename === 'PullRequestReview' && n.author);
      return reviews.some((a) =>
        reviews.some((b) => b.author.login === a.author.login && a.state === 'CHANGES_REQUESTED'
          && b.state === 'APPROVED' && b.submittedAt > a.submittedAt));
    },
    'approved after changes',
  );
});

test('a review by a deleted account', () => {
  find(
    github.prs,
    (p) => p.timelineItems.nodes.some((n) => n.__typename === 'PullRequestReview' && n.author === null),
    'deleted-account review',
  );
  find(boardPrs, (n) => n.reviews.some((r) => r.login === 'ghost' && r.isBot), 'ghost review on board');
});

test('the author replying on their own PR is left out of reviews', () => {
  const pr = find(
    github.prs,
    (p) => p.timelineItems.nodes.some((n) => n.__typename === 'PullRequestReview' && n.author
      && n.author.login === p.author.login),
    'author reply',
  );
  const node = board.nodes.find((n) => n.id === `pr:${pr.repository.nameWithOwner}#${pr.number}`);
  assert.ok(!node.reviews.some((r) => r.login === pr.author.login));
});

test("somebody else's PR is pulled in by a stack", () => {
  find(boardPrs, (n) => !n.mine && n.extra && n.group === 'linked', "somebody else's stacked PR");
});

test('a base branch without a PR is shown', () => {
  const node = find(boardBranches, (n) => !n.alreadyMerged, 'base branch without PR');
  assert.ok(!github.prs.some((p) => p.headRefName === node.title && p.repository.nameWithOwner === node.repo));
});

test('a base branch whose PR was already merged', () => {
  const node = find(boardBranches, (n) => n.alreadyMerged, 'already merged branch');
  const snapshot = github.branches.find((b) => b.name === node.title);
  assert.ok(snapshot && snapshot.mergedPr, 'snapshot branch has a merged PR');
  assert.equal(node.url, snapshot.mergedPr.url);
});

test('a ticket with two PRs has two ticket-pr links', () => {
  find(boardTickets, (n) => linksFrom(n.id).filter((l) => l.kind === 'ticket-pr').length >= 2, 'ticket with two PRs');
});

test('a PR on two tickets has two ticket-pr links', () => {
  find(boardPrs, (n) => linksTo(n.id).filter((l) => l.kind === 'ticket-pr').length >= 2, 'PR on two tickets');
});

const prId = (p) => `pr:${p.repository.nameWithOwner}#${p.number}`;
const headOf = (base, repo) => github.prs.find((p) => p.headRefName === base && p.repository.nameWithOwner === repo);
const stackLinksFrom = (id) => board.links.filter((l) => l.kind === 'stack' && l.source === id);

test('a stack known only from merge targets has no GitHub stack', () => {
  const pr = find(
    github.prs,
    (p) => p.stack === null && headOf(p.baseRefName, p.repository.nameWithOwner),
    'merge-target-only stack',
  );
  const target = headOf(pr.baseRefName, pr.repository.nameWithOwner);
  assert.deepEqual(stackLinksFrom(prId(pr)).map((l) => l.target), [prId(target)]);
});

test("a stack known only from GitHub's stack has no merge target", () => {
  const pr = find(
    github.prs,
    (p) => p.stack !== null && !headOf(p.baseRefName, p.repository.nameWithOwner)
      && stackLinksFrom(prId(p)).length === 1,
    "GitHub-only stack",
  );
  const entries = [...pr.stack.entries].sort((a, b) => a.position - b.position);
  const index = entries.findIndex((e) => e.pullRequest.number === pr.number);
  assert.ok(index > 0, 'the PR is not the bottom of its stack');
  const below = entries[index - 1].pullRequest;
  const repo = pr.repository.nameWithOwner;
  assert.deepEqual(stackLinksFrom(prId(pr)).map((l) => l.target), [`pr:${repo}#${below.number}`]);
});

test('a stack known from both sources is linked once', () => {
  const pr = find(
    github.prs,
    (p) => p.stack !== null && headOf(p.baseRefName, p.repository.nameWithOwner),
    'stack from both',
  );
  const target = headOf(pr.baseRefName, pr.repository.nameWithOwner);
  assert.deepEqual(stackLinksFrom(prId(pr)).map((l) => l.target), [prId(target)]);
});

test('no link appears twice', () => {
  const keys = board.links.map((l) => `${l.kind}|${l.source}|${l.target}`);
  assert.equal(new Set(keys).size, keys.length);
});

test('a ticket with a merged PR shows no link to it', () => {
  const issue = find(
    cycleIssues,
    (i) => i.attachments.nodes.some((a) => a.sourceType === 'github' && !openPrUrls.has(a.url)),
    'ticket with a merged PR',
  );
  assert.equal(linksFrom(`ticket:${issue.identifier}`).length, 0);
});

test('an In Review ticket without a PR is shown with no link', () => {
  const node = find(
    boardTickets,
    (n) => n.status === 'In Review' && linksFrom(n.id).length === 0,
    'In Review ticket without a PR',
  );
  assert.equal(node.statusType, 'started');
});

test('an unfinished blocker is linked with resolved false', () => {
  const link = find(board.links, (l) => l.kind === 'blocked-by' && l.resolved === false, 'unfinished blocker');
  const blocker = board.nodes.find((n) => n.id === link.target);
  assert.notEqual(blocker.statusType, 'completed');
});

test('a finished blocker is linked with resolved true', () => {
  const link = find(board.links, (l) => l.kind === 'blocked-by' && l.resolved === true, 'finished blocker');
  const blocker = board.nodes.find((n) => n.id === link.target);
  assert.equal(blocker.statusType, 'completed');
});

test('a blocker of a finished ticket is not shown', () => {
  const blockedFinished = cycleIssues.filter((i) => i.state.type === 'completed');
  const blocker = find(
    blockedFinished.flatMap((i) => i.inverseRelations.nodes.filter((r) => r.type === 'blocks')),
    () => true,
    'blocker of a finished ticket',
  );
  assert.ok(!board.nodes.some((n) => n.identifier === blocker.issue.identifier), 'blocker must not be shown');
});

test('an unassigned todo is in open-todos', () => {
  const node = find(boardTickets, (n) => n.group === 'open-todos' && n.assignee === null, 'unassigned todo');
  assert.equal(node.statusType, 'unstarted');
});

test('my todo is in my-tasks only', () => {
  const node = find(
    boardTickets,
    (n) => n.mine && n.statusType === 'unstarted',
    'my todo',
  );
  assert.equal(node.group, 'my-tasks');
});

test("somebody else's todo is not shown", () => {
  const issue = find(
    cycleIssues,
    (i) => i.state.type === 'unstarted' && i.assignee !== null && i.assignee.id !== linear.data.viewer.id,
    "someone else's todo",
  );
  assert.ok(!board.nodes.some((n) => n.id === `ticket:${issue.identifier}`), 'someone else\'s todo must not be shown');
});
