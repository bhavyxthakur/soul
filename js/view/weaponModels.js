import * as THREE from 'three';

// Procedural weapon meshes (original designs, built in metres).
// Convention: grip at the origin, blade along +Y, blade flat in the XY plane.
// Each model exposes `base` and `tip` markers used for the swing trail.

const iron = () => new THREE.MeshStandardMaterial({ color: 0x8a857c, metalness: 0.9, roughness: 0.38 });
const darkIron = () => new THREE.MeshStandardMaterial({ color: 0x2e2b28, metalness: 0.85, roughness: 0.55 });
const leather = () => new THREE.MeshStandardMaterial({ color: 0x2a1c14, metalness: 0, roughness: 0.9 });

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

function finish(group, baseY, tipY) {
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
  return group;
}

/** Ashen Greatsword: a crude, oversized slab of iron. ~2.4 m overall. */
export function createGreatsword() {
  const g = new THREE.Group();

  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.5, 10), leather());
  grip.position.y = -0.18;
  g.add(grip);

  const pommel = new THREE.Mesh(new THREE.OctahedronGeometry(0.05, 0), darkIron());
  pommel.position.y = -0.46;
  g.add(pommel);

  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.075, 0.09), darkIron());
  guard.position.y = 0.1;
  g.add(guard);

  // Broad, thick blade with a chipped, angled tip.
  const blade = new THREE.Mesh(
    extrudedBlade(
      [
        [-0.15, 0.14], [0.15, 0.14], [0.142, 1.7], [0.11, 1.78],
        [0.04, 1.98], [-0.142, 1.86], [-0.15, 1.2],
      ],
      0.045,
      0.012,
    ),
    iron(),
  );
  g.add(blade);

  // Dark fuller groove and a reinforcing ricasso plate.
  const fuller = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.25, 0.072), darkIron());
  fuller.position.y = 0.88;
  g.add(fuller);
  const ricasso = new THREE.Mesh(new THREE.BoxGeometry(0.31, 0.16, 0.075), darkIron());
  ricasso.position.y = 0.24;
  g.add(ricasso);

  return finish(g, 0.3, 1.92);
}

/** Moonless Katana: slender curved blade, black wrapped grip, dark iron guard. ~1.25 m overall. */
export function createKatana() {
  const g = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0xc8ccd4, metalness: 1, roughness: 0.18 });
  const wrap = new THREE.MeshStandardMaterial({ color: 0x14100f, metalness: 0, roughness: 0.85 });
  const accent = new THREE.MeshStandardMaterial({ color: 0x4a0d10, metalness: 0.2, roughness: 0.6 });

  const tsuka = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.019, 0.27, 8), wrap);
  tsuka.scale.z = 0.8; // oval grip
  tsuka.position.y = -0.03;
  g.add(tsuka);
  for (let i = 0; i < 5; i++) {
    // Diamond wrap bands.
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.0035, 4, 10), accent);
    band.rotation.x = Math.PI / 2;
    band.position.y = -0.14 + i * 0.055;
    g.add(band);
  }
  const kashira = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.018, 0.02, 8), darkIron());
  kashira.position.y = -0.175;
  g.add(kashira);
  const tsuba = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.008, 16), darkIron());
  tsuba.position.y = 0.11;
  g.add(tsuba);
  const habaki = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.03, 0.014), accent);
  habaki.position.y = 0.13;
  g.add(habaki);

  // Curved blade: spine offset grows quadratically toward the tip (sori).
  const L0 = 0.12;
  const L1 = 1.06;
  const curve = (y) => -0.055 * ((y - L0) / (L1 - L0)) ** 2;
  const pts = [];
  const N = 12;
  for (let i = 0; i <= N; i++) {
    const y = L0 + ((L1 - 0.06 - L0) * i) / N;
    pts.push([curve(y) + 0.015, y]); // cutting edge
  }
  pts.push([curve(L1) + 0.0, L1]); // kissaki
  for (let i = N; i >= 0; i--) {
    const y = L0 + ((L1 - 0.03 - L0) * i) / N;
    pts.push([curve(y) - 0.016, y]); // spine
  }
  const blade = new THREE.Mesh(extrudedBlade(pts, 0.005, 0.002), steel);
  g.add(blade);

  return finish(g, 0.2, 1.04);
}

export const WEAPON_MODELS = {
  greatsword: createGreatsword,
  katana: createKatana,
};
