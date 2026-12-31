// What both prompters show when the script ends: how to go on.

import { h } from '../dom.js';
import { t } from '../i18n.js';
import { ignoreWhile } from '../input/remote.js';
import { backTo, go, whileHere } from '../navigation.js';
import { recordingsOf } from '../recordings.js';
import { setSetting } from '../settings.js';
import { hasText } from '../status.js';
import { getScript, StoreError, updateScript } from '../store.js';
import { button } from '../ui/controls.js';

/** Milliseconds in which a press was meant for Pause, which was there until the last word. */
const TOO_SOON = 800;

/**
 * For a moment after it is made it takes nothing, nor does what is behind: only Exit and Esc work.
 *
 * @param {object} options
 * @param {Script} options.script
 * @param {'ear' | 'screen'} options.mode the one that has ended
 * @param {() => void} options.again
 * @param {() => void} options.exit to the script
 * @returns {HTMLElement}
 */
export function endingPanel({ script: { id }, mode, again, exit }) {
  const title = t('end.title');
  const other = mode === 'ear' ? 'screen' : 'ear';

  /** At once if it can. If not, the page of the script says what it needs. */
  function tryOther() {
    if (!isReady(id, other)) return backTo(`/script/${id}/${other}`);
    setSetting('lastMode', other);
    updateScript(id, { lastMode: other }).catch((error) => {
      if (!(error instanceof StoreError)) throw error; // the pages say it already
    });
    go(`/script/${id}/${other}/play`, { replace: true });
  }

  const panel = h(
    'div',
    { class: 'ending', role: 'group', 'aria-label': title },
    h('h2', null, title),
    button(t('action.startAgain'), { icon: 'restart', kind: 'primary', on: again }),
    button(t(other === 'ear' ? 'end.tryEar' : 'end.tryScreen'), { icon: other, on: tryOther }),
    button(t('common.backToScript'), { on: exit }),
    button(t('common.goHome'), { kind: 'text', on: () => go('/', { replace: true }) }),
  );
  ignoreEarly(panel);
  return panel;
}

/** `data-early` is on the panel for as long as it lasts. */
function ignoreEarly(panel) {
  panel.dataset.early = '';
  const timer = setTimeout(() => delete panel.dataset.early, TOO_SOON);
  const isEarly = () => panel.isConnected && 'early' in panel.dataset;
  ignoreWhile(isEarly);

  const isExit = ({ target }) => target.closest?.('[data-key=exit]') != null;
  let beganEarly = false; // the press that is going on: its click may come later
  function onPointerDown(event) {
    beganEarly = isEarly() && !isExit(event);
    if (beganEarly) event.stopImmediatePropagation();
  }
  function onClick(event) {
    const isEarlyTap = event.detail > 0 && beganEarly;
    if (isEarlyTap || (isEarly() && !isExit(event))) swallow(event);
  }
  function onKeyDown(event) {
    const { key, repeat } = event;
    if (key === 'Escape' || key === 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return;
    const presses = key === ' ' || key === 'Enter';
    if (presses && isExit(event)) return;
    // A key that is held is still the press that was for Pause.
    if (!isEarly() && !(repeat && presses && panel.isConnected)) return;
    if (presses) swallow(event);
    else event.stopImmediatePropagation(); // the browser can have its own use for it
  }

  const listening = new AbortController();
  const first = { capture: true, signal: listening.signal };
  addEventListener('pointerdown', onPointerDown, first);
  addEventListener('click', onClick, first);
  addEventListener('keydown', onKeyDown, first);
  whileHere(() => {
    clearTimeout(timer);
    listening.abort();
  });
}

function swallow(event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

/** Whether a mode has what it needs now, which may have changed since the script began. */
function isReady(id, mode) {
  const script = getScript(id);
  if (!script) return false;
  if (mode === 'screen') return hasText(script);
  const { current, waiting } = recordingsOf(id);
  return Boolean(current) !== Boolean(waiting); // of two takes, one has to be chosen first
}
