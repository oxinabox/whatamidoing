import { test } from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createStore } from '../src/store.js';

async function until(check) {
  for (let i = 0; i < 400 && !check(); i += 1) await sleep(5);
  assert.ok(check(), 'timed out waiting for the timer');
}

const github ={ fetchedAt: '2026-12-22T09:00:00Z', viewer: { login: 'me-user' }, prs: [], branches: [] };
const linear = { fetchedAt: '2026-12-22T09:30:00.000Z', source: 'made-up', data: {} };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('getBoard is null until the first refresh', () => {
  const store = createStore({
    loadGithub: async () => github,
    loadLinear: async () => linear,
    build: () => ({ built: true }),
  });
  assert.equal(store.getBoard(), null);
  store.stop();
});

test('refresh loads both sources, then builds the board from them', async () => {
  const seen = [];
  const store = createStore({
    loadGithub: async () => github,
    loadLinear: async () => linear,
    build: (input) => {
      seen.push(input);
      return { built: true };
    },
  });
  await store.refresh();
  assert.deepEqual(store.getBoard(), { built: true });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].github, github);
  assert.equal(seen[0].linear, linear);
  assert.deepEqual(seen[0].errors, { github: null, linear: null });
  assert.equal(Number.isNaN(Date.parse(seen[0].now)), false);
  store.stop();
});

test('both sources are requested before either one finishes', async () => {
  const g = deferred();
  const l = deferred();
  let started = 0;
  const store = createStore({
    loadGithub: () => {
      started += 1;
      return g.promise;
    },
    loadLinear: () => {
      started += 1;
      return l.promise;
    },
    build: () => ({}),
  });
  const done = store.refresh();
  assert.equal(started, 2);
  g.resolve(github);
  l.resolve(linear);
  await done;
  store.stop();
});

test('a failed source keeps its last good snapshot while the other shows its new one', async () => {
  const linearNew = { ...linear, fetchedAt: '2026-12-22T09:45:00.000Z' };
  let githubDown = false;
  let linearNow = linear;
  const seen = [];
  const store = createStore({
    loadGithub: async () => {
      if (githubDown) throw new Error('GitHub is down');
      return github;
    },
    loadLinear: async () => linearNow,
    build: (input) => {
      seen.push(input);
      return {};
    },
  });
  await store.refresh();
  githubDown = true;
  linearNow = linearNew;
  await store.refresh();
  assert.equal(seen[1].github, github);
  assert.equal(seen[1].errors.github, 'GitHub is down');
  assert.equal(seen[1].linear, linearNew);
  assert.equal(seen[1].errors.linear, null);
  store.stop();
});

test('a build that throws makes refresh reject and keeps the last good board', async () => {
  const first = { built: 1 };
  const second = { built: 2 };
  let mode = 'ok';
  const store = createStore({
    loadGithub: async () => github,
    loadLinear: async () => linear,
    build: () => {
      if (mode === 'fail') throw new TypeError('private-token-xyz and board data');
      return mode === 'ok' ? first : second;
    },
  });
  await store.refresh();
  assert.equal(store.getBoard(), first);

  mode = 'fail';
  await assert.rejects(store.refresh(), { name: 'TypeError' });
  assert.equal(store.getBoard(), first);

  mode = 'retry';
  await store.refresh();
  assert.equal(store.getBoard(), second);
  store.stop();
});

test('a timed refresh whose build throws logs one line with no message, keeps the board, and retries', async (t) => {
  const first = { built: 1 };
  const second = { built: 2 };
  let mode = 'ok';
  const write = t.mock.method(process.stderr, 'write', () => true);
  const store = createStore({
    loadGithub: async () => github,
    loadLinear: async () => linear,
    build: () => {
      if (mode === 'fail') throw new TypeError('private-token-xyz and board data');
      return mode === 'ok' ? first : second;
    },
    intervalMs: 5,
  });
  t.after(() => store.stop());
  await store.refresh();
  assert.equal(store.getBoard(), first);

  mode = 'fail';
  await until(() => write.mock.callCount() >= 1);
  assert.equal(store.getBoard(), first);
  const line = String(write.mock.calls[0].arguments[0]);
  assert.match(line, /TypeError/);
  assert.doesNotMatch(line, /private-token-xyz/);
  assert.equal(line.split('\n').length, 2);

  mode = 'retry';
  await until(() => store.getBoard() === second);
  store.stop();
});

test('a source that fails before any good snapshot gives null and its error', async () => {
  let input;
  const store = createStore({
    loadGithub: async () => github,
    loadLinear: async () => {
      throw new Error('Cannot read data/linear.json: file is missing');
    },
    build: (built) => {
      input = built;
      return {};
    },
  });
  await store.refresh();
  assert.equal(input.linear, null);
  assert.equal(input.errors.linear, 'Cannot read data/linear.json: file is missing');
  assert.equal(input.github, github);
  store.stop();
});

test('a notice is passed on with no error, goes away when a cycle starts, and a failure after it shows the error with no notice', async () => {
  const noCycle = { fetchedAt: '2026-12-22T09:10:00.000Z', source: 'made-up', notice: 'Linear has no active cycle right now.' };
  // A snapshot to return, or an Error to throw.
  let answer = linear;
  let input;
  const store = createStore({
    loadGithub: async () => github,
    loadLinear: async () => {
      if (answer instanceof Error) throw answer;
      return answer;
    },
    build: (built) => {
      input = built;
      return {};
    },
  });
  await store.refresh();
  assert.equal(input.linear, linear);

  answer = noCycle;
  await store.refresh();
  assert.equal(input.linear, noCycle);
  assert.equal(input.errors.linear, null);
  assert.equal(input.github, github);

  answer = new Error('Linear could not be reached: socket hang up');
  await store.refresh();
  assert.equal(input.linear.notice, undefined);
  assert.equal(input.linear.fetchedAt, noCycle.fetchedAt);
  assert.equal(input.errors.linear, 'Linear could not be reached: socket hang up');
  assert.equal(noCycle.notice, 'Linear has no active cycle right now.');

  answer = linear;
  await store.refresh();
  assert.equal(input.linear, linear);
  assert.equal(input.errors.linear, null);
  store.stop();
});

test('a loader that throws something other than an Error still gives a message string', async () => {
  let input;
  const store = createStore({
    loadGithub: () => {
      throw 'boom';
    },
    loadLinear: async () => linear,
    build: (built) => {
      input = built;
      return {};
    },
  });
  await store.refresh();
  assert.equal(input.errors.github, 'boom');
  assert.equal(input.github, null);
  store.stop();
});

test('a refresh started during another one joins it and does not load again', async () => {
  const g = deferred();
  let calls = 0;
  const store = createStore({
    loadGithub: () => {
      calls += 1;
      return g.promise;
    },
    loadLinear: async () => linear,
    build: () => ({}),
  });
  const first = store.refresh();
  const second = store.refresh();
  assert.equal(first, second);
  assert.equal(calls, 1);
  g.resolve(github);
  await first;
  await store.refresh();
  assert.equal(calls, 2);
  store.stop();
});

test('intervalMs refreshes on a timer until stop', async (t) => {
  let calls = 0;
  const store = createStore({
    loadGithub: async () => {
      calls += 1;
      return github;
    },
    loadLinear: async () => linear,
    build: () => ({}),
    intervalMs: 5,
  });
  t.after(() => store.stop());
  await until(() => calls >= 2);
  store.stop();
  const atStop = calls;
  await sleep(40);
  assert.equal(calls, atStop);
});
