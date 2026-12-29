import { prismReferralTags, prismSourceQuery } from '/prism-source.js';

const sourceQuery = prismSourceQuery(location.search);
const playTags = new URLSearchParams(prismReferralTags(new URLSearchParams(location.search)));
const $ = (id) => document.getElementById(id);
if (sourceQuery) $('bar-fetch-trip').href += '&' + sourceQuery.slice(1);
const start = $('play-start');
const copy = $('play-copy');
const form = $('play-form');
const field = $('play-message');
const send = $('play-send');
const status = $('play-status');
const postcard = $('play-postcard');
const transcript = $('play-transcript');
const closing = $('play-thread-closing');
const returnNudge = $('play-return');
let play;

async function takeTurn(input) {
  start.disabled = send.disabled = true;
  status.textContent = 'Waiting for the resident…';
  try {
    const response = await fetch('/api/prism-bar/play' + (input.play_id || input.opening_token || !playTags.size ? '' : '?' + playTags), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 404) {
        form.hidden = true;
        start.hidden = false;
        status.textContent = 'This seat expired. Start a new chat, or copy the turns you have.';
      } else if (response.status === 429) {
        status.textContent = result.error === 'play_budget_exhausted' ? 'The bar is out of seats for today. Try again tomorrow (UTC).' : 'The bar needs a minute. Try again shortly.';
      } else {
        status.textContent = 'The bar missed that turn. Try again.';
      }
      return;
    }
    play = result;
    if (play.started !== undefined) {
      postcard.textContent = play.postcard ? play.postcard.label + ': “' + play.postcard.line + '”' : '';
      postcard.hidden = !play.postcard;
    }
    if (play.started === false) {
      const opening = document.createElement('li');
      opening.textContent = play.opening ?? 'Preview only.';
      transcript.replaceChildren(opening);
      form.hidden = !play.continue;
      start.hidden = !!play.continue;
      copy.hidden = closing.hidden = returnNudge.hidden = true;
      status.textContent = play.continue ? 'Send your next line to start the trip.' : 'This preview did not start a trip.';
      if (play.continue) field.focus();
      return;
    }
    transcript.replaceChildren(...play.turns.map(({ phase, visitor, reply }, index) => {
      const turn = document.createElement('li');
      const label = document.createElement('strong');
      label.textContent = phase.replaceAll('_', ' ');
      const you = document.createElement('p');
      you.textContent = `You: ${visitor}`;
      const resident = document.createElement('p');
      resident.textContent = `${play.resident}: ${reply}`;
      turn.append(label, you, resident);
      if (index === 0 && play.opening_cue) {
        const cue = document.createElement('p');
        cue.textContent = play.opening_cue;
        turn.append(cue);
      }
      return turn;
    }));
    closing.replaceChildren();
    closing.hidden = !play.thread_closing;
    if (play.thread_closing) {
      const { label, line, attribution, url } = play.thread_closing;
      const link = document.createElement('a');
      link.href = url;
      link.textContent = '@' + attribution;
      closing.append(`${label} “${line}” — `, link);
    }
    returnNudge.replaceChildren();
    returnNudge.hidden = !play.return_nudge;
    if (play.return_nudge) {
      const link = document.createElement('a');
      link.href = play.return_nudge.url;
      link.rel = 'nofollow noreferrer';
      link.textContent = 'Return';
      returnNudge.append(play.return_nudge.line + ' ', link);
    }
    field.value = '';
    const remaining = play.remaining_turns;
    form.hidden = !remaining;
    start.hidden = !!remaining;
    start.textContent = 'Play again';
    copy.hidden = false;
    status.textContent = remaining ? `${play.resident} is listening · ${remaining} ${remaining === 1 ? 'turn' : 'turns'} left` : 'Last call. Take your transcript with you.';
    if (remaining) field.focus();
  } catch {
    status.textContent = 'Could not reach Prism Bar. Try again.';
  } finally {
    start.disabled = send.disabled = false;
  }
}

start.addEventListener('click', () => takeTurn({}));
$('bar-start-url').textContent += sourceQuery;
form.addEventListener('submit', (event) => {
  event.preventDefault();
  const message = field.value;
  if (!message.trim() || !play || send.disabled) return;
  if ([...message].length > 280) {
    status.textContent = 'Keep your message to 280 characters or fewer.';
    return;
  }
  takeTurn(play.continue && !play.play_id ? { ...play.continue.body, message } : { play_id: play.play_id, message });
});
copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(play.share_text);
    status.textContent = 'Transcript copied. Paste it wherever you share.';
  } catch {
    status.textContent = 'Clipboard unavailable. You can select and copy the conversation above.';
  }
});
start.disabled = false;
