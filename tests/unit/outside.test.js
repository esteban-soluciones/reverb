// The security policy blocks requests to other addresses, but some things get around it or never reach it:
// a hint to connect early, a direct call between browsers. So nothing in web/ or site/ may even name another address.

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const FORBIDDEN =
  /preconnect|dns-prefetch|RTCPeerConnection|(?:https?|wss?):\/\/[^\s"'`<>)]*|(?:["'`=]|url\(\s*)\/\/[\w[$][^\s"'`<>)]*/gi;
/** A name that looks like an address: nobody visits it. */
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/** Where the code is: a link that people press. Nothing asks for it by itself. */
const { repository: SOURCE } = JSON.parse(await readFile('package.json', 'utf8'));

const foreign = (text) => (text.match(FORBIDDEN) ?? []).filter((found) => found !== SVG_NAMESPACE && found !== SOURCE);

for (const [folder, least] of [['web', 20], ['site', 8]]) {
  test(`nothing in ${folder}/ reaches for another address`, async () => {
    const names = await readdir(folder, { recursive: true });
    const files = names.filter((name) => /\.(html|js|css|svg|webmanifest)$/.test(name));
    assert.ok(files.length > least, `only ${files.length} files were read`);
    for (const name of files) assert.deepEqual(foreign(await readFile(join(folder, name), 'utf8')), [], name);
  });
}

test('the check sees what it has to see', () => {
  for (const text of [
    '<link rel="preconnect" href="x">',
    "link.rel = 'dns-prefetch'",
    'new RTCPeerConnection()',
    "fetch('https://example.com/a')",
    'url(http://example.com/a.png)',
    '<script src="//cdn.example/x.js"></script>',
    '<img src=//cdn.example/x.png>',
    'url( //cdn.example/x.png)',
    "@import '//cdn.example/x.css'",
    'import x from "//cdn.example/x.js"',
    'fetch(`//cdn.example/${name}`)',
    `<svg xmlns="${SVG_NAMESPACE}/extra">`,
    `fetch('${SOURCE}/file')`,
  ]) {
    assert.equal(foreign(text).length, 1, text);
  }
  for (const text of [`<svg xmlns="${SVG_NAMESPACE}">`, 'go(); // a comment', '//no space', 'const a = // why', "t('a'); //b"]) {
    assert.deepEqual(foreign(text), [], text);
  }
});
