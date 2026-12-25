import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Challenge } from 'mppx';
import { bareUrl, checkCdpDiscovery, checkDescriptors, checkMppChallenge, checkMppScan, checkX402Requirements, checkX402scan,
  probeBarePath, runX402Checks } from '../lib/x402-probe.mjs';

const target = 'https://api.example.com/paid';
const wallet = '0xD95C1942dce3c8622AcdB0436B4BC9e93B3E0765';
const terms = { scheme: 'exact', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', payTo: wallet, maxTimeoutSeconds: 300,
  extra: { name: 'USD Coin', version: '2' } };
const v1 = { x402Version: 1, accepts: [{ ...terms, network: 'base', maxAmountRequired: '1000', resource: target, description: 'API lookup' }] };
const v2 = { x402Version: 2, resource: { url: target }, accepts: [{ ...terms, network: 'eip155:8453', amount: '1000' }] };
const encoded = (offer) => Buffer.from(JSON.stringify(offer)).toString('base64');
const charge = (expires) => Challenge.serialize(Challenge.from({
  id: 'test-id', realm: 'api.example.com', method: 'tempo', intent: 'charge',
  request: { amount: '1000' }, expires,
}));

test('shared probe performs a single credential-free bare GET and returns seven actionable checks', async () => {
  let probes = 0;
  const output = await runX402Checks(target + '?anything=1#ignored', {
    now: Date.parse('2030-01-01'),
    fetcher: async (url, options) => {
      assert.equal(options.redirect, 'manual');
      assert.ok(options.signal instanceof AbortSignal);
      if (url === target) {
        probes++;
        assert.equal(options.method, 'GET');
        assert.deepEqual(options.headers, { Accept: 'application/json' });
        return Response.json(v1, { status: 402, headers: {
          'Payment-Required': encoded(v2), 'WWW-Authenticate': charge('2030-01-02T00:00:00Z'),
        } });
      }
      if (url.endsWith('/.well-known/x402')) return Response.json({ resources: [target] });
      if (url.endsWith('/llms.txt')) return new Response(null, { status: 404 });
      const merchant = new URL(url);
      assert.equal(merchant.origin + merchant.pathname, 'https://api.cdp.coinbase.com/platform/v2/x402/discovery/merchant');
      assert.equal(merchant.searchParams.get('payTo'), wallet.toLowerCase());
      return Response.json({ resources: [{ resource: target + '?sample=true' }] });
    },
  });
  assert.equal(probes, 1);
  assert.equal(output.url, target);
  assert.deepEqual(output.requirements.offers.map(({ version, amount }) => ({ version, amount })), [
    { version: 2, amount: '1000' }, { version: 1, amount: '1000' },
  ]);
  assert.deepEqual(output.requirements.issues, []);
  assert.deepEqual(output.checks.map(({ id, pass }) => [id, pass]), [
    ['bare_path_402', true], ['x402_requirements', true], ['mpp_challenge', true], ['discovery_descriptor', true],
    ['cdp_discovery', true], ['x402scan', null], ['mppscan', null],
  ]);
  for (const check of output.checks) {
    assert.deepEqual(Object.keys(check).sort(), ['detail', 'fix', 'id', 'pass']);
    assert.equal(check.pass === true ? check.fix : typeof check.fix, check.pass === true ? null : 'string');
  }
});

test('URL input rejects IP forms, private names, credentials, insecure schemes and non-default ports without fetching', async () => {
  for (const url of ['https://127.0.0.1/paid', 'https://2130706433/paid', 'https://[::1]/paid', 'https://localhost/paid',
    'https://a.local/paid', 'https://service.internal/paid', 'https://user:pass@api.example.com/paid',
    'https://api.example.com:8443/paid', 'http://api.example.com/paid', '//api.example.com/paid']) {
    assert.equal(bareUrl(url), null, url);
    assert.match((await runX402Checks(url, { fetcher: () => assert.fail('Unexpected fetch for ' + url) })).error, /public HTTPS/);
  }
});

test('redirects are reported without following them or searching Coinbase in the short probe', async () => {
  let calls = 0;
  const output = await runX402Checks(target, { extended: false, fetcher: async (url, init) => {
    calls++;
    assert.equal(url, target);
    assert.equal(init.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'http://localhost/' } });
  } });
  assert.equal(calls, 1);
  assert.equal(output.bare_path.http_status, 302);
  assert.deepEqual(output.checks.map(({ pass }) => pass), [false, null, null]);
});

test('malformed v2 header reports a problem without hiding a valid v1 fallback; invalid offer fields are listed', async () => {
  const fallback = await probeBarePath(target, { fetcher: () => Response.json(v1, { status: 402, headers: { 'Payment-Required': 'bad!!' } }) });
  assert.equal(fallback.requirements.status, 'valid');
  assert.equal(fallback.requirements.offers[0].version, 1);
  assert.match(fallback.requirements.issues[0], /base64/);
  const broken = await probeBarePath(target, { fetcher: () => new Response(null, { status: 402, headers: {
    'Payment-Required': encoded({ ...v2, accepts: [{ ...v2.accepts[0], amount: 12, payTo: 'invalid', maxTimeoutSeconds: 0 }] }),
  } }) });
  assert.equal(broken.requirements.status, 'invalid');
  assert.match(broken.requirements.issues[0], /amount \(expected an integer string\), maxTimeoutSeconds, payTo/);
});

test('a matching v2 body does not duplicate the header offer or hide optional legacy requirements', async () => {
  const probeWith = (body, headers) => probeBarePath(target, {
    fetcher: () => Response.json(body, { status: 402, headers }),
  });
  const headers = { 'Payment-Required': encoded(v2) };
  const modern = await probeWith(v2, headers);
  assert.deepEqual(modern.requirements.offers.map(({ version }) => version), [2]);
  assert.deepEqual(modern.requirements.issues, []);
  const both = await probeWith({ ...v2, x402_v1: v1 }, headers);
  assert.deepEqual(both.requirements.offers.map(({ version }) => version), [2, 1]);
  assert.deepEqual(both.requirements.issues, []);
  const legacyMalformed = await probeWith({ ...v2, x402_v1: null }, headers);
  assert.deepEqual(legacyMalformed.requirements.offers.map(({ version }) => version), [2]);
  assert.deepEqual(legacyMalformed.requirements.issues, ['x402 v1: x402Version must be 1.']);
  const headerMissing = await probeWith(v2);
  assert.equal(headerMissing.requirements.status, 'invalid');
  assert.deepEqual(headerMissing.requirements.issues, ['x402 v2: missing PAYMENT-REQUIRED header.']);
});

test('exact EVM EIP-3009 requires both signing domain fields, while Permit2 does not', async () => {
  const legacy = await probeBarePath(target, { fetcher: () => Response.json({
    ...v1, accepts: [{ ...v1.accepts[0], extra: undefined }],
  }, { status: 402 }) });
  const check = checkX402Requirements(legacy);
  assert.equal(check.pass, false);
  assert.match(check.detail, /extra\.name.*extra\.version/);
  assert.match(check.fix, /Set extra\.name and extra\.version/);
  const probeWith = (extra) => probeBarePath(target, { fetcher: () => new Response(null, { status: 402, headers: {
    'Payment-Required': encoded({ ...v2, accepts: [{ ...v2.accepts[0], extra }] }),
  } }) });
  for (const [extra, field] of [
    [{ assetTransferMethod: 'eip3009', name: 'USD Coin' }, 'extra.version'],
    [{ version: '2' }, 'extra.name'],
  ]) {
    const result = checkX402Requirements(await probeWith(extra));
    assert.equal(result.pass, false);
    assert.ok(result.detail.includes(field));
  }
  assert.equal(checkX402Requirements(await probeWith({ assetTransferMethod: 'permit2' })).pass, true);
});

test('Coinbase pages by offset, matches exact paths and distinguishes absence from an incomplete lookup', async () => {
  const probe = await probeBarePath(target, { fetcher: () => Response.json(v1, { status: 402 }) });
  const offsets = [];
  const found = await checkCdpDiscovery(probe, { fetcher: (url) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    offsets.push(offset);
    return Response.json({
      resources: [{ resource: offset ? target : target + '/other' }],
      pagination: { offset, total: 2 },
    });
  } });
  assert.deepEqual(offsets, [0, 1]);
  assert.equal(found.pass, true);
  const notFound = await checkCdpDiscovery(probe, { fetcher: () => Response.json({
    resources: [{ resource: 'https://different.example.com/paid' }], pagination: { offset: 0, total: 1 },
  }) });
  assert.equal(notFound.pass, false);
  assert.match(notFound.fix, /CDP facilitator/);
  const incomplete = await checkCdpDiscovery(probe, { fetcher: () => new Response(null, { status: 429 }) });
  assert.equal(incomplete.pass, null);
  assert.match(incomplete.detail, /incomplete/);
});

test('MPP rejects expired or malformed challenges; descriptor and gated directory results do not speculate', async () => {
  const bare_path = { status: 'payment_required' };
  assert.equal(checkMppChallenge({ bare_path, authenticate: charge('2030-01-01T00:00:00Z') }, { now: Date.parse('2030-01-02') }).pass, false);
  assert.equal(checkMppChallenge({ bare_path, authenticate: 'Payment id="oops"' }).pass, false);
  assert.equal((await checkDescriptors(target, { fetcher: (url) => url.endsWith('/llms.txt')
    ? new Response('# API guide\n\n- [Paid API](' + target + ')') : new Response(null, { status: 404 }) })).pass, true);
  assert.equal((await checkDescriptors(target, { fetcher: () => new Response('<html>Not found</html>') })).pass, false);
  assert.equal((await checkDescriptors(target, { fetcher: () => new Response(null, { status: 503 }) })).pass, null);
  assert.match(checkX402scan().detail, /Unknown.*requires.*payment/i);
  assert.match(checkMppScan().detail, /Unknown.*require.*wallet/i);
});
