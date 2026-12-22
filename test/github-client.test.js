import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearInterval, setInterval } from 'node:timers';
import { createGithubClient } from '../src/sources/github-client.js';

const TOKEN = 'tok-secret-123';

// Answers each call with the next queued response. A string entry is a network failure.
function fakeFetch(answers) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const next = answers.shift();
    if (typeof next === 'string') throw new TypeError(next);
    return next;
  };
  return { fetch, calls };
}

// A minimal stand-in for a fetch Response: status, ok, headers.get and json.
const json = (status, body, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => JSON.stringify(body),
});
// Headers arrive, then the connection drops while the body is read.
const dropped = () => ({
  status: 200,
  ok: true,
  headers: { get: () => null },
  text: async () => { throw new TypeError('terminated'); },
});

test('graphql posts the query and returns its data, with the token in the header only', async () => {
  const { fetch, calls } = fakeFetch([json(200, { data: { viewer: { login: 'me-user' } } })]);
  const { graphql } = createGithubClient({ token: TOKEN, fetch });

  const data = await graphql('query { viewer { login } }', { a: 1 });

  assert.deepEqual(data, { viewer: { login: 'me-user' } });
  assert.equal(calls[0].url, 'https://api.github.com/graphql');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), { query: 'query { viewer { login } }', variables: { a: 1 } });
});

test('a GraphQL errors array is a failure even with status 200', async () => {
  const { fetch } = fakeFetch([json(200, { data: null, errors: [{ message: 'Field stack is gone' }] })]);
  const { graphql } = createGithubClient({ token: TOKEN, fetch });

  await assert.rejects(graphql('query { x }'), /Field stack is gone/);
});

test('a 5xx is retried, and the request succeeds on a later try', async () => {
  const { fetch, calls } = fakeFetch([
    json(502, { message: 'Bad gateway' }),
    json(502, { message: 'Bad gateway' }),
    json(200, { data: { ok: true } }),
  ]);
  const { graphql } = createGithubClient({ token: TOKEN, fetch });

  assert.deepEqual(await graphql('query { ok }'), { ok: true });
  assert.equal(calls.length, 3);
});

test('a 5xx that keeps failing gives up after three retries', async () => {
  const { fetch, calls } = fakeFetch([
    json(502, {}), json(502, {}), json(502, {}), json(502, {}),
  ]);
  const { graphql } = createGithubClient({ token: TOKEN, fetch });

  await assert.rejects(graphql('query { ok }'), /GitHub answered 502/);
  assert.equal(calls.length, 4);
});

test('a network failure is retried', async () => {
  const { fetch, calls } = fakeFetch(['fetch failed', 'fetch failed', json(200, { data: { ok: true } })]);
  const { graphql } = createGithubClient({ token: TOKEN, fetch });

  assert.deepEqual(await graphql('query { ok }'), { ok: true });
  assert.equal(calls.length, 3);
});

test('a connection that drops while the body is read is retried', async () => {
  const { fetch, calls } = fakeFetch([dropped(), json(200, { data: { ok: true } })]);
  const { graphql } = createGithubClient({ token: TOKEN, fetch });

  assert.deepEqual(await graphql('query { ok }'), { ok: true });
  assert.equal(calls.length, 2);
});

test('a 4xx is not retried and reports GitHub\'s message', async () => {
  const { fetch, calls } = fakeFetch([json(401, { message: 'Bad credentials' })]);
  const { graphql } = createGithubClient({ token: TOKEN, fetch });

  await assert.rejects(graphql('query { ok }'), /GitHub answered 401: Bad credentials/);
  assert.equal(calls.length, 1);
});

test('the token never appears in an error message', async () => {
  const leaky = `request with ${TOKEN} failed`;
  const { fetch } = fakeFetch([leaky, leaky, leaky, leaky]);
  const { graphql } = createGithubClient({ token: TOKEN, fetch });

  await assert.rejects(graphql('query { ok }'), (err) => {
    assert.ok(err instanceof Error);
    assert.ok(!err.message.includes(TOKEN), err.message);
    return true;
  });
});

// The time limit is the request's signal. A fake waits until that signal fires, and fails at once without one,
// so a missing limit makes the test fail instead of hang.
const stalledHeaders = () => async (url, init) => new Promise((_, reject) => {
  if (!init.signal) throw new Error('no time limit on the request');
  init.signal.addEventListener('abort', () => reject(init.signal.reason));
});
const stalledBody = () => async (url, init) => ({
  status: 200,
  ok: true,
  headers: { get: () => null },
  text: () => new Promise((_, reject) => {
    if (!init.signal) throw new Error('no time limit on the request');
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  }),
});

// The time limit's timer does not keep Node running, but a real request keeps its socket open. The fake must do the same.
function keepAlive(t) {
  const handle = setInterval(() => {}, 1000);
  t.after(() => clearInterval(handle));
}

test('a request that gets no answer in time fails in plain words, and is not retried', async (t) => {
  keepAlive(t);
  const calls = [];
  const fetch = async (url, init) => {
    calls.push(url);
    return stalledHeaders()(url, init);
  };
  const { graphql } = createGithubClient({ token: TOKEN, fetch, timeoutMs: 20 });

  await assert.rejects(graphql('query { ok }'), /GitHub did not answer in time\./);
  assert.equal(calls.length, 1);
});

test('a body that stalls is cut off by the same time limit, and fails in plain words', async (t) => {
  keepAlive(t);
  const { graphql } = createGithubClient({ token: TOKEN, fetch: stalledBody(), timeoutMs: 20 });

  await assert.rejects(graphql('query { ok }'), /GitHub did not answer in time\./);
});

test('rest returns the parsed body and the next page from the Link header', async () => {
  const link = '<https://api.github.com/repos/acme/rocket/activity?per_page=100&page=2>; rel="next", <https://api.github.com/repos/acme/rocket/activity?per_page=100&page=9>; rel="last"';
  const { fetch, calls } = fakeFetch([json(200, [{ activity_type: 'push' }], { link })]);
  const { rest } = createGithubClient({ token: TOKEN, fetch });

  const page = await rest('/repos/acme/rocket/activity?per_page=100');

  assert.equal(calls[0].url, 'https://api.github.com/repos/acme/rocket/activity?per_page=100');
  assert.equal(calls[0].init.method, 'GET');
  assert.deepEqual(page.data, [{ activity_type: 'push' }]);
  assert.equal(page.next, 'https://api.github.com/repos/acme/rocket/activity?per_page=100&page=2');
});

test('rest has no next page when the Link header has none', async () => {
  const { fetch } = fakeFetch([json(200, [])]);
  const { rest } = createGithubClient({ token: TOKEN, fetch });

  assert.equal((await rest('/repos/acme/rocket/activity')).next, null);
});

test('rest refuses a URL on another host, so the token is never sent there', async () => {
  const { fetch, calls } = fakeFetch([]);
  const { rest } = createGithubClient({ token: TOKEN, fetch });

  await assert.rejects(rest('https://example.invalid/steal'), /another host/);
  assert.equal(calls.length, 0);
});
