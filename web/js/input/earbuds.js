// The buttons of the earbuds, and of the screen of a locked phone, which the system sends through Media Session
// while something sounds. The same press can arrive as a key too: see `fromDevice`.

import { fromDevice } from './remote.js';

/**
 * @param {object} place
 * @param {string} place.title what the system shows that is playing
 * @param {() => void} place.play
 * @param {() => void} place.pause
 * @param {(direction: 1 | -1) => void} place.move next and previous
 * @returns {{tell: (at: {seconds: number, position: number, speed: number}) => void, stop: () => void}} `tell` is
 *   for each time it changes otherwise than by playing: the system counts by itself
 */
export function listenToEarbuds({ title, play, pause, move }) {
  const { mediaSession } = navigator;
  if (!mediaSession) return { tell() {}, stop() {} };
  const buttons = {
    play: ['toggle', play],
    pause: ['toggle', pause],
    previoustrack: ['previous', () => move(-1)],
    nexttrack: ['next', () => move(1)],
  };
  for (const [name, [ask, act]] of Object.entries(buttons)) {
    mediaSession.setActionHandler(name, () => fromDevice(ask, act));
  }
  mediaSession.metadata = new MediaMetadata({ title });
  return {
    /** Without this it would show what the file says, and a recording made here says that it never ends. */
    tell({ seconds, position, speed }) {
      if (!(seconds > 0)) return; // it would throw
      mediaSession.setPositionState?.({ duration: seconds, position: Math.min(position, seconds), playbackRate: speed });
    },
    stop() {
      for (const name of Object.keys(buttons)) mediaSession.setActionHandler(name, null);
      mediaSession.metadata = null;
      mediaSession.setPositionState?.();
    },
  };
}
