// Without a network, and from one version to the next. The network is cut by closing the server:
// `page.setOfflineMode` does not cut it for the worker.

import assert from 'node:assert/strict';
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { listFiles, writeList } from '../../tools/precache.mjs';
import { serve } from '../../tools/serve.mjs';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { contents, nextWindow, openTab, ready } from './store-tools.js';

const SCRIPT = { title: 'Opening', text: Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ') };

const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 10_000 }, ...args);
const heading = (page) => page.$eval('main h1', (h1) => h1.textContent);
const waitForHeading = (page, text) =>
  until(page, (text) => document.querySelector('main h1')?.textContent === text, text);
const cacheNames = (page) => page.evaluate(async () => (await caches.keys()).sort());
const clickText = async (page, selector, text) => {
  const found = await page.waitForFunction(
    (selector, text) =>
      [...document.querySelectorAll(selector)].find((el) => el.textContent.includes(text) && el.checkVisibility()),
    { timeout: 5000 },
    selector,
    text,
  );
  await found.click();
};

/** Waits until the app has all it needs to open without a network. */
const kept = (page) =>
  until(page, async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    // Until it has its own, a page inside the folder of another copy gets that one.
    return registration?.scope === new URL('.', location).href && registration.active;
  });

/** Asks for a new version now, and says how it ended: `waiting`, or `redundant` if it could not be kept. */
const update = (page) =>
  page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const found = new Promise((resolve, reject) => {
      registration.addEventListener('updatefound', () => resolve(registration.installing), { once: true });
      setTimeout(reject, 10_000, new Error('The browser found no new version'));
    });
    await registration.update();
    const worker = await found;
    while (worker.state === 'installing') {
      await new Promise((resolve) => worker.addEventListener('statechange', resolve, { once: true }));
    }
    return worker.state === 'installed' ? 'waiting' : worker.state;
  });

/** Until there is a new version waiting. An earlier attempt may still be on its way to fail. */
const waitForUpdate = (page) =>
  until(page, async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration.waiting) await registration.update();
    return registration.waiting;
  });

/** Another version of the app, in the folder `root`: three files, of three kinds, say its name. */
async function makeVersion(root, name) {
  await cp('web', root, { recursive: true });
  const strings = join(root, 'js/strings/en.js');
  const title = (value) => `'library.title': '${value}'`;
  await writeFile(strings, (await readFile(strings, 'utf8')).replace(title('Library'), title(name)));
  await appendFile(join(root, 'css/base.css'), `:root { --version: ${name}; }\n`);
  await appendFile(join(root, 'js/zip.js'), `// ${name}\n`);
  await writeList(root);
  return root;
}

/** The version that a page at the Library is made of. Fails if its files are of several. */
async function versionOf(page) {
  const names = await page.evaluate(async () => [
    document.querySelector('main h1').textContent,
    getComputedStyle(document.documentElement).getPropertyValue('--version').trim(),
    (await (await fetch('js/zip.js')).text()).trim().split('// ').at(-1),
  ]);
  assert.equal(new Set(names).size, 1, `files of several versions: ${names}`);
  return names[0];
}

/**
 * Opens version One at the Library, already kept. `publish(two)` puts the other on the server, which lets the browser
 * keep for an hour the files that tell one version from the other, as real ones do.
 */
async function openOne(t, options = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'reverb-versions-'));
  const [one, two] = [await makeVersion(join(folder, 'one'), 'One'), await makeVersion(join(folder, 'two'), 'Two')];
  let published = one;
  const answer = (name) => async (request, response) => {
    const content = await readFile(join(published, name));
    response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'max-age=3600' }).end(content);
  };
  const names = ['sw.js', 'sw-files.js', 'js/zip.js'];
  const routes = Object.fromEntries(names.map((name) => [`GET /reverb/${name}`, answer(name)]));
  const app = await startApp(t, { root: one, routes, worker: true, path: '#/library', ...options });
  const publish = (root) => {
    published = root;
    app.server.use(root);
  };
  // After the browser closes: it can still be asking for files.
  t.after(() => rm(folder, { recursive: true, force: true }));
  await kept(app.page);
  await app.page.reload();
  await waitForHeading(app.page, 'One');
  return { ...app, one, two, routes, publish };
}

/** Closes every tab of the app and opens it again, as a person who comes back later. */
async function comeBack({ browser, url }, path = '#/library') {
  const blank = await browser.newPage();
  for (const page of await browser.pages()) if (page !== blank) await page.close();
  await new Promise((resolve) => setTimeout(resolve, 500));
  await blank.goto(url + path);
  await ready(blank);
  return blank;
}

/**
 * Ends a test that cut the network. The only problem it may have is that the browser looked for a new version of the
 * worker, which it does at a moment of its own: that is why it is closed first.
 */
async function endWithoutNetwork({ browser, problems }) {
  await browser.close();
  const others = problems.filter((problem) => !/sw\.js|fetching the script/.test(problem));
  assert.deepEqual(others, []);
  problems.length = 0;
}

for (const [lang, size, names] of [
  ['en', PHONE, { library: 'Library', settings: 'Settings', start: 'Start' }],
  ['es', COMPUTER, { library: 'Biblioteca', settings: 'Ajustes', start: 'Empezar' }],
]) {
  test(`after the first visit it opens without a network, in ${lang}`, async (t) => {
    const first = await startApp(t, { size, worker: true, scripts: [SCRIPT], settings: { lang, countdown: 0 } });
    await kept(first.page);
    const { server, profile } = first;
    await first.browser.close();
    await server.close();

    const app = await startApp(t, { size, server, profile, path: '#/library' });
    const { page } = app;
    assert.equal(await heading(page), names.library);
    assert.deepEqual(await contents(page), [`Opening: ${SCRIPT.text}`]);
    await clickText(page, 'main a', 'Opening');
    await waitForHeading(page, 'Opening');
    await clickText(page, 'main button', names.start);
    await until(page, () => document.querySelector('.copy')?.style.transform);
    const place = () => page.$eval('.copy', (el) => el.style.transform);
    const before = await place();
    await page.keyboard.press('Space');
    await until(page, (before) => document.querySelector('.copy').style.transform !== before, before);
    await page.keyboard.press('Escape');
    await waitForHeading(page, 'Opening');

    await page.goto(`${first.url}#/settings`);
    await waitForHeading(page, names.settings);
    // The other language, which was not used with a network.
    await page.evaluate(() =>
      [...document.querySelectorAll('.seg [aria-pressed=false]')].find((el) => el.checkVisibility()).click());
    await waitForHeading(page, lang === 'en' ? 'Ajustes' : 'Settings');
    const looks = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        fonts: [...document.fonts].map(({ status }) => status),
        logo: document.querySelector('.brand img')?.naturalWidth > 0,
      };
    });
    assert.deepEqual(looks, { fonts: ['loaded', 'loaded'], logo: true });
    await endWithoutNetwork(app);
  });
}

test('without a network one can record, listen to it and film with it', async (t) => {
  const first = await startApp(t, { worker: true, scripts: [SCRIPT], settings: { countdown: 0 } });
  await kept(first.page);
  const { server, profile } = first;
  await first.browser.close();
  await server.close();

  const app = await startApp(t, { server, profile, path: '#/library' });
  const { page } = app;
  /** At once: with the mouse it could be too soon after another press to count. */
  const press = async (selector) => (await page.waitForSelector(selector, { timeout: 10_000 })).evaluate((el) => el.click());
  /** Presses Listen, and waits until something of it has been heard. */
  const listen = async () => {
    await page.evaluate(() => {
      const { play } = HTMLMediaElement.prototype;
      HTMLMediaElement.prototype.play = function () {
        window.sound = this;
        return play.call(this);
      };
    });
    await press('main [data-key=listen]');
    await until(page, () => window.sound?.played.length > 0);
  };
  await clickText(page, 'main a', 'Opening');
  await waitForHeading(page, 'Opening');
  await press('main [data-key=tab-ear]');
  await press('main [data-key=start]');
  await until(page, () => /[1-9]$/.test(document.querySelector('.rec[data-phase=recording] [role=timer]')?.textContent));
  await press('.rec [data-key=stop]');
  await listen();
  await press('main [data-key=start]');
  await page.waitForSelector('.ear .ending:not([data-early])', { timeout: 15_000 }); // it was heard whole
  await page.keyboard.press('Escape');
  await waitForHeading(page, 'Opening');

  // It is still there the next time, also without a network.
  await page.reload();
  await ready(page);
  await listen();
  await endWithoutNetwork(app);
});

test('the floating window opens without a network, as it looks with one', async (t) => {
  const first = await startApp(t, { worker: true, scripts: [SCRIPT] });
  await kept(first.page);
  const { server, profile } = first;
  await first.browser.close();
  await server.close();

  const app = await startApp(t, { server, profile, path: '#/library' });
  await clickText(app.page, 'main a', 'Opening');
  const opened = nextWindow(app.browser);
  await clickText(app.page, 'main button', 'Floating window');
  const win = await opened;
  // The window itself has no worker: the page gives it the styles and the fonts.
  await until(win, () => document.fonts.size === 2 && [...document.fonts].every(({ status }) => status === 'loaded'));
  const looks = await win.evaluate(() => {
    const of = (selector) => getComputedStyle(document.querySelector(selector));
    return [of('.float').position, of('.copy').color];
  });
  assert.deepEqual(looks, ['fixed', 'rgb(255, 255, 255)']);
  await endWithoutNetwork(app);
});

test('it works from a subfolder, and takes nothing outside it', async (t) => {
  const app = await startApp(t, {
    worker: true,
    base: '/some/deep/folder/',
    routes: {
      'GET /favicon.ico': (request, response) => response.writeHead(204).end(),
      'GET /some/': (request, response) => response.end('another site'),
      'GET /some/deep/folder/other.txt': (request, response) => response.end('not of the app'),
    },
  });
  const { page, server, url } = app;
  await kept(page);
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), url);
  await page.goto(new URL('/some/', url).href);
  assert.equal(await page.evaluate(() => document.body.textContent), 'another site');
  await page.goto(url);
  assert.equal(await page.evaluate(async () => (await fetch('other.txt')).text()), 'not of the app');
  await server.close();
  for (const address of ['', 'index.html', '?from=a-link#/library', 'index.html?x=1']) {
    const tab = await openTab(app, address);
    assert.match(await tab.title(), /Reverb$/, address);
    assert.equal(tab.url().split('#')[0], url + address.split('#')[0]);
    await tab.close();
  }
  await endWithoutNetwork(app);
});

test('a new version waits, then enters the next time it is opened', async (t) => {
  const app = await openOne(t);
  const { page, two, publish } = app;
  publish(two);
  const second = await openTab(app, '#/library'); // opening it is what makes the browser look for a new version
  await until(second, async () => (await navigator.serviceWorker.getRegistration()).waiting);
  assert.equal(await versionOf(page), 'One');
  assert.equal(await versionOf(second), 'One');

  // Neither reloading nor closing one of the two tabs lets it in.
  await second.reload();
  assert.equal(await versionOf(second), 'One');
  await page.close();
  await second.reload();
  assert.equal(await versionOf(second), 'One');

  const back = await comeBack(app);
  assert.equal(await versionOf(back), 'Two');
  assert.equal((await cacheNames(back)).length, 1);
});

test('updating keeps scripts and other caches', async (t) => {
  const app = await openOne(t, { scripts: [SCRIPT] });
  const { version } = await listFiles(app.two);
  // Of copies of Reverb in other folders, whose names begin or end as those of this one.
  const others = ['/', '/reverb/b/', '/reverb/-b/', '/a/reverb/'].map((path) => `reverb-app-${path}-aaaaaaaaaaaa`);
  await app.page.evaluate(
    async (version, others) => {
      await (await caches.open('reverb-model')).put('model.bin', new Response('model'));
      for (const name of [...others, 'reverb-app-/reverb/-aaaaaaaaaaaa']) await caches.open(name);
      // The browser was closed when it had saved only a part of the new version.
      await (await caches.open(`reverb-app-/reverb/-${version}`)).put('index.html', new Response('a part'));
    },
    version,
    others,
  );
  app.publish(app.two);
  assert.equal(await update(app.page), 'waiting');
  const page = await comeBack(app);
  assert.equal(await versionOf(page), 'Two');
  assert.deepEqual(await contents(page), [`Opening: ${SCRIPT.text}`]);
  assert.deepEqual(await cacheNames(page), [...others, `reverb-app-/reverb/-${version}`, 'reverb-model'].sort());
  assert.equal(await page.evaluate(async () => (await (await caches.match('model.bin')).text())), 'model');
});

test('two copies in the same place, one inside the folder of the other, leave each other alone', async (t) => {
  const outer = await mkdtemp(join(tmpdir(), 'reverb-copies-'));
  const inner = join(outer, 'inner');
  await makeVersion(outer, 'One');
  await makeVersion(inner, 'Two');
  const app = await startApp(t, { root: outer, base: '/', worker: true, path: '#/library' });
  t.after(() => rm(outer, { recursive: true, force: true }));
  const { page, server, url } = app;
  const innerUrl = `${url}inner/`;
  await kept(page);
  const second = await openTab({ ...app, url: innerUrl }, '#/library');
  await kept(second);
  assert.equal((await cacheNames(page)).length, 2);

  // The outer one is updated without the inner folder, which its list does not have.
  const newer = await mkdtemp(join(tmpdir(), 'reverb-copies-'));
  t.after(() => rm(newer, { recursive: true, force: true }));
  await makeVersion(newer, 'Three');
  await cp(newer, outer, { recursive: true });
  await waitForUpdate(await comeBack(app));
  const back = await comeBack(app);
  assert.equal(await versionOf(back), 'Three');
  assert.equal((await cacheNames(back)).length, 2);

  await makeVersion(inner, 'Four');
  await waitForUpdate(await comeBack({ ...app, url: innerUrl }));
  const innerBack = await comeBack({ ...app, url: innerUrl });
  assert.equal(await versionOf(innerBack), 'Four');
  assert.equal((await cacheNames(innerBack)).length, 2);

  await server.close();
  assert.equal(await versionOf(await comeBack(app)), 'Three');
  assert.equal(await versionOf(await comeBack({ ...app, url: innerUrl })), 'Four');
  await endWithoutNetwork(app);
});

const deleteCaches = (page) =>
  page.evaluate(async () => {
    for (const name of await caches.keys()) await caches.delete(name);
  });

const workerOf = async (browser) =>
  (await browser.waitForTarget((target) => target.type() === 'service_worker')).worker();

test('if the browser loses the files, the next visit with a network brings them back', async (t) => {
  const app = await openOne(t);
  const { page, server } = app;
  await deleteCaches(page);
  await page.reload();
  assert.equal(await versionOf(page), 'One'); // from the network
  const { files } = await listFiles(app.one);
  await until(
    page,
    async (count) => {
      const [name] = await caches.keys();
      return name && (await (await caches.open(name)).keys()).length === count;
    },
    files.length,
  );
  await server.close();
  await page.reload(); // the page that came from the network, replaced by one from the copy
  await ready(page);
  assert.equal(await versionOf(page), 'One');
  assert.equal(await versionOf(await comeBack(app)), 'One');
  await endWithoutNetwork(app);
});

/** A file that no page asks for: only the worker, once each time that it downloads the app. */
const ONLY_FOR_THE_WORKER = 'fonts/LICENSE-Oswald.txt';

test('if the lost files can not be brought back, the app opens from the network, and does not insist', async (t) => {
  const app = await openOne(t);
  const { page, routes, problems } = app;
  let downloads = 0;
  routes[`GET /reverb/${ONLY_FOR_THE_WORKER}`] = (request, response) => {
    downloads += 1;
    response.writeHead(404).end();
  };
  await deleteCaches(page);
  for (let i = 0; i < 3; i += 1) {
    await page.reload();
    assert.equal(await versionOf(page), 'One');
    await page.waitForNetworkIdle({ idleTime: 300 });
  }
  assert.equal(downloads, 1);
  assert.deepEqual(await cacheNames(page), []);
  assert.ok(problems.every((problem) => problem.includes(ONLY_FOR_THE_WORKER)), problems.join('\n'));
  problems.length = 0;
});

/** Loses the files of version One and opens the page again, with the worker stuck in the middle of saving them. */
async function loseAndStop({ page, browser }, allowed) {
  const worker = await workerOf(browser);
  await worker.evaluate((allowed) => {
    const { put } = Cache.prototype;
    const goOn = new Promise((resolve) => (self.goOn = resolve));
    self.puts = 0;
    Cache.prototype.put = async function (...args) {
      self.puts += 1;
      if (self.puts > allowed) await goOn;
      return put.apply(this, args);
    };
  }, allowed);
  await deleteCaches(page);
  await page.reload();
  await worker.evaluate(async (allowed) => {
    while (self.puts <= allowed) await new Promise((resolve) => setTimeout(resolve, 20));
  }, allowed);
  return worker;
}

test('if the browser closes while it brings the files back, they do not mix with a new version', async (t) => {
  const app = await openOne(t);
  const { page, browser, server, profile, two, publish } = app;
  await loseAndStop(app, 20);
  await until(page, async () => {
    const [name] = await caches.keys();
    return (await (await caches.open(name)).keys()).length === 20;
  });
  await browser.close();
  publish(two);
  // This address is one of the files that were saved.
  const next = await startApp(t, { server, profile, path: 'index.html#/library' });
  assert.equal(await versionOf(next.page), 'Two');
});

test('nor does a page that is opening when the files are back', async (t) => {
  const app = await openOne(t);
  const { page, routes, two, publish } = app;
  const worker = await loseAndStop(app, 0);
  publish(two);
  // The files that app.js asks for come after it, when the worker already has all those of the old version.
  routes['GET /reverb/js/app.js'] = async (request, response) => {
    await worker.evaluate(async () => {
      self.goOn();
      while (!(await isKept())) await new Promise((resolve) => setTimeout(resolve, 20));
    });
    response.setHeader('content-type', 'text/javascript').end(await readFile(join(two, 'js/app.js')));
  };
  await page.reload();
  await ready(page);
  assert.equal(await versionOf(page), 'Two');
});

test('what is brought back is this version, never another that the server has by now', async (t) => {
  const app = await openOne(t);
  const { page, browser, two, publish } = app;
  await deleteCaches(page);
  const worker = await workerOf(browser);
  publish(two);
  assert.equal(await worker.evaluate(() => keepApp().then(() => 'kept', () => 'not kept')), 'not kept');
  assert.deepEqual(await cacheNames(page), []);
});

test('one file that can not be read does not download the app again', async (t) => {
  const app = await openOne(t);
  const { page, browser, routes } = app;
  let downloads = 0;
  routes[`GET /reverb/${ONLY_FOR_THE_WORKER}`] = (request, response) => {
    downloads += 1;
    response.end();
  };
  const worker = await workerOf(browser);
  await worker.evaluate(() => {
    const { match } = CacheStorage.prototype;
    CacheStorage.prototype.match = function (...args) {
      CacheStorage.prototype.match = match;
      return Promise.reject(new Error('It could not be read'));
    };
  });
  assert.equal(await versionOf(page), 'One');
  await page.waitForNetworkIdle({ idleTime: 500 });
  assert.equal(downloads, 0);
});

/**
 * What a server can do wrong with a file of the new version. `old` is that file in the version before, and `elsewhere`
 * the address of another server.
 */
const FAULTS = {
  'is missing': (request, response) => response.writeHead(404).end(),
  'is a page that says there was an error': (request, response) =>
    response.setHeader('content-type', 'text/html').end('<h1>Sorry</h1>'),
  'arrives cut': (request, response) => {
    response.writeHead(200, { 'content-length': 5000 }).write('// half');
    setTimeout(() => response.destroy(), 50);
  },
  'is still the old one': (request, response, { old }) =>
    response.setHeader('content-type', 'text/javascript').end(old),
  'leads to another address': (request, response, { elsewhere }) =>
    response.writeHead(302, { location: elsewhere }).end(),
};

for (const [name, fault] of Object.entries(FAULTS)) {
  test(`if a file of the new version ${name}, the old one stays whole and the new one enters later`, async (t) => {
    let askedElsewhere = 0;
    const elsewhere = await serve({
      routes: {
        'GET /reverb/zip.js': (request, response) => {
          askedElsewhere += 1;
          response.setHeader('access-control-allow-origin', '*').end();
        },
      },
    });
    t.after(() => elsewhere.close());
    const app = await openOne(t);
    const { page, one, two, routes, publish, problems } = app;
    const old = await readFile(join(one, 'js/zip.js'));
    const right = routes['GET /reverb/js/zip.js'];
    let asked = 0;
    routes['GET /reverb/js/zip.js'] = (request, response) => {
      asked += 1;
      return fault(request, response, { old, elsewhere: `${elsewhere.url}zip.js` });
    };
    publish(two);
    const before = await cacheNames(page);
    assert.equal(await update(page), 'redundant');
    assert.ok(asked > 0);
    assert.deepEqual(await cacheNames(page), before);
    assert.equal(await versionOf(page), 'One');
    let back = await comeBack(app);
    assert.equal(await versionOf(back), 'One');

    routes['GET /reverb/js/zip.js'] = right;
    await waitForUpdate(back);
    back = await comeBack(app);
    assert.equal(await versionOf(back), 'Two');
    assert.ok(problems.every((problem) => /zip\.js|sw\.js|Failed to fetch/.test(problem)), problems.join('\n'));
    assert.equal(askedElsewhere, 0); // Chrome notes the attempt in `problems`, but it does not leave
    problems.length = 0;
  });
}

test('if the first download fails the app works all the same, and it is tried again on the next visit', async (t) => {
  const route = `GET /reverb/${ONLY_FOR_THE_WORKER}`;
  const routes = { [route]: FAULTS['is missing'] };
  const { page, problems } = await startApp(t, { worker: true, routes });
  await until(page, async () => !(await navigator.serviceWorker.getRegistration()));
  await page.waitForNetworkIdle({ idleTime: 300 });
  assert.deepEqual(await cacheNames(page), []);
  await clickText(page, 'nav a', 'Library');
  await waitForHeading(page, 'Library');
  delete routes[route];
  await page.reload();
  await kept(page);
  assert.equal((await cacheNames(page)).length, 1);
  const isExpected = (problem) => problem.includes(ONLY_FOR_THE_WORKER);
  assert.ok(problems.length > 0 && problems.every(isExpected), problems.join('\n'));
  problems.length = 0;
});

test('a server that sends the page to its short address does not get in the way', async (t) => {
  const routes = { 'GET /reverb/index.html': (request, response) => response.writeHead(308, { location: './' }).end() };
  const app = await startApp(t, { worker: true, routes });
  const { page, server } = app;
  await kept(page);
  await server.close();
  await page.reload();
  assert.match(await page.title(), /Reverb$/);
  await endWithoutNetwork(app);
});

test('with the storage full, the old version stays whole', async (t) => {
  const app = await openOne(t);
  const { page, two, url, publish, problems } = app;
  const session = await page.createCDPSession();
  const { usage } = await session.send('Storage.getUsageAndQuota', { origin: new URL(url).origin });
  const setQuota = (quotaSize) =>
    session.send('Storage.overrideQuotaForOrigin', { origin: new URL(url).origin, quotaSize });
  await setQuota(usage + 50_000);
  publish(two);
  const before = await cacheNames(page);
  assert.equal(await update(page), 'redundant');
  assert.deepEqual(await cacheNames(page), before);
  await page.reload();
  assert.equal(await versionOf(page), 'One');
  await setQuota(); // there is room again
  await waitForUpdate(page);
  assert.ok(problems.length > 0 && problems.every((problem) => /[Qq]uota/.test(problem)), problems.join('\n'));
  problems.length = 0;
});

test('a change in the worker alone does not touch the files in use', async (t) => {
  const app = await openOne(t);
  const { page, one, routes, server } = app;
  await appendFile(join(one, 'sw.js'), '// changed\n');
  let asked = 0;
  routes['GET /reverb/js/zip.js'] = (request, response) => {
    asked += 1;
    response.writeHead(404).end();
  };
  assert.equal(await update(page), 'waiting');
  assert.equal(asked, 0);
  await server.close();
  assert.equal(await versionOf(await comeBack(app)), 'One');
  await endWithoutNetwork(app);
});

test('an app that stays open for days looks for a new version when it is seen again', async (t) => {
  const app = await openOne(t);
  const { page, browser, two, publish } = app;
  // The app starts to watch once its worker is registered, and counts the days from there. This one is asked for
  // after the app's, so it is answered after it.
  await page.evaluate(async () => {
    await new Promise((resolve) => requestIdleCallback(resolve));
    await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
  });
  // Only those of the app: the browser makes one of its own a while after opening the page.
  await page.evaluate(() => {
    window.checks = 0;
    const { update } = ServiceWorkerRegistration.prototype;
    ServiceWorkerRegistration.prototype.update = function () {
      window.checks += 1;
      return update.call(this);
    };
  });
  publish(two);
  const other = await browser.newPage();
  const lookAway = async () => {
    await other.bringToFront();
    await page.waitForFunction(() => document.hidden, { polling: 100 });
    await page.bringToFront();
    await page.waitForFunction(() => !document.hidden, { polling: 100 });
  };
  await lookAway();
  assert.equal(await page.evaluate(() => window.checks), 0);

  await page.evaluate(() => {
    const { now } = Date;
    Date.now = () => now() + 25 * 60 * 60 * 1000;
  });
  await lookAway();
  await lookAway();
  assert.equal(await page.evaluate(() => window.checks), 1);
  await until(page, async () => (await navigator.serviceWorker.getRegistration()).waiting);
  assert.equal(await versionOf(page), 'One');
});

test('the first drawing does not wait for the worker, nor share the network with it', async (t) => {
  const events = [];
  const routes = {
    'GET /reverb/img/lockup.svg': async (request, response) => {
      const slow = !events.includes('worker');
      if (slow) await new Promise((resolve) => setTimeout(resolve, 1000));
      events.push('logo');
      response.setHeader('content-type', 'image/svg+xml').end(await readFile('web/img/lockup.svg'));
    },
    'GET /reverb/sw.js': async (request, response) => {
      events.push('worker');
      response.setHeader('content-type', 'text/javascript').end(await readFile('web/sw.js'));
    },
  };
  const { page } = await startApp(t, { worker: true, routes });
  await kept(page);
  // The logo is the last thing of the page to arrive. The worker asks for it again afterwards, to keep it.
  assert.deepEqual(events, ['logo', 'worker', 'logo']);
});

test('a browser that refuses the worker, or has none, runs the app all the same', async (t) => {
  const { page } = await startApp(t);
  const refusing = await page.evaluateOnNewDocument(() => {
    navigator.serviceWorker.register = () => Promise.reject(new DOMException('Not here', 'SecurityError'));
  });
  await page.reload();
  await page.waitForNetworkIdle({ idleTime: 500 });
  await page.removeScriptToEvaluateOnNewDocument(refusing.identifier);
  await page.evaluateOnNewDocument(() => delete Navigator.prototype.serviceWorker);
  await page.reload();
  await page.waitForNetworkIdle({ idleTime: 500 });
  assert.equal(await page.evaluate(() => 'serviceWorker' in navigator), false);
  await clickText(page, 'nav a', 'Library');
  await waitForHeading(page, 'Library');
});
