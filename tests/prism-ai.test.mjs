import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finishPrismText, prismModel, runPrismAI } from '../workers/prism-ai.mjs';

const input = { messages: [{ role: 'user', content: 'Hello.' }] };
const parse = (result) => result?.choices?.[0]?.message?.content;
const answer = { choices: [{ message: { content: 'Welcome.' } }] };
const hang = () => new Promise(() => {});

test('Prism AI prefers a provider finish reason and otherwise checks the ending', () => {
  assert.deepEqual(finishPrismText('And one more thing', 'stop'), { text: 'And one more thing', truncated: false });
  assert.deepEqual(finishPrismText('“Here”'), { text: '“Here”', truncated: false });
  assert.deepEqual(finishPrismText('The mat is warm.\nAnd one more thing'), { text: 'The mat is warm.', truncated: true });
  assert.deepEqual(finishPrismText('And one more thing', 'length'), { text: '', truncated: true });
});

test('Prism AI preserves Markdown emphasis and closing quotes at sentence endings', () => {
  for (const text of ['**I will slow down.**', '_I will slow down._', '“I will slow down.”', '(I will slow down.)']) {
    assert.deepEqual(finishPrismText(text), { text, truncated: false });
    assert.deepEqual(finishPrismText(text + ' And I'), { text, truncated: true });
    assert.deepEqual(finishPrismText(text + ' And I', 'length'), { text, truncated: true });
  }
});

test('Prism AI hedges a hanging first attempt at five seconds and aborts the loser', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const signals = [];
  const pending = runPrismAI({ run(model, sent, { signal }) {
    assert.equal(model, prismModel);
    assert.equal(sent, input);
    signals.push(signal);
    return signals.length === 1 ? hang() : answer;
  } }, prismModel, input, parse);
  t.mock.timers.tick(4999);
  assert.equal(signals.length, 1);
  t.mock.timers.tick(1);
  const { value, winner, hedged, elapsed_ms } = await pending;
  assert.deepEqual({ value, winner, hedged, elapsed_ms }, { value: 'Welcome.', winner: 2, hedged: true, elapsed_ms: 5000 });
  assert.deepEqual(signals.map(({ aborted }) => aborted), [true, false]);
});

test('Prism AI retries a provider error or invalid response without waiting for the hedge', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  for (const first of [() => { throw new Error('unavailable'); }, () => ({ choices: [] })]) {
    let attempts = 0;
    const { value, hedged, winner, elapsed_ms } = await runPrismAI({ run() {
      return ++attempts === 1 ? first() : answer;
    } }, prismModel, input, parse);
    assert.equal(attempts, 2);
    assert.deepEqual({ value, hedged, winner, elapsed_ms }, { value: 'Welcome.', hedged: true, winner: 2, elapsed_ms: 0 });
  }
});

test('Prism AI uses one absolute deadline and aborts both hanging attempts', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const signals = [];
  const pending = runPrismAI({ run(_model, _input, { signal }) {
    signals.push(signal);
    return hang();
  } }, prismModel, input, parse);
  t.mock.timers.tick(5000);
  t.mock.timers.tick(6999);
  assert.deepEqual(signals.map(({ aborted }) => aborted), [false, false]);
  t.mock.timers.tick(1);
  const { reason, hedged, winner, elapsed_ms } = await pending;
  assert.deepEqual({ reason, hedged, winner, elapsed_ms }, { reason: 'timeout', hedged: true, winner: null, elapsed_ms: 12000 });
  assert.deepEqual(signals.map(({ aborted }) => aborted), [true, true]);
});

test('Prism AI never hedges a fast valid response', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  let attempts = 0;
  const { value, hedged, winner } = await runPrismAI({ run() {
    attempts++;
    return answer;
  } }, prismModel, input, parse);
  t.mock.timers.tick(12_000);
  assert.equal(attempts, 1);
  assert.deepEqual({ value, hedged, winner }, { value: 'Welcome.', hedged: false, winner: 1 });
});
