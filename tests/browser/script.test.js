// The page of a script: its two modes and, in each, what it has and the way to Start. In your ear, listening to the
// recording; on screen, the preview, the settings and the guide for the glass.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeFile, readSlowly, saveBroken, saveRecording, toneFile } from './audio-tools.js';
import { cutOff, smallControls } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { call, create, failWrites, openTab, stored, update } from './store-tools.js';

const SIDEWAYS = { width: 844, height: 390, isMobile: true, hasTouch: true };

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const numbered = (count, from = 0) => Array.from({ length: count }, (_, i) => `word${from + i}`).join(' ');
const TEXT = [numbered(60), numbered(60, 60), numbered(60, 120)].join('\n');

const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const setting = (page, name) =>
  page.evaluate(async (name) => (await import('./js/settings.js')).getSettings()[name], name);
const set = (page, name, value) =>
  page.evaluate(async (name, value) => (await import('./js/settings.js')).setSetting(name, value), name, value);
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);

/** Opens the page of the first of `scripts`, coming from the library. `ids` are in the same order. */
async function openScript(t, { text = TEXT, scripts = [{ title: 'Opening', text }], ...rest } = {}) {
  const app = await startApp(t, { path: '#/library', scripts, ...rest });
  const all = await call(app.page, 'allScripts');
  const ids = scripts.map(({ title }) => all.find((script) => script.title === title).id);
  await go(app.page, `/script/${ids[0]}/screen`);
  if (scripts[0].text.trim()) await previewed(app.page);
  return { ...app, ids, id: ids[0] };
}

/** The preview has its text in its place. */
const previewed = (page) => until(page, () => document.querySelector('.preview .copy')?.style.transform);

const button = (page, name) =>
  page.evaluateHandle(
    (name) =>
      [...document.querySelectorAll('button')].find(
        (each) => (each.getAttribute('aria-label') ?? each.textContent) === name && each.checkVisibility(),
      ),
    name,
  );
const press = async (page, name) => (await button(page, name)).click();
const visible = async (page, name) => (await button(page, name)).asElement() !== null;
const isOn = (page, name) =>
  page.evaluate(
    (name) =>
      [...document.querySelectorAll('[role=switch]')]
        .find((each) => each.querySelector('b').textContent === name)
        .getAttribute('aria-checked') === 'true',
    name,
  );
const textOf = (page) => page.$eval('main', (main) => main.innerText);

/** The first word of each line of the text that moves, wherever it is and however small. */
const lineStarts = (page) =>
  page.$$eval('.copy p', (paragraphs) => {
    const starts = [];
    for (const { firstChild } of paragraphs) {
      let top = -Infinity;
      for (const { 0: word, index } of firstChild.data.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(firstChild, index);
        range.setEnd(firstChild, index + word.length);
        const box = range.getBoundingClientRect();
        if (box.top > top + box.height / 2) starts.push(word);
        top = Math.max(top, box.top);
      }
    }
    return starts;
  });

/** How many px of text have gone past the marker of the preview, in the size of the real screen. */
const place = (page) =>
  page.evaluate(() => {
    const top = parseFloat(getComputedStyle(document.querySelector('.turn')).getPropertyValue('--marker'));
    const copy = document.querySelector('.copy');
    const { fontSize, transform } = getComputedStyle(copy);
    return Math.round(top - (parseFloat(fontSize) * 1.4) / 2 - new DOMMatrix(transform).m42);
  });

for (const [name, size] of Object.entries({ phone: PHONE, 'phone held sideways': SIDEWAYS, computer: COMPUTER })) {
  test(`the preview breaks lines exactly where the prompter does, on a ${name}`, async (t) => {
    const { page, id } = await openScript(t, { size, settings: { countdown: 0 } });
    for (const width of [40, 70, 100]) {
      await set(page, 'width', width);
      const inPreview = await lineStarts(page);
      await go(page, `/script/${id}/screen/play`);
      await until(page, () => document.querySelector('.prompter .copy')?.style.transform);
      assert.deepEqual(inPreview, await lineStarts(page), `${width} %`);
      assert.ok(inPreview.length > 6, `it has ${inPreview.length} lines`);
      await page.keyboard.press('Escape');
      await previewed(page);
    }
  });
}

test('the preview breaks lines where the prompter does also beside a notch', async (t) => {
  const { page, id } = await openScript(t, { size: SIDEWAYS, settings: { countdown: 0 } });
  const widthOf = (selector) => page.$eval(selector, (stage) => stage.offsetWidth);
  const before = await widthOf('.preview .stage');
  const client = await page.createCDPSession();
  await client.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 59, right: 40, bottom: 21 } });
  await until(page, (width) => document.querySelector('.preview .stage').offsetWidth === width, before - 99);
  await wait(200);
  const inPreview = await lineStarts(page);
  await go(page, `/script/${id}/screen/play`);
  await until(page, () => document.querySelector('.prompter .copy')?.style.transform);
  assert.equal(await widthOf('.prompter .stage'), before - 99);
  assert.deepEqual(inPreview, await lineStarts(page));
});

onBoth('the duration matches the real one', async (t, size) => {
  const text = Array.from({ length: 20 }, (_, i) => `Line ${i + 1}`).join('\n');
  const { page, id } = await openScript(t, { size, text, settings: { countdown: 0, speed: 100 } });
  const [, minutes, rest] = (await textOf(page)).match(/At this speed: about (\d+):(\d\d)/);
  const seconds = Number(minutes) * 60 + Number(rest);

  await go(page, `/script/${id}/screen/play`);
  await page.waitForSelector('.veil');
  await wait(800); // a new Chrome stops for a moment the first time it draws this screen
  const measured = await page.evaluate(
    () =>
      new Promise((resolve) => {
        document.querySelector('.veil').click();
        const start = performance.now();
        requestAnimationFrame(function look() {
          if (document.querySelector('.ending')) resolve((performance.now() - start) / 1000);
          else requestAnimationFrame(look);
        });
      }),
  );
  // What it says has no decimals.
  assert.ok(Math.abs(measured - seconds) < 0.5 + seconds * 0.05, `it said ${seconds} s and took ${measured} s`);
});

test('the duration follows the speed, the size, the width and the window', async (t) => {
  const { page } = await openScript(t);
  const duration = () => page.$eval('.duration', (line) => line.textContent);
  const seen = [await duration()];
  const changed = async () => {
    await until(page, (last) => document.querySelector('.duration').textContent !== last, seen.at(-1));
    seen.push(await duration());
  };
  for (const [name, value] of [['speed', 40], ['size', 90], ['width', 50]]) {
    await set(page, name, value);
    await changed();
  }
  await page.setViewport({ width: 1000, height: 800 });
  await changed();
  assert.equal(new Set(seen).size, 5, seen.join(' | '));
});

onBoth('changing a setting here changes it in every script', async (t, size) => {
  const { page, ids } = await openScript(t, {
    size,
    settings: { speed: 20 },
    scripts: [
      { title: 'One', text: TEXT },
      { title: 'Two', text: TEXT },
    ],
  });
  await press(page, 'Raise speed');
  await press(page, 'Smaller text');
  await press(page, 'Narrower column');
  await (await page.waitForSelector('[data-key=mirror]')).click();
  const size1 = size === PHONE ? 38 : 54;
  const check = async () => {
    assert.deepEqual(await page.$$eval('.stepper output', (all) => all.map((each) => each.textContent)), ['21', `${size1}`, '95%']);
    assert.equal(await isOn(page, 'Mirror'), true);
    assert.equal(await isOn(page, 'Flip'), false);
    assert.ok((await textOf(page)).includes('Backwards here, normal in the glass.'));
    assert.ok(await page.$('.preview .turn.mirrored'));
  };
  await check();
  await go(page, `/script/${ids[1]}/screen`);
  await previewed(page);
  await check();
  await page.reload();
  await previewed(page);
  await check();
});

test('a setting changed in another tab changes here too', async (t) => {
  const app = await openScript(t);
  const { page } = app;
  const other = await openTab(app);
  await set(other, 'speed', 33);
  await set(other, 'mirror', true);
  await page.bringToFront();
  await until(page, () => document.querySelector('.stepper output').textContent === '33');
  assert.equal(await isOn(page, 'Mirror'), true);
  assert.ok(await page.$('.preview .turn.mirrored'));
});

test('the focus stays on the button of a setting when the page is drawn again', async (t) => {
  const { page } = await openScript(t);
  await (await button(page, 'Larger text')).focus();
  await set(page, 'lang', 'es');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Texto más grande');
});

test('the duration is said in words, and not on opening the page', async (t) => {
  const { page } = await openScript(t);
  const live = await page.evaluate(async (id) => {
    const { go } = await import('./js/navigation.js');
    go('/library');
    // What a screen reader hears: the changes of a live region, once it is one.
    const heard = [];
    new MutationObserver((changes) => {
      for (const { target } of changes) {
        const line = (target.closest ? target : target.parentElement)?.closest('.duration[aria-live]');
        if (line) heard.push(line.textContent);
      }
    }).observe(document.getElementById('main'), { subtree: true, childList: true, characterData: true });
    go(`/script/${id}/screen`);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const opening = heard.length;
    (await import('./js/settings.js')).setSetting('speed', 40);
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { opening, after: heard.length };
  }, await page.evaluate(() => location.hash.split('/')[2]));
  assert.equal(live.opening, 0);
  assert.ok(live.after > 0);
  const [seen, said] = await page.$$eval('.duration span', (all) => all.map((each) => each.textContent));
  assert.match(seen, /about \d+:\d\d$/);
  assert.match(said, /about .*(minute|second)/);
});

test('the page follows a setting that changes somewhere else, and says how the text will look', async (t) => {
  const { page } = await openScript(t);
  const result = () => page.$eval('.result', (line) => line.textContent);
  assert.match(await result(), /straight from this screen/);
  await set(page, 'flip', true);
  assert.equal(await isOn(page, 'Flip'), true);
  assert.match(await result(), /Upside down here/);
  await set(page, 'mirror', true);
  assert.equal(await isOn(page, 'Mirror'), true);
  assert.match(await result(), /Turned halfway around/);
});

onBoth('the glass guide turns on Mirror and turns off Flip', async (t, size) => {
  const { page } = await openScript(t, { size, settings: { flip: true } });
  await press(page, 'Using teleprompter glass?');
  await page.waitForSelector('[role=dialog]');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Turn on Mirror');
  await page.keyboard.press('Enter');
  assert.equal(await setting(page, 'mirror'), true);
  assert.equal(await setting(page, 'flip'), false);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Mirror is on');
  await page.keyboard.press('Escape');
  await until(page, () => document.activeElement.textContent === 'Using teleprompter glass?');
  assert.equal(await isOn(page, 'Mirror'), true);
  assert.equal(await isOn(page, 'Flip'), false);

  await press(page, 'Using teleprompter glass?');
  await page.waitForSelector('[role=dialog]');
  assert.equal(await visible(page, 'Mirror is on'), true, 'it knows it when it opens again');
});

test('the glass guide follows the settings while it is open', async (t) => {
  const { page } = await openScript(t);
  await press(page, 'Using teleprompter glass?');
  await page.waitForSelector('[role=dialog]');
  await set(page, 'mirror', true);
  assert.equal(await visible(page, 'Mirror is on'), true);
  await set(page, 'flip', true);
  assert.equal(await visible(page, 'Turn on Mirror'), true);
});

onBoth('a script without text offers to add it', async (t, size) => {
  const { page, id } = await openScript(t, { size, text: ' \n ' });
  assert.ok((await textOf(page)).includes('This script is empty'));
  assert.equal(await visible(page, 'Start'), false);
  assert.equal(await page.$('.preview'), null);
  await (await page.waitForSelector('.startbar .primary')).click();
  await until(page, (id) => location.hash === `#/script/${id}/edit`, id);
  await page.type('#f-text', 'Now it has some.');
  await page.keyboard.press('Escape');
  await previewed(page);
  assert.equal(await visible(page, 'Start'), true);
});

test('a script whose text is taken out or put in elsewhere changes what it offers', async (t) => {
  const { page, id } = await openScript(t);
  await update(page, id, { text: '' });
  assert.equal(await visible(page, 'Start'), false);
  await update(page, id, { text: 'Back again' });
  await previewed(page);
  assert.equal(await visible(page, 'Start'), true);
});

/** Whether the button can be pressed where it is, whole. */
const isInReach = (page, name) =>
  page.evaluate(
    (element) => {
      const { left, right, top, bottom } = element.getBoundingClientRect();
      const nav = document.getElementById('nav').getBoundingClientRect();
      const end = nav.top > 0 ? nav.top : innerHeight;
      const on = [top + 4, bottom - 4].every((y) => element.contains(document.elementFromPoint((left + right) / 2, y)));
      return on && top >= 0 && bottom <= end;
    },
    name,
  );

test('Start stays visible above the menu on a phone', async (t) => {
  const { page, id } = await openScript(t, { size: PHONE });
  const start = await button(page, 'Start');
  const height = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  assert.ok(height > 600, 'the page is longer than the window');
  for (const y of [0, height / 2, height]) {
    await page.evaluate((y) => scrollTo(0, y), y);
    assert.equal(await isInReach(page, start), true, `at ${y}`);
  }
  // It does not cover what gets the focus, and a message does not cover it.
  await page.evaluate(() => {
    scrollTo(0, 0);
    document.querySelector('[data-key=glass]').focus();
  });
  assert.equal(await isInReach(page, await page.$('[data-key=glass]')), true);
  await page.evaluate(async () => (await import('./js/ui/toast.js')).toast('Copied'));
  await page.waitForSelector('.toast');
  await wait(300);
  assert.equal(await isInReach(page, start), true);

  await start.click();
  await until(page, (id) => location.hash === `#/script/${id}/screen/play`, id);
});

test('in a window with little height Start is under the title and leaves room for the rest', async (t) => {
  const { page } = await openScript(t, { size: { width: 568, height: 320, isMobile: true, hasTouch: true } });
  const start = await button(page, 'Start');
  assert.equal(await isInReach(page, start), true);
  await page.evaluate(() => scrollTo(0, 500));
  assert.ok((await start.evaluate((el) => el.getBoundingClientRect().bottom)) < 0, 'it goes up with the page');
});

test('on a phone held sideways the keyboard reaches Start before the settings, as it is drawn', async (t) => {
  const { page } = await openScript(t, { size: SIDEWAYS });
  await (await button(page, 'Edit text')).focus();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.role), 'tab');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Start');
});

test('in a narrow window of a computer the text has room, and Start is in reach', async (t) => {
  const { page } = await openScript(t, { size: { width: 900, height: 560 } });
  assert.ok((await page.$eval('.reading', (text) => text.offsetWidth)) > 400);
  for (const y of [0, 300, 9999]) {
    await page.evaluate((y) => scrollTo(0, y), y);
    assert.equal(await isInReach(page, await button(page, 'Start')), true, `at ${y}`);
  }
});

test('on a computer the settings stay beside a long text, and Start is always visible', async (t) => {
  const { page } = await openScript(t, { text: `${TEXT}\n`.repeat(8), size: { width: 1280, height: 600 } });
  const start = await button(page, 'Start');
  const height = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  assert.ok(height > 1000);
  for (const y of [0, height / 2, height]) {
    await page.evaluate((y) => scrollTo(0, y), y);
    assert.equal(await isInReach(page, start), true, `at ${y}`);
  }
  // The rest of the settings are reached inside the panel.
  await page.$eval('[data-key=glass]', (link) => link.focus());
  assert.equal(await isInReach(page, await page.$('[data-key=glass]')), true);
});

test('with a finger on the preview the page scrolls', async (t) => {
  const { page } = await openScript(t, { size: PHONE });
  const { x, y } = await page.$eval('.preview', (el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  });
  const finger = await page.touchscreen.touchStart(x, y);
  for (let i = 1; i <= 10; i += 1) await finger.move(x, y - i * 15);
  await finger.end();
  await until(page, () => scrollY > 50);
  assert.equal(await place(page), 0);
});

onBoth('Back goes to Home or Library, wherever I came from', async (t, size) => {
  const { page, id } = await openScript(t, { size });
  const crumb = () => page.$eval('.crumb', (link) => link.textContent);
  const at = (hash) => until(page, (hash) => location.hash === hash, hash);
  assert.equal(await crumb(), 'Library');
  await page.click('.crumb');
  await at('#/library');

  await go(page, '/');
  await go(page, `/script/${id}/screen`);
  assert.equal(await crumb(), 'Home');
  // The prompter and Edit come back to the same page, which still knows it.
  await go(page, `/script/${id}/screen/play`);
  await page.waitForSelector('.prompter');
  await page.keyboard.press('Escape');
  await at(`#/script/${id}/screen`);
  assert.equal(await crumb(), 'Home');
  await wait(400); // a tap right after a full screen closes is taken for the second half of the one that closed it
  await press(page, 'Edit text');
  await at(`#/script/${id}/edit`);
  await page.keyboard.press('Escape');
  await at(`#/script/${id}/screen`);
  assert.equal(await crumb(), 'Home');
  await page.click('.crumb');
  await at('#/');

  await go(page, '/settings');
  await go(page, `/script/${id}/screen`);
  assert.equal(await crumb(), 'Library');
});

test('changing the speed moves the preview for 3 s, and then it is as before', async (t) => {
  const { page } = await openScript(t);
  await set(page, 'size', 60);
  await wait(300);
  assert.equal(await place(page), 0, 'only the speed moves it');
  await press(page, 'Raise speed');
  await until(page, () => /-?\d/.test(document.querySelector('.copy').style.transform));
  await wait(1500);
  assert.ok((await place(page)) > 20);
  await wait(2000);
  assert.equal(await place(page), 0);
  await wait(300);
  assert.equal(await place(page), 0);
});

test('with less motion the preview stays still', async (t) => {
  const { page } = await openScript(t);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await press(page, 'Raise speed');
  await wait(800);
  assert.equal(await place(page), 0);
});

test('a text that changes while the preview moves keeps its place', async (t) => {
  const { page, id } = await openScript(t, { settings: { speed: 99 } });
  const atMarker = () =>
    page.evaluate(() => {
      const middle = ({ top, bottom }) => (top + bottom) / 2;
      const marker = middle(document.querySelector('.marker').getBoundingClientRect());
      const words = [...document.querySelectorAll('.copy p')].flatMap(({ firstChild }) =>
        [...firstChild.data.matchAll(/\S+/g)].map(({ 0: word, index }) => {
          const range = document.createRange();
          range.setStart(firstChild, index);
          range.setEnd(firstChild, index + word.length);
          return { word, distance: Math.abs(middle(range.getBoundingClientRect()) - marker) };
        }),
      );
      const nearest = Math.min(...words.map(({ distance }) => distance));
      return words.filter(({ distance }) => distance < nearest + 1).map(({ word }) => word);
    });
  await set(page, 'speed', 100);
  await wait(1300);
  await set(page, 'speed', 1); // almost still, and away from the beginning
  const before = await atMarker();
  assert.ok(!before.includes('word0'));
  await page.$eval('.preview .copy', (copy) => (copy.mine = true));
  await update(page, id, { title: 'New title', text: `A paragraph more\nand another\n${TEXT}` });
  assert.deepEqual(await atMarker(), before);
  assert.ok(await page.$eval('.preview .copy', (copy) => copy.mine), 'the page was not drawn again');
  assert.match(await page.$eval('.reading', (text) => text.textContent), /A paragraph more/);
  assert.equal(await page.$eval('h1', (title) => title.textContent), 'New title');
  assert.match(await page.title(), /^New title/);
});

test('it follows what another tab writes, deletes and brings back', async (t) => {
  const app = await openScript(t);
  const { page, id } = app;
  const other = await openTab(app);
  await update(other, id, { text: 'Written in the other tab' });
  await page.bringToFront();
  await until(page, () => document.querySelector('.reading').textContent === 'Written in the other tab');
  assert.deepEqual(await page.$$eval('.preview .copy p', (all) => all.map((p) => p.textContent)), ['Written in the other tab']);
  await call(other, 'markDeleted', [id], 'other');
  await until(page, () => document.querySelector('h1').textContent === "This script isn't on this device");
  await call(other, 'restoreDeleted', [id]);
  await previewed(page);
});

test('opening a script notes when, once, and does not count as editing it', async (t) => {
  const long = 1_700_000_000_000;
  const { page, id } = await openScript(t, {
    scripts: [{ title: 'Old', text: TEXT, edited: long, opened: long, lastMode: null }],
  });
  const now = await page.evaluate(() => Date.now());
  let saved;
  for (let i = 0; i < 50 && (saved = await stored(page, id, 'opened', 'lastMode', 'edited'))[1] === null; i += 1) await wait(50);
  const [opened, lastMode, edited] = saved;
  assert.ok(now - opened < 10_000);
  assert.equal(lastMode, 'screen');
  assert.equal(edited, long);

  // Drawing the page again is not opening it.
  await set(page, 'lang', 'es');
  await previewed(page);
  await wait(300);
  assert.deepEqual(await stored(page, id, 'opened'), [opened]);
});

test('a visit that could not be noted gives no warning, and is stored with the next change', async (t) => {
  const app = await startApp(t, { path: '#/library', scripts: [{ title: 'Opening', text: TEXT, opened: 1 }] });
  const { page } = app;
  const [{ id }] = await call(page, 'allScripts');
  const warned = () => page.$eval('.storage-line', (line) => line.checkVisibility());
  await failWrites(page, true);
  await go(page, `/script/${id}/screen`);
  await previewed(page);
  await wait(500);
  assert.deepEqual(await stored(page, id, 'opened', 'lastMode'), [1, null], 'it was not stored');
  assert.equal(await warned(), false);
  await go(page, '/library');
  assert.equal(await warned(), false);

  // Words are another thing.
  await go(page, `/script/${id}/screen`);
  await update(page, id, { text: 'Words that matter' });
  await until(page, () => document.querySelector('.storage-line').checkVisibility());
  await failWrites(page, false);
  await press(page, 'Try again');
  await until(page, () => !document.querySelector('.storage-line').checkVisibility());
  const [opened, lastMode, text] = await stored(page, id, 'opened', 'lastMode', 'text');
  assert.ok(opened > 1);
  assert.deepEqual([lastMode, text], ['screen', 'Words that matter']);
});

test('the text is shown as text, in its language', async (t) => {
  const text = 'Uno <b>dos</b>\n\n  \nTres';
  const { page } = await openScript(t, { scripts: [{ title: '<i>Hola</i>', text, lang: 'es' }] });
  assert.equal(await page.$eval('h1', (title) => title.textContent), '<i>Hola</i>');
  assert.deepEqual(await page.$$eval('.reading p', (all) => all.map((p) => p.textContent)), ['Uno <b>dos</b>', 'Tres']);
  assert.deepEqual(await page.$$eval('h1, .reading, .preview .copy', (all) => all.map((el) => el.lang)), ['es', 'es', 'es']);
});

test('a text with more lines than a call can take opens, and starts', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  const id = await page.evaluate(async () => {
    const { createScript } = await import('./js/store.js');
    return (await createScript({ title: 'A list', text: 'uno\n'.repeat(130_000) })).id;
  });
  const waiting = { timeout: 25_000 };
  await go(page, `/script/${id}/screen`);
  await page.waitForFunction(() => document.querySelectorAll('.reading p').length === 130_000, waiting);
  await go(page, `/script/${id}/screen/play`);
  await page.waitForFunction(() => document.querySelectorAll('#full .copy p').length === 130_000, waiting);
});

test('an element takes any number of children', async (t) => {
  const { page } = await startApp(t);
  const count = await page.evaluate(async () => {
    const { h } = await import('./js/dom.js');
    return h('p', null, Array(200_000).fill('a')).childNodes.length;
  });
  assert.equal(count, 200_000);
});

for (const [name, paragraphs] of [['one paragraph', 1], ['500 paragraphs', 500]]) {
  test(`10,000 words in ${name} do not make the page slow`, async (t) => {
    const each = 10_000 / paragraphs;
    const long = Array.from({ length: paragraphs }, (_, i) => numbered(each, i * each)).join('\n');
    const { page, ids } = await openScript(t, {
      scripts: [
        { title: 'Short', text: TEXT },
        { title: 'Long', text: long },
      ],
    });
    await wait(800); // a new Chrome stops for a moment the first time it draws a page like this
    const times = await page.evaluate(async (id) => {
      const { go } = await import('./js/navigation.js');
      const { setSetting } = await import('./js/settings.js');
      const { updateScript, getScript } = await import('./js/store.js');
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
      const timed = async (work) => {
        await frame();
        const start = performance.now();
        work();
        await frame();
        return Math.round(performance.now() - start);
      };
      const opening = await timed(() => go(`/script/${id}/screen`));
      const width = await timed(() => setSetting('width', 60));
      const size = await timed(() => setSetting('size', 70));
      const nothing = await timed(() => updateScript(id, { opened: 1 }));
      const text = await timed(() => updateScript(id, { text: `${getScript(id).text} more` }));
      return { opening, width, size, nothing, text };
    }, ids[1]);
    t.diagnostic(JSON.stringify(times));
    assert.ok(times.opening < 400, `opening took ${times.opening} ms`);
    assert.ok(times.text < 400, `a new text took ${times.text} ms`);
    for (const work of ['width', 'size', 'nothing']) assert.ok(times[work] < 200, `${work} took ${times[work]} ms`);
  });
}

// ---- the two modes ----

const hash = (page) => page.evaluate(() => location.hash);
const at = (page, path) =>
  until(page, (path) => location.hash === `#${path}` && !document.querySelector('[aria-busy=true]'), path);
const step = (page) => page.evaluate(() => history.state.index);
const back = (page) => page.evaluate(() => history.back());
const shown = (page, selector) =>
  page.evaluate((selector) => document.querySelector(selector)?.checkVisibility() ?? false, selector);
const says = async (page, text) => (await textOf(page)).includes(text);
const waitFor = (page, text) => until(page, (text) => document.querySelector('main').innerText.includes(text), text);
const focused = (page) => page.evaluate(() => document.activeElement.dataset.key ?? document.activeElement.tagName);
const click = async (page, key) => (await page.waitForSelector(`main [data-key="${key}"]`, { visible: true })).click();
const lastMode = async (page, id) => [
  (await call(page, 'getScript', id)).lastMode,
  await page.evaluate(async () => (await import('./js/settings.js')).getSettings().lastMode),
];

/** Calls recordings.js or undo.js in a page. The promise of an Undo ends when it is over: it is not waited for. */
const rec = (page, name, ...args) =>
  page.evaluate(async (name, args) => (await import('./js/recordings.js'))[name](...args), name, args);
const remove = (page, id) =>
  page.evaluate(async (id) => void (await import('./js/undo.js')).removeRecording(id), id);

/** From then on, the sounds that the page makes ready are in `window.sounds`. */
const spySounds = (page) =>
  page.evaluate(() => {
    window.sounds = [];
    window.Audio = class extends window.Audio {
      constructor(...args) {
        super(...args);
        window.sounds.push(this);
      }
    };
  });
const sounding = (page) => page.evaluate(() => window.sounds.filter((sound) => !sound.paused).length);
const untilSounding = (page, count) =>
  until(page, (count) => window.sounds.filter((sound) => !sound.paused).length === count, count);

/**
 * Opens a script in your ear, coming from the library.
 *
 * @param {object} [options]
 * @param {object | null} [options.recording] the current one, as `saveRecording` takes it; null for none
 * @param {object | null} [options.waiting] the one that waits
 */
async function openEar(t, { recording = { seconds: 3 }, waiting = null, text = TEXT, title = 'Opening', ...rest } = {}) {
  const app = await startApp(t, { path: '#/library', scripts: [{ title, text }], ...rest });
  const { page } = app;
  const [{ id }] = await call(page, 'allScripts');
  const current = recording && (await saveRecording(page, id, recording));
  const other = waiting && (await saveRecording(page, id, { state: 'waiting', ...waiting }));
  await spySounds(page);
  await go(page, `/script/${id}/ear`);
  return { ...app, id, current, waiting: other };
}
const loaded = (page) => page.waitForSelector('[data-key=position]', { visible: true, timeout: 5000 });

onBoth('each mode has its own panel, and the one that is chosen is remembered', async (t, size) => {
  const { page, id } = await openScript(t, { size });
  assert.equal(await page.$eval('[role=tab][aria-selected=true]', (tab) => tab.dataset.key), 'tab-screen');
  await click(page, 'tab-ear');
  assert.equal(await hash(page), `#/script/${id}/ear`);
  assert.ok(await says(page, 'Read it aloud once'));
  assert.ok(await says(page, 'word0 word1'), 'the text is still there');
  assert.equal(await page.$('.preview'), null);
  assert.equal(await page.$eval('[role=tabpanel]', (panel) => document.getElementById(panel.getAttribute('aria-labelledby')).dataset.key), 'tab-ear');
  assert.deepEqual(await lastMode(page, id), ['ear', 'ear']);

  await go(page, '/library');
  await click(page, `script-${id}`);
  await at(page, `/script/${id}/ear`);
  // One that was never opened follows the last one of the app.
  const other = await create(page, { title: 'Other', text: TEXT });
  await go(page, `/script/${other}`);
  await at(page, `/script/${other}/ear`);

  await click(page, 'tab-screen');
  await previewed(page);
  assert.deepEqual(await lastMode(page, other), ['screen', 'screen']);
  assert.deepEqual((await lastMode(page, id))[0], 'ear');
});

test('both halves of the switch always say what they are', async (t) => {
  const { page } = await openScript(t, { size: { ...PHONE, width: 320 }, settings: { lang: 'es' } });
  const tabs = await page.$$eval('[role=tablist] [role=tab]', (all) =>
    all.map((tab) => [tab.innerText.split(/\s*\n\s*/), tab.scrollWidth <= tab.clientWidth, tab.offsetHeight >= 44]),
  );
  assert.deepEqual(tabs, [
    [['Al oído', 'Escuchas tu propia voz'], true, true],
    [['En pantalla', 'Lees el texto que avanza'], true, true],
  ]);
});

test('everything about a recording fits in a window of 320 px', async (t) => {
  const { page, id } = await openEar(t, {
    size: { ...PHONE, width: 320 },
    settings: { lang: 'es' },
    recording: { seconds: 620, cut: true, text: 'otras palabras' },
  });
  const look = async (where) =>
    assert.deepEqual([...(await smallControls(page)), ...(await cutOff(page))], [], where);
  await loaded(page);
  await look('ready');
  await saveRecording(page, id, { seconds: 600, state: 'waiting' });
  await page.waitForSelector('.take');
  await look('two takes');
});

test('Back never replays a change of mode', async (t) => {
  const { page, id } = await openScript(t);
  const before = await step(page);
  for (const mode of ['ear', 'screen', 'ear']) {
    await click(page, `tab-${mode}`);
    assert.equal(await hash(page), `#/script/${id}/${mode}`);
  }
  assert.equal(await step(page), before);
  await back(page);
  await at(page, '/library');
  await page.evaluate(() => history.forward());
  await at(page, `/script/${id}/ear`);
});

test('the arrows move between the modes, and Tab goes on to the panel', async (t) => {
  const { page, id } = await openScript(t);
  await page.focus('[data-key=tab-screen]');
  await page.keyboard.press('ArrowLeft');
  assert.deepEqual([await hash(page), await focused(page)], [`#/script/${id}/ear`, 'tab-ear']);
  await page.keyboard.press('ArrowRight');
  assert.deepEqual([await hash(page), await focused(page)], [`#/script/${id}/screen`, 'tab-screen']);
  const tabs = () => page.$$eval('[role=tab]', (all) => all.map((tab) => [tab.tabIndex, tab.ariaSelected]));
  assert.deepEqual(await tabs(), [[-1, 'false'], [0, 'true']]);
  await page.keyboard.press('Tab');
  assert.equal(await focused(page), 'speed-less');
  await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  await page.keyboard.up('Shift');
  assert.equal(await focused(page), 'tab-screen');
});

test('the arrows of the browser, as Alt and left to go back, are not of the modes', async (t) => {
  const { page, id } = await openScript(t);
  await page.focus('[data-key=tab-screen]');
  for (const held of ['altKey', 'ctrlKey', 'metaKey']) {
    const untouched = await page.evaluate(
      (held) =>
        document.activeElement.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowLeft', [held]: true, bubbles: true, cancelable: true }),
        ),
      held,
    );
    assert.equal(untouched, true, `${held} is left to the browser`);
    assert.deepEqual([await hash(page), await focused(page)], [`#/script/${id}/screen`, 'tab-screen'], held);
  }
});

test('an address without a mode opens in the last one, whoever wrote it', async (t) => {
  const { page, url, id } = await openEar(t);
  await page.goto('about:blank');
  await page.goto(`${url}#/script/${id}`);
  await at(page, `/script/${id}/ear`);
  // By hand, over the page itself: nothing new to show.
  await page.evaluate((id) => (location.hash = `#/script/${id}`), id);
  await at(page, `/script/${id}/ear`);
  await go(page, '/library');
  await back(page);
  await at(page, `/script/${id}/ear`);
});

test('the link of the sidebar to the script that is open goes to its beginning', async (t) => {
  const { page, id } = await openEar(t, { text: `${TEXT}\n`.repeat(8) });
  const before = await step(page);
  await page.evaluate(() => scrollTo(0, 500));
  await page.click(`[data-key="recent-${id}"]`);
  await until(page, () => scrollY === 0);
  assert.deepEqual([await hash(page), await step(page)], [`#/script/${id}/ear`, before]);
});

test('Done in Edit returns to the mode it came from', async (t) => {
  const { page, id } = await openEar(t);
  const before = await step(page);
  for (const [mode, act] of [
    ['ear', () => click(page, 'done')],
    ['ear', () => page.keyboard.press('Escape')],
    ['ear', () => click(page, 'crumb')],
    ['screen', () => click(page, 'done')],
  ]) {
    await click(page, `tab-${mode}`);
    await click(page, 'edit');
    await at(page, `/script/${id}/edit`);
    await act();
    await at(page, `/script/${id}/${mode}`);
    assert.equal(await step(page), before);
  }
  // From anywhere else, to the last one it was used in.
  await click(page, 'tab-ear');
  await go(page, '/library');
  await go(page, `/script/${id}/edit`);
  await click(page, 'done');
  await at(page, `/script/${id}/ear`);
});

test('Ctrl + Enter in Edit films on screen, and Exit lands there without a step more', async (t) => {
  const { page, id } = await openEar(t);
  const before = await step(page);
  await click(page, 'edit');
  await at(page, `/script/${id}/edit`);
  await page.keyboard.down('Control');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Control');
  await page.waitForSelector('.prompter');
  await page.keyboard.press('Escape');
  await at(page, `/script/${id}/screen`);
  assert.equal(await step(page), before);
  await back(page);
  await at(page, '/library');
});

test('the remote starts the mode on screen', async (t) => {
  const { page, id } = await openEar(t);
  await loaded(page);
  await page.keyboard.press('Enter');
  await at(page, `/script/${id}/ear/play`);
  await go(page, `/script/${id}/screen`);
  await wait(900); // until then it may be the second press of a double one, that closed the full screen
  await page.keyboard.press('Enter');
  await page.waitForSelector('.prompter');
});

test('after touching the bar of the recording, the buttons of a remote still work', async (t) => {
  const { page, id } = await openEar(t);
  await loaded(page);
  await click(page, 'position');
  assert.equal(await focused(page), 'position');
  await page.keyboard.press('Enter');
  await at(page, `/script/${id}/ear/play`);
});

// ---- in your ear ----

onBoth('a text without a recording says how to record it', async (t, size) => {
  const { page, id } = await openEar(t, { size, recording: null });
  assert.ok(await says(page, 'Read it aloud once'));
  assert.ok(await says(page, 'Take your earbuds out'));
  assert.equal(await visible(page, 'Use an audio file'), true);
  assert.equal(await visible(page, 'Start'), false);
  assert.equal(await visible(page, 'Listen'), false);
  await page.keyboard.press('Enter');
  await wait(200);
  assert.equal(await hash(page), `#/script/${id}/ear`, 'the remote has nothing to start');
  await press(page, 'Record your voice');
  await at(page, `/script/${id}/record`);
});

onBoth('a recording is ready to listen to and to film with', async (t, size) => {
  const { page, id } = await openEar(t, { size, recording: { seconds: 72 } });
  await loaded(page);
  assert.ok(await says(page, 'Your recording'));
  assert.deepEqual(await page.$$eval('.times span', (all) => all.map((each) => each.textContent)), ['0:00', '1:12']);
  assert.equal(await page.$eval('[data-key=position]', (bar) => bar.getAttribute('aria-valuetext')), '0 seconds of 1 minute 12 seconds');
  assert.ok(await says(page, 'Listening speed'));
  assert.ok(await says(page, 'Put your earbuds in before you start'));
  assert.equal(await says(page, 'You changed the text'), false);
  assert.equal(await says(page, 'The recording stopped'), false);
  assert.equal(await says(page, "won't play"), false);
  assert.equal(await isInReach(page, await button(page, 'Start')), true);
  await press(page, 'Start');
  await at(page, `/script/${id}/ear/play`);
  await go(page, `/script/${id}/ear`);
  await wait(400); // sooner it is the second click of a double one
  await press(page, 'Record again');
  await at(page, `/script/${id}/record`);
});

test('what to know the first time is there until something was filmed in your ear', async (t) => {
  const { page, id } = await openEar(t);
  const FIRST = ['First time? Listen once without speaking.', 'Film with another device.'];
  for (const text of FIRST) assert.ok(await says(page, text), text);
  await go(page, '/library');
  await set(page, 'usedEar', true);
  await go(page, `/script/${id}/ear`);
  for (const text of FIRST) assert.equal(await says(page, text), false, text);
  assert.ok(await says(page, 'Put your earbuds in before you start'));
});

test('Listen plays here and leaving stops it', async (t) => {
  const { page, id } = await openEar(t, { recording: { seconds: 20 } });
  const ways = {
    'another page': () => go(page, '/library'),
    'the other mode': () => click(page, 'tab-screen'),
    Edit: () => click(page, 'edit'),
    'another language': async () => set(page, 'lang', 'es'),
  };
  for (const [name, leave] of Object.entries(ways)) {
    await go(page, `/script/${id}/ear`);
    await loaded(page);
    await click(page, 'listen');
    await untilSounding(page, 1);
    await until(page, () => /^0:0[1-9]$/.test(document.querySelector('.times span').textContent));
    assert.equal(await page.$eval('[data-key=listen]', (each) => each.ariaLabel), 'Pause');
    assert.equal(await hash(page), `#/script/${id}/ear`);
    const played = await page.evaluateHandle(() => window.sounds.at(-1));
    await leave();
    await untilSounding(page, 0).catch(() => assert.fail(`${name} does not stop it`));
    assert.equal(await played.evaluate((sound) => sound.hasAttribute('src')), false, `${name} lets go of it`);
    if (name === 'the other mode') await click(page, 'tab-ear');
    assert.equal(await sounding(page), 0);
  }
});

test('Listen pauses and goes on, and at the end it is as at the beginning', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 2 } });
  const name = () => page.$eval('[data-key=listen]', (each) => each.ariaLabel);
  await loaded(page);
  assert.equal(await name(), 'Listen');
  await page.focus('[data-key=listen]');
  await page.keyboard.press('Space');
  await until(page, () => document.querySelector('[data-key=position]').valueAsNumber > 0.4);
  await page.keyboard.press('Space');
  await page.waitForSelector('[data-key=listen][aria-label=Listen]');
  assert.equal(await sounding(page), 0);
  const at = await page.$eval('[data-key=position]', (bar) => bar.valueAsNumber);
  assert.ok(at > 0.4, `it stays where it was, not at ${at}`);
  await page.keyboard.press('Space');
  await until(page, () => window.sounds.at(-1).paused && document.querySelector('[data-key=position]').value === '0');
  assert.equal(await name(), 'Listen');
  assert.equal(await focused(page), 'listen');
});

test('while it loads it says so, the text can be read, and a tap on Listen is not lost', async (t) => {
  const { page, id } = await openEar(t, { recording: null });
  await saveRecording(page, id, { seconds: 5 });
  await page.waitForSelector('[data-key=listen]');
  await go(page, '/library');
  // From here on, a sound does not begin to load until it is let.
  await page.evaluate(() => {
    const { get, set } = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
    window.held = [];
    Object.defineProperty(HTMLMediaElement.prototype, 'src', {
      configurable: true,
      get,
      set(address) {
        window.held.push(() => set.call(this, address));
      },
    });
  });
  await go(page, `/script/${id}/ear`);
  await until(page, () => window.held.length === 1);
  assert.ok(await says(page, 'Loading'));
  assert.ok(await says(page, 'word0 word1'));
  assert.equal(await shown(page, '[data-key=position]'), false, 'there is nowhere to jump to yet');
  await click(page, 'listen');
  await page.evaluate(() => window.held.forEach((letGo) => letGo()));
  await loaded(page);
  assert.equal(await says(page, 'Loading'), false);
  await untilSounding(page, 1);
});

test('the arrows move the bar with the keyboard', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 60 } });
  await loaded(page);
  await page.focus('[data-key=position]');
  const state = () =>
    page.evaluate(() => {
      const bar = document.querySelector('[data-key=position]');
      return [bar.valueAsNumber, bar.ariaValueText, document.querySelector('.times span').textContent, window.sounds[0].currentTime];
    });
  const min = '1 minute';
  for (const [key, seconds, spoken, seen] of [
    ['ArrowRight', 5, '5 seconds', '0:05'],
    ['ArrowUp', 10, '10 seconds', '0:10'],
    ['ArrowLeft', 5, '5 seconds', '0:05'],
    ['ArrowDown', 0, '0 seconds', '0:00'],
    ['ArrowLeft', 0, '0 seconds', '0:00'],
    ['End', 60, min, '1:00'],
    ['Home', 0, '0 seconds', '0:00'],
  ]) {
    await page.keyboard.press(key);
    assert.deepEqual(await state(), [seconds, `${spoken} of ${min}`, seen, seconds], key);
  }
  assert.equal(await sounding(page), 0, 'moving it does not play it');
});

for (const [name, size] of Object.entries({ 'a finger': PHONE, 'the mouse': COMPUTER })) {
  test(`the bar is moved with ${name}, and the sound goes on from there`, async (t) => {
    const { page } = await openEar(t, { size, recording: { seconds: 40 } });
    await loaded(page);
    await click(page, 'listen');
    await untilSounding(page, 1);
    const { x, y } = await page.$eval('[data-key=position]', (bar) => {
      const { left, top, width, height } = bar.getBoundingClientRect();
      return { x: left + width * 0.75, y: top + height / 2, height };
    });
    if (size === PHONE) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    await until(page, () => window.sounds[0].currentTime > 29);
    const time = await page.evaluate(() => window.sounds[0].currentTime);
    assert.ok(time < 32, `${time} s`);
    assert.equal(await sounding(page), 1);
    await until(page, () => /^0:3\d$/.test(document.querySelector('.times span').textContent));
  });
}

test('without a wave the bar is a plain one, and it works the same', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 40, wave: null } });
  await loaded(page);
  const lines = await page.$$eval('.wave path', (all) => all.map((path) => path.getAttribute('d').match(/M/g).length));
  assert.deepEqual(lines, [1, 1]);
  await page.focus('[data-key=position]');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(() => window.sounds[0].currentTime), 4, 'a tenth of a short one');
});

test('a sound in which nothing can jump has its time, and no bar', async (t) => {
  const { page, id } = await openEar(t, { recording: { seconds: 5 } });
  await go(page, '/library');
  await page.evaluate(() => {
    Object.defineProperty(HTMLMediaElement.prototype, 'seekable', { value: { length: 0 }, configurable: true });
  });
  await go(page, `/script/${id}/ear`);
  await until(page, () => window.sounds.at(-1).readyState > 0);
  await click(page, 'listen');
  await until(page, () => /^0:0[1-9]$/.test(document.querySelector('.times span').textContent));
  assert.equal(await shown(page, '[data-key=position]'), false);
  assert.equal(await shown(page, '.wave'), false);
});

test('the listening speed belongs to the recording, and changing it does not cut the sound', async (t) => {
  const { page, id, current } = await openEar(t, { recording: { seconds: 20 } });
  const speeds = () => page.evaluate(() => [document.querySelector('.stepper output').textContent, window.sounds.at(-1).playbackRate]);
  await loaded(page);
  await click(page, 'listen');
  await untilSounding(page, 1);
  await page.focus('[data-key=ear-speed-less]');
  await page.keyboard.press('Tab'); // Enter is for the button only if the keyboard went to it
  assert.deepEqual(await speeds(), ['1.0×', 1]);
  await page.keyboard.press('Enter');
  assert.deepEqual(await speeds(), ['1.1×', 1.1]);
  assert.equal(await focused(page), 'ear-speed-more');
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('Enter');
  assert.deepEqual(await speeds(), ['1.5×', 1.5]);
  await page.focus('[data-key=ear-speed-less]');
  for (let i = 0; i < 12; i += 1) await page.keyboard.press('Enter');
  assert.deepEqual(await speeds(), ['0.6×', 0.6]);
  assert.deepEqual([await sounding(page), await page.evaluate(() => window.sounds.length)], [1, 1]);
  await until(page, async (id) => (await import('./js/recordings.js')).getRecording(id).speed === 0.6, current);

  await set(page, 'lang', 'es');
  assert.deepEqual(await speeds(), ['0,6×', 0.6]);
  assert.equal((await page.$eval('main', (main) => main.innerText)).includes('Velocidad de escucha'), true);
  await go(page, `/script/${id}/screen`);
  await go(page, `/script/${id}/ear`);
  assert.deepEqual(await speeds(), ['0,6×', 0.6]);
});

test('editing the text in another tab shows the warning without stopping the sound', async (t) => {
  const app = await openEar(t, { recording: { seconds: 30 }, text: `${TEXT}\n`.repeat(8) });
  const { page, id, current } = app;
  const other = await openTab(app);
  await page.bringToFront();
  await loaded(page);
  await click(page, 'listen');
  await untilSounding(page, 1);
  await page.focus('[data-key=position]');
  await page.evaluate(() => scrollTo(0, 300));
  await update(other, id, { text: 'Other words' });
  await waitFor(page, 'You changed the text after recording');
  assert.ok(await says(page, 'Other words'));
  assert.deepEqual([await sounding(page), await page.evaluate(() => window.sounds.length)], [1, 1]);
  assert.equal(await focused(page), 'position');
  assert.equal(await visible(page, 'Start'), true, 'it never blocks Start');

  await update(other, id, { text: ` ${TEXT.replace('word3', 'word3  ')}\n`.repeat(8) });
  await until(page, () => !document.querySelector('main').innerText.includes('You changed the text'));

  // Only spaces were added, so it is the same length again and the scroll has to stay.
  await page.evaluate(() => scrollTo(0, 300));
  await rec(other, 'setSpeed', current, 1.3);
  await until(page, () => document.querySelector('.stepper output').textContent === '1.3×');
  assert.equal(await page.evaluate(() => window.sounds[0].playbackRate), 1.3, 'it is heard at the new speed too');
  assert.equal(await page.evaluate(() => scrollY), 300);
  assert.deepEqual([await sounding(page), await focused(page)], [1, 'position']);

  // Nor does taking all of it out: the recording is still here.
  await update(other, id, { text: '' });
  await waitFor(page, 'This recording has no text yet');
  assert.deepEqual([await sounding(page), await page.evaluate(() => window.sounds.length)], [1, 1]);
});

onBoth('a recording without text plays, and offers to add it', async (t, size) => {
  const { page, id } = await openEar(t, { size, text: '' });
  await loaded(page);
  assert.ok(await says(page, 'This recording has no text yet'));
  assert.ok(await says(page, "Reverb doesn't write it for you"));
  assert.equal(await visible(page, 'Start'), true);
  await click(page, 'add-text');
  await at(page, `/script/${id}/edit`);
  await go(page, `/script/${id}/screen`);
  assert.ok(await says(page, 'On screen needs the text'));
  assert.equal(await visible(page, 'Start'), false);
  await page.keyboard.press('Enter');
  await wait(200);
  assert.equal(await hash(page), `#/script/${id}/screen`);
  await click(page, 'start');
  await at(page, `/script/${id}/edit`);
});

onBoth('an empty script offers the same in the two modes', async (t, size) => {
  const { page, id } = await openEar(t, { size, recording: null, text: '' });
  for (const mode of ['ear', 'screen']) {
    await go(page, `/script/${id}/${mode}`);
    assert.ok(await says(page, 'Add text, or record your voice.'));
    assert.equal(await visible(page, 'Start'), false);
    await press(page, 'Record your voice');
    await at(page, `/script/${id}/record`);
    await go(page, `/script/${id}/${mode}`);
    await wait(400); // sooner it would be the second tap of a double one
    await click(page, 'start');
    await at(page, `/script/${id}/edit`);
  }
});

/** What was saved as a file, instead of saving it. */
const catchFiles = (page) =>
  page.evaluate(() => {
    window.files = [];
    HTMLAnchorElement.prototype.click = function () {
      window.files.push(this.download);
    };
  });

onBoth("one that won't play says so, and can be saved or recorded again", async (t, size) => {
  const { page, id } = await openEar(t, { size, recording: null, title: 'Mi mesa: hoy' });
  await saveBroken(page, id);
  await waitFor(page, "This recording won't play in this browser.");
  assert.equal(await visible(page, 'Start'), false);
  assert.equal(await visible(page, 'Listen'), false);
  await page.keyboard.press('Enter');
  await wait(200);
  assert.equal(await hash(page), `#/script/${id}/ear`);
  await catchFiles(page);
  await press(page, 'Save recording as a file');
  await until(page, () => window.files.length > 0);
  assert.deepEqual(await page.evaluate(() => window.files), ['Mi mesa hoy.m4a']);
  await click(page, 'start');
  await at(page, `/script/${id}/record`);
});

test('one that can not be read when it is saved says what to do', async (t) => {
  const { page, id } = await openEar(t, { recording: null });
  await saveBroken(page, id);
  await waitFor(page, "This recording won't play in this browser.");
  await catchFiles(page);
  await page.evaluate(() => {
    const { getAll } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'audio') queueMicrotask(() => this.transaction.abort());
      return getAll.apply(this, args);
    };
  });
  await press(page, 'Save recording as a file');
  await page.waitForSelector('.toast');
  assert.equal(
    await page.$eval('.toast', (toast) => toast.textContent),
    "This recording couldn't be read. Close Reverb, open it again and try once more.",
  );
  assert.deepEqual(await page.evaluate(() => window.files), []);
});

test('a sound that could not be read is asked for again before saying that it will not play', async (t) => {
  const { page, id } = await openEar(t);
  await go(page, '/library');
  await page.evaluate(() => {
    const { getAll } = IDBObjectStore.prototype;
    window.failures = 0;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'audio' && window.failures === 0) {
        window.failures += 1;
        queueMicrotask(() => this.transaction.abort());
      }
      return getAll.apply(this, args);
    };
  });
  await go(page, `/script/${id}/ear`);
  await loaded(page);
  assert.equal(await page.evaluate(() => window.failures), 1);
  assert.equal(await says(page, "won't play"), false);
});

const STOPPED = 'The browser stopped the sound. Tap Listen.';
/** The browser stops the next sound that is asked for, and only that one. */
const stopNextSound = (page) =>
  page.evaluate(() => {
    const { play } = HTMLMediaElement.prototype;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = play;
      return Promise.reject(new DOMException('No', 'NotAllowedError'));
    };
  });

test('a sound that the browser stops says what to press', async (t) => {
  const { page } = await openEar(t);
  await loaded(page);
  await stopNextSound(page);
  await click(page, 'listen');
  await waitFor(page, STOPPED);
  assert.equal(await page.$eval('#live', (live) => live.textContent), STOPPED);
  await click(page, 'listen');
  await until(page, (text) => !document.querySelector('main').innerText.includes(text), STOPPED);
  assert.equal(await sounding(page), 1);
});

test('a recording that was cut says it until the page is left', async (t) => {
  const { page, id, current } = await openEar(t, { recording: { seconds: 65, cut: true } });
  const NOTICE = 'The recording stopped at 1:05. What you had is saved.';
  assert.ok(await says(page, NOTICE));
  await set(page, 'lang', 'es');
  assert.ok(await says(page, 'La grabación se detuvo en 1:05'), 'drawing the page again is not leaving it');
  await set(page, 'lang', 'en');
  await go(page, '/library');
  await until(page, async (id) => !(await import('./js/recordings.js')).getRecording(id).cut, current);
  await go(page, `/script/${id}/ear`);
  await loaded(page);
  assert.equal(await says(page, NOTICE), false);
});

test('a recording that was cut and nobody was told of still says it later', async (t) => {
  const { page, id, current } = await openEar(t, { recording: { seconds: 5 } });
  await go(page, '/library');
  await rec(page, 'changeRecordings', [{ id: current, patch: { cut: true } }]);
  await go(page, `/script/${id}/screen`);
  await previewed(page);
  await go(page, '/library');
  await wait(200);
  await go(page, `/script/${id}/ear`);
  assert.ok(await says(page, 'The recording stopped at 0:05.'));
});

// ---- a take that waits ----

const CHOICE = 'Which one do you want to keep?';

onBoth('with two takes it asks which one to keep, and On screen goes on as usual', async (t, size) => {
  const { page, id } = await openEar(t, { size, recording: { seconds: 38 }, waiting: { seconds: 35, cut: true } });
  assert.ok(await says(page, CHOICE));
  assert.deepEqual(await page.$$eval('.take b', (all) => all.map((each) => each.textContent)), [
    'New take · 0:35',
    'Current recording · 0:38',
  ]);
  assert.equal(await visible(page, 'Start'), false);
  assert.equal(await isInReach(page, await button(page, 'Use the new take')), true);
  assert.equal(await isInReach(page, await button(page, 'Keep the current one')), true);
  await page.keyboard.press('Enter');
  await wait(200);
  assert.equal(await hash(page), `#/script/${id}/ear`, 'the remote does nothing');
  await click(page, 'tab-screen');
  await previewed(page);
  assert.equal(await visible(page, 'Start'), true);
});

/** What is said of each take, in its own place. */
const takeNotes = (page) =>
  page.$$eval('.take', (all) =>
    all.map((take) =>
      [...take.querySelectorAll('.note')]
        .filter((note) => note.checkVisibility())
        .map((note) => note.innerText.trim()),
    ),
  );

test('a take that was cut, or that the browser stops, says it in its own place', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 38 }, waiting: { seconds: 35, cut: true } });
  const cut = (time) => `The recording stopped at ${time}. What you had is saved.`;
  assert.deepEqual(await takeNotes(page), [[cut('0:35')], []]);
  await stopNextSound(page);
  await press(page, 'Listen to the current recording');
  await waitFor(page, STOPPED);
  assert.deepEqual(await takeNotes(page), [[cut('0:35')], [STOPPED]]);
  assert.equal(await page.$eval('#live', (live) => live.textContent), STOPPED);

  const other = await create(page, { title: 'Other', text: TEXT });
  await saveRecording(page, other, { seconds: 20, cut: true });
  await saveRecording(page, other, { seconds: 10, cut: true, state: 'waiting' });
  await go(page, `/script/${other}/ear`);
  assert.deepEqual(await takeNotes(page), [[cut('0:10')], [cut('0:20')]]);
});

for (const [width, height] of [
  [844, 390],
  [640, 400],
]) {
  test(`in a window of ${width}×${height} the question and both takes go before the choice`, async (t) => {
    const size = { ...SIDEWAYS, width, height };
    const { page } = await openEar(t, { size, recording: { seconds: 4 }, waiting: { seconds: 3, cut: true } });
    const seen = () =>
      page.$$eval('main :is(.setup h2, .setup .round, .startbar .btn, .reading)', (all) =>
        all
          .filter((each) => each.checkVisibility())
          .map((each) => ({ name: each.dataset.key ?? each.tagName, top: each.getBoundingClientRect().top }))
          .sort((one, other) => one.top - other.top)
          .map(({ name }) => name),
      );
    assert.deepEqual(await seen(), ['H2', 'listen-New', 'listen-Current', 'start', 'keep', 'DIV']);
    await press(page, 'Use the new take');
    await loaded(page);
    assert.deepEqual((await seen()).slice(0, 2), ['start', 'listen'], 'with one recording Start goes first again');
  });
}

test('only one of the two takes sounds at a time', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 20 }, waiting: { seconds: 10 } });
  await press(page, 'Listen to the new take');
  await untilSounding(page, 1);
  await press(page, 'Listen to the current recording');
  await until(page, () => window.sounds.length === 2 && window.sounds[0].paused && !window.sounds[1].paused);
  await page.waitForSelector('[aria-label=Pause]');
  assert.equal(await visible(page, 'Listen to the new take'), true);
  await press(page, 'Pause');
  await untilSounding(page, 0);
  await press(page, 'Listen to the new take');
  await untilSounding(page, 1);
  await click(page, 'tab-screen');
  await untilSounding(page, 0);
});

for (const [name, kept] of [
  ['Use the new take', 'waiting'],
  ['Keep the current one', 'current'],
]) {
  test(`${name}: the other one goes, and Undo brings it back`, async (t) => {
    const app = await openEar(t, { recording: { seconds: 4 }, waiting: { seconds: 3 } });
    const { page, id } = app;
    const places = async () => {
      const { current, waiting } = await rec(page, 'recordingsOf', id);
      return [current?.id, waiting?.id];
    };
    await (await button(page, name)).focus();
    await page.keyboard.press('Enter');
    await loaded(page);
    assert.deepEqual(await places(), [app[kept], undefined]);
    assert.equal(await says(page, CHOICE), false);
    assert.equal(await focused(page), 'start');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Start');
    await (await page.waitForSelector('.toast .btn')).click();
    await waitFor(page, CHOICE);
    assert.deepEqual(await places(), [app.current, app.waiting]);
  });
}

test('a choice that can not be stored says why, and both takes stay', async (t) => {
  const { page } = await openEar(t, { recording: { seconds: 4 }, waiting: { seconds: 3 } });
  await failWrites(page, 'space');
  await press(page, 'Use the new take');
  await until(page, () => document.querySelector('.toast')?.textContent.includes('This device is out of space.'));
  assert.ok(await says(page, CHOICE));
  await failWrites(page, false);
  await wait(400); // sooner it would be the second tap of a double tap
  await press(page, 'Use the new take');
  await loaded(page);
});

test('a double tap on the choice does not press Start, which takes its place', async (t) => {
  const { page, id } = await openEar(t, { recording: { seconds: 4 }, waiting: { seconds: 3 } });
  // The second tap comes from the page itself, as soon as there is something else under the finger.
  await page.evaluate(() => {
    const bar = document.querySelector('.startbar');
    new MutationObserver((_, observer) => {
      observer.disconnect();
      const start = bar.querySelector('[data-key=start]');
      window.under = start.textContent;
      start.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      start.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }));
    }).observe(bar, { childList: true });
  });
  await press(page, 'Use the new take');
  await until(page, () => window.under === 'Start');
  await wait(300);
  assert.equal(await hash(page), `#/script/${id}/ear`);
});

test("a take that won't play can be saved", async (t) => {
  const { page, id } = await openEar(t, { title: 'Pan', recording: { seconds: 4 } });
  await saveBroken(page, id);
  await waitFor(page, CHOICE);
  await catchFiles(page);
  await press(page, 'Listen to the new take');
  await waitFor(page, "This recording won't play in this browser.");
  await press(page, 'Save recording as a file');
  await until(page, () => window.files.length > 0);
  assert.deepEqual(await page.evaluate(() => window.files), ['Pan.m4a']);
  assert.equal(await visible(page, 'Listen to the current recording'), true);
});

test('a recording that goes, comes back or arrives shows at once', async (t) => {
  const app = await openEar(t, { recording: { seconds: 10 } });
  const { page, id, current } = app;
  await loaded(page);
  await click(page, 'listen');
  await untilSounding(page, 1);
  await remove(page, current);
  await waitFor(page, 'Read it aloud once');
  assert.equal(await sounding(page), 0);
  await (await page.waitForSelector('.toast .btn')).click();
  await loaded(page);
  assert.ok(await says(page, 'Your recording'));

  const other = await openTab(app);
  await saveRecording(other, id, { seconds: 2, state: 'waiting' });
  await page.bringToFront();
  await waitFor(page, CHOICE);
});

test('a take left alone waiting is the recording of its script', async (t) => {
  const { page, current } = await openEar(t, { recording: { seconds: 4 } });
  await rec(page, 'changeRecordings', [{ id: current, patch: { state: 'waiting' } }]);
  await until(page, () => window.sounds.length === 1);
  await loaded(page);
  assert.equal(await says(page, CHOICE), false);
  assert.equal(await visible(page, 'Start'), true);
});

// ---- the audio files, and the menu ----

/** Chooses an audio as a person would, with the button that is there for it. */
async function chooseAudio(page, path) {
  const [chooser] = await Promise.all([page.waitForFileChooser({ timeout: 5000 }), press(page, 'Use an audio file')]);
  await chooser.accept([path]);
}

/** From here on the browser can't record. The page has to be drawn after this. */
const withoutMic = (page) => page.evaluate(() => void delete window.MediaRecorder);

const finishReading = (page) => page.evaluate(() => window.finishReading());

const said = async (page) => (await page.waitForSelector('.toast .message', { timeout: 5000 })).evaluate((el) => el.textContent);
const recordingsOf = (page, id) => rec(page, 'recordingsOf', id);

onBoth('a script takes an audio file as its recording', async (t, size) => {
  const path = await makeFile(t, 'Mi voz.wav', toneFile(2));
  const { page, id } = await openEar(t, { size, recording: null });
  const before = await step(page);
  await chooseAudio(page, path);
  await loaded(page);
  assert.equal(await said(page), '“Mi voz.wav” opened');
  assert.deepEqual([await hash(page), await step(page)], [`#/script/${id}/ear`, before]);
  assert.equal(await page.$eval('h1', (h1) => h1.textContent), 'Opening');
  assert.deepEqual(await page.$$eval('.times span', (all) => all.map((each) => each.textContent)), ['0:00', '0:02']);
  const { current, waiting } = await recordingsOf(page, id);
  assert.deepEqual([current.source, current.mime, current.text, current.lang, waiting], ['file', 'audio/wav', TEXT, 'en', null]);
  assert.equal(await says(page, 'You changed the text'), false);
  await update(page, id, { text: 'Other words' });
  await waitFor(page, 'You changed the text after recording');
});

onBoth('an audio on a script with a recording waits for a choice', async (t, size) => {
  const path = await makeFile(t, 'otra.wav', toneFile(2));
  const { page, id, current } = await openEar(t, { size, recording: { seconds: 5 } });
  await go(page, '/library');
  await withoutMic(page);
  await go(page, `/script/${id}/ear`);
  await loaded(page);
  await chooseAudio(page, path);
  await waitFor(page, CHOICE);
  const own = await recordingsOf(page, id);
  assert.deepEqual([own.current.id, Math.round(own.waiting.seconds)], [current, 2]);
  assert.equal(await page.$('.toast'), null, 'nothing is over the two answers');
  await until(page, (title) => document.getElementById('live').textContent === title, CHOICE);
  await press(page, 'Use the new take');
  await until(page, () => document.querySelectorAll('.times span')[1]?.textContent === '0:02');
});

test('where the browser can not record nothing offers to, and an audio can be used', async (t) => {
  const path = await makeFile(t, 'voz.wav', toneFile(2));
  const { page, id } = await openEar(t, { recording: null });
  const empty = await create(page, { title: 'Empty', text: '' });
  const broken = await create(page, { title: 'Broken', text: TEXT });
  await saveBroken(page, broken);
  await go(page, '/library');
  await withoutMic(page);
  const offers = async (where) => {
    for (const name of ['Record your voice', 'Record again']) assert.equal(await visible(page, name), false, `${where}: ${name}`);
    assert.equal(await visible(page, 'Use an audio file'), true, where);
  };
  await go(page, `/script/${broken}/ear`);
  await waitFor(page, "This recording won't play in this browser.");
  await offers('a broken one');
  await go(page, `/script/${id}/ear`);
  assert.ok(await says(page, "This browser can't record here. You can still open a recording you already have."));
  assert.equal(await says(page, 'Read it aloud once'), false);
  await offers('a text');
  assert.equal(await page.$$eval('[data-key=start], [data-key=audio-file]', (all) => all.length), 1, 'only once');
  for (const mode of ['ear', 'screen']) {
    await go(page, `/script/${empty}/${mode}`);
    assert.ok(await says(page, "This browser can't record here."));
    assert.equal(await says(page, 'or record your voice'), false);
    await offers(`an empty one, ${mode}`);
  }
  // In the mode that needs the text there would be nothing to see of it.
  await chooseAudio(page, path);
  await at(page, `/script/${empty}/ear`);
  await loaded(page);
  assert.ok(await says(page, 'This recording has no text yet'));
});

test('an audio that the script can not use is told, and changes nothing', async (t) => {
  const words = await makeFile(t, 'notas.mp3', 'Only words');
  const sound = await makeFile(t, 'voz.wav', toneFile(1));
  const { page, id } = await openEar(t, { recording: null });
  await chooseAudio(page, words);
  assert.equal(await said(page), "“notas.mp3” won't play in this browser. Try an MP3, M4A or WAV file.");
  await failWrites(page, 'space');
  await chooseAudio(page, sound);
  await until(page, () => [...document.querySelectorAll('.toast .message')].some((el) => el.textContent.startsWith('This device is out of space')));
  await failWrites(page, false);
  assert.deepEqual(await recordingsOf(page, id), { current: null, waiting: null });
  assert.equal(await visible(page, 'Use an audio file'), true, 'to try again');
  await chooseAudio(page, sound);
  await loaded(page);
});

test('while an audio opens it says so, and another one can not be chosen', async (t) => {
  const path = await makeFile(t, 'voz.wav', toneFile(2));
  const { page, id } = await openEar(t, { recording: null });
  await readSlowly(page);
  await chooseAudio(page, path);
  const isLoading = () => page.$eval('[data-key=audio-file]', (el) => [el.textContent, el.getAttribute('aria-disabled')]);
  await until(page, () => document.querySelector('[data-key=audio-file]').textContent === 'Loading');
  assert.equal(await page.$eval('#live', (el) => el.textContent), 'Loading');
  assert.equal(await focused(page), 'audio-file', 'the keyboard stays where it was');
  // Also after leaving and coming back.
  await go(page, '/library');
  await go(page, `/script/${id}/ear`);
  assert.deepEqual(await isLoading(), ['Loading', 'true']);
  await page.evaluate(() => {
    window.asked = 0;
    HTMLInputElement.prototype.click = () => (window.asked += 1);
  });
  await click(page, 'audio-file');
  assert.equal(await page.evaluate(() => window.asked), 0);
  await finishReading(page);
  await loaded(page);
  const { current, waiting } = await recordingsOf(page, id);
  assert.deepEqual([Math.round(current.seconds), waiting], [2, null]);
});

test('an audio that opens after leaving its script takes nobody back, and is said', async (t) => {
  const path = await makeFile(t, 'voz.wav', toneFile(2));
  const { page, id } = await openEar(t, { recording: null });
  await readSlowly(page);
  await chooseAudio(page, path);
  await until(page, () => document.querySelector('[data-key=audio-file]').textContent === 'Loading');
  await go(page, '/settings');
  await update(page, id, { text: 'The words of that moment' });
  await finishReading(page);
  assert.equal(await said(page), '“voz.wav” opened');
  assert.equal(await hash(page), '#/settings');
  assert.equal((await recordingsOf(page, id)).current.text, 'The words of that moment');
  assert.equal(await page.$('body > input'), null, 'nothing is left of the page that was left');
});

test('if the script got two recordings while the audio opened, it goes to a script of its own', async (t) => {
  const path = await makeFile(t, 'La tercera.wav', toneFile(2));
  const { page, id } = await openEar(t, { recording: null });
  await saveRecording(page, id, { seconds: 1 });
  await go(page, '/library');
  await withoutMic(page);
  await go(page, `/script/${id}/ear`);
  await loaded(page);
  await readSlowly(page);
  await chooseAudio(page, path);
  await until(page, () => document.querySelector('[data-key=again]').textContent === 'Loading');
  await saveRecording(page, id, { seconds: 1, state: 'waiting' });
  await waitFor(page, CHOICE);
  await finishReading(page);
  await until(page, () => document.querySelector('main h1').textContent === 'La tercera');
  await loaded(page);
  assert.notEqual(await hash(page), `#/script/${id}/ear`);
  assert.ok(await says(page, 'word0 word1'), 'with the text that was read aloud');
  await back(page);
  await at(page, `/script/${id}/ear`);
});

/** The options of the script that is open, or of one in the library. */
async function openMenu(page, key = 'more') {
  await click(page, key);
  await page.waitForSelector('[role=dialog]', { timeout: 5000 });
  return page.$$eval('.menu-item', (all) => all.map((each) => each.textContent));
}
const choose = (page, name) =>
  page.evaluate((name) => [...document.querySelectorAll('.menu-item')].find((each) => each.textContent === name).click(), name);

onBoth('save and remove the recording from the menu', async (t, size) => {
  const { page, id, current } = await openEar(t, { size, title: 'Mi mesa: hoy' });
  await loaded(page);
  await catchFiles(page);
  const options = await openMenu(page);
  const both = ['Save recording as a file', 'Remove recording'];
  assert.deepEqual(options.slice(options.indexOf('Save text as a file') + 1), [...both, 'Delete script']);
  await choose(page, both[0]);
  await until(page, () => window.files.length > 0);
  assert.deepEqual(await page.evaluate(() => window.files), ['Mi mesa hoy.wav']);

  await openMenu(page);
  await choose(page, both[1]);
  await waitFor(page, 'Read it aloud once');
  assert.equal(await said(page), 'Recording removed');
  assert.deepEqual((await openMenu(page)).filter((each) => both.includes(each)), []);
  await page.keyboard.press('Escape');
  await until(page, () => !document.querySelector('[role=dialog]') && !history.state.layer);
  await (await page.waitForSelector('.toast .btn')).click();
  await loaded(page);
  assert.equal((await recordingsOf(page, id)).current.id, current);

  await go(page, '/library');
  assert.deepEqual((await openMenu(page, `more-${id}`)).filter((each) => both.includes(each)), both);
  await choose(page, both[1]);
  await until(page, () => document.querySelector('main').innerText.includes('Not recorded'));
});

/** Another recording takes the place of the one of a script, or none, as if another tab did it. */
const replaceRecording = (page, script, old, mime) =>
  page.evaluate(
    async (script, old, mime) => {
      const { addRecording, purgeRecordings } = await import('./js/recordings.js');
      await purgeRecordings([{ id: old, deletedBy: null }]);
      if (!mime) return null;
      return (await addRecording(script, { blob: new Blob(['sound']), mime, seconds: 1, wave: null, text: '', lang: 'es' })).id;
    },
    script,
    old,
    mime,
  );

test('the menu saves and removes the recording that there is when it is pressed', async (t) => {
  const { page, id, current } = await openEar(t, { title: 'Mi mesa' });
  await loaded(page);
  await go(page, '/library'); // nothing plays it here
  await catchFiles(page);
  await openMenu(page, `more-${id}`);
  const second = await replaceRecording(page, id, current, 'audio/ogg');
  await choose(page, 'Save recording as a file');
  await until(page, () => window.files.length > 0);
  assert.deepEqual(await page.evaluate(() => window.files), ['Mi mesa.ogg']);
  await openMenu(page, `more-${id}`);
  await replaceRecording(page, id, second, 'audio/wav');
  await choose(page, 'Remove recording');
  assert.equal(await said(page), 'Recording removed');
  assert.deepEqual(await recordingsOf(page, id), { current: null, waiting: null });
  await page.click('.toast .icon-btn');
  await until(page, () => !document.querySelector('.toast'));
  for (const name of ['Save recording as a file', 'Remove recording']) {
    const last = await saveRecording(page, id, { seconds: 1 });
    await openMenu(page, `more-${id}`);
    await replaceRecording(page, id, last);
    await choose(page, name);
    assert.equal(await said(page), 'Recording removed', name);
    assert.equal(await page.$('.toast .btn'), null, 'there is nothing to undo');
    await page.click('.toast .icon-btn');
    await until(page, () => !document.querySelector('.toast'));
  }
  assert.equal(await page.evaluate(() => window.files.length), 1);
});

test('a recording that can not be removed stays, and it says why', async (t) => {
  const { page, id, current } = await openEar(t);
  await loaded(page);
  await openMenu(page);
  await failWrites(page, true);
  await choose(page, 'Remove recording');
  assert.equal(await said(page), "Your changes aren't saved. Keep this page open and try again.");
  await failWrites(page, false);
  assert.equal((await recordingsOf(page, id)).current.id, current);
});

test('a copy goes without the recording, and says it only if there was one', async (t) => {
  const { page, id } = await openEar(t);
  const other = await create(page, { title: 'Only text', text: TEXT });
  for (const [script, message] of [[id, 'Copy created, without the recording'], [other, 'Copy created']]) {
    await go(page, `/script/${script}/ear`);
    await openMenu(page);
    await choose(page, 'Duplicate');
    await until(page, (message) => [...document.querySelectorAll('.toast:not(.off) .message')].some((el) => el.textContent === message), message);
    await until(page, (script) => !location.hash.includes(script), script);
    assert.equal(await page.evaluate(async () => (await import('./js/recordings.js')).allRecordings().length), 1);
  }
});
