// Sound for the tests: a microphone that is not there, files made here, and recordings already saved.

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Argument for Chrome: its only microphone is a pretended one, that beeps. */
export const FAKE_DEVICE = '--use-fake-device-for-media-stream';

/** With it, and nobody is asked for permission: it is always given, even if it was denied. */
export const FAKE_MIC = ['--use-fake-ui-for-media-stream', FAKE_DEVICE];

/** A WAV with a steady tone, or with nothing to hear. */
export function toneFile(seconds, { silent = false, rate = 8000 } = {}) {
  const HEADER = 44;
  const count = Math.round(seconds * rate);
  const file = Buffer.alloc(HEADER + count * 2);
  file.write('RIFF', 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write('WAVEfmt ', 8);
  file.writeUInt32LE(16, 16); // the size of what describes the sound
  file.writeUInt16LE(1, 20); // not compressed
  file.writeUInt16LE(1, 22); // mono
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(rate * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34); // bits
  file.write('data', 36);
  file.writeUInt32LE(count * 2, 40);
  if (!silent) {
    for (let i = 0; i < count; i += 1) {
      file.writeInt16LE(Math.round(12_000 * Math.sin((2 * Math.PI * 440 * i) / rate)), HEADER + i * 2);
    }
  }
  return file;
}

/**
 * An MP3 of silence that does not say its length. A browser takes it from how big the first stretch is for its time, so
 * with stretches that differ it tells a wrong one.
 *
 * @param {[32 | 320, number][]} stretches how many kilobits a second each one has, and how many seconds it lasts
 */
export function mp3File(stretches) {
  const KINDS = { 32: 1, 320: 14 };
  const A_SECOND = 1000 / 24; // each frame is 24 ms, at 48,000 Hz
  return Buffer.concat(
    stretches.map(([kilobits, seconds]) => {
      const frame = Buffer.alloc(kilobits * 3);
      frame.set([0xff, 0xfb, (KINDS[kilobits] << 4) | (1 << 2), 0xc0]);
      return Buffer.alloc(frame.length * Math.round(seconds * A_SECOND), frame);
    }),
  );
}

/**
 * An AAC of silence, which never says its length either.
 *
 * @param {[number, number][]} stretches how many bytes each frame has, and how many seconds the stretch lasts
 */
export function aacFile(stretches) {
  const A_SECOND = 48_000 / 1024;
  return Buffer.concat(
    stretches.map(([size, seconds]) => {
      const frame = Buffer.alloc(size); // the zeros after the silence are not read
      frame.set([0xff, 0xf1, 0x4c, 0x40 | (size >> 11), (size >> 3) & 0xff, ((size & 7) << 5) | 0x1f, 0xfc]);
      frame.set([0x01, 0x18, 0x20, 0x07], 7);
      return Buffer.alloc(size * Math.round(seconds * A_SECOND), frame);
    }),
  );
}

/**
 * A WebM of silence as the ones of a recorder: it does not say its length, but each piece of sound has its time.
 *
 * @param {[number, number][]} stretches when each one begins and how much it lasts, in seconds. Between them there is
 *   nothing, as when what is recorded stops sending sound
 */
export function webmFile(stretches) {
  const part = (id, ...inside) => {
    const content = Buffer.concat(inside.map((each) => Buffer.from(each)));
    const size = Buffer.alloc(8);
    size.writeBigUInt64BE(BigInt(content.length) | (1n << 56n));
    return Buffer.concat([Buffer.from(id, 'hex'), size, content]);
  };
  const number = (value) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
  };
  const rate = Buffer.alloc(8);
  rate.writeDoubleBE(48_000);
  const opus = Buffer.concat([Buffer.from('OpusHead'), Buffer.from([1, 1, 0, 0, 0x80, 0xbb, 0, 0, 0, 0, 0])]);
  const track = [part('d7', [1]), part('73c5', [1]), part('83', [2]), part('86', 'A_OPUS'), part('63a2', opus)];
  const PIECE = 20; // milliseconds
  const clusters = stretches.map(([from, seconds]) => {
    const pieces = Array.from({ length: Math.round((seconds * 1000) / PIECE) }, (_, i) =>
      part('a3', [0x81, (i * PIECE) >> 8, (i * PIECE) & 0xff, 0x80, 0xf8, 0xff, 0xfe]),
    );
    return part('1f43b675', part('e7', number(from * 1000)), ...pieces);
  });
  return Buffer.concat([
    part('1a45dfa3', part('4282', 'webm')),
    part(
      '18538067',
      part('1549a966', part('2ad7b1', number(1_000_000)), part('4d80', 'test'), part('5741', 'test')),
      part('1654ae6b', part('ae', ...track, part('e1', part('b5', rate), part('9f', [1])))),
      ...clusters,
    ),
  ]);
}

/** Leaves a file in the device, to choose it. It goes when the test ends. */
export async function makeFile(t, name, content) {
  const folder = await mkdtemp(join(tmpdir(), 'reverb-audio-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, name);
  await writeFile(path, content);
  return path;
}

/** From then on, what is read from a file is not there until the page calls `finishReading()`. */
export const readSlowly = (page) =>
  page.evaluate(() => {
    const { arrayBuffer } = Blob.prototype;
    const wait = new Promise((resolve) => (window.finishReading = resolve));
    Blob.prototype.arrayBuffer = async function () {
      await wait;
      return arrayBuffer.call(this);
    };
  });

/**
 * Saves a recording that sounds in a script that has room for it.
 *
 * @param {object} fields `seconds`, `state` and any other field of a recording
 * @returns {Promise<string>} its id
 */
export function saveRecording(page, scriptId, { seconds, state = 'current', ...fields }) {
  return page.evaluate(
    async (scriptId, sound, seconds, fields) => {
      const { addRecording, changeRecordings } = await import('./js/recordings.js');
      const { getScript } = await import('./js/store.js');
      const { text, lang } = getScript(scriptId);
      const blob = new Blob([Uint8Array.fromBase64(sound)]);
      const { id, script } = await addRecording(scriptId, { blob, mime: 'audio/wav', seconds, wave: [0.5], text, lang });
      if (script !== scriptId) throw new Error('That script has no room for another recording');
      await changeRecordings([{ id, patch: fields }]);
      return id;
    },
    scriptId,
    toneFile(seconds).toString('base64'),
    seconds,
    { source: 'mic', state, ...fields },
  );
}

/** Saves something that is not a sound as a recording of a script: the one that waits, if it has one already. */
export const saveBroken = (page, scriptId) =>
  page.evaluate(async (scriptId) => {
    const { addRecording } = await import('./js/recordings.js');
    const mime = 'audio/mp4;codecs=mp4a.40.2';
    await addRecording(scriptId, { blob: new Blob(['words']), mime, seconds: 40, wave: null, text: '', lang: 'es' });
  }, scriptId);
