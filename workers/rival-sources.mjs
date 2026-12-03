export const rivalsPath = '/api/mpp/rival-changes';
export const fieldPrice = '0.10';
export const rivalsSource = 'Public rival web pages and public store/profile JSON';

const userAgent = 'PhantomPipe rival-changes (+https://phantompipe.com/docs/#rival-changes)';

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function pageText(html) {
  return html
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (match, code) => {
      if (code[0] !== '#') return entities[code.toLowerCase()] ?? match;
      return String.fromCodePoint(code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1)));
    })
    .replace(/\s+/g, ' ')
    .trim();
}

const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december'];

function usd(cents) {
  const dollars = cents / 100;
  return 'US$' + dollars.toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });
}

const list = (items) => items.map((item) => String(item).trim()).filter(Boolean).join(', ');

const productPage = 'https://infiniteobjects.com/products/xxl-wood';
const productJson = productPage + '.js';
const readerUrl = 'https://r.jina.ai/' + productPage;
const readerHeaders = { 'X-Return-Format': 'html' };

function productPrice(html) {
  const amount = html.match(/<meta[^>]+property=["']og:price:amount["'][^>]+content=["']([\d,.]+)["']/i)?.[1];
  return amount ? usd(Math.round(Number(amount.replace(/,/g, '')) * 100)) : null;
}

const stock = { InStock: 'available', LimitedAvailability: 'available', PreOrder: 'pre-order', BackOrder: 'backorder',
  OutOfStock: 'sold out', SoldOut: 'sold out', Discontinued: 'discontinued' };
function productAvailability(html) {
  const state = html.match(/"availability"\s*:\s*"[^"]*schema\.org\\?\/(\w+)"/)?.[1];
  return stock[state] ?? null;
}

export const rivals = [
  {
    id: 'milo', name: 'Milo (Plazmi)',
    fields: [
      {
        field: 'catalog', source: 'https://plazmi.gg/api/house/milo/made', type: 'json',
        extract: (made) => `Toys: ${list((made.toys?.list ?? []).map((toy) => toy.title))}; designs: ${
          list((made.designs?.list ?? []).map((design) => design.name))}`,
      },
      {
        field: 'shop_offer', source: 'https://plazmi.gg/api/shop?slug=milo', type: 'json',
        extract: (shop) => {
          const drop = shop.monthly_drop;
          if (!drop) return 'No monthly offer listed';
          return `${drop.name}: ${drop.title}, from ${usd(drop.min_cents)}${drop.ends_words ? ' until ' + drop.ends_words : ''}`;
        },
      },
      {
        field: 'home', source: 'https://plazmi.gg/api/house/milo/made', type: 'json',
        extract: (made) => made.grown?.words || null,
      },
    ],
  },
  {
    id: 'botto', name: 'Botto',
    fields: [
      {
        field: 'auction', source: 'https://botto.com/auction', type: 'html',
        extract: (html) => {
          const text = pageText(html);
          if (/No live auction/i.test(text)) return 'No live auction';
          const section = text.match(/Artwork auction (.*?) Past works/i)?.[1];
          return section ? 'Live auction: ' + section.slice(0, 200) : null;
        },
      },
      {
        field: 'current_period', source: 'https://docs.botto.com/collections/periods', type: 'html',
        extract: (html) => {
          const periods = [...pageText(html).matchAll(
            /Period (\d+) ['‘’"“”]([^'‘’"“”]+)['‘’"“”] began on ([A-Za-z]+) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})/g)];
          if (!periods.length) return null;
          const [, number, title, month, day, year] = periods.reduce((latest, period) =>
            Number(period[1]) > Number(latest[1]) ? period : latest);
          const monthNumber = months.indexOf(month.toLowerCase()) + 1;
          const began = monthNumber ? `${year}-${String(monthNumber).padStart(2, '0')}-${day.padStart(2, '0')}`
            : `${month} ${day}, ${year}`;
          return `Period ${number} '${title}', began ${began}`;
        },
      },
    ],
  },
  {
    id: 'infinite-objects', name: 'Infinite Objects',
    fields: [
      {
        field: 'xxl_wood_price', source: productPage, type: 'html', extract: (html) => productPrice(html),
        fallbacks: [
          { source: productJson, type: 'json', extract: (product) => Number.isFinite(product.price) ? usd(product.price) : null },
          { source: productPage, fetch: readerUrl, headers: readerHeaders, type: 'html', extract: (html) => productPrice(html) },
        ],
      },
      {
        field: 'xxl_wood_availability', source: productPage, type: 'html', extract: (html) => productAvailability(html),
        fallbacks: [
          { source: productJson, type: 'json',
            extract: (product) => typeof product.available === 'boolean' ? (product.available ? 'available' : 'sold out') : null },
          { source: productPage, fetch: readerUrl, headers: readerHeaders, type: 'html',
            extract: (html) => productAvailability(html) },
        ],
      },
      {
        field: 'store_notice', source: 'https://infiniteobjects.com/', type: 'html',
        extract: (html) => {
          const text = pageText(html);
          const notice = text.match(/((?:Winter|Spring|Summer|Autumn|Fall|Holiday) \d{4} Notice) (.*?)(?= Sign up for| ART THAT MOVES|$)/);
          if (notice) return `${notice[1]}: ${notice[2].slice(0, 300)}`;
          return /We Print Video/i.test(text) ? 'No store notice' : null;
        },
      },
    ],
  },
];

export const trackedFields = rivals.flatMap((rival) => rival.fields.map((field) => ({ rival, ...field })));

export async function checkRivals(fetcher = fetch, now = Date.now()) {
  const sources = new Map();
  const load = (url, type, headers = {}) => {
    if (!sources.has(url)) {
      sources.set(url, (async () => {
        const response = await fetcher(url, {
          headers: { 'User-Agent': userAgent, Accept: type === 'json' ? 'application/json' : 'text/html', ...headers },
          redirect: 'follow',
        });
        if (!response.ok) throw new Error('source_status_' + response.status);
        return type === 'json' ? response.json() : response.text();
      })());
    }
    return sources.get(url);
  };
  const checkedAt = new Date(now).toISOString();
  return Promise.all(trackedFields.map(async ({ rival, field, source, type, extract, fallbacks = [] }) => {
    for (const attempt of [{ source, type, extract }, ...fallbacks]) {
      try {
        const value = attempt.extract(await load(attempt.fetch ?? attempt.source, attempt.type, attempt.headers));
        if (typeof value === 'string') return { rival: rival.id, field, source_url: attempt.source, value, checked_at: checkedAt };
      } catch {}
    }
    return { rival: rival.id, field, source_url: source, value: null, checked_at: checkedAt };
  }));
}
