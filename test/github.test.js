import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { fetchGithub } from '../src/sources/github.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/github.json', import.meta.url), 'utf8'));
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const NO_MORE = { hasNextPage: false, endCursor: null };
const ORIGIN = 'https://api.github.com';

const NO_CHECKS = { passed: 0, skipped: 0, failed: [], failedCount: 0, running: [], runningCount: 0 };
// Database ids grow with each run, as GitHub's do, so a later call of checkRun has a larger id.
let runIds = 0;
// The suite of a check run that a workflow made, as GitHub's checkSuite gives it: the app and the workflow run.
const APP = { slug: 'github-actions', name: 'GitHub Actions', databaseId: 15 };
const inWorkflow = (name, event, workflowId = 1) => ({ app: APP, workflowRun: { event, workflow: { databaseId: workflowId, name } } });
// The suite of a check run that an app made without a workflow run: the app is the only name it has.
const fromApp = (slug, name) => ({ app: { slug, name, databaseId: 9 }, workflowRun: null });
// A check run whose app GitHub did not give, with or without a workflow run.
const NO_APP = { app: null, workflowRun: null };
const NO_APP_IN_WORKFLOW = { app: null, workflowRun: { event: 'push', workflow: { databaseId: 1, name: 'CI' } } };
const DEFAULT_SUITE = inWorkflow('CI', 'push', 1);
const checkRun = (name, status, conclusion = null, databaseId = (runIds += 1), checkSuite = DEFAULT_SUITE) => ({
  __typename: 'CheckRun', databaseId, name, status, conclusion, checkSuite,
});
const statusContext = (context, state, createdAt = '2026-12-16T10:00:00Z') => ({ __typename: 'StatusContext', context, state, createdAt });

// The rollup a fixture's `ci` and `checks` stand for. Each passed, skipped, failed or running check is one node.
function rollupFromChecks(state, checks) {
  if (state === null) return null;
  const { passed, skipped, failed, running } = checks ?? NO_CHECKS;
  const nodes = [
    ...Array.from({ length: passed }, (_, i) => checkRun(`passed-${i}`, 'COMPLETED', 'SUCCESS')),
    ...Array.from({ length: skipped }, (_, i) => checkRun(`skipped-${i}`, 'COMPLETED', 'SKIPPED')),
    ...failed.map((n) => checkRun(n, 'COMPLETED', 'FAILURE')),
    ...running.map((n) => checkRun(n, 'IN_PROGRESS')),
  ];
  return { state, contexts: { pageInfo: NO_MORE, nodes } };
}

// A commit's checks, given a page at a time. The rollup holds the first page. The later pages are the fake's
// `more.checks` for the commit: `later` is in the form takePage reads.
function checksPaged(state, pages) {
  const cursor = (i) => `k${i}`;
  const rollup = {
    state,
    contexts: { pageInfo: { hasNextPage: pages.length > 1, endCursor: cursor(1) }, nodes: pages[0] },
  };
  const later = pages.slice(1).map((nodes, i) => ({
    after: cursor(i + 1),
    page: { pageInfo: { hasNextPage: i + 2 < pages.length, endCursor: cursor(i + 2) }, nodes },
  }));
  return { rollup, later };
}

// One PR whose head commit has these check pages. The fake's `more` carries the later pages.
function prWithChecks(state, pages, number = 301) {
  const id = `COMMIT_pages_${number}`;
  const { rollup, later } = checksPaged(state, pages);
  const pr = { ...toNode(fixture.prs[0]), id: `PR_${number}`, number, commits: { nodes: [{ commit: { id, statusCheckRollup: rollup } }] } };
  return { pr, more: { checks: { [id]: later } } };
}

// The GraphQL shape of a fixture PR, so the fetcher's mapping is tested against the fixture's values.
// shortcut: the fixture has no isCrossRepository yet, so it defaults to false here. Drop this once the fixture has it.
const toNode = (pr) => ({
  id: `PR_${pr.repository.nameWithOwner}#${pr.number}`,
  state: 'OPEN',
  number: pr.number,
  title: pr.title,
  url: pr.url,
  bodyText: pr.bodyText,
  isDraft: pr.isDraft,
  createdAt: pr.createdAt,
  updatedAt: pr.updatedAt,
  additions: pr.additions,
  deletions: pr.deletions,
  baseRefName: pr.baseRefName,
  headRefName: pr.headRefName,
  isCrossRepository: pr.isCrossRepository ?? false,
  mergeable: pr.conflicts ? 'CONFLICTING' : 'MERGEABLE',
  headRefOid: `HEAD_${pr.number}`,
  author: pr.author,
  comments: { totalCount: pr.comments.totalCount, pageInfo: NO_MORE, nodes: pr.commentAuthors.map((author) => ({ author })) },
  labels: pr.labels,
  repository: pr.repository,
  autoMergeRequest: pr.autoMerge ? { enabledAt: '2026-12-20T10:05:00Z' } : null,
  commits: { nodes: [{ commit: { id: `COMMIT_${pr.repository.nameWithOwner}#${pr.number}`, statusCheckRollup: rollupFromChecks(pr.ci, pr.checks) } }] },
  timelineItems: { pageInfo: NO_MORE, nodes: pr.timelineItems.nodes },
  stack: pr.stack && {
    number: pr.stack.number,
    size: pr.stack.size,
    baseRefName: pr.stack.baseRefName,
    entries: { pageInfo: NO_MORE, nodes: pr.stack.entries },
  },
});

// The git service as the refresh sees it: the files for each head commit it is asked about, and a log of the items.
// A head with no entry gives null, as git does for a PR it cannot work out, and so does a PR with no base tip.
function fakeFiles(byHead = {}, { fail = false } = {}) {
  const log = { asks: [] };
  return {
    log,
    filesOf: async (items) => {
      log.asks.push(...items);
      if (fail) throw new Error('git broke');
      return items.map((item) => (item.baseSha === null ? null : byHead[item.headSha] ?? null));
    },
  };
}
// The fixture's conflicting PR (#121) has the files its `conflicts` says.
const FIXTURE_FILES = { HEAD_121: ['docs/setup.md', 'src/api/client.js'] };

// Hands out the next queued page for a PR, and only if it is asked with the cursor the previous page gave.
function takePage(queues, id, cursor) {
  const next = (queues[id] ?? []).shift();
  if (!next) throw new Error(`fake GitHub has no page left for ${id}`);
  if (next.after !== cursor) throw new Error(`page for ${id} was asked with cursor ${cursor}, expected ${next.after}`);
  return next.page;
}

// Fake GitHub.
// - `nodes`: GraphQL PR nodes. `isCrossRepository` is served only if the search query asks for it.
// - `branches`: fixture branches.
// - `activity`: repo -> push events, newest first. The fake filters by `ref` as GitHub does, and pages by `pageSize`.
// - `more`: later timeline, stack and comment pages by PR id.
// Search serves pages of the size the query asks for. It fails for a size over 20, or for a cursor it did not give,
// or for a query that does not use its cursor.
// The PR fields the fake gives only when the query's selection names them, so a query that leaves one out gets none.
// Fields not listed here (commits, timelineItems, stack) are always given.
const ASKABLE = ['id', 'state', 'number', 'title', 'url', 'bodyText', 'isDraft', 'createdAt', 'updatedAt', 'additions',
  'deletions', 'baseRefName', 'headRefName', 'isCrossRepository', 'author', 'comments', 'labels', 'repository', 'autoMergeRequest'];
const project = (node, selection) => Object.fromEntries(Object.entries(node)
  .filter(([k]) => !ASKABLE.includes(k) || new RegExp(`\\b${k}\\b`).test(selection)));

// The comments a query must ask for, on the first page and on a later one. Whitespace may differ.
const commentFields = (args) => new RegExp(`comments\\(${args}\\)\\s*\\{\\s*totalCount\\s+pageInfo\\s*\\{\\s*hasNextPage\\s+endCursor\\s*\\}\\s*nodes\\s*\\{\\s*author\\s*\\{\\s*__typename\\s+login\\s*\\}\\s*\\}\\s*\\}`);
const FIRST_COMMENTS = commentFields('first:\\s*100');
const LATER_COMMENTS = commentFields('first:\\s*100,\\s*after:\\s*\\$cursor');
// Arguments in a query's text are skipped when the fake reads its fields.
function skipArgs(s, pos) {
  let i = pos;
  while (/\s/.test(s[i])) i += 1;
  if (s[i] !== '(') return pos;
  let depth = 0;
  for (; i < s.length; i += 1) {
    if (s[i] === '(') depth += 1;
    else if (s[i] === ')') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  throw new Error('unbalanced arguments in the query');
}
function parseSet(s, start) {
  const items = [];
  let pos = start;
  for (;;) {
    while (pos < s.length && /[\s,]/.test(s[pos])) pos += 1;
    if (s[pos] === '}') return { items, pos: pos + 1 };
    if (s.startsWith('...', pos)) {
      const frag = /^\.\.\.\s*on\s+(\w+)\s*\{/.exec(s.slice(pos, pos + 80));
      if (!frag) throw new Error(`cannot read the fragment at ${pos}`);
      const inner = parseSet(s, pos + frag[0].length);
      items.push({ frag: frag[1], sel: inner.items });
      pos = inner.pos;
      continue;
    }
    const field = /^\w+/.exec(s.slice(pos, pos + 80));
    if (!field) throw new Error(`cannot read the query at ${pos}`);
    pos = skipArgs(s, pos + field[0].length);
    while (/\s/.test(s[pos])) pos += 1;
    let sel = null;
    if (s[pos] === '{') {
      const inner = parseSet(s, pos + 1);
      sel = inner.items;
      pos = inner.pos;
    }
    items.push({ name: field[0], sel });
  }
}
// Gives back a value with only the fields a selection asks for. A selected field the fake does not have is an error,
// so a test cannot pass by leaving out a field the code reads. A fragment applies to nodes of its type only.
// A value with no __typename is read as any fragment's type: a fragment's field it lacks is left out, not an error.
function onlySelected(value, sel, untyped = false) {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => onlySelected(v, sel));
  const out = {};
  for (const item of sel) {
    if (item.frag) {
      if (value.__typename === item.frag) Object.assign(out, onlySelected(value, item.sel));
      else if (value.__typename === undefined) Object.assign(out, onlySelected(value, item.sel, true));
      continue;
    }
    if (item.name === '__typename') {
      out.__typename = value.__typename;
      continue;
    }
    if (!(item.name in value)) {
      if (untyped) continue;
      throw new Error(`fake GitHub has no ${item.name} for ${value.__typename ?? 'this value'}`);
    }
    out[item.name] = item.sel ? onlySelected(value[item.name], item.sel) : value[item.name];
  }
  return out;
}
// Every answer is cut to what its query asks for, at every level, as GitHub gives only the fields asked for. The body
// of a query starts at its first brace: the variables in brackets hold no braces.
function projectTo(query, data) {
  return onlySelected(data, parseSet(query, query.indexOf('{') + 1).items);
}

// The base tip is TIP_<branch> unless `tips` says otherwise for "owner/name branch". `failTips` fails the tips request.
// tipsQuery's aliases (tip0, tip1, ...) mark it, and its answer is not projected, as the blob query's was not.
const TIPS_ALIAS = /\btip\d+: repository/;
function fakeGithub({ nodes, issueCount, branches = [], activity = {}, pageSize = 100, failRef = null, failChecks = [], mergedPulls = {}, more = { timelines: {}, stacks: {}, comments: {} }, tips = {}, failTips = false }) {
  const log = { searchFirst: [], branchAsks: [], mergedFirst: [], restPaths: [], tipAsks: [], rechecks: [], checkPages: 0, inFlight: 0, maxInFlight: 0 };
  let searchExpect = null;
  const answer = async (query, vars = {}) => {
    if (TIPS_ALIAS.test(query)) {
      log.tipAsks.push(query.match(/tip\d+: repository/g).length);
      if (failTips) throw new Error('GitHub answered 502');
      const found = {};
      for (const m of query.matchAll(/tip(\d+): repository/g)) {
        const i = m[1];
        const repo = `${vars[`o${i}`]}/${vars[`n${i}`]}`;
        const branch = vars[`q${i}`].replace('refs/heads/', '');
        found[`tip${i}`] = { ref: { target: { oid: tips[`${repo} ${branch}`] ?? `TIP_${branch}` } } };
      }
      return found;
    }
    if (query.includes('search(')) {
      if (!query.includes('after: $cursor')) throw new Error('search query does not use its cursor');
      const first = Number(query.match(/search\([^)]*first: (\d+)/)[1]);
      log.searchFirst.push(first);
      if (first > 100) throw new Error(`search asked for ${first} PRs in one page`);
      if (vars.cursor !== searchExpect) throw new Error(`search asked with cursor ${vars.cursor}, expected ${searchExpect}`);
      const start = Number(vars.cursor ?? 0);
      const end = Math.min(start + first, nodes.length);
      searchExpect = String(end);
      const selection = query.slice(query.indexOf('nodes {'));
      return {
        viewer: { login: 'me-user' },
        search: {
          issueCount: issueCount ?? nodes.length,
          pageInfo: { hasNextPage: end < nodes.length, endCursor: String(end) },
          nodes: nodes.slice(start, end).map((n) => project(n, selection)),
        },
      };
    }
    if (query.includes('nodes(ids') && !query.includes('commits(')) {
      // The second ask for mergeable: only that field, and the later answer the node has for it.
      log.rechecks.push(vars.ids);
      // The later state of each node: any of these may have changed since the listing (the *Later fields).
      return { nodes: vars.ids.map((id) => { const n = nodes.find((x) => x.id === id); return n && {
        id,
        state: n.stateLater ?? n.state,
        headRefOid: n.headLater ?? n.headRefOid,
        baseRefName: n.baseLater ?? n.baseRefName,
        mergeable: n.mergeableLater ?? n.mergeable,
      }; }) };
    }
    if (query.includes('nodes(ids')) {
      if (!FIRST_COMMENTS.test(query)) throw new Error('details query does not ask for the comment fields');
      // A PR id the fake does not have answers null, as GitHub does for one that is gone.
      const selection = query.slice(query.indexOf('nodes(ids'), query.indexOf('commits('));
      return { nodes: vars.ids.map((id) => { const n = nodes.find((x) => x.id === id); return n ? project(n, selection) : null; }) };
    }
    if (query.includes('ref(qualifiedName')) {
      const repo = `${vars.owner}/${vars.name}`;
      log.branchAsks.push(`${repo} ${vars.branch}`);
      const found = branches.find((b) => b.repository.nameWithOwner === repo && b.name === vars.branch);
      const author = found?.headCommit.author;
      // Merged PRs come newest first. The fake answers the page size asked for, and the field only if asked for.
      const first = Number(query.match(/pullRequests\([^)]*first: (\d+)/)[1]);
      log.mergedFirst.push(first);
      const pulls = mergedPulls[`${repo} ${vars.branch}`] ?? (found?.mergedPr ? [{ ...found.mergedPr, isCrossRepository: false }] : []);
      const withField = query.includes('isCrossRepository');
      const mergedNodes = pulls.slice(0, first).map((p) => {
        if (withField) return p;
        const copy = { ...p };
        delete copy.isCrossRepository;
        return copy;
      });
      return {
        repository: {
          ref: found && {
            target: {
              id: `COMMIT_branch_${vars.branch}`,
              message: found.headCommit.message,
              author: { name: author.name, user: author.login ? { login: author.login, avatarUrl: author.avatarUrl } : null },
              committedDate: found.headCommit.committedDate,
              statusCheckRollup: found.rollup ?? rollupFromChecks(found.ci, found.checks),
            },
          },
          pullRequests: { nodes: mergedNodes },
        },
      };
    }
    if (query.includes('timelineItems(first: 100, after')) {
      if (!query.includes('after: $cursor')) throw new Error('timeline query does not use its cursor');
      return { node: { timelineItems: takePage(more.timelines, vars.id, vars.cursor) } };
    }
    if (query.includes('entries(first: 100, after')) {
      if (!query.includes('after: $cursor')) throw new Error('stack query does not use its cursor');
      return { node: { stack: { entries: takePage(more.stacks, vars.id, vars.cursor) } } };
    }
    if (query.includes('comments(first: 100, after')) {
      if (!LATER_COMMENTS.test(query)) throw new Error('comments page does not ask for the comment fields');
      return { node: { comments: takePage(more.comments, vars.id, vars.cursor) } };
    }
    if (query.includes('node(id: $id) { ... on Commit')) {
      if (!query.includes('contexts(first: 100, after: $cursor)')) throw new Error('checks query does not use its cursor');
      log.checkPages += 1;
      if (failChecks.includes(vars.id)) throw new Error('GitHub answered 502');
      return { node: { statusCheckRollup: { contexts: takePage(more.checks ?? {}, vars.id, vars.cursor) } } };
    }
    throw new Error(`fake GitHub has no answer for: ${query.slice(0, 60)}`);
  };
  const rest = async (path) => {
    log.restPaths.push(path);
    log.inFlight += 1;
    log.maxInFlight = Math.max(log.maxInFlight, log.inFlight);
    await delay(5);
    log.inFlight -= 1;
    const url = new URL(path, ORIGIN);
    if (url.searchParams.get('per_page') !== '100') throw new Error('activity asked without per_page=100');
    const repo = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\//)[1];
    const ref = url.searchParams.get('ref');
    if (ref === failRef) throw new Error('activity failed');
    const events = (activity[repo] ?? []).filter((e) => ref === null || e.ref === ref);
    const page = Number(url.searchParams.get('page') ?? 1);
    const start = (page - 1) * pageSize;
    const data = events.slice(start, start + pageSize);
    let next = null;
    if (start + pageSize < events.length) {
      const following = new URL(path, ORIGIN);
      following.searchParams.set('page', String(page + 1));
      next = following.href;
    }
    return { data, next };
  };
  // What the code asks for is all the fake gives back, on the list, the branch and every later page.
  // The tips query has aliases, which the projection does not read: its answer is given as it is.
  const graphql = async (query, vars = {}) => (TIPS_ALIAS.test(query) ? answer(query, vars) : projectTo(query, await answer(query, vars)));
  return { graphql, rest, log };
}

const push = (ref, timestamp) => ({ activity_type: 'push', ref: `refs/heads/${ref}`, timestamp });

const pushEvents = (repo, prs) => prs
  .filter((pr) => pr.repository.nameWithOwner === repo)
  .flatMap((pr) => pr.pushes.map((timestamp) => push(pr.headRefName, timestamp)))
  .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

const activityPath = (repo, branch) => `/repos/${repo}/activity?per_page=100&ref=${encodeURIComponent(`refs/heads/${branch}`)}`;
const nextOf = (path, page) => {
  const url = new URL(path, ORIGIN);
  url.searchParams.set('page', String(page));
  return url.href;
};

test('the snapshot built from the fixture data equals the fixture, and the list is asked for 100 at a time', async () => {
  const api = fakeGithub({
    nodes: fixture.prs.map(toNode),
    branches: fixture.branches,
    activity: {
      'acme/rocket': [{ activity_type: 'branch_creation', ref: 'refs/heads/new-thing', timestamp: '2026-12-21T00:00:00Z' },
        ...pushEvents('acme/rocket', fixture.prs)],
      'acme/engine': pushEvents('acme/engine', fixture.prs),
    },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: fakeFiles(FIXTURE_FILES) });

  assert.match(snapshot.fetchedAt, ISO);
  assert.deepEqual({ ...snapshot, fetchedAt: null }, {
    ...fixture,
    fetchedAt: null,
    prs: fixture.prs.map((pr) => ({ isCrossRepository: false, ...pr })),
  });
  assert.deepEqual(api.log.searchFirst, [100]);
});

test('a branch is asked for only when no open PR has it as head, and not for the default branch', async () => {
  const api = fakeGithub({ nodes: fixture.prs.map(toNode), branches: fixture.branches });

  await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(api.log.branchAsks, [
    'acme/rocket feat/old-api',
    'acme/rocket feat/done-thing',
    'acme/rocket feat/stale',
    'acme/engine feat/old-api',
  ]);
});

test('pushes are asked for each head branch, by ref, with the ref encoded in the URL', async () => {
  const pr = { ...toNode(fixture.prs[0]), createdAt: '2026-12-14T09:00:00Z', headRefName: 'feat/x#1' };
  const api = fakeGithub({
    nodes: [pr],
    activity: { 'acme/rocket': [push('feat/x#1', '2026-12-16T10:00:00Z'), push('other', '2026-12-15T10:00:00Z')] },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(api.log.restPaths, ['/repos/acme/rocket/activity?per_page=100&ref=refs%2Fheads%2Ffeat%2Fx%231']);
  assert.deepEqual(snapshot.prs[0].pushes, ['2026-12-16T10:00:00Z']);
});

test('a head branch with more pushes than one page is read page by page, and stops before the PR was created', async () => {
  const pr = { ...toNode(fixture.prs[0]), createdAt: '2026-12-14T09:00:00Z', headRefName: 'feature-x' };
  const api = fakeGithub({
    nodes: [pr],
    pageSize: 2,
    activity: {
      'acme/rocket': [
        push('feature-x', '2026-12-16T10:00:00Z'),
        push('feature-x', '2026-12-15T10:00:00Z'),
        push('feature-x', '2026-12-14T10:00:00Z'),
        push('feature-x', '2026-12-13T10:00:00Z'),
        push('feature-x', '2026-12-01T10:00:00Z'),
      ],
    },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  const first = activityPath('acme/rocket', 'feature-x');
  assert.deepEqual(api.log.restPaths, [first, nextOf(`https://api.github.com${first}`, 2)]);
  assert.deepEqual(snapshot.prs[0].pushes, ['2026-12-14T10:00:00Z', '2026-12-15T10:00:00Z', '2026-12-16T10:00:00Z']);
});

test('two open PRs with one head branch share one set of requests, which reach back to the older one', async () => {
  const older = { ...toNode(fixture.prs[0]), id: 'PR_older', number: 202, headRefName: 'feature-x', baseRefName: 'feat/z', createdAt: '2026-12-14T09:00:00Z' };
  const newer = { ...toNode(fixture.prs[0]), id: 'PR_newer', number: 201, headRefName: 'feature-x', createdAt: '2026-12-16T09:00:00Z' };
  const api = fakeGithub({
    nodes: [newer, older],
    pageSize: 2,
    activity: {
      'acme/rocket': [
        push('feature-x', '2026-12-16T10:00:00Z'),
        push('feature-x', '2026-12-15T10:00:00Z'),
        push('feature-x', '2026-12-14T10:00:00Z'),
        push('feature-x', '2026-12-13T10:00:00Z'),
      ],
    },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  const first = activityPath('acme/rocket', 'feature-x');
  assert.deepEqual(api.log.restPaths, [first, nextOf(`https://api.github.com${first}`, 2)]);
  const pushesOf = (number) => snapshot.prs.find((p) => p.number === number).pushes;
  assert.deepEqual(pushesOf(201), ['2026-12-14T10:00:00Z', '2026-12-15T10:00:00Z', '2026-12-16T10:00:00Z']);
  assert.deepEqual(pushesOf(202), ['2026-12-14T10:00:00Z', '2026-12-15T10:00:00Z', '2026-12-16T10:00:00Z']);
});

test('at most 8 activity requests are in flight at once, and every head branch is still asked', async () => {
  const nodes = Array.from({ length: 10 }, (_, i) => ({
    ...toNode(fixture.prs[0]),
    id: `PR_${i}`,
    number: 300 + i,
    headRefName: `branch-${i}`,
    createdAt: '2026-12-14T09:00:00Z',
  }));
  const api = fakeGithub({ nodes, activity: {} });

  await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  const expected = nodes.map((n) => activityPath('acme/rocket', n.headRefName)).sort();
  assert.deepEqual(api.log.restPaths.slice().sort(), expected);
  assert.equal(api.log.maxInFlight, 8);
});

test('after one activity request fails, no other branch starts and no next page is read, and the error waits for the rest', async () => {
  const heads = ['fail', ...Array.from({ length: 9 }, (_, i) => `b-${i + 1}`)];
  const nodes = heads.map((name, i) => ({
    ...toNode(fixture.prs[0]),
    id: `PR_${i}`,
    number: 400 + i,
    headRefName: name,
    createdAt: '2026-12-14T09:00:00Z',
  }));
  const events = heads.slice(1).flatMap((name) => Array.from({ length: 10 }, () => push(name, '2026-12-15T10:00:00Z')));
  const api = fakeGithub({ nodes, pageSize: 2, failRef: 'refs/heads/fail', activity: { 'acme/rocket': events } });

  await assert.rejects(fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest }), /activity failed/);

  assert.equal(api.log.inFlight, 0);
  const atReject = api.log.restPaths.length;
  await delay(30);
  assert.equal(api.log.restPaths.length, atReject);
  assert.equal(atReject, 8, 'the first eight branches, one request each');
  assert.ok(!api.log.restPaths.some((p) => /[?&]page=/.test(p)), 'no next page was read');
  assert.ok(!api.log.restPaths.some((p) => p.includes('b-8') || p.includes('b-9')), 'no new branch started');
});

test('a fork PR has no pushes, its head branch is never asked for, and its head does not cover a base branch', async () => {
  const fork = { ...toNode(fixture.prs[0]), id: 'PR_fork', number: 500, headRefName: 'feat/x', baseRefName: 'feat/y', isCrossRepository: true, createdAt: '2026-12-10T09:00:00Z' };
  const own = { ...toNode(fixture.prs[0]), id: 'PR_own', number: 501, headRefName: 'other', baseRefName: 'feat/x', createdAt: '2026-12-12T09:00:00Z' };
  const api = fakeGithub({
    nodes: [fork, own],
    activity: { 'acme/rocket': [push('feat/x', '2026-12-16T10:00:00Z')] },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  const forkPr = snapshot.prs.find((p) => p.number === 500);
  assert.equal(forkPr.isCrossRepository, true);
  assert.deepEqual(forkPr.pushes, []);
  assert.deepEqual(api.log.restPaths, [activityPath('acme/rocket', 'other')]);
  assert.deepEqual(api.log.branchAsks, ['acme/rocket feat/y', 'acme/rocket feat/x']);
});

test('a fork PR and a local PR with the same head name: only the local PR gets the pushes', async () => {
  const fork = { ...toNode(fixture.prs[0]), id: 'PR_fork', number: 500, headRefName: 'feat/x', baseRefName: 'feat/y', isCrossRepository: true, createdAt: '2026-12-10T09:00:00Z' };
  const local = { ...toNode(fixture.prs[0]), id: 'PR_local', number: 501, headRefName: 'feat/x', baseRefName: 'main', createdAt: '2026-12-12T09:00:00Z' };
  const api = fakeGithub({
    nodes: [fork, local],
    activity: { 'acme/rocket': [push('feat/x', '2026-12-16T10:00:00Z')] },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  const pushesOf = (number) => snapshot.prs.find((p) => p.number === number).pushes;
  assert.deepEqual(pushesOf(500), []);
  assert.deepEqual(pushesOf(501), ['2026-12-16T10:00:00Z']);
  assert.deepEqual(api.log.restPaths, [activityPath('acme/rocket', 'feat/x')]);
});

// A base branch whose newest merged PR is a fork's, and whose local merged PR is older.
const forkMergedFirst = (localPrs) => {
  const base = { ...toNode(fixture.prs[0]), baseRefName: 'feat/done-thing', headRefName: 'other', createdAt: '2026-12-12T09:00:00Z' };
  return {
    nodes: [base],
    mergedPulls: { 'acme/rocket feat/done-thing': localPrs },
  };
};
const mergedPull = (number, isCrossRepository) => ({
  number,
  url: `https://github.com/acme/rocket/pull/${number}`,
  isCrossRepository,
});

test('a fork PR merged from the same head name is not the branch\'s merged PR', async () => {
  const { nodes, mergedPulls } = forkMergedFirst([mergedPull(900, true), mergedPull(119, false)]);
  const api = fakeGithub({ nodes, branches: fixture.branches, mergedPulls });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  const branch = snapshot.branches.find((b) => b.name === 'feat/done-thing');
  assert.deepEqual(branch.mergedPr, { number: 119, url: 'https://github.com/acme/rocket/pull/119' });
});

test('the branch\'s merged PRs are read 20 at a time, so a local merge beyond the 20th is not seen', async () => {
  const forks = Array.from({ length: 20 }, (_, i) => mergedPull(900 + i, true));
  const { nodes, mergedPulls } = forkMergedFirst([...forks, mergedPull(119, false)]);
  const api = fakeGithub({ nodes, branches: fixture.branches, mergedPulls });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(api.log.mergedFirst, [20]);
  assert.equal(snapshot.branches.find((b) => b.name === 'feat/done-thing').mergedPr, null);
});

test('a timeline and a stack longer than one page are read to the end, with each page asked for by its cursor', async () => {
  const review = (login) => ({ __typename: 'PullRequestReview', submittedAt: '2026-12-18T11:00:00Z', state: 'APPROVED', author: { __typename: 'User', login, avatarUrl: null } });
  const node = {
    ...toNode(fixture.prs[0]),
    timelineItems: { pageInfo: { hasNextPage: true, endCursor: 't1' }, nodes: [review('alex')] },
    stack: {
      number: 7,
      size: 3,
      baseRefName: 'main',
      entries: { pageInfo: { hasNextPage: true, endCursor: 's1' }, nodes: [{ position: 2, pullRequest: { number: 9 } }] },
    },
  };
  const api = fakeGithub({
    nodes: [node],
    more: {
      timelines: { [node.id]: [{ after: 't1', page: { pageInfo: NO_MORE, nodes: [review('sam')] } }] },
      stacks: {
        [node.id]: [{
          after: 's1',
          page: { pageInfo: NO_MORE, nodes: [{ position: 1, pullRequest: { number: 8 } }, { position: 3, pullRequest: null }] },
        }],
      },
    },
  });

  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest })).prs;

  assert.deepEqual(pr.timelineItems.nodes.map((n) => n.author.login), ['alex', 'sam']);
  assert.deepEqual(pr.stack, {
    number: 7,
    size: 3,
    baseRefName: 'main',
    entries: [{ position: 1, pullRequest: { number: 8 } }, { position: 2, pullRequest: { number: 9 } }],
  });
});

// A PR node whose first page of plain comments is `nodes`, out of `totalCount`. Later pages come from `more.comments`.
const withComments = (nodes, totalCount, pageInfo = NO_MORE) => ({
  ...toNode(fixture.prs[0]),
  comments: { totalCount, pageInfo, nodes },
});
const comment = (login, __typename = 'User') => ({ author: login === null ? null : { __typename, login } });

test('a PR with no comments has no comment authors', async () => {
  const api = fakeGithub({ nodes: [withComments([], 0)] });

  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest })).prs;

  assert.deepEqual(pr.commentAuthors, []);
  assert.deepEqual(pr.comments, { totalCount: 0 });
});

test('one author with several comments is listed once', async () => {
  const api = fakeGithub({ nodes: [withComments([comment('alex'), comment('alex'), comment('alex')], 3)] });

  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest })).prs;

  assert.deepEqual(pr.commentAuthors, [{ __typename: 'User', login: 'alex' }]);
  assert.deepEqual(pr.comments, { totalCount: 3 });
});

test('a bot is listed with its type, and a deleted account is left out', async () => {
  const api = fakeGithub({ nodes: [withComments([comment('sam'), comment(null), comment('review-bot[bot]', 'Bot')], 3)] });

  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest })).prs;

  assert.deepEqual(pr.commentAuthors, [
    { __typename: 'Bot', login: 'review-bot[bot]' },
    { __typename: 'User', login: 'sam' },
  ]);
});

test('comments longer than one page are read to the end, each page by its cursor, and each author is listed once', async () => {
  const node = withComments([comment('sam'), comment('alex')], 5, { hasNextPage: true, endCursor: 'c1' });
  const api = fakeGithub({
    nodes: [node],
    more: {
      timelines: {},
      stacks: {},
      comments: {
        [node.id]: [
          { after: 'c1', page: { totalCount: 5, pageInfo: { hasNextPage: true, endCursor: 'c2' }, nodes: [comment('kim'), comment('alex')] } },
          { after: 'c2', page: { totalCount: 5, pageInfo: NO_MORE, nodes: [comment('review-bot[bot]', 'Bot')] } },
        ],
      },
    },
  });

  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest })).prs;

  assert.deepEqual(pr.commentAuthors, [
    { __typename: 'User', login: 'alex' },
    { __typename: 'User', login: 'kim' },
    { __typename: 'Bot', login: 'review-bot[bot]' },
    { __typename: 'User', login: 'sam' },
  ]);
  assert.deepEqual(pr.comments, { totalCount: 5 });
});

test('more than 1000 open PRs is a failure, not a partial list', async () => {
  const api = fakeGithub({ nodes: fixture.prs.map(toNode), issueCount: 1001 });

  await assert.rejects(fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest }), /1001 open PRs/);
});

test('CI states map to SUCCESS, FAILURE, PENDING or null', async () => {
  const withRollup = (state, i) => ({ ...toNode(fixture.prs[0]), id: `PR_ci_${i}`, commits: { nodes: [{ commit: { id: `C${i}`, statusCheckRollup: state === null ? null : checksPaged(state, [[]]).rollup } }] } });
  const api = fakeGithub({ nodes: ['SUCCESS', 'ERROR', 'FAILURE', 'EXPECTED', 'PENDING', null].map(withRollup) });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs.map((p) => p.ci), ['SUCCESS', 'FAILURE', 'FAILURE', 'PENDING', 'PENDING', null]);
});

test('a check run counts as passed, skipped, failed or running by its conclusion or its status', async () => {
  const nodes = [
    checkRun('ok', 'COMPLETED', 'SUCCESS'),
    checkRun('neutral', 'COMPLETED', 'NEUTRAL'),
    checkRun('skip', 'COMPLETED', 'SKIPPED'),
    checkRun('f-failure', 'COMPLETED', 'FAILURE'),
    checkRun('f-timeout', 'COMPLETED', 'TIMED_OUT'),
    checkRun('f-cancel', 'COMPLETED', 'CANCELLED'),
    checkRun('f-action', 'COMPLETED', 'ACTION_REQUIRED'),
    checkRun('f-startup', 'COMPLETED', 'STARTUP_FAILURE'),
    checkRun('stale', 'COMPLETED', 'STALE'),
    checkRun('r-requested', 'REQUESTED'),
    checkRun('r-queued', 'QUEUED'),
    checkRun('r-progress', 'IN_PROGRESS'),
    checkRun('r-waiting', 'WAITING'),
    checkRun('r-pending', 'PENDING'),
  ];
  const { pr, more } = prWithChecks('FAILURE', [nodes]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  // A stale check is still running, as gh shows it: GitHub stopped hearing from it, and it has not ended.
  assert.deepEqual(prs[0].checks, {
    passed: 1,
    skipped: 2,
    failed: ['f-failure', 'f-timeout', 'f-cancel', 'f-action', 'f-startup'],
    failedCount: 5,
    running: ['stale', 'r-requested', 'r-queued', 'r-progress', 'r-waiting', 'r-pending'],
    runningCount: 6,
  });
});

test('a status context counts as passed, failed or running by its state, and is named by its context', async () => {
  const nodes = [
    statusContext('ci/ok', 'SUCCESS'),
    statusContext('ci/bad', 'FAILURE'),
    statusContext('ci/error', 'ERROR'),
    statusContext('ci/wait', 'PENDING'),
    statusContext('ci/expected', 'EXPECTED'),
  ];
  const { pr, more } = prWithChecks('FAILURE', [nodes]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks, {
    passed: 1,
    skipped: 0,
    failed: ['ci/bad', 'ci/error'],
    failedCount: 2,
    running: ['ci/wait', 'ci/expected'],
    runningCount: 2,
  });
});

test('check runs and status contexts count together, in the order GitHub gives them', async () => {
  const nodes = [
    checkRun('build', 'COMPLETED', 'SUCCESS'),
    statusContext('legacy', 'FAILURE'),
    checkRun('lint', 'IN_PROGRESS'),
    statusContext('legacy-run', 'PENDING'),
  ];
  const { pr, more } = prWithChecks('FAILURE', [nodes]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks, {
    passed: 1,
    skipped: 0,
    failed: ['legacy'],
    failedCount: 1,
    running: ['lint', 'legacy-run'],
    runningCount: 2,
  });
});

test('a state this code does not know is counted as failed, never as passed', async () => {
  const nodes = [checkRun('new-kind', 'COMPLETED', 'SOMETHING_NEW'), statusContext('new-state', 'SOMETHING_NEWER')];
  const { pr, more } = prWithChecks('FAILURE', [nodes]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks, {
    passed: 0,
    skipped: 0,
    failed: ['new-kind', 'new-state'],
    failedCount: 2,
    running: [],
    runningCount: 0,
  });
});

test('a PR with no CI has checks null, whether GitHub gives no rollup or no commit', async () => {
  const noRollup = { ...toNode(fixture.prs[0]), id: 'PR_none_1', commits: { nodes: [{ commit: { id: 'C1', statusCheckRollup: null } }] } };
  const noCommit = { ...toNode(fixture.prs[0]), id: 'PR_none_2', commits: { nodes: [] } };
  const api = fakeGithub({ nodes: [noRollup, noCommit] });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs.map((p) => [p.ci, p.checks]), [[null, null], [null, null]]);
});

test('the counts cover every page, and names come from the later pages too', async () => {
  const first = Array.from({ length: 100 }, (_, i) => checkRun(`pass-${i}`, 'COMPLETED', 'SUCCESS'));
  const later = [
    checkRun('late-fail-1', 'COMPLETED', 'FAILURE'),
    checkRun('late-run', 'IN_PROGRESS'),
    ...Array.from({ length: 49 }, (_, i) => checkRun(`late-ok-${i}`, 'COMPLETED', 'SUCCESS')),
    checkRun('late-fail-2', 'COMPLETED', 'FAILURE'),
  ];
  const { pr, more } = prWithChecks('FAILURE', [first, later]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks, {
    passed: 149,
    skipped: 0,
    failed: ['late-fail-1', 'late-fail-2'],
    failedCount: 2,
    running: ['late-run'],
    runningCount: 1,
  });
  assert.equal(api.log.checkPages, 1);
});

test('every later page is read, even when the first page already has 20 names, so no run is missed', async () => {
  const first = [
    ...Array.from({ length: 20 }, (_, i) => checkRun(`f-${i}`, 'COMPLETED', 'FAILURE')),
    ...Array.from({ length: 80 }, (_, i) => checkRun(`ok-${i}`, 'COMPLETED', 'SUCCESS')),
  ];
  const later = [checkRun('late-fail', 'COMPLETED', 'FAILURE')];
  const { pr, more } = prWithChecks('FAILURE', [first, later]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.equal(prs[0].checks.failed.length, 20);
  assert.equal(prs[0].checks.failedCount, 21);
  assert.equal(api.log.checkPages, 1);
});

test('a job that ran again counts once, by its latest run, whichever order the runs come in', async () => {
  const older = checkRun('lint', 'COMPLETED', 'FAILURE', 10);
  const newer = checkRun('lint', 'COMPLETED', 'SUCCESS', 20);
  const first = prWithChecks('SUCCESS', [[older, newer]], 301);
  const second = prWithChecks('SUCCESS', [[newer, older]], 302);
  const api = fakeGithub({ nodes: [first.pr, second.pr], more: { checks: { ...first.more.checks, ...second.more.checks } } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) assert.deepEqual([p.checks.passed, p.checks.failedCount, p.checks.failed], [1, 0, []], `PR ${p.number}`);
});

test('the latest run decides, even when that run was cancelled', async () => {
  const nodes = [checkRun('job', 'COMPLETED', 'SUCCESS', 10), checkRun('job', 'COMPLETED', 'CANCELLED', 20)];
  const { pr, more } = prWithChecks('FAILURE', [nodes]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks, { passed: 0, skipped: 0, failed: ['job'], failedCount: 1, running: [], runningCount: 0 });
});

test('a status context reported again counts once, by its latest report', async () => {
  const failed = statusContext('ci/x', 'FAILURE', '2026-12-16T10:00:00Z');
  const passed = statusContext('ci/x', 'SUCCESS', '2026-12-16T11:00:00Z');
  const first = prWithChecks('SUCCESS', [[failed, passed]], 303);
  const second = prWithChecks('SUCCESS', [[passed, failed]], 304);
  const api = fakeGithub({ nodes: [first.pr, second.pr], more: { checks: { ...first.more.checks, ...second.more.checks } } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) assert.deepEqual([p.checks.passed, p.checks.failedCount], [1, 0], `PR ${p.number}`);
});

test('superseded runs are left out: 21 runs of 11 jobs count as the 11 latest runs', async () => {
  // Ten of the eleven jobs ran twice, and the newer run of each decides. Only the latest run of each name counts.
  const names = ['unit a', 'unit b', 'unit c', 'unit d', 'unit e', 'unit f', 'lint one', 'unit g', 'e2e', 'lint two', 'review bot'];
  const olderOf = { 'unit b': 'SUCCESS', 'unit f': 'FAILURE', 'lint one': 'FAILURE', e2e: 'SUCCESS' };
  const latestOf = { 'unit b': 'CANCELLED', 'unit f': 'FAILURE', 'lint one': 'FAILURE', e2e: 'CANCELLED' };
  const older = names.slice(0, 10).map((name, i) => checkRun(name, 'COMPLETED', olderOf[name] ?? 'SUCCESS', 1 + i));
  const latest = names.map((name, i) => checkRun(name, 'COMPLETED', latestOf[name] ?? 'SUCCESS', 100 + i));
  const { pr, more } = prWithChecks('FAILURE', [[...older, ...latest]]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks, {
    passed: 7,
    skipped: 0,
    failed: ['unit b', 'unit f', 'lint one', 'e2e'],
    failedCount: 4,
    running: [],
    runningCount: 0,
  });
});

test('the latest run of a job is found on a later page, and every page is read', async () => {
  const pages = [
    [checkRun('lint', 'COMPLETED', 'FAILURE', 10)],
    [checkRun('other', 'COMPLETED', 'SUCCESS', 11)],
    [checkRun('lint', 'COMPLETED', 'SUCCESS', 30), checkRun('still-going', 'IN_PROGRESS', null, 31)],
  ];
  const { pr, more } = prWithChecks('PENDING', pages);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks, { passed: 2, skipped: 0, failed: [], failedCount: 0, running: ['still-going'], runningCount: 1 });
  assert.equal(api.log.checkPages, 2);
});

test('each list keeps 20 names at most, and the count keeps the full number', async () => {
  const nodes = [
    ...Array.from({ length: 25 }, (_, i) => checkRun(`bad-${i}`, 'COMPLETED', 'FAILURE')),
    ...Array.from({ length: 22 }, (_, i) => checkRun(`run-${i}`, 'IN_PROGRESS')),
  ];
  const { pr, more } = prWithChecks('FAILURE', [nodes]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks.failed, Array.from({ length: 20 }, (_, i) => `bad-${i}`));
  assert.equal(prs[0].checks.failedCount, 25);
  assert.deepEqual(prs[0].checks.running, Array.from({ length: 20 }, (_, i) => `run-${i}`));
  assert.equal(prs[0].checks.runningCount, 22);
});

test('check names stay plain text, whatever they hold', async () => {
  const hostile = [
    '<img src=x onerror=alert(1)>',
    '__proto__',
    'constructor',
    'two\nlines',
    'emoji 🚀 "quoted" \'single\' ${x}',
    'x'.repeat(300),
    '../../etc/passwd',
    'null',
  ];
  const { pr, more } = prWithChecks('FAILURE', [hostile.map((name) => checkRun(name, 'COMPLETED', 'FAILURE'))]);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks.failed, hostile);
  assert.equal(prs[0].checks.failedCount, hostile.length);
});

test('two workflows with a job of the same name: a failure in one is not hidden by a pass in the other, in either order', async () => {
  const ci = checkRun('build', 'COMPLETED', 'FAILURE', 10, inWorkflow('CI', 'push', 1));
  const deploy = checkRun('build', 'COMPLETED', 'SUCCESS', 11, inWorkflow('Deploy', 'push', 2));
  const first = prWithChecks('FAILURE', [[ci, deploy]], 311);
  const second = prWithChecks('FAILURE', [[deploy, ci]], 312);
  const api = fakeGithub({ nodes: [first.pr, second.pr], more: { checks: { ...first.more.checks, ...second.more.checks } } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) {
    assert.deepEqual([p.checks.passed, p.checks.failed, p.checks.failedCount], [1, ['build'], 1], `PR ${p.number}`);
  }
});

test('two workflows that both fail the same job are told apart by workflow name', async () => {
  const ci = checkRun('build', 'COMPLETED', 'FAILURE', 10, inWorkflow('CI', 'push', 1));
  const deploy = checkRun('build', 'COMPLETED', 'FAILURE', 11, inWorkflow('Deploy', 'push', 2));
  const first = prWithChecks('FAILURE', [[ci, deploy]], 313);
  const second = prWithChecks('FAILURE', [[deploy, ci]], 314);
  const api = fakeGithub({ nodes: [first.pr, second.pr], more: { checks: { ...first.more.checks, ...second.more.checks } } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks.failed, ['CI / build', 'Deploy / build']);
  assert.deepEqual(prs[1].checks.failed, ['Deploy / build', 'CI / build']);
  assert.equal(prs[0].checks.failedCount, 2);
});

test('the same job on push and on pull_request is two checks, and a pass on one does not hide a failure on the other', async () => {
  const onPush = checkRun('build', 'COMPLETED', 'SUCCESS', 10, inWorkflow('CI', 'push', 1));
  const onPr = checkRun('build', 'COMPLETED', 'FAILURE', 11, inWorkflow('CI', 'pull_request', 1));
  const first = prWithChecks('FAILURE', [[onPush, onPr]], 315);
  const second = prWithChecks('FAILURE', [[onPr, onPush]], 316);
  const api = fakeGithub({ nodes: [first.pr, second.pr], more: { checks: { ...first.more.checks, ...second.more.checks } } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) assert.deepEqual([p.checks.passed, p.checks.failed], [1, ['build']], `PR ${p.number}`);
});

test('the same job failing on push and on pull_request, in one workflow, is told apart by event', async () => {
  const onPush = checkRun('build', 'COMPLETED', 'FAILURE', 10, inWorkflow('CI', 'push', 1));
  const onPr = checkRun('build', 'COMPLETED', 'FAILURE', 11, inWorkflow('CI', 'pull_request', 1));
  const { pr, more } = prWithChecks('FAILURE', [[onPush, onPr]], 317);
  const api = fakeGithub({ nodes: [pr], more });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks.failed, ['CI (push) / build', 'CI (pull_request) / build']);
});

test('a real rerun of a job, in the same workflow and event, counts once, by its newer run, in either order', async () => {
  const older = checkRun('build', 'COMPLETED', 'FAILURE', 10, inWorkflow('CI', 'push', 1));
  const newer = checkRun('build', 'COMPLETED', 'SUCCESS', 20, inWorkflow('CI', 'push', 1));
  const first = prWithChecks('SUCCESS', [[older, newer]], 318);
  const second = prWithChecks('SUCCESS', [[newer, older]], 319);
  const api = fakeGithub({ nodes: [first.pr, second.pr], more: { checks: { ...first.more.checks, ...second.more.checks } } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) assert.deepEqual([p.checks.passed, p.checks.failedCount], [1, 0], `PR ${p.number}`);
});

test('checks from two apps with no workflow run are told apart by app name when both fail, and kept apart when one passes', async () => {
  const failing = checkRun('deploy', 'COMPLETED', 'FAILURE', 10, fromApp('ci-tool', 'CI Tool'));
  const otherFailing = checkRun('deploy', 'COMPLETED', 'FAILURE', 11, fromApp('other-tool', 'Other Tool'));
  const otherPassing = checkRun('deploy', 'COMPLETED', 'SUCCESS', 12, fromApp('other-tool', 'Other Tool'));
  const both = prWithChecks('FAILURE', [[failing, otherFailing]], 320);
  const oneFails = prWithChecks('FAILURE', [[otherPassing, failing]], 321);
  const api = fakeGithub({ nodes: [both.pr, oneFails.pr], more: { checks: { ...both.more.checks, ...oneFails.more.checks } } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs[0].checks.failed, ['CI Tool / deploy', 'Other Tool / deploy']);
  assert.deepEqual([prs[1].checks.passed, prs[1].checks.failed], [1, ['deploy']]);
});

test('a check whose app GitHub did not give is never replaced, so its failure stays beside a pass of the same name', async () => {
  const pages = [];
  for (const [i, suite] of [NO_APP, NO_APP_IN_WORKFLOW].entries()) {
    const fail = checkRun('build', 'COMPLETED', 'FAILURE', 10 + i, suite);
    const pass = checkRun('build', 'COMPLETED', 'SUCCESS', 20 + i, suite);
    pages.push(prWithChecks('FAILURE', [[fail, pass]], 340 + i), prWithChecks('FAILURE', [[pass, fail]], 350 + i));
  }
  const api = fakeGithub({ nodes: pages.map((p) => p.pr), more: { checks: Object.assign({}, ...pages.map((p) => p.more.checks)) } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) assert.deepEqual([p.checks.passed, p.checks.failedCount], [1, 1], `PR ${p.number}`);
});

test('a run with no database id is never replaced, so its failure stays beside a pass of the same job, in either order', async () => {
  const noId = checkRun('build', 'COMPLETED', 'FAILURE', null, inWorkflow('CI', 'push', 1));
  const pass = checkRun('build', 'COMPLETED', 'SUCCESS', 20, inWorkflow('CI', 'push', 1));
  const noIdPass = checkRun('build', 'COMPLETED', 'SUCCESS', null, inWorkflow('CI', 'push', 1));
  const failing = checkRun('build', 'COMPLETED', 'FAILURE', 10, inWorkflow('CI', 'push', 1));
  const cases = [[noId, pass], [pass, noId], [noId, noIdPass], [noIdPass, noId], [failing, noIdPass], [noIdPass, failing]];
  const built = cases.map((nodes, i) => prWithChecks('FAILURE', [nodes], 360 + i));
  const api = fakeGithub({ nodes: built.map((p) => p.pr), more: { checks: Object.assign({}, ...built.map((p) => p.more.checks)) } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) assert.equal(p.checks.failedCount, 1, `PR ${p.number} lost its failure`);
});

test('two statuses reported at the same time: the worse one is kept, in either order', async () => {
  const at = '2026-12-16T10:00:00Z';
  const cases = [
    [statusContext('ci/x', 'FAILURE', at), statusContext('ci/x', 'SUCCESS', at)],
    [statusContext('ci/x', 'SUCCESS', at), statusContext('ci/x', 'FAILURE', at)],
    [statusContext('ci/x', 'PENDING', at), statusContext('ci/x', 'SUCCESS', at)],
    [statusContext('ci/x', 'SUCCESS', at), statusContext('ci/x', 'PENDING', at)],
  ];
  const built = cases.map((nodes, i) => prWithChecks('FAILURE', [nodes], 370 + i));
  const api = fakeGithub({ nodes: built.map((p) => p.pr), more: { checks: Object.assign({}, ...built.map((p) => p.more.checks)) } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  const shape = prs.map((p) => [p.checks.failedCount, p.checks.runningCount, p.checks.passed]);
  assert.deepEqual(shape, [[1, 0, 0], [1, 0, 0], [0, 1, 0], [0, 1, 0]]);
});

test('a status with no time is never replaced, so its failure stays beside a pass of the same context', async () => {
  const at = '2026-12-16T10:00:00Z';
  const cases = [
    [statusContext('ci/y', 'FAILURE', null), statusContext('ci/y', 'SUCCESS', at)],
    [statusContext('ci/y', 'SUCCESS', at), statusContext('ci/y', 'FAILURE', null)],
  ];
  const built = cases.map((nodes, i) => prWithChecks('FAILURE', [nodes], 380 + i));
  const api = fakeGithub({ nodes: built.map((p) => p.pr), more: { checks: Object.assign({}, ...built.map((p) => p.more.checks)) } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) assert.deepEqual([p.checks.passed, p.checks.failedCount], [1, 1], `PR ${p.number}`);
});

test('an extra checks page that fails leaves its PR with checks null, and the refresh goes on', async () => {
  const broken = prWithChecks('FAILURE', [[checkRun('lint', 'COMPLETED', 'FAILURE')], [checkRun('more', 'COMPLETED', 'SUCCESS')]], 390);
  const fine = prWithChecks('SUCCESS', [[checkRun('build', 'COMPLETED', 'SUCCESS')]], 391);
  const api = fakeGithub({
    nodes: [broken.pr, fine.pr],
    more: { checks: { ...broken.more.checks, ...fine.more.checks } },
    failChecks: ['COMMIT_pages_390'],
  });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  // ci is still GitHub's own verdict; a null checks means no details, not no CI.
  assert.deepEqual([prs[0].ci, prs[0].checks], ['FAILURE', null]);
  assert.equal(prs[1].checks.passed, 1, 'the next PR still gets its checks');
});

test('a run whose workflow has no database id is kept beside a run of the same name, never merged into it', async () => {
  const noId = { app: APP, workflowRun: { event: 'push', workflow: { databaseId: null, name: 'CI' } } };
  const failed = checkRun('build', 'COMPLETED', 'FAILURE', 10, noId);
  const passed = checkRun('build', 'COMPLETED', 'SUCCESS', 20, noId);
  const first = prWithChecks('FAILURE', [[failed, passed]], 393);
  const second = prWithChecks('FAILURE', [[passed, failed]], 394);
  const api = fakeGithub({ nodes: [first.pr, second.pr], more: { checks: { ...first.more.checks, ...second.more.checks } } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  for (const p of prs) assert.deepEqual([p.checks.passed, p.checks.failedCount], [1, 1], `PR ${p.number}`);
});

test('an extra checks page with a missing or broken part leaves its PR with checks null, never a partial count', async () => {
  // The fake answers a selected field it has as undefined, as a broken GitHub answer would.
  const broken = [
    [401, { pageInfo: undefined, nodes: [checkRun('more', 'COMPLETED', 'SUCCESS')] }],
    [402, { pageInfo: { hasNextPage: false, endCursor: null }, nodes: null }],
    [403, { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [null, checkRun('more', 'COMPLETED', 'FAILURE')] }],
    [404, { pageInfo: { hasNextPage: 'yes', endCursor: null }, nodes: [] }],
  ];
  const made = broken.map(([number, page]) => ({
    pr: prWithChecks('FAILURE', [[checkRun('lint', 'COMPLETED', 'FAILURE')], []], number).pr,
    more: { checks: { [`COMMIT_pages_${number}`]: [{ after: 'k1', page }] } },
  }));
  const api = fakeGithub({ nodes: made.map((m) => m.pr), more: { checks: Object.assign({}, ...made.map((m) => m.more.checks)) } });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.equal(prs.length, broken.length);
  for (const p of prs) {
    assert.equal(p.checks, null, `PR ${p.number}`);
    assert.equal(p.ci, 'FAILURE', `PR ${p.number} keeps GitHub's verdict`);
  }
});

test('a failed main request still fails the whole refresh', async () => {
  const pr = prWithChecks('SUCCESS', [[checkRun('build', 'COMPLETED', 'SUCCESS')]], 392);
  const api = fakeGithub({ nodes: [pr.pr], more: pr.more });
  const failing = async (query, vars) => {
    if (query.includes('nodes(ids')) throw new Error('GitHub answered 502');
    return api.graphql(query, vars);
  };

  await assert.rejects(fetchGithub({ org: 'acme', graphql: failing, rest: api.rest }), /502/);
});

test('a base branch gets its checks from its head commit, a page at a time', async () => {
  const { rollup, later } = checksPaged('FAILURE', [
    [checkRun('b-ok', 'COMPLETED', 'SUCCESS')],
    [checkRun('b-fail', 'COMPLETED', 'FAILURE')],
  ]);
  const branch = {
    repository: fixture.prs[0].repository,
    name: 'b-x',
    headCommit: { message: 'm', author: { name: 'a', login: null, avatarUrl: null }, committedDate: '2026-12-15T00:00:00Z' },
    ci: 'FAILURE',
    rollup,
    mergedPr: null,
  };
  const pr = { ...toNode(fixture.prs[0]), baseRefName: 'b-x' };
  const api = fakeGithub({ nodes: [pr], branches: [branch], more: { checks: { 'COMMIT_branch_b-x': later } } });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.equal(snapshot.branches[0].ci, 'FAILURE');
  assert.deepEqual(snapshot.branches[0].checks, {
    passed: 1,
    skipped: 0,
    failed: ['b-fail'],
    failedCount: 1,
    running: [],
    runningCount: 0,
  });
});

test('a base branch with no CI has checks null', async () => {
  const branch = {
    repository: fixture.prs[0].repository,
    name: 'b-y',
    headCommit: { message: 'm', author: { name: 'a', login: null, avatarUrl: null }, committedDate: '2026-12-15T00:00:00Z' },
    ci: null,
    mergedPr: null,
  };
  const pr = { ...toNode(fixture.prs[0]), baseRefName: 'b-y' };
  const api = fakeGithub({ nodes: [pr], branches: [branch] });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual([snapshot.branches[0].ci, snapshot.branches[0].checks], [null, null]);
});

test('auto-merge is on when GitHub has a request for the PR, and off when it has none', async () => {
  const api = fakeGithub({ nodes: fixture.prs.map(toNode) });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.equal(prs.find((p) => p.number === 102).autoMerge, true);
  assert.equal(prs.find((p) => p.number === 101).autoMerge, false);
});

test('the body is cut to 240 characters', async () => {
  const api = fakeGithub({ nodes: [{ ...toNode(fixture.prs[0]), bodyText: 'x'.repeat(300) }] });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.equal(prs[0].bodyText.length, 240);
});

test('the body is cut between characters, so an emoji is never split', async () => {
  const api = fakeGithub({ nodes: [{ ...toNode(fixture.prs[0]), bodyText: `${'a'.repeat(239)}😀z` }] });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.equal(prs[0].bodyText, `${'a'.repeat(239)}😀`);
});

// Wraps a fake so each call takes ms(kind, index, args) to answer. It records each start and end in order, and how
// many calls are in flight. Kinds: 'search', 'detail' (a group of PR details), 'pr' (a timeline or stack page),
// 'branch' (a base branch) and 'push' (an activity page).
function timed(api, ms) {
  const log = { inFlight: 0, maxInFlight: 0, events: [], finished: [] };
  let calls = 0;
  const wrap = (kindOf, call) => async (...args) => {
    const index = calls;
    calls += 1;
    const kind = kindOf(...args);
    log.inFlight += 1;
    log.maxInFlight = Math.max(log.maxInFlight, log.inFlight);
    log.events.push(`start ${kind}`);
    try {
      await delay(ms(kind, index, args));
      return await call(...args);
    } finally {
      log.inFlight -= 1;
      log.events.push(`end ${kind}`);
      log.finished.push(index);
    }
  };
  const graphql = wrap((q) => {
    if (q.includes('search(')) return 'search';
    if (q.includes('nodes(ids')) return 'detail';
    return q.includes('ref(qualifiedName') ? 'branch' : 'pr';
  }, api.graphql);
  const rest = wrap(() => 'push', api.rest);
  return { graphql, rest, log };
}

// `count` open PRs, each with a second timeline page, over 10 base branches, each head with one push.
// Returns a function that builds a new fake: each fake uses up its page queues, so each run needs its own.
function busyRepo(count = 20) {
  const nodes = Array.from({ length: count }, (_, i) => ({
    ...toNode(fixture.prs[0]),
    id: `PR_${i}`,
    number: 600 + i,
    headRefName: `feat-${i}`,
    baseRefName: `base-${i % 10}`,
    createdAt: '2026-12-14T09:00:00Z',
    timelineItems: { pageInfo: { hasNextPage: true, endCursor: 't1' }, nodes: [] },
  }));
  const activity = { 'acme/rocket': nodes.map((n) => push(n.headRefName, '2026-12-16T10:00:00Z')) };
  const branches = Array.from({ length: 10 }, (_, k) => ({
    repository: fixture.prs[0].repository,
    name: `base-${k}`,
    headCommit: { message: 'm', author: { name: 'a', login: null, avatarUrl: null }, committedDate: '2026-12-15T00:00:00Z' },
    ci: 'SUCCESS',
    mergedPr: null,
  }));
  return () => fakeGithub({
    nodes,
    activity,
    branches,
    more: {
      stacks: {},
      timelines: Object.fromEntries(nodes.map((n) => [n.id, [{ after: 't1', page: { pageInfo: NO_MORE, nodes: [] } }]])),
    },
  });
}

const review = (login) => ({ __typename: 'PullRequestReview', submittedAt: '2026-12-18T11:00:00Z', state: 'APPROVED', author: { __typename: 'User', login, avatarUrl: null } });

// Three open PRs with their own heads, bases, pushes and timeline pages, so no two answers look alike.
// PR 801 and 803 merge into b-1, PR 802 into b-2. Returns the fake's options and the expected values.
function threePrs() {
  const pr = (number, head, base, createdAt, logins) => ({
    ...toNode(fixture.prs[0]),
    id: `PR_${number}`,
    number,
    headRefName: head,
    baseRefName: base,
    createdAt,
    timelineItems: { pageInfo: { hasNextPage: true, endCursor: 't1' }, nodes: [review(logins[0])] },
  });
  const nodes = [
    pr(801, 'h-a', 'b-1', '2026-12-10T09:00:00Z', ['alex', 'sam']),
    pr(802, 'h-b', 'b-2', '2026-12-11T09:00:00Z', ['kim', 'lee']),
    pr(803, 'h-c', 'b-1', '2026-12-12T09:00:00Z', ['ana', 'bo']),
  ];
  const secondReviewer = ['sam', 'lee', 'bo'];
  const more = {
    stacks: {},
    timelines: Object.fromEntries(nodes.map((n, i) => [n.id, [{ after: 't1', page: { pageInfo: NO_MORE, nodes: [review(secondReviewer[i])] } }]])),
  };
  const branches = [
    {
      repository: fixture.prs[0].repository,
      name: 'b-1',
      headCommit: { message: 'first', author: { name: 'Ann', login: 'ann', avatarUrl: 'https://avatars.example.com/u/ann' }, committedDate: '2026-12-14T08:00:00Z' },
      ci: 'FAILURE',
      mergedPr: { number: 700, url: 'https://github.com/acme/rocket/pull/700' },
    },
    {
      repository: fixture.prs[0].repository,
      name: 'b-2',
      headCommit: { message: 'second', author: { name: 'Ben', login: null, avatarUrl: null }, committedDate: '2026-12-14T09:00:00Z' },
      ci: null,
      mergedPr: null,
    },
  ];
  const activity = {
    'acme/rocket': [
      push('h-a', '2026-12-15T10:00:00Z'),
      push('h-a', '2026-12-16T10:00:00Z'),
      push('h-b', '2026-12-17T09:00:00Z'),
      push('h-c', '2026-12-13T10:00:00Z'),
      push('h-c', '2026-12-01T10:00:00Z'), // before the oldest PR with this head, so not read
    ],
  };
  return { fake: () => fakeGithub({ nodes, more, branches, activity }) };
}

test('no more than 8 requests are in flight at once, across the details, pushes and branches', async () => {
  const t = timed(busyRepo()(), () => 10);

  const { prs, branches } = await fetchGithub({ org: 'acme', graphql: t.graphql, rest: t.rest });

  assert.equal(prs.length, 20);
  assert.equal(branches.length, 10);
  assert.equal(t.log.maxInFlight, 8);
});

test('the details and the pushes are in flight at the same time, and the base branches start only after the details', async () => {
  const t = timed(threePrs().fake(), () => 20);

  await fetchGithub({ org: 'acme', graphql: t.graphql, rest: t.rest });

  const events = t.log.events;
  const open = { detail: 0, push: 0 };
  let together = false;
  for (const event of events) {
    const [what, kind] = event.split(' ');
    if (kind in open) open[kind] += what === 'start' ? 1 : -1;
    if (open.detail > 0 && open.push > 0) together = true;
  }
  assert.ok(together, `events: ${events.join(', ')}`);
  const detailsDone = Math.max(events.lastIndexOf('end detail'), events.lastIndexOf('end pr'));
  assert.notEqual(events.indexOf('start branch'), -1);
  assert.ok(events.indexOf('start branch') > detailsDone, `events: ${events.join(', ')}`);
});

test('answers that arrive in reverse order give the same snapshot, in the same order', async () => {
  const build = busyRepo(12);
  const fast = timed(build(), () => 0);
  const first = await fetchGithub({ org: 'acme', graphql: fast.graphql, rest: fast.rest });
  const slow = timed(build(), (kind, index) => Math.max(0, 40 - index * 3));

  const second = await fetchGithub({ org: 'acme', graphql: slow.graphql, rest: slow.rest });

  const inOrder = [...slow.log.finished].sort((a, b) => a - b);
  assert.notDeepEqual(slow.log.finished, inOrder, 'answers really came out of order');
  assert.deepEqual({ ...second, fetchedAt: null }, { ...first, fetchedAt: null });
});

test('answers that arrive out of order within each kind still give each PR its own pushes and timeline', async () => {
  // Later answers come first within each kind: PR 803 and head h-c, and PR 801 and head h-a, finish last.
  const delays = (kind, index, [a, b]) => {
    if (kind === 'push') return a.includes('h-a') ? 60 : a.includes('h-b') ? 40 : 20;
    if (kind === 'branch') return b.branch === 'b-1' ? 60 : 20;
    if (kind === 'pr') return b.id === 'PR_801' ? 60 : b.id === 'PR_802' ? 40 : 20;
    return 0;
  };
  const t = timed(threePrs().fake(), delays);

  const snapshot = await fetchGithub({ org: 'acme', graphql: t.graphql, rest: t.rest });

  assert.deepEqual(snapshot.prs.map((p) => p.number), [801, 802, 803]);
  assert.deepEqual(snapshot.prs.map((p) => p.pushes), [
    ['2026-12-15T10:00:00Z', '2026-12-16T10:00:00Z'],
    ['2026-12-17T09:00:00Z'],
    ['2026-12-13T10:00:00Z'],
  ]);
  assert.deepEqual(snapshot.prs.map((p) => p.timelineItems.nodes.map((n) => n.author.login)), [
    ['alex', 'sam'],
    ['kim', 'lee'],
    ['ana', 'bo'],
  ]);
  assert.deepEqual(snapshot.branches.map((b) => b.name), ['b-1', 'b-2']);
  assert.deepEqual(snapshot.branches.map((b) => b.headCommit.message), ['first', 'second']);
  assert.deepEqual(snapshot.branches[0].mergedPr, { number: 700, url: 'https://github.com/acme/rocket/pull/700' });
});

test('a PR page whose answer cannot be read starts no request after the bad answer', async () => {
  const t = timed(busyRepo(20)(), () => 10);
  const graphql = async (query, vars) => {
    const data = await t.graphql(query, vars);
    if (query.includes('timelineItems(first: 100, after') && vars.id === 'PR_0') {
      t.log.events.push('bad answer');
      return { node: null };
    }
    return data;
  };

  await assert.rejects(fetchGithub({ org: 'acme', graphql, rest: t.rest }));

  const at = t.log.events.indexOf('bad answer');
  assert.notEqual(at, -1);
  assert.deepEqual(t.log.events.slice(at).filter((e) => e.startsWith('start')), [], 'nothing started after the bad answer');
  assert.equal(t.log.inFlight, 0);
});

test('after one PR request fails, no request of any step starts, and the error waits for the rest', async () => {
  const t = timed(busyRepo(20)(), () => 10);
  const graphql = async (query, vars) => {
    if (query.includes('timelineItems(first: 100, after') && vars.id === 'PR_0') {
      t.log.events.push('fail');
      throw new Error('timeline failed');
    }
    return t.graphql(query, vars);
  };

  await assert.rejects(fetchGithub({ org: 'acme', graphql, rest: t.rest }), /timeline failed/);

  assert.equal(t.log.inFlight, 0);
  const at = t.log.events.indexOf('fail');
  assert.notEqual(at, -1);
  await delay(50);
  assert.deepEqual(t.log.events.slice(at).filter((e) => e.startsWith('start')), [], 'nothing started after the failure');
});

test('a PR closed after the list, or gone by the details, is left out of the snapshot', async () => {
  const { fake } = threePrs();
  const api = fake();
  const graphql = async (query, vars) => {
    const data = await api.graphql(query, vars);
    if (query.includes('nodes(ids')) {
      data.nodes = data.nodes.map((n) => {
        if (n?.id === 'PR_802') return { ...n, state: 'MERGED' };
        if (n?.id === 'PR_803') return null;
        return n;
      });
    }
    return data;
  };

  const snapshot = await fetchGithub({ org: 'acme', graphql, rest: api.rest });

  assert.deepEqual(snapshot.prs.map((p) => p.number), [801]);
  assert.equal(snapshot.prs[0].state, undefined);
});

test('a request that throws at once starts nothing after it', async () => {
  const t = timed(busyRepo(20)(), () => 10);
  const graphql = (query, vars) => {
    if (query.includes('nodes(ids')) {
      t.log.events.push('fail');
      throw new Error('details failed');
    }
    return t.graphql(query, vars);
  };

  await assert.rejects(fetchGithub({ org: 'acme', graphql, rest: t.rest }), /details failed/);

  const at = t.log.events.indexOf('fail');
  assert.notEqual(at, -1);
  await delay(50);
  assert.deepEqual(t.log.events.slice(at).filter((e) => e.startsWith('start')), [], 'nothing started after the failure');
});

test('an activity answer that cannot be read, one tick after it is sent, starts nothing after the first such answer', async () => {
  // Details answer at once, so their slot is freed in the same ticks as the activity answers. Each activity answer
  // waits one tick before it returns. Its data is unreadable, and the failure is recorded when the data is read.
  const api = busyRepo(20)();
  const events = [];
  const graphql = (query, vars) => {
    events.push('start graphql');
    return api.graphql(query, vars);
  };
  const rest = async (path) => {
    events.push('start push');
    await 0;
    if (/feat-[0-6]$/.test(path)) {
      events.push('bad answer');
      return { get data() { events.push('bad read'); return null; }, next: null };
    }
    return api.rest(path);
  };

  await assert.rejects(fetchGithub({ org: 'acme', graphql, rest }), TypeError);

  // The failure is recorded when the data is read, so nothing may start after that read.
  const at = events.indexOf('bad read');
  assert.notEqual(at, -1);
  assert.deepEqual(events.slice(at).filter((e) => e.startsWith('start')), [], 'nothing started after the first failed read');
});

test('base branches start while a push is still outstanding, not after all the pushes', async () => {
  // Pushes are slow and details are quick, so the branches are asked while the pushes are still in flight.
  const t = timed(threePrs().fake(), (kind) => (kind === 'push' ? 200 : 20));

  await fetchGithub({ org: 'acme', graphql: t.graphql, rest: t.rest });

  const events = t.log.events;
  let pushesOpen = 0;
  let overlapped = false;
  for (const event of events) {
    const [what, kind] = event.split(' ');
    if (kind === 'push') pushesOpen += what === 'start' ? 1 : -1;
    if (what === 'start' && kind === 'branch' && pushesOpen > 0) overlapped = true;
  }
  assert.ok(overlapped, `events: ${events.join(', ')}`);
});

test('a base branch is asked for from the PRs that came back, so a PR that closed cannot drop it', async () => {
  const pr = (number, head, base) => ({
    ...toNode(fixture.prs[0]),
    id: `PR_${number}`,
    number,
    headRefName: head,
    baseRefName: base,
    createdAt: '2026-12-14T09:00:00Z',
    timelineItems: { pageInfo: NO_MORE, nodes: [] },
  });
  const nodes = [pr(1, 'feature', 'main'), pr(2, 'child', 'feature')];
  const branches = [{
    repository: fixture.prs[0].repository,
    name: 'feature',
    headCommit: { message: 'feature work', author: { name: 'Ann', login: null, avatarUrl: null }, committedDate: '2026-12-14T08:00:00Z' },
    ci: null,
    mergedPr: null,
  }];
  const api = fakeGithub({ nodes, branches });
  const graphql = async (query, vars) => {
    const data = await api.graphql(query, vars);
    if (query.includes('nodes(ids')) data.nodes = data.nodes.map((n) => (n?.id === 'PR_1' ? { ...n, state: 'MERGED' } : n));
    return data;
  };

  const snapshot = await fetchGithub({ org: 'acme', graphql, rest: api.rest });

  assert.deepEqual(snapshot.prs.map((p) => p.number), [2]);
  assert.deepEqual(snapshot.branches.map((b) => b.name), ['feature']);
  assert.deepEqual(api.log.branchAsks, ['acme/rocket feature']);
});

test('101 open PRs: both list pages, details in groups of 20, 20, 20, 20, 20 and 1, each id asked once, and the order holds when the groups finish out of order', async () => {
  const nodes = Array.from({ length: 101 }, (_, i) => ({
    ...toNode(fixture.prs[0]),
    id: `PR_${i}`,
    number: 900 + i,
    headRefName: `h-${i}`,
    baseRefName: 'main',
    createdAt: '2026-12-14T09:00:00Z',
    timelineItems: { pageInfo: NO_MORE, nodes: [] },
  }));
  const activity = { 'acme/rocket': nodes.map((n) => push(n.headRefName, '2026-12-16T10:00:00Z')) };
  const api = fakeGithub({ nodes, activity });
  // The first group is the slowest, so the groups finish last to first.
  const t = timed(api, (kind, index, args) => (kind === 'detail' ? (5 - Math.floor(Number(args[1].ids[0].slice(3)) / 20)) * 60 : 0));
  const groups = [];
  const finished = [];
  const graphql = async (query, vars) => {
    if (!query.includes('nodes(ids')) return t.graphql(query, vars);
    groups.push(vars.ids);
    const data = await t.graphql(query, vars);
    finished.push(vars.ids[0]);
    return data;
  };

  const snapshot = await fetchGithub({ org: 'acme', graphql, rest: t.rest });

  assert.deepEqual(api.log.searchFirst, [100, 100]);
  assert.deepEqual(groups.map((g) => g.length), [20, 20, 20, 20, 20, 1]);
  assert.deepEqual(groups.flat(), nodes.map((n) => n.id));
  assert.deepEqual(finished, ['PR_100', 'PR_80', 'PR_60', 'PR_40', 'PR_20', 'PR_0']);
  assert.deepEqual(snapshot.prs.map((p) => p.number), nodes.map((n) => n.number));
  assert.deepEqual(snapshot.prs.map((p) => p.pushes), nodes.map(() => ['2026-12-16T10:00:00Z']));
});

// A PR node as GitHub gives it, with its own number and head commit, and the mergeable answer it gives.
const prAt = (number, mergeable, extra = {}) => ({ ...toNode(fixture.prs[0]), id: `PR_c${number}`, number, headRefOid: `HEAD_${number}`, mergeable, ...extra });
test('a conflicting PR takes its files from git, asked for the base tip and the head commit, and the count is the number of files', async () => {
  const files = fakeFiles({ HEAD_901: ['a.js', 'b.js', 'docs/x.md'] });
  const api = fakeGithub({ nodes: [prAt(901, 'CONFLICTING')] });

  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: files })).prs;
  assert.deepEqual(pr.conflicts, { base: 'main', files: ['a.js', 'b.js', 'docs/x.md'], count: 3 });
  assert.deepEqual(files.log.asks, [{ repo: 'acme/rocket', number: 901, base: 'main', baseSha: 'TIP_main', headSha: 'HEAD_901' }]);
});

test('two PRs into one base branch read its tip once, and the tip is the branch as it is now', async () => {
  const files = fakeFiles({ HEAD_902: [], HEAD_903: ['x.js'] });
  const api = fakeGithub({ nodes: [prAt(902, 'CONFLICTING'), prAt(903, 'CONFLICTING')], tips: { 'acme/rocket main': 'NOW_1' } });

  await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: files });
  assert.deepEqual(api.log.tipAsks, [1]);
  assert.deepEqual(files.log.asks.map((ask) => ask.baseSha), ['NOW_1', 'NOW_1']);
});

test('a conflict that git lists with no files is a count of 0, with an empty list', async () => {
  const api = fakeGithub({ nodes: [prAt(909, 'CONFLICTING')] });
  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: fakeFiles({ HEAD_909: [] }) })).prs;
  assert.deepEqual(pr.conflicts, { base: 'main', files: [], count: 0 });
});

test('the fixture conflicting PR #121 has the files git gives, and the other PRs have no conflicts', async () => {
  const api = fakeGithub({ nodes: fixture.prs.map(toNode), branches: fixture.branches });
  const files = fakeFiles(FIXTURE_FILES);
  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: files });
  const conflicting = snapshot.prs.filter((pr) => pr.conflicts !== null);
  assert.deepEqual(conflicting.map((pr) => pr.number), [121]);
  assert.deepEqual(conflicting[0].conflicts, { base: 'main', files: ['docs/setup.md', 'src/api/client.js'], count: 2 });
  assert.deepEqual(files.log.asks.map((ask) => ask.number), [121]);
});

test('a PR GitHub does not say conflicts gets no conflicts, and neither git nor the tips are asked', async () => {
  const files = fakeFiles({ HEAD_902: ['x.js'] });
  const api = fakeGithub({ nodes: [prAt(902, 'MERGEABLE')] });
  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: files })).prs;
  assert.equal(pr.conflicts, null);
  assert.deepEqual(files.log.asks, []);
  assert.deepEqual(api.log.tipAsks, []);
  assert.deepEqual(api.log.rechecks, []);
});

test('a PR GitHub has not worked out (UNKNOWN) is asked once more, and counts as conflicting if the answer says so', async () => {
  const api = fakeGithub({ nodes: [prAt(903, 'UNKNOWN', { mergeableLater: 'CONFLICTING' })] });
  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: fakeFiles({ HEAD_903: ['x.js'] }) })).prs;
  assert.deepEqual(api.log.rechecks, [['PR_c903']]);
  assert.deepEqual(pr.conflicts, { base: 'main', files: ['x.js'], count: 1 });
});

test('a PR still UNKNOWN after the second ask has no conflicts and no icon, and git is not asked', async () => {
  const files = fakeFiles({ HEAD_904: ['x.js'] });
  const api = fakeGithub({ nodes: [prAt(904, 'UNKNOWN', { mergeableLater: 'UNKNOWN' })] });
  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: files })).prs;
  assert.equal(pr.conflicts, null);
  assert.equal(api.log.rechecks.length, 1);
  assert.deepEqual(files.log.asks, []);
});

// The answer to the second ask counts only for the PR as it was listed: same open PR, same head, same base.
for (const [label, extra] of [
  ['had its head move', { headLater: 'HEAD_NEW' }],
  ['was closed', { stateLater: 'CLOSED' }],
  ['had its base changed', { baseLater: 'release' }],
]) {
  test(`an UNKNOWN PR that ${label} before the second ask stays UNKNOWN, and git is not asked`, async () => {
    const files = fakeFiles({ HEAD_915: ['x.js'] });
    const api = fakeGithub({ nodes: [prAt(915, 'UNKNOWN', { mergeableLater: 'CONFLICTING', ...extra })] });
    const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: files })).prs;
    assert.equal(api.log.rechecks.length, 1);
    assert.equal(pr.conflicts, null);
    assert.deepEqual(files.log.asks, []);
  });
}

test('a git service that fails keeps each conflict with files null, and the other PRs and their data stay', async () => {
  const api = fakeGithub({ nodes: [prAt(905, 'CONFLICTING'), ...fixture.prs.map(toNode)], branches: fixture.branches });
  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: fakeFiles({}, { fail: true }) });
  const [pr] = snapshot.prs.filter((p) => p.number === 905);
  assert.deepEqual(pr.conflicts, { base: 'main', files: null, count: null });
  assert.equal(snapshot.prs.length, fixture.prs.length + 1);
  assert.deepEqual(snapshot.prs.find((p) => p.number === 121).conflicts, { base: 'main', files: null, count: null });
});

test('git that has no answer yet for a PR leaves its files null', async () => {
  const api = fakeGithub({ nodes: [prAt(906, 'CONFLICTING')] });
  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: fakeFiles({}) })).prs;
  assert.deepEqual(pr.conflicts, { base: 'main', files: null, count: null });
});

test('a base tip that cannot be read is asked of git as null, and the refresh still finishes', async () => {
  const files = fakeFiles({ HEAD_907: ['x.js'] });
  const api = fakeGithub({ nodes: [prAt(907, 'CONFLICTING')], failTips: true });
  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: files })).prs;
  assert.deepEqual(files.log.asks.map((ask) => ask.baseSha), [null]);
  assert.deepEqual(pr.conflicts, { base: 'main', files: null, count: null });
});

test('more than 1000 files keep the first 1000 in sorted order and the full count', async () => {
  const names = Array.from({ length: 1200 }, (_, i) => `f${String(i).padStart(4, '0')}.js`);
  const api = fakeGithub({ nodes: [prAt(908, 'CONFLICTING')] });
  const [pr] = (await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest, conflictFiles: fakeFiles({ HEAD_908: names }) })).prs;
  assert.equal(pr.conflicts.count, 1200);
  assert.deepEqual(pr.conflicts.files, names.slice(0, 1000));
});
