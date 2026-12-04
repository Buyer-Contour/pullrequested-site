# Private outside-payment alerts

Only the `phantompipe-site` Worker (`wrangler.site.toml`) sends alerts. It uses the existing `PAY_PER_CALL_STATE` binding; there is no new binding or Durable Object migration. With `AGENTMAIL_API_KEY` unset, no alert is sent.

## DANE setup

1. Confirm that `dane@phantompipe.com` is the inbox read by DANE's hourly mail check. Both sender inbox ID and recipient default to this address. The [AgentMail send API](https://docs.agentmail.to/api-reference/inboxes/messages/send) documents no restriction on using the sender address as the recipient, but confirm that a test email appears as **received** in the monitored inbox, not just sent. If it doesn't, choose a different AgentMail sending inbox and keep the recipient as `dane@phantompipe.com`. Use an inbox that the key can send from.
2. From the repo root, set the required AgentMail API key at the Wrangler prompt (don't pass it as a command argument):

   ```sh
   npx wrangler secret put AGENTMAIL_API_KEY --config wrangler.site.toml
   ```

   Set any needed overrides at the Wrangler prompts:

   ```sh
   npx wrangler secret put PAYMENT_ALERT_FROM_INBOX --config wrangler.site.toml
   npx wrangler secret put PAYMENT_ALERT_TO --config wrangler.site.toml
   npx wrangler secret put PAYMENT_ALERT_IGNORE_PAYERS --config wrangler.site.toml
   ```

   `PAYMENT_ALERT_FROM_INBOX` is the AgentMail sender inbox ID. `PAYMENT_ALERT_TO` is the private recipient address; leave it unset to use `dane@phantompipe.com`. `PAYMENT_ALERT_IGNORE_PAYERS` is a comma- or whitespace-separated list. DANE's known test wallet is always excluded.
3. Deploy the site Worker with `npx wrangler deploy --config wrangler.site.toml`. The standalone payments Worker (`wrangler.toml`) does not need a deploy or settings change for this.

Alerts are sent for confirmed x402 and MPP payments and prepaid debits on `uk-new-companies` and `rival-changes`, and for newly credited prepaid top-ups. Top-ups aren't evidence of an endpoint call. An event carries the wallet, rail, amount and currency, transaction hash or debit receipt ID, scope and normalized filter (if available), and the Worker commit time. For a prepaid debit, the ledger tracks funding wallets but not which wallet funded each debit; the alert is suppressed if no funder is known or any known funder is excluded. Mixed top-up alerts count only the outside wallets and their amounts.

The existing receipt commits deduplicate delivery attempts. Alerts are asynchronous and best effort: failures log `Payment alert delivery failed` without exposing the payload and without changing the buyer response. A failed alert is not retried; this avoids duplicate emails if AgentMail accepted the alert but its response was lost.
