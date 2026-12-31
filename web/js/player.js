// What plays a recording: an <audio> element that nobody sees. The script page and the full screen are built on it.
//
// The state comes from what the element says, not from what it was asked: a phone pauses and goes on by itself.
// The length is the one stored with the recording: a WebM file made of parts says it is infinite until all of it
// has been heard.

import { audioOf, setSpeed } from './recordings.js';
import { release } from './sound.js';
import { StoreError } from './store.js';

/**
 * Gets a recording ready to play. It returns at once and loads by itself.
 *
 * @param {{id: string, seconds: number, speed: number}} recording it may be a take that is not kept yet
 * @param {object} [options]
 * @param {(state: 'loading' | 'ready' | 'playing' | 'paused' | 'ended' | 'blocked' | 'broken') => void}
 *   [options.onState] each change. It begins `loading`, without a call
 * @param {() => void} [options.onTime] each frame while it plays and the page is seen
 */
export function openPlayer(recording, options) {
  return new Player(recording, options);
}

class Player {
  #id;
  #seconds;
  #speed;
  #onState;
  #onTime;

  #audio = new Audio();
  #url = null; // of the sound, once it has been read
  #state = 'loading';
  #wanted = false; // asked to play while loading
  #opened; // a promise that is over when `loading` is
  #open;
  #frame = 0;
  #ending = new AbortController();

  constructor({ id, seconds, speed }, { onState = () => {}, onTime = () => {} } = {}) {
    this.#id = id;
    this.#seconds = seconds;
    this.#speed = speed;
    this.#onState = onState;
    this.#onTime = onTime;
    this.#opened = new Promise((resolve) => (this.#open = resolve));
    this.#audio.preservesPitch = true;
    this.#pace();
    this.#listen();
    this.#load();
  }

  get state() {
    return this.#state;
  }

  /** In seconds, never past `seconds`. At the end it is `seconds`, also if the file is a little shorter. */
  get position() {
    if (this.#state === 'ended') return this.#seconds;
    return this.#clamp(this.#audio.currentTime);
  }

  get seconds() {
    return this.#seconds;
  }

  get speed() {
    return this.#speed;
  }

  /** Follows the one that the recording already has, when something else changed it. */
  set speed(value) {
    if (value === this.#speed) return;
    this.#speed = value;
    this.#pace();
  }

  /** False until it is loaded. */
  get canJump() {
    return this.#audio.seekable.length > 0;
  }

  /**
   * From the end, it begins again. It never fails: `state` tells what happened. While loading, it plays when that is
   * over.
   */
  play() {
    if (this.#destroyed || this.#state === 'broken') return Promise.resolve();
    if (this.#state !== 'loading') return this.#start();
    // A phone only lets an element play if it was asked something during a tap. This is that, and `#start` may
    // come when the tap is long over.
    this.#audio.load();
    this.#wanted = true;
    return this.#opened.then(() => {
      if (this.#wanted) return this.#start();
    });
  }

  pause() {
    this.#wanted = false;
    this.#audio.pause();
  }

  toggle() {
    if (this.#wanted || !this.#audio.paused) this.pause();
    else this.play();
  }

  /** It neither plays nor pauses. While loading there is nowhere to jump to. */
  seek(seconds) {
    if (this.#destroyed || !this.canJump) return;
    this.#audio.currentTime = this.#clamp(seconds);
    if (this.#state === 'ended' && !this.#audio.ended) this.#set('paused');
  }

  /** How fast it is heard, from 0.6 to 1.5. It is kept with the recording. */
  async setSpeed(value) {
    if (this.#destroyed) return;
    this.speed = value;
    await setSpeed(this.#id, value);
  }

  /** Cuts the sound. From here on it does nothing and says nothing, whatever it is asked. */
  destroy() {
    if (this.#destroyed) return;
    this.#ending.abort();
    this.#wanted = false;
    cancelAnimationFrame(this.#frame);
    release(this.#audio, this.#url);
    this.#open();
  }

  get #destroyed() {
    return this.#ending.signal.aborted;
  }

  async #load() {
    const read = () => audioOf(this.#id);
    let blob;
    try {
      blob = await read().catch(read); // the database can fail once: that is not a broken recording
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      this.#break();
      return;
    }
    if (this.#destroyed) return;
    this.#url = URL.createObjectURL(blob);
    this.#audio.src = this.#url;
  }

  async #start() {
    if (this.#destroyed || this.#state === 'broken') return;
    this.#wanted = false;
    try {
      await this.#audio.play();
    } catch (error) {
      if (error.name === 'NotAllowedError') this.#set('blocked');
      else if (error.name === 'NotSupportedError') this.#break();
      else if (error.name !== 'AbortError') throw error; // `AbortError`: paused or destroyed before it began
    }
  }

  #listen() {
    const { signal } = this.#ending;
    const listen = (type, listener) => this.#audio.addEventListener(type, listener, { signal });

    listen('loadedmetadata', () => {
      if (this.#state === 'loading') this.#set('ready');
      this.#open();
    });
    listen('error', () => this.#break());
    listen('playing', () => {
      this.#set('playing');
      this.#run();
    });
    listen('pause', () => {
      if (!this.#audio.ended) this.#set('paused'); // at the end it pauses too, just before `ended`
    });
    listen('ended', () => {
      if (this.#audio.ended) this.#set('ended'); // by now it may have jumped back
    });
  }

  #break() {
    this.#set('broken');
    this.#open();
  }

  /** Nothing comes after `broken`. */
  #set(state) {
    if (this.#destroyed || this.#state === 'broken' || this.#state === state) return;
    this.#state = state;
    this.#onState(state);
  }

  /** Tells the time in each frame while it plays. The frames of a page that nobody sees stop. */
  #run() {
    if (this.#frame) return;
    const step = () => {
      this.#frame = 0;
      if (this.#destroyed || this.#state !== 'playing') return;
      this.#onTime();
      if (!this.#destroyed) this.#frame ||= requestAnimationFrame(step);
    };
    this.#frame = requestAnimationFrame(step);
  }

  #pace() {
    // Loading a sound goes back to the default rate.
    this.#audio.defaultPlaybackRate = this.#speed;
    this.#audio.playbackRate = this.#speed;
  }

  #clamp(seconds) {
    return Math.min(this.#seconds, Math.max(0, seconds));
  }
}
