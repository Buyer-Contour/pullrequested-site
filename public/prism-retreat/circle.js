import * as THREE from '/prism-bar/vendor/three.bundle.js';

const canvas = document.getElementById('retreat-scene');
const assets = '/prism-bar/assets/';

async function renderCircle() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x131e18);
  const camera = new THREE.PerspectiveCamera(36, 1, .1, 40);
  camera.position.set(0, 9.2, 5.2);
  camera.lookAt(0, .1, 0);

  const loader = new THREE.TextureLoader();
  const texture = async (path, color = true) => {
    const map = await loader.loadAsync(assets + path);
    if (color) map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return map;
  };
  const surface = 'surfaces/cobblestone_floor_08/';
  const [stone, normalMap, roughnessMap, sleep, rest] = await Promise.all([
    texture(surface + 'diff.jpg'), texture(surface + 'nor_gl.jpg', false), texture(surface + 'rough.jpg', false),
    texture('capybaras/sleep.webp'), texture('capybaras/rest.webp'),
  ]);
  for (const map of [stone, normalMap, roughnessMap]) {
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(5, 5);
  }

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(16, 16), new THREE.MeshStandardMaterial({
    map: stone, normalMap, roughnessMap, color: 0x6b7763, roughness: .96,
  }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor, new THREE.HemisphereLight(0xb7c9b3, 0x473025, 1.65));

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
    const light = new THREE.PointLight(0xffb574, 7, 3.5);
    light.position.set(x, .52, z);
    scene.add(frame, light);
    glow(0xffa651, .78, x, .24, z, .5);
  }

  const mats = [0x696f53, 0x675849, 0x5b6857, 0x6c6149, 0x545e50, 0x5e6954];
  for (const [seat, color] of mats.entries()) {
    const angle = (seat + .5) * Math.PI / 3;
    const group = new THREE.Group();
    group.position.set(Math.cos(angle) * 2.33, 0, Math.sin(angle) * 2.33);
    group.rotation.y = -angle + Math.PI / 2;
    const mat = new THREE.Mesh(new THREE.BoxGeometry(2.02, .065, 1.21),
      new THREE.MeshStandardMaterial({ color, roughness: 1 }));
    mat.position.y = .045;
    group.add(mat);
    for (const side of [-1, 1]) {
      const edge = new THREE.Mesh(new THREE.BoxGeometry(1.96, .007, .028),
        new THREE.MeshStandardMaterial({ color: 0xa58b62, roughness: 1 }));
      edge.position.set(0, .081, side * .54);
      group.add(edge);
    }
    const map = seat % 3 === 1 ? rest : sleep;
    const size = seat % 2 ? 1.79 : 1.9;
    const capybara = new THREE.Mesh(new THREE.PlaneGeometry(size, size * map.image.height / map.image.width),
      new THREE.MeshLambertMaterial({ map, alphaTest: .1, color: seat % 2 ? 0xd1bb9c : 0xe2bb8b }));
    capybara.rotation.x = -Math.PI / 2;
    capybara.scale.y = -1;
    capybara.scale.x = seat % 2 ? -1 : 1;
    capybara.material.side = THREE.DoubleSide;
    capybara.position.y = .105;
    group.add(capybara);
    scene.add(group);
    const gap = angle + Math.PI / 6;
    lantern(Math.cos(gap) * 2.39, Math.sin(gap) * 2.39);
  }

  disk(scene, .68, .1, 0x454837, .055);
  disk(scene, .53, .04, 0x837353, .12);
  const mira = new THREE.PointLight(0xffdba1, 15, 5);
  mira.position.y = .9;
  scene.add(mira);
  glow(0xffd391, 2.35, 0, .63, 0, .95);
  glow(0xffeed2, .57, 0, .76, 0, 1);

  const draw = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };
  draw();
  new ResizeObserver(draw).observe(canvas);
}

renderCircle().catch(() => { canvas.hidden = true; });
