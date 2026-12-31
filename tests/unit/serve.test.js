import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { serve } from '../../tools/serve.mjs';

/** A folder with `site/` and `other/` to serve, and a file outside both. */
async function makeFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), 'reverb-serve-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  for (const name of ['site', 'other']) {
    await mkdir(join(folder, name, 'js'), { recursive: true });
    await writeFile(join(folder, name, 'index.html'), name);
    await writeFile(join(folder, name, 'js', 'app.js'), '');
    await writeFile(join(folder, name, 'my file.txt'), 'spaces');
  }
  await writeFile(join(folder, 'secret.txt'), 'secret');
  return folder;
}

async function start(t, options) {
  const server = await serve(options);
  t.after(() => server.close());
  return server;
}

/** The status of a path sent exactly as written: fetch() would tidy up the dots first. */
function rawStatus(url, path) {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(url);
    request({ hostname, port, path }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject).end();
  });
}

test('serves a folder under a subfolder, without caching', async (t) => {
  const { url } = await start(t, { root: join(await makeFolder(t), 'site') });
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/reverb\/$/);
  const page = await fetch(url);
  assert.equal(await page.text(), 'site');
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match((await fetch(`${url}js/app.js?v=1`)).headers.get('content-type'), /^text\/javascript/);
  assert.equal(await (await fetch(`${url}my%20file.txt`)).text(), 'spaces');
  assert.equal((await fetch(`${url}nothing.html`)).status, 404);
  assert.equal((await fetch(`${url}js`)).status, 404);
  assert.equal((await fetch(new URL('/', url))).status, 404);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
});

test('hangs other folders inside the first one', async (t) => {
  const folder = await makeFolder(t);
  await writeFile(join(folder, 'other', 'sw.js'), 'the real one');
  const { url } = await start(t, { root: join(folder, 'site'), inside: { 'app/': join(folder, 'other') } });
  assert.equal(await (await fetch(url)).text(), 'site');
  assert.equal(await (await fetch(`${url}app/`)).text(), 'other');
  assert.equal((await fetch(`${url}app/js/app.js`)).status, 200);
  assert.doesNotMatch(await (await fetch(`${url}app/sw.js`)).text(), /real/, 'it gets the empty worker too');
  assert.equal(await rawStatus(url, '/reverb/app/../../secret.txt'), 404);
  assert.equal(await rawStatus(url, '/reverb/app/..%2fsite%2findex.html'), 404);
});

test('serves at the root of the address too', async (t) => {
  const { url } = await start(t, { root: join(await makeFolder(t), 'site'), base: '/' });
  assert.equal(await (await fetch(url)).text(), 'site');
  assert.equal((await fetch(`${url}js/app.js`)).status, 200);
});

test('never serves a file outside the folder', async (t) => {
  const { url } = await start(t, { root: join(await makeFolder(t), 'site') });
  for (const path of ['../secret.txt', '..%2fsecret.txt', '..%5csecret.txt', 'js/../../secret.txt', '%2e%2e/secret.txt']) {
    assert.equal(await rawStatus(url, `/reverb/${path}`), 404, path);
  }
  assert.equal(await rawStatus(url, '/reverb/%E0%A4%A'), 400);
});

test('gives the worker of the app only when it is asked for', async (t) => {
  const root = join(await makeFolder(t), 'site');
  await writeFile(join(root, 'sw.js'), 'the real one');
  const read = async (options) => {
    const answer = await fetch(`${(await start(t, { root, ...options })).url}sw.js`);
    assert.match(answer.headers.get('content-type'), /^text\/javascript/);
    return answer.text();
  };
  assert.equal(await read({ worker: true }), 'the real one');
  assert.doesNotMatch(await read(), /the real one|fetch/);
  const mine = (request, response) => response.setHeader('content-type', 'text/javascript').end('mine');
  assert.equal(await read({ routes: { 'GET /reverb/sw.js': mine } }), 'mine');
});

test('answers routes, also when one of them fails', async (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const { url } = await start(t, {
    root: join(await makeFolder(t), 'site'),
    base: '/',
    routes: {
      'POST /api/result': async (request, response) => {
        let body = '';
        for await (const chunk of request) body += chunk;
        response.end(`got ${body}`);
      },
      'GET /api/broken': async () => {
        throw new Error('broken on purpose');
      },
    },
  });
  assert.equal(await (await fetch(`${url}api/result?x=1`, { method: 'POST', body: 'this' })).text(), 'got this');
  assert.equal((await fetch(`${url}api/broken`)).status, 500);
  assert.equal(logged.mock.callCount(), 1);
});

test('changes the folder without changing the address, and closes with connections open', async (t) => {
  const folder = await makeFolder(t);
  const server = await serve({ root: join(folder, 'site') });
  server.use(join(folder, 'other'));
  assert.equal(await (await fetch(server.url)).text(), 'other');
  const hanging = await serve({ routes: { 'GET /wait': () => {} } });
  const waiting = assert.rejects(fetch(new URL('/wait', hanging.url)));
  await new Promise((resolve) => setTimeout(resolve, 100));
  await hanging.close();
  await waiting;
  await server.close();
  await assert.rejects(fetch(server.url));
});
