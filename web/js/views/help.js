// Help: the two modes, recording, the glass, the remote, the floating window and the keyboard. All of it is always in
// view, with nothing to open.

import { on } from '../bus.js';
import { h, icon } from '../dom.js';
import { canFloat } from '../floating.js';
import { t } from '../i18n.js';
import { ACTIONS, nameOf, taughtButtons } from '../input/taught.js';
import { whileHere } from '../navigation.js';
import { button } from '../ui/controls.js';
import { guide } from '../ui/glass-sheet.js';
import { backLink } from '../ui/nav.js';
import { openRemoteSheet } from '../ui/remote-sheet.js';
import { waysPanels } from '../ui/ways.js';

const RECORDING_TIPS = ['help.tip1', 'help.tip2', 'help.tip3'];
const KEYS = ['space', 'enter', 'page', 'updown', 'leftright', 'plusminus', 'm', 'v', 'r', 'esc', 'ctrlEnter'];

/** What does each thing without teaching it, unless it was taught for another one. */
const USUAL = {
  toggle: ['help.key.space', 'remote.key.enter', 'remote.key.media'],
  up: ['remote.key.pageUp'],
  down: ['remote.key.pageDown'],
  faster: ['remote.key.arrowUp'],
  slower: ['remote.key.arrowDown'],
  restart: ['help.key.r'],
};

export function show() {
  const title = t('help.title');
  return {
    title,
    el: h(
      'div',
      { class: 'page mid' },
      backLink('/settings', t('nav.settings')),
      h('h1', null, title),
      h(
        'div',
        { class: 'stack loose help' },
        group('mode.title', waysPanels(), otherCamera()),
        group('help.recordTips', recordingTips()),
        group('glass.title', h('div', { class: 'panel stack' }, guide())),
        group('remote.title', h('div', { class: 'panel stack' }, h('p', null, t('help.remote.body')), remote())),
        canFloat() &&
          group('float.title', h('div', { class: 'panel stack' }, h('p', null, t('float.desc')), h('p', null, t('float.keys')))),
        group('help.keyboard', keyboard(), h('p', { class: 'small dim' }, t('help.keyboard.ear'), ' ', t('help.keyboard.remote'))),
      ),
    ),
  };
}

function group(title, ...content) {
  return h('section', { class: 'group' }, h('h2', null, t(title)), content);
}

/** The words of the page of a script, that here need the name of the mode they are about. */
function otherCamera() {
  const text = h('span', null, h('b', null, t('mode.ear')), t('ear.otherCamera'));
  return h('p', { class: 'note' }, icon('ear'), text);
}

function recordingTips() {
  return h('ul', { class: 'panel stack checks' }, RECORDING_TIPS.map((tip) => h('li', null, icon('check'), h('span', null, t(tip)))));
}

/** What each button does: the one that was taught, or else the usual keys. */
function remote() {
  const table = h('dl', { class: 'keys', 'aria-label': t('help.remote.table') });
  const setUp = button('', { icon: 'remote', on: openRemoteSheet, key: 'remote' });

  function paint() {
    const allTaught = ACTIONS.map(nameOf);
    table.replaceChildren(
      ...ACTIONS.map((action) => {
        const taught = nameOf(action);
        const keys = taught ? [taught] : USUAL[action].map((key) => t(key)).filter((key) => !allTaught.includes(key));
        return h(
          'div',
          null,
          h('dt', null, h('b', null, t(`remote.${action}`)), h('small', null, t(`remote.${action}.do`))),
          h('dd', null, keys.length > 0 ? keys.map((key) => h('kbd', null, key)) : h('span', { class: 'small dim' }, t('remote.notSet'))),
        );
      }),
    );
    setUp.lastChild.replaceWith(t(Object.keys(taughtButtons()).length > 0 ? 'remote.linkSet' : 'remote.setUp'));
  }

  paint();
  whileHere(on('remote', paint));
  return [table, h('div', null, setUp)];
}

function keyboard() {
  return h(
    'dl',
    { class: 'panel keys', 'aria-label': t('help.keyboard') },
    KEYS.map((key) => h('div', null, h('dt', null, h('kbd', null, t(`help.key.${key}`))), h('dd', null, t(`help.key.${key}.do`)))),
  );
}
