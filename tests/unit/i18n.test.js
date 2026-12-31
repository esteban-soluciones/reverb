import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { on } from '../../web/js/bus.js';
import { clock, daysAgo, getLang, setLang, spokenTime, t, tn } from '../../web/js/i18n.js';

afterEach(() => setLang('en'));

test('starts in English and tells the app when the language changes', () => {
  assert.equal(getLang(), 'en');
  assert.equal(t('nav.library'), 'Library');
  const heard = [];
  const stop = on('lang', (lang) => heard.push(lang));
  setLang('es');
  setLang('es');
  assert.equal(t('nav.library'), 'Biblioteca');
  stop();
  setLang('en');
  assert.deepEqual(heard, ['es']);
});

test('fills in the gaps of a text, as they come', () => {
  assert.equal(t('common.backTo', { place: 'Home' }), 'Back to Home');
  assert.equal(t('toast.deleted', { title: '$& {title}' }), '“$& {title}” deleted');
});

test('picks singular or plural and writes numbers as the language does', () => {
  assert.equal(tn('unit.words', 1), '1 word');
  assert.equal(tn('unit.words', 0), '0 words');
  assert.equal(tn('unit.words', 12345), '12,345 words');
  setLang('es');
  assert.equal(tn('unit.words', 12345), '12.345 palabras');
});

test('formats time', () => {
  assert.equal(clock(75.4), '1:15');
  assert.equal(clock(3725), '1:02:05');
  assert.equal(clock(59.6), '1:00');
  assert.equal(clock(-1), '0:00');
});

test('says time in words', () => {
  assert.equal(spokenTime(61), '1 minute 1 second');
  assert.equal(spokenTime(120), '2 minutes');
  assert.equal(spokenTime(0), '0 seconds');
  setLang('es');
  assert.equal(spokenTime(135), '2 minutos 15 segundos');
});

test('counts days by the calendar, not by hours', () => {
  const date = (days, hour) => {
    const day = new Date();
    day.setDate(day.getDate() - days);
    return day.setHours(hour, 0, 0, 0);
  };
  assert.equal(daysAgo(date(0, 0)), 'today');
  assert.equal(daysAgo(date(1, 23)), 'yesterday');
  assert.equal(daysAgo(date(2, 23)), '2 days ago');
  assert.equal(daysAgo(date(400, 0)), '400 days ago');
  assert.equal(daysAgo(Date.now() + 60_000 * 60 * 48), 'today');
});
