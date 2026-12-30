import { createHash } from 'node:crypto';
import { nextLinksSchema } from './next-routes.mjs';
import { chargeForResult, failure } from './pay-per-call.mjs';

export const csvCleanPath = '/api/mpp/csv-clean';
export const csvCleanDocs = 'https://phantompipe.com/docs/#csv-clean';
export const csvCleanPrice = '0.0015';
export const csvCleanDescription = 'Clean a CSV without dropping rows and return a separate change and validation log.';
const maxBytes = 200_000;
const maxRows = 5000;
const maxResultBytes = 512_000;
const source = 'Submitted CSV';
const encoder = new TextEncoder();
const text = { type: 'string' };
const column = { ...text, minLength: 1 };
const columns = { type: 'array', items: column };
const count = { type: 'integer', minimum: 0 };
const reasonToCount = {
  trimmed_whitespace: 'trimmed_count', blank_id: 'blank_id_count', duplicate_sku: 'duplicate_sku_count', missing_required: 'missing_required_count',
};
const exceptionProperties = {
  row: { type: 'integer', minimum: 1 }, field: text, before: text, after: text,
  status: { enum: ['changed', 'review'] }, reason: { enum: Object.keys(reasonToCount) },
};
const summaryProperties = Object.fromEntries(['rows_in', 'rows_out', ...Object.values(reasonToCount), 'total_flags'].map((name) => [name, count]));
const object = (properties) => ({ type: 'object', required: Object.keys(properties), properties });
const outputProperties = {
  route: { const: 'csv-clean' }, clean_csv: text, changes_csv: text, summary: object(summaryProperties),
  exceptions: { type: 'array', items: object(exceptionProperties) },
};
const exampleInput = { csv: 'id,sku,price\r\n0007," X1 ",\r\n0008,X2,2.00\r\n' };
const csvCleanDiscoveryProperties = {
  csv: { ...text, minLength: 1, maxLength: maxBytes }, id_column: column, sku_column: column,
  required_columns: columns, trim_columns: columns,
};
export const csvCleanDiscovery = {
  queryParams: exampleInput,
  querySchema: { type: 'object', additionalProperties: false, required: ['csv'], properties: csvCleanDiscoveryProperties },
  outputSchema: object({ ...outputProperties, next: nextLinksSchema }),
  outputExample: { ...clean(...prepare(exampleInput)), next: [] },
};

function parseCsv(csv) {
  const rows = [];
  let row = [];
  let value = '';
  let state = 'start';
  function finishField() {
    row.push(value);
    value = '';
    state = 'start';
  }
  function finishRow() {
    finishField();
    rows.push(row);
    if (rows.length > maxRows + 1) throw new Error('too_many_rows');
    row = [];
  }
  for (let index = 0; index < csv.length; index++) {
    const char = csv[index];
    if (state === 'quoted') {
      if (char !== '"') value += char;
      else if (csv[index + 1] === '"') { value += '"'; index++; }
      else state = 'closed';
    } else if (char === ',') finishField();
    else if (char === '\r' || char === '\n') {
      finishRow();
      if (char === '\r' && csv[index + 1] === '\n') index++;
    } else if (state === 'start' && char === '"') state = 'quoted';
    else {
      if (state === 'closed' || char === '"' || char === '\0') throw new Error('invalid_csv');
      value += char;
      state = 'plain';
    }
  }
  if (state === 'quoted') throw new Error('invalid_csv');
  if (state !== 'start' || row.length) finishRow();
  return rows;
}

function prepare(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.csv !== 'string' || !input.csv.trim()) {
    throw new Error('csv_required');
  }
  if (Object.keys(input).some((key) => !Object.hasOwn(csvCleanDiscoveryProperties, key))) throw new Error('invalid_columns');
  if (encoder.encode(input.csv).length > maxBytes) throw new Error('csv_too_large');
  const [header, ...rows] = parseCsv(input.csv.replace(/^\uFEFF/, ''));
  if (!header?.length || !rows.length) throw new Error('csv_header_and_rows_required');
  const names = header.map((name) => name.trim().toLowerCase());
  if (names.some((name) => !name) || new Set(names).size !== names.length || rows.some((row) => row.length !== header.length)) {
    throw new Error('invalid_csv_columns');
  }
  function columnIndex(name) {
    if (typeof name !== 'string') throw new Error('invalid_columns');
    const index = names.indexOf(name.trim().toLowerCase());
    if (index < 0) throw new Error('unknown_column');
    return index;
  }
  function indexes(key, fallback) {
    if (input[key] === undefined) return fallback < 0 ? [] : [fallback];
    if (!Array.isArray(input[key])) throw new Error('invalid_columns');
    return [...new Set(input[key].map(columnIndex))].sort((a, b) => a - b);
  }
  const id = input.id_column === undefined ? names.indexOf('id') : columnIndex(input.id_column);
  const sku = input.sku_column === undefined ? names.indexOf('sku') : columnIndex(input.sku_column);
  const required = indexes('required_columns', names.indexOf('price'));
  const trim = [...new Set([...indexes('trim_columns', -1), ...(sku < 0 ? [] : [sku])])].sort((a, b) => a - b);
  return [header, rows, { id, sku, required, trim }];
}

function toCsv(rows) {
  return rows.map((row) => {
    if (row.length === 1 && row[0] === '') return '""';
    return row.map((value) => /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join(',');
  }).join('\r\n') + '\r\n';
}

function clean(header, rows, { id, sku, required, trim }) {
  const summary = { rows_in: rows.length, rows_out: rows.length, trimmed_count: 0, blank_id_count: 0,
    duplicate_sku_count: 0, missing_required_count: 0, total_flags: 0 };
  const exceptions = [];
  let exceptionChars = 0;
  const skuCounts = new Map();
  if (sku >= 0) {
    for (const row of rows) {
      const value = row[sku].trim();
      if (value) skuCounts.set(value, (skuCounts.get(value) ?? 0) + 1);
    }
  }
  const cleaned = rows.map((row, index) => {
    const result = [...row];
    const flag = (column, reason, status = 'review') => {
      exceptionChars += header[column].length + row[column].length + result[column].length;
      if (exceptionChars > maxResultBytes || exceptions.length >= 10_000) throw new Error('csv_result_too_large');
      exceptions.push({ row: index + 1, field: header[column], before: row[column], after: result[column], status, reason });
      summary[reasonToCount[reason]]++;
    };
    for (const column of trim) {
      result[column] = row[column].trim();
      if (result[column] !== row[column]) flag(column, 'trimmed_whitespace', 'changed');
    }
    if (id >= 0 && !result[id].trim()) flag(id, 'blank_id');
    if (sku >= 0 && skuCounts.get(result[sku]) > 1) flag(sku, 'duplicate_sku');
    for (const column of required) if (!result[column].trim()) flag(column, 'missing_required');
    return result;
  });
  summary.total_flags = exceptions.length;
  const changeColumns = Object.keys(exceptionProperties);
  return { route: 'csv-clean', clean_csv: toCsv([header, ...cleaned]),
    changes_csv: toCsv([changeColumns, ...exceptions.map((entry) => changeColumns.map((key) => String(entry[key])))]),
    summary, exceptions };
}

async function readInput(request) {
  const type = request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  if (type && !['application/json', 'text/csv'].includes(type)) throw new Error('invalid_content_type');
  const limit = type === 'text/csv' ? maxBytes : 2 * maxBytes;
  if (!request.body) throw new Error('csv_required');
  if (Number(request.headers.get('Content-Length')) > limit) throw new Error('csv_too_large');
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new Error('csv_too_large'); }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
  } finally { reader.releaseLock(); }
  if (!body.trim()) throw new Error('csv_required');
  return type === 'text/csv' ? { csv: body } : JSON.parse(body);
}

export async function handleCsvClean(request, env) {
  const fail = (error, status = 400, headers) => failure(error, status, null, headers, source);
  if (!['GET', 'POST'].includes(request.method)) {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  if (new URL(request.url).searchParams.size) return fail('invalid_query');
  const options = { amount: csvCleanPrice, description: csvCleanDescription, docsUrl: csvCleanDocs, source,
    free: false, perPayment: true, deferLookup: true };
  if (request.method === 'GET') {
    return chargeForResult(request, env, { ...options, scope: csvCleanPath,
      discovery: { ...csvCleanDiscovery, queryParams: {}, querySchema: object({}) },
      discoveryOnly: { error: 'csv_required', hint: 'Discovery only. POST CSV data without credentials to get a payable challenge.' },
      challengeMetadata: { method: 'POST', content_types: ['application/json', 'text/csv'],
        input_schema: csvCleanDiscovery.querySchema, example_input: csvCleanDiscovery.queryParams },
    });
  }
  let prepared;
  try { prepared = prepare(await readInput(request)); }
  catch (error) { return fail(error instanceof SyntaxError ? 'invalid_json' : inputErrors.has(error.message) ? error.message : 'invalid_csv'); }
  const hash = createHash('sha256').update(JSON.stringify(prepared)).digest('hex');
  return chargeForResult(request, env, { ...options, scope: csvCleanPath + ':' + hash, discovery: csvCleanDiscovery,
    exposeInputSchema: true, result: () => {
      try {
        const result = clean(...prepared);
        return encoder.encode(JSON.stringify(result)).length <= maxResultBytes ? result : fail('csv_result_too_large');
      } catch (error) {
        if (error.message !== 'csv_result_too_large') throw error;
        return fail(error.message);
      }
    },
  });
}

const inputErrors = new Set(['csv_required', 'csv_too_large', 'invalid_content_type', 'invalid_csv', 'invalid_csv_columns',
  'invalid_columns', 'unknown_column', 'too_many_rows', 'csv_header_and_rows_required']);
