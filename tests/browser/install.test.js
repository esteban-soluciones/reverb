// Installing the app: what the browser needs for it, its offer, and the steps where it makes none.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { ready } from './store-tools.js';

const until = (page, check) => page.waitForFunction(check, { timeout: 10_000 });

test('Chrome finds nothing missing to install it', async (t) => {
  const { page } = await startApp(t);
  const session = await page.createCDPSession();
  const { errors, data } = await session.send('Page.getAppManifest');
  assert.deepEqual(errors, []);
  assert.ok(data);
  assert.deepEqual((await session.send('Page.getInstallabilityErrors')).installabilityErrors, []);
});

/** Opens Settings without the offer to install that this Chrome makes by itself, at a moment of its own. */
async function openSettings(t, options) {
  const app = await startApp(t, { path: '#/settings', ...options });
  await app.page.evaluateOnNewDocument(() =>
    addEventListener('beforeinstallprompt', (event) => event.isTrusted && event.stopImmediatePropagation()));
  await app.page.reload();
  await ready(app.page);
  return app;
}

test('the browser makes its offer, and Reverb keeps it for later', async (t) => {
  const { page } = await startApp(t);
  await page.evaluateOnNewDocument(() =>
    addEventListener('beforeinstallprompt', (event) => setTimeout(() => (window.offered = event.defaultPrevented))));
  await page.reload();
  await until(page, () => window.offered !== undefined);
  assert.equal(await page.evaluate(() => window.offered), true);
});

const installLine = (page) => page.waitForSelector('main [data-key=install]', { timeout: 5000 });
const steps = (page) => page.$$eval('#sheet .steps li', (all) => all.map((li) => li.textContent));

/** The browser offers to install the app, and `answer` is what the person says to it. */
const offer = (page, answer) =>
  page.evaluate((answer) => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    window.asked = 0;
    event.prompt = async () => {
      window.asked += 1;
      if (answer === 'thinking') return new Promise((resolve) => (window.decide = resolve));
      if (answer === 'refused') throw new DOMException('Not now', 'NotAllowedError');
      return { outcome: answer };
    };
    dispatchEvent(event);
    return event.defaultPrevented;
  }, answer);

/** Where the installed app keeps its own scripts, it opens as if they were lost. */
const SEPARATE = {
  en: 'On iPhone and in Safari, the installed app starts empty. Save a backup first, then restore it there.',
  es: 'En iPhone y en Safari, la app instalada empieza vacía. Guarda una copia primero y restáurala ahí.',
};

for (const [size, lang, title, count, first] of [
  [PHONE, 'en', 'Install Reverb', 3, 'Open the browser menu. On iPhone, tap Share.'],
  [PHONE, 'es', 'Instalar Reverb', 3, 'Abre el menú del navegador. En iPhone, toca Compartir.'],
  [COMPUTER, 'en', 'Install Reverb', 2, /^Look for the install icon .* In Safari, use Share\.$/],
  [COMPUTER, 'es', 'Instalar Reverb', 2, /^Busca el ícono de instalar .* En Safari, usa Compartir\.$/],
]) {
  test(`without an offer from the browser it explains how to install, in ${lang}, ${size.width} px`, async (t) => {
    const { page } = await openSettings(t, { size, settings: { lang } });
    const line = await installLine(page);
    assert.ok((await line.boundingBox()).height >= 44);
    await line.focus();
    await page.keyboard.press('Enter');
    const sheet = await page.waitForSelector('#sheet [role=dialog]', { timeout: 5000 });
    assert.equal(await sheet.evaluate((el) => el.getAttribute('aria-label')), title);
    const shown = await steps(page);
    assert.equal(shown.length, count);
    if (first instanceof RegExp) assert.match(shown[0], first);
    else assert.equal(shown[0], first);
    assert.deepEqual(await page.$$eval('#sheet .note.warn', (all) => all.map((note) => note.textContent)), [SEPARATE[lang]]);
    await page.keyboard.press('Enter'); // the focus is on "Got it"
    await until(page, () => !document.querySelector('#sheet').hasChildNodes());
    assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'install');
  });
}

test('if the browser offers to install, the line uses it, and only once', async (t) => {
  const { page } = await openSettings(t, { path: '' });
  assert.equal(await offer(page, 'dismissed'), true); // Reverb asks when the person wants, not the browser
  await page.click('nav a[href="#/settings"]');
  await (await installLine(page)).click();
  await until(page, () => window.asked === 1);
  assert.equal(await page.$('#sheet [role=dialog]'), null);
  await (await installLine(page)).click();
  await page.waitForSelector('#sheet .steps');
  assert.equal(await page.evaluate(() => window.asked), 1);
});

test('while the browser is asking, another press does nothing', async (t) => {
  const { page } = await openSettings(t);
  await offer(page, 'thinking');
  const line = await installLine(page);
  await line.click({ count: 2 });
  await line.click();
  assert.equal(await page.evaluate(() => window.asked), 1);
  assert.equal(await page.$('#sheet [role=dialog]'), null);
  await page.evaluate(() => window.decide({ outcome: 'dismissed' }));
  await line.click();
  await page.waitForSelector('#sheet .steps');
});

test('if the offer no longer works, it explains how to install', async (t) => {
  const { page } = await openSettings(t);
  await offer(page, 'refused');
  await (await installLine(page)).click();
  await page.waitForSelector('#sheet .steps');
});

test('once installed, Settings says so', async (t) => {
  const { page } = await openSettings(t);
  await (await installLine(page)).focus();
  await page.evaluate(() => dispatchEvent(new Event('appinstalled')));
  const text = () => page.$eval('main', (el) => el.innerText);
  assert.match(await text(), /Installed on this device/);
  assert.doesNotMatch(await text(), /Install Reverb/);
  assert.equal(await page.$('main [data-key=install]'), null);
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1'); // the button that had it is gone
  await offer(page, 'accepted'); // it was removed: the browser offers it again
  assert.match(await text(), /Install Reverb/);
});

test('opened as an installed app, it knows it', async (t) => {
  // A window of Chrome for a single page, which is what an installed app has.
  const { page } = await startApp(t, { args: ['--app=data:text/html,'], path: '#/settings' });
  assert.match(await page.$eval('main', (el) => el.innerText), /Installed on this device/);
  assert.equal(await page.$('main [data-key=install]'), null);
});

test('an installed app still knows it after a full screen', async (t) => {
  const { page } = await startApp(t, { args: ['--app=data:text/html,'] });
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await until(page, () => !matchMedia('(display-mode: standalone)').matches);
  await page.click('nav a[href="#/settings"]');
  assert.match(await page.$eval('main', (el) => el.innerText), /Installed on this device/);
});
