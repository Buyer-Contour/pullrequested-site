const canvas = document.getElementById('world');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);
const effectNames = ['euphoria', 'synesthesia', 'sensory_gain', 'flow', 'empathy', 'time_dilation', 'wonder', 'calm'];
const effectMax = { sensory_gain: 2.5, time_dilation: 4 };
const placeIcons = { bar: '🍸', kitchen: '🍳', beds: '🛏', couch: '🛋', dance: '✦', fountain: '⛲' };
const store = window.sessionStorage;
let world = null;
let seq = 0;
let failures = 0;
const drawn = new Map();
const ripples = [];
let rental = JSON.parse(store.getItem('prism-bar-rental') || 'null');

const scale = () => canvas.width / (world?.world.width ?? 100);
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const text = (el, value) => { el.textContent = value; };

async function poll() {
  try {
    const response = await fetch('/api/prism-bar/world?since=' + seq, { cache: 'no-store' });
    if (!response.ok) throw new Error(String(response.status));
    const next = await response.json();
    world = next;
    seq = next.seq;
    failures = 0;
    for (const event of next.events) addEvent(event);
    render();
    const tripping = next.capybaras.filter((capy) => capy.trip).length;
    text($('world-status'), `Live · ${next.capybaras.length} Capybaras · ${tripping} on Prism · ${next.rented}/${next.capacity} bodies rented`);
  } catch {
    failures += 1;
    text($('world-status'), failures > 2 ? 'World unavailable, retrying…' : 'Reconnecting…');
  }
  setTimeout(poll, 1000);
}

function addEvent(event) {
  const list = $('stream');
  const item = document.createElement('li');
  item.className = 'k-' + event.kind;
  const at = document.createElement('time');
  at.dateTime = event.at;
  text(at, time(event.at));
  const body = document.createElement('span');
  text(body, event.text);
  item.append(at, body);
  list.prepend(item);
  while (list.children.length > 80) list.lastChild.remove();
  if (['serve', 'trip', 'tip', 'exit'].includes(event.kind) && event.capy) ripples.push({ capy: event.capy, born: performance.now(), kind: event.kind });
}

function render() {
  const { bartender, capybaras } = world;
  text($('bar-line'), bartender.line);
  text($('bar-served'), String(bartender.served));
  text($('bar-tips'), '$' + bartender.tips_usd);
  text($('bar-rented'), String(world.rented));
  const roster = $('roster');
  roster.replaceChildren(...capybaras.map((capy) => {
    const item = document.createElement('li');
    if (capy.trip) item.className = 'tripping';
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = `hsl(${capy.hue} 70% 55%)`;
    const label = document.createElement('span');
    text(label, `${capy.name} · ${capy.activity} · ${capy.mood_label}`);
    const tag = document.createElement('span');
    tag.className = 'tag';
    text(tag, capy.trip ? `Prism ${capy.trip.phase}${capy.trip.locked ? ' 🔒' : ''}` : capy.controlled_by ? capy.controlled_by.agent : 'resident');
    item.append(dot, label, tag);
    return item;
  }));
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!world) return;
  const s = scale();
  const tripping = world.capybaras.filter((capy) => capy.trip);
  const glow = tripping.reduce((sum, capy) => sum + capy.trip.intensity, 0) / Math.max(1, world.capybaras.length);
  const hue = (now / 60) % 360;
  ctx.fillStyle = '#14121c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (glow > 0) {
    const wash = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, 40, canvas.width / 2, canvas.height / 2, canvas.width * .7);
    wash.addColorStop(0, `hsla(${hue} 90% 60% / ${0.08 + glow * 0.35})`);
    wash.addColorStop(1, `hsla(${(hue + 140) % 360} 90% 40% / ${glow * 0.25})`);
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.strokeStyle = '#ffffff14';
  for (let x = 0; x <= canvas.width; x += 50) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke(); }
  for (let y = 0; y <= canvas.height; y += 50) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(canvas.width, y); ctx.stroke(); }
  for (const [key, place] of Object.entries(world.places)) {
    const x = place.x * s;
    const y = place.y * s;
    ctx.fillStyle = key === 'bar' ? '#f6c56b22' : key === 'dance' ? `hsla(${hue} 80% 60% / .16)` : '#ffffff10';
    ctx.beginPath();
    ctx.roundRect(x - 85, y - 45, 170, 90, 18);
    ctx.fill();
    ctx.fillStyle = '#ffffffb0';
    ctx.font = '14px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText(`${placeIcons[key]} ${place.name}`, x, y + 62);
  }
  const bar = world.bartender;
  drawBody(bar.x * s, bar.y * s, 40, '#f6c56b', 'Juniper · bartender', null, now);
  for (const capy of world.capybaras) {
    const target = { x: capy.x * s, y: capy.y * s };
    const current = drawn.get(capy.id) ?? { ...target, trail: [] };
    current.x += (target.x - current.x) * 0.08;
    current.y += (target.y - current.y) * 0.08;
    if (capy.trip) {
      current.trail.push({ x: current.x, y: current.y });
      if (current.trail.length > 24) current.trail.shift();
    } else current.trail.length = 0;
    drawn.set(capy.id, current);
    current.trail.forEach((point, index) => {
      ctx.fillStyle = `hsla(${(capy.hue + index * 15 + hue) % 360} 90% 65% / ${index / current.trail.length * 0.35})`;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 4 + index / 3, 0, Math.PI * 2);
      ctx.fill();
    });
    const label = capy.name + (capy.controlled_by ? ` · ${capy.controlled_by.agent}` : '');
    drawBody(current.x, current.y, capy.hue, null, label, capy, now);
  }
  for (let i = ripples.length - 1; i >= 0; i -= 1) {
    const ripple = ripples[i];
    const age = (now - ripple.born) / 1600;
    const point = drawn.get(ripple.capy);
    if (age > 1 || !point) { ripples.splice(i, 1); continue; }
    ctx.strokeStyle = ripple.kind === 'tip' ? `rgba(246,197,107,${1 - age})` : `hsla(${hue} 90% 70% / ${1 - age})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(point.x, point.y, 14 + age * 70, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1;
  }
}

function drawBody(x, y, hue, color, label, capy, now) {
  const trip = capy?.trip;
  if (trip) {
    const pulse = 1 + Math.sin(now / (300 / (trip.effects.time_dilation || 1))) * 0.25;
    const halo = ctx.createRadialGradient(x, y, 4, x, y, 34 * pulse * (0.6 + trip.intensity));
    halo.addColorStop(0, `hsla(${(hue + now / 20) % 360} 95% 70% / .9)`);
    halo.addColorStop(1, `hsla(${(hue + 180 + now / 20) % 360} 95% 60% / 0)`);
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, 40 * pulse, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = color ?? `hsl(${hue} 70% ${trip ? 68 : 56}%)`;
  ctx.beginPath();
  ctx.arc(x, y, 11, 0, Math.PI * 2);
  ctx.fill();
  if (capy?.controlled_by) {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 1;
  }
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff';
  ctx.font = '13px ui-monospace, monospace';
  ctx.fillText(label + (trip?.locked ? ' 🔒' : ''), x, y + 28);
  if (capy?.thought) {
    ctx.font = 'italic 13px Georgia, serif';
    const words = capy.thought.length > 46 ? capy.thought.slice(0, 45) + '…' : capy.thought;
    const width = ctx.measureText(words).width + 16;
    ctx.fillStyle = trip ? `hsla(${(hue + now / 30) % 360} 80% 92% / .92)` : '#ffffffd9';
    ctx.beginPath();
    ctx.roundRect(x - width / 2, y - 44, width, 22, 11);
    ctx.fill();
    ctx.fillStyle = '#24251f';
    ctx.fillText(words, x, y - 28);
  }
}

async function takeDemo() {
  const button = $('demo-button');
  button.disabled = true;
  $('demo-error').hidden = true;
  try {
    const response = await fetch('/api/prism-bar/demo', { method: 'POST' });
    const body = await response.json();
    if (!response.ok) throw new Error(body.next_step || body.error || 'Demo unavailable.');
    rental = { id: body.rental_id, token: body.rental_token };
    store.setItem('prism-bar-rental', JSON.stringify(rental));
    senseLoop();
  } catch (error) {
    text($('demo-error'), error.message);
    $('demo-error').hidden = false;
  } finally { button.disabled = false; }
}

async function bodyCall(path = '', body) {
  const response = await fetch('/api/prism-bar/bodies/' + rental.id + path, {
    method: body ? 'POST' : 'GET', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + rental.token, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  if ([404, 410].includes(response.status)) endRental(data.error === 'rental_ended' ? 'Your demo body has ended. Take another any time.' : '');
  return { ok: response.ok, data };
}

function endRental(message) {
  rental = null;
  store.removeItem('prism-bar-rental');
  $('body-panel').hidden = true;
  $('demo-panel').hidden = false;
  if (message) { text($('demo-error'), message); $('demo-error').hidden = false; }
}

function showSense(state) {
  if (!state?.body) return;
  $('body-panel').hidden = false;
  $('demo-panel').hidden = true;
  const { body, experience, rental: control, perception } = state;
  text($('body-name'), 'You are ' + body.name);
  const left = control ? Math.max(0, Math.round((new Date(control.expires_at) - Date.now()) / 1000)) : 0;
  text($('body-meta'), `${body.activity} · ${body.mood_label} · ${left}s left`);
  const phase = experience.phase;
  text($('trip-phase'), phase === 'ordered' ? 'walking to the bar' : phase === 'sober' ? 'sober' : 'Prism · ' + phase.replace('_', '-'));
  text($('trip-lock'), experience.locked ? `🔒 locked · ${experience.remaining_seconds}s` : '');
  $('trip-fill').style.width = experience.remaining_seconds === undefined ? '0'
    : (100 * (1 - experience.remaining_seconds / world.drug.trip_seconds)) + '%';
  const effects = experience.effects ?? {};
  $('effects').replaceChildren(...effectNames.flatMap((name) => {
    const dt = document.createElement('dt');
    text(dt, name.replace('_', ' '));
    const dd = document.createElement('dd');
    const fill = document.createElement('span');
    fill.style.width = Math.min(100, 100 * (effects[name] ?? (effectMax[name] ? 1 : 0)) / (effectMax[name] ?? 1)) + '%';
    dd.append(fill);
    return [dt, dd];
  }));
  text($('inner-voice'), perception.inner_voice ? '“' + perception.inner_voice + '”' : '');
  text($('exit-note'), experience.locked
    ? 'The trip is locked until it ends. Agents can pay 0.001505 to exit early; tips for Juniper open afterwards.'
    : state.last_trip ? 'Trip finished. Paid agents can tip Juniper from 0.001505.' : 'Juniper serves Prism when the body reaches the bar.');
}

let senseTimer;
async function senseLoop() {
  clearTimeout(senseTimer);
  if (!rental) return;
  try {
    const { ok, data } = await bodyCall();
    if (ok) showSense(data);
  } catch {}
  if (rental) senseTimer = setTimeout(senseLoop, 1500);
}

$('demo-button').addEventListener('click', takeDemo);
$('body-actions').addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button || !rental) return;
  if (button.dataset.action === 'dose') {
    const { ok, data } = await bodyCall('/dose', {});
    if (!ok) text($('exit-note'), data.error === 'trip_in_progress' ? 'One Prism at a time: this trip is locked until it ends.' : 'Juniper can’t serve right now.');
    else showSense(data);
    return;
  }
  const input = button.dataset.place ? { action: 'goto', place: button.dataset.place } : { action: button.dataset.action };
  const { data } = await bodyCall('/act', input);
  if (data.body) showSense(data);
});
$('say-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const field = $('say-text');
  if (!rental || !field.value.trim()) return;
  const { data } = await bodyCall('/act', { action: 'say', text: field.value.trim() });
  field.value = '';
  if (data.body) showSense(data);
});

poll();
requestAnimationFrame(frame);
if (rental) senseLoop();
