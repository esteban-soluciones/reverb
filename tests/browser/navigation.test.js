import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FAKE_MIC } from './audio-tools.js';
import { COMPUTER, PHONE, startApp } from './harness.js';

const SIDEWAYS = { ...PHONE, width: 844, height: 390 };
const PLACES = [
  ['#/', 'Home'],
  ['#/library', 'Library'],
  ['#/new', 'New script'],
  ['#/settings', 'Settings'],
];

/** The same test on a phone and on a computer. */
function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const heading = (page) => page.$eval('main h1, #full h1', (h1) => h1.textContent);
const hash = (page) => page.evaluate(() => location.hash);

/** Waits for a place to be drawn: its address and its heading. */
async function arrive(page, address, title) {
  await page.waitForFunction(
    (address, title) =>
      location.hash === address && document.querySelector('main h1, #full h1')?.textContent === title,
    { timeout: 5000 },
    address,
    title,
  );
}

/** Goes somewhere with the app's own navigation, as a button of a later screen would. */
const go = (page, ...args) => page.evaluate(async (...args) => (await import('./js/navigation.js')).go(...args), ...args);
const backTo = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).backTo(path), path);
const back = (page) => page.evaluate(() => history.back());
/** Goes forward and waits until the browser has moved. */
const forward = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        addEventListener('popstate', () => resolve(), { once: true });
        history.forward();
      }),
  );
const step = (page) => page.evaluate(() => history.state.index);

const MISSING = "This script isn't on this device";

/** Library, then a script, then its prompter: the way a person gets there. */
async function openPrompter(page) {
  await go(page, '/script/none/screen');
  await go(page, '/script/none/screen/play');
  await arrive(page, '#/script/none/screen/play', 'On screen');
}

/** Opens a plain sheet with the app's own module. */
const openSheet = (page) =>
  page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    window.sheet = openSheet({ title: 'A sheet', body: document.createElement('p') });
  });

onBoth('the four places are always one tap away', async (t, size) => {
  const { page } = await startApp(t, { size });
  for (const [from] of [...PLACES, ['#/settings/help'], ['#/settings/about'], ['#/script/none/screen']]) {
    for (const [address, title] of PLACES) {
      await go(page, from.slice(1));
      await page.click(`nav .item[href="${address}"]`);
      await arrive(page, address, title);
      assert.equal(await page.title(), `${title} · Reverb`);
      const current = await page.$$eval('nav .item[aria-current=page]', (links) => links.map((a) => a.getAttribute('href')));
      assert.deepEqual(current, [address]);
    }
  }
});

test('a page inside a section marks its section, and a link leads back to it', async (t) => {
  const { page } = await startApp(t, { path: '#/settings/help' });
  for (const [address, title] of [
    ['#/settings/help', 'Help'],
    ['#/settings/about', 'About Reverb'],
  ]) {
    await go(page, address.slice(1));
    await arrive(page, address, title);
    assert.equal(await page.$eval('nav [aria-current=true]', (link) => link.textContent), 'Settings');
    await page.click('main a[aria-label="Back to Settings"]');
    await arrive(page, '#/settings', 'Settings');
  }
});

test('a script that is not here says so and offers the library', async (t) => {
  const { page } = await startApp(t, { path: '#/script/none/screen' });
  assert.equal(await heading(page), MISSING);
  await page.click('main button');
  await arrive(page, '#/library', 'Library');
});

test('going somewhere puts the focus on its heading, and opening the app leaves it at the start', async (t) => {
  const { page } = await startApp(t);
  const focused = () => page.evaluate(() => document.activeElement.tagName);
  assert.equal(await focused(), 'BODY');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Skip to content');
  await page.keyboard.press('Enter');
  assert.equal(await focused(), 'H1');
  assert.equal(await hash(page), '#/');
  await page.click('nav a[href="#/library"]');
  await arrive(page, '#/library', 'Library');
  assert.equal(await focused(), 'H1');
});

test('going back to a script finds it in the mode it was, or in the one that is named, without another step', async (t) => {
  const { page } = await startApp(t);
  await go(page, '/script/none/ear');
  const before = await step(page);
  await go(page, '/settings');
  await backTo(page, '/script/none');
  await arrive(page, '#/script/none/ear', MISSING);
  assert.equal(await step(page), before);
  await go(page, '/script/none/edit');
  await backTo(page, '/script/none/screen');
  await arrive(page, '#/script/none/screen', MISSING);
  assert.equal(await step(page), before);
  await go(page, '/script/none/ear'); // the other mode takes the step of this one
  await arrive(page, '#/script/none/ear', MISSING);
  assert.equal(await step(page), before);
  await back(page);
  await arrive(page, '#/', 'Home');
});

onBoth('switching language keeps scroll and focus', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/library' });
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
  await page.evaluate(() => {
    document.body.style.paddingBottom = '3000px';
    scrollTo(0, 400);
    const button = [...document.querySelectorAll('[data-key="lang-es"]')].find((el) => el.checkVisibility());
    button.focus({ preventScroll: true });
  });
  await page.keyboard.press('Enter');
  await arrive(page, '#/library', 'Biblioteca');
  const now = await page.evaluate(() => ({
    lang: document.documentElement.lang,
    title: document.title,
    nav: document.querySelector('nav [aria-current=page]').textContent,
    scroll: scrollY,
    key: document.activeElement.dataset.key,
    pressed: document.activeElement.getAttribute('aria-pressed'),
    seen: document.activeElement.checkVisibility(),
    said: document.querySelector('#live[role=status]').textContent,
  }));
  assert.deepEqual(now, {
    lang: 'es',
    title: 'Biblioteca · Reverb',
    nav: 'Biblioteca',
    scroll: 400,
    key: 'lang-es',
    pressed: 'true',
    seen: true,
    said: 'La app ahora está en español',
  });
});

test('Back is chronological and returns to the same height', async (t) => {
  const { page } = await startApp(t);
  await page.evaluate(() => (document.body.style.paddingBottom = '3000px'));
  await page.click('nav a[href="#/library"]');
  await page.evaluate(() => scrollTo(0, 700));
  await page.click('nav a[href="#/new"]');
  await arrive(page, '#/new', 'New script');
  assert.equal(await page.evaluate(() => scrollY), 0);
  await back(page);
  await arrive(page, '#/library', 'Library');
  assert.equal(await page.evaluate(() => scrollY), 700);
  await back(page);
  await arrive(page, '#/', 'Home');
});

test('tapping the place you are in goes to the top, without a new step to go back', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  const steps = await page.evaluate(() => {
    document.body.style.paddingBottom = '3000px';
    scrollTo(0, 700);
    return history.length;
  });
  await page.click('nav a[href="#/library"]');
  await page.waitForFunction(() => scrollY === 0, { timeout: 5000 });
  assert.equal(await page.evaluate(() => history.length), steps);
});

test('a back link uses the history only when that page is the previous one', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  const steps = () => page.evaluate(() => history.length);
  await go(page, '/new');
  const before = await steps();
  await backTo(page, '/library');
  await arrive(page, '#/library', 'Library');
  // Going back leaves New ahead: the way forward is still there.
  assert.equal(await steps(), before);
  await page.evaluate(() => history.forward());
  await arrive(page, '#/new', 'New script');
  await backTo(page, '/settings');
  await arrive(page, '#/settings', 'Settings');
  assert.equal(await steps(), before + 1);
  await back(page);
  await arrive(page, '#/new', 'New script');
  // It also knows after a reload.
  await page.reload();
  await backTo(page, '/library');
  await arrive(page, '#/library', 'Library');
  assert.equal(await steps(), before + 1);
});

test('an address typed by hand is one more step, and an unknown one is Home', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await page.evaluate(() => (location.hash = '#/settings/about'));
  await arrive(page, '#/settings/about', 'About Reverb');
  await page.evaluate(() => (location.hash = '#/nada'));
  await arrive(page, '#/', 'Home');
  await back(page);
  await arrive(page, '#/settings/about', 'About Reverb');
  await back(page);
  await arrive(page, '#/library', 'Library');
});

onBoth('a full screen covers everything, and its three ways out lead to the script', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/library' });
  await go(page, '/script/none/screen');
  const leave = {
    exit: () => page.click('#full button'),
    esc: () => page.keyboard.press('Escape'),
    back: () => back(page),
  };
  for (const [name, act] of Object.entries(leave)) {
    await go(page, '/script/none/screen/play');
    await arrive(page, '#/script/none/screen/play', 'On screen');
    assert.equal(await page.$eval('nav', (nav) => nav.checkVisibility()), false, name);
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1', name);
    await act();
    await arrive(page, '#/script/none/screen', MISSING);
    assert.equal(await page.$eval('nav', (nav) => nav.checkVisibility()), true, name);
  }
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('a full screen is never opened by going back or forward, nor by reloading', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/script/none/screen/play');
  await arrive(page, '#/script/none/screen/play', 'On screen');
  await page.reload();
  await arrive(page, '#/script/none/screen', MISSING);
  await go(page, '/script/none/screen/play');
  await go(page, '/');
  await back(page);
  await arrive(page, '#/script/none/screen', MISSING);
});

test('leaving a full screen that has no script page behind does not trap Back', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/script/none/screen/play');
  await page.click('#full button');
  await arrive(page, '#/script/none/screen', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

onBoth('Back closes a sheet and stays on the page', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/library' });
  await go(page, '/settings');
  await page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    document.querySelector('nav a[href="#/settings"]').focus();
    openSheet({ title: 'A sheet', body: document.createElement('p') });
  });
  await page.waitForSelector('[role=dialog]');
  await back(page);
  await page.waitForFunction(() => !document.querySelector('[role=dialog]'), { timeout: 5000 });
  assert.equal(await heading(page), 'Settings');
  assert.equal(await hash(page), '#/settings');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '#/settings');
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('an option of a sheet that goes somewhere takes the place of the sheet in the history', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    const { go } = await import('./js/navigation.js');
    openSheet({ title: 'A sheet', body: document.createElement('p') });
    go('/settings');
  });
  await arrive(page, '#/settings', 'Settings');
  assert.equal(await page.$('[role=dialog]'), null);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('reloading with a sheet open does not leave a step that does nothing', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/settings');
  await page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    openSheet({ title: 'A sheet', body: document.createElement('p') });
  });
  await page.reload();
  await page.waitForFunction(() => !history.state.layer, { timeout: 5000 });
  assert.equal(await heading(page), 'Settings');
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('Ctrl and a click on a link are left to the browser, to open a new tab', async (t) => {
  const { page } = await startApp(t);
  const taken = await page.evaluate(() => {
    let prevented;
    addEventListener('click', (event) => {
      prevented = event.defaultPrevented;
      event.preventDefault();
    });
    const click = (options) => new MouseEvent('click', { bubbles: true, cancelable: true, ...options });
    document.querySelector('nav .item[href="#/library"]').dispatchEvent(click({ ctrlKey: true }));
    return prevented;
  });
  assert.equal(taken, false);
  assert.equal(await hash(page), '#/');
});

test('reloading the prompter leaves its script once in the history', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await openPrompter(page);
  await page.reload();
  await arrive(page, '#/script/none/screen', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('reloading the prompter with a sheet open does too', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await openPrompter(page);
  await openSheet(page);
  await page.reload();
  await arrive(page, '#/script/none/screen', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('Forward after leaving the prompter stays on the script, and Back still works', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await openPrompter(page);
  await page.click('#full button');
  await arrive(page, '#/script/none/screen', MISSING);
  const at = await step(page);
  await forward(page);
  await arrive(page, '#/script/none/screen', MISSING);
  await page.waitForFunction((at) => history.state.index === at, { timeout: 5000 }, at);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('going back over the prompter lands on its script once', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await openPrompter(page);
  await go(page, '/');
  await back(page);
  await arrive(page, '#/script/none/screen', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('Forward after closing a sheet stays on the page, and Back still works', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/settings');
  const at = await step(page);
  await openSheet(page);
  await page.keyboard.press('Escape');
  await page.waitForFunction((at) => history.state.index === at, { timeout: 5000 }, at);
  await forward(page);
  await page.waitForFunction((at) => history.state.index === at, { timeout: 5000 }, at);
  assert.equal(await heading(page), 'Settings');
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('an address typed with a sheet open leaves no step of the sheet behind', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/settings');
  await openSheet(page);
  await page.evaluate(() => (location.hash = '#/new'));
  await arrive(page, '#/new', 'New script');
  assert.equal(await page.$('[role=dialog]'), null);
  await back(page);
  await arrive(page, '#/settings', 'Settings');
  await page.waitForFunction(() => !history.state.layer, { timeout: 5000 });
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('an address that means the page on screen adds no step', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/');
  const at = await step(page);
  const settled = () => page.waitForFunction((at) => history.state?.index === at, { timeout: 5000 }, at);
  await page.evaluate(() => (location.hash = '#/nada'));
  await settled();
  assert.equal(await hash(page), '#/');
  await forward(page);
  await settled();
  await go(page, '/');
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('asking twice to go back goes back once', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/settings');
  await go(page, '/settings/help');
  await page.$eval('main a[data-back]', (link) => {
    link.click();
    link.click();
  });
  await arrive(page, '#/settings', 'Settings');
  await back(page);
  await arrive(page, '#/library', 'Library');

  await openPrompter(page);
  await page.evaluate(() => {
    const press = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    press();
    press();
  });
  await arrive(page, '#/script/none/screen', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

/** Closes a sheet and opens another in the same moment, before the browser has gone back. */
const swapSheets = (page, { closeToo = false } = {}) =>
  page.evaluate(async (closeToo) => {
    const { openSheet } = await import('./js/ui/sheet.js');
    const open = (title) => openSheet({ title, body: document.createElement('p') });
    open('First').close();
    const second = open('Second');
    if (closeToo) second.close();
  }, closeToo);

test('a sheet opened right after closing another one stays, and Back closes it', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/settings');
  const at = await step(page);
  await swapSheets(page);
  await page.waitForFunction((at) => history.state.layer && history.state.index === at + 1, { timeout: 5000 }, at);
  assert.equal(await page.$eval('[role=dialog]', (el) => el.getAttribute('aria-label')), 'Second');
  assert.equal(await page.evaluate(() => document.activeElement.closest('[role=dialog]') !== null), true);
  await back(page);
  await page.waitForFunction(() => !document.querySelector('[role=dialog]'), { timeout: 5000 });
  assert.equal(await heading(page), 'Settings');
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('a sheet closed before it had its step leaves none', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/settings');
  const at = await step(page);
  await swapSheets(page, { closeToo: true });
  await page.waitForFunction((at) => history.state.index === at, { timeout: 5000 }, at);
  assert.equal(await page.$('[role=dialog]'), null);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('replacing a page with the one before it leaves that one once', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/new');
  await go(page, '/settings');
  await go(page, '/new', { replace: true });
  await arrive(page, '#/new', 'New script');
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('replacing the page from a sheet replaces the page, not only the sheet', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await go(page, '/settings');
  await openSheet(page);
  await go(page, '/new', { replace: true });
  await arrive(page, '#/new', 'New script');
  assert.equal(await page.$('[role=dialog]'), null);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('closing a sheet and going somewhere at once keeps the order', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await page.evaluate(async () => {
    const { openSheet } = await import('./js/ui/sheet.js');
    const { go } = await import('./js/navigation.js');
    openSheet({ title: 'A sheet', body: document.createElement('p') }).close();
    go('/new');
    go('/settings');
  });
  await arrive(page, '#/settings', 'Settings');
  await back(page);
  await arrive(page, '#/new', 'New script');
  await back(page);
  await arrive(page, '#/library', 'Library');
});

/** Asks before leaving the full screen that is open. `asked` counts how many times, and `letGo` stops asking. */
const guard = (page) =>
  page.evaluate(async () => {
    const { guardExit } = await import('./js/navigation.js');
    window.asked = 0;
    window.letGo = guardExit(() => (window.asked += 1));
  });
const askedTimes = (page, times) => page.waitForFunction((times) => window.asked === times, { timeout: 5000 }, times);
/** Waits until the browser is in a step and nothing is on its way. */
const settledAt = (page, at) =>
  page.waitForFunction(
    async (at) => {
      if (history.state?.index !== at) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return history.state?.index === at;
    },
    { timeout: 5000 },
    at,
  );

onBoth('while it is guarded, no way of moving in the history leaves a page: it asks', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/library' });
  await openPrompter(page);
  const at = await step(page);
  await guard(page);
  await settledAt(page, at + 1);
  const ways = [
    () => back(page),
    () => back(page),
    () => page.evaluate(() => history.go(-3)), // what a long press on Back offers
    () => page.evaluate(() => (location.hash = '#/settings')),
    () => page.evaluate(() => [history.back(), history.back()] && null),
  ];
  for (const [i, act] of ways.entries()) {
    await act();
    await askedTimes(page, i + 1);
    await settledAt(page, at + 1);
    assert.equal(await heading(page), 'On screen');
    assert.equal(await hash(page), '#/script/none/screen/play');
  }
  await page.evaluate(() => window.letGo());
  await settledAt(page, at);
  await page.click('#full button');
  await arrive(page, '#/script/none/screen', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
  assert.equal(await page.evaluate(() => window.asked), ways.length);
});

test('with a sheet over a guarded page, Back closes the sheet without asking', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await openPrompter(page);
  const at = await step(page);
  await guard(page);
  await openSheet(page);
  await settledAt(page, at + 1); // the sheet adds no step: a phone skips the ones that nobody asked for with a tap
  await back(page);
  await page.waitForFunction(() => !document.querySelector('[role=dialog]'), { timeout: 5000 });
  await settledAt(page, at + 1);
  assert.equal(await page.evaluate(() => window.asked), 0);
  assert.equal(await heading(page), 'On screen');
  // Closed in another way, it leaves everything as it was too.
  await openSheet(page);
  await page.keyboard.press('Escape');
  await back(page);
  await askedTimes(page, 1);
  assert.equal(await heading(page), 'On screen');
});

test('when it is not guarded any more, leaving at once goes where it was asked', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await openPrompter(page);
  await guard(page);
  await page.evaluate(async () => {
    const { backTo } = await import('./js/navigation.js');
    window.letGo();
    window.letGo(); // once more changes nothing
    backTo('/script/none/ear');
  });
  await arrive(page, '#/script/none/ear', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');

  // Also right after Back, while the browser is still returning.
  await openPrompter(page);
  await guard(page);
  await page.evaluate(async () => {
    const { backTo } = await import('./js/navigation.js');
    history.back();
    addEventListener('popstate', () => {
      window.letGo();
      backTo('/script/none/ear');
    }, { once: true });
  });
  await arrive(page, '#/script/none/ear', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('a guard goes with its page, however that page was left', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await openPrompter(page);
  const at = await step(page);
  await guard(page);
  await settledAt(page, at + 1);
  await go(page, '/settings');
  await arrive(page, '#/settings', 'Settings');
  await back(page);
  await arrive(page, '#/script/none/screen', MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
  assert.equal(await page.evaluate(() => window.asked), 0);
});

test('reloading a guarded page leaves its script once in the history', async (t) => {
  const { page } = await startApp(t, { path: '#/library' });
  await openPrompter(page);
  const at = await step(page);
  await guard(page);
  await settledAt(page, at + 1);
  await page.reload();
  await arrive(page, '#/script/none/screen', MISSING);
  await settledAt(page, at - 1);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('the recording screen is never opened by reloading, nor by going back or forward', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC, path: '#/library' });
  for (const [path, before, title] of [
    ['/script/none/record', '#/script/none/ear', MISSING],
    ['/record', '#/new', 'New script'],
  ]) {
    await go(page, path);
    await arrive(page, `#${path}`, 'Recording');
    await page.reload();
    await arrive(page, before, title);
    await go(page, path);
    await go(page, '/');
    await back(page);
    await arrive(page, before, title);
    await go(page, '/library');
  }
});

test('Forward after recording from the other mode stays on the script', async (t) => {
  const { page } = await startApp(t, { args: FAKE_MIC, path: '#/library' });
  await go(page, '/script/none/screen');
  const at = await step(page);
  await go(page, '/script/none/record');
  await arrive(page, '#/script/none/record', 'Recording');
  await back(page);
  await arrive(page, '#/script/none/screen', MISSING);
  await forward(page);
  await settledAt(page, at);
  assert.equal(await heading(page), MISSING);
  await back(page);
  await arrive(page, '#/library', 'Library');
});

test('a short, wide window gets the side rail', async (t) => {
  const { page } = await startApp(t, { size: SIDEWAYS });
  const box = (selector) =>
    page.$eval(selector, (el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return { x, y, width, height };
    });
  assert.deepEqual(await box('nav'), { x: 0, y: 0, width: 80, height: 390 });
  assert.ok((await box('main')).x >= 80);
  const items = await page.$$eval('nav .item', (links) =>
    links.map((link) => {
      const { x, width, height } = link.getBoundingClientRect();
      const [icon, label] = link.children;
      return { x, tall: height >= 44 && width >= 44, below: label.offsetTop > icon.offsetTop };
    }),
  );
  assert.deepEqual(items, Array(4).fill({ x: 4, tall: true, below: true }));
});

test('the bar is below on a phone and beside the page on a computer, also after resizing', async (t) => {
  const { page } = await startApp(t, { size: COMPUTER });
  const nav = () =>
    page.$eval('nav', (el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return [x, y, width, height];
    });
  assert.deepEqual(await nav(), [0, 0, 248, 800]);
  await page.setViewport({ width: 390, height: 844 });
  assert.deepEqual(await nav(), [0, 780, 390, 64]);
  // Wide but too short for a sidebar.
  await page.setViewport({ width: 932, height: 430 });
  assert.deepEqual(await nav(), [0, 0, 80, 430]);
});
