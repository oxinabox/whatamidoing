import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { createBoardStore } from '../src/board-store.js';

// The real repo root, so the committed config.json is the one read. No network: both loaders are fakes.
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const github = JSON.parse(await readFile(new URL('./fixtures/github.json', import.meta.url), 'utf8'));

const NOW = '2026-12-24T10:00:00.000Z';
const ticket = (labels) => ({
  id: 'lin_1',
  identifier: 'ROCK-1',
  title: 'Ticket 1',
  url: 'https://linear.app/acme/issue/ROCK-1',
  description: 'Description 1.',
  priorityLabel: 'Low',
  state: { name: 'In Progress', type: 'started' },
  assignee: { id: 'usr_me', name: 'Me', displayName: 'Me', avatarUrl: null },
  labels: { nodes: labels },
  inverseRelations: { nodes: [] },
  attachments: { nodes: [] },
});
const snapshot = (labels) => ({
  fetchedAt: NOW,
  source: 'linear-api',
  data: {
    viewer: { id: 'usr_me', name: 'Me' },
    cycle: { id: 'cyc_42', name: 'Cycle 42', number: 42, startsAt: '2026-12-14T00:00:00.000Z', endsAt: '2026-12-28T00:00:00.000Z' },
    issues: { nodes: [ticket(labels)] },
  },
});
const TRIAGE = { name: 'Triage', color: '#000000' };
const ready = { name: '3. ready-for-work', color: '#f2c94c', parent: TRIAGE };
const backend = { name: 'backend', color: '#4ea7fc', parent: null };

const labelsOf = (board, view) => board.views[view].nodes
  .find((node) => node.kind === 'ticket' && node.identifier === 'ROCK-1').labels;

test('the start\'s store hides the committed Triage group, on the first board and after a refresh, from any folder', async () => {
  const elsewhere = await mkdtemp(join(tmpdir(), 'elsewhere-'));
  const before = process.cwd();
  process.chdir(elsewhere);
  try {
    let linear = snapshot([ready, backend]);
    const store = await createBoardStore({
      root: repoRoot,
      loadGithub: async () => github,
      loadLinear: async () => linear,
    });
    await store.refresh();
    for (const view of ['me', 'team']) {
      assert.deepEqual(labelsOf(store.getBoard(), view), [{ name: 'backend', color: '#4ea7fc' }]);
    }

    // A later refresh reads new data; the hiding still applies to it.
    linear = snapshot([{ ...ready, name: '1. needs-more-info' }, { name: 'ui', color: '#bb87ff', parent: null }]);
    await store.refresh();
    assert.deepEqual(labelsOf(store.getBoard(), 'me'), [{ name: 'ui', color: '#bb87ff' }]);
  } finally {
    process.chdir(before);
  }
});
