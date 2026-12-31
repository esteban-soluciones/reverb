// The library: the list, what is recorded, its search, filter and order, the options of a script, and deleting with
// Undo in one tab, in several, and when something fails.

import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { saveRecording } from './audio-tools.js';
import { cutOff, smallControls } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { allStored, call, contents, failWrites, inDatabase, openTab, ready, stored } from './store-tools.js';

const DAY = 24 * 60 * 60 * 1000;
const SPEED_UP = 10;
const NOW = Date.now();
const SCRIPTS = [
  { title: 'Luces', text: 'Hoy hablo de la cámara y de las luces', lang: 'es', created: 1, opened: 2, edited: NOW },
  { title: 'Cámara nueva', text: 'uno '.repeat(180), lang: 'es', created: 3, opened: 4, edited: NOW - DAY },
  { title: '', text: '', lang: 'en', created: 5, opened: 6, edited: NOW - 3 * DAY },
];
const NAMES = ['Luces', 'Cámara nueva', 'Untitled'];

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const openLibrary = (t, options = {}) => startApp(t, { scripts: SCRIPTS, path: '#/library', ...options });

/** The library with its timers running several times faster: the 10 s of Undo are 1 s. */
async function openQuick(t, options) {
  const app = await openLibrary(t, options);
  await app.page.evaluateOnNewDocument((speedUp) => {
    const { setTimeout: wait } = window;
    const now = performance.now.bind(performance);
    window.setTimeout = (work, time, ...rest) => wait(work, time / speedUp, ...rest);
    performance.now = () => now() * speedUp;
  }, SPEED_UP);
  await app.page.reload();
  await ready(app.page);
  return app;
}

const waitFor = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);
const names = (page) => page.$$eval('.rows .main a', (all) => all.map((el) => el.textContent));
const waitForNames = (page, ...expected) =>
  waitFor(
    page,
    (expected) => JSON.stringify([...document.querySelectorAll('.rows .main a')].map((el) => el.textContent)) === expected,
    JSON.stringify(expected),
  );
const waitForMessage = (page, text) =>
  waitFor(page, (text) => document.querySelector('#toast .toast:not(.off) .message')?.textContent === text, text);
const waitForAddress = (page, hash) => waitFor(page, (hash) => location.hash === hash, hash);
const waitForHeading = (page, text) => waitFor(page, (text) => document.querySelector('main h1')?.textContent === text, text);
const countLine = (page) => page.$eval('.tools .count', (el) => el.textContent);
const visibleText = (page, selector) => page.$$eval(selector, (all) => all.map((el) => el.innerText.trim()));
const focused = (page) => page.evaluate(() => document.activeElement.textContent || document.activeElement.ariaLabel);
const idOf = async (page, title) => (await allStored(page)).find((script) => script.title === title).id;
const lockNames = (page) =>
  page.evaluate(async () => (await navigator.locks.query()).held.map(({ name }) => name).filter((name) => name.startsWith('reverb-undo-')));

async function clickText(page, selector, text) {
  const handle = await waitFor(
    page,
    (selector, text) => [...document.querySelectorAll(selector)].find((el) => el.textContent.trim() === text && el.checkVisibility()),
    selector,
    text,
  );
  await handle.click();
}

async function openMenu(page, title) {
  await page.click(`[aria-label="More options for ${title}"]`);
  await page.waitForSelector('.menu-item');
  await waitFor(page, () => document.querySelector('.sheet').getAnimations().length === 0);
}

async function choose(page, title, option) {
  await openMenu(page, title);
  await clickText(page, '.menu-item', option);
}

/** For a test that needs the lock: the app does not get tired of waiting for it, however busy the computer is. */
const waitForLocks = (page) =>
  page.evaluate(() => {
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => (time === 1000 ? 0 : wait(work, time, ...rest));
  });

/** Deletes it and waits until the database knows. */
async function remove(page, title) {
  await choose(page, title, 'Delete script');
  await waitFor(page, (title) => ![...document.querySelectorAll('.rows .main a')].some((el) => el.textContent === title), title);
}
const undo = (page) => clickText(page, '.toast:not(.off) .btn', 'Undo');

async function waitForStored(page, id, field, check) {
  const deadline = Date.now() + 5000;
  let script;
  do {
    script = await inDatabase(page, 'get', id);
    if (check(script?.[field], script)) return script;
    await new Promise((resolve) => setTimeout(resolve, 30));
  } while (Date.now() < deadline);
  assert.fail(`${field} is ${JSON.stringify(script?.[field])}`);
}
const waitForMark = (page, id) => waitForStored(page, id, 'deletedBy', Boolean);
const waitUntilGone = (page, id) => waitForStored(page, id, 'id', (_, script) => script === null);

// ---- the list ----

test('each script has its status, its date and its options, on a phone', async (t) => {
  const { page } = await openLibrary(t, { size: PHONE });
  assert.deepEqual(await names(page), NAMES);
  assert.equal(await countLine(page), '3 scripts');
  assert.deepEqual(await visibleText(page, '.rows .status'), [
    'Not recorded · about 0:04',
    'Not recorded · about 1:15',
    'No text or recording yet',
  ]);
  assert.deepEqual(await visibleText(page, '.rows .edited'), ['Edited today', 'Edited yesterday', 'Edited 3 days ago']);
  assert.deepEqual(await page.$$eval('.rows .main a', (all) => all.map((el) => el.getAttribute('lang'))), ['es', 'es', null], '"Untitled" is in the language of the app');
  assert.equal(await page.$eval('.cols', (el) => el.checkVisibility()), false);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('main .btn')].some((el) => el.checkVisibility())), false);
  const small = await page.$$eval('main button, main input, main select, .rows li', (all) =>
    all.filter((el) => el.checkVisibility() && el.getBoundingClientRect().height < 44).length);
  assert.equal(small, 0);
});

test('on a computer the rows are aligned under the names of the columns, and New script is at hand', async (t) => {
  const { page } = await openLibrary(t);
  assert.deepEqual(await visibleText(page, '.cols span'), ['Title', 'Status', 'Edited']);
  assert.deepEqual(await visibleText(page, '.rows .edited'), ['today', 'yesterday', '3 days ago']);
  const lefts = (selector) => page.$$eval(selector, (all) => all.map((el) => Math.round(el.getBoundingClientRect().left)));
  const [, status, edited] = await lefts('.cols span');
  assert.deepEqual(await lefts('.rows .status'), [status, status, status]);
  assert.deepEqual(await lefts('.rows .edited'), [edited, edited, edited]);
  await clickText(page, 'main .btn', 'New script');
  await waitForAddress(page, '#/new');
});

test('a row opens its script, wherever it is pressed', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  const { x, y } = await (await page.$('.rows .status')).boundingBox();
  await page.mouse.click(x + 5, y + 5);
  await waitForAddress(page, `#/script/${id}/screen`);
});

test('without scripts it invites to create one, and shows nothing to search', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  assert.equal(await page.$eval('.empty h2', (el) => el.textContent), 'Your scripts will be here');
  assert.equal(await page.$('.tools'), null);
  await call(page, 'createScript', { title: 'Uno' });
  await waitForNames(page, 'Uno');
  await remove(page, 'Uno');
  await waitFor(page, () => document.querySelector('.empty'));
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
  await clickText(page, 'main .btn', 'New script');
  await waitForAddress(page, '#/new');
});

// ---- search and order ----

test('it searches as you type, in titles and texts, without minding accents', async (t) => {
  const { page } = await openLibrary(t);
  await page.type('[type=search]', 'CAMARA');
  assert.deepEqual(await names(page), ['Cámara nueva', 'Luces']);
  assert.equal(await countLine(page), '2 results');
  assert.equal(await page.$eval('.tools .count', (el) => el.ariaLive), 'polite');
  await page.click('[aria-label="Clear search"]');
  assert.deepEqual(await names(page), NAMES);
  assert.equal(await page.evaluate(() => document.activeElement.type), 'search');
  assert.equal(await page.$eval('[aria-label="Clear search"]', (el) => el.checkVisibility()), false);
});

test('search text and order are kept while the app is open', async (t) => {
  const { page } = await openLibrary(t);
  await page.select('#sort', 'length');
  assert.deepEqual(await names(page), ['Untitled', 'Luces', 'Cámara nueva']);
  await page.type('[type=search]', 'camara');
  await page.click('nav [data-key="nav-settings"]');
  await waitForHeading(page, 'Settings');
  await page.click('nav [data-key="nav-library"]');
  await waitForHeading(page, 'Library');
  await page.click('nav [data-key="lang-es"]');
  await waitForHeading(page, 'Biblioteca');
  assert.equal(await page.$eval('[type=search]', (el) => el.value), 'camara');
  assert.equal(await page.$eval('#sort', (el) => el.value), 'length');
  assert.deepEqual(await names(page), ['Cámara nueva', 'Luces']);
  await page.reload();
  await ready(page);
  assert.equal(await page.$eval('[type=search]', (el) => el.value), '');
});

onBoth('Back returns to the same row of a long search', async (t, size) => {
  const scripts = Array.from({ length: 80 }, (_, i) => ({ title: `Guion ${i}${' largo'.repeat((i % 3) * 8)}`, edited: NOW - i }));
  const { page } = await openLibrary(t, { size, scripts });
  await page.type('[type=search]', 'guion');
  // By hand on a phone, where each row is seen on the way; with one jump of the scroll bar on a computer.
  for (let y = size === PHONE ? 300 : 3000; y <= 3000; y += 300) {
    await page.evaluate((y) => {
      scrollTo(0, y);
      return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, y);
  }
  const at = [size.width / 2, 300];
  const topRow = () => page.evaluate((at) => document.elementFromPoint(...at).closest('li').querySelector('a').textContent, at);
  const before = await topRow();
  await page.mouse.click(...at);
  await waitForHeading(page, before);
  await page.goBack();
  await waitForHeading(page, 'Library');
  assert.equal(await topRow(), before);
});

test('no match offers to show all', async (t) => {
  const { page } = await openLibrary(t);
  await page.type('[type=search]', ' <b>x ');
  assert.equal(await page.$eval('.empty h2', (el) => el.textContent), 'Nothing matches “<b>x”');
  assert.equal(await countLine(page), '0 results');
  await clickText(page, 'main .btn', 'Show all scripts');
  assert.deepEqual(await names(page), NAMES);
  assert.equal(await page.$eval('[type=search]', (el) => el.value), '');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
});

test('what another tab changes shows up without touching what is being typed', async (t) => {
  const { page } = await openLibrary(t);
  await page.type('[type=search]', 'ca');
  await call(page, 'createScript', { title: 'Cafe' });
  await waitForNames(page, 'Cafe', 'Cámara nueva', 'Luces');
  await page.keyboard.type('fe');
  assert.deepEqual(await names(page), ['Cafe']);
});

/** Puts the mouse on something and presses, without letting go. */
async function hold(page, selector) {
  const { x, y } = await (await page.$(selector)).clickablePoint();
  await page.mouse.move(x, y);
  await page.mouse.down();
}
const pause = (time) => new Promise((resolve) => setTimeout(resolve, time));

test('a press works also if another tab changes the scripts during it', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  await hold(page, `[data-key="more-${id}"]`);
  await call(page, 'createScript', { title: 'Otro', edited: NOW + 1 });
  await pause(50);
  assert.deepEqual(await names(page), NAMES, 'it waits for the press to end');
  await page.mouse.up();
  await page.waitForSelector('.menu-item');
  assert.equal(await page.$eval('.sheet', (el) => el.ariaLabel), 'More options for Luces');
  await waitForNames(page, 'Otro', ...NAMES);
  await page.keyboard.press('Escape');
  await waitFor(page, () => !document.querySelector('.sheet'));

  await hold(page, `[data-key="script-${id}"]`);
  await call(page, 'createScript', { title: 'Otro más', edited: NOW + 2 });
  await pause(50);
  await page.mouse.up();
  await waitForAddress(page, `#/script/${id}/screen`);
});

test('the rows stay as they are while nothing in them changes, and the options have the last words', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  const link = await page.$(`[data-key="script-${id}"]`);
  await call(page, 'updateScript', id, { text: 'Hoy hablo de la cámara y de las plantas' });
  await call(page, 'updateScript', id, { opened: NOW });
  assert.equal(await link.evaluate((each) => each.isConnected), true);
  await page.evaluate(() => (navigator.share = async (data) => (window.shared = data)));
  await choose(page, 'Luces', 'Share text');
  assert.equal(await page.evaluate(() => window.shared.text), 'Hoy hablo de la cámara y de las plantas');
});

test('the first script of another tab does not take away the press on New script', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await hold(page, 'main [data-key="new"]');
  await call(page, 'createScript', { title: 'Uno' });
  await pause(50);
  await page.mouse.up();
  await waitForAddress(page, '#/new');
});

test('the list follows the other tabs also with a search or an order that was just chosen', async (t) => {
  const { page } = await openLibrary(t);
  await page.type('[type=search]', 'luces');
  assert.deepEqual(await names(page), ['Luces']);
  await call(page, 'updateScript', await idOf(page, 'Luces'), { title: 'Sin luz', text: 'nada' });
  await waitFor(page, () => document.querySelector('.empty'));
  assert.equal(await countLine(page), '0 results');
  await page.click('[aria-label="Clear search"]');
  await page.select('#sort', 'title');
  assert.deepEqual(await names(page), ['Cámara nueva', 'Sin luz', 'Untitled']);
  await call(page, 'updateScript', await idOf(page, 'Sin luz'), { title: 'Alba' });
  await waitForNames(page, 'Alba', 'Cámara nueva', 'Untitled');
});

test('a script that another tab makes match the search shows up, also if the list is then as it was before searching', async (t) => {
  const { page } = await openLibrary(t, { scripts: SCRIPTS.slice(0, 2) });
  await page.type('[type=search]', 'luces');
  assert.deepEqual(await names(page), ['Luces']);
  await call(page, 'updateScript', await idOf(page, 'Cámara nueva'), { text: 'luces '.repeat(180) });
  await waitForNames(page, 'Luces', 'Cámara nueva');
});

// ---- what is recorded ----

const statuses = (page) => visibleText(page, '.rows .status');
const pressed = (page) => page.$eval('.tools [aria-pressed=true]', (el) => el.textContent);
const removeRecording = (page, id) =>
  page.evaluate(async (id) => void (await import('./js/undo.js')).removeRecording(id), id);

test('each row says the most urgent thing of its script, and what needs attention is not only a colour', async (t) => {
  const titles = ['A take', 'Changed', 'Only sound', 'Recorded', 'Only text', 'Nothing'];
  const scripts = titles.map((title, i) => ({
    title,
    text: ['Only sound', 'Nothing'].includes(title) ? '' : 'Uno dos',
    edited: NOW - i,
  }));
  const { page } = await openLibrary(t, { scripts });
  for (const title of titles.slice(0, 4)) await saveRecording(page, await idOf(page, title), { seconds: 65 });
  await saveRecording(page, await idOf(page, 'A take'), { seconds: 9, state: 'waiting' });
  await call(page, 'updateScript', await idOf(page, 'Changed'), { text: 'Uno tres' });
  await waitFor(page, () => document.querySelector('.rows').textContent.includes('Text changed'));
  assert.deepEqual(await statuses(page), [
    'New take waiting for you',
    'Text changed since you recorded',
    'No text yet · 1:05 recording',
    'Recorded · 1:05',
    'Not recorded · about 0:02',
    'No text or recording yet',
  ]);
  const each = (check) => page.$$eval('.rows .status', (all, check) => all.map((el) => el.matches(check)), check);
  assert.deepEqual(await each('.warn'), [true, true, false, false, false, false]);
  assert.deepEqual(await each(':has(svg)'), [true, true, true, true, false, false], 'the drawing of its sound');
});

onBoth('the filter and the search add up, and each empty result has its way out', async (t, size) => {
  const { page } = await openLibrary(t, { size });
  const choose = (name) => clickText(page, '.tools .seg button', name);
  const heading = () => page.$eval('.empty h2', (el) => el.textContent);

  await choose('Recorded');
  assert.equal(await heading(), 'None of your scripts has a recording yet');
  assert.equal(await countLine(page), '0 scripts');
  await clickText(page, 'main .btn', 'Show all scripts');
  assert.deepEqual(await names(page), NAMES);
  assert.equal(await pressed(page), 'All');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');

  await saveRecording(page, await idOf(page, 'Luces'), { seconds: 65 });
  await choose('Recorded');
  assert.deepEqual(await names(page), ['Luces']);
  assert.equal(await countLine(page), '1 script');
  await choose('Not recorded');
  assert.deepEqual(await names(page), ['Cámara nueva', 'Untitled']);
  await page.type('[type=search]', 'camara');
  assert.deepEqual(await names(page), ['Cámara nueva']);
  assert.equal(await countLine(page), '1 result');
  await choose('Recorded');
  assert.deepEqual(await names(page), ['Luces']);
  await page.click('[aria-label="Clear search"]');
  assert.equal(await pressed(page), 'Recorded', 'that button is only for the search');

  await page.type('[type=search]', 'nueva');
  assert.equal(await heading(), 'Nothing matches “nueva”');
  await clickText(page, 'main .btn', 'Show all scripts');
  assert.deepEqual(await names(page), NAMES);
  assert.equal(await pressed(page), 'All');
  assert.equal(await page.$eval('[type=search]', (el) => el.value), '');

  for (const title of ['Cámara nueva', '']) await saveRecording(page, await idOf(page, title), { seconds: 5 });
  await choose('Not recorded');
  assert.equal(await heading(), 'All your scripts are recorded');
  await clickText(page, 'main .btn', 'Show all scripts');
  assert.deepEqual(await names(page), NAMES);
});

test('the filter is kept while the app is open, also in the other language', async (t) => {
  const { page } = await openLibrary(t);
  await clickText(page, '.tools .seg button', 'Not recorded');
  assert.equal(await page.$eval('.tools .seg', (el) => el.ariaLabel), 'Show');
  await page.click('nav [data-key="nav-settings"]');
  await waitForHeading(page, 'Settings');
  await page.click('nav [data-key="nav-library"]');
  await waitForHeading(page, 'Library');
  assert.equal(await pressed(page), 'Not recorded');
  await page.click('nav [data-key="lang-es"]');
  await waitForHeading(page, 'Biblioteca');
  assert.equal(await pressed(page), 'Sin grabar');
  await page.reload();
  await ready(page);
  assert.equal(await pressed(page), 'Todos');
});

test('shortest first goes by what each recording lasts', async (t) => {
  const { page } = await openLibrary(t);
  await saveRecording(page, await idOf(page, 'Luces'), { seconds: 90 });
  await page.select('#sort', 'length');
  assert.deepEqual(await names(page), ['Untitled', 'Cámara nueva', 'Luces']);
});

test('what another tab records shows up, and nobody loses their place', async (t) => {
  const scripts = Array.from({ length: 40 }, (_, i) => ({ title: `Guion ${i}`, text: 'Uno dos', edited: NOW - i }));
  const app = await openLibrary(t, { scripts });
  const { page } = app;
  const other = await openTab(app);
  await page.bringToFront();
  await page.type('[type=search]', 'guion');
  await page.evaluate(() => document.querySelector('[type=search]').setSelectionRange(1, 3));
  await page.evaluate(() => scrollTo(0, 900));
  const place = () =>
    page.evaluate(() => {
      const { selectionStart, selectionEnd, value } = document.querySelector('[type=search]');
      return [document.activeElement.type, value, selectionStart, selectionEnd, scrollY];
    });
  const before = await place();
  assert.deepEqual(before, ['search', 'guion', 1, 3, 900]);
  const recording = await saveRecording(other, await idOf(page, 'Guion 1'), { seconds: 65 });
  await waitFor(page, () => document.querySelector('.rows li:nth-child(2)').textContent.includes('Recorded · 1:05'));
  assert.deepEqual(await place(), before);

  const more = `[data-key="more-${await idOf(page, 'Guion 20')}"]`;
  await page.$eval(more, (el) => el.focus({ preventScroll: true }));
  await removeRecording(other, recording);
  await waitFor(page, () => document.querySelector('.rows li:nth-child(2)').textContent.includes('Not recorded'));
  assert.equal(await focused(page), 'More options for Guion 20');
  assert.equal(await page.evaluate(() => scrollY), 900);
});

test('an Undo brings a recording back to the list at once, also with the filter', async (t) => {
  const { page } = await openLibrary(t);
  const recording = await saveRecording(page, await idOf(page, 'Luces'), { seconds: 65 });
  await clickText(page, '.tools .seg button', 'Recorded');
  await waitForNames(page, 'Luces');
  await removeRecording(page, recording);
  await waitFor(page, () => document.querySelector('.empty'));
  await undo(page);
  await waitForNames(page, 'Luces');
  assert.deepEqual(await statuses(page), ['Recorded · 1:05']);
});

test('500 scripts with their recordings are searched and filtered without reading any sound', async (t) => {
  const { page } = await openLibrary(t, { path: '#/settings', scripts: [] });
  await page.evaluate(async () => {
    const { makeScript } = await import('./js/store.js');
    const { addWithRecordings } = await import('./js/recordings.js');
    const wave = Array.from({ length: 144 }, (_, i) => (i % 9) / 9);
    const scripts = Array.from({ length: 500 }, (_, i) =>
      makeScript({ title: `Guion ${i}`, text: `${i % 5 ? 'luces' : 'sonido'} ${'palabra '.repeat(400)}`, edited: 1000 - i }),
    );
    const recordings = scripts
      .filter((_, i) => i % 2 === 0)
      .map(({ id, text, lang }, i) => ({
        recording: {
          id: `r${i}`, script: id, state: 'current', source: 'mic', mime: 'audio/webm', bytes: 1, seconds: 60 + i, speed: 1,
          wave, text: i % 3 ? text : 'Otras palabras', lang, created: 1, cut: false, deletedBy: null,
        },
        audio: new Blob(['x']),
      }));
    await addWithRecordings(scripts, recordings);
    window.soundsRead = 0;
    for (const name of ['get', 'getAll', 'openCursor']) {
      const read = IDBObjectStore.prototype[name];
      IDBObjectStore.prototype[name] = function (...args) {
        if (this.name === 'audio') window.soundsRead += 1;
        return read.apply(this, args);
      };
    }
  });
  await page.click('nav [data-key="nav-library"]');
  await waitForHeading(page, 'Library');
  assert.equal(await countLine(page), '500 scripts');
  await clickText(page, '.tools .seg button', 'Recorded');
  assert.equal(await countLine(page), '250 scripts');
  await page.type('[type=search]', 'sonido');
  assert.equal(await countLine(page), '50 results');
  assert.deepEqual((await names(page)).slice(0, 3), ['Guion 0', 'Guion 10', 'Guion 20']);
  await page.select('#sort', 'length');
  assert.equal(await countLine(page), '50 results');
  assert.equal(await page.evaluate(() => window.soundsRead), 0);
});

for (const lang of ['en', 'es']) {
  test(`at 320 px everything of the library can be read and pressed, in ${lang}`, async (t) => {
    const size = { ...PHONE, width: 320, height: 568 };
    const { page } = await openLibrary(t, { size, settings: { lang } });
    const id = await idOf(page, 'Luces');
    await saveRecording(page, id, { seconds: 65, text: 'Otras palabras' });
    await waitFor(page, () => document.querySelector('.status.warn'));
    const check = async (where) =>
      assert.deepEqual([...(await smallControls(page)), ...(await cutOff(page))], [], where);
    await check('the list');
    for (const title of ['Cámara nueva', '']) await saveRecording(page, await idOf(page, title), { seconds: 5 });
    await page.click('[data-key=filter-notRecorded]');
    await page.waitForSelector('.empty');
    await check('nothing found');
  });
}

/** How wide the search is for its letters, and its hint, in px. */
const searchRoom = (page) =>
  page.$eval('[type=search]', (field) => {
    const { paddingLeft, paddingRight, font } = getComputedStyle(field);
    const pen = Object.assign(document.createElement('canvas').getContext('2d'), { font });
    return {
      room: field.getBoundingClientRect().width - parseFloat(paddingLeft) - parseFloat(paddingRight),
      hint: pen.measureText(field.placeholder).width,
    };
  });

for (const lang of ['en', 'es']) {
  test(`in a computer window of any width the search has room, in ${lang}`, async (t) => {
    const { page } = await openLibrary(t, { settings: { lang } });
    await page.evaluate(() => document.fonts.ready);
    for (const width of [900, 960, 1024, 1099, 1100, 1280]) {
      await page.setViewport({ width, height: 800 });
      const { room, hint } = await searchRoom(page);
      assert.ok(room >= 240, `${room} px at ${width}`);
      assert.ok(room > hint, `the hint takes ${hint} px and has ${room} at ${width}`);
    }
  });

  test(`in a narrow computer window the status takes two lines at most, in ${lang}`, async (t) => {
    const { page } = await openLibrary(t, { size: { ...COMPUTER, width: 900 }, settings: { lang } });
    const [recorded, changed, twice] = [await idOf(page, 'Luces'), await idOf(page, 'Cámara nueva'), await idOf(page, '')];
    await saveRecording(page, recorded, { seconds: 65 });
    await saveRecording(page, changed, { seconds: 65, text: 'Otras palabras' });
    await call(page, 'updateScript', changed, { text: 'Uno dos' });
    for (const state of ['current', 'waiting']) await saveRecording(page, twice, { seconds: 65, state });
    await waitFor(page, () => document.querySelectorAll('.status.warn').length === 2);
    const lines = (id) =>
      page.$eval(`[data-key="script-${id}"]`, (link) => {
        const words = link.closest('li').querySelector('.status span:last-child');
        return Math.round(words.getBoundingClientRect().height / parseFloat(getComputedStyle(words).lineHeight));
      });
    assert.equal(await lines(recorded), 1);
    assert.ok((await lines(changed)) <= 2, `${await lines(changed)} lines`);
    assert.ok((await lines(twice)) <= 2, `${await lines(twice)} lines`);
  });

  test(`with the letters at twice their size nothing of the search and the filter overlaps, in ${lang}`, async (t) => {
    const { page } = await openLibrary(t, { size: PHONE, settings: { lang } });
    const overlaps = await page.evaluate(() => {
      const root = document.documentElement;
      for (const size of ['mini', 'small', 'body']) {
        const now = parseFloat(getComputedStyle(root).getPropertyValue(`--t-${size}`));
        root.style.setProperty(`--t-${size}`, `${now * 2}px`);
      }
      /** Where the letters are, which can be more than what they are in. */
      const letters = (el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect();
      };
      const wrong = [];
      for (const button of document.querySelectorAll('.tools .seg button')) {
        const [text, box] = [letters(button), button.getBoundingClientRect()];
        if (text.left < box.left || text.right > box.right) wrong.push(button.textContent);
      }
      const [count, sort] = [letters(document.querySelector('.count')), document.querySelector('#sort').getBoundingClientRect()];
      if (count.right > sort.left && count.bottom > sort.top) wrong.push('the count and the order');
      if (sort.right > innerWidth) wrong.push('the order and the edge');
      return wrong;
    });
    assert.deepEqual(overlaps, []);
  });
}

// ---- the options ----

onBoth('the options of a script that has text, and of one that has none', async (t, size) => {
  const { page } = await openLibrary(t, { size });
  await page.evaluate(() => (navigator.share = async () => {}));
  await openMenu(page, 'Luces');
  const all = ['Edit text', 'Duplicate', 'Share text', 'Save text as a file', 'Delete script'];
  assert.deepEqual(await visibleText(page, '.menu-item'), all);
  assert.equal(await page.$eval('.sheet', (el) => el.ariaLabel), 'More options for Luces');
  await page.keyboard.press('Escape');
  assert.equal(await focused(page), 'More options for Luces');
  await openMenu(page, 'Untitled');
  assert.equal(await page.$eval('.sheet .of', (el) => el.getAttribute('lang')), null);
  assert.deepEqual(await visibleText(page, '.menu-item'), ['Add text', 'Duplicate', 'Delete script']);
  await clickText(page, '.menu-item', 'Add text');
  await waitForAddress(page, `#/script/${await idOf(page, '')}/edit`);
  await page.goBack();
  await waitForHeading(page, 'Library');
});

test('a very long title leaves everything in sight', async (t) => {
  const title = 'Un título que no termina '.repeat(20).trim();
  const { page } = await startApp(t, { size: PHONE, path: '#/library', scripts: [{ title, text: 'uno' }, { title: 'Otro' }] });
  await page.setViewport({ ...PHONE, width: 844, height: 390 });
  await openMenu(page, title);
  const inView = (selector) =>
    page.$$eval(selector, (all) => all.every((el) => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= innerHeight));
  assert.equal(await inView('.menu-item'), true);
  await page.setViewport(PHONE);
  await clickText(page, '.menu-item', 'Delete script');
  await waitForNames(page, 'Otro');
  const { height, text } = await page.$eval('.toast', (el) => ({ height: el.offsetHeight, text: el.querySelector('.message').textContent }));
  assert.match(text, /^“Un título que no termina .*…” deleted$/);
  assert.ok(height < 120, `the message is ${height} px tall`);
});

test('sharing is only offered where the browser can, and says so when it fails', async (t) => {
  const { page } = await openLibrary(t);
  await page.evaluate(() => (navigator.share = undefined));
  await openMenu(page, 'Luces');
  assert.equal((await visibleText(page, '.menu-item')).includes('Share text'), false);
  await page.keyboard.press('Escape');
  await page.evaluate(() => (navigator.share = async (data) => (window.shared = data)));
  await choose(page, 'Luces', 'Share text');
  assert.deepEqual(await page.evaluate(() => window.shared), { title: SCRIPTS[0].title, text: SCRIPTS[0].text });
  await page.evaluate(() => (navigator.share = async () => { throw new Error('no'); }));
  await choose(page, 'Luces', 'Share text');
  await waitForMessage(page, "The text couldn't be shared. Save it as a file instead.");
});

test('the text is saved as a file with the name of the script', async (t) => {
  const { page } = await openLibrary(t);
  const folder = await mkdtemp(join(tmpdir(), 'reverb-saved-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const session = await page.createCDPSession();
  await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder, eventsEnabled: true });
  const saved = new Promise((resolve) => session.on('Browser.downloadProgress', ({ state }) => state === 'completed' && resolve()));
  await choose(page, 'Luces', 'Save text as a file');
  await saved;
  assert.deepEqual(await readdir(folder), ['Luces.txt']);
  assert.equal(await readFile(join(folder, 'Luces.txt'), 'utf8'), SCRIPTS[0].text);
});

test('duplicating opens the copy, and Back returns to the library', async (t) => {
  const { page } = await openLibrary(t);
  await choose(page, 'Luces', 'Duplicate');
  await waitForHeading(page, 'Luces (copy)');
  await waitForMessage(page, 'Copy created');
  const copy = (await allStored(page)).find(({ title }) => title === 'Luces (copy)');
  assert.deepEqual([copy.text, copy.lang, copy.deletedBy], [SCRIPTS[0].text, 'es', null]);
  assert.ok(copy.created >= NOW && copy.edited >= NOW);
  assert.equal(await page.evaluate(() => location.hash), `#/script/${copy.id}/screen`);
  await page.goBack();
  await waitForNames(page, 'Luces (copy)', ...NAMES);
});

test('duplicating a script with words that are not saved copies the words on screen', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  await failWrites(page, true);
  await call(page, 'updateScript', id, { text: 'lo que se ve' });
  await choose(page, 'Luces', 'Duplicate');
  await waitForHeading(page, 'Luces (copy)');
  await failWrites(page, false);
  await clickText(page, '.storage-line .btn', 'Try again');
  await waitFor(page, () => document.querySelector('.storage-line').hidden);
  assert.deepEqual((await contents(page)).filter((each) => each.startsWith('Luces')), ['Luces (copy): lo que se ve', 'Luces: lo que se ve']);
});

// ---- deleting ----

onBoth('delete and undo brings back text, dates and position', async (t, size) => {
  const { page } = await openLibrary(t, { size });
  const before = await allStored(page);
  const id = await idOf(page, 'Cámara nueva');
  await remove(page, 'Cámara nueva');
  await waitForMessage(page, '“Cámara nueva” deleted');
  assert.deepEqual(await names(page), ['Luces', 'Untitled']);
  assert.equal(await focused(page), 'Untitled', 'the focus goes to the row that took its place');
  await waitForMark(page, id);
  await undo(page);
  await waitForMessage(page, '“Cámara nueva” is back');
  assert.deepEqual(await names(page), NAMES);
  await waitForStored(page, id, 'deletedBy', (mark) => mark === null);
  assert.deepEqual(await allStored(page), before);
  await waitFor(page, async () => !(await navigator.locks.query()).held.some(({ name }) => name.startsWith('reverb-undo-')));
});

test('deleting two and pressing Undo restores both', async (t) => {
  const { page } = await openQuick(t);
  await remove(page, 'Luces');
  await new Promise((resolve) => setTimeout(resolve, 6000 / SPEED_UP));
  await remove(page, 'Cámara nueva');
  await waitForMessage(page, '2 scripts deleted');
  await new Promise((resolve) => setTimeout(resolve, 6000 / SPEED_UP));
  assert.equal((await allStored(page)).length, 3, 'the second one starts the 10 s again');
  await undo(page);
  await waitForMessage(page, 'Undone');
  assert.deepEqual(await names(page), NAMES);
});

test('after 10 s it is gone from the database', async (t) => {
  const { page } = await openQuick(t);
  const id = await idOf(page, 'Luces');
  await remove(page, 'Luces');
  await waitForMark(page, id);
  await page.click('nav [data-key="nav-settings"]');
  await page.click('nav [data-key="lang-es"]'); // neither leaving the page nor the language stops it
  await waitUntilGone(page, id);
  assert.equal((await allStored(page)).length, 2);
  assert.deepEqual(await lockNames(page), []);
});

test('Undo works from another page and after changing the language', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  await remove(page, 'Luces');
  await page.click('nav [data-key="nav-settings"]');
  await page.click('nav [data-key="lang-es"]');
  await undo(page);
  await waitForMessage(page, '“Luces” está de vuelta');
  await waitForStored(page, id, 'deletedBy', (mark) => mark === null);
});

test('the time goes on in a hidden tab, also if the pointer was left on the message', async (t) => {
  const app = await openQuick(t);
  const { page } = app;
  const id = await idOf(page, 'Luces');
  await remove(page, 'Luces');
  await page.hover('.toast:not(.off)');
  const other = await openTab(app, '#/library');
  await waitUntilGone(other, id);
});

test('deleting from the page of the script ends in the library, and Back does not return to it', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  for (const from of ['library', 'home']) {
    await page.click(`nav [data-key="nav-${from}"]`);
    await waitForHeading(page, from === 'library' ? 'Library' : 'Home');
    await page.evaluate(async (id) => (await import('./js/navigation.js')).go(`/script/${id}/screen`), id);
    await waitForHeading(page, 'Luces');
    await page.evaluate(async (id) => {
      const { openOptions } = await import('./js/ui/options-menu.js');
      const { getScript } = await import('./js/store.js');
      openOptions(getScript(id), document.querySelector('.crumb'));
    }, id);
    await clickText(page, '.menu-item', 'Delete script');
    await waitForNames(page, 'Cámara nueva', 'Untitled');
    await waitForMessage(page, '“Luces” deleted');
    await undo(page);
    await waitForNames(page, ...NAMES);
  }
  await page.goBack();
  await waitForHeading(page, 'Home');
});

// ---- other tabs, and what fails ----

test('a tab with a pending Undo keeps its script when another tab opens', async (t) => {
  const app = await openLibrary(t);
  const { page } = app;
  const id = await idOf(page, 'Luces');
  await waitForLocks(page);
  await remove(page, 'Luces');
  await waitForMark(page, id);
  assert.equal((await lockNames(page)).length, 1);
  const other = await openTab(app, '#/library');
  await waitForNames(other, 'Cámara nueva', 'Untitled');
  await other.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  assert.notEqual(await stored(other, id, 'title'), null);
  await page.bringToFront();
  await undo(page);
  await waitForNames(page, ...NAMES);
});

test('the end of an Undo does not end the one of another tab', async (t) => {
  const app = await openLibrary(t);
  const { page } = app;
  const id = await idOf(page, 'Luces');
  await waitForLocks(page);
  await remove(page, 'Luces');
  const { deletedBy: first } = await waitForMark(page, id);
  // The tab of the first one is not in sight, so it does not look at what the other does.
  const other = await openTab(app, '#/library');
  await waitForLocks(other);
  await call(other, 'updateScript', id, { text: 'Otras palabras' });
  await waitForNames(other, ...NAMES);
  await remove(other, 'Luces');
  const { deletedBy: second } = await waitForStored(other, id, 'deletedBy', (mark) => mark && mark !== first);
  await page.$eval('.toast:not(.off) .icon-btn', (close) => close.click());
  await waitFor(other, async (name) => !(await navigator.locks.query()).held.some((each) => each.name.endsWith(name)), first);
  assert.deepEqual(await stored(other, id, 'deletedBy'), [second]);
  await undo(other);
  await waitForStored(other, id, 'deletedBy', (mark) => mark === null);
});

for (const [how, leave] of [
  ['closing the tab', (page) => page.close()],
  ['going to another site', (page) => page.goto('about:blank')],
]) {
  test(`${how} with an Undo pending finishes the deletion in the other tab that is open`, async (t) => {
    const app = await openLibrary(t);
    const id = await idOf(app.page, 'Luces');
    await waitForLocks(app.page);
    await remove(app.page, 'Luces');
    await waitForMark(app.page, id);
    const other = await openTab(app, '#/library');
    assert.notEqual(await stored(other, id, 'title'), null);
    await app.page.bringToFront();
    await leave(app.page);
    await other.bringToFront();
    await waitUntilGone(other, id);
  });
}

test('closing the tab with an Undo pending finishes the deletion next time', async (t) => {
  const app = await openLibrary(t);
  const [id, emptied] = [await idOf(app.page, 'Luces'), await idOf(app.page, '')];
  await call(app.page, 'markDeleted', [emptied], 'empty'); // as Edit leaves a new one that ended up empty
  await waitForLocks(app.page);
  await remove(app.page, 'Luces');
  await waitForMark(app.page, id);
  const next = await app.browser.newPage();
  await app.page.close();
  await next.goto(`${app.url}#/library`);
  await ready(next);
  await waitUntilGone(next, id);
  await waitUntilGone(next, emptied);
  assert.deepEqual(await names(next), ['Cámara nueva']);
});

test('the tab has its lock before the database has the mark', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  await page.evaluate(() => {
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time * 10, ...rest); // it does not get tired of waiting here
    const request = navigator.locks.request.bind(navigator.locks);
    navigator.locks.request = async (...args) => {
      await new Promise((resolve) => (window.letIt = resolve));
      return request(...args);
    };
  });
  await choose(page, 'Luces', 'Delete script');
  await waitFor(page, () => window.letIt);
  assert.deepEqual(await stored(page, id, 'deletedBy'), [null]);
  await page.evaluate(() => window.letIt());
  const { deletedBy } = await waitForMark(page, id);
  assert.deepEqual(await lockNames(page), [`reverb-undo-${deletedBy}`]);
});

test('a frozen tab that waits for an old lock does not stop the next deletion', async (t) => {
  const app = await openLibrary(t);
  const { page } = app;
  await waitForLocks(page);
  await remove(page, 'Luces');
  await waitForMark(page, await idOf(page, 'Luces'));
  const [old] = await lockNames(page);
  const other = await openTab(app, '#/library');
  // Frozen: it gets the lock when its turn comes, and does nothing with it.
  await other.evaluate((name) => void navigator.locks.request(name, () => new Promise(() => {})), old);
  await page.bringToFront();
  await undo(page);
  await waitForNames(page, ...NAMES);
  await waitFor(other, async (name) => (await navigator.locks.query()).held.some((each) => each.name === name), old);
  const id = await idOf(page, 'Cámara nueva');
  await remove(page, 'Cámara nueva');
  await waitForMessage(page, '“Cámara nueva” deleted');
  const { deletedBy } = await waitForMark(page, id);
  assert.ok((await lockNames(page)).includes(`reverb-undo-${deletedBy}`));
});

test('a lock that is never given does not stop the deletion, and one given late is let go', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  await page.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks);
    navigator.locks.request = (...args) => new Promise((resolve) => (window.giveIt = () => resolve(request(...args))));
  });
  await remove(page, 'Luces');
  await waitForMessage(page, '“Luces” deleted');
  assert.match((await waitForMark(page, id)).deletedBy, /^no-lock-\d+$/);
  await page.evaluate(() => window.giveIt());
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(await lockNames(page), []);
  await undo(page);
  await waitForNames(page, ...NAMES);
});

test('a clock that was ahead does not hide a deletion for longer than a day', async (t) => {
  const { page } = await openLibrary(t);
  const [soon, later] = [await idOf(page, 'Luces'), await idOf(page, 'Cámara nueva')];
  await call(page, 'markDeleted', [soon], `no-lock-${Date.now() + DAY / 24}`);
  await call(page, 'markDeleted', [later], `no-lock-${Date.now() + 30 * DAY}`);
  await page.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  assert.deepEqual([await stored(page, soon, 'title'), await stored(page, later, 'title')], [['Luces'], null]);
});

for (const [name, breakLocks] of [
  ['that has no locks', () => Object.defineProperty(navigator, 'locks', { value: undefined })],
  ['that refuses the lock', () => (navigator.locks.request = async () => { throw new DOMException('no', 'SecurityError'); })],
]) {
  test(`in a browser ${name}, no other tab ends a deletion that can still be undone`, async (t) => {
    const app = await openQuick(t);
    const { page } = app;
    await page.evaluate(breakLocks);
    const id = await idOf(page, 'Luces');
    await remove(page, 'Luces');
    await waitForMark(page, id);
    await page.hover('.toast:not(.off)'); // it waits
    const other = await openTab(app, '#/library');
    await other.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
    assert.notEqual(await stored(other, id, 'title'), null);
    // A day later nobody can be offering it any more.
    await other.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 25 * 60 * 60 * 1000;
    });
    await other.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
    await waitUntilGone(other, id);
  });

  test(`in a browser ${name}, deleting works the same`, async (t) => {
    const { page } = await openQuick(t);
    await page.evaluate(breakLocks);
    const id = await idOf(page, 'Luces');
    await remove(page, 'Luces');
    await undo(page);
    await waitForNames(page, ...NAMES);
    await remove(page, 'Luces');
    await waitUntilGone(page, id);
  });
}

test('without knowing which locks there are, only what nobody can undo is purged', async (t) => {
  const { page } = await openLibrary(t);
  const [id, emptied] = [await idOf(page, 'Luces'), await idOf(page, '')];
  await call(page, 'markDeleted', [id], 'another-tab');
  await call(page, 'markDeleted', [emptied], 'empty');
  await page.evaluate(async () => {
    navigator.locks.query = async () => { throw new Error('no'); };
    await (await import('./js/undo.js')).clearAbandoned();
  });
  assert.deepEqual([await stored(page, id, 'title'), await stored(page, emptied, 'title')], [['Luces'], null]);
});

/** Deletes it, with the first try to take it out of the database failing. */
async function removeInVain(page, title) {
  await page.evaluate(() => {
    window.tries = 0;
    const { delete: erase } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.delete = function (...args) {
      window.tries += 1;
      if (window.tries === 1) queueMicrotask(() => this.transaction.abort());
      return erase.apply(this, args);
    };
  });
  await remove(page, title);
  await waitFor(page, () => window.tries === 1);
}

test('a deletion that could not be finished is tried again', async (t) => {
  const { page } = await openQuick(t);
  const id = await idOf(page, 'Luces');
  await removeInVain(page, 'Luces');
  await waitForMark(page, id);
  await call(page, 'createScript', { title: 'Otro' }); // a write that goes well
  await waitUntilGone(page, id);
});

test('but not if another tab brought it back, deleted it again and can still undo that', async (t) => {
  const { page } = await openQuick(t);
  const id = await idOf(page, 'Luces');
  await removeInVain(page, 'Luces');
  await inDatabase(page, 'patch', id, { deletedBy: 'another-tab' });
  await call(page, 'refresh');
  await call(page, 'createScript', { title: 'Otro' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await stored(page, id, 'deletedBy'), ['another-tab']);
});

test('an Undo that could not be stored keeps the lock until it is', async (t) => {
  const app = await openLibrary(t);
  const { page } = app;
  const id = await idOf(page, 'Luces');
  await waitForLocks(page);
  await remove(page, 'Luces');
  await waitForMark(page, id);
  await failWrites(page, true);
  await undo(page);
  await waitForNames(page, ...NAMES);
  await waitFor(page, () => !document.querySelector('.storage-line').hidden);
  assert.equal((await lockNames(page)).length, 1);
  await failWrites(page, false);
  await clickText(page, '.storage-line .btn', 'Try again');
  await waitForStored(page, id, 'deletedBy', (mark) => mark === null);
  await waitFor(page, async () => !(await navigator.locks.query()).held.some(({ name }) => name.startsWith('reverb-undo-')));
});

test('a deletion that was stored, but seemed to fail, can be undone', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  await waitForLocks(page);
  await page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      const tx = transaction.call(this, stores, mode, options);
      if (mode !== 'readwrite') return tx;
      IDBDatabase.prototype.transaction = transaction;
      Object.defineProperty(tx, 'error', { value: new DOMException('Connection lost', 'UnknownError') });
      Object.defineProperty(tx, 'oncomplete', { set: () => {} });
      tx.addEventListener('complete', () => tx.onabort());
      return tx;
    };
  });
  await remove(page, 'Luces');
  await waitForMark(page, id);
  await waitForMessage(page, '“Luces” deleted');
  await page.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  assert.notEqual(await stored(page, id, 'title'), null);
  await undo(page);
  await waitForNames(page, ...NAMES);
  await waitForStored(page, id, 'deletedBy', (mark) => mark === null);
});

test('a deletion that could not be stored can be undone, and is finished when there is room', async (t) => {
  const { page } = await openQuick(t);
  const id = await idOf(page, 'Luces');
  await failWrites(page, true);
  await page.evaluate(() => {
    window.tries = 0;
    const { delete: erase } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.delete = function (...args) {
      window.tries += 1;
      if (window.failing) queueMicrotask(() => this.transaction.abort());
      return erase.apply(this, args);
    };
  });
  await remove(page, 'Luces');
  await undo(page);
  await waitForNames(page, ...NAMES);
  await remove(page, 'Luces');
  await waitFor(page, () => window.tries > 0);
  assert.deepEqual(await stored(page, id, 'deletedBy'), [null], 'the database knows nothing of it');
  await failWrites(page, false);
  await call(page, 'createScript', { title: 'Otro' }); // a write that goes well
  await waitUntilGone(page, id);
  await waitFor(page, () => document.querySelector('.storage-line').hidden);
});

test('if the scripts would not open, abandoned deletions are finished once they do', async (t) => {
  const { page } = await openLibrary(t);
  const id = await idOf(page, 'Luces');
  await call(page, 'markDeleted', [id], 'a-tab-that-closed');
  await page.evaluateOnNewDocument(() => {
    const { open } = IDBFactory.prototype;
    IDBFactory.prototype.open = function (...args) {
      if (window.opens) return open.apply(this, args);
      throw new DOMException('no', 'UnknownError');
    };
  });
  await page.reload();
  await ready(page);
  await page.evaluate(() => (window.opens = true));
  await clickText(page, 'main .btn', 'Try again');
  await waitUntilGone(page, id);
});
