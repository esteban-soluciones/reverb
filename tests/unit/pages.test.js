// What GitHub Pages publishes: the website with the app inside, knowing its own address.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { buildPages } from '../../tools/pages.mjs';

let folder;
const read = (name) => readFile(join(folder, name), 'utf8');

before(async () => {
  folder = await mkdtemp(join(tmpdir(), 'reverb-pages-'));
  await buildPages(folder, 'https://someone.example/reverb');
});
after(() => rm(folder, { recursive: true, force: true }));

test('the app goes inside, as it is', async () => {
  for (const name of ['index.html', 'sw.js', 'sw-files.js', 'manifest.webmanifest']) {
    assert.equal(await read(`app/${name}`), await readFile(join('web', name), 'utf8'), name);
  }
});

test('each page says its address, that of the other language, and its picture', async () => {
  for (const [file, address, picture] of [
    ['index.html', 'https://someone.example/reverb/', 'share-en.jpg'],
    ['es/index.html', 'https://someone.example/reverb/es/', 'share-es.jpg'],
  ]) {
    const html = await read(file);
    assert.ok(html.includes(`<link rel="canonical" href="${address}">`), file);
    assert.ok(html.includes('<link rel="alternate" hreflang="en" href="https://someone.example/reverb/">'), file);
    assert.ok(html.includes('<link rel="alternate" hreflang="es" href="https://someone.example/reverb/es/">'), file);
    assert.ok(html.includes(`<meta property="og:url" content="${address}">`), file);
    assert.ok(html.includes(`<meta property="og:image" content="https://someone.example/reverb/img/${picture}">`), file);
    assert.equal((await readFile(join(folder, 'img', picture))).toString('latin1', 6, 10), 'JFIF');
  }
});

test('an address that is not one is refused', async () => {
  for (const address of ['', 'reverb', 'ftp://someone.example/', 'https://someone.example/"><script>']) {
    await assert.rejects(buildPages(folder, address), /address/, address);
  }
});
