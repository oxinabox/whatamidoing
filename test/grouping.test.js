import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseGroup, chooseTeamGroup } from '../src/model/grouping.js';
import { prTurn } from '../src/model/turn.js';

const viewer = { id: 'usr_me', login: 'me-user' };
const me = { id: 'usr_me', name: 'Me' };
const sam = { id: 'usr_sam', name: 'Sam' };
const repo = { nameWithOwner: 'acme/rocket' };

const ticket = (fields = {}) => ({
  identifier: 'ROCK-1',
  assignee: null,
  state: { name: 'Todo', type: 'unstarted' },
  prs: [],
  ...fields,
});

const pr = (fields = {}) => ({
  url: 'https://github.com/acme/rocket/pull/1',
  author: { login: 'alex' },
  repository: repo,
  turn: 'reviewer',
  reviews: [],
  commentAuthors: [],
  ...fields,
});

const bundle = ({ tickets = [], prs = [] }) => ({ viewer, tickets, prs });

const human = (login) => ({ login, isBot: false });
const bot = (login) => ({ login, isBot: true });
const comment = (login, __typename = 'User') => ({ __typename, login });

const inProgress = { name: 'In Progress', type: 'started' };
const inReview = { name: 'In Review', type: 'started' };
const done = { name: 'Done', type: 'completed' };

test('mine, no ticket in the cycle: My Other CBH PRs, with the repo as subgroup', () => {
  const b = bundle({ prs: [pr({ author: { login: 'me-user' }, repository: { nameWithOwner: 'acme/engine' } })] });
  assert.deepEqual(chooseGroup(b), { group: 'my-other-prs', subgroup: 'acme/engine' });
});

test('mine, a ticket of mine with a PR back with its author: PR back on me', () => {
  const t = ticket({ assignee: me, state: inProgress, prs: [pr({ turn: 'author' })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-progress', subgroup: 'PR back on me' });
});

test('mine, a PR with CI failing after approval is back on me', () => {
  const t = ticket({ assignee: me, state: inProgress, prs: [pr({ turn: 'ci-failing' })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-progress', subgroup: 'PR back on me' });
});

test('mine, an approved PR with CI passing, none, or still running is ready to merge', () => {
  for (const turn of ['ready', 'ci-pending']) {
    const t = ticket({ assignee: me, state: inProgress, prs: [pr({ turn })] });
    assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-progress', subgroup: 'PR ready to merge' });
  }
});

test('mine, a draft PR of mine is in progress', () => {
  const t = ticket({ assignee: me, state: inProgress, prs: [pr({ turn: 'draft' })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-progress', subgroup: 'In progress' });
});

test('mine, a started ticket with no PR is in progress', () => {
  const t = ticket({ assignee: me, state: inProgress });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t] })), { group: 'my-in-progress', subgroup: 'In progress' });
});

test('mine, an unstarted ticket with no PR is not started', () => {
  const t = ticket({ assignee: me, state: { name: 'Todo', type: 'unstarted' } });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t] })), { group: 'my-in-progress', subgroup: 'Not started' });
});

test('mine, a PR with no review from a person needs its first review', () => {
  const t = ticket({ assignee: me, state: inProgress, prs: [pr()] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-review', subgroup: 'Needs first review' });
});

test('mine, a bot review does not count as a review by a person', () => {
  const t = ticket({ assignee: me, state: inProgress, prs: [pr({ reviews: [bot('review-bot[bot]')] })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-review', subgroup: 'Needs first review' });
});

test('mine, a PR a person has reviewed needs a re-review', () => {
  const t = ticket({ assignee: me, state: inProgress, prs: [pr({ reviews: [human('sam')] })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-review', subgroup: 'Needs re-review' });
});

test('mine, an In Review ticket with no PR is outside of github', () => {
  const t = ticket({ assignee: me, state: inReview });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t] })), { group: 'my-in-review', subgroup: 'Outside of github' });
});

test('mine, a finished ticket with no open PR is in My Done, with no subgroup', () => {
  const t = ticket({ assignee: me, state: done });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t] })), { group: 'my-done', subgroup: null });
});

test('non-mine, a PR waiting for a reviewer on an In Review ticket, nobody commented: Needs reviewer', () => {
  const t = ticket({ assignee: sam, state: inReview, prs: [pr()] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'Needs reviewer' });
});

test('non-mine, a bot comment does not count, so it still needs a reviewer', () => {
  const t = ticket({ assignee: sam, state: inReview, prs: [pr({ commentAuthors: [comment('review-bot[bot]', 'Bot')] })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'Needs reviewer' });
});

test('non-mine, the author commenting on their own PR does not count', () => {
  const t = ticket({ assignee: sam, state: inReview, prs: [pr({ commentAuthors: [comment('alex')] })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'Needs reviewer' });
});

test('non-mine, I have commented on a waiting PR: I am reviewer', () => {
  const t = ticket({ assignee: sam, state: inReview, prs: [pr({ commentAuthors: [comment('me-user')] })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'I am reviewer' });
});

test('non-mine, my review counts as commenting: I am reviewer', () => {
  const t = ticket({ assignee: sam, state: inReview, prs: [pr({ reviews: [human('me-user')] })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'I am reviewer' });
});

test('non-mine, others have commented but I have not: Someone else', () => {
  const t = ticket({ assignee: sam, state: inReview, prs: [pr({ commentAuthors: [comment('sam')] })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'Someone else' });
});

test('non-mine, a waiting PR with no In Review ticket is not could-review', () => {
  const t = ticket({ assignee: sam, state: inProgress, prs: [pr()] });
  assert.equal(chooseGroup(bundle({ tickets: [t], prs: t.prs })), null);
});

test('non-mine, an unassigned to-do: Could pick up, with no subgroup', () => {
  const t = ticket({ state: { name: 'Todo', type: 'unstarted' } });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t] })), { group: 'could-pick-up', subgroup: null });
});

test('non-mine, someone else\'s started ticket and nothing else: no group', () => {
  const t = ticket({ assignee: sam, state: inProgress });
  assert.equal(chooseGroup(bundle({ tickets: [t] })), null);
});

test('mixed: in progress beats in review', () => {
  const started = ticket({ assignee: me, state: inProgress });
  const mineInReview = pr({ author: { login: 'me-user' } });
  assert.deepEqual(chooseGroup(bundle({ tickets: [started], prs: [mineInReview] })), { group: 'my-in-progress', subgroup: 'In progress' });
});

test('mixed: an In Progress ticket without a PR, beside another ticket whose PR is in review, goes in In progress', () => {
  const noPr = ticket({ assignee: me, state: inProgress });
  const withPr = ticket({ identifier: 'ROCK-2', assignee: me, state: inProgress, prs: [pr({ author: { login: 'me-user' } })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [noPr, withPr], prs: withPr.prs })), { group: 'my-in-progress', subgroup: 'In progress' });
});

test('mixed: an In Progress ticket whose own PR waits for a reviewer is in review', () => {
  const t = ticket({ assignee: me, state: inProgress, prs: [pr({ author: { login: 'me-user' } })] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-review', subgroup: 'Needs first review' });
});

test('mixed: an unreviewed PR beats a reviewed one', () => {
  const reviewed = pr({ url: 'https://github.com/acme/rocket/pull/2', reviews: [human('sam')] });
  const unreviewed = pr({ url: 'https://github.com/acme/rocket/pull/3' });
  const t = ticket({ assignee: me, state: inProgress, prs: [reviewed, unreviewed] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-review', subgroup: 'Needs first review' });
});

test('mixed: an uncommented PR beats one that I have commented on', () => {
  const commentedByMe = pr({ url: 'https://github.com/acme/rocket/pull/2', commentAuthors: [comment('me-user')] });
  const uncommented = pr({ url: 'https://github.com/acme/rocket/pull/3' });
  const t = ticket({ assignee: sam, state: inReview, prs: [commentedByMe, uncommented] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'Needs reviewer' });
});

test("mixed: a teammate's ticket with my PR is mine", () => {
  const t = ticket({ assignee: sam, state: inProgress, prs: [pr({ author: { login: 'me-user' } })] });
  assert.equal(chooseGroup(bundle({ tickets: [t], prs: t.prs })).group, 'my-in-review');
});

test('mixed: an open PR keeps a finished ticket out of My Done', () => {
  const t = ticket({ assignee: me, state: done, prs: [pr({ author: { login: 'me-user' } })] });
  assert.equal(chooseGroup(bundle({ tickets: [t], prs: t.prs })).group, 'my-in-review');
});

test('a finished ticket is never In Review, even if its status is named that', () => {
  const t = ticket({ assignee: me, state: { name: 'In Review', type: 'completed' } });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t] })), { group: 'my-done', subgroup: null });
});

test('non-mine, an In Review ticket attached only to a draft does not make a waiting PR could-review', () => {
  const draft = pr({ url: 'https://github.com/acme/rocket/pull/2', turn: 'draft' });
  const waiting = pr({ url: 'https://github.com/acme/rocket/pull/3' });
  const t = ticket({ assignee: sam, state: inReview, prs: [draft] });
  assert.equal(chooseGroup(bundle({ tickets: [t], prs: [draft, waiting] })), null);
});

test('non-mine, a waiting PR on an In Progress ticket does not make an In Review ticket could-review', () => {
  const draft = pr({ url: 'https://github.com/acme/rocket/pull/2', turn: 'draft' });
  const waiting = pr({ url: 'https://github.com/acme/rocket/pull/3' });
  const reviewTicket = ticket({ identifier: 'ROCK-2', assignee: sam, state: inReview, prs: [draft] });
  const progressTicket = ticket({ identifier: 'ROCK-3', assignee: sam, state: inProgress, prs: [draft, waiting] });
  assert.equal(chooseGroup(bundle({ tickets: [reviewTicket, progressTicket], prs: [draft, waiting] })), null);
});

test('non-mine, a waiting PR not on an In Review ticket does not count for the comment questions', () => {
  const onReview = pr({ url: 'https://github.com/acme/rocket/pull/2', commentAuthors: [comment('me-user')] });
  const elsewhere = pr({ url: 'https://github.com/acme/rocket/pull/3' });
  const reviewTicket = ticket({ identifier: 'ROCK-2', assignee: sam, state: inReview, prs: [onReview] });
  const progressTicket = ticket({ identifier: 'ROCK-3', assignee: sam, state: inProgress, prs: [onReview, elsewhere] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [reviewTicket, progressTicket], prs: [onReview, elsewhere] })), { group: 'could-review', subgroup: 'I am reviewer' });
});

test('non-mine, an uncommented draft beside a waiting PR I commented on: I am reviewer', () => {
  const draft = pr({ url: 'https://github.com/acme/rocket/pull/2', turn: 'draft' });
  const commentedByMe = pr({ url: 'https://github.com/acme/rocket/pull/3', commentAuthors: [comment('me-user')] });
  const t = ticket({ assignee: sam, state: inReview, prs: [draft, commentedByMe] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'I am reviewer' });
});

test('non-mine, commenting on a draft does not make me the reviewer: a waiting PR someone else commented on is Someone else', () => {
  const draft = pr({ url: 'https://github.com/acme/rocket/pull/2', turn: 'draft', commentAuthors: [comment('me-user')] });
  const waiting = pr({ url: 'https://github.com/acme/rocket/pull/3', commentAuthors: [comment('sam')] });
  const t = ticket({ assignee: sam, state: inReview, prs: [draft, waiting] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'could-review', subgroup: 'Someone else' });
});

test('mixed: a draft and a waiting PR on the same ticket of mine are in progress, since the draft is started', () => {
  const draft = pr({ url: 'https://github.com/acme/rocket/pull/2', author: { login: 'me-user' }, turn: 'draft' });
  const waiting = pr({ url: 'https://github.com/acme/rocket/pull/3', author: { login: 'me-user' } });
  const t = ticket({ assignee: me, state: inProgress, prs: [draft, waiting] });
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: t.prs })), { group: 'my-in-progress', subgroup: 'In progress' });
});

test('an approved PR that conflicts, of mine in the cycle, is PR back on me: the turn alone decides it', () => {
  const turned = prTurn({
    number: 1, isDraft: false, ci: 'SUCCESS', mergeable: 'CONFLICTING', author: { __typename: 'User', login: 'me-user' },
    timelineItems: { nodes: [{ __typename: 'ReviewRequestedEvent', createdAt: '2026-01-01T10:01:00Z' }, { __typename: 'PullRequestReview', submittedAt: '2026-01-01T10:05:00Z', state: 'APPROVED', author: { __typename: 'User', login: 'kim', avatarUrl: null } }] },
    pushes: [],
  });
  const open = { ...pr({ turn: turned.turn, reviews: [] }), url: 'https://github.com/acme/rocket/pull/1', author: { login: 'me-user' } };
  const t = ticket({ assignee: me, state: inProgress, prs: [open] });
  assert.equal(turned.turn, 'author');
  assert.deepEqual(chooseGroup(bundle({ tickets: [t], prs: [open] })), { group: 'my-in-progress', subgroup: 'PR back on me' });
});

// ---- the team chart: one test per arrow, then the mixed bundles ----

const team = (b) => chooseTeamGroup(b);
const teamOf = (fields) => team(bundle(fields));
const withPrs = (t) => ({ tickets: [t], prs: t.prs });

test('team arrow: no ticket in the cycle, and an open PR: Other CBH PRs, with the repo as subgroup', () => {
  const b = bundle({ prs: [pr({ repository: { nameWithOwner: 'acme/engine' } })] });
  assert.deepEqual(team(b), { group: 'team-other-prs', subgroup: 'acme/engine' });
});

test('team arrow: no ticket in the cycle and no open PR: not on the board', () => {
  assert.equal(team(bundle({})), null);
});

test('team arrow: in progress or to do, and a PR back with its author: In Progress/TODO, PR back with author', () => {
  const t = ticket({ assignee: sam, state: inProgress, prs: [pr({ turn: 'author' })] });
  assert.deepEqual(teamOf(withPrs(t)), { group: 'team-in-progress', subgroup: 'PR back with author' });
  const ci = ticket({ assignee: sam, state: inProgress, prs: [pr({ turn: 'ci-failing' })] });
  assert.deepEqual(teamOf(withPrs(ci)), { group: 'team-in-progress', subgroup: 'PR back with author' });
});

test('team arrow: no PR back with its author, and an approved PR: In Progress/TODO, PR ready to merge', () => {
  for (const turn of ['ready', 'ci-pending']) {
    const t = ticket({ assignee: sam, state: inProgress, prs: [pr({ turn })] });
    assert.deepEqual(teamOf(withPrs(t)), { group: 'team-in-progress', subgroup: 'PR ready to merge' });
  }
});

test('team arrow: nothing ready to merge, and a draft PR: In Progress/TODO, In progress', () => {
  const t = ticket({ assignee: sam, state: inProgress, prs: [pr({ turn: 'draft' })] });
  assert.deepEqual(teamOf(withPrs(t)), { group: 'team-in-progress', subgroup: 'In progress' });
});

test('team arrow: nothing ready to merge, and a started ticket with no PR: In Progress/TODO, In progress', () => {
  const t = ticket({ assignee: sam, state: inProgress });
  assert.deepEqual(teamOf(bundle({ tickets: [t] })), { group: 'team-in-progress', subgroup: 'In progress' });
});

test('team arrow: nothing started, and someone is assigned to a ticket: In Progress/TODO, Not started', () => {
  const t = ticket({ assignee: sam, state: { name: 'Todo', type: 'unstarted' } });
  assert.deepEqual(teamOf(bundle({ tickets: [t] })), { group: 'team-in-progress', subgroup: 'Not started' });
});

test('team arrow: nothing started and nobody assigned: Sprint backlog, with no subgroup', () => {
  const t = ticket({ state: { name: 'Todo', type: 'unstarted' } });
  assert.deepEqual(teamOf(bundle({ tickets: [t] })), { group: 'team-sprint-backlog', subgroup: null });
});

test('team arrow: nothing in progress or to do, an open PR no person has reviewed: In Review, Needs first review', () => {
  const t = ticket({ assignee: sam, state: done, prs: [pr()] });
  assert.deepEqual(teamOf(withPrs(t)), { group: 'team-in-review', subgroup: 'Needs first review' });
});

test('team arrow: nothing in progress or to do, an open PR a person has reviewed: In Review, Needs re-review', () => {
  const t = ticket({ assignee: sam, state: done, prs: [pr({ reviews: [human('sam')] })] });
  assert.deepEqual(teamOf(withPrs(t)), { group: 'team-in-review', subgroup: 'Needs re-review' });
});

test('team arrow: no open PR, and a ticket In Review: In Review, Outside of github', () => {
  const t = ticket({ assignee: sam, state: inReview });
  assert.deepEqual(teamOf(bundle({ tickets: [t] })), { group: 'team-in-review', subgroup: 'Outside of github' });
});

test('team arrow: no open PR and nothing In Review: Done, with no subgroup', () => {
  const t = ticket({ assignee: sam, state: done });
  assert.deepEqual(teamOf(bundle({ tickets: [t] })), { group: 'team-done', subgroup: null });
});

test('team mixed: a ticket that says In Review, whose PR is back with its author, is In Progress/TODO', () => {
  const t = ticket({ assignee: sam, state: inReview, prs: [pr({ turn: 'author' })] });
  assert.deepEqual(teamOf(withPrs(t)), { group: 'team-in-progress', subgroup: 'PR back with author' });
});

test('team mixed, the chooser given one bundle: an unassigned to-do and an assigned one are In Progress/TODO, Not started (the board joins them through a shared PR: see board.test.js)', () => {
  const free = ticket({ state: { name: 'Todo', type: 'unstarted' } });
  const taken = ticket({ identifier: 'ROCK-2', assignee: sam, state: { name: 'Todo', type: 'unstarted' } });
  assert.deepEqual(teamOf(bundle({ tickets: [free, taken] })), { group: 'team-in-progress', subgroup: 'Not started' });
});

test('team mixed: a done ticket with an open PR is not Done: In Review', () => {
  const t = ticket({ assignee: sam, state: done, prs: [pr()] });
  assert.notEqual(teamOf(withPrs(t)).group, 'team-done');
  assert.equal(teamOf(withPrs(t)).group, 'team-in-review');
});

test('team mixed: an unassigned ticket that is in progress is In progress, not Sprint backlog', () => {
  const t = ticket({ state: inProgress });
  assert.deepEqual(teamOf(bundle({ tickets: [t] })), { group: 'team-in-progress', subgroup: 'In progress' });
});

test('team: a bundle of mine is grouped by the same rules as anyone else, with no mine group', () => {
  const t = ticket({ assignee: me, state: inProgress, prs: [pr({ author: { login: 'me-user' }, turn: 'author' })] });
  assert.deepEqual(teamOf(withPrs(t)), { group: 'team-in-progress', subgroup: 'PR back with author' });
});
