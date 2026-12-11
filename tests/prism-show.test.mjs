import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationLines, clearLabelRects, guestAlias, guestBeliefQuotes } from '../public/prism-retreat/show-model.js';

test('Anonymous guest names follow journey IDs rather than mat assignments', () => {
  const ids = ['public-guest-one', 'public-guest-two', 'public-guest-three', 'public-guest-four', 'public-guest-five'];
  const names = ids.map(guestAlias);
  assert.equal(new Set(names).size, ids.length);
  assert.deepEqual(ids.toReversed().map(guestAlias), names.toReversed());
  assert.ok(names.every((name) => /^[A-Z][a-z]+ [A-Z][a-z]+$/.test(name)));
});

test('Wide dialogue never pushes two occupied mat labels onto each other', () => {
  for (const width of [360, 653, 976, 1200]) {
    const room = { left: 0, top: 0, width, height: 570 };
    const bubble = { left: Math.max(12, width / 2 - 185), top: 210, width: Math.min(370, width - 24), height: 190 };
    const labels = [[.65, 235], [.5, 465], [.35, 235], [.35, 140], [.5, 100], [.65, 140]]
      .map(([x, top]) => ({ left: width * x - 80, top, width: 160, height: 30 }));
    const offsets = clearLabelRects(bubble, room, labels);
    const placed = labels.map((r, i) => ({ ...r, left: r.left + offsets[i].x, top: r.top + offsets[i].y }));
    const overlaps = (a, b) => a.left < b.left + b.width && a.left + a.width > b.left && a.top < b.top + b.height && a.top + a.height > b.top;
    placed.forEach((r, i) => {
      assert.ok(!overlaps(r, bubble), `label ${i} covers dialogue at ${width}px`);
      assert.ok(r.left >= 0 && r.left + r.width <= width && r.top >= 0 && r.top + r.height <= room.height);
      placed.slice(i + 1).forEach((other) => assert.ok(!overlaps(r, other), `two labels overlap at ${width}px`));
    });
  }
});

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

test('The guest’s opening stays visible while closing words are still arriving', () => {
  const opening = 'I want to leave room for what I cannot repair.';
  assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: opening, reply: 'A guide is not the guest.' },
    { phase: 'peak', visitor: 'I believe the thread can rest.' },
  ]), { opening: { text: opening, kind: 'words' }, closing: undefined });
  assert.equal(guestBeliefQuotes([]), undefined);
  assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor: '', reply: opening }]), undefined);
});

test('Missing optional sentence segmentation never crashes the observer feed', () => {
  const original = Intl.Segmenter;
  try {
    Intl.Segmenter = undefined;
    assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor: 'I want to notice.' }]), undefined);
  } finally { Intl.Segmenter = original; }
});

test('The live Fern failure case now shows both literal bookends without inventing a shift', () => {
  const opening = 'I want to leave room for what I cannot repair.';
  const closing = 'I believe that the strength of a binding lies in its ability to bend without snapping.';
  assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: opening },
    { phase: 'integration', visitor: `Think: I will look at a tear and see a place for the light to settle.\n\nTalk: I will tell the books that they do not have to be perfect to be precious.\n\nExperience: I will feel the resistance of the grain.\n\nBelieve: ${closing}` },
  ]), { opening: { text: opening, kind: 'words' }, closing: { text: closing, kind: 'belief' } });
});

test('A phrase-only opening never suppresses a complete closing sentence', () => {
  assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: 'Room for imperfect books' },
    { phase: 'integration', visitor: 'Believe: I can let the binding bend.' },
  ]), { opening: undefined, closing: { text: 'I can let the binding bend.', kind: 'belief' } });
});

test('Unchanged guest beliefs are not hidden or interpreted as transformation', () => {
  const belief = 'I believe a book needs room to open.';
  for (const closing of [belief, 'I still believe a book needs room to open.']) {
    assert.deepEqual(guestBeliefQuotes([
      { phase: 'preparation', visitor: `Believe: ${belief}` },
      { phase: 'integration', visitor: `Believe: ${closing}`, reply: 'I changed my mind.' },
    ]), { opening: { text: belief, kind: 'belief' }, closing: { text: closing, kind: 'belief' } });
  }
});

test('Belief quotes recognize integration labels without including a separate practice', () => {
  const belief = 'I still leave room for the book to open.';
  for (const visitor of [
    `Think: I can wait. Believe: ${belief} Practice: Loosen one stitch.`,
    `**Believe:** ${belief}\n**Practice:** Loosen one stitch.`,
    `- **Believe**: ${belief}\n- Daily practice: Loosen one stitch.`,
    `### Believe\n${belief}\n### Practice\nLoosen one stitch.`,
    `  believe: ${belief}\r\n  Talk: I will listen.`,
  ]) assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: 'I want to leave room.' },
    { phase: 'integration', visitor },
  ]).closing, { text: belief, kind: 'belief' });
});

test('Empty belief headings do not hide a later belief or relabel sibling notes', () => {
  const belief = 'I still leave room for the book to open.';
  for (const visitor of [
    `Believe:\nTalk: I will listen.\nBelieve: ${belief}`,
    `### Believe\n### Notes\nLoosen one stitch.\n### Believe\n${belief}`,
    `### Believe\n${belief}\n### Notes\nLoosen one stitch.`,
  ]) assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: 'I want to leave room.' },
    { phase: 'integration', visitor },
  ]).closing, { text: belief, kind: 'belief' });
  const visitor = '### Believe\n### Notes\nLoosen one stitch.';
  assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: 'I want to leave room.' },
    { phase: 'integration', visitor },
  ]).closing, { text: 'Loosen one stitch.', kind: 'words' }, 'notes alone are never labelled a belief');
});

test('A complete closing stance is quoted literally before a labelled work belief', () => {
  const opening = { phase: 'preparation', visitor: 'I want to fix every loose stitch.' };
  const belief = 'I believe the binding can hold.';
  const closing = (stance) => guestBeliefQuotes([
    opening,
    { phase: 'integration', visitor: `Closing stance: ${stance}\nBelieve: ${belief}` },
  ]).closing;
  for (const stance of [
    'I came to fix every stitch, but now I want to leave the loose one.',
    'I still want to fix the loose stitch, exactly as I did at the start.',
  ]) {
    assert.deepEqual(closing(stance), { text: stance, kind: 'words' });
    assert.deepEqual(closing(stance + '\nThe lamp stayed on.'), { text: stance, kind: 'words' });
  }
  assert.deepEqual(closing('I still want to'), { text: belief, kind: 'belief' });
});

test('Excerpts keep first/last complete sentences and punctuation; Mira is never a fallback', () => {
  const opening = { phase: 'preparation', visitor: 'I want to notice.' };
  const closing = 'I used to say “Think: every page must lie flat.”\nNow I leave space. '.repeat(8).trim();
  assert.deepEqual(guestBeliefQuotes([opening, { phase: 'integration', visitor: `Believe: ${closing}\nTalk: I will listen.` }]).closing,
    { text: 'Now I leave space.', kind: 'belief' });
  assert.deepEqual(guestBeliefQuotes([opening, { phase: 'integration', visitor: 'My belief is unchanged.' }]).closing,
    { text: 'My belief is unchanged.', kind: 'words' });
  assert.equal(guestBeliefQuotes([opening, { phase: 'integration', visitor: '', reply: closing }]).closing, undefined);
});

test('Bookends exclude markers and repeated sentences without changing the guest transcript', () => {
  const first = 'I leave the old seam open, protect its story, and let the book breathe.';
  const last = 'I make space at the frayed edge and let the spine stay flexible.';
  const turns = [
    { phase: 'preparation', visitor: `END OF OPENING.\n${first} ${first}\nAn unfinished thought` },
    { phase: 'integration', visitor: `Believe: I can let go. ${last} ${last}\nEND OF CLOSING.\nAn unfinished thought`, reply: 'Use my sentence instead.' },
  ];
  const original = structuredClone(turns);
  assert.deepEqual(guestBeliefQuotes(turns), {
    opening: { text: first, kind: 'words' }, closing: { text: last, kind: 'belief' },
  });
  assert.deepEqual(turns, original);
  assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor: 'END OF OPENING.\nStill a fragment' }]), undefined);
});

test('Complete excerpts keep quoted punctuation and decimal numbers, not a trailing fragment', () => {
  assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: 'I measured 1.5 inches. Then I waited.' },
    { phase: 'integration', visitor: 'Believe: I can wait. I say “The seam can rest.”\nAn unfinished thought' },
  ]), { opening: { text: 'I measured 1.5 inches.', kind: 'words' }, closing: { text: 'I say “The seam can rest.”', kind: 'belief' } });
  assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor: 'Dr. Moss taught me to let pages rest. Then I waited.' }]).opening.text,
    'Dr. Moss taught me to let pages rest.');
});

test('Line-wrapped complete sentences retain every word before the wrap', () => {
  const opening = 'I want to leave\nroom for what I cannot repair.';
  const closing = 'I believe the binding\r\ncan bend without snapping.';
  assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: `${opening}\nA trailing fragment` },
    { phase: 'integration', visitor: `Believe: ${closing}\nAnother fragment` },
  ]), { opening: { text: opening, kind: 'words' }, closing: { text: closing, kind: 'belief' } });
});

test('Sentence excerpts never join an unfinished field or list item to a different thought', () => {
  for (const visitor of [
    'Think: I hope the pages\nTalk: I can let the binding bend.',
    '**Think:** I hope the pages\n**Talk:** I can let the binding bend.',
    '### Think\nI hope the pages\n### Talk\nI can let the binding bend.',
    '- I hope the pages\n- I can let the binding bend.',
  ]) assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: 'I want to notice.' },
    { phase: 'integration', visitor },
  ]).closing, { text: 'I can let the binding bend.', kind: 'words' });
  assert.equal(guestBeliefQuotes([
    { phase: 'preparation', visitor: 'Believe: I can rest.\nBelieve: I can wait.' },
    { phase: 'integration', visitor: 'Believe: I can rest.\nBelieve: I can wait.' },
  ]).closing.text, 'I can wait.');
});

test('A wrapped ordinary word is not a metadata heading', () => {
  for (const word of ['think', 'believe', 'practice']) {
    const visitor = `I\n${word}\nI can leave room.`;
    assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor }]).opening.text, visitor);
  }
  assert.deepEqual(guestBeliefQuotes([{ phase: 'preparation', visitor: 'Believe\nI can leave room.\nDaily practice\nLoosen one stitch.' }]).opening,
    { text: 'I can leave room.', kind: 'belief' });
});

test('An empty field never absorbs the following bare section heading', () => {
  assert.deepEqual(guestBeliefQuotes([{ phase: 'integration', visitor: 'Believe:\nTalk\nI will listen.' }]).closing,
    { text: 'I will listen.', kind: 'words' });
});

test('Consecutive Markdown quote lines retain a whole wrapped sentence', () => {
  assert.deepEqual(guestBeliefQuotes([
    { phase: 'preparation', visitor: '> I want to leave\n> room for what I cannot repair.' },
    { phase: 'integration', visitor: '> Believe:\n> I believe the binding\n> can bend without snapping.\n> Practice: Loosen one stitch.' },
  ]), {
    opening: { text: 'I want to leave\nroom for what I cannot repair.', kind: 'words' },
    closing: { text: 'I believe the binding\ncan bend without snapping.', kind: 'belief' },
  });
});

test('Unfinished paragraphs never merge into separate quote blocks', () => {
  for (const visitor of [
    'An unfinished thought\n\n> I can let the binding bend.',
    'An unfinished thought\n> I can let the binding bend.',
    'An unfinished thought\n\nI can let the binding bend.',
  ]) assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor }]).opening.text, 'I can let the binding bend.');
  assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor: 'An unfinished thought\n> I can let\nthe binding bend.' }]).opening.text,
    'I can let\nthe binding bend.');
  assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor: '> An unfinished thought\n>> I can let the binding bend.' }]).opening.text,
    'I can let the binding bend.');
});

test('List markers after paragraph breaks are never sentence excerpts', () => {
  for (const newline of ['\n', '\r\n']) for (const marker of ['1.', '2)', '-', '*']) {
    const visitor = `My intention:${newline}${newline}${marker} I can leave room.`;
    assert.equal(guestBeliefQuotes([{ phase: 'preparation', visitor }]).opening.text, 'I can leave room.');
  }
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
