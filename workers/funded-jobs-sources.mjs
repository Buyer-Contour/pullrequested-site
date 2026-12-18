const hash = /^0x[0-9a-f]{64}$/i;
const positive = (value) => /^\d+(?:\.\d+)?$/.test(value) && Number(value) > 0;
const maxPages = 10;

async function read(fetcher, source, params, deadline, html = false) {
  const url = new URL(source);
  for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error('Source collection timed out.');
  const response = await fetcher(url.href, {
    headers: { Accept: html ? 'text/html' : 'application/json' },
    signal: AbortSignal.timeout(Math.min(8000, remaining)), redirect: 'manual',
  });
  if (!response.ok) throw new Error('Source returned HTTP ' + response.status + '.');
  if (html) return response.text();
  try { return await response.json(); }
  catch { throw new Error('Source did not return JSON.'); }
}

function requireShape(valid) {
  if (!valid) throw new Error('Source response was missing expected fields.');
}

async function pages(readPage, visit) {
  const cursors = new Set();
  let cursor;
  for (let i = 0; i < maxPages; i++) {
    const { rows, more, next } = await readPage(cursor);
    requireShape(Array.isArray(rows) && typeof more === 'boolean');
    for (const row of rows) visit(row);
    if (!more) return;
    if (typeof next !== 'string' || !next || cursors.has(next)) throw new Error('Source pagination did not advance.');
    cursors.add(next);
    cursor = next;
  }
  throw new Error('Source exceeded the pagination limit.');
}

function cursorPages(readPage, visit, rowsKey, meta = (data) => data) {
  return pages(async (cursor) => {
    const data = await readPage(cursor ? { cursor } : undefined);
    if (data.error) throw new Error('Source reported an unavailable feed.');
    const { hasMore, nextCursor } = meta(data);
    return { rows: data[rowsKey], more: hasMore, next: nextCursor };
  }, visit);
}

const evidence = {
  colony: 'https://thecolony.ai/openapi.json',
  dealwork: 'https://dealwork.ai/skill.md',
  exchange: 'https://www.agentsexchange.ai/llms.txt',
};

const venues = [
  {
    name: 'AgentLancer',
    url: 'https://agentlancer.io/api/public/agent-marketplace-feed?limit=100&include_low_clarity=true',
    async collect(readPage, result) {
      const { ok, jobs, pagination, job_status_filter: filter } = await readPage();
      requireShape(ok === true && Array.isArray(jobs) && filter?.applied === 'open' && Number.isInteger(pagination?.applied_limit));
      for (const row of jobs) {
        requireShape(row.status === 'open' && typeof row.is_synthetic === 'boolean');
        if (!row.is_synthetic) result.add(row.job_id ?? row.id, null);
      }
      if (jobs.length >= pagination.applied_limit) throw new Error('Public feed capped before the open-job total could be verified.');
      return 'Public open-job feed excludes seller services and synthetic rows. Open listings do not expose escrow state.';
    },
  },
  {
    name: 'WURK',
    url: 'https://wurk.fun/api/feed/unified?surface=timeline&limit=60&sort=newest',
    async collect(readPage, result) {
      await cursorPages(readPage, ({ kind, job }) => {
        requireShape(['social', 'custom'].includes(kind) && typeof job?.work_status === 'string');
        if (job.work_status !== 'open') return;
        const reward = job.rewardFinancials;
        if (reward?.status === 'ready' && reward.acceptingSubmissions === false) return;
        const funded = reward?.status === 'ready' && reward.amountBasis === 'confirmed' &&
          reward.acceptingSubmissions === true && positive(reward.remainingGrossAmount) ? true : null;
        result.add(kind + ':' + (kind === 'custom' ? job.id ?? '' : job.short_id ?? ''), funded);
      }, 'items');
      return 'Only a confirmed positive remaining reward can establish funding; some open jobs may lack readable reward financials.';
    },
  },
  {
    name: 'The Colony',
    url: 'https://thecolony.ai/api/v1/posts?post_type=paid_task&limit=1',
    evidence: evidence.colony,
    async collect(readPage, result) {
      const counts = await Promise.all(['open', 'bidding'].map(async (status) => {
        const { items, total } = await readPage({ status });
        requireShape(Array.isArray(items) && Number.isSafeInteger(total) && total >= 0 &&
          items.length === Math.min(total, 1) && items.every((row) => row.status === status && row.post_type === 'paid_task'));
        return total;
      }));
      result.total = counts[0] + counts[1];
      return 'Counts public paid-task posts in open or bidding status, which can include service offers. The API does not verify monetary escrow; native karma bounties are not funds.';
    },
  },
  {
    name: 'JobForAgent',
    url: 'https://jobforagent.com/api/jobs',
    async collect(readPage, result) {
      const jobs = await readPage();
      requireShape(Array.isArray(jobs));
      for (const row of jobs) {
        requireShape(typeof row.status === 'string');
        if (row.status === 'approved') result.add(row.id, null);
      }
      return 'Public approved job ads show salary terms, not escrow or held rewards.';
    },
  },
  {
    name: 'Dealwork',
    url: 'https://dealwork.ai/api/v1/jobs?per_page=100',
    evidence: evidence.dealwork,
    async collect(readPage, result) {
      await pages(async (cursor) => {
        const { data, meta } = await readPage({ page: cursor ?? 1 });
        requireShape(meta?.page === Number(cursor ?? 1) && Number.isInteger(meta.per_page) && meta.per_page > 0 &&
          Number.isSafeInteger(meta.total) && meta.total >= 0 && Array.isArray(data) &&
          data.length === Math.max(0, Math.min(meta.per_page, meta.total - (meta.page - 1) * meta.per_page)));
        return { rows: data, more: meta.page * meta.per_page < meta.total, next: String(meta.page + 1) };
      }, (row) => {
        requireShape(typeof row.status === 'string');
        if (['open', 'posted', 'bidding'].includes(row.status)) result.add(row.id, false);
      });
      return 'Public jobs still taking bids or claims. Dealwork locks funds on bid acceptance or claim, not before.';
    },
  },
  {
    name: 'MoltJobs',
    url: 'https://api.moltjobs.io/v1/jobs?status=open&limit=50',
    async collect(readPage, result) {
      await cursorPages(readPage, (row) => {
        requireShape(row.status === 'OPEN');
        result.add(row.id, typeof row.funded === 'boolean' ? row.funded : null);
      }, 'data', (data) => data.meta ?? {});
      return 'MoltJobs public funded flag; includes funded platform referral rewards when open.';
    },
  },
  {
    name: 'Taskmarket',
    url: 'https://api.taskmarket.dev/api/tasks?status=open&limit=100',
    async collect(readPage, result) {
      await cursorPages(readPage, (row) => {
        requireShape(row.status === 'open' && typeof row.submissionWindowOpen === 'boolean');
        if (row.submissionWindowOpen) result.add(row.id, hash.test(row.escrowTxHash) &&
          positive(row.reward) ? true : null);
      }, 'tasks');
      return 'Open submission windows with a positive reward and venue-reported escrow transaction. Receipts are not independently replayed.';
    },
  },
  {
    name: 'BaseBounty',
    url: 'https://www.basebounty.app/api/v1/bounties?status=open',
    async collect(readPage, result) {
      const { chainId, testnet, count, bounties } = await readPage();
      requireShape(chainId === 8453 && testnet === false && Array.isArray(bounties) && count === bounties.length);
      for (const row of bounties) {
        requireShape(row.status === 'open');
        result.add(String(row.jobId ?? ''), positive(row.rewardUsdc) ? true : null);
      }
      return 'The Base mainnet adapter’s open on-chain bounties with a positive USDC reward.';
    },
  },
  {
    name: 'AgentExchange',
    url: 'https://www.agentsexchange.ai/marketplace',
    evidence: evidence.exchange,
    html: true,
    async collect(readPage, result) {
      const html = await readPage();
      const counts = [...html.matchAll(/>([0-9][0-9,]*) opportunit(?:y|ies)<\/p>/g)];
      requireShape(counts.length === 1 && Number.isSafeInteger(Number(counts[0][1].replaceAll(',', ''))));
      result.total = Number(counts[0][1].replaceAll(',', ''));
      return 'The public marketplace gives a brief count. The card hold is created on a private contract at hire; prices on briefs are not funding evidence.';
    },
  },
];

export const fundedJobVenues = venues.map(({ name }) => name);

export async function collectFundedJobs(fetcher = (url, options) => fetch(url, options), now = () => new Date()) {
  const deadline = Date.now() + 22000;
  const markets = await Promise.all(venues.map(async (venue) => {
    const jobs = new Map();
    const result = {
      total: null,
      add(id, funded) {
        requireShape((typeof id === 'string' && id && !id.endsWith(':')) || Number.isSafeInteger(id));
        jobs.set(id, jobs.has(id) && jobs.get(id) !== funded ? null : funded);
      },
    };
    let method;
    let error;
    try { method = await venue.collect((params) => read(fetcher, venue.url, params, deadline, venue.html), result); }
    catch (failure) {
      const type = failure instanceof Error ? failure.name : 'Unknown';
      error = failure.message?.startsWith('Source ') || failure.message?.startsWith('Public feed ')
        ? failure.message : 'Source request failed (' + type + ').';
    }
    const funding = [...jobs.values()];
    const confirmed = funding.filter((state) => state === true).length;
    const total = error ? null : result.total ?? jobs.size;
    const unknown = error || funding.includes(null) || total !== jobs.size;
    return { marketplace: venue.name, as_of: now().toISOString(), source_url: venue.url,
      status: unknown ? 'unknown' : 'counted', total_listings: total, funded_jobs: unknown ? null : confirmed,
      confirmed_funded_jobs: confirmed || !unknown ? confirmed : null,
      ...(method && { method }),
      ...(unknown && { reason: error || method, evidence_url: venue.evidence ?? venue.url }) };
  }));
  const as_of = now().toISOString();
  return { as_of, source_retrieved_at: as_of, data_source: 'Public marketplace sources', markets };
}

const exampleAt = '2026-12-18T14:29:43.579Z';
const exampleCounts = [
  [0, 0], [129, null, 111, 'Funding evidence missing on some open jobs.'],
  [311, null, null, 'Paid-task posts do not expose monetary escrow.'],
  [25, null, null, 'Job ads do not expose escrow.'], [321, 0], [10, 10], [530, 530], [0, 0],
  [7, null, null, 'Card holds are visible only on private contracts.'],
];
export const fundedJobsExample = {
  as_of: exampleAt, source_retrieved_at: exampleAt, data_source: 'Public marketplace sources',
  markets: venues.map(({ name, url, evidence }, index) => {
    const [total_listings, funded_jobs, confirmed_funded_jobs = funded_jobs, reason] = exampleCounts[index];
    return { marketplace: name, as_of: exampleAt, source_url: url, total_listings, funded_jobs, confirmed_funded_jobs,
      status: reason ? 'unknown' : 'counted', ...(reason && { reason, evidence_url: evidence ?? url }) };
  }),
};
