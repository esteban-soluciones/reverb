// The net over the whole app: every page, sheet and state, in both languages, on each kind of screen. The tests of
// each part look at how it works; these, only at what all of them have to meet.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSlowly, saveBroken, saveRecording, toneFile } from './audio-tools.js';
import { axeFaults, cutOff, smallControls } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { call, create, failWrites, nextWindow, ready, update, withoutInstallOffer } from './store-tools.js';

const SMALL_PHONE = { ...PHONE, width: 360, height: 640 };
const SIDEWAYS = { ...PHONE, width: 844, height: 390 };
const isComputer = (size) => size === COMPUTER;

const TEXT = 'Hoy les muestro cómo preparo la cámara, la luz y el sonido. '.repeat(40);
const LONG = 'Cómo decir tu precio sin dudar aunque te tiemble la voz y el cliente te mire raro durante tres segundos';

const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);
const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const set = (page, name, value) =>
  page.evaluate(async (name, value) => (await import('./js/settings.js')).setSetting(name, value), name, value);
const teach = (page, map) => page.evaluate(async (map) => (await import('./js/settings.js')).setRemote(map), map);

/** At once, wherever it is: how a press works is for other tests. */
const press = async (page, selector) => (await page.waitForSelector(selector, { timeout: 5000 })).evaluate((el) => el.click());

/** Opens a sheet with its button, looks at it, and takes it away. */
async function sheet(page, button, look) {
  await press(page, button);
  await page.waitForSelector('[role=dialog]', { timeout: 5000 });
  await look();
  await page.keyboard.press('Escape');
  await until(page, () => !document.querySelector('[role=dialog]') && !history.state.layer);
}

/** Chooses a file that is not what New or Settings can open, and waits until the page says so. */
async function chooseWrongFile(page) {
  await page.evaluate(() => {
    const files = new DataTransfer();
    files.items.add(new File(['Not a backup, nor a text'], 'photo.png'));
    const picker = document.querySelector('main input[type=file]');
    picker.files = files.files;
    picker.dispatchEvent(new Event('change'));
  });
  await until(page, () => document.querySelector('main [role=alert] p'));
}

/** Leaves an audio over New, as `dragover`, or lets go of it, as `drop`. */
const dragAudio = (page, type) =>
  page.evaluate(
    (type, sound) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([Uint8Array.fromBase64(sound)], 'toma.wav'));
      document.querySelector('main').dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    },
    type,
    toneFile(1).toString('base64'),
  );

/** Chooses something that is not a sound with the button to use an audio. */
async function chooseWrongAudio(page) {
  await page.evaluate(() => {
    const files = new DataTransfer();
    files.items.add(new File(['Not a sound'], 'Una grabación con un nombre largo de la semana pasada.mp3'));
    const picker = document.querySelector('body > input[type=file]');
    picker.files = files.files;
    picker.dispatchEvent(new Event('change'));
  });
}

/** The browser refuses the next sound that somebody asks for. */
const refuseSound = (page) =>
  page.evaluate(() => {
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = play;
      return Promise.reject(new DOMException('No', 'NotAllowedError'));
    };
  });
/** The sounds that are opened from then on do not load, until `loadAgain()` is called in the page. */
const holdSounds = (page) =>
  page.evaluate(() => {
    const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...src, set() {} });
    window.loadAgain = () => Object.defineProperty(HTMLMediaElement.prototype, 'src', src);
  });

/** What New and a script say where the browser can't record. */
async function withoutMic(page, { id, empty }, look) {
  await page.evaluate(() => {
    window.realRecorder = window.MediaRecorder;
    delete window.MediaRecorder;
  });
  const places = { '/new': 'New', [`/script/${id}/ear`]: 'a script', [`/script/${empty}/ear`]: 'a script without text' };
  for (const [path, name] of Object.entries(places)) {
    await go(page, path);
    await look(`${name}, where the browser can not record`);
  }
  await page.evaluate(() => void (window.MediaRecorder = window.realRecorder));
}

/** Every state of the screen that records. */
async function record(page, { id, empty }, look) {
  const phase = (name) => until(page, (name) => document.querySelector('.rec')?.dataset.phase === name, name);
  const leave = async () => {
    await page.keyboard.press('Escape');
    await until(page, () => !document.querySelector('.rec'));
  };
  /** The browser answers with this instead of the microphone: an error, or `real` or `silent`. Without it, nothing. */
  const answer = (name) =>
    page.evaluate((name) => {
      window.realMic ??= MediaDevices.prototype.getUserMedia;
      const { realMic } = window;
      MediaDevices.prototype.getUserMedia = async function (...args) {
        if (!name) return new Promise(() => {});
        if (name !== 'real' && name !== 'silent') throw new DOMException('No', name);
        const stream = await realMic.apply(this, args);
        window.track = stream.getAudioTracks()[0];
        window.track.enabled = name === 'real';
        return stream;
      };
    }, name);
  /** Opens it and records for a second. */
  const recordSome = async () => {
    await go(page, `/script/${id}/record`);
    await phase('recording');
    await until(page, () => document.querySelector('.rec [role=timer]').textContent !== '0:00');
  };
  /** Waits until the database has some of the sound. */
  const partStored = () =>
    until(page, async () => {
      const { transact } = await import('./js/database.js');
      let all;
      const work = (tx) => {
        all = tx.objectStore('recordings').getAll();
        return () => {};
      };
      await transact('readonly', work, ['recordings']);
      return all.result.some(({ state, deletedBy, seconds }) => state === 'taking' && !deletedBy && seconds > 0);
    });
  const stop = () => press(page, '.rec [data-key=stop]');

  await answer(null);
  await go(page, `/script/${id}/record`);
  await page.waitForSelector('.rec .asking', { timeout: 5000 });
  await look('Recording, waiting for the permission');
  await leave();
  for (const name of ['NotAllowedError', 'NotFoundError']) {
    await answer(name);
    await go(page, `/script/${id}/record`);
    await phase('over');
    await look(`Recording, with the answer ${name}`);
    await chooseWrongAudio(page);
    await until(page, () => document.querySelector('.trouble').textContent.includes('Una grabación'));
    await look('Recording, with an audio that will not play');
    await leave();
  }
  // The installed app has no address to press.
  await answer('NotAllowedError');
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await go(page, `/script/${id}/record`);
  await phase('over');
  await look('Recording, without permission in the installed app');
  await leave();
  await answer('real');
  for (const why of ['space', true]) {
    await failWrites(page, why);
    await go(page, `/script/${id}/record`);
    await phase('over');
    await look(`Recording, when it can not start: ${why === 'space' ? 'no space' : 'nothing can be stored'}`);
    await failWrites(page, false);
    await leave();
  }
  const isSecure = (value) =>
    page.evaluate((value) => void Object.defineProperty(window, 'isSecureContext', { value, configurable: true }), value);
  await isSecure(false);
  await go(page, `/script/${id}/record`);
  await phase('over');
  await look('Recording, without https');
  await leave();
  await isSecure(true);

  await set(page, 'countdown', 10);
  await go(page, `/script/${id}/record`);
  await phase('counting');
  await look('Recording, the countdown');
  await leave();
  await set(page, 'countdown', 0);
  await go(page, `/script/${empty}/record`);
  await phase('recording');
  await look('Recording, without a text');
  await until(page, () => document.querySelector('.rec [role=timer]').textContent !== '0:00');
  await page.keyboard.press('Escape');
  await phase('paused');
  await press(page, '[role=dialog] .btn.danger');
  await until(page, () => !document.querySelector('.rec'));

  await page.evaluate(() => {
    Object.defineProperty(MediaStreamTrack.prototype, 'label', { configurable: true, value: 'AirPods' });
  });
  await go(page, `/script/${id}/record`);
  await phase('recording');
  await look('Recording, with the microphone of some earbuds');
  await until(page, () => document.querySelector('.rec [role=timer]').textContent !== '0:00');
  await partStored();
  await page.keyboard.press('Escape');
  await phase('paused');
  await look('Recording, the question before leaving');
  await failWrites(page, true);
  await press(page, '[role=dialog] .btn.danger');
  await phase('over');
  await look('Recording, when the take can not be stored');
  await failWrites(page, false);
  await press(page, '.trouble .btn');
  await until(page, () => !document.querySelector('.rec'));

  // It asks from ten seconds on: the clock goes forward.
  await recordSome();
  await page.evaluate(() => {
    const { now } = Performance.prototype;
    performance.now = () => now.call(performance) + 10_000;
  });
  await press(page, '.rec [data-key=over]');
  await phase('paused');
  await look('Recording, the question before starting over');
  await page.evaluate(() => delete performance.now);
  await press(page, '[role=dialog] .btn.primary');
  await phase('recording');
  await until(page, () => document.querySelector('.rec [role=timer]').textContent !== '0:00');

  await page.keyboard.press('Escape');
  await phase('paused');
  await press(page, '[role=dialog] .btn.danger');
  await until(page, () => !document.querySelector('.rec'));
  await answer('silent');
  await page.evaluate(() => {
    const { addEventListener } = EventTarget.prototype;
    MediaRecorder.prototype.addEventListener = function (type, listener) {
      const late = (event) => (window.finish = () => listener(event));
      addEventListener.call(this, type, type === 'stop' ? late : listener);
    };
  });
  await recordSome();
  await stop();
  await phase('busy');
  await look('Recording, while it is saved');
  await until(page, () => window.finish);
  await page.evaluate(() => {
    delete MediaRecorder.prototype.addEventListener;
    window.finish();
  });
  await phase('over');
  await look('Recording, a take without sound');
  await leave();
  await answer('real');

  for (const name of ['QuotaExceededError', 'UnknownError']) {
    await recordSome();
    await page.evaluate((name) => {
      const { add } = IDBObjectStore.prototype;
      window.fitAgain = () => (IDBObjectStore.prototype.add = add);
      IDBObjectStore.prototype.add = function (...args) {
        const { transaction } = this;
        Object.defineProperty(transaction, 'error', { value: new DOMException('No', name) });
        queueMicrotask(() => transaction.abort());
        return add.apply(this, args);
      };
    }, name);
    await stop();
    await phase('over');
    await look(`Recording, when the sound can not be stored: ${name}`);
    await page.evaluate(() => void window.fitAgain());
    await leave();
  }

  await page.evaluate(() => {
    const { start } = MediaRecorder.prototype;
    MediaRecorder.prototype.start = function (...args) {
      MediaRecorder.prototype.start = start;
      start.apply(this, args);
      window.track.stop(); // a call that comes in
    };
  });
  await go(page, `/script/${id}/record`);
  await phase('over');
  await look('Recording, interrupted before it began');
  await leave();

  // The sound is stored, but not its place in the script.
  await recordSome();
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    window.placeAgain = () => (IDBObjectStore.prototype.put = put);
    IDBObjectStore.prototype.put = function (...args) {
      const { transaction } = this;
      if (this.name === 'scripts' && !transaction.undone) {
        transaction.undone = true;
        queueMicrotask(() => transaction.abort());
      }
      return put.apply(this, args);
    };
  });
  await stop();
  await phase('over');
  await leave();
  await until(page, () => document.querySelectorAll('.storage-line p').length > 0);
  await look('a script whose recording has no place yet');
  await page.evaluate(() => void window.placeAgain());
  await press(page, '.storage-line .btn');
  await until(page, () => document.querySelector('.storage-line').hidden);

  // Neither the end of the sound nor the place of the rest.
  await go(page, `/script/${id}/record`);
  await phase('recording');
  await partStored();
  await page.evaluate(() => {
    const { add, put } = IDBObjectStore.prototype;
    const fail = (method, name) =>
      function (...args) {
        const { transaction } = this;
        if (this.name === name && !transaction.undone) {
          transaction.undone = true;
          queueMicrotask(() => transaction.abort());
        }
        return method.apply(this, args);
      };
    Object.assign(IDBObjectStore.prototype, { add: fail(add, 'audio'), put: fail(put, 'scripts') });
    window.storeAgain = () => Object.assign(IDBObjectStore.prototype, { add, put });
  });
  await stop();
  await phase('over');
  await until(page, () => document.querySelectorAll('.trouble .btn').length === 2);
  await look('Recording, when neither its end nor its place can be stored');
  await leave();
  await until(page, () => document.querySelectorAll('.storage-line p').length > 0);
  await look('a script with a part of a recording that has no place yet');
  await page.evaluate(() => void window.storeAgain());
  await press(page, '.storage-line .btn');
  await until(page, () => document.querySelector('.storage-line').hidden);
}

/** Goes through the whole app, and calls `look(where)` at each stop. */
async function visitAll({ page, browser }, size, look) {
  const visit = async (path, where = path) => {
    await go(page, path);
    await look(where);
  };

  // Without scripts.
  await visit('/', 'Home, the first time');
  await visit('/library', 'Library, empty');
  await visit('/new');
  await chooseWrongFile(page);
  await look('New, with a file that can not be opened');
  await dragAudio(page, 'dragover');
  await look('New, with an audio over it');
  await visit('/new/write', 'Edit, with nothing written');
  await visit('/settings');
  await chooseWrongFile(page);
  await look('Settings, with a file that is not a backup');
  await sheet(page, '[data-key=remote]', async () => {
    await look('the remote, asking for a button');
    await press(page, '[role=dialog] .btn.text');
    await look('the remote, with the tips');
    await press(page, '[role=dialog] .pair .btn');
    await look('the remote, asking for the second button');
  });
  await teach(page, { toggle: 'F5', up: 'AudioVolumeUp', faster: 'KeyB' });
  await visit('/settings', 'Settings, with a remote');
  await sheet(page, '[data-key=remote]', () => look('the remote, trying it'));
  await sheet(page, '[data-key=glass]', () => look('the glass'));
  await sheet(page, '[data-key=install]', () => look('how to install'));
  await visit('/settings/help');
  await visit('/settings/about');
  await visit('/script/none/screen', 'a script that is not here');

  // With scripts.
  const id = await create(page, { title: LONG, text: TEXT, lang: 'es' });
  await visit('/', 'Home, with one script');
  for (let i = 0; i < 5; i += 1) await create(page, { title: i % 2 ? '' : `Script ${i}`, text: 'Some words', lang: 'en' });
  const empty = await create(page, { title: '', text: '' });
  await visit('/', 'Home, the last script without text');
  await visit('/library');
  await sheet(page, `[data-key="more-${id}"]`, () => look('the options of a script'));
  await page.type('[data-key=search]', 'zzz');
  await look('Library, with nothing found');
  await press(page, '.empty .btn'); // the search and the filter are kept
  await press(page, '[data-key=filter-recorded]');
  await look('Library, with nothing recorded');
  await press(page, '.empty .btn');
  await visit(`/script/${id}/screen`, 'a script');
  await visit(`/script/${empty}/screen`, 'a script without text');
  await visit(`/script/${id}/edit`, 'Edit');
  await set(page, 'mirror', true);
  await visit(`/script/${id}/screen`, 'a script with Mirror on');
  await set(page, 'mirror', false);

  // In your ear.
  await visit(`/script/${id}/ear`, 'a script without a recording');
  await visit(`/script/${empty}/ear`, 'a script without text, in your ear');
  await withoutMic(page, { id, empty }, look);
  await saveRecording(page, empty, { seconds: 65 });
  for (const mode of ['ear', 'screen']) await visit(`/script/${empty}/${mode}`, `a recording without text, ${mode}`);
  await visit('/', 'Home, the last script without text but recorded');
  await saveRecording(page, id, { seconds: 72, wave: null, cut: true, text: 'Otras palabras' });
  await update(page, id, { opened: Date.now() });
  await visit('/', 'Home, with a recording that was cut, of a text that changed');
  await visit(`/script/${id}/edit`, 'Edit, with other words than the recorded ones');
  await visit('/library', 'Library, with recordings');
  await go(page, `/script/${id}/ear`);
  await page.waitForSelector('[data-key=position]', { visible: true, timeout: 5000 });
  await look('a recording that was cut, of a text that changed');
  await saveBroken(page, id);
  await press(page, '[data-key=listen-New]');
  await page.waitForSelector('.take [data-key^=save]', { timeout: 5000 });
  await look('two takes, one of which will not play');
  await refuseSound(page);
  await press(page, '[data-key=listen-Current]');
  await page.waitForSelector('.take:last-child > :last-child:not([hidden])', { timeout: 5000 });
  await look('two takes, when the browser refuses the sound');
  await sheet(page, '[data-key=more]', () => look('the options of a script that is recorded'));
  await visit('/', 'Home, with two takes');
  await visit('/library', 'Library, with two takes');
  const broken = await create(page, { title: LONG, text: TEXT, lang: 'es' });
  await saveBroken(page, broken);
  await go(page, `/script/${broken}/ear`);
  await page.waitForSelector('.startbar [data-key^=save]', { timeout: 5000 });
  await look('a recording that will not play');

  await record(page, { id, empty }, look);

  // The full screen.
  await set(page, 'countdown', 10);
  await visit(`/script/${id}/screen/play`, 'the countdown');
  await page.keyboard.press('Escape');
  await set(page, 'countdown', 0);
  await visit(`/script/${id}/screen/play`, 'the prompter, waiting');
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await look('the prompter, paused');
  await set(page, 'speed', 100);
  await page.keyboard.press('Space');
  await page.mouse.move(size.width / 2, size.height / 2);
  await page.mouse.wheel({ deltaY: 100_000 }); // almost to the end: it ends when it gets there by itself
  await page.waitForSelector('.ending:not([data-early])', { timeout: 5000 });
  await look('the prompter, at the end');
  await page.keyboard.press('Escape');
  await film(page, { id, empty, broken }, look);

  if (isComputer(size)) {
    const opened = nextWindow(browser);
    await press(page, '[data-key=float]');
    const win = await opened;
    await win.setViewport(null); // its own size
    await until(win, () => innerHeight <= outerHeight && document.querySelector('.float .copy')?.style.transform);
    await look('a script with its floating window');
    await look('the floating window, waiting', win);
    await press(win, '.veil');
    await win.keyboard.press('Space');
    await look('the floating window, paused', win);
    await win.close();
    await page.bringToFront();
  }

  // An audio that takes its time.
  await visit('/new');
  await readSlowly(page);
  await dragAudio(page, 'drop');
  await until(page, () => /Loading|Cargando/.test(document.querySelector('[data-key=new-file]').textContent));
  await look('New, while an audio opens');
  await page.evaluate(() => window.finishReading());
  await page.waitForSelector('[data-key=position]', { visible: true, timeout: 5000 });
  await look('an audio that was opened, with its message');

  // Messages, and what is said when something fails.
  await go(page, '/library');
  await press(page, `[data-key="more-${id}"]`);
  await press(page, '.menu-item.danger');
  await page.waitForSelector('.toast .btn', { timeout: 5000 });
  await look('a message with Undo');
  await press(page, '.toast .btn');
  await until(page, () => document.querySelector('.toast:not(.off)') && !document.querySelector('.toast:not(.off) .btn'));
  await look('a message');
  await go(page, `/script/${id}/edit`);
  await failWrites(page, true);
  await update(page, id, { text: 'Not stored' });
  await look('Edit, when nothing can be saved');
  await failWrites(page, false);
  await call(page, 'retry');

  await page.evaluateOnNewDocument(() => (IDBFactory.prototype.open = () => { throw new DOMException('No', 'UnknownError'); }));
  await page.reload();
  await ready(page);
  await visit('/library', 'Library, when the scripts would not open');
  await visit('/settings', 'Settings, when the scripts would not open');
}

/** The full screen in your ear. `empty` has no text, and the recording of `broken` can't be heard. */
async function film(page, { id, empty, broken }, look) {
  const phase = (name) => until(page, (name) => document.querySelector('.ear')?.dataset.phase === name, name);
  const begin = async (script) => {
    await go(page, `/script/${script}/ear`);
    await go(page, `/script/${script}/ear/play`);
  };
  // Of its two takes, the one that waits will not play.
  await page.evaluate(async (id) => {
    const { recordingsOf } = await import('./js/recordings.js');
    (await import('./js/undo.js')).removeRecording(recordingsOf(id).waiting.id);
  }, id);

  // The panel of the script, while its recording is heard there.
  await holdSounds(page);
  await go(page, `/script/${id}/ear`);
  await page.waitForSelector('.times .late', { timeout: 5000 });
  await look('a recording, while it loads');
  await go(page, `/script/${id}/ear/play`);
  await phase('loading');
  await look('in your ear, while it loads');
  await page.evaluate(() => void window.loadAgain());
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-key=position]', { visible: true, timeout: 5000 });
  await refuseSound(page);
  await press(page, '[data-key=listen]');
  await page.waitForSelector('.player + .note:not([hidden])', { timeout: 5000 });
  await look('a recording, when the browser refuses the sound');
  await press(page, '[data-key=listen]');
  await until(page, () => /[1-9]$/.test(document.querySelector('.times span').textContent));
  await look('a recording that sounds');

  await set(page, 'countdown', 10);
  await begin(id);
  await phase('counting');
  await look('in your ear, the countdown');
  await page.keyboard.press('Escape');
  await set(page, 'countdown', 0);
  await begin(id);
  await phase('playing');
  await look('in your ear, playing');
  await page.keyboard.press('Space');
  await phase('paused');
  await look('in your ear, paused');
  for (let i = 0; i < 8; i += 1) await press(page, '.ear [data-key=forward]');
  await page.keyboard.press('Space');
  await page.waitForSelector('.ending:not([data-early])', { timeout: 5000 });
  await look('in your ear, at the end');
  await page.keyboard.press('Escape');

  await refuseSound(page);
  await begin(empty);
  await phase('blocked');
  await look('in your ear, without text, when the browser refuses the sound');
  await page.keyboard.press('Escape');
  await begin(broken);
  await phase('broken');
  await look("in your ear, a recording that won't play");
  await page.keyboard.press('Escape');
}

/** Walks through the app and fails with everything that `check` found, place by place. */
async function inspect(t, size, lang, check) {
  const app = await startApp(t, { size, settings: { lang } });
  await withoutInstallOffer(app.page);
  const wrong = [];
  let stops = 0;
  await visitAll(app, size, async (where, page = app.page) => {
    stops += 1;
    wrong.push(...(await check(page)).map((each) => `${where}: ${each}`));
  });
  assert.ok(stops > 30, `only ${stops} stops`);
  assert.deepEqual(wrong, []);
}

for (const lang of ['en', 'es']) {
  for (const [name, size] of Object.entries({ 'a phone': PHONE, 'a phone held sideways': SIDEWAYS, 'a computer': COMPUTER })) {
    test(`every screen passes axe, on ${name}, in ${lang}`, (t) => inspect(t, size, lang, axeFaults));
  }
  for (const [name, size] of Object.entries({ '360 px': SMALL_PHONE, 'a phone held sideways': SIDEWAYS, 'a computer': COMPUTER })) {
    test(`every button is at least 44 px and nothing is cut off, on ${name}, in ${lang}`, (t) =>
      inspect(t, size, lang, async (page) => [...(await smallControls(page)), ...(await cutOff(page))]));
  }
}
