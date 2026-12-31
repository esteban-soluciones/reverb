import { on } from '../bus.js';
import { focusHeading, h, icon, replaceRows } from '../dom.js';
import { daysAgo, t, tn } from '../i18n.js';
import { go, redraw, whileHere } from '../navigation.js';
import { allRecordings, getRecording } from '../recordings.js';
import { byScript, secondsOf, statusOf } from '../status.js';
import { allScripts, getScript } from '../store.js';
import { findScripts, nameOf } from '../text.js';
import { button, iconButton, segmented } from '../ui/controls.js';
import { followScripts } from '../ui/follow.js';
import { pageHead } from '../ui/nav.js';
import { openOptions } from '../ui/options-menu.js';
import { statusLine } from '../ui/status-line.js';

const FILTERS = ['all', 'recorded', 'notRecorded'];
const SORTS = ['edited', 'title', 'length'];

const wanted = { query: '', filter: FILTERS[0], sort: SORTS[0] }; // for as long as the app is open

export function show() {
  const title = t('library.title');
  const head = pageHead(title);
  const page = h('div', { class: 'page' }, head);
  const isEmpty = () => allScripts().length === 0;
  if (isEmpty()) {
    followScripts(page, isEmpty, redraw);
    page.append(nothing(t('library.empty.title'), t('library.empty.body'), newButton('primary')));
    return { title, el: page };
  }

  const search = h('input', {
    class: 'field',
    type: 'search',
    'aria-label': t('library.search'),
    placeholder: t('library.searchHint'),
    autocomplete: 'off',
    enterkeyhint: 'search',
    'data-key': 'search',
    value: wanted.query,
    oninput: () => {
      results.classList.add('changing');
      choose({ query: search.value });
    },
  });
  const clear = iconButton('close', t('library.clearSearch'), () => {
    search.value = '';
    choose({ query: '' });
    search.focus();
  });
  let filter = filterButtons();
  const sort = h(
    'select',
    {
      class: 'field',
      id: 'sort',
      'data-key': 'sort',
      onchange: () => choose({ sort: sort.value }),
    },
    SORTS.map((each) => h('option', { value: each, selected: each === wanted.sort }, t(`library.sort.${each}`))),
  );
  const count = h('p', { class: 'count', 'aria-live': 'polite' });
  const results = h('div');

  let rows = null; // what is found, as the list shows it: with hundreds of scripts, looking for it is slow
  const look = () => (rows ??= find());
  whileHere(on('scripts', () => (rows = null))); // before `followScripts` hears of it

  function filterButtons() {
    const options = FILTERS.map((value) => ({ value, text: t(`library.filter.${value}`) }));
    return segmented(t('library.filterLabel'), options, wanted.filter, (value) => choose({ filter: value }), {
      key: 'filter',
    });
  }

  function choose(changes) {
    Object.assign(wanted, changes);
    rows = null;
    list();
  }

  function showAll() {
    search.value = '';
    choose({ query: '', filter: FILTERS[0] });
    const all = filterButtons();
    filter.replaceWith(all);
    filter = all;
    focusHeading();
  }

  function list() {
    const found = look();
    const query = wanted.query.trim();
    clear.hidden = wanted.query === '';
    count.textContent = tn(query ? 'unit.results' : 'unit.scripts', found.length);
    replaceRows(results, found.length > 0 ? table(found) : [nothingFound(query)]);
  }

  /** The search says more than the filter: without it there may be something. */
  function nothingFound(query) {
    const all = button(t('library.showAll'), { on: showAll });
    if (query || wanted.filter === 'all') {
      return nothing(t('library.noMatch.title', { query }), t('library.noMatch.body'), all);
    }
    return nothing(t(`library.noFilter.${wanted.filter}`), null, all);
  }

  list();
  // With the search, the filter and the order: whoever changes them draws the list too.
  const what = () => [wanted, look()];
  // Only the rows: when the choices of the order open, the page may never hear that the finger lifted.
  followScripts(results, what, () => (isEmpty() ? redraw() : list()));
  head.append(newButton('only-wide'));
  page.append(
    h(
      'div',
      { class: 'stack' },
      h(
        'div',
        { class: 'tools' },
        h('div', { class: 'search' }, icon('search'), search, clear),
        filter,
        h(
          'div',
          { class: 'count-line' },
          count,
          h('div', { class: 'sort' }, h('label', { for: 'sort' }, t('library.sortLabel')), sort),
        ),
      ),
      results,
    ),
  );
  return { title, el: page };
}

function newButton(kind) {
  return button(t('action.newScript'), { icon: 'plus', kind, on: () => go('/new'), key: 'new' });
}

/** @param {string | null} body */
function nothing(title, body, action) {
  return h('div', { class: 'panel empty' }, h('h2', null, title), body && h('p', { class: 'dim' }, body), action);
}

/** What each row shows of the scripts that are wanted. */
function find() {
  const recordings = byScript(allRecordings());
  const recordingOf = ({ id }) => {
    const { current, waiting } = recordings(id);
    return current ?? waiting;
  };
  return findScripts(allScripts(), {
    ...wanted,
    secondsOf: (script) => secondsOf(script, recordings(script.id)),
    isRecorded: (script) => recordingOf(script) !== null,
  }).map((script) => {
    const { id, title, lang, edited } = script;
    return {
      id,
      name: nameOf(script),
      lang: title.trim() ? lang : null,
      status: statusOf(script, recordings(id)),
      recording: recordingOf(script)?.id ?? null,
      when: daysAgo(edited),
    };
  });
}

/** @param {object[]} found as `find` gives them */
function table(found) {
  const columns = ['title', 'status', 'edited'].map((name) => h('span', null, t(`library.col.${name}`)));
  return [h('div', { class: 'cols', 'aria-hidden': 'true' }, columns), h('ul', { class: 'panel rows' }, found.map(row))];
}

function row({ id, name, lang, status, recording, when }) {
  const options = () => {
    const now = getScript(id); // its words can be others, with the row the same
    if (now) openOptions(now, more);
  };
  const more = iconButton('more', t('library.more', { title: name }), options, { key: `more-${id}` });
  return h(
    'li',
    null,
    h(
      'div',
      { class: 'main' },
      h('span', null, h('a', { href: `#/script/${id}`, lang, 'data-key': `script-${id}` }, name)),
      statusLine(status, getRecording(recording)),
      h(
        'span',
        { class: 'edited' },
        h('span', { class: 'only-narrow' }, t('date.edited', { when })),
        h('span', { class: 'only-wide' }, when), // under the name of its column
      ),
    ),
    more,
  );
}
