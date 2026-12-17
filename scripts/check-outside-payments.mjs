import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { createPublicClient, formatUnits, http, parseAbiItem } from 'viem';
import { base, tempo } from 'viem/chains';
import { internalPaymentPayers } from '../lib/payments/internal-payers.mjs';
import { tempoOusd } from '../lib/payments/mpp.mjs';
import { basePayTo, baseUsdc } from '../workers/pay-per-call-x402.mjs';

const transfer = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const blockTime = (block) => BigInt(block.timestampMillis ?? block.timestamp * 1000n);
const firstInternalTest = '2026-12-03T17:29:31.000Z';
const tempoPayTo = '0xD95C1942dce3c8622AcdB0436B4BC9e93B3E0765';
const networks = [
  {
    chain: base, rpc: 'https://base.api.pocket.network', chunkSize: 10_000n,
    address: baseUsdc, currency: 'USDC',
    recipients: [basePayTo, '0x1f31A5bFf4F43e6a7670D1125f52d8a845d9C85F'],
  },
  {
    chain: tempo, rpc: tempo.rpcUrls.default.http[0], chunkSize: 100_000n,
    address: tempoOusd, currency: 'OUSD', recipients: [tempoPayTo],
  },
];

async function firstBlockAtOrAfter(getBlock, timestamp, head) {
  if (blockTime(head) < timestamp) return head.number + 1n;
  let high = head.number;
  let step = 1n;
  let low = high > step ? high - step : 0n;
  while (low > 0n && blockTime(await getBlock(low)) >= timestamp) {
    high = low;
    step *= 2n;
    low = high > step ? high - step : 0n;
  }
  while (low < high) {
    const middle = (low + high) / 2n;
    if (blockTime(await getBlock(middle)) < timestamp) low = middle + 1n;
    else high = middle;
  }
  return low;
}

export async function scanTransfers(client, { address, currency, recipients, chunkSize }, since, includeInternal = false) {
  const internalPayers = internalPaymentPayers(process.env);
  const head = await client.getBlock({ blockTag: 'latest' });
  const blocks = new Map([[head.number, head]]);
  async function getBlock(number) {
    if (!blocks.has(number)) blocks.set(number, await client.getBlock({ blockNumber: number }));
    return blocks.get(number);
  }
  const first = await firstBlockAtOrAfter(getBlock, BigInt(since), head);
  const transfers = [];
  for (let fromBlock = first; fromBlock <= head.number; fromBlock += chunkSize) {
    const end = fromBlock + chunkSize - 1n;
    const toBlock = end < head.number ? end : head.number;
    const logs = await client.getLogs({
      address, event: transfer, args: { to: recipients }, fromBlock, toBlock, strict: true,
    });
    for (const { args: { from, to, value }, blockNumber, transactionHash, logIndex } of logs) {
      const internal = internalPayers.has(from.toLowerCase());
      if (!includeInternal && internal) continue;
      transfers.push({
        payer: from, recipient: to, amount: formatUnits(value, 6),
        transaction: transactionHash, logIndex, internal,
        timestamp: new Date(Number(blockTime(await getBlock(blockNumber)))).toISOString(),
      });
    }
  }
  return {
    currency, token: address, recipients, throughBlock: head.number.toString(),
    throughTime: new Date(Number(blockTime(head))).toISOString(), transfers,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      since: { type: 'string', default: firstInternalTest },
      'include-internal': { type: 'boolean' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('Usage: node scripts/check-outside-payments.mjs [--since ISO-8601 UTC timestamp] [--include-internal]');
    console.log('Reports inbound transfers, not confirmed endpoint purchases. The start time is inclusive.');
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(values.since) || !Number.isFinite(Date.parse(values.since))) {
    throw new Error('--since must be an ISO-8601 UTC timestamp, e.g. 2026-12-03T17:29:31Z');
  }
  const since = Date.parse(values.since);
  const results = await Promise.all(networks.map(async (network) => {
    const client = createPublicClient({ chain: network.chain, transport: http(network.rpc) });
    try {
      const result = await scanTransfers(client, network, since, values['include-internal']);
      return { network: network.chain.name, ...result };
    } catch (error) {
      return { network: network.chain.name, error: error.shortMessage ?? error.message, details: error.details };
    }
  }));
  console.log(JSON.stringify({
    since: new Date(since).toISOString(),
    note: 'Inbound token transfers are candidates only; Worker receipts are needed to verify the endpoint and query.',
    results,
  }, null, 2));
  if (results.some(({ error }) => error)) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
