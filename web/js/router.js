// What each address means. No browser objects here: Node tests import it.

const PAGES = new Map([
  ['/', { name: 'home', nav: 'home' }],
  ['/library', { name: 'library', nav: 'library' }],
  ['/new', { name: 'new', nav: 'new' }],
  ['/new/write', { name: 'write', nav: 'library' }], // a script that does not exist until it has a word
  ['/record', { name: 'record', nav: 'new', full: true }], // without a script: it gets one when it is saved
  ['/settings', { name: 'settings', nav: 'settings' }],
  ['/settings/help', { name: 'help', nav: 'settings' }],
  ['/settings/about', { name: 'about', nav: 'settings' }],
]);

/** The modes in which the page of a script opens, as they follow it in its address. */
const MODES = ['ear', 'screen'];

/**
 * @param {string} hash as in `location.hash`
 * @returns `{name, nav, full, id, path}`: the view, the menu item it belongs to, whether it covers the menu,
 *   the script, and the one way the app writes this address. An unknown address is Home. The page of a script also
 *   has a `mode`, 'ear' or 'screen'; null if the address leaves it to the page
 */
export function parseRoute(hash) {
  const parts = hash.replace(/^#/, '').split('/').filter(Boolean);
  if (parts[0] === 'script' && parts[1]) return parseScriptRoute(parts[1], parts.slice(2).join('/'));
  const path = `/${parts.join('/')}`;
  const page = hash.startsWith('#/') && PAGES.has(path) ? path : '/';
  return { full: false, id: null, ...PAGES.get(page), path: page };
}

function parseScriptRoute(id, rest) {
  const base = { nav: 'library', full: false, id };
  if (rest === 'edit') return { ...base, name: 'edit', path: `/script/${id}/edit` };
  if (rest === 'screen/play') return { ...base, name: 'prompter', full: true, path: `/script/${id}/screen/play` };
  if (rest === 'ear/play') return { ...base, name: 'ear', full: true, path: `/script/${id}/ear/play` };
  if (rest === 'record') return { ...base, name: 'record', full: true, path: `/script/${id}/record` };
  const mode = MODES.includes(rest) ? rest : null;
  return { ...base, name: 'script', mode, path: mode ? `/script/${id}/${mode}` : `/script/${id}` };
}

/** Whether two routes are the same page: the modes of a script are two ways of seeing one. */
export function isSamePage(a, b) {
  return a.path === b.path || (a.name === 'script' && b.name === 'script' && a.id === b.id);
}
