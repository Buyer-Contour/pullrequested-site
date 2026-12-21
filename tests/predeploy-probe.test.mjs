import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/predeploy-probe.mjs', import.meta.url));
const routes = ['uk-company', 'email-check', 'domain-check', 'ip-lookup', 'sec-filings', 'fx-rate'];

function startProbe(args, env = process.env) {
  return spawn(process.execPath, [script, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}

test('predeploy probe checks paid lookups and Companies House search with local Worker bindings', { timeout: 60_000 }, async (t) => {
  const checkedRoutes = [...routes, 'uk-new-companies'];
  const probe = startProbe(checkedRoutes);
  t.after(() => probe.kill());
  const closed = once(probe, 'close');
  let output = '';
  let errors = '';
  probe.stdout.on('data', (chunk) => { output += chunk; });
  probe.stderr.on('data', (chunk) => { errors += chunk; });
  assert.deepEqual(await closed, [0, null], errors);
  const reports = output.trim().split('\n').map(JSON.parse);
  assert.deepEqual(reports.map((report) => report.routes[0].id), checkedRoutes);
  for (const { status, routes: [{ bare, example }] } of reports) {
    assert.equal(status, 'ok');
    assert.equal(bare.http_status, 402);
    assert.equal(bare.mpp, true);
    assert.equal(bare.x402, true);
    assert.deepEqual(example, { status: 'ok', http_status: 402 });
  }
});

for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`predeploy probe cleans up after ${signal}`, { timeout: 60_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'probe-signal-test-'));
    const probe = startProbe(routes, { ...process.env, TMPDIR: dir });
    t.after(async () => {
      if (probe?.exitCode === null && probe.signalCode === null) probe.kill('SIGKILL');
      await rm(dir, { recursive: true, force: true });
    });
    const closed = once(probe, 'close');
    let errors = '';
    probe.stderr.on('data', (chunk) => { errors += chunk; });
    probe.stdout.once('data', () => probe.kill(signal));
    assert.deepEqual(await closed, [exitCode, null], errors);
    assert.deepEqual(await readdir(dir), []);
  });
}
