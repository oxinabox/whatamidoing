// Calls GitHub's GraphQL and REST APIs with one token. Retries 5xx answers and network failures.
import { URL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const ORIGIN = 'https://api.github.com';
const RETRY_WAITS_MS = [100, 200, 400];
const TIMEOUT_MS = 30_000; // one request, its body included: a stalled GitHub ends as an error, not a hang

const nextLink = (link) => link?.match(/<([^>]+)>;\s*rel="next"/)?.[1] ?? null;
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null; // a 5xx HTML page, for example
  }
};

export function createGithubClient({ token, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
  // Every error message passes through here, so the token never leaves in one.
  const scrub = (text) => (token ? String(text).replaceAll(token, '[token]') : String(text));

  // The body is read inside the retry, so a connection that drops mid-body is a network failure too.
  async function send(url, init) {
    for (let attempt = 0; ; attempt += 1) {
      const canRetry = attempt < RETRY_WAITS_MS.length;
      let res;
      let text;
      try {
        res = await fetch(url, {
          ...init,
          signal: globalThis.AbortSignal.timeout(timeoutMs),
          headers: {
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2022-11-28',
            Authorization: `Bearer ${token}`,
          },
        });
        text = await res.text();
      } catch (err) {
        // The time limit is final: the wait has already been spent, so it is not retried.
        if (err.name === 'TimeoutError') throw new Error('GitHub did not answer in time.');
        if (!canRetry) throw new Error(scrub(`GitHub could not be reached: ${err.message}`));
        await wait(RETRY_WAITS_MS[attempt]);
        continue;
      }
      if (res.status >= 500 && canRetry) {
        await wait(RETRY_WAITS_MS[attempt]);
        continue;
      }
      return { res, text };
    }
  }

  async function call(url, init) {
    const { res, text } = await send(url, init);
    const body = parse(text);
    if (!res.ok) throw new Error(scrub(`GitHub answered ${res.status}${body?.message ? `: ${body.message}` : ''}`));
    return { body, res };
  }

  async function graphql(query, variables = {}) {
    const { body } = await call(`${ORIGIN}/graphql`, { method: 'POST', body: JSON.stringify({ query, variables }) });
    if (body?.errors?.length) throw new Error(scrub(`GitHub GraphQL error: ${body.errors.map((e) => e.message).join('; ')}`));
    if (!body?.data) throw new Error('GitHub GraphQL answer had no data');
    return body.data;
  }

  // `path` is relative to api.github.com. A next-page URL from a Link header is absolute, and must stay on that host.
  async function rest(path) {
    const url = new URL(path, ORIGIN);
    if (url.origin !== ORIGIN) throw new Error(`Refusing to send the token to another host: ${url.origin}`);
    const { body, res } = await call(url.href, { method: 'GET' });
    return { data: body, next: nextLink(res.headers.get('link')) };
  }

  return { graphql, rest };
}
