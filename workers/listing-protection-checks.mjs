import { checkMppChallenge, findBazaarListing, probeBarePath, readBoundedJson } from '../lib/x402-probe.mjs';
import { baseNetwork, baseUsdc } from './pay-per-call-x402.mjs';

export const dayMs = 24 * 60 * 60 * 1000;
const rpcUrl = 'https://base-rpc.publicnode.com';
const fallbackRpcUrl = 'https://base.gateway.tenderly.co';
const indexedBaseUrl = 'https://portal.sqd.dev/datasets/base-mainnet';
const transferTopic = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const hexQuantity = /^0x[0-9a-f]{1,16}$/i;
const word = /^0x[0-9a-f]{64}$/i;
const walletWindow = 43_200;
const logWindow = 2000n;
const logConcurrency = 4;
const logRequestBudget = 42;
const scanBudgetExceeded = Symbol('Base log request budget reached');
const rpcThrottled = Symbol('Base RPC rate limited');
const asDate = (time) => new Date(time).toISOString();

async function* indexedBlocks(body) {
  if (!body) throw new Error('Missing Base index stream');
  const reader = body.pipeThrough(new TextDecoderStream('utf-8', { fatal: true })).getReader();
  const maxLineLength = 2 * 1024 * 1024;
  let line = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let start = 0;
      for (let end; (end = value.indexOf('\n', start)) !== -1; start = end + 1) {
        if (line.length + end - start > maxLineLength) throw new Error('Indexed Base block too large');
        yield JSON.parse(line + value.slice(start, end));
        line = '';
      }
      if (line.length + value.length - start > maxLineLength) throw new Error('Indexed Base block too large');
      line += value.slice(start);
    }
    if (line) yield JSON.parse(line);
  } finally {
    void reader.cancel().catch(() => {});
  }
}

async function indexedBaseActivity(wallet, now, fetcher) {
  const signal = AbortSignal.timeout(5000);
  let phase = 'head';
  let httpStatus;
  async function read(path, init) {
    httpStatus = undefined;
    const response = await fetcher(indexedBaseUrl + path, { ...init, redirect: 'manual', signal });
    httpStatus = response.status;
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      throw new Error('Base index unavailable');
    }
    return response.body;
  }
  try {
    const head = await readBoundedJson(await read('/finalized-head'), 4096);
    const toBlock = head?.number;
    if (!Number.isSafeInteger(toBlock) || toBlock < 0 || !word.test(head?.hash)) throw new Error('Invalid Base index head');
    const fromBlock = Math.max(0, toBlock - walletWindow + 1);
    const recipient = '0x' + wallet.slice(2).padStart(64, '0');
    const token = baseUsdc.toLowerCase();
    phase = 'transfers';
    const stream = await read('/finalized-stream', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'evm', fromBlock, toBlock,
        fields: { block: { number: true, timestamp: true },
          log: { address: true, data: true, topics: true, transactionHash: true, logIndex: true } },
        logs: [{ address: [token], topic0: [transferTopic], topic2: [recipient] }],
      }),
    });
    let lastBlock = fromBlock - 1;
    let through;
    let latest;
    for await (const { header, logs = [] } of indexedBlocks(stream)) {
      const { number, timestamp } = header ?? {};
      if (!Number.isSafeInteger(number) || number < lastBlock || number < fromBlock || number > toBlock ||
          !Number.isSafeInteger(timestamp) || timestamp <= 0 || !Array.isArray(logs)) throw new Error('Invalid indexed Base block');
      lastBlock = number;
      if (number === toBlock) through = timestamp * 1000;
      for (const log of logs) {
        if (log?.address?.toLowerCase() !== token || log?.topics?.[0]?.toLowerCase() !== transferTopic ||
            log?.topics?.[2]?.toLowerCase() !== recipient || !word.test(log?.topics?.[1]) || !word.test(log?.data) ||
            !word.test(log?.transactionHash) || !Number.isSafeInteger(log?.logIndex) || log.logIndex < 0) {
          throw new Error('Invalid indexed Base transfer');
        }
        if (BigInt(log.data) === 0n || log.topics[1].toLowerCase() === recipient) continue;
        if (!latest || number > latest.number || (number === latest.number && log.logIndex > latest.index)) {
          latest = { number, index: log.logIndex, at: timestamp * 1000, tx: log.transactionHash };
        }
      }
    }
    if (through === undefined || through > now + 60_000 || through < now - dayMs / 12) {
      throw new Error('Incomplete or stale Base index');
    }
    return {
      status: latest ? 'activity_seen' : 'no_recent_activity',
      latest_transfer: latest ? { at: asDate(latest.at), tx_hash: latest.tx } : null,
      from_block: fromBlock, to_block: toBlock, through: asDate(through),
    };
  } catch (error) {
    console.warn('protection_wallet_index_failure', { phase, httpStatus, deadlineExceeded: signal.aborted });
    throw error;
  }
}

async function rpcBaseActivity(wallet, now, fetcher) {
  const signal = AbortSignal.timeout(8000);
  let provider = rpcUrl;
  let logRequests = 0;
  async function rpc(endpoint, method, params) {
    if (method === 'eth_getLogs' && logRequests++ >= logRequestBudget) throw scanBudgetExceeded;
    signal.throwIfAborted();
    const started = Date.now();
    let httpStatus;
    let rpcCode;
    let phase = 'fetch';
    try {
      const response = await fetcher(endpoint, {
        method: 'POST', redirect: 'manual', signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      httpStatus = response.status;
      phase = 'http';
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (httpStatus === 429) throw rpcThrottled;
        throw new Error('Base RPC unavailable');
      }
      phase = 'response';
      const data = await readBoundedJson(response.body, 512 * 1024);
      if (Number.isInteger(data?.error?.code)) rpcCode = data.error.code;
      if (data?.id !== 1 || data.error || !Object.hasOwn(data, 'result')) throw new Error('Invalid Base RPC response');
      return data.result;
    } catch (error) {
      console.warn('protection_wallet_rpc_failure', {
        provider: new URL(endpoint).hostname, method, phase, httpStatus, rpcCode,
        elapsedMs: Date.now() - started, deadlineExceeded: signal.aborted,
      });
      throw error;
    }
  }
  async function withFallback(request) {
    if (provider === fallbackRpcUrl) return request(provider);
    try {
      return await request(rpcUrl);
    } catch (error) {
      if (signal.aborted || error === scanBudgetExceeded) throw error;
      provider = fallbackRpcUrl;
      return request(provider);
    }
  }
  const head = await withFallback(async (endpoint) => {
    const block = await rpc(endpoint, 'eth_getBlockByNumber', ['finalized', false]);
    const valid = hexQuantity.test(block?.number) && hexQuantity.test(block?.timestamp);
    const timestamp = valid ? Number(BigInt(block.timestamp)) * 1000 : NaN;
    if (!valid || timestamp > now + 60_000 || timestamp < now - dayMs / 12) {
      console.warn('protection_wallet_invalid_head', { provider: new URL(endpoint).hostname, valid });
      throw new Error('Invalid or stale Base head');
    }
    return block;
  });
  const through = Number(BigInt(head.timestamp)) * 1000;
  const lastBlock = BigInt(head.number);
  const firstBlock = lastBlock >= BigInt(walletWindow - 1) ? lastBlock - BigInt(walletWindow - 1) : 0n;
  async function latestInRange(endpoint, start, end) {
    const logs = await rpc(endpoint, 'eth_getLogs', [{
      fromBlock: '0x' + start.toString(16), toBlock: '0x' + end.toString(16), address: baseUsdc,
      topics: [transferTopic, null, '0x' + wallet.slice(2).padStart(64, '0')],
    }]);
    if (!Array.isArray(logs)) throw new Error('Invalid Base logs');
    let latest = null;
    for (const log of logs) {
      if (!hexQuantity.test(log?.blockNumber) || !hexQuantity.test(log?.logIndex) || !/^0x[0-9a-f]{64}$/i.test(log?.data) ||
          !/^0x[0-9a-f]{64}$/i.test(log?.topics?.[1]) ||
          !/^0x[0-9a-f]{64}$/i.test(log?.transactionHash)) throw new Error('Invalid Base transfer');
      if (!log.removed && BigInt(log.data) > 0 && log.topics[1].slice(-40).toLowerCase() !== wallet.slice(2) &&
          (!latest || BigInt(log.blockNumber) > BigInt(latest.blockNumber) ||
            (BigInt(log.blockNumber) === BigInt(latest.blockNumber) && BigInt(log.logIndex) > BigInt(latest.logIndex)))) latest = log;
    }
    return { latest, from: start };
  }
  function latestInWindow(start, end) {
    return withFallback(async (endpoint) => {
      if (endpoint === rpcUrl || end - start < 1000n) return latestInRange(endpoint, start, end);
      const mid = end - 999n;
      const newer = await latestInRange(endpoint, mid, end);
      return newer.latest ? newer : latestInRange(endpoint, start, mid - 1n);
    });
  }
  let latest = null;
  let coveredFrom = lastBlock + 1n;
  scan: for (let end = lastBlock; end >= firstBlock && !signal.aborted;) {
    const windows = [];
    while (end >= firstBlock && windows.length < logConcurrency) {
      const start = end - firstBlock < logWindow ? firstBlock : end - logWindow + 1n;
      const result = latestInWindow(start, end).then((value) => ({ value }), (error) => ({ error }));
      windows.push(result);
      end = start - 1n;
    }
    for (const result of windows) {
      const outcome = await result;
      if ('error' in outcome) {
        const { error } = outcome;
        if (coveredFrom <= lastBlock &&
            (error === scanBudgetExceeded || error === rpcThrottled || (signal.aborted &&
              (error === signal.reason || error?.name === 'TimeoutError' || error?.name === 'AbortError')))) break scan;
        throw error;
      }
      coveredFrom = outcome.value.from;
      if (outcome.value.latest) {
        latest = outcome.value.latest;
        break scan;
      }
    }
  }
  if (coveredFrom > lastBlock) throw new Error('No Base logs checked');
  let latestTransfer = null;
  if (latest) {
    const block = await withFallback((endpoint) => rpc(endpoint, 'eth_getBlockByNumber', [latest.blockNumber, false]));
    if (!hexQuantity.test(block?.timestamp)) throw new Error('Invalid Base transfer block');
    latestTransfer = { at: asDate(Number(BigInt(block.timestamp)) * 1000), tx_hash: latest.transactionHash };
  }
  return {
    status: latest ? 'activity_seen' : coveredFrom === firstBlock ? 'no_recent_activity' : 'partial_no_activity',
    latest_transfer: latestTransfer,
    from_block: Number(coveredFrom), to_block: Number(lastBlock),
    through: asDate(through),
  };
}

async function bazaar(watch, now, fetcher) {
  if (watch.rail === 'mpp') return { status: 'not_applicable' };
  const listing = await findBazaarListing(watch.wallet, watch.url, { fetcher });
  if (!listing) return { status: 'not_listed' };
  const called = Date.parse(listing.quality?.lastCalledAt);
  if (!Number.isFinite(called) || called > now) return { status: 'age_unknown' };
  const drop = called + 30 * dayMs;
  return {
    status: now >= drop ? 'past_retention_window' : now >= drop - 5 * dayMs ? 'at_risk' : 'listed',
    last_called_at: asDate(called), estimated_drop_at: asDate(drop),
  };
}

async function routeHealth(watch, now, fetcher) {
  const probe = await probeBarePath(watch.url, { fetcher });
  const http_status = probe.bare_path?.http_status ?? null;
  const checks = { route: http_status === null ? 'unreachable' : http_status !== 402 ? 'not_402' : 'ok', http_status };
  if (http_status !== 402) return checks;
  if (watch.rail !== 'mpp') {
    checks.x402 = probe.requirements.status !== 'valid' ? 'invalid_challenge'
      : probe.requirements.offers.some(({ network, pay_to }) =>
        (network === baseNetwork || network === 'base') && pay_to.toLowerCase() === watch.wallet) ? 'ok' : 'wallet_mismatch';
  }
  if (watch.rail !== 'x402') checks.mpp = checkMppChallenge(probe, { now }).pass ? 'ok' : 'invalid_challenge';
  return checks;
}

export async function inspectProtection(watch, { now = Date.now(), fetcher = fetch } = {}) {
  const [route, listing, wallet] = await Promise.all([
    routeHealth(watch, now, fetcher).catch(() => ({ route: 'unreachable', http_status: null })),
    bazaar(watch, now, fetcher).catch(() => ({ status: 'source_unavailable' })),
    indexedBaseActivity(watch.wallet, now, fetcher)
      .catch(() => rpcBaseActivity(watch.wallet, now, fetcher))
      .catch(() => ({ status: 'source_unavailable' })),
  ]);
  return {
    checked_at: asDate(now), route, bazaar: listing, wallet,
    x402scan: { status: 'not_checked', reason: 'The documented lookup requires a separate x402 payment.' },
  };
}

export function protectionAlert(previous, current) {
  const statuses = ({ route, bazaar, wallet }) => ({
    route: route.route, x402: route.x402, mpp: route.mpp, bazaar: bazaar.status, wallet: wallet.status,
  });
  const old = previous ? statuses(previous) : {};
  const healthy = new Set(['ok', 'listed', 'activity_seen', 'not_applicable']);
  const changes = Object.entries(statuses(current)).flatMap(([check, status]) => {
    if (!status || status === old[check] || (!old[check] && healthy.has(status))) return [];
    return [{ check, status, previous: old[check] ?? null }];
  });
  return changes.length ? { id: current.checked_at, message: 'A heads-up from the family: your watch has an update.', changes } : null;
}
