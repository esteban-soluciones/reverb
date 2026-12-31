import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Levels, peaksOf, resample } from '../../web/js/wave.js';

test('an hour of levels stays short and keeps the loudest', () => {
  const levels = new Levels();
  for (let i = 0; i < 36_000; i += 1) levels.add(i === 20_000 ? 0.9 : 0.1);
  assert.ok(levels.bars().length <= 144);
  assert.equal(Math.max(...levels.bars()), 0.9);
  assert.equal(levels.max, 0.9);
});

test('levels keep their order and their place while they are joined', () => {
  const levels = new Levels();
  for (let i = 1; i <= 144; i += 1) levels.add(i / 1000);
  assert.equal(levels.bars().length, 144);
  levels.add(0.145);
  // Two by two, the loudest of each pair, and then the new one.
  assert.deepEqual(levels.bars(), [...Array.from({ length: 72 }, (_, i) => (i + 1) / 500), 0.145]);
  // The next one belongs to the same bar as the last.
  levels.add(0.001);
  assert.equal(levels.bars().length, 73);
  assert.equal(levels.bars().at(-1), 0.145);
});

test('without any level there is nothing to show', () => {
  const levels = new Levels();
  assert.deepEqual(levels.bars(), []);
  assert.equal(levels.max, 0);
});

test('what bars() gives does not change later', () => {
  const levels = new Levels();
  levels.add(0.1);
  const before = levels.bars();
  levels.add(0.2);
  assert.deepEqual(before, [0.1]);
});

test('resample keeps the loudest of each stretch', () => assert.deepEqual(resample([0, 1, 0, 0.5], 2), [1, 0.5]));
test('resample can also stretch', () => assert.deepEqual(resample([0.2, 0.4], 6), [0.2, 0.2, 0.2, 0.4, 0.4, 0.4]));
test('resample uses each value, also when they do not divide evenly', () => {
  for (let loud = 0; loud < 10; loud += 1) {
    const values = Array(10).fill(0.1);
    values[loud] = 1;
    assert.equal(resample(values, 3).filter((each) => each === 1).length, 1, `the value ${loud}`);
  }
});
test('resample of nothing is flat', () => assert.deepEqual(resample([], 3), [0, 0, 0]));

test('the peaks of a sound go from 0 to 1, whichever way it moves', () => {
  assert.deepEqual(peaksOf(new Float32Array([0.25, -0.5, 0, 0, 0.5, -1.5]), 3), [0.5, 0, 1]);
});
