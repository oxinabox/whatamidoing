// Reads the active cycle and its tickets from Linear's GraphQL API. Sends queries only, never a mutation.
import { setTimeout as wait } from 'node:timers/promises';
import { checkShape, checkSnapshot, pageRule, pick, readLinear, schema } from './linear.js';

const ENDPOINT = 'https://api.linear.app/graphql';
const RETRY_WAITS_MS = [100, 200];
const TIMEOUT_MS = 30_000;
const DESCRIPTION_CHARS = 240;
// These statuses are final on their own, so their body is not read.
const BY_STATUS = new Set([401, 403, 429]);

// Nested lists: how many each call asks for, and the fields of each node.
const NESTED = {
  labels: { first: 10, fields: 'name color parent { name }' },
  inverseRelations: { first: 20, fields: 'type issue { id identifier title url state { name type } }' },
  attachments: { first: 10, fields: 'sourceType title url' },
};
// `after` is given only on the follow-up call for one issue's list.
const connection = (name, after = '') => `${name}(first: ${NESTED[name].first}${after}) { pageInfo { hasNextPage endCursor } nodes { ${NESTED[name].fields} } }`;

const CYCLE_QUERY = `query Cycle {
  viewer { id }
  cycles(first: 1, filter: { isActive: { eq: true } }) { nodes { id name number startsAt endsAt } }
}`;

// Only the tickets of the one cycle the snapshot names, so the page and its tickets always match.
const ISSUES_QUERY = `query Issues($after: String, $cycleId: ID!) {
  issues(first: 50, after: $after, filter: { cycle: { id: { eq: $cycleId } } }) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id identifier title url description priority priorityLabel estimate dueDate updatedAt
      state { name type } assignee { id name displayName avatarUrl } project { name }
      ${connection('labels')} ${connection('inverseRelations')} ${connection('attachments')}
    }
  }
}`;

const moreQuery = (name) => `query More($id: String!, $after: String) {
  issue(id: $id) { ${connection(name, ', after: $after')} }
}`;

const badKey = () => new Error("Linear did not accept the API key. Check LINEAR_API_KEY, or make a personal API key in Linear's account settings.");
const NO_HEADER_WAIT_S = 300; // five minutes, the board's refresh time
// Retry-After is seconds or an HTTP date. A date already past means no wait; anything unreadable waits five minutes.
const waitSeconds = (header, now) => {
  const text = String(header ?? '').trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
  const at = Date.parse(text);
  if (Number.isNaN(at)) return NO_HEADER_WAIT_S;
  return Math.max(0, (at - now()) / 1000);
};
const rateLimited = (retryAfter, now) => Object.assign(new Error('Linear is rate limiting this key. The next refresh will try again.'), {
  code: 'rate-limited',
  retryAfterSeconds: waitSeconds(retryAfter, now),
});

// Decodes the JSON first, so a key spelled with JSON escapes is found, then removes the key from every
// value, property name and text. A body that is not JSON gives null, as it always has.
const parse = (text, key) => {
  try {
    return JSON.parse(JSON.stringify(JSON.parse(text)).replaceAll(key, '[key]'));
  } catch {
    return null; // an HTML error page, for example
  }
};

// Reads every page of one connection. `load(after)` fetches the page after a cursor. A missing or
// repeated cursor stops the read with an error, so a bad answer cannot make it loop.
async function readAll(page, load, label) {
  const nodes = [];
  const cursors = new Set();
  for (;;) {
    checkShape('Linear answer', page, pageRule, label);
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return nodes;
    const { endCursor } = page.pageInfo;
    if (!endCursor) throw new Error(`Linear says there is another page of ${label} but gives no cursor`);
    if (cursors.has(endCursor)) throw new Error(`Linear repeats a cursor for ${label}, so the read is stopped`);
    cursors.add(endCursor);
    page = await load(endCursor);
  }
}

// Turns the answer's cycle into the one the docs describe. A null name becomes "Cycle N".
const named = (c) => (c !== null && typeof c === 'object' ? { ...c, name: c.name || `Cycle ${c.number}` } : c);
// Cuts the description to the snapshot's length. A null one becomes ''.
const issueOut = (n) => ({
  ...n,
  description: n.description === null ? '' : n.description?.slice?.(0, DESCRIPTION_CHARS),
});

// The one way an error leaves fetchLinear. The key is removed from the message, and no `cause` is
// kept, since a cause can carry the key too. The code and Retry-After survive.
const cleanError = (err, key) => {
  const out = new Error(String(err.message).replaceAll(key, '[key]'));
  if (err.code) out.code = err.code;
  if (err.retryAfterSeconds !== undefined) out.retryAfterSeconds = err.retryAfterSeconds;
  return out;
};

async function readSnapshot(apiKey, fetch, now) {
  // Retries network failures and 5xx answers. Other answers are final.
  async function send(query, variables) {
    for (let attempt = 0; ; attempt += 1) {
      const canRetry = attempt < RETRY_WAITS_MS.length;
      let res;
      let text = '';
      try {
        res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: apiKey },
          body: JSON.stringify({ query, variables }),
          signal: globalThis.AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!BY_STATUS.has(res.status)) text = await res.text();
      } catch (err) {
        if (!canRetry) throw new Error(`Linear could not be reached: ${err.message}`);
        await wait(RETRY_WAITS_MS[attempt]);
        continue;
      }
      if (res.status >= 500 && canRetry) {
        await wait(RETRY_WAITS_MS[attempt]);
        continue;
      }
      return { res, body: parse(text, apiKey) };
    }
  }

  async function graphql(query, variables = {}) {
    const { res, body } = await send(query, variables);
    if (res.status === 401 || res.status === 403) throw badKey();
    if (res.status === 429) throw rateLimited(res.headers.get('retry-after'), now);
    if (body?.errors?.length) {
      // Linear marks these in extensions, and sends some with status 200 or 400.
      const kinds = body.errors.map((e) => `${e.extensions?.code ?? ''} ${e.extensions?.type ?? ''}`).join(' ');
      if (/rate.?limit/i.test(kinds)) throw rateLimited(res.headers.get('retry-after'), now);
      if (/auth/i.test(kinds)) throw badKey();
      throw new Error(`Linear error: ${body.errors.map((e) => e.message).join('; ')}`);
    }
    if (!res.ok) throw new Error(`Linear answered ${res.status}`);
    if (!body?.data) throw new Error('Linear answer had no data');
    return body.data;
  }

  // A nested list can hold more than its first page, so the rest is read for that one issue.
  async function allNested(issue) {
    for (const name of Object.keys(NESTED)) {
      const load = (after) => graphql(moreQuery(name), { id: issue.id, after }).then((d) => d.issue?.[name]);
      issue[name] = { nodes: await readAll(issue[name], load, `${issue.identifier} ${name}`) };
    }
  }

  const { viewer, cycles } = await graphql(CYCLE_QUERY);
  // A null node is a malformed answer, not an empty list, so only an empty list means no cycle.
  if (Array.isArray(cycles?.nodes) && cycles.nodes.length === 0) {
    throw Object.assign(new Error('Linear has no active cycle right now.'), { code: 'no-active-cycle' });
  }
  const cycle = named(cycles?.nodes?.[0]);
  checkShape('Linear answer', cycle, schema.data.cycle, 'the cycle');

  const loadIssues = (after) => graphql(ISSUES_QUERY, { after, cycleId: cycle.id }).then((d) => d.issues);
  const issues = await readAll(await loadIssues(null), loadIssues, 'the issues');
  for (const issue of issues) await allNested(issue);

  const snapshot = pick({
    fetchedAt: new Date(now()).toISOString(),
    source: 'linear-api',
    data: { viewer: { id: viewer?.id, name: 'Me' }, cycle, issues: { nodes: issues.map(issueOut) } },
  }, schema);
  checkSnapshot('Linear answer', snapshot);
  return snapshot;
}

export async function fetchLinear({ apiKey, fetch = globalThis.fetch, now = Date.now }) {
  if (!apiKey) throw new Error('No Linear API key. Set LINEAR_API_KEY to a personal API key from Linear.');
  try {
    return await readSnapshot(apiKey, fetch, now);
  } catch (err) {
    throw cleanError(err, apiKey);
  }
}

// The loader for one run. With a key it reads Linear live, without one it reads the saved file. A live failure
// is thrown and never replaced by the file, so the store keeps its last good data and shows the error.
// No active cycle is not a failure: it resolves to a snapshot with a notice and no data, dated when Linear answered.
// After a rate limit it does not ask Linear again until Retry-After has passed (five minutes when Linear sends none).
export function createLinearLoader({ apiKey, staticPath, fetch = globalThis.fetch, now = Date.now }) {
  const key = apiKey?.trim();
  let retryAt = 0;
  return async function loadLinear() {
    if (!key) return readLinear({ path: staticPath });
    if (now() < retryAt) {
      throw new Error(`Linear is rate limiting this key. Not asking again before ${new Date(retryAt).toISOString()}.`);
    }
    try {
      return await fetchLinear({ apiKey: key, fetch, now });
    } catch (err) {
      if (err.code === 'no-active-cycle') return { fetchedAt: new Date(now()).toISOString(), source: 'linear-api', notice: err.message };
      if (err.code === 'rate-limited') retryAt = now() + err.retryAfterSeconds * 1000;
      throw err;
    }
  };
}
