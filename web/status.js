// The status pill, top left: how old the board is, and what is failing. It makes the page's calls to the board's
// server and draws every message as text. A failure shows on the pill without a hover. A screen reader hears a change
// to or from a failure, never the age counting on.
const NAMES = { github: 'GitHub', linear: 'Linear' };
const NOUNS = { github: 'pull requests', linear: 'tickets' };
const SOURCES = ['github', 'linear'];
const SERVER_DOWN = "The board's server has stopped. Start it again in your terminal.";
const NO_CYCLE = 'No active cycle in Linear right now';
const TICK_MS = 10_000; // the age text counts on this often, with no fetch
const RETRY_MS = 2_000; // a 503 means the first board is still being built: ask again soon

const pad = (n) => String(n).padStart(2, '0');

export function clockOf(iso) {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// The age of a time in short steps: "just now", "2 min ago", "3 h ago", "2 d ago".
export function ago(iso, now) {
  const min = Math.floor((now - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 1440) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} d ago`;
}

// One sentence per failing source. When both fail, both are said.
export function failures(sources) {
  return SOURCES.filter((s) => sources[s].error).map((s) => {
    const at = sources[s].fetchedAt;
    const tail = at ? `Showing ${NOUNS[s]} from ${clockOf(at)}.` : `No ${NOUNS[s]} yet.`;
    return `${NAMES[s]} isn't answering. ${tail}`;
  });
}

// The oldest snapshot time: everything on the board is at least this fresh.
function oldestOf(board) {
  const times = SOURCES.map((s) => board.sources[s].fetchedAt).filter(Boolean);
  return times.length ? times.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : board.builtAt;
}

function lineOf(name, source, now) {
  if (name === 'linear' && source.noCycle) return `${NAMES[name]}: no active cycle`;
  return source.fetchedAt ? `${NAMES[name]}: updated ${ago(source.fetchedAt, now)}` : `${NAMES[name]}: no data yet`;
}

// What the pill, its details and the sky say. Pure: the caller gives the state and the time.
export function statusOf({ board, down = false, refreshError = null }, now) {
  if (!board) return { tone: down ? 'warn' : 'ok', text: down ? SERVER_DOWN : 'Building the board…', lines: [], errors: [], sky: null };
  const { sources } = board;
  const problems = failures(sources);
  if (refreshError) problems.push(`Refresh failed. ${refreshError}`);
  const noCycle = sources.linear.noCycle === true;
  const reason = problems.join(' ') || (noCycle ? `${NO_CYCLE}.` : '');
  const shown = problems.join(' ') || (noCycle ? NO_CYCLE : `Updated ${ago(oldestOf(board), now)}`);
  return {
    tone: down || problems.length ? 'warn' : 'ok',
    text: down ? SERVER_DOWN : shown,
    lines: SOURCES.map((s) => lineOf(s, sources[s], now)),
    errors: SOURCES.map((s) => sources[s].error).filter(Boolean),
    sky: board.nodes.length ? null : `All quiet here: nothing on the board right now.${reason ? ` ${reason}` : ''}`,
  };
}

// The page's status: the pill, the sky line and the calls to the board's server. `onBoard` gets every new board.
export function createStatus({ doc = document, fetch: get = globalThis.fetch, onBoard }) {
  const state = { board: null, down: false, busy: false, refreshError: null };
  let retry = null;
  let announced = '';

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
