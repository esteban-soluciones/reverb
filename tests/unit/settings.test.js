import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { on } from '../../web/js/bus.js';
import { getRemote, getSettings, resetScreenSettings, setRemote, setSetting } from '../../web/js/settings.js';

/** What `localStorage` does, with switches for a browser that does not allow it and for one without space. */
class FakeStorage {
  items = new Map();
  refuses = false;
  full = false;
  getItem(key) {
    if (this.refuses) throw new Error('refused on purpose');
    return this.items.get(key) ?? null;
  }
  setItem(key, value) {
    if (this.refuses || this.full) throw new Error('refused on purpose');
    this.items.set(key, value);
  }
}

let storage;
const saved = () => JSON.parse(storage.items.get('reverb.settings'));

beforeEach(() => {
  storage = new FakeStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true });
});
afterEach(() => {
  delete globalThis.innerWidth;
  delete globalThis.innerHeight;
});

const windowOf = (width, height) => Object.assign(globalThis, { innerWidth: width, innerHeight: height });

test('starts with the values of the design', () => {
  assert.deepEqual(getSettings(), {
    lang: 'en',
    speed: 20,
    size: 40,
    width: 100,
    mirror: false,
    flip: false,
    countdown: 3,
    timeLeft: true,
    floatWidth: 900,
    floatHeight: 230,
    lastMode: null,
    usedEar: false,
    usedScreen: false,
    introHidden: false,
    earSize: 'm',
  });
});

test('the text starts bigger in a wide window, until a size is chosen', () => {
  windowOf(900, 560);
  assert.equal(getSettings().size, 56);
  windowOf(899, 560);
  assert.equal(getSettings().size, 40);
  setSetting('size', 72);
  windowOf(1280, 800);
  assert.equal(getSettings().size, 72);
});

test('the text starts slower in a wide window, until a speed is chosen, and resetting goes back to it', () => {
  windowOf(900, 560);
  assert.equal(getSettings().speed, 14);
  windowOf(899, 560);
  assert.equal(getSettings().speed, 20);
  setSetting('speed', 20); // chosen, also if it is the first one of a phone
  windowOf(1280, 800);
  assert.equal(getSettings().speed, 20);
  resetScreenSettings();
  assert.equal(getSettings().speed, 14);
});

test('a big phone keeps its first values when it is held sideways', () => {
  for (const [width, height] of [[412, 915], [915, 412], [1000, 559]]) {
    windowOf(width, height);
    const { speed, size } = getSettings();
    assert.deepEqual([speed, size], [20, 40], `${width}x${height}`);
  }
});

test('damaged or out-of-range settings fall back', () => {
  storage.setItem('reverb.settings', '{"speed":900,"width":"x","countdown":4}');
  const s = getSettings();
  assert.deepEqual([s.speed, s.width, s.countdown], [100, 100, 3]);
  storage.setItem('reverb.settings', '{"speed":null,"lang":"fr","mirror":1,"floatWidth":10,"floatHeight":-1,"size":1}');
  const t = getSettings();
  assert.deepEqual([t.speed, t.lang, t.mirror, t.floatWidth, t.floatHeight, t.size], [20, 'en', false, 240, 100, 24]);
  for (const damaged of ['{"speed":', 'null', '7', '"text"', '[1]', '']) {
    storage.setItem('reverb.settings', damaged);
    assert.equal(getSettings().speed, 20, damaged);
    setSetting('speed', 30);
    assert.equal(getSettings().speed, 30, damaged);
  }
});

test('a setting is kept within its limits, and the others stay', () => {
  setSetting('width', 53); // dragging an edge gives any number, not only the steps of the buttons
  setSetting('speed', 500);
  setSetting('countdown', 0);
  const { width, speed, countdown } = getSettings();
  assert.deepEqual([width, speed, countdown], [53, 100, 0]);
  assert.deepEqual(saved(), { width: 53, speed: 100, countdown: 0 });
});

test('what the app remembers of the two modes', () => {
  setSetting('lastMode', 'ear');
  setSetting('usedEar', true);
  setSetting('earSize', 'l');
  const { lastMode, usedEar, usedScreen, earSize } = getSettings();
  assert.deepEqual([lastMode, usedEar, usedScreen, earSize], ['ear', true, false, 'l']);
  resetScreenSettings();
  assert.deepEqual(saved(), { lastMode: 'ear', usedEar: true, earSize: 'l' });
  storage.setItem('reverb.settings', '{"lastMode":"both","usedEar":1,"earSize":"xl"}');
  const damaged = getSettings();
  assert.deepEqual([damaged.lastMode, damaged.usedEar, damaged.earSize], [null, false, 'm']);
  assert.throws(() => setSetting('lastMode', 'both'), /lastMode/);
});

test('a mistake in the code is not saved in silence', () => {
  assert.throws(() => setSetting('spede', 3), /spede/);
  assert.throws(() => setSetting('speed', '3'), /speed/);
  assert.throws(() => setSetting('countdown', 4), /countdown/);
  assert.throws(() => setSetting('speed', NaN), /speed/);
  assert.equal(storage.items.size, 0);
});

test('tells the app when something changes', (t) => {
  const heard = [];
  t.after(on('settings', () => heard.push(getSettings().speed)));
  setSetting('speed', 21);
  setSetting('speed', 22);
  assert.deepEqual(heard, [21, 22]);
});

test('resetting touches only the screen settings, and gives back what was there', () => {
  const chosen = { speed: 33, size: 90, width: 60, mirror: true, flip: true, floatWidth: 500, floatHeight: 300 };
  for (const [name, value] of Object.entries({ ...chosen, lang: 'es', countdown: 10, timeLeft: false })) setSetting(name, value);
  const before = resetScreenSettings();
  assert.deepEqual(before, chosen);
  const { lang, countdown, timeLeft, lastMode, usedEar, usedScreen, introHidden, earSize, ...screen } = getSettings();
  assert.deepEqual([lang, countdown, timeLeft], ['es', 10, false]);
  assert.deepEqual(screen, {
    speed: 20,
    size: 40,
    width: 100,
    mirror: false,
    flip: false,
    floatWidth: 900,
    floatHeight: 230,
  });
  for (const [name, value] of Object.entries(before)) setSetting(name, value);
  assert.deepEqual(getSettings(), { ...getSettings(), ...chosen, lang: 'es', countdown: 10 });
});

test('without storage the settings last for the visit, and are saved once it works', () => {
  setSetting('width', 80);
  storage.refuses = true;
  setSetting('speed', 44);
  assert.equal(getSettings().speed, 44);
  storage.refuses = false;
  assert.equal(getSettings().speed, 44);
  setSetting('mirror', true);
  assert.equal(saved().speed, 44);
});

test('a refused change does not undo later what another tab saved', () => {
  setSetting('speed', 20);
  storage.full = true;
  setSetting('speed', 33);
  setSetting('width', 80);
  setRemote({ PageUp: 'up' });
  storage.full = false;
  // Another tab, with its own memory, saves these.
  storage.setItem('reverb.settings', '{"speed":50,"size":90,"lang":"es"}');
  storage.setItem('reverb.remote', '{"Enter":"toggle"}');
  assert.deepEqual([getSettings().speed, getSettings().size, getSettings().width], [50, 90, 80]);
  setSetting('mirror', true);
  assert.deepEqual(saved(), { speed: 50, size: 90, lang: 'es', width: 80, mirror: true });
  assert.deepEqual(getRemote(), { Enter: 'toggle', PageUp: 'up' });
  setRemote({ Enter: 'toggle' });
  assert.deepEqual(getRemote(), { Enter: 'toggle' });
  assert.deepEqual(JSON.parse(storage.items.get('reverb.remote')), { Enter: 'toggle' });
});

test('a reset that was refused lasts for the visit', () => {
  setSetting('speed', 33);
  storage.full = true;
  resetScreenSettings();
  storage.full = false;
  assert.equal(getSettings().speed, 20);
  setSetting('lang', 'es');
  assert.deepEqual(saved(), { lang: 'es' });
});

test('the buttons of the remote are kept apart, and a damaged map is no map', (t) => {
  assert.deepEqual(getRemote(), {});
  let heard = 0;
  t.after(on('remote', () => (heard += 1)));
  setRemote({ PageUp: 'up' });
  assert.deepEqual(getRemote(), { PageUp: 'up' });
  assert.equal(heard, 1);
  assert.equal(storage.items.has('reverb.settings'), false);
  storage.setItem('reverb.remote', '[');
  assert.deepEqual(getRemote(), {});
});
