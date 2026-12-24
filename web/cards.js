/* global document */
// One card per board node. A card is drawn from its node alone: no position, no listeners.
// Text from outside is only ever set as text, and only http(s) URLs become links.

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICONS = {
  tick: ['M5 12.5l4.5 4.5L19 7.5'],
  clock: ['M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18z', 'M12 7v5l3 2'],
  cross: ['M6 6l12 12M18 6L6 18'],
  eye: ['M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z', 'M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5z'],
  pencil: ['M4 20l4-1L19 8l-3-3L5 16z'],
  file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'],
  bubble: ['M4 5h16v11H9l-5 4z'],
};

// Octicons, filled, 16 px. Path data from @primer/octicons 19.44.0, copied from its build data; its MIT licence is in licenses/octicons.txt.
const OCTICONS = {
  'check-circle': ['M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm1.5 0a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm10.28-1.72-4.5 4.5a.75.75 0 0 1-1.06 0l-2-2a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018l1.47 1.47 3.97-3.97a.751.751 0 0 1 1.042.018.751.751 0 0 1 .018 1.042Z'],
  check: ['M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z'],
  x: ['M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z'],
  'dot-fill': ['M8 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z'],
  'git-merge': ['M5.45 5.154A4.25 4.25 0 0 0 9.25 7.5h1.378a2.251 2.251 0 1 1 0 1.5H9.25A5.734 5.734 0 0 1 5 7.123v3.505a2.25 2.25 0 1 1-1.5 0V5.372a2.25 2.25 0 1 1 1.95-.218ZM4.25 13.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm8.5-4.5a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5ZM5 3.25a.75.75 0 1 0 0 .005V3.25Z'],
  'file-diff': ['M1 1.75C1 .784 1.784 0 2.75 0h7.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16H2.75A1.75 1.75 0 0 1 1 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h10.5a.25.25 0 0 0 .25-.25V4.664a.25.25 0 0 0-.073-.177l-2.914-2.914a.25.25 0 0 0-.177-.073ZM8 3.25a.75.75 0 0 1 .75.75v1.5h1.5a.75.75 0 0 1 0 1.5h-1.5v1.5a.75.75 0 0 1-1.5 0V7h-1.5a.75.75 0 0 1 0-1.5h1.5V4A.75.75 0 0 1 8 3.25Zm-3 8a.75.75 0 0 1 .75-.75h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1-.75-.75Z'],
  comment: ['M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z'],
  // Octicons has no merge conflict icon, so this is its closest: the filled alert, a warning sign.
  alert: ['M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575ZM8 5a.75.75 0 0 0-.75.75v2.5a.75.75 0 0 0 1.5 0v-2.5A.75.75 0 0 0 8 5Zm1 6a1 1 0 1 0-2 0 1 1 0 0 0 2 0Z'],
};

export const TURNS = {
  ready: { text: 'Ready to merge', icon: 'tick' },
  'ci-pending': { text: 'Approved, waiting for CI', icon: 'clock' },
  'ci-failing': { text: 'Approved, CI failing', icon: 'cross' },
  reviewer: { text: 'Waiting for reviewer', icon: 'eye' },
  author: { text: 'Waiting for author', icon: 'pencil' },
  draft: { text: 'Draft', icon: 'file' },
};

// The text is what a screen reader hears and the tooltip shows. No CI has no icon, as on GitHub.
const CI = {
  SUCCESS: { text: 'CI passing', cls: 'ci-pass', icon: 'check' },
  FAILURE: { text: 'CI failing', cls: 'ci-fail', icon: 'x' },
  PENDING: { text: 'CI running', cls: 'ci-run', icon: 'dot-fill' },
  none: { text: 'No CI', cls: null, icon: null },
};

const VERDICTS = {
  approved: { text: 'Approved', cls: 'approved', icon: 'check' },
  changes: { text: 'Changes requested', cls: 'changes', icon: 'file-diff' },
  commented: { text: 'Commented', cls: 'commented', icon: 'comment' },
};

export function safeUrl(value) {
  return typeof value === 'string' && /^https?:\/\/\S+$/i.test(value) ? value : null;
}

export function initials(name) {
  const words = String(name ?? '').replace(/\[bot\]$/, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? '').slice(0, 1);
  return letters.toUpperCase() || '?';
}

const ciOf = (ci) => CI[ci] ?? CI.none;
const shortRepo = (repo) => String(repo ?? '').split('/').pop();
const reviewText = (review) => `${review.login}: ${(VERDICTS[review.verdict] ?? VERDICTS.commented).text}`;
// Who approved, in review order, for the Approved tooltip. Just "Approved" when nobody is listed.
const approvedText = (node) => {
  const by = node.reviews.filter((review) => review.verdict === 'approved').map((review) => review.login);
  return by.length ? `Approved by ${by.join(', ')}` : 'Approved';
};
const labelNames = (list) => list.map((label) => label.name).join(', ');
// A ticket's points: Linear's estimate. 0 is an estimate too, so only a missing one (not a number) gives no badge.
const hasPoints = (node) => typeof node.estimate === 'number';
const pointsText = (n) => `${n} ${n === 1 ? 'point' : 'points'}`;

// The CI tooltip: the state, then the failed names, then the running names, then the passed and skipped counts. A list
// shows 5 names and how many more there are, from the full count (the list holds at most 20). Zero parts are left out.
const SHOWN_NAMES = 5;
const namesLine = (label, names, count) => {
  const more = count > SHOWN_NAMES ? `, and ${count - SHOWN_NAMES} more` : '';
  return `${label}: ${names.slice(0, SHOWN_NAMES).join(', ')}${more}`;
};
function ciLines(state, checks) {
  const lines = [state.text];
  if (!checks) return lines;
  if (checks.failedCount) lines.push(namesLine('Failed', checks.failed, checks.failedCount));
  if (checks.runningCount) lines.push(namesLine('Running', checks.running, checks.runningCount));
  const counts = [checks.passed && `${checks.passed} passed`, checks.skipped && `${checks.skipped} skipped`].filter(Boolean);
  if (counts.length) lines.push(counts.join(', '));
  return lines;
}

// The merge conflict tooltip: the files git says conflict, from the base line on. Up to 5 files are listed by path. More
// than 5 are grouped by folder when they sit in at most 3 folders, else by top-level folder, else only counted. A file
// list cut short (over 1000 files) gives its count alone. Null files (not worked out) or no files leave the base line alone.
const LIST_FILES = 5;
const FOLDERS = 3;
const PATH_MAX = 60;
const ROOT = '(root)';
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const folderOf = (path) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ROOT);
const topFolderOf = (path) => (path.includes('/') ? path.slice(0, path.indexOf('/')) : ROOT);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// A long path keeps its first folder and its whole file name; the folders between them become an ellipsis.
// shortcut: the middle is cut at whole folders, so a path with one huge folder name stays long. Upgrade if that shows.
function shortPath(path) {
  if (path.length <= PATH_MAX || !path.includes('/')) return path;
  const parts = path.split('/');
  const name = parts.pop();
  let tail = name;
  for (let i = parts.length - 1; i >= 1; i -= 1) {
    const next = `${parts[i]}/${tail}`;
    if (`${parts[0]}/\u2026/${next}`.length > PATH_MAX) break;
    tail = next;
  }
  const kept = parts.length >= 2 ? `${parts[0]}/\u2026/${tail}` : `\u2026/${tail}`;
  return kept.length <= PATH_MAX ? kept : `\u2026/${tail}`;
}

// The paths counted by a key, biggest count first, ties by key.
function countBy(paths, keyOf) {
  const counts = new Map();
  for (const path of paths) {
    const key = keyOf(path);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort(([a, x], [b, y]) => y - x || byName(a, b));
}

const folderLines = (folders) => folders.map(([folder, n]) => `${shortPath(folder)}: ${plural(n, 'file')}`);

export function conflictLines({ base, files, count }) {
  const lines = [`Conflicts with ${base}`];
  if (!files || !count) return lines;
  if (files.length < count) return [...lines, plural(count, 'file')];
  if (count <= LIST_FILES) return [...lines, 'In:', ...files.map(shortPath)];
  const own = countBy(files, folderOf);
  if (own.length <= FOLDERS) return [...lines, `${count} files:`, ...folderLines(own)];
  const top = countBy(files, topFolderOf);
  if (top.length <= FOLDERS) return [...lines, `${count} files:`, ...folderLines(top)];
  return [...lines, `${count} files in ${own.length} folders`];
}

// What a screen reader hears first: kind, number, title, turn, CI, conflict, approval and auto-merge.
function cardName(node) {
  const ci = ciOf(node.ci).text;
  if (node.kind === 'pr') {
    const turn = (TURNS[node.turn] ?? { text: node.turn }).text;
    return `PR ${shortRepo(node.repo)} #${node.number}, ${node.title}. ${turn}. ${node.approved ? 'Approved. ' : ''}${ci}.${node.conflicts ? ' Merge conflict.' : ''}${node.autoMerge ? ' Auto-merge on.' : ''}`;
  }
  if (node.kind === 'ticket') return `Ticket ${node.identifier}, ${node.title}. ${node.status}.${hasPoints(node) ? ` ${pointsText(node.estimate)}.` : ''}`;
  const state = node.alreadyMerged ? 'Already merged' : 'No PR';
  return `Branch ${shortRepo(node.repo)} ${node.title}. ${state}. ${ci}.`;
}

// Everything else the card shows, read after the name.
function cardDetail(node) {
  if (node.kind === 'pr') {
    const reviews = node.reviews.length ? `Reviews: ${node.reviews.map(reviewText).join('; ')}.` : 'No reviews.';
    return [
      `${node.repo} #${node.number}.`,
      `By ${node.author ?? 'ghost'}.`,
      node.description,
      node.labels.length ? `Labels: ${labelNames(node.labels)}.` : '',
      `${node.comments} comments. +${node.additions} \u2212${node.deletions} lines.`,
      reviews,
    ].filter(Boolean).join(' ');
  }
  if (node.kind === 'ticket') {
    const who = node.mine ? 'Assigned to you.'
      : node.assignee ? `Assigned to ${node.assignee}.`
        : node.assignee === null ? 'Unassigned.' : '';
    return [
      who,
      node.priority ? `Priority ${node.priority}.` : '',
      node.labels.length ? `Labels: ${labelNames(node.labels)}.` : '',
      node.description,
    ].filter(Boolean).join(' ');
  }
  return `${node.repo}. By ${node.author ?? 'ghost'}.`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

// Octicons are filled on a 16 grid; the other icons are stroked on a 24 grid.
function icon(name) {
  const filled = name in OCTICONS;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', filled ? 'icon icon--filled' : 'icon');
  svg.setAttribute('viewBox', filled ? '0 0 16 16' : '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('data-icon', name);
  for (const d of filled ? OCTICONS[name] : ICONS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

// An icon's tooltip lines travel on the icon as JSON in data-tip. The canvas shows them in its one tooltip, so a card
// draws none of its own. The icon is aria-hidden: the card's name and description say the same for a screen reader.
function tipped(node, lines) {
  node.setAttribute('data-tip', JSON.stringify(lines));
  return node;
}

// A round icon for one state, with its tooltip lines. A screen reader gets the card's name instead, so this is hidden.
function stateIcon(cls, iconName, lines) {
  const span = tipped(el('span', `state state--${cls}`), lines);
  span.setAttribute('aria-hidden', 'true');
  span.append(icon(iconName));
  return span;
}

function avatar(name, url, extraClass = '') {
  const span = el('span', `avatar ${extraClass}`.trim(), initials(name));
  span.setAttribute('aria-hidden', 'true');
  const src = safeUrl(url);
  if (src) {
    const img = el('img');
    img.src = src;
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => img.remove(); // keep the initials when the picture fails
    span.append(img);
  }
  return span;
}

// The repo may shorten; the number or ticket id after it is never cut.
function head(kindName, repo, keep, full) {
  const row = el('span', 'card-head');
  row.append(el('span', 'kind', kindName));
  if (repo) {
    const name = el('span', 'repo', repo);
    if (full) name.title = full;
    row.append(name);
  }
  if (keep) row.append(el('span', 'keep', keep));
  return row;
}

function labels(list) {
  const row = el('span', 'labels');
  for (const label of list.slice(0, 2)) row.append(el('span', 'label', label.name));
  if (list.length > 2) row.append(el('span', 'label', `+${list.length - 2}`));
  return row;
}

// Every reviewer gets an avatar and a mark. Hovering one shows only that person's line. The keyboard focus shows
// every name and verdict in a list.
function reviewers(list) {
  const row = el('span', 'reviewers');
  for (const review of list) {
    const verdict = VERDICTS[review.verdict] ?? VERDICTS.commented;
    const who = tipped(el('span', 'reviewer'), [reviewText(review)]);
    who.append(avatar(review.login, review.avatarUrl, review.isBot ? 'avatar--bot' : ''));
    const mark = el('span', `mark mark--${verdict.cls}`);
    mark.setAttribute('aria-hidden', 'true');
    mark.append(icon(verdict.icon));
    who.append(mark);
    row.append(who);
  }
  if (list.length) {
    const names = el('span', 'reviewer-list');
    for (const review of list) names.append(el('span', 'reviewer-line', reviewText(review)));
    row.append(names);
  }
  return row;
}

function fillPr(card, node) {
  card.dataset.turn = node.turn;
  const turn = TURNS[node.turn] ?? { text: node.turn };
  const line = el('span', 'card-turn');
  if (turn.icon) line.append(icon(turn.icon));
  line.append(el('span', null, turn.text));

  const top = head('PR', shortRepo(node.repo), `#${node.number}`, node.repo);

  const meta = el('span', 'card-meta');
  meta.append(avatar(node.author, node.avatarUrl), el('span', 'login', node.author ?? 'ghost'));
  if (node.labels.length) meta.append(labels(node.labels));
  const stats = el('span', 'stats');
  const comments = tipped(el('span', 'comments'), [node.comments === 1 ? '1 comment' : `${node.comments} comments`]);
  comments.append(icon('bubble'), el('span', null, String(node.comments)));
  stats.append(el('span', null, `+${node.additions}`), el('span', null, `\u2212${node.deletions}`), comments);
  meta.append(stats);

  const badges = el('span', 'badges');
  if (node.approved) badges.append(stateIcon('approved', 'check-circle', [approvedText(node)]));
  const ci = ciOf(node.ci);
  if (ci.cls) badges.append(stateIcon(ci.cls, ci.icon, ciLines(ci, node.checks)));
  if (node.conflicts) badges.append(stateIcon('conflict', 'alert', conflictLines(node.conflicts)));
  if (node.autoMerge) badges.append(stateIcon('auto-merge', 'git-merge', ['Auto-merge is on']));

  const foot = el('span', 'card-foot');
  foot.append(badges, reviewers(node.reviews));

  const parts = [top, line, el('span', 'card-title', node.title)];
  if (node.description) parts.push(el('span', 'card-desc', node.description));
  card.append(...parts, meta, foot);
}

function fillTicket(card, node) {
  if (node.mine) card.dataset.mine = '';
  const top = head('Ticket', null, node.identifier);
  top.append(el('span', 'status', node.status));
  if (hasPoints(node)) {
    // The badge is aria-hidden: the card's name says the same words.
    const points = tipped(el('span', 'points', String(node.estimate)), [pointsText(node.estimate)]);
    points.setAttribute('aria-hidden', 'true');
    top.append(points);
  }

  // null means nobody. A missing field means we do not know: then the card leaves the assignee out entirely.
  const meta = el('span', 'card-meta');
  if (node.assignee) {
    meta.append(avatar(node.assignee, node.avatarUrl), el('span', 'login', node.assignee));
  } else if (node.assignee === null) {
    meta.append(el('span', 'avatar avatar--none'), el('span', 'login', 'Unassigned'));
  }
  if (node.priority) meta.append(el('span', 'stats', node.priority));
  if (node.labels.length) meta.append(labels(node.labels));

  const parts = [top, el('span', 'card-title', node.title)];
  if (meta.children.length) parts.push(meta);
  card.append(...parts);
}

function fillBranch(card, node) {
  if (node.alreadyMerged) card.dataset.merged = '';
  const meta = el('span', 'card-meta');
  meta.append(avatar(node.author, node.avatarUrl), el('span', 'login', node.author));
  meta.append(node.alreadyMerged ? stateIcon('merged', 'git-merge', ['Already merged']) : el('span', 'pill', 'No PR'));

  const ci = ciOf(node.ci);
  const badges = el('span', 'badges');
  if (ci.cls) badges.append(stateIcon(ci.cls, ci.icon, ciLines(ci, node.checks)));
  card.append(head('Branch', shortRepo(node.repo), null, node.repo), el('span', 'card-title mono', node.title), meta, badges);
}

let detailSeq = 0;

export function renderCard(node) {
  const card = el('a', 'card');
  card.dataset.id = node.id;
  card.dataset.kind = node.kind;
  card.draggable = false;
  card.setAttribute('aria-label', cardName(node));

  // The description is only there when it has something in it, so a screen reader never announces an empty one.
  const detailText = cardDetail(node);
  const url = safeUrl(node.url);
  if (url) {
    card.href = url;
    card.target = '_blank';
    card.rel = 'noopener noreferrer';
  } else {
    card.setAttribute('role', 'link');
    card.setAttribute('aria-disabled', 'true');
    card.tabIndex = 0;
  }

  if (node.kind === 'pr') fillPr(card, node);
  else if (node.kind === 'ticket') fillTicket(card, node);
  else fillBranch(card, node);
  if (detailText) {
    const detail = el('span', 'sr-only', detailText);
    detail.id = `card-detail-${++detailSeq}`;
    card.setAttribute('aria-describedby', detail.id);
    card.append(detail);
  }
  return card;
}
