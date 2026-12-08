import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { mulberry32 } from '../core/math.js';
import { radialTexture, sectorGeometry } from './geometry.js';

// Builds the visual arena from the shared layout: a ruined moonlit courtyard in the same
// chunky, low-poly, flat-shaded style as the KayKit knight — concentric flagstone rings,
// stacked-block curtain walls with crenellations, octagonal pillars and arches, braziers with
// faceted flames, banners, and pines, graves and castle silhouettes under a twilight sky.
// Purely visual: collision comes from js/sim/arenaLayout.js, and every solid thing here sits
// where the layout says it is.

// One palette for the whole scene (cool lavender stone, deep teal greens, warm fire, gold trim).
const P = {
  skyTop: 0x0b0f2a, skyMid: 0x222650, skyHorizon: 0x4a3b66, skyGlow: 0x9c6a78,
  stone: [0x9b96aa, 0x8f8a9f, 0xa7a1b3, 0x88839a, 0x938ea4],
  stoneBand: [0x6d6984, 0x625e79, 0x77728c],
  wall: [0x84849a, 0x8e8ea3, 0x7a7a90, 0x9494a8, 0x75758b],
  pillar: 0xa29db1, pillarDark: 0x7b7690,
  grout: 0x23202f,
  slate: 0x37344c, gold: 0xc9a253,
  grass: [0x2d4a45, 0x32534b, 0x29443f, 0x37594d, 0x2b4640],
  rock: 0x5d596f,
  iron: 0x2f2b3a,
  banner: 0x7c1f2f, bannerDark: 0x5a1422,
  far: 0x2a2b52, farRoof: 0x34305a,
  pine: [0x1d3b3d, 0x22453f, 0x183236],
  trunk: 0x3b2a2c,
  cloud: 0x34355f,
};

const flat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.92, metalness: 0, ...extra });
/** White material for instanced meshes (colour per instance). */
const flatInstanced = (extra = {}) => flat(0xffffff, extra);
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

/** Slight brightness jitter so neighbouring stones never look copy-pasted. */
function jitter(rand, hex, amount = 0.06) {
  _c.setHex(hex);
  const k = 1 + (rand() - 0.5) * 2 * amount;
  return _c.setRGB(Math.min(1, _c.r * k), Math.min(1, _c.g * k), Math.min(1, _c.b * k)).getHex();
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];

/** Height of the rolling ground outside the walls (flat, just below the courtyard, inside innerR). */
function terrainHeightFn(innerR) {
  return (x, z) => {
    const d = Math.hypot(x, z);
    const ramp = Math.min(1, Math.max(0, (d - innerR) / 30));
    const n = Math.sin(x * 0.11) * Math.cos(z * 0.13) + 0.5 * Math.sin(x * 0.27 + z * 0.19) + 0.25 * Math.cos(x * 0.53 - z * 0.41);
    return -0.15 + ramp * ramp * (2.2 + n * 2.2) + Math.max(0, d - 70) * 0.18;
  };
}

export function createArena(scene, renderer, layout) {
  const rand = mulberry32(1337);
  const G = CONFIG.graphics;
  const group = new THREE.Group();
  scene.add(group);
  const cameraBlockers = []; // meshes the camera must not pass through
  const animated = [];       // { update(time, dt) }

  // ── Sky, fog, environment ───────────────────────────────────────────────
  const moonDir = new THREE.Vector3(-0.78, 0.5, -0.38).normalize(); // from the side: both duellists catch it
  scene.fog = new THREE.Fog(G.fogColor, G.fogNear, G.fogFar);
  scene.background = new THREE.Color(P.skyTop);
  const sky = createSky(moonDir);
  group.add(sky);
  // Image-based light from the sky itself (soft, matches the palette) for the knights' metal.
  {
    const envScene = new THREE.Scene();
    envScene.add(createSky(moonDir));
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(envScene, 0.04, 0.1, 1000).texture;
    scene.environmentIntensity = G.environmentIntensity;
    pmrem.dispose();
  }
  group.add(createStars(rand));
  group.add(createMoon(moonDir));
  const clouds = createClouds(rand);
  group.add(clouds);

  // ── Lighting ────────────────────────────────────────────────────────────
  const moon = new THREE.DirectionalLight(0xc6ccff, 1.9);
  moon.position.copy(moonDir).multiplyScalar(30);
  moon.castShadow = G.shadows;
  moon.shadow.mapSize.set(G.shadowMapSize, G.shadowMapSize);
  const sc = moon.shadow.camera;
  sc.left = sc.bottom = -22;
  sc.right = sc.top = 22;
  sc.near = 1;
  sc.far = 70;
  moon.shadow.bias = -0.0005;
  moon.shadow.normalBias = 0.04;
  group.add(moon);
  group.add(new THREE.HemisphereLight(0x8e95c8, 0x30283a, 1.3));
  // Faint warm rim from the opposite side so silhouettes read against the dark walls.
  const rim = new THREE.DirectionalLight(0xffc09a, 0.7);
  rim.position.set(18, 7, 9);
  group.add(rim);

  // ── Courtyard floor: concentric flagstone rings around a slate medallion ─
  const plazaR = layout.wallRadius - layout.wallThickness / 2 - 0.05;
  {
    const grout = new THREE.Mesh(new THREE.CircleGeometry(plazaR + 0.6, 72), flat(P.grout));
    grout.rotation.x = -Math.PI / 2;
    grout.position.y = -0.09;
    grout.receiveShadow = true;
    group.add(grout);

    // Medallion: slate disc, gold eight-point star, slate centre.
    const med = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.6, 0.14, 16), flat(P.slate));
    disc.position.y = -0.07;
    const star1 = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.15, 0.16, 4), flat(0x9c7c3c, { metalness: 0.25, roughness: 0.75 }));
    star1.position.y = -0.07;
    const star2 = star1.clone();
    star2.rotation.y = Math.PI / 4;
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.18, 8), flat(P.slate));
    core.position.y = -0.07;
    med.add(disc, star1, star2, core);
    med.traverse((o) => o.isMesh && (o.receiveShadow = true));
    group.add(med);

    const ringW = 1.15;
    let ring = 0;
    for (let r0 = 1.66; r0 < plazaR - 0.2; r0 += ringW, ring++) {
      const r1 = Math.min(plazaR, r0 + ringW);
      const mid = (r0 + r1) / 2;
      const n = Math.max(8, Math.round((2 * Math.PI * mid) / (ring % 4 === 3 ? 0.9 : 1.35)));
      const span = (2 * Math.PI) / n;
      const gap = 0.06 / mid;
      const geo = sectorGeometry(r0 + 0.05, r1 - 0.05, gap + 0.035 / mid, span - gap - 0.035 / mid, 0.1, 0.03);
      const band = ring % 4 === 3;
      const offset = rand() * span;
      const items = [];
      for (let i = 0; i < n; i++) {
        if (r0 > 9 && rand() < 0.03) continue; // a few missing stones near the edge
        items.push({
          x: 0, y: (rand() - 0.5) * 0.025, z: 0,
          ry: offset + i * span,
          rx: (rand() - 0.5) * 0.012, rz: (rand() - 0.5) * 0.012,
          color: jitter(rand, pick(rand, band ? P.stoneBand : P.stone), 0.05),
        });
      }
      group.add(instanced(geo, flatInstanced(), items, { cast: false }));
    }

    // Weeds poking out between the outer stones.
    const tufts = [];
    for (let i = 0; i < 140; i++) {
      const a = rand() * Math.PI * 2;
      const r = 9 + Math.sqrt(rand()) * (plazaR - 9.3);
      for (let k = 0; k < 3; k++) {
        tufts.push({
          x: Math.sin(a) * r + (rand() - 0.5) * 0.16, y: 0.05, z: Math.cos(a) * r + (rand() - 0.5) * 0.16,
          rx: (rand() - 0.5) * 0.5, rz: (rand() - 0.5) * 0.5, ry: rand() * 3,
          sx: 0.6 + rand() * 0.5, sy: 0.6 + rand() * 0.9, sz: 0.6 + rand() * 0.5,
          color: jitter(rand, pick(rand, P.grass), 0.12),
        });
      }
    }
    group.add(instanced(new THREE.ConeGeometry(0.035, 0.22, 3), flatInstanced(), tufts, { cast: false }));
  }

  // ── Ground outside the walls: low-poly rolling grass ───────────────────
  const terrainY = terrainHeightFn(layout.wallRadius + 0.4);
  group.add(createTerrain(rand, terrainY));

  // ── Curtain wall: stacked blocks, crenellations, breaches ───────────────
  {
    const WALL_SEGMENTS = 30;
    const segWidth = ((2 * Math.PI * layout.wallRadius) / WALL_SEGMENTS) * 1.04;
    const T = layout.wallThickness;
    const ROW = 0.78;
    const blocks = [];
    const merlons = [];
    const proxyMat = new THREE.MeshBasicMaterial();
    const place = (angle, lx, y, lz, sx, sy, sz, color, list, tilt = 0) => {
      // Segment-local (x along the wall, z toward the centre) → world.
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const r = layout.wallRadius - lz;
      list.push({
        x: Math.sin(angle) * r + c * lx, y, z: Math.cos(angle) * r - s * lx,
        ry: angle, rz: tilt, rx: tilt * 0.5, sx, sy, sz, color,
      });
    };
    for (let i = 0; i < WALL_SEGMENTS; i++) {
      const angle = (i / WALL_SEGMENTS) * Math.PI * 2;
      const collapsed = i % 7 === 3; // a few breaches to see the ruins beyond
      const h = collapsed ? 0.6 + rand() * 0.8 : 3.2 + rand() * 2.8;
      const rows = Math.max(1, Math.round(h / ROW));
      for (let row = 0; row < rows; row++) {
        const top = row === rows - 1;
        const count = Math.max(2, Math.round(segWidth / 1.45));
        const bw = segWidth / count;
        const shift = row % 2 ? bw / 2 : 0;
        for (let b = 0; b < count; b++) {
          if (top && !collapsed && rand() < 0.18) continue; // weathered top edge
          const lx = -segWidth / 2 + bw * (b + 0.5) + shift;
          if (lx > segWidth / 2 + 0.01) continue;
          const sy = ROW - 0.07 + (top ? (rand() - 0.5) * 0.16 : 0);
          place(angle, lx, row * ROW + sy / 2, (rand() - 0.5) * 0.1, bw - 0.07, sy, T + (rand() - 0.5) * 0.12, jitter(rand, pick(rand, P.wall), 0.05), blocks);
        }
      }
      if (!collapsed) {
        // Crenellations on the outer half of the wall top.
        const n = Math.max(2, Math.round(segWidth / 0.9));
        for (let b = 0; b < n; b += 2) {
          if (rand() < 0.25) continue;
          const lx = -segWidth / 2 + (segWidth / n) * (b + 0.5);
          place(angle, lx, rows * ROW + 0.3, -T * 0.22, (segWidth / n) * 0.9, 0.6, T * 0.5, jitter(rand, pick(rand, P.wall), 0.05), merlons);
        }
      } else {
        // Breach: tumbled blocks spilling inwards.
        for (let k = 0; k < 6; k++) {
          const s = 0.35 + rand() * 0.45;
          place(angle, (rand() - 0.5) * segWidth * 0.8, s * 0.4, T / 2 + 0.1 + rand() * 0.5, s * 1.5, s, s * 1.1, jitter(rand, pick(rand, P.wall), 0.08), blocks, (rand() - 0.5) * 0.6);
        }
      }
      // Invisible collision proxy for the camera (cheaper than raycasting every block).
      const proxy = new THREE.Mesh(new THREE.BoxGeometry(segWidth, rows * ROW + (collapsed ? 0 : 0.6), T), proxyMat);
      proxy.position.set(Math.sin(angle) * layout.wallRadius, (rows * ROW) / 2, Math.cos(angle) * layout.wallRadius);
      proxy.rotation.y = angle;
      proxy.visible = false;
      group.add(proxy);
      cameraBlockers.push(proxy);

      // Fallen blocks at the foot of the wall.
      if (rand() < 0.45) {
        const s = 0.3 + rand() * 0.4;
        place(angle + (rand() - 0.5) * 0.12, 0, s * 0.35, T / 2 + 0.25 + rand() * 0.3, s * 1.5, s, s * 1.1, jitter(rand, pick(rand, P.wall), 0.08), blocks, (rand() - 0.5) * 0.5);
      }
    }
    const box = new THREE.BoxGeometry(1, 1, 1);
    group.add(instanced(box, flatInstanced(), blocks));
    group.add(instanced(box, flatInstanced(), merlons));

    // Banners on the inner face of tall segments.
    for (let i = 1; i < WALL_SEGMENTS; i += 5) {
      const angle = (i / WALL_SEGMENTS) * Math.PI * 2;
      const banner = createBanner();
      const r = layout.wallRadius - T / 2 - 0.06;
      banner.position.set(Math.sin(angle) * r, 3.0, Math.cos(angle) * r);
      banner.rotation.y = angle + Math.PI;
      group.add(banner);
      animated.push({ update: (t) => (banner.children[0].rotation.x = Math.sin(t * 1.3 + i) * 0.03) });
    }
  }

  // ── Pillars, arches and braziers ────────────────────────────────────────
  const braziers = [];
  const pillarTop = new Map();
  const stoneMat = flat(P.pillar);
  const stoneDarkMat = flat(P.pillarDark);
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
    // Two-step plinth (footprint matches the collision radius).
    add(new THREE.BoxGeometry(1.6, 0.3, 1.6), stoneDarkMat, 0.15);
    add(new THREE.BoxGeometry(1.3, 0.25, 1.3), stoneMat, 0.42);
    const shaftH = p.height - 0.55;
    add(new THREE.CylinderGeometry(0.44, 0.5, shaftH, 8), stoneMat, 0.55 + shaftH / 2, true);
    add(new THREE.CylinderGeometry(0.55, 0.55, 0.16, 8), stoneDarkMat, 0.63);
    if (shaftH > 3) add(new THREE.CylinderGeometry(0.5, 0.5, 0.14, 8), stoneDarkMat, 0.55 + shaftH * 0.55);

    if (!p.brazier && !p.broken) {
      add(new THREE.BoxGeometry(1.0, 0.22, 1.0), stoneDarkMat, p.height + 0.05);
      add(new THREE.BoxGeometry(1.25, 0.3, 1.25), stoneMat, p.height + 0.3, true);
    }
    if (p.broken) {
      // Jagged break: a few chunks still standing on the stump.
      for (let k = 0; k < 4; k++) {
        const chunk = add(new THREE.BoxGeometry(0.35, 0.3 + rand() * 0.4, 0.3), stoneMat, p.height + 0.1);
        const a = (k / 4) * Math.PI * 2;
        chunk.position.x = Math.sin(a) * 0.22;
        chunk.position.z = Math.cos(a) * 0.22;
        chunk.rotation.set((rand() - 0.5) * 0.4, a, (rand() - 0.5) * 0.4);
      }
    }
    if (p.brazier) braziers.push(createBrazier(group, p));
    pillarTop.set(p.index, p.height + 0.45);
  }

  // The broken pillar's fallen top half (collision lives in layout.debris).
  {
    const f = layout.fallen;
    const fallen = new THREE.Group();
    fallen.position.set(f.x, f.radius - 0.06, f.z);
    fallen.rotation.set(0, f.angle, Math.PI / 2, 'YXZ'); // lay the +Y axis down along the ring tangent
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(f.radius - 0.04, f.radius, f.length, 8), stoneMat);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(f.radius + 0.05, f.radius + 0.05, 0.16, 8), stoneDarkMat);
    band.position.y = -f.length * 0.25;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.3, 1.25), stoneMat);
    cap.position.y = f.length / 2 + 0.1;
    for (const m of [shaft, band, cap]) {
      m.castShadow = m.receiveShadow = true;
      fallen.add(m);
    }
    group.add(fallen);
    cameraBlockers.push(shaft);
  }

  for (const [a, b] of layout.arches) {
    const pa = layout.pillars[a];
    const pb = layout.pillars[b];
    const dx = pb.x - pa.x;
    const dz = pb.z - pa.z;
    const span = Math.hypot(dx, dz);
    const arch = new THREE.Group();
    arch.position.set((pa.x + pb.x) / 2, Math.min(pillarTop.get(a), pillarTop.get(b)), (pa.z + pb.z) / 2);
    arch.rotation.y = Math.atan2(-dz, dx); // local X → pillar-to-pillar direction
    const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(span / 2, 0.34, 6, 18, Math.PI), stoneMat);
    const key = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.7, 0.8), stoneDarkMat);
    key.position.y = span / 2;
    for (const m of [ringMesh, key]) {
      m.castShadow = m.receiveShadow = true;
      arch.add(m);
    }
    group.add(arch);
    cameraBlockers.push(ringMesh);
  }

  // ── Beyond the walls: pines, graves, rocks, castle silhouettes, mountains ─
  createOutskirts(group, rand, layout, terrainY);

  // ── Ground mist ─────────────────────────────────────────────────────────
  const mistTex = radialTexture([[0, 'rgba(170,165,215,0.5)'], [0.5, 'rgba(140,135,190,0.16)'], [1, 'rgba(120,115,170,0)']]);
  const mists = [];
  for (let i = 0; i < 22; i++) {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: mistTex, transparent: true, depthWrite: false, opacity: 0.1 + rand() * 0.08 }));
    const a = rand() * Math.PI * 2;
    const r = 5 + rand() * 16;
    m.position.set(Math.sin(a) * r, 0.45 + rand() * 0.7, Math.cos(a) * r);
    m.scale.set(9 + rand() * 6, 2.5 + rand() * 1.5, 1);
    m.userData = { a, r, speed: 0.01 + rand() * 0.02 };
    group.add(m);
    mists.push(m);
  }

  // ── Embers rising from the braziers ─────────────────────────────────────
  const EMBERS = 140;
  const emberPos = new Float32Array(EMBERS * 3);
  const emberVel = new Float32Array(EMBERS * 3);
  const emberLife = new Float32Array(EMBERS);
  const emberGeo = new THREE.BufferGeometry();
  emberGeo.setAttribute('position', new THREE.BufferAttribute(emberPos, 3));
  const embers = new THREE.Points(
    emberGeo,
    new THREE.PointsMaterial({
      color: 0xffa64a,
      size: 0.08,
      map: radialTexture([[0, 'rgba(255,255,255,1)'], [0.45, 'rgba(255,255,255,0.9)'], [1, 'rgba(255,255,255,0)']]),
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
    emberVel[i * 3 + 1] = 0.8 + Math.random() * 1.4;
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
      const flicker = Math.sin(time * 11 + b.seed) * 0.12 + Math.sin(time * 23.7 + b.seed * 2) * 0.08 + (Math.random() - 0.5) * 0.08;
      b.light.intensity = b.baseIntensity * (1 + flicker);
      b.flames.forEach((f, k) => {
        const w = Math.sin(time * (9 + k * 3) + b.seed + k) * 0.08;
        f.scale.set(1 + w, 1 + flicker * (1.2 - k * 0.2) + w, 1 - w);
        f.rotation.y += dt * (1.5 + k);
      });
      b.glow.scale.setScalar(1.7 + flicker * 0.6);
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
    clouds.rotation.y += dt * 0.004;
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
        vec3 c = mix(horizon, mid, smoothstep(0.0, 0.22, y));
        c = mix(c, top, smoothstep(0.22, 0.75, y));
        float m = max(dot(normalize(vDir), moonDir), 0.0);
        c += glow * pow(m, 6.0) * 0.35 * (1.0 - smoothstep(0.0, 0.6, y));
        c += vec3(0.55, 0.58, 0.8) * pow(m, 60.0) * 0.25;
        c = mix(c, fogColor, 1.0 - smoothstep(-0.02, 0.07, y)); // melt into the fog at the horizon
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
  const N = 600;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const a = rand() * Math.PI * 2;
    const y = 0.08 + rand() * 0.92;
    const r = Math.sqrt(1 - y * y);
    pos.set([Math.sin(a) * r * 300, y * 300, Math.cos(a) * r * 300], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const stars = new THREE.Points(
    geo,
    new THREE.PointsMaterial({
      color: 0xdfe4ff, size: 2.2, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.75, depthWrite: false,
      map: radialTexture([[0, 'rgba(255,255,255,1)'], [0.5, 'rgba(255,255,255,0.6)'], [1, 'rgba(255,255,255,0)']]),
    }),
  );
  stars.renderOrder = -9;
  stars.frustumCulled = false;
  return stars;
}

function createMoon(moonDir) {
  const moon = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: radialTexture([[0, '#fff8e8'], [0.3, '#f6edd6'], [0.33, 'rgba(220,214,250,0.45)'], [0.5, 'rgba(170,160,230,0.15)'], [1, 'rgba(120,110,190,0)']]),
      fog: false,
      depthWrite: false,
      transparent: true,
    }),
  );
  moon.position.copy(moonDir).multiplyScalar(260);
  moon.scale.setScalar(70);
  moon.renderOrder = -8;
  return moon;
}

/** Low-poly cloud banks drifting high above. */
function createClouds(rand) {
  const g = new THREE.Group();
  const mat = flat(P.cloud, { fog: false, emissive: 0x16163a, emissiveIntensity: 1 });
  const geo = new THREE.IcosahedronGeometry(1, 0);
  for (let i = 0; i < 14; i++) {
    const a = rand() * Math.PI * 2;
    const r = 150 + rand() * 60;
    const cloud = new THREE.Group();
    cloud.position.set(Math.sin(a) * r, 45 + rand() * 35, Math.cos(a) * r);
    cloud.lookAt(0, cloud.position.y, 0);
    const puffs = 3 + Math.floor(rand() * 4);
    for (let k = 0; k < puffs; k++) {
      const p = new THREE.Mesh(geo, mat);
      const s = 6 + rand() * 8;
      p.scale.set(s * 1.6, s * 0.6, s);
      p.position.set((k - puffs / 2) * 9 + rand() * 4, rand() * 3, rand() * 4);
      cloud.add(p);
    }
    g.add(cloud);
  }
  return g;
}

/** Rolling low-poly grass outside the walls, faceted with per-face colour. */
function createTerrain(rand, height) {
  const SIZE = 420;
  const geo = new THREE.PlaneGeometry(SIZE, SIZE, 90, 90).toNonIndexed();
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)));
  const colors = new Float32Array(pos.count * 3);
  for (let f = 0; f < pos.count; f += 3) {
    const y = (pos.getY(f) + pos.getY(f + 1) + pos.getY(f + 2)) / 3;
    _c.setHex(jitter(rand, pick(rand, P.grass), 0.1));
    _c.lerp(new THREE.Color(P.rock), Math.min(0.5, Math.max(0, (y - 5) / 20)));
    for (let k = 0; k < 3; k++) colors.set([_c.r, _c.g, _c.b], (f + k) * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, metalness: 0 }));
  mesh.receiveShadow = true;
  return mesh;
}

function createOutskirts(group, rand, layout, terrainY) {

  // Pines: three stacked faceted cones on a trunk.
  const tiers = [[], [], []];
  const trunks = [];
  for (let i = 0; i < 70; i++) {
    const a = rand() * Math.PI * 2;
    const r = layout.wallRadius + 6 + rand() * 30;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    const y = terrainY(x, z);
    const s = 1.6 + rand() * 1.8;
    const color = pick(rand, P.pine);
    trunks.push({ x, y: y + 0.6 * s, z, sx: s, sy: s, sz: s, color: P.trunk });
    for (let k = 0; k < 3; k++) {
      tiers[k].push({ x, y: y + (1.5 + k * 1.15) * s, z, ry: rand() * 3, sx: s * (1 - k * 0.22), sy: s, sz: s * (1 - k * 0.22), color: jitter(rand, color, 0.08) });
    }
  }
  group.add(instanced(new THREE.CylinderGeometry(0.12, 0.16, 1.2, 5), flatInstanced(), trunks));
  for (const t of tiers) group.add(instanced(new THREE.ConeGeometry(1.1, 1.9, 6), flatInstanced(), t));

  // Graves: rounded headstones, some leaning.
  const stones = [];
  const graveGeo = (() => {
    const s = new THREE.Shape();
    s.moveTo(-0.3, 0);
    s.lineTo(-0.3, 0.55);
    s.absarc(0, 0.55, 0.3, Math.PI, 0, true);
    s.lineTo(0.3, 0);
    s.lineTo(-0.3, 0);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 1, curveSegments: 4 });
    g.translate(0, 0, -0.06);
    return g;
  })();
  for (let i = 0; i < 26; i++) {
    const a = rand() * Math.PI * 2;
    const r = layout.wallRadius + 2 + rand() * 8;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    stones.push({ x, y: terrainY(x, z) - 0.05, z, ry: a + (rand() - 0.5) * 0.5, rx: (rand() - 0.5) * 0.3, rz: (rand() - 0.5) * 0.3, sx: 0.8 + rand() * 0.5, sy: 0.8 + rand() * 0.6, sz: 1, color: jitter(rand, P.wall[0], 0.12) });
  }
  group.add(instanced(graveGeo, flatInstanced(), stones));

  // Boulders.
  const rocks = [];
  for (let i = 0; i < 40; i++) {
    const a = rand() * Math.PI * 2;
    const r = layout.wallRadius + 2 + rand() * 40;
    const x = Math.sin(a) * r;
    const z = Math.cos(a) * r;
    const s = 0.5 + rand() * 1.6;
    rocks.push({ x, y: terrainY(x, z) + s * 0.25, z, rx: rand() * 3, ry: rand() * 3, sx: s * 1.3, sy: s * 0.8, sz: s, color: jitter(rand, P.rock, 0.1) });
  }
  group.add(instanced(new THREE.DodecahedronGeometry(1, 0), flatInstanced(), rocks));

  // Castle silhouettes: towers with pointed roofs, half lost in the fog.
  const farMat = flat(P.far);
  const roofMat = flat(P.farRoof);
  for (let i = 0; i < 14; i++) {
    const angle = (i / 14) * Math.PI * 2 + rand() * 0.3;
    const dist = 48 + rand() * 30;
    const x = Math.sin(angle) * dist;
    const z = Math.cos(angle) * dist;
    const base = terrainY(x, z) - 0.5;
    const h = 10 + rand() * 20;
    const w = 3 + rand() * 3.5;
    const sides = rand() < 0.5 ? 4 : 8;
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(w / 2, w / 2 + 0.4, h, sides), farMat);
    tower.position.set(x, base + h / 2, z);
    tower.rotation.y = rand() * Math.PI;
    group.add(tower);
    const roofH = 5 + rand() * 9;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(w * 0.68, roofH, sides), roofMat);
    roof.position.set(x, base + h + roofH / 2, z);
    roof.rotation.y = tower.rotation.y;
    group.add(roof);
    // A lit window or two: tiny warm squares that bloom faintly through the fog.
    if (rand() < 0.6) {
      const win = new THREE.Mesh(new THREE.PlaneGeometry(0.6, 1.0), new THREE.MeshBasicMaterial({ color: 0xffb060, fog: false }));
      const toCentre = Math.atan2(-x, -z);
      win.position.set(x + Math.sin(toCentre) * (w / 2 + 0.25), base + h * (0.55 + rand() * 0.3), z + Math.cos(toCentre) * (w / 2 + 0.25));
      win.rotation.y = toCentre;
      win.material.color.multiplyScalar(0.9);
      group.add(win);
    }
  }

  // Mountains on the horizon.
  const mountMat = flat(0x23244a);
  for (let i = 0; i < 18; i++) {
    const angle = (i / 18) * Math.PI * 2 + rand() * 0.2;
    const dist = 125 + rand() * 40;
    const h = 30 + rand() * 45;
    const m = new THREE.Mesh(new THREE.ConeGeometry(25 + rand() * 25, h, 5 + Math.floor(rand() * 3)), mountMat);
    m.position.set(Math.sin(angle) * dist, h / 2 + 4, Math.cos(angle) * dist);
    m.rotation.y = rand() * Math.PI;
    group.add(m);
  }
}

/** Hanging pennant: deep red cloth, gold trim and emblem, iron rod. */
function createBanner() {
  const g = new THREE.Group();
  const cloth = new THREE.Group();
  const shape = new THREE.Shape();
  shape.moveTo(-0.45, 0);
  shape.lineTo(0.45, 0);
  shape.lineTo(0.45, -1.9);
  shape.lineTo(0, -2.3);
  shape.lineTo(-0.45, -1.9);
  shape.lineTo(-0.45, 0);
  const cl = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.03, bevelEnabled: false }), flat(P.banner, { side: THREE.DoubleSide }));
  cl.castShadow = true;
  cloth.add(cl);
  const trim = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.1, 0.05), flat(P.gold, { metalness: 0.5, roughness: 0.5 }));
  trim.position.set(0, -0.12, 0.02);
  cloth.add(trim);
  // Emblem: a gold sword-and-ring motif.
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.035, 4, 12), trim.material);
  ring.position.set(0, -1.0, 0.045);
  const blade = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.9, 0.03), trim.material);
  blade.position.set(0, -1.05, 0.05);
  const guard = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.05, 0.03), trim.material);
  guard.position.set(0, -0.72, 0.05);
  cloth.add(ring, blade, guard);
  g.add(cloth);
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.1, 6), flat(P.iron, { metalness: 0.6, roughness: 0.5 }));
  rod.rotation.z = Math.PI / 2;
  rod.position.y = 0.02;
  g.add(rod);
  return g;
}

function createBrazier(group, p) {
  const topY = p.height;
  const ironMat = flat(P.iron, { metalness: 0.6, roughness: 0.55 });
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.32, 0.42, 8), ironMat);
  bowl.position.set(p.x, topY + 0.21, p.z);
  bowl.castShadow = true;
  group.add(bowl);
  const lip = new THREE.Mesh(new THREE.TorusGeometry(0.6, 0.05, 4, 8), ironMat);
  lip.rotation.x = Math.PI / 2;
  lip.position.set(p.x, topY + 0.42, p.z);
  group.add(lip);

  const coals = new THREE.Mesh(
    new THREE.CylinderGeometry(0.52, 0.52, 0.06, 8),
    new THREE.MeshStandardMaterial({ color: 0x2a0a00, emissive: 0xff5a10, emissiveIntensity: 2.4, flatShading: true }),
  );
  coals.position.set(p.x, topY + 0.38, p.z);
  group.add(coals);

  // Faceted flame: three nested cones, outer orange → inner pale yellow (bloom does the glow).
  const flames = [
    [0.36, 1.05, 0xff6a1c],
    [0.26, 0.8, 0xffa233],
    [0.14, 0.5, 0xffe39a],
  ].map(([r, h, color]) => {
    const geo = new THREE.ConeGeometry(r, h, 5);
    geo.translate(0, h / 2, 0); // grow from the base
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.92, depthWrite: false }));
    m.position.set(p.x, topY + 0.38, p.z);
    group.add(m);
    return m;
  });
  const glow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: radialTexture([[0, 'rgba(255,170,80,0.55)'], [0.4, 'rgba(255,110,40,0.18)'], [1, 'rgba(255,80,20,0)']]),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  );
  glow.position.set(p.x, topY + 0.8, p.z);
  group.add(glow);

  const light = new THREE.PointLight(0xff8a3a, 18, 15, 1.7);
  light.position.set(p.x, topY + 1.1, p.z);
  group.add(light);

  return { x: p.x, y: topY + 0.5, z: p.z, light, flames, glow, baseIntensity: 18, seed: p.index * 1.7 };
}
