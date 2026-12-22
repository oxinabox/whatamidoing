// Reads the active cycle and its tickets from Linear's GraphQL API. Sends queries only, never a mutation.
import { setTimeout as wait } from 'node:timers/promises';

const ENDPOINT = 'https://api.linear.app/graphql';
const RETRY_WAITS_MS = [100, 200];
const TIMEOUT_MS = 30_000;
const DESCRIPTION_CHARS = 240;

// Nested lists: how many each call asks for, and the fields of each node.
const NESTED = {
  labels: { first: 10, fields: 'name color' },
  inverseRelations: { first: 20, fields: 'type issue { id identifier title url state { name type } }' },
  attachments: { first: 10, fields: 'sourceType title url' },
};
// `after` is given only on the follow-up call for one issue's list.
const connection = (name, after = '') => `${name}(first: ${NESTED[name].first}${after}) { pageInfo { hasNextPage endCursor } nodes { ${NESTED[name].fields} } }`;

const CYCLE_QUERY = `query Cycle {
  viewer { id name }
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
const rateLimited = (retryAfter) => {
  const seconds = Number(retryAfter);
  return Object.assign(new Error('Linear is rate limiting this key. The next refresh will try again.'), {
    retryAfterSeconds: seconds > 0 ? seconds : null,
  });
};

const ticketRef = (i) => ({
  id: i.id,
  identifier: i.identifier,
  title: i.title,
  url: i.url,
  state: { name: i.state.name, type: i.state.type },
});

// Turns one issue as Linear sent it into the snapshot shape in docs/data-shapes.md.
const mapIssue = (n) => ({
  id: n.id,
  identifier: n.identifier,
  title: n.title,
  url: n.url,
  description: (n.description ?? '').slice(0, DESCRIPTION_CHARS),
  priority: n.priority,
  priorityLabel: n.priorityLabel,
  estimate: n.estimate ?? null,
  dueDate: n.dueDate ?? null,
  updatedAt: n.updatedAt,
  state: { name: n.state.name, type: n.state.type },
  assignee: n.assignee
    ? { id: n.assignee.id, name: n.assignee.name, displayName: n.assignee.displayName, avatarUrl: n.assignee.avatarUrl ?? null }
    : null,
  labels: { nodes: n.labels.nodes.map(({ name, color }) => ({ name, color })) },
  project: n.project ? { name: n.project.name } : null,
  inverseRelations: { nodes: n.inverseRelations.nodes.map(({ type, issue }) => ({ type, issue: ticketRef(issue) })) },
  attachments: { nodes: n.attachments.nodes.map(({ sourceType, title, url }) => ({ sourceType, title, url })) },
});

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null; // an HTML error page, for example
  }
};

export async function fetchLinear({ apiKey, fetch = globalThis.fetch }) {
  if (!apiKey) throw new Error('No Linear API key. Set LINEAR_API_KEY to a personal API key from Linear.');
  // Every error message passes through here, so the key never leaves in one.
  const scrub = (text) => String(text).replaceAll(apiKey, '[key]');

  // Retries network failures and 5xx answers. Other answers are final.
  async function send(query, variables) {
    for (let attempt = 0; ; attempt += 1) {
      const canRetry = attempt < RETRY_WAITS_MS.length;
      let res;
      let text;
      try {
        res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: apiKey },
          body: JSON.stringify({ query, variables }),
          signal: globalThis.AbortSignal.timeout(TIMEOUT_MS),
        });
        text = await res.text();
      } catch (err) {
        if (!canRetry) throw new Error(scrub(`Linear could not be reached: ${err.message}`));
        await wait(RETRY_WAITS_MS[attempt]);
        continue;
      }
      if (res.status >= 500 && canRetry) {
        await wait(RETRY_WAITS_MS[attempt]);
        continue;
      }
      return { res, body: parse(text) };
    }
  }

  async function graphql(query, variables = {}) {
    const { res, body } = await send(query, variables);
    if (res.status === 401 || res.status === 403) throw badKey();
    if (res.status === 429) throw rateLimited(res.headers.get('retry-after'));
    if (body?.errors?.length) {
      // Linear marks these in extensions, and sends some with status 200 or 400.
      const kinds = body.errors.map((e) => `${e.extensions?.code ?? ''} ${e.extensions?.type ?? ''}`).join(' ');
      if (/rate.?limit/i.test(kinds)) throw rateLimited(null);
      if (/auth/i.test(kinds)) throw badKey();
      throw new Error(scrub(`Linear error: ${body.errors.map((e) => e.message).join('; ')}`));
    }
    if (!res.ok) throw new Error(`Linear answered ${res.status}`);
    if (!body?.data) throw new Error('Linear answer had no data');
    return body.data;
  }

  // A nested list can hold more than its first page, so the rest is fetched for that one issue.
  async function allNested(issue) {
    for (const name of Object.keys(NESTED)) {
      const list = issue[name];
      while (list.pageInfo.hasNextPage) {
        const { issue: more } = await graphql(moreQuery(name), { id: issue.id, after: list.pageInfo.endCursor });
        const page = more?.[name];
        if (!page) throw new Error(`Linear did not return ${name} for ${issue.identifier}`);
        list.nodes.push(...page.nodes);
        list.pageInfo = page.pageInfo;
      }
    }
    return issue;
  }

  const { viewer, cycles } = await graphql(CYCLE_QUERY);
  const cycle = cycles.nodes[0];
  if (!cycle) throw Object.assign(new Error('Linear has no active cycle right now.'), { code: 'no-active-cycle' });

  const issues = [];
  let after = null;
  for (;;) {
    const { issues: page } = await graphql(ISSUES_QUERY, { after, cycleId: cycle.id });
    for (const issue of page.nodes) issues.push(await allNested(issue));
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }

  return {
    fetchedAt: new Date().toISOString(),
    source: 'linear-api',
    data: {
      viewer: { id: viewer.id, name: viewer.name },
      cycle: {
        id: cycle.id,
        name: cycle.name || `Cycle ${cycle.number}`,
        number: cycle.number,
        startsAt: cycle.startsAt,
        endsAt: cycle.endsAt,
      },
      issues: { nodes: issues.map(mapIssue) },
    },
  };
}
