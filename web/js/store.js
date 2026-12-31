// The scripts, kept in this browser. Their recordings are in recordings.js.
//
// All of them are also in memory, so the screens read them at once. A change goes to memory first and waits
// in `unsaved` until the database has it: if a write fails, nothing is lost while the page is open, and the
// next write of that script takes everything that was waiting.
//
// Another tab can have newer values than this one. So a write reads the script again and changes only the
// fields it was asked to, within one transaction, and memory takes what comes out of it. Between two changes
// the last one wins, but one that failed and is tried again is not the last any more: see `combine`.

import { emit } from './bus.js';
import { isThere, partsOf, transact } from './database.js';
import {
  adoptDraft,
  claimDrafts,
  dropDraft,
  fingerprint,
  putDraft,
  readDraft,
  settleDraft,
  takeLeftDrafts,
  WORDS,
} from './drafts.js';
import { t } from './i18n.js';
import { newId } from './id.js';
import { getSettings } from './settings.js';
import { onOtherTabs, tellOtherTabs } from './tabs.js';

/** The fields of a script besides `id`, with the values of a new one. */
const NEW_SCRIPT = {
  title: '',
  text: '',
  lang: 'en',
  langSet: false, // whether the person chose the language
  lastMode: null,
  created: 0, // dates, in milliseconds
  edited: 0,
  opened: 0,
};

/** What makes a version of a script, and goes with it to its copy. */
const VERSION = [...WORDS, 'lang', 'langSet', 'edited'];

/** What is noted when a script is opened. Without it nobody loses anything: it waits, and gives no warning. */
const VISIT = ['opened', 'lastMode'];

/**
 * The mark of a new script that ended up empty when Edit was left. That has no Undo, and the person did not ask to
 * delete anything: it stays if it has a recording.
 */
export const EMPTIED = 'empty';

/** A change that is not on this device. `script` is how it is in memory, when it is about one script. */
export class StoreError extends Error {
  constructor(code, cause) {
    super(`Not saved: ${cause.message}`, { cause });
    this.name = 'StoreError';
    this.code = code; // 'space' | 'notSaved'
    this.script = null;
  }
}

/**
 * For the `catch` of a change that may not be stored, when there is nothing to do about it there: it is tried again,
 * or the line of the page says it. Any other error goes on.
 */
export function ignoreUnsaved(error) {
  if (!(error instanceof StoreError)) throw error;
}

let opening = null;
let state = 'loading'; // then 'ready', 'memory' (this browser keeps nothing) or 'error' (it would not open)
let openingError = null; // in the state `error`, why
let retrying = null;
let askedToKeep = false;

// In here a script also has `deletedBy`: the tab that deleted it and can still undo it, or null.
const scripts = new Map();
const begun = new Set(); // the ones that were new in this visit
const gone = new Map(); // the ones that were here and are not in the database any more
const known = new Map(); // each script as this tab last saw it in the database
// By script, its fields that wait, each as `{value, base, failed}`: the script as it was known to be stored when
// the change was made (null if it was not), and whether a write of it failed already.
const unsaved = new Map();
const copies = new Map(); // by script, the last copy made of it: `{to, turn}`
// By script, the id for the copy of the conflict it is in: a write that seemed to fail may have made it already.
const copyIds = new Map();
// By script and word, the fingerprints of what this tab sent since it last saw it stored. The database may have any
// of them already, and a draft typed after them is no conflict.
const sentWords = new Map();
let turn = 0; // counts changes and copies, to know which came first
const failed = new Map(); // by script, the code of its last write, if it failed
const meta = new Map();
const unsavedMeta = new Map();

/**
 * Reads what is saved. Asking again gives the same answer.
 *
 * @returns {Promise<'ready' | 'memory' | 'error'>} `memory` if this browser keeps nothing, `error` if there is
 *   something saved and it would not open. The app works in all three
 */
export function openStore() {
  if (!opening) {
    claimDrafts();
    opening = load();
    document.addEventListener('visibilitychange', () => {
      // Another tab may have written, or the person may come back from making space.
      if (!document.hidden) retry();
    });
  }
  return opening;
}

/** The answer of `openStore`, or `loading` until there is one. */
export function storeState() {
  return state;
}

/** In the state `error`, why: `space`, or `load` for anything else. */
export function openingCode() {
  if (state !== 'error') return null;
  return openingError.name === 'QuotaExceededError' ? 'space' : 'load';
}

/**
 * Why there are changes that are only in this page: `space`, `notSaved`, or null if there are none.
 *
 * @param {string} [id] to ask about a single script
 */
export function unsavedCode(id) {
  return (id === undefined ? [...failed.values()].at(-1) : failed.get(id)) ?? null;
}

/** All the scripts, in no order in particular. */
export function allScripts() {
  return [...scripts.values()].filter((script) => !script.deletedBy).map(withoutMark);
}

/** Whether a script was new in this visit: then no tab that closed has a draft of it. */
export function isBegunHere(id) {
  return begun.has(id);
}

export function getScript(id) {
  const script = scripts.get(id);
  return script && !script.deletedBy ? withoutMark(script) : null;
}

/** @param {object} [fields] any of them; the script always gets an id of its own */
export async function createScript(fields = {}) {
  return changeOne(enter(fields), {});
}

/** A new script that is only in memory, to have it at once. Its first change stores all of it. */
export function startScript(fields = {}) {
  const id = enter(fields);
  emit('scripts');
  return getScript(id);
}

function enter(fields) {
  const { id, ...values } = makeScript(fields);
  hold(id, values);
  begun.add(id);
  return id;
}

/** A whole script, with an id of its own, that is nowhere yet. */
export function makeScript(fields) {
  const now = Date.now();
  const { id: _, ...given } = fields;
  checkNames(given);
  const defaults = { ...NEW_SCRIPT, lang: getSettings().lang, created: now, edited: now, opened: now };
  return { ...defaults, ...given, id: newId(), deletedBy: null };
}

/**
 * Puts a change in memory, where it waits for a write.
 *
 * @param {object} [recovered] for a change that comes from a draft: the `base` it was made on
 */
function hold(id, patch, recovered) {
  scripts.set(id, { ...(scripts.get(id) ?? gone.get(id) ?? { id }), ...patch });
  gone.delete(id);
  if (!unsaved.has(id)) unsaved.set(id, new Map());
  note(unsaved.get(id), patch, recovered ? recovered.base : (known.get(id) ?? null), Boolean(recovered));
  noteSent(id, patch);
}

function noteSent(id, patch) {
  if (!hasWords(patch)) return;
  if (!sentWords.has(id)) sentWords.set(id, { title: new Set(), text: new Set() });
  for (const name of WORDS) if (name in patch) sentWords.get(id)[name].add(fingerprint(patch[name]));
}

/**
 * Keeps what is being typed where it survives if the browser closes before the database has it.
 *
 * @param {object} draft the `id`, the fields that changed and when they were `edited`
 */
export function keepDraft({ id, ...fields }) {
  const { id: _, text, ...rest } = withoutMark(scripts.get(id) ?? gone.get(id));
  const over = {};
  for (const name of WORDS.filter((each) => each in fields)) {
    const waiting = unsaved.get(id)?.get(name);
    // The same words that `combine` would compare with the stored ones.
    const base = (waiting?.failed ? waiting.base : known.get(id))?.[name];
    over[name] = [...new Set([...(base === undefined ? [] : [fingerprint(base)]), ...(sentWords.get(id)?.[name] ?? [])])];
  }
  putDraft(id, { ...fields, over, rest });
}

/**
 * Changes only the fields in `patch`. Writing in a script that another tab deleted brings it back: what the
 * person is typing comes first. Any other change leaves it deleted.
 *
 * @returns {Promise<Script>} the script that has the change now. It can be another one: if this tab had text that
 *   could not be stored, and another tab stored a newer one meanwhile, what was written here is in a copy.
 *   `copied` tells it too, as `{from, to}`, in the same turn in which it happens
 */
export async function updateScript(id, patch) {
  checkNames(patch);
  return changeOne(id, hasWords(patch) ? { ...patch, deletedBy: null } : patch);
}

/**
 * Stores whole scripts, with their ids and dates: all of them or, if something fails, none. Unlike the other
 * changes, one that fails does not stay in memory either. It never takes the place of a script that is here.
 *
 * @param {object} [options] what goes with them, all or nothing too. Not used in the state `memory`
 * @param {string[]} [options.stores] the other stores of the database it writes in
 * @param {(tx: IDBTransaction) => void} [options.alsoWrite]
 * @param {number} [options.size] how many bytes of sound that writes
 */
export async function addScripts(list, { stores = [], alsoWrite = () => {}, size = 0 } = {}) {
  const added = list.map((script) => ({ ...script, deletedBy: null }));
  const enter = () => added.forEach((script) => remember(script.id, script));
  await openStore();
  if (state === 'memory') {
    if (added.some(({ id }) => scripts.has(id))) throw failure(new Error('One of them is already here'));
    enter();
  } else {
    const work = (tx) => {
      for (const script of added) tx.objectStore('scripts').add(script);
      alsoWrite(tx);
      return enter;
    };
    await write(work, { stores, size });
    askToKeep();
  }
  emit('scripts');
}

/** Takes to memory a script as recordings.js left it in the database. Whoever calls this tells it. */
export function noteStored(script) {
  remember(script.id, script);
}

/** Puts scripts out of sight. They stay in the database, with the name of the tab that can undo it. */
export function markDeleted(ids, tabId) {
  return change(ids, { deletedBy: tabId });
}

export function restoreDeleted(ids) {
  return change(ids, { deletedBy: null });
}

/**
 * Deletes scripts for good, with the recordings in them, if they still have the mark they were deleted with. One that
 * was written in meanwhile stays, and one that another tab deleted again waits for the Undo of that tab. For the ones
 * that ended up empty, see `EMPTIED`.
 *
 * @param {{id: string, deletedBy: string}[]} deletions as `deletedScripts` gives them
 */
export async function purgeDeleted(deletions) {
  await openStore();
  /** The deletion is over, and with it what this tab had waiting. Not if it was written in since: then it is back. */
  const finish = (id, stored) => {
    if (unsaved.get(id)?.get('deletedBy')?.value !== null) {
      unsaved.delete(id);
      failed.delete(id);
      copyIds.delete(id);
      sentWords.delete(id);
      dropDraft(id);
    }
    return remember(id, stored);
  };
  if (state === 'memory') {
    const over = deletions.filter(({ id, deletedBy }) => scripts.get(id)?.deletedBy === deletedBy).map(({ id }) => id);
    over.forEach((id) => finish(id));
    emit('purged', over);
    return;
  }
  let changed = false;
  let over = [];
  const work = (tx) => {
    const rows = tx.objectStore('scripts');
    const recordings = tx.objectStore('recordings');
    const kept = new Map();
    for (const { id, deletedBy } of deletions) {
      rows.get(id).onsuccess = ({ target: { result } }) => {
        const { script } = combine(id, result, unsaved.get(id));
        if (script?.deletedBy !== deletedBy) {
          kept.set(id, result);
          return;
        }
        recordings.index('script').getAll(id).onsuccess = ({ target }) => {
          // Not the one that somebody is recording now, nor one that has an Undo of its own: when it is kept, it gets
          // a script of its own.
          const own = target.result.filter((recording) => recording.state !== 'taking' && !recording.deletedBy);
          if (deletedBy === EMPTIED && own.length > 0) {
            kept.set(id, { ...script, deletedBy: null });
            rows.put(kept.get(id));
            return;
          }
          rows.delete(id);
          for (const recording of own) {
            recordings.delete(recording.id);
            tx.objectStore('audio').delete(partsOf(recording.id));
          }
        };
      };
    }
    return () => {
      for (const { id } of deletions) changed = finish(id, kept.get(id)) || changed;
      over = deletions.map(({ id }) => id).filter((id) => !kept.get(id));
    };
  };
  await write(work, { stores: ['recordings', 'audio'] });
  emit('purged', over);
  if (changed) emit('scripts');
  emit('storage', unsavedCode());
}

/** @returns {{id: string, deletedBy: string}[]} */
export function deletedScripts() {
  return [...scripts.values()].filter((script) => script.deletedBy).map(({ id, deletedBy }) => ({ id, deletedBy }));
}

/**
 * Reads again what other tabs may have changed. If it can't, what is in memory stays.
 *
 * @returns {Promise<boolean>} whether memory has all that was stored when this was asked, under the changes of this
 *   tab that could not be stored yet
 */
export async function refresh() {
  if ((await openStore()) !== 'ready') return state === 'memory';
  try {
    if (await read()) emit('scripts');
    return true;
  } catch {
    // The connection is new for the next one, and the next write tells if there is a problem.
    return false;
  }
}

/** Opens the database again if it had not, and stores what could not be stored. The events tell how it went. */
export function retry() {
  retrying ??= tryAgain().finally(() => (retrying = null));
  return retrying;
}

/** Something else to keep, such as the date of the last backup. */
export function getMeta(key) {
  return meta.get(key) ?? null;
}

export async function setMeta(key, value) {
  meta.set(key, value);
  unsavedMeta.set(key, { value });
  await save([]);
}

// ---- changing ----

/** The change of a single script. The answer is the script that has it. */
async function changeOne(id, patch) {
  const started = (turn += 1);
  let at = id;
  const follow = () => {
    const copy = copies.get(id);
    if (hasWords(patch) && copy?.turn > started) at = copy.to;
  };
  const latest = () => withoutMark(scripts.get(at) ?? gone.get(at));
  try {
    try {
      await change([id], patch);
    } catch (error) {
      follow();
      if (at === id) throw error;
    }
    follow();
    if (at !== id && unsaved.has(at)) await save([at]);
  } catch (error) {
    if (error instanceof StoreError) error.script = latest();
    throw error;
  }
  return latest();
}

/** Whether there is something to read in it. */
function hasText({ title = '', text = '' }) {
  return title.trim() !== '' || text.trim() !== '';
}

function hasWords(patch) {
  return WORDS.some((name) => name in patch);
}

async function change(ids, patch) {
  for (const id of ids) if (!scripts.has(id) && !gone.has(id)) throw new Error(`There is no script ${id}`);
  const present = ids.filter((id) => scripts.has(id) || patch.deletedBy === null);
  if (present.length === 0) return;
  for (const id of present) {
    hold(id, patch);
    // Words that come from elsewhere, such as a new name, take the place of the ones that were typed. The same
    // words are left alone: writing them again could not fit, and lose them.
    const draft = readDraft(id) ?? {};
    const others = WORDS.filter((name) => name in patch && name in draft && patch[name] !== draft[name]);
    if (others.length > 0) keepDraft({ id, ...Object.fromEntries(others.map((name) => [name, patch[name]])) });
  }
  const saving = save(present);
  emit('scripts');
  await saving;
}

function note(waiting, patch, base, failed = false) {
  for (const [name, value] of Object.entries(patch)) {
    const before = waiting.get(name);
    // Text typed over text that failed is still a version of what was stored back then.
    const goesOn = before?.failed && hasWords(patch) && (WORDS.includes(name) || name === 'deletedBy');
    waiting.set(name, goesOn ? { ...before, value } : { value, base, failed });
  }
}

/** Stores everything that waits of these scripts, and of `meta`. */
async function save(ids) {
  await openStore();
  if (state !== 'memory') return store(ids);
  for (const id of ids) unsaved.delete(id);
  unsavedMeta.clear();
}

async function store(ids) {
  let changed = false;
  const made = [];
  await write((tx) => {
    const rows = tx.objectStore('scripts');
    const results = new Map();
    for (const id of new Set(ids)) {
      rows.get(id).onsuccess = ({ target: { result } }) => {
        // What waits now, not when this was asked: the write before this one may have settled it.
        const sent = new Map(unsaved.get(id));
        const { script, lost } = combine(id, result, sent);
        // While its own deletion can be undone there is no copy: the text waits to see how that ends.
        const onHold = lost !== null && script.deletedBy !== null && script.deletedBy === sent.get('deletedBy')?.value;
        const copy = lost && !onHold ? copyOf(id, script, lost) : null;
        if (script && sent.size > 0) rows.put(script);
        if (copy) rows.put(copy);
        results.set(id, { sent, script, lost, onHold, copy });
      };
    }
    const sentMeta = new Map(unsavedMeta);
    for (const [key, { value }] of sentMeta) tx.objectStore('meta').put(value, key);
    return () => {
      for (const [key, holder] of sentMeta) if (unsavedMeta.get(key) === holder) unsavedMeta.delete(key);
      for (const [id, result] of results) {
        settle(id, result);
        if (!result.onHold) copyIds.delete(id);
        if (result.copy) made.push({ from: id, to: result.copy.id });
        if (result.copy) dropDraft(id);
        else if (result.script) settleDraft(id, [result.script, ...(result.onHold ? [] : [valuesOf(result.sent)])]);
        changed = remember(id, result.script) || result.copy !== null || changed;
      }
    };
  }, { ids });
  for (const copy of made) emit('copied', copy);
  if (changed && state !== 'loading') emit('scripts'); // `load` tells it, once all the drafts are taken
  emit('storage', unsavedCode());
  // Something typed while the copy was being made. If it fails, the line says so.
  for (const { to } of made) if (unsaved.has(to)) save([to]).catch(() => {});
  if (ids.length > 0) askToKeep();
}

/** After a write: what it stored waits no more. What changed since then goes on, on top of what is stored now. */
function settle(id, { sent, script, lost, onHold, copy }) {
  failed.delete(id);
  sentWords.delete(id);
  const waiting = unsaved.get(id);
  if (!waiting) return;
  const held = (name) => onHold && VERSION.includes(name);
  for (const [name, holder] of sent) if (waiting.get(name) === holder && !held(name)) waiting.delete(name);
  if (copy) moveToCopy(id, copy, lost, waiting);
  for (const [name, holder] of waiting) if (!held(name)) Object.assign(holder, { base: script, failed: false });
  if (waiting.size === 0) unsaved.delete(id);
  noteSent(id, valuesOf(waiting));
}

/** Takes a new copy to memory, with what was typed in the script while the copy was being made. */
function moveToCopy(id, copy, lost, waiting) {
  turn += 1;
  copies.set(id, { to: copy.id, turn });
  known.set(copy.id, copy);
  const later = {};
  for (const [name, { value }] of waiting) {
    if (!VERSION.includes(name)) continue;
    waiting.delete(name);
    // Against `lost`, because the copy has another title: only one typed since then takes its place.
    if (!Object.is(value, lost[name])) later[name] = value;
  }
  if (hasWords(later) && waiting.get('deletedBy')?.value === null) waiting.delete('deletedBy');
  scripts.set(copy.id, { ...copy, ...later });
  if (Object.keys(later).length === 0) return;
  unsaved.set(copy.id, new Map());
  note(unsaved.get(copy.id), later, copy);
  noteSent(copy.id, later);
}

/**
 * What a script is once the changes that wait are put on top of what is stored.
 *
 * A new change wins. One that failed is older than anything another tab stored since: it only goes on top of
 * what is still as it was then. If both changed the same words, the stored ones stay.
 *
 * @returns {{script: Script | null, lost: object | null}} `script` is null if it was deleted and the changes do
 *   not bring it back; `lost` is the version of this tab, when it could not go on top
 */
function combine(id, stored, waiting = new Map()) {
  const changedWords = WORDS.filter((name) => {
    const change = waiting.get(name);
    return change && !Object.is(change.value, change.base?.[name]);
  });
  if (!stored) {
    if (!bringsBack(waiting.get('deletedBy'), changedWords.length > 0)) return { script: null, lost: null };
    return { script: { ...(scripts.get(id) ?? gone.get(id)), ...valuesOf(waiting) }, lost: null };
  }

  const beaten = changedWords.find((name) => {
    const { value, base, failed } = waiting.get(name);
    return failed && !Object.is(stored[name], base?.[name]) && !Object.is(stored[name], value);
  });
  const script = { ...stored };
  for (const [name, change] of waiting) {
    if (beaten && VERSION.includes(name)) continue;
    // Words that are as they were change nothing: another tab may have stored newer ones.
    if (WORDS.includes(name) && change.base && Object.is(change.value, change.base[name])) continue;
    script[name] = change.failed ? replay(name, change, stored, changedWords.length > 0 && !beaten) : change.value;
  }
  if (!beaten) return { script, lost: null };
  const { base } = waiting.get(beaten);
  const mine = (name) => (waiting.has(name) ? waiting.get(name).value : (base ?? stored)[name]);
  return { script, lost: Object.fromEntries(VERSION.map((name) => [name, mine(name)])) };
}

/** Whether a change brings back a script that is not in the database any more. */
function bringsBack(mark, withWords) {
  if (mark?.value !== null) return false;
  // An old one does if it is a new script, if it has words that are nowhere else, or if it is an Undo of this
  // tab and another one finished the deletion. Otherwise the deletion came later.
  return !mark.failed || !mark.base || withWords || Boolean(mark.base.deletedBy);
}

/** The value of a field after a change that had failed. */
function replay(name, { value, base }, stored, withWords) {
  if (name === 'deletedBy' && value !== null) {
    const writtenSince = base && [...WORDS, 'edited'].some((each) => !Object.is(stored[each], base[each]));
    return stored.deletedBy || writtenSince ? stored.deletedBy : value;
  }
  if (name === 'deletedBy' && withWords) return null;
  if (Object.is(stored[name], base?.[name])) return value;
  return name === 'edited' || name === 'opened' ? Math.max(stored[name], value) : stored[name];
}

function copyOf(id, script, version) {
  const title = t('script.copyTitle', { title: version.title || t('common.untitled') });
  const copy = { ...script, ...version, title, deletedBy: null };
  if (!copyIds.has(id)) {
    const noted = readDraft(id)?.copy;
    const made = known.get(noted);
    const isFree = noted && (!made || WORDS.every((name) => made[name] === copy[name]));
    copyIds.set(id, isFree ? noted : newId());
  }
  return { ...copy, id: copyIds.get(id) };
}

/** Takes to memory what the database has. Returns whether that changed anything. */
function remember(id, stored) {
  if (stored) known.set(id, stored);
  const before = scripts.get(id);
  const { script, lost } = combine(id, stored, unsaved.get(id));
  if (script) {
    scripts.set(id, { ...script, ...lost }); // the person goes on seeing what they wrote
    gone.delete(id);
  } else if (before) {
    scripts.delete(id);
    gone.set(id, before);
  }
  return !isSame(before, scripts.get(id));
}

function isSame(a, b) {
  if (!a || !b) return !a && !b;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((name) => Object.is(a[name], b[name]));
}

/** Asks the browser, once per visit, not to erase the data when the device runs short of space. */
export async function askToKeep() {
  if (askedToKeep || !navigator.storage?.persist) return;
  askedToKeep = true;
  try {
    if (await navigator.storage.persisted()) return;
    // Firefox passes the question on to the person: they get it only once.
    if (/firefox/i.test(navigator.userAgent)) {
      if (getMeta('askedToKeep')) return;
      await setMeta('askedToKeep', true);
    }
    await navigator.storage.persist();
  } catch {
    // Whatever goes wrong, everything works the same without it.
  }
}

// ---- reading and writing ----

async function load() {
  let before = [state, openingCode()].join();
  try {
    await read();
    onOtherTabs(refresh);
    // Also when it is not the first time: what comes now is for a database that works.
    state = 'loading';
    before = null;
    await takeLeftDrafts(takeDraft);
    state = 'ready';
  } catch (error) {
    openingError = error;
    state = (await isThere(error)) ? 'error' : 'memory';
    if (state === 'memory') failed.clear();
  }
  if ([state, openingCode()].join() !== before) emit('scripts');
  emit('storage', unsavedCode());
  return state;
}

/**
 * Stores what a tab that closed had typed and did not store. It is a change that had failed, like any other: it
 * goes on top of the words it was typed over and, if they are not those any more, to a copy.
 */
async function takeDraft({ id, tab, over, rest, copy, ...fields }) {
  // One change at a time. What waits here goes first, and the draft stays for the next time the app opens.
  if (unsaved.has(id) || readDraft(id)) return;
  const stored = scripts.has(id) ? known.get(id) : null;
  for (const name of WORDS) if (stored && Object.is(fields[name], stored[name])) delete fields[name];
  // Words that are nowhere else bring back a deleted script. If they go to a copy, it stays deleted: see `replay`.
  const base = stored && { ...stored, deletedBy: null };
  for (const name of WORDS) {
    const isAsItWas = !stored || !(name in fields) || over?.[name]?.includes(fingerprint(stored[name]));
    if (!isAsItWas) base[name] = undefined; // other words, whichever they were
  }
  // Only now: with a damaged `over` it fails before this, and the draft stays where it was.
  adoptDraft({ id, tab });
  if (stored ? !hasWords(fields) : !hasText(fields)) return dropDraft(id);
  const edited = Math.max(fields.edited, stored?.edited ?? 0);
  const whole = stored ? {} : { ...NEW_SCRIPT, created: edited, opened: edited, ...rest };
  hold(id, { ...whole, ...fields, edited, deletedBy: null }, { base });
  try {
    await store([id]);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error; // it waits, and the line of its page says it
  }
}

async function tryAgain() {
  if (state === 'error') opening = load();
  if ((await openStore()) !== 'ready') return;
  // One by one: if a long script does not fit, the others still can.
  await Promise.allSettled([...failed.keys()].map((id) => save([id])));
  await refresh();
}

/** Takes everything to memory. Returns whether any script changed. */
async function read() {
  let changed = false;
  await transact('readonly', (tx) => {
    const rows = tx.objectStore('scripts').getAll();
    const keys = tx.objectStore('meta').getAllKeys();
    const values = tx.objectStore('meta').getAll();
    return () => {
      const stored = new Map(rows.result.map((script) => [script.id, script]));
      for (const id of new Set([...stored.keys(), ...scripts.keys()])) {
        changed = remember(id, stored.get(id)) || changed;
      }
      meta.clear();
      keys.result.forEach((key, i) => meta.set(key, values.result[i]));
      for (const [key, { value }] of unsavedMeta) meta.set(key, value);
    };
  });
  return changed;
}

/**
 * A transaction that changes something. `ids` are the scripts that go on waiting if it fails, and `stores`, what it
 * uses besides the usual ones. For `size`, see `transact`.
 */
async function write(work, { ids = [], stores = [], size = 0 } = {}) {
  try {
    if (state === 'error') throw openingError;
    await transact('readwrite', work, ['scripts', 'meta', ...stores], size);
  } catch (error) {
    throw failure(error, ids);
  }
  tellOtherTabs();
}

function failure(cause, ids = []) {
  const error = new StoreError(cause.name === 'QuotaExceededError' ? 'space' : 'notSaved', cause);
  for (const id of ids) {
    if (!unsaved.has(id)) continue;
    if (error.code === 'notSaved' && [...unsaved.get(id).keys()].every((name) => VISIT.includes(name))) failed.delete(id);
    else failed.set(id, error.code);
    for (const change of unsaved.get(id).values()) change.failed = true;
  }
  emit('storage', error.code);
  return error;
}

// ---- small things ----

function valuesOf(waiting) {
  return Object.fromEntries([...waiting].map(([name, { value }]) => [name, value]));
}

function withoutMark({ deletedBy, ...script }) {
  return script;
}

function checkNames(fields) {
  for (const name of Object.keys(fields)) if (!(name in NEW_SCRIPT)) throw new TypeError(`A script has no ${name}`);
}
