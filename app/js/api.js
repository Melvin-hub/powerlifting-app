/* global PL */
// Accès au Sheet : via la passerelle Apps Script, ou en mode démo (copie locale du programme).

export function createApi({ url, token }) {
  async function call(payload) {
    // text/plain évite le pré-contrôle CORS, que Apps Script ne gère pas.
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token, ...payload }),
      redirect: 'follow',
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (!data.ok) {
      const e = new Error(data.error === 'auth' ? 'Code secret refusé' : data.error === 'sheet' ? 'Onglet introuvable'
        : data.error === 'spreadsheet' ? 'Sheet inaccessible (droits ?)'
        : data.error === 'forbidden' ? 'Ce Sheet n\'est pas autorisé dans le script (SHEET_IDS)'
        : data.error === 'config' ? 'Script incomplet : propriété SHEET_IDS manquante' : (data.message || data.error));
      e.fatal = true;
      e.code = data.error;
      throw e;
    }
    return data;
  }
  return {
    async listSheets(spreadsheetId) { return (await call({ action: 'listSheets', spreadsheetId })).sheets; },
    async readSheet(spreadsheetId, sheetName) {
      const d = await call({ action: 'readSheet', spreadsheetId, sheetName });
      return { grid: d.grid, merges: d.merges };
    },
    async writeEntries(spreadsheetId, sheetName, entries) {
      return (await call({ action: 'writeEntries', spreadsheetId, sheetName, entries })).results;
    },
  };
}

const DEMO_KEY = 'pl.demo.grid';
export const DEMO_SHEET = 'Démo (Bloc 1)';

// Même comportement que la passerelle, sur une copie stockée dans le téléphone.
export function createDemoApi(storage = globalThis.localStorage) {
  async function grid() {
    const saved = storage.getItem(DEMO_KEY);
    if (saved) return JSON.parse(saved);
    const res = await fetch('demo/programme-demo.csv');
    const g = PL.parseCsv(await res.text());
    storage.setItem(DEMO_KEY, JSON.stringify(g));
    return g;
  }
  const norm = (x) => String(x == null ? '' : x).trim().replace(/\./g, ',');
  return {
    async listSheets() { return [DEMO_SHEET]; },
    async readSheet() { return { grid: await grid(), merges: [] }; },
    async writeEntries(_id, _name, entries) {
      const g = await grid();
      const program = PL.parseProgram(g, []);
      const results = entries.map((en) => {
        const pos = PL.findCell(program, en.target);
        if (!pos) return { status: 'notfound' };
        const current = g[pos.row][pos.col] || '';
        if (norm(current) === norm(en.value)) return { status: 'ok' };
        if (norm(current) !== norm(en.expected)) return { status: 'conflict', current };
        g[pos.row][pos.col] = String(en.value);
        return { status: 'ok' };
      });
      storage.setItem(DEMO_KEY, JSON.stringify(g));
      return results;
    },
  };
}
