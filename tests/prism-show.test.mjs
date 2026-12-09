import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationLines, clearLabelRects, guestAlias, guestStanceShift } from '../public/prism-retreat/show-model.js';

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

test('The stance cue quotes an explicit guest contrast without writing a new closing line', () => {
  const before = 'I used to reach for the heavy adhesive the moment I saw a split, desperate to make the surface seamless and cold.';
  const after = 'I will let the spine bend where it must, and I will let the corners soften into the shape of their own lives.';
  const visitor = `The thread is resting in its spool. ${before} But now, I watch the dust motes dance in the tear. If I pull the thread too tight, I am suffocating the history of the page. ${after}`;
  assert.deepEqual(guestStanceShift([{ phase: 'integration', visitor, reply: '' }]), { before, after: 'But now, I watch the dust motes dance in the tear.' });
  assert.deepEqual(guestStanceShift([{ phase: 'integration', visitor: 'Believe: I used to hide the cracks, but now I leave the history visible.' }]), {
    before: 'I used to hide the cracks', after: 'but now I leave the history visible.',
  });
  assert.equal(guestStanceShift([]), undefined);
  assert.equal(guestStanceShift([{ phase: 'peak', visitor, reply: '' }]), undefined, 'wait for the guest’s closing turn');
  assert.equal(guestStanceShift([{ phase: 'integration', visitor: 'I feel quiet.', reply: visitor }]), undefined, 'never put the guide’s words in the guest’s mouth');
  assert.equal(guestStanceShift([{ phase: 'integration', visitor: 'Think: I used to rush.\nTalk: I will speak slowly.' }]), undefined, 'do not combine unrelated labelled dimensions');
  assert.equal(guestStanceShift([{ phase: 'integration', visitor: 'I have not changed my mind.' }]), undefined, 'a changed stance is never assumed');
  for (const visitor of [
    'I used to force every page flat, and I still do. I will make tea tomorrow.',
    'I used to force every page flat. I still do. Now I will make tea tomorrow.',
    'I used to force every page flat. I will make tea tomorrow.',
  ]) assert.equal(guestStanceShift([{ phase: 'integration', visitor }]), undefined, 'continuing habits and unrelated future plans are not a change');
});

test('A guest’s before and now may span lines within one labelled dimension', () => {
  for (const before of ['I used to hide every crack.', 'I used to hide\nevery crack.']) {
    const after = 'Now I leave their history visible.';
    assert.deepEqual(guestStanceShift([{ phase: 'integration', visitor: `Believe: ${before}\n${after}\nTalk: I will ask before repairing.` }]), { before, after });
  }
});

test('A past statement may end with punctuation inside quoted speech', () => {
  for (const [open, close] of [['"', '"'], ['“', '”'], ['‘', '’']]) {
    const before = `I used to say ${open}Every page must lie flat.${close}`;
    const after = 'Now I leave their history visible.';
    assert.deepEqual(guestStanceShift([{ phase: 'integration', visitor: `${before} ${after}` }]), { before, after });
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
