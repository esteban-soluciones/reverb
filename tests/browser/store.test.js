// What the person wrote is still there: after closing, with two tabs open, without space and without a
// database that works. Scripts are created with the app's own modules; `stored` looks at the database itself.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMPUTER, PHONE, startApp } from './harness.js';
import {
  allStored,
  call,
  callFailing,
  contents,
  create,
  failWrites,
  inDatabase,
  leaveDrafts,
  openTab,
  purge,
  ready,
  stored,
  twoTabs,
  update,
} from './store-tools.js';

const TEXT = {
  noStorage: "This browser isn't saving data. In a private window, your scripts are lost when you close it.",
  space: 'This device is out of space. Free some up, then try again.',
  notSaved: "Your changes aren't saved. Keep this page open and try again.",
  loadTitle: "Your scripts couldn't be opened",
  loadBody: 'Close other tabs with Reverb and try again. Nothing was deleted.',
  missing: "This script isn't on this device",
};

const heading = (page) => page.$eval('main h1, #full h1', (h1) => h1.textContent);
const line = (page) => page.$eval('main [role=status]', (el) => (el.checkVisibility() ? el.textContent : null));
const waitForText = (page, text) =>
  page.waitForFunction((text) => document.querySelector('main').textContent.includes(text), { timeout: 5000 }, text);
const waitForLineToGo = (page) =>
  page.waitForFunction(() => !document.querySelector('main [role=status]')?.checkVisibility(), { timeout: 5000 });
async function clickText(page, text) {
  await page.evaluate((text) => {
    const button = [...document.querySelectorAll('main button')].find((el) => el.textContent === text);
    button.click();
  }, text);
}

/** Leaves the app, runs `prepare` at the start of each page from then on, and opens the app again. */
async function reopenWith({ page, url }, prepare, path = '') {
  await page.goto('about:blank');
  await page.evaluateOnNewDocument(prepare);
  await page.goto(url + path);
}

/** Letters at random: Chrome would squeeze anything regular into almost nothing. */
const fillText = (page, megabytes) =>
  page.evaluate((megabytes) => {
    let text = '';
    for (let i = 0; i < megabytes * 16; i += 1) {
      const bytes = crypto.getRandomValues(new Uint8Array(65536));
      text += Array.from(bytes, (byte) => String.fromCharCode(32 + (byte % 90))).join('');
    }
    window.bigText = text;
  }, megabytes);
const updateBig = (page, id, patch = {}) =>
  page.evaluate(
    async (id, patch) => {
      const store = await import('./js/store.js');
      return store.updateScript(id, { ...patch, text: bigText }).then(
        () => 'saved',
        (error) => error.code,
      );
    },
    id,
    patch,
  );

/** For before the first write: Chrome remembers for a while how much space there was. */
async function limitSpace(page, url) {
  const quotaSize = 1_000_000;
  const session = await page.createCDPSession();
  await session.send('Storage.overrideQuotaForOrigin', { origin: new URL(url).origin, quotaSize });
  /** Gives the space back. */
  return () => session.send('Storage.overrideQuotaForOrigin', { origin: new URL(url).origin });
}

test('scripts survive a reload', async (t) => {
  const { page } = await startApp(t);
  const before = Date.now();
  const script = await call(page, 'createScript', { title: 'Año', text: 'línea 1\nlínea 2 🎥', lang: 'es' });
  assert.match(script.id, /^[0-9a-f]{32}$/);
  const { id, created, edited, opened, ...rest } = script;
  assert.deepEqual(rest, { title: 'Año', text: 'línea 1\nlínea 2 🎥', lang: 'es', langSet: false, lastMode: null });
  for (const date of [created, edited, opened]) assert.ok(date >= before && date <= Date.now());
  await page.reload();
  await ready(page);
  assert.deepEqual(await call(page, 'getScript', id), script);
  assert.deepEqual(await call(page, 'allScripts'), [script]);
  assert.equal(await call(page, 'getScript', 'none'), null);
});

test('a copy of a script never takes the place of the first one', async (t) => {
  const { page } = await startApp(t);
  const first = await call(page, 'createScript', { title: 'A', text: 'uno' });
  const copy = await call(page, 'createScript', { ...first, title: 'B' });
  assert.notEqual(copy.id, first.id);
  assert.deepEqual(await stored(page, first.id, 'title', 'text'), ['A', 'uno']);
  assert.deepEqual(await stored(page, copy.id, 'title', 'text'), ['B', 'uno']);
});

test('many quick changes end with the last one', async (t) => {
  const { page } = await startApp(t);
  const id = await create(page, { text: '' });
  await page.evaluate(async (id) => {
    const { updateScript } = await import('./js/store.js');
    const writes = [];
    for (let i = 1; i <= 50; i += 1) writes.push(updateScript(id, i % 2 ? { text: `text ${i}` } : { title: `title ${i}` }));
    await Promise.all(writes);
  }, id);
  assert.deepEqual(await stored(page, id, 'title', 'text'), ['title 50', 'text 49']);
  const { title, text } = await call(page, 'getScript', id);
  assert.deepEqual([title, text], ['title 50', 'text 49']);
});

test('a field that does not exist is refused, not lost in silence', async (t) => {
  const { page } = await startApp(t);
  const id = await create(page, { text: 'uno' });
  await assert.rejects(update(page, id, { txt: 'dos' }), /txt/);
  await assert.rejects(update(page, id, { id: 'other' }), /id/);
  assert.deepEqual(await stored(page, id, 'text'), ['uno']);
});

test('reloading a full screen opens its script', async (t) => {
  const { page } = await startApp(t, { scripts: [{ title: 'Opening', text: 'Hello' }] });
  const [{ id }] = await call(page, 'allScripts');
  for (const path of [`/script/${id}/screen`, `/script/${id}/screen/play`]) {
    await page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
  }
  assert.equal(await heading(page), 'On screen');
  await page.reload();
  await ready(page);
  assert.equal(await heading(page), 'Opening');
  assert.equal(await page.evaluate(() => location.hash), `#/script/${id}/screen`);
});

test('a missing script says so and offers the library', async (t) => {
  const { page, url } = await startApp(t, { scripts: [{ title: 'Another' }] });
  for (const path of ['#/script/none/screen', '#/script/none/edit']) {
    await page.goto('about:blank');
    await page.goto(url + path);
    await ready(page);
    assert.equal(await heading(page), TEXT.missing);
    await clickText(page, 'Go to Library');
    assert.equal(await heading(page), 'Library');
  }
});

test('an old tab does not overwrite newer text', async (t) => {
  const { a, b, id } = await twoTabs(t, { text: 'viejo' });
  // Written behind the back of `b`, which still believes that the text is "viejo".
  await inDatabase(a, 'patch', id, { text: 'nuevo' });
  assert.equal((await call(b, 'getScript', id)).text, 'viejo');
  const result = await update(b, id, { opened: 5 });
  assert.deepEqual(await stored(a, id, 'text', 'opened'), ['nuevo', 5]);
  assert.deepEqual([result.text, (await call(b, 'getScript', id)).text], ['nuevo', 'nuevo']);
});

test('the other tab updates when you return to it', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'Old title' });
  assert.equal(await heading(b), 'Old title');
  await a.bringToFront();
  await b.waitForFunction(() => document.hidden, { polling: 100, timeout: 5000 });
  await update(a, id, { title: 'New title' });
  await b.bringToFront();
  await waitForText(b, 'New title');
  // Also if the first one closed before it could tell anybody.
  await a.bringToFront();
  await b.waitForFunction(() => document.hidden, { polling: 100, timeout: 5000 });
  await inDatabase(a, 'patch', id, { title: 'Last title' });
  await a.close();
  await b.bringToFront();
  await waitForText(b, 'Last title');
});

test('two windows in view follow each other at once', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'Old title' });
  await update(a, id, { title: 'New title' });
  await waitForText(b, 'New title');
});

test('writing in a script that another tab deleted brings it back whole', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'Mine', text: 'uno', lang: 'es' });
  await call(a, 'markDeleted', [id], 'tab-a');
  await purge(a, 'tab-a', id);
  await waitForText(b, TEXT.missing);
  assert.equal(await inDatabase(a, 'count'), 0);
  // Opening it or choosing a mode is not a reason to undo a deletion.
  await update(b, id, { opened: 5 });
  assert.equal(await inDatabase(a, 'count'), 0);
  assert.equal(await call(b, 'getScript', id), null);
  const script = await update(b, id, { text: 'uno y dos' });
  assert.deepEqual([script.title, script.text, script.lang], ['Mine', 'uno y dos', 'es']);
  assert.deepEqual(await stored(a, id, 'title', 'text', 'lang'), ['Mine', 'uno y dos', 'es']);
  assert.equal((await call(b, 'getScript', id)).text, 'uno y dos');
});

test('what is written during the 10 s of Undo of another tab is not deleted when they end', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'Mine', text: 'uno' });
  await call(a, 'markDeleted', [id], 'tab-a');
  await update(b, id, { text: 'uno y dos' });
  await purge(a, 'tab-a', id);
  assert.deepEqual(await stored(a, id, 'title', 'text'), ['Mine', 'uno y dos']);
  assert.equal((await call(a, 'getScript', id)).text, 'uno y dos');
});

test('the end of an Undo leaves alone what another tab deleted again', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'Mine', text: 'uno' });
  await call(a, 'markDeleted', [id], 'tab-a');
  await update(b, id, { text: 'uno y dos' });
  await call(b, 'markDeleted', [id], 'tab-b');
  await purge(a, 'tab-a', id);
  assert.deepEqual(await stored(a, id, 'text', 'deletedBy'), ['uno y dos', 'tab-b']);
  assert.equal(await call(a, 'getScript', id), null);
  await call(b, 'restoreDeleted', [id]);
  assert.deepEqual(await stored(a, id, 'text', 'deletedBy'), ['uno y dos', null]);
  await call(a, 'refresh');
  assert.equal((await call(a, 'getScript', id)).text, 'uno y dos');
});

test('a deleted script is out of sight, and comes back the same or goes away for good', async (t) => {
  const { page } = await startApp(t);
  const script = await call(page, 'createScript', { title: 'A', text: 'uno', edited: 7 });
  const other = await create(page, { title: 'B' });
  const { id } = script;
  await call(page, 'markDeleted', [id, other], 'tab-1');
  assert.deepEqual(await call(page, 'allScripts'), []);
  assert.equal(await call(page, 'getScript', id), null);
  const marks = await call(page, 'deletedScripts');
  assert.deepEqual(new Set(marks.map((mark) => `${mark.id} ${mark.deletedBy}`)), new Set([`${id} tab-1`, `${other} tab-1`]));
  await call(page, 'restoreDeleted', [id]);
  assert.deepEqual(await call(page, 'allScripts'), [script]);
  // One that is not marked is never deleted, whoever asks.
  await purge(page, 'tab-1', id, other);
  await page.reload();
  await ready(page);
  assert.deepEqual(await call(page, 'allScripts'), [script]);
  assert.deepEqual(await call(page, 'deletedScripts'), []);
  assert.equal(await inDatabase(page, 'count'), 1);
});

test('without storage the app works and says so', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  await reopenWith(app, () => {
    const refuse = () => {
      throw new DOMException('refused on purpose', 'SecurityError');
    };
    Object.defineProperty(window, 'indexedDB', { value: { open: refuse, databases: refuse } });
  });
  await ready(page);
  assert.equal(await call(page, 'openStore'), 'memory');
  assert.equal(await line(page), TEXT.noStorage);
  const id = await create(page, { title: 'For now', text: 'Hello' });
  await update(page, id, { text: 'Hello again' });
  assert.equal((await call(page, 'getScript', id)).text, 'Hello again');
  await page.evaluate(async (id) => (await import('./js/navigation.js')).go(`/script/${id}/screen`), id);
  assert.equal(await heading(page), 'For now');
  assert.equal(await line(page), TEXT.noStorage);
  await call(page, 'markDeleted', [id], 'tab');
  await purge(page, 'tab', id);
  assert.deepEqual(await call(page, 'deletedScripts'), []);
});

for (const [size, name] of [[PHONE, 'a phone'], [COMPUTER, 'a computer']]) {
  test(`a full device keeps the text and shows the line, on ${name}`, async (t) => {
    const { page, url } = await startApp(t, { size, path: '#/library' });
    const freeSpace = await limitSpace(page, url);
    const id = await create(page, { title: 'Small', text: 'uno' });
    await fillText(page, 3);
    assert.equal(await line(page), null);
    assert.equal(await updateBig(page, id), 'space');
    await waitForText(page, TEXT.space);
    assert.equal(await page.evaluate(async (id) => (await import('./js/store.js')).getScript(id).text === bigText, id), true);
    assert.deepEqual(await stored(page, id, 'text'), ['uno']);
    // The line follows to the other pages, and trying again without space changes nothing.
    await page.evaluate(async () => (await import('./js/navigation.js')).go('/settings'));
    assert.match(await line(page), new RegExp(TEXT.space));
    await clickText(page, 'Try again');
    await page.waitForFunction(() => !document.querySelector('main [role=status] [aria-disabled=true]'), { timeout: 5000 });
    assert.match(await line(page), new RegExp(TEXT.space));
    await freeSpace();
    await clickText(page, 'Try again');
    await waitForLineToGo(page);
    const [title, text] = await stored(page, id, 'title', 'text');
    assert.equal(title, 'Small');
    assert.equal(text, await page.evaluate(() => bigText));
  });
}

test('after a failed write, the next one of that script stores everything that was pending', async (t) => {
  const { page, url } = await startApp(t);
  const freeSpace = await limitSpace(page, url);
  const id = await create(page, { title: 'Before', text: 'uno', opened: 1 });
  await fillText(page, 3);
  assert.equal(await updateBig(page, id, { title: 'After' }), 'space');
  await freeSpace();
  await update(page, id, { opened: 5 });
  await waitForLineToGo(page);
  const [title, opened, text] = await stored(page, id, 'title', 'opened', 'text');
  assert.deepEqual([title, opened], ['After', 5]);
  assert.equal(text, await page.evaluate(() => bigText));
});

test('what could not be saved is tried again when you return to the tab', async (t) => {
  const app = await startApp(t);
  const { page, url } = app;
  const freeSpace = await limitSpace(page, url);
  const id = await create(page, { text: 'uno' });
  await fillText(page, 3);
  assert.equal(await updateBig(page, id), 'space');
  const other = await openTab(app);
  await page.waitForFunction(() => document.hidden, { polling: 100, timeout: 5000 });
  await freeSpace();
  await page.bringToFront();
  await waitForLineToGo(page);
  const [text] = await stored(other, id, 'text');
  assert.equal(text.length, 3 * 16 * 65536);
});

test('a new script that did not fit is in the app, and is stored later', async (t) => {
  const { page, url } = await startApp(t);
  await fillText(page, 3);
  const freeSpace = await limitSpace(page, url);
  const failure = await page.evaluate(async () => {
    const { createScript, getScript } = await import('./js/store.js');
    const error = await createScript({ title: 'Big', text: bigText }).catch((error) => error);
    return { code: error.code, id: error.script.id, kept: getScript(error.script.id)?.text === bigText };
  });
  assert.deepEqual([failure.code, failure.kept], ['space', true]);
  assert.equal(await stored(page, failure.id), null);
  await freeSpace();
  await call(page, 'retry');
  assert.deepEqual(await stored(page, failure.id, 'title'), ['Big']);
});

test('adding many scripts is all or nothing', async (t) => {
  const { page, url } = await startApp(t);
  const freeSpace = await limitSpace(page, url);
  const mine = await call(page, 'createScript', { title: 'Mine', text: 'uno' });
  const script = (id, more) => ({ ...mine, id, title: id, created: 1, edited: 2, opened: 3, ...more });
  const intact = async (why) => {
    assert.deepEqual(await call(page, 'allScripts'), [mine], why);
    assert.equal(await inDatabase(page, 'count'), 1, why);
    assert.equal(await line(page), null, why);
  };
  // One takes the place of a script that is there; another has no id at all.
  assert.equal((await call(page, 'addScripts', [script('a'), script(mine.id)])).code, 'notSaved');
  await intact('repeated');
  assert.equal((await call(page, 'addScripts', [script('a'), script(undefined)])).code, 'notSaved');
  await intact('without id');
  await fillText(page, 3);
  const code = await page.evaluate(
    async (list) => {
      const { addScripts } = await import('./js/store.js');
      return addScripts([...list, { ...list[0], id: 'big', text: bigText }]).catch((error) => error.code);
    },
    [script('a'), script('b')],
  );
  assert.equal(code, 'space');
  await intact('without space');
  await freeSpace();
  await call(page, 'addScripts', [script('a'), script('b')]);
  await page.reload();
  await ready(page);
  const all = await call(page, 'allScripts');
  assert.deepEqual(new Map(all.map((each) => [each.id, each])), new Map([mine, script('a'), script('b')].map((each) => [each.id, each])));
});

/** Puts a database that this version of the app can not open in the place of its own. */
async function breakDatabase({ page }) {
  await page.evaluate(async () => {
    const done = (request) => new Promise((resolve) => (request.onsuccess = resolve));
    await done(indexedDB.deleteDatabase('reverb'));
    const request = indexedDB.open('reverb', 99);
    await done(request);
    request.result.close();
  });
}
const mendDatabase = (page) =>
  page.evaluate(() => new Promise((resolve) => (indexedDB.deleteDatabase('reverb').onsuccess = () => resolve())));

test('a database that will not open offers to try again', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  await breakDatabase(app);
  await page.reload();
  await waitForText(page, TEXT.loadTitle);
  await waitForText(page, TEXT.loadBody);
  assert.equal(await call(page, 'openStore'), 'error');
  // Trying again while nothing changed says the same.
  await clickText(page, 'Try again');
  await page.waitForFunction(() => !document.querySelector('main [aria-disabled=true]'), { timeout: 5000 });
  await waitForText(page, TEXT.loadTitle);
  // It can not know that a script is not here.
  await page.evaluate(async () => (await import('./js/navigation.js')).go('/script/none/screen'));
  assert.equal(await heading(page), TEXT.loadTitle);
  // New works, and the line tells the truth.
  await page.click('nav .item[href="#/new"]');
  assert.equal(await heading(page), 'New script');
  assert.match(await line(page), new RegExp(`${TEXT.loadTitle}.*${TEXT.loadBody}`));
  const { code, script } = await call(page, 'createScript', { title: 'For now', text: 'Hello' });
  assert.equal(code, 'notSaved');
  await waitForText(page, TEXT.notSaved);
  await page.evaluate(async (id) => (await import('./js/navigation.js')).go(`/script/${id}/screen`), script.id);
  assert.equal(await heading(page), 'For now');
  // Once it opens, what was written meanwhile is stored.
  await mendDatabase(page);
  await clickText(page, 'Try again');
  await waitForLineToGo(page);
  assert.equal(await call(page, 'openStore'), 'ready');
  assert.equal(await heading(page), 'For now');
  assert.deepEqual(await stored(page, script.id, 'title', 'text'), ['For now', 'Hello']);
});

test('trying again brings the page with the scripts', async (t) => {
  const app = await startApp(t, { path: '#/library' });
  await breakDatabase(app);
  const { page } = app;
  await page.reload();
  await waitForText(page, TEXT.loadTitle);
  await mendDatabase(page);
  await page.focus('main button.primary');
  await page.keyboard.press('Enter');
  await page.waitForFunction((text) => !document.querySelector('main').textContent.includes(text), { timeout: 5000 }, TEXT.loadTitle);
  assert.equal(await heading(page), 'Library');
  assert.equal(await page.evaluate(() => document.activeElement.tagName), 'H1');
});

test('while loading there is nothing for 300 ms, then grey blocks; a database that never answers is an error', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  await reopenWith(
    app,
    () => {
      IDBFactory.prototype.open = () => ({}); // never answers
    },
    '#/library',
  );
  const blocks = () =>
    page.evaluate(() => {
      const [animation] = document.querySelector('.blocks').getAnimations();
      return { busy: document.querySelector('.page').ariaBusy, delay: animation?.effect.getTiming().delay };
    });
  assert.deepEqual(await blocks(), { busy: 'true', delay: 300 });
  assert.equal(await heading(page), 'Library');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.blocks')).opacity === '1', { timeout: 3000 });
  await page.waitForFunction((text) => document.querySelector('main').textContent.includes(text), { timeout: 9000 }, TEXT.loadTitle);
  assert.equal(await page.$('[aria-busy=true]'), null);
});

test('erasing the data in another tab does not take what is being written', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'Mine', text: 'uno' });
  await mendDatabase(a);
  await update(b, id, { text: 'uno y dos' });
  assert.deepEqual(await stored(b, id, 'title', 'text'), ['Mine', 'uno y dos']);
});

/** Opens the app with a browser that gives these answers about keeping data, and counts the questions. */
async function openCounting(t, { granted = false, agent = null } = {}) {
  const app = await startApp(t);
  const { page } = app;
  if (agent) await page.setUserAgent({ userAgent: agent });
  await page.evaluateOnNewDocument((granted) => {
    window.asked = 0;
    StorageManager.prototype.persisted = async () => granted;
    StorageManager.prototype.persist = async () => {
      window.asked += 1;
      return false;
    };
  }, granted);
  await page.reload();
  await ready(page);
  const asked = () => page.evaluate(() => new Promise((resolve) => setTimeout(() => resolve(asked), 100)));
  return { page, asked };
}

test('asks the browser to keep the data once per visit, after a script is stored, and says nothing if it refuses', async (t) => {
  const { page, asked } = await openCounting(t);
  assert.equal(await asked(), 0);
  await create(page, { title: 'One' });
  assert.equal(await asked(), 1);
  await create(page, { title: 'Two' });
  assert.equal(await asked(), 1);
  await page.reload();
  await ready(page);
  assert.equal(await asked(), 0);
  await create(page, { title: 'Three' });
  assert.equal(await asked(), 1);
  assert.equal(await line(page), null);
  assert.equal(await page.$('.toast'), null);
});

test('it does not ask for what it already has', async (t) => {
  const { page, asked } = await openCounting(t, { granted: true });
  await create(page, { title: 'One' });
  assert.equal(await asked(), 0);
});

test('in Firefox, which shows the question to the person, it is asked only once ever', async (t) => {
  const agent = 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0';
  const { page, asked } = await openCounting(t, { agent });
  await create(page, { title: 'One' });
  assert.equal(await asked(), 1);
  await page.reload();
  await ready(page);
  await create(page, { title: 'Two' });
  assert.equal(await asked(), 0);
});

test('other data of the app is kept beside the scripts', async (t) => {
  const { page } = await startApp(t);
  assert.equal(await call(page, 'getMeta', 'backup'), null);
  await call(page, 'setMeta', 'backup', 7);
  assert.equal(await call(page, 'getMeta', 'backup'), 7);
  await page.reload();
  await ready(page);
  assert.equal(await call(page, 'getMeta', 'backup'), 7);
});

test('the language is remembered from the very first drawing, and the other tab follows it', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  await page.evaluate(() => [...document.querySelectorAll('[data-key="lang-es"]')].find((el) => el.checkVisibility()).click());
  assert.equal(await heading(page), 'Inicio');
  await reopenWith(app, () => {
    window.languages = [];
    new MutationObserver(() => {
      const text = document.querySelector('main h1')?.textContent;
      if (text) languages.push(text);
    }).observe(document, { childList: true, subtree: true });
  });
  await ready(page);
  assert.deepEqual([...new Set(await page.evaluate(() => languages))], ['Inicio']);
  const other = await openTab(app);
  await other.evaluate(() => [...document.querySelectorAll('[data-key="lang-en"]')].find((el) => el.checkVisibility()).click());
  await waitForText(page, 'Home');
});

// ---- two tabs, and writes that fail ----

const toasts = (page) => page.$$eval('#toast .message', (all) => all.map((el) => el.textContent));

/** `b` could not store its text, and then `a` stored a newer one. */
async function conflict(t, { hideB = false } = {}) {
  const tabs = await twoTabs(t, { title: 'T', text: 'base', lang: 'es', langSet: true });
  const { a, b, id } = tabs;
  await callFailing(b, 'updateScript', id, { text: 'old from b', edited: 100 });
  if (hideB) {
    await a.bringToFront();
    await b.waitForFunction(() => document.hidden, { polling: 100, timeout: 5000 });
  }
  await update(a, id, { text: 'newer from a', edited: 200 });
  return tabs;
}

test('coming back to a tab with an old change does not touch newer text: the old one is kept as a copy', async (t) => {
  const { a, b, id } = await conflict(t, { hideB: true });
  await b.bringToFront();
  await waitForLineToGo(b);
  assert.deepEqual(await contents(a), ['T (copy): old from b', 'T: newer from a']);
  assert.deepEqual(await stored(a, id, 'text', 'edited'), ['newer from a', 200]);
  const copy = (await allStored(a)).find((script) => script.id !== id);
  assert.match(copy.id, /^[0-9a-f]{32}$/);
  assert.deepEqual([copy.lang, copy.langSet, copy.edited, copy.deletedBy], ['es', true, 100, null]);
  // The tab stays on the script it was showing, with the newer text, and says what it did.
  assert.equal(await heading(b), 'T');
  assert.equal((await call(b, 'getScript', id)).text, 'newer from a');
  assert.equal((await call(b, 'getScript', copy.id)).text, 'old from b');
  await b.waitForFunction(() => document.querySelector('#toast .message'), { timeout: 5000 });
  assert.deepEqual(await toasts(b), ['Copy created']);
});

test('opening a script does not carry an old change over newer text', async (t) => {
  const { a, b, id } = await conflict(t);
  const result = await update(b, id, { opened: 5 });
  assert.deepEqual([result.id, result.text, result.opened], [id, 'newer from a', 5]);
  assert.deepEqual(await stored(a, id, 'text', 'opened'), ['newer from a', 5]);
  assert.deepEqual(await contents(a), ['T (copy): old from b', 'T: newer from a']);
});

test('a deletion that failed does not take what another tab wrote after it', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(a, 'markDeleted', [id], 'tab-a');
  await update(b, id, { text: 'written after' });
  await purge(a, 'tab-a', id);
  assert.deepEqual(await contents(b), ['T: written after']);
  assert.equal((await call(a, 'getScript', id)).text, 'written after');
  await call(a, 'retry');
  assert.deepEqual(await contents(b), ['T: written after']);
  assert.equal(await call(a, 'unsavedCode'), null);
});

test('nor does it come back later as a deletion', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(a, 'markDeleted', [id], 'tab-a');
  await update(b, id, { text: 'written after' });
  await call(a, 'retry');
  assert.deepEqual(await stored(b, id, 'text', 'deletedBy'), ['written after', null]);
  assert.deepEqual(await call(a, 'deletedScripts'), []);
});

test('who goes on typing over an old change is told which script has the text now', async (t) => {
  const { a, b, id } = await conflict(t);
  await b.evaluate(async () => {
    const { on } = await import('./js/bus.js');
    window.copies = [];
    on('copied', (detail) => copies.push(detail));
  });
  const result = await update(b, id, { text: 'old from b, and more' });
  assert.notEqual(result.id, id);
  assert.deepEqual([result.title, result.text], ['T (copy)', 'old from b, and more']);
  assert.deepEqual(await b.evaluate(() => copies), [{ from: id, to: result.id }]);
  assert.deepEqual(await contents(a), ['T (copy): old from b, and more', 'T: newer from a']);
  await update(b, result.id, { text: 'the end' });
  assert.deepEqual(await contents(a), ['T (copy): the end', 'T: newer from a']);
});

test('typing while the old change is being retried makes one copy, with the last text', async (t) => {
  const { a, b, id } = await conflict(t);
  const results = await b.evaluate(async (id) => {
    const { retry, updateScript } = await import('./js/store.js');
    const { on } = await import('./js/bus.js');
    let late;
    // The worst moment: the copy is made and nobody has heard of it yet.
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (script, ...rest) {
      if (script.text === 'old from b') late ??= updateScript(id, { text: 'typed meanwhile', title: 'T' });
      return put.call(this, script, ...rest);
    };
    on('copied', () => {});
    await retry();
    const { id: at, title, text } = await late;
    return { at, title, text };
  }, id);
  assert.notEqual(results.at, id);
  assert.deepEqual([results.title, results.text], ['T (copy)', 'typed meanwhile']);
  assert.deepEqual(await contents(a), ['T (copy): typed meanwhile', 'T: newer from a']);
  assert.equal(await call(b, 'unsavedCode'), null);
});

test('a newer write of the same tab beside a retry leaves the last text, without copies', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(b, 'updateScript', id, { text: 'one' });
  const at = await b.evaluate(async (id) => {
    const { retry, updateScript } = await import('./js/store.js');
    const retrying = retry();
    const writes = ['two', 'three'].map((text) => updateScript(id, { text }));
    await retrying;
    return (await Promise.all(writes)).map((script) => script.id);
  }, id);
  assert.deepEqual(at, [id, id]);
  assert.deepEqual(await contents(a), ['T: three']);
});

test('there is no copy when both tabs end with the same words', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(b, 'updateScript', id, { title: 'T', text: 'the same' });
  await update(a, id, { text: 'the same' });
  await call(b, 'retry');
  assert.deepEqual(await contents(a), ['T: the same']);
  assert.deepEqual(await toasts(b), []);
});

test('an old title and a newer text do not fight: both stay', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(b, 'updateScript', id, { title: 'Better', text: 'base', edited: 100 });
  await update(a, id, { text: 'newer from a', edited: 200 });
  await call(b, 'retry');
  assert.deepEqual(await contents(a), ['Better: newer from a']);
  assert.deepEqual(await stored(a, id, 'edited'), [200]);
});

test('when the writes of both tabs fail, the first to get through stays and the other is a copy', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: '', text: 'base' });
  await callFailing(a, 'updateScript', id, { text: 'from a' });
  await callFailing(b, 'updateScript', id, { text: 'from b' });
  await call(a, 'retry');
  await b.evaluate(async () => (await import('./js/settings.js')).setSetting('lang', 'es'));
  await call(b, 'retry');
  assert.deepEqual(await contents(a), [': from a', 'Sin título (copia): from b']);
  for (const page of [a, b]) {
    await call(page, 'retry');
    assert.equal(await call(page, 'unsavedCode'), null);
  }
  assert.equal((await contents(a)).length, 2);
});

test('text that could not be stored survives the script being deleted in another tab', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(b, 'updateScript', id, { text: 'only here' });
  await call(a, 'markDeleted', [id], 'tab-a');
  await purge(a, 'tab-a', id);
  assert.equal((await call(b, 'getScript', id)).text, 'only here');
  await call(b, 'retry');
  assert.deepEqual(await stored(a, id, 'title', 'text'), ['T', 'only here']);
});

test('any other old change does not bring back what another tab deleted', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(b, 'updateScript', id, { opened: 5 });
  // Deleted and undone here, and nothing of it stored: the deletion of the other tab comes later.
  await callFailing(b, 'markDeleted', [id], 'tab-b');
  await callFailing(b, 'restoreDeleted', [id]);
  await call(a, 'markDeleted', [id], 'tab-a');
  await call(b, 'retry');
  assert.deepEqual(await stored(a, id, 'deletedBy'), ['tab-a']);
  await purge(a, 'tab-a', id);
  await call(b, 'retry');
  assert.deepEqual(await contents(a), []);
  assert.equal(await call(b, 'getScript', id), null);
  assert.equal(await call(b, 'unsavedCode'), null);
});

test('Undo works after a deletion that could not be stored, and after an Undo that could not', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(a, 'markDeleted', [id], 'tab-a');
  await call(a, 'restoreDeleted', [id]);
  assert.deepEqual(await stored(b, id, 'text', 'deletedBy'), ['base', null]);
  assert.equal(await call(a, 'unsavedCode'), null);
  // Now the deletion is stored and the Undo is not, and another tab clears what looks abandoned.
  await call(a, 'markDeleted', [id], 'tab-a');
  await callFailing(a, 'restoreDeleted', [id]);
  await purge(b, 'tab-a', id);
  assert.deepEqual(await contents(b), []);
  await call(a, 'retry');
  assert.deepEqual(await stored(b, id, 'text', 'deletedBy'), ['base', null]);
});

test('a deletion that failed is finished if nobody wrote meanwhile', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await callFailing(a, 'markDeleted', [id], 'tab-a');
  await purge(a, 'tab-a', id);
  assert.deepEqual(await contents(b), []);
  assert.equal(await call(a, 'unsavedCode'), null);
});

test('deleting a script with an old change makes no copy, unless the deletion is undone', async (t) => {
  const { a, b, id } = await conflict(t);
  await call(b, 'markDeleted', [id], 'tab-b');
  assert.deepEqual(await contents(a), ['T: newer from a']);
  assert.deepEqual(await stored(a, id, 'deletedBy'), ['tab-b']);
  assert.equal(await call(b, 'unsavedCode'), null);
  await call(b, 'restoreDeleted', [id]);
  assert.deepEqual(await contents(a), ['T (copy): old from b', 'T: newer from a']);
  assert.deepEqual(await stored(a, id, 'deletedBy'), [null]);
});

test('a copy that does not fit is tried again, and made once', async (t) => {
  const { a, b, id } = await conflict(t);
  await failWrites(b, true);
  await call(b, 'retry');
  assert.equal(await call(b, 'unsavedCode'), 'notSaved');
  assert.equal((await call(b, 'getScript', id)).text, 'old from b');
  await failWrites(b, false);
  await call(b, 'retry');
  await call(b, 'retry');
  assert.deepEqual(await contents(a), ['T (copy): old from b', 'T: newer from a']);
});

test('a deletion that ends after another tab wrote again leaves only the text of that tab', async (t) => {
  const { a, b, id } = await conflict(t);
  await call(b, 'markDeleted', [id], 'tab-b');
  await update(a, id, { text: 'and even newer' });
  await purge(b, 'tab-b', id);
  assert.deepEqual(await contents(a), ['T: and even newer']);
  assert.equal((await call(b, 'getScript', id)).text, 'and even newer');
  await update(b, id, { opened: 5 });
  assert.deepEqual(await contents(a), ['T: and even newer']);
});

test('a script that was just restored from a backup is changed like any other, also after a failure', async (t) => {
  const { page } = await startApp(t);
  const { id: _, ...fields } = await call(page, 'createScript', { title: 'T', text: 'base' });
  await call(page, 'addScripts', [{ ...fields, id: 'added', title: 'Added' }]);
  await callFailing(page, 'updateScript', 'added', { text: 'better' });
  await call(page, 'retry');
  assert.deepEqual(await contents(page), ['Added: better', 'T: base']);
});

// ---- a database in trouble ----

/** While `window.diskFull`, opening the database fails for lack of space. */
function refuseToOpen() {
  const { open } = IDBFactory.prototype;
  window.diskFull = true;
  IDBFactory.prototype.open = function (...args) {
    if (!window.diskFull) return open.apply(this, args);
    const request = { error: new DOMException('full on purpose', 'QuotaExceededError') };
    setTimeout(() => request.onerror());
    return request;
  };
}

test('a disk that is full when the app opens is an error that trying again can solve', async (t) => {
  const app = await startApp(t, { path: '#/library' });
  const { page } = app;
  const old = await create(page, { title: 'Mine', text: 'x' });
  await reopenWith(app, refuseToOpen, '#/library');
  await waitForText(page, TEXT.loadTitle);
  await waitForText(page, TEXT.space);
  assert.equal(await call(page, 'openStore'), 'error');
  const { code, script } = await call(page, 'createScript', { title: 'New', text: 'typed' });
  assert.equal(code, 'space');
  await page.click('nav .item[href="#/new"]');
  assert.equal((await line(page)).split(TEXT.space).length, 2); // said once
  await page.evaluate(() => (window.diskFull = false));
  await clickText(page, 'Try again');
  await waitForLineToGo(page);
  assert.equal(await call(page, 'openStore'), 'ready');
  assert.deepEqual(await stored(page, script.id, 'text'), ['typed']);
  assert.equal((await call(page, 'getScript', old)).text, 'x');
});

test('trying again after a failed opening takes the drafts too, without a false alarm', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const id = await create(page, { title: 'Mine', text: 'x' });
  await leaveDrafts(page, { id, text: 'x and more', over: 'x' });
  await reopenWith(app, refuseToOpen, '#/new');
  await waitForText(page, TEXT.loadTitle);
  await page.evaluate(async () => {
    window.codes = [];
    (await import('./js/bus.js')).on('storage', (code) => codes.push(code));
    window.diskFull = false;
  });
  await clickText(page, 'Try again');
  await waitForLineToGo(page);
  assert.deepEqual(await contents(page), ['Mine: x and more']);
  assert.equal((await call(page, 'getScript', id)).text, 'x and more');
  assert.deepEqual(await page.evaluate(() => codes.filter(Boolean)), []);
});

test('a disk that is full even for the first time is an error too', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  await mendDatabase(page);
  await reopenWith(app, refuseToOpen);
  await ready(page);
  assert.equal(await call(page, 'openStore'), 'error');
});

test('a full disk after losing the connection does not last longer than it should', async (t) => {
  const { page } = await startApp(t);
  const id = await create(page, { title: 'Mine', text: 'x' });
  await mendDatabase(page); // cuts the connection
  await page.evaluate(refuseToOpen);
  assert.equal((await update(page, id, { text: 'typed' })).code, 'space');
  await page.evaluate(() => (window.diskFull = false));
  await call(page, 'retry');
  assert.equal(await call(page, 'unsavedCode'), null);
  assert.deepEqual(await stored(page, id, 'text'), ['typed']);
});

test('a screen that fails to draw does not stop saving', async (t) => {
  const app = await startApp(t);
  const { page, problems } = app;
  await page.goto('about:blank');
  await page.goto(`${app.url}js/bus.js`);
  const result = await page.evaluate(async () => {
    const { on } = await import('./bus.js');
    const store = await import('./store.js');
    on('scripts', () => {
      throw new Error('drawing failed on purpose');
    });
    const heard = [];
    on('scripts', () => heard.push(store.storeState()));
    const opened = await store.openStore();
    const { id } = await store.createScript({ title: 'After', text: 'typed' });
    await store.retry();
    return { opened, id, first: heard[0], code: store.unsavedCode() };
  });
  assert.deepEqual([result.opened, result.first, result.code], ['ready', 'ready', null]);
  assert.deepEqual(await contents(page), ['After: typed']);
  assert.ok(problems.every((problem) => /on purpose|favicon/.test(problem)), problems.join('\n'));
  assert.ok(problems.some((problem) => /on purpose/.test(problem)));
  problems.length = 0;
});

/** The long waits of the app last a tenth. */
function hurry() {
  const { setTimeout: wait } = window;
  window.setTimeout = (work, time, ...rest) => wait(work, time >= 5000 ? time / 10 : time, ...rest);
}

test('a write that never gets an answer says so, and trying again can solve it', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  await reopenWith(app, hurry);
  await ready(page);
  const id = await create(page, { text: 'one' });
  await page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype;
    window.silent = true;
    IDBDatabase.prototype.transaction = function (...args) {
      if (!window.silent) return transaction.apply(this, args);
      const store = new Proxy({}, { get: () => () => ({}) });
      return { objectStore: () => store, abort() {} };
    };
  });
  assert.equal((await update(page, id, { text: 'two' })).code, 'notSaved');
  await waitForText(page, TEXT.notSaved);
  await page.evaluate(() => (window.silent = false));
  await clickText(page, 'Try again');
  await waitForLineToGo(page);
  assert.deepEqual(await stored(page, id, 'text'), ['two']);
});

test('a browser that does not even say which databases it has is an error, not an endless wait', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  await reopenWith(app, hurry);
  await page.evaluateOnNewDocument(() => {
    IDBFactory.prototype.databases = () => new Promise(() => {});
    IDBFactory.prototype.open = () => {
      const request = { error: new DOMException('on purpose', 'UnknownError') };
      setTimeout(() => request.onerror());
      return request;
    };
  });
  await page.reload();
  await waitForText(page, TEXT.loadTitle);
  assert.equal(await call(page, 'openStore'), 'error');
});

test('words put back as they were do not go over the ones another tab wrote', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await inDatabase(a, 'patch', id, { title: 'Better', text: 'newer from a' }); // `b` has not heard
  const result = await update(b, id, { title: 'T', text: 'base', opened: 5 });
  assert.deepEqual([result.title, result.text, result.opened], ['Better', 'newer from a', 5]);
  assert.deepEqual(await contents(a), ['Better: newer from a']);
  // Going back to the old words on purpose, once the newer ones are known, is a change like any other.
  await update(b, id, { text: 'base' });
  assert.deepEqual(await contents(a), ['Better: base']);
});

test('typing something and taking it back at once leaves it as it was', async (t) => {
  const { a, b, id } = await twoTabs(t, { title: 'T', text: 'base' });
  await b.evaluate(async (id) => {
    const { updateScript } = await import('./js/store.js');
    await Promise.all(['base!', 'base'].map((text) => updateScript(id, { text })));
  }, id);
  assert.deepEqual(await contents(a), ['T: base']);
});

/** From then on, while `window.late`, what the database stores is told after the app gave up waiting. */
function tellLate() {
  const { set } = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
  Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
    set(work) {
      const late = window.late && this.mode === 'readwrite';
      set.call(this, late ? () => setTimeout(work, 3000) : work);
    },
  });
}

test('a copy that was stored without anybody hearing is not made again each time', async (t) => {
  const app = await twoTabs(t, { title: 'T', text: 'base' });
  const { a, b, id } = app;
  await reopenWith({ page: b, url: app.url }, hurry, `#/script/${id}/screen`);
  await ready(b);
  await b.evaluate(tellLate);
  await callFailing(b, 'updateScript', id, { text: 'old from b' });
  await update(a, id, { text: 'newer from a' });
  await b.evaluate(() => (window.late = true));
  for (let i = 0; i < 2; i += 1) {
    await call(b, 'retry');
    assert.equal(await call(b, 'unsavedCode'), 'notSaved');
    assert.deepEqual(await contents(a), ['T (copy): old from b', 'T: newer from a']);
  }
  await b.evaluate(() => (window.late = false));
  await call(b, 'retry');
  assert.equal(await call(b, 'unsavedCode'), null);
  assert.deepEqual(await contents(a), ['T (copy): old from b', 'T: newer from a']);
});

test('a second conflict of the same script has a copy of its own', async (t) => {
  const { a, b, id } = await conflict(t);
  await call(b, 'retry');
  await callFailing(b, 'updateScript', id, { text: 'again from b' });
  await update(a, id, { text: 'newest from a' });
  await call(b, 'retry');
  assert.deepEqual(await contents(a), ['T (copy): again from b', 'T (copy): old from b', 'T: newest from a']);
});

// The browser would do it with the published app; not here, because the test server forbids keeping pages.
test('a page that the browser had put away reads the settings again', async (t) => {
  const { page } = await startApp(t);
  await page.evaluate(() => {
    localStorage.setItem('reverb.settings', '{"lang":"es"}'); // as another tab would, without this one hearing
    dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  });
  assert.equal(await heading(page), 'Inicio');
});
