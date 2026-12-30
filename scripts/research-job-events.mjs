import { readFile } from 'node:fs/promises';

const count = Number(process.argv[2] ?? 20);
if (!Number.isSafeInteger(count) || count < 1) throw new Error('Provide a positive event count.');
if (!process.env.CLOUDFLARE_API_TOKEN) throw new Error('Set CLOUDFLARE_API_TOKEN.');
const config = await readFile(new URL('../wrangler.research-watch.toml', import.meta.url), 'utf8');
const account = config.match(/^account_id = "([^"]+)"/m)?.[1];
const namespace = config.match(/^id = "([^"]+)"/m)?.[1];
const url = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/storage/kv/namespaces/' + namespace;
async function request(path) {
  const response = await fetch(url + path, { headers: { Authorization: 'Bearer ' + process.env.CLOUDFLARE_API_TOKEN } });
  if (!response.ok) throw new Error('KV API HTTP ' + response.status);
  return response.json();
}
const keys = [];
let cursor;
do {
  const params = new URLSearchParams({ prefix: 'event:', limit: '1000' });
  if (cursor) params.set('cursor', cursor);
  const page = await request('/keys?' + params);
  if (!page.success) throw new Error('Unable to list KV events.');
  keys.push(...page.result.map(({ name }) => name));
  cursor = page.result_info?.cursor;
} while (cursor);
const latest = [];
for (const key of keys.sort().reverse()) {
  latest.unshift(...await request('/values/' + encodeURIComponent(key)));
  if (latest.length >= count) break;
}
for (const event of latest.slice(-count)) console.log(JSON.stringify(event));
