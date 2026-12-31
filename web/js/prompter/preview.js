// The prompter as it will be, made smaller: it is laid out as wide as the real one, so the lines break where
// they will, and all of it is scaled down to fit in the page.

import { on } from '../bus.js';
import { h } from '../dom.js';
import { t } from '../i18n.js';
import { whileHere } from '../navigation.js';
import { getSettings } from '../settings.js';
import { secondsFor } from './motion.js';
import { Scroller } from './scroller.js';

/** How long it shows a new speed. */
const SAMPLE_TIME = 3000;

/**
 * It lives as long as the page.
 *
 * @param {(seconds: number) => void} onDuration told how long the whole text takes, each time it changes
 * @returns {{el: HTMLElement, setText: (text: string, lang: string) => void}}
 */
export function screenPreview(onDuration) {
  const stage = h('div', { class: 'stage as-screen' });
  const el = h('div', { class: 'well preview', role: 'img', 'aria-label': t('screen.preview') }, stage);
  let { speed } = getSettings();
  let seconds = 0;
  let timer;

  function fit() {
    if (el.clientWidth > 0) el.style.setProperty('--scale', el.clientWidth / stage.offsetWidth);
  }

  function tellDuration() {
    const now = secondsFor(scroller.length, speed);
    if (now === seconds) return;
    seconds = now;
    onDuration(seconds);
  }

  function showSpeed() {
    scroller.play();
    clearTimeout(timer);
    timer = setTimeout(() => {
      scroller.pause();
      scroller.seek(0);
    }, SAMPLE_TIME);
  }

  // Before the one of the scroller, which then finds the height it is going to have.
  const observer = new ResizeObserver(fit);
  observer.observe(el);
  addEventListener('resize', fit); // the real one can change while the room for this one does not
  const scroller = new Scroller(stage, { live: false, onTick: tellDuration });
  const stopFollowing = on('settings', () => {
    const before = speed;
    ({ speed } = getSettings());
    if (speed === before) return;
    tellDuration();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) showSpeed();
  });
  whileHere(() => {
    clearTimeout(timer);
    observer.disconnect();
    removeEventListener('resize', fit);
    stopFollowing();
    scroller.destroy();
  });
  return { el, setText: (text, lang) => scroller.setText(text, lang) };
}
