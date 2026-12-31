// The full screen to film with your own voice in your ear. The sound leads: the text, the time and the button say
// what it does, also when it was the device that paused it. Leaving in any way silences it.

import { on } from '../bus.js';
import { isComputer, keepScreenOn } from '../device.js';
import { focusHeading, h, icon } from '../dom.js';
import { pauseFloating } from '../floating.js';
import { clock, t } from '../i18n.js';
import { ignoreSecondTap } from '../input/double-tap.js';
import { listenToEarbuds } from '../input/earbuds.js';
import { setActions } from '../input/remote.js';
import { backTo, whileHere } from '../navigation.js';
import { openPlayer } from '../player.js';
import { startCountdown } from '../prompter/countdown.js';
import { endingPanel } from '../prompter/ending.js';
import { readingBox } from '../prompter/reading-box.js';
import { recordingsOf } from '../recordings.js';
import { getSettings, setSetting } from '../settings.js';
import { hasText } from '../status.js';
import { getScript } from '../store.js';
import { nameOf } from '../text.js';
import { button, iconButton } from '../ui/controls.js';
import { moveSpeed, speedStepper } from '../ui/listening-speed.js';

/** In px, on a phone. A computer is farther from the eyes. */
const SIZES = { s: 24, m: 28, l: 36 };
const ON_A_COMPUTER = 1.35;
/** In seconds, what each press moves. */
const JUMP = 10;
/** Forward stops this short of the end, for the end to be heard and not jumped over. */
const BEFORE_END = 0.3;
/** In milliseconds, when a button that is held jumps again: the first time, and from then on. */
const HOLD = 480;
const REPEAT = 260;
const CHECK_HELD = 20;
/** A little more than what reading-box.js waits after somebody moves the text. */
const AFTER_BY_HAND = 2600;

const ARROWS = { ArrowRight: 1, ArrowLeft: -1 };

export function show({ id }) {
  const title = t('mode.ear');
  const exit = () => backTo(`/script/${id}/ear`);
  const el = h(
    'div',
    { class: 'full ear', role: 'main' },
    h('div', { class: 'strip' }, h('h1', { class: 'sr' }, title), button(t('action.exit'), { icon: 'back', on: exit, key: 'exit' })),
  );
  const script = getScript(id);
  const { current, waiting } = recordingsOf(id);
  const recording = current ?? waiting;
  // No page offers to start without a recording, but an old address may lead here.
  const film = script && recording ? startFilm(el, script, recording, exit) : null;

  function onKey(event) {
    const { key, repeat, target } = event;
    if (key === 'Escape') return exit();
    if (!film || event.ctrlKey || event.metaKey || event.altKey) return;
    if (key === ' ') {
      if (target.closest?.('button')) return; // it presses it
      event.preventDefault();
      if (!repeat) film.actions.toggle();
    } else if (key in ARROWS) {
      event.preventDefault();
      film.press(ARROWS[key], repeat);
    }
  }
  document.addEventListener('keydown', onKey);
  whileHere(() => document.removeEventListener('keydown', onKey));
  setActions(film?.actions ?? null);
  whileHere(() => setActions(null));

  ignoreSecondTap();
  whileHere(ignoreSecondTap);
  return { title, el };
}

/** Puts the text and the controls in `el`, and begins. */
function startFilm(el, script, recording, exit) {
  const player = openPlayer(recording, { onState, onTime: showTime });
  whileHere(() => player.destroy()); // the first thing: whatever else fails, it is silent
  setSetting('usedEar', true);
  pauseFloating();

  let counting = null;
  let ending = null;
  let asked = false; // to play, and it has not answered yet
  let nextJump = 0; // of a button that is held
  let held;
  let later;
  let earbuds = null;

  const time = h('span', { class: 'time', role: 'timer' });
  const bar = h('i');
  const progress = h('div', { class: 'progress', role: 'progressbar', 'aria-label': t('screen.progress') }, bar);
  const box = hasText(script) ? readingBox(script.text, script.lang, { size: letterSize() }) : null;
  const name = h('h2', { lang: script.title.trim() ? script.lang : null }, nameOf(script));
  const blocked = h('p', { class: 'note warn' }, icon('alert'), h('span', null, t('ear.blockedPlay')));
  const speed = h('div', { class: 'row' }, h('span', { class: 'small' }, t('ear.speed')), speedStepper(recording.id, player));
  const play = h('button', { type: 'button', class: 'round', 'data-key': 'play', onclick: toggle });
  const back = jumpButton('back10', t('ear.film.back10'), 'back', -1);
  const forward = jumpButton('forward10', t('ear.film.forward10'), 'forward', 1);
  const transport = h('div', { class: 'transport', onclick: afterClick }, blocked, speed, h('div', { class: 'row' }, back, play, forward));
  const body = h('div', { class: 'body' }, box?.el ?? h('div', { class: 'instead' }, name), transport);

  const say = (text) => (document.getElementById('live').textContent = text);

  function jumpButton(drawing, label, key, direction) {
    const each = iconButton(drawing, label, () => press(direction, false), { key });
    each.title = label;
    return each;
  }

  // ---- what is seen ----

  const isOn = () => asked || player.state === 'playing';

  function paint() {
    const { state, canJump } = player;
    el.dataset.phase = counting ? 'counting' : state;
    play.replaceChildren(icon(isOn() ? 'pause' : 'play'));
    play.setAttribute('aria-label', t(isOn() ? 'action.pause' : 'action.play'));
    speed.classList.toggle('away', isOn());
    for (const each of [back, forward]) each.classList.toggle('away', !canJump);
    blocked.hidden = state !== 'blocked';
    follow();
  }

  function showTime() {
    const { position, seconds, state } = player;
    const share = position / seconds;
    box?.showShare(share);
    bar.style.transform = `scaleX(${share})`;
    const percent = String(Math.round(share * 100));
    if (progress.getAttribute('aria-valuenow') !== percent) progress.setAttribute('aria-valuenow', percent);
    const left = t('unit.timeLeft', { time: clock((seconds - position) / player.speed) });
    const isLate = state === 'loading' && asked;
    const text = isLate ? t('common.loading') : left;
    if (time.textContent !== text) time.textContent = text;
    time.hidden = !isLate && !getSettings().timeLeft;
  }

  /** For when it is not playing, or somebody has just moved the text: then it waits, and this comes back. */
  function place() {
    follow();
    clearTimeout(later);
    later = setTimeout(showTime, AFTER_BY_HAND);
  }

  /** Something other than playing changed where it is, or how fast it goes. */
  function follow() {
    showTime();
    earbuds?.tell(player);
  }

  function letterSize() {
    return SIZES[getSettings().earSize] * (isComputer() ? ON_A_COMPUTER : 1);
  }

  function followSettings() {
    if (box) box.el.style.fontSize = `${letterSize()}px`;
    place();
  }

  // ---- the sound ----

  function onState(state) {
    // The device goes on by itself too, after a call: what sounds is what is seen.
    if (state === 'playing') stopCounting();
    if (state !== 'ready') asked = false;
    if (state === 'broken') return giveUp();
    if (state === 'ended') showEnding();
    else hideEnding();
    if (state === 'blocked') say(t('ear.blockedPlay'));
    paint();
  }

  async function start() {
    asked = true;
    paint();
    await player.play();
    if (player.state === 'ready') return; // it has not begun: `onState` will say how it went
    asked = false;
    paint();
  }

  /** In the countdown too, and at the end it does nothing: it never starts a sound. */
  function pause() {
    stopCounting();
    asked = false;
    player.pause();
    paint();
  }

  function begin() {
    const { countdown } = getSettings();
    if (countdown === 0) return start();
    if (player.state === 'loading') {
      // A phone lets a sound begin after the countdown if it was asked for during the tap. Nothing is heard.
      player.play();
      player.pause();
    }
    counting = startCountdown(body, countdown, () => {
      counting = null;
      ignoreSecondTap(); // it would land on the controls
      start();
    });
    paint();
  }

  function stopCounting() {
    counting?.cancel();
    counting = null;
  }

  function toggle() {
    if (counting) counting.skip();
    else if (ending) startAgain();
    else if (isOn()) pause();
    else start();
  }

  // ---- the end ----

  function startAgain() {
    ignoreSecondTap(); // it would skip the countdown
    player.seek(0); // from here on it is paused, and the panel is gone
    begin();
  }

  function showEnding() {
    ending = endingPanel({ script, mode: 'ear', again: startAgain, exit });
    el.append(ending);
    say(t('end.title'));
    if (transport.contains(document.activeElement)) ending.querySelector('.primary').focus();
  }

  function hideEnding() {
    if (!ending) return;
    const hadFocus = ending.contains(document.activeElement);
    ending.remove();
    ending = null;
    if (hadFocus) focusHeading(); // and from there Space plays
  }

  /** The page of the script has what can be done about it. */
  function giveUp() {
    stopCounting();
    keepScreenOn(false);
    const hadFocus = body.contains(document.activeElement);
    const text = t('ear.cantPlay');
    body.replaceChildren(
      h('div', { class: 'instead' }, icon('alert'), h('p', null, text), button(t('common.backToScript'), { kind: 'primary big', on: exit })),
    );
    time.remove();
    progress.remove();
    el.dataset.phase = 'broken';
    say(text);
    if (hadFocus) focusHeading();
  }

  // ---- moving in it ----

  function jump(direction) {
    if (counting || !player.canJump) return;
    const { position, seconds } = player;
    const to = direction > 0 ? Math.max(position, Math.min(position + JUMP, seconds - BEFORE_END)) : Math.max(0, position - JUMP);
    if (to === position) return;
    player.seek(to);
    place();
  }

  /** @param {boolean} repeat whether it is the same press, that goes on */
  function press(direction, repeat) {
    const now = performance.now();
    if (repeat && now < nextJump) return;
    nextJump = now + (repeat ? REPEAT : HOLD);
    jump(direction);
  }

  /** The button of a remote: it goes on until `stop`. */
  function move(direction, repeat) {
    clearInterval(held);
    held = setInterval(() => press(direction, true), CHECK_HELD);
    press(direction, repeat);
  }

  // ---- the page ----

  /** After a press the focus goes back to the page, so that Space plays instead of pressing the button again. */
  function freeSpaceBar() {
    transport.querySelector(':focus')?.blur();
  }

  /** With a finger the button gets the focus after the finger is up. A keyboard's click, which is 0, keeps it. */
  function afterClick({ detail }) {
    if (detail > 0) freeSpaceBar();
  }

  const listening = new AbortController();
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, freeSpaceBar, { signal: listening.signal });

  el.firstElementChild.append(time);
  el.append(progress, body);
  whileHere(on('settings', followSettings));
  whileHere(on('scripts', follow));
  followSettings();
  // The first time it is drawn, and when the phone turns.
  const watching = new ResizeObserver(followSettings);
  if (box) watching.observe(box.el);
  begin();
  keepScreenOn(true);
  earbuds = listenToEarbuds({
    title: nameOf(script),
    play: () => (counting || ending ? toggle() : start()),
    pause,
    move: (direction) => press(direction, false),
  });
  earbuds.tell(player);
  whileHere(() => {
    stopCounting();
    clearInterval(held);
    clearTimeout(later);
    watching.disconnect();
    listening.abort();
    earbuds.stop();
    earbuds = null; // a sound that was asked for can still answer
    box?.destroy();
    keepScreenOn(false);
  });

  return {
    press,
    /** What the buttons of a remote do. */
    actions: {
      toggle,
      get move() {
        return counting || !player.canJump ? undefined : move;
      },
      stop: () => clearInterval(held),
      speed(direction) {
        moveSpeed(player, direction);
        follow();
      },
      restart() {
        if (counting) return;
        player.seek(0);
        place();
      },
      ready: () => player.state !== 'broken',
    },
  };
}
