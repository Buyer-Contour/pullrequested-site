import assert from 'node:assert/strict';
import test from 'node:test';
import { Challenge, Credential } from 'mppx';
import { Attribution } from 'mppx/tempo';
import { encodeFunctionData, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { Transaction } from 'viem/tempo';
import { validateDiscoveryExtension } from '@x402/extensions/bazaar';
import { tempoOusd } from '../lib/payments/mpp.mjs';
import site from '../workers/site.mjs';
import { businessReachabilityDiscovery, businessReachabilityPath, businessReachabilityPrice } from '../workers/business-reachability.mjs';
import { checkBusinessReachability, parseReachability, reachabilityCost } from '../workers/business-reachability-sources.mjs';
import { probePaidRoute } from '../workers/pay-per-call.mjs';

const origin = 'https://phantompipe.com';
const url = origin + businessReachabilityPath;
const env = {
  MPP_PAY_TO: '0xD95C1942dce3c8622AcdB0436B4BC9e93B3E0765', MPP_NETWORK: 'tempo',
  MPP_SECRET_KEY: 'local-fixture-signing-secret-not-for-production', BASE_SETTLER_PRIVATE_KEY: 'local-presence-fixture',
  PAYMENTS_STATE: { getByName: () => ({}) },
};
const registrySearch = 'https://find-and-update.company-information.service.gov.uk/search/companies';
const registry = 'https://find-and-update.company-information.service.gov.uk/company/12345678';
const home = 'https://exampleworkshop.com/';
const html = (body, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
const fixtureSite = '<title>Example Workshop</title><p>Book a consultation</p><a href="/contact">Contact</a>';

test('reachability validates one query shape and rejects nonpublic domains', () => {
  assert.equal(parseReachability(new URLSearchParams()), null);
  assert.deepEqual(parseReachability({ domain: ' EXAMPLEWORKSHOP.COM ' }), { domain: 'exampleworkshop.com' });
  assert.deepEqual(parseReachability({ country: 'GB', name: 'Example  Workshop' }), { name: 'Example Workshop', country: 'GB' });
  assert.deepEqual(parseReachability({ cnpj: '00.000.000/0001-91' }), { cnpj: '00000000000191' });
  for (const params of ['domain=127.1', 'domain=api.localhost', 'domain=user%40example.com', 'domain=a.com%2F',
    'domain=a.com%3A443', 'domain=a.com&city=London', 'name=No+Place', 'city=London', 'domain=a.com&domain=b.com',
    'cnpj=12345', 'cnpj=00000000000191&country=BR']) {
    assert.throws(() => parseReachability(new URLSearchParams(params)), undefined, params);
  }
});

const brCnpj = '00000000000191';
const brRecord = 'https://minhareceita.org/' + brCnpj;
const brHome = 'https://cafedasflores.com.br/';
const brBranch = brHome + 'unidades/campinas';
const searchResponse = (text, hits = []) => Response.json({
  content: [{ type: 'web_search_tool_result', content: hits }, { type: 'text', text }], usage: {},
});
const registration = (status = 'ATIVA') => Response.json({
  cnpj: brCnpj, razao_social: 'EXEMPLO COMERCIO LTDA', nome_fantasia: 'Café das Flores',
  municipio: 'CAMPINAS', descricao_situacao_cadastral: status, ddd_telefone_1: '1930000000', email: 'loja@example.com',
});

test('Brazilian CNPJ resolves the trade name and prioritizes the city branch and its WhatsApp', async () => {
  const { result } = await checkBusinessReachability({ cnpj: brCnpj }, { fetcher: async (input) => {
    if (input === brRecord) return registration();
    if (input === brHome) return html('<title>Café das Flores</title><a href="/unidades/campinas">Campinas</a>');
    if (input === brBranch) return html('<title>Café das Flores Campinas</title><h1>Cardápio</h1>' +
      '<a href="https://wa.me.example.com/5519900000000">Unrelated</a>' +
      '<a href="https://api.whatsapp.com/send?phone=5519912345678">WhatsApp</a>');
    return html('', 404);
  } });
  assert.equal(result.verdict, 'trading');
  assert.equal(result.whatsapp, '+5519912345678');
  assert.equal(result.evidence.whatsapp[0].url, brBranch);
  assert.equal(result.email, 'loja@example.com');
  assert.equal(result.evidence.phone[0].url, brRecord);
});

test('Brazilian name lookup can validate an indexed CNPJ and use an independently indexed branch', async () => {
  const query = parseReachability({ name: 'Exemplo Comercio LTDA', city: 'Campinas', country: 'BR' });
  const { result } = await checkBusinessReachability(query, { key: 'fixture', fetcher: async (input) => {
    if (input === brRecord) return registration();
    if (input === 'https://api.anthropic.com/v1/messages') return searchResponse('cafedasflores.com.br', [
      { url: 'https://www.econodata.com.br/consulta-empresa/' + brCnpj, title: 'Exemplo Comercio CNPJ' },
      { url: brBranch, title: 'Café das Flores Campinas' },
    ]);
    if (input === brHome) return html('<title>Café das Flores</title><p>Reservas.</p>');
    if (input === brBranch) return html('<title>Café das Flores Campinas</title><p>Peça agora!</p>');
    return html('', 404);
  } });
  assert.equal(result.verdict, 'trading');
  assert.equal(result.website, brBranch);
  assert.deepEqual(result.query, query);
});

test('CNPJ lookup rejects a registry outage but preserves an inconclusive result for a missing record', async () => {
  await assert.rejects(checkBusinessReachability({ cnpj: brCnpj }, { fetcher: async (input) => {
    if (input === brRecord) throw new DOMException('Timed out', 'TimeoutError');
    return html('', 503);
  } }), { message: 'business_reachability_sources_unavailable' });
  const { result } = await checkBusinessReachability({ cnpj: brCnpj }, { fetcher: async () => html('', 404) });
  assert.equal(result.verdict, 'ambiguous');
});

test('matching city and brand do not override a different published branch CNPJ', async () => {
  const { result } = await checkBusinessReachability({ cnpj: brCnpj }, { key: 'fixture', fetcher: async (input) => {
    if (input === brRecord) return registration();
    if (input === brHome) return html('<title>Café das Flores</title><a href="/unidades/campinas">Campinas</a>');
    if (input === brBranch) return html('<title>Café das Flores Campinas</title><p>CNPJ 00.000.000/0002-72. Cardápio.</p>' +
      '<a href="https://wa.me/5519912345678">WhatsApp</a>');
    if (input === 'https://api.anthropic.com/v1/messages') return searchResponse('NONE');
    return html('', 404);
  } });
  assert.notEqual(result.verdict, 'trading');
  assert.equal(result.whatsapp, null);
});

test('a rejected live snapshot record does not exclude independently matched websites', async () => {
  const query = { name: 'Frango Atropelado - Nova Europa LTDA', city: 'Campinas', country: 'BR' };
  const website = 'https://frangoatropeladonovaeuropa.com.br/';
  const { result } = await checkBusinessReachability(query, { fetcher: async (input) => {
    if (input === 'https://minhareceita.org/70588193000129') return Response.json({
      cnpj: '70588193000129', razao_social: 'Different Company LTDA', nome_fantasia: '',
      municipio: 'COTIA', descricao_situacao_cadastral: 'ATIVA',
    });
    if (input === website) return html('<title>Frango Atropelado - Nova Europa</title><p>Campinas. Cardápio. CNPJ 00.000.000/0002-72.</p>');
    return html('', 404);
  } });
  assert.equal(result.verdict, 'trading');
  assert.equal(result.website, website);
});

test('city lookup prefers matched branch email and phone over headquarters contacts', async () => {
  const { result } = await checkBusinessReachability({ name: 'Café das Flores', city: 'Campinas', country: 'BR' }, {
    key: 'fixture', fetcher: async (input) => {
      if (input === brHome) return html('<title>Café das Flores</title><p>Campinas.</p>' +
        '<a href="mailto:hq@cafedasflores.com.br">HQ</a><a href="tel:+551130000000">HQ</a>');
      if (input === 'https://api.anthropic.com/v1/messages') return searchResponse(brBranch);
      if (input === brBranch) return html('<title>Café das Flores Campinas</title><p>Cardápio.</p>' +
        '<a href="mailto:campinas@cafedasflores.com.br">Campinas</a><a href="tel:+551930000000">Campinas</a>');
      return html('', 404);
    },
  });
  assert.equal(result.email, 'campinas@cafedasflores.com.br');
  assert.equal(result.phone, '+551930000000');
  assert.equal(result.evidence.email[0].url, brBranch);
  assert.equal(result.evidence.phone[0].url, brBranch);
});

test('a legal page mentioning the city does not outrank business contacts', async () => {
  for (const [path, heading] of [['/contato-privacidade', 'Privacidade e termos (LGPD)'], ['/legal-terms', 'Privacy and cookies']]) {
    const { result } = await checkBusinessReachability({ name: 'Café das Flores', city: 'Campinas', country: 'BR' }, {
      fetcher: async (input) => {
        if (input === brHome) return html('<title>Café das Flores</title><p>Campinas. Cardápio.</p>' +
          '<a href="mailto:loja@cafedasflores.com.br">Loja</a>' +
          '<a href="' + path + '">Contato Campinas</a>');
        if (input === new URL(path, brHome).href) return html('<title>' + heading + ' — Campinas</title>' +
          '<a href="mailto:dpo@cafedasflores.com.br">DPO</a>');
        return html('', 404);
      },
    });
    assert.equal(result.email, 'loja@cafedasflores.com.br');
    assert.equal(result.evidence.email[0].url, brHome);
  }
});

test('a branch title containing a legal-page keyword can still supply local contacts', async () => {
  const website = 'https://morecookies.com.br/';
  const branch = website + 'unidades/campinas';
  const { result } = await checkBusinessReachability({ name: 'More Cookies', city: 'Campinas', country: 'BR' }, {
    fetcher: async (input) => {
      if (input === website) return html('<title>More Cookies</title><p>Campinas. Cardápio.</p>' +
        '<a href="mailto:hq@morecookies.com.br">HQ</a><a href="/unidades/campinas">Campinas</a>');
      if (input === branch) return html('<title>More Cookies – Campinas</title>' +
        '<a href="mailto:campinas@morecookies.com.br">Campinas</a>');
      return html('', 404);
    },
  });
  assert.equal(result.email, 'campinas@morecookies.com.br');
  assert.equal(result.evidence.email[0].url, branch);
});

test('inactive Brazilian registrations cannot trade and active registration alone proves no reachability', async () => {
  for (const status of ['BAIXADA', 'INAPTA', 'ATIVA']) {
    const { result } = await checkBusinessReachability({ cnpj: brCnpj }, { key: 'fixture', fetcher: async (input) => {
      if (input === brRecord) return registration(status);
      if (input === 'https://api.anthropic.com/v1/messages') return searchResponse('NONE');
      return html('', 404);
    } });
    assert.equal(result.verdict, 'not_found');
    assert.equal(result.email, null);
    assert.equal(result.phone, null);
    assert.equal(result.whatsapp, null);
    assert.ok(result.evidence.verdict.some(({ note }) => note.includes(status)));
  }
});

test('indexed iFood storefront requires matched brand and branch without claiming website or contacts', async () => {
  const storefront = 'https://www.ifood.com.br/delivery/campinas-sp/cafe-das-flores/80c814f3-641f-4b27-b9dd-062655a2ef2b';
  for (const [city, title, verdict] of [
    ['Campinas', 'Café das Flores | iFood', 'trading'],
    ['Cotia', 'Café das Flores | iFood', 'not_found'],
    ['Campinas', 'Café das Flores fechado definitivamente | iFood', 'not_found'],
  ]) {
    const { result } = await checkBusinessReachability({ name: 'Café das Flores', city, country: 'BR' }, { key: 'fixture',
      fetcher: async (input) => input === 'https://api.anthropic.com/v1/messages' ?
        searchResponse(storefront, [{ url: storefront, title }]) : html('', 404) });
    assert.equal(result.verdict, verdict);
    assert.equal(result.website, null);
    assert.equal(result.phone, null);
    assert.equal(result.whatsapp, null);
  }
});

test('Brazilian local pre-launch and permanent closure override commercial site copy', async () => {
  for (const [heading, verdict] of [['Inauguração em breve', 'pre_launch'], ['Fechado definitivamente', 'not_found']]) {
    const { result } = await checkBusinessReachability({ domain: 'cafedasflores.com.br' }, { fetcher: async (input) => {
      assert.equal(input, brHome);
      return html('<title>Café das Flores</title><h1>' + heading + '</h1><p>Cardápio e reservas</p>');
    } });
    assert.equal(result.verdict, verdict);
  }
});

test('name lookup corroborates registration and extracts first-party contacts without buying a search', async () => {
  const { result, usage } = await checkBusinessReachability({ name: 'Example Workshop Ltd', city: 'London' }, {
    fetcher: async (input) => {
      if (input.startsWith(registrySearch)) return html('<li class="type-company"><h3><a href="/company/12345678">Example Workshop Ltd</a></h3><p>Incorporated today</p><p>1 Work Road, London, W1W 5PF</p></li>');
      if (input === home) return html(fixtureSite);
      if (input === home + 'contact') return html('Company No. 12345678 <a href="mailto:desk@exampleworkshop.com">Email</a> <a href="tel:+44 20 7000 0000">Call</a>');
      assert.notEqual(input, 'https://api.anthropic.com/v1/messages');
      return html('', 404);
    },
  });
  assert.equal(result.verdict, 'trading');
  assert.equal(result.website, home);
  assert.equal(result.email, 'desk@exampleworkshop.com');
  assert.equal(result.phone, '+442070000000');
  assert.equal(result.evidence.email[0].url, home + 'contact');
  assert.equal(result.evidence.phone[0].url, home + 'contact');
  assert.ok(result.evidence.verdict.some(({ url }) => url === registry));
  assert.equal(reachabilityCost(usage), 0);
});

test('a registry match does not verify a namesake website outside the requested city', async () => {
  const { result } = await checkBusinessReachability({ name: 'Example Workshop Ltd', city: 'London' }, {
    key: 'fake-key',
    fetcher: async (input) => {
      if (input.startsWith(registrySearch)) return html('<li class="type-company"><h3><a href="/company/12345678">Example Workshop Ltd</a></h3><p>1 Work Road, London, W1W 5PF</p></li>');
      if (input === home) return html('<title>Example Workshop Ltd</title><p>Book now in Manchester</p><a href="mailto:desk@exampleworkshop.com">Email</a>');
      if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
        content: [{ type: 'web_search_tool_result', content: [] }, { type: 'text', text: 'NONE' }], usage: {},
      });
      return html('', 404);
    },
  });
  assert.equal(result.verdict, 'ambiguous');
  assert.equal(result.website, null);
  assert.equal(result.email, null);
});

test('pre-launch wins over commercial copy and parked or unsafe redirected sites are not matches', async () => {
  const query = { domain: 'exampleworkshop.com' };
  const answer = async (fetcher) => (await checkBusinessReachability(query, { fetcher })).result;
  const preLaunch = await answer(async () => html('<title>Example Workshop</title><p>Launching soon</p><p>Book a consultation</p>'));
  assert.equal(preLaunch.verdict, 'pre_launch');
  assert.match(preLaunch.evidence.verdict[0].note, /Launching soon/);
  assert.equal((await answer(async () => html('<title>Domain for sale</title><p>Buy this domain</p>'))).verdict, 'not_found');
  let requests = 0;
  const redirected = await answer(async (input) => {
    requests++;
    assert.equal(input, home);
    return new Response(null, { status: 302, headers: { Location: 'http://192.168.0.1/' } });
  });
  assert.equal(redirected.verdict, 'not_found');
  assert.equal(requests, 1);
});

test('privacy language about information not being sent is not a pre-launch signal', async () => {
  const { result } = await checkBusinessReachability({ domain: 'exampleworkshop.com' }, {
    fetcher: async (input) => input === home ?
      html('<title>Example Workshop</title><p>Order online</p><a href="/privacy">Privacy</a>') :
      html('<title>Privacy</title><p>No information is sent to advertisers.</p>'),
  });
  assert.equal(result.verdict, 'trading');
  assert.match(result.evidence.verdict[0].note, /Order online/);
});

test('a blocked domain is inconclusive rather than missing', async () => {
  for (const fetcher of [async () => html('Forbidden', 403), async () => html('<title>Just a moment</title>')]) {
    const { result } = await checkBusinessReachability({ domain: 'exampleworkshop.com' }, { fetcher });
    assert.equal(result.verdict, 'ambiguous');
    assert.equal(result.website, null);
    assert.deepEqual(result.evidence.verdict, [{ url: home, note: 'Access was blocked; the site could not be checked.' }]);
  }
});

test('fallback meters web search and does not copy a model-suggested contact or an uncorroborated site', async () => {
  const { result, usage } = await checkBusinessReachability({ name: 'Example Workshop', city: 'London' }, {
    key: 'fake-key',
    fetcher: async (input, init) => {
      if (input === 'https://api.anthropic.com/v1/messages') {
        assert.equal(init.redirect, 'manual');
        assert.equal(JSON.parse(init.body).tools[0].max_uses, 1);
        return Response.json({
          content: [{ type: 'web_search_tool_result', content: [] },
            { type: 'text', text: 'https://unrelated.com/\nmade-up@unrelated.com' }],
          usage: { input_tokens: 200, output_tokens: 20, server_tool_use: { web_search_requests: 1 } },
        });
      }
      if (input === 'https://unrelated.com/') return html('<title>Other Business</title><p>Book a consultation in London</p>');
      return html('', 404);
    },
  });
  assert.equal(result.verdict, 'not_found');
  assert.equal(result.email, null);
  assert.equal(result.website, null);
  assert.equal(reachabilityCost(usage), 0.0103);
});

test('fallback rejects redirects without forwarding the Anthropic key', async () => {
  const requested = [];
  await assert.rejects(checkBusinessReachability({ name: 'Example Workshop', country: 'GB' }, {
    key: 'fake-key',
    fetcher: async (input, init) => {
      requested.push(input);
      if (input !== 'https://api.anthropic.com/v1/messages') return html('', 404);
      assert.equal(init.redirect, 'manual');
      return new Response(null, { status: 307, headers: { Location: 'https://unrelated.com/redirect' } });
    },
  }), /business_reachability_search_unavailable/);
  assert.ok(!requested.includes('https://unrelated.com/redirect'));
});

test('a blocked official storefront can trade on localized, first-party search evidence without contacts', async () => {
  const storefront = 'https://www.exampleworkshop.com/';
  const offering = storefront + 'shop/en-GB/groceries';
  const parent = 'https://exampleworkshopplc.com/';
  const related = 'https://exampleworkshopbank.com/';
  for (const [country, url, expected, label = 'Example Workshop'] of [
    ['GB', offering, 'trading'],
    ['UK', offering, 'trading'],
    ['Great Britain', offering, 'trading'],
    ['England', offering, 'trading'],
    ['US', offering, 'ambiguous'],
    ['USA', storefront + 'shop/en-US/groceries', 'trading'],
    ['United States of America', storefront + 'shop/en-US/groceries', 'trading'],
    ['Canada', storefront + 'shop/en-CA/groceries', 'trading'],
    ['FR', storefront + 'shop/fr-CA/groceries', 'ambiguous'],
    ['GB', storefront + 'log-in', 'trading', 'Example Workshop UK'],
    ['GB', 'https://directory.com/en-GB/exampleworkshop', 'ambiguous'],
  ]) {
    const { result } = await checkBusinessReachability({ name: 'Example Workshop', country }, {
      key: 'fake-key',
      fetcher: async (input) => {
        if (input === home) return new Response(null, { status: 301, headers: { Location: storefront } });
        if (input === storefront) return html('Access denied', 403);
        if (input === parent) return html('<title>Example Workshop PLC</title><p>Example Workshop, GB and US</p>');
        if (input === related) return html('<title>Example Workshop Bank</title><p>Example Workshop. GB and US. Book online.</p>');
        if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
          content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url,
            title: 'Online food shopping and grocery delivery - ' + label }] },
          { type: 'text', text: parent + '\n' + storefront + '\n' + related }], usage: {},
        });
        return html('', 404);
      },
    });
    assert.equal(result.verdict, expected);
    assert.equal(result.email, null);
    assert.equal(result.phone, null);
    if (expected === 'trading') {
      assert.equal(result.website, storefront);
      assert.deepEqual(result.evidence.verdict.map(({ url: evidenceUrl }) => evidenceUrl), [url, url, storefront]);
    } else assert.notEqual(result.website, storefront);
  }
});

test('UK search evidence cannot verify a blocked US storefront on the same host', async () => {
  const us = home + 'shop/en-US/';
  const ukOffering = home + 'shop/en-GB/groceries';
  const { result } = await checkBusinessReachability({ name: 'Example Workshop', country: 'GB' }, {
    key: 'fake-key',
    fetcher: async (input) => {
      if (input === home) return new Response(null, { status: 302, headers: { Location: us } });
      if (input === us) return html('Access denied', 403);
      if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
        content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: ukOffering,
          title: 'Online food shopping - Example Workshop' }] }, { type: 'text', text: home }], usage: {},
      });
      return html('', 404);
    },
  });
  assert.notEqual(result.verdict, 'trading');
  assert.equal(result.website, null);
});

test('registry-backed website and verified contacts outrank a blocked indexed namesake', async () => {
  const registered = 'https://exampleworkshopgroup.com/';
  const indexed = home + 'shop/en-GB/london';
  const { result } = await checkBusinessReachability({ name: 'Example Workshop Ltd', city: 'London', country: 'GB' }, {
    key: 'fake-key',
    fetcher: async (input) => {
      if (input.startsWith(registrySearch)) return html('<li class="type-company"><h3><a href="/company/12345678">Example Workshop Ltd</a></h3><p>London, W1W 5PF</p></li>');
      if (input === home) return html('Access denied', 403);
      if (input === registered) return html('<title>Example Workshop Ltd</title><p>Company No. 12345678</p><a href="mailto:desk@workshop.co.uk">Email</a>');
      if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
        content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: indexed,
          title: 'Online food shopping - Example Workshop' }] }, { type: 'text', text: home + '\n' + registered }], usage: {},
      });
      return html('', 404);
    },
  });
  assert.equal(result.website, registered);
  assert.equal(result.email, 'desk@workshop.co.uk');
  assert.equal(result.verdict, 'ambiguous');
  assert.ok(result.evidence.website.some(({ url }) => url === registry));
});

test('links to a blocked storefront do not override registry-backed site status', async () => {
  const registered = 'https://exampleworkshopgroup.com/';
  const indexed = home + 'shop/en-GB/london';
  for (const [copy, verdict] of [
    ['Our shop is not yet open.', 'pre_launch'],
    ['We are not affiliated with', 'ambiguous'],
  ]) {
    const { result } = await checkBusinessReachability({ name: 'Example Workshop Ltd', city: 'London', country: 'GB' }, {
      key: 'fake-key',
      fetcher: async (input) => {
        if (input.startsWith(registrySearch)) return html('<li class="type-company"><h3><a href="/company/12345678">Example Workshop Ltd</a></h3><p>London, W1W 5PF</p></li>');
        if (input === home) return html('Access denied', 403);
        if (input === registered) return html('<title>Example Workshop Ltd</title><p>Company No. 12345678. ' + copy + ' <a href="' + home + '">Example Workshop</a></p>');
        if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
          content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: indexed,
            title: 'Online food shopping - Example Workshop' }] }, { type: 'text', text: home + '\n' + registered }], usage: {},
        });
        return html('', 404);
      },
    });
    assert.equal(result.website, registered);
    assert.equal(result.verdict, verdict);
    assert.ok(result.evidence.verdict.every(({ url }) => url !== indexed));
  }
});

test('fallback checks the full hosted business URL even after probing its host', async () => {
  const hosted = 'https://exampleworkshop.com/shops/london?store=42';
  const { result } = await checkBusinessReachability({ name: 'Example Workshop', city: 'London' }, {
    key: 'fake-key',
    fetcher: async (input) => {
      if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
        content: [{ type: 'web_search_tool_result', content: [] }, { type: 'text', text: hosted + '#contact' }], usage: {},
      });
      if (input === home) return html('<title>Example Workshop hosting</title><p>Hosted business sites</p>');
      if (input === hosted) return html('<title>Example Workshop</title><p>Book now in London</p>');
      return html('', 404);
    },
  });
  assert.equal(result.verdict, 'trading');
  assert.equal(result.website, hosted);
});

test('a locale landing page can use the same-site contact page at the root', async () => {
  const { result } = await checkBusinessReachability({ domain: 'exampleworkshop.com' }, {
    fetcher: async (input) => {
      if (input === home) return new Response(null, { status: 302, headers: { Location: '/en/' } });
      if (input === home + 'en/') return html(fixtureSite);
      if (input === home + 'contact') return html('<a href="mailto:desk@exampleworkshop.com">Email</a>');
      return html('', 404);
    },
  });
  assert.equal(result.verdict, 'trading');
  assert.equal(result.email, 'desk@exampleworkshop.com');
});

test('hosted business pages do not borrow contacts from elsewhere on the platform', async () => {
  const hosted = 'https://storefront.example.com/shops/workshop/';
  const platformSupport = 'https://storefront.example.com/support/contact';
  const { result } = await checkBusinessReachability({ name: 'Example Workshop', city: 'London' }, {
    key: 'fake-key',
    fetcher: async (input) => {
      if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
        content: [{ type: 'web_search_tool_result', content: [] }, { type: 'text', text: hosted }], usage: {},
      });
      if (input === hosted) return html('<title>Example Workshop</title><p>Order online in London</p>' +
        '<a href="' + platformSupport + '">Contact platform</a><a href="contact">Contact the shop</a>' +
        '<a href="about">About the shop</a>');
      if (input === hosted + 'contact') return html('<a href="tel:+442070000000">Call the shop</a>');
      if (input === hosted + 'about') return new Response(null, { status: 302, headers: { Location: platformSupport } });
      if (input === platformSupport) return html('<a href="mailto:support@storefront.example.com">Contact platform</a>');
      return html('', 404);
    },
  });
  assert.equal(result.verdict, 'trading');
  assert.equal(result.website, hosted);
  assert.equal(result.email, null);
  assert.equal(result.phone, '+442070000000');
});

for (const booking of [home + 'booking', 'https://book.exampleworkshop.com/calendar']) {
test('a verified booking page supplements the verified homepage: ' + booking, async () => {
  const { result } = await checkBusinessReachability({ name: 'Example Workshop', city: 'London' }, {
    key: 'fake-key',
    fetcher: async (input) => {
      if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
        content: [{ type: 'web_search_tool_result', content: [] }, { type: 'text', text: booking }], usage: {},
      });
      if (input === home) return html('<title>Example Workshop</title><p>London</p><a href="mailto:desk@exampleworkshop.com">Email</a><a href="' + booking + '">Booking</a>');
      if (input === booking) return html('<title>Example Workshop</title><p>Book now in London</p><a href="tel:+442070000000">Call</a>');
      return html('', 404);
    },
  });
  assert.equal(result.verdict, 'trading');
  assert.equal(result.website, home);
  assert.equal(result.email, 'desk@exampleworkshop.com');
  assert.equal(result.phone, '+442070000000');
  assert.equal(result.evidence.verdict[0].url, booking);
});
}

test('trading evidence wins across verified pages regardless of search order', async () => {
  const launch = home + 'launch';
  const booking = home + 'booking';
  for (const urls of [[launch, booking], [booking, launch]]) {
    const { result } = await checkBusinessReachability({ name: 'Example Workshop', city: 'London' }, {
      key: 'fake-key',
      fetcher: async (input) => {
        if (input === 'https://api.anthropic.com/v1/messages') return Response.json({
          content: [{ type: 'web_search_tool_result', content: [] }, { type: 'text', text: urls.join('\n') }], usage: {},
        });
        if (input === launch) return html('<title>Example Workshop</title><p>Launching soon in London</p>');
        if (input === booking) return html('<title>Example Workshop</title><p>Book now in London</p>');
        return html('', 404);
      },
    });
    assert.equal(result.verdict, 'trading');
    assert.equal(result.evidence.verdict[0].url, booking);
  }
});

test('bare lookup is dual-rail Bazaar discovery only; unsupported credentials cannot run a lookup', async () => {
  const response = await site.fetch(new Request(url), env);
  assert.equal(response.status, 402);
  assert.equal(Challenge.fromResponse(response).request.amount, '24000');
  const base = JSON.parse(Buffer.from(response.headers.get('Payment-Required'), 'base64'));
  assert.equal(base.accepts[0].amount, '24000');
  assert.equal(validateDiscoveryExtension(base.extensions.bazaar).valid, true);
  const body = await response.json();
  assert.equal(body.discovery_only, true);
  assert.equal(body.amount_usd, businessReachabilityPrice);
  assert.equal(body.payment_options.prepaid, null);
  assert.deepEqual(body.input_schema, businessReachabilityDiscovery.querySchema);
  assert.equal((await site.fetch(new Request(url, { headers: { 'Payment-Signature': 'no-input' } }), env)).status, 400);
  assert.equal((await site.fetch(new Request(url + '?domain=exampleworkshop.com', { headers: { Authorization: 'Bearer not-allowed' } }), env)).status, 400);
  assert.equal((await site.fetch(new Request(url + '?name=Example'), env)).status, 400);
});

test('name lookups quote without sources, and a source failure on Tempo retry does not settle', async (t) => {
  const snapshots = new Map();
  let sources = 0;
  let resultAvailable = false;
  let settlements = 0;
  t.mock.method(globalThis, 'fetch', async (input) => {
    sources++;
    if (resultAvailable && input === 'https://tesco.com/') {
      return html('<title>Tesco</title><p>United Kingdom. Order online.</p>');
    }
    return html('', 404);
  });
  const workerEnv = { ...env, PAY_PER_CALL_STATE: { getByName: (id) => ({ fetch: async (input, init) => {
    const path = new URL(input).pathname;
    if (path === '/paid-payment') return new Response(null, { status: 404 });
    if (path === '/settle') {
      settlements++;
      const { result } = JSON.parse(init.body);
      return Response.json(result);
    }
    if (path === '/quota' || path === '/cache') return new Response(null, { status: 204 });
    assert.equal(path, '/');
    if (init?.method === 'POST') {
      snapshots.set(id, JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    return snapshots.has(id) ? Response.json(snapshots.get(id)) : new Response(null, { status: 404 });
  } }) } };
  const tesco = url + '?name=Tesco&country=GB';
  let challenge;
  for (const target of [tesco, url + '?name=Tesco&country=US', url + '?name=Tesco&city=London']) {
    const response = await site.fetch(new Request(target), workerEnv);
    assert.equal(response.status, 402);
    assert.equal((await response.json()).discovery_only, undefined);
    assert.ok(response.headers.has('Payment-Required'));
    const quote = Challenge.fromResponse(response);
    assert.equal(quote.request.amount, '24000');
    assert.equal(snapshots.get(quote.id).result, null);
    if (target === tesco) challenge = quote;
  }
  assert.equal(sources, 0);
  const payer = privateKeyToAccount('0x' + '2'.repeat(64));
  const memo = Attribution.encode({ challengeId: challenge.id, serverId: challenge.realm });
  const signature = await payer.signTransaction({
    type: 'tempo', chainId: 4217, nonce: 0, validBefore: Math.floor(Date.parse(challenge.expires) / 1000),
    gas: 60_000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n,
    calls: [{ to: tempoOusd, data: encodeFunctionData({
      abi: parseAbi(['function transferWithMemo(address to, uint256 amount, bytes32 memo)']),
      args: [env.MPP_PAY_TO, 24000n, memo],
    }) }],
  }, { serializer: Transaction.serialize });
  const headers = { Authorization: Credential.serialize({ challenge, payload: { type: 'transaction', signature } }) };
  assert.equal((await site.fetch(new Request(url + '?name=Tesco&country=US', { headers }), workerEnv)).status, 400);
  assert.equal(sources, 0);
  const failure = await site.fetch(new Request(tesco, { headers }), workerEnv);
  assert.equal(failure.status, 503);
  assert.equal((await failure.json()).error, 'business_reachability_sources_unavailable');
  assert.ok(sources > 0);
  assert.equal(settlements, 0);
  resultAvailable = true;
  const paid = await site.fetch(new Request(tesco, { headers }), workerEnv);
  assert.equal(paid.status, 200);
  assert.equal((await paid.json()).verdict, 'trading');
  assert.equal(settlements, 1);
});

test('populated lookup prepares a payable result and the example acceptance contract', async (t) => {
  const example = url + '?domain=' + businessReachabilityDiscovery.queryParams.domain;
  t.mock.method(globalThis, 'fetch', async (input) => {
    assert.equal(input, 'https://futuresgrove.co.uk/');
    return html('<title>Futures Grove</title><p>Work with us</p><a href="mailto:info@futuresgrove.co.uk">Contact</a>');
  });
  const { response, result } = await probePaidRoute((request) => site.fetch(request, env), example, 'GET');
  assert.equal(response.status, 402);
  assert.equal((await response.json()).discovery_only, undefined);
  assert.equal(result.verdict, 'trading');
  assert.equal(result.email, 'info@futuresgrove.co.uk');
  const contract = (await (await site.fetch(new Request(origin + '/api/health/acceptance?route=business-reachability'), env)).json());
  assert.equal(contract.discovery.http_status, 402);
  assert.equal(contract.paid.example_response.email, result.email);
});
