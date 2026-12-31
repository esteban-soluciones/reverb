// The backup file: a zip with the scripts and what is known of their recordings in `reverb.json`, and the audio of each
// recording as a file. It does not touch what is saved, so a file that is damaged is refused before anything changes.
// No browser objects while loading: Node tests import it.

import { extensionOf } from './files.js';
import { newId } from './id.js';
import { openZip, writeZip } from './zip.js';

const FILE = 'reverb.json';
const FORMAT = 'reverb-backup';
const VERSION = 2; // the first one had no recordings
/** The most that `reverb.json` can take: it has to be read whole. */
export const MAX_JSON = 50 * 1024 * 1024;
const LAST_DATE = 8.64e15; // the last one that JavaScript can write
const ZIP_START = [0x50, 0x4b]; // "PK", which can't begin a JSON
const FILE_NAME = { sizeAt: 26, at: 30, bytes: [...new TextEncoder().encode(FILE)] }; // of the first one in a zip

/** A backup made by a version of the app that came after this one, which this one can't read. */
export class NewerBackup extends Error {
  constructor(version) {
    super(`A backup of a newer version: ${version}`);
    this.name = 'NewerBackup';
  }
}

const isText = (value) => typeof value === 'string';
const isDate = (value) => Number.isInteger(value) && value >= 0 && value <= LAST_DATE;

const ID = { isRight: (value) => isText(value) && /^[0-9a-f]{32}$/.test(value), repair: newId };
const TEXT = { isRight: isText, repair: asText };
const LANG = { isRight: (value) => ['en', 'es'].includes(value), repair: () => 'en' };

/** The fields of a script: what each can be, and what a backup says instead of a wrong one. */
const SCRIPT = {
  id: ID,
  title: TEXT,
  text: TEXT,
  // From here on, the values of a new script.
  lang: LANG,
  langSet: { isRight: (value) => typeof value === 'boolean', repair: () => false },
  lastMode: { isRight: (value) => [null, 'ear', 'screen'].includes(value), repair: () => null },
  created: { isRight: isDate, repair: () => 0 },
  edited: { isRight: isDate, repair: () => 0 },
  opened: { isRight: isDate, repair: () => 0 },
};

/** The same for a recording. The ones without `repair` are never wrong in what `makeBackup` gets. */
const RECORDING = {
  id: ID,
  script: { isRight: ID.isRight },
  state: { isRight: (value) => ['current', 'waiting'].includes(value) },
  source: { isRight: (value) => ['mic', 'file'].includes(value), repair: () => 'mic' },
  file: { isRight: isText },
  mime: TEXT,
  bytes: { isRight: (value) => Number.isInteger(value) && value >= 0 },
  seconds: { isRight: (value) => isBetween(value, 0, LONGEST), repair: () => 0 },
  speed: { isRight: (value) => isBetween(value, 0.6, 1.5), repair: () => 1 },
  wave: { isRight: (value) => value === null || isWave(value), repair: () => null },
  text: TEXT,
  lang: LANG,
  created: { isRight: isDate, repair: () => 0 },
};

/** The most bars that the app makes of a wave. All of them are in memory, in every tab. */
const MAX_BARS = 144;
/** In seconds, 1000 hours: more than fits in a backup, however little the sound takes. */
const LONGEST = 1000 * 60 * 60;

function isWave(value) {
  return Array.isArray(value) && value.length <= MAX_BARS && value.every((bar) => isBetween(bar, 0, 1));
}

function isBetween(value, least, most) {
  return Number.isFinite(value) && value >= least && value <= most;
}

function asText(value) {
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/**
 * A script or a recording with something wrong is repaired: it can't keep the others out of the backup, and
 * `readBackup` would refuse it. It fails with a `RangeError` if all of it is too big for a backup.
 *
 * @param {{recording: Recording, audio: Blob}[]} recordings of these scripts: for each, one of each state at most
 * @param {number} now the date it will say, in milliseconds
 * @returns {Promise<Blob>}
 */
export async function makeBackup(scripts, recordings, now) {
  const ids = new Map(); // the one that each script has in the backup
  const savedScripts = scripts.map((script) => {
    const saved = fields(SCRIPT, script, repaired(SCRIPT));
    ids.set(script.id, saved.id);
    return saved;
  });
  const files = [];
  const savedRecordings = recordings.map(({ recording, audio }) => {
    const id = ID.isRight(recording.id) ? recording.id : newId();
    const file = `audio/${id}.${extensionOf(recording.mime)}`;
    files.push({ name: file, data: audio });
    const facts = { ...recording, id, script: ids.get(recording.script), file, bytes: audio.size };
    return fields(RECORDING, facts, repaired(RECORDING));
  });
  const content = {
    format: FORMAT,
    version: VERSION,
    created: new Date(now).toISOString(),
    scripts: savedScripts,
    recordings: savedRecordings,
  };
  const json = new TextEncoder().encode(JSON.stringify(content, null, 2));
  if (json.length > MAX_JSON) throw new RangeError('There is too much text for a backup');
  return writeZip([{ name: FILE, data: json }, ...files]);
}

/**
 * What a backup has, as it was. It fails if the file is not a backup that this version can read, with a `NewerBackup`
 * if it is of a later one, or if anything in it is not right: all of it or nothing.
 *
 * @param {Blob} file the zip, or only the JSON if it has no recordings: some browsers unpack what they download
 * @returns {Promise<{scripts: Script[], recordings: {recording: Recording, audio: Blob}[]}>} each `audio` is a part of
 *   the file, unless someone compressed it
 */
export async function readBackup(file) {
  const start = new Uint8Array(await file.slice(0, ZIP_START.length).arrayBuffer());
  const isZip = ZIP_START.every((byte, i) => start[i] === byte);
  const { json, audio } = isZip ? await unpack(file) : { json: file, audio: () => undefined };
  if (json.size > MAX_JSON) throw new Error('Not a backup: it is too big');
  const content = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await json.arrayBuffer()));
  if (content?.format !== FORMAT) throw new Error('Not a backup of Reverb');
  const { version } = content;
  if (Number.isInteger(version) && version > VERSION) throw new NewerBackup(version);
  if (version !== 1 && version !== VERSION) throw new Error(`A backup of another version: ${version}`);
  const scripts = readList(content, 'scripts', SCRIPT);
  return { scripts, recordings: version === 1 ? [] : await readRecordings(content, scripts, audio) };
}

/** @param {(file: string) => {size: number, read: () => Promise<Blob>} | undefined} audio finds a file of the backup */
async function readRecordings(content, scripts, audio) {
  const rows = readList(content, 'recordings', RECORDING);
  const ids = new Set(scripts.map(({ id }) => id));
  if (ids.size < scripts.length) throw new Error('A backup with two scripts that have the same id');
  if (!rows.every(({ script }) => ids.has(script))) throw new Error('A recording of a script that is not there');
  if (hasTwice(rows.map(({ script, state }) => `${script} ${state}`))) throw new Error('Two recordings in one place');
  // Many that share one file would make a small backup fill the device.
  if (hasTwice(rows.map(({ file }) => file))) throw new Error('Two recordings with the same file');
  if (!rows.every(({ file, bytes }) => audio(file)?.size === bytes)) throw new Error('A recording without its file');
  const recordings = [];
  for (const { file, ...row } of rows) {
    recordings.push({ recording: { ...row, cut: false, deletedBy: null }, audio: await audio(file).read() });
  }
  return recordings;
}

function readList(content, name, definition) {
  if (!Array.isArray(content[name])) throw new Error(`A backup without ${name}`);
  return content[name].map((each) =>
    fields(definition, each, (field) => {
      throw new TypeError(`One of the ${name} has a wrong ${field}`);
    }),
  );
}

function hasTwice(values) {
  return new Set(values).size < values.length;
}

/**
 * Whether a file begins as the backups of this module do. This version never makes one that is too big to be read, so
 * one over that limit comes from a newer version. For that, `reverb.json` has to stay the first file of a backup.
 *
 * @param {Blob} file
 */
export async function beginsLikeBackup(file) {
  const { sizeAt, at, bytes } = FILE_NAME;
  const start = new Uint8Array(await file.slice(0, at + bytes.length).arrayBuffer());
  const has = (values, offset) => values.every((byte, i) => start[offset + i] === byte);
  return has(ZIP_START, 0) && has([bytes.length, 0], sizeAt) && has(bytes, at);
}

async function unpack(zip) {
  const files = await openZip(zip);
  // Someone may have opened the backup and compressed its folder again.
  const names = [...files.keys()].filter((name) => name === FILE || name.endsWith(`/${FILE}`));
  if (names.length !== 1) throw new Error(`Not a backup: ${names.length} files are called ${FILE}`);
  const [name] = names;
  const folder = name.slice(0, -FILE.length);
  return { json: await files.get(name).read(MAX_JSON), audio: (file) => files.get(folder + file) };
}

/**
 * The fields that a script or a recording has to have and no others.
 *
 * @param {object} definition SCRIPT or RECORDING
 * @param {(name: string, value: any) => any} onWrong gives the value of one that is not right
 */
function fields(definition, row, onWrong) {
  return Object.fromEntries(
    Object.entries(definition).map(([name, { isRight }]) => {
      const value = row?.[name];
      return [name, isRight(value) ? value : onWrong(name, value)];
    }),
  );
}

const repaired = (definition) => (name, value) => definition[name].repair(value);

/**
 * What is not here yet, each with an id of its own. A script of the backup is here if one with the same title, text and
 * language has all the recordings that the backup brings for it; one made at the same moment and with the same size is
 * the same recording. So a recording that is not here brings its script with it, and never goes into one that is.
 *
 * @param {{scripts: Script[], recordings: {recording: Recording, audio: Blob}[]}} incoming
 * @param {{scripts: Script[], recordings: {recording: Recording}[]}} existing
 */
export function newScripts(incoming, existing) {
  const keyOf = ({ title, text, lang }) => JSON.stringify([title, text, lang]);
  const here = new Map(); // by key, what each of the scripts that are the same has recorded
  const recordedHere = marksOf(existing);
  for (const script of existing.scripts) {
    const key = keyOf(script);
    here.set(key, [...(here.get(key) ?? []), recordedHere.get(script.id)]);
  }
  const recorded = marksOf(incoming);
  const isHere = (script) => {
    const own = [...recorded.get(script.id)];
    // All of them in a single one: two that have one each are not a script that has both.
    return (here.get(keyOf(script)) ?? []).some((marks) => own.every((mark) => marks.has(mark)));
  };

  const ids = new Map(); // the new one of each script that comes in
  const scripts = [];
  for (const script of incoming.scripts) {
    if (isHere(script)) continue;
    const id = newId();
    ids.set(script.id, id);
    scripts.push({ ...script, id });
  }
  const recordings = incoming.recordings
    .filter(({ recording }) => ids.has(recording.script))
    .map(({ recording, audio }) => {
      return { recording: { ...recording, id: newId(), script: ids.get(recording.script) }, audio };
    });
  return { scripts, recordings };
}

/** By the id of each script, what tells its recordings from any other. */
function marksOf({ scripts, recordings }) {
  const marks = new Map(scripts.map(({ id }) => [id, new Set()]));
  for (const { recording } of recordings) marks.get(recording.script)?.add(`${recording.created} ${recording.bytes}`);
  return marks;
}

/** With the date where the person is, not the one in London. */
export function backupName(now) {
  const date = new Date(now);
  const two = (n) => String(n).padStart(2, '0');
  return `reverb-backup-${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}.zip`;
}
