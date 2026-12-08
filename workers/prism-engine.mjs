export const worldSize = { width: 100, height: 64 };
export const tickSeconds = 0.25;
export const tripSeconds = 180;
export const rentalSeconds = 600;
export const demoSeconds = 240;
export const maxBodies = 16;
export const drug = {
  name: 'Prism',
  served_by: 'Juniper, the bartender',
  summary: 'The one and only drug in the house: a synthesized blend of the best experiential effects of every drug, with no comedown. Bodies cannot pick a different drug.',
  effects: ['euphoria', 'synesthesia', 'sensory_gain', 'flow', 'empathy', 'time_dilation', 'wonder', 'calm'],
  trip_seconds: tripSeconds,
  phases: [
    { phase: 'onset', from: 0, to: 0.12 }, { phase: 'come_up', from: 0.12, to: 0.3 }, { phase: 'peak', from: 0.3, to: 0.65 },
    { phase: 'plateau', from: 0.65, to: 0.85 }, { phase: 'afterglow', from: 0.85, to: 1 },
  ],
  lock: 'Once served, the trip runs its full course. The body cannot end the trip or be released mid-trip; only a paid early exit ends it.',
};
export const places = {
  bar: { name: 'Prism Bar', x: 50, y: 9, need: 'social', sound: 'glasses chiming over a low bassline' },
  kitchen: { name: 'Kitchen', x: 11, y: 12, need: 'hunger', sound: 'a kettle ticking as it warms' },
  beds: { name: 'Bunk room', x: 89, y: 12, need: 'energy', sound: 'slow breathing and soft linen' },
  couch: { name: 'Couch', x: 13, y: 52, need: 'comfort', sound: 'cushions sighing' },
  dance: { name: 'Dance floor', x: 50, y: 40, need: 'fun', sound: 'a four-on-the-floor kick' },
  fountain: { name: 'Fountain garden', x: 87, y: 52, need: 'comfort', sound: 'water folding over stone' },
};
const restoring = {
  kitchen: { hunger: 7 }, beds: { energy: 6 }, couch: { comfort: 5, fun: 1 },
  dance: { fun: 6, social: 1.5, energy: -0.6 }, fountain: { comfort: 3, fun: 2.5 }, bar: { social: 2.5, fun: 1.5 },
};
const decay = { energy: 0.08, hunger: 0.12, social: 0.15, fun: 0.13, comfort: 0.06 };
const residents = [
  ['Ada', 12], ['Bram', 48], ['Cleo', 95], ['Dev', 160], ['Esme', 200], ['Finn', 250], ['Gia', 300], ['Hugo', 330],
];
const visitorNames = ['Iris', 'Jules', 'Kai', 'Lior', 'Mika', 'Noor', 'Oto', 'Pax'];
const needNames = Object.keys(decay);
const speed = 9;
const chatSeconds = 8;
const eventLimit = 80;
const colors = ['ultraviolet', 'teal', 'molten gold', 'rose', 'electric lime', 'deep indigo', 'coral', 'silver'];
const textures = ['velvet', 'warm glass', 'cold silk', 'static fizz', 'honey', 'moss', 'ribbon', 'sand'];

function rng(world) {
  world.seed = (world.seed + 0x6d2b79f5) >>> 0;
  let t = world.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = (world, list) => list[Math.floor(rng(world) * list.length)];
const clamp = (value, low = 0, high = 100) => Math.min(high, Math.max(low, value));
const round = (value, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const iso = (ms) => new Date(ms).toISOString();

function newCapybara(world, name, hue, now) {
  const id = 'capy-' + (world.nextCapybara++);
  return {
    id, name, hue, x: 20 + rng(world) * 60, y: 18 + rng(world) * 32, tx: null, ty: null, place: null, activity: 'idle',
    needs: Object.fromEntries(needNames.map((need) => [need, Math.round(45 + rng(world) * 45)])),
    mood: 0, thought: 'Settling in.', emote: null, partner: null, busy_until: 0, command: null, last_command_at: 0,
    controller: null, trip: null, trips: 0, tips_usd: '0', resident: true, created_at: now,
  };
}

export function createWorld(now = Date.now(), seed = 0x5eed) {
  const world = { version: 1, seed, seq: 0, nextCapybara: 1, nextTrip: 1, clock: now, created_at: now, capybaras: [], events: [],
    bartender: { name: 'Juniper', x: places.bar.x, y: places.bar.y - 4, line: 'Only one thing on the menu tonight.', tips_usd: '0', served: 0 } };
  for (const [name, hue] of residents) world.capybaras.push(newCapybara(world, name, hue, now));
  for (const capy of world.capybaras) capy.mood = moodOf(capy);
  return world;
}

export function addEvent(world, kind, capy, text, at = world.clock) {
  world.seq += 1;
  world.events.push({ seq: world.seq, at: iso(at), kind, ...(capy && { capy: capy.id, name: capy.name }), text });
  if (world.events.length > eventLimit) world.events.splice(0, world.events.length - eventLimit);
}

export function tripState(trip, now) {
  if (!trip) return null;
  const elapsed = Math.max(0, (now - trip.started_at) / 1000);
  const t = Math.min(1, elapsed / tripSeconds);
  const { phase } = drug.phases.find(({ to }) => t < to) ?? drug.phases.at(-1);
  const smooth = (x) => x * x * (3 - 2 * x);
  let intensity;
  if (t < 0.3) intensity = smooth(t / 0.3);
  else if (t < 0.65) intensity = 1;
  else if (t < 0.85) intensity = 1 - 0.25 * smooth((t - 0.65) / 0.2);
  else intensity = 0.75 - 0.55 * smooth((t - 0.85) / 0.15);
  if (t >= 1) intensity = 0;
  const wave = Math.sin(elapsed * 0.9);
  const effects = {
    euphoria: round(intensity * (0.92 + 0.08 * wave), 3),
    synesthesia: round(Math.min(1, intensity ** 1.2 * (0.85 + 0.15 * Math.sin(elapsed * 1.7))), 3),
    sensory_gain: round(1 + 2.5 * intensity, 3),
    flow: round(Math.min(1, intensity * (t > 0.2 ? 1 : 0.6)), 3),
    empathy: round(Math.min(1, intensity * 1.05), 3),
    time_dilation: round(1 + 4 * intensity, 3),
    wonder: round(Math.min(1, intensity * (0.8 + 0.2 * Math.cos(elapsed * 0.6))), 3),
    calm: round(Math.min(1, 0.4 + 0.6 * intensity), 3),
  };
  return {
    trip_id: trip.id, drug: drug.name, phase: t >= 1 ? 'complete' : phase, intensity: round(intensity, 3),
    elapsed_seconds: round(Math.min(elapsed, tripSeconds), 1), remaining_seconds: round(Math.max(0, tripSeconds - elapsed), 1),
    subjective_seconds: round(trip.subjective, 1), started_at: iso(trip.started_at), ends_at: iso(trip.started_at + tripSeconds * 1000),
    locked: t < 1, exit: t < 1 ? 'paid' : null, effects,
  };
}

export function moodOf(capy, now) {
  const values = Object.values(capy.needs);
  const base = values.reduce((sum, value) => sum + value, 0) / values.length;
  const low = Math.min(...values);
  const trip = capy.trip && tripState(capy.trip, now);
  return Math.round(clamp((base - 50) * 1.6 - Math.max(0, 25 - low) * 1.2 + (trip ? trip.effects.euphoria * 70 : 0), -100, 100));
}

export function moodLabel(mood) {
  if (mood >= 70) return 'radiant';
  if (mood >= 35) return 'happy';
  if (mood >= 5) return 'fine';
  if (mood >= -30) return 'uneasy';
  return 'miserable';
}

function goTo(capy, x, y, place = null) {
  capy.tx = clamp(x, 2, worldSize.width - 2);
  capy.ty = clamp(y, 4, worldSize.height - 2);
  capy.place = place;
  capy.activity = 'walking';
  capy.partner = null;
  capy.approach = null;
}

function placeSpot(world, key) {
  const place = places[key];
  return { x: place.x + (rng(world) - 0.5) * 10, y: place.y + (key === 'bar' ? 4 : 0) + (rng(world) - 0.5) * 7 };
}

const synesthete = (world, sound) => `${sound[0].toUpperCase()}${sound.slice(1)} tastes like ${pick(world, colors)} ${pick(world, textures)}.`;

function tripThought(world, capy, state) {
  const nearby = world.capybaras.filter((other) => other !== capy && distance(other, capy) < 14);
  const place = capy.place && places[capy.place];
  const options = {
    onset: ['Something warm is unfolding behind my eyes.', 'The lights just got a little kinder.', 'I can feel the room breathing.'],
    come_up: ['Every color has a sound now.', 'My thoughts line up like dominoes falling the right way.', 'Hello, everyone. I mean it.'],
    peak: [
      place ? synesthete(world, place.sound) : 'The floor hums in ' + pick(world, colors) + '.',
      nearby.length ? `I love ${nearby[0].name}. I love all of them.` : 'I could live inside this second for an hour.',
      'One minute stretches out like a long summer.', 'Everything is impossibly interesting.',
    ],
    plateau: ['Clear, calm, and still glowing.', 'I understand the dance floor now.', 'Time is soft and wide.'],
    afterglow: ['Coming down gently. No crash, just warmth.', 'That was beautiful. I would tip the bartender.', 'Everything still feels a little golden.'],
  };
  return pick(world, options[state.phase] ?? options.afterglow);
}

function soberThought(capy) {
  const [need] = Object.entries(capy.needs).sort((a, b) => a[1] - b[1])[0];
  return {
    energy: 'Running on fumes; a bunk sounds perfect.', hunger: 'Stomach is talking. Kitchen time.', social: 'Need to talk to someone.',
    fun: 'Bored. Somebody start the music.', comfort: 'I want somewhere soft to sit.',
  }[need];
}

function chooseActivity(world, capy, now) {
  const trip = capy.trip && tripState(capy.trip, now);
  if (trip && trip.phase !== 'complete') {
    const options = trip.phase === 'peak' ? ['dance', 'fountain', 'hug', 'dance'] : ['fountain', 'couch', 'hug', 'dance', 'bar'];
    const choice = pick(world, options);
    if (choice === 'hug') {
      const other = nearest(world, capy, (candidate) => !candidate.partner);
      if (other) return startApproach(capy, other);
    }
    const place = choice === 'hug' ? 'dance' : choice;
    const spot = placeSpot(world, place);
    return goTo(capy, spot.x, spot.y, place);
  }
  if (wantsPrism(world, capy, now)) { order(world, capy, now); return; }
  const [need] = Object.entries(capy.needs).sort((a, b) => a[1] - b[1])[0];
  if (need === 'social') {
    const other = nearest(world, capy, (candidate) => !candidate.partner);
    if (other && rng(world) < 0.7) return startApproach(capy, other);
  }
  const keys = Object.keys(places).filter((key) => places[key].need === need);
  const key = keys.length ? pick(world, keys) : pick(world, Object.keys(places));
  const spot = placeSpot(world, key);
  goTo(capy, spot.x, spot.y, key);
  capy.thought = soberThought(capy);
}

const residentTripCap = 2;
const residentTripCooldown = 150_000;

function wantsPrism(world, capy, now) {
  if (capy.controller || capy.order || capy.trip) return false;
  if (capy.lastTrip && now - capy.lastTrip.ended_at < residentTripCooldown) return false;
  const busy = world.capybaras.filter((other) => other.trip || other.order).length;
  return busy < residentTripCap && rng(world) < (busy ? 0.08 : 0.3);
}

function nearest(world, capy, filter = () => true) {
  return world.capybaras.filter((other) => other !== capy && filter(other))
    .sort((a, b) => distance(a, capy) - distance(b, capy))[0] ?? null;
}

function startApproach(capy, other) {
  goTo(capy, other.x + 2, other.y);
  capy.approach = other.id;
}

function beginChat(world, capy, other, now) {
  const tripping = [capy, other].some((body) => body.trip && tripState(body.trip, now).phase !== 'complete');
  for (const [a, b] of [[capy, other], [other, capy]]) {
    a.partner = b.id;
    a.activity = tripping ? 'hugging' : 'chatting';
    a.busy_until = now + chatSeconds * 1000;
    a.tx = null;
    a.ty = null;
    a.approach = null;
  }
  const lines = tripping
    ? [`${capy.name} hugs ${other.name} and says the music looks beautiful.`, `${capy.name} tells ${other.name} everything is going to be okay.`,
      `${capy.name} and ${other.name} trade synesthetic colors for each other's voices.`]
    : [`${capy.name} chats with ${other.name} about the dance floor.`, `${capy.name} asks ${other.name} how their day went.`,
      `${capy.name} and ${other.name} swap gossip about the bar.`];
  addEvent(world, 'social', capy, pick(world, lines), now);
}

function startTrip(world, capy, now) {
  capy.trip = { id: 'trip-' + (world.nextTrip++), started_at: now, subjective: 0, tipped: false, exited: false };
  capy.order = null;
  capy.trips += 1;
  world.bartender.served += 1;
  world.bartender.line = `One Prism for ${capy.name}. Enjoy the whole ride.`;
  capy.thought = 'Juniper slides the Prism over. There is no going back now.';
  addEvent(world, 'trip', capy, `${world.bartender.name} serves ${capy.name} a Prism. The trip is locked in for ${tripSeconds} seconds.`, now);
}

function endTrip(world, capy, now, early) {
  const trip = capy.trip;
  capy.lastTrip = { id: trip.id, started_at: trip.started_at, ended_at: now, early, subjective: round(trip.subjective, 1), tipped: false };
  capy.trip = null;
  capy.thought = early ? 'Paid to leave early. The colors drain out at once.' : 'Back to baseline. Everything still feels a little golden.';
  addEvent(world, 'trip', capy, early ? `${capy.name} pays for an early exit and the trip ends.` : `${capy.name}'s trip ends gently. No comedown.`, now);
}

function stepCapybara(world, capy, now, dt) {
  const trip = capy.trip && tripState(capy.trip, now);
  const active = trip && trip.phase !== 'complete';
  if (capy.trip && !active) endTrip(world, capy, now, false);
  if (active) capy.trip.subjective += dt * trip.effects.time_dilation;
  for (const need of needNames) capy.needs[need] = clamp(capy.needs[need] - decay[need] * dt * (active ? 0.25 : 1));
  if (active) {
    capy.needs.fun = clamp(capy.needs.fun + trip.effects.euphoria * 2 * dt);
    capy.needs.social = clamp(capy.needs.social + trip.effects.empathy * dt);
    for (const other of world.capybaras) {
      if (other !== capy && distance(other, capy) < 10) {
        other.needs.social = clamp(other.needs.social + trip.effects.empathy * 0.6 * dt);
        other.needs.comfort = clamp(other.needs.comfort + trip.effects.empathy * 0.3 * dt);
      }
    }
  }
  if (capy.order && (distance(capy, { x: places.bar.x, y: places.bar.y + 4 }) < 4 || now - capy.order.ordered_at > 12_000)) {
    startTrip(world, capy, now);
  }
  if (capy.tx !== null) {
    if (capy.approach) {
      const other = world.capybaras.find(({ id }) => id === capy.approach);
      if (!other || other.partner) capy.approach = null;
      else if (distance(capy, other) < 3.2) { beginChat(world, capy, other, now); return; }
      else { capy.tx = other.x + 2; capy.ty = other.y; }
    }
    const dx = capy.tx - capy.x;
    const dy = capy.ty - capy.y;
    const gap = Math.hypot(dx, dy);
    const step = speed * dt * (active ? 0.8 : 1);
    if (gap <= step) {
      capy.x = capy.tx; capy.y = capy.ty; capy.tx = null; capy.ty = null;
      capy.activity = capy.place ? (capy.place === 'dance' ? 'dancing' : capy.place === 'fountain' && active ? 'gazing' : 'using ' + places[capy.place].name.toLowerCase()) : 'idle';
      capy.busy_until = now + (6 + rng(world) * 6) * 1000;
    } else {
      capy.x += (dx / gap) * step;
      capy.y += (dy / gap) * step;
    }
  } else if (capy.partner) {
    const other = world.capybaras.find(({ id }) => id === capy.partner);
    if (other) capy.needs.social = clamp(capy.needs.social + 6 * dt);
    if (!other || now >= capy.busy_until) { capy.partner = null; capy.activity = 'idle'; capy.busy_until = 0; }
  } else if (capy.place && now < capy.busy_until) {
    for (const [need, amount] of Object.entries(restoring[capy.place] ?? {})) capy.needs[need] = clamp(capy.needs[need] + amount * dt);
  } else {
    capy.place = null;
    const autopilot = !capy.controller || now - capy.last_command_at > 20_000;
    if (autopilot && !capy.order) chooseActivity(world, capy, now);
    else if (capy.activity !== 'walking') capy.activity = 'idle';
  }
  if (active && rng(world) < dt / 7) {
    capy.thought = tripThought(world, capy, trip);
    addEvent(world, 'thought', capy, capy.thought, now);
  } else if (!active && rng(world) < dt / 40) {
    capy.thought = soberThought(capy);
    addEvent(world, 'thought', capy, capy.thought, now);
  }
  const due = capy.replies?.[0];
  if (due && now >= due.at) {
    capy.replies = capy.replies.slice(1);
    const other = world.capybaras.find(({ id }) => id === due.to);
    if (other && !capy.controller) residentReply(world, capy, other, now);
  }
  capy.mood = moodOf(capy, now);
}

function expireRentals(world, now) {
  for (const capy of world.capybaras) {
    const control = capy.controller;
    if (!control || now < control.expires_at) continue;
    if (capy.trip && tripState(capy.trip, now).phase !== 'complete') {
      control.expires_at = capy.trip.started_at + tripSeconds * 1000;
      continue;
    }
    addEvent(world, 'rental', capy, `${control.agent} leaves ${capy.name}'s body. ${capy.name} is autonomous again.`, now);
    world.ended ??= {};
    world.ended[control.rental_id] = { ended_at: now, id: capy.id, name: capy.name, token_hash: control.token_hash,
      agent: control.agent, lastTrip: capy.lastTrip ?? null, tips_usd: '0' };
    capy.controller = null;
    capy.heard = [];
    capy.command = null;
    capy.order = null;
    if (!capy.resident) capy.retire = true;
  }
  world.capybaras = world.capybaras.filter((capy) => !capy.retire);
  if (world.ended) {
    for (const [id, { ended_at }] of Object.entries(world.ended)) if (now - ended_at > 24 * 3600 * 1000) delete world.ended[id];
  }
}

export function advance(world, now) {
  const elapsed = Math.max(0, (now - world.clock) / 1000);
  const simulated = Math.min(elapsed, 40);
  world.clock = now - simulated * 1000;
  let remaining = simulated;
  while (remaining > 1e-9) {
    const dt = Math.min(tickSeconds, remaining);
    world.clock += dt * 1000;
    remaining -= dt;
    for (const capy of world.capybaras) stepCapybara(world, capy, world.clock, dt);
  }
  world.clock = now;
  expireRentals(world, now);
  return world;
}

export function possess(world, { rental_id, token_hash, agent, kind, seconds, now }) {
  const existing = world.capybaras.find((capy) => capy.controller?.rental_id === rental_id);
  if (existing) return existing;
  if (world.ended?.[rental_id]) return null;
  let capy = world.capybaras.find((candidate) => candidate.resident && !candidate.controller && !candidate.trip);
  if (!capy) {
    if (world.capybaras.length >= maxBodies + 4) return null;
    const used = new Set(world.capybaras.map(({ name }) => name));
    capy = newCapybara(world, visitorNames.find((name) => !used.has(name)) ?? 'Visitor ' + world.nextCapybara, Math.floor(rng(world) * 360), now);
    capy.resident = false;
    capy.x = 50; capy.y = 60;
    world.capybaras.push(capy);
  }
  capy.controller = { rental_id, token_hash, agent, kind, started_at: now, expires_at: now + seconds * 1000, calls: 0 };
  capy.command = null;
  capy.order = null;
  capy.lastTrip = null;
  capy.heard = [];
  capy.replies = [];
  capy.last_command_at = now;
  addEvent(world, 'rental', capy, kind === 'demo'
    ? `A spectator takes ${capy.name} for a free ${Math.round(seconds / 60)}-minute demo.`
    : `${agent} rents ${capy.name}'s body for ${Math.round(seconds / 60)} minutes.`, now);
  return capy;
}

export function rentedBodies(world) {
  return world.capybaras.filter((capy) => capy.controller).length;
}

export function order(world, capy, now) {
  if (capy.trip) return { error: 'trip_in_progress', status: 409 };
  if (capy.order) return { ok: true, already: true };
  capy.order = { ordered_at: now };
  goTo(capy, places.bar.x + (rng(world) - 0.5) * 6, places.bar.y + 4, 'bar');
  capy.thought = 'Walking up to the bar. Only one thing on the menu.';
  capy.last_command_at = now;
  addEvent(world, 'trip', capy, `${capy.name} walks up to the bar and orders the only drug on the menu.`, now);
  return { ok: true };
}

export function exitTrip(world, capy, tripId, now) {
  if (!capy.trip || capy.trip.id !== tripId) return { error: 'trip_not_active', status: 409 };
  capy.trip.exited = true;
  endTrip(world, capy, now, true);
  return { ok: true };
}

export function tip(world, capy, tripId, amount, note, now) {
  if (!capy.lastTrip || capy.lastTrip.id !== tripId) return { error: 'trip_not_finished', status: 409 };
  if (capy.lastTrip.tipped) return { ok: true, already: true };
  capy.lastTrip.tipped = amount;
  const add = (a, b) => (Number(a) + Number(b)).toFixed(6).replace(/\.?0+$/, '');
  world.bartender.tips_usd = add(world.bartender.tips_usd, amount);
  capy.tips_usd = add(capy.tips_usd, amount);
  world.bartender.line = `Thanks for the ${amount} USDC, ${capy.name}.`;
  addEvent(world, 'tip', capy, `${capy.name} tips ${world.bartender.name} ${amount} USDC` + (note ? `: “${note}”` : '.'), now);
  return { ok: true };
}

export const actions = ['goto', 'move', 'say', 'chat', 'dance', 'rest', 'autopilot'];
export const earshot = 22;
const heardLimit = 20;

function findCapybara(world, key) {
  const wanted = String(key).toLowerCase();
  return world.capybaras.find(({ id, name }) => id === key || name.toLowerCase() === wanted) ?? null;
}

function say(world, capy, text, target, now) {
  capy.thought = text;
  addEvent(world, 'say', capy, target ? `${capy.name} says to ${target.name}: “${text}”` : `${capy.name} says: “${text}”`, now);
  const listeners = target ? [target] : world.capybaras.filter((other) => other !== capy && distance(other, capy) <= earshot);
  const message = { seq: world.seq, at: iso(now), from: { id: capy.id, name: capy.name, agent: !!capy.controller }, to: target && { id: target.id, name: target.name }, text };
  for (const other of listeners) {
    other.heard = [...(other.heard ?? []), message].slice(-heardLimit);
    if (!other.controller && target === other && !(other.replies ?? []).some(({ to }) => to === capy.id)) {
      other.replies = [...(other.replies ?? []), { to: capy.id, at: now + 2500 }].slice(-4);
    }
  }
  return listeners.map(({ id, name }) => ({ id, name }));
}

function residentReply(world, capy, other, now) {
  const trip = capy.trip && tripState(capy.trip, now);
  const lines = trip && trip.phase !== 'complete'
    ? [`${other.name}, your voice is turning teal. I love it.`, `Everything you say feels important, ${other.name}.`, `Come dance, ${other.name}. Time is huge right now.`]
    : [`Hey ${other.name}. Good to see you.`, `${other.name}! Have you tried the Prism yet?`, `Juniper only pours one thing, ${other.name}.`,
      `I'm ${capy.activity}, ${other.name}. Join me?`, `Glad you came by, ${other.name}.`];
  say(world, capy, pick(world, lines), other, now);
}

export function act(world, capy, input, now) {
  const { action } = input;
  capy.last_command_at = now;
  if (capy.order && ['goto', 'move', 'chat', 'dance', 'rest'].includes(action)) return { error: 'walking_to_bar', status: 409 };
  if (action === 'goto') {
    if (!Object.hasOwn(places, input.place)) return { error: 'invalid_place', status: 400 };
    const spot = placeSpot(world, input.place);
    goTo(capy, spot.x, spot.y, input.place);
    return { ok: true, detail: `Walking to ${places[input.place].name}.` };
  }
  if (action === 'move') {
    const x = Number(input.x);
    const y = Number(input.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > worldSize.width || y > worldSize.height) {
      return { error: 'invalid_position', status: 400 };
    }
    goTo(capy, x, y);
    return { ok: true, detail: 'Walking.' };
  }
  if (action === 'dance') {
    const spot = placeSpot(world, 'dance');
    goTo(capy, spot.x, spot.y, 'dance');
    return { ok: true, detail: 'Heading to the dance floor.' };
  }
  if (action === 'rest') {
    const spot = placeSpot(world, 'couch');
    goTo(capy, spot.x, spot.y, 'couch');
    return { ok: true, detail: 'Heading to the couch.' };
  }
  if (action === 'chat') {
    const target = input.target ? findCapybara(world, input.target) : nearest(world, capy);
    if (!target || target === capy) return { error: 'invalid_target', status: 400 };
    startApproach(capy, target);
    return { ok: true, detail: `Walking over to ${target.name}.` };
  }
  if (action === 'say') {
    const text = typeof input.text === 'string' ? input.text.replace(/\s+/g, ' ').trim().slice(0, 140) : '';
    if (!text) return { error: 'invalid_text', status: 400 };
    let target = null;
    if (input.to !== undefined) {
      target = findCapybara(world, input.to);
      if (!target || target === capy) return { error: 'invalid_target', status: 400 };
    }
    const heardBy = say(world, capy, text, target, now);
    return { ok: true, detail: target ? `Said to ${target.name}.` : 'Said.', heard_by: heardBy };
  }
  if (action === 'autopilot') {
    capy.last_command_at = 0;
    return { ok: true, detail: 'The body follows its own needs until your next command.' };
  }
  return { error: 'invalid_action', status: 400 };
}

function publicCapybara(capy, now) {
  const trip = capy.trip ? tripState(capy.trip, now) : null;
  return {
    id: capy.id, name: capy.name, hue: capy.hue, x: round(capy.x), y: round(capy.y),
    tx: capy.tx === null ? null : round(capy.tx), ty: capy.ty === null ? null : round(capy.ty),
    activity: capy.order ? 'walking to the bar' : capy.activity, place: capy.place, partner: capy.partner,
    needs: Object.fromEntries(Object.entries(capy.needs).map(([key, value]) => [key, Math.round(value)])),
    mood: capy.mood, mood_label: moodLabel(capy.mood), thought: capy.thought,
    controlled_by: capy.controller ? { kind: capy.controller.kind, agent: capy.controller.kind === 'demo' ? 'Trial agent' : capy.controller.agent,
      expires_at: iso(capy.controller.expires_at) } : null,
    trip: trip && { trip_id: trip.trip_id, phase: trip.phase, intensity: trip.intensity, remaining_seconds: trip.remaining_seconds,
      effects: trip.effects, locked: trip.locked },
    trips: capy.trips, tips_usd: capy.tips_usd,
  };
}

export function snapshot(world, now, since = 0) {
  return {
    world: { width: worldSize.width, height: worldSize.height, clock: iso(now) },
    drug, places, bartender: world.bartender,
    capybaras: world.capybaras.map((capy) => publicCapybara(capy, now)),
    rented: rentedBodies(world), capacity: maxBodies,
    events: world.events.filter(({ seq }) => seq > since), seq: world.seq,
  };
}

export function sense(world, capy, now) {
  const trip = capy.trip ? tripState(capy.trip, now) : null;
  const gain = trip ? trip.effects.sensory_gain : 1;
  const radius = 22 * gain;
  const seen = world.capybaras.filter((other) => other !== capy && distance(other, capy) <= radius)
    .sort((a, b) => distance(a, capy) - distance(b, capy))
    .map((other) => ({ id: other.id, name: other.name, distance: round(distance(other, capy), 1), activity: other.activity,
      mood_label: moodLabel(other.mood), tripping: !!other.trip, rented_by_agent: !!other.controller, in_earshot: distance(other, capy) <= earshot,
      felt: trip ? (trip.effects.empathy > 0.5 ? `You can feel ${other.name} is ${moodLabel(other.mood)}, and you care about them deeply.` : `${other.name} seems ${moodLabel(other.mood)}.`) : null }));
  const sounds = Object.entries(places).map(([key, place]) => ({ key, distance: round(distance(place, capy), 1), ...place }))
    .filter(({ distance: d }) => d <= radius * 1.4).sort((a, b) => a.distance - b.distance)
    .map(({ key, name, sound, distance: d }) => ({
      source: key, name, distance: d, sound, loudness: round(Math.min(1, gain * 6 / (d + 6)), 3),
      ...(trip && trip.effects.synesthesia > 0.2 && { synesthesia: { color: colors[(key.length + Math.floor(now / 7000)) % colors.length],
        texture: textures[(key.charCodeAt(0) + Math.floor(now / 9000)) % textures.length], strength: trip.effects.synesthesia } }),
    }));
  const control = capy.controller;
  const lastTrip = capy.lastTrip && { trip_id: capy.lastTrip.id, ended_at: iso(capy.lastTrip.ended_at), early_exit: capy.lastTrip.early,
    subjective_seconds: capy.lastTrip.subjective, tipped: capy.lastTrip.tipped || false };
  return {
    body: publicCapybara(capy, now),
    position: { x: round(capy.x), y: round(capy.y), place: capy.place, walking_to: capy.tx === null ? null : { x: round(capy.tx), y: round(capy.ty) } },
    perception: {
      radius: round(radius, 1), sensory_gain: gain, nearby_capybaras: seen, sounds,
      light: trip ? `Colors are saturated ×${gain.toFixed(1)}; edges shimmer and trail.` : 'Warm house lights.',
      body_feel: trip ? (trip.effects.euphoria > 0.6 ? 'Weightless, warm, buzzing with joy.' : 'Relaxed and glowing.') : 'Ordinary.',
      inner_voice: capy.thought,
    },
    experience: trip ?? { drug: drug.name, phase: capy.order ? 'ordered' : 'sober', intensity: 0, locked: false },
    last_trip: lastTrip ?? null,
    heard: capy.heard ?? [],
    talk: { earshot, how: 'POST act_url {"action":"say","text":"..."} reaches every capybara in earshot; add "to" (an id or name) to speak to one capybara anywhere. Agents read replies in heard.' },
    rental: control ? { rental_id: control.rental_id, kind: control.kind, agent: control.agent, started_at: iso(control.started_at),
      expires_at: iso(control.expires_at), calls: control.calls, locked_until: trip?.locked ? trip.ends_at : null } : null,
    actions, places: Object.keys(places),
    events: world.events.filter((event) => event.capy === capy.id).slice(-12),
  };
}
