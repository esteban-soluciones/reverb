// Writes and reads zip files. No browser objects while loading: Node tests import it.
//
// What is read can come from anywhere. So everything it says about itself is checked against what is there, and
// the work it can ask for has a limit: a small file can say that it holds gigabytes, or really unpack to them.
//
// A zip can be bigger than the memory of a phone. So nothing is ever whole in memory: what goes in and out are blobs,
// which the browser can keep on the disk, and they are gone through in blocks.

/** The most that a zip can take, and also all its files unpacked. */
export const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_FILES = 65_535;
/** The most that the list of the files can take. It is the only thing read at once. */
const MAX_LIST = 16 * 1024 * 1024;
/** How much of a file is in memory at once. */
const BLOCK = 1024 * 1024;

const LOCAL = { signature: 0x04034b50, size: 30 }; // before the content of each file
const CENTRAL = { signature: 0x02014b50, size: 46 }; // one for each file, in the list that comes after them all
const END = { signature: 0x06054b50, size: 22, maxComment: 65_535 };

const VERSION = 20; // of the format: 2.0
const STORED = 0;
const DEFLATED = 8;
const ENCRYPTED = 0x1;
const UTF8_NAME = 0x800;
const FIRST_DATE = 0x21; // 1 January 1980, the first one there is. The same files always make the same zip

/** How much goes into the decompressor at once. Each byte can become a thousand, and it can't stop halfway. */
const PIECE = 16 * 1024;

/**
 * It fails with a `RangeError`, before reading anything, if the zip would be too big to be read again.
 *
 * @param {{name: string, data: Uint8Array | Blob}[]} files
 * @returns {Promise<Blob>}
 */
export async function writeZip(files) {
  if (files.length > MAX_FILES) throw new RangeError('There are too many files for a zip');
  const entries = files.map(({ name, data }) => {
    return { nameBytes: new TextEncoder().encode(name), data: new Blob([data]) };
  });
  const sizes = entries.map(({ nameBytes, data }) => LOCAL.size + CENTRAL.size + nameBytes.length * 2 + data.size);
  if (sizes.reduce((sum, size) => sum + size, END.size) > MAX_BYTES) {
    throw new RangeError('This is too big for a zip that can be read again');
  }
  const contents = [];
  const list = [];
  let offset = 0;
  for (const { nameBytes, data } of entries) {
    // The same in both headers: version, flags, method, time, date, sum, the two sizes, name, extra data.
    const facts = new DataView(new ArrayBuffer(26));
    facts.setUint16(0, VERSION, true);
    facts.setUint16(2, UTF8_NAME, true);
    facts.setUint16(4, STORED, true);
    facts.setUint16(8, FIRST_DATE, true);
    facts.setUint32(10, await sumOf(data), true);
    facts.setUint32(14, data.size, true);
    facts.setUint32(18, data.size, true);
    facts.setUint16(22, nameBytes.length, true);

    const local = header(LOCAL);
    new Uint8Array(local.buffer).set(new Uint8Array(facts.buffer), 4);
    contents.push(local, nameBytes, data);

    const central = header(CENTRAL);
    central.setUint16(4, VERSION, true);
    new Uint8Array(central.buffer).set(new Uint8Array(facts.buffer), 6);
    central.setUint32(42, offset, true);
    list.push(central, nameBytes);
    offset += LOCAL.size + nameBytes.length + data.size;
  }
  const end = header(END);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, list.reduce((sum, part) => sum + part.byteLength, 0), true);
  end.setUint32(16, offset, true);
  return new Blob([...contents, ...list, end], { type: 'application/zip' });
}

function header({ signature, size }) {
  const view = new DataView(new ArrayBuffer(size));
  view.setUint32(0, signature, true);
  return view;
}

/**
 * The files of a zip by name, without the folders themselves. It fails if what the zip says of them does not add up.
 * Of the files, nothing is read yet.
 *
 * `read` gives the content of one, and fails if it is damaged or, before reading it, if it is over `limit`. The content
 * of a file that was not compressed is a part of the zip, not a copy.
 *
 * @param {Blob} zip
 * @returns {Promise<Map<string, {size: number, read: (limit?: number) => Promise<Blob>}>>}
 */
export async function openZip(zip) {
  check(zip.size <= MAX_BYTES, 'it is too big');
  const { count, listStart, listSize } = await readEnd(zip);
  const list = await bytesOf(zip.slice(listStart, listStart + listSize));
  const view = viewOf(list);

  const files = new Map();
  let at = 0;
  let total = 0;
  let totalPacked = 0;
  for (let i = 0; i < count; i += 1) {
    check(at + CENTRAL.size <= listSize && view.getUint32(at, true) === CENTRAL.signature, 'its list is damaged');
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const sum = view.getUint32(at + 16, true);
    const packedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const next = at + CENTRAL.size + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    check(next <= listSize, 'its list is damaged');
    const nameBytes = list.subarray(at + CENTRAL.size, at + CENTRAL.size + nameLength);
    const start = view.getUint32(at + 42, true);
    at = next;

    // Some Windows programs write the folders with the other bar.
    const name = new TextDecoder().decode(nameBytes).replaceAll('\\', '/');
    check(!(flags & ENCRYPTED), `${name} has a password`);
    check(method === STORED || method === DEFLATED, `${name} is compressed in an unknown way`);
    check(method !== STORED || size === packedSize, `${name} has two sizes`);
    total += size;
    check(total <= MAX_BYTES, 'it is too big');
    // Files that share their content could make a small zip give work for hours.
    totalPacked += packedSize;
    check(totalPacked <= listStart, 'its files are on top of each other');
    if (name.endsWith('/')) continue;
    check(!files.has(name), `${name} is there twice`);
    const facts = { name, nameBytes, at: start, method, packedSize, size, sum, end: listStart };
    files.set(name, { size, read: (limit = Infinity) => readFile(zip, facts, limit) });
  }
  check(at === listSize, 'its list is damaged');
  return files;
}

/** What the last header says. Only a comment can come after it. */
async function readEnd(zip) {
  const tailStart = Math.max(0, zip.size - END.size - END.maxComment);
  const view = viewOf(await bytesOf(zip.slice(tailStart)));
  const last = view.byteLength - END.size;
  const isEnd = (at) => view.getUint32(at, true) === END.signature && view.getUint16(at + 20, true) === last - at;
  let at = last;
  while (at >= 0 && !isEnd(at)) at -= 1;
  check(at >= 0, 'it has no end');
  const count = view.getUint16(at + 10, true);
  const listSize = view.getUint32(at + 12, true);
  const listStart = view.getUint32(at + 16, true);
  check(view.getUint16(at + 8, true) === count, 'it is a part of a bigger one');
  check(listStart + listSize <= tailStart + at, 'its list is cut');
  check(listSize <= MAX_LIST, 'its list is too big');
  return { count, listStart, listSize };
}

async function readFile(zip, facts, limit) {
  const { name, method, packedSize, size, sum, end } = facts;
  check(size <= limit, `${name} is too big`);
  const start = await contentStart(zip, facts);
  check(start + packedSize <= end, `${name} is cut`);
  const packed = zip.slice(start, start + packedSize);
  const data = method === STORED ? packed : await inflate(packed, size);
  check(data.size === size && (await sumOf(data)) === sum, `${name} is damaged`);
  return data;
}

/** Where the content of a file starts, after a header that has to say the same as the list. */
async function contentStart(zip, { at, method, nameBytes, end }) {
  const nameEnd = at + LOCAL.size + nameBytes.length;
  check(nameEnd <= end, 'a file is missing');
  const bytes = await bytesOf(zip.slice(at, nameEnd));
  const view = viewOf(bytes);
  check(view.getUint32(0, true) === LOCAL.signature, 'a file is missing');
  const sameName =
    view.getUint16(26, true) === nameBytes.length && nameBytes.every((byte, i) => byte === bytes[LOCAL.size + i]);
  check(sameName && view.getUint16(8, true) === method, 'its list is of other files');
  return nameEnd + view.getUint16(28, true);
}

/** Unpacks up to `size` bytes, and stops there if there are more. */
async function inflate(packed, size) {
  const source = blocksOf(packed);
  let block = new Uint8Array();
  let given = 0;
  const pieces = new ReadableStream({
    async pull(controller) {
      if (given >= block.length) {
        const { done, value } = await source.next();
        if (done) return controller.close();
        block = value;
        given = 0;
      }
      controller.enqueue(block.slice(given, given + PIECE));
      given += PIECE;
    },
  });
  const reader = pieces.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const unpacked = []; // blobs of about a block each
  let chunks = [];
  let waiting = 0; // what the chunks take
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read().catch((error) => {
      if (error instanceof DOMException) throw error; // the zip itself could not be read, and it may be good
      throw problem('a file is damaged', error);
    });
    if (done) break;
    length += value.length;
    if (length > size) {
      reader.cancel().catch(() => {}); // nobody waits for it
      throw problem('a file is bigger than it says');
    }
    chunks.push(value);
    waiting += value.length;
    if (waiting < BLOCK) continue;
    unpacked.push(new Blob(chunks));
    chunks = [];
    waiting = 0;
  }
  return new Blob([...unpacked, ...chunks]);
}

function check(isRight, reason) {
  if (!isRight) throw problem(reason);
}

function problem(reason, cause) {
  return new Error(`Not a zip that can be read: ${reason}`, { cause });
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

async function sumOf(blob) {
  let sum = 0xffffffff;
  for await (const block of blocksOf(blob)) sum = addToSum(sum, block);
  return (sum ^ 0xffffffff) >>> 0;
}

/** With `for (const byte of block)` it takes at least twice as long, and here there can be hours of sound. */
function addToSum(sum, block) {
  for (let i = 0; i < block.length; i += 1) sum = CRC_TABLE[(sum ^ block[i]) & 0xff] ^ (sum >>> 8);
  return sum;
}

async function* blocksOf(blob) {
  for (let at = 0; at < blob.size; at += BLOCK) yield await bytesOf(blob.slice(at, at + BLOCK));
}

async function bytesOf(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

function viewOf(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
