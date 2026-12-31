// The sheet where the buttons of a remote are taught one at a time and then tried, on a text that moves like the
// real one. It never says that a remote is connected: a page can't know.

import { on } from '../bus.js';
import { h, icon } from '../dom.js';
import { getLang, t } from '../i18n.js';
import { keyName } from '../input/keys.js';
import { setSetUp } from '../input/remote.js';
import { ACTIONS, MAIN_ACTIONS, actionOf, nameOf, taughtButtons, teach } from '../input/taught.js';
import { whileHere } from '../navigation.js';
import { Scroller } from '../prompter/scroller.js';
import { getRemote, isRemoteSaved, setRemote } from '../settings.js';
import { button } from './controls.js';
import { openSheet } from './sheet.js';
import { toastNow, undoToast } from './toast.js';

/** Milliseconds without a new button before offering help, and to read which one arrived. */
const HELP_AFTER = 8000;
const NEXT_AFTER = 700;

/** The text of the test is smaller and slower, and does not follow the settings. */
const TRY = { size: 24, speed: 12, marker: 0.36, step: 3, slowest: 3, fastest: 39 };

const DRAWINGS = { faster: 'plus', slower: 'minus' };

const hasRemote = () => Object.keys(taughtButtons()).length > 0;

/** What was taught, in a line. */
export function remoteSummary() {
  if (!hasRemote()) return t('remote.notSet');
  const taught = ACTIONS.filter((action) => nameOf(action));
  return taught.map((action) => `${t(`remote.${action}`)}: ${nameOf(action)}`).join(', ');
}

/** The button of the page of a script that opens the sheet. */
export function remoteLink() {
  const link = button('', { icon: 'remote', kind: 'text flush', key: 'remote', on: openRemoteSheet });
  const paint = () => link.lastChild.replaceWith(t(hasRemote() ? 'remote.linkSet' : 'remote.link'));
  paint();
  whileHere(on('remote', paint));
  return link;
}

export function openRemoteSheet() {
  const body = h('div', { class: 'remote' });
  let stop = () => {}; // what the step on screen left running
  let showAll = false; // the optional buttons too
  const sheet = openSheet({ title: t('remote.title'), body, onClose: () => stop() });
  if (hasRemote()) tryThem();
  else ask(MAIN_ACTIONS);

  /** Puts a step in place of the one before it. The focus is on no button: Enter may be the one being taught. */
  function show(parts, { focus, onStop }) {
    stop();
    stop = () => {
      setSetUp(null);
      onStop();
    };
    body.replaceChildren(...parts.filter(Boolean));
    body.parentElement.scrollTop = 0;
    focus.tabIndex = -1;
    focus.role = 'group';
    focus.setAttribute('aria-labelledby', 'remote-step');
    focus.dataset.key = 'remote-step'; // where the focus returns if this is drawn again
    focus.focus({ preventScroll: true });
  }

  /** Asks for the button of one of these actions, and then for the rest. */
  function ask(actions, position = 0) {
    const action = actions[position];
    if (!action) return tryThem();
    const alone = actions.length === 1;
    const next = () => ask(actions, position + 1);
    const drawing = drawRemote(action);
    const status = statusLine('dash', t('remote.waiting'));
    let learned = false;
    let arrived = false; // something did, that could not be used
    let timer;

    const pair = h('p', { class: 'small' }, t('remote.pair'));
    const tips = h('div', { class: 'tips', role: 'status' });
    tips.hidden = true;
    const help = button(t('remote.help'), {
      kind: 'text',
      on: () => {
        openTips();
        tips.scrollIntoView({ block: 'nearest' });
        question.focus({ preventScroll: true });
      },
    });
    const skip = button(t(alone ? 'common.cancel' : 'remote.skip'), { on: () => learned || next() });
    const question = h(
      'div',
      { class: 'ask' },
      !alone && h('p', { class: 'small dim' }, t('remote.step', { n: position + 1, total: actions.length })),
      h('p', null, t('remote.ask')),
      h('h3', { id: 'remote-step' }, t(`remote.${action}`)),
      h('p', { class: 'small dim' }, t(`remote.${action}.do`)),
      status.el,
    );

    function openTips() {
      clearTimeout(timer);
      const useful = arrived ? [3, 4, 5] : [1, 2, 3, 4, 5]; // it is on and paired
      tips.replaceChildren(
        h('b', null, t(arrived ? 'remote.help.still' : 'remote.help.title')),
        h('ol', { class: 'steps' }, useful.map((n) => h('li', null, h('span', null, t(`remote.tip${n}`))))),
      );
      tips.hidden = false;
      help.hidden = true;
      pair.hidden = true;
    }

    function waitForHelp() {
      clearTimeout(timer);
      timer = setTimeout(openTips, HELP_AFTER);
    }

    function warn(text) {
      const first = !arrived;
      arrived = true;
      status.say('alert', text, 'warn');
      if (tips.hidden) waitForHelp();
      else if (first) openTips(); // they said that nothing had arrived
    }

    function learn(id, typed) {
      if (learned) return;
      const other = actionOf(id);
      // One that is asked for later can be given away: it will get another.
      if (other && other !== action && actions.indexOf(other) <= position) {
        return warn(t('remote.same', { key: nameOf(other), action: t(`remote.${other}`) }));
      }
      learned = true;
      teach(action, id, typed);
      drawing.press(action);
      drawing.fill(action);
      status.say('check', t('remote.got', { key: nameOf(action) }), 'good');
      clearTimeout(timer);
      timer = setTimeout(next, NEXT_AFTER);
    }

    const parts = [
      pair,
      h('div', { class: 'with-drawing' }, drawing.el, question),
      !isRemoteSaved() && note('alert', 'error.notSaved', 'warn'),
      h('div', { class: 'pair' }, skip, help),
      tips,
    ];
    show(parts, { focus: question, onStop: () => clearTimeout(timer) });
    setSetUp({
      learn,
      refuse: (why) => learned || warn(t(`remote.${why}`)),
      released: drawing.release,
    });
    waitForHelp();
  }

  function tryThem() {
    const drawing = drawRemote();
    const status = statusLine('remote', t('remote.try.hint'));
    const stage = h('div', { class: 'stage' });
    const own = { size: TRY.size, speed: TRY.speed };
    const scroller = new Scroller(stage, { own, markerAt: TRY.marker });
    const test = h(
      'div',
      { class: 'ask try' },
      h('h3', { id: 'remote-step' }, t('remote.try')),
      h('div', { class: 'strip-try' }, stage),
      status.el,
    );
    const buttons = Object.values(taughtButtons());
    const optional = ACTIONS.filter((action) => !MAIN_ACTIONS.includes(action));
    const all = showAll || optional.some((action) => nameOf(action));

    const parts = [
      h('div', { class: 'with-drawing' }, drawing.el, test),
      h(
        'div',
        null,
        h('ul', { class: 'list' }, (all ? ACTIONS : MAIN_ACTIONS).map((action) => h('li', null, row(action)))),
        !all && button(t('remote.more'), { icon: 'plus', kind: 'text', on: showOptional }),
      ),
      buttons.some((id) => /\bF5$/.test(id)) && note('alert', 'remote.note.f5', 'warn'),
      buttons.some((id) => /Volume/.test(id)) && note('info', 'remote.note.volume'),
      !isRemoteSaved() && note('alert', 'error.notSaved', 'warn'),
      button(t('common.done'), { kind: 'primary', on: sheet.close }),
      h(
        'div',
        { class: 'pair' },
        button(t(hasRemote() ? 'remote.redo' : 'remote.setUp'), { icon: 'restart', on: () => ask(MAIN_ACTIONS) }),
        hasRemote() && button(t('remote.remove'), { icon: 'trash', on: remove }),
      ),
    ];
    // Another tab can change them, and so can the Undo of having removed them.
    const stopFollowing = on('remote', () => tryThem()); // not itself: the next one listens before this one stops
    show(parts, {
      focus: test,
      onStop() {
        stopFollowing();
        scroller.destroy();
      },
    });
    scroller.setText(t('remote.try.text'), getLang());
    setSetUp({
      actions: {
        toggle: () => scroller.toggle(),
        move: (direction, repeat) => scroller.push(direction, repeat),
        stop: (now) => scroller.release(now),
        speed: (direction) => {
          own.speed = Math.min(TRY.fastest, Math.max(TRY.slowest, own.speed + direction * TRY.step));
        },
        restart: () => scroller.restart(),
      },
      did(action, id, typed) {
        if (action) drawing.press(action);
        if (!id) return status.say('info', t('remote.unknown'));
        const key = keyName(id, typed);
        if (action) status.say('check', t('remote.try.did', { key, action: t(`remote.${action}`) }), 'good');
        else status.say('info', t('remote.try.none', { key }));
      },
      released: drawing.release,
    });
  }

  function showOptional() {
    showAll = true;
    tryThem();
  }

  /** An action and its button, to give it another one. */
  function row(action) {
    const name = t(`remote.${action}`);
    const key = nameOf(action);
    return h(
      'button',
      {
        type: 'button',
        class: 'line',
        'data-key': `remote-${action}`,
        // Not its name: whoever speaks to the device says what is written on the button.
        'aria-description': key ? t('remote.changeOf', { action: name, key }) : t('remote.addOf', { action: name }),
        onclick: () => ask([action]),
      },
      h('span', null, h('b', null, name)),
      key ? h('kbd', null, key) : h('span', { class: 'add' }, t('remote.add')),
      icon('go'),
    );
  }

  function remove() {
    const before = getRemote();
    sheet.close();
    setRemote({});
    undoToast(t('remote.removed'), {
      undo() {
        if (hasRemote()) return toastNow(t('remote.newKept')); // others were taught meanwhile
        setRemote(before);
        toastNow(t('toast.undone'));
      },
      expired() {},
    });
  }
}

/** What happened with the last button, said aloud too. */
function statusLine(drawing, text) {
  const el = h('p', { role: 'status' });
  const say = (drawing, text, kind = '') => {
    el.className = `note say ${kind}`.trim();
    el.replaceChildren(icon(drawing), h('span', null, text));
  };
  say(drawing, text);
  return { el, say };
}

function note(drawing, text, kind = '') {
  return h('p', { class: `note ${kind}`.trim() }, icon(drawing), h('span', null, t(text)));
}

/** A remote. The button that is asked for is lit, and each one goes down with the real one. */
function drawRemote(asked = null) {
  const keys = Object.fromEntries(
    ACTIONS.map((action) => [
      action,
      h(
        'i',
        { class: ['key', action, action === asked && 'asked', nameOf(action) && 'set'].filter(Boolean).join(' ') },
        icon(DRAWINGS[action] ?? action),
      ),
    ]),
  );
  const { up, toggle, down, slower, faster, restart } = keys;
  const release = () => Object.values(keys).forEach((key) => key.classList.remove('pressed'));
  return {
    el: h('div', { class: 'drawing', 'aria-hidden': 'true' }, up, toggle, down, h('span', null, slower, faster, restart)),
    release,
    press(action) {
      release();
      keys[action].classList.add('pressed');
    },
    fill: (action) => keys[action].classList.add('set'),
  };
}
