// The remote control: what its buttons do in each place, and the sheet where they are taught.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { axeFaults } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const TEXT = Array.from({ length: 600 }, (_, i) => `word${i}`).join(' ');

const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const speed = (page) => page.evaluate(async () => (await import('./js/settings.js')).getSettings().speed);
const setTaught = (page, map) =>
  page.evaluate(async (map) => (await import('./js/settings.js')).setRemote(map), map);
const taught = (page) =>
  page.evaluate(async () => (await import('./js/input/taught.js')).taughtButtons());
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
/** A press at the pace of a person: closer than 150 ms, two are the same one. */
const press = async (page, key) => {
  await wait(170);
  await page.keyboard.press(key);
};
const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);
/** Presses it, and checks that the page heard it and kept the browser from reloading. */
async function pressF5(page) {
  await page.evaluate(() =>
    addEventListener('keydown', ({ key, defaultPrevented }) => (window.heard = [key, defaultPrevented]), { once: true }),
  );
  await press(page, 'F5');
  const heard = await until(page, () => window.heard);
  assert.deepEqual(await heard.jsonValue(), ['F5', true]);
}
const hash = (page) => page.evaluate(() => location.hash);

/** Opens the page of a script. */
async function openScript(t, { size = COMPUTER, text = TEXT, buttons = null, settings = {} } = {}) {
  const app = await startApp(t, {
    size,
    path: '#/library',
    scripts: [{ title: 'Opening', text }],
    settings: { countdown: 0, ...settings },
  });
  const { page } = app;
  if (buttons) await setTaught(page, buttons);
  const id = await page.evaluate(async () => (await import('./js/store.js')).allScripts()[0].id);
  await go(page, `/script/${id}/screen`);
  const cdp = await page.createCDPSession();
  /** A key as a remote may send it: without a code or a name, already repeating, or without ever coming up. */
  const send = (type, { code = '', key = '', number = 0, repeat = false }) =>
    cdp.send('Input.dispatchKeyEvent', {
      type: type === 'down' ? 'rawKeyDown' : 'keyUp',
      code,
      key,
      windowsVirtualKeyCode: number,
      autoRepeat: repeat,
    });
  return { ...app, id, send };
}

/** Opens its prompter too, and lets the time pass in which a play / pause does not count. */
async function openPrompter(t, options) {
  const app = await openScript(t, options);
  await go(app.page, `/script/${app.id}/screen/play`);
  await until(app.page, () => document.querySelector('.copy')?.style.transform);
  await wait(400);
  return app;
}

/** How many lines of the text have gone past the marker. */
const linesGone = (page) =>
  page.evaluate(() => {
    const copy = document.querySelector('.copy');
    const line = parseFloat(getComputedStyle(copy).fontSize) * 1.4;
    const marker = parseFloat(getComputedStyle(document.querySelector('.turn')).getPropertyValue('--marker'));
    return (marker - line / 2 - new DOMMatrix(getComputedStyle(copy).transform).m42) / line;
  });
const goneAbout = async (page, lines) => {
  const gone = await linesGone(page);
  assert.ok(Math.abs(gone - lines) < 0.05, `${gone} lines, not ${lines}`);
};
/** Waits until the text is still, and says where. */
async function stopped(page) {
  let before = await linesGone(page);
  for (let i = 0; i < 40; i += 1) {
    await wait(120);
    const now = await linesGone(page);
    if (now === before) return now;
    before = now;
  }
  throw new Error('It never stops');
}
const playing = (page) => page.$eval('.console .play', (button) => button.getAttribute('aria-label') === 'Pause');
const isPlaying = (page) =>
  until(page, () => document.querySelector('.console .play')?.getAttribute('aria-label') === 'Pause');

// ---- in the prompter ----

for (const [name, key] of Object.entries({ Enter: 'Enter', Space: 'Space', 'the media key': 'MediaPlayPause' })) {
  onBoth(`without teaching, ${name} plays and pauses in the prompter`, async (t, size) => {
    const { page } = await openPrompter(t, { size });
    await press(page, key);
    await isPlaying(page);
    await press(page, key);
    assert.equal(await playing(page), false);
  });
}

onBoth('without teaching, Page Up and Page Down move the text', async (t, size) => {
  const { page } = await openPrompter(t, { size });
  await press(page, 'Enter');
  await press(page, 'Enter');
  const start = await linesGone(page);
  for (const [key, lines] of [['PageDown', 3], ['PageDown', 6], ['PageUp', 3]]) {
    await press(page, key);
    await stopped(page);
    await goneAbout(page, start + lines);
  }
  assert.equal(await playing(page), false);
});

test('one tap moves three lines, holding goes on and releasing stops', async (t) => {
  const { page } = await openPrompter(t, { buttons: { down: 'KeyB', up: 'KeyA' } });
  await press(page, 'Space');
  await press(page, 'Space');
  const start = await linesGone(page);
  await press(page, 'KeyB');
  await stopped(page);
  await goneAbout(page, start + 3);
  await page.keyboard.down('KeyB');
  await until(page, () => {
    const copy = document.querySelector('.copy');
    return new DOMMatrix(getComputedStyle(copy).transform).m42 < -8 * parseFloat(getComputedStyle(copy).fontSize) * 1.4;
  });
  await page.keyboard.up('KeyB');
  const released = await linesGone(page);
  assert.ok(released > start + 7, `${released} lines`);
  assert.ok((await stopped(page)) - released < 0.5, 'it stops at once');
});

test('a button that is held and repeats plays only once', async (t) => {
  const { page } = await openPrompter(t);
  await page.keyboard.down('Enter');
  for (let i = 0; i < 5; i += 1) {
    await wait(60);
    await page.keyboard.down('Enter');
  }
  await page.keyboard.up('Enter');
  assert.ok(await playing(page));
});

test('two keys sent by one press are one press, whatever the first one does', async (t) => {
  const { page } = await openPrompter(t, { buttons: { toggle: 'Enter', down: 'PageDown' } });
  await Promise.all(['Enter', 'PageDown'].map((key) => page.keyboard.press(key)));
  await isPlaying(page);
  await wait(200);
  await Promise.all(['AudioVolumeUp', 'Enter'].map((key) => page.keyboard.press(key)));
  assert.equal(await playing(page), false, 'a key without an action does not take the place of the one that has it');
});

test('a quick second Space from a keyboard counts, and from a taught button it is the same press', async (t) => {
  const { page, send } = await openPrompter(t);
  const space = { code: 'Space', key: ' ', number: 32 };
  const twice = async () => {
    await send('down', space);
    await wait(80);
    await send('up', space);
    await wait(40);
    await send('down', space);
    await wait(80);
    await send('up', space);
  };
  await twice();
  assert.equal(await playing(page), false, 'it played and paused');
  await setTaught(page, { toggle: 'Space' });
  await wait(200);
  await twice();
  assert.ok(await playing(page));
});

test('a taught button wins over a shortcut', async (t) => {
  const { page } = await openPrompter(t, { buttons: { up: 'ArrowUp', down: 'ArrowDown' }, settings: { speed: 20 } });
  await press(page, 'Space');
  await press(page, 'Space');
  const start = await linesGone(page);
  await press(page, 'ArrowDown');
  await stopped(page);
  await goneAbout(page, start + 3);
  assert.equal(await speed(page), 20);
  await setTaught(page, {});
  await press(page, 'ArrowDown');
  assert.equal(await speed(page), 18);
});

test('the other three buttons change the speed and go back to the beginning', async (t) => {
  const { page } = await openPrompter(t, {
    buttons: { faster: 'KeyF', slower: 'KeyS', restart: 'KeyB' },
    settings: { speed: 20 },
  });
  await press(page, 'Space');
  await press(page, 'Space');
  await press(page, 'KeyF');
  assert.equal(await speed(page), 22);
  await wait(200);
  await page.keyboard.down('KeyS');
  await page.keyboard.down('KeyS');
  await page.keyboard.down('KeyS');
  await page.keyboard.up('KeyS');
  assert.equal(await speed(page), 16, 'held, it goes on');
  await press(page, 'PageDown');
  await stopped(page);
  assert.ok((await linesGone(page)) > 2);
  await press(page, 'KeyB');
  await goneAbout(page, 0);
});

test('in the countdown Play begins now, and Up and Down do nothing', async (t) => {
  const { page } = await openPrompter(t, {
    buttons: { up: 'ArrowUp', down: 'ArrowDown' },
    settings: { countdown: 10, speed: 20 },
  });
  for (const key of ['ArrowDown', 'ArrowUp', 'PageDown']) {
    await press(page, key);
    assert.equal(await speed(page), 20, 'nor what those keys did before being taught');
  }
  assert.ok(await page.$('.countdown'));
  await goneAbout(page, 0);
  await press(page, 'Enter');
  await isPlaying(page);
  assert.equal(await page.$('.countdown'), null);
});

test('at the end, Play starts again and Up goes back', async (t) => {
  const { page } = await openPrompter(t, { text: 'One line', settings: { speed: 100 } });
  await press(page, 'Enter');
  await until(page, () => document.querySelector('.ending:not([data-early])'));
  await press(page, 'PageUp');
  await until(page, () => !document.querySelector('.ending'));
  await stopped(page);
  assert.equal(await playing(page), false);
  await press(page, 'Enter');
  await until(page, () => document.querySelector('.ending:not([data-early])'));
  await press(page, 'Enter');
  await until(page, () => document.querySelector('.veil'));
});

test('buttons bring the controls back', async (t) => {
  const { page } = await openPrompter(t);
  await press(page, 'Enter');
  await until(page, () => document.querySelector('.console').classList.contains('idle'));
  await press(page, 'PageDown');
  assert.equal(await page.$eval('.console', (el) => el.classList.contains('idle')), false);
});

test('F5 does not reload a full screen', async (t) => {
  const { page } = await openPrompter(t);
  await pressF5(page);
  assert.ok(await page.$('.copy'), 'it is still there');
});

// ---- keys that never come up, or come wrong ----

test('if the key up never comes, the text stops when the window loses focus', async (t) => {
  const { page, browser } = await openPrompter(t);
  await press(page, 'Space');
  await press(page, 'Space');
  const start = await linesGone(page);
  await wait(200);
  await page.keyboard.down('PageDown');
  await until(page, () => new DOMMatrix(getComputedStyle(document.querySelector('.copy')).transform).m42 < -100);
  const other = await browser.newPage();
  await other.bringToFront();
  await wait(300);
  await other.close();
  await page.bringToFront();
  const left = await linesGone(page);
  assert.ok(left < start + 14, `${left} lines`);
  assert.equal(await stopped(page), left);
});

test('hiding the page stops it too, whether or not it loses the focus', async (t) => {
  const { page } = await openPrompter(t);
  await press(page, 'Space');
  await press(page, 'Space');
  await wait(200);
  await page.keyboard.down('PageDown');
  await wait(700);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const left = await linesGone(page);
  await wait(300);
  assert.equal(await linesGone(page), left);
  await page.keyboard.up('PageDown');
});

test('nor does it go on for ever while the window has the focus', async (t) => {
  const { page, send } = await openPrompter(t, { text: `${TEXT} ${TEXT} ${TEXT}` });
  await press(page, 'Space');
  await press(page, 'Space');
  const key = { code: 'PageDown', key: 'PageDown', number: 34 };
  await wait(200);
  await send('down', key);
  await wait(2600);
  const place = await stopped(page);
  assert.ok(place > 10 && place < 25, `${place} lines`);

  // That button now moves by single presses, until a key up arrives.
  await send('down', key);
  await stopped(page);
  await goneAbout(page, place + 3);
  // Some systems think that it is still down, and mark the next press as a repeat.
  await wait(2100);
  await send('down', { ...key, repeat: true });
  await stopped(page);
  await goneAbout(page, place + 6);

  await send('up', key);
  await wait(200);
  await send('down', key);
  await wait(1000);
  await send('up', key);
  assert.ok((await stopped(page)) > place + 11, 'held, it goes on again');
});

test('while the button repeats it is still held, however long', async (t) => {
  const { page, send } = await openPrompter(t, { text: `${TEXT} ${TEXT} ${TEXT}` });
  await press(page, 'Space');
  await press(page, 'Space');
  const key = { code: 'PageDown', key: 'PageDown', number: 34 };
  await wait(200);
  await send('down', key);
  for (let i = 0; i < 10; i += 1) {
    await wait(300);
    await send('down', { ...key, repeat: true });
  }
  const before = await linesGone(page);
  await wait(200);
  assert.ok((await linesGone(page)) > before + 1);
  await send('up', key);
  await stopped(page);
});

test('a held button that sends two keys goes on while the second one repeats', async (t) => {
  const { page, send } = await openPrompter(t, { text: `${TEXT} ${TEXT} ${TEXT}` });
  await press(page, 'Space');
  await press(page, 'Space');
  await wait(200);
  const keys = [{ code: 'PageDown', key: 'PageDown', number: 34 }, { code: 'AudioVolumeUp', key: 'AudioVolumeUp', number: 175 }];
  for (const key of keys) await send('down', key);
  for (let i = 0; i < 9; i += 1) {
    await wait(300);
    await send('down', { ...keys[1], repeat: true });
  }
  const place = await linesGone(page);
  await wait(200);
  assert.ok((await linesGone(page)) > place + 1);
  for (const key of keys) await send('up', key);
  await stopped(page);
});

test('a press that arrives already as a repeat does not play, and leaves the button working', async (t) => {
  const { page, send } = await openPrompter(t);
  const key = { code: 'Enter', key: 'Enter', number: 13 };
  await send('down', { ...key, repeat: true });
  assert.equal(await playing(page), false, 'it was pressed in another place');
  await send('up', key);
  await wait(200);
  await send('down', { ...key, repeat: true });
  assert.ok(await playing(page), 'after a key up it can only be another press');
});

test('a key that says nothing about itself does nothing', async (t) => {
  const { page, send, problems } = await openPrompter(t, { buttons: { toggle: '' } });
  await send('down', { key: 'Unidentified' });
  await send('up', { key: 'Unidentified' });
  assert.equal(await playing(page), false);
  assert.deepEqual(problems, []);
});

test('damaged data does not break the prompter', async (t) => {
  const { page } = await openPrompter(t);
  for (const damaged of ['{"toggle":7,"up":null,"chars":"x"}', '[1]', '"Enter"', '{', 'null']) {
    await page.evaluate((damaged) => localStorage.setItem('reverb.remote', damaged), damaged);
    await press(page, 'Enter');
    await isPlaying(page);
    await press(page, 'Enter');
    assert.equal(await playing(page), false, damaged);
  }
});

// ---- the way in and out ----

test('on the script page Space scrolls and Enter starts', async (t) => {
  const { page, id } = await openScript(t);
  await page.evaluate(async () => {
    const tall = document.createElement('div');
    tall.style.height = '3000px';
    document.querySelector('main').append(tall);
    // Until Chrome has drawn it there is nowhere to scroll, and a new browser takes a moment.
    for (let i = 0; i < 10; i += 1) await new Promise(requestAnimationFrame);
  });
  await press(page, 'Space');
  await until(page, () => scrollY > 100);
  await press(page, 'PageUp');
  await until(page, () => scrollY === 0);
  assert.equal(await hash(page), `#/script/${id}/screen`);
  await press(page, 'Enter');
  await until(page, () => document.querySelector('.prompter'));
});

test('a taught button starts from the script page, also if it is Space', async (t) => {
  const { page } = await openScript(t, { buttons: { toggle: 'Space' } });
  await press(page, 'Space');
  await until(page, () => document.querySelector('.prompter'));
});

test('a script without text does not start', async (t) => {
  const { page, id } = await openScript(t, { text: '  ' });
  await press(page, 'Enter');
  await wait(200);
  assert.equal(await hash(page), `#/script/${id}/screen`);
});

test('a double press does not start and exit at once', async (t) => {
  const { page, id } = await openScript(t);
  await go(page, `/script/${id}/screen/play`);
  await page.keyboard.press('Enter'); // without waiting for it to be drawn: the first time takes longer than that
  assert.equal(await playing(page), false, 'the second press is of the first screen');
  await wait(400);
  await press(page, 'Enter');
  await isPlaying(page);

  await press(page, 'Escape');
  await until(page, (id) => location.hash === `#/script/${id}/screen`, id);
  await press(page, 'Enter');
  await wait(300);
  assert.equal(await hash(page), `#/script/${id}/screen`, 'nor does it go in again on the way out');
  await wait(600);
  await press(page, 'Enter');
  await until(page, () => document.querySelector('.prompter'));
});

test('Space answers at once when a full screen opens, unless it is a taught button', async (t) => {
  const { page, id } = await openScript(t);
  const open = async () => {
    await go(page, `/script/${id}/screen/play`);
    await page.keyboard.press('Space');
  };
  await open();
  assert.ok(await playing(page));
  await press(page, 'Escape');
  await until(page, () => !document.querySelector('.prompter'));
  await setTaught(page, { toggle: 'Space' });
  await open();
  assert.equal(await playing(page), false);
});

test('a control reached with Tab keeps Enter and Space on pages with the menu', async (t) => {
  const { page } = await openScript(t, { buttons: { toggle: 'Enter' } });
  await page.evaluate(() => {
    window.pressed = 0;
    const button = document.createElement('button');
    button.id = 'one';
    button.textContent = 'One';
    button.onclick = () => (window.pressed += 1);
    document.querySelector('main').append(button);
  });
  while ((await page.evaluate(() => document.activeElement.id)) !== 'one') await press(page, 'Tab');
  await press(page, 'Enter');
  await press(page, 'Space');
  assert.equal(await page.evaluate(() => window.pressed), 2);
  assert.equal(await page.$('.prompter'), null);
  await page.click('#one');
  await press(page, 'Enter');
  await until(page, () => document.querySelector('.prompter'));
});

test('on a full screen a taught button wins, and an untaught Enter presses the control reached with Tab', async (t) => {
  const { page } = await openPrompter(t, { settings: { mirror: false } });
  const mirror = () => page.evaluate(async () => (await import('./js/settings.js')).getSettings().mirror);
  while (!(await page.evaluate(() => document.activeElement.matches('[aria-label=Mirror]')))) await press(page, 'Tab');
  await press(page, 'Enter');
  assert.equal(await mirror(), true);
  assert.equal(await playing(page), false);
  await setTaught(page, { toggle: 'Enter' });
  await press(page, 'Enter');
  assert.equal(await mirror(), true);
  assert.ok(await playing(page));
});

test('typing in a field is never taken by a button', async (t) => {
  const { page } = await openScript(t, { buttons: { toggle: 'KeyA', down: 'Enter' } });
  await page.evaluate(() => {
    const field = document.createElement('textarea');
    document.querySelector('main').append(field);
    field.focus();
  });
  await page.keyboard.type('a a');
  await press(page, 'Enter');
  assert.equal(await page.$eval('textarea', (field) => field.value), 'a a\n');
  assert.equal(await page.$('.prompter'), null);
});

test('combinations are left to the browser', async (t) => {
  const { page } = await openScript(t, { buttons: { toggle: 'KeyB' } });
  for (const modifier of ['Control', 'Alt', 'Meta']) {
    await page.keyboard.down(modifier);
    await press(page, 'KeyB');
    await page.keyboard.up(modifier);
  }
  await wait(200);
  assert.equal(await page.$('.prompter'), null);
});

test('under another sheet the buttons do nothing', async (t) => {
  const { page } = await openScript(t, { buttons: { toggle: 'KeyB' } });
  await page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    const { button } = await import('./js/ui/controls.js');
    window.pressed = 0;
    openSheet({ title: 'A sheet', body: button('One', { on: () => (window.pressed += 1) }) });
  });
  await press(page, 'KeyB');
  await press(page, 'Enter');
  assert.equal(await page.evaluate(() => window.pressed), 1, 'the sheet keeps its keys');
  await wait(200);
  assert.equal(await page.$('.prompter'), null);
});

// ---- another window: a frame stands in for the floating one ----

/** What the floating window will do: give its actions, and have its keys heard. Notes what it is asked. */
const openFloating = (page) =>
  page.evaluate(async () => {
    const { listenIn, setFloatingActions } = await import('./js/input/remote.js');
    const frame = document.createElement('iframe');
    document.querySelector('main').append(frame);
    const inside = frame.contentWindow;
    const button = inside.document.createElement('button');
    button.textContent = 'Inside';
    inside.document.body.append(button);
    window.asked = [];
    window.left = [];
    inside.addEventListener('keydown', ({ key }) => window.left.push(key));
    setFloatingActions({
      toggle: () => window.asked.push('toggle'),
      move: (direction, repeat) => window.asked.push(`move ${direction} ${repeat}`),
      stop: (now) => window.asked.push(`stop ${now}`),
    });
    window.stopListening = listenIn(inside);
    window.closeFloating = () => {
      window.stopListening();
      setFloatingActions(null);
    };
    inside.focus();
  });
const asked = (page) => page.evaluate(() => window.asked.splice(0));

test('the floating window hears its own keys, and the taught ones from the page', async (t) => {
  const { page, id } = await openScript(t, { buttons: { down: 'KeyB' } });
  await openFloating(page);
  await press(page, 'Enter');
  await press(page, 'PageDown');
  await press(page, 'KeyB');
  assert.deepEqual(await asked(page), ['toggle', 'move 1 false', 'stop false', 'move 1 false', 'stop false']);
  await press(page, 'ArrowUp');
  assert.deepEqual(await page.evaluate(() => window.left.splice(0)), ['ArrowUp'], 'the rest go on to its shortcuts');

  await page.evaluate(() => window.focus());
  await press(page, 'KeyB');
  await press(page, 'PageDown');
  assert.deepEqual(await asked(page), ['move 1 false', 'stop false'], 'the usual ones are for the page in front');
  await press(page, 'MediaPlayPause');
  assert.deepEqual(await asked(page), ['toggle'], 'the media key is not of any window');
  await press(page, 'Enter');
  await until(page, (id) => location.hash === `#/script/${id}/screen/play`, id);
  assert.deepEqual(await asked(page), []);
});

test('leaving the floating window stops what it was moving, and closing it frees its keys', async (t) => {
  const { page } = await openScript(t);
  await openFloating(page);
  await page.keyboard.down('PageDown');
  assert.deepEqual(await asked(page), ['move 1 false']);
  await page.evaluate(() => window.focus());
  assert.deepEqual(await asked(page), ['stop true']);
  await page.keyboard.up('PageDown');
  await wait(200);

  await page.evaluate(() => document.querySelector('iframe').contentWindow.focus());
  await page.keyboard.down('PageDown');
  await page.evaluate(() => window.closeFloating());
  assert.deepEqual(await asked(page), ['move 1 false', 'stop true']);
  await page.keyboard.up('PageDown');
  await press(page, 'Enter');
  assert.deepEqual(await asked(page), []);
});

// ---- the sheet ----

const openRemote = (page) =>
  page.evaluate(async () => {
    (await import('./js/ui/remote-sheet.js')).openRemoteSheet();
    await Promise.all(document.querySelector('[role=dialog]').getAnimations().map((animation) => animation.finished));
  });
const summary = (page) => page.evaluate(async () => (await import('./js/ui/remote-sheet.js')).remoteSummary());
const said = (page) => page.$eval('.remote .say', (line) => line.textContent);
const askedFor = (page, action) =>
  until(page, (action) => document.querySelector('.ask h3')?.textContent === action, action);
const clickOn = (page, name) =>
  page.evaluate((name) => {
    const buttons = [...document.querySelectorAll('[role=dialog] button, #toast button')];
    buttons.find((each) => (each.ariaDescription ?? each.ariaLabel ?? each.textContent) === name).click();
  }, name);

onBoth('teach three buttons, try them, change one, remove them with Undo', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/settings' });
  assert.equal(await summary(page), 'Not set up');
  await openRemote(page);
  for (const [action, key, name] of [
    ['Play / pause', 'Enter', 'Enter'],
    ['Up', 'ArrowUp', 'Up arrow'],
    ['Down', 'KeyB', 'B'],
  ]) {
    await askedFor(page, action);
    assert.equal(await said(page), 'Waiting for a button');
    await press(page, key);
    assert.equal(await said(page), `Got it: ${name}`);
  }
  await askedFor(page, 'Try it');
  assert.deepEqual(await taught(page), { toggle: 'Enter', up: 'ArrowUp', down: 'KeyB' });
  assert.equal(await summary(page), 'Play / pause: Enter, Up: Up arrow, Down: B');

  await press(page, 'KeyB');
  assert.equal(await said(page), 'B: Down');
  await stopped(page);
  await goneAbout(page, 3);
  await press(page, 'Enter');
  assert.equal(await said(page), 'Enter: Play / pause');
  const before = await linesGone(page);
  await wait(500);
  assert.ok((await linesGone(page)) > before, 'the text moves');
  await press(page, 'KeyZ');
  assert.equal(await said(page), 'Z has no action');

  await clickOn(page, 'Change Down, now B');
  await askedFor(page, 'Down');
  await press(page, 'KeyC');
  await askedFor(page, 'Try it');
  assert.equal(await summary(page), 'Play / pause: Enter, Up: Up arrow, Down: C');

  await clickOn(page, 'Remove');
  await until(page, () => !document.querySelector('[role=dialog]'));
  assert.equal(await summary(page), 'Not set up');
  await until(page, () => document.querySelector('#toast .message')?.textContent.startsWith('Remote removed'));
  await clickOn(page, 'Undo');
  assert.equal(await summary(page), 'Play / pause: Enter, Up: Up arrow, Down: C');
});

test('the sheet says what each button does in every place', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await openRemote(page);
  const does = () => page.$eval('.ask h3 + p', (text) => text.textContent);
  assert.equal(await does(), 'Starts and pauses. While you record, it stops and saves.');
  await clickOn(page, 'Skip');
  await askedFor(page, 'Up');
  assert.equal(await does(), 'Goes back a few lines. In your ear, 10 seconds.');
  await clickOn(page, 'Skip');
  await askedFor(page, 'Down');
  assert.equal(await does(), 'Goes forward a few lines. In your ear, 10 seconds.');
});

test('the buttons are remembered after reloading', async (t) => {
  const { page } = await openScript(t);
  await openRemote(page);
  await press(page, 'KeyB');
  await askedFor(page, 'Up');
  await page.reload();
  await until(page, () => document.querySelector('main h1') && !document.querySelector('[aria-busy=true]'));
  assert.equal(await summary(page), 'Play / pause: B');
  await press(page, 'KeyB');
  await until(page, () => document.querySelector('.prompter'));
});

test('the same button for two actions is refused by name', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await openRemote(page);
  await press(page, 'PageUp');
  await askedFor(page, 'Up');
  await press(page, 'PageUp');
  assert.equal(await said(page), 'Page Up is already used for Play / pause. Press a different button.');
  assert.deepEqual(await taught(page), { toggle: 'PageUp' });
  await press(page, 'PageDown');
  await askedFor(page, 'Down');
  assert.deepEqual(await taught(page), { toggle: 'PageUp', up: 'PageDown' });
});

test('doing them again, a button can go to an action that comes before its own', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await setTaught(page, { toggle: 'KeyA', up: 'KeyB', down: 'KeyC' });
  await openRemote(page);
  await clickOn(page, 'Redo');
  await askedFor(page, 'Play / pause');
  await press(page, 'KeyB');
  await askedFor(page, 'Up');
  await clickOn(page, 'Skip');
  await askedFor(page, 'Down');
  await press(page, 'KeyB');
  assert.match(await said(page), /^B is already used for Play/);
  await clickOn(page, 'Skip');
  await askedFor(page, 'Try it');
  assert.deepEqual(await taught(page), { toggle: 'KeyB', down: 'KeyC' });
});

test('says why a button can not be taught', async (t) => {
  const { page, send } = await startApp(t, { path: '#/settings' }).then(async (app) => {
    const cdp = await app.page.createCDPSession();
    return { ...app, send: (type, key) => cdp.send('Input.dispatchKeyEvent', { type, code: '', key: 'Unidentified', ...key }) };
  });
  await openRemote(page);
  await page.keyboard.down('Control');
  await press(page, 'KeyB');
  await page.keyboard.up('Control');
  assert.match(await said(page), /Ctrl, Alt or Cmd/);
  await send('rawKeyDown', { code: 'BrowserHome', key: 'BrowserHome' });
  assert.match(await said(page), /belongs to the browser/);
  await send('rawKeyDown', {});
  assert.match(await said(page), /can't tell which button it was/);
  assert.deepEqual(await taught(page), {});
  await press(page, 'Escape');
  await until(page, () => !document.querySelector('[role=dialog]'));
});

test('a press that sends two keys teaches the first, and only one step', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await openRemote(page);
  await Promise.all(['Enter', 'AudioVolumeUp'].map((key) => page.keyboard.press(key)));
  await askedFor(page, 'Up');
  assert.equal(await said(page), 'Waiting for a button');
  assert.deepEqual(await taught(page), { toggle: 'Enter' });
});

test('after 8 s without a key, the five tips appear', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await openRemote(page);
  assert.equal(await page.$eval('.tips', (tips) => tips.checkVisibility()), false);
  await page.waitForFunction(() => document.querySelector('.tips').checkVisibility(), { timeout: 10_000 });
  assert.equal((await page.$$('.tips li')).length, 5);
  assert.match(await page.$eval('.tips', (tips) => tips.textContent), /Nothing has arrived yet/);
});

test('the tips can be asked for, and Skip pressed with the keyboard is not taught', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await openRemote(page);
  await clickOn(page, 'Nothing happens?');
  assert.ok(await page.$eval('.tips', (tips) => tips.checkVisibility()));
  while ((await page.evaluate(() => document.activeElement.textContent)) !== 'Skip') await press(page, 'Tab');
  await press(page, 'Enter');
  await askedFor(page, 'Up');
  assert.deepEqual(await taught(page), {});
});

test('closing the sheet gives the keys back and stops everything', async (t) => {
  const { page } = await openScript(t, { buttons: { toggle: 'KeyB', down: 'KeyC' } });
  await openRemote(page);
  await page.keyboard.down('KeyC');
  await press(page, 'Escape');
  await page.keyboard.up('KeyC');
  await until(page, () => !document.querySelector('[role=dialog]') && !history.state.layer);
  await press(page, 'KeyB');
  await until(page, () => document.querySelector('.prompter'));
});

test('the optional buttons are taught one at a time, and F5 and volume bring a warning', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await setTaught(page, { toggle: 'F5', up: 'AudioVolumeUp' });
  await openRemote(page);
  const notes = () => page.$$eval('.remote .note:not(.say)', (all) => all.map((note) => note.textContent));
  assert.equal((await notes()).length, 2);
  await clickOn(page, 'More buttons');
  await clickOn(page, 'Add a button for Faster');
  await askedFor(page, 'Faster');
  await clickOn(page, 'Cancel');
  await askedFor(page, 'Try it');
  assert.equal((await page.$$('.remote li')).length, 6);
});

onBoth('the sheet has nothing to correct for whoever uses a screen reader', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/settings' });
  const check = async (what) => assert.deepEqual(await axeFaults(page), [], what);
  await openRemote(page);
  await clickOn(page, 'Nothing happens?');
  await check('asking, with the tips');
  await setTaught(page, { toggle: 'Enter', up: 'F5' });
  await clickOn(page, 'Close');
  await until(page, () => !document.querySelector('[role=dialog]') && !history.state.layer);
  await openRemote(page);
  await check('trying');
});

test('trying a remote that sends two keys, it says what the button does', async (t) => {
  const { page, send } = await startApp(t, { path: '#/settings' }).then(async (app) => {
    const cdp = await app.page.createCDPSession();
    return { ...app, send: (type, code, number) => cdp.send('Input.dispatchKeyEvent', { type, code, key: code, windowsVirtualKeyCode: number }) };
  });
  await setTaught(page, { toggle: 'Enter' });
  await openRemote(page);
  const enter = ['Enter', 13];
  const volume = ['AudioVolumeUp', 175];
  for (const order of [[enter, volume], [volume, enter]]) {
    await wait(300);
    // It is held, and it sends the whole press again and again.
    for (let i = 0; i < 5; i += 1) {
      for (const key of order) await send('rawKeyDown', ...key);
      for (const key of order) await send('keyUp', ...key);
      assert.equal(await said(page), 'Enter: Play / pause', order.join());
      await wait(60);
    }
  }
  await press(page, 'AudioVolumeUp');
  assert.equal(await said(page), 'Volume up has no action', 'on its own, it has none');
});

test('F5 does not reload with the sheet open', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await setTaught(page, { toggle: 'Enter' });
  await openRemote(page);
  await pressF5(page);
});

test('with the tips open, a button that can not be used changes them', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await openRemote(page);
  await clickOn(page, 'Nothing happens?');
  await page.keyboard.down('Control');
  await page.keyboard.press('KeyB');
  await page.keyboard.up('Control');
  assert.match(await page.$eval('.tips', (tips) => tips.textContent), /^Still not working\?/);
  assert.equal((await page.$$('.tips li')).length, 3);
});

test('Undo does not take away the buttons taught after removing the others', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await setTaught(page, { toggle: 'Enter', up: 'KeyA' });
  await openRemote(page);
  await clickOn(page, 'Remove');
  await until(page, () => !document.querySelector('[role=dialog]') && !history.state.layer);
  await openRemote(page);
  await press(page, 'KeyB');
  await askedFor(page, 'Up');
  await clickOn(page, 'Undo');
  await until(page, () => document.querySelector('#toast .message')?.textContent.startsWith('Your new buttons were kept'));
  assert.deepEqual(await taught(page), { toggle: 'KeyB' });
});

test('the open sheet follows the buttons that change somewhere else', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await setTaught(page, { toggle: 'Enter' });
  await openRemote(page);
  await clickOn(page, 'Remove');
  await until(page, () => !document.querySelector('[role=dialog]') && !history.state.layer);
  await openRemote(page);
  for (const action of ['Play / pause', 'Up', 'Down']) {
    await askedFor(page, action);
    await clickOn(page, 'Skip');
  }
  await askedFor(page, 'Try it');
  const shown = () => page.$$eval('.remote kbd', (all) => all.map((key) => key.textContent));
  assert.deepEqual(await shown(), []);
  await page.evaluate(() => document.querySelector('#toast .btn').focus());
  await clickOn(page, 'Undo');
  assert.deepEqual(await shown(), ['Enter']);
  assert.ok(await page.evaluate(() => document.activeElement.closest('[role=dialog]') !== null), 'the focus stays in it');

  await page.evaluate(() => {
    localStorage.setItem('reverb.remote', '{"toggle":"KeyQ"}'); // as another tab does
    dispatchEvent(new StorageEvent('storage', { key: 'reverb.remote' }));
  });
  assert.deepEqual(await shown(), ['Q']);
  await clickOn(page, 'Done');
  await until(page, () => !document.querySelector('[role=dialog]'));
  await setTaught(page, { toggle: 'KeyW' });
  assert.equal(await page.$('.remote'), null);
});

test('the part with the focus has a name', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await openRemote(page);
  const focused = () =>
    page.evaluate(() => {
      const { role, ariaLabelledByElements } = document.activeElement;
      return [role, ariaLabelledByElements?.map(({ textContent }) => textContent).join()];
    });
  assert.deepEqual(await focused(), ['group', 'Play / pause']);
  await setTaught(page, { toggle: 'Enter' });
  await clickOn(page, 'Close');
  await until(page, () => !document.querySelector('[role=dialog]') && !history.state.layer);
  await openRemote(page);
  assert.deepEqual(await focused(), ['group', 'Try it']);
});

test('says when the browser does not keep the buttons', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  const warning = () =>
    page.$$eval('.remote .note', (all) => all.some((note) => note.textContent.startsWith("Your changes aren't saved")));
  await openRemote(page);
  assert.equal(await warning(), false);
  await page.evaluate(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await press(page, 'KeyB');
  await askedFor(page, 'Up');
  assert.ok(await warning(), 'before the next one');
  for (const action of ['Up', 'Down']) {
    await askedFor(page, action);
    await clickOn(page, 'Skip');
  }
  await askedFor(page, 'Try it');
  assert.ok(await warning(), 'and at the end');
});
