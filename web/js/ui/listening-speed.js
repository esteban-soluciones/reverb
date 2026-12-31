// How fast a recording is heard, from 0.6 to 1.5. It belongs to the recording: it corrects how it was read.

import { on } from '../bus.js';
import { getLang, t } from '../i18n.js';
import { whileHere } from '../navigation.js';
import { getRecording } from '../recordings.js';
import { stepper } from './controls.js';

/** In tenths: adding 0.1 again and again does not give round numbers. */
const SLOWEST = 6;
const FASTEST = 15;

const tenthsOf = ({ speed }) => Math.round(speed * 10);

/** One step faster, 1, or slower, -1. */
export function moveSpeed(player, direction) {
  player.setSpeed(Math.min(FASTEST, Math.max(SLOWEST, tenthsOf(player) + direction)) / 10);
}

/** − value +, for as long as the page is on screen. It also follows what another tab does. */
export function speedStepper(id, player) {
  // This one listens before the stepper, which paints what the player has.
  whileHere(
    on('scripts', () => {
      const stored = getRecording(id);
      if (stored) player.speed = stored.speed;
    }),
  );
  return stepper({
    get: () => tenthsOf(player),
    set: (tenths) => player.setSpeed(tenths / 10),
    min: SLOWEST,
    max: FASTEST,
    step: 1,
    less: t('ear.slower'),
    more: t('ear.faster'),
    show: (tenths) => t('unit.speedTimes', { n: (tenths / 10).toLocaleString(getLang(), { minimumFractionDigits: 1 }) }),
    follows: 'scripts',
    key: 'ear-speed',
  });
}
