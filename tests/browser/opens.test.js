import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startApp } from './harness.js';

test('opens inside a subfolder', async (t) => {
  const { page } = await startApp(t);
  assert.match(await page.title(), /Reverb$/);
});
