// Draws the icons of the installed app from its logo, web/img/icon.svg, with the installed Chrome.
// `npm run icons` writes them; `npm run precache` goes after it.

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const FOLDER = resolve(import.meta.dirname, '../web/img');
const CHROME = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' };

/** Computers show the first two as they are, so they have their corners cut. Phones cut the others themselves. */
const ICONS = [
  { file: 'icon-192.png', size: 192, corner: 0.2 },
  { file: 'icon-512.png', size: 512, corner: 0.2 },
  { file: 'icon-maskable-512.png', size: 512, corner: 0 },
  { file: 'apple-touch-icon.png', size: 180, corner: 0 },
];

const logo = await readFile(join(FOLDER, 'icon.svg'), 'base64');
const browser = await puppeteer.launch(CHROME);
try {
  const [page] = await browser.pages();
  for (const { file, size, corner } of ICONS) {
    await page.setViewport({ width: size, height: size });
    await page.setContent(
      `<style>body { margin: 0 } img { display: block; width: 100%; border-radius: ${corner * 100}% }</style>
      <img src="data:image/svg+xml;base64,${logo}">`,
    );
    await page.evaluate(() => document.querySelector('img').decode());
    await page.screenshot({ path: join(FOLDER, file), omitBackground: corner > 0 });
    console.log(file);
  }
} finally {
  await browser.close();
}
