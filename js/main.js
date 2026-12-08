// Soulslike Arena — © 2026 bhavyxthakur. All rights reserved. See LICENSE.
// App entry: renderer, persistent arena, menus, and switching between the
// menu backdrop, training sessions and online duels.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GradingShader } from './view/grading.js';

import { CONFIG } from './config.js';
import { Input } from './core/input.js';
import { TouchControls, isTouchDevice } from './core/touch.js';
import { Bindings } from './core/bindings.js';
import { gltfLoader, whenAllLoaded } from './core/assets.js';
import { createArenaLayout } from './sim/arenaLayout.js';
import { createArena } from './world/arena.js';
import { Vfx } from './view/vfx.js';
import { Session } from './game/session.js';
import { Menu } from './ui/menu.js';
import { Lobby } from './net/lobby.js';
import { describeError } from './net/peerLink.js';

const TOUCH = isTouchDevice(); // phone or tablet: on-screen controls, lighter graphics
const G = CONFIG.graphics;
if (TOUCH) {
  Object.assign(G, CONFIG.graphicsTouch);
  document.body.classList.add('touch');
}
const $ = (id) => document.getElementById(id);

// ── Renderer ──────────────────────────────────────────────────────────────
const canvas = $('game');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
} catch (err) {
  $('loading-text').textContent = 'WebGL is not available. Enable hardware acceleration in your browser settings, or try Chrome / Edge / Firefox.';
  throw err;
}
// Rendering resolution: the device's, capped. On touch devices the cap also follows the frame rate.
let ratioCap = G.maxPixelRatio;
const pixelRatio = () => Math.min(devicePixelRatio, ratioCap);
renderer.setPixelRatio(pixelRatio());
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = G.shadows;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = G.exposure;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(CONFIG.camera.fov, innerWidth / innerHeight, 0.05, 400);

const composer = new EffectComposer(
  renderer,
  new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: G.msaa }),
);
composer.setPixelRatio(renderer.getPixelRatio());
composer.addPass(new RenderPass(scene, camera));
if (G.bloom) {
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), G.bloomStrength, G.bloomRadius, G.bloomThreshold));
}
composer.addPass(new OutputPass());
let grading = null;
if (G.grading) {
  grading = new ShaderPass(GradingShader);
  for (const [k, v] of Object.entries(G.grading)) if (grading.uniforms[k]) grading.uniforms[k].value = v;
  composer.addPass(grading);
}

function resize() {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  // Browser zoom / moving to another monitor changes devicePixelRatio.
  const ratio = pixelRatio();
  renderer.setPixelRatio(ratio);
  composer.setPixelRatio(ratio);
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
}
addEventListener('resize', resize);

// ── Loading ───────────────────────────────────────────────────────────────
const loaded = whenAllLoaded((done, total) => {
  $('loading-fill').style.width = `${(done / total) * 100}%`;
  $('loading-text').textContent = `Loading ${done} / ${total}`;
});
const layout = createArenaLayout();
const arena = createArena(scene, renderer, layout);
let gltf;
let suit;
gltfLoader.load(CONFIG.character.model, (g) => (gltf = g));
gltfLoader.load(CONFIG.character.armour, (g) => (suit = g));
try {
  await loaded;
} catch (err) {
  $('loading-text').textContent = err.message;
  throw err;
}

gltf.userData.suit = suit; // the knights' plate armour rides with the skeleton's glTF

// ── Persistent context ────────────────────────────────────────────────────
const bindings = new Bindings();
const input = new Input(canvas, bindings);
if (TOUCH) {
  input.useTouch(new TouchControls(() => input.release()));
  // Leaving the app (home button, call, lock screen) pauses like Esc does.
  document.addEventListener('visibilitychange', () => document.hidden && input.release());
}
const vfx = new Vfx(scene);
const ctx = { scene, camera, gltf, layout, arena, input, vfx, bindings };
const hudEl = $('hud');
const bannerEl = $('banner');
const debugEl = $('debug');

/** HUD control hints, always matching the player's current bindings. */
function renderControlsHint() {
  const b = (a) => bindings.label(a);
  const move = ['forward', 'left', 'back', 'right'].map(b);
  const moveText = move.every((m) => m.length === 1) ? move.join('') : move.join(' ');
  $('controls').textContent =
    `${moveText} Move · Mouse Camera · ${b('light')} Light · ${b('heavy')} Heavy (hold to charge) · ` +
    `${b('dodge')} tap Roll / hold Sprint · ${b('jump')} Jump · ${b('guard')} Guard (tap to Deflect) · ${b('lockOn')} Lock-on · ${b('walk')} Walk · F3 Debug · Esc Menu`;
}
renderControlsHint();
bindings.on('change', () => {
  renderControlsHint();
  input.clear(); // a queued press of a just-unbound key must not fire later
});

let session = null;
let lobby = null;
let busyCancel = null; // aborts a pending host/join attempt

// ── Session lifecycle ─────────────────────────────────────────────────────
/** @param play true when called from a click: go straight into the match. */
function startSession(options, { play = false } = {}) {
  endSession();
  session = new Session(ctx, options);
  input.touch?.setTraining(session.mode === 'training');
  input.enabled = true;
  hudEl.hidden = false;
  debugEl.hidden = true;
  if (play) enterPlay();
  else showPauseScreen(true);
}

/** Close the menu and capture the mouse (must run inside a click). If the
 *  browser refuses the capture, clicking the game view retries it. */
function enterPlay() {
  menu.hide();
  input.capture();
}

function endSession() {
  if (!session) return;
  session.dispose();
  session = null;
  input.enabled = false;
  input.release();
  input.clear();
  hudEl.hidden = true;
  bannerEl.hidden = true;
}

/** The match is decided: free the mouse and show Victory/Defeat with rematch options. */
function showResults() {
  session.resultsShown = true;
  input.enabled = false; // match decided: a click on the game must not grab the mouse and hide this
  input.release();
  menu.show('results', { inGame: true });
  menu.renderResults(session.result, lobby);
}

/** Shown whenever the mouse isn't captured during a match. */
function showPauseScreen(starting = false) {
  if (!session) return;
  if (session.resultsShown) return showResults();
  if (session.mode === 'training') {
    menu.showPause({
      title: starting ? 'Training' : 'Paused',
      hint: TOUCH
        ? 'Push the stick part-way to walk · hold Roll to sprint · hold Heavy to charge · tap Guard to deflect · AI / Arms change the dummy'
        : 'N dummy behaviour · 1/2/3 your weapon · M dummy weapon · F3 debug',
      resumeText: starting ? 'Begin' : 'Resume',
      leaveText: 'Return to Title',
    });
  } else {
    menu.showPause({
      title: starting ? 'The Duel Begins' : 'Duel in Progress',
      hint: TOUCH ? 'The duel does not pause. Tap Fight to take control.' : 'The duel does not pause. Click to take control.',
      resumeText: 'Fight',
      leaveText: 'Leave Duel',
    });
  }
}

input.onLockChange = (locked) => {
  if (!session) return;
  if (locked) menu.hide();
  else showPauseScreen();
};

// ── Lobby wiring ──────────────────────────────────────────────────────────
function bindLobby(l) {
  lobby = l;
  l.on('state', () => {
    if (menu.current === 'lobby') menu.renderLobby(l);
    if (menu.current === 'results' && session?.result) menu.renderResults(session.result, l);
  });
  l.on('ping', () => menu.current === 'lobby' && menu.renderLobby(l));
  l.on('start', ({ seed, state }) => {
    startSession({ mode: 'online', players: state.players, localIndex: l.localIndex, lobby: l, seed, bestOf: state.bestOf });
  });
  l.on('matchEnd', () => {
    endSession();
    menu.show('lobby');
    menu.renderLobby(l);
  });
  l.on('opponentLeft', () => {
    endSession();
    menu.show('lobby');
    menu.renderLobby(l);
  });
  l.on('closed', (reason) => {
    lobby = null;
    endSession();
    menu.show('title');
    menu.status('title', reason, reason !== 'You left the room.');
  });
  menu.show('lobby');
  menu.renderLobby(l);
}

/** Run a host/join attempt behind the busy screen; Cancel abandons it. */
async function connectWithBusy(text, backScreen, attempt) {
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    menu.show(backScreen);
  };
  busyCancel = cancel;
  menu.busy(text);
  try {
    const l = await attempt();
    if (cancelled) return l.close('cancelled');
    bindLobby(l);
  } catch (err) {
    if (cancelled) return;
    menu.show(backScreen);
    menu.status(backScreen, describeError(err), true);
  } finally {
    if (busyCancel === cancel) busyCancel = null; // a newer attempt may own it by now
  }
}

// ── Menu ──────────────────────────────────────────────────────────────────
const menu = new Menu({
  onTraining(weaponId) {
    startSession(
      {
        mode: 'training',
        players: [{ name: menu.name, weaponId }, { name: 'Training Dummy', weaponId: weaponId === 'katana' ? 'greatsword' : 'katana' }],
        localIndex: 0,
      },
      { play: true },
    );
  },
  onHost(opts) {
    connectWithBusy('Creating room…', 'host', () => Lobby.host(opts));
  },
  onJoin(code, opts) {
    connectWithBusy(`Joining room ${code}…`, 'join', () => Lobby.join(code, opts));
  },
  onLobbyWeapon(id) {
    lobby?.setWeapon(id);
  },
  onReady(ready) {
    lobby?.setReady(ready);
  },
  onStart() {
    lobby?.start();
  },
  onLeaveLobby() {
    lobby?.leave();
  },
  onResume() {
    enterPlay(); // inside the click gesture, as browsers require
  },
  onRematch(want) {
    lobby?.setRematch(want);
  },
  onResultsLobby() {
    if (lobby) lobby.endMatch();
    else {
      endSession();
      menu.show('title');
    }
  },
  onLeaveMatch() {
    if (session?.mode === 'online' && lobby) {
      lobby.endMatch();
    } else {
      endSession();
      menu.show('title');
    }
  },
  onCancelBusy() {
    busyCancel?.();
  },
}, bindings);

// ── Menu backdrop camera: slow orbit around the arena ─────────────────────
let orbit = 0;
function updateMenuCamera(dt) {
  orbit += dt * 0.05;
  camera.position.set(Math.sin(orbit) * 15, 3.6, Math.cos(orbit) * 15);
  camera.lookAt(0, 1.6, 0);
}

$('loading').classList.add('done');
menu.show('title');
$('device-hint').hidden = TOUCH || matchMedia('(pointer: fine)').matches;
if (TOUCH) $('training-hint').textContent = 'Practise against a dummy. In the fight, AI changes its behaviour and Arms swaps its weapon.';
const invite = new URLSearchParams(location.search).get('room');
if (invite) menu.openJoin(invite);

// ── Main loop ─────────────────────────────────────────────────────────────
let last = performance.now();
let fpsTime = 0;
let fpsFrames = 0;
let fps = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 0.25); // clamp after tab-switch stalls
  last = now;

  if (session) {
    session.update(dt);
    if (!session.resultsShown && session.result) showResults();
    debugEl.hidden = !session.debug;
    if (session.debug) debugEl.textContent = session.debugText(fps);
    const status = menu.root.hidden ? session.statusText : null; // the pause screen covers it
    if (bannerEl.textContent !== (status ?? '')) bannerEl.textContent = status ?? '';
    bannerEl.hidden = !status;
  } else {
    updateMenuCamera(dt);
  }
  arena.update(dt);
  vfx.update(dt);
  if (grading) grading.uniforms.time.value = now / 1000;
  composer.render();

  fpsFrames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) {
    fps = Math.round(fpsFrames / fpsTime);
    fpsFrames = fpsTime = 0;
    if (TOUCH) adaptResolution();
  }
}
requestAnimationFrame(frame);

/** Touch devices: trade resolution for frame rate (checked twice a second). */
let slowChecks = 0;
function adaptResolution() {
  if (document.hidden) return;
  const old = ratioCap;
  if (fps < 45) slowChecks++;
  else slowChecks = 0;
  if (slowChecks >= 2 && ratioCap > G.minPixelRatio) {
    ratioCap = Math.max(G.minPixelRatio, Math.min(ratioCap, devicePixelRatio) - 0.1);
    slowChecks = 0;
  } else if (fps >= 58 && ratioCap < G.maxPixelRatio && ratioCap < devicePixelRatio) {
    ratioCap = Math.min(G.maxPixelRatio, ratioCap + 0.05);
  }
  if (ratioCap !== old) resize();
}

// Exposed for console debugging / automated tests.
window.__game = {
  get session() {
    return session;
  },
  get lobby() {
    return lobby;
  },
  menu,
  input,
  bindings,
  scene,
  renderer,
  CONFIG,
};
