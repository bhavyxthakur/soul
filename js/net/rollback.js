// Rollback netcode (GGPO-style) with host-authoritative state correction.
//
// Both peers run the same deterministic World. Every frame each peer:
//   • schedules its own input `inputDelay` frames ahead and sends all inputs the
//     other side hasn't acknowledged yet (redundant, so lost packets don't matter);
//   • simulates immediately, using the remote player's real input when it has
//     arrived and a prediction (repeat last held buttons, no new presses) when not;
//   • when a late input differs from what was predicted, rewinds to that frame and
//     re-simulates up to the present — in the same render frame, so it's invisible
//     except for small position corrections (smoothed by the view).
// The host also sends its confirmed world state a few times per second. If the guest's
// state for that frame differs (e.g. floating-point differences between browsers),
// the guest adopts the host's state and re-simulates: the host is authoritative.
//
// Frame f means "the tick that turns state S_f into S_f+1 using inputs I_f".
// world.tickCount === number of frames simulated === the next frame to simulate.

import { saveWorld, loadWorld, isValidSnapshot } from '../sim/snapshot.js';
import { decodeInput, predictInput, sameInput, isInputCode, NEUTRAL_CODE } from './inputCodec.js';

const HISTORY = 120;          // frames of state/input history kept (2 s)
const MAX_SEND = 64;          // inputs per message
const KEEPALIVE_MS = 100;     // resend acks/inputs at least this often
const SKIP_EVERY = 8;         // when ahead, drop at most one frame per this many

export class Rollback {
  /**
   * @param o.world, o.localId, o.remoteId, o.isHost
   * @param o.send(msg)         unreliable/unordered is fine
   * @param o.dt                fixed tick length (s)
   * @param o.inputDelay        frames of local input delay
   * @param o.maxRollback       max frames to run ahead of the remote's confirmed input
   * @param o.snapshotInterval  host: frames between authoritative state messages
   * @param o.matchId           tags every message; messages from another match are ignored
   */
  constructor(o) {
    Object.assign(this, {
      world: o.world,
      localId: o.localId,
      remoteId: o.remoteId,
      isHost: o.isHost,
      send: o.send,
      dt: o.dt,
      inputDelay: o.inputDelay,
      maxRollback: o.maxRollback,
      snapshotInterval: o.snapshotInterval,
      matchId: o.matchId ?? 0,
    });
    this.localInputs = new Map();  // frame → code
    this.remoteInputs = new Map(); // frame → code (confirmed)
    this.usedRemote = new Map();   // frame → code the sim actually used for the remote
    this.states = new Map();       // frame → snapshot taken before simulating that frame
    this.confirmed = -1;           // all remote inputs ≤ this frame have arrived
    this.remoteAck = -1;           // remote has all our inputs ≤ this frame
    this.rollbackFrom = Infinity;  // earliest frame needing re-simulation
    this.forced = null;            // guest: latest host snapshot { frame, snap, json }
    this.lastSnapFrame = -Infinity;

    this.remoteFrame = 0;          // remote's simulated frame count, from its last message
    this.remoteAdv = 0;
    this.syncDiff = 0;             // smoothed (my frame − remote frame); > 0 means I'm ahead
    this.framesSinceSkip = 0;
    this.lastSendAt = -Infinity;
    this.lastRecvAt = performance.now();
    this.dirty = true;

    this.events = [];
    this.seenEvents = new Map(); // event key → frame (dedupe across re-simulation)
    this.stats = { rollbacks: 0, resimFrames: 0, maxDepth: 0, stalls: 0, skips: 0, corrections: 0 };

    for (let f = 0; f < this.inputDelay; f++) this.localInputs.set(f, NEUTRAL_CODE);
  }

  get frame() {
    return this.world.tickCount;
  }

  /** Frames we are simulating on predicted remote input. */
  get predictedFrames() {
    return this.frame - 1 - this.confirmed;
  }

  /** True while waiting for the remote (too far ahead of its inputs). */
  get stalled() {
    return this.frame - this.confirmed > this.maxRollback;
  }

  /** ms since anything arrived from the remote. */
  get silenceMs() {
    return performance.now() - this.lastRecvAt;
  }

  // ── Per-frame driving ─────────────────────────────────────────────────────
  /** Apply any pending correction (call once per render frame before stepping). */
  update() {
    if (this.rollbackFrom < this.frame) this.resimulateFrom(this.rollbackFrom);
    this.rollbackFrom = Infinity;
  }

  /** Clock sync: skip this tick to let a lagging remote catch up? */
  shouldSkip() {
    this.framesSinceSkip++;
    if (this.syncDiff > 1 && this.framesSinceSkip >= SKIP_EVERY) {
      this.framesSinceSkip = 0;
      this.syncDiff -= 1;
      this.stats.skips++;
      return true;
    }
    return false;
  }

  /**
   * Advance one frame with the local player's freshly sampled input (encoded).
   * Returns false (and does nothing) when stalled.
   */
  advance(localCode) {
    this.update();
    if (this.stalled) {
      this.stats.stalls++;
      return false;
    }
    this.localInputs.set(this.frame + this.inputDelay, localCode);
    this.dirty = true;
    this.simulateFrame(this.frame);
    this.prune();
    return true;
  }

  simulateFrame(f) {
    const w = this.world;
    if (this.forced && this.forced.frame === f) {
      const mine = saveWorld(w);
      if (JSON.stringify(mine) !== this.forced.json) {
        loadWorld(w, this.forced.snap);
        this.stats.corrections++;
      }
    }
    this.states.set(f, saveWorld(w));
    const local = this.localInputs.get(f) ?? NEUTRAL_CODE;
    const remote = this.remoteInputs.get(f) ?? predictInput(this.lastRemoteBefore(f));
    this.usedRemote.set(f, remote);
    w.tick({ [this.localId]: decodeInput(local), [this.remoteId]: decodeInput(remote) }, this.dt);
    this.collectEvents(f);
  }

  /** Last confirmed remote input at or before frame f (for prediction). */
  lastRemoteBefore(f) {
    const g = Math.min(f - 1, this.confirmed);
    return g >= 0 ? this.remoteInputs.get(g) : null;
  }

  resimulateFrom(from) {
    const to = this.frame;
    const snap = this.states.get(from);
    if (!snap) return; // older than our history: nothing we can do (host snapshots will fix it)
    loadWorld(this.world, snap);
    for (let f = from; f < to; f++) this.simulateFrame(f);
    const depth = to - from;
    this.stats.rollbacks++;
    this.stats.resimFrames += depth;
    this.stats.maxDepth = Math.max(this.stats.maxDepth, depth);
  }

  collectEvents(f) {
    for (const e of this.world.drainEvents()) {
      // Fighter events are keyed by the action they belong to, not their tick: when a late input
      // shifts a swing by a frame, the re-simulated hit is the same hit (shown once, not twice).
      const when = e.aid !== undefined ? `a${e.aid}` : `t${e.tick}`;
      const key = `${e.type}|${when}|${e.id ?? e.attacker}|${e.defender ?? ''}|${e.attack ?? ''}`;
      if (this.seenEvents.has(key)) continue;
      this.seenEvents.set(key, f);
      this.events.push(e);
    }
  }

  /** Gameplay events not yet handed out (each event once, even across rollbacks). */
  drainEvents() {
    const e = this.events;
    this.events = [];
    return e;
  }

  prune() {
    const keepFrom = this.frame - HISTORY;
    for (const map of [this.states, this.usedRemote, this.remoteInputs]) {
      for (const f of map.keys()) if (f < keepFrom && f < this.confirmed) map.delete(f);
    }
    const localKeep = Math.min(keepFrom, this.remoteAck + 1);
    for (const f of this.localInputs.keys()) if (f < localKeep) this.localInputs.delete(f);
    for (const [k, f] of this.seenEvents) if (f < keepFrom) this.seenEvents.delete(k);
    if (this.forced && this.forced.frame < keepFrom) this.forced = null;
  }

  // ── Network ───────────────────────────────────────────────────────────────
  /** Send unacknowledged inputs (+ host snapshot when due). Call once per render frame. */
  flush(now = performance.now()) {
    if (this.isHost) this.maybeSendSnapshot();
    if (!this.dirty && now - this.lastSendAt < KEEPALIVE_MS) return;
    const start = this.remoteAck + 1;
    const inputs = [];
    for (let f = start; f < start + MAX_SEND && this.localInputs.has(f); f++) inputs.push(this.localInputs.get(f));
    this.send({ t: 'in', k: this.matchId, s: start, i: inputs, a: this.confirmed, f: this.frame, adv: this.frame - this.remoteFrame });
    this.lastSendAt = now;
    this.dirty = false;
  }

  maybeSendSnapshot() {
    // S_T is final once every input before T is confirmed on both sides.
    const T = Math.min(this.confirmed + 1, this.frame - 1);
    if (T - this.lastSnapFrame < this.snapshotInterval || !this.states.has(T) || this.rollbackFrom <= T) return;
    this.lastSnapFrame = T;
    this.send({ t: 'snap', k: this.matchId, T, s: this.states.get(T) });
  }

  /** Handle a game message from the remote peer. */
  receive(m) {
    if (!m || typeof m !== 'object' || m.k !== this.matchId) return; // stale packet from another match
    this.lastRecvAt = performance.now();
    if (m.t === 'in') this.receiveInputs(m);
    else if (m.t === 'snap' && !this.isHost) this.receiveSnapshot(m);
  }

  receiveInputs(m) {
    if (!Number.isInteger(m.s) || !Array.isArray(m.i) || m.s < 0 || m.i.length > MAX_SEND) return;
    // The remote can't legitimately be further ahead than it is allowed to run (or we'd never catch up).
    if (m.s + m.i.length > this.frame + this.maxRollback + this.inputDelay + MAX_SEND + HISTORY) return;
    m.i.forEach((code, k) => {
      const f = m.s + k;
      if (f <= this.confirmed || !isInputCode(code)) return;
      this.remoteInputs.set(f, code);
    });
    // Advance the confirmed frontier; any already-simulated frame that was mispredicted needs a rollback.
    while (this.remoteInputs.has(this.confirmed + 1)) {
      const f = ++this.confirmed;
      // A newly confirmed input also changes later predictions (they repeat it), so compare every
      // simulated frame from here on; the earliest mismatch wins.
      if (f < this.frame && this.rollbackFrom > f) {
        const used = this.usedRemote.get(f);
        if (!used || !sameInput(used, this.remoteInputs.get(f))) this.rollbackFrom = f;
      }
    }
    // Ack: can't acknowledge inputs we never scheduled.
    if (Number.isInteger(m.a) && m.a > this.remoteAck && m.a < this.frame + this.inputDelay) {
      this.remoteAck = m.a;
      this.dirty = true;
    }
    if (Number.isInteger(m.f) && m.f >= this.remoteFrame && m.f <= this.frame + HISTORY) {
      this.remoteFrame = m.f;
      this.remoteAdv = Number(m.adv) || 0;
      const diff = (this.frame - this.remoteFrame - this.remoteAdv) / 2;
      this.syncDiff = this.syncDiff * 0.9 + diff * 0.1;
    }
  }

  receiveSnapshot(m) {
    if (!Number.isInteger(m.T) || m.T < 0 || m.T > this.frame + HISTORY) return;
    if (this.forced && m.T <= this.forced.frame) return;
    if (!isValidSnapshot(this.world, m.s) || m.s.tick !== m.T) return;
    const json = JSON.stringify(m.s);
    this.forced = { frame: m.T, snap: m.s, json };
    // Already past T: re-simulate from T if our state there disagrees with the host.
    if (m.T < this.frame) {
      const mine = this.states.get(m.T);
      if (mine && JSON.stringify(mine) !== json) this.rollbackFrom = Math.min(this.rollbackFrom, m.T);
    }
  }
}
