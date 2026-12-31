// What an audio is like, before it is played for anybody: how long it is and its wave. No browser objects while
// loading: Node tests import what uses it.

import { MOST_BARS, peaksOf } from './wave.js';

/** A jump to here, past the end of any recording, stops at the end. */
const PAST_THE_END = 1e10;
/** In samples per second: more than enough to see a voice, and the least that every browser gives. */
const RATE = 8000;

/**
 * The length of an audio, in seconds, as the browser tells it before playing it. It can be very wrong in the files that
 * do not say when each piece sounds: see `saysTimes`. It fails if the browser can't play it, if it does not say in
 * time, or if it is a video that has no sound, where the browser can tell.
 *
 * @param {Blob} blob
 * @param {number} patience how long to wait for it, in milliseconds. With some files a browser never answers
 * @returns {Promise<number>}
 */
export async function measure(blob, patience) {
  const audio = new Audio();
  const url = URL.createObjectURL(blob);
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('This audio doesn’t say how long it is')), patience);
      audio.onerror = () => reject(new Error('This audio can’t be played', { cause: audio.error }));
      audio.onloadedmetadata = () => {
        if (audio.captureStream?.().getAudioTracks().length === 0) return reject(new Error('This video has no sound'));
        if (Number.isFinite(audio.duration)) return resolve(audio.duration);
        // The file does not say: going to its end tells.
        audio.onseeked = () => resolve(audio.currentTime);
        audio.currentTime = PAST_THE_END;
      };
      audio.src = url;
    });
  } finally {
    clearTimeout(timer);
    release(audio, url);
  }
}

/**
 * Whether the file says when each piece of its sound is played: WebM, MP4, Ogg, WAV and FLAC, whatever their name is.
 * Then the length that the browser tells is the one that it plays, also if there are gaps with nothing. In the rest,
 * such as MP3 and AAC, it is a guess, and `decode` gives the real one.
 *
 * @param {Blob} blob
 */
export async function saysTimes(blob) {
  const start = String.fromCharCode(...new Uint8Array(await blob.slice(0, 12).arrayBuffer()));
  return /^(\x1a\x45\xdf\xa3|.{4}ftyp|OggS|RIFF.{4}WAVE|fLaC)/s.test(start);
}

/** Lets go of the sound that an element has. */
export function release(audio, url) {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  if (url) URL.revokeObjectURL(url);
}

/**
 * How long all the sound of an audio is, in seconds and without its gaps, and its volume from its beginning to its end,
 * as `Recording.wave`. It fails if the browser can't decode it. The whole file goes into memory, and all of its sound:
 * not for a big one or a long one.
 *
 * @param {Blob} blob
 * @returns {Promise<{seconds: number, wave: number[]}>}
 */
export async function decode(blob) {
  const context = new OfflineAudioContext(1, 1, RATE);
  const sound = await context.decodeAudioData(await blob.arrayBuffer());
  const sides = Array.from({ length: sound.numberOfChannels }, (_, i) => peaksOf(sound.getChannelData(i), MOST_BARS));
  const wave = sides[0].map((_, bar) => Math.max(...sides.map((side) => side[bar])));
  return { seconds: sound.duration, wave };
}
