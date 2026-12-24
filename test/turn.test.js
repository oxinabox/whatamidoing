import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { prTurn } from '../src/model/turn.js';

const load = async (name) => JSON.parse(await readFile(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

const github = await load('github');
const board = await load('board');

// Invented people and times. Minutes only, so the order of events is easy to read.
const t = (minute) => `2026-01-01T10:${String(minute).padStart(2, '0')}:00Z`;
const user = (login) => ({ __typename: 'User', login, avatarUrl: `https://avatars.example.com/u/${login}` });
const review = (minute, state, author = user('sam')) => ({
  __typename: 'PullRequestReview', submittedAt: t(minute), state, author,
});
const ready = (minute) => ({ __typename: 'ReadyForReviewEvent', createdAt: t(minute) });
const convert = (minute) => ({ __typename: 'ConvertToDraftEvent', createdAt: t(minute) });
const requested = (minute) => ({ __typename: 'ReviewRequestedEvent', createdAt: t(minute) });
const pr = ({ timeline = [], pushes = [], ci = null, isDraft = false, mergeable, conflicts } = {}) => ({
  number: 1,
  isDraft,
  ci,
  mergeable,
  conflicts,
  author: user('me-user'),
  timelineItems: { nodes: timeline },
  pushes,
});

// ---- every PR in the fixtures ----

const prId = (p) => `pr:${p.repository.nameWithOwner}#${p.number}`;

test('every PR node in board.json gets the same turn, approval and reviews from its GitHub record', () => {
  const shown = board.nodes.filter((n) => n.kind === 'pr');
  assert.equal(shown.length, 20);
  for (const node of shown) {
    const record = github.prs.find((p) => prId(p) === node.id);
    assert.ok(record, `no GitHub record for ${node.id}`);
    const { turn, approved, reviews } = prTurn(record);
    assert.deepEqual({ turn, approved, reviews }, { turn: node.turn, approved: node.approved, reviews: node.reviews }, node.id);
  }
});

test('every PR in github.json, shown or not, has a turn and reviews sorted by login with no repeats', () => {
  for (const record of github.prs) {
    const { turn, reviews } = prTurn(record);
    assert.ok(['ready', 'ci-pending', 'ci-failing', 'reviewer', 'author', 'draft'].includes(turn), prId(record));
    const logins = reviews.map((r) => r.login);
    assert.deepEqual(logins, [...new Set(logins)].sort(), prId(record));
  }
});

// ---- every pair of state and event ----

// Each state is reached by these timelines, then one event is added at minute 3. A push is a time in
// pushes, not a timeline node. The reviewer start is a convert then a ready, so the first draft toggle
// is not a ready and the PR starts with the reviewer, as the setups need.
const TO_REVIEWER = [convert(0), ready(1)];
const SETUP = {
  reviewer: TO_REVIEWER,
  author: [...TO_REVIEWER, review(2, 'COMMENTED')],
  approved: [...TO_REVIEWER, review(2, 'APPROVED')],
  draft: [convert(1)],
};

const EVENT = {
  approval: { timeline: [review(3, 'APPROVED')] },
  review: { timeline: [review(3, 'CHANGES_REQUESTED')] },
  push: { pushes: [t(3)] },
  'review-requested': { timeline: [requested(3)] },
  ready: { timeline: [ready(3)] },
  convert: { timeline: [convert(3)] },
};

// The rules table in docs/data-shapes.md, written out in full. A pair the table does not list stays put.
const NEXT = {
  reviewer: { approval: 'approved', review: 'author', push: 'reviewer', 'review-requested': 'reviewer', ready: 'reviewer', convert: 'draft' },
  author: { approval: 'approved', review: 'author', push: 'reviewer', 'review-requested': 'reviewer', ready: 'author', convert: 'draft' },
  approved: { approval: 'approved', review: 'author', push: 'approved', 'review-requested': 'approved', ready: 'approved', convert: 'draft' },
  draft: { approval: 'draft', review: 'draft', push: 'draft', 'review-requested': 'draft', ready: 'reviewer', convert: 'draft' },
};

// What a PR with no CI shows, for each final state.
const SHOWN = {
  reviewer: { turn: 'reviewer', approved: false },
  author: { turn: 'author', approved: false },
  approved: { turn: 'ready', approved: true },
  draft: { turn: 'draft', approved: false },
};

for (const [state, setup] of Object.entries(SETUP)) {
  test(`setup for ${state} reaches ${state}`, () => {
    const result = prTurn(pr({ timeline: setup }));
    assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN[state]);
  });

  for (const [kind, event] of Object.entries(EVENT)) {
    const next = NEXT[state][kind];
    test(`${state} + ${kind} goes to ${next}`, () => {
      const result = prTurn(pr({
        timeline: [...setup, ...(event.timeline ?? [])],
        pushes: event.pushes ?? [],
      }));
      assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN[next]);
    });
  }
}

// ---- the start state ----

test('a PR that starts as a draft ignores an approval until it is marked ready', () => {
  const result = prTurn(pr({ timeline: [review(1, 'APPROVED'), ready(2)] }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.reviewer);
});

test('a PR that goes to draft and back to ready is approved by an approval after that', () => {
  const result = prTurn(pr({ timeline: [convert(1), ready(2), review(3, 'APPROVED')] }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.approved);
});

test('a draft PR is draft, approved is false, and its reviews are still listed', () => {
  const result = prTurn(pr({ isDraft: true, timeline: [review(1, 'APPROVED')] }));
  assert.equal(result.turn, 'draft');
  assert.equal(result.approved, false);
  assert.deepEqual(result.reviews.map((r) => r.login), ['sam']);
});

// ---- time order and same-time order ----

test('events are replayed in time order, not in list order', () => {
  // Listed out of order: the ready at minute 2 comes first in time, so the approval at 3 lands after it.
  const result = prTurn(pr({ timeline: [review(3, 'APPROVED'), ready(2)] }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.approved);
});

test('at the same instant a push counts before a review, so the PR ends with the author', () => {
  const result = prTurn(pr({ timeline: [review(5, 'COMMENTED')], pushes: [t(5)] }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.author);
});

test('at the same instant a review counts before a new review request, so the PR ends with the reviewer', () => {
  // Listed request first: only the time-and-kind order gives reviewer; list order would give author.
  const result = prTurn(pr({ timeline: [requested(5), review(5, 'COMMENTED')] }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.reviewer);
});

test('times are compared as dates, so a push half a second after a review is after it, with or without milliseconds', () => {
  // As strings, "10:05:00.500Z" sorts before "10:05:00Z" and would wrongly put the push first.
  const result = prTurn(pr({
    timeline: [{ __typename: 'PullRequestReview', submittedAt: '2026-01-01T10:05:00Z', state: 'COMMENTED', author: user('sam') }],
    pushes: ['2026-01-01T10:05:00.500Z'],
  }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.reviewer);
});

// ---- CI on an approved PR ----

test('an approved PR takes its turn from CI: SUCCESS and null are ready, PENDING and FAILURE are CI turns', () => {
  const approved = [review(1, 'APPROVED')];
  assert.equal(prTurn(pr({ timeline: approved, ci: 'SUCCESS' })).turn, 'ready');
  assert.equal(prTurn(pr({ timeline: approved, ci: null })).turn, 'ready');
  assert.equal(prTurn(pr({ timeline: approved, ci: 'PENDING' })).turn, 'ci-pending');
  assert.equal(prTurn(pr({ timeline: approved, ci: 'FAILURE' })).turn, 'ci-failing');
  assert.equal(prTurn(pr({ timeline: approved, ci: 'FAILURE' })).approved, true);
});

test('CI does not change a PR that is not approved', () => {
  assert.equal(prTurn(pr({ timeline: [review(1, 'CHANGES_REQUESTED')], ci: 'FAILURE' })).turn, 'author');
  assert.equal(prTurn(pr({ ci: 'PENDING' })).turn, 'reviewer');
});

// ---- who counts ----

test('a bot changes request does not take back an approval', () => {
  const bot = { __typename: 'Bot', login: 'review-bot[bot]', avatarUrl: 'https://avatars.example.com/u/review-bot' };
  const result = prTurn(pr({ timeline: [review(1, 'APPROVED'), review(2, 'CHANGES_REQUESTED', bot)] }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.approved);
});

test('the author\'s own approval does not approve a PR that nobody else reviewed', () => {
  const result = prTurn(pr({ timeline: [review(4, 'APPROVED', user('me-user'))] }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.reviewer);
});

test('a deleted account, a pending review, a dismissed review and the author\'s own review do not count in the replay', () => {
  const ghost = { author: null, state: 'CHANGES_REQUESTED', submittedAt: t(2), __typename: 'PullRequestReview' };
  const pending = { __typename: 'PullRequestReview', submittedAt: null, state: 'PENDING', author: user('sam') };
  const dismissed = review(3, 'DISMISSED');
  const own = review(4, 'APPROVED', user('me-user'));
  const result = prTurn(pr({ timeline: [review(1, 'APPROVED'), ghost, pending, dismissed, own] }));
  assert.deepEqual({ turn: result.turn, approved: result.approved }, SHOWN.approved);
});

test('reviews list: one entry per person, the latest counted review, bots and ghosts kept, the author left out', () => {
  const bot = { __typename: 'Bot', login: 'review-bot[bot]', avatarUrl: 'https://avatars.example.com/u/review-bot' };
  const ghost = { __typename: 'PullRequestReview', submittedAt: t(3), state: 'COMMENTED', author: null };
  const result = prTurn(pr({
    timeline: [
      review(1, 'COMMENTED', user('me-user')),
      review(2, 'COMMENTED', bot),
      ghost,
      { __typename: 'PullRequestReview', submittedAt: null, state: 'PENDING', author: user('sam') },
      review(6, 'CHANGES_REQUESTED'),
      review(5, 'APPROVED'),
    ],
  }));
  assert.deepEqual(result.reviews, [
    { login: 'ghost', avatarUrl: null, verdict: 'commented', isBot: true },
    { login: 'review-bot[bot]', avatarUrl: 'https://avatars.example.com/u/review-bot', verdict: 'commented', isBot: true },
    { login: 'sam', avatarUrl: 'https://avatars.example.com/u/sam', verdict: 'changes', isBot: false },
  ]);
});

// ---- a conflict on an approved PR: it waits for its author, whatever its CI says ----

const approvedTimeline = [requested(1), review(5, 'APPROVED', user('kim'))];
const CONFLICT = { base: 'main', files: null, count: null };

test('an approved PR that conflicts waits for its author, whatever CI says, and stays approved', () => {
  for (const ci of ['SUCCESS', 'PENDING', 'FAILURE', null]) {
    const got = prTurn(pr({ timeline: approvedTimeline, ci, mergeable: 'CONFLICTING' }));
    assert.equal(got.turn, 'author', `CI ${ci}`);
    assert.equal(got.approved, true, `CI ${ci}`);
  }
});

test('an approved PR that does not conflict keeps its CI turn, and UNKNOWN or no answer counts as no conflict', () => {
  const turns = { SUCCESS: 'ready', PENDING: 'ci-pending', FAILURE: 'ci-failing' };
  for (const mergeable of ['MERGEABLE', 'UNKNOWN', undefined]) {
    for (const [ci, turn] of Object.entries(turns)) {
      const got = prTurn(pr({ timeline: approvedTimeline, ci, mergeable }));
      assert.equal(got.turn, turn, `${mergeable} with CI ${ci}`);
      assert.equal(got.approved, true);
    }
  }
});

test('a PR that conflicts but is not approved keeps reviewer, author, and draft turns', () => {
  assert.equal(prTurn(pr({ timeline: [requested(1)], mergeable: 'CONFLICTING' })).turn, 'reviewer');
  assert.equal(prTurn(pr({ timeline: [review(2, 'CHANGES_REQUESTED', user('kim'))], mergeable: 'CONFLICTING' })).turn, 'author');
  const draft = prTurn(pr({ isDraft: true, mergeable: 'CONFLICTING' }));
  assert.equal(draft.turn, 'draft');
  assert.equal(draft.approved, false);
});

test('the turn of an approved conflict does not depend on the file list', () => {
  const withFiles = prTurn(pr({ timeline: approvedTimeline, ci: 'SUCCESS', mergeable: 'CONFLICTING', conflicts: CONFLICT }));
  const withoutFiles = prTurn(pr({ timeline: approvedTimeline, ci: 'SUCCESS', mergeable: 'CONFLICTING', conflicts: null }));
  assert.equal(withFiles.turn, 'author');
  assert.equal(withoutFiles.turn, 'author');
});
