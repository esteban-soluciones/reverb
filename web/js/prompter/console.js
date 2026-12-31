// The controls of a prompter. They hide while the text moves and nobody touches anything.

import { on } from '../bus.js';
import { h, icon } from '../dom.js';
import { t } from '../i18n.js';
import { getSettings, setSetting } from '../settings.js';
import { iconButton } from '../ui/controls.js';
import { settingStepper } from './setup.js';

const HIDE_AFTER = 2200;

/**
 * @param {Scroller} scroller
 * @param {object} [options]
 * @param {boolean} [options.compact] only the ones that fit in a small window
 * @param {Window} [options.win] the window they are in
 * @returns {{el: HTMLElement, wake: () => void, destroy: () => void}} `wake` shows them, and shows whether the
 *   text is playing: call it at every movement, touch or key, and when the scroller changes state. While they
 *   are hidden `el` has the class `idle`
 */
export function prompterConsole(scroller, { compact = false, win = window } = {}) {
  const ending = new AbortController();
  const { signal } = ending;
  const play = h('button', { type: 'button', class: 'play', onclick: () => scroller.toggle() });
  const restart = named(iconButton('restart', t('screen.restart'), () => scroller.restart()));
  const switches = (compact ? ['mirror'] : ['mirror', 'flip']).map((name) => ({
    name,
    button: named(iconButton(name, t(`screen.${name}`), () => setSetting(name, !getSettings()[name]), { pressed: false })),
  }));
  const el = h(
    'div',
    { class: 'console', role: 'group', 'aria-label': t('screen.controls'), onclick: afterClick, onfocusout: () => wake() },
    h('div', { class: 'group' }, restart, play, switches.map(({ button }) => button)),
    h(
      'div',
      { class: 'group' },
      setting('speed', t('screen.speed'), signal),
      setting('size', t('screen.size'), signal),
      !compact && setting('width', t('screen.width.short'), signal),
    ),
  );
  let timer;
  let shownPlaying = null;

  /** After a press the focus goes back to the page, so that Space plays instead of pressing the button again. */
  function freeSpaceBar() {
    el.querySelector(':focus')?.blur();
  }

  /** With a finger the button gets the focus after the finger is up. A keyboard's click, which is 0, keeps it. */
  function afterClick({ detail }) {
    if (detail > 0) freeSpaceBar();
  }

  function paint() {
    const settings = getSettings();
    for (const { name, button } of switches) button.setAttribute('aria-pressed', String(settings[name]));
  }

  function paintPlay() {
    const { playing } = scroller;
    if (playing === shownPlaying) return;
    shownPlaying = playing;
    play.replaceChildren(icon(playing ? 'pause' : 'play'));
    play.setAttribute('aria-label', t(playing ? 'action.pause' : 'action.play'));
  }

  function wake() {
    paintPlay();
    el.classList.remove('idle');
    win.clearTimeout(timer);
    if (!scroller.playing) return;
    timer = win.setTimeout(() => {
      if (scroller.held) return wake(); // an edge held still would go from under the finger
      if (!el.querySelector(':focus-visible')) el.classList.add('idle');
    }, HIDE_AFTER);
  }

  paint();
  wake();
  const stopFollowing = on('settings', () => {
    paint();
    wake(); // a button held down changes them without any movement
  });
  signal.addEventListener('abort', stopFollowing);
  // A press can slide off its button before it ends, and then there is no click.
  for (const type of ['pointerup', 'pointercancel']) win.addEventListener(type, freeSpaceBar, { signal });
  return {
    el,
    wake,
    destroy() {
      win.clearTimeout(timer);
      ending.abort();
    },
  };
}

/** With its name on show when the mouse rests on it: the drawing alone may not be enough. */
function named(button) {
  button.title = button.getAttribute('aria-label');
  return button;
}

function setting(name, label, signal) {
  return h('div', { class: `setting ${name}` }, h('span', null, label), settingStepper(name, signal));
}
