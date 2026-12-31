// The volume of a recording, summed up in a few bars that go from 0 to 1. No browser objects here: Node tests import
// it.

/** The most bars that are kept. */
export const MOST_BARS = 144;
/** What stays below this all the time has nothing to hear. */
export const SILENCE = 0.003;

/** The volume of a sound whose length is not known yet, taken at regular times. */
export class Levels {
  #bars = [];
  #perBar = 1; // how many levels each bar sums up
  #inLast = 0; // how many the last one has, or 0 if it is complete
  #max = 0;

  add(peak) {
    this.#max = Math.max(this.#max, peak);
    if (this.#inLast > 0) {
      this.#bars.push(Math.max(this.#bars.pop(), peak));
    } else {
      if (this.#bars.length === MOST_BARS) {
        this.#bars = resample(this.#bars, MOST_BARS / 2);
        this.#perBar *= 2;
      }
      this.#bars.push(peak);
    }
    this.#inLast = (this.#inLast + 1) % this.#perBar;
  }

  bars() {
    return [...this.#bars];
  }

  get max() {
    return this.#max;
  }
}

/** Other bars for the same sound: each one is the loudest of its stretch. */
export function resample(values, count) {
  return Array.from({ length: count }, (_, i) => {
    const from = Math.floor((i * values.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * values.length) / count));
    let loudest = 0;
    for (let at = from; at < to && at < values.length; at += 1) loudest = Math.max(loudest, Math.abs(values[at]));
    return loudest;
  });
}

/** The bars of a sound. Its samples go to both sides of 0 and, once decoded, a bit past 1. */
export function peaksOf(samples, count) {
  return resample(samples, count).map((peak) => Math.min(peak, 1));
}
