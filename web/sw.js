// Keeps a copy of the app in the browser, so that it opens without a network. Every page is made of the files of one
// version: a new one is downloaded whole, waits until no window of the app is open, and enters the next time that it
// is opened. That is why there is no `skipWaiting` here, nor `clients.claim`.

importScripts('sw-files.js');

const { version, files } = self.REVERB_FILES;
// Caches belong to the whole site, which may have another copy of the app in another folder: the name says whose it is.
const PREFIX = `reverb-app-${new URL(registration.scope).pathname}-`;
const CACHE = PREFIX + version;
const PAUSE = 60_000;
/** The same file as index.html, at the address that people open. It is saved last: with it, the copy is whole. */
const START_PAGE = './';
const addressOf = (name) => new URL(name, location).href;
const addresses = new Set(files.map(addressOf));

addEventListener('install', (event) => event.waitUntil(keepApp()));
addEventListener('activate', (event) => event.waitUntil(deleteOldVersions()));
addEventListener('fetch', (event) => {
  const { method, url } = event.request;
  const address = url.split(/[?#]/)[0];
  if (method === 'GET' && addresses.has(address)) event.respondWith(answer(event, address));
});

/** If this fails, the browser drops this worker, the version there was goes on, and a later visit tries again. */
async function keepApp() {
  if (await isKept()) return; // the worker changed, not the files: they may be in use
  const downloaded = await download();
  try {
    const cache = await caches.open(CACHE);
    await Promise.all(downloaded.map(([name, response]) => cache.put(name, response)));
    await cache.put(START_PAGE, await cache.match('index.html'));
  } catch (error) {
    await caches.delete(CACHE); // no room for all of it
    throw error;
  }
}

async function isKept() {
  const found = await Promise.all([...addresses].map((address) => caches.match(address, { cacheName: CACHE })));
  return found.every(Boolean);
}

/** All the files but the start page, once it is sure that they are those of this version. */
async function download() {
  const names = files.filter((name) => name !== START_PAGE);
  const answers = await Promise.all(
    names.map(async (name) => {
      // The app may be in use meanwhile. And `same-origin`: a server can't send this to another address.
      const response = await fetch(name, { cache: 'reload', mode: 'same-origin', priority: 'low' });
      if (!response.ok) throw new Error(`${name}: ${response.status}`);
      return { name, headers: response.headers, content: await response.arrayBuffer() };
    }),
  );
  // Some may be from before or after: servers don't change all their files at once, and some answer with a page
  // that says there was an error as if it were the file.
  if ((await versionOf(answers)) !== version) throw new Error(`The files on the server are not those of ${version}`);

  // New answers: a page can't open with one that was redirected.
  return answers.map(({ name, headers, content }) => [name, new Response(content, { headers })]);
}

/** The same sum as in tools/precache.mjs. */
async function versionOf(answers) {
  const parts = answers.flatMap(({ name, content }) => {
    const bytes = sameEverywhere(new Uint8Array(content));
    return [`${name}\0${bytes.length}\0`, bytes];
  });
  const sum = await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer());
  const hex = Array.from(new Uint8Array(sum), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.slice(0, version.length);
}

/** Text without the line endings of Windows. */
function sameEverywhere(bytes) {
  const isText = !bytes.includes(0);
  return isText ? bytes.filter((byte, i) => byte !== 13 || bytes[i + 1] !== 10) : bytes;
}

async function deleteOldVersions() {
  // The others are not this worker's. After the beginning there must be only a version: the
  // name of a folder can begin with a dash.
  const isOurs = (name) => name.startsWith(PREFIX) && /^[0-9a-f]+$/.test(name.slice(PREFIX.length));
  const old = (await caches.keys()).filter((name) => isOurs(name) && name !== CACHE);
  await Promise.all(old.map((name) => caches.delete(name)));
}

/** The pages that came from the network. So do all their files, even if the copy is back before they are asked for. */
const fromNetwork = new Set();

/** From the copy. If the browser lost it, or can't read it, from the network as if there were no worker. */
async function answer(event, address) {
  const { request, clientId, resultingClientId } = event;
  // Reloading says here the page that goes away: the one that comes begins again.
  const goesOn = request.mode !== 'navigate' && fromNetwork.has(clientId);
  const kept = goesOn ? null : await readKept(address);
  if (kept) return kept;
  if (request.mode === 'navigate') fromNetwork.add(resultingClientId);
  event.waitUntil(keepAgain());
  // The browser may have some files of an earlier version of its own: it asks the server if they are still good.
  return fetch(request, { cache: 'no-cache' });
}

/** Nothing from a copy that is not whole: the browser may have closed in the middle of bringing it back. */
async function readKept(address) {
  try {
    const wanted = [addressOf(START_PAGE), address];
    const [start, kept] = await Promise.all(wanted.map((each) => caches.match(each, { cacheName: CACHE })));
    return start && kept;
  } catch {
    return null;
  }
}

let nextTry = 0;

/** Brings back what the browser lost. Opening a page asks for many files: only the first one starts it. */
async function keepAgain() {
  if (Date.now() < nextTry) return;
  nextTry = Infinity;
  await keepApp().catch(() => {}); // another day: the page has its files from the network
  nextTry = Date.now() + PAUSE;
}
