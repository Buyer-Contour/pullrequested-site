export const projectLogPath = '/project-log/';
export const projectLogAsset = projectLogPath + 'index.html';
export const projectLogFeedTypes = new Map([
  [projectLogPath + 'feed.xml', 'application/rss+xml'],
  [projectLogPath + 'feed.json', 'application/feed+json'],
]);

const canonical = 'https://phantompipe.com';
const title = 'Phantom Pipe Project Log';
const description = 'Launches, experiments, and field research from Phantom Pipe.';
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const xml = (text) => text.replace(/[&<>"']/g, (char) =>
  '&' + Object.keys(entities).find((name) => entities[name] === char) + ';');
const plainText = (markup) => markup.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot|apos|#39);/g,
  (_, entity) => entities[entity] ?? "'").trim();

export function renderProjectLogFeed(html, path, origin = canonical) {
  const home = new URL(projectLogPath, origin).href;
  const feedUrl = new URL(path, origin).href;
  const items = [...html.matchAll(/<li\s+id="([a-z0-9-]+)">\s*<time\s+datetime="(\d{4}-\d{2}-\d{2})">[^<]*<\/time>\s*<div>\s*<h3>([\s\S]*?)<\/h3>\s*(<p>[\s\S]*?)<\/div>\s*<\/li>/g)]
    .map(([, id, date, heading, content]) => ({
      id: canonical + projectLogPath + '#' + id,
      url: home + '#' + id,
      title: plainText(heading),
      content_html: content.trim().replace(/href="(\/(?!\/)[^"]*)"/g, (_, link) => `href="${new URL(link, origin).href}"`),
      date_published: date + 'T00:00:00Z',
    }))
    .sort((a, b) => b.date_published.localeCompare(a.date_published));

  if (path.endsWith('.json')) {
    return JSON.stringify({ version: 'https://jsonfeed.org/version/1.1', title, home_page_url: home, feed_url: feedUrl, description, items }, null, 2) + '\n';
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>',
    `<title>${xml(title)}</title><link>${xml(home)}</link><description>${xml(description)}</description>`,
    `<atom:link rel="self" type="application/rss+xml" href="${xml(feedUrl)}"/>`,
    ...items.map((item) => `<item><guid>${xml(item.id)}</guid><link>${xml(item.url)}</link><title>${xml(item.title)}</title><description>${xml(item.content_html)}</description><pubDate>${new Date(item.date_published).toUTCString()}</pubDate></item>`),
    '</channel></rss>',
    '',
  ].join('\n');
}
