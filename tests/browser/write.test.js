// Writing: New and Edit, driven with real keys, a real clipboard (headless Chrome has one of its own) and real
// files. What is typed must be there afterwards, whatever happens: closing at once, a full disk, another tab.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { aacFile, mp3File, saveRecording, toneFile, webmFile } from './audio-tools.js';
import { COMPUTER, PHONE, startApp } from './harness.js';
import { allStored, call, contents, create, failWrites, failWritesWhenOpening, inDatabase, leaveDrafts, openTab, purge, ready, stored, update } from './store-tools.js';

const ES_20_WORDS = 'Hola a todos y bienvenidos a un nuevo video. Hoy vamos a hablar de las luces que uso para grabar en casa.';
const EN_20_WORDS = 'Hello everyone and welcome to a new video. Today we are going to talk about the lights that I use at home.';

const sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));
const heading = (page) => page.$eval('main h1', (h1) => h1.textContent);
const address = (page) => page.evaluate(() => location.hash);
const value = (page, selector) => page.$eval(selector, (el) => el.value);
const state = (page) => page.$eval('.save', (el) => el.textContent);
const cursor = (page) => page.evaluate(() => [document.activeElement.id, document.activeElement.selectionStart]);
const drafts = (page) => page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('draft')).length);
const messages = (page) => page.$$eval('#toast .message', (all) => all.map((el) => el.textContent));
const alertText = (page) => page.$eval('main [role=alert]', (el) => el.textContent);

const waitForElement = (page, selector) => page.waitForSelector(selector, { timeout: 5000 });
const waitFor = (page, check, ...args) => page.waitForFunction(check, { timeout: 5000 }, ...args);
const waitForState = (page, text) => waitFor(page, (text) => document.querySelector('.save')?.textContent === text, text);
const waitForHeading = (page, text) => waitFor(page, (text) => document.querySelector('main h1')?.textContent === text, text);
const waitForValue = (page, selector, text) =>
  waitFor(page, (selector, text) => document.querySelector(selector)?.value === text, selector, text);
const waitForAddress = (page, hash) => waitFor(page, (hash) => location.hash === hash, hash);

async function press(page, ...keys) {
  for (const key of keys.slice(0, -1)) await page.keyboard.down(key);
  await page.keyboard.press(keys.at(-1));
  for (const key of keys.slice(0, -1).reverse()) await page.keyboard.up(key);
}

async function clickButton(page, text) {
  const button = await page.evaluateHandle(
    (text) => [...document.querySelectorAll('main button')].find((el) => el.textContent.startsWith(text) && el.checkVisibility()),
    text,
  );
  await button.click();
}

async function erase(page, selector) {
  await page.focus(selector);
  await press(page, 'Control', 'a');
  await press(page, 'Backspace');
}

/** Copies formatted text the way a person would from another page. */
async function copyRich(page) {
  await page.evaluate(() => {
    const source = document.createElement('div');
    source.id = 'source';
    source.contentEditable = 'true';
    source.innerHTML = '<h2>Un <b>título</b></h2><p>Precio &lt;b&gt;: 5 €</p>';
    document.body.append(source);
    source.focus();
  });
  await press(page, 'Control', 'a');
  await press(page, 'Control', 'c');
  await page.evaluate(() => document.getElementById('source').remove());
}
const RICH_AS_TEXT = /^Un título\n+Precio <b>: 5 €$/;

/** Opens Edit on a script that already exists. */
async function openEdit(t, fields, options = {}) {
  const app = await startApp(t, { scripts: [fields], path: '#/', ...options });
  const [{ id }] = await allStored(app.page);
  await app.page.evaluate((id) => (location.hash = `#/script/${id}/edit`), id);
  await waitForElement(app.page, '#f-text');
  return { ...app, id };
}

/** Writes files to a folder that goes when the test ends. Returns their paths. */
async function makeFiles(t, files) {
  const folder = await mkdtemp(join(tmpdir(), 'reverb-files-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const paths = [];
  for (const [name, content] of Object.entries(files)) {
    paths.push(join(folder, name));
    await writeFile(paths.at(-1), content);
  }
  return paths;
}

const chooseFile = async (page, path) => (await page.$('input[type=file]')).uploadFile(path);

// ---- New ----

test('New offers three ways to begin, and writing starts in the text, on a phone', async (t) => {
  const { page } = await startApp(t, { size: PHONE, path: '#/new' });
  const options = await page.$$eval('.opt', (all) => all.filter((el) => el.checkVisibility()).map((el) => el.querySelector('b').textContent));
  assert.deepEqual(options, ['Write or paste', 'Record now', 'Open a file']);
  await clickButton(page, 'Write or paste');
  assert.equal(await heading(page), 'Write your script');
  assert.deepEqual(await cursor(page), ['f-text', 0]);
  assert.equal(await state(page), '');
  await page.keyboard.type('Hola');
  await waitForState(page, 'Saved');
  const [script] = await allStored(page);
  assert.equal(await address(page), `#/script/${script.id}/edit`);
  assert.equal(script.text, 'Hola');
});

test('typing on New opens the editor with the same text and the cursor in place', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await page.click('#new-text');
  await page.keyboard.type(' \nHola a todos');
  assert.equal(await heading(page), 'Write your script');
  assert.equal(await value(page, '#f-text'), ' \nHola a todos');
  assert.deepEqual(await cursor(page), ['f-text', 14]);
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), [':  \nHola a todos']);
  await page.goBack();
  await waitForHeading(page, 'New script');
  assert.equal(await value(page, '#new-text'), '');
});

test('Ctrl + V on New starts a script, with only the text of what was copied', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await copyRich(page);
  await press(page, 'Control', 'v'); // no field has the focus
  await waitForElement(page, '#f-text');
  const text = await value(page, '#f-text');
  assert.match(text, RICH_AS_TEXT);
  assert.deepEqual(await cursor(page), ['f-text', text.length]);
  await waitForState(page, 'Saved');
  assert.deepEqual((await allStored(page)).map((script) => script.text), [text]);
});

test('pasting rich text keeps only the text', async (t) => {
  const { page } = await openEdit(t, { title: 'T', text: '' });
  await copyRich(page);
  await page.focus('#f-text');
  await press(page, 'Control', 'v');
  assert.match(await value(page, '#f-text'), RICH_AS_TEXT);
  assert.equal(await page.$('main b'), null);
});

test('dropping a .txt opens it', async (t) => {
  const [path] = await makeFiles(t, { 'Luces de estudio.txt': Buffer.from(ES_20_WORDS.replaceAll('. ', '.\r\nCañón. '), 'latin1') });
  const { page } = await startApp(t, { path: '#/new' });
  const session = await page.createCDPSession();
  const drag = (type) =>
    session.send('Input.dispatchDragEvent', { type, x: 1200, y: 700, data: { items: [], files: [path], dragOperationsMask: 1 } });
  await drag('dragEnter');
  await drag('dragOver');
  await waitFor(page, () => document.querySelector('main').textContent.includes('Drop the file to open it'));
  await drag('drop');
  await waitForHeading(page, 'Luces de estudio');
  const [script] = await allStored(page);
  assert.equal(script.text, ES_20_WORDS.replaceAll('. ', '.\nCañón. '));
  assert.deepEqual([script.title, script.lang, script.langSet], ['Luces de estudio', 'es', false]);
  assert.equal(await address(page), `#/script/${script.id}/screen`);
  assert.deepEqual(await messages(page), ['“Luces de estudio.txt” opened']);
});

test('dragging a file away leaves New as it was, and so does dragging something that is not a file', async (t) => {
  const [path] = await makeFiles(t, { 'a.txt': 'x' });
  const { page } = await startApp(t, { path: '#/new' });
  const session = await page.createCDPSession();
  const hint = () => page.$eval('.opts ~ p.dim', (el) => el.textContent);
  const drag = (type, data) =>
    session.send('Input.dispatchDragEvent', { type, x: 700, y: 400, data: { items: [], dragOperationsMask: 1, ...data } });
  await drag('dragEnter', { files: [path] });
  await drag('dragOver', { files: [path] });
  assert.equal(await hint(), 'Drop the file to open it');
  // Onto something else in the page, and then out of the window. Chrome's protocol can't do it with the pointer.
  const goOut = (to) =>
    page.evaluate((to) => {
      const relatedTarget = to && document.querySelector(to);
      document.querySelector('.opt.first').dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget }));
      return document.querySelector('.drop') !== null;
    }, to);
  assert.equal(await goOut('h1'), true);
  assert.equal(await goOut(null), false);
  assert.equal(await hint(), 'You can also drop a file here.');
  const text = { items: [{ mimeType: 'text/plain', data: 'hi' }] };
  await drag('dragEnter', text);
  await drag('dragOver', text);
  assert.equal(await page.$('.drop'), null);
});

test('a file dropped outside New does nothing, and text can still be dragged into a field', async (t) => {
  const [path] = await makeFiles(t, { 'a.txt': 'From the file' });
  const { page, id } = await openEdit(t, { title: 'T', text: '' });
  const session = await page.createCDPSession();
  const drag = async (selector, data) => {
    const { x, y } = await (await page.$(selector)).clickablePoint();
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await session.send('Input.dispatchDragEvent', { type, x, y, data: { items: [], dragOperationsMask: 1, ...data } });
    }
  };
  await page.evaluate(() => {
    window.left = [];
    // After the app's own: what nobody took is for the browser, that may leave the app and open the file.
    for (const type of ['dragover', 'drop']) {
      addEventListener(type, (event) => event.defaultPrevented || left.push(type));
    }
  });
  await drag('h1', { files: [path] });
  await drag('#f-text', { files: [path] });
  assert.deepEqual(await page.evaluate(() => left), []);
  assert.equal(await address(page), `#/script/${id}/edit`);
  assert.equal(await value(page, '#f-text'), '');

  await drag('#f-text', { items: [{ mimeType: 'text/plain', data: 'Dragged' }] });
  await waitFor(page, () => document.querySelector('#f-text').value === 'Dragged');
});

for (const [size, name] of [[PHONE, 'phone'], [COMPUTER, 'computer']]) {
  test(`a file that can't be opened says why, and what to do, on a ${name}`, async (t) => {
    const paths = await makeFiles(t, { 'a.docx': 'x', 'foto.png': 'x', 'nada.txt': ' \n', 'bien.md': 'Hi' });
    const { page } = await startApp(t, { size, path: '#/new' });
    await chooseFile(page, paths[1]);
    await waitForElement(page, 'main [role=alert] .ic');
    assert.equal(await alertText(page), "Reverb can't open “foto.png”. Use a TXT or MD file, or an audio recording such as MP3, M4A or WAV.");
    await chooseFile(page, paths[2]);
    await waitFor(page, () => document.querySelector('main [role=alert]').textContent.includes('empty'));
    await page.evaluate(() => [...document.querySelectorAll('[data-key="lang-es"]')].find((el) => el.checkVisibility()).click());
    assert.match(await alertText(page), /“nada.txt” está vacío/);
    await page.evaluate(() => [...document.querySelectorAll('[data-key="lang-en"]')].find((el) => el.checkVisibility()).click());
    await chooseFile(page, paths[0]);
    await waitFor(page, () => document.querySelector('main [role=alert] button'));
    assert.match(await alertText(page), /^Reverb can't open this kind of document/);
    await page.click('main [role=alert] button');
    assert.equal(await heading(page), 'Write your script');
    assert.deepEqual(await cursor(page), ['f-text', 0]);
    await page.goBack();
    await waitForHeading(page, 'New script');
    assert.equal(await alertText(page), ''); // an old problem is not news
    await chooseFile(page, paths[3]);
    await waitForHeading(page, 'bien');
    assert.deepEqual(await contents(page), ['bien: Hi']);
  });
}

for (const order of ['input first', 'compositionend first']) {
  test(`a letter that takes several keys begins one script: ${order}`, async (t) => {
    const { page } = await startApp(t, { path: '#/new' });
    await page.evaluate((order) => {
      const area = document.getElementById('new-text');
      const input = (isComposing) => area.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing }));
      const end = () => area.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'é' }));
      area.focus();
      area.value = '´';
      input(true);
      window.early = location.hash;
      area.value = 'é';
      if (order === 'input first') [input(true), end()];
      else [end(), input(false)];
    }, order);
    assert.equal(await page.evaluate(() => early), '#/new');
    assert.equal(await value(page, '#f-text'), 'é');
    await waitForState(page, 'Saved');
    assert.deepEqual(await contents(page), [': é']);
  });
}

test('a real composition begins one script, when it ends', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await page.click('#new-text');
  const session = await page.createCDPSession();
  await session.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
  assert.equal(await address(page), '#/new');
  assert.equal(await value(page, '#new-text'), '´');
  await session.send('Input.insertText', { text: 'é' });
  await waitForElement(page, '#f-text');
  await page.keyboard.type(' ya');
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), [': é ya']);
});

/**
 * Drops files, as `[name, content]`: a text, or the bytes of a sound. With `slow`, reading them takes until
 * `finishReading()`.
 */
const dropFiles = (page, files, { slow = false } = {}) =>
  page.evaluate(
    (files, slow) => {
      const dataTransfer = new DataTransfer();
      for (const [name, { text, sound }] of files) {
        dataTransfer.items.add(new File([text ?? Uint8Array.fromBase64(sound)], name));
      }
      if (slow) {
        const { arrayBuffer } = Blob.prototype;
        const wait = new Promise((resolve) => (window.finishReading = resolve));
        Blob.prototype.arrayBuffer = async function () {
          await wait;
          return arrayBuffer.call(this);
        };
      }
      document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    },
    files.map(([name, content]) => [name, typeof content === 'string' ? { text: content } : { sound: content.toString('base64') }]),
    slow,
  );

test('several files at once are all opened, and so is one that comes while another opens', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await dropFiles(page, [['a.txt', 'A'], ['b.txt', 'B']], { slow: true });
  assert.match(await page.$eval('[data-key=new-file]', (el) => el.textContent), /Loading/);
  await dropFiles(page, [['c.md', 'C']]);
  await page.evaluate(() => finishReading());
  await waitForHeading(page, 'Library');
  assert.deepEqual(await contents(page), ['a: A', 'b: B', 'c: C']);
  assert.deepEqual(await messages(page), ['“a.txt, b.txt, c.md” opened']);
});

test('a file with a very long name is said with the name cut short, whether or not it opens', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  const name = `${'long '.repeat(30)}.txt`;
  await dropFiles(page, [[name, 'A']]);
  await waitFor(page, () => document.querySelector('#toast .message'));
  const [opened] = await messages(page);
  assert.match(opened, /^“long .*…” opened$/);
  assert.ok(opened.length < 80, opened);

  await page.click('nav .item[href="#/new"]');
  await waitForHeading(page, 'New script');
  await dropFiles(page, [[name, ' ']]);
  await waitFor(page, () => document.querySelector('main [role=alert] p'));
  assert.match(await alertText(page), /^“long .*…” is empty/);
  assert.ok((await alertText(page)).length < 110);
});

test('with several files, the ones that fail are told and the others are opened', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await dropFiles(page, [['a.txt', 'A'], ['b.png', 'B'], ['c.docx', 'C'], ['d.txt', ' ']]);
  await waitFor(page, () => document.querySelectorAll('main [role=alert] p').length === 3);
  assert.match(await alertText(page), /“b.png”.*this kind of document.*“d.txt” is empty/);
  assert.equal(await heading(page), 'New script');
  assert.deepEqual(await contents(page), ['a: A']);
  assert.deepEqual(await messages(page), ['“a.txt” opened']);
});

test('a file that fails after leaving New is told where the person is', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await dropFiles(page, [['a.txt', ' ']], { slow: true });
  await page.click('nav .item[href="#/library"]');
  await waitForHeading(page, 'Library');
  await page.evaluate(() => finishReading());
  await waitFor(page, () => document.querySelector('#toast .message'));
  assert.deepEqual(await messages(page), ['“a.txt” is empty. Choose another file.']);
  assert.equal(await heading(page), 'Library');
});

test('an error nobody expected does not leave New loading for ever', async (t) => {
  const { page, problems } = await startApp(t, { path: '#/new' });
  await page.evaluate(() => (TextDecoder.prototype.decode = () => { throw new Error('on purpose'); }));
  await dropFiles(page, [['a.txt', 'A']]);
  await waitFor(page, () => !document.querySelector('[data-key=new-file]').textContent.includes('Loading'));
  await sleep(100);
  assert.ok(problems.length > 0 && problems.every((problem) => /on purpose/.test(problem)), problems.join());
  problems.length = 0;
});

test('a file that opens and does not fit on the device is shown, with the warning', async (t) => {
  const [path] = await makeFiles(t, { 'a.txt': 'Hi' });
  const { page } = await startApp(t, { path: '#/new' });
  await failWrites(page, true);
  await chooseFile(page, path);
  await waitForHeading(page, 'a');
  assert.match(await page.$eval('.storage-line', (el) => el.textContent), /aren't saved/);
  await failWrites(page, false);
  await clickButton(page, 'Try again');
  await waitFor(page, () => !document.querySelector('.storage-line').checkVisibility());
  assert.deepEqual(await contents(page), ['a: Hi']);
});

// ---- New: an audio, and Record now ----

/** The recordings that the app knows of. */
const recordings = (page) => page.evaluate(async () => (await import('./js/recordings.js')).allRecordings());
/** How many rows the database has of each: `[scripts, recordings, parts of sound]`. */
const rowsStored = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          const tx = db.transaction(['scripts', 'recordings', 'audio']);
          const counts = ['scripts', 'recordings', 'audio'].map((name) => tx.objectStore(name).count());
          tx.oncomplete = () => {
            db.close();
            resolve(counts.map(({ result }) => result));
          };
        };
      }),
  );
const waitForEar = (page) => waitFor(page, () => /^#\/script\/[^/]+\/ear$/.test(location.hash) && document.querySelector('main h1'));
const waitForPlayer = (page) => page.waitForSelector('[data-key=position]', { visible: true, timeout: 5000 });
const times = (page) => page.$$eval('.times span', (all) => all.map((each) => each.textContent));

for (const [size, name] of [[PHONE, 'phone'], [COMPUTER, 'computer']]) {
  test(`an audio becomes a script that plays, on a ${name}`, async (t) => {
    const [path] = await makeFiles(t, { 'Mi toma.v2.wav': toneFile(3) });
    const { page } = await startApp(t, { size, path: '#/new', settings: { lang: 'es' } });
    await chooseFile(page, path);
    await waitForEar(page);
    await waitForPlayer(page);
    assert.equal(await heading(page), 'Mi toma.v2');
    assert.deepEqual(await messages(page), ['“Mi toma.v2.wav” abierto']);
    assert.deepEqual(await times(page), ['0:00', '0:03']);
    const [{ id: script, ...words }] = await allStored(page);
    assert.deepEqual([words.text, words.lang, words.langSet, words.lastMode], ['', 'es', false, 'ear']);
    const [{ wave, seconds, ...rest }] = await recordings(page);
    assert.ok(Math.abs(seconds - 3) < 0.05, `${seconds} s`);
    // The tone of the file goes up to 12,000 of 32,768.
    assert.ok(wave.length > 100 && wave.slice(1, -1).every((bar) => Math.abs(bar - 0.366) < 0.03), wave.join());
    assert.deepEqual(
      [rest.script, rest.state, rest.source, rest.mime, rest.bytes, rest.text, rest.lang, rest.cut],
      [script, 'current', 'file', 'audio/wav', toneFile(3).length, '', 'es', false],
    );
    assert.equal(await page.$eval('[data-key=start]', (el) => el.textContent), 'Empezar'); // it can be used at once
    await page.click('[data-key=listen]');
    await waitFor(page, () => document.querySelector('[data-key=listen]').getAttribute('aria-label') === 'Pausar');
  });
}

test('the volume of an audio is the one of its loudest side', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  const wave = await page.evaluate(async () => {
    const { decode } = await import('./js/sound.js');
    // Two sides at 8000 Hz: nothing on the left one, and on the right one a sound that ends halfway.
    const count = 8000;
    const view = new DataView(new ArrayBuffer(44 + count * 4));
    const write = (at, text) => [...text].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
    write(0, 'RIFF');
    view.setUint32(4, view.byteLength - 8, true);
    write(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 2, true);
    view.setUint32(24, 8000, true);
    view.setUint32(28, 32_000, true);
    view.setUint16(32, 4, true);
    view.setUint16(34, 16, true);
    write(36, 'data');
    view.setUint32(40, count * 4, true);
    for (let i = 0; i < count / 2; i += 1) view.setInt16(44 + i * 4 + 2, i % 2 ? 16_384 : -16_384, true);
    return (await decode(new Blob([view]))).wave;
  });
  assert.ok(wave.slice(2, 70).every((bar) => Math.abs(bar - 0.5) < 0.05), wave.join());
  assert.ok(wave.slice(76).every((bar) => bar < 0.05), wave.join());
});

test('a recording that left the app opens again, with its length', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  const recorded = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    const parts = [];
    recorder.ondataavailable = ({ data }) => parts.push(data);
    const started = new Promise((resolve) => (recorder.onstart = resolve));
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start(500);
    await started;
    const from = performance.now();
    await new Promise((resolve) => setTimeout(resolve, 2000)); // this is the length of the recording
    recorder.stop();
    const seconds = (performance.now() - from) / 1000;
    await stopped;
    stream.getTracks().forEach((track) => track.stop());
    // Windows says that any WebM is a video.
    const file = new File(parts, 'Hoy.webm', { type: 'video/webm' });
    const audio = new Audio(URL.createObjectURL(file));
    await new Promise((resolve) => (audio.onloadedmetadata = resolve));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    return { seconds, said: String(audio.duration) };
  });
  assert.equal(recorded.said, 'Infinity', 'the file does not say its length');
  await waitForEar(page);
  await waitForPlayer(page);
  const [{ seconds, mime, wave }] = await recordings(page);
  assert.ok(Math.abs(seconds - recorded.seconds) < 0.5, `${seconds} of ${recorded.seconds}`);
  assert.equal(mime, 'audio/webm');
  assert.ok(wave.some((bar) => bar > 0.05), wave.join());
});

test('a file that is called audio and is not says so', async (t) => {
  const [path] = await makeFiles(t, { 'notas.mp3': 'Only words' });
  const { page } = await startApp(t, { path: '#/new' });
  await chooseFile(page, path);
  await waitForElement(page, 'main [role=alert] .ic');
  assert.equal(await alertText(page), "“notas.mp3” won't play in this browser. Try an MP3, M4A or WAV file.");
  assert.equal(await heading(page), 'New script');
  assert.deepEqual(await rowsStored(page), [0, 0, 0]);
});

/** A sound of silence with this many minutes, made in the page, and dropped there. */
const dropMinutes = (page, name, minutes) =>
  page.evaluate(
    (header, bytes, name) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([Uint8Array.fromBase64(header), new Uint8Array(bytes)], name));
      document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    },
    toneFile(minutes * 60, { silent: true }).subarray(0, 44).toString('base64'),
    minutes * 60 * 8000 * 2,
    name,
  );

/** Counts in `window.decoded` how many sounds are decoded. */
const countDecoded = (page) =>
  page.evaluate(() => {
    window.decoded = 0;
    const { decodeAudioData } = BaseAudioContext.prototype;
    BaseAudioContext.prototype.decodeAudioData = function (...args) {
      window.decoded += 1;
      return decodeAudioData.apply(this, args);
    };
  });

for (const [name, file, real, hasWave] of [
  ['an MP3 of which the browser tells more than 20 minutes', mp3File([[32, 6], [320, 144]]), 150, true],
  ['an MP3 of which the browser tells a few minutes, and it is long', mp3File([[320, 6], [32, 1494]]), 1500, false],
  ['an AAC of which the browser tells an hour', aacFile([[24, 6], [600, 144]]), 150, true],
]) {
  test(`an audio opens with the length that it sounds: ${name}`, async (t) => {
    const { page } = await startApp(t, { path: '#/new' });
    const told = await page.evaluate(async (sound) => {
      const { measure } = await import('./js/sound.js');
      return measure(new Blob([Uint8Array.fromBase64(sound)]), 20_000);
    }, file.toString('base64'));
    assert.ok(told > 20 * 60 === hasWave && Math.abs(told - real) > 1000, `${told} s: this file proves nothing`);
    await dropFiles(page, [['voz.mp3', file]]);
    await waitForEar(page);
    await waitForPlayer(page);
    const [{ seconds, wave }] = await recordings(page);
    assert.ok(Math.abs(seconds - real) < 0.1, `${seconds} s`);
    assert.equal(wave !== null, hasWave);
    assert.equal((await times(page))[1], hasWave ? '2:30' : '25:00');
  });
}

test('a recording with a gap keeps its length, and plays to its end', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  // Called as what it is not: the name does not say how it is made.
  await dropFiles(page, [['pantalla.mp3', webmFile([[0, 1], [4, 1]])]]);
  await waitForEar(page);
  await waitForPlayer(page);
  assert.deepEqual(await times(page), ['0:00', '0:05']);
  const [recording] = await recordings(page);
  assert.ok(Math.abs(recording.seconds - 5) < 0.1, `${recording.seconds} s`);
  assert.equal(recording.wave, null, 'its drawing would have the two stretches together');
  const heard = await page.evaluate(async (recording) => {
    const { openPlayer } = await import('./js/player.js');
    let tell;
    const player = openPlayer(recording, { onState: (state) => tell(state) });
    const comes = (...states) => new Promise((resolve) => (tell = (state) => states.includes(state) && resolve(state)));
    await comes('ready', 'broken');
    const ended = comes('ended', 'broken');
    player.seek(3.5);
    const from = player.position;
    player.play();
    const state = await ended;
    const to = player.position;
    player.destroy();
    return { from, state, to };
  }, recording);
  assert.deepEqual([heard.from, heard.state, heard.to], [3.5, 'ended', recording.seconds]);
});

test('a gap that can not be seen in the drawing does not take it away', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await dropFiles(page, [['voz.webm', webmFile([[0, 1], [1.5, 1]])]]);
  await waitForEar(page);
  await waitForPlayer(page);
  const [{ seconds, wave }] = await recordings(page);
  assert.ok(Math.abs(seconds - 2.5) < 0.1, `${seconds} s`);
  assert.ok(wave.length > 0);
});

test('a file of more than 100 MB is not decoded, however short it is', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await countDecoded(page);
  await page.evaluate((sound) => {
    const MB = new Uint8Array(1024 * 1024); // what comes after the sound, as the picture of a video
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([Uint8Array.fromBase64(sound), ...Array(100).fill(MB)], 'grande.wav'));
    document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, toneFile(2).toString('base64'));
  await waitForEar(page);
  await waitForPlayer(page);
  const [{ wave, seconds, bytes }] = await recordings(page);
  assert.deepEqual([wave, Math.round(seconds)], [null, 2]);
  assert.ok(bytes > 100 * 1024 * 1024);
  assert.equal(await page.evaluate(() => window.decoded), 0);
});

test('over 20 minutes it opens with a plain bar', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await countDecoded(page);
  await dropMinutes(page, 'charla.wav', 21);
  await waitForEar(page);
  await waitForPlayer(page);
  assert.deepEqual(await times(page), ['0:00', '21:00']);
  const [{ wave, seconds }] = await recordings(page);
  assert.deepEqual([wave, Math.round(seconds)], [null, 21 * 60]);
  assert.equal(await page.evaluate(() => window.decoded), 0, 'it does not fit in the memory of a phone');
});

/** The long waits, of 15 s to a minute, do not end until the page calls `endWaits()`. */
const holdWaits = (page) =>
  page.evaluate(() => {
    const { setTimeout, clearTimeout } = window;
    const waits = new Map();
    window.setTimeout = (work, time, ...args) => {
      if (time < 15_000 || time >= 60_000) return setTimeout(work, time, ...args);
      const id = setTimeout(() => {}, 0);
      waits.set(id, () => work(...args));
      return id;
    };
    window.clearTimeout = (id) => {
      waits.delete(id);
      clearTimeout(id);
    };
    window.endWaits = () => {
      const ended = [...waits.values()];
      waits.clear();
      ended.forEach((end) => end());
    };
  });

/** An audio that could not be decoded, or not in time: with the length that the browser told, and no wave. */
async function checkPlain(page) {
  await waitForEar(page);
  await waitForPlayer(page);
  const [{ wave, seconds }] = await recordings(page);
  assert.deepEqual([wave, Math.round(seconds)], [null, 2]);
}

test('an audio that plays and can not be decoded opens with a plain bar', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await page.evaluate(() => {
    BaseAudioContext.prototype.decodeAudioData = () => Promise.reject(new DOMException('No', 'EncodingError'));
  });
  await dropFiles(page, [['toma.wav', toneFile(2)]]);
  await checkPlain(page);
});

test('an audio that plays and is never decoded opens with a plain bar', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await holdWaits(page);
  await page.evaluate(() => {
    BaseAudioContext.prototype.decodeAudioData = () => new Promise(() => (window.isDecoding = true));
  });
  await dropFiles(page, [['toma.wav', toneFile(2)]]);
  await waitFor(page, () => window.isDecoding);
  await page.evaluate(() => endWaits());
  await checkPlain(page);
});

/** Drops a video that the page records of itself, with a tone or without any sound. */
const dropVideo = (page, name, withSound) =>
  page.evaluate(
    async (name, withSound) => {
      const canvas = document.createElement('canvas');
      const pen = canvas.getContext('2d');
      const stream = canvas.captureStream();
      const painting = setInterval(() => pen.fillRect(Math.random() * 100, 0, 50, 50), 20);
      if (withSound) {
        const context = new AudioContext();
        const tone = context.createOscillator();
        const output = context.createMediaStreamDestination();
        tone.connect(output);
        tone.start();
        stream.addTrack(output.stream.getAudioTracks()[0]);
      }
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
      const parts = [];
      const stopped = new Promise((resolve) => (recorder.onstop = resolve));
      recorder.ondataavailable = ({ data }) => {
        if (data.size > 0) parts.push(data);
        if (parts.length === 5 && recorder.state === 'recording') recorder.stop();
      };
      recorder.start(100);
      await stopped;
      clearInterval(painting);
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(parts, name));
      document.querySelector('main').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    },
    name,
    withSound,
  );

test('a video opens if it has sound, and if it has none it says so', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await dropVideo(page, 'mudo.webm', false);
  await waitFor(page, () => document.querySelector('main [role=alert] p'));
  assert.match(await alertText(page), /^“mudo.webm” won't play in this browser/);
  assert.deepEqual(await rowsStored(page), [0, 0, 0]);
  await dropVideo(page, 'hablado.webm', true);
  await waitForEar(page);
  await waitForHeading(page, 'hablado');
  const [{ seconds, wave }] = await recordings(page);
  assert.ok(seconds > 0.2 && wave.some((bar) => bar > 0.1), `${seconds} s`);
});

test('an audio with nothing inside says that it is empty', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await dropFiles(page, [['nada.mp3', '']]);
  await waitFor(page, () => document.querySelector('main [role=alert] p'));
  assert.equal(await alertText(page), '“nada.mp3” is empty. Choose another file.');
});

test('a file that never says how long it is does not keep the person waiting', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await holdWaits(page);
  await page.evaluate(() => {
    window.sounds = [];
    window.Audio = class extends window.Audio {
      constructor() {
        super();
        window.sounds.push(this);
      }
      set src(value) {} // it never gets to know what to play
    };
  });
  await dropFiles(page, [['nube.mp3', toneFile(1)]]);
  await waitFor(page, () => window.sounds.length > 0);
  await page.evaluate(() => endWaits());
  await waitFor(page, () => document.querySelector('main [role=alert] p'));
  assert.match(await alertText(page), /^“nube.mp3” won't play/);
  assert.equal(await page.evaluate(() => window.sounds.length), 1);
  assert.deepEqual(await rowsStored(page), [0, 0, 0]);
});

test('an audio that does not fit is told, and leaves no empty script', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await failWrites(page, 'space');
  await dropFiles(page, [['toma.wav', toneFile(2)]]);
  await waitFor(page, () => document.querySelector('main [role=alert] p'));
  assert.equal(await alertText(page), 'This device is out of space. Free some up, then try again.');
  assert.equal(await heading(page), 'New script');
  await failWrites(page, false);
  assert.deepEqual(await rowsStored(page), [0, 0, 0]);
  assert.deepEqual(await call(page, 'allScripts'), []);
  assert.deepEqual(await recordings(page), []);
  // There is room now.
  await dropFiles(page, [['toma.wav', toneFile(2)]]);
  await waitForEar(page);
  await waitForHeading(page, 'toma');
  assert.deepEqual(await rowsStored(page), [1, 1, 1]);
});

test('an audio that opens after leaving New does not take the person anywhere, and is said', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await dropFiles(page, [['toma.wav', toneFile(2)], ['notas.mp3', 'words']], { slow: true });
  assert.match(await page.$eval('[data-key=new-file]', (el) => el.textContent), /Loading/);
  assert.equal(await page.$eval('#live', (el) => el.textContent), 'Loading');
  await page.click('nav .item[href="#/settings"]');
  await waitForHeading(page, 'Settings');
  await page.evaluate(() => finishReading());
  await waitFor(page, () => document.querySelector('#toast .message'));
  assert.deepEqual(await messages(page), [
    "“toma.wav” opened “notas.mp3” won't play in this browser. Try an MP3, M4A or WAV file.",
  ]);
  assert.equal(await heading(page), 'Settings');
  assert.deepEqual(await rowsStored(page), [1, 1, 1]);
});

test('texts and audios dropped together are all opened', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await dropFiles(page, [['a.txt', 'A'], ['b.wav', toneFile(1)], ['c.wav', toneFile(2)]]);
  await waitForHeading(page, 'Library');
  assert.deepEqual(await contents(page), ['a: A', 'b: ', 'c: ']);
  assert.deepEqual((await recordings(page)).map(({ seconds }) => Math.round(seconds)).sort(), [1, 2]);
});

test('the picker offers texts and audios', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  const accepted = (await page.$eval('main input[type=file]', (el) => el.accept)).split(',');
  for (const kind of ['.txt', '.md', 'text/plain', '.mp3', '.m4a', '.webm', '.opus', 'audio/*']) {
    assert.ok(accepted.includes(kind), kind);
  }
});

/** What the screen that records is doing. */
const waitForPhase = (page, name) =>
  waitFor(page, (name) => document.querySelector('.rec')?.dataset.phase === name, name);

for (const [size, name] of [[PHONE, 'phone'], [COMPUTER, 'computer']]) {
  test(`record now makes a script with its date, on a ${name}`, async (t) => {
    const { page } = await startApp(t, { size, path: '#/new', settings: { countdown: 0 } });
    await clickButton(page, 'Record now');
    await waitForPhase(page, 'recording');
    assert.equal(await address(page), '#/record');
    assert.match(await page.$eval('.rec', (el) => el.innerText), /Say it your way/);
    await waitFor(page, () => document.querySelector('.rec [role=timer]').textContent !== '0:00');
    await sleep(400); // sooner it would be the second tap of a double one
    await page.click('.rec [data-key=stop]');
    await waitForEar(page);
    await waitForPlayer(page);
    const [recording] = await recordings(page);
    const date = await page.evaluate(async (created) => (await import('./js/recordings.js')).autoTitle(created), recording.created);
    assert.match(date, /^Recording, /);
    assert.equal(await heading(page), date);
    assert.deepEqual([recording.source, recording.state, recording.text], ['mic', 'current', '']);
    assert.match(await page.$eval('main', (el) => el.innerText), /This recording has no text yet/);
  });
}

test('exit from record now before a second goes back to New', async (t) => {
  const { page } = await startApp(t, { path: '#/new', settings: { countdown: 0 } });
  await clickButton(page, 'Record now');
  // In the page: from here it could take more than that second.
  await waitFor(page, () => {
    if (document.querySelector('.rec')?.dataset.phase !== 'recording') return false;
    document.querySelector('.rec [data-key=exit]').click();
    return true;
  });
  await waitForAddress(page, '#/new');
  await waitForHeading(page, 'New script');
  await waitFor(page, async () => {
    const db = await new Promise((resolve) => (indexedDB.open('reverb').onsuccess = ({ target }) => resolve(target.result)));
    const count = db.transaction('recordings').objectStore('recordings').count();
    await new Promise((resolve) => (count.onsuccess = resolve));
    db.close();
    return count.result === 0;
  });
  assert.deepEqual(await rowsStored(page), [0, 0, 0]);
  assert.equal(await page.$('.toast'), null, 'there is nothing to say');
});

for (const [why, take] of Object.entries({
  'without https': () => Object.defineProperty(window, 'isSecureContext', { value: false }),
  'in a browser that does not record': () => delete window.MediaRecorder,
})) {
  test(`without a microphone, Record now says why: ${why}`, async (t) => {
    const { page } = await startApp(t, { path: '#/library' });
    await page.evaluate(`(${take})()`);
    await page.click('nav .item[href="#/new"]');
    await waitForHeading(page, 'New script');
    const option = await page.$eval('[data-key=new-record]', (el) => [el.getAttribute('aria-disabled'), el.innerText.split(/\s*\n\s*/)]);
    assert.deepEqual(option, [
      'true',
      ['Record now', "This browser can't record here. You can still open a recording you already have."],
    ]);
    await page.click('[data-key=new-record]');
    await page.focus('[data-key=new-record]'); // it can be reached, to know why
    await page.keyboard.press('Enter');
    await sleep(100);
    assert.equal(await address(page), '#/new');
    // The other two go on.
    await dropFiles(page, [['toma.wav', toneFile(1)]]);
    await waitForEar(page);
  });
}

test('saves a file with the name and the content it is given', async (t) => {
  const { page, browser } = await startApp(t);
  const [path] = await makeFiles(t, { '¿Qué es esto.txt': '' });
  const session = await browser.target().createCDPSession();
  const done = new Promise((resolve) => {
    session.on('Browser.downloadProgress', ({ state }) => state === 'completed' && resolve());
  });
  await rm(path);
  await session.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dirname(path), eventsEnabled: true });
  await page.evaluate(async () => {
    const { safeName, saveFile } = await import('./js/files.js');
    saveFile(new Blob(['año\n']), `${safeName('¿Qué es/esto?')}.txt`);
  });
  await done;
  assert.equal(await readFile(path, 'utf8'), 'año\n');
});

// ---- closing ----

for (const how of ['tab', 'browser']) {
  test(`what I type is there after closing at once: the ${how}`, async (t) => {
    const app = await openEdit(t, { title: 'Old', text: 'uno' });
    await app.page.focus('#f-text');
    await press(app.page, 'Control', 'End');
    await app.page.keyboard.type(' y dos');
    await sleep(50);
    let { page } = app;
    if (how === 'tab') {
      const closing = page;
      page = await app.browser.newPage();
      await closing.close();
      await page.goto(`${app.url}#/library`);
      await ready(page);
    } else {
      await app.browser.close();
      ({ page } = await startApp(t, { profile: app.profile, server: app.server, path: '#/library' }));
    }
    assert.deepEqual(await contents(page), ['Old: uno y dos']);
    assert.equal((await call(page, 'getScript', app.id)).text, 'uno y dos');
    assert.equal(await drafts(page), 0);
  });

  test(`a new script is there after closing at once: the ${how}`, async (t) => {
    const app = await startApp(t, { path: '#/new', settings: { lang: 'es' } });
    await app.page.click('#new-text');
    await app.page.keyboard.type('Hola');
    await sleep(50);
    let { page } = app;
    if (how === 'tab') {
      const closing = page;
      page = await app.browser.newPage();
      await closing.close();
      await page.goto(`${app.url}#/library`);
      await ready(page);
    } else {
      await app.browser.close();
      ({ page } = await startApp(t, { profile: app.profile, server: app.server, path: '#/library' }));
    }
    const [script, ...others] = await allStored(page);
    assert.deepEqual(others, []);
    assert.deepEqual([script.text, script.title, script.lang, script.deletedBy], ['Hola', '', 'es', null]);
    assert.match(script.id, /^[0-9a-f]{32}$/);
    assert.ok(script.created > 0 && script.created <= script.edited);
  });
}

/** Opens the app again with something already in localStorage, as if it had closed there. */
async function reopenWithItems(page, items) {
  await page.evaluateOnNewDocument((items) => {
    for (const [key, item] of Object.entries(items)) localStorage.setItem(key, item);
  }, items);
  await page.reload();
  await ready(page);
}

test('two tabs that close while typing in two scripts lose neither', async (t) => {
  const app = await openEdit(t, { title: 'A', text: '' });
  const other = await create(app.page, { title: 'B', text: '' });
  const second = await openTab(app, `#/script/${other}/edit`);
  // Nothing reaches the database from here on: only the drafts can save it.
  await failWrites(app.page, true);
  await failWrites(second, true);
  await second.focus('#f-text');
  await second.keyboard.type('from b');
  await app.page.bringToFront();
  await app.page.focus('#f-text');
  await app.page.keyboard.type('from a');
  await app.page.close();
  await second.close({ runBeforeUnload: false });
  const page = await app.browser.newPage();
  await page.goto(app.url);
  await ready(page);
  assert.deepEqual(await contents(page), ['A: from a', 'B: from b']);
  assert.equal(await drafts(page), 0);
});

/** Opens the app again in a tab of its own, once the others are gone. */
async function reopenAfter({ browser, url }, ...pages) {
  const page = await browser.newPage();
  for (const each of pages) await each.close();
  await page.goto(url);
  await ready(page);
  return page;
}
const waitForContents = (page, ...expected) =>
  waitFor(
    page,
    (expected) =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          db.transaction('scripts').objectStore('scripts').getAll().onsuccess = ({ target }) => {
            db.close();
            resolve(JSON.stringify(target.result.map(({ title, text }) => `${title}: ${text}`).sort()) === expected);
          };
        };
      }),
    JSON.stringify(expected),
  ).catch(async () => assert.deepEqual(await contents(page), expected));

/** From then on the page does not hear that its writes ended, as if it closed right then. */
const neverHear = (page) =>
  page.evaluate(() => {
    const { set } = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
      set(work) {
        set.call(this, this.mode === 'readonly' ? work : null);
      },
    });
  });

/** From then on nothing gets to the database: whatever is typed is only in the drafts. */
async function typeUnsaved(page, text) {
  await failWrites(page, true);
  await page.bringToFront();
  await page.focus('#f-text');
  await press(page, 'Control', 'a');
  await page.keyboard.type(text);
}

test('a draft that no longer fits does not come back as if it were new', async (t) => {
  const app = await openEdit(t, { title: 'T', text: '' });
  const { page } = app;
  await page.focus('#f-text');
  await page.keyboard.type('x');
  // Room for one more letter, and not for what is pasted.
  await page.evaluate(() => {
    const has = (size) => {
      try {
        localStorage.setItem('filler', 'x'.repeat(size));
        return true;
      } catch {
        return false;
      }
    };
    let size = 5 * 1024 * 1024;
    while (!has(size)) size -= 1000;
    localStorage.setItem('filler', 'x'.repeat(size - 5000));
  });
  await page.keyboard.type('a');
  await page.evaluate(() => {
    const text = document.getElementById('f-text');
    text.setRangeText('b'.repeat(50_000), 2, 2, 'end');
    text.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  await waitForState(page, 'Saved');
  // The title changes while nothing else gets to the database.
  await failWrites(page, true);
  await page.focus('#f-title');
  await press(page, 'End');
  await page.keyboard.type('!');
  const again = await reopenAfter(app, page);
  const [script] = await allStored(again);
  assert.equal(script.text.length, 50_002);
  assert.equal(script.title, 'T!');
});

test('a title typed after a text whose draft did not fit does not bring the older text back', async (t) => {
  const app = await openEdit(t, { title: 'T', text: '' });
  const { page } = app;
  await failWrites(page, true);
  await page.focus('#f-text');
  await page.keyboard.type('xa');
  await page.evaluate(() => {
    const { setItem } = Storage.prototype;
    Storage.prototype.setItem = function (key, value) {
      if (value.length > 20_000) throw new DOMException('full on purpose', 'QuotaExceededError');
      return setItem.call(this, key, value);
    };
    const text = document.getElementById('f-text');
    text.setRangeText('b'.repeat(50_000), 2, 2, 'end');
    text.dispatchEvent(new InputEvent('input', { bubbles: true }));
  });
  await failWrites(page, false);
  // It is stored, and the page closes before hearing it.
  await neverHear(page);
  await waitFor(page, () =>
    new Promise((resolve) => {
      indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
        db.transaction('scripts').objectStore('scripts').getAll().onsuccess = ({ target }) => {
          db.close();
          resolve(target.result[0].text.length > 50_000);
        };
      };
    }),
  );
  await page.focus('#f-title');
  await press(page, 'End');
  await page.keyboard.type('!');
  await failWrites(page, true);
  const again = await reopenAfter(app, page);
  await waitForContents(again, `T!: xa${'b'.repeat(50_000)}`);
});

test('two tabs that could not store the same script lose neither text', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page: a, id } = app;
  const b = await openTab(app, `#/script/${id}/edit`);
  await typeUnsaved(a, 'mine from A');
  await typeUnsaved(b, 'B');
  const again = await reopenAfter(app, a, b);
  await waitFor(again, () => Object.keys(localStorage).every((key) => !key.includes('draft')));
  const all = await allStored(again);
  assert.deepEqual(all.map(({ text }) => text).sort(), ['B', 'mine from A']);
  assert.deepEqual(all.map(({ title }) => title).sort(), ['T', 'T (copy)']);
  await waitFor(again, () => document.querySelector('#toast .message')?.textContent === 'Copy created');
  await again.reload();
  await ready(again);
  assert.equal((await allStored(again)).length, 2);
});

test('the draft of a tab that is still open is left to it, and taken when the app opens again', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page: a, id } = app;
  await typeUnsaved(a, 'typing');
  const b = await openTab(app);
  assert.deepEqual(await contents(b), ['T: base']);
  assert.equal(await drafts(b), 1);
  await a.bringToFront();
  await a.focus('#f-text');
  await a.keyboard.type(' more');
  const again = await reopenAfter(app, a, b);
  assert.deepEqual(await contents(again), ['T: typing more']);
  assert.equal((await call(again, 'getScript', id)).text, 'typing more');
  assert.equal(await drafts(again), 0);
});

test('a tab that closes changes nothing in one that is open, and neither text is lost', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page: a, id } = app;
  await typeUnsaved(a, 'only copy of A');
  const b = await openTab(app, `#/script/${id}/edit`);
  await a.close();
  await sleep(300);
  assert.equal(await value(b, '#f-text'), 'base');
  await b.focus('#f-text');
  await press(b, 'Control', 'End');
  await b.keyboard.type('!');
  await waitForState(b, 'Saved');
  const again = await reopenAfter(app, b);
  assert.deepEqual(await contents(again), ['T (copy): only copy of A', 'T: base!']);
});

test('a copy with the text of a tab that closed does not take an open Edit with it', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page: a, id } = app;
  await typeUnsaved(a, 'from A');
  const b = await openTab(app, `#/script/${id}/edit`);
  await b.focus('#f-text');
  await press(b, 'Control', 'a');
  await b.keyboard.type('from B');
  await waitForState(b, 'Saved');
  await a.close();
  await sleep(300);
  assert.equal(await address(b), `#/script/${id}/edit`);
  assert.equal(await value(b, '#f-text'), 'from B');
  const again = await reopenAfter(app, b);
  assert.deepEqual(await contents(again), ['T (copy): from A', 'T: from B']);
});

test('text recovered when opening that could not be stored takes Edit to its copy when tried again', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page: a, id } = app;
  await typeUnsaved(a, 'recovered');
  const b = await app.browser.newPage();
  await a.close();
  await failWritesWhenOpening(b);
  await b.goto(`${app.url}#/script/${id}/edit`);
  await waitForValue(b, '#f-text', 'recovered');
  assert.equal(await state(b), 'Not saved');
  const c = await openTab(app);
  await update(c, id, { text: 'newer' });
  await b.bringToFront();
  await b.evaluate(() => (window.failing = false));
  await call(b, 'retry'); // not the button: coming back to the tab tries again too, and the button may be gone
  await waitForState(b, 'Saved');
  assert.notEqual(await address(b), `#/script/${id}/edit`);
  assert.equal(await value(b, '#f-text'), 'recovered');
  assert.deepEqual(await contents(b), ['T (copy): recovered', 'T: newer']);
});

// ---- while the app opens ----

/** Two scripts, X and Y, and what makes a tab look open to the next ones. */
async function twoScripts(t) {
  const app = await startApp(t, { scripts: [{ title: 'X', text: 'base' }, { title: 'Y', text: 'newer' }], path: '#/' });
  const all = await allStored(app.page);
  const [x, y] = ['X', 'Y'].map((name) => all.find(({ title }) => title === name).id);
  const pretendOpen = (name) =>
    app.page.evaluate((name) => void navigator.locks.request(`reverb-draft-${name}`, () => new Promise(() => {})), name);
  return { ...app, x, y, pretendOpen };
}

/** For the next page that this tab opens: the database takes each write, but the app only hears of it after `openGate`. */
const holdWritesWhenOpening = (page) =>
  page.evaluateOnNewDocument(() => {
    const { get, set } = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
    const gate = new Promise((resolve) => (window.openGate = resolve));
    window.heldWrites = 0;
    Object.defineProperty(IDBTransaction.prototype, 'oncomplete', {
      configurable: true,
      get,
      set(finish) {
        const later = () => {
          window.heldWrites += 1;
          gate.then(finish);
        };
        set.call(this, this.mode === 'readwrite' ? later : finish);
      },
    });
  });

const drawAgain = (page) => page.evaluate(async () => (await import('./js/bus.js')).emit('lang'));

test('two drafts of a script that changed end in two copies, and Edit opens in the script', async (t) => {
  const { page, browser, url, y } = await twoScripts(t);
  await leaveDrafts(page, { id: y, text: 'from A', over: 'old' }, { id: y, text: 'from B', over: 'old' });
  const again = await browser.newPage();
  await again.goto(`${url}#/script/${y}/edit`);
  await waitForElement(again, '#f-text');
  await waitFor(again, () => Object.keys(localStorage).every((key) => !key.includes('draft')));
  await sleep(100);
  assert.equal(await address(again), `#/script/${y}/edit`);
  assert.equal(await value(again, '#f-text'), 'newer');
  assert.deepEqual(await contents(again), ['X: base', 'Y (copy): from A', 'Y (copy): from B', 'Y: newer']);
  // The first message may still be fading out.
  assert.equal(await again.$eval('#toast .toast:not(.off) .message', (el) => el.textContent), 'Copy created');
});

test('Edit is not there until the drafts are taken, so a key can not erase one', async (t) => {
  const { page, browser, url, x, y, pretendOpen } = await twoScripts(t);
  const [, open] = await leaveDrafts(
    page,
    { id: y, text: 'typed', over: 'old' },
    { id: y, text: 'of an open tab', over: 'newer' },
    { id: x, text: 'only copy', over: 'base' },
  );
  await pretendOpen(open);
  const again = await browser.newPage();
  // A key at the very moment there is where to type.
  await again.evaluateOnNewDocument(() => {
    const observer = new MutationObserver(() => {
      const text = document.getElementById('f-text');
      if (!text) return;
      observer.disconnect();
      text.value += '!';
      text.dispatchEvent(new InputEvent('input', { bubbles: true }));
    });
    observer.observe(document, { childList: true, subtree: true });
  });
  await again.goto(`${url}#/script/${x}/edit`);
  await waitForValue(again, '#f-text', 'only copy!');
  await waitForState(again, 'Saved');
  assert.deepEqual(await contents(again), ['X: only copy!', 'Y (copy): typed', 'Y: newer']);
  assert.equal(await drafts(again), 1);
});

test('nothing that draws the page again shows a stored script before its drafts are taken', async (t) => {
  const { page, browser, url, x } = await twoScripts(t);
  await leaveDrafts(page, { id: x, text: 'only copy', over: 'base' });
  const again = await browser.newPage();
  await holdWritesWhenOpening(again);
  await again.goto(`${url}#/script/${x}/edit`);
  await waitFor(again, () => window.heldWrites === 1);
  await drawAgain(again);
  assert.equal(await call(again, 'storeState'), 'loading');
  assert.equal(await again.$('#f-text'), null);
  // One that is being written now is another matter.
  await again.evaluate(() => (location.hash = '#/new/write'));
  await waitForElement(again, '#f-text');
  await again.focus('#f-text');
  await again.keyboard.type('new');
  await drawAgain(again);
  assert.equal(await value(again, '#f-text'), 'new');
  await again.evaluate(() => openGate());
  await waitForState(again, 'Saved');
  assert.deepEqual(await contents(again), [': new', 'X: only copy', 'Y: newer']);
});

test('nor one that comes back from a draft, while there is another draft of it', async (t) => {
  const { page, browser, url } = await twoScripts(t);
  const id = 'deleted-for-good';
  await leaveDrafts(page, { id, text: 'from A', over: 'old' }, { id, text: 'from B', over: 'old' });
  const again = await browser.newPage();
  await holdWritesWhenOpening(again);
  await again.goto(`${url}#/script/${id}/edit`);
  await waitFor(again, () => window.heldWrites === 1);
  await drawAgain(again);
  assert.equal(await call(again, 'storeState'), 'loading');
  assert.equal(await again.$('#f-text'), null);
  // The first draft is in the database already. Which one it is depends on the page: see `leaveDrafts`.
  const [first] = await stored(again, id, 'text');
  const second = { 'from A': 'from B', 'from B': 'from A' }[first];
  assert.ok(second, first);
  await again.evaluate(() => openGate());
  await waitForValue(again, '#f-text', first);
  assert.deepEqual(await contents(again), [`: ${first}`, `Untitled (copy): ${second}`, 'X: base', 'Y: newer']);
  assert.equal(await drafts(again), 0);
});

test('a lock that never answers does not stop the app from opening, and its draft waits', async (t) => {
  const { page, browser, url, x } = await twoScripts(t);
  await leaveDrafts(page, { id: x, text: 'only copy', over: 'base' });
  const again = await browser.newPage();
  await again.evaluateOnNewDocument(() => (LockManager.prototype.request = () => new Promise(() => {})));
  await again.goto(`${url}#/script/${x}/edit`);
  await waitForValue(again, '#f-text', 'base');
  assert.equal(await call(again, 'storeState'), 'ready');
  assert.equal(await drafts(again), 1);
  await again.close();
  await openTab({ browser, url });
  assert.deepEqual(await contents(page), ['X: only copy', 'Y: newer']);
});

test('many open tabs make the app wait once, not once for each', async (t) => {
  const { page, browser, url, x, pretendOpen } = await twoScripts(t);
  // One at a time: `leaveDrafts` would never find so many names in order.
  for (let i = 0; i < 30; i += 1) {
    const [name] = await leaveDrafts(page, { id: x, text: 'of an open tab', over: 'base' });
    await pretendOpen(name);
  }
  const again = await browser.newPage();
  const start = Date.now();
  await again.goto(url);
  await ready(again);
  const time = Date.now() - start;
  assert.ok(time < 4500, `${time} ms`); // one by one, 9000
  assert.equal(await drafts(again), 30);
});

test('a browser that refuses the locks opens, and takes the drafts as if it had none', async (t) => {
  const { page, browser, url, x } = await twoScripts(t);
  await leaveDrafts(page, { id: x, text: 'only copy', over: 'base' });
  const again = await browser.newPage();
  await again.evaluateOnNewDocument(() => {
    LockManager.prototype.request = async () => {
      throw new DOMException('refused on purpose', 'SecurityError');
    };
  });
  await again.goto(`${url}#/script/${x}/edit`);
  await waitForValue(again, '#f-text', 'only copy');
  assert.equal(await call(again, 'storeState'), 'ready');
  assert.equal(await drafts(again), 0);
  assert.deepEqual(await contents(again), ['X: only copy', 'Y: newer']);
});

test('a damaged draft stays where it is, and the others are taken', async (t) => {
  const { page, browser, url, x, y } = await twoScripts(t);
  const [damaged] = await leaveDrafts(
    page,
    { id: x, text: 'damaged', over: 'base' },
    { id: x, text: 'only copy', over: 'base' },
    { id: y, text: 'newer still', over: 'newer' },
  );
  const key = `reverb.draft.${damaged}.${x}`;
  const item = await page.evaluate((key) => {
    localStorage[key] = JSON.stringify({ ...JSON.parse(localStorage[key]), over: { text: 5 } });
    return localStorage[key];
  }, key);
  const again = await browser.newPage();
  await again.goto(`${url}#/script/${x}/edit`);
  await waitForValue(again, '#f-text', 'only copy');
  assert.equal(await call(again, 'storeState'), 'ready');
  assert.deepEqual(await contents(again), ['X: only copy', 'Y: newer still']);
  // Nor does writing in the script touch it.
  await again.bringToFront();
  await again.focus('#f-text');
  await press(again, 'Control', 'End');
  await again.keyboard.type('!');
  await waitForState(again, 'Saved');
  assert.deepEqual(await contents(again), ['X: only copy!', 'Y: newer still']);
  assert.equal(await again.evaluate((key) => localStorage[key], key), item);
  assert.equal(await drafts(again), 1);
});

for (const title of [5, null]) {
  test(`a draft of a script that is not stored, with ${title} for a title, does not stop the Library`, async (t) => {
    const { page, browser, url, x } = await twoScripts(t);
    const id = 'not-stored';
    const [damaged] = await leaveDrafts(page, { id, text: 'damaged', over: '' }, { id: x, text: 'only copy', over: 'base' });
    const key = `reverb.draft.${damaged}.${id}`;
    const item = await page.evaluate(
      (key, title) => (localStorage[key] = JSON.stringify({ ...JSON.parse(localStorage[key]), rest: { title } })),
      key,
      title,
    );
    const again = await openTab({ browser, url }, '#/library');
    assert.equal(await call(again, 'storeState'), 'ready');
    assert.deepEqual(await contents(again), ['X: only copy', 'Y: newer']);
    assert.equal(await again.evaluate((key) => localStorage[key], key), item);
    assert.equal(await drafts(again), 1);
  });
}

test('drafts are taken in a browser without `AbortSignal.timeout` too', async (t) => {
  const { page, browser, url, x } = await twoScripts(t);
  await leaveDrafts(page, { id: x, text: 'only copy', over: 'base' });
  const again = await browser.newPage();
  await again.evaluateOnNewDocument(() => delete AbortSignal.timeout);
  await again.goto(url);
  await ready(again);
  assert.equal(await call(again, 'storeState'), 'ready');
  assert.deepEqual(await contents(again), ['X: only copy', 'Y: newer']);
});

test('writing and leaving at once with Done leaves one script and no draft', async (t) => {
  const app = await startApp(t, { path: '#/new' });
  const { page } = app;
  await page.evaluate(() => {
    const area = document.getElementById('new-text');
    area.value = 'Hola a todos';
    area.dispatchEvent(new InputEvent('input', { bubbles: true }));
    document.querySelector('[data-key=done]').click();
  });
  await waitForContents(page, 'Hola a todos: Hola a todos');
  const again = await reopenAfter(app, page);
  assert.deepEqual(await contents(again), ['Hola a todos: Hola a todos']);
  assert.deepEqual(await messages(again), []);
  assert.equal(await drafts(again), 0);
});

test('a title that was emptied does not come back empty over the one it got', async (t) => {
  const app = await openEdit(t, { title: 'Old', text: 'uno' });
  const { page, id } = app;
  await erase(page, '#f-title');
  await clickButton(page, 'Done');
  await waitForContents(page, 'uno: uno');
  await update(page, id, { title: 'My good title' });
  await page.evaluate((id) => (location.hash = `#/script/${id}/edit`), id);
  await waitForElement(page, '#f-text');
  await failWrites(page, true);
  await page.focus('#f-text');
  await press(page, 'Control', 'End');
  await page.keyboard.type(' dos');
  const again = await reopenAfter(app, page);
  assert.deepEqual(await contents(again), ['My good title: uno dos']);
});

test('a new name takes the place of the one that waited in the draft', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'uno' });
  const { page, id } = app;
  await failWrites(page, true);
  await page.focus('#f-title');
  await press(page, 'End');
  await page.keyboard.type(' typed');
  await waitForState(page, 'Not saved');
  await clickButton(page, 'Done');
  await update(page, id, { title: 'Renamed' });
  const again = await reopenAfter(app, page);
  assert.deepEqual(await contents(again), ['Renamed: uno']);
});

test('a recovered text does not make the script look older', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page, id } = app;
  await typeUnsaved(page, 'typed');
  await waitForState(page, 'Not saved');
  const later = Date.now() + 1e9;
  await inDatabase(await openTab(app), 'patch', id, { edited: later });
  const again = await reopenAfter(app, page);
  assert.deepEqual(await stored(again, id, 'text', 'edited'), ['typed', later]);
});

test('a draft that this tab can neither store nor keep stays where it was', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page } = app;
  await typeUnsaved(page, 'typed');
  const full = await app.browser.newPage();
  await page.close();
  await full.evaluateOnNewDocument(() => {
    const refuse = () => {
      throw new DOMException('full on purpose', 'QuotaExceededError');
    };
    Storage.prototype.setItem = refuse;
  });
  await failWritesWhenOpening(full);
  await full.goto(app.url);
  await ready(full);
  assert.equal(await call(full, 'storeState'), 'ready');
  assert.equal((await call(full, 'getScript', app.id)).text, 'typed');
  const again = await reopenAfter(app, full);
  assert.deepEqual(await contents(again), ['T: typed']);
  assert.equal(await drafts(again), 0);
});

test('a copy that was stored just before the browser died is not made again', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page, id } = app;
  await typeUnsaved(page, 'mine');
  await waitForState(page, 'Not saved');
  await inDatabase(await openTab(app), 'patch', id, { text: 'newer' });
  const items = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.includes('draft')));
  const once = await reopenAfter(app, page);
  assert.deepEqual(await contents(once), ['T (copy): mine', 'T: newer']);
  await once.evaluate((items) => items.forEach(([key, item]) => localStorage.setItem(key, item)), items);
  const twice = await reopenAfter(app, once);
  assert.deepEqual(await contents(twice), ['T (copy): mine', 'T: newer']);
  assert.equal(await drafts(twice), 0);
});

test('a draft brings back a script that another tab is deleting, with Undo still offered', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page: a, id } = app;
  const b = await openTab(app);
  await typeUnsaved(a, 'only here');
  await call(b, 'markDeleted', [id], 'tab-b');
  const c = await reopenAfter(app, a);
  assert.deepEqual(await stored(c, id, 'text', 'deletedBy'), ['only here', null]);
  await purge(b, 'tab-b', id); // the time to undo it is over
  assert.deepEqual(await contents(c), ['T: only here']);
});

test('without a way to know which tabs are open, nothing is lost and no copy is made twice', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page: a, id, url } = app;
  await typeUnsaved(a, 'from A');
  const other = await app.browser.newPage();
  await other.evaluateOnNewDocument(() => Object.defineProperty(Navigator.prototype, 'locks', { value: undefined }));
  await other.goto(url);
  await ready(other);
  assert.deepEqual(await contents(other), ['T: from A']);
  await update(other, id, { text: 'newer' });
  for (let i = 0; i < 2; i += 1) {
    await other.reload();
    await ready(other);
    assert.deepEqual(await contents(other), ['T: newer']);
  }
  await failWrites(a, false);
  await a.bringToFront();
  await a.focus('#f-text');
  await a.keyboard.type('!');
  await waitForState(a, 'Saved');
  assert.deepEqual(await contents(other), ['T (copy): from A!', 'T: newer']);
});

test('text typed with the clock behind the date of the script is not thrown away', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base', edited: Date.now() + 1e9 });
  const { page, id } = app;
  await typeUnsaved(page, 'typed today');
  const again = await reopenAfter(app, page);
  await waitForContents(again, 'T: typed today');
  assert.ok((await stored(again, id, 'edited'))[0] > Date.now() + 1e8, 'it does not look older than before');
});

test('typing on while the text is being stored, and closing, makes no copy', async (t) => {
  const app = await openEdit(t, { title: 'T', text: '' });
  const { page } = app;
  // The database has it and the page does not hear.
  await neverHear(page);
  await page.focus('#f-text');
  await page.keyboard.type('one');
  await waitForContents(page, 'T: one');
  await page.keyboard.type(' two');
  await failWrites(page, true);
  const again = await reopenAfter(app, page);
  await waitForContents(again, 'T: one two');
});

test('words typed and taken back do not wait in the draft to replace newer ones', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page, id } = app;
  await inDatabase(page, 'patch', id, { text: 'newer' }); // another tab, and this one has not heard
  await page.focus('#f-text');
  await press(page, 'Control', 'End');
  await page.keyboard.type('x');
  await press(page, 'Backspace');
  await waitForValue(page, '#f-text', 'newer');
  await failWrites(page, true);
  await page.focus('#f-title');
  await press(page, 'End');
  await page.keyboard.type('!');
  const again = await reopenAfter(app, page);
  await waitForContents(again, 'T!: newer');
});

test('the draft of a script that was deleted for good meanwhile is not lost', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base', lang: 'es' });
  const { page: a, id } = app;
  const b = await openTab(app);
  await typeUnsaved(a, 'only here');
  await call(b, 'markDeleted', [id], 'tab-b');
  await purge(b, 'tab-b', id);
  await a.close();
  const again = await reopenAfter(app, b);
  await waitForContents(again, 'T: only here');
  assert.deepEqual(await stored(again, id, 'lang'), ['es']);
});

test('a script deleted for good here takes its own draft with it', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page, id } = app;
  await typeUnsaved(page, 'x');
  await waitForState(page, 'Not saved');
  await failWrites(page, false);
  await call(page, 'markDeleted', [id], 'tab-a');
  await purge(page, 'tab-a', id);
  assert.equal(await drafts(page), 0);
});

test('reloading right after the first letter keeps it', async (t) => {
  const { page } = await startApp(t, { path: '#/new/write' });
  await page.focus('#f-text');
  await page.keyboard.type('H');
  await page.reload();
  await ready(page);
  await waitForValue(page, '#f-text', 'H');
  assert.deepEqual(await contents(page), [': H']);
});

/** Leaves no room in localStorage, not even for one more letter. */
const fillStorage = (page) =>
  page.evaluate(() => {
    let size = 0;
    for (let step = 4 * 1024 * 1024; step >= 1; step = Math.floor(step / 2)) {
      try {
        localStorage.setItem('filler', 'x'.repeat(size + step));
        size += step;
      } catch {
        // Less, then.
      }
    }
  });

test('a title that does not fit in the draft does not take the text out of it', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page } = app;
  await failWrites(page, true);
  await erase(page, '#f-title');
  await page.focus('#f-text');
  await press(page, 'Control', 'End');
  await page.keyboard.type(' only here');
  await fillStorage(page);
  await clickButton(page, 'Done'); // the title is the first words from now on
  const again = await reopenAfter(app, page);
  assert.deepEqual(await contents(again), ['T: base only here']);
});

test('reloading with localStorage full to the last letter keeps what the draft already had', async (t) => {
  const { page } = await openEdit(t, { title: 'T', text: 'base' });
  await failWrites(page, true); // as if the page went before the database had it
  await page.focus('#f-text');
  await press(page, 'Control', 'End');
  await page.keyboard.type('!');
  await fillStorage(page);
  await page.reload();
  await ready(page);
  await waitForValue(page, '#f-text', 'base!');
  assert.deepEqual(await contents(page), ['T: base!']);
});

test('without localStorage it is written and saved all the same', async (t) => {
  const { page } = await startApp(t);
  await page.evaluateOnNewDocument(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('refused', 'SecurityError'); } });
  });
  await page.goto('about:blank');
  await page.goBack();
  await ready(page);
  await page.evaluate(() => (location.hash = '#/new/write'));
  await waitForElement(page, '#f-text');
  await page.focus('#f-text');
  await page.keyboard.type('uno');
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), [': uno']);
});

test('a damaged draft does not stop the app from opening', async (t) => {
  const { page } = await startApp(t, { scripts: [{ title: 'T', text: 'x' }] });
  await reopenWithItems(page, {
    'reverb.draft.a': '{"text":"x","edited":1}',
    'reverb.draft.tab.b': '{"text":',
    'reverb.draft.tab.c': 'null',
    'reverb.draft.tab.d': '{"text":7,"edited":1}',
    'reverb.draft.tab.e': '{"text":"x","edited":"now"}',
  });
  assert.equal(await call(page, 'storeState'), 'ready');
  assert.deepEqual(await contents(page), ['T: x']);
});

test('a draft that does not fit in the database is on screen, waits, and can be tried again', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'base' });
  const { page, id, url } = app;
  await failWrites(page, true);
  await page.focus('#f-text');
  await press(page, 'Control', 'End');
  await page.keyboard.type(' and more');
  await waitForState(page, 'Not saved');
  await page.goto('about:blank');
  await failWritesWhenOpening(page);
  await page.goto(`${url}#/script/${id}/edit`);
  await waitForElement(page, '#f-text');
  assert.equal(await value(page, '#f-text'), 'base and more');
  assert.equal(await state(page), 'Not saved');
  assert.deepEqual(await contents(page), ['T: base']);
  await page.evaluate(() => (window.failing = false));
  await clickButton(page, 'Try again');
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), ['T: base and more']);
  assert.equal(await drafts(page), 0);
});

// ---- Edit ----

test('it saves itself a moment after the last key, and says so', async (t) => {
  const { page, id } = await openEdit(t, { title: 'T', text: '', edited: 5 });
  assert.equal(await state(page), 'Saved');
  assert.equal(await heading(page), 'Edit script');
  await page.focus('#f-text');
  await page.keyboard.type('uno dos');
  assert.equal(await state(page), 'Saving');
  assert.equal(await drafts(page), 1);
  assert.deepEqual(await stored(page, id, 'text'), ['']);
  assert.match(await page.$eval('.count', (el) => el.textContent), /2 words.*about 0:02/);
  await waitForState(page, 'Saved');
  const [text, edited] = await stored(page, id, 'text', 'edited');
  assert.equal(text, 'uno dos');
  assert.ok(Date.now() - edited < 10_000);
  assert.equal(await drafts(page), 0);
});

test('hiding the page saves without waiting', async (t) => {
  const app = await openEdit(t, { title: 'T', text: '' });
  const other = await app.browser.newPage();
  await app.page.bringToFront();
  await app.page.evaluate(() => {
    // The pause never ends by itself.
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time === 400 ? 60_000 : time, ...rest);
  });
  await app.page.focus('#f-text');
  await app.page.keyboard.type('uno');
  assert.equal(await state(app.page), 'Saving');
  await other.bringToFront();
  await app.page.waitForFunction(() => document.querySelector('.save').textContent === 'Saved', { polling: 100, timeout: 5000 });
});

test('Done, Esc and the back link leave with everything saved, and Back does not return to Edit', async (t) => {
  const { page, id } = await openEdit(t, { title: 'T', text: '' });
  const script = `#/script/${id}/screen`;
  const leave = [
    () => page.click('[data-key=done]'),
    () => press(page, 'Escape'),
    () => page.click('.crumb'),
  ];
  // From the script: it is the step before.
  await page.evaluate((hash) => (location.hash = hash), script);
  await waitForHeading(page, 'T');
  const steps = await page.evaluate(() => history.length);
  for (const [i, go] of leave.entries()) {
    await page.evaluate((id) => import('./js/navigation.js').then(({ go }) => go(`/script/${id}/edit`)), id);
    assert.equal(await page.$eval('.crumb', (el) => el.textContent), 'Script');
    await page.focus('#f-text');
    await page.keyboard.type(String(i));
    await go();
    await waitForAddress(page, script);
    assert.equal((await call(page, 'getScript', id)).text.length, i + 1);
  }
  assert.equal(await page.evaluate(() => history.length), steps + 1);
  // From New: the script takes the step of Edit.
  await page.evaluate(() => (location.hash = '#/new'));
  await waitForElement(page, '#new-text');
  await page.click('#new-text');
  await page.keyboard.type('Nuevo');
  assert.equal(await page.$eval('.crumb', (el) => el.textContent), 'New');
  await page.click('[data-key=done]');
  await waitForHeading(page, 'Nuevo');
  await page.goBack();
  await waitForHeading(page, 'New script');
});

test('an old tab with Edit open and no changes does not overwrite newer text when it closes', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'old' });
  const { page: old, id } = app;
  await old.focus('#f-text');
  await old.evaluate(() => {
    // It hears nothing of the other one.
    BroadcastChannel.prototype.postMessage = () => {};
  });
  const page = await openTab(app, `#/script/${id}/edit`);
  await page.focus('#f-text');
  await press(page, 'Control', 'End');
  await page.keyboard.type(' and new');
  await waitForState(page, 'Saved');
  await old.close();
  assert.deepEqual(await contents(page), ['T: old and new']);
  await page.reload();
  await ready(page);
  assert.equal(await value(page, '#f-text'), 'old and new');
});

test('only what changed is saved: a title changed in another tab stays', async (t) => {
  const app = await openEdit(t, { title: 'T', text: 'x' });
  const { page, id } = app;
  await page.focus('#f-text');
  await press(page, 'Control', 'End');
  await page.keyboard.type('y');
  // Stored by another tab, and this one has not heard yet.
  await page.evaluate(
    (id) =>
      new Promise((resolve) => {
        indexedDB.open('reverb').onsuccess = ({ target: { result: db } }) => {
          const tx = db.transaction('scripts', 'readwrite');
          const scripts = tx.objectStore('scripts');
          scripts.get(id).onsuccess = ({ target }) => scripts.put({ ...target.result, title: 'Better' });
          tx.oncomplete = () => resolve(db.close());
        };
      }),
    id,
  );
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), ['Better: xy']);
  await waitForValue(page, '#f-title', 'Better');
});

test('switching language keeps what I typed, and the cursor', async (t) => {
  for (const size of [PHONE, COMPUTER]) {
    const { page } = await startApp(t, { size, path: '#/new/write' });
    await page.keyboard.type('Hola a todos');
    await page.focus('#f-text');
    await page.keyboard.type('Hola a todos');
    await page.evaluate(() => {
      const text = document.getElementById('f-text');
      text.setSelectionRange(4, 6);
      return import('./js/settings.js').then(({ setSetting }) => setSetting('lang', 'es'));
    });
    assert.equal(await heading(page), 'Escribe tu guion');
    assert.equal(await value(page, '#f-text'), 'Hola a todos');
    assert.deepEqual(await page.$eval('#f-text', (el) => [el === document.activeElement, el.selectionStart, el.selectionEnd]), [true, 4, 6]);
    await page.keyboard.type(',');
    await waitForState(page, 'Guardado');
    assert.deepEqual(await contents(page), [': Hola, todos']);
  }
});

test('a new script is in the language of the app, also if it changes before the first word', async (t) => {
  const { page } = await startApp(t, { path: '#/new/write' });
  await page.evaluate(() => [...document.querySelectorAll('[data-key="lang-es"]')].find((el) => el.checkVisibility()).click());
  await page.focus('#f-text');
  await page.keyboard.type('Hola a todos');
  await waitForState(page, 'Guardado');
  assert.deepEqual((await allStored(page)).map(({ lang, langSet }) => [lang, langSet]), [['es', false]]);
  assert.equal(await page.$eval('.script-lang [aria-pressed=true]', (el) => el.textContent), 'Español');
});

test('an empty new script is not kept, and it says so only if I had typed something', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  const write = () => page.evaluate(() => import('./js/navigation.js').then(({ go }) => go('/new/write')));
  await write();
  await page.click('[data-key=done]');
  await waitForHeading(page, 'New script');
  assert.deepEqual([await messages(page), await allStored(page)], [[], []]);

  // Only spaces.
  await write();
  await page.keyboard.type('  ');
  await page.goBack();
  await waitForHeading(page, 'New script');
  assert.deepEqual([await messages(page), await allStored(page)], [['Empty script not saved'], []]);

  // Written, saved and erased.
  await write();
  await page.keyboard.type('uno');
  await waitForState(page, 'Saved');
  assert.equal((await allStored(page)).length, 1);
  await erase(page, '#f-text');
  await page.click('nav .item[href="#/library"]');
  await waitForHeading(page, 'Library');
  assert.equal((await messages(page)).at(-1), 'Empty script not saved');
  await waitFor(page, async () => (await import('./js/store.js')).allScripts().length === 0);
  await sleep(100);
  assert.deepEqual(await allStored(page), []);
  assert.equal(await drafts(page), 0);
});

test('a new script that was left with text is one like the others', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  await page.click('#new-text');
  await page.keyboard.type('uno');
  await waitForState(page, 'Saved');
  await page.click('nav .item[href="#/library"]');
  await waitForHeading(page, 'Library');
  await page.goBack();
  await waitForHeading(page, 'Edit script');
  await erase(page, '#f-title');
  await erase(page, '#f-text');
  await page.click('nav .item[href="#/library"]');
  await waitForHeading(page, 'Library');
  await waitForContents(page, ': ');
  assert.deepEqual(await messages(page), []);
});

test('a script that is not new can be left empty', async (t) => {
  const { page } = await openEdit(t, { title: '', text: 'uno' });
  await erase(page, '#f-text');
  await page.click('[data-key=done]');
  await waitForHeading(page, 'Untitled');
  await waitFor(page, async () => !(await import('./js/store.js')).unsavedCode());
  assert.deepEqual(await messages(page), []);
  assert.equal((await allStored(page)).length, 1);
});

test('an empty title becomes the first six words', async (t) => {
  const { page } = await startApp(t, { path: '#/new/write' });
  await page.focus('#f-text');
  await page.keyboard.type('Hola a todos, hoy vamos a hablar de luces.');
  assert.equal(await value(page, '#f-title'), '');
  await page.click('[data-key=done]');
  await waitForHeading(page, 'Hola a todos, hoy vamos a');
  await page.waitForFunction(() => import('./js/store.js').then((store) => store.unsavedCode() === null));
  await sleep(100);
  assert.deepEqual(await contents(page), ['Hola a todos, hoy vamos a: Hola a todos, hoy vamos a hablar de luces.']);
});

test('the language is guessed until I choose it', async (t) => {
  const { page } = await startApp(t, { path: '#/new/write' });
  const chosen = () => page.$eval('.script-lang [aria-pressed=true]', (el) => el.textContent);
  const languages = () => page.$$eval('#f-title, #f-text', (all) => all.map((el) => el.lang));
  await page.focus('#f-text');
  await page.keyboard.type('Hola a todos y bienvenidos');
  assert.equal(await chosen(), 'English');
  await page.keyboard.type(ES_20_WORDS.slice('Hola a todos y bienvenidos'.length));
  assert.equal(await chosen(), 'Spanish');
  assert.deepEqual(await languages(), ['es', 'es']);
  await waitForState(page, 'Saved');
  const [{ id }] = await allStored(page);
  assert.deepEqual(await stored(page, id, 'lang', 'langSet'), ['es', false]);
  await clickButton(page, 'English');
  await waitForState(page, 'Saved');
  assert.deepEqual(await stored(page, id, 'lang', 'langSet'), ['en', true]);
  await page.focus('#f-text');
  await page.keyboard.type(ES_20_WORDS);
  await waitForState(page, 'Saved');
  assert.deepEqual(await stored(page, id, 'lang'), ['en']);
  assert.deepEqual(await languages(), ['en', 'en']);
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'en');
});

test('a language chosen before the first word is the one of the script', async (t) => {
  const { page } = await startApp(t, { path: '#/new/write' });
  await clickButton(page, 'Spanish');
  await page.focus('#f-text');
  await page.keyboard.type(EN_20_WORDS);
  await waitForState(page, 'Saved');
  const [{ lang, langSet }] = await allStored(page);
  assert.deepEqual([lang, langSet], ['es', true]);
});

test('the text field grows and the page scrolls, without jumping', async (t) => {
  const { page } = await openEdit(t, { title: 'T', text: 'uno dos tres cuatro cinco seis siete ocho\n'.repeat(100) }, { size: PHONE });
  const sizes = () => page.$eval('#f-text', (el) => [el.scrollHeight - el.clientHeight, el.clientHeight, document.documentElement.scrollHeight]);
  await page.evaluate(() => document.fonts.ready);
  const [hidden, height, whole] = await sizes();
  assert.ok(hidden <= 0, `${hidden} px of the text are out of sight`);
  assert.ok(height > 2500 && whole > height);
  await page.setViewport({ ...PHONE, width: 320 }); // the same text takes more lines
  await waitFor(page, (height) => document.getElementById('f-text').clientHeight > height, height);
  assert.ok((await sizes())[0] <= 0);

  await page.focus('#f-text');
  await page.$eval('#f-text', (el) => el.setSelectionRange(2000, 2000));
  await page.keyboard.type('x');
  await page.evaluate(() => scrollBy(0, -100)); // the cursor is still in view: nothing has to move
  const scroll = await page.evaluate(() => scrollY);
  assert.ok(scroll > 500);
  await page.keyboard.type('yz');
  assert.equal(await page.evaluate(() => scrollY), scroll);

  const before = (await sizes())[1];
  await page.keyboard.type('\n\n\n');
  assert.ok((await sizes())[1] > before);
  await erase(page, '#f-text');
  assert.ok((await sizes())[1] < 600);
  assert.ok((await sizes())[1] >= 844 / 2, 'at least half of the height');
});

// ---- the text and what was recorded ----

const HINT = 'You will need to record again if the words are different.';
const isHinted = (page) => page.evaluate((text) => document.querySelector('main').innerText.includes(text), HINT);
const waitForHint = (page, isThere) =>
  waitFor(page, (text, isThere) => document.querySelector('main').innerText.includes(text) === isThere, HINT, isThere);

/** Keeps in `window.said` all that a screen reader is told from now on. */
const listen = (page) =>
  page.evaluate(() => {
    window.said = [];
    const live = document.getElementById('live');
    new MutationObserver(() => window.said.push(live.textContent)).observe(live, { childList: true });
  });

for (const [where, size] of Object.entries({ 'a phone': PHONE, 'a computer': COMPUTER })) {
  test(`other words than the recorded ones are told while they are there, on ${where}`, async (t) => {
    const { page, id } = await openEdit(t, { title: 'T', text: 'uno dos\n'.repeat(60) }, { size });
    await saveRecording(page, id, { seconds: 2 });
    await listen(page);
    await page.focus('#f-text');
    await page.$eval('#f-text', (el) => el.setSelectionRange(el.value.length - 1, el.value.length - 1));
    await page.keyboard.type('  ');
    assert.equal(await isHinted(page), false, 'more space is not other words');
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const place = () => page.$eval('#f-text', (el) => el.getBoundingClientRect().top);
    const before = await place();

    await page.keyboard.type('tres');
    assert.equal(await isHinted(page), true);
    assert.equal((await cursor(page))[0], 'f-text');
    assert.equal(await place(), before, 'the text stays where it was');
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const atTheEnd = await place();
    for (let i = 0; i < 4; i += 1) await page.keyboard.press('Backspace');
    assert.equal(await isHinted(page), false, 'they are the same words again');
    assert.equal(await place(), atTheEnd, 'also at the end of the page');
    await page.keyboard.type('más');
    assert.equal(await isHinted(page), true);
    assert.deepEqual(await page.evaluate(() => window.said), [HINT], 'it is read aloud once');
  });
}

test('without a recording, or without words in it or in the text, there is nothing to tell', async (t) => {
  const { page, id } = await openEdit(t, { title: 'T', text: 'uno dos' });
  await page.focus('#f-text');
  await page.keyboard.type('tres ');
  assert.equal(await isHinted(page), false);
  const wordless = await create(page, { title: 'Without words', text: '' });
  await saveRecording(page, wordless, { seconds: 2 });
  await page.evaluate((id) => (location.hash = `#/script/${id}/edit`), wordless);
  await waitForValue(page, '#f-title', 'Without words');
  await page.focus('#f-text');
  await page.keyboard.type('uno');
  assert.equal(await isHinted(page), false);
  await saveRecording(page, id, { seconds: 2, text: 'otras palabras' });
  await page.evaluate((id) => (location.hash = `#/script/${id}/edit`), id);
  await waitForValue(page, '#f-title', 'T');
  assert.equal(await isHinted(page), true, 'they were different already');
  await erase(page, '#f-text');
  assert.equal(await isHinted(page), false);
});

test('the hint follows the recordings that other tabs keep, remove and bring back', async (t) => {
  const { page, other, id } = await besideAnother(t, { title: 'T', text: 'uno dos' });
  await page.$eval('#f-text', (el) => el.setSelectionRange(3, 3));
  const recording = await saveRecording(other, id, { seconds: 2, text: 'otras palabras' });
  await waitForHint(page, true);
  await other.evaluate((id) => void import('./js/undo.js').then(({ removeRecording }) => removeRecording(id)), recording);
  await waitForHint(page, false);
  await other.bringToFront();
  await other.waitForSelector('#toast .btn', { timeout: 5000 });
  await other.click('#toast .btn');
  await page.bringToFront();
  await waitForHint(page, true);

  // With two takes, first one has to be chosen: that is what the script says too.
  await saveRecording(other, id, { seconds: 2, state: 'waiting', text: 'uno dos' });
  await waitForHint(page, false);
  await other.evaluate((id) => void import('./js/undo.js').then(({ chooseTake }) => chooseTake(id, 'current')), id);
  await waitForHint(page, true);
  assert.deepEqual(await cursor(page), ['f-text', 3]);
});

// ---- when it can't be saved ----

test('it says when it could not save, and trying again solves it', async (t) => {
  const { page, id } = await openEdit(t, { title: 'T', text: '' });
  await failWrites(page, true);
  await page.focus('#f-text');
  await page.keyboard.type('uno');
  await waitForState(page, 'Not saved');
  assert.match(await page.$eval('.storage-line', (el) => el.textContent), /aren't saved.*Try again/);
  await page.keyboard.type(' dos');
  await waitForState(page, 'Not saved');
  assert.equal(await value(page, '#f-text'), 'uno dos');
  await failWrites(page, false);
  await clickButton(page, 'Try again');
  await waitForState(page, 'Saved');
  assert.deepEqual(await stored(page, id, 'text'), ['uno dos']);
});

test('in a browser that keeps nothing it never says Saved', async (t) => {
  const app = await startApp(t);
  const { page, url } = app;
  await page.goto('about:blank');
  await page.evaluateOnNewDocument(() => {
    window.said = new Set();
    new MutationObserver(() => said.add(document.querySelector('.save')?.textContent)).observe(document, { childList: true, subtree: true });
    IDBFactory.prototype.open = () => {
      throw new DOMException('on purpose', 'SecurityError');
    };
    IDBFactory.prototype.databases = async () => [];
  });
  await page.goto(`${url}#/new/write`);
  await waitForElement(page, '#f-text');
  await page.focus('#f-text');
  await page.keyboard.type('uno');
  await waitForState(page, 'Not saved');
  assert.equal(await page.evaluate(() => said.has('Saved')), false);
  assert.match(await page.$eval('.storage-line', (el) => el.textContent), /isn't saving data/);
  await page.click('[data-key=done]');
  await waitForHeading(page, 'uno');
});

test('a new script can be written also when the others would not open', async (t) => {
  const app = await startApp(t, { scripts: [{ title: 'T', text: 'x' }] });
  const { page, url } = app;
  await page.goto('about:blank');
  await page.evaluateOnNewDocument(() => {
    const { open } = IDBFactory.prototype;
    window.broken = true;
    IDBFactory.prototype.open = function (...args) {
      if (!window.broken) return open.apply(this, args);
      const request = { error: new DOMException('on purpose', 'UnknownError') };
      setTimeout(() => request.onerror());
      return request;
    };
  });
  await page.goto(`${url}#/new`);
  await ready(page);
  await page.click('#new-text');
  await page.keyboard.type('uno');
  await waitForState(page, 'Not saved');
  await page.keyboard.type(' dos');
  await page.evaluate(() => (window.broken = false));
  await clickButton(page, 'Try again');
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), [': uno dos', 'T: x']);
  assert.equal(await value(page, '#f-text'), 'uno dos');
});

// ---- another tab ----

/** Edit open in `page`, and the same script within reach of another tab. */
async function besideAnother(t, fields) {
  const app = await openEdit(t, fields);
  const other = await openTab(app);
  await app.page.bringToFront();
  await app.page.focus('#f-text');
  return { ...app, other };
}

test('with nothing to save here, Edit shows what another tab writes and the cursor stays', async (t) => {
  const { page, other, id } = await besideAnother(t, { title: 'T', text: 'uno dos' });
  await page.$eval('#f-text', (el) => el.setSelectionRange(3, 3));
  await update(other, id, { title: 'Better', text: 'uno dos tres' });
  await waitForValue(page, '#f-text', 'uno dos tres');
  assert.equal(await value(page, '#f-title'), 'Better');
  assert.deepEqual(await cursor(page), ['f-text', 3]);
  assert.match(await page.$eval('.count', (el) => el.textContent), /3 words/);
  assert.equal(await state(page), 'Saved');
});

test('what I am typing is not replaced by what another tab writes', async (t) => {
  const { page, other, id } = await besideAnother(t, { title: 'T', text: '' });
  await page.evaluate(() => {
    const { setTimeout: wait } = window;
    window.setTimeout = (work, time, ...rest) => wait(work, time === 400 ? 1500 : time, ...rest);
  });
  await page.keyboard.type('mine');
  await update(other, id, { text: 'theirs' });
  await page.evaluate(() => import('./js/store.js').then(({ refresh }) => refresh()));
  assert.equal(await value(page, '#f-text'), 'mine');
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), ['T: mine']);
});

test('a script deleted for good in another tab while I type is still here, and is saved', async (t) => {
  const { page, other, id } = await besideAnother(t, { title: 'T', text: '' });
  await page.keyboard.type('uno');
  await waitForState(page, 'Saved');
  await call(other, 'markDeleted', [id], 'tab-b');
  await purge(other, 'tab-b', id);
  await waitForState(page, 'Not saved'); // true: it is nowhere else now
  assert.equal(await value(page, '#f-text'), 'uno');
  await page.keyboard.type(' dos');
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), ['T: uno dos']);
  assert.deepEqual(await cursor(page), ['f-text', 7]);
});

test('a script deleted in another tab, with nothing typed here, is gone here too, and back with Undo', async (t) => {
  const { page, other, id } = await besideAnother(t, { title: 'T', text: 'x' });
  await call(other, 'markDeleted', [id], 'tab-b');
  await waitForHeading(page, "This script isn't on this device");
  await call(other, 'restoreDeleted', [id]);
  await waitForValue(page, '#f-text', 'x');
});

test('when my text ends in a copy, Edit goes on in the copy, with the cursor where it was', async (t) => {
  const { page, other, id } = await besideAnother(t, { title: 'T', text: '' });
  await failWrites(page, true);
  await page.keyboard.type('mine');
  await waitForState(page, 'Not saved');
  await update(other, id, { text: 'theirs' });
  await page.$eval('#f-text', (el) => el.setSelectionRange(2, 2));
  await failWrites(page, false);
  await clickButton(page, 'Try again');
  await waitForValue(page, '#f-title', 'T (copy)');
  const copy = (await allStored(page)).find((script) => script.id !== id);
  assert.equal(await address(page), `#/script/${copy.id}/edit`);
  assert.equal(await page.$eval('#f-text', (el) => el.selectionStart), 2);
  await waitForState(page, 'Saved');
  await page.focus('#f-text');
  await page.keyboard.type('!');
  await waitForState(page, 'Saved');
  assert.deepEqual(await contents(page), ['T (copy): mi!ne', 'T: theirs']);
  assert.equal(await drafts(page), 0);
  await page.click('[data-key=done]');
  await waitForHeading(page, 'T (copy)');
  await page.reload();
  await ready(page);
  assert.equal(await heading(page), 'T (copy)');
  assert.deepEqual(await contents(page), ['T (copy): mi!ne', 'T: theirs']);
});

test('on a computer what went wrong with a file does not move the ways to begin', async (t) => {
  const { page } = await startApp(t, { size: COMPUTER, path: '#/new' });
  const boxes = () =>
    page.$$eval('.opt', (all) =>
      all.filter((each) => each.checkVisibility()).map((each) => {
        const { x, y, width, height } = each.getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  const before = await boxes();
  assert.equal(before.length, 3);
  await dropFiles(page, [['foto.png', 'nothing']]);
  await page.waitForSelector('main [role=alert]:not(:empty)', { timeout: 5000 });
  assert.deepEqual(await boxes(), before);
});

test('a file that the system knows nothing of keeps the kind of audio that its name says', async (t) => {
  const { page } = await startApp(t, { path: '#/new' });
  const mimes = await page.evaluate(async (sound) => {
    const { readAudioFile } = await import('./js/files.js');
    const mimeOf = async (name, type) => (await readAudioFile(new File([Uint8Array.fromBase64(sound)], name, { type }))).mime;
    return Promise.all([mimeOf('a.mov', ''), mimeOf('a.3GP', ''), mimeOf('a.mov', 'audio/x-other'), mimeOf('a.constructor', '')]);
  }, toneFile(1).toString('base64'));
  assert.deepEqual(mimes, ['video/quicktime', 'audio/3gpp', 'audio/x-other', '']);
});
