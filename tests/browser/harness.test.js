import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { startApp } from './harness.js';

const LEAKS = 'tests/fixtures/leaks';

/** Stands in for a test, so that what the harness does when a test ends can be checked. */
function pretendTest(t) {
  const hooks = [];
  const pretend = {
    after: (hook) => hooks.push(hook),
    async end() {
      for (const hook of hooks.splice(0)) await hook();
    },
  };
  t.after(() => pretend.end().catch(() => {}));
  return pretend;
}

async function waitForProblem(problems, text) {
  const deadline = Date.now() + 5000;
  while (!problems.some((problem) => problem.includes(text))) {
    assert.ok(Date.now() < deadline, `not caught: ${text}\ncaught: ${problems.join('\n')}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test('a request to another address is caught, also from a service worker or a second window', async (t) => {
  const pretend = pretendTest(t);
  const { page, problems } = await startApp(pretend, { root: LEAKS });
  assert.deepEqual(problems, []);
  const sources = {
    page: () => void fetch('https://example.invalid/page').catch(() => {}),
    frame: () => {
      const frame = document.createElement('iframe');
      frame.src = 'window.html?from=frame';
      document.body.append(frame);
    },
    worker: () => void new Worker('leak.js?from=worker'),
    'service-worker': async () => void (await navigator.serviceWorker.register('leak.js?from=service-worker')),
    popup: () => void window.open('window.html?from=popup'),
    'floating-window': async () => {
      const floating = await documentPictureInPicture.requestWindow();
      floating.fetch('https://example.invalid/floating-window').catch(() => {});
    },
    socket: () => void new WebSocket('wss://example.invalid/socket'),
  };
  for (const [name, leak] of Object.entries(sources)) {
    await page.evaluate(leak);
    await waitForProblem(problems, `request to another address: ${name === 'socket' ? 'wss' : 'https'}://example.invalid/${name}`);
  }
  await assert.rejects(pretend.end(), /request to another address: https:\/\/example\.invalid\/service-worker/);
});

test('a request to another address from the app itself is blocked by its policy, and fails the test', async (t) => {
  const pretend = pretendTest(t);
  const { page, problems } = await startApp(pretend);
  assert.deepEqual(problems, []);
  assert.equal(await page.evaluate(() => fetch('https://example.invalid/app').catch(() => 'blocked')), 'blocked');
  await waitForProblem(problems, 'https://example.invalid/app');
  await assert.rejects(pretend.end(), /Content Security Policy/);
});

test('the scripts and settings of a test are there when the page opens', async (t) => {
  const { page } = await startApp(t, {
    path: '#/library',
    scripts: [{ title: 'One', text: 'uno', edited: 7 }, { title: 'Two' }],
    settings: { lang: 'es', speed: 33 },
  });
  const found = await page.evaluate(async () => {
    const { allScripts } = await import('./js/store.js');
    const { getSettings } = await import('./js/settings.js');
    const scripts = allScripts().map(({ title, text, edited }) => [title, text, edited === 7]);
    return { scripts: scripts.sort(), speed: getSettings().speed, heading: document.querySelector('main h1').textContent };
  });
  assert.deepEqual(found, { scripts: [['One', 'uno', true], ['Two', '', false]], speed: 33, heading: 'Biblioteca' });
});

test('the app has painted its page when the test begins, however late it starts', async (t) => {
  const late = async (request, response) => {
    response.setHeader('content-type', 'text/javascript');
    if (request.url.endsWith('?now')) return response.end(await readFile('web/js/app.js'));
    response.end("setTimeout(() => import('./app.js?now'), 700);"); // by then the page is complete, and empty
  };
  const { page } = await startApp(t, { routes: { 'GET /reverb/js/app.js': late } });
  assert.ok(await page.evaluate(() => document.querySelector('main h1')));
});

test('if the app does not start, the test says why', async (t) => {
  const pretend = pretendTest(t);
  const routes = { 'GET /reverb/js/router.js': (request, response) => response.writeHead(500).end() };
  await assert.rejects(startApp(pretend, { routes, patience: 2000 }), /page did not open[^]*router\.js/);
});

test('a test whose scripts can not be saved stops there', async (t) => {
  const store = "export const openStore = async () => 'memory'; export const createScript = async () => {};";
  const settings = 'export const setSetting = () => {};';
  const answer = (code) => (request, response) => response.setHeader('content-type', 'text/javascript').end(code);
  const routes = {
    'GET /reverb/js/store.js': answer(store),
    'GET /reverb/js/settings.js': answer(settings),
    'GET /reverb/js/app.js': answer(''),
  };
  await assert.rejects(startApp(t, { routes, scripts: [{ title: 'One' }] }), /"memory"/);
});

test('errors in the page fail the test that caused them', async (t) => {
  const pretend = pretendTest(t);
  const { page, problems } = await startApp(pretend, { root: LEAKS });
  await page.evaluate(() => {
    console.error('written on purpose', { code: 7 });
    setTimeout(() => {
      throw new Error('thrown on purpose');
    });
    fetch('missing.txt');
  });
  await waitForProblem(problems, 'written on purpose');
  await waitForProblem(problems, 'thrown on purpose');
  await waitForProblem(problems, '404');
  await assert.rejects(pretend.end(), /thrown on purpose/);
});

test('addresses inside the browser are not foreign, and expected problems can be cleared', async (t) => {
  const { page, problems } = await startApp(t, { root: LEAKS });
  await page.evaluate(async () => {
    await fetch('data:,hello');
    await fetch(URL.createObjectURL(new Blob(['hello'])));
    console.warn('a warning is not an error');
    console.error('expected');
  });
  await waitForProblem(problems, 'expected');
  assert.equal(problems.length, 1);
  problems.length = 0;
});

test('the same profile and server find the saved data again, and both go away at the end', async (t) => {
  const pretend = pretendTest(t);
  const first = await startApp(pretend, { root: LEAKS });
  await first.page.evaluate(() => localStorage.setItem('kept', 'yes'));
  await first.browser.close();
  assert.ok(existsSync(first.profile));
  const { profile, server } = first;
  const second = await startApp(pretend, { profile, server, path: 'index.html?again#here' });
  assert.equal(second.url, first.url);
  assert.equal(second.page.url(), `${first.url}index.html?again#here`);
  assert.equal(await second.page.evaluate(() => localStorage.getItem('kept')), 'yes');
  await pretend.end();
  assert.equal(existsSync(profile), false);
  await assert.rejects(fetch(first.url));
});

test('a test can deny the microphone, and it is always a pretended one', async (t) => {
  /** The name of the microphone that opens, or of the error. */
  const open = (page) =>
    page.evaluate(() =>
      navigator.mediaDevices.getUserMedia({ audio: true }).then(
        (stream) => stream.getTracks().map((track) => (track.stop(), track.label)).join(),
        (error) => error.name,
      ),
    );
  const given = await startApp(t, { root: LEAKS });
  assert.match(await open(given.page), /^Fake /);

  const { page, browser, url } = await startApp(t, { root: LEAKS, asksForMic: true });
  const answer = (state) =>
    browser.defaultBrowserContext().setPermission(new URL(url).origin, { permission: { name: 'microphone' }, state });
  await answer('denied');
  assert.equal(await open(page), 'NotAllowedError');
  await answer('granted');
  assert.match(await open(page), /^Fake /);
});

test('the timers of a hidden tab are slowed down, as for a person', async (t) => {
  const { page, browser } = await startApp(t, { root: LEAKS });
  const other = await browser.newPage();
  await other.bringToFront();
  await page.waitForFunction(() => document.hidden, { polling: 100, timeout: 5000 });
  const time = await page.evaluate(async () => {
    const started = performance.now();
    for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    return performance.now() - started;
  });
  assert.ok(time > 2000, `${time} ms`);
});
