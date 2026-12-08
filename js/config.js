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
    accel: 50,          // m/s² toward target velocity while input held (full run in ~0.1 s)
    decel: 55,          // m/s² toward zero when input released
    turnSpeed: 16,      // rad/s body rotation toward movement direction
    lockTurnSpeed: 13,  // rad/s body rotation toward the lock-on target
    exitSpeedFrac: 0.8, // leaving a roll/attack/jump with a direction held starts at this × full speed
  },

  match: {
    bestOfOptions: [1, 3, 5],
    defaultBestOf: 3, // best of 3 rounds: first to 2 wins
    // Round flow (seconds; converted to ticks in sim/match.js)
    roundTimeSec: 120,   // timer runs out → more health % wins the round (equal = draw)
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
    maxHealth: 1600,
    heavyStaggerPoise: 80, // hits with at least this poise damage use the big hit reaction
    loadout: ['greatsword', 'katana'], // starting weapon per player slot (1/2/3 and M swap in training)
  },

  stamina: {
    max: 130,              // a full exchange (string + roll out) without running dry
    regenPerSec: 60,
    regenDelayTicks: 22,   // pause after spending stamina before it refills
    sprintDrainPerSec: 12, // walking and running are free; only sprinting drains
  },

  // Stance (poise): every unblocked hit adds its poise damage (× the weapon's stanceMul); at max
  // the stance breaks — a long stagger that opens the victim to a finisher. Refills after a pause.
  stance: {
    max: 210,
    regenDelayTicks: 90,
    regenPerSec: 45,
    breakTicks: 72,
    breakHitstopExtra: 4,
    counterMul: 1.25,  // counter hits (catching a swing) hit the stance harder
  },

  combat: {
    counterDamageMul: 1.15, // hitting a fighter mid-attack (weapons may override: counterMul)
  },

  dodge: {
    tapTicks: 14,     // Space released within this many ticks → dodge; held longer → sprint
    bufferTicks: 16,  // an action pressed this early during recovery still comes out
    // Roll: Space tap with a direction.
    roll: {
      durationTicks: 38,   // total action length (0.63 s)
      moveTicks: 24,       // travel happens in the first 0.4 s (fast start, ease out)
      distance: 3.4,       // metres travelled
      iframeStart: 1,      // invulnerable from tick 1 …
      iframeEnd: 24,       // … until tick 24: covers the whole slide (23 ticks ≈ 0.38 s)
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
      iframeEnd: 12,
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
    airAttackFrom: 2,    // ticks after leaving the ground before a jump attack is possible
    airAttackLeft: 6,    // …and at least this many air ticks must remain (else it comes out on landing)
  },

  // Guard / deflect (right mouse). Raising the guard opens a short PERFECT window:
  // a hit inside it is deflected — no damage, and the attacker recoils long enough to be punished.
  // A hit outside it is blocked: reduced damage, and it drains guard poise; at 0 the guard breaks
  // into a long stun. Mashing the button shrinks the window.
  guard: {
    perfectTicks: 10,         // deflect window after raising the guard (0.17 s)
    spamPerfectTicks: 4,      // window if the guard was raised again within spamTicks
    spamTicks: 30,
    minTicks: 12,             // a tap keeps the guard up this long (a tap = a deflect attempt)
    arcDeg: 80,               // blocks hits within ±80° of facing; hits from behind land normally
    moveSpeed: 2.0,           // m/s while guarding
    chipDamageMul: 0.3,       // blocked hits deal 30 % damage
    poiseMax: 120,            // guard poise; blocked hits drain it by their poise damage
    poiseRegenDelayTicks: 60,
    poiseRegenPerSec: 35,
    blockstunMul: 0.5,        // blockstun = attack's staggerTicks × this
    knockbackMul: 0.6,
    deflectRecoverTicks: 6,   // defender's tiny recovery after a perfect deflect
    deflectStunTicks: 44,     // attacker recoil after being deflected …
    deflectStunHeavyExtra: 14, // … longer for heavy / jump attacks (bigger commitment)
    deflectHitstopTicks: 6,
    guardBreakTicks: 72,      // stun when guard poise runs out
    staminaRegenMul: 0.5,     // stamina refills at half speed while guarding
  },

  lockOn: {
    range: 22,        // max distance to acquire a target
    breakRange: 30,   // lock releases beyond this distance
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
    model: 'assets/models/Knight.glb',        // animated skeleton (its own meshes are hidden)
    armour: 'assets/models/Aeldric.glb', // armoured knight (helm included) skinned onto that skeleton
    // Player colours (capes, scarves, plumes, cords), so two knights are easy to tell apart,
    // and a tint on the armour (player 2's steel is a little warmer).
    playerCloth: [0x8a141c, 0x1f4690],
    playerPlate: [0xffffff, 0xeee2d0],
    // Adult skeleton: multipliers on the source rig's bone offsets (the KayKit rig is a chibi).
    // thigh/shin: upper/lower leg length; arm: shoulder width and every arm segment (one factor
    // keeps two-handed grips together); spine/chest/neck: torso segments.
    skeleton: { thigh: 2.64, shin: 3.45, hipWidth: 0.85, spine: 1.0, chest: 1.15, neck: 1.25, arm: 1.45 },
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
      jump: 'Jump_Full_Short',
      guard: 'Blocking',       // upper body only, layered over walking
      blockHit: 'Block_Hit',
      deflect: 'Block_Attack',
      knockdown: 'Death_A',    // thrown down by a finisher …
      getUp: 'Lie_StandUp',    // … and back up // crouch → air → land; times below are its own key points (s)
      hitLight: 'Hit_A',
      hitHeavy: 'Hit_B',
      death: 'Death_A',
    },
    jumpClipTimes: { takeoff: 0.3, land: 0.62, end: 1.0 },
    knockdown: { fallTicks: 20, lieTicks: 8, getUpFrom: 0.15 }, // finisher victim (getUpFrom: skip the clip's start)
    fallSpeed: 6, // m/s the model drops when a jump is interrupted
    // Speed (m/s) at which each locomotion clip looks correct at timeScale 1.
    walkAnimSpeed: 1.9,
    runAnimSpeed: 5.2,
    strafeAnimSpeed: 4.6,
    backAnimSpeed: 1.6,
    blendSharpness: 12,
    actionBlendSharpness: 30, // fade in/out speed for one-shot actions (rolls)
    guardBlendSharpness: 28,  // how fast the guard pose comes up / goes down
  },

  graphics: {
    maxPixelRatio: 1.5,
    shadows: true,
    shadowMapSize: 2048,
    bloom: true,
    bloomStrength: 0.55,
    bloomRadius: 0.5,
    bloomThreshold: 0.82,
    msaa: 4,                // multisample anti-aliasing of the scene render
    exposure: 1.45,         // ACES filmic tone mapping
    fogColor: 0x1b1f2b,     // matches the sky's horizon
    fogNear: 30,
    fogFar: 150,
    environmentIntensity: 1.0,
    // Final colour grade (js/view/grading.js); set to null to turn it off.
    grading: { saturation: 0.86, redKeep: 0.75, contrast: 0.1, vignette: 0.28, grain: 0.035 },
  },
  // Phones and tablets: overrides for the graphics above. The resolution also drops on its own
  // (down to minPixelRatio) when the frame rate can't keep up.
  graphicsTouch: {
    maxPixelRatio: 1.25,
    minPixelRatio: 0.7,
    shadowMapSize: 1024,
    bloom: false,
    msaa: 2,
  },
};

export const SIM_DT = 1 / CONFIG.sim.tickRate;
