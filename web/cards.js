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
  bang: ['M12 6v8', 'M12 17.5v.5'],
  bubble: ['M4 5h16v11H9l-5 4z'],
  merge: ['M6 3a3 3 0 1 0 0 6 3 3 0 1 0 0-6z', 'M18 15a3 3 0 1 0 0 6 3 3 0 1 0 0-6z', 'M6 21V9a9 9 0 0 0 9 9'],
};

export const TURNS = {
  ready: { text: 'Ready to merge', icon: 'tick' },
  'ci-pending': { text: 'Approved, waiting for CI', icon: 'clock' },
  'ci-failing': { text: 'Approved, CI failing', icon: 'cross' },
  reviewer: { text: 'Waiting for reviewer', icon: 'eye' },
  author: { text: 'Waiting for author', icon: 'pencil' },
  draft: { text: 'Draft', icon: 'file' },
};

const CI = {
  SUCCESS: { text: 'CI passing', cls: 'ci-pass', icon: 'tick' },
  FAILURE: { text: 'CI failing', cls: 'ci-fail', icon: 'cross' },
  PENDING: { text: 'CI running', cls: 'ci-run', icon: 'clock' },
  none: { text: 'No CI', cls: 'ci-none', icon: null },
};

const VERDICTS = {
  approved: { text: 'Approved', cls: 'approved', icon: 'tick' },
  changes: { text: 'Changes requested', cls: 'changes', icon: 'bang' },
  commented: { text: 'Commented', cls: 'commented', icon: 'bubble' },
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
const labelNames = (list) => list.map((label) => label.name).join(', ');

// What a screen reader hears first: kind, number, title, turn, CI and approval.
function cardName(node) {
  const ci = ciOf(node.ci).text;
  if (node.kind === 'pr') {
    const turn = (TURNS[node.turn] ?? { text: node.turn }).text;
    return `PR ${shortRepo(node.repo)} #${node.number}, ${node.title}. ${turn}. ${node.approved ? 'Approved. ' : ''}${ci}.${node.autoMerge ? ' Auto-merge on.' : ''}`;
  }
  if (node.kind === 'ticket') return `Ticket ${node.identifier}, ${node.title}. ${node.status}.`;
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

function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[name]) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function badge(cls, text, iconName) {
  const span = el('span', `badge badge--${cls}`);
  if (iconName) span.append(icon(iconName));
  span.append(el('span', null, text));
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

// Every reviewer gets an avatar and a mark. The names and verdicts show as text on hover and focus.
function reviewers(list) {
  const row = el('span', 'reviewers');
  for (const review of list) {
    const verdict = VERDICTS[review.verdict] ?? VERDICTS.commented;
    const who = el('span', 'reviewer');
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
  const comments = el('span', 'comments');
  comments.append(icon('bubble'), el('span', null, String(node.comments)));
  stats.append(el('span', null, `+${node.additions}`), el('span', null, `\u2212${node.deletions}`), comments);
  meta.append(stats);

  const badges = el('span', 'badges');
  if (node.approved) badges.append(badge('approved', 'Approved', 'tick'));
  const ci = ciOf(node.ci);
  badges.append(badge(ci.cls, ci.text, ci.icon));
  if (node.autoMerge) badges.append(badge('auto-merge', 'Auto-merge', 'merge'));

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
  meta.append(el('span', 'pill', node.alreadyMerged ? 'Already merged' : 'No PR'));

  const ci = ciOf(node.ci);
  const badges = el('span', 'badges');
  badges.append(badge(ci.cls, ci.text, ci.icon));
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
