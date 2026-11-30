import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ROOT, CORE_SRC, loadCore, fixtureGrid } from './load-core.mjs';

const CODE = readFileSync(ROOT + 'apps-script/Code.gs', 'utf8');

function makeEnv(grid, { token = 'secret', merges = [] } = {}) {
  const g = grid.map((r) => r.slice());
  const written = [];
  const sheet = {
    getDataRange: () => ({
      getDisplayValues: () => g.map((r) => r.slice()),
      getMergedRanges: () => merges.map((m) => ({
        getRow: () => m.r + 1, getColumn: () => m.c + 1, getNumRows: () => m.h, getNumColumns: () => m.w,
      })),
    }),
    getRange: (r, c) => ({
      getDisplayValue: () => (g[r - 1] && g[r - 1][c - 1]) || '',
      setValue: (v) => { g[r - 1][c - 1] = String(v); written.push({ r: r - 1, c: c - 1, v }); },
    }),
    getName: () => 'Bloc 1 30/11',
  };
  const ss = { getSheets: () => [sheet], getSheetByName: (n) => (n === 'Bloc 1 30/11' ? sheet : null) };
  const ctx = {
    SpreadsheetApp: { openById: (id) => { if (id !== 'ID') throw new Error('nope'); return ss; }, flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (k === 'TOKEN' ? token : null) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => ({ body: s, setMimeType() { return this; } }),
    },
  };
  vm.createContext(ctx);
  vm.runInContext(CORE_SRC, ctx);
  vm.runInContext(CODE, ctx);
  const call = (payload) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(payload) } }).body);
  return { call, g, written };
}

const PL = loadCore();
const base = { token: 'secret', spreadsheetId: 'ID', sheetName: 'Bloc 1 30/11' };
const target = { session: 1, exercise: 'Squat comp', occ: 0, line: 0, week: 1, field: 'rpeActual' };

test('jeton incorrect refusé', () => {
  const { call } = makeEnv(fixtureGrid(PL));
  assert.deepEqual(call({ ...base, token: 'x', action: 'listSheets' }), { ok: false, error: 'auth' });
});

test('listSheets et readSheet', () => {
  const { call } = makeEnv(fixtureGrid(PL), { merges: [{ r: 2, c: 0, h: 13, w: 2 }] });
  assert.deepEqual(call({ ...base, action: 'listSheets' }), { ok: true, sheets: ['Bloc 1 30/11'] });
  const r = call({ ...base, action: 'readSheet' });
  assert.equal(r.ok, true);
  assert.equal(r.grid[3][2], 'Squat comp');
  assert.deepEqual(r.merges, [{ r: 2, c: 0, h: 13, w: 2 }]);
});

test('onglet inconnu', () => {
  const { call } = makeEnv(fixtureGrid(PL));
  assert.deepEqual(call({ ...base, sheetName: 'Nope', action: 'readSheet' }), { ok: false, error: 'sheet' });
});

test('writeEntries écrit la bonne cellule', () => {
  const { call, g } = makeEnv(fixtureGrid(PL));
  const r = call({ ...base, action: 'writeEntries', entries: [
    { target, value: '8 / 8,5', expected: '' },
    { target: { session: 2, week: 3, field: 'pain' }, value: '4', expected: '' },
  ] });
  assert.deepEqual(r, { ok: true, results: [{ status: 'ok' }, { status: 'ok' }] });
  assert.equal(g[3][7], '8 / 8,5');
  assert.equal(g[89][3], '4');
});

test('conflit : rien écrasé', () => {
  const grid = fixtureGrid(PL);
  grid[3][7] = '9';
  const { call, g } = makeEnv(grid);
  const r = call({ ...base, action: 'writeEntries', entries: [{ target, value: '8', expected: '' }] });
  assert.deepEqual(r, { ok: true, results: [{ status: 'conflict', current: '9' }] });
  assert.equal(g[3][7], '9');
});

test('expected tolère point/virgule', () => {
  const grid = fixtureGrid(PL);
  grid[3][7] = '8,5';
  const { call, g } = makeEnv(grid);
  const r = call({ ...base, action: 'writeEntries', entries: [{ target, value: '9', expected: '8.5' }] });
  assert.equal(r.results[0].status, 'ok');
  assert.equal(g[3][7], '9');
});

test('cible introuvable et champ interdit', () => {
  const { call, written } = makeEnv(fixtureGrid(PL));
  const r = call({ ...base, action: 'writeEntries', entries: [
    { target: { ...target, line: 7 }, value: '8', expected: '' },
    { target: { ...target, field: 'load' }, value: '200', expected: '100' },
  ] });
  assert.deepEqual(r.results.map((x) => x.status), ['notfound', 'notfound']);
  assert.equal(written.length, 0);
});
