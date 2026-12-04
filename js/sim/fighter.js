// Authoritative fighter simulation. Pure logic — no rendering, no DOM.
// The host will run this for both players; clients only render the results.
//
// States
//   locomotion  idle / walk / run / sprint (optionally locked on)
//   roll        directional dodge with i-frames
//   backstep    dodge with no direction held
//   jump        takeoff → air (keeps its starting momentum) → landing
//   attack      committed swing: startup → active (can hit) → recovery
//   stagger     hit reaction, cannot act
//   dead
//
// Interruption rules
//   • Attacks are committed: no dodging or re-attacking until the attack's
//     comboFrom / dodgeCancelFrom ticks (late recovery).
//   • A hit staggers the victim and cancels whatever they were doing — unless
//     their current attack's hyper armor absorbs it (damage still applies).
//   • I-frames make the defender ignore hits entirely; the same swing may still
//     connect on a later active tick if the i-frames end first.
//   • Staggered fighters cannot act until the stagger ends (inputs are buffered).
//   • Any action needs stamina > 0; costs can drive stamina to 0, never below.

import { CONFIG } from '../config.js';
import { approachAngle, len, wrapAngle } from '../core/math.js';
import { WEAPONS, attackTotalTicks } from './weapons.js';

const easeOut = (t) => 1 - (1 - t) * (1 - t);
const clamp01 = (t) => Math.min(Math.max(t, 0), 1);
const ACTIONS = new Set(['dodge', 'light', 'heavy', 'jump']);

/** Height above the ground at (fractional) jump tick t. Shared by sim and view. */
export function jumpHeight(t) {
  const J = CONFIG.jump;
  const u = (t - J.takeoffTicks) / J.airTicks;
  return u > 0 && u < 1 ? 4 * J.height * u * (1 - u) : 0;
}

export class FighterSim {
  constructor({ id, x = 0, z = 0, yaw = 0, weaponId = 'greatsword' }) {
    this.id = id;
    this.spawn = { x, z, yaw };
    this.weapon = WEAPONS[weaponId];
    this.reset();
  }

  /** Swap weapons (only while idle/moving — never mid-action). Returns true on success. */
  setWeapon(weaponId) {
    if (!WEAPONS[weaponId] || this.state !== 'locomotion') return false;
    this.weapon = WEAPONS[weaponId];
    return true;
  }

  /** Full restore to spawn (round start / dev revive). */
  reset() {
    const { x, z, yaw } = this.spawn;
    this.x = this.prevX = this.tickX = x;
    this.z = this.prevZ = this.tickZ = z;
    this.yaw = this.prevYaw = yaw;
    this.vx = this.vz = 0;

    this.state = 'locomotion';
    this.stateTick = 0;
    this.action = null;  // current action data (dodge direction, attack def, …)
    this.actionId = 0;   // increments on every new action so views can restart animations
    this.hitstop = 0;    // frozen ticks after an impact

    this.health = CONFIG.fighter.maxHealth;
    this.stamina = CONFIG.stamina.max;
    this.regenDelay = 0;
    this.poise = 0;      // hyper-armor poise left in the current attack

    this.walking = false;
    this.sprinting = false;
    this.lockTargetId = null;

    this.dodgeHeldTicks = 0;
    this.sprintedThisPress = false;
    this.sprintBlocked = false; // ran out of stamina; must release Space to sprint again
    this.buffered = null;       // { type: 'dodge'|'light'|'heavy', ticksLeft }
  }

  get speed() {
    return len(this.vx, this.vz);
  }

  get alive() {
    return this.state !== 'dead';
  }

  get invulnerable() {
    if (this.state !== 'roll' && this.state !== 'backstep') return false;
    const d = this.action.def;
    return this.stateTick >= d.iframeStart && this.stateTick < d.iframeEnd;
  }

  /** Current attack phase: 'startup' | 'active' | 'recovery' | null */
  get airborne() {
    return this.state === 'jump' && jumpHeight(this.stateTick) > 0;
  }

  get attackPhase() {
    if (this.state !== 'attack') return null;
    const a = this.action.def;
    if (this.stateTick < a.startup) return 'startup';
    if (this.stateTick < a.startup + a.active) return 'active';
    return 'recovery';
  }

  get hyperArmorActive() {
    if (this.state !== 'attack') return false;
    const h = this.action.def.hyperArmor;
    return !!h && this.stateTick >= h.from && this.stateTick < h.to && this.poise > 0;
  }

  /**
   * Advance one fixed tick.
   * @param input InputFrame (see sim/inputFrame.js)
   * @param world World (other fighters, collision, event queue)
   */
  tick(input, dt, world) {
    this.prevX = this.x;
    this.prevZ = this.z;
    this.prevYaw = this.yaw;
    if (this.state === 'dead') {
      this.stateTick++;
      return;
    }

    if (input.walkToggle) this.walking = !this.walking;
    this.updateLockOn(input, world);
    this.readActionButtons(input);

    if (this.hitstop > 0) {
      this.hitstop--;
      return;
    }
    this.stateTick++;

    const move = cameraRelative(input);
    this.tryBufferedAction(move, world);

    switch (this.state) {
      case 'locomotion': this.tickLocomotion(input, move, dt, world); break;
      case 'roll':
      case 'backstep': this.tickDodge(); break;
      case 'attack': this.tickAttack(input, dt, world); break;
      case 'jump': this.tickJump(dt, world); break;
      case 'stagger': this.tickStagger(); break;
    }

    world.collision.resolve(this, CONFIG.player.radius);
    this.tickStamina(dt);
  }

  // ── Input → buffered actions ──────────────────────────────────────────────
  readActionButtons(input) {
    // Space: tap = dodge (on release), hold = sprint.
    // A release + re-press inside one tick still counts as two presses.
    if (input.dodgePressed && this.dodgeHeldTicks > 0) this.releaseDodge();
    if (input.dodgeHeld) this.dodgeHeldTicks++;
    else if (this.dodgeHeldTicks > 0) this.releaseDodge();

    if (input.lightPressed) this.buffer('light');
    if (input.heavyPressed) this.buffer('heavy');
    if (input.jumpPressed) this.buffer('jump');
  }

  releaseDodge() {
    if (this.dodgeHeldTicks <= CONFIG.dodge.tapTicks && !this.sprintedThisPress) this.buffer('dodge');
    this.dodgeHeldTicks = 0;
    this.sprintedThisPress = false;
    this.sprintBlocked = false;
  }

  buffer(type) {
    this.buffered = { type, ticksLeft: CONFIG.dodge.bufferTicks };
  }

  tryBufferedAction(move, world) {
    const b = this.buffered;
    if (!b || !ACTIONS.has(b.type)) return;
    if (this.canAct(b.type)) {
      this.buffered = null;
      if (b.type === 'dodge') this.startDodge(move, world);
      else if (b.type === 'jump') this.startJump(move, world);
      else this.startAttack(b.type, move, world);
    } else if (--b.ticksLeft <= 0) {
      this.buffered = null;
    }
  }

  canAct(type) {
    if (this.stamina <= 0) return false; // souls rule: any stamina > 0 lets you act
    const t = this.stateTick;
    const evasive = type === 'dodge' || type === 'jump'; // a jump cancels like a roll
    switch (this.state) {
      case 'locomotion': return true;
      case 'roll':
      case 'backstep': return t >= (evasive ? this.action.def.cancelFromTick : this.action.def.attackCancelFromTick);
      case 'attack': return t >= (evasive ? this.action.def.dodgeCancelFrom : this.action.def.comboFrom);
      case 'jump': {
        const J = CONFIG.jump;
        return t >= J.takeoffTicks + J.airTicks + J.landCancelTicks;
      }
      default: return false; // stagger, dead
    }
  }

  setState(state, action = null) {
    this.state = state;
    this.stateTick = 0;
    this.action = action;
    this.actionId++;
  }

  // ── Lock-on ───────────────────────────────────────────────────────────────
  updateLockOn(input, world) {
    if (input.lockToggle) {
      this.lockTargetId = this.lockTargetId === null ? world.findLockTarget(this, input.camYaw) : null;
    }
    if (this.lockTargetId !== null) {
      const t = world.get(this.lockTargetId);
      if (!t || !t.alive || len(t.tickX - this.x, t.tickZ - this.z) > CONFIG.lockOn.breakRange) this.lockTargetId = null;
    }
  }

  faceTarget(world, maxStep) {
    const t = world.get(this.lockTargetId);
    if (!t) return;
    this.yaw = approachAngle(this.yaw, Math.atan2(t.tickX - this.x, t.tickZ - this.z), maxStep);
  }

  // ── Dodge ─────────────────────────────────────────────────────────────────
  startDodge(move, world) {
    const isRoll = move.active;
    const def = isRoll ? CONFIG.dodge.roll : CONFIG.dodge.backstep;
    let dirX = -Math.sin(this.yaw);
    let dirZ = -Math.cos(this.yaw);
    if (isRoll) {
      dirX = move.x;
      dirZ = move.z;
      // Unlocked: snap to face the roll. Locked: keep facing the target (directional roll).
      if (this.lockTargetId === null) this.yaw = Math.atan2(dirX, dirZ);
      else this.faceTarget(world, Infinity);
    }
    this.spendStamina(def.staminaCost);
    this.sprinting = false;
    this.vx = this.vz = 0;
    this.setState(isRoll ? 'roll' : 'backstep', {
      def,
      dirX,
      dirZ,
      distance: def.distance * this.weapon.mobility.rollDistanceMul,
      // Direction relative to facing: 0 forward, ±PI back, -PI/2 right, +PI/2 left.
      localAngle: wrapAngle(Math.atan2(dirX, dirZ) - this.yaw),
    });
    world.emit({ type: 'dodge', id: this.id });
  }

  tickDodge() {
    const { def, dirX, dirZ, distance } = this.action;
    const t = this.stateTick;
    const span = Math.max(1, def.moveTicks);
    const step = (easeOut(clamp01(t / span)) - easeOut(clamp01((t - 1) / span))) * distance;
    this.moveBy(dirX * step, dirZ * step);
    if (t >= def.durationTicks) this.toLocomotion();
  }

  // ── Jump ──────────────────────────────────────────────────────────────────
  startJump(move, world) {
    const P = CONFIG.player;
    // Momentum: the speed you were moving at (sprint jumps go further), in the held direction.
    const speed = move.active ? (this.sprinting ? P.sprintSpeed : this.walking ? P.walkSpeed : P.runSpeed) * this.weapon.mobility.speedMul : 0;
    if (move.active && this.lockTargetId === null) this.yaw = Math.atan2(move.x, move.z);
    this.spendStamina(CONFIG.jump.staminaCost);
    this.sprinting = false;
    this.vx = this.vz = 0;
    this.setState('jump', { jvx: move.x * speed, jvz: move.z * speed });
    world.emit({ type: 'jump', id: this.id });
  }

  tickJump(dt, world) {
    const J = CONFIG.jump;
    const t = this.stateTick;
    const landAt = J.takeoffTicks + J.airTicks;
    if (t <= landAt) this.moveBy(this.action.jvx * dt, this.action.jvz * dt);
    else this.vx = this.vz = 0;
    if (this.lockTargetId !== null) this.faceTarget(world, CONFIG.player.lockTurnSpeed * dt);
    if (t === landAt) world.emit({ type: 'land', id: this.id });
    if (t >= landAt + J.landTicks) this.toLocomotion();
  }

  // ── Attack ────────────────────────────────────────────────────────────────
  startAttack(kind, move, world) {
    // Light after a light/heavy chains along the weapon's combo route.
    const prev = this.state === 'attack' ? this.action : null;
    const name = kind === 'heavy' ? 'heavy' : prev && prev.kind === 'light' ? prev.def.next : 'light1';
    const def = this.weapon.attacks[name];

    // Aim: locked → snap toward the target; unlocked → toward held direction.
    if (this.lockTargetId !== null) this.faceTarget(world, Infinity);
    else if (move.active) this.yaw = Math.atan2(move.x, move.z);

    this.spendStamina(def.staminaCost);
    this.sprinting = false;
    this.vx = this.vz = 0;
    this.poise = def.hyperArmor ? def.hyperArmor.poise : 0;
    this.setState('attack', { def, name, kind: kind === 'heavy' ? 'heavy' : 'light', hitIds: new Set(), charge: 0, chargeDone: false });
    world.emit({ type: 'attackStart', id: this.id, attack: name, weapon: this.weapon.id });
  }

  tickAttack(input, dt, world) {
    const a = this.action;
    const def = a.def;

    // Charging: hold heavy to freeze at holdTick, up to maxTicks. While held the fighter
    // stands still (no lunge, no tracking re-run) — only the pose and the charge build.
    if (def.charge && !a.chargeDone && this.stateTick === def.charge.holdTick) {
      if (input.heavyHeld && a.charge < def.charge.maxTicks) {
        a.charge++;
        this.stateTick--; // hold the pose
        this.vx = this.vz = 0;
        return;
      }
      a.chargeDone = true;
    }
    const t = this.stateTick;
    if (t === def.startup) world.emit({ type: 'swing', id: this.id, weapon: this.weapon.id, heavy: a.kind === 'heavy' });

    // Tracking toward a locked target during early startup only.
    if (this.lockTargetId !== null && t < def.trackingTicks) this.faceTarget(world, def.trackingSpeed * dt);

    // Forward lunge.
    if (def.lunge) {
      const { distance, from, to } = def.lunge;
      const span = Math.max(1, to - from);
      const step = (easeOut(clamp01((t - from) / span)) - easeOut(clamp01((t - 1 - from) / span))) * distance;
      this.moveBy(Math.sin(this.yaw) * step, Math.cos(this.yaw) * step);
    } else {
      this.vx = this.vz = 0;
    }

    if (t >= attackTotalTicks(def)) this.toLocomotion();
  }

  /** Damage multiplier from charging (1 = uncharged). */
  chargeRatio() {
    if (this.state !== 'attack') return 0;
    const c = this.action.def.charge;
    return c ? this.action.charge / c.maxTicks : 0;
  }

  // ── Being hit ─────────────────────────────────────────────────────────────
  /**
   * Apply a hit from `attacker`. Called by the world after all fighters ticked,
   * so simultaneous hits trade.
   */
  receiveHit(attacker, hit, world) {
    this.health = Math.max(0, this.health - hit.damage);

    // Hyper armor absorbs the stagger if it has enough poise left.
    const armored = this.hyperArmorActive && hit.poiseDamage < this.poise;
    if (armored) this.poise -= hit.poiseDamage;

    if (this.health <= 0) {
      this.sprinting = false;
      this.lockTargetId = null;
      this.buffered = null;
      this.vx = this.vz = 0;
      this.setState('dead', { killerId: attacker.id });
      world.emit({ type: 'death', id: this.id, by: attacker.id });
      return;
    }
    if (armored) return;

    const dx = this.x - attacker.x;
    const dz = this.z - attacker.z;
    const d = len(dx, dz) || 1;
    this.sprinting = false;
    this.vx = this.vz = 0;
    this.setState('stagger', {
      ticks: hit.staggerTicks,
      heavy: hit.poiseDamage >= CONFIG.fighter.heavyStaggerPoise,
      kbX: dx / d,
      kbZ: dz / d,
      knockback: hit.knockback,
    });
  }

  tickStagger() {
    const s = this.action;
    const t = this.stateTick;
    const span = Math.max(1, Math.min(12, s.ticks));
    const step = (easeOut(clamp01(t / span)) - easeOut(clamp01((t - 1) / span))) * s.knockback;
    this.moveBy(s.kbX * step, s.kbZ * step);
    if (t >= s.ticks) this.toLocomotion();
  }

  // ── Locomotion ────────────────────────────────────────────────────────────
  tickLocomotion(input, move, dt, world) {
    const P = CONFIG.player;

    const wantsSprint = input.dodgeHeld && this.dodgeHeldTicks > CONFIG.dodge.tapTicks && move.active;
    this.sprinting = wantsSprint && !this.sprintBlocked && this.stamina > 0;
    if (this.sprinting) {
      this.sprintedThisPress = true;
      this.spendStamina(CONFIG.stamina.sprintDrainPerSec * dt);
      if (this.stamina <= 0) this.sprintBlocked = true;
    }

    const maxSpeed = (this.sprinting ? P.sprintSpeed : this.walking ? P.walkSpeed : P.runSpeed) * this.weapon.mobility.speedMul;
    const targetVX = move.x * maxSpeed;
    const targetVZ = move.z * maxSpeed;
    const ex = targetVX - this.vx;
    const ez = targetVZ - this.vz;
    const err = len(ex, ez);
    const step = (move.active ? P.accel : P.decel) * dt;
    if (err <= step) {
      this.vx = targetVX;
      this.vz = targetVZ;
    } else {
      this.vx += (ex / err) * step;
      this.vz += (ez / err) * step;
    }

    // Facing: locked → face the target (except while sprinting); unlocked → face travel.
    if (this.lockTargetId !== null && !this.sprinting) {
      this.faceTarget(world, P.lockTurnSpeed * dt);
    } else if (move.active) {
      this.yaw = approachAngle(this.yaw, Math.atan2(move.x, move.z), P.turnSpeed * dt);
    }

    this.x += this.vx * dt;
    this.z += this.vz * dt;
  }

  toLocomotion() {
    this.setState('locomotion');
    this.vx = this.vz = 0;
    this.poise = 0;
  }

  /** Scripted displacement (rolls, lunges, knockback); velocity mirrors it for animation. */
  moveBy(dx, dz) {
    this.x += dx;
    this.z += dz;
    this.vx = dx * CONFIG.sim.tickRate;
    this.vz = dz * CONFIG.sim.tickRate;
  }

  // ── Stamina ───────────────────────────────────────────────────────────────
  spendStamina(amount) {
    this.stamina = Math.max(0, this.stamina - amount);
    this.regenDelay = CONFIG.stamina.regenDelayTicks;
  }

  tickStamina(dt) {
    const S = CONFIG.stamina;
    if (this.sprinting || this.state !== 'locomotion') return; // no regen while acting
    if (this.regenDelay > 0) {
      this.regenDelay--;
      return;
    }
    this.stamina = Math.min(S.max, this.stamina + S.regenPerSec * dt);
  }
}

/** Camera-relative input → world direction. Camera at yaw θ looks along (-sinθ, -cosθ). */
function cameraRelative(input) {
  const mx = input.moveX;
  const my = input.moveY;
  const active = len(mx, my) > 0.01;
  const s = Math.sin(input.camYaw);
  const c = Math.cos(input.camYaw);
  const x = c * mx - s * my;
  const z = -s * mx - c * my;
  const n = len(x, z) || 1;
  return { active, x: active ? x / n : 0, z: active ? z / n : 0 };
}
