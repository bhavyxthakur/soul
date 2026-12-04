import * as THREE from 'three';
import { pbrMaterial, hdrLoader } from '../core/assets.js';
import { CONFIG } from '../config.js';
import { mulberry32 } from '../core/math.js';
import { boxWorldUV, cylinderWorldUV, scaleUV, radialTexture } from './geometry.js';

// Builds the visual arena from the shared layout: a ruined circular courtyard
// at night — flagstone floor, broken curtain wall, gothic pillars and arches,
// iron braziers, drifting mist and embers, distant spires lost in the fog.

export function createArena(scene, renderer, layout) {
  const rand = mulberry32(1337);
  const G = CONFIG.graphics;
  const group = new THREE.Group();
  scene.add(group);
  const cameraBlockers = []; // meshes the camera must not pass through

  // ── Materials (Poly Haven CC0) ──────────────────────────────────────────
  const floorMat = pbrMaterial('cobblestone_large_01', { color: 0x9a948a });
  const outerFloorMat = pbrMaterial('cobblestone_large_01', { color: 0x4a4744 });
  const wallMat = pbrMaterial('castle_brick_07', { color: 0x8a8580 });
  const pillarMat = pbrMaterial('castle_wall_slates', { color: 0x95918a });
  const farMat = pbrMaterial('castle_brick_07', { color: 0x3a3a40 });
  const ironMat = new THREE.MeshStandardMaterial({ color: 0x1c1a18, metalness: 0.85, roughness: 0.45 });

  // ── Sky, fog, environment ───────────────────────────────────────────────
  scene.background = new THREE.Color(G.fogColor);
  scene.fog = new THREE.FogExp2(G.fogColor, G.fogDensity);
  hdrLoader.load('assets/hdri/kloppenheim_02_1k.hdr', (hdr) => {
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(hdr).texture;
    scene.environmentIntensity = G.environmentIntensity;
    hdr.dispose();
    pmrem.dispose();
  });

  // ── Lighting ────────────────────────────────────────────────────────────
  const moonDir = new THREE.Vector3(-0.55, 0.62, -0.56).normalize();
  const moon = new THREE.DirectionalLight(0xa8bce0, 1.35);
  moon.position.copy(moonDir).multiplyScalar(30);
  moon.castShadow = G.shadows;
  moon.shadow.mapSize.set(G.shadowMapSize, G.shadowMapSize);
  const sc = moon.shadow.camera;
  sc.left = sc.bottom = -21;
  sc.right = sc.top = 21;
  sc.near = 1;
  sc.far = 70;
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.03;
  group.add(moon);
  group.add(new THREE.HemisphereLight(0x2c3854, 0x0f0c0a, 0.55));

  // Moon disc + halo (unaffected by fog).
  const moonSprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: radialTexture([[0, '#fffbe8'], [0.18, '#f2ecd6'], [0.22, 'rgba(200,210,235,0.35)'], [1, 'rgba(120,140,190,0)']]),
      fog: false,
      depthWrite: false,
      transparent: true,
    }),
  );
  moonSprite.position.copy(moonDir).multiplyScalar(160);
  moonSprite.scale.setScalar(55);
  group.add(moonSprite);

  // ── Floor ───────────────────────────────────────────────────────────────
  const floorGeo = scaleUV(new THREE.CircleGeometry(layout.floorRadius, 72), (layout.floorRadius * 2) / 3.2);
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);

  const outerGeo = scaleUV(new THREE.PlaneGeometry(260, 260), 260 / 4);
  const outer = new THREE.Mesh(outerGeo, outerFloorMat);
  outer.rotation.x = -Math.PI / 2;
  outer.position.y = -0.02;
  outer.receiveShadow = true;
  group.add(outer);

  // ── Curtain wall: ring of segments with ruined, uneven tops ─────────────
  const WALL_SEGMENTS = 30;
  const segWidth = ((2 * Math.PI * layout.wallRadius) / WALL_SEGMENTS) * 1.04;
  for (let i = 0; i < WALL_SEGMENTS; i++) {
    const angle = (i / WALL_SEGMENTS) * Math.PI * 2;
    const collapsed = i % 7 === 3; // a few breaches to see the ruins beyond
    const h = collapsed ? 0.6 + rand() * 0.8 : 3.2 + rand() * 2.8;
    const seg = new THREE.Mesh(boxWorldUV(segWidth, h, layout.wallThickness, 2.4), wallMat);
    seg.position.set(Math.sin(angle) * layout.wallRadius, h / 2, Math.cos(angle) * layout.wallRadius);
    seg.rotation.y = angle;
    seg.castShadow = seg.receiveShadow = true;
    group.add(seg);
    cameraBlockers.push(seg);

    // Fallen blocks at the foot of the wall.
    if (rand() < 0.45) {
      const s = 0.3 + rand() * 0.5;
      const rock = new THREE.Mesh(boxWorldUV(s * 1.6, s, s * 1.2, 2.4), wallMat);
      const r = layout.wallRadius - layout.wallThickness / 2 - 0.25;
      const a = angle + (rand() - 0.5) * 0.15;
      rock.position.set(Math.sin(a) * r, s * 0.35, Math.cos(a) * r);
      rock.rotation.set(rand() * 0.4, rand() * Math.PI, rand() * 0.3);
      rock.castShadow = rock.receiveShadow = true;
      group.add(rock);
    }
  }

  // ── Pillars, arches and braziers ────────────────────────────────────────
  const braziers = [];
  const pillarTop = new Map();
  for (const p of layout.pillars) {
    const plinth = new THREE.Mesh(boxWorldUV(1.6, 0.5, 1.6, 2), pillarMat);
    plinth.position.set(p.x, 0.25, p.z);
    plinth.rotation.y = p.angle;
    plinth.castShadow = plinth.receiveShadow = true;
    group.add(plinth);

    const shaftH = p.height - 0.5;
    const shaft = new THREE.Mesh(cylinderWorldUV(0.5, 0.56, shaftH, 14, 2), pillarMat);
    shaft.position.set(p.x, 0.5 + shaftH / 2, p.z);
    shaft.castShadow = shaft.receiveShadow = true;
    group.add(shaft);
    cameraBlockers.push(shaft);

    if (!p.brazier && !p.broken) {
      const capital = new THREE.Mesh(boxWorldUV(1.3, 0.45, 1.3, 2), pillarMat);
      capital.position.set(p.x, p.height + 0.2, p.z);
      capital.rotation.y = p.angle;
      capital.castShadow = true;
      group.add(capital);
      cameraBlockers.push(capital);
    }

    if (p.brazier) braziers.push(createBrazier(group, p, ironMat));
    pillarTop.set(p.index, p.height + 0.42);
  }

  // The broken pillar's fallen top half (collision lives in layout.debris).
  {
    const f = layout.fallen;
    const fallen = new THREE.Mesh(cylinderWorldUV(f.radius, f.radius, f.length, 14, 2), pillarMat);
    fallen.position.set(f.x, f.radius - 0.04, f.z);
    // Cylinder axis is +Y: lay it down (Z-rotation) then align with the ring tangent.
    fallen.rotation.set(0, f.angle, Math.PI / 2, 'YXZ');
    fallen.castShadow = fallen.receiveShadow = true;
    group.add(fallen);
    cameraBlockers.push(fallen);
  }

  for (const [a, b] of layout.arches) {
    const pa = layout.pillars[a];
    const pb = layout.pillars[b];
    const dx = pb.x - pa.x;
    const dz = pb.z - pa.z;
    const span = Math.hypot(dx, dz);
    const arch = new THREE.Mesh(new THREE.TorusGeometry(span / 2, 0.32, 8, 28, Math.PI), pillarMat);
    arch.position.set((pa.x + pb.x) / 2, Math.min(pillarTop.get(a), pillarTop.get(b)), (pa.z + pb.z) / 2);
    arch.rotation.y = Math.atan2(-dz, dx); // torus local X → pillar-to-pillar direction
    arch.castShadow = true;
    group.add(arch);
    cameraBlockers.push(arch);
  }

  // ── Distant ruins: towers and spires fading into the fog ────────────────
  for (let i = 0; i < 16; i++) {
    const angle = (i / 16) * Math.PI * 2 + rand() * 0.3;
    const dist = 32 + rand() * 30;
    const h = 10 + rand() * 22;
    const w = 3 + rand() * 4;
    const x = Math.sin(angle) * dist;
    const z = Math.cos(angle) * dist;
    const tower = new THREE.Mesh(rand() < 0.5 ? boxWorldUV(w, h, w, 3) : cylinderWorldUV(w / 2, w / 2 + 0.3, h, 12, 3), farMat);
    tower.position.set(x, h / 2, z);
    tower.rotation.y = rand() * Math.PI;
    group.add(tower);
    if (rand() < 0.6) {
      const spireH = 6 + rand() * 10;
      const spire = new THREE.Mesh(new THREE.ConeGeometry(w * 0.55, spireH, 8), farMat);
      spire.position.set(x, h + spireH / 2, z);
      group.add(spire);
    }
  }

  // ── Ground mist ─────────────────────────────────────────────────────────
  const mistTex = radialTexture([[0, 'rgba(150,160,180,0.55)'], [0.5, 'rgba(120,130,150,0.18)'], [1, 'rgba(100,110,130,0)']]);
  const mists = [];
  for (let i = 0; i < 26; i++) {
    const m = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: mistTex, transparent: true, depthWrite: false, opacity: 0.16 + rand() * 0.1 }),
    );
    const a = rand() * Math.PI * 2;
    const r = 4 + rand() * 18;
    m.position.set(Math.sin(a) * r, 0.5 + rand() * 0.9, Math.cos(a) * r);
    m.scale.set(9 + rand() * 6, 3 + rand() * 2, 1);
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
      color: 0xffa040,
      size: 0.07,
      map: radialTexture([[0, 'rgba(255,255,255,1)'], [1, 'rgba(255,255,255,0)']]),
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
      const flicker = Math.sin(time * 11 + b.seed) * 0.12 + Math.sin(time * 23.7 + b.seed * 2) * 0.08 + (Math.random() - 0.5) * 0.1;
      b.light.intensity = b.baseIntensity * (1 + flicker);
      b.flame.scale.set(1.1 + flicker * 0.4, 1.5 + flicker, 1);
      b.core.scale.setScalar(0.55 + flicker * 0.2);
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
  }

  return { group, cameraBlockers, update };
}

function createBrazier(group, p, ironMat) {
  const topY = p.height;
  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.28, 0.38, 14, 1, true), ironMat);
  bowl.position.set(p.x, topY + 0.19, p.z);
  bowl.castShadow = true;
  bowl.material.side = THREE.DoubleSide;
  group.add(bowl);

  const coals = new THREE.Mesh(
    new THREE.CircleGeometry(0.5, 14),
    new THREE.MeshStandardMaterial({ color: 0x2a0a00, emissive: 0xff5a10, emissiveIntensity: 2.2 }),
  );
  coals.rotation.x = -Math.PI / 2;
  coals.position.set(p.x, topY + 0.3, p.z);
  group.add(coals);

  const flameMat = new THREE.SpriteMaterial({
    map: radialTexture([[0, 'rgba(255,230,160,1)'], [0.35, 'rgba(255,140,40,0.85)'], [1, 'rgba(255,60,0,0)']]),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const flame = new THREE.Sprite(flameMat);
  flame.position.set(p.x, topY + 0.85, p.z);
  group.add(flame);
  const core = new THREE.Sprite(flameMat);
  core.position.set(p.x, topY + 0.55, p.z);
  group.add(core);

  const light = new THREE.PointLight(0xff7a2a, 22, 16, 1.8);
  light.position.set(p.x, topY + 1.0, p.z);
  group.add(light);

  return { x: p.x, y: topY + 0.5, z: p.z, light, flame, core, baseIntensity: 22, seed: p.index * 1.7 };
}
