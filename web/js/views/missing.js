// What an address shows when its script is not on this device: an old link, or one that was deleted.

import { h } from '../dom.js';
import { t } from '../i18n.js';
import { go } from '../navigation.js';
import { button } from '../ui/controls.js';

export function show() {
  const title = t('script.missing.title');
  return {
    title,
    el: h(
      'div',
      { class: 'page' },
      h(
        'div',
        { class: 'panel empty missing' },
        h('h1', null, title),
        h('p', { class: 'dim' }, t('script.missing.body')),
        button(t('common.goLibrary'), { kind: 'primary', on: () => go('/library'), key: 'library' }),
      ),
    ),
  };
}
