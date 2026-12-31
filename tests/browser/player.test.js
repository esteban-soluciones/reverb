// The player of the recordings: what it says is happening, jumping, the speed and leaving. It has no screen, so
// these tests call it in the page.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAKE_MIC, saveRecording, toneFile } from './audio-tools.js';
import { startApp } from './harness.js';
import { create } from './store-tools.js';

/** Sound only starts from a tap, as on a phone. */
const AFTER_A_TAP = '--autoplay-policy=user-gesture-required';

async function app(t, options) {
  const started = await startApp(t, options);
  const script = await create(started.page, { title: 'One', text: 'Hola', lang: 'es' });
  return { ...started, script };
}

/**
 * Records with the recorder of the browser, which hands the file out in parts, and keeps them as a take.
 *
 * @returns {Promise<string>} its id
 */
const record = (page, script, parts = 4) =>
  page.evaluate(
    async (script, parts) => {
      const { addPart, beginTake, keepTake } = await import('./js/recordings.js');
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = 'audio/webm;codecs=opus';
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      const chunks = [];
      let started;
      const stopped = new Promise((resolve) => (recorder.onstop = resolve));
      recorder.ondataavailable = ({ data }) => {
        chunks.push({ data, seconds: (performance.now() - started) / 1000 });
        if (chunks.length === parts - 1) recorder.stop(); // stopping hands out the last one
      };
      recorder.onstart = () => (started = performance.now());
      recorder.start(1000);
      await stopped;
      stream.getTracks().forEach((track) => track.stop());
      const id = await beginTake({ script, text: 'Hola', lang: 'es', mime });
      for (const { data, seconds } of chunks) await addPart(id, data, { seconds, wave: [0.5] });
      await keepTake(id);
      return id;
    },
    script,
    parts,
  );

/**
 * Opens a player as `window.player`, noting what it says in `window.states` and `window.times`. The element it
 * plays with is `window.audio` once it was asked to load or play.
 *
 * @param {string | object} what the id of a kept recording, or what stands for one
 */
const open = (page, what) =>
  page.evaluate(async (what) => {
    const { openPlayer } = await import('./js/player.js');
    const { getRecording } = await import('./js/recordings.js');
    if (!window.spied) {
      window.spied = true;
      for (const name of ['load', 'play']) {
        const real = HTMLMediaElement.prototype[name];
        HTMLMediaElement.prototype[name] = function (...args) {
          window.audio = this;
          return real.apply(this, args);
        };
      }
    }
    window.states = [];
    window.times = [];
    window.player = openPlayer(typeof what === 'string' ? getRecording(what) : what, {
      onState: (state) => window.states.push({ state, at: performance.now() }),
      onTime: () => window.times.push(window.player.position),
    });
  }, what);

const until = (page, state) =>
  page.waitForFunction((state) => window.player.state === state, { timeout: 15_000, polling: 20 }, state);

const said = (page) => page.evaluate(() => window.states.map(({ state }) => state));

const read = (page) =>
  page.evaluate(() => {
    const { state, position, seconds, speed, canJump } = window.player;
    return { state, position, seconds, speed, canJump };
  });

const play = (page) => page.evaluate(() => window.player.play());

/** Jumps, and waits until the element is there. */
const seek = (page, seconds) =>
  page.evaluate(async (seconds) => {
    const there = new Promise((resolve) => window.audio.addEventListener('seeked', resolve, { once: true }));
    window.player.seek(seconds);
    await there;
    return { position: window.player.position, element: window.audio.currentTime };
  }, seconds);

/**
 * Opens a recording of a tone and leaves it loaded and paused, with the element at hand.
 *
 * @param {number} [stored] the length that the recording says, if it is not the one of the file
 */
async function openTone(page, script, seconds, stored = seconds) {
  const id = await saveRecording(page, script, { seconds });
  await page.evaluate(
    async (id, seconds) => (await import('./js/recordings.js')).changeRecordings([{ id, patch: { seconds } }]),
    id,
    stored,
  );
  await open(page, id);
  await until(page, 'ready');
  await play(page);
  await until(page, 'playing');
  await page.evaluate(() => window.player.pause());
  await until(page, 'paused');
  return id;
}

test('plays to the end and says so', async (t) => {
  const { page, script } = await app(t, { args: FAKE_MIC });
  const id = await record(page, script);
  await open(page, id);
  assert.equal((await read(page)).state, 'loading');
  await until(page, 'ready');
  const { canJump, seconds, speed } = await read(page);
  assert.deepEqual({ canJump, speed }, { canJump: true, speed: 1 });
  assert.ok(seconds > 2, `${seconds} s recorded`);

  await play(page);
  await until(page, 'ended');
  assert.deepEqual(await said(page), ['ready', 'playing', 'ended']);
  assert.equal((await read(page)).position, seconds);
  const times = await page.evaluate(() => window.times);
  assert.ok(times.length > 30, `${times.length} frames`);
  assert.ok(times.every((time, i) => time <= seconds && time >= (times[i - 1] ?? 0)));

  // From the end it begins again.
  await play(page);
  await until(page, 'playing');
  assert.ok((await read(page)).position < 1);
});

test('play before it is loaded plays it when it is', async (t) => {
  const { page, script } = await app(t);
  const id = await saveRecording(page, script, { seconds: 1 });
  await open(page, id);
  await play(page);
  await until(page, 'ended');
  assert.deepEqual(await said(page), ['ready', 'playing', 'ended']);
});

test('pause before it is loaded takes back the play', async (t) => {
  const { page, script } = await app(t);
  const id = await saveRecording(page, script, { seconds: 1 });
  await open(page, id);
  await page.evaluate(async () => {
    const asked = window.player.play();
    window.player.toggle();
    await asked;
  });
  await until(page, 'ready');
  assert.deepEqual(await said(page), ['ready']);
  assert.equal(await page.evaluate(() => window.audio.paused), true);
});

test('a tap before it is loaded is enough, however long loading takes', async (t) => {
  const { page, script } = await app(t, { args: [AFTER_A_TAP] });
  const id = await saveRecording(page, script, { seconds: 1 });
  await page.evaluate(async () => {
    // A change of the sound that does not end makes whoever wants to read it wait.
    const db = await new Promise((resolve) => (indexedDB.open('reverb').onsuccess = (e) => resolve(e.target.result)));
    const audio = db.transaction('audio', 'readwrite').objectStore('audio');
    let held = true;
    const hold = () => held && (audio.count().onsuccess = hold);
    hold();
    window.letGo = () => {
      held = false;
      db.close();
    };
  });
  await open(page, id);
  // What a test asks the page counts as a tap.
  await page.evaluate(() => void window.player.play());
  assert.equal((await read(page)).state, 'loading');
  // From a timer once no tap counts: asking the page to do it counts as one.
  await page.evaluate(
    () =>
      void setTimeout(function whenTheTapIsOver() {
        if (navigator.userActivation.isActive) setTimeout(whenTheTapIsOver, 100);
        else window.letGo();
      }),
  );
  await until(page, 'ended');
  assert.deepEqual(await said(page), ['ready', 'playing', 'ended']);
});

test('a refused play is blocked, and trying again works', async (t) => {
  const { page, script } = await app(t, { args: [AFTER_A_TAP] });
  const id = await saveRecording(page, script, { seconds: 1 });
  await open(page, id);
  await until(page, 'ready');
  // Asked from a timer once no tap counts: what a test asks the page counts as one.
  await page.evaluate(
    () =>
      void setTimeout(function ask() {
        if (navigator.userActivation.isActive) setTimeout(ask, 100);
        else window.player.play();
      }),
  );
  await page.waitForFunction(() => window.player.state === 'blocked', { timeout: 15_000, polling: 100 });
  await play(page);
  await until(page, 'ended');
  assert.deepEqual(await said(page), ['ready', 'blocked', 'playing', 'ended']);
});

test('jumps forward and back in a recording made of parts', async (t) => {
  const { page, script } = await app(t, { args: FAKE_MIC });
  const id = await record(page, script);
  await open(page, id);
  await until(page, 'ready');
  await play(page);
  await until(page, 'playing');
  await page.evaluate(() => window.player.pause());
  for (const to of [2, 0.5, 2.5]) {
    const { position, element } = await seek(page, to);
    assert.ok(Math.abs(element - to) < 0.1, `asked for ${to}, the element is at ${element}`);
    assert.ok(Math.abs(position - to) < 0.1, `asked for ${to}, the player says ${position}`);
  }
});

test('the position never goes past the length', async (t) => {
  const { page, script } = await app(t);
  // The stored length can be a little shorter than the file. Here it is much shorter.
  await openTone(page, script, 3, 2);
  assert.equal((await seek(page, 10)).element, 2);
  assert.equal((await seek(page, -3)).position, 0);
  await seek(page, 1.8);
  await play(page);
  await until(page, 'ended');
  assert.ok((await page.evaluate(() => window.times)).every((time) => time <= 2));
  assert.equal((await read(page)).position, 2);
});

test('it ends when the file does, also if the stored length is longer', async (t) => {
  const { page, script } = await app(t);
  await openTone(page, script, 1, 1.2);
  await play(page);
  await until(page, 'ended');
  assert.equal((await read(page)).position, 1.2);
});

test('jumping back from the end leaves it paused there', async (t) => {
  const { page, script } = await app(t);
  await openTone(page, script, 1);
  await play(page);
  await until(page, 'ended');
  await seek(page, 0.5);
  const { state, position } = await read(page);
  assert.equal(state, 'paused');
  assert.ok(Math.abs(position - 0.5) < 0.1, `at ${position}`);
});

test('jumping back before the end is told leaves it paused there', async (t) => {
  const { page, script } = await app(t);
  await openTone(page, script, 1);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const { audio, player } = window;
        // The element has ended, and `pause` and `ended` are still on their way: they come after this one.
        audio.addEventListener('timeupdate', function jump() {
          if (!audio.ended) return;
          audio.removeEventListener('timeupdate', jump);
          audio.addEventListener('ended', () => resolve(), { once: true });
          player.seek(0.3);
        });
        player.play();
      }),
  );
  const { state, position } = await read(page);
  assert.equal(state, 'paused');
  assert.ok(Math.abs(position - 0.3) < 0.1, `at ${position}`);
  assert.deepEqual((await said(page)).slice(-2), ['playing', 'paused']);
});

test('speed changes the time it takes and not the pitch', async (t) => {
  const { page, script } = await app(t);
  await openTone(page, script, 3);
  await seek(page, 0);
  await page.evaluate(() => window.player.setSpeed(1.5));
  assert.equal((await read(page)).speed, 1.5);
  assert.deepEqual(await page.evaluate(() => [window.audio.playbackRate, window.audio.preservesPitch]), [1.5, true]);
  await page.evaluate(() => (window.states = []));
  await play(page);
  await until(page, 'ended');
  const [from, to] = await page.evaluate(() => window.states.map(({ at }) => at / 1000));
  assert.ok(to - from > 1.7 && to - from < 2.7, `3 s of sound took ${to - from} s`);
});

test('the speed is remembered for that recording and no other', async (t) => {
  const { page, script } = await app(t);
  const id = await saveRecording(page, script, { seconds: 1 });
  const other = await saveRecording(page, script, { seconds: 1, state: 'waiting' });
  await open(page, id);
  // Before it is loaded too: it is the speed it plays at afterwards.
  await page.evaluate(() => window.player.setSpeed(0.8));
  await play(page);
  assert.equal(await page.evaluate(() => window.audio.playbackRate), 0.8);
  await page.reload();
  const speeds = await page.evaluate(
    async (ids) => {
      const { getRecording, openRecordings } = await import('./js/recordings.js');
      await openRecordings();
      return ids.map((id) => getRecording(id).speed);
    },
    [id, other],
  );
  assert.deepEqual(speeds, [0.8, 1]);
  await open(page, id);
  assert.equal((await read(page)).speed, 0.8);
  await play(page);
  assert.equal(await page.evaluate(() => window.audio.playbackRate), 0.8);
});

test('shows paused when the device pauses it, and playing when it goes on', async (t) => {
  const { page, script } = await app(t);
  await openTone(page, script, 3);
  await play(page);
  await until(page, 'playing');
  await page.evaluate(() => window.audio.pause());
  await until(page, 'paused');
  const frames = await page.evaluate(async () => {
    const before = window.times.length;
    for (let i = 0; i < 5; i += 1) await new Promise(requestAnimationFrame);
    return window.times.length - before;
  });
  assert.equal(frames, 0);
  await page.evaluate(() => window.audio.play());
  await until(page, 'playing');
  assert.deepEqual((await said(page)).slice(-3), ['playing', 'paused', 'playing']);
});

test('toggle plays and pauses', async (t) => {
  const { page, script } = await app(t);
  await openTone(page, script, 3);
  await page.evaluate(() => window.player.toggle());
  await until(page, 'playing');
  await page.evaluate(() => window.player.toggle());
  await until(page, 'paused');
});

test('plays a take that is not kept yet', async (t) => {
  const { page, script } = await app(t);
  const id = await page.evaluate(
    async (script, sound) => {
      const { addPart, beginTake } = await import('./js/recordings.js');
      const id = await beginTake({ script, text: 'Hola', lang: 'es', mime: 'audio/wav' });
      await addPart(id, new Blob([Uint8Array.fromBase64(sound)]), { seconds: 1, wave: [0.5] });
      return id;
    },
    script,
    toneFile(1).toString('base64'),
  );
  await open(page, { id, seconds: 1, speed: 1 });
  await play(page);
  await until(page, 'ended');
});

test('something that is not audio is broken', async (t) => {
  const { page, script } = await app(t);
  const id = await page.evaluate(async (script) => {
    const { addRecording } = await import('./js/recordings.js');
    const file = { blob: new Blob(['words']), mime: 'audio/wav', seconds: 1, wave: null, text: 'Hola', lang: 'es' };
    return (await addRecording(script, file)).id;
  }, script);
  await open(page, id);
  await play(page);
  await until(page, 'broken');
  await play(page);
  assert.deepEqual(await said(page), ['broken']);
  assert.equal((await read(page)).canJump, false);
});

test('a sound that could not be read is read once more', async (t) => {
  const { page, script } = await app(t);
  const id = await saveRecording(page, script, { seconds: 1 });
  await page.evaluate(() => {
    const { getAll } = IDBObjectStore.prototype;
    window.reads = 0;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'audio') {
        window.reads += 1;
        if (window.reads <= window.failing) queueMicrotask(() => this.transaction.abort());
      }
      return getAll.apply(this, args);
    };
    window.failing = 1;
  });
  await open(page, id);
  await play(page); // what was asked meanwhile is not lost
  await until(page, 'playing');
  assert.equal(await page.evaluate(() => window.reads), 2);

  await page.evaluate(() => Object.assign(window, { reads: 0, failing: 2 }));
  await open(page, id);
  await until(page, 'broken');
  assert.deepEqual([await page.evaluate(() => window.reads), await said(page)], [2, ['broken']]);
});

test('a recording that is not there is broken', async (t) => {
  const { page } = await app(t);
  await open(page, { id: 'gone', seconds: 1, speed: 1 });
  await until(page, 'broken');
});

test('measure gives the length of a WAV and of our own WebM', async (t) => {
  const { page, script } = await app(t, { args: FAKE_MIC });
  const id = await record(page, script);
  const lengths = await page.evaluate(
    async (id, sound) => {
      const { measure } = await import('./js/sound.js');
      const { audioOf, getRecording } = await import('./js/recordings.js');
      return {
        wav: await measure(new Blob([Uint8Array.fromBase64(sound)]), 5000),
        webm: await measure(await audioOf(id), 5000),
        recorded: getRecording(id).seconds,
      };
    },
    id,
    toneFile(2.5).toString('base64'),
  );
  assert.ok(Math.abs(lengths.wav - 2.5) < 0.01, `${lengths.wav}`);
  assert.ok(Math.abs(lengths.webm - lengths.recorded) < 0.5, `${lengths.webm} of ${lengths.recorded}`);
});

test('measure fails with what the browser cannot play', async (t) => {
  const { page } = await app(t);
  const failed = await page.evaluate(async () => {
    const { measure } = await import('./js/sound.js');
    return measure(new Blob(['words']), 5000).then(
      () => false,
      () => true,
    );
  });
  assert.equal(failed, true);
});

test('measure does not wait for ever, and lets go of the sound', async (t) => {
  const { page } = await app(t);
  const result = await page.evaluate(async () => {
    const { measure } = await import('./js/sound.js');
    const revoked = [];
    const { revokeObjectURL } = URL;
    URL.revokeObjectURL = (url) => {
      revoked.push(url);
      revokeObjectURL(url);
    };
    Object.defineProperty(HTMLMediaElement.prototype, 'src', { set() {} }); // it never gets to know what to play
    const failed = await measure(new Blob(['words']), 50).then(
      () => false,
      () => true,
    );
    return { failed, revoked: revoked.length };
  });
  assert.deepEqual(result, { failed: true, revoked: 1 });
});

test('leaving stops the sound', async (t) => {
  const { page, script } = await app(t);
  await openTone(page, script, 3);
  await play(page);
  await until(page, 'playing');
  const left = await page.evaluate(async () => {
    const revoked = [];
    const { revokeObjectURL } = URL;
    URL.revokeObjectURL = (url) => {
      revoked.push(url);
      revokeObjectURL(url);
    };
    const url = window.audio.src;
    window.player.destroy();
    const said = [window.states.length, window.times.length];
    await window.player.play();
    window.player.toggle();
    window.player.seek(1);
    await window.player.setSpeed(1.2);
    for (let i = 0; i < 10; i += 1) await new Promise(requestAnimationFrame);
    return {
      paused: window.audio.paused,
      source: window.audio.getAttribute('src'),
      freed: revoked.includes(url),
      more: [window.states.length - said[0], window.times.length - said[1]],
      speed: window.player.speed,
    };
  });
  assert.deepEqual(left, { paused: true, source: null, freed: true, more: [0, 0], speed: 1 });
});

test('leaving while it loads says nothing afterwards', async (t) => {
  const { page, script } = await app(t);
  const id = await saveRecording(page, script, { seconds: 1 });
  await open(page, id);
  const states = await page.evaluate(async (id) => {
    const asked = window.player.play();
    window.player.destroy();
    await asked;
    const { audioOf } = await import('./js/recordings.js');
    await audioOf(id); // it was asked after the player, so the player has its answer by now
    for (let i = 0; i < 10; i += 1) await new Promise(requestAnimationFrame);
    return window.states.length;
  }, id);
  assert.equal(states, 0);
});

test('leaving before it is known to be broken says nothing', async (t) => {
  const { page } = await app(t);
  const states = await page.evaluate(async () => {
    const { openPlayer } = await import('./js/player.js');
    const { audioOf } = await import('./js/recordings.js');
    const said = [];
    openPlayer({ id: 'gone', seconds: 1, speed: 1 }, { onState: (state) => said.push(state) }).destroy();
    await audioOf('gone').catch(() => {}); // asked after the player, so the player has its answer by now
    for (let i = 0; i < 10; i += 1) await new Promise(requestAnimationFrame);
    return said;
  });
  assert.deepEqual(states, []);
});
