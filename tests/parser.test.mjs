import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { loadCore, fixtureGrid, ROOT } from './load-core.mjs';

const PL = loadCore();
const plain = (x) => JSON.parse(JSON.stringify(x));

test('parseCsv gère guillemets et virgules', () => {
  assert.deepEqual(plain(PL.parseCsv('a,"1,5",c\n"x ""y""",,\n')), [['a', '1,5', 'c'], ['x "y"', '', '']]);
});

test('semaines et séances', () => {
  const p = PL.parseProgram(fixtureGrid(PL));
  assert.deepEqual(plain(p.weeks), [1, 2, 3, 4]);
  assert.deepEqual(plain(p.sessions.map((s) => s.num)), [1, 2, 3, 4]);
});

test('séance 1 : exercices et lignes', () => {
  const s1 = PL.parseProgram(fixtureGrid(PL)).sessions[0];
  assert.deepEqual(plain(s1.exercises.map((e) => [e.name, e.lines.length])),
    [['Squat comp', 3], ['Bench comp', 3], ['Traction', 1], ['Rowing haltère', 1], ['Curl barre', 1]]);
  const w2 = s1.exercises[0].lines[0].weeks[2];
  assert.equal(w2.rpePlanned, '4');
  assert.equal(w2.load, '87,5');
  assert.deepEqual(plain(w2.cells.rpeActual), { row: 3, col: 11 });
  assert.deepEqual(plain(w2.cells.remark), { row: 3, col: 12 });
});

test('séance 2 : ligne back-off', () => {
  const l = PL.parseProgram(fixtureGrid(PL)).sessions[1].exercises[0].lines[1];
  assert.equal(l.sets, 2);
  assert.equal(l.reps, 3);
  assert.equal(l.weeks[1].rpePlanned, 'back off 10%');
  assert.equal(l.weeks[1].load, '');
});

test('séance 3 : deadlift tempo et deadlift comp distincts', () => {
  const s3 = PL.parseProgram(fixtureGrid(PL)).sessions[2];
  assert.deepEqual(plain(s3.exercises.slice(0, 2).map((e) => e.name)), ['Deadlift pause genoux', 'Deadlift comp']);
});

test('tableaux douleur et forme', () => {
  const { wellness } = PL.parseProgram(fixtureGrid(PL));
  assert.deepEqual(plain(wellness.pain.weeks[1][1]), { row: 87, col: 2, value: '' });
  assert.deepEqual(plain(wellness.form.weeks[6][4]), { row: 92, col: 14, value: '' });
});

test('forme Sheet (fusions) = forme CSV', () => {
  const csv = fixtureGrid(PL);
  const p1 = PL.parseProgram(csv);
  // Simule le Sheet : valeurs uniquement en haut-gauche + plages fusionnées.
  const merges = [];
  const grid = csv.map((r) => r.slice());
  for (const s of p1.sessions) {
    const rows = s.exercises.flatMap((e) => e.lines.map((l) => l.row));
    const top = rows[0] - (s.num === 1 ? 1 : 0); // Séance 1 démarre sur la ligne d'en-tête
    const h = rows[rows.length - 1] - top + 1;
    merges.push({ r: top, c: 0, h, w: 2 });
    for (const e of s.exercises) {
      if (e.lines.length > 1) merges.push({ r: e.lines[0].row, c: 2, h: e.lines.length, w: 1 });
    }
  }
  const p2 = PL.parseProgram(grid, merges);
  assert.deepEqual(plain(p2.sessions), plain(p1.sessions));
});

test('valeurs recopiées partout (Sheet aplati) = forme CSV', () => {
  const csv = fixtureGrid(PL);
  const p1 = PL.parseProgram(csv);
  const grid = PL.fillMerges(csv, []);
  for (const s of p1.sessions) for (const e of s.exercises) for (const l of e.lines) {
    grid[l.row][0] = 'Seance ' + s.num;
    grid[l.row][2] = e.name;
  }
  assert.deepEqual(plain(PL.parseProgram(grid).sessions), plain(p1.sessions));
});

test('sans tableaux bien-être', () => {
  const grid = fixtureGrid(PL).slice(0, 40);
  const p = PL.parseProgram(grid);
  assert.equal(p.wellness.pain, null);
  assert.equal(p.wellness.form, null);
  assert.equal(p.sessions.length, 4);
});

test('relit les valeurs saisies', () => {
  const grid = fixtureGrid(PL);
  grid[3][7] = '8 / 8,5';
  grid[87][2] = '3';
  const p = PL.parseProgram(grid);
  assert.equal(p.sessions[0].exercises[0].lines[0].weeks[1].rpeActual, '8 / 8,5');
  assert.equal(p.wellness.pain.weeks[1][1].value, '3');
});

test('reps non numériques : l\'exercice reste bien attribué', () => {
  const grid = fixtureGrid(PL);
  // Séance 3 : Oiseau (ligne 29) en "12-15" + une 2e ligne sans nom
  const fp = grid.findIndex((r) => r[2].trim() === 'Oiseau');
  grid[fp][4] = '12-15';
  grid[fp + 1] = grid[fp].slice(); grid[fp + 1][2] = ''; grid[fp + 1][3] = '2'; grid[fp + 1][4] = '15';
  const s3 = PL.parseProgram(grid).sessions[2];
  const ex = s3.exercises.find((e) => e.name === 'Oiseau');
  assert.ok(ex, 'Oiseau présent');
  assert.equal(ex.lines.length, 2);
  assert.equal(ex.lines[0].reps, '12-15');
  assert.equal(ex.lines[1].reps, 15);
  assert.equal(s3.exercises.find((e) => e.name === 'Dips lestés').lines.length, 1);
});

// Exports réels du coach dans src/ (non versionnés, lecture seule) : vérifiés s'ils sont présents.
const SRC = ROOT + 'src/';
for (const f of existsSync(SRC) ? readdirSync(SRC).filter((x) => x.endsWith('.csv')) : []) {
  test('export du coach lisible : ' + f, () => {
    const p = PL.parseProgram(PL.parseCsv(readFileSync(SRC + f, 'utf8')));
    assert.ok(p.weeks.length > 0, 'semaines trouvées');
    assert.ok(p.sessions.length > 0 && p.sessions.every((s) => s.exercises.length > 0), 'séances trouvées');
  });
}
