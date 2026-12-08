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
