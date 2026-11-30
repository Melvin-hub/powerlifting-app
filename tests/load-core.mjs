// Charge app/js/pl-core.js (script classique partagé avec Apps Script) dans un contexte vm.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
export const ROOT = root;
export const CORE_SRC = readFileSync(root + 'app/js/pl-core.js', 'utf8');

export function loadCore() {
  const ctx = {};
  vm.createContext(ctx);
  vm.runInContext(CORE_SRC, ctx);
  return ctx.PL;
}

// Lecture seule de la fixture : ne jamais écrire dans src/.
export function fixtureGrid(PL) {
  return PL.parseCsv(readFileSync(root + 'tests/fixtures/programme-fictif.csv', 'utf8'));
}
