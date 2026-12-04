// Keyboard + mouse input. Produces an InputFrame per simulation tick.
// The InputFrame is the ONLY thing the simulation reads, so the same frame
// can come from the network instead of the local keyboard.
//
// Key/mouse bindings come from core/bindings.js (player-editable). A press is
// resolved once, when it happens: with Shift held, a 'Shift+X' binding wins over
// a plain 'X' binding, and the resolved code stays "down" until X is released
// (so a Shift+click heavy keeps charging even if Shift is let go).

import { neutralInput } from '../sim/inputFrame.js';

const MAX_MOUSE_DELTA = 250; // ignore browser pointer-lock spikes

export class Input {
  /**
   * @param element  canvas that captures the mouse
   * @param bindings Bindings instance
   */
  constructor(element, bindings) {
    this.element = element;
    this.bindings = bindings;
    this.down = new Set();
    this.pressed = new Set(); // edge-triggered presses waiting to be consumed
    this.mouseDX = 0;
    this.mouseDY = 0;
    this.locked = false;
    this.enabled = false; // pointer capture only while a match/training is running
    this.onLockChange = null;

    addEventListener('keydown', (e) => {
      // Menus: never steal keys from text fields (name, room code).
      if (!this.enabled || e.target instanceof HTMLInputElement) return;
      const code = this.resolve(e.code, e.shiftKey);
      if (!this.bindings.isBound(code)) return;
      e.preventDefault();
      this.press(code, e.repeat);
    });
    addEventListener('keyup', (e) => this.releaseCode(e.code));
    addEventListener('blur', () => this.down.clear());

    element.addEventListener('mousedown', (e) => {
      if (!this.locked) return;
      e.preventDefault(); // stop middle-click autoscroll
      const code = this.resolve(`Mouse${e.button}`, e.shiftKey);
      if (this.bindings.isBound(code)) this.press(code, false);
    });
    addEventListener('mouseup', (e) => {
      // Side buttons (bindable): never let them navigate the page back/forward mid-duel.
      if (this.locked || e.button === 3 || e.button === 4) e.preventDefault();
      this.releaseCode(`Mouse${e.button}`);
    });
    element.addEventListener('contextmenu', (e) => e.preventDefault()); // right mouse is bindable
    element.addEventListener('click', () => this.capture());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === element;
      if (!this.locked) this.down.clear();
      this.onLockChange?.(this.locked);
    });
    addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      if (Math.abs(e.movementX) > MAX_MOUSE_DELTA || Math.abs(e.movementY) > MAX_MOUSE_DELTA) return;
      this.mouseDX += e.movementX;
      this.mouseDY += e.movementY;
    });
  }

  /** Shift+X binding wins over X when Shift is held. */
  resolve(base, shift) {
    return shift && this.bindings.isBound(`Shift+${base}`) ? `Shift+${base}` : base;
  }

  /** Capture the mouse (must be called from a user gesture). */
  capture() {
    if (this.enabled && !this.locked) this.element.requestPointerLock()?.catch?.(() => {});
  }

  release() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Forget all held keys and queued presses. */
  clear() {
    this.down.clear();
    this.pressed.clear();
    this.mouseDX = this.mouseDY = 0;
  }

  press(code, repeat) {
    if (!repeat) this.pressed.add(code);
    this.down.add(code);
  }

  releaseCode(base) {
    this.down.delete(base);
    this.down.delete(`Shift+${base}`);
  }

  held(action) {
    return this.bindings.get(action).some((c) => this.down.has(c));
  }

  /** True once per physical press. */
  consumePressed(action) {
    let hit = false;
    for (const c of this.bindings.get(action)) if (this.pressed.delete(c)) hit = true;
    return hit;
  }

  consumeMouse() {
    const d = { dx: this.mouseDX, dy: this.mouseDY };
    this.mouseDX = this.mouseDY = 0;
    return d;
  }

  /**
   * Build the per-tick input frame.
   * moveX: -1 left … +1 right, moveY: -1 back … +1 forward (camera-relative).
   */
  sampleFrame(camYaw) {
    if (!this.locked) {
      for (const a of ['dodge', 'lockOn', 'walk', 'light', 'heavy', 'jump', 'guard']) this.consumePressed(a);
      return neutralInput(camYaw);
    }
    // A tap shorter than one tick still registers: pressed counts as held for that tick.
    const dodgeTapped = this.consumePressed('dodge');
    const guardTapped = this.consumePressed('guard');
    return {
      moveX: (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0),
      moveY: (this.held('forward') ? 1 : 0) - (this.held('back') ? 1 : 0),
      camYaw,
      walkToggle: this.consumePressed('walk'),
      dodgeHeld: dodgeTapped || this.held('dodge'),
      dodgePressed: dodgeTapped,
      lockToggle: this.consumePressed('lockOn'),
      lightPressed: this.consumePressed('light'),
      heavyPressed: this.consumePressed('heavy'),
      heavyHeld: this.held('heavy'),
      jumpPressed: this.consumePressed('jump'),
      guardHeld: guardTapped || this.held('guard'),
      guardPressed: guardTapped,
    };
  }
}
