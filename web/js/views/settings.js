// The settings of the app, the same for every script. Each one applies at once: there is nothing to save.

import { on } from '../bus.js';
import { h, returnFocus } from '../dom.js';
import { canFloat } from '../floating.js';
import { t } from '../i18n.js';
import { go, whileHere } from '../navigation.js';
import { floatSizeFields, mirrorToggles, screenSteppers, settingToggle } from '../prompter/setup.js';
import { LIMITS, getSettings, resetScreenSettings, setSetting } from '../settings.js';
import { storeState } from '../store.js';
import { backupLines, backupProblem, forgetBackupProblem } from '../ui/backup-lines.js';
import { button, linkLine, segmented } from '../ui/controls.js';
import { openGlassSheet } from '../ui/glass-sheet.js';
import { installLine } from '../ui/install-sheet.js';
import { languageSwitch, maker, pageHead } from '../ui/nav.js';
import { openRemoteSheet, remoteSummary } from '../ui/remote-sheet.js';
import { toastNow, undoToast } from '../ui/toast.js';

/** The words under the title of a group. */
const ABOUT = { screen: 'settings.applyAll', data: 'settings.data.where' };

export function show() {
  const title = t('settings.title');
  return {
    title,
    leave: forgetBackupProblem,
    el: h(
      'div',
      { class: 'page mid' },
      pageHead(title),
      h(
        'div',
        { class: 'stack loose' },
        h('section', { class: 'group' }, h('h2', null, t('lang.label')), languageSwitch({ key: 'app-lang' })),
        group('both', countdownLine(), settingToggle('timeLeft', t('settings.timeLeft')), remoteLine()),
        group('ear', earSizeLine()),
        group(
          'screen',
          screenSteppers(),
          mirrorToggles(),
          floatLine(),
          linkLine(t('glass.link'), null, openGlassSheet, 'glass'),
          h('div', { class: 'line' }, button(t('settings.reset'), { kind: 'text flush', on: reset, key: 'reset' })),
        ),
        dataGroup(),
        group(
          'app',
          installLine(),
          linkLine(t('settings.help'), t('settings.help.desc'), () => go('/settings/help'), 'help'),
          linkLine(t('settings.about'), t('settings.about.desc'), () => go('/settings/about'), 'about'),
        ),
        maker(),
      ),
    ),
  };
}

/** @param {'both' | 'ear' | 'screen' | 'data' | 'app'} name */
function group(name, ...lines) {
  return h(
    'section',
    { class: 'group' },
    h('h2', null, t(`settings.${name}`)),
    ABOUT[name] && h('p', { class: 'small dim' }, t(ABOUT[name])),
    h('div', { class: 'panel lines' }, lines),
  );
}

function countdownLine() {
  return choiceLine('countdown', (n) => (n === 0 ? t('settings.countdown.off') : t('unit.seconds', { n })));
}

function earSizeLine() {
  return choiceLine('earSize', (size) => t(`settings.earSize.${size}`));
}

/** A setting with all that can be chosen in view. */
function choiceLine(name, textOf) {
  const label = t(`settings.${name}`);
  const options = LIMITS[name].map((value) => ({ value, text: textOf(value) }));
  const line = h('div', { class: 'line fold' }, h('span', null, h('b', null, label)));
  let shown = null;

  /** Only for what changes it from elsewhere: whoever presses it sees it move. */
  function paint() {
    const value = getSettings()[name];
    if (value === shown) return;
    shown = value;
    const focused = line.contains(document.activeElement) ? document.activeElement : null;
    line.querySelector('.seg')?.remove();
    line.append(segmented(label, options, value, choose, { key: name }));
    if (focused) returnFocus(focused);
  }

  function choose(value) {
    shown = value;
    setSetting(name, value);
  }

  paint();
  whileHere(on('settings', paint));
  return line;
}

function remoteLine() {
  const line = linkLine(t('remote.title'), remoteSummary(), openRemoteSheet, 'remote');
  whileHere(on('remote', () => (line.querySelector('small').textContent = remoteSummary())));
  return line;
}

/** Only where the window is offered, which can change with the size of this one. */
function floatLine() {
  const words = h('span', null, h('b', null, t('settings.floatSize')), h('small', null, t('float.desc')));
  const line = h('div', { class: 'line fold' }, words, floatSizeFields());
  const offer = () => (line.hidden = !canFloat());
  offer();
  addEventListener('resize', offer);
  whileHere(() => removeEventListener('resize', offer));
  return line;
}

/** Where the scripts are, and how to take them elsewhere. */
function dataGroup() {
  const section = group('data', backupLines());
  const where = section.querySelector('p');
  const paint = () => (where.textContent = t(storeState() === 'memory' ? 'error.noStorage' : ABOUT.data));
  paint();
  whileHere(on('storage', paint));
  section.append(backupProblem());
  return section;
}

function reset() {
  const before = resetScreenSettings();
  const after = getSettings();
  undoToast(t('toast.settingsReset'), {
    undo() {
      const now = getSettings();
      for (const [name, value] of Object.entries(before)) {
        // What was changed since then is newer than what this brings back.
        if (value !== after[name] && now[name] === after[name]) setSetting(name, value);
      }
      toastNow(t('toast.undone'));
    },
    expired() {},
  });
}
