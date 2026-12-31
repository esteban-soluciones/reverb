import assert from 'node:assert/strict';
import { test } from 'node:test';
import { column, pushedLines, secondsFor, step, widthFromPointer } from '../../web/js/prompter/motion.js';

test('speed is px per second times two', () => assert.equal(secondsFor(400, 20), 10));

test('buttons go to the next multiple', () => {
  const w = { min: 40, max: 100, step: 5 };
  assert.deepEqual([step(53, 1, w), step(53, -1, w), step(50, -1, w), step(100, 1, w)], [55, 50, 45, 100]);
});

test('a multiple out of the range stops at its limit', () => {
  const size = { min: 26, max: 139, step: 4 };
  assert.deepEqual([step(27, -1, size), step(138, 1, size)], [26, 139]);
});

test('a button moves eight lines a second while it is held, and then only what is left', () => {
  assert.equal(pushedLines({ lines: 3, held: true }, 0.5), 4);
  assert.equal(pushedLines({ lines: 3, held: false }, 0.25), 2);
  assert.equal(pushedLines({ lines: 1, held: false }, 0.25), 1);
});

test('the column stays centred between the margins', () => {
  assert.deepEqual(column(1000, 100), { left: 50, width: 900 });
  assert.deepEqual(column(1000, 50), { left: 275, width: 450 });
  assert.deepEqual(column(300, 100), { left: 28, width: 254 }); // the smallest margins: 28 and 18
});

test('dragging an edge follows the finger, also mirrored', () => {
  assert.equal(widthFromPointer(725, 1000, false), 50);
  assert.equal(widthFromPointer(275, 1000, true), 50);
  // With uneven margins the middle of the column is not that of the stage.
  assert.equal(widthFromPointer(28 + 254, 300, false), 100);
  assert.equal(widthFromPointer(18, 300, true), 100);
});
