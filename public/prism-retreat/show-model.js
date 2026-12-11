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

// Keep one complete guest sentence at each end, including unchanged beliefs.
// Prefer an explicit closing stance or labelled belief; never turn Mira's words into theirs or
// decide whether two different statements mean that a belief changed.
export function guestBeliefQuotes(turns = []) {
  // Excerpts are optional; older browsers must still receive the full live feed.
  if (typeof Intl.Segmenter !== 'function') return undefined;
  const quote = (text, last = false) => {
    if (typeof text !== 'string' || !text.trim()) return undefined;
    text = text.replace(/\bEND OF (?:OPENING|CLOSING)\.?(?=\s|$)/gu, '');
    let quoteDepth = 0;
    text = text.split(/(?<=\n)/u).map((line) => {
      const prefix = line.match(/^[ \t]*(?:>[ \t]*)+/u)?.[0] ?? '';
      const depth = prefix.match(/>/g)?.length ?? 0;
      const newBlock = depth && depth !== quoteDepth;
      const body = line.slice(prefix.length);
      if (depth) quoteDepth = depth;
      // Unprefixed prose may be a lazy quote continuation; blank/structural lines end it.
      if (!body.trim() || (!depth && /^(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t])/u.test(body.trim()))) quoteDepth = 0;
      return `${newBlock ? '\n' : ''}${body}`;
    }).join('');
    // Labelled fields and Markdown headings delimit literal quote bodies.
    // Empty headings aren't beliefs, and unrelated notes aren't part of one.
    const fields = [];
    for (const field of text.matchAll(/(?:^|\r?\n|(?<=[.!?])[ \t]+)[ \t]*(?:(?:(?:[-*+>]|\d+[.)]|#{1,6})[ \t]+)*[*_\x60]*(think|talk|experience|believe|(?:daily )?practice|closing stance)[*_\x60]*[ \t]*(?::[*_\x60]*[ \t]*|(?=\r?\n|$))|#{1,6}[ \t]+[^\r\n]*)/giu)) {
      const previous = fields.at(-1);
      const before = text.slice(previous ? previous.index + previous[0].length : 0, field.index);
      // An unmarked word inside an unfinished wrapped sentence is not a heading.
      if (!field[1] || /[:#*_\x60>+\-]|\d+[.)]/u.test(field[0]) || !before.trim()
        || /(?:[.!?。！？]["'”’\)\]]*|\r?\n[ \t]*)[ \t]*$/u.test(before)) fields.push(field);
    }
    const passages = fields.map((field, index) => ({
      belief: /^believe$/i.test(field[1]),
      stance: /^closing stance$/i.test(field[1]),
      text: text.slice(field.index + field[0].length, fields[index + 1]?.index).trim(),
    })).filter(({ text }) => text);
    const beliefs = passages.filter(({ belief }) => belief);
    const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
    const excerpt = (bodies, takeLast = last) => {
      const sentences = [];
      // Wrapped words may join within a field, never across labels or list items.
      const paragraphs = bodies.flatMap((body) => body.split(/\r?\n[ \t]*\r?\n/u));
      for (const body of paragraphs.flatMap((body) => body.split(/(?:^|\r?\n)[ \t]*(?:[-*+]|\d+[.)])[ \t]+/u))) {
        let pending = '';
        for (const { segment } of segmenter.segment(body)) {
          pending += segment;
          // ICU can split honorifics: “Dr.” alone is not an opening sentence.
          if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Rev)\.\s*$/u.test(pending)) continue;
          const sentence = pending.trim().replace(/^[*_\x60]+|[*_\x60]+$/g, '');
          if (!/[.!?。！？]["'”’\)\]]*$/u.test(sentence)) continue;
          sentences.push(sentence);
          pending = '';
        }
      }
      return sentences.at(takeLast ? -1 : 0);
    };
    const stance = last && excerpt(passages.filter(({ stance }) => stance).map(({ text }) => text), false);
    if (stance) return { text: stance, kind: 'words' };
    const bodies = beliefs.length ? beliefs.map(({ text }) => text)
      : [text.slice(0, fields[0]?.index), ...passages.filter(({ stance }) => !stance).map(({ text }) => text)];
    const sentence = excerpt(bodies);
    if (!sentence) return undefined;
    return { text: sentence, kind: beliefs.length ? 'belief' : 'words' };
  };
  const opening = quote(turns.find(({ phase }) => phase === 'preparation')?.visitor);
  const closing = quote(turns.findLast(({ phase }) => phase === 'integration')?.visitor, true);
  if (!opening && !closing) return undefined;
  return { opening, closing };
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
