// What is being written in one script, apart from how it looks: when it is saved, what another tab changes
// meanwhile, and where the text goes if it ends in a copy.
//
// Only what the person changed is saved. The rest can be older than what another tab stored.

import { on } from './bus.js';
import { dropDraft } from './drafts.js';
import { getLang } from './i18n.js';
import {
  EMPTIED,
  getScript,
  keepDraft,
  markDeleted,
  purgeDeleted,
  startScript,
  StoreError,
  storeState,
  unsavedCode,
  updateScript,
} from './store.js';
import { guessLanguage, titleFromText } from './text.js';

const PAUSE = 400; // without a key, in milliseconds
const FIELDS = ['title', 'text', 'lang', 'langSet'];

/**
 * @param {object} options
 * @param {string | null} options.id null for a script that does not exist yet: it will, from its first word on
 * @param {boolean} options.isNew if it ends up empty, it is not kept
 * @param {() => void} options.onChange the values or the state changed, whoever did it
 * @param {(id: string) => void} options.onMove the text is in this script from now on
 * @param {() => void} options.onGone another tab deleted it, and nothing had been written here
 */
export function startEditing({ id, isNew, onChange, onMove, onGone }) {
  const values = { title: '', text: '', lang: getLang(), langSet: false };
  if (id !== null) take(FIELDS, getScript(id));
  let unsent = {}; // what was changed here and the store does not know yet
  let writing = 0; // how many changes are on their way to the database
  let typed = false;
  let timer = null;

  const stops = [on('scripts', follow), on('copied', move), on('storage', onChange), on('lang', speak)];
  const onHide = () => {
    if (document.hidden) send();
  };
  document.addEventListener('visibilitychange', onHide);
  addEventListener('pagehide', send);

  function take(names, script) {
    for (const name of names) values[name] = script[name];
  }

  function isEmpty() {
    return values.title.trim() === '' && values.text.trim() === '';
  }

  /** Until its first word, a script is in the language of the app, unless the person chose another. */
  function speak() {
    if (id !== null || values.langSet) return;
    values.lang = getLang();
    onChange();
  }

  /** The person typed: `{title}` or `{text}`. */
  function type(words) {
    typed = true;
    const guess = values.langSet ? null : guessLanguage(words.text ?? values.text);
    change({ ...words, ...(guess && guess !== values.lang && { lang: guess }), edited: now() });
    clearTimeout(timer);
    timer = setTimeout(send, PAUSE);
    onChange();
  }

  /** Later than what is stored, also if the clock of this device is behind. */
  function now() {
    return Math.max(Date.now(), (getScript(id)?.edited ?? 0) + 1);
  }

  function chooseLanguage(chosen) {
    change({ lang: chosen, langSet: true });
    send();
    onChange();
  }

  function change(patch) {
    const { edited, ...fields } = patch;
    Object.assign(values, fields);
    Object.assign(unsent, patch);
    if (id !== null) {
      if (edited) keepDraft({ id, ...patch });
    } else if (!isEmpty()) {
      ({ id } = startScript({ ...values, edited }));
      keepDraft({ id, ...values, edited });
      onMove(id);
    }
  }

  function send() {
    clearTimeout(timer);
    if (id === null || Object.keys(unsent).length === 0) return;
    const patch = unsent;
    unsent = {};
    writing += 1;
    updateScript(id, patch)
      .catch((error) => {
        // It stays in memory and is tried again: the line under the heading says it.
        if (!(error instanceof StoreError)) throw error;
      })
      .finally(() => {
        writing -= 1;
        onChange();
      });
  }

  /** Takes what is newer in the store. What was changed here and is not there yet stays. */
  function follow() {
    if (id === null) return;
    const script = getScript(id);
    if (!script) {
      // Once something was written here, the text does not go from under the person's hands.
      if (typed) onChange();
      else onGone();
      return;
    }
    const newer = FIELDS.filter((name) => !(name in unsent) && values[name] !== script[name]);
    take(newer, script);
    onChange();
  }

  /** Another tab stored a newer text, and the one written here is in a copy, with a title of its own. */
  function move({ from, to }) {
    if (from !== id) return;
    id = to;
    if (unsent.edited) keepDraft({ id, ...unsent });
    onMove(id);
    follow();
  }

  /** What can be said for certain; null if there is nothing to save yet. */
  function saveState() {
    if (id === null) return null;
    if (writing > 0 || Object.keys(unsent).length > 0) return 'saving';
    const isStored = storeState() === 'ready' && !unsavedCode(id) && getScript(id) !== null;
    return isStored ? 'saved' : 'notSaved';
  }

  /** Forgets about it, without saving. */
  function stop() {
    clearTimeout(timer);
    for (const each of stops) each();
    document.removeEventListener('visibilitychange', onHide);
    removeEventListener('pagehide', send);
  }

  /** The person leaves. Promises whether something they had typed is not kept, because it ended up empty. */
  async function finish() {
    stop();
    if (isNew && isEmpty()) {
      if (id === null) return typed;
      send(); // if it stays after all, it is without the words that were taken out
      return discard(id);
    }
    const isHere = getScript(id) !== null || Object.keys(unsent).length > 0;
    if (isHere && values.title.trim() === '' && values.text.trim() !== '') change({ title: titleFromText(values.text) });
    send();
    return false;
  }

  return {
    get id() {
      return id;
    },
    isNew,
    values,
    type,
    chooseLanguage,
    isEmpty,
    saveState,
    finish,
    stop,
  };
}

/**
 * Returns whether it is gone: it stays if it has a recording. One that another tab deleted is left alone: that tab can
 * still undo it.
 */
async function discard(id) {
  const deletedBy = EMPTIED;
  dropDraft(id);
  if (getScript(id) === null) return false;
  try {
    await markDeleted([id], deletedBy);
    await purgeDeleted([{ id, deletedBy }]);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error; // the line says it
  }
  return getScript(id) === null;
}
