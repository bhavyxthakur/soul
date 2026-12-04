// localStorage that never throws (blocked storage, private mode, sandboxed iframes):
// settings then simply don't persist instead of breaking the game.

export const store = {
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, String(value));
    } catch {
      /* not persisted */
    }
  },
};
