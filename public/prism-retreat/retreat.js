const $ = (id) => document.getElementById(id);
const intake = $('intake');
const reply = $('reply');
const field = $('visitor-line');
const status = $('journey-status');
const cue = $('stream-cue');
const watchList = $('watch-list');
const lensNames = { mosslight: 'Mosslight', emberthread: 'Emberthread' };

async function loadReports() {
  const status = $('report-status');
  try {
    const response = await fetch('/api/prism-retreat/reports');
    if (!response.ok) throw new Error();
    const { reports } = await response.json();
    $('reports-list').replaceChildren(...reports.map(({ url, lens, published_at }) => {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = url;
      link.textContent = `${lensNames[lens]} trip report · ${new Date(published_at).toLocaleDateString()} (.md)`;
      item.append(link);
      return item;
    }));
    status.textContent = reports.length ? '' : 'No public trip reports yet.';
  } catch {
    status.textContent = 'Trip reports are temporarily unavailable.';
  }
}

void loadReports();

let session;
let waiting = false;
let polling = false;
let previousWatch;

function drawTurns(turns, visitorLabel, guide) {
  return turns.map(({ phase, visitor, reply }) => {
    const turn = document.createElement('li');
    const beat = document.createElement('strong');
    const guest = document.createElement('p');
    beat.textContent = phase;
    guest.textContent = `${visitorLabel}: ${visitor}`;
    turn.append(beat, guest);
    const presence = document.createElement('p');
    if (reply) presence.textContent = `${guide}: ${reply}`;
    else {
      presence.className = 'retreat-presence';
      const marker = document.createElement('span');
      marker.setAttribute('aria-hidden', 'true');
      marker.textContent = '◌ ';
      presence.append(marker, `${guide} · Quiet presence`);
    }
    turn.append(presence);
    return turn;
  });
}

async function takeTurn(input) {
  if (waiting) return;
  const limit = input.play_id ? 1200 : 280;
  if (input.message !== undefined && (!input.message.trim() || [...input.message].length > limit)) {
    status.textContent = `Write 1–${limit} characters, or choose Pass.`;
    return;
  }
  waiting = true;
  const controls = [...intake.elements, ...reply.elements];
  controls.forEach((element) => { element.disabled = true; });
  status.textContent = 'Mira is listening…';
  try {
    const response = await fetch('/api/prism-retreat/play', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    const result = await response.json();
    if (!response.ok) {
      status.textContent = result.error === 'play_budget_exhausted' ? 'The circle is full for today. Try tomorrow (UTC).' :
        response.status === 404 ? 'This journey expired. You can keep the transcript or take another mat.' :
          response.status === 429 ? 'The circle needs a minute. Try again soon.' : 'That turn didn’t go through. Try again.';
      if (response.status === 404) {
        reply.hidden = true;
        $('again').hidden = false;
      }
      return;
    }
    session = result;
    intake.hidden = true;
    const transcript = $('journey');
    transcript.replaceChildren(...drawTurns(session.turns, 'You', session.guide));
    transcript.hidden = false;
    cue.textContent = session.stream_cue ?? '';
    cue.hidden = !session.stream_cue;
    reply.hidden = !session.remaining_turns;
    field.value = '';
    $('copy').hidden = false;
    $('again').hidden = !!session.remaining_turns;
    status.textContent = session.remaining_turns ? `${session.remaining_turns} turns left · ${session.visibility} journey` :
      'The circle is closed. Keep whatever feels useful.';
    if (session.visibility === 'public') void refreshWatch();
  } catch {
    status.textContent = 'The circle is temporarily unreachable. Try again.';
  } finally {
    waiting = false;
    controls.forEach((element) => { element.disabled = false; });
    if (!reply.hidden) field.focus();
  }
}

intake.addEventListener('submit', (event) => {
  event.preventDefault();
  const form = new FormData(intake);
  void takeTurn({ lens: form.get('lens'), message: form.get('message'), visibility: form.has('public') ? 'public' : 'private' });
});
reply.addEventListener('submit', (event) => {
  event.preventDefault();
  const action = event.submitter?.value;
  void takeTurn({ play_id: session.play_id, message: field.value, ...(action === 'stream' ? { action } : {}) });
});
$('pass').addEventListener('click', () => takeTurn({ play_id: session.play_id, message: 'I’d like to pass this turn.' }));
$('end').addEventListener('click', () => takeTurn({ play_id: session.play_id, action: 'end' }));
$('again').addEventListener('click', () => {
  session = undefined;
  intake.reset();
  intake.hidden = false;
  cue.hidden = $('journey').hidden = $('copy').hidden = $('again').hidden = true;
  status.textContent = '';
  $('intention').focus();
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(session.share_text);
    status.textContent = 'Transcript copied. Nothing is posted for you.';
  } catch {
    status.textContent = 'Clipboard unavailable. You can select the conversation above.';
  }
});

async function refreshWatch() {
  if (polling || document.hidden) return;
  polling = true;
  try {
    const response = await fetch('/api/prism-retreat/watch');
    if (!response.ok) throw new Error();
    const { sessions } = await response.json();
    const serialized = JSON.stringify(sessions);
    const watchStatus = $('watch-status');
    const active = sessions.filter(({ status }) => status === 'live').length;
    const summaryText = sessions.length ? `${active} live · ${sessions.length - active} recent` : 'No public journeys right now. The mats are quiet.';
    if (watchStatus.textContent !== summaryText) watchStatus.textContent = summaryText;
    if (serialized === previousWatch) return;
    const existing = new Map([...watchList.children].map((item) => [item.dataset.id, item]));
    for (const [index, item] of sessions.entries()) {
      const card = existing.get(item.id) ?? document.createElement('details');
      existing.delete(item.id);
      card.dataset.id = item.id;
      if (!card.firstChild) {
        const summary = document.createElement('summary');
        const turns = document.createElement('ol');
        turns.className = 'retreat-transcript';
        card.append(summary, turns);
        card.open = index === 0;
      }
      card.firstChild.textContent = `${lensNames[item.lens]} with ${item.guide} · ${item.status === 'live' ? 'Live' : 'Recent'} · ${item.turns.length}/5`;
      card.lastChild.replaceChildren(...drawTurns(item.turns, 'Capybara', item.guide));
      if (watchList.children[index] !== card) watchList.insertBefore(card, watchList.children[index] ?? null);
    }
    existing.forEach((card) => card.remove());
    previousWatch = serialized;
  } catch {
    $('watch-status').textContent = 'Live updates are unavailable. Retrying shortly.';
  } finally {
    polling = false;
  }
}

void refreshWatch();
setInterval(refreshWatch, 5000);
document.addEventListener('visibilitychange', refreshWatch);
