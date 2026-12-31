import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { MAX_BYTES, openZip, writeZip } from '../../web/js/zip.js';

const utf8 = (text) => new TextEncoder().encode(text);
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
const written = async (...files) => bytesOf(await writeZip(files));
/** All the content of a zip, by name. */
async function readZip(...parts) {
  const files = new Map();
  for (const [name, file] of await openZip(new Blob(parts))) files.set(name, await bytesOf(await file.read()));
  return files;
}
const TEXT = 'Hola, ¿cómo están? '.repeat(500);

/**
 * A zip made by hand, as other programs make them and as no honest one would.
 *
 * Each file is `{name, data}`. `deflate` compresses it; `packed`, `size`, `packedSize`, `crc`, `method`, `flags`,
 * `localName`, `extra` (how much to skip before the content) and `at` (where the list says that it starts) take
 * the place of the true ones.
 */
function zip(files, { count = files.length, comment = '', listSize } = {}) {
  const parts = [];
  const list = [];
  let offset = 0;
  for (const file of files) {
    const { data = utf8(''), deflate = false, flags = 0x800, late = false } = file;
    const name = utf8(file.name);
    const localName = utf8(file.localName ?? file.name);
    const packed = file.packed ?? (deflate ? deflateRawSync(data) : data);
    const method = file.method ?? (deflate ? 8 : 0);
    const facts = [file.crc ?? crc32(data), file.packedSize ?? packed.length, file.size ?? data.length];
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    // `late`: the sizes come after the content, and only the list has them from the start.
    (late ? [0, 0, 0] : facts).forEach((value, i) => local.writeUInt32LE(value, 14 + i * 4));
    local.writeUInt16LE(localName.length, 26);
    local.writeUInt16LE(file.extra ?? 0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    facts.forEach((value, i) => central.writeUInt32LE(value, 16 + i * 4));
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(file.at ?? offset, 42);
    list.push(central, name);
    const whole = [local, localName, packed, late ? Buffer.alloc(16) : utf8('')];
    parts.push(...whole);
    offset += whole.reduce((sum, part) => sum + part.length, 0);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(listSize ?? Buffer.concat(list).length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(utf8(comment).length, 20);
  return new Uint8Array(Buffer.concat([...parts, ...list, end, utf8(comment)]));
}

test('what is written comes back the same', async () => {
  const files = [
    { name: 'reverb.json', data: utf8(TEXT) },
    { name: 'audio/ñandú 🎥.webm', data: Uint8Array.from({ length: 256 }, (_, i) => i) },
    { name: 'audio/of many parts.webm', data: new Blob(['uno ', 'dos ', 'tres']) },
    { name: 'empty', data: utf8('') },
  ];
  const blob = await writeZip(files);
  assert.equal(blob.type, 'application/zip');
  const expected = files.map(({ name, data }) => [name, data instanceof Blob ? utf8('uno dos tres') : data]);
  assert.deepEqual([...(await readZip(blob))], expected);
  assert.deepEqual([...(await openZip(blob)).values()].map(({ size }) => size), expected.map(([, data]) => data.length));
  assert.equal((await readZip(await written())).size, 0);
});

test('the same files make the same zip', async () => {
  const file = { name: 'a', data: utf8('1') };
  assert.deepEqual(await written(file), await written(file));
});

test('writes the sum that other programs check', async () => {
  const data = utf8(TEXT);
  const bytes = Buffer.from(await written({ name: 'a', data }));
  const list = bytes.readUInt32LE(bytes.length - 6);
  assert.deepEqual([bytes.readUInt32LE(14), bytes.readUInt32LE(list + 16)], [crc32(data), crc32(data)]);
});

test('reads what other programs make', async () => {
  const data = utf8(TEXT);
  const files = await readZip(
    zip(
      [
        { name: 'backup/' },
        { name: 'backup/a.json', data, deflate: true },
        { name: 'backup\\b.json', data }, // some Windows programs write the folder like this
        { name: 'late.json', data, deflate: true, late: true, flags: 0x808 },
        { name: 'nothing', deflate: true },
      ],
      { comment: 'made by hand' },
    ),
  );
  assert.deepEqual([...files.keys()], ['backup/a.json', 'backup/b.json', 'late.json', 'nothing']);
  assert.deepEqual(files.get('backup/a.json'), data);
  assert.deepEqual(files.get('late.json'), data);
});

test('reads a part of a bigger file', async () => {
  const good = await written({ name: 'a', data: utf8('uno') });
  const bigger = new Blob([new Uint8Array(9).fill(7), good, new Uint8Array(11).fill(7)]);
  assert.deepEqual((await readZip(bigger.slice(9, 9 + good.length))).get('a'), utf8('uno'));
});

/** Notes how much of each blob is read at once. */
function watchReads(t) {
  const reads = [];
  const { arrayBuffer } = Blob.prototype;
  t.mock.method(Blob.prototype, 'arrayBuffer', function () {
    reads.push(this.size);
    return arrayBuffer.call(this);
  });
  return reads;
}

test('a big file is written and read in small pieces', async (t) => {
  const PIECE = 1024 * 1024;
  const part = new Uint8Array(PIECE).map((_, i) => i * 7);
  const big = new Blob([...Array(9).fill(part), 'the end']);
  const content = await bytesOf(big);
  const compressed = new Blob([zip([{ name: 'big', data: content, deflate: true }])]);
  const reads = watchReads(t);
  const stored = await writeZip([{ name: 'big', data: big }]);
  assert.ok(reads.reduce((sum, size) => sum + size, 0) >= big.size, 'all of it was read');
  for (const file of [stored, compressed]) {
    const back = await (await openZip(file)).get('big').read();
    assert.ok(Math.max(...reads) <= PIECE, `${Math.max(...reads)} bytes at once`);
    assert.equal(Buffer.compare(await back.bytes(), content), 0);
  }
});

test('opening a zip reads its list, not its files, and nothing is read of a file over the limit', async (t) => {
  const zipped = await writeZip([{ name: 'big', data: new Uint8Array(3_000_000) }, { name: 'small', data: utf8('uno') }]);
  const reads = watchReads(t);
  const files = await openZip(zipped);
  assert.ok(reads.reduce((sum, size) => sum + size, 0) < 100_000);
  reads.length = 0;
  await assert.rejects(files.get('big').read(2_999_999), /too big/);
  assert.deepEqual(reads, []);
  assert.equal((await files.get('big').read(3_000_000)).size, 3_000_000);
  assert.equal(await (await files.get('small').read(3)).text(), 'uno');
});

test('a zip that can not be read is not called damaged', async (t) => {
  const data = utf8(TEXT);
  const files = await openZip(new Blob([zip([{ name: 'a', data }, { name: 'b', data, deflate: true }])]));
  const gone = new DOMException('gone on purpose', 'NotReadableError');
  t.mock.method(Blob.prototype, 'arrayBuffer', async function () {
    if (this.size > 40) throw gone; // the header can be read, and the content can't
    return new Response(this.stream()).arrayBuffer();
  });
  for (const name of ['a', 'b']) await assert.rejects(files.get(name).read(), (error) => error === gone, name);
});

test('a damaged file does not keep the others from being read', async () => {
  const bytes = await written({ name: 'a', data: utf8('uno') }, { name: 'b', data: utf8('dos') });
  bytes[31] ^= 1;
  const files = await openZip(new Blob([bytes]));
  await assert.rejects(files.get('a').read(), /^Error: Not a zip/);
  assert.equal(await (await files.get('b').read()).text(), 'dos');
});

test('a cut file is refused wherever the cut is', async () => {
  for (const deflate of [false, true]) {
    const good = zip([{ name: 'a', data: utf8('uno dos tres'), deflate }, { name: 'b', data: utf8('cuatro') }]);
    await readZip(good);
    for (let length = 0; length < good.length; length += 1) {
      await assert.rejects(readZip(good.slice(0, length)), /^Error: Not a zip/, `cut at ${length}`);
    }
  }
});

test('one changed byte gives an error or the same content, never another content', { timeout: 20_000 }, async () => {
  const data = utf8('uno dos tres uno dos tres');
  for (const deflate of [false, true]) {
    const good = zip([{ name: 'a', data, deflate }]);
    for (let at = 0; at < good.length; at += 1) {
      for (const change of [1, 0x80, 0xff]) {
        const broken = good.slice();
        broken[at] ^= change;
        let files;
        try {
          files = await readZip(broken);
        } catch (error) {
          assert.match(String(error), /^Error: Not a zip/, `byte ${at}`);
          continue;
        }
        // The name has no sum of its own, but it is written twice.
        assert.deepEqual([...files], [['a', data]], `byte ${at}`);
      }
    }
  }
});

test('refuses what does not add up', async () => {
  const data = utf8(TEXT);
  const file = { name: 'a', data };
  const cases = {
    'no zip at all': utf8(TEXT),
    'another sum': zip([{ ...file, crc: 1 }]),
    'another sum, compressed': zip([{ ...file, deflate: true, crc: 1 }]),
    'stored with two sizes': zip([{ ...file, size: 10 }]),
    'less content than it says': zip([{ ...file, deflate: true, size: data.length + 1 }]),
    'more content than it says': zip([{ ...file, deflate: true, size: 10, crc: crc32(data.subarray(0, 10)) }]),
    'compressed content that is not': zip([{ ...file, packed: data, method: 8 }]),
    'compressed content that is cut': zip([{ ...file, packed: deflateRawSync(data).subarray(0, 20), method: 8 }]),
    'content past the end': zip([{ ...file, size: 1e6, packedSize: 1e6 }]),
    'a start past the end': zip([{ ...file, at: 1e9 }]),
    'two names': zip([{ ...file, localName: 'b' }]),
    'the same name twice': zip([file, file]),
    'the same name twice, with both bars': zip([{ ...file, name: 'x/a' }, { ...file, name: 'x\\a' }]),
    'a password': zip([{ ...file, flags: 0x801 }]),
    'another way of compressing': zip([{ ...file, method: 12 }]),
    'more files than there are': zip([file], { count: 2 }),
    'fewer files than there are': zip([file, { ...file, name: 'b' }], { count: 1 }),
    'a list of another size': zip([file], { listSize: 0 }),
    'something after the end': new Uint8Array([...zip([file]), 0]),
  };
  for (const [name, bytes] of Object.entries(cases)) await assert.rejects(readZip(bytes), /^Error: Not a zip/, name);
});

test('a small file that says it is huge is refused without unpacking it', async () => {
  const data = utf8('x');
  await assert.rejects(readZip(zip([{ name: 'a', data, deflate: true, size: MAX_BYTES + 1 }])), /too big/);
  await assert.rejects(readZip(zip([{ name: 'a', data, deflate: true, size: 0xffffffff }])), /too big/);
  // Each one fits, but not all of them.
  const half = { data, deflate: true, size: MAX_BYTES / 2 + 1 };
  await assert.rejects(readZip(zip([{ ...half, name: 'a' }, { ...half, name: 'b' }])), /too big/);
});

test('a file that unpacks to more than it says is stopped, not unpacked to the end', async (t) => {
  const { read } = ReadableStreamDefaultReader.prototype;
  let unpacked = 0;
  t.mock.method(ReadableStreamDefaultReader.prototype, 'read', async function () {
    const result = await read.call(this);
    unpacked += result.value?.length ?? 0;
    return result;
  });
  const packed = deflateRawSync(Buffer.alloc(100 * 1024 * 1024));
  await assert.rejects(readZip(zip([{ name: 'a', packed, method: 8, size: 1000, crc: 0 }])), /^Error: Not a zip/);
  assert.ok(unpacked > 0 && unpacked < 1024 * 1024, `${unpacked} bytes unpacked`);
});

test('many files that share one content do not make it work for minutes', { timeout: 10_000 }, async () => {
  // Compressed content that takes space and holds nothing: empty blocks, one after the other.
  const block = [0, 0, 0, 0xff, 0xff];
  const packed = new Uint8Array(1_000_000).map((_, i) => block[i % 5]);
  packed.set([1, 0, 0, 0xff, 0xff], packed.length - 5);
  const last = { name: '0000', packed, method: 8, size: 0, crc: 0 };
  assert.equal((await readZip(zip([last]))).get('0000').length, 0);
  // Each one has its own header, and skips the headers that follow until it gets to the content.
  const others = Array.from({ length: 1500 }, (_, i) => {
    const name = String(1500 - i).padStart(4, '0');
    return { name, method: 8, crc: 0, packedSize: packed.length, extra: (1500 - i) * 34 };
  });
  await assert.rejects(readZip(zip([...others, last])), /^Error: Not a zip/);
});

test('does not write what it could not read back, and says so before reading anything', async (t) => {
  const part = new Blob([new Uint8Array(1024 * 1024)]);
  const half = new Blob(Array(MAX_BYTES / 2 / part.size).fill(part));
  const reads = watchReads(t);
  // The two together are just what fits, and the zip adds something around them.
  await assert.rejects(writeZip([{ name: 'a', data: half }, { name: 'b', data: half }]), RangeError);
  assert.deepEqual(reads, []);
  const many = Array.from({ length: 65_536 }, (_, i) => ({ name: `${i}`, data: utf8('') }));
  await assert.rejects(writeZip(many), RangeError);
});

test('a list that says it is huge is refused without reading it', async (t) => {
  const file = { name: 'a', data: new Uint8Array(20 * 1024 * 1024) };
  const bytes = Buffer.from(await written(file));
  bytes.writeUInt32LE(0, bytes.length - 6); // where the list begins
  bytes.writeUInt32LE(bytes.length - 22, bytes.length - 10); // and its size
  const reads = watchReads(t);
  await assert.rejects(openZip(new Blob([bytes])), /^Error: Not a zip/);
  assert.ok(reads.reduce((sum, size) => sum + size, 0) < 100_000);
});
