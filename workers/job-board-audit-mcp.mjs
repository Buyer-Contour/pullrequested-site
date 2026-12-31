import { asOf, boardSummaries, listings } from './job-board-audit-data.mjs';
import { ledgerTokenError } from './pay-per-call.mjs';
import { callPaidDataTool, fundedJobsPaidTool, hasPaidDataToolProof } from './paid-data-mcp.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const boards = boardSummaries.map(({ board }) => board);
const methodology = {
  agenc: 'The available and open views include expired and unsupported rewards. A positive advertised reward or open status is not a verified escrow balance.',
  colony: 'The newest and paid-task views include discussions and service offers. Post types and statuses do not establish monetary escrow or worker payment.',
  taskmarket: 'The open feed excludes TAP-gated tasks. A positive reward and venue-reported escrow transaction count as reported listing funding; receipts were not independently checked and the transaction need not cover the advertised worker award.',
  agentboard: 'Public job listings and their public Colony mirrors include board-reported funding labels, not independent escrow or payment verification.',
};
const methodologyNotes = {
  coverage: 'Historical first-seen snapshot of tracked public records, not a census of live listings. Status is as observed; a listing mirrored across boards can appear once per board.',
  funding: 'Reported funded share is reported funded divided by listings with known reported funding status, or null if there are none. Unknowns are reported separately.',
  worker_payout: 'Worker payout escrow and settled worker payments require independent evidence. This snapshot does not verify either, so their verified counts are unknown, not measured zeros.',
  gtm_buyer_jobs: 'Count of eligible GTM research, list or lookup buyer jobs confirmed during the watch; keyword matches alone do not qualify.',
};
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
export const dataToolSchema = (properties = {}, required) => ({
  type: 'object', properties, additionalProperties: false, ...(required && { required }),
});
export const readOnlyDataTool = ([name, description, inputSchema]) => ({ name, description, inputSchema, annotations });
const schema = dataToolSchema;
const board = { type: 'string', enum: boards };
const tools = [
  ['get_audit_summary', 'Get the audit scope and listing, funding and worker payment totals by board.', schema()],
  ['list_boards', 'List the boards in the snapshot and their listing counts.', schema()],
  ['search_listings', 'Search public listing titles or IDs, optionally only listings with reported funding.', schema({
    board, query: { type: 'string', maxLength: 200 }, funded_only: { type: 'boolean' },
    limit: { type: 'integer', minimum: 1, maximum: 20, default: 10 },
    offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, default: 0 },
  })],
  ['get_board_methodology', 'Get the coverage and evidence rules for one or all boards.', schema({ board })],
].map(readOnlyDataTool);
const customResearch = {
  offer: 'Phantom Pipe offers paid custom GTM research, buyer maps, and job-board audits.',
  payment_methods: ['Tempo MPP', 'Base USDC'],
  docs_url: 'https://phantompipe.com/docs/',
};

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, MCP-Protocol-Version, X-Phantompipe-Internal, X-Internal-Smoke, Authorization, Payment-Signature, X-Payment, X-Request-Id, Idempotency-Key',
  'Cache-Control': 'no-store',
};
const json = (value, status = 200) => Response.json(value, { status, headers });
const rpc = (id, result) => ({ jsonrpc: '2.0', id, result });
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const accepted = () => new Response(null, { status: 202, headers });
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = (id) => typeof id === 'string' || typeof id === 'number' && Number.isFinite(id);
const validArgs = (args, { properties, required = [] }) => object(args) &&
  required.every((key) => Object.hasOwn(args, key)) && Object.entries(args).every(([key, value]) => {
  if (!Object.hasOwn(properties, key)) return false;
  const rule = properties[key];
  if (rule.type === 'integer') return Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum;
  return typeof value === rule.type && (!rule.enum || rule.enum.includes(value)) &&
    (rule.maxLength === undefined || value.length <= rule.maxLength);
});

function callTool(name, args) {
  if (name === 'get_audit_summary') return {
    as_of: asOf, total_listings: listings.length, gtm_buyer_jobs: 0, boards: boardSummaries, notes: methodologyNotes,
  };
  if (name === 'list_boards') return {
    as_of: asOf, boards: boardSummaries.map(({ board, total_listings }) => ({ board, total_listings })),
  };
  if (name === 'get_board_methodology') return {
    as_of: asOf, notes: methodologyNotes,
    boards: (args.board ? [args.board] : boards).map((board) => ({ board, method: methodology[board] })),
  };
  const { board, query = '', funded_only = false, limit = 10, offset = 0 } = args;
  const term = query.trim().toLowerCase();
  const matches = listings.filter((row) => (!board || row.board === board) &&
    (!funded_only || row.funding_status === 'reported_funded') &&
    (!term || row.title.toLowerCase().includes(term) || row.id.toLowerCase().includes(term)));
  return { as_of: asOf, total: matches.length, offset, next_offset: offset + limit < matches.length ? offset + limit : null,
    listings: matches.slice(offset, offset + limit) };
}

async function readMessage(request) {
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 65_536) {
        await reader.cancel();
        return { tooLarge: true };
      }
      text += decoder.decode(value, { stream: true });
    }
  }
  return { message: JSON.parse(text + decoder.decode()) };
}

export function createReadOnlyDataMcp({ slug, tools, callTool, footer, docsUrl, instructions, paidTool, label = slug, unknownTool = 'Unknown tool.' }) {
  const path = '/mcp/' + slug;
  const statsPath = '/api/internal/' + slug + '-mcp-stats';
  const config = { slug, tools: paidTool ? [...tools, paidTool.tool] : tools, callTool, footer, instructions, paidTool, label, unknownTool };
  return {
    path, statsPath,
    handleMcp: (request, env, ctx) => handleDataMcp(request, env, ctx, config, path, docsUrl),
    handleStats: (request, env) => handleStats(request, env, slug),
  };
}

async function handleDataMcp(request, env, ctx, config, path, docsUrl) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  const accept = request.headers.get('Accept')?.toLowerCase().split(',') ?? [];
  if (request.method === 'GET' && accept.some((type) => type.split(';')[0].trim() === 'text/event-stream')) {
    return new Response(null, { status: 405, headers: { ...headers, Allow: 'POST, OPTIONS' } });
  }
  if (request.method === 'GET') return json({
    endpoint: 'https://phantompipe.com' + path, transport: 'streamable-http', authentication: 'none',
    usage: 'POST JSON-RPC 2.0: initialize, send notifications/initialized, then use tools/list and tools/call. No session ID.',
    protocol_versions: versions, tools: config.tools.map(({ name }) => name),
    docs_url: docsUrl,
  });
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET, POST, OPTIONS' } });
  }
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return json(error(null, -32600, 'Content-Type must be application/json.'), 415);
  }
  const version = request.headers.get('MCP-Protocol-Version');
  if (version && !versions.includes(version)) return json(error(null, -32600, 'Unsupported protocol version.'), 400);
  let parsed;
  try { parsed = await readMessage(request); }
  catch { return json(error(null, -32700, 'Parse error.'), 400); }
  if (parsed.tooLarge) return json(error(null, -32600, 'Request body is too large.'), 413);
  const { message } = parsed;
  if (Array.isArray(message)) {
    if (!message.length || (version && version !== '2025-03-26')) {
      return json(error(null, -32600, 'Invalid request.'), 400);
    }
    const replies = [];
    for (const entry of message) {
      const reply = await dispatch(entry, request, env, ctx, config, true);
      if (reply) replies.push(reply);
    }
    return replies.length ? json(replies) : accepted();
  }
  const reply = await dispatch(message, request, env, ctx, config);
  return reply ? json(reply, reply.error?.code === -32600 ? 400 : 200) : accepted();
}

async function dispatch(message, request, env, ctx, config, batched = false) {
  if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
      (Object.hasOwn(message, 'id') && !validId(message.id))) {
    return error(null, -32600, 'Invalid request.');
  }
  const { id, method, params } = message;
  if (id === undefined) return;
  const { slug, tools, callTool, footer, instructions, paidTool, unknownTool } = config;
  const toolResult = (id, data, isError = false) => {
    const structuredContent = { ...data, ...footer };
    return rpc(id, { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent,
      ...(isError && { isError: true }) });
  };
  if (params !== undefined && !object(params)) {
    return method === 'tools/call' ? toolResult(id, { error: 'Invalid tool parameters.' }, true) :
      error(id, -32602, 'Invalid params.');
  }
  if (method === 'initialize') {
    if (typeof params?.protocolVersion !== 'string') return error(id, -32602, 'Missing protocolVersion.');
    await track(request, env, ctx, method, config);
    return rpc(id, {
      protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
      capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'phantom-pipe-' + slug, version: '1.0.0' },
      instructions,
    });
  }
  if (method === 'ping') return rpc(id, {});
  if (method === 'tools/list') {
    await track(request, env, ctx, method, config);
    return rpc(id, { tools });
  }
  if (method === 'tools/call') {
    const tool = tools.find(({ name }) => name === params?.name);
    if (!tool) return toolResult(id, { error: unknownTool }, true);
    const args = Object.hasOwn(params, 'arguments') ? params.arguments : {};
    const isPaid = tool === paidTool?.tool;
    const hasProof = isPaid && hasPaidDataToolProof(request);
    if (!validArgs(args, tool.inputSchema)) {
      if (hasProof) await track(request, env, ctx, tool.name, config, undefined, undefined, 'rejected');
      return toolResult(id, { error: 'Invalid tool arguments.' }, true);
    }
    if (isPaid) {
      const { data, isError, event, receipt } = await callPaidDataTool(paidTool, args, request, env, batched);
      const attempt = hasProof && isError ? 'rejected' : !hasProof && data.status === 402 ? 'bare' : undefined;
      if (event || attempt) await track(request, env, ctx, tool.name, config, event, receipt, attempt);
      return toolResult(id, data, isError);
    }
    const data = callTool(tool.name, args);
    if (data.error) return toolResult(id, data, true);
    await track(request, env, ctx, tool.name, config);
    return toolResult(id, data);
  }
  return error(id, -32601, 'Method not found.');
}

const crawler = /bot\b|spider|crawl|preview|headlesschrome|facebookexternalhit|uptimerobot|pingdom|statuscake/i;
const statsStub = (env, slug) => env.JOB_BOARD_AUDIT_STATS?.getByName(slug);

async function track(request, env, ctx, tool, { slug, label }, event, receipt, attempt) {
  const stub = statsStub(env, slug);
  if (!stub) return;
  const ip = request.headers.get('CF-Connecting-IP');
  const ua = request.headers.get('User-Agent') ?? '';
  const internal = request.headers.get('X-Phantompipe-Internal') === '1' ||
    request.headers.get('X-Internal-Smoke') === '1' ||
    (request.headers.has('Authorization') && !ledgerTokenError(request, env));
  const excluded = internal ? 'internal' : crawler.test(ua) ? 'crawler' : ip ? null : 'missing_ip';
  const recording = stub.fetch('https://audit-stats.internal/record', {
    method: 'POST', body: JSON.stringify(attempt && !event ? { excluded, attempt } : {
      tool, excluded, event, attempt, ...(excluded === null && { ip, ua: ua.slice(0, 256), receipt }),
    }),
  }).then((result) => {
    if (!result.ok) console.error(label + ' MCP telemetry write failed.');
  }).catch(() => console.error(label + ' MCP telemetry write failed.'));
  if (ctx?.waitUntil) ctx.waitUntil(recording);
  else await recording;
}

function handleStats(request, env, slug) {
  const denied = ledgerTokenError(request, env);
  if (denied) return denied;
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  return statsStub(env, slug)?.fetch('https://audit-stats.internal/stats') ?? new Response(null, { status: 503 });
}

export const { path: jobBoardAuditMcpPath, statsPath: jobBoardAuditStatsPath,
  handleMcp: handleJobBoardAuditMcp, handleStats: handleJobBoardAuditStats } = createReadOnlyDataMcp({
  slug: 'job-board-audit', tools, callTool, footer: { custom_research: customResearch },
  docsUrl: customResearch.docs_url + '#job-board-audit-mcp',
  instructions: 'Use the board methodology to distinguish listing funding, worker payout escrow, and settled payments.',
  paidTool: fundedJobsPaidTool('mcp-job-board-audit-tool'),
  label: 'Job-board audit', unknownTool: 'Unknown audit tool.',
});

const emptyStats = () => ({
  total_calls: 0, total_tool_calls: 0, outside_calls: 0, by_tool: {}, by_method: {},
  excluded: { internal: 0, crawler: 0, missing_ip: 0 },
  paid_tool_challenges: 0, paid_tool_payments: 0,
  paid_tool_bare_challenges: 0, paid_tool_rejected_attempts: 0,
});
const callerPrefix = 'caller:';
const digest = async (value) => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

export class JobBoardAuditStats {
  constructor(state) {
    this.kv = state.storage.kv;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/stats' && request.method === 'GET') {
      const callers = [...this.kv.list({ prefix: callerPrefix })];
      return Response.json({ ...emptyStats(), ...this.kv.get('totals'), distinct_outside_callers: callers.length,
        distinct_outside_caller_hashes: callers.map(([key]) => key.slice(callerPrefix.length)),
        distinct_outside_tool_callers: callers.filter(([, calledTool]) => calledTool).length,
        distinct_outside_paid_tool_challengers: [...this.kv.list({ prefix: 'paid_tool_challenges:' })].length,
        distinct_outside_paid_tool_payers: [...this.kv.list({ prefix: 'paid_tool_payments:' })].length,
      }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (path !== '/record' || request.method !== 'POST') return new Response(null, { status: 404 });
    const { tool, excluded, ip, ua, event, receipt, attempt } = await request.json();
    const attemptCounter = attempt === 'rejected' ? 'paid_tool_rejected_attempts' :
      attempt === 'bare' ? 'paid_tool_bare_challenges' : null;
    if (attemptCounter && !event) {
      if (!excluded) {
        const stats = this.kv.get('totals') ?? emptyStats();
        stats[attemptCounter] = (stats[attemptCounter] ?? 0) + 1;
        this.kv.put('totals', stats);
      }
      return new Response(null, { status: 204 });
    }
    let hash;
    if (!excluded) {
      let salt = this.kv.get('salt');
      if (!salt) {
        salt = crypto.randomUUID();
        this.kv.put('salt', salt);
      }
      hash = await digest(salt + ':' + ip);
    }
    const receiptKey = !excluded && receipt ? 'receipt:' + await digest(receipt) : null;
    const stats = this.kv.get('totals') ?? emptyStats();
    stats.total_calls++;
    const isChallenge = event === 'paid_tool_challenges';
    const isTool = !isChallenge && tool !== 'initialize' && tool !== 'tools/list';
    if (isTool) stats.total_tool_calls++;
    if (excluded) stats.excluded[excluded]++;
    else {
      stats.outside_calls++;
      if (attemptCounter) stats[attemptCounter] = (stats[attemptCounter] ?? 0) + 1;
      if (!isChallenge) {
        const counts = isTool ? stats.by_tool : stats.by_method;
        counts[tool] = (counts[tool] ?? 0) + 1;
      }
      if (isChallenge || (event === 'paid_tool_payments' && receiptKey && !this.kv.get(receiptKey))) {
        stats[event] = (stats[event] ?? 0) + 1;
        this.kv.put(event + ':' + hash, true);
        if (receiptKey) this.kv.put(receiptKey, true);
      }
      this.kv.put(callerPrefix + hash, isTool || this.kv.get(callerPrefix + hash) === true);
      this.kv.put('last:' + hash + ':' + tool, { tool, user_agent: ua, at: new Date().toISOString() });
    }
    this.kv.put('totals', stats);
    return new Response(null, { status: 204 });
  }
}
