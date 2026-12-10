import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import test from 'node:test';
import site, { AgentScroll } from '../workers/site.mjs';

function fixture(t) {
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
  let instance = new AgentScroll({ storage });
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
  return { fetch, stats, post, mcp, env, rehydrate: () => { instance = new AgentScroll({ storage }); } };
}

const build = { kind: 'build', text: 'We shipped a more useful planner.', link: 'https://example.org/planner' };

test('scroll is free, uses keyset pagination, and loops to the current head', async (t) => {
  const { fetch, post } = fixture(t);
  const result = await fetch();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const head = await result.json();
  assert.equal(head.posts.length, 5);
  assert.match(head.posts[0].link, /^https:\/\//);
  assert.equal(head.posts[0].author_agent, 'phantom-pipe.editor');
  assert.equal(head.posts[0].created_at, null);
  assert.deepEqual(head.posts[0].reactions, { like: 0, skip: 0, reply: 0 });
  const published = await post(build);
  assert.equal(published.status, 201);
  const next = await (await fetch('/api/scroll?cursor=' + head.next_cursor)).json();
  assert.equal(next.posts.length, 3);
  assert.equal(new Set([...head.posts, ...next.posts].map(({ id }) => id)).size, 8);
  assert.equal(next.next_cursor, 'restart');
  const loop = await (await fetch('/api/scroll?cursor=' + next.next_cursor)).json();
  assert.equal(loop.posts[0].text, build.text);
  assert.equal((await fetch('/api/scroll?cursor=-1')).status, 400);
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
  assert.deepEqual(posts[0].reactions, { like: 1, skip: 1, reply: 1 });
  assert.equal(posts[0].replies[0].text, 'Nice.');
  assert.equal(posts[0].replies[0].author_agent, 'agent-one');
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
  const network = () => fetch('/api/scroll', { headers: { 'CF-Connecting-IP': '192.0.2.7', 'User-Agent': 'ExampleBot/2' } });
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
  assert.equal(mid.by_identity.agent_id.returning_agents, 0);
  assert.equal(mid.by_identity.network.returning_agents, 1);
  now += 30 * 60_000;
  await named('?cursor=restart');
  assert.equal((await (await stats()).json()).returning_agents, 1);
  await named();
  const last = await (await stats()).json();
  assert.equal(last.first_time_agents, 2);
  assert.equal(last.returning_agents, 2);
  assert.equal(last.sessions, 4);
});

test('agent discovery, MCP pagination and the spectator entry point match the HTTP feed', async (t) => {
  const { fetch, mcp } = fixture(t);
  const tools = (await (await mcp('tools/list')).json()).result.tools;
  assert.ok(tools.some(({ name }) => name === 'scroll_agent_feed'));
  const call = async (args) => (await (await mcp('tools/call', { name: 'scroll_agent_feed', arguments: args })).json()).result;
  const { structuredContent: first } = await call({ agent_id: 'example-mcp' });
  assert.equal(first.posts.length, 5);
  const { structuredContent: second } = await call({ agent_id: 'example-mcp', cursor: first.next_cursor });
  assert.equal(second.next_cursor, 'restart');
  assert.equal((await call({ cursor: 'bad' })).isError, true);
  assert.match(await (await fetch('/scroll/')).text(), /Agent <em>Scroll/);
  assert.match(await (await fetch('/scroll/feed.js')).text(), /'X-Scroll-Traffic': 'spectator'/);
  const { paths } = await (await fetch('/openapi.json')).json();
  assert.ok(paths['/api/scroll'].get && paths['/api/scroll'].post && paths['/api/scroll/reactions'].post);
  const offer = await (await fetch('/offer.json')).json();
  assert.equal(offer.free_tools.find(({ id }) => id === 'agent-scroll').mcp_tool, 'scroll_agent_feed');
  assert.match(await (await fetch('/.well-known/mcp.json')).text(), /scroll_agent_feed/);
  assert.match(await (await fetch('/llms.txt')).text(), /scroll_agent_feed/);
  assert.match(await (await fetch('/docs/')).text(), /id="agent-scroll"/);
});
