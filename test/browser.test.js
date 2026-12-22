import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { browserEnv } from '../src/browser.js';

test('the browser opener gets the environment without the tokens', () => {
  const env = { PATH: '/usr/bin', HOME: '/home/made-up', DISPLAY: ':0', GITHUB_TOKEN: 'a', GH_TOKEN: 'b', LINEAR_API_KEY: 'c' };
  assert.deepEqual(browserEnv(env), { PATH: '/usr/bin', HOME: '/home/made-up', DISPLAY: ':0' });
  assert.equal(env.GITHUB_TOKEN, 'a');
});

test('a child process started with browserEnv cannot see the tokens', () => {
  const env = { ...process.env, GITHUB_TOKEN: 'made-up-a', GH_TOKEN: 'made-up-b', LINEAR_API_KEY: 'made-up-c' };
  const seen = execFileSync(process.execPath, ['-p', 'Object.keys(process.env).filter((k) => /^(GITHUB_TOKEN|GH_TOKEN|LINEAR_API_KEY)$/.test(k)).join()'], {
    env: browserEnv(env),
    encoding: 'utf8',
  });
  assert.equal(seen.trim(), '');
});
