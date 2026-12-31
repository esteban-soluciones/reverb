// The full screen with the text that moves.

import { on } from '../bus.js';
import { isComputer, keepScreenOn } from '../device.js';
import { focusHeading, h } from '../dom.js';
import { pauseFloating } from '../floating.js';
import { clock, t } from '../i18n.js';
import { ignoreSecondTap } from '../input/double-tap.js';
import { setActions } from '../input/remote.js';
import { moveSetting, obey, screenShortcut } from '../input/shortcuts.js';
import { backTo, whileHere } from '../navigation.js';
import { prompterConsole } from '../prompter/console.js';
import { startCountdown } from '../prompter/countdown.js';
import { endingPanel } from '../prompter/ending.js';
import { MARKER } from '../prompter/motion.js';
import { Scroller } from '../prompter/scroller.js';
import { getSettings, setSetting } from '../settings.js';
import { hasText } from '../status.js';
import { getScript } from '../store.js';
import { button } from '../ui/controls.js';

export function show({ id }) {
  const title = t('settings.screen');
  const exit = () => backTo(`/script/${id}/screen`);
  const el = h(
    'div',
    { class: 'full prompter', role: 'main' },
    h('div', { class: 'strip' }, h('h1', { class: 'sr' }, title), button(t('action.exit'), { icon: 'back', on: exit, key: 'exit' })),
  );
  const script = getScript(id);
  // No page offers to start without a text, but an old address may lead here.
  const prompter = script && hasText(script) ? startPrompter(el, script, exit) : null;

  function onKey(event) {
    if (event.key === 'Escape') return exit();
    prompter?.wake();
    const shortcut = screenShortcut(event);
    if (!shortcut) return;
    event.preventDefault();
    if (prompter) obey(shortcut, prompter.actions);
  }
  document.addEventListener('keydown', onKey);
  whileHere(() => document.removeEventListener('keydown', onKey));
  setActions(prompter?.actions ?? null);
  whileHere(() => setActions(null));

  ignoreSecondTap();
  whileHere(ignoreSecondTap);
  return { title, el };
}

/** Puts the text and its controls in `el`, and begins. */
function startPrompter(el, script, exit) {
  setSetting('usedScreen', true);
  const stage = h('div', { class: 'stage' });
  const time = h('span', { class: 'time', role: 'timer' });
  const bar = h('i');
  const progress = h('div', { class: 'progress', role: 'progressbar', 'aria-label': t('screen.progress') }, bar);
  const scroller = new Scroller(stage, {
    // The height of the window, not of what the strip leaves: it is where the eyes are.
    markerAt: () => innerHeight * MARKER - stage.getBoundingClientRect().top,
    onState,
    onTick: paint,
  });
  const controls = prompterConsole(scroller);
  let secondsShown = null;
  let counting = null;
  let waiting = null; // the "Tap to start" that covers the text
  let ending = null;

  function paint() {
    const share = scroller.length > 0 ? scroller.position / scroller.length : 0;
    bar.style.transform = `scaleX(${share})`;
    const seconds = Math.round(scroller.secondsLeft());
    if (seconds === secondsShown) return;
    secondsShown = seconds;
    time.textContent = t('unit.timeLeft', { time: clock(seconds) });
    progress.setAttribute('aria-valuenow', Math.round(share * 100));
  }

  function onState(state) {
    if (state === 'play' && ending) {
      // However it was asked for, from the end it begins as the first time.
      scroller.pause();
      return startAgain();
    }
    waiting?.remove();
    waiting = null;
    ending?.remove();
    ending = null;
    if (state === 'end') showEnding();
    controls.el.hidden = state === 'end';
    controls.wake();
  }

  function start() {
    const { countdown } = getSettings();
    if (countdown === 0) return waitForTap();
    controls.el.hidden = true;
    counting = startCountdown(
      stage,
      countdown,
      () => {
        counting = null;
        controls.el.hidden = false;
        scroller.play();
      },
      { turned: true },
    );
  }

  function waitForTap() {
    const computer = isComputer();
    waiting = h(
      'button',
      { type: 'button', class: 'veil', onclick: () => scroller.play() },
      h('strong', null, t(computer ? 'screen.readyKey' : 'screen.ready')),
      // Each key stays on the same line as what it does.
      computer && h('span', { class: 'keys' }, t('screen.keys').split(/ {2,}/).map((each) => h('span', null, each))),
    );
    stage.append(waiting);
  }

  function startAgain() {
    scroller.restart();
    focusHeading(); // the button is gone, and from the heading Space plays
    start();
  }

  function showEnding() {
    ending = endingPanel({ script, mode: 'screen', again: startAgain, exit });
    el.append(ending);
    document.getElementById('live').textContent = t('end.title');
    if (controls.el.contains(document.activeElement)) ending.querySelector('.primary').focus();
  }

  const showTime = () => (time.hidden = !getSettings().timeLeft);
  showTime();
  whileHere(on('settings', showTime));

  el.firstElementChild.append(time);
  el.append(stage, controls.el, progress);
  for (const type of ['pointermove', 'pointerdown', 'focusin']) el.addEventListener(type, controls.wake);
  pauseFloating();
  scroller.setText(script.text, script.lang);
  start();
  keepScreenOn(true);
  whileHere(() => {
    counting?.cancel();
    controls.destroy();
    scroller.destroy();
    keepScreenOn(false);
  });

  function toggle() {
    if (counting) counting.skip();
    else scroller.toggle();
  }

  function move(direction, repeat) {
    controls.wake();
    scroller.push(direction, repeat);
  }

  return {
    wake: controls.wake,
    /** What the buttons of a remote do. */
    actions: {
      toggle,
      /** Before it starts there is nothing to move. */
      get move() {
        return counting || waiting ? undefined : move;
      },
      stop: (now) => scroller.release(now),
      speed: (direction) => moveSetting('speed', direction),
      restart() {
        controls.wake();
        scroller.restart();
      },
    },
  };
}
