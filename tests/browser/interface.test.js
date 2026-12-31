// The shared pieces, driven through the app's own modules.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveRecording } from './audio-tools.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { ready } from './store-tools.js';

const SPEED_UP = 5;

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

/** Opens the app with its timers running several times faster, and notes in `log` what each message ends in. */
async function startQuick(t, options) {
  const app = await startApp(t, options);
  await app.page.evaluateOnNewDocument((speedUp) => {
    const { setTimeout: wait } = window;
    const now = performance.now.bind(performance);
    window.setTimeout = (work, time, ...rest) => wait(work, time / speedUp, ...rest);
    performance.now = () => now() * speedUp;
    window.log = [];
  }, SPEED_UP);
  await app.page.reload();
  // The page is drawn once more when the scripts are read, which moves the focus.
  await app.page.evaluate(async () => void (await (await import('./js/store.js')).openStore()));
  await ready(app.page);
  await app.page.evaluate(async () => {
    const { undoToast } = await import('./js/ui/toast.js');
    window.offerUndo = (text, name = text) =>
      undoToast(text, { undo: () => log.push(`undo ${name}`), expired: () => log.push(`expired ${name}`) });
  });
  return app;
}

const toast = (page, text) => page.evaluate(async (text) => (await import('./js/ui/toast.js')).toast(text), text);
const hideToasts = (page, hidden) =>
  page.evaluate(async (hidden) => (await import('./js/ui/toast.js')).hideToasts(hidden), hidden);
const shown = (page) => page.$$eval('#toast .toast:not(.off) .message', (all) => all.map((el) => el.textContent));
const log = (page) => page.evaluate(() => log);
/** Waits in the app's own quick time. */
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time / SPEED_UP));

async function waitUntil(done) {
  const deadline = Date.now() + 5000;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
}

async function showsOnly(page, ...texts) {
  await page.waitForFunction(
    (texts) =>
      JSON.stringify([...document.querySelectorAll('#toast .toast:not(.off) .message')].map((el) => el.textContent)) === texts,
    { timeout: 5000 },
    JSON.stringify(texts),
  );
}

test('a message is announced and leaves after 4 s', async (t) => {
  const { page } = await startQuick(t);
  // The page itself notes when it goes: seen from here, a busy computer would add its own delay, five times over.
  // The upper limit only has to tell it from Undo, which stays 10 s.
  await page.evaluate(async () => {
    (await import('./js/ui/toast.js')).toast('Copy created');
    const started = performance.now();
    const observer = new MutationObserver(() => {
      if (document.querySelector('#toast .toast:not(.off)')) return;
      observer.disconnect();
      window.lasted = performance.now() - started;
    });
    observer.observe(document.getElementById('toast'), { subtree: true, childList: true, attributes: true });
  });
  assert.equal(await page.$eval('#toast', (el) => el.getAttribute('role')), 'status');
  await showsOnly(page, 'Copy created');
  await showsOnly(page);
  const time = await page.evaluate(() => window.lasted);
  assert.ok(time > 3900 && time < 9000, `${time} ms`);
});

onBoth('a message waits until Undo ends', async (t, size) => {
  const { page } = await startQuick(t, { size });
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await toast(page, 'Copy created');
  assert.deepEqual(await shown(page), ['A deleted']);
  await wait(5000);
  assert.deepEqual(await shown(page), ['A deleted']);
  await showsOnly(page, 'Copy created');
  assert.deepEqual(await log(page), ['expired A']);
  await showsOnly(page);
});

test('Undo stays 10 s', async (t) => {
  const { page } = await startQuick(t);
  const started = await page.evaluate(() => {
    offerUndo('A deleted', 'A');
    return performance.now();
  });
  await page.waitForFunction(() => log.length > 0);
  const time = (await page.evaluate(() => performance.now())) - started;
  assert.ok(time > 9900 && time < 12_000, `${time} ms`);
});

onBoth('the clock stops while the pointer or focus is on Undo', async (t, size) => {
  const { page } = await startQuick(t, { size });
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await wait(5000);
  await page.hover('#toast .toast');
  await wait(12_000);
  await page.focus('#toast .toast:not(.off) button');
  await page.mouse.move(5, 5);
  await wait(12_000);
  assert.deepEqual(await log(page), []);
  assert.deepEqual(await shown(page), ['A deleted']);
  const started = await page.evaluate(() => {
    document.activeElement.blur();
    return performance.now();
  });
  await page.waitForFunction(() => log.length > 0);
  // It goes on from where it was: some 5 s were left, not 10.
  const time = (await page.evaluate(() => performance.now())) - started;
  assert.ok(time > 1000 && time < 7000, `${time} ms`);
});

test('a second Undo starts the 10 s again and brings back both, the last one first', async (t) => {
  const { page } = await startQuick(t);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await wait(7000);
  await page.evaluate(() => offerUndo('2 scripts deleted', 'B'));
  await wait(7000);
  assert.deepEqual(await shown(page), ['2 scripts deleted']);
  assert.deepEqual(await log(page), []);
  await page.click('#toast .toast:not(.off) button');
  assert.deepEqual(await log(page), ['undo B', 'undo A']);
  await showsOnly(page);
  await wait(11_000);
  assert.deepEqual(await log(page), ['undo B', 'undo A']);
});

test('closing the message gives up Undo for all it held', async (t) => {
  const { page } = await startQuick(t);
  await page.evaluate(() => {
    offerUndo('A deleted', 'A');
    offerUndo('2 scripts deleted', 'B');
  });
  await page.click('#toast button[aria-label="Dismiss message"]');
  assert.deepEqual(await log(page), ['expired A', 'expired B']);
  await showsOnly(page);
});

for (const outcome of ['undo', 'expired']) {
  test(`when one ${outcome} fails the others still run, and the error is reported`, async (t) => {
    const { page, problems } = await startQuick(t);
    await page.focus('nav a[href="#/library"]');
    await page.evaluate(async (outcome) => {
      const { toast, undoToast } = await import('./js/ui/toast.js');
      const step = (work) => ({ undo() {}, expired() {}, [outcome]: work });
      undoToast('A', step(() => log.push('A')));
      undoToast('B', step(() => {
        log.push('B');
        throw new Error('B thrown');
      }));
      undoToast('C', step(async () => {
        log.push('C');
        throw new Error('C rejected');
      }));
      undoToast('D', step(() => log.push('D')));
      toast('Copy created');
    }, outcome);
    const name = outcome === 'undo' ? '.btn' : '.icon-btn';
    await page.focus(`#toast ${name}`);
    await page.keyboard.press('Enter');
    assert.deepEqual(await log(page), outcome === 'undo' ? ['D', 'C', 'B', 'A'] : ['A', 'B', 'C', 'D']);
    assert.deepEqual(await shown(page), ['Copy created']);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '#/library');
    await waitUntil(() => problems.length >= 2);
    assert.equal(problems.length, 2, problems.join());
    assert.ok(problems.some((problem) => problem.includes('B thrown')));
    assert.ok(problems.some((problem) => problem.includes('C rejected')));
    problems.length = 0;
  });
}

test('a message says in which language each part of it is', async (t) => {
  const { page } = await startQuick(t);
  const setLang = (lang) => page.evaluate(async (lang) => (await import('./js/i18n.js')).setLang(lang), lang);
  const parts = () =>
    page.$eval('#toast .toast:not(.off)', (el) => ({
      text: el.querySelector('.message').textContent,
      textLang: el.querySelector('.message').lang,
      buttons: [el.querySelector('.btn')?.textContent, el.querySelector('.icon-btn').getAttribute('aria-label')],
      lang: el.lang,
    }));
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await toast(page, 'Copy created');
  await setLang('es');
  assert.deepEqual(await parts(), {
    text: 'A deleted',
    textLang: 'en',
    buttons: ['Undo', 'Dismiss message'],
    lang: 'en',
  });
  await page.evaluate(() => offerUndo('2 guiones eliminados', 'B'));
  assert.deepEqual(await parts(), {
    text: '2 guiones eliminados',
    textLang: 'es',
    buttons: ['Deshacer', 'Cerrar mensaje'],
    lang: 'es',
  });
  await page.click('#toast .toast:not(.off) .btn');
  assert.deepEqual(await parts(), {
    text: 'Copy created',
    textLang: 'en',
    buttons: [null, 'Cerrar mensaje'],
    lang: 'es',
  });
});

test('after Undo the focus goes back to where it was, or to the heading', async (t) => {
  const { page } = await startQuick(t);
  await page.focus('nav a[href="#/library"]');
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await page.focus('#toast .toast:not(.off) button');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '#/library');
  await page.evaluate(() => {
    document.activeElement.blur();
    offerUndo('B deleted', 'B');
  });
  await page.focus('#toast .toast:not(.off) button');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
});

test('a full screen hides Undo without stopping its clock, and it is back if time is left', async (t) => {
  const { page } = await startQuick(t);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await page.hover('#toast .toast');
  await hideToasts(page, true);
  assert.equal(await page.$('#toast .toast'), null);
  await wait(3000);
  await hideToasts(page, false);
  assert.deepEqual(await shown(page), ['A deleted']);
  await page.mouse.move(5, 5);
  await hideToasts(page, true);
  await toast(page, 'Copy created');
  await page.waitForFunction(() => log.length > 0);
  assert.equal(await page.$('#toast .toast'), null);
  await hideToasts(page, false);
  assert.deepEqual(await shown(page), ['Copy created']);
});

test('the messages that wait are all said, one after the other', async (t) => {
  const { page } = await startQuick(t);
  await hideToasts(page, true);
  for (const text of ['“a.wav” opened', '“a.wav” opened', 'Recording saved']) await toast(page, text);
  await hideToasts(page, false);
  await showsOnly(page, '“a.wav” opened');
  await showsOnly(page, 'Recording saved');
  await showsOnly(page);
});

/** Notes every message as it comes, from now on, in `window.said`. */
const noteMessages = (page) =>
  page.evaluate(() => {
    window.said = [];
    let last = null;
    new MutationObserver(() => {
      const now = document.querySelector('#toast .toast:not(.off)');
      if (now && now !== last) window.said.push(now.querySelector('.message').textContent);
      last = now;
    }).observe(document.getElementById('toast'), { subtree: true, childList: true, attributes: true });
  });
const allSaid = (page, count) => page.waitForFunction((count) => window.said.length >= count, { timeout: 8000 }, count);

test('the answer to Undo comes before the messages that wait', async (t) => {
  const { page } = await startQuick(t, { scripts: [{ title: 'Mesa', text: 'Hola' }] });
  await page.evaluate(async () => {
    const [{ id }] = (await import('./js/store.js')).allScripts();
    (await import('./js/undo.js')).deleteScript(id);
  });
  await showsOnly(page, '“Mesa” deleted');
  for (const text of ['Copy created', 'Copied']) await toast(page, text);
  await noteMessages(page);
  await page.click('#toast .toast:not(.off) .btn');
  await allSaid(page, 3);
  assert.deepEqual(await page.evaluate(() => window.said), ['“Mesa” is back', 'Copy created', 'Copied']);
});

test('the answer to Undo does not wait either if it takes a moment, and no message is lost', async (t) => {
  const { page } = await startQuick(t, { scripts: [{ title: 'Mesa', text: 'Hola' }] });
  const id = await page.evaluate(async () => (await import('./js/store.js')).allScripts()[0].id);
  const recording = await saveRecording(page, id, { seconds: 1 });
  await page.evaluate(async (id) => void (await import('./js/undo.js')).removeRecording(id), recording);
  await showsOnly(page, 'Recording removed');
  for (const text of ['Copy created', 'Copied']) await toast(page, text);
  await noteMessages(page);
  await page.click('#toast .toast:not(.off) .btn');
  await page.waitForFunction(() => window.said.includes('Undone') && window.said.at(-1) === 'Copied', { timeout: 8000 });
  const said = await page.evaluate(() => window.said);
  assert.deepEqual(said.slice(said.indexOf('Undone')), ['Undone', 'Copy created', 'Copied']);
});

test('an error comes before the messages that wait, and after the errors that came before', async (t) => {
  const { page } = await startQuick(t);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await toast(page, 'Copy created');
  await page.evaluate(async () => {
    const { toastNow } = await import('./js/ui/toast.js');
    toastNow('The first error');
    toastNow('The second error');
    toastNow('The second error');
  });
  await toast(page, 'Copied');
  assert.deepEqual(await shown(page), ['A deleted'], 'nothing takes the place of Undo');
  await noteMessages(page);
  await page.click('#toast .toast:not(.off) .icon-btn');
  await allSaid(page, 4);
  assert.deepEqual(await page.evaluate(() => window.said), ['The first error', 'The second error', 'Copy created', 'Copied']);
});

test('an error does not cut another one while there are messages that wait', async (t) => {
  const { page } = await startQuick(t);
  await toast(page, 'Copied');
  await noteMessages(page);
  await page.evaluate(async () => {
    const { toastNow } = await import('./js/ui/toast.js');
    toastNow('The first error');
    toastNow('The second error');
  });
  await showsOnly(page, 'The first error');
  await allSaid(page, 3);
  assert.deepEqual(await page.evaluate(() => window.said), ['The first error', 'The second error', 'Copied']);
});

test('an error that is on screen already is not said again, and stays its whole time', async (t) => {
  const { page } = await startQuick(t);
  await noteMessages(page);
  const time = await page.evaluate(async () => {
    const { toast, toastNow } = await import('./js/ui/toast.js');
    toast('Copied');
    toastNow('The first error'); // the other one waits now
    const el = document.querySelector('#toast .toast:not(.off)');
    await new Promise((resolve) => setTimeout(resolve, 2000)); // half of its time
    toastNow('The first error');
    const again = performance.now();
    while (!el.classList.contains('off')) await new Promise((resolve) => setTimeout(resolve, 50));
    return performance.now() - again;
  });
  assert.ok(time > 3900, `it left after ${time} ms`);
  await showsOnly(page, 'Copied');
  await showsOnly(page);
  assert.deepEqual(await page.evaluate(() => window.said.slice(window.said.indexOf('The first error'))), ['The first error', 'Copied']);
});

test('an error is said again after another one, after Undo, and if a full screen hid it', async (t) => {
  const { page } = await startQuick(t);
  await noteMessages(page);
  const sayNow = (...texts) =>
    page.evaluate(async (texts) => {
      const { toastNow } = await import('./js/ui/toast.js');
      for (const text of texts) toastNow(text);
    }, texts);
  await toast(page, 'Copied');
  await sayNow('One', 'Two', 'One');
  await allSaid(page, 5);
  assert.deepEqual(await page.evaluate(() => window.said), ['Copied', 'One', 'Two', 'One', 'Copied']);
  await showsOnly(page);

  await page.evaluate(() => offerUndo('One', 'A'));
  await sayNow('One');
  await page.click('#toast .toast:not(.off) .icon-btn');
  await allSaid(page, 7);
  assert.deepEqual((await page.evaluate(() => window.said)).slice(5), ['One', 'One'], 'the first of them was the one with Undo');
  await showsOnly(page);

  await page.evaluate(async () => {
    const { hideToasts, toastNow } = await import('./js/ui/toast.js');
    toastNow('Hidden');
    hideToasts(true);
    toastNow('Hidden'); // the first one can end before anybody sees it
    await new Promise((resolve) => setTimeout(resolve, 4100));
    hideToasts(false);
  });
  await showsOnly(page, 'Hidden');
});

test('the full screens hide the messages by themselves', async (t) => {
  const { page } = await startQuick(t);
  const go = (path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await go('/library');
  assert.deepEqual(await shown(page), ['A deleted']);
  await go('/script/none/screen/play');
  assert.deepEqual(await shown(page), []);
  await go('/library');
  assert.deepEqual(await shown(page), ['A deleted']);
});

/** Opens a sheet with two buttons, from a button of its own that the test can look for later. */
const openSheet = (page, { menu = false } = {}) =>
  page.evaluate(async (menu) => {
    const { openSheet } = await import('./js/ui/sheet.js');
    const { button, iconButton } = await import('./js/ui/controls.js');
    const { t } = await import('./js/i18n.js');
    const opener = iconButton('plus', t('script.more'), () => {}, { key: 'opener' });
    document.querySelector('main').append(opener);
    opener.focus();
    const options = ['common.gotIt', 'common.cancel'].map((key) => button(t(key), { key }));
    window.sheet = openSheet({ title: 'A sheet', body: options, menuFor: menu ? opener : null });
    // Until it stops moving there is nothing to click on.
    await Promise.all(document.querySelector('[role=dialog]').getAnimations().map((animation) => animation.finished));
  }, menu);
const focusedText = (page) => page.evaluate(() => document.activeElement.textContent);

onBoth('a sheet keeps the focus inside, and gives it back when it closes', async (t, size) => {
  const { page } = await startApp(t, { size });
  const ways = {
    close: () => page.click('[role=dialog] button[aria-label=Close]'),
    esc: () => page.keyboard.press('Escape'),
    outside: () => page.mouse.click(5, 5),
    code: () => page.evaluate(() => sheet.close()),
  };
  for (const [name, close] of Object.entries(ways)) {
    await openSheet(page);
    assert.equal(await page.$eval('[role=dialog]', (el) => el.getAttribute('aria-label')), 'A sheet');
    assert.equal(await focusedText(page), 'Got it');
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Tab');
      const outside = await page.evaluate(() => document.activeElement.closest('#shell, #skip') !== null);
      assert.equal(outside, false, name);
    }
    await close();
    await page.waitForFunction(() => !document.querySelector('[role=dialog]') && !history.state.layer);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'opener', name);
    await page.evaluate(() => document.activeElement.remove());
  }
  assert.equal(await page.evaluate(() => location.hash), '#/');
});

// ---- messages while a sheet is open ----

/** Where the message is, once it is still. */
const messageBox = (page) =>
  page.evaluate(async () => {
    const message = document.querySelector('#toast .toast:not(.off)');
    await Promise.all(message.getAnimations().map((animation) => animation.finished));
    const { top, bottom } = message.getBoundingClientRect();
    return { top, fromBottom: innerHeight - bottom };
  });

onBoth('with a sheet open the messages are at the top, where Undo can be pressed', async (t, size) => {
  const { page } = await startQuick(t, { size });
  const press = async (selector) => (size.hasTouch ? page.tap(selector) : page.click(selector));
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  assert.ok((await messageBox(page)).top > size.height / 2);
  await openSheet(page);
  assert.equal((await messageBox(page)).top, 12, 'the one that was there goes up');
  await press('#toast .toast:not(.off) .btn');
  assert.deepEqual(await log(page), ['undo A']);
  assert.equal((await page.$$('[role=dialog]')).length, 1, 'the sheet is still open');

  await toast(page, 'Copy created');
  await showsOnly(page, 'Copy created');
  assert.equal((await messageBox(page)).top, 12, 'and so does one that comes later');
  await page.evaluate(() => sheet.close());
  assert.equal((await messageBox(page)).top, 12, 'it does not move while someone may be reading it');
  await press('#toast .toast:not(.off) .icon-btn');
  await showsOnly(page);
  await toast(page, 'Undone');
  await showsOnly(page, 'Undone');
  assert.ok((await messageBox(page)).top > size.height / 2, 'without a sheet, the next one is where it always is');
});

test('at the top, the messages are clear of the notch', async (t) => {
  const { page } = await startQuick(t, { size: PHONE });
  const client = await page.createCDPSession();
  await client.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47 } });
  await openSheet(page);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  assert.equal((await messageBox(page)).top, 47 + 12);
});

test('a message that goes up with the pointer on it does not wait for the pointer', async (t) => {
  const { page } = await startQuick(t);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await page.hover('#toast .toast');
  await openSheet(page);
  await page.waitForFunction(() => log.length > 0, { timeout: 5000 });
});

test('a message that comes up under a pointer that does not move goes away in its time', async (t) => {
  const { page } = await startQuick(t);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await page.mouse.move(COMPUTER.width / 2, 30); // where it will be
  await openSheet(page);
  assert.equal((await messageBox(page)).top, 12);
  assert.equal(await page.evaluate((x) => document.elementFromPoint(x, 30).closest('.toast') !== null, COMPUTER.width / 2), true);
  await page.waitForFunction(() => log.length > 0, { timeout: 5000 });
});

test('with a sheet open, the keyboard gets to Undo and then back to the sheet', async (t) => {
  const { page } = await startQuick(t);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await openSheet(page);
  await page.keyboard.press('Tab');
  assert.equal(await focusedText(page), 'Cancel');
  await page.keyboard.press('Tab');
  assert.equal(await focusedText(page), 'Undo');
  await page.keyboard.press('Enter');
  assert.deepEqual(await log(page), ['undo A']);
  assert.equal(await focusedText(page), 'Cancel');

  // Also if it had come from nowhere: the page behind can't have it.
  await page.evaluate(() => {
    document.activeElement.blur();
    offerUndo('B deleted', 'B');
    document.querySelector('#toast .toast:not(.off) .btn').focus();
  });
  await page.keyboard.press('Enter');
  assert.deepEqual(await log(page), ['undo A', 'undo B']);
  assert.equal(await page.evaluate(() => document.activeElement.closest('[role=dialog]') !== null), true);
});

test('with a sheet open, a screen reader finds the sheet and the messages, and nothing else', async (t) => {
  const { page } = await startQuick(t);
  await page.evaluate(() => offerUndo('A deleted', 'A'));
  await openSheet(page);
  // Many of them hide all that is outside of an element with it, whatever the rest of the page says.
  assert.equal(await page.$('[aria-modal]'), null);
  const names = [];
  (function read({ name, children = [] }) {
    names.push(name);
    children.forEach(read);
  })(await page.accessibility.snapshot());
  for (const name of ['A sheet', 'Got it', 'A deleted', 'Undo']) assert.ok(names.includes(name), `${name}: ${names}`);
  for (const name of ['Home', 'Library', 'Skip to content']) assert.ok(!names.includes(name), `${name}: ${names}`);
});

test('a message leaves the way out of a sheet in sight, however long both are', async (t) => {
  const { page } = await startApp(t, { size: PHONE });
  await page.evaluate(async () => {
    const { undoToast } = await import('./js/ui/toast.js');
    undoToast('“A name with as many letters as can be s…” deleted', { undo() {}, expired() {} });
    const { h } = await import('./js/dom.js');
    const { openSheet } = await import('./js/ui/sheet.js');
    const { button } = await import('./js/ui/controls.js');
    const lines = Array.from({ length: 60 }, (_, i) => h('p', null, `Line ${i}`));
    openSheet({ title: 'Remote control', body: [...lines, button('Done')] });
  });
  for (const [width, height] of [[390, 844], [375, 667], [320, 568], [844, 390], [568, 320], [1280, 800], [900, 600]]) {
    await page.setViewport({ ...PHONE, width, height });
    const found = await page.evaluate(async () => {
      await Promise.allSettled(document.getAnimations().map((animation) => animation.finished));
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const [message, close, sheet] = [box('.toast'), box('.sheet .icon-btn'), box('.sheet')];
      const apart = message.bottom <= close.top || message.right <= close.left || message.left >= close.right;
      return { apart, whole: message.top >= 0 && message.left >= 0 && message.right <= innerWidth && sheet.bottom <= innerHeight };
    });
    assert.deepEqual(found, { apart: true, whole: true }, `${width} x ${height}`);
  }
});

test('Esc closes only what is on top', async (t) => {
  const { page } = await startApp(t);
  await page.evaluate(async () => (await import('./js/navigation.js')).go('/script/none/screen/play'));
  await page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    openSheet({ title: 'A sheet', body: document.createElement('p') });
  });
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('[role=dialog]') && !history.state.layer);
  assert.equal(await page.evaluate(() => location.hash), '#/script/none/screen/play');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => location.hash === '#/script/none/screen');
});

test('a sheet can not open another sheet', async (t) => {
  const { page } = await startApp(t);
  await openSheet(page);
  const message = await page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    try {
      openSheet({ title: 'Another', body: [] });
    } catch (error) {
      return error.message;
    }
  });
  assert.match(message, /one at a time/);
  assert.equal((await page.$$('[role=dialog]')).length, 1);
});

test('the language and the page can change under a sheet and the focus still finds its way back', async (t) => {
  const { page } = await startApp(t);
  await page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    const { setLang } = await import('./js/i18n.js');
    document.querySelector('nav [data-key="nav-library"]').focus();
    window.sheet = openSheet({ title: 'A sheet', body: [] });
    setLang('es');
    sheet.close();
  });
  assert.equal(await focusedText(page), 'Biblioteca');
});

test('on a computer a menu opens beside its button, and arrows move in it', async (t) => {
  const { page } = await startApp(t, { path: '#/library' }); // a short page, with room under the button
  await openSheet(page, { menu: true });
  const place = await page.evaluate(() => {
    const menu = document.querySelector('[role=dialog]').getBoundingClientRect();
    const opener = document.querySelector('[data-key=opener]').getBoundingClientRect();
    return { below: menu.top - opener.bottom, inside: menu.left >= 0 && menu.right <= innerWidth, width: menu.width };
  });
  assert.ok(place.below >= 0 && place.below < 12 && place.inside && place.width < 320, JSON.stringify(place));
  await page.keyboard.press('ArrowDown');
  assert.equal(await focusedText(page), 'Cancel');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focusedText(page), 'Got it');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focusedText(page), 'Cancel');
});

test('on a phone the same menu rises from the bottom', async (t) => {
  const { page } = await startApp(t, { size: PHONE });
  await openSheet(page, { menu: true });
  await page.waitForFunction(() => {
    const { left, right, bottom } = document.querySelector('[role=dialog]').getBoundingClientRect();
    return left === 0 && right === innerWidth && Math.abs(bottom - innerHeight) < 1;
  });
});

test('controls tell what they are, change, and tell the app', async (t) => {
  const { page } = await startApp(t);
  const result = await page.evaluate(async () => {
    const { segmented, stepper, toggle } = await import('./js/ui/controls.js');
    const { emit } = await import('./js/bus.js');
    const told = [];
    const options = [0, 3, 5].map((value) => ({ value, text: String(value) }));
    const choice = segmented('Countdown', options, 3, (value) => told.push(value));
    const onOff = toggle('Mirror', 'For glass', false, (value) => told.push(value));
    let speed = 53;
    const steps = stepper({
      get: () => speed,
      set: (value) => (speed = value),
      min: 40,
      max: 60,
      step: 5,
      less: 'Narrower',
      more: 'Wider',
      show: (value) => `${value}%`,
    });
    document.querySelector('main').append(choice, onOff, steps);
    const pressed = () => [...choice.querySelectorAll('button')].map((b) => b.getAttribute('aria-pressed')).join();
    const [less, more] = steps.querySelectorAll('button');
    const shown = () => steps.querySelector('output').textContent;
    const seen = { pressed: [pressed()], checked: [onOff.getAttribute('aria-checked')], steps: [shown()] };
    choice.querySelectorAll('button')[2].click();
    seen.pressed.push(pressed());
    onOff.click();
    seen.checked.push(onOff.getAttribute('aria-checked'));
    for (const b of [more, more, more, less, less]) {
      b.click();
      seen.steps.push(shown());
    }
    seen.limit = [more.getAttribute('aria-disabled'), less.getAttribute('aria-disabled')];
    speed = 40; // changed somewhere else
    emit('settings');
    seen.steps.push(shown());
    seen.limit.push(less.getAttribute('aria-disabled'));
    return { ...seen, told, names: [less.getAttribute('aria-label'), choice.getAttribute('aria-label')] };
  });
  assert.deepEqual(result, {
    pressed: ['false,true,false', 'false,false,true'],
    checked: ['false', 'true'],
    steps: ['53%', '55%', '60%', '60%', '55%', '50%', '40%'],
    limit: ['false', 'false', 'true'],
    told: [5, true],
    names: ['Narrower', 'Countdown'],
  });
});

test('holding a stepper repeats, and letting go stops it', async (t) => {
  const { page } = await startApp(t);
  await page.evaluate(async () => {
    const { stepper } = await import('./js/ui/controls.js');
    window.value = 0;
    const steps = stepper({
      get: () => value,
      set: (next) => (window.value = next),
      min: 0,
      max: 1000,
      step: 1,
      less: 'Less',
      more: 'More',
    });
    document.querySelector('main').append(steps);
  });
  const more = await page.$('[aria-label=More]');
  await more.hover();
  await page.mouse.down();
  assert.equal(await page.evaluate(() => value), 1);
  await page.waitForFunction(() => value >= 4, { timeout: 5000 });
  await page.mouse.up();
  const stopped = await page.evaluate(() => value);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await page.evaluate(() => value), stopped);
});

test('a stepper stops listening when its page is left, also if no setting ever changed', async (t) => {
  const { page } = await startApp(t);
  const reads = await page.evaluate(async () => {
    const { stepper } = await import('./js/ui/controls.js');
    const { emit } = await import('./js/bus.js');
    const { go } = await import('./js/navigation.js');
    let reads = 0;
    const get = () => {
      reads += 1;
      return 1;
    };
    for (const path of ['/library', '/new', '/settings']) {
      const steps = stepper({ get, set() {}, min: 0, max: 9, step: 1, less: 'Less', more: 'More' });
      document.querySelector('main').append(steps);
      go(path);
    }
    reads = 0;
    emit('settings');
    return reads;
  });
  assert.equal(reads, 0);
});

test('h() refuses a style attribute and never reads text as HTML', async (t) => {
  const { page } = await startApp(t);
  const result = await page.evaluate(async () => {
    const { h, icon } = await import('./js/dom.js');
    const el = h('p', { class: 'x', hidden: true, title: null }, '<b>hi</b>', [' ', 2], null, false);
    const fails = (work) => {
      try {
        work();
      } catch {
        return true;
      }
      return false;
    };
    return {
      html: el.outerHTML,
      style: fails(() => h('p', { style: 'color:red' })),
      icon: fails(() => icon('nothing')),
    };
  });
  assert.deepEqual(result, { html: '<p class="x" hidden="">&lt;b&gt;hi&lt;/b&gt; 2</p>', style: true, icon: true });
});
