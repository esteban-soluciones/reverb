// What a key press means. To the browser a remote control is one more keyboard, so this is about both.
// No page here, only the events: Node tests import it.

import { t } from '../i18n.js';

const UNNAMED = 'Unidentified'; // what the browser says when it can't tell
const TYPING = 229; // the number of any key that the on-screen keyboard, or another way of writing, is dealing with

/** What works without teaching anything. By name, and by place for a key that comes without a name. */
const USUAL = new Map([
  [' ', 'toggle'],
  ['Space', 'toggle'],
  ['Enter', 'toggle'],
  ['MediaPlayPause', 'toggle'],
  ['PageUp', 'up'],
  ['PageDown', 'down'],
]);

/** What the media keys ask for. The system can send the same press on its own too, without a key. */
const MEDIA = new Map([
  ['MediaPlayPause', 'toggle'],
  ['MediaPlay', 'toggle'],
  ['MediaPause', 'toggle'],
  ['MediaTrackNext', 'next'],
  ['MediaTrackPrevious', 'previous'],
]);

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'Fn', 'CapsLock', 'NumLock', 'ScrollLock']);
/** Esc always exits and Tab always moves on. The others leave the page. */
const RESERVED = /^(Escape|Tab|Browser.*|GoBack|GoHome)$/;

const NAMES = new Map([
  [' ', 'help.key.space'],
  ['Space', 'help.key.space'],
  ['Enter', 'remote.key.enter'],
  ['NumpadEnter', 'remote.key.enter'],
  ['Escape', 'help.key.esc'],
  ['ArrowUp', 'remote.key.arrowUp'],
  ['ArrowDown', 'remote.key.arrowDown'],
  ['ArrowLeft', 'remote.key.arrowLeft'],
  ['ArrowRight', 'remote.key.arrowRight'],
  ['PageUp', 'remote.key.pageUp'],
  ['PageDown', 'remote.key.pageDown'],
  ['Home', 'remote.key.home'],
  ['End', 'remote.key.end'],
  ['Insert', 'remote.key.insert'],
  ['Delete', 'remote.key.delete'],
  ['Backspace', 'remote.key.backspace'],
  ['ContextMenu', 'remote.key.menu'],
  ['.', 'remote.key.period'],
  ['Period', 'remote.key.period'],
  [',', 'remote.key.comma'],
  ['Comma', 'remote.key.comma'],
  ['MediaPlayPause', 'remote.key.media'],
  ['MediaPlay', 'remote.key.media'],
  ['MediaPause', 'remote.key.mediaPause'],
  ['MediaStop', 'remote.key.mediaStop'],
  ['MediaTrackNext', 'remote.key.mediaNext'],
  ['MediaTrackPrevious', 'remote.key.mediaPrevious'],
  ['MediaRewind', 'remote.key.rewind'],
  ['MediaFastForward', 'remote.key.forward'],
  ['AudioVolumeUp', 'remote.key.volumeUp'],
  ['AudioVolumeDown', 'remote.key.volumeDown'],
  ['AudioVolumeMute', 'remote.key.mute'],
]);

/**
 * Which button it is, whatever is held with it: its place on the keyboard or, for remotes that don't send it, its
 * name or its old number. Empty if there is nothing to tell it by.
 */
export function rawId({ code, key, keyCode }) {
  if (code && code !== UNNAMED) return code;
  if (keyCode === TYPING) return '';
  if (key && key !== UNNAMED) return `key:${key}`;
  return keyCode ? `num:${keyCode}` : '';
}

/** What is stored for a taught button. With Shift it is another one. */
export function keyId(event) {
  const raw = rawId(event);
  return raw && event.shiftKey ? `Shift+${raw}` : raw;
}

/** A key that only changes others. On its own it is never a press. */
export function isModifier({ key }) {
  return MODIFIERS.has(key);
}

/** @returns {'toggle' | 'up' | 'down' | null} */
export function usualAction(event) {
  if (event.shiftKey || isCombination(event)) return null;
  const name = event.key && event.key !== UNNAMED ? event.key : event.code;
  return USUAL.get(name) ?? null;
}

/** @returns {'toggle' | 'next' | 'previous' | null} what a media key asks for, whatever it was taught to do here */
export function mediaAsk({ key, code }) {
  return MEDIA.get(key) ?? MEDIA.get(code) ?? null;
}

/**
 * Whether a button can be taught.
 *
 * @returns {'ok' | 'combo' | 'taken' | 'unknown'} `combo` if it comes with Ctrl, Alt or Cmd, `taken` if the browser
 *   or the keyboard need it, `unknown` if there is nothing to tell it by
 */
export function teachable(event) {
  if (isCombination(event)) return 'combo';
  if (isModifier(event) || RESERVED.test(event.key) || RESERVED.test(event.code)) return 'taken';
  return rawId(event) ? 'ok' : 'unknown';
}

function isCombination({ ctrlKey, altKey, metaKey }) {
  return Boolean(ctrlKey || altKey || metaKey);
}

/**
 * A stored button in plain words.
 *
 * @param {string} id as `keyId` gives it
 * @param {string} [typed] what the key writes on this person's keyboard, which can be another letter
 */
export function keyName(id, typed) {
  if (id.startsWith('Shift+')) return `Shift + ${keyName(id.slice('Shift+'.length), typed)}`;
  if (!typed && id.startsWith('num:')) return t('remote.key.number', { n: id.slice('num:'.length) });
  const name = typed || id.replace(/^key:/, '').replace(/^(Key|Digit)(?=.$)/, '');
  if (NAMES.has(name)) return t(NAMES.get(name));
  return name.length === 1 ? name.toUpperCase() : name.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Milliseconds. What comes closer than this is the same press of a finger. */
const ONE_PRESS = 150;

/**
 * Tells the presses from what only looks like one. Some remotes send two keys for each press, and others send the
 * whole press again and again while the button is held.
 *
 * It takes only keys that have something to do at that moment: the first of two is the one that counts, and a
 * volume key that does nothing would take the place of the Enter that comes with it. So whoever uses it finds the
 * action first and leaves out the keys without one.
 *
 * `raw` is the button (`rawId`) and `id` what it is with Shift (`keyId`); `now` is in milliseconds.
 */
export class PressFilter {
  #heard = new Map(); // by button, when it last went down or up
  #seconds = new Set(); // the buttons whose last press was the second key of another
  #lastId = null; // of the last press
  #lastAt = -Infinity; // when it began or, if the remote sends it again, when it last did

  /**
   * @param {boolean} repeat as in the event
   * @returns {'press' | 'held' | 'echo' | 'second'} `held` is the keyboard repeating a key, `echo` the remote
   *   sending the press again, `second` the other key of the same press, also when it is repeated
   */
  down(raw, id, repeat, now) {
    const again = now - (this.#heard.get(raw) ?? -Infinity) < ONE_PRESS;
    this.#heard.set(raw, now);
    if (repeat) return this.#seconds.has(raw) ? 'second' : 'held';
    const withAnother = id !== this.#lastId && now - this.#lastAt < ONE_PRESS;
    if (withAnother || (again && this.#seconds.has(raw))) {
      this.#seconds.add(raw);
      return 'second';
    }
    this.#seconds.delete(raw);
    this.#lastId = id;
    this.#lastAt = now;
    return again ? 'echo' : 'press';
  }

  up(raw, now) {
    this.#heard.set(raw, now);
  }
}
