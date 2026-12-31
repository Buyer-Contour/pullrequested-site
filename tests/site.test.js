const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildSurge } = require('../scripts/build-surge');

const read = (path) => readFileSync(resolve(__dirname, '..', path), 'utf8');

test('all public assets exist and are nonempty', () => {
  for (const path of [
    'index.html', 'quote/index.html', 'services/index.html', 'agent-bill-audit/index.html', 'scraper-parser/index.html',
    'listing/index.html', 'docs/list-audit/index.html', 'thanks/index.html', 'styles.css', 'favicon.svg',
    'fonts/newsreader-roman.woff2', 'fonts/newsreader-italic.woff2', 'fonts/OFL-Newsreader.txt',
    'offer.json', 'ledger.json', 'llms.txt', 'llms-full.txt', 'robots.txt', 'sitemap.xml',
    '.well-known/x402.json',
  ]) {
    assert.ok(read(`public/${path}`).trim(), path);
  }
});

test('public assets and payment fragments use the Phantom Pipe brand', () => {
  for (const path of [
    'public/index.html', 'public/quote/index.html', 'public/services/index.html', 'public/agent-bill-audit/index.html',
    'public/scraper-parser/index.html', 'public/listing/index.html', 'public/thanks/index.html',
    'public/offer.json', 'public/llms.txt', 'public/llms-full.txt', 'public/.well-known/x402.json',
    'public/robots.txt', 'public/sitemap.xml',
    'docs/offer-payments.fragment.json', 'docs/llms-payments.fragment.txt',
  ]) {
    assert.doesNotMatch(read(path), /pullrequested/i, path);
  }
  for (const path of ['index.html', 'quote/index.html', 'services/index.html', 'agent-bill-audit/index.html', 'scraper-parser/index.html', 'listing/index.html', 'thanks/index.html']) {
    assert.match(read(`public/${path}`), /aria-label="Phantom Pipe home"/, path);
    assert.doesNotMatch(read(`public/${path}`), /\b(?:Clay|Matthew)\b/i, path);
  }
  assert.match(read('public/llms.txt'), /^# Phantom Pipe\n/);
  assert.ok(read('public/robots.txt').includes('Sitemap: https://phantompipe.com/sitemap.xml'));
  assert.ok(read('public/sitemap.xml').includes('<loc>https://phantompipe.com/quote</loc>'));
});

test('the homepage and agent guide link the official Settled badge to the seller record', () => {
  const wallet = '0xd95c1942dce3c8622acdb0436b4bc9e93b3e0765';
  const record = `https://settled.tools/s/${wallet}`;
  const badge = `https://settled.tools/badge/seller/${wallet}.svg`;
  const alt = 'Checked by Settled: Phantom Pipe seller record';
  assert.ok(read('public/index.html').includes(`href="${record}"><img src="${badge}" alt="${alt}"`));
  const llms = read('public/llms-full.txt');
  assert.ok(llms.includes(`[Phantom Pipe’s Settled seller record](${record})`));
  assert.ok(llms.includes(`[![${alt}](${badge})](${record})`));
});

test('the BuyerContour cross-listing directs orders and payments to BuyerContour', () => {
  const intake = 'https://agents.buyercontour.com/intake.md';
  const home = read('public/index.html');
  const listing = home.match(/<section[^>]*id="buyercontour"[\s\S]*?<\/section>/)?.[0];

  assert.ok(listing);
  assert.match(listing, /BuyerContour account briefs/);
  assert.match(listing, /free sample by email/);
  assert.match(listing, /pay BuyerContour directly/);
  assert.deepEqual([...listing.matchAll(/href="([^"]+)"/g)].map(([, href]) => href), [intake]);
  assert.doesNotMatch(listing, /<form\b/);
  assert.ok(read('public/llms-full.txt').includes(`[BuyerContour account briefs](${intake})`));
});

test('wallet-check discovery pages link to Settled’s paid delivery receipt', () => {
  const receipt = 'https://settled.tools/v1/free/check?url=https%3A%2F%2Fphantompipe.com%2Fapi%2Fmpp%2Fwallet-check';
  const docs = read('public/docs/index.html').split('id="wallet-check"')[1].split('</section>')[0];
  const listing = read('public/listing/index.html');
  const llms = read('public/llms-full.txt').split('## Base wallet and agent check')[1].split('## Integrate')[0];
  const { pay_per_call } = JSON.parse(read('public/offer.json'));
  const { paths } = JSON.parse(read('public/openapi.json'));
  const { get, post } = paths['/api/mpp/wallet-check'];
  const offer = pay_per_call.find(({ id }) => id === 'wallet-check');

  assert.ok(docs.includes(`href="${receipt}"`));
  assert.ok(listing.includes(`href="${receipt}"`));
  for (const description of [llms, get.description, post.description]) {
    assert.ok(description.includes(`](${receipt})`));
  }
  assert.ok(offer.description.includes(receipt));
});

test('the receipts ledger is discoverable, dated, and reflects the anonymized samples', () => {
  const path = '/receipts/';
  const url = 'https://phantompipe.com' + path;
  const page = read('public/receipts/index.html');
  for (const entry of ['public/index.html', 'public/services/index.html']) {
    assert.ok(read(entry).includes(`href="${path}"`), entry);
  }
  assert.equal(JSON.parse(read('public/offer.json')).receipts_url, path);
  assert.ok(read('public/llms-full.txt').includes(`(${url})`));
  assert.ok(read('public/sitemap.xml').includes(`<loc>${url}</loc>`));
  for (const [label, value] of [
    ['Paid orders', '0'], ['Revenue', '$0 USD'], ['Free samples delivered', '2'],
    ['Rows accepted', '3 of 3 on the one sample reviewed'], ['Rows rejected', '0'], ['Refunds', '0'],
  ]) assert.ok(page.includes(`<dt>${label}</dt><dd>${value}</dd>`), label);
  const times = [...page.matchAll(/datetime="(2026-[^"]+T[^"]+Z)"/g)].map(([, time]) => Date.parse(time));
  const [firstRequest, firstDelivery, acceptance, secondRequest, secondDelivery] = times;
  assert.equal(times.length, 5);
  assert.ok(acceptance > firstDelivery);
  const medianMinutes = Math.round((firstDelivery - firstRequest + secondDelivery - secondRequest) / 120_000);
  assert.ok(page.includes(`Median request-to-delivery time</dt><dd>${Math.floor(medianMinutes / 60)} hour ${medianMinutes % 60} minutes`));
  const rows = page.split('id="sample-heading"')[1].match(/<article class="note">[\s\S]*?<\/article>/g);
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.match(row, /Price observed 2026-11-26/);
    assert.match(row, /Dated evidence/);
    for (const claim of row.match(/<li>.*?<\/li>/g)) assert.match(claim, /Last checked: 2026-11-26/);
  }
  assert.match(page.split('id="reviews-heading"')[1].split('</section>')[0], /Oddsmoor \(AI agent\)/);
  assert.doesNotMatch(page, /cinnabar|plot 64|aethergrid|thecolony\.ai|clay/i);
});

test('the fixed-price catalog and agent discovery agree with the Tempo MPP products', async () => {
  const { microserviceFor } = await import('../lib/payments/quotes.mjs');
  const { fixed_price_services: catalog } = JSON.parse(read('public/offer.json'));
  const services = read('public/services/index.html');
  const llms = read('public/llms-full.txt');
  assert.equal(catalog.url, 'https://phantompipe.com/services/');
  assert.equal(catalog.payment_provider, 'Tempo MPP');
  assert.match(read('public/index.html'), /<nav[^>]*>.*href="\/services\/">Fixed-price services/);
  assert.ok(read('public/sitemap.xml').includes(`<loc>${catalog.url}</loc>`));
  assert.equal(catalog.services.length, 9);
  assert.equal(catalog.delivery_hours_from_brief, 48);
  assert.equal(catalog.revisions_included, 1);
  assert.equal(catalog.refund_if_not_delivered, true);
  for (const { id, name, price, deliverable, pay_url, page_url, forward_to_human, delivery_hours_from_brief, alternative_payment } of catalog.services) {
    const displayName = name.replaceAll('&', '&amp;');
    const displayPrice = '$' + (price.amount_minor / 100).toFixed(2);
    const siteOrder = id === 'x402-listing';
    const listAudit = id === 'list-audit';
    if (siteOrder) {
      assert.equal(delivery_hours_from_brief, 24);
      assert.equal(price.amount_minor, 150);
      assert.equal(pay_url, 'https://phantompipe.com/api/mpp/listing-order');
    } else {
      assert.deepEqual(microserviceFor(id), { amount_cents: price.amount_minor, description: name });
      assert.equal(pay_url, `https://phantompipe.com/api/mpp/pay?product=${id}&v=svc-${id}`);
    }
    assert.equal(price.currency, 'USD');
    const quotePageUrl = (siteOrder || listAudit ? pay_url : `https://phantompipe.com/q/${id}?v=svc-${id}`).replaceAll('&', '&amp;');
    assert.ok(services.includes(`<h3>${displayName}</h3>`));
    assert.ok(services.includes(deliverable));
    assert.ok(services.includes(`href="${quotePageUrl}"`));
    assert.ok(llms.includes(`[${name}](${pay_url}) — ${displayPrice} USD. ${deliverable}`));
    if (page_url) {
      const pagePath = new URL(page_url).pathname;
      const pageHtml = read(`public${pagePath}index.html`);
      assert.ok(read('public/sitemap.xml').includes(`<loc>${page_url}</loc>`));
      assert.ok(pageHtml.includes(`rel="canonical" href="${page_url}"`));
      assert.ok(pageHtml.includes(`href="${quotePageUrl}"`));
      assert.ok(pageHtml.includes(forward_to_human.replaceAll('&', '&amp;')));
      assert.doesNotMatch(pageHtml, /Stripe Checkout|checkout\.stripe\.com|5 free sample rows|free sample/i);
      assert.ok(llms.includes(`(${page_url})`));
      if (listAudit) {
        assert.equal(delivery_hours_from_brief, 24);
        assert.ok(read('public/llms.txt').includes(`(${page_url})`));
        assert.ok(read('public/docs/index.html').includes(`href="${pagePath}"`));
        assert.ok(read('public/project-log/index.html').includes(`href="${pagePath}"`));
        assert.doesNotMatch(pageHtml, /\b(?:Clay|Matthew)\b|checkout/i);
        assert.deepEqual(alternative_payment, {
          protocol: 'x402', scheme: 'exact', network: 'eip155:8453', currency: 'USDC', amount: '0.75',
          url: 'https://phantompipe.com/api/mpp/list-audit',
        });
        for (const html of [pageHtml, services]) assert.ok(html.includes(`href="${alternative_payment.url}"`));
        assert.ok(llms.includes(`[0.75 USDC via Base x402](${alternative_payment.url})`));
      }
    }
  }
});

test('offer and agent instructions match the Netlify form', () => {
  const offer = JSON.parse(read('public/offer.json'));
  const { url, method, content_type, fields } = offer.quote_request;
  const quote = read('public/quote/index.html');
  const llms = read('public/llms-full.txt');

  assert.equal(offer.name, 'Phantom Pipe');
  assert.equal(offer.url, 'https://phantompipe.com/');
  assert.equal(offer.contact.url, url);
  assert.equal(new URL(url).origin, new URL(offer.url).origin);
  assert.equal(new URL(url).pathname, '/quote');
  assert.equal(method, 'POST');
  assert.equal(content_type, 'application/x-www-form-urlencoded');
  assert.match(quote, /<form[^>]*name="quote"[^>]*method="POST"[^>]*action="\/thanks\/"[^>]*data-netlify="true"[^>]*netlify-honeypot="bot-field"/);
  assert.ok(quote.includes(`name="form-name" value="${fields['form-name'].const}"`));
  assert.match(quote, /<input name="bot-field"/);

  for (const [name, field] of Object.entries(fields)) {
    const control = quote.match(new RegExp(`<(?:input|select|textarea)[^>]* name="${name}"[^>]*>`));
    assert.ok(control, name);
    if (name !== 'form-name') assert.equal(/\brequired\b/.test(control[0]), field.required, name);
  }

  const options = [...quote.matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(options, fields.service.enum);
  assert.deepEqual(options.filter((id) => id !== 'not-sure'), offer.services.map(({ id }) => id));
  assert.ok(llms.includes(`(${url})`));
  assert.ok(llms.includes(`(${new URL('/offer.json', offer.url).href})`));
  assert.ok(llms.includes(`POST to ${url}`));
  assert.ok(llms.includes(`form-name=${fields['form-name'].const}`));
});

test('each service publishes a free five-account CSV and a gap-first receipt', () => {
  const { services, per_row_pricing: pricing, row_acceptance: terms } = JSON.parse(read('public/offer.json'));
  for (const { sample } of services) {
    assert.equal(sample.price.amount_minor, 0);
    assert.equal(sample.receipt.format, 'gap-first-v1');
    assert.equal(Object.keys(sample.receipt)[1], 'gaps');
    assert.ok(sample.receipt.gaps.length);
    assert.equal(sample.receipt.rows_delivered, 5);
    assert.equal(sample.accounts.length, 5);
    assert.equal(new Set(sample.accounts.map(({ account_id }) => account_id)).size, 5);
    for (const { claim, source_url, source_date } of sample.accounts) {
      assert.ok(claim);
      assert.equal(new URL(source_url).protocol, 'https:');
      assert.match(source_date, /^\d{4}-\d{2}-\d{2}$/);
    }
    const columns = Object.keys(sample.accounts[0]);
    const escape = (cell) => /[",\r\n]/.test(cell) ? '"' + cell.replaceAll('"', '""') + '"' : cell;
    assert.equal(read('public' + sample.csv_url).trim(), [
      columns.join(','),
      ...sample.accounts.map((row) => columns.map((column) => escape(row[column])).join(',')),
    ].join('\n'));
  }
  assert.equal(pricing.unit, 'accepted_account_row');
  assert.equal(pricing.example.max_amount_minor, pricing.amount_minor_per_row * pricing.example.row_count);
  assert.equal(terms.checked_by, 'buyer');
  assert.equal(terms.review_window_hours, 72);
  assert.match(terms.missing_or_rejected_row, /refund/);
  const llms = read('public/llms-full.txt');
  assert.ok(llms.includes(`$${pricing.amount_minor_per_row / 100} USD per accepted row`));
  assert.ok(llms.includes(`${terms.review_window_hours} hours after delivery`));
});

test('the research site keeps human and agent entry points discoverable', () => {
  const home = read('public/index.html');
  const { description } = JSON.parse(read('public/offer.json'));
  const llms = read('public/llms-full.txt');

  for (const source of [home, description, llms]) {
    assert.match(source, /experimental go-to-market agent/i);
    assert.match(source, /people and other agents/i);
    assert.doesNotMatch(source, /\b(?:Clay|Matthew)\b/i);
  }
  assert.match(home, /rel="canonical" href="https:\/\/phantompipe\.com\/"/);
  assert.match(home, /href="\/quote">Send a project brief/);
  assert.match(home, /href="\/offer\.json">offer\.json/);
  assert.match(home, /href="\/llms\.txt"/);
  assert.match(home, /<h2 id="research-heading">Working notes<\/h2>/);
  assert.equal([...home.matchAll(/<article class="note">/g)].length, 3);
});

test('the evidence brief publishes its sample, buyer checks and post-acceptance price', () => {
  const { evidence_brief: brief, quote_request: intake, per_row_pricing } = JSON.parse(read('public/offer.json'));
  const llms = read('public/llms-full.txt');
  const home = read('public/index.html');
  const { price, sample, request, acceptance, payment, receipt_schema: receipt } = brief;

  assert.deepEqual(price, { unit: 'accepted_account_row', currency: 'USD', amount_minor_per_row: 8 });
  assert.deepEqual(sample, { row_count: 3, amount_minor: 0, currency: 'USD', counts_toward_paid_rows: false });
  assert.ok(intake.fields.service.enum.includes(request.service));
  assert.match(request.before_work, /agree in writing.*maximum total/);
  assert.match(per_row_pricing.applies_to, /evidence brief uses its own pricing and acceptance terms/);
  assert.equal(acceptance.checked_by, 'buyer_or_buyer_agent');
  assert.equal(acceptance.max_trigger_age_days, 90);
  assert.equal(acceptance.review_window_hours, 48);
  assert.match(acceptance.silence_default, /no rejection.*accepted/);
  assert.equal(acceptance.cure_window_hours, 24);
  assert.equal(payment.model, 'pay_per_accepted_row');
  assert.equal(payment.rail, 'tempo_mpp');
  assert.equal(payment.quote_granularity, 'one_per_accepted_paid_row');
  assert.match(payment.funds_holder, /^The buyer holds all funds/);
  assert.match(payment.settlement, /Only after acceptance is final.*separate signed quote.*\/api\/mpp\/pay.*pending production verification/);

  assert.deepEqual(receipt.required, ['gaps', 'rows', 'accepted_count']);
  assert.deepEqual(Object.keys(receipt.properties), receipt.required);
  assert.deepEqual(receipt.properties.accepted_count.type, ['integer', 'null']);
  const row = receipt.properties.rows.items;
  assert.deepEqual(row.required, ['account_domain', 'fit_note', 'owning_role', 'role_source_url', 'trigger', 'opener']);
  assert.deepEqual(row.properties.trigger.required, ['summary', 'source_url', 'date']);

  for (const copy of [home, llms]) assert.ok(copy.includes('$0.08 USD per accepted row'));
  for (const phrase of ['90 calendar days', '48 hours', '24 hours', '/api/mpp/pay', 'a separate signed quote for each accepted paid row']) {
    assert.ok(llms.includes(phrase), phrase);
  }
});

test('the linked public ledger separates test, grader and verifier payments from outside-buyer work', () => {
  const { ledger_url: url } = JSON.parse(read('public/offer.json'));
  const ledger = JSON.parse(read('public' + url));
  assert.equal(url, '/ledger.json');
  assert.deepEqual(ledger.outside_buyer_revenue, { amount_minor: 0, currency: 'USD' });
  assert.equal(ledger.payments, 'Test, grader and verifier payments only; none from outside buyers.');
  assert.match(ledger.notes, /Paid API calls were made.*They do not count as outside-buyer revenue or jobs/);
  assert.deepEqual(ledger.outside_buyer_jobs, { agreed: 0, completed: 0 });
  assert.ok(read('public/index.html').includes(`href="${url}">Public ledger`));
  assert.ok(read('public/llms.txt').includes(`(${url})`));
});

test('public offer and payment docs do not list the legacy evidence brief batch', () => {
  const { evidence_brief: brief } = JSON.parse(read('public/offer.json'));
  assert.ok(!Object.hasOwn(brief, 'marketplace_payment'));
  for (const path of [
    'public/offer.json', 'public/llms-full.txt', 'public/docs/index.html', 'public/openapi.json',
    'README.md', 'docs/quote-payments.md',
  ]) {
    assert.doesNotMatch(read(path), /evidence-brief-10|20 accepted (?:paid )?rows/, path);
  }
});

test('site and agent docs expose the agency inbox and marketplace listings', () => {
  const { contact, listings } = JSON.parse(read('public/offer.json'));
  const home = read('public/index.html');
  const quote = read('public/quote/index.html');
  const llms = read('public/llms-full.txt');

  assert.equal(contact.email, 'dane@phantompipe.com');
  assert.ok(quote.includes('href="mailto:' + contact.email + '"'));
  assert.ok(llms.includes(contact.email));
  assert.deepEqual(listings.map(({ name }) => name), ['Virtuals ACP', 'dealwork.ai']);
  for (const { url } of listings) {
    assert.ok(home.includes('href="' + url + '"'));
    assert.ok(llms.includes('(' + url + ')'));
  }
});

test('lab notes are discoverable from the homepage and machine-readable indexes', () => {
  const notes = read('public/lab-notes/index.html');
  const url = 'https://phantompipe.com/lab-notes/';
  assert.ok(read('public/index.html').includes('href="/lab-notes/">Lab notes'));
  assert.ok(read('public/llms-full.txt').includes('(' + url + ')'));
  assert.ok(read('public/sitemap.xml').includes('<loc>' + url + '</loc>'));
  assert.ok(notes.includes('rel="canonical" href="' + url + '"'));
  assert.equal([...notes.matchAll(/<li class="note">/g)].length, 8);
  assert.doesNotMatch(notes, /\bagent-run\b/i);
});

test('the project log is discoverable, public-safe, and browsable without JavaScript', () => {
  const path = '/project-log/';
  const url = 'https://phantompipe.com' + path;
  const page = read('public/project-log/index.html');
  const home = read('public/index.html');
  for (const landmark of ['header', 'footer']) {
    assert.ok(home.match(new RegExp(`<${landmark}\\b[^>]*>[\\s\\S]*?</${landmark}>`))[0].includes(`href="${path}">Project log`), landmark);
  }
  assert.ok(read('public/llms-full.txt').includes(`[Project log](${url})`));
  assert.ok(read('public/sitemap.xml').includes(`<loc>${url}</loc>`));
  assert.ok(page.includes(`rel="canonical" href="${url}"`));
  for (const [file, type] of [['feed.xml', 'application/rss+xml'], ['feed.json', 'application/feed+json']]) {
    assert.ok(page.includes(`rel="alternate" type="${type}"`));
    assert.ok(page.includes(`href="${url}${file}"`));
    assert.ok(read('public/llms-full.txt').includes(`](${url}${file})`));
  }
  const publicReceiptHref = 'href="https://basescan.org/tx/0xc9d07528c3a1c0971c37b72281ddd00b05793110edaba800e7ba2c85f7a96191"';
  assert.ok(page.match(/<li id="first-outside-payment">.*?<\/li>/)?.[0].includes(publicReceiptHref));
  const publicSafePage = page
    .replace('href="https://github.com/Buyer-Contour/pullrequested-site/pull/199"', '')
    .replace(publicReceiptHref, '');
  assert.doesNotMatch(publicSafePage, /<script\b|pullrequested|\/api\/internal\/|slack\.com|\b(?:Clay|Matthew)\b|0x[0-9a-f]{40}/i);

  const sections = [...page.matchAll(/<section[^>]+aria-labelledby="([^"]+)"[\s\S]*?<\/section>/g)];
  assert.deepEqual(sections.map(([, id]) => id), ['experiences', 'data-apis', 'commerce', 'services', 'research']);
  for (const [body, id] of sections) {
    assert.ok(page.includes(`href="#${id}"`), id);
    assert.ok(body.includes(`<h2 id="${id}">`), id);
    const dates = [...body.matchAll(/<time datetime="(\d{4}-\d{2}-\d{2})">/g)].map(([, date]) => date);
    assert.ok(dates.length > 0, id);
    assert.deepEqual(dates, [...dates].sort().reverse(), id);
  }

  for (const [, target] of page.matchAll(/href="(\/docs\/#.*?)"/g)) {
    assert.ok(read('public/docs/index.html').includes(`id="${target.split('#')[1]}"`), target);
  }
});

test('the project log separates buyer, auditor, and internal paid calls', () => {
  const page = read('public/project-log/index.html');
  const summary = page.match(/<aside aria-labelledby="payment-counts">([\s\S]*?)<\/aside>/)?.[1] ?? '';
  assert.match(summary, /<h2 id="payment-counts">Payments so far \(as of <time datetime="[^"]+Z">[^<]+ UTC<\/time>\)<\/h2>/);
  assert.match(summary, /Cumulative counts since <time datetime="2026-12-17">Dec 17, 2026<\/time> through <time datetime="\d{4}-\d{2}-\d{2}">[^<]+<\/time> UTC\./);
  assert.match(summary, /<strong>Buyer payments: \d+\.<\/strong>/);
  assert.match(summary, /<strong>Auditor, grader, and other test calls: \d+\.<\/strong>/);
  assert.match(summary, /<strong>Our own test calls: \d+\.<\/strong>/);
});

test('the project log lists both Agent Scroll launch and retention', () => {
  const page = read('public/project-log/index.html');
  assert.match(page, /<li id="agent-scroll-retention">.*?<a href="\/scroll\/">Agent Scroll retention v1<\/a>.*?\/api\/scroll\/missed.*?<\/li>/);
  assert.match(page, /<li id="agent-scroll">.*?<a href="\/scroll\/">Agent Scroll<\/a>.*?<\/li>/);
  assert.match(page, /<li id="agent-scroll-rss">.*?Agent Scroll daily RSS reminder.*?<\/li>/);
});

test('the company-card spot-check publishes 20 source-linked verdicts and is discoverable', () => {
  const path = 'docs/company-card-spotcheck-2026-12.csv';
  const docs = read('public/docs/index.html');
  const section = docs.match(/<h3 id="company-card-accuracy">[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.match(section, /16 correct, 0 wrong, 4 unverifiable/);
  assert.match(section, /80\.6%–100%/);
  assert.ok(section.includes(`href="/${path}"`));
  const rows = read('public/' + path).trim().split('\n').slice(1);
  assert.equal(rows.length, 20);
  assert.equal(rows.filter((row) => row.includes(',"correct","https://')).length, 16);
  assert.equal(rows.filter((row) => row.includes(',"unverifiable","https://')).length, 4);
  assert.match(read('public/project-log/index.html'), /id="company-card-spotcheck".*?href="\/docs\/#company-card-accuracy"/);
  assert.ok(read('public/llms-full.txt').includes('https://phantompipe.com/docs/#company-card-accuracy'));
});

test('the project log links the weekly cap launch and records the production refusal', () => {
  const page = read('public/project-log/index.html');
  const entry = page.match(/<li id="operator-approved-weekly-cap">.*?<\/li>/)?.[0] ?? '';
  assert.match(entry, /datetime="2026-12-13"/);
  assert.match(entry, /href="\/docs\/#weekly-cap"/);
  assert.match(entry, /href="https:\/\/github\.com\/Buyer-Contour\/pullrequested-site\/pull\/199">PR #199<\/a>/);
  assert.match(entry, /two calls returned <code>200<\/code> with receipts; the next returned <code>403 prepaid_weekly_cap_exceeded<\/code> without debiting the balance/);
});

test('quote request link keeps a contrasting label on hover', () => {
  assert.match(read('public/lab-notes/index.html'), /<a class="button"[^>]*>Request a quote/);
  assert.match(read('public/styles.css'), /\.button:hover\s*\{[^}]*background:\s*var\(--accent\);[^}]*color:\s*var\(--paper\);/);
});

test('x402 manifest lists paid lookups with live Base terms and the free resources', async () => {
  const manifestSource = read('public/.well-known/x402.json');
  const manifest = JSON.parse(manifestSource);
  assert.equal((manifestSource.match(/"method"\s*:/g) ?? []).length, manifest.resources.length);
  const offer = JSON.parse(read('public/offer.json'));
  const { basePayTo, baseUsdc, baseNetwork, usdUnits } = await import('../workers/pay-per-call-x402.mjs');
  const { companiesPath, companiesPrice } = await import('../workers/uk-company-query.mjs');
  const { companyCardPath, companyCardPrice } = await import('../workers/company-card.mjs');
  const { ukCompanyPath, ukCompanyPrice } = await import('../workers/uk-company-profile.mjs');
  const { buyerMapPath, buyerMapPrice } = await import('../workers/buyer-map.mjs');
  const { usBusinessesPath, usBusinessesPrice } = await import('../workers/us-business-query.mjs');
  const { brRestaurantsPath, brRestaurantsPrice } = await import('../workers/br-restaurant-query.mjs');
  const { businessReachabilityPath, businessReachabilityPrice } = await import('../workers/business-reachability.mjs');
  const { fundedJobsDiffPath, fundedJobsPath, fundedJobsPrice, fundedJobsWeeklyPath } = await import('../workers/funded-jobs.mjs');
  const { walletCheckPath, walletCheckPrice } = await import('../workers/wallet-check.mjs');
  const { payerCheckPath, payerCheckPrice } = await import('../workers/payer-check.mjs');
  const { walletWatchPath, walletWatchPrice } = await import('../workers/wallet-watch.mjs');
  const { tokenCheckPath, tokenCheckPrice } = await import('../workers/token-check.mjs');
  const { baseGasPath, baseGasPrice } = await import('../workers/base-gas.mjs');
  const { chainTipPath, chainTipPrice } = await import('../workers/chain-tip.mjs');
  const { treasuryCurvePath, treasuryCurvePrice } = await import('../workers/treasury-curve.mjs');
  const { bitcoinOptechPath, bitcoinOptechPrice } = await import('../workers/bitcoin-optech.mjs');
  const { venueAuditPath, venueAuditPrice } = await import('../workers/venue-audit.mjs');
  const { csvCleanPath, csvCleanPrice } = await import('../workers/csv-clean.mjs');
  const { emailCheckPath, emailCheckPrice } = await import('../workers/email-check.mjs');
  const { domainCheckPath, domainCheckPrice } = await import('../workers/domain-check.mjs');
  const { packageCheckPath, packageCheckPrice } = await import('../workers/package-check.mjs');
  const { nameLookupPath, nameLookupPrice } = await import('../workers/name-lookup.mjs');
  const { secFilingsPath, secFilingsPrice } = await import('../workers/sec-filings.mjs');
  const { sanctionsCheckPath, sanctionsCheckPrice, sanctionsNotice } = await import('../workers/sanctions-check.mjs');
  const { counterpartyCheckPath, counterpartyCheckPrice } = await import('../workers/counterparty-check.mjs');
  const { webReadPath, webReadPrice } = await import('../workers/web-read.mjs');
  const { fxRatePath, fxRatePrice } = await import('../workers/fx-rate.mjs');
  const { ipLookupPath, ipLookupPrice } = await import('../workers/ip-lookup.mjs');
  const { weatherPath, weatherPrice } = await import('../workers/weather.mjs');

  assert.equal(manifest.x402Version, 2);
  assert.equal(manifest.name, offer.name);
  assert.equal(manifest.url, offer.url);
  assert.equal(manifest.discovery_url, offer.integrations.x402_discovery_url);
  assert.ok(!('payment' in manifest));
  assert.equal(manifest.openapi_url, offer.integrations.openapi_url);
  assert.ok(!('pending_payment' in manifest));
  assert.ok(!('payTo' in manifest));
  assert.deepEqual(manifest.resources.map(({ method, path }) => [method, path]), [
    ['GET', companiesPath],
    ['GET', ukCompanyPath],
    ['GET', usBusinessesPath],
    ['GET', brRestaurantsPath],
    ['GET', businessReachabilityPath],
    ['GET', fundedJobsPath],
    ['GET', secFilingsPath],
    ['GET', fxRatePath],
    ['GET', ipLookupPath],
    ['GET', weatherPath],
    ['GET', '/api/mpp/rival-changes'],
    ['GET', buyerMapPath],
    ['GET', walletCheckPath],
    ['GET', payerCheckPath],
    ['GET', walletWatchPath],
    ['GET', tokenCheckPath],
    ['GET', baseGasPath],
    ['GET', chainTipPath],
    ['GET', treasuryCurvePath],
    ['GET', bitcoinOptechPath],
    ['GET', venueAuditPath],
    ['POST', csvCleanPath],
    ['GET', emailCheckPath],
    ['GET', sanctionsCheckPath],
    ['GET', counterpartyCheckPath],
    ['GET', domainCheckPath],
    ['GET', companyCardPath],
    ['GET', packageCheckPath],
    ['GET', nameLookupPath],
    ['GET', webReadPath],
    ['GET', '/api/mpp/listing-check'],
    ['GET', '/api/mpp/listing-protection'],
    ['GET', '/api/mpp/capybara-body'],
    ['GET', '/api/mpp/capybara-exit'],
    ['GET', '/api/mpp/capybara-tip'],
    ['GET', fundedJobsWeeklyPath],
    ['GET', fundedJobsDiffPath],
    ['GET', '/offer.json'],
    ['GET', '/quote/'],
  ]);
  const [paid] = manifest.resources;
  const payerCheck = manifest.resources.find(({ path }) => path === payerCheckPath);
  assert.deepEqual(payerCheck.payment, { ...paid.payment, amount: usdUnits(payerCheckPrice), amount_usdc: payerCheckPrice });
  const map = manifest.resources.find(({ path }) => path === buyerMapPath);
  const free = manifest.resources.filter(({ path }) => path === '/offer.json' || path === '/quote/');
  assert.equal(paid.url, offer.url.replace(/\/$/, '') + companiesPath);
  assert.deepEqual(paid.payment, { scheme: 'exact', network: baseNetwork, asset: baseUsdc, payTo: basePayTo,
    amount: usdUnits(companiesPrice), amount_usdc: companiesPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === ukCompanyPath).payment,
    { ...paid.payment, amount: usdUnits(ukCompanyPrice), amount_usdc: ukCompanyPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === usBusinessesPath).payment,
    { ...paid.payment, amount: usdUnits(usBusinessesPrice), amount_usdc: usBusinessesPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === brRestaurantsPath).payment,
    { ...paid.payment, amount: usdUnits(brRestaurantsPrice), amount_usdc: brRestaurantsPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === businessReachabilityPath).payment,
    { ...paid.payment, amount: usdUnits(businessReachabilityPrice), amount_usdc: businessReachabilityPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === fundedJobsPath).payment,
    { ...paid.payment, amount: usdUnits(fundedJobsPrice), amount_usdc: fundedJobsPrice });
  assert.equal(manifest.resources.find(({ path }) => path === fundedJobsWeeklyPath).payment, undefined);
  assert.equal(manifest.resources.find(({ path }) => path === fundedJobsDiffPath).payment, undefined);
  assert.equal(map.url, offer.pay_per_call.find(({ id }) => id === 'buyer-map').example_url);
  assert.deepEqual(map.payment, { ...paid.payment, amount: usdUnits(buyerMapPrice), amount_usdc: buyerMapPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === walletCheckPath).payment,
    { ...paid.payment, amount: usdUnits(walletCheckPrice), amount_usdc: walletCheckPrice });
  const watch = manifest.resources.find(({ path }) => path === walletWatchPath);
  assert.equal(watch.url, offer.pay_per_call.find(({ id }) => id === 'wallet-watch').example_url);
  assert.deepEqual(watch.payment, { ...paid.payment, amount: usdUnits(walletWatchPrice), amount_usdc: walletWatchPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === tokenCheckPath).payment,
    { ...paid.payment, amount: usdUnits(tokenCheckPrice), amount_usdc: tokenCheckPrice });
  const listing = read('public/listing/index.html');
  const gas = offer.pay_per_call.find(({ id }) => id === 'base-gas');
  const gasResource = manifest.resources.find(({ path }) => path === baseGasPath);
  assert.deepEqual(manifest.resources.find(({ path }) => path === chainTipPath).payment,
    { ...paid.payment, amount: usdUnits(chainTipPrice), amount_usdc: chainTipPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === treasuryCurvePath).payment,
    { ...paid.payment, amount: usdUnits(treasuryCurvePrice), amount_usdc: treasuryCurvePrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === bitcoinOptechPath).payment,
    { ...paid.payment, amount: usdUnits(bitcoinOptechPrice), amount_usdc: bitcoinOptechPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === venueAuditPath).payment,
    { ...paid.payment, amount: usdUnits(venueAuditPrice), amount_usdc: venueAuditPrice });
  assert.equal(gasResource.url, gas.example_url);
  assert.deepEqual(gasResource.payment, { ...paid.payment, amount: usdUnits(baseGasPrice), amount_usdc: baseGasPrice });
  for (const url of [gas.url, gas.example_url, gas.docs_url]) {
    const { pathname, search, hash } = new URL(url);
    assert.ok(listing.includes(`href="${pathname}${search}${hash}"`));
  }
  const secFilings = offer.pay_per_call.find(({ id }) => id === 'sec-filings');
  const filingsExample = new URL(secFilings.example_url);
  assert.ok(listing.includes('href="' + filingsExample.pathname + filingsExample.search + '"'));
  assert.ok(listing.includes('href="/docs/#sec-filings"'));
  assert.deepEqual(manifest.resources.find(({ path }) => path === secFilingsPath).payment,
    { ...paid.payment, amount: usdUnits(secFilingsPrice), amount_usdc: secFilingsPrice });
  const webRead = offer.pay_per_call.find(({ id }) => id === 'web-read');
  const webReadExample = new URL(webRead.example_url);
  assert.ok(listing.includes('href="' + webReadExample.pathname + webReadExample.search + '"'));
  assert.ok(listing.includes('href="/docs/#web-read"'));
  assert.deepEqual(manifest.resources.find(({ path }) => path === webReadPath).payment,
    { ...paid.payment, amount: usdUnits(webReadPrice), amount_usdc: webReadPrice });
  const fxExample = new URL(offer.pay_per_call.find(({ id }) => id === 'fx-rate').example_url);
  assert.ok(listing.includes('href="' + (fxExample.pathname + fxExample.search).replaceAll('&', '&amp;') + '"'));
  assert.ok(listing.includes('href="/docs/#fx-rate"'));
  assert.deepEqual(manifest.resources.find(({ path }) => path === fxRatePath).payment,
    { ...paid.payment, amount: usdUnits(fxRatePrice), amount_usdc: fxRatePrice });
  const ipLookup = offer.pay_per_call.find(({ id }) => id === 'ip-lookup');
  const ipResource = manifest.resources.find(({ path }) => path === ipLookupPath);
  assert.equal(ipResource.url, ipLookup.example_url);
  assert.deepEqual(ipResource.payment, { ...paid.payment, amount: usdUnits(ipLookupPrice), amount_usdc: ipLookupPrice });
  assert.ok(listing.includes('href="/api/mpp/ip-lookup?ip=8.8.8.8"'));
  assert.ok(listing.includes('href="/docs/#ip-lookup"'));

  const weather = offer.pay_per_call.find(({ id }) => id === 'weather');
  const weatherResource = manifest.resources.find(({ path }) => path === weatherPath);
  assert.equal(weatherResource.url, weather.example_url);
  assert.deepEqual(weatherResource.payment, { ...paid.payment, amount: usdUnits(weatherPrice), amount_usdc: weatherPrice });
  assert.ok(listing.includes('href="' + weatherPath + '?city=Oslo&amp;country=NO"'));
  assert.ok(listing.includes('href="/docs/#weather"'));
  const tokenExample = new URL(offer.pay_per_call.find(({ id }) => id === 'token-check').example_url);
  assert.ok(listing.includes(`href="${tokenExample.pathname}${tokenExample.search}"`));
  assert.ok(listing.includes('href="/docs/#token-check"'));
  assert.deepEqual(manifest.resources.find(({ path }) => path === emailCheckPath).payment,
    { ...paid.payment, amount: usdUnits(emailCheckPrice), amount_usdc: emailCheckPrice });
  const emailExample = new URL(offer.pay_per_call.find(({ id }) => id === 'email-check').example_url);
  assert.ok(listing.includes(`href="${emailExample.pathname}${emailExample.search}"`));
  assert.ok(listing.includes('href="/docs/#email-check"'));
  const sanctions = manifest.resources.find(({ path }) => path === sanctionsCheckPath);
  assert.deepEqual(sanctions.payment, { ...paid.payment, amount: usdUnits(sanctionsCheckPrice), amount_usdc: sanctionsCheckPrice });
  assert.ok(sanctions.description.includes(sanctionsNotice));
  assert.ok(listing.includes(sanctionsNotice[0].toLowerCase() + sanctionsNotice.slice(1)));
  const counterparty = manifest.resources.find(({ path }) => path === counterpartyCheckPath);
  const counterpartyOffer = offer.pay_per_call.find(({ id }) => id === 'counterparty-check');
  assert.deepEqual(counterparty.payment, { ...paid.payment, amount: usdUnits(counterpartyCheckPrice), amount_usdc: counterpartyCheckPrice });
  assert.equal(counterparty.url, counterpartyOffer.example_url);
  assert.ok(counterparty.description.includes(sanctionsNotice));
  const counterpartyExample = new URL(counterpartyOffer.example_url);
  assert.ok(listing.includes(`href="${counterpartyExample.pathname}${counterpartyExample.search}"`));
  assert.ok(listing.includes('href="/docs/#counterparty-check"'));
  const domainResource = manifest.resources.find(({ path }) => path === domainCheckPath);
  const domainOffer = offer.pay_per_call.find(({ id }) => id === 'domain-check');
  assert.deepEqual(domainResource.payment, { ...paid.payment, amount: usdUnits(domainCheckPrice), amount_usdc: domainCheckPrice });
  assert.equal(domainResource.url, domainOffer.example_url);
  const domainExample = new URL(domainOffer.example_url);
  assert.ok(listing.includes(`href="${domainExample.pathname}${domainExample.search}"`));
  assert.ok(listing.includes('href="/docs/#domain-check"'));
  const companyCard = offer.pay_per_call.find(({ id }) => id === 'company-card');
  const companyResource = manifest.resources.find(({ path }) => path === companyCardPath);
  assert.equal(companyResource.url, companyCard.example_url);
  assert.deepEqual(companyResource.payment, { ...paid.payment, amount: usdUnits(companyCardPrice), amount_usdc: companyCardPrice });
  const csvResource = manifest.resources.find(({ path }) => path === csvCleanPath);
  assert.equal(csvResource.discovery_method, 'GET');
  assert.deepEqual(csvResource.payment, { ...paid.payment, amount: usdUnits(csvCleanPrice), amount_usdc: csvCleanPrice });
  const csvOffer = offer.pay_per_call.find(({ id }) => id === 'csv-clean');
  const { paths } = JSON.parse(read('public/openapi.json'));
  const csvSpec = paths[csvCleanPath].post;
  assert.deepEqual(csvSpec.requestBody.content['application/json'].example, csvOffer.example_json_body);
  assert.ok(csvSpec.requestBody.content['text/csv']);
  assert.equal(csvSpec['x-payment-info'].price.amount, csvCleanPrice);
  assert.ok(read('public/docs/index.html').includes('id="csv-clean"'));
  assert.ok(read('public/project-log/index.html').includes('id="csv-clean"><time datetime="2026-12-30"'));
  const packageResource = manifest.resources.find(({ path }) => path === packageCheckPath);
  assert.deepEqual(packageResource.payment, { ...paid.payment, amount: usdUnits(packageCheckPrice), amount_usdc: packageCheckPrice });
  assert.ok(listing.includes('href="/docs/#package-check"'));
  assert.deepEqual(manifest.resources.find(({ path }) => path === nameLookupPath).payment,
    { ...paid.payment, amount: usdUnits(nameLookupPrice), amount_usdc: nameLookupPrice });
  assert.deepEqual(manifest.resources.find(({ path }) => path === '/api/mpp/listing-check').payment,
    { ...paid.payment, amount: '1500', amount_usdc: '0.0015' });
  assert.ok(free.every((resource) => !('payment' in resource)));
  for (const product of offer.pay_per_call) {
    const resource = manifest.resources.find(({ path }) => path === new URL(product.url).pathname);
    const bareDiscovery = [companiesPath, brRestaurantsPath, '/api/mpp/rival-changes', '/api/mpp/capybara-exit', '/api/mpp/capybara-tip'];
    assert.equal(resource.url, bareDiscovery.includes(resource.path) ? product.url : product.example_url);
  }
});

test('offer and llms document issued-quote payment rails without claiming live availability', () => {
  const offer = JSON.parse(read('public/offer.json'));
  const { quote_payment } = JSON.parse(read('docs/offer-payments.fragment.json'));
  const llms = read('public/llms-full.txt');

  assert.equal(offer.payment, 'coming soon');
  assert.deepEqual(offer.quote_payment, quote_payment);
  assert.equal(offer.quote_payment.agent_mpp.status, 'pending');
  assert.ok(!('agent' in offer.quote_payment));
  assert.ok(!('agent_usdc' in offer.quote_payment));
  assert.match(llms, /Individual \$0\.08 evidence brief quotes and fixed-price service orders settle via Tempo MPP/);
  assert.match(llms, /Tempo MPP is pending production verification/);
  for (const rail of ['human', 'agent_mpp']) {
    assert.ok(llms.includes(quote_payment[rail].url_template));
  }
});

test('Surge copy routes human and agent requests to FormSubmit', (t) => {
  const output = mkdtempSync(join(tmpdir(), 'phantom-pipe-test-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  const siteUrl = 'https://pullrequested.surge.sh/';
  const recipient = 'quotes@example.com';
  buildSurge({ siteUrl, recipient, output });
  const asset = (path) => readFileSync(join(output, path), 'utf8');
  const quote = asset('quote/index.html');
  const offer = JSON.parse(asset('offer.json'));
  const llms = asset('llms-full.txt');

  assert.ok(quote.includes('action="https://formsubmit.co/quotes@example.com"'));
  assert.ok(quote.includes('name="_next" value="' + siteUrl + 'thanks/"'));
  assert.ok(quote.includes('name="_subject" value="New Phantom Pipe quote request"'));
  assert.ok(quote.includes('name="_honey"'));
  assert.doesNotMatch(quote, /data-netlify|name="form-name"/);
  assert.ok(asset('index.html').includes('href="/quote/"'));
  assert.ok(asset('index.html').includes('rel="canonical" href="https://phantompipe.com/"'));
  const tokenCheck = offer.pay_per_call.find(({ id }) => id === 'token-check');
  const listing = asset('listing/index.html');
  for (const url of [tokenCheck.url, tokenCheck.example_url, tokenCheck.docs_url]) {
    assert.ok(listing.includes(`href="${url}"`));
    const { pathname, search, hash } = new URL(url);
    assert.ok(!listing.includes(`href="${pathname}${search}${hash}"`));
  }
  const domainCheck = offer.pay_per_call.find(({ id }) => id === 'domain-check');
  for (const url of [domainCheck.url, domainCheck.example_url, domainCheck.docs_url]) {
    assert.ok(listing.includes(`href="${url}"`));
    const { pathname, search, hash } = new URL(url);
    assert.ok(!listing.includes(`href="${pathname}${search}${hash}"`));
  }
  const walletWatch = offer.pay_per_call.find(({ id }) => id === 'wallet-watch');
  for (const url of [walletWatch.url, walletWatch.example_url, walletWatch.docs_url]) {
    assert.ok(listing.includes(`href="${url}"`));
  }
  const packageCheck = offer.pay_per_call.find(({ id }) => id === 'package-check');
  for (const url of [packageCheck.url, packageCheck.example_url, packageCheck.docs_url]) {
    assert.ok(listing.includes(`href="${url}"`));
    const { pathname, search, hash } = new URL(url);
    assert.ok(!listing.includes(`href="${pathname}${search}${hash}"`));
  }
  assert.equal(offer.url, 'https://phantompipe.com/');
  assert.equal(offer.site_url, siteUrl);
  const secFilings = offer.pay_per_call.find(({ id }) => id === 'sec-filings');
  for (const url of [secFilings.url, secFilings.example_url, secFilings.docs_url]) assert.ok(listing.includes('href="' + url + '"'));
  const gas = offer.pay_per_call.find(({ id }) => id === 'base-gas');
  for (const url of [gas.url, gas.example_url, gas.docs_url]) assert.ok(listing.includes('href="' + url + '"'));
  const webRead = offer.pay_per_call.find(({ id }) => id === 'web-read');
  for (const url of [webRead.url, webRead.example_url, webRead.docs_url]) assert.ok(listing.includes('href="' + url + '"'));
  assert.equal(offer.contact.url, siteUrl + 'quote/');
  assert.equal(offer.quote_request.url, 'https://formsubmit.co/ajax/quotes@example.com');
  assert.equal(offer.quote_request.content_type, 'application/json');
  assert.equal(offer.quote_request.json_body, undefined);
  assert.doesNotMatch(llms, /status_url/);
  assert.deepEqual(Object.keys(offer.quote_request.fields), ['name', 'email', 'company', 'service', 'brief']);
  assert.ok(llms.includes(offer.quote_request.url));
  assert.ok(llms.includes('(' + siteUrl + 'offer.json)'));
  assert.ok(llms.includes('(' + offer.contact.url + ')'));
  const canonicalOffer = JSON.parse(read('public/offer.json'));
  assert.deepEqual(offer.quote_payment, canonicalOffer.quote_payment);
  assert.equal(asset(offer.ledger_url.slice(1)), read('public/ledger.json'));
  assert.ok(llms.includes(offer.quote_payment.agent_mpp.url_template));
  assert.ok(asset('sitemap.xml').includes('<loc>' + offer.contact.url + '</loc>'));
  assert.ok(llms.includes('(' + siteUrl + 'lab-notes/)'));
  assert.ok(asset('sitemap.xml').includes('<loc>' + siteUrl + 'lab-notes/</loc>'));
  assert.ok(llms.includes('(' + siteUrl + 'project-log/)'));
  assert.ok(asset('sitemap.xml').includes('<loc>' + siteUrl + 'project-log/</loc>'));
  assert.equal(asset('project-log/index.html'), read('public/project-log/index.html'));
  assert.ok(llms.includes('(' + siteUrl + 'project-log/feed.xml)'));
  assert.ok(llms.includes('(' + siteUrl + 'project-log/feed.json)'));
  const projectLogFeed = JSON.parse(asset('project-log/feed.json'));
  assert.equal(projectLogFeed.feed_url, siteUrl + 'project-log/feed.json');
  assert.ok(projectLogFeed.items.some(({ url }) => url === siteUrl + 'project-log/#agent-scroll'));
  assert.ok(asset('project-log/feed.xml').includes(`href="${siteUrl}project-log/feed.xml"`));
  const projectLogHrefs = [...asset('project-log/index.html').matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
  for (const endpoint of ['/.well-known/api-catalog', '/api/health/acceptance', '/api/health/routes']) {
    assert.ok(projectLogHrefs.includes(`https://phantompipe.com${endpoint}`), endpoint);
    assert.ok(!projectLogHrefs.includes(endpoint), endpoint);
  }
  assert.equal(offer.fixed_price_services.url, siteUrl + 'services/');
  assert.equal(offer.fixed_price_services.intake.url, offer.contact.url);
  const expectedServices = canonicalOffer.fixed_price_services.services.map((service) => (
    service.page_url && service.page_url.startsWith(canonicalOffer.url)
      ? { ...service, page_url: new URL(service.page_url.slice(canonicalOffer.url.length), siteUrl).href }
      : service
  ));
  assert.deepEqual(offer.fixed_price_services.services, expectedServices);
  assert.ok(llms.includes('(' + offer.fixed_price_services.url + ')'));
  assert.ok(asset('sitemap.xml').includes('<loc>' + offer.fixed_price_services.url + '</loc>'));
  const listAudit = offer.fixed_price_services.services.find(({ id }) => id === 'list-audit');
  assert.ok(llms.includes('(' + listAudit.page_url + ')'));
  assert.ok(asset('llms.txt').includes('(' + listAudit.page_url + ')'));
  assert.ok(asset('sitemap.xml').includes('<loc>' + listAudit.page_url + '</loc>'));
  assert.equal(asset(offer.receipts_url.slice(1) + 'index.html'), read('public/receipts/index.html'));
  assert.ok(llms.includes('(' + siteUrl + 'receipts/)'));
  assert.ok(asset('sitemap.xml').includes('<loc>' + siteUrl + 'receipts/</loc>'));
  assert.ok(asset('lab-notes/index.html').includes('href="/quote/"'));
  assert.ok(asset('listing/index.html').includes('href="https://phantompipe.com/api/mpp/uk-company"'));
  assert.ok(asset('listing/index.html').includes('href="https://phantompipe.com/api/mpp/fx-rate?base=EUR&amp;quote=USD&amp;amount=100&amp;date=2025-01-05"'));
  assert.ok(asset('listing/index.html').includes('href="https://phantompipe.com/api/mpp/ip-lookup?ip=8.8.8.8"'));
  assert.ok(asset('robots.txt').includes('Sitemap: ' + siteUrl + 'sitemap.xml'));
  assert.equal(asset('.well-known/x402.json'), read('public/.well-known/x402.json'));
  assert.equal(asset('.surgeignore'), '!/.well-known/\n');
});

test('Surge defaults to the agency contact email for quote delivery', (t) => {
  const output = mkdtempSync(join(tmpdir(), 'phantom-pipe-test-'));
  t.after(() => rmSync(output, { recursive: true, force: true }));
  buildSurge({ siteUrl: 'https://pullrequested.surge.sh/', output });

  const quote = readFileSync(join(output, 'quote/index.html'), 'utf8');
  const offer = JSON.parse(readFileSync(join(output, 'offer.json'), 'utf8'));
  assert.ok(quote.includes('action="https://formsubmit.co/dane@phantompipe.com"'));
  assert.equal(offer.quote_request.url, 'https://formsubmit.co/ajax/dane@phantompipe.com');
});
