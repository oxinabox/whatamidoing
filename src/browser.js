// Tokens the browser opener must never inherit, since it runs another program.
const secrets = ['GITHUB_TOKEN', 'GH_TOKEN', 'LINEAR_API_KEY'];

export function browserEnv(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !secrets.includes(name)));
}
