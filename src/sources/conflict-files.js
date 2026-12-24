// The files a conflicting PR conflicts on, as git itself says: `git merge-tree --write-tree` between the base branch and
// the PR's head, in one blobless bare clone per repo under dataDir. An answer is kept by repo and commit ids, so a PR whose
// commits did not change is never asked of git again, and it is kept in dataDir so a restart does not start over.
// Nothing here fails the refresh: a PR whose files cannot be worked out is null.
import { spawn } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { dirname, join } from 'node:path';

const MIN_GIT = { major: 2, minor: 41 }; // git --attr-source, which the merges need, arrived in 2.41
const KEEP_MS = 30 * 24 * 60 * 60 * 1000; // a clone or an answer not used for this long is removed
const SWEEP_EVERY_MS = 6 * 60 * 60 * 1000;
const GIT_TIMEOUT_MS = 120_000; // one git call: a stalled one is stopped, not waited for
const KILL_AFTER_MS = 5000; // a stopped git that has not gone after this long is killed outright
const MAX_OUTPUT = 256 * 1024 * 1024; // more than this from one git call is not held: the call is stopped
const STALE_MS = 24 * 60 * 60 * 1000; // a clone with no success this long is made again when it is asked for
const CONFLICTS = 'conflicts'; // our folder under dataDir: clones at conflicts/<owner>/<name>.git, answers beside them
const ANSWERS = 'answers.json';
const OWNER_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?\/[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const validItem = (item) => OWNER_NAME.test(item.repo) && Number.isInteger(item.number) && item.number > 0
  && SHA.test(item.baseSha ?? '') && SHA.test(item.headSha ?? '');
// The commits are fetched by id into refs of their own, so no branch name is ever used.
const refspecsOf = (item) => [`+${item.baseSha}:refs/cw/${item.number}/base`, `+${item.headSha}:refs/cw/${item.number}/head`];

const keyOf = (item) => `${item.repo} ${item.baseSha} ${item.headSha}`;
const cloneDirOf = (dataDir, repo) => {
  const [owner, name] = repo.split('/');
  return join(dataDir, CONFLICTS, owner, `${name}.git`);
};

// "git version 2.43.0" -> [2, 43]; null when it does not say.
function versionOf(text) {
  const m = /git version (\d+)\.(\d+)/.exec(text);
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}
const atLeast = (v) => v !== null && (v.major > MIN_GIT.major || (v.major === MIN_GIT.major && v.minor >= MIN_GIT.minor));

// The config git reads comes only from this environment: the person's own config, such as a rewrite of github.com to
// ssh, is never read, and nothing is written to it. The clones' own hooks and background maintenance are switched off,
// since they could run code with the token. The token goes in an environment variable, for GitHub's address only.
function gitEnv(token) {
  const config = [
    ['core.hooksPath', '/dev/null'],
    ['core.attributesFile', '/dev/null'],
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
  ];
  if (token) config.push(['http.https://github.com/.extraHeader', `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`]);
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: String(config.length),
    ...Object.fromEntries(config.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
  };
}

const exists = (path) => stat(path).then(() => true, () => false);

export function createConflictFiles({
  dataDir,
  token,
  gitCommand = 'git',
  remoteOf = (repo) => `https://github.com/${repo}.git`,
  deadlineMs = 3000,
  parallel = 4,
  gitTimeoutMs = GIT_TIMEOUT_MS,
  killGraceMs = KILL_AFTER_MS,
  maxOutput = MAX_OUTPUT,
  readAnswers = () => readFile(join(dataDir, CONFLICTS, ANSWERS), 'utf8'),
  now = () => Date.now(),
}) {
  const env = gitEnv(token);
  const children = new Map(); // child process -> { stop, done } of the call it runs
  let slots = parallel;
  const waiting = [];
  let closed = false;

  // At most `parallel` git processes at once. A slot goes straight to the next waiter.
  async function slot(task) {
    if (slots > 0) slots -= 1;
    else await new Promise((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      if (waiting.length > 0) waiting.shift()();
      else slots += 1;
    }
  }

  // Each git call leads its own process group, so the processes it starts can be stopped with it. Only groups we started
  // are signalled, by the pid of the child we hold.
  function signalGroup(pid, signal) {
    if (pid) {
      try {
        process.kill(-pid, signal);
      } catch {
        // already gone
      }
    }
  }
  // One git call, with arguments as an array. Its answer is { status, stdout }, where status is git's exit code, or null
  // when git did not finish: it could not start, was killed, timed out, or printed more than the limit. Once a call is
  // stopped (time limit, output limit, or close), its answer is null whatever its exit code.
  const NOT_RUN = { status: null, stdout: '' };
  function git(args) {
    if (closed) return Promise.resolve(NOT_RUN);
    return slot(() => {
      if (closed) return NOT_RUN;
      let child = null;
      let stop = () => {};
      // spawn, not execFile: execFile does not pass `detached` on, and the group is what stops git's own children.
      const done = new Promise((resolve) => {
        try {
          child = spawn(gitCommand, args, { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch {
          resolve(NOT_RUN); // the call could not start at all
          return;
        }
        let stopped = false;
        let force = null;
        let limit = null;
        // TERM once to the group. KILL follows if the leader has not gone after the grace period; the timer is cleared
        // when the leader closes, so it never fires at a group id whose leader was reaped.
        stop = () => {
          if (stopped) return;
          stopped = true;
          signalGroup(child.pid, 'SIGTERM');
          force = setTimeout(() => signalGroup(child.pid, 'SIGKILL'), killGraceMs);
        };
        const parts = [];
        let bytes = 0;
        child.stdout.on('data', (chunk) => {
          if (stopped) return; // nothing more is collected once stopped; the pipe is still drained
          bytes += chunk.length;
          if (bytes > maxOutput) {
            stop();
            return;
          }
          parts.push(chunk);
        });
        child.stderr.resume();
        child.on('error', () => resolve(NOT_RUN)); // git could not start
        child.on('close', (code) => {
          clearTimeout(limit);
          clearTimeout(force);
          // Whatever the stopped leader left in its group goes now, while the group is still ours (ESRCH if nothing is left).
          if (stopped) signalGroup(child.pid, 'SIGKILL');
          resolve(stopped || !Number.isInteger(code) ? NOT_RUN : { status: code, stdout: Buffer.concat(parts).toString('utf8') });
        });
        limit = setTimeout(stop, gitTimeoutMs);
      });
      if (child) {
        children.set(child, { stop: () => stop(), done });
        done.then(() => children.delete(child));
      }
      return done;
    });
  }

  let gitOk = null;
  function gitAvailable() {
    gitOk ??= git(['--version']).then(({ status, stdout }) => status === 0 && atLeast(versionOf(stdout)));
    return gitOk;
  }

  // Answers kept in memory and in dataDir. Only a worked-out answer is kept; a failure is asked again next time.
  let results = null;
  let saving = Promise.resolve();
  const answersPath = join(dataDir, CONFLICTS, ANSWERS);
  // One load for all callers: the map is filled before anyone can see it.
  let loading = null;
  function loadResults() {
    loading ??= readAnswers()
      .then((text) => new Map(Object.entries(JSON.parse(text).entries ?? {})))
      .catch(() => new Map()) // no file yet, or one that cannot be read: the answers are worked out again
      .then((loaded) => { results = loaded; });
    return loading;
  }
  function save() {
    saving = saving.then(async () => {
      await mkdir(join(dataDir, CONFLICTS), { recursive: true });
      const path = answersPath;
      await writeFile(`${path}.tmp`, JSON.stringify({ entries: Object.fromEntries(results) }));
      await rename(`${path}.tmp`, path);
    }).catch(() => {}); // a save that fails loses only the saved answers
    return saving;
  }

  // Work that is asked for is kept by key, so two refreshes that ask for one PR share one job.
  const pending = new Map(); // key -> { promise, resolve }
  // One job at a time per clone, across all refreshes.
  const locks = new Map();
  function onClone(repo, task) {
    const next = (locks.get(repo) ?? Promise.resolve()).then(task);
    locks.set(repo, next.catch(() => {}));
    return next;
  }

  // The success marker: the time of the last fetch and merge that worked, or of the clone's making.
  async function touch(dir) {
    await writeFile(join(dir, 'last-used'), new Date(now()).toISOString());
  }
  // A clone with no marker (one made by hand) counts as made now, so it is kept until it goes unused.
  async function lastUsed(dir) {
    const text = await readFile(join(dir, 'last-used'), 'utf8').catch(() => null);
    if (text !== null) return Date.parse(text);
    await touch(dir);
    return now();
  }

  // A clone is made under a .partial name and renamed when whole, so a stop in between leaves nothing that looks made.
  // A clone with no success for a day is made again, without checking it.
  async function ensureClone(repo) {
    const dir = cloneDirOf(dataDir, repo);
    if (await exists(join(dir, 'HEAD')) && now() - (await lastUsed(dir)) < STALE_MS) return dir;
    await rm(dir, { recursive: true, force: true });
    await rm(`${dir}.partial`, { recursive: true, force: true });
    await mkdir(dirname(dir), { recursive: true });
    const made = await git(['init', '--bare', '--quiet', `${dir}.partial`]);
    if (made.status !== 0) throw new Error('could not make the clone');
    await touch(`${dir}.partial`);
    await rename(`${dir}.partial`, dir);
    return dir;
  }

  // The commits of these items, fetched in one request; when that fails, each item alone, so one bad commit keeps only
  // its own PR from an answer. Returns the items whose commits are there.
  async function fetchItems(dir, remote, items) {
    const fetch = (list) => git(['--git-dir', dir, 'fetch', '--quiet', '--no-tags', '--filter=blob:none', remote, ...list.flatMap(refspecsOf)]);
    if ((await fetch(items)).status === 0) return new Set(items);
    const there = new Set();
    for (const item of items) if ((await fetch([item])).status === 0) there.add(item);
    return there;
  }

  // The merge is read with the base commit's own .gitattributes: a clone's HEAD may be another branch, or nothing.
  async function mergeFiles(dir, item) {
    const merged = await git(['--git-dir', dir, '--attr-source', item.baseSha, 'merge-tree', '--write-tree', '-z', '--name-only', '--no-messages', item.baseSha, item.headSha]);
    if (merged.status !== 0 && merged.status !== 1) return null; // 1 means files conflict; anything else is an error
    // The answer is the tree id, then each name, each ended by NUL. Anything else is not a whole answer.
    const parts = merged.stdout.split('\0');
    if (!SHA.test(parts[0]) || parts.at(-1) !== '') return null;
    const names = parts.slice(1, -1);
    // Exit 1 with no names is git refusing the commits (not in the clone), not a merge with conflicts.
    if (merged.status === 1 && names.length === 0) return null;
    return [...new Set(names)].sort();
  }

  function finish(item, files) {
    const key = keyOf(item);
    const job = pending.get(key);
    if (!job) return; // already answered by this job
    pending.delete(key);
    if (files !== null) {
      results.set(key, { files, seen: now() });
      save();
    }
    job.resolve(files);
  }

  // The jobs of one repo: its clone made and the refs fetched once, then one merge-tree per PR as it is ready.
  async function workRepo(repo, items) {
    try {
      await onClone(repo, async () => {
        const dir = await ensureClone(repo);
        const there = await fetchItems(dir, remoteOf(repo), items);
        // The marker moves only when every PR asked of this repo got its answer; one PR that keeps failing lets it age.
        let complete = true;
        for (const item of items) {
          const files = there.has(item) ? await mergeFiles(dir, item) : null;
          if (files === null) complete = false;
          finish(item, files);
        }
        if (complete) await touch(dir);
      });
    } catch {
      for (const item of items) finish(item, null);
    }
  }

  // Only our layout is looked at: conflicts/<owner>/<name>.git and its .partial. Each is checked and removed under its
  // repo's lock, so no job is using a clone when it goes, and the age is read again inside the lock.
  async function sweepClones(at) {
    const root = join(dataDir, CONFLICTS);
    for (const owner of await readdir(root).catch(() => [])) {
      if (!/^[A-Za-z0-9._-]+$/.test(owner) || owner.endsWith('.git')) continue;
      const names = await readdir(join(root, owner)).catch(() => []);
      const repos = new Set(names.map((name) => /^([A-Za-z0-9._-]+)\.git(\.partial)?$/.exec(name)).filter(Boolean).map((m) => `${owner}/${m[1]}`));
      for (const repo of repos) {
        await onClone(repo, async () => {
          const dir = cloneDirOf(dataDir, repo);
          await rm(`${dir}.partial`, { recursive: true, force: true });
          if (await exists(dir) && at - (await lastUsed(dir)) > KEEP_MS) await rm(dir, { recursive: true, force: true });
        }).catch(() => {});
      }
    }
  }

  async function sweep(at = now()) {
    await loadResults();
    await sweepClones(at);
    let pruned = false;
    for (const [key, value] of results) {
      if (at - value.seen > KEEP_MS) {
        results.delete(key);
        pruned = true;
      }
    }
    if (pruned) await save();
  }

  let lastSweep = null;

  // Starts the work for the items not yet answered, and returns the promises to wait for. Null when git is not usable.
  async function start(items) {
    await loadResults();
    if (closed || !(await gitAvailable())) return null;
    if (lastSweep === null || now() - lastSweep > SWEEP_EVERY_MS) {
      lastSweep = now();
      sweep().catch(() => {}); // not waited for: a clone in use makes the sweep wait for its job
    }
    const byRepo = new Map();
    const waits = [];
    for (const item of items) {
      if (!validItem(item)) continue;
      const key = keyOf(item);
      const hit = results.get(key);
      if (hit) {
        hit.seen = now();
        continue;
      }
      if (!pending.has(key)) {
        let resolve;
        const promise = new Promise((done) => { resolve = done; });
        pending.set(key, { promise, resolve });
        if (!byRepo.has(item.repo)) byRepo.set(item.repo, []);
        byRepo.get(item.repo).push(item);
      }
      waits.push(pending.get(key).promise);
    }
    for (const [repo, list] of byRepo) workRepo(repo, list);
    return waits;
  }

  // The files for each item, in the same order, as the refresh needs them. The whole call waits at most `deadlineMs`,
  // version check and sweep included; what is still being worked out is null now and is kept for the next refresh.
  async function filesOf(items) {
    let timer;
    const deadline = new Promise((resolve) => { timer = setTimeout(resolve, deadlineMs); });
    try {
      const waits = await Promise.race([start(items).catch(() => null), deadline.then(() => null)]);
      if (waits) await Promise.race([Promise.all(waits), deadline]);
    } finally {
      clearTimeout(timer);
    }
    return items.map((item) => (validItem(item) ? results?.get(keyOf(item))?.files ?? null : null));
  }

  // Stops the git processes this service started, and waits until they have stopped.
  async function close() {
    closed = true;
    const live = [...children.values()];
    for (const { stop } of live) stop();
    await Promise.all(live.map(({ done }) => done));
    await Promise.all([...pending.values()].map((job) => job.promise));
    await saving;
  }

  return { filesOf, sweep, close };
}
