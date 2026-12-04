// Container for everything the simulation steps each tick.
// In multiplayer the host owns the only authoritative World.

import { CONFIG } from '../config.js';
import { len, wrapAngle } from '../core/math.js';
import { neutralInput } from './inputFrame.js';
import { ArenaCollision } from './collision.js';
import { resolveHits } from './combat.js';
import { Match } from './match.js';

const FINISHER_STATES = new Set(['finisher', 'finished']);

export class World {
  /**
   * @param layout   arena layout
   * @param options  { bestOf } → round rules (online duels); omitted = free play (training)
   */
  constructor(layout, { bestOf = null } = {}) {
    this.layout = layout;
    this.match = bestOf ? new Match(bestOf) : null;
    this.collision = new ArenaCollision(layout);
    this.fighters = [];
    this.tickCount = 0;
    this.events = []; // gameplay events (hits, deaths, …) for VFX / audio / network
  }

  emit(event) {
    event.tick = this.tickCount;
    this.events.push(event);
  }

  /** Hand all pending events to the caller and clear the queue. */
  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  add(fighter) {
    this.fighters.push(fighter);
    return fighter;
  }

  /** Begin round 1 (after all fighters were added). */
  start() {
    this.match?.startRound(this);
  }

  get(id) {
    return this.fighters.find((f) => f.id === id) ?? null;
  }

  /** @param inputs map of fighter id → InputFrame */
  tick(inputs, dt) {
    this.tickCount++;
    // Everyone aims/tracks at where others stood at the start of the tick, so update order
    // never gives one fighter fresher information than the other.
    for (const f of this.fighters) {
      f.tickX = f.x;
      f.tickZ = f.z;
    }
    // Between rounds nobody acts (the camera still turns: keep camYaw).
    const open = !this.match || this.match.inputsOpen;
    for (const f of this.fighters) {
      const input = inputs[f.id] ?? neutralInput();
      f.tick(open ? input : neutralInput(input.camYaw), dt, this);
    }
    for (let pass = 0; pass < 3; pass++) this.separateFighters();
    if (!this.match || this.match.hitsOpen) resolveHits(this);
    this.match?.tick(this);
  }

  /** Pick the opponent closest to the camera's forward direction, within range. */
  findLockTarget(self, camYaw) {
    const L = CONFIG.lockOn;
    const camForward = Math.atan2(-Math.sin(camYaw), -Math.cos(camYaw));
    let best = null;
    let bestAngle = Infinity;
    for (const f of this.fighters) {
      if (f === self || !f.alive) continue;
      const dx = f.tickX - self.x;
      const dz = f.tickZ - self.z;
      if (len(dx, dz) > L.range) continue;
      const angle = Math.abs(wrapAngle(Math.atan2(dx, dz) - camForward));
      if (angle < L.maxAngle && angle < bestAngle) {
        best = f;
        bestAngle = angle;
      }
    }
    return best ? best.id : null;
  }

  /**
   * Fighters are solid to each other: push overlapping pairs apart equally.
   * Run a few passes: when one is pinned against a wall, the wall undoes its half.
   */
  separateFighters() {
    const LOCKED = FINISHER_STATES;
    const r = CONFIG.player.radius * 2;
    for (let i = 0; i < this.fighters.length; i++) {
      for (let j = i + 1; j < this.fighters.length; j++) {
        const a = this.fighters[i];
        const b = this.fighters[j];
        if (LOCKED.has(a.state) || LOCKED.has(b.state)) continue; // a finisher may pass right through
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const d = len(dx, dz);
        if (d >= r || d < 1e-6) continue;
        const push = (r - d) / 2;
        const nx = dx / d;
        const nz = dz / d;
        a.x -= nx * push;
        a.z -= nz * push;
        b.x += nx * push;
        b.z += nz * push;
        this.collision.resolve(a, CONFIG.player.radius);
        this.collision.resolve(b, CONFIG.player.radius);
      }
    }
  }
}
