import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modeFor, textChanged } from '../../web/js/modes.js';

test('a script opens in the mode it was last used in', () => {
  const s = { lastMode: 'screen' };
  assert.equal(modeFor(s, { hasRecording: true, lastInApp: 'ear' }), 'screen');
  assert.equal(modeFor({ lastMode: null }, { hasRecording: false, lastInApp: 'ear' }), 'ear');
  assert.equal(modeFor({ lastMode: null }, { hasRecording: true, lastInApp: null }), 'ear');
  assert.equal(modeFor({ lastMode: null }, { hasRecording: false, lastInApp: null }), 'screen');
});

test('only other words count as a changed text', () => {
  assert.equal(textChanged({ text: 'uno  dos\n' }, { text: 'uno dos' }), false);
  assert.equal(textChanged({ text: 'uno dos' }, { text: 'uno tres' }), true);
  assert.equal(textChanged({ text: 'uno dos' }, { text: 'unodos' }), true);
  assert.equal(textChanged({ text: '' }, { text: 'uno' }), false);
  assert.equal(textChanged({ text: 'uno' }, { text: ' \n' }), false);
});
