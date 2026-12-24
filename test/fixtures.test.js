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
const boards = { board, 'board-linear-error': boardNoLinear, 'board-stale-linear': boardStale };

const TURNS = ['ready', 'ci-pending', 'ci-failing', 'reviewer', 'author', 'draft'];
const CI_VALUES = ['SUCCESS', 'FAILURE', 'PENDING', null];
const NODE_KINDS = ['pr', 'ticket', 'branch'];
const LINK_KINDS = ['blocked-by', 'stack'];
const FINISHED = ['completed', 'canceled', 'duplicate'];
// The backlog blocker case, as literals, checked on the normal and the stale board.
const BACKLOG_BLOCKER_NODE = {
  id: 'ticket:ROCK-150', kind: 'ticket', title: 'Backfill the old exports', url: 'https://linear.app/acme/issue/ROCK-150',
  group: null, subgroup: null, extra: true, avatarUrl: null, identifier: 'ROCK-150', status: 'Backlog',
  statusType: 'backlog', mine: false, priority: null, labels: [], description: null,
};
const BACKLOG_BLOCKER_LINK = {
  id: 'blocked-by:ticket:ROCK-103->ticket:ROCK-150', source: 'ticket:ROCK-103', target: 'ticket:ROCK-150',
  kind: 'blocked-by', resolved: false,
};
const VERDICTS = ['approved', 'changes', 'commented'];
const TIMESTAMP_START = /^\d{4}-\d{2}-\d{2}T/;

const prs = github.prs;
const branches = github.branches;
const cycle = linear.data.issues.nodes;

// ---- lookups: each one finds an input record by its number or identifier, or fails the test ----
const find = (list, predicate, what) => {
  const found = list.find(predicate);
  assert.ok(found, `missing input: ${what}`);
  return found;
};
const pr = (number, repo = 'acme/rocket') => find(
  prs,
  (p) => p.number === number && p.repository.nameWithOwner === repo,
  `PR ${repo}#${number}`,
);
const issue = (identifier) => find(cycle, (i) => i.identifier === identifier, identifier);
const branch = (repo, name) => find(
  branches,
  (b) => b.repository.nameWithOwner === repo && b.name === name,
  `branch ${repo}:${name}`,
);
const node = (id) => find(board.nodes, (n) => n.id === id, `board node ${id}`);
const bundle = (id) => find(board.bundles, (b) => b.id === id, `board bundle ${id}`);
const hasNode = (b, id) => b.nodes.some((n) => n.id === id);
const linkTargets = (source, kind) => board.links
  .filter((l) => l.source === source && l.kind === kind)
  .map((l) => l.target);
const timeline = (p, typename) => p.timelineItems.nodes.filter((n) => n.__typename === typename);
const reviews = (p) => timeline(p, 'PullRequestReview');
const reviewBy = (p, login) => reviews(p).filter((r) => r.author && r.author.login === login);
const isoBefore = (a, b) => Date.parse(a) < Date.parse(b);

// ---- integrity: files parse, ids unique, links resolve, values allowed, timestamps parse ----

test('the inputs and the boards parse into the expected top-level shape', () => {
  assert.ok(Array.isArray(prs) && Array.isArray(branches) && Array.isArray(cycle));
  for (const b of Object.values(boards)) {
    assert.ok(Array.isArray(b.groups) && Array.isArray(b.nodes) && Array.isArray(b.links));
  }
});

test('every timestamp starts like an ISO date and parses', () => {
  const times = [];
  const walk = (x, key) => {
    if (typeof x === 'string' && /(At|Date)$/.test(key)) times.push(x);
    else if (Array.isArray(x) && key === 'pushes') times.push(...x);
    else if (Array.isArray(x)) x.forEach((v) => walk(v, key));
    else if (x && typeof x === 'object') Object.entries(x).forEach(([k, v]) => walk(v, k));
  };
  [github, linear, ...Object.values(boards)].forEach((root) => walk(root, ''));
  assert.ok(times.length > 0);
  for (const t of times) {
    assert.ok(TIMESTAMP_START.test(t), `does not start like an ISO date: ${t}`);
    assert.ok(!Number.isNaN(Date.parse(t)), `does not parse: ${t}`);
  }
});

test('only #160 is cross-repository, and every fork PR has no pushes', () => {
  for (const p of prs) {
    const isFork = p.number === 160 && p.repository.nameWithOwner === 'acme/rocket';
    assert.equal(p.isCrossRepository, isFork, `PR ${p.repository.nameWithOwner}#${p.number}`);
    if (p.isCrossRepository) assert.deepEqual(p.pushes, [], `fork PR ${p.number} has pushes`);
  }
});

test('every GitHub PR and branch CI value is allowed', () => {
  for (const p of prs) assert.ok(CI_VALUES.includes(p.ci), `PR ${p.number} has ci ${p.ci}`);
  for (const b of branches) assert.ok(CI_VALUES.includes(b.ci), `branch ${b.name} has ci ${b.ci}`);
});

test('every GitHub PR and branch has checks null exactly when it has no CI, and the checks agree with its ci', () => {
  const LIST_CAP = 20;
  for (const item of [...prs, ...branches]) {
    const name = item.number ?? item.name;
    if (item.ci === null) {
      assert.equal(item.checks, null, `${name} has no CI but checks`);
      continue;
    }
    const c = item.checks;
    assert.ok(c, `${name} has CI but no checks`);
    for (const key of ['passed', 'skipped', 'failedCount', 'runningCount']) assert.ok(Number.isInteger(c[key]), `${name} ${key}`);
    assert.ok(c.failed.length <= LIST_CAP && c.running.length <= LIST_CAP, `${name} keeps more than ${LIST_CAP} names`);
    assert.ok(c.failed.length <= c.failedCount && c.running.length <= c.runningCount, `${name} has more names than its count`);
    if (item.ci === 'SUCCESS') assert.deepEqual([c.failedCount, c.runningCount], [0, 0], `${name} is SUCCESS with failing or running checks`);
    if (item.ci === 'FAILURE') assert.ok(c.failedCount >= 1, `${name} is FAILURE with no failed check`);
    if (item.ci === 'PENDING') assert.ok(c.runningCount >= 1, `${name} is PENDING with no running check`);
  }
});

for (const [name, b] of Object.entries(boards)) {
  test(`${name}: every PR and branch node carries the checks of its input`, () => {
    const inputs = new Map([
      ...prs.map((p) => [`pr:${p.repository.nameWithOwner}#${p.number}`, p.checks]),
      ...branches.map((br) => [`branch:${br.repository.nameWithOwner}:${br.name}`, br.checks]),
    ]);
    const kinds = b.nodes.filter((n) => n.kind === 'pr' || n.kind === 'branch');
    assert.ok(kinds.length > 0);
    for (const n of kinds) assert.deepEqual(n.checks, inputs.get(n.id), `node ${n.id}`);
  });
}

test('only PR #102 has auto-merge on, and every PR has the flag as a boolean', () => {
  for (const p of prs) assert.equal(typeof p.autoMerge, 'boolean', `PR ${p.number}`);
  assert.deepEqual(prs.filter((p) => p.autoMerge).map((p) => p.number), [102]);
});

for (const [name, b] of Object.entries(boards)) {
  test(`${name}: every PR node has its auto-merge flag as a boolean, on only for #102`, () => {
    const pulls = b.nodes.filter((n) => n.kind === 'pr');
    for (const n of pulls) assert.equal(typeof n.autoMerge, 'boolean', `node ${n.id}`);
    assert.deepEqual(pulls.filter((n) => n.autoMerge).map((n) => n.id), ['pr:acme/rocket#102']);
  });
}

for (const [name, b] of Object.entries(boards)) {
  test(`${name}: node ids are unique and link ids are unique`, () => {
    const ids = b.nodes.map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length);
    const linkIds = b.links.map((l) => l.id);
    assert.equal(new Set(linkIds).size, linkIds.length);
  });

  test(`${name}: every link's source and target are nodes`, () => {
    const ids = new Set(b.nodes.map((n) => n.id));
    for (const link of b.links) {
      assert.ok(ids.has(link.source), `link ${link.id} has a missing source`);
      assert.ok(ids.has(link.target), `link ${link.id} has a missing target`);
    }
  });

  test(`${name}: every node's group exists, and only extra nodes have no group`, () => {
    const groups = new Set(b.groups.map((g) => g.id));
    assert.ok(!groups.has('linked'), 'the linked group is gone');
    for (const n of b.nodes) {
      assert.equal(n.group === null, n.extra, `node ${n.id} has group ${n.group} and extra ${n.extra}`);
      if (n.extra) assert.equal(n.subgroup, null, `extra node ${n.id} has a subgroup`);
      else assert.ok(groups.has(n.group), `node ${n.id} has an unknown group`);
    }
  });

  test(`${name}: every node is in exactly one bundle, bundles are sorted by id, and a bundle's nodes share group, subgroup and extra`, () => {
    const ids = b.bundles.flatMap((x) => [...x.tickets, ...x.prs]);
    assert.deepEqual(ids.slice().sort(), b.nodes.map((n) => n.id).sort());
    const bundleIds = b.bundles.map((x) => x.id);
    assert.deepEqual(bundleIds, [...bundleIds].sort());
    for (const x of b.bundles) {
      const members = [...x.tickets, ...x.prs].map((id) => b.nodes.find((n) => n.id === id));
      for (const m of members) {
        assert.equal(m.group, members[0].group, `${m.id} group differs in bundle ${x.id}`);
        assert.equal(m.subgroup, members[0].subgroup, `${m.id} subgroup differs in bundle ${x.id}`);
        assert.equal(m.extra, members[0].extra, `${m.id} extra differs in bundle ${x.id}`);
      }
    }
  });

  test(`${name}: every kind, turn, CI, verdict, status type and link kind is allowed`, () => {
    for (const n of b.nodes) {
      assert.ok(NODE_KINDS.includes(n.kind), `node ${n.id} has kind ${n.kind}`);
      if (n.kind === 'pr') {
        assert.ok(TURNS.includes(n.turn), `node ${n.id} has turn ${n.turn}`);
        assert.ok(CI_VALUES.includes(n.ci), `node ${n.id} has ci ${n.ci}`);
        for (const r of n.reviews) assert.ok(VERDICTS.includes(r.verdict), `review verdict ${r.verdict}`);
      }
      if (n.kind === 'branch') assert.ok(CI_VALUES.includes(n.ci), `branch ${n.id} has ci ${n.ci}`);
      if (n.kind === 'ticket') assert.ok(typeof n.statusType === 'string' && n.statusType.length > 0, `ticket ${n.id} has no statusType`);
    }
    for (const link of b.links) assert.ok(LINK_KINDS.includes(link.kind), `link ${link.id} has kind ${link.kind}`);
  });
}

for (const [name, b] of Object.entries(boards)) {
  test(`${name}: extra nodes come last, sorted by id`, () => {
    const first = b.nodes.findIndex((n) => n.extra);
    assert.ok(first >= 0, 'no extra nodes');
    assert.ok(b.nodes.slice(first).every((n) => n.extra), 'a grouped node comes after an extra node');
    const extraIds = b.nodes.slice(first).map((n) => n.id);
    assert.deepEqual(extraIds, [...extraIds].sort());
  });

  test(`${name}: a finished ticket is shown only if it is the viewer's, and a blocked-by link is resolved only when its blocker is finished`, () => {
    for (const n of b.nodes) {
      if (n.kind === 'ticket' && FINISHED.includes(n.statusType)) assert.equal(n.mine, true, `finished ticket ${n.id} is not the viewer's`);
    }
    for (const link of b.links.filter((l) => l.kind === 'blocked-by')) {
      const target = b.nodes.find((n) => n.id === link.target);
      assert.equal(link.resolved, FINISHED.includes(target.statusType), `link ${link.id} has the wrong resolved`);
    }
  });
}

// ---- board header ----

test('the snapshots keep their fetch times, and the board passes them through', () => {
  assert.equal(github.fetchedAt, '2026-12-22T09:55:00Z');
  assert.equal(linear.fetchedAt, '2026-12-22T09:56:00.000Z');
  assert.equal(board.builtAt, '2026-12-22T10:00:00Z');
  assert.equal(board.sources.github.fetchedAt, '2026-12-22T09:55:00Z');
  assert.equal(board.sources.linear.fetchedAt, '2026-12-22T09:56:00.000Z');
  assert.equal(board.sources.github.error, null);
  assert.equal(board.sources.linear.error, null);
});

// ---- one named test per listed case ----

test('turn ready: #101 is approved by alex with CI passing', () => {
  const p = pr(101);
  assert.equal(p.isDraft, false);
  assert.equal(p.ci, 'SUCCESS');
  assert.ok(reviewBy(p, 'alex').some((r) => r.state === 'APPROVED'));
  assert.equal(node('pr:acme/rocket#101').turn, 'ready');
  assert.equal(node('pr:acme/rocket#101').approved, true);
});

test('turn ci-pending: #102 is approved by sam with CI still running', () => {
  const p = pr(102);
  assert.equal(p.ci, 'PENDING');
  assert.ok(reviewBy(p, 'sam').some((r) => r.state === 'APPROVED'));
  assert.equal(node('pr:acme/rocket#102').turn, 'ci-pending');
});

test('turn ci-failing: #103 is approved by alex with CI failing', () => {
  const p = pr(103);
  assert.equal(p.ci, 'FAILURE');
  assert.ok(reviewBy(p, 'alex').some((r) => r.state === 'APPROVED'));
  assert.equal(node('pr:acme/rocket#103').turn, 'ci-failing');
});

test('turn reviewer: #106 has no reviews and a review was requested', () => {
  const p = pr(106);
  assert.equal(reviews(p).length, 0);
  assert.ok(timeline(p, 'ReviewRequestedEvent').length > 0);
  assert.equal(node('pr:acme/rocket#106').turn, 'reviewer');
});

test('turn author: #107 has changes requested, with no review request or push after them', () => {
  const p = pr(107);
  const changes = reviewBy(p, 'sam').find((r) => r.state === 'CHANGES_REQUESTED');
  assert.ok(changes, 'sam requested changes');
  assert.equal(timeline(p, 'ReviewRequestedEvent').filter((e) => isoBefore(changes.submittedAt, e.createdAt)).length, 0);
  assert.equal(p.pushes.filter((t) => isoBefore(changes.submittedAt, t)).length, 0);
  assert.equal(node('pr:acme/rocket#107').turn, 'author');
});

test('turn draft: #105 is a draft', () => {
  assert.equal(pr(105).isDraft, true);
  assert.equal(node('pr:acme/rocket#105').turn, 'draft');
});

test('a push after changes keeps the turn with the reviewer: #110', () => {
  const p = pr(110);
  const changes = reviewBy(p, 'sam').find((r) => r.state === 'CHANGES_REQUESTED');
  assert.ok(changes, 'sam requested changes');
  assert.ok(p.pushes.some((t) => isoBefore(changes.submittedAt, t)), 'a push came after the changes');
  assert.equal(node('pr:acme/rocket#110').turn, 'reviewer');
});

test('every CI value appears on some PR: SUCCESS, FAILURE, PENDING and null', () => {
  for (const value of CI_VALUES) {
    assert.ok(prs.some((p) => p.ci === value), `no PR has ci ${value}`);
  }
});

test('CI SUCCESS: #101 has passing CI on the board', () => {
  assert.equal(pr(101).ci, 'SUCCESS');
  assert.equal(node('pr:acme/rocket#101').ci, 'SUCCESS');
});

test('CI FAILURE: #103 has failing CI on the board', () => {
  assert.equal(pr(103).ci, 'FAILURE');
  assert.equal(node('pr:acme/rocket#103').ci, 'FAILURE');
});

test('CI PENDING: #102 has running CI on the board', () => {
  assert.equal(pr(102).ci, 'PENDING');
  assert.equal(node('pr:acme/rocket#102').ci, 'PENDING');
});

test('CI null: #122 has no CI on the board, and #104 has approval with no CI and is ready', () => {
  assert.equal(pr(122).ci, null);
  assert.equal(node('pr:acme/rocket#122').ci, null);
  const p = pr(104, 'acme/engine');
  assert.equal(p.ci, null);
  assert.ok(reviewBy(p, 'kim').some((r) => r.state === 'APPROVED'));
  assert.equal(node('pr:acme/engine#104').turn, 'ready');
  assert.equal(node('pr:acme/engine#104').approved, true);
});

test('reviews from two people and a bot: #108 has alex and sam as humans and one bot', () => {
  const p = pr(108);
  const humans = new Set(reviews(p)
    .filter((r) => r.author && r.author.__typename === 'User' && r.author.login !== 'me-user')
    .map((r) => r.author.login));
  const bots = reviews(p).filter((r) => r.author && r.author.__typename === 'Bot');
  assert.deepEqual([...humans].sort(), ['alex', 'sam']);
  assert.equal(bots.length, 1);
  assert.deepEqual(
    node('pr:acme/rocket#108').reviews.map((r) => [r.login, r.verdict, r.isBot]),
    [['alex', 'changes', false], ['review-bot[bot]', 'commented', true], ['sam', 'commented', false]],
  );
  assert.equal(node('pr:acme/rocket#108').turn, 'author');
});

test('the author replying on their own PR is not listed among its reviews: #108', () => {
  const p = pr(108);
  assert.equal(p.author.login, 'me-user');
  assert.equal(reviewBy(p, 'me-user').length, 1);
  assert.ok(!node('pr:acme/rocket#108').reviews.some((r) => r.login === 'me-user'));
});

test('a review by a deleted account is listed as ghost with isBot true: #301', () => {
  const p = pr(301);
  assert.ok(reviews(p).some((r) => r.author === null && r.state === 'COMMENTED'));
  const n = node('pr:acme/rocket#301');
  assert.deepEqual(n.reviews, [{ login: 'ghost', avatarUrl: null, verdict: 'commented', isBot: true }]);
  assert.equal(n.turn, 'reviewer');
});

test('approval after requesting changes, by the same reviewer: #109 is approved by kim', () => {
  const p = pr(109);
  const changes = reviewBy(p, 'kim').find((r) => r.state === 'CHANGES_REQUESTED');
  const approval = reviewBy(p, 'kim').find((r) => r.state === 'APPROVED');
  assert.ok(changes && approval, 'kim requested changes and later approved');
  assert.ok(isoBefore(changes.submittedAt, approval.submittedAt));
  assert.equal(node('pr:acme/rocket#109').approved, true);
  assert.deepEqual(node('pr:acme/rocket#109').reviews.map((r) => [r.login, r.verdict]), [['kim', 'approved']]);
  assert.equal(node('pr:acme/rocket#109').turn, 'ci-pending');
});

test('a stack known only from merge targets: #120 with no GitHub stack merges into #121', () => {
  const p = pr(120);
  assert.equal(p.stack, null);
  assert.equal(p.baseRefName, pr(121).headRefName);
  assert.deepEqual(linkTargets('pr:acme/rocket#120', 'stack'), ['pr:acme/rocket#121']);
});

test("a stack known only from GitHub's entries: #151 sits above #150 in stack 12, and its base is not #150's head", () => {
  const p = pr(151);
  const below = pr(150);
  assert.deepEqual(p.stack.entries.map((e) => [e.position, e.pullRequest.number]), [[1, 150], [2, 151]]);
  assert.equal(below.headRefName, 'flag-part-1');
  assert.equal(p.baseRefName, 'main');
  assert.notEqual(p.baseRefName, below.headRefName);
  assert.deepEqual(linkTargets('pr:acme/rocket#151', 'stack'), ['pr:acme/rocket#150']);
});

test("a stack known from both sources: #140 is in stack 11's ordered entries and merges into #141, linked once", () => {
  const p = pr(140);
  assert.deepEqual(p.stack.entries.map((e) => [e.position, e.pullRequest.number]), [[1, 141], [2, 140]]);
  assert.equal(p.baseRefName, pr(141).headRefName);
  assert.deepEqual(linkTargets('pr:acme/rocket#140', 'stack'), ['pr:acme/rocket#141']);
  assert.equal(board.links.filter((l) => l.id === 'stack:pr:acme/rocket#140->pr:acme/rocket#141').length, 1);
});

test("somebody else's PR pulled in by a stack: #121 by alex is shown with no group, and extra", () => {
  assert.equal(pr(121).author.login, 'alex');
  const n = node('pr:acme/rocket#121');
  assert.equal(n.group, null);
  assert.equal(n.subgroup, null);
  assert.equal(n.extra, true);
  assert.equal(n.mine, false);
});

test('a base branch without a PR: #122 merges into feat/old-api, which has no merged PR', () => {
  const p = pr(122);
  assert.equal(branch('acme/rocket', p.baseRefName).mergedPr, null);
  assert.deepEqual(linkTargets('pr:acme/rocket#122', 'stack'), ['branch:acme/rocket:feat/old-api']);
  const n = node('branch:acme/rocket:feat/old-api');
  assert.equal(n.alreadyMerged, false);
  assert.equal(n.url, 'https://github.com/acme/rocket/compare/main...feat/old-api');
});

test('a base branch whose PR was already merged: #124 merges into feat/done-thing, linked to merged PR 119', () => {
  const p = pr(124);
  assert.deepEqual(branch('acme/rocket', p.baseRefName).mergedPr, { number: 119, url: 'https://github.com/acme/rocket/pull/119' });
  assert.deepEqual(linkTargets('pr:acme/rocket#124', 'stack'), ['branch:acme/rocket:feat/done-thing']);
  const n = node('branch:acme/rocket:feat/done-thing');
  assert.equal(n.alreadyMerged, true);
  assert.equal(n.url, 'https://github.com/acme/rocket/pull/119');
});

test('the same branch name and PR number in two repositories: each links only to its own repository', () => {
  const engine = pr(122, 'acme/engine');
  const rocket = pr(122, 'acme/rocket');
  assert.equal(engine.baseRefName, 'feat/old-api');
  assert.equal(rocket.baseRefName, 'feat/old-api');
  assert.equal(branch('acme/engine', 'feat/old-api').mergedPr, null);
  assert.equal(branch('acme/rocket', 'feat/old-api').mergedPr, null);
  assert.deepEqual(linkTargets('pr:acme/engine#122', 'stack'), ['branch:acme/engine:feat/old-api']);
  assert.deepEqual(linkTargets('pr:acme/rocket#122', 'stack'), ['branch:acme/rocket:feat/old-api']);
});

test('a base branch with no shown PR is left out: #302 merges into feat/stale, which the board omits', () => {
  const p = pr(302);
  assert.equal(p.baseRefName, 'feat/stale');
  assert.equal(branch('acme/rocket', 'feat/stale').name, 'feat/stale');
  assert.equal(hasNode(board, 'pr:acme/rocket#302'), false);
  assert.equal(hasNode(board, 'branch:acme/rocket:feat/stale'), false);
});

test('a fork PR from main into main is cross-repository, has no pushes, and is never a merge target: #160', () => {
  const p = pr(160);
  assert.equal(p.isCrossRepository, true);
  assert.equal(p.author.login, 'sam');
  assert.equal(p.headRefName, 'main');
  assert.equal(p.baseRefName, 'main');
  assert.deepEqual(p.pushes, []);
  assert.equal(hasNode(board, 'pr:acme/rocket#160'), false);
  assert.equal(hasNode(board, 'branch:acme/rocket:main'), false);
  assert.equal(board.links.filter((l) => l.source === 'pr:acme/rocket#160' || l.target === 'pr:acme/rocket#160').length, 0);
});

test('a ticket with two PRs: ROCK-102, #102 and #103 are one bundle, named by the ticket', () => {
  const attached = issue('ROCK-102').attachments.nodes.map((a) => a.url);
  assert.deepEqual(attached, ['https://github.com/acme/rocket/pull/102', 'https://github.com/acme/rocket/pull/103']);
  assert.equal(pr(102).url, attached[0]);
  assert.equal(pr(103).url, attached[1]);
  assert.deepEqual(bundle('ticket:ROCK-102'), {
    id: 'ticket:ROCK-102',
    tickets: ['ticket:ROCK-102'],
    prs: ['pr:acme/rocket#102', 'pr:acme/rocket#103'],
  });
});

test('a PR on two tickets: #106 is in one bundle with ROCK-104 and ROCK-105', () => {
  assert.ok(issue('ROCK-104').attachments.nodes.some((a) => a.url === pr(106).url));
  assert.ok(issue('ROCK-105').attachments.nodes.some((a) => a.url === pr(106).url));
  assert.deepEqual(bundle('ticket:ROCK-104'), {
    id: 'ticket:ROCK-104',
    tickets: ['ticket:ROCK-104', 'ticket:ROCK-105'],
    prs: ['pr:acme/rocket#106'],
  });
  for (const id of ['ticket:ROCK-104', 'ticket:ROCK-105', 'pr:acme/rocket#106']) {
    assert.equal(node(id).group, 'my-in-review', id);
  }
});

test('a ticket whose attachment is a merged PR: ROCK-140 is in progress, with no PR node for the merged one', () => {
  const attached = issue('ROCK-140').attachments.nodes.map((a) => a.url);
  assert.deepEqual(attached, ['https://github.com/acme/rocket/pull/119']);
  assert.equal(branch('acme/rocket', 'feat/done-thing').mergedPr.url, attached[0]);
  assert.equal(node('ticket:ROCK-140').group, 'my-in-progress');
  assert.equal(node('ticket:ROCK-140').subgroup, 'In progress');
  assert.equal(hasNode(board, 'pr:acme/rocket#119'), false);
});

test("an In Review ticket of someone else's, with no PR, is not on the board: ROCK-121", () => {
  const i = issue('ROCK-121');
  assert.equal(i.state.name, 'In Review');
  assert.equal(i.assignee.id === linear.data.viewer.id, false);
  assert.equal(i.attachments.nodes.length, 0);
  assert.equal(hasNode(board, 'ticket:ROCK-121'), false);
});

test('an unfinished blocker: ROCK-101 is blocked by unfinished ROCK-130, shown with no group and extra', () => {
  const rel = issue('ROCK-101').inverseRelations.nodes.find((r) => r.type === 'blocks');
  assert.equal(rel.issue.identifier, 'ROCK-130');
  assert.equal(issue('ROCK-130').state.type, 'started');
  assert.deepEqual(board.links.filter((l) => l.kind === 'blocked-by' && l.source === 'ticket:ROCK-101')
    .map((l) => [l.target, l.resolved]), [['ticket:ROCK-130', false], ['ticket:ROCK-133', true]]);
  assert.equal(node('ticket:ROCK-130').group, null);
  assert.equal(node('ticket:ROCK-130').extra, true);
});

test('a backlog blocker: ROCK-103 is blocked by backlog ROCK-150, unresolved, and ROCK-150 is shown with no group', () => {
  const rel = issue('ROCK-103').inverseRelations.nodes.find((r) => r.type === 'blocks');
  assert.equal(rel.issue.identifier, 'ROCK-150');
  assert.equal(rel.issue.state.type, 'backlog');
  assert.equal(issue('ROCK-103').state.type, 'unstarted');
  assert.deepEqual(board.links.filter((l) => l.kind === 'blocked-by' && l.source === 'ticket:ROCK-103')
    .map((l) => [l.target, l.resolved]), [['ticket:ROCK-150', false]]);
  assert.equal(node('ticket:ROCK-150').group, null);
  assert.equal(node('ticket:ROCK-150').statusType, 'backlog');
  assert.deepEqual(node('ticket:ROCK-150'), BACKLOG_BLOCKER_NODE);
  assert.deepEqual(board.links.find((l) => l.id === BACKLOG_BLOCKER_LINK.id), BACKLOG_BLOCKER_LINK);
});

test("a finished blocker of someone else's is not shown: ROCK-131 blocks ROCK-110, and gives no node and no link", () => {
  const rel = issue('ROCK-110').inverseRelations.nodes.find((r) => r.type === 'blocks');
  assert.equal(rel.issue.identifier, 'ROCK-131');
  assert.equal(issue('ROCK-131').state.type, 'completed');
  assert.notEqual(issue('ROCK-131').assignee.id, linear.data.viewer.id);
  assert.equal(hasNode(board, 'ticket:ROCK-131'), false);
  assert.deepEqual(linkTargets('ticket:ROCK-110', 'blocked-by'), []);
});

test("the viewer's own finished blocker stays: ROCK-133 blocks ROCK-101, is in my-done, and its link is resolved", () => {
  const rel = issue('ROCK-101').inverseRelations.nodes.find((r) => r.issue.identifier === 'ROCK-133');
  assert.equal(rel.type, 'blocks');
  assert.equal(issue('ROCK-133').state.type, 'completed');
  assert.equal(issue('ROCK-133').assignee.id, linear.data.viewer.id);
  assert.equal(node('ticket:ROCK-133').group, 'my-done');
  assert.deepEqual(board.links.find((l) => l.id === 'blocked-by:ticket:ROCK-101->ticket:ROCK-133'), {
    id: 'blocked-by:ticket:ROCK-101->ticket:ROCK-133', source: 'ticket:ROCK-101', target: 'ticket:ROCK-133', kind: 'blocked-by', resolved: true,
  });
});

test('a blocker of a finished ticket is not shown: ROCK-132 blocks finished ROCK-133, and only ROCK-133 is shown', () => {
  const rel = issue('ROCK-133').inverseRelations.nodes.find((r) => r.type === 'blocks');
  assert.equal(rel.issue.identifier, 'ROCK-132');
  assert.equal(issue('ROCK-132').identifier, 'ROCK-132');
  assert.equal(issue('ROCK-133').state.type, 'completed');
  assert.equal(node('ticket:ROCK-133').group, 'my-done');
  assert.equal(hasNode(board, 'ticket:ROCK-132'), false);
});

test('an unassigned todo: ROCK-110 is in could-pick-up, with no subgroup', () => {
  const i = issue('ROCK-110');
  assert.equal(i.state.type, 'unstarted');
  assert.equal(i.assignee, null);
  assert.equal(node('ticket:ROCK-110').group, 'could-pick-up');
  assert.equal(node('ticket:ROCK-110').subgroup, null);
});

test('my todo: ROCK-103 is assigned to the viewer, not started, and is in my-in-progress', () => {
  const i = issue('ROCK-103');
  assert.equal(i.state.type, 'unstarted');
  assert.equal(i.assignee.id, linear.data.viewer.id);
  assert.equal(i.assignee.name, 'Me');
  assert.equal(node('ticket:ROCK-103').group, 'my-in-progress');
  assert.equal(node('ticket:ROCK-103').subgroup, 'Not started');
});

test("someone else's todo is not shown: ROCK-111 is unstarted and assigned to someone else", () => {
  const i = issue('ROCK-111');
  assert.equal(i.state.type, 'unstarted');
  assert.notEqual(i.assignee.id, linear.data.viewer.id);
  assert.equal(i.assignee.name, 'Alex');
  assert.equal(hasNode(board, 'ticket:ROCK-111'), false);
});

test('a related link between ROCK-120 and ROCK-121 does not appear on the board', () => {
  assert.ok(issue('ROCK-120').relations.nodes.some((r) => r.type === 'related' && r.relatedIssue.identifier === 'ROCK-121'));
  assert.equal(issue('ROCK-121').identifier, 'ROCK-121');
  assert.ok(hasNode(board, 'ticket:ROCK-120'));
  assert.equal(board.links.filter((l) => l.source.endsWith('ROCK-120') && l.target.endsWith('ROCK-121')).length, 0);
  assert.equal(board.links.filter((l) => l.source.endsWith('ROCK-121') && l.target.endsWith('ROCK-120')).length, 0);
});

// ---- degraded boards ----

test('no Linear snapshot: the board drops every ticket and #301, keeps the other nodes, and records the error', () => {
  assert.equal(pr(301).number, 301);
  assert.equal(pr(121).number, 121);
  assert.equal(issue('ROCK-101').identifier, 'ROCK-101');
  assert.ok(hasNode(board, 'ticket:ROCK-101'));
  assert.equal(boardNoLinear.sources.linear.fetchedAt, null);
  assert.equal(typeof boardNoLinear.sources.linear.error, 'string');
  assert.equal(boardNoLinear.nodes.filter((n) => n.kind === 'ticket').length, 0);
  assert.equal(hasNode(boardNoLinear, 'pr:acme/rocket#301'), false);
  assert.equal(hasNode(boardNoLinear, 'pr:acme/rocket#121'), true);
  assert.equal(boardNoLinear.nodes.length, 22);
});

test('a stale Linear snapshot: the board keeps the old nodes and records the error with the old fetch time', () => {
  assert.equal(issue('ROCK-130').identifier, 'ROCK-130');
  assert.equal(boardStale.nodes.length, 34);
  assert.equal(hasNode(boardStale, 'ticket:ROCK-130'), true);
  assert.deepEqual(boardStale.nodes.find((n) => n.id === BACKLOG_BLOCKER_NODE.id), BACKLOG_BLOCKER_NODE);
  assert.deepEqual(boardStale.links.find((l) => l.id === BACKLOG_BLOCKER_LINK.id), BACKLOG_BLOCKER_LINK);
  assert.equal(boardStale.sources.linear.fetchedAt, '2026-12-22T09:56:00.000Z');
  assert.equal(typeof boardStale.sources.linear.error, 'string');
});

test('the input order does not matter: reversed tickets and PRs give the same bundles, in the same column order', () => {
  const reversedLinear = JSON.parse(JSON.stringify(linear));
  reversedLinear.data.issues.nodes.reverse();
  const reversedGithub = JSON.parse(JSON.stringify(github));
  reversedGithub.prs.reverse();
  const built = buildBoard({ github: reversedGithub, linear: reversedLinear, errors: { github: null, linear: null }, now: board.builtAt }).views.me;
  assert.deepEqual(built.bundles, board.bundles);
  assert.deepEqual(built.bundles.find((x) => x.id === 'ticket:ROCK-104').tickets, ['ticket:ROCK-104', 'ticket:ROCK-105']);
});
