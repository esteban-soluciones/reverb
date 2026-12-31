// What a page says when the scripts are not safe in this browser: a line that stays under the heading for as
// long as it is true.

import { on } from '../bus.js';
import { h, icon } from '../dom.js';
import { t } from '../i18n.js';
import { whileHere } from '../navigation.js';
import { openRecordings, unplacedCode } from '../recordings.js';
import { openingCode, retry, storeState, unsavedCode } from '../store.js';
import { tryAgain, waitingCode } from '../undo.js';
import { button } from './controls.js';

const NOTICEABLE = 400; // an answer that comes sooner looks as if the button had done nothing

/** The line, empty while there is nothing to say. It keeps itself up to date. */
export function storageLine() {
  const line = h('div', { class: 'storage-line', role: 'status' });
  let shown = null;

  function paint() {
    const { title, texts, canRetry } = whatToSay();
    const said = JSON.stringify([title, texts]);
    if (said === shown) return; // drawing the same again would take the focus from the button
    shown = said;
    line.hidden = texts.length === 0;
    line.replaceChildren(
      ...(line.hidden
        ? []
        : [
            icon('alert'),
            h(
              'div',
              null,
              title && h('b', null, title),
              texts.map((text) => h('p', null, text)),
              canRetry && retryButton({ kind: 'text' }),
            ),
          ]),
    );
  }

  paint();
  whileHere(on('storage', paint));
  return line;
}

function whatToSay() {
  const state = storeState();
  const code = unsavedCode() ?? waitingCode();
  if (state === 'memory') return { texts: [t('error.noStorage')], canRetry: false };
  const unsaved = code ? [t(`error.${code}`)] : [];
  const takes = unplacedCode();
  if (takes) unsaved.push(t(`error.${takes}`)); // it is another thing, that nothing else shows
  if (state !== 'error') return { texts: unsaved, canRetry: true };
  // Both can have the same reason.
  return { title: t('error.load.title'), texts: [...new Set([notOpenedText(), ...unsaved])], canRetry: true };
}

/** What to do when the scripts would not open. */
export function notOpenedText() {
  return t(openingCode() === 'space' ? 'error.space' : 'error.load.body');
}

/** "Try again". The page changes by itself if it works. */
export function retryButton({ kind }) {
  const element = button(t('common.tryAgain'), {
    kind,
    key: 'retry',
    on: async () => {
      if (element.ariaDisabled === 'true') return;
      element.ariaDisabled = 'true'; // not `disabled`: it would lose the focus
      element.textContent = t('common.loading');
      const trying = retry().then(openRecordings).then(tryAgain);
      await Promise.all([trying, new Promise((resolve) => setTimeout(resolve, NOTICEABLE))]);
      element.ariaDisabled = null;
      element.textContent = t('common.tryAgain');
    },
  });
  return element;
}
