import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  test(`predeploy probe cleans up after ${signal}`, { timeout: 10_000 }, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'probe-signal-test-'));
    let previewPid;
    let probe;
    t.after(async () => {
      if (probe?.exitCode === null && probe.signalCode === null) probe.kill('SIGKILL');
      if (previewPid) {
        try { process.kill(-previewPid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
      await rm(dir, { recursive: true, force: true });
    });
    await writeFile(join(dir, 'npx'), `#!/usr/bin/env node
process.on('SIGTERM', () => {
  console.log('preview terminated');
  process.exit(0);
});
console.log(process.pid);
setInterval(() => {}, 1000);
`, { mode: 0o755 });
    const script = fileURLToPath(new URL('../scripts/predeploy-probe.mjs', import.meta.url));
    probe = spawn(process.execPath, [script, 'chain-tip'], {
      env: { ...process.env, PATH: dir + delimiter + process.env.PATH, TMPDIR: dir },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const closed = once(probe, 'close');
    let output = '';
    probe.stdout.setEncoding('utf8');
    probe.stdout.on('data', (chunk) => {
      output += chunk;
      const pid = /^(\d+)\n/.exec(output);
      if (!previewPid && pid) {
        previewPid = Number(pid[1]);
        probe.kill(signal);
      }
    });
    assert.deepEqual(await closed, [exitCode, null]);
    assert.match(output, /preview terminated/);
    previewPid = undefined;
    assert.deepEqual(await readdir(dir), ['npx']);
  });
}
