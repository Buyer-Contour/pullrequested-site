import * as THREE from './vendor/three.bundle.js';

const { GLTFLoader, RGBELoader, EffectComposer, RenderPass, UnrealBloomPass, ShaderPass, OutputPass } = THREE;
const $ = (id) => document.getElementById(id);
const canvas = $('world');
const labels = $('world-labels');
const casinoLink = $('casino-scene-link');
const casinoX = -4.45;
const casinoZ = -4.15;
const effectNames = ['euphoria', 'synesthesia', 'sensory_gain', 'flow', 'empathy', 'time_dilation', 'wonder', 'calm'];
const effectMax = { sensory_gain: 3.5, time_dilation: 5 };
const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const ASSETS = '/prism-bar/assets/';
const SPRITES = ['stand', 'graze', 'graze2', 'graze3', 'sit', 'sit2', 'lie', 'bliss', 'rest', 'sleep', 'curl'];
const poseWidth = { stand: 1.6, graze: 1.65, graze2: 1.65, graze3: 1.6, sit: 1.12, sit2: 1.25, lie: 1.42, bliss: 1.6, rest: 1.7, sleep: 1.75, curl: 1.12 };
const furs = [[0.62, 0.42, 0.26], [0.52, 0.34, 0.2], [0.7, 0.52, 0.34], [0.45, 0.3, 0.19], [0.66, 0.48, 0.3], [0.58, 0.4, 0.27], [0.74, 0.58, 0.4], [0.5, 0.36, 0.25]];
const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const text = (el, value) => { if (el && el.textContent !== value) el.textContent = value; };
const toX = (x) => (x - 50) * 0.17;
const toZ = (y) => (y - 32) * 0.17;
const hashOf = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

let world = null;
let seq = 0;
let failures = 0;
const bursts = [];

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
    text($('world-status'), `${canvas.classList.contains('no-webgl') ? 'Live (3D view unavailable)' : 'Live'} · ${next.capybaras.length} capybaras · ${tripping} on Prism · ${next.rented}/${next.capacity} bodies rented`);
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
  if (['serve', 'trip', 'tip', 'exit'].includes(event.kind) && event.capy) bursts.push({ capy: event.capy, born: performance.now(), kind: event.kind });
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
  renderSpotlight(capybaras);
}

let spotId = null;
function renderSpotlight(capybaras) {
  const trippers = capybaras.filter((capy) => capy.trip).sort((a, b) => b.trip.intensity - a.trip.intensity);
  const current = capybaras.find((capy) => capy.id === spotId);
  const pick = (current?.trip && current) || trippers[0] || current || capybaras.find((capy) => capy.controlled_by) || capybaras[0];
  if (!pick) return;
  spotId = pick.id;
  text($('spot-name'), pick.trip ? `${pick.name} is on Prism` : `Watching ${pick.name}`);
  text($('spot-meta'), `${pick.controlled_by ? 'Rented by ' + pick.controlled_by.agent : 'Resident, living on its own'} · ${pick.activity} · ${pick.mood_label}`);
  const trip = pick.trip;
  const ordered = pick.activity === 'walking to the bar';
  text($('trip-phase'), trip ? `${trip.phase.replace('_', ' ')} · ${trip.remaining_seconds}s left`
    : ordered ? 'ordered · Juniper is pouring' : 'sober · meters fill once Juniper serves a Prism');
  text($('trip-lock'), trip?.locked ? 'locked 🔒' : '');
  $('trip-fill').style.width = trip ? `${Math.round((1 - trip.remaining_seconds / 180) * 100)}%` : '0%';
  const effects = $('effects');
  effects.replaceChildren(...effectNames.flatMap((name) => {
    const dt = document.createElement('dt');
    text(dt, name.replace('_', ' '));
    const dd = document.createElement('dd');
    const bar = document.createElement('span');
    const value = trip ? trip.effects[name] : 0;
    const max = effectMax[name] ?? 1;
    const floor = effectMax[name] ? 1 : 0;
    bar.style.width = `${Math.max(0, Math.min(100, ((value - floor) / (max - floor)) * 100))}%`;
    dd.append(bar);
    return [dt, dd];
  }));
  text($('inner-voice'), pick.thought ? `“${pick.thought}”` : '');
}

// ---------- photoreal scene ----------

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
} catch {
  renderer = null;
}

const rigs = new Map();
const textures = {};
const manifest = {};
let juniper = null;

if (renderer) {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
}

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x07060c);
scene.fog = new THREE.FogExp2(0x0b0912, 0.022);
const camera = new THREE.PerspectiveCamera(42, 100 / 64, 0.1, 120);
const cameraHome = new THREE.Vector3(0, 9.2, 12.6);
const cameraTarget = new THREE.Vector3(0, 0.9, -1.6);
camera.position.copy(cameraHome);
camera.lookAt(cameraTarget);

const texLoader = new THREE.TextureLoader();
const gltfLoader = new GLTFLoader();
const anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 1;

function surface(name, repeat, { rough = 1, color = 0xffffff, arm = false } = {}) {
  const load = (kind, srgb) => {
    const t = texLoader.load(`${ASSETS}surfaces/${name}/${kind}.jpg`);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat[0], repeat[1]);
    t.anisotropy = anisotropy;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return new THREE.MeshStandardMaterial({
    map: load('diff', true), normalMap: load('nor_gl'), roughnessMap: load(arm ? 'arm' : 'rough'),
    roughness: rough, metalness: 0, color,
  });
}

function placeModel(name, { at, size, axis = 'max', rotate = 0, onLoad } = {}) {
  gltfLoader.load(`${ASSETS}models/${name}/${name}.gltf`, (gltf) => {
    const model = gltf.scene;
    const box = new THREE.Box3().setFromObject(model);
    const dims = box.getSize(new THREE.Vector3());
    const ref = axis === 'y' ? dims.y : axis === 'x' ? dims.x : Math.max(dims.x, dims.z);
    model.scale.setScalar(size / ref);
    const fitted = new THREE.Box3().setFromObject(model);
    const center = fitted.getCenter(new THREE.Vector3());
    const holder = new THREE.Group();
    model.position.sub(new THREE.Vector3(center.x, fitted.min.y, center.z));
    holder.add(model);
    holder.position.set(at[0], at[1], at[2]);
    holder.rotation.y = rotate;
    model.traverse((node) => {
      if (node.isMesh) {
        node.castShadow = true;
        node.receiveShadow = true;
        if (node.material) node.material.envMapIntensity = 0.6;
      }
    });
    scene.add(holder);
    renderer.shadowMap.needsUpdate = true;
    onLoad?.(holder);
  });
}

function radialTexture(stops, size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, color] of stops) grad.addColorStop(at, color);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const shadowTex = radialTexture([[0, 'rgba(0,0,0,0.85)'], [0.45, 'rgba(0,0,0,0.45)'], [1, 'rgba(0,0,0,0)']]);
const glowTex = radialTexture([[0, 'rgba(255,255,255,1)'], [0.25, 'rgba(255,255,255,0.45)'], [1, 'rgba(255,255,255,0)']]);
const uniformsTime = { value: 0 };

function neonSign(title, glow, core, width, x, y) {
  const sign = document.createElement('canvas');
  sign.width = 1024;
  sign.height = 256;
  const s = sign.getContext('2d');
  s.font = 'italic 700 150px Georgia, "Times New Roman", serif';
  s.textAlign = 'center';
  s.textBaseline = 'middle';
  s.shadowColor = glow;
  s.shadowBlur = 28;
  s.lineWidth = 14;
  s.strokeStyle = glow;
  s.strokeText(title, 512, 128);
  s.shadowBlur = 0;
  s.lineWidth = 5;
  s.strokeStyle = core;
  s.strokeText(title, 512, 128);
  const signTex = new THREE.CanvasTexture(sign);
  signTex.colorSpace = THREE.SRGBColorSpace;
  const signMat = new THREE.MeshBasicMaterial({ map: signTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
  signMat.color.setScalar(2.2);
  const signMesh = new THREE.Mesh(new THREE.PlaneGeometry(width, width / 4), signMat);
  signMesh.position.set(x, y, -5.78);
  scene.add(signMesh);
  return signMesh;
}

const casinoMeshes = [];

function buildCasino() {
  const sign = neonSign('Casino', '#53ff9a', '#e1ffeb', 3.35, casinoX, 3.45);
  sign.material.color.setScalar(1.2);
  casinoMeshes.push(sign);
  const light = new THREE.PointLight(0x87ffb1, 7, 4, 2);
  light.position.set(casinoX, 2.35, -4.8);
  scene.add(light);

  const wood = new THREE.MeshStandardMaterial({ color: 0x592f1f, roughness: 0.45 });
  const brass = new THREE.MeshStandardMaterial({ color: 0xc9984b, metalness: 0.55, roughness: 0.4 });
  const felt = new THREE.MeshStandardMaterial({ color: 0x08733f, roughness: 1, emissive: 0x0a512b, emissiveIntensity: 0.3 });
  const redChip = new THREE.MeshStandardMaterial({ color: 0xb8313c, roughness: 0.65 });
  const creamChip = new THREE.MeshStandardMaterial({ color: 0xffdf9d, roughness: 0.65 });
  function disk(material, radius, height, y, depth = 1, dx = 0, dz = 0) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 32), material);
    mesh.scale.z = depth;
    mesh.position.set(casinoX + dx, y, casinoZ + dz);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    casinoMeshes.push(mesh);
  }
  disk(brass, 0.48, 0.08, 0.05, 0.8);
  disk(wood, 0.19, 0.76, 0.45);
  disk(brass, 1.02, 0.09, 0.84, 0.64);
  disk(wood, 1.08, 0.15, 0.93, 0.66);
  disk(felt, 0.97, 0.02, 1.01, 0.62);
  for (const [x, z, count] of [[-0.44, 0.04, 4], [-0.29, 0.03, 2], [0.44, -0.04, 3]]) {
    for (let i = 0; i < count; i++) disk(i % 2 ? creamChip : redChip, 0.065, 0.024, 1.032 + i * 0.024, 1, x, z);
  }
}

function buildWorld() {
  new RGBELoader().load(`${ASSETS}hdri/cobblestone_street_night.hdr`, (hdr) => {
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = hdr;
    scene.environmentIntensity = 0.3;
  });

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(34, 22), surface('cobblestone_floor_08', [11, 7], { rough: 0.8 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  const wall = new THREE.Mesh(new THREE.BoxGeometry(34, 7, 0.5), surface('brick_wall_09', [7, 1.45], { arm: true, color: 0xb9a89a }));
  wall.position.set(0, 3.5, -6.05);
  wall.receiveShadow = true;
  scene.add(wall);
  buildCasino();

  // neon sign over the bar
  neon.sign = neonSign('Prism Bar', '#ff5fcf', '#fff4fc', 4.4, 0, 4).material;
  const signLight = new THREE.PointLight(0xff5fcf, 6, 7, 2);
  signLight.position.set(0, 3.9, -5.2);
  scene.add(signLight);
  neon.light = signLight;

  // bar counter
  const wood = surface('dark_wood', [3, 0.6], { rough: 0.55 });
  const counter = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.95, 0.7), wood);
  counter.position.set(0, 0.475, -4.68);
  counter.castShadow = counter.receiveShadow = true;
  scene.add(counter);
  const topMat = surface('dark_wood', [3, 0.4], { rough: 0.18, color: 0x8a6a55 });
  const top = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.07, 0.86), topMat);
  top.position.set(0, 0.985, -4.68);
  top.castShadow = top.receiveShadow = true;
  scene.add(top);
  const step = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.5, 0.6), wood);
  step.position.set(0, 0.25, -5.4);
  scene.add(step);
  const strip = new THREE.Mesh(new THREE.BoxGeometry(5.4, 0.03, 0.02), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.3, 0.5) }));
  strip.position.set(0, 0.1, -4.32);
  scene.add(strip);
  const mirror = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.5), new THREE.MeshStandardMaterial({ color: 0x1a1820, metalness: 1, roughness: 0.12, envMapIntensity: 1.4 }));
  mirror.position.set(0, 2.05, -5.79);
  scene.add(mirror);
  for (const y of [1.35, 2.1]) {
    const shelf = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.06, 0.32), wood);
    shelf.position.set(0, y, -5.64);
    shelf.castShadow = shelf.receiveShadow = true;
    scene.add(shelf);
    for (const x of [-1.6, 0, 1.6]) placeModel('wine_bottles_01', { at: [x, y + 0.03, -5.64], size: 1.0, axis: 'x' });
  }
  const backGlow = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.02, 0.02), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 0.55, 1.4) }));
  backGlow.position.set(0, 1.33, -5.5);
  scene.add(backGlow);
  for (const x of [-1.9, -0.65, 0.65, 1.9]) placeModel('bar_chair_round_01', { at: [x, 0, -3.95], size: 0.95, axis: 'y' });
  for (const x of [-1.8, 0, 1.8]) {
    placeModel('caged_hanging_light', { at: [x, 2.55, -4.6], size: 0.45, axis: 'y' });
    const bulb = new THREE.PointLight(0xffb066, 9, 6, 2);
    bulb.position.set(x, 2.5, -4.5);
    scene.add(bulb);
  }
  const barKey = new THREE.SpotLight(0xffc27d, 55, 16, 0.75, 0.6, 2);
  barKey.position.set(0, 5.5, -1.2);
  barKey.target.position.set(0, 0.5, -4.5);
  scene.add(barKey, barKey.target);

  // kitchen
  const kx = toX(11);
  const kz = toZ(12);
  placeModel('WoodenTable_01', { at: [kx, 0, kz - 1.1], size: 1.9 });
  placeModel('pot_enamel_01', { at: [kx - 0.3, 0.78, kz - 1.1], size: 0.35 }, { });
  placeModel('planter_box_01', { at: [kx - 1.9, 0, kz - 1.9], size: 1.2 });
  const kitchenLight = new THREE.PointLight(0xffd29a, 7, 7, 2);
  kitchenLight.position.set(kx, 2.4, kz - 0.6);
  scene.add(kitchenLight);
  placeModel('caged_hanging_light', { at: [kx, 2.45, kz - 0.8], size: 0.4, axis: 'y' });

  // bunk room
  const bx = toX(89);
  const bz = toZ(12);
  placeModel('old_bed_frame', { at: [bx + 0.4, 0, bz - 1.25], size: 2.3, rotate: Math.PI / 2 });
  const bedLight = new THREE.PointLight(0xffc89a, 4, 6, 2);
  bedLight.position.set(bx, 2.2, bz - 0.3);
  scene.add(bedLight);

  // couch
  const cx = toX(13);
  const cz = toZ(52);
  placeModel('Sofa_01', { at: [cx, 0, cz - 1.0], size: 2.3 });
  placeModel('CoffeeTable_01', { at: [cx + 1.9, 0, cz - 0.2], size: 1.0 });
  placeModel('potted_plant_04', { at: [cx - 1.9, 0, cz - 1.1], size: 1.1, axis: 'y' });
  const couchLight = new THREE.PointLight(0xffb987, 5, 6, 2);
  couchLight.position.set(cx + 0.6, 2.2, cz);
  scene.add(couchLight);

  // fountain garden
  const fx = toX(87);
  const fz = toZ(52);
  const stone = surface('castle_brick_07', [6, 0.5], { rough: 0.9, color: 0xbfb8ad });
  const basin = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.25, 0.45, 48, 1, true), stone);
  basin.position.set(fx, 0.225, fz - 1.0);
  basin.castShadow = basin.receiveShadow = true;
  const rim = new THREE.Mesh(new THREE.TorusGeometry(1.18, 0.09, 12, 64), stone);
  rim.rotation.x = Math.PI / 2;
  rim.position.set(fx, 0.45, fz - 1.0);
  const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.18, 0.95, 24), stone);
  pillar.position.set(fx, 0.47, fz - 1.0);
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.18, 0.16, 32), stone);
  bowl.position.set(fx, 0.98, fz - 1.0);
  scene.add(basin, rim, pillar, bowl);
  const water = new THREE.Mesh(new THREE.CircleGeometry(1.14, 64), new THREE.ShaderMaterial({
    uniforms: { uTime: uniformsTime },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec2 vUv; uniform float uTime;
      void main(){ vec2 p = vUv - 0.5; float r = length(p);
        float ring = sin(r * 60.0 - uTime * 3.0) * 0.5 + 0.5; float w = sin(p.x * 40.0 + uTime * 1.3) * sin(p.y * 37.0 - uTime * 1.1);
        vec3 deep = vec3(0.008, 0.025, 0.032); vec3 lit = vec3(0.07, 0.2, 0.24);
        vec3 col = mix(deep, lit, 0.2 + 0.3 * ring * (1.0 - r * 1.6) + 0.15 * w);
        col += vec3(1.0, 0.82, 0.6) * pow(max(0.0, w), 10.0) * 0.5;
        gl_FragColor = vec4(col, 0.92); }`,
    transparent: true,
  }));
  water.rotation.x = -Math.PI / 2;
  water.position.set(fx, 0.4, fz - 1.0);
  scene.add(water);
  const pool = new THREE.PointLight(0x58d0ff, 6, 5, 2);
  pool.position.set(fx, 0.8, fz - 1.0);
  scene.add(pool);
  spray = makeSpray(fx, fz - 1.0);
  placeModel('potted_plant_04', { at: [fx + 1.9, 0, fz - 1.6], size: 1.2, axis: 'y' });

  // dance floor
  const dz = toZ(40);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 3.1), new THREE.ShaderMaterial({
    uniforms: { uTime: uniformsTime, uEnergy: danceEnergy },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec2 vUv; uniform float uTime; uniform float uEnergy;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){ vec2 g = vUv * vec2(9.0, 6.0); vec2 id = floor(g); vec2 f = fract(g);
        float edge = smoothstep(0.0, 0.06, f.x) * smoothstep(0.0, 0.06, f.y) * smoothstep(1.0, 0.94, f.x) * smoothstep(1.0, 0.94, f.y);
        float beat = pow(fract(uTime * 2.0), 3.0);
        float on = step(0.45, h(id + floor(uTime * 2.0)));
        vec3 hue = 0.5 + 0.5 * cos(6.2831 * (h(id) + uTime * 0.07 + vec3(0.0, 0.33, 0.67)));
        hue = mix(vec3(0.5), hue, 0.6);
        float sheen = pow(1.0 - abs(vUv.y - 0.5) * 2.0, 3.0) * 0.04;
        float glow = (0.03 + 0.32 * on * (1.0 - beat)) * (0.35 + 0.65 * uEnergy);
        vec3 col = hue * glow * edge + vec3(0.012, 0.01, 0.016) + sheen;
        gl_FragColor = vec4(col, 1.0); }`,
  }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0.012, dz);
  scene.add(floor);
  for (let i = 0; i < 3; i++) {
    const light = new THREE.SpotLight(0xffffff, 40, 14, 0.42, 0.5, 2);
    light.position.set(-3 + i * 3, 5.2, dz + 1.5);
    light.target.position.set(0, 0, dz);
    scene.add(light, light.target);
    danceLights.push(light);
  }

  // street lamps and ambient light
  for (const [x, z] of [[-9.4, -2.2], [9.4, -2.2], [-9.4, 4.4], [9.4, 4.4]]) {
    placeModel('street_lamp_01', { at: [x, 0, z], size: 4.6, axis: 'y' });
    const lamp = new THREE.PointLight(0xffb76b, 16, 12, 2);
    lamp.position.set(x + (x < 0 ? 0.5 : -0.5), 4.1, z);
    scene.add(lamp);
  }
  scene.add(new THREE.HemisphereLight(0x5d6fa8, 0x1b130d, 0.35));
  const moon = new THREE.DirectionalLight(0xaabfff, 0.9);
  moon.position.set(-7, 14, 9);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  Object.assign(moon.shadow.camera, { left: -13, right: 13, top: 10, bottom: -10, near: 1, far: 40 });
  moon.shadow.bias = -0.0006;
  moon.shadow.normalBias = 0.02;
  moon.shadow.radius = 4;
  scene.add(moon);
}

const neon = {};
const danceLights = [];
const danceEnergy = { value: 0.4 };
let spray = null;

function makeSpray(x, z) {
  const count = 160;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  const seeds = Array.from({ length: count }, () => ({ a: Math.random() * Math.PI * 2, t: Math.random(), s: 0.6 + Math.random() * 0.5 }));
  const mat = new THREE.PointsMaterial({ color: 0xbfeaff, size: 0.04, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending });
  const points = new THREE.Points(geo, mat);
  scene.add(points);
  return { geo, seeds, x, z };
}

function updateSpray(dt) {
  if (!spray) return;
  const pos = spray.geo.attributes.position;
  spray.seeds.forEach((seed, i) => {
    seed.t = (seed.t + dt * 0.7 * seed.s) % 1;
    const r = seed.t * 0.42;
    pos.setXYZ(i, spray.x + Math.cos(seed.a) * r, 1.06 + seed.t * 0.35 - seed.t * seed.t * 0.9, spray.z + Math.sin(seed.a) * r);
  });
  pos.needsUpdate = true;
}

function loadSprites() {
  return fetch(`${ASSETS}capybaras/manifest.json`).then((r) => r.json()).then((data) => {
    Object.assign(manifest, data);
    for (const name of SPRITES) {
      const t = texLoader.load(`${ASSETS}capybaras/${name}.webp`);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = anisotropy;
      textures[name] = t;
    }
  });
}

const toLinear = (v) => Math.pow(v, 2.2);

function makeRig(id, name, hue, fur) {
  const uniforms = {
    uPhase: { value: 0 }, uStride: { value: 0 }, uNod: { value: 0 }, uBreath: { value: 0 }, uTrip: { value: 0 },
    uTime: uniformsTime, uFill: { value: 0.2 }, uMean: { value: new THREE.Vector3(0.5, 0.4, 0.3) }, uFur: { value: new THREE.Vector3(...fur.map(toLinear)) },
  };
  const material = new THREE.MeshLambertMaterial({ map: textures.stand, transparent: true, alphaTest: 0.08, side: THREE.DoubleSide });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = 'uniform float uPhase; uniform float uStride; uniform float uNod; uniform float uBreath;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      float leg = clamp((0.34 - uv.y) / 0.34, 0.0, 1.0);
      float front = smoothstep(0.48, 0.64, uv.x);
      float back = 1.0 - smoothstep(0.36, 0.52, uv.x);
      transformed.x += (sin(uPhase) * front - sin(uPhase) * back) * leg * uStride;
      transformed.y += abs(sin(uPhase)) * uStride * 0.25 * (1.0 - leg);
      float head = smoothstep(0.66, 0.92, uv.x) * smoothstep(0.32, 0.7, uv.y);
      transformed.y += head * uNod;
      transformed.y *= 1.0 + uBreath * uv.y;`);
    shader.fragmentShader = 'uniform vec3 uMean; uniform vec3 uFur; uniform float uTrip; uniform float uTime; uniform float uFill;\n' + shader.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec3 matched = clamp(diffuseColor.rgb / max(uMean, vec3(0.02)) * uFur, 0.0, 1.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, matched, 0.85);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float luma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        vec3 sheen = 0.5 + 0.5 * cos(6.2831 * (vMapUv.x * 1.4 + vMapUv.y * 0.8 - uTime * 0.22 + vec3(0.0, 0.33, 0.67)));
        totalEmissiveRadiance += diffuseColor.rgb * uFill + uTrip * sheen * (0.12 + 0.9 * luma);`);
  };
  const geo = new THREE.PlaneGeometry(1, 1, 24, 12);
  geo.translate(0, 0.5, 0);
  const mesh = new THREE.Mesh(geo, material);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.75 }));
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.015;
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }));
  halo.scale.set(2.6, 2.6, 1);
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(36 * 3), 3));
  moteGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(36 * 3), 3));
  const motes = new THREE.Points(moteGeo, new THREE.PointsMaterial({ size: 0.07, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
  const group = new THREE.Group();
  const body = new THREE.Group();
  body.add(mesh);
  group.add(shadow, body, halo, motes);
  scene.add(group);
  const tag = document.createElement('div');
  tag.className = 'capy-tag';
  tag.setAttribute('aria-hidden', 'true');
  const dot = document.createElement('i');
  dot.style.background = `hsl(${hue} 75% 60%)`;
  const label = document.createElement('span');
  label.textContent = name;
  tag.append(dot, label);
  const bubble = document.createElement('div');
  bubble.className = 'capy-thought';
  bubble.setAttribute('aria-hidden', 'true');
  bubble.hidden = true;
  labels?.append(tag, bubble);
  return {
    id, name, hue, group, body, mesh, material, shadow, halo, motes, uniforms, tag, label, bubble,
    x: null, z: null, facing: 1, pose: null, poseSince: 0, phase: 0, seed: hashOf(id), thought: '', thoughtAt: 0, state: null, settle: 0,
  };
}

function setPose(rig, pose, now) {
  if (rig.pose === pose || !textures[pose]) return;
  rig.pose = pose;
  rig.poseSince = now;
  rig.settle = 1;
  const info = manifest[pose] ?? { w: 720, h: 480, mean: [0.5, 0.4, 0.3] };
  rig.material.map = textures[pose];
  rig.material.needsUpdate = true;
  rig.uniforms.uMean.value.set(...info.mean.map(toLinear));
  const width = poseWidth[pose] ?? 1.3;
  rig.size = [width, width * (info.h / info.w)];
  rig.shadow.scale.set(width * 0.95, width * 0.42, 1);
}

function poseFor(capy, moving, rig, now) {
  if (moving) return 'stand';
  const activity = capy.activity || 'idle';
  const flip = (rig.seed + Math.floor(now / 22000)) % 2;
  if (activity === 'dancing') return 'stand';
  if (activity === 'chatting' || activity === 'hugging') return 'stand';
  if (capy.trip && ['peak', 'plateau'].includes(capy.trip.phase)) return flip ? 'bliss' : 'sit2';
  if (activity.includes('kitchen')) return ['graze', 'graze2', 'graze3'][rig.seed % 3];
  if (activity.includes('bunk')) return capy.needs?.energy < 45 ? (rig.seed % 2 ? 'sleep' : 'curl') : 'rest';
  if (activity.includes('couch')) return rig.seed % 2 ? 'lie' : 'sit';
  if (activity === 'gazing' || activity.includes('fountain')) return 'sit2';
  if (capy.trip?.phase === 'afterglow') return 'bliss';
  if ((capy.needs?.energy ?? 100) < 28) return 'rest';
  return flip ? 'sit' : 'stand';
}

function ensureRigs() {
  if (!world || !textures.stand) return;
  for (const capy of world.capybaras) {
    if (!rigs.has(capy.id)) {
      const fur = furs[hashOf(capy.id) % furs.length];
      rigs.set(capy.id, makeRig(capy.id, capy.name, capy.hue, fur));
    }
  }
  for (const [id, rig] of rigs) {
    if (!world.capybaras.some((capy) => capy.id === id)) {
      scene.remove(rig.group);
      rig.group.traverse((node) => {
        node.geometry?.dispose();
        node.material?.dispose();
      });
      rig.tag.remove();
      rig.bubble.remove();
      rigs.delete(id);
    }
  }
  if (!juniper) {
    juniper = makeRig('juniper', 'Juniper', 30, [0.42, 0.27, 0.17]);
    juniper.x = 0;
    juniper.z = -5.25;
    juniper.group.position.set(0, 0.5, -5.25);
    juniper.tag.classList.add('is-bartender');
    setPose(juniper, 'sit', 0);
  }
}

const tmp = new THREE.Vector3();

function updateRig(rig, capy, now, dt, t) {
  const tx = toX(capy.x);
  const tz = toZ(capy.y);
  if (rig.x === null) { rig.x = tx; rig.z = tz; }
  const dx = tx - rig.x;
  const dz = tz - rig.z;
  const dist = Math.hypot(dx, dz);
  const step = Math.min(dist, dt * 2.4);
  if (dist > 0.001) { rig.x += (dx / dist) * step; rig.z += (dz / dist) * step; }
  const heading = capy.tx !== null && capy.tx !== undefined ? toX(capy.tx) - rig.x : dx;
  const moving = dist > 0.06 || (capy.tx !== null && capy.tx !== undefined && Math.hypot(toX(capy.tx) - rig.x, toZ(capy.ty) - rig.z) > 0.25 && dist > 0.01);
  if (moving && Math.abs(heading) > 0.02) rig.facing = heading > 0 ? 1 : -1;
  if (!moving && capy.partner) {
    const partner = world.capybaras.find((other) => other.id === capy.partner);
    if (partner) rig.facing = toX(partner.x) > rig.x ? 1 : -1;
  }
  setPose(rig, poseFor(capy, moving, rig, now), now);
  const dancing = capy.activity === 'dancing' && !moving;
  const talking = (capy.activity === 'chatting' || capy.activity === 'hugging') && !moving;
  rig.phase += moving ? step * 7.5 : dancing ? dt * 9 : 0;
  rig.uniforms.uStride.value = moving ? 0.05 : dancing ? 0.035 : 0;
  rig.uniforms.uPhase.value = rig.phase;
  rig.uniforms.uNod.value = talking ? Math.sin(t * 11 + rig.seed) * 0.018 : dancing ? Math.sin(t * 9) * 0.02 : Math.sin(t * 0.6 + rig.seed) * 0.004;
  rig.uniforms.uBreath.value = Math.sin(t * (capy.trip ? 2.2 : 1.4) + rig.seed) * 0.012;
  const intensity = capy.trip ? capy.trip.intensity : 0;
  rig.uniforms.uTrip.value += (intensity - rig.uniforms.uTrip.value) * Math.min(1, dt * 2);
  rig.settle = Math.max(0, rig.settle - dt * 5);
  const hop = dancing ? Math.abs(Math.sin(t * 4.5 + rig.seed)) * 0.16 : 0;
  const float = intensity > 0.6 && !moving ? Math.sin(t * 1.3 + rig.seed) * 0.04 * intensity + 0.05 * intensity : 0;
  rig.group.position.set(rig.x, 0, rig.z);
  rig.body.position.y = hop + float;
  const [w, h] = rig.size ?? [1.3, 0.9];
  rig.mesh.scale.set(w * rig.facing, h * (1 - rig.settle * 0.06), 1);
  rig.body.rotation.y = Math.atan2(camera.position.x - rig.x, camera.position.z - rig.z) * 0.85;
  rig.body.rotation.z = dancing ? Math.sin(t * 4.5 + rig.seed) * 0.06 : 0;
  rig.shadow.material.opacity = 0.7 - hop * 1.5 - float;
  const glow = rig.uniforms.uTrip.value;
  rig.halo.position.set(0, h * 0.55 + float, 0);
  rig.halo.material.opacity = glow * 0.55;
  rig.halo.material.color.setHSL(((t * 0.08 + rig.seed * 0.01) % 1), 0.9, 0.6);
  rig.halo.scale.setScalar(2.2 + Math.sin(t * 2) * 0.2 * glow + glow * 0.6);
  rig.motes.material.opacity = glow;
  if (glow > 0.02) {
    const pos = rig.motes.geometry.attributes.position;
    const col = rig.motes.geometry.attributes.color;
    for (let i = 0; i < 36; i++) {
      const a = t * (0.5 + (i % 5) * 0.12) + i * 1.7;
      const r = 0.55 + (i % 4) * 0.18;
      pos.setXYZ(i, Math.cos(a) * r, 0.25 + ((t * 0.3 + i * 0.13) % 1.2), Math.sin(a) * r * 0.6);
      const c = new THREE.Color().setHSL((i / 36 + t * 0.1) % 1, 1, 0.65);
      col.setXYZ(i, c.r * 2, c.g * 2, c.b * 2);
    }
    pos.needsUpdate = col.needsUpdate = true;
  }
  if (capy.thought && capy.thought !== rig.thought) { rig.thought = capy.thought; rig.thoughtAt = now; rig.bubble.textContent = capy.thought; }
  const status = capy.trip ? ` · ${capy.trip.phase.replace('_', ' ')}${capy.trip.locked ? ' 🔒' : ''}` : capy.controlled_by ? ' · rented' : '';
  if (rig.status !== status) { rig.status = status; rig.label.textContent = capy.name + status; rig.tag.classList.toggle('is-tripping', !!capy.trip); rig.tagW = 0; }
  return h + hop + float;
}

function updateJuniper(dt, t, now) {
  if (!juniper) return;
  const recent = bursts.filter((b) => (b.kind === 'serve' || b.kind === 'trip') && now - b.born < 6000).at(-1);
  const target = recent ? rigs.get(recent.capy) : null;
  const goal = target ? Math.max(-2.2, Math.min(2.2, target.x)) : Math.sin(t * 0.12) * 1.4;
  const dx = goal - juniper.x;
  const step = Math.min(Math.abs(dx), dt * 1.2) * Math.sign(dx);
  juniper.x += step;
  if (Math.abs(dx) > 0.05) juniper.facing = dx > 0 ? 1 : -1;
  juniper.group.position.set(juniper.x, 0.5, -5.25);
  juniper.uniforms.uNod.value = recent ? Math.sin(t * 10) * 0.02 : Math.sin(t * 0.8) * 0.005;
  juniper.uniforms.uBreath.value = Math.sin(t * 1.3) * 0.01;
  const [w, h] = juniper.size;
  juniper.mesh.scale.set(w * juniper.facing, h, 1);
  juniper.body.rotation.y = Math.atan2(camera.position.x - juniper.x, camera.position.z + 5.25) * 0.85;
  if (world?.bartender?.line && juniper.thought !== world.bartender.line) {
    juniper.thought = world.bartender.line;
    juniper.thoughtAt = now;
    juniper.bubble.textContent = world.bartender.line;
  }
  return h + 0.5;
}

function overlaps(boxes, box) {
  return boxes.some((other) => box.x < other.x + other.w && other.x < box.x + box.w && box.y < other.y + other.h && other.y < box.y + box.h);
}

function placeLabels(entries, now) {
  if (!labels) return;
  const width = labels.clientWidth;
  const height = labels.clientHeight;
  if (!width) return;
  tmp.set(casinoX, 1.8, casinoZ).project(camera);
  const casinoW = casinoLink.offsetWidth;
  const casinoH = casinoLink.offsetHeight;
  const casinoBox = {
    x: Math.max(4, Math.min(width - casinoW - 4, (tmp.x * 0.5 + 0.5) * width - casinoW / 2)),
    y: (-tmp.y * 0.5 + 0.5) * height - casinoH / 2,
    w: casinoW, h: casinoH,
  };
  casinoLink.style.transform = `translate(${casinoBox.x.toFixed(1)}px, ${casinoBox.y.toFixed(1)}px)`;
  const boxes = [casinoBox];
  const sorted = entries.sort((a, b) => b.screen.y - a.screen.y);
  for (const entry of sorted) {
    const { rig, screen } = entry;
    rig.tag.hidden = !screen.onStage;
    if (!screen.onStage) continue;
    if (!rig.tagW) { rig.tagW = rig.tag.offsetWidth || 80; rig.tagH = rig.tag.offsetHeight || 20; }
    let x = Math.max(4, Math.min(width - rig.tagW - 4, screen.x - rig.tagW / 2));
    let y = Math.max(4, Math.min(height - rig.tagH - 4, screen.y - rig.tagH - 6));
    for (let i = 0; i < 6 && overlaps(boxes, { x, y, w: rig.tagW, h: rig.tagH }); i++) y = Math.max(4, y - rig.tagH - 3);
    boxes.push({ x, y, w: rig.tagW, h: rig.tagH });
    rig.tag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    entry.tagY = y;
  }
  const talkers = sorted.filter(({ rig, screen }) => screen.onStage && rig.thought && now - rig.thoughtAt < 7000).sort((a, b) => b.rig.thoughtAt - a.rig.thoughtAt).slice(0, 3);
  for (const { rig } of sorted) if (!talkers.some((entry) => entry.rig === rig)) rig.bubble.hidden = true;
  for (const entry of talkers) {
    const { rig, screen } = entry;
    rig.bubble.hidden = false;
    const w = rig.bubble.offsetWidth;
    const h = rig.bubble.offsetHeight;
    const x = Math.max(4, Math.min(width - w - 4, screen.x - w / 2));
    const y = Math.max(4, entry.tagY - h - 6);
    const box = { x, y, w, h };
    if (overlaps(boxes, box)) { rig.bubble.hidden = true; continue; }
    boxes.push(box);
    rig.bubble.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  }
}

let composer;
let bloom;
let grade;

function setupPost() {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloom = new UnrealBloomPass(new THREE.Vector2(1000, 640), 0.55, 0.65, 0.82);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  grade = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uTrip: { value: 0 }, uRes: { value: new THREE.Vector2(1000, 640) }, uGrain: { value: reduced ? 0 : 1 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform sampler2D tDiffuse; uniform float uTime; uniform float uTrip; uniform vec2 uRes; uniform float uGrain; varying vec2 vUv;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){
        vec2 c = vUv - 0.5; float r2 = dot(c, c);
        vec2 uv = vUv + uTrip * 0.004 * vec2(sin(vUv.y * 18.0 + uTime * 1.7), cos(vUv.x * 16.0 + uTime * 1.3)) * smoothstep(0.05, 0.35, r2);
        float ca = 0.0012 + uTrip * 0.006;
        vec3 col = vec3(texture2D(tDiffuse, uv + c * ca).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - c * ca).b);
        float tilt = vUv.y < 0.5 ? smoothstep(0.3, 0.5, 0.5 - vUv.y) : smoothstep(0.42, 0.5, vUv.y - 0.5);
        if (tilt > 0.01) {
          vec3 b = vec3(0.0); vec2 px = tilt * 2.6 / uRes;
          for (int i = 0; i < 8; i++) { float a = float(i) * 0.785; b += texture2D(tDiffuse, uv + vec2(cos(a), sin(a)) * px * (1.0 + float(i & 1))).rgb; }
          col = mix(col, b / 8.0, tilt * 0.75);
        }
        col = mix(col, col * vec3(1.06, 0.98, 0.92), 0.5);
        col *= 1.0 - r2 * 1.05;
        col += (hash(vUv * uRes + fract(uTime) * 91.0) - 0.5) * 0.03 * uGrain;
        gl_FragColor = vec4(col, 1.0); }`,
  });
  composer.addPass(grade);
}

function resize() {
  const width = canvas.clientWidth || 1000;
  const height = Math.round(width * 0.64);
  if (canvas.width === Math.floor(width * renderer.getPixelRatio()) && canvas.height === Math.floor(height * renderer.getPixelRatio())) return;
  renderer.setSize(width, height, false);
  composer.setSize(width, height);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

let last = performance.now();
let animationFrame;
const perf = { frames: 0, spent: 0, level: 0 };

function adapt(dt) {
  perf.frames += 1;
  perf.spent += dt;
  if (perf.frames < 90 || perf.level > 1) return;
  const avg = perf.spent / perf.frames;
  perf.frames = 0;
  perf.spent = 0;
  if (avg < 0.034) return;
  perf.level += 1;
  if (perf.level === 1) { renderer.setPixelRatio(1); composer.setPixelRatio(1); renderer.shadowMap.enabled = false; scene.traverse((node) => { if (node.material) node.material.needsUpdate = true; }); }
  if (perf.level === 2) bloom.enabled = false;
}
const clockStart = performance.now();

function frame(now) {
  animationFrame = requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const t = (now - clockStart) / 1000;
  uniformsTime.value = t;
  adapt(dt);
  resize();
  grade.uniforms.uRes.value.set(canvas.width, canvas.height);
  ensureRigs();
  if (!reduced) {
    camera.position.set(cameraHome.x + Math.sin(t * 0.05) * 0.5, cameraHome.y + Math.sin(t * 0.07) * 0.18, cameraHome.z + Math.sin(t * 0.04) * 0.3);
    camera.lookAt(cameraTarget);
  }
  camera.updateMatrixWorld();
  const entries = [];
  let tripMax = 0;
  let dancers = 0;
  if (world) {
    for (const capy of world.capybaras) {
      const rig = rigs.get(capy.id);
      if (!rig) continue;
      rig.state = capy;
      const top = updateRig(rig, capy, now, dt, t);
      tripMax = Math.max(tripMax, rig.uniforms.uTrip.value);
      if (capy.activity === 'dancing') dancers += 1;
      tmp.set(rig.x, top + 0.15, rig.z).project(camera);
      entries.push({ rig, screen: { x: (tmp.x * 0.5 + 0.5) * labels.clientWidth, y: (-tmp.y * 0.5 + 0.5) * labels.clientHeight, onStage: Math.abs(tmp.x) < 1.02 && tmp.y < 1.05 && tmp.z < 1 } });
    }
    const jtop = updateJuniper(dt, t, now);
    if (juniper && jtop) {
      tmp.set(juniper.x, jtop + 0.15, -5.25).project(camera);
      entries.push({ rig: juniper, screen: { x: (tmp.x * 0.5 + 0.5) * labels.clientWidth, y: (-tmp.y * 0.5 + 0.5) * labels.clientHeight, onStage: true } });
    }
  }
  placeLabels(entries, now);
  danceEnergy.value += (Math.min(1, 0.3 + dancers * 0.25) - danceEnergy.value) * dt;
  danceLights.forEach((light, i) => {
    light.color.setHSL((t * 0.05 + i / 3) % 1, 0.9, 0.55);
    light.target.position.set(Math.sin(t * 0.7 + i * 2) * 1.8, 0, toZ(40) + Math.cos(t * 0.5 + i) * 1.2);
    light.intensity = 18 + 30 * danceEnergy.value;
  });
  if (neon.sign) {
    const flicker = Math.random() < 0.012 ? 0.35 : 1;
    neon.sign.color.setScalar(2.2 * flicker + Math.sin(t * 3) * 0.12);
    neon.light.intensity = 5 * flicker;
  }
  updateSpray(dt);
  while (bursts.length && now - bursts[0].born > 8000) bursts.shift();
  grade.uniforms.uTime.value = t;
  grade.uniforms.uTrip.value = tripMax * 0.6;
  bloom.strength = 0.5 + tripMax * 0.35;
  composer.render(dt);
}

function bindCasino() {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let pressed = null;
  function hitsCasino(event) {
    if (canvas.classList.contains('no-webgl')) return false;
    const { left, top, width, height } = canvas.getBoundingClientRect();
    pointer.set((event.clientX - left) / width * 2 - 1, 1 - (event.clientY - top) / height * 2);
    raycaster.setFromCamera(pointer, camera);
    return raycaster.intersectObjects(casinoMeshes, false).length > 0;
  }
  canvas.addEventListener('pointerdown', (event) => {
    if (event.isPrimary && event.button === 0) pressed = hitsCasino(event) ? event.pointerId : null;
  });
  canvas.addEventListener('pointerup', (event) => {
    if (event.pointerId !== pressed) return;
    pressed = null;
    if (hitsCasino(event)) window.location.assign(casinoLink.href);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'mouse') canvas.style.cursor = hitsCasino(event) ? 'pointer' : '';
  });
  canvas.addEventListener('pointercancel', () => { pressed = null; });
}

if (renderer) {
  buildWorld();
  setupPost();
  bindCasino();
  casinoLink.classList.add('is-projected');
  canvas.addEventListener('webglcontextlost', (event) => {
    event.preventDefault();
    cancelAnimationFrame(animationFrame);
    canvas.classList.add('no-webgl');
    canvas.style.cursor = '';
    casinoLink.classList.remove('is-projected');
    casinoLink.style.removeProperty('transform');
    for (const { tag, bubble } of [...rigs.values(), ...(juniper ? [juniper] : [])]) tag.hidden = bubble.hidden = true;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    canvas.classList.remove('no-webgl');
    renderer.shadowMap.needsUpdate = true;
    casinoLink.classList.add('is-projected');
    last = performance.now();
    animationFrame = requestAnimationFrame(frame);
  });
  loadSprites().catch(() => text($('world-status'), 'Could not load the capybaras, retrying…'));
  animationFrame = requestAnimationFrame(frame);
} else {
  canvas.classList.add('no-webgl');
}
poll();
