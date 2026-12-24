import { readFile } from 'node:fs/promises';

// Shape of the Linear snapshot, as in docs/data-shapes.md. A rule is a predicate,
// a plain object of field rules, or one of nullable / list / optional.
const str = (v) => typeof v === 'string';
const bool = (v) => typeof v === 'boolean';
const date = (v) => str(v) && !Number.isNaN(Date.parse(v));
const int = (v) => Number.isInteger(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Any non-empty string: Linear adds state types (such as backlog) that we must not refuse.
const statusType = (v) => str(v) && v.length > 0;
const nullable = (rule) => ({ nullable: rule });
const list = (rule) => ({ list: rule });
const optional = (rule) => ({ optional: rule });
// Kept when the answer has it, and may be missing: a snapshot saved before the field existed.
const whenPresent = (rule) => ({ whenPresent: rule });

const status = { name: str, type: statusType };
const ticketRef = { id: str, identifier: str, title: str, url: str, state: status };
const issue = {
  id: str,
  identifier: str,
  title: str,
  url: str,
  description: str,
  priority: int,
  priorityLabel: str,
  estimate: nullable(num),
  dueDate: nullable(str),
  updatedAt: str,
  state: status,
  assignee: nullable({ id: str, name: str, displayName: str, avatarUrl: nullable(str) }),
  labels: { nodes: list({ name: str, color: str, parent: whenPresent(nullable({ name: str })) }) },
  project: nullable({ name: str }),
  relations: optional(nullable({ nodes: list(obj) })),
  inverseRelations: { nodes: list({ type: str, issue: ticketRef }) },
  attachments: { nodes: list({ sourceType: str, title: str, url: str }) },
};
export const schema = {
  fetchedAt: date,
  source: str,
  data: {
    viewer: { id: str, name: str },
    cycle: { id: str, name: str, number: int, startsAt: str, endsAt: str },
    issues: { nodes: list(issue) },
  },
};

// A snapshot that says Linear had nothing to show: a notice and no data.
const noticeSchema = { fetchedAt: date, source: str, notice: str };

// The one check for a Linear snapshot, from a saved file or from Linear. It has a notice or data, never both.
export function checkSnapshot(source, value, top = 'the top level') {
  if (value?.notice === undefined) {
    check(source, value, schema, '', top);
    return;
  }
  check(source, value, noticeSchema, '', top);
  if (value.data !== undefined) fail(source, top, 'has both a notice and data, and must have one or the other');
}

// The paging fields of one connection, as Linear's answers give them.
export const pageRule = { nodes: list(obj), pageInfo: { hasNextPage: bool, endCursor: nullable(str) } };

const fail = (source, where, what) => {
  throw new Error(`${source} has the wrong shape: ${where} ${what}`);
};

// `top` is what the caller calls the whole value, used in messages when `where` is empty.
const check = (source, value, rule, where, top) => {
  if (typeof rule === 'function') {
    if (!rule(value)) fail(source, where || top, 'is missing or has the wrong type');
    return;
  }
  if ('nullable' in rule) {
    if (value !== null) check(source, value, rule.nullable, where, top);
    return;
  }
  if ('optional' in rule) {
    if (value !== undefined) check(source, value, rule.optional, where, top);
    return;
  }
  if ('whenPresent' in rule) {
    if (value !== undefined) check(source, value, rule.whenPresent, where, top);
    return;
  }
  if ('list' in rule) {
    if (!Array.isArray(value)) fail(source, where || top, 'should be a list');
    value.forEach((item, i) => check(source, item, rule.list, `${where}[${i}]`, top));
    return;
  }
  if (!obj(value)) fail(source, where || top, 'should be an object');
  for (const [key, sub] of Object.entries(rule)) {
    check(source, value[key], sub, where ? `${where}.${key}` : key, top);
  }
};

// Throws an Error that names `source` and the first field that is wrong. The rule defaults to the snapshot.
export function checkShape(source, value, rule = schema, where = '', top = where || 'the top level') {
  check(source, value, rule, where, top);
}

// Copies only the fields `rule` names. A field the answer lacks stays out, so checkShape reports it.
// Optional fields are never copied, so an answer cannot slip in one we did not ask for.
export function pick(raw, rule) {
  if (typeof rule === 'function') return raw;
  if ('nullable' in rule) return raw === null ? null : pick(raw, rule.nullable);
  if ('optional' in rule) return undefined;
  if ('whenPresent' in rule) return raw === undefined ? undefined : pick(raw, rule.whenPresent);
  if ('list' in rule) return Array.isArray(raw) ? raw.map((item) => pick(item, rule.list)) : raw;
  if (!obj(raw)) return raw;
  const out = {};
  for (const [key, sub] of Object.entries(rule)) {
    const value = pick(raw[key], sub);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export async function readLinear({ path }) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`Linear file not found: ${path}`);
    throw new Error(`Cannot read Linear file ${path}: ${err.message}`);
  }
  let snapshot;
  try {
    snapshot = JSON.parse(text);
  } catch {
    // Not err.message: Node quotes pieces of the file in it, and the file is private.
    throw new Error(`Linear file ${path} is not valid JSON`);
  }
  checkSnapshot(`Linear file ${path}`, snapshot, 'the file');
  return snapshot;
}
