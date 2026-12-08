// Pre-match lobby. The host owns the lobby state; the guest only sends requests
// and renders whatever state the host broadcasts.
//
// Messages (JSON over the reliable channel)
//   guest → host  hello { v, name, weaponId }     join request
//   guest → host  set   { weaponId?, ready?, rematch? }  change my slot / ask for a rematch
//   host  → guest state { state }                  full lobby state
//   host  → guest start { seed, state }            begin the match
//   host  → guest reject{ reason }                 version mismatch / full
//   either        ping  { ts } / pong { ts }        round-trip time
//   either        matchEnd {}                      someone left the match → both back to lobby
//   either        leave {}                         graceful exit
// Match traffic (rollback inputs/snapshots) goes over the separate game channel
// and is re-emitted as 'game' events for the running Session.

import { CONFIG } from '../config.js';
import { Emitter } from '../core/emitter.js';
import { WEAPONS, isWeaponId } from '../sim/weapons.js';
import { PeerLink } from './peerLink.js';

export const PROTOCOL_VERSION = 11; // bump whenever the simulation or messages change
const PING_INTERVAL_MS = 1000;

const cleanName = (n) => String(n ?? '').replace(/[<>]/g, '').trim().slice(0, 16) || 'Tarnished';
const validWeapon = (w) => (isWeaponId(w) ? w : 'greatsword');
const SILENCE_TIMEOUT_MS = 15000; // nothing at all from the peer for this long → treat as gone

/** Guest-side check of the host's lobby state (never trust the network). */
function sanitizeState(s, code) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.players) || s.players.length !== 2) return null;
  const players = s.players.map((p) =>
    p && typeof p === 'object' ? { name: cleanName(p.name), weaponId: validWeapon(p.weaponId), ready: !!p.ready, rematch: !!p.rematch } : null,
  );
  if (!players[0]) return null;
  return { code, bestOf: CONFIG.match.bestOfOptions.includes(s.bestOf) ? s.bestOf : CONFIG.match.defaultBestOf, players };
}

/**
 * Events: 'state' (state), 'start' ({ seed, state }), 'matchEnd', 'opponentLeft',
 *         'closed' (reason), 'ping' (ms), 'game' (match message)
 */
export class Lobby extends Emitter {
  constructor(link, localIndex) {
    super();
    this.link = link;
    this.localIndex = localIndex; // 0 = host, 1 = guest
    this.rtt = null;
    this.state = null;
    this.closed = false;
    this.leaving = false;
    this.notice = null; // sticky lobby message (e.g. "opponent left") until the next guest arrives
    this.lastHeard = performance.now();
    link.on('message', (m) => {
      this.lastHeard = performance.now();
      this.onMessage(m);
    });
    link.on('close', () => this.onPeerGone());
    link.on('game', (m) => {
      this.lastHeard = performance.now();
      this.emit('game', m);
    });
    this.pingTimer = setInterval(() => {
      this.link.send({ t: 'ping', ts: performance.now() });
      if (this.link.connected && performance.now() - this.lastHeard > SILENCE_TIMEOUT_MS) this.onPeerGone();
    }, PING_INTERVAL_MS);
  }

  get isHost() {
    return this.localIndex === 0;
  }

  get code() {
    return this.link.code;
  }

  get me() {
    return this.state.players[this.localIndex];
  }

  get opponent() {
    return this.state.players[1 - this.localIndex];
  }

  get canStart() {
    return this.isHost && this.state.players.every((p) => p && p.ready);
  }

  static async host({ name, weaponId, bestOf }) {
    const link = await PeerLink.host();
    const lobby = new Lobby(link, 0);
    lobby.state = {
      code: link.code,
      bestOf: CONFIG.match.bestOfOptions.includes(bestOf) ? bestOf : CONFIG.match.defaultBestOf,
      players: [{ name: cleanName(name), weaponId: validWeapon(weaponId), ready: false, rematch: false }, null],
    };
    return lobby;
  }

  static async join(code, { name, weaponId }) {
    const link = await PeerLink.join(code);
    const lobby = new Lobby(link, 1);
    lobby.state = { code, bestOf: CONFIG.match.defaultBestOf, players: [null, null] };
    // Resolve once the host accepts us (first state message) or rejects us.
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        offState();
        offClosed();
        lobby.close('timeout'); // free the Peer, connection and ping timer
        reject(new Error('The host did not respond.'));
      }, CONFIG.net.connectTimeoutMs);
      const offState = lobby.on('state', () => {
        clearTimeout(timer);
        offState();
        offClosed();
        resolve();
      });
      const offClosed = lobby.on('closed', (reason) => {
        clearTimeout(timer);
        offState();
        offClosed();
        reject(new Error(reason));
      });
      link.send({ t: 'hello', v: PROTOCOL_VERSION, name: cleanName(name), weaponId: validWeapon(weaponId) });
    });
    return lobby;
  }

  /** Send a match message on the game channel. */
  sendGame(msg) {
    this.link.sendGame(msg);
  }

  // ── Local actions ─────────────────────────────────────────────────────────
  setWeapon(weaponId) {
    this.request({ weaponId: validWeapon(weaponId), ready: false }); // changing weapon un-readies you
  }

  setReady(ready) {
    this.request({ ready: !!ready });
  }

  /** After a match: ask for (or withdraw) a rematch. When both ask, the host starts it. */
  setRematch(want) {
    this.request({ rematch: !!want });
  }

  request(change) {
    if (this.isHost) this.applyChange(0, change);
    else this.link.send({ t: 'set', ...change });
  }

  start() {
    if (!this.canStart) return;
    this.beginMatch();
  }

  beginMatch() {
    for (const p of this.state.players) p.rematch = false;
    const seed = (Math.random() * 2 ** 31) | 0;
    this.link.send({ t: 'start', seed, state: this.state });
    this.emit('start', { seed, state: this.state });
  }

  /** Leave the running match (both players return to the lobby). */
  endMatch() {
    this.link.send({ t: 'matchEnd' });
    this.onMatchEnd();
  }

  onMatchEnd() {
    this.emit('matchEnd');
    this.resetReady();
  }

  /** After a match: everyone back to not-ready. */
  resetReady() {
    if (!this.isHost) return;
    for (const p of this.state.players) {
      if (p) p.ready = p.rematch = false;
    }
    this.broadcast();
  }

  leave() {
    if (this.closed || this.leaving) return;
    this.leaving = true;
    this.link.send({ t: 'leave' });
    setTimeout(() => this.close('You left the room.'), 100); // let the message flush
  }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pingTimer);
    this.link.destroy();
    this.emit('closed', reason);
  }

  // ── Host-side state changes ───────────────────────────────────────────────
  applyChange(index, change) {
    const p = this.state.players[index];
    if (!p) return;
    if (change.weaponId !== undefined) {
      p.weaponId = validWeapon(change.weaponId);
      p.ready = false;
    }
    if (change.ready !== undefined) p.ready = !!change.ready;
    if (change.rematch !== undefined) p.rematch = !!change.rematch;
    this.broadcast();
    if (change.rematch && this.state.players.every((q) => q?.rematch)) this.beginMatch();
  }

  broadcast() {
    this.link.send({ t: 'state', state: this.state });
    this.emit('state', this.state);
  }

  // ── Incoming messages ─────────────────────────────────────────────────────
  onMessage(m) {
    if (!m || typeof m !== 'object') return;
    switch (m.t) {
      case 'ping':
        this.link.send({ t: 'pong', ts: m.ts });
        break;
      case 'pong':
        this.rtt = performance.now() - m.ts;
        this.emit('ping', this.rtt);
        break;
      case 'leave':
        this.onPeerGone();
        break;
      case 'matchEnd':
        this.onMatchEnd();
        break;
      case 'full':
        this.close('That room is full.');
        break;
      default:
        if (this.isHost) this.onHostMessage(m);
        else this.onGuestMessage(m);
    }
  }

  onHostMessage(m) {
    if (m.t === 'hello') {
      if (m.v !== PROTOCOL_VERSION) {
        this.link.send({ t: 'reject', reason: 'Game version mismatch. Both players should refresh the page.' });
        setTimeout(() => this.link.dropGuest(), 200);
        return;
      }
      this.state.players[1] = { name: cleanName(m.name), weaponId: validWeapon(m.weaponId), ready: false, rematch: false };
      this.state.players[0].ready = false;
      this.notice = null;
      this.broadcast();
    } else if (m.t === 'set') {
      this.applyChange(1, m);
    }
  }

  onGuestMessage(m) {
    if (this.leaving) return;
    if (m.t === 'state' || m.t === 'start') {
      const state = sanitizeState(m.state, this.code);
      if (!state) return;
      this.state = state;
      if (m.t === 'state') this.emit('state', state);
      else if (state.players.every(Boolean)) this.emit('start', { seed: Number.isInteger(m.seed) ? m.seed : 0, state });
    } else if (m.t === 'reject') {
      this.close(String(m.reason ?? 'Rejected by the host.').slice(0, 120));
    }
  }

  onPeerGone() {
    if (this.leaving) return; // we're the ones leaving
    if (this.isHost) {
      if (!this.state.players[1]) return; // already handled (close + leave both arrive)
      // Keep the room open for a new challenger.
      this.state.players[1] = null;
      this.state.players[0].ready = false;
      this.rtt = null;
      this.notice = 'Your opponent left. Waiting for a new challenger…';
      this.link.dropGuest();
      this.broadcast();
      this.emit('opponentLeft');
    } else {
      this.close('The host closed the room.');
    }
  }
}
