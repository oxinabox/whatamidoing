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
// A board built `builtMinsAgo` minutes before `now`. Boards with a later builtAt are newer.
const viewOfNodes = (nodes) => ({ nodes, groups: [], bundles: [], links: [] });
const boardOf = (sources, nodes = [{ id: 'pr:acme/rocket#101' }], builtMinsAgo = 0, teamNodes = nodes) => ({
  builtAt: minsAgo(builtMinsAgo), sources, views: { me: viewOfNodes(nodes), team: viewOfNodes(teamNodes) },
});
// Every link in the pill's box, in order.
const anchorsOf = (node) => [node, ...node.children.flatMap(anchorsOf)].filter((n) => n.localName === 'a');
const SERVER_DOWN = "The board's server has stopped. Start it again in your terminal.";
const NOTICE = 'Linear has no active cycle right now.';
const settle = () => new Promise((done) => globalThis.setImmediate(done));
const reply = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const unreadable = () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected end of JSON input'); } });
const deferred = () => {
  let done;
  let fail;
  const promise = new Promise((resolve, reject) => { done = resolve; fail = reject; });
  return { promise, done, fail };
};

afterEach(() => mock.timers.reset());

// The page's status, drawn on a fake document, with a fake clock and a fake server. No poll unless a test asks for one.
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
    pollMs: 0,
    ...extra,
  });
  const chrome = document.body.children[0]; // the pill's box and the view switch, side by side
  const box = chrome.children[0];
  const sky = document.body.children[1];
  const live = find(box, 'status-live');
  // Every text the live region is given, so a test can count the writes and not only read the last one.
  const liveWrites = [];
  let liveText = '';
  Object.defineProperty(live, 'textContent', {
    get: () => liveText,
    set: (value) => { liveText = value; liveWrites.push(value); },
  });
  return {
    api, calls, onBoard, box, chrome, sky, liveWrites, document,
    text: find(box, 'status-text'),
    pill: find(box, 'status-pill'),
    refresh: find(box, 'status-refresh'),
    details: find(box, 'status-details'),
    live,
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

test('when both sources fail, one line says so, with the older time', () => {
  const s = statusOf({ board: boardOf({ github: failing(localAt(13, 40), 'GitHub 500'), linear: failing(localAt(14, 5), 'Linear 500') }) }, NOW);
  assert.equal(s.text, "GitHub and Linear aren't answering, so you're seeing the board from 13:40.");
  assert.deepEqual(s.errors, ['GitHub 500', 'Linear 500'], 'the details still give each message');
});

test('when both fail and one never answered, the time is the one that did', () => {
  const s = statusOf({ board: boardOf({ github: failing(null, 'GitHub 500'), linear: failing(localAt(14, 5), 'Linear 500') }) }, NOW);
  assert.equal(s.text, "GitHub and Linear aren't answering, so you're seeing the board from 14:05.");
});

test('when both fail and neither ever answered, there is nothing to show yet', () => {
  const s = statusOf({ board: boardOf({ github: failing(null, 'GitHub 500'), linear: failing(null, 'Linear 500') }) }, NOW);
  assert.equal(s.text, "GitHub and Linear aren't answering, and there is nothing to show yet.");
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

test('a GitHub failure keeps a valid Linear notice: the pill names the failure, the notice is still given', () => {
  const s = statusOf({ board: boardOf({ github: failing(null, 'GitHub 500'), linear: { ...fresh(2), notice: NOTICE } }, []) }, NOW);
  assert.equal(s.tone, 'warn');
  assert.equal(s.text, "GitHub isn't answering. No pull requests yet.");
  assert.deepEqual(s.notices, [NOTICE]);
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
  assert.deepEqual(statusOf({ board: null }, NOW), { tone: 'ok', text: 'Building the board…', lines: [], notices: [], errors: [], sky: null });
});

test('a refresh failure before the first board shows in the pill, in warning colour', () => {
  const s = statusOf({ board: null, refreshError: 'The board could not be built.' }, NOW);
  assert.equal(s.tone, 'warn');
  assert.equal(s.text, 'Refresh failed. The board could not be built.');
});

test('the pill counts its age on by itself, with no fetch', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  assert.equal(t.text.textContent, 'Updated 2 min ago');
  mock.timers.tick(60_000);
  assert.equal(t.text.textContent, 'Updated 3 min ago');
  assert.deepEqual(t.calls, ['GET /api/board']);
});

test('the status asks for the board again every minute, on its own', async () => {
  // pollMs is left out on purpose: this runs on the production default, so a changed default fails here.
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })), { pollMs: undefined });
  await t.api.load();
  mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(t.calls, ['GET /api/board', 'GET /api/board']);
});

test('the canvas is asked to redraw when the pill changes size, and not on a tick that changes nothing', async () => {
  const onResize = mock.fn();
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })), { onResize });
  await t.api.load();
  assert.equal(onResize.mock.callCount(), 0, 'the first measure is only a baseline');
  mock.timers.tick(60_000);
  assert.equal(onResize.mock.callCount(), 0, 'the age counting on does not change the size');
  t.chrome.clientWidth = 300; // the chrome is what is measured: the pill and the switch together
  t.chrome.clientHeight = 40;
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

test('the details keep their lines between ticks when nothing in them changed', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  const first = t.details.children[0];
  mock.timers.tick(10_000);
  assert.equal(t.details.children[0], first);
});

test('a failing source turns the pill to warning colour, and its own message is plain text', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: failing(localAt(14, 5), '<b>HTTP 503</b>') })));
  await t.api.load();
  assert.equal(t.box.dataset.tone, 'warn');
  assert.equal(t.text.textContent, "Linear isn't answering. Showing tickets from 14:05.");
  assert.equal(t.details.children.at(-1).textContent, '<b>HTTP 503</b>');
});

test('the details include a Linear notice even when GitHub is the failure', async () => {
  const t = setup(() => reply(boardOf({ github: failing(null, 'GitHub 500'), linear: { ...fresh(2), notice: NOTICE } }, [])));
  await t.api.load();
  assert.ok(t.details.children.some((p) => p.textContent === NOTICE));
});

test('a screen reader hears a failure once and its recovery, never the age ticking on', async () => {
  let board = boardOf({ github: fresh(2), linear: fresh(2) });
  const t = setup(() => reply(board));
  await t.api.load();
  assert.equal(t.live.getAttribute('role'), 'status');
  mock.timers.tick(120_000);
  board = boardOf({ github: fresh(2), linear: failing(localAt(14, 5), 'HTTP 503') });
  await t.api.load();
  mock.timers.tick(180_000);
  board = boardOf({ github: fresh(2), linear: fresh(2) });
  await t.api.load();
  assert.deepEqual(t.liveWrites, ["Linear isn't answering. Showing tickets from 14:05.", 'Back to normal.']);
});

test('a notice is in normal colour and is not announced', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: { ...fresh(2), notice: NOTICE } })));
  await t.api.load();
  assert.equal(t.box.dataset.tone, 'ok');
  assert.equal(t.text.textContent, NOTICE);
  assert.deepEqual(t.liveWrites, []);
});

test('a stopped server keeps the old board, and the next load brings the page back with the new board', async () => {
  let up = true;
  let board = boardOf({ github: fresh(2), linear: fresh(2) }, undefined, 60);
  const t = setup(() => {
    if (!up) throw new TypeError('fetch failed');
    return reply(board);
  });
  await t.api.load();
  const first = board;
  up = false;
  await t.api.load();
  assert.equal(t.text.textContent, SERVER_DOWN);
  assert.equal(t.box.dataset.tone, 'warn');
  assert.equal(t.live.textContent, SERVER_DOWN);
  assert.equal(t.onBoard.mock.callCount(), 1, 'the old board stays on screen');
  up = true;
  board = boardOf({ github: fresh(0), linear: fresh(0) });
  await t.api.load();
  assert.equal(t.onBoard.mock.callCount(), 2);
  assert.equal(t.onBoard.mock.calls.at(-1).arguments[0], board, 'the recovered board reaches the callback');
  assert.notEqual(board, first);
  assert.equal(t.text.textContent, 'Updated just now');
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
  assert.equal(t.refresh.getAttribute('aria-disabled'), 'true');
  assert.notEqual(t.refresh.disabled, true, 'it is not disabled, so focus is not lost');
  assert.equal(t.box.classList.contains('busy'), true);
  assert.deepEqual(t.calls.filter((c) => c.startsWith('POST')), ['POST /api/refresh']);
  release(reply(boardOf({ github: fresh(0), linear: fresh(0) })));
  await settle();
  assert.equal(t.refresh.getAttribute('aria-disabled'), 'false');
  assert.equal(t.box.classList.contains('busy'), false);
  assert.equal(t.onBoard.mock.callCount(), 2);
  assert.equal(t.text.textContent, 'Updated just now');
});

test('an older board from a load that finishes after a refresh is dropped', async () => {
  const load = deferred();
  const refresh = deferred();
  const newer = boardOf({ github: fresh(0), linear: fresh(0) }, undefined, 0);
  const older = boardOf({ github: fresh(2), linear: fresh(2) }, undefined, 60);
  const t = setup((url, init) => (init?.method === 'POST' ? refresh.promise : load.promise));
  const loading = t.api.load();
  t.refresh.dispatchEvent(new FakeEvent('click'));
  refresh.done(reply(newer));
  await settle();
  load.done(reply(older));
  await loading;
  await settle();
  assert.equal(t.onBoard.mock.callCount(), 1, 'only the refreshed board is shown');
  assert.equal(t.onBoard.mock.calls[0].arguments[0], newer);
  assert.equal(t.text.textContent, 'Updated just now');
});

test('a load that finishes before a refresh is shown, and the refresh still wins', async () => {
  const load = deferred();
  const refresh = deferred();
  const older = boardOf({ github: fresh(2), linear: fresh(2) }, undefined, 60);
  const newer = boardOf({ github: fresh(0), linear: fresh(0) }, undefined, 0);
  const t = setup((url, init) => (init?.method === 'POST' ? refresh.promise : load.promise));
  const loading = t.api.load();
  t.refresh.dispatchEvent(new FakeEvent('click'));
  load.done(reply(older));
  await loading;
  await settle();
  refresh.done(reply(newer));
  await settle();
  assert.deepEqual(t.onBoard.mock.calls.map((c) => c.arguments[0]), [older, newer]);
  assert.equal(t.text.textContent, 'Updated just now');
});

// The look and aria-expanded are read together: a test fails if the page shows one thing and says another.
const shown = (t) => {
  const open = t.box.classList.contains('open');
  assert.equal(t.pill.getAttribute('aria-expanded') === 'true', open, 'the look and aria-expanded agree');
  return open;
};
const enter = (t) => t.box.dispatchEvent(new FakeEvent('pointerenter'));
const leave = (t) => t.box.dispatchEvent(new FakeEvent('pointerleave'));
const click = (t) => t.pill.dispatchEvent(new FakeEvent('click'));
// A key pressed anywhere reaches the document, whatever had the focus (the fake DOM does not bubble, so the test sends it there).
const escape = (t) => t.document.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));

test('hover opens the details, and leaving the pill closes them', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  enter(t);
  assert.equal(shown(t), true);
  leave(t);
  assert.equal(shown(t), false);
});

test('a click that opens the details keeps them open after the pointer leaves, until Escape or a click', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  click(t);
  leave(t);
  assert.equal(shown(t), true);
  escape(t);
  assert.equal(shown(t), false);
});

test('a click while the pointer rests on the pill keeps the details open; a second click closes them until the pointer leaves and comes back', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  enter(t);
  click(t);
  assert.equal(shown(t), true, 'the click keeps the hover-open details open');
  click(t);
  assert.equal(shown(t), false, 'a second click closes them');
  assert.equal(shown(t), false, 'the pointer still rests there, and hover does not reopen them');
  leave(t);
  assert.equal(shown(t), false);
  enter(t);
  assert.equal(shown(t), true, 'back once the pointer left and came back');
});

test('Escape closes the details even while the pointer rests on the pill, and hover does not reopen them', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  enter(t);
  click(t);
  escape(t);
  assert.equal(shown(t), false);
  assert.equal(t.pill.getAttribute('aria-expanded'), 'false');
});

test('Escape closes details that only hover opened, with the focus on something else', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  enter(t); // the pointer moves over the pill; nothing on the pill has the focus
  assert.equal(shown(t), true);
  escape(t);
  assert.equal(shown(t), false);
});

test('Escape still reaches the canvas, which may cancel a drag with it: the page neither stops nor prevents it', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  const canvas = mock.fn();
  t.document.addEventListener('keydown', canvas);
  for (const open of [false, true]) {
    if (open) click(t);
    const key = new FakeEvent('keydown', { key: 'Escape' });
    key.stopPropagation = mock.fn();
    t.document.dispatchEvent(key);
    assert.equal(key.stopPropagation.mock.callCount(), 0, `not stopped (details ${open ? 'open' : 'closed'})`);
    assert.equal(key.defaultPrevented, false, `not prevented (details ${open ? 'open' : 'closed'})`);
  }
  assert.equal(canvas.mock.callCount(), 2, 'the canvas hears both Escapes');
});

test('Escape does nothing while the details are closed', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  escape(t);
  assert.equal(shown(t), false);
  assert.equal(t.box.classList.contains('open'), false);
});

test('a newer board that arrives while a refresh runs does not hide that refresh failing', async () => {
  const refresh = deferred();
  let gets = 0;
  const t = setup((url, init) => (init?.method === 'POST' ? refresh.promise : (++gets === 1 ? reply(LOAD_BOARD) : reply(REFRESH_BOARD))));
  await t.api.load(); // LOAD_BOARD, built 60 min ago, is on screen
  t.refresh.dispatchEvent(new FakeEvent('click'));
  await t.api.load(); // a newer board (built now) arrives while the refresh is still running
  assert.equal(t.text.textContent, 'Updated just now');
  refresh.done(reply({ error: 'The board could not be built.' }, 500));
  await settle();
  assert.equal(t.box.dataset.tone, 'warn', 'the failure is shown');
  assert.equal(t.text.textContent, 'Refresh failed. The board could not be built.');
  assert.equal(t.refresh.getAttribute('aria-disabled'), 'false');
});

// Every order a load and a refresh can start and end in, against each answer they can give. The one that started
// later decides whether the server is down. A failed build stays on the pill, and a good refresh replaces the board.
const LOAD_BOARD = boardOf({ github: fresh(2), linear: fresh(2) }, undefined, 60);
const REFRESH_BOARD = boardOf({ github: fresh(0), linear: fresh(0) }, undefined, 0);
for (const startFirst of ['load', 'refresh']) {
  for (const endFirst of ['started first', 'started later']) {
    for (const refreshOutcome of ['good', 'failed', 'stopped']) {
      for (const loadOutcome of ['good', 'stopped']) {
        test(`${startFirst} starts first, the ${endFirst} request ends first: refresh ${refreshOutcome}, load ${loadOutcome}`, async () => {
          const later = startFirst === 'load' ? 'refresh' : 'load';
          const pending = { load: deferred(), refresh: deferred() };
          const outcome = { load: loadOutcome, refresh: refreshOutcome };
          let gets = 0;
          const t = setup((url, init) => (init?.method === 'POST' ? pending.refresh.promise : (++gets === 1 ? reply(LOAD_BOARD) : pending.load.promise)));
          await t.api.load(); // the board on screen is LOAD_BOARD, built 60 min ago
          for (const name of [startFirst, later]) {
            if (name === 'load') t.api.load();
            else t.refresh.dispatchEvent(new FakeEvent('click'));
          }
          const finish = (name) => {
            const o = outcome[name];
            if (o === 'stopped') pending[name].fail(new TypeError('fetch failed'));
            else if (o === 'failed') pending[name].done(reply({ error: 'The board could not be built.' }, 500));
            else pending[name].done(reply(name === 'load' ? LOAD_BOARD : REFRESH_BOARD));
          };
          const order = endFirst === 'started first' ? [startFirst, later] : [later, startFirst];
          finish(order[0]);
          await settle();
          finish(order[1]);
          await settle();

          const down = outcome[later] === 'stopped';
          const refreshFailed = outcome.refresh === 'failed';
          assert.equal(t.box.dataset.tone, down || refreshFailed ? 'warn' : 'ok');
          let expected;
          if (down) expected = SERVER_DOWN;
          else if (refreshFailed) expected = 'Refresh failed. The board could not be built.';
          else expected = outcome.refresh === 'good' ? 'Updated just now' : 'Updated 2 min ago';
          assert.equal(t.text.textContent, expected);
          assert.equal(t.refresh.getAttribute('aria-disabled'), 'false', 'the button comes back');
          assert.equal(t.box.classList.contains('busy'), false);
          if (outcome.refresh === 'good') assert.equal(t.onBoard.mock.calls.at(-1).arguments[0], REFRESH_BOARD);
        });
      }
    }
  }
}

// onBoard may return a promise (the page waits for its theme). These pin what load() and refresh() do with it.
test('a board that fails to show makes load() reject, as it did before onBoard returned a promise', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })), { onBoard: mock.fn(() => Promise.reject(new Error('show failed'))) });
  await assert.rejects(t.api.load(), /show failed/);
});

test('a board that fails to show makes refresh() reject, as it did before onBoard returned a promise', async () => {
  const t = setup((url, init) => (init?.method === 'POST'
    ? reply(boardOf({ github: fresh(0), linear: fresh(0) }))
    : reply(boardOf({ github: fresh(2), linear: fresh(2) }, undefined, 60))), { onBoard: mock.fn((board) => (board.builtAt === minsAgo(0) ? Promise.reject(new Error('show failed')) : undefined)) });
  await t.api.load(); // the older board shows fine
  await assert.rejects(t.api.refresh(), /show failed/);
});

test('a board still being shown (the theme is slow) does not keep the refresh button busy, and the pill shows the new age at once', async () => {
  let slow = false; // the first board shows at once; a later one never finishes showing
  const t = setup((url, init) => (init?.method === 'POST'
    ? reply(boardOf({ github: fresh(0), linear: fresh(0) }))
    : reply(boardOf({ github: fresh(2), linear: fresh(2) }))), { onBoard: mock.fn(() => (slow ? new Promise(() => {}) : undefined)) });
  await t.api.load();
  slow = true;
  t.api.refresh(); // its board never finishes showing, so this call never settles
  await settle();
  assert.equal(t.box.classList.contains('busy'), false);
  assert.equal(t.refresh.getAttribute('aria-disabled'), 'false');
  assert.equal(t.text.textContent, 'Updated just now');
});

test('a slow board does not hold the pill back from its new state', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(0), linear: fresh(0) })), { onBoard: mock.fn(() => new Promise(() => {})) });
  t.api.load(); // never settles: the board never finishes showing
  await settle();
  assert.equal(t.text.textContent, 'Updated just now', 'the pill does not wait for the board to show');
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

test('a refresh that fails before the first board is visible, not "Building the board"', async () => {
  const t = setup((url, init) => (init?.method === 'POST'
    ? reply({ error: 'The board could not be built.' }, 500)
    : reply(null, 503)));
  await t.api.load();
  assert.equal(t.text.textContent, 'Building the board…');
  t.refresh.dispatchEvent(new FakeEvent('click'));
  await settle();
  assert.equal(t.box.dataset.tone, 'warn');
  assert.equal(t.text.textContent, 'Refresh failed. The board could not be built.');
});

test('a failed refresh stays until a newer board arrives, not a load of the same board', async () => {
  let board = boardOf({ github: fresh(2), linear: fresh(2) }, undefined, 60);
  const t = setup((url, init) => (init?.method === 'POST' ? reply({ error: 'The board could not be built.' }, 500) : reply(board)));
  await t.api.load();
  t.refresh.dispatchEvent(new FakeEvent('click'));
  await settle();
  assert.equal(t.box.dataset.tone, 'warn');
  await t.api.load();
  assert.equal(t.box.dataset.tone, 'warn', 'the same board, built before the failure, does not clear it');
  assert.equal(t.text.textContent, 'Refresh failed. The board could not be built.');
  board = boardOf({ github: fresh(2), linear: fresh(2) }, undefined, 0);
  await t.api.load();
  assert.equal(t.box.dataset.tone, 'ok');
  assert.equal(t.text.textContent, 'Updated 2 min ago');
});

test('a failed refresh is cleared by a successful refresh, too', async () => {
  let refreshOk = false;
  const t = setup((url, init) => {
    if (init?.method !== 'POST') return reply(boardOf({ github: fresh(2), linear: fresh(2) }, undefined, 60));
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

test('an answer that cannot be read keeps the board shown, and the button comes back', async () => {
  const t = setup((url, init) => (init?.method === 'POST' ? unreadable() : reply(boardOf({ github: fresh(2), linear: fresh(2) }))));
  await t.api.load();
  t.refresh.dispatchEvent(new FakeEvent('click'));
  await settle();
  assert.equal(t.onBoard.mock.callCount(), 1, 'the board shown stays');
  assert.equal(t.refresh.getAttribute('aria-disabled'), 'false');
  assert.equal(t.box.classList.contains('busy'), false);
  assert.equal(t.box.dataset.tone, 'warn');
  assert.equal(t.text.textContent, SERVER_DOWN);
  mock.timers.tick(10_000);
  assert.equal(t.text.textContent, SERVER_DOWN, 'the age ticks on without an error');
});

test('a load whose answer cannot be read keeps the board shown', async () => {
  let n = 0;
  const t = setup(() => (++n === 1 ? reply(boardOf({ github: fresh(2), linear: fresh(2) })) : unreadable()));
  await t.api.load();
  await t.api.load();
  assert.equal(t.onBoard.mock.callCount(), 1);
  assert.equal(t.text.textContent, SERVER_DOWN);
  mock.timers.tick(10_000);
});

test('the pill opens its details with a click, and Escape closes them, with aria-expanded to match', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  assert.equal(t.pill.getAttribute('aria-expanded'), 'false');
  assert.equal(t.pill.getAttribute('aria-controls'), t.details.id);
  // Enter and Space on a button send a click too, so one click handler covers all three.
  t.pill.dispatchEvent(new FakeEvent('click'));
  assert.equal(t.pill.getAttribute('aria-expanded'), 'true');
  assert.equal(t.box.classList.contains('open'), true);
  escape(t);
  assert.equal(t.pill.getAttribute('aria-expanded'), 'false');
  assert.equal(t.box.classList.contains('open'), false);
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

test('the pill is the status root, with the status class only, so it never takes a card chip style', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  assert.equal(t.box.className, 'board-status');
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

test('the view switch is two links in the pill box, Me to / and Team to /?view=team', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  const anchors = anchorsOf(t.chrome);
  assert.deepEqual(anchors.map((a) => [a.textContent, a.getAttribute('href')]), [['Me', '/'], ['Team', '/?view=team']]);
});

test('the link of the view on screen is marked aria-current="page", and the other is not', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })), { view: 'team' });
  await t.api.load();
  assert.deepEqual(anchorsOf(t.chrome).map((a) => a.getAttribute('aria-current')), [null, 'page']);
});

test('the Me view marks Me as the page, and Team has no mark', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  assert.deepEqual(anchorsOf(t.chrome).map((a) => a.getAttribute('aria-current')), ['page', null]);
});

test('the view switch is outside the hover box, so moving onto it does not open the details', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  await t.api.load();
  assert.deepEqual(anchorsOf(t.box), [], 'no link inside the box that opens the details on hover');
  assert.equal(anchorsOf(t.chrome).length, 2, 'both links are in the chrome the canvas keeps clear of');
});

test('the room the canvas keeps clear is the chrome, with the switch in it', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: fresh(2) })));
  t.chrome.getBoundingClientRect = () => ({ left: 12, top: 12, width: 230, height: 34, right: 242, bottom: 46 });
  await t.api.load();
  assert.deepEqual(t.api.rect(), { x: 12, y: 12, width: 230, height: 34 });
});

test('the sky reads the nodes of the view on screen: an empty Team board says so, though Me has cards', async () => {
  const t = setup(() => reply(boardOf({ github: fresh(2), linear: failing(null, 'HTTP 503') }, [{ id: 'pr:acme/rocket#101' }], 0, [])), { view: 'team' });
  await t.api.load();
  assert.equal(t.sky.hidden, false);
  assert.match(t.sky.textContent, /^All quiet here: nothing on the board right now\./);
});

test('a body with no views is not a board: after a good empty board, the page keeps the board it has', async () => {
  let body = boardOf({ github: fresh(2), linear: fresh(2) }, []);
  const t = setup(() => reply(body));
  await t.api.load();
  assert.equal(t.onBoard.mock.callCount(), 1, 'the first good board is shown');
  assert.match(t.sky.textContent, /^All quiet here/, 'the empty board says so');
  body = { builtAt: minsAgo(0), sources: { github: fresh(2), linear: fresh(2) }, nodes: [] };
  await t.api.load();
  assert.equal(t.onBoard.mock.callCount(), 1, 'the malformed body is not shown in its place');
  assert.equal(t.sky.hidden, false, 'the empty board message is still on screen');
  assert.match(t.sky.textContent, /^All quiet here/, 'it is still the first board, not a cleared one');
});

test('the details hang from the chrome, so they open below both rows of the pill and switch', () => {
  const css = readFileSync(new URL('../../web/css/status.css', import.meta.url), 'utf8');
  const rule = css.match(/\.board-status \{[^}]*\}/)[0];
  assert.doesNotMatch(rule, /position:\s*relative/, 'the box is not the containing block of the details');
});
