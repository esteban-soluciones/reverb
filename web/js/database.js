// The database of this browser: opening it, reading and writing in it. Only store.js and recordings.js use it.

import { heldLocks, takeTurn } from './locks.js';

const NAME = 'reverb';
const VERSION = 2;
// Some browsers never answer when their storage is in trouble. Storing a long script can take a while.
const PATIENCE = 5000;
const WRITING_PATIENCE = 10_000;
/** In bytes per millisecond, slower than any phone stores sound: what is big gets the time it takes. */
const SLOWEST_WRITING = 5000;
/** The lock of the tab that is writing something big, which can keep all the others waiting. */
const BIG_WRITE = 'reverb-big-write';

let connection = null; // a promise

/** The errors of a connection that was cut: it may work with a new one. */
const CUTS = ['InvalidStateError', 'UnknownError'];

export function isCut({ name }) {
  return CUTS.includes(name);
}

/** In `audio`, all the parts of a recording. */
export function partsOf(id) {
  return IDBKeyRange.bound([id], [id, []]);
}

/**
 * @param {(tx: IDBTransaction) => () => void} work asks for what it needs and returns what to do at the end,
 *   which happens in the same turn: what is in memory always follows the order of the database
 * @param {string[]} stores the ones it uses
 * @param {number} size how many bytes of sound it writes, when they can be many. Meanwhile the others wait in line
 */
export async function transact(mode, work, stores = ['scripts', 'meta'], size = 0) {
  const release = size > 0 ? await takeTurn(BIG_WRITE) : () => {};
  try {
    await runIn(await connect(), { mode, work, stores, size });
  } catch (error) {
    // Phones cut the connection of a page that was in the background: the next time uses a new one.
    if (error?.name !== 'QuotaExceededError') disconnect();
    throw error;
  } finally {
    release();
  }
}

function runIn(db, { mode, work, stores, size }) {
  return new Promise((resolve, reject) => {
    // `strict`: done means it is on the disk, also if the battery dies now.
    const tx = db.transaction(stores, mode, { durability: 'strict' });
    let finish;
    let over = false;
    const giveUp = (error) => {
      over = true;
      stop();
      reject(error);
    };
    const undo = (error) => {
      giveUp(error);
      try {
        tx.abort();
      } catch {
        // It had just ended by itself.
      }
    };
    const stop = limitTime(tx, WRITING_PATIENCE + size / SLOWEST_WRITING, {
      canWait: size === 0, // a big write has the lock itself
      runOut: () => undo(noAnswer()),
    });
    // Only this one counts: without space, Chrome accepts each request and then undoes them all.
    tx.oncomplete = () => {
      if (over) return;
      stop();
      finish();
      resolve();
    };
    tx.onabort = () => giveUp(tx.error ?? new Error('The transaction was undone'));
    try {
      finish = work(tx);
    } catch (error) {
      undo(error);
    }
  });
}

/**
 * Calls `runOut` when a transaction has had its time, which begins again with the first answer. While there is none it
 * may be in line behind a big write, of any tab: then it goes on waiting.
 *
 * @returns {() => void} what stops it
 */
function limitTime(tx, patience, { canWait, runOut }) {
  let answered = false;
  let timer;
  let round = null; // the one that counts: an older one may be still asking
  const stop = () => {
    clearTimeout(timer);
    round = null;
  };
  const begin = () => {
    stop();
    const mine = {};
    round = mine;
    // It asks halfway: if the big write ends just after that, there is still time to get an answer. The second half
    // begins after knowing it, because a page that was asleep finds all its timers over at once.
    timer = setTimeout(async () => {
      const isBehind = canWait && !answered && (await heldLocks())?.has(BIG_WRITE);
      if (round === mine) timer = setTimeout(isBehind ? begin : runOut, patience / 2);
    }, patience / 2);
  };
  begin();
  const onAnswer = () => {
    answered = true;
    begin();
  };
  // The events of its requests go through the transaction.
  tx.addEventListener('success', onAnswer, { capture: true, once: true });
  return stop;
}

function connect() {
  if (!connection) {
    const mine = openDatabase();
    connection = mine;
    // One that failed is not kept, whatever the reason: the next time has to try for real.
    mine.catch(() => {
      if (connection === mine) connection = null;
    });
  }
  return connection;
}

function disconnect() {
  connection?.then(
    (db) => db.close(),
    () => {},
  );
  connection = null;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, VERSION);
    let late = false;
    const giveUp = () => {
      late = true;
      reject(noAnswer());
    };
    const timer = setTimeout(giveUp, PATIENCE);
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      if (oldVersion < 1) {
        db.createObjectStore('scripts', { keyPath: 'id' });
        db.createObjectStore('meta');
      }
      db.createObjectStore('recordings', { keyPath: 'id' }).createIndex('script', 'script');
      db.createObjectStore('audio'); // each part of a recording is a Blob, under the id and the number of the part
    };
    request.onblocked = giveUp;
    request.onerror = () => {
      clearTimeout(timer);
      reject(request.error);
    };
    request.onsuccess = () => {
      const db = request.result;
      clearTimeout(timer);
      if (late) return db.close();
      // Another tab wants to change or erase the database, or the browser closed it.
      db.onversionchange = disconnect;
      db.onclose = disconnect;
      resolve(db);
    };
  });
}

function noAnswer() {
  return new DOMException('The database does not answer', 'TimeoutError');
}

/** The errors of a browser that has no database to offer, or that refuses to keep anything in it. */
const REFUSALS = ['SecurityError', 'InvalidStateError', 'ReferenceError', 'TypeError'];

/** Whether there is a database, after failing to open it: "can't open" and "keeps nothing" are not the same. */
export async function isThere({ name }) {
  // Without an answer or without space there is no way to know, and both can pass.
  if (name === 'TimeoutError' || name === 'QuotaExceededError') return true;
  try {
    const noList = new Promise((_, reject) => setTimeout(() => reject(noAnswer()), PATIENCE));
    return (await Promise.race([indexedDB.databases(), noList])).some((each) => each.name === NAME);
  } catch {
    return !REFUSALS.includes(name); // not every browser can tell which databases there are
  }
}
