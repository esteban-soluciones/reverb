// What the page of a script has to follow it in your ear: its recording, to listen to it right there, and the way to
// film with it or to record it again. While two takes wait for a choice, that comes first.

import { on } from '../bus.js';
import { h, icon, returnFocus } from '../dom.js';
import { clock, spokenTime, t } from '../i18n.js';
import { ignoreSecondTap } from '../input/double-tap.js';
import { textChanged } from '../modes.js';
import { go, whileHere } from '../navigation.js';
import { openPlayer } from '../player.js';
import { canRecord } from '../recorder.js';
import { recordingsOf } from '../recordings.js';
import { getSettings } from '../settings.js';
import { getScript, StoreError } from '../store.js';
import { chooseTake } from '../undo.js';
import { audioFileButton, saveRecording } from './audio-files.js';
import { button } from './controls.js';
import { speedStepper } from './listening-speed.js';
import { remoteLink } from './remote-sheet.js';
import { toastNow } from './toast.js';
import { wavePicture } from './wave-picture.js';

const BARS = 72;
/** What an arrow moves the bar, in seconds; less in a short recording. */
const STEP = 5;
const DIRECTION = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };

/**
 * For a script that has a text or a recording. It has to be drawn again when its recordings are others.
 *
 * @param {Script} script
 * @returns {{setup: Node[], start: Node[], canStart: () => boolean, told: string[]}} `setup` is what can be seen and
 *   changed and `start` the main buttons; `told` are the recordings of which it says that they were cut
 */
export function earPanel(script) {
  const { current, waiting } = recordingsOf(script.id);
  if (current && waiting) return choice(script, current, waiting);
  const recording = current ?? waiting;
  return recording ? ready(script, recording) : none(script);
}

/**
 * The button that leads to record, for the first time or once more. Where the browser can't, the one to use an audio
 * that was recorded somewhere else.
 */
export function recordButton(script, action, kind, key) {
  if (canRecord() !== 'yes') return audioFileButton(script, { kind, key });
  return button(t(`action.${action}`), { icon: 'mic', kind, key, on: () => go(`/script/${script.id}/record`) });
}

function none(script) {
  const how =
    canRecord() === 'yes'
      ? [
          h('h2', null, t('ear.none.title')),
          h('p', null, t('ear.none.body')),
          audioFileButton(script, { kind: 'text flush' }),
        ]
      : [h('p', null, t('new.recordNeedsMic'))];
  return {
    setup: [...how, remoteLink()],
    start: [recordButton(script, 'record', 'primary big wide', 'start')],
    canStart: () => false,
    told: [],
  };
}

function ready(script, recording) {
  const player = openPlayer(recording, { onState: change, onTime: () => bar.show() });
  whileHere(() => player.destroy());

  const listen = listenButton(t('action.listen'), 'listen', () => player.toggle());
  const bar = soundBar(recording, player);
  const blocked = blockedNote();
  const start = button(t('action.start'), {
    icon: 'ear',
    kind: 'primary big wide',
    key: 'start',
    on: () => go(`/script/${script.id}/ear/play`),
  });
  const usual = [
    h('div', { class: 'player' }, h('b', null, t('ear.recording')), listen.el, bar.wave, bar.times),
    blocked,
    changedNote(script, recording),
    speedLine(recording.id, player),
    remoteLink(),
    ...hints(),
    recordButton(script, 'recordAgain', 'text flush', 'again'),
  ];

  function change(state) {
    if (state === 'broken') return giveUp();
    if (state === 'ended') player.seek(0); // to hear it again
    listen.paint(player.state === 'playing');
    blocked.hidden = state !== 'blocked';
    if (state === 'blocked') announce('ear.blockedListen');
    bar.show();
  }

  /** There is nothing to listen to nor to film with. */
  function giveUp() {
    const focused = document.activeElement;
    usual[0].replaceWith(note('alert', t('ear.cantPlay'), 'warn'));
    usual.forEach((each) => each.remove());
    start.replaceWith(recordButton(script, 'recordAgain', 'primary big wide', 'start'), saveButton(script, recording, 'wide'));
    announce('ear.cantPlay');
    if (!focused.isConnected) returnFocus(focused);
  }

  return {
    setup: [cutNote(recording), ...usual].filter(Boolean),
    start: [start],
    canStart: () => player.state !== 'broken',
    told: recording.cut ? [recording.id] : [],
  };
}

/** Two takes: which one to keep. It waits as long as it takes. */
function choice(script, current, waiting) {
  let choosing = false;
  let heard = null; // the player that was asked to play last

  /** Only one of them at a time. */
  function hear(player) {
    if (heard !== player) heard?.pause();
    heard = player;
    player.toggle();
  }

  async function choose(which) {
    if (choosing) return;
    choosing = true;
    ignoreSecondTap(); // it would land on Start, which takes the place of this button
    try {
      await chooseTake(script.id, which); // if it goes well, by then there is another panel
    } catch (error) {
      if (!(error instanceof StoreError)) throw error;
      toastNow(t(`error.${error.code}`));
    } finally {
      choosing = false;
    }
  }

  return {
    setup: [
      h('h2', null, t('take.title')),
      h('div', null, takeRow(script, waiting, 'New', hear), takeRow(script, current, 'Current', hear)),
    ],
    start: [
      button(t('take.useNew'), { kind: 'primary big wide', key: 'start', on: () => choose('new') }),
      button(t('take.keepCurrent'), { kind: 'wide', key: 'keep', on: () => choose('current') }),
    ],
    canStart: () => false,
    told: [waiting, current].filter(({ cut }) => cut).map(({ id }) => id),
  };
}

/** One of the two takes. Its sound is not read until somebody asks for it. */
function takeRow(script, recording, which, hear) {
  let player = null;
  whileHere(() => player?.destroy());
  const listen = listenButton(t(`take.listen${which}`), `listen-${which}`, () => {
    player ??= openPlayer(recording, { onState: change });
    hear(player);
  });
  const blocked = blockedNote();
  const name = t(`take.${which.toLowerCase()}`, { time: clock(recording.seconds) });
  const row = h('div', { class: 'take' }, h('b', null, name), listen.el, cutNote(recording), blocked);

  function change(state) {
    if (state === 'broken') {
      const save = saveButton(script, recording, 'text flush');
      const hadFocus = document.activeElement === listen.el;
      listen.el.remove();
      blocked.replaceWith(note('alert', t('ear.cantPlay'), 'warn'), save);
      announce('ear.cantPlay');
      if (hadFocus) save.focus({ preventScroll: true });
      return;
    }
    listen.paint(state === 'playing');
    blocked.hidden = state !== 'blocked';
    if (state === 'blocked') announce('ear.blockedListen');
  }

  return row;
}

/** Listen, and Pause while it plays. */
function listenButton(name, key, press) {
  const el = h('button', { type: 'button', class: 'round', 'data-key': key, onclick: press });
  const paint = (isPlaying) => {
    el.replaceChildren(icon(isPlaying ? 'pause' : 'play'));
    el.setAttribute('aria-label', isPlaying ? t('action.pause') : name);
  };
  paint(false);
  return { el, paint };
}

/** The wave, which is also the bar to move in the recording, and the times under it. */
function soundBar({ wave: volumes, seconds }, player) {
  const input = h('input', {
    type: 'range',
    min: 0,
    max: seconds,
    step: 'any',
    'aria-label': t('ear.position'),
    'data-key': 'position',
    oninput: () => jump(input.valueAsNumber),
    onkeydown: (event) => {
      const direction = DIRECTION[event.key];
      if (!direction || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      jump(player.position + direction * Math.min(STEP, seconds / 10));
    },
  });
  const wave = h('div', { class: 'wave' }, wavePicture(volumes, BARS), wavePicture(volumes, BARS, 'heard'), input);
  const now = h('span');
  const times = h('div', { class: 'times' }, now, h('span', null, clock(seconds)));
  const total = spokenTime(seconds);

  function jump(to) {
    player.seek(to);
    show();
  }

  function show() {
    const { position, canJump } = player;
    const isLoading = player.state === 'loading';
    input.hidden = !canJump;
    wave.hidden = !canJump && !isLoading;
    input.valueAsNumber = position;
    wave.style.setProperty('--heard', `${(position / seconds) * 100}%`);
    // The words change once a second, not in each frame.
    const time = isLoading ? t('common.loading') : clock(position);
    if (now.textContent === time) return;
    now.textContent = time;
    now.classList.toggle('late', isLoading);
    input.setAttribute('aria-valuetext', t('ear.positionValue', { time: spokenTime(position), total }));
  }

  show();
  return { wave, times, show };
}

function speedLine(id, player) {
  return h('div', { class: 'line' }, h('span', null, h('b', null, t('ear.speed'))), speedStepper(id, player));
}

/** What to know before filming; the first times, a bit more. */
function hints() {
  const { usedEar } = getSettings();
  const ready = t('ear.ready.hint');
  return [
    note('ear', usedEar ? ready : `${ready} ${t('ear.firstTime')}`),
    !usedEar && note('info', t('ear.otherCamera')),
  ].filter(Boolean);
}

/** It is there while the script has other words than the recording. */
function changedNote({ id }, recording) {
  const el = note('alert', t('ear.changed'), 'warn');
  const paint = () => {
    const script = getScript(id);
    el.hidden = !script || !textChanged(recording, script);
  };
  paint();
  whileHere(on('scripts', paint));
  return el;
}

function cutNote({ cut, seconds }) {
  return cut && note('alert', t('rec.interrupted', { time: clock(seconds) }), 'warn');
}

function blockedNote() {
  const el = note('alert', t('ear.blockedListen'), 'warn');
  el.hidden = true;
  return el;
}

function saveButton(script, recording, kind) {
  const save = () => saveRecording(script, recording);
  return button(t('action.saveRecording'), { icon: 'save', kind, key: `save-${recording.id}`, on: save });
}

function note(drawing, text, kind = '') {
  return h('p', { class: `note ${kind}`.trim() }, icon(drawing), h('span', null, text));
}

function announce(key) {
  document.getElementById('live').textContent = t(key);
}
