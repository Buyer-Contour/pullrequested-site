import { payPerCallLedgerName } from './prepaid.mjs';

export const walletCheckReportPath = '/r/wallet-check/';
export const walletCheckReportIdPath = '/wallet-check-report-id';
const addressPattern = /^0x[0-9a-f]{40}$/i;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const addressKey = (address) => 'wallet-check:report-address:' + address.toLowerCase();
const reportKey = (id) => 'wallet-check:report:' + id;
const snapshotKey = (id, snapshotId) => 'wallet-check:snapshot:' + id + ':' + snapshotId;
const refKey = (id, kind, value) => 'wallet-check:ref:' + id + ':' + kind + ':' + value;
const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Access-Control-Allow-Origin': '*' };
const ledger = (env) => env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName);

function snapshotEntry(id, { snapshot_id, block_number, source_date, last_checked_at }) {
  return { snapshot_id, block_number, source_date, last_checked_at,
    url: 'https://phantompipe.com' + walletCheckReportPath + id + '?snapshot=' + snapshot_id };
}

export function normalizeWalletCheckReference(value) {
  if (typeof value !== 'string') return;
  const normalized = value.trim();
  if (!/^[\x21-\x7e]{1,128}$/.test(normalized)) return;
  return /^0x[0-9a-f]+$/i.test(normalized) ? normalized.toLowerCase() : normalized;
}

export function saveWalletCheckReport(storage, result, time = Date.now(), refs = {}) {
  if (!addressPattern.test(result?.address ?? '')) return;
  const { address, chain, block_number, source_date, source_retrieved_at, is_contract, nonce,
    eth_balance, usdc_balance, erc8004_registered, basescan_url, gaps } = result;
  const last_checked_at = new Date(time).toISOString();
  const snapshot_id = crypto.randomUUID();
  const snapshot = { snapshot_id, address, chain, last_checked_at, block_number, source_date, source_retrieved_at,
    is_contract, nonce, eth_balance, usdc_balance, erc8004_registered, basescan_url, gaps };
  storage.transactionSync(() => {
    const { kv } = storage;
    const key = addressKey(address);
    const previousId = kv.get(key);
    const id = previousId ?? crypto.randomUUID();
    const previous = previousId && kv.get(reportKey(id));
    const keepPrevious = previous && (previous.block_number > block_number || previous.last_checked_at > last_checked_at);
    let history = previous?.snapshots ?? [];
    let latest = keepPrevious ? previous : snapshot;
    if (previous && !previous.snapshots) {
      const prior = { ...previous, snapshot_id: previous.snapshot_id ?? crypto.randomUUID() };
      const priorKey = snapshotKey(id, prior.snapshot_id);
      if (!kv.get(priorKey)) kv.put(priorKey, prior);
      history = [snapshotEntry(id, prior)];
      if (keepPrevious) latest = prior;
    }
    const snapshots = [snapshotEntry(id, snapshot), ...history]
      .sort((a, b) => b.last_checked_at.localeCompare(a.last_checked_at)).slice(0, 50);
    if (!previousId) kv.put(key, id);
    kv.put(snapshotKey(id, snapshot_id), snapshot);
    for (const value of [refs.transaction, refs.receipt]) {
      const normalized = normalizeWalletCheckReference(value);
      if (normalized) kv.put(refKey(id, 'ref', normalized), snapshot_id);
    }
    const requestId = normalizeWalletCheckReference(refs.requestId);
    if (requestId) kv.put(refKey(id, 'request_id', requestId), snapshot_id);
    kv.put(reportKey(id), { ...latest, snapshots });
  });
}

export function walletCheckReportResponse(storage, url) {
  if (url.pathname === walletCheckReportIdPath) {
    const address = url.searchParams.get('address');
    const id = addressPattern.test(address ?? '') && storage.kv.get(addressKey(address));
    return id ? Response.json({ id }, { headers }) : Response.json({ error: 'not_found' }, { status: 404, headers });
  }
  const id = url.pathname.slice(walletCheckReportPath.length);
  let report;
  if (idPattern.test(id)) {
    if (url.searchParams.has('snapshot')) {
      const snapshotId = url.searchParams.get('snapshot');
      if (idPattern.test(snapshotId)) report = storage.kv.get(snapshotKey(id, snapshotId));
    } else if (url.searchParams.has('ref') || url.searchParams.has('request_id')) {
      const kind = url.searchParams.has('ref') ? 'ref' : 'request_id';
      const value = normalizeWalletCheckReference(url.searchParams.get(kind));
      const snapshotId = value && storage.kv.get(refKey(id, kind, value));
      if (snapshotId) report = storage.kv.get(snapshotKey(id, snapshotId));
    } else {
      report = storage.kv.get(reportKey(id));
    }
  }
  return report ? Response.json(report, { headers }) : Response.json({ error: 'not_found' }, { status: 404, headers });
}

export async function walletCheckReportUrl(env, address) {
  if (!addressPattern.test(address ?? '')) return;
  const response = await ledger(env).fetch('https://results.internal' + walletCheckReportIdPath + '?' + new URLSearchParams({ address }));
  if (response.ok) return 'https://phantompipe.com' + walletCheckReportPath + (await response.json()).id;
}

export async function handleWalletCheckReport(request, env, path) {
  if (request.method !== 'GET') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { ...headers, Allow: 'GET' } });
  }
  if (!idPattern.test(path.slice(walletCheckReportPath.length))) {
    return Response.json({ error: 'not_found' }, { status: 404, headers });
  }
  try {
    return await ledger(env).fetch('https://results.internal' + path + new URL(request.url).search);
  } catch {
    return Response.json({ error: 'report_unavailable' }, { status: 503, headers });
  }
}
