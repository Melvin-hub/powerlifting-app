// Chrono de repos basé sur une heure de fin : juste même écran verrouillé ou appli relancée.
const KEY = 'pl.timer';

export function createTimer({ now = Date.now, storage = globalThis.localStorage } = {}) {
  let s = { endAt: null, pausedLeft: null, total: 0 };
  try { s = { ...s, ...JSON.parse(storage.getItem(KEY) || '{}') }; } catch { /* état par défaut */ }
  const save = () => { try { storage.setItem(KEY, JSON.stringify(s)); } catch { /* stockage indisponible */ } };

  const t = {
    start(sec) { s = { endAt: now() + sec * 1000, pausedLeft: null, total: sec }; save(); },
    pause() { if (s.endAt != null) { s.pausedLeft = t.remainingMs(); s.endAt = null; save(); } },
    resume() { if (s.pausedLeft != null) { s.endAt = now() + s.pausedLeft; s.pausedLeft = null; save(); } },
    reset() { s = { endAt: null, pausedLeft: null, total: 0 }; save(); },
    add(sec) {
      if (s.endAt != null) s.endAt = Math.max(now(), s.endAt) + sec * 1000;
      else if (s.pausedLeft != null) s.pausedLeft += sec * 1000;
      else { t.start(sec); return; }
      s.total += sec; save();
    },
    remainingMs() {
      if (s.endAt != null) return Math.max(0, s.endAt - now());
      if (s.pausedLeft != null) return s.pausedLeft;
      return 0;
    },
    remaining: () => Math.ceil(t.remainingMs() / 1000),
    total: () => s.total,
    state() {
      if (s.pausedLeft != null) return 'paused';
      if (s.endAt == null) return 'idle';
      return t.remainingMs() > 0 ? 'running' : 'done';
    },
  };
  return t;
}
