// Deleting a script or a recording, with Undo for as long as its message is on screen.
//
// The database keeps it meanwhile, with a mark, and the tab holds a lock with the name of that mark. If the tab
// closes, the browser lets go of the lock: that is how the next one that opens knows that nobody can undo it any
// more, and finishes the deletion.
//
// A script changes in memory at once, and what could not be stored waits there. A recording only changes when the
// database has it: whoever removes it is told if it fails, and an Undo that fails is tried again until it is stored.

import { emit, on } from './bus.js';
import { t } from './i18n.js';
import { newId } from './id.js';
import { askForLock, heldLocks } from './locks.js';
import {
  changeRecordings,
  deletedRecordings,
  getRecording,
  hasUnplaced,
  keepTake,
  openRecordings,
  purgeRecordings,
  recordingsOf,
  recoverTakes,
  refreshRecordings,
} from './recordings.js';
import {
  deletedScripts,
  EMPTIED,
  getScript,
  ignoreUnsaved,
  markDeleted,
  openStore,
  purgeDeleted,
  refresh,
  restoreDeleted,
  retry,
  StoreError,
  storeState,
  unsavedCode,
} from './store.js';
import { nameOf, shortened } from './text.js';
import { toastNow, undoToast } from './ui/toast.js';

const LOCK = 'reverb-undo-';
/** The mark when there is no lock: with the date, because there is no other way to know if it is over. */
const NO_LOCK = 'no-lock-';
const LONG_ENOUGH = 24 * 60 * 60 * 1000;

let lock = null; // `{name, held, release}`: `held` promises whether there is one
let users = 0; // deletions that need the lock
const offered = new Set(); // the scripts that Undo would bring back now
let inThisRun = 0; // how many were deleted since there was nothing to undo
const watched = new Set(); // the marks of other tabs that can still undo something
// The recordings whose Undo is not stored yet, as `{id, options, code, resolve, reject}`: `code` is why it failed.
const returning = new Set();
const unknown = new Set(); // how to go on, for each removal that may be stored or not: the database can't be read
let isReturning = false; // whether they are being stored now
let scriptsBack = Promise.resolve(); // ends when the scripts that came back were stored, or could not be
let trying = 0; // what is on its way to the database: deletions that finish, and recordings that get their place
let again = false; // whether there is a reason to try once more when that ends

// What can be deleted: which ones have a mark, how they go for good, and by id, the mark of the deletions that are
// over and could not be stored.
const SCRIPTS = { marked: deletedScripts, purge: purgeDeleted, unfinished: new Map() };
const RECORDINGS = { marked: deletedRecordings, purge: purgeRecordings, unfinished: new Map() };

/**
 * Whether this script is deleted and not gone yet. That is while Undo can bring it back, here or in another tab, and
 * also after it, until the deletion is finished: a tab may have closed, or the database may have failed. One that was
 * deleted before the database had it is not among the marked ones: only this tab knows of it.
 */
export function canComeBack(id) {
  return offered.has(id) || deletedScripts().some((script) => script.id === id);
}

/** Takes a script out of sight at once, and for good when it can no longer be undone. */
export function deleteScript(id) {
  return withMark(async (mark) => {
    const script = getScript(id);
    if (!script) return;
    const marking = markDeleted([id], mark).catch(ignoreUnsaved);
    SCRIPTS.unfinished.delete(id);
    await Promise.all([marking, offerUndo(id, mark, shortened(nameOf(script)))]);
  });
}

/** Why there are recordings that wait for the database: `space`, `notSaved`, or null if there are none. */
export function waitingCode() {
  return [...returning].find(({ code }) => code)?.code ?? (unknown.size > 0 ? 'notSaved' : null);
}

// For the three that follow, the promise ends when the recording is back or gone. If it could not even be put out of
// sight, it fails with a `StoreError`: nothing changed, and there is no message.

/** Removes a recording from its script. If it was the current one and another waits, that one takes its place. */
export function removeRecording(id) {
  return withMark(async (mark) => {
    await openRecordings();
    const removed = getRecording(id);
    if (!removed) return;
    await putAside(removed, null, mark, t('toast.recordingRemoved'));
  });
}

/**
 * Leaves a script with one of its two recordings.
 *
 * @param {'new' | 'current'} which the one that stays
 */
export function chooseTake(scriptId, which) {
  return withMark(async (mark) => {
    await openRecordings();
    const { current, waiting } = recordingsOf(scriptId);
    if (!current || !waiting) return;
    if (which === 'new') await putAside(current, waiting, mark, t('toast.takeReplaced'));
    else await putAside(waiting, current, mark, t('toast.takeKept'));
  });
}

/**
 * Throws away a take that was not kept. With Undo it is kept, as if it had been saved.
 *
 * @param {object} [options]
 * @param {boolean} [options.cut] whether its end is missing: if it comes back, it says so
 * @param {() => void} [options.onAside] it is out of sight, and its message is about to be shown
 */
export function discardTake(id, { cut = false, onAside = () => {} } = {}) {
  return withMark(async (mark) => {
    await storeMark(id, mark);
    onAside();
    await offerReturn(id, mark, t('toast.takeDiscarded'), { cut });
  });
}

/** Does something that needs a mark, with the lock that goes with it until it ends. */
async function withMark(work) {
  users += 1;
  try {
    // The lock comes first: a tab that opened between the two would take what has the mark for abandoned.
    lock ??= newLock();
    const { name, held } = lock;
    await work((await held) ? name : NO_LOCK + Date.now());
  } finally {
    users -= 1;
    if (users === 0) {
      lock.release();
      lock = null;
    }
  }
}

function newLock() {
  const name = newId();
  return { name, ...askForLock(LOCK + name) };
}

/** Shows the message. The promise ends when the script is back or gone, and the database knows. */
function offerUndo(id, mark, title) {
  if (offered.size === 0) inThisRun = 0;
  offered.add(id);
  inThisRun += 1;
  const text = inThisRun === 1 ? t('toast.deleted', { title }) : t('toast.deletedMany', { n: inThisRun });
  return new Promise((resolve, reject) => {
    const endWith = (work) => () => {
      offered.delete(id);
      return work().then(resolve, reject);
    };
    undoToast(text, {
      undo: endWith(() => bringBack(id, title)),
      expired: endWith(() => finish(SCRIPTS, stillMarked(SCRIPTS, [[id, mark]]))),
    });
  });
}

async function bringBack(id, title) {
  const restoring = restoreDeleted([id]).catch(ignoreUnsaved);
  scriptsBack = Promise.allSettled([scriptsBack, restoring]);
  if (offered.size === 0) toastNow(inThisRun === 1 ? t('toast.restored', { title }) : t('toast.undone'));
  await restoring;
  // If it did not fit, the database still has the mark, and only the lock keeps other tabs from acting on it.
  await untilSaved(id);
}

function untilSaved(id) {
  if (!unsavedCode(id)) return null;
  return new Promise((resolve) => {
    const stop = on('storage', () => {
      if (unsavedCode(id)) return;
      stop();
      resolve();
    });
  });
}

/**
 * Puts a recording out of sight, with its Undo.
 *
 * @param {Recording | null} stays the other one of its script, if it has to be there
 */
async function putAside(removed, stays, mark, text) {
  await storeMark(removed.id, mark, stays);
  // If another one waited, it is the current one now, also if this tab had not heard of it.
  const insteadOf = recordingsOf(removed.script).current?.id;
  await offerReturn(removed.id, mark, text, { cut: removed.cut, insteadOf });
}

/**
 * Marks a recording as removed. A write can be stored and seem to fail: then the removal goes on, or the mark would be
 * left without a lock and without Undo. While there is no way to know, it waits.
 */
async function storeMark(id, mark, stays = null) {
  const changes = [{ id, patch: { deletedBy: mark } }];
  if (stays) changes.push({ id: stays.id, patch: {} });
  // Another tab may have chosen the other one: between the two, both would go.
  const areThere = ([first, second]) =>
    !second ||
    (first.script === second.script && !second.deletedBy && (!first.deletedBy || first.deletedBy === mark));
  try {
    await changeRecordings(changes, areThere);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    while (!(await refreshRecordings())) {
      await new Promise((resolve) => {
        unknown.add(resolve);
        tellWaiting();
      });
    }
    tellWaiting();
    if (!deletedRecordings().some((each) => each.id === id && each.deletedBy === mark)) throw error;
  }
}

/** For the line of the page. This one does not listen to it: nothing was stored. */
function tellWaiting() {
  trying += 1;
  emit('storage', unsavedCode());
  trying -= 1;
}

/** Shows the message of a recording. The promise ends when it is back or gone. `options` are those of `keepTake`. */
function offerReturn(id, mark, text, options) {
  RECORDINGS.unfinished.delete(id);
  return new Promise((resolve, reject) => {
    const undo = () => {
      returning.add({ id, options, code: null, resolve, reject });
      return storeReturning();
    };
    undoToast(text, { undo, expired: () => finish(RECORDINGS, [{ id, deletedBy: mark }]).then(resolve, reject) });
  });
}

/**
 * Brings back the recordings whose Undo was pressed, one by one and after their scripts: each finds its place among
 * the ones that are there. The ones that can't be stored stay out of sight and wait, and the line of the page says it.
 */
async function storeReturning() {
  if (isReturning || returning.size === 0) return;
  isReturning = true;
  trying += 1;
  let problem = null; // what the person does not know yet
  let isAnyBack = false;
  await scriptsBack;
  for (const each of returning) {
    try {
      await keepTake(each.id, each.options);
      isAnyBack = true;
    } catch (error) {
      if (!(error instanceof StoreError)) {
        returning.delete(each);
        each.reject(error);
        continue;
      }
      const isKnown = await refreshRecordings();
      if (!isKnown || deletedRecordings().some(({ id }) => id === each.id)) {
        if (!each.code) problem = error.code;
        each.code = error.code;
        continue;
      }
      // It had worked after all, or there is nothing left to bring back.
      if (getRecording(each.id)) isAnyBack = true;
      else problem = 'recordingGone';
    }
    returning.delete(each);
    each.resolve();
  }
  isReturning = false;
  tellWaiting();
  if (problem) toastNow(t(`error.${problem}`));
  else if (isAnyBack) toastNow(t('toast.undone'));
  endTry();
}

/** Which of these deletions stand. Another tab may have written in the script, and even deleted it again. */
function stillMarked({ marked }, marks) {
  const wanted = new Map(marks);
  return marked().filter(({ id, deletedBy }) => wanted.get(id) === deletedBy);
}

/** Deletes them for good. What fails is tried again, here or in the next tab that opens. */
async function finish({ purge, unfinished }, deletions) {
  if (deletions.length === 0) return;
  trying += 1;
  try {
    await purge(deletions);
    again = true; // it made room
  } catch (error) {
    ignoreUnsaved(error);
    for (const { id, deletedBy } of deletions) unfinished.set(id, deletedBy);
  } finally {
    endTry();
  }
}

function endTry() {
  trying -= 1;
  if (trying === 0 && again) tryAgain();
}

/** Tries again what waits for the database, now or as soon as what is on its way ends. */
export function tryAgain() {
  again = trying > 0;
  if (!again) finishTheRest();
}

function finishTheRest() {
  for (const kind of [SCRIPTS, RECORDINGS]) {
    const deletions = stillMarked(kind, kind.unfinished);
    kind.unfinished.clear();
    finish(kind, deletions);
  }
  for (const goOn of unknown) goOn();
  unknown.clear();
  storeReturning();
  placeTheRest();
}

/** The takes that could not be given their place. */
async function placeTheRest() {
  if (!hasUnplaced()) return;
  trying += 1;
  try {
    await recoverTakes();
  } finally {
    endTry();
  }
}

// Something was stored, or not: there may be room now, and deleting makes some. It is not told apart because a
// deletion that was not stored is itself a problem. What this one tells does not count, or it would never end.
on('storage', () => {
  if (trying === 0) finishTheRest();
});
// The person may come back from making some, or from closing another tab.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  await Promise.all([retry(), refreshRecordings()]);
  if (storeState() !== 'ready') return;
  tryAgain();
  clearAbandoned();
});

/** Finishes the deletions of the tabs that are not there any more, and later those of the ones that still are. */
export async function clearAbandoned() {
  if ((await openStore()) === 'error') await untilOpen();
  await openRecordings();
  // First the marks and then the locks: a tab that is deleting something now had its lock before its mark.
  const kinds = [SCRIPTS, RECORDINGS].map((kind) => ({ kind, marked: kind.marked() }));
  const marks = new Set(kinds.flatMap(({ marked }) => marked.map(({ deletedBy }) => deletedBy)));
  if (marks.size === 0) return;
  const locks = await heldLocks();
  const isOver = (mark) => {
    if (mark === EMPTIED) return true;
    // Without the sign: a date that has not come yet is from a clock that was wrong.
    if (mark.startsWith(NO_LOCK)) return Math.abs(Date.now() - Number(mark.slice(NO_LOCK.length))) > LONG_ENOUGH;
    return locks !== null && !locks.has(LOCK + mark);
  };
  for (const mark of marks) if (locks?.has(LOCK + mark) && mark !== lock?.name) watch(mark);
  await Promise.all(kinds.map(({ kind, marked }) => finish(kind, marked.filter(({ deletedBy }) => isOver(deletedBy)))));
}

/** Looks again when a tab lets go of its lock: it may have closed. */
async function watch(mark) {
  if (watched.has(mark)) return;
  watched.add(mark);
  try {
    await navigator.locks.request(LOCK + mark, () => {});
  } catch {
    return; // the next tab that opens looks again
  } finally {
    watched.delete(mark);
  }
  await Promise.all([refresh(), refreshRecordings()]);
  await clearAbandoned();
}

function untilOpen() {
  return new Promise((resolve) => {
    const stop = on('storage', () => {
      if (storeState() === 'error') return;
      stop();
      resolve();
    });
  });
}
