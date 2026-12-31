// Whether the app is installed, and the offer of the browser to do it. No browser tells a page that it is installed
// elsewhere: it is known when the app has a window of its own, or if it was installed during this visit.

import { emit } from './bus.js';

let offer = null; // what the browser gave to ask with. It works once
let asking = false;
let justInstalled = false;
let hadOwnWindow = false; // at some moment of this visit

/** From the start: the browser makes its offer once, soon after the page opens. */
export function watchInstall() {
  addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); // or a phone covers the menu with a bar of its own
    offer = event;
    justInstalled = false; // it only offers what is not installed
    emit('install');
  });
  addEventListener('appinstalled', () => {
    offer = null;
    justInstalled = true;
    emit('install');
  });
  const ownWindow = matchMedia('(display-mode: standalone)');
  hadOwnWindow = ownWindow.matches;
  // A tab can become a window of the installed app without loading again. And that window stops matching in full
  // screen, but the app is still installed.
  ownWindow.addEventListener('change', () => {
    hadOwnWindow ||= ownWindow.matches;
    emit('install');
  });
}

export function isInstalled() {
  return justInstalled || hadOwnWindow;
}

/** Lets the browser ask, or go on asking. False if it has no offer: then it has to be done from its menu. */
export async function askToInstall() {
  if (asking) return true;
  if (!offer) return false;
  const event = offer;
  offer = null;
  asking = true;
  try {
    await event.prompt();
    return true;
  } catch {
    return false;
  } finally {
    asking = false;
  }
}
