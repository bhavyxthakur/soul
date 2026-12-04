// Peer-to-peer transport over WebRTC using PeerJS (loaded as a global from CDN).
// The free public PeerJS broker only introduces the two browsers; after that,
// all traffic flows directly between them. No game server is needed.
//
// A room code maps to the host's peer id: `${PREFIX}${CODE}`.
//
// Two data channels per match:
//   lobby  reliable + ordered  (lobby state, start, leave, ping)
//   game   unordered           (rollback inputs/snapshots — redundant, so order and
//                               the odd retransmission delay don't matter)
// If the game channel can't open, game traffic falls back to the lobby channel.

import { CONFIG } from '../config.js';
import { Emitter } from '../core/emitter.js';

const PREFIX = 'soulslike-arena-v1-';
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I confusion
const CODE_LENGTH = 6;

export function makeRoomCode() {
  let code = '';
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return code;
}

export function normalizeRoomCode(text) {
  return text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}

function peerOptions() {
  return { config: { iceServers: CONFIG.net.iceServers }, debug: 1 };
}

const ERROR_TEXT = {
  'peer-unavailable': 'Room not found. Check the code.',
  'unavailable-id': 'Room code already in use.',
  network: 'Cannot reach the matchmaking server. Check your connection.',
  'server-error': 'Matchmaking server error. Try again.',
  'browser-incompatible': 'This browser does not support WebRTC.',
  'socket-error': 'Lost connection to the matchmaking server.',
};

export function describeError(err) {
  return ERROR_TEXT[err?.type] ?? err?.message ?? String(err);
}

const GAME_LABEL = 'game';

/** Simulated network conditions for testing (CONFIG.net.simulate, overridable via ?lag=&jitter=&loss=). */
function netSimulation() {
  const sim = { ...CONFIG.net.simulate };
  const q = new URLSearchParams(location.search);
  if (q.has('lag')) sim.latencyMs = Math.max(0, +q.get('lag') || 0);
  if (q.has('jitter')) sim.jitterMs = Math.max(0, +q.get('jitter') || 0);
  if (q.has('loss')) sim.loss = Math.min(0.9, Math.max(0, +q.get('loss') || 0));
  return sim.latencyMs || sim.jitterMs || sim.loss ? sim : null;
}

/**
 * Events: 'peer' (guest connected), 'message' (obj, lobby channel), 'game' (obj, game channel),
 *         'close' (peer left), 'error' (err)
 */
export class PeerLink extends Emitter {
  constructor(peer, isHost, code) {
    super();
    this.peer = peer;
    this.isHost = isHost;
    this.code = code;
    this.conn = null;
    this.gameConn = null;
    this.netSim = netSimulation();
    peer.on('error', (err) => this.emit('error', err));
    this.destroying = false;
    peer.on('disconnected', () => {
      // Lost the broker; the direct link may still be alive. Reconnect quietly for new joins.
      // (PeerJS fires 'disconnected' from inside destroy() before marking itself destroyed.)
      if (!this.destroying && !peer.destroyed) peer.reconnect();
    });
  }

  /** Create a room. Retries with a fresh code if the code is taken. */
  static async host(attempts = 3) {
    if (typeof Peer === 'undefined') throw new Error('Networking library failed to load.');
    for (let i = 0; i < attempts; i++) {
      const code = makeRoomCode();
      try {
        const peer = await openPeer(PREFIX + code);
        const link = new PeerLink(peer, true, code);
        peer.on('connection', (conn) => link.acceptGuest(conn));
        return link;
      } catch (err) {
        if (err.type !== 'unavailable-id') throw err;
      }
    }
    throw new Error('Could not create a room. Try again.');
  }

  /** Join an existing room by code. */
  static async join(code) {
    if (typeof Peer === 'undefined') throw new Error('Networking library failed to load.');
    const peer = await openPeer(undefined);
    const link = new PeerLink(peer, false, code);
    await link.connectTo(PREFIX + code);
    return link;
  }

  acceptGuest(conn) {
    if (conn.label === GAME_LABEL) {
      // Second channel from the guest we already have; anyone else is turned away.
      if (this.conn && conn.peer === this.conn.peer) this.attachGame(conn);
      else conn.on('open', () => conn.close());
      return;
    }
    if (this.conn) {
      // Room is full: tell the newcomer and hang up.
      conn.on('open', () => {
        conn.send({ t: 'full' });
        setTimeout(() => conn.close(), 200);
      });
      return;
    }
    this.attach(conn);
    conn.on('open', () => this.emit('peer'));
  }

  connectTo(peerId) {
    return new Promise((resolve, reject) => {
      const conn = this.peer.connect(peerId, { reliable: true, serialization: 'json' });
      const timer = setTimeout(() => {
        reject(new Error('Connection timed out. The host may be behind a strict firewall.'));
        this.destroy();
      }, CONFIG.net.connectTimeoutMs);
      const onError = (err) => {
        clearTimeout(timer);
        reject(err);
        this.destroy();
      };
      this.peer.once('error', onError);
      conn.on('open', () => {
        clearTimeout(timer);
        this.peer.off('error', onError);
        resolve();
        // Open the game channel in the background; the lobby channel covers until it's up.
        this.attachGame(this.peer.connect(peerId, { label: GAME_LABEL, reliable: false, serialization: 'json' }));
      });
      this.attach(conn);
    });
  }

  attachGame(conn) {
    this.gameConn?.close();
    this.gameConn = conn;
    conn.on('data', (msg) => this.receiveGame(msg));
    conn.on('close', () => {
      if (this.gameConn === conn) this.gameConn = null;
    });
    conn.on('error', () => {
      if (this.gameConn === conn) this.gameConn = null;
    });
  }

  receiveGame(msg) {
    const sim = this.netSim;
    if (!sim) return this.emit('game', msg);
    if (Math.random() < sim.loss) return;
    setTimeout(() => this.emit('game', msg), sim.latencyMs / 2 + Math.random() * sim.jitterMs);
  }

  /** Game traffic: unordered channel when open, else the lobby channel. */
  sendGame(msg) {
    const sim = this.netSim;
    if (sim && Math.random() < sim.loss) return;
    const go = () => {
      const c = this.gameConn?.open ? this.gameConn : this.conn?.open ? this.conn : null;
      c?.send(c === this.gameConn ? msg : { t: 'g', m: msg });
    };
    if (sim) setTimeout(go, sim.latencyMs / 2);
    else go();
  }

  get gameChannel() {
    return this.gameConn?.open ? 'unordered' : 'fallback';
  }

  attach(conn) {
    this.conn = conn;
    conn.on('data', (msg) => {
      if (msg && msg.t === 'g') this.receiveGame(msg.m); // game traffic on the fallback path
      else this.emit('message', msg);
    });
    conn.on('close', () => {
      if (this.conn !== conn) return;
      this.conn = null;
      this.emit('close');
    });
    conn.on('error', (err) => this.emit('error', err));
  }

  get connected() {
    return !!this.conn?.open;
  }

  send(msg) {
    if (this.conn?.open) this.conn.send(msg);
  }

  /** Host only: drop the current guest so another can join. */
  dropGuest() {
    const c = this.conn;
    this.conn = null;
    c?.close();
    this.gameConn?.close();
    this.gameConn = null;
  }

  destroy() {
    this.destroying = true;
    this.clearListeners();
    this.conn?.close();
    this.conn = null;
    this.gameConn?.close();
    this.gameConn = null;
    if (!this.peer.destroyed) this.peer.destroy();
  }
}

function openPeer(id) {
  return new Promise((resolve, reject) => {
    const peer = id ? new Peer(id, peerOptions()) : new Peer(peerOptions());
    const timer = setTimeout(() => {
      peer.destroy();
      reject(new Error(ERROR_TEXT.network));
    }, CONFIG.net.connectTimeoutMs);
    peer.once('open', () => {
      clearTimeout(timer);
      resolve(peer);
    });
    peer.once('error', (err) => {
      clearTimeout(timer);
      peer.destroy();
      reject(err);
    });
  });
}
