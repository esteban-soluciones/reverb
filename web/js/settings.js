// The settings of the app and the buttons taught to the remote, in localStorage: it answers at once, so the
// language is known before the first drawing. No browser objects while loading: Node tests import it.

import { emit } from './bus.js';

const SETTINGS = 'reverb.settings';
const REMOTE = 'reverb.remote';

/** For the numbers, the range and how much a button moves them; for the choices, what can be chosen. */
export const LIMITS = {
  lang: ['en', 'es'],
  speed: { min: 1, max: 100, step: 1 },
  size: { min: 24, max: 140, step: 2 },
  width: { min: 40, max: 100, step: 5 },
  countdown: [0, 3, 5, 10],
  floatWidth: { min: 240, max: Infinity },
  floatHeight: { min: 100, max: Infinity },
  lastMode: [null, 'ear', 'screen'],
  earSize: ['s', 'm', 'l'],
};

/** The ones that "Reset" returns to their first value: how the text looks and moves. */
const SCREEN = ['speed', 'size', 'width', 'mirror', 'flip', 'floatWidth', 'floatHeight'];

function defaults() {
  // What `isComputer` asks: a big phone held sideways is as wide, and it is still a phone.
  const isComputer = (globalThis.innerWidth ?? 0) >= 900 && (globalThis.innerHeight ?? 0) >= 560;
  return {
    lang: 'en',
    speed: isComputer ? 14 : 20, // its lines hold more words: some 155 a minute
    size: isComputer ? 56 : 40,
    width: 100,
    mirror: false,
    flip: false,
    countdown: 3,
    timeLeft: true,
    floatWidth: 900,
    floatHeight: 230,
    lastMode: null, // the last one chosen in any script
    usedEar: false, // whether something was filmed in that mode
    usedScreen: false,
    introHidden: false, // the explanation of the two modes
    earSize: 'm',
  };
}

/**
 * What the browser refused to keep, by key: each name with its `value` (`undefined` if it was taken out) and the
 * one `before` it. It lasts for this visit, or until another tab saves something newer in its place.
 */
const refused = new Map();

function readSaved(key) {
  try {
    const value = JSON.parse(globalThis.localStorage.getItem(key));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function read(key) {
  const saved = readSaved(key);
  const all = { ...saved };
  for (const [name, { value, before }] of Object.entries(refused.get(key) ?? {})) {
    if (!Object.is(saved[name], before)) continue;
    if (value === undefined) delete all[name];
    else all[name] = value;
  }
  return all;
}

function write(key, value) {
  try {
    globalThis.localStorage.setItem(key, JSON.stringify(value));
    refused.delete(key);
  } catch {
    const saved = readSaved(key);
    const names = Object.keys({ ...saved, ...value }).filter((name) => !Object.is(saved[name], value[name]));
    refused.set(key, Object.fromEntries(names.map((name) => [name, { value: value[name], before: saved[name] }])));
  }
}

/** The value within its limits, or `undefined` if it can't be one of this setting. */
function fit(name, value, first) {
  const limits = LIMITS[name];
  if (Array.isArray(limits)) return limits.includes(value) ? value : undefined;
  if (typeof value !== typeof first || Number.isNaN(value)) return undefined;
  return limits ? Math.min(limits.max, Math.max(limits.min, value)) : value;
}

/** All the settings. What is missing or damaged has its first value. */
export function getSettings() {
  const saved = read(SETTINGS);
  return Object.fromEntries(
    Object.entries(defaults()).map(([name, first]) => [name, fit(name, saved[name], first) ?? first]),
  );
}

export function setSetting(name, value) {
  const first = defaults()[name];
  const fitted = first === undefined ? undefined : fit(name, value, first);
  if (fitted === undefined) throw new TypeError(`Not a setting: ${name} = ${value}`);
  write(SETTINGS, { ...read(SETTINGS), [name]: fitted });
  emit('settings');
}

/** @returns {object} the values they had, to undo it with `setSetting` */
export function resetScreenSettings() {
  const before = getSettings();
  const rest = read(SETTINGS);
  for (const name of SCREEN) delete rest[name];
  write(SETTINGS, rest);
  emit('settings');
  return Object.fromEntries(SCREEN.map((name) => [name, before[name]]));
}

/** The buttons taught to the remote. */
export function getRemote() {
  return read(REMOTE);
}

export function setRemote(map) {
  write(REMOTE, map);
  emit('remote');
}

/** False if the browser refused to keep them: they are lost when the app is closed. */
export function isRemoteSaved() {
  return !refused.has(REMOTE);
}

/** Tells the app too when another tab changes something. */
export function followOtherTabs() {
  const tell = (key) => {
    // Without a key, it may be anything.
    if (key === SETTINGS || key === null) emit('settings');
    if (key === REMOTE || key === null) emit('remote');
  };
  addEventListener('storage', ({ key }) => tell(key));
  // A page that the browser had put away, to go back to it at once, heard nothing meanwhile.
  addEventListener('pageshow', ({ persisted }) => persisted && tell(null));
}
