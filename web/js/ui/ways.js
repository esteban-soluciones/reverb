// What each of the two modes is, in words and in a picture.

import { h } from '../dom.js';
import { t } from '../i18n.js';
import { go } from '../navigation.js';
import { practiceScript } from '../practice.js';
import { button } from './controls.js';

const MODES = ['ear', 'screen'];

/** In your ear, a voice and then the same one again: you hear a line and say it. On screen, lines that pass the marker. */
const PICTURES = {
  ear: `<path class="blue" d="${voiceAt(14, 27)}"/><path class="lit" d="${voiceAt(71, 65)}"/>`,
  screen:
    '<path class="far" d="M26 13H92M26 79H106"/><path class="lit" d="M26 35H112"/><path class="near" d="M26 57H98"/>' +
    '<path class="mark" d="M0 25.5 13 35 0 44.5z"/>',
};

function voiceAt(x, middle) {
  const bars = [5, 11, 8, 15, 10, 13, 7, 4];
  return bars.map((size, i) => `M${(x + i * 6.6).toFixed(1)} ${middle - size}v${size * 2}`).join('');
}

/**
 * The two modes explained.
 *
 * @param {object} [options]
 * @param {boolean} [options.tryIt] each one in its own panel, with a button that opens the practice script in it
 * @returns {HTMLElement}
 */
export function waysPanels({ tryIt = false } = {}) {
  if (!tryIt) return h('div', { class: 'panel' }, MODES.map((mode) => way(mode)));
  return h('div', { class: 'ways' }, MODES.map((mode) => h('div', { class: 'panel' }, way(mode, tryButton(mode)))));
}

function way(mode, action) {
  return h(
    'div',
    { class: 'way' },
    picture(mode),
    h('h3', null, t(`mode.${mode}`)),
    h('p', null, t(`mode.${mode}.desc`)),
    h('p', { class: 'when' }, t(`mode.${mode}.when`)),
    action,
  );
}

function tryButton(mode) {
  const open = async () => go(`/script/${(await practiceScript()).id}/${mode}`);
  return button(t('mode.tryPractice'), { kind: 'text flush', on: open, key: `try-${mode}` });
}

function picture(mode) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', `well picture ${mode}`);
  svg.setAttribute('viewBox', '0 0 132 92');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = PICTURES[mode];
  return svg;
}
