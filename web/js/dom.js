// Building elements, and putting the focus where it belongs.

import { ICONS } from './icons.js';

/**
 * Builds an element. Text always goes in as text, never as HTML.
 *
 * @param {string} tag
 * @param {object} [props] attributes, `on…` listeners and `value`; null and false are left out
 * @param {...*} children elements, texts or lists of them; null and false are left out
 */
export function h(tag, props, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (name === 'style') throw new Error('The security policy blocks the style attribute: use element.style');
    if (value === null || value === undefined || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'value') element.value = value;
    else element.setAttribute(name, value === true ? '' : value);
  }
  // One by one: there can be more than a call takes.
  for (const child of children.flat(Infinity)) {
    if (child !== null && child !== undefined && child !== false) element.append(child);
  }
  return element;
}

const drawn = new Map(); // by name, the icons already made: a long list copies the same one hundreds of times

/** One of the drawings of icons.js. It is decoration: the name goes in the text or label beside it. */
export function icon(name) {
  if (!drawn.has(name)) drawn.set(name, draw(name));
  return drawn.get(name).cloneNode(true);
}

function draw(name) {
  if (!(name in ICONS)) throw new Error(`There is no icon called ${name}`);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name];
  return svg;
}

/** Puts the focus on the heading of the page, where a screen reader starts reading it, or on the sheet over it. */
export function focusHeading() {
  const sheet = document.querySelector('#sheet [role=dialog]');
  if (sheet) return sheet.focus({ preventScroll: true });
  const heading = document.querySelector('main h1, #full h1');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/**
 * Gives the focus back to an element. If the page was drawn again meanwhile, to the one that took its
 * place (the one with the same `data-key`), and if there is none, or it is behind a sheet, to the heading.
 */
export function returnFocus(element) {
  const usable = (candidate) => candidate.isConnected && candidate.checkVisibility() && !candidate.closest('[inert]');
  const { key } = element?.dataset ?? {};
  const target =
    element && element !== document.body && usable(element)
      ? element
      : key && [...document.querySelectorAll('[data-key]')].find((twin) => twin.dataset.key === key && usable(twin));
  if (!target) return focusHeading();
  target.focus({ preventScroll: true });
}

/**
 * Changes a list of scripts, and what is around it, for a newer one. If the row that had the focus is not among the
 * new ones, the focus goes to the one in its place.
 */
export function replaceRows(holder, content) {
  const focused = holder.contains(document.activeElement) ? document.activeElement : null;
  const place = [...holder.querySelectorAll('li')].findIndex((each) => each.contains(focused));
  holder.replaceChildren(...content);
  if (!focused) return;
  const isStillHere = [...holder.querySelectorAll('[data-key]')].some(({ dataset }) => dataset.key === focused.dataset.key);
  const links = holder.querySelectorAll('li a');
  if (isStillHere || links.length === 0) returnFocus(focused);
  else links[Math.min(Math.max(place, 0), links.length - 1)].focus({ preventScroll: true });
}
