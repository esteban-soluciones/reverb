// Home, the first time and afterwards, with what each kind of script offers, and the recent scripts in the menu of a
// computer.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveRecording } from './audio-tools.js';
import { cutOff, smallControls } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { allStored, call, create, failWrites, openTab, purge, ready, update } from './store-tools.js';

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const TITLES = ['Oldest', 'Fifth', 'Fourth', 'Third', 'Second', 'Newest'];
/** Six scripts, each opened a day after the one before it. */
const SCRIPTS = TITLES.map((title, day) => {
  const when = Date.UTC(2026, 0, 1 + day);
  return { title, text: `The text of ${title}.`, created: when, edited: when, opened: when };
});

const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);
const arrive = (page, pattern) => until(page, (pattern) => new RegExp(pattern).test(location.hash), pattern);
const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const mainText = (page) => page.$eval('main', (main) => main.innerText);
const seen = (page, selector) =>
  page.$$eval(selector, (all) => all.filter((each) => each.checkVisibility()).map((each) => each.textContent));
const focused = (page) => page.evaluate(() => document.activeElement.dataset.key);

const button = (page, name) =>
  page.evaluateHandle(
    (name) =>
      [...document.querySelectorAll('button')].find(
        (each) => (each.getAttribute('aria-label') || each.textContent) === name && each.checkVisibility(),
      ),
    name,
  );
const press = async (page, name) => (await button(page, name)).click();
const buttons = (page) => seen(page, 'main .btn');

/** How far the text of the live prompter has gone. */
const place = (page) => page.$eval('.demo .copy', (copy) => new DOMMatrix(getComputedStyle(copy).transform).m42);
/** How much it moves in a while. */
async function movement(page, time = 400) {
  const before = await place(page);
  await wait(time);
  return before - (await place(page));
}
/** Waits until it has moved: how long that takes depends on what else the computer is doing. */
async function moves(page) {
  const before = await place(page);
  await until(
    page,
    (before) => before - new DOMMatrix(getComputedStyle(document.querySelector('.demo .copy')).transform).m42 > 3,
    before,
  );
}
/** Its first line is beside the marker, and no longer at the top, where it is until it has been measured. */
const demoStarted = (page) =>
  until(page, () => {
    const copy = document.querySelector('.demo .copy');
    return copy && new DOMMatrix(getComputedStyle(copy).transform).m42 !== 0;
  });

// ---- the first time ----

onBoth('the first time, a live prompter is already running and can be paused', async (t, size) => {
  const { page } = await startApp(t, { size });
  await demoStarted(page);
  assert.match(await mainText(page), /Say it to the camera without memorizing it/);
  assert.match(await page.$eval('.demo .copy', (copy) => copy.textContent), /^This is a practice script/);
  await moves(page);

  await press(page, 'Pause');
  assert.equal(await movement(page), 0);
  await press(page, 'Play');
  await moves(page);
  await press(page, 'New script');
  await arrive(page, '^#/new$');
});

test('with reduced motion the live prompter is still until it is asked to play', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await go(page, '/');
  await demoStarted(page);
  await wait(300);
  assert.equal(await movement(page), 0);
  await press(page, 'Play');
  await moves(page);
});

test('out of sight the live prompter does no work, and it goes on when it is back', async (t) => {
  const { page } = await startApp(t, { size: { ...PHONE, height: 480 } });
  await demoStarted(page);
  await moves(page);
  await page.evaluate(() => {
    const ask = window.requestAnimationFrame;
    window.frames_ = 0;
    window.requestAnimationFrame = (step) => {
      window.frames_ += 1;
      return ask(step);
    };
    // Taller, so that there is somewhere to go.
    document.querySelector('.page').style.paddingBottom = '1500px';
    scrollTo(0, 1200);
  });
  await wait(300);
  const frames = await page.evaluate(() => window.frames_);
  assert.equal(await movement(page), 0);
  assert.equal(await page.evaluate(() => window.frames_), frames, 'it asks for no frames');
  assert.equal(await page.$eval('.demo button', (each) => each.ariaLabel), 'Pause', 'nobody paused it');

  await page.evaluate(() => scrollTo(0, 0));
  await wait(200);
  await moves(page);
});

test('the live prompter begins again after the end', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await page.evaluate(() => {
    const ask = window.requestAnimationFrame;
    let now = 0;
    window.requestAnimationFrame = (step) => ask(() => step((now += 100))); // some six times quicker
  });
  await go(page, '/');
  await demoStarted(page);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const top = () => new DOMMatrix(document.querySelector('.demo .copy').style.transform).m42;
        let lowest = top();
        const timer = setInterval(() => {
          const now = top();
          if (now > lowest + 200) resolve(clearInterval(timer));
          lowest = Math.min(lowest, now);
        }, 20);
      }),
  );
  await moves(page);
});

test('the live prompter speaks the language of the app, and stays paused if it was', async (t) => {
  const { page } = await startApp(t);
  await demoStarted(page);
  await press(page, 'Pause');
  await page.click('nav [data-key="lang-es"]');
  await until(page, () => document.querySelector('.demo .copy')?.textContent.startsWith('Este es un guion'));
  await demoStarted(page);
  assert.equal(await page.$eval('.demo .copy', (copy) => copy.lang), 'es');
  await wait(200);
  assert.equal(await movement(page), 0);
  assert.equal(await page.$eval('.demo button', (each) => each.ariaLabel), 'Reproducir');
});

const TRY = 'Try it with a practice script';

onBoth('the first visit shows the two modes and each can be tried', async (t, size) => {
  const { page } = await startApp(t, { size });
  assert.equal(await page.$eval('main section h2', (heading) => heading.textContent), 'Two ways to follow your script');
  assert.deepEqual(await seen(page, '.way h3'), ['In your ear', 'On screen']);
  const [ear, screen] = await seen(page, '.way');
  assert.match(ear, /Record yourself reading once.*Your eyes stay on the lens\./);
  assert.match(screen, /The text scrolls at your pace.*Works with teleprompter glass too\./);
  assert.deepEqual((await buttons(page)).sort(), ['New script', TRY, TRY]);

  await page.click('[data-key=try-ear]');
  await arrive(page, '^#/script/\\w+/ear$');
  const [{ id }] = await call(page, 'allScripts');
  await go(page, '/');
  assert.deepEqual(await seen(page, 'main .last h2'), ['Practice script']);
  await call(page, 'markDeleted', [id], 'some-tab');
  await page.waitForSelector('[data-key=try-screen]');
  await page.click('[data-key=try-screen]');
  await arrive(page, `^#/script/${id}/screen$`);
});

onBoth('trying the practice script opens it, stored like any other', async (t, size) => {
  const { page } = await startApp(t, { size });
  await page.click('[data-key=try-screen]');
  await arrive(page, '^#/script/\\w+/screen$');
  assert.equal(await page.$eval('main h1', (h1) => h1.textContent), 'Practice script');
  // Only that waits for the database: in memory it is there at once.
  await update(page, (await call(page, 'allScripts'))[0].id, {});
  await page.reload();
  await ready(page);
  const [script, ...others] = await allStored(page);
  assert.equal(others.length, 0);
  assert.match(script.text, /^This is a practice script.*\nIn your ear, you hear a line/);
  assert.deepEqual([script.lang, script.langSet], ['en', true]);
});

test('trying the practice script twice does not make two', async (t) => {
  const { page } = await startApp(t);
  const practice = () => page.evaluate(async () => (await import('./js/practice.js')).practiceScript());
  const [first, second] = await page.evaluate(async () => {
    const { practiceScript } = await import('./js/practice.js');
    return Promise.all([practiceScript(), practiceScript()]);
  });
  assert.equal(second.id, first.id);
  await update(page, first.id, { title: 'My own name', text: 'My own words' });
  assert.equal((await practice()).title, 'My own name');
  await page.reload();
  await ready(page);
  assert.equal((await practice()).id, first.id);
  assert.equal((await call(page, 'allScripts')).length, 1);

  await call(page, 'markDeleted', [first.id], 'empty');
  await purge(page, 'empty', first.id);
  assert.notEqual((await practice()).id, first.id, 'if it was deleted, there is a new one');
});

test('a practice script that can not be stored says so on its page', async (t) => {
  const { page } = await startApp(t);
  await failWrites(page, true);
  await page.click('[data-key=try-screen]');
  await arrive(page, '^#/script/\\w+/screen$');
  await until(page, () => document.querySelector('.storage-line:not([hidden])'));
  assert.match(await mainText(page), /Your changes aren't saved/);
  await page.click('nav [data-key="nav-home"]');
  await arrive(page, '^#/$');
  assert.match(await mainText(page), /Your changes aren't saved/);
  await failWrites(page, false);
  await press(page, 'Try again');
  await until(page, () => document.querySelector('.storage-line').hidden);
  assert.equal((await allStored(page)).length, 1);
});

// ---- afterwards ----

onBoth('with one script there is only the card, with many there are four recent and See all', async (t, size) => {
  const { page } = await startApp(t, { size, scripts: SCRIPTS.slice(0, 1) });
  assert.deepEqual(await seen(page, 'main .last h2'), ['Oldest']);
  assert.match(await mainText(page), /The text of Oldest/);
  assert.doesNotMatch(await mainText(page), /Recent scripts|See all/);
  assert.equal(await page.$('.demo'), null);

  for (const script of SCRIPTS.slice(1)) await create(page, script);
  await until(page, () => document.querySelectorAll('main .rows li').length === 4);
  assert.deepEqual(await seen(page, 'main .last h2'), ['Newest']);
  assert.deepEqual(await seen(page, 'main .rows a'), ['Second', 'Third', 'Fourth', 'Fifth']);
  await page.click('main .rows li:nth-child(2)');
  await until(page, () => document.querySelector('main h1').textContent === 'Third');
  await page.click('.crumb');
  await arrive(page, '^#/$');
  assert.deepEqual(await seen(page, 'main .last h2'), ['Third'], 'the one just opened is the last');

  await press(page, 'See all in Library');
  await arrive(page, '^#/library$');
});

onBoth('Start on Home, then Exit, lands on the script', async (t, size) => {
  const { page } = await startApp(t, { size, scripts: SCRIPTS, settings: { countdown: 0 } });
  await press(page, 'Start on screen');
  await arrive(page, '/screen/play$');
  assert.equal(await page.$eval('#full .copy', (copy) => copy.textContent), 'The text of Newest.');
  await wait(400); // sooner it would be the second tap of a double one, which does nothing
  await press(page, 'Exit');
  await arrive(page, '^#/script/\\w+/screen$');
  assert.equal(await page.$eval('main h1', (h1) => h1.textContent), 'Newest');
  await page.goBack();
  await arrive(page, '^#/$');
});

const set = (page, name, value) =>
  page.evaluate(async (name, value) => (await import('./js/settings.js')).setSetting(name, value), name, value);
const status = (page) => page.$eval('.last .status', (el) => el.textContent);

/** Every kind of script that the card can have, with its buttons: what it says and where it leads, the main one first. */
const RECORDED = [{ seconds: 65 }];
const CARDS = [
  {
    kind: 'recorded, last used in your ear',
    script: { text: 'Uno dos', lastMode: 'ear' },
    recordings: RECORDED,
    says: 'Recorded · 1:05',
    offers: [['Start in your ear', 'ear/play'], ['Start on screen', 'screen/play']],
  },
  {
    kind: 'recorded, last used on screen',
    script: { text: 'Uno dos', lastMode: 'screen' },
    recordings: RECORDED,
    says: 'Recorded · 1:05',
    offers: [['Start on screen', 'screen/play'], ['Start in your ear', 'ear/play']],
  },
  {
    kind: 'not recorded',
    script: { text: 'Uno dos', lastMode: 'ear' },
    says: 'Not recorded · about 0:02',
    offers: [['Start on screen', 'screen/play'], ['Record your voice', 'record']],
  },
  {
    kind: 'a recording without text',
    script: { text: '', lastMode: 'screen' },
    recordings: RECORDED,
    says: 'No text yet · 1:05 recording',
    offers: [['Start in your ear', 'ear/play'], ['Add text', 'edit']],
  },
  {
    kind: 'empty',
    script: { title: 'Only a name', text: ' \n' },
    says: 'No text or recording yet',
    offers: [['Add text', 'edit'], ['Record your voice', 'record']],
  },
  // It can't start in your ear until one of the two is chosen.
  {
    kind: 'with a new take that waits',
    script: { text: 'Uno dos', lastMode: 'ear' },
    recordings: [...RECORDED, { seconds: 9, state: 'waiting' }],
    says: 'New take waiting for you',
    offers: [['See the recording', 'ear'], ['Start on screen', 'screen/play']],
  },
  {
    kind: 'with a new take that waits, and no text',
    script: { text: '', lastMode: 'ear' },
    recordings: [...RECORDED, { seconds: 9, state: 'waiting' }],
    says: 'New take waiting for you',
    offers: [['See the recording', 'ear'], ['Add text', 'edit']],
  },
];
for (const { kind, script, recordings = [], says, offers } of CARDS) {
  onBoth(`the card of a script: ${kind}`, async (t, size) => {
    const { page } = await startApp(t, { size, path: '#/settings', settings: { countdown: 0 } });
    const id = await create(page, script);
    for (const recording of recordings) await saveRecording(page, id, recording);
    await update(page, id, { lastMode: script.lastMode ?? null }); // recording changes it
    await go(page, '/');
    assert.equal(await status(page), says);
    assert.deepEqual(await seen(page, 'main .last .btn'), offers.map(([name]) => name));
    assert.deepEqual(await seen(page, 'main .last .btn.primary'), [offers[0][0]]);
    for (const [name, path] of offers) {
      // Not with the mouse: just after a full screen closes, a press would count as the second of a double one.
      await (await button(page, name)).evaluate((el) => el.click());
      await arrive(page, `^#/script/${id}/${path}$`);
      await go(page, '/settings');
      await update(page, id, { lastMode: script.lastMode ?? null });
      await go(page, '/');
    }
  });
}

test('a script that was never opened starts in the mode in which its page would open', async (t) => {
  const { page } = await startApp(t, { settings: { lastMode: 'screen' } });
  const id = await create(page, { text: 'Uno dos' });
  await saveRecording(page, id, { seconds: 5 });
  await update(page, id, { lastMode: null });
  await go(page, '/');
  await until(page, () => document.querySelector('.last .btn.primary').textContent === 'Start on screen');
  await set(page, 'lastMode', null);
  await until(page, () => document.querySelector('.last .btn.primary').textContent === 'Start in your ear');
});

test('a browser that can not record does not offer it', async (t) => {
  const { page } = await startApp(t, { scripts: [{ title: 'Uno', text: 'Uno dos' }] });
  await page.evaluateOnNewDocument(() => delete window.MediaRecorder);
  await page.reload();
  await ready(page);
  assert.deepEqual(await seen(page, 'main .last .btn'), ['Start on screen']);
  await update(page, (await call(page, 'allScripts'))[0].id, { text: '' });
  await until(page, () => document.querySelector('.last .btn').textContent === 'Add text');
  assert.deepEqual(await seen(page, 'main .last .btn'), ['Add text']);
});

// ---- what is recorded ----

const recovered = (page) => page.$('.recovered');
const removeRecording = (page, id) =>
  page.evaluate(async (id) => void (await import('./js/undo.js')).removeRecording(id), id);

onBoth('a recording that was cut is announced until it is seen', async (t, size) => {
  const { page } = await startApp(t, { size, scripts: SCRIPTS });
  const { Oldest, Fifth, Fourth } = await idsOf(page);
  assert.equal(await recovered(page), null);
  await saveRecording(page, Fifth, { seconds: 65, cut: true, created: 200 });
  await saveRecording(page, Oldest, { seconds: 9, cut: true, created: 100 });
  await saveRecording(page, Fourth, { seconds: 7 });
  await until(page, () => document.querySelector('.recovered')?.textContent.includes('cut off at 1:05'));
  assert.match(await page.$eval('.recovered', (el) => el.innerText), /What you recorded is safe\./);

  await press(page, 'See the recording');
  await arrive(page, `^#/script/${Fifth}/ear$`);
  await page.click('nav [data-key="nav-home"]');
  await until(page, () => document.querySelector('.recovered')?.textContent.includes('cut off at 0:09'));
  await press(page, 'See the recording');
  await arrive(page, `^#/script/${Oldest}/ear$`);
  await page.click('nav [data-key="nav-home"]');
  await arrive(page, '^#/$');
  await until(page, () => !document.querySelector('.recovered'));
  await page.reload();
  await ready(page);
  assert.equal(await recovered(page), null);
});

test('a full screen opened from Home does not count a recording that was cut as seen', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS, settings: { countdown: 0 } });
  const { Newest, Third } = await idsOf(page);
  const cut = await saveRecording(page, Newest, { seconds: 9, cut: true, created: 100 });
  await saveRecording(page, Third, { seconds: 65, cut: true, created: 200 }); // the one that Home announces
  const isCut = () => page.evaluate(async (id) => (await import('./js/recordings.js')).getRecording(id).cut, cut);
  await until(page, () => document.querySelector('.last .btn.primary')?.textContent === 'Start in your ear');
  await press(page, 'Start in your ear');
  await arrive(page, `^#/script/${Newest}/ear/play$`);
  await page.waitForSelector('.ear');
  await wait(400);
  assert.equal(await isCut(), true, 'nobody has seen its notice');
  await page.keyboard.press('Escape');
  await arrive(page, `^#/script/${Newest}/ear$`);
  await until(page, () => document.querySelector('main').innerText.includes('The recording stopped at 0:09.'));
  await wait(400); // sooner it is the second click of a double one, and does nothing
  await page.click('nav [data-key="nav-home"]');
  await until(page, async (id) => !(await import('./js/recordings.js')).getRecording(id).cut, cut);
});

test('a recording that was cut is not announced while its script is deleted', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS });
  const { Third } = await idsOf(page);
  await saveRecording(page, Third, { seconds: 65, cut: true });
  await page.waitForSelector('.recovered');
  await page.evaluate(async (id) => void (await import('./js/undo.js')).deleteScript(id), Third);
  await until(page, () => !document.querySelector('.recovered'));
  await press(page, 'Undo');
  await page.waitForSelector('.recovered');
});

test('Home follows the recordings of the other tabs, and an Undo, without losing the focus', async (t) => {
  const app = await startApp(t, { scripts: SCRIPTS });
  const { page } = app;
  const { Newest, Third } = await idsOf(page);
  const other = await openTab(app);
  await page.bringToFront();
  await page.focus(`main [data-key="start-screen-${Newest}"]`);
  const recording = await saveRecording(other, Newest, { seconds: 65 });
  await until(page, () => document.querySelector('.last .status').textContent === 'Recorded · 1:05');
  assert.equal(await focused(page), `start-screen-${Newest}`);
  assert.ok(await page.$('.last .voice.big'), 'and its wave');
  await saveRecording(other, Third, { seconds: 30 });
  await until(page, () => document.querySelector('main .rows').textContent.includes('Recorded · 0:30'));
  assert.equal(await focused(page), `start-screen-${Newest}`);

  await removeRecording(page, recording);
  await until(page, () => document.querySelector('.last .status').textContent.startsWith('Not recorded'));
  assert.equal(await page.$('.last .voice.big'), null);
  await press(page, 'Undo');
  await until(page, () => document.querySelector('.last .status').textContent === 'Recorded · 1:05');
});

/** Opens Home here and the app in another tab, and leaves the focus here on a control. */
async function focusedOnHome(t, key, prepare = async () => {}, settings = {}) {
  const app = await startApp(t, { scripts: SCRIPTS, settings });
  const { page } = app;
  const ids = await idsOf(page);
  await prepare(page, ids);
  const other = await openTab(app);
  await page.bringToFront();
  const selector = `main [data-key="${key(ids)}"]`;
  await page.waitForSelector(selector);
  await page.focus(selector);
  return { page, other, ids };
}
const inOther = (other, module, name, ...args) =>
  other.evaluate(async (module, name, args) => void (await (await import(module))[name](...args)), module, name, args);
const markSeen = (other, id) => inOther(other, './js/recordings.js', 'markSeen', id);
const gone = (page, key) => until(page, (key) => !document.querySelector(`main [data-key="${key}"]`), key);
const focusedName = (page) => page.evaluate(() => document.activeElement.textContent);

test('when the button with the focus gives way to another of its script, the focus stays in the card', async (t) => {
  const { page, other, ids } = await focusedOnHome(t, ({ Newest }) => `record-${Newest}`);
  await saveRecording(other, ids.Newest, { seconds: 65 });
  await gone(page, `record-${ids.Newest}`);
  assert.equal(await focused(page), await page.$eval('.last .primary', (el) => el.dataset.key));
});

test('the focus follows the way to the recording while a take waits, and once it was chosen', async (t) => {
  const { page, other, ids } = await focusedOnHome(
    t,
    ({ Newest }) => `start-ear-${Newest}`,
    async (page, { Newest }) => {
      await saveRecording(page, Newest, { seconds: 65 });
      await update(page, Newest, { lastMode: 'screen' }); // so that it is not the main button
    },
  );
  await saveRecording(other, ids.Newest, { seconds: 9, state: 'waiting' });
  await gone(page, `start-ear-${ids.Newest}`);
  assert.equal(await focusedName(page), 'See the recording');
  await inOther(other, './js/undo.js', 'chooseTake', ids.Newest, 'new');
  await until(page, () => document.querySelector('.last .status').textContent === 'Recorded · 0:09');
  assert.equal(await focusedName(page), 'Start in your ear');
});

test('when the recording that was cut is seen in another tab, the focus stays with its script', async (t) => {
  let cut;
  const { page, other, ids } = await focusedOnHome(
    t,
    ({ Third }) => `recovered-${Third}`,
    async (page, { Third, Second }) => {
      await saveRecording(page, Second, { seconds: 9, cut: true, created: 100 });
      cut = await saveRecording(page, Third, { seconds: 65, cut: true, created: 200 });
    },
  );
  await markSeen(other, cut);
  await until(page, () => document.querySelector('.recovered').textContent.includes('0:09'));
  assert.equal(await focused(page), `script-${ids.Third}`, 'and not on the notice of the other one');
});

test('when another script takes the card, the focus stays with the one that had it', async (t) => {
  const { page, other, ids } = await focusedOnHome(t, ({ Newest }) => `start-screen-${Newest}`);
  await update(other, ids.Third, { opened: Date.now() });
  await gone(page, `start-screen-${ids.Newest}`);
  assert.equal(await focused(page), `script-${ids.Newest}`);
});

test('when what had the focus is gone and belongs to no script, the focus goes to the heading', async (t) => {
  const { page, other } = await focusedOnHome(t, () => 'hide-ways');
  await set(other, 'introHidden', true);
  await gone(page, 'hide-ways');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
});

// ---- the two modes ----

/** How many letters fit in a line of each paragraph of the two modes: the fewest. */
const lettersPerLine = (page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    const pen = document.createElement('canvas').getContext('2d');
    const fit = [...document.querySelectorAll('.way p')].map((p) => {
      pen.font = getComputedStyle(p).font;
      return p.getBoundingClientRect().width / (pen.measureText(p.textContent).width / p.textContent.length);
    });
    return Math.floor(Math.min(...fit));
  });

for (const lang of ['en', 'es']) {
  for (const [name, scripts] of [['with scripts', SCRIPTS], ['the first time', []]]) {
    test(`in a narrow computer window the two modes read well, ${name}, in ${lang}`, async (t) => {
      const { page } = await startApp(t, { size: { ...COMPUTER, width: 900 }, scripts, settings: { lang } });
      for (const width of [900, 960, 1099]) {
        await page.setViewport({ width, height: 800 });
        const letters = await lettersPerLine(page);
        assert.ok(letters >= 24, `${letters} letters per line at ${width}`);
      }
    });
  }
}

test('the explanation goes under the recent scripts until there is room beside them', async (t) => {
  const { page } = await startApp(t, { size: { ...COMPUTER, width: 1099 }, scripts: SCRIPTS });
  const beside = () =>
    page.evaluate(() => {
      const [recent, ways] = [...document.querySelector('.below').children].map((el) => el.getBoundingClientRect());
      return ways.left >= recent.right ? 'beside' : ways.top >= recent.bottom ? 'under' : 'over';
    });
  assert.equal(await beside(), 'under');
  await page.setViewport({ width: 1100, height: 800 });
  assert.equal(await beside(), 'beside');
});

onBoth('the explanation leaves when both were used, or when it is hidden, with Undo', async (t, size) => {
  const { page } = await startApp(t, { size, scripts: SCRIPTS.slice(0, 1) });
  const ways = () => seen(page, '.way h3');
  assert.deepEqual(await ways(), ['In your ear', 'On screen']);
  assert.equal(await page.$('[data-key^=try]'), null, 'there is a script to try them with');
  await press(page, 'Hide this explanation');
  await until(page, () => !document.querySelector('.way'));
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
  await until(page, () => document.querySelector('.toast .message')?.textContent.startsWith('Hidden.'));
  await press(page, 'Undo');
  await page.waitForSelector('.way');

  await set(page, 'usedEar', true);
  assert.deepEqual(await ways(), ['In your ear', 'On screen']);
  await set(page, 'usedScreen', true);
  await until(page, () => !document.querySelector('.way'));
  assert.doesNotMatch(await mainText(page), /Two ways|Hide/);
});

test('hiding the explanation with the keyboard leaves the focus on the heading, and it stays hidden', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS });
  await page.focus('[data-key=hide-ways]');
  await page.keyboard.press('Enter');
  await until(page, () => !document.querySelector('.way'));
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
  await page.reload();
  await ready(page);
  assert.equal(await page.$('.way'), null);
});

for (const lang of ['en', 'es']) {
  test(`at 320 px everything of Home can be read and pressed, in ${lang}`, async (t) => {
    const { page } = await startApp(t, { size: { ...PHONE, width: 320, height: 568 }, settings: { lang } });
    const check = async (where) => {
      assert.deepEqual([...(await smallControls(page)), ...(await cutOff(page))], [], where);
    };
    await check('the first time');
    const id = await create(page, { title: 'Bienvenida', text: 'Hola a todos' });
    const last = await create(page, { title: 'Cómo decir tu precio', text: 'Hola' });
    await saveRecording(page, id, { seconds: 65, cut: true, text: 'Otras palabras' });
    await saveRecording(page, last, { seconds: 65 });
    await page.waitForSelector('.recovered');
    await page.waitForSelector('.last .voice.big');
    await check('with scripts');
  });
}

test('editing a script makes it the last one, also without going through its page', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS });
  const { id } = (await call(page, 'allScripts')).find(({ title }) => title === 'Oldest');
  await update(page, id, { text: 'New words', edited: Date.now() });
  await until(page, () => document.querySelector('.last h2').textContent === 'Oldest');
});

test('Home follows the other tabs without losing the focus', async (t) => {
  const app = await startApp(t, { scripts: SCRIPTS });
  const { page } = app;
  const all = await call(page, 'allScripts');
  const idOf = (name) => all.find(({ title }) => title === name).id;
  const other = await openTab(app);
  await page.bringToFront();

  await page.focus(`main [data-key="script-${idOf('Third')}"]`);
  await update(other, idOf('Third'), { title: 'Third, renamed' });
  await until(page, () => document.querySelector('main .rows').textContent.includes('Third, renamed'));
  assert.equal(await focused(page), `script-${idOf('Third')}`);

  await call(other, 'markDeleted', [idOf('Third')], 'some-tab');
  await until(page, () => !document.querySelector('main .rows').textContent.includes('Third'));
  assert.equal(await focused(page), `script-${idOf('Fourth')}`, 'the one that took its place');
  await call(other, 'restoreDeleted', [idOf('Third')]);
  await until(page, () => document.querySelector('main .rows').textContent.includes('Third'));
  assert.equal(await focused(page), `script-${idOf('Fourth')}`);

  await page.focus('main [data-key="new"]');
  await call(other, 'markDeleted', all.map(({ id }) => id), 'some-tab');
  await page.waitForSelector('.demo');
  assert.equal(await focused(page), 'new');
  await call(other, 'restoreDeleted', all.map(({ id }) => id));
  await page.waitForSelector('.last');
  assert.equal(await focused(page), 'new');
});

test('deleting the only script brings back the first page, and Undo the card', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS.slice(0, 1) });
  await page.evaluate(async () => {
    const { allScripts } = await import('./js/store.js');
    const { deleteScript } = await import('./js/undo.js');
    deleteScript(allScripts()[0].id);
  });
  await page.waitForSelector('.demo');
  await press(page, 'Undo');
  await page.waitForSelector('.last');
  assert.equal(await page.$('.demo'), null);
});

// ---- the menu of a computer ----

const recent = (page) => seen(page, '.recents a');

test('the menu of a computer has the four last scripts, except on Home and Library', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS });
  for (const [path, expected] of [
    ['/settings', ['Newest', 'Second', 'Third', 'Fourth']],
    ['/library', []],
    ['/new', ['Newest', 'Second', 'Third', 'Fourth']],
    ['/', []],
    ['/settings/help', ['Newest', 'Second', 'Third', 'Fourth']],
  ]) {
    await go(page, path);
    assert.deepEqual(await recent(page), expected, path);
  }
  await page.click('.recents li:nth-child(3) a');
  await until(page, () => document.querySelector('main h1').textContent === 'Third');
  await until(page, () => document.querySelector('.recents a').textContent === 'Third');
  assert.deepEqual(await seen(page, '.recents a[aria-current]'), ['Third']);
});

test('on a phone the menu has only the four places', async (t) => {
  const { page } = await startApp(t, { size: PHONE, scripts: SCRIPTS, path: '#/settings' });
  assert.deepEqual(await recent(page), []);
});

test('without scripts the menu of a computer names no recent ones', async (t) => {
  const { page } = await startApp(t, { path: '#/settings' });
  assert.deepEqual(await seen(page, '.recents'), []);
  await create(page, { title: 'The first', text: 'Words' });
  await until(page, () => document.querySelector('.recents a')?.textContent === 'The first');
});

test('the recent scripts of the menu follow the other tabs without losing the focus', async (t) => {
  const app = await startApp(t, { scripts: SCRIPTS, path: '#/settings' });
  const { page } = app;
  const all = await call(page, 'allScripts');
  const idOf = (name) => all.find(({ title }) => title === name).id;
  const other = await openTab(app);
  await page.bringToFront();
  await page.focus('.recents li:nth-child(2) a');
  await update(other, idOf('Second'), { title: 'Second, renamed' });
  await until(page, () => document.querySelector('.recents').textContent.includes('renamed'));
  assert.equal(await focused(page), `recent-${idOf('Second')}`);
  await call(other, 'markDeleted', [idOf('Second')], 'some-tab');
  await until(page, () => !document.querySelector('.recents').textContent.includes('renamed'));
  assert.equal(await focused(page), `recent-${idOf('Third')}`);
  assert.deepEqual(await recent(page), ['Newest', 'Third', 'Fourth', 'Fifth']);
});

test('the menu keeps its links while nothing in them changes, or a press on one would be lost', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS });
  await go(page, `/script/${(await call(page, 'allScripts')).find(({ title }) => title === 'Newest').id}/edit`);
  const link = await page.waitForSelector('.recents li:nth-child(2) a');
  await page.type('main textarea', 'More words. ');
  await until(page, async () => (await import('./js/store.js')).allScripts().some(({ text }) => text.includes('More words')));
  assert.equal(await link.evaluate((each) => each.isConnected), true);
  await link.click();
  await until(page, () => document.querySelector('main h1').textContent === 'Second');
});

/** Puts the mouse on something and presses, without letting go. */
async function hold(page, handle) {
  const { x, y } = await handle.clickablePoint();
  await page.mouse.move(x, y);
  await page.mouse.down();
}
const idsOf = async (page) => Object.fromEntries((await call(page, 'allScripts')).map(({ id, title }) => [title, id]));
const stored = (page, title) =>
  until(page, async (title) => (await import('./js/store.js')).allScripts().some((each) => each.title === title), title);

test('a recent script opens also if the title being typed is stored during the press', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS });
  await go(page, `/script/${(await idsOf(page)).Newest}/edit`);
  const { x, y } = await (await page.$('.recents li:nth-child(2) a')).clickablePoint();
  await page.mouse.move(x, y);
  await page.type('main input', '!');
  await page.mouse.down();
  await stored(page, 'Newest!');
  await wait(100);
  assert.deepEqual((await recent(page))[0], 'Newest', 'it waits for the press to end');
  await page.mouse.up();
  await until(page, () => document.querySelector('main h1').textContent === 'Second');
  await until(page, () => document.querySelector('.recents').textContent.includes('Newest!'));
});

test('a press that comes to nothing does not leave the menu behind', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS, path: '#/settings' });
  const ids = await idsOf(page);
  for (const [ending, title] of [['pointerup', 'One'], ['pointercancel', 'Two'], ['blur', 'Three']]) {
    await page.evaluate(() => document.querySelector('.recents a').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
    await update(page, ids.Newest, { title });
    await wait(50);
    assert.equal((await recent(page)).includes(title), false, ending);
    await page.evaluate((ending) => {
      const event = ending === 'blur' ? new Event(ending) : new PointerEvent(ending, { bubbles: true });
      (ending === 'blur' ? window : document.body).dispatchEvent(event);
    }, ending);
    await until(page, (title) => document.querySelector('.recents').textContent.includes(title), title);
  }
});

/** An event of a finger. The first one is the primary one, until none is left. */
const touch = (page, kind, pointerId, selector, isPrimary = pointerId === 1) =>
  page.evaluate(
    (kind, selector, options) => void document.querySelector(selector).dispatchEvent(new PointerEvent(kind, options)),
    kind,
    selector,
    { bubbles: true, pointerId, isPrimary, pointerType: 'touch' },
  );

for (const [where, selector] of [['the menu', '.recents a'], ['the page', 'main h1']]) {
  test(`a finger whose end never came does not stop the menu once ${where} is touched again`, async (t) => {
    const { page } = await startApp(t, { scripts: SCRIPTS, path: '#/settings' });
    const { Newest } = await idsOf(page);
    await touch(page, 'pointerdown', 1, '.recents a');
    await update(page, Newest, { title: 'One' });
    await wait(400);
    assert.equal((await recent(page)).includes('One'), false);
    await touch(page, 'pointerdown', 7, selector, true);
    await touch(page, 'pointerup', 7, selector, true);
    await until(page, () => document.querySelector('.recents').textContent.includes('One'));
  });
}

test('the menu waits for the finger that is pressing it, whatever another one does', async (t) => {
  const { page } = await startApp(t, { scripts: SCRIPTS, path: '#/settings' });
  const ids = await idsOf(page);
  const finger = (...args) => touch(page, ...args);
  const change = (title) => update(page, ids.Newest, { title });
  const isShown = async (title) => (await recent(page)).includes(title);

  await finger('pointerdown', 1, '.recents a');
  await finger('pointerdown', 2, 'main');
  await change('One');
  for (const ending of ['pointerup', 'pointercancel']) await finger(ending, 2, 'main');
  await wait(400);
  assert.equal(await isShown('One'), false, 'another one lifts somewhere else');
  await finger('pointerdown', 3, '.recents a');
  await finger('pointerup', 3, '.recents a');
  await wait(400);
  assert.equal(await isShown('One'), false, 'or in the menu too');
  await finger('pointerdown', 4, '.recents a');
  await finger('pointerup', 1, '.recents a');
  await wait(400);
  assert.equal(await isShown('One'), false, 'the last one is still there');
  await finger('pointerup', 4, '.recents a');
  await until(page, () => document.querySelector('.recents').textContent.includes('One'));
});

test('Start on Home works also if another tab changes the script during the press', async (t) => {
  const app = await startApp(t, { scripts: SCRIPTS, settings: { countdown: 0 } });
  const { page } = app;
  const { Newest, Oldest } = await idsOf(page);
  const start = await button(page, 'Start on screen');
  await update(page, Oldest, { text: 'Words that Home does not show' });
  await wait(50);
  assert.equal(await start.evaluate((each) => each.isConnected), true, 'nothing to draw again');
  await hold(page, start);
  await update(page, Newest, { title: 'Renamed' });
  await wait(50);
  await page.mouse.up();
  await arrive(page, '/screen/play$');
});

test('the first page works also if another tab makes a script during the press', async (t) => {
  const { page } = await startApp(t);
  await hold(page, await button(page, 'New script'));
  await create(page, { title: 'From another tab', text: 'Words' });
  await wait(50);
  await page.mouse.up();
  await arrive(page, '^#/new$');
  await go(page, '/');
  assert.deepEqual(await seen(page, 'main .last h2'), ['From another tab']);
});

test('trying the practice script while it can be undone brings it back, and there is only one', async (t) => {
  const { page } = await startApp(t);
  await page.click('[data-key=try-screen]');
  await arrive(page, '/screen$');
  const [{ id }] = await call(page, 'allScripts');
  await page.evaluate(async (id) => void (await import('./js/undo.js')).deleteScript(id), id);
  await go(page, '/');
  await page.waitForSelector('.demo');
  await page.click('[data-key=try-screen]');
  await arrive(page, `^#/script/${id}/screen$`);
  await press(page, 'Undo');
  await wait(100);
  assert.deepEqual((await call(page, 'allScripts')).map((each) => each.id), [id]);
  assert.equal((await allStored(page)).length, 1);
});

test('it is also brought back if it was deleted before the database had it', async (t) => {
  const { page } = await startApp(t);
  const ids = await page.evaluate(async () => {
    const { practiceScript } = await import('./js/practice.js');
    const { deleteScript } = await import('./js/undo.js');
    const { getScript } = await import('./js/store.js');
    const db = await new Promise((resolve) => {
      indexedDB.open('reverb').onsuccess = ({ target }) => resolve(target.result);
    });
    // While this goes on, the app's writes wait.
    let busy = true;
    const scripts = db.transaction('scripts', 'readwrite').objectStore('scripts');
    const goOn = () => busy && (scripts.count().onsuccess = goOn);
    goOn();
    const { id } = await practiceScript();
    deleteScript(id);
    while (getScript(id)) await new Promise((resolve) => setTimeout(resolve, 10));
    busy = false;
    db.close();
    await new Promise((resolve) => setTimeout(resolve, 300));
    return [id, (await practiceScript()).id];
  });
  assert.equal(ids[1], ids[0]);
  await press(page, 'Undo');
  await wait(100);
  assert.deepEqual((await allStored(page)).map(({ id }) => id), [ids[0]]);
});

test('the live prompter stops when the device begins to prefer less motion', async (t) => {
  const { page } = await startApp(t);
  const prefer = (value) => page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value }]);
  await demoStarted(page);
  await moves(page);
  await prefer('reduce');
  await until(page, () => document.querySelector('.demo button').ariaLabel === 'Play');
  await wait(100); // the last frame gets to the screen
  assert.equal(await movement(page), 0);
  await press(page, 'Play');
  await moves(page);
  await prefer('no-preference');
  await wait(100); // the page is told of each change with a frame
  await prefer('reduce');
  await until(page, () => document.querySelector('.demo button').ariaLabel === 'Play');
});

test('in a hidden tab the live prompter does no work', async (t) => {
  const { page, browser } = await startApp(t);
  await demoStarted(page);
  await moves(page);
  await page.evaluate(() => {
    const ask = window.requestAnimationFrame;
    window.frames_ = 0;
    window.requestAnimationFrame = (step) => ask((now) => step(now, (window.frames_ += 1)));
  });
  const other = await browser.newPage();
  await other.bringToFront();
  await until(page, () => document.hidden).catch(() => {});
  assert.equal(await page.evaluate(() => document.hidden), true);
  const frames = await page.evaluate(() => window.frames_);
  const before = await place(page);
  await wait(600);
  assert.equal(await page.evaluate(() => window.frames_), frames);
  assert.equal(await place(page), before);
  await page.bringToFront();
  await moves(page);
});

test('of a long title the card shows two lines, and nothing of the third', async (t) => {
  const { page } = await startApp(t, { size: PHONE, scripts: [{ title: 'A title that goes on and on '.repeat(8), text: 'Words' }] });
  const lines = await page.$eval('.last h2', (heading) => {
    const clip = [heading, ...heading.querySelectorAll('*')].find((each) => getComputedStyle(each).overflow === 'hidden');
    const text = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT).nextNode();
    const words = document.createRange();
    words.selectNodeContents(text);
    const lineHeight = parseFloat(getComputedStyle(heading).lineHeight);
    // The box of the letters is taller than their line, and centred on it.
    const tops = [...words.getClientRects()].map(({ top, height }) => Math.round(top + (height - lineHeight) / 2));
    return new Set(tops.filter((top) => top < clip.getBoundingClientRect().bottom - 1)).size;
  });
  assert.equal(lines, 2);
});
