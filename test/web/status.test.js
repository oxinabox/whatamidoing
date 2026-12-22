import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { installDom, FakeEvent } from '../canvas/fake-dom.js';
import { ago, clockOf, createStatus, statusOf } from '../../web/status.js';

// Every time in this file is made up and fixed. The clock on the pill is local time, so `now` is 15:00 local on 22 Dec.
const NOW = new Date(2026, 11, 22, 15, 0).getTime();
const minsAgo = (min) => new Date(NOW - min * 60_000).toISOString();
const localAt = (h, m) => new Date(2026, 11, 22, h, m).toISOString();
const dayAt = (daysBefore, h, m) => new Date(2026, 11, 22 - daysBefore, h, m).toISOString();
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const fresh = (min) => ({ fetchedAt: minsAgo(min), error: null });
const failing = (fetchedAt, error) => ({ fetchedAt, error });
const boardOf = (sources, nodes = [{ id: 'pr:acme/rocket#101' }]) => ({ builtAt: minsAgo(0), sources, nodes, groups: [], links: [] });
const SERVER_DOWN = "The board's server has stopped. Start it again in your terminal.";
const NOTICE = 'Linear has no active cycle right now.';
const settle = () => new Promise((done) => globalThis.setImmediate(done));
const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });

afterEach(() => mock.timers.reset());

// The page's status, drawn on a fake document, with a fake clock and a fake server.
function setup(answer, extra = {}) {
  mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: NOW });
  const { document } = installDom();
  document.body = document.createElement('body');
  const calls = [];
  const onBoard = mock.fn();
  const api = createStatus({
    doc: document,
    fetch: async (url, init) => {
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      return answer(url, init);
    },
    onBoard,
    ...extra,
  });
  const box = document.body.children[0];
  const sky = document.body.children[1];
  return {
    api, calls, onBoard, box, sky,
    text: find(box, 'status-text'),
    pill: find(box, 'status-pill'),
    refresh: find(box, 'status-refresh'),
    details: find(box, 'status-details'),
    live: find(box, 'status-live'),
  };
}

function find(node, cls) {
  if (node.className.split(' ').includes(cls)) return node;
  for (const child of node.children) {
    const hit = find(child, cls);
    if (hit) return hit;
  }
  return null;
}

test('ago says how old a time is in short steps', () => {
  assert.equal(ago(minsAgo(0.5), NOW), 'just now');
  assert.equal(ago(minsAgo(2), NOW), '2 min ago');
  assert.equal(ago(minsAgo(59), NOW), '59 min ago');
  assert.equal(ago(minsAgo(125), NOW), '2 h ago');
  assert.equal(ago(minsAgo(3000), NOW), '2 d ago');
});

test('the clock on the pill is local time, as in 14:05', () => {
  assert.equal(clockOf(localAt(14, 5)), '14:05');
});

test('a failing source is named in plain words, with the time of its last answer', () => {
  const s = statusOf({ board: boardOf({ github: fresh(2), linear: failing(localAt(14, 5), 'HTTP 503') }) }, NOW);
  assert.equal(s.tone, 'warn');
  assert.equal(s.text, "Linear isn't answering. Showing tickets from 14:05.");
  assert.deepEqual(s.errors, ['HTTP 503']);
});

test('when both sources fail, one sentence says so, with the older time', () => {
  const s = statusOf({ board: boardOf({ github: failing(localAt(13, 40), 'GitHub 500'), linear: failing(localAt(14, 5), 'Linear 500') }) }, NOW);
  assert.equal(s.text, "GitHub and Linear aren't answering. Showing the board from 13:40.");
  assert.deepEqual(s.errors, ['GitHub 500', 'Linear 500'], 'the details still give each message');
});

test('when both fail and one never answered, the time is the one that did', () => {
  const s = statusOf({ board: boardOf({ github: failing(null, 'GitHub 500'), linear: failing(localAt(14, 5), 'Linear 500') }) }, NOW);
  assert.equal(s.text, "GitHub and Linear aren't answering. Showing the board from 14:05.");
});

test('when both fail and neither ever answered, there is nothing to show yet', () => {
  const s = statusOf({ board: boardOf({ github: failing(null, 'GitHub 500'), linear: failing(null, 'Linear 500') }) }, NOW);
  assert.equal(s.text, "GitHub and Linear aren't answering. Nothing to show yet.");
});

test('a source that never answered says so', () => {
  const s = statusOf({ board: boardOf({ github: fresh(2), linear: failing(null, 'Linear 500') }) }, NOW);
  assert.equal(s.text, "Linear isn't answering. No tickets yet.");
});

test('a time from another day says which day: yesterday, a weekday, or a date from a week back', () => {
  const at = (daysBefore) => statusOf({ board: boardOf({ github: fresh(2), linear: failing(dayAt(daysBefore, 14, 5), 'HTTP 503') }) }, NOW).text;
  assert.equal(at(0), "Linear isn't answering. Showing tickets from 14:05.");
  assert.equal(at(1), "Linear isn't answering. Showing tickets from yesterday 14:05.");
  assert.equal(at(3), `Linear isn't answering. Showing tickets from ${WEEKDAYS[new Date(2026, 11, 19).getDay()]} 14:05.`);
  assert.equal(at(8), "Linear isn't answering. Showing tickets from 14 Dec 14:05.");
});

test('the pill shows the age of the older source, and each source has its own line', () => {
  const s = statusOf({ board: boardOf({ github: fresh(2), linear: fresh(5) }) }, NOW);
  assert.equal(s.tone, 'ok');
  assert.equal(s.text, 'Updated 5 min ago');
  assert.deepEqual(s.lines, ['GitHub: updated 2 min ago', 'Linear: updated 5 min ago']);
});

test('a notice is not a failure: it is shown as text, and the empty sky gives it as the reason', () => {
  const s = statusOf({ board: boardOf({ github: fresh(2), linear: { ...fresh(2), notice: NOTICE } }, []) }, NOW);
  assert.equal(s.tone, 'ok');
  assert.equal(s.text, NOTICE);
  assert.equal(s.errors.length, 0);
  assert.equal(s.sky, `All quiet here: nothing on the board right now. ${NOTICE}`);
});

test('without a notice the pill shows the age, and the sky has no reason', () => {
  const s = statusOf({ board: boardOf({ github: fresh(2), linear: fresh(2) }, []) }, NOW);
  assert.equal(s.text, 'Updated 2 min ago');
  assert.equal(s.sky, 'All quiet here: nothing on the board right now.');
});

test('a stopped server keeps the old board and says so in warning colour', () => {
  const s = statusOf({ board: boardOf({ github: fresh(2), linear: fresh(2) }), down: true }, NOW);
  assert.equal(s.tone, 'warn');
  assert.equal(s.text, SERVER_DOWN);
});

test('before the first board the pill says it is building', () => {
  assert.deepEqual(statusOf({ board: null }, NOW), { tone: 'ok', text: 'Building the board…', lines: [], errors: [], sky: null });
});

test('the pill counts its age on by itself, with no fetch', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  assert.equal(t.text.textContent, 'Updated 2 min ago');
  mock.timers.tick(60_000);
  assert.equal(t.text.textContent, 'Updated 3 min ago');
  assert.deepEqual(t.calls, ['GET /api/board']);
});

test('the canvas is asked to redraw when the pill changes size, and not on a tick that changes nothing', async () => {
  const onResize = mock.fn();
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })), { onResize });
  await t.api.load();
  assert.equal(onResize.mock.callCount(), 0, 'the first measure is only a baseline');
  mock.timers.tick(60_000);
  assert.equal(onResize.mock.callCount(), 0, 'the age counting on does not change the size');
  t.box.clientWidth = 300;
  t.box.clientHeight = 40;
  mock.timers.tick(10_000);
  assert.equal(onResize.mock.callCount(), 1);
  mock.timers.tick(10_000);
  assert.equal(onResize.mock.callCount(), 1, 'the same size is not a change');
});

test('the details give each source its own age', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(5) })));
  await t.api.load();
  assert.deepEqual(t.details.children.map((p) => p.textContent), ['GitHub: updated 2 min ago', 'Linear: updated 5 min ago']);
});

test('a failing source turns the pill to warning colour, and its own message is plain text', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: failing(localAt(14, 5), '<b>HTTP 503</b>') })));
  await t.api.load();
  assert.equal(t.box.dataset.tone, 'warn');
  assert.equal(t.text.textContent, "Linear isn't answering. Showing tickets from 14:05.");
  assert.equal(t.details.children.at(-1).textContent, '<b>HTTP 503</b>');
});

test('a screen reader hears a failure once and its recovery, never the age ticking on', async () => {
  let board = boardOf({ github: fresh(2), linear: fresh(2) });
  const t = setup(() => reply(board));
  await t.api.load();
  mock.timers.tick(120_000);
  assert.equal(t.live.textContent, '');
  board = boardOf({ github: fresh(2), linear: failing(localAt(14, 5), 'HTTP 503') });
  await t.api.load();
  const said = "Linear isn't answering. Showing tickets from 14:05.";
  assert.equal(t.live.textContent, said);
  mock.timers.tick(180_000);
  assert.equal(t.live.textContent, said);
  board = boardOf({ github: fresh(2), linear: fresh(2) });
  await t.api.load();
  assert.equal(t.live.textContent, 'Back to normal.');
});

test('a notice is in normal colour and is not announced', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: { ...fresh(2), notice: NOTICE } })));
  await t.api.load();
  assert.equal(t.box.dataset.tone, 'ok');
  assert.equal(t.text.textContent, NOTICE);
  assert.equal(t.live.textContent, '');
});

test('a stopped server keeps the old board, and the next load brings the page back', async () => {
  let up = true;
  const t = setup(() => {
    if (!up) throw new TypeError('fetch failed');
    return reply(boardOf({ github: fresh(2), linear: fresh(2) }));
  });
  await t.api.load();
  up = false;
  await t.api.load();
  assert.equal(t.text.textContent, SERVER_DOWN);
  assert.equal(t.box.dataset.tone, 'warn');
  assert.equal(t.live.textContent, SERVER_DOWN);
  assert.equal(t.onBoard.mock.callCount(), 1, 'the old board stays on screen');
  up = true;
  await t.api.load();
  assert.equal(t.onBoard.mock.callCount(), 2);
  assert.equal(t.text.textContent, 'Updated 2 min ago');
  assert.equal(t.live.textContent, 'Back to normal.');
});

test('a 503 means the first board is still being built, so the page asks again in 2 seconds', async () => {
  let n = 0;
  const t = setup(() => (++n === 1 ? reply(null, 503) : reply(boardOf({ github: fresh(2), linear: fresh(2) }))));
  await t.api.load();
  assert.equal(t.text.textContent, 'Building the board…');
  assert.equal(t.box.dataset.tone, 'ok');
  mock.timers.tick(2_000);
  await settle();
  assert.equal(t.calls.length, 2);
  assert.equal(t.text.textContent, 'Updated 2 min ago');
});

test('refresh turns the button, cannot be pressed twice, and shows the new board', async () => {
  let release;
  const t = setup((url, init) => (init?.method === 'POST'
    ? new Promise((done) => { release = done; })
    : reply(boardOf({ github: fresh(2), linear: fresh(2) }))));
  await t.api.load();
  t.refresh.dispatchEvent(new FakeEvent('click'));
  t.refresh.dispatchEvent(new FakeEvent('click'));
  assert.equal(t.refresh.disabled, true);
  assert.equal(t.box.classList.contains('busy'), true);
  assert.deepEqual(t.calls.filter((c) => c.startsWith('POST')), ['POST /api/refresh']);
  release(reply(boardOf({ github: fresh(0), linear: fresh(0) })));
  await settle();
  assert.equal(t.refresh.disabled, false);
  assert.equal(t.box.classList.contains('busy'), false);
  assert.equal(t.onBoard.mock.callCount(), 2);
  assert.equal(t.text.textContent, 'Updated just now');
});

test('a refresh the server could not build says why, in the pill', async () => {
  const t = setup((url, init) => (init?.method === 'POST'
    ? reply({ error: 'The board could not be built.' }, 500)
    : reply(boardOf({ github: fresh(2), linear: fresh(2) }))));
  await t.api.load();
  t.refresh.dispatchEvent(new FakeEvent('click'));
  await settle();
  assert.equal(t.box.dataset.tone, 'warn');
  assert.equal(t.text.textContent, 'Refresh failed. The board could not be built.');
});

test('a failed refresh stays until a good board comes from a later refresh', async () => {
  let refreshOk = false;
  const t = setup((url, init) => {
    if (init?.method !== 'POST') return reply(boardOf({ github: fresh(2), linear: fresh(2) }));
    return refreshOk ? reply(boardOf({ github: fresh(0), linear: fresh(0) })) : reply({ error: 'The board could not be built.' }, 500);
  });
  await t.api.load();
  t.refresh.dispatchEvent(new FakeEvent('click'));
  await settle();
  assert.equal(t.text.textContent, 'Refresh failed. The board could not be built.');
  refreshOk = true;
  t.refresh.dispatchEvent(new FakeEvent('click'));
  await settle();
  assert.equal(t.box.dataset.tone, 'ok');
  assert.equal(t.text.textContent, 'Updated just now');
});

test('a failed refresh is cleared by the next good board from a load, too', async () => {
  const t = setup((url, init) => (init?.method === 'POST'
    ? reply({ error: 'The board could not be built.' }, 500)
    : reply(boardOf({ github: fresh(2), linear: fresh(2) }))));
  await t.api.load();
  t.refresh.dispatchEvent(new FakeEvent('click'));
  await settle();
  assert.equal(t.box.dataset.tone, 'warn');
  await t.api.load();
  assert.equal(t.box.dataset.tone, 'ok');
  assert.equal(t.text.textContent, 'Updated 2 min ago');
});

test('an empty board gets a line in the sky with the reason, and a board with cards hides it', async () => {
  let nodes = [];
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: failing(null, 'HTTP 503') }, nodes)));
  await t.api.load();
  assert.equal(t.sky.hidden, false);
  assert.equal(t.sky.textContent, "All quiet here: nothing on the board right now. Linear isn't answering. No tickets yet.");
  nodes = [{ id: 'pr:acme/rocket#101' }];
  await t.api.load();
  assert.equal(t.sky.hidden, true);
});

const css = readFileSync(new URL('../../web/css/status.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../../web/status.js', import.meta.url), 'utf8');

test('status.css and status.js paint only with tokens: no colour literal, no font family', () => {
  for (const text of [css, js]) {
    assert.doesNotMatch(text, /(?<![\w/])#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)a?\(/i, 'a colour literal');
    assert.doesNotMatch(text, /font-family:\s*(?!var\()\S/, 'a font family that is not a token');
  }
});

test('the status text is set as text, never as HTML', () => {
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML/);
});

test('the details open on hover or focus', () => {
  assert.match(css, /\.board-status:hover \.status-details/);
  assert.match(css, /\.board-status:focus-within \.status-details/);
});

test('the refresh turn only runs where motion is allowed', () => {
  assert.match(css, /@media \(prefers-reduced-motion: no-preference\) \{\s*\.board-status\.busy \.status-icon \{\s*animation:/);
});

// cards.css styles a card's own status chip with the class `status`. The pill must never take that class.
test('the pill root does not reuse the card status class', () => {
  assert.doesNotMatch(css, /(^|[\s,{}])\.status[\s.:,{[]/m);
  assert.match(js, /make\('div', 'board-status'\)/);
});
