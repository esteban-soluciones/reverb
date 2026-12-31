// The two ways to follow a script: `ear`, hearing your own recording, and `screen`, reading the text that moves. No
// browser objects here: Node tests import it.

/**
 * The mode in which a script opens: the last one it was used in; else the last one of the app; else the one that is
 * ready to use.
 *
 * @param {Script} script
 * @param {{hasRecording: boolean, lastInApp: 'ear' | 'screen' | null}} known
 * @returns {'ear' | 'screen'}
 */
export function modeFor({ lastMode }, { hasRecording, lastInApp }) {
  return lastMode ?? lastInApp ?? (hasRecording ? 'ear' : 'screen');
}

/** Whether the script has other words than when it was recorded. Without words on either side there is no telling. */
export function textChanged(recording, script) {
  if (recording.text === script.text) return false; // the usual, and at once also with a long text
  const [before, now] = [recording.text, script.text].map((text) => text.trim().replace(/\s+/g, ' '));
  return before !== '' && now !== '' && before !== now;
}
