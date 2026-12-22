// Reads one organisation's open PRs, their CI, timelines and stacks, the pushes to their branches,
// and the base branches that no open PR covers. The snapshot holds what GitHub said. The board decides what it means.
const MAX_SEARCH_RESULTS = 1000;
const MAX_IN_FLIGHT = 8; // activity requests at once
const PUSH_TYPES = new Set(['push', 'force_push']);
const CI_STATE = { SUCCESS: 'SUCCESS', FAILURE: 'FAILURE', ERROR: 'FAILURE', PENDING: 'PENDING', EXPECTED: 'PENDING' };
const ITEM_TYPES = 'PULL_REQUEST_REVIEW, READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, REVIEW_REQUESTED_EVENT';

const timeline = (after = '') => `timelineItems(first: 100${after}, itemTypes: [${ITEM_TYPES}]) {
  pageInfo { hasNextPage endCursor }
  nodes {
    __typename
    ... on PullRequestReview { submittedAt state author { __typename login avatarUrl } }
    ... on ReadyForReviewEvent { createdAt }
    ... on ConvertToDraftEvent { createdAt }
    ... on ReviewRequestedEvent { createdAt }
  }
}`;

// Pages of 20, because one search for 100 PRs with their CI made GitHub answer 502.
const SEARCH = `query($q: String!, $cursor: String) {
  viewer { login }
  search(query: $q, type: ISSUE, first: 20, after: $cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      id number title url bodyText isDraft createdAt updatedAt additions deletions
      baseRefName headRefName isCrossRepository
      author { __typename login avatarUrl }
      comments { totalCount }
      labels(first: 100) { nodes { name color } }
      repository { name nameWithOwner defaultBranchRef { name } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      ${timeline()}
      stack { number size baseRefName entries(first: 100) { pageInfo { hasNextPage endCursor } nodes { position pullRequest { number } } } }
    } }
  }
}`;

const TIMELINE_PAGE = `query($id: ID!, $cursor: String) {
  node(id: $id) { ... on PullRequest { ${timeline(', after: $cursor')} } }
}`;

const STACK_PAGE = `query($id: ID!, $cursor: String) {
  node(id: $id) { ... on PullRequest {
    stack { entries(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { position pullRequest { number } } } }
  } }
}`;

const BRANCH = `query($owner: String!, $name: String!, $qualified: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $qualified) { target { ... on Commit {
      message
      author { name user { login avatarUrl } }
      committedDate
      statusCheckRollup { state }
    } } }
    pullRequests(headRefName: $branch, states: MERGED, first: 20, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number url isCrossRepository }
    }
  }
}`;

const key = (repo, name) => `${repo} ${name}`; // git forbids spaces in both names
const ciOf = (rollup) => CI_STATE[rollup?.state] ?? null;

// The newest merged PR from this repo whose head was the branch. A fork PR with the same head name does not count.
// shortcut: only the newest 20 merged PRs with this head are read, so a local merge older than 20 fork merges is missed. Page further if that happens.
const mergedPrOf = (nodes) => {
  const own = nodes.find((p) => !p.isCrossRepository);
  return own ? { number: own.number, url: own.url } : null;
};

// Follows a connection's cursor to the last page, so nothing is cut off.
async function allNodes(graphql, query, id, first, pick) {
  const nodes = [...first.nodes];
  let page = first;
  while (page.pageInfo.hasNextPage) {
    page = pick(await graphql(query, { id, cursor: page.pageInfo.endCursor }));
    nodes.push(...page.nodes);
  }
  return nodes;
}

async function stackOf(graphql, node) {
  const entries = await allNodes(graphql, STACK_PAGE, node.id, node.stack.entries, (d) => d.node.stack.entries);
  return {
    number: node.stack.number,
    size: node.stack.size,
    baseRefName: node.stack.baseRefName,
    entries: entries
      .filter((e) => e.pullRequest)
      .map((e) => ({ position: e.position, pullRequest: { number: e.pullRequest.number } }))
      .sort((a, b) => a.position - b.position),
  };
}

// Filled in by fetchGithub once the pushes step is done, so PR requests need not wait for it.
async function prOf(graphql, node) {
  const timelineNodes = await allNodes(graphql, TIMELINE_PAGE, node.id, node.timelineItems, (d) => d.node.timelineItems);
  return {
    number: node.number,
    title: node.title,
    url: node.url,
    bodyText: [...node.bodyText].slice(0, 240).join(''), // whole characters, so an emoji is never split
    isDraft: node.isDraft,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    additions: node.additions,
    deletions: node.deletions,
    baseRefName: node.baseRefName,
    headRefName: node.headRefName,
    isCrossRepository: node.isCrossRepository,
    author: node.author,
    comments: node.comments,
    labels: node.labels,
    repository: node.repository,
    ci: ciOf(node.commits.nodes[0]?.commit.statusCheckRollup),
    timelineItems: { nodes: timelineNodes },
    pushes: [],
    stack: node.stack && await stackOf(graphql, node),
  };
}

// A fork's head branch lives in the fork, so the base repo's pushes to that name are not its pushes.
function pushesOf(node, pushes) {
  return node.isCrossRepository ? [] : [...(pushes.get(key(node.repository.nameWithOwner, node.headRefName)) ?? [])]
    .sort((a, b) => Date.parse(a) - Date.parse(b));
}

// The requests of one fetch, shared by all its steps: at most MAX_IN_FLIGHT run at once. The first failure is
// kept in `halt`. After it, no request starts and no item of any step starts.
function runner() {
  const halt = { failure: null };
  let free = MAX_IN_FLIGHT;
  const queue = [];
  async function turn(fn) {
    if (free > 0) free -= 1;
    else await new Promise((resolve) => queue.push(resolve));
    try {
      if (halt.failure) throw halt.failure.err;
      return await fn();
    } catch (err) {
      halt.failure ??= { err };
      throw err;
    } finally {
      if (queue.length > 0) queue.shift()(); // the slot goes straight to the next waiter
      else free += 1;
    }
  }
  return { halt, turn };
}

// Runs fn over items, a few at a time. After one fails, no new item starts, and fn gets `stopped()` returning
// true so it can take no next page. Rejects only once every call in flight has settled.
async function mapAll(items, halt, fn) {
  const out = new Array(items.length);
  let next = 0;
  const stopped = () => halt.failure !== null;
  const worker = async () => {
    while (!stopped() && next < items.length) {
      const i = next;
      next += 1;
      try {
        out[i] = await fn(items[i], stopped);
      } catch (err) {
        halt.failure ??= { err };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, items.length) }, worker));
  if (halt.failure) throw halt.failure.err;
  return out;
}

// Pushes to one head branch. The activity API filters by ref, so only that branch's events come back.
// Reads back only to `since`, the createdAt of the oldest open PR with this head.
async function pushTimesOf(rest, { repo, name, since }, stopped) {
  const full = `refs/heads/${name}`;
  let url = `/repos/${repo}/activity?per_page=100&ref=${encodeURIComponent(full)}`;
  const times = [];
  while (url && !stopped()) {
    const page = await rest(url);
    for (const event of page.data) {
      if (PUSH_TYPES.has(event.activity_type) && event.ref === full && Date.parse(event.timestamp) >= since) {
        times.push(event.timestamp);
      }
    }
    const last = page.data.at(-1);
    url = last && Date.parse(last.timestamp) >= since ? page.next : null;
  }
  return times;
}

// One request per head branch that an open PR (not a fork) has.
async function pushesByBranch(rest, prs, halt) {
  const heads = new Map();
  for (const pr of prs) {
    if (pr.isCrossRepository) continue;
    const repo = pr.repository.nameWithOwner;
    const since = Date.parse(pr.createdAt);
    const k = key(repo, pr.headRefName);
    const head = heads.get(k);
    if (head) head.since = Math.min(head.since, since);
    else heads.set(k, { repo, name: pr.headRefName, since });
  }
  const results = await mapAll([...heads], halt, async ([k, head], stopped) => [k, await pushTimesOf(rest, head, stopped)]);
  return new Map(results);
}

// One base branch: its head commit and CI, and its newest merged PR. Null when the branch does not exist.
async function baseBranchOf(graphql, pr) {
  const { repository: repo } = pr;
  const [owner, name] = repo.nameWithOwner.split('/');
  const found = await graphql(BRANCH, { owner, name, qualified: `refs/heads/${pr.baseRefName}`, branch: pr.baseRefName });
  const commit = found.repository.ref?.target;
  if (!commit) return null;
  return {
    repository: repo,
    name: pr.baseRefName,
    headCommit: {
      message: commit.message,
      author: {
        name: commit.author?.name ?? null,
        login: commit.author?.user?.login ?? null,
        avatarUrl: commit.author?.user?.avatarUrl ?? null,
      },
      committedDate: commit.committedDate,
    },
    ci: ciOf(commit.statusCheckRollup),
    mergedPr: mergedPrOf(found.repository.pullRequests.nodes),
  };
}

// A base branch is a candidate when an open PR merges into it, no open PR has it as head, and it is not the default branch.
async function baseBranches(graphql, prs, halt) {
  const openHeads = new Set(prs
    .filter((pr) => !pr.isCrossRepository)
    .map((pr) => key(pr.repository.nameWithOwner, pr.headRefName)));
  const seen = new Set();
  const candidates = [];
  for (const pr of prs) {
    const { repository: repo } = pr;
    const k = key(repo.nameWithOwner, pr.baseRefName);
    if (seen.has(k) || openHeads.has(k) || repo.defaultBranchRef?.name === pr.baseRefName) continue;
    seen.add(k);
    candidates.push(pr);
  }
  const found = await mapAll(candidates, halt, (pr) => baseBranchOf(graphql, pr));
  return found.filter((branch) => branch !== null);
}

export async function fetchGithub({ org, graphql: send, rest: sendRest }) {
  const { halt, turn } = runner();
  const graphql = (query, variables) => turn(() => send(query, variables));
  const rest = (path) => turn(() => sendRest(path));
  const nodes = [];
  let cursor = null;
  let viewer = null;
  for (;;) {
    const data = await graphql(SEARCH, { q: `org:${org} is:pr is:open`, cursor });
    viewer = data.viewer;
    if (cursor === null && data.search.issueCount > MAX_SEARCH_RESULTS) {
      throw new Error(`${org} has ${data.search.issueCount} open PRs. GitHub search returns at most ${MAX_SEARCH_RESULTS}, so some would be missed.`);
    }
    nodes.push(...data.search.nodes);
    if (!data.search.pageInfo.hasNextPage) break;
    cursor = data.search.pageInfo.endCursor;
  }

  // The pushes, the PRs and the base branches need only the search, so they run side by side.
  // Every request they make shares the one limit. A failure is the first one in time, reported once all have settled.
  const settled = await Promise.allSettled([
    pushesByBranch(rest, nodes, halt),
    mapAll(nodes, halt, (node) => prOf(graphql, node)),
    baseBranches(graphql, nodes, halt),
  ]);
  for (const result of settled) if (result.status === 'rejected') throw result.reason;
  const [pushes, prs, branches] = settled.map((result) => result.value);
  prs.forEach((pr, i) => { pr.pushes = pushesOf(nodes[i], pushes); });

  return {
    fetchedAt: new Date().toISOString(),
    viewer: { login: viewer.login },
    prs,
    branches,
  };
}
