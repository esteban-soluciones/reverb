import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const manifest = JSON.parse(await readFile('web/manifest.webmanifest', 'utf8'));
const page = await readFile('web/index.html', 'utf8');

/** Width and height, from the start of a PNG file. */
async function size(name) {
  const file = await readFile(`web/${name}`);
  assert.equal(file.toString('latin1', 1, 4), 'PNG', name);
  return `${file.readUInt32BE(16)}x${file.readUInt32BE(20)}`;
}

test('each icon exists and is as large as it says', async () => {
  for (const { src, sizes } of manifest.icons) assert.equal(await size(src), sizes, src);
  assert.equal(await size('img/apple-touch-icon.png'), '180x180');
});

test('there is an icon that Android can cut to its own shape, apart from the others', () => {
  assert.deepEqual(manifest.icons.map(({ purpose }) => purpose).sort(), ['any', 'any', 'maskable']);
});

test('no address leaves the folder of the app', () => {
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  for (const { src } of manifest.icons) assert.doesNotMatch(src, /^\/|:|\.\./);
});

test('the bar of the phone has the same color before and after the page opens', () => {
  assert.equal(manifest.theme_color, /name="theme-color" content="(.+?)"/.exec(page)[1]);
});
