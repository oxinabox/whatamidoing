import { clearInterval, setInterval } from 'node:timers';
import process from 'node:process';

// Holds the latest board. Each source keeps its last good snapshot when a load
// throws, and a refresh that starts while another is running joins it. A build
// that throws rejects the refresh and keeps the last good board.
export function createStore({ loadGithub, loadLinear, build, intervalMs }) {
  let board = null;
  const snapshots = { github: null, linear: null };
  const errors = { github: null, linear: null };
  let inFlight = null;

  async function load(name, loader) {
    try {
      snapshots[name] = await loader();
      errors[name] = null;
    } catch (error) {
      // A failure keeps the last data and its time, but not a notice: the error is what the page should say.
      if (snapshots[name]?.notice !== undefined) {
        snapshots[name] = { ...snapshots[name] };
        delete snapshots[name].notice;
      }
      errors[name] = error instanceof Error ? error.message : String(error);
    }
  }

  function refresh() {
    if (!inFlight) {
      inFlight = (async () => {
        await Promise.all([load('github', loadGithub), load('linear', loadLinear)]);
        board = build({
          github: snapshots.github,
          linear: snapshots.linear,
          errors: { ...errors },
          now: new Date().toISOString(),
        });
      })().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  // A failed timed build is logged here, with only the error name: the message can carry board data.
  const logFailure = (error) => {
    process.stderr.write(`Could not build the board (${error?.name ?? 'unknown error'}). Showing the last good one.\n`);
  };
  // unref: the timer alone must not keep a failed launch from exiting.
  const timer = intervalMs ? setInterval(() => refresh().catch(logFailure), intervalMs) : null;
  timer?.unref();

  return {
    getBoard: () => board,
    refresh,
    stop: () => clearInterval(timer),
  };
}
