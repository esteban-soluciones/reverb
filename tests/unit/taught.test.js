import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { actionOf, nameOf, taughtButtons, teach } from '../../web/js/input/taught.js';
import { getRemote, setRemote } from '../../web/js/settings.js';

beforeEach(() => {
  const saved = new Map();
  globalThis.localStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, String(value)),
  };
});

test('a taught button has its action until it is given another one', () => {
  teach('toggle', 'Enter');
  teach('up', 'PageUp');
  assert.deepEqual(taughtButtons(), { toggle: 'Enter', up: 'PageUp' });
  assert.equal(actionOf('PageUp'), 'up');
  teach('down', 'PageUp');
  assert.deepEqual(taughtButtons(), { toggle: 'Enter', down: 'PageUp' });
  assert.equal(actionOf('PageDown'), null);
  assert.equal(actionOf(''), null);
});

test('a button is called by what its key writes, when that is not what its place says', () => {
  teach('toggle', 'KeyQ', 'a');
  teach('up', 'KeyB', 'b');
  teach('down', 'PageDown');
  assert.equal(nameOf('toggle'), 'A');
  assert.equal(nameOf('up'), 'B');
  assert.equal(nameOf('down'), 'Page Down');
  assert.equal(nameOf('faster'), null);
  assert.deepEqual(getRemote().chars, { KeyQ: 'a' }, 'only what is needed is kept');
  teach('toggle', 'Enter');
  assert.equal('chars' in getRemote(), false, 'and only while it is');
});

test('damaged data gives the buttons that are still good', () => {
  for (const damaged of [
    { toggle: 7, up: '', down: 'PageDown', dance: 'KeyD', chars: 'x' },
    { toggle: null, up: ['PageUp'], down: 'PageDown', chars: { PageDown: 3 } },
    { down: 'PageDown', faster: 'PageDown', chars: null },
  ]) {
    setRemote(damaged);
    assert.deepEqual(taughtButtons(), { down: 'PageDown' }, JSON.stringify(damaged));
    assert.equal(nameOf('down'), 'Page Down');
  }
  teach('toggle', 'Enter');
  assert.deepEqual(getRemote(), { toggle: 'Enter', down: 'PageDown' });
});

test('a button called as something that every object has is only a button', () => {
  for (const id of ['constructor', 'toString', '__proto__']) {
    setRemote({ toggle: id });
    assert.equal(typeof nameOf('toggle'), 'string', id);
    teach('up', id, 'x');
    assert.equal(nameOf('up'), 'X', id);
  }
});
