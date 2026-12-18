import { readFileSync, writeFileSync } from 'node:fs';
import offer from '../public/offer.json' with { type: 'json' };
import { operatorQuote } from '../workers/operator-quotes.mjs';

const routes = [...offer.pay_per_call.filter(({ weekly_cap }) => weekly_cap !== null), {
  id: 'x402-listing', url: 'https://phantompipe.com/api/mpp/listing-order',
}];
const byPath = new Map(routes.map(({ url }) => {
  const path = new URL(url).pathname;
  return [path, operatorQuote(path)];
}));
const byId = new Map(routes.map(({ id, url }) => [id, byPath.get(new URL(url).pathname)]));
const check = process.argv.includes('--check');
const escapeHtml = (text) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

function update(name, render) {
  const file = new URL('../public/' + name, import.meta.url);
  const previous = readFileSync(file, 'utf8');
  const next = render(previous);
  if (previous === next) return;
  if (check) {
    console.error(name + ' operator quotes are stale');
    process.exitCode = 1;
  } else {
    writeFileSync(file, next);
  }
}

update('offer.json', (source) => source.replace(/^ +"operator_quote": .*,\n/gm, '')
  .replace(/^( +)"id": "([^"]+)",$/gm, (line, indent, id) => byId.has(id)
    ? line + '\n' + indent + '"operator_quote": ' + JSON.stringify(byId.get(id)) + ','
    : line));

update('openapi.json', (source) => {
  let quote;
  return source.replace(/^ +"x-operator-quote": .*,\n/gm, '').replace(/^(?: {4}"([^"]+)": \{| {6}"(?:get|post)": \{)$/gm,
    (line, path) => {
      if (path) quote = byPath.get(path);
      else if (quote) return line + '\n        "x-operator-quote": ' + JSON.stringify(quote) + ',';
      return line;
    });
});

const lines = [...byPath].map(([path, quote]) => [path.split('/').at(-1), quote]);
for (const file of ['llms.txt', 'llms-full.txt']) {
  update(file, (source) => source.replace(/\n## Operator quotes\n[\s\S]*?(?=\n## |$)/, '\n').trimEnd()
    + '\n\n## Operator quotes\n\n'
    + (file === 'llms.txt'
      ? 'Weekly-cap link (relative to https://phantompipe.com) | Expected rows/day | Dedup key | Weekly hard cap (USDC)\n'
        + lines.map(([, q]) => `${new URL(q.weekly_cap_url).pathname} | ${q.expected_rows_per_day} | ${q.dedup_key} | ${q.weekly_hard_cap_usdc}`).join('\n')
      : lines.map(([id, quote]) => '- ' + id + ' — ' + quote.line).join('\n')) + '\n');
}

update('docs/index.html', (source) => {
  const next = '      <section class="notes-section notes-prose" aria-labelledby="quotes">';
  const rows = lines.map(([id, quote]) => `          <li><strong>${id}:</strong> ${escapeHtml(quote.line.slice(0, -quote.weekly_cap_url.length))}<a href="${quote.weekly_cap_url}">Weekly cap</a></li>`).join('\n');
  const section = `      <section class="notes-section notes-prose" aria-labelledby="operator-quotes">
        <h2 id="operator-quotes">Operator quotes</h2>
        <p>These are planning estimates, not guaranteed row counts. Get preset terms from the route's weekly-cap link, then forward the generated approval link. The hard cap applies to that prepaid key, not to separately signed x402 or Tempo MPP payments.</p>
        <ul>
${rows}
        </ul>
      </section>

`;
  return source.replace(/      <section class="notes-section notes-prose" aria-labelledby="operator-quotes">[\s\S]*?<\/section>\n\n/, '')
    .replace(next, section + next);
});
