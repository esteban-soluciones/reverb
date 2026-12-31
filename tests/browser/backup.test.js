// "Your data" in Settings: saving a backup of the scripts with their recordings, and restoring one.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { backupName, makeBackup, readBackup } from '../../web/js/backup.js';
import { MAX_BYTES, openZip } from '../../web/js/zip.js';
import { saveRecording, toneFile } from './audio-tools.js';
import { axeFaults, cutOff } from './checks.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { allStored, call, contents, create, failWrites, openTab, update } from './store-tools.js';

function onBoth(name, check) {
  test(`${name}, on a phone`, (t) => check(t, PHONE));
  test(`${name}, on a computer`, (t) => check(t, COMPUTER));
}

const DAY = 24 * 60 * 60 * 1000;
const SCRIPTS = [
  { title: '¿Ñandú?', text: 'línea 1\nlínea 2 🎥', lang: 'es', langSet: true, lastMode: 'screen', created: 1, edited: 2, opened: 3 },
  { title: '', text: 'Only words', lang: 'en', langSet: false, lastMode: null, created: 4, edited: 5, opened: 6 },
];
const RECORDING = {
  state: 'current',
  source: 'mic',
  mime: 'audio/wav',
  seconds: 1,
  speed: 1,
  wave: [0.5],
  text: 'uno',
  lang: 'es',
  created: 7,
};
const BAD_FILE = "This backup can't be read. Nothing was changed. Choose another file.";
const NO_SPACE = 'This device is out of space. Free some up, then try again.';
const NOT_RESTORED = "The backup couldn't be restored. Try again: what is already here won't be added twice.";
const NEWER = 'This backup is from a newer Reverb. Close the app, open it again to update it, and try again.';
const NOT_OPENED = "Your scripts couldn't be opened. Close other tabs with Reverb and try again. Nothing was deleted.";
const NOT_MADE = "The backup couldn't be made. Try again.";
const TOO_BIG =
  'Your scripts and recordings are too big for one backup. Save the longest recordings as files, remove them here, then try again.';

async function openSettings(t, options = {}) {
  const app = await startApp(t, { scripts: SCRIPTS, path: '#/settings', ...options });
  await app.page.waitForSelector('[data-key=restore]', { timeout: 5000 });
  return app;
}

const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const until = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);
const go = (page, path) => page.evaluate(async (path) => (await import('./js/navigation.js')).go(path), path);
const words = (page, key) => page.$eval(`[data-key=${key}] small`, (small) => small.textContent);
const waitForWords = (page, key, text) =>
  until(page, (key, text) => document.querySelector(`[data-key=${key}] small`)?.textContent === text, key, text);
const isOff = (page, key) => page.$eval(`[data-key=${key}]`, (line) => line.ariaDisabled === 'true');
const focused = (page) => page.evaluate(() => document.activeElement.dataset.key);
const waitForMessage = (page, text) =>
  until(page, (text) => document.querySelector('#toast .toast:not(.off) .message')?.textContent === text, text);
const messages = (page) => page.$$eval('#toast .toast:not(.off) .message', (all) => all.map((each) => each.textContent));
const waitForProblem = (page, text) => until(page, (text) => document.querySelector('main [role=alert]')?.textContent === text, text);
const problemOf = (page) => page.$eval('main [role=alert]', (note) => note.textContent);
const storageLine = (page) => page.$eval('.storage-line', (line) => (line.hidden ? null : line.textContent));
const withoutIds = (scripts) => scripts.map(({ id, deletedBy, ...rest }) => rest).sort((a, b) => a.created - b.created);

/** A folder that goes away when the test ends. */
async function newFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'reverb-backup-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

/** Catches what the page saves. `names` has the name of each file; `next()` waits for one more and gives its path. */
async function catchFiles(t, page) {
  const folder = await newFolder(t);
  const session = await page.createCDPSession();
  const names = [];
  const saved = [];
  session.on('Browser.downloadWillBegin', ({ suggestedFilename }) => names.push(suggestedFilename));
  session.on('Browser.downloadProgress', ({ state, guid }) => state === 'completed' && saved.push(join(folder, guid)));
  // Each with a name of its own: otherwise the second would take the place of the first.
  await session.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: folder, eventsEnabled: true });
  return {
    names,
    async next(patience = 5000) {
      const deadline = Date.now() + patience;
      while (saved.length === 0 && Date.now() < deadline) await wait(20);
      assert.ok(saved.length > 0, 'no file was saved');
      return saved.shift();
    },
  };
}

const newId = () => randomBytes(16).toString('hex');
const TONE = toneFile(1);

/**
 * A backup on the disk with these scripts. `recordings` has the ones of a script, with only what matters in each and
 * its `sound`.
 */
async function backupFile(t, scripts) {
  const whole = scripts.map(({ recordings, ...script }) => ({ ...SCRIPTS[1], id: newId(), ...script }));
  const own = scripts.flatMap(({ recordings = [] }, i) =>
    recordings.map(({ sound = TONE, ...fields }) => ({
      audio: new Blob([sound]),
      recording: { ...RECORDING, id: newId(), script: whole[i].id, bytes: sound.length, ...fields },
    })),
  );
  const path = join(await newFolder(t), 'some-backup.zip');
  await writeFile(path, Buffer.from(await (await makeBackup(whole, own, Date.now())).arrayBuffer()));
  return path;
}

const contentOf = async (path) => readBackup(new Blob([await readFile(path)]));
const scriptsIn = async (path) => (await contentOf(path)).scripts;

/** Presses Restore and chooses a file, as a person does. */
async function restore(page, path) {
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('[data-key=restore]')]);
  await chooser.accept([path]);
}

// ---- there and back ----

onBoth('save, clear the browser, restore: everything is back', async (t, size) => {
  const { page, url } = await openSettings(t, { size });
  const files = await catchFiles(t, page);
  const before = await allStored(page);
  const day = backupName(Date.now());
  await page.click('[data-key=backup]');
  await waitForMessage(page, 'Backup saved');
  const file = await files.next();
  assert.ok([day, backupName(Date.now())].includes(files.names[0]), 'its name has the date');

  const session = await page.createCDPSession();
  await page.goto('about:blank');
  await session.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'all' });
  await page.goto(`${url}#/settings`);
  await waitForWords(page, 'backup', 'There is nothing to back up yet');
  assert.deepEqual(await allStored(page), []);

  await restore(page, file);
  await waitForMessage(page, '2 scripts added from the backup');
  const after = await allStored(page);
  assert.deepEqual(withoutIds(after), withoutIds(before));
  assert.equal(after.some(({ id }) => before.some((each) => each.id === id)), false, 'each with an id of its own');
  await go(page, '/library');
  assert.deepEqual((await page.$$eval('.rows .main a', (all) => all.map((link) => link.textContent))).sort(), ['Untitled', '¿Ñandú?'].sort());
});

test('restoring adds only what is not here, and replaces nothing', async (t) => {
  const { page } = await openSettings(t);
  const file = await backupFile(t, [SCRIPTS[0], { ...SCRIPTS[1], text: 'Other words' }]);
  await restore(page, file);
  await waitForMessage(page, '1 script added from the backup');
  assert.deepEqual(await contents(page), [': Only words', ': Other words', '¿Ñandú?: línea 1\nlínea 2 🎥']);
  await restore(page, file);
  await waitForMessage(page, 'Everything in this backup is already here');
  assert.equal((await allStored(page)).length, 3);
});

test('a zip re-made by Windows opens', async (t) => {
  const { page } = await openSettings(t, { scripts: [] });
  await restore(page, resolve('tests/fixtures/backup-by-windows.zip'));
  await waitForMessage(page, '2 scripts added from the backup');
  const [first, second] = withoutIds(await allStored(page));
  assert.deepEqual([first.title, first.text, first.lang], ['¿Café o té?', 'Hoy pruebo el café de la esquina.\n\nY mañana, el té. ☕', 'es']);
  assert.equal(second.title, 'Three plants for a dark room');
});

// ---- recordings ----

/** Calls recordings.js in a page. */
const rec = (page, name, ...args) =>
  page.evaluate(async (name, args) => (await import('./js/recordings.js'))[name](...args), name, args);

/** What this page has recorded now, without reading anything again: by the title of the script. */
const recorded = (page) =>
  page.evaluate(async () => {
    const { recordingsOf } = await import('./js/recordings.js');
    const { allScripts } = await import('./js/store.js');
    const all = allScripts().map(({ id, title }) => [title, recordingsOf(id)]);
    return Object.fromEntries(all.filter(([, { current, waiting }]) => current || waiting));
  });

/** The audio of a recording, as text that can be compared. */
const soundOf = (page, id) =>
  page.evaluate(async (id) => {
    const blob = await (await import('./js/recordings.js')).audioOf(id);
    return `${blob.type} ${new Uint8Array(await blob.arrayBuffer()).toBase64()}`;
  }, id);
const TONE_READ = `audio/wav ${TONE.toString('base64')}`;

/** Plays a recording to its end. */
const playAll = (page, id) =>
  page.evaluate(async (id) => {
    const { getRecording } = await import('./js/recordings.js');
    const { openPlayer } = await import('./js/player.js');
    const states = [];
    await new Promise((resolve, reject) => {
      const onState = (state) => {
        states.push(state);
        if (state === 'ended') resolve();
        if (state === 'broken' || state === 'blocked') reject(new Error(state));
      };
      openPlayer(getRecording(id), { onState }).play();
    });
    return states;
  }, id);

/** How many rows the stores of the recordings have. */
const storedRows = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          const tx = db.transaction(['recordings', 'audio']);
          const counts = ['recordings', 'audio'].map((name) => tx.objectStore(name).count());
          tx.oncomplete = () => {
            db.close();
            resolve(counts.map(({ result }) => result));
          };
        };
      }),
  );

const withoutOwnIds = ({ id, script, ...rest }) => rest;

onBoth('save, clear the browser, restore: the recording plays', async (t, size) => {
  const { page, url } = await openSettings(t, { size });
  const files = await catchFiles(t, page);
  const { id } = (await call(page, 'allScripts')).find(({ title }) => title);
  const current = await saveRecording(page, id, { seconds: 1, speed: 1.2, cut: true });
  await saveRecording(page, id, { seconds: 2, state: 'waiting', source: 'file' });
  const before = (await recorded(page))['¿Ñandú?'];
  const sound = await soundOf(page, current);
  await page.click('[data-key=backup]');
  await waitForMessage(page, 'Backup saved');
  const file = await files.next();

  const session = await page.createCDPSession();
  await page.goto('about:blank');
  await session.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'all' });
  await page.goto(`${url}#/settings`);
  await waitForWords(page, 'backup', 'There is nothing to back up yet');
  await restore(page, file);
  await waitForMessage(page, '2 scripts added from the backup');

  // At once, without opening the app again, and also after it.
  for (const again of [false, true]) {
    if (again) await page.reload();
    await rec(page, 'openRecordings');
    const after = (await recorded(page))['¿Ñandú?'];
    assert.deepEqual(withoutOwnIds(after.current), { ...withoutOwnIds(before.current), cut: false });
    assert.deepEqual(withoutOwnIds(after.waiting), withoutOwnIds(before.waiting));
    assert.notEqual(after.current.id, current);
    assert.equal(await soundOf(page, after.current.id), sound);
    await page.click('main h1'); // or the browser would not let it play
    assert.equal((await playAll(page, after.current.id)).at(-1), 'ended');
  }

  await restore(page, file);
  await waitForMessage(page, 'Everything in this backup is already here');
  assert.deepEqual(await storedRows(page), [2, 2]);
});

test('a zip made again by Windows opens, with its audio', async (t) => {
  const { page } = await openSettings(t, { scripts: [] });
  await restore(page, resolve('tests/fixtures/backup-with-audio-by-windows.zip'));
  await waitForMessage(page, '1 script added from the backup');
  const { current } = (await recorded(page))['¿Café o té?'];
  assert.deepEqual([current.seconds, current.speed, current.bytes], [0.5, 1.2, 8044]);
  assert.equal(await soundOf(page, current.id), `audio/wav ${toneFile(0.5).toString('base64')}`);
  await playAll(page, current.id);
});

test('the other tab knows of what is restored in this one', async (t) => {
  const app = await openSettings(t);
  const { page } = app;
  const other = await openTab(app, '#/library');
  // A tab that nobody sees waits to be seen before it reads: both have to be in sight.
  await other.evaluate(() => Object.defineProperty(document, 'hidden', { value: false }));
  await rec(other, 'openRecordings');
  await page.bringToFront();
  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno', recordings: [{}] }]));
  await waitForMessage(page, '1 script added from the backup');
  const { current } = (await recorded(page)).New;
  await other.waitForFunction(
    async (id) => (await import('./js/recordings.js')).getRecording(id) !== null,
    { timeout: 5000, polling: 50 },
    current.id,
  );
  assert.equal(await soundOf(other, current.id), TONE_READ);
});

test('the same script with another recording is added, and the one that is here stays as it is', async (t) => {
  const { page } = await openSettings(t);
  const { id } = (await call(page, 'allScripts')).find(({ title }) => title);
  const mine = await saveRecording(page, id, { seconds: 1 });
  await restore(page, await backupFile(t, [{ ...SCRIPTS[0], recordings: [{ created: 7 }] }]));
  await waitForMessage(page, '1 script added from the backup');
  assert.equal((await rec(page, 'recordingsOf', id)).current.id, mine);
  assert.equal((await rec(page, 'recordingsOf', id)).waiting, null);
  assert.equal((await call(page, 'allScripts')).length, 3);
  assert.deepEqual(await storedRows(page), [2, 2]);
});

test('a backup has no take that is not finished, nor what waits for its Undo', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  const [first, second] = await call(page, 'allScripts');
  const kept = await saveRecording(page, first.id, { seconds: 1 });
  const removed = await saveRecording(page, first.id, { seconds: 1, state: 'waiting' });
  await rec(page, 'changeRecordings', [{ id: removed, patch: { deletedBy: 'some-tab' } }]);
  await saveRecording(page, second.id, { seconds: 1 });
  await call(page, 'markDeleted', [second.id], 'some-tab');
  await page.evaluate(async (script) => {
    const { addPart, beginTake } = await import('./js/recordings.js');
    const id = await beginTake({ script, text: 'uno', lang: 'es', mime: 'audio/webm' });
    await addPart(id, new Blob(['part']), { seconds: 3, wave: [0.5] });
  }, first.id);
  await page.click('[data-key=backup]');
  const { scripts, recordings } = await contentOf(await files.next());
  assert.deepEqual(scripts.map(({ id }) => id), [first.id]);
  assert.deepEqual(recordings.map(({ recording }) => recording.id), [kept]);
});

test('a recording that another tab has just made goes in the backup', async (t) => {
  const { page, files } = await comeBack(t, () => {}, async (other) => {
    const [{ id }] = await call(other, 'allScripts');
    await saveRecording(other, id, { seconds: 1 });
  });
  await page.click('[data-key=backup]');
  assert.equal((await contentOf(await files.next())).recordings.length, 1);
});

test('recordings that can not be read stop the backup, which would lack them, and the restore', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  const [{ id }] = await call(page, 'allScripts');
  await saveRecording(page, id, { seconds: 1 });
  await page.evaluate(() => {
    const { getAll } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (window.unreadable === this.name) throw new DOMException('no on purpose', 'UnknownError');
      return getAll.apply(this, args);
    };
  });
  for (const store of ['recordings', 'audio']) {
    await page.evaluate((store) => (window.unreadable = store), store);
    await page.click('[data-key=backup]');
    await waitForProblem(page, NOT_MADE);
    await page.evaluate(async () => (await import('./js/ui/backup-lines.js')).forgetBackupProblem());
    await go(page, '/');
    await go(page, '/settings');
  }
  assert.deepEqual(files.names, []);
  await page.evaluate(() => (window.unreadable = 'recordings'));
  const file = await backupFile(t, [{ title: 'New', text: 'uno' }]);
  await restore(page, file);
  await waitForProblem(page, NOT_RESTORED);
  await page.evaluate(() => (window.unreadable = null));
  await restore(page, file);
  await waitForMessage(page, '1 script added from the backup');
});

test('an older backup of a script that was recorded since adds nothing', async (t) => {
  const { page } = await openSettings(t);
  const { id } = (await call(page, 'allScripts')).find(({ title }) => title);
  await saveRecording(page, id, { seconds: 1 });
  await restore(page, await backupFile(t, SCRIPTS));
  await waitForMessage(page, 'Everything in this backup is already here');
  assert.equal((await allStored(page)).length, 2);
});

test('a recording that another tab deletes for good while the backup is made stays out, and the rest goes in', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  const [first, second] = await call(page, 'allScripts');
  const victim = await saveRecording(page, first.id, { seconds: 1 });
  const kept = await saveRecording(page, second.id, { seconds: 1 });
  await page.evaluate((victim) => {
    // Just before the first audio is read, without this tab knowing.
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (stores, ...rest) {
      if (!window.isGone && stores.includes('audio')) {
        window.isGone = true;
        const tx = transaction.call(this, ['recordings', 'audio'], 'readwrite');
        tx.objectStore('recordings').delete(victim);
        tx.objectStore('audio').delete([victim, 0]);
      }
      return transaction.call(this, stores, ...rest);
    };
  }, victim);
  await page.click('[data-key=backup]');
  const { scripts, recordings } = await contentOf(await files.next());
  assert.equal(await page.evaluate(() => window.isGone), true);
  assert.equal(scripts.length, 2);
  assert.deepEqual(recordings.map(({ recording }) => recording.id), [kept]);
  assert.equal(await problemOf(page), '');
});

test('a recording that waited goes in with the place that the deleted one left', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  const [{ id }] = await call(page, 'allScripts');
  const old = await saveRecording(page, id, { seconds: 1 });
  const waiting = await saveRecording(page, id, { seconds: 1, state: 'waiting' });
  await page.evaluate(
    (old, waiting) => {
      // Another tab keeps the new one, and the Undo of the old one ends, just before the first audio is read.
      const { transaction } = IDBDatabase.prototype;
      IDBDatabase.prototype.transaction = function (stores, ...rest) {
        if (!window.isGone && stores.includes('audio')) {
          window.isGone = true;
          const tx = transaction.call(this, ['recordings', 'audio'], 'readwrite');
          const recordings = tx.objectStore('recordings');
          recordings.delete(old);
          tx.objectStore('audio').delete([old, 0]);
          recordings.get(waiting).onsuccess = ({ target }) => recordings.put({ ...target.result, state: 'current' });
        }
        return transaction.call(this, stores, ...rest);
      };
    },
    old,
    waiting,
  );
  await page.click('[data-key=backup]');
  const { recordings } = await contentOf(await files.next());
  assert.deepEqual(recordings.map(({ recording }) => [recording.id, recording.state]), [[waiting, 'current']]);
  assert.equal(Buffer.compare(Buffer.from(await recordings[0].audio.arrayBuffer()), TONE), 0);
});

test('one wrong byte in an audio changes nothing', async (t) => {
  const { page } = await openSettings(t);
  const path = await backupFile(t, [{ title: 'New', text: 'uno', recordings: [{}] }]);
  const bytes = await readFile(path);
  bytes[bytes.indexOf(TONE) + 5000] ^= 1;
  await writeFile(path, bytes);
  await restore(page, path);
  await waitForProblem(page, BAD_FILE);
  assert.equal((await allStored(page)).length, 2);
  assert.deepEqual(await storedRows(page), [0, 0]);
  assert.deepEqual(await recorded(page), {});
});

test('recordings that are too big for a backup are known before reading any of them', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  const [first, second] = await call(page, 'allScripts');
  // Neither is too big by itself.
  await saveRecording(page, first.id, { seconds: 1, bytes: MAX_BYTES / 2 });
  const last = await saveRecording(page, second.id, { seconds: 1, bytes: MAX_BYTES / 2 + 1 });
  await page.evaluate(() => {
    window.soundsRead = 0;
    const { objectStore } = IDBTransaction.prototype;
    IDBTransaction.prototype.objectStore = function (name) {
      if (name === 'audio') window.soundsRead += 1;
      return objectStore.call(this, name);
    };
  });
  await page.click('[data-key=backup]');
  await waitForProblem(page, TOO_BIG);
  assert.equal(await page.evaluate(() => window.soundsRead), 0);
  assert.deepEqual(files.names, []);
  await rec(page, 'changeRecordings', [{ id: last, patch: { deletedBy: 'some-tab' } }]);
  await page.click('[data-key=backup]');
  assert.equal((await contentOf(await files.next())).recordings.length, 1);
});

test('300 MB of recordings are saved and restored without filling the memory', { timeout: 180_000 }, async (t) => {
  const MB = 1024 * 1024;
  const [SCRIPT_COUNT, PARTS] = [6, 50];
  const LONG = { timeout: 60_000 };
  const { page, url } = await openSettings(t, { scripts: [] });
  const files = await catchFiles(t, page);
  /** Notes the most that is read at once, which is not in the memory of JavaScript that the browser measures. */
  const watchReads = () =>
    page.evaluate(() => {
      window.biggest = 0;
      const { arrayBuffer } = Blob.prototype;
      Blob.prototype.arrayBuffer = function () {
        window.biggest = Math.max(window.biggest, this.size);
        return arrayBuffer.call(this);
      };
    });
  /** How many MB the memory grows, at its worst, while something is done. */
  const growth = async (work) => {
    const used = async () => (await page.metrics()).JSHeapUsedSize;
    const before = await used();
    let most = before;
    let isOver = false;
    const watching = (async () => {
      while (!isOver) {
        most = Math.max(most, await used());
        await wait(50);
      }
    })();
    try {
      await work();
    } finally {
      isOver = true;
      await watching;
    }
    return (most - before) / MB;
  };
  const said = (text) =>
    page.waitForFunction((text) => document.querySelector('#toast .toast:not(.off) .message')?.textContent === text, LONG, text);
  /** The first bytes of each recording, which are different in each, and the size of all of it. */
  const sounds = () =>
    page.evaluate(async () => {
      const { allRecordings, audioOf } = await import('./js/recordings.js');
      const all = [];
      for (const { id, bytes } of allRecordings()) {
        const audio = await audioOf(id);
        all.push([await audio.slice(0, 4).text(), await audio.slice(-4).text(), audio.size, bytes]);
      }
      return all.sort();
    });

  await page.evaluate(
    async (random, count, parts) => {
      const { addPart, beginTake, keepTake } = await import('./js/recordings.js');
      const { createScript } = await import('./js/store.js');
      const part = new Blob([Uint8Array.fromBase64(random)]);
      for (let i = 0; i < count; i += 1) {
        const { id: script } = await createScript({ title: `Script ${i}` });
        const id = await beginTake({ script, text: '', lang: 'en', mime: 'audio/webm' });
        for (let n = 0; n < parts; n += 1) {
          const ends = n === 0 ? [`by${i}:`] : n === parts - 1 ? ['', `end${i}`] : [];
          await addPart(id, new Blob([ends[0] ?? '', part, ends[1] ?? '']), { seconds: n + 1, wave: [0.5] });
        }
        await keepTake(id);
      }
    },
    randomBytes(MB).toString('base64'),
    SCRIPT_COUNT,
    PARTS,
  );
  const before = await sounds();
  assert.equal(before.length, SCRIPT_COUNT);
  assert.ok(before.every(([, , size, bytes]) => size === bytes && size > PARTS * MB));

  await watchReads();
  const saving = await growth(async () => {
    await page.click('[data-key=backup]');
    await said('Backup saved');
  });
  assert.ok(saving < 50, `it grew ${saving} MB`);
  assert.ok((await page.evaluate(() => window.biggest)) <= MB);
  const file = await files.next(60_000);

  const session = await page.createCDPSession();
  await page.goto('about:blank');
  await session.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'all' });
  await page.goto(`${url}#/settings`);
  await waitForWords(page, 'backup', 'There is nothing to back up yet');
  await watchReads();
  const restoring = await growth(async () => {
    await restore(page, file);
    await said('6 scripts added from the backup');
  });
  assert.ok(restoring < 50, `it grew ${restoring} MB`);
  assert.ok((await page.evaluate(() => window.biggest)) <= MB);
  assert.deepEqual(await sounds(), before);
  t.diagnostic(`it grew ${saving.toFixed(1)} MB saving and ${restoring.toFixed(1)} MB restoring`);
});

// ---- files that can't be restored ----

onBoth('a damaged file changes nothing and says so', async (t, size) => {
  const { page } = await openSettings(t, { size });
  const good = await backupFile(t, [{ title: 'New', text: 'uno' }]);
  const bytes = await readFile(good);
  bytes[60] ^= 1;
  const damaged = join(await newFolder(t), 'damaged.zip');
  await writeFile(damaged, bytes);
  const before = await allStored(page);

  await restore(page, damaged);
  await waitForProblem(page, BAD_FILE);
  assert.deepEqual(await allStored(page), before);
  assert.equal((await call(page, 'allScripts')).length, 2);
  assert.deepEqual(await messages(page), []);
  assert.equal(await focused(page), 'restore');

  // In the language of the app, also if it changes now.
  await page.evaluate(async () => (await import('./js/settings.js')).setSetting('lang', 'es'));
  await waitForProblem(page, 'No se puede leer esta copia. No se cambió nada. Elige otro archivo.');
  await page.evaluate(async () => (await import('./js/settings.js')).setSetting('lang', 'en'));

  await restore(page, good);
  await waitForMessage(page, '1 script added from the backup');
  assert.equal(await problemOf(page), '', 'the next one that opens takes the message away');

  await restore(page, damaged);
  await waitForProblem(page, BAD_FILE);
  await go(page, '/');
  await go(page, '/settings');
  assert.equal(await problemOf(page), '', 'and so does leaving');
});

test('a problem is in sight, also when there was no room for it', async (t) => {
  const { page } = await openSettings(t, { size: PHONE });
  const other = join(await newFolder(t), 'notes.zip');
  await writeFile(other, 'Not a zip at all');
  // The line to restore is the last thing that can be seen.
  await page.evaluate(() => {
    const bar = document.querySelector('nav').getBoundingClientRect().top;
    scrollBy(0, document.querySelector('[data-key=restore]').getBoundingClientRect().bottom - bar);
  });
  await restore(page, other);
  await waitForProblem(page, BAD_FILE);
  await until(page, () => {
    const { left, top, bottom } = document.querySelector('main [role=alert]').getBoundingClientRect();
    return [top + 1, bottom - 1].every((y) => document.elementFromPoint(left + 60, y)?.closest('[role=alert]'));
  });
});

test('a file that is not a backup, or that is too big to be one, is refused, the second without reading it', async (t) => {
  const { page } = await openSettings(t);
  await page.evaluate(() => {
    window.bytesRead = 0;
    const { arrayBuffer } = Blob.prototype;
    Blob.prototype.arrayBuffer = function () {
      window.bytesRead += this.size;
      return arrayBuffer.call(this);
    };
  });
  const folder = await newFolder(t);
  const [other, big] = [join(folder, 'notes.zip'), join(folder, 'film.zip')];
  await writeFile(other, 'Not a zip at all');
  await writeFile(big, '');
  await truncate(big, MAX_BYTES + 1);
  await restore(page, other);
  await waitForProblem(page, BAD_FILE);
  await restore(page, big);
  await until(page, () => document.querySelector('main [role=alert]').textContent === '');
  await waitForProblem(page, BAD_FILE);
  assert.ok((await page.evaluate(() => window.bytesRead)) < 100, 'only how it begins');
  assert.equal((await allStored(page)).length, 2);
});

test('a backup of a newer version is not called unreadable', async (t) => {
  const { page } = await openSettings(t);
  const path = join(await newFolder(t), 'reverb.json');
  await writeFile(path, JSON.stringify({ format: 'reverb-backup', version: 3, scripts: [], recordings: [] }));
  await restore(page, path);
  await waitForProblem(page, NEWER);
  assert.equal((await allStored(page)).length, 2);
});

test('a backup too big for this version is one of a newer version', async (t) => {
  const { page } = await openSettings(t);
  const path = join(await newFolder(t), 'reverb-backup.zip');
  await writeFile(path, await (await makeBackup([], [], Date.now())).bytes());
  await truncate(path, MAX_BYTES + 1);
  await restore(page, path);
  await waitForProblem(page, NEWER);
  assert.equal((await allStored(page)).length, 2);
});

test('the file that is inside a backup opens by itself: some browsers unpack what they download', async (t) => {
  const { page } = await openSettings(t, { scripts: [] });
  const path = join(await newFolder(t), 'reverb.json');
  const zip = await openZip(new Blob([await readFile(resolve('tests/fixtures/backup-by-windows.zip'))]));
  await writeFile(path, await (await [...zip.values()][0].read()).bytes());
  const accepted = await page.$eval('main input[type=file]', (input) => input.accept.split(','));
  assert.deepEqual(['.zip', '.json'].filter((ending) => accepted.includes(ending)), ['.zip', '.json']);
  await restore(page, path);
  await waitForMessage(page, '2 scripts added from the backup');
  assert.equal((await allStored(page)).length, 2);
});

test('a good file that can not be read is not called a bad one', async (t) => {
  const { page, problems } = await openSettings(t);
  await page.evaluate(() => {
    const { arrayBuffer } = Blob.prototype;
    Blob.prototype.arrayBuffer = async function () {
      if (window.fails && this.size > 200) throw new DOMException('no on purpose', window.fails);
      return arrayBuffer.call(this);
    };
  });
  const stored = await backupFile(t, [{ title: 'New', text: 'uno', recordings: [{}] }]);
  for (const file of [stored, resolve('tests/fixtures/backup-with-audio-by-windows.zip')]) {
    for (const [name, text] of [['NotReadableError', NOT_RESTORED], ['QuotaExceededError', NO_SPACE]]) {
      await page.evaluate((name) => (window.fails = name), name);
      await restore(page, file);
      await waitForProblem(page, text);
    }
  }
  assert.equal((await allStored(page)).length, 2);
  // The person can do something about the space. Of the other nobody would know.
  assert.equal(problems.length, 2);
  assert.ok(problems.splice(0).every((each) => /no on purpose/.test(each)));
  await page.evaluate(() => (window.fails = null));
  await restore(page, stored);
  await waitForMessage(page, '1 script added from the backup');
});

test('closing the window of files without choosing changes nothing', async (t) => {
  const { page } = await openSettings(t);
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('[data-key=restore]')]);
  await chooser.cancel();
  await wait(100);
  assert.equal(await words(page, 'restore'), 'Adds what is in the file. Nothing is replaced.');
  assert.equal(await focused(page), 'restore');
});

// ---- without space, or without storage ----

test('a restore that runs out of space adds nothing', async (t) => {
  const { page, url } = await openSettings(t, { scripts: [] });
  const session = await page.createCDPSession();
  const { origin } = new URL(url);
  await session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1_000_000 });
  await create(page, { title: 'Mine', text: 'uno' });
  const file = await backupFile(t, [{ title: 'Small', text: 'dos' }, { title: 'Big', text: randomBytes(3_000_000).toString('base64') }]);
  await restore(page, file);
  await waitForProblem(page, NO_SPACE);
  assert.deepEqual(await contents(page), ['Mine: uno']);
  assert.equal(await storageLine(page), null, 'what the person has is safe');
  await go(page, '/library');
  assert.deepEqual(await page.$$eval('.rows .main a', (all) => all.map((link) => link.textContent)), ['Mine']);

  await session.send('Storage.overrideQuotaForOrigin', { origin });
  await go(page, '/settings');
  await restore(page, file);
  await waitForMessage(page, '2 scripts added from the backup');
  assert.equal((await allStored(page)).length, 3);
});

test('without space, neither scripts nor recordings are added', async (t) => {
  const { page, url } = await openSettings(t, { scripts: [] });
  const session = await page.createCDPSession();
  const { origin } = new URL(url);
  await session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 1_000_000 });
  await create(page, { title: 'Mine', text: 'uno' });
  const recordings = [{}, { state: 'waiting', sound: randomBytes(3_000_000) }];
  const file = await backupFile(t, [{ title: 'Small', text: 'dos' }, { title: 'Recorded', text: 'tres', recordings }]);
  await restore(page, file);
  await waitForProblem(page, NO_SPACE);
  assert.deepEqual(await contents(page), ['Mine: uno']);
  assert.deepEqual(await storedRows(page), [0, 0]);
  assert.deepEqual(await rec(page, 'allRecordings'), []);
  assert.equal((await call(page, 'allScripts')).length, 1);

  await session.send('Storage.overrideQuotaForOrigin', { origin });
  await restore(page, file);
  await waitForMessage(page, '2 scripts added from the backup');
  const { current, waiting } = (await recorded(page)).Recorded;
  assert.deepEqual([current.bytes, waiting.bytes], [TONE.length, 3_000_000]);
});

test('a restore that can not be stored adds nothing either', async (t) => {
  const { page } = await openSettings(t);
  await page.evaluate(() => {
    IDBObjectStore.prototype.add = function () {
      throw new DOMException('no', 'UnknownError');
    };
  });
  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno' }]));
  await waitForProblem(page, NOT_RESTORED);
  assert.equal(await storageLine(page), null);
  assert.equal((await allStored(page)).length, 2);
  assert.equal((await call(page, 'allScripts')).length, 2);
});

test('what was stored after giving up waiting for it is not added twice', async (t) => {
  const { page } = await openSettings(t);
  const file = await backupFile(t, [{ title: 'New', text: 'uno' }, { title: 'Other', text: 'dos' }]);
  await page.evaluate(() => {
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time === 5000 ? 150 : time, ...rest);
    const { add } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.add = function (...args) {
      const keepOpen = () => window.ends || (this.count().onsuccess = keepOpen);
      const request = add.apply(this, args);
      keepOpen();
      return request;
    };
    // What a transaction answers when it has just ended and the page doesn't know yet.
    IDBTransaction.prototype.abort = () => {
      throw new DOMException('too late', 'InvalidStateError');
    };
  });
  await restore(page, file);
  await waitForProblem(page, NOT_RESTORED);
  await page.evaluate(() => (window.ends = true));
  await restore(page, file);
  await waitForMessage(page, 'Everything in this backup is already here');
  assert.equal((await allStored(page)).length, 4);
  assert.equal((await call(page, 'allScripts')).length, 4);
});

test('a big backup gets the time that it takes to store it', async (t) => {
  const { page } = await openSettings(t, { scripts: [] });
  await page.evaluate(() => {
    // What is waited for a write is twice 5 seconds, that here are 0.05, and more if there is more to store.
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time >= 5000 ? time - 4950 : time, ...rest);
    // And each write takes half a second.
    const { add } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args);
      const end = performance.now() + 500;
      const keepOpen = () => performance.now() < end && (this.count().onsuccess = keepOpen);
      keepOpen();
      return request;
    };
  });
  await restore(page, await backupFile(t, [{ title: 'Small', text: 'uno' }]));
  await waitForProblem(page, NOT_RESTORED);
  await restore(page, await backupFile(t, [{ title: 'Big', text: 'uno', recordings: [{ sound: randomBytes(20_000_000) }] }]));
  await waitForMessage(page, '1 script added from the backup');
  assert.deepEqual(await contents(page), ['Big: uno']);
});

/** From then on, a page waits a tenth of the time for its database, but for what is added for the size of something. */
const hurry = () => {
  const { setTimeout: wait } = window;
  window.setTimeout = (work, time, ...rest) => wait(work, time === 5000 ? 500 : time, ...rest);
};

/** From then on, storing a recording lasts until `window.ends`. Meanwhile, `window.isStoring`. */
const storeSlowly = () => {
  const { add } = IDBObjectStore.prototype;
  IDBObjectStore.prototype.add = function (...args) {
    const request = add.apply(this, args);
    const keepOpen = () => window.ends || (this.count().onsuccess = keepOpen);
    if (this.name === 'audio') {
      window.isStoring = true;
      keepOpen();
    }
    return request;
  };
};

test('what is written and read during a long restore waits for it, here and in other tabs, and nothing fails', async (t) => {
  const app = await openSettings(t);
  const { page } = app;
  const all = await call(page, 'allScripts');
  const [first, second] = SCRIPTS.map(({ text }) => all.find((script) => script.text === text));
  await page.evaluate(hurry);
  await page.evaluate(storeSlowly);
  const take = await rec(page, 'beginTake', { script: first.id, text: 'uno', lang: 'es', mime: 'audio/webm' });
  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno', recordings: [{ sound: randomBytes(1_000_000) }] }]));
  await until(page, () => window.isStoring);

  await page.evaluate(
    async (take, script) => {
      const { addPart, refreshRecordings } = await import('./js/recordings.js');
      const { updateScript } = await import('./js/store.js');
      window.answers = {};
      const work = {
        edit: updateScript(script, { text: 'Written meanwhile' }),
        part: addPart(take, new Blob(['part']), { seconds: 3, wave: [0.5] }),
        read: refreshRecordings(),
      };
      for (const [name, promise] of Object.entries(work)) {
        promise.then((value) => (window.answers[name] = value !== false), ({ code }) => (window.answers[name] = code));
      }
    },
    take,
    second.id,
  );
  // Another tab opens, and one that was open writes.
  const other = await app.browser.newPage();
  await other.evaluateOnNewDocument(hurry);
  await other.goto(`${app.url}#/library`);
  await wait(3500); // three times what they wait for a database that does not answer
  assert.deepEqual(await page.evaluate(() => window.answers), {});
  assert.equal(await storageLine(page), null);
  assert.equal(await other.evaluate(async () => (await import('./js/store.js')).storeState()), 'loading');

  await page.evaluate(() => (window.ends = true));
  await page.waitForFunction(() => Object.keys(window.answers).length === 3, { timeout: 5000, polling: 50 });
  assert.deepEqual(await page.evaluate(() => window.answers), { edit: true, part: true, read: true });
  assert.deepEqual(await contents(page), [': Written meanwhile', 'New: uno', '¿Ñandú?: línea 1\nlínea 2 🎥'].sort());
  assert.equal(await soundOf(page, take), `audio/webm ${Buffer.from('part').toString('base64')}`);
  await other.waitForFunction(
    async () => (await import('./js/store.js')).allScripts().length === 3,
    { timeout: 5000, polling: 50 },
  );
});

test('a big restore waits for its turn when another tab is in one', async (t) => {
  const { page } = await openSettings(t, { scripts: [] });
  await page.evaluate(hurry);
  await page.evaluate(() => {
    navigator.locks.request('reverb-big-write', () => new Promise((resolve) => (window.letGo = resolve)));
  });
  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno', recordings: [{}] }]));
  await wait(3000);
  assert.deepEqual([await words(page, 'restore'), await problemOf(page)], ['Loading', '']);
  assert.equal((await allStored(page)).length, 0);
  await page.evaluate(() => window.letGo());
  await waitForMessage(page, '1 script added from the backup');
  await until(page, async () => (await navigator.locks.query()).held.every(({ name }) => name !== 'reverb-big-write'));
});

/** Keeps the database busy in the page, without saying why, until `letGo`. */
const keepBusy = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      indexedDB.open('reverb').onsuccess = ({ target }) => resolve(target.result);
    });
    const store = db.transaction(['scripts', 'meta', 'recordings', 'audio'], 'readwrite').objectStore('scripts');
    let isBusy = true;
    const goOn = () => isBusy && (store.count().onsuccess = goOn);
    goOn();
    window.letGo = () => {
      isBusy = false;
      db.close();
    };
  });

test('a database that does not answer, without a big write, is still a problem', async (t) => {
  const { page } = await openSettings(t);
  await page.evaluate(hurry);
  const [{ id }] = await call(page, 'allScripts');
  await keepBusy(page);
  assert.equal((await update(page, id, { text: 'uno' })).code, 'notSaved');
  await page.evaluate(() => window.letGo());
  assert.equal((await update(page, id, { text: 'dos' })).text, 'dos');
});

test('it is also a problem if the browser does not answer about the locks either', async (t) => {
  const { page } = await openSettings(t);
  await page.evaluate(hurry);
  const [{ id }] = await call(page, 'allScripts');
  await keepBusy(page);
  const { code, time } = await page.evaluate(async (id) => {
    const { updateScript } = await import('./js/store.js');
    LockManager.prototype.query = () => new Promise(() => {});
    const start = performance.now();
    const never = new Promise((resolve) => setTimeout(resolve, 6000, 'no answer'));
    const code = await Promise.race([updateScript(id, { text: 'uno' }).catch(({ code }) => code), never]);
    return { code, time: performance.now() - start };
  }, id);
  assert.equal(code, 'notSaved');
  assert.ok(time >= 1900 && time < 5000, `${time} ms`); // the 10 seconds, that here are 1, and 1 for the question
});

test('a big write does not go on waiting because of its own lock', async (t) => {
  const { page } = await openSettings(t);
  await page.evaluate(() => {
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time >= 5000 ? time / 10 : time, ...rest);
    // The database has something else to do just before the big write, and never ends.
    const { transaction } = IDBDatabase.prototype;
    IDBDatabase.prototype.transaction = function (stores, mode, ...rest) {
      if (mode === 'readwrite' && stores.includes('audio')) {
        const store = transaction.call(this, stores, mode).objectStore('audio');
        const goOn = () => window.ends || (store.count().onsuccess = goOn);
        goOn();
      }
      return transaction.call(this, stores, mode, ...rest);
    };
  });
  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno', recordings: [{}] }]));
  await waitForProblem(page, NOT_RESTORED);
  await page.evaluate(() => (window.ends = true));
  assert.equal((await allStored(page)).length, 2);
});

test('what was behind a big write gets all its time when it is over', async (t) => {
  const { page } = await openSettings(t);
  const [{ id }] = await call(page, 'allScripts');
  await keepBusy(page);
  const result = await page.evaluate(async (id) => {
    const { updateScript } = await import('./js/store.js');
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time === 5000 ? 1000 : time, ...rest);
    await new Promise((resolve) => {
      navigator.locks.request('reverb-big-write', () => {
        resolve();
        return new Promise((letGo) => wait(letGo, 1500));
      });
    });
    wait(window.letGo, 2800);
    return updateScript(id, { text: 'At last' }).then(({ text }) => text, ({ code }) => code);
  }, id);
  assert.equal(result, 'At last');
});

test('a page that was asleep, or very busy, finds out about a big write before it gives up', async (t) => {
  const { page } = await openSettings(t);
  const [{ id }] = await call(page, 'allScripts');
  await keepBusy(page);
  const result = await page.evaluate(async (id) => {
    const { updateScript } = await import('./js/store.js');
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time === 5000 ? 1000 : time, ...rest);
    await new Promise((resolve) => {
      navigator.locks.request('reverb-big-write', () => {
        resolve();
        return new Promise((letGo) => wait(letGo, 4000));
      });
    });
    const writing = updateScript(id, { text: 'At last' }).then(({ text }) => text, ({ code }) => code);
    await new Promise((resolve) => wait(resolve, 100));
    // Every timer that ends meanwhile goes off at once after this.
    const awake = performance.now() + 2500;
    while (performance.now() < awake);
    wait(window.letGo, 1800);
    return writing;
  }, id);
  assert.equal(result, 'At last');
});

test('the time of a write begins with its first answer, not while it waits for others', async (t) => {
  const { page } = await openSettings(t);
  const [{ id }] = await call(page, 'allScripts');
  await keepBusy(page);
  const result = await page.evaluate(async (id) => {
    const { updateScript } = await import('./js/store.js');
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time === 5000 ? 1000 : time, ...rest);
    // 1.5 seconds in line, and 1.5 to write. Knowing if there is a big write takes until after the first answer.
    wait(window.letGo, 1500);
    const { query } = LockManager.prototype;
    LockManager.prototype.query = async function () {
      await new Promise((resolve) => wait(resolve, 700));
      return query.call(this);
    };
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      const end = performance.now() + 1500;
      const keepOpen = () => performance.now() < end && (this.count().onsuccess = keepOpen);
      keepOpen();
      return request;
    };
    return updateScript(id, { text: 'At last' }).then(({ text }) => text, ({ code }) => code);
  }, id);
  assert.equal(result, 'At last');
});

test('recordings are restored too where there are no locks', async (t) => {
  const { page } = await openSettings(t, { scripts: [] });
  await page.evaluateOnNewDocument(() => Object.defineProperty(Navigator.prototype, 'locks', { value: undefined }));
  await page.reload();
  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno', recordings: [{}] }]));
  await waitForMessage(page, '1 script added from the backup');
  assert.equal(await soundOf(page, (await recorded(page)).New.current.id), TONE_READ);
});

test('in a private window a backup can be saved and restored', async (t) => {
  const { page, url } = await startApp(t);
  await page.goto('about:blank');
  await page.evaluateOnNewDocument(() => {
    const refuse = () => {
      throw new DOMException('refused on purpose', 'SecurityError');
    };
    Object.defineProperty(window, 'indexedDB', { value: { open: refuse, databases: refuse } });
  });
  await page.goto(`${url}#/settings`);
  await waitForWords(page, 'backup', 'There is nothing to back up yet');
  assert.match(await page.$eval('main', (main) => main.innerText), /Your data\s+This browser isn't saving data/);
  await create(page, { title: 'For now', text: 'Hello' });
  await waitForWords(page, 'backup', 'One file with your scripts and recordings. Last backup: never');
  const files = await catchFiles(t, page);
  await page.click('[data-key=backup]');
  await waitForMessage(page, 'Backup saved');
  assert.deepEqual((await scriptsIn(await files.next())).map(({ title, text }) => [title, text]), [['For now', 'Hello']]);
  await waitForWords(page, 'backup', 'One file with your scripts and recordings. Last backup: today');
  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno' }]));
  await waitForMessage(page, '1 script added from the backup');
  assert.equal((await call(page, 'allScripts')).length, 2);

  // The recordings too, until the app is closed.
  await restore(page, await backupFile(t, [{ title: 'Recorded', text: 'dos', recordings: [{}] }]));
  await until(page, async () => (await import('./js/store.js')).allScripts().length === 3);
  const { current } = (await recorded(page)).Recorded;
  assert.equal(await soundOf(page, current.id), TONE_READ);
  await page.click('[data-key=backup]');
  const [{ recording, audio }] = (await contentOf(await files.next())).recordings;
  assert.equal(recording.id, current.id);
  assert.equal(Buffer.compare(Buffer.from(await audio.arrayBuffer()), TONE), 0);
});

test('if the scripts would not open, it does not say that there are none, and restoring tries to open them', async (t) => {
  const { page } = await openSettings(t);
  await page.evaluateOnNewDocument(() => {
    const { open } = IDBFactory.prototype;
    IDBFactory.prototype.open = function (...args) {
      if (window.opens) return open.apply(this, args);
      throw new DOMException('no', 'UnknownError');
    };
  });
  await page.reload();
  await waitForWords(page, 'backup', "Your scripts couldn't be opened");
  // Also with something written in this visit.
  await create(page, { title: 'Just written', text: 'dos' });
  assert.equal((await call(page, 'allScripts')).length, 1);
  assert.equal(await isOff(page, 'backup'), true, 'the backup would lack the others');
  assert.equal(await words(page, 'backup'), "Your scripts couldn't be opened");
  const file = await backupFile(t, [SCRIPTS[0], { title: 'New', text: 'uno' }]);
  await restore(page, file);
  await waitForProblem(page, NOT_OPENED);
  await page.evaluate(() => (window.opens = true));
  await restore(page, file);
  await waitForMessage(page, '1 script added from the backup');
  assert.equal((await allStored(page)).length, 4);
  assert.equal(await isOff(page, 'backup'), false);
});

// ---- what a backup has ----

onBoth('with no scripts it says there is nothing to back up', async (t, size) => {
  const { page } = await startApp(t, { size, path: '#/settings' });
  const files = await catchFiles(t, page);
  await waitForWords(page, 'backup', 'There is nothing to back up yet');
  assert.equal(await isOff(page, 'backup'), true);
  await page.focus('[data-key=backup]');
  await page.click('[data-key=backup]');
  await wait(600);
  assert.deepEqual([files.names, await messages(page)], [[], []]);

  // Another tab writes the first one.
  await create(page, { title: 'First', text: 'uno' });
  await waitForWords(page, 'backup', 'One file with your scripts and recordings. Last backup: never');
  assert.deepEqual([await isOff(page, 'backup'), await focused(page)], [false, 'backup']);
});

test('the date of the last backup is shown', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  assert.equal(await words(page, 'backup'), 'One file with your scripts and recordings. Last backup: never');
  await page.click('[data-key=backup]');
  await files.next();
  await waitForWords(page, 'backup', 'One file with your scripts and recordings. Last backup: today');
  await page.reload();
  await waitForWords(page, 'backup', 'One file with your scripts and recordings. Last backup: today');
  await page.evaluateOnNewDocument((time) => {
    const now = Date.now;
    Date.now = () => now() + time;
  }, 3 * DAY);
  await page.reload();
  await waitForWords(page, 'backup', 'One file with your scripts and recordings. Last backup: 3 days ago');
});

test('if the date can not be stored, the backup is good and nothing else is said', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  await failWrites(page, true);
  await page.click('[data-key=backup]');
  assert.equal((await scriptsIn(await files.next())).length, 2);
  await waitForMessage(page, 'Backup saved');
  await wait(200);
  assert.deepEqual([await problemOf(page), await storageLine(page)], ['', null]);
});

test('if the file can not be given to the browser, there is no date and nothing says that it was saved', async (t) => {
  const { page, problems } = await openSettings(t);
  await page.evaluate(() => {
    window.createURL = URL.createObjectURL;
    URL.createObjectURL = () => {
      throw new Error('no on purpose');
    };
  });
  await page.click('[data-key=backup]');
  await waitForProblem(page, NOT_MADE);
  await wait(200);
  assert.deepEqual(await messages(page), []);
  assert.match(await words(page, 'backup'), /never$/);
  assert.equal(await call(page, 'getMeta', 'lastBackup'), null);
  assert.equal(problems.length, 1);
  assert.match(problems.pop(), /no on purpose/);

  const files = await catchFiles(t, page);
  await page.evaluate(() => (URL.createObjectURL = window.createURL));
  await page.click('[data-key=backup]');
  await files.next();
});

/** Two tabs, and in the one that was behind, which is in front at the end, a script of the other that it has not read. */
async function comeBack(t, before, inTheOther = () => {}) {
  const app = await openSettings(t);
  const { page } = app;
  const files = await catchFiles(t, page);
  const other = await openTab(app);
  await page.waitForFunction(() => document.hidden, { polling: 100, timeout: 5000 });
  await create(other, { title: 'From the other tab', text: 'uno' });
  await inTheOther(other);
  await page.evaluate(before);
  await page.bringToFront();
  await until(page, () => !document.hidden);
  return { page, files };
}

test('a tab that comes back and reads slowly does not save a backup without what the others wrote', async (t) => {
  const { page, files } = await comeBack(t, async () => {
    const db = await new Promise((resolve) => {
      indexedDB.open('reverb').onsuccess = ({ target }) => resolve(target.result);
    });
    // While this goes on, whoever wants to read waits.
    let busy = true;
    const scripts = db.transaction(['scripts', 'meta'], 'readwrite').objectStore('scripts');
    const goOn = () => busy && (scripts.count().onsuccess = goOn);
    goOn();
    window.letRead = () => {
      busy = false;
      db.close();
    };
  });
  await page.click('[data-key=backup]');
  await wait(800);
  assert.deepEqual([files.names, await messages(page)], [[], []]);
  assert.equal(await words(page, 'backup'), 'Preparing your backup');
  await page.evaluate(() => window.letRead());
  assert.equal((await scriptsIn(await files.next())).length, 3);
});

test('a tab that can not read what the others wrote saves no backup, and says so', async (t) => {
  const { page, files } = await comeBack(t, () => {
    window.unreadable = Infinity;
    window.reads = 0;
    const { getAll } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.getAll = function (...args) {
      window.reads += 1;
      if (window.unreadable <= 0) return getAll.apply(this, args);
      window.unreadable -= 1;
      throw new DOMException('no on purpose', 'UnknownError');
    };
  });
  await until(page, () => window.reads > 0);
  await page.click('[data-key=backup]');
  await waitForProblem(page, NOT_MADE);
  assert.deepEqual([files.names, await messages(page)], [[], []]);
  assert.match(await words(page, 'backup'), /never$/);
  assert.equal(await call(page, 'getMeta', 'lastBackup'), null);

  // Phones cut the connection of a page that was behind: once is not a problem.
  await page.evaluate(() => (window.unreadable = 1));
  await page.click('[data-key=backup]');
  assert.equal((await scriptsIn(await files.next())).length, 3);
  assert.equal(await problemOf(page), '');
});

/** The app with the limit of a zip much lower. */
async function withLimit(limit) {
  const source = await readFile('web/js/zip.js', 'utf8');
  const lower = source.replace('2 * 1024 * 1024 * 1024', String(limit));
  assert.notEqual(lower, source);
  const answer = (request, response) => response.setHeader('content-type', 'text/javascript').end(lower);
  return { 'GET /reverb/js/zip.js': answer };
}

test('a backup that would be too big is not made, and says what to do', async (t) => {
  const { page } = await openSettings(t, { routes: await withLimit(3000) });
  const files = await catchFiles(t, page);
  const big = await create(page, { title: 'Big', text: 'uno '.repeat(1000) });
  await page.click('[data-key=backup]');
  await waitForProblem(page, TOO_BIG);
  assert.deepEqual([files.names, await messages(page)], [[], []]);
  assert.match(await words(page, 'backup'), /never$/);
  await call(page, 'markDeleted', [big], 'some-tab');
  await page.click('[data-key=backup]');
  assert.equal((await scriptsIn(await files.next())).length, 2);
  assert.equal(await problemOf(page), '');
});

test('no file is given that would be refused when restoring it', async (t) => {
  const scripts = [{ ...SCRIPTS[0], id: 'a'.repeat(32) }];
  const { size } = await makeBackup(scripts, [], Date.now());
  // What is inside fits, but not with what the zip adds around it.
  const { page } = await openSettings(t, { scripts: scripts.map(({ id, ...rest }) => rest), routes: await withLimit(size - 1) });
  const files = await catchFiles(t, page);
  await page.click('[data-key=backup]');
  await waitForProblem(page, TOO_BIG);
  assert.deepEqual(files.names, []);
});

test('a backup has what is on screen: not what was deleted, but what was not saved', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  const all = await call(page, 'allScripts');
  const idOf = (text) => all.find((script) => script.text === text).id;
  await page.evaluate(async (id) => void (await import('./js/undo.js')).deleteScript(id), idOf('Only words'));
  await waitForMessage(page, '“Untitled” deleted');
  await failWrites(page, true);
  await update(page, idOf(SCRIPTS[0].text), { text: 'Not saved yet' });
  await page.click('[data-key=backup]');
  assert.deepEqual((await scriptsIn(await files.next())).map(({ text }) => text), ['Not saved yet']);
  await failWrites(page, false);

  await page.click('#toast .toast:not(.off) .btn');
  await until(page, async () => (await import('./js/store.js')).allScripts().length === 2);
  await page.click('[data-key=backup]');
  assert.deepEqual((await scriptsIn(await files.next())).map(({ text }) => text).sort(), ['Not saved yet', 'Only words']);
});

test('a script that was deleted and can still be undone comes back if its backup is restored', async (t) => {
  const { page } = await openSettings(t);
  const { id } = (await call(page, 'allScripts')).find(({ text }) => text === 'Only words');
  await page.evaluate(async (id) => void (await import('./js/undo.js')).deleteScript(id), id);
  await waitForMessage(page, '“Untitled” deleted');
  await restore(page, await backupFile(t, SCRIPTS));
  await until(page, async () => (await import('./js/store.js')).allScripts().length === 2);
  assert.deepEqual((await call(page, 'allScripts')).map(({ text }) => text).sort(), ['Only words', SCRIPTS[0].text].sort());
});

// ---- while it works ----

/** From then on, saving and restoring stay halfway, in the time they take to be noticed, until `goOn(page)`. */
const stayHalfway = (page) =>
  page.evaluate(() => {
    const { setTimeout: wait } = window;
    window.halfway = [];
    window.setTimeout = (work, time, ...rest) => (time === 400 ? window.halfway.push(work) : wait(work, time, ...rest));
  });
const goOn = async (page) => {
  await until(page, () => window.halfway.length > 0);
  await page.evaluate(() => window.halfway.splice(0).forEach((work) => work()));
};

onBoth('while it works it says so, to the eyes and to a screen reader, and the focus stays', async (t, size) => {
  const { page } = await openSettings(t, { size });
  const files = await catchFiles(t, page);
  const live = () => page.$eval('#live', (live) => live.textContent);
  await stayHalfway(page);
  await page.focus('[data-key=backup]');
  await page.keyboard.press('Enter');
  assert.equal(await words(page, 'backup'), 'Preparing your backup');
  assert.deepEqual([await live(), await focused(page)], ['Preparing your backup', 'backup']);
  assert.deepEqual([await isOff(page, 'backup'), await isOff(page, 'restore')], [true, true]);
  await goOn(page);
  await files.next();
  await waitForMessage(page, 'Backup saved');
  assert.deepEqual([await live(), await focused(page)], ['', 'backup']);
  assert.deepEqual([await isOff(page, 'backup'), await isOff(page, 'restore')], [false, false]);

  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno' }]));
  await waitForWords(page, 'restore', 'Loading');
  assert.equal(await live(), 'Loading');
  await goOn(page);
  await waitForMessage(page, '1 script added from the backup');
  assert.deepEqual([await live(), await focused(page)], ['', 'restore']);
  assert.equal(await words(page, 'restore'), 'Adds what is in the file. Nothing is replaced.');
});

test('pressing twice makes one backup, and restores once', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  await stayHalfway(page);
  await page.click('[data-key=backup]', { count: 2 });
  await page.click('[data-key=backup]');
  await goOn(page);
  await files.next();
  await wait(300);
  assert.equal(files.names.length, 1);

  // Two files chosen one after the other, before the first one is done.
  const [first, second] = [await backupFile(t, [{ title: 'First', text: 'uno' }]), await backupFile(t, [{ title: 'Second', text: 'dos' }])];
  const picker = await page.$('main input[type=file]');
  await picker.uploadFile(first);
  await waitForWords(page, 'restore', 'Loading');
  await picker.uploadFile(second);
  await goOn(page);
  await waitForMessage(page, '1 script added from the backup');
  await wait(300);
  assert.deepEqual((await contents(page)).filter((each) => /First|Second/.test(each)), ['First: uno']);
  assert.equal(await page.evaluate(() => window.halfway.length), 0, 'the second one never began');
});

test('leaving in the middle stops nothing, and the answer comes on the other page', async (t) => {
  const { page } = await openSettings(t);
  const files = await catchFiles(t, page);
  await stayHalfway(page);
  await page.click('[data-key=backup]');
  await go(page, '/');
  await goOn(page);
  await waitForMessage(page, 'Backup saved');
  await files.next();

  await go(page, '/settings');
  assert.match(await words(page, 'backup'), /today$/);
  await restore(page, await backupFile(t, [{ title: 'New', text: 'uno' }]));
  await go(page, '/library');
  await goOn(page);
  await waitForMessage(page, '1 script added from the backup');
  await until(page, () => document.querySelector('.rows').textContent.includes('New'));

  await go(page, '/settings');
  const other = join(await newFolder(t), 'notes.zip');
  await writeFile(other, 'Not a zip at all');
  await restore(page, other);
  await waitForWords(page, 'restore', 'Loading');
  await go(page, '/library');
  await goOn(page);
  await waitForMessage(page, BAD_FILE);
  await go(page, '/settings');
  assert.equal(await problemOf(page), '', 'it was said already');
});

test('coming back in the middle finds it working', async (t) => {
  const { page } = await openSettings(t);
  await stayHalfway(page);
  await page.click('[data-key=backup]');
  await go(page, '/settings/help');
  await go(page, '/settings');
  assert.equal(await words(page, 'backup'), 'Preparing your backup');
  await goOn(page);
  await waitForWords(page, 'backup', 'One file with your scripts and recordings. Last backup: today');
});

test('what another tab does meanwhile counts', async (t) => {
  const app = await openSettings(t);
  const { page } = app;
  const files = await catchFiles(t, page);
  const other = await openTab(app);
  await page.bringToFront();
  const here = (n) => until(page, async (n) => (await import('./js/store.js')).allScripts().length === n, n);
  await stayHalfway(page);
  await page.click('[data-key=backup]');
  await create(other, { title: 'Just now', text: 'uno' });
  await here(3);
  await goOn(page);
  assert.equal((await scriptsIn(await files.next())).length, 3);
  await waitForWords(page, 'backup', 'One file with your scripts and recordings. Last backup: today');

  // The one of the backup, written there while it is being read here.
  await restore(page, await backupFile(t, [{ title: 'The same', text: 'dos' }]));
  await waitForWords(page, 'restore', 'Loading');
  await create(other, { title: 'The same', text: 'dos', lang: 'en' });
  await goOn(page);
  await waitForMessage(page, 'Everything in this backup is already here');
  assert.equal((await allStored(page)).length, 4);

  await page.click('[data-key=backup]');
  await call(other, 'markDeleted', (await call(other, 'allScripts')).map(({ id }) => id), 'some-tab');
  await here(0);
  await goOn(page);
  await waitForWords(page, 'backup', 'There is nothing to back up yet');
  await wait(200);
  assert.equal(files.names.length, 1, 'there is nothing left to save');
});

for (const [name, size] of Object.entries({ phone: PHONE, 'phone held sideways': { ...PHONE, width: 844, height: 390 }, computer: COMPUTER })) {
  test(`a problem is accessible and fits, on a ${name}`, async (t) => {
    const { page } = await openSettings(t, { size });
    const other = join(await newFolder(t), 'notes.zip');
    await writeFile(other, 'Not a zip at all');
    await restore(page, other);
    await waitForProblem(page, BAD_FILE);
    assert.deepEqual(await axeFaults(page), []);
    assert.deepEqual(await cutOff(page), []);
  });
}
