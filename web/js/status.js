// What a script has: its text, its recording, and what asks for the person. No browser objects here: Node tests
// import it.

import { modeFor, textChanged } from './modes.js';
import { getSettings } from './settings.js';
import { estimateOf } from './text.js';

/** @typedef {{current: Recording | null, waiting: Recording | null}} Own the recordings of a script */

/** @type {Own} */
const NONE = { current: null, waiting: null };

/**
 * For a list, where asking `recordingsOf` for each script would go through all the recordings each time.
 *
 * @param {Recording[]} recordings
 * @returns {(scriptId: string) => Own}
 */
export function byScript(recordings) {
  const all = new Map();
  for (const recording of recordings) {
    const { script, state } = recording;
    all.set(script, { ...(all.get(script) ?? NONE), [state]: recording });
  }
  return (scriptId) => all.get(scriptId) ?? NONE;
}

export function hasText({ text }) {
  return text.trim() !== '';
}

/** The mode in which the page of a script opens. @returns {'ear' | 'screen'} */
export function openingMode(script, { current, waiting }) {
  return modeFor(script, { hasRecording: Boolean(current ?? waiting), lastInApp: getSettings().lastMode });
}

/** How long a script takes: what its recording lasts or, without one, an estimate. */
export function secondsOf(script, { current, waiting }) {
  return (current ?? waiting)?.seconds ?? estimateOf(script);
}

/**
 * What to say of a script. When there are several things, the one that is most urgent.
 *
 * @param {Script} script
 * @param {Own} own
 * @returns {{key: string, seconds: number | null, warn: boolean}} `key` is the text, `seconds` the time that goes in
 *   it and `warn` whether it asks for the person
 */
export function statusOf(script, own) {
  const { current, waiting } = own;
  const recording = current ?? waiting;
  if (!recording && !hasText(script)) return { key: 'status.empty', seconds: null, warn: false };
  const status = (key, warn = false) => ({ key, seconds: secondsOf(script, own), warn });
  if (current && waiting) return status('status.newTake', true);
  if (!recording) return status('status.notRecorded');
  if (textChanged(recording, script)) return status('status.changed', true);
  return status(hasText(script) ? 'status.recorded' : 'status.noText');
}
