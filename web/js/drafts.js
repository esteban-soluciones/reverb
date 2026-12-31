// What is being typed, kept at every key. localStorage writes at once; the database needs a moment that a
// browser about to close does not give. When the app opens again, store.js takes from here what it did not get.
//
// Each tab has a draft of its own for each script, and nobody else touches it while the tab is open. A lock that
// lasts as long as the page tells the others that it is.

import { newId } from './id.js';

/** The fields a person writes. */
export const WORDS = ['title', 'text'];

const PREFIX = 'reverb.draft.'; // then the tab, a dot and the script
const LOCK = 'reverb-draft-'; // then the tab
const TAB = newId(); // another one each time the page loads
const LETTING_GO = 300; // milliseconds

const adopted = new Map(); // by script, the tab that left its draft, until this one keeps it or needs it no more

const keyOf = (id, tab = TAB) => `${PREFIX}${tab}.${id}`;

/** Tells the other tabs that this one is open. */
export function claimDrafts() {
  navigator.locks?.request(LOCK + TAB, () => new Promise(() => {})).catch(() => {}); // refused: see `whenFree`
}

/**
 * Adds fields to the draft of a script. It also has the id for its `copy`, if it ends in one: if the browser dies
 * before the draft goes, the next one is the same.
 *
 * @param {string} id
 * @param {object} fields
 * @param {number} fields.edited when the last key was pressed
 * @param {object} fields.over by word, the fingerprints of the versions it was typed over
 * @param {object} fields.rest the other fields of the script, in case it is not stored any more
 */
export function putDraft(id, fields) {
  const before = readDraft(id);
  const isKept = write(id, { copy: newId(), ...before, ...fields, over: { ...before?.over, ...fields.over } });
  // Without room, the older version of these words must not stay: a later key would make it look new. The other
  // words can still be nowhere else.
  if (!isKept && before) keepOthers(id, before, (name) => name in fields);
}

/** The draft of this tab, or null. */
export function readDraft(id) {
  return read(keyOf(id));
}

/**
 * After a write, only what was typed since then stays in the draft.
 *
 * @param {object[]} versions what is stored now, and what this tab sent: it can have lost to newer words
 */
export function settleDraft(id, versions) {
  const draft = readDraft(id);
  if (!draft) return dropDraft(id);
  keepOthers(id, draft, (name) => versions.some((each) => Object.is(draft[name], each[name])));
}

/** Leaves in a draft the words that are not `over`, and nothing if there are no others. */
function keepOthers(id, draft, isOver) {
  for (const name of WORDS) if (isOver(name)) delete draft[name];
  if (WORDS.some((name) => name in draft)) write(id, draft);
  else dropDraft(id);
}

export function dropDraft(id) {
  remove(keyOf(id));
  dropAdopted(id);
}

function dropAdopted(id) {
  if (adopted.has(id)) remove(keyOf(id, adopted.get(id)));
  adopted.delete(id);
}

/** The draft that a closed tab left is of this one from now on. Without room for it, it stays where it was. */
export function adoptDraft({ id, tab }) {
  adopted.set(id, tab);
  write(id, read(keyOf(id, tab)));
}

/**
 * Calls `take` with each draft of the tabs that are not open any more, one after another: `{id, tab}` and its
 * fields. Those of an open tab wait for the next time, and so does one that `take` fails with. It always ends:
 * the app is waiting to open.
 */
export async function takeLeftDrafts(take) {
  const takeAll = async (tab) => {
    for (const draft of allDrafts().filter((each) => each.tab === tab)) {
      try {
        await take(draft);
      } catch {
        // Damaged in some way. The others may not be.
      }
    }
  };
  const tabs = new Set(allDrafts().map(({ tab }) => tab));
  tabs.delete(TAB);
  let last = Promise.resolve();
  await Promise.all([...tabs].map((tab) => whenFree(tab, () => (last = last.then(() => takeAll(tab))))));
}

/**
 * Does `work`, which can't fail, with the lock of a tab. If there is no lock in a moment, it does nothing: the tab
 * is open, or the browser does not answer. The moment is for a page that is loaded again: the one before may take
 * a little to let go.
 *
 * Without locks, or if they are refused, there is no telling, and the work is done: an open tab still has in its
 * page what it was writing, and keeps it again with the next key.
 */
function whenFree(tab, work) {
  return new Promise((resolve) => {
    const waiting = new AbortController();
    const { signal } = waiting;
    const timer = setTimeout(() => {
      waiting.abort();
      resolve();
    }, LETTING_GO);
    let isStarted = false;
    const start = () => {
      if (signal.aborted || isStarted) return null; // it also comes here if the request fails afterwards
      isStarted = true;
      clearTimeout(timer);
      const working = work();
      resolve(working);
      return working; // the lock is held until then
    };
    Promise.resolve()
      .then(() => navigator.locks.request(LOCK + tab, { signal }, start))
      .catch(start);
  });
}

/** A short mark that tells one text from another. The text itself would double what each draft takes. */
export function fingerprint(text) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  return [text.length, a >>> 0, b >>> 0].map((part) => part.toString(36)).join('-');
}

function allDrafts() {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => {
        const [tab, id] = key.slice(PREFIX.length).split('.');
        return { ...read(key), id, tab };
      })
      .filter(({ id, edited }) => id && edited !== undefined);
  } catch {
    return [];
  }
}

/** What there is under a key, or null if it is damaged. */
function read(key) {
  try {
    const draft = JSON.parse(localStorage.getItem(key));
    const areWords = (fields) => WORDS.every((name) => ['string', 'undefined'].includes(typeof fields?.[name]));
    const isWhole = Number.isFinite(draft?.edited) && areWords(draft) && areWords(draft.rest);
    return isWhole ? draft : null;
  } catch {
    return null;
  }
}

/** Returns whether it is kept. If not, neither is the one before. */
function write(id, draft) {
  try {
    localStorage.setItem(keyOf(id), JSON.stringify(draft));
  } catch {
    // Without space, or not allowed. The database is still there, and it tells when it fails.
    remove(keyOf(id));
    return false;
  }
  dropAdopted(id);
  return true;
}

function remove(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Then there was none.
  }
}
