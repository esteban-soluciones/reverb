// When a full screen opens or closes, the second tap of a double tap would land on whatever has just appeared
// under the finger. For a moment it does nothing.

const PAUSE = 350;
/** The tap that opened the screen ended this recently, at most: going back in the history takes a moment. */
const RECENT = 500;

let lastTap = -Infinity;
let deafUntil = -Infinity;
let ignoring = false; // the press that is going on began too soon, so its click does not count either

/** Call once, before the first screen. */
export function watchTaps() {
  addEventListener('pointerup', () => (lastTap = performance.now()), true);
  addEventListener(
    'pointerdown',
    (event) => {
      ignoring = performance.now() < deafUntil;
      if (ignoring) swallow(event);
    },
    true,
  );
  addEventListener('click', (event) => event.detail > 0 && ignoring && swallow(event), true);
}

/** Call it when the screen changes. Without a tap just before there is no second one to wait for. */
export function ignoreSecondTap() {
  const now = performance.now();
  if (now - lastTap < RECENT) deafUntil = now + PAUSE;
}

function swallow(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}
