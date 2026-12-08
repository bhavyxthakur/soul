// Keyboard + mouse input. Produces an InputFrame per simulation tick.
// The InputFrame is the ONLY thing the simulation reads, so the same frame
// can come from the network instead of the local keyboard.
//
// Key/mouse bindings come from core/bindings.js (player-editable). A press is
// resolved once, when it happens: with Shift held, a 'Shift+X' binding wins over
// a plain 'X' binding, and the resolved code stays "down" until X is released
// (so a Shift+click heavy keeps charging even if Shift is let go).

import { neutralInput } from '../sim/inputFrame.js';
import { enterFullscreen } from './touch.js';

const MAX_MOUSE_DELTA = 250; // ignore browser pointer-lock spikes
const TOUCH_LOOK = 2.4;      // camera turn per touch-dragged pixel, relative to a mouse pixel
const WALK_BELOW = 0.5;      // stick deflection: walk under this…
const RUN_ABOVE = 0.65;      // …run over this (the gap stops it flickering)
const WALK_RESEND = 8;       // ticks before re-sending a walk toggle the sim hasn't shown yet (input delay)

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
    this.touch = null; // TouchControls on phones and tablets (see useTouch)
    this.walkWait = 0;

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
      if (this.touch) return;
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

  /** Play with on-screen touch controls instead of keyboard and mouse. */
  useTouch(touch) {
    this.touch = touch;
  }

  /** Capture the mouse, or bring up the touch controls (must be called from a user gesture). */
  capture() {
    if (!this.enabled || this.locked) return;
    if (!this.touch) {
      this.element.requestPointerLock()?.catch?.(() => {});
      return;
    }
    enterFullscreen();
    this.touch.show(true);
    this.locked = true;
    this.onLockChange?.(true);
  }

  release() {
    if (!this.touch) {
      if (document.pointerLockElement) document.exitPointerLock();
      return;
    }
    if (!this.locked) return;
    this.touch.show(false);
    this.locked = false;
    this.onLockChange?.(false);
  }

  /** Forget all held keys and queued presses. */
  clear() {
    this.down.clear();
    this.pressed.clear();
    this.mouseDX = this.mouseDY = 0;
    this.touch?.clear();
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
    return this.bindings.get(action).some((c) => this.down.has(c)) || !!this.touch?.held.has(action);
  }

  /** True once per physical press. */
  consumePressed(action) {
    let hit = false;
    for (const c of this.bindings.get(action)) if (this.pressed.delete(c)) hit = true;
    if (this.touch?.consume(action)) hit = true;
    return hit;
  }

  consumeMouse() {
    const d = { dx: this.mouseDX, dy: this.mouseDY };
    this.mouseDX = this.mouseDY = 0;
    const t = this.touch;
    if (t) {
      d.dx += t.lookDX * TOUCH_LOOK;
      d.dy += t.lookDY * TOUCH_LOOK;
      t.lookDX = t.lookDY = 0;
    }
    return d;
  }

  /**
   * Build the per-tick input frame.
   * moveX: -1 left … +1 right, moveY: -1 back … +1 forward (camera-relative).
   * @param walking the local fighter's walk mode (the touch stick sets it by how far it's pushed)
   */
  sampleFrame(camYaw, walking = false) {
    if (!this.locked) {
      for (const a of ['dodge', 'lockOn', 'walk', 'light', 'heavy', 'jump', 'guard']) this.consumePressed(a);
      return neutralInput(camYaw);
    }
    // A tap shorter than one tick still registers: pressed counts as held for that tick.
    const dodgeTapped = this.consumePressed('dodge');
    const guardTapped = this.consumePressed('guard');
    const lockToggle = this.consumePressed('lockOn');
    let moveX = (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0);
    let moveY = (this.held('forward') ? 1 : 0) - (this.held('back') ? 1 : 0);
    let walkToggle = this.consumePressed('walk');
    let frameYaw = camYaw;
    const stick = this.touch?.move;
    if (stick && stick.mag > 0) {
      if (lockToggle) {
        // Lock-on picks its target from the camera's facing, so keep the real yaw this tick.
        moveX = Math.abs(stick.x) > 0.38 ? Math.sign(stick.x) : 0;
        moveY = Math.abs(stick.y) > 0.38 ? Math.sign(stick.y) : 0;
      } else {
        // The wire carries only the sign of each axis, but direction is relative to camYaw:
        // turning the yaw by the stick's angle and pushing "forward" gives full analog direction.
        frameYaw = camYaw - Math.atan2(stick.x, stick.y);
        moveX = 0;
        moveY = 1;
      }
      // Push part-way to walk, all the way to run.
      const want = stick.mag < WALK_BELOW ? true : stick.mag > RUN_ABOVE ? false : walking;
      if (want !== walking && this.walkWait === 0) {
        walkToggle = !walkToggle;
        this.walkWait = WALK_RESEND;
      }
    }
    if (this.walkWait > 0) this.walkWait--;
    return {
      moveX,
      moveY,
      camYaw: frameYaw,
      walkToggle,
      dodgeHeld: dodgeTapped || this.held('dodge'),
      dodgePressed: dodgeTapped,
      lockToggle,
      lightPressed: this.consumePressed('light'),
      heavyPressed: this.consumePressed('heavy'),
      heavyHeld: this.held('heavy'),
      jumpPressed: this.consumePressed('jump'),
      guardHeld: guardTapped || this.held('guard'),
      guardPressed: guardTapped,
    };
  }
}
