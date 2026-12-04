// Menu screens (DOM). Pure UI: it raises callbacks and renders what it's given;
// networking and game flow live in main.js.

import { CONFIG } from '../config.js';
import { WEAPONS, WEAPON_IDS, isWeaponId } from '../sim/weapons.js';
import { store } from '../core/store.js';
import { normalizeRoomCode } from '../net/peerLink.js';
import { ACTIONS, keyLabel } from '../core/bindings.js';

const $ = (id) => document.getElementById(id);
const STORE = { name: 'sla.name', weapon: 'sla.weapon', bestOf: 'sla.bestOf' };
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Stat bars derived from weapon data (relative to the best value across weapons). */
function weaponStats(w) {
  const all = WEAPON_IDS.map((id) => WEAPONS[id]);
  const l = (x) => x.attacks.light1;
  const max = (f) => Math.max(...all.map(f));
  const min = (f) => Math.min(...all.map(f));
  return [
    ['Damage', l(w).damage / max((x) => l(x).damage)],
    ['Speed', min((x) => l(x).startup) / l(w).startup],
    ['Reach', l(w).reach / max((x) => l(x).reach)],
    ['Stamina', min((x) => l(x).staminaCost) / l(w).staminaCost],
    ['Poise', (l(w).hyperArmor?.poise ?? 0) / Math.max(1, max((x) => l(x).hyperArmor?.poise ?? 0))],
    ['Mobility', w.mobility.speedMul / max((x) => x.mobility.speedMul)],
  ];
}

export class Menu {
  /**
   * @param handlers { onTraining(weaponId), onHost({ name, weaponId, bestOf }), onJoin(code, { name, weaponId }),
   *                   onLobbyWeapon(id), onReady(bool), onStart(), onLeaveLobby(), onResume(), onLeaveMatch(), onCancelBusy() }
   */
  constructor(handlers, bindings) {
    this.h = handlers;
    this.bindings = bindings;
    this.capture = null; // active key-capture cleanup
    this.root = $('menu');
    this.current = null;
    this.weaponId = isWeaponId(store.get(STORE.weapon)) ? store.get(STORE.weapon) : 'greatsword';
    const savedBestOf = Number(store.get(STORE.bestOf));
    this.bestOf = CONFIG.match.bestOfOptions.includes(savedBestOf) ? savedBestOf : CONFIG.match.defaultBestOf;

    // Name
    const nameInput = $('name-input');
    nameInput.value = store.get(STORE.name) || `Tarnished${Math.floor(Math.random() * 900 + 100)}`;
    nameInput.addEventListener('input', () => store.set(STORE.name, nameInput.value.trim()));

    // Navigation buttons
    for (const btn of this.root.querySelectorAll('[data-nav]')) {
      btn.addEventListener('click', () => this.show(btn.dataset.nav));
    }

    // Rounds
    const rp = $('rounds-picker');
    for (const n of CONFIG.match.bestOfOptions) {
      const b = document.createElement('button');
      b.textContent = n === 1 ? 'Single round' : `Best of ${n}`;
      b.dataset.value = n;
      b.addEventListener('click', () => {
        this.bestOf = n;
        store.set(STORE.bestOf, n);
        this.renderRounds();
      });
      rp.appendChild(b);
    }
    this.renderRounds();

    // Weapon pickers
    for (const el of this.root.querySelectorAll('.weapon-picker')) this.buildPicker(el);

    // Actions
    $('training-go').addEventListener('click', () => this.h.onTraining(this.weaponId));
    $('host-create').addEventListener('click', () =>
      this.h.onHost({ name: this.name, weaponId: this.weaponId, bestOf: this.bestOf }),
    );
    const codeInput = $('code-input');
    codeInput.addEventListener('input', () => (codeInput.value = normalizeRoomCode(codeInput.value)));
    codeInput.addEventListener('keydown', (e) => e.key === 'Enter' && $('join-go').click());
    $('join-go').addEventListener('click', () => {
      const code = normalizeRoomCode(codeInput.value);
      if (code.length !== 6) return this.status('join', 'Enter the 6-character room code.', true);
      this.h.onJoin(code, { name: this.name, weaponId: this.weaponId });
    });
    $('lobby-ready').addEventListener('click', () => this.h.onReady(!this.lobbyReady));
    $('lobby-start').addEventListener('click', () => this.h.onStart());
    $('lobby-leave').addEventListener('click', () => this.h.onLeaveLobby());
    const copy = (id, text, label) => {
      navigator.clipboard?.writeText(text).catch(() => {});
      $(id).textContent = 'Copied';
      setTimeout(() => ($(id).textContent = label), 1200);
    };
    $('lobby-copy').addEventListener('click', () => copy('lobby-copy', $('lobby-code').textContent, 'Copy'));
    // Invite link: opens the game straight on the Join screen with the code filled in.
    $('lobby-link').addEventListener('click', () =>
      copy('lobby-link', `${location.origin}${location.pathname}?room=${$('lobby-code').textContent}`, 'Copy Link'),
    );
    $('pause-resume').addEventListener('click', () => this.h.onResume());
    $('pause-leave').addEventListener('click', () => this.h.onLeaveMatch());
    $('busy-cancel').addEventListener('click', () => this.h.onCancelBusy());

    // Results
    $('results-rematch').addEventListener('click', () => this.h.onRematch(!this.wantsRematch));
    $('results-lobby').addEventListener('click', () => this.h.onResultsLobby());

    // Controls
    $('pause-controls').addEventListener('click', () => this.show('controls', { inGame: true }));
    $('controls-done').addEventListener('click', () => {
      const back = this.controlsReturn ?? { screen: 'title', inGame: false };
      this.show(back.screen, { inGame: back.inGame });
    });
    $('controls-reset').addEventListener('click', () => {
      this.bindings.reset();
      this.status('controls', 'Controls reset to defaults.');
    });
    this.bindings.on('change', () => this.current === 'controls' && this.renderControls());
  }

  /** Open the Join screen with a code filled in (invite links: ?room=CODE). */
  openJoin(code) {
    this.show('join');
    $('code-input').value = normalizeRoomCode(code);
  }

  get name() {
    return $('name-input').value.trim() || 'Tarnished';
  }

  // ── Screens ───────────────────────────────────────────────────────────────
  show(screen, { inGame = false } = {}) {
    this.stopCapture();
    if (screen === 'controls' && this.current !== 'controls') {
      this.controlsReturn = { screen: this.current ?? 'title', inGame: this.root.classList.contains('in-game') };
      this.status('controls', '');
      this.renderControls();
    }
    this.root.hidden = false;
    this.root.classList.toggle('in-game', inGame);
    for (const s of this.root.querySelectorAll('.screen')) s.classList.toggle('active', s.dataset.screen === screen);
    this.current = screen;
    this.root.dataset.screen = screen; // CSS: the Credits corner button shows on the title screen only
    for (const k of ['title', 'host', 'join']) if (k !== screen) this.status(k, '');
    if (screen === 'join') setTimeout(() => $('code-input').focus(), 50);
    this.syncPickers();
  }

  hide() {
    this.stopCapture();
    this.root.hidden = true;
    this.current = null;
  }

  status(screen, text, isError = false) {
    const el = $(`${screen}-status`);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('error', isError);
  }

  busy(text) {
    $('busy-text').textContent = text;
    this.show('busy');
  }

  showPause({ title, hint, resumeText = 'Resume', leaveText = 'Leave' }) {
    $('pause-title').textContent = title;
    $('pause-hint').textContent = hint ?? '';
    $('pause-resume').textContent = resumeText;
    $('pause-leave').textContent = leaveText;
    this.show('pause', { inGame: true });
  }

  // ── Weapon pickers ────────────────────────────────────────────────────────
  buildPicker(el) {
    el.innerHTML = '';
    for (const id of WEAPON_IDS) {
      const w = WEAPONS[id];
      const card = document.createElement('button');
      card.className = 'weapon-card';
      card.dataset.weapon = id;
      card.innerHTML =
        `<div class="wname">${escapeHtml(w.name)}</div>` +
        `<div class="wdesc">${escapeHtml(w.description)}</div>` +
        weaponStats(w)
          .map(([label, v]) => `<div class="stat"><span>${label}</span><i><b style="width:${Math.round(v * 100)}%"></b></i></div>`)
          .join('');
      card.addEventListener('click', () => {
        this.weaponId = id;
        store.set(STORE.weapon, id);
        this.syncPickers();
        if (el.dataset.picker === 'lobby') this.h.onLobbyWeapon(id);
      });
      el.appendChild(card);
    }
  }

  syncPickers() {
    for (const card of this.root.querySelectorAll('.weapon-card')) {
      card.classList.toggle('selected', card.dataset.weapon === this.weaponId);
    }
  }

  renderRounds() {
    for (const b of $('rounds-picker').children) b.classList.toggle('selected', Number(b.dataset.value) === this.bestOf);
  }

  // ── Results ───────────────────────────────────────────────────────────────
  /** @param r session.result  @param lobby Lobby (for rematch state) */
  renderResults(r, lobby) {
    const me = r.localIndex;
    const title = $('results-title');
    const outcome = r.winner === -1 ? 'draw' : r.winner === me ? 'win' : 'lose';
    title.textContent = outcome === 'draw' ? 'Draw' : outcome === 'win' ? 'Victory' : 'Defeat';
    title.className = `results-title ${outcome}`;
    $('results-name-0').textContent = r.names[me];
    $('results-name-1').textContent = r.names[1 - me];
    $('results-score').textContent = `${r.wins[me]} – ${r.wins[1 - me]}`;
    $('results-rules').textContent = r.bestOf === 1 ? 'Single round' : `Best of ${r.bestOf}`;

    const players = lobby?.state?.players ?? [];
    const mine = players[me];
    const theirs = players[1 - me];
    this.wantsRematch = !!mine?.rematch;
    const rematch = $('results-rematch');
    rematch.textContent = this.wantsRematch ? 'Cancel Rematch' : 'Rematch';
    rematch.disabled = !theirs;
    let msg = '';
    if (!theirs) msg = 'Your opponent left.';
    else if (theirs.rematch && !this.wantsRematch) msg = `${theirs.name} wants a rematch.`;
    else if (this.wantsRematch) msg = `Waiting for ${theirs.name}…`;
    this.status('results', msg);
  }

  // ── Controls ──────────────────────────────────────────────────────────────
  renderControls() {
    const table = $('bind-table');
    table.innerHTML = '<div class="bind-head">Action</div><div class="bind-head">Primary</div><div class="bind-head">Secondary</div>';
    for (const [action, label] of ACTIONS) {
      const name = document.createElement('div');
      name.className = 'bind-label';
      name.textContent = label;
      table.appendChild(name);
      this.bindings.map[action].forEach((code, slot) => {
        const b = document.createElement('button');
        b.className = `bind${code ? '' : ' empty'}`;
        b.textContent = keyLabel(code);
        b.addEventListener('click', () => this.startCapture(action, slot, b));
        table.appendChild(b);
      });
    }
    table.insertAdjacentHTML(
      'beforeend',
      '<div class="bind-sep"></div>' +
        [
          ['Camera', 'Mouse'],
          ['Menu / release mouse', 'Esc'],
          ['Debug view', 'F3'],
          ['Training shortcuts', '1 · 2 / M / N'],
        ]
          .map(([l, k]) => `<div class="bind-fixed">${l}</div><div class="bind-fixed" style="grid-column: span 2">${k}</div>`)
          .join(''),
    );
  }

  /** Wait for the next key / mouse button and bind it to action/slot. */
  startCapture(action, slot, button) {
    this.stopCapture();
    button.classList.add('listening');
    button.textContent = 'Press…';
    this.status('controls', '');
    let shiftDown = null;
    let byMouse = false;
    const finish = (code) => {
      this.stopCapture(byMouse);
      if (code === 'clear') this.bindings.clear(action, slot);
      else if (code) {
        const r = this.bindings.set(action, slot, code);
        if (r.error) this.status('controls', r.error, true);
        else if (r.movedFrom) this.status('controls', `${keyLabel(code)} was moved from “${r.movedFrom}”.`);
      }
      this.renderControls();
    };
    const swallow = (e) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const onKeyDown = (e) => {
      swallow(e);
      if (e.repeat) return;
      if (e.code === 'Escape') return finish(null);
      if (e.code === 'Delete' || e.code === 'Backspace') return finish('clear');
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        shiftDown = e.code; // Shift alone binds on release; Shift + something binds the combo
        return;
      }
      finish((e.shiftKey ? 'Shift+' : '') + e.code);
    };
    const onKeyUp = (e) => {
      swallow(e);
      if (shiftDown && e.code === shiftDown) finish(shiftDown);
    };
    const onMouseDown = (e) => {
      swallow(e);
      byMouse = true;
      finish((e.shiftKey ? 'Shift+' : '') + `Mouse${e.button}`);
    };
    const onBlock = (e) => swallow(e); // the click/contextmenu after the bound press
    addEventListener('keydown', onKeyDown, true);
    addEventListener('keyup', onKeyUp, true);
    addEventListener('mousedown', onMouseDown, true);
    this.capture = (afterMouse) => {
      removeEventListener('keydown', onKeyDown, true);
      removeEventListener('keyup', onKeyUp, true);
      removeEventListener('mousedown', onMouseDown, true);
      if (!afterMouse) return;
      // Swallow the click / context menu that follows the captured mouse press,
      // until shortly after that button is released.
      const events = ['click', 'contextmenu', 'auxclick'];
      for (const t of events) addEventListener(t, onBlock, true);
      let done = false;
      const release = () => {
        if (done) return;
        done = true;
        removeEventListener('mouseup', onUp, true);
        removeEventListener('blur', release);
        clearTimeout(fallback);
        setTimeout(() => events.forEach((t) => removeEventListener(t, onBlock, true)), 50);
      };
      const onUp = () => release();
      const fallback = setTimeout(release, 1500); // mouseup lost (alt-tab while held): never block forever
      addEventListener('mouseup', onUp, true);
      addEventListener('blur', release);
    };
  }

  stopCapture(afterMouse = false) {
    const c = this.capture;
    this.capture = null;
    c?.(afterMouse);
  }

  // ── Lobby ─────────────────────────────────────────────────────────────────
  renderLobby(lobby) {
    const s = lobby.state;
    $('lobby-code').textContent = s.code;
    $('lobby-rules').textContent = s.bestOf === 1 ? 'Single round' : `Best of ${s.bestOf} — first to ${Math.ceil(s.bestOf / 2)} wins`;
    s.players.forEach((p, i) => {
      const slot = $(`slot-${i}`);
      slot.classList.toggle('me', i === lobby.localIndex);
      slot.classList.toggle('empty', !p);
      if (!p) {
        slot.innerHTML = 'Awaiting a challenger…';
        return;
      }
      const ping = i !== lobby.localIndex && lobby.rtt != null ? ` · ${Math.round(lobby.rtt)} ms` : '';
      slot.innerHTML =
        `<div class="pname">${escapeHtml(p.name)}${i === 0 ? ' <small>(host)</small>' : ''}</div>` +
        `<div class="pweapon">${escapeHtml(WEAPONS[p.weaponId].name)}${ping}</div>` +
        `<div class="pready ${p.ready ? 'yes' : ''}">${p.ready ? 'READY' : 'NOT READY'}</div>`;
    });

    const me = lobby.me;
    this.lobbyReady = !!me?.ready;
    if (me && me.weaponId !== this.weaponId) {
      this.weaponId = me.weaponId;
      this.syncPickers();
    }
    const opponentHere = !!lobby.opponent;
    $('lobby-ready').textContent = this.lobbyReady ? 'Not Ready' : 'Ready';
    $('lobby-ready').disabled = !opponentHere;
    $('lobby-start').hidden = !lobby.isHost;
    $('lobby-start').disabled = !lobby.canStart;
    let msg;
    if (!opponentHere) msg = lobby.notice ?? (lobby.isHost ? 'Share the room code with your opponent.' : 'Waiting for the host…');
    else if (lobby.canStart) msg = 'Both ready. Start the duel.';
    else if (!lobby.isHost && s.players.every((p) => p?.ready)) msg = 'Both ready. Waiting for the host to start…';
    else msg = 'Choose your weapon and ready up.';
    this.status('lobby', msg);
  }
}
