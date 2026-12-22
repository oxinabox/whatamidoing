#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import console from 'node:console';
import process from 'node:process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { createGithubClient } from '../src/sources/github-client.js';
import { fetchGithub } from '../src/sources/github.js';
import { loadLinear as loadLinearSnapshot } from '../src/sources/linear-api.js';
import { buildBoard } from '../src/model/board.js';
import { browserEnv } from '../src/browser.js';
import { createStore } from '../src/store.js';
import { startServer } from '../src/server.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const webDir = join(root, 'web');
const linearPath = join(root, 'data', 'linear.json');
const refreshMs = 5 * 60 * 1000;

async function githubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  try {
    const { stdout } = await promisify(execFile)('gh', ['auth', 'token']);
    if (stdout.trim()) return stdout.trim();
  } catch {
    // Fall through to the message below. gh's own error is not shown, so no token can leak.
  }
  throw new Error('No GitHub token. Set GITHUB_TOKEN, or run `gh auth login`.');
}

function openBrowser(url) {
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(opener, [url], { stdio: 'ignore', detached: true, env: browserEnv(process.env) });
  child.on('error', () => console.log(`Open ${url} in your browser.`));
  child.unref();
}

async function main() {
  const { values } = parseArgs({
    options: { port: { type: 'string', default: '8787' }, 'no-open': { type: 'boolean', default: false } },
  });
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`--port must be a number from 1 to 65535, not "${values.port}".`);
  }

  const envPath = join(root, '.env');
  if (existsSync(envPath)) process.loadEnvFile(envPath);

  const org = process.env.WHATAMIDOING_ORG;
  if (!org) throw new Error('Set WHATAMIDOING_ORG to the GitHub organisation to watch, in the environment or in .env.');

  const { graphql, rest } = createGithubClient({ token: await githubToken(), fetch: globalThis.fetch });
  const store = createStore({
    loadGithub: () => fetchGithub({ org, graphql, rest }),
    // The key comes from the environment or .env. Without one, the saved file is read, as before.
    loadLinear: () => loadLinearSnapshot({ apiKey: process.env.LINEAR_API_KEY, staticPath: linearPath }),
    build: buildBoard,
    intervalMs: refreshMs,
  });

  const server = await startServer({ port, store, webDir }).catch((error) => {
    if (error.code !== 'EADDRINUSE') throw error;
    throw new Error(`Port ${port} is already in use. Pass --port with another number.`);
  });
  try {
    console.log(`Loading the board for ${org}...`);
    await store.refresh().catch((error) => {
      throw new Error(`The first board could not be built (${error?.name ?? 'unknown error'}).`);
    });
    console.log(`Board at ${server.url}. It refreshes every 5 minutes. Press Ctrl+C to stop.`);
    if (!values['no-open']) openBrowser(server.url);
  } catch (error) {
    await server.close();
    throw error;
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
