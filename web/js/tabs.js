// How a tab knows that another one changed the database. All of this tab shares one channel: what is sent through it
// is heard by every other one with its name, also in the same page, and nobody has to read again what they wrote.

const listeners = new Set();
let channel = null;

/** Calls `fn` when another tab changed something. Not while this one is out of sight: it reads all when it is back. */
export function onOtherTabs(fn) {
  listeners.add(fn);
  if (channel || !globalThis.BroadcastChannel) return;
  channel = new BroadcastChannel('reverb');
  channel.onmessage = () => {
    if (!document.hidden) for (const each of listeners) each();
  };
}

export function tellOtherTabs() {
  channel?.postMessage('changed');
}
