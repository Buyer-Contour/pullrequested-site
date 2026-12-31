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

function renderTerms(terms) {
  write('route', terms.route);
  write('rows', terms.expected_rows_per_day ?? 'Not specified');
  write('dedup', terms.dedup_key ?? 'Not specified');
  write('weekly', terms.weekly_cap_usdc + ' USDC');
  write('daily', terms.daily_cap_usdc + ' USDC');
  write('max-per-call', terms.max_price_per_call_usdc ? terms.max_price_per_call_usdc + ' USDC' : 'No separate limit');
  write('spend-expiry', terms.expires_at ? timestamp(terms.expires_at) : 'No spend expiry');
  write('balance', (terms.balance_usdc ?? '0') + ' USDC');
  const showDeadline = Boolean(terms.decision_deadline);
  byId('decision-label').hidden = !showDeadline;
  byId('decision-deadline').hidden = !showDeadline;
  if (showDeadline) write('decision-deadline', timestamp(terms.decision_deadline));
  if (terms.refund?.timing) write('refund-timing', terms.refund.timing);
  byId('terms').hidden = false;
}

function showApproved(terms) {
  renderTerms(terms);
  byId('payment').hidden = true;
  byId('expiry-choice').hidden = true;
  byId('refund-receipt').hidden = true;

  if (terms.expiry_state === 'awaiting_decision') {
    write('choice-deadline', timestamp(terms.decision_deadline));
    write('choice-balance', (terms.balance_usdc ?? '0') + ' USDC');
    byId('expiry-choice').hidden = false;
    write('status', 'Spending has expired. Choose below to renew or refund unused credit before the deadline.');
    return;
  }
  if (terms.expiry_state === 'refunded' || terms.expiry_state === 'auto_refunded') {
    const ids = (terms.expiry_refunds ?? []).map((item) => item.request_id + ' (' + item.amount_usdc + ' USDC to ' + item.refund_address + ')');
    write('refund-receipt-text', (terms.expiry_state === 'auto_refunded'
      ? 'The 24-hour decision window closed, so unused credit was automatically queued for refund: '
      : 'Unused credit is queued for refund to the original funding wallet: ') + (ids.join(', ') || 'queued') + '. Refunds arrive within 48 hours.');
    byId('refund-receipt').hidden = false;
    write('status', terms.expiry_state === 'auto_refunded'
      ? 'Expired and automatically queued for refund.'
      : 'Expired and queued for refund.');
    return;
  }
  if (terms.expiry_state === 'expired') {
    write('status', 'Spending has expired with no remaining credit.');
    return;
  }
  write('status', 'Approved and funded. Your agent can now use its capped key. Do not send another transfer.');
}

async function load() {
  if (!/^pa_[a-f0-9]{64}$/.test(token)) {
    write('status', 'Open the complete approval link from your agent.');
    return;
  }
  const terms = await approval();
  renderTerms(terms);
  if (terms.approved) return showApproved(terms);

  const deposit = terms.deposit;
  const now = Date.now();
  if (now >= Date.parse(deposit.claim_by)) {
    write('status', 'This request can no longer be claimed. Do not send funds. Ask your agent for a new link if you have not paid.');
    return;
  }
  write('amount', deposit.amount_usdc + ' USDC');
  write('recipient', deposit.pay_to);
  write('asset', deposit.asset);
  const sendBy = Date.parse(deposit.expires_at);
  write('expires', timestamp(deposit.expires_at));
  write('claim-by', timestamp(deposit.claim_by));
  write('status', 'Review these limits before funding. If you did not expect this request, do not pay.');
  byId('payment').hidden = false;
  function expireTransfer() {
    byId('transfer').hidden = true;
    write('status', 'The transfer window has closed. Do not send funds. If you already paid, confirm that transfer below.');
  }
  const remaining = sendBy - now;
  if (remaining <= 0) expireTransfer();
  else setTimeout(() => { if (!byId('payment').hidden) expireTransfer(); }, remaining);
}

async function submitExpiryAction(action) {
  byId('renew-btn').disabled = true;
  byId('refund-btn').disabled = true;
  write('status', action === 'renew' ? 'Renewing spend cap…' : 'Queueing refund to the original funding wallet…');
  try {
    const updated = await approval({
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    showApproved(updated);
  } catch (error) {
    write('status', error.message);
  } finally {
    byId('renew-btn').disabled = false;
    byId('refund-btn').disabled = false;
  }
}

byId('renew-btn').addEventListener('click', () => submitExpiryAction('renew'));
byId('refund-btn').addEventListener('click', () => submitExpiryAction('refund'));

byId('claim').addEventListener('submit', async (event) => {
  event.preventDefault();
  byId('confirm').disabled = true;
  write('status', 'Checking your transfer on Base…');
  try {
    const updated = await approval({
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tx_hash: byId('tx').value }),
    });
    showApproved(updated);
  } catch (error) {
    write('status', error.message);
  } finally {
    byId('confirm').disabled = false;
  }
});

load().catch((error) => write('status', error.message));
