import { prTurn } from './turn.js';
import { findStacks } from './stacks.js';

const GROUPS = [
  { id: 'my-prs', title: 'My CBH PRs' },
  { id: 'could-review', title: 'Things I could Review' },
  { id: 'my-tasks', title: 'My tasks' },
  { id: 'open-todos', title: 'Open todos' },
  { id: 'in-review', title: 'In review' },
];
const GROUP_ORDER = new Map(GROUPS.map((g, i) => [g.id, i]));
// Extra nodes (group null) come after every group.
const groupRank = (n) => (n.group === null ? GROUPS.length : GROUP_ORDER.get(n.group));
const FINISHED = new Set(['completed', 'canceled', 'duplicate']);

const prIdOf = (pr) => `pr:${pr.repository.nameWithOwner}#${pr.number}`;
const branchIdOf = (b) => `branch:${b.repository.nameWithOwner}:${b.name}`;
const ticketId = (identifier) => `ticket:${identifier}`;
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const link = (kind, source, target, extra) => ({ id: `${kind}:${source}->${target}`, source, target, kind, ...extra });

// Encodes each part of a branch name, so # and ? stay in the name, and keeps the slashes.
const encodeRef = (name) => name.split('/').map(encodeURIComponent).join('/');

const isMine = (issue, viewerId) => !!issue.assignee && issue.assignee.id === viewerId;

// Groups 3 to 5. Returns null for a ticket that is not shown on its own, and for a finished ticket that is not the viewer's.
function ticketGroup(issue, viewerId) {
  if (isMine(issue, viewerId)) return 'my-tasks';
  if (FINISHED.has(issue.state.type)) return null;
  if (issue.state.type === 'unstarted' && !issue.assignee) return 'open-todos';
  if (issue.state.name === 'In Review') return 'in-review';
  return null;
}

function ticketNode(issue, group, extra, viewerId) {
  return {
    id: ticketId(issue.identifier),
    kind: 'ticket',
    title: issue.title,
    url: issue.url,
    group,
    subgroup: group === 'my-tasks' ? issue.state.name : null,
    extra,
    avatarUrl: issue.assignee ? issue.assignee.avatarUrl : null,
    identifier: issue.identifier,
    status: issue.state.name,
    statusType: issue.state.type,
    assignee: issue.assignee ? issue.assignee.name : null,
    mine: isMine(issue, viewerId),
    priority: issue.priorityLabel,
    labels: issue.labels.nodes,
    description: issue.description,
  };
}

// A blocker outside the cycle has only the relation's fields.
function outOfCycleNode(issue) {
  return {
    id: ticketId(issue.identifier),
    kind: 'ticket',
    title: issue.title,
    url: issue.url,
    group: null,
    subgroup: null,
    extra: true,
    avatarUrl: null,
    identifier: issue.identifier,
    status: issue.state.name,
    statusType: issue.state.type,
    assignee: null,
    mine: false,
    priority: null,
    labels: [],
    description: null,
  };
}

function prNode(pr, group, extra, viewerLogin) {
  const turn = prTurn(pr);
  const repo = pr.repository.nameWithOwner;
  return {
    id: prIdOf(pr),
    kind: 'pr',
    title: pr.title,
    url: pr.url,
    group,
    subgroup: group === 'my-prs' ? repo : null,
    extra,
    avatarUrl: pr.author ? pr.author.avatarUrl : null,
    number: pr.number,
    repo,
    author: pr.author ? pr.author.login : 'ghost',
    mine: !!pr.author && pr.author.login === viewerLogin,
    description: pr.bodyText,
    labels: pr.labels.nodes,
    comments: pr.comments.totalCount,
    additions: pr.additions,
    deletions: pr.deletions,
    updatedAt: pr.updatedAt,
    ci: pr.ci,
    approved: turn.approved,
    turn: turn.turn,
    reviews: turn.reviews,
  };
}

function branchNode(branch) {
  const repo = branch.repository.nameWithOwner;
  const { headCommit: commit, mergedPr: merged } = branch;
  return {
    id: branchIdOf(branch),
    kind: 'branch',
    title: branch.name,
    url: merged ? merged.url : `https://github.com/${repo}/compare/${encodeRef(branch.repository.defaultBranchRef.name)}...${encodeRef(branch.name)}`,
    group: null,
    subgroup: null,
    extra: true,
    avatarUrl: commit.author.avatarUrl,
    repo,
    ci: branch.ci,
    author: commit.author.login || commit.author.name || 'unknown',
    alreadyMerged: !!merged,
  };
}

// A source's line on the page. `notice` is there only when the source has something to say.
const sourceLine = (snapshot, error) => ({
  fetchedAt: snapshot ? snapshot.fetchedAt : null,
  error: error ?? null,
  ...(snapshot?.notice === undefined ? {} : { notice: snapshot.notice }),
});

// Builds the board from the snapshots. A null snapshot, or one with no data, gives no nodes from that source.
export function buildBoard({ github, linear, errors, now }) {
  const viewerLogin = github ? github.viewer.login : null;
  const viewerId = linear?.data ? linear.data.viewer.id : null;
  const prs = github ? github.prs : [];
  const branches = github ? github.branches : [];
  const cycle = linear?.data ? linear.data.issues.nodes : [];
  const prByUrl = new Map(prs.map((pr) => [pr.url, pr]));
  const prById = new Map(prs.map((pr) => [prIdOf(pr), pr]));
  const branchById = new Map(branches.map((b) => [branchIdOf(b), b]));
  const cycleById = new Map(cycle.map((issue) => [ticketId(issue.identifier), issue]));
  const nodes = new Map();
  const links = new Map();

  for (const issue of cycle) {
    const group = ticketGroup(issue, viewerId);
    if (group) nodes.set(ticketId(issue.identifier), ticketNode(issue, group, false, viewerId));
  }

  const reviewUrls = new Set(cycle
    .filter((issue) => issue.state.name === 'In Review')
    .flatMap((issue) => issue.attachments.nodes.map((a) => a.url)));
  for (const pr of prs) {
    if (pr.author && pr.author.login === viewerLogin) nodes.set(prIdOf(pr), prNode(pr, 'my-prs', false, viewerLogin));
    else if (reviewUrls.has(pr.url)) nodes.set(prIdOf(pr), prNode(pr, 'could-review', false, viewerLogin));
  }

  // Any shown PR pulls in its whole stack: every PR and branch connected to it by stack links.
  const neighbours = new Map();
  const addNeighbour = (from, to) => neighbours.set(from, [...(neighbours.get(from) ?? []), to]);
  const stackLinks = findStacks(prs, branches);
  for (const { source, target } of stackLinks) {
    addNeighbour(source, target);
    addNeighbour(target, source);
  }
  const queue = [...nodes.values()].filter((n) => n.kind === 'pr').map((n) => n.id);
  const reached = new Set(queue);
  while (queue.length > 0) {
    for (const next of neighbours.get(queue.pop()) ?? []) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  for (const id of reached) {
    if (nodes.has(id)) continue;
    if (prById.has(id)) nodes.set(id, prNode(prById.get(id), null, true, viewerLogin));
    else if (branchById.has(id)) nodes.set(id, branchNode(branchById.get(id)));
  }
  for (const stackLink of stackLinks) {
    if (nodes.has(stackLink.source) && nodes.has(stackLink.target)) links.set(stackLink.id, stackLink);
  }

  // One record per blocker, used for its card, whether it is shown, and resolved: the cycle's ticket, else the
  // first relation that says finished (from any cycle ticket, hidden ones too), else the first relation found.
  const relationOf = new Map();
  for (const issue of cycle) {
    for (const rel of issue.inverseRelations.nodes) {
      if (rel.type !== 'blocks') continue;
      const target = ticketId(rel.issue.identifier);
      const kept = relationOf.get(target);
      if (!kept || (!FINISHED.has(kept.state.type) && FINISHED.has(rel.issue.state.type))) relationOf.set(target, rel.issue);
    }
  }
  const recordOf = (target) => cycleById.get(target) ?? relationOf.get(target);

  // Blockers of unfinished tickets from groups 3 to 5. Blockers are not followed further.
  const primary = cycle.filter((issue) => ticketGroup(issue, viewerId) && !FINISHED.has(issue.state.type));
  for (const issue of primary) {
    const source = ticketId(issue.identifier);
    for (const rel of issue.inverseRelations.nodes) {
      if (rel.type !== 'blocks') continue;
      const target = ticketId(rel.issue.identifier);
      const blocker = recordOf(target);
      const resolved = FINISHED.has(blocker.state.type);
      if (!nodes.has(target)) {
        // A finished blocker is shown only as the viewer's ticket, and those are already in nodes.
        if (resolved) continue;
        nodes.set(target, cycleById.has(target)
          ? ticketNode(blocker, null, true, viewerId)
          : outOfCycleNode(blocker));
      }
      links.set(`blocked-by:${source}->${target}`, link('blocked-by', source, target, { resolved }));
    }
  }

  // A ticket-pr link needs both ends shown.
  for (const issue of cycle) {
    const source = ticketId(issue.identifier);
    if (!nodes.has(source)) continue;
    for (const a of issue.attachments.nodes) {
      const pr = prByUrl.get(a.url);
      if (pr && nodes.has(prIdOf(pr))) links.set(`ticket-pr:${source}->${prIdOf(pr)}`, link('ticket-pr', source, prIdOf(pr)));
    }
  }

  return {
    builtAt: now,
    sources: {
      github: sourceLine(github, errors.github),
      linear: sourceLine(linear, errors.linear),
    },
    groups: GROUPS,
    nodes: [...nodes.values()].sort((a, b) => groupRank(a) - groupRank(b) || byId(a, b)),
    links: [...links.values()].sort(byId),
  };
}
