import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { findStacks } from '../src/model/stacks.js';

const github = JSON.parse(await readFile(new URL('./fixtures/github.json', import.meta.url), 'utf8'));

const link = (source, target) => ({ id: `stack:${source}->${target}`, source, target, kind: 'stack' });
const pr = (repo, number, base, head, stack = null) => ({
  number,
  baseRefName: base,
  headRefName: head,
  repository: { nameWithOwner: repo },
  stack,
});
const branch = (repo, name) => ({ repository: { nameWithOwner: repo }, name });

test('finds the fixture stack links, each once, with the merge targets and GitHub stacks', () => {
  assert.deepEqual(findStacks(github.prs, github.branches), [
    link('pr:acme/engine#122', 'branch:acme/engine:feat/old-api'),
    link('pr:acme/rocket#120', 'pr:acme/rocket#121'),
    link('pr:acme/rocket#122', 'branch:acme/rocket:feat/old-api'),
    link('pr:acme/rocket#124', 'branch:acme/rocket:feat/done-thing'),
    link('pr:acme/rocket#140', 'pr:acme/rocket#141'),
    link('pr:acme/rocket#151', 'pr:acme/rocket#150'),
    link('pr:acme/rocket#302', 'branch:acme/rocket:feat/stale'),
  ]);
});

test('a loop gives both links, a PR on its own head gives none, and a stack entry not in the list is skipped', () => {
  const prs = [
    pr('acme/rocket', 1, 'two', 'one'),
    pr('acme/rocket', 2, 'one', 'two'),
    pr('acme/rocket', 3, 'three', 'three'),
    pr('acme/rocket', 4, 'main', 'four', {
      number: 9,
      size: 2,
      baseRefName: 'main',
      entries: [
        { position: 1, pullRequest: { number: 4 } },
        { position: 2, pullRequest: { number: 999 } },
      ],
    }),
  ];
  assert.deepEqual(findStacks(prs, []), [
    link('pr:acme/rocket#1', 'pr:acme/rocket#2'),
    link('pr:acme/rocket#2', 'pr:acme/rocket#1'),
  ]);
});

test('a stack entry below a PR that is not in the list gives no link', () => {
  const stack = {
    number: 10,
    size: 2,
    baseRefName: 'main',
    entries: [
      { position: 1, pullRequest: { number: 999 } },
      { position: 2, pullRequest: { number: 5 } },
    ],
  };
  const prs = [pr('acme/rocket', 5, 'main', 'five', stack)];
  assert.deepEqual(findStacks(prs, []), []);
});

test('a fork PR head is never a merge target, but a fork PR can still merge into one', () => {
  const fork = { ...pr('acme/rocket', 8, 'main', 'main'), isCrossRepository: true };
  assert.deepEqual(findStacks([fork, pr('acme/rocket', 9, 'main', 'nine')], []), []);
  const forkChild = { ...pr('acme/rocket', 10, 'feat', 'x'), isCrossRepository: true };
  assert.deepEqual(findStacks([forkChild], [branch('acme/rocket', 'feat')]), [
    link('pr:acme/rocket#10', 'branch:acme/rocket:feat'),
  ]);
});

test('a gap in GitHub stack positions gives no link across it', () => {
  const stack = {
    number: 11,
    size: 3,
    baseRefName: 'main',
    entries: [
      { position: 1, pullRequest: { number: 4 } },
      { position: 3, pullRequest: { number: 5 } },
    ],
  };
  const prs = [pr('acme/rocket', 4, 'main', 'four'), pr('acme/rocket', 5, 'main', 'five', stack)];
  assert.deepEqual(findStacks(prs, []), []);
});

test('a base name in another repository is not a match', () => {
  const prs = [pr('acme/engine', 5, 'feat/x', 'a')];
  assert.deepEqual(findStacks(prs, [branch('acme/rocket', 'feat/x')]), []);
  assert.deepEqual(findStacks(prs, [branch('acme/engine', 'feat/x')]), [
    link('pr:acme/engine#5', 'branch:acme/engine:feat/x'),
  ]);
});
