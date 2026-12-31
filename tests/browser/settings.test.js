// Settings, Help and About.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { saveRecording } from './audio-tools.js';
import { axeFaults, cutOff, smallControls } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { create, openTab, ready } from './store-tools.js';

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const TEXT = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');

const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);
const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const settings = (page) => page.evaluate(async () => (await import('./js/settings.js')).getSettings());
const set = (page, name, value) =>
  page.evaluate(async (name, value) => (await import('./js/settings.js')).setSetting(name, value), name, value);
const mainText = (page) => page.$eval('main', (main) => main.innerText);
const focused = (page) => page.evaluate(() => document.activeElement.dataset.key);

/** Presses what has this name: its label, or how its text begins. */
async function press(page, name) {
  const handle = await page.evaluateHandle(
    (name) =>
      [...document.querySelectorAll('#sheet button, main button, #toast button')].find(
        (each) => (each.getAttribute('aria-label') || each.textContent).startsWith(name) && each.checkVisibility(),
      ),
    name,
  );
  await handle.click();
}

/** What Settings shows, by the name of each line. The size of the text is there twice: the other one is of the ear. */
const shown = (page) =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('main .line:has(b)')].filter((line) => line.checkVisibility()).map((line) => [
        (line.querySelector('[data-key^=earSize]') ? 'In your ear: ' : '') + line.querySelector('b').textContent,
        line.ariaChecked ??
          line.querySelector('output, [aria-pressed=true]')?.textContent ??
          line.querySelector('small')?.textContent ??
          '',
      ]),
    ),
  );

/** What the full prompter does with the settings. */
const prompter = (page) =>
  page.evaluate(() => {
    const copy = document.querySelector('#full .copy');
    const { classList } = document.querySelector('#full .turn');
    return {
      size: parseFloat(copy.style.fontSize),
      width: parseFloat(copy.style.width),
      mirrored: classList.contains('mirrored'),
      flipped: classList.contains('flipped'),
      time: document.querySelector('#full .time').checkVisibility(),
      counting: document.querySelector('#full .countdown') !== null,
    };
  });

onBoth('each setting changes the prompter and survives a reload', async (t, size) => {
  const { page } = await startApp(t, { size, scripts: [{ title: 'Opening', text: TEXT }], path: '#/settings' });
  const [first, speed] = size === PHONE ? [40, 20] : [56, 14];
  const id = await page.evaluate(async () => (await import('./js/store.js')).allScripts()[0].id);
  const play = async () => {
    await go(page, `/script/${id}/screen`);
    await go(page, `/script/${id}/screen/play`);
    await until(page, () => document.querySelector('#full .copy')?.style.fontSize);
    return prompter(page);
  };
  assert.deepEqual(await shown(page), {
    Countdown: '3 s',
    'Remote control': 'Not set up',
    'In your ear: Text size': 'Medium',
    Speed: String(speed),
    'Text size': String(first),
    'Column width': '100%',
    Mirror: 'false',
    Flip: 'false',
    'Show time left': 'true',
    ...(size === COMPUTER && { 'Floating window size': 'A small prompter you can place next to your camera. It updates while you edit.' }),
    'Using teleprompter glass?': '',
    'Save a backup': 'One file with your scripts and recordings. Last backup: never',
    'Restore a backup': 'Adds what is in the file. Nothing is replaced.',
    'Install Reverb': 'Open it from your home screen or desktop',
    Help: 'How it works, teleprompter glass, remote and keyboard',
    'About Reverb': 'Privacy, source code and credits',
  });
  const before = await play();
  assert.deepEqual({ ...before, width: null }, { size: first, width: null, mirrored: false, flipped: false, time: true, counting: true });

  await go(page, '/settings');
  for (const name of ['Raise speed', 'Larger text', 'Narrower column', 'Mirror', 'Flip', 'Show time left', 'Off']) {
    await press(page, name);
  }
  const after = await play();
  assert.deepEqual({ ...after, width: null }, { size: first + 2, width: null, mirrored: true, flipped: true, time: false, counting: false });
  assert.ok(Math.abs(after.width / before.width - 0.95) < 0.001);

  await page.reload();
  await ready(page);
  await go(page, '/settings');
  const { Countdown, Speed, Mirror, Flip, ...rest } = await shown(page);
  assert.deepEqual([Countdown, Speed, Mirror, Flip], ['Off', String(speed + 1), 'true', 'true']);
  assert.deepEqual([rest['Text size'], rest['Column width'], rest['Show time left']], [String(first + 2), '95%', 'false']);
});

onBoth('the text size in your ear applies to the next recording played', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/settings', settings: { countdown: 0 } });
  const id = await create(page, { title: 'Opening', text: TEXT, lang: 'en' });
  await saveRecording(page, id, { seconds: 30 });
  const titles = await page.$$eval('main h2', (all) => all.map((title) => title.textContent));
  assert.deepEqual(titles.slice(1, 4), ['When you film or record', 'In your ear', 'On screen']);
  await press(page, 'Large');
  assert.equal(await focused(page), 'earSize-l');
  await page.reload(); // it is remembered
  await ready(page);
  await go(page, '/settings');
  const { 'In your ear: Text size': inEar, 'Text size': onScreen } = await shown(page);
  assert.deepEqual([inEar, onScreen], ['Large', size === PHONE ? '40' : '56'], 'it does not change the other one');
  await go(page, `/script/${id}/ear`);
  await go(page, `/script/${id}/ear/play`);
  await page.waitForSelector('.ear[data-phase=playing] .reading-box', { timeout: 5000 });
  const letters = await page.$eval('.ear .reading-box', (box) => getComputedStyle(box).fontSize);
  assert.equal(letters, size === PHONE ? '36px' : '48.6px');
});

onBoth('reset can be undone', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/settings', settings: { speed: 60, mirror: true, timeLeft: false, countdown: 10 } });
  await press(page, 'Reset these settings');
  await until(page, () => document.querySelector('.toast')?.textContent.includes('Settings reset'));
  const { Speed, Mirror, Countdown, ...rest } = await shown(page);
  assert.deepEqual([Speed, Mirror], [size === PHONE ? '20' : '14', 'false']);
  assert.deepEqual([rest['Show time left'], Countdown], ['false', '10 s'], 'the ones of the two modes are not among them');
  await press(page, 'Show time left');
  await press(page, 'Undo');
  const { speed, mirror, timeLeft } = await settings(page);
  assert.deepEqual({ speed, mirror, timeLeft }, { speed: 60, mirror: true, timeLeft: true });
  assert.equal((await shown(page)).Speed, '60');
});

test('the time left is with what the two modes share', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  const groups = await page.$$eval('main .group', (all) =>
    all.map((group) => [group.querySelector('h2').textContent, ...[...group.querySelectorAll('.line b')].map((name) => name.textContent)]),
  );
  assert.deepEqual(groups.find(([title]) => title === 'When you film or record'), [
    'When you film or record',
    'Countdown',
    'Show time left',
    'Remote control',
  ]);
  assert.equal(groups.find(([title]) => title === 'On screen').includes('Show time left'), false);
});

test('undoing a reset leaves what was chosen after it', async (t) => {
  const { page } = await startApp(t, { path: '#/settings', settings: { speed: 60, size: 80 } });
  await press(page, 'Reset these settings');
  await press(page, 'Raise speed');
  await press(page, 'Undo');
  const { speed, size } = await settings(page);
  assert.deepEqual({ speed, size }, { speed: 15, size: 80 });
});

test('Settings follows the other tabs, and the focus stays where it was', async (t) => {
  const app = await startApp(t, { path: '#/settings' });
  const { page } = app;
  const other = await openTab(app, '#/settings');
  await page.bringToFront();
  await page.focus('[data-key="countdown-5"]');
  await set(other, 'countdown', 10);
  await set(other, 'timeLeft', false);
  await set(other, 'earSize', 's');
  await until(page, () => document.querySelector('[data-key="earSize-s"]').ariaPressed === 'true');
  await until(page, () => document.querySelector('[data-key="countdown-10"]').ariaPressed === 'true');
  await until(page, () => document.querySelector('[data-key="timeLeft"]').ariaChecked === 'false');
  assert.equal(await focused(page), 'countdown-5');
  await page.keyboard.press('Enter');
  assert.equal((await settings(page)).countdown, 5);
  assert.equal(await focused(page), 'countdown-5');
});

onBoth('the language can be chosen in Settings, and the focus stays on it', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/settings' });
  await page.focus('main .group [data-key$="-es"]');
  await page.keyboard.press('Enter');
  await until(page, () => document.querySelector('main h1').textContent === 'Ajustes');
  assert.equal(await page.evaluate(() => document.activeElement.closest('.group') !== null), true);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Español');
});

test('from Settings to the glass, the remote, Help and About', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  await press(page, 'Using teleprompter glass?');
  await press(page, 'Turn on Mirror');
  await press(page, 'Close');
  assert.equal((await shown(page)).Mirror, 'true');

  await press(page, 'Remote control');
  await page.waitForSelector('.sheet .remote');
  await page.keyboard.press('Escape');
  await page.evaluate(async () => (await import('./js/settings.js')).setRemote({ toggle: 'KeyB' }));
  assert.equal((await shown(page))['Remote control'], 'Play / pause: B');

  for (const [name, heading] of [['Help', 'Help'], ['About', 'About Reverb']]) {
    await press(page, name);
    await until(page, (heading) => document.querySelector('main h1').textContent === heading, heading);
    await page.click('.crumb');
    await until(page, () => document.querySelector('main h1').textContent === 'Settings');
  }
});

onBoth('Help explains the two modes, the three tips and that the camera is another device', async (t, size) => {
  const { page } = await startApp(t, { size, scripts: [{ title: 'Opening', text: TEXT }] });
  await press(page, 'Hide this explanation');
  await until(page, () => document.querySelector('.toast')?.textContent.includes('You can find it again in Settings, Help.'));
  await go(page, '/settings/help');
  const sections = await page.$$eval('main section', (all) =>
    all.map((section) => ({
      title: section.querySelector('h2').textContent,
      names: [...section.querySelectorAll('h3')].map((name) => name.textContent),
      items: [...section.querySelectorAll('ul > li')].map((item) => item.textContent),
      text: section.innerText,
    })),
  );
  const [ways, tips] = sections;
  assert.equal(ways.title, 'Two ways to follow your script');
  assert.deepEqual(ways.names, ['In your ear', 'On screen']);
  for (const words of ['Record yourself reading once.', 'The text scrolls at your pace', 'Film with another device.']) {
    assert.ok(ways.text.includes(words), words);
  }
  assert.equal(tips.title, 'Tips for recording your voice');
  assert.deepEqual(tips.items, [
    "Take your earbuds out, so the device's own microphone is used.",
    'Read a little slower than you will speak on camera.',
    'Leave a pause where you plan to move or show something.',
  ]);
  assert.equal(sections.at(-1).title, 'Keyboard');
});

test('Help says what the arrows and the buttons do in your ear and while recording', async (t) => {
  const { page } = await startApp(t, { path: '#/settings/help' });
  const rows = await page.$$eval('main dl > div', (all) => all.map((row) => row.innerText.replace(/\s+/g, ' ')));
  const says = (words) => assert.ok(rows.some((row) => row.includes(words)), `${words}: ${rows.join(' / ')}`);
  says('← → Column width on screen. In your ear, 10 seconds back or forward');
  says('Page Up / Down Move the text. In your ear, 10 seconds');
  says('Play / pause Starts and pauses. While you record, it stops and saves.');
  says('Up Goes back a few lines. In your ear, 10 seconds.');
  says('Down Goes forward a few lines. In your ear, 10 seconds.');
  const where = 'In your ear, ↑ ↓, + −, M, V and R do nothing. While you record, Space stops and saves, and ↑ ↓ move the text.';
  assert.ok((await mainText(page)).includes(where));
});

onBoth('Help lists the keys, the remote and the glass guide', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/settings/help' });
  const text = await mainText(page);
  assert.match(text, /The glass works like a mirror/);
  assert.match(text, /Turn the device around/);
  const table = (label) =>
    page.$eval(
      `main dl[aria-label="${label}"]`,
      (list) => [...list.children].map((row) => [...row.querySelectorAll('kbd')].map((key) => key.textContent).join(' ')),
    );
  assert.deepEqual(await table('Keyboard'), ['Space', 'Enter', 'Page Up / Down', '↑ ↓', '← →', '+ −', 'M', 'V', 'R', 'Esc', 'Ctrl + Enter']);
  assert.deepEqual(await table('What each button does'), ['Space Enter Media play', 'Page Up', 'Page Down', 'Up arrow', 'Down arrow', 'R']);

  await page.evaluate(async () => (await import('./js/settings.js')).setRemote({ up: 'KeyB' }));
  assert.deepEqual((await table('What each button does')).slice(0, 2), ['Space Enter Media play', 'B']);
  await press(page, "Change the remote's buttons");
  await page.waitForSelector('.sheet .remote');
});

onBoth('the floating window is only spoken of where it can open', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/settings' });
  const onComputer = size === COMPUTER;
  const field = await page.$('main [data-key=floatWidth]');
  assert.equal(await field.isVisible(), onComputer);
  if (onComputer) {
    await field.click({ count: 3 });
    await page.keyboard.type('640');
    await page.keyboard.press('Enter');
    assert.equal((await settings(page)).floatWidth, 640);
    await page.setViewport(PHONE);
    await until(page, () => !document.querySelector('main [data-key=floatWidth]').checkVisibility());
    await page.setViewport(size);
  }
  await go(page, '/settings/help');
  const titles = await page.$$eval('main h2', (all) => all.map((title) => title.textContent));
  assert.equal(titles.includes('Floating window'), onComputer);
  assert.match(await mainText(page), /work while you film, while you record and in the floating window/);
});

test('the keys and what they do fit side by side on the narrowest phone', async (t) => {
  const { page } = await startApp(t, { size: { ...PHONE, width: 320, height: 568 }, path: '#/settings/help', settings: { lang: 'es' } });
  const outside = await page.$$eval('main dl > div', (rows) =>
    rows.filter((row) => row.scrollWidth > row.clientWidth).map((row) => row.innerText),
  );
  assert.deepEqual(outside, []);
});

test('a usual key that was taught for something else is not in Help twice', async (t) => {
  const { page } = await startApp(t, { path: '#/settings/help' });
  const table = (remote) =>
    page.evaluate(async (remote) => {
      (await import('./js/settings.js')).setRemote(remote);
      const rows = document.querySelectorAll('main dl[aria-label="What each button does"] dd');
      return [...rows].map((row) => [...row.children].map((each) => each.textContent).join(', '));
    }, remote);
  const usual = ['Space, Enter, Media play', 'Page Up', 'Page Down', 'Up arrow', 'Down arrow', 'R'];
  assert.deepEqual(await table({}), usual);
  assert.deepEqual(await table({ toggle: 'PageDown' }), ['Page Down', 'Page Up', 'Not set up', ...usual.slice(3)]);
  assert.deepEqual(await table({ up: 'ArrowUp', down: 'Enter', slower: 'KeyR' }), [
    'Space, Media play',
    'Up arrow',
    'Enter',
    'Not set up',
    'R',
    'Not set up',
  ]);
});

test('a page that fits in a phone does not scroll', async (t) => {
  // The first visit, that explains the two modes, does not fit.
  const { page } = await startApp(t, { size: PHONE, scripts: [{ title: 'Opening', text: TEXT }], settings: { introHidden: true } });
  for (const path of ['/', '/library']) {
    await go(page, path);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight), 0, path);
  }
});

test('About says that recordings stay here too', async (t) => {
  const { page } = await startApp(t, { path: '#/settings/about' });
  assert.match(await mainText(page), /Your scripts and recordings stay on this device/);
  await set(page, 'lang', 'es');
  await until(page, () => document.querySelector('main').innerText.includes('Tus guiones y grabaciones se quedan en este dispositivo'));
});

onBoth('Settings and About say who makes Reverb', async (t, size) => {
  const { page } = await startApp(t, { size });
  for (const [lang, words] of [['en', 'A product by Luma Solutions'], ['es', 'Un producto de Luma Solutions']]) {
    await set(page, 'lang', lang);
    for (const path of ['/settings', '/settings/about']) {
      await go(page, path);
      await until(page, (words) => document.querySelector('main .maker')?.innerText.trim() === words, words);
      await until(page, () => document.querySelector('main .maker img').naturalWidth > 0);
    }
  }
});

onBoth('About tells who sees the IP address and what Google receives', async (t, size) => {
  const { page, browser, url } = await startApp(t, { size, path: '#/settings/about' });
  const text = await mainText(page);
  assert.match(text, /sees the IP address of whoever opens it/);
  assert.match(text, /Google receives the address, name and icon of the app, never your scripts or recordings/);
  assert.match(text, /Version \d/);
  const links = await page.$$eval('main a[href*=LICENSE]', (all) => all.map((link) => [link.querySelector('b').textContent, link.href]));
  assert.deepEqual(links.map(([name]) => name), ['Manrope', 'Oswald']);
  for (const [name, href] of links) {
    const file = href.slice(url.length);
    const found = await page.evaluate(async (href) => (await fetch(href)).text(), href);
    assert.equal(found, (await readFile(`web/${file}`, 'utf8')).replaceAll('\r\n', '\n'), name);
    assert.match(found, /SIL OPEN FONT LICENSE Version 1\.1/i);
  }
  assert.equal((await browser.pages()).length, 1);
});

test('About says that it is open source, in both languages, and leads to the code', async (t) => {
  const { page } = await startApp(t, { path: '#/settings/about' });
  const { repository } = JSON.parse(await readFile('package.json', 'utf8'));
  for (const [lang, words] of [['en', 'Free and open source'], ['es', 'Gratis y de código abierto']]) {
    await set(page, 'lang', lang);
    await until(page, (words) => document.querySelector('main').innerText.includes(words), words);
    const link = await page.$eval('main a[data-key=source]', ({ href, target, rel }) => ({ href, target, rel }));
    assert.deepEqual(link, { href: repository, target: '_blank', rel: 'noopener' });
  }
});

for (const [name, size] of Object.entries({ phone: PHONE, 'phone held sideways': { ...PHONE, width: 844, height: 390 }, computer: COMPUTER })) {
  test(`Home, Settings, Help and About are accessible, with room for a finger, on a ${name}`, async (t) => {
    const { page } = await startApp(t, { size });
    const check = async (where) => {
      assert.deepEqual(await axeFaults(page), [], where);
      assert.deepEqual(await smallControls(page), [], where);
      assert.deepEqual(await cutOff(page), [], where);
    };
    for (const lang of ['en', 'es']) {
      await set(page, 'lang', lang);
      for (const path of ['/', '/settings', '/settings/help', '/settings/about']) {
        await go(page, path);
        await check(`${lang} ${path}`);
      }
    }
    await page.evaluate(async () => {
      const { createScript } = await import('./js/store.js');
      for (let i = 0; i < 6; i += 1) await createScript({ title: `Script ${i} `.repeat(12), text: 'Some words' });
    });
    for (const path of ['/', '/settings']) {
      await go(page, path);
      await check(`with scripts, ${path}`);
    }
  });
}
