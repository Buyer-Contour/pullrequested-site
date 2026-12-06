import { checkRivals, fieldPrice, rivals, rivalsPath, rivalsSource, trackedFields } from './rival-sources.mjs';

const weekPattern = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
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
  const thursday = new Date(time);
  thursday.setUTCHours(0, 0, 0, 0);
  thursday.setUTCDate(thursday.getUTCDate() + 3 - (thursday.getUTCDay() + 6) % 7);
  const year = String(thursday.getUTCFullYear()).padStart(4, '0');
  const jan4 = new Date(year + '-01-04T00:00:00Z');
  const week = 1 + Math.round(((thursday - jan4) / day - 3 + (jan4.getUTCDay() + 6) % 7) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

const json = (body, status = 200, headers = {}) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', ...headers },
});

const key = (row) => row.rival + ':' + row.field;
const date = (time) => time ? time.slice(0, 10) : null;
const ids = rivals.map(({ id }) => id);

export function validRivalWeek(week) {
  return weekPattern.test(week) && week <= isoWeek(Date.parse(week.slice(0, 4) + '-12-28T00:00:00Z'));
}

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
    filter: { week: snapshot.week, rivals: selected },
    snapshot_date: date(snapshot.taken_at),
    data_source: rivalsSource,
    source_retrieved_at: snapshot.taken_at,
  };
}

const reportSchema = {
  type: 'object',
  required: ['week', 'compared_with', 'rivals', 'changed_fields', 'price_per_changed_field_usd', 'amount_usd', 'rows',
    'filter', 'snapshot_date', 'data_source', 'source_retrieved_at'],
  properties: {
    week: { type: 'string' }, compared_with: { type: ['string', 'null'] },
    rivals: { type: 'array', items: { enum: ids } }, changed_fields: { type: 'integer', minimum: 0 },
    price_per_changed_field_usd: { const: fieldPrice }, amount_usd: { type: 'string' },
    rows: { type: 'array', items: { type: 'object',
      required: ['rival', 'rival_name', 'field', 'status', 'value', 'previous_value', 'source_url', 'last_checked',
        'previous_checked', 'price_usd'],
      properties: {
        rival: { enum: ids }, rival_name: { type: 'string' }, field: { type: 'string' },
        status: { enum: ['changed', 'unchanged', 'baseline', 'unavailable'] },
        value: { type: ['string', 'null'] }, previous_value: { type: ['string', 'null'] },
        source_url: { type: 'string', format: 'uri' }, last_checked: { type: ['string', 'null'], format: 'date' },
        previous_checked: { type: ['string', 'null'], format: 'date' }, price_usd: { type: 'string' },
      } } },
    filter: { type: 'object', required: ['week', 'rivals'],
      properties: { week: { type: 'string' }, rivals: { type: 'array', items: { enum: ids } } } },
    snapshot_date: { type: ['string', 'null'], format: 'date' },
    data_source: { const: rivalsSource }, source_retrieved_at: { type: ['string', 'null'], format: 'date-time' },
  },
};

const servedW49 = [
  ['milo', 'catalog', 'Toys: Lantern by the door, Ledger bell; designs: greenhouse, log chalet'],
  ['milo', 'shop_offer', 'December 2026 Patron gift: Gingersnap house & winter pom-pom hat, from US$4.50 until 31 December'],
  ['milo', 'home', '6 rooms · 2 storeys · nine kinds growing · 1 part built by hand · 8 aims finished'],
  ...seedWeek.rows.map((row) => [row.rival, row.field, row.value]),
];
const exampleWeek = (week, checkedAt, unavailable = []) => ({
  week, taken_at: checkedAt,
  rows: servedW49.map(([rival, field, value]) => {
    const seeded = unavailable.includes(field) && seedWeek.rows.find((row) => row.field === field);
    return seeded ? { ...seeded, unavailable: true } : { rival, field, value, checked_at: checkedAt,
      source_url: trackedFields.find((tracked) => tracked.rival.id === rival && tracked.field === field).source };
  }),
});

export const rivalsExample = { rivals: ids.join(',') };
export const rivalsDiscovery = {
  queryParams: rivalsExample,
  querySchema: {
    type: 'object', required: ['rivals'], additionalProperties: false,
    properties: {
      rivals: { type: 'string', pattern: `^(${ids.join('|')})(,(${ids.join('|')})){0,${ids.length - 1}}$`,
        description: 'Comma-separated subset of ' + ids.join(', ') + '.' },
      week: { type: 'string', pattern: weekPattern.source,
        description: 'Optional ISO week (UTC) such as 2026-W49; default the current week. Past weeks must already be tracked.' },
    },
  },
  outputSchema: reportSchema,
  outputExample: weeklyReport(exampleWeek('2026-W50', '2026-12-07T09:00:00.000Z'),
    exampleWeek('2026-W49', '2026-12-03T17:54:45.042Z', ['xxl_wood_price', 'xxl_wood_availability']), ids),
};
const discoveryHint = 'Discovery only. Send GET with ?rivals=' + rivalsExample.rivals +
  ' (optionally &week=YYYY-Www), or POST that as JSON, without credentials for the weekly report; a week with no changes is free.';

async function readParams(request) {
  const query = new URL(request.url).searchParams;
  if (request.method === 'GET' || !request.body) return query;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(1024);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (length + value.byteLength > buffer.length) {
        void reader.cancel().catch(() => {});
        throw new Error();
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
  if (!text.trim()) return query;
  if (query.size) throw new Error();
  const body = JSON.parse(text);
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      Object.values(body).some((value) => typeof value !== 'string')) throw new Error();
  return new URLSearchParams(body);
}

const terms = { description: 'Weekly rival changes, ' + fieldPrice + ' per changed field',
  docsUrl: 'https://phantompipe.com/docs/#rival-changes', source: rivalsSource, discovery: rivalsDiscovery };

export function createRivalChanges({ charge, check = checkRivals, now = Date.now, isReadOnly = () => false }) {
  return async function handleRivalChanges(request, env) {
    let sourceAt = null;
    let filter = null;
    const failure = (error, status, next_step, headers) => json({
      error, next_step, filter, snapshot_date: date(sourceAt), data_source: rivalsSource, source_retrieved_at: sourceAt,
    }, status, headers);
    if (request.method !== 'GET' && request.method !== 'POST') {
      const response = failure('method_not_allowed', 405, 'Use GET or POST for rival changes.', { Allow: 'GET, POST' });
      return request.method === 'HEAD' ? new Response(null, response) : response;
    }
    let params;
    try { params = await readParams(request); }
    catch { return failure('invalid_body', 400, 'POST a JSON object with string rivals and optional week (in the body or the query, not both), or use GET.'); }
    if (!params.size) {
      return charge(request, env, { ...terms, amount: fieldPrice, scope: rivalsPath + ':discovery',
        discoveryOnly: { error: 'rivals_required', hint: discoveryHint } });
    }
    if ([...params.keys()].some((key) => !['week', 'rivals'].includes(key) || params.getAll(key).length > 1)) {
      return failure('invalid_query', 400, 'Provide week and rivals at most once each; omit any other query parameters.');
    }
    const current = isoWeek(now());
    const week = params.get('week') ?? current;
    if (!validRivalWeek(week)) return failure('invalid_week', 400, 'Use a real ISO week in YYYY-Www format, or omit week for the current UTC week.');
    const selected = params.has('rivals') ? [...new Set(params.get('rivals').split(',').map((id) => id.trim()))] : ids;
    if (!selected.length || selected.some((id) => !ids.includes(id))) {
      return failure('invalid_rivals', 400, 'Use a comma-separated subset of ' + ids.join(', ') + ', or omit rivals for all three.');
    }
    selected.sort((a, b) => ids.indexOf(a) - ids.indexOf(b));
    filter = { week, rivals: selected };
    if (week > current) return failure('week_not_started', 400, 'Use ' + current + ' or a previously tracked week.');

    try {
      const store = env.RIVAL_SNAPSHOTS.getByName('rival-weeks');
      const readOnly = isReadOnly(request);
      const weekUrl = 'https://rivals.internal/week?week=' + week + (readOnly ? '&read_only=1' : '');
      let { snapshot, previous } = await (await store.fetch(weekUrl)).json();
      if (!snapshot) {
        if (week !== current) return failure('week_not_tracked', 404, 'Omit week for the current UTC week or provide a tracked week.');
        const checked = await check(fetch, now());
        sourceAt = checked[0]?.checked_at ?? null;
        if (checked.every((row) => row.value === null)) return failure('rival_sources_unavailable', 502, 'Retry later; no payment was attempted.');
        snapshot = { week, taken_at: sourceAt, rows: carryForward(checked, previous) };
        if (!readOnly) {
          const saved = await store.fetch('https://rivals.internal/week', {
            method: 'POST', body: JSON.stringify(snapshot),
          });
          if (!saved.ok) return failure('rival_changes_unavailable', 503, 'Retry later; no payment was attempted.');
          ({ snapshot, previous } = await saved.json());
        }
      }
      const result = weeklyReport(snapshot, previous, selected);
      sourceAt = result.source_retrieved_at;
      if (result.changed_fields === 0) return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
      return await charge(request, env, {
        ...terms,
        amount: result.amount_usd,
        scope: rivalsPath + ':' + week + ':' + selected.join(','),
        description: `Rival changes ${week}: ${result.changed_fields} changed fields`,
        result,
        filter,
        free: false,
      });
    } catch {
      return failure('rival_changes_unavailable', 503, 'Retry the same URL later.');
    }
  };
}

export class RivalSnapshots {
  constructor(ctx) {
    this.kv = ctx.storage.kv;
  }

  weeks(week, readOnly = false) {
    const unseeded = !this.kv.get('seeded');
    if (unseeded && !readOnly) {
      this.kv.put('week:' + seedWeek.week, seedWeek);
      this.kv.put('seeded', true);
    }
    const virtualSeed = readOnly && unseeded ? seedWeek : null;
    const snapshot = this.kv.get('week:' + week) ?? (virtualSeed?.week === week ? virtualSeed : null);
    if (snapshot && 'compared_with' in snapshot) {
      return { snapshot, previous: snapshot.compared_with ? this.kv.get('week:' + snapshot.compared_with) ?? null : null };
    }
    const [before] = [...this.kv.list({ prefix: 'week:', end: 'week:' + week, reverse: true, limit: 1 })];
    const previous = before?.[1];
    return { snapshot, previous: virtualSeed && virtualSeed.week < week && (!previous || previous.week < virtualSeed.week)
      ? virtualSeed : previous ?? null };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/week') return new Response(null, { status: 404 });
    if (request.method === 'GET') {
      return Response.json(this.weeks(url.searchParams.get('week'), url.searchParams.get('read_only') === '1'));
    }
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    const input = await request.json();
    if (!weekPattern.test(input.week) || !Array.isArray(input.rows)) return new Response(null, { status: 400 });
    const { snapshot, previous } = this.weeks(input.week);
    if (!snapshot) this.kv.put('week:' + input.week, { ...input, compared_with: previous?.week ?? null });
    return Response.json(this.weeks(input.week));
  }
}
