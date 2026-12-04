// All gameplay and presentation tuning lives here. No magic numbers in logic files.
// Frame data is in simulation ticks (60 per second) so it is identical on every machine.

export const CONFIG = {
  sim: {
    tickRate: 60, // fixed simulation ticks per second (shared by host + clients later)
  },

  player: {
    radius: 0.4,        // collision radius (m)
    height: 1.85,       // visual model height (m)
    runSpeed: 4.6,      // default movement speed (m/s)
    walkSpeed: 1.8,     // walk toggle speed (m/s)
    sprintSpeed: 6.8,   // hold Space while moving (m/s)
    accel: 34,          // m/s² toward target velocity while input held
    decel: 40,          // m/s² toward zero when input released
    turnSpeed: 13,      // rad/s body rotation toward movement direction
    lockTurnSpeed: 11,  // rad/s body rotation toward the lock-on target
  },

  match: {
    bestOfOptions: [1, 3, 5],
    defaultBestOf: 3, // best of 3 rounds: first to 2 wins
    // Round flow (seconds; converted to ticks in sim/match.js)
    roundTimeSec: 90,    // timer runs out → more health % wins the round (equal = draw)
    introSec: 2.2,       // "ROUND N" … "FIGHT" — fighters can't act
    firstRoundExtraSec: 2.5, // round 1 only: time to click "Fight" and grab the mouse
    fightCallSec: 0.8,   // last part of the intro shows "FIGHT"
    roundEndSec: 3.5,    // after a KO / time-out, before the next round
  },

  net: {
    // STUN lets two browsers find each other through most home routers.
    // Strict/corporate NATs may need a TURN relay: add one here, e.g.
    // { urls: 'turn:your.server:3478', username: '…', credential: '…' }
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ],
    connectTimeoutMs: 12000,

    // Rollback netcode (see js/net/rollback.js)
    inputDelay: 2,         // frames your own input is delayed (fewer rollbacks; 2 = 33 ms)
    maxRollback: 12,       // frames we may run ahead of the opponent's inputs before waiting
    snapshotInterval: 30,  // host sends its authoritative state every N confirmed frames
    correctionSmoothing: 14, // how fast rollback position corrections blend out (1/s)
    waitingBannerMs: 700,  // show "waiting for opponent" after this much silence/stall

    // Testing aid: simulated network conditions on the game channel, e.g. ?lag=80&jitter=20&loss=0.05
    simulate: { latencyMs: 0, jitterMs: 0, loss: 0 },
  },

  fighter: {
    maxHealth: 1000,
    heavyStaggerPoise: 80, // hits with at least this poise damage use the big hit reaction
    loadout: ['greatsword', 'katana'], // starting weapon per player slot (1/2 and M swap in testing)
  },

  stamina: {
    max: 100,
    regenPerSec: 45,
    regenDelayTicks: 30,   // pause after spending stamina before it refills
    sprintDrainPerSec: 16,
  },

  dodge: {
    tapTicks: 14,     // Space released within this many ticks → dodge; held longer → sprint
    bufferTicks: 12,  // a dodge pressed this early during recovery still comes out
    // Roll: Space tap with a direction.
    roll: {
      durationTicks: 38,   // total action length (0.63 s)
      moveTicks: 24,       // travel happens in the first 0.4 s (fast start, ease out)
      distance: 3.4,       // metres travelled
      iframeStart: 2,      // invulnerable from tick 2 …
      iframeEnd: 21,       // … until tick 21 (19 ticks ≈ 0.32 s of i-frames)
      cancelFromTick: 30,  // earliest tick another dodge can be chained
      attackCancelFromTick: 22, // earliest tick an attack can come out of the roll (roll punish)
      staminaCost: 16,
      animTicks: 30,       // animation is stretched over this many ticks
    },
    // Backstep: Space tap with no direction.
    backstep: {
      durationTicks: 26,
      moveTicks: 14,
      distance: 1.7,
      iframeStart: 1,
      iframeEnd: 9,
      cancelFromTick: 20,
      attackCancelFromTick: 14,
      staminaCost: 12,
      animTicks: 18,
    },
  },

  // Jump: keeps the run/sprint momentum it started with (no air control).
  // No i-frames: a jump is mobility, not a dodge. Rolls/attacks pressed in the air
  // come out on landing (buffered).
  jump: {
    takeoffTicks: 5,     // crouch before leaving the ground
    airTicks: 32,        // time in the air (0.53 s)
    landTicks: 12,       // landing recovery
    landCancelTicks: 4,  // rolls/attacks allowed this many ticks after touching down
    height: 0.9,         // peak height (m)
    staminaCost: 14,
  },

  lockOn: {
    range: 18,        // max distance to acquire a target
    breakRange: 24,   // lock releases beyond this distance
    maxAngle: 1.25,   // radians from camera forward to acquire a target
  },

  camera: {
    fov: 58,
    distance: 4.6,          // ideal distance behind the shoulder pivot
    pivotHeight: 1.6,       // look-at height above the feet
    shoulderOffset: 0.38,   // pushes the character slightly left of center
    sensitivity: 0.0022,    // radians per mouse pixel
    invertY: false,
    pitchMin: -0.55,        // camera below pivot (looking up)
    pitchMax: 1.15,         // camera above pivot (looking down)
    initialPitch: 0.22,
    followSharpness: 16,    // horizontal pivot follow (higher = tighter)
    followSharpnessY: 9,    // vertical pivot follow
    collisionPadding: 0.25, // keep this far from walls
    minDistance: 0.5,
    zoomOutSharpness: 5,    // how quickly the camera recovers after a collision
    minHeight: 0.25,        // never dip below the floor
    lockSharpness: 9,       // how fast the camera swings to keep the target framed
    lockPitch: 0.2,
    lockPitchClose: 0.4,    // look down more when the opponent is very close
    lockCloseDistance: 2.5,
  },

  character: {
    model: 'assets/models/Knight.glb',
    tints: [
      { body: 0x8d8f9c, cape: 0x4a1a1c }, // player 1: blackened steel, blood-red cape
      { body: 0x8a7a66, cape: 0x1c2436 }, // player 2: tarnished bronze, midnight cape
    ],
    metalness: 0.35,
    roughness: 0.55,
    // Props baked into the KayKit model that we hide (custom weapons come in later batches).
    hiddenMeshes: /Shield|Sword|Offhand/i,
    weaponBone: 'handslot.r',
    clips: {
      idle: 'Idle',
      walk: 'Walking_A',
      run: 'Running_A',
      back: 'Walking_Backwards',
      strafeLeft: 'Running_Strafe_Left',
      strafeRight: 'Running_Strafe_Right',
      dodgeForward: 'Dodge_Forward',
      dodgeBackward: 'Dodge_Backward',
      dodgeLeft: 'Dodge_Left',
      dodgeRight: 'Dodge_Right',
      jump: 'Jump_Full_Short', // crouch → air → land; times below are its own key points (s)
      hitLight: 'Hit_A',
      hitHeavy: 'Hit_B',
      death: 'Death_A',
    },
    jumpClipTimes: { takeoff: 0.3, land: 0.62, end: 1.0 },
    fallSpeed: 6, // m/s the model drops when a jump is interrupted
    // Speed (m/s) at which each locomotion clip looks correct at timeScale 1.
    walkAnimSpeed: 1.9,
    runAnimSpeed: 5.2,
    strafeAnimSpeed: 4.6,
    backAnimSpeed: 1.6,
    blendSharpness: 12,
    actionBlendSharpness: 30, // fade in/out speed for one-shot actions (rolls)
  },

  graphics: {
    maxPixelRatio: 1.5,
    shadows: true,
    shadowMapSize: 2048,
    bloom: true,
    bloomStrength: 0.55,
    bloomRadius: 0.5,
    bloomThreshold: 0.82,
    exposure: 1.2,
    fogColor: 0x0d0f14,
    fogDensity: 0.03,
    environmentIntensity: 0.28,
  },
};

export const SIM_DT = 1 / CONFIG.sim.tickRate;
