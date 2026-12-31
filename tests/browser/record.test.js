// The screen where a person records their voice: from the permission to the script with its recording, every way out
// of it, and what it does when something fails.

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FAKE_MIC, makeFile, readSlowly, saveRecording, toneFile } from './audio-tools.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { call, failWrites } from './store-tools.js';

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const TEXT = Array.from({ length: 80 }, (_, i) => `Line ${i} of what I am going to say today.`).join('\n');

/** In milliseconds. When a tap changes the screen, the app takes another one that comes sooner for the same one. */
const NEXT_TAP = 400;
/** And this long after a tap, a change is still because of it. */
const BY_THE_TAP = 600;
let tappedAt = -BY_THE_TAP;
let changedAt = -NEXT_TAP;

/** Waits for something to happen on the page. */
async function until(page, check, ...args) {
  const result = await page.waitForFunction(check, { timeout: 20_000, polling: 20 }, ...args);
  if (performance.now() - tappedAt < BY_THE_TAP) changedAt = performance.now();
  return result;
}
/** As long as a person takes at least between two taps that are two. */
const betweenTaps = () => new Promise((resolve) => setTimeout(resolve, Math.max(0, changedAt + NEXT_TAP - performance.now())));
const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const back = (page) => page.evaluate(() => history.back());
const hash = (page) => page.evaluate(() => location.hash);
const at = (page, path) =>
  until(
    page,
    (path) => location.hash === `#${path}` && document.querySelector('main h1') && !history.state.layer,
    path,
  ).catch(async () => assert.fail(`It is not at ${path}, but at ${await hash(page)}: ${await shown(page)}`));
/** Any script but these. */
const atNewScript = async (page, ...known) => {
  await until(
    page,
    (known) => /^#\/script\/[^/]+\/ear$/.test(location.hash) && !known.some((id) => location.hash.includes(id)),
    known,
  );
  return (await hash(page)).split('/')[2];
};
const rec = (page, name, ...args) =>
  page.evaluate(async (name, args) => (await import('./js/recordings.js'))[name](...args), name, args);
const seconds = async (page, id, place = 'current') => (await rec(page, 'recordingsOf', id))[place]?.seconds ?? null;

/** What can be read now, with its spaces as one. */
const shown = (page) =>
  page.evaluate(() =>
    ['full', 'main', 'sheet', 'toast']
      .map((id) => document.getElementById(id))
      .map((el) => (el.hidden || !el.checkVisibility() ? '' : el.innerText))
      .join(' ')
      .replace(/\s+/g, ' '),
  );
const waitFor = (page, text) =>
  untilShown(page, text).catch(async () => assert.fail(`It does not say "${text}": ${await hash(page)}: ${await shown(page)}`));
const untilShown = (page, text) =>
  until(page, (text) => ['full', 'main', 'sheet', 'toast'].some((id) => document.getElementById(id).innerText.replace(/\s+/g, ' ').includes(text)), text);
const waitForNo = (page, text) => until(page, (text) => !document.body.innerText.replace(/\s+/g, ' ').includes(text), text);


/** Presses the button with this name as a person would, once it is still. */
async function press(page, name) {
  await betweenTaps();
  const place = await until(
    page,
    (name) => {
      const button = [...document.querySelectorAll('button')].find(
        (each) =>
          (each.innerText.trim() === name || each.getAttribute('aria-label') === name) &&
          each.checkVisibility({ visibilityProperty: true }) &&
          !each.closest('[inert]'),
      );
      if (!button) return null;
      const { x, y, width, height } = button.getBoundingClientRect();
      const last = window.lastPlace;
      window.lastPlace = { button, y };
      if (last?.button !== button || last.y !== y) return null;
      const middle = { x: x + width / 2, y: y + height / 2 };
      return button.contains(document.elementFromPoint(middle.x, middle.y)) && middle;
    },
    name,
  ).catch(async () => assert.fail(`There is no "${name}" to press: ${await shown(page)}`));
  const { x, y } = await place.jsonValue();
  tappedAt = performance.now();
  changedAt = tappedAt;
  await page.mouse.click(x, y);
}

/** The microphones that were opened, in `tracks`, and what records them, in `medias`. */
const spyMics = () => {
  window.tracks = [];
  window.medias = [];
  const { getUserMedia } = MediaDevices.prototype;
  MediaDevices.prototype.getUserMedia = async function (...args) {
    const stream = await getUserMedia.apply(this, args);
    window.tracks.push(...stream.getAudioTracks());
    return stream;
  };
  const { start } = MediaRecorder.prototype;
  MediaRecorder.prototype.start = function (...args) {
    window.medias.push(this);
    return start.apply(this, args);
  };
};
/** Every microphone that was opened is off. */
const micIsOff = async (page) => {
  const states = await page.evaluate(() => window.tracks.map(({ readyState }) => readyState));
  assert.ok(states.length > 0, 'a microphone was opened');
  assert.deepEqual([...new Set(states)], ['ended'], 'the microphone is off');
};
const mediaIs = (page, state) => until(page, (state) => window.medias.at(-1)?.state === state, state);

/** The takes and recordings that the database has, with their marks. */
const rows = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          db.transaction('recordings').objectStore('recordings').getAll().onsuccess = ({ target }) => {
            db.close();
            resolve(target.result);
          };
        };
      }),
  );
const noRows = (page) =>
  until(
    page,
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          db.transaction('recordings').objectStore('recordings').count().onsuccess = ({ target }) => {
            db.close();
            resolve(target.result === 0);
          };
        };
      }),
  );

/** Waits until the screen says that this much is recorded. */
const recorded = (page, atLeast) =>
  until(
    page,
    (atLeast) => {
      const [minutes, rest] = (document.querySelector('.rec [role=timer]')?.textContent ?? '0:00').split(':').map(Number);
      const { phase } = document.querySelector('.rec')?.dataset ?? {};
      return phase === 'recording' && window.medias.at(-1)?.state === 'recording' && minutes * 60 + rest >= atLeast;
    },
    atLeast,
  );

/**
 * Opens the page of a script, in your ear.
 *
 * @param {object} [options]
 * @param {object | null} [options.recording] the one it has already, as `saveRecording` takes it
 * @param {() => void} [options.prepare] runs in the page before anything is recorded
 */
async function openScript(t, { recording = null, prepare = null, text = TEXT, settings = {}, args = FAKE_MIC, ...rest } = {}) {
  const app = await startApp(t, {
    args,
    path: '#/library',
    scripts: [{ title: 'My desk', text, lang: 'en' }],
    settings: { countdown: 0, ...settings },
    ...rest,
  });
  const { page } = app;
  const [{ id }] = await call(page, 'allScripts');
  if (recording) await saveRecording(page, id, recording);
  await page.evaluate(spyMics);
  if (prepare) await page.evaluate(prepare);
  await go(page, `/script/${id}/ear`);
  await at(page, `/script/${id}/ear`);
  return { ...app, id, ear: `/script/${id}/ear` };
}

/** Presses Record on that page, and lets this much be recorded. */
async function recordScript(t, { atLeast = 1, ...options } = {}) {
  const app = await openScript(t, options);
  await press(app.page, options.recording ? 'Record again' : 'Record your voice');
  await recorded(app.page, atLeast);
  return app;
}

/** The answers of the browser when it does not give the microphone. */
const refuseMic = (page, name) =>
  page.evaluate((name) => {
    window.realMic ??= MediaDevices.prototype.getUserMedia;
    MediaDevices.prototype.getUserMedia = name
      ? () => Promise.reject(new DOMException('No', name))
      : window.realMic;
  }, name);

/**
 * From then on the parts of a take are stored, but not a script (`scripts`), or not that something is deleted (`marks`), or
 * neither (`both`).
 */
const failToStore = (page, what) =>
  page.evaluate((what) => {
    window.realPut ??= IDBObjectStore.prototype.put;
    window.failing = true;
    window.failures = 0;
    IDBObjectStore.prototype.put = function (row, ...rest) {
      const isIt = (what !== 'scripts' && row.deletedBy) || (what !== 'marks' && this.name === 'scripts');
      const { transaction } = this;
      if (window.failing && isIt && !transaction.undone) {
        transaction.undone = true;
        window.failures += 1;
        queueMicrotask(() => transaction.abort());
      }
      return window.realPut.call(this, row, ...rest);
    };
  }, what);
/** Not while the app is trying by itself: that would work, and what the test does next would have nothing to do. */
const storeAgain = (page) =>
  page.evaluate(async () => {
    const { refreshRecordings } = await import('./js/recordings.js');
    let before;
    do {
      before = window.failures;
      for (let i = 0; i < 20; i += 1) await refreshRecordings(); // each one goes after the writes that were asked for
    } while (window.failures !== before);
    window.failing = false;
  });

// ---- recording ----

onBoth('first recording: saved, and the script opens in your ear', async (t, size) => {
  const { page, id, ear } = await openScript(t, { size, settings: { countdown: 3 } });
  await press(page, 'Record your voice');
  await page.waitForSelector('.rec .countdown', { timeout: 5000 });
  assert.equal(await page.evaluate(() => window.medias.length), 0, 'nothing is recorded during the countdown');
  await recorded(page, 2);
  const all = await shown(page);
  assert.match(all, /Recording 0:0\d/);
  assert.match(all, /Microphone: \S+/);
  assert.match(all, /Line 0 of what I am going to say today\. Line 1/);
  assert.equal(all.includes('Press Space to stop'), size === COMPUTER);
  await press(page, 'Stop');
  await at(page, ear);
  await micIsOff(page);
  await waitFor(page, 'Recording saved');
  await waitFor(page, 'Your recording');
  const { current, waiting } = await rec(page, 'recordingsOf', id);
  assert.ok(current.seconds >= 2 && current.seconds < 4, `${current.seconds} s`);
  assert.deepEqual([current.text, current.lang, current.cut, waiting], [TEXT, 'en', false, null]);
  await back(page);
  await at(page, '/library');
});

onBoth('with one already there, it asks which one to keep', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size, recording: { seconds: 5 } });
  await press(page, 'Stop');
  await at(page, ear);
  await waitFor(page, 'Which one do you want to keep?');
  assert.equal((await shown(page)).includes('Recording saved'), false, 'there is something to choose yet');
  assert.ok((await seconds(page, id, 'waiting')) >= 1);
  assert.equal(await seconds(page, id), 5);
  await micIsOff(page);
});

test('without a text it says what to do, and saving makes a script', async (t) => {
  const { page, id } = await openScript(t);
  await go(page, '/new');
  await go(page, '/record');
  await waitFor(page, 'Say it your way');
  await recorded(page, 1);
  assert.equal(await page.$('.rec [role=region]'), null);
  await press(page, 'Stop');
  const made = await atNewScript(page, id);
  await waitFor(page, 'Recording saved');
  const { title, text, lang } = await call(page, 'getScript', made);
  assert.match(title, /^Recording, /);
  assert.deepEqual([text, lang], ['', 'en']);
  await micIsOff(page);
  await back(page);
  await at(page, '/new');
});

test('a script without words is recorded like that too, and keeps its recording', async (t) => {
  const { page, id, ear } = await recordScript(t, { text: ' ' });
  assert.match(await shown(page), /Speak as if the camera were on/);
  await press(page, 'Stop');
  await at(page, ear);
  assert.ok((await seconds(page, id)) >= 1);
});

test('the microphone is named, and the one of some earbuds gets a warning', async (t) => {
  const { page, ear } = await openScript(t);
  const named = async (label) => {
    await page.evaluate(
      (label) => void Object.defineProperty(MediaStreamTrack.prototype, 'label', { configurable: true, value: label }),
      label,
    );
    await go(page, `${ear.replace('ear', 'record')}`);
    await recorded(page, 0);
    const line = await page.$eval('.rec .mic', (el) => [el.innerText.trim(), el.classList.contains('warn')]);
    await page.keyboard.press('Escape');
    await at(page, ear);
    return line;
  };
  assert.deepEqual(await named('USB microphone'), ['Microphone: USB microphone', false]);
  assert.deepEqual(await named(''), ['Microphone: this device', false]);
  const [text, isWarning] = await named('AirPods');
  assert.match(text, /^You are using your earbuds' microphone\. Take them out/);
  assert.equal(isWarning, true);
});

test('a blank line between paragraphs does not open a hole in the text', async (t) => {
  const { page } = await recordScript(t, { text: 'One.\n\n\nTwo.\nThree.', atLeast: 0 });
  const tops = await page.$$eval('.reading-box p', (all) => all.map((each) => each.getBoundingClientRect().top));
  assert.equal(tops.length, 3);
  assert.ok(Math.abs(tops[1] - tops[0] - (tops[2] - tops[1])) < 1, tops.join(', '));
});

test('the buttons hold their words on the narrowest phone, in Spanish', async (t) => {
  const { page } = await openScript(t, { size: { ...PHONE, width: 320, height: 568 }, settings: { lang: 'es' } });
  await press(page, 'Grabar tu voz');
  await recorded(page, 0);
  const spilled = await page.$$eval('.rec .transport button', (all) =>
    all
      .filter((button) => {
        const words = document.createRange();
        words.selectNodeContents(button);
        const [inside, outside] = [words.getBoundingClientRect(), button.getBoundingClientRect()];
        return inside.left < outside.left || inside.right > outside.right || outside.right > innerWidth;
      })
      .map((button) => button.innerText),
  );
  assert.deepEqual(spilled, []);
});

test('the screen stays on while it records, and not after', async (t) => {
  const { page, ear } = await openScript(t, {
    prepare: () => {
      window.locks = 0;
      WakeLock.prototype.request = async () => {
        window.locks += 1;
        const lock = new EventTarget();
        lock.release = () => (window.locks -= 1);
        return lock;
      };
    },
  });
  await press(page, 'Record your voice');
  await recorded(page, 1);
  assert.equal(await page.evaluate(() => window.locks), 1);
  await press(page, 'Stop');
  await at(page, ear);
  assert.equal(await page.evaluate(() => window.locks), 0);
});

// ---- leaving ----

/** The three ways out. */
const EXITS = {
  Exit: (page) => press(page, 'Exit'),
  Esc: (page) => page.keyboard.press('Escape'),
  Back: (page) => back(page),
};

onBoth('Exit, Esc and Back do the same: pause and ask', async (t, size) => {
  const { page, id } = await recordScript(t, { size });
  for (const [name, act] of Object.entries(EXITS)) {
    await act(page);
    await waitFor(page, 'Recording paused at 0:');
    await mediaIs(page, 'paused');
    assert.equal(await hash(page), `#/script/${id}/record`, name);
    assert.equal(await page.evaluate(() => document.activeElement.innerText), 'Keep recording', name);
    await press(page, 'Keep recording');
    await mediaIs(page, 'recording');
  }
  assert.equal(await page.evaluate(() => window.medias.length), 1);
});

onBoth('closing that question in any way goes on recording', async (t, size) => {
  const { page, id } = await recordScript(t, { size });
  const ways = {
    Close: () => press(page, 'Close'),
    Esc: () => page.keyboard.press('Escape'),
    Back: () => back(page),
    outside: () => page.mouse.click(size.width / 2, 100),
  };
  for (const [name, close] of Object.entries(ways)) {
    await press(page, 'Exit');
    await waitFor(page, 'What do you want to do with it?');
    await mediaIs(page, 'paused');
    await betweenTaps();
    await close();
    await waitForNo(page, 'What do you want to do with it?');
    await mediaIs(page, 'recording');
    assert.equal(await hash(page), `#/script/${id}/record`, name);
  }
  assert.equal(await page.evaluate(() => window.tracks.at(-1).readyState), 'live');
});

/** Two taps in the same place, as quick as a finger. The second one falls on what the first one opened. */
async function doubleTap(page, name, isOpen) {
  await betweenTaps();
  const place = await until(
    page,
    (name) => {
      const button = [...document.querySelectorAll('button')].find((each) => each.innerText.trim() === name);
      const { x, y, width, height } = button.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    },
    name,
  );
  const { x, y } = await place.jsonValue();
  await page.mouse.click(x, y);
  await until(page, isOpen);
  await page.mouse.click(x, y);
  tappedAt = performance.now();
  changedAt = tappedAt;
}

onBoth('a double tap on Exit opens the question, and another outside it goes on recording', async (t, size) => {
  const { page, id } = await recordScript(t, { size });
  await doubleTap(page, 'Exit', () => document.querySelector('[role=dialog]'));
  assert.ok(await page.$('[role=dialog]'), 'the second one did not close it');
  assert.equal(await page.evaluate(() => window.medias.at(-1).state), 'paused');
  await doubleTap(page, 'Exit', () => !document.querySelector('[role=dialog]')); // what is over it takes the first one
  assert.equal(await page.$('[role=dialog]'), null, 'the second one did not open it again');
  assert.equal(await page.evaluate(() => window.medias.at(-1).state), 'recording');
  assert.equal(await hash(page), `#/script/${id}/record`);
});

test('a double tap on Start over does not skip the countdown', async (t) => {
  const { page } = await openScript(t, { settings: { countdown: 5 } });
  await press(page, 'Record your voice');
  await page.waitForSelector('.veil', { timeout: 5000 });
  await page.keyboard.press('Space');
  await recorded(page, 1);
  await doubleTap(page, 'Start over', () => document.querySelector('.rec .countdown'));
  assert.ok(await page.$('.rec .countdown'));
  assert.equal(await page.evaluate(() => window.medias.length), 1);
});

test('holding Enter on Exit asks once', async (t) => {
  const { page } = await recordScript(t);
  await page.evaluate(() => {
    const media = window.medias.at(-1);
    window.pauses = 0;
    media.pause = () => {
      window.pauses += 1;
      MediaRecorder.prototype.pause.call(media);
    };
  });
  await page.keyboard.down('Shift');
  while ((await page.evaluate(() => document.activeElement.dataset.key)) !== 'exit') await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  for (let i = 0; i < 6; i += 1) await page.keyboard.down('Enter'); // the ones after the first are repeated
  await page.keyboard.up('Enter');
  await mediaIs(page, 'paused');
  assert.equal(await page.evaluate(() => window.pauses), 1);
  assert.ok(await page.$('[role=dialog]'));
});

test('the text stops when the question opens, although the button is still held', async (t) => {
  const { page } = await recordScript(t);
  await page.keyboard.down('ArrowDown');
  await until(page, () => document.querySelector('.reading-box').scrollTop > 200);
  await page.keyboard.press('Escape');
  await waitFor(page, 'What do you want to do with it?');
  const [before, after] = await page.evaluate(async () => {
    const box = document.querySelector('.reading-box');
    const frame = () => new Promise(requestAnimationFrame);
    await frame();
    const before = box.scrollTop;
    for (let i = 0; i < 20; i += 1) await frame();
    return [before, box.scrollTop];
  });
  assert.equal(after, before);
  await page.keyboard.up('ArrowDown');
});

onBoth('saving what there is leads to the script, like Stop', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size });
  await press(page, 'Exit');
  await press(page, 'Save what I have');
  await at(page, ear);
  await micIsOff(page);
  await waitFor(page, 'Recording saved');
  assert.ok((await seconds(page, id)) >= 1);
  assert.equal((await rec(page, 'recordingsOf', id)).current.cut, false);
});

onBoth('discarding leads to the script, and Undo brings the take back', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size });
  await back(page);
  await press(page, 'Discard');
  await at(page, ear);
  await micIsOff(page);
  await waitFor(page, 'Recording discarded');
  assert.equal(await seconds(page, id), null);
  await press(page, 'Undo');
  await waitFor(page, 'Your recording');
  assert.ok((await seconds(page, id)) >= 1);
  await back(page);
  await at(page, '/library');
});

onBoth('leaving before a second does not ask, and leaves nothing', async (t, size) => {
  // A long time to press before the second is over, also in a busy computer.
  const { page, ear } = await openScript(t, { size });
  for (const [name, act] of Object.entries({ Esc: EXITS.Esc, Back: EXITS.Back })) {
    await page.evaluate(() => {
      window.medias = [];
      const { start } = MediaRecorder.prototype;
      // It leaves as soon as it records.
      MediaRecorder.prototype.start = function (...args) {
        MediaRecorder.prototype.start = start;
        const done = start.apply(this, args);
        window.isOn = true;
        return done;
      };
      window.isOn = false;
    });
    await press(page, 'Record your voice');
    await until(page, () => window.isOn && document.querySelector('.rec'));
    await act(page);
    await at(page, ear);
    await micIsOff(page);
    await noRows(page);
    assert.equal((await shown(page)).includes('discarded'), false, name);
  }
});

onBoth('leaving during the countdown does not ask', async (t, size) => {
  const { page, ear } = await openScript(t, { size, settings: { countdown: 10 } });
  for (const act of Object.values(EXITS)) {
    await press(page, 'Record your voice');
    await page.waitForSelector('.rec .countdown', { timeout: 5000 });
    await act(page);
    await at(page, ear);
    await micIsOff(page);
  }
  assert.equal(await page.evaluate(() => window.medias.length), 0);
  await back(page);
  await at(page, '/library');
});

onBoth('while the browser asks for permission one can leave, and the microphone that comes later is switched off', async (t, size) => {
  const { page, ear } = await openScript(t, {
    size,
    prepare: () => {
      const { getUserMedia } = MediaDevices.prototype;
      window.allow = [];
      MediaDevices.prototype.getUserMedia = async function (...args) {
        await new Promise((resolve) => window.allow.push(resolve));
        return getUserMedia.apply(this, args);
      };
    },
  });
  for (const act of Object.values(EXITS)) {
    await press(page, 'Record your voice');
    await waitFor(page, 'Allow the microphone when the browser asks');
    await act(page);
    await at(page, ear);
  }
  await page.evaluate(() => window.allow.forEach((allow) => allow()));
  await until(page, () => window.tracks.length === 3 && window.tracks.every(({ readyState }) => readyState === 'ended'));
  assert.equal(await hash(page), `#${ear}`);
  assert.equal(await page.evaluate(() => window.medias.length), 0);
});

test('closing the tab asks only while there is something to lose', async (t) => {
  const { page, ear } = await openScript(t);
  /** In the two ways that a browser may look at: Chrome needed the second one until its version 119. */
  const asks = () =>
    page.evaluate(() => {
      const event = document.createEvent('BeforeUnloadEvent');
      event.initEvent('beforeunload', false, true);
      const isStopped = !dispatchEvent(event);
      if (isStopped !== (event.returnValue !== '')) throw new Error(`stopped: ${isStopped}, "${event.returnValue}"`);
      return isStopped;
    });
  assert.equal(await asks(), false);
  await press(page, 'Record your voice');
  await recorded(page, 1);
  assert.equal(await asks(), true);
  await press(page, 'Stop');
  await at(page, ear);
  assert.equal(await asks(), false);
});

test('closing the browser while recording: Home has it', async (t) => {
  const { page, browser, server, profile } = await openScript(t);
  await go(page, '/new');
  await go(page, '/record');
  await recorded(page, 4); // a part is stored every 3 s
  await until(page, async () => (await (await import('./js/recordings.js')).audioOf) !== null);
  await browser.close();
  const { page: again } = await startApp(t, { args: FAKE_MIC, server, profile });
  await until(again, () => /Recording, /.test(document.querySelector('.last')?.innerText));
  await again.click('.last a');
  await until(again, () => /The recording stopped at 0:0\d\. What you had is saved\./.test(document.querySelector('main').innerText));
});

test('reloading opens the script', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 4 });
  const asked = new Promise((resolve) =>
    page.once('dialog', async (dialog) => {
      await dialog.accept();
      resolve(dialog.type());
    }),
  );
  await page.reload();
  assert.equal(await asked, 'beforeunload');
  await at(page, ear);
  await waitFor(page, 'The recording stopped at 0:0');
  assert.ok((await seconds(page, id)) >= 2.5);
  await back(page);
  await at(page, '/library');
});

// ---- starting over ----

onBoth('starting over begins again at once, with its countdown, and leaves only the new take', async (t, size) => {
  const { page, id, ear } = await openScript(t, { size, settings: { countdown: 3 } });
  await press(page, 'Record your voice');
  await recorded(page, 2);
  const [first] = await rows(page);
  await page.$eval('.rec [role=region]', (el) => (el.scrollTop = 500));
  await press(page, 'Start over');
  await page.waitForSelector('.rec .countdown', { timeout: 5000 });
  assert.equal(await scrolled(page), 0, 'the text is at its beginning again');
  assert.equal(await page.$('[role=dialog]'), null);
  await until(page, () => window.medias.length === 2);
  await recorded(page, 1);
  await press(page, 'Stop');
  await at(page, ear);
  const [only, another] = await rows(page);
  assert.equal(another, undefined);
  assert.notEqual(only.id, first.id);
  assert.ok((await seconds(page, id)) < 3);
  await micIsOff(page);
});

onBoth('starting over asks from 10 s on', async (t, size) => {
  const { page } = await recordScript(t, { size, atLeast: 10 });
  await press(page, 'Start over');
  await waitFor(page, 'Start over?');
  assert.match(await shown(page), /The 0:1\d you just recorded will be discarded\./);
  await mediaIs(page, 'paused');
  await press(page, 'Keep recording');
  await recorded(page, 11);
  assert.equal(await page.evaluate(() => window.medias.length), 1);
  await press(page, 'Start over');
  await waitFor(page, 'Start over?');
  await press(page, 'Start over');
  await until(page, () => window.medias.length === 2);
  await recorded(page, 1);
  assert.match(await page.$eval('.rec [role=timer]', (el) => el.textContent), /^0:0\d$/);
});

test('leaving while it counts to start over offers the first take back', async (t) => {
  const { page, id, ear } = await openScript(t, { settings: { countdown: 5 } });
  await press(page, 'Record your voice');
  await page.waitForSelector('.veil', { timeout: 5000 });
  await page.keyboard.press('Space');
  await recorded(page, 2);
  await press(page, 'Start over');
  await page.waitForSelector('.rec .countdown', { timeout: 5000 });
  await back(page);
  await at(page, ear);
  await micIsOff(page);
  await waitFor(page, 'Recording discarded');
  await press(page, 'Undo');
  await waitFor(page, 'Your recording');
  assert.ok((await seconds(page, id)) >= 2);
});

test('if the first take can not be deleted to start over, it says so and nothing is lost', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 2 });
  await failToStore(page, 'marks');
  await press(page, 'Start over');
  await waitFor(page, "Your changes aren't saved.");
  await micIsOff(page);
  await storeAgain(page);
  await press(page, 'Try again');
  await until(page, () => window.medias.length === 2);
  await recorded(page, 1);
  assert.equal((await rows(page)).length, 1, 'the first one is gone');
  await press(page, 'Stop');
  await at(page, ear);
  assert.ok((await seconds(page, id)) >= 1);
});

// ---- keys and the remote ----

const remotePress = async (page, key) => {
  await new Promise((resolve) => setTimeout(resolve, 170)); // closer than that, two are the same one
  await page.keyboard.press(key);
};

onBoth('Space stops', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size });
  await page.keyboard.press('Space');
  await at(page, ear);
  assert.ok((await seconds(page, id)) >= 1);
  await micIsOff(page);
});

test('Space stops too from the text, and presses the button that Tab got to', async (t) => {
  const { page, ear } = await recordScript(t);
  const tabTo = async (selector) => {
    for (let i = 0; i < 8; i += 1) {
      if (await page.evaluate((selector) => document.activeElement.matches(selector), selector)) return;
      await page.keyboard.press('Tab');
    }
    assert.fail(`Tab does not get to ${selector}`);
  };
  await tabTo('[data-key=over]');
  await page.keyboard.press('Space');
  await until(page, () => window.medias.length === 2);
  await recorded(page, 1);
  await tabTo('[role=region]');
  await page.keyboard.press('Space');
  await at(page, ear);
});

test('a double press on the remote does not stop it at once', async (t) => {
  const { page, id, ear } = await openScript(t, { settings: { countdown: 5 } });
  await press(page, 'Record your voice');
  await page.waitForSelector('.rec .countdown', { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 400)); // a screen that has just opened does not listen
  await remotePress(page, 'Enter'); // starts now
  await remotePress(page, 'Enter'); // the second one of the two
  await recorded(page, 1);
  assert.equal(await hash(page), `#/script/${id}/record`);
  await remotePress(page, 'Enter');
  await at(page, ear);
  assert.ok((await seconds(page, id)) >= 1);
});

const scrolled = (page) => page.$eval('.rec [role=region]', (el) => el.scrollTop);
/** Waits until the text is still, and says how many lines it is from the top. */
const linesDown = async (page) => {
  await page.evaluate(() => delete window.stillness);
  const place = await until(page, () => {
    const el = document.querySelector('.rec [role=region]');
    const { at, since } = window.stillness ?? {};
    if (at !== el.scrollTop) window.stillness = { at: el.scrollTop, since: performance.now() };
    else if (performance.now() - since > 250) return { lines: at / parseFloat(getComputedStyle(el).lineHeight) };
    return null;
  });
  return (await place.jsonValue()).lines;
};
const near = (actual, expected, margin = 0.1) =>
  assert.ok(Math.abs(actual - expected) <= margin, `${actual}, and not ${expected}`);

onBoth('Up and Down of the remote move the text', async (t, size) => {
  const { page, id } = await recordScript(t, { size });
  await remotePress(page, 'PageDown');
  near(await linesDown(page), 3);
  await remotePress(page, 'PageDown');
  near(await linesDown(page), 6);
  await remotePress(page, 'PageUp');
  near(await linesDown(page), 3);
  // Held, it goes on until it comes up.
  await page.keyboard.down('PageDown');
  await until(page, (from) => document.querySelector('.rec [role=region]').scrollTop > from + 400, await scrolled(page));
  await page.keyboard.up('PageDown');
  const there = await linesDown(page);
  assert.ok(there > 10, `${there} lines`);
  assert.equal(await hash(page), `#/script/${id}/record`);
  assert.equal(await page.evaluate(() => window.medias.at(-1).state), 'recording');
});

test('the arrows move the text, and so does the wheel', async (t) => {
  const { page } = await recordScript(t);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  near(await linesDown(page), 6);
  await page.keyboard.press('ArrowUp');
  near(await linesDown(page), 3);
  await page.keyboard.down('ArrowDown');
  await until(page, (from) => document.querySelector('.rec [role=region]').scrollTop > from + 400, await scrolled(page));
  await page.evaluate(() => dispatchEvent(new Event('blur'))); // the key comes up in another window
  const there = await linesDown(page);
  await page.keyboard.up('ArrowDown');
  const box = await page.$('.rec [role=region]');
  await box.hover();
  await page.mouse.wheel({ deltaY: -200 });
  await until(page, (lines) => {
    const el = document.querySelector('.rec [role=region]');
    return el.scrollTop / parseFloat(getComputedStyle(el).lineHeight) < lines;
  }, there);
  await linesDown(page);
});

test('who prefers less motion sees the text jump, not slide', async (t) => {
  const { page } = await openScript(t);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await press(page, 'Record your voice');
  await recorded(page, 1);
  await page.evaluate(() => {
    window.places = new Set();
    const box = document.querySelector('.rec [role=region]');
    const look = () => {
      window.places.add(Math.round((box.scrollTop / parseFloat(getComputedStyle(box).lineHeight)) * 10) / 10);
      requestAnimationFrame(look);
    };
    look();
  });
  await remotePress(page, 'PageDown');
  near(await linesDown(page), 3);
  assert.deepEqual(await page.evaluate(() => [...window.places]), [0, 3]);
});

// ---- when something fails ----

onBoth('a blocked microphone says how to allow it', async (t, size) => {
  const { page, id, ear } = await openScript(t, { size });
  await refuseMic(page, 'NotAllowedError');
  await press(page, 'Record your voice');
  await waitFor(page, "Reverb can't use the microphone");
  assert.match(await shown(page), /Tap the icon next to the web address, allow the microphone, then try again\./);
  assert.equal((await shown(page)).includes('Stop'), false);
  // The person allows it, and it goes on from there.
  await refuseMic(page, null);
  await press(page, 'Try again');
  await recorded(page, 1);
  await press(page, 'Stop');
  await at(page, ear);
  assert.ok((await seconds(page, id)) >= 1);
});

test('in the installed app there is no address: it names the settings', async (t) => {
  const { page } = await openScript(t);
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  await refuseMic(page, 'NotAllowedError');
  await press(page, 'Record your voice');
  await waitFor(page, "Open this app's permissions in your device or browser settings");
  assert.equal((await shown(page)).includes('next to the web address'), false);
});

onBoth('every way out of a microphone that can not be used', async (t, size) => {
  const { page, ear } = await openScript(t, { size });
  await refuseMic(page, 'NotFoundError');
  for (const act of Object.values(EXITS)) {
    await press(page, 'Record your voice');
    await waitFor(page, 'No microphone found');
    await waitFor(page, 'Connect one and try again, or use an audio file.');
    await act(page);
    await at(page, ear);
  }
});

/** From the screen that could not record: the page of the script has a button with that name too. */
async function chooseAudio(page, path) {
  await until(page, () => document.querySelector('.trouble') !== null);
  const [chooser] = await Promise.all([page.waitForFileChooser({ timeout: 5000 }), press(page, 'Use an audio file')]);
  await chooser.accept([path]);
}

onBoth('without a microphone an audio file does the same, and waits if there was a recording', async (t, size) => {
  const path = await makeFile(t, 'voz.wav', toneFile(2));
  const { page, id, ear } = await openScript(t, { size });
  await refuseMic(page, 'NotFoundError');
  await press(page, 'Record your voice');
  await chooseAudio(page, path);
  await at(page, ear);
  await waitFor(page, '“voz.wav” opened');
  await waitFor(page, 'Your recording');
  const { current } = await rec(page, 'recordingsOf', id);
  assert.deepEqual([Math.round(current.seconds), current.source, current.text], [2, 'file', TEXT]);
  await press(page, 'Record again');
  await chooseAudio(page, path);
  await at(page, ear);
  await waitFor(page, 'Which one do you want to keep?');
  assert.equal((await rec(page, 'recordingsOf', id)).current.id, current.id);
  await back(page);
  await at(page, '/library');
});

test('without a microphone, Record now takes an audio file, which gives the script its name', async (t) => {
  const path = await makeFile(t, 'Mi voz.wav', toneFile(2));
  const { page, id } = await openScript(t);
  await refuseMic(page, 'NotAllowedError');
  await go(page, '/new');
  await go(page, '/record');
  await chooseAudio(page, path);
  const made = await atNewScript(page, id);
  assert.equal((await call(page, 'getScript', made)).title, 'Mi voz');
  await back(page);
  await at(page, '/new');
});

test('a file that will not play is told there, and there is how to go on', async (t) => {
  const words = await makeFile(t, 'notas.mp3', 'Only words');
  const sound = await makeFile(t, 'voz.wav', toneFile(2));
  const { page, ear } = await openScript(t);
  await refuseMic(page, 'NotAllowedError');
  await press(page, 'Record your voice');
  await chooseAudio(page, words);
  await waitFor(page, "“notas.mp3” won't play in this browser. Try an MP3, M4A or WAV file.");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')?.includes('notas.mp3')), true, 'it is read');
  assert.match(await shown(page), /Use an audio file Try again/);
  assert.equal(await page.$$eval('.trouble .btn.primary', (all) => all.map((each) => each.textContent).join()), 'Use an audio file');
  await chooseAudio(page, sound);
  await at(page, ear);
  await waitFor(page, 'Your recording');
});

test('leaving while an audio opens does not lose it', async (t) => {
  const path = await makeFile(t, 'voz.wav', toneFile(2));
  const { page, id, ear } = await openScript(t);
  await refuseMic(page, 'NotFoundError');
  await press(page, 'Record your voice');
  await readSlowly(page);
  await chooseAudio(page, path);
  await waitFor(page, 'Loading');
  await press(page, 'Exit');
  await at(page, ear);
  await waitFor(page, 'Loading'); // it is still on its way
  await go(page, '/library');
  await page.evaluate(() => window.finishReading());
  await waitFor(page, '“voz.wav” opened');
  assert.equal(await hash(page), '#/library');
  assert.equal(Math.round(await seconds(page, id)), 2);
});

test('an audio that opens when the person is recording at last does not take them out', async (t) => {
  const path = await makeFile(t, 'voz.wav', toneFile(3));
  const { page, id, ear } = await openScript(t);
  await refuseMic(page, 'NotAllowedError');
  await press(page, 'Record your voice');
  await readSlowly(page);
  await chooseAudio(page, path);
  await waitFor(page, 'Loading');
  await refuseMic(page, null);
  await press(page, 'Try again');
  await recorded(page, 1);
  await page.evaluate(() => window.finishReading());
  await until(page, async (id) => (await import('./js/recordings.js')).recordingsOf(id).current !== null, id);
  await recorded(page, 2);
  await press(page, 'Stop');
  await at(page, ear);
  await waitFor(page, 'Which one do you want to keep?');
  assert.equal(Math.round(await seconds(page, id)), 3);
});

test('an audio that waits for a choice while the person records is said when they leave', async (t) => {
  const path = await makeFile(t, 'voz.wav', toneFile(3));
  const { page, id } = await openScript(t, { recording: { seconds: 1 } });
  await refuseMic(page, 'NotAllowedError');
  await press(page, 'Record again');
  await readSlowly(page);
  await chooseAudio(page, path);
  await waitFor(page, 'Loading');
  await refuseMic(page, null);
  await press(page, 'Try again');
  await recorded(page, 1);
  await page.evaluate(() => window.finishReading());
  await until(page, async (id) => (await import('./js/recordings.js')).recordingsOf(id).waiting !== null, id);
  await press(page, 'Stop');
  await atNewScript(page, id);
  await waitFor(page, '“voz.wav” opened');
  await waitFor(page, 'Recording saved');
  assert.equal(Math.round(await seconds(page, id, 'waiting')), 3);
});

test('without https it can not record, and offers a file', async (t) => {
  const path = await makeFile(t, 'voz.wav', toneFile(2));
  const words = await makeFile(t, 'notas.mp3', 'Only words');
  const { page, ear } = await openScript(t, { recording: { seconds: 1 } });
  await page.evaluate(() => Object.defineProperty(window, 'isSecureContext', { value: false }));
  await press(page, 'Record again');
  await waitFor(page, 'Recording needs a secure address (https).');
  assert.equal((await shown(page)).includes('Try again'), false, 'it would fail the same way');
  await chooseAudio(page, words);
  await waitFor(page, '“notas.mp3” won');
  assert.equal((await shown(page)).includes('Try again'), false, 'it still would');
  await chooseAudio(page, path);
  await at(page, ear);
  await waitFor(page, 'Which one do you want to keep?');
});

test('a microphone that goes away during the countdown is told like one that is not there', async (t) => {
  const { page } = await openScript(t, { settings: { countdown: 3 } });
  await press(page, 'Record your voice');
  await page.waitForSelector('.rec .countdown', { timeout: 5000 });
  await page.evaluate(() => window.tracks[0].stop());
  await waitFor(page, 'No microphone found');
  await press(page, 'Try again');
  await recorded(page, 1);
});

/** Arguments for a microphone that only hears silence. */
async function silentMic(t) {
  const folder = await mkdtemp(join(tmpdir(), 'reverb-mic-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const file = join(folder, 'silence.wav');
  await writeFile(file, toneFile(10, { silent: true }));
  return [...FAKE_MIC, `--use-file-for-fake-audio-capture=${file}`];
}

onBoth('a take without sound is not saved: it can be heard, recorded again or left', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size, args: await silentMic(t) });
  await press(page, 'Stop');
  await waitFor(page, 'That recording has no sound');
  await waitFor(page, "Check that the microphone isn't muted or covered, then record again.");
  await micIsOff(page);
  assert.equal(await seconds(page, id), null);
  const [first] = await rows(page);

  await page.evaluate(() => {
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = function () {
      window.sound = this;
      return play.call(this);
    };
  });
  await press(page, 'Listen');
  await until(page, () => window.sound && !window.sound.paused);
  await press(page, 'Pause');
  await until(page, () => window.sound.paused);
  await press(page, 'Listen');
  await until(page, () => !window.sound.paused);

  await press(page, 'Record again');
  await until(page, () => window.medias.length === 2);
  assert.equal(await page.evaluate(() => window.sound.paused), true, 'it does not sound over the new take');
  await recorded(page, 1);
  assert.equal((await rows(page)).some((row) => row.id === first.id), false);
  await press(page, 'Stop');
  await waitFor(page, 'That recording has no sound');
  await press(page, 'Exit');
  await at(page, ear);
  await waitFor(page, 'Recording discarded');
  await press(page, 'Undo');
  await waitFor(page, 'Your recording');
  assert.ok((await seconds(page, id)) >= 1);
});

test('the second tap of a double tap on Stop does not delete the take without sound', async (t) => {
  const { page } = await recordScript(t, { args: await silentMic(t) });
  await page.evaluate(() => {
    // It falls on whatever is there as soon as the take is over.
    new MutationObserver((_, observer) => {
      const again = [...document.querySelectorAll('button')].find((each) => each.innerText.trim() === 'Record again');
      if (!again) return;
      observer.disconnect();
      const { x, y } = again.getBoundingClientRect();
      window.place = { x: x + 20, y: y + 20 };
    }).observe(document.getElementById('full'), { childList: true, subtree: true });
  });
  await press(page, 'Stop');
  const place = await until(page, () => window.place);
  const { x, y } = await place.jsonValue();
  await page.mouse.click(x, y);
  await waitFor(page, 'That recording has no sound');
  assert.equal((await rows(page)).length, 1);
  assert.equal(await page.evaluate(() => window.medias.length), 1);
});

onBoth('a take that something interrupts is saved, and the script says it', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size, atLeast: 2 });
  await page.evaluate(() => {
    window.tracks[0].stop(); // unplugged
    window.tracks[0].dispatchEvent(new Event('ended'));
  });
  await at(page, ear);
  await waitFor(page, 'The recording stopped at 0:0');
  assert.equal((await rec(page, 'recordingsOf', id)).current.cut, true);
  assert.equal((await shown(page)).includes('Recording saved'), false);
  await micIsOff(page);
});

test('something interrupts it while it asks: the question goes and the take is saved', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 2 }); // the sound is a little shorter than the clock
  await press(page, 'Exit');
  await waitFor(page, 'What do you want to do with it?');
  await page.evaluate(() => window.tracks[0].dispatchEvent(new Event('ended')));
  await at(page, ear);
  assert.equal(await page.$('[role=dialog]'), null);
  assert.ok((await seconds(page, id)) >= 1);
  await micIsOff(page);
});

for (const wrong of [0, 0.4]) {
  test(`the browser says that the sound lasts ${wrong} s: the take is saved all the same`, async (t) => {
    const { page, id, ear } = await openScript(t);
    await page.evaluate((wrong) => {
      const { set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { configurable: true, set, get: () => wrong });
    }, wrong);
    await press(page, 'Record your voice');
    await recorded(page, 4);
    await page.evaluate(() => window.tracks[0].dispatchEvent(new Event('ended')));
    await at(page, ear);
    await waitFor(page, 'The recording stopped at 0:0');
    assert.ok((await seconds(page, id)) >= 4);

    // The page does not run for a while, and then the person presses Stop.
    await press(page, 'Record again');
    await recorded(page, 1);
    await page.evaluate(() => {
      const over = performance.now() + 3000;
      while (performance.now() < over);
    });
    await press(page, 'Stop');
    await at(page, ear);
    await waitFor(page, 'Which one do you want to keep?');
    assert.ok((await seconds(page, id, 'waiting')) >= 4);

    // And once more, leaving without saying what to do with it.
    await go(page, '/record');
    await recorded(page, 1);
    await page.evaluate(() => window.tracks.at(-1).dispatchEvent(new Event('ended')));
    await go(page, '/library');
    await until(page, async () => (await import('./js/recordings.js')).allRecordings().length === 3);
  });
}

test('interrupted before a second, it does not blame the microphone, and there is nothing left', async (t) => {
  const { page } = await openScript(t);
  await page.evaluate(() => {
    const { start } = MediaRecorder.prototype;
    MediaRecorder.prototype.start = function (...args) {
      MediaRecorder.prototype.start = start;
      start.apply(this, args);
      window.tracks[0].stop();
      window.tracks[0].dispatchEvent(new Event('ended')); // a call that comes in
    };
  });
  await press(page, 'Record your voice');
  await waitFor(page, 'The recording stopped before it began. Try again.');
  assert.equal((await shown(page)).includes('No microphone found'), false);
  await micIsOff(page);
  await noRows(page);
  await press(page, 'Record again');
  await recorded(page, 1);
});

/** From then on, the parts that are recorded can't be stored: for lack of space, or for any other error. */
const failSound = (page, name = 'QuotaExceededError') =>
  page.evaluate((name) => {
    const { add } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.add = function (...args) {
      const { transaction } = this;
      if (this.name === 'audio') {
        Object.defineProperty(transaction, 'error', { value: new DOMException('No', name) });
        queueMicrotask(() => transaction.abort());
      }
      return add.apply(this, args);
    };
  }, name);
const NO_SPACE = 'This device ran out of space and the recording stopped. Save it as a file to keep it whole.';
const NOT_SAVED = "The recording stopped because it couldn't be saved here. Save it as a file before you leave.";
const WAITS = "Your last recording is safe, but it couldn't be added to its script yet. Keep Reverb open.";
const PART_WAITS =
  "Part of your last recording is saved, but it couldn't be added to its script yet. Keep Reverb open.";
const LOST = "The recording couldn't be saved on this device. You'll need to record it again.";
const NOT_DISCARDED = "The recording couldn't be discarded. It's still in its script.";

/** Keeps in `toasts` the messages that come from then on. */
const spyToasts = (page) =>
  page.evaluate(() => {
    window.toasts = [];
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes) {
        for (const el of addedNodes) window.toasts.push(el.querySelector('.message').textContent);
      }
    }).observe(document.getElementById('toast'), { childList: true });
  });
const toasted = (page, text) =>
  until(page, (text) => window.toasts.includes(text), text).catch(async () =>
    assert.fail(`No message says "${text}", but ${JSON.stringify(await page.evaluate(() => window.toasts))}`),
  );

/** From then on nothing can be read or stored, until `mendDatabase`: then the page is seen again. */
const breakDatabase = (page) =>
  page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (...args) {
      if (window.isBroken) throw new DOMException('No', 'UnknownError');
      return transaction.apply(this, args);
    };
    window.isBroken = true;
  });
const mendDatabase = (page) =>
  page.evaluate(() => {
    window.isBroken = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });

/** What the line under the heading says. */
const line = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.storage-line:not([hidden]) p')].map((each) => each.textContent));

/** The length of what was saved as a file, instead of saving it. */
const catchFiles = (page) =>
  page.evaluate(() => {
    window.files = [];
    const { createObjectURL } = URL;
    let last;
    URL.createObjectURL = (blob) => {
      last = blob;
      return createObjectURL.call(URL, blob);
    };
    HTMLAnchorElement.prototype.click = function () {
      window.files.push({ name: this.download, blob: last });
    };
  });
const savedFile = async (page) => {
  await until(page, () => window.files.length > 0);
  return page.evaluate(async () => {
    const { name, blob } = window.files.pop();
    const sound = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(await blob.arrayBuffer());
    return { name, seconds: sound.duration };
  });
};

onBoth('without space it stays, and all of it can be saved as a file', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size, atLeast: 4 });
  await catchFiles(page);
  await failSound(page);
  await press(page, 'Stop'); // what does not fit is the end, while it is stopping
  await waitFor(page, NO_SPACE);
  assert.equal(await hash(page), `#/script/${id}/record`);
  await micIsOff(page);
  await press(page, 'Save recording as a file');
  const file = await savedFile(page);
  assert.equal(file.name, 'My desk.webm');
  assert.ok(file.seconds > 3.5, `${file.seconds} s`);
  await press(page, 'Exit');
  await at(page, ear);
  await waitFor(page, 'The recording stopped at 0:03');
  near(await seconds(page, id), 3, 0.4);
});

test('without space for any of it, there is nothing in the script, and the file has it', async (t) => {
  const { page, id, ear } = await openScript(t);
  await failSound(page);
  await catchFiles(page);
  await press(page, 'Record your voice');
  await waitFor(page, NO_SPACE); // by itself, when the first part does not fit
  await press(page, 'Save recording as a file');
  assert.ok((await savedFile(page)).seconds > 2.5);
  await back(page);
  await at(page, ear);
  assert.equal(await seconds(page, id), null);
  await noRows(page);
});

test('when the whole database fails before anything is stored, the panel offers the file and no line speaks of it', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 1 });
  await catchFiles(page);
  await breakDatabase(page);
  await press(page, 'Stop');
  await waitFor(page, NOT_SAVED);
  await press(page, 'Save recording as a file');
  assert.ok((await savedFile(page)).seconds > 0.8);
  await press(page, 'Exit');
  await at(page, ear);
  assert.deepEqual(await line(page), []);
  await mendDatabase(page);
  await noRows(page);
  assert.equal(await seconds(page, id), null);
});

for (const [why, name, text] of [
  ['for lack of space', 'QuotaExceededError', NO_SPACE],
  ['for another reason', 'UnknownError', NOT_SAVED],
]) {
  onBoth(`the end can not be stored ${why}, and the rest has no place: the file is what has all of it`, async (t, size) => {
    const { page, id, ear } = await recordScript(t, { size, atLeast: 4 });
    await catchFiles(page);
    await failSound(page, name);
    await failToStore(page, 'scripts');
    await press(page, 'Stop');
    await waitFor(page, text);
    assert.equal(await page.$eval('.trouble .btn', (el) => el.innerText.trim()), 'Save recording as a file');
    await press(page, 'Try again');
    await waitFor(page, text);
    await press(page, 'Save recording as a file');
    assert.ok((await savedFile(page)).seconds > 3.5);
    await press(page, 'Exit');
    await at(page, ear);
    await waitFor(page, PART_WAITS);
    assert.deepEqual(await line(page), [PART_WAITS]);
    assert.equal(await seconds(page, id), null);
    await storeAgain(page);
    await press(page, 'Try again');
    await waitFor(page, 'The recording stopped at 0:03. What you had is saved.');
    assert.deepEqual(await line(page), []);
    near(await seconds(page, id), 3, 0.4);
  });
}

test('trying again gives what fitted its place, and the file is still offered', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 4 });
  await failSound(page);
  await failToStore(page, 'scripts');
  await press(page, 'Stop');
  await waitFor(page, NO_SPACE);
  await storeAgain(page);
  await press(page, 'Try again');
  await until(page, async (id) => (await import('./js/recordings.js')).recordingsOf(id).current !== null, id);
  await waitForNo(page, 'Try again');
  await waitFor(page, NO_SPACE);
  assert.ok((await shown(page)).includes('Save recording as a file'));
  await press(page, 'Exit');
  await at(page, ear);
  assert.deepEqual(await line(page), []);
});

test('when a part can not be stored for another reason, it does not speak of space', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 4 });
  await catchFiles(page);
  await failSound(page, 'UnknownError');
  await waitFor(page, NOT_SAVED); // by itself, when the next part comes
  assert.equal((await shown(page)).includes('space'), false);
  await micIsOff(page);
  await press(page, 'Save recording as a file');
  assert.ok((await savedFile(page)).seconds > 3.5);
  await press(page, 'Exit');
  await at(page, ear);
  await waitFor(page, 'The recording stopped at 0:03');
  near(await seconds(page, id), 3, 0.4);
});

test('without a script, what fitted gets one, and Exit leads to it', async (t) => {
  const { page, id } = await openScript(t);
  for (const act of [EXITS.Exit, EXITS.Esc]) {
    const known = (await call(page, 'allScripts')).map((script) => script.id);
    await go(page, '/new');
    await go(page, '/record');
    await recorded(page, 4);
    const restore = await page.evaluateHandle(() => {
      const { add } = IDBObjectStore.prototype;
      return () => void (IDBObjectStore.prototype.add = add);
    });
    await failSound(page);
    await waitFor(page, NO_SPACE);
    await restore.evaluate((restore) => restore());
    await act(page);
    const made = await atNewScript(page, ...known);
    await waitFor(page, 'The recording stopped at 0:0');
    near(await seconds(page, made), 3, 0.4);
    await back(page);
    await at(page, '/new');
  }
  assert.equal(await seconds(page, id), null);
});

test('discarding a take whose end does not fit discards it all the same', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 4 }); // some of it is stored already
  await press(page, 'Exit');
  await waitFor(page, 'What do you want to do with it?');
  await failSound(page);
  await press(page, 'Discard');
  await at(page, ear);
  await waitFor(page, 'Recording discarded');
  assert.deepEqual(await rec(page, 'recordingsOf', id), { current: null, waiting: null });
  assert.equal((await rows(page)).filter((row) => !row.deletedBy).length, 0);
  await micIsOff(page);
  await press(page, 'Undo');
  await waitFor(page, 'The recording stopped at 0:03. What you had is saved.'); // the end of it is not there
});

test('discarding a take of which nothing was stored offers no Undo, and leaves nothing', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 1 });
  await failSound(page);
  await press(page, 'Exit');
  await waitFor(page, 'What do you want to do with it?');
  await press(page, 'Discard');
  await at(page, ear);
  await waitFor(page, 'Recording discarded');
  assert.equal(await page.evaluate(() => document.querySelector('#toast .toast .btn')), null);
  await noRows(page);
  assert.equal(await seconds(page, id), null);
  await micIsOff(page);
});

onBoth('a take that can not be kept stays on the screen, to try again or to save it', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size, atLeast: 4 });
  await catchFiles(page);
  // The sound is stored, but not its place in the script.
  await failToStore(page, 'scripts');
  await press(page, 'Stop');
  await waitFor(page, "Your changes aren't saved. Keep this page open and try again.");
  assert.equal(await hash(page), `#/script/${id}/record`);
  await micIsOff(page);
  await press(page, 'Try again');
  await waitFor(page, "Your changes aren't saved. Keep this page open and try again.");
  await press(page, 'Save recording as a file');
  assert.ok((await savedFile(page)).seconds > 3.5);
  await storeAgain(page);
  await press(page, 'Try again');
  await at(page, ear);
  await waitFor(page, 'Recording saved');
  assert.ok((await seconds(page, id)) >= 4);
});

test('leaving a take that could not be kept does not lose it', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 2 });
  await failToStore(page, 'scripts');
  await press(page, 'Stop');
  await waitFor(page, "Your changes aren't saved.");
  await storeAgain(page);
  await press(page, 'Exit');
  await at(page, ear);
  await waitFor(page, 'What you had is saved.');
  assert.ok((await seconds(page, id)) >= 2);
});

onBoth('leaving one while it still can not be kept says that it waits, until it has its place', async (t, size) => {
  const { page, id, ear } = await recordScript(t, { size, atLeast: 2 });
  await failToStore(page, 'scripts');
  await press(page, 'Stop');
  await waitFor(page, "Your changes aren't saved.");
  await press(page, 'Exit');
  await at(page, ear);
  await waitFor(page, WAITS);
  assert.equal(await seconds(page, id), null);
  assert.equal((await rows(page))[0].state, 'taking');
  await micIsOff(page);
  // Another change that is stored is enough.
  await storeAgain(page);
  await call(page, 'updateScript', id, { title: 'Another title' });
  await waitFor(page, 'What you had is saved.');
  await until(page, () => document.querySelector('.storage-line').hidden);
  assert.ok((await seconds(page, id)) >= 2);
  assert.equal((await rows(page)).length, 1);
});

test('one that waits is tried again when the page is seen again, with its button and when the app opens', async (t) => {
  const { page, id, ear, server, profile, browser } = await openScript(t);
  const ways = {
    seen: () => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange'))),
    button: () => press(page, 'Try again'),
  };
  for (const [name, again] of Object.entries(ways)) {
    await go(page, `/script/${id}/record`);
    await recorded(page, 2);
    await failToStore(page, 'scripts');
    await page.keyboard.press('Space');
    await waitFor(page, "Your changes aren't saved.");
    await page.keyboard.press('Escape');
    await at(page, ear);
    await waitFor(page, WAITS);
    await storeAgain(page);
    await again();
    await until(page, () => document.querySelector('.storage-line').hidden);
    const { current } = await rec(page, 'recordingsOf', id);
    assert.ok(current, name);
    await rec(page, 'changeRecordings', [{ id: current.id, patch: { deletedBy: 'over' } }]);
  }
  await go(page, `/script/${id}/record`);
  await recorded(page, 4);
  await failToStore(page, 'scripts');
  await page.keyboard.press('Space');
  await waitFor(page, "Your changes aren't saved.");
  await page.keyboard.press('Escape');
  await waitFor(page, WAITS);
  await browser.close();
  const { page: next } = await startApp(t, { args: FAKE_MIC, server, profile, path: `#${ear}` });
  await waitFor(next, 'What you had is saved.');
  assert.deepEqual(await line(next), []);
});

test('the reason of a script goes before the one of a take that waits', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 2 });
  await failToStore(page, 'scripts');
  await call(page, 'updateScript', id, { title: 'Not stored' });
  await press(page, 'Stop');
  await waitFor(page, "Your changes aren't saved.");
  await press(page, 'Exit');
  await at(page, ear);
  await waitFor(page, WAITS);
  assert.deepEqual(await line(page), ["Your changes aren't saved. Keep this page open and try again.", WAITS]);
  await storeAgain(page);
  await press(page, 'Try again');
  await until(page, () => document.querySelector('.storage-line').hidden);
  await waitFor(page, 'What you had is saved.');
  assert.equal((await call(page, 'getScript', id)).title, 'Not stored');
});

test('a take that can not be discarded stays too', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 2 });
  await press(page, 'Exit');
  await waitFor(page, 'What do you want to do with it?');
  await failToStore(page, 'marks');
  await press(page, 'Discard');
  await waitFor(page, "Your changes aren't saved.");
  assert.equal(await hash(page), `#/script/${id}/record`);
  assert.ok((await shown(page)).includes('Save recording as a file'));
  await storeAgain(page);
  await press(page, 'Try again');
  await at(page, ear);
  await waitFor(page, 'Recording discarded');
  assert.equal(await seconds(page, id), null);
});

test('if both places were taken meanwhile, it goes to the script where the take is', async (t) => {
  const { page, id } = await recordScript(t, { recording: { seconds: 5 } });
  await saveRecording(page, id, { seconds: 4, state: 'waiting' }); // as another tab would
  await press(page, 'Stop');
  const made = await atNewScript(page, id);
  assert.ok((await seconds(page, made)) >= 1);
  assert.equal((await call(page, 'getScript', made)).text, TEXT);
  assert.deepEqual([await seconds(page, id), await seconds(page, id, 'waiting')], [5, 4]);
});

/** The browser takes its time to give the end of the sound: until `finishSound`. */
const slowToFinish = () => {
  const { addEventListener } = EventTarget.prototype;
  MediaRecorder.prototype.addEventListener = function (type, listener) {
    const late = (event) => (window.finish = () => listener(event));
    addEventListener.call(this, type, type === 'stop' ? late : listener);
  };
};
async function finishSound(page) {
  await until(page, () => window.finish);
  await page.evaluate(() => {
    window.finish();
    window.finish = null;
  });
}

test('while it is being saved it says so, a second press does nothing and one can leave', async (t) => {
  const { page, id, ear } = await recordScript(t, { prepare: slowToFinish });
  await press(page, 'Stop');
  await waitFor(page, 'Saving');
  await micIsOff(page);
  assert.equal(await page.evaluate(() => document.getElementById('live').textContent), 'Saving');
  await page.keyboard.press('Space');
  await betweenTaps();
  for (const key of ['stop', 'over']) {
    const { x, y } = await page.$eval(`.rec [data-key=${key}]`, (el) => el.getBoundingClientRect().toJSON());
    await page.mouse.click(x + 20, y + 20);
  }
  assert.equal(await page.$('[role=dialog]'), null);
  await finishSound(page);
  await at(page, ear);
  assert.equal((await rows(page)).length, 1);
  assert.ok((await seconds(page, id)) >= 1);

  await press(page, 'Record again');
  await recorded(page, 1);
  await press(page, 'Stop');
  await waitFor(page, 'Saving');
  await back(page);
  await at(page, ear);
  await finishSound(page);
  await waitFor(page, 'Which one do you want to keep?'); // it was saved all the same
  assert.equal(await hash(page), `#${ear}`);
});

/** Stops, leaves while it is being saved, and only then `fail` and the end of the sound come. */
async function leaveWhileSaving(page, ear, fail = async () => {}) {
  await press(page, 'Stop');
  await waitFor(page, 'Saving');
  await back(page);
  await at(page, ear);
  await fail();
  await finishSound(page);
}

test('leaving while it is saved, and then it can not be kept: it waits, and says so', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 2, prepare: slowToFinish });
  await leaveWhileSaving(page, ear, () => failToStore(page, 'scripts'));
  await waitFor(page, WAITS);
  await micIsOff(page);
  assert.equal(await seconds(page, id), null);
  await storeAgain(page);
  await press(page, 'Try again');
  await waitFor(page, 'What you had is saved.');
  assert.deepEqual(await line(page), []);
  assert.ok((await seconds(page, id)) >= 2);
});

const CUT = 'The recording stopped at 0:03. What you had is saved.';
const messages = (page) => page.evaluate(() => window.toasts);

for (const [why, name] of Object.entries({ 'for lack of space': 'QuotaExceededError', 'for another reason': 'UnknownError' })) {
  test(`leaving while it is saved, and the end can not be stored ${why}: the page of the script says it once`, async (t) => {
    const { page, id, ear } = await recordScript(t, { atLeast: 4, prepare: slowToFinish });
    await spyToasts(page);
    await failSound(page, name);
    await leaveWhileSaving(page, ear);
    await waitFor(page, CUT);
    near(await seconds(page, id), 3, 0.4);
    assert.equal((await rows(page))[0].state, 'current');
    await micIsOff(page);
    assert.equal(await hash(page), `#${ear}`);
    await go(page, '/library'); // what waits to be said is said here
    await at(page, '/library');
    assert.deepEqual(await messages(page), []);
  });

  for (const elsewhere of ['/library', '/script/{id}/screen']) {
    test(`the same ${why}, seen from ${elsewhere}: a message says how much is in the script`, async (t) => {
      const { page, id, ear } = await recordScript(t, { atLeast: 4, prepare: slowToFinish });
      const path = elsewhere.replace('{id}', id);
      await spyToasts(page);
      await failSound(page, name);
      await leaveWhileSaving(page, ear, async () => {
        await go(page, path);
        await at(page, path);
      });
      await toasted(page, CUT);
      near(await seconds(page, id), 3, 0.4);
      assert.deepEqual(await messages(page), [CUT]);
      assert.equal(await hash(page), `#${path}`);
    });
  }
}

test('leaving while it is saved, and neither the end nor its place can be stored: it does not say that it is safe', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 4, prepare: slowToFinish });
  await failSound(page);
  await leaveWhileSaving(page, ear, () => failToStore(page, 'scripts'));
  await waitFor(page, PART_WAITS);
  assert.deepEqual(await line(page), [PART_WAITS]);
  await storeAgain(page);
  await press(page, 'Try again');
  await waitFor(page, 'The recording stopped at 0:03. What you had is saved.');
  assert.deepEqual(await line(page), []);
  near(await seconds(page, id), 3, 0.4);
});

/** Why nothing of a take can be stored: there is no room for its sound, or the whole database fails. */
const NOTHING_FITS = { 'without space': failSound, 'without a database': breakDatabase };

for (const [why, fail] of Object.entries(NOTHING_FITS)) {
  test(`leaving while it is saved, ${why} for any of it: it says that it was lost`, async (t) => {
    const { page, id, ear } = await recordScript(t, { atLeast: 1, prepare: slowToFinish });
    await spyToasts(page);
    await fail(page);
    await leaveWhileSaving(page, ear);
    await toasted(page, LOST);
    assert.deepEqual(await messages(page), [LOST]);
    assert.deepEqual(await line(page), []);
    await mendDatabase(page);
    await noRows(page);
    assert.equal(await seconds(page, id), null);
  });

  for (const isAsking of [false, true]) {
    test(`leaving in any other way ${why}${isAsking ? ', while it asks' : ''}: it says that it was lost`, async (t) => {
      const { page } = await recordScript(t, { atLeast: 1 });
      await spyToasts(page);
      if (isAsking) {
        await press(page, 'Exit');
        await waitFor(page, 'What do you want to do with it?');
      }
      await fail(page);
      await go(page, '/library');
      await at(page, '/library');
      await toasted(page, LOST);
      assert.deepEqual(await messages(page), [LOST]);
      await micIsOff(page);
    });
  }
}

test('leaving in the first second says nothing, also if it could not be stored: there was nothing to lose', async (t) => {
  const { page, ear } = await openScript(t);
  await spyToasts(page);
  await failSound(page);
  await page.evaluate(() => {
    const now = performance.now();
    performance.now = () => now;
  });
  await press(page, 'Record your voice');
  await mediaIs(page, 'recording');
  await page.keyboard.press('Escape');
  await at(page, ear);
  await micIsOff(page);
  await noRows(page);
  assert.deepEqual(await messages(page), []);
});

test('a part that was stored, although it seemed to fail, is not said to be lost', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 2, prepare: slowToFinish });
  await spyToasts(page);
  await page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
      const tx = transaction.call(this, stores, mode, ...rest);
      if (mode !== 'readwrite' || window.hasSeemed) return tx;
      window.hasSeemed = true;
      Object.defineProperty(tx, 'oncomplete', { set: () => tx.addEventListener('complete', () => tx.onabort()) });
      return tx;
    };
  });
  await leaveWhileSaving(page, ear);
  await waitFor(page, 'What you had is saved.');
  assert.ok((await seconds(page, id)) >= 2);
  assert.equal(await page.evaluate(() => window.hasSeemed), true);
  await go(page, '/library');
  await at(page, '/library');
  assert.deepEqual(await messages(page), []);
});

test('leaving while it is discarded, with nothing stored: it says that it was discarded, not that it was lost', async (t) => {
  const { page, ear } = await recordScript(t, { atLeast: 1, prepare: slowToFinish });
  await spyToasts(page);
  await failSound(page);
  await press(page, 'Exit');
  await waitFor(page, 'What do you want to do with it?');
  await press(page, 'Discard');
  await waitFor(page, 'Loading');
  await press(page, 'Exit');
  await at(page, ear);
  await finishSound(page);
  await toasted(page, 'Recording discarded');
  await noRows(page);
  assert.deepEqual(await messages(page), ['Recording discarded']);
});

test('leaving while it is saved, and what has no sound can not be discarded: it says so once it is in the script', async (t) => {
  const { page, id, ear } = await recordScript(t, { args: await silentMic(t), prepare: slowToFinish });
  await spyToasts(page);
  await leaveWhileSaving(page, ear, () => failToStore(page, 'both'));
  await waitFor(page, WAITS);
  assert.deepEqual(await page.evaluate(() => window.toasts), [], 'it is not in its script yet');
  await storeAgain(page);
  await press(page, 'Try again');
  await toasted(page, NOT_DISCARDED);
  assert.ok((await seconds(page, id)) >= 1);
  assert.equal((await page.evaluate(() => window.toasts)).length, 1);
});

test('leaving while it is saved, and then it has no sound: it is discarded, with Undo', async (t) => {
  const { page, id, ear } = await recordScript(t, { args: await silentMic(t), prepare: slowToFinish });
  await leaveWhileSaving(page, ear);
  await waitFor(page, 'Recording discarded');
  await micIsOff(page);
  assert.equal(await seconds(page, id), null);
  await press(page, 'Undo');
  await waitFor(page, 'Your recording');
  assert.ok((await seconds(page, id)) >= 1);
});

test('if the page is left in any other way, the microphone goes off and the take gets its place', async (t) => {
  const { page, id } = await recordScript(t, { atLeast: 2 });
  await go(page, '/library');
  await at(page, '/library');
  await micIsOff(page);
  await until(page, async (id) => (await import('./js/recordings.js')).recordingsOf(id).current !== null, id);
  const { current } = await rec(page, 'recordingsOf', id);
  assert.ok(current.seconds >= 2 && current.cut, JSON.stringify(current));
});

test('if the page is left in any other way while it asks, the question goes too', async (t) => {
  const { page, id } = await recordScript(t, { atLeast: 2 });
  await press(page, 'Exit');
  await waitFor(page, 'What do you want to do with it?');
  await go(page, '/library');
  await at(page, '/library');
  assert.equal(await page.$('[role=dialog]'), null);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[inert]').length), 0);
  await micIsOff(page);
  await until(page, async (id) => (await import('./js/recordings.js')).recordingsOf(id).current !== null, id);
  assert.ok((await seconds(page, id)) >= 2);
  await back(page);
  await at(page, `/script/${id}/ear`);
});

test('discarding says that it is working, also if the database never answers', async (t) => {
  const { page, id, ear } = await recordScript(t, { atLeast: 4 }); // some of it is stored already
  await spyToasts(page);
  await press(page, 'Exit');
  await waitFor(page, 'What do you want to do with it?');
  await breakDatabase(page);
  await press(page, 'Discard');
  await waitFor(page, 'Loading');
  assert.match(await page.$eval('.rec .live', (el) => el.innerText), /^Loading\s+0:0/);
  await press(page, 'Exit');
  await at(page, ear);
  await micIsOff(page);
  assert.equal(await seconds(page, id), null);
  await mendDatabase(page);
  await toasted(page, NOT_DISCARDED);
  assert.ok((await seconds(page, id)) >= 1);
  assert.deepEqual(await line(page), []);
});

test('it can not start without space, and says so', async (t) => {
  const { page, ear } = await openScript(t);
  await failWrites(page, 'space');
  await press(page, 'Record your voice');
  await waitFor(page, 'This device is out of space. Free some up, then try again.');
  await micIsOff(page);
  await failWrites(page, false);
  await press(page, 'Try again');
  await recorded(page, 1);
  await press(page, 'Stop');
  await at(page, ear);
});

// ---- the text, for whoever moves it ----

test('the text goes with the sound, except for a moment after somebody moves it', async (t) => {
  const { page } = await openScript(t);
  await page.evaluate(async (text) => {
    const { readingBox } = await import('./js/prompter/reading-box.js');
    window.box = readingBox(text, 'en', { size: 28 });
    Object.assign(window.box.el.style, { position: 'fixed', inset: '0', height: '600px' });
    document.body.append(window.box.el);
  }, TEXT);
  /** Which part of the text is at the height of the marker, after asking for one. */
  const show = (share) =>
    page.evaluate((share) => {
      window.box.showShare(share);
      const { el } = window.box;
      const [first, last] = [el.querySelector('p').getBoundingClientRect(), [...el.querySelectorAll('p')].at(-1).getBoundingClientRect()];
      return (el.getBoundingClientRect().top + el.clientHeight * 0.38 - first.top) / (last.bottom - first.top);
    }, share);
  near(await show(0.5), 0.5, 0.01);
  near(await show(0.6), 0.6, 0.01);
  await page.evaluate(() => (window.box.el.scrollTop -= 300));
  const byHand = await show(0.6);
  assert.ok(byHand < 0.59, `${byHand}`);
  const before = Date.now();
  await until(page, () => {
    const { el } = window.box;
    const from = el.scrollTop;
    window.box.showShare(0.7);
    return el.scrollTop !== from;
  });
  assert.ok(Date.now() - before > 2000, 'the person has time to read');
  near(await show(0.8), 0.8, 0.01);
  // The remote moves it too.
  await page.evaluate(() => {
    window.from = window.box.el.scrollTop;
    window.box.push(1);
    window.box.release();
  });
  await until(page, () => window.box.el.scrollTop > window.from + 100); // three lines are 130 px
  assert.ok((await show(0.2)) > 0.7);
  await page.evaluate(() => window.box.destroy());
});
