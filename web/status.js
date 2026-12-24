import { VIEW_LINKS } from './view.js';

// The status pill, top left (bottom left on a narrow window): how old the board is, and what is failing. It makes the
// page's calls to the board's server and draws every message as text. A failure shows on the pill without a hover.
// A screen reader hears a change to or from a failure, never the age counting on. Beside it, the view switch: Me or Team.
const NAMES = { github: 'GitHub', linear: 'Linear' };
const NOUNS = { github: 'pull requests', linear: 'tickets' };
const SOURCES = ['github', 'linear'];
const SERVER_DOWN = "The board's server has stopped. Start it again in your terminal.";
const TICK_MS = 10_000; // the age text counts on this often, with no fetch
const RETRY_MS = 2_000; // a 503 means the first board is still being built: ask again soon
const POLL_MS = 60_000; // the board is asked for again this often

const pad = (n) => String(n).padStart(2, '0');

const DAY = 86_400_000;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function clockOf(iso) {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const startOfDay = (ms) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

// When a time was, for a person: "14:05" today, "yesterday 14:05", "Monday 14:05" within a week, else "14 Dec 14:05".
export function whenOf(iso, now) {
  const days = Math.round((startOfDay(now) - startOfDay(Date.parse(iso))) / DAY);
  const hm = clockOf(iso);
  if (days <= 0) return hm;
  if (days === 1) return `yesterday ${hm}`;
  const d = new Date(iso);
  if (days < 7) return `${WEEKDAYS[d.getDay()]} ${hm}`;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`;
}

// The earliest of some ISO times.
const earliest = (times) => times.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a));

// The age of a time in short steps: "just now", "2 min ago", "3 h ago", "2 d ago".
export function ago(iso, now) {
  const min = Math.floor((now - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} d ago`;
}

// The failure sentences. One failing source gets its own sentence. When both fail, one sentence says so, with the
// older of the two times: everything shown is at least that old.
export function failures(sources, now) {
  const failing = SOURCES.filter((s) => sources[s].error);
  if (failing.length === 2) {
    const times = failing.map((s) => sources[s].fetchedAt).filter(Boolean);
    if (!times.length) return ["GitHub and Linear aren't answering, and there is nothing to show yet."];
    return [`GitHub and Linear aren't answering, so you're seeing the board from ${whenOf(earliest(times), now)}.`];
  }
  return failing.map((s) => {
    const at = sources[s].fetchedAt;
    const tail = at ? `Showing ${NOUNS[s]} from ${whenOf(at, now)}.` : `No ${NOUNS[s]} yet.`;
    return `${NAMES[s]} isn't answering. ${tail}`;
  });
}

// The oldest snapshot time: everything on the board is at least this fresh.
function oldestOf(board) {
  const times = SOURCES.map((s) => board.sources[s].fetchedAt).filter(Boolean);
  return times.length ? earliest(times) : board.builtAt;
}

function lineOf(name, source, now) {
  return source.fetchedAt ? `${NAMES[name]}: updated ${ago(source.fetchedAt, now)}` : `${NAMES[name]}: no data yet`;
}

// What the pill, its details and the sky say. Pure: the caller gives the state and the time.
// A notice is something to say that is not a failure (such as "no active cycle"): shown as text in the normal colour.
// A failure is what the pill names; a notice still shows in the details, even when another source is the failure.
export function statusOf({ board, view = 'me', down = false, refreshError = null }, now) {
  const sources = board?.sources ?? {};
  const problems = board ? failures(sources, now) : [];
  if (refreshError) problems.push(`Refresh failed. ${refreshError}`);
  const notices = SOURCES.map((s) => sources[s]?.notice).filter(Boolean);
  const errors = SOURCES.map((s) => sources[s]?.error).filter(Boolean);
  let text;
  if (down) text = SERVER_DOWN;
  else if (problems.length) text = problems.join(' ');
  else if (notices.length) text = notices.join(' ');
  else text = board ? `Updated ${ago(oldestOf(board), now)}` : 'Building the board…';
  const reason = problems.join(' ') || notices.join(' ');
  return {
    tone: down || problems.length ? 'warn' : 'ok',
    text,
    lines: board ? SOURCES.map((s) => lineOf(s, sources[s], now)) : [],
    notices,
    errors,
    sky: board && !board.views[view].nodes.length ? `All quiet here: nothing on the board right now.${reason ? ` ${reason}` : ''}` : null,
  };
}

// A board the page can show: a body that is cut short or is not a board is refused, so the old board stays. The view on
// screen must have its nodes, since the page reads them.
const checked = (board, view) => {
  if (!board?.sources || !Array.isArray(board.views?.[view]?.nodes)) throw new TypeError('not a board');
  return board;
};

// The page's status: the pill, the sky line and the calls to the board's server. `onBoard` gets every new board.
// `onResize` is called when the pill's size changes, so the canvas can move its hints clear of the new size.
// `pollMs` is how often the board is asked for again; 0 turns the poll off. `view` is the view on screen: "me" or "team".
export function createStatus({ doc = document, fetch: get = globalThis.fetch, onBoard, onResize = () => {}, pollMs = POLL_MS, view = 'me' }) {
  // decidedSeq is the number of the latest request that set `down`. Requests are numbered as they are sent.
  const state = { board: null, view, decidedSeq: 0, down: false, busy: false, refreshError: null };
  let sent = 0;
  let retry = null;
  let announced = '';
  let size = null;
  let detailsKey = '';
  // The details show while pinned (opened by a click or the keyboard) or while the pointer rests on the pill. Closing
  // them by hand also clears `hovering`, so hover does not reopen them until the pointer has left and come back.
  let pinned = false;
  let hovering = false;

  const make = (tag, className) => {
    const node = doc.createElement(tag);
    node.className = className;
    return node;
  };
  const para = (text, className) => {
    const p = make('p', className);
    p.textContent = text;
    return p;
  };

  const box = make('div', 'board-status');
  const pill = make('button', 'status-pill');
  pill.type = 'button';
  pill.setAttribute('aria-expanded', 'false');
  pill.setAttribute('aria-controls', 'status-details');
  pill.setAttribute('aria-describedby', 'status-details');
  const text = make('span', 'status-text');
  pill.append(text);
  const refreshBtn = make('button', 'status-refresh');
  refreshBtn.type = 'button';
  refreshBtn.title = 'Refresh the board';
  refreshBtn.setAttribute('aria-label', 'Refresh the board');
  const icon = make('span', 'status-icon');
  icon.textContent = '\u21bb';
  refreshBtn.append(icon);
  const details = make('div', 'status-details');
  details.id = 'status-details';
  const live = make('p', 'status-live');
  live.setAttribute('role', 'status');
  // The view switch: two plain links, so the page loads afresh. The view on screen is the page, and has no hover or click of its own.
  const switcher = make('nav', 'view-switch');
  switcher.setAttribute('aria-label', 'Board view');
  for (const [name, label, href] of VIEW_LINKS) {
    const link = make('a', 'view-link');
    link.setAttribute('href', href);
    link.textContent = label;
    if (name === view) link.setAttribute('aria-current', 'page');
    switcher.append(link);
  }
  // The switch is beside the box, not in it: the box is the hover area that opens the details, and a pointer moving onto
  // the switch must not open them. The chrome holds both, and is what the canvas keeps its hints clear of.
  box.append(pill, refreshBtn, details, live);
  const chrome = make('div', 'board-chrome');
  chrome.append(box, switcher);
  refreshBtn.addEventListener('click', refresh);

  // The look, the `open` class and aria-expanded all come from `showing()`, so they cannot disagree.
  // Enter and Space on the pill send a click, so one handler covers the keyboard and the mouse.
  const showing = () => pinned || hovering;
  const sync = () => {
    const open = showing();
    box.classList.toggle('open', open);
    pill.setAttribute('aria-expanded', String(open));
  };
  const closeByHand = () => {
    pinned = false;
    hovering = false;
    sync();
  };
  pill.addEventListener('click', () => {
    if (pinned) closeByHand();
    else { pinned = true; sync(); }
  });
  // Escape comes from anywhere on the page. It does not stop the event: the canvas uses Escape to cancel a drag.
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && showing()) closeByHand(); });
  box.addEventListener('pointerenter', () => { hovering = true; sync(); });
  box.addEventListener('pointerleave', () => { hovering = false; sync(); });

  const sky = make('div', 'status-sky');
  const skyText = make('p', '');
  sky.append(skyText);
  doc.body.prepend(chrome, sky);

  function render() {
    const v = statusOf(state, Date.now());
    box.dataset.tone = v.tone;
    box.classList.toggle('busy', state.busy);
    text.textContent = v.text;
    refreshBtn.setAttribute('aria-disabled', String(state.busy)); // not `disabled`: a disabled button drops its focus
    // The details are rebuilt only when their words change, so a tick does not touch them.
    const rows = [
      ...v.lines.map((s) => ['status-line', s]),
      ...v.notices.map((s) => ['status-notice', s]),
      ...v.errors.map((s) => ['status-error', s]),
    ];
    const key = JSON.stringify(rows);
    if (key !== detailsKey) {
      details.replaceChildren(...rows.map(([cls, s]) => para(s, cls)));
      detailsKey = key;
    }
    const said = v.tone === 'warn' ? v.text : '';
    if (said !== announced) live.textContent = said || 'Back to normal.';
    announced = said;
    sky.hidden = !v.sky;
    skyText.textContent = v.sky ?? '';
    const r = chrome.getBoundingClientRect();
    if (size &&(r.width !== size.width || r.height !== size.height)) onResize();
    size = { width: r.width, height: r.height };
  }
  render();
  setInterval(render, TICK_MS);
  if (pollMs) setInterval(load, pollMs);

  // One request: its number, and what came back.
  async function call(path, init) {
    const id = ++sent;
    try {
      const res = await get(path, init);
      if (res.status === 503) return { id, building: true };
      if (res.ok) return { id, board: checked(await res.json(), view) };
      const body = await res.json().catch(() => ({}));
      return { id, refused: body.error ?? 'The board could not be built.' };
    } catch {
      return { id, down: true };
    }
  }

  // Both calls end here, so one rule judges every answer. A board older than the one on screen is not taken, so
  // arrival order does not matter. A refresh's failure stays until a board strictly newer than the one on screen is
  // taken, or a refresh works. The server's state is decided only by a request that started after the last one that
  // decided it. Returns true when a board was taken.
  function land(r, refresh) {
    if (r.id > state.decidedSeq) {
      state.decidedSeq = r.id;
      state.down = Boolean(r.down) || (Boolean(r.refused) && !refresh);
    }
    if (refresh && r.refused) {
      state.refreshError = r.refused;
      return false;
    }
    if (refresh && r.board) state.refreshError = null; // a refresh works
    if (!r.board) return false;
    const at = Date.parse(r.board.builtAt);
    if (state.board && at < Date.parse(state.board.builtAt)) return false;
    if (!state.board || at > Date.parse(state.board.builtAt)) state.refreshError = null;
    state.board = r.board;
    return true;
  }

  async function load() {
    clearTimeout(retry);
    const r = await call('/api/board');
    const taken = land(r, false);
    if (r.building) retry = setTimeout(load, RETRY_MS);
    render();
    if (taken) await onBoard(r.board); // a board that fails to show rejects load(), as before
  }

  async function refresh() {
    if (state.busy) return;
    state.busy = true;
    render();
    const r = await call('/api/refresh', { method: 'POST' });
    state.busy = false;
    const taken = land(r, true);
    render(); // the button is free again here: a board still showing does not hold it
    if (taken) await onBoard(r.board);
  }

  // The pill's and the switch's place on screen, so the canvas keeps its hints clear of them.
  function rect() {
    const r = chrome.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }

  return { load, refresh, rect };
}
