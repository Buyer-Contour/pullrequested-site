const api = '/api/prepaid/weekly-cap/approval';
const token = location.hash.slice(1);
const byId = (id) => document.getElementById(id);
const write = (id, value) => { byId(id).textContent = value; };
const auth = { Authorization: 'Bearer ' + token };
const timestamp = (value) => value.replace('T', ' ').replace('.000Z', ' UTC');

async function approval(init) {
  const response = await fetch(api, { cache: 'no-store', ...init, headers: { ...init?.headers, ...auth } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.next_step ?? 'Could not load this approval request. Check the original link or try again.');
  return data;
}

function showApproved() {
  byId('payment').hidden = true;
  write('status', 'Approved and funded. Your agent can now use its capped key. Do not send another transfer.');
}

async function load() {
  if (!/^pa_[a-f0-9]{64}$/.test(token)) {
    write('status', 'Open the complete approval link from your agent.');
    return;
  }
  const terms = await approval();
  write('route', terms.route);
  write('rows', terms.expected_rows_per_day ?? 'Not specified');
  write('dedup', terms.dedup_key ?? 'Not specified');
  write('weekly', terms.weekly_cap_usdc + ' USDC');
  write('daily', terms.daily_cap_usdc + ' USDC');
  byId('terms').hidden = false;
  if (terms.approved) return showApproved();

  const deposit = terms.deposit;
  const now = Date.now();
  if (now >= Date.parse(deposit.claim_by)) {
    write('status', 'This request can no longer be claimed. Do not send funds. Ask your agent for a new link if you have not paid.');
    return;
  }
  write('amount', deposit.amount_usdc + ' USDC');
  write('recipient', deposit.pay_to);
  write('asset', deposit.asset);
  write('expires', timestamp(deposit.expires_at));
  write('claim-by', timestamp(deposit.claim_by));
  write('status', 'Review these limits before funding. If you did not expect this request, do not pay.');
  byId('payment').hidden = false;
  function expireTransfer() {
    byId('transfer').hidden = true;
    write('status', 'The transfer window has closed. Do not send funds. If you already paid, confirm that transfer below.');
  }
  const remaining = Date.parse(deposit.expires_at) - now;
  if (remaining <= 0) expireTransfer();
  else setTimeout(() => { if (!byId('payment').hidden) expireTransfer(); }, remaining);
}

byId('claim').addEventListener('submit', async (event) => {
  event.preventDefault();
  byId('confirm').disabled = true;
  write('status', 'Checking your transfer on Base…');
  try {
    await approval({
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tx_hash: byId('tx').value }),
    });
    showApproved();
  } catch (error) {
    write('status', error.message);
  } finally {
    byId('confirm').disabled = false;
  }
});

load().catch((error) => write('status', error.message));
