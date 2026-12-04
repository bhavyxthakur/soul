export const TAU = Math.PI * 2;

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const lerp = (a, b, t) => a + (b - a) * t;

/**
 * 2D vector length. The simulation uses this instead of Math.hypot: sqrt is exactly
 * rounded in every browser, hypot is not (V8 and SpiderMonkey can differ in the last bit),
 * and online play needs both peers to compute identical results.
 */
export const len = (x, z) => Math.sqrt(x * x + z * z);

/** Frame-rate independent smoothing factor for exponential damping. */
export const damp = (sharpness, dt) => 1 - Math.exp(-sharpness * dt);

/** Wrap an angle to (-PI, PI]. */
export function wrapAngle(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

/** Interpolate angles along the shortest arc. */
export const lerpAngle = (a, b, t) => a + wrapAngle(b - a) * t;

/** Rotate angle a toward b by at most maxStep radians. */
export function approachAngle(a, b, maxStep) {
  const d = wrapAngle(b - a);
  if (Math.abs(d) <= maxStep) return b;
  return wrapAngle(a + Math.sign(d) * maxStep);
}

/** Deterministic PRNG so arena layout is identical on every machine. */
export function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
