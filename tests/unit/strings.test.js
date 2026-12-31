import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import en from '../../web/js/strings/en.js';
import es from '../../web/js/strings/es.js';

const placeholders = (text) => (text.match(/\{\w+\}/g) ?? []).sort();

test('both languages have the same keys and the same {placeholders}', () => {
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
  for (const key of Object.keys(en)) assert.deepEqual(placeholders(es[key]), placeholders(en[key]), key);
});

test('no text is empty or has a long dash', () => {
  for (const text of [...Object.values(en), ...Object.values(es)]) assert.match(text, /^[^—]+$/);
});

test('no text says that a remote is connected: a web page can not know', () => {
  for (const text of [...Object.values(en), ...Object.values(es)]) assert.doesNotMatch(text, /\bconnected|conectad[oa]/i);
});

/** What the code can ask for: texts between quotes and, where a template has a variable, anything. */
async function askedFor() {
  const files = (await readdir('web/js', { recursive: true })).filter((name) => name.endsWith('.js') && !name.startsWith('strings'));
  const code = (await Promise.all(files.map((name) => readFile(join('web/js', name), 'utf8')))).join('\n');
  const quoted = new Set(Array.from(code.matchAll(/'([\w.]+)'/g), ([, text]) => text));
  const templates = Array.from(code.matchAll(/`([a-z][\w.]*\$\{[^`]*)`/g), ([, text]) => {
    const parts = text.replace(/\$\{[^}]*\}/g, '*').split('*').map(RegExp.escape);
    return new RegExp(`^${parts.join('.+')}$`);
  });
  return (key) => quoted.has(key) || templates.some((template) => template.test(key));
}

test('every text is used', async () => {
  const isUsed = await askedFor();
  const names = Object.keys(en).map((key) => key.replace(/\.(one|other)$/, ''));
  assert.deepEqual([...new Set(names)].filter((name) => !isUsed(name)), []);
});

// The words go at an even pace while the recording plays: nobody knows where each sentence is.
test('no text promises that the words follow the voice', () => {
  const promises = [
    /follows? (my|your) voice|sig(ue|a) (mi|tu) voz/i,
    /(previous|next|this|change) sentence|frase (anterior|siguiente)|(esta|de) frase/i,
  ];
  for (const text of [...Object.values(en), ...Object.values(es)]) {
    for (const words of promises) assert.doesNotMatch(text, words);
  }
});
