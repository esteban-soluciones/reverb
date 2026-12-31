// The recorder with a microphone that is not there: Chrome beeps in its place, or plays a file of silence.

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FAKE_MIC, toneFile } from './audio-tools.js';
import { startApp } from './harness.js';
import { create, failWrites } from './store-tools.js';

const TEXT = 'Hola, esto es lo que digo';
const near = (actual, expected, margin, what) =>
  assert.ok(Math.abs(actual - expected) <= margin, `${what}: ${actual}, and not ${expected} ± ${margin}`);

/** Calls a method of the open recorder, or reads something of it. A failure comes back as `{error, code}`. */
const rec = (page, name, ...args) =>
  page.evaluate(
    async (name, args) => {
      const { recorder } = window;
      try {
        return typeof recorder[name] === 'function' ? await recorder[name](...args) : recorder[name];
      } catch ({ constructor, code }) {
        return { error: constructor.name, code };
      }
    },
    name,
    args,
  );

/** Opens the microphone in the page, as `recorder`. `track` is its sound, and `ends` why it ended by itself. */
const openMic = (page) =>
  page.evaluate(async () => {
    const { mediaDevices } = navigator;
    mediaDevices.getUserMedia = async (asked) => {
      const stream = await MediaDevices.prototype.getUserMedia.call(mediaDevices, asked);
      [window.track] = stream.getAudioTracks();
      return stream;
    };
    const { openMic } = await import('./js/recorder.js');
    try {
      window.recorder = await openMic();
    } catch ({ constructor, code }) {
      return { error: constructor.name, code };
    }
    window.ends = [];
    window.recorder.onEnd = (why) => window.ends.push(why);
    return null;
  });

/** Opens the app and the microphone, and starts to record in a new script. */
async function recording(t, { args = FAKE_MIC, prepare = null } = {}) {
  const app = await startApp(t, { args });
  const { page } = app;
  const script = await create(page, { text: TEXT, lang: 'es' });
  if (prepare) await page.evaluate(prepare);
  assert.equal(await openMic(page), null);
  assert.equal(await rec(page, 'start', { script, text: TEXT, lang: 'es' }), undefined);
  return { ...app, script };
}

/** Waits until the clock of the recorder gets there. */
const until = (page, seconds) =>
  page.waitForFunction((seconds) => window.recorder.seconds >= seconds, { timeout: 15_000, polling: 20 }, seconds);
const untilEnded = (page) => page.waitForFunction(() => window.ends.length > 0, { timeout: 15_000, polling: 20 });
const wait = (page, ms) => page.evaluate((ms) => new Promise((resolve) => setTimeout(resolve, ms)), ms);

/** The page does nothing for a while, as when a phone puts it to sleep. */
const block = (page, ms) =>
  page.evaluate((ms) => {
    const over = performance.now() + ms;
    while (performance.now() < over);
  }, ms);

const ends = (page) => page.evaluate(() => window.ends);
const micState = (page) => page.evaluate(() => window.track.readyState);

/** The length of a sound once decoded, and its channels: `file` is what the recorder has, or the id of a recording. */
const decoded = (page, id = null) =>
  page.evaluate(async (id) => {
    const { audioOf } = await import('./js/recordings.js');
    const blob = id ? await audioOf(id) : window.recorder.file();
    const sound = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(await blob.arrayBuffer());
    return { seconds: sound.duration, channels: sound.numberOfChannels, type: blob.type, bytes: blob.size };
  }, id);

/** Everything that the database has of the recordings: `{rows, parts}`. */
const inDatabase = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          const tx = db.transaction(['recordings', 'audio']);
          const rows = tx.objectStore('recordings').getAll();
          const parts = tx.objectStore('audio').getAllKeys();
          tx.oncomplete = () => resolve({ rows: rows.result, parts: parts.result });
          db.close();
        };
      }),
  );

const keep = (page, id) =>
  page.evaluate(async (id) => {
    const { getRecording, keepTake } = await import('./js/recordings.js');
    await keepTake(id);
    return getRecording(id);
  }, id);

/** From then on the microphone says that it is muted, or that it is not, as when a call comes in. */
const mute = (page, muted) =>
  page.evaluate((muted) => {
    Object.defineProperty(window.track, 'muted', { configurable: true, value: muted });
    window.track.dispatchEvent(new Event(muted ? 'mute' : 'unmute'));
  }, muted);

test('WebM first, MP4 where there is none, nothing where there is neither', async (t) => {
  const { page } = await startApp(t);
  const chosen = (...supported) =>
    page.evaluate(async (supported) => {
      const { chooseFormat } = await import('./js/recorder.js');
      return chooseFormat((mime) => supported.includes(mime));
    }, supported);
  const mp4 = ['audio/mp4', 'audio/mp4;codecs=mp4a.40.2'];
  const all = ['audio/ogg;codecs=opus', ...mp4, 'audio/webm', 'audio/webm;codecs=opus']; // the best one, at the end
  while (all.length > 0) assert.equal(await chosen(...all), all.pop());
  assert.equal(await chosen(), null);
  assert.equal(await chosen('video/webm'), null);
});

test('records, pauses without counting, and stops', async (t) => {
  const { page, script } = await recording(t);
  await until(page, 2);
  await rec(page, 'pause');
  const paused = await rec(page, 'seconds');
  await wait(page, 1000);
  assert.equal(await rec(page, 'seconds'), paused);
  await rec(page, 'resume');
  await until(page, 4);
  const { id, seconds, silent } = await rec(page, 'stop');
  assert.ok(seconds >= 3.8 && seconds <= 4.4, `it took ${seconds} s`);
  assert.equal(silent, false);
  // All of it was stored before the answer, also the end, that had not been delivered yet.
  const stored = await decoded(page, id);
  near(stored.seconds, seconds, 0.2, 'the stored sound');
  assert.deepEqual([stored.channels, stored.type], [1, 'audio/webm;codecs=opus']);
  assert.equal((await decoded(page)).bytes, stored.bytes);
  const { wave, ...kept } = await keep(page, id);
  near(kept.seconds, seconds, 0.05, 'the length that is kept');
  assert.deepEqual(
    [kept.script, kept.state, kept.source, kept.mime, kept.text, kept.lang],
    [script, 'current', 'mic', 'audio/webm;codecs=opus', TEXT, 'es'],
  );
  near(wave.length, seconds * 10, 3, 'the bars of the wave');
  assert.ok(wave.every((bar) => bar >= 0 && bar <= 1) && Math.max(...wave) > 0.01, `${wave}`);
  assert.deepEqual(await ends(page), []);
});

test('the microphone is off right after stopping', async (t) => {
  const { page } = await recording(t);
  await until(page, 0.5);
  assert.equal(await micState(page), 'live');
  const first = await rec(page, 'stop');
  assert.equal(await micState(page), 'ended');
  // Asking again changes nothing.
  assert.deepEqual(await rec(page, 'stop'), first);
  await page.evaluate(() => [window.recorder.close(), window.recorder.close()] && null);
  assert.deepEqual(await rec(page, 'stop'), first);
  assert.deepEqual(await ends(page), []);
});

test('closing before recording leaves nothing', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC });
  assert.equal(await openMic(page), null);
  assert.equal(await rec(page, 'seconds'), 0);
  assert.equal(await page.evaluate(() => window.recorder.file().size), 0);
  await rec(page, 'close');
  assert.equal(await micState(page), 'ended');
  assert.deepEqual(await rec(page, 'stop'), { id: null, seconds: 0, silent: false });
  assert.deepEqual(await inDatabase(page), { rows: [], parts: [] });
});

test('closing while it is starting leaves the microphone off and nothing stored', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC });
  assert.equal(await openMic(page), null);
  const failure = await page.evaluate(async () => {
    const starting = window.recorder.start({ script: null, text: '', lang: 'es' });
    window.recorder.close();
    return starting.then(() => null, ({ code }) => code);
  });
  assert.equal(failure, 'noMic');
  assert.equal(await micState(page), 'ended');
  assert.deepEqual(await inDatabase(page), { rows: [], parts: [] });
});

test('closing while recording stores all of it', async (t) => {
  const { page } = await recording(t);
  await until(page, 1.5);
  await page.evaluate(() => window.recorder.close());
  assert.equal(await micState(page), 'ended');
  const { id, seconds } = await rec(page, 'stop');
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
});

test('a muted microphone for 3 s ends the take and keeps it', async (t) => {
  const { page } = await recording(t);
  await until(page, 1);
  // Less than that does not end it, however many times.
  await mute(page, true);
  await until(page, 3);
  await mute(page, false);
  await until(page, 3.5);
  await mute(page, true);
  await until(page, 5);
  assert.deepEqual(await ends(page), []);
  await untilEnded(page);
  assert.deepEqual(await ends(page), ['interrupted']);
  assert.equal(await micState(page), 'ended');
  const { id, seconds } = await rec(page, 'stop');
  near(seconds, 6.5, 0.4, 'the length');
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
  assert.deepEqual(await ends(page), ['interrupted']);
});

test('a microphone that was already muted ends the take too', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC });
  assert.equal(await openMic(page), null);
  // It was like that when it was opened: no event tells it.
  await page.evaluate(() => Object.defineProperty(window.track, 'muted', { value: true }));
  await rec(page, 'start', { script: null, text: '', lang: 'es' });
  await untilEnded(page);
  assert.deepEqual(await ends(page), ['interrupted']);
  near(await rec(page, 'seconds'), 3, 0.4, 'the length');
});

test('a mute that lasted more than 3 s ends the take, also if the page was not running', async (t) => {
  const { page } = await recording(t);
  await until(page, 1);
  await page.evaluate(() => {
    const change = (muted) => {
      Object.defineProperty(window.track, 'muted', { configurable: true, value: muted });
      window.track.dispatchEvent(new Event(muted ? 'mute' : 'unmute'));
    };
    change(true);
    const over = performance.now() + 3500;
    while (performance.now() < over);
    change(false); // before the page can do anything else
  });
  await untilEnded(page);
  assert.deepEqual(await ends(page), ['interrupted']);
  assert.equal(await micState(page), 'ended');
});

/** Ends the microphone while the page does not run: it is told 5 s later. */
const endUnseen = (page) =>
  page.evaluate(() => {
    window.track.stop();
    const over = performance.now() + 5000;
    while (performance.now() < over);
  });

test('the length is the one of the sound when the microphone ended while the page was not running', async (t) => {
  const { page } = await recording(t);
  await until(page, 4);
  await endUnseen(page);
  await untilEnded(page);
  const { id, seconds } = await rec(page, 'stop');
  const stored = await decoded(page, id);
  near(stored.seconds, 4, 0.4, 'the stored sound');
  near(seconds, stored.seconds, 0.1, 'the length');
  const kept = await keep(page, id);
  near(kept.seconds, stored.seconds, 0.1, 'the length that is kept');
  near(kept.wave.length, stored.seconds * 10, 3, 'the bars of the wave');
});

/**
 * From then on, the changes in a row that is already there fail this many times. The parts of a take are stored with a
 * smaller transaction, and don't count.
 */
const failChanges = (page, times) =>
  page.evaluate((times) => {
    const { put } = IDBObjectStore.prototype;
    let left = times;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'recordings' && this.transaction.objectStoreNames.contains('scripts') && left > 0) {
        left -= 1;
        queueMicrotask(() => this.transaction.abort());
      }
      return put.apply(this, args);
    };
  }, times);

test('the right length is written again if it could not be the first time', async (t) => {
  const { page } = await recording(t);
  await until(page, 1.5);
  await failChanges(page, 1);
  await endUnseen(page);
  await untilEnded(page);
  const { id, seconds } = await rec(page, 'stop');
  const stored = await decoded(page, id);
  near(seconds, stored.seconds, 0.1, 'the length');
  assert.equal((await keep(page, id)).seconds, seconds);
});

test('if the right length can not be written, stopping answers with the one that the recording has', async (t) => {
  const { page } = await recording(t);
  await until(page, 1.5);
  await failChanges(page, 2);
  await endUnseen(page);
  await untilEnded(page);
  const { id, seconds } = await rec(page, 'stop');
  assert.ok(seconds > 5, `${seconds}: the clock, that counted the time without sound`);
  assert.equal((await keep(page, id)).seconds, seconds);
});

test('the sound is stored before its length is looked for, and the clock counts if that has no answer', async (t) => {
  const { page } = await recording(t);
  await until(page, 1);
  await page.evaluate(() => {
    HTMLMediaElement.prototype.load = () => {};
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { set: () => (window.asked = true) });
  });
  await endUnseen(page);
  await page.waitForFunction(() => window.asked, { timeout: 3000 });
  assert.equal((await inDatabase(page)).parts.length, 1);
  assert.deepEqual(await ends(page), []);
  const before = Date.now();
  await untilEnded(page);
  assert.ok(Date.now() - before < 4000);
  const { id, seconds } = await rec(page, 'stop');
  near(seconds, 6, 0.5, 'the length');
  near((await keep(page, id)).seconds, 6, 0.5, 'the length that is kept');
});

/** Counts, in `measured`, how many times the length of a sound is looked for. */
const countMeasures = (page) =>
  page.evaluate(() => {
    const { createObjectURL } = URL;
    window.measured = 0;
    URL.createObjectURL = (blob) => {
      window.measured += 1;
      return createObjectURL.call(URL, blob);
    };
  });

test('the clock is not trusted after a mute, or after the page was not running', async (t) => {
  const { page, script } = await recording(t);
  await countMeasures(page);
  await until(page, 1);
  await mute(page, true);
  await until(page, 1.5);
  await mute(page, false);
  await until(page, 2);
  const first = await rec(page, 'stop');
  assert.equal(await page.evaluate(() => window.measured), 1);
  near(first.seconds, (await decoded(page)).seconds, 0.1, 'the length');

  assert.equal(await openMic(page), null);
  await rec(page, 'start', { script, text: TEXT, lang: 'es' });
  await until(page, 0.5);
  await block(page, 2500);
  const { id, seconds } = await rec(page, 'stop');
  assert.equal(await page.evaluate(() => window.measured), 2);
  // Chrome went on recording: all of it is there.
  near(seconds, 3, 0.4, 'the length');
  near(seconds, (await decoded(page, id)).seconds, 0.1, 'the length');
});

/** From then on the browser says that every sound lasts this long, in seconds. */
const answerLength = (page, seconds) =>
  page.evaluate((seconds) => {
    const { set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { configurable: true, set, get: () => seconds });
  }, seconds);

/** Loads the page again, as if the app had been closed before the screen did anything, and gives the recording. */
async function recovered(page, script) {
  await page.reload();
  await page.waitForFunction(
    async (script) => (await import('./js/recordings.js')).recordingsOf(script).current !== null,
    { timeout: 10_000, polling: 100 },
    script,
  );
  return page.evaluate(async (script) => (await import('./js/recordings.js')).recordingsOf(script).current, script);
}

// 1.2 is not short for a take, but it is for the sound of these.
for (const wrong of [0, 0.4, 1.2, 3600]) {
  test(`the browser says that the sound lasts ${wrong} s, and it can't be: the clock stays`, async (t) => {
    const { page, script } = await recording(t);
    await countMeasures(page);
    await answerLength(page, wrong);
    await until(page, 3);
    await endUnseen(page);
    await untilEnded(page);
    const cut = await rec(page, 'stop');
    near(cut.seconds, 8, 0.5, 'the length after an interruption');
    const { seconds, wave } = await keep(page, cut.id);
    near(seconds, cut.seconds, 0.01, 'the length that is kept');
    near(wave.length, seconds * 10, 3, 'the bars of the wave');

    assert.equal(await openMic(page), null);
    await rec(page, 'start', { script, text: TEXT, lang: 'es' });
    await until(page, 0.5);
    await block(page, 2500);
    const stopped = await rec(page, 'stop');
    near(stopped.seconds, 3, 0.4, 'the length after a page that did not run');
    near((await keep(page, stopped.id)).seconds, stopped.seconds, 0.01, 'the length that is kept');
    assert.equal(await page.evaluate(() => window.measured), 2);
  });
}

test('a length under a second does not erase a take that had more by the clock, nor when the app opens again', async (t) => {
  // So little is stored of silence that it could be true.
  const { page, script } = await recording(t, { args: await silentMic(t) });
  await answerLength(page, 0.4);
  await until(page, 1);
  await endUnseen(page);
  await untilEnded(page);
  const { seconds } = await rec(page, 'stop');
  assert.equal(seconds, 1);
  assert.equal((await recovered(page, script)).seconds, 1);
});

test('closing the app while the length is looked for leaves the one of the clock', async (t) => {
  const { page, script } = await recording(t);
  await until(page, 1);
  await page.evaluate(() => {
    HTMLMediaElement.prototype.load = () => {};
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { set: () => (window.asked = true) });
  });
  await endUnseen(page);
  await page.waitForFunction(() => window.asked, { timeout: 3000 });
  near((await recovered(page, script)).seconds, 6, 0.5, 'the length');
});

for (const answer of [0.2, 3600]) {
  test(`less than a second by the clock stays so, whether the browser says ${answer} s or not`, async (t) => {
    const { page } = await recording(t);
    await answerLength(page, answer);
    await until(page, 0.3);
    await page.evaluate(() => window.track.dispatchEvent(new Event('ended')));
    await untilEnded(page);
    assert.ok((await rec(page, 'stop')).seconds < 1);
  });
}

test('a take that nothing interrupted is not measured: that would take time', async (t) => {
  const { page } = await recording(t);
  await countMeasures(page);
  await until(page, 1);
  await rec(page, 'pause');
  await wait(page, 2500); // the pause is not a gap
  await rec(page, 'resume');
  await until(page, 2);
  await rec(page, 'stop');
  assert.equal(await page.evaluate(() => window.measured), 0);
});

test('without space after the page was not running, what is kept has its own length', async (t) => {
  const { page } = await recording(t);
  await until(page, 1.5);
  await page.evaluate(() => {
    const { add } = IDBObjectStore.prototype;
    let stored = 0;
    IDBObjectStore.prototype.add = function (...args) {
      stored += 1;
      if (stored > 1) queueMicrotask(() => this.transaction.abort());
      return add.apply(this, args);
    };
    // The first part has a second and a half, and it is told when the clock is over five.
    const over = performance.now() + 4000;
    while (performance.now() < over);
  });
  await untilEnded(page);
  assert.deepEqual(await ends(page), ['unsaved']);
  assert.equal(await page.evaluate(() => window.recorder.unsavedCode), 'notSaved');
  const { id, seconds } = await rec(page, 'stop');
  near(seconds, (await decoded(page)).seconds, 0.1, 'what file() has');
  const stored = await decoded(page, id);
  assert.ok(stored.seconds < seconds - 1, `${stored.seconds} of ${seconds}`);
  const kept = await keep(page, id);
  near(kept.seconds, stored.seconds, 0.1, 'the length that is kept');
  near(kept.wave.length, stored.seconds * 10, 3, 'the bars of the wave');
});

test('a microphone that is unplugged ends the take and keeps it', async (t) => {
  const { page } = await recording(t);
  await until(page, 4); // the first part is stored, and one second is not delivered yet
  await page.evaluate(() => window.track.stop());
  await untilEnded(page);
  assert.deepEqual(await ends(page), ['interrupted']);
  const { id, seconds, silent } = await rec(page, 'stop');
  assert.equal(silent, false);
  near(seconds, 4, 0.4, 'the length');
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
  // The recorder does not keep it: that is for the screen.
  const { rows } = await inDatabase(page);
  assert.deepEqual(rows.map(({ state }) => state), ['taking']);
  assert.equal((await keep(page, id)).state, 'current');
});

test('whoever is told that it ended can ask for the take right there', async (t) => {
  const { page } = await recording(t);
  await until(page, 1);
  const { why, id } = await page.evaluate(
    () =>
      new Promise((resolve) => {
        window.recorder.onEnd = async (why) => resolve({ why, ...(await window.recorder.stop()) });
        window.track.dispatchEvent(new Event('ended'));
      }),
  );
  assert.equal(why, 'interrupted');
  assert.equal(await micState(page), 'ended');
  near((await decoded(page, id)).seconds, 1, 0.4, 'the stored sound');
});

test('if whoever is told fails, stopping still gives the take', async (t) => {
  const { page, problems } = await recording(t);
  await until(page, 1);
  await page.evaluate(() => {
    window.recorder.onEnd = () => {
      window.ends.push('told');
      throw new Error('the screen broke');
    };
    window.track.dispatchEvent(new Event('ended'));
  });
  await untilEnded(page);
  const { id, seconds } = await rec(page, 'stop');
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the screen broke/);
  problems.length = 0;
});

test('a recorder that fails ends the take and keeps it', async (t) => {
  const { page } = await recording(t, {
    prepare: () => {
      const { start } = MediaRecorder.prototype;
      MediaRecorder.prototype.start = function (...args) {
        window.media = this;
        return start.apply(this, args);
      };
    },
  });
  await until(page, 1);
  await page.evaluate(() => window.media.dispatchEvent(new Event('error')));
  await untilEnded(page);
  assert.deepEqual(await ends(page), ['interrupted']);
  assert.equal(await micState(page), 'ended');
  const { id, seconds } = await rec(page, 'stop');
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
});

test('without space it ends, and file() has all of it', async (t) => {
  const { page } = await recording(t);
  await page.waitForFunction(() => window.recorder.file().size > 0, { timeout: 8000, polling: 20 });
  // The first part is stored, or on its way.
  await until(page, 4);
  assert.equal(await page.evaluate(() => window.recorder.unsavedCode), null);
  await failWrites(page, 'space');
  await untilEnded(page);
  assert.deepEqual(await ends(page), ['unsaved']);
  assert.equal(await page.evaluate(() => window.recorder.unsavedCode), 'space');
  assert.equal(await micState(page), 'ended');
  const { id, seconds } = await rec(page, 'stop');
  near(seconds, 6, 0.6, 'the length');
  near((await decoded(page)).seconds, seconds, 0.2, 'what file() has');
  await failWrites(page, false);
  near((await decoded(page, id)).seconds, 3, 0.3, 'what was stored');
  near((await keep(page, id)).seconds, 3, 0.3, 'the length that is kept');
});

test('if the end does not fit, stopping says so before it answers', async (t) => {
  const { page } = await recording(t);
  await until(page, 1.5);
  await failWrites(page, 'space');
  const [{ seconds }, told] = await page.evaluate(async () => [await window.recorder.stop(), [...window.ends]]);
  assert.deepEqual(told, ['unsaved']);
  near((await decoded(page)).seconds, seconds, 0.2, 'what file() has');
});

test('after a part that is not stored, no other is: there would be a gap', async (t) => {
  const { page } = await recording(t);
  // Only the first part fails, and it takes a while: half a second more is recorded meanwhile.
  await page.evaluate(() => {
    const { add } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.add = function (...args) {
      IDBObjectStore.prototype.add = add;
      const { transaction } = this;
      const over = performance.now() + 500;
      const wait = () => {
        if (performance.now() < over) this.count().onsuccess = wait;
        else transaction.abort();
      };
      wait();
      return add.apply(this, args);
    };
  });
  await untilEnded(page);
  const { seconds } = await rec(page, 'stop');
  near(seconds, 3.6, 0.4, 'the length');
  near((await decoded(page)).seconds, seconds, 0.2, 'what file() has');
  assert.deepEqual((await inDatabase(page)).parts, []);
  assert.deepEqual(await ends(page), ['unsaved']);
});

test('without space from the beginning, it does not start', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC });
  assert.equal(await openMic(page), null);
  await failWrites(page, 'space');
  const failure = await rec(page, 'start', { script: null, text: '', lang: 'es' });
  assert.deepEqual(failure, { error: 'StoreError', code: 'space' });
  assert.equal(await micState(page), 'ended');
  assert.deepEqual(await rec(page, 'stop'), { id: null, seconds: 0, silent: false });
});

/** Arguments for a microphone that only hears silence. */
async function silentMic(t) {
  const folder = await mkdtemp(join(tmpdir(), 'reverb-mic-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const file = join(folder, 'silence.wav');
  await writeFile(file, toneFile(10, { silent: true }));
  return [...FAKE_MIC, `--use-file-for-fake-audio-capture=${file}`];
}

test('silence is noticed', async (t) => {
  const { page } = await recording(t, { args: await silentMic(t) });
  await until(page, 1.5);
  const { id, silent } = await rec(page, 'stop');
  assert.equal(silent, true);
  const { wave } = await keep(page, id);
  assert.ok(wave.length > 10 && Math.max(...wave) < 0.003, `${wave}`);
});

/** The sound can't be measured while `window.deaf`. */
const deafen = () => {
  window.deaf = true;
  const { get } = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state');
  Object.defineProperty(BaseAudioContext.prototype, 'state', {
    get() {
      return window.deaf ? 'suspended' : get.call(this);
    },
  });
};

test('what could not be measured is not silence', async (t) => {
  const { page } = await recording(t, { args: await silentMic(t), prepare: deafen });
  await until(page, 1.5);
  const { id, silent } = await rec(page, 'stop');
  assert.equal(silent, false);
  assert.equal((await keep(page, id)).wave, null);
});

test('silence that was only measured in part is not silence either, and the wave keeps its place', async (t) => {
  const { page } = await recording(t, { prepare: deafen });
  await until(page, 1.5);
  await page.evaluate(() => (window.deaf = false));
  await until(page, 2.5);
  const { id, seconds, silent } = await rec(page, 'stop');
  assert.equal(silent, false);
  const { wave } = await keep(page, id);
  near(wave.length, seconds * 10, 3, 'the bars of the wave');
  assert.equal(Math.max(...wave.slice(0, 14)), 0);

  const { page: quiet } = await recording(t, { args: await silentMic(t), prepare: deafen });
  await until(quiet, 1.5);
  await quiet.evaluate(() => (window.deaf = false));
  await until(quiet, 2.5);
  assert.equal((await rec(quiet, 'stop')).silent, false);
});

test('the first moment can go without a measure, but not a later one, to say that it is silence', async (t) => {
  const { page } = await recording(t, { args: await silentMic(t), prepare: deafen });
  await until(page, 0.3);
  await page.evaluate(() => (window.deaf = false));
  await until(page, 2);
  assert.equal((await rec(page, 'stop')).silent, true);

  assert.equal(await openMic(page), null);
  await rec(page, 'start', { script: null, text: '', lang: 'es' });
  await until(page, 1);
  await page.evaluate(() => (window.deaf = true));
  await until(page, 1.3);
  await page.evaluate(() => (window.deaf = false));
  await until(page, 2);
  assert.equal((await rec(page, 'stop')).silent, false);
});

test('a page that did not run for a while does not take what it missed for silence', async (t) => {
  const { page } = await recording(t, { args: await silentMic(t) });
  await until(page, 1);
  await block(page, 2500);
  await until(page, 4);
  assert.equal((await rec(page, 'stop')).silent, false);
});

test('a measure that is asleep is woken up', async (t) => {
  const { page } = await recording(t, {
    prepare: () => {
      window.AudioContext = class extends AudioContext {
        constructor() {
          super();
          this.suspend();
        }
      };
    },
  });
  await until(page, 1.5);
  const { id } = await rec(page, 'stop');
  assert.ok(Math.max(...(await keep(page, id)).wave) > 0.01);
});

test('nothing of the measure is left open when it can not be connected', async (t) => {
  const { page } = await recording(t, {
    prepare: () => {
      window.contexts = [];
      window.AudioContext = class extends AudioContext {
        constructor() {
          super();
          window.contexts.push(this);
        }
        createMediaStreamSource() {
          throw new DOMException('', 'NotSupportedError');
        }
      };
    },
  });
  await page.waitForFunction(() => window.contexts.every(({ state }) => state === 'closed'), { timeout: 3000 });
  assert.equal(await page.evaluate(() => window.contexts.length), 1);
  await rec(page, 'stop');
});

test('without a way to measure the sound, it records all the same', async (t) => {
  const { page } = await recording(t, { prepare: () => delete window.AudioContext });
  await until(page, 1.5);
  const { id, seconds, silent } = await rec(page, 'stop');
  assert.equal(silent, false);
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
});

test('starting over leaves nothing of the first', async (t) => {
  const { page, script } = await recording(t);
  await until(page, 3.5);
  const { rows: before } = await inDatabase(page);
  await rec(page, 'pause'); // as when it asks first
  assert.equal(await rec(page, 'startOver'), undefined);
  assert.ok((await rec(page, 'seconds')) < 1);
  assert.equal(await micState(page), 'live');
  await until(page, 1.5);
  const { id, seconds } = await rec(page, 'stop');
  assert.notEqual(id, before[0].id);
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
  near(seconds, 1.5, 0.3, 'the length');
  const { rows, parts } = await inDatabase(page);
  assert.deepEqual(rows.map((row) => row.id), [id]);
  assert.deepEqual(parts, [[id, 0]]);
  const kept = await keep(page, id);
  assert.deepEqual([kept.script, kept.text, kept.lang], [script, TEXT, 'es']);
  assert.deepEqual(await ends(page), []);
});

test('stopping while it starts over stops the new take', async (t) => {
  const { page } = await recording(t);
  await until(page, 1);
  const { rows: before } = await inDatabase(page);
  const { id, seconds } = await page.evaluate(async () => {
    window.recorder.startOver();
    return window.recorder.stop();
  });
  assert.notEqual(id, before[0].id);
  assert.ok(seconds < 0.5, `${seconds}`);
  assert.equal(await micState(page), 'ended');
  assert.deepEqual((await inDatabase(page)).rows.map((row) => row.id), [id]);
});

test('starting or starting over twice at once does it once', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC });
  await page.evaluate(() => {
    const { start } = MediaRecorder.prototype;
    window.medias = [];
    MediaRecorder.prototype.start = function (...args) {
      window.medias.push(this);
      return start.apply(this, args);
    };
  });
  assert.equal(await openMic(page), null);
  const active = () =>
    page.evaluate(() => window.medias.map(({ state }) => state).filter((state) => state !== 'inactive'));
  await page.evaluate(() => {
    const details = { script: null, text: '', lang: 'es' };
    return Promise.all([window.recorder.start(details), window.recorder.start(details)]).then(() => {});
  });
  assert.deepEqual(await active(), ['recording']);
  assert.equal((await inDatabase(page)).rows.length, 1);
  for (const gap of [0, 3, 8]) {
    await until(page, 0.5);
    await page.evaluate(async (gap) => {
      const first = window.recorder.startOver();
      if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
      await Promise.all([first, window.recorder.startOver()]);
    }, gap);
    assert.deepEqual(await active(), ['recording'], `${gap} ms apart`);
    assert.equal((await inDatabase(page)).rows.length, 1, `${gap} ms apart`);
  }
  const { id } = await rec(page, 'stop');
  assert.deepEqual((await inDatabase(page)).rows.map((row) => row.id), [id]);
});

test('a pause while it starts over is not forgotten', async (t) => {
  const { page } = await recording(t);
  await until(page, 0.5);
  const restarted = (...then) =>
    page.evaluate(async (then) => {
      const starting = window.recorder.startOver();
      for (const name of then) window.recorder[name]();
      await starting;
    }, then);
  await restarted('pause');
  const paused = await rec(page, 'seconds');
  await wait(page, 300);
  assert.equal(await rec(page, 'seconds'), paused);
  await rec(page, 'resume');
  await until(page, 0.5);
  // The pause was of the first take, or somebody changed their mind.
  await rec(page, 'pause');
  await restarted();
  await until(page, 0.3);
  await restarted('pause', 'resume');
  await until(page, 0.3);
  await rec(page, 'stop');
});

test('starting over deletes nothing when the microphone is gone', async (t) => {
  const { page } = await recording(t);
  await until(page, 1.5);
  const failure = await page.evaluate(() => {
    window.track.stop();
    return window.recorder.startOver().then(() => null, ({ code }) => code);
  });
  assert.equal(failure, 'noMic');
  await untilEnded(page);
  const { id, seconds } = await rec(page, 'stop');
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
});

test('if the first can not be deleted, starting over leaves it whole', async (t) => {
  const { page } = await recording(t);
  await until(page, 3.5);
  const { rows: before } = await inDatabase(page);
  await page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (row, ...rest) {
      if (row.deletedBy) queueMicrotask(() => this.transaction.abort());
      return put.call(this, row, ...rest);
    };
  });
  assert.deepEqual(await rec(page, 'startOver'), { error: 'StoreError', code: 'notSaved' });
  assert.equal(await micState(page), 'ended');
  const { id, seconds } = await rec(page, 'stop');
  assert.equal(id, before[0].id);
  near((await decoded(page, id)).seconds, seconds, 0.2, 'the stored sound');
});

test('a blocked microphone and one that is not there are told apart', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC });
  // With a pretended microphone Chrome never refuses. These are its errors: nobody gives permission, there is no
  // microphone, and another app has it.
  const errors = { NotAllowedError: 'blocked', NotFoundError: 'noMic', NotReadableError: 'noMic' };
  for (const [name, code] of Object.entries(errors)) {
    await page.evaluate((name) => {
      MediaDevices.prototype.getUserMedia = () => Promise.reject(new DOMException('', name));
    }, name);
    assert.deepEqual(await openMic(page), { error: 'MicError', code });
  }
});

test('says beforehand whether this browser can record', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC });
  const can = () => page.evaluate(async () => (await import('./js/recorder.js')).canRecord());
  assert.equal(await can(), 'yes');
  await page.evaluate(() => (MediaRecorder.isTypeSupported = () => false));
  assert.equal(await can(), 'unsupported');
  await page.evaluate(() => delete window.MediaRecorder);
  assert.equal(await can(), 'unsupported');
  // An address without https has no microphone at all.
  await page.evaluate(() => Object.defineProperty(window, 'isSecureContext', { value: false }));
  assert.equal(await can(), 'secure');
  assert.deepEqual(await openMic(page), { error: 'MicError', code: 'secure' });
});

test('the microphone of some earbuds is told by its name', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC });
  const named = (label) =>
    page.evaluate(async (label) => {
      Object.defineProperty(MediaStreamTrack.prototype, 'label', { configurable: true, value: label });
      const { openMic } = await import('./js/recorder.js');
      const recorder = await openMic();
      recorder.close();
      const { micName, isEarbuds } = recorder;
      return [micName, isEarbuds];
    }, label);
  const earbuds = ['Bluetooth', 'Headset', 'AirPods', 'Galaxy Buds3', 'Hands-Free AG', 'Handsfree', 'Auriculares'];
  for (const label of earbuds) {
    assert.deepEqual(await named(label), [label, true]);
  }
  assert.deepEqual(await named('Micrófono interno'), ['Micrófono interno', false]);
  assert.deepEqual(await named(''), [null, false]);
});
