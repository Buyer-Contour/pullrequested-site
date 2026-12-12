import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { discoverOriginSchema } from '@agentcash/discovery';

const origin = 'https://phantompipe.com';
const methods = new Set(['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']);

test('marketplace discovery reads every paid OpenAPI operation offline', async (t) => {
  const spec = await readFile(new URL('../public/openapi.json', import.meta.url), 'utf8');
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), origin + '/openapi.json');
    assert.equal(options.method, 'GET');
    return new Response(spec, { headers: { 'Content-Type': 'application/json' } });
  });

  const discovery = await discoverOriginSchema({ target: origin, guidance: 'none' });
  assert.equal(discovery.found, true,
    `Marketplace discovery could not read public/openapi.json: ${discovery.message ?? discovery.cause}`);

  const paid = new Set(discovery.endpoints
    .filter(({ authMode }) => authMode === 'paid' || authMode === 'apiKey+paid')
    .map(({ method, path }) => `${method} ${path}`));
  const missing = Object.entries(JSON.parse(spec).paths)
    .flatMap(([path, operations]) => Object.entries(operations)
      .filter(([method, operation]) => methods.has(method) && operation['x-payment-info'])
      .map(([method]) => `${method.toUpperCase()} ${path}`))
    .filter((operation) => !paid.has(operation));
  assert.deepEqual(missing, [], 'Paid operations missing from marketplace discovery');
});
