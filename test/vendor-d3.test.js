import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { Buffer } from 'node:buffer';
import { startServer } from '../src/server.js';

test('serves the vendored d3 build at /vendor/d3.min.js, GET only', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'whatamievendoing-vendor-'));
  const webDir = join(base, 'web');
  await mkdir(webDir);
  const server = await startServer({ port: 0, store: { getBoard: () => null, refresh: async () => {} }, webDir });
  t.after(async () => {
    await server.close();
    await rm(base, { recursive: true, force: true });
  });

  const res = await globalThis.fetch(`${server.url}/vendor/d3.min.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/javascript/);
  const body = Buffer.from(await res.arrayBuffer());
  const file = await readFile(new URL('../node_modules/d3/dist/d3.min.js', import.meta.url));
  assert.ok(body.equals(file), 'the served bytes are the installed d3 build');

  const post = await globalThis.fetch(`${server.url}/vendor/d3.min.js`, { method: 'POST' });
  assert.equal(post.status, 405);
});
