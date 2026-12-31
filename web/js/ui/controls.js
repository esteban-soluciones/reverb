// Buttons and the other things a person presses. `key` names a control, so that the focus finds it again
// when the page is drawn anew.

import { on } from '../bus.js';
import { h, icon } from '../dom.js';
import { whileHere } from '../navigation.js';
import { step as nextMultiple } from '../prompter/motion.js';

const HOLD = 380;
const REPEAT = 90;

/** @param {string} [options.kind] its looks, as classes: `primary` or `text` */
export function button(label, { icon: name, kind = '', on: press, key } = {}) {
  return h(
    'button',
    { type: 'button', class: `btn ${kind}`.trim(), 'data-key': key, onclick: press },
    name && icon(name),
    label,
  );
}

/** @param {boolean} [options.pressed] only for a button that stays on or off */
export function iconButton(name, label, press, { pressed, key } = {}) {
  return h(
    'button',
    {
      type: 'button',
      class: 'icon-btn',
      'aria-label': label,
      'aria-pressed': pressed === undefined ? null : String(pressed),
      'data-key': key,
      onclick: press,
    },
    icon(name),
  );
}

/**
 * One choice among a few, all in view.
 *
 * @param {string} label what is being chosen, for screen readers
 * @param {{value, text: string, name?: string, lang?: string}[]} options `name` is read instead of `text`
 * @param {*} value the one chosen
 * @param {(value) => void} change
 */
export function segmented(label, options, value, change, { key } = {}) {
  const thumb = h('i', { class: 'thumb' });
  const buttons = options.map((option, position) =>
    h(
      'button',
      {
        type: 'button',
        lang: option.lang,
        'aria-label': option.name,
        'data-key': key && `${key}-${option.value}`,
        onclick: () => {
          choose(position);
          change(option.value);
        },
      },
      option.text,
    ),
  );
  const group = h('div', { class: 'seg', role: 'group', 'aria-label': label }, thumb, buttons);
  group.style.setProperty('--options', options.length);
  function choose(position) {
    group.style.setProperty('--chosen', position);
    buttons.forEach((each, i) => each.setAttribute('aria-pressed', String(i === position)));
  }
  choose(options.findIndex((option) => option.value === value));
  return group;
}

/** A line that is itself the switch: its name, a description if there is one, and on or off. */
export function toggle(label, description, value, change, { key } = {}) {
  const line = h(
    'button',
    {
      type: 'button',
      class: 'line',
      role: 'switch',
      'aria-checked': String(value),
      'data-key': key,
      onclick: () => {
        const next = line.getAttribute('aria-checked') !== 'true';
        line.setAttribute('aria-checked', String(next));
        change(next);
      },
    },
    h('span', null, h('b', null, label), description && h('small', null, description)),
    h('span', { class: 'switch' }),
  );
  return line;
}

/** A line that opens something: its name and, if there is one, a description. */
export function linkLine(label, description, press, key) {
  return h(
    'button',
    { type: 'button', class: 'line', 'data-key': key, onclick: press },
    h('span', null, h('b', null, label), description && h('small', null, description)),
    icon('go'),
  );
}

/**
 * − value +. Each press goes to the next multiple of `step`; holding repeats. It also follows the value
 * when something else changes it, until `signal` ends or else for as long as the page is on screen.
 *
 * @param {object} options
 * @param {() => number} options.get
 * @param {(value: number) => void} options.set
 * @param {string} options.less names of the two buttons
 * @param {string} options.more
 * @param {(value: number) => string} [options.show] how the value is written
 * @param {AbortSignal} [options.signal] for one that does not live as long as the page
 * @param {string} [options.follows] the event that says that the value may be another
 * @param {string} [options.key] its buttons are `key-less` and `key-more`
 */
export function stepper({
  get,
  set,
  min,
  max,
  step,
  less,
  more,
  show = String,
  signal = null,
  follows = 'settings',
  key,
}) {
  const output = h('output', { 'aria-live': 'polite' });
  const buttons = [
    stepButton('minus', less, () => move(-1), key && `${key}-less`),
    stepButton('plus', more, () => move(1), key && `${key}-more`),
  ];
  const group = h('div', { class: 'stepper' }, buttons[0], output, buttons[1]);

  /** False when it is already at the limit. */
  function move(direction) {
    const value = get();
    const next = nextMultiple(value, direction, { min, max, step });
    if (next === value) return false;
    set(next);
    paint();
    return true;
  }

  function paint() {
    const value = get();
    const text = show(value);
    if (output.textContent !== text) output.textContent = text; // the same again would be read again
    // Not `disabled`: the button would lose the focus of whoever is pressing it.
    buttons[0].setAttribute('aria-disabled', String(value <= min));
    buttons[1].setAttribute('aria-disabled', String(value >= max));
  }

  paint();
  const stopFollowing = on(follows, paint);
  if (signal) signal.addEventListener('abort', stopFollowing);
  else whileHere(stopFollowing);
  return group;
}

function stepButton(name, label, act, key) {
  let release = () => {};
  const element = h(
    'button',
    {
      type: 'button',
      'aria-label': label,
      'data-key': key,
      title: label,
      onpointerdown: ({ button: pressed, view }) => {
        if (pressed !== 0) return;
        act();
        // The timers of the window the button is in: those of a tab nobody sees run slowly.
        let timer = view.setTimeout(function repeat() {
          if (element.isConnected && act()) timer = view.setTimeout(repeat, REPEAT);
        }, HOLD);
        release = () => view.clearTimeout(timer);
      },
      onpointerup: () => release(),
      onpointerleave: () => release(),
      onpointercancel: () => release(),
      oncontextmenu: (event) => event.preventDefault(),
      // Only the clicks of a keyboard or a screen reader: the pointer already acted when it went down.
      onclick: ({ detail }) => {
        if (detail === 0) act();
      },
    },
    icon(name),
  );
  return element;
}
