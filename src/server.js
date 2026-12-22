import { createServer } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { URL } from 'node:url';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// The page's one vendored library: d3, served from node_modules.
const d3Path = new URL('../node_modules/d3/dist/d3.min.js', import.meta.url);

// Private work data, so only this machine may ask: the Host and Origin checks
// stop other sites, and the realpath check stops files outside webDir.
export async function startServer({ port, store, webDir }) {
  const root = await realpath(webDir);

  const server = createServer((req, res) => {
    handle(req, res).catch(() => send(res, 500, 'text/plain; charset=utf-8', 'Server error'));
  });
  await new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolveListen);
  });

  const { address, port: bound } = server.address();
  const hosts = new Set([`localhost:${bound}`, `127.0.0.1:${bound}`]);

  async function handle(req, res) {
    if (!hosts.has(req.headers.host)) return send(res, 403, 'text/plain; charset=utf-8', 'Forbidden host');
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/api/board') {
      if (req.method !== 'GET') return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed');
      return json(res, store.getBoard());
    }
    if (pathname === '/api/refresh') {
      if (req.method !== 'POST') return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed');
      if (req.headers.origin !== undefined && req.headers.origin !== `http://${req.headers.host}`) {
        return send(res, 403, 'text/plain; charset=utf-8', 'Forbidden origin');
      }
      try {
        await store.refresh();
      } catch {
        // Fixed text only: the error can carry board data. GET keeps serving the last good board.
        return send(res, 500, 'application/json; charset=utf-8', JSON.stringify({ error: 'The board could not be built.' }));
      }
      return json(res, store.getBoard());
    }
    if (pathname === '/vendor/d3.min.js') {
      if (req.method !== 'GET') return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed');
      return send(res, 200, types['.js'], await readFile(d3Path));
    }
    if (req.method !== 'GET') return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed');
    return file(res, pathname);
  }

  async function file(res, pathname) {
    try {
      const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
      const real = await realpath(resolve(root, rel));
      if (!real.startsWith(root + sep)) throw new Error('outside webDir');
      const body = await readFile(real);
      return send(res, 200, types[extname(real)] ?? 'application/octet-stream', body);
    } catch {
      return send(res, 404, 'text/plain; charset=utf-8', 'Not found');
    }
  }

  return {
    address,
    port: bound,
    url: `http://127.0.0.1:${bound}`,
    close: () =>
      new Promise((resolveClose, reject) => {
        server.close((error) => (error ? reject(error) : resolveClose()));
        server.closeAllConnections();
      }),
  };
}

function json(res, board) {
  if (board === null) return send(res, 503, 'application/json; charset=utf-8', JSON.stringify({ error: 'board not ready' }));
  return send(res, 200, 'application/json; charset=utf-8', JSON.stringify(board));
}

function send(res, status, type, body) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}
