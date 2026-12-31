// The recordings of the scripts, kept in this browser. Nothing else writes them, except store.js when a script goes
// for good.
//
// The parts that arrive every few seconds while recording are already the sound for good: finishing a take only
// changes its row. In memory there are only the rows. Unlike a change in a script, one that fails here changes
// nothing in memory: whoever asked for it is told.
//
// Whoever records holds a lock with the name of the take. If the tab closes, the browser lets go of it: that is how
// the others know that nobody will finish that take, and finish it themselves.

import { emit, on } from './bus.js';
import { isCut, partsOf, transact } from './database.js';
import { getLang, t } from './i18n.js';
import { newId } from './id.js';
import { askForLock, heldLocks } from './locks.js';
import {
  addScripts,
  askToKeep,
  getScript,
  ignoreUnsaved,
  isBegunHere,
  makeScript,
  noteStored,
  openStore,
  StoreError,
  storeState,
  unsavedCode,
  updateScript,
} from './store.js';
import { onOtherTabs, tellOtherTabs } from './tabs.js';

const LOCK = 'reverb-take-'; // then the recording
const STORES = ['scripts', 'recordings', 'audio'];
/** Without locks, how long without a new part before a take counts as abandoned. */
const LONG_ENOUGH = 60 * 1000;
/** In seconds. A shorter take is the second tap of a double one, or a change of mind: it is not kept. */
export const SHORTEST = 1;

let opening = null;
let state = 'loading'; // then the same as `storeState`
// While it is recorded, a row also has `locked`, whether its tab has the lock, and `touched`, the date of its last
// sign of life.
const rows = new Map();
const takes = new Map(); // the ones that this tab records, as `{parts, release}`: how many parts it had, and its lock
const sounds = new Map(); // in the state `memory`, the parts of each recording
const speeds = new Map(); // the speeds that the database does not have yet
const watched = new Set(); // the takes of other tabs
// The takes that this tab let go of: nobody else will finish them. By id, whether their end was lost.
const dropped = new Map();
const unplaced = new Set(); // the ones whose recovery failed
let toldCode = null; // what the line of the page knows of them

// ---- reading ----

/** Reads what is saved. Asking again gives the same answer, unless it could not be read: then it tries again. */
export function openRecordings() {
  opening ??= load();
  return opening;
}

/** `loading`, `ready`, `memory` or `error`, as in store.js. */
export function recordingsState() {
  return state;
}

/**
 * Reads again what other tabs may have changed. If it can't, what is in memory stays.
 *
 * @returns {Promise<boolean>} whether memory has all that was stored when this was asked
 */
export async function refreshRecordings() {
  await openRecordings();
  if (state !== 'ready') return state === 'memory';
  try {
    if (await read()) emit('scripts');
    tellUnplaced(); // another tab may have given them their place
    return true;
  } catch {
    return false;
  }
}

/** @returns {{current: Recording | null, waiting: Recording | null}} */
export function recordingsOf(scriptId) {
  const own = allRecordings().filter(({ script }) => script === scriptId);
  const find = (place) => own.find((row) => row.state === place) ?? null;
  return { current: find('current'), waiting: find('waiting') };
}

export function getRecording(id) {
  const row = rows.get(id);
  return row && isInPlace(row) ? row : null;
}

export function allRecordings() {
  return [...rows.values()].filter(isInPlace);
}

/** @returns {{id: string, deletedBy: string}[]} */
export function deletedRecordings() {
  return [...rows.values()].filter((row) => row.deletedBy).map(({ id, deletedBy }) => ({ id, deletedBy }));
}

/** Whether there are takes that nobody records any more and that have no place yet, because it can't be stored. */
export function hasUnplaced() {
  return unplaced.size > 0;
}

/**
 * What to say of them: `recordingWaiting`, or `recordingPart` if there may have been more than what is stored of one.
 * Of a take that another tab let go of there is no way to know. Null if there are none.
 */
export function unplacedCode() {
  if (!hasUnplaced()) return null;
  return [...unplaced].every((id) => dropped.get(id) === false) ? 'recordingWaiting' : 'recordingPart';
}

/** How much of it is stored, also of a take that has no place. 0 if there is nothing. */
export function storedSeconds(id) {
  return rows.get(id)?.seconds ?? 0;
}

/** What is heard, also in a take that is not kept yet. */
export async function audioOf(id) {
  await openRecordings();
  let mime = rows.get(id)?.mime;
  let parts = sounds.get(id);
  if (state !== 'memory') {
    const work = (tx) => {
      const row = tx.objectStore('recordings').get(id);
      const all = tx.objectStore('audio').getAll(partsOf(id));
      return () => {
        mime = row.result?.mime;
        parts = row.result && all.result;
      };
    };
    await run('readonly', work, ['recordings', 'audio']);
  }
  if (!parts) throw notHere(id);
  return new Blob(parts, { type: mime });
}

// ---- recording ----

/**
 * The row of a take that starts now. It is out of sight until `keepTake`.
 *
 * @param {object} take `script` is null when it is recorded without one
 * @returns {Promise<string>} its id
 */
export async function beginTake({ script, text, lang, mime }) {
  await openRecordings();
  const id = newId();
  // The lock comes first: a tab that opened between the two would take it for an abandoned one.
  const { held, release } = askForLock(LOCK + id);
  const locked = await held;
  const row = { ...newRow({ id, script, text, lang, mime }), source: 'mic', locked, touched: Date.now() };
  takes.set(id, { parts: 0, release });
  if (state === 'memory') {
    sounds.set(id, []);
    hold(row);
    return id;
  }
  const work = (tx) => {
    tx.objectStore('recordings').put(row);
    return () => hold(row);
  };
  try {
    await run('readwrite', work, ['recordings']);
  } catch (error) {
    letGo(id);
    throw error;
  }
  return id;
}

/**
 * Stores the next part of a take of this tab, with the length and the wave of all of it until now: whatever is
 * recovered later is consistent.
 */
export async function addPart(id, blob, { seconds, wave }) {
  const take = takes.get(id);
  if (!take) throw notHere(id);
  const number = take.parts;
  take.parts += 1;
  const grown = (row) => ({
    ...row,
    bytes: row.bytes + blob.size,
    // If this one had to be tried again, a later part may be there already.
    ...(seconds >= row.seconds && { seconds, wave }),
    ...(row.state === 'taking' && { touched: Date.now() }),
  });
  if (state === 'memory') {
    sounds.get(id).push(blob);
    hold(grown(rows.get(id)));
    return;
  }
  let row;
  const work = (tx) => {
    const recordings = tx.objectStore('recordings');
    const audio = tx.objectStore('audio');
    const there = audio.getKey([id, number]);
    recordings.get(id).onsuccess = ({ target }) => {
      row = target.result;
      // It is there if this is the second attempt and the first one had worked after all.
      if (!row || there.result) return;
      row = grown(row);
      audio.add(blob, [id, number]);
      recordings.put(row);
    };
    return () => row && hold(row);
  };
  await run('readwrite', work, ['recordings', 'audio']);
  if (!row) throw notHere(id);
}

/**
 * Gives a finished take its place: the current one of its script or, if there is one already, the one that waits. If
 * both are taken, or the script is gone, it gets a new script. It also brings back one that was thrown away.
 *
 * @param {object} [options]
 * @param {boolean} [options.cut] whether it ended by itself
 * @param {string} [options.insteadOf] the recording that may have taken the place of this one, if it was the current
 *   one: if it is still there, it waits again
 */
export async function keepTake(id, { cut = false, insteadOf } = {}) {
  await openRecordings();
  const kept = await place(id, rows.get(id)?.script, (row) => row && { ...row, cut }, { insteadOf });
  if (!kept) throw notHere(id);
  return { script: kept.script, recording: id, waiting: kept.state === 'waiting' };
}

/**
 * Lets go of a take of this tab that has no place, as if the tab had closed: it is recovered, or deleted if there is
 * almost nothing in it. If it can't be now, the line of the page says it, and undo.js tries again.
 *
 * @param {object} [options]
 * @param {boolean} [options.isPart] whether some of it could not be stored
 */
export function leaveTake(id, { isPart = false } = {}) {
  letGo(id);
  dropped.set(id, isPart);
  return recoverTakes();
}

/**
 * Waits until a take has its place, however long that is.
 *
 * @returns {Promise<boolean>} false if it is gone
 */
export function whenPlaced(id) {
  return new Promise((resolve) => {
    const look = () => {
      if (rows.has(id) && isLeft(rows.get(id))) return;
      stop();
      resolve(getRecording(id) !== null);
    };
    const stop = on('scripts', look);
    look();
  });
}

/** What a recording without a script is called. */
export function autoTitle(created) {
  const date = new Date(created).toLocaleDateString(getLang(), { day: 'numeric', month: 'short' });
  return t('rec.autoTitle', { date });
}

/**
 * A recording that comes from a file. It gets its place as a take does.
 *
 * @param {string | null} scriptId null to make a script with it
 * @param {object} file
 * @param {string} [file.title] what the script is called if it is a new one
 * @returns {Promise<Recording>} `script` may not be the one it was for
 */
export async function addRecording(scriptId, { title, blob, mime, seconds, wave, text, lang }) {
  await openRecordings();
  const id = newId();
  const row = { ...newRow({ id, script: scriptId, text, lang, mime }), source: 'file', seconds, wave, bytes: blob.size };
  const prepare = (_, tx) => {
    if (tx) tx.objectStore('audio').put(blob, [id, 0]);
    else sounds.set(id, [blob]);
    return row;
  };
  return place(id, scriptId, prepare, { title, size: blob.size });
}

/**
 * Stores whole scripts with their recordings, with their ids, places and dates: all of it or nothing.
 *
 * @param {{recording: Recording, audio: Blob}[]} recordings of these scripts
 */
export async function addWithRecordings(scripts, recordings) {
  await openRecordings();
  await addScripts(scripts, {
    stores: ['recordings', 'audio'],
    size: recordings.reduce((sum, { audio }) => sum + audio.size, 0),
    alsoWrite(tx) {
      for (const { recording, audio } of recordings) {
        tx.objectStore('recordings').add(recording);
        tx.objectStore('audio').add(audio, [recording.id, 0]);
      }
    },
  });
  // This tab does not hear what it writes itself, and in the state `memory` nothing was written.
  for (const { recording, audio } of recordings) {
    if (state === 'memory') sounds.set(recording.id, [audio]);
    hold(recording);
  }
  emit('scripts');
}

/**
 * Finishes the takes that nobody is recording any more. The ones that somebody threw away are for undo.js. A take that
 * another tab is still recording is looked at again when that tab lets go of its lock.
 */
export async function recoverTakes() {
  await finishLeft();
  tellUnplaced();
}

async function finishLeft() {
  // First the rows and then the locks: a tab that is recording had its lock before its row.
  await refreshRecordings();
  if (state !== 'ready') return;
  const left = [...rows.values()].filter((row) => isLeft(row) && !takes.has(row.id));
  if (left.length === 0) return;
  const locks = await heldLocks();
  const isHeld = ({ id }) => locks?.has(LOCK + id);
  // Without the sign: a date that has not come yet is from a clock that was wrong.
  const isOld = ({ touched }) => Math.abs(Date.now() - touched) > LONG_ENOUGH;
  // Of one with a lock only the locks can tell: it may be paused.
  const isAbandoned = (row) => dropped.has(row.id) || (row.locked ? locks !== null && !isHeld(row) : isOld(row));
  left.filter((row) => isHeld(row) && !dropped.has(row.id)).forEach(({ id }) => watch(id));
  for (const row of left.filter(isAbandoned)) {
    try {
      await recover(row);
    } catch (error) {
      if (!(error instanceof StoreError)) throw error; // it stays there, for the next time
      if (row.seconds >= SHORTEST) unplaced.add(row.id);
    }
  }
}

/** Tells the line of the page when what it has to say changes. Not each time it fails again. */
function tellUnplaced() {
  for (const id of unplaced) if (!rows.has(id) || !isLeft(rows.get(id))) unplaced.delete(id);
  if (unplacedCode() === toldCode) return;
  toldCode = unplacedCode();
  emit('storage', unsavedCode());
}

/** Its tab may have finished it, or thrown it away, since it was read: this looks again inside the transaction. */
async function recover({ id, script, seconds }) {
  if (seconds < SHORTEST) await erase([id], (row) => isLeft(row) && row.seconds < SHORTEST);
  else await place(id, script, (row) => row && isLeft(row) && { ...row, cut: true });
}

/** Looks again when a tab lets go of its lock: it may have closed. */
async function watch(id) {
  if (watched.has(id)) return;
  watched.add(id);
  try {
    await navigator.locks.request(LOCK + id, () => {});
  } catch {
    return; // the next tab that opens looks again
  } finally {
    watched.delete(id);
  }
  await recoverTakes();
}

// ---- changing ----

/** It never fails: if it can't be stored, it stays in memory and goes with the next change. */
export async function setSpeed(id, speed) {
  if (!rows.has(id)) return;
  speeds.set(id, speed);
  hold(rows.get(id));
  emit('scripts');
  await storeSpeeds();
}

/** The person knows now that it ended by itself. */
export function markSeen(id) {
  return changeRecordings([{ id, patch: { cut: false } }]);
}

/**
 * Changes all of them or none. It also fails if one is not there any more: the change of the others may only make
 * sense with it. If one gets a mark and leaves another waiting for nobody, that one becomes the current one.
 *
 * @param {{id: string, patch: object}[]} changes
 * @param {(stored: object[]) => boolean} [isRight] gets the rows as they are stored, in the same order, and says
 *   whether the change still makes sense. If it had to be tried again, they may have the change already
 */
export async function changeRecordings(changes, isRight = () => true) {
  if (changes.length === 0) return;
  await openRecordings();
  let problem;
  let changed;
  const apply = (found) => {
    const missing = changes.find((_, i) => !found[i]);
    problem = null;
    if (missing) problem = notHere(missing.id);
    else if (!isRight(found)) problem = new StoreError('notSaved', new Error('The recordings changed meanwhile'));
    changed = problem ? [] : changes.map(({ patch }, i) => ({ ...found[i], ...patch }));
  };
  if (state === 'memory') {
    apply(changes.map(({ id }) => rows.get(id)));
    changed.forEach(hold);
    for (const script of leftBy(changed)) {
      const heir = heirOf([...rows.values()].filter((row) => row.script === script));
      if (heir) hold(heir);
    }
  } else {
    await write((tx) => {
      const recordings = tx.objectStore('recordings');
      const asked = changes.map(({ id }) => recordings.get(id));
      asked.at(-1).onsuccess = () => {
        apply(asked.map(({ result }) => result));
        for (const row of changed) recordings.put(row);
        for (const script of leftBy(changed)) {
          recordings.index('script').getAll(script).onsuccess = ({ target: { result } }) => {
            const heir = heirOf(result);
            if (heir) recordings.put(heir);
            // All of them: if this is the second attempt, the first one may have made the heir already.
            changed.push(...result, ...(heir ? [heir] : []));
          };
        }
      };
      return () => changed.forEach(hold);
    });
  }
  if (problem) throw problem;
  for (const { id, deletedBy } of changed) if (deletedBy) letGo(id);
  emit('scripts');
}

/** The scripts that these rows, now with a mark, have left. */
function leftBy(changed) {
  return new Set(changed.filter(({ script, deletedBy }) => script && deletedBy).map(({ script }) => script));
}

/** The one that waits, as the current one, if there is no other. */
function heirOf(own) {
  const [only, another] = own.filter(isInPlace);
  return only?.state === 'waiting' && !another ? { ...only, state: 'current' } : null;
}

/**
 * Deletes recordings for good, if they still have the mark they were deleted with.
 *
 * @param {{id: string, deletedBy: string}[]} deletions as `deletedRecordings` gives them
 */
export async function purgeRecordings(deletions) {
  await openRecordings();
  const marks = new Map(deletions.map(({ id, deletedBy }) => [id, deletedBy]));
  await erase([...marks.keys()], (row) => row.deletedBy === marks.get(row.id));
}

/** Deletes the ones that are over, as they are at that moment. */
async function erase(ids, isOver) {
  if (state === 'memory') {
    ids.filter((id) => rows.has(id) && isOver(rows.get(id))).forEach(forget);
  } else {
    await write((tx) => {
      const recordings = tx.objectStore('recordings');
      const left = new Map();
      for (const id of ids) {
        recordings.get(id).onsuccess = ({ target: { result } }) => {
          if (!result) return;
          if (!isOver(result)) return left.set(id, result);
          recordings.delete(id);
          tx.objectStore('audio').delete(partsOf(id));
        };
      }
      return () => ids.forEach((id) => (left.has(id) ? hold(left.get(id)) : forget(id)));
    });
  }
  emit('scripts');
}

/**
 * Gives a recording its place. Another tab may have changed everything, or have done this already: what counts is
 * what there is inside the transaction.
 *
 * @param {string | null} script the one it was made for
 * @param {(row: object | undefined, tx?: IDBTransaction) => object} prepare gets the row that is stored, and returns
 *   the one to keep, or nothing to leave it as it is
 * @param {object} [options]
 * @param {string} [options.insteadOf] see `keepTake`
 * @param {string} [options.title] what the script is called if it gets a new one
 * @param {number} [options.size] how many bytes of sound this writes
 * @returns {Promise<Recording | null>} null if it was left
 */
async function place(id, script, prepare, { insteadOf, title, size } = {}) {
  // The script may be only in memory yet, or its own Undo: this stores what waits of it.
  if (script && (isBegunHere(script) || unsavedCode(script))) await updateScript(script, {}).catch(ignoreUnsaved);
  let kept = null;
  let home = null; // the script it is in
  let moved = null; // the one that waits again
  if (state === 'memory') {
    const row = rows.get(id);
    if (row && isInPlace(row)) return row;
    const ready = prepare(row);
    if (!ready) return null;
    const others = [...rows.values()].filter((each) => each.script === script);
    ({ kept, home, moved } = findPlace(ready, getScript(script), others, { insteadOf, title }));
    // Before anything that waits: another one that ends now has to see that this place is taken.
    hold(kept);
    if (moved) hold(moved);
    if (home.id === script) await updateScript(script, { lastMode: home.lastMode });
    else await addScripts([home]);
  } else {
    await write((tx) => {
      kept = null; // if this is the second attempt, what the first one found may not be true
      home = null;
      moved = null;
      const [scripts, recordings] = [tx.objectStore('scripts'), tx.objectStore('recordings')];
      recordings.get(id).onsuccess = ({ target: { result } }) => {
        if (result && isInPlace(result)) {
          kept = result;
          scripts.get(kept.script).onsuccess = ({ target }) => (home = target.result);
          if (insteadOf) recordings.get(insteadOf).onsuccess = ({ target }) => (moved = target.result);
          return;
        }
        const row = prepare(result, tx);
        if (!row) return;
        const settle = (stored, others) => {
          ({ kept, home, moved } = findPlace(row, stored, others, { insteadOf, title }));
          scripts.put(home);
          recordings.put(kept);
          if (moved) recordings.put(moved);
        };
        if (!row.script) return settle(null, []);
        const stored = scripts.get(row.script);
        recordings.index('script').getAll(row.script).onsuccess = ({ target }) => settle(stored.result, target.result);
      };
      return () => {
        if (kept) hold(kept);
        if (moved) hold(moved);
        if (home) noteStored(home);
      };
    }, size);
    if (!kept) return null;
    askToKeep();
  }
  letGo(id);
  emit('scripts');
  return kept;
}

/**
 * Where a recording goes. A script that is deleted is gone, also while it can be undone: the recording would go with
 * it when that ends.
 *
 * @param {Script | null} script the one it was made for
 * @param {Recording[]} others the ones of that script
 * @param {{insteadOf?: string, title?: string}} options see `place`
 * @returns {{kept: Recording, home: Script, moved: Recording | null}} `home` is the script it stays in, and `moved`
 *   the recording that leaves it its place. They have to be stored too
 */
function findPlace({ locked, touched, ...row }, script, others, { insteadOf, title }) {
  const kept = { ...row, deletedBy: null };
  const taken = others.filter(isInPlace);
  const free = ['current', 'waiting'].find((place) => !taken.some(({ state }) => state === place));
  if (script && !script.deletedBy && free) {
    // One that comes back leaves the script in the mode it was.
    const home = row.state === 'taking' ? { ...script, lastMode: 'ear' } : script;
    const heir = row.state === 'current' && taken.find(({ id }) => id === insteadOf);
    if (heir) return { kept: { ...kept, state: 'current' }, home, moved: { ...heir, state: 'waiting' } };
    return { kept: { ...kept, state: free }, home, moved: null };
  }
  const { text, lang } = row;
  const home = makeScript({ title: title || autoTitle(row.created), text, lang, lastMode: 'ear' });
  return { kept: { ...kept, script: home.id, state: 'current' }, home, moved: null };
}

// ---- the database ----

async function load() {
  let next = await openStore();
  if (next === 'ready') {
    try {
      await read();
      onOtherTabs(refreshRecordings);
    } catch {
      next = 'error';
    }
  }
  if (next === 'error') opening = null; // the next one that asks tries again
  const isNew = next !== state;
  state = next; // only now: while it tries again, the pages go on saying that it failed
  if (isNew) emit('scripts');
  if (state === 'ready') recoverTakes();
}

/** Takes the rows to memory. Returns whether any changed. */
async function read() {
  let changed = false;
  const work = (tx) => {
    const all = tx.objectStore('recordings').getAll();
    return () => {
      const before = asText();
      rows.clear();
      all.result.forEach(hold);
      changed = asText() !== before;
    };
  };
  await run('readonly', work, ['recordings']);
  return changed;
}

function asText() {
  return JSON.stringify([...rows.values()].sort((a, b) => (a.id < b.id ? -1 : 1)));
}

/** A change that the other tabs have to know. For `size`, see `transact`. */
async function write(work, size) {
  await run('readwrite', work, STORES, size);
  tellOtherTabs();
  storeSpeeds();
}

async function storeSpeeds() {
  if (state === 'memory') speeds.clear();
  if (speeds.size === 0) return;
  const sent = new Map(speeds);
  const work = (tx) => {
    const recordings = tx.objectStore('recordings');
    for (const [id, speed] of sent) {
      recordings.get(id).onsuccess = ({ target: { result } }) => result && recordings.put({ ...result, speed });
    }
    return () => {
      for (const [id, speed] of sent) if (speeds.get(id) === speed) speeds.delete(id);
    };
  };
  await run('readwrite', work, ['recordings']).then(tellOtherTabs, ignoreUnsaved);
}

/**
 * A transaction. Phones cut the connection of a page that was in the background, and a take can't end for that: then,
 * and only then, it is done once more. `work` has to give the same if the first time had worked after all.
 */
async function run(mode, work, stores, size) {
  try {
    await transact(mode, work, stores, size).catch((error) => {
      if (!isCut(error)) throw error;
      return transact(mode, work, stores, size);
    });
  } catch (error) {
    throw new StoreError(error.name === 'QuotaExceededError' ? 'space' : 'notSaved', error);
  }
  if (mode === 'readwrite') emit('storage', unsavedCode()); // there may be room now for what waits
}

// The database may open later than the first time it was asked.
on('storage', () => {
  if (state === 'error' && storeState() !== 'error') openRecordings();
});
// store.js deleted them from the database with their script.
on('purged', (scripts) => {
  for (const row of rows.values()) if (scripts.includes(row.script) && isInPlace(row)) forget(row.id);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) recoverTakes(); // it also reads what other tabs changed
});

// ---- small things ----

function newRow({ id, script, text, lang, mime }) {
  return {
    id,
    script,
    state: 'taking',
    source: null,
    mime,
    bytes: 0,
    seconds: 0,
    speed: 1,
    wave: null,
    text,
    lang,
    created: Date.now(),
    cut: false,
    deletedBy: null,
  };
}

/** Takes a row to memory, under a speed that waits. */
function hold(row) {
  rows.set(row.id, speeds.has(row.id) ? { ...row, speed: speeds.get(row.id) } : row);
}

function forget(id) {
  rows.delete(id);
  sounds.delete(id);
  speeds.delete(id);
  dropped.delete(id);
  letGo(id);
}

function letGo(id) {
  takes.get(id)?.release();
  takes.delete(id);
}

/** Neither deleted nor still being recorded. */
function isInPlace(row) {
  return row.state !== 'taking' && !row.deletedBy;
}

/** Nobody finished it nor threw it away. */
function isLeft(row) {
  return row.state === 'taking' && !row.deletedBy;
}

function notHere(id) {
  return new StoreError('notSaved', new Error(`There is no recording ${id}`));
}
