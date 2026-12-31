// Driving the store from a test: calling it, making its writes fail, opening a second tab and looking at what
// the database really has.

import assert from 'node:assert/strict';
import { startApp } from './harness.js';

/** Calls the store of a page. A failure comes back as `{code, script}` instead of rejecting. */
export const call = (page, name, ...args) =>
  page.evaluate(
    async (name, args) => {
      const store = await import('./js/store.js');
      try {
        return await store[name](...args);
      } catch (error) {
        if (!(error instanceof store.StoreError)) throw error;
        return { code: error.code, script: error.script };
      }
    },
    name,
    args,
  );
export const update = (page, id, patch) => call(page, 'updateScript', id, patch);
export const create = async (page, fields) => (await call(page, 'createScript', fields)).id;

/** Ends the Undo of the deletions that have this mark. */
export const purge = (page, mark, ...ids) => call(page, 'purgeDeleted', ids.map((id) => ({ id, deletedBy: mark })));

/** Reads or changes the scripts in the database, behind the app's back. */
export const inDatabase = (page, work, ...args) =>
  page.evaluate(
    async (work, args) => {
      const done = (request) =>
        new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
      const db = await done(indexedDB.open('reverb'));
      try {
        const scripts = db.transaction('scripts', 'readwrite').objectStore('scripts');
        if (work === 'get') return (await done(scripts.get(args[0]))) ?? null;
        if (work === 'count') return await done(scripts.count());
        if (work === 'patch') return await done(scripts.put({ ...(await done(scripts.get(args[0]))), ...args[1] }));
      } finally {
        db.close();
      }
    },
    work,
    args,
  );

/** Some fields of a script in the database, or null if it is not there. */
export async function stored(page, id, ...fields) {
  const script = await inDatabase(page, 'get', id);
  return script && fields.map((field) => script[field]);
}

export const ready = (page) =>
  page.waitForFunction(() => document.querySelector('main h1') && !document.querySelector('[aria-busy=true]'), {
    timeout: 5000,
  });

/**
 * Opens the page again without the offer to install that this Chrome makes by itself: the app would use it instead of
 * explaining how, and its question would stop the page.
 */
export async function withoutInstallOffer(page) {
  await page.evaluateOnNewDocument(() =>
    addEventListener('beforeinstallprompt', (event) => event.stopImmediatePropagation()),
  );
  await page.reload();
  await ready(page);
}

/** The same script open in two tabs, `b` in front. */
export async function twoTabs(t, fields) {
  const app = await startApp(t);
  const a = app.page;
  const id = await create(a, fields);
  const b = await openTab(app, `#/script/${id}/screen`);
  return { ...app, a, b, id };
}

/** The next window that opens. The worker that keeps the app offline is a target too, and starts when it likes. */
export const nextWindow = (browser) =>
  new Promise((resolve) => {
    browser.on('targetcreated', function check(target) {
      if (target.type() !== 'page') return;
      browser.off('targetcreated', check);
      resolve(target.page());
    });
  });

export async function openTab({ browser, url }, path = '') {
  const page = await browser.newPage();
  await page.goto(url + path);
  await ready(page);
  await page.bringToFront();
  return page;
}

/**
 * From then on, while `failWrites(page, true)`, the database accepts each change and then undoes it. With 'space', it
 * says that there is no room, as Chrome does.
 */
export const failWrites = (page, fails) => page.evaluate(setFailing, fails);

/** The same from the moment the page opens, for the next page that this tab opens. */
export const failWritesWhenOpening = (page) => page.evaluateOnNewDocument(setFailing, true);

function setFailing(fails) {
  if (!('failing' in window)) {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args);
      const { transaction } = this;
      if (window.failing && !transaction.undone) {
        transaction.undone = true;
        if (window.failing === 'space') {
          Object.defineProperty(transaction, 'error', { value: new DOMException('no room', 'QuotaExceededError') });
        }
        queueMicrotask(() => transaction.abort());
      }
      return request;
    };
  }
  window.failing = fails;
}

/**
 * Leaves drafts of tabs that closed, as `{id, text, over}`: `over` is the text it was typed over. The browser gives
 * the drafts in an order that depends on their names, so this looks for names that give them in this one. That is the
 * order in `page`: now and then, another page has the same names in a different one. No test can count on it.
 *
 * @returns {Promise<string[]>} the names of the tabs
 */
export const leaveDrafts = (page, ...drafts) =>
  page.evaluate(async (drafts) => {
    const { fingerprint } = await import('./js/drafts.js');
    for (;;) {
      const names = drafts.map(() => Math.random().toString(36).slice(2));
      const keys = drafts.map(({ id }, i) => `reverb.draft.${names[i]}.${id}`);
      drafts.forEach(({ text, over }, i) => {
        const draft = { text, edited: Date.now(), over: { text: [fingerprint(over)] }, rest: {} };
        localStorage.setItem(keys[i], JSON.stringify(draft));
      });
      const got = Object.keys(localStorage).filter((key) => keys.includes(key));
      if (got.join() === keys.join()) return names;
      for (const key of keys) localStorage.removeItem(key);
    }
  }, drafts);

/** Calls the store with the writes failing only for that call. */
export async function callFailing(page, ...args) {
  await failWrites(page, true);
  const result = await call(page, ...args);
  await failWrites(page, false);
  assert.equal(result?.code, 'notSaved');
  return result;
}

export const allStored = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          db.transaction('scripts').objectStore('scripts').getAll().onsuccess = ({ target }) => {
            db.close();
            resolve(target.result);
          };
        };
      }),
  );

/** What the database has, as `title: text`, in alphabetical order. */
export const contents = async (page) => (await allStored(page)).map(({ title, text }) => `${title}: ${text}`).sort();
