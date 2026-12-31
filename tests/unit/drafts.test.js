import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { keepDraft, startScript } from '../../web/js/store.js';

/** Its items are its own properties, as in a browser. */
class FakeStorage {
  getItem(key) {
    return Object.hasOwn(this, key) ? this[key] : null;
  }
  setItem(key, value) {
    if (value.length > 1000) throw new Error('full on purpose');
    this[key] = value;
  }
  removeItem(key) {
    delete this[key];
  }
}

const install = (storage) => Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
const saved = () =>
  Object.entries(localStorage)
    .filter(([key]) => key.startsWith('reverb.draft.'))
    .map(([, item]) => JSON.parse(item))
    .map(({ title, text, edited }) => ({ title, text, edited }));
beforeEach(() => install(new FakeStorage()));

test('each script has a draft, with everything that was typed in it', () => {
  const [a, b] = [startScript(), startScript()];
  keepDraft({ id: a.id, title: 'T', edited: 1 });
  keepDraft({ id: b.id, title: 'B', text: 'other', edited: 2 });
  keepDraft({ id: a.id, text: 'x', edited: 3 });
  assert.deepEqual(saved(), [{ title: 'T', text: 'x', edited: 3 }, { title: 'B', text: 'other', edited: 2 }]);
});

test('text that did not fit does not leave an older one behind', () => {
  const { id } = startScript();
  keepDraft({ id, title: 'T', text: 'old', edited: 1 });
  keepDraft({ id, text: 'new'.repeat(1000), edited: 2 });
  assert.deepEqual(saved(), [{ title: 'T', text: undefined, edited: 1 }]); // what it had of the title goes on
  keepDraft({ id, title: 'T!', edited: 3 });
  assert.deepEqual(saved(), [{ title: 'T!', text: undefined, edited: 3 }]);
});

test('a browser that does not allow it works without drafts', () => {
  const refuse = () => {
    throw new Error('refused on purpose');
  };
  install({ getItem: refuse, setItem: refuse, removeItem: refuse });
  keepDraft({ id: startScript().id, text: 'x', edited: 1 });
});
