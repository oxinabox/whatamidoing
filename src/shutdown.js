// Ctrl+C and TERM stop the board. The handlers stay installed, and every signal gets the same shutdown promise, so a
// second signal while git is still stopping cannot end the process before the git processes are gone.
export function installShutdown({ target, stop }) {
  let shutting = null;
  const handler = () => {
    shutting ??= stop();
    return shutting;
  };
  target.on('SIGINT', handler);
  target.on('SIGTERM', handler);
  return handler;
}
