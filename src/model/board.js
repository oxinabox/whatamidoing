import { prTurn } from './turn.js';
import { findStacks } from './stacks.js';
import { chooseGroup, isFinished } from './grouping.js';

const GROUPS = [
  { id: 'my-in-progress', title: 'My Inprogress/TODO' },
  { id: 'my-in-review', title: 'My stuff in review' },
  { id: 'could-review', title: 'Could review' },
  { id: 'could-pick-up', title: 'Could pick up' },
  { id: 'my-other-prs', title: 'My Other CBH PRs' },
  { id: 'my-done', title: 'My Done' },
];
const GROUP_ORDER = new Map(GROUPS.map((g, i) => [g.id, i]));
// Extra nodes (group null) come after every group.
const groupRank = (n) => (n.group === null ? GROUPS.length : GROUP_ORDER.get(n.group));

const prIdOf = (pr) => `pr:${pr.repository.nameWithOwner}#${pr.number}`;
const branchIdOf = (b) => `branch:${b.repository.nameWithOwner}:${b.name}`;
const ticketId = (identifier) => `ticket:${identifier}`;
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a, b) => compareIds(a.id, b.id);
const link = (kind, source, target, extra) => ({ id: `${kind}:${source}->${target}`, source, target, kind, ...extra });

// Encodes each part of a branch name, so # and ? stay in the name, and keeps the slashes.
const encodeRef = (name) => name.split('/').map(encodeURIComponent).join('/');

// A PR with the turn the board shows: `turn`, `approved` and `reviews`.
const withTurn = (pr) => ({ ...pr, ...prTurn(pr) });

const isMine = (issue, viewerId) => !!issue.assignee && issue.assignee.id === viewerId;
const blockersOf = (issue) => issue.inverseRelations.nodes.filter((rel) => rel.type === 'blocks');

// Where a node sits: its group and subgroup, and whether it is only context.
const groupedPlace = (choice) => ({ ...choice, extra: false });
const CONTEXT_PLACE = { group: null, subgroup: null, extra: true };

function ticketNode(issue, place, viewerId) {
  return {
    id: ticketId(issue.identifier),
    kind: 'ticket',
    title: issue.title,
    url: issue.url,
    group: place.group,
    subgroup: place.subgroup,
    extra: place.extra,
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

// A blocker outside the cycle has only the relation's fields, and no assignee field at all.
function outOfCycleNode(issue, place) {
  return {
    id: ticketId(issue.identifier),
    kind: 'ticket',
    title: issue.title,
    url: issue.url,
    group: place.group,
    subgroup: place.subgroup,
    extra: place.extra,
    avatarUrl: null,
    identifier: issue.identifier,
    status: issue.state.name,
    statusType: issue.state.type,
    mine: false,
    priority: null,
    labels: [],
    description: null,
  };
}

function prNode(pr, place, viewerLogin) {
  const repo = pr.repository.nameWithOwner;
  return {
    id: prIdOf(pr),
    kind: 'pr',
    title: pr.title,
    url: pr.url,
    group: place.group,
    subgroup: place.subgroup,
    extra: place.extra,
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
    approved: pr.approved,
    turn: pr.turn,
    reviews: pr.reviews,
  };
}

function branchNode(branch, place) {
  const repo = branch.repository.nameWithOwner;
  const { headCommit: commit, mergedPr: merged } = branch;
  return {
    id: branchIdOf(branch),
    kind: 'branch',
    title: branch.name,
    url: merged ? merged.url : `https://github.com/${repo}/compare/${encodeRef(branch.repository.defaultBranchRef.name)}...${encodeRef(branch.name)}`,
    group: place.group,
    subgroup: place.subgroup,
    extra: place.extra,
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

// A map from each id to the ids linked to it, in both directions.
function neighboursOf(pairs) {
  const neighbours = new Map();
  const add = (from, to) => neighbours.set(from, [...(neighbours.get(from) ?? []), to]);
  for (const [a, b] of pairs) {
    add(a, b);
    add(b, a);
  }
  return neighbours;
}

// Every id reachable from the seeds, the seeds included.
function reachable(seeds, neighbours) {
  const reached = new Set(seeds);
  const queue = [...seeds];
  while (queue.length > 0) {
    for (const next of neighbours.get(queue.pop()) ?? []) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached;
}

// Splits the ids into components: sets of ids linked directly or through each other.
function connectedComponents(ids, neighbours) {
  const seen = new Set();
  const components = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const component = reachable([id], neighbours);
    for (const member of component) seen.add(member);
    components.push([...component]);
  }
  return components;
}

// Step 1: a bundle is the tickets and PRs joined through ticket attachments, and each branch on its own.
function makeBundles(viewer, cycle, prs, branches) {
  const prByUrl = new Map(prs.map((pr) => [pr.url, pr]));
  const ticketById = new Map(cycle.map((issue) => [ticketId(issue.identifier), issue]));
  const prById = new Map(prs.map((pr) => [prIdOf(pr), pr]));
  const attachedPrs = new Map(cycle.map((issue) => [
    ticketId(issue.identifier),
    issue.attachments.nodes.map((a) => prByUrl.get(a.url)).filter(Boolean),
  ]));

  const pairs = [...attachedPrs].flatMap(([id, attached]) => attached.map((pr) => [id, prIdOf(pr)]));
  const components = connectedComponents([...ticketById.keys(), ...prById.keys()], neighboursOf(pairs));
  const joinedBundles = components.map((members) => {
    const ticketIds = members.filter((id) => ticketById.has(id)).sort(compareIds);
    const prIds = members.filter((id) => prById.has(id)).sort(compareIds);
    return {
      id: ticketIds.length > 0 ? ticketIds[0] : prIds[0],
      viewer,
      tickets: ticketIds.map((id) => ({ ...ticketById.get(id), prs: attachedPrs.get(id) })),
      prs: prIds.map((id) => prById.get(id)),
      branches: [],
    };
  });
  const branchBundles = branches.map((branch) => ({
    id: branchIdOf(branch),
    viewer,
    tickets: [],
    prs: [],
    branches: [branch],
  }));
  return [...joinedBundles, ...branchBundles];
}

// Each ticket, PR and branch id, mapped to the bundle it is in.
function bundleIndex(bundles) {
  const index = new Map();
  for (const bundle of bundles) {
    for (const issue of bundle.tickets) index.set(ticketId(issue.identifier), bundle);
    for (const pr of bundle.prs) index.set(prIdOf(pr), bundle);
    for (const branch of bundle.branches) index.set(branchIdOf(branch), bundle);
  }
  return index;
}

// Step 2: each bundle takes the group the chart gives it. A bundle with no group is not placed yet.
function chooseGroups(bundles) {
  const placed = new Map();
  for (const bundle of bundles) {
    const choice = chooseGroup(bundle);
    if (choice) placed.set(bundle.id, groupedPlace(choice));
  }
  return placed;
}

// The best-known state of a blocker: its cycle ticket if it is in the cycle, else the first relation from the cycle
// that says finished, else the first relation. Returns the ticket record that holds that state.
function bestKnownBlockerState(cycle, cycleById) {
  const relationOf = new Map();
  for (const issue of cycle) {
    for (const rel of blockersOf(issue)) {
      const target = ticketId(rel.issue.identifier);
      const kept = relationOf.get(target);
      if (!kept || (!isFinished(kept) && isFinished(rel.issue))) relationOf.set(target, rel.issue);
    }
  }
  return (id) => cycleById.get(id) ?? relationOf.get(id);
}

// Step 3: context. Three rules, each one step from the grouped bundles. Each rule reads only the grouped bundles and
// the lookups, never other context, so context never brings in more context. Each rule returns what it adds, and
// buildBoard places them.

// Rule 1: the rest of the stacks of the grouped PRs, branches included. Returns bundle ids.
function restOfTheStacks(grouped, stackLinks, bundleOf) {
  const stackNeighbours = neighboursOf(stackLinks.map((stack) => [stack.source, stack.target]));
  const groupedPrIds = grouped.flatMap((bundle) => bundle.prs.map(prIdOf));
  return [...reachable(groupedPrIds, stackNeighbours)].map((id) => bundleOf.get(id).id);
}

// Rule 2: the unfinished blockers of the unfinished grouped tickets, in or out of the cycle.
// Returns the bundle ids of the blockers in the cycle, and the blockers outside it by id, since they have no bundle of their own.
function unfinishedBlockers(grouped, { cycleById, bestKnownStateOf, bundleOf }) {
  const bundleIds = [];
  const outOfCycle = new Map();
  for (const bundle of grouped) {
    for (const issue of bundle.tickets) {
      if (isFinished(issue)) continue;
      for (const rel of blockersOf(issue)) {
        const target = ticketId(rel.issue.identifier);
        const blocker = bestKnownStateOf(target);
        if (isFinished(blocker)) continue;
        if (cycleById.has(target)) bundleIds.push(bundleOf.get(target).id);
        else outOfCycle.set(target, blocker);
      }
    }
  }
  return { bundleIds, outOfCycle };
}

// Rule 3: the unfinished tickets of this cycle that an unfinished grouped ticket blocks, whoever they belong to. Returns bundle ids.
function ticketsBlockedByGrouped(cycle, { cycleById, groupedIds, bundleOf }) {
  const bundleIds = [];
  for (const issue of cycle) {
    if (isFinished(issue)) continue;
    const blockedByGrouped = blockersOf(issue).some((rel) => {
      const blocker = cycleById.get(ticketId(rel.issue.identifier));
      return !!blocker && !isFinished(blocker) && groupedIds.has(bundleOf.get(ticketId(blocker.identifier)).id);
    });
    if (blockedByGrouped) bundleIds.push(bundleOf.get(ticketId(issue.identifier)).id);
  }
  return bundleIds;
}

// Step 4a: a node for everything placed.
function buildNodes({ bundles, placed, outOfCycle, viewer }) {
  const nodes = new Map();
  for (const bundle of bundles) {
    const place = placed.get(bundle.id);
    if (!place) continue;
    for (const issue of bundle.tickets) nodes.set(ticketId(issue.identifier), ticketNode(issue, place, viewer.id));
    for (const pr of bundle.prs) nodes.set(prIdOf(pr), prNode(pr, place, viewer.login));
    for (const branch of bundle.branches) nodes.set(branchIdOf(branch), branchNode(branch, place));
  }
  for (const [id, issue] of outOfCycle) nodes.set(id, outOfCycleNode(issue, CONTEXT_PLACE));
  return nodes;
}

// Step 4b: a stack link when both ends are shown, and a blocked-by link from each shown unfinished ticket to each shown blocker.
function buildLinks({ cycle, nodes, stackLinks, bestKnownStateOf }) {
  const links = new Map();
  for (const stack of stackLinks) {
    if (nodes.has(stack.source) && nodes.has(stack.target)) links.set(stack.id, stack);
  }
  for (const issue of cycle) {
    const source = ticketId(issue.identifier);
    if (!nodes.has(source) || isFinished(issue)) continue;
    for (const rel of blockersOf(issue)) {
      const target = ticketId(rel.issue.identifier);
      if (!nodes.has(target)) continue;
      links.set(`blocked-by:${source}->${target}`, link('blocked-by', source, target, { resolved: isFinished(bestKnownStateOf(target)) }));
    }
  }
  return links;
}

// Step 5: the shown bundles for the page. Tickets go by id. PRs and branches go by the average position of their
// tickets, then by id, so a PR sits level with the tickets it is attached to. Sorted by bundle id.
function shownBundles({ bundles, placed, outOfCycle }) {
  const byPosition = (a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : byId(a, b));
  const columnsOf = (bundle) => {
    const averagePosition = (pr) => {
      const spots = bundle.tickets.flatMap((issue, index) => (issue.prs.some((p) => prIdOf(p) === prIdOf(pr)) ? [index] : []));
      return spots.length === 0 ? Infinity : spots.reduce((sum, spot) => sum + spot, 0) / spots.length;
    };
    const prColumn = [
      ...bundle.prs.map((pr) => ({ id: prIdOf(pr), position: averagePosition(pr) })),
      ...bundle.branches.map((branch) => ({ id: branchIdOf(branch), position: Infinity })),
    ].sort(byPosition);
    return {
      id: bundle.id,
      tickets: bundle.tickets.map((issue) => ticketId(issue.identifier)),
      prs: prColumn.map((entry) => entry.id),
    };
  };
  const joined = bundles.filter((bundle) => placed.has(bundle.id)).map(columnsOf);
  const blockers = [...outOfCycle.keys()].map((id) => ({ id, tickets: [id], prs: [] }));
  return [...joined, ...blockers].sort(byId);
}

export function buildBoard({ github, linear, errors, now }) {
  const viewer = {
    id: linear?.data ? linear.data.viewer.id : null,
    login: github ? github.viewer.login : null,
  };
  const prs = github ? github.prs.map(withTurn) : [];
  const branches = github ? github.branches : [];
  const cycle = linear?.data ? linear.data.issues.nodes : [];
  const cycleById = new Map(cycle.map((issue) => [ticketId(issue.identifier), issue]));
  const bestKnownStateOf = bestKnownBlockerState(cycle, cycleById);
  const stackLinks = findStacks(prs, branches);

  const bundles = makeBundles(viewer, cycle, prs, branches);
  const bundleOf = bundleIndex(bundles);
  const placed = chooseGroups(bundles);

  // Step 3: context. Each rule returns what it adds, and the context is placed here, unless a bundle already has a group.
  const grouped = bundles.filter((bundle) => placed.has(bundle.id));
  const groupedIds = new Set(grouped.map((bundle) => bundle.id));
  const stackIds = restOfTheStacks(grouped, stackLinks, bundleOf);
  const blockers = unfinishedBlockers(grouped, { cycleById, bestKnownStateOf, bundleOf });
  const blockedIds = ticketsBlockedByGrouped(cycle, { cycleById, groupedIds, bundleOf });
  for (const id of [...stackIds, ...blockers.bundleIds, ...blockedIds]) {
    if (!placed.has(id)) placed.set(id, CONTEXT_PLACE);
  }
  const outOfCycle = blockers.outOfCycle;

  const nodes = buildNodes({ bundles, placed, outOfCycle, viewer });
  const links = buildLinks({ cycle, nodes, stackLinks, bestKnownStateOf });

  return {
    builtAt: now,
    sources: {
      github: sourceLine(github, errors.github),
      linear: sourceLine(linear, errors.linear),
    },
    groups: GROUPS,
    bundles: shownBundles({ bundles, placed, outOfCycle }),
    nodes: [...nodes.values()].sort((a, b) => groupRank(a) - groupRank(b) || byId(a, b)),
    links: [...links.values()].sort(byId),
  };
}
