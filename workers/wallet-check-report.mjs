import { payPerCallLedgerName } from './prepaid.mjs';

export const walletCheckReportPath = '/r/wallet-check/';
export const walletCheckReportIdPath = '/wallet-check-report-id';
const addressPattern = /^0x[0-9a-f]{40}$/i;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const addressKey = (address) => 'wallet-check:report-address:' + address.toLowerCase();
const reportKey = (id) => 'wallet-check:report:' + id;
const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const ledger = (env) => env.PAY_PER_CALL_STATE.getByName(payPerCallLedgerName);

export function saveWalletCheckReport(storage, result, time = Date.now()) {
  if (!addressPattern.test(result?.address ?? '')) return;
  const { address, chain, block_number, source_date, source_retrieved_at, is_contract, nonce,
    eth_balance, usdc_balance, erc8004_registered, basescan_url, gaps } = result;
  const last_checked_at = new Date(time).toISOString();
  storage.transactionSync(() => {
    const { kv } = storage;
    const key = addressKey(address);
    const previousId = kv.get(key);
    const id = previousId ?? crypto.randomUUID();
    const previous = previousId && kv.get(reportKey(id));
    if (previous && (previous.block_number > block_number || previous.last_checked_at > last_checked_at)) return;
    if (!previousId) kv.put(key, id);
    kv.put(reportKey(id), { address, chain, last_checked_at, block_number, source_date, source_retrieved_at,
      is_contract, nonce, eth_balance, usdc_balance, erc8004_registered, basescan_url, gaps });
  });
}

export function walletCheckReportResponse(storage, url) {
  if (url.pathname === walletCheckReportIdPath) {
    const address = url.searchParams.get('address');
    const id = addressPattern.test(address ?? '') && storage.kv.get(addressKey(address));
    return id ? Response.json({ id }, { headers }) : Response.json({ error: 'not_found' }, { status: 404, headers });
  }
  const id = url.pathname.slice(walletCheckReportPath.length);
  const report = idPattern.test(id) && storage.kv.get(reportKey(id));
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
    return await ledger(env).fetch('https://results.internal' + path);
  } catch {
    return Response.json({ error: 'report_unavailable' }, { status: 503, headers });
  }
}
