// Starts the worker that keeps the app in the browser, sw.js. Nothing here is needed for the app to run: if it
// fails, or the browser has no workers, the app needs a network to open, as any other page.

const DAY = 24 * 60 * 60 * 1000;

export function keepOffline() {
  // After the page is drawn, because it downloads the whole app again.
  addEventListener('load', () => (window.requestIdleCallback ?? setTimeout)(start), { once: true });
}

async function start() {
  try {
    const registration = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    lookForNewVersions(registration);
  } catch {
    // See above.
  }
}

/**
 * The browser looks for a new version when a page opens. An installed app can go weeks without opening one: it is
 * only brought back to the front. The new version changes nothing on screen, see sw.js.
 */
function lookForNewVersions(registration) {
  let last = Date.now();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || Date.now() - last < DAY) return;
    last = Date.now();
    registration.update().catch(() => {}); // without a network, another day
  });
}
