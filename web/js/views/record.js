// The full screen where a person records their voice: it asks for the microphone, counts down and records. What is
// recorded ends in a script, or thrown away on purpose with Undo; whatever fails, it is never lost by leaving. The
// microphone is off as soon as it stops or this screen is left, in any way.

import { keepScreenOn } from '../device.js';
import { focusHeading, h, icon } from '../dom.js';
import { extensionOf, safeName, saveFile } from '../files.js';
import { pauseFloating } from '../floating.js';
import { clock, getLang, spokenTime, t } from '../i18n.js';
import { ignoreSecondTap } from '../input/double-tap.js';
import { setActions } from '../input/remote.js';
import { isInstalled } from '../install.js';
import { backTo, currentRoute, guardExit, whileHere } from '../navigation.js';
import { openPlayer } from '../player.js';
import { startCountdown } from '../prompter/countdown.js';
import { readingBox } from '../prompter/reading-box.js';
import { eraseTake, MicError, openMic } from '../recorder.js';
import { autoTitle, getRecording, keepTake, leaveTake, SHORTEST, storedSeconds, whenPlaced } from '../recordings.js';
import { getSettings } from '../settings.js';
import { hasText } from '../status.js';
import { getScript, StoreError } from '../store.js';
import { nameOf } from '../text.js';
import { audioFileButton } from '../ui/audio-files.js';
import { button } from '../ui/controls.js';
import { openSheet } from '../ui/sheet.js';
import { toast, toastNow } from '../ui/toast.js';
import { discardTake } from '../undo.js';

const TEXT_SIZE = 25;
/** In seconds. Starting over asks from here on. */
const WORTH_ASKING = 10;
const BETWEEN_PAINTS = 100;

const ARROWS = { ArrowDown: 1, ArrowUp: -1 };

/** @param {{id: string | null}} route without a script, the recording gets one when it is saved */
export function show({ id }) {
  const title = t('rec.title');
  const script = id ? getScript(id) : null;
  let home = id ? `/script/${id}/ear` : '/new'; // where Exit leads

  // `asking` for the microphone, `counting`, `starting`, `recording`, `paused` by a question, `busy` with the take
  // after it, or `over`: there is a panel that says what happened.
  let phase = 'asking';
  let isHere = true;
  let recorder = null;
  let counting = null;
  let sheet = null;
  let player = null; // of a take without sound
  let endedBy = null; // why it ended, if nobody asked for it
  let unguard = () => {};
  let part = null; // what to do with the take of the panel if the person leaves

  const what = h('span', null, title);
  const time = h('span', { role: 'timer' });
  const mic = h('p', { class: 'mic' });
  const box = script && hasText(script) ? readingBox(script.text, script.lang, { size: TEXT_SIZE }) : null;
  const words =
    box?.el ?? h('div', { class: 'no-words' }, h('h2', null, t('rec.free.title')), h('p', null, t('rec.free.body')));
  const stage = h('div', { class: 'words' });
  const controls = h(
    'div',
    { class: 'transport' },
    h(
      'div',
      { class: 'row' },
      button(t('rec.startOver'), { icon: 'restart', kind: 'big', key: 'over', on: askToStartOver }),
      button(t('action.stop'), { icon: 'stop', kind: 'primary big wide', key: 'stop', on: stop }),
    ),
    h('p', { class: 'small dim only-wide' }, t('rec.stopHint')),
  );
  const body = h('div', { class: 'body' }, mic, stage, controls);
  const el = h(
    'div',
    { class: 'full rec', role: 'main' },
    h(
      'div',
      { class: 'strip' },
      h('h1', { class: 'sr' }, title),
      button(t('action.exit'), { icon: 'back', on: leave, key: 'exit' }),
      h('span', { class: 'live' }, h('i'), what, time),
    ),
    body,
  );

  /** @param {string} [doing] what it says at the top */
  function enter(next, doing = title) {
    phase = next;
    part = null;
    el.dataset.phase = next;
    body.inert = next === 'busy';
    what.textContent = doing;
    if (next === 'asking') stage.replaceChildren(h('p', { class: 'asking' }, icon('mic'), t('rec.asking')));
    else if ((next === 'counting' || next === 'starting') && !words.isConnected) stage.replaceChildren(words);
    // What was pressed is not there any more. While the page opens, the focus is not here yet.
    if ((next === 'asking' || next === 'counting') && el.isConnected) focusHeading();
  }

  const say = (text) => (document.getElementById('live').textContent = text);

  function work(doing) {
    enter('busy', doing);
    say(doing);
  }
  const save = () => work(t('edit.saving'));
  const wait = () => work(t('common.loading'));

  /** The browser asks before closing the tab, while there is something that is not saved. */
  const warn = (event) => {
    event.preventDefault();
    event.returnValue = true; // Chrome before 119 only looks at this
  };
  const letClose = () => removeEventListener('beforeunload', warn);

  function paint() {
    const seconds = Math.floor(recorder?.seconds ?? 0);
    const text = clock(seconds);
    if (time.textContent === text) return;
    time.textContent = text;
    time.setAttribute('aria-label', t('rec.elapsed', { time: spokenTime(seconds) }));
  }

  // ---- from the permission to the first sound ----

  async function begin() {
    enter('asking');
    endedBy = null;
    let opened;
    try {
      opened = await openMic();
    } catch (error) {
      if (!(error instanceof MicError)) throw error;
      if (isHere) refuse(error.code);
      return;
    }
    // The person may have left while the browser was asking.
    if (!isHere) return opened.close();
    recorder = opened;
    recorder.onEnd = (why) => {
      endedBy = why;
      finish();
    };
    const { isEarbuds, micName } = recorder;
    mic.classList.toggle('warn', isEarbuds);
    mic.replaceChildren(
      icon(isEarbuds ? 'alert' : 'mic'),
      h('span', null, isEarbuds ? t('rec.mic.bluetooth') : t('rec.mic', { name: micName ?? t('rec.mic.default') })),
    );
    paint();
    count(start);
  }

  function count(next) {
    const { countdown } = getSettings();
    if (countdown === 0) return next();
    enter('counting');
    counting = startCountdown(body, countdown, () => {
      counting = null;
      ignoreSecondTap(); // it would land on Stop or on Start over
      next();
    });
  }

  async function start() {
    enter('starting');
    unguard = guardExit(leave);
    addEventListener('beforeunload', warn);
    try {
      await recorder.start({ script: script?.id ?? null, text: script?.text ?? '', lang: script?.lang ?? getLang() });
    } catch (error) {
      if (!isExpected(error)) throw error;
      if (phase === 'starting') refuse(error.code);
      return;
    }
    record();
  }

  function record() {
    if (phase !== 'starting') return; // it ended, or the person left, in the meantime
    paint(); // the time of the one before is not seen
    enter('recording');
    say(title);
  }

  // ---- starting over ----

  function askToStartOver() {
    if (phase !== 'recording') return;
    if (recorder.seconds < WORTH_ASKING) return startOver();
    pauseAndAsk(t('rec.startOver.title'), t('rec.startOver.body', { time: clock(Math.floor(recorder.seconds)) }), [
      button(t('rec.startOver'), { kind: 'primary big', on: startOver }),
      button(t('rec.leave.keep'), { on: () => sheet.close() }),
    ]);
  }

  /** The take that is there goes when the next one begins: until then it can still be brought back. */
  function startOver() {
    ignoreSecondTap(); // it would skip the countdown
    recorder.pause();
    phase = 'counting'; // so that the sheet does not go on with the old one when it closes
    sheet?.close();
    if (box) box.el.scrollTop = 0; // it is read from the beginning
    count(async () => {
      enter('starting');
      try {
        await recorder.startOver();
      } catch (error) {
        if (!isExpected(error)) throw error;
        if (phase === 'starting') await missTheNext(error);
        return;
      }
      record();
    });
  }

  /** It could not start over. The first take may still be there. */
  async function missTheNext(error) {
    const { id: take } = await recorder.stop();
    if (phase !== 'starting') return;
    if (!take) return refuse(error.code);
    if (error instanceof MicError) {
      endedBy = 'interrupted';
      return finish();
    }
    stick(error, take, () => replace(take));
  }

  /** Deletes a take and records another. */
  async function replace(take, partWith) {
    wait();
    player?.destroy();
    try {
      await eraseTake(take);
    } catch (error) {
      if (!isExpected(error)) throw error;
      return stick(error, take, () => replace(take, partWith), partWith);
    }
    if (isHere) begin();
  }

  // ---- ending ----

  /** In the first second it does nothing: it is the second press of the one that skipped the countdown. */
  function stop() {
    if (phase === 'recording' && recorder.seconds >= SHORTEST) finish();
  }

  /** Ends the recording, whoever asked for it, and gives the take its place. */
  async function finish() {
    if (phase === 'busy' || phase === 'over') return;
    const ending = end();
    save();
    const { take, seconds, silent } = await ending;
    if (!take) return refuse('noMic');
    if (endedBy === 'unsaved') return keepWhatFits(take);
    if (seconds < SHORTEST) return showCutShort(take);
    if (silent) return showSilent(take, seconds);
    await keep(take);
  }

  /** The microphone is off at once. It may take some seconds, after an interruption, to know how long the take is. */
  async function end() {
    counting?.cancel();
    counting = null;
    wait(); // before closing the sheet, that would go on recording
    sheet?.close();
    unguard();
    const { id: take, ...rest } = await recorder.stop();
    return { take, ...rest };
  }

  async function keep(take) {
    const cut = endedBy === 'interrupted';
    let kept;
    try {
      kept = await keepTake(take, { cut });
    } catch (error) {
      if (!isExpected(error)) throw error;
      return stick(error, take, () => {
        save();
        keep(take);
      });
    }
    letClose();
    if (isHere) backTo(`/script/${kept.script}/ear`);
    if (!cut && !kept.waiting) toast(t('toast.recordingSaved'));
  }

  /**
   * The end of it could not be stored. What could is kept, and the whole is offered as a file: that is what matters,
   * also if the rest could not get its place.
   */
  async function keepWhatFits(take) {
    const { savedSeconds, unsavedCode } = recorder;
    let isKept = false;
    if (savedSeconds > 0) {
      try {
        home = `/script/${(await keepTake(take, { cut: true })).script}/ear`;
        isKept = true;
      } catch (error) {
        if (!isExpected(error)) throw error;
      }
    }
    if (!isHere) {
      if (!isKept) return leaveBehind(take);
      const { name, id: shown, mode } = currentRoute();
      if (name === 'script' && mode === 'ear' && shown === getRecording(take)?.script) return; // it has a note there
      return toast(t('rec.interrupted', { time: clock(storedSeconds(take)) }));
    }
    const isStuck = savedSeconds > 0 && !isKept;
    const again = () => {
      save();
      keepWhatFits(take);
    };
    showPanel('alert', null, t(unsavedCode === 'space' ? 'rec.space' : 'rec.unsaved'), [
      saveButton('primary big'),
      isStuck && button(t('common.tryAgain'), { icon: 'restart', on: again }),
    ]);
    if (!isKept) part = () => letBe(take);
  }

  /** Lets go of a take that has no place: it gets one as soon as it can be stored. */
  function letBe(take) {
    return leaveTake(take, { isPart: recorder.unsavedCode !== null });
  }

  /** The same without a screen to say it on. If some of it is stored, the line of the page or its script says it. */
  async function leaveBehind(take) {
    const { seconds } = recorder;
    await letBe(take);
    if (seconds >= SHORTEST && storedSeconds(take) === 0) toastNow(t('error.recordingLost'));
  }

  // ---- leaving ----

  /** Exit, Esc and Back. */
  function leave() {
    const seconds = recorder?.seconds ?? 0;
    if (phase === 'recording' && seconds >= SHORTEST) return askToLeave();
    if (phase === 'counting' && seconds >= SHORTEST) return discard();
    letGo();
    unguard();
    backTo(home);
  }

  /** Whoever leaves did not say what to do with the take, if there is one: it is kept, unless it is almost nothing. */
  async function letGo() {
    if (!['counting', 'starting', 'recording', 'paused'].includes(phase)) return;
    counting?.cancel();
    counting = null;
    enter('busy');
    sheet?.close();
    const { id: take } = await recorder.stop();
    if (take) leaveBehind(take);
  }

  function askToLeave() {
    pauseAndAsk(t('rec.leave.title', { time: clock(Math.floor(recorder.seconds)) }), t('rec.leave.body'), [
      button(t('rec.leave.keep'), { kind: 'primary big', on: () => sheet.close() }),
      button(t('rec.leave.save'), { on: finish }),
      button(t('rec.leave.discard'), { kind: 'danger', on: discard }),
    ]);
  }

  /** Closing the sheet in any way goes on recording, unless what was chosen has moved on to something else. */
  function pauseAndAsk(question, explanation, buttons) {
    enter('paused');
    recorder.pause();
    box?.release(true);
    ignoreSecondTap();
    sheet = openSheet({
      title: question,
      body: [h('p', null, explanation), h('div', { class: 'acts' }, buttons)],
      onClose() {
        sheet = null;
        ignoreSecondTap();
        if (phase !== 'paused') return;
        recorder.resume();
        enter('recording');
      },
    });
  }

  async function discard() {
    const { take } = await end();
    await throwAway(take);
  }

  /** The screen stays until the take is out of sight: if it can't be, nothing has changed. */
  async function throwAway(take) {
    const isPart = recorder.unsavedCode !== null;
    try {
      if (recorder.savedSeconds > 0) await putAside(take, { cut: isPart });
      else await forget(take);
    } catch (error) {
      if (!isExpected(error)) throw error;
      if (!isHere) return keepAfterAll(take, { isPart });
      return stick(error, take, () => {
        wait();
        throwAway(take);
      });
    }
    letClose();
    if (isHere) backTo(home);
  }

  // ---- when something fails ----

  /** It could not record. Nothing was lost: there is no take. */
  function refuse(code) {
    if (!isHere) return;
    letClose();
    const again = (kind) => button(t('common.tryAgain'), { icon: 'restart', kind, on: begin });
    const retry = again('primary big');
    const useFile = (kind) =>
      audioFileButton(script, {
        kind,
        // While the file opened, the person may have tried again to record.
        arrive: (path) => {
          if (phase !== 'over') return false;
          backTo(path);
        },
        fail: (text) => (phase === 'over' ? explain(text) : toastNow(text)),
      });
    const explain = (text) => showPanel('alert', null, text, [useFile('primary big'), code !== 'secure' && again()]);
    if (code === 'secure') return showPanel('mic', null, t('error.secure'), [useFile('primary big')]);
    if (code === 'blocked') {
      const how = t(isInstalled() ? 'rec.blocked.installed' : 'rec.blocked.body');
      return showPanel('mic', t('rec.blocked.title'), how, [retry, useFile()]);
    }
    if (code === 'noMic') return showPanel('mic', t('rec.noMic.title'), t('rec.noMic.body'), [retry, useFile()]);
    showPanel('alert', null, t(`error.${code}`), [retry]);
  }

  /** Something ended it in the first second. */
  function showCutShort(take) {
    leaveTake(take);
    if (!isHere) return;
    letClose();
    const again = button(t('action.recordAgain'), { icon: 'mic', kind: 'primary big', on: begin });
    showPanel('alert', null, t('rec.cutShort'), [again]);
  }

  /** The database failed with a take in the hand. It is still there. */
  function stick(error, take, again, partWith = letBe) {
    if (!isHere) return partWith(take); // if it can't be kept now either, the line of the page says it
    showPanel('alert', null, t(`error.${error.code}`), [
      button(t('common.tryAgain'), { icon: 'restart', kind: 'primary big', on: again }),
      saveButton(),
    ]);
    part = () => partWith(take);
  }

  /** It is not saved over anything: that is up to the person. */
  function showSilent(take, seconds) {
    if (!isHere) return throwAwayBehind(take);
    letClose();
    const listen = button('', { on: () => player.toggle() });
    const paintListen = () => {
      const isPlaying = player?.state === 'playing';
      listen.replaceChildren(icon(isPlaying ? 'pause' : 'play'), t(isPlaying ? 'action.pause' : 'action.listen'));
    };
    paintListen();
    player = openPlayer({ id: take, seconds, speed: 1 }, { onState: paintListen });
    showPanel('alert', t('rec.silent.title'), t('rec.silent.body'), [
      button(t('action.recordAgain'), { icon: 'mic', kind: 'primary big', on: () => replace(take, throwAwayBehind) }),
      listen,
    ]);
    part = () => throwAwayBehind(take);
  }

  /** In the place of the text and of the buttons. Exit is where it always is. */
  function showPanel(drawing, heading, text, buttons) {
    unguard();
    enter('over');
    ignoreSecondTap();
    const panel = h(
      'div',
      { class: 'trouble', role: 'group', 'aria-label': [heading, text].filter(Boolean).join('. '), tabindex: -1 },
      icon(drawing),
      heading && h('h2', null, heading),
      h('p', null, text),
      h('div', { class: 'acts' }, buttons),
    );
    stage.replaceChildren(panel);
    panel.focus({ preventScroll: true }); // not on a button: a second press would choose without having read
  }

  /** All that was recorded, also what could not be stored. */
  function saveButton(kind) {
    const download = () => {
      const sound = recorder.file();
      const name = script ? nameOf(getScript(script.id) ?? script) : autoTitle(Date.now());
      saveFile(sound, `${safeName(name)}.${extensionOf(sound.type)}`);
      letClose();
    };
    return button(t('action.saveRecording'), { icon: 'save', kind, on: download });
  }

  // ---- the page ----

  function toggle() {
    if (counting) counting.skip();
    else stop();
  }

  function onKey(event) {
    const { key, repeat, target } = event;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Held on Exit, it would open the question and close it, over and over.
    if (key === 'Enter' && repeat) return event.preventDefault();
    if (key === 'Escape') {
      if (!repeat) leave();
    } else if (key === ' ') {
      if (target.closest?.('button')) return; // it presses it
      event.preventDefault();
      if (!repeat) toggle();
    } else if (key in ARROWS && box && phase === 'recording') {
      event.preventDefault();
      if (!repeat) box.push(ARROWS[key]);
    }
  }
  const onKeyUp = ({ key }) => key in ARROWS && box?.release();
  const onBlur = () => box?.release(true); // the key can come up in another window

  const listening = new AbortController();
  const { signal } = listening;
  document.addEventListener('keydown', onKey, { signal });
  document.addEventListener('keyup', onKeyUp, { signal });
  addEventListener('blur', onBlur, { signal });
  setActions({
    toggle,
    /** Only while there is something to read, and nothing over it. */
    get move() {
      return box && phase === 'recording' ? box.push : undefined;
    },
    stop: (now) => box?.release(now),
    // While it is saved it takes the presses, so that nothing else gets them. A panel has its own buttons.
    ready: () => !['asking', 'over'].includes(phase),
  });
  const painting = setInterval(paint, BETWEEN_PAINTS);

  ignoreSecondTap();
  pauseFloating();
  keepScreenOn(true);
  begin();

  whileHere(() => {
    isHere = false;
    listening.abort();
    clearInterval(painting);
    letGo(); // if something else opened another page
    recorder?.close();
    player?.destroy();
    box?.destroy();
    part?.();
    letClose();
    keepScreenOn(false);
    setActions(null);
    ignoreSecondTap();
  });
  return { title, el };
}

/** Throws a take away, with Undo. It ends when it is out of sight, and fails if it can't be. */
function putAside(take, { cut = false } = {}) {
  return new Promise((resolve, reject) => {
    let isAside = false;
    const onAside = () => {
      isAside = true;
      resolve();
    };
    discardTake(take, { cut, onAside }).catch((error) => (isAside ? reportError(error) : reject(error)));
  });
}

/** The same when there is no screen to stay on. If it can't be, the take is kept: it is not for this to lose it. */
async function throwAwayBehind(take) {
  try {
    await putAside(take);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    await keepAfterAll(take);
  }
}

/** Deletes a take that has nothing stored: there is nothing that Undo could bring back. */
async function forget(take) {
  try {
    await eraseTake(take);
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    leaveTake(take); // it is out of sight, and goes when it can
  }
  toast(t('toast.takeDiscarded'));
}

/** It could not be thrown away, and there is no screen to say it on. It is said when the take is where it says. */
async function keepAfterAll(take, options) {
  leaveTake(take, options);
  if (await whenPlaced(take)) toastNow(t('error.notDiscarded'));
}

function isExpected(error) {
  return error instanceof MicError || error instanceof StoreError;
}
