import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

// The entry point loads .env with process.loadEnvFile, which must leave a variable that is already set alone.
test('a key in the environment wins over the same name in .env, and .env fills in the rest', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'env-'));
  const path = join(dir, '.env');
  await writeFile(path, 'LINEAR_API_KEY=made-up-file-key\nWHATAMIDOING_ORG=made-up-org\n');
  const before = process.env.LINEAR_API_KEY;
  t.after(() => {
    if (before === undefined) delete process.env.LINEAR_API_KEY;
    else process.env.LINEAR_API_KEY = before;
    delete process.env.WHATAMIDOING_ORG;
  });
  process.env.LINEAR_API_KEY = 'made-up-env-key';

  process.loadEnvFile(path);

  assert.equal(process.env.LINEAR_API_KEY, 'made-up-env-key');
  assert.equal(process.env.WHATAMIDOING_ORG, 'made-up-org');
});
