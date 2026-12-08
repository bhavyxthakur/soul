// Player key bindings: two slots per action, saved in localStorage.
//
// A binding code is a KeyboardEvent.code ('KeyW', 'Space', 'ShiftLeft', …),
// a mouse button ('Mouse0' left, 'Mouse1' middle, 'Mouse2' right, 'Mouse3'/'Mouse4' side),
// optionally prefixed with 'Shift+' for a Shift combo ('Shift+Mouse0').

import { Emitter } from './emitter.js';
import { store } from './store.js';

const STORE_KEY = 'sla.bindings.v1';

/** Rebindable gameplay actions, in display order. */
export const ACTIONS = [
  ['forward', 'Move forward'],
  ['back', 'Move back'],
  ['left', 'Move left'],
  ['right', 'Move right'],
  ['light', 'Light attack'],
  ['heavy', 'Heavy attack (hold to charge)'],
  ['dodge', 'Roll (tap) / Sprint (hold)'],
  ['jump', 'Jump'],
  ['guard', 'Guard / Deflect (tap just before a hit)'],
  ['lockOn', 'Lock-on'],
  ['walk', 'Walk toggle'],
];

export const DEFAULT_BINDINGS = {
  forward: ['KeyW', null],
  back: ['KeyS', null],
  left: ['KeyA', null],
  right: ['KeyD', null],
  light: ['Mouse0', null],
  heavy: ['Shift+Mouse0', null],
  dodge: ['Space', null],
  jump: ['KeyF', null],
  guard: ['Mouse2', null],
  lockOn: ['KeyQ', 'Mouse1'],
  walk: ['KeyC', null],
};

/** Fixed keys (not rebindable). Training shortcuts lose to a gameplay binding on the same key. */
export const FIXED_BINDINGS = {
  debug: ['F3'],
  dummyMode: ['KeyN'],
  weapon1: ['Digit1'],
  weapon2: ['Digit2'],
  weapon3: ['Digit3'],
  dummyWeapon: ['KeyM'],
};

const RESERVED = { Escape: 'Esc is reserved for the menu.', F3: 'F3 is reserved for the debug view.' };

const MOUSE_NAMES = ['LMB', 'MMB', 'RMB', 'Mouse 4', 'Mouse 5'];
const SPECIAL_NAMES = {
  Space: 'Space',
  ShiftLeft: 'L-Shift',
  ShiftRight: 'R-Shift',
  ControlLeft: 'L-Ctrl',
  ControlRight: 'R-Ctrl',
  AltLeft: 'L-Alt',
  AltRight: 'R-Alt',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  CapsLock: 'Caps',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

/** Human-readable label for a binding code. */
export function keyLabel(code) {
  if (!code) return '—';
  if (code.startsWith('Shift+')) return `Shift+${keyLabel(code.slice(6))}`;
  let m;
  if ((m = code.match(/^Mouse(\d)$/))) return MOUSE_NAMES[+m[1]] ?? `Mouse ${+m[1] + 1}`;
  if ((m = code.match(/^Key(.)$/))) return m[1];
  if ((m = code.match(/^Digit(.)$/))) return m[1];
  if ((m = code.match(/^Numpad(.+)$/))) return `Num ${m[1]}`;
  return SPECIAL_NAMES[code] ?? code;
}

function cloneDefaults() {
  return Object.fromEntries(Object.entries(DEFAULT_BINDINGS).map(([k, v]) => [k, [...v]]));
}

/** Events: 'change' */
export class Bindings extends Emitter {
  constructor() {
    super();
    this.map = cloneDefaults();
    try {
      const saved = JSON.parse(store.get(STORE_KEY));
      const fresh = []; // actions added after the bindings were saved keep their defaults…
      for (const [action] of ACTIONS) {
        const s = saved?.[action];
        if (Array.isArray(s) && s.length === 2) this.map[action] = s.map((c) => (typeof c === 'string' && c ? c : null));
        else fresh.push(action);
      }
      // …unless the player already uses that key for something else.
      const used = new Set(ACTIONS.filter(([a]) => !fresh.includes(a)).flatMap(([a]) => this.map[a]));
      for (const a of fresh) this.map[a] = this.map[a].map((c) => (used.has(c) ? null : c));
    } catch {
      /* corrupt storage → defaults */
    }
    this.rebuild();
  }

  /** Codes bound to an action (gameplay or fixed). */
  get(action) {
    return this.lists[action] ?? [];
  }

  isBound(code) {
    return this.all.has(code);
  }

  /**
   * Bind `code` to action/slot. The code is removed from wherever else it was bound.
   * @returns {{ error?: string, movedFrom?: string }}
   */
  set(action, slot, code) {
    if (RESERVED[code]) return { error: RESERVED[code] };
    let movedFrom;
    for (const [other, label] of ACTIONS) {
      this.map[other].forEach((c, i) => {
        if (c === code && !(other === action && i === slot)) {
          this.map[other][i] = null;
          if (other !== action) movedFrom = label;
        }
      });
    }
    this.map[action][slot] = code;
    this.commit();
    return { movedFrom };
  }

  clear(action, slot) {
    this.map[action][slot] = null;
    this.commit();
  }

  reset() {
    this.map = cloneDefaults();
    this.commit();
  }

  /** Display label for an action: all its bindings, e.g. "Q / MMB". */
  label(action) {
    const codes = this.get(action);
    return codes.length ? codes.map(keyLabel).join(' / ') : '—';
  }

  commit() {
    store.set(STORE_KEY, JSON.stringify(this.map));
    this.rebuild();
    this.emit('change');
  }

  rebuild() {
    this.lists = {};
    for (const [action] of ACTIONS) this.lists[action] = this.map[action].filter(Boolean);
    const gameplay = new Set(Object.values(this.lists).flat());
    for (const [action, codes] of Object.entries(FIXED_BINDINGS)) this.lists[action] = codes.filter((c) => !gameplay.has(c));
    this.all = new Set(Object.values(this.lists).flat());
  }
}
