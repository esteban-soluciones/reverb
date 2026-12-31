// The menu, and the parts at the top of a page that help to move around.

import { h, icon, replaceRows } from '../dom.js';
import { getLang, t } from '../i18n.js';
import { currentRoute } from '../navigation.js';
import { setSetting } from '../settings.js';
import { allScripts } from '../store.js';
import { lastUsed, nameOf } from '../text.js';
import { segmented } from './controls.js';
import { followScripts } from './follow.js';

const PLACES = [
  ['home', '/'],
  ['library', '/library'],
  ['new', '/new'],
  ['settings', '/settings'],
];
const RECENT = 4;

/** One bar for every window: the styles place it below, as a rail or as a sidebar. */
export function drawNav(route) {
  const nav = document.getElementById('nav');
  nav.setAttribute('aria-label', t('nav.label'));
  nav.replaceChildren(
    h('a', { class: 'brand', href: '#/', 'aria-label': `${t('app.name')}, ${t('nav.home')}`, 'data-key': 'brand' }, logo('')),
    h('ul', { class: 'main' }, PLACES.map(([name, path]) => h('li', null, item(name, path, route)))),
    recentScripts(route),
    h('div', { class: 'bottom' }, languageSwitch()),
  );
}

function item(name, path, route) {
  const inSection = route.nav === name && (route.path === path ? 'page' : 'true');
  return h(
    'a',
    { class: 'item', href: `#${path}`, 'data-key': `nav-${name}`, 'aria-current': inSection },
    h('span', { class: 'i' }, icon(name)),
    h('span', null, t(`nav.${name}`)),
  );
}

/** The last scripts, for the sidebar. Home and Library already have them in the page. */
function recentScripts({ name, full }) {
  const box = h('div', { class: 'recents' });
  if (full || name === 'home' || name === 'library') return box;
  const last = () => lastUsed(allScripts(), RECENT);
  function paint() {
    const scripts = last();
    box.hidden = scripts.length === 0;
    const list = h('ul', { 'aria-labelledby': 'recents' }, scripts.map((script) => h('li', null, recentLink(script))));
    replaceRows(box, scripts.length > 0 ? [h('p', { id: 'recents' }, t('nav.recent')), list] : []);
  }
  paint();
  followScripts(box, () => last().map((script) => [script.id, script.lang, nameOf(script)]), paint);
  return box;
}

function recentLink(script) {
  const { id, title, lang } = script;
  return h(
    'a',
    {
      href: `#/script/${id}`,
      lang: title.trim() ? lang : null,
      'data-key': `recent-${id}`,
      'aria-current': currentRoute().id === id && 'true',
    },
    nameOf(script),
  );
}

export function logo(alt) {
  return h('img', { src: 'img/lockup.svg', width: 243, height: 84, alt });
}

/** Who makes Reverb. The words say it all: the mark is only to be looked at. */
export function maker() {
  return h('p', { class: 'maker small dim' }, h('img', { src: 'img/luma-mark.svg', width: 21, height: 20, alt: '' }), t('about.maker'));
}

/** The heading of a page of the menu. Where there is no sidebar it carries the language, and on Home the logo. */
export function pageHead(title, { brand = false } = {}) {
  return h(
    'header',
    { class: brand ? 'head with-brand' : 'head' },
    brand && h('div', { class: 'brand' }, logo(t('app.name'))),
    h('h1', null, title),
    h('div', { class: 'only-narrow' }, languageSwitch({ short: true })),
  );
}

/** A link to the page above this one. `name` is what a screen reader says. */
export function backLink(path, place, name = t('common.backTo', { place })) {
  return h(
    'a',
    { class: 'crumb', href: `#${path}`, 'data-back': '', 'data-key': 'crumb', 'aria-label': name },
    icon('back'),
    place,
  );
}

/** @param {string} [options.key] another one for a second switch in the same window, or the focus would go to the first */
export function languageSwitch({ short = false, key = 'lang' } = {}) {
  const options = ['en', 'es'].map((lang) => ({
    value: lang,
    lang,
    text: t(short ? `lang.${lang}Short` : `lang.${lang}`),
    name: t(`lang.${lang}`),
  }));
  return segmented(t('lang.label'), options, getLang(), (lang) => setSetting('lang', lang), { key });
}
