import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { basePayTo } from './pay-per-call-x402.mjs';

export const packageCheckPath = '/api/mpp/package-check';
export const packageCheckDocs = 'https://phantompipe.com/docs/#package-check';
export const packageCheckPrice = '0.0015';
const dataSource = 'OSV.dev and the npm or PyPI package registry';
const osvQuery = 'https://api.osv.dev/v1/query';
const nvdOnly = 'https://storage.googleapis.com/cve-osv-conversion/nvd-osv/';
const ccBy = 'CC BY 4.0';
const ccByUrl = 'https://creativecommons.org/licenses/by/4.0/';
const attribution = (name, url, license, license_url) => ({ name, url, license, license_url });
const sources = [
  [/^GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/, attribution('GitHub Advisory Database', 'https://github.com/advisories', ccBy, ccByUrl)],
  [/^PYSEC-[0-9]{4}-[0-9]+$/, attribution('PyPA Advisory Database', 'https://github.com/pypa/advisory-database', ccBy, ccByUrl)],
  [/^GO-[0-9]{4}-[0-9]+$/, attribution('Go Vulnerability Database', 'https://vuln.go.dev/', ccBy, ccByUrl)],
  [/^RUSTSEC-[0-9]{4}-[0-9]+$/, attribution('RustSec Advisory Database', 'https://rustsec.org/', 'CC0 1.0', 'https://creativecommons.org/publicdomain/zero/1.0/')],
  [/^CVE-[0-9]{4}-[0-9]{4,}$/, attribution('NIST National Vulnerability Database (NVD)', 'https://nvd.nist.gov/', 'US public domain', 'https://www.nist.gov/open/license')],
];
const nvdSource = sources.at(-1)[1];
const conversionSource = attribution('OSV.dev CVE conversion', 'https://github.com/google/osv.dev/blob/master/vulnfeeds/DATA_LICENSE.md', ccBy, ccByUrl);
const caseFold = (word) => word.replace(/[a-z]/g, (c) => '[' + c + c.toUpperCase() + ']');
const alternatives = (words) => '(?:' + words.split('|').map(caseFold).join('|') + ')';
const number = '(?:0|[1-9][0-9]*)';
const prerelease = '(?:' + number + '|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)';
const ecosystems = {
  npm: { osv: 'npm', url: 'https://registry.npmjs.org/', latest: '/latest', suffix: '',
    name: /^(?:@[A-Za-z0-9][A-Za-z0-9._-]*\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/,
    version: new RegExp('^[vV]?' + [number, number, number].join('\\.') +
      '(?:-' + prerelease + '(?:\\.' + prerelease + ')*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$') },
  pypi: { osv: 'PyPI', url: 'https://pypi.org/pypi/', latest: '/json', suffix: '/json',
    name: /^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/,
    version: new RegExp('^[vV]?(?:[0-9]+!)?[0-9]+(?:\\.[0-9]+)*' +
      '(?:[-_.]?' + alternatives('a|b|c|rc|alpha|beta|pre|preview') + '[-_.]?[0-9]*)?' +
      '(?:-[0-9]+|[-_.]?' + alternatives('post|rev|r') + '[-_.]?[0-9]*)?' +
      '(?:[-_.]?' + caseFold('dev') + '[-_.]?[0-9]*)?(?:\\+[A-Za-z0-9]+(?:[-_.][A-Za-z0-9]+)*)?$') },
};
const params = {
  ecosystem: { type: 'string', pattern: '^' + alternatives('npm|pypi') + '$', not: { pattern: '\\s' }, description: 'npm or PyPI.' },
  name: { type: 'string', maxLength: 214, description: 'Registry package name, including @scope/ for scoped npm packages.' },
  version: { type: 'string', maxLength: 128, description: 'Exact published package version, not a range or dist-tag.' },
};
const querySchema = {
  type: 'object', required: Object.keys(params), additionalProperties: false, properties: params,
  oneOf: Object.entries(ecosystems).map(([key, { name, version }]) => ({ properties: {
    ecosystem: { pattern: '^' + caseFold(key) + '$' },
    name: key === 'npm' ? { pattern: '^\\s*' + name.source.slice(1, -1) + '\\s*$' } :
      { pattern: name.source, not: { pattern: '\\s' } },
    version: { pattern: version.source, not: { pattern: '\\s' } },
  } })),
};
const strings = { type: 'array', items: { type: 'string' } };
const dateTime = { type: 'string', format: 'date-time' };
const uri = { type: 'string', format: 'uri' };
const record = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
const properties = {
  ecosystem: { type: 'string', enum: ['npm', 'pypi'] }, name: params.name, version: params.version,
  latest_version: { type: 'string' }, deprecated: { type: 'boolean' }, vulnerable: { type: 'boolean' },
  advisories: { type: 'array', items: record({
    id: { type: 'string' }, aliases: strings, severity: { type: ['string', 'null'], description: 'Source severity label or CVSS vector, if supplied.' },
    summary: { type: ['string', 'null'] }, fixed_in: { ...strings, description: 'Published fixed versions for this package; may include fixes on other branches.' },
  }) },
  attribution: { type: 'array', items: record({ name: { type: 'string' }, url: uri, license: { type: 'string' }, license_url: uri }) },
  source_date: dateTime, source_retrieved_at: dateTime, snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: dataSource }, amount_usd: { const: packageCheckPrice },
};
export const packageCheckDiscovery = {
  queryParams: { ecosystem: 'npm', name: 'lodash', version: '4.17.20' }, querySchema,
  outputSchema: { ...record(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    ecosystem: 'npm', name: 'lodash', version: '4.17.20', latest_version: '4.17.21', deprecated: false, vulnerable: true,
    advisories: [{ id: 'GHSA-35jh-r3h4-6jhm', aliases: ['CVE-2021-23337'], severity: 'HIGH',
      summary: 'Command Injection in lodash', fixed_in: ['4.17.21'] }],
    attribution: [sources[0][1]], source_date: '2026-12-06T12:00:00.000Z',
    source_retrieved_at: '2026-12-06T12:00:00.000Z', snapshot_date: '2026-12-06',
    data_source: dataSource, amount_usd: packageCheckPrice,
  },
};

function normalizeName(ecosystem, name) {
  return ecosystem === 'pypi' ? name.toLowerCase().replace(/[-_.]+/g, '-') : name.trim();
}

function validVersion(ecosystem, version) {
  return typeof version === 'string' && version.length <= params.version.maxLength &&
    !/\s/.test(version) && ecosystems[ecosystem].version.test(version);
}

export function parsePackageCheck(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.entries(input).some(([key, value]) => !Object.hasOwn(params, key) || typeof value !== 'string')) {
    throw new Error('invalid_query');
  }
  if (!Object.keys(input).length) return null;
  const ecosystem = input.ecosystem?.toLowerCase();
  if (!Object.hasOwn(ecosystems, ecosystem)) throw new Error('invalid_ecosystem');
  const name = ecosystem === 'npm' ? input.name?.trim() : input.name;
  if (!name || input.name.length > params.name.maxLength || /\s/.test(name) || !ecosystems[ecosystem].name.test(name)) {
    throw new Error('invalid_name');
  }
  if (!validVersion(ecosystem, input.version)) throw new Error('invalid_version');
  return { ecosystem, name: normalizeName(ecosystem, name),
    version: (ecosystem === 'pypi' ? input.version.toLowerCase() : input.version).replace(/^v/i, '') };
}

async function readQuery(request) {
  const query = new URL(request.url).searchParams;
  if (query.size !== new Set(query.keys()).size || (query.size && request.body)) throw new Error('invalid_query');
  if (!request.body) return parsePackageCheck(Object.fromEntries(query));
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
    const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
    body = content.trim() ? JSON.parse(content) : {};
  } catch {
    throw new Error('invalid_body');
  } finally {
    reader.releaseLock();
  }
  return parsePackageCheck(body);
}

async function readJson(url, signal, body, missingAllowed = false) {
  const response = await fetch(url, { redirect: 'manual', signal,
    headers: { Accept: 'application/json', ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { method: 'POST', body: JSON.stringify(body) }) });
  if (response.status === 404 && missingAllowed) return null;
  if (!response.ok) throw new Error();
  const data = await response.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
  return data;
}

async function readRegistry({ ecosystem, name, version }, signal) {
  const registry = ecosystems[ecosystem];
  const url = registry.url + encodeURIComponent(name);
  const [latestData, releaseData] = await Promise.all([
    readJson(url + registry.latest, signal, undefined, true),
    readJson(url + '/' + encodeURIComponent(version) + registry.suffix, signal, undefined, true),
  ]);
  if (!latestData || !releaseData) return null;
  const [latest, release] = ecosystem === 'pypi' ? [latestData.info, releaseData.info] : [latestData, releaseData];
  for (const metadata of [latest, release]) {
    if (typeof metadata?.name !== 'string' || normalizeName(ecosystem, metadata.name) !== name ||
        !validVersion(ecosystem, metadata.version)) throw new Error();
  }
  if (ecosystem === 'npm' && release.version !== version) throw new Error();
  const deprecated = ecosystem === 'npm' ? Boolean(release.deprecated) :
    release.yanked === true || latest.classifiers?.includes('Development Status :: 7 - Inactive') === true;
  return { version: release.version, latest_version: latest.version, deprecated };
}

function affectedPackage(advisory, { ecosystem, name }) {
  return (advisory.affected ?? []).filter(({ package: pkg }) => pkg?.ecosystem === ecosystems[ecosystem].osv &&
    typeof pkg.name === 'string' && normalizeName(ecosystem, pkg.name) === name);
}

function packageFixes(affected) {
  return [...new Set(affected.flatMap(({ ranges }) => (ranges ?? [])
    .filter(({ type }) => type === 'SEMVER' || type === 'ECOSYSTEM')
    .flatMap(({ events }) => (events ?? []).map(({ fixed }) => fixed).filter((fixed) => typeof fixed === 'string' && fixed))))].sort();
}

function packageCoverage(affected) {
  return affected.map(({ versions = [], ranges = [] }) => JSON.stringify([
    [...versions].sort(),
    ranges.map(({ type, repo, events }) => JSON.stringify([type, repo, events?.map((event) =>
      Object.entries(event).sort())])).sort(),
  ])).sort().join('\n');
}

function summarize({ id, aliases, severity, summary, database_specific }, affected) {
  const label = database_specific?.severity;
  return {
    id, aliases: [...new Set((aliases ?? []).filter((alias) => typeof alias === 'string' && sources.some(([pattern]) => pattern.test(alias))))].sort(),
    severity: typeof label === 'string' && label ? label : severity?.find(({ score }) => typeof score === 'string' && score)?.score ?? null,
    summary: typeof summary === 'string' && summary ? summary : null, fixed_in: packageFixes(affected),
  };
}

async function readAdvisories(query, signal) {
  const payload = { package: { ecosystem: ecosystems[query.ecosystem].osv, name: query.name }, version: query.version };
  const advisories = new Map();
  const credits = new Set();
  let pageToken;
  let nvdReads = 0;
  for (let page = 0; page < 10; page++) {
    const { vulns = [], next_page_token } = await readJson(osvQuery, signal, { ...payload, ...(pageToken && { page_token: pageToken }) });
    if (!Array.isArray(vulns)) throw new Error();
    for (const match of vulns) {
      if (typeof match?.id !== 'string') throw new Error();
      const source = sources.find(([pattern]) => pattern.test(match.id))?.[1];
      if (!source || match.withdrawn || advisories.has(match.id)) continue;
      let advisory = match;
      let affected = affectedPackage(advisory, query);
      if (!affected.length) continue;
      if (source === nvdSource) {
        // OSV's CVE query can mix NVD and CVEListV5. Use only the separate NVD conversion
        // and require its package entries to match the entries matched by the OSV query.
        if (++nvdReads > 20) throw new Error();
        advisory = await readJson(nvdOnly + match.id + '.json', signal, undefined, true);
        if (!advisory) continue;
        if (advisory.id !== match.id) throw new Error();
        if (advisory.withdrawn) continue;
        const nvdAffected = affectedPackage(advisory, query);
        if (packageCoverage(affected) !== packageCoverage(nvdAffected)) continue;
        affected = nvdAffected;
        credits.add(conversionSource);
      }
      credits.add(source);
      advisories.set(advisory.id, summarize(advisory, affected));
    }
    if (next_page_token === undefined || next_page_token === '') {
      return { advisories: [...advisories.values()].sort((a, b) => a.id.localeCompare(b.id)), attribution: [...credits] };
    }
    if (typeof next_page_token !== 'string' || next_page_token === pageToken) throw new Error();
    pageToken = next_page_token;
  }
  throw new Error();
}

const fail = (error, status, headers) => failure(error, status, null, headers, dataSource);
const terms = { amount: packageCheckPrice, description: 'Package vulnerability check',
  docsUrl: packageCheckDocs, source: dataSource, discovery: packageCheckDiscovery };

export async function handlePackageCheck(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let query;
  try { query = await readQuery(request); }
  catch (error) { return fail(error.message, 400); }
  const paymentEnv = { ...env, MPP_PAY_TO: basePayTo };
  if (query === null) {
    return chargeForResult(request, paymentEnv, { ...terms, scope: packageCheckPath + ':discovery',
      discoveryOnly: { error: 'package_required', hint: 'Discovery only. Supply ecosystem, name and version without credentials for a payable challenge.' } });
  }
  let result;
  try {
    const signal = AbortSignal.timeout(8000);
    const registry = await readRegistry(query, signal);
    if (!registry) return fail('package_or_version_not_found', 404);
    query = { ...query, version: registry.version };
    const { advisories, attribution } = await readAdvisories(query, signal);
    const observed = new Date().toISOString();
    result = { ...query, ...registry, vulnerable: advisories.length > 0, advisories, attribution,
      source_date: observed, source_retrieved_at: observed, snapshot_date: observed.slice(0, 10),
      data_source: dataSource, amount_usd: packageCheckPrice };
  } catch {
    return fail({ message: 'source_unavailable', details: { charged: false, retry_after_seconds: 30 } },
      503, { 'Retry-After': '30' });
  }
  return chargeForResult(request, paymentEnv, { ...terms, scope: packageCheckPath + ':' + JSON.stringify(query), result, free: false });
}
