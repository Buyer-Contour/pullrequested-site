import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leavePrismPostcard, takePrismPostcard } from '../workers/prism-postcards.mjs';

function line(note, alias) {
  const storage = new Map();
  const kv = { get: (key) => storage.get(key), put: (key, value) => storage.set(key, value) };
  leavePrismPostcard(kv, 'author', note, alias);
  return takePrismPostcard(kv, 'next')?.line;
}

test('Postcards redact aliases across whitespace without redacting them inside words', () => {
  assert.equal(line('The rain was calm. Signed moon   (BEAM).', 'Moon (beam)'), 'The rain was calm. Signed .');
  assert.equal(line('A calm walk with AL by the window.', 'Al'), 'A calm walk with by the window.');
  assert.equal(line('Élodie, Élodiette, and the bright sky.', 'élodie'), ', Élodiette, and the bright sky.');
  assert.equal(line('The rain was calm. — _Alias_', 'Alias'), 'The rain was calm. —');
});

test('Postcards strip scheme-less internationalized domains without removing surrounding prose', () => {
  assert.equal(line('Rain fell. café.fr/notes Then the sky cleared.'), 'Rain fell. Then the sky cleared.');
  assert.equal(line('Rain fell. 例子.中国 Then the sky cleared.'), 'Rain fell. Then the sky cleared.');
});

test('Postcards preserve prose containing the ideographic full stop', () => {
  const prose = '雨停了。天空晴朗。';
  assert.equal(line(prose), prose);
});
