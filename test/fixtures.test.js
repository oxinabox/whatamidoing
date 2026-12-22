import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';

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
const LINK_KINDS = ['ticket-pr', 'blocked-by', 'stack'];
const STATUS_TYPES = ['unstarted', 'started', 'completed', 'canceled'];
const VERDICTS = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', COMMENTED: 'commented' };
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const viewer = github.viewer.login;
const viewerId = linear.data.viewer.id;
const cycle = linear.data.issues.nodes;
const prs = github.prs;
const branches = github.branches;
const openByUrl = new Map(prs.map((p) => [p.url, p]));

const prId = (repo, number) => `pr:${repo}#${number}`;
const prIdOf = (p) => prId(p.repository.nameWithOwner, p.number);
const branchId = (repo, name) => `branch:${repo}:${name}`;
const ticketId = (identifier) => `ticket:${identifier}`;
const repoOfId = (id) => (id.startsWith('pr:') ? id.slice(3).split('#')[0] : id.slice(7).split(':')[0]);
const finishedType = (type) => type === 'completed' || type === 'canceled';
const mine = (issue) => !!issue.assignee && issue.assignee.id === viewerId;
const find = (list, predicate, what) => {
  const found = list.find(predicate);
  assert.ok(found, `missing case: ${what}`);
  return found;
};
const sorted = (xs) => [...xs].sort();
const linkKey = (l) => (l.kind === 'blocked-by'
  ? `blocked-by|${l.source}|${l.target}|${l.resolved}`
  : `${l.kind}|${l.source}|${l.target}`);
const nodeOf = (b, id) => b.nodes.find((n) => n.id === id);
const nodeIdsOf = (b) => new Set(b.nodes.map((n) => n.id));
const linksOf = (b, id) => b.links.filter((l) => l.source === id || l.target === id);
const ofKind = (b, kind) => b.links.filter((l) => l.kind === kind);

// ---- GitHub helpers: the rules from docs/data-shapes.md, applied to the input records ----
const prReviews = (p) => p.timelineItems.nodes.filter((n) => n.__typename === 'PullRequestReview');
const isBotOrGhost = (author) => author === null || author.__typename === 'Bot';
const humanReviews = (p) => prReviews(p).filter((n) => n.author && n.author.__typename === 'User'
  && n.author.login !== p.author.login && n.submittedAt && VERDICTS[n.state]);
const hasApproval = (p) => humanReviews(p).some((n) => n.state === 'APPROVED');
const latestHuman = (p) => humanReviews(p).reduce(
  (a, b) => (a === undefined || Date.parse(b.submittedAt) > Date.parse(a.submittedAt) ? b : a),
  undefined,
);
const pushedAfter = (p, time) => p.pushes.some((t) => Date.parse(t) > Date.parse(time));
const TURN_RULES = {
  draft: (p) => p.isDraft,
  ready: (p) => !p.isDraft && hasApproval(p) && (p.ci === 'SUCCESS' || p.ci === null),
  'ci-pending': (p) => !p.isDraft && hasApproval(p) && p.ci === 'PENDING',
  'ci-failing': (p) => !p.isDraft && hasApproval(p) && p.ci === 'FAILURE',
  author: (p) => {
    const last = latestHuman(p);
    return !p.isDraft && !hasApproval(p) && last !== undefined && !pushedAfter(p, last.submittedAt);
  },
  reviewer: (p) => {
    const last = latestHuman(p);
    return !p.isDraft && !hasApproval(p) && (last === undefined || pushedAfter(p, last.submittedAt));
  },
};
function expectedReviews(p) {
  const latest = new Map();
  for (const n of prReviews(p)) {
    if (!n.submittedAt || !VERDICTS[n.state]) continue;
    if (n.author && n.author.login === p.author.login) continue;
    const login = n.author ? n.author.login : 'ghost';
    const prev = latest.get(login);
    if (!prev || Date.parse(n.submittedAt) > Date.parse(prev.submittedAt)) latest.set(login, n);
  }
  return sorted(latest.keys()).map((login) => {
    const n = latest.get(login);
    return {
      login,
      avatarUrl: n.author ? n.author.avatarUrl : null,
      verdict: VERDICTS[n.state],
      isBot: isBotOrGhost(n.author),
    };
  });
}
const defaultBranch = (repo) => prs.find((p) => p.repository.nameWithOwner === repo).repository.defaultBranchRef.name;
const openHead = (repo, ref) => prs.find((p) => p.repository.nameWithOwner === repo && p.headRefName === ref);
const snapshotBranch = (repo, name) => branches.find((b) => b.repository.nameWithOwner === repo && b.name === name);

// Expected stack link keys, with both ends shown on the board.
function expectedStackKeys(shown) {
  const keys = new Set();
  const add = (source, target) => {
    if (shown.has(source) && shown.has(target)) keys.add(`stack|${source}|${target}`);
  };
  for (const p of prs) {
    const repo = p.repository.nameWithOwner;
    if (p.stack) {
      const entries = [...p.stack.entries].sort((a, b) => a.position - b.position);
      for (let i = 1; i < entries.length; i += 1) {
        add(prId(repo, entries[i].pullRequest.number), prId(repo, entries[i - 1].pullRequest.number));
      }
    }
    if (p.baseRefName === defaultBranch(repo)) continue;
    const head = openHead(repo, p.baseRefName);
    if (head) add(prIdOf(p), prIdOf(head));
    else if (snapshotBranch(repo, p.baseRefName)) add(prIdOf(p), branchId(repo, p.baseRefName));
  }
  return sorted(keys);
}

// ---- snapshots ----

test('the two inputs and the three boards parse into the expected top-level shape', () => {
  assert.ok(Array.isArray(prs) && Array.isArray(branches));
  assert.ok(Array.isArray(cycle));
  for (const b of Object.values(boards)) {
    assert.ok(Array.isArray(b.groups) && Array.isArray(b.nodes) && Array.isArray(b.links));
  }
});

test('every timestamp is ISO 8601 and parses, with or without milliseconds', () => {
  // Time fields are found by name (createdAt, fetchedAt, committedDate, ...) and the pushes list,
  // so a malformed value is caught even when it does not look like a date.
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
    assert.ok(ISO.test(t), `not ISO 8601: ${t}`);
    assert.ok(!Number.isNaN(Date.parse(t)), `does not parse: ${t}`);
  }
});

test('Linear timestamps carry milliseconds and GitHub timestamps do not, and the board passes both through', () => {
  assert.match(linear.fetchedAt, /\.\d{3}Z$/);
  assert.doesNotMatch(github.fetchedAt, /\./);
  assert.equal(board.sources.linear.fetchedAt, linear.fetchedAt);
  assert.equal(board.sources.github.fetchedAt, github.fetchedAt);
  assert.equal(board.builtAt, '2026-12-22T10:00:00Z');
});

for (const [name, b] of Object.entries(boards)) {
  test(`${name}: node ids are unique`, () => {
    const ids = b.nodes.map((n) => n.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  test(`${name}: every link's source and target exist`, () => {
    const ids = nodeIdsOf(b);
    for (const link of b.links) {
      assert.ok(ids.has(link.source), `link ${link.id} has a missing source`);
      assert.ok(ids.has(link.target), `link ${link.id} has a missing target`);
    }
  });

  test(`${name}: every node's group exists, and extra is true exactly for the linked group`, () => {
    const groups = new Set(b.groups.map((g) => g.id));
    for (const node of b.nodes) {
      assert.ok(groups.has(node.group), `node ${node.id} has an unknown group`);
      assert.equal(node.extra, node.group === 'linked', `node ${node.id} has the wrong extra flag`);
    }
  });

  test(`${name}: every kind, turn, CI, verdict, status type and link kind is allowed`, () => {
    for (const node of b.nodes) {
      assert.ok(NODE_KINDS.includes(node.kind), `node ${node.id} has kind ${node.kind}`);
      if (node.kind === 'pr') {
        assert.ok(TURNS.includes(node.turn), `node ${node.id} has turn ${node.turn}`);
        assert.ok(CI_VALUES.includes(node.ci), `node ${node.id} has ci ${node.ci}`);
        for (const review of node.reviews) assert.ok(Object.values(VERDICTS).includes(review.verdict));
      }
      if (node.kind === 'branch') assert.ok(CI_VALUES.includes(node.ci), `branch ${node.id} has ci ${node.ci}`);
      if (node.kind === 'ticket') assert.ok(STATUS_TYPES.includes(node.statusType));
    }
    for (const link of b.links) assert.ok(LINK_KINDS.includes(link.kind), `link ${link.id} has kind ${link.kind}`);
  });

  test(`${name}: every linked node has a link to or from it`, () => {
    for (const node of b.nodes.filter((n) => n.group === 'linked')) {
      assert.ok(linksOf(b, node.id).length > 0, `linked node ${node.id} has no link`);
    }
  });
}

test('every GitHub PR and branch CI value is allowed, and so is every board branch and PR CI value', () => {
  for (const pr of prs) assert.ok(CI_VALUES.includes(pr.ci), `PR ${pr.number} has ci ${pr.ci}`);
  for (const branch of branches) assert.ok(CI_VALUES.includes(branch.ci), `branch ${branch.name} has ci ${branch.ci}`);
  for (const b of Object.values(boards)) {
    for (const node of b.nodes.filter((n) => n.kind === 'branch')) {
      assert.ok(CI_VALUES.includes(node.ci), `branch node ${node.id} has ci ${node.ci}`);
    }
  }
});

// ---- board nodes copy their input records ----

test('every board PR copies its GitHub record', () => {
  for (const node of board.nodes.filter((n) => n.kind === 'pr')) {
    const pr = find(prs, (p) => prIdOf(p) === node.id, `GitHub record for ${node.id}`);
    assert.equal(node.number, pr.number);
    assert.equal(node.title, pr.title);
    assert.equal(node.url, pr.url);
    assert.equal(node.repo, pr.repository.nameWithOwner);
    assert.equal(node.author, pr.author.login);
    assert.equal(node.mine, pr.author.login === viewer);
    assert.equal(node.avatarUrl, pr.author.avatarUrl);
    assert.equal(node.description, pr.bodyText);
    assert.deepEqual(node.labels, pr.labels.nodes);
    assert.equal(node.comments, pr.comments.totalCount);
    assert.equal(node.additions, pr.additions);
    assert.equal(node.deletions, pr.deletions);
    assert.equal(node.updatedAt, pr.updatedAt);
    assert.equal(node.ci, pr.ci);
    assert.equal(node.subgroup, node.group === 'my-prs' ? pr.repository.nameWithOwner : null);
  }
});

test('every board ticket copies its Linear issue', () => {
  for (const node of board.nodes.filter((n) => n.kind === 'ticket')) {
    const issue = find(cycle, (i) => ticketId(i.identifier) === node.id, `Linear issue for ${node.id}`);
    assert.equal(node.identifier, issue.identifier);
    assert.equal(node.title, issue.title);
    assert.equal(node.url, issue.url);
    assert.equal(node.status, issue.state.name);
    assert.equal(node.statusType, issue.state.type);
    assert.equal(node.assignee, issue.assignee ? issue.assignee.name : null);
    assert.equal(node.mine, mine(issue));
    assert.equal(node.priority, issue.priorityLabel);
    assert.deepEqual(node.labels, issue.labels.nodes);
    assert.equal(node.description, issue.description);
    assert.equal(node.avatarUrl, issue.assignee ? issue.assignee.avatarUrl : null);
    assert.equal(node.subgroup, node.group === 'my-tasks' ? issue.state.name : null);
  }
});

test('every board branch copies its branch record', () => {
  for (const node of board.nodes.filter((n) => n.kind === 'branch')) {
    const [repo, ...rest] = node.id.slice('branch:'.length).split(':');
    const branch = find(branches, (b) => b.repository.nameWithOwner === repo && b.name === rest.join(':'), node.id);
    assert.equal(node.repo, repo);
    assert.equal(node.title, branch.name);
    assert.equal(node.ci, branch.ci);
    assert.equal(node.author, branch.headCommit.author.login || branch.headCommit.author.name);
    assert.equal(node.avatarUrl, branch.headCommit.author.avatarUrl);
    assert.equal(node.alreadyMerged, branch.mergedPr !== null);
    const url = branch.mergedPr
      ? branch.mergedPr.url
      : `https://github.com/${repo}/compare/${defaultBranch(repo)}...${branch.name}`;
    assert.equal(node.url, url);
  }
});

// ---- PR turn and reviews, from the timeline ----

test('every board PR turn and approval follow from its GitHub record', () => {
  for (const node of board.nodes.filter((n) => n.kind === 'pr')) {
    const pr = find(prs, (p) => prIdOf(p) === node.id, `GitHub record for ${node.id}`);
    assert.ok(TURN_RULES[node.turn](pr), `${node.id} has turn ${node.turn}, which its record does not give`);
    assert.equal(node.approved, !pr.isDraft && hasApproval(pr), `${node.id} approval differs from its record`);
  }
});

test('every board PR reviews list follows from its GitHub timeline', () => {
  for (const node of board.nodes.filter((n) => n.kind === 'pr')) {
    const pr = find(prs, (p) => prIdOf(p) === node.id, `GitHub record for ${node.id}`);
    assert.deepEqual(node.reviews, expectedReviews(pr), `${node.id} reviews differ from its timeline`);
  }
});

test('each turn value appears on a board PR', () => {
  for (const turn of TURNS) find(board.nodes, (n) => n.kind === 'pr' && n.turn === turn, `turn ${turn}`);
});

test('a draft PR shows turn draft', () => {
  const pr = find(prs, (p) => p.isDraft, 'draft PR');
  assert.equal(nodeOf(board, prIdOf(pr)).turn, 'draft');
});

test('a PR with approval but no CI is ready and approved', () => {
  const pr = find(prs, (p) => p.ci === null && hasApproval(p), 'approval but no CI');
  const node = nodeOf(board, prIdOf(pr));
  assert.equal(node.turn, 'ready');
  assert.equal(node.approved, true);
});

test('a bot review is listed with isBot true and a real login', () => {
  const pr = find(prs, (p) => prReviews(p).some((n) => n.author && n.author.__typename === 'Bot'), 'bot review');
  const bot = prReviews(pr).find((n) => n.author && n.author.__typename === 'Bot');
  const entry = find(nodeOf(board, prIdOf(pr)).reviews, (r) => r.login === bot.author.login, 'bot entry');
  assert.equal(entry.isBot, true);
  assert.notEqual(entry.login, 'ghost');
});

test('a review by a deleted account is listed as ghost with isBot true', () => {
  const pr = find(prs, (p) => prReviews(p).some((n) => n.author === null), 'deleted-account review');
  const entry = find(nodeOf(board, prIdOf(pr)).reviews, (r) => r.login === 'ghost', 'ghost entry');
  assert.equal(entry.isBot, true);
  assert.equal(entry.avatarUrl, null);
});

test('the author replying on their own PR is not listed', () => {
  const pr = find(
    prs,
    (p) => prReviews(p).some((n) => n.author && n.author.login === p.author.login),
    'author reply',
  );
  assert.ok(!nodeOf(board, prIdOf(pr)).reviews.some((r) => r.login === pr.author.login));
});

test('a reviewer who approved after requesting changes is approved', () => {
  const pr = find(
    prs,
    (p) => {
      const last = latestHuman(p);
      return last && last.state === 'APPROVED' && humanReviews(p).some((n) => n.state === 'CHANGES_REQUESTED'
        && Date.parse(n.submittedAt) < Date.parse(last.submittedAt));
    },
    'approval after changes',
  );
  assert.equal(nodeOf(board, prIdOf(pr)).approved, true);
});

test('a push after changes keeps the turn with the reviewer', () => {
  const pr = find(
    prs,
    (p) => {
      const last = latestHuman(p);
      return last && last.state === 'CHANGES_REQUESTED' && pushedAfter(p, last.submittedAt);
    },
    'push after changes',
  );
  assert.equal(nodeOf(board, prIdOf(pr)).turn, 'reviewer');
});

// ---- groups ----

test('each group holds exactly the items the input records put in it', () => {
  const couldReview = [...new Set(cycle
    .filter((i) => i.state.name === 'In Review')
    .flatMap((i) => i.attachments.nodes.map((a) => openByUrl.get(a.url)))
    .filter((p) => p && p.author.login !== viewer)
    .map(prIdOf))];
  const expected = {
    'my-prs': prs.filter((p) => p.author.login === viewer).map(prIdOf),
    'could-review': couldReview,
    'my-tasks': cycle.filter(mine).map((i) => ticketId(i.identifier)),
    'open-todos': cycle.filter((i) => i.state.type === 'unstarted' && i.assignee === null).map((i) => ticketId(i.identifier)),
    'in-review': cycle.filter((i) => i.state.name === 'In Review' && !mine(i)).map((i) => ticketId(i.identifier)),
  };
  for (const [group, ids] of Object.entries(expected)) {
    assert.deepEqual(sorted(board.nodes.filter((n) => n.group === group).map((n) => n.id)), sorted(ids), group);
  }
});

// ---- links, both ways ----

test('ticket-pr links are exactly the Linear attachments between shown tickets and shown PRs', () => {
  const shown = nodeIdsOf(board);
  const expected = [];
  for (const issue of cycle) {
    for (const a of issue.attachments.nodes) {
      const pr = openByUrl.get(a.url);
      if (!pr) continue;
      const s = ticketId(issue.identifier);
      const t = prIdOf(pr);
      if (shown.has(s) && shown.has(t)) expected.push(`ticket-pr|${s}|${t}`);
    }
  }
  assert.deepEqual(sorted(ofKind(board, 'ticket-pr').map(linkKey)), sorted(expected));
});

test('blocked-by links are exactly the blocks relations of shown unfinished tickets, and their blockers are shown', () => {
  const shown = nodeIdsOf(board);
  const expected = [];
  for (const issue of cycle) {
    const s = ticketId(issue.identifier);
    if (!shown.has(s) || finishedType(issue.state.type)) continue;
    for (const r of issue.inverseRelations.nodes.filter((x) => x.type === 'blocks')) {
      expected.push(`blocked-by|${s}|${ticketId(r.issue.identifier)}|${finishedType(r.issue.state.type)}`);
      assert.ok(shown.has(ticketId(r.issue.identifier)), `blocker of ${s} is not shown`);
    }
  }
  assert.deepEqual(sorted(ofKind(board, 'blocked-by').map(linkKey)), sorted(expected));
});

test("stack links are exactly what GitHub's stacks and merge targets give, for shown endpoints", () => {
  assert.deepEqual(sorted(ofKind(board, 'stack').map(linkKey)), expectedStackKeys(nodeIdsOf(board)));
});

test("every GitHub stack's size matches its entries, and each entry is an open PR in the same repository", () => {
  for (const pr of prs.filter((p) => p.stack)) {
    const repo = pr.repository.nameWithOwner;
    assert.equal(pr.stack.size, pr.stack.entries.length, `stack ${pr.stack.number} size`);
    for (const e of pr.stack.entries) {
      find(prs, (q) => q.number === e.pullRequest.number && q.repository.nameWithOwner === repo, `entry ${e.pullRequest.number}`);
    }
  }
});

test('stack links stay inside one repository', () => {
  for (const link of ofKind(board, 'stack')) {
    assert.equal(repoOfId(link.source), repoOfId(link.target), `link ${link.id} crosses repositories`);
  }
});

test('no link appears twice', () => {
  for (const b of Object.values(boards)) {
    const keys = b.links.map(linkKey);
    assert.equal(new Set(keys).size, keys.length);
  }
});

// ---- named cases, each starting from its input record ----

test('a stack known only from merge targets: a PR with no GitHub stack links to the PR it merges into', () => {
  const pr = find(
    prs,
    (p) => p.stack === null && openHead(p.repository.nameWithOwner, p.baseRefName),
    'merge-target-only stack',
  );
  const head = openHead(pr.repository.nameWithOwner, pr.baseRefName);
  assert.deepEqual(ofKind(board, 'stack').filter((l) => l.source === prIdOf(pr)).map((l) => l.target), [prIdOf(head)]);
});

test("a stack known only from GitHub's stack: the PR links to the entry directly below it", () => {
  const pr = find(
    prs,
    (p) => p.stack && !openHead(p.repository.nameWithOwner, p.baseRefName)
      && [...p.stack.entries].sort((a, b) => a.position - b.position)[0].pullRequest.number !== p.number,
    "GitHub-only stack",
  );
  const repo = pr.repository.nameWithOwner;
  const entries = [...pr.stack.entries].sort((a, b) => a.position - b.position);
  const index = entries.findIndex((e) => e.pullRequest.number === pr.number);
  assert.deepEqual(ofKind(board, 'stack').filter((l) => l.source === prIdOf(pr)).map((l) => l.target),
    [prId(repo, entries[index - 1].pullRequest.number)]);
});

test('a stack known from both sources is linked once', () => {
  const pr = find(prs, (p) => p.stack && openHead(p.repository.nameWithOwner, p.baseRefName), 'stack from both');
  const head = openHead(pr.repository.nameWithOwner, pr.baseRefName);
  assert.deepEqual(ofKind(board, 'stack').filter((l) => l.source === prIdOf(pr)).map((l) => l.target), [prIdOf(head)]);
});

test("somebody else's PR pulled in by a stack is linked and extra", () => {
  const pr = find(
    prs,
    (p) => p.author.login !== viewer && prs.some((q) => q.author.login === viewer
      && q.repository.nameWithOwner === p.repository.nameWithOwner && q.baseRefName === p.headRefName),
    "somebody else's PR in a stack",
  );
  const node = nodeOf(board, prIdOf(pr));
  assert.equal(node.group, 'linked');
  assert.equal(node.extra, true);
});

test('a base branch without a PR is shown and linked from the PR that merges into it', () => {
  const pr = find(
    prs,
    (p) => p.author.login === viewer && snapshotBranch(p.repository.nameWithOwner, p.baseRefName)
      && snapshotBranch(p.repository.nameWithOwner, p.baseRefName).mergedPr === null
      && !openHead(p.repository.nameWithOwner, p.baseRefName),
    'base branch without a PR',
  );
  const id = branchId(pr.repository.nameWithOwner, pr.baseRefName);
  assert.equal(nodeOf(board, id).alreadyMerged, false);
  assert.ok(ofKind(board, 'stack').some((l) => l.source === prIdOf(pr) && l.target === id));
});

test('a base branch whose PR was already merged is shown as alreadyMerged, linking to the merged PR', () => {
  const pr = find(
    prs,
    (p) => snapshotBranch(p.repository.nameWithOwner, p.baseRefName)?.mergedPr,
    'base branch already merged',
  );
  const id = branchId(pr.repository.nameWithOwner, pr.baseRefName);
  const node = nodeOf(board, id);
  assert.equal(node.alreadyMerged, true);
  assert.equal(node.url, snapshotBranch(pr.repository.nameWithOwner, pr.baseRefName).mergedPr.url);
  assert.ok(ofKind(board, 'stack').some((l) => l.source === prIdOf(pr) && l.target === id));
});

test('the same branch name and PR number in two repositories are not linked to each other', () => {
  const engine = find(prs, (p) => p.number === 122 && p.repository.nameWithOwner === 'acme/engine', 'engine PR 122');
  const rocket = find(prs, (p) => p.number === 122 && p.repository.nameWithOwner === 'acme/rocket', 'rocket PR 122');
  assert.equal(engine.baseRefName, rocket.baseRefName, 'the fixture reuses one branch name');
  const engineBranch = branchId('acme/engine', engine.baseRefName);
  const rocketBranch = branchId('acme/rocket', rocket.baseRefName);
  assert.ok(ofKind(board, 'stack').some((l) => l.source === prIdOf(engine) && l.target === engineBranch));
  assert.ok(ofKind(board, 'stack').some((l) => l.source === prIdOf(rocket) && l.target === rocketBranch));
  assert.ok(!ofKind(board, 'stack').some((l) => l.source === prIdOf(engine) && l.target === rocketBranch));
  assert.ok(!ofKind(board, 'stack').some((l) => l.source === prIdOf(rocket) && l.target === engineBranch));
});

test('a base branch with no shown PR is left out', () => {
  const shown = nodeIdsOf(board);
  const pr = find(
    prs,
    (p) => !shown.has(prIdOf(p)) && snapshotBranch(p.repository.nameWithOwner, p.baseRefName),
    'unshown PR with a base branch',
  );
  assert.equal(nodeOf(board, branchId(pr.repository.nameWithOwner, pr.baseRefName)), undefined);
});

test('a ticket with two PRs has two ticket-pr links', () => {
  const issue = find(
    cycle,
    (i) => i.attachments.nodes.filter((a) => openByUrl.has(a.url)).length >= 2,
    'ticket with two PRs',
  );
  const links = ofKind(board, 'ticket-pr').filter((l) => l.source === ticketId(issue.identifier));
  assert.equal(links.length, issue.attachments.nodes.filter((a) => openByUrl.has(a.url)).length);
});

test('a PR on two tickets has two ticket-pr links', () => {
  const pr = find(
    prs,
    (p) => cycle.filter((i) => i.attachments.nodes.some((a) => a.url === p.url)).length >= 2,
    'PR on two tickets',
  );
  const links = ofKind(board, 'ticket-pr').filter((l) => l.target === prIdOf(pr));
  assert.equal(links.length, cycle.filter((i) => i.attachments.nodes.some((a) => a.url === pr.url)).length);
});

test('a ticket whose attachment is a merged PR is shown with no link to it', () => {
  const merged = branches.find((b) => b.mergedPr).mergedPr;
  const issue = find(
    cycle,
    (i) => i.attachments.nodes.some((a) => a.url === merged.url),
    'ticket with a merged PR',
  );
  const id = ticketId(issue.identifier);
  assert.ok(nodeOf(board, id), 'the ticket is shown');
  assert.equal(linksOf(board, id).filter((l) => l.kind === 'ticket-pr').length, 0);
});

test('an In Review ticket without a PR is shown with no ticket-pr link', () => {
  const issue = find(
    cycle,
    (i) => i.state.name === 'In Review' && !i.attachments.nodes.some((a) => openByUrl.has(a.url)),
    'In Review ticket without a PR',
  );
  const id = ticketId(issue.identifier);
  assert.equal(nodeOf(board, id).group, 'in-review');
  assert.equal(linksOf(board, id).filter((l) => l.kind === 'ticket-pr').length, 0);
});

test('an unfinished blocker of a shown unfinished ticket is linked with resolved false', () => {
  const issue = find(
    cycle,
    (i) => !finishedType(i.state.type) && i.inverseRelations.nodes.some((r) => r.type === 'blocks'
      && !finishedType(r.issue.state.type)),
    'unfinished blocker',
  );
  const rel = issue.inverseRelations.nodes.find((r) => r.type === 'blocks' && !finishedType(r.issue.state.type));
  const s = ticketId(issue.identifier);
  const t = ticketId(rel.issue.identifier);
  assert.ok(board.links.some((l) => l.kind === 'blocked-by' && l.source === s && l.target === t && l.resolved === false));
  assert.ok(nodeOf(board, t), 'the blocker is shown');
});

test('a finished blocker of a shown unfinished ticket is linked with resolved true', () => {
  const issue = find(
    cycle,
    (i) => !finishedType(i.state.type) && i.inverseRelations.nodes.some((r) => r.type === 'blocks'
      && finishedType(r.issue.state.type)),
    'finished blocker',
  );
  const rel = issue.inverseRelations.nodes.find((r) => r.type === 'blocks' && finishedType(r.issue.state.type));
  const s = ticketId(issue.identifier);
  const t = ticketId(rel.issue.identifier);
  assert.ok(board.links.some((l) => l.kind === 'blocked-by' && l.source === s && l.target === t && l.resolved === true));
  assert.ok(nodeOf(board, t), 'the finished blocker is shown');
});

test('a blocker of a finished ticket is not shown, while the finished ticket is', () => {
  const issue = find(
    cycle,
    (i) => finishedType(i.state.type) && i.inverseRelations.nodes.some((r) => r.type === 'blocks'),
    'blocker of a finished ticket',
  );
  assert.ok(nodeOf(board, ticketId(issue.identifier)), 'the finished ticket is shown');
  const rel = issue.inverseRelations.nodes.find((r) => r.type === 'blocks');
  assert.equal(nodeOf(board, ticketId(rel.issue.identifier)), undefined, 'the blocker must not be shown');
});

test('a related link between two tickets does not appear on the board', () => {
  const issue = find(cycle, (i) => i.relations.nodes.some((r) => r.type === 'related'), 'related tickets');
  const other = issue.relations.nodes.find((r) => r.type === 'related').relatedIssue.identifier;
  const s = ticketId(issue.identifier);
  const t = ticketId(other);
  assert.ok(nodeOf(board, s) && nodeOf(board, t), 'both tickets are shown');
  assert.equal(board.links.filter((l) => (l.source === s && l.target === t) || (l.source === t && l.target === s)).length, 0);
});

test('an unassigned todo is in open-todos', () => {
  const issue = find(cycle, (i) => i.state.type === 'unstarted' && i.assignee === null, 'unassigned todo');
  assert.equal(nodeOf(board, ticketId(issue.identifier)).group, 'open-todos');
});

test('my todo is in my-tasks only', () => {
  const issue = find(cycle, (i) => mine(i) && i.state.type === 'unstarted', 'my todo');
  assert.equal(nodeOf(board, ticketId(issue.identifier)).group, 'my-tasks');
});

test("somebody else's todo is not shown", () => {
  const issue = find(
    cycle,
    (i) => i.state.type === 'unstarted' && i.assignee !== null && i.assignee.id !== viewerId,
    "someone else's todo",
  );
  assert.equal(nodeOf(board, ticketId(issue.identifier)), undefined);
});

// ---- degraded boards ----

test('with no Linear snapshot the board keeps the GitHub nodes, drops every ticket, and says why', () => {
  assert.equal(boardNoLinear.sources.linear.fetchedAt, null);
  assert.equal(typeof boardNoLinear.sources.linear.error, 'string');
  assert.ok(boardNoLinear.sources.linear.error.length > 0);
  assert.equal(boardNoLinear.nodes.filter((n) => n.kind === 'ticket').length, 0);
  assert.equal(boardNoLinear.links.filter((l) => l.kind !== 'stack').length, 0);
  const expectedIds = board.nodes.filter((n) => n.kind !== 'ticket' && n.id !== 'pr:acme/rocket#301').map((n) => n.id);
  assert.deepEqual(sorted(boardNoLinear.nodes.map((n) => n.id)), sorted(expectedIds));
  for (const node of boardNoLinear.nodes) assert.deepEqual(node, nodeOf(board, node.id));
  assert.deepEqual(boardNoLinear.links, ofKind(board, 'stack'));
});

test('with a stale Linear snapshot the board keeps the old data and shows the error', () => {
  assert.deepEqual(boardStale.nodes, board.nodes);
  assert.deepEqual(boardStale.links, board.links);
  assert.equal(boardStale.sources.linear.fetchedAt, board.sources.linear.fetchedAt);
  assert.equal(typeof boardStale.sources.linear.error, 'string');
});
