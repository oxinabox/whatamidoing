import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewOf, VIEWS } from '../../web/view.js';

test('the address picks the view: /?view=team is Team, and anything else is Me', () => {
  assert.equal(viewOf(''), 'me');
  assert.equal(viewOf('?view=team'), 'team');
  assert.equal(viewOf('?view=team&x=1'), 'team');
  assert.equal(viewOf('?view=me'), 'me');
  assert.equal(viewOf('?view=TEAM'), 'me');
  assert.equal(viewOf('?view='), 'me');
  assert.equal(viewOf('?view=other'), 'me');
  assert.equal(viewOf('?team'), 'me');
});

test('Me keeps its saved positions and its centre group; Team has its own key and its own centre', () => {
  assert.deepEqual(VIEWS.me, { centre: 'my-in-progress', storageKey: 'whatamievendoing.canvas.3' });
  assert.deepEqual(VIEWS.team, { centre: 'team-in-progress', storageKey: 'whatamievendoing.canvas.3.team' });
});
