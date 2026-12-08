// Balance report: `node tools/balance.mjs`
// Analyses weapon frame data against each other using the same numbers the game runs on.
// All values are in ticks (60 per second) unless noted.

import { WEAPONS, attackTotalTicks } from '../js/sim/weapons.js';
import { CONFIG } from '../js/config.js';

const R = CONFIG.dodge.roll;
const HP = CONFIG.fighter.maxHealth;
const ST = CONFIG.stamina.max;
const ids = Object.keys(WEAPONS);
const pad = (v, n = 7) => String(v).padStart(n);
const sec = (t) => `${(t / 60).toFixed(2)}s`;

console.log('\n== FRAME DATA ==');
console.log('weapon      attack   startup active recov  total  dmg  poise stam  onHit  comboGap');
for (const id of ids) {
  const A = WEAPONS[id].attacks;
  for (const [name, a] of Object.entries(A)) {
    const hitAt = a.startup; // first active tick = stateTick `startup`, counted from the start tick (0)
    // On-hit advantage: + means attacker can act before the victim recovers.
    const onHit = a.staggerTicks - (attackTotalTicks(a) - hitAt);
    // Gap between victim recovering and the next chained hit landing.
    // ≤ roll i-frame start → guaranteed (true) combo — we want this > 0 so strings are escapable.
    const next = A[a.next];
    const comboGap = a.comboFrom + next.startup - (hitAt + a.staggerTicks);
    console.log(`${id.padEnd(11)} ${name.padEnd(7)} ${pad(a.startup)} ${pad(a.active, 6)} ${pad(a.recovery, 5)} ${pad(attackTotalTicks(a), 6)} ${pad(a.damage, 4)} ${pad(a.poiseDamage, 6)} ${pad(a.staminaCost, 4)} ${pad(onHit, 6)} ${pad(comboGap, 9)}${comboGap <= R.iframeStart ? '  TRUE COMBO!' : ''}`);
  }
}

console.log('\n== WHIFF PUNISH ==  (attacker misses; can defender\'s fastest light land before attacker can roll?)');
for (const a of ids) for (const d of ids) {
  const fastest = WEAPONS[d].attacks.light1.startup; // fastest attack from neutral
  for (const [name, atk] of Object.entries(WEAPONS[a].attacks)) {
    const window = atk.dodgeCancelFrom + R.iframeStart - (atk.startup + atk.active);
    const margin = window - fastest;
    console.log(`${a} ${name.padEnd(7)} whiffed vs ${d.padEnd(10)}: vulnerable ${pad(window, 3)}  punish margin ${pad(margin, 4)} ${margin > 0 ? 'PUNISHABLE' : 'safe'}`);
  }
}

console.log('\n== ROLL PUNISH ==  (defender rolls through the swing on reaction, then roll-attacks)');
for (const a of ids) for (const d of ids) {
  const fastest = (WEAPONS[d].attacks.rollLight ?? WEAPONS[d].attacks.light1).startup;
  for (const [name, atk] of Object.entries(WEAPONS[a].attacks)) {
    const rollStart = atk.startup - R.iframeStart; // perfectly timed: i-frames begin with active frames
    const covered = R.iframeEnd - R.iframeStart >= atk.active;
    const punishHit = rollStart + R.attackCancelFromTick + fastest;
    const attackerSafe = atk.dodgeCancelFrom + R.iframeStart;
    const margin = attackerSafe - punishHit;
    // Timing leniency: how many ticks early/late the roll can be and still avoid all active frames.
    const leniency = (R.iframeEnd - R.iframeStart) - atk.active;
    console.log(`${a} ${name.padEnd(7)} rolled by ${d.padEnd(10)}: i-frames cover ${covered ? 'yes' : 'NO'}, roll leniency ${pad(leniency, 3)}, punish margin ${pad(margin, 4)} ${margin > 0 ? 'PUNISHABLE' : 'safe'}`);
  }
}

const G = CONFIG.guard;
console.log('\n== DEFLECT PUNISH ==  (perfect deflect: can the defender\'s light land before the attacker recovers?)');
for (const a of ids) for (const d of ids) {
  const fastest = WEAPONS[d].attacks.light1.startup;
  for (const [name, atk] of Object.entries(WEAPONS[a].attacks)) {
    const big = name === 'heavy' || atk.air;
    const stun = G.deflectStunTicks + (big ? G.deflectStunHeavyExtra : 0);
    const margin = stun - (G.deflectRecoverTicks + fastest);
    console.log(`${a} ${name.padEnd(11)} deflected by ${d.padEnd(10)}: punish margin ${pad(margin, 4)} ${margin > 0 ? 'PUNISHABLE' : 'safe'}`);
  }
}

console.log('\n== ON BLOCK ==  (late guard: chip damage, guard poise, who acts first)');
console.log(`chip ${G.chipDamageMul * 100}% · guard poise ${G.poiseMax} · guard break stun ${G.guardBreakTicks}`);
for (const a of ids) {
  for (const [name, atk] of Object.entries(WEAPONS[a].attacks)) {
    const blockstun = Math.max(1, Math.round(atk.staggerTicks * G.blockstunMul));
    const attackerFree = Math.min(atk.comboFrom, atk.dodgeCancelFrom) - atk.startup; // ticks after contact
    const adv = blockstun - attackerFree; // attacker's frame advantage: − = defender acts first
    const hitsToBreak = Math.ceil(G.poiseMax / atk.poiseDamage);
    console.log(`${a.padEnd(10)} ${name.padEnd(11)} chip ${pad(Math.round(atk.damage * G.chipDamageMul), 4)}  breaks guard in ${hitsToBreak} hit(s)  on block ${pad(adv > 0 ? '+' + adv : adv, 4)} ${adv < 0 ? '(defender acts first)' : '(attacker keeps pressure)'}`);
  }
}

console.log('\n== TRADES ==  (both swing at the same moment; who gets hit first / armor)');
for (const a of ids) for (const d of ids) {
  if (a >= d) continue;
  const x = WEAPONS[a].attacks.light1;
  const y = WEAPONS[d].attacks.light1;
  const xHit = x.startup + 1;
  const yHit = y.startup + 1;
  const xArmored = (t) => x.hyperArmor && t >= x.hyperArmor.from && t < x.hyperArmor.to && y.poiseDamage < x.hyperArmor.poise;
  const yArmored = (t) => y.hyperArmor && t >= y.hyperArmor.from && t < y.hyperArmor.to && x.poiseDamage < y.hyperArmor.poise;
  let result;
  if (xHit < yHit) result = yArmored(xHit) ? `${a} hits first, ${d} armors through → trade ${x.damage} vs ${y.damage}` : `${a} interrupts ${d}`;
  else if (yHit < xHit) result = xArmored(yHit) ? `${d} hits first, ${a} armors through → trade ${y.damage} vs ${x.damage}` : `${d} interrupts ${a}`;
  else result = `simultaneous trade ${x.damage} vs ${y.damage}`;
  console.log(`${a} light1 vs ${d} light1: ${result}`);
}

console.log('\n== DAMAGE OUTPUT ==');
for (const id of ids) {
  const A = WEAPONS[id].attacks;
  // Light string from full stamina until exhausted (souls rule: act while stamina > 0).
  let stamina = ST;
  let ticks = 0;
  let dmg = 0;
  let hits = 0;
  let cur = 'light1';
  while (stamina > 0) {
    const a = A[cur];
    stamina -= a.staminaCost;
    dmg += a.damage;
    hits++;
    ticks += A[a.next] && stamina > 0 ? a.comboFrom : attackTotalTicks(a);
    cur = a.next;
  }
  const lightsToKill = Math.ceil(HP / A.light1.damage);
  console.log(`${id.padEnd(11)} full-stamina light string: ${hits} hits, ${dmg} dmg in ${sec(ticks)} (${Math.round((dmg / ticks) * 60)} dps). light1 hits to kill: ${lightsToKill}. heavy: ${A.heavy.damage}–${Math.round(A.heavy.damage * (A.heavy.charge?.damageMul ?? 1))}`);
}
console.log('');

console.log('\n== STANCE BREAK ==  (unblocked hits to break a fresh stance; stance damage = poise × stanceMul)');
for (const id of ids) {
  const W = WEAPONS[id];
  const A = W.attacks;
  const st = (a) => a.poiseDamage * (W.stanceMul ?? 1);
  // Light string, then the combo ender, repeating.
  const seq = [];
  let k = 'light1';
  for (let i = 0; i < 12; i++) { seq.push(k); k = A[k].next === 'light1' && seq.length > 1 ? 'comboHeavy' : A[k].next; if (k === 'comboHeavy') { seq.push(k); k = 'light1'; } }
  let sum = 0, n = 0, t = 0;
  for (const name of seq) { sum += st(A[name]); n++; t += A[name].comboFrom; if (sum >= CONFIG.stance.max) break; }
  const perSec = (st(A.light1) * 60) / A.light1.comboFrom;
  console.log(`${id.padEnd(11)} stance/light ${pad(st(A.light1).toFixed(0), 4)}  per second (lights) ${pad(perSec.toFixed(0), 4)}  string to break: ${n} hits (${seq.slice(0, n).join(' → ')}) ≈ ${sec(t)}  guard dmg/light ${pad((A.light1.poiseDamage * (W.guardPoiseMul ?? 1)).toFixed(0), 4)}`);
}
