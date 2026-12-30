import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createTestHarness, experimental_readRawConfig } from 'wrangler';
import offer from '../public/offer.json' with { type: 'json' };
import { listAuditPath } from '../workers/list-audit.mjs';
import { listingOrderPath } from '../workers/listing-order.mjs';
import { runBoundRouteHealth } from '../workers/route-health.mjs';
import { predeployFetch } from './predeploy-fetch.mjs';
import { baseRpcFixtureUrl, paritySourceFetch, seedIpLookup } from './predeploy-fixtures.mjs';
import { checkX402Parity } from './predeploy-x402-parity.mjs';

const args = process.argv.slice(2);
const parity = args.length === 1 && args[0] === '--x402-parity';
const routes = parity ? [
  ...offer.pay_per_call,
  { id: 'list-audit', method: 'GET', url: new URL(listAuditPath, offer.url).href },
  { id: 'listing-order', method: 'GET', url: new URL(listingOrderPath + '?order=00000000-0000-4000-8000-000000000001', offer.url).href },
] : args.map((id) => offer.pay_per_call.find((route) => route.id === id));
if (!routes.length || routes.some((route) => !route)) {
  throw new Error('Supply one or more paid route IDs from offer.json.');
}
const root = fileURLToPath(new URL('../', import.meta.url));
function readConfig(file) {
  const { rawConfig: { build, ...config } } = experimental_readRawConfig({ config: join(root, file) });
  return { ...config, main: join(root, config.main), ...(config.assets && {
    assets: { ...config.assets, directory: join(root, config.assets.directory) },
  }) };
}
const { ai, ...site } = readConfig('wrangler.site.toml');
site.vars = { ...site.vars,
  MPP_SECRET_KEY: 'test-only-unpaid-preview-challenge-key',
  BASE_SETTLER_PRIVATE_KEY: 'unused-test-only-probe',
  COMPANIES_HOUSE_API_KEY: 'test-only-companies-house-key',
  ...(parity && { BASE_RPC_URL: baseRpcFixtureUrl }),
};
const workers = [{ config: site }, { config: readConfig('wrangler.toml') }];
if (ai) {
  site.services = [...(site.services ?? []), { binding: ai.binding, service: 'predeploy-ai' }];
  workers.push({ config: { name: 'predeploy-ai', main: join(root, 'scripts/predeploy-ai.mjs'),
    compatibility_date: site.compatibility_date } });
}
const dir = await mkdtemp(join(tmpdir(), 'phantompipe-probe-'));
const cleanupOnExit = () => rmSync(dir, { recursive: true, force: true });
process.once('exit', cleanupOnExit);
const server = createTestHarness({ root: dir, workers });
const interrupted = new AbortController();
function interrupt(code) {
  process.exitCode ||= code;
  interrupted.abort();
}
const onInterrupt = () => interrupt(130);
const onTerminate = () => interrupt(143);
process.on('SIGINT', onInterrupt);
process.on('SIGTERM', onTerminate);
const fetch = globalThis.fetch;
globalThis.fetch = predeployFetch(parity ? paritySourceFetch : fetch);
try {
  await server.listen();
  interrupted.signal.throwIfAborted();
  const worker = server.getWorker();
  const env = parity ? undefined : await worker.getEnv();
  if (env && routes.some(({ id }) => id === 'ip-lookup')) await seedIpLookup(env.IP_LOOKUP_DATA);
  for (const route of routes) {
    const signal = AbortSignal.any([interrupted.signal, AbortSignal.timeout(30_000)]);
    try {
      if (parity) {
        const response = await worker.fetch(route.url, { method: route.discovery_method ?? route.method,
          headers: { Accept: 'application/json' }, redirect: 'manual', signal });
        await checkX402Parity(response, route.id);
        console.log(`${route.id}: HTTP 402 x402Version 2 in header and body.`);
      } else {
        const report = await runBoundRouteHealth(env, [route], signal);
        console.log(JSON.stringify(report));
        if (report.status !== 'ok') throw new Error(`${route.id} failed its no-charge health probe.`);
      }
    } catch (error) {
      for (const { level, message } of server.getLogs()) {
        if (level === 'warn' || level === 'error') console.error(message);
      }
      throw error;
    }
  }
} catch (error) {
  if (!interrupted.signal.aborted) throw error;
} finally {
  try {
    await server.close();
  } finally {
    globalThis.fetch = fetch;
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
    await rm(dir, { recursive: true, force: true });
    process.off('exit', cleanupOnExit);
  }
}
