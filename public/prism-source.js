import { prismQueryThread } from './prism-threads.js';

export const prismSourcePattern = '^[a-z0-9-]{1,40}$';
const sourcePattern = new RegExp(prismSourcePattern);
export const validPrismSource = (ref) => typeof ref === 'string' && sourcePattern.test(ref) && !/\s/.test(ref);
export const publicPrismSource = (ref) => validPrismSource(ref) && ref !== 'internal-qa' && ref !== 'unattributed' && !ref.startsWith('oc-');

function sourceEntry(params) {
  for (const key of ['ref', 'r']) {
    const value = params.getAll(key).find(publicPrismSource);
    if (value !== undefined) return [key, value];
  }
}

export const prismQuerySource = (params) => sourceEntry(params)?.[1];

export function prismReferralTags(params) {
  const tags = Object.fromEntries(['ref', 'r'].flatMap((key) => {
    const value = params.getAll(key).find(publicPrismSource);
    return value === undefined ? [] : [[key, value]];
  }));
  const thread = prismQueryThread(params);
  if (thread && thread !== tags.ref && thread !== tags.r) {
    if (!tags.ref && tags.r) tags.ref = tags.r;
    tags.r = thread;
  }
  return tags;
}

export function prismSourceQuery(search) {
  const params = new URLSearchParams(search);
  const entry = sourceEntry(params);
  if (!entry) return '';
  const thread = prismQueryThread(params);
  const forwarded = new URLSearchParams([entry]);
  if (thread && thread !== entry[1]) forwarded.append('r', thread);
  return '?' + forwarded;
}
