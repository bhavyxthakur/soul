import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { CONFIG } from '../config.js';
import { damp, lerp, lerpAngle, wrapAngle } from '../core/math.js';
import { sweptSlice } from '../sim/combat.js';
import { heightAt } from '../sim/fighter.js';
import { WEAPON_MODELS } from './weaponModels.js';
import { WEAPONS } from '../sim/weapons.js';
import { WeaponTrail } from './weaponTrail.js';

// Visual representation of a FighterSim. Reads sim state, never writes it.
// One-shot animations (dodges, attacks, hit reactions, death) are driven by the
// sim's tick counter — the clip time is computed from frame data every frame,
// so what you see always matches what the server simulates.

const LOCO_KEYS = ['idle', 'walk', 'run', 'back', 'strafeLeft', 'strafeRight'];
const prepared = new WeakSet();
const _base = new THREE.Vector3();
const _tip = new THREE.Vector3();
const _target = { idle: 0, walk: 0, run: 0, back: 0, strafeLeft: 0, strafeRight: 0 };
const _want = { key: null, time: null, progress: null };
const warnedClips = new Set();
// Bones driven by the guard layer (glTF loader strips dots: 'upperarm.l' → 'upperarml').
const UPPER_BODY = /^(spine|chest|upperarm|lowerarm|wrist|hand|head|elbowIK|handIK)/;
const GUARD_LAYER_WEIGHT = 12;
const FLIP_PIVOT = 0.95; // m: front flips rotate the body around its middle, not its feet
const smoothstep = (t) => t * t * (3 - 2 * t); // vs locomotion's 1 → upper body ≈ 92 % guard pose

/** Free every geometry/material under obj that this view created (weapon, trail, debug arc). */
function disposeObject(obj) {
  obj.traverse((o) => {
    o.geometry?.dispose();
    if (o.material) for (const m of [].concat(o.material)) m.dispose();
  });
}

/**
 * Strip horizontal root motion from clips (the sim moves the character, not the animation).
 * Runs once per loaded glTF.
 */
export function prepareClips(gltf) {
  if (prepared.has(gltf)) return;
  prepared.add(gltf);
  for (const clip of gltf.animations) {
    const stripHips = /Dodge|Melee|Hit|Death|Lie|Block/.test(clip.name);
    for (const track of clip.tracks) {
      const [node, prop] = track.name.split('.');
      if (prop !== 'position') continue;
      if (node === 'root' || (stripHips && node === 'hips')) {
        const v = track.values;
        const x0 = v[0];
        const z0 = v[2];
        for (let i = 0; i < v.length; i += 3) {
          v[i] = x0;
          v[i + 2] = z0;
        }
      }
    }
  }
}

export class FighterView {
  constructor(scene, gltf, playerIndex, weaponId) {
    const C = CONFIG.character;
    prepareClips(gltf);
    this.gltf = gltf;
    this.clips = new Map(); // name → AnimationClip (cached lookups)
    this.root = new THREE.Group();

    const tint = C.tints[playerIndex % C.tints.length];
    this.materials = [];
    const model = cloneSkinned(gltf.scene);
    model.traverse((o) => {
      if (!o.isMesh) return;
      if (C.hiddenMeshes.test(o.name)) {
        o.visible = false;
        return;
      }
      o.castShadow = true;
      o.receiveShadow = true;
      o.material = o.material.clone();
      const cape = /Cape/i.test(o.name);
      const face = /Knight_Head/i.test(o.name); // the face under the visor: a shadowed void
      o.material.color.setHex(cape ? tint.cape : face ? C.faceColor : tint.body);
      o.material.metalness = cape || face ? 0 : C.metalness;
      o.material.roughness = cape ? 0.85 : face ? 1 : C.roughness;
      this.materials.push(o.material);
    });

    // Adult proportions: the source model is a chibi (huge head, short limbs). Bone lengths and
    // the head scale are re-applied after every animation update (see applyProportions).
    this.proportions = setupProportions(model, C.proportions);

    // Normalise height so gameplay distances (reach, radius) are in real metres.
    const box = visibleBounds(model);
    const scale = CONFIG.player.height / (box.max.y - box.min.y);
    model.scale.setScalar(scale);
    // body: pivot at hip height so a flip turns the knight around its middle.
    this.body = new THREE.Group();
    this.body.position.y = FLIP_PIVOT;
    model.position.y = -FLIP_PIVOT;
    this.body.add(model);
    this.root.add(this.body);

    // Weapon in the right hand (built in metres → undo the model's scale).
    // glTF loader strips '.' from node names: 'handslot.r' → 'handslotr'.
    this.hand = model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(C.weaponBone));
    if (!this.hand) throw new Error(`Weapon bone "${C.weaponBone}" not found`);
    this.modelScale = scale;
    this.trail = new WeaponTrail(scene);
    this.weaponId = null;

    this.mixer = new THREE.AnimationMixer(model);

    // Locomotion layer: every clip plays continuously; weights blend them.
    this.loco = {};
    this.locoWeights = {};
    for (const key of LOCO_KEYS) {
      const a = this.mixer.clipAction(this.clip(C.clips[key]));
      a.play();
      a.setEffectiveWeight(key === 'idle' ? 1 : 0);
      this.loco[key] = a;
      this.locoWeights[key] = key === 'idle' ? 1 : 0;
    }

    this.setWeapon(weaponId);

    // Guard layer: the upper-body part of the guard pose, layered over locomotion so the legs keep walking.
    const guardSrc = this.clip(C.clips.guard);
    const guardClip = new THREE.AnimationClip(`${guardSrc.name}_upper`, guardSrc.duration, guardSrc.tracks.filter((t) => UPPER_BODY.test(t.name.split('.')[0])));
    this.guardAction = this.mixer.clipAction(guardClip);
    this.guardAction.play();
    this.guardAction.setEffectiveWeight(0);
    this.guardWeight = 0;

    this.oneShot = null;       // { action, key, actionId }
    this.oneShotActions = new Map();
    this.debugHighlight = false;
    this.flash = 0;
    this.flashColor = 0xff2a10;
    this.correction = { x: 0, z: 0, yaw: 0 }; // rollback correction still being blended out
    this.height = 0; // shown height above the ground (jumps)

    // F3 debug: hit sector on the ground during active frames.
    this.debugArc = new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ color: 0xff3020, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }),
    );
    this.debugArc.visible = false;
    scene.add(this.debugArc);
    scene.add(this.root); // last: a constructor error above leaves nothing orphaned in the scene
  }

  /** Swap the held weapon mesh, trail colour and idle stance. */
  setWeapon(weaponId) {
    if (weaponId === this.weaponId) return;
    this.weaponId = weaponId;
    if (this.weapon) {
      this.hand.remove(this.weapon);
      disposeObject(this.weapon);
    }
    this.weapon = WEAPON_MODELS[weaponId]();
    this.weapon.scale.setScalar(1 / this.modelScale);
    this.hand.add(this.weapon);
    this.trail.setColor(WEAPONS[weaponId].trailColor);

    const idle = this.mixer.clipAction(this.clip(WEAPONS[weaponId].idleClip));
    if (this.loco.idle && this.loco.idle !== idle) {
      this.loco.idle.stop();
      idle.play();
      idle.setEffectiveWeight(this.locoWeights.idle);
    }
    this.loco.idle = idle;
  }

  /** Clip by name; a missing clip warns once and becomes an empty clip instead of crashing the game. */
  clip(name) {
    let c = this.clips.get(name);
    if (!c) {
      c = THREE.AnimationClip.findByName(this.gltf.animations, name);
      if (!c) {
        if (!warnedClips.has(name)) console.warn(`Missing animation clip "${name}"`);
        warnedClips.add(name);
        c = new THREE.AnimationClip(name, 1, []);
      }
      this.clips.set(name, c);
    }
    return c;
  }

  oneShotAction(clipName) {
    let a = this.oneShotActions.get(clipName);
    if (!a) {
      a = this.mixer.clipAction(this.clip(clipName));
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      this.oneShotActions.set(clipName, a);
    }
    return a;
  }

  /** @param alpha interpolation factor between the sim's previous and current tick */
  update(dt, sim, alpha) {
    this.setWeapon(sim.weapon.id);
    // Frozen during hitstop: no interpolation drift.
    const a = sim.hitstop > 0 ? 1 : alpha;
    const c = this.correction;
    const k = Math.exp(-CONFIG.net.correctionSmoothing * dt);
    c.x *= k;
    c.z *= k;
    c.yaw *= k;
    // Height: exact while jumping / jump-attacking; if cut short (hit in the air) drop to the ground quickly.
    const h = heightAt(sim, sim.stateTick + a);
    this.height = h > 0 || h >= this.height ? h : Math.max(0, this.height - CONFIG.character.fallSpeed * dt);
    this.root.position.set(lerp(sim.prevX, sim.x, a) + c.x, this.height, lerp(sim.prevZ, sim.z, a) + c.z);
    this.root.rotation.y = lerpAngle(sim.prevYaw, sim.yaw, a) + c.yaw;
    this.body.rotation.x = flipAngle(sim, sim.stateTick + a);
    this.body.rotation.y = spinAngle(sim, sim.stateTick + a);

    // Frozen pose during hitstop and while a heavy is held at its charge pose (stateTick is pinned).
    const charging = sim.state === 'attack' && sim.action.charge > 0 && !sim.action.chargeDone;
    this.updateOneShot(sim, sim.hitstop > 0 || charging ? 0 : alpha);
    this.updateLocomotion(dt, sim);
    this.updateGuardLayer(dt, sim);
    // Undo last frame's proportions first: bones the clips don't animate keep their values,
    // so re-applying on top of them would compound every frame.
    undoProportions(this.proportions);
    this.mixer.update(dt);
    applyProportions(this.proportions);

    this.root.updateMatrixWorld(true);
    this.weapon.userData.base.getWorldPosition(_base);
    this.weapon.userData.tip.getWorldPosition(_tip);
    this.trail.update(dt, sim.attackPhase === 'active' || finisherSwinging(sim), _base, _tip);

    this.flash = Math.max(0, this.flash - dt);
    this.updateEmissive(sim);
    this.updateDebugArc(sim);
  }

  /**
   * Rollback moved the fighter by (-dx, -dz, -dyaw): keep showing the old spot and
   * blend to the corrected one instead of teleporting. Large jumps just snap.
   */
  addCorrection(dx, dz, dyaw) {
    const c = this.correction;
    c.x += dx;
    c.z += dz;
    c.yaw = wrapAngle(c.yaw + dyaw);
    if (Math.hypot(c.x, c.z) > 2) c.x = c.z = 0;
    if (Math.abs(c.yaw) > 1.2) c.yaw = 0;
  }

  /** Which one-shot clip should be playing, and at what time. */
  desiredOneShot(sim, alpha) {
    const C = CONFIG.character;
    const t = sim.stateTick + alpha;
    const want = (key, time, progress) => {
      _want.key = key;
      _want.time = time;
      _want.progress = progress;
      return _want;
    };
    switch (sim.state) {
      case 'roll':
      case 'backstep': {
        const key = sim.state === 'backstep' ? C.clips.dodgeBackward : C.clips[dodgeClipFor(sim.action.localAngle)];
        return want(key, null, t / sim.action.def.animTicks);
      }
      case 'attack': {
        const d = sim.action.def;
        const [c0, c1] = d.anim.contact;
        const dur = this.clip(d.anim.clip).duration;
        // Piecewise warp: startup → [0, c0], active → [c0, c1], recovery → [c1, end].
        let time;
        if (t < d.startup) time = (t / d.startup) * c0;
        else if (t < d.startup + d.active) time = c0 + ((t - d.startup) / d.active) * (c1 - c0);
        else time = c1 + Math.min(1, (t - d.startup - d.active) / d.recovery) * (dur - c1);
        return want(d.anim.clip, time, null);
      }
      case 'jump': {
        // Piecewise warp onto the clip's own crouch / air / landing points.
        const J = CONFIG.jump;
        const K = C.jumpClipTimes;
        const air = t - J.takeoffTicks;
        let time;
        if (air < 0) time = (t / J.takeoffTicks) * K.takeoff;
        else if (air < J.airTicks) time = K.takeoff + (air / J.airTicks) * (K.land - K.takeoff);
        else time = K.land + Math.min(1, (air - J.airTicks) / J.landTicks) * (K.end - K.land);
        return want(C.clips.jump, time, null);
      }
      case 'guard': {
        const g = sim.action;
        if (g.blockstun <= 0) return null; // the guard layer handles the raised guard
        // Deflect: a quick parry motion. Block: recoil.
        return want(g.deflected ? C.clips.deflect : C.clips.blockHit, null, g.kbT / (g.kbT + g.blockstun));
      }
      case 'finisher': {
        const F = sim.weapon.finisher;
        const [c0, c1] = F.anim.contact;
        const dur = this.clip(F.anim.clip).duration;
        const hit = F.impactTick;
        let time;
        if (t < hit) time = (t / hit) * c0;
        else if (t < hit + 6) time = c0 + ((t - hit) / 6) * (c1 - c0);
        else time = c1 + Math.min(1, (t - hit - 6) / (F.totalTicks - hit - 6)) * (dur - c1);
        return want(F.anim.clip, time, null);
      }
      case 'finished': {
        // Reeling until the blow lands → thrown down → lies a moment → gets up.
        const s = sim.action;
        const k = t - s.impactTick;
        if (k < 0) return want(C.clips.hitHeavy, null, 0.35);
        if (k < C.knockdown.fallTicks) return want(C.clips.knockdown, null, k / C.knockdown.fallTicks);
        const up = s.ticks - s.impactTick - C.knockdown.fallTicks - C.knockdown.lieTicks;
        const u = Math.max(0, k - C.knockdown.fallTicks - C.knockdown.lieTicks) / Math.max(1, up);
        return want(C.clips.getUp, null, C.knockdown.getUpFrom + Math.min(1, u) * (1 - C.knockdown.getUpFrom));
      }
      case 'stagger':
        return want(sim.action.heavy ? C.clips.hitHeavy : C.clips.hitLight, null, t / sim.action.ticks);
      case 'dead':
        return want(C.clips.death, t / CONFIG.sim.tickRate, null);
      default:
        return null;
    }
  }

  updateOneShot(sim, alpha) {
    const want = this.desiredOneShot(sim, alpha);
    const cur = this.oneShot;

    if (!want) {
      if (cur) {
        cur.action.fadeOut(0.15);
        this.oneShot = null;
      }
      return;
    }

    if (!cur || cur.actionId !== sim.actionId || cur.key !== want.key) {
      const action = this.oneShotAction(want.key);
      action.reset(); // also cancels any fade still running on it
      action.timeScale = 0; // time is set manually below
      action.setEffectiveWeight(1);
      action.play();
      // Different clip: cross-fade (weights always sum to 1). Same clip restarting: just restart.
      if (cur && cur.action !== action) action.crossFadeFrom(cur.action, 0.08, false);
      this.oneShot = { action, key: want.key, actionId: sim.actionId };
    }

    const action = this.oneShot.action;
    const dur = action.getClip().duration;
    const time = want.time ?? want.progress * dur;
    action.time = Math.min(Math.max(time, 0), dur * 0.999);
  }

  updateLocomotion(dt, sim) {
    const C = CONFIG.character;
    const P = CONFIG.player;
    const target = _target;
    for (const key of LOCO_KEYS) target[key] = 0;

    if (!this.oneShot) {
      // Velocity in the character's local frame.
      const s = Math.sin(sim.yaw);
      const c = Math.cos(sim.yaw);
      const fwd = sim.vx * s + sim.vz * c;
      const right = -sim.vx * c + sim.vz * s;
      const speed = Math.hypot(fwd, right);
      const moving = Math.min(1, speed / P.walkSpeed);
      target.idle = 1 - moving;

      if (speed > 0.05) {
        const wf = Math.max(0, fwd) / speed;
        const wb = Math.max(0, -fwd) / speed;
        const wr = Math.max(0, right) / speed;
        const wl = Math.max(0, -right) / speed;
        const sum = wf + wb + wr + wl;
        const runT = Math.min(1, Math.max(0, (speed - P.walkSpeed) / (P.runSpeed - P.walkSpeed)));
        target.walk = (wf / sum) * moving * (1 - runT);
        target.run = (wf / sum) * moving * runT;
        target.back = (wb / sum) * moving;
        target.strafeRight = (wr / sum) * moving;
        target.strafeLeft = (wl / sum) * moving;
      }

      this.loco.walk.timeScale = Math.max(0.6, speed / C.walkAnimSpeed);
      this.loco.run.timeScale = Math.max(0.7, speed / C.runAnimSpeed);
      this.loco.back.timeScale = Math.max(0.6, speed / C.backAnimSpeed);
      this.loco.strafeLeft.timeScale = Math.max(0.6, speed / C.strafeAnimSpeed);
      this.loco.strafeRight.timeScale = Math.max(0.6, speed / C.strafeAnimSpeed);
    }

    const k = damp(this.oneShot ? C.actionBlendSharpness : C.blendSharpness, dt);
    let locoSum = 0;
    for (const key of LOCO_KEYS) {
      this.locoWeights[key] += (target[key] - this.locoWeights[key]) * k;
      locoSum += this.locoWeights[key];
    }
    // While a finished one-shot fades out, top locomotion up so the total weight never
    // drops below 1 (anything less blends in the bind pose: arms flick up).
    let fading = 0;
    if (!this.oneShot) for (const a of this.oneShotActions.values()) if (a.isRunning()) fading += a.getEffectiveWeight();
    const scale = !this.oneShot && locoSum > 1e-3 && locoSum + fading < 1 ? (1 - fading) / locoSum : 1;
    for (const key of LOCO_KEYS) this.loco[key].setEffectiveWeight(this.locoWeights[key] * scale);
  }

  /** Upper-body guard pose while the guard is up (not during block recoil). */
  updateGuardLayer(dt, sim) {
    const up = sim.state === 'guard' && sim.action.blockstun <= 0 ? 1 : 0;
    this.guardWeight += (up - this.guardWeight) * damp(CONFIG.character.guardBlendSharpness, dt);
    this.guardAction.setEffectiveWeight(this.guardWeight < 0.01 ? 0 : this.guardWeight * GUARD_LAYER_WEIGHT);
  }

  /** Brief flash: red when hit, white on a deflect.
   *  F3 debug: blue during i-frames, gold during hyper armor, cyan during the perfect-deflect window. */
  onHit(color = 0xff2a10) {
    this.flash = 0.12;
    this.flashColor = color;
  }

  updateEmissive(sim) {
    let color = 0x000000;
    let intensity = 0;
    if (this.flash > 0) {
      color = this.flashColor;
      intensity = (this.flash / 0.12) * 1.2;
    } else if (sim.state === 'finisher') {
      // Aura: a golden glow that swells into the impact.
      const F = sim.weapon.finisher;
      const k = 1 - Math.min(1, Math.abs(sim.stateTick - F.impactTick) / 24);
      color = 0xffa030;
      intensity = 0.06 + 0.22 * k;
    } else if (this.debugHighlight && sim.invulnerable) {
      color = 0x2244ff;
      intensity = 0.9;
    } else if (this.debugHighlight && sim.hyperArmorActive) {
      color = 0xffaa00;
      intensity = 0.6;
    } else if (this.debugHighlight && sim.deflecting) {
      color = 0x40ffff;
      intensity = 0.8;
    }
    for (const m of this.materials) {
      m.emissive.setHex(color);
      m.emissiveIntensity = intensity;
    }
  }

  updateDebugArc(sim) {
    const slice = this.debugHighlight && sim.state === 'attack' ? sweptSlice(sim.action.def, sim.stateTick) : null;
    this.debugArc.visible = !!slice;
    if (!slice) return;
    const d = sim.action.def;
    // Ring angle φ for attacker-local angle θ: φ = yaw + θ - π/2 (after laying the ring flat).
    const lo = Math.min(slice[0], slice[1]);
    const hi = Math.max(slice[0], slice[1]);
    this.debugArc.geometry.dispose();
    this.debugArc.geometry = new THREE.RingGeometry(d.innerRadius, d.reach, 8, 1, sim.yaw + lo - Math.PI / 2, Math.max(0.02, hi - lo));
    this.debugArc.rotation.x = -Math.PI / 2;
    this.debugArc.position.set(sim.x, 0.03, sim.z);
  }

  get position() {
    return this.root.position;
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    for (const obj of [this.root, this.trail.mesh, this.debugArc]) obj.removeFromParent();
    // Only what this view owns: the knight's geometry is shared with the loaded glTF (kept for the
    // next match), its materials were cloned per view, skeletons/bone textures are per clone.
    for (const m of this.materials) m.dispose();
    this.root.traverse((o) => o.isSkinnedMesh && o.skeleton.dispose());
    disposeObject(this.weapon);
    disposeObject(this.trail.mesh);
    disposeObject(this.debugArc);
  }
}

/**
 * Find the bones to reshape and measure, in the bind pose, how far the longer legs push the
 * feet below the ground (the hips are lifted by that much every frame).
 */
function setupProportions(model, P) {
  const bone = (n) => model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(n));
  const lengthen = [];
  for (const side of ['l', 'r']) {
    lengthen.push([bone(`lowerleg.${side}`), P.legs], [bone(`foot.${side}`), P.legs]);
    lengthen.push([bone(`lowerarm.${side}`), P.arms], [bone(`wrist.${side}`), P.arms]);
  }
  lengthen.push([bone('chest'), P.torso], [bone('head'), P.neck]);
  const rest = lengthen.filter(([b]) => b).map(([b, k]) => ({ bone: b, k }));
  const hips = bone('hips');
  const head = bone('head');
  const foot = bone('foot.l');
  model.updateMatrixWorld(true);
  const before = foot.getWorldPosition(new THREE.Vector3()).y;
  const out = { rest, head, headScale: P.head, hips, lift: 0 };
  applyProportions(out);
  model.updateMatrixWorld(true);
  const after = foot.getWorldPosition(new THREE.Vector3()).y;
  const parentScale = hips.parent.getWorldScale(new THREE.Vector3()).y;
  out.lift = (before - after) / parentScale;
  hips.position.y += out.lift;
  model.updateMatrixWorld(true);
  return out;
}

/** Exact inverse of applyProportions (run before the mixer writes the next pose). */
function undoProportions(p) {
  for (const r of p.rest) r.bone.position.divideScalar(r.k);
  p.head?.scale.divideScalar(p.headScale);
  if (p.hips) p.hips.position.y -= p.lift;
}

/** Re-apply the adult proportions on top of whatever pose the mixer just wrote. */
function applyProportions(p) {
  for (const r of p.rest) r.bone.position.multiplyScalar(r.k);
  p.head?.scale.multiplyScalar(p.headScale);
  if (p.hips) p.hips.position.y += p.lift;
}

/** Bounds of the visible, skinned meshes in their current pose (hidden props excluded). */
function visibleBounds(model) {
  model.updateMatrixWorld(true);
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  model.traverse((o) => {
    if (!o.isSkinnedMesh || !o.visible) return;
    const pos = o.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += 3) box.expandByPoint(o.localToWorld(o.getVertexPosition(i, v)));
  });
  return box;
}

/** Front-flip rotation (radians) during a finisher that has one. */
function flipAngle(sim, t) {
  if (sim.state !== 'finisher' || !sim.weapon.finisher.flip) return 0;
  const { from, to } = sim.weapon.finisher.flip;
  return smoothstep(Math.min(1, Math.max(0, (t - from) / (to - from)))) * Math.PI * 2;
}

/** Pirouette rotation (radians, around the vertical axis) during a finisher that has one. */
function spinAngle(sim, t) {
  if (sim.state !== 'finisher' || !sim.weapon.finisher.spin) return 0;
  const { from, to } = sim.weapon.finisher.spin;
  return smoothstep(Math.min(1, Math.max(0, (t - from) / (to - from)))) * Math.PI * 2;
}

/** Blade trail around a finisher's impact. */
function finisherSwinging(sim) {
  if (sim.state !== 'finisher') return false;
  const k = sim.stateTick - sim.weapon.finisher.impactTick;
  return k > -10 && k < 5;
}

/** Pick a directional dodge clip from the roll direction relative to facing. */
function dodgeClipFor(localAngle) {
  const a = Math.abs(localAngle);
  if (a <= Math.PI / 4) return 'dodgeForward';
  if (a >= (3 * Math.PI) / 4) return 'dodgeBackward';
  return localAngle > 0 ? 'dodgeLeft' : 'dodgeRight';
}
