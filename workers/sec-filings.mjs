import { chargeForResult, failure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';

export const secFilingsPath = '/api/mpp/sec-filings';
export const secFilingsDocs = 'https://phantompipe.com/docs/#sec-filings';
export const secFilingsPrice = '0.0015';
export const secFilingsExample = 'AAPL';
const dataSource = 'SEC EDGAR';
const dataLicense = 'US public domain (federal EDGAR metadata only)';
const tickerIndex = 'https://www.sec.gov/files/company_tickers.json';
const submissions = 'https://data.sec.gov/submissions/';
const userAgent = 'Phantom Pipe dane@phantompipe.com';
const limit = 20;
const maxArchiveFiles = 5;
const retryAfter = 30;
const tickerPattern = /^[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)*$/;
const cikPattern = /^[0-9]{1,10}$/;
const formCode = '[A-Za-z0-9][A-Za-z0-9 /-]{0,31}';
const formsPattern = new RegExp('^' + formCode + '( *, *' + formCode + '){0,19}$');
const params = {
  ticker: { type: 'string', maxLength: 20, pattern: tickerPattern.source, description: 'SEC ticker, such as AAPL or BRK-B. Supply ticker or CIK, not both.' },
  cik: { type: 'string', pattern: cikPattern.source, not: { pattern: '^0+$' }, description: 'Nonzero EDGAR Central Index Key, with or without leading zeros.' },
  forms: { type: 'string', maxLength: 256, pattern: formsPattern.source, description: 'Optional comma-separated SEC form codes, such as 10-K,10-Q,8-K.' },
};
const filingProperties = {
  form: { type: 'string' },
  filed_date: { type: 'string', format: 'date' },
  accession: { type: 'string' },
  url: { type: 'string', format: 'uri' },
  items: { type: 'array', items: { type: 'string' }, description: 'Item codes for Form 8-K and 8-K/A; empty for other forms.' },
};
const properties = {
  cik: { type: 'string', pattern: '^[0-9]{10}$' },
  name: { type: 'string' },
  sic: { type: ['string', 'null'] },
  forms: { type: 'array', items: { type: 'string' } },
  filings: { type: 'array', maxItems: limit, items: { type: 'object', required: Object.keys(filingProperties), properties: filingProperties } },
  older_filings_not_scanned: { type: 'boolean', description: 'True if older submission files could contain more matches but the lookup reached its scan limit.' },
  source_date: { type: 'string', format: 'date' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: dataSource },
  data_license: { const: dataLicense },
  source_url: { type: 'string', format: 'uri' },
  amount_usd: { type: 'string', enum: ['0.000', secFilingsPrice] },
};
export const secFilingsDiscovery = {
  queryParams: { ticker: secFilingsExample },
  querySchema: { type: 'object', additionalProperties: false, required: [], properties: params,
    oneOf: [{ required: ['ticker'] }, { required: ['cik'] }] },
  outputSchema: { type: 'object', required: Object.keys(properties), properties: {
    ...properties, website: { type: 'string', description: 'Issuer website where supplied by EDGAR.' }, next: nextLinksSchema,
  } },
  outputExample: {
    cik: '0000320193', name: 'Apple Inc.', sic: '3571', forms: [],
    filings: [{ form: '8-K', filed_date: '2024-05-02', accession: '0000320193-24-000068',
      url: 'https://www.sec.gov/Archives/edgar/data/320193/000032019324000068/0000320193-24-000068-index.html', items: ['2.02', '9.01'] }],
    older_filings_not_scanned: false, source_date: '2024-05-02', source_retrieved_at: '2024-05-03T12:00:00.000Z', snapshot_date: '2024-05-03',
    data_source: dataSource, data_license: dataLicense, source_url: submissions + 'CIK0000320193.json', amount_usd: secFilingsPrice,
  },
};

const secCik = (value) => {
  if (!cikPattern.test(value) || /^0+$/.test(value)) throw new Error('invalid_cik');
  return value.padStart(10, '0');
};
const tickerKey = (ticker) => ticker.toUpperCase().replaceAll('.', '-');

export function parseSecFilings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.entries(input).some(([key, value]) => !Object.hasOwn(params, key) || typeof value !== 'string')) {
    throw new Error('invalid_query');
  }
  if (!Object.keys(input).length) return null;
  const { ticker, cik, forms } = input;
  if ((ticker === undefined) === (cik === undefined)) throw new Error('ticker_or_cik_required');
  if (ticker !== undefined && (ticker.length > params.ticker.maxLength || !tickerPattern.test(ticker))) throw new Error('invalid_ticker');
  if (forms !== undefined && (forms.length > params.forms.maxLength || !formsPattern.test(forms))) throw new Error('invalid_forms');
  const normalizedForms = [...new Set(forms?.toUpperCase().split(',').map((form) => form.trim().replace(/ +/g, ' ')))].sort();
  return { ...(ticker === undefined ? { cik: secCik(cik) } : { ticker: tickerKey(ticker) }),
    ...(normalizedForms.length && { forms: normalizedForms.join(',') }) };
}

async function readQuery(request) {
  const query = new URL(request.url).searchParams;
  if (query.size !== new Set(query.keys()).size) throw new Error('invalid_query');
  if (!request.body) return parseSecFilings(Object.fromEntries(query));
  if (query.size) throw new Error('invalid_query');
  const reader = request.body.getReader();
  const buffer = new Uint8Array(2048);
  let length = 0;
  let body;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > buffer.length) {
        void reader.cancel().catch(() => {});
        throw new Error();
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error('invalid_body');
  } finally {
    reader.releaseLock();
  }
  return parseSecFilings(body);
}

const fail = (error, status, headers) => failure(error, status, null, headers, dataSource);
const unavailable = (seconds = retryAfter) => fail({ message: 'source_unavailable', details: {
  charged: false, retry_after_seconds: Number(seconds),
} }, 503, { 'Retry-After': String(seconds) });
const terms = { amount: secFilingsPrice, description: 'SEC EDGAR company filings', docsUrl: secFilingsDocs,
  source: dataSource, discovery: secFilingsDiscovery };

export async function handleSecFilings(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let query;
  try { query = await readQuery(request); }
  catch (error) { return fail(error.message, 400); }
  if (!query) return chargeForResult(request, env, { ...terms, scope: secFilingsPath + ':discovery',
    discoveryOnly: { error: 'ticker_or_cik_required', hint: 'Discovery only. Supply a ticker or CIK without credentials to get a payable challenge.' },
  });
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const scope = secFilingsPath + ':' + new URLSearchParams(query);
  return chargeForResult(request, env, {
    ...terms, scope, free: (result) => result.filings.length === 0,
    scopeForResult: (result) => secFilingsPath + ':' + result.cik + ':' + result.forms.join(','),
    checkLookup: async () => {
      try {
        if (!(await env.UK_COMPANY_LOOKUPS.limit({ key: 'sec-filings:' + ip })).success) {
          return fail('sec_filings_rate_limited', 429, { 'Retry-After': '60' });
        }
      } catch { return unavailable(); }
    },
    result: async () => {
      try {
        const source = await env.SEC_EDGAR.getByName('sec-edgar').fetch('https://edgar.internal/?' + new URLSearchParams(query));
        if (source.status === 404) return fail('issuer_not_found', 404);
        if (!source.ok) return unavailable(source.headers.get('Retry-After') || retryAfter);
        return await source.json();
      } catch { return unavailable(); }
    },
  });
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const compareFiling = (a, b) => b.filed_date.localeCompare(a.filed_date) || b.accepted.localeCompare(a.accepted);

function collectFilings(table, cik, forms) {
  const columns = ['filingDate', 'accessionNumber', 'acceptanceDateTime', 'items'];
  if (!Array.isArray(table?.form) || columns.some((key) => !Array.isArray(table[key]) || table[key].length !== table.form.length)) {
    throw new Error('invalid_edgar_filings');
  }
  return table.form.flatMap((form, i) => {
    const [filedDate, accession, accepted, items] = columns.map((key) => table[key][i]);
    if (typeof form !== 'string' || !form || typeof filedDate !== 'string' || !datePattern.test(filedDate) ||
        typeof accession !== 'string' || !/^\d{10}-\d{2}-\d{6}$/.test(accession) ||
        typeof accepted !== 'string' || typeof items !== 'string') throw new Error('invalid_edgar_filing');
    if (forms.length && !forms.includes(form.toUpperCase())) return [];
    return [{ form, filed_date: filedDate, accession, accepted,
      url: 'https://www.sec.gov/Archives/edgar/data/' + Number(cik) + '/' + accession.replaceAll('-', '') + '/' + accession + '-index.html',
      items: /^8-K(?:\/A)?$/.test(form) ? items.split(',').map((item) => item.trim()).filter(Boolean) : [],
    }];
  });
}

function retrySeconds(value) {
  if (!value) return retryAfter;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, 86_400) : retryAfter;
}

export class SecEdgar {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.cache = new Map();
    this.inFlight = new Map();
  }

  async fetchJson(url, ttl, allowMissing) {
    const cached = this.cache.get(url);
    if (cached?.until > Date.now()) return cached;
    if (this.inFlight.has(url)) return this.inFlight.get(url);
    if (this.inFlight.size >= 8) throw new Error('edgar_busy');
    const load = async () => {
      for (;;) {
        if ((this.storage.kv.get('blocked-until') ?? 0) > Date.now()) throw new Error('edgar_backoff');
        const delay = (this.storage.kv.get('next-request-at') ?? 0) - Date.now();
        if (delay <= 0) break;
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      // A single Durable Object spaces requests across all Worker locations (under 10 requests/sec).
      this.storage.kv.put('next-request-at', Date.now() + 125);
      const response = await fetch(url, {
        redirect: 'manual', signal: AbortSignal.timeout(5000), headers: { 'User-Agent': userAgent, Accept: 'application/json' },
      });
      if (response.status === 429 || response.status === 403 || response.headers.has('Retry-After')) {
        const blockedUntil = Date.now() + retrySeconds(response.headers.get('Retry-After')) * 1000;
        this.storage.kv.put('blocked-until', Math.max(blockedUntil, this.storage.kv.get('blocked-until') ?? 0));
      }
      if (!response.ok && !(allowMissing && response.status === 404)) throw new Error('edgar_unavailable');
      const data = response.ok ? await response.json() : null;
      const retrievedAt = new Date().toISOString();
      if (this.cache.size >= 32 && !this.cache.has(url)) {
        this.cache.delete([...this.cache.keys()].find((key) => key !== tickerIndex));
      }
      const entry = { data, retrievedAt, until: Date.now() + ttl };
      this.cache.delete(url);
      this.cache.set(url, entry);
      return entry;
    };
    const pending = load();
    this.inFlight.set(url, pending);
    try { return await pending; }
    finally { this.inFlight.delete(url); }
  }

  async fetch(request) {
    try {
      const url = new URL(request.url);
      if (url.pathname === '/company-by-name') return await this.companyByName(url.searchParams.get('name'));
      const query = parseSecFilings(Object.fromEntries(url.searchParams));
      const forms = query.forms?.split(',') ?? [];
      let { cik } = query;
      if (!cik) {
        const { data } = await this.fetchJson(tickerIndex, 86_400_000);
        const rows = Object.values(data);
        if (!rows.length || rows.some((row) => !row || typeof row.ticker !== 'string' ||
            !Number.isSafeInteger(row.cik_str) || row.cik_str <= 0 || row.cik_str > 9_999_999_999)) throw new Error('invalid_edgar_index');
        const issuer = rows.find((row) => tickerKey(row.ticker) === query.ticker);
        if (!issuer) return new Response(null, { status: 404 });
        cik = secCik(String(issuer.cik_str));
      }
      const sourceUrl = submissions + 'CIK' + cik + '.json';
      const { data, retrievedAt } = await this.fetchJson(sourceUrl, 300_000, true);
      if (data === null) return new Response(null, { status: 404 });
      if (typeof data.cik !== 'string' || secCik(data.cik) !== cik || typeof data.name !== 'string' ||
          !data.name || typeof data.sic !== 'string' || !/^(\d{4})?$/.test(data.sic) ||
          !Array.isArray(data.filings?.files)) throw new Error('invalid_edgar_issuer');
      const recent = collectFilings(data.filings.recent, cik, []).sort(compareFiling);
      let latest = recent.filter(({ form }) => !forms.length || forms.includes(form.toUpperCase())).slice(0, limit);
      const archivePattern = new RegExp('^CIK' + cik + '-submissions-[0-9]+\\.json$');
      const archives = data.filings.files;
      if (archives.some((file) => !file || !archivePattern.test(file.name) || !datePattern.test(file.filingTo))) {
        throw new Error('invalid_edgar_archive');
      }
      const ordered = [...archives].sort((a, b) => b.filingTo.localeCompare(a.filingTo));
      const cachedArchives = ordered.slice(0, maxArchiveFiles).map((file) => this.cache.get(submissions + file.name))
        .map((entry) => entry?.until > Date.now() ? entry : undefined);
      let olderFilingsNotScanned = false;
      for (const [index, file] of ordered.entries()) {
        if (latest.length === limit && file.filingTo < latest.at(-1).filed_date) break;
        if (index === maxArchiveFiles) {
          olderFilingsNotScanned = true;
          break;
        }
        const archive = cachedArchives[index] ?? await this.fetchJson(submissions + file.name, 86_400_000);
        const candidates = new Map(collectFilings(archive.data, cik, forms).concat(latest).map((row) => [row.accession, row]));
        latest = [...candidates.values()].sort(compareFiling).slice(0, limit);
      }
      return Response.json({ cik, name: data.name, sic: data.sic || null, forms,
        ...(typeof data.website === 'string' && data.website.trim() && { website: data.website.trim() }),
        filings: latest.map(({ accepted, ...filing }) => filing),
        older_filings_not_scanned: olderFilingsNotScanned,
        source_date: recent[0]?.filed_date ?? retrievedAt.slice(0, 10), source_retrieved_at: retrievedAt,
        snapshot_date: new Date().toISOString().slice(0, 10), data_source: dataSource, data_license: dataLicense,
        source_url: sourceUrl, amount_usd: latest.length ? secFilingsPrice : '0.000',
      });
    } catch {
      const blockedFor = Math.ceil(((this.storage.kv.get('blocked-until') ?? 0) - Date.now()) / 1000);
      return unavailable(blockedFor > 0 ? blockedFor : retryAfter);
    }
  }

  async companyByName(name) {
    if (!name || name.length > 200) return new Response(null, { status: 400 });
    const { data } = await this.fetchJson(tickerIndex, 86_400_000);
    const rows = Object.values(data);
    if (!rows.length || rows.some((row) => typeof row?.title !== 'string' ||
        !Number.isSafeInteger(row.cik_str) || row.cik_str <= 0 || row.cik_str > 9_999_999_999)) {
      throw new Error('invalid_edgar_index');
    }
    const matches = new Set(rows.filter((row) => registryNameKey(row.title) === name).map((row) => row.cik_str));
    if (matches.size !== 1) return Response.json({ status: matches.size ? 'ambiguous' : 'not_found' });
    const id = secCik(String([...matches][0]));
    const source_url = submissions + 'CIK' + id + '.json';
    const { data: issuer, retrievedAt } = await this.fetchJson(source_url, 300_000, true);
    if (!issuer) return Response.json({ status: 'not_found' });
    if (Number(issuer.cik) !== Number(id) || typeof issuer.name !== 'string' || registryNameKey(issuer.name) !== name) {
      throw new Error('invalid_edgar_issuer');
    }
    return Response.json({ status: 'matched', company: { id, name: issuer.name, registry: dataSource,
      source_url, data_license: dataLicense, source_retrieved_at: retrievedAt,
      website: issuer.website || issuer.investorWebsite || null } });
  }
}

export function registryNameKey(name) {
  return name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    .replace(/\s+(?:inc(?:orporated)?|corp(?:oration)?|ltd|limited|plc|llc)$/, '');
}
