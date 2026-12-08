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
