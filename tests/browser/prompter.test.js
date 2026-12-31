// The text that moves: how it advances, what the hand and the keys do to it, and the ways in and out.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMPUTER, PHONE, startApp } from './harness.js';

const SIDEWAYS = { width: 844, height: 390, isMobile: true, hasTouch: true };

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

/** Every word is different, so that each one says where it is. */
const numbered = (count, from = 0) => Array.from({ length: count }, (_, i) => `word${from + i}`).join(' ');
const TEXT = [numbered(150), numbered(150, 150), numbered(150, 300)].join('\n');

const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const setting = (page, name) =>
  page.evaluate(async (name) => (await import('./js/settings.js')).getSettings()[name], name);
const set = (page, name, value) =>
  page.evaluate(async (name, value) => (await import('./js/settings.js')).setSetting(name, value), name, value);
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);

/** Opens the prompter of a script, from its page. The countdown is off unless a test asks for it. */
async function openPrompter(t, { size = COMPUTER, text = TEXT, settings = {}, ...rest } = {}) {
  const app = await startApp(t, {
    size,
    path: '#/library',
    scripts: [{ title: 'Opening', text }],
    settings: { countdown: 0, ...settings },
    ...rest,
  });
  const id = await app.page.evaluate(async () => (await import('./js/store.js')).allScripts()[0].id);
  await go(app.page, `/script/${id}/screen`);
  await go(app.page, `/script/${id}/screen/play`);
  await until(app.page, () => document.querySelector('.copy')?.style.transform); // it has its place
  return { ...app, id };
}

/** How many px the text has gone up from its first line. */
const place = (page) =>
  page.evaluate(() => {
    const top = parseFloat(getComputedStyle(document.querySelector('.turn')).getPropertyValue('--marker'));
    const copy = document.querySelector('.copy');
    const half = (parseFloat(getComputedStyle(copy).fontSize) * 1.4) / 2;
    const px = top - half - new DOMMatrix(getComputedStyle(copy).transform).m42;
    return Math.round(px * 100) / 100;
  });

/** What a person sees beside the marker: the words of that line. */
const lineAtMarker = (page) =>
  page.evaluate(() => {
    const middle = (rect) => (rect.top + rect.bottom) / 2;
    const marker = middle(document.querySelector('.marker').getBoundingClientRect());
    const lines = new Map();
    for (const paragraph of document.querySelectorAll('.copy p')) {
      const node = paragraph.firstChild;
      for (const { 0: word, index } of node.data.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + word.length);
        const height = Math.round(middle(range.getBoundingClientRect()));
        lines.set(height, [...(lines.get(height) ?? []), word]);
      }
    }
    const nearest = [...lines.keys()].sort((a, b) => Math.abs(a - marker) - Math.abs(b - marker))[0];
    return lines.get(nearest);
  });

const playing = (page) => page.$eval('.console .play', (button) => button.getAttribute('aria-label') === 'Pause');
/** Whether the text goes on by itself. The first frames of a new browser can take half a second. */
const moves = async (page) => {
  const before = await place(page);
  for (let i = 0; i < 10; i += 1) {
    await wait(100);
    if ((await place(page)) !== before) return true;
  }
  return false;
};
const centre = (page, selector) =>
  page.$eval(selector, (el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  });
const idle = (page) => page.evaluate(() => document.querySelector('.console').classList.contains('idle'));

/** A line of the text low enough to be clear of everything else. */
const onText = ({ width, height }) => ({ x: width / 2, y: height * 0.3 });

onBoth('counts down, then scrolls at the chosen speed', async (t, size) => {
  const { page } = await openPrompter(t, { size, settings: { countdown: 3, speed: 50 } });
  assert.equal(await page.$eval('.countdown b', (number) => number.textContent), '3');
  assert.equal(await page.$eval('.console', (el) => el.checkVisibility()), false);
  await until(page, () => document.querySelector('.countdown b').textContent === '1');
  assert.equal(await place(page), 0);
  await until(page, () => document.querySelector('.console').checkVisibility());
  const speed = await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    const at = () => new DOMMatrix(getComputedStyle(document.querySelector('.copy')).transform).m42;
    for (let i = 0; i < 5; i += 1) await frame();
    const [start, from] = [await frame(), at()];
    let now = start;
    while (now - start < 1500) now = await frame();
    return ((from - at()) / (now - start)) * 1000;
  });
  assert.ok(Math.abs(speed - 100) < 10, `${speed} px per second`);
});

for (const [name, skip] of Object.entries({
  'a tap': (page) => page.touchscreen.tap(200, 400),
  Space: (page) => page.keyboard.press('Space'),
})) {
  test(`${name} starts without waiting for the countdown`, async (t) => {
    const { page } = await openPrompter(t, { size: PHONE, settings: { countdown: 10 } });
    await skip(page);
    await until(page, () => document.querySelector('.console').checkVisibility());
    assert.equal(await page.$('.countdown'), null);
    assert.ok(await playing(page));
    assert.ok(await moves(page));
  });
}

test('leaving during the countdown stops it', async (t) => {
  const { page } = await openPrompter(t, { settings: { countdown: 3 } });
  await page.keyboard.press('Escape');
  await until(page, () => location.hash.endsWith('/screen'));
  await wait(3300);
  assert.equal(await page.$('.countdown, #full .copy'), null); // the page of the script has its preview
});

test('with less motion only the number of the countdown changes', async (t) => {
  const app = await startApp(t, { scripts: [{ title: 'Opening', text: TEXT }] });
  const { page } = app;
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  const id = await page.evaluate(async () => (await import('./js/store.js')).allScripts()[0].id);
  await go(page, `/script/${id}/screen/play`);
  await page.waitForSelector('.countdown', { timeout: 5000 });
  const drawing = () => page.$eval('.countdown svg', (svg) => [svg.getAnimations({ subtree: true }).length, svg.outerHTML]);
  const before = await drawing();
  assert.equal(before[0], 0);
  await until(page, () => document.querySelector('.countdown b').textContent === '2');
  assert.deepEqual(await drawing(), before);
});

onBoth('with the countdown off it waits for a tap', async (t, size) => {
  const { page } = await openPrompter(t, { size });
  const words = size === PHONE ? 'Tap to start' : 'Press Space or click to start';
  assert.equal(await page.$eval('.veil strong', (el) => el.textContent), words);
  assert.equal(await moves(page), false);
  const { x, y } = onText(size);
  if (size === PHONE) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  assert.equal(await page.$('.veil'), null);
  assert.ok(await moves(page));
});

test('a key pressed before the first drawing counts', async (t) => {
  const { page, id } = await openPrompter(t);
  await page.keyboard.press('Escape');
  await until(page, () => location.hash.endsWith('/screen'));
  await page.evaluate(async (path) => {
    (await import('./js/navigation.js')).go(path);
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  }, `/script/${id}/screen/play`);
  assert.ok(await playing(page));
  assert.ok(await moves(page));
});

onBoth('changing size, width or window keeps the word at the marker', async (t, size) => {
  const turned = size === PHONE ? SIDEWAYS : { width: 1000, height: 700 };
  const changes = {
    'larger text': (page) => set(page, 'size', 90),
    'smaller text': (page) => set(page, 'size', 30),
    'narrower column': (page) => set(page, 'width', 45),
    'another window': (page) => page.setViewport(turned),
  };
  const { page } = await openPrompter(t, { size, settings: { speed: 3 } });
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  for (const running of [false, true]) {
    if (running) await page.keyboard.press('Space');
    for (const [name, change] of Object.entries(changes)) {
      await set(page, 'size', 50);
      await set(page, 'width', 100);
      await page.setViewport(size);
      await page.keyboard.press('KeyR');
      await wait(50);
      await page.mouse.move(size.width / 2, size.height / 3);
      await page.mouse.wheel({ deltaY: 700 });
      await until(page, () => document.querySelector('.progress i').getBoundingClientRect().width > 5);
      const [word] = await lineAtMarker(page);
      assert.notEqual(word, 'word0');
      await change(page);
      await wait(100);
      const line = await lineAtMarker(page);
      assert.ok(line.includes(word), `${name}: ${word} was at the marker and now it is ${line}`);
      assert.equal(await playing(page), running);
    }
  }
});

test('many changes and back again do not lose the place', async (t) => {
  const { page } = await openPrompter(t);
  await page.mouse.move(600, 300);
  await page.mouse.wheel({ deltaY: 900 });
  await wait(100);
  const before = await place(page);
  for (const width of [90, 75, 60, 45, 60, 75, 90, 100]) await set(page, 'width', width);
  assert.ok(Math.abs((await place(page)) - before) < 1);
});

test('at the beginning it stays at the beginning, and at the end at the end', async (t) => {
  const { page } = await openPrompter(t);
  await set(page, 'size', 100);
  await set(page, 'width', 50);
  assert.equal(await place(page), 0);
  await reachTheEnd(page);
  for (const size of [60, 90, 40]) await set(page, 'size', size);
  assert.equal(await place(page), await page.$eval('.copy', (copy) => copy.offsetHeight));
  assert.ok(await page.$('.ending'));
});

onBoth('mirror and flip turn the text, never the controls', async (t, size) => {
  const { page } = await openPrompter(t, { size, settings: { countdown: 10 } });
  /** Which way the things in `selector` end up drawn, with all that is around them. */
  const turn = (selector) =>
    page.$eval(selector, (el) => {
      let matrix = new DOMMatrix();
      for (let at = el; at; at = at.parentElement) matrix = new DOMMatrix(getComputedStyle(at).transform).multiply(matrix);
      return [Math.sign(matrix.a), Math.sign(matrix.d)];
    });
  await page.keyboard.press('KeyM');
  assert.deepEqual([await turn('.copy'), await turn('.countdown')], [[-1, 1], [-1, 1]]);
  await page.keyboard.press('KeyV');
  assert.deepEqual([await turn('.copy'), await turn('.marker'), await turn('.countdown')], [[-1, -1], [-1, -1], [-1, -1]]);
  assert.deepEqual(await turn('.veil .hint'), [1, 1]);
  await page.keyboard.press('Space');
  await page.click('.console .play');
  for (const selector of ['.console', '.strip', '.time', '.progress']) assert.deepEqual(await turn(selector), [1, 1], selector);
  await page.click('[aria-label=Mirror]');
  assert.deepEqual(await turn('.copy'), [1, -1]);
  assert.equal(await page.$eval('[aria-label=Mirror]', (button) => button.getAttribute('aria-pressed')), 'false');
  assert.equal(await setting(page, 'mirror'), false);
});

for (const flip of [false, true]) {
  test(`dragging follows the finger${flip ? ' when flipped' : ''}`, async (t) => {
    const { page } = await openPrompter(t, { size: PHONE, settings: { flip } });
    await page.touchscreen.tap(200, 300);
    await page.click('.console .play');
    await page.evaluate(() => (window.first = document.querySelector('.copy p')));
    const height = () => page.evaluate(() => first.getBoundingClientRect().top);
    const before = await height();
    const way = flip ? 1 : -1;
    const finger = await page.touchscreen.touchStart(200, 400);
    await finger.move(200, 400 + 10 * way);
    await finger.move(200, 400 + 110 * way);
    const after = await height();
    await finger.end();
    assert.ok(Math.abs(after - before - 100 * way) < 2, `${after - before}`);
  });
}

onBoth('the wheel and the finger move the text, and a drag is not a tap', async (t, size) => {
  const { page } = await openPrompter(t, { size, settings: { speed: 1 } });
  const { x, y } = onText(size);
  await page.keyboard.press('Space');
  await page.mouse.move(x, y);
  await page.mouse.wheel({ deltaY: 300 });
  await until(page, () => document.querySelector('.progress i').getBoundingClientRect().width > 0);
  const wheeled = await place(page);
  assert.ok(Math.abs(wheeled - 300) < 10, `${wheeled}`);
  assert.ok(await playing(page));

  await page.mouse.down();
  await page.mouse.move(x, y - 9);
  await page.mouse.move(x, y - 59);
  const dragged = await place(page);
  assert.ok(Math.abs(dragged - wheeled - 50) < 10, `${dragged - wheeled}`);
  await wait(300);
  assert.equal(await place(page), dragged, 'it waits while the finger is down');
  await page.mouse.up();
  assert.ok(await playing(page));
  assert.ok(await moves(page));

  await page.mouse.click(x, y);
  assert.equal(await playing(page), false);
  assert.equal(await moves(page), false);
});

for (const mirror of [false, true]) {
  test(`dragging an edge changes the width under the finger${mirror ? ', mirrored' : ''}`, async (t) => {
    const { page } = await openPrompter(t, { settings: { mirror } });
    await page.keyboard.press('Space');
    const edge = await centre(page, '.edge.end');
    await page.mouse.move(edge.x, edge.y);
    await page.mouse.down();
    const x = edge.x + (mirror ? 173 : -173);
    await page.mouse.move(x, edge.y, { steps: 4 });
    await wait(100);
    assert.equal(await setting(page, 'width'), 70);
    assert.ok(Math.abs((await centre(page, '.edge.end')).x - x) < 6);
    assert.equal(await moves(page), false, 'it waits while the finger is down');
    await page.mouse.up();
    assert.ok(await playing(page), 'it was not a tap');
  });
}

onBoth('controls hide while playing and return on any movement', async (t, size) => {
  const { page } = await openPrompter(t, { size });
  await page.keyboard.press('Space');
  assert.equal(await idle(page), false);
  await until(page, () => document.querySelector('.console').classList.contains('idle'));
  const back = {
    pointer: () => page.mouse.move(100, 200 + Math.random() * 50),
    key: () => page.keyboard.press('ArrowUp'),
  };
  for (const [name, act] of Object.entries(back)) {
    await act();
    assert.equal(await idle(page), false, name);
    await until(page, () => document.querySelector('.console').classList.contains('idle'));
  }
  const { x, y } = onText(size);
  if (size === PHONE) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  assert.equal(await idle(page), false);
  assert.equal(await playing(page), false);
  await wait(2500);
  assert.equal(await idle(page), false, 'never while paused');
});

for (const hidden of ['Go back to the beginning', 'Pause', 'Mirror']) {
  test(`with a finger, a tap over the hidden "${hidden}" only pauses`, async (t) => {
    const { page } = await openPrompter(t, { size: PHONE, settings: { speed: 50 } });
    await page.keyboard.press('Space');
    const { x, y } = await centre(page, `.console [aria-label="${hidden}"]`);
    await until(page, () => document.querySelector('.console').classList.contains('idle'));
    const before = await place(page);
    await page.touchscreen.tap(x, y);
    await wait(300);
    assert.equal(await playing(page), false);
    assert.ok((await place(page)) >= before, 'it keeps its place');
    assert.equal(await setting(page, 'mirror'), false);
    assert.equal(await page.evaluate(() => document.activeElement.closest('.console')), null, 'Space still plays');

    const play = await centre(page, '.console .play');
    await page.touchscreen.tap(play.x, play.y);
    assert.ok(await playing(page), 'the next tap is for the button');
  });
}

onBoth('the controls stay while an edge is held still', async (t, size) => {
  const { page } = await openPrompter(t, { size });
  await page.keyboard.press('Space');
  const { x, y } = await centre(page, '.edge.end');
  let letGo = () => page.mouse.up();
  if (size === PHONE) {
    const finger = await page.touchscreen.touchStart(x, y);
    letGo = () => finger.end();
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
  }
  await wait(2700);
  assert.equal(await idle(page), false);
  await letGo();
  await until(page, () => document.querySelector('.console').classList.contains('idle'));
});

test('the controls stay while one of them has the keyboard, and hide after it', async (t) => {
  const { page } = await openPrompter(t);
  await page.keyboard.press('Space');
  while (!(await page.evaluate(() => document.activeElement.closest('.console')))) await page.keyboard.press('Tab');
  await wait(2500);
  assert.equal(await idle(page), false);
  await page.keyboard.press('Space');
  assert.ok(await playing(page), 'Space pressed the control, which was Go back to the beginning');
  await page.evaluate(() => document.activeElement.blur());
  await until(page, () => document.querySelector('.console').classList.contains('idle'));
});

for (const lang of ['en', 'es']) {
  test(`on a narrow phone the controls are whole, and Play is round and in the middle, in ${lang}`, async (t) => {
    const narrow = (width) => ({ ...PHONE, width, height: 568 });
    const { page } = await openPrompter(t, { size: narrow(320), settings: { lang, speed: 100, size: 120 } });
    await page.click('.veil');
    for (const width of [320, 344, 360]) {
      await page.setViewport(narrow(width));
      const found = await page.evaluate(() => {
        const box = (element) => element.getBoundingClientRect();
        const pads = (element) => parseFloat(getComputedStyle(element).paddingLeft);
        const controls = document.querySelector('.console');
        const [left, right] = [box(controls).left + pads(controls), box(controls).right - pads(controls)];
        const seen = [...controls.querySelectorAll('button')].filter((button) => button.checkVisibility());
        const gaps = seen.slice(1).map((button, i) => box(button).left - box(seen[i]).right).filter((gap) => gap > -100); // in a row
        const { width, height } = box(controls.querySelector('.play'));
        return {
          seen: seen.length,
          small: seen.filter((button) => box(button).width < 44 || box(button).height < 44).length,
          out: seen.filter((button) => box(button).left < left - 0.5 || box(button).right > right + 0.5).length,
          together: gaps.filter((gap) => gap < 7.5).length,
          play: [width, height],
          fromTheMiddle: Math.round(box(controls.querySelector('.play')).left + width / 2 - innerWidth / 2),
          cut: [...controls.querySelectorAll('output, .setting > span')].filter((el) => el.scrollWidth > el.clientWidth + 1).length,
          inWindow: box(controls).left >= 8 && box(controls).right <= innerWidth - 8,
        };
      });
      const right = { seen: 8, small: 0, out: 0, together: 0, play: [64, 64], fromTheMiddle: 0, cut: 0, inWindow: true };
      assert.deepEqual(found, right, `${width} px`);
    }
  });
}

test('after a mouse click, Space plays', async (t) => {
  const { page } = await openPrompter(t, { settings: { speed: 20 } });
  await page.keyboard.press('Space');
  await page.click('[aria-label="Raise speed"]');
  assert.equal(await setting(page, 'speed'), 21);
  await page.keyboard.press('Space');
  assert.equal(await setting(page, 'speed'), 21);
  assert.equal(await playing(page), false);
});

test('after a mouse press that slides off a button, Space plays', async (t) => {
  const { page } = await openPrompter(t);
  await page.keyboard.press('Space');
  const restart = await centre(page, '[aria-label="Go back to the beginning"]');
  await page.mouse.move(restart.x, restart.y);
  await page.mouse.down();
  await page.mouse.move(600, 300);
  await page.mouse.up();
  assert.ok(await playing(page));
  await page.keyboard.press('Space');
  assert.equal(await playing(page), false);
});

test('holding + repeats after 380 ms, every 90 ms', async (t) => {
  const { page } = await openPrompter(t);
  await page.keyboard.press('Space');
  await page.evaluate(async () => {
    const { on } = await import('./js/bus.js');
    window.times = [];
    on('settings', () => times.push(performance.now()));
  });
  const plus = await centre(page, '[aria-label="Raise speed"]');
  await page.mouse.move(plus.x, plus.y);
  await page.mouse.down();
  await wait(3000);
  assert.equal(await idle(page), false, 'they stay under the finger that is using them');
  await page.mouse.up();
  const times = await page.evaluate(() => times);
  const gaps = times.slice(1).map((time, i) => time - times[i]);
  assert.ok(gaps[0] >= 375 && gaps[0] < 480, `${gaps[0]}`);
  const usual = gaps.slice(1).sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  assert.ok(usual >= 85 && usual < 115, `${usual}`);
  const { length } = times;
  await wait(300);
  assert.equal(await page.evaluate(() => times.length), length);
});

test('the keys change speed, size, column, mirror and flip, and go back to the beginning', async (t) => {
  const { page } = await openPrompter(t, { settings: { speed: 21, size: 50, width: 72 } });
  await page.keyboard.press('Space');
  const presses = [
    ['ArrowUp', 'speed', 22],
    ['ArrowUp', 'speed', 24],
    ['ArrowDown', 'speed', 22],
    ['+', 'size', 52],
    ['-', 'size', 48],
    ['ArrowRight', 'width', 75],
    ['ArrowLeft', 'width', 70],
    ['m', 'mirror', true],
    ['v', 'flip', true],
  ];
  for (const [key, name, value] of presses) {
    await page.keyboard.press(key);
    assert.equal(await setting(page, name), value, key);
  }
  await page.mouse.move(600, 300);
  await page.mouse.wheel({ deltaY: 500 });
  await page.keyboard.press('r');
  assert.ok((await place(page)) < 60);
  assert.ok(await playing(page), 'it goes on if it was playing');
  await page.keyboard.down('Control');
  await page.keyboard.press('m');
  await page.keyboard.up('Control');
  assert.equal(await setting(page, 'mirror'), true, 'combinations are the browser\'s');
});

/** Goes to just before the last line passes the marker, playing fast, and waits until the end panel listens. */
async function reachTheEnd(page) {
  await playToTheEnd(page);
  await page.waitForSelector('.ending:not([data-early])', { timeout: 5000 });
}

async function playToTheEnd(page, { focusExit = false } = {}) {
  await set(page, 'speed', 100);
  if (await page.$('.veil')) await page.keyboard.press('Space');
  if (focusExit) {
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'exit');
  }
  const { x, y } = await centre(page, '.stage');
  await page.mouse.move(x, y);
  await page.mouse.wheel({ deltaY: 100_000 });
  await page.waitForSelector('.ending', { timeout: 5000 });
}

onBoth('the end panel offers to start again, the other mode, the script or Home', async (t, size) => {
  const { page, id } = await openPrompter(t, { size });
  const press = (text) =>
    page.evaluate((text) => [...document.querySelectorAll('.ending button')].find((el) => el.textContent === text).click(), text);
  await reachTheEnd(page);
  assert.deepEqual(
    await page.$$eval('.ending h2, .ending button', (all) => all.map((el) => el.textContent)),
    ["That's the end of the script", 'Start again', 'Try it in your ear', 'Back to script', 'Go to Home'],
  );
  assert.equal(await page.$eval('.console', (el) => el.checkVisibility()), false);
  assert.ok(await page.$eval('.strip button', (el) => el.checkVisibility()));
  // The last line can still be read, above the panel.
  assert.ok(
    await page.evaluate(() => {
      const last = document.querySelector('.copy p:last-child').getBoundingClientRect().bottom;
      return last > 60 && last < document.querySelector('.ending').getBoundingClientRect().top;
    }),
  );
  await press('Start again');
  assert.equal(await page.$('.ending'), null);
  assert.equal(await place(page), 0);
  assert.ok(await page.$('.veil'), 'it begins as the first time');

  await reachTheEnd(page);
  await press('Back to script');
  await until(page, (id) => location.hash === `#/script/${id}/screen`, id);
  await go(page, `/script/${id}/screen/play`);
  await page.waitForSelector('.copy p', { timeout: 5000 });
  await reachTheEnd(page);
  await press('Go to Home');
  await until(page, () => location.hash === '#/');
  await page.evaluate(() => history.back());
  await until(page, (id) => location.hash === `#/script/${id}/screen`, id);
});

onBoth('a press just after the end does nothing: it was meant for Pause', async (t, size) => {
  const { page, id } = await openPrompter(t, { size });
  const { x, y } = await centre(page, '.stage');
  const presses = {
    'a tap on the text': () => (size === PHONE ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)),
    'a tap on the panel': async () => {
      const there = await centre(page, '.ending .btn.text');
      await (size === PHONE ? page.touchscreen.tap(there.x, there.y) : page.mouse.click(there.x, there.y));
    },
    Space: () => page.keyboard.press('Space'),
    Enter: () => page.keyboard.press('Enter'),
    'the media key': () => page.keyboard.press('MediaPlayPause'),
    R: () => page.keyboard.press('r'),
  };
  const now = () => page.evaluate(() => [location.hash, Boolean(document.querySelector('.ending'))]);
  for (const [name, act] of Object.entries(presses)) {
    await playToTheEnd(page);
    await act();
    assert.deepEqual(await now(), [`#/script/${id}/screen/play`, true], name);
    assert.ok(await page.$('.ending[data-early]'), `${name} came too late to prove anything`);
    await page.waitForSelector('.ending:not([data-early])', { timeout: 5000 });
    assert.deepEqual(await now(), [`#/script/${id}/screen/play`, true], name);
    await page.keyboard.press('Space');
    await page.waitForSelector('.veil', { timeout: 5000 });
  }
});

for (const [name, leave] of Object.entries({
  Exit: (page) => page.click('[data-key=exit]'),
  Esc: (page) => page.keyboard.press('Escape'),
  'Space on Exit': (page) => page.keyboard.press('Space'),
  'Enter on Exit': (page) => page.keyboard.press('Enter'),
})) {
  test(`${name} works at once at the end`, async (t) => {
    const { page, id } = await openPrompter(t);
    await playToTheEnd(page, { focusExit: name.endsWith('on Exit') });
    assert.ok(await page.$('.ending[data-early]'));
    await leave(page);
    await until(page, (id) => location.hash === `#/script/${id}/screen`, id);
  });
}

test('with the focus on Exit, just after the end, R does nothing either', async (t) => {
  const { page } = await openPrompter(t);
  await playToTheEnd(page, { focusExit: true });
  await page.keyboard.press('r');
  assert.ok(await page.$('.ending'));
  assert.ok(await page.$('.ending[data-early]'), 'it came too late to prove anything');
});

test('at the end, Space and a tap on the text start again with the countdown', async (t) => {
  const { page } = await openPrompter(t, { settings: { countdown: 3 } });
  await page.keyboard.press('Space');
  for (const again of [() => page.keyboard.press('Space'), () => page.mouse.click(600, 100)]) {
    await reachTheEnd(page);
    await again();
    await page.waitForSelector('.countdown', { timeout: 5000 });
    assert.equal(await page.$('.ending'), null);
    assert.equal(await place(page), 0);
    await page.keyboard.press('Space');
    assert.ok(await moves(page));
  }
});

for (const countdown of [3, 0]) {
  test(`with a finger too, a tap at the end ${countdown ? 'gives the whole countdown' : 'waits for another tap'}`, async (t) => {
    const { page } = await openPrompter(t, { size: PHONE, settings: { countdown } });
    await page.keyboard.press('Space');
    await reachTheEnd(page);
    const { x, y } = await centre(page, '.stage');
    await page.touchscreen.tap(x, y);
    await wait(400);
    assert.ok(await page.$(countdown ? '.countdown' : '.veil strong'));
    assert.equal(await place(page), 0);
    await page.touchscreen.tap(x, y);
    assert.ok(await moves(page));
  });
}

test('a finger that was down when the text ended does not start it again', async (t) => {
  const { page } = await openPrompter(t, { size: PHONE, settings: { speed: 30 } });
  await page.keyboard.press('Space');
  const left = (await page.$eval('.copy', (copy) => copy.offsetHeight)) - (await place(page));
  const { x, y } = onText(PHONE);
  await page.mouse.move(x, y);
  await page.mouse.wheel({ deltaY: left - 90 });
  const finger = await page.touchscreen.touchStart(x, y);
  assert.equal(await page.$('.ending'), null);
  await page.waitForSelector('.ending', { timeout: 5000 });
  await finger.end();
  await wait(300);
  assert.ok(await page.$('.ending'));
});

test('going back from the end takes the panel away', async (t) => {
  const { page } = await openPrompter(t);
  await reachTheEnd(page);
  await page.mouse.wheel({ deltaY: -300 });
  await until(page, () => !document.querySelector('.ending') && document.querySelector('.console').checkVisibility());
  assert.equal(await playing(page), false);
});

onBoth('Exit, Esc and Back all return to the script', async (t, size) => {
  const { page, id } = await openPrompter(t, { size });
  const ways = {
    exit: () => page.click('.strip button'),
    esc: () => page.keyboard.press('Escape'),
    back: () => page.evaluate(() => history.back()),
  };
  for (const [name, leave] of Object.entries(ways)) {
    await go(page, `/script/${id}/screen/play`);
    await page.waitForSelector('.copy p', { timeout: 5000 });
    await page.keyboard.press('Space');
    await leave();
    await until(page, (id) => location.hash === `#/script/${id}/screen`, id);
    assert.equal(await page.$eval('main h1', (h1) => h1.textContent), 'Opening', name);
    assert.equal(await page.title(), 'Opening · Reverb', name);
    await wait(400);
  }
});

test('a double tap acts only once, on the way in and on the way out', async (t) => {
  const { page, id } = await openPrompter(t, { size: PHONE });
  const exit = await centre(page, '.strip button');
  await page.mouse.click(exit.x, exit.y, { count: 2 });
  await until(page, () => location.hash.endsWith('/screen'));
  await wait(200);
  assert.equal(await page.evaluate(() => location.hash), `#/script/${id}/screen`);
  await wait(400);
  // A button where Exit will be, as Start could be anywhere.
  await page.evaluate(
    async ({ x, y }, path) => {
      const { go } = await import('./js/navigation.js');
      const start = document.createElement('button');
      Object.assign(start.style, { position: 'fixed', left: `${x - 20}px`, top: `${y - 20}px`, width: '40px', height: '40px', zIndex: 20 });
      start.addEventListener('click', () => go(path));
      document.querySelector('main').append(start);
    },
    exit,
    `/script/${id}/screen/play`,
  );
  await page.mouse.click(exit.x, exit.y, { count: 2 });
  await wait(400);
  assert.equal(await page.evaluate(() => location.hash), `#/script/${id}/screen/play`);
  await page.mouse.click(exit.x, exit.y);
  await until(page, () => location.hash.endsWith('/screen'));
});

test('dragging down from the strip or the controls is not taken by the browser to reload', async (t) => {
  const { page } = await openPrompter(t, { size: PHONE });
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await page.evaluate(() => {
    window.taken = 0; // the browser cancels the pointer when it begins to pan
    addEventListener('pointercancel', () => (taken += 1), true);
  });
  const { left, top } = await page.$eval('.console', (el) => el.getBoundingClientRect().toJSON());
  for (const [x, y] of [[200, 28], [left + 6, top + 6]]) {
    const finger = await page.touchscreen.touchStart(x, y);
    for (let i = 1; i <= 6; i += 1) await finger.move(x, y + i * 20);
    await finger.end();
  }
  assert.equal(await page.evaluate(() => taken), 0);
  const overscroll = () => page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY);
  assert.equal(await overscroll(), 'none');
  await page.keyboard.press('Escape');
  await until(page, () => location.hash.endsWith('/screen'));
  assert.equal(await overscroll(), 'auto');
});

test('Exit is clear of the notch', async (t) => {
  const { page } = await openPrompter(t, { size: PHONE });
  const { top } = await page.$eval('.strip button', (el) => el.getBoundingClientRect().toJSON());
  const client = await page.createCDPSession();
  await client.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47 } });
  await until(page, (top) => document.querySelector('.strip button').getBoundingClientRect().top === top, top + 47);
});

test('opening the prompter hides Undo, and it is back on exit if time is left', async (t) => {
  const { page, id } = await openPrompter(t);
  await page.keyboard.press('Escape');
  await until(page, () => location.hash.endsWith('/screen'));
  await page.evaluate(async () => {
    (await import('./js/ui/toast.js')).undoToast('Script deleted', { undo() {}, expired() {} });
  });
  await go(page, `/script/${id}/screen/play`);
  await page.waitForSelector('.copy p', { timeout: 5000 });
  assert.equal(await page.$('#toast .toast'), null);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#toast .toast', { timeout: 5000 });
});

test('the time left follows the text and the speed, and can be turned off', async (t) => {
  const { page } = await openPrompter(t, { settings: { speed: 10 } });
  await until(page, () => document.querySelector('.time').textContent !== '');
  const left = async () => {
    const [, minutes, seconds] = (await page.$eval('.time', (el) => el.textContent)).match(/^(\d+):(\d\d) left$/);
    return minutes * 60 + Number(seconds);
  };
  const slow = await left();
  const height = await page.$eval('.copy', (copy) => copy.offsetHeight);
  assert.equal(slow, Math.round(height / 20));
  await set(page, 'speed', 20);
  assert.ok(Math.abs((await left()) - slow / 2) <= 1);
  await set(page, 'timeLeft', false);
  assert.equal(await page.$eval('.time', (el) => el.checkVisibility()), false);
});

test('the screen stays on in the whole view, also after going to another tab', async (t) => {
  const app = await startApp(t, { scripts: [{ title: 'Opening', text: TEXT }] });
  const { page, browser } = app;
  await page.evaluate(() => {
    window.held = 0;
    navigator.wakeLock.request = async () => {
      const lock = new EventTarget();
      let released = false;
      lock.release = async () => {
        if (released) return;
        released = true;
        held -= 1;
        lock.dispatchEvent(new Event('release'));
      };
      held += 1;
      // As the browser does by itself.
      document.addEventListener('visibilitychange', () => document.hidden && lock.release(), { once: true });
      return lock;
    };
  });
  const held = (count) => until(page, (count) => window.held === count, count);
  const id = await page.evaluate(async () => (await import('./js/store.js')).allScripts()[0].id);
  await go(page, `/script/${id}/screen/play`);
  await held(1);
  const other = await browser.newPage();
  await other.bringToFront();
  await held(0);
  await page.bringToFront();
  await held(1);
  await page.keyboard.press('Escape');
  await held(0);
});

test('a script without text has only the way out', async (t) => {
  const { page } = await startApp(t, { scripts: [{ title: 'Empty', text: ' \n ' }] });
  const id = await page.evaluate(async () => (await import('./js/store.js')).allScripts()[0].id);
  await go(page, `/script/${id}/screen/play`);
  assert.equal(await page.$('.copy, .console'), null);
  await page.keyboard.press('Space');
  await page.click('.strip button');
  await until(page, () => location.hash.endsWith('/screen'));
});

test('the text goes in as text', async (t) => {
  const { page } = await openPrompter(t, { text: '<img src=x> & <b>bold</b>' });
  assert.equal(await page.$eval('.copy', (copy) => copy.textContent), '<img src=x> & <b>bold</b>');
  assert.equal(await page.$('.copy img, .copy b'), null);
});

/** A Scroller by itself on a stage of 600 x 300. */
async function startScroller(t, options = {}) {
  const app = await startApp(t, { path: '#/library' }); // Home has a prompter of its own
  await app.page.evaluate(
    async (text, options) => {
      const { Scroller } = await import('./js/prompter/scroller.js');
      const stage = document.createElement('div');
      stage.className = 'stage';
      Object.assign(stage.style, { width: '600px', height: '300px' });
      document.querySelector('main').append(stage);
      window.states = [];
      window.scroller = new Scroller(stage, { onState: (state) => states.push(state), ...options });
      scroller.setText(text, 'en');
    },
    TEXT,
    options,
  );
  return app;
}
const LINE = 28;
const OWN = { own: { size: 20, speed: 10 } };
const position = (page) => page.evaluate(() => scroller.position);
/** Where the text ends up when it stops by itself. */
const restingPlace = (page) =>
  page.evaluate(async () => {
    let last = -1;
    while (scroller.position !== last) {
      last = scroller.position;
      for (let i = 0; i < 3; i += 1) await new Promise(requestAnimationFrame);
    }
    return last;
  });

test('a push moves three lines, two move six, and holding goes on until it is released', async (t) => {
  const { page } = await startScroller(t, OWN);
  const push = (...args) => page.evaluate((...args) => scroller.push(...args), ...args);
  const release = (now) => page.evaluate((now) => scroller.release(now), now);
  await push(1);
  await release();
  assert.ok(Math.abs((await restingPlace(page)) - 3 * LINE) < 0.01);
  await push(1);
  await release();
  await push(1);
  await release();
  assert.ok(Math.abs((await restingPlace(page)) - 9 * LINE) < 0.01);
  await push(1);
  await wait(1000);
  await release();
  const held = await position(page);
  assert.ok(Math.abs(held - 17 * LINE) < 1.5 * LINE, `${held / LINE} lines`);
  await wait(100);
  assert.ok((await position(page)) - held < 1);
  await push(-1);
  await release(true);
  assert.ok(Math.abs((await position(page)) - held) < LINE / 2);
  assert.deepEqual(await page.evaluate(() => states), [], 'it neither plays nor pauses');
});

test('an edit keeps the place, wherever it was made', async (t) => {
  const { page } = await startScroller(t, OWN);
  await page.evaluate((line) => scroller.seek(20 * line), LINE);
  const [word] = await lineAtMarker(page);
  const edits = [(text) => `one more line\nand another\n${text}`, (text) => `${text} and more at the end`];
  for (const edit of edits) {
    const text = edit(TEXT);
    await page.evaluate((text) => scroller.setText(text, 'en'), text);
    const line = await lineAtMarker(page);
    assert.ok(line.includes(word), `${word} is not in ${line}`);
  }
});

test('hidden for a while, it is where it was when it shows again', async (t) => {
  const { page } = await startScroller(t, OWN);
  const frames = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const show = (display) => page.$eval('.stage', (stage, display) => (stage.style.display = display), display);
  await page.evaluate((line) => scroller.seek(20 * line), LINE);
  for (const display of ['none', '']) {
    await show(display);
    await frames();
  }
  assert.ok(Math.abs((await position(page)) - 20 * LINE) < 1);
});

test('text added at the end when it was over can be read', async (t) => {
  const { page } = await startScroller(t, OWN);
  await page.evaluate(() => {
    scroller.seek(scroller.length - 1);
    scroller.play();
  });
  await until(page, () => scroller.ended);
  const more = await page.evaluate((text) => {
    const before = scroller.length;
    scroller.setText(`${text}\none more line`, 'en');
    return { ended: scroller.ended, moved: scroller.position - before, left: scroller.length - scroller.position };
  }, TEXT);
  assert.equal(more.ended, false);
  assert.ok(Math.abs(more.moved) < 2 && more.left > LINE, JSON.stringify(more));
  assert.deepEqual(await page.evaluate(() => states), ['play', 'end', 'pause']);
});

test('all that moves the text comes from the window it is in', async (t) => {
  const { page } = await startApp(t, { path: '#/library' }); // Home has a prompter of its own
  const result = await page.evaluate(async (text) => {
    const { Scroller } = await import('./js/prompter/scroller.js');
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const win = frame.contentWindow;
    const stage = win.document.body.appendChild(win.document.createElement('div'));
    Object.assign(stage.style, { width: '300px', height: '150px' });
    const used = [];
    const { requestAnimationFrame: later } = window;
    for (const name of ['requestAnimationFrame', 'setTimeout', 'setInterval', 'ResizeObserver']) {
      const real = window[name];
      window[name] = function (...args) {
        used.push(name);
        return new.target ? new real(...args) : real.apply(window, args);
      };
    }
    const scroller = new Scroller(stage, { win });
    scroller.setText(text, 'en');
    scroller.play();
    const start = performance.now();
    while (scroller.position <= 10 && performance.now() - start < 5000) await new Promise((resolve) => later.call(window, resolve));
    const { position } = scroller;
    scroller.destroy();
    return { used, position, left: stage.childElementCount };
  }, TEXT);
  assert.deepEqual(result.used, []);
  assert.ok(result.position > 10, `${result.position}`);
  assert.equal(result.left, 0);
});

for (const [name, text] of Object.entries({
  'one paragraph': numbered(10_000),
  '500 paragraphs': Array.from({ length: 500 }, (_, i) => numbered(20, i * 20)).join('\n'),
})) {
  test(`10,000 words open and scroll, in ${name}`, async (t) => {
    const { page, id } = await openPrompter(t, { text, settings: { speed: 20 } });
    await page.keyboard.press('Escape');
    await until(page, () => location.hash.endsWith('/screen'));
    const opening = await page.evaluate(async (path) => {
      const { go } = await import('./js/navigation.js');
      const start = performance.now();
      go(path);
      // The second frame begins when the first one has been drawn.
      await new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn)));
      return performance.now() - start;
    }, `/script/${id}/screen/play`);
    assert.ok(opening < 1000, `${opening} ms until it was drawn`);
    // A browser that has just been installed stops for a moment to prepare its drawing, with a short text too. A
    // person does not see it move meanwhile: there is the countdown, or the wait for the tap.
    await page.evaluate(async () => {
      const frame = () => new Promise(requestAnimationFrame);
      let last = await frame();
      for (let calm = 0; calm < 20; ) {
        const now = await frame();
        calm = now - last < 40 ? calm + 1 : 0;
        last = now;
      }
    });
    await page.keyboard.press('Space');
    const slowest = await page.evaluate(async () => {
      const frame = () => new Promise(requestAnimationFrame);
      const start = await frame();
      let [last, longest] = [start, 0];
      while (last - start < 3000) {
        const now = await frame();
        longest = Math.max(longest, now - last);
        last = now;
      }
      return longest;
    });
    t.diagnostic(`drawn in ${Math.round(opening)} ms, slowest frame ${Math.round(slowest)} ms`);
    assert.ok(slowest <= 100, `a frame took ${slowest} ms`);
    assert.ok((await place(page)) > 100);
  });
}

test('emptied and written again, the text is at its beginning', async (t) => {
  const { page } = await startScroller(t, OWN);
  await page.evaluate(() => scroller.seek(200));
  await page.evaluate(() => scroller.setText('', 'en'));
  await page.evaluate((text) => scroller.setText(text, 'en'), TEXT);
  assert.equal(await position(page), 0);
  assert.equal(await lineAtMarker(page).then(([word]) => word), 'word0');
});

test('emptying the text while it plays pauses it: it did not get to the end', async (t) => {
  const { page } = await startScroller(t, OWN);
  await page.evaluate(() => scroller.play());
  await until(page, () => scroller.position > 0);
  await page.evaluate(() => scroller.setText('', 'en'));
  await wait(100);
  assert.deepEqual(await page.evaluate(() => [states, scroller.playing, scroller.ended]), [['play', 'pause'], false, false]);
});

test('once destroyed, a scroller does nothing', async (t) => {
  const { page } = await startScroller(t, OWN);
  await page.evaluate((text) => {
    scroller.destroy();
    scroller.play();
    scroller.toggle();
    scroller.push(1);
    scroller.seek(100);
    scroller.setText(`${text} more`, 'en');
  }, TEXT);
  await wait(200);
  assert.deepEqual(await page.evaluate(() => [states, scroller.playing, scroller.position]), [[], false, 0]);
});

test('the controls follow the settings until they are destroyed, whatever the page does', async (t) => {
  const { page } = await startScroller(t);
  await page.evaluate(async () => {
    const { prompterConsole } = await import('./js/prompter/console.js');
    window.controls = prompterConsole(scroller);
    document.getElementById('toast').append(controls.el);
  });
  const speed = () => page.$eval('.setting.speed output', (output) => output.textContent);
  await page.evaluate(async () => (await import('./js/navigation.js')).redraw());
  await set(page, 'speed', 33);
  assert.equal(await speed(), '33');
  await page.evaluate(() => controls.destroy());
  await set(page, 'speed', 44);
  assert.equal(await speed(), '33');
});

onBoth('Ctrl + Enter in Edit starts the prompter', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/library', scripts: [{ title: 'Opening', text: '' }], settings: { countdown: 0 } });
  const id = await page.evaluate(async () => (await import('./js/store.js')).allScripts()[0].id);
  await go(page, `/script/${id}/screen`);
  await go(page, `/script/${id}/edit`);
  const start = async () => {
    await page.keyboard.down('Control');
    await page.keyboard.press('Enter');
    await page.keyboard.up('Control');
  };
  await page.focus('#f-text');
  await start();
  assert.equal(await page.evaluate(() => location.hash), `#/script/${id}/edit`, 'without text there is nothing to read');
  await page.type('#f-text', 'Just typed');
  await start();
  await until(page, (id) => location.hash === `#/script/${id}/screen/play`, id);
  assert.equal(await page.$eval('.copy', (copy) => copy.textContent), 'Just typed');
  await page.keyboard.press('Escape');
  await until(page, (id) => location.hash === `#/script/${id}/screen`, id);
});
