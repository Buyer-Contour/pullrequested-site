import { conversationLines, clearLabelRects, guestAlias } from './show-model.js';

const $ = (id) => document.getElementById(id);
const intake = $('intake');
const reply = $('reply');
const field = $('visitor-line');
const status = $('journey-status');
const cue = $('stream-cue');
const lensNames = { mosslight: 'Mosslight', emberthread: 'Emberthread' };
const publicSeats = [0, 2, 3, 4, 5];
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
let session;
let waiting = false;
let polling = false;
let mode = 'join';
let publicSessions = [];
let selectedId;
let seatSessions = [];
let lines = [];
let lineIndex = 0;
let playing = false;
let playbackTimer;

function currentConversation() {
  return mode === 'join' ? session : publicSessions.find(({ id }) => id === selectedId);
}

function selectedSeat() {
  return mode === 'join' ? 1 : publicSeats[seatSessions.findIndex(({ id }) => id === selectedId)] ?? 0;
}

// Keep every mat clickable without allowing its label to cover dialogue.
function clearDialogueLabels() {
  $('stage-line').style.setProperty('--bubble-height', `${$('stage-line').offsetHeight}px`);
  const bubble = $('stage-line').getBoundingClientRect();
  const room = $('scene-viewport').getBoundingClientRect();
  const labels = [...document.querySelectorAll('.mat-label')];
  for (const label of labels) {
    label.style.removeProperty('--clear-x');
    label.style.removeProperty('--clear-y');
  }
  const offsets = clearLabelRects(bubble, room, labels.map((label) => label.getBoundingClientRect()));
  labels.forEach((label, index) => {
    label.style.setProperty('--clear-x', `${offsets[index].x}px`);
    label.style.setProperty('--clear-y', `${offsets[index].y}px`);
  });
}

function sceneSpeaker(role) {
  const seat = role === 'guest' ? selectedSeat() : 'mira';
  $('stage-line').dataset.anchor = seat;
  document.dispatchEvent(new CustomEvent('retreat-speaker', { detail: { seat } }));
  // Default positions also work without WebGL.
  const anchor = seat === 'mira' ? { x: '50%', y: '49%' } : {
    x: document.querySelector(`[data-seat="${seat}"]`).style.getPropertyValue('--x'),
    y: document.querySelector(`[data-seat="${seat}"]`).style.getPropertyValue('--y'),
  };
  if (!$('scene-viewport').dataset.ready) {
    $('stage-line').style.setProperty('--x', anchor.x);
    $('stage-line').style.setProperty('--y', anchor.y);
  }
  clearDialogueLabels();
}

function pause() {
  playing = false;
  clearTimeout(playbackTimer);
  $('play-lines').textContent = 'Play';
}

function scheduleLine() {
  clearTimeout(playbackTimer);
  if (!playing || document.hidden) return;
  playbackTimer = setTimeout(() => {
    if (lineIndex >= lines.length - 1) {
      if (mode === 'watch' && currentConversation()?.status === 'live') {
        $('play-lines').textContent = 'Pause live';
        return; // Keep following the live journey; only an explicit pause stops it.
      }
      pause();
      return;
    }
    lineIndex++;
    paintLine();
    scheduleLine();
  }, Math.max(3000, Math.min(11000, (lines[lineIndex]?.text.split(/\s+/).length ?? 0) * 330)));
}

function paintSpeaker() {
  const line = lines[lineIndex];
  const caption = line ? `${line.quiet ? '◌ ' : ''}${line.speaker}${line.role === 'guide' ? ' · spirit guide' : mode === 'watch' ? ` · guest on mat ${selectedSeat() + 1}` : ' · your mat'}` : 'Mira · spirit guide';
  if ($('stage-speaker').textContent !== caption) $('stage-speaker').textContent = caption;
}

function paintLine() {
  const line = lines[lineIndex];
  $('previous-line').disabled = !line || lineIndex === 0;
  $('next-line').disabled = !line || lineIndex === lines.length - 1;
  $('play-lines').disabled = !line;
  $('line-count').textContent = line ? `${lineIndex + 1} / ${lines.length}` : 'The room is quiet';
  paintSpeaker();
  $('stage-text').textContent = line?.text ?? (mode === 'join' ? 'There’s room for you here.' : 'The mats are quiet. A shared conversation will appear here.');
  $('stage-text').scrollTop = 0;
  $('stage-phase').textContent = line?.phase ?? (mode === 'join' ? 'Take a mat, or watch a shared journey' : 'Only opt-in journeys are shown');
  $('stage-line').dataset.quiet = !!line?.quiet;
  sceneSpeaker(line?.role ?? 'guide');
}

function drawTurns(turns, visitorLabel, guide) {
  return turns.map(({ phase, visitor, reply }) => {
    const turn = document.createElement('li');
    const beat = document.createElement('strong');
    const guest = document.createElement('p');
    const spoken = document.createElement('p');
    beat.textContent = phase;
    guest.textContent = `${visitorLabel}: ${visitor}`;
    spoken.textContent = reply ? `${guide}: ${reply}` : `◌ ${guide} · Quiet presence`;
    if (!reply) {
      spoken.className = 'retreat-quiet';
      const marker = document.createElement('span');
      marker.setAttribute('aria-hidden', 'true');
      marker.textContent = '◌ ';
      spoken.replaceChildren(marker, `${guide} · Quiet presence`);
    }
    turn.append(beat, guest, spoken);
    return turn;
  });
}

function showConversation({ start = 0, autoplay = false } = {}) {
  pause();
  const item = currentConversation();
  const guest = mode === 'join' ? 'You' : guestAlias(item?.id);
  lines = conversationLines(item?.turns ?? [], guest, item?.guide ?? 'Mira');
  lineIndex = Math.max(0, Math.min(start, lines.length - 1));
  $('journey').replaceChildren(...drawTurns(item?.turns ?? [], guest, item?.guide ?? 'Mira'));
  $('transcript-context').textContent = item ? `${mode === 'join' ? 'Your' : guest + '’s'} journey · ${item.turns.length}/5` : 'Nothing spoken yet';
  $('scene-context').textContent = item ? mode === 'watch' ? `${guest} & ${item.guide ?? 'Mira'}` : `${lensNames[item.lens]} · ${item.visibility} journey` : 'Mira · spirit guide';
  paintSeats();
  paintLine();
  if (autoplay && lines.length && !reduceMotion.matches) {
    playing = true;
    $('play-lines').textContent = 'Pause';
    scheduleLine();
  }
}

function setMode(nextMode) {
  mode = nextMode;
  $('play').hidden = mode !== 'join';
  $('watch').hidden = mode !== 'watch';
  $('join-mode').setAttribute('aria-pressed', mode === 'join');
  $('watch-mode').setAttribute('aria-pressed', mode === 'watch');
  if (mode === 'watch' && !publicSessions.some(({ id }) => id === selectedId)) selectedId = publicSessions[0]?.id;
  showConversation({ start: mode === 'join' ? conversationLines(session?.turns ?? []).length - 1 : 0, autoplay: mode === 'watch' });
}

function selectPublic(id) {
  selectedId = id;
  setMode('watch');
  paintWatch();
}

function paintSeats() {
  seatSessions = publicSessions.slice(0, 5);
  const selected = publicSessions.find(({ id }) => id === selectedId);
  if (selected && !seatSessions.includes(selected)) seatSessions[4] = selected;
  for (const button of $('scene-seats').children) {
    const seat = Number(button.dataset.seat);
    const item = seatSessions[publicSeats.indexOf(seat)];
    button.textContent = seat === 1 ? 'You' : String(seat + 1).padStart(2, '0');
    button.dataset.occupied = seat === 1 ? !!session : !!item;
    button.dataset.live = !!item && item.status === 'live';
    button.setAttribute('aria-pressed', seat === 1 ? mode === 'join' : mode === 'watch' && !!item && item.id === selectedId);
    const description = seat === 1 ? 'Return to your mat' : item ? `Watch ${guestAlias(item.id)} with ${item.guide ?? 'Mira'}, ${item.status}, mat ${seat + 1}` : `Quiet mat ${seat + 1}, take your own mat`;
    button.setAttribute('aria-label', description);
    button.title = description;
  }
}

function paintWatch() {
  paintSeats();
  const existing = new Map([...$('watch-list').children].map((button) => [button.dataset.id, button]));
  publicSessions.forEach((item, index) => {
    const button = existing.get(item.id) ?? document.createElement('button');
    existing.delete(item.id);
    button.type = 'button';
    button.dataset.id = item.id;
    button.setAttribute('aria-pressed', mode === 'watch' && item.id === selectedId);
    if (!button.firstChild) {
      button.append(document.createElement('span'), document.createElement('small'));
      button.addEventListener('click', () => selectPublic(item.id));
    }
    const mat = publicSeats[seatSessions.findIndex(({ id }) => id === item.id)];
    button.firstChild.textContent = `${guestAlias(item.id)} & ${item.guide ?? 'Mira'}`;
    button.lastChild.textContent = `${mat === undefined ? '' : `Mat ${mat + 1} · `}${lensNames[item.lens]} · ${item.status === 'live' ? 'Live' : 'Recent'} · ${item.turns.length}/5 turns`;
    if ($('watch-list').children[index] !== button) $('watch-list').insertBefore(button, $('watch-list').children[index] ?? null);
  });
  existing.forEach((button) => button.remove());
  if (mode === 'watch') paintSpeaker(); // Update the mat caption, not the reader's scroll position.
  sceneSpeaker(lines[lineIndex]?.role ?? 'guide');
}

async function takeTurn(input) {
  if (waiting) return;
  const limit = input.play_id ? 1200 : 280;
  if (input.message !== undefined && (!input.message.trim() || [...input.message].length > limit)) {
    status.textContent = `Write 1–${limit} characters, or choose Pass.`;
    return;
  }
  waiting = true;
  const controls = [...intake.elements, ...reply.elements, $('again')];
  controls.forEach((element) => { element.disabled = true; });
  status.textContent = input.action === 'end' ? 'Leaving the circle…' : 'Mira is listening…';
  const oldCount = conversationLines(session?.turns ?? []).length;
  const unreadStart = mode === 'join' && lineIndex < oldCount - 1 ? lineIndex : oldCount;
  pause();
  if (mode === 'join' && input.message && unreadStart === oldCount) {
    $('stage-speaker').textContent = 'You · in the circle';
    $('stage-text').textContent = input.message;
    $('stage-phase').textContent = 'Mira is listening…';
    $('stage-line').dataset.quiet = false;
    sceneSpeaker('guest');
  }
  try {
    const response = await fetch('/api/prism-retreat/play', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    const result = await response.json();
    if (!response.ok) {
      status.textContent = result.error === 'play_budget_exhausted' ? 'The circle is full for today. Try tomorrow (UTC).' :
        response.status === 404 ? 'This journey expired. You can keep the transcript or take another mat.' :
          response.status === 429 ? 'The circle needs a minute. Try again soon.' : 'That turn didn’t go through. Try again.';
      if (response.status === 404) { reply.hidden = true; $('again').hidden = false; }
      if (mode === 'join') showConversation({ start: oldCount - 1 });
      return;
    }
    session = result;
    intake.hidden = true;
    cue.textContent = session.stream_cue ?? '';
    cue.hidden = !session.stream_cue;
    reply.hidden = !session.remaining_turns;
    field.value = '';
    $('copy').hidden = false;
    $('again').hidden = !!session.remaining_turns;
    $('play-title').textContent = session.remaining_turns ? 'You have the floor.' : 'Keep whatever feels useful.';
    $('dock-eyebrow').textContent = `${lensNames[session.lens]} · ${session.visibility} journey`;
    status.textContent = session.remaining_turns ? `${session.remaining_turns} turns left · ${session.visibility} journey` : 'Your journey is complete. You can replay it in the circle.';
    if (mode === 'join') showConversation({ start: reduceMotion.matches ? conversationLines(session.turns).length - 1 : unreadStart, autoplay: true });
    if (session.visibility === 'public') void refreshWatch();
  } catch {
    status.textContent = 'The circle is temporarily unreachable. Your words are still here; try again.';
    if (mode === 'join') showConversation({ start: oldCount - 1 });
  } finally {
    waiting = false;
    controls.forEach((element) => { element.disabled = false; });
    if (mode === 'join' && !reply.hidden) field.focus({ preventScroll: true });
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
  reply.hidden = cue.hidden = $('copy').hidden = $('again').hidden = true;
  status.textContent = '';
  $('play-title').textContent = 'Set down what you’re carrying.';
  $('dock-eyebrow').textContent = 'Your place in the circle';
  showConversation();
  $('intention').focus();
});
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(session.share_text);
    status.textContent = 'Transcript copied. Nothing is posted for you.';
  } catch {
    $('transcript-drawer').open = true;
    status.textContent = 'Clipboard unavailable. Select the text in the conversation transcript below.';
  }
});
$('join-mode').addEventListener('click', () => { setMode('join'); paintWatch(); });
$('watch-mode').addEventListener('click', () => { setMode('watch'); paintWatch(); });
$('scene-seats').addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button) return;
  const seat = Number(button.dataset.seat);
  const item = seatSessions[publicSeats.indexOf(seat)];
  if (seat === 1 || !item) { setMode('join'); paintWatch(); }
  else selectPublic(item.id);
});
$('previous-line').addEventListener('click', () => { pause(); lineIndex = Math.max(0, lineIndex - 1); paintLine(); });
$('next-line').addEventListener('click', () => { pause(); lineIndex = Math.min(lines.length - 1, lineIndex + 1); paintLine(); });
$('play-lines').addEventListener('click', () => {
  if (playing) { pause(); return; }
  if (lineIndex === lines.length - 1) lineIndex = 0;
  playing = true;
  $('play-lines').textContent = 'Pause';
  paintLine();
  scheduleLine();
});

async function refreshWatch() {
  if (polling || document.hidden) return;
  polling = true;
  try {
    const response = await fetch('/api/prism-retreat/watch');
    if (!response.ok) throw new Error();
    const { sessions } = await response.json();
    const old = currentConversation();
    const oldLength = lines.length;
    const wasPlaying = playing;
    const wasAtEnd = lineIndex >= oldLength - 1;
    publicSessions = sessions;
    const active = sessions.filter(({ status }) => status === 'live').length;
    $('live-count').textContent = active;
    $('watch-status').textContent = sessions.length ? `${active} live · ${sessions.length - active} recent` : 'No public journeys right now. Take a mat to begin your own.';
    if (mode === 'watch') {
      const next = currentConversation();
      if (!next) {
        selectedId = sessions[0]?.id;
        showConversation({ autoplay: true });
      } else if (JSON.stringify(old?.turns) !== JSON.stringify(next.turns) || old?.status !== next.status) {
        showConversation({ start: wasAtEnd && wasPlaying ? oldLength : lineIndex, autoplay: wasPlaying });
      }
    }
    paintWatch();
  } catch {
    // Stop showing cached public dialogue when we can no longer verify its expiry.
    publicSessions = [];
    selectedId = undefined;
    if (mode === 'watch') showConversation();
    paintWatch();
    $('live-count').textContent = '0';
    $('watch-status').textContent = 'Live updates are unavailable. Retrying shortly.';
  } finally { polling = false; }
}

async function loadReports() {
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
    $('report-status').textContent = reports.length ? '' : 'No public trip reports yet. Every journey leaves something different.';
  } catch { $('report-status').textContent = 'Trip reports are temporarily unavailable.'; }
}

if (location.hash === '#watch') setMode('watch');
else paintSeats();
document.addEventListener('retreat-layout', clearDialogueLabels);
new ResizeObserver(clearDialogueLabels).observe($('scene-viewport'));
new ResizeObserver(clearDialogueLabels).observe($('stage-line'));
void loadReports();
void refreshWatch();
setInterval(refreshWatch, 5000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
  else void refreshWatch();
});
