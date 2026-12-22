import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { fetchGithub } from '../src/sources/github.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/github.json', import.meta.url), 'utf8'));
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const NO_MORE = { hasNextPage: false, endCursor: null };

// The GraphQL shape of a fixture PR, so the fetcher's mapping is tested against the fixture's values.
// shortcut: the fixture has no isCrossRepository yet, so it defaults to false here. Drop this once the fixture has it.
const toNode = (pr) => ({
  id: `PR_${pr.repository.nameWithOwner}#${pr.number}`,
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
  author: pr.author,
  comments: pr.comments,
  labels: pr.labels,
  repository: pr.repository,
  commits: { nodes: [{ commit: { statusCheckRollup: pr.ci === null ? null : { state: pr.ci } } }] },
  timelineItems: { pageInfo: NO_MORE, nodes: pr.timelineItems.nodes },
  stack: pr.stack && {
    number: pr.stack.number,
    size: pr.stack.size,
    baseRefName: pr.stack.baseRefName,
    entries: { pageInfo: NO_MORE, nodes: pr.stack.entries },
  },
});

// Hands out the next queued page for a PR, and only if it is asked with the cursor the previous page gave.
function takePage(queues, id, cursor) {
  const next = (queues[id] ?? []).shift();
  if (!next) throw new Error(`fake GitHub has no page left for ${id}`);
  if (next.after !== cursor) throw new Error(`page for ${id} was asked with cursor ${cursor}, expected ${next.after}`);
  return next.page;
}

// Fake GitHub. `nodes` are GraphQL PR nodes, `branches` are fixture branches,
// `activity` maps a repo to its pages of push events (newest first), and `more` holds later pages by PR id.
// Search serves pages of the size the query asks for. It fails for a size over 20, or for a cursor it did not give.
function fakeGithub({ nodes, issueCount, branches = [], activity = {}, more = { timelines: {}, stacks: {} } }) {
  const log = { searchFirst: [], branchAsks: [], restPaths: [] };
  let searchExpect = null;
  const graphql = async (query, vars = {}) => {
    if (query.includes('search(')) {
      const first = Number(query.match(/search\([^)]*first: (\d+)/)[1]);
      log.searchFirst.push(first);
      if (first > 20) throw new Error(`search asked for ${first} PRs in one page`);
      if (vars.cursor !== searchExpect) throw new Error(`search asked with cursor ${vars.cursor}, expected ${searchExpect}`);
      const start = Number(vars.cursor ?? 0);
      const end = Math.min(start + first, nodes.length);
      searchExpect = String(end);
      return {
        viewer: { login: 'me-user' },
        search: {
          issueCount: issueCount ?? nodes.length,
          pageInfo: { hasNextPage: end < nodes.length, endCursor: String(end) },
          nodes: nodes.slice(start, end),
        },
      };
    }
    if (query.includes('ref(qualifiedName')) {
      const repo = `${vars.owner}/${vars.name}`;
      log.branchAsks.push(`${repo} ${vars.branch}`);
      const found = branches.find((b) => b.repository.nameWithOwner === repo && b.name === vars.branch);
      const author = found?.headCommit.author;
      return {
        repository: {
          ref: found && {
            target: {
              message: found.headCommit.message,
              author: { name: author.name, user: author.login ? { login: author.login, avatarUrl: author.avatarUrl } : null },
              committedDate: found.headCommit.committedDate,
              statusCheckRollup: found.ci === null ? null : { state: found.ci },
            },
          },
          pullRequests: { nodes: found?.mergedPr ? [found.mergedPr] : [] },
        },
      };
    }
    if (query.includes('timelineItems(first: 100, after')) {
      return { node: { timelineItems: takePage(more.timelines, vars.id, vars.cursor) } };
    }
    if (query.includes('entries(first: 100, after')) {
      return { node: { stack: { entries: takePage(more.stacks, vars.id, vars.cursor) } } };
    }
    throw new Error(`fake GitHub has no answer for: ${query.slice(0, 60)}`);
  };
  const rest = async (path) => {
    log.restPaths.push(path);
    const url = new URL(path, 'https://api.github.com');
    const repo = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\//)[1];
    const page = Number(url.searchParams.get('page') ?? 1);
    const pages = activity[repo] ?? [];
    const next = pages[page] ? `https://api.github.com/repos/${repo}/activity?page=${page + 1}` : null;
    return { data: pages[page - 1] ?? [], next };
  };
  return { graphql, rest, log };
}

const push = (ref, timestamp) => ({ activity_type: 'push', ref: `refs/heads/${ref}`, timestamp });

const pushEvents = (repo, prs) => prs
  .filter((pr) => pr.repository.nameWithOwner === repo)
  .flatMap((pr) => pr.pushes.map((timestamp) => push(pr.headRefName, timestamp)))
  .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

test('the snapshot built from the fixture data equals the fixture, and search pages are asked for 20', async () => {
  const activity = {
    'acme/rocket': [[{ activity_type: 'branch_creation', ref: 'refs/heads/new-thing', timestamp: '2026-12-21T00:00:00Z' },
      ...pushEvents('acme/rocket', fixture.prs)]],
    'acme/engine': [pushEvents('acme/engine', fixture.prs)],
  };
  const api = fakeGithub({ nodes: fixture.prs.map(toNode), branches: fixture.branches, activity });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.match(snapshot.fetchedAt, ISO);
  assert.deepEqual({ ...snapshot, fetchedAt: null }, {
    ...fixture,
    fetchedAt: null,
    prs: fixture.prs.map((pr) => ({ isCrossRepository: false, ...pr })),
  });
  assert.deepEqual(api.log.searchFirst, [20, 20]);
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

test('pushes are asked once per repo with open PRs, and paging stops before the oldest open PR', async () => {
  const pr = { ...toNode(fixture.prs[0]), createdAt: '2026-12-14T09:00:00Z', headRefName: 'feature-x' };
  const api = fakeGithub({
    nodes: [pr],
    activity: {
      'acme/rocket': [
        [push('feature-x', '2026-12-16T10:00:00Z'), push('feature-x', '2026-12-14T12:00:00Z')],
        [push('feature-x', '2026-12-14T10:00:00Z'), push('feature-x', '2026-12-13T10:00:00Z')],
        [push('feature-x', '2026-12-01T10:00:00Z')],
      ],
    },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(api.log.restPaths, [
    '/repos/acme/rocket/activity?per_page=100',
    'https://api.github.com/repos/acme/rocket/activity?page=2',
  ]);
  assert.deepEqual(snapshot.prs[0].pushes, ['2026-12-14T10:00:00Z', '2026-12-14T12:00:00Z', '2026-12-16T10:00:00Z']);
});

test('two open PRs in one repo share one activity fetch, which reaches back to the older one', async () => {
  const older = { ...toNode(fixture.prs[0]), id: 'PR_older', number: 202, headRefName: 'feature-b', createdAt: '2026-12-14T09:00:00Z' };
  const newer = { ...toNode(fixture.prs[0]), id: 'PR_newer', number: 201, headRefName: 'feature-a', createdAt: '2026-12-16T09:00:00Z' };
  const api = fakeGithub({
    nodes: [newer, older],
    activity: {
      'acme/rocket': [
        [push('feature-a', '2026-12-16T10:00:00Z'), push('feature-b', '2026-12-15T10:00:00Z'), push('feature-b', '2026-12-14T10:00:00Z')],
        [push('feature-b', '2026-12-13T10:00:00Z')],
      ],
    },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(api.log.restPaths, [
    '/repos/acme/rocket/activity?per_page=100',
    'https://api.github.com/repos/acme/rocket/activity?page=2',
  ]);
  const pushesOf = (number) => snapshot.prs.find((p) => p.number === number).pushes;
  assert.deepEqual(pushesOf(201), ['2026-12-16T10:00:00Z']);
  assert.deepEqual(pushesOf(202), ['2026-12-14T10:00:00Z', '2026-12-15T10:00:00Z']);
});

test('a fork PR has no pushes, and its head branch does not cover a base branch of the repo', async () => {
  const fork = { ...toNode(fixture.prs[0]), id: 'PR_fork', number: 500, headRefName: 'feat/x', baseRefName: 'feat/y', isCrossRepository: true, createdAt: '2026-12-10T09:00:00Z' };
  const own = { ...toNode(fixture.prs[0]), id: 'PR_own', number: 501, headRefName: 'other', baseRefName: 'feat/x', createdAt: '2026-12-12T09:00:00Z' };
  const api = fakeGithub({
    nodes: [fork, own],
    activity: { 'acme/rocket': [[push('feat/x', '2026-12-16T10:00:00Z')]] },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  const forkPr = snapshot.prs.find((p) => p.number === 500);
  assert.equal(forkPr.isCrossRepository, true);
  assert.deepEqual(forkPr.pushes, []);
  assert.deepEqual(api.log.branchAsks, ['acme/rocket feat/y', 'acme/rocket feat/x']);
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

test('more than 1000 open PRs is a failure, not a partial list', async () => {
  const api = fakeGithub({ nodes: fixture.prs.map(toNode), issueCount: 1001 });

  await assert.rejects(fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest }), /1001 open PRs/);
});

test('CI states map to SUCCESS, FAILURE, PENDING or null', async () => {
  const withRollup = (state) => ({ ...toNode(fixture.prs[0]), commits: { nodes: [{ commit: { statusCheckRollup: state === null ? null : { state } } }] } });
  const api = fakeGithub({ nodes: ['SUCCESS', 'ERROR', 'FAILURE', 'EXPECTED', 'PENDING', null].map(withRollup) });

  const { prs } = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(prs.map((p) => p.ci), ['SUCCESS', 'FAILURE', 'FAILURE', 'PENDING', 'PENDING', null]);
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
