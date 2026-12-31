// What can be done with a script, from the library or from its own page.

import { h, icon } from '../dom.js';
import { canShare, safeName, saveFile, shareText } from '../files.js';
import { t } from '../i18n.js';
import { currentRoute, go, whileHere } from '../navigation.js';
import { recordingsOf } from '../recordings.js';
import { hasText } from '../status.js';
import { createScript, getScript, StoreError } from '../store.js';
import { nameOf } from '../text.js';
import { deleteScript, removeRecording } from '../undo.js';
import { saveRecording } from './audio-files.js';
import { openSheet } from './sheet.js';
import { toast, toastNow } from './toast.js';

/** @param {HTMLElement} button the one that was pressed: on a computer the menu opens beside it */
export function openOptions(script, button) {
  const { id, text, lang } = script;
  const title = nameOf(script);
  const isWritten = hasText(script);
  const recording = recordingOf(id);
  const option = (name, drawing, act, kind = '') =>
    h(
      'button',
      {
        type: 'button',
        class: `menu-item ${kind}`.trim(),
        onclick: () => {
          sheet.close();
          act();
        },
      },
      icon(drawing),
      t(`action.${name}`),
    );
  const sheet = openSheet({
    title: t('script.more'),
    label: t('library.more', { title }),
    menuFor: button,
    body: [
      h('p', { class: 'of small dim', lang: script.title.trim() ? lang : null }, title),
      option(isWritten ? 'editText' : 'addText', 'edit', () => go(`/script/${id}/edit`)),
      option('duplicate', 'copy', () => openCopy(id)),
      isWritten && canShare() && option('shareText', 'share', () => share({ title, text })),
      isWritten && option('saveText', 'save', () => saveFile(new Blob([text], { type: 'text/plain' }), `${safeName(title)}.txt`)),
      recording && option('saveRecording', 'save', () => withRecording(id, (now) => saveRecording(script, now))),
      recording && option('removeRecording', 'mic', () => withRecording(id, takeOut)),
      h('div', { class: 'cutline' }),
      option('deleteScript', 'trash', () => remove(id), 'danger'),
    ].filter(Boolean),
  });
}

/**
 * Makes a copy with what the person sees, saved or not.
 *
 * @returns {Promise<Script | null>} the copy, or null if the script is not here any more
 */
export async function duplicateScript(id) {
  const script = getScript(id);
  if (!script) return null;
  const { text, lang, langSet } = script;
  try {
    return await createScript({ title: t('script.copyTitle', { title: nameOf(script) }), text, lang, langSet });
  } catch (error) {
    if (!error.script) throw error;
    return error.script; // it is in memory, and the line of its page says that it is not stored
  }
}

/**
 * A copy has no recording, and says so if there was one. If the person goes somewhere else meanwhile, they stay there.
 */
async function openCopy(id) {
  const { path } = currentRoute();
  const recording = recordingOf(id);
  const copy = await duplicateScript(id);
  if (!copy) return;
  if (currentRoute().path === path) go(`/script/${copy.id}`);
  toast(t(recording ? 'toast.duplicated' : 'toast.copied'));
}

async function share(words) {
  try {
    await shareText(words);
  } catch {
    toastNow(t('error.share'));
  }
}

/** The recording that the options are about. */
function recordingOf(id) {
  const { current, waiting } = recordingsOf(id);
  return current ?? waiting;
}

/** Another tab may have changed it since the menu was opened. */
function withRecording(id, act) {
  const recording = recordingOf(id);
  if (recording) act(recording);
  else toast(t('toast.recordingRemoved'));
}

async function takeOut(recording) {
  try {
    await removeRecording(recording.id);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    toastNow(t(`error.${error.code}`));
  }
}

function remove(id) {
  if (currentRoute().id !== id) return deleteScript(id);
  // From its own page: once it is left, so that the page never says that its script is not here.
  whileHere(() => deleteScript(id));
  go('/library', { replace: true });
}
