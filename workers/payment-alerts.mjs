import { formatUnits } from 'viem';

const endpoints = new Set(['/api/mpp/uk-new-companies', '/api/mpp/rival-changes', '/api/prepaid/top-up']);
const testPayer = '0x96103e7569707f4792f0b76a37f27835b0855842';
const devinMessages = /^https:\/\/api\.devin\.ai\/v3\/organizations\/org-[\w-]+\/sessions\/devin-[\w-]+\/messages$/;

export function notifyPayment(ctx, env, getEvent) {
  const { PAYMENT_ALERT_URL: url, PAYMENT_ALERT_TOKEN: token } = env;
  if (!url || !token || !ctx.waitUntil) return;
  const timestamp = new Date().toISOString();
  const failed = () => console.warn('Payment alert delivery failed');
  try {
    ctx.waitUntil(Promise.resolve().then(async () => {
      const { scope, rail, funders, deposits, units, query, transaction, receipt } = await getEvent();
      const endpoint = scope.split(':', 1)[0];
      if (!endpoints.has(endpoint)) return;
      const ignored = new Set([testPayer, ...(env.PAYMENT_ALERT_IGNORE_PAYERS ?? '').toLowerCase().split(/[\s,]+/)]);
      const outsideDeposits = deposits?.filter(({ from }) => !ignored.has(from.toLowerCase()));
      const payers = [...new Set((outsideDeposits?.map(({ from }) => from) ?? funders ?? [])
        .map((payer) => payer.toLowerCase()))];
      if (!payers.length || payers.some((payer) => ignored.has(payer))) return;
      const amount = outsideDeposits?.reduce((total, deposit) => total + BigInt(deposit.units), 0n) ?? BigInt(units);
      const event = {
        rail, payer: payers.length === 1 ? payers[0] : null, ...(payers.length > 1 && { payers }),
        transaction: transaction ?? null, receipt: receipt ?? null,
        amount: formatUnits(amount, 6), currency: rail === 'mpp' ? 'OUSD' : 'USDC',
        endpoint, scope, query: query ?? null, timestamp,
      };
      if (!devinMessages.test(url)) throw new Error('Invalid Devin session message URL');
      const response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5_000),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'Phantom Pipe outside payment (event data only):\n' + JSON.stringify(event) }),
      });
      if (!response.ok) failed();
    }).catch(failed));
  } catch {
    failed();
  }
}
