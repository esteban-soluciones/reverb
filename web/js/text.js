// What the app works out from a script's text. No browser objects here: Node tests import it.

import { getLang, t } from './i18n.js';

const WORDS_PER_SECOND = 2.4;
const MINIMUM_SECONDS = 2;
const TITLE_WORDS = 6;
const WORDS_TO_GUESS_LANGUAGE = 20;
const LONGEST_NAME = 40;
/** What a title can open with and does not count to put it in order. */
const OPENING_MARKS = /^[¿¡"'“”‘’«»\s]+/;

// Everyday words that belong to one of the two languages and not to the other.
const COMMON_WORDS = {
  es: new Set(['que', 'de', 'la', 'el', 'en', 'y', 'los', 'las', 'un', 'una', 'para', 'con', 'por', 'es', 'del']),
  en: new Set(['the', 'and', 'to', 'of', 'is', 'you', 'in', 'for', 'it', 'that', 'with', 'this', 'are', 'my', 'on']),
};

function wordsOf(text) {
  return text.match(/\S+/g) ?? [];
}

export function wordCount(text) {
  return wordsOf(text).length;
}

/** How long the text takes to say, in whole seconds. */
export function estimateSeconds(text) {
  return Math.max(MINIMUM_SECONDS, Math.round(wordCount(text) / WORDS_PER_SECOND));
}

/** The first six words, without the punctuation left hanging at the end. */
export function titleFromText(text) {
  return wordsOf(text).slice(0, TITLE_WORDS).join(' ').replace(/[\s,;:.]+$/, '');
}

/** What a script is called on screen. */
export function nameOf({ title }) {
  return title.trim() || t('common.untitled');
}

/** The scripts that the person had open last, the most recent first. Writing in one counts as opening it. */
export function lastUsed(scripts, count) {
  const when = ({ opened, edited }) => Math.max(opened, edited);
  return scripts.toSorted((a, b) => when(b) - when(a)).slice(0, count);
}

/** A name that goes inside a message, cut so that the rest of the message can be seen. */
export function shortened(name) {
  const letters = [...name];
  if (letters.length <= LONGEST_NAME) return name;
  return `${letters.slice(0, LONGEST_NAME - 1).join('').trimEnd()}…`;
}

/** Text with one kind of line break, whatever program it comes from. */
export function plainBreaks(text) {
  return text.replace(/\r\n?/g, '\n');
}

/** Text as it is compared in a search: lower case, without accents. */
export function searchKey(text) {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** 'en' or 'es', or null when the text is too short or does not lean to either. */
export function guessLanguage(text) {
  const words = wordsOf(text.toLowerCase());
  if (words.length < WORDS_TO_GUESS_LANGUAGE) return null;
  let balance = 0;
  for (const word of words) {
    const letters = word.replace(/[^\p{L}]/gu, '');
    if (COMMON_WORDS.es.has(letters)) balance += 1;
    if (COMMON_WORDS.en.has(letters)) balance -= 1;
  }
  if (balance === 0) return null;
  return balance > 0 ? 'es' : 'en';
}

// What is slow to work out of a long text, by script: a search asks for it at every key.
let known = new Map();

/** `{text, seconds, words}`; the last two are only there once somebody needed them. `words` is the text to search in. */
function factsOf({ id, text }) {
  const facts = known.get(id);
  return facts?.text === text ? facts : { text, seconds: null, words: null };
}

/** Like `estimateSeconds`, for a script: only the first time if `findScripts` had it. */
export function estimateOf(script) {
  const facts = factsOf(script);
  return (facts.seconds ??= estimateSeconds(facts.text));
}

/**
 * The scripts that have `query` in the title or in the text, all of them if it is empty. Those that have it in
 * the title go first.
 *
 * @param {Script[]} scripts
 * @param {object} options
 * @param {string} options.query
 * @param {'edited' | 'title' | 'length'} options.sort the last edited, by title, or the shortest
 * @param {'all' | 'recorded' | 'notRecorded'} options.filter
 * @param {(script: Script) => number} options.secondsOf
 * @param {(script: Script) => boolean} options.isRecorded
 */
export function findScripts(scripts, { query, sort, filter, secondsOf, isRecorded }) {
  const wanted = inOneLine(searchKey(query)).trim();
  const byName = new Intl.Collator(getLang(), { numeric: true });
  const compare = {
    edited: () => 0,
    title: (a, b) => byName.compare(a.sortName, b.sortName),
    length: (a, b) => a.seconds - b.seconds,
  }[sort];
  known = new Map(scripts.map((script) => [script.id, factsOf(script)])); // without those that are gone
  const inText = (script) => {
    const facts = factsOf(script);
    return (facts.words ??= inOneLine(searchKey(facts.text))).includes(wanted);
  };
  return scripts
    .filter((script) => filter === 'all' || isRecorded(script) === (filter === 'recorded'))
    .map((script) => {
      const name = nameOf(script);
      const sortName = name.replace(OPENING_MARKS, '');
      const inTitle = inOneLine(searchKey(name)).includes(wanted);
      return { script, sortName, inTitle, seconds: sort === 'length' ? secondsOf(script) : null };
    })
    .filter(({ script, inTitle }) => inTitle || inText(script))
    .sort((a, b) => b.inTitle - a.inTitle || compare(a, b) || b.script.edited - a.script.edited)
    .map(({ script }) => script);
}

function inOneLine(text) {
  return text.replace(/\s+/g, ' ');
}
