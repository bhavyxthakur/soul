// Round / match rules (online duels). Part of the deterministic simulation:
// it lives in the World, is saved in snapshots and rolled back like everything
// else, so both players always agree on who won a round.
//
// Phases
//   intro     fighters reset to spawn; "ROUND N" … "FIGHT"; inputs ignored
//   fight     the round; the timer runs down
//   roundEnd  after a KO or time-out; inputs ignored, no more hits count
//   over      the match is decided (results screen)
//
// Scoring: KO → the survivor wins the round. Time-out → more health wins.
// Double KO / equal health → draw: both players score, unless that would decide the
// match for both at once — then nobody scores and the next round is sudden death.

import { CONFIG } from '../config.js';

const ticks = (sec) => Math.round(sec * CONFIG.sim.tickRate);

export class Match {
  constructor(bestOf) {
    this.bestOf = bestOf;
    this.target = Math.ceil(bestOf / 2); // round wins needed
    this.wins = [0, 0];
    this.round = 0;
    this.phase = 'intro';
    this.phaseTick = 0;
    this.timer = 0;       // ticks left in the round
    this.result = null;   // last round: { winner: 0|1|null, reason: 'ko'|'time'|'double' }
    this.winner = null;   // match: null = undecided, 0/1 = player index, -1 = draw
    this.overAt = -1;     // world tick at which the match reached 'over'
  }

  get inputsOpen() {
    return this.phase === 'fight';
  }

  get hitsOpen() {
    return this.phase === 'fight';
  }

  /** Both players one win from victory (and it takes more than one round to win). */
  get finalRound() {
    return this.target > 1 && this.wins[0] === this.target - 1 && this.wins[1] === this.target - 1;
  }

  /** Length of this round's intro (round 1 is longer: players are still clicking in). */
  get introTicks() {
    return ticks(CONFIG.match.introSec + (this.round === 1 ? CONFIG.match.firstRoundExtraSec : 0));
  }

  static get FIGHT_CALL_TICKS() {
    return ticks(CONFIG.match.fightCallSec);
  }

  static get ROUND_END_TICKS() {
    return ticks(CONFIG.match.roundEndSec);
  }

  startRound(world) {
    this.round++;
    this.phase = 'intro';
    this.phaseTick = 0;
    this.timer = ticks(CONFIG.match.roundTimeSec);
    this.result = null;
    for (const f of world.fighters) {
      const lock = f.lockTargetId; // keep lock-on across rounds (both are alive again)
      f.reset();
      f.lockTargetId = lock;
    }
    world.emit({ type: 'roundStart', round: this.round, final: this.finalRound });
  }

  /** Called by the World after fighters moved and hits resolved. */
  tick(world) {
    this.phaseTick++;
    switch (this.phase) {
      case 'intro':
        if (this.phaseTick >= this.introTicks) {
          this.phase = 'fight';
          this.phaseTick = 0;
          world.emit({ type: 'fight', round: this.round });
        }
        break;
      case 'fight': {
        this.timer = Math.max(0, this.timer - 1);
        const dead = world.fighters.map((f) => !f.alive);
        if (dead[0] || dead[1] || this.timer === 0) this.endRound(world, dead);
        break;
      }
      case 'roundEnd':
        if (this.phaseTick >= Match.ROUND_END_TICKS) {
          if (this.winner !== null) {
            this.phase = 'over';
            this.phaseTick = 0;
            this.overAt = world.tickCount;
          } else {
            this.startRound(world);
          }
        }
        break;
      default:
        break;
    }
  }

  endRound(world, dead) {
    const [a, b] = world.fighters;
    let winner;
    let reason;
    if (dead[0] && dead[1]) {
      winner = null;
      reason = 'double';
    } else if (dead[0] || dead[1]) {
      winner = dead[0] ? 1 : 0;
      reason = 'ko';
    } else {
      winner = a.health > b.health ? 0 : b.health > a.health ? 1 : null;
      reason = 'time';
    }

    if (winner !== null) this.wins[winner]++;
    else if (!(this.wins[0] + 1 >= this.target && this.wins[1] + 1 >= this.target)) {
      this.wins[0]++;
      this.wins[1]++;
    }

    this.result = { winner, reason };
    this.phase = 'roundEnd';
    this.phaseTick = 0;
    const done0 = this.wins[0] >= this.target;
    const done1 = this.wins[1] >= this.target;
    if (done0 || done1) this.winner = done0 && done1 ? -1 : done0 ? 0 : 1;
    world.emit({ type: 'roundEnd', round: this.round, winner, reason, wins: [...this.wins], decided: this.winner !== null });
    if (this.winner !== null) world.emit({ type: 'matchOver', winner: this.winner, wins: [...this.wins] });
  }

  // ── Snapshots ─────────────────────────────────────────────────────────────
  save() {
    return {
      bestOf: this.bestOf,
      wins: [...this.wins],
      round: this.round,
      phase: this.phase,
      phaseTick: this.phaseTick,
      timer: this.timer,
      result: this.result ? { ...this.result } : null,
      winner: this.winner,
      overAt: this.overAt,
    };
  }

  load(s) {
    this.bestOf = s.bestOf;
    this.target = Math.ceil(s.bestOf / 2);
    this.wins = [...s.wins];
    this.round = s.round;
    this.phase = s.phase;
    this.phaseTick = s.phaseTick;
    this.timer = s.timer;
    this.result = s.result ? { ...s.result } : null;
    this.winner = s.winner;
    this.overAt = s.overAt;
  }

  static isValid(s) {
    const int = Number.isInteger;
    return (
      !!s &&
      CONFIG.match.bestOfOptions.includes(s.bestOf) &&
      Array.isArray(s.wins) && s.wins.length === 2 && s.wins.every((w) => int(w) && w >= 0 && w <= s.bestOf + 1) &&
      int(s.round) && int(s.phaseTick) && int(s.timer) && int(s.overAt) &&
      ['intro', 'fight', 'roundEnd', 'over'].includes(s.phase) &&
      (s.winner === null || [-1, 0, 1].includes(s.winner)) &&
      (s.result === null || (typeof s.result === 'object' && [null, 0, 1].includes(s.result.winner) && ['ko', 'time', 'double'].includes(s.result.reason)))
    );
  }
}
