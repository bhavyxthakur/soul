import * as THREE from 'three';

// Attack choreography: how each blade actually swings. The rig only has a handful of generic
// attack clips, so the sword arm, the off hand and the torso are posed procedurally over them
// (the clip still moves the legs and hips). Each attack is a path of keyed poses timed to the
// sim's frame data, so the blade sweeps through the hit arc exactly during the active ticks:
//
//   timeline u   0 → 1 startup, 1 → 2 active, 2 → 3 recovery (keys at fractions in between)
//
// A swing turns in a plane. Seen from the front, `tilt` is the direction (degrees) the blade
// points for a positive angle: 0 = to the knight's left, 90 = straight up, 180 = to its right,
// 45 = up-left (a diagonal). `pitch` tips the plane's forward direction up (+) or down (-).
// Each key gives
//   u     timeline position
//   th    blade angle in the plane (degrees, 0 = straight ahead, + toward `tilt`)
//   r     hand distance from the swing's pivot (metres)
//   h     hand angle in the plane (default: th × k, the hands trail the blade)
//   o     extra hand offset [x, y, z] (metres)
//   tw    extra torso turn (radians, + = right shoulder forward)
//   lean  torso pitch forward (radians)
//   l2    weight of the swing's second off-hand pose (left2), 0..1
// Between keys values follow a monotone cubic (no overshoot; velocity is continuous, and an
// extreme value — the top of a wind-up, the end of a follow-through — is a smooth stop).
//
// Model space as in stances.js: metres, +Z forward, +X the knight's left, Y up from the floor.

const DEG = Math.PI / 180;

const TWO_GS = { grip: 0.17 };   // both hands on the greatsword's long grip
const TWO_KT = { grip: 0.11 };   // both hands on the katana
const BEHIND = 'behind';         // fencer's off hand on the small of the back
const ARM_BACK = { wrist: [0.55, 1.36, -0.42], pole: [0.6, 1.9, -0.2] };     // lunge: off arm flung back
const ARM_TRAIL = { wrist: [0.3, 1.15, -0.42], pole: [0.6, 1.65, -0.3] };    // dash: arm swept back
const ARM_OUT = { wrist: [0.62, 1.42, -0.08], pole: [0.55, 1.9, -0.35] };     // balance in the air

const k = (u, th, r, extra = {}) => ({ u, th, r, ...extra });

// Rapier: back to the en-garde line it started from (stances.js garde).
const GARDE = (u = 3) => k(u, 16, 0.5, { h: -26, tw: 0.32 });

export const SWINGS = {
  // ── Ashen Greatsword: enormous, two-handed, every swing wound up from the whole body ─────────
  greatsword: {
    defaults: { left: TWO_GS, pivot: [-0.06, 1.28, 0.1], k: 0.55 },
    // Backhand sweep: wound up over the left shoulder, carried right across the front.
    light1: {
      tilt: 18, pitch: -6,
      keys: [
        k(0.5, 150, 0.3, { lean: -0.06 }),
        k(0.85, 134, 0.33, { lean: -0.04 }),
        k(1, 80, 0.45, { lean: 0.02 }),
        k(1.5, 18, 0.58, { lean: 0.08 }),
        k(2, -45, 0.52, { lean: 0.12 }),
        k(2.3, -95, 0.4, { lean: 0.16 }),
        k(2.75, -70, 0.34, { lean: 0.08 }),
      ],
    },
    // Rising sweep: from low on the left up past the right shoulder.
    light2: {
      tilt: -14, pitch: -4,
      keys: [
        k(0.5, 140, 0.3, { o: [0, -0.08, 0], lean: 0.08 }),
        k(0.85, 124, 0.34, { o: [0, -0.06, 0], lean: 0.06 }),
        k(1, 80, 0.45, { lean: 0.04 }),
        k(1.5, 18, 0.58, { lean: 0.02 }),
        k(2, -45, 0.52, { lean: -0.02 }),
        k(2.3, -100, 0.4, { o: [0, 0.08, 0], lean: -0.06 }),
        k(2.75, -70, 0.34, { lean: 0 }),
      ],
    },
    // Overhead cleave: hoisted right over the head (the charge pose), brought down to bite the floor.
    heavy: {
      tilt: 78, pivot: [-0.05, 1.42, 0.05], k: 0.62,
      keys: [
        k(0.3, 105, 0.36, { lean: -0.04 }),
        k(26 / 44, 168, 0.42, { lean: -0.12 }),
        k(0.9, 128, 0.42, { lean: -0.06 }),
        k(1, 62, 0.48, { lean: 0.08 }),
        k(2, -30, 0.5, { lean: 0.3 }),
        k(2.25, -40, 0.46, { lean: 0.36 }),
        k(2.7, -30, 0.42, { lean: 0.22 }),
      ],
    },
    // Combo ender: wound all the way round, a flat sweep across the whole front.
    comboHeavy: {
      tilt: 5, pitch: -8,
      legs: { clip: '2H_Melee_Attack_Slice', contact: [0.36, 0.44] },
      keys: [
        k(0.55, 172, 0.3, { tw: 0.15, lean: -0.05 }),
        k(0.9, 146, 0.36),
        k(1, 110, 0.45),
        k(1.5, 0, 0.6, { lean: 0.08 }),
        k(2, -110, 0.5, { lean: 0.1 }),
        k(2.3, -148, 0.38, { tw: -0.15, lean: 0.12 }),
        k(2.75, -110, 0.34, { lean: 0.05 }),
      ],
    },
    // Running cleave: the slab heaves up off the shoulder it was carried on and comes down
    // across the front.
    sprintLight: {
      tilt: 70, pitch: -5, pivot: [-0.05, 1.35, 0.08],
      keys: [
        k(0.2, 175, 0.36, { lean: 0.1 }),
        k(0.55, 150, 0.4, { lean: 0.08 }),
        k(1, 60, 0.5, { lean: 0.2 }),
        k(2, -40, 0.52, { lean: 0.28 }),
        k(2.3, -70, 0.42, { lean: 0.3 }),
        k(2.75, -55, 0.36, { lean: 0.15 }),
      ],
    },
    // Out of a roll: dragged low behind, ripped up across the body.
    rollLight: {
      tilt: -32,
      keys: [
        k(0.4, 120, 0.32, { lean: 0.25 }),
        k(1, 70, 0.45, { lean: 0.15 }),
        k(2, -40, 0.55, { lean: -0.02 }),
        k(2.35, -90, 0.42, { lean: -0.08 }),
        k(2.75, -70, 0.36),
      ],
    },
    // From the air: over the head and straight down.
    jumpLight: {
      tilt: 90, pivot: [-0.05, 1.42, 0.05], k: 0.6,
      keys: [
        k(0.45, 160, 0.42, { lean: -0.12 }),
        k(1, 60, 0.48, { lean: 0.1 }),
        k(2, -28, 0.5, { lean: 0.32 }),
        k(2.3, -36, 0.46, { lean: 0.36 }),
        k(2.75, -28, 0.42, { lean: 0.2 }),
      ],
    },
    // From the air: point down, driven into the ground with the full weight.
    jumpHeavy: {
      tilt: 90, pivot: [-0.05, 1.42, 0.05], side: [1, 0, 0],
      keys: [
        k(0.5, -62, 0.5, { h: 62, lean: -0.1 }),
        k(1, -68, 0.55, { h: 15, lean: 0.25 }),
        k(2, -76, 0.55, { h: -22, lean: 0.4 }),
        k(2.4, -76, 0.53, { h: -25, lean: 0.42 }),
        k(2.8, -55, 0.48, { h: -10, lean: 0.2 }),
      ],
    },
  },

  // ── Moonless Katana: two-handed kenjutsu, tight wind-ups, cuts that stop back on guard ──────
  katana: {
    defaults: { left: TWO_KT, pivot: [-0.06, 1.3, 0.12], k: 0.5 },
    // Kesa-giri: from up on the left shoulder down across, back to a forward guard.
    light1: {
      tilt: 22, pitch: -6,
      keys: [
        k(0.55, 115, 0.3, { lean: -0.02 }),
        k(1, 45, 0.48),
        k(2, -55, 0.5, { lean: 0.08 }),
        k(2.3, -85, 0.42, { lean: 0.08 }),
        k(2.75, -20, 0.42, { lean: 0.03 }),
        k(3, -5, 0.42),
      ],
    },
    // Gyaku kesa: rising from low on the left up past the right shoulder.
    light2: {
      tilt: -35,
      keys: [
        k(0.5, 110, 0.3, { lean: 0.08 }),
        k(1, 65, 0.45),
        k(2, -60, 0.5, { lean: -0.02 }),
        k(2.3, -95, 0.4, { lean: -0.05 }),
        k(2.8, -30, 0.42),
        k(3, -10, 0.42),
      ],
    },
    // Shomen: raised over the head, cut straight down, stopped at chest height.
    light3: {
      tilt: 95, pivot: [-0.06, 1.4, 0.1], k: 0.6,
      keys: [
        k(0.6, 150, 0.4, { lean: -0.08 }),
        k(1, 62, 0.5, { lean: 0.04 }),
        k(2, -18, 0.55, { lean: 0.15 }),
        k(2.3, -30, 0.5, { lean: 0.18 }),
        k(2.8, -10, 0.45, { lean: 0.06 }),
      ],
    },
    // Tsuki: drawn back to the hip, driven straight through with both hands.
    heavy: {
      tilt: 90, pitch: -4, pivot: [-0.06, 1.3, 0.05], k: 1, side: [0, -1, 0], twist: 0,
      keys: [
        k(0.45, 12, 0.12, { o: [0, -0.12, 0], tw: -0.1, lean: -0.05 }),
        k(0.85, 8, 0.08, { o: [0, -0.1, 0], tw: -0.15, lean: -0.06 }),
        k(1, 2, 0.4, { tw: 0.1, lean: 0.12 }),
        k(2, -2, 0.66, { tw: 0.25, lean: 0.22 }),
        k(2.4, -2, 0.64, { tw: 0.25, lean: 0.22 }),
        k(2.9, 0, 0.4),
      ],
    },
    // Wide flat cut from fully wound round to the left.
    comboHeavy: {
      tilt: 0, pitch: -10,
      keys: [
        k(0.6, 160, 0.28, { tw: 0.1 }),
        k(1, 65, 0.48),
        k(2, -65, 0.55, { lean: 0.1 }),
        k(2.35, -130, 0.4, { lean: 0.12 }),
        k(2.8, -60, 0.4),
        k(3, -20, 0.42),
      ],
    },
    // Dash-through draw cut: blade low at the left hip as if sheathed, drawn flat across in one
    // hand, finishing arm out to the right, off arm swept back.
    sprintLight: {
      tilt: 8, pitch: -8, pivot: [-0.15, 1.3, 0.05], k: 0.65, left: ARM_TRAIL,
      keys: [
        k(0.3, 172, 0.2, { o: [0.1, -0.3, 0.1], lean: 0.35 }),
        k(0.85, 160, 0.25, { o: [0.08, -0.22, 0.1], lean: 0.35 }),
        k(1, 90, 0.4, { o: [0, -0.1, 0.05], lean: 0.3 }),
        k(2, -60, 0.62, { lean: 0.25 }),
        k(2.4, -105, 0.6, { lean: 0.22 }),
        k(2.85, -80, 0.5, { lean: 0.12 }),
      ],
    },
    // Out of a roll: a rising cut.
    rollLight: {
      tilt: -40,
      keys: [
        k(0.45, 100, 0.32, { lean: 0.25 }),
        k(1, 45, 0.45, { lean: 0.1 }),
        k(2, -50, 0.52),
        k(2.3, -90, 0.42, { lean: -0.05 }),
        k(2.8, -20, 0.42),
      ],
    },
    jumpLight: {
      tilt: 95, pivot: [-0.06, 1.4, 0.1], k: 0.6,
      keys: [
        k(0.5, 155, 0.42, { lean: -0.1 }),
        k(1, 60, 0.5),
        k(2, -25, 0.55, { lean: 0.25 }),
        k(2.3, -35, 0.5, { lean: 0.28 }),
        k(2.8, -10, 0.45),
      ],
    },
    // Plunge: point down, both hands over the head, driven down on landing.
    jumpHeavy: {
      tilt: 90, side: [1, 0, 0],
      keys: [
        k(0.5, -58, 0.48, { h: 62, lean: -0.08 }),
        k(1, -64, 0.52, { h: 15, lean: 0.2 }),
        k(2, -72, 0.55, { h: -22, lean: 0.38 }),
        k(2.4, -72, 0.53, { h: -25, lean: 0.4 }),
        k(2.85, -35, 0.45, { h: -5 }),
      ],
    },
  },

  // ── Thornveil Rapier: one hand, the point always on the line; jabs from the wrist, lunges from
  // the whole body with the off arm thrown back ─────────────────────────────────────────────────
  rapier: {
    defaults: { left: BEHIND, pivot: [-0.2, 1.42, 0], k: 1, tilt: 90, side: [1, 0, 0], twist: 0 },
    // Jab: barely drawn back, snapped out to full extension, recovered straight to guard.
    light1: {
      keys: [
        k(0.5, 14, 0.42, { h: -22, tw: 0.35 }),
        k(1, 4, 0.62, { h: -8, tw: 0.45, lean: 0.05 }),
        k(2, -2, 0.8, { h: -2, tw: 0.55, lean: 0.1 }),
        k(2.35, -2, 0.78, { h: -3, tw: 0.55, lean: 0.1 }),
        GARDE(),
      ],
    },
    // Disengage: the point circles under the opponent's blade and jabs at a lower line.
    light2: {
      yaw: -6, pitch: -6,
      keys: [
        k(0.4, 30, 0.42, { h: -15, tw: 0.3 }),
        k(0.8, -12, 0.45, { h: -25, tw: 0.35 }),
        k(1, -8, 0.62, { h: -15, tw: 0.45, lean: 0.06 }),
        k(2, -6, 0.8, { h: -8, tw: 0.55, lean: 0.12 }),
        k(2.35, -6, 0.78, { h: -8, tw: 0.55, lean: 0.12 }),
        GARDE(),
      ],
    },
    // Tip cut: a flick of the wrist across the front, not a hack.
    light3: {
      tilt: 15, pitch: -5, pivot: [-0.2, 1.42, 0.05], k: 0.45, side: null,
      keys: [
        k(0.55, 95, 0.45, { tw: 0.15 }),
        k(1, 45, 0.6, { tw: 0.25 }),
        k(2, -50, 0.68, { tw: 0.4, lean: 0.05 }),
        k(2.3, -80, 0.6, { tw: 0.4 }),
        k(2.9, 5, 0.52, { tw: 0.32 }),
        GARDE(),
      ],
    },
    // Full lunge: coiled, then everything in a line — arm, blade, and the off arm thrown back.
    heavy: {
      left2: ARM_BACK,
      keys: [
        k(0.45, 22, 0.32, { h: -10, tw: 0.2, lean: -0.06 }),
        k(0.8, 18, 0.3, { h: -8, tw: 0.22, lean: -0.08 }),
        k(1, 3, 0.65, { h: -4, tw: 0.5, lean: 0.1, l2: 1 }),
        k(2, -3, 0.85, { h: -2, tw: 0.62, lean: 0.2, l2: 1 }),
        k(2.5, -3, 0.83, { h: -2, tw: 0.62, lean: 0.2, l2: 1 }),
        GARDE(),
      ],
    },
    // Flèche: the arm goes out first and the body follows it in.
    comboHeavy: {
      left2: ARM_BACK,
      keys: [
        k(0.5, 15, 0.45, { h: -12, tw: 0.3, lean: 0.15, l2: 0.5 }),
        k(1, 0, 0.72, { h: -4, tw: 0.5, lean: 0.3, l2: 1 }),
        k(2, -4, 0.85, { h: -3, tw: 0.55, lean: 0.32, l2: 1 }),
        k(2.5, -4, 0.82, { h: -3, tw: 0.5, lean: 0.3, l2: 1 }),
        GARDE(),
      ],
    },
    sprintLight: {
      pitch: -4, left2: ARM_BACK,
      keys: [
        k(0.45, 10, 0.4, { h: -20, tw: 0.25, lean: 0.25, l2: 1 }),
        k(1, 0, 0.7, { h: -6, tw: 0.5, lean: 0.3, l2: 1 }),
        k(2, -4, 0.85, { h: -4, tw: 0.55, lean: 0.3, l2: 1 }),
        k(2.5, -4, 0.82, { h: -4, tw: 0.5, lean: 0.25, l2: 1 }),
        GARDE(),
      ],
    },
    // Out of a roll: a rising thrust from the hip.
    rollLight: {
      keys: [
        k(0.4, 20, 0.35, { h: -40, tw: 0.2, lean: 0.15 }),
        k(1, 8, 0.65, { h: -15, tw: 0.45 }),
        k(2, 6, 0.82, { h: -5, tw: 0.55, lean: 0.05 }),
        k(2.4, 6, 0.8, { h: -5, tw: 0.55 }),
        GARDE(),
      ],
    },
    // From the air: thrust down at the opponent, off arm out for balance.
    jumpLight: {
      left: ARM_OUT,
      keys: [
        k(0.5, 5, 0.4, { h: 10, tw: 0.3, lean: -0.05 }),
        k(1, -22, 0.65, { h: -5, tw: 0.45, lean: 0.15 }),
        k(2, -30, 0.8, { h: -12, tw: 0.5, lean: 0.22 }),
        k(2.4, -30, 0.78, { h: -12, tw: 0.5, lean: 0.22 }),
        GARDE(),
      ],
    },
    jumpHeavy: {
      left: ARM_OUT,
      keys: [
        k(0.5, -40, 0.45, { h: 45, tw: 0.2, lean: -0.08 }),
        k(1, -55, 0.6, { h: 5, tw: 0.35, lean: 0.2 }),
        k(2, -62, 0.75, { h: -20, tw: 0.4, lean: 0.32 }),
        k(2.4, -62, 0.73, { h: -20, tw: 0.4, lean: 0.32 }),
        GARDE(),
      ],
    },
  },
};

/** The swing for an attack, with the weapon's defaults filled in (or null: the clip plays). */
export function swingFor(weaponId, attackName) {
  const W = SWINGS[weaponId];
  const s = W?.[attackName];
  if (!s || attackName === 'defaults') return null;
  if (!s.compiled) {
    Object.assign(s, { ...W.defaults, ...s }); // per-attack fields win
    s.compiled = true;
  }
  return s;
}

// ── Sampling ──────────────────────────────────────────────────────────────────────────────────
const CHANNELS = ['th', 'h', 'r', 'ox', 'oy', 'oz', 'tw', 'lean', 'l2'];

/** Key times in ticks and channel values for one attack's frame data (cached per def). */
function track(swing, def) {
  swing.tracks ??= new Map();
  let T = swing.tracks.get(def);
  if (T) return T;
  const { startup: S, active: A, recovery: R } = def;
  const tick = (u) => (u <= 1 ? u * S : u <= 2 ? S + (u - 1) * A : S + A + (u - 2) * R);
  const kk = swing.k ?? 0.55;
  T = {
    t: swing.keys.map((key) => tick(key.u)),
    v: swing.keys.map((key) => [
      key.th, key.h ?? key.th * kk, key.r,
      key.o?.[0] ?? 0, key.o?.[1] ?? 0, key.o?.[2] ?? 0,
      key.tw ?? 0, key.lean ?? 0, key.l2 ?? 0,
    ]),
    end: S + A + R,
    // Strike direction: which way the blade turns through the active ticks (the edge leads).
    sign: Math.sign(valueAt(swing.keys, tick, 2) - valueAt(swing.keys, tick, 1)) || -1,
  };
  T.m = tangents(T.t, T.v);
  swing.tracks.set(def, T);
  return T;
}

/** Blade angle (th) at timeline position u, linearly — only used for the strike direction. */
function valueAt(keys, tick, u) {
  let a = keys[0];
  let b = keys[keys.length - 1];
  for (let i = 0; i < keys.length - 1; i++) {
    if (keys[i].u <= u && keys[i + 1].u >= u) {
      a = keys[i];
      b = keys[i + 1];
      break;
    }
  }
  const s = b.u === a.u ? 0 : (u - a.u) / (b.u - a.u);
  return a.th + (b.th - a.th) * Math.min(1, Math.max(0, s));
}

/** Monotone cubic (Fritsch–Butland) tangents per key and channel. */
function tangents(t, v) {
  const n = t.length;
  const m = v.map((row) => row.map(() => 0));
  for (let c = 0; c < CHANNELS.length; c++) {
    for (let i = 1; i < n - 1; i++) {
      const h0 = t[i] - t[i - 1];
      const h1 = t[i + 1] - t[i];
      const d0 = (v[i][c] - v[i - 1][c]) / h0;
      const d1 = (v[i + 1][c] - v[i][c]) / h1;
      if (d0 * d1 <= 0) continue; // an extreme (or flat): smooth stop
      m[i][c] = (3 * (h0 + h1)) / ((2 * h1 + h0) / d0 + (h1 + 2 * h0) / d1);
    }
  }
  return m;
}

/** Channel values at tick t (held before the first key and after the last). */
function sample(T, t, out) {
  const { t: ts, v, m } = T;
  const n = ts.length;
  if (t <= ts[0] || n === 1) return copy(out, v[0]);
  if (t >= ts[n - 1]) return copy(out, v[n - 1]);
  let i = 0;
  while (t > ts[i + 1]) i++;
  const h = ts[i + 1] - ts[i];
  const s = (t - ts[i]) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  for (let c = 0; c < CHANNELS.length; c++) {
    out[c] = h00 * v[i][c] + h10 * h * m[i][c] + h01 * v[i + 1][c] + h11 * h * m[i + 1][c];
  }
  return out;
}
function copy(out, row) {
  for (let c = 0; c < row.length; c++) out[c] = row[c];
  return out;
}

const _vals = new Array(CHANNELS.length).fill(0);
const _f = new THREE.Vector3();
const _a = new THREE.Vector3();
const _y = new THREE.Vector3();
const _x = new THREE.Vector3();
const _z = new THREE.Vector3();
const _m = new THREE.Matrix4();
const UP = new THREE.Vector3(0, 1, 0);
const SHOULDER = new THREE.Vector3(-0.236, 1.45, 0);

/**
 * The swing's pose at tick t of the attack, in metres in model space:
 *   out.g grip, out.q weapon orientation, out.p elbow pole, out.lean / out.twist, out.l2, out.u.
 * `charge` (0..1) adds a little extra wind-up and a tremor while a heavy is held.
 */
export function swingPose(swing, def, t, charge, time, out) {
  const T = track(swing, def);
  const v = sample(T, t, _vals);
  let [th, h, r] = v;
  if (charge > 0) {
    th += charge * 10 + Math.sin(time * 47) * 0.8 * charge;
    r += Math.sin(time * 31) * 0.004 * charge;
  }
  // The swing plane: forward axis f (pitched, turned) and the in-plane axis a toward `tilt`.
  const pitch = (swing.pitch ?? 0) * DEG;
  const yaw = (swing.yaw ?? 0) * DEG;
  const tilt = (swing.tilt ?? 0) * DEG;
  _f.set(0, Math.sin(pitch), Math.cos(pitch)).applyAxisAngle(UP, yaw);
  _a.set(Math.cos(tilt), Math.sin(tilt), 0).applyAxisAngle(UP, yaw);
  _a.addScaledVector(_f, -_f.dot(_a)).normalize();
  const tr = th * DEG;
  const hr = h * DEG;
  // Blade direction, and its edge leading the strike (or a fixed side for thrusts and plunges).
  _y.copy(_f).multiplyScalar(Math.cos(tr)).addScaledVector(_a, Math.sin(tr));
  if (swing.side) _x.fromArray(swing.side);
  else _x.copy(_f).multiplyScalar(-Math.sin(tr) * T.sign).addScaledVector(_a, Math.cos(tr) * T.sign);
  _x.addScaledVector(_y, -_x.dot(_y));
  if (_x.lengthSq() < 1e-6) _x.set(1, 0, 0).addScaledVector(_y, -_y.x);
  _x.normalize();
  _z.crossVectors(_x, _y);
  out.q.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
  // Hands: around the pivot, trailing the blade.
  out.g.fromArray(swing.pivot)
    .addScaledVector(_f, Math.cos(hr) * r)
    .addScaledVector(_a, Math.sin(hr) * r);
  out.g.x += v[3];
  out.g.y += v[4];
  out.g.z += v[5];
  // The torso turns after the hands; the elbow rises with them.
  const turn = swing.twist ?? 0.6;
  out.twist = Math.max(-0.95, Math.min(0.95, turn * Math.atan2(out.g.x + 0.05, Math.max(0.2, out.g.z)))) + v[6];
  out.lean = v[7];
  out.l2 = Math.min(1, Math.max(0, v[8]));
  const lift = 1.2 * Math.min(0.6, Math.max(0, out.g.y - 1.3));
  out.p.set(SHOULDER.x - 0.5, SHOULDER.y - 0.5 + lift, SHOULDER.z - 0.15);
  // Timeline position (for the hand-back to the clip at the end of recovery).
  const { startup: S, active: A } = def;
  out.u = t <= S ? t / S : t <= S + A ? 1 + (t - S) / A : 2 + (t - S - A) / def.recovery;
  return out;
}

/** Leg clip for an attack: the swing may ask for a different one than the sim's anim. */
export function legsFor(weaponId, attackName, def) {
  return swingFor(weaponId, attackName)?.legs ?? def.anim;
}
