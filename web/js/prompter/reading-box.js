// The text of a script, to read it aloud while something else goes on. The person moves it as any page, or with the
// buttons of a remote; it can also be told to show a part of it.

import { h } from '../dom.js';
import { t } from '../i18n.js';
import { MARKER, PUSH_LINES, PUSH_LINES_PER_SECOND, pushedLines } from './motion.js';

/** In milliseconds. Whoever moves the text wants to read there: nothing else moves it for this long. */
const BY_HAND = 2500;
/** After a longer pause between frames the text goes on from where it was, without a jump. */
const LONGEST_FRAME = 0.1;

/**
 * @param {string} text with some words
 * @param {'en' | 'es'} lang the one of the text
 * @param {{size: number}} options the size of the letters, in px
 */
export function readingBox(text, lang, { size }) {
  const lines = text.split('\n').filter((line) => line.trim()); // the margin of a paragraph is its blank line
  const paragraphs = lines.map((line) => h('p', null, line));
  // It gets the focus so that a keyboard can move it.
  const el = h('div', { class: 'reading-box', role: 'region', 'aria-label': t('script.text'), lang, tabindex: 0 }, paragraphs);
  el.style.fontSize = `${size}px`;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');

  let shown = 0; // where `showShare` left it: anywhere else, somebody moved it
  let movedAt = -Infinity;
  let pushing = null; // `{direction, lines, held}`: `lines` are the ones still to go
  let place = 0; // the exact one: what is scrolled can be rounded
  let frame = 0;
  let jumps; // the timer of a button that is held, for who prefers less motion

  function notice() {
    if (Math.abs(el.scrollTop - shown) <= 1) return;
    shown = el.scrollTop;
    movedAt = performance.now();
  }
  el.addEventListener('scroll', notice, { passive: true });

  function moveBy(lines) {
    if (Math.abs(el.scrollTop - place) > 1) place = el.scrollTop;
    const last = el.scrollHeight - el.clientHeight;
    place = Math.min(last, Math.max(0, place + lines * parseFloat(getComputedStyle(el).lineHeight)));
    el.scrollTop = place;
  }

  function slide() {
    let before = performance.now();
    const step = (now) => {
      const seconds = Math.min(LONGEST_FRAME, Math.max(0, now - before) / 1000);
      before = now;
      const { direction, held } = pushing;
      const moved = pushedLines(pushing, seconds);
      pushing.lines -= moved;
      moveBy(direction * moved);
      if (!held && pushing.lines <= 0) pushing = null;
      frame = pushing ? requestAnimationFrame(step) : 0;
    };
    frame ||= requestAnimationFrame(step);
  }

  function release(now = false) {
    clearInterval(jumps);
    if (!pushing) return;
    pushing.held = false;
    if (!now && pushing.lines > 0) return;
    pushing = null;
    cancelAnimationFrame(frame);
    frame = 0;
  }

  return {
    el,

    /**
     * Moves with a button: three lines each press, and on and on until `release`.
     *
     * @param {1 | -1} direction 1 goes on in the text
     * @param {boolean} [repeat] the same press, sent again: it goes on, but does not add up
     */
    push(direction, repeat = false) {
      if (calm.matches) {
        clearInterval(jumps);
        const jump = () => moveBy(direction * PUSH_LINES);
        if (!repeat) jump();
        jumps = setInterval(jump, (PUSH_LINES / PUSH_LINES_PER_SECOND) * 1000);
        return;
      }
      const pending = !repeat && pushing?.direction === direction ? Math.max(0, pushing.lines) : 0;
      pushing = { direction, lines: pending + PUSH_LINES, held: true };
      slide();
    },

    /** The button came up: it finishes the three lines, or stops if they are done. `now` stops it anyway. */
    release,

    /**
     * Puts at the height of the marker the part of the text that goes with a part of the time, from 0 to 1. It does
     * nothing just after somebody moved the text.
     */
    showShare(share) {
      notice();
      if (performance.now() - movedAt < BY_HAND) return;
      const { top } = el.getBoundingClientRect();
      const from = paragraphs[0].getBoundingClientRect().top - top + el.scrollTop;
      const to = paragraphs.at(-1).getBoundingClientRect().bottom - top + el.scrollTop;
      el.scrollTop = from + (to - from) * share - el.clientHeight * MARKER;
      shown = el.scrollTop;
    },

    destroy() {
      release(true);
      el.removeEventListener('scroll', notice);
    },
  };
}
