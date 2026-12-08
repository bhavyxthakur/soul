// One match (training or online duel): owns the simulation World, fighter
// views, camera rig and HUD for its lifetime. Created when a match starts,
// disposed when it ends — the renderer, arena and VFX persist across sessions.
//
// Training: the World steps locally; the dummy AI supplies the opponent's input.
// Online:   the World steps through Rollback (js/net/rollback.js): both peers run
//           the same sim on exchanged inputs; the host's state is authoritative.

import { CONFIG, SIM_DT } from '../config.js';
import { World } from '../sim/world.js';
import { FighterSim } from '../sim/fighter.js';
import { WEAPON_IDS } from '../sim/weapons.js';
import { DummyBrain } from '../dev/dummyBrain.js';
import { Rollback } from '../net/rollback.js';
import { encodeInput } from '../net/inputCodec.js';
import { FighterView } from '../view/fighterView.js';
import { ThirdPersonCamera } from '../view/thirdPersonCamera.js';
import { Hud } from '../view/hud.js';
import { audio } from '../view/audio.js';

const DEV_REVIVE_TICKS = 180; // training: dead fighters respawn after 3 s

export class Session {
  /**
   * @param ctx      { scene, camera, gltf, layout, arena, input, vfx }
   * @param options  { mode: 'training'|'online', players: [{ name, weaponId }, …], localIndex, lobby?, seed?, bestOf? }
   */
  constructor(ctx, { mode, players, localIndex = 0, lobby = null, seed = 0, bestOf = null }) {
    this.ctx = ctx;
    this.mode = mode;
    this.players = players;
    this.localIndex = localIndex;
    this.remoteIndex = 1 - localIndex;

    // Online duels play rounds (best of N); training is free play.
    this.world = new World(ctx.layout, { bestOf: mode === 'online' ? bestOf ?? CONFIG.match.defaultBestOf : null });
    this.fighters = players.map((p, i) =>
      this.world.add(new FighterSim({ id: i, ...ctx.layout.spawns[i], weaponId: p.weaponId })),
    );
    this.world.start();
    this.resultsShown = false; // set by main once the results screen is up
    this.views = new Map(this.fighters.map((f, i) => [f.id, new FighterView(ctx.scene, ctx.gltf, i, f.weapon.id)]));
    this.local = this.fighters[localIndex];
    this.remote = this.fighters[this.remoteIndex];

    this.dummyBrain = mode === 'training' ? new DummyBrain(this.remote, this.local.id) : null;

    this.lobby = lobby;
    this.rollback = null;
    this.offGame = null;
    this.stallTime = 0;
    if (mode === 'online') {
      const N = CONFIG.net;
      this.rollback = new Rollback({
        world: this.world,
        localId: this.local.id,
        remoteId: this.remote.id,
        isHost: localIndex === 0,
        send: (m) => lobby.sendGame(m),
        dt: SIM_DT,
        inputDelay: N.inputDelay,
        maxRollback: N.maxRollback,
        snapshotInterval: N.snapshotInterval,
        matchId: seed,
      });
      this.offGame = lobby.on('game', (m) => this.rollback.receive(m));
    }

    this.tpCamera = new ThirdPersonCamera(ctx.camera);
    this.tpCamera.yaw = this.local.yaw + Math.PI; // start behind the local fighter
    this.hud = new Hud();
    this.accumulator = 0;
    this.debug = false;
  }

  /** Per-frame update (simulation catch-up + presentation). */
  update(dt) {
    const { vfx, arena } = this.ctx;
    this.tpCamera.applyMouse(this.ctx.input.consumeMouse());

    this.accumulator += dt;
    const events = this.rollback ? this.stepOnline(dt) : this.stepLocal();
    const alpha = Math.min(this.accumulator / SIM_DT, 1);

    // Gameplay events → effects, camera shake, sound hooks.
    const buzz = this.ctx.input.touch && navigator.vibrate ? [] : null; // phones: feel your own hits
    for (const e of events) {
      audio.onEvent(e, this.local.id);
      if (buzz && (e.attacker === this.local.id || e.defender === this.local.id)) {
        const hurt = e.defender === this.local.id;
        if (e.type === 'hit' || e.type === 'finisher' || e.type === 'poiseBreak') buzz.push(hurt ? (e.heavy || e.type !== 'hit' ? 70 : 40) : 18);
        else if (e.type === 'block' || e.type === 'deflect' || e.type === 'guardBreak') buzz.push(e.type === 'guardBreak' && hurt ? 60 : 12);
      }
      if (e.type === 'poiseBreak') {
        // Stance broken: a hit plus a big burst; the victim reels, open to a finisher.
        const atk = this.views.get(e.attacker).position;
        vfx.hit(e, atk);
        vfx.guard(e, atk, 'guardBreak');
        this.views.get(e.defender).onHit(0xffc040);
        if (e.attacker === this.local.id) this.hud.popup('Poise Break', 'break');
        if (e.attacker === this.local.id || e.defender === this.local.id) this.tpCamera.shake(0.1);
      } else if (e.type === 'hit') {
        vfx.hit(e, this.views.get(e.attacker).position);
        this.views.get(e.defender).onHit(e.counter ? 0xffb020 : undefined);
        if (e.counter) {
          vfx.guard(e, this.views.get(e.attacker).position, 'block'); // extra spark burst
          if (e.attacker === this.local.id) this.hud.popup('Counter', 'counter');
        }
        if (e.attacker === this.local.id || e.defender === this.local.id) this.tpCamera.shake(e.heavy || e.counter ? 0.09 : 0.05);
      } else if (e.type === 'block' || e.type === 'deflect' || e.type === 'guardBreak') {
        vfx.guard(e, this.views.get(e.attacker).position, e.type);
        if (e.type === 'deflect' && e.defender === this.local.id) this.hud.popup('Deflect', 'deflect');
        if (e.type === 'guardBreak' && e.attacker === this.local.id) this.hud.popup('Guard Break', 'break');
        if (e.type === 'deflect') this.views.get(e.attacker).onHit(0xfff2c0); // the deflected attacker flashes
        if (e.type === 'guardBreak') this.views.get(e.defender).onHit(0xffc040);
        const mine = e.attacker === this.local.id || e.defender === this.local.id;
        if (mine) this.tpCamera.shake(e.type === 'block' ? 0.03 : e.type === 'deflect' ? 0.07 : 0.1);
      } else if (e.type === 'finisherStart') {
        vfx.aura(this.views.get(e.id).position);
      } else if (e.type === 'finisher') {
        const atk = this.views.get(e.attacker).position;
        vfx.hit(e, atk);
        vfx.guard(e, atk, 'guardBreak');
        this.views.get(e.defender).onHit();
        if (e.attacker === this.local.id || e.defender === this.local.id) this.tpCamera.shake(0.16);
      } else if (e.type === 'death') {
        this.tpCamera.shake(0.14); // knockout
      }
    }

    if (buzz?.length) navigator.vibrate(Math.max(...buzz));
    for (const f of this.fighters) this.views.get(f.id).update(dt, f, alpha, this.fighters.find((o) => o !== f));
    const lockView = this.local.lockTargetId !== null ? this.views.get(this.local.lockTargetId) : null;
    this.tpCamera.lockTarget = lockView ? lockView.position : null;
    this.tpCamera.update(dt, this.views.get(this.local.id).position, arena.cameraBlockers);

    const opponentName = this.mode === 'training' ? `Training Dummy — ${this.remote.weapon.name} · ${this.dummyBrain.mode}${this.ctx.input.touch ? '' : ' (N)'}` : this.players[this.remoteIndex].name;
    this.hud.update(dt, this.local, { name: opponentName, sim: this.remote }, this.ctx.camera, this.tpCamera.lockTarget);
    // Finisher prompt: the opponent's guard is broken and they are within reach.
    const canFinish = this.local.finisherTarget(this.world) && this.local.canAct('light');
    this.hud.setPrompt(canFinish ? `${this.ctx.input.touch ? 'Light' : this.ctx.bindings.label('light')} — Finisher` : null);
    this.hud.updateMatch(this.resultsShown ? null : this.world.match, this.localIndex, this.players.map((p) => p.name), this.lobby?.rtt);

    this.handleDevKeys();
  }

  stepLocal() {
    const { input } = this.ctx;
    while (this.accumulator >= SIM_DT) {
      this.world.tick(
        {
          [this.local.id]: input.sampleFrame(this.tpCamera.yaw, this.local.walking),
          [this.remote.id]: this.dummyBrain.sample(this.world),
        },
        SIM_DT,
      );
      this.accumulator -= SIM_DT;
      for (const f of this.fighters) if (f.state === 'dead' && f.stateTick > DEV_REVIVE_TICKS) f.reset();
    }
    return this.world.drainEvents();
  }

  stepOnline(dt) {
    const rb = this.rollback;
    const { input } = this.ctx;

    // Late inputs / host corrections: re-simulate now, and smooth the visual jump.
    const before = this.fighters.map((f) => [f.x, f.z, f.yaw]);
    rb.update();
    this.fighters.forEach((f, i) => {
      const [x, z, yaw] = before[i];
      if (x !== f.x || z !== f.z || yaw !== f.yaw) this.views.get(f.id).addCorrection(x - f.x, z - f.z, yaw - f.yaw);
    });

    let stalled = false;
    while (this.accumulator >= SIM_DT) {
      if (rb.shouldSkip()) {
        this.accumulator -= SIM_DT; // clock sync: we're ahead, let the opponent catch up
        continue;
      }
      if (rb.stalled) {
        stalled = true;
        rb.stats.stalls++;
        this.accumulator = Math.min(this.accumulator, SIM_DT); // don't bank time while waiting
        break;
      }
      rb.advance(encodeInput(input.sampleFrame(this.tpCamera.yaw, this.local.walking)));
      this.accumulator -= SIM_DT;
    }
    rb.flush();
    this.stallTime = stalled || rb.silenceMs > CONFIG.net.waitingBannerMs ? this.stallTime + dt : 0;
    return rb.drainEvents();
  }

  /**
   * Final result once the match is over AND that is confirmed by both players' inputs
   * (never from a prediction that might still be rolled back). null until then.
   */
  get result() {
    const m = this.world.match;
    if (!m || m.phase !== 'over') return null;
    if (this.rollback && this.rollback.confirmed < m.overAt) return null;
    return { winner: m.winner, wins: [...m.wins], bestOf: m.bestOf, localIndex: this.localIndex, names: this.players.map((p) => p.name) };
  }

  /** Banner text for the match (null = none). */
  get statusText() {
    if (this.resultsShown) return null;
    if (this.rollback && this.stallTime * 1000 > CONFIG.net.waitingBannerMs) return 'Waiting for opponent…';
    return null;
  }

  handleDevKeys() {
    const { input } = this.ctx;
    if (input.consumePressed('debug')) {
      this.debug = !this.debug;
      for (const v of this.views.values()) v.debugHighlight = this.debug;
    }
    if (this.mode !== 'training') {
      for (const a of ['dummyMode', 'weapon1', 'weapon2', 'weapon3', 'dummyWeapon']) input.consumePressed(a);
      return;
    }
    if (input.consumePressed('dummyMode')) this.dummyBrain.cycle();
    if (input.consumePressed('weapon1')) this.local.setWeapon('greatsword');
    if (input.consumePressed('weapon2')) this.local.setWeapon('katana');
    if (input.consumePressed('weapon3')) this.local.setWeapon('rapier');
    if (input.consumePressed('dummyWeapon')) {
      this.remote.setWeapon(WEAPON_IDS[(WEAPON_IDS.indexOf(this.remote.weapon.id) + 1) % WEAPON_IDS.length]);
    }
  }

  debugText(fps) {
    const p = this.local;
    const o = this.remote;
    let net = '';
    if (this.rollback) {
      const rb = this.rollback;
      const s = rb.stats;
      const rtt = this.lobby?.rtt;
      net =
        `\nnet      ${rtt != null ? Math.round(rtt) + ' ms' : '-'} rtt · ${this.lobby?.link.gameChannel} · ${rb.isHost ? 'host' : 'guest'}\n` +
        `frame    ${rb.frame}  confirmed ${rb.confirmed}  predicting ${Math.max(0, rb.predictedFrames)}  sync ${rb.syncDiff.toFixed(2)}\n` +
        `rollback ${s.rollbacks} (max ${s.maxDepth})  stalls ${s.stalls}  skips ${s.skips}  fixes ${s.corrections}`;
    }
    return (
      `fps      ${fps}\n` +
      `pos      ${p.x.toFixed(2)}, ${p.z.toFixed(2)}\n` +
      `speed    ${p.speed.toFixed(2)} m/s\n` +
      `mode     ${p.sprinting ? 'sprint' : p.walking ? 'walk' : 'run'}\n` +
      `state    ${p.state} (tick ${p.stateTick})${p.invulnerable ? '  I-FRAMES' : ''}${p.hyperArmorActive ? '  HYPER ARMOR' : ''}\n` +
      `attack   ${p.state === 'attack' ? `${p.action.name} ${p.attackPhase}${p.action.charge ? ` charge ${p.action.charge}` : ''}` : '-'}\n` +
      `weapon   ${p.weapon.name}${this.mode === 'training' ? '  (1/2/3 swap, M dummy weapon)' : ''}\n` +
      `health   ${p.health}  opponent ${o.health} (${o.state})\n` +
      `stamina  ${p.stamina.toFixed(1)}\n` +
      `lock     ${p.lockTargetId ?? '-'}\n` +
      (this.dummyBrain ? `dummy    ${this.dummyBrain.mode} (N to cycle)\n` : '') +
      `cam      yaw ${this.tpCamera.yaw.toFixed(2)}  pitch ${this.tpCamera.pitch.toFixed(2)}` +
      net
    );
  }

  dispose() {
    this.offGame?.();
    for (const v of this.views.values()) v.dispose();
    this.views.clear();
  }
}
