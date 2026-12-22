import { readFile } from 'node:fs/promises';

// Shape of the Linear snapshot, as in docs/data-shapes.md. A rule is a predicate,
// a plain object of field rules, or one of nullable / list / optional.
const str = (v) => typeof v === 'string';
const date = (v) => str(v) && !Number.isNaN(Date.parse(v));
const int = (v) => Number.isInteger(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Any non-empty string: Linear adds state types (such as backlog) that we must not refuse.
const statusType = (v) => str(v) && v.length > 0;
const nullable = (rule) => ({ nullable: rule });
const list = (rule) => ({ list: rule });
const optional = (rule) => ({ optional: rule });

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
  labels: { nodes: list({ name: str, color: str }) },
  project: nullable({ name: str }),
  relations: optional(nullable({ nodes: list(obj) })),
  inverseRelations: { nodes: list({ type: str, issue: ticketRef }) },
  attachments: { nodes: list({ sourceType: str, title: str, url: str }) },
};
const schema = {
  fetchedAt: date,
  source: str,
  data: {
    viewer: { id: str, name: str },
    cycle: { id: str, name: str, number: int, startsAt: str, endsAt: str },
    issues: { nodes: list(issue) },
  },
};

const fail = (file, where, what) => {
  throw new Error(`Linear file ${file} has the wrong shape: ${where || 'the file'} ${what}`);
};

const check = (file, value, rule, where) => {
  if (typeof rule === 'function') {
    if (!rule(value)) fail(file, where, 'is missing or has the wrong type');
    return;
  }
  if ('nullable' in rule) {
    if (value !== null) check(file, value, rule.nullable, where);
    return;
  }
  if ('optional' in rule) {
    if (value !== undefined) check(file, value, rule.optional, where);
    return;
  }
  if ('list' in rule) {
    if (!Array.isArray(value)) fail(file, where, 'should be a list');
    value.forEach((item, i) => check(file, item, rule.list, `${where}[${i}]`));
    return;
  }
  if (!obj(value)) fail(file, where, 'should be an object');
  for (const [key, sub] of Object.entries(rule)) {
    check(file, value[key], sub, where ? `${where}.${key}` : key);
  }
};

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
  check(path, snapshot, schema, '');
  return snapshot;
}
