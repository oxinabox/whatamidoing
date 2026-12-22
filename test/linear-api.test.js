import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchLinear } from '../src/sources/linear-api.js';
import { readLinear } from '../src/sources/linear.js';

const KEY = 'key-not-real-0000';

// A GraphQL field as the query names it: its arguments as text, and its sub-selection if it has one.
// Arguments sit in parentheses, which never nest in these queries, so each is cut out whole.
function parseFields(query) {
  const tokens = query.slice(query.indexOf('{')).match(/\w+|[{}()]|[^\w\s{}()]+/g);
  let pos = 1;
  const fields = () => {
    const out = [];
    while (tokens[pos] !== '}') {
      const name = tokens[pos];
      pos += 1;
      let args = '';
      if (tokens[pos] === '(') {
        const start = pos + 1;
        pos = tokens.indexOf(')', start);
        args = tokens.slice(start, pos).join('');
        pos += 1;
      }
      let sel = null;
      if (tokens[pos] === '{') {
        pos += 1;
        sel = fields();
      }
      out.push({ name, args, sel });
    }
    pos += 1;
    return out;
  };
  return fields();
}

// Answers a connection by the page size and cursor the query asks for. Its nodes carry only the fields selected.
function connection(items, field, variables) {
  const first = Number(/first:(\d+)/.exec(field.args)?.[1] ?? items.length);
  const start = /after:\$after/.test(field.args) && variables.after ? Number(variables.after) : 0;
  const page = items.slice(start, start + first);
  const end = start + page.length;
  const nodes = field.sel.find((s) => s.name === 'nodes').sel;
  return {
    pageInfo: { hasNextPage: end < items.length, endCursor: page.length ? String(end) : null },
    nodes: page.map((item) => project(item, nodes, variables)),
  };
}

// Returns only the fields selected. A field the stored data lacks is an error, as it is in GraphQL.
function project(value, fields, variables) {
  const out = {};
  for (const f of fields) {
    if (!(f.name in value)) throw new Error(`Cannot query field "${f.name}"`);
    if (f.sel?.some((s) => s.name === 'nodes')) out[f.name] = connection(value[f.name], f, variables);
    else if (f.sel) out[f.name] = value[f.name] === null ? null : project(value[f.name], f.sel, variables);
    else out[f.name] = value[f.name];
  }
  return out;
}

const ROOTS = ['viewer', 'cycles', 'issues', 'issue'];
function answer(store, query, variables) {
  const data = {};
  for (const f of parseFields(query)) {
    if (!ROOTS.includes(f.name)) throw new Error(`Cannot query field "${f.name}"`);
    if (f.name === 'issue') {
      const found = store.issues.find((i) => i.id === variables.id);
      data.issue = found ? project(found, f.sel, variables) : null;
    } else if (f.name === 'viewer') {
      data.viewer = project(store.viewer, f.sel, variables);
    } else {
      // The issues query names a cycle id, so the store returns only that cycle's tickets.
      const items = f.name === 'issues' && /\$cycleId/.test(f.args)
        ? store.issues.filter((i) => i.cycleId === variables.cycleId)
        : store[f.name];
      data[f.name] = connection(items, f, variables);
    }
  }
  return data;
}

const reply = (status, body, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => JSON.stringify(body),
});

// A fake fetch. Queued answers go first, and a string queued is a network failure. Then it answers from the store.
function linearFetch(store, queued = []) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    if (queued.length) {
      const next = queued.shift();
      if (typeof next === 'string') throw new TypeError(next);
      return next;
    }
    try {
      return reply(200, { data: answer(store, body.query, body.variables ?? {}) });
    } catch (err) {
      return reply(200, { data: null, errors: [{ message: err.message }] });
    }
  };
  return { fetch, calls };
}

const viewer = { id: 'usr_me', name: 'Me' };
const cycle = { id: 'cyc_42', name: 'Cycle 42', number: 42, startsAt: '2026-12-14T00:00:00.000Z', endsAt: '2026-12-28T00:00:00.000Z' };

const issue = (n, over = {}) => ({
  id: `lin_${n}`,
  cycleId: 'cyc_42',
  identifier: `ROCK-${n}`,
  title: `Ticket ${n}`,
  url: `https://linear.app/acme/issue/ROCK-${n}`,
  description: `Description ${n}.`,
  priority: 2,
  priorityLabel: 'High',
  estimate: 3,
  dueDate: null,
  updatedAt: '2026-12-21T15:00:00.000Z',
  state: { name: 'In Progress', type: 'started' },
  assignee: { id: 'usr_me', name: 'Me', displayName: 'Me', avatarUrl: null },
  project: { name: 'Board' },
  labels: [{ name: 'backend', color: '#4ea7fc' }],
  inverseRelations: [],
  attachments: [],
  ...over,
});

const blocker = { type: 'blocks', issue: { id: 'lin_130', identifier: 'ROCK-130', title: 'Migrate the schema', url: 'https://linear.app/acme/issue/ROCK-130', state: { name: 'Backlog', type: 'backlog' } } };
const pr = { sourceType: 'github', title: 'acme/rocket#101', url: 'https://github.com/acme/rocket/pull/101' };

function assertNoKey(err) {
  assert.ok(err instanceof Error);
  assert.ok(!err.message.includes(KEY), err.message);
  return true;
}

test('one page becomes the snapshot shape, which readLinear accepts', async () => {
  const store = {
    viewer,
    cycles: [cycle],
    issues: [
      issue(101, { inverseRelations: [blocker], attachments: [pr] }),
      issue(102, { assignee: null, project: null, estimate: null, dueDate: '2026-12-24', description: null }),
    ],
  };
  const { fetch, calls } = linearFetch(store);

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  const dir = await mkdtemp(join(tmpdir(), 'linear-api-'));
  const path = join(dir, 'snapshot.json');
  await writeFile(path, JSON.stringify(snapshot));
  assert.deepEqual(await readLinear({ path }), snapshot);
  assert.equal(snapshot.source, 'linear-api');
  assert.deepEqual(snapshot.data.viewer, viewer);
  assert.deepEqual(snapshot.data.cycle, cycle);
  assert.deepEqual(snapshot.data.issues.nodes[0].inverseRelations.nodes[0].issue, {
    id: 'lin_130', identifier: 'ROCK-130', title: 'Migrate the schema', url: 'https://linear.app/acme/issue/ROCK-130', state: { name: 'Backlog', type: 'backlog' },
  });
  assert.deepEqual(snapshot.data.issues.nodes[0].attachments.nodes, [pr]);
  assert.equal(snapshot.data.issues.nodes[1].assignee, null);
  assert.equal(snapshot.data.issues.nodes[1].project, null);
  assert.equal(snapshot.data.issues.nodes[1].description, '');

  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.init.headers.Authorization, KEY);
    assert.match(call.body.query, /^query /);
    assert.doesNotMatch(call.body.query, /mutation/);
  }
});

test('a description longer than 240 characters is cut to 240', async () => {
  const { fetch } = linearFetch({ viewer, cycles: [cycle], issues: [issue(1, { description: 'x'.repeat(300) })] });
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes[0].description.length, 240);
});

test('two pages of issues are read to the end, the second asked with the first cursor', async () => {
  const issues = Array.from({ length: 60 }, (_, i) => issue(i + 1));
  const { fetch, calls } = linearFetch({ viewer, cycles: [cycle], issues });

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  assert.equal(snapshot.data.issues.nodes.length, 60);
  assert.equal(snapshot.data.issues.nodes[59].identifier, 'ROCK-60');
  assert.equal(calls.length, 3);
  assert.equal(calls[1].body.variables.after, null);
  assert.equal(calls[2].body.variables.after, '50');
});

test('a nested list with more than its first page is read in full, and no list is cut short', async () => {
  const labels = Array.from({ length: 25 }, (_, i) => ({ name: `label-${i}`, color: '#000000' }));
  const attachments = Array.from({ length: 12 }, (_, i) => ({ sourceType: 'github', title: `acme/rocket#${i}`, url: `https://github.com/acme/rocket/pull/${i}` }));
  const { fetch, calls } = linearFetch({ viewer, cycles: [cycle], issues: [issue(1, { labels, attachments })] });

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  const [node] = snapshot.data.issues.nodes;
  assert.deepEqual(node.labels.nodes, labels);
  assert.deepEqual(node.attachments.nodes, attachments);
  // Cycle, the one issue page, two more label pages and one more attachment page.
  assert.equal(calls.length, 5);
  assert.deepEqual(calls.slice(2).map((c) => c.body.variables.after), ['10', '20', '10']);
});

test('with two active cycles, the snapshot names the first and holds only its tickets', async () => {
  const other = { ...cycle, id: 'cyc_43', name: 'Cycle 43', number: 43 };
  const store = { viewer, cycles: [cycle, other], issues: [issue(1), issue(2, { cycleId: 'cyc_43' }), issue(3)] };
  const { fetch, calls } = linearFetch(store);

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  assert.equal(snapshot.data.cycle.id, 'cyc_42');
  assert.deepEqual(snapshot.data.issues.nodes.map((n) => n.identifier), ['ROCK-1', 'ROCK-3']);
  assert.equal(calls[1].body.variables.cycleId, 'cyc_42');
});

test('no active cycle throws a readable error with a code the caller can read', async () => {
  const { fetch } = linearFetch({ viewer, cycles: [], issues: [] });
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => err.code === 'no-active-cycle'
    && /no active cycle/.test(err.message));
});

test('a rejected key says so, and is not retried', async () => {
  const { fetch, calls } = linearFetch({}, [reply(401, { errors: [{ message: 'Authentication failed' }] })]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => /did not accept the API key/.test(err.message));
  assert.equal(calls.length, 1);
});

test('an HTTP 429 gives the Retry-After seconds and is not retried', async () => {
  const { fetch, calls } = linearFetch({}, [reply(429, {}, { 'retry-after': '30' })]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => /rate limiting/.test(err.message) && err.retryAfterSeconds === 30);
  assert.equal(calls.length, 1);
});

test('a RATELIMITED error in the body is a rate limit, even with status 200', async () => {
  const body = { data: null, errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] };
  const { fetch } = linearFetch({}, [reply(200, body)]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => /rate limiting/.test(err.message) && err.retryAfterSeconds === null);
});

test('errors in the body are a failure even when some data came back', async () => {
  const partial = { data: { viewer, cycles: { nodes: [cycle] } }, errors: [{ message: 'Issue query failed' }] };
  const { fetch } = linearFetch({}, [reply(200, partial)]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /Issue query failed/);
});

test('a network failure is retried, and the read succeeds on a later try', async () => {
  const { fetch, calls } = linearFetch({ viewer, cycles: [cycle], issues: [issue(1)] }, ['fetch failed', 'fetch failed']);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes.length, 1);
  assert.equal(calls.length, 4);
});

test('a network failure that keeps failing gives up after three tries with a readable message', async () => {
  const { fetch, calls } = linearFetch({}, ['fetch failed', 'fetch failed', 'fetch failed']);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /Linear could not be reached: fetch failed/);
  assert.equal(calls.length, 3);
});

test('a 5xx is retried, and the read succeeds on a later try', async () => {
  const { fetch, calls } = linearFetch({ viewer, cycles: [cycle], issues: [] }, [reply(502, {}), reply(503, {})]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes.length, 0);
  assert.equal(calls.length, 4);
});

test('a 4xx other than auth or rate limit is not retried', async () => {
  const { fetch, calls } = linearFetch({}, [reply(400, {})]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /Linear answered 400/);
  assert.equal(calls.length, 1);
});

test('no key throws before any request is sent', async () => {
  const { fetch, calls } = linearFetch({});
  await assert.rejects(fetchLinear({ apiKey: '', fetch }), /No Linear API key/);
  assert.equal(calls.length, 0);
});

test('the key appears in no error message, even when Linear or the network echoes it', async () => {
  const leaky = `request with ${KEY} failed`;
  const echoed = reply(200, { data: null, errors: [{ message: `key ${KEY} is wrong` }] });

  const network = linearFetch({}, [leaky, leaky, leaky]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch: network.fetch }), assertNoKey);

  const body = linearFetch({}, [echoed]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch: body.fetch }), assertNoKey);
});

test('the key appears in no snapshot', async () => {
  const { fetch } = linearFetch({ viewer, cycles: [cycle], issues: [issue(1)] });
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.ok(!JSON.stringify(snapshot).includes(KEY));
});
