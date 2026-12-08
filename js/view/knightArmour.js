import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { surfaceSet } from '../world/textures.js';
import { mulberry32 } from '../core/math.js';

// The knights: a realistic armoured knight model, helm included, skinned onto the animated skeleton
// (knightSuit.js), finished in code with armoured fists closed round the grip and cloth (capes,
// scarves) that swings with simple hinge physics. The code-built helmets and tabards below are only
// used if the model fails to load. One look per weapon:
//   greatsword — Ashen Knight: blackened heavy plate, barrel great helm, long tattered cape.
//   katana     — Moonless Knight: dark blued plate, close helm with a crescent crest, scarf.
//   rapier     — Thornveil Knight: slim polished plate, plumed armet, half-cape.
// Code-built parts are authored in the skeleton's rest pose (T-pose, model space, facing +Z) in
// metres and ride one bone each.

import { buildSuit } from './knightSuit.js';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const UP = V(0, 1, 0);
const FWD = V(0, 0, 1);
const sanitize = (n) => THREE.PropertyBinding.sanitizeNodeName(n);

export const KNIGHT_STYLES = {
  greatsword: {
    plate: 0xa6a8ae, metalness: 0.3, roughness: 0.78,
    trim: 0x6e5532, leather: 0x2e221a, chain: 0x55575e,
    bulk: 1.08, helm: 'great', cloak: 'cape', tabard: 0x2a2622,
  },
  katana: {
    plate: 0x98a4c0, metalness: 0.3, roughness: 0.7,
    trim: 0xb08a40, leather: 0x241e20, chain: 0x4c4e58,
    bulk: 1.0, helm: 'crescent', cloak: 'scarf', tabard: 0x14161e,
  },
  rapier: {
    plate: 0xf0f2f6, metalness: 0.35, roughness: 0.6,
    trim: 0xc8a050, leather: 0x4a2c1c, chain: 0x7a7c84,
    bulk: 0.95, helm: 'armet', cloak: 'halfcape', tabard: 0x2a1418,
  },
};

/** Rotation whose +Y is `y` and whose +Z is as close to `zHint` as possible. */
function basis(y, zHint = FWD) {
  const Y = y.clone().normalize();
  let Z = zHint.clone().addScaledVector(Y, -zHint.dot(Y));
  if (Z.lengthSq() < 1e-8) Z = Math.abs(Y.x) < 0.9 ? V(1, 0, 0).addScaledVector(Y, -Y.x) : V(0, 0, 1).addScaledVector(Y, -Y.z);
  Z.normalize();
  const X = new THREE.Vector3().crossVectors(Y, Z);
  return new THREE.Matrix4().makeBasis(X, Y, Z);
}

/** Make geometries mergeable: non-indexed, position/normal/uv only, no groups. */
function clean(g) {
  const n = g.index ? g.toNonIndexed() : g;
  if (n !== g) g.dispose();
  for (const k of Object.keys(n.attributes)) if (!['position', 'normal', 'uv'].includes(k)) n.deleteAttribute(k);
  if (!n.attributes.normal) n.computeVertexNormals();
  if (!n.attributes.uv) n.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n.attributes.position.count * 2), 2));
  n.clearGroups();
  n.morphAttributes = {};
  return n;
}

class ArmourBuilder {
  /**
   * @param rest  Map<boneName, { bone, matrix }> rest-pose model-space matrices
   * @param U     model units per metre
   */
  constructor(rest, U) {
    this.rest = rest;
    this.U = U;
    this.parts = new Map(); // boneName → Map<matKey, geometry[]>
    this.probes = [];       // armour extremities, for keeping the body above the floor
  }

  /** Track a model-space point on a bone (its world height is checked every frame). */
  probe(boneName, p) {
    const { bone, matrix } = this.rest.get(sanitize(boneName));
    this.probes.push({ bone, local: p.clone().applyMatrix4(new THREE.Matrix4().copy(matrix).invert()) });
  }

  m(x) {
    return x * this.U;
  }

  /** Joint position (model space). */
  j(name) {
    const r = this.rest.get(sanitize(name));
    if (!r) throw new Error(`Bone "${name}" not found`);
    return V().setFromMatrixPosition(r.matrix);
  }

  /** p + (x, y, z) metres. */
  at(p, x = 0, y = 0, z = 0) {
    return p.clone().add(V(this.m(x), this.m(y), this.m(z)));
  }

  orient(g, pos, dirY = UP, front = FWD) {
    g.applyMatrix4(basis(dirY, front).setPosition(pos));
    return g;
  }

  add(boneName, mat, geo) {
    const key = sanitize(boneName);
    if (!this.parts.has(key)) this.parts.set(key, new Map());
    const byMat = this.parts.get(key);
    if (!byMat.has(mat)) byMat.set(mat, []);
    byMat.get(mat).push(clean(geo));
  }

  // ── Shapes (sizes in metres, positions in model space) ──────────────────
  tube(a, b, r0, r1, o = {}) {
    const dir = b.clone().sub(a);
    const g = new THREE.CylinderGeometry(this.m(r1), this.m(r0), dir.length(), o.segs ?? 18, 1, o.open ?? false);
    g.scale(o.ex ?? 1, 1, o.ez ?? 1);
    return this.orient(g, a.clone().add(b).multiplyScalar(0.5), dir, o.front ?? FWD);
  }

  lathe(center, pts, o = {}) {
    const g = new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(this.m(r), this.m(y))), o.segs ?? 28, o.phiStart ?? 0, o.phiLength ?? Math.PI * 2);
    g.scale(o.ex ?? 1, 1, o.ez ?? 1);
    return this.orient(g, center, o.axis ?? UP, o.front ?? FWD);
  }

  cap(center, r, o = {}) {
    const g = new THREE.SphereGeometry(this.m(r), o.segs ?? 24, o.rings ?? 12, 0, Math.PI * 2, 0, o.theta ?? Math.PI / 2);
    g.scale(o.sx ?? 1, o.sy ?? 1, o.sz ?? 1);
    return this.orient(g, center, o.dir ?? UP, o.front ?? FWD);
  }

  rbox(center, [w, h, d], o = {}) {
    const g = new RoundedBoxGeometry(this.m(w), this.m(h), this.m(d), 2, this.m(o.r ?? 0.012));
    return this.orient(g, center, o.dir ?? UP, o.front ?? FWD);
  }

  torus(center, R, r, arc, o = {}) {
    const g = new THREE.TorusGeometry(this.m(R), this.m(r), 8, 36, arc);
    if (o.spin) g.rotateZ(o.spin);
    return this.orient(g, center, o.dir ?? UP, o.front ?? FWD);
  }

  /** Merge per bone and material, move into the bone's local frame and attach. */
  attach() {
    const meshes = [];
    const inv = new THREE.Matrix4();
    for (const [name, byMat] of this.parts) {
      const { bone, matrix } = this.rest.get(name);
      inv.copy(matrix).invert();
      for (const [mat, geos] of byMat) {
        const g = mergeGeometries(geos);
        for (const x of geos) x.dispose();
        g.applyMatrix4(inv);
        g.computeBoundingSphere();
        const mesh = new THREE.Mesh(g, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = `armour:${name}`;
        bone.add(mesh);
        meshes.push(mesh);
      }
    }
    this.parts.clear();
    return meshes;
  }
}

/**
 * Cloth that hangs from a bone in hinged rows (cape, scarf tails). Each row swings about its top
 * edge toward gravity plus the wind of the knight's own motion, within limits that keep it off
 * the body. Purely visual.
 */
class ClothChain {
  constructor(b, boneName, anchor, yaw, rows, mat, o = {}) {
    this.limits = o.limits ?? [[0.08, 1.3], [-0.3, 0.9]];
    this.drag = o.drag ?? 0.3;
    this.stiff = o.stiff ?? 10;
    const { bone, matrix } = b.rest.get(sanitize(boneName));
    // Anchor frame: model axes (yawed), at the anchor point, expressed in the bone's frame.
    const M = new THREE.Matrix4().makeRotationY(yaw).setPosition(anchor);
    const local = new THREE.Matrix4().copy(matrix).invert().multiply(M);
    const root = new THREE.Object3D();
    local.decompose(root.position, root.quaternion, root.scale);
    bone.add(root);
    this.root = root;
    this.pivots = [];
    this.base = [];
    this.theta = [];
    const rand = mulberry32(o.seed ?? 7);
    let parent = root;
    rows.forEach((row, i) => {
      const pivot = new THREE.Object3D();
      if (i > 0) pivot.position.y = -b.m(rows[i - 1].h);
      parent.add(pivot);
      const last = i === rows.length - 1;
      const g = new THREE.PlaneGeometry(b.m(row.w0), b.m(row.h), 10, last ? 3 : 1);
      g.translate(0, -b.m(row.h) / 2, 0);
      const pos = g.attributes.position;
      const hw0 = b.m(row.w0) / 2;
      for (let k = 0; k < pos.count; k++) {
        const t = -pos.getY(k) / b.m(row.h); // 0 top → 1 bottom
        const x = pos.getX(k) * (1 + ((row.w1 ?? row.w0) / row.w0 - 1) * t);
        pos.setX(k, x);
        const u = x / hw0;
        pos.setZ(k, b.m(row.bend ?? 0) * u * u);
        if (last && t > 0.99 && o.tattered) pos.setY(k, pos.getY(k) + b.m(row.h) * rand() * 0.28);
      }
      g.computeVertexNormals();
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      pivot.add(mesh);
      this.pivots.push(pivot);
      this.base.push(pivot.quaternion.clone());
      this.theta.push(i === 0 ? this.limits[0][0] + 0.05 : 0);
      parent = pivot;
    });
    this.prev = null;
  }

  update(dt) {
    if (dt <= 0) return;
    const p = this.root.getWorldPosition(_w0);
    const vel = _w1.set(0, 0, 0);
    if (this.prev) vel.copy(p).sub(this.prev).divideScalar(Math.max(dt, 1 / 240));
    if (vel.length() > 20) vel.set(0, 0, 0); // teleport (round reset)
    this.prev = (this.prev ?? V()).copy(p);
    // Hang direction: down, swept back by the motion.
    const down = _w2.set(0, -1, 0).addScaledVector(vel, -this.drag).normalize();
    const k = 1 - Math.exp(-this.stiff * dt);
    this.pivots.forEach((pivot, i) => {
      // Direction in this hinge's unrotated frame.
      pivot.parent.getWorldQuaternion(_q0).multiply(this.base[i]).invert();
      const d = _w3.copy(down).applyQuaternion(_q0);
      const want = Math.atan2(-d.z, -d.y); // rotation about X that points the row along d
      const [lo, hi] = this.limits[Math.min(i, this.limits.length - 1)];
      const target = Math.min(hi, Math.max(lo, want));
      this.theta[i] += (target - this.theta[i]) * k;
      pivot.quaternion.copy(this.base[i]).multiply(_q1.setFromAxisAngle(_ax, this.theta[i]));
      pivot.updateMatrixWorld(true);
    });
  }

  dispose() {
    this.root.removeFromParent();
    this.root.traverse((o) => o.geometry?.dispose());
  }
}
const _w0 = V();
const _w1 = V();
const _w2 = V();
const _w3 = V();
const _q0 = new THREE.Quaternion();
const _q1 = new THREE.Quaternion();
const _ax = V(1, 0, 0);

function makeMaterials(style, cloth, plateTint) {
  const metal = surfaceSet('armour', { seed: 51, color: [214, 214, 218], vary: 0.16, cracks: 6, moss: 0, normal: 1.4, rough: 0.5, base: 6, size: 256 });
  const std = (o) => new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...o });
  return {
    plate: std({ // helmets: matched to the suit's plate
      color: new THREE.Color(style.plate).multiply(new THREE.Color(plateTint)).multiply(new THREE.Color(0xa8b0c0)),
      metalness: 0.5, roughness: 0.5,
      map: metal.map, normalMap: metal.normalMap, normalScale: new THREE.Vector2(0.6, 0.6),
    }),
    gauntlet: std({ // fists: darker worked steel
      color: new THREE.Color(style.plate).multiply(new THREE.Color(plateTint)).multiply(new THREE.Color(0x6a7080)),
      metalness: 0.6, roughness: 0.45,
      map: metal.map, normalMap: metal.normalMap, normalScale: new THREE.Vector2(1, 1),
    }),
    trim: std({ color: style.trim, metalness: 0.7, roughness: 0.4 }),
    chain: std({ color: style.chain, metalness: 0.6, roughness: 0.65, map: metal.map, normalMap: metal.normalMap, normalScale: new THREE.Vector2(2, 2) }),
    leather: std({ color: style.leather, metalness: 0, roughness: 0.75 }),
    glove: std({ color: 0x1a1512, metalness: 0, roughness: 0.8 }),
    cloth: std({ color: cloth, metalness: 0, roughness: 0.92 }),
    tabard: std({ color: new THREE.Color(cloth).lerp(new THREE.Color(style.tabard ?? 0x1c1a1a), 0.45), metalness: 0, roughness: 0.95 }),
    void: std({ color: 0x050405, metalness: 0, roughness: 1 }),
  };
}

/**
 * Build a knight's armour onto the skeleton.
 * @returns {{ materials: THREE.Material[], update(dt): void, dispose(): void }}
 */
export function buildKnight(rest, U, style, cloth, plateTint = 0xffffff, suitSource = null) {
  const b = new ArmourBuilder(rest, U);
  const M = makeMaterials(style, cloth, plateTint);
  const k = style.bulk;
  const J = {
    hips: b.j('hips'), spine: b.j('spine'), chest: b.j('chest'), neck: b.j('head'),
  };
  const cloths = [];

  // ── Body: the skinned knight ────────────────────────────────────────────
  const suit = suitSource ? buildSuit(suitSource, rest, U, style, plateTint) : null;
  if (suit) b.probes.push(...suit.probes);

  // ── Fists: armoured gauntlets closed round the grip (the suit's cuffs end at the wrist) ──
  for (const [side] of [['l', 1], ['r', -1]]) {
    const wr = b.j(`wrist.${side}`);
    const el = b.j(`lowerarm.${side}`);
    const hd = b.j(`hand.${side}`);
    const sl = b.j(`handslot.${side}`);
    const fore = wr.clone().sub(el).normalize();
    const along = (p, d, x) => p.clone().addScaledVector(d, b.m(x));
    b.add(`wrist.${side}`, M.gauntlet, b.tube(along(wr, fore, -0.01), along(wr, fore, 0.045), 0.04, 0.047, { open: true }));
    const handDir = sl.clone().sub(hd).setY(0).normalize();
    const fist = along(b.at(sl, 0, 0.01, 0), handDir, -0.012);
    b.add(`hand.${side}`, M.gauntlet, b.rbox(fist, [0.074, 0.092, 0.086], { dir: handDir, front: FWD, r: 0.026 }));
    b.add(`hand.${side}`, M.glove, b.rbox(b.at(fist, 0, -0.028, 0), [0.066, 0.066, 0.066], { dir: handDir, front: FWD, r: 0.022 }));
    b.add(`hand.${side}`, M.gauntlet, b.rbox(along(b.at(fist, 0, 0.012, 0), handDir, 0.038), [0.066, 0.028, 0.08], { dir: handDir, front: FWD, r: 0.012 }));
    for (const [y, z] of [[0.05, 0], [-0.05, 0], [0, 0.05], [0, -0.05]]) b.probe(`hand.${side}`, b.at(fist, 0, y, z));
  }

  // ── Helmet ──────────────────────────────────────────────────────────────
  const N = J.neck;
  for (const [y, z] of [[0.33, 0], [0.16, -0.135], [0.16, 0.14], [0.06, -0.13]]) b.probe('head', b.at(N, 0, y, z));
  for (const x of [0.13, -0.13]) b.probe('head', b.at(N, x, 0.16, 0));
  if (suit) {
    // The skinned knight wears its own helm.
  } else if (style.helm === 'great') {
    // Great helm: a tall flat-topped barrel, eye slit, breaths and a cross of reinforcing straps.
    const c = b.at(N, 0, 0.02, 0.012);
    const pts = [[0.112, 0], [0.12, 0.08], [0.123, 0.2], [0.118, 0.26], [0.09, 0.295], [0.0, 0.305]];
    b.add('head', M.plate, b.lathe(c, pts, { ex: 0.94, ez: 1.06 }));
    const front = 0.123 * 1.06;
    b.add('head', M.void, b.rbox(b.at(c, 0, 0.175, front - 0.01), [0.18, 0.017, 0.05], { r: 0.004 }));
    b.add('head', M.trim, b.rbox(b.at(c, 0, 0.198, front - 0.004), [0.205, 0.022, 0.03], { r: 0.006 }));
    b.add('head', M.trim, b.rbox(b.at(c, 0, 0.09, front - 0.004), [0.024, 0.15, 0.03], { r: 0.006 }));
    b.add('head', M.trim, b.lathe(c, [[0.119, 0.255], [0.121, 0.272]], { ex: 0.94, ez: 1.06 }));
    for (let i = 0; i < 6; i++) {
      // Breathing holes on the right cheek.
      const a = -0.55 - (i % 2) * 0.22;
      const y = 0.07 + Math.floor(i / 2) * 0.03;
      const dir = V(Math.sin(a) * 0.94, 0, Math.cos(a) * 1.06).normalize();
      const p = b.at(c, Math.sin(a) * 0.123 * 0.94, y, Math.cos(a) * 0.123 * 1.06);
      b.add('head', M.void, b.tube(p.clone().addScaledVector(dir, -b.m(0.01)), p.clone().addScaledVector(dir, b.m(0.006)), 0.007, 0.007, { segs: 8 }));
    }
  } else if (style.helm === 'crescent') {
    // Close helm with a crescent-moon crest and a flared, laminated neck guard.
    const c = b.at(N, 0, 0.025, 0.01);
    const pts = [[0.108, 0], [0.116, 0.07], [0.12, 0.16], [0.112, 0.215], [0.075, 0.262], [0.0, 0.28]];
    b.add('head', M.plate, b.lathe(c, pts, { ex: 0.95, ez: 1.08 }));
    const front = 0.12 * 1.08;
    b.add('head', M.void, b.rbox(b.at(c, 0, 0.16, front - 0.01), [0.16, 0.014, 0.05], { r: 0.004 }));
    // Face plate ridge and brow band.
    b.add('head', M.plate, b.rbox(b.at(c, 0, 0.09, front - 0.002), [0.02, 0.11, 0.03], { r: 0.008 }));
    b.add('head', M.trim, b.lathe(c, [[0.121, 0.18], [0.122, 0.192]], { ex: 0.95, ez: 1.08 }));
    // Crescent crest rising from the brow.
    b.add('head', M.trim, b.torus(b.at(c, 0, 0.27, 0.11), 0.11, 0.009, Math.PI * 0.72, { spin: Math.PI + Math.PI * 0.14 }));
    b.add('head', M.trim, b.cap(b.at(c, 0, 0.195, front - 0.004), 0.018, { dir: FWD, front: UP, theta: Math.PI * 0.5 }));
    // Neck guard: three flaring lames round the back and sides.
    for (let i = 0; i < 3; i++) {
      const y = 0.06 - i * 0.04;
      const r = 0.122 + i * 0.02;
      b.add('head', M.plate, b.lathe(b.at(c, 0, y, -0.005), [[r, 0], [r + 0.028, -0.045]], { phiStart: 1.0, phiLength: Math.PI * 2 - 2.0, ex: 0.98, ez: 1.04 }));
      b.add('head', M.cloth, b.lathe(b.at(c, 0, y - 0.044, -0.005), [[r + 0.027, 0], [r + 0.029, -0.006]], { phiStart: 1.0, phiLength: Math.PI * 2 - 2.0, ex: 0.98, ez: 1.04 }));
    }
  } else {
    // Armet: rounded skull, pointed visor with a sight, gold-trimmed, crowned with a plume.
    const c = b.at(N, 0, 0.022, 0.008);
    const pts = [[0.104, 0], [0.114, 0.08], [0.115, 0.17], [0.098, 0.235], [0.052, 0.27], [0.0, 0.278]];
    b.add('head', M.plate, b.lathe(c, pts, { ex: 0.92, ez: 1.06 }));
    const front = 0.115 * 1.06;
    // Visor: a forward-swept shell over the face.
    b.add('head', M.plate, b.lathe(b.at(c, 0, 0.05, 0.004), [[0.112, 0], [0.13, 0.06], [0.128, 0.1], [0.11, 0.135]], { phiStart: -1.05, phiLength: 2.1, ex: 0.94, ez: 1.12 }));
    b.add('head', M.void, b.rbox(b.at(c, 0, 0.152, front + 0.004), [0.15, 0.013, 0.04], { r: 0.004 }));
    b.add('head', M.trim, b.lathe(c, [[0.116, 0.17], [0.117, 0.182]], { ex: 0.92, ez: 1.06 }));
    b.add('head', M.trim, b.lathe(c, [[0.106, 0.0], [0.108, 0.012]], { ex: 0.92, ez: 1.06 }));
    b.add('head', M.trim, b.rbox(b.at(c, 0, 0.215, -0.02), [0.016, 0.05, 0.13], { r: 0.006 }));
    // Plume: feathers sweeping up and back from the crown.
    const plumeBase = b.at(c, 0, 0.255, -0.04);
    for (let i = 0; i < 5; i++) {
      const a = -0.5 - i * 0.28;
      const d = V((i - 2) * 0.05, Math.cos(a + 0.6), -Math.sin(-a) * 1.1).normalize();
      const len = 0.17 - Math.abs(i - 2) * 0.02;
      b.add('head', M.cloth, b.cap(plumeBase.clone().addScaledVector(d, b.m(len * 0.55)), 0.03, { dir: d, theta: Math.PI, sy: len / 0.06, sx: 0.8, sz: 0.5 }));
    }
    b.add('head', M.trim, b.tube(b.at(plumeBase, 0, -0.02, 0), b.at(plumeBase, 0, 0.02, 0), 0.014, 0.012, { segs: 10 }));
  }

  // ── Cloth ───────────────────────────────────────────────────────────────
  if (style.cloak === 'cape') {
    // Long cape from the shoulders to below the knee, ragged at the hem.
    const anchor = b.at(V(0, J.neck.y, 0), 0, -0.05, -0.128 * k);
    b.add('chest', M.trim, b.rbox(b.at(anchor, 0, 0.012, 0.01), [0.4, 0.026, 0.02], { r: 0.008 }));
    cloths.push(new ClothChain(b, 'chest', anchor, 0, [
      { w0: 0.42, w1: 0.48, h: 0.3, bend: 0.07 },
      { w0: 0.48, w1: 0.52, h: 0.3, bend: 0.07 },
      { w0: 0.52, w1: 0.54, h: 0.32, bend: 0.06 },
    ], M.cloth, { tattered: true, limits: [[0.12, 1.25], [-0.05, 0.8]], drag: 0.28, seed: 11 }));
  } else if (style.cloak === 'scarf') {
    // A long scarf knotted at the nape, its two tails streaming behind.
    const knot = b.at(V(0, J.neck.y, 0), 0, -0.02, -0.085);
    b.add('chest', M.cloth, b.lathe(b.at(V(0, J.neck.y, 0), 0, -0.045, 0.004), [[0.098, 0], [0.104, 0.03], [0.096, 0.06]], { ex: 1.06, ez: 0.98 }));
    b.add('chest', M.cloth, b.cap(knot, 0.03, { dir: V(0, 0, -1), theta: Math.PI }));
    for (const [x, yaw, seed] of [[0.025, 0.18, 3], [-0.03, -0.12, 5]]) {
      cloths.push(new ClothChain(b, 'chest', b.at(knot, x, -0.01, -0.01), yaw, [
        { w0: 0.08, w1: 0.075, h: 0.24 },
        { w0: 0.075, w1: 0.07, h: 0.24 },
        { w0: 0.07, w1: 0.06, h: 0.22 },
      ], M.cloth, { tattered: true, limits: [[0.25, 1.4], [-0.1, 0.9]], drag: 0.45, stiff: 7, seed }));
    }
  } else {
    // Half-cape over the left shoulder.
    const anchor = b.at(V(0, J.neck.y, 0), 0.075, -0.055, -0.12 * k);
    // Brooch and cord round the neck (the skinned knight's gorget already covers that).
    if (!suit) b.add('chest', M.trim, b.cap(b.at(V(0, J.neck.y, 0), 0.13, -0.035, 0.05), 0.028, { dir: FWD, front: UP, theta: Math.PI * 0.5 }));
    if (!suit) b.add('chest', M.trim, b.torus(b.at(V(0, J.neck.y, 0), 0.0, -0.035, 0.0), 0.135 * k, 0.006, Math.PI * 0.9, { dir: UP, front: V(-1, 0, 0), spin: -Math.PI * 0.05 }));
    cloths.push(new ClothChain(b, 'chest', anchor, -0.12, [
      { w0: 0.3, w1: 0.33, h: 0.26, bend: 0.05 },
      { w0: 0.33, w1: 0.34, h: 0.26, bend: 0.05 },
    ], M.cloth, { limits: [[0.12, 1.2], [-0.05, 0.8]], drag: 0.3, seed: 9 }));
  }

  // Tabard: cloth panels hanging from the belt, ragged at the hem (the capes hang behind, so the
  // back panel is only worn without one). The skinned knight has its own long surcoat instead.
  if (suit && style.tabardPanels) {
    const W = suit.waist;
    cloths.push(new ClothChain(b, 'hips', V(0, W.y, W.front + b.m(0.006)), Math.PI, [
      { w0: 0.22, w1: 0.25, h: 0.2, bend: -0.04 },
      { w0: 0.25, w1: 0.26, h: 0.2, bend: -0.03 },
      { w0: 0.26, w1: 0.24, h: 0.16 },
    ], M.tabard, { tattered: true, limits: [[0.2, 1.1], [-0.15, 0.7]], drag: 0.22, stiff: 12, seed: 21 }));
    if (style.cloak === 'scarf') {
      cloths.push(new ClothChain(b, 'hips', V(0, W.y, W.back - b.m(0.006)), 0, [
        { w0: 0.24, w1: 0.27, h: 0.2, bend: 0.04 },
        { w0: 0.27, w1: 0.27, h: 0.2, bend: 0.03 },
        { w0: 0.27, w1: 0.25, h: 0.14 },
      ], M.tabard, { tattered: true, limits: [[0.2, 1.1], [-0.15, 0.7]], drag: 0.22, stiff: 12, seed: 23 }));
    }
  }

  const meshes = b.attach();
  const materials = [...Object.values(M), ...(suit ? [suit.material] : [])];
  const probes = b.probes;
  return {
    materials,
    /** World height of the lowest point of the armour (bones' world matrices must be current). */
    lowest() {
      let lo = Infinity;
      for (const p of probes) lo = Math.min(lo, _w0.copy(p.local).applyMatrix4(p.bone.matrixWorld).y);
      return lo;
    },
    update(dt) {
      for (const c of cloths) c.update(dt);
    },
    dispose() {
      for (const mesh of meshes) {
        mesh.removeFromParent();
        mesh.geometry.dispose();
      }
      for (const c of cloths) c.dispose();
      suit?.dispose();
      for (const m of Object.values(M)) m.dispose();
    },
  };
}
