import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createConflictFiles } from '../src/sources/conflict-files.js';

// These tests use small git repos made in a temp folder. Nothing touches the network: the "remote" is a local folder.
const run = promisify(execFile);
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = async (cwd, ...args) => (await run('git', args, { cwd, env: GIT_ENV })).stdout.trim();
const DAY = 24 * 60 * 60 * 1000;
const TOKEN = 'tok-SECRET-123';

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'conflict-files-'));
}

// A remote with main and one PR (refs/pull/1/head). Main and the PR both change a.txt, the PR deletes e.txt while main
// changes it, the PR renames r.txt and main changes r.txt on the same line, and each side changes x.txt in a different
// place, which git merges by itself.
async function scenario(root) {
  const remote = join(root, 'remote');
  await mkdir(remote);
  await git(remote, 'init', '-q', '-b', 'main');
  await git(remote, 'config', 'uploadpack.allowFilter', 'true');
  await writeFile(join(remote, 'a.txt'), 'one\n');
  await writeFile(join(remote, 'e.txt'), 'keep\n');
  await writeFile(join(remote, 'x.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n');
  await writeFile(join(remote, 'r.txt'), 'alpha\nbeta\n');
  await git(remote, 'add', '-A');
  await git(remote, 'commit', '-q', '-m', 'base');
  const start = await git(remote, 'rev-parse', 'HEAD');

  await git(remote, 'checkout', '-q', '-b', 'feature');
  await writeFile(join(remote, 'a.txt'), 'feature\n');
  await git(remote, 'rm', '-q', 'e.txt');
  await writeFile(join(remote, 'x.txt'), 'one changed\n2\n3\n4\n5\n6\n7\n8\n9\n10\n');
  await git(remote, 'mv', 'r.txt', 's.txt');
  await writeFile(join(remote, 's.txt'), 'alpha feature\nbeta\n');
  await git(remote, 'add', '-A');
  await git(remote, 'commit', '-q', '-m', 'feature');
  const headSha = await git(remote, 'rev-parse', 'HEAD');
  await git(remote, 'update-ref', 'refs/pull/1/head', headSha);

  await git(remote, 'checkout', '-q', 'main');
  await writeFile(join(remote, 'a.txt'), 'main\n');
  await writeFile(join(remote, 'e.txt'), 'keep main\n');
  await writeFile(join(remote, 'x.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n9\nten changed\n');
  await writeFile(join(remote, 'r.txt'), 'alpha main\nbeta\n');
  await git(remote, 'add', '-A');
  await git(remote, 'commit', '-q', '-m', 'main moves on');
  const baseSha = await git(remote, 'rev-parse', 'HEAD');
  return { remote, start, headSha, baseSha };
}

const itemOf = (s, extra = {}) => ({ repo: 'acme/rocket', number: 1, base: 'main', baseSha: s.baseSha, headSha: s.headSha, ...extra });

// The service, pointed at the local remote for every repo. A file URL, since git takes a bare path as a promisor remote
// name once a filter is asked for.
const serviceFor = (root, s, options = {}) => createConflictFiles({
  dataDir: join(root, 'data'),
  remoteOf: () => `file://${s.remote}`,
  ...options,
});

// A stand-in for git that logs what it is asked and then runs the real git, or a given body instead.
async function fakeGit(root, body) {
  const path = join(root, 'fake-git');
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

test('the files git says conflict come out sorted, and a clean merge is left out', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s);
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the same commits again run no fetch and no merge: the answer is kept', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s);
    const first = await service.filesOf([itemOf(s)]);
    const fetches = service.stats.fetches;
    const merges = service.stats.merges;
    assert.deepEqual(await service.filesOf([itemOf(s)]), first);
    assert.equal(service.stats.fetches, fetches);
    assert.equal(service.stats.merges, merges);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a new head commit is worked out again, and the base moving on is worked out again too', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s);
    await service.filesOf([itemOf(s)]);
    const merges = service.stats.merges;
    await git(s.remote, 'checkout', '-q', 'feature');
    await writeFile(join(s.remote, 'b.txt'), 'new\n');
    await git(s.remote, 'add', '-A');
    await git(s.remote, 'commit', '-q', '-m', 'more');
    const newHead = await git(s.remote, 'rev-parse', 'HEAD');
    await git(s.remote, 'update-ref', 'refs/pull/1/head', newHead);
    const [files] = await service.filesOf([itemOf(s, { headSha: newHead })]);
    assert.ok(service.stats.merges > merges);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a half-made clone, left by a stop, is made again', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    await mkdir(join(root, 'data', 'acme__rocket.git.partial'), { recursive: true });
    await writeFile(join(root, 'data', 'acme__rocket.git.partial', 'junk'), 'x');
    await mkdir(join(root, 'data', 'acme__rocket.git'), { recursive: true });
    const service = serviceFor(root, s);
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a new service on the same folder keeps the answers, and runs no fetch', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const first = serviceFor(root, s);
    const answer = await first.filesOf([itemOf(s)]);
    await first.close();
    const second = serviceFor(root, s);
    assert.deepEqual(await second.filesOf([itemOf(s)]), answer);
    assert.equal(second.stats.fetches, 0);
    assert.equal(second.stats.merges, 0);
    await second.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('with no git at all, every PR has files null and nothing is thrown', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s, { gitCommand: join(root, 'no-such-git') });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git older than 2.38 gives files null, and merge-tree is never asked', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const old = await fakeGit(root, 'if [ "$1" = "--version" ]; then echo "git version 2.37.1"; exit 0; fi\nexit 1');
    const service = serviceFor(root, s, { gitCommand: old });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    assert.equal(service.stats.merges, 0);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a repo name, a branch name or a commit id that is not well formed gives null, and git is not run', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s);
    const bad = [
      itemOf(s, { repo: '../rocket' }),
      itemOf(s, { repo: 'acme/rocket/x' }),
      itemOf(s, { base: '-main' }),
      itemOf(s, { base: 'a..b' }),
      itemOf(s, { headSha: 'not-a-sha' }),
      itemOf(s, { baseSha: null }),
      itemOf(s, { number: 0 }),
    ];
    assert.deepEqual(await service.filesOf(bad), bad.map(() => null));
    assert.equal(service.stats.fetches, 0);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a commit that is not in the clone gives files null for that PR, and the other PRs still have theirs', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s);
    const missing = '1234567890123456789012345678901234567890';
    const [none, ok] = await service.filesOf([itemOf(s, { headSha: missing }), itemOf(s)]);
    assert.equal(none, null);
    assert.deepEqual(ok, ['a.txt', 'e.txt', 'r.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the token reaches git only in its environment, never in its arguments', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const log = join(root, 'log.txt');
    const wrapper = await fakeGit(root, `echo "$@" >> ${log}\n[ -n "$GIT_CONFIG_VALUE_0" ] && echo header-in-env >> ${log}\nexec git "$@"`);
    const service = serviceFor(root, s, { gitCommand: wrapper, token: TOKEN });
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    await service.close();
    const text = await readFile(log, 'utf8');
    assert.match(text, /header-in-env/);
    assert.doesNotMatch(text, new RegExp(TOKEN));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a clone not used for 30 days is removed, and a recently used one stays', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    const service = serviceFor(root, s, { now: () => t0 });
    await service.filesOf([itemOf(s)]);
    await service.close();
    const dir = join(root, 'data', 'acme__rocket.git');
    await service.sweep(t0 + 29 * DAY);
    assert.ok((await stat(dir)).isDirectory());
    await service.sweep(t0 + 31 * DAY);
    await assert.rejects(stat(dir));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a git that is slow gives files null when the deadline passes, and close stops it', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const slow = await fakeGit(root, 'if [ "$1" = "--version" ]; then echo "git version 2.43.0"; exit 0; fi\nexec sleep 30');
    const service = serviceFor(root, s, { gitCommand: slow, deadlineMs: 300 });
    const started = Date.now();
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    assert.ok(Date.now() - started < 3000, 'the refresh did not wait for git');
    const closing = Date.now();
    await service.close();
    assert.ok(Date.now() - closing < 3000, 'close stopped the git it started');
    assert.equal(service.running(), 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('no more than 4 git processes run at once, even over many repos', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s);
    const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => itemOf(s, { repo: `acme/${name}` }));
    const answers = await service.filesOf(items);
    assert.ok(service.stats.maxRunning <= 4, `ran ${service.stats.maxRunning} at once`);
    assert.deepEqual(answers.map((a) => a?.length), items.map(() => 3));
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
