import { conversationLines, clearLabelRects, guestAlias, guestBeliefQuotes, lineDuration } from './show-model.js';
import { prismSourceQuery } from '/prism-source.js';

const $ = (id) => document.getElementById(id);
$('retreat-start-url').href += prismSourceQuery(location.search);
$('retreat-fetch-trip').href += prismSourceQuery(location.search);
const lensNames = { mosslight: 'Mosslight', emberthread: 'Emberthread', vinecall: 'Vinecall', prismwake: 'Prismwake', stillwater: 'Stillwater' };
const phaseNames = { preparation: 'Arrive', onset: 'Notice', peak: 'Deepen', return: 'Return', integration: 'Carry forward' };
let publicSessions = [];
let followedJourney;
let selectedId;
let seatSessions = Array(6).fill(undefined);
let lines = [];
let lineIndex = 0;
let playing = false;
let awaitingNext = false;
let playbackTimer;
let pollTimer;
let polling = false;
let starting = false;
let cooldownUntil = 0;
let cooldownTimer;
let updatesUnavailable = false;
let invitationError = '';
let focused = false;
let observing = true;

const nameOf = (item) => item?.alias || guestAlias(item?.id);
const isRunning = (item) => item?.status === 'queued' || item?.status === 'live';
function availableSessions() {
  return followedJourney ? [followedJourney, ...publicSessions.filter(({ id }) => id !== followedJourney.id)] : publicSessions;
}
function currentConversation() {
  return availableSessions().find(({ id }) => id === selectedId);
}
function selectedSeat() {
  return Math.max(0, seatSessions.findIndex((item) => item?.id === selectedId));
}

function clearDialogueLabels() {
  const scene = $('scene-visual').getBoundingClientRect();
  const hint = $('scene-hint').getBoundingClientRect();
  // The closing cue shortens the canvas. Keep mat labels above its bottom hint.
  const room = { left: scene.left, top: scene.top, width: scene.width,
    height: hint.height ? Math.max(0, Math.min(scene.height, hint.top - scene.top - 8)) : scene.height };
  const labels = [...$('scene-seats').children].filter((label) => !label.hidden);
  for (const label of labels) {
    label.style.removeProperty('--clear-x');
    label.style.removeProperty('--clear-y');
  }
  const offsets = clearLabelRects($('mira-marker').getBoundingClientRect(), room, labels.map((label) => label.getBoundingClientRect()));
  labels.forEach((label, index) => {
    label.style.setProperty('--clear-x', `${offsets[index].x}px`);
    label.style.setProperty('--clear-y', `${offsets[index].y}px`);
  });
}

function transcriptSelection() {
  const selection = globalThis.getSelection?.();
  return selection && !selection.isCollapsed && ($('journey').contains(selection.anchorNode) || $('journey').contains(selection.focusNode)) ? selection : undefined;
}

function followLatest() {
  // An explicit return to the tail also ends the selection that held reading.
  transcriptSelection()?.removeAllRanges();
  $('feed-scroll').scrollTop = $('feed-scroll').scrollHeight;
  $('follow-live').hidden = true;
}

function paintFocus() {
  const item = currentConversation();
  const seat = focused && item ? String(selectedSeat()) : '';
  const changed = $('scene-viewport').dataset.focusSeat !== seat;
  $('scene-viewport').dataset.focusSeat = seat;
  $('circle-view').hidden = !seat;
  $('retreat-scene').setAttribute('aria-label', seat ? `${nameOf(item)}, the agent on mat ${Number(seat) + 1}, with ${item.guide ?? 'Mira'}, the spirit light. The other guests are out of view.` : 'Six capybaras on mats around Mira, the spirit light. Choose an occupied mat to observe that pair.');
  $('scene-hint').textContent = seat ? `Just ${nameOf(item)} and ${item.guide ?? 'Mira'}. You’re here to listen.` : 'Choose a mat to move closer to that guest and Mira.';
  for (const [index, button] of [...$('scene-seats').children].entries()) {
    button.hidden = !!seat && String(index) !== seat;
  }
  if (changed) document.dispatchEvent(new CustomEvent('retreat-focus', { detail: { seat: seat === '' ? null : Number(seat) } }));
}

function sceneSpeaker(role) {
  const seat = role === 'guest' ? selectedSeat() : 'mira';
  const changed = $('stage-line').dataset.anchor !== String(seat);
  $('stage-line').dataset.anchor = String(seat);
  for (const marker of [...$('scene-seats').children, $('mira-marker')]) {
    marker.dataset.speaking = String(marker.dataset.seat === String(seat) && lines.length > 0);
  }
  if (changed) document.dispatchEvent(new CustomEvent('retreat-speaker', { detail: { seat } }));
  clearDialogueLabels();
}

function pause() {
  playing = false;
  awaitingNext = false;
  clearTimeout(playbackTimer);
  paintControls();
}

function scheduleLine() {
  clearTimeout(playbackTimer);
  if (!playing || document.hidden) return;
  if (!lines.length) { awaitingNext = true; return; }
  playbackTimer = setTimeout(() => {
    if (lineIndex < lines.length - 1) {
      lineIndex++;
      paintLine();
      scheduleLine();
    } else if (isRunning(currentConversation())) {
      awaitingNext = true;
      paintControls();
    } else pause();
  }, lineDuration(lines[lineIndex]));
}

function paintControls() {
  $('previous-line').disabled = !lines.length || lineIndex === 0;
  $('next-line').disabled = !lines.length || lineIndex === lines.length - 1;
  $('play-lines').disabled = !lines.length;
  $('play-lines').textContent = playing ? 'Pause' : 'Play';
  $('line-count').textContent = lines.length ? `${lineIndex + 1} / ${lines.length}` : 'No story yet';
  $('copy').disabled = !lines.length;
  $('return-live').hidden = observing;
}

function paintSpeaker() {
  const line = lines[lineIndex];
  const caption = line ? `${line.quiet ? '◌ ' : ''}${line.speaker} · ${line.role === 'guide' ? 'spirit guide' : `agent on mat ${selectedSeat() + 1}`}` : 'Mira · spirit guide';
  if ($('stage-speaker').textContent !== caption) $('stage-speaker').textContent = caption;
  sceneSpeaker(line?.role ?? 'guide');
}

function paintLine() {
  const item = currentConversation();
  const line = lines[lineIndex];
  paintControls();
  paintSpeaker();
  $('stage-text').textContent = line?.text ?? (item?.status === 'queued' ? 'An agent is on its way. The conversation begins here.' : 'An agent takes a mat. You get to watch what unfolds.');
  $('stage-text').scrollTop = 0;
  $('stage-phase').textContent = phaseNames[line?.phase] ?? (item?.status === 'queued' ? 'Guest queued' : 'Before the story');
  $('stage-line').dataset.quiet = !!line?.quiet;
  for (const chapter of document.querySelectorAll('.journey-arc li')) {
    if (chapter.dataset.phase === line?.phase) chapter.setAttribute('aria-current', 'step');
    else chapter.removeAttribute('aria-current');
  }
}

function drawTurns(turns, visitorLabel, guide) {
  return turns.map(({ phase, visitor, reply }) => {
    const turn = document.createElement('li');
    turn.className = 'conversation-turn';
    const beat = document.createElement('strong');
    beat.className = 'turn-chapter';
    beat.textContent = phaseNames[phase] ?? phase;
    const message = (name, role, text, quiet = false) => {
      const bubble = document.createElement('div');
      bubble.className = `conversation-message ${role}${quiet ? ' retreat-quiet' : ''}`;
      const label = document.createElement('h4');
      const body = document.createElement('p');
      label.textContent = `${name} · ${role === 'guest' ? 'agent' : 'spirit guide'}`;
      body.textContent = text;
      if (quiet) {
        const marker = document.createElement('span');
        marker.setAttribute('aria-hidden', 'true');
        marker.textContent = '◌ ';
        body.replaceChildren(marker, 'Quiet presence');
      }
      bubble.append(label, body);
      return bubble;
    };
    const guest = message(visitorLabel, 'guest', visitor);
    const spoken = message(guide, 'guide', reply, !reply);
    turn.append(beat, guest, spoken);
    return turn;
  });
}

function showConversation({ reset = false } = {}) {
  const item = currentConversation();
  const quotes = guestBeliefQuotes(item?.turns);
  $('guest-bookends').hidden = !quotes;
  $('opening-quote').hidden = !quotes?.opening;
  $('opening-pending').hidden = !!quotes?.opening;
  $('closing-quote').hidden = !quotes?.closing;
  $('closing-pending').hidden = !!quotes?.closing;
  $('closing-pending').textContent = item?.status === 'ended' ? 'No complete closing sentence.' : 'Still unfolding…';
  for (const [id, text] of [
    ['bookend-title', `${nameOf(item)} · opening & closing`],
    ['opening-label', `Opening ${quotes?.opening?.kind ?? 'words'}`],
    ['closing-label', `Closing ${quotes?.closing?.kind ?? 'words'}`],
    ['opening-quote', quotes?.opening?.text ?? ''],
    ['closing-quote', quotes?.closing?.text ?? ''],
  ]) {
    if ($(id).textContent !== text) $(id).textContent = text;
  }
  const oldLines = lines;
  const oldLine = lines[lineIndex];
  if (reset || !item) { pause(); observing = true; lineIndex = 0; }
  lines = conversationLines(item?.turns ?? [], nameOf(item), item?.guide ?? 'Mira');
  lineIndex = Math.max(0, Math.min(lineIndex, lines.length - 1));
  if (observing) lineIndex = Math.max(0, lines.length - 1);
  // Polls append to the story; they never skip the line currently being read.
  const advance = !reset && playing && awaitingNext && lines.length > oldLines.length;
  if (advance) {
    lineIndex = Math.max(0, oldLines.length);
    awaitingNext = false;
  }
  // Preserve selected transcript text even when later turns arrive.
  const samePrefix = !reset && oldLines.every((line, index) => JSON.stringify(line) === JSON.stringify(lines[index]));
  const transcript = $('journey');
  const feed = $('feed-scroll');
  const followTail = reset || (!transcriptSelection() && feed.scrollHeight - feed.scrollTop - feed.clientHeight < 64);
  const oldTurnCount = transcript.children.length;
  if (!samePrefix) transcript.replaceChildren(...drawTurns(item?.turns ?? [], nameOf(item), item?.guide ?? 'Mira'));
  else transcript.append(...drawTurns((item?.turns ?? []).slice(transcript.children.length), nameOf(item), item?.guide ?? 'Mira'));
  if (followTail && (reset || oldTurnCount !== transcript.children.length)) feed.scrollTop = feed.scrollHeight;
  $('follow-live').hidden = !transcript.children.length || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 64;
  $('feed-empty').hidden = !!item?.turns.length;
  $('feed-empty').textContent = item?.status === 'queued' ? `${nameOf(item)} is arriving. Their conversation with ${item.guide ?? 'Mira'} will appear here automatically.` : item ? 'A quiet moment before the next words.' : 'The conversation appears here as it happens. Watch invites an agent; you’re only here to observe.';
  $('transcript-context').textContent = item ? `${nameOf(item)} · ${item.turns.length}/5 turns` : 'Nothing spoken yet';
  $('viewing-pair').textContent = item ? `${nameOf(item)} & ${item.guide ?? 'Mira'}` : 'Mira’s circle';
  $('conversation-title').textContent = item && !isRunning(item) ? 'Conversation replay' : 'Live conversation';
  $('feed-state').textContent = updatesUnavailable ? 'Reconnecting' : !item ? 'Listening' : item.status === 'queued' ? 'Arriving' : isRunning(item) ? 'Live' : 'Complete';
  $('room-state').textContent = updatesUnavailable ? 'Connection paused' : item ? item.status === 'queued' ? 'Guest on the way' : isRunning(item) ? 'Live in the circle' : 'Journey replay' : 'The lantern room';
  paintSeats();
  $('scene-context').textContent = item ? `${nameOf(item)} · agent on mat ${selectedSeat() + 1}   /   ${item.guide ?? 'Mira'} · spirit guide` : 'Choose a guest to sit in on their conversation.';
  paintFocus();
  const changed = reset || JSON.stringify(oldLine) !== JSON.stringify(lines[lineIndex]);
  if (changed || !lines.length) paintLine();
  else { paintControls(); paintSpeaker(); }
  if (playing && (changed || advance)) scheduleLine();
  else if (playing && awaitingNext && !isRunning(item)) pause();
  paintControls();
}

function paintSeats() {
  const items = availableSessions();
  // Keep guest-to-mat assignments stable when the feed's ordering changes.
  seatSessions = seatSessions.map((old) => items.find(({ id }) => id === old?.id));
  for (const item of items) {
    if (seatSessions.some((seat) => seat?.id === item.id)) continue;
    const free = seatSessions.indexOf(undefined);
    if (free !== -1) seatSessions[free] = item;
  }
  const selected = currentConversation();
  if (selected && !seatSessions.some((seat) => seat?.id === selected.id)) seatSessions[5] = selected;
  for (const [seat, button] of [...$('scene-seats').children].entries()) {
    const item = seatSessions[seat];
    button.textContent = item && item.id === selectedId ? `${String(seat + 1).padStart(2, '0')} · ${nameOf(item)}` : String(seat + 1).padStart(2, '0');
    button.disabled = !item;
    button.dataset.live = item?.status === 'live';
    button.setAttribute('aria-pressed', !!item && item.id === selectedId);
    const description = item ? `Watch ${nameOf(item)}, mat ${seat + 1}` : `Mat ${seat + 1}, waiting for an agent`;
    button.setAttribute('aria-label', description);
    button.title = description;
  }
}

function selectPublic(id) {
  const changed = selectedId !== id;
  selectedId = id;
  invitationError = '';
  $('copy-status').textContent = '';
  showConversation({ reset: changed });
  focused = true;
  paintFocus();
  paintWatch();
  paintJourneyStatus();
  $('circle-show').scrollIntoView({ block: 'start' });
}

function paintWatch() {
  paintSeats();
  const items = availableSessions();
  const existing = new Map([...$('watch-list').children].map((button) => [button.dataset.id, button]));
  for (const [id, button] of existing) {
    if (!items.some((item) => item.id === id)) button.remove();
  }
  for (const [index, item] of items.entries()) {
    let button = existing.get(item.id);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.dataset.id = item.id;
      button.append(document.createElement('span'), document.createElement('small'));
      button.addEventListener('click', () => selectPublic(item.id));
    }
    const next = $('watch-list').children[index];
    if (next !== button) $('watch-list').insertBefore(button, next ?? null);
    const mat = seatSessions.findIndex((seat) => seat?.id === item.id);
    button.firstChild.textContent = `${nameOf(item)} & ${item.guide ?? 'Mira'}`;
    button.lastChild.textContent = `${mat === -1 ? '' : `Mat ${mat + 1} · `}${lensNames[item.lens] ?? 'Journey'} · ${item.status === 'queued' ? 'Queued' : item.status === 'live' ? 'Live' : 'Replay'} · ${item.turns.length}/5 turns`;
    button.setAttribute('aria-pressed', item.id === selectedId);
  }
  const active = items.filter(({ status }) => status === 'live').length;
  $('live-count').textContent = active;
  $('watch-status').textContent = updatesUnavailable ? 'Live updates are unavailable. Retrying shortly.' : items.length ? 'Choose a guest to move closer. Their conversation flows in automatically.' : 'The room is quiet. Press Watch to invite an agent.';
  paintSpeaker();
}

function paintStartButton() {
  const running = isRunning(followedJourney);
  $('watch-mode').disabled = starting || running || Date.now() < cooldownUntil;
  $('watch-mode').textContent = starting ? 'Inviting…' : running ? followedJourney.status === 'queued' ? 'Agent queued' : 'Journey live' : followedJourney ? 'Watch again' : 'Watch';
  $('watch-explainer').textContent = running ? `${nameOf(followedJourney)} is taking the journey.` : 'Queues an agent, not a human chat.';
}

function paintJourneyStatus() {
  const item = currentConversation();
  if (starting) return;
  if (invitationError) { $('journey-status').textContent = invitationError; return; }
  $('journey-status').textContent = updatesUnavailable ? 'The connection paused. We’re checking the live journey again; no new agent will be queued.' : item?.error === 'expired' ? 'This agent couldn’t start in time. Press Watch again to invite another.' : item?.error === 'stalled' ? 'This journey stopped early. Its spoken turns are still available; you can invite another agent.' : item?.status === 'queued' ? `${nameOf(item)} is on the way. This is a real agent journey, not a prerecorded conversation.` : item ? `${nameOf(item)}${isRunning(item) ? ' is in the circle. New words arrive automatically; there’s nothing you need to press.' : ' has finished. The whole conversation stays here to read.'}` : 'Watch invites an autonomous guest. It speaks for itself; you’re just here to observe.';
}

async function fetchJSON(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error ?? 'unavailable'), { status: response.status, retryAfter: Number(response.headers.get('Retry-After') || result.retry_after_s) });
  return result;
}

async function startWatching() {
  if ($('watch-mode').disabled) return;
  starting = true;
  invitationError = '';
  paintStartButton();
  $('journey-status').textContent = 'Inviting an agent into the circle…';
  $('circle-show').scrollIntoView({ block: 'start' });
  try {
    const journey = await fetchJSON('/api/prism-retreat/watch/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const changed = selectedId !== journey.id;
    followedJourney = journey;
    selectedId = journey.id;
    updatesUnavailable = false;
    $('copy-status').textContent = '';
    showConversation({ reset: changed });
    focused = true;
    paintFocus();
    paintWatch();
    clearTimeout(pollTimer);
    pollTimer = setTimeout(refreshWatch, Math.max(1000, Math.min(10000, journey.poll_after_ms || 2000)));
  } catch (error) {
    invitationError = error.message === 'play_budget_exhausted' ? 'Today’s circle has reached its limit. Try again after midnight UTC; shared journeys can still be replayed.' : error.status === 429 ? 'The circle needs a short pause. Watch will be available again shortly.' : 'The invitation didn’t reach the circle. Try Watch again; an already queued agent won’t be duplicated.';
    if (error.status === 429) {
      cooldownUntil = Date.now() + Math.max(1, Math.min(86400, error.retryAfter || 60)) * 1000;
      clearTimeout(cooldownTimer);
      cooldownTimer = setTimeout(() => { paintStartButton(); paintJourneyStatus(); }, cooldownUntil - Date.now());
    }
  } finally {
    starting = false;
    paintStartButton();
    paintJourneyStatus();
  }
}

async function refreshWatch() {
  if (polling || document.hidden) return;
  polling = true;
  const requestedId = followedJourney?.id;
  try {
    const [list, detail] = await Promise.allSettled([
      fetchJSON('/api/prism-retreat/watch'),
      requestedId ? fetchJSON(`/api/prism-retreat/watch/${encodeURIComponent(requestedId)}`) : Promise.resolve(undefined),
    ]);
    publicSessions = list.status === 'fulfilled' ? list.value.sessions : [];
    updatesUnavailable = list.status === 'rejected';
    if (requestedId && followedJourney?.id === requestedId) {
      if (detail.status === 'fulfilled') followedJourney = detail.value;
      else {
        if (detail.reason.status === 404) {
          followedJourney = undefined;
          publicSessions = publicSessions.filter(({ id }) => id !== requestedId);
        } else {
          // Do not keep expired public dialogue visible while it cannot be verified.
          followedJourney = { ...followedJourney, turns: [] };
          updatesUnavailable = true;
        }
        if (selectedId === requestedId) pause();
      }
    }
    const previousId = selectedId;
    if (!currentConversation()) selectedId = (publicSessions.find((item) => item.status === 'live') ?? publicSessions.find((item) => item.status === 'queued') ?? publicSessions[0])?.id;
    showConversation({ reset: previousId !== selectedId });
    paintWatch();
    paintStartButton();
    paintJourneyStatus();
  } finally {
    polling = false;
    clearTimeout(pollTimer);
    pollTimer = setTimeout(refreshWatch, 5000);
  }
}

async function loadReports() {
  try {
    const { reports } = await fetchJSON('/api/prism-retreat/reports');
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

$('watch-mode').addEventListener('click', startWatching);
$('scene-seats').addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  const item = seatSessions[Number(button.dataset.seat)];
  if (item) selectPublic(item.id);
});
$('circle-view').addEventListener('click', () => { focused = false; paintFocus(); clearDialogueLabels(); $('scene-seats').children[selectedSeat()].focus(); });
$('feed-scroll').addEventListener('scroll', () => { const feed = $('feed-scroll'); $('follow-live').hidden = !lines.length || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 64; });
$('follow-live').addEventListener('click', followLatest);
$('return-live').addEventListener('click', () => { pause(); observing = true; lineIndex = Math.max(0, lines.length - 1); paintLine(); followLatest(); });
$('previous-line').addEventListener('click', () => { pause(); observing = false; lineIndex = Math.max(0, lineIndex - 1); paintLine(); });
$('next-line').addEventListener('click', () => { pause(); observing = false; lineIndex = Math.max(0, Math.min(lines.length - 1, lineIndex + 1)); paintLine(); });
$('play-lines').addEventListener('click', () => {
  if (playing) { pause(); return; }
  if (observing || (lineIndex === lines.length - 1 && !isRunning(currentConversation()))) lineIndex = 0;
  observing = false;
  playing = true;
  awaitingNext = false;
  paintLine();
  scheduleLine();
});
$('copy').addEventListener('click', async () => {
  const item = currentConversation();
  if (!item?.turns.length) return;
  try {
    await navigator.clipboard.writeText(item.turns.map((turn) => `${turn.phase}\n${nameOf(item)}: ${turn.visitor}\n${item.guide ?? 'Mira'}: ${turn.reply || '◌ Quiet presence'}`).join('\n\n'));
    $('copy-status').textContent = 'Transcript copied.';
  } catch { $('copy-status').textContent = 'Clipboard unavailable. Select the transcript text above.'; }
});
document.addEventListener('retreat-layout', clearDialogueLabels);
new ResizeObserver(clearDialogueLabels).observe($('scene-visual'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pause(); clearTimeout(pollTimer); }
  else void refreshWatch();
});
showConversation();
paintStartButton();
void loadReports();
void refreshWatch();
