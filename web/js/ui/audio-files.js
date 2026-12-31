// The audios of the device that come in as recordings, and the recordings that leave as files.

import { emit, on } from '../bus.js';
import { explainFile, extensionOf, FileError, pickAudio, readAudioFile, safeName, saveFile } from '../files.js';
import { getLang, t } from '../i18n.js';
import { currentRoute, go, whileHere } from '../navigation.js';
import { addRecording, audioOf } from '../recordings.js';
import { getScript, StoreError } from '../store.js';
import { nameOf, shortened } from '../text.js';
import { button } from './controls.js';
import { toast, toastNow } from './toast.js';

const opening = new Set(); // the scripts that an audio is being read for, and null if it is for a new one

/**
 * Keeps an audio as a recording. It fails with a `FileError` or a `StoreError`, and then nothing is stored.
 *
 * @param {Script | null} script without one, the audio gets a script with its name
 * @param {File} file
 * @returns {Promise<Recording>} if the script went or got two recordings meanwhile, it is in another one
 */
export async function addAudioFile(script, file) {
  const audio = await readAudioFile(file);
  const { text, lang } = script ? (getScript(script.id) ?? script) : { text: '', lang: getLang() };
  return addRecording(script?.id ?? null, { ...audio, text, lang });
}

/**
 * The button to use an audio that the person has already. It opens one at a time for each script, and goes on if the
 * person leaves: then they are told where they are.
 *
 * @param {Script | null} script see `addAudioFile`
 * @param {object} options
 * @param {(path: string) => boolean | void} [options.arrive] goes to the page that has the recording, if it is not
 *   this one and nobody left. It answers `false` if the person has to stay
 * @param {(text: string) => void} [options.fail] says why it was not opened, if nobody left
 */
export function audioFileButton(script, { kind, key = 'audio-file', arrive = go, fail = toastNow }) {
  const id = script?.id ?? null;
  const picker = pickAudio(use);
  const el = button('', { icon: 'file', kind, key, on: () => !opening.has(id) && picker.click() });

  function paint() {
    const isOpening = opening.has(id);
    el.lastChild.replaceWith(t(isOpening ? 'common.loading' : 'action.useAudioFile'));
    el.setAttribute('aria-disabled', String(isOpening)); // not `disabled`: it would lose the focus
  }

  function setOpening(isOpening) {
    if (isOpening) opening.add(id);
    else opening.delete(id);
    emit('opening');
  }

  async function use(file) {
    const { path } = currentRoute();
    const isHere = () => currentRoute().path === path;
    setOpening(true);
    document.getElementById('live').textContent = t('common.loading');
    try {
      const { script: home, state } = await addAudioFile(script, file);
      const target = `/script/${home}/ear`;
      const isShown = isHere() && (target === path || arrive(target) !== false);
      // Of two takes the page asks which one to keep, and a message would be over the answers.
      if (isShown && state === 'waiting') document.getElementById('live').textContent = t('take.title');
      else toast(t('toast.fileOpened', { name: shortened(file.name) }));
    } catch (error) {
      if (!(error instanceof FileError || error instanceof StoreError)) throw error;
      const text = explainFile(error.code, file.name);
      if (isHere()) fail(text);
      else toastNow(text);
    } finally {
      setOpening(false);
    }
  }

  document.body.append(picker); // as `pickFile` asks: whoever draws the button only has the button to place
  whileHere(() => picker.remove());
  whileHere(on('opening', paint));
  paint();
  return el;
}

/** Saves a recording as a file with the name of its script. */
export async function saveRecording(script, { id, mime }) {
  try {
    const title = nameOf(getScript(script.id) ?? script);
    saveFile(await audioOf(id), `${safeName(title)}.${extensionOf(mime)}`);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    toastNow(t('error.recordingRead'));
  }
}
