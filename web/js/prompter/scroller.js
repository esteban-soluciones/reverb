// The text that moves past a marker: the full screen, the preview and the floating window are this one.
//
// While it moves, each frame only changes a transform. The layout is read when something changes it. The column
// has its width in px, so when the window changes the text stays as it was until `#measure` runs: that is when
// it can still tell which words were at the marker.

import { on } from '../bus.js';
import { h } from '../dom.js';
import { getSettings } from '../settings.js';
import { columnEdges } from './edges.js';
import {
  LINE_HEIGHT,
  MARKER,
  PUSH_LINES,
  PX_PER_SPEED,
  column,
  pushedLines,
  secondsFor,
} from './motion.js';
import { Passage } from './passage.js';

/** After a longer pause between frames the text goes on from where it was, without a jump. */
const LONGEST_FRAME = 0.1;
/** Moving less than this is still a tap. */
const TAP_SLOP = 8;

const clamp = (value, max) => Math.min(max, Math.max(0, value));

/** Turns something over as the settings ask, for the glass. */
export function turnOver(element) {
  const { mirror, flip } = getSettings();
  element.classList.toggle('mirrored', mirror);
  element.classList.toggle('flipped', flip);
}

export class Scroller {
  #stage;
  #own;
  #markerAt;
  #win;
  #onState;
  #onTick;

  #copy = h('div', { class: 'copy' });
  #turn;
  #passage = new Passage(this.#copy);
  #settings = getSettings(); // kept here: reading them again in each frame would be too slow
  #observer;
  #ending = new AbortController();

  #position = 0; // px of text that have gone past the marker
  #length = 0;
  #lineHeight = 0; // 0 until it has been on screen
  #top = 0; // where the text begins when nothing has gone past
  #anchor = null; // `{character, lines}`: one at the marker, and how many lines past its middle the marker is
  #edge = 'start'; // it is at one, which needs no anchor: 'start', 'end' or null

  #playing = false;
  #ended = false;
  #held = false; // the finger has the text or an edge
  #push = null; // `{direction, lines, held}`: `lines` are the ones still to go
  #frame = 0;

  /**
   * @param {HTMLElement} stage what the text fills. What else is put on it is not part of the text
   * @param {object} [options]
   * @param {{size: number, speed: number}} [options.own] instead of the settings; then nothing is turned over
   * @param {boolean} [options.live] it answers to the wheel and the finger
   * @param {number | (() => number)} [options.markerAt] height of the marker: a share of the stage, or px
   * @param {Window} [options.win] the window the text is in. The frames of a tab nobody sees stop
   * @param {(state: 'play' | 'pause' | 'end') => void} [options.onState]
   * @param {() => void} [options.onTick] the place, the length or the speed changed
   */
  constructor(
    stage,
    { own = null, live = true, markerAt = MARKER, win = window, onState = () => {}, onTick = () => {} } = {},
  ) {
    this.#stage = stage;
    this.#own = own;
    this.#markerAt = markerAt;
    this.#win = win;
    this.#onState = onState;
    this.#onTick = onTick;

    const hold = (held) => (this.#held = held);
    this.#turn = h(
      'div',
      { class: 'turn' },
      h('div', { class: 'mask' }, this.#copy),
      h('i', { class: 'marker', 'aria-hidden': 'true' }),
      live && !own && columnEdges(stage, { win, hold }),
    );
    stage.append(this.#turn);
    if (live) this.#listen();

    // The text too: a font that arrives late changes its height.
    this.#observer = new win.ResizeObserver(() => this.#measure());
    this.#observer.observe(stage);
    this.#observer.observe(this.#copy);
    if (!own) this.#ending.signal.addEventListener('abort', on('settings', () => this.#follow()));
  }

  get position() {
    return this.#position;
  }

  /** The last line passes the marker too. 0 without text, or before it is on screen. */
  get length() {
    return this.#length;
  }

  get playing() {
    return this.#playing;
  }

  /** It got to the end by itself. */
  get ended() {
    return this.#ended;
  }

  /** The finger or the mouse has the text, or an edge of the column. */
  get held() {
    return this.#held;
  }

  /** Can be called again with an edited text: it keeps its place. Without any text it goes to the beginning. */
  setText(text, lang) {
    if (this.#destroyed) return;
    if (this.#lineHeight > 0) this.#remember();
    const { text: before } = this.#passage;
    this.#copy.lang = lang;
    this.#passage.fill(text);
    if (this.#anchor) this.#anchor.character = sameCharacter(before, this.#passage.text, this.#anchor.character);
    if (this.#edge === 'end') this.#edge = null; // there may be more text now
    const empty = this.#passage.text === '';
    if (empty) {
      this.#anchor = null;
      this.#edge = 'start';
    }
    this.#lay();
    if (empty) this.pause();
    if (this.#ended) this.seek(this.#position);
  }

  /** From the end, it begins again. */
  play() {
    if (this.#destroyed) return;
    this.#layFirst();
    if (this.#playing || this.#length === 0) return;
    if (this.#position >= this.#length) this.#moveTo(0);
    this.#ended = false;
    this.#playing = true;
    this.#run();
    this.#onState('play');
  }

  pause() {
    if (!this.#playing) return;
    this.#playing = false;
    this.#onState('pause');
  }

  toggle() {
    if (this.#playing) this.pause();
    else this.play();
  }

  /** To the beginning; it goes on if it was playing. */
  restart() {
    this.release(true);
    this.seek(0);
  }

  seek(px) {
    if (this.#destroyed) return;
    this.#layFirst();
    this.#moveTo(px);
    if (!this.#ended || this.#position >= this.#length) return;
    this.#ended = false;
    this.#onState('pause');
  }

  /**
   * Moves by hand with a button: three lines each press, and on and on until `release`. It neither plays nor
   * pauses.
   *
   * @param {1 | -1} direction 1 goes on in the text
   * @param {boolean} [repeat] the same press, sent again: it goes on, but does not add up
   */
  push(direction, repeat = false) {
    if (this.#destroyed) return;
    const pending = !repeat && this.#push?.direction === direction ? Math.max(0, this.#push.lines) : 0;
    this.#push = { direction, lines: pending + PUSH_LINES, held: true };
    this.#run();
  }

  /** The button came up: it finishes the three lines, or stops if they are done. `now` stops it anyway. */
  release(now = false) {
    if (!this.#push) return;
    this.#push.held = false;
    if (now || this.#push.lines <= 0) this.#push = null;
  }

  secondsLeft() {
    return secondsFor(this.#length - this.#position, this.#speed);
  }

  /** From here on it does nothing, whatever it is asked. */
  destroy() {
    this.#playing = false;
    this.#push = null;
    this.#win.cancelAnimationFrame(this.#frame);
    this.#observer.disconnect();
    this.#ending.abort();
    this.#turn.remove();
  }

  get #destroyed() {
    return this.#ending.signal.aborted;
  }

  get #speed() {
    return (this.#own ?? this.#settings).speed;
  }

  // ---- moving ----

  #run() {
    if (this.#frame) return;
    let last = null;
    const step = (now) => {
      this.#frame = 0;
      this.#advance(last === null ? 0 : Math.min((now - last) / 1000, LONGEST_FRAME));
      last = now;
      if (this.#playing || this.#push) this.#frame ||= this.#win.requestAnimationFrame(step);
    };
    this.#frame = this.#win.requestAnimationFrame(step);
  }

  #advance(seconds) {
    if (this.#push) this.#advancePush(seconds);
    else if (this.#playing && !this.#held) this.#moveTo(this.#position + this.#speed * PX_PER_SPEED * seconds);
    if (!this.#playing || this.#held || this.#position < this.#length) return;
    this.#playing = false;
    this.#push = null;
    this.#ended = true;
    this.#onState('end');
  }

  #advancePush(seconds) {
    const { direction, held } = this.#push;
    const moved = pushedLines(this.#push, seconds);
    this.#push.lines -= moved;
    this.seek(this.#position + direction * moved * this.#lineHeight);
    const atLimit = direction < 0 ? this.#position <= 0 : this.#position >= this.#length;
    if (this.#push && (atLimit || (!held && this.#push.lines <= 0))) this.#push = null;
  }

  #moveTo(px) {
    this.#position = clamp(px, this.#length);
    this.#render();
    this.#onTick();
  }

  #render() {
    this.#copy.style.transform = `translate3d(0, ${(this.#top - this.#position).toFixed(2)}px, 0)`;
  }

  // ---- measuring ----

  #follow() {
    this.#settings = getSettings();
    this.#measure();
  }

  /** What is asked right after it is put on the page, before the browser says that it has a size. */
  #layFirst() {
    if (this.#lineHeight === 0) this.#lay();
  }

  #measure() {
    if (this.#lineHeight > 0) this.#remember();
    this.#lay();
  }

  /** Lays the text out for the stage and the settings as they are now, with the same words at the marker. */
  #lay() {
    const { clientWidth, clientHeight } = this.#stage;
    if (clientWidth === 0) return; // not on screen yet
    const { size } = this.#own ?? this.#settings;
    const { left, width } = column(clientWidth, this.#own ? 100 : this.#settings.width);
    const marker = typeof this.#markerAt === 'function' ? this.#markerAt() : clientHeight * this.#markerAt;
    this.#lineHeight = size * LINE_HEIGHT;
    this.#top = marker - this.#lineHeight / 2;
    Object.assign(this.#copy.style, { left: `${left}px`, width: `${width}px`, fontSize: `${size}px` });
    this.#turn.style.setProperty('--marker', `${marker}px`);
    this.#turn.style.setProperty('--inset', `${left - column(clientWidth, 100).left}px`);
    this.#turn.style.setProperty('--start', `${left}px`);
    this.#turn.style.setProperty('--end', `${left + width}px`);
    if (!this.#own) turnOver(this.#turn);
    this.#length = this.#passage.text === '' ? 0 : this.#copy.offsetHeight;
    this.#moveTo(this.#rememberedPlace());
  }

  #rememberedPlace() {
    if (this.#edge === 'start' || !this.#anchor) return 0;
    if (this.#edge === 'end') return this.#length;
    const { character, lines } = this.#anchor;
    return this.#passage.heightOf(character) + (lines - 0.5) * this.#lineHeight;
  }

  /**
   * Notes what is at the marker, before the layout changes. While it is still the same line it keeps the
   * character it had: choosing again at each change would go back a little every time.
   */
  #remember() {
    if (this.#length === 0) return;
    this.#edge = this.#position === 0 ? 'start' : this.#position === this.#length ? 'end' : null;
    const y = this.#position + this.#lineHeight / 2;
    const linesPast = (character) => (y - this.#passage.heightOf(character)) / this.#lineHeight;
    const lines = this.#anchor && linesPast(this.#anchor.character);
    if (this.#anchor && Math.abs(lines) <= 0.5) {
      this.#anchor.lines = lines;
      return;
    }
    const character = this.#passage.characterAt(y, this.#lineHeight);
    this.#anchor = { character, lines: linesPast(character) };
  }

  // ---- the hand ----

  #listen() {
    let finger = null; // `{id, y, moved, ended}`: `ended` is whether the text had ended when it went down
    const { signal } = this.#ending;
    const listen = (type, listener) => this.#stage.addEventListener(type, listener, { signal, passive: false });
    const onText = ({ target }) => this.#turn.contains(target);

    listen('wheel', (event) => {
      if (event.ctrlKey || !onText(event)) return; // with Ctrl it is the browser's zoom
      event.preventDefault();
      const unit = [1, this.#lineHeight, this.#stage.clientHeight][event.deltaMode];
      this.seek(this.#position + event.deltaY * unit);
    });
    listen('pointerdown', (event) => {
      if (finger || event.button !== 0 || !onText(event)) return;
      finger = { id: event.pointerId, y: event.clientY, moved: false, ended: this.#ended };
      this.#stage.setPointerCapture(event.pointerId);
    });
    listen('pointermove', ({ pointerId, clientY }) => {
      if (pointerId !== finger?.id) return;
      const distance = finger.y - clientY;
      if (finger.moved) {
        this.seek(this.#position + (this.#turn.classList.contains('flipped') ? -distance : distance));
      } else if (Math.abs(distance) >= TAP_SLOP) {
        finger.moved = true;
        this.#held = true;
        this.release(true);
      } else return;
      finger.y = clientY;
    });
    const letGo = ({ pointerId, type }) => {
      if (pointerId !== finger?.id) return;
      // If the text ended under the finger, the tap was to pause it, not to begin again.
      const tapped = !finger.moved && type === 'pointerup' && finger.ended === this.#ended;
      finger = null;
      this.#held = false;
      if (tapped) this.toggle();
    };
    listen('pointerup', letGo);
    listen('pointercancel', letGo);
    // After a tap the browser sends a click, and the focus, to whatever is under the finger by then: a control
    // that was hidden, or what has just covered the text. This touch was for the text and is over.
    listen('touchend', (event) => {
      if (event.cancelable && onText(event)) event.preventDefault(); // after a drag it is not, and no click comes
    });
  }
}

/** Where a character is after an edit: what follows it did not change, or else what comes before. */
function sameCharacter(before, after, character) {
  const rest = before.slice(character);
  if (after.endsWith(rest)) return after.length - rest.length;
  return Math.min(character, Math.max(0, after.length - 1));
}
