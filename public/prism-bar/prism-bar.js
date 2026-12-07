const canvas = document.getElementById('world');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);
const effectNames = ['euphoria', 'synesthesia', 'sensory_gain', 'flow', 'empathy', 'time_dilation', 'wonder', 'calm'];
const effectMax = { sensory_gain: 2.5, time_dilation: 4 };
const store = window.sessionStorage;
let world = null;
let seq = 0;
let failures = 0;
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
    text($('world-status'), `Live · ${next.capybaras.length} capybaras · ${tripping} on Prism · ${next.rented}/${next.capacity} bodies rented`);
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
  if (event.kind === 'serve') lastServe = performance.now();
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

const TAU = Math.PI * 2;
const capySize = 1.75;
const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const zoneSize = { bar: [270, 125], kitchen: [190, 150], beds: [190, 150], couch: [210, 140], dance: [250, 160], fountain: [200, 165] };
const lampSpots = [[300, 250], [700, 250], [290, 560], [710, 560], [40, 320], [960, 320]];
const looks = new Map();
const particles = [];
const cars = [{ x: -60, speed: 1.7, hue: 205 }, { x: 420, speed: 1.2, hue: 2 }, { x: 900, speed: -1.5, hue: 48 }, { x: 260, speed: -1.0, hue: 150 }];
const light = document.createElement('canvas');
const lctx = light.getContext('2d');
let backdrop = null;
let lastFrame = 0;
let lastServe = -1e9;

const zoneRect = (key, place, s) => {
  const [w, h] = zoneSize[key] ?? [180, 120];
  const x = Math.min(canvas.width - w - 8, Math.max(8, place.x * s - w / 2));
  const y = Math.min(canvas.height - h - 40, Math.max(key === 'bar' ? 26 : 30, place.y * s - h / 2 - (key === 'bar' ? 10 : 0)));
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
};

function furFor(hue) {
  const tone = 30 + (hue % 13) - 6;
  const lum = 36 + (hue % 9);
  return { fur: `hsl(${tone} 44% ${lum}%)`, light: `hsl(${tone + 4} 48% ${lum + 12}%)`, dark: `hsl(${tone - 4} 40% ${lum - 14}%)` };
}

function buildBackdrop() {
  const c = document.createElement('canvas');
  c.width = canvas.width;
  c.height = canvas.height;
  const g = c.getContext('2d');
  const s = scale();
  let seed = 11;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  g.fillStyle = '#26252e';
  g.fillRect(0, 0, c.width, c.height);
  for (let y = 0; y < c.height; y += 18) {
    for (let x = (y / 18) % 2 ? -9 : 0; x < c.width; x += 18) {
      g.fillStyle = `hsl(${245 + rnd() * 20} 7% ${15 + rnd() * 6}%)`;
      g.fillRect(x + 1, y + 1, 16, 16);
    }
  }
  g.fillStyle = '#121119';
  g.fillRect(0, 0, c.width, 24);
  for (let x = 6; x < c.width; x += 22) {
    for (let row = 0; row < 2; row += 1) {
      const lit = rnd() > 0.45;
      g.fillStyle = lit ? `hsl(${38 + rnd() * 18} 90% ${55 + rnd() * 15}%)` : '#24222d';
      g.fillRect(x, 4 + row * 10, 12, 6);
    }
  }
  const roadY = c.height - 34;
  g.fillStyle = '#3b3a44';
  g.fillRect(0, roadY - 7, c.width, 7);
  g.fillStyle = '#18181d';
  g.fillRect(0, roadY, c.width, 34);
  g.fillStyle = '#d9c56a';
  for (let x = 12; x < c.width; x += 64) g.fillRect(x, roadY + 16, 32, 2);
  for (const [key, place] of Object.entries(world.places)) {
    const r = zoneRect(key, place, s);
    g.save();
    g.beginPath();
    g.roundRect(r.x, r.y, r.w, r.h, 14);
    g.clip();
    if (key === 'bar') {
      g.fillStyle = '#4a2f1f';
      g.fillRect(r.x, r.y, r.w, r.h);
      g.strokeStyle = '#2f1c12';
      for (let y = r.y; y < r.y + r.h; y += 12) { g.beginPath(); g.moveTo(r.x, y); g.lineTo(r.x + r.w, y); g.stroke(); }
      g.fillStyle = '#2b1a12';
      g.fillRect(r.x + 14, r.y + 4, r.w - 28, 16);
      for (let x = r.x + 20; x < r.x + r.w - 22; x += 11) {
        g.fillStyle = `hsl(${rnd() * 360} 70% ${45 + rnd() * 20}%)`;
        g.fillRect(x, r.y + 6 + rnd() * 3, 6, 11);
      }
    } else if (key === 'kitchen') {
      for (let y = r.y; y < r.y + r.h; y += 16) {
        for (let x = r.x; x < r.x + r.w; x += 16) {
          g.fillStyle = ((x - r.x) / 16 + (y - r.y) / 16) % 2 ? '#d9dfd6' : '#5f8f87';
          g.fillRect(x, y, 16, 16);
        }
      }
      g.fillStyle = '#7b5a3c';
      g.fillRect(r.x + 8, r.y + 6, r.w - 16, 24);
      g.fillStyle = '#222';
      g.fillRect(r.x + r.w / 2 - 22, r.y + 8, 44, 20);
      g.strokeStyle = '#a33';
      g.lineWidth = 2;
      for (const dx of [-11, 11]) { g.beginPath(); g.arc(r.x + r.w / 2 + dx, r.y + 18, 6, 0, TAU); g.stroke(); }
      g.fillStyle = '#c9d2d6';
      g.fillRect(r.x + r.w - 34, r.y + 34, 24, 40);
    } else if (key === 'beds') {
      g.fillStyle = '#25305a';
      g.fillRect(r.x, r.y, r.w, r.h);
      g.strokeStyle = '#ffffff10';
      for (let x = r.x; x < r.x + r.w; x += 10) { g.beginPath(); g.moveTo(x, r.y); g.lineTo(x + 40, r.y + r.h); g.stroke(); }
      for (const [dx, hue] of [[18, 340], [r.w - 74, 190]]) {
        g.fillStyle = '#5b3c28';
        g.fillRect(r.x + dx - 3, r.y + 10, 62, 96);
        g.fillStyle = `hsl(${hue} 45% 52%)`;
        g.fillRect(r.x + dx, r.y + 34, 56, 70);
        g.fillStyle = '#eee8dc';
        g.beginPath();
        g.roundRect(r.x + dx + 6, r.y + 14, 44, 16, 6);
        g.fill();
      }
    } else if (key === 'couch') {
      g.fillStyle = '#6d2c3a';
      g.fillRect(r.x, r.y, r.w, r.h);
      g.strokeStyle = '#e8b86c55';
      g.lineWidth = 3;
      g.strokeRect(r.x + 10, r.y + 10, r.w - 20, r.h - 20);
      g.fillStyle = '#3b6b78';
      g.beginPath();
      g.roundRect(r.x + 24, r.y + 14, r.w - 48, 30, 10);
      g.fill();
      g.fillStyle = '#4b8492';
      for (let i = 0; i < 3; i += 1) { g.beginPath(); g.roundRect(r.x + 30 + i * (r.w - 60) / 3, r.y + 36, (r.w - 66) / 3, 24, 7); g.fill(); }
    } else if (key === 'dance') {
      g.fillStyle = '#0d0c14';
      g.fillRect(r.x, r.y, r.w, r.h);
    } else if (key === 'fountain') {
      g.fillStyle = '#284a2c';
      g.fillRect(r.x, r.y, r.w, r.h);
      for (let i = 0; i < 260; i += 1) {
        g.fillStyle = `hsl(${105 + rnd() * 30} 40% ${20 + rnd() * 18}%)`;
        g.fillRect(r.x + rnd() * r.w, r.y + rnd() * r.h, 2, 3);
      }
      g.fillStyle = '#8b8a86';
      g.beginPath();
      g.arc(r.cx, r.cy, 50, 0, TAU);
      g.fill();
      g.fillStyle = '#5f5e5b';
      g.beginPath();
      g.arc(r.cx, r.cy, 44, 0, TAU);
      g.fill();
    }
    g.restore();
    g.strokeStyle = '#00000066';
    g.lineWidth = 3;
    g.beginPath();
    g.roundRect(r.x, r.y, r.w, r.h, 14);
    g.stroke();
  }
  const palms = [[250, 120], [750, 120], [260, 430], [740, 430], [420, 560], [580, 560]];
  for (const [x, y] of palms) {
    g.fillStyle = '#00000055';
    g.beginPath();
    g.ellipse(x + 4, y + 6, 16, 6, 0, 0, TAU);
    g.fill();
    g.fillStyle = '#8a5a3a';
    g.beginPath();
    g.arc(x, y, 9, 0, TAU);
    g.fill();
    for (let i = 0; i < 7; i += 1) {
      const a = i / 7 * TAU + rnd();
      g.strokeStyle = `hsl(${110 + rnd() * 25} 45% ${28 + rnd() * 12}%)`;
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(x, y - 4);
      g.quadraticCurveTo(x + Math.cos(a) * 14, y - 4 + Math.sin(a) * 8 - 10, x + Math.cos(a) * 24, y - 4 + Math.sin(a) * 14);
      g.stroke();
    }
  }
  for (const [x, y] of lampSpots) {
    g.fillStyle = '#00000066';
    g.beginPath();
    g.ellipse(x, y + 2, 8, 3, 0, 0, TAU);
    g.fill();
    g.fillStyle = '#3d3c45';
    g.fillRect(x - 2, y - 30, 4, 31);
    g.fillRect(x - 7, y - 33, 14, 4);
  }
  backdrop = c;
  light.width = c.width;
  light.height = c.height;
}

function lookFor(capy, now) {
  let look = looks.get(capy.id);
  if (!look) {
    const seed = [...capy.id].reduce((sum, ch) => sum + ch.charCodeAt(0), 0);
    look = { x: capy.x * scale(), y: capy.y * scale(), facing: 1, phase: 0, speed: 0, trail: [], seed,
      blinkAt: now + 800 + (seed % 7) * 400, blinkUntil: 0, earAt: now + 2000, earUntil: 0, thought: capy.thought, talkUntil: 0, thoughtAt: now };
    looks.set(capy.id, look);
  }
  return look;
}

function updateLook(capy, look, now, dt) {
  const s = scale();
  const tx = capy.x * s;
  const ty = capy.y * s;
  const k = 1 - Math.pow(0.92, dt / 16.7);
  const dx = (tx - look.x) * k;
  const dy = (ty - look.y) * k;
  look.x += dx;
  look.y += dy;
  look.speed = Math.hypot(dx, dy) / Math.max(1, dt / 16.7);
  look.phase += look.speed * 0.5 * (dt / 16.7);
  const partner = capy.partner && world.capybaras.find((other) => other.id === capy.partner);
  if (partner && look.speed < 0.3) look.facing = partner.x >= capy.x ? 1 : -1;
  else if (Math.abs(dx) > 0.05) look.facing = dx > 0 ? 1 : -1;
  if (now > look.blinkAt) { look.blinkUntil = now + 130; look.blinkAt = now + 1800 + Math.random() * 3600; }
  if (now > look.earAt) { look.earUntil = now + 220; look.earAt = now + 1500 + Math.random() * 5000; }
  if (capy.thought !== look.thought) { look.thought = capy.thought; look.talkUntil = now + 1800; look.thoughtAt = now; }
}

function expression(capy, look, now) {
  const act = capy.activity ?? '';
  const trip = capy.trip;
  const mood = capy.mood ?? 0;
  const face = { eye: 'open', mouth: 'flat', blush: false, tear: false, lying: false, dancing: act === 'dancing', emote: null };
  if (mood >= 35) face.mouth = 'smile';
  if (mood >= 70) { face.eye = 'happy'; face.blush = true; }
  if (mood < -5) { face.mouth = 'frown'; face.eye = 'sad'; }
  if (mood < -30) face.tear = true;
  if ((capy.needs?.energy ?? 100) < 18) face.eye = 'sleepy';
  if (act.includes('bunk') || act === 'resting') { face.lying = true; face.eye = 'closed'; face.mouth = 'flat'; face.emote = 'z'; }
  else if (act.includes('couch')) { face.eye = mood >= 35 ? 'happy' : 'sleepy'; face.mouth = 'smile'; }
  else if (act.includes('kitchen')) { face.mouth = 'chew'; face.emote = 'steam'; }
  else if (act === 'chatting') face.emote = 'talk';
  else if (act === 'hugging') { face.eye = 'happy'; face.blush = true; face.mouth = 'smile'; face.emote = 'heart'; }
  else if (act === 'gazing') { face.eye = 'up'; face.emote = 'star'; }
  else if (face.dancing) { face.mouth = 'smile'; face.emote = 'note'; }
  if (trip) {
    face.blush = true;
    face.tear = false;
    face.eye = trip.phase === 'onset' ? 'wide' : trip.phase === 'afterglow' ? 'happy' : 'trip';
    face.mouth = trip.phase === 'afterglow' ? 'smile' : trip.phase === 'onset' ? 'o' : 'grin';
    if (trip.phase === 'peak' && Math.sin(now / 900 + look.seed) > 0.75) face.eye = 'happy';
    if (!face.emote || face.emote === 'z') face.emote = act === 'hugging' ? 'heart' : 'spark';
  }
  if (now < look.talkUntil || act === 'chatting') face.mouth = 'talk';
  if (now < look.blinkUntil && !['happy', 'closed'].includes(face.eye)) face.eye = 'closed';
  return face;
}

function drawEye(kind, tripHue, intensity, now) {
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#1b120c';
  ctx.lineWidth = 1.6;
  if (kind === 'closed') { ctx.beginPath(); ctx.arc(0, -1.6, 2.2, 0.2 * Math.PI, 0.8 * Math.PI); ctx.stroke(); return; }
  if (kind === 'happy') { ctx.beginPath(); ctx.arc(0, 0.4, 2.3, 1.15 * Math.PI, 1.85 * Math.PI); ctx.stroke(); return; }
  if (kind === 'trip' || kind === 'wide') {
    const r = kind === 'trip' ? 3.6 + Math.sin(now / 160) * 0.3 : 3.3;
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(0, 0, r, 0, TAU); ctx.fill();
    ctx.fillStyle = kind === 'trip' ? `hsl(${(tripHue + now / 6) % 360} 95% 55%)` : '#3a2414';
    ctx.beginPath(); ctx.arc(0.5, 0, r * 0.62, 0, TAU); ctx.fill();
    ctx.fillStyle = '#000';
    ctx.beginPath(); ctx.arc(0.5, 0, r * (0.25 + intensity * 0.2), 0, TAU); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(1.4, -1.2, 0.9, 0, TAU); ctx.fill();
    return;
  }
  const oy = kind === 'up' ? -0.9 : 0;
  ctx.fillStyle = '#1b120c';
  ctx.beginPath(); ctx.arc(0.3, oy, 2.1, 0, TAU); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(1, oy - 0.8, 0.7, 0, TAU); ctx.fill();
  if (kind === 'sad') { ctx.beginPath(); ctx.moveTo(-2.8, -3.2); ctx.lineTo(2.2, -4.8); ctx.stroke(); }
}

function drawMouth(kind, now) {
  ctx.strokeStyle = '#2a170e';
  ctx.fillStyle = '#3a1a14';
  ctx.lineWidth = 1.3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  if (kind === 'smile') { ctx.arc(10.5, 2.2, 2.6, 0.1 * Math.PI, 0.8 * Math.PI); ctx.stroke(); }
  else if (kind === 'frown') { ctx.arc(10.5, 5.6, 2.4, 1.2 * Math.PI, 1.85 * Math.PI); ctx.stroke(); }
  else if (kind === 'grin') {
    ctx.ellipse(10.4, 3.4, 3.4, 2.2, 0, 0, Math.PI); ctx.fill();
    ctx.fillStyle = '#e8788a'; ctx.beginPath(); ctx.ellipse(10.4, 4.6, 1.8, 0.9, 0, 0, TAU); ctx.fill();
  } else if (kind === 'talk') { ctx.ellipse(11, 3.4, 1.8, 0.4 + (Math.sin(now / 65) + 1) * 1.1, 0, 0, TAU); ctx.fill(); }
  else if (kind === 'o') { ctx.ellipse(11, 3.6, 1.4, 1.7, 0, 0, TAU); ctx.fill(); }
  else if (kind === 'chew') { const w = Math.sin(now / 110) * 0.8; ctx.moveTo(8.6, 3.4 + w); ctx.lineTo(12.6, 3.4 - w); ctx.stroke(); }
  else { ctx.moveTo(9, 3.6); ctx.lineTo(12.4, 3.6); ctx.stroke(); }
}

function drawCapybara(x, y, o, now) {
  const fur = furFor(o.hue);
  const k = o.size ?? capySize;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k);
  ctx.fillStyle = 'rgba(0,0,0,.38)';
  ctx.beginPath(); ctx.ellipse(0, 1, 21, 6.5, 0, 0, TAU); ctx.fill();
  if (o.marker) {
    const pulse = (now / 900) % 1;
    ctx.strokeStyle = o.marker;
    ctx.globalAlpha = 1 - pulse;
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.ellipse(0, 1, 22 + pulse * 14, 7 + pulse * 5, 0, 0, TAU); ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.scale(o.facing, 1);
  const moving = o.speed > 0.25 && !o.lying;
  let lift = moving ? Math.abs(Math.sin(o.phase)) * 2.4 : Math.sin(now / 700 + o.seed) * 0.6;
  let tilt = 0;
  if (o.dancing && !reduced) { lift = Math.abs(Math.sin(now / 190 + o.seed)) * 7; tilt = Math.sin(now / 380 + o.seed) * 0.16; }
  if (o.trip && !reduced) tilt += Math.sin(now / (500 * (o.dilation || 1)) + o.seed) * 0.06 * o.intensity;
  if (o.lying) lift = -3;
  ctx.translate(0, -Math.max(0, lift));
  ctx.rotate(tilt);
  if (!o.lying) {
    ctx.fillStyle = fur.dark;
    for (const [lx, ph] of [[-13, 0], [-7, Math.PI], [7, Math.PI], [12, 0]]) {
      const swing = moving ? Math.sin(o.phase + ph) * 3.2 : 0;
      ctx.beginPath(); ctx.roundRect(lx - 2.6 + swing, -9, 5.2, 9 + Math.max(0, lift), 2.4); ctx.fill();
    }
  }
  const squash = o.lying ? 0.82 : o.dancing ? 1 + Math.sin(now / 95) * 0.04 : 1;
  const bodyGrad = ctx.createLinearGradient(0, -30, 0, -2);
  bodyGrad.addColorStop(0, fur.light);
  bodyGrad.addColorStop(1, fur.fur);
  ctx.fillStyle = bodyGrad;
  ctx.beginPath(); ctx.ellipse(-2, -15 * squash, 19.5, 12.5 * squash, 0, 0, TAU); ctx.fill();
  if (o.trip) {
    const shimmer = ctx.createLinearGradient(-22, -28, 20, 0);
    for (let i = 0; i < 4; i += 1) shimmer.addColorStop(i / 3, `hsla(${(o.tripHue + i * 90 + now / 8) % 360} 95% 62% / ${0.18 + 0.4 * o.intensity})`);
    ctx.fillStyle = shimmer;
    ctx.beginPath(); ctx.ellipse(-2, -15 * squash, 19.5, 12.5 * squash, 0, 0, TAU); ctx.fill();
  }
  ctx.strokeStyle = fur.dark;
  ctx.globalAlpha = 0.45;
  ctx.lineWidth = 1;
  for (let i = 0; i < 6; i += 1) { ctx.beginPath(); ctx.moveTo(-16 + i * 5.5, -23 + (i % 2) * 3); ctx.lineTo(-14 + i * 5.5, -19 + (i % 2) * 3); ctx.stroke(); }
  ctx.globalAlpha = 1;
  if (o.bowtie) {
    ctx.fillStyle = '#2b2b33';
    ctx.beginPath(); ctx.ellipse(-2, -10, 15, 7, 0, 0, Math.PI); ctx.fill();
  }
  ctx.save();
  ctx.translate(12, o.lying ? -15 : -22);
  ctx.rotate((o.headTilt ?? 0) + (o.face.mouth === 'talk' ? Math.sin(now / 120) * 0.05 : 0));
  ctx.fillStyle = fur.dark;
  ctx.save();
  ctx.translate(-3, -8);
  ctx.rotate(now < o.earUntil ? -0.6 : -0.2);
  ctx.beginPath(); ctx.ellipse(0, -1, 3, 3.6, 0, 0, TAU); ctx.fill();
  ctx.restore();
  const headGrad = ctx.createLinearGradient(0, -9, 0, 6);
  headGrad.addColorStop(0, fur.light);
  headGrad.addColorStop(1, fur.fur);
  ctx.fillStyle = headGrad;
  ctx.beginPath(); ctx.roundRect(-7, -8, 21, 14, [6, 8, 6, 6]); ctx.fill();
  ctx.fillStyle = fur.dark;
  ctx.beginPath(); ctx.ellipse(13.2, -2.6, 1.9, 2.8, 0, 0, TAU); ctx.fill();
  if (o.face.blush) { ctx.fillStyle = 'rgba(255,120,150,.55)'; ctx.beginPath(); ctx.ellipse(4.6, 1.6, 3, 1.8, 0, 0, TAU); ctx.fill(); }
  ctx.save();
  ctx.translate(2.4, -3);
  drawEye(o.face.eye, o.tripHue, o.intensity, now);
  if (o.face.eye === 'sleepy') { ctx.fillStyle = fur.light; ctx.fillRect(-3, -3.6, 6.4, 3.2); ctx.strokeStyle = '#1b120c'; ctx.beginPath(); ctx.moveTo(-2.6, -0.4); ctx.lineTo(2.8, -0.4); ctx.stroke(); }
  ctx.restore();
  if (o.face.tear) { ctx.fillStyle = '#7fc8ff'; ctx.beginPath(); ctx.ellipse(2, 1 + (now / 300) % 5, 1, 1.5, 0, 0, TAU); ctx.fill(); }
  drawMouth(o.face.mouth, now);
  if (o.orange) {
    ctx.fillStyle = '#f39a1e';
    ctx.beginPath(); ctx.arc(1, -11.5, 4.6, 0, TAU); ctx.fill();
    ctx.fillStyle = '#ffd08a';
    ctx.beginPath(); ctx.arc(-0.4, -13, 1.3, 0, TAU); ctx.fill();
    ctx.fillStyle = '#3f8a3a';
    ctx.beginPath(); ctx.ellipse(3, -16, 2.6, 1.2, -0.5, 0, TAU); ctx.fill();
  }
  ctx.restore();
  if (o.bowtie) {
    ctx.fillStyle = '#d62f4a';
    ctx.beginPath(); ctx.moveTo(10, -14); ctx.lineTo(5, -17); ctx.lineTo(5, -11); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(10, -14); ctx.lineTo(15, -17); ctx.lineTo(15, -11); ctx.closePath(); ctx.fill();
  } else if (o.scarf) {
    ctx.fillStyle = o.scarf;
    ctx.beginPath(); ctx.moveTo(6, -25); ctx.quadraticCurveTo(12, -16, 8, -6); ctx.lineTo(3, -7); ctx.quadraticCurveTo(7, -15, 2, -24); ctx.closePath(); ctx.fill();
  }
  if (o.shaker) {
    const shake = Math.sin(now / 45) * 4;
    ctx.fillStyle = '#c9ccd4';
    ctx.beginPath(); ctx.roundRect(15 + shake * 0.4, -36 + shake, 6, 13, 2); ctx.fill();
    ctx.fillStyle = '#8d93a0';
    ctx.fillRect(15 + shake * 0.4, -38 + shake, 6, 3);
  }
  ctx.restore();
  if (o.emote) drawEmote(x + o.facing * 12 * k, y - (50 + Math.max(0, lift)) * k, o.emote, o, now);
  if (o.diamond) {
    const bob = Math.sin(now / 300) * 3;
    ctx.save();
    ctx.translate(x, y - 66 * k + bob);
    ctx.scale(Math.cos(now / 400), 1);
    ctx.fillStyle = o.diamond;
    ctx.beginPath(); ctx.moveTo(0, -7); ctx.lineTo(6, 0); ctx.lineTo(0, 9); ctx.lineTo(-6, 0); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
}

function drawEmote(x, y, kind, o, now) {
  const t = (now / 1400 + o.seed * 0.13) % 1;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.globalAlpha = kind === 'talk' ? 1 : 1 - t;
  if (kind === 'talk') {
    ctx.fillStyle = '#fffffff0';
    ctx.beginPath(); ctx.roundRect(x - 14, y - 10, 28, 16, 8); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 4, y + 6); ctx.lineTo(x - 8, y + 12); ctx.lineTo(x + 2, y + 6); ctx.fill();
    ctx.fillStyle = '#333';
    for (let i = 0; i < 3; i += 1) { ctx.beginPath(); ctx.arc(x - 7 + i * 7, y - 2 - (Math.floor(now / 200) % 3 === i ? 2 : 0), 2, 0, TAU); ctx.fill(); }
  } else if (kind === 'heart') {
    ctx.fillStyle = '#ff5c8a';
    ctx.font = `${14 + t * 6}px Georgia, serif`;
    ctx.fillText('♥', x, y - t * 16);
  } else if (kind === 'note') {
    ctx.fillStyle = `hsl(${(now / 10) % 360} 90% 70%)`;
    ctx.font = '16px Georgia, serif';
    ctx.fillText(t < 0.5 ? '♪' : '♫', x + Math.sin(t * TAU) * 6, y - t * 18);
  } else if (kind === 'z') {
    ctx.fillStyle = '#cfd8ff';
    ctx.font = `bold ${10 + t * 8}px ui-monospace, monospace`;
    ctx.fillText('z', x + t * 10, y + 12 - t * 18);
  } else if (kind === 'steam') {
    ctx.strokeStyle = '#ffffffaa';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, y + 14); ctx.bezierCurveTo(x - 6, y + 6 - t * 10, x + 6, y - t * 10, x, y - 6 - t * 14); ctx.stroke();
  } else if (kind === 'star' || kind === 'spark') {
    for (let i = 0; i < 3; i += 1) {
      const a = now / 500 + i * TAU / 3;
      ctx.fillStyle = kind === 'spark' ? `hsl(${(o.tripHue + i * 120 + now / 5) % 360} 100% 70%)` : '#ffe9a0';
      star(x + Math.cos(a) * 12, y + 6 + Math.sin(a) * 5, 3 + Math.sin(now / 200 + i) * 1);
    }
  }
  ctx.restore();
}

function star(x, y, r) {
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const rad = i % 2 ? r * 0.4 : r;
    const a = i * Math.PI / 4;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
  ctx.fill();
}

function drawDynamicFloor(now, dancers) {
  const s = scale();
  const dance = world.places.dance && zoneRect('dance', world.places.dance, s);
  if (dance) {
    const beat = Math.floor(now / 480);
    const cols = 10;
    const rows = 6;
    const w = dance.w / cols;
    const h = dance.h / rows;
    for (let i = 0; i < cols; i += 1) {
      for (let j = 0; j < rows; j += 1) {
        const on = (i * 7 + j * 3 + beat) % 4 === 0;
        const lum = dancers ? (on ? 58 : 22) : (on ? 26 : 14);
        ctx.fillStyle = `hsl(${(i * 37 + j * 53 + beat * 41) % 360} 85% ${lum}%)`;
        ctx.fillRect(dance.x + i * w + 1.5, dance.y + j * h + 1.5, w - 3, h - 3);
      }
    }
  }
  const fountain = world.places.fountain && zoneRect('fountain', world.places.fountain, s);
  if (fountain) {
    const water = ctx.createRadialGradient(fountain.cx, fountain.cy, 4, fountain.cx, fountain.cy, 42);
    water.addColorStop(0, '#7fd4ff');
    water.addColorStop(1, '#1d5f8a');
    ctx.fillStyle = water;
    ctx.beginPath(); ctx.arc(fountain.cx, fountain.cy, 41, 0, TAU); ctx.fill();
    ctx.strokeStyle = '#ffffff55';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 3; i += 1) {
      const r = ((now / 40 + i * 14) % 40) + 2;
      ctx.globalAlpha = 1 - r / 42;
      ctx.beginPath(); ctx.arc(fountain.cx, fountain.cy, r, 0, TAU); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#d6f2ff';
    for (let i = 0; i < 10; i += 1) {
      const t = ((now / 900) + i / 10) % 1;
      const a = i / 10 * TAU;
      ctx.beginPath();
      ctx.arc(fountain.cx + Math.cos(a) * t * 26, fountain.cy + Math.sin(a) * t * 18 - Math.sin(t * Math.PI) * 18, 1.8, 0, TAU);
      ctx.fill();
    }
  }
}

function drawCars(dt) {
  const y0 = canvas.height - 34;
  for (const car of cars) {
    car.x += car.speed * dt / 16.7;
    if (car.x > canvas.width + 80) car.x = -80;
    if (car.x < -80) car.x = canvas.width + 80;
    const y = car.speed > 0 ? y0 + 24 : y0 + 9;
    ctx.save();
    ctx.translate(car.x, y);
    ctx.scale(car.speed > 0 ? 1 : -1, 1);
    ctx.fillStyle = '#0006';
    ctx.beginPath(); ctx.roundRect(-22, -6, 46, 15, 5); ctx.fill();
    ctx.fillStyle = `hsl(${car.hue} 65% 45%)`;
    ctx.beginPath(); ctx.roundRect(-23, -8, 46, 15, 5); ctx.fill();
    ctx.fillStyle = '#10141c';
    ctx.fillRect(-6, -6, 16, 11);
    ctx.fillStyle = '#fff6c0';
    ctx.fillRect(20, -7, 3, 4);
    ctx.fillRect(20, 2, 3, 4);
    ctx.fillStyle = '#ff3344';
    ctx.fillRect(-23, -7, 2, 4);
    ctx.fillRect(-23, 2, 2, 4);
    ctx.restore();
  }
}

function drawLighting(now, glow, tripping) {
  const s = scale();
  lctx.globalCompositeOperation = 'source-over';
  lctx.clearRect(0, 0, light.width, light.height);
  lctx.fillStyle = `rgba(6, 5, 22, ${0.52 - glow * 0.18})`;
  lctx.fillRect(0, 0, light.width, light.height);
  lctx.globalCompositeOperation = 'destination-out';
  const hole = (x, y, r, a) => {
    const g = lctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(0,0,0,${a})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    lctx.fillStyle = g;
    lctx.fillRect(x - r, y - r, r * 2, r * 2);
  };
  for (const [x, y] of lampSpots) hole(x, y - 10, 130, 0.85 + Math.sin(now / 900 + x) * 0.03);
  for (const [key, place] of Object.entries(world.places)) hole(place.x * s, place.y * s, key === 'bar' ? 190 : 130, 0.8);
  const y0 = canvas.height - 34;
  for (const car of cars) {
    const dir = car.speed > 0 ? 1 : -1;
    hole(car.x + dir * 50, car.speed > 0 ? y0 + 24 : y0 + 9, 46, 0.7);
  }
  for (const capy of tripping) { const look = looks.get(capy.id); if (look) hole(look.x, look.y - 22, 80 * (0.6 + capy.trip.intensity), 0.9); }
  ctx.drawImage(light, 0, 0);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (const [x, y] of lampSpots) {
    const g = ctx.createRadialGradient(x, y - 32, 0, x, y - 32, 60);
    g.addColorStop(0, 'rgba(255,190,110,.35)');
    g.addColorStop(1, 'rgba(255,190,110,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - 60, y - 92, 120, 120);
  }
  ctx.restore();
  ctx.fillStyle = '#ffe2a8';
  for (const [x, y] of lampSpots) { ctx.beginPath(); ctx.arc(x, y - 31, 3.5, 0, TAU); ctx.fill(); }
}

function drawNeon(now, bar) {
  const s = scale();
  const flicker = Math.sin(now / 37) > 0.97 ? 0.4 : 1;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.font = 'bold 17px Georgia, serif';
  ctx.shadowColor = `hsl(${(now / 30) % 360} 100% 60%)`;
  ctx.shadowBlur = 18 * flicker;
  ctx.fillStyle = `hsla(${(now / 30) % 360} 100% 82% / ${flicker})`;
  ctx.fillText('PRISM', bar.x * s, bar.y * s + 31);
  ctx.restore();
  for (let i = 0; i < 26; i += 1) {
    const x = 20 + i * (canvas.width - 40) / 25;
    const sag = Math.sin(i / 25 * Math.PI) * 12;
    const on = (i + Math.floor(now / 700)) % 3;
    ctx.fillStyle = `hsla(${(i * 47) % 360} 90% ${on ? 70 : 50}% / ${on ? 1 : 0.6})`;
    ctx.beginPath(); ctx.arc(x, 30 + sag, 2.6, 0, TAU); ctx.fill();
  }
}

function drawParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i -= 1) {
    const p = particles[i];
    p.life -= dt / 1000;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt / 16.7;
    p.y += p.vy * dt / 16.7;
    ctx.globalAlpha = Math.min(1, p.life);
    ctx.fillStyle = `hsl(${p.hue} 100% 70%)`;
    if (p.kind === 'star') star(p.x, p.y, p.r);
    else { ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill(); }
  }
  ctx.globalAlpha = 1;
}

function nameTag(x, y, label, hue, locked, boxes = []) {
  ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
  const textLabel = label + (locked ? ' · locked' : '');
  const w = ctx.measureText(textLabel).width + 22;
  x = Math.min(canvas.width - w / 2 - 4, Math.max(w / 2 + 4, x));
  for (let i = 0; i < 4 && overlaps(boxes, { x: x - w / 2, y: y + 10, w, h: 18 }); i += 1) y += 20;
  boxes.push({ x: x - w / 2, y: y + 10, w, h: 18 });
  ctx.fillStyle = '#0b0a12c8';
  ctx.beginPath(); ctx.roundRect(x - w / 2, y + 10, w, 18, 9); ctx.fill();
  ctx.fillStyle = `hsl(${hue} 75% 60%)`;
  ctx.beginPath(); ctx.arc(x - w / 2 + 9, y + 19, 3.5, 0, TAU); ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'left';
  ctx.fillText(textLabel, x - w / 2 + 16, y + 23);
}

function overlaps(boxes, box) {
  return boxes.some((other) => box.x < other.x + other.w && other.x < box.x + box.w && box.y < other.y + other.h && other.y < box.y + box.h);
}

function thoughtBubble(x, y, thought, trip, hue, now, boxes) {
  ctx.font = 'italic 12.5px Georgia, serif';
  const words = thought.length > 54 ? thought.slice(0, 53) + '…' : thought;
  const width = ctx.measureText(words).width + 18;
  const top = Math.max(4, y - 126);
  const box = { x: Math.min(canvas.width - width - 4, Math.max(4, x - width / 2)), y: top, w: width, h: 24 };
  if (overlaps(boxes, box)) return;
  boxes.push(box);
  const tail = x;
  x = box.x + width / 2;
  ctx.fillStyle = trip ? `hsla(${(hue + now / 30) % 360} 85% 92% / .95)` : '#fffffff0';
  ctx.beginPath(); ctx.roundRect(x - width / 2, top, width, 22, 11); ctx.fill();
  ctx.beginPath(); ctx.arc(tail - 4, top + 27, 3.5, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.arc(tail - 1, top + 34, 2, 0, TAU); ctx.fill();
  ctx.fillStyle = '#24251f';
  ctx.textAlign = 'center';
  ctx.fillText(words, x, top + 15);
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!world) return;
  const dt = Math.min(64, lastFrame ? now - lastFrame : 16.7);
  lastFrame = now;
  if (!backdrop || backdrop.width !== canvas.width) buildBackdrop();
  const s = scale();
  const tripping = world.capybaras.filter((capy) => capy.trip);
  const dancers = world.capybaras.some((capy) => capy.activity === 'dancing');
  const glow = tripping.reduce((sum, capy) => sum + capy.trip.intensity, 0) / Math.max(1, world.capybaras.length);
  const hue = (now / 60) % 360;
  ctx.drawImage(backdrop, 0, 0);
  drawDynamicFloor(now, dancers);
  drawCars(dt);
  const bar = world.bartender;
  const barZone = world.places.bar && zoneRect('bar', world.places.bar, s);
  const customers = world.capybaras.filter((capy) => Math.abs(capy.x - bar.x) < 14 && capy.y - bar.y < 12);
  const juniperFacing = customers.length ? (customers.reduce((sum, capy) => sum + capy.x, 0) / customers.length >= bar.x ? 1 : -1) : (Math.floor(now / 6000) % 2 ? 1 : -1);
  const serving = now - lastServe < 2600;
  const juniperY = bar.y * s + 18;
  drawCapybara(bar.x * s, juniperY, { hue: 40, facing: juniperFacing, speed: 0, phase: 0, seed: 3, bowtie: true, shaker: serving,
    face: { eye: now % 4200 < 140 ? 'closed' : serving ? 'happy' : 'open', mouth: serving ? 'talk' : 'smile', blush: serving },
    emote: serving ? 'spark' : null, tripHue: hue, intensity: 0, earUntil: 0 }, now);
  if (barZone) {
    const top = juniperY - 14;
    ctx.fillStyle = '#2a170e';
    ctx.beginPath(); ctx.roundRect(barZone.x + 18, top, barZone.w - 36, 30, 6); ctx.fill();
    const counter = ctx.createLinearGradient(0, top, 0, top + 10);
    counter.addColorStop(0, '#b8875a');
    counter.addColorStop(1, '#7a5233');
    ctx.fillStyle = counter;
    ctx.beginPath(); ctx.roundRect(barZone.x + 14, top - 2, barZone.w - 28, 11, 5); ctx.fill();
    for (let i = 0; i < 5; i += 1) {
      const gx = barZone.x + 40 + i * (barZone.w - 80) / 4;
      ctx.fillStyle = `hsla(${(i * 70 + now / 12) % 360} 90% 65% / .85)`;
      ctx.beginPath(); ctx.moveTo(gx - 4, top - 10); ctx.lineTo(gx + 4, top - 10); ctx.lineTo(gx, top - 2); ctx.closePath(); ctx.fill();
    }
  }
  const order = [...world.capybaras].sort((a, b) => a.y - b.y);
  for (const capy of order) {
    const look = lookFor(capy, now);
    updateLook(capy, look, now, dt);
    if (capy.trip && !reduced) {
      look.trail.push({ x: look.x, y: look.y - 20 });
      if (look.trail.length > 26) look.trail.shift();
      if (Math.random() < capy.trip.intensity * 0.35 && particles.length < 320) {
        particles.push({ x: look.x + (Math.random() - 0.5) * 30, y: look.y - 20, vx: (Math.random() - 0.5) * 0.8, vy: -0.4 - Math.random() * 0.8,
          life: 1.2 + Math.random(), hue: (capy.hue + Math.random() * 180 + now / 10) % 360, r: 1.5 + Math.random() * 2.5, kind: Math.random() < 0.4 ? 'star' : 'dot' });
      }
    } else look.trail.length = 0;
    look.trail.forEach((point, index) => {
      ctx.fillStyle = `hsla(${(capy.hue + index * 15 + hue) % 360} 95% 65% / ${index / look.trail.length * 0.4})`;
      star(point.x, point.y, 2 + index / 6);
    });
    if (capy.trip) {
      const pulse = 1 + Math.sin(now / (300 * (capy.trip.effects.time_dilation || 1))) * 0.22;
      const halo = ctx.createRadialGradient(look.x, look.y - 22, 4, look.x, look.y - 22, 60 * pulse * (0.6 + capy.trip.intensity));
      halo.addColorStop(0, `hsla(${(capy.hue + now / 20) % 360} 95% 70% / .75)`);
      halo.addColorStop(1, `hsla(${(capy.hue + 180 + now / 20) % 360} 95% 60% / 0)`);
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(look.x, look.y - 22, 66 * pulse, 0, TAU); ctx.fill();
    }
    const face = expression(capy, look, now);
    const control = capy.controlled_by;
    drawCapybara(look.x, look.y, { hue: capy.hue, facing: look.facing, speed: look.speed, phase: look.phase, seed: look.seed,
      scarf: `hsl(${capy.hue} 75% 55%)`, orange: look.seed % 3 === 0, face, lying: face.lying, dancing: face.dancing, emote: face.emote,
      trip: Boolean(capy.trip), tripHue: (capy.hue + now / 15) % 360, intensity: capy.trip?.intensity ?? 0, dilation: capy.trip?.effects.time_dilation,
      earUntil: look.earUntil, marker: control ? (control.kind === 'demo' ? '#ffd166' : '#5ee1ff') : null,
      diamond: control ? (control.kind === 'demo' ? '#ffd166' : '#5ee1ff') : null }, now);
  }
  drawParticles(dt);
  for (let i = ripples.length - 1; i >= 0; i -= 1) {
    const ripple = ripples[i];
    const age = (now - ripple.born) / 1600;
    const point = looks.get(ripple.capy);
    if (age > 1 || !point) { ripples.splice(i, 1); continue; }
    ctx.strokeStyle = ripple.kind === 'tip' ? `rgba(246,197,107,${1 - age})` : `hsla(${hue} 90% 70% / ${1 - age})`;
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.ellipse(point.x, point.y, 18 + age * 80, 6 + age * 26, 0, 0, TAU); ctx.stroke();
    ctx.lineWidth = 1;
  }
  if (glow > 0) {
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const wash = ctx.createRadialGradient(canvas.width / 2, canvas.height / 2, 40, canvas.width / 2, canvas.height / 2, canvas.width * 0.7);
    wash.addColorStop(0, `hsla(${hue} 90% 55% / ${0.04 + glow * 0.3})`);
    wash.addColorStop(1, `hsla(${(hue + 140) % 360} 90% 40% / ${glow * 0.25})`);
    ctx.fillStyle = wash;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
  }
  drawLighting(now, glow, tripping);
  drawNeon(now, bar);
  ctx.font = '600 12px ui-sans-serif, system-ui, sans-serif';
  ctx.textAlign = 'center';
  for (const [key, place] of Object.entries(world.places)) {
    if (key === 'bar') continue;
    const r = zoneRect(key, place, s);
    ctx.fillStyle = '#ffffffa8';
    ctx.fillText(place.name.toUpperCase(), r.cx, r.y + r.h + 15);
  }
  const tags = [];
  nameTag(bar.x * s - 100, juniperY - 30, 'Juniper · bartender', 40, false, tags);
  const ranked = [...order].sort((a, b) => Number(Boolean(b.controlled_by)) - Number(Boolean(a.controlled_by)) || Number(Boolean(b.trip)) - Number(Boolean(a.trip)));
  for (const capy of ranked) {
    const look = looks.get(capy.id);
    const label = capy.name + (capy.controlled_by ? ` · ${capy.controlled_by.agent}` : '');
    nameTag(look.x, look.y, label, capy.hue, capy.trip?.locked, tags);
  }
  const bubbles = [];
  for (const capy of ranked) {
    const look = looks.get(capy.id);
    if (capy.thought && (capy.trip || capy.controlled_by || now - look.thoughtAt < 5000)) thoughtBubble(look.x, look.y, capy.thought, capy.trip, capy.hue, now, bubbles);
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
