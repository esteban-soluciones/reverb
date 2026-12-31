// Home: to go on with the last script or begin another. Without any, a prompter that is already running and the two
// modes to try.

import { focusHeading, h, icon, replaceRows, returnFocus } from '../dom.js';
import { clock, t } from '../i18n.js';
import { go, redraw } from '../navigation.js';
import { practiceDemo } from '../prompter/demo.js';
import { canRecord } from '../recorder.js';
import { allRecordings, recordingsOf } from '../recordings.js';
import { getSettings, setSetting } from '../settings.js';
import { hasText, openingMode, statusOf } from '../status.js';
import { allScripts, getScript } from '../store.js';
import { lastUsed, nameOf } from '../text.js';
import { button } from '../ui/controls.js';
import { followScripts } from '../ui/follow.js';
import { pageHead } from '../ui/nav.js';
import { statusLine } from '../ui/status-line.js';
import { undoToast } from '../ui/toast.js';
import { wavePicture } from '../ui/wave-picture.js';
import { waysPanels } from '../ui/ways.js';

const RECENT = 4;
/** More than fits in the card. */
const EXCERPT = 420;
const BARS = 72;

export function show() {
  const title = t('home.title');
  const head = pageHead(title, { brand: true });
  const isFirst = () => allScripts().length === 0;
  if (isFirst()) {
    const el = h('div', { class: 'page first' }, head, firstTime());
    followScripts(el, isFirst, redraw);
    return { title, el };
  }

  const body = h('div', { class: 'stack loose' });
  const paint = () => replaceContent(body, content());
  paint();
  head.append(newButton('only-wide'));
  const el = h('div', { class: 'page' }, head, body);
  followScripts(el, shown, () => (isFirst() ? redraw() : paint()), 'settings');
  return { title, el };
}

function newButton(kind) {
  return button(t('action.newScript'), { icon: 'plus', kind, on: () => go('/new'), key: 'new' });
}

// ---- the first time ----

function firstTime() {
  return h(
    'div',
    { class: 'intro' },
    h('div', { class: 'words' }, h('h2', null, t('home.first.title')), h('p', null, t('home.first.body'))),
    h('div', { class: 'startbar' }, newButton('primary big')),
    h('p', { class: 'small dim private' }, t('home.first.private')),
    practiceDemo(),
    h('section', null, h('h2', null, t('mode.title')), waysPanels({ tryIt: true })),
  );
}

// ---- afterwards ----

/** Puts the newer content in, and keeps the focus on the same thing, also if its place or its button is another. */
function replaceContent(body, newer) {
  const focused = document.activeElement;
  if (!body.contains(focused) || focused.closest('li')) return replaceRows(body, newer);
  body.replaceChildren(...newer);
  returnFocus(successor(body, focused.dataset.key) ?? focused);
}

/** What stands for a control that may be gone: another way to the same script, or nothing. */
function successor(body, key) {
  const find = (key) => [...body.querySelectorAll('[data-key]')].find(({ dataset }) => dataset.key === key);
  if (find(key)) return find(key);
  const id = allScripts().find(({ id }) => key.endsWith(`-${id}`))?.id;
  if (!id) return null;
  const toRecording = [`takes-${id}`, `recovered-${id}`, `start-ear-${id}`];
  const same = toRecording.includes(key) && toRecording.map(find).find(Boolean);
  const link = find(`script-${id}`);
  return same || link?.closest('.last')?.querySelector('.primary') || link;
}

/** The one of the card and, after it, the recent ones. */
function shownScripts() {
  return lastUsed(allScripts(), 1 + RECENT);
}

/** All that the page depends on: with the same, there is nothing to draw again. */
function shown() {
  const scripts = shownScripts();
  return [
    scripts.map((script) => {
      const { current, waiting } = recordingsOf(script.id);
      const status = statusOf(script, { current, waiting });
      return [script.id, script.lang, nameOf(script), status, current?.id, waiting?.id, excerptOf(script)];
    }),
    scripts[0] && openingMode(scripts[0], recordingsOf(scripts[0].id)),
    recovered()?.id,
    explainsModes(),
  ];
}

function content() {
  const [last, ...recent] = shownScripts();
  const cut = recovered();
  const explains = explainsModes();
  const below = [recent.length > 0 && recentScripts(recent), explains && explanation()].filter(Boolean);
  return [
    h('div', { class: 'stack' }, cut && recoveredNotice(cut), card(last), newButton('wide only-narrow')),
    below.length > 0 && h('div', { class: below.length > 1 ? 'below two' : 'below' }, below),
  ].filter(Boolean);
}

/** The newest of the recordings that ended by themselves and nobody has seen since, if its script is here. */
function recovered() {
  const cut = allRecordings().filter((recording) => recording.cut && getScript(recording.script));
  return cut.toSorted((a, b) => b.created - a.created)[0];
}

function recoveredNotice({ script, seconds }) {
  return h(
    'div',
    { class: 'panel recovered' },
    icon('alert'),
    h('p', null, h('b', null, t('home.recovered.title', { time: clock(seconds) })), t('home.recovered.body')),
    button(t('home.recovered.open'), {
      kind: 'text flush',
      on: () => go(`/script/${script}/ear`),
      key: `recovered-${script}`,
    }),
  );
}

/** The last script, with what its person would do next. */
function card(script) {
  const { id, lang } = script;
  const own = recordingsOf(id);
  const recording = own.current ?? own.waiting;
  const excerpt = excerptOf(script);
  return h(
    'section',
    { class: 'raised last', 'aria-label': t('home.last') },
    h('p', { class: 'small dim' }, t('home.last')),
    h('h2', null, link(script)),
    statusLine(statusOf(script, own), recording),
    recording && wavePicture(recording.wave, BARS, 'big'),
    excerpt && h('div', { class: 'well excerpt', lang }, h('p', null, excerpt)),
    h(
      'div',
      { class: 'actions' },
      nextSteps(script, own).map(({ name, ...step }, i) => button(name, { ...step, kind: i === 0 ? 'primary' : '' })),
    ),
  );
}

/** At most two ways to go on, the most likely one first. None leads to something that can't work. */
function nextSteps(script, own) {
  const { id } = script;
  const { current, waiting } = own;
  // The page of the script goes first: Exit and Back land on it.
  const open = (mode, screen) => () => {
    go(`/script/${id}/${mode}`);
    go(`/script/${id}/${screen}`);
  };
  const onScreen = {
    name: t('action.startScreen'),
    icon: 'screen',
    on: open('screen', 'screen/play'),
    key: `start-screen-${id}`,
  };
  const inEar = { name: t('action.startEar'), icon: 'ear', on: open('ear', 'ear/play'), key: `start-ear-${id}` };
  // Of two takes, one has to be chosen before it can be heard.
  const choose = { name: t('home.recovered.open'), icon: 'ear', on: () => go(`/script/${id}/ear`), key: `takes-${id}` };
  const write = { name: t('action.addText'), icon: 'edit', on: () => go(`/script/${id}/edit`), key: `edit-${id}` };
  const record = { name: t('action.record'), icon: 'mic', on: open('ear', 'record'), key: `record-${id}` };

  if (!current && !waiting) return [hasText(script) ? onScreen : write, canRecord() === 'yes' && record].filter(Boolean);
  const hear = current && waiting ? choose : inEar;
  if (!hasText(script)) return [hear, write];
  return openingMode(script, own) === 'screen' ? [onScreen, hear] : [hear, onScreen];
}

function recentScripts(scripts) {
  return h(
    'section',
    { class: 'recent' },
    h('h2', null, t('home.recent')),
    h('ul', { class: 'panel rows' }, scripts.map(row)),
    button(t('home.seeAll'), { kind: 'text', on: () => go('/library'), key: 'all' }),
  );
}

function row(script) {
  const own = recordingsOf(script.id);
  const status = statusLine(statusOf(script, own), own.current ?? own.waiting);
  return h('li', null, h('div', { class: 'main' }, link(script), status), icon('go'));
}

function link(script) {
  const { id, title, lang } = script;
  return h(
    'a',
    { href: `#/script/${id}`, lang: title.trim() ? lang : null, 'data-key': `script-${id}` },
    h('span', null, nameOf(script)),
  );
}

/** How its text begins, or nothing if it has none. */
function excerptOf({ text }) {
  return text.trim().slice(0, EXCERPT);
}

/** Until both modes were used, or somebody hides it. */
function explainsModes() {
  const { usedEar, usedScreen, introHidden } = getSettings();
  return !introHidden && !(usedEar && usedScreen);
}

function explanation() {
  const hide = () => {
    setSetting('introHidden', true);
    focusHeading();
    undoToast(t('mode.introHidden'), { undo: () => setSetting('introHidden', false), expired() {} });
  };
  return h(
    'section',
    null,
    h('h2', null, t('mode.title')),
    waysPanels(),
    button(t('mode.hideIntro'), { kind: 'text', on: hide, key: 'hide-ways' }),
  );
}
