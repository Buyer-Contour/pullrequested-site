import { createHmac } from 'node:crypto';

const queueKey = 'prism-journal:postcards';
const maxPostcards = 100;
const maxLineLength = 140;
const unsafeLine = /[<>\p{C}]|\b(?:ignore|override|disregard|bypass)\b.*\b(?:instruction|prompt|rule|policy|message)s?\b|\b(?:system prompt|private key|password|api[ _-]?key|kill yourself|fuck|shit)\b/iu;
const hostLike = /(?<![\p{L}\p{Nd}-])(?:[\p{L}\p{Nd}-]+[.。．｡])+[a-zA-Z]{2,}(?![\p{L}\p{Nd}-])/u;

export function prismPostcardVisitor(secret, ip) {
  if (secret && ip) return createHmac('sha256', secret).update('prism-postcard-visitor-v1\0').update(ip).digest('hex');
}

function postcardLine(note, alias) {
  const text = note.normalize('NFKC');
  if (unsafeLine.test(text) || hostLike.test(text)) return;
  let line = text
    .replace(/[\p{L}\d.!#$%&'*+\/=?^_`{|}~-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu, ' ')
    .replace(/\b(?:[a-z][a-z\d+.-]*:\/\/|www\.)[^\s]+/gi, ' ')
    .replace(/@[\p{L}\d_.-]+(?:@[\p{L}\d_.-]+)?/gu, ' ')
    .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|\b[\da-f]{16,}\b|[\w+-]{24,}(?:[./][\w+-]{12,})*=*|\b(?:sk|ghp|github_pat|xox[baprs])[-_][\w-]+/gi, ' ')
    .replace(/\s+/g, ' ');
  if (alias) {
    const escaped = alias.normalize('NFKC').replace(/\s+/g, ' ').trim().replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
    line = line.replace(/(?<![\p{L}\p{N}_])(_{1,3}|\*{1,3}|~~|`)([\p{L}\p{M}\p{N}]+)\1(?![\p{L}\p{N}_])/gu, '$2')
      .replace(new RegExp(String.raw`(?<![\p{L}\p{N}_])${escaped}(?![\p{L}\p{N}_])`, 'giu'), ' ');
  }
  line = line.replace(/[`*~\[\]{}|]/g, '').replace(/\s+/g, ' ').trim();
  if (!/[\p{L}]{2,}/u.test(line)) return;
  const characters = [...line];
  return characters.length <= maxLineLength ? line : characters.slice(0, maxLineLength - 1).join('').trimEnd() + '…';
}

export function leavePrismPostcard(kv, author, note, alias) {
  const line = postcardLine(note, alias);
  if (!line) return;
  const queue = kv.get(queueKey) ?? [];
  kv.put(queueKey, [...queue, { author, line }].slice(-maxPostcards));
}

export function takePrismPostcard(kv, visitor) {
  const queue = kv.get(queueKey) ?? [];
  const index = queue.findIndex(({ author }) => author !== visitor);
  if (index < 0) return;
  const [{ line }] = queue.splice(index, 1);
  kv.put(queueKey, queue);
  return { label: 'Postcard left by a previous guest', line };
}
