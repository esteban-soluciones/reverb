// The buttons that the person taught. They are of this device: a backup does not take them.
// No browser objects here: Node tests import it.

import { getRemote, setRemote } from '../settings.js';
import { keyName } from './keys.js';

/** What a button can do. The first three are the ones that everybody is asked for. */
export const ACTIONS = ['toggle', 'up', 'down', 'faster', 'slower', 'restart'];
export const MAIN_ACTIONS = ACTIONS.slice(0, 3);

/** @returns {object} by action, the id of its button as `keyId` gives it. What is damaged is left out */
export function taughtButtons() {
  const saved = getRemote();
  const buttons = {};
  for (const action of ACTIONS) {
    const id = saved[action];
    if (typeof id === 'string' && id !== '' && !Object.values(buttons).includes(id)) buttons[action] = id;
  }
  return buttons;
}

/** What that button was taught to do, or null. */
export function actionOf(id) {
  const buttons = taughtButtons();
  return ACTIONS.find((action) => buttons[action] === id) ?? null;
}

/** The button of an action in plain words, or null if it has none. */
export function nameOf(action) {
  const id = taughtButtons()[action];
  return id ? keyName(id, writtenBy().get(id)) : null;
}

/** @param {string} [typed] what the key writes on this person's keyboard */
export function teach(action, id, typed) {
  const buttons = taughtButtons();
  const before = actionOf(id);
  if (before) delete buttons[before];
  buttons[action] = id;
  const written = writtenBy();
  if (typed && keyName(id, typed) !== keyName(id)) written.set(id, typed);
  else written.delete(id);
  const chars = Object.fromEntries([...written].filter(([id]) => Object.values(buttons).includes(id)));
  setRemote(Object.keys(chars).length > 0 ? { ...buttons, chars } : buttons);
}

/** By button, what its key writes, for those that write something else than what their place says. */
function writtenBy() {
  const { chars } = getRemote();
  return new Map(Object.entries(chars ?? {}).filter(([, typed]) => typeof typed === 'string' && typed !== ''));
}
