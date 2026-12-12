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

export function prismSourceQuery(search) {
  const entry = sourceEntry(new URLSearchParams(search));
  return entry ? '?' + new URLSearchParams([entry]) : '';
}
