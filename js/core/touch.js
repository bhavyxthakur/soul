// Touch controls for phones and tablets: a floating joystick under the left thumb, camera drag
// anywhere on the right, and an action-game button cluster. They feed the same actions as the
// keyboard and mouse (see Input), so the simulation and online play don't know the difference.
//
//   Light / Heavy (hold to charge) / Roll (tap) · Sprint (hold) / Jump / Guard (tap = deflect)
//   Lock-on toggles. Walking: push the stick only part-way. Training adds dummy AI / weapon buttons.

export const isTouchDevice = () =>
  /[?&]touch=1/.test(location.search) || (matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches);

const BUTTONS = [
  // action, label, class (size / position set in CSS)
  ['light', 'Light', 'tb-light'],
  ['heavy', 'Heavy', 'tb-heavy'],
  ['dodge', 'Roll', 'tb-dodge'],
  ['guard', 'Guard', 'tb-guard'],
  ['jump', 'Jump', 'tb-jump'],
  ['lockOn', 'Lock', 'tb-lock'],
];

const STICK_RADIUS = 56; // px: full deflection
const DEAD = 0.18;       // stick dead zone (fraction of the radius)

export class TouchControls {
  /** @param onPause called when the pause button is tapped */
  constructor(onPause) {
    this.held = new Set();
    this.pressed = new Set();
    this.stick = { id: null, x0: 0, y0: 0, x: 0, y: 0 }; // x right, y forward, -1…1
    this.look = { id: null, x: 0, y: 0 };
    this.lookDX = 0;
    this.lookDY = 0;

    const root = (this.root = document.createElement('div'));
    root.id = 'touch';
    root.hidden = true;
    root.innerHTML = `
      <div class="t-zone t-move"><div class="t-base"><div class="t-knob"></div></div></div>
      <div class="t-zone t-look"></div>
      <div class="t-buttons">${BUTTONS.map(([a, l, c]) => `<div class="t-btn ${c}" data-action="${a}"><span>${l}</span></div>`).join('')}</div>
      <div class="t-top">
        <div class="t-btn t-small t-train" data-action="dummyMode">AI</div><div class="t-btn t-small t-train" data-action="dummyWeapon">Arms</div>
        <div class="t-btn t-small" data-ui="fullscreen" aria-label="Full screen">⛶</div><div class="t-btn t-small" data-ui="pause" aria-label="Pause">II</div>
      </div>`;
    document.body.appendChild(root);
    this.base = root.querySelector('.t-base');
    this.knob = root.querySelector('.t-knob');

    // Joystick: appears where the left thumb lands.
    const move = root.querySelector('.t-move');
    move.addEventListener('pointerdown', (e) => {
      if (this.stick.id !== null) return;
      e.preventDefault();
      move.setPointerCapture(e.pointerId);
      Object.assign(this.stick, { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: 0, y: 0 });
      this.base.style.left = `${e.clientX}px`;
      this.base.style.top = `${e.clientY}px`;
      this.base.classList.add('on');
      this.drawKnob();
    });
    move.addEventListener('pointermove', (e) => {
      const s = this.stick;
      if (e.pointerId !== s.id) return;
      let dx = (e.clientX - s.x0) / STICK_RADIUS;
      let dy = (e.clientY - s.y0) / STICK_RADIUS;
      const m = Math.hypot(dx, dy);
      if (m > 1) {
        // Past the rim: drag the base along so the thumb never loses the stick.
        s.x0 += (dx / m) * (m - 1) * STICK_RADIUS;
        s.y0 += (dy / m) * (m - 1) * STICK_RADIUS;
        dx /= m;
        dy /= m;
        this.base.style.left = `${s.x0}px`;
        this.base.style.top = `${s.y0}px`;
      }
      s.x = dx;
      s.y = -dy;
      this.drawKnob();
    });
    const endMove = (e) => {
      if (e.pointerId !== this.stick.id) return;
      Object.assign(this.stick, { id: null, x: 0, y: 0 });
      this.base.classList.remove('on');
      this.base.style.left = this.base.style.top = ''; // back to its resting spot
      this.drawKnob();
    };
    move.addEventListener('pointerup', endMove);
    move.addEventListener('pointercancel', endMove);

    // Camera: drag anywhere on the right that isn't a button.
    const look = root.querySelector('.t-look');
    look.addEventListener('pointerdown', (e) => {
      if (this.look.id !== null) return;
      e.preventDefault();
      look.setPointerCapture(e.pointerId);
      Object.assign(this.look, { id: e.pointerId, x: e.clientX, y: e.clientY });
    });
    look.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.look.id) return;
      this.lookDX += e.clientX - this.look.x;
      this.lookDY += e.clientY - this.look.y;
      this.look.x = e.clientX;
      this.look.y = e.clientY;
    });
    const endLook = (e) => {
      if (e.pointerId === this.look.id) this.look.id = null;
    };
    look.addEventListener('pointerup', endLook);
    look.addEventListener('pointercancel', endLook);

    // Buttons: held while the finger is on them; each touch is one press.
    for (const el of root.querySelectorAll('.t-btn[data-action]')) {
      const action = el.dataset.action;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        this.held.add(action);
        this.pressed.add(action);
        el.classList.add('down');
        navigator.vibrate?.(8);
      });
      const up = () => {
        this.held.delete(action);
        el.classList.remove('down');
      };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    }
    root.querySelector('[data-ui="pause"]').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      onPause();
    });
    root.querySelector('[data-ui="fullscreen"]').addEventListener('click', () => enterFullscreen(true));
    // No browser gestures (scroll, zoom, long-press menu) on the controls.
    root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  drawKnob() {
    const s = this.stick;
    this.knob.style.transform = `translate(${s.x * STICK_RADIUS}px, ${-s.y * STICK_RADIUS}px)`;
  }

  /** Training only: the buttons that change the dummy. */
  setTraining(on) {
    this.root.classList.toggle('training', on);
  }

  show(on) {
    this.root.hidden = !on;
    if (!on) this.clear();
  }

  clear() {
    this.held.clear();
    this.pressed.clear();
    Object.assign(this.stick, { id: null, x: 0, y: 0 });
    this.look.id = null;
    this.lookDX = this.lookDY = 0;
    this.base.classList.remove('on');
    this.base.style.left = this.base.style.top = '';
    for (const el of this.root.querySelectorAll('.down')) el.classList.remove('down');
    this.drawKnob();
  }

  consume(action) {
    return this.pressed.delete(action);
  }

  /** Stick deflection 0…1 and direction (x right, y forward), with the dead zone taken out. */
  get move() {
    const { x, y } = this.stick;
    const m = Math.hypot(x, y);
    if (m < DEAD) return { x: 0, y: 0, mag: 0 };
    return { x: x / m, y: y / m, mag: Math.min(1, (m - DEAD) / (1 - DEAD)) };
  }
}

/** Full screen and landscape where the browser allows it (must run inside a tap). */
export function enterFullscreen(toggle = false) {
  const doc = document;
  if (doc.fullscreenElement) {
    if (toggle) doc.exitFullscreen?.().catch(() => {});
    return;
  }
  const el = doc.documentElement;
  const req = el.requestFullscreen ?? el.webkitRequestFullscreen;
  try {
    const p = req?.call(el, { navigationUI: 'hide' });
    Promise.resolve(p).then(() => screen.orientation?.lock?.('landscape')).catch(() => {});
  } catch {
    // iPhone Safari has no fullscreen for pages: the game still runs in the browser view.
  }
}
