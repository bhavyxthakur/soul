// Compact wire format for InputFrames: [moveX, moveY, camYawQ, bits].
// The local player's frame is encoded and decoded before the local sim uses it,
// so both peers simulate bit-identical inputs (camYaw is quantized).

import { wrapAngle } from '../core/math.js';

const YAW_SCALE = 10000; // 0.0001 rad resolution

const BIT = {
  walkToggle: 1,
  dodgeHeld: 2,
  dodgePressed: 4,
  lockToggle: 8,
  lightPressed: 16,
  heavyPressed: 32,
  heavyHeld: 64,
  jumpPressed: 128,
  guardHeld: 256,
  guardPressed: 512,
};
const HELD_BITS = BIT.dodgeHeld | BIT.heavyHeld | BIT.guardHeld; // states that persist (edges do not)

export const NEUTRAL_CODE = [0, 0, 0, 0];

export function encodeInput(f) {
  let bits = 0;
  for (const [k, b] of Object.entries(BIT)) if (f[k]) bits |= b;
  return [Math.sign(f.moveX) | 0, Math.sign(f.moveY) | 0, Math.round(wrapAngle(f.camYaw) * YAW_SCALE), bits];
}

export function decodeInput(c) {
  const bits = c[3];
  const f = { moveX: c[0], moveY: c[1], camYaw: c[2] / YAW_SCALE };
  for (const [k, b] of Object.entries(BIT)) f[k] = (bits & b) !== 0;
  return f;
}

/** Guess the remote's next input: keep holding what they held, never invent a press. */
export function predictInput(last) {
  return last ? [last[0], last[1], last[2], last[3] & HELD_BITS] : NEUTRAL_CODE;
}

export function sameInput(a, b) {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

/** Valid wire input from an untrusted peer? */
export function isInputCode(c) {
  return (
    Array.isArray(c) &&
    c.length === 4 &&
    (c[0] === -1 || c[0] === 0 || c[0] === 1) &&
    (c[1] === -1 || c[1] === 0 || c[1] === 1) &&
    Number.isInteger(c[2]) &&
    Math.abs(c[2]) <= 31416 &&
    Number.isInteger(c[3]) &&
    c[3] >= 0 &&
    c[3] < 1024
  );
}
