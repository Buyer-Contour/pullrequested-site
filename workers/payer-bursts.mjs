import { basePayTo, baseUsdc } from './pay-per-call-x402.mjs';

const transfer = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const word = /^0x[0-9a-f]{64}$/i;
const quantity = /^0x[0-9a-f]+$/i;
const topic = (address) => '0x' + address.slice(2).toLowerCase().padStart(64, '0');
const ourRecipient = topic(basePayTo);
const windowBlocks = 150n;
const threshold = 5;
const cache = new Map();

async function burst(endpoint, { payer, tx }, signal) {
  const rpc = async (method, params) => {
    const response = await fetch(endpoint, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    if (!response.ok) throw new Error('Base RPC unavailable');
    const { result, error } = await response.json();
    if (error) throw new Error('Base RPC failed');
    return result;
  };
  const sender = topic(payer);
  const validTransfer = (log) => !log.removed && log.address?.toLowerCase() === baseUsdc.toLowerCase() &&
    log.topics?.[0] === transfer && log.topics[1] === sender && word.test(log.topics[2]) &&
    word.test(log.data) && BigInt(log.data) > 0n;
  const receipt = await rpc('eth_getTransactionReceipt', [tx]);
  if (receipt === null) return null;
  if (receipt?.status !== '0x1' || !quantity.test(receipt.blockNumber) ||
      !receipt.logs?.some((log) => validTransfer(log) && log.topics[2] === ourRecipient)) return null;
  const block = BigInt(receipt.blockNumber);
  const head = await rpc('eth_blockNumber', []);
  if (!quantity.test(head)) return null;
  const end = block + windowBlocks;
  const toBlock = end < BigInt(head) ? end : BigInt(head);
  const logs = await rpc('eth_getLogs', [{
    address: baseUsdc, fromBlock: '0x' + (block > windowBlocks ? block - windowBlocks : 0n).toString(16),
    toBlock: '0x' + toBlock.toString(16), topics: [transfer, sender],
  }]);
  if (!Array.isArray(logs)) return null;
  const recipients = new Set(logs.filter(validTransfer).map(({ topics }) => topics[2].toLowerCase()));
  recipients.delete(sender);
  recipients.delete('0x' + '0'.repeat(64));
  return recipients.size >= threshold ? true : toBlock === end ? false : null;
}

export async function likelySamplerWallets(calls, env) {
  const endpoint = env.BASE_RPC_URL?.trim() || 'https://base-rpc.publicnode.com';
  const signal = AbortSignal.timeout(1800);
  const wallets = new Set();
  const unchecked = [];
  for (const call of calls) {
    if (!/^0x[0-9a-f]{40}$/i.test(call.payer) || !word.test(call.tx) || (call.rail && call.rail !== 'x402')) continue;
    const key = JSON.stringify([endpoint, call.payer, call.tx]);
    const known = cache.get(key);
    if (known?.until > Date.now()) {
      if (known.value) wallets.add(call.payer);
    } else unchecked.push([key, call]);
  }
  await Promise.all(unchecked.slice(0, 8).map(async ([key, call]) => {
    const value = await burst(endpoint, call, signal).catch(() => null);
    if (value) wallets.add(call.payer);
    if (cache.size >= 512) cache.delete(cache.keys().next().value);
    cache.set(key, { value, until: Date.now() + (value === null ? 15_000 : 60 * 60_000) });
  }));
  return wallets;
}
