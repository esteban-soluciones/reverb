// The page of a script: its two modes, what each one has and the way to Start, and the text.

import { on } from '../bus.js';
import { h, icon, returnFocus } from '../dom.js';
import { canFloat, closeFloating, floatingScript, openFloating } from '../floating.js';
import { clock, spokenTime, t } from '../i18n.js';
import { setActions } from '../input/remote.js';
import { cameFrom, changeAddress, drawPart, go, redraw, setPageTitle, whileHere } from '../navigation.js';
import { screenPreview } from '../prompter/preview.js';
import { floatSizeFields, mirrorToggles, screenSteppers } from '../prompter/setup.js';
import { canRecord } from '../recorder.js';
import { markSeen, recordingsOf } from '../recordings.js';
import { getSettings, setSetting } from '../settings.js';
import { hasText, openingMode } from '../status.js';
import { getScript, ignoreUnsaved, updateScript } from '../store.js';
import { nameOf } from '../text.js';
import { button, iconButton } from '../ui/controls.js';
import { earPanel, recordButton } from '../ui/ear-panel.js';
import { openGlassSheet } from '../ui/glass-sheet.js';
import { backLink } from '../ui/nav.js';
import { openOptions } from '../ui/options-menu.js';
import { remoteLink } from '../ui/remote-sheet.js';
import * as missing from './missing.js';

const MODES = ['ear', 'screen'];

let visited = null; // the script this page was opened for: drawing it again is not opening it
const told = new Set(); // the recordings of which this visit said that they were cut

function hasRecording({ id }) {
  const { current, waiting } = recordingsOf(id);
  return Boolean(current ?? waiting);
}

const isEmpty = (script) => !hasText(script) && !hasRecording(script);

export function show({ id, mode: asked }) {
  let script = getScript(id);
  if (!script) {
    whileHere(on('scripts', redraw));
    return { ...missing.show(), leave };
  }
  let mode = asked ?? openingMode(script, recordingsOf(id));
  if (!asked) changeAddress(`/script/${id}/${mode}`);
  if (visited !== id) {
    visited = id;
    remember(id, { opened: Date.now(), lastMode: mode });
  }

  const heading = h('h1');
  const edit = editButton(id, 'text flush', 'edit');
  const setup = h('div', { class: 'panel setup', id: 'mode-panel', role: 'tabpanel' });
  const start = h('div', { class: 'startbar' });
  const reading = h('section', { class: 'panel reading-wrap', 'aria-label': t('script.text') });
  const tabs = modeTabs(mode, change);
  let panel;
  let shown; // what the panel is for
  let endPanel = () => {};

  setActions({ toggle: () => go(`/script/${id}/${mode}/play`), ready: () => panel.canStart() });
  whileHere(() => setActions(null));

  function change(next) {
    mode = next;
    changeAddress(`/script/${id}/${mode}`);
    paintPanel();
    setSetting('lastMode', mode);
    remember(id, { lastMode: mode });
  }

  /** While this is the same, the panel changes by itself. */
  function subject() {
    if (isEmpty(script)) return `${mode} empty`;
    if (mode === 'screen') return `screen ${hasText(script)}`;
    const { current, waiting } = recordingsOf(id);
    return ['ear', current?.id, waiting?.id].filter(Boolean).join(' ');
  }

  function paintPanel() {
    const focused = document.activeElement;
    const wasInBar = start.contains(focused);
    endPanel();
    shown = subject();
    endPanel = drawPart(() => {
      panel = panelFor(script, mode);
      // Home opens this page and, at once, a full screen over it: nobody has seen this one then.
      let isHere = true;
      whileHere(() => (isHere = false));
      const { told: notices = [] } = panel;
      queueMicrotask(() => isHere && notices.forEach((recording) => told.add(recording)));
    });
    setup.replaceChildren(...panel.setup);
    setup.setAttribute('aria-labelledby', `tab-${mode}`);
    start.replaceChildren(...panel.start);
    panel.setText?.(script.text, script.lang);
    if (focused.isConnected) return;
    returnFocus(wasInBar ? start.querySelector('[data-key=start]') : focused);
  }

  function paintTitle() {
    heading.textContent = nameOf(script);
    if (script.title.trim()) heading.lang = script.lang;
    else heading.removeAttribute('lang');
  }

  function paintText() {
    const { text, lang } = script;
    edit.lastChild.replaceWith(t(hasText(script) ? 'action.editText' : 'action.addText'));
    reading.hidden = isEmpty(script);
    reading.replaceChildren(hasText(script) ? readable(text, lang) : noText(id));
  }

  paintPanel();
  paintTitle();
  paintText();
  // Changed in place, so that nobody loses what they were doing on the page, nor what they were listening to.
  whileHere(
    on('scripts', () => {
      const before = script;
      const now = getScript(id);
      if (!now) return redraw();
      script = now;
      if (now.title !== before.title || now.lang !== before.lang) {
        paintTitle();
        setPageTitle(nameOf(now));
      }
      const isOtherText = now.text !== before.text || now.lang !== before.lang;
      const isOtherPanel = subject() !== shown;
      if (isOtherPanel) paintPanel();
      else if (isOtherText) panel.setText?.(now.text, now.lang);
      if (isOtherText || isOtherPanel) paintText();
    }),
  );

  const parent = cameFrom() === '/' ? 'home' : 'library';
  const more = iconButton('more', t('script.more'), () => openOptions(getScript(id), more), { key: 'more' });
  return {
    title: nameOf(script),
    leave,
    el: h(
      'div',
      { class: 'page script' },
      h(
        'div',
        { class: 'script-top' },
        h('header', { class: 'head' }, backLink(parent === 'home' ? '/' : '/library', t(`nav.${parent}`)), more),
        h('div', { class: 'script-title' }, heading, edit),
      ),
      h('div', { class: 'raised side-panel' }, tabs, setup, start),
      reading,
    ),
  };
}

function leave() {
  visited = null;
  for (const id of told) markSeen(id).catch(ignoreUnsaved);
  told.clear();
}

/** Something about the use of a script, which is not a change of the person. */
async function remember(id, patch) {
  await updateScript(id, patch).catch(ignoreUnsaved); // the line of the page says it already
}

/** The two modes, one always chosen. The arrows move between them, and Tab goes on to what the mode has. */
function modeTabs(chosen, change) {
  const tabs = MODES.map((mode) =>
    h(
      'button',
      {
        type: 'button',
        role: 'tab',
        id: `tab-${mode}`,
        'aria-controls': 'mode-panel',
        'data-key': `tab-${mode}`,
        onclick: () => choose(mode),
      },
      icon(mode),
      h('b', null, t(`mode.${mode}`)),
      h('small', null, t(`mode.${mode}.sub`)),
    ),
  );
  const onkeydown = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.altKey || event.ctrlKey || event.metaKey) return; // the browser goes back with them
    event.preventDefault();
    choose(MODES.find((mode) => mode !== chosen));
    tabs[MODES.indexOf(chosen)].focus();
  };
  const el = h(
    'div',
    { class: 'seg modes', role: 'tablist', 'aria-label': t('mode.switchLabel'), onkeydown },
    h('i', { class: 'thumb' }),
    tabs,
  );
  el.style.setProperty('--options', MODES.length);

  function choose(mode) {
    if (mode === chosen) return;
    chosen = mode;
    paint();
    change(mode);
  }

  function paint() {
    el.style.setProperty('--chosen', MODES.indexOf(chosen));
    tabs.forEach((tab, i) => {
      const isChosen = MODES[i] === chosen;
      tab.setAttribute('aria-selected', String(isChosen));
      tab.tabIndex = isChosen ? 0 : -1;
    });
  }

  paint();
  return el;
}

function editButton(id, kind, key) {
  return button(t('action.addText'), { icon: 'edit', kind, key, on: () => go(`/script/${id}/edit`) });
}

function readable(text, lang) {
  const reading = h('div', { class: 'reading', lang });
  for (const line of text.split('\n')) if (line.trim()) reading.append(h('p', null, line));
  return reading;
}

/** What is in the place of the text when there is only a recording. */
function noText(id) {
  return h(
    'div',
    { class: 'no-text' },
    h('h2', null, t('script.noText.title')),
    h('p', null, t('script.noText.body')),
    editButton(id, '', 'add-text'),
  );
}

/**
 * What the page has for a script in a mode: `setup` is what can be seen and changed and `start` the main buttons.
 * `setText` gives its text to the preview.
 */
function panelFor(script, mode) {
  if (isEmpty(script)) return empty(script);
  if (mode === 'ear') return inEar(script);
  return hasText(script) ? onScreen(script.id) : withoutText(script.id);
}

function inEar(script) {
  const panel = earPanel(script);
  const float = floatingWindow(script.id, { canOpen: false }); // it may be open since the other mode
  return { ...panel, start: [...panel.start, float.toggle, float.note] };
}

function onScreen(id) {
  const { el: duration, show: showDuration } = durationLine();
  const preview = screenPreview(showDuration);
  const float = floatingWindow(id);
  return {
    setup: [
      preview.el,
      h('div', null, screenSteppers(), duration),
      remoteLink(),
      mirrorToggles(),
      resultLine(),
      button(t('glass.link'), { kind: 'text flush', on: openGlassSheet, key: 'glass' }),
      float.size,
    ],
    start: [
      button(t('action.start'), {
        icon: 'screen',
        kind: 'primary big wide',
        key: 'start',
        on: () => go(`/script/${id}/screen/play`),
      }),
      float.toggle,
      float.note,
    ],
    canStart: () => true,
    setText: preview.setText,
  };
}

function withoutText(id) {
  const float = floatingWindow(id, { canOpen: false }); // it may be open since there was a text
  return {
    setup: [h('h2', null, t('screen.noText.title')), h('p', null, t('screen.noText.body'))],
    start: [editButton(id, 'primary big wide', 'start'), float.toggle, float.note],
    canStart: () => false,
  };
}

function empty(script) {
  const float = floatingWindow(script.id, { canOpen: false });
  return {
    setup: [
      h('h2', null, t('script.empty.title')),
      h('p', null, t(canRecord() === 'yes' ? 'script.empty.body' : 'new.recordNeedsMic')),
      recordButton(script, 'record', '', 'record'),
    ],
    start: [editButton(script.id, 'primary big wide', 'start'), float.toggle, float.note],
    canStart: () => false,
  };
}

/**
 * What the page has about the floating window: its size, the button that opens and closes it, and what to know then.
 * Only on a computer. While it is open there is always how to close it, also if the window of Reverb gets small.
 *
 * @param {boolean} [options.canOpen] whether there is something to show in it
 */
function floatingWindow(id, { canOpen = true } = {}) {
  const size = h(
    'div',
    { class: 'float-size' },
    h('div', { class: 'line' }, h('span', null, h('b', null, t('float.title')), h('small', null, t('float.desc')))),
    floatSizeFields(),
  );
  const toggle = button('', { icon: 'float', kind: 'wide', key: 'float', on: openOrClose });
  const note = h('p', { class: 'note' });
  let blocked = false;

  async function openOrClose() {
    if (floatingScript() === id) return closeFloating();
    blocked = (await openFloating(id)) === 'blocked';
    document.getElementById('live').textContent = t(blocked ? 'float.blocked' : 'float.isOpen');
    paint();
  }

  function paint() {
    const isOpen = floatingScript() === id;
    const hadFocus = toggle === document.activeElement;
    size.hidden = !canFloat();
    toggle.hidden = !isOpen && !(canOpen && canFloat());
    if (hadFocus && toggle.hidden) document.querySelector('.startbar .btn').focus({ preventScroll: true });
    toggle.lastChild.replaceWith(t(isOpen ? 'float.close' : 'action.floatingWindow'));
    const about = isOpen ? 'float.keys' : blocked ? 'float.blocked' : null;
    note.classList.toggle('warn', about === 'float.blocked');
    note.replaceChildren(...(about ? [icon(isOpen ? 'info' : 'alert'), h('span', null, t(about))] : []));
  }

  paint();
  whileHere(on('floating', paint));
  addEventListener('resize', paint);
  whileHere(() => removeEventListener('resize', paint));
  return { size, toggle, note };
}

/** How long the script takes: 1:15 for the eyes, and in words for a screen reader. */
function durationLine() {
  const seen = h('span', { 'aria-hidden': 'true' });
  const said = h('span', { class: 'sr' });
  const el = h('p', { class: 'small dim duration' }, seen, said);

  function show(seconds) {
    const text = t('screen.duration', { time: clock(seconds) });
    if (seen.textContent === text) return; // the same again would be read again
    if (seen.textContent !== '') el.setAttribute('aria-live', 'polite'); // the first one comes with the page: no news
    seen.textContent = text;
    said.textContent = t('screen.duration', { time: spokenTime(seconds) });
  }

  return { el, show };
}

/** What Mirror and Flip do to the text, and what for. */
function resultLine() {
  const words = h('span');
  const paint = () => {
    const { mirror, flip } = getSettings();
    const text = t(`screen.result.${mirror && flip ? 'both' : mirror ? 'mirror' : flip ? 'flip' : 'normal'}`);
    if (words.textContent !== text) words.textContent = text;
  };
  paint();
  whileHere(on('settings', paint));
  return h('p', { class: 'note result', 'aria-live': 'polite' }, icon('info'), words);
}
