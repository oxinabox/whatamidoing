// Whose turn a PR is: the reviewer's, the author's, CI's, or draft. The rules are in
// docs/data-shapes.md under "Turn" and "Reviews". This replays the whole timeline, never filtering by time.

// (state, event kind) -> next state. A pair not listed leaves the state unchanged.
const NEXT = {
  reviewer: { approval: 'approved', review: 'author', convert: 'draft' },
  author: { approval: 'approved', push: 'reviewer', 'review-requested': 'reviewer', convert: 'draft' },
  approved: { review: 'author', convert: 'draft' },
  draft: { ready: 'reviewer' },
};

const VERDICTS = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', COMMENTED: 'commented' };

const isOwn = (pr, review) => review.author !== null && review.author.login === pr.author?.login;

// A review that has a verdict, a submit time, and is not the author's own. Bots and deleted accounts pass here.
const counts = (pr, review) => VERDICTS[review.state] !== undefined && !!review.submittedAt && !isOwn(pr, review);

// The events that move the turn, in time order. Pushes come from the pushes list.
// Same instant: ordered by kind name, as Tracking's review_wait.py does (see docs/data-shapes.md, Turn step 2).
function replayEvents(pr) {
  const events = [];
  for (const node of pr.timelineItems.nodes) {
    if (node.__typename === 'PullRequestReview') {
      if (node.author?.__typename === 'User' && counts(pr, node)) {
        events.push({ at: node.submittedAt, kind: node.state === 'APPROVED' ? 'approval' : 'review' });
      }
    } else if (node.__typename === 'ReviewRequestedEvent') {
      events.push({ at: node.createdAt, kind: 'review-requested' });
    } else if (node.__typename === 'ReadyForReviewEvent') {
      events.push({ at: node.createdAt, kind: 'ready' });
    } else if (node.__typename === 'ConvertToDraftEvent') {
      events.push({ at: node.createdAt, kind: 'convert' });
    }
  }
  for (const at of pr.pushes) events.push({ at, kind: 'push' });
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)
    || (a.kind < b.kind ? -1 : Number(a.kind > b.kind)));
}

// One entry per person: their latest counted review. Deleted accounts are "ghost". The author is left out.
function reviewList(pr) {
  const latest = new Map();
  for (const node of pr.timelineItems.nodes) {
    if (node.__typename !== 'PullRequestReview' || !counts(pr, node)) continue;
    const login = node.author ? node.author.login : 'ghost';
    const prev = latest.get(login);
    if (!prev || Date.parse(node.submittedAt) >= Date.parse(prev.submittedAt)) latest.set(login, node);
  }
  return [...latest.keys()].sort((a, b) => (a < b ? -1 : Number(a > b))).map((login) => {
    const node = latest.get(login);
    return {
      login,
      avatarUrl: node.author ? node.author.avatarUrl : null,
      verdict: VERDICTS[node.state],
      isBot: node.author === null || node.author.__typename === 'Bot',
    };
  });
}

// Approved PRs take their turn from CI. SUCCESS and no CI both mean ready.
function ciTurn(ci) {
  if (ci === 'PENDING') return 'ci-pending';
  if (ci === 'FAILURE') return 'ci-failing';
  return 'ready';
}

export function prTurn(pr) {
  const reviews = reviewList(pr);
  if (pr.isDraft) return { turn: 'draft', approved: false, reviews };

  const events = replayEvents(pr);
  // A PR starts as a draft only when its first draft-toggle event is "ready for review".
  const firstToggle = events.find((e) => e.kind === 'ready' || e.kind === 'convert');
  let state = firstToggle?.kind === 'ready' ? 'draft' : 'reviewer';
  for (const { kind } of events) state = NEXT[state]?.[kind] ?? state;

  const approved = state === 'approved';
  // An approved PR that conflicts cannot be merged as it is, so it waits for its author whatever CI says.
  // Only GitHub's answer counts here: UNKNOWN and a missing answer are no conflict.
  if (approved && pr.mergeable === 'CONFLICTING') return { turn: 'author', approved, reviews };
  return { turn: approved ? ciTurn(pr.ci) : state, approved, reviews };
}
