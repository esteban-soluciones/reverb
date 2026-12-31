// The app as a person goes through it, from one end to the other, and every way out of every place. Everything is
// pressed for real, where it is on the screen.

import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { saveRecording, toneFile } from './audio-tools.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { create, nextWindow, stored, withoutInstallOffer } from './store-tools.js';

const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000, polling: 50 }, ...args);
const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const back = (page) => page.evaluate(() => history.back());
const setting = (page, name) =>
  page.evaluate(async (name) => (await import('./js/settings.js')).getSettings()[name], name);
const set = (page, name, value) =>
  page.evaluate(async (name, value) => (await import('./js/settings.js')).setSetting(name, value), name, value);
const hash = (page) => page.evaluate(() => location.hash);
const isPhone = (size) => size === PHONE;

/** Waits for a page to be drawn, with nothing over it. `path` can be a pattern. */
async function arrive(page, path) {
  const [source, exact] = path instanceof RegExp ? [path.source, false] : [`#${path}`, true];
  try {
    await until(
      page,
      (source, exact) =>
        (exact ? location.hash === source : new RegExp(source).test(location.hash)) &&
        document.querySelector('main h1, #full h1') &&
        !document.querySelector('[role=dialog]') &&
        !history.state.layer,
      source,
      exact,
    );
  } catch {
    const open = await page.$$eval('[role=dialog]', (sheets) => sheets.length);
    assert.fail(`expected ${path}, and it is ${await hash(page)} with ${open} sheets open`);
  }
}

/** The middle of what `selector` shows, once it is still and nothing covers it. */
async function placeOf(page, selector) {
  const handle = await page
    .waitForFunction(
      (selector) => {
        const el = [...document.querySelectorAll(selector)].find((each) => each.checkVisibility());
        if (!el) return null;
        el.scrollIntoView({ block: 'nearest' });
        let { x, y, width, height } = el.getBoundingClientRect();
        x += width / 2;
        y += height / 2;
        const last = window.lastPlace;
        window.lastPlace = { el, x, y };
        if (last?.el !== el || last.x !== x || last.y !== y) return null; // it is still moving
        const top = document.elementFromPoint(x, y);
        if (el.contains(top)) return { x, y };
        el.scrollIntoView({ block: 'center' }); // it may be under one of the bars
        return null;
      },
      { timeout: 5000, polling: 50 },
      selector,
    )
    .catch(() => assert.fail(`${selector} can't be pressed at ${page.url()}`));
  return handle.jsonValue();
}

/** With a finger on a phone and the mouse on a computer. */
async function press(page, size, selector) {
  const { x, y } = await placeOf(page, selector);
  if (isPhone(size)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

/** When what is under the finger changes, the second tap of a double tap does not count. */
const afterDoubleTap = () => new Promise((resolve) => setTimeout(resolve, 400));

/**
 * Closes the messages, also the ones that wait for their turn. After many things in a row there are several, and one
 * could come up under the finger between looking for a button and pressing it.
 */
const closeMessages = (page) =>
  page.evaluate(() => {
    const last = () => document.querySelector('#toast .toast:not(.off) .icon-btn');
    while (last()) last().click();
  });

/** The same test on a phone and on a computer. */
function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const SCRIPT = 'Hoy les muestro mi mesa.\n\nEs pequeña, pero me gusta.';

/** Waits until it is recording and there is something to lose. Not a certain second: a busy computer can pass over it. */
const untilRecorded = (page) =>
  until(page, () => /[1-9]$/.test(document.querySelector('.rec[data-phase=recording] [role=timer]')?.textContent));

test('from nothing to filming with only a finger, on a phone', async (t) => {
  const { page } = await startApp(t, { size: PHONE });
  const tap = (selector) => press(page, PHONE, selector);

  await writeByFinger(page, tap);
  await adjust(page, tap);
  await tap('[data-key=start]');
  await checkFilming(page);
  await tap('.ending .btn.text');
  await checkHome(page);
});

test('from nothing to filming with only the keyboard, on a computer', async (t) => {
  const { page } = await startApp(t, { size: COMPUTER });
  const enter = enterWith(page);

  await writeByKeyboard(page, enter);
  await adjust(page, enter);
  await enter('[data-key=start]');
  await checkFilming(page);
  await enter('.ending .btn.text');
  await checkHome(page);
});

test('from nothing to filming with your voice, with only a finger, on a phone', async (t) => {
  const { page } = await startApp(t, { size: PHONE });
  const tap = (selector) => press(page, PHONE, selector);

  await writeByFinger(page, tap);
  await tap('[data-key=tab-ear]');
  await arrive(page, /^#\/script\/[^/]+\/ear$/);
  await tap('[data-key=start]');
  await checkRecording(page);
  await tap('.rec [data-key=stop]');
  await checkVoice(page);
  await afterDoubleTap();
  await tap('[data-key=start]');
  await checkFilmingWithVoice(page);
  await tap('.ending .btn.text');
  await checkHome(page);
});

test('from nothing to filming with your voice, with only the keyboard, on a computer', async (t) => {
  const { page } = await startApp(t, { size: COMPUTER });
  const enter = enterWith(page);

  await writeByKeyboard(page, enter);
  await tabTo(page, '[data-key=tab-screen]');
  await page.keyboard.press('ArrowLeft');
  await arrive(page, /^#\/script\/[^/]+\/ear$/);
  await enter('[data-key=start]');
  await checkRecording(page);
  await page.keyboard.press('Space');
  await checkVoice(page);
  await enter('[data-key=start]');
  await checkFilmingWithVoice(page);
  await enter('.ending .btn.text');
  await checkHome(page);
});

async function writeByFinger(page, tap) {
  await tap('main [data-key=new]');
  await arrive(page, '/new');
  await tap('[data-key=new-write]');
  await until(page, () => document.activeElement.id === 'f-text'); // ready to paste, without another tap
  await page.keyboard.sendCharacter(SCRIPT); // what the keyboard of a phone does when it pastes
  await tap('[data-key=done]');
  await arrive(page, /^#\/script\/[^/]+\/screen$/);
}

/** Tab until something has the focus, as somebody without a mouse would. */
async function tabTo(page, selector) {
  for (let i = 0; i < 60; i += 1) {
    if (await page.evaluate((selector) => document.activeElement.matches(selector), selector)) return;
    await page.keyboard.press('Tab');
  }
  assert.fail(`Tab does not get to ${selector} at ${await hash(page)}`);
}
const enterWith = (page) => async (selector) => {
  await tabTo(page, selector);
  await page.keyboard.press('Enter');
};

async function writeByKeyboard(page, enter) {
  await copy(page, SCRIPT);
  await enter('main [data-key=new]');
  await arrive(page, '/new');
  await tabTo(page, '#new-text');
  await page.keyboard.down('Control');
  await page.keyboard.press('v');
  await page.keyboard.up('Control');
  await until(page, () => document.activeElement.id === 'f-text');
  await enter('[data-key=done]');
  await arrive(page, /^#\/script\/[^/]+\/screen$/);
}

/** Copies a text from somewhere that is not the app, and leaves the page as it was. */
async function copy(page, text) {
  await page.evaluate((text) => {
    const source = Object.assign(document.createElement('textarea'), { id: 'source', value: text });
    document.body.append(source);
    source.select();
  }, text);
  await page.keyboard.down('Control');
  await page.keyboard.press('c');
  await page.keyboard.up('Control');
  await page.evaluate(() => document.getElementById('source').remove());
}

/** Makes it faster and narrower than the first time, with one press each. */
async function adjust(page, press) {
  const [speed, width] = [await setting(page, 'speed'), await setting(page, 'width')];
  await press('[data-key=speed-more]');
  await press('[data-key=width-less]');
  assert.ok((await setting(page, 'speed')) > speed);
  assert.ok((await setting(page, 'width')) < width);
}

/** The countdown goes by, the text moves by itself, and it ends. */
async function checkFilming(page) {
  await page.waitForSelector('.prompter .countdown', { timeout: 5000 });
  assert.equal(await page.$eval('.prompter .copy', (el) => el.textContent.includes('Hoy les muestro mi mesa.')), true);
  await page.waitForSelector('.ending:not([data-early])', { timeout: 30_000 });
}

/** The countdown goes by, and it records with the text in sight. */
async function checkRecording(page) {
  await page.waitForSelector('.rec .countdown', { timeout: 5000 });
  assert.match(await page.$eval('.rec', (el) => el.textContent), /Hoy les muestro mi mesa\./);
  await untilRecorded(page);
}

/** The script has the voice, ready to film with it. */
async function checkVoice(page) {
  await arrive(page, /^#\/script\/[^/]+\/ear$/);
  await until(page, () => /^0:0[1-9]$/.test(document.querySelectorAll('.times span')[1]?.textContent));
}

/** The countdown goes by, it sounds by itself, and it ends. */
async function checkFilmingWithVoice(page) {
  await page.waitForSelector('.ear .countdown', { timeout: 5000 });
  // Only a sound that has been heard whole ends.
  await page.waitForSelector('.ear .ending:not([data-early])', { timeout: 15_000 });
}

async function checkHome(page) {
  await arrive(page, '/');
  const card = await page.$eval('.last', (el) => el.textContent);
  assert.match(card, /Hoy les muestro mi mesa/);
  assert.ok(await page.$('.last [data-key^=start-]'), 'it can be started again');
}

/** The ways to take a sheet away. The options of a computer are a menu, that has no Close. */
const closings = (page, size) => ({
  Close: () => press(page, size, '[role=dialog] header .icon-btn'),
  Esc: () => page.keyboard.press('Escape'),
  Back: () => back(page),
  async 'a press outside'() {
    await placeOf(page, '[role=dialog] button'); // it has stopped moving
    if (isPhone(size)) await page.touchscreen.tap(size.width / 2, 6);
    else await page.mouse.click(size.width - 5, size.height - 5);
  },
});

onBoth('every place has a way out', async (t, size) => {
  const { page, browser, profile } = await startApp(t, { size });
  const session = await browser.target().createCDPSession();
  await session.send('Browser.setDownloadBehavior', { behavior: 'deny' }); // saving a file is for other tests
  await withoutInstallOffer(page);
  const id = await create(page, { title: 'Mi mesa', text: SCRIPT, lang: 'es' });
  const script = `/script/${id}/screen`;
  const edit = `/script/${id}/edit`;
  const tap = (selector) => press(page, size, selector);
  const wrong = [];
  let exits = 0;

  /**
   * Arrives at a place and leaves it, once for each way out.
   *
   * @param {string[]} way the pages before the place and, last, its own
   * @param {Record<string, [() => Promise<void>, string | RegExp]>} ways what to do, and the page where it leads
   * @param {() => Promise<void>} [open] what is left to do on the last page to be in the place
   */
  async function leave(place, way, ways, open = async () => {}) {
    assert.ok(Object.keys(ways).length >= 3, `${place} has at least three ways out`);
    for (const [name, [act, to]] of Object.entries(ways)) {
      try {
        const wasFull = await page.$eval('#full', (el) => !el.hidden);
        for (const path of way) {
          await go(page, path);
          await arrive(page, path);
        }
        if (wasFull) await afterDoubleTap();
        await closeMessages(page);
        await open();
        await act();
        await arrive(page, to);
        exits += 1;
      } catch (error) {
        wrong.push(`${place}, ${name}: ${error.message}`);
        await page.keyboard.press('Escape');
      }
    }
  }

  /** The four places of the menu, in sight on every page that is not a full screen. */
  const menu = {};
  for (const path of ['/', '/library', '/new', '/settings']) {
    menu[`menu ${path}`] = [() => tap(`nav .item[href="#${path}"]`), path];
  }
  const crumb = () => tap('.crumb');
  const goBack = () => back(page);

  await leave('Home', ['/settings', '/'], {
    ...menu,
    'a script': [() => tap(`main [data-key="script-${id}"]`), script],
    'New script': [() => tap('main [data-key=new]'), '/new'],
    Record: [() => tap(`[data-key="record-${id}"]`), `/script/${id}/record`],
    'Start on screen': [() => tap(`[data-key="start-screen-${id}"]`), `${script}/play`], // the last: from here on it opens in this mode
    Back: [goBack, '/settings'],
  }, afterDoubleTap);
  await leave('Library', ['/', '/library'], {
    ...menu,
    'a script': [() => tap(`main [data-key="script-${id}"]`), script],
    Back: [goBack, '/'],
  });

  const file = join(profile, 'one.txt');
  await writeFile(file, 'Un guion que ya existía');
  const sound = join(profile, 'one.wav');
  await writeFile(sound, toneFile(1));
  /** Chooses a file with the button that asks for it. */
  const choose = (button, path) => async () => {
    const [chooser] = await Promise.all([page.waitForFileChooser({ timeout: 5000 }), tap(button)]);
    await chooser.accept([path]);
  };
  const openings = {
    'open a text': [choose('[data-key=new-file]', file), /^#\/script\/[^/]+\/screen$/],
    'open an audio': [choose('[data-key=new-file]', sound), /^#\/script\/[^/]+\/ear$/],
  };
  await leave('New', ['/library', '/new'], {
    ...menu,
    write: isPhone(size)
      ? [() => tap('[data-key=new-write]'), '/new/write']
      : [
          async () => {
            await tap('#new-text');
            await page.keyboard.type('Hola');
          },
          /^#\/(new\/write|script\/[^/]+\/edit)$/,
        ],
    ...openings,
    'record now': [() => tap('[data-key=new-record]'), '/record'],
    Back: [goBack, '/library'],
  });
  await leave('Settings', ['/library', '/settings'], {
    ...menu,
    Help: [() => tap('[data-key=help]'), '/settings/help'],
    About: [() => tap('[data-key=about]'), '/settings/about'],
    Back: [goBack, '/library'],
  });
  for (const parent of ['/', '/library']) {
    await leave(`Script, from ${parent}`, [parent, script], {
      ...menu,
      'back link': [crumb, parent],
      Back: [goBack, parent],
    });
  }
  const heard = await create(page, { title: 'Mi voz', text: SCRIPT, lang: 'es' });
  const ear = `/script/${heard}/ear`;
  const record = `/script/${heard}/record`;
  const switchMode = { 'the other mode': [() => tap('[data-key=tab-screen]'), `/script/${heard}/screen`] };
  const silent = await create(page, { title: 'Sin voz', text: SCRIPT, lang: 'es' });
  const silentEar = `/script/${silent}/ear`;
  /** With the button of the script or of the screen that records. It ends when the script has the audio. */
  const useAudio = (button) => async () => {
    await choose(button, sound)();
    await page.waitForSelector('[data-key=again], [data-key=keep]', { timeout: 5000 });
  };
  await leave('Script, in your ear, without a recording', ['/library', silentEar], {
    'the other mode': [() => tap('[data-key=tab-screen]'), `/script/${silent}/screen`],
    Record: [() => tap('[data-key=start]'), `/script/${silent}/record`],
    'back link': [crumb, '/library'],
    'Use an audio file': [useAudio('[data-key=audio-file]'), silentEar],
  });
  await saveRecording(page, heard, { seconds: 5 });
  await leave('Script, in your ear', ['/library', ear], {
    ...menu,
    ...switchMode,
    Start: [() => tap('[data-key=start]'), `${ear}/play`],
    'Record again': [() => tap('[data-key=again]'), record],
    Edit: [() => tap('[data-key=edit]'), `/script/${heard}/edit`],
    'back link': [crumb, '/library'],
    Back: [goBack, '/library'],
  });
  await leave('Home, with a recording', ['/settings', ear, '/'], {
    'Start in your ear': [() => tap(`[data-key="start-ear-${heard}"]`), `${ear}/play`],
    'Start on screen': [() => tap(`[data-key="start-screen-${heard}"]`), `/script/${heard}/screen/play`],
    'See all': [() => tap('main [data-key=all]'), '/library'],
    Back: [goBack, ear],
  }, afterDoubleTap);
  await leave('Edit, from In your ear', [ear, `/script/${heard}/edit`], {
    Done: [() => tap('[data-key=done]'), ear],
    'back link': [crumb, ear],
    Back: [goBack, ear],
  });
  await saveRecording(page, heard, { seconds: 4, state: 'waiting' });
  await leave('Script, with a take that waits', ['/', ear], {
    ...switchMode,
    'back link': [crumb, '/'],
    Back: [goBack, '/'],
    'Keep the current one': [
      async () => {
        await tap('[data-key=keep]');
        await page.waitForSelector('[data-key=again]', { timeout: 5000 });
        await afterDoubleTap();
      },
      ear,
    ],
  });
  await saveRecording(page, id, { seconds: 4, cut: true });
  await leave('Home, with a recording that was cut', ['/library', '/'], {
    ...menu,
    Back: [goBack, '/library'],
    'See the recording': [() => tap('main [data-key^=recovered-]'), `/script/${id}/ear`],
  });
  await leave('Edit', [script, edit], {
    ...menu,
    Done: [() => tap('[data-key=done]'), script],
    'back link': [crumb, script],
    Back: [goBack, script],
    Esc: [() => page.keyboard.press('Escape'), script],
  });
  await leave('Edit, with nothing written', ['/new', '/new/write'], {
    ...menu,
    Done: [() => tap('[data-key=done]'), '/new'],
    'back link': [crumb, '/new'],
    Back: [goBack, '/new'],
    Esc: [() => page.keyboard.press('Escape'), '/new'],
  });
  for (const path of ['/settings/help', '/settings/about']) {
    await leave(`${path}`, ['/settings', path], {
      ...menu,
      'back link': [crumb, '/settings'],
      Back: [goBack, '/settings'],
    });
  }
  await leave('Script not here', ['/', '/script/none/screen'], {
    ...menu,
    'Go to Library': [() => tap('main [data-key=library]'), '/library'],
    Back: [goBack, '/'],
  });
  await leave('F3 Prompter', ['/library', script, `${script}/play`], {
    Exit: [() => tap('[data-key=exit]'), script],
    Esc: [() => page.keyboard.press('Escape'), script],
    Back: [goBack, script],
  }, afterDoubleTap);

  /** The ways out of a full screen, that lead to the same page. */
  const simply = (path) => ({
    Exit: [() => tap('[data-key=exit]'), path],
    Esc: [() => page.keyboard.press('Escape'), path],
    Back: [goBack, path],
  });

  // F2, and what it offers when it ends.
  const filmed = await create(page, { title: 'Mi voz', text: SCRIPT, lang: 'es' });
  const filmedEar = `/script/${filmed}/ear`;
  const recorded = await saveRecording(page, filmed, { seconds: 30 });
  await leave('F2 In your ear', ['/library', filmedEar, `${filmedEar}/play`], simply(filmedEar), afterDoubleTap);
  await leave('F2 In your ear, from Home', ['/library', '/'], simply(filmedEar), async () => {
    await afterDoubleTap(); // of the way out before this one
    await tap(`[data-key="start-ear-${filmed}"]`);
    await page.waitForSelector('#full .ear', { timeout: 5000 });
    await afterDoubleTap();
  });
  await page.evaluate(async (id) => void (await import('./js/undo.js')).removeRecording(id), recorded);
  await saveRecording(page, filmed, { seconds: 1 });
  await set(page, 'countdown', 0);
  await leave('F2 In your ear, at the end', ['/library', filmedEar, `${filmedEar}/play`], {
    'Try it on screen': [() => tap('.ending .btn:nth-of-type(2)'), `/script/${filmed}/screen/play`],
    'Back to script': [() => tap('.ending .btn:nth-of-type(3)'), filmedEar],
    'Go to Home': [() => tap('.ending .btn:nth-of-type(4)'), '/'],
    ...simply(filmedEar),
  }, async () => {
    await page.waitForSelector('.ear .ending:not([data-early])', { timeout: 5000 });
    await afterDoubleTap();
  });

  // With the countdown there is nothing to lose yet.
  const spoken = await create(page, { title: 'Mi toma', text: SCRIPT, lang: 'es' });
  const spokenEar = `/script/${spoken}/ear`;
  const counting = async () => {
    await page.waitForSelector('.rec .countdown', { timeout: 5000 });
    await afterDoubleTap();
  };
  await set(page, 'countdown', 10);
  await leave('F1 Recording, before it starts', [spokenEar, `/script/${spoken}/record`], simply(spokenEar), counting);
  await leave('F1 Recording, without a script, before it starts', ['/library', '/new', '/record'], simply('/new'), counting);

  await set(page, 'countdown', 0);
  /** Opens it with its button, and waits until there is something to lose. */
  const recording = (key) => async () => {
    await afterDoubleTap(); // of the way out before this one
    await tap(`[data-key=${key}]`);
    await untilRecorded(page);
  };
  const inSheet = (n) => () => tap(`[role=dialog] .acts .btn:nth-of-type(${n})`);
  const discarding = (act) => async () => {
    await act();
    await page.waitForSelector('[role=dialog]', { timeout: 5000 });
    await afterDoubleTap();
    await inSheet(3)();
  };
  const discarded = (path) =>
    Object.fromEntries(
      Object.entries(simply(path)).map(([name, [act, to]]) => [`${name}, and Discard`, [discarding(act), to]]),
    );
  const stop = () => tap('[data-key=stop]');
  await leave('F1 Recording', ['/library', spokenEar], { ...discarded(spokenEar), Stop: [stop, spokenEar] }, recording('start'));
  await leave('F1 Recording, without a script', ['/library', '/new'], {
    ...discarded('/new'),
    Stop: [stop, /^#\/script\/[^/]+\/ear$/],
  }, recording('new-record'));
  /** The answers to a question that go on recording. From there, the way out is the one of the same name. */
  const onwards = (path, answers) =>
    Object.fromEntries(
      Object.entries(answers).map(([name, act]) => [
        `${name}, and then Discard`,
        [
          async () => {
            await act();
            await until(page, () => document.querySelector('.rec').dataset.phase === 'recording');
            await untilRecorded(page);
            await afterDoubleTap();
            await discarding(simply()[name]?.[0] ?? goBack)();
          },
          path,
        ],
      ]),
    );
  await leave('Leave recording', ['/library', spokenEar], {
    ...onwards(spokenEar, { ...closings(page, size), 'Keep recording': inSheet(1) }),
    'Save what I have': [inSheet(2), spokenEar],
  }, async () => {
    await recording('again')();
    await tap('[data-key=exit]');
    await page.waitForSelector('[role=dialog]', { timeout: 5000 });
    await afterDoubleTap();
  });
  // It asks from ten seconds on: the clock of the page goes forward, and never back.
  await page.evaluate(() => {
    const { now } = Performance.prototype;
    window.ahead = 0;
    performance.now = () => now.call(performance) + window.ahead;
  });
  const longEar = `/script/${await create(page, { title: 'Mi toma larga', text: SCRIPT, lang: 'es' })}/ear`;
  await leave('Start over', ['/library', longEar], {
    ...onwards(longEar, {
      ...closings(page, size),
      'Keep recording': inSheet(2),
      'Start over': async () => {
        await inSheet(1)();
        await until(page, () => /^0:0\d$/.test(document.querySelector('.rec [role=timer]').textContent));
      },
    }),
    'Keep recording, and then Stop': [
      async () => {
        await inSheet(2)();
        await until(page, () => document.querySelector('.rec').dataset.phase === 'recording');
        await afterDoubleTap();
        await stop();
      },
      longEar,
    ],
  }, async () => {
    await recording('start')();
    await page.evaluate(() => (window.ahead += 10_000));
    await tap('.rec [data-key=over]');
    await page.waitForSelector('[role=dialog]', { timeout: 5000 });
    await afterDoubleTap();
  });
  await page.evaluate(() => {
    MediaDevices.prototype.getUserMedia = () => Promise.reject(new DOMException('No', 'NotAllowedError'));
  });
  await leave('F1 Recording, without permission', ['/library', ear, record], {
    ...simply(ear),
    'Use an audio file': [useAudio('.trouble [data-key=audio-file]'), ear],
  }, async () => {
    await page.waitForSelector('.rec .trouble', { timeout: 5000 });
    await afterDoubleTap();
  });
  await afterDoubleTap();
  await page.evaluate(() => delete window.MediaRecorder);
  await leave('New, where the browser can not record', ['/library', '/new'], {
    ...menu,
    ...openings,
    Back: [goBack, '/library'],
  });
  const another = `/script/${await create(page, { title: 'Otro', text: SCRIPT, lang: 'es' })}`;
  await leave('Script, where the browser can not record', ['/library', `${another}/ear`], {
    ...menu,
    'the other mode': [() => tap('[data-key=tab-screen]'), `${another}/screen`],
    'back link': [crumb, '/library'],
    Back: [goBack, '/library'],
    'Use an audio file': [
      async () => {
        await choose('[data-key=start]', sound)();
        await page.waitForSelector('[data-key=listen]', { timeout: 5000 });
      },
      `${another}/ear`,
    ],
  });

  /** What takes a sheet away, and leaves the person where they were. */
  const close = (path) =>
    Object.fromEntries(Object.entries(closings(page, size)).map(([name, act]) => [name, [act, path]]));
  const open = (key) => async () => {
    await tap(`[data-key="${key}"]`);
    await page.waitForSelector('[role=dialog]', { timeout: 5000 });
  };
  const option = (n) => () => tap(`[role=dialog] .menu-item:nth-of-type(${n})`);
  const fromTheEnd = (n) => () => tap(`[role=dialog] .menu-item:nth-last-of-type(${n})`);

  for (const [path, key] of [['/library', `more-${id}`], [script, 'more']]) {
    const { Close, ...others } = close(path);
    await leave(`More options, on ${path}`, ['/', path], {
      ...(isPhone(size) && { Close }),
      ...others,
      Edit: [option(1), edit],
      'Save the text as a file': [fromTheEnd(4), path],
      'Save the recording as a file': [fromTheEnd(3), path],
      'Remove the recording, and Undo': [
        async () => {
          await fromTheEnd(2)();
          await tap('.toast .btn');
        },
        path,
      ],
      Duplicate: [option(2), /^#\/script\/[^/]+\/screen$/],
    }, open(key));
  }
  for (const path of [script, '/settings']) {
    await leave(`Teleprompter glass, on ${path}`, ['/', path], {
      ...close(path),
      'Turn on Mirror, and Close': [
        async () => {
          await tap('[role=dialog] .btn.wide');
          assert.equal(await setting(page, 'mirror'), true);
          await tap('[role=dialog] header .icon-btn');
        },
        path,
      ],
    }, open('glass'));
    await leave(`the remote, on ${path}`, ['/', path], close(path), open('remote'));
  }
  await leave('Install', ['/', '/settings'], {
    ...close('/settings'),
    'Got it': [() => tap('[role=dialog] .btn.primary'), '/settings'],
  }, open('install'));

  assert.deepEqual(wrong, []);
  assert.ok(exits > 80, `only ${exits} ways out`);

  // The last option, last: the script goes away.
  await go(page, script);
  await arrive(page, script);
  await open('more')();
  await tap('[role=dialog] .menu-item.danger');
  await arrive(page, '/library');
});

test('the floating window stays while the person moves around, and has its ways out', async (t) => {
  const { page, browser } = await startApp(t, { path: '#/library' });
  const id = await create(page, { title: 'Mi mesa', text: SCRIPT, lang: 'es' });
  const script = `/script/${id}/screen`;
  const isOpen = () => page.evaluate(async () => (await import('./js/floating.js')).floatingScript() !== null);
  const ways = {
    'its own Close': (win) => win.close(),
    Esc: (win) => win.keyboard.press('Escape').catch(() => {}), // it goes before it can answer
    'the button of the script': () => press(page, COMPUTER, '[data-key=float]'),
  };
  for (const [name, act] of Object.entries(ways)) {
    await go(page, script);
    await arrive(page, script);
    const opened = nextWindow(browser);
    await press(page, COMPUTER, '[data-key=float]');
    const win = await opened;
    await until(win, () => document.querySelector('.float .veil'));
    for (const path of ['/', '/settings', `/script/${id}/edit`, script]) {
      await go(page, path);
      await arrive(page, path);
      assert.equal(await isOpen(), true, `open at ${path}`);
    }
    await act(win);
    await until(page, async () => (await import('./js/floating.js')).floatingScript() === null).catch(() =>
      assert.fail(`${name} does not close it`),
    );
    await arrive(page, script);
  }
  assert.deepEqual(await stored(page, id, 'text'), [SCRIPT]);
});
