// The countdown before the text moves. The number says when; beside it a line draws the logo: it leaves, turns
// back and turns back again, and arrives when it is time to speak.

import { on } from '../bus.js';
import { isComputer } from '../device.js';
import { h } from '../dom.js';
import { t } from '../i18n.js';
import { turnOver } from './scroller.js';

// The logo's own path: three arcs of 220 degrees joined by two half turns.
const ARCS = [40.5, 25.5, 10.5].map((radius) => (radius * 220 * Math.PI) / 180);
const HALF_TURN = 7.5 * Math.PI;
const OUTER = 'M23.648 9.942A40.5 40.5 0 1 1 23.648 86.058';
const WHOLE = `${OUTER}A7.5 7.5 0 0 1 28.778 71.962A25.5 25.5 0 1 0 28.778 24.038A7.5 7.5 0 0 0 33.909 38.133A10.5 10.5 0 1 1 33.909 57.867`;
/** A little more than the path, so that the end of the line is not seen before it begins. */
const LENGTH = ARCS[0] + ARCS[1] + ARCS[2] + 2 * HALF_TURN + 2;
/** What is left to draw at the beginning, after each of the first two arcs, and at the end. */
const STOPS = [LENGTH, LENGTH - ARCS[0] - HALF_TURN / 2, LENGTH - ARCS[0] - ARCS[1] - HALF_TURN * 1.5, 0];

const SOFT = 'cubic-bezier(.23, 1, .32, 1)';
const ECHO_TIME = 280;
const LAST_NUMBERS = 3; // the ones that are said aloud

/**
 * Counts over `host`, which must be on a page or about to be. A tap on it skips it.
 *
 * @param {HTMLElement} host
 * @param {number} seconds
 * @param {() => void} onDone it ended or was skipped
 * @param {object} [options]
 * @param {boolean} [options.turned] the number and the logo are turned over like the text
 * @returns {{skip: () => void, cancel: () => void}}
 */
export function startCountdown(host, seconds, onDone, { turned = false } = {}) {
  const win = host.ownerDocument.defaultView;
  const calm = win.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const number = h('b', null, String(seconds));
  number.style.minWidth = `${number.textContent.length}ch`;
  const logo = drawLogo();
  const ink = logo.querySelector('.ink');
  const count = h('span', { class: 'countdown' }, number, logo);
  const shade = h('span', { class: 'shade' });
  const hint = h('span', { class: 'hint' }, t(isComputer(win) ? 'count.skipKey' : 'count.skip'));
  const veil = h('button', { type: 'button', class: 'veil counting', onclick: skip }, shade, count, hint);

  const turn = () => turnOver(count);
  const stopTurning = turned ? on('settings', turn) : () => {};
  if (turned) turn();

  host.append(veil);
  const end = win.performance.now() + seconds * 1000;
  let shown = seconds;
  let over = false;
  let timer;
  say(seconds);
  if (!calm) {
    ink.style.strokeDasharray = `${LENGTH} ${LENGTH}`;
    const frames = STOPS.map((strokeDashoffset) => ({ strokeDashoffset, easing: 'cubic-bezier(.3, .7, .3, 1)' }));
    ink.animate(frames, { duration: seconds * 1000, fill: 'forwards' });
  }
  waitForNext();

  function waitForNext() {
    timer = win.setTimeout(next, end - win.performance.now() - (shown - 1) * 1000);
  }

  function next() {
    const left = Math.ceil((end - win.performance.now()) / 1000);
    if (left <= 0) return arrive();
    if (left !== shown) {
      shown = left;
      number.textContent = String(left);
      if (left <= LAST_NUMBERS) say(left);
    }
    waitForNext();
  }

  /** False if it was over already. */
  function stop() {
    if (over) return false;
    over = true;
    win.clearTimeout(timer);
    stopTurning();
    return true;
  }

  function skip() {
    if (!stop()) return;
    veil.remove();
    onDone();
  }

  /** The outer arc rings once more, softer, over the text that is already moving. */
  function arrive() {
    if (!stop()) return;
    if (calm) veil.remove();
    else {
      veil.inert = true;
      veil.classList.add('over');
      const leave = (element, duration) =>
        element.animate([{ opacity: 1 }, { opacity: 0 }], { duration, easing: 'ease', fill: 'forwards' });
      leave(shade, 180);
      for (const element of [number, hint, logo.querySelector('.mark')]) leave(element, 140);
      const echo = logo.querySelector('.echo');
      // It grows at once and fades evenly, or the eye never catches it.
      echo.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.16)' }], { duration: ECHO_TIME, easing: SOFT });
      echo.animate([{ opacity: 0.6 }, { opacity: 0 }], { duration: ECHO_TIME });
      win.setTimeout(() => veil.remove(), ECHO_TIME);
    }
    onDone();
  }

  return {
    skip,
    cancel() {
      if (stop()) veil.remove();
    },
  };
}

function say(n) {
  document.getElementById('live').textContent = t('count.announce', { n });
}

function drawLogo() {
  const holder = h('div');
  // Constant markup: nothing a person wrote goes in here.
  holder.innerHTML = `<svg viewBox="13 2 71 92" aria-hidden="true">
    <defs>
      <radialGradient id="count-ink" gradientUnits="userSpaceOnUse" cx="37.5" cy="48" r="45">
        <stop offset=".333" stop-color="#3a86ff"/><stop offset=".467" stop-color="#86b4ff"/>
        <stop offset=".667" stop-color="#86b4ff"/><stop offset=".8" stop-color="#f4f8ff"/>
      </radialGradient>
    </defs>
    <g fill="none" stroke-width="9" stroke-linecap="round">
      <path class="echo" d="${OUTER}" stroke="#f4f8ff"/>
      <g class="mark"><path d="${WHOLE}" stroke="#17213a"/><path class="ink" d="${WHOLE}" stroke="url(#count-ink)"/></g>
    </g>
  </svg>`;
  return holder.firstElementChild;
}
