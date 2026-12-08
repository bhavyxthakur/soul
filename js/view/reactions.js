import * as THREE from 'three';
import { swingFor } from './swings.js';

// Hit reactions by what hit you. The hit clips are generic, so each blow adds a procedural jolt
// on top of them (torso, head, off hand), shaped by the attacker's weapon and the way its blade
// travelled:
//   greatsword  crushing: thrown back and twisted hard, slow heavy sway after
//   katana      slicing: a sharp twist along the cut, the off hand goes to the wound
//   rapier      piercing: a quick hunch around the puncture, hand to the chest
// Impulses add up, so a second hit never cuts the first one off. Purely visual, no sim state.

const PROFILES = {
  //          snap(s) push  twist chop  pierce head  sway  clutch
  greatsword: { tau: 0.085, push: 0.42, twist: 0.32, chop: 0.42, pierce: 0.4, head: 0.5, sway: 0.12, clutch: 0 },
  katana: { tau: 0.05, push: 0.2, twist: 0.5, chop: 0.28, pierce: 0.32, head: 0.35, sway: 0, clutch: 1 },
  rapier: { tau: 0.035, push: 0.1, twist: 0.12, chop: 0.18, pierce: 0.38, head: 0.4, sway: 0, clutch: 1 },
};

const env = (t, tau) => (t <= 0 ? 0 : (t / tau) * Math.exp(1 - t / tau));
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const UP = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _mq = new THREE.Quaternion();
const _side = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _up = new THREE.Vector3();

export class ReactionLayer {
  constructor(view, bone, solve) {
    this.view = view;
    this.solve = solve;
    this.spine = bone('spine');
    this.chest = bone('chest');
    this.head = bone('head');
    this.L = view.leftArm;
    this.model = view.body.children[0];
    this.impulses = [];
    this.lastKey = null;
    this.lastHealth = null;
    // Off-hand clutch points (model metres) in the chest's frame, so they move with the torso.
    const toChest = new THREE.Matrix4().copy(view.rest.get('chest').matrix).invert();
    this.atChest = (x, y, z) => new THREE.Vector3(x, y, z).multiplyScalar(view.U).applyMatrix4(toChest);
    this.clutchPole = this.atChest(0.75, 0.9, -0.15);
  }

  /** Notice new blows (call every frame with the fighter and its opponent). */
  update(dt, sim, other) {
    for (const im of this.impulses) im.t += dt;
    this.impulses = this.impulses.filter((im) => im.t < 1.6);
    let scale = 0;
    let key = null;
    if (sim.state === 'stagger' && !sim.action.deflected) {
      key = `s${sim.actionId}`;
      scale = (sim.action.heavy ? 1.25 : 1) * (sim.action.guardBreak ? 1.15 : 1);
    } else if (sim.state === 'guard' && sim.action.blockstun > 0 && !sim.action.deflected) {
      key = `g${sim.actionId}`;
      scale = 0.35;
    } else if (sim.state === 'dead') {
      key = `d${sim.actionId}`;
      scale = 1.2;
    } else if (this.lastHealth !== null && sim.health < this.lastHealth && sim.state === 'attack') {
      key = `a${sim.actionId}:${sim.health}`; // struck through hyper armor: a flinch
      scale = 0.4;
    }
    this.lastHealth = sim.health;
    if (!key || key === this.lastKey) return;
    this.lastKey = key;
    if (!other) return;
    this.impulses.push(this.describe(sim, other, scale));
    if (this.impulses.length > 3) this.impulses.shift();
  }

  /** What kind of blow it was, from the attacker's weapon and current swing. */
  describe(sim, other, scale) {
    const prof = PROFILES[other.weapon.id] ?? PROFILES.katana;
    let cut = 0;      // twist direction (+ = turn to the victim's left)
    let chop = 0;     // share of the blow coming down from above
    let pierce = 0;   // a thrust or plunge
    if (other.state === 'attack') {
      const def = other.action.def;
      const span = def.arc[1] - def.arc[0];
      if (Math.abs(span) < 20) pierce = 1;
      else {
        // Blade moving to the attacker's right = toward the victim's left.
        cut = -Math.sign(span);
        const tilt = ((swingFor(other.weapon.id, other.action.name)?.tilt ?? 0) * Math.PI) / 180;
        chop = Math.max(0, Math.sin(tilt));
        cut *= Math.abs(Math.cos(tilt));
      }
    } else pierce = 0.5;
    // Push direction in the victim's own frame (away from the attacker).
    const dx = sim.x - other.x;
    const dz = sim.z - other.z;
    const len = Math.hypot(dx, dz) || 1;
    const s = Math.sin(-sim.yaw);
    const c = Math.cos(-sim.yaw);
    const px = (dx * c + dz * s) / len;
    const pz = (-dx * s + dz * c) / len;
    return { t: 0, prof, scale, cut, chop, pierce, px, pz, clutch: scale >= 0.9 ? prof.clutch : 0 };
  }

  /** Lay the jolts over the pose (after the stance layer and off-hand grip). */
  apply() {
    if (!this.impulses.length) return;
    let lean = 0;
    let bend = 0;
    let twist = 0;
    let head = 0;
    let clutch = 0;
    let wound = null;
    for (const im of this.impulses) {
      const P = im.prof;
      const e = env(im.t, P.tau) * im.scale;
      const lag = env(im.t - P.tau * 0.6, P.tau * 1.4) * im.scale;
      const sway = P.sway * Math.sin((im.t * Math.PI * 2) / 0.5) * Math.exp(-im.t / 0.35) * im.scale;
      const push = P.push * (1 - im.chop) * (1 - im.pierce);
      lean += (im.pz * push + im.chop * P.chop + im.pierce * P.pierce) * e + sway * im.pz;
      bend += im.px * push * e + sway * im.px;
      twist += im.cut * P.twist * e;
      head += (im.pierce * 0.4 + im.chop * 0.6 + 0.8 * (1 - im.chop) * (1 - im.pierce)) * P.head * lag; // whips after the body
      const c = im.clutch * smooth(im.t / 0.12) * (1 - smooth((im.t - 0.5) / 0.35));
      if (c > clutch) {
        clutch = c;
        wound = im.pierce > 0.5 ? this.atChest(0.02, 1.28, 0.17) : this.atChest(-0.06 * (im.cut || 1), 1.18, 0.16);
      }
    }
    this.model.getWorldQuaternion(_mq);
    _side.set(1, 0, 0).applyQuaternion(_mq);
    _fwd.set(0, 0, 1).applyQuaternion(_mq);
    _up.copy(UP).applyQuaternion(_mq);
    const turn = (bone, axis, a) => {
      if (Math.abs(a) < 1e-4) return;
      _q.setFromAxisAngle(axis, a);
      bone.parent.getWorldQuaternion(_qa);
      _qb.copy(_qa).multiply(bone.quaternion).premultiply(_q);
      bone.quaternion.copy(_qa.invert().multiply(_qb));
      bone.updateMatrixWorld(true);
    };
    turn(this.spine, _side, lean * 0.4);
    turn(this.chest, _side, lean * 0.6);
    turn(this.spine, _fwd, -bend * 0.5);
    turn(this.chest, _fwd, -bend * 0.5);
    turn(this.spine, _up, twist * 0.4);
    turn(this.chest, _up, twist * 0.6);
    turn(this.head, _side, head);
    if (clutch > 1e-3 && wound) {
      const A = this.L;
      this.solve(A.upper, A.lower, A.wrist, this.chest.localToWorld(wound.clone()), clutch, this.chest.localToWorld(this.clutchPole.clone()));
    }
  }
}
