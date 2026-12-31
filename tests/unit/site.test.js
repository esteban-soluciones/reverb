// The website is one page for each language, written by hand. What one says the other has to say too.

import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const { repository: SOURCE } = JSON.parse(await readFile('package.json', 'utf8'));
const PAGES = { en: 'site/index.html', es: 'site/es/index.html' };
const [english, spanish] = await Promise.all(Object.values(PAGES).map((file) => readFile(file, 'utf8')));

/** What is written for people, or says which language it is. */
const WORDS = /^(lang|alt|aria-label|content|data-play|data-pause)$/;

/** Every tag with its attributes, without the words. A path is the one that it leads to from the top of the site. */
function skeleton(html, file) {
  return [...html.matchAll(/<(\/?[a-z][a-z0-9]*)([^>]*)>/g)].map(([, tag, rest]) => {
    const attributes = [...rest.matchAll(/([a-z-]+)(?:="([^"]*)")?/gi)].map(([, name, value]) => {
      if (WORDS.test(name) && !value.startsWith('default-src')) return name;
      if (!/^(href|src)$/.test(name) || /^(#|https:)/.test(value)) return `${name}=${value}`;
      return `${name}=${join(dirname(file), value).replaceAll('\\', '/').replace(/-(en|es)\.webp$/, '.webp')}`;
    });
    return `${tag} ${attributes.join(' ')}`;
  });
}

test('both languages have the same page', () => {
  // The link to the language that is being read is the one marked.
  const unmarked = (tags) => tags.map((tag) => tag.replace(' aria-current=page', ''));
  assert.deepEqual(unmarked(skeleton(spanish, PAGES.es)), unmarked(skeleton(english, PAGES.en)));
});

test('nothing is left in the other language', () => {
  const texts = (html) =>
    new Set([...html.slice(html.indexOf('<main')).matchAll(/>([^<>]{12,})</g)].map(([, text]) => text.trim()).filter(Boolean));
  const shared = [...texts(english)].filter((text) => texts(spanish).has(text));
  assert.deepEqual(shared, []);
  assert.match(english, /<html lang="en">/);
  assert.match(spanish, /<html lang="es">/);
});

test('the foot of the page says who makes Reverb, and where its code is', () => {
  const foot = (html) => html.slice(html.indexOf('<footer'));
  assert.match(foot(english), /A product by Luma Solutions/);
  assert.match(foot(spanish), /Un producto de Luma Solutions/);
  for (const html of [english, spanish]) assert.ok(foot(html).includes(`href="${SOURCE}"`));
});

for (const [lang, file] of Object.entries(PAGES)) {
  const html = lang === 'en' ? english : spanish;

  test(`everything that the ${lang} page asks for is there`, async () => {
    const paths = [...html.matchAll(/(?:href|src)="([^"#]+)"/g)].map(([, path]) => path);
    assert.ok(paths.length > 10);
    for (const path of paths) {
      if (path === SOURCE) continue;
      const target = join(dirname(file), path);
      if (target === join('site', 'app/')) continue; // the app, which is published there
      await access(path.endsWith('/') ? join(target, 'index.html') : target);
    }
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(html.includes(` id="${id}"`), `#${id} is nowhere`);
  });

  test(`the ${lang} page keeps the security policy whole`, () => {
    const [, policy] = html.match(/Content-Security-Policy" content="([^"]+)"/);
    assert.match(policy, /default-src 'none'/);
    assert.doesNotMatch(policy, /unsafe|https?:|\*/);
    assert.doesNotMatch(html, /\sstyle=|\son[a-z]+=|<style|<script(?![^>]*src=)/);
  });
}
