import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { setLang } from '../../web/js/i18n.js';
import {
  estimateOf,
  estimateSeconds,
  findScripts,
  guessLanguage,
  lastUsed,
  searchKey,
  shortened,
  titleFromText,
  wordCount,
} from '../../web/js/text.js';

const ES_30_WORDS =
  'Hola a todos y bienvenidos a un nuevo video. Hoy vamos a hablar de las luces que uso para grabar en casa, ' +
  'y de cómo elegir la primera sin gastar de más.';
const EN_30_WORDS =
  'Hello everyone and welcome to a new video. Today we are going to talk about the lights that I use to film ' +
  'at home, and how to pick your first one.';

test('estimates reading time from words', () => {
  assert.equal(wordCount('  Hola,  ¿cómo están? '), 3);
  assert.equal(wordCount(' \n '), 0);
  assert.equal(estimateSeconds(Array(24).fill('uno').join(' ')), 10);
  assert.equal(estimateSeconds('Hola'), 2);
});

test('makes a title from the first six words', () => {
  assert.equal(titleFromText('\n Hola a todos, hoy vamos a, hablar de luces.'), 'Hola a todos, hoy vamos a');
  assert.equal(titleFromText('   '), '');
});

test('search ignores case and accents', () => assert.equal(searchKey('Áéí ÑANDÚ'), 'aei nandu'));

test('guesses the language only from 20 words on', () => {
  assert.equal(guessLanguage('Hola a todos y bienvenidos'), null);
  assert.equal(guessLanguage(ES_30_WORDS), 'es');
  assert.equal(guessLanguage(EN_30_WORDS), 'en');
});

test('does not guess a language when nothing points to one', () => {
  assert.equal(guessLanguage(Array(30).fill('1234').join(' ')), null);
});

const s = (title, text = '', edited = 0) => ({ title, text, edited });
const words = (n) => Array(n).fill('uno').join(' ');
const titles = (list) => list.map(({ title }) => title);
/** All of them, the last edited first, but for what `options` says. */
const find = (list, options) =>
  findScripts(list, { query: '', sort: 'edited', filter: 'all', secondsOf: estimateOf, isRecorded: () => false, ...options });

afterEach(() => setLang('en'));

test('search ignores accents and puts title matches first', () => {
  const list = [s('Luces', 'la cámara'), s('Cámara nueva', '')];
  assert.deepEqual(titles(find(list, { query: 'camara' })), ['Cámara nueva', 'Luces']);
  assert.deepEqual(titles(find(list, { query: ' CÁMARA  nueva ' })), ['Cámara nueva']);
  assert.deepEqual(find(list, { query: 'micrófono' }), []);
});

test('a phrase is found across a line break, and never half in the title and half in the text', () => {
  const list = [s('Luces', 'hola a\n  todos')];
  assert.equal(find(list, { query: 'a todos' }).length, 1);
  assert.equal(find(list, { query: 'luces hola' }).length, 0);
});

test('title matches come first in every order, and each group keeps the order', () => {
  const list = [s('B', 'luz', 9), s('Luz b', words(5), 1), s('A', 'luz', 8), s('Luz a', words(50), 2)];
  assert.deepEqual(titles(find(list, { query: 'luz' })), ['Luz a', 'Luz b', 'B', 'A']);
  assert.deepEqual(titles(find(list, { query: 'luz', sort: 'title' })), ['Luz a', 'Luz b', 'A', 'B']);
  assert.deepEqual(titles(find(list, { query: 'luz', sort: 'length' })), ['Luz b', 'Luz a', 'B', 'A']);
});

test('shortest first uses the estimate', () => {
  const list = [s('B', words(50)), s('A', words(5))];
  assert.deepEqual(titles(find(list, { sort: 'length' })), ['A', 'B']);
});

test('shortest first uses the recording when there is one', () => {
  const list = [s('B', words(50)), s('A', words(5)), s('C', words(500))];
  const secondsOf = (script) => (script.title === 'C' ? 1 : estimateOf(script));
  assert.deepEqual(titles(find(list, { sort: 'length', secondsOf })), ['C', 'A', 'B']);
});

test('only the ones that are recorded, or only the ones that are not, also in a search', () => {
  const list = [s('Luces', '', 3), s('Cámara', 'con luces', 2), s('Sonido', '', 1), s('Más luces', '', 0)];
  const isRecorded = ({ title }) => title === 'Cámara' || title === 'Sonido';
  assert.deepEqual(titles(find(list, { filter: 'recorded', isRecorded })), ['Cámara', 'Sonido']);
  assert.deepEqual(titles(find(list, { filter: 'notRecorded', isRecorded })), ['Luces', 'Más luces']);
  assert.deepEqual(titles(find(list, { filter: 'recorded', query: 'luces', isRecorded })), ['Cámara']);
  assert.deepEqual(titles(find(list, { filter: 'notRecorded', query: 'luces', isRecorded })), ['Luces', 'Más luces']);
});

test('the last edited goes first, also between two of the same length', () => {
  const list = [s('A', '', 1), s('B', '', 3), s('C', '', 2)];
  assert.deepEqual(titles(find(list, { query: '  ' })), ['B', 'C', 'A']);
  assert.deepEqual(titles(find(list, { sort: 'length' })), ['B', 'C', 'A']);
  assert.deepEqual(titles(list), ['A', 'B', 'C'], 'the list it was given stays as it was');
});

test('a script without a title goes by the name it shows', () => {
  const list = [s('Zoom'), s(' '), s('Ábaco'), s('Video 10'), s('Video 9')];
  const inOrder = () => titles(find(list, { sort: 'title' }));
  assert.deepEqual(inOrder(), ['Ábaco', ' ', 'Video 9', 'Video 10', 'Zoom']);
  assert.equal(find(list, { query: 'untitled', sort: 'title' }).length, 1);
  setLang('es');
  assert.deepEqual(inOrder(), ['Ábaco', ' ', 'Video 9', 'Video 10', 'Zoom']);
  assert.equal(find(list, { query: 'untitled', sort: 'title' }).length, 0);
});

test('the marks that open a question do not count in the order', () => {
  const list = [s('Beta'), s('¿Zeta?'), s('¡Alfa!'), s('"Coma"')];
  assert.deepEqual(titles(find(list, { sort: 'title' })), ['¡Alfa!', 'Beta', '"Coma"', '¿Zeta?']);
});

test('spaces and marks inside a title do count, so that the names of one group stay together', () => {
  const list = [s('Lago'), s('La zona'), s('“La casa”'), s('Labor')];
  assert.deepEqual(titles(find(list, { sort: 'title' })), ['“La casa”', 'La zona', 'Labor', 'Lago']);
});

test('a title that is only marks keeps its place, before the letters', () => {
  const list = [s('Alfa'), s('¿¿¿'), s('...')];
  assert.equal(titles(find(list, { sort: 'title' })).at(-1), 'Alfa');
});

test('a long name is cut, and a short one is left as it is', () => {
  assert.equal(shortened('Luces'), 'Luces');
  assert.equal(shortened('a'.repeat(40)), 'a'.repeat(40));
  assert.equal(shortened(`${'a'.repeat(38)} ${'b'.repeat(30)}`), `${'a'.repeat(38)}…`);
  assert.equal(shortened('🎬'.repeat(41)), `${'🎬'.repeat(39)}…`);
});

test('the length and the search follow a text that changes', () => {
  const count = (text, query) => find([{ id: 'a', title: 'T', text, edited: 0 }], { query, sort: 'length' }).length;
  assert.equal(count('uno', 'uno'), 1);
  assert.equal(estimateOf({ id: 'a', text: 'uno' }), 2);
  assert.equal(count('dos', 'uno'), 0);
  assert.equal(count('dos', 'dos'), 1);
  assert.equal(estimateOf({ id: 'a', text: words(24) }), 10);
});

test('the last scripts are the ones opened or edited most recently', () => {
  const at = (title, opened, edited) => ({ title, opened, edited });
  const scripts = [at('a', 1, 1), at('b', 5, 2), at('c', 3, 9), at('d', 4, 4)];
  assert.deepEqual(lastUsed(scripts, 3).map(({ title }) => title), ['c', 'b', 'd']);
  assert.equal(scripts[0].title, 'a', 'the list it was given stays as it was');
});
