import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL, fileURLToPath } from 'node:url';
import { readLinear } from '../src/sources/linear.js';

const fixturePath = fileURLToPath(new URL('./fixtures/linear.json', import.meta.url));
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const tempDir = await mkdtemp(join(tmpdir(), 'linear-reader-'));

const writeTemp = async (name, text) => {
  const path = join(tempDir, name);
  await writeFile(path, text);
  return path;
};

test('returns the fixture snapshot by value', async () => {
  const snapshot = await readLinear({ path: fixturePath });
  assert.deepEqual(snapshot, fixture);
});

test('a label group is null or has a name, and a label with no group field still reads', async () => {
  const grouped = JSON.parse(JSON.stringify(fixture));
  grouped.data.issues.nodes[0].labels.nodes.push({ name: 'x', color: '#000000', parent: { name: 'Triage' } });
  grouped.data.issues.nodes[0].labels.nodes.push({ name: 'y', color: '#000000', parent: null });
  const path = await writeTemp('groups.json', JSON.stringify(grouped));
  assert.deepEqual(await readLinear({ path }), grouped);
});

test('a label group that is not an object throws and says which field', async () => {
  const broken = JSON.parse(JSON.stringify(fixture));
  broken.data.issues.nodes[0].labels.nodes.push({ name: 'x', color: '#000000', parent: 'Triage' });
  const path = await writeTemp('bad-group.json', JSON.stringify(broken));
  await assert.rejects(readLinear({ path }), (err) => err instanceof Error
    && err.message.includes(path) && err.message.includes('parent'));
});

test('a missing file throws an Error that names the file', async () => {
  const path = join(tempDir, 'nope.json');
  await assert.rejects(readLinear({ path }), (err) => err instanceof Error
    && err.message.includes(path) && /not found/i.test(err.message));
});

test('bad JSON throws an Error that names the file', async () => {
  const path = await writeTemp('bad.json', '{ "fetchedAt": ');
  await assert.rejects(readLinear({ path }), (err) => err instanceof Error
    && err.message.includes(path) && /JSON/.test(err.message));
});

test('bad JSON error does not repeat text from the file', async () => {
  const path = await writeTemp('secret.json', 'SECRETWORD');
  await assert.rejects(readLinear({ path }), (err) => err instanceof Error
    && err.message.includes(path) && !err.message.includes('SECRETWORD'));
});

test('an unreadable fetchedAt throws and says which field', async () => {
  const broken = JSON.parse(JSON.stringify(fixture));
  broken.fetchedAt = 'not a date';
  const path = await writeTemp('bad-date.json', JSON.stringify(broken));
  await assert.rejects(readLinear({ path }), (err) => err instanceof Error
    && err.message.includes(path) && err.message.includes('fetchedAt'));
});

test('a missing top-level field throws and says which field', async () => {
  const broken = JSON.parse(JSON.stringify(fixture));
  delete broken.data.cycle;
  const path = await writeTemp('no-cycle.json', JSON.stringify(broken));
  await assert.rejects(readLinear({ path }), (err) => err instanceof Error
    && err.message.includes(path) && err.message.includes('data.cycle'));
});

test('a wrong type deep in an issue throws and says where', async () => {
  const broken = JSON.parse(JSON.stringify(fixture));
  broken.data.issues.nodes[0].state.type = 42;
  const path = await writeTemp('bad-type.json', JSON.stringify(broken));
  await assert.rejects(readLinear({ path }), (err) => err instanceof Error
    && err.message.includes(path) && err.message.includes('data.issues.nodes[0].state.type'));
});

test('a blocker in the backlog state is read', async () => {
  const withBacklog = JSON.parse(JSON.stringify(fixture));
  withBacklog.data.issues.nodes[0].inverseRelations.nodes[0].issue.state = { name: 'Backlog', type: 'backlog' };
  const path = await writeTemp('backlog.json', JSON.stringify(withBacklog));
  const snapshot = await readLinear({ path });
  assert.equal(snapshot.data.issues.nodes[0].inverseRelations.nodes[0].issue.state.type, 'backlog');
});

test('a status type the reader does not know is read', async () => {
  const future = JSON.parse(JSON.stringify(fixture));
  future.data.issues.nodes[1].state.type = 'someday';
  const path = await writeTemp('future-status.json', JSON.stringify(future));
  const snapshot = await readLinear({ path });
  assert.equal(snapshot.data.issues.nodes[1].state.type, 'someday');
});

test('an empty status type throws and says which field', async () => {
  const broken = JSON.parse(JSON.stringify(fixture));
  broken.data.issues.nodes[1].state.type = '';
  const path = await writeTemp('empty-status.json', JSON.stringify(broken));
  await assert.rejects(readLinear({ path }), /data\.issues\.nodes\[1\]\.state\.type/);
});

test('a missing status type throws and says which field', async () => {
  const broken = JSON.parse(JSON.stringify(fixture));
  delete broken.data.issues.nodes[1].state.type;
  const path = await writeTemp('missing-status.json', JSON.stringify(broken));
  await assert.rejects(readLinear({ path }), /data\.issues\.nodes\[1\]\.state\.type/);
});

test('a file holding null says the file should be an object, in those words', async () => {
  const path = await writeTemp('null.json', 'null');
  await assert.rejects(readLinear({ path }), (err) => err.message === `Linear file ${path} has the wrong shape: the file should be an object`);
});

test('a saved file with a notice and no data is valid, as Linear\'s no-active-cycle answer is', async () => {
  const notice = { fetchedAt: '2026-12-22T09:10:00.000Z', source: 'linear-api', notice: 'Linear has no active cycle right now.' };
  const path = await writeTemp('notice.json', JSON.stringify(notice));
  assert.deepEqual(await readLinear({ path }), notice);
});

test('a notice that is not a string throws and says which field', async () => {
  const notice = { fetchedAt: '2026-12-22T09:10:00.000Z', source: 'linear-api', notice: null };
  const path = await writeTemp('notice-null.json', JSON.stringify(notice));
  await assert.rejects(readLinear({ path }), (err) => err.message === `Linear file ${path} has the wrong shape: notice is missing or has the wrong type`);
});

test('a file with a notice and a data field is refused, whatever the data holds', async () => {
  const both = { fetchedAt: '2026-12-22T09:10:00.000Z', source: 'linear-api', notice: 'Linear has no active cycle right now.', data: {} };
  const path = await writeTemp('both.json', JSON.stringify(both));
  await assert.rejects(readLinear({ path }), (err) => err.message === `Linear file ${path} has the wrong shape: the file has both a notice and data, and must have one or the other`);
});

test('a file with neither data nor notice still throws and says the data is missing', async () => {
  const path = await writeTemp('neither.json', JSON.stringify({ fetchedAt: '2026-12-22T09:10:00.000Z', source: 'linear-api' }));
  await assert.rejects(readLinear({ path }), (err) => err.message.includes('data'));
});

test('a JSON array at the top level throws', async () => {
  const path = await writeTemp('array.json', '[]');
  await assert.rejects(readLinear({ path }), (err) => err instanceof Error
    && err.message.includes(path));
});
