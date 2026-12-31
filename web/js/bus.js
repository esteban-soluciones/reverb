// How one part of the app tells the others that something changed, without knowing them.
// Events: lang, scripts, copied, purged, settings, floating, remote, storage, opening, backup, install.

const listeners = new Map();

/** Calls `fn` every time the event happens. Returns how to stop. */
export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event).delete(fn);
}

/** One that fails is reported, and stops neither the others nor whoever tells: that may be saving a script. */
export function emit(event, detail) {
  for (const fn of [...(listeners.get(event) ?? [])]) {
    try {
      fn(detail);
    } catch (error) {
      reportError(error);
    }
  }
}
