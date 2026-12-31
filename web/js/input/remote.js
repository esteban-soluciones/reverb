// Turns the buttons of a remote control into actions for whatever is on screen. To the browser a remote is one more
// keyboard: this hears every key before anybody else, takes the ones that have something to do, and lets the rest go
// on to the shortcuts and to the browser. A page can't know that there is a remote, only that a key arrived.

import { currentRoute } from '../navigation.js';
import { isSheetOpen } from '../ui/sheet.js';
import { PressFilter, isModifier, keyId, mediaAsk, rawId, teachable, usualAction } from './keys.js';
import { actionOf } from './taught.js';

/**
 * What a place can do with the buttons. What it lacks, or can't do at that moment, is left to the shortcuts.
 *
 * @typedef {object} Actions
 * @property {() => void} toggle play or pause
 * @property {(direction: 1 | -1, repeat: boolean) => void} [move] 1 goes on in the text, and goes on until `stop`.
 *   `repeat` is the same press, sent again
 * @property {(now: boolean) => void} [stop] goes with `move`: the button came up; `now` if it has to stop at once
 * @property {(direction: 1 | -1) => void} [speed]
 * @property {() => void} [restart]
 * @property {() => boolean} [ready] whether it can do anything now
 */

/** Milliseconds in which play / pause does nothing after a full screen opens or closes: a double press is one. */
const AFTER_OPENING = 350;
const AFTER_CLOSING = 800;
/** A button that is held is heard again sooner than this. After it, its key up got lost. */
const LONGEST_SILENCE = 2000;
/** Some remotes send two keys for one press. The one without an action is heard this close to the other. */
const SAME_PRESS = 150;
/** The earbuds can send a press as a media key and through the system. This close, the two are the same one. */
const BOTH_WAYS = 400;

const CONTROL = 'button, a[href], input, select, [tabindex="0"]';
/** The keys that a control answers to, or that scroll from it. */
const CONTROL_KEYS = /^( |Enter|Home|End|Arrow.+|Page.+)$/;

const DOES = {
  toggle: 'toggle',
  up: 'move',
  down: 'move',
  faster: 'speed',
  slower: 'speed',
  restart: 'restart',
};
const DIRECTION = { up: -1, down: 1, faster: 1, slower: -1 };

let page = null; // the actions of the page or the full screen
let floating = null;
let setUp = null; // the sheet where the buttons are taught
let wasFull = false;
let changedAt = -Infinity; // when a full screen last opened or closed

const filter = new PressFilter(); // one for all the windows, as their clock: `performance.now()` of this one
let actedAt = -Infinity; // when a button with something to do was last heard
const keyAt = new Map(); // by what it asks for, when a press last came as a media key
const deviceAt = new Map(); // and through the system
let isDeaf = () => false; // see `ignoreWhile`
let moving = null; // `{place, raw, win, timer}`: who is moving the text, and the button that does it

/** Call once, when the first page is on screen. */
export function startRemote() {
  listenIn(window);
}

/** @param {Actions | null} actions of the page on screen. A full screen gives them even if it has none */
export function setActions(actions) {
  const { full } = currentRoute();
  if (full !== wasFull) changedAt = performance.now();
  wasFull = full;
  leave(page);
  page = actions;
}

/** @param {Actions | null} actions of the floating window, while it is open */
export function setFloatingActions(actions) {
  leave(floating);
  floating = actions;
}

/**
 * Does what the earbuds asked for through the system, unless the same press has already come as a key.
 *
 * @param {'toggle' | 'next' | 'previous'} ask
 * @param {() => void} act
 */
export function fromDevice(ask, act) {
  const now = performance.now();
  if (isRecent(keyAt, ask, now)) return;
  deviceAt.set(ask, now);
  if (!isDeaf()) act();
}

/** While `test` says so, the buttons do nothing in the page, nor what comes from the system. The keys are taken. */
export function ignoreWhile(test) {
  isDeaf = test;
}

/**
 * The sheet takes every key while it is open.
 *
 * @param {object | null} sheet either it is being taught a button or it is trying them
 * @param {(id: string, typed: string) => void} [sheet.learn] there is a new button, and what its key writes
 * @param {(why: 'combo' | 'taken' | 'unknown') => void} [sheet.refuse] and it can't be taught
 * @param {Actions} [sheet.actions]
 * @param {(action: string | null, id: string, typed: string) => void} [sheet.did] what a button did, or nothing
 * @param {() => void} sheet.released a button came up
 */
export function setSetUp(sheet) {
  leave(setUp?.actions);
  setUp = sheet;
}

/**
 * Hears the keys of another window too: they don't reach this one.
 *
 * @param {Window} win
 * @returns {() => void} how to stop
 */
export function listenIn(win) {
  const ending = new AbortController();
  const { signal } = ending;
  const down = new Map(); // the buttons that were taken and are still down, and whether the filter knows of them
  const heard = new Map(); // by button, `{at, up}`: when it was last heard, and whether it was coming up
  const singly = new Set(); // the buttons whose key up got lost: they don't go on until one arrives
  let byTab = false; // whoever uses this window got to where the focus is with Tab

  function onKeyDown(event) {
    if (event.key === 'Tab') byTab = true;
    if (event.key === 'Tab' || event.key === 'Escape' || event.isComposing || isModifier(event)) return;
    const verdict = teachable(event);
    if (verdict === 'combo') {
      if (!event.repeat) setUp?.refuse?.(verdict);
      return;
    }
    const inPage = win === window && !currentRoute().full; // with the menu, where a key can be for something else
    if (event.key === 'F5' && (!inPage || setUp)) event.preventDefault(); // presenters send it, and the place would be lost

    const now = performance.now();
    const raw = rawId(event);
    const repeat = isHeld(event, raw, now);
    const onControl = byTab && event.target.closest?.(CONTROL) != null;
    const forControl = onControl && CONTROL_KEYS.test(event.key);
    const typed = event.key?.length === 1 && event.key !== ' ' ? event.key : '';

    if (setUp?.learn) {
      if (forControl) return;
      take(event, raw);
      if (repeat) return;
      if (verdict !== 'ok') return setUp.refuse(verdict);
      down.set(raw, true);
      if (filter.down(raw, keyId(event), false, now) === 'press') setUp.learn(keyId(event), typed);
      return;
    }
    if (isField(event.target) || (forControl && inPage)) return;
    if (win === window && !setUp && isSheetOpen()) return; // another sheet: its keys are its own

    const id = keyId(event);
    const own = actionOf(id);
    const place = placeFor(win, own !== null || event.key === 'MediaPlayPause');
    const action = own ?? (raw && usualActionHere(event, { onControl, scrolls: inPage && place === page }));
    if (!action || !can(place, action)) {
      if (setUp) {
        if (!repeat && now - actedAt >= SAME_PRESS) setUp.did(null, id, typed);
        if (CONTROL_KEYS.test(event.key)) take(event, raw);
      } else if (own && !inPage) take(event, raw); // it must not do what its key did before it was taught
      return;
    }

    if (!repeat && down.has(raw)) singly.add(raw); // down again, and it never came up
    take(event, raw);
    down.set(raw, true);
    actedAt = now;
    let kind = filter.down(raw, id, repeat, now);
    // The space bar is of a keyboard, where two quick presses are two. A remote that sends it can be taught.
    if (kind === 'echo' && !own && isSpace(event)) kind = 'press';
    if (kind === 'second') return;
    if (kind === 'press') {
      const ask = mediaAsk(event);
      if (isRecent(deviceAt, ask, now)) return; // `fromDevice` did it
      if (ask) keyAt.set(ask, now);
      letGo();
    }
    if (place === page && isDeaf()) return;
    if (DOES[action] === 'speed') place.speed(DIRECTION[action]);
    else if (DOES[action] === 'move' && kind !== 'held') move(place, DIRECTION[action], kind === 'echo', raw);
    else if (kind === 'press' && !(action === 'toggle' && isSecondOfTwo(now, own, event))) place[action]();
    if (kind === 'press') setUp?.did(action, id, typed);
  }

  function onKeyUp(event) {
    const raw = rawId(event);
    const now = performance.now();
    heard.set(raw, { at: now, up: true });
    if (!down.has(raw)) return;
    if (down.get(raw)) filter.up(raw, now);
    down.delete(raw);
    singly.delete(raw);
    swallow(event);
    if (moving?.raw === raw && moving.win === win) letGo();
    setUp?.released();
  }

  /**
   * Whether it is a press that goes on. A system that missed the key up can mark the next presses as repeats too:
   * those are new ones.
   */
  function isHeld({ repeat }, raw, now) {
    const last = heard.get(raw);
    heard.set(raw, { at: now, up: false });
    const held = repeat && (!last || (!last.up && now - last.at < LONGEST_SILENCE));
    // Any button: of the two keys that a held one can send, only the last one repeats.
    if (held && moving?.win === win) waitForSilence();
    return held;
  }

  function move(place, direction, again, raw) {
    letGo();
    moving = { place, raw, win, timer: null };
    waitForSilence();
    place.move(direction, again);
    if (singly.has(raw)) letGo();
  }

  function take(event, raw) {
    if (!down.has(raw)) down.set(raw, false);
    swallow(event);
  }

  /** The keys that were down can come up in another window, or never. */
  function forget() {
    if (moving?.win === win) letGo(true);
    down.clear();
    heard.clear();
    setUp?.released();
  }

  const first = { capture: true, signal };
  win.addEventListener('pointerdown', () => (byTab = false), first);
  win.addEventListener('keydown', onKeyDown, first);
  win.addEventListener('keyup', onKeyUp, first);
  win.addEventListener('blur', forget, { signal });
  win.document.addEventListener('visibilitychange', () => win.document.hidden && forget(), { signal });
  return () => {
    forget();
    ending.abort();
  };
}

/**
 * Who gets a key: the sheet, then the floating window if it has the focus; from the page, the full screen, the
 * floating window and the page.
 *
 * @param {boolean} forAll whether the floating window takes it too when the page is in front: a key that is usual in
 *   both is only for the one that has the focus
 */
function placeFor(win, forAll) {
  if (setUp) return setUp.actions;
  if (floating && win !== window) return floating;
  if (currentRoute().full) return page;
  if (floating && forAll) return floating;
  return win === window ? page : null;
}

/** What a key does without being taught, in that place. */
function usualActionHere(event, { onControl, scrolls }) {
  if (onControl && (isSpace(event) || event.key === 'Enter')) return null; // it presses the control
  if (scrolls && isSpace(event)) return null;
  return usualAction(event);
}

function can(place, action) {
  if (!place || (place.ready && !place.ready())) return false;
  return Boolean(place[DOES[action]]);
}

/** Whether the same was asked for the other way just before: then it is one press. */
function isRecent(times, ask, now) {
  return now - (times.get(ask) ?? -Infinity) < BOTH_WAYS;
}

/** The play / pause of a double press, that finds another screen than the first one. */
function isSecondOfTwo(now, own, event) {
  if (setUp || (!own && isSpace(event))) return false; // the space bar is of a keyboard: it answers at once
  return now - changedAt < (currentRoute().full ? AFTER_OPENING : AFTER_CLOSING);
}

/** Its timer is of the window that hears the key: those of a tab nobody sees run slowly. */
function waitForSilence() {
  const { win } = moving;
  win.clearTimeout(moving.timer);
  moving.timer = win.setTimeout(() => letGo(), LONGEST_SILENCE);
}

/** The text finishes the lines of the press; with `now`, it stops where it is. */
function letGo(now = false) {
  if (!moving) return;
  const { place, win, timer } = moving;
  moving = null;
  win.clearTimeout(timer);
  place.stop(now);
}

/** That place is not there any more. */
function leave(place) {
  if (moving && moving.place === place) letGo(true);
}

/** Where keys write or choose something. A bar is not one: a tap leaves the focus on it. */
function isField(element) {
  return element.isContentEditable || element.closest?.('input:not([type=range]), textarea, select') != null;
}

function isSpace({ key, code }) {
  return key === ' ' || code === 'Space';
}

function swallow(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}
