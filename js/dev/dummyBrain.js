// TESTING ONLY: drives the training dummy so lock-on, dodging and combat can be
// checked alone. Replaced by the remote player in multiplayer. Cycle modes with N.
//
//   idle    stands still (punching bag)
//   strafe  locks on and circles you
//   roll    circles you and rolls every 1.5 s
//   attack  walks up and swings (mostly lights, sometimes a heavy) — practise dodging / deflecting
//   combo   walks up and mashes full strings (light, light, light / heavy ender) — practise
//           rolling out between hits, or deflecting a whole string
//   guard   holds its guard up — practise breaking it (jump attacks, heavies)
//   deflect deflects your swings with perfect timing — feel the recoil, practise mixing it up

import { neutralInput } from '../sim/inputFrame.js';
import { mulberry32 } from '../core/math.js';

export const DUMMY_MODES = ['idle', 'strafe', 'roll', 'attack', 'combo', 'guard', 'deflect'];

export class DummyBrain {
  constructor(dummy, targetId) {
    this.dummy = dummy;
    this.targetId = targetId;
    this.modeIndex = 0;
    this.tick = 0;
    this.cooldown = 0;
    this.rand = mulberry32(7);
    this.string = []; // combo mode: presses still to mash, one every few ticks
  }

  get mode() {
    return DUMMY_MODES[this.modeIndex];
  }

  cycle() {
    this.modeIndex = (this.modeIndex + 1) % DUMMY_MODES.length;
    this.dummy.lockTargetId = this.mode === 'idle' ? null : this.targetId;
  }

  /** Returns the dummy's InputFrame for this tick. */
  sample(world) {
    this.tick++;
    const me = this.dummy;
    const target = world.get(this.targetId);
    if (this.mode === 'idle' || !target || !target.alive || !me.alive) return neutralInput();
    if (me.lockTargetId === null) me.lockTargetId = this.targetId;

    // Camera yaw looking from the dummy toward its target: moveY = approach, moveX = strafe.
    const camYaw = Math.atan2(me.x - target.x, me.z - target.z);
    const input = neutralInput(camYaw);

    if (this.mode === 'attack') {
      const dist = Math.hypot(target.x - me.x, target.z - me.z);
      if (this.cooldown > 0) this.cooldown--;
      const range = me.weapon.attacks.light1.reach - 0.3;
      if (dist > range) {
        input.moveY = 1;
      } else if (this.cooldown === 0 && me.state === 'locomotion') {
        const heavy = this.rand() < 0.25;
        input.lightPressed = !heavy;
        input.heavyPressed = heavy;
        // Random pause between swings gives you punish windows.
        this.cooldown = 40 + Math.floor(this.rand() * 70);
      }
      return input;
    }

    if (this.mode === 'combo') {
      const dist = Math.hypot(target.x - me.x, target.z - me.z);
      if (this.cooldown > 0) this.cooldown--;
      if (this.string.length) {
        // Mash the string quickly: the fighter's input queue paces it.
        if (this.tick % 6 === 0) input[this.string.shift() === 'heavy' ? 'heavyPressed' : 'lightPressed'] = true;
      } else if (dist > me.weapon.attacks.light1.reach - 0.3) {
        input.moveY = 1;
      } else if (this.cooldown === 0 && me.state === 'locomotion') {
        const n = 2 + Math.floor(this.rand() * 2);
        this.string = [...Array(n).fill('light'), ...(this.rand() < 0.5 ? ['heavy'] : [])];
        this.cooldown = 120 + Math.floor(this.rand() * 60);
      }
      return input;
    }

    if (this.mode === 'guard') {
      input.guardHeld = true;
      return input;
    }
    if (this.mode === 'deflect') {
      // Raise the guard a few ticks before the player's blade arrives (inside the perfect window).
      if (target.state === 'attack' && target.stateTick === target.action.def.startup - 4) {
        input.guardPressed = true;
        input.guardHeld = true;
      }
      return input;
    }

    const phase = Math.floor(this.tick / 150) % 2; // switch direction every 2.5 s
    input.moveX = phase === 0 ? 1 : -1;
    if (this.mode === 'roll') {
      input.dodgeHeld = this.tick % 90 < 3;
      input.dodgePressed = this.tick % 90 === 0;
    }
    return input;
  }
}
