import * as THREE from 'three';
import { CONFIG } from '../config.js';

// Souls-style HUD: your health + stamina top-left, opponent health bottom-centre,
// lock-on dot on the target. Health bars have a delayed "chip" showing recent damage.

const _p = new THREE.Vector3();
const LOCK_DOT_HEIGHT = 1.15; // chest height on the target (m)
const CHIP_DELAY = 0.6;       // seconds before the chip starts draining
const CHIP_SPEED = 0.6;       // fraction of max health per second

/** Write a style/text only when it changes (avoids per-frame style recalcs). */
function setWidth(el, ratio) {
  const v = `${Math.round(ratio * 1000) / 10}%`;
  if (el._w !== v) el.style.width = el._w = v;
}
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** What to show centre-screen for the current match state (null = nothing). */
function announcement(m, me) {
  const T = CONFIG.sim.tickRate;
  const score = `${m.wins[me]} – ${m.wins[1 - me]}`;
  switch (m.phase) {
    case 'intro': {
      const fightAt = m.introTicks - Math.round(CONFIG.match.fightCallSec * T);
      if (m.phaseTick >= fightAt) return { text: 'Fight', tone: 'fight' };
      if (m.phaseTick < 0.25 * T) return null; // brief beat after the reset
      return { text: m.finalRound ? 'Final Round' : `Round ${m.round}`, sub: m.round > 1 ? score : null };
    }
    case 'fight':
      return null;
    case 'roundEnd':
    case 'over': {
      const r = m.result;
      if (!r) return null;
      if (m.phase === 'roundEnd' && m.phaseTick < 1.1 * T && r.reason !== 'ko') {
        return { text: r.reason === 'time' ? 'Time' : 'Double KO' };
      }
      if (m.winner !== null) {
        if (m.winner === -1) return { text: 'Draw', sub: score };
        return m.winner === me ? { text: 'Victory', sub: score, tone: 'win' } : { text: 'Defeat', sub: score, tone: 'lose' };
      }
      if (r.winner === null) return { text: 'Draw', sub: score };
      return r.winner === me ? { text: 'Round Won', sub: score, tone: 'win' } : { text: 'Round Lost', sub: score, tone: 'lose' };
    }
    default:
      return null;
  }
}

class HealthBar {
  constructor(fillId, chipId) {
    this.fill = document.getElementById(fillId);
    this.chip = document.getElementById(chipId);
    this.shown = 1;
    this.chipValue = 1;
    this.hold = 0;
  }

  update(dt, ratio) {
    if (ratio < this.shown) this.hold = CHIP_DELAY; // took damage: freeze chip
    if (ratio > this.chipValue) this.chipValue = ratio; // healed / reset
    this.shown = ratio;
    if (this.hold > 0) this.hold -= dt;
    else this.chipValue = Math.max(ratio, this.chipValue - CHIP_SPEED * dt);
    setWidth(this.fill, ratio);
    setWidth(this.chip, this.chipValue);
  }
}

export class Hud {
  constructor() {
    this.matchHud = document.getElementById('match-hud');
    this.timer = document.getElementById('mh-timer');
    this.roundLabel = document.getElementById('mh-round');
    this.names = [0, 1].map((i) => document.getElementById(`mh-name-${i}`));
    this.pips = [0, 1].map((i) => document.getElementById(`mh-pips-${i}`));
    this.announce = document.getElementById('announce');
    this.announceText = document.getElementById('announce-text');
    this.announceSub = document.getElementById('announce-sub');
    this.announceKey = null;
    this.hp = new HealthBar('hp-fill', 'hp-chip');
    this.enemyHp = new HealthBar('enemy-fill', 'enemy-chip');
    this.stFill = document.getElementById('st-fill');
    this.stBar = document.getElementById('st-bar');
    this.gpBar = document.getElementById('gp-bar');
    this.gpFill = document.getElementById('gp-fill');
    this.spBar = document.getElementById('sp-bar');
    this.spFill = document.getElementById('sp-fill');
    this.enemySp = document.getElementById('enemy-sp');
    this.enemySpFill = document.getElementById('enemy-sp-fill');
    this.enemyGp = document.getElementById('enemy-gp');
    this.enemyGpFill = document.getElementById('enemy-gp-fill');
    this.enemy = document.getElementById('enemy');
    this.enemyName = document.getElementById('enemy-name');
    this.lockDot = document.getElementById('lock-dot');
  }

  /**
   * Round info (online): names + round-win pips, timer, round number, and the
   * centre-screen calls. Everything is derived from the match state each frame,
   * so a rollback correction simply re-renders the right thing.
   * @param match     sim Match or null (training)
   * @param localIdx  which player index is "you" (shown on the left)
   * @param names     player names by index
   */
  updateMatch(match, localIdx, names, ping = null) {
    this.matchHud.hidden = !match;
    const pingEl = this.pingEl ?? (this.pingEl = document.getElementById('mh-ping'));
    setText(pingEl, ping == null ? '' : `${Math.round(ping)} ms`);
    pingEl.className = ping == null || ping < 90 ? '' : ping < 170 ? 'mid' : 'bad';
    if (!match) {
      this.setAnnounce(null);
      return;
    }
    const order = [localIdx, 1 - localIdx];
    order.forEach((p, side) => {
      setText(this.names[side], names[p]);
      const pips = this.pips[side];
      const html = Array.from({ length: match.target }, (_, i) => `<i class="${i < match.wins[p] ? 'won' : ''}"></i>`).join('');
      if (pips._html !== html) pips.innerHTML = pips._html = html;
    });
    const secs = Math.ceil(match.timer / CONFIG.sim.tickRate);
    setText(this.timer, String(secs));
    this.timer.classList.toggle('low', match.phase === 'fight' && secs <= 10);
    setText(this.roundLabel, match.finalRound ? 'Final Round' : `Round ${match.round}`);
    this.setAnnounce(announcement(match, localIdx));
  }

  setAnnounce(a) {
    const key = a ? `${a.text}|${a.sub}|${a.tone}` : null;
    if (key === this.announceKey) return;
    this.announceKey = key;
    this.announce.hidden = !a;
    if (!a) return;
    this.announce.className = a.tone ?? '';
    this.announceText.textContent = a.text;
    this.announceSub.textContent = a.sub ?? '';
    // Restart the entrance animation for each new call.
    this.announceText.style.animation = 'none';
    void this.announceText.offsetWidth;
    this.announceText.style.animation = '';
  }

  /** Short call-out near the crosshair (Counter / Deflect / Guard Break) that fades on its own. */
  popup(text, tone) {
    const el = this.popupEl ?? (this.popupEl = document.getElementById('popup'));
    el.textContent = text;
    el.className = tone;
    el.hidden = false;
    el.style.animation = 'none';
    void el.offsetWidth; // restart the animation
    el.style.animation = '';
    clearTimeout(this.popupTimer);
    this.popupTimer = setTimeout(() => (el.hidden = true), 900);
  }

  /** Centre-screen action prompt (e.g. the finisher), or null to hide. */
  setPrompt(text) {
    const el = this.prompt ?? (this.prompt = document.getElementById('prompt'));
    if (el.hidden !== !text) el.hidden = !text;
    if (text) setText(el, text);
  }

  /** Guard poise bar: visible while guarding or while it is still refilling. */
  updateGuardBar(bar, fill, sim) {
    const ratio = sim.guardPoise / CONFIG.guard.poiseMax;
    const show = sim.state === 'guard' || ratio < 0.999;
    if (bar.hidden === show) bar.hidden = !show;
    if (!show) return;
    setWidth(fill, ratio);
    bar.classList.toggle('low', ratio < 0.35);
  }

  /** Stance bar: stance damage taken, shown while it is building toward a break. */
  updateStanceBar(bar, fill, sim) {
    const ratio = Math.min(1, sim.stance / CONFIG.stance.max);
    const show = ratio > 0.001;
    if (bar.hidden === show) bar.hidden = !show;
    if (!show) return;
    setWidth(fill, ratio);
    bar.classList.toggle('high', ratio > 0.65);
  }

  update(dt, player, opponent, camera, lockTargetPosition) {
    const maxHp = CONFIG.fighter.maxHealth;
    this.hp.update(dt, player.health / maxHp);
    setWidth(this.stFill, player.stamina / CONFIG.stamina.max);
    this.stBar.classList.toggle('empty', player.stamina <= 0);
    this.updateGuardBar(this.gpBar, this.gpFill, player);
    this.updateStanceBar(this.spBar, this.spFill, player);

    this.enemy.hidden = !opponent;
    if (opponent) {
      setText(this.enemyName, opponent.name);
      this.enemyHp.update(dt, opponent.sim.health / maxHp);
      this.updateGuardBar(this.enemyGp, this.enemyGpFill, opponent.sim);
      this.updateStanceBar(this.enemySp, this.enemySpFill, opponent.sim);
    }

    if (lockTargetPosition) {
      _p.copy(lockTargetPosition);
      _p.y += LOCK_DOT_HEIGHT;
      _p.project(camera);
      const visible = _p.z < 1;
      this.lockDot.hidden = !visible;
      if (visible) {
        this.lockDot.style.transform = `translate(${((_p.x + 1) / 2) * innerWidth}px, ${((1 - _p.y) / 2) * innerHeight}px)`;
      }
    } else {
      this.lockDot.hidden = true;
    }
  }
}
