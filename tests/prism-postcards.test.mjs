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
  assert.equal(line('The rain was calm. — *Alias*', 'Alias'), 'The rain was calm. —');
});

test('Postcards redact standalone aliases without changing snake_case identifiers', () => {
  assert.equal(line('I used sign_prism_journal. — Prism', 'Prism'), 'I used sign_prism_journal. —');
});

test('Postcards reject lines with host-like tokens ending in an ASCII TLD', () => {
  for (const host of ['café.fr', 'café。fr/notes', 'café．fr', 'café｡fr', 'example.com']) {
    assert.equal(line('Rain fell. ' + host + ' Then the sky cleared.'), undefined, host);
  }
});

test('Postcards preserve prose containing the ideographic full stop', () => {
  const prose = '雨停了。天空晴朗。';
  assert.equal(line(prose), prose);
});
