export const requestReferralTags = new WeakMap();

export function referralTag(url) {
  const values = url.searchParams.getAll('r');
  return values.length === 1 && /^[a-z0-9_-]{1,64}$/i.test(values[0]) ? values[0] : undefined;
}

export function withReferralTag(url, tag) {
  if (!tag) return url;
  const tagged = new URL(url);
  tagged.searchParams.set('r', tag);
  return tagged.href;
}
