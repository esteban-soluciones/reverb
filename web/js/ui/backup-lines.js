// Saving a backup and restoring one, from Settings. One thing at a time, and it goes on if the person leaves the
// page: then the answer comes as a message.

import { NewerBackup, backupName, beginsLikeBackup, makeBackup, newScripts, readBackup } from '../backup.js';
import { emit, on } from '../bus.js';
import { h, icon } from '../dom.js';
import { pickFile, saveFile } from '../files.js';
import { daysAgo, t, tn } from '../i18n.js';
import { currentRoute, whileHere } from '../navigation.js';
import {
  addWithRecordings,
  allRecordings,
  audioOf,
  getRecording,
  recordingsOf,
  refreshRecordings,
} from '../recordings.js';
import {
  StoreError,
  allScripts,
  getMeta,
  ignoreUnsaved,
  openingCode,
  refresh,
  retry,
  setMeta,
  storeState,
} from '../store.js';
import { MAX_BYTES } from '../zip.js';
import { linkLine } from './controls.js';
import { toast, toastNow } from './toast.js';

/** In `meta`, the date of the last backup. */
const LAST = 'lastBackup';
/** Less could not be read. It also lets the page show it before a big backup keeps it busy. */
const NOTICEABLE = 400;

let working = null; // 'backup' or 'restore'
let problem = null; // why the last one could not be: the end of an `error.` text

export function backupLines() {
  const picker = pickFile('.zip,.json,application/zip,application/json', (file) =>
    run('restore', () => restoreBackup(file)),
  );
  const save = linkLine(t('settings.backup'), saveWords(), () => canSave() && run('backup', saveBackup), 'backup');
  const restore = linkLine(t('settings.restore'), restoreWords(), () => !working && picker.click(), 'restore');

  function paint() {
    show(save, saveWords(), canSave());
    show(restore, restoreWords(), !working);
  }

  paint();
  for (const event of ['backup', 'scripts', 'storage']) whileHere(on(event, paint));
  return [save, restore, picker];
}

function show(line, words, isOn) {
  line.querySelector('small').textContent = words;
  line.setAttribute('aria-disabled', String(!isOn)); // not `disabled`: it would lose the focus
}

/** Why the last one could not be, for as long as the person is on the page. */
export function backupProblem() {
  const note = h('div', { class: 'note warn', role: 'alert' });
  const paint = () => note.replaceChildren(...(problem ? [icon('alert'), h('p', null, problemText())] : []));
  paint();
  whileHere(
    on('backup', () => {
      paint();
      if (problem) note.scrollIntoView({ block: 'nearest' });
    }),
  );
  return note;
}

function problemText() {
  // The one that every page says when the scripts would not open is in two parts.
  return problem === 'load' ? `${t('error.load.title')}. ${t('error.load.body')}` : t(`error.${problem}`);
}

export function forgetBackupProblem() {
  problem = null;
}

/** Without the scripts that would not open, a backup would lack them and not say it. */
function canSave() {
  return !working && ['ready', 'memory'].includes(storeState()) && allScripts().length > 0;
}

function saveWords() {
  const state = storeState();
  if (working === 'backup') return t('settings.backup.working');
  if (state === 'loading') return t('common.loading');
  if (state === 'error') return t('error.load.title');
  if (allScripts().length === 0) return t('settings.backup.empty');
  const last = getMeta(LAST);
  return t('settings.backup.desc', { when: last === null ? t('date.never') : daysAgo(last) });
}

function restoreWords() {
  return t(working === 'restore' ? 'common.loading' : 'settings.restore.desc');
}

/** @param {() => Promise<string | null>} work its answer is the problem, if there is one */
async function run(kind, work) {
  if (working) return;
  const live = document.getElementById('live');
  working = kind;
  problem = null;
  emit('backup');
  live.textContent = t(kind === 'backup' ? 'settings.backup.working' : 'common.loading');
  try {
    problem = await work();
  } catch (error) {
    problem = error.code === 'space' ? 'space' : `${kind}Failed`;
    if (!(error instanceof StoreError)) reportError(error);
  }
  working = null;
  live.textContent = ''; // or the same words would not be read the next time
  if (problem && currentRoute().name !== 'settings') {
    toastNow(problemText());
    problem = null;
  }
  emit('backup');
}

async function saveBackup() {
  await noticeable();
  // What other tabs wrote may not be in memory: a tab that was behind reads it late, or fails to.
  if (!(await readAgain())) return 'backupFailed';
  // What is stored now, with the changes of this tab that are not. All of it is chosen here, at once: what changes from
  // now on waits for the next backup, but for a recording that is deleted for good before its audio is read.
  const scripts = allScripts();
  if (scripts.length === 0) return null;
  const chosen = scripts.flatMap(({ id }) => Object.values(recordingsOf(id))).filter(Boolean);
  const now = Date.now();
  const file = await fileWith(scripts, chosen, now);
  if (!file) return 'backupTooBig';
  saveFile(file, backupName(now));
  setMeta(LAST, now).catch(ignoreUnsaved); // the file is as good without its date
  toast(t('toast.backupSaved'));
  return null;
}

/** The file, or null if it would be too big to restore it. */
async function fileWith(scripts, chosen, now) {
  if (chosen.reduce((sum, { bytes }) => sum + bytes, 0) > MAX_BYTES) return null;
  const sounds = new Map();
  for (const { id } of chosen) sounds.set(id, await audioIfThere(id));
  // If one is gone, the others go in as they are now: the one that waited may have taken its place.
  const isAsChosen = chosen.every(({ id }) => sounds.get(id));
  const rows = isAsChosen ? chosen : chosen.map(({ id }) => getRecording(id)).filter(Boolean);
  const recordings = rows.map((recording) => ({ recording, audio: sounds.get(recording.id) }));
  try {
    return await makeBackup(scripts, recordings, now);
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/** The audio of a recording, or null if it was deleted since it was chosen, maybe in another tab. */
async function audioIfThere(id) {
  try {
    return await audioOf(id);
  } catch (error) {
    if ((await insist(refreshRecordings)) && !getRecording(id)) return null;
    throw error;
  }
}

async function restoreBackup(file) {
  const [{ incoming, why }] = await Promise.all([contentOf(file), noticeable()]);
  if (why) return why;
  if (storeState() === 'error') await retry(); // it may open now
  // To compare with everything there is.
  const isRead = await readAgain();
  if (storeState() === 'error') return openingCode();
  if (!isRead) return 'restoreFailed';
  const here = { scripts: allScripts(), recordings: allRecordings().map((recording) => ({ recording })) };
  const { scripts, recordings } = newScripts(incoming, here);
  if (scripts.length > 0) await addWithRecordings(scripts, recordings);
  // A recording never comes without its script, so counting the scripts tells it all.
  toast(scripts.length > 0 ? tn('toast.restoreDone', scripts.length) : t('toast.restoreNothing'));
  return null;
}

/** What a file has, as `incoming`, or `why` it can't be restored. It fails if it can't be read and may be good. */
async function contentOf(file) {
  try {
    if (file.size > MAX_BYTES) return { why: (await beginsLikeBackup(file)) ? 'backupNewer' : 'backupFile' };
    return { incoming: await readBackup(file) };
  } catch (error) {
    if (error.name === 'QuotaExceededError') return { why: 'space' };
    if (error instanceof DOMException) throw error;
    return { why: error instanceof NewerBackup ? 'backupNewer' : 'backupFile' };
  }
}

/**
 * Whether memory has all that is stored. The scripts come first: a recording that another tab adds between the two is
 * of a script that is not known yet, and stays out.
 */
async function readAgain() {
  return (await insist(refresh)) && insist(refreshRecordings);
}

/** Twice if needed: phones cut the connection of a page that was behind, and the second time it is a new one. */
async function insist(read) {
  return (await read()) || read();
}

function noticeable() {
  return new Promise((resolve) => setTimeout(resolve, NOTICEABLE));
}
