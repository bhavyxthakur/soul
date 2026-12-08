// Server-side hit detection. Deterministic 2D sector sweep — no animation or
// physics engine involved, so host and clients can never disagree about why a hit happened.
//
// Each active tick the blade sweeps a slice of the attack's arc:
//   angle(f) = lerp(arc[0], arc[1], f), f = progress through the active ticks.
// The defender (a circle of radius r) is hit if it overlaps the ring
// [innerRadius, reach] inside that tick's angular slice (widened by the
// defender's own angular size).

import { CONFIG } from '../config.js';
import { len, wrapAngle } from '../core/math.js';

const DEG = Math.PI / 180;

/** Angular slice [from, to] (radians, attacker-local) swept on the given tick, or null. */
export function sweptSlice(def, stateTick) {
  const k = stateTick - def.startup;
  if (k < 0 || k >= def.active) return null;
  const a0 = def.arc[0] * DEG;
  const a1 = def.arc[1] * DEG;
  const f0 = k / def.active;
  const f1 = (k + 1) / def.active;
  return [a0 + (a1 - a0) * f0, a0 + (a1 - a0) * f1];
}

/** Does `attacker`'s current active tick hit `defender`? */
export function testHit(attacker, defender) {
  const def = attacker.action.def;
  const slice = sweptSlice(def, attacker.stateTick);
  if (!slice) return false;

  const r = CONFIG.player.radius;
  const dx = defender.x - attacker.x;
  const dz = defender.z - attacker.z;
  const d = len(dx, dz);
  if (d - r > def.reach || d + r < def.innerRadius) return false;
  if (d < r) return true; // overlapping bodies: always in the swing

  const local = wrapAngle(Math.atan2(dx, dz) - attacker.yaw);
  const pad = Math.asin(Math.min(1, r / d));
  const lo = Math.min(slice[0], slice[1]) - pad;
  const hi = Math.max(slice[0], slice[1]) + pad;
  return local >= lo && local <= hi;
}

/**
 * Find every hit this tick, then apply them all at once so simultaneous
 * hits trade instead of depending on update order.
 */
export function resolveHits(world) {
  const hits = [];
  for (const atk of world.fighters) {
    if (atk.state !== 'attack' || atk.hitstop > 0 || atk.attackPhase !== 'active') continue;
    for (const def of world.fighters) {
      if (def === atk || !def.alive || atk.action.hitIds.has(def.id)) continue;
      if (def.invulnerable) continue; // rolled through — may still be hit on a later active tick
      // (a jump does NOT dodge: airborne fighters are hittable)
      // Snapshot the attack now: applying an earlier hit may stagger this attacker (trade).
      // Counter hit: the defender was caught mid-attack (decided before any hit this tick lands).
      if (testHit(atk, def)) hits.push({ atk, def, action: atk.action, charge: atk.chargeRatio(), counter: def.state === 'attack', aid: atk.actionId });
    }
  }

  for (const { atk, def, action, charge, counter, aid } of hits) {
    const a = action.def;
    const c = a.charge;
    const counterMul = counter ? atk.weapon.counterMul ?? CONFIG.combat.counterDamageMul : 1;
    const poiseDamage = a.poiseDamage * (c ? 1 + (c.poiseMul - 1) * charge : 1);
    const W = atk.weapon;
    const hit = {
      damage: Math.round(a.damage * (c ? 1 + (c.damageMul - 1) * charge : 1) * counterMul),
      poiseDamage,
      stanceDamage: poiseDamage * (W.stanceMul ?? 1) * (counter ? CONFIG.stance.counterMul : 1),
      guardDamage: poiseDamage * (W.guardPoiseMul ?? 1),
      staggerTicks: a.staggerTicks,
      knockback: a.knockback,
    };
    const hpBefore = def.health;
    action.hitIds.add(def.id);
    // 'hit' | 'death' | 'block' | 'deflect' | 'guardBreak' | 'poiseBreak'
    const outcome = def.receiveHit(atk, hit, world);
    const guarded = outcome === 'block' || outcome === 'deflect' || outcome === 'guardBreak';
    const stop = outcome === 'deflect' ? CONFIG.guard.deflectHitstopTicks
      : outcome === 'block' ? Math.ceil(a.hitstopTicks * 0.6)
        : outcome === 'poiseBreak' ? a.hitstopTicks + CONFIG.stance.breakHitstopExtra : a.hitstopTicks;
    atk.hitstop = Math.max(atk.hitstop, stop);
    def.hitstop = Math.max(def.hitstop, stop);
    world.emit({
      type: guarded || outcome === 'poiseBreak' ? outcome : 'hit',
      attacker: atk.id,
      aid, // the attack's action id (stable across rollback re-simulation)
      defender: def.id,
      damage: hpBefore - def.health,
      weapon: atk.weapon.id,
      attack: action.name,
      heavy: hit.poiseDamage >= CONFIG.fighter.heavyStaggerPoise,
      counter, // (a guarding defender is never mid-attack, so guarded hits are never counters)
      x: (atk.x + def.x) / 2,
      z: (atk.z + def.z) / 2,
      defX: def.x,
      defZ: def.z,
    });
  }
}
