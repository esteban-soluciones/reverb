import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { listFiles, writeList } from '../../tools/precache.mjs';

/** A folder with these files, by path. */
async function folder(t, files) {
  const root = await mkdtemp(join(tmpdir(), 'reverb-precache-'));
  t.after(() => rm(root, { recursive: true }));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  return root;
}
const version = async (t, files) => (await listFiles(await folder(t, files))).version;

test('lists every file of the app, in the same order everywhere', async (t) => {
  const root = await folder(t, {
    'js/b.js': '',
    'js/views/a.js': '',
    'js/a.js': '',
    'js/B.js.txt': '',
    'js/ñ.js': '',
    'index.html': '',
    'sw.js': '',
    'sw-files.js': '',
    '.DS_Store': '',
    '.cache/x.js': '',
    'img/Thumbs.db': '',
    'desktop.ini': '',
  });
  const { files } = await listFiles(root);
  assert.deepEqual(files, ['./', 'index.html', 'js/B.js.txt', 'js/a.js', 'js/b.js', 'js/views/a.js', 'js/ñ.js']);
});

test('only the worker of the root is left out', async (t) => {
  const { files } = await listFiles(await folder(t, { 'js/sw.js': '' }));
  assert.deepEqual(files, ['./', 'js/sw.js']);
});

test('the version is the same for the same files, and another for any change', async (t) => {
  const first = await version(t, { 'a.js': 'one', 'b.js': 'two' });
  assert.match(first, /^[0-9a-f]{12}$/);
  assert.equal(await version(t, { 'b.js': 'two', 'a.js': 'one' }), first);
  const others = [
    { 'a.js': 'one', 'b.js': 'twO' },
    { 'a.js': 'one', 'c.js': 'two' },
    { 'a.js': 'onet', 'b.js': 'wo' },
    { 'a.js': 'oneb.jstwo' },
    { 'a.js': 'two', 'b.js': 'one' },
    { 'a.js': 'one' },
  ];
  const versions = await Promise.all(others.map((files) => version(t, files)));
  assert.equal(new Set([first, ...versions]).size, others.length + 1);
});

test('the worker and its list do not change the version', async (t) => {
  const plain = await version(t, { 'a.js': 'one' });
  assert.equal(await version(t, { 'a.js': 'one', 'sw.js': 'x', 'sw-files.js': 'y' }), plain);
});

test('the line endings of Windows do not change the version, but a byte of a picture does', async (t) => {
  assert.equal(await version(t, { 'a.js': 'ñ\r\ntwo\r\n' }), await version(t, { 'a.js': 'ñ\ntwo\n' }));
  const picture = (...bytes) => ({ 'a.png': Uint8Array.from([0x89, 0, ...bytes]) });
  assert.notEqual(await version(t, picture(13, 10)), await version(t, picture(10)));
});

test('writes a list that the worker can load', async (t) => {
  const root = await folder(t, { 'index.html': 'hello', "js/it's.js": '' });
  const written = await writeList(root);
  assert.deepEqual(written, await listFiles(root));
  const self = {};
  runInNewContext(await readFile(join(root, 'sw-files.js'), 'utf8'), { self });
  assert.deepEqual(JSON.parse(JSON.stringify(self.REVERB_FILES)), written);
});

test('the offline list is up to date', async () => {
  const self = {};
  runInNewContext(await readFile('web/sw-files.js', 'utf8'), { self });
  const kept = JSON.parse(JSON.stringify(self.REVERB_FILES));
  assert.deepEqual(kept, await listFiles('web'), 'a file of web/ changed since the list was written: npm run precache');
  for (const name of ['./', 'index.html', 'js/app.js', 'js/strings/es.js']) assert.ok(kept.files.includes(name), name);
});
