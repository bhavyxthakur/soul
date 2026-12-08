// Sound hooks. No sounds ship with the game: put your own files in assets/audio/
// and list them in assets/audio/sounds.json, e.g. ["roll.mp3", "hit_katana.ogg"].
// Listed files are preloaded at startup; events whose sound isn't listed stay silent.
//
// Sound names (file name without extension):
//   swing_<weapon> / heavy_swing_<weapon>   blade starts its active frames
//   hit_<weapon>   / heavy_hit_<weapon>     blade connects
//   counter                                 extra sting on a counter hit (layered over the hit)
//   roll                                    dodge / backstep starts
//   death                                   a fighter dies
//   round_start / final_round / fight       round intro calls
//   round_won / round_lost / victory / defeat / draw   round and match results
// <weapon> is greatsword, katana or rapier.

const BASE = 'assets/audio/';
const buffers = new Map(); // name → AudioBuffer
let ctx = null;

function context() {
  if (!ctx) ctx = new AudioContext();
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

/** Fetch + decode every listed sound. Never throws; bad entries are reported once. */
async function preload() {
  let files;
  try {
    const res = await fetch(`${BASE}sounds.json`, { cache: 'no-cache' });
    if (!res.ok) return;
    files = await res.json();
  } catch {
    return;
  }
  if (!Array.isArray(files)) return;
  // Decoding needs no user gesture on an OfflineAudioContext; buffers work in any context.
  const decoder = new OfflineAudioContext(2, 1, 44100);
  await Promise.all(
    files
      .filter((f) => typeof f === 'string' && f)
      .map(async (file) => {
        try {
          const res = await fetch(BASE + file);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          buffers.set(file.replace(/\.[^.]+$/, ''), await decoder.decodeAudioData(await res.arrayBuffer()));
        } catch (err) {
          console.warn(`Sound "${file}" could not be loaded (${err.message}).`);
        }
      }),
  );
}

export const audio = {
  enabled: true,
  ready: preload(),

  /** Play a named sound; volume 0…1. Safe to call for sounds that don't exist. */
  play(name, volume = 1) {
    if (!this.enabled) return;
    const buf = buffers.get(name);
    if (!buf) return;
    const c = context();
    const src = c.createBufferSource();
    const gain = c.createGain();
    gain.gain.value = volume;
    src.buffer = buf;
    src.connect(gain).connect(c.destination);
    src.start();
  },

  /** Map simulation events to sound names. `me` = the local player's id (for win/lose sounds). */
  onEvent(e, me = 0) {
    switch (e.type) {
      case 'swing': this.play(`${e.heavy ? 'heavy_' : ''}swing_${e.weapon}`); break;
      case 'hit':
        this.play(`${e.heavy ? 'heavy_' : ''}hit_${e.weapon}`);
        if (e.counter) this.play('counter', 0.8);
        break;
      case 'dodge': this.play('roll', 0.6); break;
      case 'jump': this.play('jump', 0.6); break;
      case 'land': this.play('land', 0.6); break;
      case 'guard': this.play('guard', 0.5); break;
      case 'block': this.play('block'); break;
      case 'deflect': this.play('deflect'); break;
      case 'guardBreak': this.play('guard_break'); break;
      case 'poiseBreak': this.play('poise_break'); break;
      case 'finisherStart': this.play(`finisher_${e.weapon}`); break;
      case 'finisher': this.play('finisher_hit'); break;
      case 'death': this.play('death'); break;
      case 'roundStart': this.play(e.final ? 'final_round' : 'round_start'); break;
      case 'fight': this.play('fight'); break;
      case 'roundEnd':
        if (!e.decided && e.winner !== null) this.play(e.winner === me ? 'round_won' : 'round_lost'); // match result has its own sound
        break;
      case 'matchOver': this.play(e.winner === -1 ? 'draw' : e.winner === me ? 'victory' : 'defeat'); break;
    }
  },
};
