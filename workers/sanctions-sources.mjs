const ofacXml = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.XML';
const ofacAdvanced = 'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN_ADVANCED.XML';
const ofacFileHost = 'https://wc2h-sls-prod-public-published.s3.us-gov-west-1.amazonaws.com';
const ofacSdnListId = '1550';
const ukXml = 'https://sanctionslist.fcdo.gov.uk/docs/UK-Sanctions-List.xml';

export const sanctionsSources = {
  ofac_sdn: {
    name: 'US Treasury Office of Foreign Assets Control (OFAC) Specially Designated Nationals List',
    url: ofacXml, listed_date_url: ofacAdvanced, license: 'US government data (public domain)',
  },
  uk_sanctions_list: {
    name: 'Foreign, Commonwealth & Development Office (FCDO), UK Sanctions List',
    url: ukXml, license: 'Open Government Licence v3.0',
    license_url: 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
    attribution: 'Contains public sector information licensed under the Open Government Licence v3.0.',
  },
};

const evm = /^0x[0-9a-f]{40}$/i;
export const addressPattern = /^(?:0[xX][0-9a-fA-F]{40}|[1-9A-Za-z][A-Za-z0-9]{25,127}|[A-Za-z][A-Za-z0-9]{0,15}:[A-Za-z0-9]{26,128})$/;
export const invalidAddress = /^(?:0[xX]0{40}|0[xX].{0,39}|0[xX].{41,})$/;
export function normalizeSanctionsAddress(value) {
  if (!addressPattern.test(value) || invalidAddress.test(value) || (/^0x/i.test(value) && !evm.test(value))) {
    throw new Error('invalid_address');
  }
  return evm.test(value) ? value.toLowerCase() : value;
}

export const normalizedWords = (value) => value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(text) {
  return text.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-fA-F]+);/g, (entity) => {
    const value = entity.slice(1, -1);
    if (!value.startsWith('#')) return entities[value];
    return String.fromCodePoint(value[1] === 'x' ? parseInt(value.slice(2), 16) : Number(value.slice(1)));
  }).trim();
}

function tags(xml, tag) {
  return Array.from(xml.matchAll(new RegExp('<' + tag + '(?=[\\s>])[^>]*>([\\s\\S]*?)</' + tag + '>', 'g')), ([, value]) => value);
}

function value(xml, tag) {
  const start = xml.indexOf('<' + tag + '>');
  if (start === -1) return '';
  const offset = start + tag.length + 2;
  return decode(xml.slice(offset, xml.indexOf('</' + tag + '>', offset)));
}

function iso(year, month, day) {
  if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(month) || !/^\d{1,2}$/.test(day)) return null;
  const date = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  const parsed = new Date(date);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function sourceDate(raw, uk = false) {
  const [a, b, year] = raw.split('/');
  return iso(year ?? '', uk ? b ?? '' : a ?? '', uk ? a ?? '' : b ?? '');
}

async function readXml(url, root, tag, consume) {
  const options = { redirect: 'manual', signal: AbortSignal.timeout(60_000),
    headers: { 'User-Agent': 'PhantomPipe/1.0 (+https://phantompipe.com/docs/#sanctions-check)' } };
  let response = await fetch(url, options);
  if ((url === ofacXml || url === ofacAdvanced) && response.status === 302) {
    const location = response.headers.get('Location');
    if (!location) throw new Error('ofac_redirect_missing');
    const target = new URL(location);
    const filename = new URL(url).pathname.split('/').at(-1).toLowerCase();
    if (target.origin !== ofacFileHost || target.username || target.password ||
        !target.pathname.startsWith('/Published/') || !target.pathname.toLowerCase().endsWith('/' + filename)) {
      throw new Error('ofac_redirect_unexpected');
    }
    await response.body?.cancel();
    response = await fetch(target.href, options);
  }
  if (!response.ok || !response.body) throw new Error(tag + '_feed_http_' + response.status);
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const start = new RegExp('<' + tag + '(?=[\\s>])');
  const end = '</' + tag + '>';
  let header = '', tail = '', buffer = '', count = 0, length = 0;
  try {
    while (true) {
      const { value: chunk, done } = await reader.read();
      const part = decoder.decode(chunk, { stream: !done });
      length += chunk?.byteLength ?? 0;
      if (length > 256 * 1024 * 1024) throw new Error('sanctions_feed_too_large');
      header += part.slice(0, 2048 - header.length);
      tail = (tail + part).slice(-128);
      buffer += part;
      let cursor = 0;
      while (cursor < buffer.length) {
        const relative = buffer.slice(cursor).search(start);
        if (relative === -1) {
          buffer = buffer.slice(Math.max(cursor, buffer.length - tag.length - 2));
          break;
        }
        const from = cursor + relative;
        const to = buffer.indexOf(end, from);
        if (to === -1) {
          buffer = buffer.slice(from);
          if (buffer.length > 1024 * 1024) throw new Error('sanctions_record_too_large');
          break;
        }
        consume(buffer.slice(from, to + end.length));
        count++;
        cursor = to + end.length;
        if (cursor === buffer.length) buffer = '';
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!count || start.test(buffer) || !tail.trimEnd().endsWith('</' + root + '>')) throw new Error('invalid_sanctions_feed');
  return { header, count };
}

function indexNames(names) {
  return [...new Set(names.map(normalizedWords).filter(Boolean))];
}

function indexAddresses(addresses) {
  return [...new Set(addresses.map((address) => normalizeSanctionsAddress(address)))];
}

async function ofacDates() {
  const dates = new Map();
  const { header } = await readXml(ofacAdvanced, 'Sanctions', 'SanctionsEntry', (xml) => {
    const entry = xml.slice(0, xml.indexOf('>'));
    const listId = /\bListID="(\d+)"/.exec(entry)?.[1];
    if (listId !== ofacSdnListId) return;
    const profileId = /\bProfileID="(\d+)"/.exec(entry)?.[1];
    const event = /<EntryEvent\b[^>]*\bEntryEventTypeID="1"[^>]*>([\s\S]*?)<\/EntryEvent>/.exec(xml)?.[1];
    const part = event && tags(event, 'Date')[0];
    if (!profileId) throw new Error('invalid_ofac_profile');
    dates.set(profileId, part ? iso(value(part, 'Year'), value(part, 'Month'), value(part, 'Day')) : null);
  });
  const part = tags(header, 'DateOfIssue')[0];
  const date = part && iso(value(part, 'Year'), value(part, 'Month'), value(part, 'Day'));
  if (!date) throw new Error('invalid_ofac_date');
  return { date, dates };
}

async function ofacSnapshot() {
  const records = [];
  const display = (xml) => [value(xml, 'firstName'), value(xml, 'lastName')].filter(Boolean).join(' ');
  const [{ header, count }, dates] = await Promise.all([
    readXml(ofacXml, 'sdnList', 'sdnEntry', (xml) => {
      const name = display(xml.split('<sdnType>', 1)[0]);
      const uid = value(xml, 'uid');
      if (!name || !uid) throw new Error('invalid_ofac_entry');
      records.push({ uid, name, names: indexNames([name, ...tags(xml, 'aka').map(display)]),
        program: tags(xml, 'program').map(decode).join('; '),
        addresses: indexAddresses(tags(xml, 'id').filter((part) => value(part, 'idType').startsWith('Digital Currency Address - '))
          .map((part) => value(part, 'idNumber'))) });
    }),
    ofacDates(),
  ]);
  const date = sourceDate(value(header, 'Publish_Date'));
  if (!date || date !== dates.date || count !== Number(value(header, 'Record_Count')) ||
      records.some(({ uid }) => !dates.dates.has(uid))) throw new Error('inconsistent_ofac_feeds');
  return { date, records: records.map(({ uid, ...record }) => ({ ...record, listed_date: dates.dates.get(uid) })) };
}

async function ukSnapshot() {
  const records = [];
  const { header } = await readXml(ukXml, 'Designations', 'Designation', (xml) => {
    const parts = tags(xml, 'Name');
    const display = (part) => [1, 2, 3, 4, 5, 6].map((n) => value(part, 'Name' + n)).filter(Boolean).join(' ');
    const name = parts.filter((part) => value(part, 'NameType').toLowerCase() === 'primary name').map(display).find(Boolean);
    if (!name || !value(xml, 'UniqueID')) throw new Error('invalid_uk_designation');
    const note = value(xml, 'OtherInformation');
    const addresses = /\b(?:crypto(?:currency)?|wallets?)\b/i.test(note) ? note.match(
      /\b(?:0[xX][0-9a-fA-F]{40}|T[1-9A-HJ-NP-Za-km-z]{33}|[13][1-9A-HJ-NP-Za-km-z]{25,34}|bc1[023456789acdefghjklmnpqrstuvwxyz]{23,71}|BC1[023456789ACDEFGHJKLMNPQRSTUVWXYZ]{23,71})\b/g) ?? [] : [];
    records.push({ name, names: indexNames([...parts.map(display), ...tags(xml, 'NameNonLatinScript').map(decode)]),
      program: value(xml, 'RegimeName'), listed_date: sourceDate(value(xml, 'DateDesignated'), true),
      addresses: indexAddresses(addresses.filter((address) => !invalidAddress.test(address))) });
  });
  const date = sourceDate(value(header, 'DateGenerated'), true);
  if (!date) throw new Error('invalid_uk_date');
  return { date, records };
}

// A bounded edit distance on whole normalized names; short names require exact matches.
function nameScore(a, b, limit, first, second) {
  if (a === b) return 100;
  if (!limit || Math.abs(a.length - b.length) > limit) return 0;
  let prefix = 0, endA = a.length, endB = b.length;
  while (prefix < endA && prefix < endB && a[prefix] === b[prefix]) prefix++;
  while (prefix < endA && prefix < endB && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  let distance;
  if (endA === prefix || endB === prefix) {
    distance = Math.max(endA, endB) - prefix;
  } else {
    let prev = first, next = second;
    const width = endB - prefix;
    const max = limit + 1;
    for (let j = 0; j <= Math.min(width, max); j++) prev[j] = j;
    for (let i = 1; i <= endA - prefix; i++) {
      const left = Math.max(1, i - limit), right = Math.min(width, i + limit);
      next[left - 1] = left === 1 ? i : max;
      if (right < width) next[right + 1] = max;
      let best = next[left - 1];
      for (let j = left; j <= right; j++) {
        next[j] = Math.min(next[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[prefix + i - 1] !== b[prefix + j - 1]));
        best = Math.min(best, next[j]);
      }
      if (best > limit) return 0;
      [prev, next] = [next, prev];
    }
    distance = prev[width];
  }
  return distance <= limit ? Math.round(100 * (1 - distance / Math.max(a.length, b.length))) : 0;
}

export class SanctionsSnapshots {
  constructor(ctx) {
    this.storage = ctx.storage;
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS snapshots (position INTEGER PRIMARY KEY, payload TEXT NOT NULL)');
  }

  async refresh(day) {
    const [ofac, uk] = await Promise.all([ofacSnapshot(), ukSnapshot()]);
    const dates = { ofac_sdn: ofac.date, uk_sanctions_list: uk.date };
    const records = [
      ...ofac.records.map((record) => ({ ...record, list: 'ofac_sdn' })),
      ...uk.records.map((record) => ({ ...record, list: 'uk_sanctions_list' })),
    ];
    const metadata = { day, list_dates: dates, source_retrieved_at: new Date().toISOString() };
    this.storage.transactionSync(() => {
      this.sql.exec('DELETE FROM snapshots');
      this.sql.exec('INSERT INTO snapshots VALUES (0, ?)', JSON.stringify(metadata));
      for (let i = 0; i < records.length; i += 100) {
        this.sql.exec('INSERT INTO snapshots VALUES (?, ?)', i + 1, JSON.stringify(records.slice(i, i + 100)));
      }
    });
    return { ...metadata, records };
  }

  async load(day) {
    if (this.snapshot?.day === day) return this.snapshot;
    const row = this.sql.exec('SELECT payload FROM snapshots WHERE position = 0').toArray()[0];
    const metadata = row && JSON.parse(row.payload);
    if (metadata?.day === day) {
      const records = [];
      for (const { payload } of this.sql.exec('SELECT payload FROM snapshots WHERE position > 0 ORDER BY position')) {
        records.push(...JSON.parse(payload));
      }
      return this.snapshot = { ...metadata, records };
    }
    if (Date.now() < this.retryAt) throw new Error('sanctions_feed_unavailable');
    if (this.refreshing) {
      const snapshot = await this.refreshing;
      if (snapshot.day === day) return snapshot;
      return this.load(day);
    }
    this.refreshing = this.refresh(day);
    try { return this.snapshot = await this.refreshing; }
    catch (error) {
      this.retryAt = Date.now() + 60_000;
      console.error('sanctions_refresh_failed', error.message);
      throw error;
    }
    finally { this.refreshing = undefined; }
  }

  async fetch(request) {
    const { address, name } = await request.json();
    try {
      const snapshot = await this.load(new Date().toISOString().slice(0, 10));
      const matches = [];
      const limit = name?.length >= 10 ? 2 : name?.length >= 5 ? 1 : 0;
      const first = new Uint32Array((name?.length ?? 0) + limit + 2);
      const second = new Uint32Array(first.length);
      for (const { list, name: listedName, names, program, listed_date, addresses } of snapshot.records) {
        let score = 0;
        if (address) score = addresses.includes(address) ? 100 : 0;
        else for (const alias of names) {
          score = Math.max(score, nameScore(name, alias, limit, first, second));
          if (score === 100) break;
        }
        if (score) matches.push({ list, name: listedName, program, listed_date, score });
      }
      matches.sort((a, b) => b.score - a.score || a.list.localeCompare(b.list) || a.name.localeCompare(b.name));
      return Response.json({ match: matches.length > 0, matches, list_dates: snapshot.list_dates,
        source_retrieved_at: snapshot.source_retrieved_at, snapshot_date: snapshot.day });
    } catch {
      return new Response(null, { status: 503 });
    }
  }
}
