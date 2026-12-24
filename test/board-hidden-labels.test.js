import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { buildBoard } from '../src/model/board.js';
import { NOTHING_HIDDEN, readHidden } from '../src/hidden-labels.js';

const github = JSON.parse(await readFile(new URL('./fixtures/github.json', import.meta.url), 'utf8'));
const tempDir = await mkdtemp(join(tmpdir(), 'board-hidden-'));

// The hidden set, read the way the start reads it, so the case and spacing rules are the real ones.
let written = 0;
async function hiding({ hiddenLabels = [], hiddenLabelGroups = [] }) {
  written += 1;
  const path = join(tempDir, `config-${written}.json`);
  await writeFile(path, JSON.stringify({ hiddenLabels, hiddenLabelGroups }));
  return readHidden({ path });
}

const NOW = '2026-12-24T10:00:00.000Z';
const TRIAGE = { name: 'Triage', color: '#000000', parent: null };
const label = (name, color = '#4ea7fc', parent = null) => ({ name, color, parent });
const triageLabel = (name) => label(name, '#f2c94c', TRIAGE);
// What the board keeps of a label: only its name and colour.
const shown = (...labels) => labels.map(({ name, color }) => ({ name, color }));

const ticket = (n, labels) => ({
  id: `lin_${n}`,
  identifier: `ROCK-${n}`,
  title: `Ticket ${n}`,
  url: `https://linear.app/acme/issue/ROCK-${n}`,
  description: `Description ${n}.`,
  priorityLabel: 'Low',
  state: { name: 'In Progress', type: 'started' },
  assignee: { id: 'usr_me', name: 'Me', displayName: 'Me', avatarUrl: null },
  labels: { nodes: labels },
  inverseRelations: { nodes: [] },
  attachments: { nodes: [] },
});
const linearWith = (nodes) => ({
  fetchedAt: NOW,
  source: 'linear-api',
  data: {
    viewer: { id: 'usr_me', name: 'Me' },
    cycle: { id: 'cyc_42', name: 'Cycle 42', number: 42, startsAt: '2026-12-14T00:00:00.000Z', endsAt: '2026-12-28T00:00:00.000Z' },
    issues: { nodes },
  },
});

const build = (nodes, hidden, githubSnapshot = null) => buildBoard({
  github: githubSnapshot,
  linear: linearWith(nodes),
  errors: { github: null, linear: null },
  now: NOW,
  hidden,
});

// The labels the ticket with this identifier shows, in one view.
const labelsOf = (board, view, identifier) => board.views[view].nodes
  .find((node) => node.kind === 'ticket' && node.identifier === identifier).labels;

test('a label in a hidden group is hidden on the ticket, in both views', async () => {
  const hidden = await hiding({ hiddenLabelGroups: ['Triage'] });
  const board = build([ticket(1, [triageLabel('3. ready-for-work'), label('backend')])], hidden);
  for (const view of ['me', 'team']) {
    assert.deepEqual(labelsOf(board, view, 'ROCK-1'), shown(label('backend')));
  }
});

test('a single hidden label is hidden by its name, whatever its group', async () => {
  const hidden = await hiding({ hiddenLabels: ['bug'] });
  const board = build([ticket(1, [label('bug', '#eb5757', TRIAGE), label('backend')])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), shown(label('backend')));
});

test('names match whole, ignoring case and spaces at the ends', async () => {
  const hidden = await hiding({ hiddenLabels: ['  READY-For-Work ', 'ui'] });
  const board = build([ticket(1, [label('ready-for-work'), label('Ready-For-Work  extra'), label('UI')])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), shown(label('Ready-For-Work  extra')));
});

test('a name that is only part of a label does not hide it', async () => {
  const hidden = await hiding({ hiddenLabels: ['ready'] });
  const board = build([ticket(1, [label('ready for work')])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), shown(label('ready for work')));
});

test('a label named like a hidden group, but not in it, stays', async () => {
  const hidden = await hiding({ hiddenLabelGroups: ['Triage'] });
  const sprint = label('Sprint 4', '#000000', { name: 'Sprint' });
  const board = build([ticket(1, [label('Triage'), sprint])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), shown(label('Triage'), sprint));
});

test('the labels on the board keep only their name and colour, with no group', async () => {
  const board = build([ticket(1, [triageLabel('1. needs-more-info')])], NOTHING_HIDDEN);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), [{ name: '1. needs-more-info', color: '#f2c94c' }]);
});

test('a label saved before groups existed, with no parent field, stays unless hidden', async () => {
  const oldLabel = { name: 'backend', color: '#4ea7fc' };
  const hidden = await hiding({ hiddenLabelGroups: ['Triage'] });
  const board = build([ticket(1, [oldLabel])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), [oldLabel]);
});

test('a ticket whose labels are all hidden has an empty list, in both views', async () => {
  const hidden = await hiding({ hiddenLabelGroups: ['Triage'] });
  const board = build([ticket(1, [triageLabel('2. to-triage'), triageLabel('3. ready-for-work')])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), []);
  assert.deepEqual(labelsOf(board, 'team', 'ROCK-1'), []);
});

test('pull request labels are not hidden, even with the same name as a hidden label', async () => {
  const prWithLabel = github.prs.find((pr) => pr.labels.nodes.length > 0);
  const prLabelName = prWithLabel.labels.nodes[0].name;
  const hidden = await hiding({ hiddenLabels: [prLabelName], hiddenLabelGroups: ['Triage'] });
  const board = build([ticket(1, [label(prLabelName)])], hidden, github);
  const pr = [...board.views.me.nodes, ...board.views.team.nodes]
    .find((node) => node.kind === 'pr' && node.title === prWithLabel.title);
  assert.ok(pr, 'the fixture PR is on the board');
  assert.deepEqual(pr.labels, prWithLabel.labels.nodes);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), []);
});

test('a group name that differs in case and spaces still hides its labels', async () => {
  const hidden = await hiding({ hiddenLabelGroups: [' TRIAGE '] });
  const board = build([ticket(1, [label('1. needs-more-info', '#f2c94c', { name: 'triage ' }), label('backend')])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), shown(label('backend')));
});

test('two labels with the same name, one in a hidden group and one not, leave only the one not in it', async () => {
  const hidden = await hiding({ hiddenLabelGroups: ['Triage'] });
  const board = build([ticket(1, [label('bug', '#eb5757', TRIAGE), label('bug', '#bb87ff')])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), shown(label('bug', '#bb87ff')));
});

test('a label from an old snapshot, with no group field, is hidden by its own name', async () => {
  const hidden = await hiding({ hiddenLabels: ['backend'] });
  const board = build([ticket(1, [{ name: 'backend', color: '#4ea7fc' }, { name: 'ui', color: '#bb87ff' }])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), [{ name: 'ui', color: '#bb87ff' }]);
});

test('building the board leaves the snapshot it read exactly as it was', async () => {
  const hidden = await hiding({ hiddenLabelGroups: ['Triage'] });
  const linear = linearWith([ticket(1, [triageLabel('3. ready-for-work'), label('backend')])]);
  const before = globalThis.structuredClone(linear);
  buildBoard({ github: null, linear, errors: { github: null, linear: null }, now: NOW, hidden });
  assert.deepEqual(linear, before);
});

test('with nothing hidden, every ticket label stays on the board', async () => {
  const hidden = await hiding({});
  const board = build([ticket(1, [triageLabel('3. ready-for-work'), label('backend')])], hidden);
  assert.deepEqual(labelsOf(board, 'me', 'ROCK-1'), shown(triageLabel('3. ready-for-work'), label('backend')));
});
