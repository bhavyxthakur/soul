import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { CONFIG } from '../config.js';
import { damp, lerp, lerpAngle, wrapAngle } from '../core/math.js';
import { sweptSlice } from '../sim/combat.js';
import { heightAt } from '../sim/fighter.js';
import { WEAPON_MODELS } from './weaponModels.js';
import { buildKnight, KNIGHT_STYLES } from './knightArmour.js';
import { WEAPONS } from '../sim/weapons.js';
import { WeaponTrail } from './weaponTrail.js';
import { StanceLayer } from './stances.js';
import { legsFor } from './swings.js';
import { ReactionLayer } from './reactions.js';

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

    this.cloth = C.playerCloth[playerIndex % C.playerCloth.length];
    this.plateTint = C.playerPlate[playerIndex % C.playerPlate.length];
    this.materials = [];
    // Only the KayKit skeleton and its animations are used: its chibi meshes are hidden and the
    // knight is an armoured model skinned onto the bones (see knightArmour.js).
    const model = cloneSkinned(gltf.scene);
    model.traverse((o) => {
      if (o.isMesh) o.visible = false;
    });

    // Adult skeleton: the source rig has chibi proportions. Bone offsets (and the hip height,
    // so crouches keep the feet on the ground) are re-applied after every animation update.
    this.proportions = setupSkeleton(model, C.skeleton);
    model.updateMatrixWorld(true);
    this.rest = new Map(); // rest-pose (T-pose) bone matrices in model space: armour is authored there
    model.traverse((o) => {
      if (o.isBone) this.rest.set(o.name, { bone: o, matrix: o.matrixWorld.clone() });
    });

    // Normalise size so gameplay distances (reach, radius) are in real metres: the base of the
    // neck sits at 87 % of the knight's height.
    const neckY = this.rest.get('head').matrix.elements[13];
    const scale = (CONFIG.player.height * 0.87) / neckY;
    this.U = 1 / scale; // model units per metre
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
    // Left arm chain, for closing the off hand on a two-handed grip.
    const bone = (n) => model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(n));
    this.leftArm = { upper: bone('upperarm.l'), lower: bone('lowerarm.l'), wrist: bone('wrist.l'), slot: bone('handslot.l') };
    this.rightArm = { upper: bone('upperarm.r'), lower: bone('lowerarm.r'), wrist: bone('wrist.r') };
    this.offhandWeight = 0;
    // Duellist's stance (one-handed weapons that ask for it): the left hand rests on the small of
    // the back, elbow out. Wrist target and elbow pole ride the hips (authored in the rest pose).
    const hips = bone('hips');
    const toHips = new THREE.Matrix4().copy(this.rest.get('hips').matrix).invert();
    const atRest = (x, y, z) => new THREE.Vector3(x, y, z).multiplyScalar(this.U).applyMatrix4(toHips);
    this.behindBack = { bone: hips, wrist: atRest(0.11, 1.1, -0.19), pole: atRest(0.5, 1.25, -0.12) };
    // How each blade is carried while walking, running, guarding and jumping (see stances.js).
    this.stance = new StanceLayer(this, bone, solveTwoBone);
    this.reaction = new ReactionLayer(this, bone, solveTwoBone); // per-weapon hit reactions
    // Bones posed after the mixer (IK, stances, swings). The mixer only writes a bone when its
    // animated value changes, so each frame starts from the mixer's own last pose of these —
    // otherwise last frame's adjustments would stay in and build on themselves.
    this.posed = ['spine', 'chest', 'head', 'upperarm.l', 'lowerarm.l', 'wrist.l', 'upperarm.r', 'lowerarm.r', 'wrist.r']
      .map(bone).filter(Boolean).map((b) => ({ bone: b, q: b.quaternion.clone() }));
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
    // Each blade has its own knight.
    this.armour?.dispose();
    this.armour = buildKnight(this.rest, this.U, KNIGHT_STYLES[weaponId] ?? KNIGHT_STYLES.greatsword, this.cloth, this.plateTint, this.gltf.userData.suit);
    this.materials = this.armour.materials;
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

  oneShotAction(clipName, twin = false) {
    const key = twin ? `${clipName}#twin` : clipName;
    let a = this.oneShotActions.get(key);
    if (!a) {
      a = this.mixer.clipAction(twin ? this.clip(clipName).clone() : this.clip(clipName));
      a.setLoop(THREE.LoopOnce, 1);
      a.clampWhenFinished = true;
      this.oneShotActions.set(key, a);
    }
    return a;
  }

  /**
   * @param alpha interpolation factor between the sim's previous and current tick
   * @param other the opponent (shapes the hit reactions), if any
   */
  update(dt, sim, alpha, other = null) {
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
    const shown = sim.hitstop > 0 || charging ? 0 : alpha;
    this.updateOneShot(sim, shown);
    this.updateLocomotion(dt, sim);
    this.updateGuardLayer(dt, sim);
    this.stance.update(dt, sim, this.weaponId, sim.stateTick + shown);
    this.reaction.update(dt, sim, other);
    this.runMixer(dt);
    this.finishPose(dt, this.offhandTarget(sim));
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
        // The clip moves the legs and hips; the arms and blade follow the swing (swings.js).
        const d = sim.action.def;
        const anim = legsFor(this.weaponId, sim.action.name, d);
        const [c0, c1] = anim.contact;
        const dur = this.clip(anim.clip).duration;
        // Piecewise warp: startup → [0, c0], active → [c0, c1], recovery → [c1, end].
        let time;
        if (t < d.startup) time = (t / d.startup) * c0;
        else if (t < d.startup + d.active) time = c0 + ((t - d.startup) / d.active) * (c1 - c0);
        else time = c1 + Math.min(1, (t - d.startup - d.active) / d.recovery) * (dur - c1);
        return want(anim.clip, time, null);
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
      let action = this.oneShotAction(want.key);
      // The same clip again (a combo, a second block hit): use its twin so the two cross-fade
      // instead of the pose jumping back to the first frame.
      if (cur && cur.action === action) action = this.oneShotAction(want.key, true);
      action.reset(); // also cancels any fade still running on it
      action.timeScale = 0; // time is set manually below
      action.setEffectiveWeight(1);
      action.play();
      // Different clip: cross-fade (weights always sum to 1). Same clip restarting: just restart.
      if (cur && cur.action !== action) action.crossFadeFrom(cur.action, sim.state === 'attack' ? 0.14 : 0.08, false);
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
    // (One-shots are posed by time with timeScale 0, so "running" is never true: ask the mixer
    // whether each is still active and how much weight its fade has left.)
    if (!this.oneShot) for (const a of this.oneShotActions.values()) if (a.isScheduled() && a.enabled) fading += a.getEffectiveWeight();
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

  /**
   * Off-hand grip weight: two-handed weapons are held in both hands in their stance, guard and
   * two-handed attacks (the source clips hold a long shaft, so the left hand is reached to the grip).
   */
  offhandTarget(sim) {
    // An attack's swing places the off hand itself.
    return this.offhandBase(sim) * (1 - this.stance.attackWeight);
  }

  offhandBase(sim) {
    const ud = this.weapon.userData;
    if (ud.offhandPose === 'behind') {
      // Fencer: hand behind the back while standing, stepping, guarding and attacking; free for
      // running, rolls, jumps, hits and falls.
      if (this.oneShot) return sim.state === 'attack' || sim.state === 'finisher' || sim.state === 'guard' ? 1 : 0;
      if (sim.sprinting) return 0;
      const w = this.locoWeights;
      return Math.min(1, w.idle + w.walk + w.back + w.strafeLeft + w.strafeRight + this.guardWeight);
    }
    if (!ud.offhand) return 0;
    if (this.oneShot) return /^2H_/.test(this.oneShot.key) && sim.state !== 'dead' ? 1 : 0;
    // Two-handed stance (idle and guard) only for weapons whose stance is two-handed.
    if (!/^2H_/.test(WEAPONS[this.weaponId].idleClip)) return 0;
    return Math.min(1, this.locoWeights.idle + this.guardWeight);
  }

  /** After the mixer: off-hand IK, keep the armour above the floor, then cloth. */
  finishPose(dt, offhandTarget) {
    this.offhandWeight += (offhandTarget - this.offhandWeight) * damp(16, dt);
    this.body.position.y = FLIP_PIVOT;
    this.root.updateMatrixWorld(true);
    this.stance.apply();
    const off = this.weapon.userData.offhand;
    if (this.weapon.userData.offhandPose === 'behind' && this.offhandWeight > 0.001) {
      const A = this.leftArm;
      const H = this.behindBack;
      H.bone.localToWorld(_tgt.copy(H.wrist));
      H.bone.localToWorld(_pole.copy(H.pole));
      solveTwoBone(A.upper, A.lower, A.wrist, _tgt, this.offhandWeight, _pole);
    } else if (off && this.offhandWeight > 0.001) {
      const A = this.leftArm;
      const B = this.rightArm;
      // Wrist target that puts the left hand's grip point on the weapon's off-hand point.
      const leftTarget = () => {
        off.getWorldPosition(_grip);
        A.slot.getWorldPosition(_slot);
        return A.wrist.getWorldPosition(_tgt).sub(_slot).add(_grip);
      };
      // Some source poses hold the sword out further than the left arm reaches: bring the right
      // hand in just enough (keeping the blade's angle) so both hands close on the grip.
      A.upper.getWorldPosition(_s);
      const reach = (_s.distanceTo(A.lower.getWorldPosition(_e)) + _e.distanceTo(A.wrist.getWorldPosition(_w))) * 0.97;
      const excess = leftTarget().distanceTo(_s) - reach;
      if (excess > 0) {
        B.wrist.getWorldQuaternion(_qd);
        const shift = _s.sub(_tgt).normalize().multiplyScalar(excess);
        B.wrist.getWorldPosition(_rt).add(shift);
        solveTwoBone(B.upper, B.lower, B.wrist, _rt, this.offhandWeight);
        B.wrist.parent.getWorldQuaternion(_qa);
        B.wrist.quaternion.copy(_qa.invert().multiply(_qd));
        B.wrist.updateMatrixWorld(true);
      }
      for (let i = 0; i < 3; i++) solveTwoBone(A.upper, A.lower, A.wrist, leftTarget(), this.offhandWeight);
    }
    this.stance.finish();
    this.reaction.apply();
    // Rolls, falls and lying down can push armour into the ground: lift the body just enough.
    const low = this.armour.lowest();
    if (low < 0) {
      this.body.position.y = FLIP_PIVOT - low;
      this.root.updateMatrixWorld(true);
    }
    this.armour.update(dt);
  }

  /** Advance the animation: the mixer's pose with the adult proportions, before any post-pass. */
  runMixer(dt) {
    for (const p of this.posed) p.bone.quaternion.copy(p.q);
    // Undo last frame's proportions first (same reason: re-applying on top of an unwritten bone
    // would compound every frame).
    undoSkeleton(this.proportions);
    this.mixer.update(dt);
    applySkeleton(this.proportions);
    for (const p of this.posed) p.q.copy(p.bone.quaternion);
  }

  /** Hold one clip at `time` seconds, outside of gameplay (pose previews and visual tests). */
  previewPose(clipName, time) {
    for (const key of LOCO_KEYS) this.loco[key].setEffectiveWeight(0);
    this.guardAction.setEffectiveWeight(0);
    const a = this.oneShotAction(clipName);
    for (const other of this.oneShotActions.values()) if (other !== a) other.stop();
    a.reset();
    a.timeScale = 0;
    a.setEffectiveWeight(1);
    a.play();
    a.time = Math.min(Math.max(time, 0), a.getClip().duration * 0.999);
    this.oneShot = { action: a, key: clipName, actionId: -1 };
    this.runMixer(0);
    const ud = this.weapon.userData;
    const grip = ud.offhandPose === 'behind'
      ? (/Melee|Idle|Walking|Strafe|Block/.test(clipName) ? 1 : 0)
      : (/^2H_/.test(clipName) && ud.offhand ? 1 : 0);
    this.offhandWeight = grip;
    for (let i = 0; i < 40; i++) this.finishPose(1 / 60, grip); // let the cloth settle
  }

  get position() {
    return this.root.position;
  }

  dispose() {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.mixer.getRoot());
    for (const obj of [this.root, this.trail.mesh, this.debugArc]) obj.removeFromParent();
    // Only what this view owns: the armour (geometry, materials) and the per-clone skeletons.
    this.armour.dispose();
    this.root.traverse((o) => o.isSkinnedMesh && o.skeleton.dispose());
    disposeObject(this.weapon);
    disposeObject(this.trail.mesh);
    disposeObject(this.debugArc);
  }
}

/**
 * Lengthen the chibi rig into an adult skeleton (factors from CONFIG.character.skeleton) and
 * measure, in the rest pose, how much higher the hips must sit for the feet to stay on the
 * ground. The hips' animated height is scaled by that ratio every frame, so crouches, rolls
 * and lying down keep the feet and body at the floor.
 */
function setupSkeleton(model, S) {
  const bone = (n) => model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(n));
  const list = [];
  const add = (name, f) => {
    const b = bone(name);
    if (b) list.push({ bone: b, f: typeof f === 'number' ? new THREE.Vector3(f, f, f) : f });
  };
  for (const side of ['l', 'r']) {
    add(`upperleg.${side}`, new THREE.Vector3(S.hipWidth, 1, 1));
    add(`lowerleg.${side}`, S.thigh);
    add(`foot.${side}`, S.shin);
    // One factor for the whole arm chain (and the shoulders), so two-handed grips stay together.
    for (const n of ['upperarm', 'lowerarm', 'wrist', 'hand', 'handslot']) add(`${n}.${side}`, S.arm);
  }
  add('spine', S.spine);
  add('chest', S.chest);
  add('head', S.neck);
  const hips = bone('hips');
  const foot = bone('foot.l');
  const out = { list, hips, k: 1 };
  model.updateMatrixWorld(true);
  const before = foot.getWorldPosition(new THREE.Vector3()).y;
  applySkeleton(out);
  model.updateMatrixWorld(true);
  const after = foot.getWorldPosition(new THREE.Vector3()).y;
  const lift = (before - after) / hips.parent.getWorldScale(new THREE.Vector3()).y;
  out.k = (hips.position.y + lift) / hips.position.y;
  hips.position.y *= out.k;
  model.updateMatrixWorld(true);
  return out;
}

/** Exact inverse of applySkeleton (run before the mixer writes the next pose). */
function undoSkeleton(p) {
  for (const r of p.list) r.bone.position.divide(r.f);
  p.hips.position.y /= p.k;
}

/** Re-apply the adult skeleton on top of whatever pose the mixer just wrote. */
function applySkeleton(p) {
  for (const r of p.list) r.bone.position.multiply(r.f);
  p.hips.position.y *= p.k;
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

const _grip = new THREE.Vector3();
const _slot = new THREE.Vector3();
const _tgt = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Vector3();
const _w = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qb = new THREE.Quaternion();
const _qc = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _qd = new THREE.Quaternion();
const _rt = new THREE.Vector3();
const _pole = new THREE.Vector3();

/** Rotate a bone by world-space rotation r about its own origin. */
function rotateBoneWorld(bone, r) {
  bone.parent.getWorldQuaternion(_qa);
  _qb.copy(_qa).multiply(bone.quaternion); // current world orientation
  _qb.premultiply(r);
  bone.quaternion.copy(_qa.invert().multiply(_qb));
  bone.updateMatrixWorld(true);
}

/**
 * Analytic two-bone IK (shoulder → elbow → wrist): bend the elbow to the right angle, then
 * swing the upper arm so the wrist lands on `target`; blended with the animated pose by `weight`.
 */
function solveTwoBone(upper, lower, wrist, target, weight, pole = null) {
  const u0 = upper.quaternion.clone();
  const l0 = lower.quaternion.clone();
  upper.getWorldPosition(_s);
  lower.getWorldPosition(_e);
  wrist.getWorldPosition(_w);
  const a = _s.distanceTo(_e);
  const b = _e.distanceTo(_w);
  const d = Math.min(Math.max(_s.distanceTo(target), Math.abs(a - b) * 1.02 + 1e-4), (a + b) * 0.999);
  // 1) Elbow: change the interior angle to the one that spans distance d.
  const es = _s.clone().sub(_e);
  const ew = _w.clone().sub(_e);
  const current = es.angleTo(ew);
  const wanted = Math.acos(Math.min(1, Math.max(-1, (a * a + b * b - d * d) / (2 * a * b))));
  _axis.crossVectors(es, ew);
  if (_axis.lengthSq() < 1e-12) _axis.set(0, 1, 0).cross(es);
  _axis.normalize();
  rotateBoneWorld(lower, _qc.setFromAxisAngle(_axis, wanted - current));
  // 2) Shoulder: aim the shoulder→wrist line at the target.
  wrist.getWorldPosition(_w);
  const from = _w.sub(_s).normalize();
  const to = target.clone().sub(_s).normalize();
  rotateBoneWorld(upper, _qc.setFromUnitVectors(from, to));
  if (pole) {
    // 3) Swing the elbow round the shoulder→wrist line toward the pole (the wrist stays put).
    upper.getWorldPosition(_s);
    lower.getWorldPosition(_e);
    wrist.getWorldPosition(_w);
    const axis = _w.sub(_s).normalize();
    const e = _e.sub(_s);
    e.addScaledVector(axis, -e.dot(axis));
    const pl = _rt.copy(pole).sub(_s);
    pl.addScaledVector(axis, -pl.dot(axis));
    if (e.lengthSq() > 1e-12 && pl.lengthSq() > 1e-12) {
      const ang = e.angleTo(pl) * Math.sign(axis.dot(_axis.crossVectors(e, pl)) || 1);
      rotateBoneWorld(upper, _qc.setFromAxisAngle(axis, ang));
    }
  }
  if (weight < 1) {
    const u1 = upper.quaternion.clone();
    const l1 = lower.quaternion.clone();
    upper.quaternion.slerpQuaternions(u0, u1, weight);
    lower.quaternion.slerpQuaternions(l0, l1, weight);
    upper.updateMatrixWorld(true);
  }
}
