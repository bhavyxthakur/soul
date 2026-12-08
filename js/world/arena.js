import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CONFIG } from '../config.js';
import { mulberry32 } from '../core/math.js';
import { radialTexture, sectorGeometry } from './geometry.js';
import { surfaceSet, surfaceMaterial, cloudTexture, bloodTexture } from './textures.js';

// Builds the visual arena from the shared layout: a ruined gothic courtyard under a cold moon.
// Weathered flagstone rings stained with old blood, a crumbling curtain wall, clustered columns
// joined by pointed arches, iron braziers, guttering candles and tattered banners. Beyond the
// walls: the order's barrow field — graves and oath-swords planted in the earth — watched over
// by colossal stone knights, then dead trees and a cathedral skyline sinking into fog.
// Purely visual: collision comes from js/sim/arenaLayout.js, and every solid thing here sits
// where the layout says it is.

const P = {
  skyTop: 0x04060c, skyMid: 0x0d1019, skyHorizon: 0x22273a, skyGlow: 0x6d7894,
  stoneTint: [0xffffff, 0xf2f0ee, 0xe6e4e2, 0xfaf6f0, 0xdedad8],
  bandTint: [0xb8b4b4, 0xaaa6a6, 0xc4bebc],
  grout: 0x09080a,
  iron: 0x16151a,
  brass: 0x4a3a24,
  wax: 0xcdbf9e,
  banner: 0x3a080e,
  bark: 0x1c1917,
  far: 0x0b0d13, farRoof: 0x0e1017,
};
// Texture palettes (sRGB 0-255): cold grey stone, darker floor stone, earth.
const STONE = { seed: 11, color: [98, 97, 102], vary: 0.4, cracks: 22, moss: 0.35, mossColor: [44, 52, 36], normal: 4 };
const FLOOR = { seed: 23, color: [84, 82, 86], vary: 0.38, cracks: 30, moss: 0.2, mossColor: [40, 46, 34], normal: 4.5 };
const EARTH = { seed: 37, color: [42, 39, 33], vary: 0.5, cracks: 0, moss: 0.5, mossColor: [33, 37, 26], normal: 2.5, base: 6 };

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _s = new THREE.Vector3();
const _v = new THREE.Vector3();
const _c = new THREE.Color();

/** Instanced mesh from a list of { x, y, z, rx, ry, rz, sx, sy, sz, color }. */
function instanced(geo, mat, items, { cast = true, receive = true } = {}) {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  mesh.count = items.length;
  items.forEach((it, i) => {
    _e.set(it.rx ?? 0, it.ry ?? 0, it.rz ?? 0, 'YXZ');
    _q.setFromEuler(_e);
    _s.set(it.sx ?? 1, it.sy ?? 1, it.sz ?? 1);
    _m.compose(_v.set(it.x, it.y, it.z), _q, _s);
    mesh.setMatrixAt(i, _m);
    mesh.setColorAt(i, _c.setHex(it.color ?? 0xffffff));
  });
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  return mesh;
}

function jitter(rand, hex, amount = 0.06) {
  _c.setHex(hex);
  const k = 1 + (rand() - 0.5) * 2 * amount;
  return _c.setRGB(Math.min(1, _c.r * k), Math.min(1, _c.g * k), Math.min(1, _c.b * k)).getHex();
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const std = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, ...extra });

/** Height of the ground outside the walls (flat, just below the courtyard, inside innerR). */
function terrainHeightFn(innerR) {
  return (x, z) => {
    const d = Math.hypot(x, z);
    const ramp = Math.min(1, Math.max(0, (d - innerR) / 30));
    const n = Math.sin(x * 0.11) * Math.cos(z * 0.13) + 0.5 * Math.sin(x * 0.27 + z * 0.19) + 0.25 * Math.cos(x * 0.53 - z * 0.41);
    return -0.15 + ramp * ramp * (1.6 + n * 1.8) + Math.max(0, d - 70) * 0.15;
  };
}

export function createArena(scene, renderer, layout) {
  const rand = mulberry32(1337);
  const G = CONFIG.graphics;
  const group = new THREE.Group();
  scene.add(group);
  const cameraBlockers = []; // meshes the camera must not pass through
  const animated = [];       // { update(time, dt) }

  const stone = surfaceSet('stone', STONE);
  const floorSet = surfaceSet('floor', FLOOR);
  const earth = surfaceSet('earth', EARTH);

  // ── Sky, fog, environment ───────────────────────────────────────────────
  const moonDir = new THREE.Vector3(-0.72, 0.46, -0.52).normalize();
  scene.fog = new THREE.Fog(G.fogColor, G.fogNear, G.fogFar);
  scene.background = new THREE.Color(P.skyTop);
  group.add(createSky(moonDir));
  {
    // Image-based light from the night sky: just enough for armour to catch a cold sheen.
    const envScene = new THREE.Scene();
    envScene.add(createSky(moonDir));
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(envScene, 0.04, 0.1, 1000).texture;
    scene.environmentIntensity = G.environmentIntensity;
    pmrem.dispose();
  }
  group.add(createStars(rand));
  group.add(createMoon(moonDir));
  const clouds = createClouds(rand, moonDir);
  group.add(clouds);

  // ── Lighting ────────────────────────────────────────────────────────────
  const moon = new THREE.DirectionalLight(0xb4c2e6, 2.5);
  moon.position.copy(moonDir).multiplyScalar(40);
  moon.castShadow = G.shadows;
  moon.shadow.mapSize.set(G.shadowMapSize, G.shadowMapSize);
  const sc = moon.shadow.camera;
  sc.left = sc.bottom = -28;
  sc.right = sc.top = 28;
  sc.near = 1;
  sc.far = 95;
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.035;
  group.add(moon);
  group.add(new THREE.HemisphereLight(0x56607e, 0x1a1514, 1.4));
  // Cold back light so armour silhouettes separate from the dark walls.
  const rim = new THREE.DirectionalLight(0x8c9ccc, 1.1);
  rim.position.set(22, 10, 16);
  group.add(rim);

  // ── Courtyard floor: concentric flagstone rings around a brass seal ─────
  const plazaR = layout.wallRadius - layout.wallThickness / 2 - 0.05;
  {
    const grout = new THREE.Mesh(new THREE.CircleGeometry(plazaR + 0.6, 72), std(P.grout, { roughness: 1 }));
    grout.rotation.x = -Math.PI / 2;
    grout.position.y = -0.09;
    grout.receiveShadow = true;
    group.add(grout);

    // Seal: dark slate disc, tarnished brass star, iron boss.
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.6, 0.14, 48), surfaceMaterial(floorSet, [1.2, 1.2], { color: 0x6a6870 }));
    disc.position.y = -0.07;
    const brass = std(P.brass, { metalness: 0.8, roughness: 0.62 });
    const star1 = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 0.15, 4), brass);
    star1.position.y = -0.075;
    const star2 = star1.clone();
    star2.rotation.y = Math.PI / 4;
    const boss = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.56, 0.18, 24), std(P.iron, { metalness: 0.8, roughness: 0.55 }));
    boss.position.y = -0.065;
    for (const m of [disc, star1, star2, boss]) {
      m.receiveShadow = true;
      group.add(m);
    }

    const ringW = 1.15;
    let ring = 0;
    const floorMat = surfaceMaterial(floorSet, [0.45, 0.45]);
    const bandMat = surfaceMaterial(floorSet, [0.7, 0.7], { color: 0x9a9498 });
    for (let r0 = 1.66; r0 < plazaR - 0.2; r0 += ringW, ring++) {
      const r1 = Math.min(plazaR, r0 + ringW);
      const mid = (r0 + r1) / 2;
      const band = ring % 4 === 3;
      const n = Math.max(8, Math.round((2 * Math.PI * mid) / (band ? 0.9 : 1.35)));
      const span = (2 * Math.PI) / n;
      const gap = 0.05 / mid;
      const geo = sectorGeometry(r0 + 0.04, r1 - 0.04, gap + 0.03 / mid, span - gap - 0.03 / mid, 0.1, 0.025);
      const offset = rand() * span;
      const items = [];
      for (let i = 0; i < n; i++) {
        if (r0 > 14 && rand() < 0.035) continue; // a few stones missing near the edge
        items.push({
          x: 0, y: (rand() - 0.5) * 0.03, z: 0,
          ry: offset + i * span,
          rx: (rand() - 0.5) * 0.014, rz: (rand() - 0.5) * 0.014,
          color: jitter(rand, pick(rand, band ? P.bandTint : P.stoneTint), 0.08),
        });
      }
      group.add(instanced(geo, band ? bandMat : floorMat, items, { cast: false }));
    }

    // Old blood soaked into the stones.
    const bloodTex = bloodTexture(17);
    for (let i = 0; i < 22; i++) {
      const a = rand() * Math.PI * 2;
      const r = 2 + rand() * 18;
      const s = 0.8 + rand() * 1.6;
      const stain = new THREE.Mesh(
        new THREE.PlaneGeometry(s, s),
        new THREE.MeshStandardMaterial({
          map: bloodTex, transparent: true, opacity: 0.45 + rand() * 0.3, depthWrite: false, roughness: 0.45, color: 0x8a6a60,
          polygonOffset: true, polygonOffsetFactor: -2,
        }),
      );
      stain.rotation.set(-Math.PI / 2, 0, rand() * Math.PI * 2);
      stain.position.set(Math.sin(a) * r, 0.004, Math.cos(a) * r);
      stain.receiveShadow = true;
      group.add(stain);
    }

    // Dead grass and weeds in the cracks near the walls.
    const tufts = [];
    for (let i = 0; i < 230; i++) {
      const a = rand() * Math.PI * 2;
      const r = 14 + Math.sqrt(rand()) * (plazaR - 14.3);
      for (let k = 0; k < 4; k++) {
        tufts.push({
          x: Math.sin(a) * r + (rand() - 0.5) * 0.18, y: 0.06, z: Math.cos(a) * r + (rand() - 0.5) * 0.18,
          rx: (rand() - 0.5) * 0.7, rz: (rand() - 0.5) * 0.7, ry: rand() * 3,
          sx: 0.5 + rand() * 0.4, sy: 0.6 + rand() * 1.1, sz: 0.5 + rand() * 0.4,
          color: jitter(rand, pick(rand, [0x3b3a2a, 0x2f3324, 0x45402c]), 0.15),
        });
      }
    }
    group.add(instanced(new THREE.ConeGeometry(0.025, 0.26, 3), std(0xffffff, { roughness: 1 }), tufts, { cast: false }));
  }

  // ── Ground outside the walls ────────────────────────────────────────────
  const terrainY = terrainHeightFn(layout.wallRadius + 0.4);
  group.add(createTerrain(terrainY, earth));

  // ── Curtain wall: weathered blocks, crenellations, breaches ─────────────
  {
    const WALL_SEGMENTS = 42;
    const segWidth = ((2 * Math.PI * layout.wallRadius) / WALL_SEGMENTS) * 1.04;
    const T = layout.wallThickness;
    const ROW = 0.78;
    const blocks = [];
    const merlons = [];
    const proxyMat = new THREE.MeshBasicMaterial();
    const place = (angle, lx, y, lz, sx, sy, sz, color, list, tilt = 0) => {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const r = layout.wallRadius - lz;
      list.push({ x: Math.sin(angle) * r + c * lx, y, z: Math.cos(angle) * r - s * lx, ry: angle, rz: tilt, rx: tilt * 0.5, sx, sy, sz, color });
    };
    for (let i = 0; i < WALL_SEGMENTS; i++) {
      const angle = (i / WALL_SEGMENTS) * Math.PI * 2;
      const collapsed = i % 7 === 3;
      const h = collapsed ? 0.6 + rand() * 0.8 : 3.4 + rand() * 3.0;
      const rows = Math.max(1, Math.round(h / ROW));
      for (let row = 0; row < rows; row++) {
        const top = row === rows - 1;
        // Irregular ashlar: random block widths, so no two courses line up.
        let x0 = -segWidth / 2;
        while (x0 < segWidth / 2 - 0.05) {
          let bw = 0.7 + rand() * 1.1;
          if (segWidth / 2 - (x0 + bw) < 0.45) bw = segWidth / 2 - x0;
          const lx = x0 + bw / 2;
          x0 += bw;
          if (top && !collapsed && rand() < 0.2) continue;
          const sy = ROW - 0.05 + (top ? (rand() - 0.5) * 0.16 : 0);
          // Lower courses darker and damper.
          const tint = jitter(rand, row < 2 ? 0xa8a6a8 : pick(rand, P.stoneTint), 0.12);
          place(angle, lx, row * ROW + sy / 2, (rand() - 0.5) * 0.12, bw - 0.05, sy, T + (rand() - 0.5) * 0.14, tint, blocks, (rand() - 0.5) * 0.02);
        }
      }
      if (!collapsed) {
        const n = Math.max(2, Math.round(segWidth / 0.9));
        for (let b = 0; b < n; b += 2) {
          if (rand() < 0.3) continue;
          const lx = -segWidth / 2 + (segWidth / n) * (b + 0.5);
          place(angle, lx, rows * ROW + 0.3, -T * 0.22, (segWidth / n) * 0.9, 0.6, T * 0.5, jitter(rand, pick(rand, P.stoneTint), 0.1), merlons);
        }
      } else {
        for (let k = 0; k < 6; k++) {
          const s = 0.35 + rand() * 0.45;
          place(angle, (rand() - 0.5) * segWidth * 0.8, s * 0.4, T / 2 + 0.1 + rand() * 0.5, s * 1.5, s, s * 1.1, jitter(rand, pick(rand, P.stoneTint), 0.12), blocks, (rand() - 0.5) * 0.6);
        }
      }
      const proxy = new THREE.Mesh(new THREE.BoxGeometry(segWidth, rows * ROW + (collapsed ? 0 : 0.6), T), proxyMat);
      proxy.position.set(Math.sin(angle) * layout.wallRadius, (rows * ROW) / 2, Math.cos(angle) * layout.wallRadius);
      proxy.rotation.y = angle;
      proxy.visible = false;
      group.add(proxy);
      cameraBlockers.push(proxy);
      if (rand() < 0.45) {
        const s = 0.3 + rand() * 0.4;
        place(angle + (rand() - 0.5) * 0.12, 0, s * 0.35, T / 2 + 0.25 + rand() * 0.3, s * 1.5, s, s * 1.1, jitter(rand, pick(rand, P.stoneTint), 0.12), blocks, (rand() - 0.5) * 0.5);
      }
    }
    const box = new THREE.BoxGeometry(1, 1, 1);
    const wallMat = surfaceMaterial(stone, [0.9, 0.55]);
    group.add(instanced(box, wallMat, blocks));
    group.add(instanced(box, wallMat, merlons));

    for (let i = 1; i < WALL_SEGMENTS; i += 6) {
      const angle = (i / WALL_SEGMENTS) * Math.PI * 2;
      const banner = createBanner(rand);
      const r = layout.wallRadius - T / 2 - 0.06;
      banner.position.set(Math.sin(angle) * r, 3.2, Math.cos(angle) * r);
      banner.rotation.y = angle + Math.PI;
      group.add(banner);
      animated.push({ update: (t) => (banner.children[0].rotation.x = Math.sin(t * 1.1 + i) * 0.025) });
    }
  }

  // ── Clustered columns, pointed arches, braziers, candles ────────────────
  const braziers = [];
  const pillarTop = new Map();
  const pillarMat = surfaceMaterial(stone, [1.5, 3]);
  const trimMat = surfaceMaterial(stone, [1, 0.3], { color: 0xb4b0b2 });
  const candles = [];
  for (const p of layout.pillars) {
    const g = new THREE.Group();
    g.position.set(p.x, 0, p.z);
    g.rotation.y = p.angle;
    group.add(g);
    const add = (geo, mat, y, blocker = false) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.y = y;
      m.castShadow = m.receiveShadow = true;
      g.add(m);
      if (blocker) cameraBlockers.push(m);
      return m;
    };
    add(new THREE.BoxGeometry(1.6, 0.3, 1.6), trimMat, 0.15);
    add(new THREE.BoxGeometry(1.3, 0.25, 1.3), pillarMat, 0.42);
    const shaftH = p.height - 0.55;
    // Gothic clustered column: a core shaft ringed by four slimmer shafts.
    add(new THREE.CylinderGeometry(0.4, 0.44, shaftH, 14), pillarMat, 0.55 + shaftH / 2, true);
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
      const sh = add(new THREE.CylinderGeometry(0.13, 0.14, shaftH, 8), pillarMat, 0.55 + shaftH / 2);
      sh.position.x = Math.sin(a) * 0.4;
      sh.position.z = Math.cos(a) * 0.4;
    }
    add(new THREE.CylinderGeometry(0.62, 0.62, 0.16, 14), trimMat, 0.63);
    if (shaftH > 3) add(new THREE.CylinderGeometry(0.58, 0.58, 0.12, 14), trimMat, 0.55 + shaftH * 0.55);
    if (!p.brazier && !p.broken) {
      add(new THREE.CylinderGeometry(0.75, 0.55, 0.35, 14), trimMat, p.height + 0.05);
      add(new THREE.BoxGeometry(1.3, 0.28, 1.3), pillarMat, p.height + 0.34, true);
    }
    if (p.broken) {
      for (let k = 0; k < 4; k++) {
        const chunk = add(new THREE.BoxGeometry(0.32, 0.3 + rand() * 0.45, 0.28), pillarMat, p.height + 0.1);
        const a = (k / 4) * Math.PI * 2;
        chunk.position.x = Math.sin(a) * 0.22;
        chunk.position.z = Math.cos(a) * 0.22;
        chunk.rotation.set((rand() - 0.5) * 0.4, a, (rand() - 0.5) * 0.4);
      }
    }
    if (p.brazier) braziers.push(createBrazier(group, p, animated));
    else if (rand() < 0.75) candles.push(...candleCluster(p, rand)); // guttering candles on the plinth step
    pillarTop.set(p.index, p.height + 0.48);
  }
  if (candles.length) addCandles(group, candles, animated);

  {
    const f = layout.fallen;
    const fallen = new THREE.Group();
    fallen.position.set(f.x, f.radius - 0.06, f.z);
    fallen.rotation.set(0, f.angle, Math.PI / 2, 'YXZ');
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(f.radius - 0.04, f.radius, f.length, 14), pillarMat);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(f.radius + 0.06, f.radius + 0.06, 0.14, 14), trimMat);
    band.position.y = -f.length * 0.25;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.3, 1.25), pillarMat);
    cap.position.y = f.length / 2 + 0.1;
    for (const m of [shaft, band, cap]) {
      m.castShadow = m.receiveShadow = true;
      fallen.add(m);
    }
    group.add(fallen);
    cameraBlockers.push(shaft);
  }

  const archMat = surfaceMaterial(stone, [0.35, 0.35]);
  for (const [a, b] of layout.arches) {
    const pa = layout.pillars[a];
    const pb = layout.pillars[b];
    const dx = pb.x - pa.x;
    const dz = pb.z - pa.z;
    const span = Math.hypot(dx, dz);
    const arch = new THREE.Mesh(pointedArchGeometry(span - 1.3, 0.6, 0.7), archMat);
    arch.position.set((pa.x + pb.x) / 2, Math.min(pillarTop.get(a), pillarTop.get(b)), (pa.z + pb.z) / 2);
    arch.rotation.y = Math.atan2(-dz, dx); // local X → pillar-to-pillar direction
    arch.castShadow = arch.receiveShadow = true;
    group.add(arch);
    cameraBlockers.push(arch);
  }

  // ── Beyond the walls ────────────────────────────────────────────────────
  createOutskirts(group, rand, layout, terrainY, stone);

  // ── Ground mist ─────────────────────────────────────────────────────────
  const mistTex = radialTexture([[0, 'rgba(150,158,175,0.5)'], [0.5, 'rgba(120,128,145,0.16)'], [1, 'rgba(100,108,125,0)']]);
  const mists = [];
  for (let i = 0; i < 40; i++) {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: mistTex, transparent: true, depthWrite: false, opacity: 0.1 + rand() * 0.1, color: 0x9aa2b8 }));
    const a = rand() * Math.PI * 2;
    const r = 3 + rand() * 25;
    m.position.set(Math.sin(a) * r, 0.35 + rand() * 0.6, Math.cos(a) * r);
    m.scale.set(10 + rand() * 6, 2.2 + rand() * 1.5, 1);
    m.userData = { a, r, speed: 0.01 + rand() * 0.02 };
    group.add(m);
    mists.push(m);
  }

  // ── Embers rising from the braziers ─────────────────────────────────────
  const EMBERS = 160;
  const emberPos = new Float32Array(EMBERS * 3);
  const emberVel = new Float32Array(EMBERS * 3);
  const emberLife = new Float32Array(EMBERS);
  const emberGeo = new THREE.BufferGeometry();
  emberGeo.setAttribute('position', new THREE.BufferAttribute(emberPos, 3));
  const embers = new THREE.Points(
    emberGeo,
    new THREE.PointsMaterial({
      color: 0xff8a30,
      size: 0.06,
      map: radialTexture([[0, 'rgba(255,255,255,1)'], [0.4, 'rgba(255,255,255,0.8)'], [1, 'rgba(255,255,255,0)']]),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  embers.frustumCulled = false;
  group.add(embers);
  function respawnEmber(i) {
    const b = braziers[i % braziers.length];
    emberPos[i * 3] = b.x + (Math.random() - 0.5) * 0.6;
    emberPos[i * 3 + 1] = b.y + Math.random() * 0.3;
    emberPos[i * 3 + 2] = b.z + (Math.random() - 0.5) * 0.6;
    emberVel[i * 3] = (Math.random() - 0.5) * 0.4;
    emberVel[i * 3 + 1] = 0.8 + Math.random() * 1.6;
    emberVel[i * 3 + 2] = (Math.random() - 0.5) * 0.4;
    emberLife[i] = 1 + Math.random() * 2.5;
  }
  for (let i = 0; i < EMBERS; i++) {
    respawnEmber(i);
    emberLife[i] *= Math.random();
  }

  // ── Per-frame animation (visual only, never affects gameplay) ───────────
  let time = 0;
  function update(dt) {
    time += dt;
    for (const b of braziers) {
      const flicker = Math.sin(time * 11 + b.seed) * 0.1 + Math.sin(time * 23.7 + b.seed * 2) * 0.07 + (Math.random() - 0.5) * 0.08;
      b.light.intensity = b.baseIntensity * (1 + flicker);
      b.glow.scale.setScalar(1.8 + flicker * 0.5);
    }
    for (let i = 0; i < EMBERS; i++) {
      emberLife[i] -= dt;
      if (emberLife[i] <= 0) respawnEmber(i);
      emberPos[i * 3] += (emberVel[i * 3] + Math.sin(time * 2 + i) * 0.3) * dt;
      emberPos[i * 3 + 1] += emberVel[i * 3 + 1] * dt;
      emberPos[i * 3 + 2] += (emberVel[i * 3 + 2] + Math.cos(time * 1.7 + i) * 0.3) * dt;
    }
    emberGeo.attributes.position.needsUpdate = true;
    for (const m of mists) {
      m.userData.a += m.userData.speed * dt;
      m.position.x = Math.sin(m.userData.a) * m.userData.r;
      m.position.z = Math.cos(m.userData.a) * m.userData.r;
    }
    clouds.rotation.y += dt * 0.003;
    for (const a of animated) a.update(time, dt);
  }

  return { group, cameraBlockers, update };
}

// ── Sky ───────────────────────────────────────────────────────────────────
function createSky(moonDir) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      top: { value: new THREE.Color(P.skyTop) },
      mid: { value: new THREE.Color(P.skyMid) },
      horizon: { value: new THREE.Color(P.skyHorizon) },
      glow: { value: new THREE.Color(P.skyGlow) },
      fogColor: { value: new THREE.Color(CONFIG.graphics.fogColor) },
      moonDir: { value: moonDir.clone() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 top, mid, horizon, glow, fogColor, moonDir;
      varying vec3 vDir;
      void main() {
        float y = vDir.y;
        vec3 c = mix(horizon, mid, smoothstep(0.0, 0.25, y));
        c = mix(c, top, smoothstep(0.25, 0.8, y));
        float m = max(dot(normalize(vDir), moonDir), 0.0);
        c += glow * pow(m, 10.0) * 0.45;
        c += glow * pow(m, 80.0) * 0.6;
        c = mix(c, fogColor, 1.0 - smoothstep(-0.02, 0.09, y));
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(350, 32, 16), mat);
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  return sky;
}

function createStars(rand) {
  const N = 350;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const a = rand() * Math.PI * 2;
    const y = 0.25 + rand() * 0.75;
    const r = Math.sqrt(1 - y * y);
    pos.set([Math.sin(a) * r * 300, y * 300, Math.cos(a) * r * 300], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const stars = new THREE.Points(
    geo,
    new THREE.PointsMaterial({
      color: 0xc8d0e8, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.45, depthWrite: false,
      map: radialTexture([[0, 'rgba(255,255,255,1)'], [0.5, 'rgba(255,255,255,0.5)'], [1, 'rgba(255,255,255,0)']]),
    }),
  );
  stars.renderOrder = -9;
  stars.frustumCulled = false;
  return stars;
}

function createMoon(moonDir) {
  // Pale, pitted disc with a cold halo.
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const halo = ctx.createRadialGradient(128, 128, 30, 128, 128, 128);
  halo.addColorStop(0, 'rgba(190,200,230,0.3)');
  halo.addColorStop(1, 'rgba(120,130,170,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);
  const disc = ctx.createRadialGradient(118, 118, 4, 128, 128, 40);
  disc.addColorStop(0, '#f4f1e6');
  disc.addColorStop(1, '#c2bfb6');
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.arc(128, 128, 40, 0, Math.PI * 2);
  ctx.fill();
  const r = mulberry32(9);
  for (let i = 0; i < 14; i++) {
    const a = r() * Math.PI * 2;
    const d = r() * 30;
    ctx.fillStyle = `rgba(120,118,112,${0.15 + r() * 0.25})`;
    ctx.beginPath();
    ctx.arc(128 + Math.cos(a) * d, 128 + Math.sin(a) * d, 2 + r() * 8, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, fog: false, depthWrite: false, transparent: true }));
  moon.position.copy(moonDir).multiplyScalar(260);
  moon.scale.setScalar(95);
  moon.renderOrder = -8;
  return moon;
}

/** Heavy, ragged cloud banks; those near the moon catch its light. */
function createClouds(rand, moonDir) {
  const g = new THREE.Group();
  const tex = cloudTexture(5);
  for (let i = 0; i < 26; i++) {
    const a = rand() * Math.PI * 2;
    const r = 130 + rand() * 80;
    const pos = new THREE.Vector3(Math.sin(a) * r, 35 + rand() * 50, Math.cos(a) * r);
    const toMoon = Math.max(0, pos.clone().normalize().dot(moonDir));
    const shade = 0.1 + toMoon ** 3 * 0.32;
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: tex, fog: false, depthWrite: false, transparent: true, opacity: 0.85, color: new THREE.Color(shade, shade * 1.03, shade * 1.15) }),
    );
    s.position.copy(pos);
    s.scale.set(90 + rand() * 80, 35 + rand() * 25, 1);
    s.material.rotation = (rand() - 0.5) * 0.3;
    s.renderOrder = -7;
    g.add(s);
  }
  return g;
}

function createTerrain(height, earth) {
  const SIZE = 420;
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, 110, 110);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, surfaceMaterial(earth, [70, 70]));
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Pointed (gothic) arch rib over an opening of width `w`, springing at y = 0.
 * Each side is an arc centred right of / left of the axis (radius 0.65 w), so the two
 * meet in a point at the apex. `t` is the rib's thickness, `depth` its extrusion.
 */
function pointedArchGeometry(w, t, depth) {
  const R = w * 0.65;
  const cx = R - w / 2; // centre of the left arc (to the right of the axis)
  const arc = (radius) => {
    const pts = [];
    const end = Math.acos(-cx / radius); // where the arc crosses x = 0
    for (let i = 0; i <= 18; i++) {
      const a = Math.PI - (Math.PI - end) * (i / 18);
      pts.push([cx + Math.cos(a) * radius, Math.sin(a) * radius]);
    }
    return pts; // springing … apex, left side
  };
  const inner = arc(R);
  const outer = arc(R + t);
  const shape = new THREE.Shape();
  shape.moveTo(outer[0][0], outer[0][1]);
  for (const [x, y] of outer) shape.lineTo(x, y); // outer left, up
  for (let i = outer.length - 2; i >= 0; i--) shape.lineTo(-outer[i][0], outer[i][1]); // outer right, down
  for (let i = 0; i < inner.length; i++) shape.lineTo(-inner[i][0], inner[i][1]); // inner right, up
  for (let i = inner.length - 2; i >= 0; i--) shape.lineTo(inner[i][0], inner[i][1]); // inner left, down
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 1 });
  g.translate(0, 0, -depth / 2);
  g.computeVertexNormals();
  return g;
}

/** A dead tree: crooked trunk and recursive bare branches, merged into one geometry. */
function deadTreeGeometry(seed) {
  const rand = mulberry32(seed);
  const parts = [];
  const up = new THREE.Vector3(0, 1, 0);
  const branch = (start, dir, len, radius, depth) => {
    const geo = new THREE.CylinderGeometry(radius * 0.62, radius, len, 5, 1);
    geo.translate(0, len / 2, 0);
    geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir));
    geo.translate(start.x, start.y, start.z);
    parts.push(geo.toNonIndexed());
    const end = start.clone().addScaledVector(dir, len);
    if (depth <= 0 || radius < 0.02) return;
    const n = depth > 2 ? 2 + Math.floor(rand() * 2) : 2;
    for (let i = 0; i < n; i++) {
      const d = dir.clone().add(new THREE.Vector3((rand() - 0.5) * 1.4, (rand() - 0.2) * 0.6, (rand() - 0.5) * 1.4)).normalize();
      branch(end, d, len * (0.55 + rand() * 0.2), radius * 0.6, depth - 1);
    }
  };
  branch(new THREE.Vector3(0, -0.3, 0), new THREE.Vector3((rand() - 0.5) * 0.2, 1, (rand() - 0.5) * 0.2).normalize(), 2.4 + rand(), 0.22, 4);
  const merged = mergeGeometries(parts);
  merged.computeVertexNormals();
  return merged;
}

/**
 * A knight statue on its plinth (about 2.3 units tall; scaled up in place): closed helm, broad
 * pauldrons, a cloak down the back, both gauntlets folded on the pommel of a sword whose point
 * rests on the plinth. Faces +Z. One merged geometry.
 */
function knightStatueGeometry() {
  const parts = [];
  const up = new THREE.Vector3(0, 1, 0);
  const add = (g, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, rx = 0) => {
    g = g.index ? g.toNonIndexed() : g;
    g.scale(sx, sy, sz);
    if (rx) g.rotateX(rx);
    g.translate(x, y, z);
    parts.push(g);
  };
  const limb = (a, b, r0, r1) => {
    const A = new THREE.Vector3(...a);
    const B = new THREE.Vector3(...b);
    const d = B.clone().sub(A);
    const g = new THREE.CylinderGeometry(r1, r0, d.length(), 14).toNonIndexed();
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, d.normalize()));
    const m = A.add(B).multiplyScalar(0.5);
    g.translate(m.x, m.y, m.z);
    parts.push(g);
  };
  // Plinth: stepped base.
  add(new THREE.BoxGeometry(1.5, 0.3, 1.2), 0, 0.15);
  add(new THREE.BoxGeometry(1.3, 0.22, 1.0), 0, 0.41);
  // Sabatons and greaves, cuisses.
  for (const sx of [-1, 1]) {
    add(new THREE.BoxGeometry(0.15, 0.08, 0.26), sx * 0.15, 0.56, 0.04);
    limb([sx * 0.15, 0.56, 0], [sx * 0.14, 0.98, 0], 0.075, 0.09);
    add(new THREE.SphereGeometry(0.085, 8, 6), sx * 0.14, 0.99, 0.03); // poleyn
    limb([sx * 0.14, 1.0, 0], [sx * 0.13, 1.34, 0], 0.095, 0.12);
  }
  // Fauld / tassets: a flared skirt of plate.
  add(new THREE.CylinderGeometry(0.24, 0.31, 0.3, 16), 0, 1.3, 0, 1, 1, 0.72);
  // Breastplate (wide at the chest, narrow at the waist) and a ridge down its centre.
  add(new THREE.CylinderGeometry(0.31, 0.22, 0.52, 16), 0, 1.68, 0, 1, 1, 0.66);
  add(new THREE.BoxGeometry(0.04, 0.42, 0.06), 0, 1.68, 0.19, 1, 1, 1, -0.12);
  add(new THREE.CylinderGeometry(0.13, 0.17, 0.08, 10), 0, 1.95, 0, 1, 1, 0.9); // gorget
  // Pauldrons, layered.
  for (const sx of [-1, 1]) {
    add(new THREE.SphereGeometry(0.17, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.6), sx * 0.33, 1.84, 0, 1.05, 0.9, 1.1);
    add(new THREE.SphereGeometry(0.16, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.45), sx * 0.35, 1.74, 0, 1.05, 0.9, 1.1);
    // Arms: elbows out, both gauntlets resting on the pommel at chest height.
    limb([sx * 0.35, 1.76, 0], [sx * 0.37, 1.47, 0.08], 0.08, 0.085);
    add(new THREE.SphereGeometry(0.078, 10, 8), sx * 0.37, 1.47, 0.08); // couter
    limb([sx * 0.37, 1.47, 0.08], [sx * 0.08, 1.56, 0.32], 0.088, 0.07);
    add(new THREE.SphereGeometry(0.08, 10, 8), sx * 0.075, 1.57, 0.33, 1, 0.8, 1.15); // gauntlet
  }
  // Greatsword: pommel between the hands, crossguard below, blade point sunk into the plinth.
  add(new THREE.SphereGeometry(0.06, 10, 8), 0, 1.66, 0.33);
  add(new THREE.CylinderGeometry(0.03, 0.03, 0.2, 8), 0, 1.5, 0.33);
  add(new THREE.BoxGeometry(0.62, 0.06, 0.08), 0, 1.38, 0.33);
  for (const sx of [-1, 1]) add(new THREE.SphereGeometry(0.04, 8, 6), sx * 0.32, 1.38, 0.33);
  add(new THREE.BoxGeometry(0.15, 0.78, 0.04), 0, 0.96, 0.33);
  add(new THREE.BoxGeometry(0.03, 0.74, 0.055), 0, 0.97, 0.33); // fuller ridge
  // Closed great helm with a raised crest and a visor ridge.
  add(new THREE.CylinderGeometry(0.115, 0.12, 0.2, 16), 0, 2.08, 0);
  add(new THREE.SphereGeometry(0.118, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), 0, 2.18, 0);
  add(new THREE.BoxGeometry(0.025, 0.12, 0.2), 0, 2.27, 0);
  add(new THREE.BoxGeometry(0.03, 0.18, 0.05), 0, 2.08, 0.11);
  add(new THREE.BoxGeometry(0.22, 0.02, 0.05), 0, 2.11, 0.1); // eye slit brow
  // Cloak: a flared half-cone hanging from the shoulders down the back to the plinth.
  add(new THREE.CylinderGeometry(0.3, 0.46, 1.42, 16, 1, false, Math.PI / 2, Math.PI), 0, 1.23, -0.04, 1, 1, 0.62);
  // Normals come from each part (flat across box faces, smooth round the curved plate).
  return mergeGeometries(parts);
}

function createOutskirts(group, rand, layout, terrainY, stone) {
  // Dead trees.
  const barkMat = std(P.bark, { roughness: 1 });
  const variants = [1, 2, 3, 4, 5].map((s) => ({ geo: deadTreeGeometry(s * 31), items: [] }));
  for (let i = 0; i < 60; i++) {
    const a = rand() * Math.PI * 2;
    const r = layout.wallRadius + 4 + rand() * 34;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    const s = 1.2 + rand() * 1.3;
    if (Math.abs(r - (layout.wallRadius + 13)) < 4) continue; // keep the statues' ring clear
    pick(rand, variants).items.push({ x, y: terrainY(x, z), z, ry: rand() * 6.28, rx: (rand() - 0.5) * 0.15, sx: s, sy: s * (0.9 + rand() * 0.4), sz: s, color: jitter(rand, 0xffffff, 0.15) });
  }
  for (const v of variants) group.add(instanced(v.geo, barkMat, v.items));

  // Barrow field of the fallen order: rounded headstones, and each knight's sword driven into
  // the earth over the grave, leaning with age.
  const graveMat = surfaceMaterial(stone, [0.5, 0.5]);
  const headstone = (() => {
    const s = new THREE.Shape();
    s.moveTo(-0.3, 0);
    s.lineTo(-0.3, 0.55);
    s.absarc(0, 0.55, 0.3, Math.PI, 0, true);
    s.lineTo(0.3, 0);
    s.lineTo(-0.3, 0);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 1, curveSegments: 8 });
    g.translate(0, 0, -0.06);
    return g;
  })();
  const plantedSword = mergeGeometries([
    new THREE.BoxGeometry(0.07, 1.05, 0.016).translate(0, 0.3, 0), // blade (its tip buried)
    new THREE.BoxGeometry(0.4, 0.045, 0.05).translate(0, 0.84, 0), // crossguard
    new THREE.CylinderGeometry(0.02, 0.022, 0.24, 6).toNonIndexed().translate(0, 0.98, 0),
    new THREE.IcosahedronGeometry(0.04, 0).translate(0, 1.12, 0), // pommel
  ].map((g) => (g.index ? g.toNonIndexed() : g)));
  const stones = [];
  const swords = [];
  for (let i = 0; i < 70; i++) {
    const a = rand() * Math.PI * 2;
    const r = layout.wallRadius + 2 + rand() * 12;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    const it = {
      x, y: terrainY(x, z) - 0.05, z, ry: a + (rand() - 0.5) * 0.5, rx: (rand() - 0.5) * 0.3, rz: (rand() - 0.5) * 0.35,
      sx: 0.8 + rand() * 0.5, sy: 0.8 + rand() * 0.6, sz: 1, color: jitter(rand, 0xd0ccc8, 0.15),
    };
    if (rand() < 0.55) {
      it.y += 0.05;
      it.sx = it.sy = it.sz = 1.1 + rand() * 0.4;
      it.color = jitter(rand, 0x8a8c94, 0.2);
      swords.push(it);
    } else stones.push(it);
  }
  group.add(instanced(headstone, graveMat, stones));
  group.add(instanced(plantedSword, std(0xffffff, { metalness: 0.75, roughness: 0.55 }), swords));

  // Colossal stone knights keeping watch over the field, hands folded on their swords.
  const CATHEDRAL_DIR = 2.3;
  const statueGeo = knightStatueGeometry();
  const statueMat = surfaceMaterial(stone, [0.6, 1.2], { color: 0xc4c6cc });
  for (let k = 0; k < 5; k++) {
    const angle = CATHEDRAL_DIR + Math.PI * (0.4 + 0.3 * k);
    const dist = layout.wallRadius + 13;
    const x = Math.sin(angle) * dist;
    const z = Math.cos(angle) * dist;
    const statue = new THREE.Mesh(statueGeo, statueMat);
    statue.position.set(x, terrainY(x, z) - 0.2, z);
    statue.rotation.y = Math.atan2(-x, -z); // facing the arena
    statue.scale.setScalar(5.2);
    statue.castShadow = statue.receiveShadow = true;
    group.add(statue);
  }

  // Boulders.
  const rocks = [];
  for (let i = 0; i < 40; i++) {
    const a = rand() * Math.PI * 2;
    const r = layout.wallRadius + 2 + rand() * 40;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    const s = 0.5 + rand() * 1.6;
    rocks.push({ x, y: terrainY(x, z) + s * 0.2, z, rx: rand() * 3, ry: rand() * 3, sx: s * 1.3, sy: s * 0.8, sz: s, color: jitter(rand, 0x9a9898, 0.15) });
  }
  group.add(instanced(new THREE.DodecahedronGeometry(1, 1), surfaceMaterial(stone, [1, 1]), rocks));

  // Cathedral skyline: a great nave with twin spired towers, plus scattered spires.
  const farMat = std(P.far, { roughness: 1 });
  const roofMat = std(P.farRoof, { roughness: 1 });
  const windowMat = new THREE.MeshBasicMaterial({ color: 0x4a170a, fog: false });
  const addTower = (x, z, w, h, roofH, sides, lit) => {
    const base = terrainY(x, z) - 0.5;
    const t = new THREE.Mesh(new THREE.CylinderGeometry(w / 2, w / 2 + 0.3, h, sides), farMat);
    t.position.set(x, base + h / 2, z);
    t.rotation.y = Math.PI / sides;
    group.add(t);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(w * 0.62, roofH, sides), roofMat);
    roof.position.set(x, base + h + roofH / 2, z);
    roof.rotation.y = t.rotation.y;
    group.add(roof);
    if (lit) {
      const toC = Math.atan2(-x, -z);
      const win = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 1.6), windowMat);
      win.position.set(x + Math.sin(toC) * (w / 2 + 0.35), base + h * 0.7, z + Math.cos(toC) * (w / 2 + 0.35));
      win.rotation.y = toC;
      group.add(win);
    }
  };
  const CATHEDRAL = CATHEDRAL_DIR; // direction (radians) of the cathedral from the arena
  {
    const cd = 78;
    const cx = Math.sin(CATHEDRAL) * cd;
    const cz = Math.cos(CATHEDRAL) * cd;
    const ground = terrainY(cx, cz);
    const nave = new THREE.Mesh(new THREE.BoxGeometry(14, 22, 40), farMat);
    nave.position.set(cx, ground + 10, cz);
    nave.rotation.y = CATHEDRAL;
    group.add(nave);
    // Pitched roof: a 4-sided pyramid stretched along the nave (the holder carries the
    // nave's heading so the stretch follows it).
    const roofHolder = new THREE.Group();
    roofHolder.position.set(cx, ground + 27, cz);
    roofHolder.rotation.y = CATHEDRAL;
    const naveRoof = new THREE.Mesh(new THREE.ConeGeometry(10, 12, 4, 1), roofMat);
    naveRoof.rotation.y = Math.PI / 4;
    roofHolder.add(naveRoof);
    roofHolder.scale.set(0.75, 1, 2.1);
    group.add(roofHolder);
    // Twin towers on the front facing the arena.
    const fx = cx - Math.sin(CATHEDRAL) * 22;
    const fz = cz - Math.cos(CATHEDRAL) * 22;
    for (const side of [-1, 1]) {
      addTower(fx + Math.cos(CATHEDRAL) * side * 8, fz - Math.sin(CATHEDRAL) * side * 8, 7, 38, 26, 8, true);
    }
    // Rose window between the towers, faintly lit from within.
    const rose = new THREE.Mesh(new THREE.RingGeometry(0.6, 2.6, 12, 1), new THREE.MeshBasicMaterial({ color: 0x3a0f08, fog: false }));
    rose.position.set(fx - Math.sin(CATHEDRAL) * 0.3, ground + 15, fz - Math.cos(CATHEDRAL) * 0.3);
    rose.rotation.y = CATHEDRAL + Math.PI;
    group.add(rose);
  }
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * Math.PI * 2 + rand() * 0.3;
    const diff = Math.atan2(Math.sin(angle - CATHEDRAL), Math.cos(angle - CATHEDRAL));
    if (Math.abs(diff) < 0.45) continue; // leave the cathedral clear
    const dist = 50 + rand() * 30;
    addTower(Math.sin(angle) * dist, Math.cos(angle) * dist, 3 + rand() * 3, 12 + rand() * 18, 8 + rand() * 12, rand() < 0.5 ? 4 : 8, rand() < 0.4);
  }

  // Mountains on the horizon.
  const mountMat = std(0x090a10, { roughness: 1 });
  for (let i = 0; i < 18; i++) {
    const angle = (i / 18) * Math.PI * 2 + rand() * 0.2;
    const dist = 130 + rand() * 40;
    const h = 30 + rand() * 50;
    const m = new THREE.Mesh(new THREE.ConeGeometry(25 + rand() * 25, h, 6 + Math.floor(rand() * 3)), mountMat);
    m.position.set(Math.sin(angle) * dist, h / 2 + 2, Math.cos(angle) * dist);
    m.rotation.y = rand() * Math.PI;
    group.add(m);
  }
}

/** Tattered pennant: dark crimson cloth with a ragged hem, tarnished emblem, iron rod. */
function createBanner(rand) {
  const g = new THREE.Group();
  const cloth = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(-0.45, 0);
  shape.lineTo(0.45, 0);
  shape.lineTo(0.45, -1.8);
  const teeth = 7; // ragged hem
  for (let i = 1; i <= teeth; i++) {
    const x = 0.45 - (0.9 * i) / teeth;
    shape.lineTo(x + 0.9 / teeth / 2, -1.95 - rand() * 0.45);
    shape.lineTo(x, -1.75 - rand() * 0.2);
  }
  shape.lineTo(-0.45, 0);
  const cl = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.02, bevelEnabled: false }), std(P.banner, { side: THREE.DoubleSide, roughness: 0.95 }));
  cl.castShadow = true;
  cloth.add(cl);
  const gold = std(0x6e5a32, { metalness: 0.6, roughness: 0.6 });
  const trim = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.08, 0.04), gold);
  trim.position.set(0, -0.12, 0.02);
  // Emblem: an inverted sword through a ring.
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.025, 6, 20), gold);
  ring.position.set(0, -0.95, 0.04);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.95, 0.02), gold);
  blade.position.set(0, -1.0, 0.045);
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.04, 0.02), gold);
  guard.position.set(0, -0.6, 0.045);
  cloth.add(trim, ring, blade, guard);
  g.add(cloth);
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.1, 8), std(P.iron, { metalness: 0.8, roughness: 0.5 }));
  rod.rotation.z = Math.PI / 2;
  rod.position.y = 0.02;
  g.add(rod);
  return g;
}

/** Animated fire: scrolling-noise flame shader for crossed planes (additive). */
function flameMaterial(seed) {
  return new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, seed: { value: seed } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float time, seed;
      varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
      }
      float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.1; a *= 0.5; } return v; }
      void main() {
        vec2 uv = vUv;
        float n = fbm(vec2(uv.x * 3.0 + seed, uv.y * 2.5 - time * 2.2 + seed));
        float x = (uv.x - 0.5) * 2.0;
        float width = (1.0 - uv.y) * 0.85 + 0.05;
        float shape = 1.0 - smoothstep(width * 0.55, width, abs(x + (n - 0.5) * 0.5 * uv.y));
        float f = shape * smoothstep(1.0, 0.25, uv.y + (n - 0.5) * 0.55) * smoothstep(0.0, 0.08, uv.y);
        vec3 col = mix(vec3(0.55, 0.06, 0.01), vec3(1.0, 0.38, 0.06), smoothstep(0.1, 0.6, f));
        col = mix(col, vec3(1.0, 0.72, 0.38), smoothstep(0.75, 1.0, f));
        gl_FragColor = vec4(col * f * 1.05, f);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
}

function createBrazier(group, p, animated) {
  const topY = p.height;
  const ironMat = std(P.iron, { metalness: 0.8, roughness: 0.55 });
  const g = new THREE.Group();
  g.position.set(p.x, topY, p.z);
  group.add(g);
  const bowlMat = ironMat.clone();
  bowlMat.side = THREE.DoubleSide;
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.3, 0.42, 16, 1, true), bowlMat);
  bowl.position.y = 0.21;
  bowl.castShadow = true;
  g.add(bowl);
  const lip = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.04, 6, 24), ironMat);
  lip.rotation.x = Math.PI / 2;
  lip.position.y = 0.42;
  g.add(lip);
  for (let k = 0; k < 8; k++) {
    // Spikes around the rim, leaning outward.
    const a = (k / 8) * Math.PI * 2;
    const spike = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.28, 5), ironMat);
    spike.position.set(Math.sin(a) * 0.62, 0.55, Math.cos(a) * 0.62);
    spike.rotation.set(Math.cos(a) * 0.3, 0, -Math.sin(a) * 0.3);
    g.add(spike);
  }
  const coals = new THREE.Mesh(
    new THREE.CylinderGeometry(0.55, 0.55, 0.06, 16),
    new THREE.MeshStandardMaterial({ color: 0x1a0600, emissive: 0xff4a0a, emissiveIntensity: 2.2, roughness: 1 }),
  );
  coals.position.y = 0.36;
  g.add(coals);

  const mat = flameMaterial(p.index * 3.7);
  for (let k = 0; k < 3; k++) {
    const f = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 1.6), mat);
    f.position.y = 0.38 + 0.8;
    f.rotation.y = (k / 3) * Math.PI;
    f.renderOrder = 2;
    g.add(f);
  }
  animated.push({ update: (t) => (mat.uniforms.time.value = t) });

  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: radialTexture([[0, 'rgba(255,120,50,0.3)'], [0.4, 'rgba(255,80,25,0.1)'], [1, 'rgba(255,60,10,0)']]),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  glow.position.set(p.x, topY + 0.9, p.z);
  group.add(glow);

  const light = new THREE.PointLight(0xff7a35, 13, 15, 1.7);
  light.position.set(p.x, topY + 1.2, p.z);
  light.castShadow = false;
  group.add(light);
  return { x: p.x, y: topY + 0.5, z: p.z, light, glow, baseIntensity: 13, seed: p.index * 1.7 };
}

/** A few candles of different heights on the plinth step facing the arena centre. */
function candleCluster(p, rand) {
  const out = [];
  const n = 3 + Math.floor(rand() * 4);
  const c = Math.cos(p.angle);
  const s = Math.sin(p.angle);
  for (let i = 0; i < n; i++) {
    // Local coordinates: x along the face, z = -0.72 (the inward strip of the lower step).
    const lx = (rand() - 0.5) * 1.2;
    const lz = -0.7 - rand() * 0.05;
    const h = 0.12 + rand() * 0.25;
    out.push({ x: p.x + lx * c + lz * s, z: p.z - lx * s + lz * c, y: 0.3, h, w: 0.035 + rand() * 0.025 });
  }
  return out;
}

function addCandles(group, list, animated) {
  const rand = mulberry32(77);
  const wax = list.map((c) => ({ x: c.x, y: c.y + c.h / 2, z: c.z, sx: c.w / 0.04, sy: c.h, sz: c.w / 0.04, color: jitter(rand, P.wax, 0.08) }));
  group.add(instanced(new THREE.CylinderGeometry(0.04, 0.042, 1, 8), std(0xffffff, { roughness: 0.6 }), wax, { cast: false }));
  const flameGeo = new THREE.ConeGeometry(0.018, 0.07, 6);
  flameGeo.translate(0, 0.035, 0);
  group.add(
    instanced(flameGeo, new THREE.MeshBasicMaterial({ color: 0xffb050 }), list.map((c) => ({ x: c.x, y: c.y + c.h + 0.01, z: c.z })), { cast: false, receive: false }),
  );
  const glowTex = radialTexture([[0, 'rgba(255,170,80,0.6)'], [1, 'rgba(255,120,40,0)']]);
  for (const c of list) {
    if (rand() < 0.5) continue;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    s.position.set(c.x, c.y + c.h + 0.04, c.z);
    s.scale.setScalar(0.35);
    group.add(s);
    animated.push({ update: (t) => s.scale.setScalar(0.3 + Math.sin(t * 13 + c.x * 7) * 0.04) });
  }
}
