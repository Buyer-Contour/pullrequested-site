import { execFileSync } from 'node:child_process';
import { checkBusinessReachability, parseReachability, reachabilityCost } from '../workers/business-reachability-sources.mjs';

const csv = process.argv[2];
if (!csv || !process.env.ANTHROPIC_AI_API_KEY) {
  throw new Error('Usage: ANTHROPIC_AI_API_KEY=… node scripts/benchmark-business-reachability.mjs <audit.csv>');
}
const rows = JSON.parse(execFileSync('python3', ['-c',
  'import csv,json,sys; print(json.dumps(list(csv.DictReader(open(sys.argv[1], encoding="utf-8")))))', csv]));
const negatives = new Set(['1', '2', '3', '4', '5', '7', '8', '9', '10', '26']);
const sample = rows.filter(({ rank, final_status }) => final_status !== 'not_reachable' || negatives.has(rank));
const run = async (row) => {
  const { rank, name, locality, final_status, final_website, final_email, final_phone } = row;
  const expected = { verdict: final_status, website: final_website, email: final_email, phone: final_phone };
  const started = Date.now();
  try {
    const query = parseReachability({ name, city: locality });
    const { result, usage } = await checkBusinessReachability(query, { key: process.env.ANTHROPIC_AI_API_KEY });
    return { rank, name, expected, ...result, ...usage, cost_usd: reachabilityCost(usage), ms: Date.now() - started };
  } catch (error) {
    return { rank, name, expected, error: error.message, ms: Date.now() - started };
  }
};
for (let i = 0; i < sample.length; i += 4) {
  for (const result of await Promise.all(sample.slice(i, i + 4).map(run))) console.log(JSON.stringify(result));
}
