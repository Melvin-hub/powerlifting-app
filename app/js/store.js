// État local persistant : réglages, copie des onglets, file d'attente des saisies.
const K = { settings: 'pl.settings', queue: 'pl.queue', cache: 'pl.cache.' };

export function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

const sameTarget = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createStore(storage = globalThis.localStorage) {
  const read = (k, d) => {
    try { const v = storage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; }
  };
  const write = (k, v) => storage.setItem(k, JSON.stringify(v));

  const api = {
    getSettings: () => read(K.settings, {}),
    setSettings: (patch) => write(K.settings, { ...api.getSettings(), ...patch }),
    getCache: (blockKey) => read(K.cache + blockKey, null),
    setCache: (blockKey, v) => write(K.cache + blockKey, v),
    getQueue: () => read(K.queue, []),
    replaceQueue: (items) => write(K.queue, items),
    enqueue(item) {
      const q = api.getQueue();
      const i = q.findIndex((x) => x.blockKey === item.blockKey && sameTarget(x.target, item.target));
      if (i >= 0) {
        q[i] = { ...q[i], ...item, id: q[i].id, expected: q[i].expected };
      } else {
        q.push({ ...item, id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7) });
      }
      write(K.queue, q);
    },
    dismiss(id) { write(K.queue, api.getQueue().filter((x) => x.id !== id)); },
    // 'mine' : renvoyer ma valeur en acceptant la valeur actuelle du Sheet comme base.
    // 'sheet' : abandonner ma saisie.
    resolveConflict(id, choice) {
      const q = api.getQueue();
      const i = q.findIndex((x) => x.id === id);
      if (i < 0) return;
      if (choice === 'mine') {
        const { conflict, ...rest } = q[i];
        q[i] = { ...rest, expected: conflict };
      } else q.splice(i, 1);
      write(K.queue, q);
    },
  };
  return api;
}
