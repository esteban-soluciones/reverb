// The floating window: the prompter beside the camera, for recording with a computer. Where the browser has the kind
// of window that stays above the other programs it is one of those; if not, an ordinary one.
//
// It runs no code of its own: this page draws it and moves it, with the clock of that window, because the one of a
// tab nobody sees slows down or stops. So the window can't stay behind when this page goes.

import { emit, on } from './bus.js';
import { isComputer, screenKeeper } from './device.js';
import { h } from './dom.js';
import { keepFilesOut } from './files.js';
import { getLang, t } from './i18n.js';
import { listenIn, setFloatingActions } from './input/remote.js';
import { moveSetting, obey, screenShortcut } from './input/shortcuts.js';
import { prompterConsole } from './prompter/console.js';
import { LINE_HEIGHT, MARKER } from './prompter/motion.js';
import { Scroller } from './prompter/scroller.js';
import { getSettings } from './settings.js';
import { getScript, refresh } from './store.js';
import { nameOf } from './text.js';

/** The style sheets of the page that the window needs. */
const STYLES = /\/css\/(base|prompter)\.css$/;

let floating = null; // the open one, as `drawIn` gives it
let opening = null;

/** Only on a computer: phones and tablets show one thing at a time, however big they are. */
export function canFloat() {
  return isComputer() && matchMedia('(hover: hover) and (pointer: fine)').matches;
}

/** The script that is in the window, or null if there is no window. */
export function floatingScript() {
  return floating?.id ?? null;
}

/**
 * Puts a script in the window, paused at its beginning. There is only one: if it is open, it changes its text.
 * To call when something is pressed, or the browser does not allow it.
 *
 * @returns {Promise<'open' | 'blocked'>}
 */
export async function openFloating(scriptId) {
  if (!floating) {
    opening ??= askForWindow().finally(() => (opening = null));
    const win = await opening;
    if (!win) return 'blocked';
    if (!getScript(scriptId)) {
      win.close(); // it was deleted meanwhile
      return 'open';
    }
    if (!floating) {
      floating = drawIn(win, scriptId);
      emit('floating');
    }
  }
  floating.show(scriptId);
  floating?.win.focus();
  return 'open';
}

export function closeFloating() {
  if (!floating) return;
  const { win, end } = floating;
  floating = null;
  end();
  win.close();
  emit('floating');
}

/** For the full screen, that takes its place. */
export function pauseFloating() {
  floating?.pause();
}

/** @returns {Promise<Window | null>} */
async function askForWindow() {
  const { floatWidth: width, floatHeight: height } = getSettings();
  if (window.documentPictureInPicture) {
    try {
      return await window.documentPictureInPicture.requestWindow({ width, height });
    } catch {
      // This browser has them and does not allow them here. It may allow an ordinary one.
    }
  }
  // At the top, in the middle: near the camera. The other kind does not let the page choose.
  const { availLeft = 0, availTop = 0, availWidth } = screen;
  const left = Math.max(availLeft, Math.round(availLeft + (availWidth - width) / 2));
  return window.open('', 'reverb-float', `popup,width=${width},height=${height},left=${left},top=${availTop}`);
}

/** Draws the prompter in a window that has just opened, and keeps it up to date until `end`. */
function drawIn(win, id) {
  const doc = win.document;
  const ending = new AbortController();
  const { signal } = ending;
  const heading = h('h1', { class: 'sr' });
  const stage = h('div', { class: 'stage' });
  const status = h('div', { class: 'sr', role: 'status' });
  const root = h('main', { class: 'float' }, heading, stage, status);
  const keepScreenOn = screenKeeper(win);
  let controls = null;
  let waiting = null; // the "Click to start" that covers the text
  let shown = null; // the script as it was last drawn

  function drawControls() {
    doc.documentElement.lang = getLang();
    controls?.destroy();
    controls?.el.remove();
    controls = prompterConsole(scroller, { compact: true, win });
    root.append(controls.el);
  }

  function waitForStart() {
    waiting?.remove();
    waiting = h(
      'button',
      { type: 'button', class: 'veil', onclick: () => scroller.play() },
      h('strong', null, t('float.ready')),
    );
    stage.append(waiting);
    controls.el.hidden = true;
  }

  function onState(state) {
    if (state === 'play') {
      waiting?.remove();
      waiting = null;
      controls.el.hidden = false;
    }
    status.textContent = state === 'end' ? t('end.title') : '';
    keepScreenOn(scroller.playing);
    controls.wake();
  }

  /** Takes what changed in the script. Without a script there is no window. */
  function follow() {
    const script = getScript(id);
    if (!script) return closeFloating();
    const before = shown;
    shown = script;
    nameIt();
    if (script.text !== before?.text || script.lang !== before.lang) scroller.setText(script.text, script.lang);
  }

  function nameIt() {
    const name = nameOf(shown);
    if (heading.textContent === name) return;
    heading.textContent = name;
    doc.title = t('app.docTitle', { page: name });
  }

  function onKey(event) {
    if (event.key === 'Escape') return closeFloating();
    controls.wake();
    const shortcut = screenShortcut(event);
    if (!shortcut) return;
    event.preventDefault();
    obey(shortcut, actions);
  }

  function move(direction, repeat) {
    controls.wake();
    scroller.push(direction, repeat);
  }

  const actions = {
    toggle: () => scroller.toggle(),
    /** Before it starts there is nothing to move. */
    get move() {
      return waiting ? undefined : move;
    },
    stop: (now) => scroller.release(now),
    speed: (direction) => moveSetting('speed', direction),
    restart() {
      controls.wake();
      scroller.restart();
    },
  };

  doc.adoptedStyleSheets = pageStyles().map((sheet) => copyOf(sheet, win));
  doc.body.replaceChildren(root);
  const scroller = new Scroller(stage, {
    win,
    // As in the full screen, but in a very low window the line being read is whole too.
    markerAt: () => Math.max(stage.clientHeight * MARKER, (getSettings().size * LINE_HEIGHT) / 2),
    onState,
  });
  drawControls();
  waitForStart();
  follow();
  bringFonts(win, signal);

  const untilTheEnd = (stop) => signal.addEventListener('abort', stop);
  untilTheEnd(() => {
    keepScreenOn(false);
    scroller.destroy();
    controls.destroy();
  });
  for (const type of ['pointermove', 'pointerdown', 'focusin']) root.addEventListener(type, () => controls.wake());
  untilTheEnd(listenIn(win));
  doc.addEventListener('keydown', onKey, { signal });
  keepFilesOut(win, signal);
  setFloatingActions(actions);
  untilTheEnd(() => setFloatingActions(null));
  // Whichever of the two goes, by its own button, with a reload or in any other way.
  for (const each of [win, window]) each.addEventListener('pagehide', closeFloating, { signal });
  untilTheEnd(on('scripts', follow));
  untilTheEnd(on('copied', ({ from, to }) => {
    if (from !== id) return;
    id = to; // what was written in this tab is there now
    emit('floating');
  }));
  untilTheEnd(on('lang', () => {
    drawControls();
    if (waiting) waitForStart();
    nameIt();
  }));
  untilTheEnd(followHiddenTab());

  return {
    win,
    get id() {
      return id;
    },
    show(next) {
      if (next === id) return;
      id = next;
      scroller.pause();
      scroller.restart();
      waitForStart();
      follow();
      emit('floating');
    },
    pause: () => scroller.pause(),
    end: () => ending.abort(),
  };
}

// What the window asked for by itself would go to the network even when the app opened without one: it is not a page of
// the app. So it gets what the page has already.

function pageStyles() {
  return [...document.styleSheets].filter(({ href }) => STYLES.test(href));
}

/** Without the fonts, whose addresses would be asked for from the window. */
function copyOf({ cssRules }, win) {
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync([...cssRules].filter((rule) => !isFont(rule)).map(({ cssText }) => cssText).join('\n'));
  return sheet;
}

function isFont(rule) {
  return rule instanceof CSSFontFaceRule;
}

/** Until they arrive, or if they don't, the text is in a font of the system. The scroller measures again by itself. */
function bringFonts(win, signal) {
  for (const { cssRules, href } of pageStyles()) {
    for (const { style } of [...cssRules].filter(isFont)) bringFont(win, signal, style, href);
  }
}

async function bringFont(win, signal, style, sheet) {
  const [, address] = style.getPropertyValue('src').match(/url\("(.+?)"\)/);
  try {
    const answer = await fetch(new URL(address, sheet), { signal });
    if (!answer.ok) return;
    const bytes = await answer.arrayBuffer();
    const weight = style.getPropertyValue('font-weight');
    win.document.fonts.add(await new win.FontFace(style.getPropertyValue('font-family'), bytes, { weight }).load());
  } catch {
    // There is no network, or the window closed first.
  }
}

/**
 * store.js leaves what other tabs change for when somebody looks at this one. The window is in sight all the same.
 *
 * @returns {() => void} how to stop
 */
function followHiddenTab() {
  const channel = new BroadcastChannel('reverb');
  channel.onmessage = () => {
    if (document.hidden) refresh();
  };
  return () => channel.close();
}
