// Short messages at the bottom of the screen, or at the top while a sheet is open, one at a time. The ones with
// Undo stay longer, and nothing takes their place: the plain messages wait for them, and are all said in turn. Errors
// and the answers to Undo go first.

import { h, returnFocus } from '../dom.js';
import { getLang, t } from '../i18n.js';
import { button, iconButton } from './controls.js';

const PLAIN_TIME = 4000;
const UNDO_TIME = 10_000;
const FADE_TIME = 220; // as in base.css

let shown = null; // `{text, lang, isFirst, steps, clock, el, cameFrom}`; `el` is null while a full screen hides it
const next = []; // the plain messages that wait: `{text, lang, isFirst}`, with the ones that go first at the beginning
let hidden = false;
let raised = false;

/** Says something for 4 seconds. */
export function toast(text) {
  say({ text, lang: getLang(), isFirst: false });
}

/** The same, for an error or for the answer to Undo: it goes before the other plain messages. */
export function toastNow(text) {
  say({ text, lang: getLang(), isFirst: true });
}

function say(words) {
  const ahead = words.isFirst ? next.filter(({ isFirst }) => isFirst).length : next.length;
  // The same error is on screen, and would come right after itself: it only stays longer.
  if (words.isFirst && ahead === 0 && shown?.isFirst && shown.el && shown.text === words.text) return shown.clock.restart();
  if (hidden || shown?.steps.length > 0 || ahead > 0 || (shown?.isFirst && next.length > 0)) {
    if (next[ahead - 1]?.text !== words.text) next.splice(ahead, 0, words);
    return;
  }
  // The one that was there may have just come: it is said again after this one.
  if (words.isFirst && shown && !shown.isFirst) next.unshift({ text: shown.text, lang: shown.lang, isFirst: false });
  show(words, [], PLAIN_TIME);
}

/**
 * Says something that can be undone for 10 seconds. If another one comes meanwhile, the 10 seconds start
 * again and Undo takes back both.
 *
 * @param {string} text with several to undo, the last text is the one that stays: it should speak for all
 * @param {object} step
 * @param {() => void | Promise<void>} step.undo the person asked to undo it
 * @param {() => void | Promise<void>} step.expired it can no longer be undone
 */
export function undoToast(text, step) {
  const words = { text, lang: getLang() };
  if (!shown?.steps.length) return show(words, [step], UNDO_TIME);
  Object.assign(shown, words);
  shown.steps.push(step);
  shown.clock.restart();
  if (shown.el) write(shown);
}

/** A hidden tab hears nothing of a pointer that goes away: without this, the message would wait for ever. */
document.addEventListener('visibilitychange', () => {
  if (document.hidden) shown?.clock.release();
});

/** For the full screens. The clock goes on: if there is time left when they close, the message is back. */
export function hideToasts(hide) {
  if (hide === hidden) return;
  hidden = hide;
  if (!hidden) return shown ? place(shown) : showNext();
  if (!shown) return;
  shown.el.remove();
  shown.el = null;
  shown.clock.release();
}

/**
 * For the sheets, which offer things where the messages are. The one on screen goes up when a sheet opens, and does
 * not come down again: someone may be reading it.
 */
export function raiseToasts(raise) {
  raised = raise;
  if (!raise || !shown?.el) return;
  shown.el.classList.add('up');
  shown.clock.release('pointer'); // it is not on the message any more
}

function show(words, steps, time) {
  if (shown) take(shown);
  shown = { ...words, steps, el: null, clock: makeClock(time, () => finish('expired')) };
  if (!hidden) place(shown);
}

function showNext() {
  if (hidden || shown || next.length === 0) return;
  show(next.shift(), [], PLAIN_TIME);
}

/** @param {'undo' | 'expired'} outcome */
function finish(outcome) {
  const { steps, el, cameFrom } = shown;
  const hadFocus = Boolean(el?.contains(document.activeElement));
  take(shown);
  shown = null;
  for (const step of outcome === 'undo' ? steps.toReversed() : steps) run(step[outcome]);
  if (hadFocus) returnFocus(cameFrom);
  showNext();
}

/** One that fails is reported, and does not stop the others: each may be bringing back a different script. */
async function run(work) {
  try {
    await work();
  } catch (error) {
    reportError(error);
  }
}

/** Stops its clock and fades it out. */
function take({ clock, el }) {
  clock.cancel();
  if (!el) return;
  el.inert = true;
  el.classList.add('off');
  setTimeout(() => el.remove(), FADE_TIME);
}

function place(message) {
  const { clock } = message;
  message.el = h(
    'div',
    {
      class: raised ? 'toast up' : 'toast',
      onpointermove: () => clock.hold('pointer'), // not `onpointerenter`: it may come up under one that is still
      onpointerleave: () => clock.release('pointer'),
      onfocusin: ({ relatedTarget }) => {
        clock.hold('focus');
        if (relatedTarget && !message.el.contains(relatedTarget)) message.cameFrom = relatedTarget;
      },
      onfocusout: ({ relatedTarget }) => {
        if (!message.el.contains(relatedTarget)) clock.release('focus');
      },
    },
    h('span', { class: 'message' }),
    message.steps.length > 0 && button('', { kind: 'text', on: () => finish('undo') }),
    iconButton('close', '', () => finish('expired')),
  );
  write(message);
  document.getElementById('toast').append(message.el);
}

/**
 * Puts the words in, without touching the buttons themselves: whoever is on one stays on it. The text can be
 * older than the language of the app now, so it says its own.
 */
function write({ el, text, lang }) {
  const undo = el.querySelector('.btn');
  el.lang = getLang();
  Object.assign(el.querySelector('.message'), { textContent: text, lang });
  if (undo) undo.textContent = t('common.undo');
  el.querySelector('.icon-btn').setAttribute('aria-label', t('common.dismissToast'));
}

/** Calls `done` after `time`, without counting while something holds it. */
function makeClock(time, done) {
  const holders = new Set();
  let left = time;
  let startedAt;
  let timer;

  function run() {
    startedAt = performance.now();
    timer = setTimeout(done, left);
  }

  run();
  return {
    hold(holder) {
      if (holders.size === 0) {
        clearTimeout(timer);
        left -= performance.now() - startedAt;
      }
      holders.add(holder);
    },
    /** Lets go of one holder, or of all. */
    release(holder) {
      if (holders.size === 0) return;
      if (holder) holders.delete(holder);
      else holders.clear();
      if (holders.size === 0) run();
    },
    restart() {
      left = time;
      if (holders.size > 0) return;
      clearTimeout(timer);
      run();
    },
    cancel() {
      clearTimeout(timer);
      holders.clear();
    },
  };
}
