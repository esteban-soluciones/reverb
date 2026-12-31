// A small prompter that is already running, to show what the app does before there is any script.

import { h, icon } from '../dom.js';
import { isComputer } from '../device.js';
import { getLang, t } from '../i18n.js';
import { whileHere } from '../navigation.js';
import { iconButton } from '../ui/controls.js';
import { Scroller } from './scroller.js';

/** Its own size and speed: the settings are for the real screen. */
const OWN = {
  speed: 13,
  get size() {
    return isComputer() ? 32 : 25;
  },
};
/** Time to read the last line before it begins again. */
const REST = 900;

const calm = matchMedia('(prefers-reduced-motion: reduce)');

let paused = null; // what the person chose, for as long as the app is open; until then, what the device prefers

/** It lives as long as the page, and only moves while it is in view. */
export function practiceDemo() {
  const stage = h('div', { class: 'stage' });
  const button = iconButton('pause', '', () => {
    paused = !isPaused();
    update();
  }, { key: 'demo' });
  let inView = false;
  let timer;
  const scroller = new Scroller(stage, {
    own: OWN,
    live: false,
    markerAt: () => stage.clientHeight * (isComputer() ? 0.34 : 0.4),
    onState(state) {
      if (state === 'end') timer = setTimeout(update, REST);
    },
  });

  function update() {
    if (inView && !isPaused()) scroller.play();
    else scroller.pause();
    button.replaceChildren(icon(isPaused() ? 'play' : 'pause'));
    button.setAttribute('aria-label', t(isPaused() ? 'action.play' : 'action.pause'));
  }

  const observer = new IntersectionObserver((entries) => {
    inView = entries.at(-1).isIntersecting;
    update();
  });
  observer.observe(stage);
  const onCalm = () => {
    if (calm.matches) paused = null; // newer than having pressed Play
    update();
  };
  calm.addEventListener('change', onCalm);
  whileHere(() => {
    calm.removeEventListener('change', onCalm);
    clearTimeout(timer);
    observer.disconnect();
    scroller.destroy();
  });
  scroller.setText(t('practice.text'), getLang());
  update();
  return h('div', { class: 'well demo', role: 'group', 'aria-label': t('screen.preview') }, stage, button);
}

function isPaused() {
  return paused ?? calm.matches;
}
