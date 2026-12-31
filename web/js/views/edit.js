import { on } from '../bus.js';
import { h, icon } from '../dom.js';
import { startEditing } from '../editing.js';
import { clock, t, tn } from '../i18n.js';
import { cameFrom, changeAddress, go, redraw, whileHere } from '../navigation.js';
import { recordingsOf } from '../recordings.js';
import { statusOf } from '../status.js';
import { getScript } from '../store.js';
import { estimateSeconds, wordCount } from '../text.js';
import { button, segmented } from '../ui/controls.js';
import { backLink } from '../ui/nav.js';
import { toast } from '../ui/toast.js';
import * as missing from './missing.js';

/** The pages Edit can be opened from, besides the one of the script. */
const PARENTS = new Map([
  ['/', 'home'],
  ['/library', 'library'],
  ['/new', 'new'],
]);

const STATES = {
  saving: { text: 'edit.saving' },
  saved: { text: 'edit.saved', drawing: 'check' },
  notSaved: { text: 'edit.notSaved', drawing: 'alert' },
};

let editing = null; // what is being written. It goes on when the page is drawn again
let paint = () => {}; // shows it in the page as it is drawn now
let firstText = '';

/** Goes to Edit with a new script, which can already have a text. */
export function writeNew(text = '') {
  firstText = text;
  go('/new/write');
}

export function show(route) {
  if (!editing) {
    if (route.id !== null && !getScript(route.id)) {
      whileHere(on('scripts', redraw));
      return missing.show();
    }
    begin(route.id, route.name === 'write');
  }

  const { isNew, values } = editing;
  const title = h('input', {
    class: 'field edit-title',
    id: 'f-title',
    'data-key': 'title',
    placeholder: t('edit.name.placeholder'),
    autocomplete: 'off',
    value: values.title,
    oninput: () => editing.type({ title: title.value }),
  });
  const text = h('textarea', {
    class: 'field',
    id: 'f-text',
    'data-key': 'text',
    placeholder: t('edit.text.placeholder'),
    value: values.text,
    oninput: () => {
      fit(text);
      editing.type({ text: text.value });
    },
  });
  const { link, follow } = parentLink();
  const state = h('span', { class: 'save' });
  const count = h('p', { class: 'count' });
  const changed = changedHint();
  const language = h('div');
  const heading = t(isNew ? 'edit.titleNew' : 'edit.title');

  paint = () => {
    follow();
    put(title, values.title);
    put(text, values.text);
    title.lang = values.lang;
    text.lang = values.lang;
    paintState(state);
    paintCount(count);
    changed.paint();
    paintLanguage(language);
  };
  paint();

  function onKey(event) {
    if (event.isComposing) return;
    if (event.key === 'Escape') done();
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.repeat) startPrompter();
  }
  const onResize = () => fit(text);
  document.addEventListener('keydown', onKey);
  addEventListener('resize', onResize);
  whileHere(() => {
    document.removeEventListener('keydown', onKey);
    removeEventListener('resize', onResize);
  });
  // It can only be measured once it is on the page, and with its own font.
  queueMicrotask(onResize);
  document.fonts.ready.then(onResize);

  return {
    title: heading,
    leave,
    focus() {
      if (!isNew) return false;
      text.focus({ preventScroll: true });
      text.setSelectionRange(text.value.length, text.value.length);
      return true;
    },
    el: h(
      'div',
      { class: 'page' },
      h(
        'div',
        { class: 'sticky-head' },
        link,
        state,
        button(t('common.done'), { kind: 'primary', on: done, key: 'done' }),
      ),
      h('h1', { class: 'edit-heading' }, heading),
      h(
        'div',
        { class: 'edit-grid' },
        h('div', { class: 'stack' }, labelled('edit.name', title), labelled('edit.text', text)),
        h(
          'aside',
          { class: 'stack' },
          count,
          changed.el,
          h(
            'div',
            { class: 'script-lang' },
            h('span', { class: 'lab', 'aria-hidden': 'true' }, t('edit.language')),
            language,
            h('p', { class: 'small dim' }, t('edit.language.help')),
          ),
          h('p', { class: 'small dim only-wide' }, t('edit.shortcut')),
        ),
      ),
    ),
  };
}

function begin(id, isNew) {
  paint = () => {};
  editing = startEditing({
    id,
    isNew,
    onChange: () => paint(),
    onMove: (to) => {
      changeAddress(`/script/${to}/edit`);
      paint();
    },
    onGone: () => {
      editing.stop();
      editing = null;
      redraw();
    },
  });
  if (firstText) editing.type({ text: firstText });
  firstText = '';
}

function leave() {
  if (!editing) return;
  editing.finish().then((isDiscarded) => isDiscarded && toast(t('toast.emptyDiscarded')));
  editing = null;
  paint = () => {};
}

function scriptPath() {
  return `/script/${editing.id}`;
}

/** To the script or, if a new one is still empty, to where it was going to be written from. */
function done() {
  const nothing = editing.id === null || (editing.isNew && editing.isEmpty());
  go(nothing ? (cameFrom() ?? '/new') : scriptPath(), { replace: true });
}

/** The back link, and what keeps it on the right script if the text moves to a copy. */
function parentLink() {
  const from = cameFrom();
  if (editing.isNew || PARENTS.has(from)) {
    const path = PARENTS.has(from) ? from : '/new';
    return { link: backLink(path, t(`nav.${PARENTS.get(path)}`)), follow: () => {} };
  }
  const link = backLink(scriptPath(), t('edit.text'), t('common.backToScript'));
  return { link, follow: () => (link.href = `#${scriptPath()}`) };
}

function labelled(key, field) {
  return h('div', null, h('label', { class: 'lab', for: field.id }, t(key)), field);
}

/** Writes what came from somewhere else, and leaves the cursor where it was. */
function put(field, value) {
  if (field.value === value) return; // typed here
  const { selectionStart, selectionEnd } = field;
  field.value = value;
  if (field === document.activeElement) field.setSelectionRange(selectionStart, selectionEnd);
  if (field.matches('textarea')) fit(field);
}

/** As tall as its text. `field-sizing` does it too, but takes three times longer with 10,000 words in one paragraph. */
function fit(area) {
  const scroll = scrollY;
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight}px`;
  if (scrollY !== scroll) scrollTo(0, scroll);
}

function paintState(element) {
  const now = String(editing.saveState());
  if (element.dataset.now === now) return;
  element.dataset.now = now;
  const { text, drawing } = STATES[now] ?? {};
  element.replaceChildren(...(drawing ? [icon(drawing)] : []), text ? t(text) : '');
}

function paintCount(element) {
  const { text } = editing.values;
  const words = wordCount(text);
  element.replaceChildren(h('span', null, tn('unit.words', words)));
  if (words > 0) element.append(h('span', null, t('unit.aboutTime', { time: clock(estimateSeconds(text)) })));
}

/** It is there while the script has other words than its recording. It is read aloud the first time that it comes. */
function changedHint() {
  const text = t('edit.changedHint');
  const el = h('p', { class: 'note warn', hidden: true }, icon('alert'), h('span', null, text));
  let isThere = null;
  let isTold = false;

  function paint() {
    const now = statusOf(editing.values, recordingsOf(editing.id)).key === 'status.changed';
    if (now === isThere) return;
    if (now) el.hidden = false;
    // Once it was there it keeps its room: at the end of the page, taking it would move the text under the cursor.
    el.classList.toggle('unseen', !now);
    if (now && isThere === false && !isTold) {
      document.getElementById('live').textContent = text;
      isTold = true;
    }
    isThere = now;
  }

  return { el, paint };
}

function paintLanguage(element) {
  const { lang } = editing.values;
  if (element.dataset.now === lang) return;
  element.dataset.now = lang;
  const options = ['en', 'es'].map((each) => ({ value: each, text: t(`edit.language.${each}`) }));
  element.replaceChildren(
    segmented(t('edit.language'), options, lang, (chosen) => {
      element.dataset.now = chosen; // the control shows it already
      editing.chooseLanguage(chosen);
    }, { key: 'script-lang' }),
  );
}

/** Straight to filming, with the text as it was just typed: leaving Edit hands it to the store first. */
function startPrompter() {
  if (editing.values.text.trim() === '') return;
  const path = `${scriptPath()}/screen`; // leaving Edit forgets it
  go(path, { replace: true });
  go(`${path}/play`);
}
