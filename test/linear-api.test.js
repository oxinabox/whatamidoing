import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchLinear } from '../src/sources/linear-api.js';
import { checkShape } from '../src/sources/linear.js';

const KEY = 'key-not-real-0000';

const reply = (status, body, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => JSON.stringify(body),
});
const data = (d) => reply(200, { data: d });
// The key written with a JSON escape in the response text: "\u006b" is "k". JSON decodes it back to the key.
const ESCAPED_KEY = KEY.replace('k', '\\u006b');
// Response text, by hand, with the key spelled with that escape.
const escapedText = (obj) => JSON.stringify(obj).replaceAll(KEY, ESCAPED_KEY);
const textReply = (status, text, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => text,
});
// A response whose body cannot be read, as when the connection drops while it is read.
const unreadable = (status, headers = {}) => ({
  status,
  ok: status >= 200 && status < 300,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
  text: async () => { throw new TypeError('terminated'); },
});

// Scripted answers: each request gets the next one, and a string is a network failure.
// Every request is kept, so a test can check what was asked.
function scripted(answers) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = answers.shift();
    if (next === undefined) throw new TypeError('the test has no scripted answer left');
    if (typeof next === 'string') throw new TypeError(next);
    return next;
  };
  return { fetch, calls };
}

// A connection as Linear answers it. `more` is the cursor for the next page, or null for the last page.
const conn = (nodes, more = null) => ({ nodes, pageInfo: { hasNextPage: more !== null, endCursor: more } });
const cycle = { id: 'cyc_42', name: 'Cycle 42', number: 42, startsAt: '2026-12-14T00:00:00.000Z', endsAt: '2026-12-28T00:00:00.000Z' };
const cyclesAnswer = (nodes = [cycle]) => data({ viewer: { id: 'usr_me', name: 'Alex Example' }, cycles: conn(nodes) });
const issuesAnswer = (nodes, more = null) => data({ issues: conn(nodes, more) });
const moreAnswer = (name, nodes, more = null) => data({ issue: { [name]: conn(nodes, more) } });

const issueNode = (n, over = {}) => ({
  id: `lin_${n}`,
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
  labels: conn([{ name: 'backend', color: '#4ea7fc' }]),
  inverseRelations: conn([]),
  attachments: conn([]),
  ...over,
});
const blocker = (n) => ({
  type: 'blocks',
  issue: { id: `lin_${n}`, identifier: `ROCK-${n}`, title: `Blocker ${n}`, url: `https://linear.app/acme/issue/ROCK-${n}`, state: { name: 'Backlog', type: 'backlog' } },
});
const pr = { sourceType: 'github', title: 'acme/rocket#101', url: 'https://github.com/acme/rocket/pull/101' };

// The text inside the braces that follow `start`, which must end with an opening brace.
function block(text, start) {
  const at = text.indexOf(start);
  assert.notEqual(at, -1, `the query lacks "${start}"`);
  let depth = 0;
  for (let i = at + start.length - 1; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(at + start.length, i);
    }
  }
  throw new Error(`the query never closes "${start}"`);
}

// The names selected directly in a block, leaving out those inside nested braces.
function own(text) {
  let depth = 0;
  let out = '';
  for (const ch of text) {
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    else if (depth === 0) out += ch;
  }
  return new Set(out.match(/\w+/g) ?? []);
}

const expectFields = (names, wanted, where) => {
  for (const name of wanted) assert.ok(names.has(name), `${where} lacks ${name}`);
};

// Returns true so it can be a rejects check. Fails if the key is in the error's message.
function assertNoKey(err) {
  assert.ok(err instanceof Error);
  assert.ok(!err.message.includes(KEY), err.message);
  return true;
}

test('one page becomes the snapshot the reader accepts, with the docs shape', async () => {
  const { fetch, calls } = scripted([
    cyclesAnswer(),
    issuesAnswer([
      issueNode(101, { inverseRelations: conn([blocker(130)]), attachments: conn([pr]) }),
      issueNode(102, { assignee: null, project: null, estimate: null, dueDate: '2026-12-24', description: null }),
    ]),
  ]);

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  checkShape('snapshot', snapshot);
  assert.equal(snapshot.source, 'linear-api');
  assert.deepEqual(snapshot.data.viewer, { id: 'usr_me', name: 'Me' });
  assert.deepEqual(snapshot.data.cycle, cycle);
  assert.deepEqual(Object.keys(snapshot.data.issues), ['nodes']);
  const [first, second] = snapshot.data.issues.nodes;
  assert.deepEqual(first.inverseRelations.nodes, [blocker(130)]);
  assert.deepEqual(first.attachments.nodes, [pr]);
  assert.equal(second.assignee, null);
  assert.equal(second.project, null);
  assert.equal(second.description, '');
  for (const call of calls) {
    assert.equal(call.init.headers.Authorization, KEY);
    assert.match(call.body.query, /^query /);
    assert.doesNotMatch(call.body.query, /mutation/);
  }
});

test('the cycle is asked for as the active one, and the tickets are asked for that cycle only', async () => {
  const { fetch, calls } = scripted([cyclesAnswer(), issuesAnswer([])]);

  await fetchLinear({ apiKey: KEY, fetch });

  assert.match(calls[0].body.query, /cycles\(first: 1, filter: \{ isActive: \{ eq: true \} \}\)/);
  const query = calls[1].body.query;
  assert.match(query, /issues\(first: 50, after: \$after, filter: \{ cycle: \{ id: \{ eq: \$cycleId \} \} \}\)/);
  assert.deepEqual(calls[1].body.variables, { after: null, cycleId: 'cyc_42' });
  // The issues list and its three nested lists each ask for pageInfo with its cursor.
  assert.equal(query.match(/pageInfo \{ hasNextPage endCursor \}/g)?.length, 4);
});

test('each selection asks for the fields the snapshot needs, inside the selection that holds them', async () => {
  const { fetch, calls } = scripted([cyclesAnswer(), issuesAnswer([])]);
  await fetchLinear({ apiKey: KEY, fetch });
  const query = calls[1].body.query;
  const node = block(query, 'nodes {');
  expectFields(own(node), ['id', 'identifier', 'title', 'url', 'description', 'priority', 'priorityLabel', 'estimate', 'dueDate',
    'updatedAt', 'state', 'assignee', 'project', 'labels', 'inverseRelations', 'attachments'], 'an issue');
  expectFields(own(block(node, 'state {')), ['name', 'type'], 'an issue state');
  expectFields(own(block(node, 'assignee {')), ['id', 'name', 'displayName', 'avatarUrl'], 'an assignee');
  expectFields(own(block(node, 'project {')), ['name'], 'a project');
  const labels = block(node, 'labels(first: 10) {');
  expectFields(own(block(labels, 'pageInfo {')), ['hasNextPage', 'endCursor'], 'the labels pageInfo');
  expectFields(own(block(labels, 'nodes {')), ['name', 'color', 'parent'], 'a label');
  expectFields(own(block(block(labels, 'nodes {'), 'parent {')), ['name'], 'a label group');
  const relations = block(node, 'inverseRelations(first: 20) {');
  expectFields(own(block(relations, 'pageInfo {')), ['hasNextPage', 'endCursor'], 'the inverse relations pageInfo');
  const blocker = block(relations, 'nodes {');
  expectFields(own(blocker), ['type', 'issue'], 'a blocker');
  const blockerTicket = block(blocker, 'issue {');
  expectFields(own(blockerTicket), ['id', 'identifier', 'title', 'url', 'state'], 'a blocker ticket');
  expectFields(own(block(blockerTicket, 'state {')), ['name', 'type'], 'a blocker state');
  const attachments = block(node, 'attachments(first: 10) {');
  expectFields(own(block(attachments, 'pageInfo {')), ['hasNextPage', 'endCursor'], 'the attachments pageInfo');
  expectFields(own(block(attachments, 'nodes {')), ['sourceType', 'title', 'url'], 'an attachment');
  expectFields(own(block(query, 'pageInfo {')), ['hasNextPage', 'endCursor'], 'the issues pageInfo');
});

test('the tickets are asked for whichever cycle the answer names', async () => {
  const other = { ...cycle, id: 'cyc_77', name: 'Cycle 77', number: 77 };
  const { fetch, calls } = scripted([cyclesAnswer([other]), issuesAnswer([])]);
  await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(calls[1].body.variables.cycleId, 'cyc_77');
});

test('with two active cycles, the tickets are asked for the first cycle only', async () => {
  const other = { ...cycle, id: 'cyc_43', name: 'Cycle 43', number: 43 };
  const { fetch, calls } = scripted([cyclesAnswer([cycle, other]), issuesAnswer([issueNode(1)])]);

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  assert.equal(snapshot.data.cycle.id, 'cyc_42');
  assert.equal(calls[1].body.variables.cycleId, 'cyc_42');
  assert.match(calls[1].body.query, /cycle: \{ id: \{ eq: \$cycleId \} \}/);
});

test('two pages of issues are read to the end, the second asked with the first cursor', async () => {
  const first = Array.from({ length: 50 }, (_, i) => issueNode(i + 1));
  const second = Array.from({ length: 10 }, (_, i) => issueNode(i + 51));
  const { fetch, calls } = scripted([cyclesAnswer(), issuesAnswer(first, 'c50'), issuesAnswer(second)]);

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  assert.equal(snapshot.data.issues.nodes.length, 60);
  assert.equal(snapshot.data.issues.nodes[59].identifier, 'ROCK-60');
  assert.equal(calls[2].body.variables.after, 'c50');
  assert.match(calls[2].body.query, /after: \$after/);
});

test('a nested list with more than its first page is read in full, each page asked with its cursor', async () => {
  // Every other label is in the Triage group, so both pages carry a group and one without.
  const labels = Array.from({ length: 25 }, (_, i) => ({ name: `label-${i}`, color: '#000000', parent: i % 2 ? { name: 'Triage' } : null }));
  const attachments = Array.from({ length: 12 }, (_, i) => ({ sourceType: 'github', title: `acme/rocket#${i}`, url: `https://github.com/acme/rocket/pull/${i}` }));
  const { fetch, calls } = scripted([
    cyclesAnswer(),
    issuesAnswer([issueNode(1, { labels: conn(labels.slice(0, 10), 'l10'), attachments: conn(attachments.slice(0, 10), 'a10') })]),
    moreAnswer('labels', labels.slice(10, 20), 'l20'),
    moreAnswer('labels', labels.slice(20)),
    moreAnswer('attachments', attachments.slice(10)),
  ]);

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  const [node] = snapshot.data.issues.nodes;
  assert.deepEqual(node.labels.nodes, labels);
  assert.deepEqual(node.attachments.nodes, attachments);
  assert.deepEqual(calls.slice(2).map((c) => c.body.variables.after), ['l10', 'l20', 'a10']);
  assert.match(calls[2].body.query, /labels\(first: 10, after: \$after\)/);
  assert.match(calls[2].body.query, /nodes \{ name color parent \{ name \} \}/);
  assert.equal(calls[2].body.variables.id, 'lin_1');
});

test('a label keeps the name of its group, and a label with no group keeps null', async () => {
  const labels = conn([
    { name: '1. needs-more-info', color: '#aaaaaa', parent: { name: 'Triage' } },
    { name: 'backend', color: '#4ea7fc', parent: null },
  ]);
  const { fetch } = scripted([cyclesAnswer(), issuesAnswer([issueNode(1, { labels })])]);

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  assert.deepEqual(snapshot.data.issues.nodes[0].labels.nodes, [
    { name: '1. needs-more-info', color: '#aaaaaa', parent: { name: 'Triage' } },
    { name: 'backend', color: '#4ea7fc', parent: null },
  ]);
});

test('more than 20 blockers are read in full, and the last one is kept', async () => {
  const first = Array.from({ length: 20 }, (_, i) => blocker(i + 1));
  const { fetch, calls } = scripted([
    cyclesAnswer(),
    issuesAnswer([issueNode(100, { inverseRelations: conn(first, 'r20') })]),
    moreAnswer('inverseRelations', [blocker(21)]),
  ]);

  const snapshot = await fetchLinear({ apiKey: KEY, fetch });

  const blockers = snapshot.data.issues.nodes[0].inverseRelations.nodes;
  assert.equal(blockers.length, 21);
  assert.equal(blockers[20].issue.identifier, 'ROCK-21');
  assert.equal(calls[2].body.variables.after, 'r20');
  assert.match(calls[2].body.query, /inverseRelations\(first: 20, after: \$after\)/);
});

test('a description longer than 240 characters is cut to 240', async () => {
  const { fetch } = scripted([cyclesAnswer(), issuesAnswer([issueNode(1, { description: 'x'.repeat(300) })])]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes[0].description.length, 240);
});

test('no active cycle throws a readable error with a code the caller can read', async () => {
  const { fetch } = scripted([cyclesAnswer([])]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => err.code === 'no-active-cycle'
    && /no active cycle/.test(err.message));
});

test('a null cycle node is a malformed answer, not a missing cycle', async () => {
  const { fetch } = scripted([cyclesAnswer([null])]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => err.code === undefined
    && /wrong shape: the cycle/.test(err.message));
});

test('a page without hasNextPage is malformed, not the last page', async () => {
  const { fetch } = scripted([cyclesAnswer(), data({ issues: { nodes: [issueNode(1)], pageInfo: {} } })]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /hasNextPage/);
});

test('a next page with no cursor stops the read', async () => {
  const { fetch, calls } = scripted([cyclesAnswer(), data({ issues: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } })]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /gives no cursor/);
  assert.equal(calls.length, 2);
});

test('a cursor that comes back stops the read, so the same page is not asked for again', async () => {
  const { fetch, calls } = scripted([cyclesAnswer(), issuesAnswer([issueNode(1)], 'c1'), issuesAnswer([issueNode(2)], 'c1')]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /repeats a cursor/);
  assert.equal(calls.length, 3);
});

test('a rejected key says so, and is not retried', async () => {
  for (const status of [401, 403]) {
    const { fetch, calls } = scripted([reply(status, { errors: [{ message: 'Authentication failed' }] })]);
    await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /did not accept the API key/);
    assert.equal(calls.length, 1);
  }
});

test('a 429 is decided by its status, so an unreadable body still gives Retry-After, with no retry', async () => {
  const { fetch, calls } = scripted([unreadable(429, { 'retry-after': '120' })]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => /rate limiting/.test(err.message)
    && err.retryAfterSeconds === 120);
  assert.equal(calls.length, 1);
});

test('a RATELIMITED answer keeps Retry-After, on status 200 and on 400', async () => {
  const body = { data: null, errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] };
  for (const status of [200, 400]) {
    const { fetch } = scripted([reply(status, body, { 'retry-after': '90' })]);
    await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => /rate limiting/.test(err.message)
      && err.retryAfterSeconds === 90);
  }
});

test('errors in the body fail the read even when some data came back', async () => {
  const partial = { data: { viewer: { id: 'usr_me' }, cycles: conn([cycle]) }, errors: [{ message: 'Issue query failed' }] };
  const { fetch } = scripted([reply(200, partial)]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /Issue query failed/);
});

test('a network failure is retried, and the read succeeds on a later try', async () => {
  const { fetch, calls } = scripted(['fetch failed', 'fetch failed', cyclesAnswer(), issuesAnswer([issueNode(1)])]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes.length, 1);
  assert.equal(calls.length, 4);
});

test('a network failure that keeps failing gives up after three tries, with a readable message', async () => {
  const { fetch, calls } = scripted(['fetch failed', 'fetch failed', 'fetch failed']);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /Linear could not be reached: fetch failed/);
  assert.equal(calls.length, 3);
});

test('a 5xx is retried, and the read succeeds on a later try', async () => {
  const { fetch, calls } = scripted([reply(502, {}), reply(503, {}), cyclesAnswer(), issuesAnswer([])]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes.length, 0);
  assert.equal(calls.length, 4);
});

test('a 4xx other than auth or rate limit is not retried', async () => {
  const { fetch, calls } = scripted([reply(400, {})]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /Linear answered 400/);
  assert.equal(calls.length, 1);
});

test('no key throws before any request is sent', async () => {
  const { fetch, calls } = scripted([]);
  await assert.rejects(fetchLinear({ apiKey: '', fetch }), /No Linear API key/);
  assert.equal(calls.length, 0);
});

test('the key echoed in a ticket title is removed from the snapshot', async () => {
  const { fetch } = scripted([cyclesAnswer(), issuesAnswer([issueNode(1, { title: `Ticket ${KEY}` })])]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes[0].title, 'Ticket [key]');
  assert.ok(!JSON.stringify(snapshot).includes(KEY));
});

test('a key that crosses the 240-character cut is removed before the text is cut', async () => {
  // The key starts at 230 and runs past 240, so an unredacted cut would leave part of it.
  const description = `${'x'.repeat(230)}${KEY}`;
  const { fetch } = scripted([cyclesAnswer(), issuesAnswer([issueNode(1, { description })])]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes[0].description, `${'x'.repeat(230)}[key]`);
  assert.ok(!JSON.stringify(snapshot).includes(KEY));
});

test('a key used as a property name is removed, and relations, which we never ask for, are left out', async () => {
  const { fetch } = scripted([cyclesAnswer(), issuesAnswer([issueNode(1, { relations: { nodes: [{ [KEY]: true }] } })])]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.ok(!('relations' in snapshot.data.issues.nodes[0]));
  assert.ok(!JSON.stringify(snapshot).includes(KEY));
});

test('a key written with a JSON escape in a title is removed from the snapshot', async () => {
  const title = `Ticket ${KEY}`;
  const issues = escapedText({ data: { issues: conn([issueNode(1, { title })]) } });
  assert.ok(!issues.includes(KEY), 'the response text should spell the key with an escape');
  const { fetch } = scripted([cyclesAnswer(), textReply(200, issues)]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes[0].title, 'Ticket [key]');
  assert.ok(!JSON.stringify(snapshot).includes(KEY));
});

test('a key written with a JSON escape that crosses the 240-character cut is removed before the cut', async () => {
  const description = `${'x'.repeat(230)}${KEY}`;
  const issues = escapedText({ data: { issues: conn([issueNode(1, { description })]) } });
  const { fetch } = scripted([cyclesAnswer(), textReply(200, issues)]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.equal(snapshot.data.issues.nodes[0].description, `${'x'.repeat(230)}[key]`);
  assert.ok(!JSON.stringify(snapshot).includes(KEY));
});

test('a key written with a JSON escape used as a property name is removed', async () => {
  const issues = escapedText({ data: { issues: conn([issueNode(1, { relations: { nodes: [{ [KEY]: true }] } })]) } });
  const { fetch } = scripted([cyclesAnswer(), textReply(200, issues)]);
  const snapshot = await fetchLinear({ apiKey: KEY, fetch });
  assert.ok(!('relations' in snapshot.data.issues.nodes[0]));
  assert.ok(!JSON.stringify(snapshot).includes(KEY));
});

test('a body that is not JSON gives the same errors as before, and never the key', async () => {
  const { fetch } = scripted([textReply(400, `oops ${KEY}`)]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => assertNoKey(err)
    && /Linear answered 400/.test(err.message));
  const plain = scripted([textReply(200, `not json ${KEY}`)]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch: plain.fetch }), (err) => assertNoKey(err)
    && /Linear answer had no data/.test(err.message));
});

test('the key echoed in a nested-page error is removed from the message', async () => {
  const { fetch } = scripted([
    cyclesAnswer(),
    issuesAnswer([issueNode(1, { identifier: `ROCK-${KEY}`, attachments: conn([pr], 'a10') })]),
    data({ issue: null }),
  ]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => assertNoKey(err)
    && /attachments/.test(err.message));
});

test('no error in the chain carries the key, and no cause is kept', async () => {
  const fetch = async () => {
    throw Object.assign(new TypeError(`socket for ${KEY} dropped`), { cause: new Error(`peer ${KEY}`) });
  };
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), (err) => {
    for (let e = err; e; e = e.cause) assert.ok(!String(e.message).includes(KEY), e.message);
    assert.equal(err.cause, undefined);
    return true;
  });
});

test('a malformed ticket fails with the path to the field', async () => {
  const { fetch } = scripted([cyclesAnswer(), issuesAnswer([issueNode(1, { state: null })])]);
  await assert.rejects(fetchLinear({ apiKey: KEY, fetch }), /data\.issues\.nodes\[0\]\.state/);
});
