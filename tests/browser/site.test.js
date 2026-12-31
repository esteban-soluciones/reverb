// The website: the same page in two languages, which opens the app that hangs from it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WEBSITE } from '../../tools/serve.mjs';
import { axeFaults, cutOff, smallControls } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';

const SIZES = {
  computer: COMPUTER,
  tablet: { width: 768, height: 1024, hasTouch: true },
  phone: { ...PHONE, width: 360, height: 640 },
};
const LANGS = { en: '', es: 'es/' };

const open = (t, options) => startApp(t, { ...WEBSITE, ...options });
const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);
const show = (page, selector) =>
  page.$eval(selector, (el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
const wait = (time) => new Promise((done) => setTimeout(done, time));

/** The person asked their device for less movement, before the page opens. */
async function calmly(page) {
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.reload();
}

for (const [name, size] of Object.entries(SIZES)) {
  for (const [lang, path] of Object.entries(LANGS)) {
    test(`it can be read and used by everybody, on a ${name} in ${lang}`, async (t) => {
      const { page } = await open(t, { size, path });
      const look = async (where) => {
        assert.deepEqual(await cutOff(page), [], `${where}: cut text`);
        assert.deepEqual(await smallControls(page), [], `${where}: small controls`);
        assert.deepEqual(await axeFaults(page), [], `${where}: axe`);
      };
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('[data-reveal]')) el.classList.add('seen');
        for (const el of document.querySelectorAll('details')) el.open = true;
      });
      await look('the page');
      if (size === COMPUTER) return;
      await page.click('#menu-key');
      await look('the menu');
    });
  }
}

for (const [lang, path] of Object.entries(LANGS)) {
  test(`every button to open Reverb opens the app, from ${lang}`, async (t) => {
    const { page, url } = await open(t, { path });
    const links = await page.$$eval('[data-app]', (all) => all.map((link) => link.href));
    assert.equal(links.length, 4);
    assert.deepEqual([...new Set(links)], [`${url}app/`]);
    await Promise.all([page.waitForNavigation(), page.click('.hero [data-app]')]);
    await until(page, () => document.title.includes('Reverb') && document.querySelector('#nav a, #nav button'));
  });
}

test('the other language opens at the same part of the page', async (t) => {
  const { page, url } = await open(t);
  await page.click('.lang [lang=es]');
  await until(page, () => document.documentElement.lang === 'es');
  assert.equal(page.url(), `${url}es/`, 'at the top there is nothing to look for');

  await show(page, '#questions summary');
  await wait(300);
  await page.click('.lang [lang=en]');
  await until(page, () => document.documentElement.lang === 'en');
  assert.equal(page.url(), `${url}#questions`);
  await until(page, () => Math.abs(document.getElementById('questions').getBoundingClientRect().top) < 200);
});

test('the menu of a phone opens, closes with Escape and gives the focus back', async (t) => {
  const { page } = await open(t, { size: SIZES.phone });
  const shown = () => page.$eval('#menu', (menu) => menu.checkVisibility());
  const expanded = () => page.$eval('#menu-key', (key) => key.getAttribute('aria-expanded'));
  assert.equal(await shown(), false);
  await page.click('#menu-key');
  assert.deepEqual([await shown(), await expanded()], [true, 'true']);
  await page.focus('#menu a');
  await page.keyboard.press('Escape');
  assert.deepEqual([await shown(), await expanded()], [false, 'false']);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'menu-key');

  await page.click('#menu-key');
  await page.click('#menu [href="#screen"]');
  assert.equal(await shown(), false);
  await until(page, () => Math.abs(document.getElementById('screen').getBoundingClientRect().top) < 200);
});

test('on a phone the button stays at hand between the first screen and the last', async (t) => {
  const { page } = await open(t, { size: SIZES.phone });
  const dock = () => page.$eval('#dock', (el) => el.checkVisibility({ visibilityProperty: true }));
  assert.equal(await dock(), false);
  await show(page, '#day h2');
  await until(page, () => document.getElementById('dock').checkVisibility({ visibilityProperty: true }));
  await show(page, '#open');
  await until(page, () => !document.getElementById('dock').checkVisibility({ visibilityProperty: true }));
});

test('each line is heard first and said a moment later, and it can be paused', async (t) => {
  const { page } = await open(t);
  const lit = () => page.$$eval('.voice', (all) => all.map((el) => el.querySelectorAll('.line .on').length));
  await until(page, () => document.querySelector('.ear .on') && !document.querySelector('.cam .on'));
  await until(page, () => document.querySelector('.cam .on'));
  await page.click('#hold');
  const stopped = await lit();
  assert.ok(stopped[0] > stopped[1], `heard ${stopped[0]} words, said ${stopped[1]}`);
  await wait(700);
  assert.deepEqual(await lit(), stopped);
  assert.equal(await page.$eval('#hold', (key) => key.getAttribute('aria-label')), 'Play');
  await page.click('#hold');
  await until(page, (before) => document.querySelectorAll('.cam .on').length > before, stopped[1]);
  assert.equal(await page.$eval('#hold', (key) => key.getAttribute('aria-label')), 'Pause');
});

test('the water moves, and stops with the same button', async (t) => {
  const { page } = await open(t, { args: ['--enable-unsafe-swiftshader'] });
  assert.equal(await page.$eval('#water', (canvas) => canvas.checkVisibility()), true, 'there is no water');
  const picture = async () => {
    await wait(600);
    return page.screenshot({ encoding: 'base64', clip: { x: 0, y: 660, width: 500, height: 130 } });
  };
  assert.notEqual(await picture(), await picture());
  await page.click('#hold');
  assert.equal(await picture(), await picture());
});

test('the page works where there is no water to draw', async (t) => {
  const { page } = await open(t, { args: ['--disable-gpu', '--disable-3d-apis'] });
  assert.equal(await page.$eval('#water', (canvas) => canvas.checkVisibility()), false);
  await until(page, () => document.querySelector('.ear .on'));
});

test('the phone beside the steps shows the screen of the one being read', async (t) => {
  const { page } = await open(t);
  for (const step of ['record', 'listen', 'film', 'record']) {
    await show(page, `[data-step=${step}]`);
    await until(page, (step) => document.querySelector(`.device [data-file=${step}]`).matches('.now'), step);
    assert.equal(await page.$$eval('.device .now, .steps .now', (all) => all.length), 2);
  }
});

const place = (page) => page.$eval('#text', (text) => new DOMMatrix(getComputedStyle(text).transform).f);
const slide = (page, id, value) =>
  page.$eval(
    `#${id}`,
    (input, value) => {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    },
    value,
  );

test('the teleprompter starts when it is reached, and each control does its part', async (t) => {
  const { page } = await open(t);
  const still = await place(page);
  await wait(400);
  assert.equal(await place(page), still, 'nobody is looking at it yet');

  await show(page, '#stage');
  await until(page, () => document.getElementById('play').textContent === 'Pause');
  const start = await place(page);
  await wait(400);
  assert.ok((await place(page)) < start, 'the text goes up');

  await page.click('#play');
  assert.equal(await page.$eval('#play', (key) => key.textContent), 'Play');
  const paused = await place(page);
  await wait(300);
  assert.equal(await place(page), paused);

  const shape = () =>
    page.$eval('#text', (text) => {
      const { fontSize, scale, width } = getComputedStyle(text);
      return { size: parseFloat(fontSize), width: parseFloat(width), scale };
    });
  const before = await shape();
  await slide(page, 'size', 60);
  assert.equal((await shape()).size, 60);
  await slide(page, 'width', 50);
  assert.ok((await shape()).width < before.width);
  await page.click('#mirror');
  assert.equal((await shape()).scale, '-1 1');
  assert.equal(await page.$eval('#mirror', (key) => key.getAttribute('aria-pressed')), 'true');
});

test('a change of size keeps the line that is being read', async (t) => {
  const { page } = await open(t);
  await show(page, '#stage');
  await until(page, () => document.getElementById('play').textContent === 'Pause');
  await slide(page, 'speed', 90);
  await wait(2500);
  await page.click('#play');
  /** Which part of the text is at the arrow. */
  const part = () =>
    page.evaluate(() => {
      const text = document.getElementById('text').getBoundingClientRect();
      const arrow = document.querySelector('.marker').getBoundingClientRect();
      return (arrow.top - text.top) / text.height;
    });
  const before = await part();
  await slide(page, 'size', 70);
  assert.ok(Math.abs((await part()) - before) < 0.05, `from ${before} to ${await part()}`);
});

test('with less movement nothing moves by itself, and all of it can still be played', async (t) => {
  const { page } = await open(t, { args: ['--enable-unsafe-swiftshader'] });
  await calmly(page);
  const all = () =>
    page.evaluate(() => [
      document.querySelectorAll('.line span:not(.on)').length,
      document.getElementById('hold').getAttribute('aria-label'),
      document.getElementById('play').textContent,
      document.getElementById('text').style.transform,
      [...document.querySelectorAll('[data-reveal]')].every((el) => getComputedStyle(el).opacity === '1'),
    ]);
  await show(page, '#stage');
  const before = await all();
  assert.deepEqual([before[0], before[1], before[2], before[4]], [0, 'Play', 'Play', true]);
  await wait(500);
  assert.deepEqual(await all(), before);
  const start = await place(page);
  await page.click('#play');
  await wait(300);
  assert.ok((await place(page)) < start);
});

test('without JavaScript all the words are there, and no button that does nothing', async (t) => {
  const { page } = await open(t);
  await page.setJavaScriptEnabled(false);
  await page.reload();
  const { hidden, buttons } = await page.evaluate(() => ({
    hidden: [...document.querySelectorAll('main h1, main h2, main h3, .line, #text p')]
      .filter((el) => el.textContent.trim() === '' || !el.checkVisibility({ opacityProperty: true }))
      .map((el) => el.outerHTML),
    buttons: [...document.querySelectorAll('button, input')].filter((el) => el.checkVisibility()).map((el) => el.id),
  }));
  assert.deepEqual(hidden, []);
  assert.deepEqual(buttons, []);
});
