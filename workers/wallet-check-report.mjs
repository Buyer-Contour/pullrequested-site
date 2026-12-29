import { payPerCallLedgerName, prepaidKeyHash } from './prepaid.mjs';

export const walletCheckRecoveryPath = '/r/wallet-check';
export const walletCheckReportPath = walletCheckRecoveryPath + '/';
export const walletCheckReportIdPath = '/wallet-check-report-id';
export const isWalletCheckReportPath = (path) => path === walletCheckRecoveryPath || path.startsWith(walletCheckReportPath);
const addressPattern = /^0x[0-9a-f]{40}$/i;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const addressKey = (address) => 'wallet-check:report-address:' + address.toLowerCase();
const reportKey = (id) => 'wallet-check:report:' + id;
const snapshotKey = (id, snapshotId) => 'wallet-check:snapshot:' + id + ':' + snapshotId;
const refKey = (id, kind, value) => 'wallet-check:ref:' + id + ':' + kind + ':' + value;
const globalRefKey = (value) => 'wallet-check:global-ref:' + value;
const globalRequestKey = (scope, value) => 'wallet-check:global-req:' + scope + ':' + value;
const prepaidHashHeader = 'X-Prepaid-Key-Hash';
const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Access-Control-Allow-Origin': '*' };
const ledger = (env) => env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName);
const reportUrl = (id) => 'https://phantompipe.com' + walletCheckReportPath + id;
const reportJson = (body, status = 200) => Response.json(body, { status, headers });
const reportError = (error, status) => reportJson({ error }, status);
const notFound = () => reportError('not_found', 404);
const isRecoveryPath = (path) => path === walletCheckRecoveryPath || path === walletCheckReportPath;

function snapshotEntry(id, { snapshot_id, block_number, source_date, last_checked_at }) {
  return { snapshot_id, block_number, source_date, last_checked_at,
    url: reportUrl(id) + '?snapshot=' + snapshot_id };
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
    const entry = { id, snapshot_id };
    for (const value of [refs.transaction, refs.receipt]) {
      const normalized = normalizeWalletCheckReference(value);
      if (normalized) {
        kv.put(refKey(id, 'ref', normalized), snapshot_id);
        kv.put(globalRefKey(normalized), { ...entry, buyerScope: refs.buyerScope ?? null });
      }
    }
    const requestId = normalizeWalletCheckReference(refs.requestId);
    if (requestId) {
      kv.put(refKey(id, 'request_id', requestId), snapshot_id);
      if (refs.buyerScope) kv.put(globalRequestKey(refs.buyerScope, requestId), entry);
    }
    kv.put(reportKey(id), { ...latest, snapshots });
  });
}

function selectedSnapshotResponse(kv, entries, includeReportUrl = false) {
  const snapshots = entries.map((entry) => entry && kv.get(snapshotKey(entry.id, entry.snapshot_id)));
  if (snapshots.some((snapshot) => !snapshot)) return notFound();
  const [first] = entries;
  if (entries.some(({ id, snapshot_id }) => id !== first.id || snapshot_id !== first.snapshot_id)) {
    return reportError('snapshot_reference_conflict', 409);
  }
  return reportJson(includeReportUrl ? { ...snapshots[0], report_url: reportUrl(first.id) } : snapshots[0]);
}

function recoverSnapshot(kv, params, keyHash) {
  const refs = params.getAll('ref');
  const requestIds = params.getAll('request_id');
  if (!refs.length && !requestIds.length) return reportError('reference_required', 400);
  const prepaidScope = keyHash && 'prepaid:' + keyHash;
  if (!prepaidScope && !refs.length) return reportError('buyer_scope_required', 400);
  if (refs.length > 1 || requestIds.length > 1) return notFound();
  const entries = [];
  let scope = prepaidScope;
  if (refs.length) {
    const value = normalizeWalletCheckReference(refs[0]);
    const entry = value && kv.get(globalRefKey(value));
    if (!entry || (entry.buyerScope?.startsWith('prepaid:') && entry.buyerScope !== prepaidScope)) return notFound();
    entries.push(entry);
    scope ??= entry.buyerScope;
  }
  if (requestIds.length) {
    const value = normalizeWalletCheckReference(requestIds[0]);
    entries.push(scope && value && kv.get(globalRequestKey(scope, value)));
  }
  return selectedSnapshotResponse(kv, entries, true);
}

export function walletCheckReportResponse(storage, url, request) {
  const { kv } = storage;
  if (url.pathname === walletCheckReportIdPath) {
    const address = url.searchParams.get('address');
    const id = addressPattern.test(address ?? '') && kv.get(addressKey(address));
    return id ? reportJson({ id }) : notFound();
  }
  const params = url.searchParams;
  if (isRecoveryPath(url.pathname)) return recoverSnapshot(kv, params, request.headers.get(prepaidHashHeader));
  const id = url.pathname.slice(walletCheckReportPath.length);
  if (!idPattern.test(id)) return notFound();
  const entries = params.getAll('snapshot').map((snapshot_id) => idPattern.test(snapshot_id) && { id, snapshot_id });
  for (const kind of ['ref', 'request_id']) {
    for (const ref of params.getAll(kind)) {
      const value = normalizeWalletCheckReference(ref);
      const snapshot_id = value && kv.get(refKey(id, kind, value));
      entries.push(snapshot_id && { id, snapshot_id });
    }
  }
  if (entries.length) return selectedSnapshotResponse(kv, entries);
  const report = kv.get(reportKey(id));
  return report ? reportJson(report) : notFound();
}

export async function walletCheckReportUrl(env, address) {
  if (!addressPattern.test(address ?? '')) return;
  const response = await ledger(env).fetch('https://results.internal' + walletCheckReportIdPath + '?' + new URLSearchParams({ address }));
  if (response.ok) return reportUrl((await response.json()).id);
}

export async function handleWalletCheckReport(request, env, path) {
  const recovery = isRecoveryPath(path);
  if (recovery && request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: {
      ...headers, 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization',
    } });
  }
  if (request.method !== 'GET') {
    return Response.json({ error: 'method_not_allowed' }, { status: 405, headers: { ...headers, Allow: recovery ? 'GET, OPTIONS' : 'GET' } });
  }
  if (!recovery && !idPattern.test(path.slice(walletCheckReportPath.length))) return notFound();
  try {
    const keyHash = recovery && await prepaidKeyHash(request.headers.get('Authorization'));
    return await ledger(env).fetch('https://results.internal' + path + new URL(request.url).search,
      keyHash ? { headers: { [prepaidHashHeader]: keyHash } } : undefined);
  } catch {
    return reportError('report_unavailable', 503);
  }
}
