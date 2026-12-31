// What comes in and goes out: opening files, saving them and sharing. No browser objects while loading:
// Node tests import it.

import { h } from './dom.js';
import { t } from './i18n.js';
import { decode, measure, saysTimes } from './sound.js';
import { plainBreaks, shortened } from './text.js';

const TEXTS = ['txt', 'md', 'markdown'];
const TEXT_TYPES = ['text/plain', 'text/markdown'];
/** They have text inside, but not as text: the way in is to copy and paste it. */
const DOCUMENTS = ['doc', 'docx', 'pdf', 'rtf', 'odt', 'pages'];

/** The endings of the audios that some browser plays, and the type of each. Many systems say another, or none. */
const AUDIOS = {
  __proto__: null, // an ending can be any word
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  wav: 'audio/wav',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  aac: 'audio/aac',
  flac: 'audio/flac',
};
/** Others that a browser may play, for the systems that say no type. */
const OTHER_AUDIOS = {
  __proto__: null,
  mov: 'video/quicktime',
  mka: 'audio/x-matroska',
  '3gp': 'audio/3gpp',
  '3g2': 'audio/3gpp2',
  amr: 'audio/amr',
  caf: 'audio/x-caf',
  aif: 'audio/aiff',
  aiff: 'audio/aiff',
  wma: 'audio/x-ms-wma',
};
/** An audio in one of these is a video for most systems. */
const CONTAINERS = ['video/mp4', 'video/webm'];

const withDots = (endings) => endings.map((ending) => `.${ending}`);
/** What to let the person choose. Phones that don't know an ending look at the types. */
export const ACCEPTED_TEXT = [...withDots(TEXTS), ...TEXT_TYPES].join();
export const ACCEPTED_AUDIO = [...withDots(Object.keys(AUDIOS)), 'audio/*', ...CONTAINERS].join();

/** In milliseconds. A file can be on another computer, and with some a browser never answers. */
const PATIENCE = 20_000;
/** In seconds. A longer audio has no wave, and it is not decoded: that can take all the memory of a phone. */
const LONGEST = 20 * 60;
/** In bytes. A bigger file is not decoded, however short it is: all of it would be in memory. It may be a video. */
const BIGGEST = 100 * 1024 * 1024;
/** One up to this is decoded even if the browser guesses that it is long: it can be wrong by far. */
const SMALL = 10 * 1024 * 1024;
/** In seconds. With more than this without sound in it, the drawing of an audio is not where it sounds. */
const LONGEST_GAP = 1;

/** The endings that are not the name of the kind of audio. */
const ENDINGS = {
  __proto__: null,
  mp4: 'm4a',
  mpeg: 'mp3',
  quicktime: 'mov',
  matroska: 'mka',
  '3gpp': '3gp',
  '3gpp2': '3g2',
  'ms-wma': 'wma',
  'vnd.wave': 'wav',
  'vnd.dlna.adts': 'aac',
};

/** File systems allow 255 bytes; what is left is for the ending and for the browser's " (1)". */
const LONGEST_NAME = 200;
/** How long the browser gets to start saving a file. */
const SAVING_TIME = 60_000;

/** A file that can't be opened. `code` is 'fileType', 'fileDoc', 'fileEmpty' or 'audioFile'. */
export class FileError extends Error {
  constructor(code, options) {
    super(`The file was not opened: ${code}`, options);
    this.name = 'FileError';
    this.code = code;
  }
}

/** What to say of a file that was not opened, or not stored. */
export function explainFile(code, name) {
  return t(`error.${code}`, { name: shortened(name) });
}

/** The name of a file without its ending, and its ending. */
function partsOf({ name }) {
  const [, title, ending = ''] = name.match(/^(.*?)(?:\.([^.]*))?$/s);
  return { title: title.trim(), ending: ending.toLowerCase() };
}

/**
 * What a file seems to be. Its ending decides; if that says nothing, its type: phones may tell the kind of file and
 * leave its name without an ending.
 *
 * @param {{name: string, type: string}} file
 * @returns {'text' | 'audio' | 'document' | 'unknown'}
 */
export function kindOf(file) {
  const { ending } = partsOf(file);
  if (TEXTS.includes(ending)) return 'text';
  if (DOCUMENTS.includes(ending)) return 'document';
  if (ending in AUDIOS) return 'audio';
  if (TEXT_TYPES.includes(file.type)) return 'text';
  return file.type.startsWith('audio/') ? 'audio' : 'unknown';
}

/** The text of a file, also if it was saved by an old Windows program. */
export function decodeText(bytes) {
  return plainBreaks(new TextDecoder(encodingOf(bytes)).decode(bytes));
}

function encodingOf(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return 'utf-8';
  } catch {
    return 'windows-1252';
  }
}

/**
 * @param {File} file
 * @returns {Promise<{title: string, text: string}>} the title is the name of the file
 */
export async function readTextFile(file) {
  const kind = kindOf(file);
  if (kind === 'document') throw new FileError('fileDoc');
  if (kind !== 'text') throw new FileError('fileType');
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch (cause) {
    throw new FileError('fileType', { cause }); // a folder, or a file that is not within reach
  }
  const text = decodeText(bytes);
  if (text.trim() === '') throw new FileError('fileEmpty');
  return { title: partsOf(file).title, text };
}

/**
 * An audio, whatever its name says: it opens if the browser can play it. It takes a while.
 *
 * @param {File} file
 * @returns {Promise<{title: string, blob: Blob, mime: string, seconds: number, wave: number[] | null}>} the title is
 *   the name of the file, and the rest is as in a recording
 */
export async function readAudioFile(file) {
  if (file.size === 0) throw new FileError('fileEmpty');
  const { title, ending } = partsOf(file);
  const mime = AUDIOS[ending] ?? (file.type || (OTHER_AUDIOS[ending] ?? ''));
  const blob = file.slice(0, file.size, mime); // the same sound, without the name
  let told;
  let isSure;
  try {
    told = await measure(blob, PATIENCE);
    isSure = await saysTimes(blob);
  } catch (cause) {
    throw new FileError('audioFile', { cause });
  }
  if (told === 0) throw new FileError('audioFile');
  return { title, blob, mime, ...(await lookInside(blob, told, isSure)) };
}

/**
 * The length of an audio and its wave. If it can't be decoded it is still good to listen to, with the length that the
 * browser told.
 *
 * @param {Blob} blob
 * @param {number} told
 * @param {boolean} isSure whether that is its length, or only a guess
 */
async function lookInside(blob, told, isSure) {
  const asTold = { seconds: told, wave: null };
  if (blob.size > BIGGEST || (told > LONGEST && (isSure || blob.size > SMALL))) return asTold;
  const late = new Promise((resolve) => setTimeout(resolve, PATIENCE, null));
  const sound = await Promise.race([decode(blob).catch(() => null), late]);
  if (!sound) return asTold;
  const seconds = isSure ? told : sound.seconds;
  const isDrawn = seconds <= LONGEST && seconds - sound.seconds <= LONGEST_GAP;
  return { seconds, wave: isDrawn ? sound.wave : null };
}

/**
 * What opens the files of the device. It has to be in the page: on some phones one that is not there never answers.
 *
 * @param {string} accept
 * @param {(file: File) => void} onFile
 * @returns {HTMLInputElement} nobody sees it. `click()` opens them
 */
export function pickFile(accept, onFile) {
  const picker = h('input', {
    type: 'file',
    accept,
    hidden: true,
    onchange: () => {
      const [file] = picker.files;
      picker.value = ''; // choosing the same one again counts too
      if (file) onFile(file);
    },
  });
  return picker;
}

/** The same, for an audio. */
export function pickAudio(onFile) {
  return pickFile(ACCEPTED_AUDIO, onFile);
}

/** Without this, the browser leaves the app to open a file that is dropped on it. Where they are wanted, they work. */
export function keepFilesOut(win, signal) {
  const refuse = (event) => {
    if (event.defaultPrevented || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'none';
  };
  for (const type of ['dragover', 'drop']) win.addEventListener(type, refuse, { signal });
}

/** Leaves a file where the browser keeps what it downloads. */
export function saveFile(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), SAVING_TIME);
}

/** A title as the name of a file, without its ending, that every system accepts. */
export function safeName(title) {
  const clean = title.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ').replace(/\s+/g, ' ');
  const letters = [...clean].slice(0, LONGEST_NAME);
  while (new TextEncoder().encode(letters.join('')).length > LONGEST_NAME) letters.pop();
  return letters.join('').replace(/^[\s.]+|[\s.]+$/g, '') || t('common.untitled');
}

/** The ending of the file of a recording, so that other programs know what it is. A type can be anything. */
export function extensionOf(mime) {
  const [, name = ''] = /^\w+\/(?:x-)?([a-z0-9.-]+) *(?:;|$)/i.exec(mime) ?? [];
  const kind = name.toLowerCase();
  return ENDINGS[kind] ?? (/^[a-z0-9]+$/.test(kind) ? kind : 'audio');
}

export function canShare() {
  return typeof navigator.share === 'function';
}

/** Opens the menu of the device to send the text elsewhere. Closing it without choosing is not an error. */
export async function shareText({ title, text }) {
  try {
    await navigator.share({ title, text });
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
  }
}
