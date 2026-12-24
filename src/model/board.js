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
const groupRank = (n) => (n.group === null ? GROUPS.length : GROUP_ORDER.get(n.group));

const prIdOf = (pr) => `pr:${pr.repository.nameWithOwner}#${pr.number}`;
const branchIdOf = (b) => `branch:${b.repository.nameWithOwner}:${b.name}`;
const ticketId = (identifier) => `ticket:${identifier}`;
const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a, b) => compareIds(a.id, b.id);
const link = (kind, source, target, extra) => ({ id: `${kind}:${source}->${target}`, source, target, kind, ...extra });

// Each part is encoded so # and ? stay in the name, and the slashes stay.
const encodeRef = (name) => name.split('/').map(encodeURIComponent).join('/');

const withTurn = (pr) => ({ ...pr, ...prTurn(pr) });

const isMine = (issue, viewerId) => !!issue.assignee && issue.assignee.id === viewerId;
const blockersOf = (issue) => issue.inverseRelations.nodes.filter((rel) => rel.type === 'blocks');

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
    checks: pr.checks ?? null, // a snapshot saved before checks existed has none
    conflicts: pr.conflicts ?? null, // a snapshot saved before conflicts existed has none
    autoMerge: pr.autoMerge,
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
    checks: branch.checks ?? null,
    author: commit.author.login || commit.author.name || 'unknown',
    alreadyMerged: !!merged,
  };
}

const sourceLine = (snapshot, error) => ({
  fetchedAt: snapshot ? snapshot.fetchedAt : null,
  error: error ?? null,
  ...(snapshot?.notice === undefined ? {} : { notice: snapshot.notice }),
});

function neighboursOf(pairs) {
  const neighbours = new Map();
  const add = (from, to) => neighbours.set(from, [...(neighbours.get(from) ?? []), to]);
  for (const [a, b] of pairs) {
    add(a, b);
    add(b, a);
  }
  return neighbours;
}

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

function bundleIndex(bundles) {
  const index = new Map();
  for (const bundle of bundles) {
    for (const issue of bundle.tickets) index.set(ticketId(issue.identifier), bundle);
    for (const pr of bundle.prs) index.set(prIdOf(pr), bundle);
    for (const branch of bundle.branches) index.set(branchIdOf(branch), bundle);
  }
  return index;
}

function chooseGroups(bundles) {
  const groups = new Map();
  for (const bundle of bundles) {
    const choice = chooseGroup(bundle);
    if (choice) groups.set(bundle.id, groupedPlace(choice));
  }
  return groups;
}

// The cycle ticket is fresher than any relation to it. A blocker that any relation says is finished counts as finished.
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

function outOfCycleBundle(issue, viewer) {
  return { id: ticketId(issue.identifier), viewer, tickets: [issue], prs: [], branches: [], outOfCycle: true };
}

function restOfTheStacks(grouped, stackLinks, bundleOf) {
  const stackNeighbours = neighboursOf(stackLinks.map((stack) => [stack.source, stack.target]));
  const groupedPrIds = grouped.flatMap((bundle) => bundle.prs.map(prIdOf));
  return [...reachable(groupedPrIds, stackNeighbours)].map((id) => bundleOf.get(id));
}

function unfinishedBlockers(grouped, { viewer, cycleById, bestKnownStateOf, bundleOf }) {
  const found = [];
  for (const bundle of grouped) {
    for (const issue of bundle.tickets) {
      if (isFinished(issue)) continue;
      for (const rel of blockersOf(issue)) {
        const target = ticketId(rel.issue.identifier);
        const blocker = bestKnownStateOf(target);
        if (isFinished(blocker)) continue;
        found.push(cycleById.has(target) ? bundleOf.get(target) : outOfCycleBundle(blocker, viewer));
      }
    }
  }
  return found;
}

function ticketsBlockedByGrouped(cycle, { cycleById, groups, bundleOf }) {
  const found = [];
  for (const issue of cycle) {
    if (isFinished(issue)) continue;
    const blockedByGrouped = blockersOf(issue).some((rel) => {
      const blocker = cycleById.get(ticketId(rel.issue.identifier));
      return !!blocker && !isFinished(blocker) && groups.has(bundleOf.get(ticketId(blocker.identifier)).id);
    });
    if (blockedByGrouped) found.push(bundleOf.get(ticketId(issue.identifier)));
  }
  return found;
}

function bundlesWithPlaces(grouped, groups, context) {
  const shown = new Map();
  for (const bundle of grouped) shown.set(bundle.id, { bundle, place: groups.get(bundle.id) });
  for (const bundle of context) {
    if (!shown.has(bundle.id)) shown.set(bundle.id, { bundle, place: CONTEXT_PLACE });
  }
  return [...shown.values()];
}

function buildNodes(shown, viewer) {
  const nodes = new Map();
  for (const { bundle, place } of shown) {
    for (const issue of bundle.tickets) {
      const node = bundle.outOfCycle ? outOfCycleNode(issue, place) : ticketNode(issue, place, viewer.id);
      nodes.set(node.id, node);
    }
    for (const pr of bundle.prs) nodes.set(prIdOf(pr), prNode(pr, place, viewer.login));
    for (const branch of bundle.branches) nodes.set(branchIdOf(branch), branchNode(branch, place));
  }
  return nodes;
}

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

// A PR sits level with the tickets it is attached to, so PRs go by the average position of their tickets.
function columnsOfBundles(shown) {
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
  return shown.map(({ bundle }) => columnsOf(bundle)).sort(byId);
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
  const groups = chooseGroups(bundles);
  const grouped = bundles.filter((bundle) => groups.has(bundle.id));

  // Context reads only the grouped bundles, so context never brings in more context.
  const context = [
    ...restOfTheStacks(grouped, stackLinks, bundleOf),
    ...unfinishedBlockers(grouped, { viewer, cycleById, bestKnownStateOf, bundleOf }),
    ...ticketsBlockedByGrouped(cycle, { cycleById, groups, bundleOf }),
  ];
  const shown = bundlesWithPlaces(grouped, groups, context);

  const nodes = buildNodes(shown, viewer);
  const links = buildLinks({ cycle, nodes, stackLinks, bestKnownStateOf });

  return {
    builtAt: now,
    sources: {
      github: sourceLine(github, errors.github),
      linear: sourceLine(linear, errors.linear),
    },
    groups: GROUPS,
    bundles: columnsOfBundles(shown),
    nodes: [...nodes.values()].sort((a, b) => groupRank(a) - groupRank(b) || byId(a, b)),
    links: [...links.values()].sort(byId),
  };
}
