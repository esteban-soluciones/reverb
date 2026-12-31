// About: which version this is, who can see what, and whose work it carries.

import { h, icon } from '../dom.js';
import { t } from '../i18n.js';
import { backLink, logo, maker } from '../ui/nav.js';

/** Where the code is. Whoever publishes a changed copy puts their own here. */
const SOURCE = 'https://github.com/esteban-soluciones/reverb';

/** Goes up by hand, with what people would notice. */
const VERSION = '0.1';

export function show() {
  const title = t('about.title');
  return {
    title,
    el: h(
      'div',
      { class: 'page mid about' },
      backLink('/settings', t('nav.settings')),
      h('h1', { class: 'sr' }, title),
      logo(t('app.name')),
      h(
        'div',
        { class: 'stack loose' },
        h('div', null, maker(), h('p', { class: 'small dim' }, t('about.version', { version: VERSION }))),
        h(
          'div',
          { class: 'stack' },
          ['about.free', 'about.privacy', 'about.privacy.host', 'about.privacy.install'].map((key) => h('p', null, t(key))),
        ),
        h(
          'section',
          { class: 'group' },
          h('h2', null, t('about.credits')),
          h(
            'div',
            { class: 'panel lines' },
            outLine(t('about.source'), t('about.source.license'), SOURCE, { 'data-key': 'source' }),
            // The license travels with the font, as it asks.
            ['Manrope', 'Oswald'].map((name) => outLine(name, t('about.license'), `fonts/LICENSE-${name}.txt`)),
          ),
        ),
      ),
    ),
  };
}

/** It opens apart: an installed app has no button to come back. */
function outLine(name, about, href, more) {
  return h(
    'a',
    { class: 'line', href, target: '_blank', rel: 'noopener', ...more },
    h('span', null, h('b', null, name), h('small', null, about)),
    icon('go'),
  );
}
