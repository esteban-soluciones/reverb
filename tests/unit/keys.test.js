import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setLang } from '../../web/js/i18n.js';
import { isModifier, keyId, keyName, mediaAsk, PressFilter, rawId, teachable, usualAction } from '../../web/js/input/keys.js';

afterEach(() => setLang('en'));

test('names a key by its place, whatever the keyboard writes with it', () => {
  assert.equal(keyId({ code: 'KeyQ', key: 'a', keyCode: 65 }), 'KeyQ');
  assert.equal(keyId({ code: 'KeyB', key: 'B', shiftKey: true }), 'Shift+KeyB');
  assert.equal(rawId({ code: 'KeyB', key: 'B', shiftKey: true }), 'KeyB');
});

test('names a key without a code', () => {
  assert.equal(keyId({ code: '', key: 'PageUp' }), 'key:PageUp');
  assert.equal(keyId({ code: 'Unidentified', key: 'PageUp', shiftKey: true }), 'Shift+key:PageUp');
  assert.equal(keyId({ code: '', key: 'Unidentified', keyCode: 179 }), 'num:179');
  assert.equal(keyId({ code: '', key: 'Unidentified', keyCode: 0 }), '');
  assert.equal(keyId({ code: '', key: 'Unidentified', keyCode: 0, shiftKey: true }), '');
});

test('the usual keys work without being taught', () => {
  const actions = { ' ': 'toggle', Enter: 'toggle', PageUp: 'up', PageDown: 'down', ArrowUp: null, F5: null, a: null };
  for (const [key, action] of Object.entries(actions)) assert.equal(usualAction({ code: 'X', key }), action, key);
});

test('a media key says what it asks for, by its name or its place, and no other key does', () => {
  assert.equal(mediaAsk({ key: 'MediaPlayPause', code: '' }), 'toggle');
  assert.equal(mediaAsk({ key: 'Unidentified', code: 'MediaPause' }), 'toggle');
  assert.equal(mediaAsk({ key: 'MediaTrackNext', code: 'MediaTrackNext' }), 'next');
  assert.equal(mediaAsk({ key: 'MediaTrackPrevious' }), 'previous');
  for (const key of [' ', 'Enter', 'PageDown', 'MediaStop']) assert.equal(mediaAsk({ key, code: key }), null, key);
});

test('the media key plays without being taught', () =>
  assert.equal(usualAction({ code: 'MediaPlayPause', key: 'MediaPlayPause' }), 'toggle'));

test('a key with a code and no name is still a usual one', () => {
  assert.equal(usualAction({ code: 'PageDown', key: 'Unidentified' }), 'down');
  assert.equal(usualAction({ code: 'Space', key: '' }), 'toggle');
  assert.equal(usualAction({ code: 'Enter', key: 'a' }), null, 'a name wins over the place');
});

test('with Shift, Ctrl, Alt or Cmd a usual key is another thing', () => {
  for (const held of ['shiftKey', 'ctrlKey', 'altKey', 'metaKey']) {
    assert.equal(usualAction({ code: 'Enter', key: 'Enter', [held]: true }), null, held);
  }
});

test('Ctrl combinations and Esc cannot be taught', () => {
  assert.equal(teachable({ code: 'KeyB', key: 'b', ctrlKey: true }), 'combo');
  assert.equal(teachable({ code: 'KeyB', key: 'b', altKey: true }), 'combo');
  assert.equal(teachable({ code: 'KeyB', key: 'b', metaKey: true }), 'combo');
  assert.equal(teachable({ code: 'Escape', key: 'Escape' }), 'taken');
});

test('nor the keys that the browser and the keyboard need', () => {
  for (const [code, key] of [
    ['', 'Escape'],
    ['CapsLock', 'Escape'],
    ['Tab', 'Tab'],
    ['BrowserBack', 'BrowserBack'],
    ['', 'BrowserHome'],
    ['', 'GoBack'],
    ['ShiftLeft', 'Shift'],
  ]) {
    assert.equal(teachable({ code, key }), 'taken', code || key);
    assert.equal(teachable({ code, key, shiftKey: true }), 'taken', `Shift and ${code || key}`);
  }
});

test('any other button can be taught, if it can be told apart', () => {
  for (const event of [
    { code: 'KeyB', key: 'b' },
    { code: 'KeyB', key: 'B', shiftKey: true },
    { code: 'F5', key: 'F5' },
    { code: 'AudioVolumeUp', key: 'AudioVolumeUp' },
    { code: '', key: 'PageUp' },
    { code: '', key: 'Unidentified', keyCode: 179 },
  ]) {
    assert.equal(teachable(event), 'ok', JSON.stringify(event));
  }
  assert.equal(teachable({ code: '', key: 'Unidentified', keyCode: 0 }), 'unknown');
  assert.equal(teachable({ code: 'Unidentified', key: '' }), 'unknown');
  // What Android sends for any key that its on-screen keyboard is dealing with.
  assert.equal(teachable({ code: '', key: 'Unidentified', keyCode: 229 }), 'unknown');
  assert.equal(teachable({ code: '', key: 'Process', keyCode: 229 }), 'unknown');
  assert.equal(teachable({ code: 'KeyB', key: 'Process', keyCode: 229 }), 'ok', 'the place says which one it is');
});

test('tells the keys that only go with others', () => {
  for (const key of ['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']) assert.equal(isModifier({ key }), true, key);
  for (const key of ['Enter', 'a', 'F5', 'Unidentified']) assert.equal(isModifier({ key }), false, key);
});

test('says a button in plain words, in both languages', () => {
  const names = {
    Space: ['Space', 'Espacio'],
    'key: ': ['Space', 'Espacio'],
    Enter: ['Enter', 'Enter'],
    NumpadEnter: ['Enter', 'Enter'],
    PageUp: ['Page Up', 'Página arriba'],
    'key:PageUp': ['Page Up', 'Página arriba'],
    KeyB: ['B', 'B'],
    'key:b': ['B', 'B'],
    Digit4: ['4', '4'],
    'Shift+KeyB': ['Shift + B', 'Shift + B'],
    F5: ['F5', 'F5'],
    BracketLeft: ['Bracket Left', 'Bracket Left'],
    'num:179': ['Button 179', 'Botón 179'],
    'key:.': ['Period', 'Punto'],
    'key:constructor': ['constructor', 'constructor'],
  };
  for (const [i, lang] of ['en', 'es'].entries()) {
    setLang(lang);
    for (const [id, expected] of Object.entries(names)) assert.equal(keyName(id), expected[i], `${id} in ${lang}`);
  }
});

test('says what the person sees on their keyboard, when it is known', () => {
  assert.equal(keyName('KeyQ', 'a'), 'A');
  assert.equal(keyName('Semicolon', 'ñ'), 'Ñ');
  assert.equal(keyName('Shift+Semicolon', 'Ñ'), 'Shift + Ñ');
  assert.equal(keyName('NumpadDecimal', '.'), 'Period');
  assert.equal(keyName('Space', ' '), 'Space');
});

test('every name it gives exists', (t) => {
  const missing = t.mock.method(console, 'error', () => {});
  const ids =
    'Escape ArrowUp ArrowDown ArrowLeft ArrowRight PageDown MediaPlayPause MediaPlay MediaPause MediaStop MediaTrackNext ' +
    'MediaTrackPrevious MediaRewind MediaFastForward AudioVolumeUp AudioVolumeDown AudioVolumeMute ContextMenu ' +
    'Backspace Delete Insert Home End Period Comma key:,';
  for (const id of ids.split(' ')) assert.doesNotMatch(keyName(id), /\.key\./, id);
  assert.equal(missing.mock.callCount(), 0);
});

test('two different keys within 150 ms are one press', () => {
  const f = new PressFilter();
  assert.equal(f.down('Enter', 'Enter', false, 0), 'press');
  assert.equal(f.down('AudioVolumeUp', 'AudioVolumeUp', false, 100), 'second');
  assert.equal(f.down('PageDown', 'PageDown', false, 400), 'press');
});

test('from 150 ms on, another key is another press', () => {
  const f = new PressFilter();
  f.down('Enter', 'Enter', false, 0);
  assert.equal(f.down('PageDown', 'PageDown', false, 150), 'press');
});

test('a held button counts once', () => {
  const f = new PressFilter();
  f.down('Enter', 'Enter', false, 0);
  assert.equal(f.down('Enter', 'Enter', true, 500), 'held');
  assert.equal(f.down('Enter', 'Enter', true, 530), 'held');
  f.up('Enter', 560);
  assert.equal(f.down('Enter', 'Enter', false, 900), 'press');
});

test('a remote that repeats the whole press is still one', () => {
  const f = new PressFilter();
  f.down('Enter', 'Enter', false, 0);
  f.up('Enter', 20);
  assert.equal(f.down('Enter', 'Enter', false, 60), 'echo');
  // For as long as it goes on.
  for (let now = 100; now < 2000; now += 100) assert.equal(f.down('Enter', 'Enter', false, now), 'echo');
  assert.equal(f.down('Enter', 'Enter', false, 2300), 'press');
});

test('repeating the second key of a press does not make it an action', () => {
  const f = new PressFilter();
  assert.equal(f.down('Enter', 'Enter', false, 0), 'press');
  for (let now = 20; now < 1000; now += 100) {
    assert.equal(f.down('AudioVolumeUp', 'AudioVolumeUp', false, now), 'second');
    f.up('AudioVolumeUp', now + 40);
  }
  assert.equal(f.down('AudioVolumeUp', 'AudioVolumeUp', false, 1300), 'press', 'on its own it is a press again');
});

test('nor does the keyboard repeating it while the button is held', () => {
  const f = new PressFilter();
  assert.equal(f.down('Enter', 'Enter', false, 0), 'press');
  assert.equal(f.down('PageDown', 'PageDown', false, 10), 'second');
  for (let now = 510; now < 1000; now += 30) assert.equal(f.down('PageDown', 'PageDown', true, now), 'second');
  f.up('PageDown', 1000);
  assert.equal(f.down('PageDown', 'PageDown', false, 1500), 'press');
  assert.equal(f.down('PageDown', 'PageDown', true, 2000), 'held');
});

test('the second key does not hold back a third button', () => {
  const f = new PressFilter();
  assert.equal(f.down('Enter', 'Enter', false, 0), 'press');
  assert.equal(f.down('AudioVolumeUp', 'AudioVolumeUp', false, 100), 'second');
  assert.equal(f.down('PageDown', 'PageDown', false, 200), 'press');
});

test('a key that does nothing, left out by the caller, does not take the place of the one that works', () => {
  const f = new PressFilter();
  const heard = [];
  // As `remote.js` has to do it: first whether the key has an action, and only then the filter.
  const press = (code, now) => usualAction({ code, key: code }) && heard.push(f.down(code, code, false, now));
  for (const start of [0, 1000, 2000]) {
    press('AudioVolumeUp', start);
    press('Enter', start + 10);
  }
  assert.deepEqual(heard, ['press', 'press', 'press']);
});

test('a remote that repeats two keys keeps each in its place', () => {
  const f = new PressFilter();
  assert.equal(f.down('Enter', 'Enter', false, 0), 'press');
  assert.equal(f.down('AudioVolumeUp', 'AudioVolumeUp', false, 10), 'second');
  assert.equal(f.down('Enter', 'Enter', false, 100), 'echo');
  assert.equal(f.down('AudioVolumeUp', 'AudioVolumeUp', false, 110), 'second');
});

test('the first press counts, whenever it comes', () =>
  assert.equal(new PressFilter().down('Enter', 'Enter', false, 0), 'press'));
