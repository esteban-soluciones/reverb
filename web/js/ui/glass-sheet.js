// How to set up the glass of a teleprompter, which turns the text over like a mirror.

import { on } from '../bus.js';
import { h, icon } from '../dom.js';
import { t } from '../i18n.js';
import { getSettings, setSetting } from '../settings.js';
import { button } from './controls.js';
import { openSheet } from './sheet.js';

export function openGlassSheet() {
  const turnOn = button('', {
    on: () => {
      setSetting('flip', false);
      setSetting('mirror', true);
      document.getElementById('live').textContent = t('glass.isOn');
    },
  });

  let shown = null;
  function paint() {
    const { mirror, flip } = getSettings();
    const isOn = mirror && !flip;
    if (isOn === shown) return;
    shown = isOn;
    turnOn.className = `btn big wide ${isOn ? '' : 'primary'}`.trim();
    turnOn.replaceChildren(icon(isOn ? 'check' : 'mirror'), t(isOn ? 'glass.isOn' : 'glass.turnOn'));
  }

  paint();
  const body = h('div', { class: 'stack' }, guide(), turnOn);
  openSheet({ title: t('glass.title'), body, onClose: on('settings', paint) });
}

/** What to do, in words and pictures. Help has it too. */
export function guide() {
  const picture = (kind, caption) =>
    h('figure', { class: kind }, h('div', null, h('span', null, t('glass.sample'))), h('figcaption', null, t(caption)));
  return [
    h('p', null, t('glass.intro')),
    h(
      'div',
      { class: 'pictures', role: 'img', 'aria-label': t('glass.previewAlt') },
      picture('on-device', 'glass.onDevice'),
      icon('arrow'),
      picture('in-glass', 'glass.inGlass'),
    ),
    h('ol', { class: 'steps' }, [1, 2, 3].map((n) => h('li', null, h('span', null, t(`glass.step${n}`))))),
    h('p', { class: 'small dim' }, t('glass.fix')),
  ];
}
