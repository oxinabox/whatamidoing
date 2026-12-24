// Reads one organisation's open PRs, their CI, timelines and stacks, the pushes to their branches,
// and the base branches that no open PR covers. The snapshot holds what GitHub said. The board decides what it means.
const MAX_SEARCH_RESULTS = 1000;
const LIST_PAGE = 100; // the light list: only what the pushes and base branches need
const DETAIL_GROUP = 20; // PRs per details request: 100 with CI made GitHub answer 502
const MAX_IN_FLIGHT = 8; // GitHub requests at once, all of them: every call of one fetch shares this
const PUSH_TYPES = new Set(['push', 'force_push']);
const CI_STATE = { SUCCESS: 'SUCCESS', FAILURE: 'FAILURE', ERROR: 'FAILURE', PENDING: 'PENDING', EXPECTED: 'PENDING' };
const ITEM_TYPES = 'PULL_REQUEST_REVIEW, READY_FOR_REVIEW_EVENT, CONVERT_TO_DRAFT_EVENT, REVIEW_REQUESTED_EVENT';
const CONFLICT_FILES = 300; // a PR with more changed files is not worked out: the compare API gives no more than this
const CONFLICT_LIST = 100; // paths kept per PR: the count still holds the full number
const CONFLICT_GROUP = 100; // paths per blob request, two aliases each
const RECHECK = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id mergeable } } }`;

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

// The list: enough for the push times. The base branches come from the details, so the list needs no more.
const LIST = `query($q: String!, $cursor: String) {
  viewer { login }
  search(query: $q, type: ISSUE, first: ${LIST_PAGE}, after: $cursor) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      id createdAt headRefName isCrossRepository
      repository { nameWithOwner }
    } }
  }
}`;

// A commit's check runs and statuses, a page at a time. A job that ran again is listed once per run. Each run
// carries what tells it apart from other jobs (its app, workflow and event) and which run is the later one:
// a check run's databaseId, a status's createdAt.
const contextSelection = (after = '') => `contexts(first: 100${after}) {
  pageInfo { hasNextPage endCursor }
  nodes { __typename ... on CheckRun { databaseId name status conclusion checkSuite { app { slug name databaseId } workflowRun { event workflow { databaseId name } } } } ... on StatusContext { context state createdAt } }
}`;
const CHECKS_PAGE = `query($id: ID!, $cursor: String) {
  node(id: $id) { ... on Commit { statusCheckRollup { ${contextSelection(', after: $cursor')} } } }
}`;

const commentSelection = (after = '') => `comments(first: 100${after}) { totalCount pageInfo { hasNextPage endCursor } nodes { author { __typename login } } }`;

// The details of listed PRs, a group at a time. `state` is only checked, never put in the snapshot.
const DETAILS = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on PullRequest {
    id state number title url bodyText isDraft createdAt updatedAt additions deletions
    baseRefName headRefName headRefOid isCrossRepository mergeable
    author { __typename login avatarUrl }
    ${commentSelection()}
    labels(first: 100) { nodes { name color } }
    repository { name nameWithOwner defaultBranchRef { name } }
    autoMergeRequest { enabledAt }
    commits(last: 1) { nodes { commit { id statusCheckRollup { state ${contextSelection()} } } } }
    ${timeline()}
    stack { number size baseRefName entries(first: 100) { pageInfo { hasNextPage endCursor } nodes { position pullRequest { number } } } }
  } }
}`;

const TIMELINE_PAGE = `query($id: ID!, $cursor: String) {
  node(id: $id) { ... on PullRequest { ${timeline(', after: $cursor')} } }
}`;

const COMMENTS_PAGE = `query($id: ID!, $cursor: String) {
  node(id: $id) { ... on PullRequest {
    ${commentSelection(', after: $cursor')}
  } }
}`;

const STACK_PAGE = `query($id: ID!, $cursor: String) {
  node(id: $id) { ... on PullRequest {
    stack { entries(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { position pullRequest { number } } } }
  } }
}`;

const BRANCH = `query($owner: String!, $name: String!, $qualified: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $qualified) { target { ... on Commit {
      id
      message
      author { name user { login avatarUrl } }
      committedDate
      statusCheckRollup { state ${contextSelection()} }
    } } }
    pullRequests(headRefName: $branch, states: MERGED, first: 20, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number url isCrossRepository }
    }
  }
}`;

const key = (repo, name) => `${repo} ${name}`; // git forbids spaces in both names
const ciOf = (rollup) => CI_STATE[rollup?.state] ?? null;

const LIST_CAP = 20; // names kept per list: the count still holds the full number
// Every state GitHub gives a check, under the bucket it counts in. A state not listed counts as failed, so nothing unknown passes.
const BUCKET = new Map([
  ['SUCCESS', 'passed'],
  ['NEUTRAL', 'skipped'],
  ['SKIPPED', 'skipped'],
  ['FAILURE', 'failed'], ['ERROR', 'failed'], ['TIMED_OUT', 'failed'], ['CANCELLED', 'failed'],
  ['ACTION_REQUIRED', 'failed'], ['STARTUP_FAILURE', 'failed'],
  ['STALE', 'running'], // gh shows a stale check as running, so it is not a failure
  ['REQUESTED', 'running'], ['QUEUED', 'running'], ['IN_PROGRESS', 'running'], ['WAITING', 'running'],
  ['PENDING', 'running'], ['EXPECTED', 'running'],
]);
const bucketOf = (state) => BUCKET.get(state) ?? 'failed';
// A check run is judged by its conclusion once it is complete, and by its status until then.
const stateOfCheck = (node) => {
  if (node.__typename === 'StatusContext') return node.state;
  return node.status === 'COMPLETED' ? node.conclusion : node.status;
};
const nameOfCheck = (node) => (node.__typename === 'StatusContext' ? node.context : node.name);

// The job a check run belongs to: its app, workflow, event and name. A job that ran again in the same workflow and
// event has all four the same. The same name in another workflow or event is another job. JSON keeps the parts apart,
// whatever characters a name holds. A run from an app with no workflow run has a null workflow and event.
// Null when GitHub gave no app, or a workflow run with no workflow id or event: then nothing says which job the run is,
// so it is never merged with another. The display name is never used as an id.
const jobOf = (node) => {
  const suite = node.checkSuite;
  const app = suite?.app?.slug;
  if (!app) return null;
  const run = suite.workflowRun;
  if (run && (typeof run.workflow?.databaseId !== 'number' || typeof run.event !== 'string')) return null;
  return JSON.stringify(['check', app, run ? run.workflow.databaseId : null, run?.event ?? null, node.name]);
};
// Where a run sits in time, larger for a later run. Null when GitHub gave none: a check run's databaseId, a status's createdAt.
const orderOf = (node) => {
  if (node.__typename === 'StatusContext') {
    const t = Date.parse(node.createdAt);
    return Number.isNaN(t) ? null : t;
  }
  return typeof node.databaseId === 'number' ? node.databaseId : null;
};
// The worse of two runs of one job that ended at the same time: a failure over a running check, over a skip, over a pass.
const WORSE = { failed: 3, running: 2, skipped: 1, passed: 0 };
const worseOf = (a, b) => (WORSE[bucketOf(stateOfCheck(b))] > WORSE[bucketOf(stateOfCheck(a))] ? b : a);
// Where a check ran: its workflow, else its app. Null when GitHub gives neither.
const whoOf = (node) => node.checkSuite?.workflowRun?.workflow?.name ?? node.checkSuite?.app?.name ?? null;
const eventOf = (node) => node.checkSuite?.workflowRun?.event ?? null;
// The names to show for failed and running checks, in the same order. A name two of them share gets its workflow (or
// app) in front: "workflow / name". If two labels still match, the event goes in too. Other names stay as they are.
function labelsFor(nodes) {
  const countOf = (values) => {
    const counts = new Map();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    return counts;
  };
  const names = nodes.map(nameOfCheck);
  const sameName = countOf(names);
  const withWho = names.map((name, i) => (sameName.get(name) > 1 && whoOf(nodes[i]) ? `${whoOf(nodes[i])} / ${name}` : name));
  const sameLabel = countOf(withWho);
  return withWho.map((label, i) => (sameLabel.get(label) > 1 && whoOf(nodes[i]) && eventOf(nodes[i])
    ? `${whoOf(nodes[i])} (${eventOf(nodes[i])}) / ${names[i]}`
    : label));
}
// The runs that count, one per job where that can be shown. A run replaces an earlier run of the same job only when
// both have a job and a time, and the earlier run is the older one. Equal times keep the worse run. Everything else is
// kept, so a failure is never lost to something GitHub left out. A status is one job by its context.
function latestRuns(nodes) {
  const groups = new Map();
  const kept = [];
  for (const node of nodes) {
    const job = node.__typename === 'StatusContext' ? JSON.stringify(['status', node.context]) : jobOf(node);
    if (job === null) {
      kept.push(node);
      continue;
    }
    const runs = groups.get(job) ?? [];
    groups.set(job, runs);
    const at = orderOf(node);
    const i = at === null ? -1 : runs.findIndex((run) => orderOf(run) !== null);
    if (i === -1) {
      runs.push(node);
      continue;
    }
    const cmp = at - orderOf(runs[i]);
    if (cmp > 0) runs[i] = node;
    else if (cmp === 0) runs[i] = worseOf(runs[i], node);
    // else this run is the older one, and the kept run already says where the job ended
  }
  return [...groups.values()].flat().concat(kept);
}

// The checks of one commit, or null when it has no CI. Each job counts once, by its latest run, as GitHub's own
// checks list shows it. Names are text from GitHub, so they are kept as they are. Every page is read, since the latest
// run of a job may be on any page. An extra page that fails leaves this commit with no details (null), and the refresh
// goes on: `ci` is still GitHub's own verdict.
// shortcut: a commit with thousands of checks costs one request per 100 of them. Upgrade if refreshes slow down.
// A page is used only whole: every node is a check or status with a name, and the page says whether another follows.
// A part that is missing or broken gives no details at all, never a count that leaves a check out.
const readable = (page) => Array.isArray(page?.nodes)
  && page.nodes.every((node) => node && (node.__typename === 'CheckRun' || node.__typename === 'StatusContext') && typeof nameOfCheck(node) === 'string')
  && typeof page.pageInfo?.hasNextPage === 'boolean'
  && (!page.pageInfo.hasNextPage || typeof page.pageInfo.endCursor === 'string');
async function checksOf(soft, commit) {
  const rollup = commit?.statusCheckRollup;
  if (!rollup) return null;
  const nodes = [];
  try {
    let page = rollup.contexts;
    for (;;) {
      if (!readable(page)) return null;
      nodes.push(...page.nodes);
      if (!page.pageInfo.hasNextPage) break;
      page = await soft(CHECKS_PAGE, { id: commit.id, cursor: page.pageInfo.endCursor }, (d) => d.node.statusCheckRollup.contexts);
    }
  } catch {
    return null;
  }
  const all = latestRuns(nodes);
  const kinds = all.map((node) => bucketOf(stateOfCheck(node)));
  // Labels are made over every failed and running check, not only the ones kept, so a name shared by two is told apart.
  const shown = all.map((_, i) => i).filter((i) => kinds[i] === 'failed' || kinds[i] === 'running');
  const labelOf = new Map(labelsFor(shown.map((i) => all[i])).map((label, j) => [shown[j], label]));
  const counts = { passed: 0, skipped: 0, failed: 0, running: 0 };
  const names = { failed: [], running: [] };
  all.forEach((_, i) => {
    const kind = kinds[i];
    counts[kind] += 1;
    if ((kind === 'failed' || kind === 'running') && names[kind].length < LIST_CAP) names[kind].push(String(labelOf.get(i)));
  });
  return {
    passed: counts.passed,
    skipped: counts.skipped,
    failed: names.failed,
    failedCount: counts.failed,
    running: names.running,
    runningCount: counts.running,
  };
}

// The newest merged PR from this repo whose head was the branch. A fork PR with the same head name does not count.
// shortcut: only the newest 20 merged PRs with this head are read, so a local merge older than 20 fork merges is missed. Page further if that happens.
const mergedPrOf = (nodes) => {
  const own = nodes.find((p) => !p.isCrossRepository);
  return own ? { number: own.number, url: own.url } : null;
};

// Follows a connection's cursor to the last page, so nothing is cut off. `pick` reads one answer's connection.
async function allNodes(graphql, query, id, first, pick) {
  const nodes = [...first.nodes];
  let page = first;
  while (page.pageInfo.hasNextPage) {
    page = await graphql(query, { id, cursor: page.pageInfo.endCursor }, pick);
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

// One entry per person who wrote a plain comment, sorted by login. A deleted account has no author, so it is left out.
function authorsOf(comments) {
  const byLogin = new Map();
  for (const { author } of comments) if (author) byLogin.set(author.login, { __typename: author.__typename, login: author.login });
  return [...byLogin.values()].sort((a, b) => (a.login < b.login ? -1 : 1));
}

async function prOf(graphql, soft, node) {
  const timelineNodes = await allNodes(graphql, TIMELINE_PAGE, node.id, node.timelineItems, (d) => d.node.timelineItems);
  const commentNodes = await allNodes(graphql, COMMENTS_PAGE, node.id, node.comments, (d) => d.node.comments);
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
    comments: { totalCount: node.comments.totalCount },
    commentAuthors: authorsOf(commentNodes),
    labels: node.labels,
    repository: node.repository,
    ci: ciOf(node.commits.nodes[0]?.commit.statusCheckRollup),
    checks: await checksOf(soft, node.commits.nodes[0]?.commit),
    mergeable: node.mergeable, // GitHub's answer: MERGEABLE, CONFLICTING or UNKNOWN
    conflicts: null, // set after the other requests, for a PR GitHub says conflicts
    autoMerge: Boolean(node.autoMergeRequest), // GitHub answers null when no auto-merge is set
    timelineItems: { nodes: timelineNodes },
    stack: node.stack && await stackOf(graphql, node),
  };
}

// A fork's head branch lives in the fork, so the base repo's pushes to that name are not its pushes.
function pushesOf(pr, pushes) {
  return pr.isCrossRepository ? [] : [...(pushes.get(key(pr.repository.nameWithOwner, pr.headRefName)) ?? [])]
    .sort((a, b) => Date.parse(a) - Date.parse(b));
}

// The requests of one fetch, shared by all its steps: at most MAX_IN_FLIGHT run at once. Each call reads its
// answer inside its slot, so a failure while reading stops the rest before the slot goes on. The first failure
// is kept in `halt`. After it, no request starts and no item of any step starts.
function runner() {
  const halt = { failure: null };
  let free = MAX_IN_FLIGHT;
  const queue = [];
  // A soft call (an extra page of detail) does not stop the others when it fails: its caller decides what that means.
  async function turn(send, read, soft = false) {
    if (free > 0) free -= 1;
    else await new Promise((resolve) => queue.push(resolve));
    try {
      if (halt.failure) throw halt.failure.err;
      return read(await send());
    } catch (err) {
      if (!soft) halt.failure ??= { err };
      throw err;
    } finally {
      if (queue.length > 0) queue.shift()(); // the slot goes straight to the next waiter
      else free += 1;
    }
  }
  return { halt, turn };
}

// Runs fn over items, a few at a time. After one fails, no new item starts. Rejects only once every call in
// flight has settled.
async function mapAll(items, halt, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (halt.failure === null && next < items.length) {
      const i = next;
      next += 1;
      try {
        out[i] = await fn(items[i]);
      } catch (err) {
        halt.failure ??= { err };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, items.length) }, worker));
  if (halt.failure) throw halt.failure.err;
  return out;
}

// The details of the listed PRs, in groups. A PR no longer open, or no longer there, is left out. `facts` keeps what
// the conflicts step needs and the snapshot does not: each PR's node id and its head commit.
async function detailsOf(graphql, soft, listed, halt, facts) {
  const groups = [];
  for (let i = 0; i < listed.length; i += DETAIL_GROUP) groups.push(listed.slice(i, i + DETAIL_GROUP).map((pr) => pr.id));
  const answers = await mapAll(groups, halt, (ids) => graphql(DETAILS, { ids }, (d) => d.nodes.filter((n) => n?.state === 'OPEN')));
  return mapAll(answers.flat(), halt, async (node) => {
    const pr = await prOf(graphql, soft, node);
    facts.set(pr, { id: node.id, headRefOid: node.headRefOid });
    return pr;
  });
}

// Pushes to one head branch. The activity API filters by ref, so only that branch's events come back.
// Reads back only to `since`, the createdAt of the oldest open PR with this head.
async function pushTimesOf(rest, { repo, name, since }) {
  const full = `refs/heads/${name}`;
  const readPage = (answer) => {
    const last = answer.data.at(-1);
    return {
      times: answer.data
        .filter((event) => PUSH_TYPES.has(event.activity_type) && event.ref === full && Date.parse(event.timestamp) >= since)
        .map((event) => event.timestamp),
      next: last && Date.parse(last.timestamp) >= since ? answer.next : null,
    };
  };
  const times = [];
  let url = `/repos/${repo}/activity?per_page=100&ref=${encodeURIComponent(full)}`;
  while (url) {
    const page = await rest(url, readPage);
    times.push(...page.times);
    url = page.next;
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
  const results = await mapAll([...heads], halt, async ([k, head]) => [k, await pushTimesOf(rest, head)]);
  return new Map(results);
}

// One base branch: its head commit and CI, and its newest merged PR. Null when the branch does not exist.
async function branchOf(soft, found, pr) {
  const commit = found.repository.ref?.target;
  if (!commit) return null;
  return {
    repository: pr.repository,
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
    checks: await checksOf(soft, commit),
    mergedPr: mergedPrOf(found.repository.pullRequests.nodes),
  };
}

// A base branch is a candidate when an open PR merges into it, no open PR has it as head, and it is not the default branch.
async function baseBranches(graphql, soft, prs, halt) {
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
  const found = await mapAll(candidates, halt, async (pr) => {
    const [owner, name] = pr.repository.nameWithOwner.split('/');
    // The branch's checks may take more requests, so they run after this one has returned, not inside its slot.
    const data = await graphql(BRANCH, { owner, name, qualified: `refs/heads/${pr.baseRefName}`, branch: pr.baseRefName });
    return branchOf(soft, data, pr);
  });
  return found.filter((branch) => branch !== null);
}

// GitHub says whether a PR conflicts, not which files. The files are worked out: a file the PR changes counts when its
// blob on the base branch now differs from its blob at the merge base. A file missing on one side is a state of its own,
// and a rename also checks its old path. Git may still merge some of these by itself, so the text says "changed on both sides".
const encodeRef = (name) => name.split('/').map(encodeURIComponent).join('/');
const unknownConflicts = (pr) => ({ base: pr.baseRefName, files: null, count: null });
// One alias per commit and path, so one request reads a group of paths. A missing file answers null.
function blobsQuery(repo, exprs) {
  const [owner, name] = repo.split('/');
  const fields = exprs.map((expr, i) => `b${i}: object(expression: ${JSON.stringify(expr)}) { oid }`);
  return `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ${fields.join(' ')} } }`;
}

async function conflictFilesOf(graphql, rest, pr, headSha) {
  const repo = pr.repository.nameWithOwner;
  const compare = await rest(`/repos/${repo}/compare/${encodeRef(pr.baseRefName)}...${headSha}`, (answer) => answer.data);
  const mergeBase = compare.merge_base_commit?.sha;
  const changed = compare.files;
  if (typeof mergeBase !== 'string' || !Array.isArray(changed) || changed.some((f) => typeof f?.filename !== 'string')) {
    throw new Error('compare answer not as expected');
  }
  if (changed.length >= CONFLICT_FILES) return unknownConflicts(pr);

  const paths = [...new Set(changed.flatMap((f) => [f.filename, f.previous_filename].filter((p) => typeof p === 'string')))];
  const blobs = new Map(); // path -> [blob at the merge base, blob on the base branch now]
  for (let i = 0; i < paths.length; i += CONFLICT_GROUP) {
    const group = paths.slice(i, i + CONFLICT_GROUP);
    const exprs = group.flatMap((path) => [`${mergeBase}:${path}`, `${pr.baseRefName}:${path}`]);
    const found = await graphql(blobsQuery(repo, exprs), {}, (data) => data.repository);
    group.forEach((path, j) => blobs.set(path, [found[`b${2 * j}`]?.oid ?? null, found[`b${2 * j + 1}`]?.oid ?? null]));
  }
  const changedOnBase = (path) => {
    const [atBase, now] = blobs.get(path);
    return atBase !== now;
  };
  const kept = changed
    .filter((f) => [f.filename, f.previous_filename].some((p) => typeof p === 'string' && changedOnBase(p)))
    .map((f) => f.filename);
  const names = [...new Set(kept)].sort();
  return { base: pr.baseRefName, files: names.slice(0, CONFLICT_LIST), count: names.length };
}

// Never fails the refresh: a PR whose files cannot be worked out keeps its conflict, with files null.
async function conflictsOf(graphql, rest, pr, headSha) {
  try {
    return await conflictFilesOf(graphql, rest, pr, headSha);
  } catch {
    return unknownConflicts(pr);
  }
}

// A PR GitHub has not worked out yet is asked once more, in groups. Still unknown, it has no conflicts and no icon.
async function recheckUnknown(graphql, prs, facts) {
  const unknown = prs.filter((pr) => pr.mergeable === 'UNKNOWN');
  const groups = [];
  for (let i = 0; i < unknown.length; i += DETAIL_GROUP) groups.push(unknown.slice(i, i + DETAIL_GROUP));
  await Promise.all(groups.map(async (group) => {
    try {
      const nodes = await graphql(RECHECK, { ids: group.map((pr) => facts.get(pr).id) }, (data) => data.nodes);
      group.forEach((pr, i) => {
        if (nodes[i]?.id === facts.get(pr).id) pr.mergeable = nodes[i].mergeable;
      });
    } catch {
      // Still unknown: the PR keeps no conflicts.
    }
  }));
}

// The conflicts of the PRs that GitHub says conflict. No such PR means no request here at all.
async function conflictsFor(graphql, rest, prs, facts) {
  await recheckUnknown(graphql, prs, facts);
  await Promise.all(prs
    .filter((pr) => pr.mergeable === 'CONFLICTING')
    .map(async (pr) => {
      pr.conflicts = await conflictsOf(graphql, rest, pr, facts.get(pr).headRefOid);
    }));
}

// Every open PR of the org, a page at a time, with what the later steps need. Checks the count first.
async function listOpenPrs(graphql, org) {
  const listed = [];
  let cursor = null;
  let viewer = null;
  for (;;) {
    const data = await graphql(LIST, { q: `org:${org} is:pr is:open`, cursor });
    viewer = data.viewer;
    if (cursor === null && data.search.issueCount > MAX_SEARCH_RESULTS) {
      throw new Error(`${org} has ${data.search.issueCount} open PRs. GitHub search returns at most ${MAX_SEARCH_RESULTS}, so some would be missed.`);
    }
    listed.push(...data.search.nodes);
    if (!data.search.pageInfo.hasNextPage) break;
    cursor = data.search.pageInfo.endCursor;
  }
  return { viewer, listed };
}

export async function fetchGithub({ org, graphql: send, rest: sendRest }) {
  const { halt, turn } = runner();
  const graphql = (query, variables, read = (data) => data) => turn(() => send(query, variables), read);
  const softGraphql = (query, variables, read = (data) => data) => turn(() => send(query, variables), read, true);
  const rest = (path, read = (answer) => answer) => turn(() => sendRest(path), read);
  const softRest = (path, read = (answer) => answer) => turn(() => sendRest(path), read, true);

  const { viewer, listed } = await listOpenPrs(graphql, org);

  // The details and the pushes need only the list, so they run side by side. The base branches come from the PRs
  // that came back with their details, so they follow the details. The details start first, so their groups take
  // their slots first. A failure is the first one in time, reported once every step has settled.
  const facts = new Map();
  const details = detailsOf(graphql, softGraphql, listed, halt, facts);
  const settled = await Promise.allSettled([
    details,
    pushesByBranch(rest, listed, halt),
    details.then((prs) => baseBranches(graphql, softGraphql, prs, halt)),
  ]);
  for (const result of settled) if (result.status === 'rejected') throw result.reason;
  const [prs, pushes, branches] = settled.map((result) => result.value);
  for (const pr of prs) pr.pushes = pushesOf(pr, pushes);
  // Last, after every other request: a failure here only leaves files out, never the refresh.
  await conflictsFor(softGraphql, softRest, prs, facts);

  return {
    fetchedAt: new Date().toISOString(),
    viewer: { login: viewer.login },
    prs,
    branches,
  };
}
