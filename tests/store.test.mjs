import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage } from '../app/js/store.js';
import { flush } from '../app/js/sync.js';

const t1 = { session: 1, exercise: 'Squat comp', occ: 0, line: 0, week: 1, field: 'rpeActual' };
const item = (o = {}) => ({ blockKey: 'ID|Bloc', spreadsheetId: 'ID', sheetName: 'Bloc', target: t1, value: '8', expected: '', ...o });

test('enqueue fusionne par cellule : dernière valeur, premier expected', () => {
  const s = createStore(memoryStorage());
  s.enqueue(item({ value: '8', expected: '' }));
  s.enqueue(item({ value: '8 / 9', expected: '8' }));
  const q = s.getQueue();
  assert.equal(q.length, 1);
  assert.equal(q[0].value, '8 / 9');
  assert.equal(q[0].expected, '');
});

test('la file survit à une relance de l\'appli', () => {
  const storage = memoryStorage();
  createStore(storage).enqueue(item());
  assert.equal(createStore(storage).getQueue().length, 1);
});

test('réglages et cache', () => {
  const s = createStore(memoryStorage());
  s.setSettings({ rest: 120 });
  s.setSettings({ token: 'x' });
  assert.deepEqual(s.getSettings(), { rest: 120, token: 'x' });
  s.setCache('k', { grid: [['a']], merges: [], fetchedAt: 1 });
  assert.deepEqual(s.getCache('k').grid, [['a']]);
});

function fakeApi(statuses) {
  const calls = [];
  return { calls, async writeEntries(id, name, entries) {
    calls.push({ id, name, entries });
    if (statuses === 'offline') throw new Error('network');
    return entries.map((_, i) => statuses[i]);
  } };
}

test('flush : ok retiré et cache mis à jour, conflit gardé, notfound gardé comme orphelin', async () => {
  const s = createStore(memoryStorage());
  s.setCache('ID|Bloc', { grid: Array.from({ length: 5 }, () => Array(10).fill('')), merges: [], fetchedAt: 1 });
  s.enqueue(item({ cell: { row: 3, col: 7 } }));
  s.enqueue(item({ target: { ...t1, line: 1 }, cell: { row: 4, col: 7 } }));
  s.enqueue(item({ target: { ...t1, line: 2 } }));
  const api = fakeApi([{ status: 'ok' }, { status: 'conflict', current: '9' }, { status: 'notfound' }]);
  const r = await flush(s, api);
  assert.equal(r.sent, 1);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.conflicts[0].current, '9');
  assert.equal(r.notfound.length, 1);
  const q = s.getQueue();
  assert.equal(q.length, 2);
  assert.equal(q[0].conflict, '9');
  assert.equal(q[1].orphan, 'notfound');
  assert.equal(s.getCache('ID|Bloc').grid[3][7], '8');
  // un conflit en attente n'est pas renvoyé
  const api2 = fakeApi([]);
  await flush(s, api2);
  assert.equal(api2.calls.length, 0);
});

test('flush hors ligne : file intacte', async () => {
  const s = createStore(memoryStorage());
  s.enqueue(item());
  const r = await flush(s, fakeApi('offline'));
  assert.ok(r.error);
  assert.equal(s.getQueue().length, 1);
});

test('résolution de conflit', () => {
  const s = createStore(memoryStorage());
  s.enqueue(item());
  const [q] = s.getQueue();
  s.replaceQueue([{ ...q, conflict: '9' }]);
  s.resolveConflict(q.id, 'mine');
  assert.equal(s.getQueue()[0].expected, '9');
  assert.equal(s.getQueue()[0].conflict, undefined);
  s.replaceQueue([{ ...s.getQueue()[0], conflict: '7' }]);
  s.resolveConflict(q.id, 'sheet');
  assert.equal(s.getQueue().length, 0);
});

test('saisie modifiée pendant l\'envoi : repart avec la valeur envoyée comme base', async () => {
  const s = createStore(memoryStorage());
  s.enqueue(item({ value: '8', expected: '' }));
  const api = { async writeEntries() { s.enqueue(item({ value: '8,5', expected: 'ignoré' })); return [{ status: 'ok' }]; } };
  await flush(s, api);
  const q = s.getQueue();
  assert.equal(q.length, 1);
  assert.equal(q[0].value, '8,5');
  assert.equal(q[0].expected, '8');
});

test('erreur sur une case : gardée, les autres partent', async () => {
  const s = createStore(memoryStorage());
  s.enqueue(item());
  s.enqueue(item({ target: { ...t1, line: 1 } }));
  const r = await flush(s, fakeApi([{ status: 'error', message: 'protégée' }, { status: 'ok' }]));
  assert.equal(r.sent, 1);
  assert.equal(r.errors.length, 1);
  assert.equal(s.getQueue().length, 1);
  assert.equal(s.getQueue()[0].conflict, undefined);
});

test('onglet disparu : saisies gardées comme orphelines', async () => {
  const s = createStore(memoryStorage());
  s.enqueue(item());
  const api = { async writeEntries() { const e = new Error('Onglet introuvable'); e.code = 'sheet'; throw e; } };
  await flush(s, api);
  assert.equal(s.getQueue()[0].orphan, 'sheet');
  const api2 = fakeApi([]);
  await flush(s, api2);
  assert.equal(api2.calls.length, 0);
  s.dismiss(s.getQueue()[0].id);
  assert.equal(s.getQueue().length, 0);
});
