import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { MAX_JSON, NewerBackup, backupName, beginsLikeBackup, makeBackup, newScripts, readBackup } from '../../web/js/backup.js';
import { openZip, writeZip } from '../../web/js/zip.js';

const NOW = new Date(2026, 11, 28, 15).getTime();
const utf8 = (text) => new TextEncoder().encode(text);
const bytes = async (blob) => new Uint8Array(await blob.arrayBuffer());
const zipOf = (content, name = 'reverb.json') => writeZip([{ name, data: utf8(JSON.stringify(content)) }]);
const jsonOf = (content) => new Blob([JSON.stringify(content)]);

let made = 0;
const s = (title, text, more = {}) => ({
  id: (made += 1).toString(16).padStart(32, '0'),
  title,
  text,
  lang: 'es',
  langSet: true,
  lastMode: 'screen',
  created: 1,
  edited: 2,
  opened: 3,
  ...more,
});
const backupWith = (scripts, more = {}) => zipOf({ format: 'reverb-backup', version: 1, scripts, ...more });

const MIME = 'audio/webm;codecs=opus';
/** A recording of a script, as recordings.js has it. */
const rec = (script, more = {}) => ({
  id: (made += 1).toString(16).padStart(32, '0'),
  script: script.id,
  state: 'current',
  source: 'mic',
  mime: MIME,
  bytes: 5,
  seconds: 2.5,
  speed: 1.2,
  wave: [0, 0.25, 1],
  text: 'línea 1',
  lang: 'es',
  created: 1000 + made,
  cut: false,
  deletedBy: null,
  ...more,
});
const withAudio = (recording, sound = 'sound') => ({ recording: { ...recording, bytes: utf8(sound).length }, audio: new Blob([sound]) });
const scriptsOnly = (scripts) => ({ scripts, recordings: [] });

/** What a backup with a script and a recording says of itself, and its audio, to change them and pack them again. */
async function opened(...recordings) {
  const script = s('A', 'uno');
  const own = recordings.length > 0 ? recordings : [{}];
  const list = own.map((more, i) => withAudio(rec(script, more), `sound${i}`));
  const files = await openZip(await makeBackup([script], list, NOW));
  const content = JSON.parse(await (await files.get('reverb.json').read()).text());
  const audio = [];
  for (const [name, file] of files) if (name !== 'reverb.json') audio.push({ name, data: await file.read() });
  return { content, audio };
}
const packed = ({ content, audio }) => writeZip([{ name: 'reverb.json', data: utf8(JSON.stringify(content)) }, ...audio]);

test('a backup comes back the same', async () => {
  const list = [s('¿Ñandú?', 'línea 1\nlínea 2 🎥'), s('', '', { lang: 'en', langSet: false, lastMode: null, created: 0 })];
  assert.deepEqual(await readBackup(await makeBackup(list, [], NOW)), scriptsOnly(list));
});

test('the file says what it is and when it was made, and can be read without Reverb', async () => {
  const script = s('A', 'uno');
  const { recording, audio } = withAudio(rec(script));
  const files = await openZip(await makeBackup([script], [{ recording, audio }], NOW));
  const file = `audio/${recording.id}.webm`;
  assert.deepEqual([...files.keys()], ['reverb.json', file], 'beginsLikeBackup needs the first one to be the first');
  const { cut, deletedBy, ...saved } = recording;
  assert.deepEqual(JSON.parse(await (await files.get('reverb.json').read()).text()), {
    format: 'reverb-backup',
    version: 2,
    created: new Date(NOW).toISOString(),
    scripts: [script],
    recordings: [{ ...saved, file }],
  });
  assert.equal(await (await files.get(file).read()).text(), 'sound');
});

test('scripts and recordings come back the same', async () => {
  const [a, b] = [s('A', 'uno'), s('B', 'dos')];
  const list = [
    withAudio(rec(a), 'the one that is used'),
    withAudio(rec(a, { state: 'waiting', source: 'file', mime: 'audio/mpeg', wave: null, text: '', lang: 'en', created: 0 }), 'other'),
    withAudio(rec(b, { seconds: 0 }), ''),
  ];
  const back = await readBackup(await makeBackup([a, b], list, NOW));
  assert.deepEqual(back.scripts, [a, b]);
  assert.deepEqual(back.recordings.map(({ recording }) => recording), list.map(({ recording }) => recording));
  const sounds = await Promise.all(back.recordings.map(({ audio }) => audio.text()));
  assert.deepEqual(sounds, ['the one that is used', 'other', '']);
});

test('the longest wave that the app makes fits, and a longer one is left out', async () => {
  const script = s('A', 'uno');
  const list = [rec(script, { wave: Array(144).fill(0.5) }), rec(script, { state: 'waiting', wave: Array(145).fill(0.5) })];
  const back = await readBackup(await makeBackup([script], list.map((each) => withAudio(each)), NOW));
  assert.deepEqual(back.recordings.map(({ recording }) => recording.wave), [list[0].wave, null]);
});

test('what happened to a recording here does not go with it', async () => {
  const script = s('A', 'uno');
  const back = await readBackup(await makeBackup([script], [withAudio(rec(script, { cut: true, locked: true, touched: 5 }))], NOW));
  const [{ recording }] = back.recordings;
  assert.equal(recording.cut, false);
  assert.deepEqual(Object.keys(recording).sort(), Object.keys(rec(script)).sort());
});

test('each audio has the ending that other programs know, whatever its type says', async () => {
  const types = { 'audio/webm': 'webm', 'audio/mp4;codecs=mp4a.40.2': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-m4a': 'm4a' };
  for (const [mime, ending] of Object.entries({ ...types, '': 'audio', '../../a/..': 'audio', 'audio/a b\\c': 'audio' })) {
    const script = s('A', 'uno');
    const recording = rec(script, { mime });
    const backup = await makeBackup([script], [withAudio(recording)], NOW);
    assert.equal([...(await openZip(backup)).keys()][1], `audio/${recording.id}.${ending}`, mime);
    assert.equal((await readBackup(backup)).recordings[0].recording.mime, mime);
  }
});

test('a backup of the first version still opens', async () => {
  // Made with the code of that version.
  const file = new Blob([await readFile('tests/fixtures/backup-version-1.zip')]);
  const { scripts, recordings } = await readBackup(file);
  assert.deepEqual(recordings, []);
  assert.deepEqual(scripts.map(({ title, text, lang, created }) => [title, text, lang, created]), [
    ['¿Café o té?', 'Hoy pruebo el café de la esquina.\n\nY mañana, el té. ☕', 'es', 1798000000000],
    ['', 'Three plants for a dark room', 'en', 1798100000000],
  ]);
  const json = await (await openZip(file)).get('reverb.json').read();
  assert.deepEqual(await readBackup(json), { scripts, recordings }, 'also only the file inside');
});

test('one wrong byte in an audio refuses the whole file', async () => {
  const script = s('A', 'uno');
  const good = await bytes(await makeBackup([script], [withAudio(rec(script), 'the only sound')], NOW));
  const at = Buffer.from(good).indexOf('the only sound');
  for (const place of [at, at + 13]) {
    const broken = good.slice();
    broken[place] ^= 1;
    await assert.rejects(readBackup(new Blob([broken])), /damaged/);
  }
});

test('a recording without its file, or of a script that is not there, refuses the whole file', async () => {
  const good = await opened({}, { state: 'waiting' });
  assert.equal((await readBackup(await packed(good))).recordings.length, 2);
  const change = (i, more) => ({
    audio: good.audio,
    content: { ...good.content, recordings: good.content.recordings.map((each, j) => (i === j ? { ...each, ...more } : each)) },
  });
  const [first, second] = good.content.recordings;
  const cases = {
    'without its file': { ...good, audio: good.audio.slice(0, 1) },
    'a file with another name': change(1, { file: 'audio/other.webm' }),
    'a file outside of the backup': change(1, { file: `../${second.file}` }),
    'the file of another one': change(1, { file: first.file }),
    'fewer bytes than its file': change(1, { bytes: second.bytes - 1 }),
    'more bytes than its file': change(1, { bytes: second.bytes + 1 }),
    'of a script that is not there': change(1, { script: 'f'.repeat(32) }),
    'two current ones': change(1, { state: 'current' }),
    'two that wait': change(0, { state: 'waiting' }),
    'two scripts with the same id': { ...good, content: { ...good.content, scripts: [good.content.scripts[0], good.content.scripts[0]] } },
  };
  for (const [name, wrong] of Object.entries(cases)) await assert.rejects(readBackup(await packed(wrong)), Error, name);
  await assert.rejects(readBackup(jsonOf(good.content)), Error, 'only the file inside');
});

test('no audio is read before everything else is right', async (t) => {
  const { content, audio } = await opened({}, { state: 'waiting' });
  content.recordings[1].speed = 9;
  const file = await packed({ content, audio });
  const read = [];
  const { slice } = Blob.prototype;
  t.mock.method(Blob.prototype, 'slice', function (...args) {
    const part = slice.apply(this, args);
    read.push(part.size);
    return part;
  });
  await assert.rejects(readBackup(file), /speed/);
  assert.equal(read.includes(audio[0].data.size), false);
});

test('one bad recording and nothing comes out', async () => {
  const bad = {
    id: [undefined, 7, '', '../a'],
    script: [undefined, null, 7, ''],
    state: [undefined, null, 'taking', 7],
    source: [undefined, null, 'other'],
    file: [undefined, null, 7, ''],
    mime: [undefined, null, 7],
    bytes: [undefined, null, '6', -1, 1.5, 1e300],
    seconds: [undefined, null, '1', -1, 1e300],
    speed: [undefined, null, '1', 0, 0.59, 1.51],
    wave: [undefined, 7, 'text', {}, [null], ['0'], [1.01], [-0.1], Array(145).fill(0.5)],
    text: [undefined, null, 7],
    lang: [undefined, null, 'fr'],
    created: [undefined, null, '1', -1, 1.5, 1e300],
  };
  const good = await opened();
  assert.deepEqual(Object.keys(bad).sort(), Object.keys(good.content.recordings[0]).sort(), 'every field is tried');
  const withRecordings = (recordings) => packed({ ...good, content: { ...good.content, recordings } });
  for (const [name, values] of Object.entries(bad)) {
    for (const value of values) {
      const file = await withRecordings([{ ...good.content.recordings[0], [name]: value }]);
      await assert.rejects(readBackup(file), new RegExp(`wrong ${name}|without its file`), `${name}: ${JSON.stringify(value)}`);
    }
  }
  for (const recordings of [undefined, null, {}, 'text', [null], [7], [[]]]) {
    await assert.rejects(readBackup(await withRecordings(recordings)), Error, JSON.stringify(recordings));
  }
});

test('restoring adds with new ids and skips exact copies', () => {
  const [a, b] = [s('A', 'uno'), s('B', 'dos')];
  const { scripts: added } = newScripts(scriptsOnly([a, b]), scriptsOnly([a]));
  assert.equal(added.length, 1);
  assert.equal(added[0].title, 'B');
  assert.notEqual(added[0].id, b.id);
  assert.match(added[0].id, /^[0-9a-f]{32}$/);
  assert.deepEqual({ ...added[0], id: b.id }, b);
});

test('an exact copy has the same title, text and language', () => {
  const here = s('A', 'uno');
  const same = s('A', 'uno', { langSet: false, lastMode: null, edited: 9 });
  assert.deepEqual(newScripts(scriptsOnly([same]), scriptsOnly([here])), scriptsOnly([]));
  const others = [s('A ', 'uno'), s('A', 'Uno'), s('A', 'uno', { lang: 'en' }), s('Au', 'no')];
  assert.equal(newScripts(scriptsOnly(others), scriptsOnly([here])).scripts.length, 4);
});

test('restoring twice adds nothing the second time', () => {
  const [a, b] = [s('A', 'uno'), s('B', 'dos')];
  const backup = {
    scripts: [a, b],
    recordings: [withAudio(rec(a), 'one'), withAudio(rec(a, { state: 'waiting' }), 'other'), withAudio(rec(b), 'third')],
  };
  const added = newScripts(backup, scriptsOnly([]));
  assert.deepEqual(added.recordings.map(({ audio }) => audio), backup.recordings.map(({ audio }) => audio));
  const [first, second, third] = added.recordings.map(({ recording }) => recording);
  assert.deepEqual([first.script, second.script, third.script], [added.scripts[0].id, added.scripts[0].id, added.scripts[1].id]);
  const ids = [...added.scripts, first, second, third].map(({ id }) => id);
  const before = [a, b, ...backup.recordings.map(({ recording }) => recording)].map(({ id }) => id);
  assert.equal(new Set([...ids, ...before]).size, 10, 'each with an id of its own');
  assert.deepEqual({ ...first, id: '', script: '' }, { ...backup.recordings[0].recording, id: '', script: '' });

  // In another order, as the database gives them.
  const here = { scripts: added.scripts, recordings: added.recordings.toReversed() };
  assert.deepEqual(newScripts(backup, here), scriptsOnly([]));
});

test('the same text is another script only if it brings a recording that is not in that one', () => {
  const here = s('A', 'uno');
  const own = rec(here, { created: 1, bytes: 5 });
  const existing = { scripts: [here], recordings: [{ recording: own }] };
  const same = (script, more) => ({ audio: new Blob(['sound']), recording: { ...own, id: 'f'.repeat(32), script: script.id, ...more } });
  const cases = [
    [[{}], 0, 'the same one'],
    [[{ state: 'waiting', seconds: 9, speed: 0.7, text: 'other' }], 0, 'what can change in a recording does not count'],
    [[{ created: 2 }], 1, 'made at another moment'],
    [[{ bytes: 6 }], 1, 'of another size'],
    [[{}, { created: 2, state: 'waiting' }], 1, 'one more'],
    [[], 0, 'none: the one that is here has everything, and more'],
  ];
  for (const [recordings, count, name] of cases) {
    const script = s('A', 'uno');
    const incoming = { scripts: [script], recordings: recordings.map((more) => same(script, more)) };
    const added = newScripts(incoming, existing);
    assert.deepEqual([added.scripts.length, added.recordings.length], [count, count * recordings.length], name);
  }
});

test('two equal scripts here do not count as one that has the recordings of both', () => {
  const here = [s('A', 'uno'), s('A', 'uno')];
  const own = here.map((script, i) => ({ recording: rec(script, { created: i }) }));
  const existing = { scripts: here, recordings: own };
  /** A backup with a script for each list, that has the recordings made at those moments. */
  const backupOf = (...lists) => {
    const scripts = lists.map(() => s('A', 'uno'));
    const places = ['current', 'waiting'];
    const recordings = lists.flatMap((dates, i) => dates.map((created, j) => withAudio(rec(scripts[i], { created, state: places[j] }))));
    return { scripts, recordings };
  };
  const both = newScripts(backupOf([0, 1]), existing);
  assert.deepEqual([both.scripts.length, both.recordings.length], [1, 2]);
  assert.deepEqual(both.recordings.map(({ recording }) => recording.state), ['current', 'waiting']);
  const after = { scripts: [...here, ...both.scripts], recordings: [...own, ...both.recordings] };
  assert.deepEqual(newScripts(backupOf([0, 1]), after), scriptsOnly([]), 'and only once');

  assert.deepEqual(newScripts(backupOf([1], [0], []), existing), scriptsOnly([]), 'each is in one of them');
  const some = newScripts(backupOf([1], [2]), existing);
  assert.deepEqual(some.recordings.map(({ recording }) => recording.created), [2]);
  assert.equal(some.recordings[0].recording.script, some.scripts[0].id);
});

test('two equal scripts in one backup both come back, each with its id', () => {
  const twice = [s('A', 'uno'), s('A', 'uno')];
  const added = newScripts(scriptsOnly(twice), scriptsOnly([]));
  assert.equal(new Set(added.scripts.map(({ id }) => id)).size, 2);
  assert.deepEqual(newScripts(scriptsOnly(twice), added), scriptsOnly([]));
});

test('a damaged, foreign or newer file is refused', async () => {
  const good = await bytes(await makeBackup([s('A', 'uno')], [], NOW));
  const broken = good.slice();
  broken[60] ^= 1;
  await assert.rejects(readBackup(new Blob([broken])));
  await assert.rejects(readBackup(new Blob([good.slice(0, 40)])));
  await assert.rejects(readBackup(await backupWith([], { version: 3 })), /version/);
  await assert.rejects(readBackup(await zipOf({ format: 'otro' })), /not a backup/i);
  await assert.rejects(readBackup(await zipOf({ format: 'reverb-backup', version: 1 }, 'other.json')), /reverb\.json/);
  for (const content of [null, 7, 'reverb-backup', [], {}]) await assert.rejects(readBackup(await zipOf(content)));
  for (const data of [utf8('{"format":'), utf8(''), new Uint8Array([0x22, 0xff, 0x22])]) {
    await assert.rejects(readBackup(await writeZip([{ name: 'reverb.json', data }])));
  }
});

test('a backup of a newer version is told apart, also if this one could not read the rest', async () => {
  const newer = { format: 'reverb-backup', version: 3, scripts: { other: 'shape' }, recordings: [] };
  await assert.rejects(readBackup(await zipOf(newer)), NewerBackup);
  await assert.rejects(readBackup(jsonOf(newer)), NewerBackup);
  const isOther = (error) => !(error instanceof NewerBackup);
  await assert.rejects(readBackup(await zipOf({ ...newer, format: 'otro' })), isOther);
  for (const version of [undefined, null, 0, -1, 1.5, '2', [2]]) {
    await assert.rejects(readBackup(await backupWith([], { version })), isOther, JSON.stringify(version));
  }
});

test('one bad script and nothing comes out', async () => {
  const bad = {
    id: [undefined, 7, '', '../a', 'A'.repeat(32)],
    title: [undefined, null, 7, ['a']],
    text: [undefined, null, 7, {}],
    lang: [undefined, null, 'fr', 7],
    langSet: [undefined, null, 1, 'true'],
    lastMode: [undefined, 'other', 7, true],
    created: [undefined, null, '1', -1, 1.5, 1e300],
    edited: [undefined, null],
    opened: [undefined, null],
  };
  assert.deepEqual(Object.keys(bad), Object.keys(s('', '')), 'every field is tried');
  for (const [name, values] of Object.entries(bad)) {
    for (const value of values) {
      const file = await backupWith([s('A', 'uno'), s('B', 'dos', { [name]: value })]);
      await assert.rejects(readBackup(file), new RegExp(name), `${name}: ${JSON.stringify(value)}`);
    }
  }
  for (const script of [null, 7, 'text', []]) await assert.rejects(readBackup(await backupWith([script])));
  for (const scripts of [undefined, null, {}, 'text']) await assert.rejects(readBackup(await backupWith(scripts)));
});

test('what it does not know stays out', async () => {
  const script = s('A', 'uno');
  const extra = JSON.parse(`{"deletedBy":"tab","rec":{},"__proto__":{"text":"x"}}`);
  assert.deepEqual(await readBackup(await backupWith([{ ...script, ...extra }], { settings: {} })), scriptsOnly([script]));
});

test('a backup whose folder was compressed again opens', async () => {
  const list = [s('A', 'uno')];
  const content = { format: 'reverb-backup', version: 1, scripts: list };
  assert.deepEqual(await readBackup(await zipOf(content, 'reverb-backup-2026-12-28/reverb.json')), scriptsOnly(list));
  const data = utf8(JSON.stringify(content));
  const two = await writeZip([{ name: 'a/reverb.json', data }, { name: 'b/reverb.json', data }]);
  await assert.rejects(readBackup(two), /reverb\.json/);

  const { content: whole, audio } = await opened();
  const inside = [{ name: 'reverb.json', data: utf8(JSON.stringify(whole)) }, ...audio];
  const folder = await writeZip(inside.map(({ name, data: each }) => ({ name: `some folder/${name}`, data: each })));
  assert.equal(await (await readBackup(folder)).recordings[0].audio.text(), 'sound0');
});

test('the file inside a backup opens by itself too, with the same checks', async () => {
  const list = [s('¿Ñandú?', 'línea 1\nlínea 2 🎥')];
  const content = { format: 'reverb-backup', version: 1, scripts: list };
  const text = JSON.stringify(content, null, 2);
  for (const each of [text, `\ufeff${text}`, `\n ${text}`]) {
    assert.deepEqual(await readBackup(new Blob([each])), scriptsOnly(list));
  }
  const wrong = [{ ...content, version: 3 }, { ...content, format: 'otro' }, { ...content, scripts: [{ ...list[0], text: 7 }] }, null];
  for (const each of wrong) await assert.rejects(readBackup(jsonOf(each)));
  await assert.rejects(readBackup(new Blob([text.slice(0, -5)])));
  await assert.rejects(readBackup(new Blob()));
});

test('what describes a backup has a limit of its own, in the zip or alone, and is not read if it is over it', async (t) => {
  const padded = new Uint8Array(MAX_JSON + 1).fill(0x20);
  padded.set(utf8(JSON.stringify({ format: 'reverb-backup', version: 1, scripts: [] })));
  const fits = padded.subarray(0, MAX_JSON);
  for (const pack of [(data) => new Blob([data]), (data) => writeZip([{ name: 'reverb.json', data }])]) {
    assert.deepEqual(await readBackup(await pack(fits)), scriptsOnly([]));
    const file = await pack(padded);
    let read = 0;
    const { arrayBuffer } = Blob.prototype;
    const spy = t.mock.method(Blob.prototype, 'arrayBuffer', function () {
      read += this.size;
      return arrayBuffer.call(this);
    });
    await assert.rejects(readBackup(file), /too big/);
    assert.ok(read < 100_000, `${read} bytes read`);
    spy.mock.restore();
  }
  // And no backup is made that would be refused for this.
  await assert.rejects(makeBackup([s('A', 'a'.repeat(MAX_JSON))], [], NOW), RangeError);
});

test('a backup is known by how it begins, without reading the rest', async () => {
  const script = s('A', 'uno');
  const backup = await makeBackup([script], [withAudio(rec(script))], NOW);
  assert.equal(await beginsLikeBackup(new Blob([backup, new Uint8Array(5000)])), true);
  const others = await Promise.all(['film.mp4', 'reverb.json.txt'].map((name) => writeZip([{ name, data: utf8('x') }])));
  for (const other of [...others, new Blob(['Not a zip at all, but longer than its first header']), new Blob()]) {
    assert.equal(await beginsLikeBackup(other), false);
  }
});

test('a script with something wrong does not keep the others out of the backup', async () => {
  const good = s('A', 'uno');
  const wrong = { lang: 'fr', langSet: 1, lastMode: 'other', created: NaN, edited: undefined, opened: '3' };
  const [first, second] = (await readBackup(await makeBackup([good, s('B', 'dos', wrong)], [], NOW))).scripts;
  assert.deepEqual(first, good);
  const { id, ...rest } = second;
  assert.deepEqual(rest, {
    title: 'B',
    text: 'dos',
    lang: 'en',
    langSet: false,
    lastMode: null,
    created: 0,
    edited: 0,
    opened: 0,
  });
});

test('a title, a text or an id of another kind is saved as well as it can be', async () => {
  const list = [s(7, ['uno', 'dos']), s(null, undefined), s('C', '', { id: 'old' })];
  const [first, second, third] = (await readBackup(await makeBackup(list, [], NOW))).scripts;
  assert.deepEqual([first.title, first.text], ['7', '["uno","dos"]']);
  assert.deepEqual([second.title, second.text], ['', '']);
  assert.match(third.id, /^[0-9a-f]{32}$/);
});

test('a recording with something wrong does not keep the others out either, and stays with its script', async () => {
  const script = s('A', 'uno', { id: 'old' });
  const wrong = { id: 7, source: null, mime: undefined, bytes: 99, seconds: NaN, speed: 3, wave: [2], text: null, lang: 'fr', created: '1' };
  const audio = new Blob(['sound']);
  const list = [{ recording: rec(script), audio }, { recording: rec(script, { ...wrong, state: 'waiting' }), audio }];
  const { scripts, recordings } = await readBackup(await makeBackup([script], list, NOW));
  assert.match(scripts[0].id, /^[0-9a-f]{32}$/);
  assert.deepEqual(recordings[0].recording, { ...list[0].recording, script: scripts[0].id });
  const { id, ...rest } = recordings[1].recording;
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.deepEqual(rest, {
    script: scripts[0].id,
    state: 'waiting',
    source: 'mic',
    mime: '',
    bytes: 5,
    seconds: 0,
    speed: 1,
    wave: null,
    text: '',
    lang: 'en',
    created: 0,
    cut: false,
    deletedBy: null,
  });
});

test('the file name has the date', () => {
  assert.equal(backupName(NOW), 'reverb-backup-2026-12-28.zip');
  assert.equal(backupName(new Date(2027, 0, 5, 23, 59).getTime()), 'reverb-backup-2027-01-05.zip');
  assert.equal(backupName(new Date(2027, 0, 5, 0, 1).getTime()), 'reverb-backup-2027-01-05.zip');
});
