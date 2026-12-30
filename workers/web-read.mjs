import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { chargeForResult, failure } from './pay-per-call.mjs';
import { nextLinksSchema } from './next-routes.mjs';

export const webReadPath = '/api/mpp/web-read';
export const webReadDocs = 'https://phantompipe.com/docs/#web-read';
export const webReadPrice = '0.0015';
export const webReadExample = 'https://example.com/';
const dataSource = 'Caller-specified public web URL';
const maxUrlLength = 2048;
const maxBodyBytes = 4096;
const maxResponseBytes = 1024 * 1024;
const maxMarkdownChars = 100_000;
const maxTableRows = 200;
const maxTableCols = 50;
const maxRedirects = 5;
const fetchTimeoutMs = 8000;
const retryAfter = 30;
const userAgent = 'Mozilla/5.0 (compatible; PhantomPipeWebRead/1.0; +https://phantompipe.com/docs/#web-read)';

const urlPattern = '^https?://[^\\s/?#@]+(?::[0-9]{1,5})?(?:[/?#][^\\s]*)?$';
const domainPattern = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const blockedHosts = new Set([
  'localhost', 'metadata', 'metadata.goog', 'metadata.google.internal', 'instance-data',
]);
const blockedSuffixes = /\.(?:localhost|local|localdomain|internal|intranet|lan|home|corp|test|invalid|example|onion|alt|arpa)$/;

const params = {
  url: {
    type: 'string',
    format: 'uri',
    maxLength: maxUrlLength,
    pattern: urlPattern,
    description: 'Public http(s) URL to fetch and convert to clean markdown, without credentials.',
  },
};

const properties = {
  url: { type: 'string', format: 'uri', description: 'Normalized requested URL.' },
  final_url: { type: 'string', format: 'uri', description: 'Final URL after following redirects.' },
  title: { type: ['string', 'null'], description: 'Extracted page title, or null if none found.' },
  markdown: { type: 'string', description: 'Clean markdown extracted from the page.' },
  content_type: { type: 'string', description: 'Normalized media type returned by the final URL.' },
  truncated: { type: 'boolean', description: 'True if the raw response or markdown output hit the size cap.' },
  fetch_ms: { type: 'integer', minimum: 0, description: 'Elapsed fetch time in milliseconds.' },
  fetched_at: { type: 'string', format: 'date-time', description: 'UTC timestamp when the page was fetched.' },
  source_retrieved_at: { type: 'string', format: 'date-time' },
  snapshot_date: { type: 'string', format: 'date' },
  data_source: { const: dataSource },
  amount_usd: { const: webReadPrice },
};

export const webReadDiscovery = {
  queryParams: { url: webReadExample },
  querySchema: { type: 'object', required: ['url'], additionalProperties: false, properties: params },
  outputSchema: { type: 'object', required: Object.keys(properties), properties: { ...properties, next: nextLinksSchema } },
  outputExample: {
    url: webReadExample,
    final_url: webReadExample,
    title: 'Example Domain',
    markdown: '# Example Domain\n\nThis domain is for use in documentation examples without needing permission.',
    content_type: 'text/html',
    truncated: false,
    fetch_ms: 142,
    fetched_at: '2026-12-05T12:00:00.000Z',
    source_retrieved_at: '2026-12-05T12:00:00.000Z',
    snapshot_date: '2026-12-05',
    data_source: dataSource,
    amount_usd: webReadPrice,
  },
};

function isBlockedIpv4Parts(a, b, c) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function isBlockedIpv4(host) {
  const parts = host.split('.').map(Number);
  return parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255) ||
    isBlockedIpv4Parts(parts[0], parts[1], parts[2]);
}

function parseIpv6Groups(raw) {
  const lower = raw.toLowerCase();
  const zoneIdx = lower.indexOf('%');
  if (zoneIdx !== -1) return null;
  let head = lower;
  let tail = '';
  const dbl = lower.indexOf('::');
  if (dbl !== -1) {
    if (lower.indexOf('::', dbl + 2) !== -1) return null;
    head = lower.slice(0, dbl);
    tail = lower.slice(dbl + 2);
  }
  const expand = (part) => {
    if (!part) return [];
    const tokens = part.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1 || isIP(tok) !== 4) return null;
        const octets = tok.split('.').map(Number);
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };
  const left = expand(head);
  const right = expand(tail);
  if (!left || !right) return null;
  if (dbl === -1) return left.length === 8 ? left : null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

function isBlockedIpv6(host) {
  const groups = parseIpv6Groups(host);
  if (!groups) return true;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const allZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  // ::/128 unspecified, ::1/128 loopback, ::/96 IPv4-compatible
  if (allZeroPrefix && g5 === 0) return true;
  // ::ffff:0:0/96 IPv4-mapped
  if (allZeroPrefix && g5 === 0xffff) {
    return isBlockedIpv4Parts(g6 >> 8, g6 & 0xff, g7 >> 8);
  }
  // 64:ff9b::/96 and 64:ff9b:1::/48 NAT64
  if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)) {
    return isBlockedIpv4Parts(g6 >> 8, g6 & 0xff, g7 >> 8);
  }
  // 100::/64 discard
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  // 2001:db8::/32 documentation, 2001::/32 Teredo, 2001:10::/28 ORCHID, 2001:2::/48 benchmarking
  if (g0 === 0x2001 && (g1 === 0x0db8 || g1 === 0x0000 || (g1 & 0xfff0) === 0x0010 || (g1 === 0x0002 && g2 === 0))) return true;
  // 2002::/16 6to4 (embeds IPv4 in g1, g2)
  if (g0 === 0x2002) return isBlockedIpv4Parts(g1 >> 8, g1 & 0xff, g2 >> 8);
  // fc00::/7 unique local (includes fd00:ec2::254 AWS IPv6 metadata)
  if ((g0 & 0xfe00) === 0xfc00) return true;
  // fe80::/10 link-local, fec0::/10 deprecated site-local
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
  // ff00::/8 multicast
  if ((g0 & 0xff00) === 0xff00) return true;
  return false;
}

export function validatePublicUrl(value) {
  if (typeof value !== 'string' || !value || value.length > maxUrlLength ||
      value.trim() !== value || /[\s\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('invalid_url');
  }
  let parsed;
  try { parsed = new URL(value); } catch { throw new Error('invalid_url'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('unsupported_scheme');
  if (parsed.username || parsed.password) throw new Error('invalid_url');
  if (parsed.port) throw new Error('blocked_port');
  const rawHost = parsed.hostname.toLowerCase();
  if (!rawHost) throw new Error('invalid_url');
  if (rawHost.startsWith('[') && rawHost.endsWith(']')) {
    const bare = rawHost.slice(1, -1);
    if (isIP(bare) !== 6 || isBlockedIpv6(bare)) throw new Error('blocked_address');
  } else {
    const host = rawHost.replace(/\.+$/, '');
    if (!host || blockedHosts.has(host) || blockedSuffixes.test(host)) throw new Error('blocked_address');
    const ipType = isIP(host);
    if (ipType === 4) {
      if (isBlockedIpv4(host)) throw new Error('blocked_address');
    } else if (ipType === 6) {
      if (isBlockedIpv6(host)) throw new Error('blocked_address');
    } else if (host.length > 253 || !domainPattern.test(host)) {
      throw new Error('blocked_address');
    }
  }
  parsed.hash = '';
  return parsed.href;
}

export function parseWebRead(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.entries(input).some(([key, value]) => !Object.hasOwn(params, key) || typeof value !== 'string')) {
    throw new Error('invalid_query');
  }
  if (!Object.keys(input).length) return null;
  return { url: validatePublicUrl(input.url) };
}

async function readQuery(request) {
  const query = new URL(request.url).searchParams;
  if (query.size !== new Set(query.keys()).size) throw new Error('invalid_query');
  if (!request.body) return parseWebRead(Object.fromEntries(query));
  if (query.size) throw new Error('invalid_query');
  const reader = request.body.getReader();
  const buffer = new Uint8Array(maxBodyBytes);
  let length = 0;
  let body;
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
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    throw new Error('invalid_body');
  } finally {
    reader.releaseLock();
  }
  return parseWebRead(body);
}

const namedEntities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  hellip: '…', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·',
  laquo: '«', raquo: '»', times: '×', divide: '÷', plusmn: '±', deg: '°',
};

export function decodeEntities(text) {
  return text.replace(/&(?:#x([0-9a-fA-F]{1,6})|#([0-9]{1,7})|([a-zA-Z]{2,10}));/g, (match, hex, dec, name) => {
    if (hex || dec) {
      const code = hex ? Number.parseInt(hex, 16) : Number.parseInt(dec, 10);
      if (code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
        return String.fromCodePoint(code);
      }
      return '';
    }
    const mapped = namedEntities[name.toLowerCase()];
    return mapped !== undefined ? mapped : match;
  });
}

export function parseAttributes(attrText) {
  const attrs = Object.create(null);
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(attrText)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeEntities(val);
  }
  return attrs;
}

function collapseSpaces(value) {
  return value.replace(/[ \t\r\n]+/g, ' ').trim();
}

function resolveHref(href, baseUrl) {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('#') || /^(?:javascript|vbscript|data):/i.test(trimmed)) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:' && resolved.protocol !== 'mailto:') return null;
    return resolved.href;
  } catch {
    return null;
  }
}

const skipContentTags = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe',
  'object', 'embed', 'head', 'nav', 'footer', 'aside', 'audio', 'video', 'map', 'dialog',
]);
const voidTags = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

function extractHtmlTitle(html) {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleMatch) {
    const t = collapseSpaces(decodeEntities(titleMatch[1].replace(/<[^>]*>/g, '')));
    if (t) return t;
  }
  const metaRe = /<meta\b([^>]*)>/gi;
  let metaMatch;
  while ((metaMatch = metaRe.exec(html)) !== null) {
    const attrs = parseAttributes(metaMatch[1]);
    const prop = (attrs.property || attrs.name || '').toLowerCase();
    if ((prop === 'og:title' || prop === 'twitter:title' || prop === 'title') && attrs.content) {
      const t = collapseSpaces(attrs.content);
      if (t) return t;
    }
  }
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
  if (h1Match) {
    const t = collapseSpaces(decodeEntities(h1Match[1].replace(/<[^>]*>/g, '')));
    if (t) return t;
  }
  return null;
}

function extractRegion(html, tagName) {
  const openRe = new RegExp('<' + tagName + '\\b[^>]*>', 'gi');
  const closeTag = '</' + tagName;
  const matches = [];
  let openMatch;
  while ((openMatch = openRe.exec(html)) !== null) {
    const start = openMatch.index + openMatch[0].length;
    let depth = 1;
    let pos = start;
    const lower = html.toLowerCase();
    while (depth > 0 && pos < html.length) {
      const nextOpen = lower.indexOf('<' + tagName, pos);
      const nextClose = lower.indexOf(closeTag, pos);
      if (nextClose === -1) break;
      if (nextOpen !== -1 && nextOpen < nextClose && /[\s>/]/.test(lower[nextOpen + tagName.length + 1] ?? '')) {
        depth++;
        pos = nextOpen + tagName.length + 1;
      } else {
        depth--;
        if (depth === 0) {
          matches.push(html.slice(start, nextClose));
          openRe.lastIndex = nextClose + closeTag.length;
        }
        pos = nextClose + closeTag.length;
      }
    }
  }
  return matches;
}

function convertHtmlFragment(html, baseUrl) {
  const out = [];
  let skipDepth = 0;
  let preDepth = 0;
  let blockquoteDepth = 0;
  const listStack = [];
  const linkStack = [];
  let inTable = false;
  let tableRows = [];
  let currentRow = null;
  let currentCell = null;

  const push = (str) => {
    if (!str) return;
    if (currentCell !== null) {
      currentCell.push(str);
    } else if (linkStack.length) {
      linkStack.at(-1).parts.push(str);
    } else {
      out.push(str);
    }
  };

  const newline = (count = 1) => {
    const prefix = blockquoteDepth > 0 ? '\n' + '> '.repeat(blockquoteDepth) : '\n';
    if (count >= 2) push(prefix + (blockquoteDepth > 0 ? '\n' + '> '.repeat(blockquoteDepth) : '\n'));
    else push(prefix);
  };

  const flushCell = () => {
    if (currentRow && currentCell !== null) currentRow.push(collapseSpaces(currentCell.join('')));
    currentCell = null;
  };

  const flushRow = () => {
    flushCell();
    if (currentRow?.length) tableRows.push(currentRow);
    currentRow = null;
  };

  const flushTable = () => {
    flushRow();
    if (!tableRows.length) return;
    const rows = tableRows.slice(0, maxTableRows);
    const colCount = Math.min(maxTableCols, Math.max(...rows.map((row) => row.length)));
    if (colCount > 0) {
      const formatRow = (row) => {
        const padded = row.slice(0, colCount);
        while (padded.length < colCount) padded.push('');
        return '| ' + padded.map((cell) => cell.replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim()).join(' | ') + ' |';
      };
      const lines = [formatRow(rows[0]), '| ' + new Array(colCount).fill('---').join(' | ') + ' |'];
      for (let i = 1; i < rows.length; i++) lines.push(formatRow(rows[i]));
      out.push('\n\n' + lines.join('\n') + '\n\n');
    }
    tableRows = [];
    inTable = false;
  };

  let i = 0;
  const len = html.length;
  while (i < len) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (skipDepth === 0) {
        const raw = decodeEntities(html.slice(i));
        push(preDepth > 0 ? raw : raw.replace(/[ \t\r\n]+/g, ' '));
      }
      break;
    }
    if (lt > i && skipDepth === 0) {
      const raw = decodeEntities(html.slice(i, lt));
      push(preDepth > 0 ? raw : raw.replace(/[ \t\r\n]+/g, ' '));
    }
    // HTML comment
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    // DOCTYPE or processing instruction
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }
    // Find tag end respecting quoted attribute values
    let gt = lt + 1;
    let quote = null;
    while (gt < len) {
      const ch = html[gt];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      gt++;
    }
    if (gt >= len) break;
    const tagContent = html.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!tagContent) continue;

    const isClose = tagContent[0] === '/';
    const selfClosing = !isClose && tagContent.endsWith('/');
    const cleaned = (isClose ? tagContent.slice(1) : selfClosing ? tagContent.slice(0, -1) : tagContent).trim();
    const spaceIdx = cleaned.search(/[\s/]/);
    const tag = (spaceIdx === -1 ? cleaned : cleaned.slice(0, spaceIdx)).toLowerCase();
    const attrText = spaceIdx === -1 ? '' : cleaned.slice(spaceIdx);

    if (!/^[a-z][a-z0-9-]*$/.test(tag)) continue;

    if (!isClose && (tag === 'script' || tag === 'style')) {
      if (!selfClosing) {
        const closeRe = new RegExp('</' + tag + '\\s*>', 'i');
        const rest = html.slice(i);
        const closeMatch = closeRe.exec(rest);
        i = closeMatch ? i + closeMatch.index + closeMatch[0].length : len;
      }
      continue;
    }

    if (skipDepth > 0) {
      if (skipContentTags.has(tag)) {
        if (isClose) skipDepth = Math.max(0, skipDepth - 1);
        else if (!selfClosing && !voidTags.has(tag)) skipDepth++;
      }
      continue;
    }

    if (!isClose && skipContentTags.has(tag)) {
      if (!selfClosing && !voidTags.has(tag)) skipDepth++;
      continue;
    }

    if (tag === 'br') {
      push('\n');
    } else if (tag === 'hr') {
      push('\n\n---\n\n');
    } else if (/^h[1-6]$/.test(tag)) {
      if (isClose) {
        newline(2);
      } else {
        newline(2);
        push('#'.repeat(Number(tag[1])) + ' ');
      }
    } else if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'header' || tag === 'main' || tag === 'dl') {
      newline(2);
    } else if (tag === 'dt') {
      if (isClose) push('**\n');
      else { newline(2); push('**'); }
    } else if (tag === 'dd') {
      if (isClose) newline(1);
      else push(': ');
    } else if (tag === 'blockquote') {
      if (isClose) {
        blockquoteDepth = Math.max(0, blockquoteDepth - 1);
        newline(2);
      } else {
        blockquoteDepth++;
        newline(2);
      }
    } else if (tag === 'pre') {
      if (isClose) {
        preDepth = Math.max(0, preDepth - 1);
        if (preDepth === 0) push('\n```\n\n');
      } else {
        if (preDepth === 0) push('\n\n```\n');
        preDepth++;
      }
    } else if (tag === 'code') {
      if (preDepth === 0) push('`');
    } else if (tag === 'strong' || tag === 'b') {
      push('**');
    } else if (tag === 'em' || tag === 'i') {
      push('*');
    } else if (tag === 'del' || tag === 's') {
      push('~~');
    } else if (tag === 'ul' || tag === 'ol') {
      if (isClose) {
        listStack.pop();
        newline(listStack.length ? 1 : 2);
      } else {
        listStack.push({ type: tag, count: 0, inItem: false });
        newline(listStack.length === 1 ? 2 : 1);
      }
    } else if (tag === 'li') {
      const top = listStack.at(-1);
      if (isClose) {
        if (top) top.inItem = false;
        newline(1);
      } else {
        if (top?.inItem) newline(1);
        if (top) top.inItem = true;
        const indent = '  '.repeat(Math.max(0, listStack.length - 1));
        if (top && top.type === 'ol') {
          top.count++;
          push(indent + top.count + '. ');
        } else {
          push(indent + '- ');
        }
      }
    } else if (tag === 'a') {
      if (isClose) {
        const link = linkStack.pop();
        if (link) {
          const text = collapseSpaces(link.parts.join(''));
          if (text) {
            push(link.href ? '[' + text + '](' + link.href + ')' : text);
          }
        }
      } else if (!selfClosing) {
        const attrs = parseAttributes(attrText);
        linkStack.push({ href: resolveHref(attrs.href, baseUrl), parts: [] });
      }
    } else if (tag === 'img' && !isClose) {
      const attrs = parseAttributes(attrText);
      const alt = collapseSpaces(attrs.alt ?? '');
      const src = resolveHref(attrs.src, baseUrl);
      if (alt && src) push('![' + alt + '](' + src + ')');
    } else if (tag === 'table') {
      if (isClose) flushTable();
      else {
        if (inTable) flushTable();
        inTable = true;
        tableRows = [];
      }
    } else if (tag === 'tr' && inTable) {
      if (isClose) {
        flushRow();
      } else {
        flushRow();
        currentRow = [];
      }
    } else if ((tag === 'th' || tag === 'td') && inTable) {
      if (isClose) {
        flushCell();
      } else {
        flushCell();
        if (!currentRow) currentRow = [];
        currentCell = [];
      }
    }
  }
  if (inTable) flushTable();
  // Clean up unclosed links
  while (linkStack.length) {
    const link = linkStack.pop();
    const text = collapseSpaces(link.parts.join(''));
    if (text) out.push(link.href ? '[' + text + '](' + link.href + ')' : text);
  }
  return normalizeMarkdown(out.join(''));
}

function normalizeMarkdown(raw) {
  const lines = raw.split('\n');
  const cleaned = [];
  let inCode = false;
  for (const line of lines) {
    if (line.trimStart().startsWith('```')) {
      inCode = !inCode;
      cleaned.push(line.trimEnd());
      continue;
    }
    if (inCode) {
      cleaned.push(line);
      continue;
    }
    const trimmed = line.replace(/[ \t]+$/g, '').replace(/^[ \t]+(?=#|[-*] |\d+\. |>)/, (m) => m);
    // Avoid lone empty spaces
    cleaned.push(trimmed.trim() ? trimmed.replace(/^(#{1,6})\s+/, '$1 ') : '');
  }
  return cleaned.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function stripCommentsAndScripts(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}

export function htmlToMarkdown(html, baseUrl) {
  const cleaned = stripCommentsAndScripts(html);
  const title = extractHtmlTitle(cleaned);
  const mains = extractRegion(cleaned, 'main');
  const articles = extractRegion(cleaned, 'article');
  const bodies = extractRegion(cleaned, 'body');

  let candidate = bodies[0] ?? cleaned;
  if (mains.length === 1) {
    const mainMd = convertHtmlFragment(mains[0], baseUrl);
    if (mainMd.length >= 80) return { title, markdown: mainMd };
  } else if (articles.length === 1) {
    const articleMd = convertHtmlFragment(articles[0], baseUrl);
    if (articleMd.length >= 120) return { title, markdown: articleMd };
  }
  const markdown = convertHtmlFragment(candidate, baseUrl);
  return { title, markdown };
}

const blockTitles = /^(?:just a moment\.{0,3}|attention required!?|access denied|403 forbidden|verify you are human|are you a robot\??|bot verification|security check|ddos-guard|checking your browser(?:\.{0,3})?|please wait\.{0,3}|pardon our interruption|one more step|human verification|blocked)$/i;
const blockHtmlMarkers = [
  'cf-browser-verification',
  '/cdn-cgi/challenge-platform/',
  'id="challenge-running"',
  'id="challenge-form"',
  'captcha-delivery.com',
  'px-captcha',
  '_pxappid',
  'aws-waf-captcha',
  'request unsuccessful. incapsula incident id',
];
const blockTextPhrases = [
  'enable javascript and cookies to continue',
  'please verify you are a human',
  'complete the security check to access',
  'unusual traffic from your computer network',
  'access to this page has been denied',
  'checking if the site connection is secure',
];

function isBlockPage(response, html, title, markdown) {
  if (response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge') return true;
  if (title && blockTitles.test(title.trim())) return true;
  if (markdown.length < 2000) {
    const lowerHtml = html.toLowerCase();
    if (blockHtmlMarkers.some((marker) => lowerHtml.includes(marker))) return true;
  }
  if (markdown.length < 1000) {
    const lowerText = markdown.toLowerCase();
    if (blockTextPhrases.some((phrase) => lowerText.includes(phrase))) return true;
  }
  return false;
}

const allowedMediaTypes = new Set([
  'text/html', 'application/xhtml+xml', 'text/markdown', 'text/x-markdown',
  'text/plain', 'application/json', 'text/csv', 'application/xml', 'text/xml',
  'application/rss+xml', 'application/atom+xml',
]);

function extractHeaderCharset(header) {
  if (!header) return null;
  const match = /;\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s;]+))/i.exec(header);
  return (match?.[1] || match?.[2] || match?.[3] || '').trim() || null;
}

function sniffMetaCharset(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 2048)));
  const direct = /<meta\b[^>]*\bcharset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'/>;]+))/i.exec(head);
  if (direct) return (direct[1] || direct[2] || direct[3] || '').trim() || null;
  return null;
}

export function decodeBoundedText(bytes, contentTypeHeader) {
  const label = extractHeaderCharset(contentTypeHeader) || sniffMetaCharset(bytes) || 'utf-8';
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

function normalizeContentType(header) {
  if (!header) return null;
  const media = header.split(';', 1)[0].trim().toLowerCase();
  return media || null;
}

function looksBinary(bytes) {
  const sampleLen = Math.min(bytes.byteLength, 8192);
  if (sampleLen === 0) return false;
  // Common binary signatures (PDF, PNG, JPEG, GIF, ZIP, GZIP, ELF, WASM)
  if (sampleLen >= 4) {
    const b0 = bytes[0], b1 = bytes[1], b2 = bytes[2], b3 = bytes[3];
    if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46) return true; // %PDF
    if (b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47) return true; // PNG
    if (b0 === 0xff && b1 === 0xd8 && b2 === 0xff) return true; // JPEG
    if (b0 === 0x47 && b1 === 0x49 && b2 === 0x46 && b3 === 0x38) return true; // GIF8
    if (b0 === 0x50 && b1 === 0x4b && (b2 === 0x03 || b2 === 0x05 || b2 === 0x07)) return true; // ZIP
    if (b0 === 0x1f && b1 === 0x8b) return true; // GZIP
    if (b0 === 0x7f && b1 === 0x45 && b2 === 0x4c && b3 === 0x46) return true; // ELF
    if (b0 === 0x00 && b1 === 0x61 && b2 === 0x73 && b3 === 0x6d) return true; // WASM
  }
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0x00) return true;
    if (b < 0x09 || (b > 0x0d && b < 0x20) || b === 0x7f) suspicious++;
  }
  return suspicious / sampleLen > 0.1;
}

export async function readBoundedBytes(body, limit) {
  if (!body) return { bytes: new Uint8Array(0), truncated: false };
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > limit) {
        const remaining = limit - size;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          size += remaining;
        }
        truncated = true;
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, truncated };
}

function retrySeconds(value) {
  if (!value) return retryAfter;
  const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, 3600) : retryAfter;
}

const fail = (error, status, headers) => failure(error, status, null, headers, dataSource);
const unavailable = (reason, seconds = retryAfter, extra = {}) => fail({
  message: 'source_unavailable',
  details: { charged: false, reason, retry_after_seconds: Number(seconds), ...extra },
}, 503, { 'Retry-After': String(seconds) });

const terms = {
  amount: webReadPrice,
  description: 'Fetch a public web URL and return clean markdown, title, final URL, fetch time and content type',
  docsUrl: webReadDocs,
  source: dataSource,
  discovery: webReadDiscovery,
};

async function fetchPublicPage(startUrl) {
  const startedAt = Date.now();
  const signal = AbortSignal.timeout(fetchTimeoutMs);
  const visited = new Set();
  let currentUrl = startUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (visited.has(currentUrl)) return unavailable('redirect_loop');
    visited.add(currentUrl);
    let response;
    try {
      response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: {
          'User-Agent': userAgent,
          Accept: 'text/markdown, text/html;q=0.9, application/xhtml+xml;q=0.8, text/plain;q=0.7, */*;q=0.1',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
    } catch {
      return unavailable('unreachable');
    }

    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      const location = response.headers.get('Location');
      if (!location) return unavailable('invalid_redirect');
      if (hop === maxRedirects) return unavailable('too_many_redirects');
      let nextUrl;
      try {
        nextUrl = validatePublicUrl(new URL(location, currentUrl).href);
      } catch {
        return fail('blocked_redirect_target', 400);
      }
      currentUrl = nextUrl;
      continue;
    }

    if (response.status === 401 || response.status === 403 || response.status === 429 || response.status === 451) {
      void response.body?.cancel().catch(() => {});
      return unavailable('block_page', retrySeconds(response.headers.get('Retry-After')), { upstream_status: response.status });
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return unavailable('upstream_http_error', retrySeconds(response.headers.get('Retry-After')), { upstream_status: response.status });
    }

    const declaredType = normalizeContentType(response.headers.get('Content-Type'));
    if (declaredType && !allowedMediaTypes.has(declaredType)) {
      void response.body?.cancel().catch(() => {});
      return fail({ message: 'unsupported_content_type', details: { charged: false, content_type: declaredType } }, 415);
    }

    let rawBytes;
    try {
      rawBytes = await readBoundedBytes(response.body, maxResponseBytes);
    } catch {
      return unavailable('unreachable');
    }

    if (!declaredType && looksBinary(rawBytes.bytes)) {
      return fail({ message: 'unsupported_content_type', details: { charged: false, content_type: 'application/octet-stream' } }, 415);
    }

    const raw = { text: decodeBoundedText(rawBytes.bytes, response.headers.get('Content-Type')), truncated: rawBytes.truncated };
    const contentType = declaredType ?? (/^\s*<(?:!doctype|html|head|body|main|article|h1|p|div)\b/i.test(raw.text) ? 'text/html' : 'text/plain');

    const fetchMs = Math.max(0, Date.now() - startedAt);
    let title = null;
    let markdown = '';
    if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
      ({ title, markdown } = htmlToMarkdown(raw.text, currentUrl));
      if (isBlockPage(response, raw.text, title, markdown)) {
        return unavailable('block_page', retrySeconds(response.headers.get('Retry-After')), { upstream_status: response.status });
      }
    } else if (contentType === 'text/markdown' || contentType === 'text/x-markdown') {
      markdown = normalizeMarkdown(raw.text);
      const heading = /^#\s+(.+)$/m.exec(markdown);
      if (heading) title = heading[1].trim();
    } else {
      markdown = raw.text.trim();
    }

    if (!markdown) return unavailable('empty_content');

    let truncated = raw.truncated;
    if (markdown.length > maxMarkdownChars) {
      markdown = markdown.slice(0, maxMarkdownChars).trimEnd();
      truncated = true;
    }

    const fetchedAt = new Date().toISOString();
    return {
      url: startUrl,
      final_url: currentUrl,
      title,
      markdown,
      content_type: contentType,
      truncated,
      fetch_ms: fetchMs,
      fetched_at: fetchedAt,
      source_retrieved_at: fetchedAt,
      snapshot_date: fetchedAt.slice(0, 10),
      data_source: dataSource,
      amount_usd: webReadPrice,
    };
  }
  return unavailable('too_many_redirects');
}

export async function handleWebRead(request, env) {
  if (request.method !== 'GET' && request.method !== 'POST') {
    const response = fail('method_not_allowed', 405, { Allow: 'GET, POST' });
    return request.method === 'HEAD' ? new Response(null, response) : response;
  }
  let query;
  try { query = await readQuery(request); }
  catch (error) { return fail(error.message, 400); }
  if (!query) {
    return chargeForResult(request, env, {
      ...terms,
      scope: webReadPath + ':discovery',
      discoveryOnly: {
        error: 'url_required',
        hint: 'Discovery only. Supply a public http(s) url without credentials to get a payable challenge.',
      },
    });
  }
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  const scopeHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(query.url));
  const scope = webReadPath + ':' + Buffer.from(scopeHash).toString('hex');
  return chargeForResult(request, env, {
    ...terms, scope, free: false,
    checkLookup: async () => {
      if (env.UK_COMPANY_LOOKUPS && !(await env.UK_COMPANY_LOOKUPS.limit({ key: 'web-read:' + ip })).success) {
        return fail('web_read_rate_limited', 429, { 'Retry-After': '60' });
      }
    },
    result: () => fetchPublicPage(query.url),
  });
}
