// Puts together what is published: the website, with the app in the folder where its buttons look for it. Nothing is
// compiled. The pages only learn the address where they will be, which search engines and shared links need whole.
//
//   npm run pages -- _site https://someone.github.io/reverb

import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isCommand } from './command.mjs';

const PROJECT = resolve(import.meta.dirname, '..');
const PAGES = { en: '', es: 'es/' };
/** Before this line of each page. */
const PLACE = '  <link rel="icon"';

/**
 * @param {string} folder where to leave it. What was there is deleted
 * @param {string} address where it will be published, with or without the last '/'
 */
export async function buildPages(folder, address) {
  if (!/^https?:\/\/[^\s"'<>]+$/.test(address)) throw new Error(`This is not an address: ${address}`);
  const base = address.replace(/\/*$/, '/');

  await rm(folder, { recursive: true, force: true });
  await cp(join(PROJECT, 'site'), folder, { recursive: true });
  await cp(join(PROJECT, 'web'), join(folder, 'app'), { recursive: true });

  const others = Object.entries(PAGES).map(([lang, path]) => `<link rel="alternate" hreflang="${lang}" href="${base}${path}">`);
  for (const [lang, path] of Object.entries(PAGES)) {
    const file = join(folder, path, 'index.html');
    const html = await readFile(file, 'utf8');
    if (html.split(PLACE).length !== 2) throw new Error(`${file} has no place for its address`);
    const tags = [
      `<link rel="canonical" href="${base}${path}">`,
      ...others,
      `<meta property="og:url" content="${base}${path}">`,
      `<meta property="og:image" content="${base}img/share-${lang}.jpg">`,
      '<meta name="twitter:card" content="summary_large_image">',
    ];
    await writeFile(file, html.replace(PLACE, () => `${tags.map((tag) => `  ${tag}\n`).join('')}${PLACE}`));
  }
}

if (isCommand(import.meta.filename)) {
  const [folder, address = ''] = process.argv.slice(2);
  if (!folder) throw new Error('Say in which folder, and the address: npm run pages -- _site https://someone.github.io/reverb');
  await buildPages(resolve(folder), address);
  console.log(`${folder} is ready for ${address}`);
}
