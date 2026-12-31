// The keys of a prompter, besides Esc. The full screen and the floating window share them.

import { step } from '../prompter/motion.js';
import { LIMITS, getSettings, setSetting } from '../settings.js';

const SETTINGS = {
  ArrowUp: ['speed', 1],
  ArrowDown: ['speed', -1],
  '+': ['size', 1],
  '=': ['size', 1],
  '-': ['size', -1],
  ArrowRight: ['width', 1],
  ArrowLeft: ['width', -1],
};
const COMMANDS = { m: 'mirror', v: 'flip', r: 'restart', ' ': 'toggle' };
/** A key moves some settings more than a button does. */
const KEY_STEPS = { speed: 2, size: 4, width: 5 };

/**
 * What a key asks for, or null if it is not one of these.
 *
 * @param {KeyboardEvent} event
 * @returns {{setting: 'speed' | 'size' | 'width', direction: 1 | -1}
 *   | {command: 'mirror' | 'flip' | 'restart' | 'toggle'} | null}
 */
export function screenShortcut(event) {
  const { key, repeat, target } = event;
  if (event.ctrlKey || event.metaKey || event.altKey) return null; // those are the browser's
  if (Object.hasOwn(SETTINGS, key)) {
    const [setting, direction] = SETTINGS[key];
    return { setting, direction };
  }
  const command = COMMANDS[key.toLowerCase()];
  if (!command || repeat) return null;
  if (command === 'toggle' && target.closest?.('button')) return null; // Space presses the button it is on
  return { command };
}

/**
 * Does what a key asked for. The settings are of the whole app; the rest is up to each place.
 *
 * @param {object} shortcut as `screenShortcut` gives it
 * @param {{toggle: () => void, restart: () => void}} place
 */
export function obey({ setting, direction, command }, place) {
  if (setting) moveSetting(setting, direction);
  else if (command === 'mirror' || command === 'flip') setSetting(command, !getSettings()[command]);
  else place[command]();
}

/** Moves a setting as its keys do, to the next multiple. */
export function moveSetting(name, direction) {
  setSetting(name, step(getSettings()[name], direction, { ...LIMITS[name], step: KEY_STEPS[name] }));
}
