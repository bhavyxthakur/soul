// Weapon definitions — pure data. Combat logic never hardcodes weapon numbers.
// All timings are in simulation ticks (60/s). Run `node tools/balance.mjs` after
// changing anything here to see frame advantage, punish windows and DPS.
//
// Attack names: light1… (light combo), heavy, comboHeavy (heavy pressed during a light
// combo: a faster, uncharged ender), sprintLight (light while sprinting),
// rollLight (light out of a roll/backstep), jumpLight / jumpHeavy (in the air).
//
// Weapon fields
//   mobility: { speedMul, rollDistanceMul }   movement / roll distance multipliers
//   idleClip                                  stance animation while standing
//   trailColor                                swing trail tint (presentation)
//   counterMul                                damage × when hitting a fighter mid-attack
//                                             (default CONFIG.combat.counterDamageMul)
//   stanceMul                                 poise damage × dealt to the victim's stance (default 1)
//   guardPoiseMul                             poise damage × dealt to a raised guard (default 1)
//
// Attack fields
//   startup / active / recovery   frame data (ticks)
//   damage, poiseDamage           health damage and stagger power
//   staminaCost
//   staggerTicks                  how long a staggered victim is stunned
//   knockback                     metres the victim slides on hit
//   hitstopTicks                  both fighters freeze briefly on impact (weight)
//   reach, innerRadius            hit sector radius from attacker centre (m)
//   arc: [startDeg, endDeg]       blade sweep relative to facing (+ = left, - = right),
//                                 swept evenly across the active ticks
//   lunge: { distance, from, to } forward step during the attack
//   trackingTicks, trackingSpeed  how long / fast the attacker can turn toward a locked target
//   hyperArmor: { from, to, poise } poise that absorbs hits in that window (no stagger)
//   comboFrom                     earliest tick the next attack can start (buffered input)
//   dodgeCancelFrom               earliest tick a dodge can cancel recovery
//   next                          attack that a follow-up light press chains into
//   charge: { holdTick, maxTicks, damageMul, poiseMul }  hold heavy to charge (heavy only)
//   air                           jump attack: starts in the air and slams down by the first active tick
//   anim: { clip, contact: [start, end] }
//
// Finisher (per weapon): a light/heavy press next to an opponent whose guard is broken.
// Both fighters are locked into it (invulnerable); damage lands on impactTick.
//   range, arcDeg                 how close / how much in front the victim must be
//   totalTicks, impactTick        attacker's length / damage tick
//   moveFrom, moveTo, endOffset   travel: ends `endOffset` m past the victim (+) or short of it (−)
//   jump: { from, to, height }    optional airborne arc;  flip: { from, to } optional front flip
//   spin: { from, to }            optional pirouette (presentation only)
//   victimExtraTicks              the victim gets up this long after the attacker recovers
//   damage, hitstopTicks, knockback, anim  presentation only: clip + seconds where the blade
//                                 is moving fastest (measured from the animation); the view
//                                 warps the clip so this aligns with the active ticks.

export const WEAPONS = {
  greatsword: {
    id: 'greatsword',
    name: 'Ashen Greatsword',
    description: 'A crude slab of iron too heavy for most. Slow, armored swings that crush through quick blows. Miss, and you will pay for it.',
    // Heavy, slow, huge reach. Hyper armor wins trades against fast pokes,
    // but long recovery leaves a punish window if it whiffs or gets rolled.
    mobility: { speedMul: 0.95, rollDistanceMul: 0.94 },
    guardPoiseMul: 1.15, // the slab batters guards down
    idleClip: '2H_Melee_Idle',
    trailColor: 0xffd9a0,
    // Front-flipping overhead cleave: leaps over the gap, flips once, and buries the blade.
    finisher: {
      name: 'Ashen Cleave',
      range: 2.9, arcDeg: 70,
      totalTicks: 92, impactTick: 40,
      moveFrom: 8, moveTo: 40, endOffset: -1.0,
      jump: { from: 10, to: 40, height: 1.7 },
      flip: { from: 12, to: 38 },
      victimExtraTicks: 16,
      damage: 300, hitstopTicks: 12, knockback: 1.2,
      anim: { clip: '2H_Melee_Attack_Chop', contact: [0.72, 0.87] },
    },
    attacks: {
      light1: {
        startup: 28, active: 6, recovery: 38,
        damage: 150, poiseDamage: 55, staminaCost: 22,
        staggerTicks: 34, knockback: 0.45, hitstopTicks: 6,
        reach: 2.75, innerRadius: 0.2, arc: [80, -45],
        lunge: { distance: 0.7, from: 8, to: 32 },
        trackingTicks: 20, trackingSpeed: 4.5,
        hyperArmor: { from: 12, to: 34, poise: 45 },
        comboFrom: 50, dodgeCancelFrom: 64,
        next: 'light2',
        anim: { clip: '2H_Melee_Attack_Slice', contact: [0.36, 0.44] },
      },
      light2: {
        startup: 25, active: 6, recovery: 38,
        damage: 160, poiseDamage: 60, staminaCost: 22,
        staggerTicks: 36, knockback: 0.5, hitstopTicks: 6,
        reach: 2.75, innerRadius: 0.2, arc: [80, -45],
        lunge: { distance: 0.8, from: 6, to: 30 },
        trackingTicks: 18, trackingSpeed: 4.5,
        hyperArmor: { from: 10, to: 31, poise: 45 },
        comboFrom: 49, dodgeCancelFrom: 62,
        next: 'light1',
        anim: { clip: '2H_Melee_Attack_Slice', contact: [0.36, 0.44] },
      },
      heavy: {
        startup: 44, active: 7, recovery: 44,
        damage: 240, poiseDamage: 95, staminaCost: 34,
        staggerTicks: 50, knockback: 0.9, hitstopTicks: 9,
        reach: 2.9, innerRadius: 0.2, arc: [35, -30],
        lunge: { distance: 1.0, from: 20, to: 48 },
        trackingTicks: 30, trackingSpeed: 3.5,
        hyperArmor: { from: 10, to: 51, poise: 75 },
        // Late roll-cancel: a rolled-through heavy is punishable even by another greatsword.
        comboFrom: 76, dodgeCancelFrom: 91,
        next: 'light1',
        charge: { holdTick: 26, maxTicks: 40, damageMul: 1.45, poiseMul: 1.4 },
        anim: { clip: '2H_Melee_Attack_Chop', contact: [0.72, 0.87] },
      },
      // Combo ender (heavy during a light string): a wide spinning cleave.
      comboHeavy: {
        startup: 34, active: 8, recovery: 42,
        damage: 200, poiseDamage: 85, staminaCost: 30,
        staggerTicks: 46, knockback: 0.9, hitstopTicks: 8,
        reach: 2.85, innerRadius: 0.2, arc: [110, -110],
        lunge: { distance: 0.8, from: 10, to: 36 },
        trackingTicks: 20, trackingSpeed: 4,
        hyperArmor: { from: 8, to: 42, poise: 60 },
        comboFrom: 70, dodgeCancelFrom: 80,
        next: 'light1',
        anim: { clip: '2H_Melee_Attack_Spin', contact: [0.62, 0.95] },
      },
      // Running attack: long lunging slash.
      sprintLight: {
        startup: 24, active: 6, recovery: 40,
        damage: 160, poiseDamage: 70, staminaCost: 24,
        staggerTicks: 38, knockback: 0.6, hitstopTicks: 7,
        reach: 2.8, innerRadius: 0.2, arc: [60, -40],
        lunge: { distance: 2.2, from: 0, to: 30 },
        trackingTicks: 14, trackingSpeed: 4,
        hyperArmor: { from: 8, to: 30, poise: 45 },
        comboFrom: 52, dodgeCancelFrom: 64,
        next: 'light2',
        anim: { clip: '2H_Melee_Attack_Slice', contact: [0.36, 0.44] },
      },
      // Out of a roll: quicker than a normal light — the roll punish.
      rollLight: {
        startup: 22, active: 6, recovery: 36,
        damage: 130, poiseDamage: 50, staminaCost: 20,
        staggerTicks: 32, knockback: 0.45, hitstopTicks: 6,
        reach: 2.6, innerRadius: 0.2, arc: [70, -40],
        lunge: { distance: 1.0, from: 0, to: 24 },
        trackingTicks: 16, trackingSpeed: 4.5,
        hyperArmor: { from: 10, to: 28, poise: 40 },
        comboFrom: 48, dodgeCancelFrom: 60,
        next: 'light2',
        anim: { clip: '2H_Melee_Attack_Slice', contact: [0.36, 0.44] },
      },
      // Jump attacks: crushing overhead slams, huge poise damage (guard breakers).
      jumpLight: {
        air: true,
        startup: 20, active: 6, recovery: 40,
        damage: 175, poiseDamage: 90, staminaCost: 26,
        staggerTicks: 42, knockback: 0.7, hitstopTicks: 8,
        reach: 2.6, innerRadius: 0, arc: [25, -25],
        trackingTicks: 12, trackingSpeed: 4,
        hyperArmor: { from: 0, to: 26, poise: 60 },
        comboFrom: 56, dodgeCancelFrom: 66,
        next: 'light1',
        anim: { clip: '2H_Melee_Attack_Chop', contact: [0.72, 0.87] },
      },
      jumpHeavy: {
        air: true,
        startup: 26, active: 7, recovery: 48,
        damage: 260, poiseDamage: 130, staminaCost: 36,
        staggerTicks: 56, knockback: 1.0, hitstopTicks: 10,
        reach: 2.8, innerRadius: 0, arc: [30, -30],
        trackingTicks: 16, trackingSpeed: 3.5,
        hyperArmor: { from: 0, to: 33, poise: 90 },
        comboFrom: 70, dodgeCancelFrom: 81, // no dodge cancel: the slam is fully committed
        next: 'light1',
        anim: { clip: '2H_Melee_Attack_Chop', contact: [0.72, 0.87] },
      },
    },
  },

  katana: {
    id: 'katana',
    name: 'Moonless Katana',
    description: 'A slender curved blade honed to a moonless edge. Swift strikes and nimble footing, but no armor to hide behind.',
    // Fast, precise, mobile. No hyper armor: it must not trade with the greatsword —
    // it wins by punishing recovery and whiffs. Cheap swings, but a 3-hit string
    // still leaves the wielder rollable between hits and drains stamina.
    mobility: { speedMul: 1.05, rollDistanceMul: 1.0 },
    stanceMul: 1.1,
    idleClip: 'Idle',
    trailColor: 0xbfd8ff,
    // Sliding draw-cut: dashes low straight through the opponent and stops behind them.
    finisher: {
      name: 'Moonless Passage',
      range: 2.6, arcDeg: 70,
      totalTicks: 66, impactTick: 16,
      moveFrom: 6, moveTo: 22, endOffset: 1.6,
      victimExtraTicks: 16,
      damage: 240, hitstopTicks: 9, knockback: 0.6,
      anim: { clip: '1H_Melee_Attack_Slice_Horizontal', contact: [0.22, 0.31] },
    },
    attacks: {
      light1: {
        startup: 13, active: 5, recovery: 20,
        damage: 78, poiseDamage: 30, staminaCost: 13,
        staggerTicks: 24, knockback: 0.25, hitstopTicks: 3,
        reach: 2.05, innerRadius: 0.2, arc: [40, -50],
        lunge: { distance: 0.5, from: 3, to: 16 },
        trackingTicks: 10, trackingSpeed: 7,
        comboFrom: 27, dodgeCancelFrom: 28,
        next: 'light2',
        anim: { clip: '1H_Melee_Attack_Slice_Horizontal', contact: [0.22, 0.31] },
      },
      light2: {
        startup: 14, active: 5, recovery: 22,
        damage: 82, poiseDamage: 30, staminaCost: 13,
        staggerTicks: 24, knockback: 0.25, hitstopTicks: 3,
        reach: 2.05, innerRadius: 0.2, arc: [65, -60],
        lunge: { distance: 0.5, from: 3, to: 17 },
        trackingTicks: 10, trackingSpeed: 7,
        comboFrom: 28, dodgeCancelFrom: 30,
        next: 'light3',
        anim: { clip: '1H_Melee_Attack_Slice_Diagonal', contact: [0.36, 0.44] },
      },
      light3: {
        startup: 18, active: 5, recovery: 30,
        damage: 95, poiseDamage: 38, staminaCost: 15,
        staggerTicks: 28, knockback: 0.4, hitstopTicks: 4,
        reach: 2.15, innerRadius: 0.2, arc: [8, -38],
        lunge: { distance: 0.6, from: 4, to: 20 },
        trackingTicks: 12, trackingSpeed: 6,
        comboFrom: 44, dodgeCancelFrom: 51, // finisher: punishable if it whiffs
        next: 'light1',
        anim: { clip: '1H_Melee_Attack_Chop', contact: [0.52, 0.61] },
      },
      heavy: {
        startup: 26, active: 5, recovery: 38,
        damage: 135, poiseDamage: 60, staminaCost: 24,
        staggerTicks: 32, knockback: 0.6, hitstopTicks: 5,
        reach: 2.6, innerRadius: 0.2, arc: [8, -8],   // narrow thrust, long reach
        lunge: { distance: 1.3, from: 10, to: 30 },
        trackingTicks: 18, trackingSpeed: 5,
        comboFrom: 50, dodgeCancelFrom: 60, // lunging thrust: big commitment on whiff
        next: 'light1',
        charge: { holdTick: 16, maxTicks: 30, damageMul: 1.35, poiseMul: 1.3 },
        anim: { clip: '1H_Melee_Attack_Stab', contact: [0.33, 0.44] },
      },
      // Combo ender: a rising double cut.
      comboHeavy: {
        startup: 18, active: 5, recovery: 30,
        damage: 120, poiseDamage: 55, staminaCost: 20,
        staggerTicks: 32, knockback: 0.6, hitstopTicks: 5,
        reach: 2.3, innerRadius: 0.2, arc: [60, -60],
        lunge: { distance: 0.9, from: 4, to: 20 },
        trackingTicks: 12, trackingSpeed: 6,
        comboFrom: 42, dodgeCancelFrom: 48,
        next: 'light1',
        anim: { clip: 'Dualwield_Melee_Attack_Slice', contact: [0.6, 0.8] },
      },
      // Running attack: dashing thrust.
      sprintLight: {
        startup: 14, active: 5, recovery: 24,
        damage: 90, poiseDamage: 36, staminaCost: 14,
        staggerTicks: 26, knockback: 0.4, hitstopTicks: 4,
        reach: 2.15, innerRadius: 0.2, arc: [10, -10],
        lunge: { distance: 2.0, from: 0, to: 18 },
        trackingTicks: 8, trackingSpeed: 6,
        comboFrom: 30, dodgeCancelFrom: 34,
        next: 'light2',
        anim: { clip: '1H_Melee_Attack_Stab', contact: [0.33, 0.44] },
      },
      rollLight: {
        startup: 11, active: 5, recovery: 20,
        damage: 70, poiseDamage: 28, staminaCost: 12,
        staggerTicks: 22, knockback: 0.25, hitstopTicks: 3,
        reach: 2.05, innerRadius: 0.2, arc: [40, -50],
        lunge: { distance: 0.7, from: 0, to: 14 },
        trackingTicks: 10, trackingSpeed: 7,
        comboFrom: 26, dodgeCancelFrom: 28,
        next: 'light2',
        anim: { clip: '1H_Melee_Attack_Slice_Horizontal', contact: [0.22, 0.31] },
      },
      jumpLight: {
        air: true,
        startup: 14, active: 5, recovery: 26,
        damage: 100, poiseDamage: 60, staminaCost: 16,
        staggerTicks: 30, knockback: 0.4, hitstopTicks: 5,
        reach: 2.1, innerRadius: 0, arc: [20, -30],
        trackingTicks: 10, trackingSpeed: 6,
        comboFrom: 34, dodgeCancelFrom: 38,
        next: 'light1',
        anim: { clip: '1H_Melee_Attack_Chop', contact: [0.52, 0.61] },
      },
      // Plunging thrust.
      jumpHeavy: {
        air: true,
        startup: 20, active: 5, recovery: 34,
        damage: 150, poiseDamage: 85, staminaCost: 24,
        staggerTicks: 38, knockback: 0.7, hitstopTicks: 7,
        reach: 2.3, innerRadius: 0, arc: [10, -10],
        trackingTicks: 14, trackingSpeed: 5,
        comboFrom: 48, dodgeCancelFrom: 54,
        next: 'light1',
        anim: { clip: '1H_Melee_Attack_Stab', contact: [0.33, 0.44] },
      },
    },
  },

  rapier: {
    id: 'rapier',
    name: 'Thornveil Rapier',
    description: 'A needle of pale steel behind a swept hilt, fought one-handed in the duellist’s stance. Lightning thrusts that pierce poise: a few clean hits and even the heaviest knight reels open. Each wound is shallow, and a raised guard turns the point aside.',
    // Fastest and cheapest weapon, but the lowest damage and narrow thrusts (sidestep / roll to
    // the side), no hyper armor. Its edge is poise: piercing thrusts wear the stance down faster
    // than any other weapon (stance break → finisher) — even through hyper armor, which soaks the
    // stagger but not the stance damage — and counter hits deal 40 % extra damage. Guards shrug it off.
    mobility: { speedMul: 1.1, rollDistanceMul: 1.06 },
    stanceMul: 1.55,
    guardPoiseMul: 0.65,
    idleClip: 'Idle',
    trailColor: 0xffc8d8,
    counterMul: 1.4,
    // Pirouette into a piercing thrust: spins once, then runs the victim through.
    finisher: {
      name: 'Thorn Pirouette',
      range: 2.6, arcDeg: 70,
      totalTicks: 72, impactTick: 30,
      moveFrom: 4, moveTo: 30, endOffset: -0.7,
      spin: { from: 6, to: 24 },
      victimExtraTicks: 16,
      damage: 260, hitstopTicks: 11, knockback: 1.0,
      anim: { clip: '2H_Melee_Attack_Stab', contact: [0.34, 0.44] },
    },
    attacks: {
      light1: {
        startup: 9, active: 4, recovery: 17,
        damage: 56, poiseDamage: 28, staminaCost: 9,
        staggerTicks: 19, knockback: 0.2, hitstopTicks: 2,
        reach: 2.4, innerRadius: 0.2, arc: [7, -7],
        lunge: { distance: 0.6, from: 2, to: 12 },
        trackingTicks: 9, trackingSpeed: 8,
        comboFrom: 21, dodgeCancelFrom: 21,
        next: 'light2',
        anim: { clip: '1H_Melee_Attack_Stab', contact: [0.33, 0.44] },
      },
      light2: {
        startup: 9, active: 4, recovery: 17,
        damage: 58, poiseDamage: 28, staminaCost: 9,
        staggerTicks: 20, knockback: 0.2, hitstopTicks: 2,
        reach: 2.4, innerRadius: 0.2, arc: [-7, 7],
        lunge: { distance: 0.6, from: 2, to: 12 },
        trackingTicks: 9, trackingSpeed: 8,
        comboFrom: 20, dodgeCancelFrom: 21,
        next: 'light3',
        anim: { clip: 'Dualwield_Melee_Attack_Stab', contact: [0.35, 0.44] },
      },
      light3: {
        startup: 13, active: 5, recovery: 26,
        damage: 70, poiseDamage: 36, staminaCost: 11,
        staggerTicks: 24, knockback: 0.35, hitstopTicks: 3,
        reach: 2.2, innerRadius: 0.2, arc: [45, -50],
        lunge: { distance: 0.5, from: 3, to: 16 },
        trackingTicks: 10, trackingSpeed: 7,
        comboFrom: 36, dodgeCancelFrom: 40, // the wide finishing cut: punishable on whiff
        next: 'light1',
        anim: { clip: '1H_Melee_Attack_Slice_Diagonal', contact: [0.38, 0.45] },
      },
      heavy: {
        startup: 22, active: 4, recovery: 34,
        damage: 115, poiseDamage: 60, staminaCost: 20,
        staggerTicks: 30, knockback: 0.6, hitstopTicks: 5,
        reach: 2.95, innerRadius: 0.2, arc: [5, -5], // long lunging thrust
        lunge: { distance: 1.8, from: 8, to: 26 },
        trackingTicks: 16, trackingSpeed: 6,
        comboFrom: 46, dodgeCancelFrom: 52,
        next: 'light1',
        charge: { holdTick: 14, maxTicks: 28, damageMul: 1.4, poiseMul: 1.3 },
        anim: { clip: '2H_Melee_Attack_Stab', contact: [0.34, 0.44] },
      },
      // Combo ender: a quick flèche, a dash through the gap.
      comboHeavy: {
        startup: 16, active: 4, recovery: 30,
        damage: 95, poiseDamage: 50, staminaCost: 16,
        staggerTicks: 28, knockback: 0.5, hitstopTicks: 4,
        reach: 2.8, innerRadius: 0.2, arc: [5, -5],
        lunge: { distance: 2.2, from: 4, to: 20 },
        trackingTicks: 12, trackingSpeed: 7,
        comboFrom: 40, dodgeCancelFrom: 44,
        next: 'light1',
        anim: { clip: '1H_Melee_Attack_Stab', contact: [0.33, 0.44] },
      },
      sprintLight: {
        startup: 12, active: 4, recovery: 22,
        damage: 72, poiseDamage: 32, staminaCost: 11,
        staggerTicks: 24, knockback: 0.35, hitstopTicks: 3,
        reach: 2.5, innerRadius: 0.2, arc: [6, -6],
        lunge: { distance: 2.0, from: 0, to: 16 },
        trackingTicks: 8, trackingSpeed: 7,
        comboFrom: 30, dodgeCancelFrom: 32,
        next: 'light2',
        anim: { clip: '2H_Melee_Attack_Stab', contact: [0.34, 0.44] },
      },
      rollLight: {
        startup: 9, active: 4, recovery: 18,
        damage: 52, poiseDamage: 26, staminaCost: 8,
        staggerTicks: 20, knockback: 0.2, hitstopTicks: 2,
        reach: 2.35, innerRadius: 0.2, arc: [6, -6],
        lunge: { distance: 0.8, from: 0, to: 12 },
        trackingTicks: 9, trackingSpeed: 8,
        comboFrom: 22, dodgeCancelFrom: 22,
        next: 'light2',
        anim: { clip: '1H_Melee_Attack_Stab', contact: [0.33, 0.44] },
      },
      jumpLight: {
        air: true,
        startup: 13, active: 4, recovery: 24,
        damage: 80, poiseDamage: 50, staminaCost: 13,
        staggerTicks: 26, knockback: 0.35, hitstopTicks: 4,
        reach: 2.2, innerRadius: 0, arc: [8, -8],
        trackingTicks: 10, trackingSpeed: 7,
        comboFrom: 32, dodgeCancelFrom: 34,
        next: 'light1',
        anim: { clip: '1H_Melee_Attack_Stab', contact: [0.33, 0.44] },
      },
      // Plunging thrust.
      jumpHeavy: {
        air: true,
        startup: 18, active: 5, recovery: 32,
        damage: 125, poiseDamage: 75, staminaCost: 20,
        staggerTicks: 34, knockback: 0.6, hitstopTicks: 6,
        reach: 2.4, innerRadius: 0, arc: [8, -8],
        trackingTicks: 12, trackingSpeed: 6,
        comboFrom: 46, dodgeCancelFrom: 50,
        next: 'light1',
        anim: { clip: '2H_Melee_Attack_Stab', contact: [0.34, 0.44] },
      },
    },
  },
};

export const WEAPON_IDS = Object.keys(WEAPONS);

/** Own-property check: never trust `id in WEAPONS` ('constructor', '__proto__' would pass). */
export const isWeaponId = (id) => typeof id === 'string' && Object.hasOwn(WEAPONS, id);
export const attackTotalTicks = (a) => a.startup + a.active + a.recovery;
