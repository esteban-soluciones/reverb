// The handles at both sides of the text, to change the width of the column with the finger or the mouse.

import { h } from '../dom.js';
import { getSettings, setSetting } from '../settings.js';
import { column, widthFromPointer } from './motion.js';

/**
 * @param {HTMLElement} stage
 * @param {object} options
 * @param {Window} options.win the window the stage is in
 * @param {(held: boolean) => void} options.hold told when a handle is taken and let go
 * @returns {HTMLElement[]} the two handles. Each follows the finger and the other one mirrors it
 */
export function columnEdges(stage, { win, hold }) {
  return ['start', 'end'].map((side) => {
    let pointer = null; // `{id, x, grip}`: `grip` is how far from the edge itself it was taken
    let frame = 0;

    /** Where the edge is on the screen, from the left of the stage. */
    function edge() {
      const { width: percent, mirror } = getSettings();
      const { left, width } = column(stage.clientWidth, percent);
      const x = side === 'start' ? left : left + width;
      return mirror ? stage.clientWidth - x : x;
    }

    function follow() {
      frame = 0;
      const width = widthFromPointer(pointer.x - pointer.grip, stage.clientWidth, getSettings().mirror);
      if (width !== getSettings().width) setSetting('width', width);
    }

    function letGo({ pointerId }) {
      if (pointerId !== pointer?.id) return;
      win.cancelAnimationFrame(frame);
      if (frame) follow();
      pointer = null;
      handle.classList.remove('held');
      hold(false);
    }

    const position = (event) => event.clientX - stage.getBoundingClientRect().left;
    const handle = h('i', {
      class: `edge ${side}`,
      'aria-hidden': 'true',
      onpointerdown: (event) => {
        event.stopPropagation(); // it is not a tap on the text, nor a drag of it
        if (pointer || event.button !== 0) return;
        const x = position(event);
        pointer = { id: event.pointerId, x, grip: x - edge() };
        handle.setPointerCapture(event.pointerId);
        handle.classList.add('held');
        hold(true);
      },
      onpointermove: (event) => {
        if (event.pointerId !== pointer?.id) return;
        pointer.x = position(event);
        frame ||= win.requestAnimationFrame(follow); // each change lays the whole text out again
      },
      onpointerup: letGo,
      onpointercancel: letGo,
    });
    return handle;
  });
}
