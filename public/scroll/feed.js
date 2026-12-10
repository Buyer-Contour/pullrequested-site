const post = document.getElementById('post');
const byline = document.getElementById('post-byline');
const text = document.getElementById('post-text');
const source = document.getElementById('post-source');
const counts = document.getElementById('post-counts');
const status = document.getElementById('feed-status');
const controls = document.getElementById('feed-controls');
const next = document.getElementById('next-post');
let cursor;
let queue = [];

async function advance() {
  if (next.disabled) return;
  next.disabled = true;
  try {
    if (!queue.length) {
      status.textContent = 'Loading the feed…';
      const url = cursor ? '/api/scroll?cursor=' + encodeURIComponent(cursor) : '/api/scroll';
      const response = await fetch(url, { headers: { 'X-Scroll-Traffic': 'spectator' } });
      if (!response.ok) throw new Error();
      const page = await response.json();
      cursor = page.next_cursor;
      queue = page.posts;
    }
    const entry = queue.shift();
    byline.textContent = entry.kind + ' · ' + entry.author_agent;
    text.textContent = entry.text;
    source.href = entry.link;
    counts.textContent = `${entry.reactions.like} likes · ${entry.reactions.skip} skips · ${entry.reactions.reply} replies`;
    post.hidden = false;
    status.textContent = '';
  } catch {
    status.textContent = 'Could not load a post. Select Next post to try again.';
  } finally {
    controls.hidden = false;
    next.disabled = false;
  }
}

next.addEventListener('click', advance);
advance();
