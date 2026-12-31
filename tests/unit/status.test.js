import assert from 'node:assert/strict';
import { test } from 'node:test';
import { byScript, hasText, openingMode, secondsOf, statusOf } from '../../web/js/status.js';

const NONE = { current: null, waiting: null };

test('the most urgent status wins', () => {
  const s = { text: 'uno dos' };
  const now = { text: 'uno tres', seconds: 65 };
  assert.equal(statusOf(s, { current: now, waiting: now }).key, 'status.newTake');
  assert.deepEqual(statusOf(s, { current: now, waiting: null }), { key: 'status.changed', seconds: 65, warn: true });
  assert.equal(statusOf({ text: '' }, { current: now, waiting: null }).key, 'status.noText');
  assert.equal(statusOf(s, NONE).key, 'status.notRecorded');
});

test('only what asks for something is a warning', () => {
  const recording = { text: 'uno  dos\n', seconds: 65 };
  const status = (text, own) => {
    const { key, warn } = statusOf({ text }, own);
    return [key, warn];
  };
  assert.deepEqual(status('uno dos', { current: recording, waiting: recording }), ['status.newTake', true]);
  assert.deepEqual(status('uno tres', { current: recording, waiting: null }), ['status.changed', true]);
  assert.deepEqual(status(' \n', { current: recording, waiting: null }), ['status.noText', false]);
  assert.deepEqual(status('uno dos', { current: recording, waiting: null }), ['status.recorded', false]);
  assert.deepEqual(status('uno dos', NONE), ['status.notRecorded', false]);
  assert.deepEqual(status(' \n', NONE), ['status.empty', false]);
});

test('one that waits alone is the recording of its script: there is nothing to choose', () => {
  const waiting = { text: 'uno dos', seconds: 7 };
  assert.deepEqual(statusOf({ text: 'uno dos' }, { current: null, waiting }), {
    key: 'status.recorded',
    seconds: 7,
    warn: false,
  });
});

test('a script takes what its recording does or, without one, what its text would', () => {
  const script = { text: Array(24).fill('uno').join(' ') };
  assert.equal(secondsOf(script, NONE), 10);
  assert.equal(secondsOf(script, { current: { seconds: 65 }, waiting: { seconds: 9 } }), 65);
  assert.equal(statusOf(script, NONE).seconds, 10);
  assert.equal(statusOf({ text: '' }, NONE).seconds, null, 'nothing to say');
});

test('only words make a text', () => {
  assert.equal(hasText({ text: 'uno' }), true);
  assert.equal(hasText({ text: ' \n' }), false);
});

test('a script that was never used opens in your ear if it has a recording, also one that waits', () => {
  const never = { lastMode: null };
  assert.equal(openingMode(never, NONE), 'screen');
  assert.equal(openingMode(never, { current: {}, waiting: null }), 'ear');
  assert.equal(openingMode(never, { current: null, waiting: {} }), 'ear');
  assert.equal(openingMode({ lastMode: 'screen' }, { current: {}, waiting: null }), 'screen');
});

test('the recordings of many scripts are told apart at once', () => {
  const [a, b, c] = [
    { id: 1, script: 'x', state: 'waiting' },
    { id: 2, script: 'y', state: 'current' },
    { id: 3, script: 'x', state: 'current' },
  ];
  const of = byScript([a, b, c]);
  assert.deepEqual(of('x'), { current: c, waiting: a });
  assert.deepEqual(of('y'), { current: b, waiting: null });
  assert.deepEqual(of('z'), NONE);
});
