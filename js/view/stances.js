import * as THREE from 'three';
import { damp } from '../core/math.js';
import { WEAPONS } from '../sim/weapons.js';
import { swingFor, swingPose } from './swings.js';

// Weapon stances: how each knight carries its blade while it walks, runs, guards and jumps. The
// rig's clips are generic (one walk, one run, one block), so the style is laid over them after
// the mixer: the torso leans or turns, the sword arm is reached by IK to a grip position with the
// blade at a set angle, and the off hand goes to the grip, a rest position or stays with the clip.
// Legs, rolls and hit reactions are untouched (the stance fades out under one-shots); attacks are
// choreographed in swings.js and laid on by the same layer.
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

// The pose each weapon settles back into after an attack (none: the clip's own idle).
const REST = { katana: 'low', rapier: 'garde' };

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
const _p = v(0, 0, 0);
const _p2 = v(0, 0, 0);
const _p3 = v(0, 0, 0);
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _q3 = new THREE.Quaternion();
const _mq = new THREE.Quaternion();
const _ax = v(0, 0, 0);
const _e = new THREE.Euler();
const LEFT_POLE = v(0.236 + 0.5, 1.45 - 0.5, -0.1); // two-handed grips: left elbow out and down

/** A blade pose in model space (model units): grip, orientation, elbow. */
const newPose = () => ({ g: v(0, 0, 0), q: new THREE.Quaternion(), p: v(0, 0, 0) });
function blendPose(out, a, b, t) {
  out.g.lerpVectors(a.g, b.g, t);
  out.q.slerpQuaternions(a.q, b.q, t);
  out.p.lerpVectors(a.p, b.p, t);
  return out;
}
const copyPose = (out, a) => blendPose(out, a, a, 0);
const _live = newPose();
const _blend = newPose();

const smoother = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (x * (x * 6 - 15) + 10));

/**
 * Lays the weapon's stance (stances above) and attack choreography (swings.js) over the animated
 * pose: IK for the sword arm and off hand, a lean and turn for the torso. Whenever what drives
 * the pose changes — into an attack, the next attack of a combo, out of recovery into the stance
 * or a roll, a hit — every posed bone blends from where it was on screen, so nothing pops.
 */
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
    this.sw = { g: v(0, 0, 0), q: new THREE.Quaternion(), p: v(0, 0, 0), lean: 0, twist: 0, l2: 0, u: 0 };
    // Every bone this layer or the off-hand grip poses: blended as a set on a change of driver.
    this.bones = [this.spine, this.chest, this.head, this.R.upper, this.R.lower, this.R.wrist, this.L.upper, this.L.lower, this.L.wrist];
    this.last = null;       // their rotations on screen last frame
    this.src = 'free';      // what drives the pose: 'free' (clip + stance) or one attack
    this.trans = null;      // { from, t, dur }: blending from the old driver's last pose
    this.swing = null;
    this.attackWeight = 0;
    this.neutralWeight = 0;
    this.neutral = new Map();
    this.time = 0;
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

  /**
   * Blend weights toward the current situation and pick the driver (call every frame before
   * apply). `t` is the sim tick to show (fractional, frozen in hitstop and while charging).
   */
  update(dt, sim, weaponId, t = sim.stateTick) {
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
    this.sim = sim;
    this.tick = t;
    this.time += dt;

    this.swing = sim.state === 'attack' ? swingFor(weaponId, sim.action.name) : null;
    // Driver: an attack, or the clip that is playing (a jump, roll, hit — or locomotion).
    const clip = this.view.oneShot;
    const src = this.swing ? `attack${sim.actionId}` : clip ? `clip:${clip.key}:${clip.actionId}` : 'free';
    // Out of an attack straight into the stance (the change of driver blends it in).
    if (src === 'free' && this.src.startsWith('attack') && !clip) {
      for (const n of Object.keys(W)) delete W[n];
      Object.assign(W, want);
    }
    if (src !== this.src) {
      this.src = src;
      let dur;
      if (this.swing) {
        // Into an attack: arrive at the first key (the wind-up) from wherever the blade was.
        const first = this.swing.keys[0].u * sim.action.def.startup;
        dur = Math.min(0.3, Math.max(0.07, first / 60));
      } else dur = sim.state === 'stagger' || sim.state === 'dead' || clip ? 0.1 : 0.26;
      this.trans = this.last
        ? { from: this.last.map((q) => q.clone()), pose: copyPose(newPose(), this.lastPose), grip: this.lastGrip, t: 0, dur }
        : null;
    } else if (this.trans) this.trans.t += dt;
    this.neutralWeight += ((this.swing ? 0.6 : 0) - this.neutralWeight) * damp(14, dt);
  }

  /** Lay stance and swing over the animated pose (after the mixer, before the off-hand grip IK). */
  apply() {
    const sim = this.sim;
    if (!sim) return;
    const model = this.model;
    const U = this.view.U;
    const S = STANCES[this.weaponId] ?? {};
    // The chest's bob (crouches, run cycle) carries every pose.
    const bob = model.worldToLocal(this.chest.getWorldPosition(v(0, 0, 0))).sub(this.chestRest);
    const toWorld = (p) => model.localToWorld(p.clone());
    model.getWorldQuaternion(_mq);

    // Stance: the poses' weighted average (orientations by successive slerp). During an attack
    // the stance gives way to the swing, which hands back to the weapon's rest stance (if any).
    const rest = this.swing ? REST[this.weaponId] : null;
    const weights = this.swing ? (rest ? { [rest]: 1 } : {}) : this.weights;
    const list = Object.entries(weights).filter(([n, w]) => w > 1e-3 && S[n]);
    let total = 0;
    for (const [, w] of list) total += w;
    const W = Math.min(1, total);
    let lean = 0;
    let twist = 0;
    let headPitch = 0;
    let stance = null;
    let left = null;
    let leftW = 0;
    if (total > 1e-3) {
      const grip = _p.set(0, 0, 0);
      const pole = _p2.set(0, 0, 0);
      const quat = _q.identity();
      let acc = 0;
      let stanceLeft = null;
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
          stanceLeft = c.left;
          leftW = w;
        }
      }
      // Stance frame: model space shifted by the bob, turned by the lean and twist about the
      // base of the spine.
      const pivot = this.spineRest.clone().add(bob);
      const R = new THREE.Quaternion().setFromEuler(_e.set(lean, twist, 0, 'YXZ'));
      const frame = (p) => p.clone().add(bob).sub(pivot).applyQuaternion(R).add(pivot);
      stance = { g: toWorld(frame(grip)), p: toWorld(frame(pole)), q: _mq.clone().multiply(R).multiply(quat) };
      if (stanceLeft) {
        left = stanceLeft.grip !== undefined ? stanceLeft : { wrist: toWorld(frame(stanceLeft.wrist)), pole: toWorld(frame(stanceLeft.pole)) };
        leftW = Math.min(1, leftW);
      }
    }

    // Swing: over everything, handing back at the end of recovery.
    let a = 0;
    const sw = this.sw;
    if (this.swing) {
      const act = sim.action;
      const def = act.def;
      const charge = def.charge && act.charge > 0 && !act.chargeDone ? act.charge / def.charge.maxTicks : 0;
      swingPose(this.swing, def, this.tick, charge, this.time, sw);
      sw.g.multiplyScalar(U).add(bob);
      sw.p.multiplyScalar(U).add(bob);
      a = sw.u < 2.5 ? 1 : 1 - smoother((sw.u - 2.5) / 0.5);
    }
    this.attackWeight = a;
    this.active = W > 1e-3 || a > 0;
    // Where the off hand holds the grip now (for keeping two hands together through a blend).
    this.gripNow = a > 0.5 && this.swing.left?.grip !== undefined ? this.swing.left.grip : left?.grip !== undefined && leftW > 0.5 ? left.grip : null;
    if (!this.active) return;

    // Torso. During attacks the clip's own chest swing is mostly taken out, so the turn follows
    // the blade and not whichever swing the clip was made for.
    if (this.neutralWeight > 0.01) {
      const n = this.neutralFor(this.weaponId);
      if (n.spine) this.spine.quaternion.slerp(n.spine, this.neutralWeight);
      if (n.chest) this.chest.quaternion.slerp(n.chest, this.neutralWeight);
      this.spine.updateMatrixWorld(true);
    }
    lean = lean * (1 - a) + sw.lean * a;
    twist = twist * (1 - a) + sw.twist * a;
    headPitch *= 1 - a;
    const side = _ax.set(1, 0, 0).applyQuaternion(_mq);
    const up = v(0, 1, 0).applyQuaternion(_mq);
    const turn = new THREE.Quaternion();
    if (lean) {
      rotateWorld(this.spine, turn.setFromAxisAngle(side, lean * 0.45));
      rotateWorld(this.chest, turn.setFromAxisAngle(side, lean * 0.55));
    }
    if (twist) {
      rotateWorld(this.spine, turn.setFromAxisAngle(up, twist * 0.35));
      rotateWorld(this.chest, turn.setFromAxisAngle(up, twist * 0.65));
    }
    if (headPitch) rotateWorld(this.head, turn.setFromAxisAngle(side, headPitch));
    if (twist) rotateWorld(this.head, turn.setFromAxisAngle(up, -twist * 0.8));
    if (a > 0 && sw.lean > 0) rotateWorld(this.head, turn.setFromAxisAngle(side, -sw.lean * 0.6 * a)); // eyes on the target

    // Sword arm: the stance over the clip, the swing over that.
    if (stance) this.reachWeapon(stance.q, stance.g, stance.p, W);
    if (a > 0) this.reachWeapon(_mq.clone().multiply(sw.q), toWorld(sw.g), toWorld(sw.p), a);

    // Off hand: the stance's, then the swing's over it.
    if (left && leftW > 1e-3) this.placeLeft(left, leftW);
    if (a > 0) {
      const resolve = (L) => {
        if (!L || L === 'behind' || L.grip !== undefined) return L;
        return { wrist: toWorld(_p3.fromArray(L.wrist).multiplyScalar(U).add(bob)), pole: toWorld(_p3.fromArray(L.pole).multiplyScalar(U).add(bob)) };
      };
      const L1 = resolve(this.swing.left);
      if (L1) this.placeLeft(L1, a);
      const L2 = resolve(this.swing.left2);
      if (L2 && sw.l2 > 1e-3) this.placeLeft(L2, a * sw.l2);
    }
  }

  /**
   * After the off-hand grip logic: blend from the old driver's pose and remember this one. The
   * torso and off arm blend bone by bone; the sword arm blends the blade itself (grip position
   * and orientation) and is solved again, so the blade takes the direct way and never whips
   * round through some other angle on its way.
   */
  finish() {
    const B = this.bones;
    const view = this.view;
    const ud = view.weapon.userData;
    let grip = this.active ? this.gripNow : null;
    if (grip === null && ud.offhand && ud.offhandPose !== 'behind' && view.offhandWeight > 0.5) grip = -ud.offhand.position.y;
    if (this.trans) {
      const T = this.trans;
      const e = smoother(T.t / T.dur);
      if (e >= 1) this.trans = null;
      else {
        const live = this.measure(_live);
        for (const i of [0, 1, 2, 6, 7, 8]) B[i].quaternion.slerpQuaternions(T.from[i], B[i].quaternion.clone(), e);
        this.spine.updateMatrixWorld(true);
        const P = blendPose(_blend, T.pose, live, e);
        const model = this.model;
        model.getWorldQuaternion(_mq);
        this.reachWeapon(_mq.clone().multiply(P.q), model.localToWorld(P.g.clone()), model.localToWorld(P.p.clone()), 1);
        if (grip !== null) this.leftToGrip(grip, T.grip !== null ? 1 : e);
      }
    }
    this.last ??= B.map(() => new THREE.Quaternion());
    for (let i = 0; i < B.length; i++) this.last[i].copy(B[i].quaternion);
    this.lastPose = this.measure(this.lastPose ?? newPose());
    this.lastGrip = grip;
  }

  /** The blade's pose as it is now: grip and elbow positions, orientation (model space). */
  measure(pose) {
    const model = this.model;
    const weapon = this.view.weapon;
    model.worldToLocal(weapon.getWorldPosition(pose.g));
    model.getWorldQuaternion(_q2);
    weapon.getWorldQuaternion(_q3);
    pose.q.copy(_q2.invert().multiply(_q3));
    model.worldToLocal(this.R.lower.getWorldPosition(pose.p)); // the elbow serves as its own pole
    return pose;
  }

  /** Spine and chest rotations of the weapon's idle clip (first frame). */
  neutralFor(weaponId) {
    let n = this.neutral.get(weaponId);
    if (n) return n;
    const clip = this.view.clip(WEAPONS[weaponId].idleClip);
    const quat = (name) => {
      const tr = clip.tracks.find((t) => t.name === `${name}.quaternion`);
      return tr ? new THREE.Quaternion().fromArray(tr.values, 0) : null;
    };
    n = { spine: quat(this.spine.name), chest: quat(this.chest.name) };
    this.neutral.set(weaponId, n);
    return n;
  }

  placeLeft(L, w) {
    const A = this.L;
    if (L === 'behind') {
      const H = this.view.behindBack;
      this.solve(A.upper, A.lower, A.wrist, H.bone.localToWorld(_p.copy(H.wrist)), w, H.bone.localToWorld(_p2.copy(H.pole)));
    } else if (L.grip !== undefined) this.leftToGrip(L.grip, w);
    else this.solve(A.upper, A.lower, A.wrist, L.wrist, w, L.pole);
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
    const pole = this.model.localToWorld(LEFT_POLE.clone().multiplyScalar(this.view.U));
    for (let i = 0; i < 3; i++) {
      // Grip point in world: the weapon's origin moved d metres down its own axis.
      weapon.getWorldPosition(_p2);
      weapon.getWorldQuaternion(_q2);
      const point = _p2.clone().addScaledVector(v(0, 1, 0).applyQuaternion(_q2), -d);
      slot.getWorldPosition(_p3);
      const t = wrist.getWorldPosition(v(0, 0, 0)).sub(_p3).add(point);
      this.solve(upper, lower, wrist, t, w, this.swing || this.trans ? pole : null);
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
