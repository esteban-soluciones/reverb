// The drawing of a sound: its volume from the beginning to the end.

import { resample } from '../wave.js';

const HEIGHT = 40;
const TALLEST = 18; // to each side of the middle
const PER_BAR = 4;

/**
 * @param {number[] | null} wave volumes that go from 0 to 1. Without them, a line
 * @param {number} bars how many are drawn
 * @param {string} [kind] more classes
 * @returns {SVGElement} it takes the size of what it is put in, and its colour is the `stroke` of `.voice`
 */
export function wavePicture(wave, bars, kind = '') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  const middle = HEIGHT / 2;
  const width = bars * PER_BAR;
  const bar = (volume, i) => {
    const size = (volume * TALLEST).toFixed(1);
    return `M${(i + 0.5) * PER_BAR} ${middle - size}v${size * 2}`;
  };
  svg.setAttribute('class', `voice ${kind}`.trim());
  svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', wave ? resample(wave, bars).map(bar).join('') : `M0 ${middle}H${width}`);
  path.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(path);
  return svg;
}
