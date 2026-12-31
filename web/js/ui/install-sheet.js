// The line of Settings that installs the app, and the sheet that explains how when the browser doesn't offer it.

import { on } from '../bus.js';
import { isComputer } from '../device.js';
import { h, icon, returnFocus } from '../dom.js';
import { t } from '../i18n.js';
import { askToInstall, isInstalled } from '../install.js';
import { whileHere } from '../navigation.js';
import { button, linkLine } from './controls.js';
import { openSheet } from './sheet.js';

/** It keeps itself up to date while the page is on screen. */
export function installLine() {
  let installed = isInstalled();
  let line = draw(installed);
  whileHere(
    on('install', () => {
      if (isInstalled() === installed) return; // drawing the same again would take the focus, or a press half done
      installed = !installed;
      const hadFocus = line.contains(document.activeElement);
      const next = draw(installed);
      line.replaceWith(next);
      if (hadFocus) returnFocus(line);
      line = next;
    }),
  );
  return line;
}

function draw(installed) {
  if (!installed) return linkLine(t('settings.install'), t('settings.install.desc'), install, 'install');
  return h('div', { class: 'line' }, h('span', null, h('b', null, t('settings.install.done'))), icon('check'));
}

async function install() {
  if (!(await askToInstall())) openInstallSheet();
}

function openInstallSheet() {
  const steps = isComputer() ? ['computer.1', 'computer.2'] : ['phone.1', 'phone.2', 'phone.3'];
  const body = h(
    'div',
    { class: 'stack' },
    h('p', { class: 'note warn' }, icon('alert'), h('span', null, t('install.separate'))),
    h('ol', { class: 'steps' }, steps.map((step) => h('li', null, h('span', null, t(`install.${step}`))))),
    h('p', { class: 'small dim' }, t('install.note')),
    button(t('common.gotIt'), { kind: 'primary big wide', on: () => sheet.close() }),
  );
  const sheet = openSheet({ title: t('install.title'), body });
}
