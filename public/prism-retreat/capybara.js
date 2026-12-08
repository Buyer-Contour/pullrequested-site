import * as THREE from '/prism-bar/vendor/three.bundle.js';

const sphere = new THREE.SphereGeometry(1, 32, 24);
const hairMaterial = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: .56 });

function ellipsoid(parent, material, at, size, tilt = 0) {
  const mesh = new THREE.Mesh(sphere, material);
  mesh.position.set(...at);
  mesh.scale.set(...size);
  mesh.rotation.z = tilt;
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function coat(mesh, color, count, random) {
  const positions = [];
  const colors = [];
  const shade = new THREE.Color();
  const p = new THREE.Vector3();
  const flow = new THREE.Vector3();
  const axis = new THREE.Vector3(-1, 0, 0);
  mesh.updateMatrix();
  for (let i = 0; i < count; i++) {
    const y = random() * 2 - 1;
    const a = random() * Math.PI * 2;
    const r = Math.sqrt(1 - y * y);
    p.set(Math.cos(a) * r, y, Math.sin(a) * r);
    flow.copy(axis).addScaledVector(p, -axis.dot(p));
    const root = p.clone().multiplyScalar(1.001).applyMatrix4(mesh.matrix);
    const tip = p.clone().addScaledVector(flow, .035 + random() * .10)
      .normalize().multiplyScalar(1.02 + random() * .055).applyMatrix4(mesh.matrix);
    positions.push(root.x, root.y, root.z, tip.x, tip.y, tip.z);
    shade.copy(color).multiplyScalar(.46 + random() * .31);
    colors.push(shade.r, shade.g, shade.b);
    shade.copy(color).multiplyScalar(.86 + random() * .46 + Math.max(0, y) * .20);
    colors.push(shade.r, shade.g, shade.b);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  mesh.parent.add(new THREE.LineSegments(geometry, hairMaterial));
}

export function recliningCapybara(fur, seed) {
  const model = new THREE.Group();
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const material = (color) => new THREE.MeshStandardMaterial({ color, roughness: .93 });
  const pelt = new THREE.Color(fur);
  const coatBase = material(pelt);
  const belly = material(pelt.clone().lerp(new THREE.Color(0xb69069), .56));
  const face = material(pelt.clone().multiplyScalar(.83));
  const muzzle = material(pelt.clone().lerp(new THREE.Color(0x503d31), .5));
  const skin = material(0x59473c);
  const dark = material(0x352821);
  const claw = material(0x554b42);
  const furry = (base, at, size, count, tilt = 0) => {
    const mesh = ellipsoid(model, base, at, size, tilt);
    coat(mesh, base.color, count, random);
    return mesh;
  };

  furry(coatBase, [-.22, .40, 0], [.80, .35, .44], 4700, -.045);
  furry(belly, [-.27, .53, 0], [.64, .245, .40], 3200, -.05);
  furry(coatBase, [.35, .36, 0], [.51, .31, .35], 1900, -.16);
  furry(face, [.70, .31, 0], [.38, .26, .275], 2300, .22);
  furry(muzzle, [.94, .365, 0], [.25, .19, .221], 1200, .22);
  ellipsoid(model, muzzle, [1.09, .394, 0], [.122, .147, .18], .22);
  ellipsoid(model, skin, [1.174, .405, 0], [.053, .074, .137], .22);
  ellipsoid(model, face, [1.02, .484, 0], [.158, .064, .15], .22);

  for (const side of [-1, 1]) {
    const s = side;
    const ear = ellipsoid(model, face, [.56, .21, s * .255], [.095, .10, .070], -.45);
    ear.rotation.x = s * .33;
    ellipsoid(model, skin, [.569, .214, s * .302], [.057, .062, .026], -.45);
    ellipsoid(model, dark, [.775, .315, s * .238], [.064, .015, .035], .11);
    ellipsoid(model, muzzle, [.775, .337, s * .234], [.069, .017, .033], .11);
    ellipsoid(model, dark, [1.214, .427, s * .067], [.016, .024, .031], .24);
    ellipsoid(model, dark, [1.105, .486, s * .090], [.065, .009, .025], .22);

    const tuck = (random() - .5) * .045;
    furry(coatBase, [.28, .61, s * .262], [.144, .224, .118], 550, -.36);
    furry(face, [.36 + tuck, .774, s * .27], [.108, .162, .088], 425, .39);
    furry(coatBase, [-.67, .59, s * .285], [.224, .195, .155], 760, -.56);
    furry(face, [-.62, .783, s * .298], [.125, .165, .101], 490, -.36);
    for (const [x, y, z, direction, width] of [
      [.30 + tuck, .91, s * .27, -1, .028],
      [-.565, .925, s * .298, 1, .027],
    ]) {
      ellipsoid(model, skin, [x, y, z], [.11, .053, .097], direction * -.22);
      for (const offset of [-1, 0, 1]) {
        const tx = x + direction * (.076 - Math.abs(offset) * .013);
        const tz = z + offset * width * 2;
        ellipsoid(model, skin, [tx, y + .012, tz], [.065, .043, width], direction * -.17);
        ellipsoid(model, claw, [tx + direction * .050, y + .018, tz], [.023, .018, width * .49]);
      }
    }
  }
  return model;
}
