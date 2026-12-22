import { test } from 'node:test';
import assert from 'node:assert/strict';
import { URL, fileURLToPath } from 'node:url';
import { loadLinear } from '../src/sources/linear-api.js';
import { readLinear } from '../src/sources/linear.js';

const KEY = 'key-not-real-0000';
const fixturePath = fileURLToPath(new URL('./fixtures/linear.json', import.meta.url));
// A path that does not exist, so a read of it fails with "not found".
const missingPath = fileURLToPath(new URL('./fixtures/no-such-file.json', import.meta.url));

// A fetch that answers every call with a Linear answer that has no active cycle.
function noCycleFetch() {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const body = { data: { viewer: { id: 'usr_me' }, cycles: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } } };
    return { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  };
  return { fetch, calls };
}

test('with a key, Linear is read live, and the saved file is not read', async () => {
  const { fetch, calls } = noCycleFetch();
  await assert.rejects(loadLinear({ apiKey: KEY, staticPath: missingPath, fetch }), (err) => err.code === 'no-active-cycle');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.headers.Authorization, KEY);
});

test('with no key, the saved file is read and Linear is not called', async () => {
  for (const apiKey of [undefined, '', '   ']) {
    const { fetch, calls } = noCycleFetch();
    const snapshot = await loadLinear({ apiKey, staticPath: fixturePath, fetch });
    assert.deepEqual(snapshot, await readLinear({ path: fixturePath }));
    assert.equal(calls.length, 0);
  }
});

test('a failed live read is thrown, and the saved file is never used in its place', async () => {
  const fetch = async () => ({ status: 400, ok: false, headers: { get: () => null }, text: async () => '{}' });
  await assert.rejects(loadLinear({ apiKey: KEY, staticPath: fixturePath, fetch }), /Linear answered 400/);
});
