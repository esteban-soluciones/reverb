// The status of a script in a list: the drawing of its recording, or some dots without one, and the words.

import { h } from '../dom.js';
import { clock, t } from '../i18n.js';
import { wavePicture } from './wave-picture.js';

const BARS = 9;

/**
 * @param {{key: string, seconds: number | null, warn: boolean}} status as `statusOf` gives it
 * @param {Recording | null} recording
 */
export function statusLine({ key, seconds, warn }, recording) {
  const wave = recording?.wave ?? null;
  // Its volume at nine moments: the loudest of nine long stretches would all look the same.
  const bars = wave && Array.from({ length: BARS }, (_, i) => wave[Math.floor(((i + 0.5) * wave.length) / BARS)]);
  return h(
    'span',
    { class: warn ? 'status warn' : 'status' },
    recording ? wavePicture(bars, BARS, 'mini') : h('span', { class: 'dots', 'aria-hidden': 'true' }),
    h('span', null, t(key, { time: clock(seconds ?? 0) })),
  );
}
