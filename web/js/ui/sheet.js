// Sheets: they rise from the bottom on a phone and are centred on a computer, where the ones that hold
// options open as a menu beside their button.

import { isComputer } from '../device.js';
import { h, returnFocus } from '../dom.js';
import { t } from '../i18n.js';
import { openLayer } from '../navigation.js';
import { iconButton } from './controls.js';
import { raiseToasts } from './toast.js';

const GAP = 6;
const EDGE = 8;
/** At the top, the room of a message: as --message in base.css. */
const MESSAGE = 76;

/**
 * Close, Esc, Back or a tap outside take it away, and the focus returns to where it was. An option that
 * goes somewhere just calls `go`: the sheet closes by itself.
 *
 * @param {object} options
 * @param {string} options.title
 * @param {string} [options.label] what a screen reader calls it, if the title says too little
 * @param {Node | Node[]} options.body the focus starts on its `.primary` button, or else on the first one
 * @param {HTMLElement} [options.menuFor] the button whose options these are
 * @param {() => void} [options.onClose] it was taken away, in any of those ways
 * @returns {{close: () => void}}
 */
export function openSheet({ title, label = title, body, menuFor = null, onClose = () => {} }) {
  const opener = menuFor ?? document.activeElement;
  const menu = menuFor !== null && isComputer();
  const removeStep = openLayer(remove);
  const panel = h(
    'div',
    { class: 'sheet', role: 'dialog', 'aria-label': label, tabindex: '-1' }, // not `aria-modal`: see setBackgroundInert
    h('header', null, h('h2', null, title), iconButton('close', t('common.close'), close)),
    body,
  );
  let pressedOutside = false; // a press that starts inside, such as selecting text, can end outside
  const scrim = h(
    'div',
    {
      class: menu ? 'scrim menu' : 'scrim',
      onpointerdown: ({ target }) => (pressedOutside = target === scrim),
      onclick: ({ target }) => {
        if (pressedOutside && target === scrim) close();
      },
    },
    panel,
  );

  function onKey(event) {
    if (event.key === 'Escape' && !event.isComposing) close();
    else if (menuFor && event.key === 'ArrowDown') moveFocus(1);
    else if (menuFor && event.key === 'ArrowUp') moveFocus(-1);
    else return;
    event.preventDefault();
    event.stopImmediatePropagation(); // what is underneath must not hear it too
  }

  function moveFocus(direction) {
    const buttons = [...panel.querySelectorAll('button')].filter((button) => button.checkVisibility());
    const at = buttons.indexOf(document.activeElement);
    const next = at === -1 && direction < 0 ? -1 : at + direction;
    buttons.at(next % buttons.length).focus();
  }

  function remove() {
    if (!scrim.isConnected) return;
    scrim.remove();
    removeEventListener('keydown', onKey, true);
    if (menu) removeEventListener('resize', close);
    setBackgroundInert(false);
    raiseToasts(false);
    onClose();
    returnFocus(opener);
  }

  function close() {
    remove();
    removeStep();
  }

  document.getElementById('sheet').append(scrim);
  if (menu) placeBeside(panel, menuFor);
  setBackgroundInert(true);
  raiseToasts(true);
  addEventListener('keydown', onKey, true);
  if (menu) addEventListener('resize', close);
  const [closeButton, ...rest] = panel.querySelectorAll('button, a, input, select, textarea');
  (panel.querySelector('.primary') ?? rest[0] ?? closeButton).focus({ preventScroll: true });
  return { close };
}

export function isSheetOpen() {
  return document.getElementById('sheet').childElementCount > 0;
}

/**
 * Out of reach for the keyboard, the pointer and screen readers. The messages stay within reach, which is why the
 * sheet has no `aria-modal`: with it, some screen readers would hide them too.
 */
function setBackgroundInert(inert) {
  for (const id of ['skip', 'shell', 'full']) document.getElementById(id).inert = inert;
}

/** Under the button and lined up with its right edge, or above it when it does not fit below. */
function placeBeside(panel, button) {
  const at = button.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = panel;
  const above = at.bottom + GAP + height + EDGE > innerHeight;
  const within = (value, first, room) => Math.max(first, Math.min(value, room - EDGE));
  panel.style.left = `${within(at.right - width, EDGE, innerWidth - width)}px`;
  panel.style.top = `${within(above ? at.top - GAP - height : at.bottom + GAP, MESSAGE, innerHeight - height)}px`;
  panel.style.transformOrigin = above ? '92% 100%' : '92% 0';
}
