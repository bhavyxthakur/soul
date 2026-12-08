import * as THREE from 'three';

// Procedural weapon meshes (original designs, built in metres): worn, dark forged steel,
// tarnished brass and old leather, to match the armoured knights and the ruined arena.
// Convention: grip at the origin, blade along +Y, blade flat in the XY plane.
// Each model exposes `base` and `tip` markers used for the swing trail.

const mat = (color, metalness, roughness) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
const PAL = {
  iron: () => mat(0x74727a, 0.6, 0.55),
  darkIron: () => mat(0x211f25, 0.85, 0.5),
  steel: () => mat(0xa4a8b2, 0.9, 0.34),
  leather: () => mat(0x2a1a12, 0, 0.85),
  wrap: () => mat(0x0e0c10, 0, 0.8),
  crimson: () => mat(0x4c0a12, 0.1, 0.6),
  gold: () => mat(0x8c6c36, 0.85, 0.42),
};

function extrudedBlade(points, thickness, bevel) {
  const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel * 1.4,
    bevelSegments: 1,
  });
  g.translate(0, 0, -thickness / 2);
  g.computeVertexNormals();
  return g;
}

function part(group, geo, material, y = 0, setup) {
  const m = new THREE.Mesh(geo, material);
  m.position.y = y;
  setup?.(m);
  group.add(m);
  return m;
}

function finish(group, baseY, tipY, offhandY = null) {
  group.traverse((o) => {
    if (o.isMesh) o.castShadow = true;
  });
  const base = new THREE.Object3D();
  base.position.y = baseY;
  const tip = new THREE.Object3D();
  tip.position.y = tipY;
  group.add(base, tip);
  group.userData.base = base;
  group.userData.tip = tip;
  if (offhandY !== null) {
    // Where the off hand closes on a two-handed grip (the view reaches the left hand to it).
    const off = new THREE.Object3D();
    off.position.y = offhandY;
    group.add(off);
    group.userData.offhand = off;
  }
  return group;
}

/**
 * Ashen Greatsword: less a sword than a slab of raw iron — far too big, too thick and too heavy,
 * edges hammered rather than honed and notched from use, held in two hands. ~2.3 m overall.
 */
export function createGreatsword() {
  const g = new THREE.Group();
  const dark = PAL.darkIron();
  const slab = mat(0x5c5a5e, 0.55, 0.68); // dull, pitted iron

  // Long two-hand grip (leather over a wooden core), iron collars and a heavy pommel.
  part(g, new THREE.CylinderGeometry(0.03, 0.032, 0.52, 12), PAL.leather(), -0.2);
  for (const y of [-0.44, -0.2, 0.04]) part(g, new THREE.CylinderGeometry(0.036, 0.036, 0.028, 12), dark, y);
  part(g, new THREE.CylinderGeometry(0.05, 0.062, 0.07, 10), dark, -0.5);
  // Plain, brutal crossguard: a thick iron bar.
  part(g, new THREE.BoxGeometry(0.46, 0.075, 0.11), dark, 0.1);
  for (const x of [-0.24, 0.24]) part(g, new THREE.BoxGeometry(0.06, 0.1, 0.12), dark, 0.1, (m) => (m.position.x = x));

  // The slab: broad and parallel-sided almost to the end, a blunt angled tip; the edges are
  // notched with chips and dents (fixed pattern, so both players' swords look the same).
  const W = 0.165;
  const pts = [[-W, 0.14], [W, 0.14]];
  const notch = (side, y, depth) => {
    const x = side * W;
    pts.push([x, y - 0.03], [x - side * depth, y], [x, y + 0.025]);
  };
  // right edge, bottom → top
  notch(1, 0.62, 0.02);
  notch(1, 1.15, 0.028);
  notch(1, 1.58, 0.016);
  pts.push([W, 1.86], [W - 0.03, 1.98], [0.06, 2.08], [-0.05, 2.06]);
  // left edge, top → bottom
  const left = [];
  for (const [y, d] of [[1.7, 0.022], [1.28, 0.018], [0.86, 0.03], [0.4, 0.014]]) {
    left.push([-W, y + 0.025], [-W + d, y], [-W, y - 0.03]);
  }
  pts.push([-W, 1.92], ...left);
  part(g, extrudedBlade(pts, 0.062, 0.012), slab);
  // Hammer-forged ridge down the middle and a riveted reinforcing plate above the guard.
  part(g, new THREE.BoxGeometry(0.05, 1.72, 0.082), dark, 1.0);
  part(g, new THREE.BoxGeometry(0.33, 0.2, 0.085), dark, 0.25);
  for (const x of [-0.11, 0.11]) part(g, new THREE.CylinderGeometry(0.018, 0.018, 0.1, 10), PAL.iron(), 0.25, (m) => {
    m.position.x = x;
    m.rotation.x = Math.PI / 2;
  });

  return finish(g, 0.3, 2.0, -0.17);
}

/** Moonless Katana: slender curved blade, black wrapped grip, dark iron guard. ~1.25 m overall. */
export function createKatana() {
  const g = new THREE.Group();
  const accent = PAL.crimson();

  part(g, new THREE.CylinderGeometry(0.019, 0.021, 0.27, 12), PAL.wrap(), -0.03, (m) => (m.scale.z = 0.8));
  for (let i = 0; i < 5; i++) {
    // Diamond wrap bands.
    part(g, new THREE.TorusGeometry(0.021, 0.0045, 4, 10), accent, -0.14 + i * 0.055, (m) => (m.rotation.x = Math.PI / 2));
  }
  part(g, new THREE.CylinderGeometry(0.023, 0.02, 0.024, 12), PAL.darkIron(), -0.175);
  part(g, new THREE.CylinderGeometry(0.052, 0.052, 0.012, 12), PAL.gold(), 0.11);
  part(g, new THREE.BoxGeometry(0.036, 0.032, 0.016), accent, 0.13);

  // Curved blade: spine offset grows quadratically toward the tip (sori).
  const L0 = 0.12;
  const L1 = 1.06;
  const curve = (y) => -0.055 * ((y - L0) / (L1 - L0)) ** 2;
  const pts = [];
  const N = 8;
  for (let i = 0; i <= N; i++) {
    const y = L0 + ((L1 - 0.06 - L0) * i) / N;
    pts.push([curve(y) + 0.017, y]); // cutting edge
  }
  pts.push([curve(L1), L1]); // kissaki
  for (let i = N; i >= 0; i--) {
    const y = L0 + ((L1 - 0.03 - L0) * i) / N;
    pts.push([curve(y) - 0.018, y]); // spine
  }
  part(g, extrudedBlade(pts, 0.006, 0.003), PAL.steel());

  return finish(g, 0.2, 1.04);
}

/** Thornveil Rapier: a long needle of pale steel behind a gilded swept hilt. ~1.3 m overall. */
export function createRapier() {
  const g = new THREE.Group();
  const gold = PAL.gold();

  // Grip: crimson wrap between gold ferrules, round pommel.
  part(g, new THREE.CylinderGeometry(0.018, 0.021, 0.2, 12), PAL.crimson(), -0.02);
  for (const y of [-0.12, 0.08]) part(g, new THREE.CylinderGeometry(0.024, 0.024, 0.022, 12), gold, y);
  part(g, new THREE.IcosahedronGeometry(0.04, 2), gold, -0.16);

  // Swept hilt: shallow cup, straight quillons with ball ends, knuckle bow down to the pommel.
  part(g, new THREE.SphereGeometry(0.075, 16, 6, 0, Math.PI * 2, 0, Math.PI / 2.4), gold, 0.1, (m) => (m.rotation.x = Math.PI));
  part(g, new THREE.CylinderGeometry(0.009, 0.009, 0.3, 12), gold, 0.12, (m) => (m.rotation.z = Math.PI / 2));
  for (const x of [-0.155, 0.155]) part(g, new THREE.IcosahedronGeometry(0.018, 1), gold, 0.12, (m) => (m.position.x = x));
  part(g, new THREE.TorusGeometry(0.135, 0.008, 6, 20, Math.PI), gold, -0.02, (m) => {
    m.rotation.z = -Math.PI / 2; // half-ring from the guard (top) round to the pommel (bottom)
    m.position.x = 0.0;
    m.scale.set(0.55, 1, 1);
  });
  part(g, new THREE.TorusGeometry(0.06, 0.007, 6, 16), gold, 0.15, (m) => (m.rotation.y = Math.PI / 2));

  // Needle blade: narrow taper to a sharp point, with a slim ricasso.
  part(g, new THREE.BoxGeometry(0.03, 0.08, 0.012), PAL.darkIron(), 0.19);
  part(
    g,
    extrudedBlade(
      [[-0.014, 0.22], [0.014, 0.22], [0.011, 0.9], [0.004, 1.15], [0, 1.18], [-0.004, 1.15], [-0.011, 0.9]],
      0.006,
      0.003,
    ),
    PAL.steel(),
  );

  g.userData.offhandPose = 'behind'; // fought one-handed, the off hand behind the back
  return finish(g, 0.25, 1.16);
}

export const WEAPON_MODELS = {
  greatsword: createGreatsword,
  katana: createKatana,
  rapier: createRapier,
};
