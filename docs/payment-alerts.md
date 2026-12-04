# Private outside-payment alerts

Only the `phantompipe-site` Worker (`wrangler.site.toml`) sends alerts. It uses the existing `PAY_PER_CALL_STATE` binding; there is no new binding or Durable Object migration. With either required secret unset, no alert is sent.

## DANE setup

1. Obtain the organization ID (`org-…`) and the current Devin session ID (`devin-…`) for **Phantom Product Bot** (`bot-f13bd3adaeb34ef9becb50d114ae782c`). Use that Bot's session, not the Bot ID and not an unrelated session. The [Devin v3 session messages API](https://docs.devin.ai/api-reference/v3/sessions/post-organizations-sessions-messages) does not take a Bot ID. If the session is replaced, update the destination; suspended sessions are resumed automatically.
2. Provision a Devin service-user token with organization-level `ManageOrgSessions`. DANE should enter the values at the prompts, not as command arguments:

   ```sh
   npx wrangler secret put PAYMENT_ALERT_URL --config wrangler.site.toml
   npx wrangler secret put PAYMENT_ALERT_TOKEN --config wrangler.site.toml
   ```

   The URL must be `https://api.devin.ai/v3/organizations/org-…/sessions/devin-…/messages`. The token goes in `PAYMENT_ALERT_TOKEN`. To exclude extra wallets, optionally set `PAYMENT_ALERT_IGNORE_PAYERS` to a comma- or whitespace-separated list using `npx wrangler secret put PAYMENT_ALERT_IGNORE_PAYERS --config wrangler.site.toml`. DANE's known test wallet is always excluded.
3. Deploy the site Worker with `npx wrangler deploy --config wrangler.site.toml`. The standalone payments Worker (`wrangler.toml`) does not need a deploy or settings change for this.

Alerts are sent for confirmed x402 and MPP payments and prepaid debits on `uk-new-companies` and `rival-changes`, and for newly credited prepaid top-ups. Top-ups aren't evidence of an endpoint call. An event carries the wallet, rail, amount and currency, transaction hash or debit receipt ID, scope and normalized filter (if available), and the Worker commit time. For a prepaid debit, the ledger tracks funding wallets but not which wallet funded each debit; the alert is suppressed if no funder is known or any known funder is excluded. Mixed top-up alerts count only the outside wallets and their amounts.

The existing receipt commits deduplicate delivery attempts. Alerts are asynchronous and best effort: failures log `Payment alert delivery failed` without exposing the payload and without changing the buyer response. A failed alert is not retried; this avoids duplicate messages if Devin accepted an alert but its response was lost.
