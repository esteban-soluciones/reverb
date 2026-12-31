// Opens the app in the installed Chrome, and fails the test if anything in that browser had an
// error or tried to reach another address. Every browser test goes through here.

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';
import { serve } from '../../tools/serve.mjs';
import { FAKE_DEVICE, FAKE_MIC } from './audio-tools.js';

export const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
export const COMPUTER = { width: 1280, height: 800 };

export const CHROME = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' };

/** Puppeteer starts Chrome with these so that hidden tabs run at full speed. For a person they do not. */
const NOT_AS_USUAL = [
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

/** A mouse, also on a machine that has none: without it the app offers no floating window. */
const MOUSE =
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4';

/** Addresses that never leave the browser. Anything else must be the app's own. */
const INTERNAL = new Set(['about:', 'blob:', 'data:', 'chrome:', 'chrome-extension:', 'chrome-untrusted:', 'devtools:']);

/** The browser already reports service and shared workers; asking each page too would note them twice. */
const INSIDE_A_PAGE = [{ type: 'service_worker', exclude: true }, { type: 'shared_worker', exclude: true }, {}];

/**
 * Opens a page of the app in a browser of its own. All of it is closed and deleted when the test ends.
 *
 * @param {object} t the test
 * @param {object} [options]
 * @param {string} [options.root] folder to serve
 * @param {string} [options.base] where it is served
 * @param {object} [options.inside] other folders inside it, see tools/serve.mjs
 * @param {object} [options.routes] answers given by code, see tools/serve.mjs
 * @param {boolean} [options.worker] whether the app gets the worker that makes it work offline. Without it the page
 *   always shows the files on disk
 * @param {string[]} [options.args] more arguments for Chrome
 * @param {boolean} [options.asksForMic] the permission for the microphone is the browser's own, which a test can deny.
 *   Without it, it is always given. The microphone is the pretended one either way
 * @param {string} [options.profile] the `profile` of an earlier call, to find its saved data again. It
 *   needs the same `server` too: the browser keeps data by address, and the port is part of it
 * @param {object} [options.server] a server that is already running; `root`, `base`, `inside`,
 *   `routes` and `worker` are then ignored
 * @param {object} [options.size] PHONE or COMPUTER
 * @param {string} [options.path] what follows the base, such as `#/library`
 * @param {object[]} [options.scripts] scripts saved before the page opens
 * @param {object} [options.settings] settings saved before the page opens
 * @param {number} [options.patience] how long the app has to paint its page, in milliseconds
 * @returns `{page, browser, url, server, profile, problems}`. `problems` lists what will fail the
 *   test when it ends; a test that provokes one on purpose checks it and then empties the list
 */
export async function startApp(
  t,
  {
    root = 'web',
    base = '/reverb/',
    inside = {},
    routes = {},
    worker = false,
    args = [],
    asksForMic = false,
    profile = null,
    server = null,
    size = COMPUTER,
    path = '',
    scripts = [],
    settings = {},
    patience = 30_000,
  } = {},
) {
  if (!server) {
    server = await serve({ root, base, inside, routes, worker });
    atEnd(t, () => server.close());
  }
  if (!profile) {
    profile = await mkdtemp(join(tmpdir(), 'reverb-chrome-'));
    atEnd(t, () => deleteProfile(profile));
  }
  const { url } = server;

  const browser = await puppeteer.launch({
    ...CHROME,
    userDataDir: profile,
    defaultViewport: size,
    ignoreDefaultArgs: NOT_AS_USUAL,
    args: [
      '--screen-info={1920x1080}',
      MOUSE,
      // Nothing but the test server can be reached, whatever a page asks for.
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ...(asksForMic ? [FAKE_DEVICE] : FAKE_MIC), // no test can open the microphone of the computer
      ...(process.env.CI ? ['--no-sandbox'] : []),
      ...args,
    ],
  });
  const problems = [];
  let watcher;
  atEnd(t, async () => {
    await watcher?.settle();
    await browser.close();
    if (problems.length > 0) assert.fail(`The browser reported problems:\n${problems.join('\n')}`);
  });
  watcher = await watch(browser, new URL(url).origin, problems);

  const [page] = await browser.pages();
  if (scripts.length > 0 || Object.keys(settings).length > 0) await save(page, url, scripts, settings);
  await page.goto(url + path);
  // Now and then `goto` takes the end of the blank page for the end of this one. And the app draws its pages
  // once more when it has read the scripts. A page that is complete can still be empty: the app has not started, or
  // could not. The pages of some tests are not the app, and have no `#main`.
  const isPainted = (url) =>
    document.URL.startsWith(url) &&
    document.readyState === 'complete' &&
    document.getElementById('main')?.childElementCount !== 0 &&
    !document.querySelector('[aria-busy=true]');
  await page.waitForFunction(isPainted, { timeout: patience }, url).catch((cause) => {
    throw new Error(`The page did not open: ${cause.message}\n${problems.join('\n')}`, { cause });
  });
  // A page that shows no scripts does not wait for them, but the test that saved some will ask for them.
  if (scripts.length > 0) await page.evaluate(async () => void (await (await import('./js/store.js')).openStore()));
  // Until then the window is not the active one, and moving the focus sends no events.
  await page.bringToFront();
  return { page, browser, url, server, profile, problems };
}

/** Saves scripts and settings with the app's own modules, and leaves the app. */
async function save(page, url, scripts, settings) {
  await page.goto(url);
  await page.evaluate(
    async (url, scripts, settings) => {
      const { createScript, openStore } = await import(`${url}js/store.js`);
      const { setSetting } = await import(`${url}js/settings.js`);
      const opened = await openStore();
      if (opened !== 'ready') throw new Error(`The scripts of the test can't be saved: the store is "${opened}"`);
      for (const script of scripts) await createScript(script);
      for (const [name, value] of Object.entries(settings)) setSetting(name, value);
    },
    url,
    scripts,
    settings,
  );
  // Without this, going to a `#/...` path would not load the app again.
  await page.goto('about:blank');
}

/**
 * Notes in `problems` every error and every request to another address, in the whole browser: pages,
 * frames, popups, floating windows and workers. A page's own events miss service workers and second
 * windows, so this listens to each of them, held until it does so that their first request counts too.
 */
async function watch(browser, origin, problems) {
  const sessions = new Set();
  const starting = new Set();

  function checkAddress(address) {
    const { protocol, origin: target } = new URL(address);
    if (target !== origin && !INTERNAL.has(protocol)) problems.push(`request to another address: ${address}`);
  }

  /** Listens to what opens from here: windows and shared workers from the browser, the rest from each page. */
  function follow(session, filter) {
    session.on('sessionattached', (child) => {
      const start = listen(child).finally(() => starting.delete(start));
      starting.add(start);
    });
    return session.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
      filter,
    });
  }

  async function listen(session) {
    sessions.add(session);
    session.on('Network.requestWillBeSent', ({ request }) => checkAddress(request.url));
    session.on('Network.webSocketCreated', ({ url }) => checkAddress(url));
    session.on('Network.webTransportCreated', ({ url }) => checkAddress(url));
    session.on('Runtime.exceptionThrown', ({ exceptionDetails: { text, exception } }) => {
      problems.push(`page error: ${text} ${exception?.description ?? exception?.value ?? ''}`);
    });
    session.on('Runtime.consoleAPICalled', ({ type, args }) => {
      if (type !== 'error' && type !== 'assert') return;
      problems.push(`console error: ${args.map((arg) => arg.value ?? arg.description).join(' ')}`);
    });
    session.on('Log.entryAdded', ({ entry }) => {
      if (entry.level === 'error') problems.push(`console error: ${entry.text} ${entry.url ?? ''}`);
    });
    try {
      await Promise.all([
        session.send('Network.enable'),
        session.send('Runtime.enable'),
        session.send('Log.enable'),
        follow(session, INSIDE_A_PAGE),
        session.send('Runtime.runIfWaitingForDebugger'),
      ]);
    } catch (error) {
      // It may close before answering; anything else would leave it unwatched.
      if (!session.detached) problems.push(`could not watch the browser: ${error.message}`);
    }
  }

  /** One that starts can bring others, such as the frames of a window. */
  async function allStarted() {
    while (starting.size > 0) await Promise.all(starting);
  }

  await follow(await browser.target().createCDPSession());
  await allStarted();
  return {
    /** Waits for what already happened to be noted. */
    async settle() {
      await allStarted();
      const open = [...sessions].filter((session) => !session.detached);
      await Promise.allSettled(open.map((s) => s.send('Runtime.evaluate', { expression: '0' }, { timeout: 2000 })));
    },
  };
}

async function deleteProfile(profile) {
  try {
    // On Windows, Chrome holds its files for a moment after closing.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    console.warn(`Could not delete ${profile}: ${error.message}`);
  }
}

const endings = new WeakMap();

/** Like `t.after`, but last in, first out: a browser closes before its server and its profile go. */
function atEnd(t, ending) {
  if (!endings.has(t)) {
    const list = [];
    endings.set(t, list);
    t.after(async () => {
      const errors = [];
      for (const end of list.reverse()) await Promise.resolve().then(end).catch((error) => errors.push(error));
      if (errors.length > 0) throw errors[0];
    });
  }
  endings.get(t).push(ending);
}
