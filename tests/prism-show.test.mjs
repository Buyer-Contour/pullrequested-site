import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationLines } from '../public/prism-retreat/show-model.js';

test('Circle playback preserves speaker order and renders silence as presence, not invented dialogue', () => {
  assert.deepEqual(conversationLines([
    { phase: 'preparation', visitor: 'May I sit here?', reply: 'There is room.' },
    { phase: 'onset', visitor: 'I can take my time.', reply: '' },
  ]), [
    { role: 'guest', speaker: 'You', text: 'May I sit here?', phase: 'preparation' },
    { role: 'guide', speaker: 'Mira', text: 'There is room.', phase: 'preparation' },
    { role: 'guest', speaker: 'You', text: 'I can take my time.', phase: 'onset' },
    { role: 'guide', speaker: 'Mira', text: 'Quiet presence', phase: 'onset', quiet: true },
  ]);
});

test('Circle playback paginates long guest streams without dropping words or splitting emoji', () => {
  for (const visitor of ['A small thought. '.repeat(70).trim(), '🌿'.repeat(600), 'a'.repeat(279) + '🌿' + 'b'.repeat(300)]) {
    const lines = conversationLines([{ phase: 'peak', visitor, reply: '' }], 'Capybara');
    const guest = lines.filter(({ role }) => role === 'guest');
    assert.ok(guest.length > 1);
    assert.ok(guest.every(({ text }) => text.length <= 280 && text.isWellFormed()));
    assert.equal(guest.map(({ text }) => text).join('').replaceAll(' ', ''), visitor.replaceAll(' ', ''));
    assert.ok(guest.every(({ speaker }) => speaker === 'Capybara'));
    assert.equal(lines.at(-1).quiet, true);
  }
  assert.deepEqual(conversationLines([]), []);
});
