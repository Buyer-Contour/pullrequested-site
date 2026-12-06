export const packedSources = ['iptoasn', 'dbip'];
export const maxIpChunkBytes = 256 * 1024;
export const maxIpBatchBytes = 2 * 1024 * 1024;
export const maxIpChunksPerBatch = 32;
export const packedFamilies = ['v4', 'v6'];
export const packedName = (source, family) => source + '-' + family;

function ipv4(value) {
  const parts = value.split('.');
  if (parts.length !== 4 || parts.some((part) => !part || part.length > 3 || /[^0-9]/.test(part) ||
      (part.length > 1 && part.startsWith('0')) || +part > 255)) return;
  return parts.map(Number);
}

function formatIPv6(parts) {
  const values = parts.map((part) => part.toString(16));
  let start = -1;
  let longest = 1;
  for (let i = 0; i < parts.length;) {
    if (parts[i]) { i++; continue; }
    let end = i + 1;
    while (end < parts.length && !parts[end]) end++;
    if (end - i > longest) { start = i; longest = end - i; }
    i = end;
  }
  return start < 0 ? values.join(':') : values.slice(0, start).join(':') + '::' + values.slice(start + longest).join(':');
}

export function parseIp(value) {
  if (typeof value !== 'string' || !value || value.length > 45 || /[^0-9a-fA-F:.]/.test(value)) return;
  if (!value.includes(':')) {
    const bytes = ipv4(value);
    if (bytes) return { ip: value, family: 'v4', key: bytes.map((byte) => byte.toString(16).padStart(2, '0')).join('') };
    return;
  }
  if (value.includes('.')) {
    const last = value.lastIndexOf(':');
    const bytes = ipv4(value.slice(last + 1));
    if (!bytes) return;
    value = value.slice(0, last + 1) + ((bytes[0] << 8) + bytes[1]).toString(16) + ':' + ((bytes[2] << 8) + bytes[3]).toString(16);
  }
  const groups = value.split('::');
  if (groups.length > 2) return;
  const left = groups[0] ? groups[0].split(':') : [];
  const right = groups[1] ? groups[1].split(':') : [];
  const used = left.length + right.length;
  if (groups.length === 1 ? used !== 8 : used >= 8) return;
  if ([...left, ...right].some((part) => !/^[0-9a-fA-F]{1,4}$/.test(part))) return;
  const parts = [...left, ...Array(8 - used).fill('0'), ...right].map((part) => parseInt(part, 16));
  return { ip: formatIPv6(parts), family: 'v6', key: parts.map((part) => part.toString(16).padStart(4, '0')).join('') };
}

const v4Reserved = [
  ['00000000', '00ffffff'], ['0a000000', '0affffff'], ['64400000', '647fffff'], ['7f000000', '7fffffff'],
  ['a9fe0000', 'a9feffff'], ['ac100000', 'ac1fffff'], ['c0000000', 'c00000ff'], ['c0000200', 'c00002ff'],
  ['c0586300', 'c05863ff'], ['c0a80000', 'c0a8ffff'], ['c6120000', 'c613ffff'], ['c6336400', 'c63364ff'],
  ['cb007100', 'cb0071ff'], ['e0000000', 'ffffffff'],
];
const v6ProtocolExceptions = [
  '20010001000000000000000000000001', '20010001000000000000000000000002', '20010001000000000000000000000003',
];

export function parsePublicIp(value) {
  let address = parseIp(value);
  if (!address) return;
  if (address.family === 'v6' && address.key.startsWith('00000000000000000000ffff')) {
    const ip = address.key.slice(24).match(/../g).map((byte) => parseInt(byte, 16)).join('.');
    address = parseIp(ip);
  }
  const { family, key } = address;
  if (family === 'v4') {
    if (key === 'c0000009' || key === 'c000000a' || !v4Reserved.some(([start, end]) => start <= key && key <= end)) return address;
    return;
  }
  if (key[0] !== '2' && key[0] !== '3') return;
  if (key.startsWith('20010db8') || key.startsWith('2002') || key.startsWith('3fff0')) return;
  if (key.startsWith('2001') && key.slice(4, 8) < '0200' &&
      !v6ProtocolExceptions.includes(key) && !/^(20010003|200100040112|2001002|2001003)/.test(key)) return;
  return address;
}

export function floorByStart(rows, key) {
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (rows[mid][0] <= key) low = mid + 1;
    else high = mid;
  }
  return rows[low - 1];
}

export function findPackedRange(rows, key) {
  const row = floorByStart(rows, key);
  return row && key <= row[1] ? row : null;
}
