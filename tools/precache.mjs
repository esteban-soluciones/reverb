// The list of files that the app keeps to work without a network, with a version that changes when they do.
// `npm run precache` writes it.

import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { isCommand } from './command.mjs';

const PROJECT = resolve(import.meta.dirname, '..');
const LIST = 'sw-files.js';
/** The browser itself looks after the worker, and the worker brings its list. */
const NOT_KEPT = ['sw.js', LIST];
/** What macOS and Windows leave in folders, such as .DS_Store. It is not part of the app. */
const SYSTEM_FILE = /(^|\/)(\..*|thumbs\.db|desktop\.ini)$/i;
const START_PAGE = './'; // the address without a file name, which is the one people open

/**
 * @param {string} root the folder of the app, relative to the project
 * @returns {Promise<{version: string, files: string[]}>} the files as addresses relative to that folder, with the
 *   start page among them
 */
export async function listFiles(root) {
  const folder = resolve(PROJECT, root);
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((name) => !NOT_KEPT.includes(name) && !SYSTEM_FILE.test(name))
    .sort();

  // web/sw.js does the same sum with what it downloads.
  const hash = createHash('sha256');
  for (const name of names) {
    const content = sameEverywhere(await readFile(join(folder, name)));
    hash.update(`${name}\0${content.length}\0`).update(content);
  }
  return { version: hash.digest('hex').slice(0, 12), files: [START_PAGE, ...names].sort() };
}

/** Text with the line endings of Linux, as git keeps it: an editor on Windows may have written others. */
function sameEverywhere(content) {
  const isText = !content.includes(0);
  return isText ? Buffer.from(content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1') : content;
}

/** Writes the list into the folder, for the worker to load. */
export async function writeList(root) {
  const list = await listFiles(root);
  const code = `// Written by \`npm run precache\`.\nself.REVERB_FILES = ${JSON.stringify(list, null, 2)};\n`;
  await writeFile(join(resolve(PROJECT, root), LIST), code);
  return list;
}

// `npm run precache`
if (isCommand(import.meta.filename)) {
  const { version, files } = await writeList('web');
  console.log(`${files.length} files, version ${version}`);
}
