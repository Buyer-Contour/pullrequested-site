import { checkRivals, fieldPrice, rivals, rivalsPath, rivalsSource, trackedFields } from './rival-sources.mjs';

const weekPattern = /^\d{4}-W\d{2}$/;
const day = 86_400_000;

export const seedWeek = {
  week: '2026-W48',
  taken_at: '2026-11-26T00:00:00.000Z',
  rows: [
    ['botto', 'auction', 'No live auction'],
    ['botto', 'current_period', "Period 16 'Borrowed Light', began 2026-10-06"],
    ['infinite-objects', 'xxl_wood_price', 'US$1,399'],
    ['infinite-objects', 'xxl_wood_availability', 'available'],
    ['infinite-objects', 'store_notice', 'Winter 2025 Notice: Due to the recent changes with international tariffs as well as ' +
      'supply chain challenges, we are currently out-of-stock of all acrylic units.'],
  ].map(([rival, field, value]) => ({
    rival, field, value, checked_at: '2026-11-26T00:00:00.000Z',
    source_url: field.startsWith('xxl_wood_') ? 'https://infiniteobjects.com/products/xxl-wood.js'
      : trackedFields.find((tracked) => tracked.rival.id === rival && tracked.field === field).source,
  })),
};

// Milo was first recorded live in 2026-W49 (served as baseline). The first later report whose previous value
// was still checked in 2026-W49 compares these fields with the 2026-11-26 sample instead, so changes since
// then are counted once, even after an outage carried the 2026-W49 value forward.
export const baselineCorrections = {
  week: '2026-W49',
  rows: [
    ['milo', 'shop_offer', 'November 2026 offer (title not recorded in the 2026-11-26 sample)'],
    ['milo', 'home', '6 rooms · 2 storeys · nine kinds growing · 1 part built by hand · 7 aims finished'],
  ].map(([rival, field, value]) => ({
    rival, field, value, checked_at: '2026-11-26T00:00:00.000Z',
    source_url: trackedFields.find((tracked) => tracked.rival.id === rival && tracked.field === field).source,
  })),
};

export function isoWeek(time) {
  const date = new Date(time);
  const thursday = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 3 - (date.getUTCDay() + 6) % 7));
  const firstThursday = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((thursday - firstThursday) / day - 3 + (firstThursday.getUTCDay() + 6) % 7) / 7);
  return `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

const json = (body, status = 200, headers = {}) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});

function failure(error, status, sourceAt = null, headers) {
  return json({ error, data_source: rivalsSource, source_retrieved_at: sourceAt }, status, headers);
}

const key = (row) => row.rival + ':' + row.field;
const date = (time) => time ? time.slice(0, 10) : null;

export function carryForward(rows, previous) {
  const before = new Map((previous?.rows ?? []).map((row) => [key(row), row]));
  return rows.map((row) => {
    if (row.value !== null) return row;
    const prior = before.get(key(row));
    return { ...row, value: prior?.value ?? null, checked_at: prior?.checked_at ?? null, unavailable: true };
  });
}

export function weeklyReport(snapshot, previous, selected) {
  const before = new Map((previous?.rows ?? []).map((row) => [key(row), row]));
  for (const correction of baselineCorrections.rows) {
    const prior = before.get(key(correction));
    if (prior?.checked_at && isoWeek(prior.checked_at) === baselineCorrections.week) before.set(key(correction), correction);
  }
  const names = new Map(rivals.map((rival) => [rival.id, rival.name]));
  const rows = snapshot.rows.filter((row) => selected.includes(row.rival)).map((row) => {
    const prior = before.get(key(row));
    const status = row.unavailable ? 'unavailable'
      : prior?.value == null ? 'baseline'
        : prior.value === row.value ? 'unchanged' : 'changed';
    return {
      rival: row.rival, rival_name: names.get(row.rival), field: row.field, status,
      value: row.value, previous_value: prior?.value ?? null,
      source_url: row.source_url, last_checked: date(row.checked_at), previous_checked: date(prior?.checked_at),
      price_usd: status === 'changed' ? fieldPrice : '0.00',
    };
  });
  const changed = rows.filter((row) => row.status === 'changed').length;
  return {
    week: snapshot.week,
    compared_with: previous?.week ?? null,
    rivals: selected,
    changed_fields: changed,
    price_per_changed_field_usd: fieldPrice,
    amount_usd: (changed * Number(fieldPrice)).toFixed(2),
    rows,
    data_source: rivalsSource,
    source_retrieved_at: snapshot.taken_at,
  };
}

export function createRivalChanges({ charge, check = checkRivals, now = Date.now }) {
  return async function handleRivalChanges(request, env) {
    if (request.method !== 'GET') {
      const response = failure('method_not_allowed', 405, null, { Allow: 'GET' });
      return request.method === 'HEAD' ? new Response(null, response) : response;
    }
    const params = new URL(request.url).searchParams;
    const current = isoWeek(now());
    const week = params.get('week') ?? current;
    if (!weekPattern.test(week)) return failure('invalid_week', 400);
    if (week > current) return failure('week_not_started', 400);
    const ids = rivals.map((rival) => rival.id);
    const selected = params.has('rivals') ? [...new Set(params.get('rivals').split(',').map((id) => id.trim()))] : ids;
    if (!selected.length || selected.some((id) => !ids.includes(id))) return failure('invalid_rivals', 400);
    selected.sort((a, b) => ids.indexOf(a) - ids.indexOf(b));

    let sourceAt = null;
    try {
      const store = env.RIVAL_SNAPSHOTS.getByName('rival-weeks');
      let { snapshot, previous } = await (await store.fetch('https://rivals.internal/week?week=' + week)).json();
      if (!snapshot) {
        if (week !== current) return failure('week_not_tracked', 404);
        const checked = await check(fetch, now());
        sourceAt = checked[0]?.checked_at ?? null;
        if (checked.every((row) => row.value === null)) return failure('rival_sources_unavailable', 502, sourceAt);
        const saved = await store.fetch('https://rivals.internal/week', {
          method: 'POST',
          body: JSON.stringify({ week, taken_at: sourceAt, rows: carryForward(checked, previous) }),
        });
        if (!saved.ok) return failure('rival_changes_unavailable', 503, sourceAt);
        ({ snapshot, previous } = await saved.json());
      }
      const result = weeklyReport(snapshot, previous, selected);
      sourceAt = result.source_retrieved_at;
      if (result.changed_fields === 0) return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
      return await charge(request, env, {
        amount: result.amount_usd,
        scope: rivalsPath + ':' + week + ':' + selected.join(','),
        description: `Rival changes ${week}: ${result.changed_fields} changed fields`,
        result,
        free: result.changed_fields === 0,
        source: rivalsSource,
      });
    } catch {
      return failure('rival_changes_unavailable', 503, sourceAt);
    }
  };
}

export class RivalSnapshots {
  constructor(ctx) {
    this.kv = ctx.storage.kv;
  }

  weeks(week) {
    if (!this.kv.get('seeded')) {
      this.kv.put('week:' + seedWeek.week, seedWeek);
      this.kv.put('seeded', true);
    }
    const snapshot = this.kv.get('week:' + week) ?? null;
    if (snapshot && 'compared_with' in snapshot) {
      return { snapshot, previous: snapshot.compared_with ? this.kv.get('week:' + snapshot.compared_with) ?? null : null };
    }
    const [before] = [...this.kv.list({ prefix: 'week:', end: 'week:' + week, reverse: true, limit: 1 })];
    return { snapshot, previous: before?.[1] ?? null };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/week') return new Response(null, { status: 404 });
    if (request.method === 'GET') return Response.json(this.weeks(url.searchParams.get('week')));
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const input = await request.json();
    if (!weekPattern.test(input.week) || !Array.isArray(input.rows)) return new Response(null, { status: 400 });
    const { snapshot, previous } = this.weeks(input.week);
    if (!snapshot) this.kv.put('week:' + input.week, { ...input, compared_with: previous?.week ?? null });
    return Response.json(this.weeks(input.week));
  }
}
