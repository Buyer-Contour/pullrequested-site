import * as THREE from '/prism-bar/vendor/three.bundle.js';
import { recliningCapybara } from './capybara.js';

const canvas = document.getElementById('retreat-scene');
const assets = '/prism-bar/assets/';
const restingSeats = [[76, 61], [50, 78], [24, 61], [27, 33], [50, 25], [73, 33]];

function textPositions() {
  const focused = document.getElementById('scene-viewport').dataset.focusSeat;
  for (const [index, label] of [...document.getElementById('scene-seats').children].entries()) {
    const [x, y] = focused ? [28, 40] : restingSeats[index];
    label.style.setProperty('--x', `${x}%`);
    label.style.setProperty('--y', `${y}%`);
  }
  const guide = document.getElementById('mira-marker');
  guide.style.setProperty('--x', focused ? '72%' : '50%');
  guide.style.setProperty('--y', focused ? '40%' : '49%');
  document.dispatchEvent(new CustomEvent('retreat-layout'));
}

function textMode() {
  canvas.hidden = true;
  canvas.parentElement.dataset.textMode = 'true';
  document.getElementById('scene-fallback').hidden = false;
  textPositions();
}
canvas.addEventListener('webglcontextlost', (event) => {
  event.preventDefault();
  textMode();
});
document.addEventListener('retreat-focus', () => { if (canvas.hidden) textPositions(); });

async function renderCircle() {
  // This is an on-demand scene: retain the last frame between speaking turns.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // All shadow-casting geometry and the sun are static.
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x131e18);
  const camera = new THREE.PerspectiveCamera(41, 1, .1, 40);
  camera.position.set(.3, 7.0, 7.4);
  camera.lookAt(0, .26, 0);
  const anchors = {};
  const seatHighlights = [];
  const guests = [];

  const loader = new THREE.TextureLoader();
  const texture = async (path, color = true) => {
    const map = await loader.loadAsync(assets + path);
    if (color) map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return map;
  };
  const surface = 'surfaces/cobblestone_floor_08/';
  const [stone, normalMap, roughnessMap] = await Promise.all([
    texture(surface + 'diff.jpg'), texture(surface + 'nor_gl.jpg', false), texture(surface + 'rough.jpg', false),
  ]);
  for (const map of [stone, normalMap, roughnessMap]) {
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(8.75, 8.75);
  }

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(28, 28), new THREE.MeshStandardMaterial({
    map: stone, normalMap, roughnessMap, color: 0x6b7763, roughness: .96,
  }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  const key = new THREE.DirectionalLight(0xffe0b9, 1.05);
  key.position.set(2.5, 6, 4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -5, right: 5, bottom: -5, top: 5 });
  key.shadow.normalBias = .025;
  scene.add(floor, key, new THREE.HemisphereLight(0xb7c9b3, 0x584135, 1.05));

  function disk(parent, radius, height, color, y) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 48),
      new THREE.MeshStandardMaterial({ color, roughness: .8 }));
    mesh.position.y = y;
    parent.add(mesh);
    return mesh;
  }

  function glow(color, size, x, y, z, opacity) {
    const field = document.createElement('canvas');
    field.width = field.height = 128;
    const ctx = field.getContext('2d');
    const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, '#fff');
    gradient.addColorStop(.18, '#ffffffb0');
    gradient.addColorStop(.48, '#ffffff35');
    gradient.addColorStop(1, '#ffffff00');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 128, 128);
    const map = new THREE.CanvasTexture(field);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map, color, opacity, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    halo.position.set(x, y, z);
    halo.scale.set(size, size, 1);
    scene.add(halo);
  }

  function lantern(x, z) {
    const frame = new THREE.Group();
    frame.position.set(x, 0, z);
    disk(frame, .17, .07, 0x312415, .04);
    disk(frame, .15, .055, 0x624125, .34);
    const flame = new THREE.Mesh(new THREE.CylinderGeometry(.085, .11, .21, 12),
      new THREE.MeshBasicMaterial({ color: 0xffd288 }));
    flame.position.y = .19;
    frame.add(flame);
    for (let i = 0; i < 6; i++) {
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(.012, .012, .29, 6),
        new THREE.MeshStandardMaterial({ color: 0x35271a, metalness: .5, roughness: .4 }));
      bar.position.set(Math.cos(i * Math.PI / 3) * .136, .19, Math.sin(i * Math.PI / 3) * .136);
      frame.add(bar);
    }
    const light = new THREE.PointLight(0xffb574, 4.3, 3.5);
    light.position.set(x, .52, z);
    scene.add(frame, light);
    glow(0xffa651, .78, x, .24, z, .5);
  }

  const mats = [0x546045, 0x685449, 0x4c5e50, 0x6c6149, 0x545e50, 0x5e6954];
  const pelts = [0x856142, 0x956f4d, 0x715239, 0x876246, 0x7c6146, 0x9b734f];
  const cushion = new THREE.LatheGeometry([
    [0, .015], [.87, .015], [.97, .044], [1, .082], [.99, .115],
    [.95, .14], [.86, .156], [.68, .17], [0, .177],
  ].map(([r, y]) => new THREE.Vector2(r, y)), 64);
  const piping = new THREE.TorusGeometry(.99, .012, 8, 64);
  const thread = new THREE.MeshStandardMaterial({ color: 0x8b805d, roughness: 1 });
  const weave = new Uint8Array(16 * 16);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const warp = Math.sin(x * Math.PI / 4);
      const weft = Math.sin(y * Math.PI / 4);
      weave[y * 16 + x] = 128 + 37 * (warp + weft) + 22 * warp * weft;
    }
  }
  const fabric = new THREE.DataTexture(weave, 16, 16, THREE.RedFormat);
  fabric.wrapS = fabric.wrapT = THREE.RepeatWrapping;
  fabric.repeat.set(52, 24);
  fabric.minFilter = THREE.LinearMipmapLinearFilter;
  fabric.magFilter = THREE.LinearFilter;
  fabric.generateMipmaps = true;
  fabric.needsUpdate = true;
  for (const [seat, color] of mats.entries()) {
    const angle = (seat + .5) * Math.PI / 3;
    const group = new THREE.Group();
    group.position.set(Math.cos(angle) * 2.6, 0, Math.sin(angle) * 2.6);
    group.rotation.y = -angle + Math.PI / 2 + (seat % 2 ? Math.PI : 0);
    const mat = new THREE.Mesh(cushion,
      new THREE.MeshStandardMaterial({ color, roughness: 1, bumpMap: fabric, bumpScale: .013 }));
    mat.scale.set(1.19, 1, .75);
    mat.receiveShadow = mat.castShadow = true;
    seatHighlights.push(mat.material);
    anchors[seat] = new THREE.Vector3(group.position.x, .55, group.position.z);
    const seam = new THREE.Mesh(piping, thread);
    seam.rotation.x = -Math.PI / 2;
    seam.position.y = .097;
    seam.scale.set(1.19, .75, 1);
    const capybara = recliningCapybara(pelts[seat], 13 + seat * 21);
    capybara.scale.setScalar(.84 + (seat % 3) * .025);
    capybara.position.set(-.075, .125, 0);
    group.add(mat, seam, capybara);
    guests.push(group);
    scene.add(group);
    const gap = angle + Math.PI / 6;
    lantern(Math.cos(gap) * 2.63, Math.sin(gap) * 2.63);
  }

  disk(scene, .68, .1, 0x454837, .055);
  disk(scene, .53, .04, 0x837353, .12);
  const mira = new THREE.PointLight(0xffdba1, 15, 5);
  mira.position.y = .9;
  scene.add(mira);
  anchors.mira = new THREE.Vector3(0, .9, 0);
  glow(0xffd391, 2.35, 0, .63, 0, .95);
  glow(0xffeed2, .57, 0, .76, 0, 1);

  const draw = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height || canvas.hidden) return;
    if (canvas.width !== Math.floor(width * renderer.getPixelRatio()) || canvas.height !== Math.floor(height * renderer.getPixelRatio())) {
      renderer.setSize(width, height, false);
    }
    camera.aspect = width / height;
    const focusSeat = document.getElementById('scene-viewport').dataset.focusSeat;
    const guest = focusSeat ? anchors[focusSeat] : undefined;
    camera.fov = guest ? 41 : camera.aspect < 1 ? 53 : 41;
    if (guest) {
      const center = guest.clone().multiplyScalar(.5);
      center.y = .55;
      const radial = new THREE.Vector3(guest.x, 0, guest.z).normalize();
      const distance = Math.max(5, 2.4 / (Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect));
      camera.position.copy(center).add(new THREE.Vector3(radial.z * distance * .8, distance * .6, -radial.x * distance * .8));
      camera.lookAt(center);
    } else {
      camera.position.set(.3, 7.0, 7.4);
      camera.lookAt(0, .26, 0);
    }
    for (const [index, group] of guests.entries()) {
      const visible = !guest || String(index) === focusSeat;
      if (group.visible !== visible) renderer.shadowMap.needsUpdate = true;
      group.visible = visible;
    }
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    for (const [seat, anchor] of Object.entries(anchors)) {
      const projected = anchor.clone().project(camera);
      const x = `${(projected.x * .5 + .5) * 100}%`;
      const y = `${(-projected.y * .5 + .5) * 100}%`;
      const label = document.querySelector(`[data-seat="${seat}"]`);
      if (label) {
        label.style.setProperty('--x', x);
        label.style.setProperty('--y', y);
      }
    }
    document.dispatchEvent(new CustomEvent('retreat-layout'));
    renderer.render(scene, camera);
  };
  document.getElementById('scene-viewport').dataset.ready = 'true';
  const lightSpeaker = (seat) => {
    for (const [index, material] of seatHighlights.entries()) {
      material.emissive.setHex(String(index) === String(seat) ? 0xc5a05e : 0x000000);
      material.emissiveIntensity = .25;
    }
    mira.intensity = seat === 'mira' ? 18 : 10;
  };
  lightSpeaker(document.getElementById('stage-line').dataset.anchor ?? 'mira');
  document.addEventListener('retreat-speaker', ({ detail: { seat } }) => {
    lightSpeaker(seat);
    draw();
  });
  // No animation loop: a deliberate camera change needs only one retained frame.
  document.addEventListener('retreat-focus', draw);
  draw();
  new ResizeObserver(draw).observe(canvas);
}

renderCircle().catch(textMode);
