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
    this.hp = new HealthBar('hp-fill', 'hp-chip');
    this.enemyHp = new HealthBar('enemy-fill', 'enemy-chip');
    this.stFill = document.getElementById('st-fill');
    this.stBar = document.getElementById('st-bar');
    this.enemy = document.getElementById('enemy');
    this.enemyName = document.getElementById('enemy-name');
    this.lockDot = document.getElementById('lock-dot');
  }

  update(dt, player, opponent, camera, lockTargetPosition) {
    const maxHp = CONFIG.fighter.maxHealth;
    this.hp.update(dt, player.health / maxHp);
    setWidth(this.stFill, player.stamina / CONFIG.stamina.max);
    this.stBar.classList.toggle('empty', player.stamina <= 0);

    this.enemy.hidden = !opponent;
    if (opponent) {
      setText(this.enemyName, opponent.name);
      this.enemyHp.update(dt, opponent.sim.health / maxHp);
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
