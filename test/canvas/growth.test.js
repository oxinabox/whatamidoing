// A refresh that grows a bundle into a second column, from boards built by buildBoard (the fixtures, cut to three tickets
// and a PR). The page must not draw two clouds crossing after the refresh, and the places the bundles were saved at
// are where they are drawn before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { buildBoard } from '../../src/model/board.js';
import { installDom } from './fake-dom.js';
import { createPositionStore, signatureOf } from '../../web/layout.js';
import { bundleLayoutNodes } from './sweep-board.js';
import { drawnOverlaps, memoryStorage, mount } from './sweep-helpers.js';

const env = installDom();
const load = (name) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8'));
const TICKET = { width: 240, height: 120 }, PR = { width: 240, height: 144 };

// The fixtures, cut to the three tickets of the report and their one PR (#301), with nothing else attached.
function threeTickets() {
  const github = load('github'), linear = load('linear');
  linear.data.issues.nodes = linear.data.issues.nodes.filter((i) => ['ROCK-103', 'ROCK-110', 'ROCK-140'].includes(i.identifier));
  for (const t of linear.data.issues.nodes) for (const k of ['relations', 'inverseRelations', 'attachments']) t[k].nodes = [];
  github.prs = github.prs.filter((p) => p.number === 301);
  github.branches = [];
  return { github, linear };
}
const PR_URL = 'https://github.com/acme/rocket/pull/301';
const attach = (linear, identifier, url) => linear.data.issues.nodes.find((i) => i.identifier === identifier).attachments.nodes.push({ url });
const build = (github, linear, minute) => {
  const board = buildBoard({ github, linear, errors: { github: null, linear: null }, now: `2026-12-22T10:0${minute}:00.000Z` }).views.me;
  return { ...board, nodes: board.nodes.map((n) => ({ ...n, ...(n.kind === 'ticket' ? TICKET : PR) })) };
};
// Saves each bundle's place as pinned, as the page saves a drag: [x, y, pinned, home, width, height],
// with the signature of the board shown then.
function savePlaces(storage, board, places) {
  const byId = new Map(board.nodes.map((n) => [n.id, n]));
  createPositionStore(storage).save({
    view: { x: 0, y: 0, k: 1 },
    board: signatureOf(bundleLayoutNodes(board)),
    nodes: Object.fromEntries(Object.entries(places).map(([id, [x, y]]) => {
      const n = byId.get(id);
      return [id, [x, y, true, `${n.group ?? ''}/${n.subgroup ?? ''}`, n.width, n.height]];
    })),
  });
}
// The bundles as the page draws them, at the centres the page gives them.
const drawnNodes = (board, shown) => bundleLayoutNodes(board).map((n) => ({ ...n, x: shown.at.get(n.id).x, y: shown.at.get(n.id).y }));

test('attaching PR #301 to ROCK-110 grows its bundle to 492 x 162, and no two clouds cross', () => {
  const { github, linear } = threeTickets();
  const before = build(github, linear, 1);
  const storage = memoryStorage();
  const saved = { 'ticket:ROCK-103': [0, 0], 'ticket:ROCK-140': [315, 0], 'ticket:ROCK-110': [575, 260] };
  savePlaces(storage, before, saved);
  const shown = mount(env, storage, before);
  for (const [id, [x, y]] of Object.entries(saved)) {
    assert.deepEqual([shown.at.get(id).x, shown.at.get(id).y], [x, y], `${id} is not mounted where it was saved`);
  }
  assert.deepEqual([...drawnOverlaps(drawnNodes(before, shown), before.groups)], [], 'the board starts with no crossing');

  attach(linear, 'ROCK-110', PR_URL);
  const after = build(github, linear, 2);
  const grown = mount(env, storage, after);
  const nodes = drawnNodes(after, grown);
  assert.deepEqual(nodes.find((n) => n.id === 'ticket:ROCK-110') && [nodes.find((n) => n.id === 'ticket:ROCK-110').width, nodes.find((n) => n.id === 'ticket:ROCK-110').height], [492, 162]);
  assert.deepEqual([...drawnOverlaps(nodes, after.groups)], [], 'after the growth: the clouds cross');
});

test('two growing ticket-only bundles, a second Todo ticket with a PR of its own, and no two clouds cross', () => {
  const { github, linear } = threeTickets();
  const second = JSON.parse(JSON.stringify(linear.data.issues.nodes.find((i) => i.identifier === 'ROCK-110')));
  Object.assign(second, { id: 'lin_150', identifier: 'ROCK-150', title: 'Second todo', url: 'https://linear.app/acme/issue/ROCK-150' });
  linear.data.issues.nodes.push(second);
  const before = build(github, linear, 1);
  const storage = memoryStorage();
  savePlaces(storage, before, { 'ticket:ROCK-103': [0, 0], 'ticket:ROCK-140': [315, 0], 'ticket:ROCK-110': [575, 260], 'ticket:ROCK-150': [575, 520] });
  const shown = mount(env, storage, before);
  assert.deepEqual([...drawnOverlaps(drawnNodes(before, shown), before.groups)], [], 'the board starts with no crossing');

  const pr2 = { ...github.prs[0], number: 302, url: 'https://github.com/acme/rocket/pull/302', title: 'A second PR' };
  github.prs.push(pr2);
  attach(linear, 'ROCK-110', PR_URL);
  attach(linear, 'ROCK-150', pr2.url);
  const after = build(github, linear, 2);
  const grown = mount(env, storage, after);
  const nodes = drawnNodes(after, grown);
  for (const id of ['ticket:ROCK-110', 'ticket:ROCK-150']) {
    const n = nodes.find((m) => m.id === id);
    assert.deepEqual([n.width, n.height], [492, 162], `${id} grows to 492 x 162`);
  }
  assert.deepEqual([...drawnOverlaps(nodes, after.groups)], [], 'after the growth: the clouds cross');
});
