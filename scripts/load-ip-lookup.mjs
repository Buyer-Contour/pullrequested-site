import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, openSync, writeSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createGunzip, gzipSync } from 'node:zlib';
import { packedFamilies, packedName, packedSources, parseIp } from '../lib/ip-lookup-data.mjs';

const iptoasnUrl = 'https://iptoasn.com/data/ip2asn-combined.tsv.gz';
const dbipUrl = (month) => `https://download.db-ip.com/free/dbip-city-lite-${month}.csv.gz`;
const chunkLimit = 192 * 1024;
const uploadLimit = 300 * 1024 * 1024;
const siteConfig = fileURLToPath(new URL('../wrangler.site.toml', import.meta.url));

function csvFields(line) {
  const fields = [];
  const pattern = /(?:^|,)(?:"((?:[^"]|"")*)"|([^",]*))/gy;
  for (;;) {
    const match = pattern.exec(line);
    if (!match) throw new Error('Malformed DB-IP CSV row');
    fields.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
    if (pattern.lastIndex === line.length) return fields;
  }
}

function coordinate(text, limit) {
  if (text === '') return null;
  const value = Number(text);
  if (!Number.isFinite(value) || Math.abs(value) > limit) throw new Error('Invalid DB-IP coordinate');
  return value;
}

function parseRow(source, line) {
  if (source === 'iptoasn') {
    const [start, end, asnText, country, ...owner] = line.split('\t');
    const asn = Number(asnText);
    if (!asnText || !/^\d+$/.test(asnText) || asn > 0xffffffff || !country || !owner.length) {
      throw new Error('Malformed IPtoASN TSV row');
    }
    return [start, end, asn, country === 'None' ? null : country, asn ? owner.join('\t') || null : null];
  }
  const fields = csvFields(line);
  if (fields.length !== 8) throw new Error('Malformed DB-IP CSV row');
  const [start, end, , country, region, city, lat, lon] = fields;
  return [start, end, country || null, region || null, city || null, coordinate(lat, 90), coordinate(lon, 180)];
}

async function appendSource(source, input, versionDir, index) {
  const states = {};
  for (const family of packedFamilies) {
    const name = packedName(source, family);
    states[family] = { path: join(versionDir, name + '.gzchunks'), chunks: index[name] = [], rows: [], bytes: 2, offset: 0, count: 0 };
  }
  function flush(state) {
    if (!state.rows.length) return;
    const payload = gzipSync('[' + state.rows.join(',') + ']');
    if (state.offset + payload.length >= uploadLimit) throw new Error(`${state.path} exceeds Wrangler's upload limit`);
    state.chunks.push([state.first, state.offset, payload.length]);
    if (writeSync(state.fd, payload) !== payload.length) throw new Error('Incomplete chunk write');
    state.offset += payload.length;
    state.rows = [];
    state.bytes = 2;
  }
  const stream = createReadStream(input.file);
  const content = input.file.endsWith('.gz') ? stream.pipe(createGunzip()) : stream;
  if (content !== stream) stream.on('error', (error) => content.destroy(error));
  const lines = createInterface({ input: content, crlfDelay: Infinity });
  let lineNumber = 0;
  try {
    for (const state of Object.values(states)) state.fd = openSync(state.path, 'wx');
    for await (const line of lines) {
      lineNumber++;
      if (!line) continue;
      const [first, last, ...data] = parseRow(source, line);
      const start = parseIp(first);
      const end = parseIp(last);
      if (!start || !end || start.family !== end.family || start.key > end.key) throw new Error('Invalid IP range');
      const state = states[start.family];
      if (state.previousEnd !== undefined && start.key <= state.previousEnd) throw new Error('Overlapping or unsorted IP ranges');
      const row = JSON.stringify([start.key, end.key, ...data]);
      const size = Buffer.byteLength(row) + 1;
      if (size + 2 > chunkLimit) throw new Error('IP range exceeds chunk size');
      if (state.bytes + size > chunkLimit) flush(state);
      if (!state.rows.length) state.first = start.key;
      state.rows.push(row);
      state.bytes += size;
      state.previousEnd = end.key;
      state.count++;
    }
    for (const state of Object.values(states)) flush(state);
    if (!Object.values(states).some(({ count }) => count)) throw new Error('No IP ranges');
  } catch (error) {
    throw new Error(`${source} line ${lineNumber}: ${error.message}`, { cause: error });
  } finally {
    lines.close();
    stream.destroy();
    if (content !== stream) content.destroy();
    for (const state of Object.values(states)) if (state.fd !== undefined) closeSync(state.fd);
  }
  return Object.fromEntries(Object.entries(states).map(([family, { count }]) => [family, count]));
}

function dateString(time) {
  return new Date(time).toISOString().slice(0, 10);
}

export async function buildPackedIpData({ iptoasn, dbip, outDir }) {
  const version = randomUUID();
  const versionDir = join(outDir, 'v', version);
  const index = {};
  const manifest = { version, sources: {} };
  await mkdir(versionDir, { recursive: true });
  for (const [source, input] of Object.entries({ iptoasn, dbip })) {
    const sourceDate = input.sourceDate ?? dateString((await stat(input.file)).mtime);
    const counts = await appendSource(source, input, versionDir, index);
    manifest.sources[source] = { source_date: sourceDate, counts };
  }
  await writeFile(join(versionDir, 'index.json'), JSON.stringify(index) + '\n');
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest) + '\n');
  return manifest;
}

async function download(url, file, fallbackDate, response) {
  response ??= await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok || !response.body) throw new Error(`${url}: HTTP ${response.status}`);
  const modified = Date.parse(response.headers.get('Last-Modified'));
  if (!Number.isFinite(modified) && !fallbackDate) throw new Error(`${url}: missing Last-Modified`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file, { flags: 'wx' }));
  return { file, sourceDate: Number.isFinite(modified) ? dateString(modified) : fallbackDate };
}

async function downloadDbip(directory, now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  const url = dbipUrl(month);
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  const file = join(directory, 'dbip.csv.gz');
  if (response.status !== 404) return download(url, file, month + '-01', response);
  await response.body?.cancel();
  const previous = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1)).toISOString().slice(0, 7);
  return download(dbipUrl(previous), file, previous + '-01');
}

function upload(bucket, outDir, version, stagedManifest) {
  const prefix = 'v/' + version + '/';
  const keys = packedSources.flatMap((source) => packedFamilies.map((family) => prefix + packedName(source, family) + '.gzchunks'));
  for (const key of [...keys, prefix + 'index.json', 'manifest.json']) {
    const result = spawnSync('npx', ['--yes', 'wrangler@4', 'r2', 'object', 'put', bucket + '/' + key,
      '--file', key === 'manifest.json' ? stagedManifest : join(outDir, key), '--remote', '--config', siteConfig],
    { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Upload failed for ${key} (${result.signal ?? result.status})`);
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'iptoasn-file': { type: 'string' }, 'dbip-file': { type: 'string' },
    'out-dir': { type: 'string', default: 'dist/ip-lookup' },
    bucket: { type: 'string', default: 'phantompipe-ip-lookup' },
    upload: { type: 'boolean' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(`Usage: node scripts/load-ip-lookup.mjs [--iptoasn-file PATH] [--dbip-file PATH]
       [--out-dir PATH] [--bucket NAME] [--upload] [--help]

Downloads both sources unless a local gzip or plain-text file is supplied.
Defaults: --out-dir dist/ip-lookup --bucket phantompipe-ip-lookup
With --upload, puts the versioned objects in R2, then activates the manifest.`);
    return;
  }
  const outDir = resolve(values['out-dir']);
  await mkdir(outDir, { recursive: true });
  const directory = await mkdtemp(join(outDir, '.downloads-'));
  try {
    const iptoasn = values['iptoasn-file'] ? { file: values['iptoasn-file'] }
      : await download(iptoasnUrl, join(directory, 'iptoasn.tsv.gz'));
    const dbip = values['dbip-file'] ? { file: values['dbip-file'] } : await downloadDbip(directory);
    const manifest = await buildPackedIpData({ iptoasn, dbip, outDir });
    if (values.upload) {
      const stagedManifest = join(directory, 'manifest.json');
      await writeFile(stagedManifest, JSON.stringify(manifest) + '\n');
      upload(values.bucket, outDir, manifest.version, stagedManifest);
    }
    console.log(JSON.stringify(manifest));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
