// The app's own words, in the language the person chose. No browser objects here: Node tests import it.

import { emit } from './bus.js';
import en from './strings/en.js';
import es from './strings/es.js';

const STRINGS = { en, es };

let lang = 'en';

export function getLang() {
  return lang;
}

export function setLang(next) {
  if (next === lang) return;
  lang = next;
  emit('lang', lang);
}

/** The text of a key, with its {placeholders} filled in. */
export function t(key, params = {}) {
  const text = STRINGS[lang][key];
  if (text === undefined) {
    console.error(`Missing text: ${key}`);
    return key;
  }
  return text.replace(/\{(\w+)\}/g, (whole, name) => params[name] ?? whole);
}

/** The singular or the plural of a key, with the number in it. */
export function tn(key, n) {
  return t(`${key}.${n === 1 ? 'one' : 'other'}`, { n: n.toLocaleString(lang) });
}

/** 1:15, or 1:02:05 from an hour on. */
export function clock(seconds) {
  const { hours, minutes, rest } = split(seconds);
  const two = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${two(minutes)}:${two(rest)}` : `${minutes}:${two(rest)}`;
}

/** The same time in words, for screen readers. */
export function spokenTime(seconds) {
  const { hours, minutes, rest } = split(seconds);
  const total = hours * 60 + minutes;
  const parts = [];
  if (total > 0) parts.push(tn('unit.timeSpoken.min', total));
  if (rest > 0 || total === 0) parts.push(tn('unit.timeSpoken.sec', rest));
  return parts.join(' ');
}

function split(seconds) {
  const whole = Math.max(0, Math.round(seconds));
  return { hours: Math.floor(whole / 3600), minutes: Math.floor(whole / 60) % 60, rest: whole % 60 };
}

const DAY = 24 * 60 * 60 * 1000;

/** "today", "yesterday" or "3 days ago", counting midnights. */
export function daysAgo(timestamp) {
  const midnight = (time) => new Date(time).setHours(0, 0, 0, 0);
  // Rounded because the days when the clocks change last 23 or 25 hours.
  const days = Math.round((midnight(Date.now()) - midnight(timestamp)) / DAY);
  if (days <= 0) return t('date.today');
  if (days === 1) return t('date.yesterday');
  return tn('date.daysAgo', days);
}
