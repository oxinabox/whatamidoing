import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { fetchGithub } from '../src/sources/github.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/github.json', import.meta.url), 'utf8'));
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const NO_MORE = { hasNextPage: false, endCursor: null };

// The GraphQL shape of a fixture PR, so the fetcher's mapping is tested against the fixture's values.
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

// Fake GitHub. `nodes` are GraphQL PR nodes, `branches` are fixture branches,
// `activity` maps a repo to its pages of push events (newest first), and `more` holds later pages by PR id.
function fakeGithub({ nodes, issueCount, branches = [], activity = {}, more = { timelines: {}, stacks: {} } }) {
  const branchAsks = [];
  const restPaths = [];
  const graphql = async (query, vars = {}) => {
    if (query.includes('search(')) {
      const start = vars.cursor ? Number(vars.cursor) : 0;
      const end = Math.min(start + 20, nodes.length);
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
      branchAsks.push(`${repo} ${vars.branch}`);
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
    if (query.includes('timelineItems(first: 100, after')) return { node: { timelineItems: more.timelines[vars.id].shift() } };
    if (query.includes('entries(first: 100, after')) return { node: { stack: { entries: more.stacks[vars.id].shift() } } };
    throw new Error(`fake GitHub has no answer for: ${query.slice(0, 60)}`);
  };
  const rest = async (path) => {
    restPaths.push(path);
    const url = new URL(path, 'https://api.github.com');
    const repo = url.pathname.match(/^\/repos\/([^/]+\/[^/]+)\//)[1];
    const page = Number(url.searchParams.get('page') ?? 1);
    const pages = activity[repo] ?? [];
    const next = pages[page] ? `https://api.github.com/repos/${repo}/activity?page=${page + 1}` : null;
    return { data: pages[page - 1] ?? [], next };
  };
  return { graphql, rest, branchAsks, restPaths };
}

const pushEvents = (repo, prs) => prs
  .filter((pr) => pr.repository.nameWithOwner === repo)
  .flatMap((pr) => pr.pushes.map((timestamp) => ({ activity_type: 'push', ref: `refs/heads/${pr.headRefName}`, timestamp })))
  .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

test('the snapshot built from the fixture data equals the fixture', async () => {
  const activity = {
    'acme/rocket': [[{ activity_type: 'branch_creation', ref: 'refs/heads/new-thing', timestamp: '2026-12-21T00:00:00Z' },
      ...pushEvents('acme/rocket', fixture.prs)]],
    'acme/engine': [pushEvents('acme/engine', fixture.prs)],
  };
  const api = fakeGithub({ nodes: fixture.prs.map(toNode), branches: fixture.branches, activity });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.match(snapshot.fetchedAt, ISO);
  assert.deepEqual({ ...snapshot, fetchedAt: null }, { ...fixture, fetchedAt: null });
});

test('a branch is asked for only when no open PR has it as head, and not for the default branch', async () => {
  const api = fakeGithub({ nodes: fixture.prs.map(toNode), branches: fixture.branches });

  await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(api.branchAsks, [
    'acme/rocket feat/old-api',
    'acme/rocket feat/done-thing',
    'acme/rocket feat/stale',
    'acme/engine feat/old-api',
  ]);
});

test('pushes are asked once per repo with open PRs, and paging stops before the oldest open PR', async () => {
  const pr = { ...toNode(fixture.prs[0]), createdAt: '2026-12-14T09:00:00Z', headRefName: 'feature-x' };
  const push = (timestamp) => ({ activity_type: 'push', ref: 'refs/heads/feature-x', timestamp });
  const api = fakeGithub({
    nodes: [pr],
    activity: {
      'acme/rocket': [
        [push('2026-12-16T10:00:00Z'), push('2026-12-14T12:00:00Z')],
        [push('2026-12-14T10:00:00Z'), push('2026-12-13T10:00:00Z')],
        [push('2026-12-01T10:00:00Z')],
      ],
    },
  });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.deepEqual(api.restPaths, [
    '/repos/acme/rocket/activity?per_page=100',
    'https://api.github.com/repos/acme/rocket/activity?page=2',
  ]);
  assert.deepEqual(snapshot.prs[0].pushes, ['2026-12-14T10:00:00Z', '2026-12-14T12:00:00Z', '2026-12-16T10:00:00Z']);
});

test('a timeline and a stack longer than one page are read to the end', async () => {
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
      timelines: { [node.id]: [{ pageInfo: NO_MORE, nodes: [review('sam')] }] },
      stacks: { [node.id]: [{ pageInfo: NO_MORE, nodes: [{ position: 1, pullRequest: { number: 8 } }, { position: 3, pullRequest: null }] }] },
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

test('search results are read page by page to the last one', async () => {
  const api = fakeGithub({ nodes: fixture.prs.map(toNode) });

  const snapshot = await fetchGithub({ org: 'acme', graphql: api.graphql, rest: api.rest });

  assert.equal(snapshot.prs.length, fixture.prs.length);
});
