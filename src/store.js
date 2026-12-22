import { clearInterval, setInterval } from 'node:timers';
import process from 'node:process';

// Holds the latest board. Each source keeps its last good snapshot when a load
// throws, and a refresh that starts while another is running joins it. A build
// that throws keeps the last good board and logs one line without private data.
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
      errors[name] = error instanceof Error ? error.message : String(error);
    }
  }

  function refresh() {
    if (!inFlight) {
      inFlight = (async () => {
        await Promise.all([load('github', loadGithub), load('linear', loadLinear)]);
        try {
          board = build({
            github: snapshots.github,
            linear: snapshots.linear,
            errors: { ...errors },
            now: new Date().toISOString(),
          });
        } catch (error) {
          // Only the error name: the message can carry board data.
          process.stderr.write(`Could not build the board (${error?.name ?? 'unknown error'}). Showing the last good one.\n`);
        }
      })().finally(() => {
        inFlight = null;
      });
    }
    return inFlight;
  }

  // unref: the timer alone must not keep a failed launch from exiting.
  const timer = intervalMs ? setInterval(refresh, intervalMs) : null;
  timer?.unref();

  return {
    getBoard: () => board,
    refresh,
    stop: () => clearInterval(timer),
  };
}
