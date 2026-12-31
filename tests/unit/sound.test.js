import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saysTimes } from '../../web/js/sound.js';
import { aacFile, mp3File, toneFile, webmFile } from '../browser/audio-tools.js';

test('the audios that say when each piece sounds are known by their first bytes', async () => {
  const known = {
    WebM: webmFile([[0, 0.1]]),
    WAV: toneFile(0.1),
    MP4: Buffer.from('\0\0\0\x20ftypM4A \0\0\0\0', 'latin1'),
    Ogg: Buffer.from('OggS\0\x02\0\0\0\0\0\0\0\0', 'latin1'),
    FLAC: Buffer.from('fLaC\0\0\0\x22', 'latin1'),
  };
  for (const [name, bytes] of Object.entries(known)) assert.equal(await saysTimes(new Blob([bytes])), true, name);
  const others = {
    MP3: mp3File([[32, 0.1]]),
    'MP3 with its title': Buffer.from('ID3\x04\0\0\0\0\0\x0a', 'latin1'),
    AAC: aacFile([[24, 0.1]]),
    'a picture': Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'),
    nothing: '',
  };
  for (const [name, bytes] of Object.entries(others)) assert.equal(await saysTimes(new Blob([bytes])), false, name);
});
