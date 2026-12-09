// Anonymous stage names follow a journey when its mat changes, not a person.
export function guestAlias(id = '') {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const first = ['Cedar', 'Willow', 'Clover', 'Juniper', 'Fern', 'Hazel', 'Rowan', 'Aspen', 'Moss', 'Olive', 'Maple', 'Sage', 'Laurel', 'Briar', 'Reed', 'Aster'];
  const last = ['Brook', 'Dawn', 'Glen', 'Vale', 'Moon', 'Rain', 'Lake', 'Dusk', 'Cloud', 'Star', 'Bay', 'Wren', 'Leaf', 'Glow', 'Mist', 'Sky'];
  return `${first[hash % first.length]} ${last[(hash >>> 8) % last.length]}`;
}

// Place labels near their mats, reserving the speech and every other label.
export function clearLabelRects(bubble, room, rects) {
  const gap = 10;
  const placed = rects.map(({ left, top, width, height }) => ({ left, top, width, height }));
  const right = (r) => r.left + r.width;
  const bottom = (r) => r.top + r.height;
  const overlaps = (a, b) => a.left < right(b) + gap && right(a) > b.left - gap &&
    a.top < bottom(b) + gap && bottom(a) > b.top - gap;
  return rects.map((original, index) => {
    const obstacles = [bubble, ...placed.filter((_, i) => i !== index)];
    const xs = [original.left, room.left + gap, right(room) - gap - original.width,
      ...obstacles.flatMap((r) => [r.left - gap - original.width, right(r) + gap])];
    const ys = [original.top, room.top + gap, bottom(room) - gap - original.height,
      ...obstacles.flatMap((r) => [r.top - gap - original.height, bottom(r) + gap])];
    let best;
    let distance = Infinity;
    for (const left of xs) for (const top of ys) {
      const candidate = { left, top, width: original.width, height: original.height };
      if (left < room.left + gap || right(candidate) > right(room) - gap ||
          top < room.top + gap || bottom(candidate) > bottom(room) - gap ||
          obstacles.some((r) => overlaps(candidate, r))) continue;
      const cost = (left - original.left) ** 2 + (top - original.top) ** 2;
      if (cost < distance) { best = candidate; distance = cost; }
    }
    placed[index] = best ?? placed[index];
    return { x: placed[index].left - original.left, y: placed[index].top - original.top };
  });
}

// At about 120 words/minute, each voice has time to land before the next one.
export function lineDuration(line) {
  if (line?.quiet) return 9000;
  const words = line?.text.trim().split(/\s+/).filter(Boolean).length ?? 0;
  return Math.max(6500, Math.min(30000, words * 500 + 2500));
}

// Quote a guest's explicit retrospective contrast, never infer one from Mira's
// reply, a phase name, or two unrelated turns. No contrast is also a valid ending.
export function guestStanceShift(turns = []) {
  const closing = turns.findLast(({ phase }) => phase === 'integration')?.visitor;
  if (typeof closing !== 'string') return undefined;
  const passages = closing.split(/\n+|(?=\b(?:Think|Talk|Experience|Believe):\s*)/i);
  const past = /^I (?:used to|once (?:thought|believed)|was trying|kept trying)\b/i;
  const present = /^(?:(?:But\s+)?now[,\s]+I\b|Instead[,]?\s+I\b|I (?:will|choose|can|am learning)\b|I'm learning\b)/i;
  const excerpt = (text) => text.length <= 240 ? text : `${text.slice(0, text.lastIndexOf(' ', 240) > 0 ? text.lastIndexOf(' ', 240) : 240).trimEnd()}…`;
  for (const passage of passages) {
    const sentences = (passage.match(/[^.!?;\n]+(?:[.!?;]+(?=\s|$)|$)/gu) ?? [])
      .map((sentence) => sentence.trim().replace(/^(?:Think|Talk|Experience|Believe):\s*/i, ''));
    for (const [index, sentence] of sentences.entries()) {
      if (!past.test(sentence)) continue;
      const pivot = sentence.search(/\b(?:but now[,\s]+I|now[,\s]+I|instead[,]?\s+I)\b/i);
      if (pivot > 0) return {
        before: excerpt(sentence.slice(0, pivot).trim().replace(/,$/, '')),
        after: excerpt(sentence.slice(pivot)),
      };
      const later = sentences.slice(index + 1);
      // A stated choice is clearer than an incidental observation beginning Now.
      const after = later.find((line) => /^I (?:will|choose)\b/i.test(line)) ?? later.find((line) => present.test(line));
      if (after) return { before: excerpt(sentence), after: excerpt(after) };
    }
  }
  return undefined;
}

// Short, readable beats keep long streams inside the circle, not a chat sidebar.
export function conversationLines(turns, visitor = 'You', guide = 'Mira') {
  return turns.flatMap((turn) => {
    const split = (text) => {
      const chunks = [];
      let rest = text;
      while (rest.length > 280) {
        let end = rest.lastIndexOf(' ', 280);
        if (end < 100) end = 280;
        // Never split the two UTF-16 code units of an emoji.
        if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
        chunks.push(rest.slice(0, end));
        rest = rest.slice(end).trimStart();
      }
      if (rest) chunks.push(rest);
      return chunks;
    };
    const guest = split(turn.visitor).map((text) => ({ role: 'guest', speaker: visitor, text, phase: turn.phase }));
    const guideLines = turn.reply ? split(turn.reply).map((text) => ({ role: 'guide', speaker: guide, text, phase: turn.phase })) :
      [{ role: 'guide', speaker: guide, text: 'Quiet presence', phase: turn.phase, quiet: true }];
    return [...guest, ...guideLines];
  });
}
