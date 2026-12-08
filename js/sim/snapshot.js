// Save / restore the complete simulation state as plain JSON-safe data.
// Used by rollback netcode (rewind and re-simulate) and by the host's periodic
// authoritative state messages. Everything the sim reads must be in here,
// otherwise a restore would silently desync.

import { CONFIG } from '../config.js';
import { WEAPONS, isWeaponId } from './weapons.js';
import { Match } from './match.js';
import { ACTIONS, QUEUE_MAX } from './fighter.js';

const FIGHTER_FIELDS = [
  'x', 'z', 'yaw', 'prevX', 'prevZ', 'prevYaw', 'vx', 'vz',
  'state', 'stateTick', 'actionId', 'hitstop',
  'health', 'stamina', 'regenDelay', 'poise',
  'guardPoise', 'guardRegenDelay', 'guardCooldown', 'stance', 'stanceRegenDelay',
  'walking', 'sprinting', 'lockTargetId',
  'dodgeHeldTicks', 'sprintedThisPress', 'sprintBlocked',
];

function saveAction(a) {
  if (!a) return null;
  const out = {};
  for (const [k, v] of Object.entries(a)) {
    if (k === 'def') continue; // static data: rebuilt from state/name on restore
    out[k] = v instanceof Set ? [...v] : v;
  }
  return out;
}

function loadAction(f, a) {
  if (!a) return null;
  const out = { ...a };
  if (f.state === 'roll' || f.state === 'backstep') out.def = CONFIG.dodge[f.state === 'roll' ? 'roll' : 'backstep'];
  else if (f.state === 'jump') out.def = CONFIG.jump;
  else if (f.state === 'attack') {
    out.def = f.weapon.attacks[a.name];
    out.hitIds = new Set(a.hitIds);
  }
  return out;
}

export function saveFighter(f) {
  const s = { weapon: f.weapon.id, action: saveAction(f.action), queue: f.queue.map((q) => ({ ...q })) };
  for (const k of FIGHTER_FIELDS) s[k] = f[k];
  return s;
}

export function loadFighter(f, s) {
  f.weapon = WEAPONS[s.weapon];
  for (const k of FIGHTER_FIELDS) f[k] = s[k];
  f.action = loadAction(f, s.action);
  f.queue = s.queue.map((q) => ({ ...q }));
}

const STATES = new Set(['locomotion', 'roll', 'backstep', 'attack', 'jump', 'guard', 'stagger', 'finisher', 'finished', 'dead']);
const NUMBER_FIELDS = FIGHTER_FIELDS.filter((k) => !['state', 'walking', 'sprinting', 'sprintedThisPress', 'sprintBlocked', 'lockTargetId'].includes(k));

/** Is this (network-supplied) snapshot safe to load into `world`? */
export function isValidSnapshot(world, snap) {
  if (!snap || !Number.isInteger(snap.tick) || !Array.isArray(snap.fighters) || snap.fighters.length !== world.fighters.length) return false;
  if (world.match ? !Match.isValid(snap.match) : snap.match !== null) return false;
  return snap.fighters.every((f) => {
    if (!f || !isWeaponId(f.weapon) || !STATES.has(f.state)) return false;
    if (!NUMBER_FIELDS.every((k) => Number.isFinite(f[k]))) return false;
    if (f.lockTargetId !== null && !world.fighters.some((o) => o.id === f.lockTargetId)) return false;
    if (!Array.isArray(f.queue) || f.queue.length > QUEUE_MAX) return false;
    if (!f.queue.every((q) => q && ACTIONS.has(q.type) && Number.isInteger(q.ticksLeft) && q.ticksLeft >= 0 && q.ticksLeft <= CONFIG.dodge.bufferTicks)) return false;
    const a = f.action;
    if (f.state === 'locomotion') return a === null;
    if (!a || typeof a !== 'object') return false;
    const finite = (...keys) => keys.every((k) => Number.isFinite(a[k]));
    if (f.state === 'jump') return finite('jvx', 'jvz');
    if (f.state === 'guard') return finite('perfectTicks', 'blockstun', 'kbX', 'kbZ', 'kb', 'kbTicks', 'kbT');
    const fighterId = (id) => world.fighters.some((o) => o.id === id);
    if (f.state === 'finisher') return finite('dirX', 'dirZ', 'travel') && fighterId(a.victimId);
    if (f.state === 'finished') return finite('impactTick', 'ticks', 'kbX', 'kbZ', 'knockback') && fighterId(a.attackerId) && isWeaponId(a.weapon);
    if (f.state === 'attack') {
      return typeof a.name === 'string' && Object.hasOwn(WEAPONS[f.weapon].attacks, a.name) && Array.isArray(a.hitIds) &&
        (a.h0 === undefined || finite('h0', 'jvx', 'jvz'));
    }
    return true;
  });
}

/** Snapshot of the whole world (between ticks, so the event queue is empty). */
export function saveWorld(world) {
  return { tick: world.tickCount, fighters: world.fighters.map(saveFighter), match: world.match ? world.match.save() : null };
}

export function loadWorld(world, snap) {
  world.tickCount = snap.tick;
  world.events.length = 0;
  snap.fighters.forEach((s, i) => loadFighter(world.fighters[i], s));
  if (world.match && snap.match) world.match.load(snap.match);
}
