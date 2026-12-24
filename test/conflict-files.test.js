import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { setTimeout } from 'node:timers';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { EventEmitter } from 'node:events';
import { createConflictFiles } from '../src/sources/conflict-files.js';
import { installShutdown } from '../src/shutdown.js';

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

const itemOf = (s, extra = {}) => ({ repo: 'acme/rocket', number: 1, baseSha: s.baseSha, headSha: s.headSha, ...extra });

// Two bases of one PR's repo that differ only in .gitattributes. The first base sets a union merge driver for a.txt,
// so the feature's edit and the base's edit on the same line merge with no conflict; the second base has no attributes,
// so they conflict. The answer depends on which base's attributes are read.
async function attrRemote(root) {
  const remote = join(root, 'remote');
  await mkdir(remote);
  await git(remote, 'init', '-q', '-b', 'main');
  await writeFile(join(remote, 'a.txt'), 'one\n');
  await writeFile(join(remote, '.gitattributes'), 'a.txt merge=union\n');
  await git(remote, 'add', '-A');
  await git(remote, 'commit', '-q', '-m', 'start');
  await git(remote, 'checkout', '-q', '-b', 'feature');
  await writeFile(join(remote, 'a.txt'), 'feature\n');
  await git(remote, 'commit', '-q', '-am', 'feature');
  const headSha = await git(remote, 'rev-parse', 'HEAD');
  await git(remote, 'update-ref', 'refs/pull/1/head', headSha);
  await git(remote, 'checkout', '-q', 'main');
  await writeFile(join(remote, 'a.txt'), 'main\n');
  await git(remote, 'commit', '-q', '-am', 'main edits a');
  const withAttributes = await git(remote, 'rev-parse', 'HEAD');
  await git(remote, 'rm', '-q', '.gitattributes');
  await git(remote, 'commit', '-q', '-m', 'drop the attributes');
  const withoutAttributes = await git(remote, 'rev-parse', 'HEAD');
  return { remote, headSha, withAttributes, withoutAttributes };
}

// The service, pointed at the local remote for every repo. A file URL, since git takes a bare path as a promisor remote
// name once a filter is asked for.
const serviceFor = (root, s, options = {}) => createConflictFiles({
  dataDir: join(root, 'data'),
  remoteOf: () => `file://${s.remote}`,
  ...options,
});

// The real git, wrapped. Each call is logged as "start <ns> <pid> <args>" and "end <ns> <pid>" (no end if it was killed),
// and the GIT_CONFIG entries it was given are logged too. Tests count and time calls from that log, so the module keeps
// no counts. `match` and `instead`: for a call whose arguments contain `match`, run the shell snippet `instead` in place of git.
let wrapped = 0;
async function gitWrapper(root, { match = null, instead = '' } = {}) {
  wrapped += 1;
  const calls = join(root, `git-calls-${wrapped}.txt`);
  const envs = join(root, `git-env-${wrapped}.txt`);
  const path = join(root, `git-wrapper-${wrapped}`);
  const special = match ? `case "$*" in *${match}*) ${instead} ;; esac` : '';
  await writeFile(path, `#!/bin/sh
env | grep '^GIT_CONFIG' >> "${envs}"
echo "start $(date +%s%N) $$ $*" >> "${calls}"
${special}
git "$@"
rc=$?
echo "end $(date +%s%N) $$" >> "${calls}"
exit $rc
`);
  await chmod(path, 0o755);
  return { path, calls: () => callsOf(calls), envs: () => readFile(envs, 'utf8').catch(() => '') };
}

async function callsOf(file) {
  const lines = (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean);
  const ends = new Map(lines.filter((l) => l.startsWith('end ')).map((l) => { const [, t, pid] = l.split(' '); return [pid, Number(t)]; }));
  return lines.filter((l) => l.startsWith('start ')).map((l) => {
    const [, t, pid, ...args] = l.split(' ');
    return { start: Number(t), end: ends.get(pid) ?? null, args: args.join(' ') };
  });
}

// The most git processes that were running at one time.
function mostAtOnce(calls) {
  const events = calls.flatMap((c) => [[c.start, 1], ...(c.end === null ? [] : [[c.end, -1]])]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let most = 0;
  for (const [, d] of events) {
    now += d;
    most = Math.max(most, now);
  }
  return most;
}

const merges = async (wrapper) => (await wrapper.calls()).filter((c) => c.args.includes('merge-tree')).length;
// The calls that fetch or merge, not the version check that every start makes.
const workCalls = async (wrapper) => (await wrapper.calls()).filter((c) => /fetch|merge-tree|clone/.test(c.args));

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
    const wrapper = await gitWrapper(root);
    const service = serviceFor(root, s, { gitCommand: wrapper.path });
    const first = await service.filesOf([itemOf(s)]);
    const before = (await wrapper.calls()).length;
    assert.deepEqual(await service.filesOf([itemOf(s)]), first);
    assert.equal((await wrapper.calls()).length, before);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a new head commit is worked out again, and the base moving on is worked out again too', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const wrapper = await gitWrapper(root);
    const service = serviceFor(root, s, { gitCommand: wrapper.path });
    await service.filesOf([itemOf(s)]);
    const before = await merges(wrapper);
    await git(s.remote, 'checkout', '-q', 'feature');
    await writeFile(join(s.remote, 'b.txt'), 'new\n');
    await git(s.remote, 'add', '-A');
    await git(s.remote, 'commit', '-q', '-m', 'more');
    const newHead = await git(s.remote, 'rev-parse', 'HEAD');
    await git(s.remote, 'update-ref', 'refs/pull/1/head', newHead);
    const [files] = await service.filesOf([itemOf(s, { headSha: newHead })]);
    assert.ok((await merges(wrapper)) > before);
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
    await mkdir(join(root, 'data', 'conflicts', 'acme', 'rocket.git.partial'), { recursive: true });
    await writeFile(join(root, 'data', 'conflicts', 'acme', 'rocket.git.partial', 'junk'), 'x');
    await mkdir(join(root, 'data', 'conflicts', 'acme', 'rocket.git'), { recursive: true });
    const service = serviceFor(root, s);
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a new service on the same folder keeps the answers, and runs no git at all', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const first = serviceFor(root, s);
    const answer = await first.filesOf([itemOf(s)]);
    await first.close();
    const wrapper = await gitWrapper(root);
    const second = serviceFor(root, s, { gitCommand: wrapper.path });
    assert.deepEqual(await second.filesOf([itemOf(s)]), answer);
    assert.deepEqual(await workCalls(wrapper), []);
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

test('the base commit\'s own .gitattributes decides the merge, not what the clone has checked out', async () => {
  const root = await tempRoot();
  try {
    const r = await attrRemote(root);
    const service = serviceFor(root, { remote: r.remote });
    const answers = await service.filesOf([
      { repo: 'acme/rocket', number: 1, baseSha: r.withAttributes, headSha: r.headSha },
      { repo: 'acme/rocket', number: 2, baseSha: r.withoutAttributes, headSha: r.headSha },
    ]);
    assert.deepEqual(answers, [[], ['a.txt']]);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a base branch that moves on is worked out again, for its new tip', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s);
    const [before] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(before, ['a.txt', 'e.txt', 'r.txt']);
    await git(s.remote, 'checkout', '-q', 'main');
    await writeFile(join(s.remote, 'a.txt'), 'feature\n');
    await git(s.remote, 'commit', '-q', '-am', 'agree with the feature on a');
    const newBase = await git(s.remote, 'rev-parse', 'HEAD');
    const [after] = await service.filesOf([itemOf(s, { baseSha: newBase })]);
    assert.deepEqual(after, ['e.txt', 'r.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a new head that resolves a conflict drops that file: the head moving changes the answer', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s);
    const [before] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(before, ['a.txt', 'e.txt', 'r.txt']);
    await git(s.remote, 'checkout', '-q', 'feature');
    await writeFile(join(s.remote, 'a.txt'), 'main\n');
    await git(s.remote, 'commit', '-q', '-am', 'take main for a');
    const head = await git(s.remote, 'rev-parse', 'HEAD');
    await git(s.remote, 'update-ref', 'refs/pull/1/head', head);
    const [after] = await service.filesOf([itemOf(s, { headSha: head })]);
    assert.deepEqual(after, ['e.txt', 'r.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a file the PR renamed, with its edit on the other side on another line, is not listed under its old name', async () => {
  const root = await tempRoot();
  try {
    const remote = join(root, 'remote');
    await mkdir(remote);
    await git(remote, 'init', '-q', '-b', 'main');
    // Ten lines, so git sees the renamed file as the same file: a short one is too different to be detected.
    const lines = (first, last) => `${[first, ...'bcdefghi'.split(''), last].join('\n')}\n`;
    await writeFile(join(remote, 'a.txt'), 'one\n');
    await writeFile(join(remote, 'r.txt'), lines('one', 'ten'));
    await git(remote, 'add', '-A');
    await git(remote, 'commit', '-q', '-m', 'base');
    await git(remote, 'checkout', '-q', '-b', 'feature');
    await git(remote, 'mv', 'r.txt', 's.txt');
    await writeFile(join(remote, 's.txt'), lines('one', 'ten feature'));
    await writeFile(join(remote, 'a.txt'), 'feature\n');
    await git(remote, 'add', '-A');
    await git(remote, 'commit', '-q', '-m', 'rename and edit the last line');
    const headSha = await git(remote, 'rev-parse', 'HEAD');
    await git(remote, 'update-ref', 'refs/pull/1/head', headSha);
    await git(remote, 'checkout', '-q', 'main');
    await writeFile(join(remote, 'r.txt'), lines('one main', 'ten'));
    await writeFile(join(remote, 'a.txt'), 'main\n');
    await git(remote, 'add', '-A');
    await git(remote, 'commit', '-q', '-m', 'edit the first line, and a');
    const baseSha = await git(remote, 'rev-parse', 'HEAD');
    const service = serviceFor(root, { remote });
    const [files] = await service.filesOf([{ repo: 'acme/rocket', number: 1, baseSha, headSha }]);
    assert.deepEqual(files, ['a.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('file names with spaces, quotes and accents come out exactly as they are', async () => {
  const root = await tempRoot();
  try {
    const remote = join(root, 'remote');
    await mkdir(remote);
    await git(remote, 'init', '-q', '-b', 'main');
    const odd = 'sp ace "q" é.txt';
    await writeFile(join(remote, odd), 'one\n');
    await git(remote, 'add', '-A');
    await git(remote, 'commit', '-q', '-m', 'base');
    await git(remote, 'checkout', '-q', '-b', 'feature');
    await writeFile(join(remote, odd), 'feature\n');
    await git(remote, 'commit', '-q', '-am', 'feature');
    const headSha = await git(remote, 'rev-parse', 'HEAD');
    await git(remote, 'update-ref', 'refs/pull/1/head', headSha);
    await git(remote, 'checkout', '-q', 'main');
    await writeFile(join(remote, odd), 'main\n');
    await git(remote, 'commit', '-q', '-am', 'main');
    const baseSha = await git(remote, 'rev-parse', 'HEAD');
    const service = serviceFor(root, { remote });
    const [files] = await service.filesOf([{ repo: 'acme/rocket', number: 1, baseSha, headSha }]);
    assert.deepEqual(files, [odd]);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('two PRs of one repo never run git on its clone at the same time', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const wrapper = await gitWrapper(root, { match: 'merge-tree', instead: 'sleep 0.2' });
    const service = serviceFor(root, s, { gitCommand: wrapper.path });
    const headSha = await newHeadOn(s);
    await Promise.all([service.filesOf([itemOf(s)]), service.filesOf([itemOf(s, { headSha, number: 2 })])]);
    const calls = (await wrapper.calls()).map((c) => ({ ...c, dir: /--git-dir (\S+)/.exec(c.args)?.[1] })).filter((c) => c.dir);
    assert.ok(calls.filter((c) => c.args.includes('merge-tree')).length === 2, 'both merges ran');
    for (const a of calls) {
      for (const b of calls) {
        if (a === b || a.dir !== b.dir) continue;
        const overlap = a.start < (b.end ?? Infinity) && b.start < (a.end ?? Infinity);
        assert.equal(overlap, false, `git on ${a.dir} overlapped: ${a.args} / ${b.args}`);
      }
    }
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a base branch deleted on the remote does not stop a PR, which is fetched by its commit ids, not by the remote HEAD', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const wrapper = await gitWrapper(root);
    // The remote HEAD is moved to a commit that has nothing to do with the PR, so a fetch of HEAD gives the wrong thing.
    const unrelated = await git(s.remote, 'commit-tree', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', '-m', 'unrelated');
    await git(s.remote, 'update-ref', '--no-deref', 'HEAD', unrelated);
    await git(s.remote, 'update-ref', '-d', 'refs/heads/main');
    const service = serviceFor(root, s, { gitCommand: wrapper.path });
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    const fetched = (await wrapper.calls()).filter((c) => c.args.includes(' fetch '));
    assert.ok(fetched.some((c) => c.args.includes(`+${s.baseSha}:refs/cw/1/base +${s.headSha}:refs/cw/1/head`)), 'no fetch of the two commit ids');
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('git older than 2.41 gives files null, and merge-tree is never asked', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const old = await gitWrapper(root, { match: '--version', instead: 'echo "git version 2.40.1"; exit 0' });
    const service = serviceFor(root, s, { gitCommand: old.path });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    assert.equal(await merges(old), 0);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// A stand-in for git with a given body, for the calls the tests make by hand.
async function fakeGit(root, body) {
  const path = join(root, 'fake-git');
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

test('a repo name, a branch name or a commit id that is not well formed gives null, and git is not run', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const wrapper = await gitWrapper(root);
    const service = serviceFor(root, s, { gitCommand: wrapper.path });
    const bad = [
      itemOf(s, { repo: '../rocket' }),
      itemOf(s, { repo: 'acme/rocket/x' }),
      itemOf(s, { headSha: 'not-a-sha' }),
      itemOf(s, { baseSha: null }),
      itemOf(s, { number: 0 }),
    ];
    assert.deepEqual(await service.filesOf(bad), bad.map(() => null));
    assert.deepEqual(await workCalls(wrapper), []);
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

// Every file under a folder, as text: a clone's config and hooks are searched for the credential.
async function textUnder(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const parts = await Promise.all(entries.map((e) => (e.isDirectory() ? textUnder(join(dir, e.name)) : readFile(join(dir, e.name), 'latin1').catch(() => ''))));
  return parts.join('\n');
}

test('the token reaches GitHub only as a header in git\'s environment, never in arguments or in the clone', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const wrapper = await gitWrapper(root);
    const service = serviceFor(root, s, { gitCommand: wrapper.path, token: TOKEN });
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    await service.close();
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    const env = await wrapper.envs();
    const keys = Object.fromEntries([...env.matchAll(/GIT_CONFIG_KEY_(\d+)=(.*)/g)].map(([, i, k]) => [i, k]));
    const values = Object.fromEntries([...env.matchAll(/GIT_CONFIG_VALUE_(\d+)=(.*)/g)].map(([, i, v]) => [i, v]));
    const pairs = Object.keys(keys).map((i) => [keys[i], values[i]]);
    assert.deepEqual(pairs.filter(([k]) => k.includes('extraHeader')), [['http.https://github.com/.extraHeader', `Authorization: Basic ${basic}`]]);
    const calls = JSON.stringify(await wrapper.calls());
    assert.doesNotMatch(calls, new RegExp(TOKEN));
    assert.doesNotMatch(calls, new RegExp(basic));
    const stored = await textUnder(join(root, 'data'));
    assert.doesNotMatch(stored, new RegExp(TOKEN));
    assert.doesNotMatch(stored, new RegExp(basic));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a clone that already has a hook does not run it: git gets no hooks, and no maintenance', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const dir = CLONE(root);
    await mkdir(join(dir, 'hooks'), { recursive: true });
    await run('git', ['init', '--bare', '-q', dir], { env: GIT_ENV });
    const sentinel = join(root, 'hook-ran');
    await writeFile(join(dir, 'hooks', 'reference-transaction'), `#!/bin/sh\ntouch ${sentinel}\ncat > /dev/null\n`);
    await chmod(join(dir, 'hooks', 'reference-transaction'), 0o755);
    const wrapper = await gitWrapper(root);
    const service = serviceFor(root, s, { gitCommand: wrapper.path });
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt'], 'the fetch and merge did not both work on this clone');
    await service.close();
    await assert.rejects(stat(sentinel), 'the hook ran');
    const config = configOf(await wrapper.envs());
    assert.equal(config['core.hooksPath'], '/dev/null');
    assert.equal(config['core.attributesFile'], '/dev/null');
    assert.equal(config['gc.auto'], '0');
    assert.equal(config['maintenance.auto'], 'false');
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
    const dir = join(root, 'data', 'conflicts', 'acme', 'rocket.git');
    await service.sweep(t0 + 29 * DAY);
    assert.ok((await stat(dir)).isDirectory());
    await service.sweep(t0 + 31 * DAY);
    await assert.rejects(stat(dir));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a git that is slow gives files null when the deadline passes, and the refresh does not wait for it', async () => {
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
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a git that cannot even start gives files null, and nothing is thrown past the refresh', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const service = serviceFor(root, s, { gitCommand: `${root}/${'x'.repeat(5000)}` });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a merge that dies part way, or prints no tree id, is not an answer: it is asked again next time', async () => {
  const root = await tempRoot();
  const tree = '0123456789012345678901234567890123456789';
  const cases = [
    `printf '${tree}\\0a.txt\\0'; kill -9 $$`, // dies by signal after some output
    `printf 'garbage\\0a.txt\\0'; exit 1`, // exit 1, but no tree id
  ];
  try {
    const s = await scenario(root);
    for (const instead of cases) {
      const wrapper = await gitWrapper(root, { match: 'merge-tree', instead });
      const service = serviceFor(root, s, { gitCommand: wrapper.path });
      assert.deepEqual(await service.filesOf([itemOf(s)]), [null], instead);
      assert.deepEqual(await service.filesOf([itemOf(s)]), [null], instead);
      assert.equal(await merges(wrapper), 2, `asked again: ${instead}`);
      await service.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Whether a process is still running. A zombie (stopped, not yet collected) counts as gone.
async function alive(pid) {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null);
  return stat !== null && !/\) [ZX] /.test(stat);
}

async function pidWrittenTo(file) {
  for (let i = 0; i < 100; i += 1) {
    const text = await readFile(file, 'utf8').catch(() => '');
    if (text.trim()) return Number(text);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('the descendant never started');
}

test('closing the service stops git and the processes git started', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const pidFile = join(root, 'grandchild.pid');
    const slow = await fakeGit(root, `if [ "$1" = "--version" ]; then echo "git version 2.43.0"; exit 0; fi\nsleep 300 & echo $! > ${pidFile}\nwait`);
    const service = serviceFor(root, s, { gitCommand: slow, deadlineMs: 300 });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    const pid = await pidWrittenTo(pidFile);
    assert.equal(await alive(pid), true);
    await service.close();
    assert.equal(await alive(pid), false, 'the process git started is still running');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a git call that runs past its time limit is stopped with the processes it started', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const pidFile = join(root, 'grandchild.pid');
    const slow = await fakeGit(root, `if [ "$1" = "--version" ]; then echo "git version 2.43.0"; exit 0; fi\nsleep 300 & echo $! > ${pidFile}\nsleep 300`);
    const service = serviceFor(root, s, { gitCommand: slow, gitTimeoutMs: 500 });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    const pid = await pidWrittenTo(pidFile);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(await alive(pid), false, 'the process git started is still running after the time limit');
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const present = (path) => stat(path).then(() => true, () => false);
const CLONE = (root) => join(root, 'data', 'conflicts', 'acme', 'rocket.git');
const MARKER = (root) => join(CLONE(root), 'last-used');

test('the sweep removes only old clones in its own layout, and the answers are kept beside them', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    const service = serviceFor(root, s, { now: () => t0 });
    await service.filesOf([itemOf(s)]);
    const stray = join(root, 'data', 'conflicts', 'stray.git');
    const outside = join(root, 'data', 'other.git');
    for (const dir of [stray, outside]) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'last-used'), new Date(t0 - 40 * DAY).toISOString());
    }
    await service.sweep(t0 + 31 * DAY);
    assert.equal(await present(CLONE(root)), false, 'our old clone was kept');
    assert.equal(await present(stray), true, 'a folder outside the layout was removed');
    assert.equal(await present(outside), true, 'a folder outside our folder was removed');
    assert.equal(await present(join(root, 'data', 'conflicts', 'answers.json')), true, 'the answers are not in the folder');
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('two calls at once on a new service read the saved answers once, and both see them with no git', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const first = serviceFor(root, s);
    await first.filesOf([itemOf(s)]);
    await first.close();
    // The first read is held open until both calls have started, so a second read would have to come from the second call.
    let reads = 0;
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const readAnswers = async () => {
      reads += 1;
      await held;
      return readFile(join(root, 'data', 'conflicts', 'answers.json'), 'utf8');
    };
    const wrapper = await gitWrapper(root);
    const second = serviceFor(root, s, { gitCommand: wrapper.path, readAnswers });
    const both = Promise.all([second.filesOf([itemOf(s)]), second.filesOf([itemOf(s)])]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    const [a, b] = await both;
    assert.equal(reads, 1);
    assert.deepEqual(a, [['a.txt', 'e.txt', 'r.txt']]);
    assert.deepEqual(b, [['a.txt', 'e.txt', 'r.txt']]);
    assert.deepEqual(await workCalls(wrapper), []);
    await second.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('answers saved by an older version, in the data folder itself, are not read', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const old = { entries: { [`acme/rocket ${s.baseSha} ${s.headSha}`]: { files: ['bogus.txt'], seen: Date.now() } } };
    await mkdir(join(root, 'data'), { recursive: true });
    await writeFile(join(root, 'data', 'conflict-files.json'), JSON.stringify(old));
    const service = serviceFor(root, s);
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a sweep does not remove a clone a job is using, even when its marker looks old', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    let clock = t0;
    const wrapper = await gitWrapper(root, { match: 'merge-tree', instead: 'sleep 0.5' });
    const service = serviceFor(root, s, { gitCommand: wrapper.path, now: () => clock });
    await service.filesOf([itemOf(s)]); // makes the clone, marked t0
    const headSha = await newHeadOn(s);
    const busy = service.filesOf([itemOf(s, { headSha })]);
    while (!(await wrapper.calls()).some((c) => c.args.includes('merge-tree') && c.end === null)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    clock = t0 + 31 * DAY; // the job will mark the clone at this time when it succeeds
    const swept = service.sweep(t0 + 31 * DAY);
    const [files] = await busy;
    await swept;
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    assert.equal(await present(CLONE(root)), true, 'the sweep removed a clone in use');
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// A new commit on the feature branch, as a new head for the same PR.
async function newHeadOn(s) {
  await git(s.remote, 'checkout', '-q', 'feature');
  await writeFile(join(s.remote, `n${Date.now()}.txt`), 'more\n');
  await git(s.remote, 'add', '-A');
  await git(s.remote, 'commit', '-q', '-m', 'more');
  const head = await git(s.remote, 'rev-parse', 'HEAD');
  await git(s.remote, 'update-ref', 'refs/pull/1/head', head);
  return head;
}

test('a fetch that fails does not count as a use of the clone', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    let clock = t0;
    const service = serviceFor(root, s, { now: () => clock });
    await service.filesOf([itemOf(s)]);
    clock = t0 + 60 * 60 * 1000;
    const [files] = await service.filesOf([itemOf(s, { headSha: '1234567890123456789012345678901234567890' })]);
    assert.equal(files, null);
    assert.equal(await readFile(MARKER(root), 'utf8'), new Date(t0).toISOString());
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a clone with no success for a day is made again when it is asked for', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    let clock = t0;
    const service = serviceFor(root, s, { now: () => clock });
    await service.filesOf([itemOf(s)]);
    await writeFile(join(CLONE(root), 'sentinel'), 'x');
    clock = t0 + 25 * 60 * 60 * 1000;
    const headSha = await newHeadOn(s);
    const [files] = await service.filesOf([itemOf(s, { headSha })]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    assert.equal(await present(join(CLONE(root), 'sentinel')), false, 'the clone was not made again');
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a clone made by hand, with no success marker, is kept and counted as made now', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    await mkdir(join(root, 'data', 'conflicts', 'acme'), { recursive: true });
    await run('git', ['init', '--bare', '-q', CLONE(root)], { env: GIT_ENV });
    await writeFile(join(CLONE(root), 'sentinel'), 'x');
    const service = serviceFor(root, s, { now: () => t0 });
    const [files] = await service.filesOf([itemOf(s)]);
    assert.deepEqual(files, ['a.txt', 'e.txt', 'r.txt']);
    assert.equal(await present(join(CLONE(root), 'sentinel')), true, 'the hand-made clone was made again');
    assert.equal(await readFile(MARKER(root), 'utf8'), new Date(t0).toISOString());
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a git that ignores SIGTERM is killed within the grace period when the service closes', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const pidFile = join(root, 'grandchild.pid');
    const stubborn = await fakeGit(root, `if [ "$1" = "--version" ]; then echo "git version 2.43.0"; exit 0; fi\ntrap '' TERM\nsleep 300 & echo $! > ${pidFile}\nwait`);
    const service = serviceFor(root, s, { gitCommand: stubborn, deadlineMs: 300, killGraceMs: 300 });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    const pid = await pidWrittenTo(pidFile);
    const closing = Date.now();
    await service.close();
    assert.ok(Date.now() - closing < 3000, 'close waited for a git that ignored SIGTERM for too long');
    assert.equal(await alive(pid), false, 'the process git started is still running');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const TREE = '0123456789012345678901234567890123456789';
// Every byte of the text as a printf octal escape, so a fake git can print any output, NUL bytes included.
const printfOf = (text) => [...Buffer.from(text)].map((b) => `\\${b.toString(8).padStart(3, '0')}`).join('');
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// True once the process is gone (a zombie counts as gone); false if it is still running after a second.
async function gone(pid) {
  for (let i = 0; i < 50; i += 1) {
    if (!(await alive(pid))) return true;
    await pause(20);
  }
  return false;
}
// The GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n pairs a wrapper logged, as key -> value.
function configOf(env) {
  const keys = Object.fromEntries([...env.matchAll(/GIT_CONFIG_KEY_(\d+)=(.*)/g)].map(([, i, k]) => [i, k]));
  const values = Object.fromEntries([...env.matchAll(/GIT_CONFIG_VALUE_(\d+)=(.*)/g)].map(([, i, v]) => [i, v]));
  return Object.fromEntries(Object.keys(keys).map((i) => [keys[i], values[i]]));
}
const MERGE_ONLY = (body) => `if [ "$1" = "--version" ]; then echo "git version 2.43.0"; exit 0; fi\ncase "$*" in *merge-tree*) ${body} ;; *) exec git "$@" ;; esac`;

test('a merge stopped at its time limit is no answer, even when it printed a whole one and exits 1 on TERM', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const fake = await fakeGit(root, MERGE_ONLY(`trap 'exit 1' TERM; printf '${printfOf(`${TREE}\0a.txt\0`)}'; sleep 300`));
    const service = serviceFor(root, s, { gitCommand: fake, gitTimeoutMs: 1000 });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    await service.close();
    const later = serviceFor(root, s);
    assert.deepEqual(await later.filesOf([itemOf(s)]), [['a.txt', 'e.txt', 'r.txt']], 'the stopped answer was kept');
    await later.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the output limit counts bytes: an answer over it in bytes, though not in characters, is not held', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const name = `${'é'.repeat(20)}.txt`; // 24 characters, 44 bytes
    const answer = `${TREE}\0${name}\0`; // 66 characters, 86 bytes
    const fake = await fakeGit(root, MERGE_ONLY(`printf '${printfOf(answer)}'`));
    const service = serviceFor(root, s, { gitCommand: fake, maxOutput: 70 });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a process that outlives its git, and ignores TERM, is killed when the service closes', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const pidFile = join(root, 'grandchild.pid');
    // The descendant has its streams closed, so git's own output closes when git's leader dies.
    const fake = await fakeGit(root, MERGE_ONLY(`(trap '' TERM; exec sleep 300 </dev/null >/dev/null 2>&1) & echo $! > ${pidFile}; sleep 300`));
    const service = serviceFor(root, s, { gitCommand: fake, deadlineMs: 300 });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    const pid = await pidWrittenTo(pidFile);
    await service.close();
    assert.equal(await gone(pid), true, 'the process outlived its git and was left running');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a clone is not counted as used while one of its PRs keeps failing, so it is made again a day after its last full success', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const t0 = Date.parse('2026-12-01T10:00:00Z');
    let clock = t0;
    const service = serviceFor(root, s, { now: () => clock });
    await service.filesOf([itemOf(s)]);
    await writeFile(join(CLONE(root), 'sentinel'), 'x');
    clock = t0 + 60 * 60 * 1000;
    const headSha = await newHeadOn(s);
    const missing = '1234567890123456789012345678901234567890';
    const [good, bad] = await service.filesOf([itemOf(s, { headSha }), itemOf(s, { number: 2, headSha: missing })]);
    assert.deepEqual(good, ['a.txt', 'e.txt', 'r.txt']);
    assert.equal(bad, null);
    assert.equal(await readFile(MARKER(root), 'utf8'), new Date(t0).toISOString(), 'the marker moved although a PR failed');
    clock = t0 + 25 * 60 * 60 * 1000;
    await service.filesOf([itemOf(s, { number: 2, headSha: missing })]);
    assert.equal(await present(join(CLONE(root), 'sentinel')), false, 'the clone was not made again');
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a saved-answers read still running when a call gives up is not an error: null until it finishes', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const first = serviceFor(root, s);
    await first.filesOf([itemOf(s)]);
    await first.close();
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const readAnswers = async () => {
      await held;
      return readFile(join(root, 'data', 'conflicts', 'answers.json'), 'utf8');
    };
    const service = serviceFor(root, s, { readAnswers, deadlineMs: 100 });
    assert.deepEqual(await service.filesOf([itemOf(s)]), [null]);
    release();
    assert.deepEqual(await service.filesOf([itemOf(s)]), [['a.txt', 'e.txt', 'r.txt']]);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a file name with a newline in it comes out exactly as it is', async () => {
  const root = await tempRoot();
  try {
    const remote = join(root, 'remote');
    await mkdir(remote);
    await git(remote, 'init', '-q', '-b', 'main');
    const odd = 'two\nlines.txt';
    await writeFile(join(remote, odd), 'one\n');
    await git(remote, 'add', '-A');
    await git(remote, 'commit', '-q', '-m', 'base');
    await git(remote, 'checkout', '-q', '-b', 'feature');
    await writeFile(join(remote, odd), 'feature\n');
    await git(remote, 'commit', '-q', '-am', 'feature');
    const headSha = await git(remote, 'rev-parse', 'HEAD');
    await git(remote, 'update-ref', 'refs/pull/1/head', headSha);
    await git(remote, 'checkout', '-q', 'main');
    await writeFile(join(remote, odd), 'main\n');
    await git(remote, 'commit', '-q', '-am', 'main');
    const baseSha = await git(remote, 'rev-parse', 'HEAD');
    const service = serviceFor(root, { remote });
    const [files] = await service.filesOf([{ repo: 'acme/rocket', number: 1, baseSha, headSha }]);
    assert.deepEqual(files, [odd]);
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Ctrl+C and TERM share one shutdown, and the handlers stay installed once it has started', async () => {
  const target = new EventEmitter();
  let stops = 0;
  const handler = installShutdown({ target, stop: async () => { stops += 1; } });
  target.emit('SIGINT');
  assert.equal(target.listenerCount('SIGINT'), 1, 'the first signal removed the handler');
  target.emit('SIGINT');
  target.emit('SIGTERM');
  assert.equal(target.listenerCount('SIGTERM'), 1, 'the TERM handler was removed');
  assert.equal(stops, 1, 'the second signal started another shutdown');
  assert.equal(handler(), handler(), 'two calls gave two shutdowns');
});

test('a second signal during shutdown does not cut it short: a git descendant that ignores TERM is still killed', async () => {
  const root = await tempRoot();
  try {
    const pidFile = join(root, 'grandchild.pid');
    const fake = await fakeGit(root, `if [ "$1" = "--version" ]; then echo "git version 2.43.0"; exit 0; fi\n(trap '' TERM; exec sleep 300 </dev/null >/dev/null 2>&1) & echo $! > ${pidFile}\nsleep 300`);
    const service = createConflictFiles({ dataDir: join(root, 'data'), gitCommand: fake, deadlineMs: 300 });
    const target = new EventEmitter();
    const handler = installShutdown({ target, stop: () => service.close() });
    const item = { repo: 'acme/rocket', number: 1, baseSha: TREE, headSha: TREE };
    assert.deepEqual(await service.filesOf([item]), [null]);
    const pid = await pidWrittenTo(pidFile);
    target.emit('SIGINT');
    target.emit('SIGINT');
    await handler();
    assert.equal(await gone(pid), true, 'the descendant was left running');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('no more than 4 git processes run at once, even over many repos', async () => {
  const root = await tempRoot();
  try {
    const s = await scenario(root);
    const wrapper = await gitWrapper(root);
    const service = serviceFor(root, s, { gitCommand: wrapper.path });
    const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => itemOf(s, { repo: `acme/${name}` }));
    const answers = await service.filesOf(items);
    assert.ok(mostAtOnce(await wrapper.calls()) <= 4, `ran ${mostAtOnce(await wrapper.calls())} at once`);
    assert.deepEqual(answers.map((a) => a?.length), items.map(() => 3));
    await service.close();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
