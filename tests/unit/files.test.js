import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  ACCEPTED_AUDIO,
  canShare,
  decodeText,
  extensionOf,
  kindOf,
  readTextFile,
  safeName,
  shareText,
} from '../../web/js/files.js';

const file = (name, content = 'x', type = '') => new File([content], name, { type });

test('reads text saved by Windows programs', () => {
  assert.equal(decodeText(Uint8Array.of(0x61, 0xf1, 0x6f)), 'año'); // Windows-1252
  assert.equal(decodeText(Uint8Array.of(0x93, 0x80, 0x94)), '“€”'); // the part Latin-1 does not have
  assert.equal(decodeText(Uint8Array.of(0xff, 0xfe, 0xf1, 0x00)), 'ñ'); // UTF-16 LE
  assert.equal(decodeText(Uint8Array.of(0xfe, 0xff, 0x00, 0xf1)), 'ñ'); // UTF-16 BE
  assert.equal(decodeText(Uint8Array.of(0xef, 0xbb, 0xbf, 0xc3, 0xb1)), 'ñ'); // UTF-8 with a mark
  assert.equal(decodeText(new TextEncoder().encode('¿Qué tal? 🎥')), '¿Qué tal? 🎥');
  assert.equal(decodeText(new TextEncoder().encode('a\r\nb\rc')), 'a\nb\nc');
});

test('file names are safe', () => {
  assert.equal(safeName('¿Qué: es/esto?  '), '¿Qué es esto');
  assert.equal(safeName('a\\b*c"d<e>f|g\nh'), 'a b c d e f g h');
  assert.equal(safeName('The end...'), 'The end');
  assert.equal(safeName('.hidden'), 'hidden');
  assert.equal(safeName('???'), 'Untitled');
  assert.equal(safeName(''), 'Untitled');
  const long = safeName('🎥'.repeat(300));
  assert.ok(new TextEncoder().encode(long).length <= 200, 'some systems allow 255 bytes, with the extension');
  assert.match(long, /^🎥+$/u);
});

test('a recording leaves with an ending that other programs know', () => {
  assert.equal(extensionOf('audio/mp4;codecs=mp4a.40.2'), 'm4a');
  assert.equal(extensionOf('audio/webm;codecs=opus'), 'webm');
  assert.equal(extensionOf('audio/ogg; codecs=opus'), 'ogg');
  assert.equal(extensionOf('audio/mpeg'), 'mp3');
  assert.equal(extensionOf('audio/wav'), 'wav');
  assert.equal(extensionOf('Audio/X-WAV'), 'wav');
  assert.equal(extensionOf('audio/x-m4a'), 'm4a');
  assert.equal(extensionOf('video/mp4'), 'm4a'); // what some systems say of an audio
  assert.equal(extensionOf('audio/a b\\c'), 'audio');
  assert.equal(extensionOf(''), 'audio');
  assert.equal(extensionOf('audio/constructor'), 'constructor');
  const others = {
    'video/quicktime': 'mov',
    'video/x-matroska': 'mka',
    'audio/3gpp': '3gp',
    'audio/3gpp2': '3g2',
    'audio/x-ms-wma': 'wma',
    'audio/vnd.wave': 'wav',
    'audio/vnd.dlna.adts': 'aac',
    'audio/aiff': 'aiff',
  };
  for (const [mime, ending] of Object.entries(others)) assert.equal(extensionOf(mime), ending, mime);
});

test('files are told apart by their ending and, if it says nothing, by their type', () => {
  assert.equal(kindOf({ name: 'toma.M4A', type: '' }), 'audio');
  assert.equal(kindOf({ name: 'audio', type: 'audio/ogg' }), 'audio');
  assert.equal(kindOf({ name: 'nota.de.voz', type: 'audio/3gpp' }), 'audio');
  // What some systems say of a file that only has sound.
  assert.equal(kindOf({ name: 'grabacion.webm', type: 'video/webm' }), 'audio');
  assert.equal(kindOf({ name: 'grabacion.mp4', type: 'video/mp4' }), 'audio');
  assert.equal(kindOf({ name: 'pelicula', type: 'video/mp4' }), 'unknown');
  assert.equal(kindOf({ name: 'guion.TXT', type: 'audio/ogg' }), 'text');
  assert.equal(kindOf({ name: 'Notes', type: 'text/plain' }), 'text');
  assert.equal(kindOf({ name: 'guion.docx', type: '' }), 'document');
  assert.equal(kindOf({ name: 'guion.doc', type: 'text/plain' }), 'document');
  assert.equal(kindOf({ name: 'foto.png', type: 'image/png' }), 'unknown');
  assert.equal(kindOf({ name: 'mp3', type: '' }), 'unknown', 'that is its name, not its ending');
});

test('every audio that Reverb opens can be chosen, also where the ending is not known', () => {
  const accepted = ACCEPTED_AUDIO.split(',');
  for (const ending of ['mp3', 'm4a', 'mp4', 'wav', 'webm', 'ogg', 'oga', 'opus', 'aac', 'flac']) {
    assert.ok(accepted.includes(`.${ending}`), ending);
    assert.equal(kindOf({ name: `a.${ending}`, type: '' }), 'audio', ending);
  }
  assert.ok(accepted.includes('audio/*'));
});

test('opens a text file with its name as the title', async () => {
  assert.deepEqual(await readTextFile(file('Mi guion.v2.txt', 'Hola\r\na todos')), { title: 'Mi guion.v2', text: 'Hola\na todos' });
  assert.deepEqual(await readTextFile(file('NOTES.MD', '# Hi')), { title: 'NOTES', text: '# Hi' });
  // A phone may give the kind of file and not the ending of its name.
  assert.deepEqual(await readTextFile(file('Notes', 'Hi', 'text/plain')), { title: 'Notes', text: 'Hi' });
});

test('refuses what it cannot open', async () => {
  for (const name of ['a.docx', 'a.DOC', 'a.pdf', 'a.rtf', 'a.odt', 'a.pages']) {
    await assert.rejects(readTextFile(file(name)), { code: 'fileDoc' }, name);
  }
  await assert.rejects(readTextFile(file('a.png')), { code: 'fileType' });
  await assert.rejects(readTextFile(file('folder')), { code: 'fileType' });
  await assert.rejects(readTextFile(file('a.txt', ' \n')), { code: 'fileEmpty' });
  await assert.rejects(readTextFile(file('a.txt', '')), { code: 'fileEmpty' });
});

test('a file that the device will not let read is one it cannot open', async () => {
  const locked = file('a.txt');
  locked.arrayBuffer = () => Promise.reject(new DOMException('in use', 'NotReadableError'));
  await assert.rejects(readTextFile(locked), { code: 'fileType' });
});

afterEach(() => delete navigator.share);
const share = (work) => Object.defineProperty(navigator, 'share', { value: work, configurable: true });

test('shares the title and the text where the browser can', async () => {
  assert.equal(canShare(), false);
  let shared;
  share(async (data) => (shared = data));
  assert.equal(canShare(), true);
  await shareText({ id: 'x', title: 'Hi', text: 'Hello', lang: 'en' });
  assert.deepEqual(shared, { title: 'Hi', text: 'Hello' });
});

test('closing the share menu is not an error, anything else is', async () => {
  share(() => Promise.reject(new DOMException('closed', 'AbortError')));
  await shareText({ title: 'Hi', text: 'Hello' });
  share(() => Promise.reject(new DOMException('no', 'NotAllowedError')));
  await assert.rejects(shareText({ title: 'Hi', text: 'Hello' }), { name: 'NotAllowedError' });
});
