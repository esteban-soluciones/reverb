import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSamePage, parseRoute } from '../../web/js/router.js';

const at = (hash) => {
  const route = parseRoute(hash);
  return [route.name, route.nav, route.full, route.id];
};

test('reads every address', () => {
  assert.deepEqual(at(''), ['home', 'home', false, null]);
  assert.deepEqual(at('#/'), ['home', 'home', false, null]);
  assert.deepEqual(at('#/library'), ['library', 'library', false, null]);
  assert.deepEqual(at('#/new'), ['new', 'new', false, null]);
  assert.deepEqual(at('#/new/write'), ['write', 'library', false, null]);
  assert.deepEqual(at('#/settings'), ['settings', 'settings', false, null]);
  assert.deepEqual(at('#/settings/help'), ['help', 'settings', false, null]);
  assert.deepEqual(at('#/settings/about'), ['about', 'settings', false, null]);
  assert.deepEqual(at('#/script/ab12'), ['script', 'library', false, 'ab12']);
  assert.deepEqual(at('#/script/ab12/ear'), ['script', 'library', false, 'ab12']);
  assert.deepEqual(at('#/script/ab12/screen'), ['script', 'library', false, 'ab12']);
  assert.deepEqual(at('#/script/ab12/screen/play'), ['prompter', 'library', true, 'ab12']);
  assert.deepEqual(at('#/script/ab12/ear/play'), ['ear', 'library', true, 'ab12']);
  assert.deepEqual(at('#/script/ab12/edit'), ['edit', 'library', false, 'ab12']);
  assert.deepEqual(at('#/script/ab12/record'), ['record', 'library', true, 'ab12']);
  assert.deepEqual(at('#/record'), ['record', 'new', true, null]);
});

test('the address of a script says its mode, or leaves it to the page', () => {
  const mode = (hash) => parseRoute(hash).mode;
  assert.equal(mode('#/script/ab12/ear'), 'ear');
  assert.equal(mode('#/script/ab12/screen'), 'screen');
  assert.equal(mode('#/script/ab12'), null);
  assert.equal(mode('#/script/ab12/nada'), null);
});

test('the two modes of a script are the same page, and its other screens are not', () => {
  const same = (a, b) => isSamePage(parseRoute(a), parseRoute(b));
  assert.equal(same('#/script/ab12/ear', '#/script/ab12/screen'), true);
  assert.equal(same('#/script/ab12', '#/script/ab12/screen'), true);
  assert.equal(same('#/library', '#/library/'), true);
  assert.equal(same('#/script/ab12/ear', '#/script/cd34/ear'), false);
  assert.equal(same('#/script/ab12/screen', '#/script/ab12/screen/play'), false);
  assert.equal(same('#/script/ab12/ear', '#/script/ab12/ear/play'), false);
  assert.equal(same('#/script/ab12', '#/script/ab12/edit'), false);
  assert.equal(same('#/library', '#/'), false);
});

test('an unknown address is Home', () => {
  for (const hash of ['#/nada', '#nada', '#/library/nada', '#/script', '#/script/', '#/%zz', '#/constructor']) {
    assert.deepEqual(at(hash), ['home', 'home', false, null], hash);
  }
});

test('every way of writing an address gives the same path', () => {
  assert.equal(parseRoute('').path, '/');
  assert.equal(parseRoute('#/nada').path, '/');
  assert.equal(parseRoute('#/library/').path, '/library');
  assert.equal(parseRoute('#/script/ab12').path, '/script/ab12');
  assert.equal(parseRoute('#/script/ab12/nada').path, '/script/ab12');
  assert.equal(parseRoute('#/script/ab12/ear/').path, '/script/ab12/ear');
  assert.equal(parseRoute('#/script/ab12/screen/play').path, '/script/ab12/screen/play');
  assert.equal(parseRoute('#/script/ab12/ear/play/').path, '/script/ab12/ear/play');
  assert.equal(parseRoute('#/script/ab12/record/').path, '/script/ab12/record');
  assert.equal(parseRoute('#/record/').path, '/record');
});
