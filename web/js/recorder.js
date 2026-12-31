// Records from the microphone. Each part is stored as it arrives, so closing at any moment loses a few seconds at
// most. It has no screen, and it does not decide what happens to the take: whoever stops it keeps it or throws it away.

import { addPart, beginTake, changeRecordings, purgeRecordings, SHORTEST } from './recordings.js';
import { measure } from './sound.js';
import { EMPTIED, ignoreUnsaved, StoreError } from './store.js';
import { Levels, peaksOf, SILENCE } from './wave.js';

/** The first one that the browser has. If it closes suddenly, WebM loses almost nothing, and MP4 some seconds. */
const FORMATS = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];
const SOUND = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
const BITS_PER_SECOND = 64_000;
/** Twice what is asked for: a browser may go over it, but no second of sound takes more. */
const MOST_BYTES = (2 * BITS_PER_SECOND) / 8;
const PART = 3000; // in milliseconds, like the ones that follow
const BETWEEN_LEVELS = 100;
const MUTED_TOO_LONG = 3000;
/** Longer than this without a measure, the page was not running. One that nobody sees still runs once a second. */
const LONG_GAP = 2000;
/** The volume may take this long to be ready when it begins. */
const SLOW_TO_MEASURE = 1000;
/** The length of an audio comes at once, or on some phones maybe never. */
const PATIENCE = 3000;
/** How many samples are looked at to know the volume: a bit more than the ones between two levels. */
const SAMPLES = 8192;
const EARBUDS = /bluetooth|airpods|buds|headset|hands-?free|auricular/i;

/** `blocked`: there is no permission. `noMic`: there is none, or it can't be used. `secure`: the page has no https. */
export class MicError extends Error {
  constructor(code, cause) {
    super(`The microphone can't be used: ${code}`, { cause });
    this.code = code;
  }
}

/**
 * @param {(mime: string) => boolean} isSupported
 * @returns {string | null}
 */
export function chooseFormat(isSupported) {
  return FORMATS.find((mime) => isSupported(mime)) ?? null;
}

const formatHere = () => chooseFormat((mime) => MediaRecorder.isTypeSupported(mime));

/** @returns {'yes' | 'secure' | 'unsupported'} */
export function canRecord() {
  if (!isSecureContext) return 'secure';
  return navigator.mediaDevices && globalThis.MediaRecorder && formatHere() ? 'yes' : 'unsupported';
}

/**
 * Asks for the microphone. It stays open until the recorder stops or closes.
 *
 * @returns {Promise<Recorder>} it fails with a MicError
 */
export async function openMic() {
  const can = canRecord();
  if (can !== 'yes') throw new MicError(can === 'secure' ? 'secure' : 'noMic');
  try {
    return new Recorder(await navigator.mediaDevices.getUserMedia({ audio: SOUND }));
  } catch (error) {
    throw new MicError(['NotAllowedError', 'SecurityError'].includes(error.name) ? 'blocked' : 'noMic', error);
  }
}

class Recorder {
  /**
   * Called once if it ends without anybody asking, when all that could be stored is stored. `interrupted`: the
   * microphone or the browser stopped. `unsaved`: a part could not be stored, and `unsavedCode` says why; it can also
   * be the last one, while `stop` is waiting for it.
   *
   * @type {(why: 'interrupted' | 'unsaved') => void}
   */
  onEnd = () => {};

  #stream;
  #mic;
  #meter;
  #details = null; // what `start` was given
  #take = null;
  #isPauseAsked = false; // it may be asked while the take is not there yet
  #starting = null; // a promise, while `start` or `startOver` work
  #ending = null; // a promise, from the moment it ends

  constructor(stream) {
    this.#stream = stream;
    [this.#mic] = stream.getAudioTracks();
    this.#meter = openMeter(stream);
  }

  get micName() {
    return this.#mic.label || null;
  }

  get isEarbuds() {
    return EARBUDS.test(this.#mic.label);
  }

  /** How much is recorded, without the pauses. */
  get seconds() {
    return this.#take?.seconds ?? 0;
  }

  /** Why a part of the take could not be stored: `space`, `notSaved`, or null if all of them are. */
  get unsavedCode() {
    return this.#take?.unsavedCode ?? null;
  }

  /** How much of the take is stored, and is not lost if this page closes. */
  get savedSeconds() {
    return this.#take?.savedSeconds ?? 0;
  }

  /**
   * It is recording when this ends. If it can't, it fails with a StoreError or a MicError, and lets go of the
   * microphone. While this or `startOver` work, asking again gives the same promise.
   *
   * @param {{script: string | null, text: string, lang: 'en' | 'es'}} details
   */
  start(details) {
    return this.#tryTo(() => {
      this.#details = details;
      return this.#begin();
    });
  }

  /** While it is starting, it counts for the take that comes. */
  pause() {
    this.#isPauseAsked = true;
    this.#take?.pause();
  }

  resume() {
    this.#isPauseAsked = false;
    this.#take?.resume();
  }

  /**
   * Answers when all of it is stored, however it ended. If something could not be, `onEnd` was called before.
   *
   * @returns {Promise<{id: string | null, seconds: number, silent: boolean}>} without an id if it never started
   */
  async stop() {
    await this.#starting?.catch(() => {}); // whoever asked for it is told
    if (this.#take) await this.#end(this.#take);
    this.#release();
    return { id: this.#take?.id ?? null, seconds: this.seconds, silent: this.#take?.isSilent ?? false };
  }

  /**
   * Deletes the take and begins another with the same microphone. It fails like `start`. If the first one could not
   * be deleted, it is still whole, and `stop` gives it.
   */
  startOver() {
    return this.#tryTo(async () => {
      this.#checkMic(); // before deleting anything
      await this.#take.finish();
      await eraseTake(this.#take.id);
      this.#take = null; // from here on, nothing that comes from it counts
      await this.#begin();
    });
  }

  /** All that was recorded, also what could not be stored. */
  file() {
    return this.#take?.file() ?? new Blob();
  }

  /** Lets go of the microphone at once. If it was recording, that ends too, and it is stored. */
  close() {
    if (this.#take) this.#end(this.#take);
    this.#release();
  }

  #tryTo(work) {
    if (this.#starting) return this.#starting;
    this.#isPauseAsked = false;
    this.#starting = work()
      .catch((error) => {
        this.#release();
        throw error;
      })
      .finally(() => (this.#starting = null));
    return this.#starting;
  }

  async #begin() {
    this.#checkMic();
    const mime = formatHere();
    const id = await beginTake({ ...this.#details, mime });
    try {
      this.#checkMic(); // it may have gone, or somebody closed this, in the meantime
      const media = new MediaRecorder(this.#stream, { mimeType: mime, audioBitsPerSecond: BITS_PER_SECOND });
      const take = new Take({ id, media, mic: this.#mic, meter: this.#meter, end: (why) => this.#end(take, why) });
      this.#take = take;
    } catch (error) {
      await eraseTake(id).catch(() => {}); // it is empty: if it stays, it goes when the app opens again
      throw error instanceof MicError ? error : new MicError('noMic', error);
    }
    if (this.#isPauseAsked) this.#take.pause();
  }

  #checkMic() {
    if (this.#mic.readyState === 'ended') throw new MicError('noMic');
  }

  /** @param {'interrupted' | 'unsaved'} [why] nothing if somebody asked for it */
  #end(take, why) {
    if (take !== this.#take) return null;
    this.#ending ??= this.#finish(take, why);
    this.#release();
    return this.#ending;
  }

  async #finish(take, why) {
    await take.finish();
    await take.correct();
    const reason = take.unsavedCode ? 'unsaved' : why;
    if (!reason) return;
    try {
      this.onEnd(reason);
    } catch (error) {
      reportError(error); // whoever waits for `stop` still needs the take
    }
  }

  #release() {
    this.#mic.stop();
    this.#meter.close();
  }
}

/** One recording, from its first sound until all of it is stored. */
class Take {
  id;
  /** Why some part could not be stored, as in a StoreError, or null. */
  unsavedCode = null;

  #media;
  #meter;
  #end;
  #parts = [];
  #saving = Promise.resolve();
  #stored = null; // what the database has, as `{parts, seconds, wave}`
  #stopped;
  #isOver = false;
  #finished = null; // a promise, once it is over
  #counted = 0; // the milliseconds until the last pause
  #since = null; // when it went on after it, or null if it is not recording
  #levels = new Levels();
  #levelCount = 0;
  #timer;
  #lastMeasure; // when it was tried
  #wasHeard = false; // whether the volume could be measured at some moment
  #wasMissed = false; // and whether at some moment it could not
  #mute = null; // the one that is going on, as `{since, timer}`
  #isDoubtful = false; // whether the clock may have gone on without sound
  #listening = new AbortController();

  /**
   * @param {object} options
   * @param {(why: 'interrupted' | 'unsaved') => void} options.end called when it can't go on
   */
  constructor({ id, media, mic, meter, end }) {
    this.id = id;
    this.#media = media;
    this.#meter = meter;
    this.#end = end;
    media.addEventListener('dataavailable', ({ data }) => this.#store(data));
    media.addEventListener('error', () => this.#interrupt());
    this.#stopped = new Promise((resolve) => media.addEventListener('stop', resolve)); // the last part comes before
    this.#stopped.then(() => this.#interrupt());
    media.start(PART);
    this.#startClock();
    this.#timer = setInterval(() => this.#measure(), BETWEEN_LEVELS);
    this.#watch(mic);
  }

  get seconds() {
    return (this.#counted + (this.#since === null ? 0 : performance.now() - this.#since)) / 1000;
  }

  get savedSeconds() {
    return this.#stored?.seconds ?? 0;
  }

  /** Never true only because the volume could not be measured. */
  get isSilent() {
    return this.#wasHeard && !this.#wasMissed && this.#levels.max < SILENCE;
  }

  /** Null if nothing could be measured. */
  get #wave() {
    return this.#wasHeard ? this.#levels.bars() : null;
  }

  file() {
    return new Blob(this.#parts, { type: this.#media.mimeType });
  }

  pause() {
    if (this.#media.state !== 'recording') return;
    this.#measure();
    this.#media.pause();
    this.#stopClock();
  }

  resume() {
    if (this.#media.state !== 'paused') return;
    this.#media.resume();
    this.#startClock();
  }

  /** Ends it, if it was not over, and waits until all of it is stored, or can't be. */
  finish() {
    this.#finished ??= this.#finish();
    return this.#finished;
  }

  async #finish() {
    this.#isOver = true;
    this.#measure();
    this.#endMute();
    this.#stopClock();
    this.#listening.abort();
    clearInterval(this.#timer);
    if (this.#media.state !== 'inactive') this.#media.stop();
    await this.#stopped;
    await this.#saving;
  }

  /**
   * If the clock can be wrong, the length and the wave become the ones of the sound. Without an answer that can be
   * true, or if they can't be stored, they stay as they are. It goes after `finish`: the sound is already safe.
   */
  async correct() {
    if (!this.#isDoubtful) return;
    this.#isDoubtful = false;
    const all = { parts: this.#parts, seconds: this.seconds, wave: this.#wave };
    const right = await this.#corrected(all);
    // Without space, what is stored is less than what there is.
    const stored = this.unsavedCode ? this.#stored && (await this.#corrected(this.#stored)) : right;
    if (right) this.#counted = right.seconds * 1000;
    if (!stored) return;
    const write = () => changeRecordings([{ id: this.id, patch: stored }]);
    try {
      await write().catch(write);
    } catch (error) {
      ignoreUnsaved(error);
      // The recording has the other length still: `stop` can't say another one.
      if (!this.unsavedCode) this.#counted = (this.#stored?.seconds ?? 0) * 1000;
    }
  }

  /** @returns {Promise<{seconds: number, wave: number[] | null} | null>} null if there is no way to know */
  async #corrected({ parts, seconds, wave }) {
    const sound = new Blob(parts, { type: this.#media.mimeType });
    const real = await lengthOf(sound);
    if (real === null || !canLast(real, sound.size, seconds)) return null;
    // Even if it is true, whoever finds less than a second throws the take away, and nobody asked for that.
    const least = sound.size > 0 && seconds >= SHORTEST ? SHORTEST : 0;
    // What was not sound is at the end: the microphone was gone before the page knew.
    return { seconds: Math.max(real, least), wave: wave?.slice(0, Math.round((wave.length * real) / seconds)) ?? null };
  }

  /** Something that nobody asked for. The page may know of it long after it happened. */
  #interrupt() {
    if (this.#isOver) return;
    this.#isDoubtful = true;
    this.#end('interrupted');
  }

  /** When a call comes in, or another app takes the microphone, it goes on without any sound. */
  #watch(mic) {
    const { signal } = this.#listening;
    mic.addEventListener('ended', () => this.#interrupt(), { signal });
    mic.addEventListener('mute', () => this.#beginMute(), { signal });
    mic.addEventListener('unmute', () => this.#endMute(), { signal });
    if (mic.muted) this.#beginMute();
  }

  #beginMute() {
    if (this.#mute) return;
    const timer = setTimeout(() => this.#interrupt(), MUTED_TOO_LONG);
    this.#mute = { since: performance.now(), timer };
  }

  /** The timer may be late: what counts is how long it lasted. */
  #endMute() {
    if (!this.#mute) return;
    const { since, timer } = this.#mute;
    this.#mute = null;
    this.#isDoubtful = true;
    clearTimeout(timer);
    if (performance.now() - since >= MUTED_TOO_LONG) this.#interrupt();
  }

  #startClock() {
    this.#since = performance.now();
    this.#lastMeasure = this.#since;
  }

  #stopClock() {
    this.#counted = this.seconds * 1000;
    this.#since = null;
  }

  #store(data) {
    if (data.size === 0) return;
    this.#parts.push(data);
    this.#measure(); // so that the wave is as long as the clock says
    const progress = { seconds: this.seconds, wave: this.#wave };
    const parts = [...this.#parts];
    this.#saving = this.#saving.then(async () => {
      if (this.unsavedCode) return; // after a gap, what follows can't be played
      try {
        await addPart(this.id, data, progress);
        this.#stored = { parts, ...progress };
      } catch (error) {
        this.unsavedCode = error instanceof StoreError ? error.code : 'notSaved';
        if (!(error instanceof StoreError)) reportError(error);
        if (!this.#isOver) this.#end('unsaved');
      }
    });
  }

  /** The browser delays this when it is busy or out of sight: the wave has as many levels as it should by now. */
  #measure() {
    if (this.#since === null) return;
    const now = performance.now();
    if (now - this.#lastMeasure > LONG_GAP) {
      this.#isDoubtful = true;
      this.#wasMissed = true;
    }
    this.#lastMeasure = now;
    const level = this.#meter.read();
    if (level !== null) this.#wasHeard = true;
    else if (this.#wasHeard || this.seconds * 1000 > SLOW_TO_MEASURE) this.#wasMissed = true;
    const due = Math.floor((this.seconds * 1000) / BETWEEN_LEVELS);
    for (; this.#levelCount < due; this.#levelCount += 1) this.#levels.add(level ?? 0);
  }
}

/**
 * Measures the volume of the microphone. Recording does not depend on it: `read` gives null while it can't.
 *
 * @returns {{read: () => number | null, close: () => void}}
 */
function openMeter(stream) {
  let context = null;
  const close = () => context?.close().catch(() => {}); // it was already
  try {
    context = new AudioContext();
    const analyser = new AnalyserNode(context, { fftSize: SAMPLES });
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(SAMPLES);
    return {
      read() {
        if (context.state !== 'running') {
          context.resume().catch(() => {});
          return null;
        }
        analyser.getFloatTimeDomainData(samples);
        return peaksOf(samples, 1)[0];
      },
      close,
    };
  } catch {
    close(); // some browsers can't connect a microphone with another rate, such as the one of some earbuds
    return { read: () => null, close };
  }
}

/** How long a sound lasts, in seconds, or null if the browser can't tell in time. */
async function lengthOf(blob) {
  if (blob.size === 0) return 0;
  return measure(blob, PATIENCE).catch(() => null);
}

/**
 * Whether a sound of this many bytes can last what the browser says, in seconds, when the clock said `counted`: that
 * one never stops while there is sound.
 */
function canLast(seconds, bytes, counted) {
  return seconds <= counted && seconds >= bytes / MOST_BYTES;
}

/** Deletes a take for good, without Undo. Once it is marked it is over: if the rest fails, undo.js finishes it. */
export async function eraseTake(id) {
  await changeRecordings([{ id, patch: { deletedBy: EMPTIED } }]);
  await purgeRecordings([{ id, deletedBy: EMPTIED }]).catch(ignoreUnsaved);
}
