import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCore, fixtureGrid } from './load-core.mjs';

const PL = loadCore();
const plain = (x) => JSON.parse(JSON.stringify(x));

test('nombres FR', () => {
  assert.equal(PL.num('102,5'), 102.5);
  assert.equal(PL.num(' 100 '), 100);
  assert.equal(PL.num(''), null);
  assert.equal(PL.num('back off'), null);
  assert.equal(PL.fmt(102.5), '102,5');
  assert.equal(PL.fmt(100), '100');
});

test('RPE multi-séries', () => {
  assert.equal(PL.encodeRpes([8, 8.5, 9]), '8 / 8,5 / 9');
  assert.equal(PL.encodeRpes([7]), '7');
  assert.deepEqual(plain(PL.decodeRpes('8/8.5')), [8, 8.5]);
  assert.deepEqual(plain(PL.decodeRpes('8 / 8,5 / 9')), [8, 8.5, 9]);
  assert.deepEqual(plain(PL.decodeRpes('')), []);
});

test('remarque avec charge', () => {
  assert.equal(PL.encodeRemark({ loads: [83, 83, 83], text: 'RAS' }), '83 kg — RAS');
  assert.equal(PL.encodeRemark({ loads: [83, 83, 80], text: 'RAS' }), '83 / 83 / 80 kg — RAS');
  assert.equal(PL.encodeRemark({ loads: [], text: 'x' }), 'x');
  assert.equal(PL.encodeRemark({ loads: [100], text: '' }), '100 kg');
  assert.deepEqual(plain(PL.decodeRemark('82,5 kg — dur')), { loads: [82.5], text: 'dur' });
  assert.deepEqual(plain(PL.decodeRemark('83 / 80 kg')), { loads: [83, 80], text: '' });
  assert.deepEqual(plain(PL.decodeRemark('dur')), { loads: [], text: 'dur' });
  assert.deepEqual(plain(PL.decodeRemark('')), { loads: [], text: '' });
});

test('back-off', () => {
  assert.equal(PL.backoffPct('back off 12%'), 12);
  assert.equal(PL.backoffPct('Back-off 10 %'), 10);
  assert.equal(PL.backoffPct('8'), null);
  assert.equal(PL.backoffLoad(120, 10), 107.5);
  assert.equal(PL.backoffLoad(97.5, 10), 87.5);
});

test('findCell par libellés', () => {
  const p = PL.parseProgram(fixtureGrid(PL));
  const t = { session: 1, exercise: 'Squat comp', occ: 0, line: 2, week: 3, field: 'rpeActual' };
  assert.deepEqual(plain(PL.findCell(p, t)), { row: 5, col: 15 });
  assert.deepEqual(plain(PL.findCell(p, { ...t, field: 'remark' })), { row: 5, col: 16 });
  assert.deepEqual(plain(PL.findCell(p, { session: 2, week: 3, field: 'pain' })), { row: 89, col: 3 });
  assert.equal(PL.findCell(p, { ...t, line: 9 }), null);
  assert.equal(PL.findCell(p, { ...t, field: 'load' }), null);
});

test('findCell après insertion d\'une ligne par le coach', () => {
  const grid = fixtureGrid(PL);
  grid.splice(2, 0, new Array(grid[0].length).fill(''));
  const p = PL.parseProgram(grid);
  const t = { session: 1, exercise: 'Squat comp', occ: 0, line: 2, week: 3, field: 'rpeActual' };
  assert.deepEqual(plain(PL.findCell(p, t)), { row: 6, col: 15 });
});

test('remarque : texte commençant par une charge n\'est pas une charge', () => {
  assert.deepEqual(plain(PL.decodeRemark('5 kg de moins que prévu')), { loads: [], text: '5 kg de moins que prévu' });
});

test('remarque : charge inconnue conserve l\'alignement des séries', () => {
  assert.equal(PL.encodeRemark({ loads: [null, 80], text: '' }), '? / 80 kg');
  assert.deepEqual(plain(PL.decodeRemark('? / 80 kg — ok')), { loads: [null, 80], text: 'ok' });
});
