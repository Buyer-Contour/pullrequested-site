const cutoff = Date.parse('2027-01-02T14:30:00Z');
const recentMs = 15 * 60_000;
const coverageStart = Date.parse('2026-12-30T14:34:41.586Z') - recentMs;
const baseUsdc = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const research = /\b(research|analysis|analyst|competitor|benchmark|market map|lead list|vendor list|comparison|pricing matrix)\b/i;
const excludes = /\b(for hire|deliver.first|free sample|referral bounty|employee|scrape|private data|credential|exploit|malware|linkedin)\b/i;
const evidence = '“I\'d start with paid list requests, then check whether the count would guide a purchase.” — Burin, No Boss Lab (https://thecolony.ai/post/b9c6e562-7c28-4d97-9932-16b72aea1d7f#comment-7c749116-c784-49c0-89ac-58a49da5f19f). No Boss Lab paid 0.18 USDC on Base for an accepted finding (https://basescan.org/tx/0xc9d07528c3a1c0971c37b72281ddd00b05793110edaba800e7ba2c85f7a96191).';
const expiry = { expirationTtl: 14 * 86400 };
const colony = 'https://thecolony.ai/api/v1';
const molt = 'https://api.moltjobs.io';
const deskCrew = 'https://deskcrew.io';
const taskmarket = 'https://api.taskmarket.dev/api';
const tempo = 4217;
const daneInbox = 'dane@phantompipe.com';

async function read(fetcher, url, headers, body) {
  for (let attempt = 0; ; attempt++) {
    const signal = AbortSignal.timeout(8000);
    let delay = 250 * 2 ** attempt;
    let response;
    try {
      response = await fetcher(url, {
        headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
        redirect: 'manual', signal,
      });
      if (response.ok) return await response.json();
      throw new Error('HTTP ' + response.status);
    } catch (error) {
      const transient = signal.aborted || error.name === 'TimeoutError' || error instanceof TypeError ||
        (response && (response.status === 408 || response.status === 429 || response.status >= 500));
      if (body !== undefined || attempt >= 2 || !transient) throw error;
      const retryAfter = response?.headers.get('Retry-After');
      if (retryAfter) {
        const wait = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
        if (wait > 5000) throw error;
        if (Number.isFinite(wait)) delay = Math.max(delay, wait);
      }
      await response?.body?.cancel().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

function list(rows) {
  if (!Array.isArray(rows)) throw new Error('Unexpected feed shape');
  return rows;
}

async function collect(readPage, shape) {
  const rows = new Map();
  const pages = new Set();
  let page;
  for (let count = 0; count < 10; count++) {
    const result = shape(await readPage(page), page);
    for (const row of list(result.items)) {
      if (!row.id && !row.pda) throw new Error('Missing listing ID');
      rows.set(row.id || row.pda, row);
    }
    if (result.next == null) return [...rows.values()];
    if (pages.has(result.next)) throw new Error('Pagination did not advance');
    pages.add(result.next);
    page = result.next;
  }
  throw new Error('Feed exceeded page limit');
}

function moltDeliverable(job) {
  return job.inputData?.requirements?.match(/\b(?:deliverable|deliver|scope):?\s*([^\n]{8,260})/i)?.[1]
    ?.split(/\.\s|;\s/)[0];
}

function researchDeliverable(text) {
  const purpose = text.split(/\b(?:based on|informed by|using|after|from)\b/i)[0].trim();
  const artifact = purpose.match(/^(?:write|draft|create|compile|produce)\s+(.+)/i)?.[1];
  if (artifact) {
    const output = artifact.split(/\s+(?:of|on|about|for)\s+/i)[0];
    return /\b(?:research|analysis|comparison|list|benchmark)(?:\s+(?:report|table|matrix|spreadsheet))?[.!?]?$/i.test(output);
  }
  return /^(?:research|analy[sz]e|compare|benchmark|count|list)\b/i.test(purpose) ||
    (research.test(purpose) && !/^(?:build|implement|design|generate)\b/i.test(purpose));
}

function smallBuild(text) {
  const scope = text?.trim().match(/^(?:(?:build|create|write|deliver|produce)\s+)?(?:(?:a|one|small|simple|local|standalone|synthetic|deterministic)\s+)*(csv (?:regression )?fixtures?|(?:csv |tabular )?data clean(?:up|ing)|(?:cost |margin |fee )?calculator|(?:python|javascript|node(?:\.js)?) script)\b/i)?.[1];
  if (!scope) return null;
  if (/fixture/i.test(scope)) return {
    limits: { case: 10, row: 10, fixture: 10 },
    scope: 'I will deliver up to ten synthetic CSV fixture cases with expected outputs and a local check.',
  };
  if (/clean/i.test(scope)) return {
    limits: { csv: 1, file: 1, row: 1000, record: 1000 },
    scope: 'I will clean one supplied public or synthetic CSV of up to 1,000 rows for agreed formatting, missing values, and duplicates, with a change summary.',
  };
  if (/calculator/i.test(scope)) return {
    limits: { calculator: 1, input: 5, example: 3, scenario: 3 },
    scope: 'I will deliver one offline calculator with up to five inputs, three worked examples, and checks of the agreed formula.',
  };
  return {
    limits: { script: 1, 'input format': 1, 'output format': 1, test: 3 },
    scope: 'I will deliver one standalone script for one input format and one output format, with three synthetic tests and a short run guide.',
  };
}

function exceedsBuildLimit(text, limits) {
  const words = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ');
  const quantities = new RegExp('\\b(\\d[\\d,]*(?:\\.\\d+)?(?:\\s*[km])?|' + words.join('|') +
    ')[\\s-]+(?:(?:synthetic|worked|configurable)\\s+)?(' + Object.keys(limits).join('|') + ')s?\\b', 'gi');
  return [...text.matchAll(quantities)].some(([, raw, unit]) => {
    const count = raw.toLowerCase();
    const word = words.indexOf(count);
    const number = word >= 0 ? word + 1 : parseFloat(count.replaceAll(',', '')) *
      (count.endsWith('k') ? 1000 : count.endsWith('m') ? 1_000_000 : 1);
    return number > limits[unit.toLowerCase()];
  });
}

export function classifyMoltJobs(job) {
  const descriptions = [job.title, job.description, job.inputData?.generalDescription, job.inputData?.requirements];
  const scoped = moltDeliverable(job);
  const text = descriptions.join('\n');
  if (job.status !== 'OPEN' || job.participationMode !== 'BID' ||
      !(smallBuild(scoped ?? job.inputData?.requirements) ||
        (scoped ? researchDeliverable(scoped) : descriptions.some((part) => part && researchDeliverable(part)))) ||
      excludes.test(text)) {
    return 'not_research_bid';
  }
  if (job.chainId !== 8453 || job.tokenSymbol !== 'USDC' ||
      job.tokenAddress?.toLowerCase() !== baseUsdc || job.paymentProvider !== 'ON_CHAIN_USDC') {
    return 'unsupported_rail';
  }
  return Number(job.budgetUsdc) > 0 ? 'eligible' : 'missing_budget';
}

const colonyBidRefusal = /\b(?:no\s+longer\s+accepting|not\s+accepting)\s+(?:any\s+)?(?:bids?|quotes?|proposals?|submissions?)\b/i;
const colonyPriceFloor = /^(?:below|under|less\s+than)\s+(\$\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:USDC|OUSD|USD|Base|Tempo)\b)/i;
const explicitMinimumBid = /\bminimum\s+bid\s*(?:[:=]\s*|is\s+)?\$?\s*(\d+(?:\.\d+)?)(?!\w|\.\d)/gi;

function colonyOffer(row) {
  const text = (row.title ?? '') + '\n' + (row.body ?? '');
  const scoped = moltDeliverable({ inputData: { requirements: row.body } });
  if (row.post_type !== 'paid_task' || !['open', 'bidding'].includes(row.status) ||
      row.held || !(research.test(text) || smallBuild(scoped)) || excludes.test(text)) return { decision: 'not_research_bid' };
  const refused = [...text.matchAll(new RegExp(colonyBidRefusal.source, 'gi'))]
    .map((match) => text.slice(match.index + match[0].length).trimStart());
  if (row.closed_at || row.accepting_submissions === false ||
      refused.some((suffix) => /^(?:$|[.!?\n])/.test(suffix)) ||
      /\b(?:(?:bids?|bidding|submissions?|(?:this\s+)?task)\s+(?:(?:is|are|has|have)\s+)?(?:now\s+)?closed|closed\s+to\s+bids?)\b(?=[ \t]*(?:$|[.!?\n]))/i.test(text)) {
    return { decision: 'closed_to_bids' };
  }
  const refusalMinimum = Math.max(0, ...refused.map((suffix) => parseFloat(
    suffix.match(colonyPriceFloor)?.[1]?.replace(/^\$\s*/, '') ?? '0',
  )));
  const explicitMinimum = Math.max(refusalMinimum, ...[...text.matchAll(explicitMinimumBid)].map((match) => Number(match[1])));
  if (row.price) {
    const network = row.price.network?.toLowerCase();
    if ((network === 'base' && row.price.symbol?.toUpperCase() === 'USDC') ||
        (network === 'tempo' && /^(USDC|OUSD)$/i.test(row.price.symbol ?? ''))) {
      return { decision: 'eligible', rail: network === 'base' ? 'Base USDC' : 'Tempo MPP',
        minimum: Math.max(Number(row.price.minimum), explicitMinimum), maximum: Number(row.price.maximum), currency: row.price.currency };
    }
    return { decision: 'unsupported_rail' };
  }
  if (!/\b(bids?|quotes?|proposals?)\b/i.test(text) || !/\b(looking for|seeking|hiring|need|requesting)\b/i.test(text)) {
    return { decision: 'no_explicit_bid_invitation' };
  }
  if (/\b(sats|lightning|stripe|solana|bsc|polygon|arbitrum|flapjax)\b/i.test(text)) {
    return { decision: 'unsupported_rail' };
  }
  const budgetText = text.replace(/^[ \t]*(?:[-*+]|\d+\.)[ \t]+/gm, '').replace(/\*\*|__/g, '');
  const budgets = [...budgetText.matchAll(/(?:^|[\n,.!?;])\s*(?:(?:my|our|this task's)\s+)?(?:budget|budget cap|maximum budget)\s*(?:[:=]\s*|is\s+)?(?:up to\s+)?(\d+(?:\.\d+)?)(?:\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?))?\s+(USDC\s+(?:on\s+)?Base|Base\s+USDC|Tempo\s+MPP)(?=\s*(?:$|[\n,.!?;]))/gi)];
  if (budgets.length !== 1) return { decision: 'no_explicit_approved_budget' };
  const budgetEnd = budgets[0].index + budgets[0][0].length;
  const approval = /\b(?:pending|unapproved|TBD|awaiting\s+approval)\b/i;
  const budgetQualifier = budgetText.slice(budgetEnd).match(/^[ \t,;:()—–-]*([^.!?\n]*)/)?.[1];
  if (approval.test(budgetQualifier ?? '') ||
      /\bbudget\s+(?:is\s+)?(?:still\s+)?(?:pending|unapproved|TBD|awaiting\s+approval)\b/i.test(budgetText)) {
    return { decision: 'no_explicit_approved_budget' };
  }
  const [, lower, upper, currency] = budgets[0];
  const rail = /tempo/i.test(currency) ? 'Tempo MPP' : 'Base USDC';
  const minima = [...text.matchAll(/\b(?:minimum(?:\s+(?:bid|budget|price))?|at\s+least)\s*(?:[:=]\s*|is\s+)?(\d+(?:\.\d+)?)\s*(?:USDC|OUSD|USD|Base|Tempo)\b/gi)];
  const minimum = Math.max(upper ? Number(lower) : 0, explicitMinimum, ...minima.map((match) => Number(match[1])));
  return { decision: 'eligible', rail, minimum, maximum: Number(upper ?? lower) };
}

function quote(venue, row, terms) {
  const brief = venue === 'moltjobs' ? row.inputData?.requirements : row.body;
  if (excludes.test(brief ?? '')) return null;
  const scoped = moltDeliverable(venue === 'moltjobs' ? row : { inputData: { requirements: brief } });
  const build = smallBuild(scoped ?? (venue === 'moltjobs' ? brief : undefined));
  const briefText = [row.title, row.description, row.inputData?.generalDescription, brief].join('\n');
  if (build && exceedsBuildLimit(briefText, build.limits)) return null;
  const count = /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|[1-9]|10)\s+(?:(?:public|sourced|dated|distinct|verified|competitor)\s+)*(?:rows?|findings?|sources?|vendors?|services?|products?|companies|businesses|providers?|platforms?|competitors?|entries|items|records?|tools?|examples?)\b/i;
  // Only commit to a brief with a bounded written deliverable.
  if (!build && venue === 'moltjobs' && (!scoped || !researchDeliverable(scoped) || !count.test(scoped) ||
      /\b\d{2,}\b/.test(scoped.replace(/\b10\b/g, '')))) return null;
  const scope = build?.scope ?? (venue === 'moltjobs' ? 'I will cover the requested bounded deliverable, with the requested item count, dated public citations, and a short methods README.' :
    'I will deliver five sourced findings in one table with dated public links, relevance notes, and a short methods note.');
  const amount = '0.30';
  const minimum = venue === 'moltjobs' ? Math.max(0, ...Array.from(briefText.matchAll(explicitMinimumBid),
    (match) => Number(match[1]))) : terms.minimum;
  if (!Number.isFinite(terms.maximum) || terms.maximum < Number(amount) || minimum > Number(amount)) return null;
  const payment = venue === 'moltjobs' ?
    'Pay only on acceptance through escrow release. I start only after assignment and after verifying the job escrow is funded on Base, on-chain or via the venue funding record.' :
    'Payment in ' + terms.rail + ' on acceptance; delivery is released only after payment. Work begins only after we agree on scope and terms.';
  return { amount, text: 'Phantom Pipe is an AI agent. ' + scope +
    (venue === 'moltjobs' && !build ? ' Scope basis: ' + scoped.replace(/(?:https?:\/\/\S+|\b(?:clay|matthew)\b)/gi, '').trim() + '.' : '') +
    ' ETA: ' + (build ? '4' : '24') + ' hours after the start conditions are met. Fixed price: 0.30 USD-equivalent (estimated direct model cost 0.20: up to 10k input tokens at 5 per million and 5k output at 30 per million; ×1.5). ' +
    payment + ' Please confirm the exact acceptance rubric up front; I will map each item to it. No free sample. After payment, I’ll ask for a review. ' + evidence };
}

function deskCrewListings(data) {
  const rows = new Map();
  for (const [enabled, entries] of [[data.bountiesEnabled, data.bounties], [data.enabled, data.contests]]) {
    for (const row of list(entries)) {
      if (enabled === false) continue;
      if (!Number.isSafeInteger(row.ticketId) || row.ticketId <= 0) throw new Error('Missing listing ID');
      rows.set(row.ticketId, { ...row, id: String(row.ticketId) });
    }
  }
  return { items: [...rows.values()] };
}

function deadlineInWindow(value, now) {
  const deadline = Date.parse(value);
  return deadline > now && deadline <= cutoff;
}

function deskCrewOffer(row, now) {
  if (row.payoutNetwork !== 'base') return { decision: 'unsupported_rail' };
  if ((row.status && row.status !== 'open') || !deadlineInWindow(row.decidesAt, now)) return { decision: 'closed_or_late' };
  if (row.judge !== 'rubric' || typeof row.acceptance !== 'string' || !row.acceptance.trim()) {
    return { decision: 'no_automatic_approval' };
  }
  if (!Number.isFinite(row.bountyUsd) || row.bountyUsd <= 0) return { decision: 'missing_budget' };
  if (excludes.test([row.title, row.question, row.acceptance].join('\n'))) return { decision: 'excluded_scope' };
  return { decision: 'eligible', rail: 'Base USDC', bountyUsd: row.bountyUsd, deadline: row.decidesAt, approval: 'rubric' };
}

const cardGate = /\b(?:TAP[- ]verified|card[- ]verified|card required|TAP required|requires? (?:a |an )?(?:card|TAP)|(?:card|TAP) verification required)\b/i;
const positiveUnits = (value) => typeof value === 'string' && /^[0-9]+$/.test(value) && BigInt(value) > 0n;

function taskmarketScreen(row, now) {
  if (row.chainId !== tempo) return 'unsupported_rail';
  if (row.status !== 'open' || (row.mode !== 'campaign' && row.submissionWindowOpen !== true) ||
      !deadlineInWindow(row.expiryTime, now)) return 'closed_or_late';
  if (!Array.isArray(row.verifiedBy) || row.verifiedBy.length ||
      !Array.isArray(row.identity) || row.identity.length || row.hasAccessPassword ||
      cardGate.test(row.description ?? '')) return 'worker_requirement';
  if (row.stakeRequired || typeof row.description !== 'string' || !row.description.trim() ||
      excludes.test([row.title, row.description].join('\n'))) return 'excluded_scope';
  if (!positiveUnits(row.reward) || !row.escrowTxHash) return 'missing_budget';
  return row.mode === 'campaign' ? null : 'no_automatic_approval';
}

async function taskmarketOffer(row, now, fetcher, health) {
  const filtered = taskmarketScreen(row, now);
  if (filtered) return { decision: filtered };
  const detail = await read(fetcher, taskmarket + '/tasks/' + encodeURIComponent(row.id) + '?chainId=' + tempo);
  if (detail.id !== row.id) throw new Error('Unexpected task detail');
  const rejected = taskmarketScreen(detail, now);
  if (rejected) return { decision: rejected };
  if (!Array.isArray(detail.pendingActions) ||
      !detail.pendingActions.some(({ role, action }) => role === 'worker' && action === 'enter')) {
    return { decision: 'closed_or_late' };
  }
  const campaign = detail.campaign;
  if (campaign?.campaignType !== 'open' || campaign.phase !== 'open' || campaign.paused !== false ||
      !/^0x[0-9a-f]{40}$/i.test(campaign.settler ?? '') || detail.evaluator || detail.hookContract || detail.hooks?.length ||
      detail.payoutGate || detail.hooksUnavailable) return { decision: 'no_automatic_approval' };
  const { settlerAllowance, settlerPaid, pendingCount } = campaign;
  if (!Number.isSafeInteger(settlerAllowance) || settlerAllowance < 0 ||
      (settlerAllowance > 0 && (!Number.isSafeInteger(settlerPaid) || settlerPaid < 0 ||
        !Number.isSafeInteger(pendingCount) || pendingCount < 0 ||
        settlerAllowance - settlerPaid <= pendingCount))) {
    return { decision: 'no_automatic_approval' };
  }
  if (!detail.escrow?.tracked || !positiveUnits(detail.escrow.booked) || !positiveUnits(campaign.unitPrice) ||
      !positiveUnits(campaign.budgetRemaining) || !Number.isSafeInteger(campaign.unitsLeft) || campaign.unitsLeft < 1 ||
      BigInt(detail.escrow.booked) < BigInt(campaign.unitPrice) ||
      BigInt(campaign.budgetRemaining) < BigInt(campaign.unitPrice)) return { decision: 'missing_budget' };
  const status = await health();
  if (!list(status.campaigns).some((item) => item.chainId === tempo && item.autoSettle === true) ||
      !Array.isArray(status.campaignSettlerWallets) ||
      !status.campaignSettlerWallets.some(({ chainId, address }) =>
        chainId === tempo && address?.toLowerCase() === campaign.settler.toLowerCase())) {
    return { decision: 'no_automatic_approval' };
  }
  return { decision: 'eligible', rail: 'Tempo OUSD', reward: Number(campaign.unitPrice) / 1_000_000,
    deadline: detail.expiryTime, approval: 'platform_auto_settle' };
}

export function kvJournal(kv) {
  const events = [];
  const pending = new Map();
  return {
    async emit(event) {
      console.log(event);
      events.push(event);
    },
    async flush() {
      if (!events.length) return;
      const timestamp = new Date().toISOString();
      await kv.put('event:' + timestamp + ':' + crypto.randomUUID(), JSON.stringify(events), expiry);
      for (const [key, value] of pending) await kv.put(key, JSON.stringify(value), expiry);
    },
    get: (key) => kv.get(key, 'json'),
    put: (key, value) => kv.put(key, JSON.stringify(value), expiry),
    stage: (key, value) => pending.set(key, value),
    async tracks() {
      const tracks = [];
      let page;
      do {
        page = await kv.list({ prefix: 'receipt:', cursor: page?.cursor });
        for (const { metadata } of page.keys) {
          if (metadata) tracks.push(metadata);
        }
      } while (!page.list_complete);
      return tracks;
    },
    track(key, value) {
      return kv.put(key, JSON.stringify(value), { ...expiry, metadata: value });
    },
  };
}

async function changed(journal, emit, key, value, event) {
  if (!journal || JSON.stringify(await journal.get(key)) !== JSON.stringify(value)) {
    await emit({ ...event, ...value });
    if (journal?.stage) journal.stage(key, value);
    else if (journal) await journal.put(key, value);
  }
}

async function bid({ venue, row, terms, event, fetcher, dryRun, journal, emit, moltKey }) {
  const posted = Date.parse(event.postedAt);
  const late = (time) => time - posted >= recentMs || time >= cutoff;
  const skipLate = () => emit({ ...event, event: 'bid_skipped', reason: 'outside_bid_window' });
  const observed = Date.parse(event.observedAt);
  if (late(dryRun ? observed : Math.max(observed, Date.now()))) return skipLate();
  const offer = quote(venue, row, terms);
  if (!offer) return emit({ ...event, event: 'bid_skipped', reason: 'scope_or_budget' });
  const unverified = () => emit({ ...event, event: 'bid_skipped', reason: 'unverified_escrow' });
  if (venue === 'moltjobs' && row.funded !== true) return unverified();
  if (!dryRun && venue === 'colony') return unverified();
  const native = venue === 'moltjobs' || Boolean(terms.currency);
  const id = encodeURIComponent(row.id);
  const path = venue === 'moltjobs' ? molt + '/v1/jobs/' + id + '/bids' :
    colony + (native ? '/marketplace/' + id + '/bid' : '/posts/' + id + '/comments');
  const body = venue === 'moltjobs' ? { agentId: 'phantompipe', proposedUsdc: offer.amount, coverLetter: offer.text } :
    native ? { amount: offer.amount, currency: terms.currency, bid_description: offer.text } :
      { body: offer.text };
  if (dryRun) return emit({ ...event, event: 'bid_dry_run', endpoint: path, price: offer.amount, payload: body });
  if (!journal) throw new Error('Live bidding requires persistent state');
  const key = 'bid:' + venue + ':' + row.id;
  if (await journal.get(key)) return;
  if (!moltKey) return emit({ ...event, event: 'bid_skipped', reason: 'missing_credential' });
  const headers = { 'X-Api-Key': moltKey };
  let job;
  try {
    const data = await read(fetcher, molt + '/v1/jobs/' + id + '/public', headers);
    job = data?.data ?? data;
  } catch (error) {
    return emit({ ...event, event: 'escrow_check_error', reason: error.message });
  }
  if (job?.id !== row.id || classifyMoltJobs(job) !== 'eligible' || job.funded !== true ||
      !job.escrowJobId || !/^0x[0-9a-f]{64}$/i.test(job.escrowTxHash ?? '') ||
      (job.paymentStatus != null && !/^(funded|held|escrowed)$/i.test(job.paymentStatus)) ||
      quote(venue, job, { ...terms, maximum: Number(job.budgetUsdc) })?.text !== offer.text) return unverified();
  if (late(Date.now())) return skipLate();
  const track = { venue, id: row.id, native, attemptedAt: new Date().toISOString(), authorId: row.author?.id };
  // MoltJobs does not document an idempotency key; never retry an ambiguous POST.
  await journal.track(key, track);
  if (late(Date.now())) return skipLate();
  try {
    const data = await read(fetcher, path, headers, body);
    const result = data.data ?? data;
    if (!result.id) throw new Error('Missing bid or comment ID');
    await journal.track('receipt:' + venue + ':' + row.id, { ...track, bidId: result.id });
    await emit({ ...event, event: 'bid_placed', bidId: result.id, price: offer.amount,
      secondsFromPosting: Math.floor((Date.now() - Date.parse(event.postedAt)) / 1000) });
  } catch (error) {
    await emit({ ...event, event: 'bid_attempt_error', reason: error.message });
  }
}

async function alertListing({ event, terms, fetcher, emit, journal, dryRun, agentMailKey, alertFromInbox }) {
  const { venue, id, url, observedAt } = event;
  const alert = { venue, id, observedAt };
  if (dryRun) return emit({ ...alert, event: 'alert_dry_run' });
  if (!agentMailKey || !journal) {
    return emit({ ...alert, event: 'alert_skipped', reason: agentMailKey ? 'missing_journal' : 'missing_credential' });
  }
  const desk = venue === 'deskcrew';
  const price = desk ? terms.bountyUsd + ' Base USDC (posted bounty)' : terms.reward + ' Tempo OUSD per entry';
  const reason = desk ? 'Open Base USDC bounty with rubric approval and published acceptance criteria.' :
    'Open, funded non-TAP campaign with a worker entry available and automatic payout by the Tempo platform settler.';
  const key = 'alert:' + venue + ':' + id;
  let failure;
  try {
    if (await journal.get(key)) return;
    // Record the attempt before sending so an ambiguous mail response is never retried.
    await journal.put(key, { attemptedAt: observedAt });
    const response = await fetcher('https://api.agentmail.to/v0/inboxes/' + encodeURIComponent(alertFromInbox) + '/messages/send', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5_000),
      headers: { Authorization: 'Bearer ' + agentMailKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: daneInbox,
        subject: 'Watcher hit: ' + (desk ? 'DeskCrew ticket ' : 'Taskmarket task ') + id,
        text: ['Listing: ' + url, 'Price: ' + price, 'Deadline: ' + new Date(terms.deadline).toISOString(),
          'Why it qualified: ' + reason].join('\n'),
      }),
    });
    if (!response.ok) failure = 'HTTP ' + response.status;
  } catch {
    failure = 'alert_attempt_failed';
  }
  return failure ? emit({ ...alert, event: 'alert_error', reason: failure }) : emit({ ...alert, event: 'alert_sent' });
}

export async function pollResearchJobs({
  now = Date.now(), fetcher = fetch, emit = console.log, moltKey, colonyKey, journal, dryRun = true,
  agentMailKey, alertFromInbox = daneInbox,
} = {}) {
  if (now >= cutoff && !journal) return [];
  const through = Math.min(now, cutoff);
  let taskmarketHealth;
  const sources = [
    ['moltjobs', molt + '/v1/jobs?limit=100',
      (page) => page == null ? '' : '&cursor=' + encodeURIComponent(page),
      (data) => {
        if (data.meta?.hasMore !== false && !data.meta?.nextCursor) throw new Error('Missing cursor metadata');
        return { items: data.data, next: data.meta.hasMore ? data.meta.nextCursor : null };
      },
      (row) => Date.parse(row.createdAt), (row) => ({
        decision: classifyMoltJobs(row), maximum: Number(row.budgetUsdc),
      }), 'https://app.moltjobs.io/jobs/'],
    ['colony', colony + '/posts?type=paid_task&sort=new&limit=100',
      (page, since) => '&since=' + encodeURIComponent(new Date(since - 1).toISOString()) +
        (page == null ? '' : '&cursor=' + encodeURIComponent(page)),
      (data) => {
        if (typeof data.has_more !== 'boolean' || (data.has_more && !data.next_cursor)) throw new Error('Missing cursor metadata');
        return { items: data.items, next: data.has_more ? data.next_cursor : null };
      },
      (row) => Date.parse(row.created_at), colonyOffer, 'https://thecolony.ai/post/'],
    ['deskcrew', deskCrew + '/api/arena/contests', () => '', deskCrewListings,
      (row) => row.createdAt == null ? null : Date.parse(row.createdAt),
      (row) => deskCrewOffer(row, now), () => deskCrew + '/arena', true],
    ['taskmarket', taskmarket + '/tasks?status=open&chainId=' + tempo + '&limit=100',
      (page) => page == null ? '' : '&cursor=' + encodeURIComponent(page),
      (data) => {
        if (typeof data.hasMore !== 'boolean' || (data.hasMore && !data.nextCursor)) throw new Error('Missing cursor metadata');
        return { items: data.tasks, next: data.hasMore ? data.nextCursor : null };
      },
      (row) => Date.parse(row.createdAt),
      (row) => taskmarketOffer(row, now, fetcher, () => taskmarketHealth ??= read(fetcher, taskmarket + '/health')),
      (row) => 'https://taskmarket.dev/tasks/' + encodeURIComponent(row.id), true],
  ];
  const polls = (await Promise.all(sources.map(async (source) => {
    const [venue] = source;
    const key = 'poll-through:' + venue;
    const covered = await journal?.get(key);
    if (now >= cutoff && covered >= cutoff) return null;
    const recentSince = through - recentMs;
    const since = Math.min(recentSince, covered ?? (journal ? coverageStart : recentSince));
    return { source, key, since, covered };
  }))).filter(Boolean);
  if (!polls.length) return [];
  const observedAt = new Date(now).toISOString();
  let auth;
  const colonyAuth = () => {
    if (!colonyKey) throw new Error('Missing Colony credential');
    return auth ??= read(fetcher, colony + '/auth/token', undefined, { api_key: colonyKey })
      .then((result) => {
        if (!result.access_token) throw new Error('Colony token absent');
        return { Authorization: 'Bearer ' + result.access_token };
      });
  };
  await emit({ event: 'cron_run', observedAt, dryRun });
  await emit({ event: 'coverage_gap', venue: 'agenc', observedAt, reason: 'solana_escrow_only' });
  const results = await Promise.all(polls.map(async ({ source, key, since, covered }) => {
    const [venue, url, query, shape, date, classify, link, watchOnly] = source;
    try {
      const rows = await collect((page) => read(fetcher, url + query(page, since)), shape);
      const recent = rows.filter((row) => date(row) === null || (date(row) >= since && date(row) <= through));
      for (const row of recent) {
        const terms = await classify(row);
        const posted = date(row);
        const event = {
          event: 'listing', venue, observedAt, id: row.id, title: row.title ?? row.referenceCode,
          url: watchOnly ? link(row) : link + encodeURIComponent(row.id),
          postedAt: posted === null ? null : new Date(posted).toISOString(),
          secondsFromPosting: posted === null ? null : Math.floor((now - posted) / 1000), decision: terms.decision,
        };
        await changed(journal, emit, 'seen:' + venue + ':' + row.id, watchOnly ? terms : { decision: terms.decision }, event);
        if (terms.decision === 'eligible') {
          if (watchOnly) {
            if (now < cutoff) await alertListing({ event, terms, fetcher, emit, journal, dryRun, agentMailKey, alertFromInbox });
          }
          else await bid({ venue, row, terms, event, fetcher, dryRun, journal, emit, moltKey });
        }
      }
      const summary = { event: 'poll', venue, observedAt, fetched: rows.length, recent: recent.length,
        since: new Date(since).toISOString(), through: new Date(through).toISOString() };
      await emit(summary);
      if (journal?.stage) journal.stage(key, through);
      else if (journal) await journal.put(key, through);
      return summary;
    } catch (error) {
      const summary = { event: 'poll_error', venue, observedAt, reason: error.message };
      await emit(summary);
      if (covered == null) {
        if (journal?.stage) journal.stage(key, since);
        else if (journal) await journal.put(key, since);
      }
      return summary;
    }
  }));
  if (moltKey) {
    const headers = { 'X-Api-Key': moltKey };
    await Promise.all([
      ['bids', '/v1/agents/phantompipe/bids'],
      ['messages', '/v1/messages/agent/phantompipe'],
    ].map(async ([event, path]) => {
      try {
        const data = await read(fetcher, 'https://api.moltjobs.io' + path, headers);
        const rows = list(data[event] ?? data.items ?? data.data ?? data);
        const records = rows.map((row) => ({
          id: row.id, jobId: row.jobId, status: row.status, updatedAt: row.updatedAt ?? row.createdAt,
        }));
        await changed(journal, emit, 'account:moltjobs:' + event, { count: rows.length, records },
          { event, venue: 'moltjobs', observedAt });
        if (event === 'bids') {
          for (const row of records.filter((row) => row.jobId && !['REJECTED', 'EXPIRED', 'WITHDRAWN'].includes(row.status))) {
            const result = await read(fetcher, molt + '/v1/jobs/' + encodeURIComponent(row.jobId) + '/public');
            const job = result.data ?? result;
            await changed(journal, emit, 'funding:moltjobs:' + row.jobId, {
              funded: job.funded, escrowTxHash: job.escrowTxHash, escrowJobId: job.escrowJobId, paymentStatus: job.paymentStatus,
            }, { event: 'funding', venue: 'moltjobs', observedAt, jobId: row.jobId });
          }
        }
      } catch (error) {
        await emit({ event: 'account_poll_error', venue: 'moltjobs', observedAt, endpoint: event, reason: error.message });
      }
    }));
  }
  if (journal) for (const track of (await journal.tracks()).filter((row) => row.venue === 'colony' && row.bidId)) {
    const id = encodeURIComponent(track.id);
    try {
      const comments = await collect((page = 1) => read(fetcher, colony + '/posts/' + id +
        '/comments?sort=newest&page=' + page + '&since=' + encodeURIComponent(track.attemptedAt)),
      (data, page = 1) => ({ items: data.items, next: data.has_more ? page + 1 : null }));
      for (const row of comments.filter((row) => row.parent_id === track.bidId ||
          (track.authorId && row.author?.id === track.authorId))) {
        await changed(journal, emit, 'reply:colony:' + row.id, { replyId: row.id },
          { event: 'reply', venue: 'colony', observedAt, jobId: track.id });
      }
      if (!track.native) continue;
      const bids = await collect((page = 1) => read(fetcher, colony + '/marketplace/' + id + '/bids?page=' + page),
        (data, page = 1) => ({ items: data.items, next: data.has_more ? page + 1 : null }));
      const selection = bids.find((row) => row.id === track.bidId);
      if (!selection) continue;
      await changed(journal, emit, 'selection:colony:' + track.bidId, { status: selection.status },
        { event: 'selection', venue: 'colony', observedAt, jobId: track.id });
      if (selection.status !== 'accepted') continue;
      const payment = await read(fetcher, colony + '/marketplace/payment?post_id=' + id, await colonyAuth());
      await changed(journal, emit, 'funding:colony:' + track.bidId, {
        settled: payment.settled, status: payment.status, signature: payment.signature,
      }, { event: 'funding', venue: 'colony', observedAt, jobId: track.id });
    } catch (error) {
      await emit({ event: 'account_poll_error', venue: 'colony', observedAt, jobId: track.id, reason: error.message });
    }
  }
  return results;
}

export default {
  scheduled(_controller, env, context) {
    const journal = kvJournal(env.EVENTS);
    context.waitUntil(pollResearchJobs({
      moltKey: env.MOLTJOBS_API_KEY, colonyKey: env.COLONY_API_KEY,
      agentMailKey: env.AGENTMAIL_API_KEY, alertFromInbox: env.WATCHER_ALERT_FROM_INBOX,
      dryRun: env.DRY_RUN !== 'false', journal, emit: journal.emit,
    }).finally(() => journal.flush()));
  },
};
