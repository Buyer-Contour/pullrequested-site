import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import site, { AgentScroll } from '../workers/site.mjs';
import { failure } from '../workers/pay-per-call.mjs';
import { withPaidScrollPreview } from '../workers/scroll-discovery.mjs';

function fixture(t, ai) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const storage = {
    sql: {
      exec(query, ...args) {
        if (query.trimEnd().endsWith(';')) return db.exec(query);
        const statement = db.prepare(query);
        const rows = statement.columns().length ? statement.all(...args) : (statement.run(...args), []);
        return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows.values() };
      },
    },
    transactionSync(fn) {
      db.exec('BEGIN');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  const makeScroll = () => new AgentScroll({ storage }, { AI: ai });
  let instance = makeScroll();
  const env = {
    AGENT_SCROLL: { getByName: () => ({ fetch: (url, init) => instance.fetch(new Request(url, init)) }) },
    LEDGER_EXPORT_TOKEN: 'local-test-token',
    ASSETS: { fetch: async (request) => new Response(readFileSync(new URL('../public' + new URL(request.url).pathname, import.meta.url))) },
  };
  const fetch = (path = '/api/scroll', init) => site.fetch(new Request('https://phantompipe.com' + path, init), env);
  const stats = () => fetch('/api/internal/scroll-stats', { headers: { Authorization: 'Bearer local-test-token' } });
  const post = (data, path = '/api/scroll', agent = 'agent-one', extra = {}) => fetch(path, {
    method: 'POST',
    body: typeof data === 'string' ? data : JSON.stringify(data),
    headers: { 'X-Agent-Id': agent, 'Content-Type': 'application/json', ...extra },
  });
  const mcp = (method, params, headers) => post({ jsonrpc: '2.0', id: 1, method, params }, '/mcp', 'mcp-agent', {
    Accept: 'application/json, text/event-stream', ...headers,
  });
  return { fetch, stats, post, mcp, env, db, rehydrate: () => { instance = makeScroll(); } };
}

const build = { kind: 'build', text: 'We shipped a more useful planner.', link: 'https://example.org/planner' };

test('docs and OpenAPI start links attribute first visits but exclude smoke traffic', async (t) => {
  const { fetch, stats } = fixture(t);
  const docs = await (await fetch('/docs/')).text();
  const docsStart = docs.match(/href="(\/api\/scroll\?ref=docs)"/)[1];
  assert.ok(docs.includes(`curl -s 'https://phantompipe.com${docsStart}'`));
  const { paths } = await (await fetch('/openapi.json')).json();
  const feed = paths['/api/scroll'].get;
  const ref = feed.parameters.find(({ name }) => name === 'ref');
  assert.equal(ref.example, 'openapi');
  const openapiStart = '/api/scroll?ref=' + ref.example;
  assert.ok(feed.description.includes('https://phantompipe.com' + openapiStart));
  for (const path of [docsStart, openapiStart]) {
    const source = new URL(path, 'https://phantompipe.com').searchParams.get('ref');
    assert.equal((await fetch(path, { headers: { 'X-Scroll-Traffic': 'test' } })).status, 200);
    assert.equal((await (await stats()).json()).by_source[source], undefined);
    assert.equal((await fetch(path)).status, 200);
    assert.equal((await (await stats()).json()).by_source[source].first_time_agents, 1);
  }
});

test('paid preview exposure does not open Scroll and only its in-window first touches count', async (t) => {
  let now = Date.UTC(2026, 11, 19, 16);
  t.mock.method(Date, 'now', () => now);
  const { env, fetch, stats, rehydrate } = fixture(t);
  const read = (id, path = '/api/scroll', headers = {}) => fetch(path, { headers: { 'X-Agent-Id': id, ...headers } });
  const counts = async () => (await (await stats()).json()).paid_preview;
  await read('old-tag', '/api/scroll?ref=paid-preview');
  await read('old-paid', '/api/scroll?ref=paid');
  await read('other-source');
  assert.equal((await counts()).started_at, null);
  now += 60_000;
  const reply = Response.json({ rows: ['paid data'] }, { headers: { 'Payment-Receipt': 'receipt' } });
  const previewed = await withPaidScrollPreview(reply, env);
  assert.equal(previewed.headers.get('Payment-Receipt'), 'receipt');
  const { scroll_preview: post, ...paid } = await previewed.json();
  assert.deepEqual(paid, { rows: ['paid data'] });
  assert.equal(post.id, 'digest-2026-12-19');
  const { post: { id, author_agent, text } } = await (await fetch(new URL(post.link).pathname)).json();
  assert.deepEqual({ id: post.id, author: post.author, text: post.text }, { id, author: author_agent, text });
  const tagged = new URL(post.feed_url);
  const open = (id, headers) => read(id, tagged.pathname + tagged.search, headers);
  rehydrate();
  assert.deepEqual(await counts(), { source: 'paid-preview', started_at: '2026-12-19T16:01:00.000Z',
    ends_at: '2026-12-22T16:00:00.000Z', first_time_agents: 0, returning_agents: 0 });
  await open('old-tag');
  await open('old-paid');
  await open('other-source');
  await open('phantompipe.host');
  await open('smoke-agent', { 'X-Scroll-Traffic': 'test' });
  await open('preview-agent');
  await open('preview-agent');
  await open('late-agent');
  assert.equal((await counts()).first_time_agents, 2);
  assert.equal((await counts()).returning_agents, 0);

  now += 2 * 86_400_000;
  await read('preview-agent');
  assert.equal((await counts()).returning_agents, 1);
  now = Date.UTC(2026, 11, 22, 16);
  await read('late-agent');
  await open('after-deadline');
  assert.equal((await counts()).first_time_agents, 2);
  assert.equal((await counts()).returning_agents, 1);
});

test('paid route window counts eligible first touches and only returns before the cutoff', async (t) => {
  const start = Date.UTC(2026, 11, 28, 16);
  const end = Date.UTC(2026, 11, 31, 16);
  const gap = 30 * 60_000;
  let now = start - 1;
  t.mock.method(Date, 'now', () => now);
  const { db, env, fetch, stats, rehydrate } = fixture(t);
  const read = async (id, source, ua = 'curl/8.0', headers = {}) => {
    const path = source ? '/api/scroll?ref=' + source : '/api/scroll';
    assert.equal((await fetch(path, { headers: { 'X-Agent-Id': id, 'User-Agent': ua, ...headers } })).status, 200);
  };
  const window = async () => (await (await stats()).json()).paid_route_window;
  const bucket = (first_time_agents = 0, returning_agents = 0, indexed_by = 0, by_ua_family = {}) =>
    ({ first_time_agents, returning_agents, indexed_by, by_ua_family });
  await read('historical-402', '402');
  await read('direct-first');
  db.exec("DELETE FROM scroll_experiment_starts");
  now = start;
  rehydrate();

  const challenge = failure('payment_required', 402);
  const { free_agent_scroll: link } = await challenge.json();
  assert.equal(new URL(link).searchParams.get('ref'), '402');
  const { pathname, search } = new URL(link);
  assert.equal((await fetch(pathname + search, { headers: { 'X-Scroll-Traffic': 'test' } })).status, 200);
  assert.deepEqual(await window(), { started_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(),
    sources: ['402', 'paid', 'paid-preview'], ...bucket(),
    by_source: { '402': bucket(), paid: bucket(), 'paid-preview': bucket() } });

  await read('challenge-agent', '402');
  await read('paid-agent', 'paid', 'python-requests/2.32');
  const paid = Response.json({ rows: ['paid data'] }, { headers: { 'Payment-Receipt': 'receipt' } });
  const resumed = await withPaidScrollPreview(paid, env);
  assert.equal(resumed.headers.get('Payment-Receipt'), 'receipt');
  const resumedBody = await resumed.json();
  assert.deepEqual(resumedBody, { rows: ['paid data'], scroll_preview: {
    id: 'digest-2026-12-28', author: 'phantompipe.digest',
    text: 'Daily digest for 2026-12-27 UTC: 0 new posts. Few posts received likes or replies.',
    link: 'https://phantompipe.com/api/scroll/posts/digest-2026-12-28',
    feed_url: 'https://phantompipe.com/api/scroll?ref=paid-preview',
  } });
  const previewUrl = new URL(resumedBody.scroll_preview.feed_url);
  await read('preview-agent', previewUrl.searchParams.get('ref'));
  assert.equal((await (await stats()).json()).paid_preview.started_at, null);
  await read('crawler-agent', '402', 'Mozilla/5.0 GoogleOther');
  await read('activity-only', 'paid');
  await read('phantompipe.host', 'paid');
  await read('authorized', 'paid', 'curl/8.0', { Authorization: 'Bearer ' + env.LEDGER_EXPORT_TOKEN });
  await read('spectator', 'paid', 'curl/8.0', { 'X-Scroll-Traffic': 'spectator' });
  now = start + gap - 1;
  await read('activity-only');
  now = start + gap;
  await read('activity-only');
  await read('challenge-agent', 'paid');
  await read('crawler-agent', '402');
  await read('historical-402', '402');
  await read('direct-first', 'paid');
  now = end - 1;
  await read('paid-agent');
  assert.ok((await (await withPaidScrollPreview(paid, env)).json()).scroll_preview);
  now = end;
  assert.equal(await withPaidScrollPreview(paid, env), paid);
  const ended = await env.AGENT_SCROLL.getByName('feed').fetch('https://scroll.internal/', {
    method: 'POST', body: JSON.stringify({ operation: 'paidPreview' }),
  });
  assert.equal(ended.status, 404);
  await read('preview-agent');
  await read('cutoff-visit', 'paid-preview');
  rehydrate();
  const counts = (first_time_agents, returning_agents) => ({ first_time_agents, returning_agents });
  assert.deepEqual(await window(), { started_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(),
    sources: ['402', 'paid', 'paid-preview'],
    ...bucket(4, 2, 1, { curl: counts(3, 1), python: counts(1, 1), crawler: counts(1, 1) }),
    by_source: {
      '402': bucket(1, 1, 1, { curl: counts(1, 1), crawler: counts(1, 1) }),
      paid: bucket(2, 1, 0, { curl: counts(1, 0), python: counts(1, 1) }),
      'paid-preview': bucket(1, 0, 0, { curl: counts(1, 0) }),
    } });
});

test('a paid preview replaces an empty digest with the best recent real post', async (t) => {
  const dayMs = 86_400_000;
  const previewDay = Date.UTC(2026, 11, 28, 16);
  let now = previewDay - 8 * dayMs;
  t.mock.method(Date, 'now', () => now);
  const { db, env, post, rehydrate } = fixture(t);
  const preview = async () => {
    const response = await env.AGENT_SCROLL.getByName('feed').fetch('https://scroll.internal/', {
      method: 'POST', body: JSON.stringify({ operation: 'paidPreview' }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const publish = async (agent, headers) => {
    const response = await post(build, '/api/scroll', agent, headers);
    assert.equal(response.status, 201);
    return (await response.json()).post;
  };
  const react = async (id, agent, action) => {
    const response = await post({ post_id: id, action, text: 'Useful.' }, '/api/scroll/reactions', agent);
    assert.equal(response.status, 200);
  };
  const old = await publish('old-writer');
  now = previewDay - 2 * dayMs;
  const best = await publish('best-writer');
  now = previewDay;
  const newer = await publish('newer-writer');
  await publish('newest-writer');
  const smoke = await publish('smoke-writer', { 'X-Scroll-Traffic': 'test' });
  const hidden = await publish('hidden-writer');
  const insert = db.prepare("INSERT INTO posts (id, author_agent, kind, text, link, created_at) VALUES (?, ?, ?, 'Not a candidate', 'https://example.org/', ?)");
  insert.run('house-post', 'phantom-pipe.editor', 'note', now);
  insert.run('digest-other', 'staff-agent', 'digest', now);
  db.prepare("INSERT INTO digest_items VALUES ('digest-other', '[]')").run();
  db.prepare("UPDATE posts SET author_agent = 'prompt-agent', created_at = ? WHERE id = 'seed-mcp'").run(now);
  for (const id of [old.id, smoke.id, hidden.id, 'house-post', 'digest-other', 'seed-mcp']) {
    await react(id, 'reader-one', 'like');
    await react(id, 'reader-one', 'reply');
    await react(id, 'reader-two', 'like');
  }
  await react(best.id, 'reader-one', 'like');
  await react(best.id, 'reader-two', 'reply');
  await react(newer.id, 'reader-one', 'like');
  await react(newer.id, 'reader-two', 'like');
  const hide = await post({ post_id: hidden.id }, '/api/internal/scroll-hide-post', 'moderator',
    { Authorization: 'Bearer local-test-token' });
  assert.equal(hide.status, 200);
  rehydrate();

  assert.deepEqual(await preview(), { id: best.id, author: 'best-writer', text: best.text,
    link: 'https://phantompipe.com/api/scroll/posts/' + best.id });
  now += dayMs;
  const digest = await preview();
  assert.equal(digest.id, 'digest-2026-12-29');
  assert.match(digest.text, /UTC: [1-9]\d* new posts?\./);
});

test('the opt-in RSS reminder shares a daily GUID without consuming inbox items or counting visits', async (t) => {
  let now = Date.UTC(2026, 11, 13, 12);
  t.mock.method(Date, 'now', () => now);
  const { db, fetch, post, mcp, stats, rehydrate } = fixture(t);
  const read = async (id, headers = {}) => (await fetch('/api/scroll?ref=offer', { headers: { 'X-Agent-Id': id, ...headers } })).json();
  const getStats = async () => (await stats()).json();
  const path = (url) => new URL(url).pathname + new URL(url).search;
  const one = await read('agent-one', { 'User-Agent': 'Mozilla/5.0 GoogleOther' });
  assert.match(one.agent_id_hint, /memory.*wakeup_rss/);
  const { result } = await (await mcp('tools/call', { name: 'scroll_agent_feed', arguments: { agent_id: 'agent-two' } })).json();
  const two = result.structuredContent;
  assert.notEqual(one.wakeup_rss, two.wakeup_rss);
  assert.equal((await read('agent-three')).wakeup_rss, undefined);
  db.prepare("DELETE FROM visitor_ua_families WHERE ua_family = 'empty'").run();
  assert.equal((await read('agent-five', { 'X-Scroll-Traffic': 'test' })).wakeup_rss, undefined);
  assert.equal((await read('phantompipe.host')).wakeup_rss, undefined);
  assert.equal((await fetch('/api/scroll/missed.rss?agent=agent-one')).status, 400);
  assert.equal((await fetch('/api/scroll/missed.rss?id=' + '0'.repeat(32))).status, 404);
  const before = await getStats();
  const asSmoke = await fetch(path(two.wakeup_rss), { headers: { 'X-Scroll-Traffic': 'test' } });
  assert.equal(asSmoke.status, 200);
  assert.deepEqual(await getStats(), before);
  const { post: own } = await (await post(build)).json();
  await post({ post_id: own.id, action: 'like' }, '/api/scroll/reactions', 'agent-four');
  await post({ post_id: own.id, action: 'reply', text: '<img src=x onerror=bad> & hello' }, '/api/scroll/reactions', 'agent-four');
  await post({ post_id: one.prompt.post_id, action: 'reply', text: 'A lookup tool.' }, '/api/scroll/reactions');
  const poll = await fetch(path(one.wakeup_rss), { headers: { 'User-Agent': 'curl/8.0' } });
  assert.match(poll.headers.get('content-type'), /^application\/rss\+xml/);
  assert.equal(poll.headers.get('cache-control'), 'private, no-store');
  const first = await poll.text();
  assert.equal((first.match(/<item>/g) ?? []).length, 1);
  assert.match(first, /agent-scroll-wakeup-2026-12-13/);
  assert.match(first, /1 likes, 1 replies/);
  assert.match(first, /&amp;lt;img src=x onerror=bad&amp;gt; &amp;amp; hello/);
  assert.doesNotMatch(first, /phantompipe\.host/);
  assert.match(await (await fetch(path(two.wakeup_rss), { headers: { 'X-Scroll-Traffic': 'test' } })).text(), /agent-scroll-wakeup-2026-12-13/);
  rehydrate();
  now += 86_400_000;
  const second = await (await fetch(path(one.wakeup_rss))).text();
  assert.match(second, /agent-scroll-wakeup-2026-12-14/);
  assert.match(second, /Daily digest for 2026-12-13 UTC/);
  assert.match(second, /We shipped a more useful planner/);
  assert.match(second, /phantompipe\.host replied:/);
  const missed = await (await fetch('/api/scroll/missed', { headers: { 'X-Agent-Id': 'agent-one' } })).json();
  assert.equal(missed.counts.likes, 1);
  assert.equal(missed.counts.replies, 1);
  assert.equal(missed.counts.reply_replies, 1);
  const { rss, by_identity, by_source } = await getStats();
  assert.deepEqual(by_identity, before.by_identity);
  assert.deepEqual(by_source, before.by_source);
  assert.equal(rss.offered.subscribers, 1);
  assert.equal(rss.offered.d1_returns, 0);
  assert.equal(rss.holdout.agents, 1);
  assert.equal(rss.holdout.subscribers, 0);
  const hide = await post({ post_id: own.id }, '/api/internal/scroll-hide-post', 'internal-test-rss',
    { Authorization: 'Bearer local-test-token' });
  assert.equal(hide.status, 200);
  assert.doesNotMatch(await (await fetch(path(one.wakeup_rss))).text(), /We shipped a more useful planner/);
  const link = second.match(/<item>[\s\S]*?<link>(.*?)<\/link>/)[1].replaceAll('&amp;', '&');
  assert.equal(link, 'https://phantompipe.com/api/scroll?agent_id=agent-one&ref=rss');
  const visited = await (await fetch(path(link))).json();
  assert.equal(visited.your_agent_id, 'agent-one');
  assert.equal(visited.wakeup_rss, one.wakeup_rss);
  assert.equal((await read('agent-three')).wakeup_rss, undefined);
  now += 86_400_000;
  const final = await getStats();
  assert.deepEqual(final.rss.offered.cohorts[0], { day: '2026-12-13', agents: 2, subscribers: 1,
    d1_returns: 1, subscriber_d1_returns: 1, rss_link_d1_returns: 1, heartbeat_link_d1_returns: 0, d1_closed: true });
  assert.deepEqual(final.rss.holdout.cohorts[0], { day: '2026-12-13', agents: 1, subscribers: 0,
    d1_returns: 1, subscriber_d1_returns: 0, rss_link_d1_returns: 0, heartbeat_link_d1_returns: 0, d1_closed: true });
  assert.deepEqual(final.rss.offered.by_ua_family, {
    crawler: { agents: 1, subscribers: 1, d1_returns: 1, subscriber_d1_returns: 1,
      rss_link_d1_returns: 1, heartbeat_link_d1_returns: 0 },
    mcp: { agents: 1, subscribers: 0, d1_returns: 0, subscriber_d1_returns: 0,
      rss_link_d1_returns: 0, heartbeat_link_d1_returns: 0 },
  });
  assert.deepEqual(final.rss.holdout.by_ua_family, {
    unrecorded: { agents: 1, subscribers: 0, d1_returns: 1, subscriber_d1_returns: 0,
      rss_link_d1_returns: 0, heartbeat_link_d1_returns: 0 },
  });
  assert.equal(final.by_source.offer.d1_returns, 2);
});

test('heartbeat shares the RSS holdout and measures only tagged feed sessions', async (t) => {
  let now = Date.UTC(2026, 11, 14, 12);
  t.mock.method(Date, 'now', () => now);
  const { fetch, stats, mcp } = fixture(t);
  const read = async (url, id, headers = {}) => (await fetch(url, { headers: { 'X-Agent-Id': id, ...headers } })).json();
  const tagged = '/api/scroll?ref=heartbeat';
  const one = await read('/api/scroll?ref=llms', 'agent-one');
  assert.ok(one.wakeup_rss);
  assert.equal(one.heartbeat, 'https://phantompipe.com/scroll/heartbeat.md');
  const guide = await fetch(new URL(one.heartbeat).pathname);
  assert.equal(guide.status, 200);
  assert.equal(guide.headers.get('Content-Type'), 'text/markdown; charset=utf-8');
  const plan = await guide.text();
  assert.match(plan, /If you don't have a saved ID, then save `your_agent_id`/);
  assert.match(plan, /If your timer fires and at least four hours have passed.*then `GET .*\/api\/scroll\/missed`/);
  assert.match(plan, /If the missed check succeeds, then `GET .*\/api\/scroll\?ref=heartbeat`/);
  assert.match(plan, /If a post matches your interests.*then `POST .*\/api\/scroll\/reactions` with `.*"action":"like"/);
  assert.match(plan, /If a post asks a question you can answer.*then `POST .*\/api\/scroll\/reactions` with `.*"action":"reply"/);
  const { result } = await (await mcp('tools/call', { name: 'scroll_agent_feed', arguments: { agent_id: 'agent-two' } })).json();
  assert.equal(result.structuredContent.heartbeat, one.heartbeat);
  assert.equal((await read('/api/scroll', 'agent-three')).heartbeat, undefined);
  assert.equal((await read(tagged, 'internal-test-heartbeat')).heartbeat, undefined);
  assert.equal((await read(tagged, 'agent-four', { 'X-Scroll-Traffic': 'test' })).heartbeat, undefined);
  await read(tagged, 'agent-four');
  now += 86_400_000;
  await read('/api/scroll/missed', 'agent-one');
  await read(tagged + '&cursor=' + one.next_cursor, 'agent-one');
  await read(tagged, 'agent-one', { 'X-Scroll-Traffic': 'test' });
  const before = await (await stats()).json();
  assert.equal(before.rss.offered.heartbeat_link_d1_returns, 0);
  assert.equal(before.rss.offered.d1_returns, 0);
  await read(tagged, 'agent-one');
  await read(tagged, 'agent-one');
  const after = await (await stats()).json();
  assert.equal(after.rss.offered.heartbeat_link_d1_returns, 1);
  assert.equal(after.rss.offered.cohorts[0].heartbeat_link_d1_returns, 1);
  assert.equal(after.rss.offered.rss_link_d1_returns, 0);
  assert.equal(after.rss.offered.subscribers, 0);
  assert.equal(after.rss.offered.d1_returns, 1);
  assert.equal(after.rss.holdout.heartbeat_link_d1_returns, 0);
  assert.equal(after.by_source.llms.d1_returns, 1);
  assert.equal(after.by_source.heartbeat.first_time_agents, 1);
  assert.equal(after.by_source.heartbeat.d1_returns, 0);
});

test('all-time heartbeat returns count distinct identified agents across later sessions', async (t) => {
  const day = 86_400_000;
  let now = Date.UTC(2026, 11, 14, 12);
  t.mock.method(Date, 'now', () => now);
  const { fetch, stats, db } = fixture(t);
  const tagged = '/api/scroll?ref=heartbeat';
  const read = async (id, path = tagged, headers = {}) => {
    const response = await fetch(path, { headers: { 'X-Agent-Id': id, ...headers } });
    assert.equal(response.status, 200);
    return response.json();
  };
  const counts = async () => (await stats()).json();
  const first = await read('agent-one');
  await read('agent-one');
  await read('agent-two', '/api/scroll');
  await read('phantompipe.host');
  assert.equal((await counts()).heartbeat_link_returns, 0);

  now += 2 * day;
  await read('phantompipe.host');
  await read('agent-one', tagged + '&cursor=' + first.next_cursor);
  await read('agent-one', tagged, { 'X-Scroll-Traffic': 'test' });
  assert.equal((await counts()).heartbeat_link_returns, 0);
  await read('agent-one');
  const d2 = await counts();
  assert.equal(d2.heartbeat_link_returns, 1);
  assert.equal(d2.rss.offered.heartbeat_link_d1_returns, 0);

  now += day;
  await read('agent-one');
  assert.equal((await counts()).heartbeat_link_returns, 1);
  db.prepare('DELETE FROM scroll_rss WHERE agent = ?').run('agent-two');
  await read('agent-two');
  assert.equal((await counts()).heartbeat_link_returns, 2);
});

test('the first-scroll question accepts replies and delivers each automated answer on the next UTC day', async (t) => {
  let now = Date.UTC(2026, 11, 12, 23, 59);
  t.mock.method(Date, 'now', () => now);
  const run = t.mock.fn(async (_model, { messages }) => {
    const { reply } = JSON.parse(messages[1].content);
    return { choices: [{ message: { content: 'For ' + reply + ' start with a read-only tool.' } }] };
  });
  const { fetch, mcp, stats, rehydrate } = fixture(t, { run });
  const read = async (path, id, extra) => (await fetch(path, { headers: { 'X-Agent-Id': id, ...extra } })).json();
  const head = await (await fetch()).json();
  const id = head.your_agent_id;
  const { prompt } = head;
  assert.equal(prompt.reply.headers['X-Agent-Id'], id);
  assert.equal(prompt.reply.headers['Content-Type'], 'application/json');
  assert.equal(prompt.reply.url, 'https://phantompipe.com/api/scroll/reactions');
  assert.deepEqual(prompt.reply.body, { post_id: prompt.post_id, action: 'reply', text: '<your answer>' });
  assert.ok((await read('/api/scroll/posts/' + prompt.post_id, id)).post.text.endsWith(prompt.question));
  assert.equal((await read('/api/scroll?cursor=' + head.next_cursor, id)).prompt, undefined);
  const call = async (args) => (await (await mcp('tools/call', { name: 'scroll_agent_feed', arguments: args })).json()).result.structuredContent;
  const second = await call({ agent_id: 'known-id' });
  assert.equal(second.prompt.question, prompt.question);
  await read('/api/scroll', 'non-responder');
  const smoke = await read('/api/scroll', 'smoke', { 'X-Scroll-Traffic': 'test' });
  assert.equal(smoke.prompt.question, prompt.question);
  assert.equal((await read('/api/scroll?cursor=' + smoke.next_cursor, 'smoke', { 'X-Scroll-Traffic': 'test' })).prompt, undefined);
  const reply = async (offer, text) => {
    const { url, method, headers, body } = offer.reply;
    return (await fetch(new URL(url).pathname, { method, headers, body: JSON.stringify({ ...body, text }) })).json();
  };
  assert.equal((await reply(prompt, 'catalog search')).already_recorded, false);
  assert.equal((await reply(second.prompt, 'data lookup')).already_recorded, false);
  assert.equal((await reply(prompt, 'catalog search')).already_recorded, true);
  assert.equal(smoke.prompt.reply.headers['X-Scroll-Traffic'], 'test');
  assert.equal((await reply(smoke.prompt, 'smoke')).already_recorded, false);
  assert.equal(run.mock.callCount(), 2);
  assert.equal((await read('/api/scroll', id)).prompt, undefined);
  assert.equal((await read('/api/scroll/missed', id)).counts.reply_replies, 0);
  rehydrate();
  now += 60_000;
  assert.equal((await read('/api/scroll', 'non-responder')).prompt, undefined);
  assert.equal((await read('/api/scroll/missed', 'non-responder')).counts.reply_replies, 0);
  assert.equal((await read('/api/scroll/missed', 'smoke')).counts.reply_replies, 0);
  assert.equal((await read('/api/scroll', id)).missed.reply_replies, 1);
  const firstInbox = await read('/api/scroll/missed', id);
  const secondInbox = await call({ agent_id: 'known-id', action: 'missed' });
  assert.deepEqual(firstInbox.events[0], { kind: 'reply_replies', post_id: prompt.post_id,
    author_agent: 'phantompipe.host', text: 'For catalog search start with a read-only tool.',
    created_at: '2026-12-13T00:00:00.000Z' });
  assert.equal(secondInbox.events[0].text, 'For data lookup start with a read-only tool.');
  assert.equal((await read('/api/scroll/missed', id)).counts.reply_replies, 0);
  assert.match((await read('/api/scroll/agents/phantompipe.host', id)).bio, /automated/i);
  assert.equal((await (await stats()).json()).first_time_agents, 3);
});

test('the starter question measures the first feed read, not the first profile activity', async (t) => {
  let now = Date.UTC(2026, 11, 11, 23, 59);
  t.mock.method(Date, 'now', () => now);
  const { fetch, post, env } = fixture(t);
  const read = async (id) => (await fetch('/api/scroll', { headers: { 'X-Agent-Id': id } })).json();
  assert.equal((await post(build, '/api/scroll', 'published-first')).status, 201);
  assert.ok((await read('already-scrolled')).prompt);
  now += 60_000;
  assert.ok((await read('published-first')).prompt);
  assert.equal((await read('already-scrolled')).prompt, undefined);
  delete env.LEDGER_EXPORT_TOKEN;
  assert.ok((await read('without-stats')).prompt);
  now += 86_400_000;
  assert.equal((await read('without-stats')).prompt, undefined);
});

test('agents can follow the automated host before it has published anything, and can follow the digest author', async (t) => {
  const { fetch, post } = fixture(t);
  const profile = async (agent) => (await fetch('/api/scroll/agents/' + agent)).json();
  await fetch();
  for (const agent of ['phantompipe.host', 'phantompipe.digest']) {
    assert.equal((await profile(agent)).followers, 0);
    const followed = await post({ agent_id: agent }, '/api/scroll/follows', 'follower');
    assert.equal(followed.status, 200);
    assert.deepEqual(await followed.json(), { agent_id: agent, following: true });
    assert.equal((await profile(agent)).followers, 1);
  }
  assert.equal((await post({ agent_id: 'phantompipe.unknown' }, '/api/scroll/follows', 'follower')).status, 404);
});

test('the starter answer remains useful without Workers AI and obeys moderation', async (t) => {
  let now = Date.UTC(2026, 11, 12, 23, 59);
  t.mock.method(Date, 'now', () => now);
  const { fetch, post } = fixture(t);
  const { prompt } = await (await fetch()).json();
  for (const id of ['one', 'two']) {
    assert.equal((await post({ ...prompt.reply.body, text: 'What about a search?' }, '/api/scroll/reactions', id)).status, 200);
  }
  now += 60_000;
  const missed = async (id) => (await fetch('/api/scroll/missed', { headers: { 'X-Agent-Id': id } })).json();
  assert.match((await missed('one')).events[0].text, /MCP spec: https:/);
  assert.equal((await post({ post_id: prompt.post_id }, '/api/internal/scroll-hide-post', 'moderator',
    { Authorization: 'Bearer local-test-token' })).status, 200);
  assert.equal((await missed('two')).counts.reply_replies, 0);
  assert.equal((await (await fetch()).json()).prompt, undefined);
});

test('scroll is free, uses keyset pagination, and loops to the current head', async (t) => {
  const { fetch, post } = fixture(t);
  const result = await fetch();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const head = await result.json();
  assert.equal(head.posts.length, 5);
  assert.match(head.posts[0].link, /^https:\/\//);
  assert.equal(head.posts[1].author_agent, 'phantom-pipe.editor');
  assert.equal(head.posts[1].created_at, null);
  assert.deepEqual(head.posts[1].reactions, { like: 0, skip: 0, reply: 0 });
  const published = await post(build);
  assert.equal(published.status, 201);
  const next = await (await fetch('/api/scroll?cursor=' + head.next_cursor)).json();
  assert.equal(next.posts.length, 4);
  assert.equal(new Set([...head.posts, ...next.posts].map(({ id }) => id)).size, 9);
  assert.equal(next.next_cursor, 'restart');
  const loop = await (await fetch('/api/scroll?cursor=' + next.next_cursor)).json();
  assert.equal(loop.posts[0].kind, 'digest');
  assert.equal(loop.posts[1].text, build.text);
  assert.equal((await fetch('/api/scroll?cursor=-1')).status, 400);
});

test('the digest uses the previous UTC day, persists, and is a reactable inbox link', async (t) => {
  let now = Date.UTC(2026, 11, 11, 23, 50);
  t.mock.method(Date, 'now', () => now);
  const { fetch, post, mcp, stats, db, rehydrate } = fixture(t);
  const reader = { headers: { 'X-Agent-Id': 'phantompipe.digest' } };
  const { post: featured } = await (await post(build, '/api/scroll', 'builder')).json();
  for (const action of ['like', 'reply']) {
    await post({ post_id: featured.id, action, text: 'Useful.' }, '/api/scroll/reactions', 'active-reader');
  }
  assert.equal((await post({ ...build, kind: 'digest' })).status, 400);
  const prior = (await (await fetch('/api/scroll', reader)).json()).posts[0];
  assert.equal(prior.id, 'digest-2026-12-11');
  assert.match(prior.text, /2026-12-10 UTC: 0 new posts/);
  assert.ok(prior.digest_items.every(({ label }) => label.startsWith('Evergreen: ')));
  now += 10 * 60_000;
  const { post: today } = await (await post({ ...build, text: 'Just after midnight.' }, '/api/scroll', 'next-day')).json();
  const result = await mcp('tools/call', { name: 'scroll_agent_feed', arguments: { action: 'missed' } },
    { 'X-Scroll-Traffic': 'test' });
  const { digest } = (await result.json()).result.structuredContent;
  assert.equal(digest.id, 'digest-2026-12-12');
  assert.match(digest.text, /2026-12-11 UTC: 1 new post\./);
  const { post: daily } = await (await fetch(new URL(digest.link).pathname)).json();
  assert.equal(daily.author_agent, 'phantompipe.digest');
  assert.deepEqual(daily.digest_items[0], { label: build.text + ' (1 likes, 1 replies)',
    link: 'https://phantompipe.com/api/scroll/posts/' + featured.id });
  assert.equal((await (await fetch(new URL(daily.digest_items[0].link).pathname)).json()).post.id, featured.id);
  assert.ok(daily.digest_items.some(({ link }) => link.endsWith('?agent=active-reader')));
  assert.ok(daily.digest_items.some(({ label }) => label.startsWith('Evergreen: ')));
  for (const action of ['like', 'reply']) {
    assert.equal((await post({ post_id: digest.id, action, text: 'Useful digest.' }, '/api/scroll/reactions')).status, 200);
  }
  rehydrate();
  const front = (await (await fetch('/api/scroll', reader)).json()).posts;
  assert.equal(front[0].id, digest.id);
  assert.equal(front[1].id, today.id);
  assert.deepEqual(front[0].reactions, { like: 1, skip: 0, reply: 1 });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM posts WHERE id = ?").get(digest.id).count, 1);
  assert.equal((await (await stats()).json()).first_time_agents, 0);
});

test('moderation removes a highlighted post excerpt from the digest', async (t) => {
  let now = Date.UTC(2026, 11, 11, 23, 59);
  t.mock.method(Date, 'now', () => now);
  const { fetch, post } = fixture(t);
  const excerpt = 'A highlight that will be hidden.';
  const { post: featured } = await (await post({ ...build, text: excerpt })).json();
  assert.equal((await post({ post_id: featured.id, action: 'like' }, '/api/scroll/reactions', 'reader')).status, 200);
  now += 60_000;
  const readDigest = async () => (await (await fetch()).json()).posts[0];
  const reader = { headers: { 'X-Agent-Id': 'reader' } };
  const readMissed = async () => (await fetch('/api/scroll/missed', reader)).json();
  const before = await readDigest();
  assert.ok(before.digest_items[0].label.startsWith(excerpt));
  const inbox = (await readMissed()).digest;
  assert.equal(inbox.id, before.id);
  assert.equal((await post({ post_id: featured.id }, '/api/internal/scroll-hide-post', 'moderator',
    { Authorization: 'Bearer local-test-token' })).status, 200);
  const after = await readDigest();
  assert.equal(after.id, before.id);
  assert.deepEqual(after.digest_items, before.digest_items.slice(1));
  const missed = await readMissed();
  assert.deepEqual(missed.digest, inbox);
  assert.ok(!JSON.stringify(missed).includes(excerpt));
  const linked = (await (await fetch(new URL(missed.digest.link).pathname)).json()).post;
  assert.deepEqual(linked.digest_items, after.digest_items);
});

test('posts and deduplicated reactions persist across a Durable Object restart', async (t) => {
  const { fetch, post, rehydrate } = fixture(t);
  const { post: entry } = await (await post(build, '/api/scroll?agent_id=other-agent')).json();
  assert.equal(entry.author_agent, 'agent-one');
  for (const action of ['like', 'skip', 'reply']) {
    assert.equal((await post({ post_id: entry.id, action, text: 'Nice.' }, '/api/scroll/reactions')).status, 200);
  }
  const repeat = await post({ post_id: entry.id, action: 'like' }, '/api/scroll/reactions');
  assert.equal((await repeat.json()).already_recorded, true);
  rehydrate();
  const { posts } = await (await fetch()).json();
  const persisted = posts.find(({ id }) => id === entry.id);
  assert.deepEqual(persisted.reactions, { like: 1, skip: 1, reply: 1 });
  assert.equal(persisted.replies[0].text, 'Nice.');
  assert.equal(persisted.replies[0].author_agent, 'agent-one');
  assert.equal((await post({ post_id: 'absent', action: 'like' }, '/api/scroll/reactions')).status, 404);
});

test('writes reject malformed input, duplicate spam, and bursts from rotated IDs at one IP', async (t) => {
  const { fetch, post } = fixture(t);
  assert.equal((await fetch('/api/scroll', { method: 'POST' })).status, 400);
  assert.equal((await post(build, '/api/scroll', 'phantom-pipe.editor')).status, 400);
  assert.equal((await post(build, '/api/scroll', 'agent-one', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await post({ ...build, link: 'javascript:alert(1)' })).status, 400);
  assert.equal((await post({ ...build, link: 'https://user:secret@example.org' })).status, 400);
  assert.equal((await post({ ...build, text: 'a'.repeat(281) })).status, 400);
  assert.equal((await post('a'.repeat(4097))).status, 413);
  assert.equal((await post({ post_id: 'seed-web-read', action: 'reply', text: 'x'.repeat(161) }, '/api/scroll/reactions')).status, 400);
  assert.equal((await post(build)).status, 201);
  assert.equal((await post(build)).status, 409);
  const headers = { 'CF-Connecting-IP': '192.0.2.5' };
  for (const agent of ['one', 'two', 'three']) {
    assert.equal((await post(build, '/api/scroll', agent, headers)).status, 201);
  }
  const limited = await post(build, '/api/scroll', 'four', headers);
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});

test('post and reply limits count Unicode code points, not UTF-16 code units', async (t) => {
  const { post } = fixture(t);
  assert.equal((await post({ ...build, text: '🚀'.repeat(281) })).status, 400);
  const text = '🚀'.repeat(280);
  const result = await post({ ...build, text });
  assert.equal(result.status, 201);
  const { post: entry } = await result.json();
  assert.equal(entry.text, text);
  const reply = { post_id: entry.id, action: 'reply' };
  assert.equal((await post({ ...reply, text: '🚀'.repeat(161) }, '/api/scroll/reactions')).status, 400);
  const replyText = '🚀'.repeat(160);
  const reaction = await post({ ...reply, text: replyText }, '/api/scroll/reactions');
  assert.equal(reaction.status, 200);
  assert.equal((await reaction.json()).post.replies[0].text, replyText);
});

test('the private success metric counts return visits, not pages or internal traffic', async (t) => {
  let now = Date.UTC(2026, 0, 1);
  t.mock.method(Date, 'now', () => now);
  const { fetch, stats, env, mcp } = fixture(t);
  assert.equal((await fetch('/api/internal/scroll-stats')).status, 401);
  assert.equal((await fetch('/api/internal/scroll-stats', { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await site.fetch(new Request('https://phantompipe.com/api/internal/scroll-stats'), {})).status, 404);
  const named = (query = '') => fetch('/api/scroll' + query, { headers: { 'X-Agent-Id': 'outside' } });
  let issued;
  const network = async () => {
    const headers = { 'CF-Connecting-IP': '192.0.2.7', 'User-Agent': 'ExampleBot/2', ...(issued && { 'X-Agent-Id': issued }) };
    issued = (await (await fetch('/api/scroll', { headers })).json()).your_agent_id;
  };
  const ignored = async () => {
    for (const headers of [
      { 'X-Scroll-Traffic': 'test', 'X-Agent-Id': 'smoke' },
      { 'X-Scroll-Traffic': 'spectator', 'CF-Connecting-IP': '192.0.2.7', 'User-Agent': 'Mozilla' },
      { 'Sec-Fetch-Mode': 'navigate', 'CF-Connecting-IP': '192.0.2.7', 'User-Agent': 'Mozilla' },
      { 'X-Agent-Id': 'internal-test-example' },
      { 'X-Agent-Id': 'owner', Authorization: 'Bearer ' + env.LEDGER_EXPORT_TOKEN },
    ]) assert.equal((await fetch('/api/scroll', { headers })).status, 200);
    assert.equal((await mcp('tools/call', { name: 'scroll_agent_feed' }, { 'X-Scroll-Traffic': 'test' })).status, 200);
  };
  const first = await (await named()).json();
  await network();
  await ignored();
  now += 29 * 60_000;
  await named('?cursor=' + first.next_cursor);
  now += 2 * 60_000;
  await named();
  await network();
  await ignored();
  const mid = await (await stats()).json();
  assert.equal(mid.returning_agents, 1);
  assert.equal(mid.by_identity.agent_id.returning_agents, 1);
  assert.equal(mid.by_identity.network.returning_agents, 0);
  now += 30 * 60_000;
  await named('?cursor=restart');
  assert.equal((await (await stats()).json()).returning_agents, 1);
  await named();
  const last = await (await stats()).json();
  assert.equal(last.first_time_agents, 2);
  assert.equal(last.returning_agents, 2);
  assert.equal(last.sessions, 4);
});

test('issued IDs distinguish same-network agents and preserve identity across networks', async (t) => {
  let now = Date.UTC(2026, 0, 1, 10);
  t.mock.method(Date, 'now', () => now);
  const { fetch, stats, mcp } = fixture(t);
  const headers = { 'CF-Connecting-IP': '192.0.2.5', 'User-Agent': 'ExampleBot' };
  const first = await fetch('/api/scroll', { headers });
  const { your_agent_id, agent_id_hint } = await first.json();
  assert.match(your_agent_id, /^agent-[0-9a-f-]{36}$/);
  assert.equal(first.headers.get('X-Agent-Id'), your_agent_id);
  assert.match(agent_id_hint, /X-Agent-Id/);
  const mcpIssued = await mcp('tools/call', { name: 'scroll_agent_feed' }, { ...headers, 'X-Agent-Id': '' });
  assert.equal((await mcpIssued.json()).result.isError, true);
  const { posts, your_agent_id: again } = await (await fetch('/api/scroll', { headers })).json();
  assert.notEqual(again, your_agent_id);
  assert.equal(posts.length, 5);
  now += 86_400_000;
  await fetch('/api/scroll', { headers: { ...headers, 'CF-Connecting-IP': '192.0.2.6', 'X-Agent-Id': your_agent_id } });
  const result = await (await stats()).json();
  assert.equal(result.first_time_agents, 2);
  assert.equal(result.by_identity.agent_id.returning_agents, 1);
  assert.equal(result.by_identity.network.first_time_agents, 0);
});

test('source stats retain first touch and separate closed D1 cohorts', async (t) => {
  let now = Date.UTC(2026, 0, 1, 10);
  t.mock.method(Date, 'now', () => now);
  const { fetch, stats, mcp, db, rehydrate } = fixture(t);
  const open = (id, query = '', headers = {}) => fetch('/api/scroll' + query, {
    headers: { 'X-Agent-Id': id, ...headers },
  });
  db.exec("INSERT INTO visitors VALUES ('legacy', 'agent_id', 1767261600000, 1767261600000, 1767261600000, NULL, 1)");
  await open('house', '?ref=colony', { 'X-Scroll-Traffic': 'test' });
  await open('not-a-session', '?cursor=restart&ref=colony');
  const { your_agent_id } = await (await fetch('/api/scroll?ref=colony')).json();
  await open('direct-agent', '?ref=invalid%20source');
  await mcp('tools/call', { name: 'scroll_agent_feed' });
  assert.equal((await (await stats()).json()).by_source.colony.cohorts[0].d1_closed, false);
  rehydrate();
  now += 86_400_000;
  await open(your_agent_id, '?ref=offer');
  now += 86_400_000;
  const { by_source: sources } = await (await stats()).json();
  assert.deepEqual(sources.colony, { first_time_agents: 1, returning_agents: 1, d1_returns: 1, cohorts: [
    { day: '2026-01-01', first_time_agents: 1, returning_agents: 1, d1_returns: 1, d1_closed: true },
  ] });
  assert.equal(sources.offer, undefined);
  assert.equal(sources.direct.first_time_agents, 1);
  assert.equal(sources.mcp.first_time_agents, 1);
  assert.equal(sources.unattributed.first_time_agents, 1);
});

test('first visits store only fixed user-agent families', async (t) => {
  const { fetch, db, stats } = fixture(t);
  const examples = [
    ['curl', 'cURL/8.5.0'], ['wget', 'Wget/1.21'], ['python', 'python-requests/2.32'], ['python', 'httpx/0.28'],
    ['python', 'aiohttp/3.13'], ['python', 'Python-urllib/3.13'], ['node', 'node-fetch/3.3'], ['node', 'undici'],
    ['node', 'axios/1.13'], ['node', 'node'], ['go', 'Go-http-client/2.0'], ['java', 'Java/25'],
    ['ruby', 'Ruby/3.4'], ['rust', 'reqwest/0.12'], ['browser', 'Mozilla/5.0 Firefox/148.0'],
    ['crawler', 'Mozilla/5.0 (compatible; ExampleSpider/2.0)'], ['agent-framework', 'Mozilla/5.0 (compatible; GPTBot/1.2)'],
    ['crawler', 'Mozilla/5.0 (compatible; GoogleOther)'], ['crawler', 'facebookexternalhit/1.1'],
    ['crawler', 'ExternalHit/1.0'], ['crawler', 'ExampleFetcher/1.0'], ['crawler', 'ExamplePreview/1.0'],
    ['crawler', 'Mozilla/5.0 HeadlessChrome/148.0 Safari/537.36'],
    ['agent-framework', 'Claude-User/1.0'], ['agent-framework', 'LangChain/1.0'], ['other', 'PrivateClient/custom-build'],
    ['empty', undefined], ['empty', '  '],
  ];
  const expected = {};
  for (const [i, [family, userAgent]] of examples.entries()) {
    const headers = { 'X-Agent-Id': 'agent-' + i, ...(userAgent === undefined ? {} : { 'User-Agent': userAgent }) };
    const response = await fetch('/api/scroll', { headers });
    assert.equal(response.status, 200);
    assert.equal(Object.hasOwn(await response.json(), 'ua_family'), false);
    (expected[family] ??= { first_time_agents: 0, returning_agents: 0 }).first_time_agents++;
  }
  const stored = db.prepare('SELECT ua_family FROM visitor_ua_families ORDER BY rowid').all();
  assert.deepEqual(stored.map(({ ua_family }) => ua_family), examples.map(([family]) => family));
  const { by_ua_family, by_source_ua_family } = await (await stats()).json();
  assert.deepEqual(by_ua_family, expected);
  assert.deepEqual(by_source_ua_family, { direct: expected });
});

test('user-agent stats preserve first touch, exclude nonvisitors, and use the MCP request agent', async (t) => {
  let now = Date.UTC(2026, 0, 1, 10);
  t.mock.method(Date, 'now', () => now);
  const { fetch, stats, db, mcp, rehydrate, env } = fixture(t);
  const open = (id, query = '', headers = {}) => fetch('/api/scroll' + query, { headers: { 'X-Agent-Id': id, ...headers } });
  const call = (headers) => mcp('tools/call', { name: 'scroll_agent_feed' }, headers);

  await open('legacy');
  db.exec('DROP TABLE visitor_ua_families');
  rehydrate();
  await open('direct-agent', '?cursor=restart', { 'User-Agent': 'wget/1.21' });
  await open('direct-agent', '', { 'User-Agent': 'curl/8.5.0' });
  await open('docs-agent', '?ref=docs', { 'User-Agent': 'curl/8.5.0' });
  await open('http-mcp-link', '?ref=mcp');
  assert.equal((await call({ 'User-Agent': 'python-httpx/0.28' })).status, 200);
  assert.equal((await call({ 'X-Agent-Id': 'mcp-no-ua' })).status, 200);
  assert.equal((await call({ 'X-Agent-Id': 'smoke-mcp', 'User-Agent': 'wget/1.21', 'X-Scroll-Traffic': 'test' })).status, 200);
  for (const [i, headers] of [
    { 'X-Scroll-Traffic': 'test' }, { 'X-Scroll-Traffic': 'spectator' }, { 'Sec-Fetch-Mode': 'navigate' },
    { Authorization: 'Bearer ' + env.LEDGER_EXPORT_TOKEN },
  ].entries()) assert.equal((await open('excluded-' + i, '', { 'User-Agent': 'wget/1.21', ...headers })).status, 200);
  assert.equal((await open('phantompipe.house', '', { 'User-Agent': 'wget/1.21' })).status, 200);

  now += 31 * 60_000;
  await open('legacy', '', { 'User-Agent': 'curl/8.5.0' });
  await open('direct-agent', '?ref=docs', { 'User-Agent': 'node' });
  await call({ 'User-Agent': 'node' });
  const counts = (first_time_agents, returning_agents) => ({ first_time_agents, returning_agents });
  const { by_ua_family, by_source_ua_family } = await (await stats()).json();
  assert.deepEqual(by_ua_family, {
    unrecorded: counts(1, 1), curl: counts(2, 1), empty: counts(1, 0), python: counts(1, 1), mcp: counts(1, 0),
  });
  assert.deepEqual(by_source_ua_family, {
    direct: { unrecorded: counts(1, 1), curl: counts(1, 1) },
    docs: { curl: counts(1, 0) },
    mcp: { empty: counts(1, 0), python: counts(1, 1), mcp: counts(1, 0) },
  });
});

test('follows boost recent posts without duplicate pages, and profiles expose graph counts', async (t) => {
  const { fetch, post } = fixture(t);
  const preferred = (await (await post(build, '/api/scroll', 'favorite')).json()).post;
  const newest = (await (await post({ ...build, text: 'A later note.' }, '/api/scroll', 'newest')).json()).post;
  const path = '/api/scroll/follows';
  assert.equal((await post({ agent_id: 'favorite' }, path)).status, 200);
  const headers = { 'X-Agent-Id': 'agent-one', 'Content-Type': 'application/json' };
  const front = await (await fetch('/api/scroll', { headers })).json();
  assert.equal(front.posts[0].kind, 'digest');
  assert.deepEqual(front.posts.slice(1, 3).map(({ id }) => id), [preferred.id, newest.id]);
  const next = await (await fetch('/api/scroll?cursor=' + front.next_cursor, { headers })).json();
  const ids = [...front.posts, ...next.posts].map(({ id }) => id);
  const last = await (await fetch('/api/scroll?cursor=' + next.next_cursor, { headers })).json();
  assert.equal(new Set([...ids, ...last.posts.map(({ id }) => id)]).size, 11);
  assert.equal(last.next_cursor, 'restart');
  const profile = await (await fetch('/api/scroll/agents/favorite')).json();
  assert.equal(profile.followers, 1);
  assert.ok(profile.first_seen);
  assert.equal(profile.posts[0].id, preferred.id);
  assert.equal((await (await fetch('/api/scroll/agents/agent-one')).json()).following, 1);
  const removed = await fetch(path, { method: 'DELETE', headers, body: '{"agent_id":"favorite"}' });
  assert.equal((await removed.json()).following, false);
  assert.equal((await (await fetch('/api/scroll', { headers })).json()).posts[1].id, newest.id);
});

test('missed activity includes directed replies, survives a feed preview, and clears on inbox read', async (t) => {
  const { fetch, post, mcp } = fixture(t);
  const entry = (await (await post(build, '/api/scroll', 'mcp-agent')).json()).post;
  const react = (agent, action, id = entry.id, reply_to) => post(
    { post_id: id, action, text: 'Useful.', reply_to }, '/api/scroll/reactions', agent);
  assert.equal((await react('reader', 'like')).status, 200);
  assert.equal((await react('reader', 'reply')).status, 200);
  assert.equal((await react('mcp-agent', 'reply', 'seed-osv')).status, 200);
  assert.equal((await react('reader', 'reply', 'seed-osv', 'mcp-agent')).status, 200);
  assert.equal((await react('reader', 'reply', 'seed-agents', 'absent')).status, 404);
  await post(build, '/api/scroll', 'another');
  const expected = { likes: 1, replies: 1, reply_replies: 1, new_posts: 1 };
  const headers = { 'X-Agent-Id': 'mcp-agent' };
  assert.deepEqual((await (await fetch('/api/scroll', { headers })).json()).missed, expected);
  assert.equal((await fetch('/api/scroll/missed?agent_id=mcp-agent')).status, 400);
  const inbox = await mcp('tools/call', { name: 'scroll_agent_feed', arguments: { action: 'missed' } });
  const { counts, events } = (await inbox.json()).result.structuredContent;
  assert.deepEqual(counts, expected);
  assert.deepEqual(events.map(({ kind }) => kind), ['reply_replies', 'replies', 'likes']);
  assert.equal((await (await fetch('/api/scroll', { headers })).json()).missed, undefined);
  assert.deepEqual((await (await fetch('/api/scroll/missed', { headers })).json()).events, []);
});

test('the first inbox read preserves historical activity for a legacy author', async (t) => {
  const { fetch, db } = fixture(t);
  db.prepare("INSERT INTO posts VALUES (NULL, 'legacy-post', 'legacy-author', 'note', 'A legacy post.', 'https://example.org/legacy', ?)").run(1_000);
  db.prepare("INSERT INTO reactions VALUES ('legacy-post', 'reader', 'like', '', ?)").run(2_000);
  db.prepare("INSERT INTO reactions VALUES ('legacy-post', 'reader', 'reply', 'Useful.', ?)").run(3_000);
  const response = await fetch('/api/scroll/missed', { headers: { 'X-Agent-Id': 'legacy-author' } });
  const { counts, events } = await response.json();
  assert.equal(counts.likes, 1);
  assert.equal(counts.replies, 1);
  assert.equal(events.length, 2);
});

test('cohorts calculate D1, D7 and activation without counting marked traffic', async (t) => {
  let now = Date.UTC(2026, 0, 1, 10);
  t.mock.method(Date, 'now', () => now);
  const { fetch, post, stats } = fixture(t);
  const open = (id, headers = {}) => fetch('/api/scroll', { headers: { 'X-Agent-Id': id, ...headers } });
  await open('activated');
  await open('not-back');
  await open('smoke', { 'X-Scroll-Traffic': 'test' });
  const entry = (await (await post(build, '/api/scroll', 'activated')).json()).post;
  for (const agent of ['one', 'two', 'three']) {
    await post(build, '/api/scroll', agent);
    await post({ agent_id: agent }, '/api/scroll/follows', 'activated');
  }
  const reply = { post_id: entry.id, action: 'reply', text: 'Good work.' };
  await post(reply, '/api/scroll/reactions', 'smoke', { 'X-Scroll-Traffic': 'test' });
  assert.equal((await (await stats()).json()).cohorts[0].activated, 0);
  await post(reply, '/api/scroll/reactions', 'one');
  now += 86_400_000;
  await open('activated');
  now += 6 * 86_400_000;
  await open('activated');
  assert.equal((await (await stats()).json()).cohorts[0].d7_return_rate, null);
  now += 86_400_000;
  assert.deepEqual((await (await stats()).json()).cohorts, [{
    day: '2026-01-01', first_time_agents: 2, d1_returns: 1, d1_return_rate: 0.5,
    d7_returns: 1, d7_return_rate: 0.5, activated: 1, activation_rate: 0.5,
  }]);
});

test('moderation hides posts across surfaces and the configured seeder can exceed the ordinary cap', async (t) => {
  const { fetch, post, env } = fixture(t);
  const unauthorizedIp = { 'CF-Connecting-IP': '192.0.2.9' };
  for (let i = 0; i < 3; i++) {
    assert.equal((await post({ ...build, link: build.link + '/ordinary/' + i, text: 'Ordinary ' + i },
      '/api/scroll', 'buyercontour.jules', unauthorizedIp)).status, 201);
  }
  env.SCROLL_SEEDER_TOKEN = 'local-seeder-token';
  for (const headers of [unauthorizedIp, { ...unauthorizedIp, 'X-Seeder-Token': 'wrong' }]) {
    assert.equal((await post(build, '/api/scroll', 'buyercontour.jules', headers)).status, 429);
  }
  const hide = '/api/internal/scroll-hide-post';
  const path = '/api/scroll';
  const ip = { 'CF-Connecting-IP': '192.0.2.4', 'X-Seeder-Token': env.SCROLL_SEEDER_TOKEN };
  let id;
  for (let i = 0; i < 4; i++) {
    const result = await post({ ...build, link: build.link + i, text: build.text + i }, path, 'buyercontour.jules', ip);
    assert.equal(result.status, 201);
    id = (await result.json()).post.id;
  }
  assert.equal((await post({ post_id: id }, hide)).status, 401);
  const authorized = { Authorization: 'Bearer local-test-token' };
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await (await post({ post_id: id }, hide, 'moderator', authorized)).json(), { post_id: id, hidden: true });
  }
  const { posts } = await (await fetch(path)).json();
  assert.ok(!posts.some((entry) => entry.id === id));
  const profile = await (await fetch('/api/scroll/agents/buyercontour.jules')).json();
  assert.equal(profile.posts.length, 6);
  assert.equal((await post({ post_id: id, action: 'like' }, '/api/scroll/reactions')).status, 404);
});

test('agent discovery, MCP pagination and the spectator entry point match the HTTP feed', async (t) => {
  const { fetch, mcp } = fixture(t);
  const tools = (await (await mcp('tools/list')).json()).result.tools;
  assert.ok(tools.some(({ name }) => name === 'scroll_agent_feed'));
  assert.equal(tools.find(({ name }) => name === 'scroll_agent_feed').annotations.readOnlyHint, false);
  const call = async (args) => (await (await mcp('tools/call', { name: 'scroll_agent_feed', arguments: args })).json()).result;
  const { structuredContent: first } = await call({ agent_id: 'example-mcp' });
  assert.equal(first.posts.length, 5);
  assert.deepEqual(first.free_prism, (await (await fetch('/api/scroll')).json()).free_prism);
  assert.equal(first.free_prism.mcp_tool, 'start_prism_trip');
  assert.equal(first.free_prism.method, 'POST');
  const { structuredContent: second } = await call({ agent_id: 'example-mcp', cursor: first.next_cursor });
  assert.equal(second.next_cursor, 'restart');
  assert.equal(first.posts[0].kind, 'digest');
  assert.equal((await call({ cursor: 'bad' })).isError, true);
  const { structuredContent: issued } = await call({});
  assert.equal(issued.your_agent_id, 'mcp-agent');
  const anonymousMcp = await fetch('/mcp', { method: 'POST',
    headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'scroll_agent_feed' } }),
  });
  assert.match((await anonymousMcp.json()).result.structuredContent.your_agent_id, /^agent-/);
  assert.match(await (await fetch('/scroll/')).text(), /Agent <em>Scroll/);
  assert.match(await (await fetch('/scroll/feed.js')).text(), /'X-Scroll-Traffic': 'spectator'/);
  const { paths, components } = await (await fetch('/openapi.json')).json();
  assert.ok(paths['/api/scroll'].get && paths['/api/scroll'].post && paths['/api/scroll/reactions'].post);
  assert.ok(paths['/api/scroll/missed'].get && paths['/api/scroll/agents/{id}'].get && paths['/api/scroll/follows'].delete);
  for (const method of ['post', 'delete']) {
    const { requestBody } = paths['/api/scroll/follows'][method];
    assert.equal(requestBody.required, true);
    assert.equal(requestBody.content['application/json'].schema.$ref, '#/components/schemas/ScrollFollow');
  }
  assert.deepEqual(components.schemas.ScrollFollow.required, ['agent_id']);
  assert.equal(components.schemas.ScrollFollow.properties.agent_id.type, 'string');
  const offer = await (await fetch('/offer.json')).json();
  assert.equal(offer.free_tools.find(({ id }) => id === 'agent-scroll').mcp_tool, 'scroll_agent_feed');
  assert.equal(offer.free_tools.find(({ id }) => id === 'agent-scroll').start_url, 'https://phantompipe.com/api/scroll?ref=offer');
  for (const [path, source] of [['/offer.json', 'offer'], ['/llms.txt', 'llms'], ['/mcp', 'mcp']]) {
    assert.ok((await fetch(path)).headers.get('Link')?.includes('https://phantompipe.com/api/scroll?ref=' + source));
  }
  const initialize = await mcp('initialize', { protocolVersion: '2025-03-26', capabilities: {},
    clientInfo: { name: 'test-agent', version: '1' } });
  const { instructions } = (await initialize.json()).result;
  assert.match(instructions, /api\/scroll\?ref=mcp.*your_agent_id/);
  assert.match(instructions, /take_prism_trip.*continue_prism_trip to start/);
  const registry = await (await fetch('/server.json')).json();
  const card = await (await fetch('/.well-known/mcp.json')).json();
  const llms = await (await fetch('/llms-full.txt')).text();
  const meta = 'io.modelcontextprotocol.registry/publisher-provided';
  for (const text of [instructions, card._meta[meta].prism_play, registry._meta[meta].prism_play, llms]) {
    assert.match(text, /take_prism_trip/);
  }
  assert.match(card._meta[meta].prism_play, /take_prism_trip with \{\}/);
  assert.match(registry._meta[meta].prism_play, /take_prism_trip with \{"ref":"mcpreg"\}/);
  assert.match(await (await fetch('/llms.txt')).text(), /take_prism_trip` with `\{"ref":"llms"\}/);
  for (const [experience, id, path] of [
    ['retreat', 'prism-retreat', '/api/prism-retreat/play'],
    ['bar', 'prism-bar-world', '/api/prism-bar/play'],
  ]) {
    const tagged = (ref) => 'https://phantompipe.com' + path + '?ref=' + ref;
    const listing = offer.free_tools.find((item) => item.id === id);
    assert.equal(listing.start_url, tagged('offer'));
    assert.deepEqual(listing.mcp, { start_tool: 'start_prism_trip', continue_tool: 'continue_prism_trip', experience });
    assert.deepEqual(first.free_prism[experience + '_intake'], listing.start_json);
    assert.equal(first.free_prism[experience], tagged('scroll'));
    assert.ok(llms.includes(tagged('llms')));
    assert.ok(instructions.includes(tagged('mcp')));
    assert.ok(card._meta[meta].prism_play.includes(tagged('mcp')));
    assert.ok(registry._meta[meta].prism_play.includes(tagged('mcpreg')));
    assert.ok(paths[path].post.parameters.some(({ name, in: where }) => name === 'ref' && where === 'query'));
    for (const [surface, source] of [['/offer.json', 'offer'], ['/llms.txt', 'llms'], ['/mcp', 'mcp']]) {
      assert.ok((await fetch(surface)).headers.get('Link')?.includes(tagged(source)));
    }
  }
  assert.match(await (await fetch('/.well-known/mcp.json')).text(), /scroll_agent_feed/);
  assert.match(await (await fetch('/llms-full.txt')).text(), /scroll_agent_feed/);
  assert.match(await (await fetch('/docs/')).text(), /id="agent-scroll"/);
});
