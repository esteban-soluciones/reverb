// Where the person is: the address, the browser's history and what is drawn for them.
//
// Each step in the history keeps `{index, from, layer}`: its position, the path of the step before it, and
// whether it only stands for something over that page, such as an open sheet. The browser can come back to
// steps that have nothing to show any more (a sheet that closed, a prompter that ended): the app goes on to the
// step before them, so that Back always changes something.

import { focusHeading, returnFocus } from './dom.js';
import { getLang, t } from './i18n.js';
import { isSamePage, parseRoute } from './router.js';
import { drawNav } from './ui/nav.js';
import { hideToasts } from './ui/toast.js';

let views;
let current; // the route on screen
let view; // what its view returned
let index = 0;
let layer = null; // the open sheet or menu: `{close, pushed}`, how to close it and whether it has its step yet
let guard = null; // `{ask, pushed}`, while this page can't be left without asking
const scrolls = []; // how far each step was scrolled when it was left
let cleanups = []; // of the page, or of the part of it that is being drawn

// history.back() takes a moment. What is asked for meanwhile waits here, in order.
let traveling = false;
const waiting = [];

/** @param {object} allViews by route name, each with `show(route): {el, title, focus?(), leave?()}` */
export function startNavigation(allViews) {
  views = allViews;
  history.scrollRestoration = 'manual';
  const address = parseRoute(location.hash);
  const state = history.state ?? { index: 0, from: null };
  index = state.index;
  addEventListener('popstate', arrive);
  document.addEventListener('click', followLink);
  document.getElementById('skip').addEventListener('click', (event) => {
    event.preventDefault();
    focusHeading();
  });
  open(reachable(address));
  if (isSpent(state, address)) travelBack();
  else history.replaceState(state, '', `#${current.path}`);
}

export function currentRoute() {
  return current;
}

/** The path of the step before this one, or null if the app was opened here. */
export function cameFrom() {
  return history.state?.from ?? null;
}

/** Gives another address to the page on screen, which stays as it is: what it shows has moved there. */
export function changeAddress(path) {
  current = parseRoute(`#${path}`);
  history.replaceState(history.state, '', `#${current.path}`);
}

/**
 * Goes to a path such as `/library`. With a sheet or menu open, it closes and the new page takes its step.
 *
 * @param {object} [options]
 * @param {boolean} [options.replace] the new page takes the step of this one. Going to the page already on
 *   screen always does, also in another mode: it is drawn again from the start
 */
export function go(path, { replace = false } = {}) {
  whenSettled(() => {
    const route = parseRoute(`#${path}`);
    const takeStep = replace || isSamePage(route, current);
    const hadLayer = closeLayer();
    if (hadLayer && takeStep) {
      // The step to take is the one under the sheet's.
      waiting.unshift(() => go(path, { replace }));
      return travelBack();
    }
    // Taking the step after the same page would leave it twice.
    if (replace && pageBefore(route)) return returnTo(route);
    if (hadLayer || takeStep) history.replaceState({ index, from: history.state.from }, '', `#${route.path}`);
    else push(route.path);
    open(route);
    arriveAt();
  });
}

/**
 * Goes to the page a back link names: back in the history if it is the previous step, otherwise as a new one.
 * Asking again before arriving changes nothing. A script without a mode is found in the one it was in.
 */
export function backTo(path) {
  whenSettled(() => {
    const target = parseRoute(`#${path}`);
    if (isHere(target)) return;
    if (pageBefore(target)) returnTo(target);
    // The step of a full screen can't stay behind: going back to it would lead here again.
    else go(path, { replace: current.full });
  });
}

/** Whether a route leads to what is on screen. Without a mode it leaves the script in the one it is in. */
function isHere(route) {
  return isSamePage(route, current) && (!route.mode || route.mode === current.mode);
}

/** Whether the step before this one is the page of a route, in any mode. */
function pageBefore(route) {
  const { from } = history.state;
  return from !== null && isSamePage(reachable(parseRoute(`#${from}`)), route);
}

/** Goes back to the page of a route, which is as it was left. If the route names another mode, it changes to it. */
function returnTo(route) {
  waiting.unshift(() => {
    if (!isHere(route)) go(route.path);
  });
  travelBack();
}

/** The name of the page on the tab of the browser. */
export function setPageTitle(title) {
  document.title = t('app.docTitle', { page: title });
}

/** Draws the same place again, keeping scroll and focus. Never a full screen: something is running there. */
export function redraw() {
  if (current.full) return;
  const scroll = scrollY;
  const focused = document.activeElement;
  const cursor = focused.matches('input, textarea') ? [focused.selectionStart, focused.selectionEnd] : null;
  draw();
  scrollTo(0, scroll);
  if (focused.isConnected) return;
  returnFocus(focused);
  if (cursor && cursor[0] !== null) document.activeElement.setSelectionRange?.(...cursor);
}

/** Runs `cleanup` when this page is left or drawn again. For a view to call from `show`. */
export function whileHere(cleanup) {
  cleanups.push(cleanup);
}

/**
 * Draws a part of the page that changes while the rest stays. What `draw` asks for with `whileHere` lasts as long
 * as the part.
 *
 * @param {() => void} draw
 * @returns {() => void} ends the part, before drawing another in its place. Leaving the page ends it too
 */
export function drawPart(draw) {
  const ofPage = cleanups;
  const ofPart = [];
  const end = () => ofPart.splice(0).forEach((cleanup) => cleanup());
  cleanups = ofPart;
  try {
    draw();
  } finally {
    cleanups = ofPage;
  }
  whileHere(end);
  return end;
}

/**
 * Adds a step to the history for a sheet or a menu, so that Back closes it.
 *
 * @param {() => void} close takes it off the screen; called when the person goes back or somewhere else
 * @returns {() => void} call it after closing it any other way, to take the step out
 */
export function openLayer(close) {
  if (layer) throw new Error('Sheets and menus open one at a time');
  const mine = { close, pushed: false };
  layer = mine;
  whenSettled(() => {
    if (layer !== mine) return; // closed before its turn came
    if (guard) return; // Back comes here first, and a phone skips a step that is added without a tap
    push(current.path, { layer: true });
    mine.pushed = true;
  });
  return () => {
    if (layer !== mine) return;
    layer = null;
    if (mine.pushed) travelBack();
  };
}

/**
 * From here on, moving in the history does not leave the page: it calls `ask`, or closes the sheet that is open over
 * it. For what would be lost. The guard has a step of its own, so that there is one to come back from.
 *
 * @param {() => void} ask
 * @returns {() => void} takes it away, for the page to be left
 */
export function guardExit(ask) {
  const mine = { ask, pushed: false };
  guard = mine;
  whenSettled(() => {
    if (guard !== mine) return;
    push(current.path, { layer: true });
    mine.pushed = true;
  });
  return () => {
    if (guard !== mine) return;
    guard = null;
    // If the browser is on its way back to this step, `arrive` passes over it.
    if (mine.pushed && !traveling) travelBack();
  };
}

/** Closes the open sheet, unless it is so new that it has no step yet: then what is happening came before it. */
function closeLayer() {
  if (!layer?.pushed) return false;
  const { close } = layer;
  layer = null;
  close();
  return true;
}

function push(path, extra) {
  scrolls[index] = scrollY;
  index += 1;
  scrolls.length = index;
  history.pushState({ index, from: current.path, ...extra }, '', `#${path}`);
}

function travelBack() {
  traveling = true;
  history.back();
}

function whenSettled(action) {
  if (traveling) waiting.push(action);
  else action();
}

/** With a guard: returns to its step from wherever the browser went, and asks. */
function stay(state) {
  const wasReturning = traveling;
  const away = state ? state.index - index : 1; // an address typed by hand is a new step
  traveling = away !== 0;
  if (!traveling) return goOn();
  history.go(-away);
  if (wasReturning) return; // the second Back of two, too quick to have seen the question
  if (!layer) return guard.ask();
  const { close } = layer;
  layer = null;
  close();
}

/** Does what waited for the browser to arrive. */
function goOn() {
  while (waiting.length > 0 && !traveling) waiting.shift()();
}

/** The browser moved to another step: Back, Forward, or an address typed by hand. */
function arrive({ state }) {
  if (guard?.pushed) return stay(state);
  traveling = false;
  scrolls[index] = scrollY;
  const address = parseRoute(location.hash);
  const samePlace = isHere(address);
  const typed = state === null;
  const here = state ?? { index: index + 1, from: current.path };
  index = here.index;
  if (typed) scrolls.length = index;
  if (typed && samePlace) here.layer = true; // another way of writing this page: nothing new to show
  closeLayer();
  if (here.layer || (!samePlace && isSpent(here, address))) {
    history.replaceState(here, '');
    return travelBack();
  }
  if (!samePlace) {
    const route = reachable(address);
    history.replaceState(here, '', `#${route.path}`);
    open(route);
    arriveAt(scrolls[index]);
  }
  goOn();
}

/** A step to pass over: that of a sheet that is gone, or that of a full screen with its script just before. */
function isSpent({ layer, from }, address) {
  if (layer) return true;
  return address.full && from !== null && isSamePage(parseRoute(`#${from}`), reachable(address));
}

/**
 * A full screen only opens with a tap: browsers allow no sound or microphone without one. Any other way leads to the
 * page it opens from.
 */
function reachable(route) {
  if (!route.full) return route;
  if (route.name === 'record') return parseRoute(route.id ? `#/script/${route.id}/ear` : '#/new');
  return parseRoute(`#${route.path.replace(/\/play$/, '')}`);
}

function followLink(event) {
  const link = event.target.closest('a[href^="#/"]');
  const newTab = event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey;
  if (!link || newTab || event.defaultPrevented) return;
  event.preventDefault();
  const route = parseRoute(link.hash);
  if ('back' in link.dataset) backTo(route.path);
  else if (isHere(route)) scrollToTop();
  else go(route.path);
}

function scrollToTop() {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
}

function open(route) {
  view?.leave?.();
  guard = null; // it was of the page that is left
  current = route;
  draw();
  view.el.classList.add('enter');
}

function arriveAt(scroll = 0) {
  scrollTo(0, scroll);
  if (!view.focus?.()) focusHeading();
}

function draw() {
  for (const cleanup of cleanups.splice(0)) cleanup();
  const { full } = current;
  const [shell, main, over, skip] = ['shell', 'main', 'full', 'skip'].map((id) => document.getElementById(id));
  document.documentElement.lang = getLang();
  skip.textContent = t('nav.skip');
  shell.hidden = full;
  skip.hidden = full;
  over.hidden = !full;
  hideToasts(full);
  drawNav(current);
  view = views[current.name].show(current);
  main.replaceChildren(...(full ? [] : [view.el]));
  over.replaceChildren(...(full ? [view.el] : []));
  setPageTitle(view.title);
}
