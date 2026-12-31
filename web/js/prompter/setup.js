// The settings of the screen as a person changes them, for every page that offers them.

import { on } from '../bus.js';
import { h } from '../dom.js';
import { t } from '../i18n.js';
import { whileHere } from '../navigation.js';
import { LIMITS, getSettings, setSetting } from '../settings.js';
import { stepper, toggle } from '../ui/controls.js';

/**
 * − value + for one of the numbers.
 *
 * @param {'speed' | 'size' | 'width'} name
 * @param {AbortSignal} [signal] for one that does not live as long as the page
 */
export function settingStepper(name, signal) {
  return stepper({
    get: () => getSettings()[name],
    set: (value) => setSetting(name, value),
    ...LIMITS[name],
    less: t(`screen.${name}.less`),
    more: t(`screen.${name}.more`),
    show: name === 'width' ? (n) => t('unit.percent', { n }) : String,
    signal,
    key: name,
  });
}

/** Speed, text size and column width, one line each. */
export function screenSteppers() {
  const line = (name) =>
    h('div', { class: 'line' }, h('span', null, h('b', null, t(`screen.${name}`))), settingStepper(name));
  return h('div', null, ['speed', 'size', 'width'].map(line));
}

/**
 * A switch for one of the settings that are on or off. It also follows what changes it from anywhere else.
 *
 * @param {'mirror' | 'flip' | 'timeLeft'} name
 */
export function settingToggle(name, label, description = null) {
  const value = () => getSettings()[name];
  const button = toggle(label, description, value(), (next) => setSetting(name, next), { key: name });
  whileHere(on('settings', () => button.setAttribute('aria-checked', String(value()))));
  return button;
}

/** Mirror and Flip. */
export function mirrorToggles() {
  const line = (name) => settingToggle(name, t(`screen.${name}`), t(`screen.${name}.desc`));
  return h('div', null, ['mirror', 'flip'].map(line));
}

/** Width × height of the floating window, for the next time it opens. */
export function floatSizeFields() {
  const field = (name, label) => {
    let shown;
    const paint = () => {
      shown = getSettings()[name];
      input.value = shown;
    };
    const input = h('input', {
      class: 'field',
      type: 'number',
      min: LIMITS[name].min,
      step: 10,
      'aria-label': t(label),
      'data-key': name,
      onchange() {
        const size = Math.round(input.valueAsNumber);
        if (!Number.isNaN(size)) setSetting(name, size);
        paint(); // within its limits, or as it was if that was not a number
      },
    });
    paint();
    // Only if this one changed: another setting must not take away what is being typed.
    whileHere(on('settings', () => getSettings()[name] !== shown && paint()));
    return input;
  };
  return h(
    'div',
    { class: 'sizes' },
    field('floatWidth', 'float.width'),
    h('span', { 'aria-hidden': 'true' }, '×'),
    field('floatHeight', 'float.height'),
    h('span', { class: 'small dim' }, t('unit.px')),
  );
}
