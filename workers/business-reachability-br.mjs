import rows, { municipalities } from './br-restaurants-data.mjs';
import { readBoundedBytes } from './web-read.mjs';

export const normalized = (value) => value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const brCountry = /^(?:br|bra|brazil|brasil)$/i;
export const cnpjPattern = '^(?:[0-9]{14}|[0-9]{2}\\.[0-9]{3}\\.[0-9]{3}/[0-9]{4}-[0-9]{2})$';
export const brBranch = /\b(?:unidades?|restaurantes?|lojas?|onde estamos|localiza(?:cao|coes))\b/;
export const brTrading = /\b(?:cardapio|peca (?:agora|online|ja|pelo)|faca seu pedido|pedir (?:agora|online)|pedidos online|delivery|faca (?:sua|uma) reserva|reservas?|horario de funcionamento)\b/;
export const brPrelaunch = /\b(?:em breve|inauguracao)\b.{0,45}\b(?:unidade|loja|restaurante|abertura|inauguracao|em breve)\b|\b(?:unidade|loja|restaurante|abertura|inauguracao)\b.{0,45}\bem breve\b|^(?:em breve|inauguracao)$/;
export const brClosed = /\b(?:fechad[oa] definitivamente|encerramos (?:as )?atividades|encerramento definitivo)\b/;
const cities = new Set(municipalities.map(([, , city]) => normalized(city)));
export const isBrQuery = ({ country, city, name, domain, cnpj }) => Boolean(cnpj || (country ? brCountry.test(country) :
  domain?.endsWith('.br') || /\bltda\.?$/i.test(name ?? '') || (city && cities.has(normalized(city)))));

export function snapshotCnpj({ name, city }) {
  const key = normalized(name);
  const place = city && normalized(city);
  const matches = rows.filter((row) => (!place || normalized(row.city) === place) &&
    (normalized(row.business_name) === key || (row.trade_name && normalized(row.trade_name) === key)));
  return matches.length === 1 ? matches[0] : null;
}

async function registryJson(url, fetcher, deadline) {
  try {
    const response = await fetcher(url, { redirect: 'manual', signal: AbortSignal.any([deadline, AbortSignal.timeout(3500)]) });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      return response.status === 404 ? null : undefined;
    }
    const { bytes, truncated } = await readBoundedBytes(response.body, 64 * 1024);
    if (truncated) return undefined;
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch { return undefined; }
}

export async function fetchBrRegistration(cnpj, fetcher, deadline, required = false) {
  let notFound = false;
  for (const base of ['https://minhareceita.org/', 'https://brasilapi.com.br/api/cnpj/v1/']) {
    const url = base + cnpj;
    const item = await registryJson(url, fetcher, deadline);
    if (item === null) notFound = true;
    if (item?.cnpj !== cnpj || typeof item.razao_social !== 'string' || typeof item.municipio !== 'string' ||
        typeof item.descricao_situacao_cadastral !== 'string') continue;
    return { url, cnpj, legal: item.razao_social, trade: typeof item.nome_fantasia === 'string' ? item.nome_fantasia.trim() : '',
      city: item.municipio, status: item.descricao_situacao_cadastral, phone: item.ddd_telefone_1, email: item.email,
      street: typeof item.logradouro === 'string' ? item.logradouro.trim() : '', number: String(item.numero ?? '') };
  }
  if (required && !notFound) throw new Error('business_reachability_sources_unavailable');
  return null;
}

export function indexedCnpjs(hits) {
  const ids = hits.filter(({ url }) => /(?:^|\.)(?:econodata\.com\.br|casadosdados\.com\.br|cnpj\.biz|cnpj\.ws)$/.test(new URL(url).hostname))
    .flatMap(({ url, title }) => [...(url + ' ' + title).matchAll(/\b(?:\d{14}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2})\b/g)].map(([value]) => value.replace(/\D/g, '')));
  return [...new Set(ids)].slice(0, 2);
}

export function whatsappNumber(href) {
  const url = new URL(href);
  if (url.protocol !== 'https:') return null;
  const number = url.hostname === 'wa.me' ? /^\/(\d+)\/?$/.exec(url.pathname)?.[1] :
    url.hostname === 'api.whatsapp.com' && url.pathname === '/send' ? url.searchParams.get('phone')?.replace(/^\+/, '') : null;
  return number && /^[1-9]\d{9,14}$/.test(number) ? '+' + number : null;
}
