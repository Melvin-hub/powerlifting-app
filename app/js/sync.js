// Envoi de la file d'attente vers le Sheet, par lots (un lot par onglet).
export async function flush(store, api) {
  const out = { sent: 0, conflicts: [], notfound: [], error: null };
  const queue = store.getQueue();
  const pending = queue.filter((x) => x.conflict === undefined);
  const groups = new Map();
  for (const it of pending) {
    if (!groups.has(it.blockKey)) groups.set(it.blockKey, []);
    groups.get(it.blockKey).push(it);
  }
  const done = new Set();
  const conflicts = new Map();
  for (const [blockKey, items] of groups) {
    let results;
    try {
      results = await api.writeEntries(items[0].spreadsheetId, items[0].sheetName,
        items.map((x) => ({ target: x.target, value: x.value, expected: x.expected })));
    } catch (e) {
      out.error = e;
      continue;
    }
    const cache = store.getCache(blockKey);
    items.forEach((it, i) => {
      const r = results[i] || {};
      if (r.status === 'ok') {
        out.sent++;
        done.add(it.id);
        if (cache && it.cell && cache.grid[it.cell.row]) cache.grid[it.cell.row][it.cell.col] = it.value;
      } else if (r.status === 'conflict') {
        conflicts.set(it.id, r.current);
        out.conflicts.push({ item: it, current: r.current });
      } else if (r.status === 'notfound') {
        done.add(it.id);
        out.notfound.push(it);
      }
    });
    if (cache) store.setCache(blockKey, cache);
  }
  // Relire la file : des saisies ont pu arriver pendant l'envoi.
  const fresh = store.getQueue()
    .filter((x) => !(done.has(x.id) && sentUnchanged(x, queue)))
    .map((x) => (conflicts.has(x.id) ? { ...x, conflict: conflicts.get(x.id) } : x));
  store.replaceQueue(fresh);
  return out;
}

// Une entrée modifiée pendant l'envoi doit repartir avec sa nouvelle valeur.
function sentUnchanged(x, before) {
  const b = before.find((y) => y.id === x.id);
  return b && b.value === x.value;
}
