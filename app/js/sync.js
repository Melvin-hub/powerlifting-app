// Envoi de la file d'attente vers le Sheet, par lots (un lot par onglet).
// Une saisie n'est jamais supprimée sans accord : les cases introuvables deviennent « orphelines ».
export const isPending = (x) => x.conflict === undefined && x.orphan === undefined;

export async function flush(store, api) {
  const out = { sent: 0, conflicts: [], notfound: [], errors: [], error: null };
  const before = store.getQueue();
  const groups = new Map();
  for (const it of before.filter(isPending)) {
    if (!groups.has(it.blockKey)) groups.set(it.blockKey, []);
    groups.get(it.blockKey).push(it);
  }
  const marks = new Map(); // id -> {ok} | {conflict} | {orphan}
  for (const [blockKey, items] of groups) {
    let results;
    try {
      results = await api.writeEntries(items[0].spreadsheetId, items[0].sheetName,
        items.map((x) => ({ target: x.target, value: x.value, expected: x.expected })));
    } catch (e) {
      if (e.code === 'sheet') items.forEach((it) => marks.set(it.id, { orphan: 'sheet' }));
      else out.error = e;
      continue;
    }
    const cache = store.getCache(blockKey);
    items.forEach((it, i) => {
      const r = results[i] || {};
      if (r.status === 'ok') {
        out.sent++;
        marks.set(it.id, { ok: it.value });
        if (cache && it.cell && cache.grid[it.cell.row]) cache.grid[it.cell.row][it.cell.col] = it.value;
      } else if (r.status === 'conflict') {
        marks.set(it.id, { conflict: r.current });
        out.conflicts.push({ item: it, current: r.current });
      } else if (r.status === 'notfound') {
        marks.set(it.id, { orphan: 'notfound' });
        out.notfound.push(it);
      } else {
        out.errors.push({ item: it, message: r.message });
      }
    });
    if (cache) store.setCache(blockKey, cache);
  }
  // Relire la file : des saisies ont pu arriver pendant l'envoi.
  const fresh = [];
  for (const x of store.getQueue()) {
    const m = marks.get(x.id);
    if (!m) { fresh.push(x); continue; }
    const sent = before.find((y) => y.id === x.id);
    const changed = sent && sent.value !== x.value;
    if ('ok' in m) {
      // Modifiée pendant l'envoi : repartir avec ce qui vient d'être écrit comme base.
      if (changed) fresh.push({ ...x, expected: m.ok });
    } else if (changed) {
      fresh.push(x); // nouvelle valeur saisie entre-temps : on retente normalement
    } else {
      fresh.push({ ...x, ...m });
    }
  }
  store.replaceQueue(fresh);
  return out;
}
