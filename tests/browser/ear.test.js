// The screen to film with your own voice in your ear: when it sounds and when it does not, what moves it, and the
// ways out. Above all, that nothing sounds without the screen saying so.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveBroken, saveRecording } from './audio-tools.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { call, create, nextWindow, openTab, update } from './store-tools.js';

const SIDEWAYS = { width: 844, height: 390, isMobile: true, hasTouch: true };

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const TEXT = Array.from({ length: 40 }, (_, i) => `Line ${i} of what I am going to say today to the camera.`).join('\n');

const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 10_000, polling: 20 }, ...args);
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const settings = (page) => page.evaluate(async () => (await import('./js/settings.js')).getSettings());
const set = (page, name, value) =>
  page.evaluate(async (name, value) => (await import('./js/settings.js')).setSetting(name, value), name, value);
const teach = (page, map) => page.evaluate(async (map) => (await import('./js/settings.js')).setRemote(map), map);
const rec = (page, name, ...args) =>
  page.evaluate(async (name, args) => (await import('./js/recordings.js'))[name](...args), name, args);
const arrive = (page, path) =>
  until(page, (path) => location.hash === `#${path}` && document.querySelector('main h1, #full h1'), path);

/** Notes every sound of the app in `window.sounds`, and what the earbuds can ask for in `window.earbuds`. */
const spy = (page) =>
  page.evaluate(() => {
    window.sounds = [];
    window.Audio = class extends Audio {
      constructor(...args) {
        super(...args);
        window.sounds.push(this);
      }
    };
    window.earbuds = {};
    window.told = []; // where it is in the recording, as the system knows it
    const { setPositionState } = MediaSession.prototype;
    MediaSession.prototype.setPositionState = function (...args) {
      window.told.push(args[0] ?? null);
      setPositionState.apply(this, args);
    };
    const { setActionHandler } = MediaSession.prototype;
    MediaSession.prototype.setActionHandler = function (action, handler) {
      window.earbuds[action] = handler;
      setActionHandler.call(this, action, handler);
    };
  });
const sounding = (page) => page.evaluate(() => window.sounds.filter((sound) => !sound.paused).length);

/** Opens the page of a script with its recording. `recording` can be null. */
async function openScript(t, { text = TEXT, title = 'Opening', recording = { seconds: 60 }, ...rest } = {}) {
  const { settings: own, ...options } = rest;
  const app = await startApp(t, { path: '#/library', settings: { countdown: 0, ...own }, ...options });
  const { page } = app;
  const id = await create(page, { title, text, lang: 'en' });
  const current = recording && (await saveRecording(page, id, recording));
  await spy(page);
  await go(page, `/script/${id}/ear`);
  return { ...app, id, current };
}

/** Opens its full screen too. Without the countdown it is already playing. */
async function openEar(t, options = {}) {
  const app = await openScript(t, options);
  await go(app.page, `/script/${app.id}/ear/play`);
  await app.page.waitForSelector('.ear');
  if (!options.settings?.countdown) await isPlaying(app.page);
  return app;
}

const phase = (page, name) => until(page, (name) => document.querySelector('.ear')?.dataset.phase === name, name);
/** The sound, the button and what is offered agree. */
async function isPlaying(page) {
  await phase(page, 'playing');
  const seen = await look(page);
  assert.deepEqual([seen.sounds, seen.button, seen.speed], [1, 'Pause', false]);
}
async function isPaused(page) {
  await phase(page, 'paused');
  const seen = await look(page);
  assert.deepEqual([seen.sounds, seen.button, seen.speed], [0, 'Play', true]);
}
const look = (page) =>
  page.evaluate(() => {
    const isSeen = (selector) =>
      document.querySelector(selector)?.checkVisibility({ visibilityProperty: true }) ?? false;
    return {
      sounds: window.sounds.filter((sound) => !sound.paused).length,
      button: document.querySelector('.ear [data-key=play]')?.getAttribute('aria-label'),
      speed: isSeen('.ear .stepper'),
      sides: isSeen('.ear [data-key=back]') && isSeen('.ear [data-key=forward]'),
      controls: isSeen('.ear [data-key=play]'),
      time: document.querySelector('.ear .time')?.textContent,
      ending: isSeen('.ending'),
    };
  });
const position = (page) => page.evaluate(() => window.sounds.at(-1).currentTime);
/** Runs something that jumps, and says how many seconds it moved. The sound is paused. */
async function jumped(page, act) {
  const before = await position(page);
  await act();
  return Math.round((await position(page)) - before);
}
const press = (page, key) => page.click(`.ear [data-key=${key}]`);
const pause = async (page) => {
  await press(page, 'play');
  await isPaused(page);
};
/** What the earbuds send through the system. */
const earbuds = (page, action) => page.evaluate((action) => window.earbuds[action]({ action }), action);
/** Waits until the end panel listens: for a moment it takes nothing, because the press was meant for Pause. */
const isOffered = (page) => page.waitForSelector('.ending:not([data-early])', { timeout: 10_000 });
/** The key of what has the focus, or its text. */
const focused = (page) =>
  page.evaluate(() => document.activeElement.dataset.key ?? document.activeElement.textContent);
async function tabTo(page, key) {
  for (let i = 0; i < 8 && (await focused(page)) !== key; i += 1) await page.keyboard.press('Tab');
  assert.equal(await focused(page), key);
}
/** Where the middle of something is, to press there when something else takes its place. */
const centre = (page, selector) =>
  page.$eval(selector, (each) => {
    const { left, top, width, height } = each.getBoundingClientRect();
    return [left + width / 2, top + height / 2];
  });
const tapOn = (page, { hasTouch }) => (x, y) => (hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
/** From then on, `window.played` says how many times a sound was asked for. */
const countPlays = (page) =>
  page.evaluate(() => {
    window.played = 0;
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = function () {
      window.played += 1;
      return play.call(this);
    };
  });
/** The next recordings do not load until `window.letGo()`. */
const holdLoading = (page) =>
  page.evaluate(() => {
    // The page may still be opening its own. Held, it would load when that page is gone and its address no longer works.
    const before = new Set(window.sounds);
    const held = new Promise((resolve) => (window.letGo = resolve));
    const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
    Object.defineProperty(HTMLMediaElement.prototype, 'src', {
      ...src,
      set(value) {
        if (before.has(this)) src.set.call(this, value);
        else held.then(() => src.set.call(this, value));
      },
    });
  });
/** Closer than this, two presses are the same one. */
const ANOTHER_PRESS = 450;

/** Where the marker is within the text: 0 at its first line, 1 at the end. */
const shareShown = (page) =>
  page.evaluate(() => {
    const box = document.querySelector('.ear .reading-box');
    const paragraphs = box.querySelectorAll('p');
    const from = paragraphs[0].getBoundingClientRect().top;
    const to = [...paragraphs].at(-1).getBoundingClientRect().bottom;
    return (box.getBoundingClientRect().top + box.clientHeight * 0.38 - from) / (to - from);
  });
const isAt = async (page, share) => {
  const shown = await shareShown(page);
  assert.ok(Math.abs(shown - share) < 0.02, `the text is at ${shown}, not at ${share}`);
};

// ---- starting, playing and ending ----

onBoth('counts down, plays, and the text ends with the sound', async (t, size) => {
  const { page } = await openEar(t, { size, recording: { seconds: 2 }, settings: { countdown: 3 } });
  await phase(page, 'counting');
  await until(page, () => document.querySelector('.countdown b').textContent === '1');
  assert.deepEqual([await sounding(page), await position(page), (await look(page)).controls], [0, 0, false]);
  await isAt(page, 0);
  await isPlaying(page);
  await until(page, () => window.sounds.at(-1).currentTime > 1);
  const [shown, heard] = [await shareShown(page), await position(page)];
  assert.ok(Math.abs(shown - heard / 2) < 0.15, `the text is at ${shown} and the sound at ${heard} of 2`);
  await phase(page, 'ended');
  await isAt(page, 1);
  const seen = await look(page);
  assert.deepEqual([seen.time, seen.ending, seen.controls, seen.sounds], ['0:00 left', true, false, 0]);
  assert.equal(await page.$eval('.ear .progress', (bar) => bar.getAttribute('aria-valuenow')), '100');
});

onBoth('with the countdown off it plays at once', async (t, size) => {
  const { page } = await openScript(t, { size });
  await page.click('[data-key=start]');
  await isPlaying(page);
  assert.equal(await page.$('.countdown'), null);
});

for (const [how, act] of Object.entries({
  'a tap': (page) => page.click('.countdown'),
  Space: (page) => page.keyboard.press('Space'),
  'the button of a remote': (page) => page.keyboard.press('Enter'),
})) {
  test(`${how} in the countdown starts at once`, async (t) => {
    const { page } = await openEar(t, { settings: { countdown: 10 } });
    await phase(page, 'counting');
    await wait(400); // sooner it is the second press of a double one
    await act(page);
    await isPlaying(page);
  });
}

test('in the countdown there is nothing to move', async (t) => {
  const { page } = await openEar(t, { settings: { countdown: 10 } });
  await until(page, () => window.sounds.at(-1).readyState > 0);
  for (const key of ['ArrowRight', 'PageDown']) await page.keyboard.press(key);
  await earbuds(page, 'nexttrack');
  assert.deepEqual([await position(page), await sounding(page)], [0, 0]);
});

test('leaving in the countdown is silent for good', async (t) => {
  const { page, id } = await openEar(t, { settings: { countdown: 3 } });
  await countPlays(page);
  await page.keyboard.press('Escape');
  await arrive(page, `/script/${id}/ear`);
  await wait(3300);
  assert.deepEqual([await page.evaluate(() => window.played), await sounding(page)], [0, 0]);
});

test('a recording of one second plays whole, and its end offers how to go on', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 1 } });
  await phase(page, 'ended');
  assert.equal(await page.$eval('#live', (live) => live.textContent), "That's the end of the script");
  await isOffered(page);
  await page.keyboard.press('Space');
  await isPlaying(page);
  assert.equal(await page.$('.ending'), null);
});

test('at the end, starting again counts down and begins at the beginning', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 1 } });
  await isOffered(page);
  await set(page, 'countdown', 3);
  await page.click('.ending .primary');
  await phase(page, 'counting');
  await isAt(page, 0);
  assert.deepEqual([await position(page), await sounding(page)], [0, 0]);
  await isPlaying(page);
});

test('going back from the end takes the panel away, and does not play', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 1 } });
  await isOffered(page);
  await page.keyboard.press('PageDown');
  assert.equal((await look(page)).ending, true, 'there is nothing after the end');
  await wait(200);
  await page.keyboard.press('PageUp');
  await isPaused(page);
  assert.deepEqual([(await look(page)).ending, await position(page)], [false, 0]);
});

// A person reaches for Pause a little after the last word, and it is not there any more.
for (const [where, size] of Object.entries({ 'a phone': PHONE, 'a phone held sideways': SIDEWAYS, 'a computer': COMPUTER })) {
  test(`a press just after the last word does nothing, on ${where}`, async (t) => {
    const { page, id } = await openEar(t, { size, recording: { seconds: 1 } });
    const pauseButton = await centre(page, '.ear [data-key=play]');
    await countPlays(page);
    const presses = {
      'a tap where Pause was': () => tapOn(page, size)(...pauseButton),
      Space: () => page.keyboard.press('Space'),
      Enter: () => page.keyboard.press('Enter'),
      'the media key': () => page.keyboard.press('MediaPlayPause'),
      'an arrow': () => page.keyboard.press('ArrowLeft'),
      'Up in the remote': () => page.keyboard.press('PageUp'),
      'play from the earbuds': () => earbuds(page, 'play'),
      'pause from the earbuds': () => earbuds(page, 'pause'),
    };
    const now = () =>
      page.evaluate(() => [location.hash, document.querySelector('.ear')?.dataset.phase, window.played]);
    for (const [name, act] of Object.entries(presses)) {
      await phase(page, 'ended');
      const before = await now();
      await act();
      assert.deepEqual(await now(), before, name);
      assert.ok(await page.$('.ending[data-early]'), `${name} came too late to prove anything`);
      await isOffered(page);
      assert.deepEqual(await now(), [`#/script/${id}/ear/play`, 'ended', before[2]], name);
      await page.keyboard.press('Space');
      await isPlaying(page);
    }
  });
}

for (const [name, leave] of Object.entries({
  Exit: (page) => press(page, 'exit'),
  Esc: (page) => page.keyboard.press('Escape'),
  'Space on Exit': (page) => page.keyboard.press('Space'),
  'Enter on Exit': (page) => page.keyboard.press('Enter'),
})) {
  test(`${name} works at once at the end`, async (t) => {
    const { page, id } = await openEar(t, { recording: { seconds: 1 } });
    if (name.endsWith('on Exit')) await tabTo(page, 'exit');
    await phase(page, 'ended');
    assert.ok(await page.$('.ending[data-early]'));
    await leave(page);
    await arrive(page, `/script/${id}/ear`);
  });
}

test('with the focus on Exit, just after the last word, the arrows do nothing either', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 1 } });
  await tabTo(page, 'exit');
  await phase(page, 'ended');
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual([(await look(page)).ending, await position(page)], [true, 1]);
  assert.ok(await page.$('.ending[data-early]'), 'it came too late to prove anything');
  assert.equal(await focused(page), 'exit');
});

test('Space held on Pause since before the end, and let go after it, does nothing', async (t) => {
  const { page, id } = await openEar(t, { recording: { seconds: 2 } });
  await tabTo(page, 'play');
  await countPlays(page);
  await page.keyboard.down('Space');
  assert.equal((await look(page)).ending, false, 'it was down before the end');
  // The keyboard repeats it for as long as it is held.
  while (!(await page.$('.ending:not([data-early])'))) await page.keyboard.down('Space');
  await page.keyboard.down('Space');
  assert.equal(await focused(page), 'Start again');
  await page.keyboard.up('Space');
  assert.deepEqual(
    await page.evaluate(() => [location.hash, document.querySelector('.ear').dataset.phase, window.played]),
    [`#/script/${id}/ear/play`, 'ended', 0],
  );
});

test('a press of the mouse that begins just after the last word, and ends later, does nothing', async (t) => {
  const { page, id } = await openEar(t, { recording: { seconds: 1 } });
  await countPlays(page);
  for (const [plays, selector] of ['.ending .primary', '.ending .btn.text'].entries()) {
    await phase(page, 'ended');
    await page.mouse.move(...(await centre(page, selector)));
    await page.mouse.down();
    assert.ok(await page.$('.ending[data-early]'), 'it began too late to prove anything');
    await isOffered(page);
    await page.mouse.up();
    assert.deepEqual(
      await page.evaluate(() => [location.hash, document.querySelector('.ear')?.dataset.phase, window.played]),
      [`#/script/${id}/ear/play`, 'ended', plays],
      selector,
    );
    await page.keyboard.press('Space');
    await isPlaying(page);
  }
});

test('with the keyboard on Pause, the end leaves it on Start again, and the press that was for Pause does nothing', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 2 } });
  await tabTo(page, 'play');
  await phase(page, 'ended');
  assert.equal(await focused(page), 'Start again');
  for (const key of ['Enter', 'Space']) await page.keyboard.press(key);
  assert.ok(await page.$('.ending[data-early]'), 'it is still too soon');
  await isOffered(page);
  assert.equal((await look(page)).ending, true);
  await page.keyboard.press('Enter');
  await isPlaying(page);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1', 'from the heading, Space plays');
});

test('a pause from the system never starts the sound again, at the end', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 1 } });
  await phase(page, 'ended');
  await countPlays(page);
  await isOffered(page);
  await earbuds(page, 'pause');
  assert.deepEqual([await page.evaluate(() => window.played), (await look(page)).ending], [0, true]);
});

test('the second tap of a double one neither pauses after the countdown nor skips the next one', async (t) => {
  const { page } = await openEar(t, { size: PHONE, recording: { seconds: 2 }, settings: { countdown: 10 } });
  await phase(page, 'counting');
  await wait(400); // sooner it is the second tap of the one that opened the screen
  const pauseButton = await centre(page, '.ear [data-key=play]');
  await page.touchscreen.tap(...pauseButton);
  await page.touchscreen.tap(...pauseButton);
  await isPlaying(page);
  await isOffered(page);
  const again = await centre(page, '.ending .primary');
  await page.touchscreen.tap(...again);
  await page.touchscreen.tap(...again);
  await phase(page, 'counting');
  assert.equal(await sounding(page), 0);
});

// ---- the sound and what the screen says ----

test('a browser that wants a tap for every sound lets it begin after a long countdown', async (t) => {
  const { page } = await openScript(t, {
    settings: { countdown: 10 }, // with a short one the tap still counts, and this would prove nothing
    args: ['--autoplay-policy=user-gesture-required'],
  });
  await page.click('[data-key=start]');
  await phase(page, 'counting');
  await page.waitForFunction(() => document.querySelector('.ear').dataset.phase !== 'counting', { timeout: 20_000 });
  await isPlaying(page);
});

test('pausing from the earbuds in the countdown stops it, in silence', async (t) => {
  const { page } = await openEar(t, { settings: { countdown: 10 } });
  await until(page, () => window.sounds.at(-1).readyState > 0);
  await earbuds(page, 'pause');
  await phase(page, 'ready');
  const seen = await look(page);
  assert.deepEqual([await page.$('.countdown'), seen.sounds, seen.button, seen.speed], [null, 0, 'Play', true]);
  await press(page, 'play');
  await isPlaying(page);
});

test('a slow load is said also with the time left turned off', async (t) => {
  const { page, id } = await openScript(t, { settings: { timeLeft: false } });
  await holdLoading(page);
  await go(page, `/script/${id}/ear/play`);
  await phase(page, 'loading');
  const time = () => page.$eval('.ear .time', (each) => (each.checkVisibility() ? each.textContent : null));
  assert.equal(await time(), 'Loading');
  await page.evaluate(() => window.letGo());
  await isPlaying(page);
  assert.equal(await time(), null);
});

test('if loading outlasts the countdown, the button does not offer Play while the sound is on its way', async (t) => {
  const { page, id } = await openScript(t, { settings: { countdown: 3 } });
  await holdLoading(page);
  await go(page, `/script/${id}/ear/play`);
  await phase(page, 'loading');
  await page.evaluate(() => {
    const button = document.querySelector('.ear [data-key=play]');
    window.labels = [];
    new MutationObserver(() => window.labels.push(button.getAttribute('aria-label'))).observe(button, { attributes: true });
    window.letGo();
  });
  await isPlaying(page);
  assert.deepEqual(await page.evaluate(() => window.labels.filter((label) => label !== 'Pause')), []);
});

test('when the device pauses the sound, the button and the text say so', async (t) => {
  const { page } = await openEar(t);
  await until(page, () => window.sounds.at(-1).currentTime > 0.5);
  await page.evaluate(() => window.sounds.at(-1).pause()); // as the camera of a phone does
  await isPaused(page);
  const [before, at] = [await shareShown(page), (await look(page)).time];
  await wait(400);
  assert.deepEqual([await shareShown(page), (await look(page)).time], [before, at], 'the text is still');
  await page.evaluate(() => window.sounds.at(-1).play()); // and it goes on by itself
  await isPlaying(page);
});

test('if the device goes on by itself in the countdown, the screen does not go on counting', async (t) => {
  const { page } = await openEar(t, { settings: { countdown: 10 } });
  await until(page, () => window.sounds.at(-1).readyState > 0);
  await page.evaluate(() => window.sounds.at(-1).play());
  await isPlaying(page);
  assert.equal(await page.$('.countdown'), null);
});

onBoth('a refused sound says what to press', async (t, size) => {
  const { page } = await openScript(t, { size });
  await page.evaluate(() => {
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = play;
      return Promise.reject(new DOMException('No', 'NotAllowedError'));
    };
  });
  await page.click('[data-key=start]');
  await phase(page, 'blocked');
  const STOPPED = 'The browser stopped the sound. Tap Play.';
  assert.match(await page.$eval('.ear', (el) => el.innerText), new RegExp(STOPPED));
  assert.equal(await page.$eval('#live', (live) => live.textContent), STOPPED);
  assert.equal((await look(page)).button, 'Play');
  await wait(ANOTHER_PRESS);
  await press(page, 'play');
  await isPlaying(page);
  assert.doesNotMatch(await page.$eval('.ear', (el) => el.innerText), new RegExp(STOPPED));
});

test('while it loads it says so, there is nowhere to jump, and a press takes the sound back', async (t) => {
  const { page, id } = await openScript(t);
  await go(page, '/library');
  await holdLoading(page);
  await go(page, `/script/${id}/ear/play`);
  await phase(page, 'loading');
  const seen = await look(page);
  assert.deepEqual([seen.time, seen.button, seen.sides], ['Loading', 'Pause', false]);
  await wait(400);
  await press(page, 'play');
  assert.equal((await look(page)).button, 'Play');
  await page.evaluate(() => window.letGo());
  await phase(page, 'ready');
  await wait(200);
  assert.equal(await sounding(page), 0);
  assert.equal((await look(page)).sides, true);
  await press(page, 'play');
  await isPlaying(page);
});

test("one that won't play says so, and leads to the script", async (t) => {
  const { page, id } = await openScript(t, { recording: null });
  await saveBroken(page, id);
  await go(page, `/script/${id}/ear/play`);
  await phase(page, 'broken');
  assert.match(await page.$eval('.ear', (el) => el.innerText), /This recording won't play in this browser\./);
  assert.match(await page.$eval('#live', (live) => live.textContent), /^This recording won't play/);
  const { controls, ending } = await look(page);
  assert.deepEqual([controls, ending], [false, false]);
  await page.keyboard.press('Space');
  await wait(400);
  await press(page, 'exit');
  await arrive(page, `/script/${id}/ear`);
});

test("if it turns out in the countdown that it won't play, there is no more countdown, and no sound", async (t) => {
  const { page, id } = await openScript(t, { recording: null, settings: { countdown: 3 } });
  await saveBroken(page, id);
  await countPlays(page);
  await holdLoading(page);
  await go(page, `/script/${id}/ear/play`);
  await phase(page, 'counting');
  await page.evaluate(() => window.letGo());
  await phase(page, 'broken');
  await wait(3300); // the countdown would be over
  assert.equal(await page.$('.countdown'), null);
  assert.deepEqual([await page.evaluate(() => window.played), await sounding(page)], [0, 0]);
  // Nor does it go on being said.
  assert.match(await page.$eval('#live', (live) => live.textContent), /^This recording won't play/);
  assert.equal(await page.$eval('.ear', (el) => el.dataset.phase), 'broken');
});

test('the time left takes the speed into account, and can be turned off', async (t) => {
  const { page, current } = await openEar(t, { recording: { seconds: 90, speed: 1.5 } });
  await pause(page);
  await page.keyboard.press('PageUp'); // to the beginning
  assert.equal((await look(page)).time, '1:00 left');
  assert.equal(await page.evaluate(() => window.sounds.at(-1).playbackRate), 1.5);
  await page.click('[data-key=ear-speed-less]');
  assert.equal((await look(page)).time, '1:04 left');
  assert.equal((await rec(page, 'getRecording', current)).speed, 1.4, 'it is kept with the recording');
  assert.equal(await page.$eval('.ear .stepper output', (output) => output.textContent), '1.4×');
  await set(page, 'timeLeft', false);
  assert.equal(await page.$eval('.ear .time', (time) => time.checkVisibility()), false);
});

test('removing the recording in another tab does not cut the one that sounds', async (t) => {
  const app = await openEar(t);
  const { page, id, current } = app;
  const other = await openTab(app);
  await other.evaluate(async (id) => void (await import('./js/undo.js')).removeRecording(id), current);
  await page.bringToFront();
  await until(page, async (id) => !(await import('./js/recordings.js')).getRecording(id), current);
  const before = await position(page);
  await until(page, (before) => window.sounds.at(-1).currentTime > before + 0.3, before);
  await isPlaying(page);
  await pause(page);
  await press(page, 'play');
  await isPlaying(page);
  await page.keyboard.press('Escape');
  await arrive(page, `/script/${id}/ear`);
  assert.equal(await sounding(page), 0);
});

// ---- moving in it ----

onBoth('10 s back and forward, with the buttons, the arrows and the remote', async (t, size) => {
  const { page } = await openEar(t, { size });
  await pause(page);
  await page.keyboard.press('PageUp');
  assert.equal(await position(page), 0);
  assert.deepEqual(
    await page.$$eval('.ear [data-key=back], .ear [data-key=forward]', (all) => all.map((each) => each.ariaLabel)),
    ['Back 10 seconds', 'Forward 10 seconds'],
  );
  await wait(200);
  for (const [name, forward, back] of [
    ['buttons', () => press(page, 'forward'), () => press(page, 'back')],
    ['arrows', () => page.keyboard.press('ArrowRight'), () => page.keyboard.press('ArrowLeft')],
    ['remote', () => page.keyboard.press('PageDown'), () => page.keyboard.press('PageUp')],
  ]) {
    const steps = [];
    for (const act of [forward, forward, back, back]) {
      steps.push(await jumped(page, act));
      await wait(200); // closer than that, two keys are one press
    }
    assert.deepEqual(steps, [10, 10, -10, -10], name);
  }
  await isPaused(page);
  await press(page, 'forward');
  await isAt(page, 10 / 60);
  assert.equal((await look(page)).time, '0:50 left');
  await press(page, 'play');
  await isPlaying(page);
});

test('taught buttons move it, change the speed and go to the beginning, playing or not', async (t) => {
  const { page } = await openEar(t);
  await teach(page, { toggle: 'KeyA', up: 'KeyB', down: 'KeyC', faster: 'KeyD', slower: 'KeyE', restart: 'KeyF' });
  await wait(400);
  await page.keyboard.press('KeyC');
  assert.ok((await position(page)) >= 10);
  await isPlaying(page);
  await wait(200);
  await page.keyboard.press('KeyA');
  await isPaused(page);
  const speed = () => page.evaluate(() => window.sounds.at(-1).playbackRate);
  for (const [key, expected] of [['KeyD', 1.1], ['KeyD', 1.2], ['KeyE', 1.1]]) {
    await wait(200);
    await page.keyboard.press(key);
    assert.equal(await speed(), expected);
  }
  await wait(200);
  await page.keyboard.press('KeyF');
  assert.equal(await position(page), 0);
  await isPaused(page);
});

test('the speed stays within its limits, whoever changes it', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 30, speed: 1.5 } });
  await teach(page, { faster: 'KeyD' });
  await page.keyboard.press('KeyD');
  assert.equal(await page.evaluate(() => window.sounds.at(-1).playbackRate), 1.5);
});

for (const [name, key] of [['a button of the remote', 'PageDown'], ['an arrow', 'ArrowRight']]) {
  test(`${name} that is held goes on every 260 ms, after 480, and stops when it comes up`, async (t) => {
    const { page } = await openEar(t, { recording: { seconds: 300 } });
    await pause(page);
    await page.evaluate(() => {
      window.jumps = [];
      const own = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
        ...own,
        set(value) {
          window.jumps.push(performance.now());
          own.set.call(this, value);
        },
      });
    });
    await page.keyboard.down(key);
    // The keyboard repeats it, much faster than it should jump.
    const repeating = setInterval(() => page.keyboard.down(key).catch(() => {}), 30);
    await until(page, () => window.jumps.length >= 4);
    clearInterval(repeating);
    await page.keyboard.up(key);
    const jumps = await page.evaluate(() => window.jumps);
    const gaps = jumps.slice(1, 4).map((at, i) => at - jumps[i]);
    assert.ok(gaps[0] >= 470, `the first one after ${gaps[0]} ms`);
    assert.ok(gaps.slice(1).every((gap) => gap >= 250), `then ${gaps.slice(1)} ms`);
    await wait(600);
    assert.ok((await page.evaluate(() => window.jumps.length)) <= jumps.length + 1, 'it stopped');
  });
}

test('a remote that sends the whole press again and again while it is held does not run away', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 300 } });
  await pause(page);
  const before = await position(page);
  const started = performance.now();
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('PageDown');
    await wait(30);
  }
  const lasted = performance.now() - started;
  const steps = Math.round(((await position(page)) - before) / 10);
  assert.ok(steps <= 1 + Math.max(0, Math.ceil((lasted - 480) / 260)), `${steps} jumps in ${lasted} ms`);
  assert.ok(steps >= 1);
});

test('forward near the end plays the end, and does not begin again', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 5 } });
  await pause(page);
  await press(page, 'forward');
  await isPaused(page);
  assert.ok((await position(page)) > 4);
  await press(page, 'play');
  await phase(page, 'ended');
});

test('moving the text by hand is respected for a moment, then it goes on', async (t) => {
  const { page } = await openEar(t);
  await until(page, () => window.sounds.at(-1).currentTime > 0.3);
  const { x, y } = await page.$eval('.ear .reading-box', (box) => {
    const { left, top, width, height } = box.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  });
  await page.mouse.move(x, y);
  await page.mouse.wheel({ deltaY: 700 });
  await until(page, () => document.querySelector('.ear .reading-box').scrollTop > 600);
  const moved = await shareShown(page);
  await wait(1000);
  assert.ok(Math.abs((await shareShown(page)) - moved) < 0.02, 'it stays where the hand left it');
  await isPlaying(page);
  await until(page, () => document.querySelector('.ear .reading-box').scrollTop < 300);
});

test('a jump just after moving the text by hand ends with the text in its place, also paused', async (t) => {
  const { page } = await openEar(t);
  await pause(page);
  await page.evaluate(() => (document.querySelector('.ear .reading-box').scrollTop = 1500));
  await wait(100);
  await press(page, 'forward');
  await until(page, () => document.querySelector('.ear .reading-box').scrollTop < 1000);
  await isAt(page, (await position(page)) / 60);
});

test('turning the phone keeps the text in its place, also paused', async (t) => {
  const { page } = await openEar(t, { size: PHONE });
  await pause(page);
  for (let i = 0; i < 5; i += 1) await press(page, 'forward');
  await page.setViewport(SIDEWAYS);
  const share = (await position(page)) / 60;
  await until(
    page,
    (share) => {
      const box = document.querySelector('.ear .reading-box');
      const [first, last] = [box.querySelector('p'), box.querySelector('p:last-of-type')];
      const from = first.getBoundingClientRect().top;
      const at = box.getBoundingClientRect().top + box.clientHeight * 0.38 - from;
      return innerWidth > 800 && Math.abs(at / (last.getBoundingClientRect().bottom - from) - share) < 0.02;
    },
    share,
  );
});

// ---- the earbuds ----

test('the earbuds play and pause', async (t) => {
  const { page } = await openEar(t, { title: 'Mi mesa' });
  assert.equal(await page.evaluate(() => navigator.mediaSession.metadata.title), 'Mi mesa');
  await earbuds(page, 'pause');
  await isPaused(page);
  await wait(ANOTHER_PRESS);
  await earbuds(page, 'pause');
  await wait(100);
  assert.equal(await sounding(page), 0, 'asking to pause never plays');
  await earbuds(page, 'play');
  await isPlaying(page);
  await earbuds(page, 'pause');
  await isPaused(page);
  assert.deepEqual(
    [await jumped(page, () => earbuds(page, 'nexttrack')), await jumped(page, () => earbuds(page, 'previoustrack'))],
    [10, -10],
  );
});

test('at the end and in the countdown, the earbuds do as the button', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 1 } });
  await isOffered(page);
  await set(page, 'countdown', 10);
  await earbuds(page, 'play');
  await phase(page, 'counting');
  await earbuds(page, 'play');
  await isPlaying(page);
});

test('the earbud button and the key of the same press count once', async (t) => {
  const { page } = await openEar(t);
  await wait(400); // a full screen that has just opened takes no key
  const key = () => page.keyboard.press('MediaPlayPause');
  await key();
  await earbuds(page, 'play'); // the system already thinks that it is paused
  await isPaused(page);
  await wait(ANOTHER_PRESS);
  await key();
  await earbuds(page, 'pause');
  await isPlaying(page);
  await wait(ANOTHER_PRESS);
  // The other way round.
  await earbuds(page, 'pause');
  await key();
  await isPaused(page);
  await wait(ANOTHER_PRESS);
  await earbuds(page, 'play');
  await key();
  await isPlaying(page);
  await wait(ANOTHER_PRESS);
  // And what comes later is another press.
  await key();
  await isPaused(page);
  await wait(ANOTHER_PRESS);
  await earbuds(page, 'play');
  await isPlaying(page);
});

// Other buttons are other presses, however close they come.
test('Down in the remote and then Pause in the earbuds pauses', async (t) => {
  const { page } = await openEar(t);
  await wait(400); // a full screen that has just opened takes no key
  await page.keyboard.press('PageDown');
  await earbuds(page, 'pause');
  await isPaused(page);
  assert.ok((await position(page)) >= 10);
});

test('next in the earbuds and then Space, or the media key, pauses', async (t) => {
  const { page } = await openEar(t);
  await wait(400); // a full screen that has just opened takes no key
  await earbuds(page, 'nexttrack');
  await page.keyboard.press('Space');
  await isPaused(page);
  await wait(ANOTHER_PRESS);
  await press(page, 'play');
  await isPlaying(page);
  await earbuds(page, 'nexttrack');
  await page.keyboard.press('MediaPlayPause');
  await isPaused(page);
});

test('next in the earbuds and then holding Down goes on', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 300 } });
  await pause(page);
  await earbuds(page, 'nexttrack');
  const before = await position(page);
  await page.keyboard.down('PageDown');
  await until(page, (before) => window.sounds.at(-1).currentTime >= before + 29, before);
  await page.keyboard.up('PageDown');
});

test('a media key that was taught and what the system sends for it are one press', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 300 } });
  await teach(page, { down: 'MediaTrackNext' });
  await pause(page);
  assert.equal(
    await jumped(page, async () => {
      await page.keyboard.press('MediaTrackNext');
      await earbuds(page, 'nexttrack');
    }),
    10,
  );
  await wait(ANOTHER_PRESS);
  assert.equal(
    await jumped(page, async () => {
      await earbuds(page, 'nexttrack');
      await page.keyboard.press('MediaTrackNext');
    }),
    10,
  );
});

test('the system knows how long the recording is, where it is and how fast it goes', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 60, speed: 1.2 } });
  const told = () => page.evaluate(() => window.told.at(-1));
  const start = await told();
  assert.deepEqual([start.duration, start.playbackRate], [60, 1.2]);
  assert.ok(start.position < 1);
  await pause(page);
  await press(page, 'forward');
  assert.equal((await told()).position, await position(page));
  assert.ok((await position(page)) >= 10);
  await page.click('[data-key=ear-speed-more]');
  assert.equal((await told()).playbackRate, 1.3);
});

test('a browser that does not take the position plays the same', async (t) => {
  const { page, id } = await openScript(t);
  await page.evaluate(() => delete MediaSession.prototype.setPositionState);
  await go(page, `/script/${id}/ear/play`);
  await page.waitForSelector('.ear');
  await isPlaying(page);
  await page.keyboard.press('Escape');
  await arrive(page, `/script/${id}/ear`);
});

test('two presses that come only one way are two', async (t) => {
  const { page } = await openEar(t);
  await earbuds(page, 'pause');
  await earbuds(page, 'nexttrack');
  await earbuds(page, 'nexttrack');
  await isPaused(page);
  assert.ok((await position(page)) >= 20);
});

test('after leaving, the earbuds have nothing to do here', async (t) => {
  const { page, id } = await openEar(t);
  await page.keyboard.press('Escape');
  await arrive(page, `/script/${id}/ear`);
  assert.deepEqual(await page.evaluate(() => Object.values(window.earbuds)), [null, null, null, null]);
  assert.equal(await page.evaluate(() => window.told.at(-1)), null, 'nor does the system show where it was');
  assert.equal(await page.evaluate(() => navigator.mediaSession.metadata), null);
});

test('leaving before it has loaded does not leave its place in the system', async (t) => {
  const { page, id } = await openScript(t);
  await holdLoading(page);
  await go(page, `/script/${id}/ear/play`);
  await phase(page, 'loading');
  await page.keyboard.press('Escape');
  await arrive(page, `/script/${id}/ear`);
  assert.equal(await page.evaluate(() => window.told.at(-1)), null);
});

// ---- ways in and out ----

onBoth('Exit, Esc and Back lead to the script, in your ear, in silence', async (t, size) => {
  const { page, id } = await openScript(t, { size });
  const steps = await page.evaluate(() => history.state.index);
  for (const [name, leave] of Object.entries({
    Exit: () => press(page, 'exit'),
    Esc: () => page.keyboard.press('Escape'),
    Back: () => page.evaluate(() => history.back()),
  })) {
    await go(page, `/script/${id}/ear/play`);
    await page.waitForSelector('.ear');
    await isPlaying(page);
    await wait(ANOTHER_PRESS);
    await leave();
    await arrive(page, `/script/${id}/ear`);
    assert.equal(await sounding(page), 0, name);
    assert.equal(await page.evaluate(() => history.state.index), steps, name);
    await wait(ANOTHER_PRESS);
  }
});

test('reloading leads to the script: a browser does not let it sound without a tap', async (t) => {
  const { page, id } = await openEar(t);
  await page.reload();
  await arrive(page, `/script/${id}/ear`);
});

test('the keyboard finds every button, and after the mouse Space plays', async (t) => {
  const { page } = await openEar(t);
  await pause(page);
  const reached = [];
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('Tab');
    reached.push(await page.evaluate(() => document.activeElement.dataset.key ?? document.activeElement.className));
  }
  for (const key of ['exit', 'reading-box', 'ear-speed-less', 'ear-speed-more', 'back', 'play', 'forward']) {
    assert.ok(reached.includes(key), `${key} is not in ${reached}`);
  }
  await press(page, 'forward');
  assert.equal(await jumped(page, () => page.keyboard.press('Space')) < 5, true, 'it does not press it again');
  await isPlaying(page);
});

test('starting sets that this mode was used, and pauses the floating window', async (t) => {
  const app = await openScript(t);
  const { page, browser, id } = app;
  await go(page, `/script/${id}/screen`);
  const opened = nextWindow(browser);
  await page.click('[data-key=float]');
  const win = await opened;
  await win.setViewport(null);
  await win.waitForSelector('.float .veil');
  // It takes its own size a little later, and a click for the size of the tests would fall outside.
  await until(win, () => innerHeight <= outerHeight);
  await win.click('.veil');
  const button = (name) =>
    until(win, (name) => document.querySelector('.console .play').getAttribute('aria-label') === name, name);
  await button('Pause');
  assert.equal((await settings(page)).usedEar, false);
  await go(page, `/script/${id}/ear/play`);
  await button('Play');
  assert.equal((await settings(page)).usedEar, true);
});

const spyLocks = (page) =>
  page.evaluate(() => {
    window.locks = [];
    const { request } = WakeLock.prototype;
    WakeLock.prototype.request = async function (...args) {
      const lock = await request.apply(this, args);
      window.locks.push(lock);
      return lock;
    };
  });

test('the screen may turn off if the recording will not play', async (t) => {
  const { page, id } = await openScript(t, { recording: null });
  await saveBroken(page, id);
  await spyLocks(page);
  await holdLoading(page);
  await go(page, `/script/${id}/ear/play`);
  await until(page, () => window.locks.length === 1 && !window.locks[0].released);
  await page.evaluate(() => window.letGo());
  await phase(page, 'broken');
  await until(page, () => window.locks.every((lock) => lock.released));
});

test('the screen stays on until it is left', async (t) => {
  const { page, id } = await openScript(t);
  await spyLocks(page);
  await go(page, `/script/${id}/ear/play`);
  await until(page, () => window.locks.length === 1 && !window.locks[0].released);
  await page.keyboard.press('Escape');
  await until(page, () => window.locks[0].released);
});

onBoth('a recording without text plays with its name', async (t, size) => {
  const { page } = await openEar(t, { size, text: '', title: 'Idea camino al taller' });
  assert.equal(await page.$('.reading-box'), null);
  const [text, px] = await page.$eval('.ear h2', (name) => [name.textContent, parseFloat(getComputedStyle(name).fontSize)]);
  assert.equal(text, 'Idea camino al taller');
  assert.ok(px >= 30, `${px} px`);
  await page.keyboard.press('ArrowRight');
  assert.ok((await position(page)) >= 10);
});

test('the letters have the size of the settings, bigger on a computer', async (t) => {
  const { page } = await openEar(t);
  const size = () => page.$eval('.reading-box', (box) => getComputedStyle(box).fontSize);
  const found = {};
  for (const name of ['s', 'm', 'l']) {
    await set(page, 'earSize', name);
    found[name] = [await size()];
    await isAt(page, (await position(page)) / 60);
  }
  await page.setViewport({ width: 390, height: 844 }); // the same browser: turning into a phone would load the page again
  await until(page, () => getComputedStyle(document.querySelector('.reading-box')).fontSize === '36px');
  for (const name of ['s', 'm', 'l']) {
    await set(page, 'earSize', name);
    found[name].push(await size());
  }
  assert.deepEqual(found, { s: ['32.4px', '24px'], m: ['37.8px', '28px'], l: ['48.6px', '36px'] });
});

test('an old address of a script without a recording has only the way out', async (t) => {
  const { page, id } = await openScript(t, { recording: null });
  await go(page, `/script/${id}/ear/play`);
  await page.waitForSelector('.ear');
  assert.deepEqual([await page.$('.transport'), (await settings(page)).usedEar], [null, false]);
  await page.keyboard.press('Space');
  await page.keyboard.press('Escape');
  await arrive(page, `/script/${id}/ear`);
});

// ---- the ending, of both ----

/** Takes a script to the end of one of its full screens. */
async function openEnding(t, mode, options) {
  const app = await openScript(t, { text: 'Hola', recording: { seconds: 1 }, ...options });
  await set(app.page, 'speed', 100);
  await go(app.page, `/script/${app.id}/${mode}`);
  await go(app.page, `/script/${app.id}/${mode}/play`);
  if (mode === 'screen') {
    await app.page.waitForSelector('.veil');
    await app.page.keyboard.press('Space');
  }
  await isOffered(app.page);
  return app;
}
const endings = (page) => page.$$eval('.ending .btn', (all) => all.map((each) => each.textContent));
const choose = (page, name) =>
  page.$$eval('.ending .btn', (all, name) => all.find((each) => each.textContent === name).click(), name);
const lastModes = async (page, id) => [(await call(page, 'getScript', id)).lastMode, (await settings(page)).lastMode];

test('the ending offers the other mode', async (t) => {
  const { page, id } = await openEnding(t, 'ear');
  assert.deepEqual(await endings(page), ['Start again', 'Try it on screen', 'Back to script', 'Go to Home']);
  await choose(page, 'Try it on screen');
  await arrive(page, `/script/${id}/screen/play`);
  await page.waitForSelector('.prompter .veil');
  assert.deepEqual(await lastModes(page, id), ['screen', 'screen']);
  assert.equal((await settings(page)).usedScreen, true);
  await page.keyboard.press('Space');
  await isOffered(page);
  assert.deepEqual(await endings(page), ['Start again', 'Try it in your ear', 'Back to script', 'Go to Home']);
  await choose(page, 'Try it in your ear');
  await isPlaying(page);
  assert.deepEqual(await lastModes(page, id), ['ear', 'ear']);
  await page.keyboard.press('Escape');
  await arrive(page, `/script/${id}/ear`);
  assert.equal(await sounding(page), 0);
});

test('the ending leads to the page of the other mode if it is not ready', async (t) => {
  const { page, id } = await openEnding(t, 'screen', { recording: null });
  const steps = await page.evaluate(() => history.state.index);
  await choose(page, 'Try it in your ear');
  await arrive(page, `/script/${id}/ear`);
  await until(page, () => document.querySelector('main').innerText.includes('Read it aloud once'));
  assert.equal(await page.evaluate(() => history.state.index), steps - 1, 'the full screen is not left behind');

  await saveRecording(page, id, { seconds: 1 });
  await update(page, id, { text: '' });
  await go(page, `/script/${id}/ear/play`);
  await isOffered(page);
  await choose(page, 'Try it on screen');
  await arrive(page, `/script/${id}/screen`);
  await until(page, () => document.querySelector('main').innerText.includes('Add text'));
});

test('with two takes, the other mode leads to the choice', async (t) => {
  const { page, id } = await openEnding(t, 'screen');
  await saveRecording(page, id, { seconds: 1, state: 'waiting' });
  await choose(page, 'Try it in your ear');
  await arrive(page, `/script/${id}/ear`);
  await until(page, () => document.querySelector('main').innerText.includes('Which one do you want to keep?'));
});

test('Back to script and Go to Home, from the end', async (t) => {
  const { page, id } = await openEnding(t, 'ear');
  await choose(page, 'Back to script');
  await arrive(page, `/script/${id}/ear`);
  await go(page, `/script/${id}/ear/play`);
  await isOffered(page);
  await choose(page, 'Go to Home');
  await arrive(page, '/');
});

test('pressing forward again and again to the end does not press what the end offers', async (t) => {
  const { page, id } = await openEar(t, { size: PHONE, recording: { seconds: 5 } });
  const { x, y } = await page.$eval('.ear [data-key=forward]', (each) => {
    const { left, top, width, height } = each.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  });
  await page.touchscreen.tap(x, y);
  await page.waitForSelector('.ending');
  await page.touchscreen.tap(x, y);
  await wait(300);
  assert.equal(await page.evaluate(() => location.hash), `#/script/${id}/ear/play`);
  assert.equal((await look(page)).ending, true);
});
