import * as THREE from 'three';

// A realistic full suit of plate (assets/models/KnightArmour.glb, a static CC0 mesh standing with
// its arms at its sides) skinned onto the animated adult skeleton at load time:
//  1. Bind pose: the skeleton's rest pose with the arms lowered to the suit's arm directions.
//  2. Proportions: a smooth displacement field moves every joint of the suit onto the skeleton's
//     joint (the suit has a long torso and short thighs; the skeleton has adult human proportions).
//  3. Skin weights: by body region (arm / torso / leg, with tassets following the thighs part way)
//     and by distance to each bone segment inside a limb, so joints bend smoothly.
// The suit's open gauntlet fingers are cut away: the knights' fists are built in code round the grip.
// Geometry is computed once per (skeleton, bulk) and shared; each knight gets its own skeleton.

const sanitize = (n) => THREE.PropertyBinding.sanitizeNodeName(n);
const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// Suit landmarks (the suit's own units, left side; the right side mirrors x). Measured from the mesh.
const SUIT = {
  floor: -0.957,
  scale: 0.83,          // suit units → metres (collar at the base of the neck of a 1.85 m knight)
  hipJoint: V(0.115, 0.02, 0.0),
  knee: V(0.15, -0.31, 0.005),
  ankle: V(0.172, -0.85, -0.065),
  ball: V(0.205, -0.93, 0.09),
  toeTip: V(0.21, -0.94, 0.21),
  shoulder: V(0.235, 0.745, -0.045),
  elbow: V(0.335, 0.42, -0.055),
  wrist: V(0.365, 0.135, 0.045),
  handEnd: V(0.37, 0.0, 0.1),
  handCut: 0.115,       // below this (arm region) is the open hand: removed
  waist: 0.36,          // the belt line above the tassets
  torsoZ: { hips: 0.0, spine: 0.0, chest: -0.02, neck: -0.04 },
};

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Parameter of p's projection on segment a→b (clamped) and the distance to it. */
function project(p, a, b, out) {
  const ab = _v0.subVectors(b, a);
  const t = Math.min(1, Math.max(0, _v1.subVectors(p, a).dot(ab) / ab.lengthSq()));
  out.t = t;
  out.d = _v1.copy(a).addScaledVector(ab, t).distanceTo(p);
  return out;
}
const _v0 = V();
const _v1 = V();
const _m = V();

/**
 * Bind-pose matrices (model space): the rest pose with each arm lowered along the suit's arm.
 * @returns Map<sanitizedBoneName, Matrix4>
 */
function bindPose(rest) {
  const bind = new Map();
  for (const [name, r] of rest) bind.set(name, r.matrix.clone());
  const pos = (n) => V().setFromMatrixPosition(rest.get(n).matrix);
  const about = (R, c) => new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(R).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
  for (const [side, s] of [['l', 1], ['r', -1]]) {
    const mirror = (v) => V(v.x * s, v.y, v.z);
    const S = pos(`upperarm${side}`);
    const E = pos(`lowerarm${side}`);
    const W = pos(`wrist${side}`);
    const dirU = mirror(SUIT.elbow).sub(mirror(SUIT.shoulder)).normalize();
    const dirF = mirror(SUIT.wrist).sub(mirror(SUIT.elbow)).normalize();
    const Ru = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(E.clone().sub(S).normalize(), dirU));
    const Mu = about(Ru, S);
    const E1 = E.clone().applyMatrix4(Mu);
    const W1 = W.clone().applyMatrix4(Mu);
    const Rf = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(W1.sub(E1).normalize(), dirF));
    const Mf = about(Rf, E1).multiply(Mu);
    for (const [name] of rest) {
      if (name === `upperarm${side}`) bind.get(name).premultiply(Mu);
      else if (new RegExp(`^(lowerarm|wrist|hand|handslot)${side}$`).test(name)) bind.get(name).premultiply(Mf);
    }
  }
  return bind;
}

const cache = new Map();

/**
 * Skinned suit geometry for this skeleton. Positions are in model space (bind pose).
 * @returns {{ geometry, bones: string[], bind: Map, probes: {bone, local}[] }}
 */
function suitGeometry(source, rest, U, bulk) {
  const pos = (n) => V().setFromMatrixPosition(rest.get(n).matrix);
  const key = `${bulk}|${['hips', 'chest', 'upperarml', 'upperlegl', 'footl'].map((n) => pos(n).toArray().map((v) => v.toFixed(4)).join(',')).join('|')}`;
  if (cache.has(key)) return cache.get(key);

  const bind = bindPose(rest);
  const J = (n) => V().setFromMatrixPosition(bind.get(n));
  const k = SUIT.scale * U; // suit units → model units
  const toModel = (v) => V(v.x * bulk * k, (v.y - SUIT.floor) * k, v.z * bulk * k);

  // Segments: [bone, suitA, suitB, targetA, targetB, chain]; suit points in suit units.
  const segs = [];
  const hipJ = J('upperlegl');
  const shJ = J('upperarml');
  const torsoSuitY = (n) => {
    // Torso joints: same fraction of the hip→shoulder span on the suit as on the skeleton.
    const t = (J(n).y - hipJ.y) / (shJ.y - hipJ.y);
    return SUIT.hipJoint.y + t * (SUIT.shoulder.y - SUIT.hipJoint.y);
  };
  const torso = ['hips', 'spine', 'chest', 'head'].map((n) => ({ n, suit: V(0, torsoSuitY(n), SUIT.torsoZ[n === 'head' ? 'neck' : n]), tgt: J(n) }));
  const top = { suit: torso[3].suit.clone().add(V(0, 0.2, 0)), tgt: J('head').add(V(0, 0.2 * k, 0)) };
  for (let i = 0; i < 3; i++) segs.push({ bone: torso[i].n, a: torso[i], b: torso[i + 1], chain: 'torso' });
  segs.push({ bone: 'chest', a: torso[3], b: top, chain: 'torso', after: true }); // collar above the neck joint
  for (const [side, s] of [['l', 1], ['r', -1]]) {
    const m = (v) => V(v.x * s, v.y, v.z);
    const jp = (name, suit) => ({ suit: m(suit), tgt: J(`${name}${side}`) });
    const sh = jp('upperarm', SUIT.shoulder);
    const el = jp('lowerarm', SUIT.elbow);
    const wr = jp('wrist', SUIT.wrist);
    const he = { suit: m(SUIT.handEnd), tgt: wr.tgt.clone().add(toModel(m(SUIT.handEnd)).sub(toModel(m(SUIT.wrist)))) };
    segs.push({ bone: `upperarm${side}`, a: sh, b: el, chain: `arm${side}` });
    segs.push({ bone: `lowerarm${side}`, a: el, b: wr, chain: `arm${side}` });
    segs.push({ bone: `wrist${side}`, a: wr, b: he, chain: `arm${side}` });
    const hp = jp('upperleg', SUIT.hipJoint);
    const kn = jp('lowerleg', SUIT.knee);
    const an = jp('foot', SUIT.ankle);
    const ba = jp('toes', SUIT.ball);
    const tip = { suit: m(SUIT.toeTip), tgt: ba.tgt.clone().add(toModel(m(SUIT.toeTip)).sub(toModel(m(SUIT.ball)))) };
    // The suit's thigh is short: stretch the plain middle of the cuisse, not the knee cop or the hip.
    segs.push({ bone: `upperleg${side}`, a: hp, b: kn, chain: `leg${side}`, ease: [0.15, 0.72] });
    segs.push({ bone: `lowerleg${side}`, a: kn, b: an, chain: `leg${side}` });
    segs.push({ bone: `foot${side}`, a: an, b: ba, chain: `leg${side}` });
    segs.push({ bone: `toes${side}`, a: ba, b: tip, chain: `leg${side}` });
  }
  for (const sg of segs) {
    // Displacement of each end: where the suit's joint must move to land on the skeleton's.
    sg.da = sg.a.tgt.clone().sub(toModel(sg.a.suit));
    sg.db = sg.b.tgt.clone().sub(toModel(sg.b.suit));
  }

  // ── Source mesh ──────────────────────────────────────────────────────────
  let src = null;
  source.scene.traverse((o) => {
    if (o.isMesh && !src) src = o;
  });
  src.updateWorldMatrix(true, false);
  const g0 = src.geometry.clone().applyMatrix4(src.matrixWorld);
  const P = g0.attributes.position;
  const N = g0.attributes.normal;
  const n = P.count;

  const boneNames = [...new Set(segs.map((s) => s.bone))];
  const boneIndex = new Map(boneNames.map((b, i) => [b, i]));
  const skinIndex = new Uint16Array(n * 4);
  const skinWeight = new Float32Array(n * 4);
  const out = new Float32Array(n * 3);
  const removed = new Uint8Array(n);
  const armOf = new Float32Array(n); // arm region weight, to cut faces fused between arm and body
  const srcY = new Float32Array(n);
  const p = V();
  const pr = { t: 0, d: 0 };
  const chainW = (chain, w, acc) => {
    // Soft-min over the chain's segments by distance: smooth blends across each joint.
    const list = segs.filter((s) => s.chain === chain);
    const ds = list.map((s) => project(p, s.a.suit, s.b.suit, pr).d);
    const dmin = Math.min(...ds);
    const ws = ds.map((d) => Math.exp(-(d - dmin) / 0.022));
    const sum = ws.reduce((a, b) => a + b, 0);
    list.forEach((s, i) => acc.push([s, (w * ws[i]) / sum]));
  };

  for (let i = 0; i < n; i++) {
    p.fromBufferAttribute(P, i);
    const ax = Math.abs(p.x);
    const side = p.x >= 0 ? 'l' : 'r';
    // Region weights.
    // Arm vs torso: a sharp boundary (a soft one webs the armpit when the arm is raised). Below
    // the armpit it follows the gap between arm and body; above, it runs diagonally up the inside
    // of the pauldron to the neck, so the whole pauldron rides the arm and the cuirass stays put.
    // Lower down, a vertex is arm when it lies within the arm's radius of the upper-arm / forearm
    // axis (the arm hangs close to the body, so a plain x threshold cuts through the inner arm).
    let wArm;
    if (p.y > 0.6) {
      const b = p.y > 0.66 ? Math.max(0.11, 0.205 - (p.y - 0.66) * 0.48) : 0.205;
      wArm = smoothstep(b - 0.012, b + 0.012, ax);
    } else {
      _m.set(ax, p.y, p.z);
      const inArm = project(_m, SUIT.shoulder, SUIT.elbow, pr).d < 0.08
        || project(_m, SUIT.elbow, SUIT.wrist, pr).d < 0.088
        || project(_m, SUIT.wrist, SUIT.handEnd, pr).d < 0.09
        || ax > 0.3;
      wArm = inArm ? 1 : 0;
    }
    if (wArm > 0.5 && p.y < SUIT.handCut) removed[i] = 1;
    armOf[i] = wArm;
    srcY[i] = p.y;
    const wLeg = (1 - wArm) * smoothstep(0.03, -0.1, p.y) * smoothstep(0.0, 0.06, ax);
    const wTorso = Math.max(0, 1 - wArm - wLeg);
    const acc = [];
    if (wTorso > 0) chainW('torso', wTorso, acc);
    if (wArm > 0) chainW(`arm${side}`, wArm, acc);
    if (wLeg > 0) chainW(`leg${side}`, wLeg, acc);
    // Merge per bone, keep the 4 strongest.
    const per = new Map();
    for (const [s, w] of acc) per.set(s.bone, (per.get(s.bone) ?? 0) + w);
    const top4 = [...per].sort((a, b) => b[1] - a[1]).slice(0, 4);
    const tot = top4.reduce((a, [, w]) => a + w, 0);
    top4.forEach(([b, w], j) => {
      skinIndex[i * 4 + j] = boneIndex.get(b);
      skinWeight[i * 4 + j] = w / tot;
    });
    // Displacement field (same weights as the skin, so it is smooth exactly where skinning blends).
    const q = toModel(p);
    const d = V();
    for (const [s, w] of acc) {
      project(p, s.a.suit, s.b.suit, pr);
      const t = s.ease ? smoothstep(s.ease[0], s.ease[1], pr.t) : pr.t;
      d.addScaledVector(_v0.copy(s.da).lerp(s.db, t), w);
    }
    q.add(d);
    out[i * 3] = q.x;
    out[i * 3 + 1] = q.y;
    out[i * 3 + 2] = q.z;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(out, 3));
  geometry.setAttribute('normal', N.clone());
  if (g0.attributes.uv) geometry.setAttribute('uv', g0.attributes.uv.clone());
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  const idx = g0.index.array;
  const keep = [];
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]];
    if (removed[a] || removed[b] || removed[c]) continue;
    // The source mesh fuses the inner arm to the body in places: a face with one corner on the arm
    // and another on the torso would stretch into a web when the arm lifts. Below the shoulder
    // (where arm and body only touch while the arms hang) such faces are cut.
    const lo = Math.min(armOf[a], armOf[b], armOf[c]);
    const hi = Math.max(armOf[a], armOf[b], armOf[c]);
    if (hi - lo > 0.5 && Math.max(srcY[a], srcY[b], srcY[c]) < 0.64) continue;
    keep.push(a, b, c);
  }
  geometry.setIndex(keep);
  g0.dispose();

  // Probes (lowest point checks): the extremes of each bone's dominant vertices, in bind-local space.
  const probes = [];
  const inv = boneNames.map((b) => new THREE.Matrix4().copy(bind.get(b)).invert());
  for (let b = 0; b < boneNames.length; b++) {
    const ext = Array.from({ length: 6 }, () => ({ v: Infinity, p: null }));
    for (let i = 0; i < n; i++) {
      if (removed[i] || skinIndex[i * 4] !== b || skinWeight[i * 4] < 0.6) continue;
      const l = V(out[i * 3], out[i * 3 + 1], out[i * 3 + 2]).applyMatrix4(inv[b]);
      [l.x, -l.x, l.y, -l.y, l.z, -l.z].forEach((v, j) => {
        if (v < ext[j].v) ext[j] = { v, p: l };
      });
    }
    for (const e of ext) if (e.p) probes.push({ bone: boneNames[b], local: e.p });
  }

  // Waist (belt line) front/back on the centre line, model space: cloth hangs from here.
  const waist = { y: 0, front: -Infinity, back: Infinity };
  let wn = 0;
  for (let i = 0; i < n; i++) {
    p.fromBufferAttribute(P, i);
    if (Math.abs(p.x) > 0.03 || Math.abs(p.y - SUIT.waist) > 0.02) continue;
    waist.y += out[i * 3 + 1];
    wn++;
    waist.front = Math.max(waist.front, out[i * 3 + 2]);
    waist.back = Math.min(waist.back, out[i * 3 + 2]);
  }
  waist.y /= Math.max(1, wn);

  const result = { geometry, bones: boneNames, bind, probes, waist };
  cache.set(key, result);
  return result;
}

/**
 * The suit for one knight: a SkinnedMesh on this knight's bones.
 * @param tint plate colour (multiplies the texture)
 */
export function buildSuit(source, rest, U, style, tint) {
  const { geometry, bones, bind, probes, waist } = suitGeometry(source, rest, U, style.bulk ?? 1);
  const B = bones.map((b) => rest.get(b).bone);
  const skeleton = new THREE.Skeleton(B, bones.map((b) => new THREE.Matrix4().copy(bind.get(b)).invert()));
  let srcMat = null;
  source.scene.traverse((o) => {
    if (o.isMesh && !srcMat) srcMat = o.material;
  });
  const material = srcMat.clone();
  material.color = new THREE.Color(style.plate).multiply(new THREE.Color(tint));
  material.metalness = style.metalness;
  material.roughness = style.roughness;
  material.side = THREE.DoubleSide; // the suit is an open shell at the collar, cuffs and soles
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.bind(skeleton, new THREE.Matrix4()); // geometry is already in model space, bind pose
  mesh.frustumCulled = false;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = 'suit';
  B[0].parent.add(mesh); // anywhere: an attached skin ignores its own transform
  return {
    mesh,
    material,
    waist,
    probes: probes.map((p) => ({ bone: rest.get(p.bone).bone, local: p.local })),
    dispose() {
      mesh.removeFromParent();
      skeleton.dispose();
      material.dispose(); // the shared geometry and textures stay cached
    },
  };
}
