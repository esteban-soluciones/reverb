// The floating window: opening it, what moves and what is heard in it, and that it never stays behind.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { axeFaults } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { call, callFailing, nextWindow, openTab, update } from './store-tools.js';

const numbered = (count, from = 0) => Array.from({ length: count }, (_, i) => `word${from + i}`).join(' ');
const TEXT = [numbered(150), numbered(150, 150), numbered(150, 300)].join('\n');

const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const setting = (page, name) =>
  page.evaluate(async (name) => (await import('./js/settings.js')).getSettings()[name], name);
const set = (page, name, value) =>
  page.evaluate(async (name, value) => (await import('./js/settings.js')).setSetting(name, value), name, value);
const teach = (page, map) => page.evaluate(async (map) => (await import('./js/settings.js')).setRemote(map), map);
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
/** By time and not by frame: a tab that nobody sees has none. */
const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000, polling: 50 }, ...args);

/** Both kinds of window. Without the one that stays above the others, the app opens an ordinary one. */
function withBoth(name, check) {
  test(`${name}, in the one above the others`, (t) => check(t, { ordinary: false }));
  test(`${name}, in an ordinary one`, (t) => check(t, { ordinary: true }));
}

/** Opens the page of the first script. `ids` are in the order of `scripts`. */
async function openScript(t, { ordinary = false, scripts = [{ title: 'Opening', text: TEXT }], ...rest } = {}) {
  const app = await startApp(t, { path: '#/library', scripts, ...rest });
  if (ordinary) await app.page.evaluate(() => delete window.documentPictureInPicture);
  const all = await call(app.page, 'allScripts');
  const ids = scripts.map(({ title }) => all.find((script) => script.title === title).id);
  await go(app.page, `/script/${ids[0]}/screen`);
  await until(app.page, () => document.querySelector('.startbar'));
  return { ...app, ids, id: ids[0] };
}

const pressFloat = (page) => page.click('[data-key=float]');
const floatLabel = (page) => page.$eval('[data-key=float]', (button) => button.textContent);

/** Presses the button of the page, and gives the window as one more page. */
async function openWindow(app) {
  const opened = nextWindow(app.browser);
  await pressFloat(app.page);
  const win = await opened;
  await win.setViewport(null); // its own size, not the one of the tests
  await until(win, () => innerHeight <= outerHeight && document.querySelector('.float .copy')?.style.transform);
  return win;
}

async function openFloating(t, options) {
  const app = await openScript(t, options);
  return { ...app, win: await openWindow(app) };
}

const closed = (win) => (win.isClosed() ? null : new Promise((resolve) => win.once('close', resolve)));
const inTime = (promise, what) =>
  Promise.race([promise, wait(5000).then(() => assert.fail(`it took too long: ${what}`))]);
const floatingScript = (page) => page.evaluate(async () => (await import('./js/floating.js')).floatingScript());

/** The button of the remote is of the page: no floating window takes it. */
async function startsWithTheRemote(page, id) {
  await teach(page, { toggle: 'KeyB' });
  await go(page, `/script/${id}/screen`);
  await page.keyboard.press('KeyB');
  await until(page, () => location.hash.endsWith('/play'));
}

/** How many px the text has gone up from its first line. */
const place = (win) =>
  win.evaluate(() => {
    const marker = parseFloat(getComputedStyle(document.querySelector('.turn')).getPropertyValue('--marker'));
    const copy = document.querySelector('.copy');
    const half = (parseFloat(getComputedStyle(copy).fontSize) * 1.4) / 2;
    return Math.round((marker - half - new DOMMatrix(getComputedStyle(copy).transform).m42) * 100) / 100;
  });
const lineHeight = (win) => win.$eval('.copy', (copy) => parseFloat(getComputedStyle(copy).fontSize) * 1.4);
const isWaiting = (win) => win.evaluate(() => document.querySelector('.veil') !== null);
const isPlaying = (win) => win.$eval('.console .play', (button) => button.getAttribute('aria-label') === 'Pause');
const textIn = (win) => win.$eval('.copy', (copy) => copy.textContent);

async function start(win) {
  await win.click('.veil');
  await until(win, () => document.querySelector('.console .play').getAttribute('aria-label') === 'Pause');
}

test('opens above everything at the chosen size, paused', async (t) => {
  const app = await openScript(t);
  const { page } = app;
  assert.equal(await floatLabel(page), 'Floating window');
  await pressFloat(page);
  await until(page, () => documentPictureInPicture.window?.document.querySelector('.veil'));
  const found = await page.evaluate(() => {
    const { innerWidth, innerHeight, document } = documentPictureInPicture.window;
    return [innerWidth, innerHeight, document.querySelector('.veil').textContent, document.documentElement.lang];
  });
  assert.deepEqual(found, [900, 230, 'Click to start', 'en']);
  assert.equal(await floatLabel(page), 'Close floating window');
  assert.match(await page.$eval('.startbar .note', (note) => note.textContent), /^Click the floating window/);

  const copy = () => page.evaluate(() => documentPictureInPicture.window.document.querySelector('.copy').style.transform);
  const before = await copy();
  await wait(400);
  assert.equal(await copy(), before);
  await pressFloat(page);
  await until(page, () => !documentPictureInPicture.window);
  assert.equal(await floatLabel(page), 'Floating window');
  assert.equal(await page.$eval('.startbar .note', (note) => note.checkVisibility()), false);
});

withBoth('keeps moving while another tab is in front', async (t, { ordinary }) => {
  const { page, browser, win } = await openFloating(t, { ordinary, settings: { speed: 50 } });
  await page.evaluate(() => {
    window.timers = [];
    const { setTimeout } = window;
    window.setTimeout = (work, time, ...rest) => {
      timers.push(time);
      return setTimeout(work, time, ...rest);
    };
  });
  await start(win);
  const other = await browser.newPage();
  await other.bringToFront();
  await until(page, () => document.hidden);
  const moved = await win.evaluate(async () => {
    const at = () => new DOMMatrix(getComputedStyle(document.querySelector('.copy')).transform).m42;
    const frame = () => new Promise(requestAnimationFrame);
    const [from, since] = [await frame().then(at), performance.now()];
    let now = since;
    while (now - since < 2000) {
      await frame();
      now = performance.now();
    }
    return { px: from - at(), seconds: (now - since) / 1000 };
  });
  assert.ok(await page.evaluate(() => document.hidden));
  const due = moved.seconds * 100;
  assert.ok(Math.abs(moved.px - due) < due * 0.15, `${moved.px} px, not ${due}`);
  await until(win, () => document.querySelector('.console.idle'));
  assert.deepEqual(await page.evaluate(() => timers), [], 'the clock is the one of the window too');
});

test('edits appear at once and the place is kept', async (t) => {
  const { page, id, win } = await openFloating(t);
  await start(win);
  await win.keyboard.press('Space');
  await win.evaluate(() => {
    document.querySelector('.stage .turn').dispatchEvent(new WheelEvent('wheel', { deltaY: 500, bubbles: true, cancelable: true }));
  });
  const before = await place(win);
  await go(page, `/script/${id}/edit`);
  await page.focus('#f-text');
  await page.evaluate(() => document.querySelector('#f-text').setSelectionRange(0, 0));
  await page.keyboard.type(`${numbered(40, 900)}\n`);
  await until(win, () => document.querySelector('.copy').textContent.startsWith('word900 '));
  await until(win, () => document.querySelectorAll('.copy p').length === 4);
  assert.equal(await win.evaluate(() => document.querySelector('.play').getAttribute('aria-label')), 'Play');
  const added = await win.evaluate(() => {
    const [first, second] = document.querySelectorAll('.copy p');
    return second.offsetTop - first.offsetTop;
  });
  assert.ok(Math.abs((await place(win)) - before - added) < 2, 'the same words are still being read');
});

test('its keys work inside it, and taught buttons also from the Reverb page', async (t) => {
  const { page, win, id } = await openFloating(t, { settings: { speed: 20, size: 40 } });
  await win.keyboard.press('Space');
  await until(win, () => !document.querySelector('.veil'));
  assert.ok(await isPlaying(win));
  await win.keyboard.press('ArrowUp');
  await win.keyboard.press('+');
  await win.keyboard.press('ArrowLeft');
  await win.keyboard.press('m');
  assert.deepEqual(
    [await setting(page, 'speed'), await setting(page, 'size'), await setting(page, 'width'), await setting(page, 'mirror')],
    [22, 44, 95, true],
  );
  await win.keyboard.press('r');
  await win.keyboard.press('Space');
  assert.equal(await isPlaying(win), false);

  // The usual keys are of the page when it is in front.
  const before = await place(win);
  await page.keyboard.press('PageDown');
  await wait(300);
  assert.equal(await place(win), before);
  await teach(page, { toggle: 'KeyB', down: 'KeyD' });
  await page.keyboard.press('KeyD');
  const line = await lineHeight(win);
  /** It gets there, and stays. */
  const isAt = async (lines) => {
    let gone;
    for (let still = 0, tries = 0; still < 3 && tries < 40; tries += 1) {
      await wait(100);
      gone = ((await place(win)) - before) / line;
      still = Math.abs(gone - lines) < 0.05 ? still + 1 : 0;
    }
    assert.ok(Math.abs(gone - lines) < 0.05, `${gone} lines, not ${lines}`);
  };
  await isAt(3);
  await wait(170);
  await win.keyboard.press('KeyD');
  await isAt(6);
  await win.keyboard.press('PageUp'); // without teaching, too
  await isAt(3);
  await wait(170);
  await page.keyboard.press('KeyB');
  await until(win, () => document.querySelector('.play').getAttribute('aria-label') === 'Pause');
  assert.equal(await page.evaluate(() => location.hash), `#/script/${id}/screen`);

  await win.keyboard.press('Escape').catch(() => {}); // it closes before the key comes up
  await inTime(closed(win), 'Esc closes it');
  assert.equal(await floatingScript(page), null);
  // Nothing is left to hear it, so the button is of the page again.
  await wait(170);
  await page.keyboard.press('KeyB');
  await until(page, () => location.hash.endsWith('/play'));
});

test('before it starts, the buttons that move the text do nothing', async (t) => {
  const { win } = await openFloating(t);
  await win.keyboard.press('PageDown');
  await wait(400);
  assert.equal(await place(win), 0);
  assert.ok(await isWaiting(win));
});

withBoth('opening it from another script changes its text, there is only one', async (t, { ordinary }) => {
  const scripts = [{ title: 'One', text: TEXT }, { title: 'Two', text: numbered(200, 1000) }];
  const { page, browser, ids, win } = await openFloating(t, { ordinary, scripts });
  await start(win);
  await until(win, () => new DOMMatrix(getComputedStyle(document.querySelector('.copy')).transform).m42 < -20);
  const windows = (await browser.pages()).length;
  await go(page, `/script/${ids[1]}/screen`);
  await until(page, () => document.querySelector('h1').textContent === 'Two');
  assert.equal(await floatLabel(page), 'Floating window');
  await pressFloat(page);
  await until(win, () => document.querySelector('.copy').textContent.startsWith('word1000 '));
  assert.equal((await browser.pages()).length, windows);
  assert.deepEqual([await place(win), await isWaiting(win), await win.title()], [0, true, 'Two · Reverb']);
  assert.equal(await floatLabel(page), 'Close floating window');
});

test('starting the full prompter pauses it', async (t) => {
  const { page, win, id } = await openFloating(t, { settings: { countdown: 3 } });
  await start(win);
  await go(page, `/script/${id}/screen/play`);
  await until(win, () => document.querySelector('.play').getAttribute('aria-label') === 'Play');
  const before = await place(win);
  await wait(300);
  assert.equal(await place(win), before);
});

test('with the full prompter open too, each window has its own keys', async (t) => {
  const { page, win, id } = await openFloating(t);
  await go(page, `/script/${id}/screen/play`);
  await until(page, () => document.querySelector('#full .countdown'));
  await page.keyboard.press('Space');
  const fullPlays = () => page.$eval('#full .play', (button) => button.getAttribute('aria-label') === 'Pause');
  assert.ok(await fullPlays());
  await wait(900); // a play / pause right after a full screen opens does not count
  for (const [key, plays] of [['Space', true], ['Enter', false], ['KeyB', true]]) {
    if (key === 'KeyB') await teach(page, { toggle: 'KeyB' });
    await wait(170);
    await win.keyboard.press(key);
    assert.deepEqual([await isPlaying(win), await fullPlays()], [plays, true], key);
  }
  await wait(170);
  await page.keyboard.press('KeyB');
  assert.deepEqual([await isPlaying(win), await fullPlays()], [true, false], 'and the page keeps its own');
});

/** Notes in `held` of the window how many times the screen is being kept on, without asking the browser. */
const watchTheScreen = (win) =>
  win.evaluate(() => {
    window.held = 0;
    navigator.wakeLock.request = async () => {
      const lock = new EventTarget();
      let released = false;
      lock.release = async () => {
        if (released) return;
        released = true;
        window.held -= 1;
        lock.dispatchEvent(new Event('release'));
      };
      window.held += 1;
      return lock;
    };
  });

withBoth('the screen stays on while its text moves, with another tab in front', async (t, { ordinary }) => {
  const scripts = [{ title: 'Short', text: numbered(40) }];
  const { page, browser, win } = await openFloating(t, { ordinary, scripts, settings: { speed: 20 } });
  await watchTheScreen(win);
  await page.evaluate(() => {
    navigator.wakeLock.request = () => Promise.reject(new Error('the page is not the one to ask'));
  });
  const held = (count) => until(win, (count) => window.held === count, count);
  const other = await browser.newPage();
  await other.bringToFront();
  await until(page, () => document.hidden);
  assert.equal(await win.evaluate(() => window.held), 0);
  await start(win);
  await held(1);
  await win.keyboard.press('Space');
  await held(0);
  await win.keyboard.press('Space');
  await held(1);
  await set(page, 'speed', 100);
  await until(win, () => document.querySelector('.play').getAttribute('aria-label') === 'Play');
  await held(0);
  await win.keyboard.press('Space');
  await held(1);
  await win.evaluate(() => {
    // Read as it closes, when there is nobody left to ask.
    const close = window.close.bind(window);
    window.close = () => {
      localStorage.setItem('heldAtTheEnd', window.held);
      close();
    };
  });
  await page.evaluate(async () => (await import('./js/floating.js')).closeFloating());
  assert.equal(await page.evaluate(() => localStorage.getItem('heldAtTheEnd')), '0');
});

test('says when it gets to the end, each time', async (t) => {
  const { win } = await openFloating(t, { scripts: [{ title: 'Short', text: 'Bye' }], settings: { speed: 100 } });
  const said = () => win.$eval('[role=status]', (status) => status.textContent);
  assert.equal(await said(), '');
  await start(win);
  await until(win, () => document.querySelector('[role=status]').textContent === "That's the end of the script");
  await win.keyboard.press('Space');
  await until(win, () => document.querySelector('[role=status]').textContent === '');
  await until(win, () => document.querySelector('[role=status]').textContent === "That's the end of the script");
});

withBoth('closing it with the browser\'s own button updates ours', async (t, { ordinary }) => {
  const app = await openFloating(t, { ordinary });
  await app.win.close();
  await until(app.page, () => document.querySelector('[data-key=float]').textContent === 'Floating window');
  assert.equal(await floatingScript(app.page), null);
  const again = await openWindow(app);
  assert.ok(await isWaiting(again));
});

test('without that kind of window it opens a normal one', async (t) => {
  const { win } = await openFloating(t, { ordinary: true });
  const size = await win.evaluate(() => [innerWidth, innerHeight]);
  assert.ok(Math.abs(size[0] - 900) <= 2 && Math.abs(size[1] - 230) <= 2, String(size));
  assert.equal(await win.title(), 'Opening · Reverb');
  await start(win);
});

test('if the browser has that kind and refuses it, it opens a normal one', async (t) => {
  const app = await openScript(t);
  await app.page.evaluate(() => {
    documentPictureInPicture.requestWindow = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
  });
  await start(await openWindow(app));
});

test('if the browser blocks it, it says what to allow', async (t) => {
  const { page } = await openScript(t, { ordinary: true });
  await page.evaluate(() => {
    window.realOpen = window.open;
    window.open = () => null;
  });
  await pressFloat(page);
  const note = () => page.$eval('.startbar .note', (each) => each.innerText.trim());
  await until(page, () => document.querySelector('.startbar .note').textContent !== '');
  assert.equal(await note(), 'The browser blocked the window. Allow pop-ups for this page and try again.');
  assert.equal(await page.$eval('#live', (live) => live.textContent), await note());
  assert.equal(await floatLabel(page), 'Floating window');
  await page.evaluate(() => (window.open = window.realOpen));
  await pressFloat(page);
  await until(page, () => document.querySelector('.startbar .note').textContent.startsWith('Click the floating'));
});

withBoth('it closes when Reverb reloads', async (t, { ordinary }) => {
  const { page, win } = await openFloating(t, { ordinary });
  await start(win);
  const closing = closed(win);
  await page.reload();
  await inTime(closing, 'the window closes');
});

test('an ordinary window that is loaded again closes: it would be blank', async (t) => {
  const { page, win } = await openFloating(t, { ordinary: true });
  const closing = closed(win);
  await win.evaluate(() => void setTimeout(() => location.reload()));
  await inTime(closing, 'the window closes');
  await until(page, () => document.querySelector('[data-key=float]').textContent === 'Floating window');
});

test('deleting its script closes it, also while it can be undone', async (t) => {
  const { page, win, id } = await openFloating(t);
  await start(win);
  await go(page, '/library');
  const closing = closed(win);
  await page.evaluate(async (id) => void (await import('./js/undo.js')).deleteScript(id), id);
  await inTime(closing, 'the window closes');
  assert.ok(await page.$('.toast .btn'), 'Undo is still there');
  assert.equal(await floatingScript(page), null);
});

withBoth('another tab changes its script and then deletes it, with Reverb out of sight', async (t, { ordinary }) => {
  const app = await openFloating(t, { ordinary });
  const { page, win, id } = app;
  await start(win);
  const other = await openTab(app, '#/library');
  await until(page, () => document.hidden);
  await update(other, id, { text: 'Changed far away' });
  await until(win, () => document.querySelector('.copy').textContent === 'Changed far away');
  const closing = closed(win);
  await other.evaluate(async (id) => void (await import('./js/undo.js')).deleteScript(id), id);
  await inTime(closing, 'the window closes');
});

test('it goes on with what was written here when that ends in a copy', async (t) => {
  const { page, win, id } = await openFloating(t);
  await callFailing(page, 'updateScript', id, { text: 'Written here' });
  await page.evaluate(
    (id) =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          const tx = db.transaction('scripts', 'readwrite');
          const rows = tx.objectStore('scripts');
          rows.get(id).onsuccess = ({ target: { result } }) => rows.put({ ...result, text: 'Newer, from elsewhere' });
          tx.oncomplete = () => resolve(db.close());
        };
      }),
    id,
  );
  await call(page, 'retry');
  const copy = await floatingScript(page);
  assert.notEqual(copy, id);
  assert.equal((await call(page, 'getScript', copy)).text, 'Written here');
  assert.equal(await textIn(win), 'Written here');
  await update(page, copy, { text: 'Written here, and more' });
  await until(win, () => document.querySelector('.copy').textContent === 'Written here, and more');
});

test('it speaks the language of the app, and changing it keeps the place', async (t) => {
  const { page, win } = await openFloating(t);
  await set(page, 'lang', 'es');
  assert.deepEqual(
    await win.evaluate(() => [document.documentElement.lang, document.querySelector('.veil').textContent]),
    ['es', 'Haz clic para empezar'],
  );
  await win.click('.veil');
  await until(win, () => new DOMMatrix(getComputedStyle(document.querySelector('.copy')).transform).m42 < -20);
  await win.keyboard.press('Space');
  const before = await place(win);
  await set(page, 'lang', 'en');
  const names = await win.$$eval('.console', (all) => all.map((each) => each.querySelector('.play').getAttribute('aria-label')));
  assert.deepEqual(names, ['Play']);
  assert.equal(await place(win), before);
  await win.click('.console .play');
  assert.ok(await isPlaying(win));
});

test('its controls hide while it moves, and come back with the mouse or a key', async (t) => {
  const { win } = await openFloating(t);
  await start(win);
  const idle = () => until(win, () => document.querySelector('.console.idle'));
  await idle();
  await win.mouse.move(300, 60);
  await until(win, () => !document.querySelector('.console.idle'));
  await idle();
  await win.keyboard.press('ArrowUp');
  await until(win, () => !document.querySelector('.console.idle'));
});

test('at the end, Space begins again', async (t) => {
  const { win } = await openFloating(t, { scripts: [{ title: 'Short', text: 'Bye' }], settings: { speed: 100 } });
  await start(win);
  await until(win, () => document.querySelector('.play').getAttribute('aria-label') === 'Play');
  const end = await place(win);
  assert.ok(end > 0);
  await win.keyboard.press('Space');
  await until(win, () => document.querySelector('.play').getAttribute('aria-label') === 'Pause');
  assert.ok((await place(win)) < end);
});

/** The fonts and the style sheets of the app, answered as `how` says from the moment it is given. */
function routesOf(control) {
  const names = ['css/base.css', 'css/prompter.css', 'fonts/manrope-latin-variable.woff2', 'fonts/oswald-latin-variable.woff2'];
  const answer = (name) => async (request, response) => {
    if (control.how) return control.how(request, response, name);
    response.setHeader('content-type', name.endsWith('.css') ? 'text/css' : 'font/woff2').end(await readFile(`web/${name}`));
  };
  return Object.fromEntries(names.map((name) => [`GET /reverb/${name}`, answer(name)]));
}

withBoth('without a network it opens the same, with the fonts of the system', async (t, { ordinary }) => {
  const control = {};
  const app = await openScript(t, { ordinary, routes: routesOf(control) });
  const refused = [];
  control.how = (request, response, name) => {
    refused.push(name);
    response.destroy();
  };
  const win = await openWindow(app);
  const looks = await win.evaluate(() => {
    const of = (selector) => getComputedStyle(document.querySelector(selector));
    const { height } = document.querySelector('.stage').getBoundingClientRect();
    return [of('.float').position, of('.copy').color, of('.veil strong').color, Math.abs(height - innerHeight) < 1];
  });
  assert.deepEqual(looks, ['fixed', 'rgb(255, 255, 255)', 'rgb(241, 246, 255)', true]);
  await start(win);
  await until(win, () => new DOMMatrix(getComputedStyle(document.querySelector('.copy')).transform).m42 < 0);
  await wait(300);
  assert.deepEqual(refused.filter((name) => name.endsWith('.css')), [], 'the page had the styles already');
  // The browser itself writes down each font that did not come.
  for (const problem of app.problems) assert.match(problem, /Failed to load resource.*woff2/);
  app.problems.length = 0;
});

test('a file dropped on it does not take its place', async (t) => {
  const { win } = await openFloating(t);
  const session = await win.createCDPSession();
  await win.evaluate(() => {
    window.left = [];
    for (const type of ['dragover', 'drop']) {
      addEventListener(type, (event) => event.defaultPrevented || left.push(type));
    }
  });
  const data = { items: [], files: [resolve('package.json')], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await session.send('Input.dispatchDragEvent', { type, x: 100, y: 100, data });
  }
  assert.deepEqual(await win.evaluate(() => left), []);
  assert.equal(await isWaiting(win), true);
});

test('its fonts are brought by the page, and it is measured again with them', async (t) => {
  const control = {};
  const app = await openScript(t, { scripts: [{ title: 'Short', text: numbered(20) }], settings: { speed: 100 }, routes: routesOf(control) });
  const asked = [];
  let letGo;
  const held = new Promise((resolve) => (letGo = resolve));
  control.how = async (request, response, name) => {
    asked.push(request.headers['sec-fetch-dest']);
    await held;
    response.setHeader('content-type', 'font/woff2').end(await readFile(`web/${name}`));
  };
  const win = await openWindow(app);
  assert.equal(await win.evaluate(() => document.fonts.size), 0);
  const width = () => win.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('.copy p'));
    return range.getClientRects()[0].width;
  });
  const before = await width();
  letGo();
  await until(win, () => document.fonts.size === 2 && [...document.fonts].every(({ status }) => status === 'loaded'));
  assert.deepEqual(asked, ['empty', 'empty'], 'the window asks for nothing');
  assert.notEqual(await width(), before);
  await start(win);
  await until(win, () => document.querySelector('.play').getAttribute('aria-label') === 'Play');
  const height = await win.$eval('.copy', (copy) => copy.offsetHeight);
  assert.ok(Math.abs((await place(win)) - height) < 1, 'it goes to the end of the text as it is now');
});

test('closed before its fonts arrive, nothing is left of it', async (t) => {
  const control = {};
  const app = await openScript(t, { routes: routesOf(control) });
  const { page, id } = app;
  let letGo;
  const held = new Promise((resolve) => (letGo = resolve));
  control.how = async (request, response, name) => {
    await held;
    response.setHeader('content-type', 'font/woff2').end(await readFile(`web/${name}`));
  };
  await openWindow(app);
  await pressFloat(page);
  letGo();
  await until(page, () => !documentPictureInPicture.window);
  await wait(200);
  assert.equal(await floatingScript(page), null);
  await startsWithTheRemote(page, id);
});

test('deleted while the window opens, nothing is left of it', async (t) => {
  const scripts = [{ title: 'One', text: TEXT }, { title: 'Two', text: TEXT }];
  const { page, id, ids } = await openScript(t, { scripts });
  await page.evaluate(async (id) => {
    const { openFloating } = await import('./js/floating.js');
    const { markDeleted } = await import('./js/store.js');
    const opening = openFloating(id);
    await markDeleted([id], 'this-tab');
    await opening;
  }, id);
  await until(page, () => !documentPictureInPicture.window);
  assert.equal(await floatingScript(page), null);
  await startsWithTheRemote(page, ids[1]);
});

for (const [width, height] of [[900, 230], [240, 100], [300, 400], [400, 260], [700, 400]]) {
  test(`at ${width} by ${height} everything in it is in sight and big enough to press`, async (t) => {
    const { win } = await openFloating(t, { settings: { lang: 'es', floatWidth: width, floatHeight: height } });
    await win.click('.veil');
    await win.keyboard.press('Space');
    const found = await win.evaluate(() => {
      const buttons = [...document.querySelectorAll('.console button')].filter((each) => each.checkVisibility());
      const boxes = buttons.map((each) => each.getBoundingClientRect());
      return {
        size: [innerWidth, innerHeight],
        count: buttons.length,
        small: boxes.filter((box) => box.width < 44 || box.height < 44).length,
        out: boxes.filter((box) => box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight).length,
        scrolls: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight,
        marker: document.querySelector('.marker').checkVisibility(),
      };
    });
    const count = width === 240 ? 3 : width === 300 ? 5 : 7;
    assert.deepEqual(found, { size: [width, height], count, small: 0, out: 0, scrolls: false, marker: height >= 340 });
  });
}

test('the line being read is whole, however big the text is', async (t) => {
  const { win } = await openFloating(t, { settings: { size: 140, floatWidth: 900, floatHeight: 230 } });
  await until(win, () => document.querySelector('.stage').clientHeight === 230);
  await wait(100); // it is measured after it gets its size
  const top = await win.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('.copy p'));
    const [{ top, bottom }] = range.getClientRects();
    return (top + bottom) / 2 - (140 * 1.4) / 2;
  });
  assert.ok(top >= -1, `${top} px`);
});

test('nothing in it is out of reach for a screen reader or hard to read', async (t) => {
  const { win } = await openFloating(t, { settings: { lang: 'es' } });
  assert.deepEqual(await axeFaults(win), [], 'waiting');
  await win.click('.veil');
  await win.keyboard.press('Space');
  assert.equal(await isPlaying(win), false);
  assert.deepEqual(await axeFaults(win), [], 'paused');
});

test('its size is chosen on the page of the script', async (t) => {
  const app = await openScript(t);
  const { page } = app;
  const type = async (key, value) => {
    await page.click(`[data-key=${key}]`, { count: 3 });
    await page.keyboard.type(value);
    await page.keyboard.press('Enter');
    return page.$eval(`[data-key=${key}]`, (field) => field.value);
  };
  assert.equal(await type('floatWidth', '640'), '640');
  assert.equal(await type('floatHeight', '20'), '100');
  await page.click('[data-key=floatHeight]', { count: 3 });
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Tab');
  assert.equal(await page.$eval('[data-key=floatHeight]', (field) => field.value), '100', 'without a number, as it was');
  const win = await openWindow(app);
  assert.deepEqual(await win.evaluate(() => [innerWidth, innerHeight]), [640, 100]);
  await set(page, 'floatWidth', 900);
  assert.equal(await page.$eval('[data-key=floatWidth]', (field) => field.value), '900');
});

test('it is not offered on a phone', async (t) => {
  const { page } = await openScript(t, { size: PHONE });
  const seen = () =>
    page.$$eval('[data-key=float], .float-size', (all) => all.map((each) => each.checkVisibility()));
  assert.deepEqual(await seen(), [false, false]);
  assert.equal(await page.evaluate(async () => (await import('./js/floating.js')).canFloat()), false);
});

test('nor on a tablet as big as a computer', async (t) => {
  const { page } = await openScript(t, { size: { width: 1366, height: 1024, isMobile: true, hasTouch: true } });
  assert.equal(await page.$eval('[data-key=float]', (button) => button.checkVisibility()), false);
});

test('a script that was emptied still has the button to close its window', async (t) => {
  const { page, win, id } = await openFloating(t);
  await update(page, id, { text: '' });
  await until(page, () => document.querySelector('main').textContent.includes('Add text'));
  assert.equal(await floatLabel(page), 'Close floating window');
  await pressFloat(page);
  await inTime(closed(win), 'the window closes');
  await until(page, () => !document.querySelector('[data-key=float]').checkVisibility());
});

test('in your ear it still says its keys, and how to close it while it is open', async (t) => {
  const { page, win, id } = await openFloating(t);
  const note = () => page.$eval('.startbar .note', (note) => note.textContent);
  await page.click('[data-key=tab-ear]');
  await until(page, (id) => location.hash === `#/script/${id}/ear`, id);
  assert.equal(await page.$eval('[data-key=float]', (button) => button.checkVisibility()), true);
  assert.equal(await floatLabel(page), 'Close floating window');
  assert.match(await note(), /^Click the floating window/);
  await pressFloat(page);
  await inTime(closed(win), 'the window closes');
  await until(page, () => !document.querySelector('[data-key=float]').checkVisibility());
  assert.equal(await note(), '');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'start', 'the button that had the focus is gone');
});

test('making the window of Reverb small leaves the button to close it, and big again the one to open it', async (t) => {
  const app = await openScript(t);
  const { page } = app;
  const visible = () => page.$eval('[data-key=float]', (button) => button.checkVisibility());
  const win = await openWindow(app);
  await page.setViewport({ width: 500, height: 700 });
  await until(page, () => !document.querySelector('.float-size').checkVisibility());
  assert.ok(await visible());
  await pressFloat(page);
  await inTime(closed(win), 'the window closes');
  await until(page, () => !document.querySelector('[data-key=float]').checkVisibility());
  await page.setViewport(COMPUTER);
  await until(page, () => document.querySelector('[data-key=float]').checkVisibility());
});
