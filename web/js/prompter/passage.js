// The text of a script laid out in paragraphs, and at what height each character of it is.

import { h } from '../dom.js';

export class Passage {
  #element;
  #text = '';
  #paragraphs = []; // `{element, text, start}`: `start` is where it begins in the whole text

  /** @param {HTMLElement} element what holds the paragraphs. It may be moved, scaled or turned over */
  constructor(element) {
    this.#element = element;
  }

  get text() {
    return this.#text;
  }

  fill(text) {
    // Spaces that would not be seen are left out, so that every character has its place on the screen.
    const lines = text.trimEnd().split('\n').map((line) => line.replace(/[ \t\r\f\v]+/g, ' ').trim());
    this.#text = lines.join('\n');
    const all = document.createDocumentFragment();
    let start = 0;
    this.#paragraphs = lines.map((line) => {
      const paragraph = { element: h('p', null, line), text: line, start };
      all.append(paragraph.element);
      start += line.length + 1;
      return paragraph;
    });
    this.#element.replaceChildren(all);
  }

  /** The first character of the line at a height, or of the next line if it falls between two. */
  characterAt(y, lineHeight) {
    const paragraph = this.#paragraphs[
      firstOf(this.#paragraphs.length, (i) => {
        const { offsetTop, offsetHeight } = this.#paragraphs[i].element;
        return offsetTop + offsetHeight > y;
      })
    ];
    const heightOf = this.#ruler();
    const within = firstOf(paragraph.text.length, (i) => heightOf(paragraph, i) + lineHeight / 2 > y);
    return paragraph.start + within;
  }

  /** The height of the middle of the line a character is in. */
  heightOf(character) {
    const next = firstOf(this.#paragraphs.length, (i) => this.#paragraphs[i].start > character);
    const paragraph = this.#paragraphs[next].start > character ? this.#paragraphs[next - 1] : this.#paragraphs[next];
    return this.#ruler()(paragraph, character - paragraph.start);
  }

  /** Measures characters from the top of the text, undoing whatever is done to all of it. */
  #ruler() {
    const box = this.#element.getBoundingClientRect();
    const scale = box.height / this.#element.offsetHeight || 1;
    const upsideDown = this.#element.closest('.flipped') !== null;
    const range = this.#element.ownerDocument.createRange();
    return ({ element, text }, index) => {
      // A space where a line breaks may take no place at all: the next character does.
      for (let i = index; i < text.length; i += 1) {
        range.setStart(element.firstChild, i);
        range.setEnd(element.firstChild, i + 1);
        const [rect] = range.getClientRects();
        if (!rect) continue;
        const middle = (rect.top + rect.bottom) / 2;
        return (upsideDown ? box.bottom - middle : middle - box.top) / scale;
      }
      return element.offsetTop + element.offsetHeight / 2;
    };
  }
}

/** The first number below `count` that passes, when all after it do too; the last one if none does. */
function firstOf(count, passes) {
  let low = 0;
  let high = Math.max(0, count - 1);
  while (low < high) {
    const middle = (low + high) >> 1;
    if (passes(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}
