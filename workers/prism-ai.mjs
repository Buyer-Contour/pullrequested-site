export const prismModel = '@cf/google/gemma-4-26b-a4b-it';
export const timeoutMs = 12_000;

export function finishPrismText(text, reason) {
  const truncated = reason === 'length' || reason === 'max_tokens' ||
    (reason == null && !!text && !/(?:[.!?…]["”’'»)\]*_]*|["”’'»][*_]*)$/u.test(text));
  if (!truncated) return { text, truncated };
  const sentences = text.matchAll(/[.!?…]+["”’'»)\]*_]*(?=\s|$)/gu);
  const last = Array.from(sentences).at(-1);
  return { text: last ? text.slice(0, last.index + last[0].length) : '', truncated };
}

export function runPrismAI(ai, model, input, parse, { timeout = timeoutMs, hedgeAfterMs = 5000, invalidReason = 'empty_response' } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    const controllers = [];
    let deadlineTimer, hedgeTimer;
    let failures = 0;
    let settled = false;

    function finish(winner, value, reason) {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      clearTimeout(hedgeTimer);
      controllers.forEach((controller, index) => {
        if (index + 1 !== winner) controller.abort();
      });
      resolve({ value, reason, winner, hedged: controllers.length > 1, elapsed_ms: Date.now() - started });
    }

    function failed(reason) {
      if (settled) return;
      if (Date.now() - started >= timeout) return finish(null, undefined, 'timeout');
      failures += 1;
      if (controllers.length === 1) attempt();
      else if (failures === controllers.length) finish(null, undefined, reason);
    }

    async function attempt() {
      if (settled || controllers.length === 2) return;
      if (controllers.length && Date.now() - started >= timeout) return finish(null, undefined, 'timeout');
      const controller = new AbortController();
      const number = controllers.push(controller);
      try {
        const result = await ai.run(model, input, { signal: controller.signal });
        if (settled) return;
        if (Date.now() - started >= timeout) return finish(null, undefined, 'timeout');
        const value = parse(result);
        if (value !== undefined) finish(number, value);
        else failed(invalidReason);
      } catch {
        failed('provider_error');
      }
    }

    if (!ai) return finish(null, undefined, 'missing_binding');
    if (timeout <= 0) return finish(null, undefined, 'timeout');
    if (hedgeAfterMs < timeout) hedgeTimer = setTimeout(attempt, hedgeAfterMs);
    deadlineTimer = setTimeout(() => finish(null, undefined, 'timeout'), timeout);
    attempt();
  });
}
