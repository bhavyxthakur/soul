import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { clamp, damp, lerpAngle } from '../core/math.js';

// Over-the-shoulder orbit camera.
// yaw = orbit angle around the player (0 → camera sits on +Z, looking -Z)
// pitch = elevation (positive → camera above, looking down)
// Runs at render rate for smoothness; the sim only reads `yaw` each tick.
// Lock-on: the camera swings behind the player to keep the opponent framed and
// ignores the mouse, so movement becomes relative to the opponent.

const _desired = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _right = new THREE.Vector3();
const _lookAt = new THREE.Vector3();

export class ThirdPersonCamera {
  constructor(camera) {
    this.camera = camera;
    this.yaw = 0;
    this.pitch = CONFIG.camera.initialPitch;
    this.pivot = new THREE.Vector3();
    this.distance = CONFIG.camera.distance;
    this.raycaster = new THREE.Raycaster();
    this.initialized = false;
    this.lockTarget = null; // world position (Vector3) of the locked opponent, or null
    this.shakeAmount = 0;
    this.shakeTime = 0;
  }

  /** Impact shake; amount in metres, decays quickly. */
  shake(amount) {
    this.shakeAmount = Math.max(this.shakeAmount, amount);
  }

  applyMouse({ dx, dy }) {
    if (this.lockTarget) return;
    const C = CONFIG.camera;
    this.yaw -= dx * C.sensitivity;
    this.pitch = clamp(this.pitch + dy * C.sensitivity * (C.invertY ? -1 : 1), C.pitchMin, C.pitchMax);
  }

  update(dt, targetPosition, blockers) {
    const C = CONFIG.camera;

    // Smoothly follow the character (slightly looser vertically).
    _desired.set(targetPosition.x, targetPosition.y + C.pivotHeight, targetPosition.z);
    if (!this.initialized) {
      this.pivot.copy(_desired);
      this.initialized = true;
    } else {
      const kh = damp(C.followSharpness, dt);
      const kv = damp(C.followSharpnessY, dt);
      this.pivot.x += (_desired.x - this.pivot.x) * kh;
      this.pivot.z += (_desired.z - this.pivot.z) * kh;
      this.pivot.y += (_desired.y - this.pivot.y) * kv;
    }

    if (this.lockTarget) this.trackTarget(dt, targetPosition);

    // Orbit direction and shoulder offset.
    const cp = Math.cos(this.pitch);
    _dir.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    _right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    _lookAt.copy(this.pivot).addScaledVector(_right, C.shoulderOffset);

    // Ideal camera position, then pull in if geometry is in the way.
    _desired.copy(_lookAt).addScaledVector(_dir, C.distance);
    _desired.sub(this.pivot); // vector pivot → ideal camera
    const fullLen = _desired.length();
    _desired.divideScalar(fullLen);

    let allowed = fullLen;
    this.raycaster.set(this.pivot, _desired);
    this.raycaster.far = fullLen + C.collisionPadding;
    const hit = this.raycaster.intersectObjects(blockers, false)[0];
    if (hit) allowed = Math.max(C.minDistance, hit.distance - C.collisionPadding);

    // Snap in instantly (never clip), ease back out.
    this.distance = allowed < this.distance ? allowed : this.distance + (allowed - this.distance) * damp(C.zoomOutSharpness, dt);

    this.camera.position.copy(this.pivot).addScaledVector(_desired, this.distance);
    this.camera.position.y = Math.max(C.minHeight, this.camera.position.y);
    // Pulled in by a wall: shrink the shoulder offset of the look-at point by the same
    // factor, so the view direction stays put instead of swinging sideways.
    _lookAt.copy(this.pivot).addScaledVector(_right, C.shoulderOffset * (this.distance / fullLen));
    this.camera.lookAt(_lookAt);

    if (this.shakeAmount > 0.001) {
      this.shakeTime += dt;
      const s = this.shakeAmount;
      this.camera.position.x += Math.sin(this.shakeTime * 71) * s;
      this.camera.position.y += Math.sin(this.shakeTime * 53 + 1.3) * s;
      this.camera.position.z += Math.sin(this.shakeTime * 61 + 2.1) * s;
      this.shakeAmount *= Math.exp(-14 * dt);
    }
  }

  /** Swing yaw/pitch so the camera looks from behind the player toward the target. */
  trackTarget(dt, playerPosition) {
    const C = CONFIG.camera;
    const dx = playerPosition.x - this.lockTarget.x;
    const dz = playerPosition.z - this.lockTarget.z;
    const dist = Math.hypot(dx, dz);
    const k = damp(C.lockSharpness, dt);
    this.yaw = lerpAngle(this.yaw, Math.atan2(dx, dz), k);
    const close = clamp(1 - (dist - C.lockCloseDistance) / C.lockCloseDistance, 0, 1);
    const pitch = C.lockPitch + (C.lockPitchClose - C.lockPitch) * close;
    this.pitch += (pitch - this.pitch) * k;
  }
}
