// What the app asks of the device itself.

/** Whether a window has room for the layout of a computer. The style sheets ask the same. */
export function isComputer(win = window) {
  return win.matchMedia('(min-width: 900px) and (min-height: 560px)').matches;
}

/**
 * Keeps the screen from turning off by itself. The browser drops it when the window is hidden: it is asked again.
 *
 * @param {Window} win the one that people look at
 * @returns {(on: boolean) => void}
 */
export function screenKeeper(win) {
  const { document, navigator } = win;
  let wanted = false;
  let asking = false;
  let lock = null;

  async function ask() {
    if (!wanted || asking || lock || document.hidden) return;
    asking = true;
    try {
      const given = await navigator.wakeLock.request('screen');
      lock = given;
      given.addEventListener('release', () => {
        lock = null;
        ask();
      });
      if (!wanted) given.release();
    } catch {
      // The browser does not have it, or the battery is low: the prompter works all the same.
    } finally {
      asking = false;
    }
  }

  return function keep(on) {
    if (on === wanted) return;
    wanted = on;
    if (on) {
      document.addEventListener('visibilitychange', ask);
      ask();
    } else {
      document.removeEventListener('visibilitychange', ask);
      lock?.release();
    }
  };
}

export const keepScreenOn = screenKeeper(window);
