import * as THREE from 'three';
import { damp } from '../core/math.js';

// Weapon stances: how each knight carries its blade while it walks, runs, guards and jumps. The
// rig's clips are generic (one walk, one run, one block), so the style is laid over them after
// the mixer: the torso leans or turns, the sword arm is reached by IK to a grip position with the
// blade at a set angle, and the off hand goes to the grip, a rest position or stays with the clip.
// Legs, attacks, rolls and hit reactions are untouched (the layer fades out under one-shots).
//
// Poses are authored in metres in the knight's own frame (model space: +Z forward, +X the knight's
// left, Y up from the floor). They follow the chest's bob (crouch, run cycle) and the stance's own
// lean and twist, but not whatever the underlying clip does to the chest's angle, so a pose looks
// the same over any clip.
//   grip   where the weapon's grip (its origin) goes
//   dir    which way the blade points (from the grip)
//   side   the blade's +X (its edge, or the slab's width) — made perpendicular to dir
//   pole   where the sword elbow points
//   left   off hand: null = leave it to the clip / the weapon's own grip logic;
//          { grip: d } = on the grip, d metres down the handle; { wrist, pole } = a rest position
//   lean / twist / headPitch   torso pitch forward, torso turn (right shoulder forward), head
//          counter-pitch (radians)
// Rest-pose landmarks: shoulders (±0.236, 1.50, 0), arm reach to the grip about 0.75 m.

const v = (x, y, z) => new THREE.Vector3(x, y, z);

export const STANCES = {
  greatsword: {
    // Walking and running with the slab resting on the right shoulder, one hand on the grip.
    carry: { grip: v(-0.15, 1.5, 0.3), dir: v(-0.12, 0.22, -0.97), side: v(1, 0, 0), pole: v(-0.55, 0.9, 0.15), lean: 0.06 },
    // Blocking: the whole blade held upright across the body like a wall, both hands on the grip.
    guard: { grip: v(-0.06, 1.02, 0.4), dir: v(0.4, 1, 0.1), side: v(1, 0, 0), pole: v(-0.55, 0.85, 0.1), lean: 0.08 },
  },
  katana: {
    // Standing and walking: blade low and forward in the right hand, the left resting on the hip.
    low: {
      grip: v(-0.26, 0.98, 0.24), dir: v(0.08, -0.42, 1), side: v(0, -1, 0), pole: v(-0.55, 1.0, -0.1),
      left: { wrist: v(0.21, 0.98, 0.05), pole: v(0.6, 1.1, -0.25) },
    },
    // Running: body pitched forward, both arms swept straight back, the katana trailing behind.
    run: {
      grip: v(-0.3, 1.16, -0.5), dir: v(-0.15, -0.55, -1), side: v(0, 1, 0), pole: v(-0.6, 1.7, -0.25),
      left: { wrist: v(0.3, 1.2, -0.45), pole: v(0.6, 1.7, -0.25) },
      lean: 0.55, headPitch: -0.5,
    },
    // Guard: two hands, blade raised at an angle across the front.
    guard: { grip: v(-0.06, 1.25, 0.38), dir: v(0.5, 0.8, 0.3), side: v(0, 0.3, 1), pole: v(-0.5, 0.9, 0.1), left: { grip: 0.11 } },
    jump: {
      grip: v(-0.3, 1.2, -0.45), dir: v(-0.15, -0.05, -1), side: v(0, 1, 0), pole: v(-0.6, 1.7, -0.25),
      left: { wrist: v(0.32, 1.25, -0.4), pole: v(0.6, 1.7, -0.25) },
      lean: 0.2, headPitch: -0.2,
    },
  },
  rapier: {
    // En garde (standing, stepping): side-on, sword arm forward, point at the opponent's face,
    // off hand behind the back (the weapon's own off-hand pose).
    garde: { grip: v(-0.2, 1.2, 0.45), dir: v(0.12, 0.3, 1), side: v(1, 0, 0), pole: v(-0.3, 0.8, 0.15), twist: 0.32 },
    // Running: point lowered and forward, the off arm swinging free.
    run: { grip: v(-0.25, 1.02, 0.28), dir: v(0.05, -0.3, 1), side: v(1, 0, 0), pole: v(-0.45, 0.8, 0.0), twist: 0.1, lean: 0.12 },
    // Parry: hand up at chest height, blade nearly upright in front of the face.
    guard: { grip: v(-0.12, 1.3, 0.42), dir: v(0.08, 1, 0.45), side: v(1, 0, 0), pole: v(-0.35, 0.85, 0.1), twist: 0.32 },
    // Leaping: point aimed ahead, off arm thrown out for balance.
    jump: {
      grip: v(-0.22, 1.35, 0.45), dir: v(0, -0.2, 1), side: v(1, 0, 0), pole: v(-0.4, 0.9, 0.0),
      left: { wrist: v(0.62, 1.42, -0.08), pole: v(0.55, 1.9, -0.35) },
      twist: 0.2,
    },
  },
};

/** Which pose(s) apply now, as weights (summing to at most 1). */
function poseWeights(weaponId, sim, view, out) {
  for (const k of Object.keys(out)) delete out[k];
  const w = view.locoWeights;
  const free = !view.oneShot;
  const jumping = sim.state === 'jump';
  const guard = view.guardWeight;
  const keep = 1 - guard; // the guard takes over from whatever the feet are doing
  const step = w.idle + w.walk + w.back + w.strafeLeft + w.strafeRight;
  if (weaponId === 'greatsword') {
    out.carry = free ? (w.walk + w.run) * keep : jumping ? 1 : 0;
    out.guard = guard;
  } else if (weaponId === 'katana') {
    out.low = free ? step * keep : 0;
    out.run = free ? w.run * keep : 0;
    out.jump = jumping ? 1 : 0;
    out.guard = guard;
  } else if (weaponId === 'rapier') {
    out.garde = free ? step * keep : 0;
    out.run = free ? w.run * keep : 0;
    out.jump = jumping ? 1 : 0;
    out.guard = guard;
  }
  return out;
}

const _w = {};
const _pos = v(0, 0, 0);
const _p2 = v(0, 0, 0);
const _p3 = v(0, 0, 0);
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _ax = v(0, 0, 0);
const _e = new THREE.Euler();
const UP = v(0, 1, 0);

export class StanceLayer {
  /**
   * @param view   the FighterView (bones, rest pose, U)
   * @param bone   name → bone lookup on the model
   * @param solve  two-bone IK (upper, lower, wrist, target, weight, pole)
   */
  constructor(view, bone, solve) {
    this.view = view;
    this.solve = solve;
    this.spine = bone('spine');
    this.chest = bone('chest');
    this.head = bone('head');
    this.R = view.rightArm;
    this.L = view.leftArm;
    this.model = view.body.children[0];
    this.chestRest = v(0, 0, 0).setFromMatrixPosition(view.rest.get('chest').matrix); // model units
    this.spineRest = v(0, 0, 0).setFromMatrixPosition(view.rest.get('spine').matrix);
    this.weights = {};   // pose → smoothed weight
    this.compiled = new Map();
  }

  /** Pose in model space (positions in model units, weapon orientation as a quaternion). */
  compile(weaponId, name) {
    const key = `${weaponId}:${name}`;
    let c = this.compiled.get(key);
    if (c) return c;
    const P = STANCES[weaponId][name];
    const U = this.view.U;
    const local = (p) => p.clone().multiplyScalar(U);
    const Y = P.dir.clone().normalize();
    const X = P.side.clone().addScaledVector(Y, -P.side.dot(Y)).normalize();
    const Z = v(0, 0, 0).crossVectors(X, Y);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
    c = {
      grip: local(P.grip),
      pole: local(P.pole),
      quat: q,
      left: P.left?.wrist ? { wrist: local(P.left.wrist), pole: local(P.left.pole) } : P.left?.grip ? { grip: P.left.grip } : null,
      lean: P.lean ?? 0,
      twist: P.twist ?? 0,
      headPitch: P.headPitch ?? 0,
    };
    this.compiled.set(key, c);
    return c;
  }

  /** Blend weights toward the current situation (call every frame before apply). */
  update(dt, sim, weaponId) {
    const want = poseWeights(weaponId, sim, this.view, _w);
    const W = this.weights;
    for (const k of Object.keys(W)) want[k] ??= 0; // poses no longer wanted fade out
    // Quick to leave for an attack, roll or hit (the clip must read from its first frames).
    const k = damp(this.view.oneShot && sim.state !== 'jump' ? 26 : 10, dt);
    for (const [name, target] of Object.entries(want)) {
      const cur = W[name] ?? 0;
      W[name] = cur + (target - cur) * k;
      if (W[name] < 1e-3 && target === 0) delete W[name];
    }
    this.weaponId = weaponId;
  }

  /** Lay the stance over the animated pose (after the mixer, before the off-hand grip IK). */
  apply() {
    const S = STANCES[this.weaponId];
    if (!S) return;
    const list = Object.entries(this.weights).filter(([n, w]) => w > 1e-3 && S[n]);
    if (!list.length) return;
    let total = 0;
    for (const [, w] of list) total += w;
    const W = Math.min(1, total);
    // Blend the poses (weighted average; orientations by successive slerp).
    let lean = 0;
    let twist = 0;
    let headPitch = 0;
    const grip = _pos.set(0, 0, 0);
    const pole = _p2.set(0, 0, 0);
    const quat = _q.identity();
    let acc = 0;
    let left = null;
    let leftW = 0;
    for (const [name, w] of list) {
      const c = this.compile(this.weaponId, name);
      const f = w / total;
      lean += c.lean * w;
      twist += c.twist * w;
      headPitch += c.headPitch * w;
      grip.addScaledVector(c.grip, f);
      pole.addScaledVector(c.pole, f);
      acc += w;
      quat.slerp(c.quat, acc > 0 ? w / acc : 1);
      if (c.left && w > leftW) {
        left = c.left;
        leftW = w;
      }
    }

    // Frame: model space, shifted by the chest's bob, turned by the stance's lean and twist about
    // the base of the spine.
    const model = this.model;
    const bob = model.worldToLocal(this.chest.getWorldPosition(v(0, 0, 0))).sub(this.chestRest);
    const pivot = this.spineRest.clone().add(bob);
    const R = new THREE.Quaternion().setFromEuler(_e.set(lean, twist, 0, 'YXZ'));
    const toWorld = (p) => model.localToWorld(p.clone().add(bob).sub(pivot).applyQuaternion(R).add(pivot));

    // Torso: pitch forward about the knight's own left-right axis, turn about vertical, and keep
    // the head looking ahead.
    if (lean || twist || headPitch) {
      model.getWorldQuaternion(_q2);
      const side = _ax.set(1, 0, 0).applyQuaternion(_q2);
      const turn = new THREE.Quaternion();
      if (lean) {
        rotateWorld(this.spine, turn.setFromAxisAngle(side, lean * 0.45));
        rotateWorld(this.chest, turn.setFromAxisAngle(side, lean * 0.55));
      }
      if (twist) rotateWorld(this.chest, turn.setFromAxisAngle(UP, twist));
      if (headPitch) rotateWorld(this.head, turn.setFromAxisAngle(side, headPitch));
      if (twist) rotateWorld(this.head, turn.setFromAxisAngle(UP, -twist * 0.8));
    }

    // Sword arm: blade orientation, then reach so the grip lands on the target.
    const gripW = toWorld(grip);
    const poleW = toWorld(pole);
    model.getWorldQuaternion(_q2);
    const weaponQ = _q2.multiply(R).multiply(quat).clone(); // desired world orientation of the weapon
    this.reachWeapon(weaponQ, gripW, poleW, W);

    // Off hand.
    if (left && leftW > 1e-3) {
      const lw = Math.min(1, leftW);
      if (left.grip !== undefined) this.leftToGrip(left.grip, lw);
      else {
        const t = toWorld(left.wrist);
        const p = toWorld(left.pole);
        this.solve(this.L.upper, this.L.lower, this.L.wrist, t, lw, p);
      }
    }
  }

  /** Point the held weapon at world orientation q with its grip at g (blended by w). */
  reachWeapon(q, g, pole, w) {
    const { upper, lower, wrist } = this.R;
    const weapon = this.view.weapon;
    const u0 = upper.quaternion.clone();
    const l0 = lower.quaternion.clone();
    const r0 = wrist.quaternion.clone();
    // Wrist orientation that gives the weapon orientation q: Wd = q · Qc⁻¹ · Wc.
    const wristWorldQ = () => {
      weapon.getWorldQuaternion(_q3);
      wrist.getWorldQuaternion(_q2);
      return _q3.invert().premultiply(q).multiply(_q2).clone();
    };
    const setWristWorld = (Wd) => {
      wrist.parent.getWorldQuaternion(_q2);
      wrist.quaternion.copy(_q2.invert().multiply(Wd));
      wrist.updateMatrixWorld(true);
    };
    const Wd = wristWorldQ();
    setWristWorld(Wd);
    // Wrist target: the grip offset (wrist → grip) is fixed by the wrist's orientation.
    const off = weapon.getWorldPosition(v(0, 0, 0)).sub(wrist.getWorldPosition(v(0, 0, 0)));
    this.solve(upper, lower, wrist, g.clone().sub(off), 1, pole);
    setWristWorld(Wd);
    if (w < 1) {
      upper.quaternion.slerpQuaternions(u0, upper.quaternion.clone(), w);
      lower.quaternion.slerpQuaternions(l0, lower.quaternion.clone(), w);
      wrist.quaternion.slerpQuaternions(r0, wrist.quaternion.clone(), w);
      upper.updateMatrixWorld(true);
    }
  }

  /** Close the left hand on the grip, d metres below the right hand along the handle. */
  leftToGrip(d, w) {
    const { upper, lower, wrist, slot } = this.L;
    const weapon = this.view.weapon; // built in metres, world scale 1
    for (let i = 0; i < 3; i++) {
      // Grip point in world: the weapon's origin moved d metres down its own axis.
      weapon.getWorldPosition(_p2);
      weapon.getWorldQuaternion(_q2);
      const point = _p2.clone().addScaledVector(v(0, 1, 0).applyQuaternion(_q2), -d);
      slot.getWorldPosition(_p3);
      const t = wrist.getWorldPosition(v(0, 0, 0)).sub(_p3).add(point);
      this.solve(upper, lower, wrist, t, w);
    }
  }
}

/** Rotate a bone by world-space rotation r about its own origin. */
function rotateWorld(bone, r) {
  bone.parent.getWorldQuaternion(_qa);
  _qb.copy(_qa).multiply(bone.quaternion).premultiply(r);
  bone.quaternion.copy(_qa.invert().multiply(_qb));
  bone.updateMatrixWorld(true);
}
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
