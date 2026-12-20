import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import offer from '../public/offer.json' with { type: 'json' };

const routes = process.argv.slice(2);
if (!routes.length || routes.some((id) => !offer.pay_per_call.some((route) => route.id === id))) {
  throw new Error('Supply one or more paid route IDs from offer.json.');
}
const root = fileURLToPath(new URL('../', import.meta.url));
const site = await readFile(join(root, 'wrangler.site.toml'), 'utf8');
const settings = site.match(/^(?:account_id|compatibility_date|compatibility_flags)\s*=.*$/gm);
if (settings?.length !== 3) throw new Error('Could not read the site Worker compatibility settings.');
const dir = await mkdtemp(join(tmpdir(), 'phantompipe-probe-'));
const config = join(dir, 'wrangler.toml');
let child;
try {
  const main = join(root, 'scripts/predeploy-worker.mjs');
  await writeFile(config, [`name = "phantompipe-${dir.split('/').at(-1).toLowerCase()}"`, `main = ${JSON.stringify(main)}`,
    'workers_dev = false', 'preview_urls = false', ...settings].join('\n'));
  child = spawn('npx', ['wrangler@4', 'dev', '--remote', '--config', config, '--port', '0', '--show-interactive-dev-session=false'],
    { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  let port;
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
    output += chunk;
    port ??= output.match(/Ready on http:\/\/localhost:(\d+)/)?.[1];
  });
  let stopped;
  child.on('error', (error) => { stopped = error; });
  child.on('exit', (code) => { stopped = new Error(`Remote preview exited (${code}).`); });
  const deadline = Date.now() + 90_000;
  while (!port && !stopped && Date.now() < deadline) await delay(200);
  if (!port) throw stopped ?? new Error('Remote preview did not become ready.');
  for (const route of routes) {
    const response = await fetch(`http://127.0.0.1:${port}/${route}`, { signal: AbortSignal.timeout(30_000) });
    const report = await response.json();
    console.log(JSON.stringify(report));
    if (!response.ok || report.status !== 'ok') throw new Error(`${route} failed its no-charge health probe.`);
  }
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  await rm(dir, { recursive: true, force: true });
}
