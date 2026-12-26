import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkX402Parity } from '../scripts/predeploy-x402-parity.mjs';

const route = 'buyer-map';
const encode = (payload) => Buffer.from(JSON.stringify(payload)).toString('base64');
const v2 = { x402Version: 2 };
const header = (payload) => ({ 'Payment-Required': encode(payload) });

test('deploy parity accepts HTTP 402 with v2 in both header and JSON body', async () => {
  const response = Response.json({ ...v2, x402_v1: { x402Version: 1 } }, { status: 402, headers: header(v2) });
  await checkX402Parity(response, route);
});

test('deploy parity rejects version disagreement and two matching non-v2 versions', async () => {
  for (const [headerVersion, bodyVersion] of [[2, 1], [1, 2], [1, 1], [2, '2'], [2, undefined], [undefined, 2]]) {
    const response = Response.json({ x402Version: bodyVersion }, { status: 402, headers: header({ x402Version: headerVersion }) });
    await assert.rejects(checkX402Parity(response, route),
      { message: `buyer-map: expected x402Version 2 in header and body (got ${JSON.stringify(headerVersion)} and ${JSON.stringify(bodyVersion)}).` });
  }
});

test('deploy parity rejects missing or malformed challenge data', async () => {
  await assert.rejects(checkX402Parity(Response.json(v2, { status: 402 }), route),
    /buyer-map: missing PAYMENT-REQUIRED header/);
  await assert.rejects(checkX402Parity(Response.json(v2, { status: 402, headers: { 'Payment-Required': 'not base64!' } }), route),
    /buyer-map: PAYMENT-REQUIRED is not base64-encoded JSON/);
  for (const body of [null, 'not JSON']) {
    await assert.rejects(checkX402Parity(new Response(body, { status: 402, headers: header(v2) }), route),
      /buyer-map: missing or unreadable JSON 402 body/);
  }
  await assert.rejects(checkX402Parity(Response.json(v2, { status: 200, headers: header(v2) }), route),
    /buyer-map: expected HTTP 402, got 200/);
});
