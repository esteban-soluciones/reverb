// Locks that last as long as the tab that has them: if it closes, the browser lets go of them. That is how the other
// tabs know that what it was doing is over.

/** A lock with a new name, or the list of them, comes at once. If not, something is wrong, and somebody waits. */
const PATIENCE = 1000;

/**
 * Always with a new name: other tabs wait for the old ones, and one that is frozen would keep this waiting too. The
 * exception is `takeTurn`.
 *
 * @returns {{held: Promise<boolean>, release: () => void}} `held` promises whether there is one
 */
export function askForLock(name) {
  let release;
  const over = new Promise((resolve) => (release = resolve));
  const held = new Promise((resolve) => {
    let late = false;
    const giveUp = () => {
      late = true;
      resolve(false);
    };
    const timer = setTimeout(giveUp, PATIENCE);
    const hold = () => {
      clearTimeout(timer);
      if (late) return null; // lets go of it
      resolve(true);
      return over;
    };
    // Not every browser has locks, and the ones that do can refuse them.
    Promise.resolve()
      .then(() => navigator.locks.request(name, hold))
      .catch(giveUp);
  });
  return { held, release };
}

/**
 * Waits for a lock that only one tab can have at a time, for as long as another one has it. Without locks it does not
 * wait.
 *
 * @returns {Promise<() => void>} what lets go of it
 */
export async function takeTurn(name) {
  for (;;) {
    const { held, release } = askForLock(name);
    if ((await held) || !(await heldLocks())?.has(name)) return release;
  }
}

/** The names of the locks that some tab holds, or null if there is no way to know: that is not that nobody has any. */
export async function heldLocks() {
  try {
    const noAnswer = new Promise((_, reject) => setTimeout(reject, PATIENCE));
    return new Set((await Promise.race([navigator.locks.query(), noAnswer])).held.map(({ name }) => name));
  } catch {
    return null;
  }
}
