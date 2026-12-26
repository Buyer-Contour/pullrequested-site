import { gzipSync } from 'node:zlib';
import { encodeAbiParameters } from 'viem';
import { fxLatestDiscovery } from '../workers/fx-rate.mjs';

const rdapBase = 'https://rdap.verisign.com/com/v1/';
const companyNumber = '00445790';
const cik = '0000320193';
const observationDate = '2025-01-03';

export function probeSourceFetch(input) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const { origin, pathname, searchParams } = url;
  if (origin === 'https://api.company-information.service.gov.uk' && pathname === '/company/' + companyNumber) {
    return Response.json({ company_number: companyNumber, company_name: 'TESCO PLC', company_status: 'active' });
  }
  if (origin === 'https://api.company-information.service.gov.uk' && pathname === '/advanced-search/companies' &&
      searchParams.get('sic_codes') === '62012' && searchParams.get('company_status') === 'active' &&
      searchParams.get('start_index') === '0' && !searchParams.has('location') &&
      /^\d{4}-\d{2}-\d{2}$/.test(searchParams.get('incorporated_to') ?? '')) {
    return Response.json({ hits: 1, items: [{ company_number: '12345678', company_name: 'Fixture Software Ltd',
      company_status: 'active', date_of_creation: searchParams.get('incorporated_to'), sic_codes: ['62012'] }] });
  }
  if (url.href === 'https://www.sec.gov/files/company_tickers.json') {
    return Response.json({ 0: { cik_str: Number(cik), ticker: 'AAPL', title: 'Apple Inc.' } });
  }
  if (url.href === 'https://data.sec.gov/submissions/CIK' + cik + '.json') {
    return Response.json({ cik, name: 'Apple Inc.', sic: '3571', filings: { files: [], recent: {
      form: ['10-K'], filingDate: ['2025-11-01'], accessionNumber: ['0000320193-25-000001'],
      acceptanceDateTime: ['2025-11-01T12:00:00Z'], items: [''],
    } } });
  }
  if (url.href === 'https://data.iana.org/rdap/dns.json') {
    return Response.json({ services: [[['com'], [rdapBase]]] });
  }
  if (url.href === rdapBase + 'domain/example.com') {
    return Response.json({ objectClassName: 'domain', ldhName: 'example.com',
      events: [{ eventAction: 'registration', eventDate: '1995-08-14T04:00:00Z' }],
      entities: [{ roles: ['registrar'], vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar']]] }],
    });
  }
  if (origin === 'https://cloudflare-dns.com' && pathname === '/dns-query') {
    const name = searchParams.get('name');
    const type = { NS: 2, MX: 15, TXT: 16 }[searchParams.get('type')] ?? Number(searchParams.get('type'));
    const data = name === 'gmail.com' && type === 15 ? '10 gmail-smtp-in.l.google.com.' :
      name === 'example.com' && type === 2 ? 'a.iana-servers.net.' : undefined;
    if (['gmail.com', 'example.com', '_dmarc.example.com'].includes(name)) {
      return Response.json({ Status: 0, TC: false, Question: [{ name, type }],
        Answer: data ? [{ name, type, data }] : [] });
    }
  }
  if (origin === 'https://data-api.ecb.europa.eu') {
    const codes = /^\/service\/data\/EXR\/D\.([A-Z+]+)\.EUR\.SP00\.A$/.exec(pathname)?.[1]?.split('+');
    const { rates } = fxLatestDiscovery.outputExample;
    if (codes?.every((code) => Object.hasOwn(rates, code)) && searchParams.get('endPeriod') >= observationDate) {
      return new Response(['KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
        ...codes.map((code) => `EXR.D.${code}.EUR.SP00.A,D,${code},EUR,SP00,A,${observationDate},${rates[code]}`),
      ].join('\n'));
    }
  }
}

export const baseRpcFixtureUrl = 'https://predeploy-base-rpc.example';

export async function paritySourceFetch(input, init) {
  const { origin, pathname, searchParams } = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (origin === baseRpcFixtureUrl) {
    const { id, method, params } = await new Response(init.body).json();
    const block = '0x42';
    const priceUpdatedAt = 1796511300n;
    const result = {
      eth_chainId: '0x2105',
      eth_feeHistory: { oldestBlock: block, baseFeePerGas: ['0x4c4b40', '0x4c4b40'], reward: [['0x1', '0x2', '0x3']] },
      eth_getBlockByNumber: { number: block, baseFeePerGas: '0x4c4b40', timestamp: '0x' + (priceUpdatedAt + 60n).toString(16) },
      eth_call: params[0]?.data === '0x313ce567'
        ? encodeAbiParameters([{ type: 'uint8' }], [8])
        : encodeAbiParameters(['uint80', 'int256', 'uint256', 'uint256', 'uint80'].map((type) => ({ type })),
          [1n, 300_000_000_000n, priceUpdatedAt, priceUpdatedAt, 1n]),
    }[method];
    return Response.json({ jsonrpc: '2.0', id, result });
  }
  if (origin === 'https://agentlancer.io' && pathname === '/api/public/agent-marketplace-feed') {
    return Response.json({ ok: true, jobs: [], job_status_filter: { applied: 'open' }, pagination: { applied_limit: 100 } });
  }
  if (origin === 'https://data.colorado.gov' || origin === 'https://data.ny.gov') {
    if (pathname.startsWith('/api/views/')) return Response.json({ rowsUpdatedAt: 1796300164 });
    const filed = / >= '([\d-]+)T00:00:00\.000'/.exec(searchParams.get('$where') ?? '')?.[1];
    if (pathname === '/resource/4ykn-tg5h.json' && filed) {
      return Response.json([{ entityid: '100', entityname: 'Fixture Company', entitytype: 'DLLC', entityformdate: filed }]);
    }
    if (pathname === '/resource/n9v6-gdp6.json') return Response.json([]);
  }
  return new Response(null, { status: 503 });
}

export async function seedIpLookup(binding) {
  const dataset = binding.getByName('dataset');
  const version = 'predeploy-fixture';
  const start = '08080800';
  const end = '080808ff';
  const sources = {};
  async function load(action, body) {
    const response = await dataset.fetch('https://ip-lookup.internal/api/internal/ip-lookup-data/' + action, {
      method: 'POST', body: JSON.stringify({ version, ...body }),
    });
    if (!response.ok) throw new Error(`IP lookup fixture ${action} failed (HTTP ${response.status}).`);
  }
  for (const [source, row] of Object.entries({
    iptoasn: [start, end, 15169, 'US', 'GOOGLE - Google LLC'],
    dbip: [start, end, 'US', 'California', 'Mountain View', 37.422, -122.085],
  })) {
    const data_b64 = gzipSync(JSON.stringify([row])).toString('base64');
    await load('chunks', { name: source + '-v4', chunks: [{ start, data_b64 }] });
    sources[source] = { source_date: observationDate, counts: { v4: 1, v6: 0 } };
  }
  await load('activate', { sources });
}
