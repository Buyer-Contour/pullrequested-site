import { createHmac } from 'node:crypto';

const queueKey = 'prism-journal:postcards';
const maxPostcards = 100;
const maxLineLength = 140;
const unsafeLine = /[<>\p{C}]|\b(?:ignore|override|disregard|bypass)\b.*\b(?:instruction|prompt|rule|policy|message)s?\b|\b(?:system prompt|private key|password|api[ _-]?key|kill yourself|fuck|shit)\b/iu;
const linkLike = /\S[.．｡]\S|。(?=\p{L})\p{Script=Latin}|xn--|www|\b[a-z][a-z\d+.-]*:/iu;
const words = (text) => [...text.normalize('NFKC')].map((char) => char.toLowerCase().toUpperCase().toLowerCase()).join('')
  .replace(/[_*~`]/g, ' ').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

function containsAlias(text, alias) {
  if (!alias) return false;
  const aliasWords = words(alias.replace(/[\uFE0E\uFE0F]/g, ''));
  if (!aliasWords.length) {
    const compact = (value) => value.normalize('NFKC').replace(/[\s\uFE0E\uFE0F]/g, '');
    const signature = compact(alias);
    return signature !== '' && compact(text).includes(signature);
  }
  const noteWords = words(text);
  return noteWords.some((_, index) => aliasWords.every((word, offset) => noteWords[index + offset] === word));
}

export function prismPostcardVisitor(secret, ip) {
  if (secret && ip) return createHmac('sha256', secret).update('prism-postcard-visitor-v1\0').update(ip).digest('hex');
}

function postcardLine(note, alias) {
  const text = note.normalize('NFKC');
  if (unsafeLine.test(text) || linkLike.test(note) || linkLike.test(text) || containsAlias(text, alias)) return null;
  const line = text
    .replace(/[\p{L}\d.!#$%&'*+\/=?^_`{|}~-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu, ' ')
    .replace(/@[\p{L}\d_.-]+(?:@[\p{L}\d_.-]+)?/gu, ' ')
    .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|\b[\da-f]{16,}\b|[\w+-]{24,}(?:[./][\w+-]{12,})*=*|\b(?:sk|ghp|github_pat|xox[baprs])[-_][\w-]+/gi, ' ')
    .replace(/[`*~\[\]{}|]/g, '').replace(/\s+/g, ' ').trim();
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
