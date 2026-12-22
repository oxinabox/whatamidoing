import { existsSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { createLinearLoader } from './sources/linear-api.js';

// Loads .env from the repo root, where variables already set in the environment win, then returns this run's
// Linear loader. A missing .env is fine. Call it before reading any other setting from the environment.
export function linearSource({ root, fetch = globalThis.fetch }) {
  const envPath = join(root, '.env');
  if (existsSync(envPath)) process.loadEnvFile(envPath);
  return createLinearLoader({
    apiKey: process.env.LINEAR_API_KEY,
    staticPath: join(root, 'data', 'linear.json'),
    fetch,
  });
}
