import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../src/server.js';

const board = { builtAt: '2026-12-22T10:00:00Z', groups: [], nodes: [], links: [] };

// Sends a request with the exact path and headers given, so no client normalises them.
function request(port, { method = 'GET', path = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        agent: false,
        headers: { Host: `127.0.0.1:${port}`, ...headers },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function setup(t, { current = board, store: givenStore } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'whatamievendoing-server-'));
  const webDir = join(base, 'web');
  await mkdir(webDir);
  await writeFile(join(webDir, 'index.html'), '<!doctype html><title>board</title>');
  await writeFile(join(webDir, 'app.js'), 'console.log("board");');
  await writeFile(join(base, 'secret.txt'), 'outside-the-web-folder');

  const calls = { refresh: 0 };
  const store = givenStore ?? {
    getBoard: () => current,
    refresh: async () => {
      calls.refresh += 1;
    },
  };
  const server = await startServer({ port: 0, store, webDir });
  t.after(async () => {
    await server.close();
    await rm(base, { recursive: true, force: true });
  });
  return { server, port: server.port, calls, webDir, base };
}

test('binds to 127.0.0.1 only, not to 0.0.0.0 or the IPv6 loopback', async (t) => {
  const { server, port } = await setup(t);
  assert.equal(server.address, '127.0.0.1');
  await assert.rejects(
    new Promise((resolve, reject) => {
      const sock = net.connect({ host: '::1', port }, () => {
        sock.destroy();
        resolve('connected');
      });
      sock.on('error', reject);
    }),
  );
});

test('GET /api/board returns the board as JSON', async (t) => {
  const { port } = await setup(t);
  const res = await request(port, { path: '/api/board' });
  assert.equal(res.status, 200);
  assert.match(res.type, /^application\/json/);
  assert.deepEqual(JSON.parse(res.body), board);
});

test('GET /api/board is 503 before the first board exists', async (t) => {
  const { port } = await setup(t, { current: null });
  const res = await request(port, { path: '/api/board' });
  assert.equal(res.status, 503);
});

test('GET / serves index.html and other files with their own types', async (t) => {
  const { port } = await setup(t);
  const page = await request(port, { path: '/' });
  assert.equal(page.status, 200);
  assert.match(page.type, /^text\/html/);
  assert.match(page.body, /<title>board<\/title>/);

  const script = await request(port, { path: '/app.js' });
  assert.equal(script.status, 200);
  assert.match(script.type, /^text\/javascript/);
  assert.equal(script.body, 'console.log("board");');
});

test('a missing file is 404', async (t) => {
  const { port } = await setup(t);
  const res = await request(port, { path: '/nope.css' });
  assert.equal(res.status, 404);
});

test('never serves a path outside webDir, even when it is encoded or dotted', async (t) => {
  const { port } = await setup(t);
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '//../secret.txt', '/%2e%2e%2fsecret.txt']) {
    const res = await request(port, { path });
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(res.body, /outside-the-web-folder/, path);
  }
});

test('never serves a symlink that points outside webDir', async (t) => {
  const { port, webDir, base } = await setup(t);
  await symlink(join(base, 'secret.txt'), join(webDir, 'link.txt'));
  const res = await request(port, { path: '/link.txt' });
  assert.equal(res.status, 404);
  assert.doesNotMatch(res.body, /outside-the-web-folder/);
});

test('refuses a Host header that is not localhost or 127.0.0.1 with this port', async (t) => {
  const { port } = await setup(t);
  for (const host of [`evil.example:${port}`, 'localhost', `localhost:${port + 1}`, `127.0.0.1`, `rebind.test:${port}`]) {
    const res = await request(port, { path: '/api/board', headers: { Host: host } });
    assert.equal(res.status, 403, host);
  }
  for (const host of [`localhost:${port}`, `127.0.0.1:${port}`]) {
    const res = await request(port, { path: '/api/board', headers: { Host: host } });
    assert.equal(res.status, 200, host);
  }
});

test('POST /api/refresh refreshes and returns the board', async (t) => {
  const { port, calls } = await setup(t);
  const res = await request(port, { method: 'POST', path: '/api/refresh' });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), board);
  assert.equal(calls.refresh, 1);
});

test('POST /api/refresh from another Origin is refused and does not refresh', async (t) => {
  const { port, calls } = await setup(t);
  for (const origin of ['http://evil.example', 'null', `http://evil.example:${port}`]) {
    const res = await request(port, { method: 'POST', path: '/api/refresh', headers: { Origin: origin } });
    assert.equal(res.status, 403, origin);
  }
  assert.equal(calls.refresh, 0);
});

test('POST /api/refresh is allowed only when Origin is the Host it was sent to', async (t) => {
  const { port, calls } = await setup(t);
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
    const res = await request(port, { method: 'POST', path: '/api/refresh', headers: { Host: host, Origin: `http://${host}` } });
    assert.equal(res.status, 200, host);
  }
  const otherName = await request(port, {
    method: 'POST',
    path: '/api/refresh',
    headers: { Host: `127.0.0.1:${port}`, Origin: `http://localhost:${port}` },
  });
  assert.equal(otherName.status, 403);
  assert.equal(calls.refresh, 2);
});

test('POST /api/refresh is 500 with no private data when the build fails, and GET keeps the old board', async (t) => {
  const store = {
    getBoard: () => board,
    refresh: async () => {
      throw new TypeError('private-token-xyz');
    },
  };
  const { port } = await setup(t, { store });
  const post = await request(port, { method: 'POST', path: '/api/refresh' });
  assert.equal(post.status, 500);
  assert.deepEqual(JSON.parse(post.body), { error: 'The board could not be built.' });
  const get = await request(port, { path: '/api/board' });
  assert.equal(get.status, 200);
  assert.deepEqual(JSON.parse(get.body), board);
});

test('POST /api/refresh answers with the board the refresh built, not the one before', async (t) => {
  const fresh = { builtAt: '2026-12-22T10:05:00Z', groups: [], nodes: [], links: [] };
  let current = board;
  const store = {
    getBoard: () => current,
    refresh: async () => {
      await sleep(30);
      current = fresh;
    },
  };
  const { port } = await setup(t, { store });
  const res = await request(port, { method: 'POST', path: '/api/refresh' });
  assert.deepEqual(JSON.parse(res.body), fresh);
});

test('other method and path combinations are 405', async (t) => {
  const { port } = await setup(t);
  assert.equal((await request(port, { path: '/api/refresh' })).status, 405);
  assert.equal((await request(port, { method: 'POST', path: '/api/board' })).status, 405);
  assert.equal((await request(port, { method: 'POST', path: '/' })).status, 405);
});

test('startServer rejects when the port is already taken', async (t) => {
  const { port, webDir } = await setup(t);
  await assert.rejects(startServer({ port, store: { getBoard: () => null, refresh: async () => null }, webDir }), {
    code: 'EADDRINUSE',
  });
});
