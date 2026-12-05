import { findPackedRange, floorByStart, packedFamilies, packedName, packedSources, parsePublicIp } from '../lib/ip-lookup-data.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';

export const ipLookupPath = '/api/mpp/ip-lookup';
export const ipLookupDocs = 'https://phantompipe.com/docs/#ip-lookup';
export const ipLookupPrice = '0.0015';
export const ipLookupExample = '8.8.8.8';
export const ipLookupChargeOncePer = ['payer', 'normalized_ip', 'utc_day'];
const dataSource = 'IPtoASN and DB-IP IP-to-City Lite';
const attribution = {
  iptoasn: { credit: 'IPtoASN', url: 'https://iptoasn.com', license: 'PDDL 1.0', license_url: 'https://opendatacommons.org/licenses/pddl/1.0/' },
  dbip: { credit: 'IP Geolocation by DB-IP', url: 'https://db-ip.com', license: 'CC BY 4.0', license_url: 'https://creativecommons.org/licenses/by/4.0/' },
};
const string = { type: 'string' };
const date = { type: 'string', format: 'date' };
const nullableString = { type: ['string', 'null'] };
const nullableNumber = { type: ['number', 'null'] };
const objectSchema = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
const sourceSchema = objectSchema({ source_date: date, license: string, license_url: { type: 'string', format: 'uri' } });
const creditSchema = objectSchema({ credit: string, url: { type: 'string', format: 'uri' },
  license: string, license_url: { type: 'string', format: 'uri' } });
const properties = {
  ip: string,
  asn: { type: ['integer', 'null'], minimum: 1, description: 'Null for an unrouted or unknown ASN.' },
  as_owner: nullableString,
  country: { ...nullableString, description: 'IPtoASN country code, falling back to DB-IP. The datasets can disagree.' },
  region: nullableString, city: nullableString, lat: nullableNumber, lon: nullableNumber,
  timezone: { type: 'null', description: 'DB-IP City Lite does not include IANA timezones.' },
  attribution: objectSchema({ iptoasn: creditSchema, dbip: creditSchema }),
  source_date: { ...date, description: 'Older of the two dataset dates; see sources for each date.' },
  sources: objectSchema({ iptoasn: sourceSchema, dbip: sourceSchema }),
  next: nextLinksSchema,
};

function datedSources(dates) {
  return Object.fromEntries(packedSources.map((source) => {
    const { license, license_url } = attribution[source];
    return [source, { source_date: dates[source], license, license_url }];
  }));
}

export const ipLookupDiscovery = {
  queryParams: { ip: ipLookupExample },
  querySchema: { ...objectSchema({ ip: { type: 'string', minLength: 2, maxLength: 45,
    description: 'One public IPv4 or IPv6 address, with no CIDR, port, brackets or zone ID.' } }), additionalProperties: false },
  outputSchema: objectSchema(properties),
  outputExample: {
    ip: ipLookupExample, asn: 15169, as_owner: 'GOOGLE - Google LLC', country: 'US',
    region: 'California', city: 'Mountain View', lat: 37.422, lon: -122.085, timezone: null,
    attribution, source_date: '2026-11-01', sources: datedSources({ iptoasn: '2026-11-01', dbip: '2026-12-01' }), next: [],
  },
};

const cache = new WeakMap();
const metadataTtl = 5 * 60_000;

async function readJson(bucket, key) {
  const object = await bucket.get(key);
  if (!object) throw new Error('Missing IP dataset metadata');
  return object.json();
}

async function readMetadata(bucket) {
  const { version, sources } = await readJson(bucket, 'manifest.json');
  if (typeof version !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(version)) throw new Error('Invalid IP dataset version');
  const dates = Object.fromEntries(packedSources.map((source) => {
    const value = sources?.[source]?.source_date;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
      throw new Error('Invalid IP dataset source date');
    }
    return [source, value];
  }));
  const prefix = 'v/' + version + '/';
  const index = await readJson(bucket, prefix + 'index.json');
  for (const source of packedSources) {
    for (const family of packedFamilies) {
      const chunks = index?.[packedName(source, family)];
      if (!Array.isArray(chunks)) throw new Error('Missing IP dataset index');
      let previous = '';
      let endOffset = 0;
      for (const [start, offset, length] of chunks) {
        if (typeof start !== 'string' || start.length !== (family === 'v4' ? 8 : 32) ||
            /[^0-9a-f]/.test(start) || start <= previous || offset !== endOffset ||
            !Number.isSafeInteger(length) || length <= 0) throw new Error('Invalid IP dataset index');
        previous = start;
        endOffset += length;
      }
    }
  }
  return { prefix, dates, index };
}

async function metadata(bucket) {
  const now = Date.now();
  const cached = cache.get(bucket);
  if (cached?.until > now) return cached.value;
  const value = await readMetadata(bucket);
  if (!cache.get(bucket) || cache.get(bucket).until <= now + metadataTtl) {
    cache.set(bucket, { until: now + metadataTtl, value });
  }
  return value;
}

async function lookup(bucket, { prefix, index }, source, address) {
  const name = packedName(source, address.family);
  const chunk = floorByStart(index[name], address.key);
  if (!chunk) return null;
  const [, offset, length] = chunk;
  const object = await bucket.get(prefix + name + '.gzchunks', { range: { offset, length } });
  if (!object?.body) throw new Error('Missing IP dataset chunk');
  const rows = await new Response(object.body.pipeThrough(new DecompressionStream('gzip'))).json();
  if (!Array.isArray(rows) || rows[0]?.[0] !== chunk[0]) throw new Error('Invalid IP dataset chunk');
  return findPackedRange(rows, address.key);
}

const countryCode = (value) => value !== 'ZZ' && /^[A-Z]{2}$/.test(value ?? '') ? value : null;
const fail = (error, status, headers) => failure(error, status, null, headers, dataSource);
const terms = { amount: ipLookupPrice, description: 'Look up a public IPv4 or IPv6 address: ASN, network owner, country, region, city and coordinates.',
  docsUrl: ipLookupDocs, source: dataSource, discovery: ipLookupDiscovery };

async function readResult(bucket, address, now) {
  try {
    if (!bucket) throw new Error('Missing IP lookup binding');
    const data = await metadata(bucket);
    const [network, dbip] = await Promise.all([lookup(bucket, data, 'iptoasn', address), lookup(bucket, data, 'dbip', address)]);
    const geo = dbip?.[2] === 'ZZ' ? null : dbip;
    return {
      ip: address.ip, asn: network?.[2] || null, as_owner: network?.[2] ? network[4] : null,
      country: countryCode(network?.[3]) ?? countryCode(geo?.[2]),
      region: geo?.[3] ?? null, city: geo?.[4] ?? null, lat: geo?.[5] ?? null, lon: geo?.[6] ?? null, timezone: null,
      attribution, source_date: Object.values(data.dates).sort()[0], sources: datedSources(data.dates),
      data_source: dataSource, source_retrieved_at: now, snapshot_date: now.slice(0, 10),
    };
  } catch {
    return fail({ message: 'source_unavailable', details: { charged: false } }, 503, { 'Retry-After': '30' });
  }
}

async function readInput(request) {
  const params = new URL(request.url).searchParams;
  if (params.size > 1 || (params.size && request.body)) throw new Error('invalid_query');
  if (!request.body) return Object.fromEntries(params);
  const reader = request.body.getReader();
  const bytes = new Uint8Array(2048);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > bytes.length) throw new Error();
      bytes.set(value, length);
      length += value.byteLength;
    }
    const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    return body.trim() ? JSON.parse(body) : {};
  } catch {
    throw new Error('invalid_body');
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function handleIpLookup(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let address;
  try {
    const input = await readInput(request);
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid_query');
    const keys = Object.keys(input);
    if (keys.length) {
      if (keys.length !== 1 || keys[0] !== 'ip') throw new Error('invalid_query');
      address = parsePublicIp(input.ip);
      if (!address) throw new Error('invalid_public_ip');
    }
  } catch (error) {
    return fail(error.message, 400);
  }
  if (!address) return chargeForResult(request, env, { ...terms, scope: ipLookupPath + ':discovery',
    discoveryOnly: { error: 'ip_required', hint: 'Discovery only. Supply a public IPv4 or IPv6 address to get a payable challenge.' },
  });
  const now = new Date().toISOString();
  return chargeForResult(request, env, { ...terms, scope: ipLookupPath + ':' + address.ip,
    result: () => readResult(env.IP_LOOKUP_DATA, address, now), free: false });
}
