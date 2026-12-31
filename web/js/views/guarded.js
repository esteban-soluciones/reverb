// What every page has in common about the storage: the line that warns, and what is shown in the place of
// the scripts until they and their recordings are read, or if they can't be.

import { on } from '../bus.js';
import { h } from '../dom.js';
import { t } from '../i18n.js';
import { redraw, whileHere } from '../navigation.js';
import { recordingsState } from '../recordings.js';
import { allScripts, getScript, isBegunHere, storeState } from '../store.js';
import { pageHead } from '../ui/nav.js';
import { notOpenedText, retryButton, storageLine } from '../ui/storage-line.js';

/**
 * A view with the storage taken care of.
 *
 * @param {{show: (route) => object}} view
 * @param {object} [options]
 * @param {boolean} [options.needsScripts] it has nothing to show without them
 */
export function guarded(view, { needsScripts = false } = {}) {
  return {
    show(route) {
      // Something written during this visit can be shown, also if the rest is not here or would not open.
      if (needsScripts) {
        const state = storeState();
        const recordings = recordingsState();
        // The others can be in memory and still change: their drafts are taken last.
        const isNew = route.id && isBegunHere(route.id);
        if (state === 'loading' && !isNew) return loading(route);
        const isMissing = route.id ? !getScript(route.id) : allScripts().length === 0;
        if (state === 'error') {
          if (isMissing) return notOpened(route);
        } else if (!isNew) {
          // Without them, a script that is recorded would say that it is not.
          if (recordings === 'loading') return loading(route);
          if (recordings === 'error') return notOpened(route);
        }
      }
      const shown = view.show(route);
      if (!route.full) placeLine(shown.el);
      return shown;
    },
  };
}

function placeLine(page) {
  const heading = page.querySelector('.head, :scope > h1');
  if (heading) heading.after(storageLine());
  else page.prepend(storageLine());
}

/** The heading of the page, when it is known without the scripts. */
function knownHead({ id, name }) {
  return id ? null : pageHead(t(`${name}.title`), { brand: name === 'home' });
}

function titleOf({ id, name }, otherwise) {
  return id ? otherwise : t(`${name}.title`);
}

const BLOCKS = {
  home: ['card', 'row', 'row', 'row'],
  library: ['field', 'row', 'row', 'row', 'row', 'row'],
  script: ['title', 'card', 'row', 'row'],
  edit: ['title', 'row', 'card'],
};

/** Grey blocks, which the styles leave out of sight for the first 300 ms. */
function loading(route) {
  whileHere(on('scripts', redraw));
  const blocks = (BLOCKS[route.name] ?? []).map((kind) => h('div', { class: `block ${kind}` }));
  return {
    title: titleOf(route, t('common.loading')),
    el: h(
      'div',
      { class: 'page', 'aria-busy': 'true' },
      knownHead(route) ?? h('h1', { class: 'sr' }, t('common.loading')),
      h('div', { class: 'blocks', 'aria-hidden': 'true' }, blocks),
    ),
  };
}

function notOpened(route) {
  whileHere(on('scripts', redraw));
  const title = t('error.load.title');
  const head = knownHead(route);
  return {
    title: titleOf(route, title),
    el: h(
      'div',
      { class: 'page' },
      head,
      h(
        'div',
        { class: `panel empty ${head ? '' : 'missing'}`.trim(), role: 'alert' },
        h(head ? 'h2' : 'h1', null, title),
        h('p', { class: 'dim' }, notOpenedText()),
        retryButton({ kind: 'primary' }),
      ),
    ),
  };
}
