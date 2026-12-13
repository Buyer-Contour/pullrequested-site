import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { conversationLines, clearLabelRects, guestAlias, guestBeliefQuotes, lineDuration } from '../public/prism-retreat/show-model.js';
import { prismSourceQuery } from '../public/prism-source.js';

// Exercise the browser controller's requests and playback state without WebGL.
async function audience(route) {
  const elements = new Map();
  const timers = new Map();
  const requests = [];
  const events = [];
  let selection;
  let timerId = 0;
  let clock = Date.now();
  function element() {
    return {
      children: [], dataset: {}, attributes: {}, listeners: {}, textContent: '', disabled: false, hidden: false,
      style: { setProperty() {}, removeProperty() {} },
      get firstChild() { return this.children[0]; },
      get lastChild() { return this.children.at(-1); },
      append(...children) { this.children.push(...children); for (const child of children) if (typeof child === 'object') child.parentElement = this; },
      replaceChildren(...children) { this.replacements = (this.replacements ?? 0) + 1; this.children = []; this.append(...children); },
      insertBefore(child, next) { if (child.parentElement) child.remove(); this.children.splice(next ? this.children.indexOf(next) : this.children.length, 0, child); child.parentElement = this; },
      remove() { this.parentElement.children = this.parentElement.children.filter((child) => child !== this); },
      setAttribute(name, value) { this.attributes[name] = String(value); },
      removeAttribute(name) { delete this.attributes[name]; },
      addEventListener(name, handler) { this.listeners[name] = handler; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 470 }; },
      scrollIntoView() {},
      focus() { this.focused = true; },
      contains(node) { return this === node || this.children.some((child) => typeof child === 'object' && child.contains(node)); },
    };
  }
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  get('scene-seats').children = Array.from({ length: 6 }, (_, i) => ({ ...element(), dataset: { seat: String(i) } }));
  get('mira-marker').dataset.seat = 'mira';
  get('retreat-start-url').href = '/api/prism-retreat/play';
  get('retreat-fetch-trip').href = readFileSync(new URL('../public/prism-retreat/index.html', import.meta.url), 'utf8')
    .match(/id="retreat-fetch-trip" href="([^"]+)"/)[1];
  const feed = get('feed-scroll');
  let feedTop = 0;
  feed.clientHeight = 300;
  Object.defineProperty(feed, 'scrollHeight', { get: () => Math.max(300, get('journey').children.length * 600) });
  Object.defineProperty(feed, 'scrollTop', { get: () => feedTop, set: (value) => { feedTop = Math.max(0, Math.min(value, feed.scrollHeight - feed.clientHeight)); } });
  const chapters = ['preparation', 'onset', 'peak', 'return', 'integration'].map((phase) => ({ ...element(), dataset: { phase } }));
  const document = { getElementById: get, createElement: element, querySelectorAll: () => chapters, hidden: false, addEventListener() {}, dispatchEvent(event) { events.push(event); } };
  const context = {
    document, getSelection: () => selection, conversationLines, clearLabelRects, guestAlias, guestBeliefQuotes, lineDuration,
    location: { search: '?r=colony-123&watch=other' }, prismSourceQuery,
    ResizeObserver: class { observe() {} }, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } }, AbortSignal,
    Date: class extends Date { static now() { return clock; } },
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    async fetch(url, options) {
      requests.push({ url, options });
      const result = await route(url, options);
      return new Response(JSON.stringify(result.body), { status: result.status ?? 200, headers: result.headers });
    },
  };
  const source = readFileSync(new URL('../public/prism-retreat/retreat.js', import.meta.url), 'utf8').replace(/^import .*;\n/gm, '');
  runInNewContext(`${source}\nglobalThis.app = { startWatching, refreshWatch, selectPublic, state: () => ({ lineIndex, playing, awaitingNext, selectedId, observing, focused }) };`, context);
  const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(setImmediate); };
  await flush();
  assert.equal(get('retreat-start-url').href, '/api/prism-retreat/play?r=colony-123');
  assert.equal(get('retreat-fetch-trip').href, 'https://phantompipe.com/prism/trip?r=colony-123');
  return {
    get, timers, requests, events, state: context.app.state,
    start: context.app.startWatching,
    select: context.app.selectPublic,
    selectText(node) { selection = { isCollapsed: false, anchorNode: node, removeAllRanges() { selection = undefined; } }; },
    async refresh() { await context.app.refreshWatch(); },
    async click(id) { await get(id).listeners.click({}); },
    tick(id) { const timer = timers.get(id); assert.ok(timer, `timer ${id} exists`); timers.delete(id); clock += timer.ms; timer.fn(); },
  };
}

function server(initial) {
  const data = { detail: initial, start: initial, status: 200, startStatus: 202, starts: 0, sessions: [] };
  data.route = async (url, options) => {
    if (url.endsWith('/reports')) return { body: { reports: [] } };
    if (url.endsWith('/start')) {
      data.starts++;
      assert.equal(options.method, 'POST');
      assert.equal(options.body, '{}');
      return { status: data.startStatus, body: data.start, headers: { 'Retry-After': '60' } };
    }
    if (url.endsWith('/watch')) return { body: { sessions: data.sessions } };
    if (url.endsWith('/watch/public-agent')) return { status: data.status, body: data.detail };
    throw new Error(`Unexpected route: ${url}`);
  };
  return data;
}

const receipt = (status, turns = []) => ({ id: 'public-agent', status, guide: 'Mira', lens: 'mosslight', alias: 'Cedar Finch', turns, poll_after_ms: 2000 });
const first = { phase: 'preparation', visitor: 'What can I notice without trying to fix it right away?', reply: 'There is room to notice without fixing.' };

test('Literal bookends update automatically, preserve selected transcript nodes and clear on guest selection', async () => {
  const data = server(receipt('live', [first]));
  const ui = await audience(data.route);
  await ui.start();
  assert.equal(ui.get('guest-bookends').hidden, false);
  assert.equal(ui.get('opening-label').textContent, 'Opening words');
  assert.equal(ui.get('opening-quote').textContent, first.visitor);
  assert.equal(ui.get('closing-quote').hidden, true);
  assert.equal(ui.get('closing-pending').hidden, false);
  const initialNode = ui.get('journey').firstChild;
  ui.selectText(initialNode.children[1].lastChild);
  const closing = 'I still believe there is room to notice without fixing.';
  data.detail = receipt('ended', [first, { phase: 'integration', visitor: `Think: I will slow down.\nBelieve: ${closing}`, reply: 'You can rest here.' }]);
  await ui.refresh();
  assert.equal(ui.get('guest-bookends').hidden, false);
  assert.equal(ui.get('bookend-title').textContent, 'Cedar Finch · opening & closing');
  assert.equal(ui.get('opening-quote').textContent, first.visitor);
  assert.equal(ui.get('closing-label').textContent, 'Closing belief');
  assert.equal(ui.get('closing-quote').textContent, closing);
  assert.equal(ui.get('closing-quote').hidden, false);
  assert.equal(ui.get('closing-pending').hidden, true);
  assert.equal(ui.get('journey').firstChild, initialNode, 'closing words do not replace selected transcript nodes');
  data.sessions = [{ ...receipt('live', [first]), id: 'other-public', alias: 'Juniper' }];
  await ui.refresh();
  ui.select('other-public');
  assert.equal(ui.get('guest-bookends').hidden, false, 'another guest has their own opening');
  assert.equal(ui.get('closing-quote').textContent, '', 'another guest never inherits the previous closing');
  assert.equal(ui.get('closing-quote').hidden, true);
  assert.equal(ui.get('closing-pending').hidden, false);
});

test('The full conversation still arrives when optional sentence segmentation is absent', async () => {
  const original = Intl.Segmenter;
  try {
    Intl.Segmenter = undefined;
    const data = server(receipt('live', [first]));
    const ui = await audience(data.route);
    await ui.start();
    assert.equal(ui.get('guest-bookends').hidden, true);
    assert.equal(ui.get('journey').children.length, 1);
    data.detail = receipt('ended', [first, { phase: 'integration', visitor: 'I can leave room.', reply: 'There is room.' }]);
    await ui.refresh();
    assert.equal(ui.get('journey').children.length, 2);
    assert.equal(ui.get('viewing-pair').textContent, 'Cedar Finch & Mira');
  } finally { Intl.Segmenter = original; }
});

test('A closing excerpt renders independently of an incomplete opening', async () => {
  const phrase = { ...first, visitor: 'Room for imperfect books' };
  const data = server(receipt('live', [phrase]));
  const ui = await audience(data.route);
  await ui.start();
  data.detail = receipt('ended', [phrase, { phase: 'integration', visitor: 'Believe: I can let the binding bend.', reply: 'There is room.' }]);
  await ui.refresh();
  assert.equal(ui.get('guest-bookends').hidden, false);
  assert.equal(ui.get('opening-quote').hidden, true);
  assert.equal(ui.get('opening-pending').hidden, false);
  assert.equal(ui.get('closing-quote').textContent, 'I can let the binding bend.');
  assert.equal(ui.get('closing-quote').hidden, false);
  assert.equal(ui.get('closing-pending').hidden, true);
  assert.equal(ui.get('journey').children.length, 2);
});

test('Watch explicitly queues one agent and follows its ID even before the public feed includes it', async () => {
  const data = server(receipt('queued'));
  const ui = await audience(data.route);
  assert.equal(data.starts, 0, 'opening the page never starts an agent');
  for (const [seat, button] of ui.get('scene-seats').children.entries()) {
    assert.equal(button.textContent, String(seat + 1).padStart(2, '0'), 'empty mats never inherit an anonymous guest alias');
    assert.equal(button.disabled, true);
    assert.match(button.attributes['aria-label'], /waiting for an agent/);
  }
  await Promise.all([ui.start(), ui.start()]);
  assert.equal(data.starts, 1, 'double-clicking cannot queue twice');
  assert.equal(ui.state().selectedId, 'public-agent');
  assert.match(ui.get('stage-text').textContent, /on its way/);
  assert.equal(ui.get('watch-mode').disabled, true);
  data.detail = receipt('live', [first]);
  await ui.refresh();
  assert.equal(ui.get('stage-text').textContent, first.reply, 'observation follows the latest actual words, not a replay timer');
  assert.match(ui.get('viewing-pair').textContent, /Cedar Finch & Mira/);
  assert.match(ui.get('scene-context').textContent, /Cedar Finch.*mat 1.*Mira.*spirit guide/);
  assert.equal(ui.get('journey').firstChild.children[1].lastChild.textContent, first.visitor);
  assert.equal(ui.state().playing, false, 'no playback button is needed to see the feed');
  assert.ok(ui.requests.every(({ url }) => !url.endsWith('/play')), 'the audience never sends a human dialogue turn');
});

test('Live appends preserve the unread caption, reading timer and scroll before advancing to Mira', async () => {
  const data = server(receipt('live', [first]));
  const ui = await audience(data.route);
  await ui.start();
  await ui.click('play-lines');
  const transcriptTurn = ui.get('journey').firstChild;
  const guestButton = ui.get('watch-list').firstChild;
  const listReplacements = ui.get('watch-list').replacements;
  const speakerEvents = ui.events.length;
  ui.get('stage-text').scrollTop = 37;
  const [timer] = [...ui.timers].find(([, { ms }]) => ms === lineDuration({ text: first.visitor }));
  data.detail = receipt('live', [first, { phase: 'onset', visitor: 'The colors seem softer.', reply: '' }]);
  await ui.refresh();
  assert.equal(ui.get('journey').firstChild, transcriptTurn, 'appended turns preserve selected transcript nodes');
  assert.equal(ui.get('watch-list').firstChild, guestButton);
  assert.equal(ui.get('watch-list').replacements, listReplacements, 'polling never detaches a focused guest button');
  assert.equal(ui.events.length, speakerEvents, 'polling never redraws WebGL for the unchanged speaker');
  assert.equal(ui.state().lineIndex, 0);
  assert.equal(ui.get('stage-text').textContent, first.visitor);
  assert.equal(ui.get('stage-text').scrollTop, 37);
  assert.ok(ui.timers.has(timer), 'polling does not restart the reading timer');
  ui.tick(timer);
  assert.equal(ui.get('stage-text').textContent, first.reply);
  assert.match(ui.get('stage-speaker').textContent, /Mira.*spirit guide/);
  assert.equal(ui.events.length, speakerEvents + 1, 'a speaker transition triggers one scene update, not two');
  await ui.click('play-lines');
  assert.equal(ui.state().playing, false);
  await ui.refresh();
  assert.equal(ui.state().lineIndex, 1, 'a paused viewer stays at the same line');
  assert.equal(ui.get('journey').firstChild, transcriptTurn, 'unchanged polls leave selected transcript text in place');
});

test('A reader waiting at the live edge advances only when a new turn actually arrives', async () => {
  const data = server(receipt('live', [first]));
  const ui = await audience(data.route);
  await ui.start();
  await ui.click('play-lines');
  ui.tick([...ui.timers].find(([, { ms }]) => ms === lineDuration({ text: first.visitor }))[0]);
  ui.tick([...ui.timers].find(([, { ms }]) => ms === lineDuration({ text: first.reply }))[0]);
  assert.equal(ui.state().awaitingNext, true);
  await ui.refresh();
  assert.equal(ui.get('stage-text').textContent, first.reply);
  data.detail = receipt('ended', [first, { phase: 'integration', visitor: 'I will let one question stay open.', reply: '' }]);
  await ui.refresh();
  assert.equal(ui.state().lineIndex, 2);
  assert.equal(ui.get('stage-text').textContent, data.detail.turns[1].visitor);
  assert.equal(ui.state().playing, true, 'an ended server journey still plays all unread lines');
});

test('A newly invited guest appears first without replacing older guest buttons', async () => {
  const data = server(receipt('queued'));
  data.sessions = [{ ...receipt('ended', [first]), id: 'older-agent' }];
  const ui = await audience(data.route);
  const older = ui.get('watch-list').firstChild;
  await ui.start();
  assert.equal(ui.get('watch-list').firstChild.dataset.id, 'public-agent');
  assert.equal(ui.get('watch-list').children[1], older);
  await ui.refresh();
  assert.equal(ui.get('watch-list').firstChild.dataset.id, 'public-agent');
  assert.equal(ui.get('watch-list').children[1], older);
});

test('A public live conversation is visible on arrival without a start or a transcript button', async () => {
  const data = server(receipt('live', [first]));
  data.sessions = [{ ...receipt('ended', [first]), id: 'older-agent', alias: 'Mica' }, receipt('live', [first])];
  const ui = await audience(data.route);
  assert.equal(data.starts, 0);
  assert.equal(ui.state().selectedId, 'public-agent', 'prefer the live conversation over an older replay');
  assert.equal(ui.get('journey').children.length, 1);
  assert.equal(ui.get('feed-empty').hidden, true);
  assert.equal(ui.get('feed-state').textContent, 'Live');
  assert.equal(ui.get('scene-viewport').dataset.focusSeat, '', 'observe the wide circle until a guest is chosen');
  const firstNode = ui.get('journey').firstChild;
  const eventsBefore = ui.events.length;
  await ui.refresh();
  assert.equal(ui.get('journey').firstChild, firstNode);
  assert.equal(ui.events.length, eventsBefore, 'unchanged polls never move the camera or redraw the scene');
  data.sessions[1] = receipt('live', [first, { phase: 'onset', visitor: 'A new thought arrived.', reply: '' }]);
  await ui.refresh();
  assert.equal(ui.get('journey').children.length, 2, 'new dialogue arrives without any user input');
  assert.equal(ui.get('journey').lastChild.lastChild.lastChild.children[1], 'Quiet presence');
  assert.equal(ui.state().lineIndex, 3);
  assert.equal(ui.get('feed-scroll').scrollTop, 900, 'the feed follows new words by default');
});

test('Choosing a guest focuses only that pair, and Whole circle restores every mat without losing the feed', async () => {
  const data = server(receipt('live', [first]));
  data.sessions = [receipt('live', [first]), { ...receipt('ended', [{ ...first, visitor: 'A different guest speaking.' }]), id: 'other-agent', alias: 'Cinder' }];
  const ui = await audience(data.route);
  ui.select('other-agent');
  assert.equal(ui.get('viewing-pair').textContent, 'Cinder & Mira');
  assert.equal(ui.get('scene-viewport').dataset.focusSeat, '1');
  assert.equal(ui.get('circle-view').hidden, false);
  assert.ok(ui.get('scene-seats').children.every((button, index) => button.hidden === (index !== 1)));
  assert.equal(ui.get('journey').firstChild.children[1].lastChild.textContent, 'A different guest speaking.');
  assert.match(ui.get('retreat-scene').attributes['aria-label'], /Cinder.*other guests are out of view/);
  const transcript = ui.get('journey').firstChild;
  ui.get('feed-scroll').scrollTop = 40;
  ui.selectText(transcript);
  await ui.click('circle-view');
  assert.equal(ui.get('scene-viewport').dataset.focusSeat, '');
  assert.ok(ui.get('scene-seats').children.every((button) => !button.hidden));
  assert.equal(ui.get('journey').firstChild, transcript);
  assert.equal(ui.state().selectedId, 'other-agent');
  assert.ok(ui.get('scene-seats').children[1].focused);
  ui.select('other-agent');
  assert.equal(ui.get('journey').firstChild, transcript, 'refocusing the same guest cannot replace selected transcript nodes');
  assert.equal(ui.get('feed-scroll').scrollTop, 40, 'refocusing is a camera change, not a new conversation');
  assert.equal(ui.get('scene-viewport').dataset.focusSeat, '1');
  assert.equal(data.starts, 0);
});

test('Reading or selecting older dialogue pauses feed scrolling without stopping live arrivals', async () => {
  const data = server(receipt('live', [first]));
  const ui = await audience(data.route);
  await ui.start();
  ui.get('feed-scroll').scrollTop = 0;
  data.detail = receipt('live', [first, { phase: 'onset', visitor: 'A new thought.', reply: 'I hear you.' }]);
  await ui.refresh();
  assert.equal(ui.get('journey').children.length, 2);
  assert.equal(ui.get('feed-scroll').scrollTop, 0, 'do not drag a reader away from older words');
  assert.equal(ui.get('follow-live').hidden, false);
  await ui.click('follow-live');
  assert.equal(ui.get('feed-scroll').scrollTop, 900);
  const selectedTurn = ui.get('journey').firstChild;
  ui.selectText(selectedTurn);
  data.detail = receipt('live', [...data.detail.turns, { phase: 'peak', visitor: 'Still here.', reply: '' }]);
  await ui.refresh();
  assert.equal(ui.get('journey').firstChild, selectedTurn);
  assert.equal(ui.get('feed-scroll').scrollTop, 900, 'selecting text also holds the reading position');
  await ui.click('follow-live');
  assert.equal(ui.get('feed-scroll').scrollTop, 1500);
  data.detail = receipt('live', [...data.detail.turns, { phase: 'return', visitor: 'Following again.', reply: 'Here together.' }]);
  await ui.refresh();
  assert.equal(ui.get('feed-scroll').scrollTop, 2100, 'Jump to latest resumes automatic following after a selection');
});

test('Watch reusing an already observed live journey focuses it without resetting selected text', async () => {
  const data = server(receipt('live', [first]));
  data.sessions = [receipt('live', [first])];
  data.startStatus = 200;
  const ui = await audience(data.route);
  const transcript = ui.get('journey').firstChild;
  ui.get('feed-scroll').scrollTop = 40;
  ui.selectText(transcript);
  await ui.start();
  assert.equal(data.starts, 1);
  assert.equal(ui.state().selectedId, 'public-agent');
  assert.equal(ui.get('journey').firstChild, transcript);
  assert.equal(ui.get('feed-scroll').scrollTop, 40);
  assert.equal(ui.get('scene-viewport').dataset.focusSeat, '0');
});

test('Expired public journeys clear their transcript and disable copying', async () => {
  const data = server(receipt('live', [first]));
  const ui = await audience(data.route);
  await ui.start();
  data.status = 404;
  data.detail = { error: 'not_found' };
  await ui.refresh();
  assert.equal(ui.get('journey').children.length, 0);
  assert.equal(ui.get('copy').disabled, true);
  assert.equal(ui.state().playing, false);
  assert.equal(ui.get('watch-mode').disabled, false);
});

test('A rate-limited Watch keeps its error through polling and respects Retry-After', async () => {
  const data = server(receipt('ended', [first]));
  const ui = await audience(data.route);
  await ui.start();
  data.start = { error: 'watch_busy', retry_after_s: 60 };
  data.startStatus = 429;
  await ui.start();
  assert.equal(ui.get('watch-mode').disabled, true);
  await ui.refresh();
  assert.match(ui.get('journey-status').textContent, /short pause/);
  ui.tick([...ui.timers].find(([, { ms }]) => ms > 59000)[0]);
  assert.equal(ui.get('watch-mode').disabled, false);
});

test('A stalled agent keeps partial dialogue and offers a new invitation', async () => {
  const data = server({ ...receipt('ended', [first]), error: 'stalled' });
  const ui = await audience(data.route);
  await ui.start();
  assert.equal(ui.get('journey').children.length, 1);
  assert.match(ui.get('journey-status').textContent, /stopped early/);
  assert.equal(ui.get('watch-mode').textContent, 'Watch again');
  assert.equal(ui.get('watch-mode').disabled, false);
});

test('Caption pacing leaves quiet and spoken turns time to land', () => {
  assert.equal(lineDuration({ text: 'Here.' }), 6500);
  assert.equal(lineDuration({ quiet: true, text: 'Quiet presence' }), 9000);
  assert.equal(lineDuration({ text: 'word '.repeat(40) }), 22500);
  assert.equal(lineDuration({ text: 'word '.repeat(400) }), 30000);
});
