import { Buffer } from 'node:buffer';
import { createHash, timingSafeEqual } from 'node:crypto';
import { findPackedRange, maxIpBatchBytes, maxIpChunkBytes, maxIpChunksPerBatch,
  packedFamilies, packedName, packedSources, parsePublicIp } from '../lib/ip-lookup-data.mjs';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';

export const ipLookupPath = '/api/mpp/ip-lookup';
export const ipLookupDataPath = '/api/internal/ip-lookup-data/';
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

const unavailable = () => fail({ message: 'source_unavailable', details: { charged: false } }, 503, { 'Retry-After': '30' });
const loadJson = (body, status = 200, headers = {}) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});
const loadMethods = { chunks: 'POST', activate: 'POST', status: 'GET' };
const validVersion = (version) => typeof version === 'string' && /^[a-zA-Z0-9-]{1,100}$/.test(version);
const validStart = (start, name) => typeof start === 'string' &&
  start.length === (name.endsWith('-v4') ? 8 : 32) && /^[0-9a-f]+$/.test(start);
const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const names = packedSources.flatMap((source) => packedFamilies.map((family) => packedName(source, family)));

function normalizedSources(sources) {
  return Object.fromEntries(packedSources.map((source) => {
    const { source_date, counts } = sources?.[source] ?? {};
    if (!validDate(source_date) ||
        !packedFamilies.every((family) => Number.isSafeInteger(counts?.[family]) && counts[family] >= 0) ||
        !packedFamilies.some((family) => counts[family] > 0)) throw new Error('Invalid IP dataset sources');
    return [source, { source_date, counts: { v4: counts.v4, v6: counts.v6 } }];
  }));
}

function decodeBatch(name, chunks) {
  if (!names.includes(name) || !Array.isArray(chunks) || !chunks.length || chunks.length > maxIpChunksPerBatch) {
    throw new Error('Invalid IP dataset batch');
  }
  const starts = new Set();
  let size = 0;
  return chunks.map(({ start, data_b64 }) => {
    if (!validStart(start, name) || starts.has(start) || typeof data_b64 !== 'string' ||
        !data_b64.length || data_b64.length > Math.ceil(maxIpChunkBytes / 3) * 4) throw new Error('Invalid IP dataset chunk');
    const bytes = atob(data_b64);
    if (!bytes.length || bytes.length > maxIpChunkBytes || (size += bytes.length) > maxIpBatchBytes) {
      throw new Error('Invalid IP dataset chunk size');
    }
    starts.add(start);
    const payload = Buffer.from(bytes, 'latin1');
    return [start, payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)];
  });
}

async function packedRow(chunk, address) {
  if (!chunk) return null;
  const { start_key, payload } = chunk;
  const stream = new Blob([payload]).stream().pipeThrough(new DecompressionStream('gzip'));
  const rows = await new Response(stream).json();
  if (!Array.isArray(rows) || rows[0]?.[0] !== start_key) throw new Error('Invalid IP dataset chunk');
  return findPackedRange(rows, address.key);
}

export class IpLookupData {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chunks (
      version TEXT NOT NULL, name TEXT NOT NULL, start_key TEXT NOT NULL, payload BLOB NOT NULL,
      PRIMARY KEY (version, name, start_key)
    )`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS manifest (
      id INTEGER PRIMARY KEY CHECK (id = 1), version TEXT NOT NULL, sources_json TEXT NOT NULL
    )`);
  }

  manifest() {
    return this.sql.exec('SELECT version, sources_json FROM manifest WHERE id = 1').toArray()[0];
  }

  async lookup(address) {
    const active = this.manifest();
    if (!active) return unavailable();
    const { version, sources_json } = active;
    const chunks = packedSources.map((source) => this.sql.exec(`SELECT start_key, payload FROM chunks
      WHERE version = ? AND name = ? AND start_key <= ? ORDER BY start_key DESC LIMIT 1`,
    version, packedName(source, address.family), address.key).toArray()[0]);
    const [network, dbip] = await Promise.all(chunks.map((chunk) => packedRow(chunk, address)));
    return Response.json({ network, dbip, sources: JSON.parse(sources_json) });
  }

  writeChunks(version, name, batch) {
    return this.storage.transactionSync(() => {
      if (this.manifest()?.version === version) return loadJson({ error: 'version_active' }, 409);
      for (const [start, payload] of batch) {
        this.sql.exec('INSERT OR REPLACE INTO chunks VALUES (?, ?, ?, ?)', version, name, start, payload);
      }
      return loadJson({ written: batch.length });
    });
  }

  activate(version, sources) {
    return this.storage.transactionSync(() => {
      const active = this.manifest();
      const sourcesJson = JSON.stringify(sources);
      if (active?.version === version) {
        return active.sources_json === sourcesJson ? loadJson({ active: { version, sources } })
          : loadJson({ error: 'version_active' }, 409);
      }
      for (const source of packedSources) {
        for (const family of packedFamilies) {
          const hasChunks = this.sql.exec('SELECT 1 FROM chunks WHERE version = ? AND name = ? LIMIT 1',
            version, packedName(source, family)).toArray().length !== 0;
          if (hasChunks !== (sources[source].counts[family] > 0)) return loadJson({ error: 'incomplete_version' }, 409);
        }
      }
      this.sql.exec('INSERT OR REPLACE INTO manifest VALUES (1, ?, ?)', version, sourcesJson);
      this.sql.exec('DELETE FROM chunks WHERE version != ?', version);
      return loadJson({ active: { version, sources } });
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/lookup' && request.method === 'GET') {
      const address = parsePublicIp(url.searchParams.get('ip'));
      if (!address) return loadJson({ error: 'invalid_public_ip' }, 400);
      try {
        return await this.lookup(address);
      } catch {
        return unavailable();
      }
    }
    const action = url.pathname.slice(ipLookupDataPath.length);
    if (!url.pathname.startsWith(ipLookupDataPath) || !Object.hasOwn(loadMethods, action) || request.method !== loadMethods[action]) {
      return loadJson({ error: 'not_found' }, 404);
    }
    if (action === 'status') {
      const active = this.manifest();
      return loadJson({ active: active ? { version: active.version, sources: JSON.parse(active.sources_json) } : null });
    }
    let version, name, batch, sources;
    try {
      const body = await readBody(request, action === 'chunks' ? maxIpBatchBytes * 2 : 4096);
      ({ version, name } = body);
      if (!validVersion(version)) throw new Error('Invalid IP dataset version');
      if (action === 'chunks') batch = decodeBatch(name, body.chunks);
      else sources = normalizedSources(body.sources);
    } catch {
      return loadJson({ error: 'invalid_body' }, 400);
    }
    return action === 'chunks' ? this.writeChunks(version, name, batch) : this.activate(version, sources);
  }
}

function ipLookupStore(binding) {
  return binding.get(binding.idFromName('dataset'));
}

export async function handleIpLookupData(request, env) {
  const action = new URL(request.url).pathname.slice(ipLookupDataPath.length);
  if (!env.IP_LOOKUP_LOAD_TOKEN || !Object.hasOwn(loadMethods, action)) return loadJson({ error: 'not_found' }, 404);
  const token = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  const hash = (value) => createHash('sha256').update(value).digest();
  if (!token || !timingSafeEqual(hash(token), hash(env.IP_LOOKUP_LOAD_TOKEN))) {
    return loadJson({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
  }
  const method = loadMethods[action];
  if (request.method !== method) return loadJson({ error: 'method_not_allowed' }, 405, { Allow: method });
  try {
    return await ipLookupStore(env.IP_LOOKUP_DATA).fetch(request);
  } catch {
    return unavailable();
  }
}
const countryCode = (value) => value !== 'ZZ' && /^[A-Z]{2}$/.test(value ?? '') ? value : null;
const fail = (error, status, headers) => failure(error, status, null, headers, dataSource);
const terms = { amount: ipLookupPrice, description: 'Look up a public IPv4 or IPv6 address: ASN, network owner, country, region, city and coordinates.',
  docsUrl: ipLookupDocs, source: dataSource, discovery: ipLookupDiscovery };

async function readResult(binding, address, now) {
  try {
    const url = new URL('https://ip-lookup.internal/lookup');
    url.searchParams.set('ip', address.ip);
    const response = await ipLookupStore(binding).fetch(new Request(url));
    if (!response.ok) return unavailable();
    const { network, dbip, sources } = await response.json();
    const dates = Object.fromEntries(packedSources.map((source) => [source, sources[source].source_date]));
    const geo = dbip?.[2] === 'ZZ' ? null : dbip;
    return {
      ip: address.ip, asn: network?.[2] || null, as_owner: network?.[2] ? network[4] : null,
      country: countryCode(network?.[3]) ?? countryCode(geo?.[2]),
      region: geo?.[3] ?? null, city: geo?.[4] ?? null, lat: geo?.[5] ?? null, lon: geo?.[6] ?? null, timezone: null,
      attribution, source_date: Object.values(dates).sort()[0], sources: datedSources(dates),
      data_source: dataSource, source_retrieved_at: now, snapshot_date: now.slice(0, 10),
    };
  } catch {
    return unavailable();
  }
}

async function readInput(request) {
  const params = new URL(request.url).searchParams;
  if (params.size > 1 || (params.size && request.body)) throw new Error('invalid_query');
  if (!request.body) return Object.fromEntries(params);
  return readBody(request, 2048);
}

async function readBody(request, limit) {
  if (!request.body) return {};
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0, body = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if ((length += value.byteLength) > limit) throw new Error();
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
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
