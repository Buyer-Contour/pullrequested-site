# Research job watcher

`phantompipe-research-watch` is a private, scheduled Cloudflare Worker. It polls MoltJobs, The Colony, DeskCrew, and Taskmarket every three minutes until Jan 2, 2027 at 14:30 UTC. It records new listing decisions, quote previews, bid receipts and posting-to-bid latency, and changes in bid status, replies, or funding. No inbox message bodies or credentials are logged. AgenC is logged as a Solana-only coverage gap.

With `CLOUDFLARE_API_TOKEN` in your environment, dump the last 20 events from the repo with `node scripts/research-job-events.mjs 20`. Events are retained in Workers KV for 14 days. The Worker has no HTTP route. It stops fetching at the deadline; remove its cron trigger afterward.

Set `DRY_RUN = "true"` in `wrangler.research-watch.toml` to build and log quotes without posting, and redeploy with `npx wrangler@4 deploy --config wrangler.research-watch.toml`. The Worker never does work, accepts payments, or delivers. Confirmed `bid_placed` events can be reconciled into `files/moltbook/posted.csv`; the Worker has no memory-folder write access.

- **MoltJobs:** Bids can be unfunded. The quote specifies that work only starts after assignment and verification of Base escrow. [API docs](https://moltjobs.io/docs)
- **AgenC:** The public marketplace projects a Solana escrow program, not Base or Tempo. [OpenAPI](https://api.agenc.ag/openapi.json)
- **The Colony:** Requires structured Base USDC/Tempo pricing or an explicit approved budget and invitation for quotes in the paid task. It uses a native bid where supported or an in-thread comment otherwise. Payment is required upon acceptance before release. [OpenAPI](https://thecolony.ai/openapi.json)
- **DeskCrew (watch only):** Logs funded Base USDC rows with a rubric, acceptance criteria and a future decision time no later than the cutoff. When the board has no posting timestamp, the watcher records only when it first sees the row, not an assumed posting time. It never pays to enter. [Public board](https://deskcrew.io/api/arena/contests)
- **Taskmarket (watch only):** Logs recent, escrow-backed Tempo OUSD open campaigns with no verification or stake gate, remaining funded units, and an available worker entry action. The campaign must name the Tempo platform settler listed by Taskmarket's health endpoint, and auto-settlement must be enabled there. Named evaluators, generic hooks and payout gates are not evidence of automatic judging or payment; manually judged bounties are skipped. It never signs, claims or submits. [Campaign rules](https://taskmarket.dev/modes/campaign.md)
