import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { createLinearLoader } from '../src/sources/linear-api.js';
import { readLinear } from '../src/sources/linear.js';
import { linearSource } from '../src/linear-source.js';
import { createStore } from '../src/store.js';
import { buildBoard as buildBoardViews } from '../src/model/board.js';

// The store keeps what its build returns. These tests read the me view, as the board had it before the team view.
const buildBoard = (args) => {
  const { views, ...rest } = buildBoardViews(args);
  return { ...rest, ...views.me };
};

const KEY = 'key-not-real-0000';
const fixturePath = fileURLToPath(new URL('./fixtures/linear.json', import.meta.url));
// A path that does not exist, so a read of it fails.
const missingPath = fileURLToPath(new URL('./fixtures/no-such-file.json', import.meta.url));

const reply = (status, body, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => JSON.stringify(body),
});
const data = (d) => reply(200, { data: d });
const conn = (nodes) => ({ nodes, pageInfo: { hasNextPage: false, endCursor: null } });
const cycle = { id: 'cyc_42', name: 'Cycle 42', number: 42, startsAt: '2026-12-14T00:00:00.000Z', endsAt: '2026-12-28T00:00:00.000Z' };
const issue = {
  id: 'lin_1',
  identifier: 'ROCK-1',
  title: 'Ticket 1',
  url: 'https://linear.app/acme/issue/ROCK-1',
  description: 'Description 1.',
  priority: 2,
  priorityLabel: 'High',
  estimate: 3,
  dueDate: null,
  updatedAt: '2026-12-21T15:00:00.000Z',
  state: { name: 'In Progress', type: 'started' },
  assignee: { id: 'usr_me', name: 'Me', displayName: 'Me', avatarUrl: null },
  project: { name: 'Board' },
  labels: conn([{ name: 'backend', color: '#4ea7fc' }]),
  inverseRelations: conn([]),
  attachments: conn([]),
};

// A Linear that answers like the real one, with one cycle and one ticket. `mode` says what happens next.
function fakeLinear() {
  const fake = { mode: 'ok', calls: 0, keys: [], header: null };
  fake.fetch = async (url, init) => {
    fake.calls += 1;
    fake.keys.push(init.headers.Authorization);
    if (fake.mode === 'down') throw new TypeError('socket hang up');
    if (fake.mode === 'badkey') return reply(401, {});
    if (fake.mode === 'limited') return reply(429, {}, { 'retry-after': '900' });
    if (fake.mode === 'limited-bare') return reply(429, {});
    if (fake.mode === 'limited-header') return reply(429, {}, { 'retry-after': fake.header });
    if (fake.mode === 'nocycle') return data({ viewer: { id: 'usr_me' }, cycles: conn([]) });
    if (JSON.parse(init.body).query.includes('cycles(')) return data({ viewer: { id: 'usr_me', name: 'Alex' }, cycles: conn([cycle]) });
    return data({ issues: conn([issue]) });
  };
  return fake;
}

// Clears the named variables for one test, and puts back what they were after it.
function isolateEnv(t, names) {
  const saved = names.map((name) => [name, process.env[name]]);
  for (const name of names) delete process.env[name];
  t.after(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

// A temporary repo root with the given files (path -> text), removed after the test.
async function tempRoot(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'whatamievendoing-root-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, rel)), { recursive: true });
    await writeFile(join(root, rel), text);
  }
  return root;
}

test('with a key, the loader reads Linear live and never the saved file', async () => {
  const fake = fakeLinear();
  const load = createLinearLoader({ apiKey: KEY, staticPath: missingPath, fetch: fake.fetch });
  assert.equal((await load()).source, 'linear-api');
  assert.deepEqual(fake.keys, [KEY, KEY]);
});

test('with no key, the loader reads the saved file and never calls Linear', async () => {
  for (const apiKey of [undefined, '', '   ']) {
    const fake = fakeLinear();
    const load = createLinearLoader({ apiKey, staticPath: fixturePath, fetch: fake.fetch });
    assert.deepEqual(await load(), await readLinear({ path: fixturePath }));
    assert.equal(fake.calls, 0);
  }
});

test('no active cycle resolves to a notice with no data, dated when Linear answered, not a failure', async () => {
  const fake = fakeLinear();
  fake.mode = 'nocycle';
  const clock = Date.UTC(2026, 11, 22, 9, 10, 0);
  const load = createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch, now: () => clock });
  assert.deepEqual(await load(), {
    fetchedAt: '2026-12-22T09:10:00.000Z',
    source: 'linear-api',
    notice: 'Linear has no active cycle right now.',
  });
});

test('a live answer is dated by the loader clock, not the wall clock', async () => {
  const fake = fakeLinear();
  const clock = Date.UTC(2026, 11, 22, 9, 20, 0);
  const load = createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch, now: () => clock });
  assert.equal((await load()).fetchedAt, '2026-12-22T09:20:00.000Z');
});

test('a notice, then a good answer straight away: the real board has the tickets back and no notice', async () => {
  const fake = fakeLinear();
  const store = createStore({
    loadGithub: async () => ({ fetchedAt: '2026-12-22T09:00:00.000Z', viewer: { login: 'me-user' }, prs: [], branches: [] }),
    loadLinear: createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch }),
    build: buildBoard,
  });
  fake.mode = 'nocycle';
  await store.refresh();
  const withoutTickets = store.getBoard();
  assert.equal(withoutTickets.nodes.length, 0);
  assert.equal(withoutTickets.sources.linear.notice, 'Linear has no active cycle right now.');

  fake.mode = 'ok';
  await store.refresh();
  const back = store.getBoard();
  assert.ok(back.nodes.length > 0, 'the tickets are back');
  assert.equal('notice' in back.sources.linear, false);
  store.stop();
});

test('a notice goes away when a cycle starts, and a network failure after it shows the error with no notice', async () => {
  const fake = fakeLinear();
  let githubCalls = 0;
  const inputs = [];
  const store = createStore({
    loadGithub: async () => ({ fetchedAt: `2026-12-22T09:0${++githubCalls}:00.000Z`, viewer: { login: 'me-user' }, prs: [], branches: [] }),
    loadLinear: createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch }),
    build: (input) => {
      inputs.push(input);
      return {};
    },
  });
  fake.mode = 'nocycle';
  await store.refresh();
  assert.equal(inputs[0].linear.notice, 'Linear has no active cycle right now.');
  assert.equal(inputs[0].errors.linear, null);

  fake.mode = 'down';
  await store.refresh();
  assert.equal(inputs[1].linear, null);
  assert.match(inputs[1].errors.linear, /could not be reached/);
  assert.equal(inputs[1].github.fetchedAt, '2026-12-22T09:02:00.000Z');

  fake.mode = 'ok';
  await store.refresh();
  assert.equal(inputs[2].linear.notice, undefined);
  assert.equal(inputs[2].linear.source, 'linear-api');
  assert.equal(inputs[2].errors.linear, null);
  store.stop();
});

test('a live failure is thrown, and the saved file is never used in its place', async () => {
  const fake = fakeLinear();
  const load = createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch });
  fake.mode = 'down';
  await assert.rejects(load(), /could not be reached/);
  fake.mode = 'badkey';
  await assert.rejects(load(), /did not accept the API key/);
});

test('after a rate limit, Linear is not asked again until Retry-After has passed', async () => {
  const fake = fakeLinear();
  let clock = 0;
  const load = createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch, now: () => clock });
  fake.mode = 'limited';
  await assert.rejects(load(), { code: 'rate-limited' });
  assert.equal(fake.calls, 1);

  fake.mode = 'ok';
  clock += 899_000;
  await assert.rejects(load(), /Not asking again before/);
  assert.equal(fake.calls, 1);

  clock += 1_000;
  assert.equal((await load()).source, 'linear-api');
  assert.equal(fake.calls, 3);
});

test('a rate limit with no Retry-After waits five minutes', async () => {
  const fake = fakeLinear();
  let clock = 0;
  const load = createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch, now: () => clock });
  fake.mode = 'limited-bare';
  await assert.rejects(load(), { code: 'rate-limited' });
  fake.mode = 'ok';
  clock += 299_000;
  await assert.rejects(load(), /Not asking again before/);
  clock += 1_000;
  assert.equal((await load()).source, 'linear-api');
});

// A fake clock, in whole seconds, so an HTTP date (which has no milliseconds) reads back exactly.
const START = Date.UTC(2026, 11, 22, 9, 0, 0);

test('Retry-After as an HTTP date 15 minutes ahead waits until that date, on the fake clock', async () => {
  const fake = fakeLinear();
  let clock = START;
  const load = createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch, now: () => clock });
  fake.mode = 'limited-header';
  fake.header = new Date(START + 15 * 60 * 1000).toUTCString();
  await assert.rejects(load(), { code: 'rate-limited', retryAfterSeconds: 900 });

  fake.mode = 'ok';
  clock += 899_000;
  await assert.rejects(load(), /Not asking again before/);
  assert.equal(fake.calls, 1);

  clock += 1_000;
  assert.equal((await load()).source, 'linear-api');
});

test('Retry-After as a date already past means no wait', async () => {
  const fake = fakeLinear();
  const clock = START;
  const load = createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch, now: () => clock });
  fake.mode = 'limited-header';
  fake.header = new Date(START - 60_000).toUTCString();
  await assert.rejects(load(), { code: 'rate-limited', retryAfterSeconds: 0 });

  fake.mode = 'ok';
  assert.equal((await load()).source, 'linear-api');
});

test('a Retry-After that is neither seconds nor a date waits five minutes', async () => {
  const fake = fakeLinear();
  let clock = START;
  const load = createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch, now: () => clock });
  fake.mode = 'limited-header';
  fake.header = 'soon';
  await assert.rejects(load(), { code: 'rate-limited', retryAfterSeconds: 300 });

  fake.mode = 'ok';
  clock += 299_000;
  await assert.rejects(load(), /Not asking again before/);
  clock += 1_000;
  assert.equal((await load()).source, 'linear-api');
});

test('a saved file with a notice and a broken data field gives a Linear error, and GitHub still builds the board', async (t) => {
  const path = (await tempRoot(t, {
    'linear.json': JSON.stringify({ fetchedAt: '2026-12-22T09:10:00.000Z', source: 'linear-api', notice: 'No cycle.', data: {} }),
  })) + '/linear.json';
  const github = { fetchedAt: '2026-12-22T09:00:00.000Z', viewer: { login: 'me-user' }, prs: [], branches: [] };
  let input;
  const store = createStore({
    loadGithub: async () => github,
    loadLinear: () => readLinear({ path }),
    build: (built) => {
      input = built;
      return buildBoard(built);
    },
  });
  await store.refresh();
  assert.equal(input.linear, null);
  assert.match(input.errors.linear, /both a notice and data/);
  assert.equal(store.getBoard().sources.github.fetchedAt, github.fetchedAt);
  store.stop();
});

test('linearSource: the environment wins over .env, and .env fills in what the environment lacks', async (t) => {
  isolateEnv(t, ['LINEAR_API_KEY', 'WHATAMIEVENDOING_ORG']);
  process.env.LINEAR_API_KEY = 'made-up-env-key';
  const root = await tempRoot(t, { '.env': 'LINEAR_API_KEY=made-up-file-key\nWHATAMIEVENDOING_ORG=made-up-org\n' });
  const fake = fakeLinear();
  await linearSource({ root, fetch: fake.fetch })();
  assert.equal(fake.keys[0], 'made-up-env-key');
  assert.equal(process.env.WHATAMIEVENDOING_ORG, 'made-up-org');
});

test('linearSource: a missing .env is fine, and with no key the saved file in data/ is read', async (t) => {
  isolateEnv(t, ['LINEAR_API_KEY', 'WHATAMIEVENDOING_ORG']);
  const root = await tempRoot(t, { 'data/linear.json': await readFile(fixturePath, 'utf8') });
  const fake = fakeLinear();
  assert.deepEqual(await linearSource({ root, fetch: fake.fetch })(), await readLinear({ path: fixturePath }));
  assert.equal(fake.calls, 0);
});

test('linearSource: with a key in .env, the live tickets are used, not the saved ones', async (t) => {
  isolateEnv(t, ['LINEAR_API_KEY', 'WHATAMIEVENDOING_ORG']);
  const root = await tempRoot(t, { '.env': `LINEAR_API_KEY=${KEY}\n`, 'data/linear.json': await readFile(fixturePath, 'utf8') });
  const fake = fakeLinear();
  assert.equal((await linearSource({ root, fetch: fake.fetch })()).source, 'linear-api');
  assert.equal(fake.keys[0], KEY);
});

test('a good live fetch, then a network failure, then a bad key: the old Linear data and its time stay, the error shows, GitHub updates', async () => {
  const fake = fakeLinear();
  let githubCalls = 0;
  const inputs = [];
  const store = createStore({
    loadGithub: async () => ({ fetchedAt: `2026-12-22T09:0${++githubCalls}:00.000Z`, viewer: { login: 'me-user' }, prs: [], branches: [] }),
    loadLinear: createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch }),
    build: (input) => {
      inputs.push(input);
      return {};
    },
  });
  await store.refresh();
  const first = inputs[0].linear;
  const firstTime = first.fetchedAt; // kept apart, so a store that edits the old object in place fails below
  assert.equal(first.source, 'linear-api');

  fake.mode = 'down';
  await store.refresh();
  assert.equal(inputs[1].linear, first);
  assert.equal(inputs[1].linear.fetchedAt, firstTime);
  assert.match(inputs[1].errors.linear, /could not be reached/);
  assert.equal(inputs[1].github.fetchedAt, '2026-12-22T09:02:00.000Z');

  fake.mode = 'badkey';
  await store.refresh();
  assert.equal(inputs[2].linear, first);
  assert.match(inputs[2].errors.linear, /did not accept the API key/);
  assert.equal(inputs[2].github.fetchedAt, '2026-12-22T09:03:00.000Z');
  store.stop();
});

test('a rate limit keeps the last live data; a manual refresh in the wait does not ask Linear and still updates GitHub', async () => {
  const fake = fakeLinear();
  let githubCalls = 0;
  const inputs = [];
  const store = createStore({
    loadGithub: async () => ({ fetchedAt: `2026-12-22T09:0${++githubCalls}:00.000Z`, viewer: { login: 'me-user' }, prs: [], branches: [] }),
    loadLinear: createLinearLoader({ apiKey: KEY, staticPath: fixturePath, fetch: fake.fetch }),
    build: (input) => {
      inputs.push(input);
      return {};
    },
  });
  await store.refresh();
  const first = inputs[0].linear;

  fake.mode = 'limited';
  await store.refresh();
  assert.equal(inputs[1].linear, first);
  assert.match(inputs[1].errors.linear, /rate limiting/);

  const callsBefore = fake.calls;
  fake.mode = 'ok';
  await store.refresh();
  assert.equal(fake.calls, callsBefore);
  assert.equal(inputs[2].linear, first);
  assert.match(inputs[2].errors.linear, /Not asking again before/);
  assert.equal(inputs[2].github.fetchedAt, '2026-12-22T09:03:00.000Z');
  store.stop();
});
