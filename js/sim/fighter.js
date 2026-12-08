// Authoritative fighter simulation. Pure logic — no rendering, no DOM.
// Both peers run this for both players (rollback netcode); views only render the results.
//
// States
//   locomotion  idle / walk / run / sprint (optionally locked on)
//   roll        directional dodge with i-frames
//   backstep    dodge with no direction held
//   jump        takeoff → air (keeps its starting momentum) → landing
//   attack      committed swing: startup → active (can hit) → recovery
//               (jump attacks start in the air and slam down by the first active tick)
//   guard       guard raised: a PERFECT window right after raising deflects hits,
//               later hits are blocked (chip damage + guard poise damage, blockstun)
//   stagger     hit reaction / deflected recoil / guard break, cannot act
//   finisher    attacker's finishing move on a guard-broken opponent (invulnerable)
//   finished    its victim: knocked down, gets up afterwards (invulnerable)
//   dead
//
// Interruption rules
//   • Attacks are committed: no dodging or re-attacking until the attack's
//     comboFrom / dodgeCancelFrom ticks (late recovery).
//   • A hit staggers the victim and cancels whatever they were doing — unless
//     their current attack's hyper armor absorbs it (damage still applies).
//   • A deflect ignores hyper armor: the attacker always recoils.
//   • I-frames make the defender ignore hits entirely; the same swing may still
//     connect on a later active tick if the i-frames end first.
//   • Staggered fighters cannot act until the stagger ends (inputs are buffered).
//   • Input queue: up to QUEUE_MAX presses are remembered in order. A press made during
//     a committed action (attack, dodge, jump, finisher, blockstun) waits until that action
//     can be cancelled, so a quick light-light-heavy or light-roll string all comes out.
//     Otherwise (locomotion with no stamina, stagger) a press expires after bufferTicks.
//   • Light → heavy inside a combo becomes the weapon's comboHeavy (a faster, uncharged ender).
//   • Counter hit: striking a fighter who is mid-attack deals extra damage (counterMul).
//   • Any action except guarding needs stamina > 0; costs can drive stamina to 0, never below.

import { CONFIG } from '../config.js';
import { approachAngle, len, wrapAngle } from '../core/math.js';
import { WEAPONS, attackTotalTicks } from './weapons.js';

const easeOut = (t) => 1 - (1 - t) * (1 - t);
const smooth = (t) => t * t * (3 - 2 * t);
const clamp01 = (t) => Math.min(Math.max(t, 0), 1);
export const ACTIONS = new Set(['dodge', 'light', 'heavy', 'jump', 'guard']);
export const QUEUE_MAX = 2;
// States that end on their own: queued presses wait for them instead of expiring.
// (Not the finisher: the presses that started it must not spill out as a swing at the downed victim.)
const HOLD_STATES = new Set(['attack', 'roll', 'backstep', 'jump']);

/** Height above the ground at (fractional) jump tick t. */
export function jumpHeight(t) {
  const J = CONFIG.jump;
  const u = (t - J.takeoffTicks) / J.airTicks;
  return u > 0 && u < 1 ? 4 * J.height * u * (1 - u) : 0;
}

/** Height of a fighter above the ground at (fractional) state tick t. Shared by sim and view. */
export function heightAt(f, t) {
  if (f.state === 'jump') return jumpHeight(t);
  if (f.state === 'finisher' && f.weapon.finisher.jump) {
    const j = f.weapon.finisher.jump;
    const u = (t - j.from) / (j.to - j.from);
    return u > 0 && u < 1 ? 4 * j.height * u * (1 - u) : 0;
  }
  if (f.state === 'attack' && f.action.h0 > 0) {
    const u = clamp01(t / f.action.def.startup); // falling, lands on the first active tick
    return f.action.h0 * (1 - u * u);
  }
  return 0;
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
    // Increments on every new action (and every block) so views can restart animations, and so
    // rollback can recognise a re-simulated event as the same one. Never restarts (not even
    // between rounds), so an old round's event can't be mistaken for a new one.
    this.actionId = (this.actionId ?? 0) + 1;
    this.hitstop = 0;    // frozen ticks after an impact

    this.health = CONFIG.fighter.maxHealth;
    this.stamina = CONFIG.stamina.max;
    this.regenDelay = 0;
    this.poise = 0;      // hyper-armor poise left in the current attack

    this.guardPoise = CONFIG.guard.poiseMax;
    this.guardRegenDelay = 0;
    this.guardCooldown = 0;
    this.stance = 0;          // poise damage taken (unblocked hits); at CONFIG.stance.max the stance breaks
    this.stanceRegenDelay = 0; // > 0: the guard was raised recently (mashing → short deflect window)

    this.walking = false;
    this.sprinting = false;
    this.lockTargetId = null;

    this.dodgeHeldTicks = 0;
    this.sprintedThisPress = false;
    this.sprintBlocked = false; // ran out of stamina; must release Space to sprint again
    this.queue = [];            // [{ type: 'dodge'|'light'|'heavy'|'jump'|'guard', ticksLeft }], oldest first
  }

  get speed() {
    return len(this.vx, this.vz);
  }

  get alive() {
    return this.state !== 'dead';
  }

  get invulnerable() {
    if (this.state === 'finisher' || this.state === 'finished') return true;
    if (this.state !== 'roll' && this.state !== 'backstep') return false;
    const d = this.action.def;
    return this.stateTick >= d.iframeStart && this.stateTick < d.iframeEnd;
  }

  get airborne() {
    return heightAt(this, this.stateTick) > 0;
  }

  /** Guard raised and inside its perfect-deflect window. */
  get deflecting() {
    return this.state === 'guard' && this.action.blockstun <= 0 && this.stateTick < this.action.perfectTicks;
  }

  /** Current attack phase: 'startup' | 'active' | 'recovery' | null */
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
    if (this.guardCooldown > 0) this.guardCooldown--;

    const move = cameraRelative(input);
    this.tryBufferedAction(move, world);
    // Holding guard raises it whenever free (no deflect window: that needs a fresh press).
    if (this.state === 'locomotion' && input.guardHeld) this.startGuard(false, world);

    switch (this.state) {
      case 'locomotion': this.tickLocomotion(input, move, dt, world); break;
      case 'roll':
      case 'backstep': this.tickDodge(); break;
      case 'attack': this.tickAttack(input, dt, world); break;
      case 'jump': this.tickJump(dt, world); break;
      case 'guard': this.tickGuard(input, move, dt, world); break;
      case 'stagger': this.tickStagger(); break;
      case 'finisher': this.tickFinisher(world); break;
      case 'finished': this.tickFinished(); break;
    }

    world.collision.resolve(this, CONFIG.player.radius);
    this.tickStamina(dt);
    this.tickGuardPoise(dt);
    this.tickStance(dt);
  }

  // ── Input → buffered actions ──────────────────────────────────────────────
  readActionButtons(input) {
    // Space: tap = dodge (on release), hold = sprint.
    // A release + re-press inside one tick still counts as two presses.
    if (input.dodgePressed && this.dodgeHeldTicks > 0) this.releaseDodge();
    if (input.dodgeHeld) this.dodgeHeldTicks++;
    else if (this.dodgeHeldTicks > 0) this.releaseDodge();

    // Same-tick presses queue in this order: jump before attacks (jump + attack = jump attack),
    // light before heavy (light + heavy = light, then the combo ender).
    if (input.jumpPressed) this.buffer('jump');
    if (input.lightPressed) this.buffer('light');
    if (input.heavyPressed) this.buffer('heavy');
    if (input.guardPressed) this.buffer('guard');
  }

  releaseDodge() {
    if (this.dodgeHeldTicks <= CONFIG.dodge.tapTicks && !this.sprintedThisPress) this.buffer('dodge');
    this.dodgeHeldTicks = 0;
    this.sprintedThisPress = false;
    this.sprintBlocked = false;
  }

  /** Queue a press. When the queue is full the newest press replaces the last one. */
  buffer(type) {
    const entry = { type, ticksLeft: CONFIG.dodge.bufferTicks };
    if (this.queue.length >= QUEUE_MAX) this.queue[this.queue.length - 1] = entry;
    else this.queue.push(entry);
  }

  /** Is the current action one that queued presses should wait for? */
  get holdsQueue() {
    return HOLD_STATES.has(this.state) || (this.state === 'guard' && this.action.blockstun > 0);
  }

  tryBufferedAction(move, world) {
    const b = this.queue[0];
    if (!b) return;
    if (!ACTIONS.has(b.type)) {
      this.queue.shift();
      return;
    }
    if (this.canAct(b.type)) {
      this.queue.shift();
      if (b.type === 'dodge') this.startDodge(move, world);
      else if (b.type === 'jump') this.startJump(move, world);
      else if (b.type === 'guard') this.startGuard(true, world);
      else {
        const victim = this.finisherTarget(world);
        if (victim) this.startFinisher(victim, world);
        else this.startAttack(b.type, move, world);
      }
    } else if (!this.holdsQueue && --b.ticksLeft <= 0) {
      this.queue.shift();
    }
  }

  canAct(type) {
    if (this.stamina <= 0 && type !== 'guard') return false; // souls rule: any stamina > 0 lets you act
    const t = this.stateTick;
    const attack = type === 'light' || type === 'heavy'; // dodge / jump / guard cancel like a roll
    switch (this.state) {
      case 'locomotion': return true;
      case 'roll':
      case 'backstep': return t >= (attack ? this.action.def.attackCancelFromTick : this.action.def.cancelFromTick);
      case 'attack': return t >= (attack ? this.action.def.comboFrom : this.action.def.dodgeCancelFrom);
      case 'jump': {
        const J = CONFIG.jump;
        const landAt = J.takeoffTicks + J.airTicks;
        if (attack && t >= J.takeoffTicks + J.airAttackFrom && t <= landAt - J.airAttackLeft) return true; // jump attack
        return t >= landAt + J.landCancelTicks;
      }
      case 'guard': return type !== 'guard' && this.action.blockstun <= 0;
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
    world.emit({ type: 'dodge', id: this.id, aid: this.actionId });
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
    world.emit({ type: 'jump', id: this.id, aid: this.actionId });
  }

  tickJump(dt, world) {
    const J = CONFIG.jump;
    const t = this.stateTick;
    const landAt = J.takeoffTicks + J.airTicks;
    if (t <= landAt) this.moveBy(this.action.jvx * dt, this.action.jvz * dt);
    else this.vx = this.vz = 0;
    if (this.lockTargetId !== null) this.faceTarget(world, CONFIG.player.lockTurnSpeed * dt);
    if (t === landAt) world.emit({ type: 'land', id: this.id, aid: this.actionId });
    if (t >= landAt + J.landTicks) this.toLocomotion();
  }

  // ── Guard / deflect ───────────────────────────────────────────────────────
  /** @param fresh a new press (opens the deflect window) vs. a held button re-raising the guard */
  startGuard(fresh, world) {
    const G = CONFIG.guard;
    const perfectTicks = !fresh ? 0 : this.guardCooldown > 0 ? G.spamPerfectTicks : G.perfectTicks;
    if (fresh) this.guardCooldown = G.spamTicks;
    this.sprinting = false;
    this.setState('guard', { perfectTicks, blockstun: 0, kbX: 0, kbZ: 0, kb: 0, kbTicks: 0, kbT: 0 });
    world.emit({ type: 'guard', id: this.id, aid: this.actionId });
  }

  tickGuard(input, move, dt, world) {
    const a = this.action;
    if (a.blockstun > 0) {
      // Shoved back by the blocked hit; cannot act.
      a.blockstun--;
      a.kbT++;
      const span = Math.max(1, a.kbTicks);
      const step = (easeOut(clamp01(a.kbT / span)) - easeOut(clamp01((a.kbT - 1) / span))) * a.kb;
      this.moveBy(a.kbX * step, a.kbZ * step);
      if (this.lockTargetId !== null) this.faceTarget(world, CONFIG.player.lockTurnSpeed * dt);
      return;
    }
    // Released: lower the guard (a tap still holds it up long enough to deflect).
    if (!input.guardHeld && this.stateTick >= Math.max(CONFIG.guard.minTicks, a.perfectTicks)) {
      this.toLocomotion();
      return;
    }
    this.steer(move, CONFIG.guard.moveSpeed * this.weapon.mobility.speedMul, dt);
    if (this.lockTargetId !== null) this.faceTarget(world, CONFIG.player.lockTurnSpeed * dt);
    else if (move.active) this.yaw = approachAngle(this.yaw, Math.atan2(move.x, move.z), CONFIG.player.turnSpeed * dt);
    this.x += this.vx * dt;
    this.z += this.vz * dt;
  }

  /** Is `attacker` in front of this fighter's guard? */
  guardCovers(attacker) {
    const toAttacker = Math.atan2(attacker.x - this.x, attacker.z - this.z);
    return Math.abs(wrapAngle(toAttacker - this.yaw)) <= CONFIG.guard.arcDeg * (Math.PI / 180);
  }

  // ── Finisher ──────────────────────────────────────────────────────────────
  /** An opponent whose guard is broken, close and in front: an attack press becomes the finisher. */
  finisherTarget(world) {
    if (this.state === 'jump' || !this.alive) return null;
    const F = this.weapon.finisher;
    for (const o of world.fighters) {
      if (o === this || o.state !== 'stagger' || !o.action.guardBreak) continue;
      const dx = o.x - this.x;
      const dz = o.z - this.z;
      if (len(dx, dz) > F.range) continue;
      const off = Math.abs(wrapAngle(Math.atan2(dx, dz) - this.yaw));
      if (this.lockTargetId === o.id || off <= F.arcDeg * (Math.PI / 180)) return o;
    }
    return null;
  }

  startFinisher(victim, world) {
    const F = this.weapon.finisher;
    const dx = victim.x - this.x;
    const dz = victim.z - this.z;
    const d = len(dx, dz) || 1;
    const dirX = dx / d;
    const dirZ = dz / d;
    this.yaw = Math.atan2(dirX, dirZ);
    this.sprinting = false;
    this.vx = this.vz = 0;
    this.poise = 0;
    this.queue = []; // mashed presses that triggered the finisher are spent
    this.setState('finisher', { victimId: victim.id, dirX, dirZ, travel: Math.max(0, d + F.endOffset) });
    victim.getFinished(this, F, dirX, dirZ);
    world.emit({ type: 'finisherStart', id: this.id, aid: this.actionId, victim: victim.id, weapon: this.weapon.id });
  }

  tickFinisher(world) {
    const F = this.weapon.finisher;
    const a = this.action;
    const t = this.stateTick;
    const span = Math.max(1, F.moveTo - F.moveFrom);
    const p = (u) => smooth(clamp01((u - F.moveFrom) / span));
    const step = (p(t) - p(t - 1)) * a.travel;
    this.moveBy(a.dirX * step, a.dirZ * step);
    if (t === F.impactTick) {
      const v = world.get(a.victimId);
      const open = !world.match || world.match.hitsOpen; // a round already decided stays decided
      if (v && v.state === 'finished' && open) {
        v.health = Math.max(0, v.health - F.damage);
        this.hitstop = v.hitstop = F.hitstopTicks;
        world.emit({
          type: 'finisher', attacker: this.id, aid: this.actionId, defender: v.id, damage: F.damage, weapon: this.weapon.id,
          heavy: true, x: (this.x + v.x) / 2, z: (this.z + v.z) / 2, defX: v.x, defZ: v.z,
        });
        if (v.health <= 0) v.die(this, world);
      }
    }
    if (t >= F.totalTicks) this.toLocomotion();
  }

  /** Locked into `attacker`'s finisher: held in place until the blow lands, then knocked down. */
  getFinished(attacker, F, dirX, dirZ) {
    this.yaw = Math.atan2(-dirX, -dirZ); // face the attacker
    this.sprinting = false;
    this.vx = this.vz = 0;
    this.queue = [];
    this.guardPoise = CONFIG.guard.poiseMax;
    this.stance = 0;
    this.setState('finished', {
      attackerId: attacker.id,
      weapon: attacker.weapon.id,
      impactTick: F.impactTick,
      ticks: F.totalTicks + F.victimExtraTicks,
      kbX: dirX,
      kbZ: dirZ,
      knockback: F.knockback,
    });
  }

  tickFinished() {
    const s = this.action;
    const t = this.stateTick - s.impactTick;
    if (t > 0) {
      const step = (easeOut(clamp01(t / 14)) - easeOut(clamp01((t - 1) / 14))) * s.knockback;
      this.moveBy(s.kbX * step, s.kbZ * step);
    } else {
      this.vx = this.vz = 0;
    }
    if (this.stateTick >= s.ticks) this.toLocomotion();
  }

  // ── Attack ────────────────────────────────────────────────────────────────
  startAttack(kind, move, world) {
    const prev = this.state === 'attack' ? this.action : null;
    let name;
    if (this.state === 'jump') name = kind === 'heavy' ? 'jumpHeavy' : 'jumpLight';
    else if (kind === 'heavy') name = prev && prev.kind === 'light' && this.weapon.attacks.comboHeavy ? 'comboHeavy' : 'heavy';
    else if (this.state === 'roll' || this.state === 'backstep') name = 'rollLight';
    else if (this.sprinting) name = 'sprintLight';
    else if (prev && prev.kind === 'light') name = prev.def.next; // light chains along the combo route
    else name = 'light1';
    const def = this.weapon.attacks[name];

    // Jump attacks keep falling from the current height with the jump's momentum.
    const air = this.state === 'jump' ? { h0: jumpHeight(this.stateTick), jvx: this.action.jvx, jvz: this.action.jvz } : null;

    // Aim: locked → snap toward the target; unlocked → toward held direction.
    if (this.lockTargetId !== null) this.faceTarget(world, Infinity);
    else if (move.active) this.yaw = Math.atan2(move.x, move.z);

    this.spendStamina(def.staminaCost);
    this.sprinting = false;
    this.vx = this.vz = 0;
    this.poise = def.hyperArmor ? def.hyperArmor.poise : 0;
    this.setState('attack', { def, name, kind: kind === 'heavy' ? 'heavy' : 'light', hitIds: new Set(), charge: 0, chargeDone: false, ...air });
    world.emit({ type: 'attackStart', id: this.id, aid: this.actionId, attack: name, weapon: this.weapon.id });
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
    if (t === def.startup) world.emit({ type: 'swing', id: this.id, aid: this.actionId, weapon: this.weapon.id, heavy: a.kind === 'heavy' || !!def.air });

    // Tracking toward a locked target during early startup only.
    if (this.lockTargetId !== null && t < def.trackingTicks) this.faceTarget(world, def.trackingSpeed * dt);

    if (a.h0 !== undefined) {
      // Jump attack: the jump's momentum fades out as the fighter comes down.
      const k = t < def.startup ? 1 - t / def.startup : 0;
      if (k > 0) this.moveBy(a.jvx * k * dt, a.jvz * k * dt);
      else this.vx = this.vz = 0;
      if (t === def.startup) world.emit({ type: 'land', id: this.id, aid: this.actionId });
    } else if (def.lunge) {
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
   * @returns 'hit' | 'block' | 'deflect' | 'guardBreak' | 'poiseBreak' | 'death'
   */
  receiveHit(attacker, hit, world) {
    if (this.state === 'guard' && this.guardCovers(attacker)) return this.receiveGuarded(attacker, hit, world);

    this.health = Math.max(0, this.health - hit.damage);
    if (this.health <= 0) return this.die(attacker, world);

    // Every unblocked hit wears the stance down (even through hyper armor); when it breaks, the
    // victim reels for a long time and is open to a finisher, like a broken guard.
    const S = CONFIG.stance;
    this.stance += hit.stanceDamage;
    this.stanceRegenDelay = S.regenDelayTicks;
    const [kbX, kbZ] = this.awayFrom(attacker);
    if (this.stance >= S.max) {
      this.stance = 0;
      this.poise = 0;
      this.sprinting = false;
      this.vx = this.vz = 0;
      this.setState('stagger', { ticks: S.breakTicks, heavy: true, guardBreak: true, kbX, kbZ, knockback: hit.knockback });
      return 'poiseBreak';
    }

    // Hyper armor absorbs the stagger if it has enough poise left.
    const armored = this.hyperArmorActive && hit.poiseDamage < this.poise;
    if (armored) {
      this.poise -= hit.poiseDamage;
      return 'hit';
    }

    this.sprinting = false;
    this.vx = this.vz = 0;
    this.setState('stagger', {
      ticks: hit.staggerTicks,
      heavy: hit.poiseDamage >= CONFIG.fighter.heavyStaggerPoise,
      kbX,
      kbZ,
      knockback: hit.knockback,
    });
    return 'hit';
  }

  receiveGuarded(attacker, hit, world) {
    const G = CONFIG.guard;
    const a = this.action;
    const [kbX, kbZ] = this.awayFrom(attacker);

    if (this.deflecting) {
      // Perfect deflect: no damage, tiny recovery; the attacker recoils (punishable).
      Object.assign(a, { blockstun: G.deflectRecoverTicks, kbX, kbZ, kb: 0.15, kbTicks: G.deflectRecoverTicks, kbT: 0, deflected: true });
      this.actionId++; // restart the block animation
      attacker.getDeflected(this, world);
      return 'deflect';
    }

    // Blocked: chip damage, guard poise damage, pushed back.
    this.health = Math.max(0, this.health - Math.round(hit.damage * G.chipDamageMul));
    if (this.health <= 0) return this.die(attacker, world);
    this.guardPoise -= hit.guardDamage;
    this.guardRegenDelay = G.poiseRegenDelayTicks;
    if (this.guardPoise <= 0) {
      // Guard break: long stun, guard poise refills for the next exchange.
      this.guardPoise = G.poiseMax;
      this.vx = this.vz = 0;
      this.setState('stagger', { ticks: G.guardBreakTicks, heavy: true, guardBreak: true, kbX, kbZ, knockback: hit.knockback });
      return 'guardBreak';
    }
    const blockstun = Math.max(1, Math.round(hit.staggerTicks * G.blockstunMul));
    Object.assign(a, { blockstun, kbX, kbZ, kb: hit.knockback * G.knockbackMul, kbTicks: Math.min(10, blockstun), kbT: 0, deflected: false });
    this.actionId++; // restart the block-hit animation
    return 'block';
  }

  /** This fighter's attack was perfectly deflected by `defender`. */
  getDeflected(defender, world) {
    const G = CONFIG.guard;
    const big = this.state === 'attack' && (this.action.kind === 'heavy' || !!this.action.def.air);
    const [kbX, kbZ] = this.awayFrom(defender);
    this.sprinting = false;
    this.vx = this.vz = 0;
    this.queue = []; // a deflected attacker's follow-ups are lost
    this.setState('stagger', {
      ticks: G.deflectStunTicks + (big ? G.deflectStunHeavyExtra : 0),
      heavy: true,
      deflected: true,
      kbX,
      kbZ,
      knockback: 0.35,
    });
  }

  die(attacker, world) {
    this.sprinting = false;
    this.lockTargetId = null;
    this.queue = [];
    this.vx = this.vz = 0;
    this.setState('dead', { killerId: attacker.id });
    world.emit({ type: 'death', id: this.id, aid: this.actionId, by: attacker.id });
    return 'death';
  }

  awayFrom(other) {
    const dx = this.x - other.x;
    const dz = this.z - other.z;
    const d = len(dx, dz) || 1;
    return [dx / d, dz / d];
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
    // Coming out of an action with a direction held: hit the ground running (no sticky restart).
    if (this.stateTick === 1 && move.active && this.speed < maxSpeed * P.exitSpeedFrac) {
      this.vx = move.x * maxSpeed * P.exitSpeedFrac;
      this.vz = move.z * maxSpeed * P.exitSpeedFrac;
    }
    this.steer(move, maxSpeed, dt);

    // Facing: locked → face the target (except while sprinting); unlocked → face travel.
    if (this.lockTargetId !== null && !this.sprinting) {
      this.faceTarget(world, P.lockTurnSpeed * dt);
    } else if (move.active) {
      this.yaw = approachAngle(this.yaw, Math.atan2(move.x, move.z), P.turnSpeed * dt);
    }

    this.x += this.vx * dt;
    this.z += this.vz * dt;
  }

  /** Accelerate the velocity toward `move` × maxSpeed. */
  steer(move, maxSpeed, dt) {
    const P = CONFIG.player;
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

  // ── Stamina / guard poise ─────────────────────────────────────────────────
  spendStamina(amount) {
    this.stamina = Math.max(0, this.stamina - amount);
    this.regenDelay = CONFIG.stamina.regenDelayTicks;
  }

  tickStamina(dt) {
    const S = CONFIG.stamina;
    const guarding = this.state === 'guard';
    if (this.sprinting || (this.state !== 'locomotion' && !guarding)) return; // no regen while acting (walking/running regen)
    if (this.regenDelay > 0) {
      this.regenDelay--;
      return;
    }
    this.stamina = Math.min(S.max, this.stamina + S.regenPerSec * dt * (guarding ? CONFIG.guard.staminaRegenMul : 1));
  }

  tickStance(dt) {
    if (this.stance <= 0) return;
    if (this.stanceRegenDelay > 0) {
      this.stanceRegenDelay--;
      return;
    }
    this.stance = Math.max(0, this.stance - CONFIG.stance.regenPerSec * dt);
  }

  tickGuardPoise(dt) {
    const G = CONFIG.guard;
    if (this.guardPoise >= G.poiseMax) return;
    if (this.guardRegenDelay > 0) {
      this.guardRegenDelay--;
      return;
    }
    this.guardPoise = Math.min(G.poiseMax, this.guardPoise + G.poiseRegenPerSec * dt);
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
