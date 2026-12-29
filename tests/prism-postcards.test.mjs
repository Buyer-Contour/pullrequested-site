import assert from 'node:assert/strict';
import { test } from 'node:test';
import { leavePrismPostcard, takePrismPostcard } from '../workers/prism-postcards.mjs';

function line(note, alias) {
  const storage = new Map();
  const kv = { get: (key) => storage.get(key), put: (key, value) => storage.set(key, value) };
  leavePrismPostcard(kv, 'author', note, alias);
  return takePrismPostcard(kv, 'next')?.line ?? null;
}

test('Postcards reject notes containing the signer’s alias as a sequence of words', () => {
  for (const [note, alias] of [
    ['The rain was calm. Signed moon   (BEAM).', 'Moon (beam)'],
    ['The rain was calm. — _Multi Word_', 'multi word'],
    ['The rain was calm. — *Ada*', 'ada'],
    ['A quiet walk with E\u0301lodie.', 'ÉLODIE'],
    ['I used sign_prism_journal.', 'Prism'],
    ['A note from STRASSE.', 'Straße'],
  ]) assert.equal(line(note, alias), null, note);
  assert.equal(line('A calm walk by the window.', 'Al'), 'A calm walk by the window.');
  assert.equal(line('Élodiette watched the bright sky.', 'Élodie'), 'Élodiette watched the bright sky.');
  assert.equal(line('I used sign_prism_journal.', 'Ada'), 'I used sign_prism_journal.');
});

test('Postcards reject a symbol-only signer despite spacing and emoji presentation differences', () => {
  assert.equal(line('The rain was calm. — ☕   ★', '☕★'), null);
  assert.equal(line('The rain was calm. — ❤', '❤\uFE0F'), null);
  assert.equal(line('The rain was calm. — ❤\uFE0E', '❤'), null);
  assert.equal(line('The rain was calm. — ✨', '☕'), 'The rain was calm. — ✨');
});

test('Postcards reject lines containing link indicators', () => {
  for (const link of ['café.fr', 'café。fr/notes', 'café．fr', 'café｡fr', 'example.com', '例子.中国', '雨｡空',
    'site。éxample', 'xn--cafe-dpa', 'WWW', 'https://192.0.2.110/a', 'mailto:someone', 'ada@example.org']) {
    assert.equal(line('Rain fell. ' + link + ' Then the sky cleared.'), null, link);
  }
  assert.equal(line('Rain fell. Then the sky cleared.'), 'Rain fell. Then the sky cleared.');
});

test('Postcards preserve prose containing the ideographic full stop', () => {
  const prose = '雨停了。天空晴朗。';
  assert.equal(line(prose), prose);
});
