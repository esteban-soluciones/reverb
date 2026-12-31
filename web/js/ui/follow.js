// What a page shows of the scripts follows their changes, without getting in the way of who is pressing something.

import { on } from '../bus.js';
import { whileHere } from '../navigation.js';

/** After a finger lifts, its click takes a moment. Without one, the press has come to nothing. */
const CLICK_COMES = 300;

/**
 * Calls `draw` when the scripts change, for as long as this page is on screen. Not if what is shown stays the same,
 * and never during a press inside `box`: its button or link would be another one when it ends, and the click lost.
 *
 * @param {Element} box what `draw` changes
 * @param {() => any} what what is shown now, as something that JSON can write
 * @param {() => void} draw
 * @param {string} [also] another event after which what is shown may be different
 */
export function followScripts(box, what, draw, also) {
  const ending = new AbortController();
  const { signal } = ending;
  const now = () => JSON.stringify(what());
  let shown = now();
  const held = new Map(); // the fingers that are pressing, by their `pointerId`, and the kind of each: touch, mouse…
  let pressed = false; // also for a moment after they lift
  let timer;

  function check() {
    if (pressed) return;
    const next = now();
    if (next === shown) return;
    shown = next;
    draw();
  }

  function release(after) {
    if (!pressed || held.size > 0) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      pressed = false;
      check();
    }, after);
  }

  /** Any other finger that lifts has nothing to do with the press. */
  function lift(pointerId, after) {
    if (held.delete(pointerId)) release(after);
  }

  /** The first finger to touch says that there was no other: whoever is still held lifted without the page knowing. */
  function forgetLost({ isPrimary, pointerType }) {
    if (!isPrimary) return;
    for (const [id, type] of held) if (type === pointerType) lift(id, 0);
  }

  // Before the one of the box, because it is capturing.
  addEventListener('pointerdown', forgetLost, { signal, capture: true });
  box.addEventListener('pointerdown', ({ pointerId, pointerType }) => {
    clearTimeout(timer);
    held.set(pointerId, pointerType);
    pressed = true;
  });
  addEventListener('pointerup', ({ pointerId }) => lift(pointerId, CLICK_COMES), { signal, capture: true });
  addEventListener('pointercancel', ({ pointerId }) => lift(pointerId, 0), { signal, capture: true });
  // Once the click has done what it does.
  addEventListener('click', () => release(0), { signal, capture: true });
  // Of the window: capturing, it would also hear the field that loses the focus because of the press.
  const letGo = () => {
    held.clear();
    release(0);
  };
  addEventListener('blur', letGo, { signal });
  whileHere(on('scripts', check));
  if (also) whileHere(on(also, check));
  whileHere(() => {
    clearTimeout(timer);
    ending.abort();
  });
}
