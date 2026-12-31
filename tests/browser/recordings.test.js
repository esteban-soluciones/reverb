// No recording is ever lost: after closing at any moment, with several tabs open, without space and without a
// database. The parts of these takes are words, so that joining them can be read.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveRecording } from './audio-tools.js';
import { startApp } from './harness.js';
import { call, create, failWrites, inDatabase, purge, ready, stored, update } from './store-tools.js';

const TEXT = 'Hola, esto es lo que digo';

/** Calls recordings.js in a page. A failure comes back as `{code}` instead of rejecting. */
const rec = (page, name, ...args) =>
  page.evaluate(
    async (name, args) => {
      const recordings = await import('./js/recordings.js');
      const { StoreError } = await import('./js/store.js');
      try {
        return await recordings[name](...args);
      } catch (error) {
        if (!(error instanceof StoreError)) throw error;
        return { code: error.code };
      }
    },
    name,
    args,
  );

/** The ids of the recordings of a script, once they are read. */
async function idsOf(page, script) {
  await rec(page, 'openRecordings');
  const { current, waiting } = await rec(page, 'recordingsOf', script);
  return { current: current?.id ?? null, waiting: waiting?.id ?? null };
}

const tryPart = (page, id, words, seconds) =>
  page.evaluate(
    async (id, words, seconds) => {
      const { addPart } = await import('./js/recordings.js');
      return addPart(id, new Blob([words]), { seconds, wave: [0.1, seconds / 100] }).catch(({ code }) => ({ code }));
    },
    id,
    words,
    seconds,
  );

async function addPart(...args) {
  assert.equal(await tryPart(...args), undefined);
}

/** Records a take, of 3 seconds a part, and leaves it without finishing. */
async function take(page, { script, parts = 1, seconds = 3, text = TEXT, lang = 'es' }) {
  const id = await rec(page, 'beginTake', { script, text, lang, mime: 'audio/webm;codecs=opus' });
  for (let i = 0; i < parts; i += 1) await addPart(page, id, `${i ? ' ' : ''}part${i}`, seconds * (i + 1));
  return id;
}

async function keep(page, script) {
  const id = await take(page, { script });
  assert.equal((await rec(page, 'keepTake', id)).recording, id);
  return id;
}

/** What is heard in a recording, or `{code}`. */
const heard = (page, id) =>
  page.evaluate(async (id) => {
    const { audioOf } = await import('./js/recordings.js');
    return audioOf(id).then((blob) => blob.text(), ({ code }) => ({ code }));
  }, id);

/** Adds an audio file to a script. */
const addFile = (page, script) =>
  page.evaluate(async (script) => {
    const { addRecording } = await import('./js/recordings.js');
    const file = { blob: new Blob(['sound']), mime: 'audio/wav', seconds: 1, wave: null, text: 'afuera', lang: 'es' };
    return addRecording(script, file).catch(({ code }) => ({ code }));
  }, script);

/** What the database has in one of its stores: its keys, or its rows. */
const look = (page, store, what = 'getAll') =>
  page.evaluate(
    (store, what) =>
      new Promise((resolve, reject) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          const request = db.transaction(store).objectStore(store)[what]();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
          db.close();
        };
      }),
    store,
    what,
  );
const row = async (page, id) => (await look(page, 'recordings')).find((each) => each.id === id) ?? null;

/** Waits also in a tab that is behind another one, which draws nothing. */
const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 8000, polling: 50 }, ...args);

/** Opens the app in another tab, that can be behind the others. */
async function anotherTab({ browser, url }, prepare = null) {
  const page = await browser.newPage();
  if (prepare) await page.evaluateOnNewDocument(prepare);
  await page.goto(url);
  await until(page, () => document.querySelector('main h1') && !document.querySelector('[aria-busy=true]'));
  return page;
}

/** Opens the app in another tab after closing the one that is recording. */
async function closeAndOpen(app) {
  await app.browser.newPage(); // without any tab the browser would close
  await app.page.close();
  return anotherTab(app);
}

const untilNoTakes = (page) =>
  until(
    page,
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          db.transaction('recordings').objectStore('recordings').getAll().onsuccess = ({ target: { result } }) => {
            resolve(result.every(({ state }) => state !== 'taking'));
          };
          db.close();
        };
      }),
  );

/** The scripts and what each has recorded, as this page sees them. */
async function everything(page) {
  await rec(page, 'refreshRecordings');
  await call(page, 'refresh');
  const scripts = await call(page, 'allScripts');
  return Promise.all(scripts.map(async (script) => ({ ...script, ...(await idsOf(page, script.id)) })));
}

test('scripts saved before there were recordings are still there', async (t) => {
  // A page of the same address, without the app.
  const blank = (request, response) => {
    response.setHeader('content-type', 'text/html').end('<link rel="icon" href="data:,">');
  };
  const { page, url } = await startApp(t, { routes: { 'GET /reverb/blank': blank } });
  await page.goto(`${url}blank`);
  await page.evaluate(async () => {
    const done = (request) => new Promise((resolve) => (request.onsuccess = resolve));
    await done(indexedDB.deleteDatabase('reverb'));
    const request = indexedDB.open('reverb', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('scripts', { keyPath: 'id' });
      request.result.createObjectStore('meta');
    };
    await done(request);
    const script = { id: 'old', title: 'Uno', text: 'De antes', lang: 'es', langSet: true, lastMode: null };
    const tx = request.result.transaction('scripts', 'readwrite');
    tx.objectStore('scripts').put({ ...script, created: 1, edited: 1, opened: 1, deletedBy: null });
    await new Promise((resolve) => (tx.oncomplete = resolve));
    request.result.close();
  });
  await page.goto(url);
  await ready(page);
  assert.equal((await call(page, 'getScript', 'old')).text, 'De antes');
  assert.deepEqual(await idsOf(page, 'old'), { current: null, waiting: null });
  await keep(page, 'old');
});

test('the parts come back joined, in order, after closing the browser', async (t) => {
  const { page, browser, profile, server } = await startApp(t);
  const script = await create(page, { text: TEXT, lang: 'es' });
  const id = await take(page, { script, parts: 12 });
  assert.deepEqual(await rec(page, 'keepTake', id), { script, recording: id, waiting: false });
  await browser.close();
  const { page: again } = await startApp(t, { profile, server });
  assert.deepEqual(await idsOf(again, script), { current: id, waiting: null });
  const words = Array.from({ length: 12 }, (_, i) => `part${i}`).join(' ');
  assert.equal(await heard(again, id), words);
  const { created, ...recording } = await rec(again, 'getRecording', id);
  assert.ok(Date.now() - created < 60_000);
  assert.deepEqual(recording, {
    id,
    script,
    state: 'current',
    source: 'mic',
    mime: 'audio/webm;codecs=opus',
    bytes: words.length,
    seconds: 36,
    speed: 1,
    wave: [0.1, 0.36],
    text: TEXT,
    lang: 'es',
    cut: false,
    deletedBy: null,
  });
  const type = await again.evaluate(async (id) => (await (await import('./js/recordings.js')).audioOf(id)).type, id);
  assert.equal(type, 'audio/webm;codecs=opus');
  assert.equal((await call(again, 'getScript', script)).lastMode, 'ear');
});

test('the second recording waits, and the third gets a script of its own', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { title: 'Uno', text: 'texto' });
  const first = await keep(page, script);
  const second = await take(page, { script });
  assert.deepEqual(await rec(page, 'keepTake', second), { script, recording: second, waiting: true });
  assert.deepEqual(await idsOf(page, script), { current: first, waiting: second });
  const third = await take(page, { script });
  const kept = await rec(page, 'keepTake', third);
  assert.notEqual(kept.script, script);
  assert.equal(kept.waiting, false);
  assert.deepEqual(await idsOf(page, script), { current: first, waiting: second });
  assert.deepEqual(await idsOf(page, kept.script), { current: third, waiting: null });
  assert.equal((await rec(page, 'allRecordings')).length, 3);
});

test('a take is out of sight until it is kept, but it can be heard', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await take(page, { script, parts: 2 });
  await rec(page, 'refreshRecordings');
  assert.deepEqual(await idsOf(page, script), { current: null, waiting: null });
  assert.equal(await rec(page, 'getRecording', id), null);
  assert.deepEqual(await rec(page, 'allRecordings'), []);
  assert.equal(await heard(page, id), 'part0 part1');
});

test('a take without a script gets one, with the date and what was said', async (t) => {
  const { page } = await startApp(t);
  const id = await take(page, { script: null, text: '' });
  const { script } = await rec(page, 'keepTake', id);
  const made = await call(page, 'getScript', script);
  const day = await page.evaluate(() => new Date().toLocaleDateString('en', { day: 'numeric', month: 'short' }));
  assert.deepEqual([made.title, made.text, made.lang, made.lastMode], [`Recording, ${day}`, '', 'es', 'ear']);
  assert.deepEqual(await stored(page, script, 'title', 'lastMode'), [`Recording, ${day}`, 'ear']);
});

test('a take of a script that is not stored yet stays in that script', async (t) => {
  const { page } = await startApp(t);
  const script = await page.evaluate(async () => (await import('./js/store.js')).startScript({ title: 'Nuevo' }).id);
  const id = await take(page, { script });
  assert.equal((await rec(page, 'keepTake', id)).script, script);
  assert.deepEqual(await stored(page, script, 'title', 'lastMode'), ['Nuevo', 'ear']);
});

test('a take whose tab closed is recovered once, and says so', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { text: TEXT });
  const id = await take(app.page, { script, parts: 2 });
  const [a, b] = [await app.browser.newPage(), await app.browser.newPage()];
  await app.page.close();
  await Promise.all([a.goto(app.url), b.goto(app.url)]);
  for (const page of [a, b]) {
    await until(
      page,
      async (id) => (await import('./js/recordings.js')).getRecording(id)?.cut === true,
      id,
    );
    assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
    assert.equal((await everything(page)).length, 1);
    assert.equal(await heard(page, id), 'part0 part1');
  }
  assert.equal((await look(a, 'recordings')).length, 1);
  await rec(a, 'markSeen', id);
  assert.equal((await row(a, id)).cut, false);
});

test('a take is recovered after loading the page again', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await take(page, { script });
  await page.reload();
  await until(page, async (id) => (await import('./js/recordings.js')).getRecording(id)?.cut === true, id);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
});

test('a take that another tab is recording is left alone, and recovered when that tab closes', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { text: TEXT });
  const id = await take(app.page, { script });
  const other = await anotherTab(app);
  await rec(other, 'recoverTakes');
  assert.equal((await row(other, id)).state, 'taking');
  await addPart(app.page, id, ' part1', 6);
  assert.equal(await heard(other, id), 'part0 part1');
  await app.page.close();
  await until(other, async (id) => (await import('./js/recordings.js')).getRecording(id)?.cut === true, id);
});

test('the other tab knows of a recording as soon as it is kept', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { text: TEXT });
  const other = await anotherTab(app);
  await other.bringToFront();
  const id = await keep(app.page, script);
  await until(other, async (id) => (await import('./js/recordings.js')).getRecording(id) !== null, id);
});

test('a take that ends while another tab looks for abandoned ones is not touched', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const script = await create(page, { text: TEXT });
  const [ended, thrown] = [await take(page, { script, parts: 0 }), await take(page, { script })];
  const other = await anotherTab(app);
  // The other tab has just read that one has nothing and that the second goes on. Then this one finishes both.
  await other.exposeFunction('finishThem', async () => {
    await addPart(page, ended, 'part0', 2.5);
    await rec(page, 'keepTake', ended);
    await rec(page, 'changeRecordings', [{ id: thrown, patch: { deletedBy: 'tab' } }]);
  });
  await other.evaluate(() => {
    const { query } = LockManager.prototype;
    LockManager.prototype.query = async function () {
      LockManager.prototype.query = query;
      await window.finishThem();
      return query.call(this);
    };
  });
  await rec(other, 'recoverTakes');
  const { state, cut } = await row(page, ended);
  assert.deepEqual([state, cut], ['current', false]);
  assert.equal(await heard(page, ended), 'part0');
  assert.deepEqual(await rec(other, 'deletedRecordings'), [{ id: thrown, deletedBy: 'tab' }]);
});

test('a take whose script is gone gets a new one with the same text', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { title: 'Uno', text: TEXT, lang: 'es' });
  const id = await take(app.page, { script });
  // Another tab deletes it, and its Undo ends, while this one records.
  const other = await anotherTab(app);
  await call(other, 'markDeleted', [script], 'tab');
  await purge(other, 'tab', script);
  assert.equal(await inDatabase(other, 'count'), 0);
  const kept = await rec(app.page, 'keepTake', id);
  assert.notEqual(kept.script, script);
  const made = await call(app.page, 'getScript', kept.script);
  assert.deepEqual([made.text, made.lang, made.lastMode], [TEXT, 'es', 'ear']);
  assert.match(made.title, /^Recording, /);
  assert.equal(await heard(app.page, id), 'part0');
});

test('a script that can still be undone in another tab does not take the recording with it', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await take(page, { script });
  await call(page, 'markDeleted', [script], 'tab');
  const kept = await rec(page, 'keepTake', id);
  assert.notEqual(kept.script, script);
  await purge(page, 'tab', script);
  assert.deepEqual(await idsOf(page, kept.script), { current: id, waiting: null });
  assert.equal(await heard(page, id), 'part0');
});

test('a take recovered when another one waits gets its own script', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { text: 'otro' });
  const current = await keep(app.page, script);
  const waiting = await keep(app.page, script);
  const id = await take(app.page, { script });
  const page = await closeAndOpen(app);
  await untilNoTakes(page);
  const all = await everything(page);
  assert.equal(all.length, 2);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  const made = all.find((each) => each.id !== script);
  assert.deepEqual([made.current, made.text], [id, TEXT]);
});

test('a take of less than a second is not recovered', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { text: TEXT });
  await take(app.page, { script, parts: 0 });
  await take(app.page, { script, seconds: 0.9 });
  const page = await closeAndOpen(app);
  await untilNoTakes(page);
  assert.deepEqual(await look(page, 'recordings'), []);
  assert.deepEqual(await look(page, 'audio', 'getAllKeys'), []);
  assert.deepEqual(await idsOf(page, script), { current: null, waiting: null });
});

test('a take that was thrown away is not recovered, and Undo keeps it', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { text: TEXT });
  const id = await take(app.page, { script });
  // As undo.js does: while its tab holds this lock, no other one finishes it.
  await app.page.evaluate(() => void navigator.locks.request('reverb-undo-tab', () => new Promise(() => {})));
  await rec(app.page, 'changeRecordings', [{ id, patch: { deletedBy: 'tab' } }]);
  const other = await anotherTab(app);
  await rec(other, 'recoverTakes');
  assert.deepEqual(await rec(other, 'deletedRecordings'), [{ id, deletedBy: 'tab' }]);
  assert.deepEqual(await idsOf(other, script), { current: null, waiting: null });
  assert.deepEqual(await rec(app.page, 'keepTake', id), { script, recording: id, waiting: false });
  assert.deepEqual(await rec(app.page, 'deletedRecordings'), []);
  assert.deepEqual(await idsOf(app.page, script), { current: id, waiting: null });
});

for (const hasLocks of [true, false]) {
  test(`a take that this tab lets go of gets its place at once, ${hasLocks ? 'with' : 'without'} locks`, async (t) => {
    const { page } = await startApp(t);
    if (!hasLocks) {
      await page.evaluateOnNewDocument(() => Object.defineProperty(Navigator.prototype, 'locks', { value: undefined }));
      await page.reload();
      await ready(page);
    }
    const script = await create(page, { text: TEXT });
    const id = await take(page, { script });
    await rec(page, 'leaveTake', id);
    assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
    assert.equal((await row(page, id)).cut, true);
    const short = await take(page, { script, seconds: 0.5 });
    await rec(page, 'leaveTake', short);
    assert.ok(!(await row(page, short)), 'there is almost nothing in it');
  });
}

test('without locks, a take is abandoned after a minute without new parts', async (t) => {
  const withoutLocks = () => Object.defineProperty(Navigator.prototype, 'locks', { value: undefined });
  const app = await startApp(t);
  const { page } = app;
  await page.evaluateOnNewDocument(withoutLocks);
  await page.reload();
  await ready(page);
  const script = await create(page, { text: TEXT });
  const id = await take(page, { script });
  const other = await anotherTab(app, withoutLocks);
  await rec(other, 'recoverTakes');
  assert.equal((await row(other, id)).state, 'taking');
  await other.evaluate(() => {
    const { now } = Date;
    Date.now = () => now() + 61_000;
  });
  await rec(other, 'recoverTakes');
  const { state, cut } = await row(other, id);
  assert.deepEqual([state, cut], ['current', true]);
  // If it was not abandoned after all, what comes next is not lost either.
  await addPart(page, id, ' part1', 6);
  assert.deepEqual(await rec(page, 'keepTake', id), { script, recording: id, waiting: false });
  assert.equal(await heard(page, id), 'part0 part1');
  assert.equal((await rec(page, 'getRecording', id)).seconds, 6);
});

for (const [name, query] of [
  ['the browser does not say which locks there are', async () => Promise.reject(new Error('no on purpose'))],
  ['the browser never answers which locks there are', () => new Promise(() => {})],
]) {
  test(`when ${name}, a take that is paused in another tab is left alone`, async (t) => {
    const app = await startApp(t);
    const script = await create(app.page, { text: TEXT });
    const id = await take(app.page, { script });
    const other = await anotherTab(app);
    await other.evaluate((query) => {
      const { now } = Date;
      Date.now = () => now() + 61_000;
      window.query = LockManager.prototype.query;
      LockManager.prototype.query = new Function(`return (${query})()`);
    }, String(query));
    await rec(other, 'recoverTakes');
    assert.equal((await row(other, id)).state, 'taking');

    // It is finished once somebody can tell that its tab is not there.
    await app.page.close();
    await other.evaluate(() => (LockManager.prototype.query = window.query));
    await rec(other, 'recoverTakes');
    // The browser may take a moment to let go of the lock of a tab that closed: the app waits for it.
    await until(other, async (id) => (await import('./js/recordings.js')).getRecording(id)?.state === 'current', id);
    const { state, cut } = await row(other, id);
    assert.deepEqual([state, cut], ['current', true]);
  });
}

test('deleting a script for good deletes its audio, and only its own', async (t) => {
  const { page } = await startApp(t);
  const [script, spared] = [await create(page, { text: 'uno' }), await create(page, { text: 'dos' })];
  await keep(page, script);
  await keep(page, script);
  const mine = await keep(page, spared);
  const going = await take(page, { script, parts: 2 }); // someone is still recording it
  await call(page, 'markDeleted', [script], 'tab');
  assert.equal((await look(page, 'audio', 'getAllKeys')).length, 5);
  await purge(page, 'tab', script);
  const keys = await look(page, 'audio', 'getAllKeys');
  assert.deepEqual(new Set(keys.map(([id]) => id)), new Set([mine, going]));
  assert.equal(keys.length, 3);
  assert.deepEqual((await look(page, 'recordings')).map(({ id }) => id).sort(), [mine, going].sort());
  assert.deepEqual((await rec(page, 'allRecordings')).map(({ id }) => id), [mine]);
});

test('a new script that ends up empty stays if another tab gave it a recording', async (t) => {
  const app = await startApp(t, { path: '#/new/write' });
  const { page } = app;
  await page.type('#f-text', 'Hola');
  await until(page, async () => (await import('./js/store.js')).allScripts()[0]?.text === 'Hola');
  const [{ id: script }] = await call(page, 'allScripts');
  const other = await anotherTab(app);
  await until(other, async (id) => (await import('./js/store.js')).getScript(id) !== null, script);
  const id = await saveRecording(other, script, { seconds: 2 });
  await page.bringToFront();
  await page.evaluate(() => {
    window.said = [];
    const look = () => window.said.push(document.body.textContent);
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
  });
  await page.$eval('#f-text', (el) => el.select());
  await page.keyboard.press('Backspace');
  await page.evaluate(async () => (await import('./js/navigation.js')).go('/library'));
  // Emptied and without the mark: the deletion began and was taken back.
  await until(page, isEmptyAndHere, script);
  await until(page, async (id) => (await import('./js/store.js')).getScript(id)?.text === '', script);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
  assert.match(await heard(page, id), /^RIFF/);
  assert.equal(await page.evaluate(() => said.some((text) => text.includes('Empty script not saved'))), false);
});

test('leaving a new script empty does not bring it back if another tab deleted it', async (t) => {
  const app = await startApp(t, { path: '#/new/write' });
  const { page } = app;
  await page.type('#f-text', 'Hola');
  await until(page, async () => (await import('./js/store.js')).allScripts()[0]?.text === 'Hola');
  const [{ id: script }] = await call(page, 'allScripts');
  await page.$eval('#f-text', (el) => el.select());
  await page.keyboard.press('Backspace');
  await until(page, isEmptyAndHere, script);
  const other = await anotherTab(app);
  const id = await saveRecording(other, script, { seconds: 2 });
  await waitForLocks(other);
  await deleteScript(other, script);
  const [mark] = await stored(other, script, 'deletedBy');
  await page.bringToFront();
  await until(page, async (id) => (await import('./js/store.js')).getScript(id) === null, script);
  await page.evaluate(async () => (await import('./js/navigation.js')).go('/library'));
  await until(page, () => document.querySelector('main h1')?.textContent === 'Library');
  await create(page, { text: 'otro' }); // by then, whatever leaving wrote is stored
  assert.deepEqual(await stored(page, script, 'deletedBy'), [mark]);
  await undo(other);
  await allOver(other);
  assert.deepEqual(await idsOf(other, script), { current: id, waiting: null });
});

/** In the page: whether the database has this script, without text and not deleted. */
const isEmptyAndHere = (id) =>
  new Promise((resolve) => {
    indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
      db.transaction('scripts').objectStore('scripts').get(id).onsuccess = ({ target: { result } }) =>
        resolve(result?.text === '' && result.deletedBy === null);
      db.close();
    };
  });

test('an empty script that a closed tab left on its way out stays if it has a recording', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const [recorded, going, empty] = [await create(page, {}), await create(page, {}), await create(page, {})];
  const id = await keep(page, recorded);
  const other = await anotherTab(app);
  const being = await take(other, { script: going });
  await call(page, 'markDeleted', [recorded, going, empty], 'empty');
  const next = await closeAndOpen(app);
  await until(next, async () => (await import('./js/store.js')).deletedScripts().length === 0);
  assert.deepEqual((await call(next, 'allScripts')).map((each) => each.id), [recorded]);
  assert.deepEqual(await look(next, 'scripts', 'getAllKeys'), [recorded]);
  assert.deepEqual(await idsOf(next, recorded), { current: id, waiting: null });
  // A take that goes on does not need its script.
  assert.notEqual((await rec(other, 'keepTake', being)).script, going);
});

test('without space the take keeps what it had', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await take(page, { script, parts: 2 });
  await failWrites(page, 'space');
  assert.deepEqual(await tryPart(page, id, ' part2', 9), { code: 'space' });
  assert.equal(await heard(page, id), 'part0 part1');
  assert.deepEqual(await rec(page, 'keepTake', id), { code: 'space' });
  assert.deepEqual(await idsOf(page, script), { current: null, waiting: null });
  await failWrites(page, false);
  assert.equal((await row(page, id)).seconds, 6);
  // It is still this one's to finish.
  assert.deepEqual(await rec(page, 'keepTake', id), { script, recording: id, waiting: false });
  assert.equal(await heard(page, id), 'part0 part1');
});

test('a failed change leaves everything as it was', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const [first, second] = [await keep(page, script), await keep(page, script)];
  const swap = [
    { id: first, patch: { deletedBy: 'tab' } },
    { id: second, patch: { state: 'current' } },
  ];
  await failWrites(page, true);
  assert.deepEqual(await rec(page, 'changeRecordings', swap), { code: 'notSaved' });
  assert.deepEqual(await addFile(page, script), { code: 'notSaved' });
  assert.deepEqual(await idsOf(page, script), { current: first, waiting: second });
  await failWrites(page, false);
  // One that is not there any more spoils the whole change: the other could be left without its pair.
  assert.deepEqual(await rec(page, 'changeRecordings', [swap[0], { id: 'gone', patch: { state: 'current' } }]), {
    code: 'notSaved',
  });
  assert.deepEqual(await idsOf(page, script), { current: first, waiting: second });
  await rec(page, 'changeRecordings', swap);
  assert.deepEqual(await idsOf(page, script), { current: second, waiting: null });
  await page.reload();
  await ready(page);
  assert.deepEqual(await idsOf(page, script), { current: second, waiting: null });
});

test('a recording that is not stored, or goes to another script, leaves its script as it was', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT, lastMode: 'screen' });
  const modes = async () => [(await call(page, 'getScript', script)).lastMode, ...(await stored(page, script, 'lastMode'))];
  const id = await take(page, { script });
  await failWrites(page, 'space');
  assert.deepEqual(await addFile(page, script), { code: 'space' });
  assert.deepEqual(await rec(page, 'keepTake', id), { code: 'space' });
  assert.deepEqual(await modes(), ['screen', 'screen']);
  await failWrites(page, false);
  await rec(page, 'keepTake', id);
  assert.deepEqual(await modes(), ['ear', 'ear']);
  await keep(page, script);
  await update(page, script, { lastMode: 'screen' });
  assert.notEqual((await addFile(page, script)).script, script);
  assert.deepEqual(await modes(), ['screen', 'screen']);
});

test('this tab knows the new script of a recording even if it can not read again', async (t) => {
  const { page } = await startApp(t);
  const id = await take(page, { script: null });
  await page.evaluate(() => {
    IDBObjectStore.prototype.getAll = () => {
      throw new DOMException('no', 'DataError');
    };
  });
  const { script } = await rec(page, 'keepTake', id);
  assert.equal((await call(page, 'getScript', script)).text, TEXT);
});

test('a recording goes for good only with the mark it was deleted with', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await rec(page, 'changeRecordings', [{ id, patch: { deletedBy: 'mine' } }]);
  assert.equal(await rec(page, 'getRecording', id), null);
  await rec(page, 'purgeRecordings', [{ id, deletedBy: 'other' }]);
  assert.deepEqual(await rec(page, 'deletedRecordings'), [{ id, deletedBy: 'mine' }]);
  assert.equal(await heard(page, id), 'part0');
  await cutConnection(page, { times: 2 });
  assert.deepEqual(await rec(page, 'purgeRecordings', [{ id, deletedBy: 'mine' }]), { code: 'notSaved' });
  assert.deepEqual(await rec(page, 'deletedRecordings'), [{ id, deletedBy: 'mine' }]);
  await rec(page, 'purgeRecordings', [{ id, deletedBy: 'mine' }]);
  assert.deepEqual(await rec(page, 'deletedRecordings'), []);
  assert.deepEqual(await look(page, 'recordings'), []);
  assert.deepEqual(await look(page, 'audio', 'getAllKeys'), []);
  assert.deepEqual(await heard(page, id), { code: 'notSaved' });
});

test('a speed that could not be stored is stored with the next change', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await rec(page, 'setSpeed', id, 1.2);
  assert.equal((await row(page, id)).speed, 1.2);
  await failWrites(page, true);
  assert.equal(await rec(page, 'setSpeed', id, 0.8), undefined);
  await failWrites(page, false);
  assert.equal((await row(page, id)).speed, 1.2);
  await rec(page, 'refreshRecordings');
  assert.equal((await rec(page, 'getRecording', id)).speed, 0.8);
  await rec(page, 'markSeen', id);
  assert.equal((await rec(page, 'getRecording', id)).speed, 0.8);
  await until(
    page,
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          db.transaction('recordings').objectStore('recordings').getAll().onsuccess = ({ target }) =>
            resolve(target.result[0].speed === 0.8);
          db.close();
        };
      }),
  );
});

test('a tab does not read again for what it did itself', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  const nextMessage = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const [from, to] = [new BroadcastChannel('reverb'), new BroadcastChannel('reverb')];
          to.onmessage = () => setTimeout(() => resolve([from, to].forEach((each) => each.close())), 100);
          from.postMessage('changed');
        }),
    );
  await nextMessage(); // whatever was on its way has arrived too
  await page.evaluate(() => {
    window.reads = [];
    const { getAll } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.getAll = function (...args) {
      window.reads.push(this.name);
      return getAll.apply(this, args);
    };
  });
  for (const text of ['uno', 'dos', 'tres']) await update(page, script, { text });
  await rec(page, 'markSeen', id);
  await nextMessage();
  // Only for that last message, which was from another channel.
  assert.deepEqual(await page.evaluate(() => reads.sort()), ['meta', 'recordings', 'scripts']);
});

/**
 * The next `times` transactions that write audio fail as when a phone cuts the connection, before they begin or, with
 * `isDone`, when they had already ended. `attempts` counts them from then on.
 */
const cutConnection = (page, { times, isDone = false }) =>
  page.evaluate(
    (times, isDone) => {
      const isFirst = !('cuts' in window);
      Object.assign(window, { attempts: 0, cuts: { times, isDone } });
      if (!isFirst) return;
      const { transaction } = IDBDatabase.prototype;
      IDBDatabase.prototype.transaction = function (stores, mode, options) {
        const begin = () => transaction.call(this, stores, mode, options);
        if (mode !== 'readwrite' || !stores.includes('audio')) return begin();
        window.attempts += 1;
        if (window.attempts > window.cuts.times) return begin();
        if (!window.cuts.isDone) throw new DOMException('The connection is closing', 'InvalidStateError');
        const tx = begin();
        Object.defineProperty(tx, 'error', { value: new DOMException('Connection lost', 'UnknownError') });
        Object.defineProperty(tx, 'oncomplete', { set: () => {} });
        tx.addEventListener('complete', () => tx.onabort());
        return tx;
      };
    },
    times,
    isDone,
  );

test('a connection that the phone cut does not end a take, nor repeats a part', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await take(page, { script });
  await cutConnection(page, { times: 1 });
  await addPart(page, id, ' part1', 6);
  assert.equal(await page.evaluate(() => attempts), 2);
  await cutConnection(page, { times: 1, isDone: true });
  await addPart(page, id, ' part2', 9);
  assert.equal(await page.evaluate(() => attempts), 2);
  assert.equal(await heard(page, id), 'part0 part1 part2');
  const { bytes, seconds } = await row(page, id);
  assert.deepEqual([bytes, seconds], ['part0 part1 part2'.length, 9]);
  // Once, and no more.
  await cutConnection(page, { times: 5 });
  assert.deepEqual(await tryPart(page, id, ' part3', 12), { code: 'notSaved' });
  assert.equal(await page.evaluate(() => attempts), 2);
});

test('two parts on their way when the connection is cut are both stored, with the last length', async (t) => {
  const { page } = await startApp(t);
  const id = await take(page, { script: null });
  await cutConnection(page, { times: 1 });
  await page.evaluate(async (id) => {
    const { addPart } = await import('./js/recordings.js');
    await Promise.all([
      addPart(id, new Blob([' part1']), { seconds: 6, wave: [0.1, 0.06] }),
      addPart(id, new Blob([' part2']), { seconds: 9, wave: [0.1, 0.09] }),
    ]);
  }, id);
  assert.equal(await page.evaluate(() => attempts), 3);
  assert.equal(await heard(page, id), 'part0 part1 part2');
  const { bytes, seconds, wave } = await row(page, id);
  assert.deepEqual([bytes, seconds, wave], ['part0 part1 part2'.length, 9, [0.1, 0.09]]);
});

test('a connection that was cut when a take had just been kept does not make a second script', async (t) => {
  const { page } = await startApp(t);
  const id = await take(page, { script: null });
  await cutConnection(page, { times: 1, isDone: true });
  const { script } = await rec(page, 'keepTake', id);
  assert.equal(await page.evaluate(() => attempts), 2);
  assert.deepEqual((await call(page, 'allScripts')).map((each) => each.id), [script]);
  assert.equal(await inDatabase(page, 'count'), 1);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
});

test('lack of space is not tried again', async (t) => {
  const { page } = await startApp(t);
  const id = await take(page, { script: null });
  await cutConnection(page, { times: 0 });
  await failWrites(page, 'space');
  assert.deepEqual(await tryPart(page, id, ' part1', 6), { code: 'space' });
  assert.equal(await page.evaluate(() => attempts), 1);
});

test('an audio file becomes the recording, or waits if there is one', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT, lang: 'es' });
  const current = await saveRecording(page, script, { seconds: 2, source: 'file' });
  const waiting = await saveRecording(page, script, { seconds: 1, state: 'waiting' });
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  const { created, ...recording } = await rec(page, 'getRecording', current);
  assert.deepEqual(recording, {
    id: current,
    script,
    state: 'current',
    source: 'file',
    mime: 'audio/wav',
    bytes: 44 + 2 * 8000 * 2,
    seconds: 2,
    speed: 1,
    wave: [0.5],
    text: TEXT,
    lang: 'es',
    cut: false,
    deletedBy: null,
  });
  assert.match(await heard(page, current), /^RIFF/);
});

test('other things can be stored with the scripts, all or nothing', async (t) => {
  const { page } = await startApp(t);
  const mine = await call(page, 'createScript', { title: 'Mine' });
  const add = (id, audio) =>
    page.evaluate(
      async (script, audio) => {
        const { addScripts } = await import('./js/store.js');
        const alsoWrite = (tx) => tx.objectStore('audio').add(new Blob(['sound']), audio);
        return addScripts([script], { stores: ['audio'], alsoWrite }).then(() => 'saved', ({ code }) => code);
      },
      { ...mine, id },
      audio,
    );
  assert.equal(await add('a', ['one', 0]), 'saved');
  assert.equal(await add('b', ['one', 0]), 'notSaved');
  assert.deepEqual((await look(page, 'scripts', 'getAllKeys')).sort(), ['a', mine.id].sort());
  assert.deepEqual(await look(page, 'audio', 'getAllKeys'), [['one', 0]]);
});

/** The app in a browser that keeps nothing. */
async function startWithoutDatabase(t) {
  const { page } = await startApp(t);
  await page.evaluateOnNewDocument(() => {
    const refuse = () => {
      throw new DOMException('refused on purpose', 'SecurityError');
    };
    Object.defineProperty(window, 'indexedDB', { value: { open: refuse, databases: refuse } });
  });
  await page.reload();
  await ready(page);
  return page;
}

test('without a database it works until the app is closed', async (t) => {
  const page = await startWithoutDatabase(t);
  assert.equal(await call(page, 'openStore'), 'memory');
  const script = await create(page, { text: TEXT });
  const first = await take(page, { script, parts: 2 });
  assert.equal(await heard(page, first), 'part0 part1');
  assert.deepEqual(await rec(page, 'keepTake', first), { script, recording: first, waiting: false });
  const second = await keep(page, script);
  assert.deepEqual(await idsOf(page, script), { current: first, waiting: second });
  assert.equal((await call(page, 'getScript', script)).lastMode, 'ear');
  const third = await addFile(page, script);
  assert.equal((await call(page, 'getScript', third.script)).text, 'afuera');
  assert.equal(await heard(page, third.id), 'sound');
  await rec(page, 'setSpeed', first, 1.5);
  assert.equal((await rec(page, 'getRecording', first)).speed, 1.5);
  await rec(page, 'changeRecordings', [{ id: second, patch: { deletedBy: 'tab' } }]);
  await rec(page, 'purgeRecordings', await rec(page, 'deletedRecordings'));
  assert.deepEqual(await heard(page, second), { code: 'notSaved' });
  assert.equal(await rec(page, 'refreshRecordings'), true);
  await call(page, 'markDeleted', [script], 'tab');
  await purge(page, 'tab', script);
  assert.deepEqual((await rec(page, 'allRecordings')).map(({ id }) => id), [third.id]);
  assert.deepEqual(await heard(page, first), { code: 'notSaved' });
});

test('without a database, two recordings that end at once do not take the same place', async (t) => {
  const page = await startWithoutDatabase(t);
  const script = await create(page, { text: TEXT });
  const [first, second] = await page.evaluate(async (script) => {
    const { addRecording } = await import('./js/recordings.js');
    const file = { blob: new Blob(['sound']), mime: 'audio/wav', seconds: 1, wave: null, text: '', lang: 'es' };
    const both = await Promise.all([addRecording(script, file), addRecording(script, file)]);
    return both.map(({ id }) => id);
  }, script);
  assert.deepEqual(await idsOf(page, script), { current: first, waiting: second });
});

test('the audio of a file waits its turn as what is big does, so that it has the time it takes', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { title: 'Uno', text: TEXT });
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        navigator.locks.request('reverb-big-write', () => {
          resolve();
          return new Promise((letGo) => (window.letGo = letGo));
        });
      }),
  );
  const added = addFile(page, script);
  await until(page, async () => (await navigator.locks.query()).pending.some(({ name }) => name === 'reverb-big-write'));
  assert.deepEqual(await look(page, 'recordings'), []);
  await page.evaluate(() => window.letGo());
  const { id } = await added;
  assert.equal((await idsOf(page, script)).current, id);
  assert.equal(await heard(page, id), 'sound');
});

test('the audio of a file that gets a new script gives it its name', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { title: 'Uno', text: TEXT });
  const add = (script, title) =>
    page.evaluate(
      async (script, title) => {
        const { addRecording } = await import('./js/recordings.js');
        const file = { title, blob: new Blob(['sound']), mime: 'audio/wav', seconds: 1, wave: null, text: 'palabras', lang: 'es' };
        const recording = await addRecording(script, file);
        const { title: name, text, lang, lastMode } = (await import('./js/store.js')).getScript(recording.script);
        return { ...recording, home: { name, text, lang, lastMode } };
      },
      script,
      title,
    );
  const alone = await add(null, 'Mi toma');
  assert.deepEqual(alone.home, { name: 'Mi toma', text: 'palabras', lang: 'es', lastMode: 'ear' });
  assert.equal('title' in alone, false, 'the name is of the script');
  assert.equal((await add(null, '')).home.name, await rec(page, 'autoTitle', Date.now()));
  // With both places taken too.
  assert.deepEqual([(await add(script, 'a')).state, (await add(script, 'b')).state], ['current', 'waiting']);
  const third = await add(script, 'Otra');
  assert.notEqual(third.script, script);
  assert.deepEqual([third.state, third.home.name], ['current', 'Otra']);
});

test('pages wait for the recordings, and offer to try again if they do not open', async (t) => {
  const { page } = await startApp(t, { path: '#/library', scripts: [{ title: 'Uno', text: TEXT }] });
  await page.evaluateOnNewDocument(() => {
    const { transaction } = IDBDatabase.prototype;
    window.broken = true;
    IDBDatabase.prototype.transaction = function (stores, ...rest) {
      if (window.broken && stores.length === 1 && stores[0] === 'recordings') throw new DOMException('no', 'DataError');
      return transaction.call(this, stores, ...rest);
    };
  });
  await page.reload();
  await until(page, () => document.querySelector('main [role=alert]'));
  assert.equal(await call(page, 'storeState'), 'ready');
  assert.equal(await page.evaluate(() => document.querySelector('main').textContent.includes('Uno')), false);
  // The page is drawn again while it tries, and it fails again.
  await page.evaluate(async () => {
    const { openRecordings } = await import('./js/recordings.js');
    const { redraw } = await import('./js/navigation.js');
    const trying = openRecordings();
    redraw();
    await trying;
  });
  assert.equal(await page.$('[aria-busy=true]'), null);
  await page.evaluate(() => {
    window.broken = false;
    document.querySelector('main [role=alert] button').click();
  });
  await until(page, () => document.querySelector('main').textContent.includes('Uno'));
});

test('erasing the data in another tab does not stop a recording that begins later', async (t) => {
  const app = await startApp(t);
  const other = await anotherTab(app);
  await other.evaluate(() => new Promise((resolve) => (indexedDB.deleteDatabase('reverb').onsuccess = resolve)));
  const id = await take(app.page, { script: null });
  assert.equal((await rec(app.page, 'keepTake', id)).recording, id);
  assert.equal(await heard(app.page, id), 'part0');
});

test('writing goes on in a script while it is recorded', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: 'uno' });
  const id = await take(page, { script, text: 'uno' });
  await update(page, script, { text: 'uno y dos' });
  await rec(page, 'keepTake', id);
  assert.deepEqual(await stored(page, script, 'text', 'lastMode'), ['uno y dos', 'ear']);
  assert.equal((await rec(page, 'getRecording', id)).text, 'uno');
});

// ---- Undo ----

/** For a test that needs the lock: the app does not get tired of waiting for it, however busy the computer is. */
const waitForLocks = (page) =>
  page.evaluate(() => {
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => (time === 1000 ? 0 : wait(work, time, ...rest));
  });

/** The app with its timers running ten times faster: the 10 s of Undo are 1 s. */
async function startQuick(t) {
  const app = await startApp(t);
  await app.page.evaluateOnNewDocument(() => {
    const { setTimeout: wait } = window;
    const now = performance.now.bind(performance);
    window.setTimeout = (work, time, ...rest) => wait(work, time / 10, ...rest);
    performance.now = () => now() * 10;
  });
  await app.page.reload();
  await ready(app.page);
  return app;
}

/** Calls undo.js without waiting. How it ends is noted in `ends`: 'over', or the code it failed with. */
const act = (page, name, ...args) =>
  page.evaluate(
    async (name, args) => {
      const undo = await import('./js/undo.js');
      window.ends ??= [];
      const at = window.ends.push(null) - 1;
      undo[name](...args).then(
        () => (window.ends[at] = 'over'),
        (error) => (window.ends[at] = error.code ?? error.message),
      );
    },
    name,
    args,
  );
const ends = (page) => page.evaluate(() => window.ends);
const allOver = (page) => until(page, () => window.ends.every((each) => each === 'over'));
const says = (page, text) =>
  until(page, (text) => document.querySelector('#toast .toast:not(.off) .message')?.textContent === text, text);

async function removeRecording(page, id) {
  await act(page, 'removeRecording', id);
  await until(page, async (id) => (await import('./js/recordings.js')).getRecording(id) === null, id);
  await says(page, 'Recording removed');
}
async function chooseTake(page, script, which) {
  await act(page, 'chooseTake', script, which);
  await says(page, which === 'new' ? 'Now using the new take' : 'You kept the current recording');
}
async function discardTake(page, id) {
  await act(page, 'discardTake', id);
  const isMarkedHere = async (id) =>
    (await import('./js/recordings.js')).deletedRecordings().some((each) => each.id === id);
  await until(page, isMarkedHere, id);
  await says(page, 'Recording discarded');
}
/** Waits until the database knows, too. */
async function deleteScript(page, id) {
  await act(page, 'deleteScript', id);
  await until(page, isMarked, id);
  await until(page, () => /deleted$/.test(document.querySelector('#toast .toast:not(.off) .message')?.textContent));
}

/** In the page: whether the database has the mark of a deleted script. */
const isMarked = (id) =>
  new Promise((resolve) => {
    indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
      db.transaction('scripts').objectStore('scripts').get(id).onsuccess = ({ target: { result } }) =>
        resolve(Boolean(result?.deletedBy));
      db.close();
    };
  });

/** Waits for the line under the heading to say this, or nothing. */
const warns = (page, text) =>
  until(
    page,
    (text) => {
      const line = document.querySelector('.storage-line');
      return text === null ? line.hidden : line.querySelector('p')?.textContent === text;
    },
    text,
  );
const press = (page, selector) => page.$eval(`#toast .toast:not(.off) ${selector}`, (el) => el.click());
const undo = (page) => press(page, '.btn');
const dismiss = (page) => press(page, '.icon-btn');
const undoLocks = (page) =>
  page.evaluate(async () =>
    (await navigator.locks.query()).held.map(({ name }) => name).filter((name) => name.startsWith('reverb-undo-')),
  );
const untilNoRecordings = (page) =>
  until(
    page,
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          db.transaction('recordings').objectStore('recordings').count().onsuccess = ({ target }) =>
            resolve(target.result === 0);
          db.close();
        };
      }),
  );

/** A script with a current recording and another that waits. */
async function withTwo(page) {
  const script = await create(page, { title: 'Uno', text: TEXT });
  return { script, current: await keep(page, script), waiting: await keep(page, script) };
}

test('removing a recording can be undone for 10 s, and then its audio is gone', async (t) => {
  const { page } = await startQuick(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await update(page, script, { lastMode: 'screen' });
  const before = await row(page, id);
  await removeRecording(page, id);
  assert.deepEqual(await idsOf(page, script), { current: null, waiting: null });
  assert.equal(await heard(page, id), 'part0');
  await undo(page);
  await says(page, 'Undone');
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
  assert.deepEqual(await row(page, id), before);
  assert.deepEqual(await stored(page, script, 'lastMode'), ['screen'], 'the script opens as it did');
  await removeRecording(page, id);
  await allOver(page);
  assert.deepEqual(await look(page, 'recordings'), []);
  assert.deepEqual(await look(page, 'audio', 'getAllKeys'), []);
  await until(page, async () => !(await navigator.locks.query()).held.some(({ name }) => name.startsWith('reverb-undo-')));
});

test('a recording that ended by itself, and nobody saw it yet, still says so after Undo', async (t) => {
  const { page } = await startApp(t);
  const id = await take(page, { script: await create(page, { text: TEXT }) });
  await rec(page, 'keepTake', id, { cut: true });
  await removeRecording(page, id);
  await undo(page);
  await allOver(page);
  assert.equal((await row(page, id)).cut, true);
});

test('using the new take keeps the old one until Undo is over', async (t) => {
  const { page } = await startQuick(t);
  const { script, current, waiting } = await withTwo(page);
  const before = await look(page, 'recordings');
  await chooseTake(page, script, 'new');
  assert.deepEqual(await idsOf(page, script), { current: waiting, waiting: null });
  assert.equal(await heard(page, current), 'part0');
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  assert.deepEqual(await look(page, 'recordings'), before);
  await chooseTake(page, script, 'new');
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: waiting, waiting: null });
  assert.deepEqual((await look(page, 'audio', 'getAllKeys')).map(([id]) => id), [waiting]);
});

test('keeping the current recording deletes the new one when Undo is over', async (t) => {
  const { page } = await startQuick(t);
  const { script, current, waiting } = await withTwo(page);
  const before = await look(page, 'recordings');
  await chooseTake(page, script, 'current');
  assert.deepEqual(await idsOf(page, script), { current, waiting: null });
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  assert.deepEqual(await look(page, 'recordings'), before);
  await chooseTake(page, script, 'current');
  await allOver(page);
  assert.deepEqual((await look(page, 'audio', 'getAllKeys')).map(([id]) => id), [current]);
});

test('Undo after recording again keeps both: the old one waits', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const old = await keep(page, script);
  await removeRecording(page, old);
  const fresh = await saveRecording(page, script, { seconds: 3 });
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: fresh, waiting: old });
});

for (const which of ['new', 'current']) {
  test(`Undo after choosing the ${which} one and recording again loses none of the three`, async (t) => {
    const { page } = await startApp(t);
    const { script, current, waiting } = await withTwo(page);
    await chooseTake(page, script, which);
    const fresh = await keep(page, script);
    await undo(page);
    await allOver(page);
    const [stays, back] = which === 'new' ? [waiting, current] : [current, waiting];
    assert.deepEqual(await idsOf(page, script), { current: stays, waiting: fresh });
    const { script: home, state } = await row(page, back);
    assert.notEqual(home, script);
    assert.equal(state, 'current');
    assert.equal((await call(page, 'getScript', home)).text, TEXT);
    assert.equal(await heard(page, back), 'part0');
  });
}

test('undoing a discarded take keeps it as if it had been saved', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const [first, second] = [await take(page, { script, parts: 2 }), await take(page, { script: null })];
  await discardTake(page, first);
  await discardTake(page, second);
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: first, waiting: null });
  assert.deepEqual((await rec(page, 'allRecordings')).map(({ cut }) => cut), [false, false]);
  assert.equal(await heard(page, first), 'part0 part1');
  assert.deepEqual(await stored(page, script, 'lastMode'), ['ear']);
  assert.match((await call(page, 'getScript', (await row(page, second)).script)).title, /^Recording, /);
});

test('the line says that a recording is safe only if all the ones that wait are whole', async (t) => {
  const SAFE = "Your last recording is safe, but it couldn't be added to its script yet. Keep Reverb open.";
  const PART = "Part of your last recording is saved, but it couldn't be added to its script yet. Keep Reverb open.";
  const app = await startApp(t);
  const { page } = app;
  // Without a script: one that can't be stored would draw the line again.
  const [whole, part] = [await take(page, { script: null }), await take(page, { script: null })];
  const lineIs = (page, text) =>
    until(page, (text) => document.querySelector('.storage-line:not([hidden]) p:last-of-type')?.textContent === text, text);
  await failWrites(page, true);
  await rec(page, 'leaveTake', whole);
  await lineIs(page, SAFE);
  await rec(page, 'leaveTake', part, { isPart: true });
  await lineIs(page, PART);
  // Another tab can't know if there was more.
  const other = await anotherTab(app, () => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...args) {
      const { transaction } = this;
      if (!transaction.undone) queueMicrotask(() => transaction.abort());
      transaction.undone = true;
      return put.apply(this, args);
    };
  });
  await lineIs(other, PART);
});

test('a take and an Undo that wait for the database are not tried over and over', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const [left, discarded] = [await take(page, { script }), await take(page, { script })];
  await discardTake(page, discarded);
  await failWrites(page, true);
  await undo(page);
  await rec(page, 'leaveTake', left);
  await until(page, async () => (await import('./js/recordings.js')).hasUnplaced());
  const tries = await page.evaluate(async () => {
    const { emit } = await import('./js/bus.js');
    const { refreshRecordings } = await import('./js/recordings.js');
    const { transaction } = IDBDatabase.prototype;
    let writes = 0;
    const settle = async () => {
      let before;
      do {
        before = writes;
        for (let i = 0; i < 20; i += 1) await refreshRecordings(); // each one goes after the writes that were asked for
      } while (writes !== before && writes < 100);
    };
    IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
      if (mode === 'readwrite') writes += 1;
      return transaction.call(this, stores, mode, ...rest);
    };
    await settle();
    writes = 0;
    emit('storage', null);
    await settle();
    return writes;
  });
  assert.ok(tries >= 2 && tries <= 8, `${tries} writes`);
  await failWrites(page, false);
  await update(page, script, { title: 'Stored' });
  await until(page, async () => !(await import('./js/recordings.js')).hasUnplaced());
  await until(page, async (id) => (await import('./js/recordings.js')).getRecording(id) !== null, discarded);
  const { current, waiting } = await idsOf(page, script);
  assert.deepEqual([current, waiting].sort(), [left, discarded].sort());
});

test('a discarded take is gone after 10 s', async (t) => {
  const { page } = await startQuick(t);
  const id = await take(page, { script: null });
  await discardTake(page, id);
  assert.equal((await look(page, 'recordings')).length, 1);
  await allOver(page);
  assert.deepEqual(await look(page, 'recordings'), []);
  assert.deepEqual(await look(page, 'audio', 'getAllKeys'), []);
  assert.equal(await inDatabase(page, 'count'), 0);
});

test('removing the current recording leaves the one that waited, and Undo brings each back to its place', async (t) => {
  const { page } = await startApp(t);
  const { script, current, waiting } = await withTwo(page);
  await removeRecording(page, current);
  assert.deepEqual(await idsOf(page, script), { current: waiting, waiting: null });
  await removeRecording(page, waiting);
  assert.deepEqual(await idsOf(page, script), { current: null, waiting: null });
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
});

test('there is nothing to choose with a single recording, nor to remove without any', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await act(page, 'chooseTake', script, 'new');
  await act(page, 'removeRecording', 'gone');
  await allOver(page);
  assert.equal(await page.$('#toast .toast'), null);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
});

test('two tabs that choose at the same time never delete both', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const { script, current, waiting } = await withTwo(page);
  const other = await anotherTab(app);
  await rec(other, 'openRecordings');
  // The other tab does not hear what this one does.
  await other.evaluate(() => Object.defineProperty(document, 'hidden', { value: true }));
  await chooseTake(page, script, 'new');
  assert.deepEqual(await idsOf(other, script), { current, waiting });
  await act(other, 'chooseTake', script, 'current');
  await until(other, () => window.ends[0] !== null);
  assert.deepEqual(await ends(other), ['notSaved']);
  assert.equal(await other.$('#toast .toast'), null);
  await dismiss(page);
  await allOver(page);
  const left = (await look(page, 'recordings')).map(({ id, state, deletedBy }) => [id, state, deletedBy]);
  assert.deepEqual(left, [[waiting, 'current', null]]);
});

test('a second choice right after the first deletes nothing more', async (t) => {
  const { page } = await startApp(t);
  const { script, waiting } = await withTwo(page);
  await page.evaluate(async (script) => {
    const { chooseTake } = await import('./js/undo.js');
    window.second = null;
    window.ends = [null];
    chooseTake(script, 'new').then(() => (window.ends[0] = 'over'));
    chooseTake(script, 'current').catch(({ code }) => (window.second = code));
  }, script);
  await until(page, () => window.second === 'notSaved');
  await dismiss(page);
  await allOver(page);
  assert.deepEqual((await look(page, 'recordings')).map(({ id }) => id), [waiting]);
  assert.deepEqual(await idsOf(page, script), { current: waiting, waiting: null });
});

test('a tab with a pending Undo keeps its recording when another tab opens', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await waitForLocks(page);
  await removeRecording(page, id);
  const other = await anotherTab(app);
  await other.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  assert.equal((await rec(other, 'deletedRecordings')).length, 1);
  assert.notEqual(await row(other, id), null);
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
});

test('a removal whose tab closed is finished by the next one', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { text: TEXT });
  const [removed, discarded] = [await keep(app.page, script), await take(app.page, { script })];
  await waitForLocks(app.page);
  await removeRecording(app.page, removed);
  await discardTake(app.page, discarded);
  const next = await closeAndOpen(app);
  await untilNoRecordings(next);
  assert.deepEqual(await look(next, 'audio', 'getAllKeys'), []);
  assert.deepEqual((await everything(next)).map(({ id }) => id), [script]);
});

test('a take thrown away without Undo is finished by the next tab, whatever the locks say', async (t) => {
  const app = await startApp(t);
  const script = await create(app.page, { text: TEXT });
  const [again, removed] = [await take(app.page, { script }), await keep(app.page, script)];
  // As when the recording starts over, and the tab closes before deleting it.
  await rec(app.page, 'changeRecordings', [{ id: again, patch: { deletedBy: 'empty' } }]);
  await rec(app.page, 'changeRecordings', [{ id: removed, patch: { deletedBy: 'another-tab' } }]);
  const next = await anotherTab(app, () => {
    LockManager.prototype.query = () => Promise.reject(new Error('no'));
  });
  await next.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  assert.deepEqual((await look(next, 'recordings')).map(({ id }) => id), [removed]);
  assert.deepEqual((await look(next, 'audio', 'getAllKeys')).map(([id]) => id), [removed]);
});

test('a removal is finished by the other tab that was open when its tab closes', async (t) => {
  const app = await startApp(t);
  const id = await keep(app.page, await create(app.page, { text: TEXT }));
  await waitForLocks(app.page);
  await removeRecording(app.page, id);
  const other = await anotherTab(app);
  await other.bringToFront();
  await other.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  assert.notEqual(await row(other, id), null);
  await app.page.close();
  await untilNoRecordings(other);
});

test('deleting a script and undoing it brings back its recording', async (t) => {
  const { page } = await startApp(t);
  const { script, current, waiting } = await withTwo(page);
  await deleteScript(page, script);
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  assert.equal(await heard(page, current), 'part0');
});

test('a recording and then its script: one Undo brings back both, and without it both go', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await removeRecording(page, id);
  await deleteScript(page, script);
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
  assert.equal(await inDatabase(page, 'count'), 1);
  await removeRecording(page, id);
  await deleteScript(page, script);
  await dismiss(page);
  await allOver(page);
  for (const store of ['scripts', 'recordings', 'audio']) assert.deepEqual(await look(page, store, 'getAllKeys'), []);
});

test('a recording comes back to its script also if the first try to store the script fails', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await page.reload(); // so that the script is not new in this visit
  await ready(page);
  await rec(page, 'openRecordings');
  await removeRecording(page, id);
  await deleteScript(page, script);
  // The connection was cut, as when a phone comes back: only the first one that writes finds out.
  await page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      if (mode !== 'readwrite') return transaction.call(this, stores, mode, options);
      IDBDatabase.prototype.transaction = transaction;
      throw new DOMException('The connection is closing', 'InvalidStateError');
    };
  });
  await undo(page);
  await until(page, async (id) => (await import('./js/recordings.js')).getRecording(id) !== null, id);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
  assert.equal(await inDatabase(page, 'count'), 1);
  await allOver(page);
});

test('a script that goes for good in another tab does not take a recording that can be undone', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const { script, current } = await withTwo(page);
  await waitForLocks(page);
  await chooseTake(page, script, 'new');
  const other = await anotherTab(app);
  await deleteScript(other, script);
  await dismiss(other);
  await allOver(other);
  assert.deepEqual((await look(other, 'recordings')).map(({ id }) => id), [current]);
  await undo(page);
  await allOver(page);
  const { script: home, deletedBy } = await row(page, current);
  assert.notEqual(home, script);
  assert.equal(deletedBy, null);
  assert.equal((await call(page, 'getScript', home)).text, TEXT);
  assert.equal(await heard(page, current), 'part0');
});

test('a removal that could not be stored changes nothing, and whoever asked for it is told', async (t) => {
  const { page } = await startApp(t);
  const { script, current, waiting } = await withTwo(page);
  const going = await take(page, { script });
  await failWrites(page, 'space');
  await act(page, 'removeRecording', current);
  await act(page, 'chooseTake', script, 'new');
  await act(page, 'discardTake', going);
  await until(page, () => window.ends.every(Boolean));
  assert.deepEqual(await ends(page), ['space', 'space', 'space']);
  assert.equal(await page.$('#toast .toast'), null);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  assert.deepEqual(await rec(page, 'deletedRecordings'), []);
  await failWrites(page, false);
  assert.equal((await rec(page, 'keepTake', going)).recording, going);
});

test('an Undo that could not be stored is not said to be done, and can be tried again', async (t) => {
  const { page } = await startApp(t);
  const { script, current, waiting } = await withTwo(page);
  const noSpace = 'This device is out of space. Free some up, then try again.';
  await waitForLocks(page);
  await chooseTake(page, script, 'new');
  await failWrites(page, 'space');
  await undo(page);
  await says(page, noSpace);
  assert.deepEqual(await idsOf(page, script), { current: waiting, waiting: null });
  assert.equal((await undoLocks(page)).length, 1);
  // The message goes, and the line stays for as long as it is true.
  await dismiss(page);
  await warns(page, noSpace);
  await page.click('.storage-line .btn'); // in vain
  await until(page, () => document.querySelector('.storage-line .btn').ariaDisabled === null);
  await warns(page, noSpace);
  await failWrites(page, false);
  await page.click('.storage-line .btn');
  await says(page, 'Undone');
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  await warns(page, null);
});

test('removing another recording makes room for the one that waits to come back', async (t) => {
  const { page } = await startApp(t);
  const [script, other] = [await create(page, { text: TEXT }), await create(page, { text: 'otro' })];
  const [id, big] = [await keep(page, script), await keep(page, other)];
  await removeRecording(page, id);
  await failWrites(page, 'space');
  await undo(page);
  await warns(page, 'This device is out of space. Free some up, then try again.');
  await dismiss(page);
  await failWrites(page, false);
  // There is room only when the other one is gone for good.
  await page.evaluate(() => {
    const { put, delete: erase } = IDBObjectStore.prototype;
    window.isFull = true;
    IDBObjectStore.prototype.put = function (row, ...rest) {
      const request = put.call(this, row, ...rest);
      if (window.isFull && this.name === 'recordings' && !row.deletedBy) queueMicrotask(() => this.transaction.abort());
      return request;
    };
    IDBObjectStore.prototype.delete = function (...args) {
      if (this.name === 'audio') window.isFull = false;
      return erase.apply(this, args);
    };
  });
  await act(page, 'removeRecording', big);
  await says(page, 'Recording removed');
  assert.deepEqual(await idsOf(page, script), { current: null, waiting: null });
  await dismiss(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
  await warns(page, null);
});

test('any recording that is stored brings back the one that waits', async (t) => {
  const { page } = await startApp(t);
  const [script, other] = [await create(page, { text: TEXT }), await create(page, { text: 'otro' })];
  const id = await keep(page, script);
  await removeRecording(page, id);
  await failWrites(page, true);
  await undo(page);
  await warns(page, "Your changes aren't saved. Keep this page open and try again.");
  await failWrites(page, false);
  await rec(page, 'beginTake', { script: other, text: '', lang: 'es', mime: 'audio/webm' });
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
});

test('trying again while another try is on its way makes a new one', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await removeRecording(page, id);
  await failWrites(page, true);
  await undo(page);
  await warns(page, "Your changes aren't saved. Keep this page open and try again.");
  // From now on each failure is known only when the test says so.
  await page.evaluate(() => {
    const { transaction } = IDBDatabase.prototype;
    window.heldBack = [];
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      const tx = transaction.call(this, stores, mode, options);
      if (mode === 'readwrite' && window.failing && stores.includes('audio')) {
        const tellLater = (tell) => tx.addEventListener('abort', () => window.heldBack.push(tell));
        Object.defineProperty(tx, 'onabort', { set: tellLater });
      }
      return tx;
    };
  });
  await page.click('.storage-line .btn');
  await until(page, () => window.heldBack.length > 0);
  await until(page, () => document.querySelector('.storage-line .btn').ariaDisabled === null);
  await failWrites(page, false);
  await page.click('.storage-line .btn');
  await until(page, () => document.querySelector('.storage-line .btn').ariaDisabled === null);
  await page.evaluate(() => window.heldBack.forEach((tell) => tell()));
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
});

test('an Undo that finds nothing to bring back does not say that it is done', async (t) => {
  const { page } = await startApp(t);
  const id = await keep(page, await create(page, { text: TEXT }));
  await removeRecording(page, id);
  // Something else erases it, such as the browser making room.
  await page.evaluate(
    (id) =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          const tx = db.transaction('recordings', 'readwrite');
          tx.objectStore('recordings').delete(id);
          tx.oncomplete = () => resolve(db.close());
        };
      }),
    id,
  );
  await undo(page);
  await says(page, "That recording can't be brought back.");
  await allOver(page);
  await warns(page, null);
});

for (const [name, begin, message] of [
  ['removeRecording', (page, script) => keep(page, script), 'Recording removed'],
  ['discardTake', (page, script) => take(page, { script }), 'Recording discarded'],
]) {
  test(`${name}: a removal that was stored, but seemed to fail, can be undone`, async (t) => {
    const { page } = await startApp(t);
    const script = await create(page, { text: TEXT });
    const id = await begin(page, script);
    await waitForLocks(page);
    await cutConnection(page, { times: 2, isDone: true });
    await act(page, name, id);
    await says(page, message);
    assert.deepEqual(await idsOf(page, script), { current: null, waiting: null });
    await page.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
    assert.notEqual(await row(page, id), null);
    await undo(page);
    await allOver(page);
    assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
    assert.equal(await heard(page, id), 'part0');
  });
}

test('while it is not known whether a removal was stored, no other tab finishes it', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const { script, current, waiting } = await withTwo(page);
  await waitForLocks(page);
  await cutConnection(page, { times: 2, isDone: true });
  await page.evaluate(() => {
    const { getAll } = IDBObjectStore.prototype;
    window.canRead = false;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (!window.canRead) throw new DOMException('no', 'DataError');
      return getAll.apply(this, args);
    };
  });
  await act(page, 'chooseTake', script, 'new');
  await warns(page, "Your changes aren't saved. Keep this page open and try again.");
  const other = await anotherTab(app);
  await other.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  assert.notEqual(await row(other, current), null);
  assert.deepEqual(await ends(page), [null]);
  await page.bringToFront();
  await page.evaluate(() => {
    window.canRead = true;
    document.querySelector('.storage-line .btn')?.click(); // coming back to the tab may have been enough
  });
  await says(page, 'Now using the new take');
  await warns(page, null);
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
});

test('the one that waits takes the place of the current one also if this tab had not heard of it', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const script = await create(page, { text: TEXT });
  const current = await keep(page, script);
  const other = await anotherTab(app);
  await rec(other, 'openRecordings');
  await other.evaluate(() => Object.defineProperty(document, 'hidden', { value: true }));
  const waiting = await keep(page, script);
  assert.deepEqual(await idsOf(other, script), { current, waiting: null });
  await removeRecording(other, current);
  assert.deepEqual(await idsOf(other, script), { current: waiting, waiting: null });
  const { state } = await row(page, waiting);
  assert.equal(state, 'current');
  await undo(other);
  await allOver(other);
  assert.deepEqual(await idsOf(other, script), { current, waiting });
});

test('an Undo that could not be stored is never taken for a removal that is over', async (t) => {
  const app = await startApp(t);
  const { page } = app;
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  await waitForLocks(page);
  await removeRecording(page, id);
  await failWrites(page, true);
  await undo(page);
  await says(page, "Your changes aren't saved. Keep this page open and try again.");
  await dismiss(page); // the person asked for it already
  await page.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  const other = await anotherTab(app);
  await other.evaluate(async () => (await import('./js/undo.js')).clearAbandoned());
  assert.notEqual(await row(other, id), null);
  assert.deepEqual(await ends(page), [null]);
  await failWrites(page, false);
  await create(page, { text: 'otro' }); // a write that goes well
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
});

test('while nothing can be stored, what waits is not tried over and over', async (t) => {
  const { page } = await startApp(t);
  const script = await create(page, { text: TEXT });
  const id = await keep(page, script);
  const going = await create(page, { title: 'Otro' });
  await removeRecording(page, id);
  await page.evaluate(() => {
    Object.assign(window, { tries: 0, refuses: true });
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (stores, mode, options) {
      const tx = transaction.call(this, stores, mode, options);
      if (mode !== 'readwrite') return tx;
      window.tries += 1;
      if (!window.refuses) return tx;
      queueMicrotask(() => tx.abort());
      // Deleting a script takes longer to fail than bringing back a recording: each would call the other for ever.
      if (stores.includes('meta') && stores.includes('audio')) {
        const tellLate = (tell) => tx.addEventListener('abort', () => setTimeout(tell, 100));
        Object.defineProperty(tx, 'onabort', { set: tellLate });
      }
      return tx;
    };
  });
  await undo(page);
  await says(page, "Your changes aren't saved. Keep this page open and try again.");
  await dismiss(page);
  // Now a deletion waits too, and each of the two tells when it fails.
  await act(page, 'deleteScript', going);
  await says(page, '“Otro” deleted');
  await dismiss(page);
  assert.equal((await update(page, script, { text: 'más' })).code, 'notSaved');
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const tries = await page.evaluate(() => window.tries);
  assert.ok(tries < 20, `${tries} tries`);
  await page.evaluate(() => (window.refuses = false));
  await create(page, { text: 'uno más' }); // a write that goes well
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current: id, waiting: null });
  await until(page, async () => (await import('./js/store.js')).deletedScripts().length === 0);
  assert.equal(await inDatabase(page, 'get', going), null);
});

test('a removal that could not be finished is tried again', async (t) => {
  const { page } = await startApp(t);
  const id = await keep(page, await create(page, { text: TEXT }));
  await removeRecording(page, id);
  await page.evaluate(() => {
    const { delete: erase } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.delete = function (...args) {
      IDBObjectStore.prototype.delete = erase;
      queueMicrotask(() => this.transaction.abort());
      return erase.apply(this, args);
    };
  });
  await dismiss(page);
  await allOver(page);
  assert.equal((await rec(page, 'deletedRecordings')).length, 1, 'memory says what the database has');
  assert.notEqual(await row(page, id), null);
  await create(page, { text: 'otro' }); // a write that goes well
  await untilNoRecordings(page);
});

test('a connection cut when a choice or its Undo had just been stored changes nothing', async (t) => {
  const { page } = await startApp(t);
  const { script, current, waiting } = await withTwo(page);
  await cutConnection(page, { times: 1, isDone: true });
  await chooseTake(page, script, 'new');
  assert.equal(await page.evaluate(() => attempts), 2);
  assert.deepEqual(await idsOf(page, script), { current: waiting, waiting: null });
  await cutConnection(page, { times: 1, isDone: true });
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  await rec(page, 'refreshRecordings');
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  await cutConnection(page, { times: 1, isDone: true });
  await removeRecording(page, current);
  assert.equal(await page.evaluate(() => attempts), 2);
  assert.deepEqual(await idsOf(page, script), { current: waiting, waiting: null });
});

test('without a database, removing and Undo work the same', async (t) => {
  const page = await startWithoutDatabase(t);
  const { script, current, waiting } = await withTwo(page);
  await chooseTake(page, script, 'new');
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  await removeRecording(page, current);
  await act(page, 'deleteScript', script);
  await says(page, '“Uno” deleted');
  await undo(page);
  await allOver(page);
  assert.deepEqual(await idsOf(page, script), { current, waiting });
  await chooseTake(page, script, 'current');
  await dismiss(page);
  await allOver(page);
  assert.deepEqual((await rec(page, 'allRecordings')).map(({ id }) => id), [current]);
  assert.deepEqual(await heard(page, waiting), { code: 'notSaved' });
  // Its script goes for good first, as one that ended up empty.
  await removeRecording(page, current);
  await call(page, 'markDeleted', [script], 'empty');
  await purge(page, 'empty', script);
  await undo(page);
  await allOver(page);
  assert.equal(await heard(page, current), 'part0');
  assert.notEqual((await rec(page, 'getRecording', current)).script, script);
});
