// A small web server for development and tests. What is published needs none: `web/` and `site/` are plain files.

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { isCommand } from './command.mjs';

const PROJECT = resolve(import.meta.dirname, '..');
const HOST = '127.0.0.1';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

/** The website, and the app where its buttons look for it. */
export const WEBSITE = { root: 'site', inside: { 'app/': 'web' } };

/**
 * What takes the place of the app's worker: it keeps nothing, so that the browser always shows the files on disk
 * and not a copy of how they were.
 */
const STAND_IN = "addEventListener('install', () => skipWaiting());\n";

/**
 * Serves a folder on this computer only.
 *
 * @param {object} [options]
 * @param {string} [options.root] folder to serve, relative to the project
 * @param {number} [options.port] 0 picks a free one
 * @param {string} [options.base] where the folder hangs from, starting and ending with '/'
 * @param {Object<string, string>} [options.inside] other folders that hang from it, by their path after the base:
 *   `{'app/': 'web'}`
 * @param {Object<string, (request, response) => any>} [options.routes] answers given by code, by method and
 *   full path: `{'POST /api/result': (request, response) => response.end()}`
 * @param {boolean} [options.worker] whether the app gets its real worker, the one that makes it work offline
 */
export async function serve({ root = 'web', port = 0, base = '/reverb/', inside = {}, routes = {}, worker = false } = {}) {
  let folder = resolve(PROJECT, root);

  async function answer(request, response) {
    response.setHeader('cache-control', 'no-store');
    const path = request.url.split('?')[0];
    const route = routes[`${request.method} ${path}`];
    if (route) return route(request, response);
    if (request.method !== 'GET' && request.method !== 'HEAD') return refuse(response, 405);

    let name;
    try {
      name = decodeURIComponent(path);
    } catch {
      return refuse(response, 400);
    }
    if (!name.startsWith(base)) return refuse(response, 404);
    name = name.slice(base.length);
    let from = folder;
    const hung = Object.keys(inside).find((path) => name.startsWith(path));
    if (hung) {
      name = name.slice(hung.length);
      from = resolve(PROJECT, inside[hung]);
    }
    if (!worker && name === 'sw.js') return response.setHeader('content-type', TYPES['.js']).end(STAND_IN);
    if (name === '' || name.endsWith('/')) name += 'index.html';

    const file = join(from, name);
    if (!isInside(from, file)) return refuse(response, 404);
    let content;
    try {
      content = await readFile(file);
    } catch {
      return refuse(response, 404);
    }
    response.setHeader('content-type', TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream');
    response.end(content);
  }

  const server = createServer((request, response) => {
    answer(request, response).catch((error) => {
      console.error(error);
      if (response.headersSent) response.destroy();
      else refuse(response, 500);
    });
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, HOST, done);
  });

  return {
    url: `http://${HOST}:${server.address().port}${base}`,
    /** Serves another folder from now on, at the same address. */
    use(newRoot) {
      folder = resolve(PROJECT, newRoot);
    },
    /** Stops, cutting the connections that are still open. */
    close() {
      return new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      });
    },
  };
}

function refuse(response, status) {
  response.writeHead(status, { 'content-type': TYPES['.txt'] }).end(`${status}\n`);
}

function isInside(folder, file) {
  const path = relative(folder, file);
  return !path.startsWith('..') && !isAbsolute(path);
}

// `npm start`, or `npm run site` for the website with the app inside, as they are published
if (isCommand(import.meta.filename)) {
  const { url } = await serve({ port: 8080, ...(process.argv[2] === 'site' && WEBSITE) });
  console.log(`Reverb is running at ${url} (Ctrl+C to stop)`);
}
