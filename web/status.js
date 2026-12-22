// The status pill, top left: how old the board is, and what is failing. It makes the page's calls to the board's
// server and draws every message as text. A failure shows on the pill without a hover. A screen reader hears a change
// to or from a failure, never the age counting on.
const NAMES = { github: 'GitHub', linear: 'Linear' };
const NOUNS = { github: 'pull requests', linear: 'tickets' };
const SOURCES = ['github', 'linear'];
const SERVER_DOWN = "The board's server has stopped. Start it again in your terminal.";
const TICK_MS = 10_000; // the age text counts on this often, with no fetch
const RETRY_MS = 2_000; // a 503 means the first board is still being built: ask again soon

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
    if (!times.length) return ["GitHub and Linear aren't answering. Nothing to show yet."];
    return [`GitHub and Linear aren't answering. Showing the board from ${whenOf(earliest(times), now)}.`];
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
export function statusOf({ board, down = false, refreshError = null }, now) {
  if (!board) return { tone: down ? 'warn' : 'ok', text: down ? SERVER_DOWN : 'Building the board…', lines: [], errors: [], sky: null };
  const { sources } = board;
  const problems = failures(sources, now);
  if (refreshError) problems.push(`Refresh failed. ${refreshError}`);
  const notice = SOURCES.map((s) => sources[s].notice).find(Boolean) ?? '';
  const reason = problems.join(' ') || notice;
  const shown = problems.join(' ') || notice || `Updated ${ago(oldestOf(board), now)}`;
  return {
    tone: down || problems.length ? 'warn' : 'ok',
    text: down ? SERVER_DOWN : shown,
    lines: SOURCES.map((s) => lineOf(s, sources[s], now)),
    errors: SOURCES.map((s) => sources[s].error).filter(Boolean),
    sky: board.nodes.length ? null : `All quiet here: nothing on the board right now.${reason ? ` ${reason}` : ''}`,
  };
}

// The page's status: the pill, the sky line and the calls to the board's server. `onBoard` gets every new board.
// `onResize` is called when the pill's size changes, so the canvas can move its hints clear of the new size.
export function createStatus({ doc = document, fetch: get = globalThis.fetch, onBoard, onResize = () => {} }) {
  const state = { board: null, down: false, busy: false, refreshError: null };
  let retry = null;
  let announced = '';
  let size = null;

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
  box.append(pill, refreshBtn, details, live);
  refreshBtn.addEventListener('click', refresh);

  const sky = make('div', 'status-sky');
  const skyText = make('p', '');
  sky.append(skyText);
  doc.body.prepend(box, sky);

  function render() {
    const v = statusOf(state, Date.now());
    box.dataset.tone = v.tone;
    box.classList.toggle('busy', state.busy);
    text.textContent = v.text;
    refreshBtn.disabled = state.busy;
    details.replaceChildren(...v.lines.map((s) => para(s, 'status-line')), ...v.errors.map((s) => para(s, 'status-error')));
    const said = v.tone === 'warn' ? v.text : '';
    if (said !== announced) live.textContent = said || 'Back to normal.';
    announced = said;
    sky.hidden = !v.sky;
    skyText.textContent = v.sky ?? '';
    const r = box.getBoundingClientRect();
    if (size && (r.width !== size.width || r.height !== size.height)) onResize();
    size = { width: r.width, height: r.height };
  }
  render();
  setInterval(render, TICK_MS);

  async function load() {
    clearTimeout(retry);
    let board;
    try {
      const res = await get('/api/board');
      if (res.status === 503) {
        state.down = false;
        retry = setTimeout(load, RETRY_MS);
        return render();
      }
      if (!res.ok) throw new Error(`board ${res.status}`);
      board = await res.json();
    } catch {
      state.down = true;
      return render();
    }
    state.board = board;
    state.down = false;
    state.refreshError = null; // a good board clears an old refresh failure, from either call
    render();
    onBoard(board);
  }

  async function refresh() {
    if (state.busy) return;
    state.busy = true;
    render();
    let board = null;
    try {
      const res = await get('/api/refresh', { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      state.down = false;
      if (res.ok) {
        board = body;
        state.refreshError = null;
      } else {
        state.refreshError = body.error ?? 'The board could not be refreshed.';
      }
    } catch {
      state.down = true;
    }
    state.busy = false;
    if (board) state.board = board;
    render();
    if (board) onBoard(board);
  }

  // The pill's place on screen, so the canvas keeps its hints clear of it.
  function rect() {
    const r = box.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }

  return { load, refresh, rect };
}
