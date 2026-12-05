import { chargeForResult, failure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';

export const buyerMapPath = '/api/mpp/buyer-map';
export const buyerMapPrice = '0.0015';
export const buyerMapDomain = 'cloudflare.com';
const source = 'Wikidata (CC0 1.0)';
const maxBodyBytes = 2048;
const entityId = /^Q[1-9]\d*$/;
const fields = {
  industry: 'P452', headquarters: 'P159', founded: 'P571',
  products: 'P1056', parent: 'P749',
};
const input = {
  type: 'object', required: ['domain'], additionalProperties: false,
  properties: {
    domain: { type: 'string', description: 'Company hostname, not a URL or IP address.' },
    sample: { type: 'string', const: 'true', description: 'Redeem a free sample with a funded prepaid Bearer key.' },
  },
};
const discovery = {
  queryParams: { domain: buyerMapDomain },
  querySchema: input,
  outputSchema: {
    type: 'object',
    required: ['account', 'buyer_roles', 'signals', 'gaps', 'amount_usd', 'filter', 'snapshot_date', 'data_source', 'source_retrieved_at'],
    properties: {
      account: { type: ['object', 'null'] }, buyer_roles: { type: 'array', items: { type: 'object' } },
      signals: { type: 'array', items: { type: 'object' } }, gaps: { type: 'array', items: { type: 'string' } },
      amount_usd: { type: 'string' }, filter: { type: 'object', required: ['domain'], properties: { domain: { type: 'string' } } },
      next: nextLinksSchema,
      snapshot_date: { type: 'string', format: 'date' }, data_source: { const: source },
      source_retrieved_at: { type: 'string', format: 'date-time' },
    },
  },
  outputExample: {
    account: { name: 'Cloudflare', industry: ['information and communications technology'], headquarters: ['San Francisco'],
      founded: '2009-07-17', products: ['reverse proxy'], parent: [], source_url: 'https://www.wikidata.org/wiki/Q4778915',
      source_date: '2026-12-03' },
    buyer_roles: [{ role: 'Operations lead', status: 'inferred', evidence: 'Wikidata lists headquarters in San Francisco.',
      verify: 'Does headquarters own this purchase?', source_url: 'https://www.wikidata.org/wiki/Q4778915', source_date: '2026-12-03' }],
    signals: [{ type: 'founded', value: '2009-07-17', event_date: '2009-07-17',
      source_url: 'https://www.wikidata.org/wiki/Q4778915', source_date: '2026-12-03' }],
    gaps: ['No verified decision-makers, contact data, budget, buying intent or purchase timeline.'],
    amount_usd: buyerMapPrice, filter: { domain: buyerMapDomain }, snapshot_date: '2026-12-03',
    data_source: source, source_retrieved_at: '2026-12-03T12:00:00.000Z',
  },
};

export function parseBuyerMapQuery(params) {
  for (const key of params.keys()) {
    if (!['domain', 'sample'].includes(key) || params.getAll(key).length !== 1) throw new Error('invalid_query');
  }
  const domain = (params.get('domain') ?? '').trim().toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  if (domain.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain)) {
    throw new Error('invalid_domain');
  }
  if (params.has('sample') && params.get('sample') !== 'true') throw new Error('invalid_sample');
  return { domain };
}

async function wikiJson(origin, path, params, signal, accept = 'application/json') {
  const url = new URL(path, origin);
  url.search = new URLSearchParams(params);
  const response = await fetch(url, {
    redirect: 'manual', signal, headers: { Accept: accept, 'User-Agent': 'PhantomPipe/1.0 (https://phantompipe.com/)' },
  });
  if (!response.ok) throw new Error('upstream_error');
  return response.json();
}

async function entities(ids, props, signal) {
  const body = await wikiJson('https://www.wikidata.org', '/w/api.php', {
    action: 'wbgetentities', format: 'json', ids: ids.join('|'), languages: 'en', props,
  }, signal);
  if (body.success !== 1 || !body.entities) throw new Error('invalid_entities');
  return body.entities;
}

function statements(claims, property, sourceDate) {
  const rows = (claims[property] ?? []).filter((row) =>
    row.rank !== 'deprecated' && (property !== fields.parent || !row.qualifiers?.P582?.some((qualifier) => {
      const end = wikidate(qualifier.datavalue?.value);
      return end !== null && end <= sourceDate;
    })));
  return rows.some((row) => row.rank === 'preferred') ? rows.filter((row) => row.rank === 'preferred') : rows;
}

function wikidate(value) {
  const parts = /^\+(\d{4})-(\d{2})-(\d{2})T/.exec(value?.time ?? '');
  if (!parts || value.precision < 9) return null;
  return parts.slice(1, Math.min(value.precision - 7, 4)).join('-');
}

export async function researchBuyerMap(domain, sourceAt) {
  const signal = AbortSignal.timeout(10_000);
  const urls = ['https', 'http'].flatMap((protocol) => ['', 'www.'].flatMap((prefix) =>
    ['', '/'].map((slash) => `${protocol}://${prefix}${domain}${slash}`)));
  const empty = (reason) => ({
    account: null, buyer_roles: [], signals: [], gaps: [reason], amount_usd: '0.000',
    data_source: source, source_retrieved_at: sourceAt,
  });
  const data = await wikiJson('https://query.wikidata.org', '/sparql', {
    query: `SELECT DISTINCT ?company WHERE { VALUES ?website { ${urls.map((url) => '<' + url + '>').join(' ')} }
      ?company wdt:P856 ?website; wdt:P452 ?industry; wdt:P159 ?headquarters .
    } LIMIT 2`,
  }, signal, 'application/sparql-results+json');
  const matches = data.results.bindings;
  if (!matches.length) return empty('No organization with an exact website match, industry and headquarters was found in Wikidata.');
  if (matches.length !== 1) return empty('Multiple organizations share this official website in Wikidata; no match was selected.');

  const id = matches[0].company.value.split('/').at(-1);
  if (!entityId.test(id)) throw new Error('invalid_entity_id');
  const item = (await entities([id], 'labels|claims', signal))[id];
  if (!item || !item.claims) throw new Error('missing_entity');
  if (!statements(item.claims, 'P856').some(({ mainsnak }) => urls.includes(mainsnak?.datavalue?.value))) {
    return empty('The matched organization no longer lists this website in Wikidata.');
  }
  const name = item.labels?.en?.value;
  if (!name) return empty('The matched Wikidata entity has no English name.');

  const sourceFields = { source_url: `https://www.wikidata.org/wiki/${id}`, source_date: sourceAt.slice(0, 10) };
  const selected = Object.fromEntries(Object.entries(fields).map(([key, prop]) =>
    [key, statements(item.claims, prop, sourceFields.source_date).filter(({ mainsnak }) => mainsnak?.datavalue).slice(0, 5)]));
  const values = (key) => selected[key].map(({ mainsnak }) => mainsnak.datavalue.value);
  const related = [...new Set(Object.keys(fields).flatMap(values)
    .map((value) => value?.id).filter((qid) => entityId.test(qid ?? '')))];
  const labels = related.length ? await entities(related, 'labels', signal) : {};
  const descriptions = (key) => [...new Set(values(key).map((value) => labels[value?.id]?.labels?.en?.value).filter(Boolean))];
  const facts = {
    industry: descriptions('industry'), headquarters: descriptions('headquarters'),
    founded: values('founded').map(wikidate).find(Boolean) ?? null,
    products: descriptions('products'), parent: descriptions('parent'),
  };
  if (!facts.industry.length || !facts.headquarters.length) {
    return empty('The matched organization did not have usable English industry and headquarters values.');
  }
  const buyerRoles = [
    { role: 'Operations lead', evidence: `Wikidata lists headquarters in ${facts.headquarters.join(', ')}.`,
      verify: 'Does the headquarters team own this purchase, or is it delegated to a region or business unit?' },
    { role: 'Business-unit lead', evidence: `Wikidata lists the industry as ${facts.industry.join(', ')}.`,
      verify: 'Which business unit owns the problem and the success metric?' },
  ];
  if (facts.products.length) buyerRoles.push({
    role: 'Product or engineering lead', evidence: `Wikidata lists products or services including ${facts.products.join(', ')}.`,
    verify: 'Which team owns evaluation and integration for the relevant product line?',
  });
  if (facts.parent.length) buyerRoles.push({
    role: 'Parent-company procurement or finance', evidence: `Wikidata lists a parent organization: ${facts.parent.join(', ')}.`,
    verify: 'Does the parent approve vendor onboarding or sign contracts?',
  });
  const [headcount] = (item.claims.P1128 ?? []).flatMap(({ rank, mainsnak, qualifiers }) => {
    if (rank === 'deprecated') return [];
    const date = wikidate(qualifiers?.P585?.[0]?.datavalue?.value);
    const value = Number(mainsnak?.datavalue?.value?.amount);
    return date && Number.isSafeInteger(value) && value >= 0 ? [{ date, value, preferred: rank === 'preferred' }] : [];
  }).sort((a, b) => b.date.localeCompare(a.date) || Number(b.preferred) - Number(a.preferred));
  const signals = headcount ? [{ type: 'reported_headcount', value: headcount.value, event_date: headcount.date, ...sourceFields }] : [];
  if (facts.founded) signals.push({ type: 'founded', value: facts.founded, event_date: facts.founded, ...sourceFields });
  return {
    account: { name, ...facts, ...sourceFields },
    buyer_roles: buyerRoles.map((row) => ({ ...row, status: 'inferred', ...sourceFields })),
    signals,
    gaps: ['No verified decision-makers, contact data, budget, buying intent or purchase timeline.',
      'Wikidata can be incomplete or stale. A headquarters, product, or staffing fact is not a purchase trigger.',
      ...(!signals.some(({ type }) => type === 'reported_headcount') ? ['No dated headcount found.'] : []),
      ...(!facts.parent.length ? ['No English parent organization found; ownership is unverified.'] : [])],
    amount_usd: buyerMapPrice, data_source: source, source_retrieved_at: sourceAt,
  };
}

const fail = (error, status, sourceAt, headers) => failure(error, status, sourceAt, headers, source);

async function readPostParams(request) {
  if (!request.body) return new URLSearchParams();
  const reader = request.body.getReader();
  const bytes = new Uint8Array(maxBodyBytes);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.length) {
        void reader.cancel().catch(() => {});
        throw new Error('invalid_body');
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    if (!text.trim()) return new URLSearchParams();
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('invalid_body');
    for (const [key, value] of Object.entries(body)) {
      if (typeof value !== 'string') throw new Error(key === 'domain' ? 'invalid_domain' : key === 'sample' ? 'invalid_sample' : 'invalid_body');
    }
    return new URLSearchParams(Object.entries(body));
  } catch (error) {
    throw new Error(['invalid_domain', 'invalid_sample'].includes(error.message) ? error.message : 'invalid_body');
  } finally {
    reader.releaseLock();
  }
}

async function lookup(request, env, query, scope) {
  const sourceAt = new Date().toISOString();
  const date = sourceAt.slice(0, 10);
  const cache = env.PAY_PER_CALL_STATE.getByName('cache:' + date + ':' + scope);
  const cached = await cache.fetch('https://results.internal/');
  if (cached.ok) return (await cached.json()).result;
  if (cached.status !== 404) return fail('buyer_map_unavailable', 503);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'buyer-map:' + ip })).success) {
    return fail('buyer_map_rate_limited', 429, null, { 'Retry-After': '60' });
  }
  const quota = env.PAY_PER_CALL_STATE.getByName('buyer-map-wikidata-quota');
  if (!(await quota.fetch('https://results.internal/quota', { method: 'POST' })).ok) {
    return fail('buyer_map_rate_limited', 429, null, { 'Retry-After': '60' });
  }
  let result;
  try {
    result = await researchBuyerMap(query.domain, sourceAt);
  } catch {
    return fail('wikidata_unavailable', 502, sourceAt);
  }
  if (!result.account) return result;
  const saved = await cache.fetch('https://results.internal/daily-cache', {
    method: 'POST', body: JSON.stringify({ result }),
  });
  return saved.ok ? (await saved.json()).result : fail('buyer_map_unavailable', 503, sourceAt);
}

export async function handleBuyerMap(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, null, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let params = new URL(request.url).searchParams;
  let query;
  try {
    if (request.method === 'POST') {
      if (params.size) throw new Error('invalid_query');
      params = await readPostParams(request);
    }
    if (params.size) query = parseBuyerMapQuery(params);
  } catch (error) {
    return fail(error.message, 400);
  }
  const terms = { amount: buyerMapPrice, description: 'Company buyer-role map and account research from a domain', source, discovery,
    docsUrl: 'https://phantompipe.com/docs/#buyer-map' };
  if (!query) {
    return chargeForResult(request, env, { ...terms, scope: buyerMapPath + ':discovery', discoveryOnly: true });
  }
  const scope = buyerMapPath + ':' + query.domain;
  return chargeForResult(request, env, {
    ...terms, scope,
    filter: query, sample: params.has('sample'), free: (result) => result.account === null,
    result: () => lookup(request, env, query, scope),
  });
}
