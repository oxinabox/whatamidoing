import { readFile } from 'node:fs/promises';

// Reads config.json: which Linear labels and label groups the board hides. A name matches whole, ignoring case
// and the spaces at its ends. A missing file hides nothing; a broken one stops the start rather than hide nothing.
export const nameKey = (name) => name.trim().toLowerCase();

export const NOTHING_HIDDEN = { labels: new Set(), groups: new Set() };

const LIST_KEYS = ['hiddenLabels', 'hiddenLabelGroups'];

const fail = (path, what) => {
  throw new Error(`Hidden labels file ${path} ${what}`);
};

export async function readHidden({ path }) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return NOTHING_HIDDEN;
    throw new Error(`Cannot read hidden labels file ${path}: ${err.code ?? 'unknown error'}`);
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    // Not err.message: Node quotes pieces of the file in it.
    fail(path, 'is not valid JSON');
  }
  if (config === null || typeof config !== 'object' || Array.isArray(config)) fail(path, 'must hold one JSON object');
  for (const key of Object.keys(config)) {
    if (!LIST_KEYS.includes(key)) fail(path, `has an unknown key "${key}"`);
  }
  const [labels, groups] = LIST_KEYS.map((key) => {
    const list = key in config ? config[key] : [];
    if (!Array.isArray(list) || !list.every((item) => typeof item === 'string')) {
      fail(path, `has a bad "${key}": it must be a list of strings`);
    }
    return new Set(list.map(nameKey));
  });
  return { labels, groups };
}
