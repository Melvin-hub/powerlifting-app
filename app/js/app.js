/* global PL */
import { createStore } from './store.js';
import { flush, isPending } from './sync.js';
import { createTimer } from './timer.js';
import { createApi, createDemoApi, DEMO_SHEET } from './api.js';

const store = createStore();
const timer = createTimer();
const $ = (sel, el = document) => el.querySelector(sel);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
};

const ui = { week: null, session: null, syncing: false, lastError: null, notice: null };

/* ---------- Configuration ---------- */
function settings() { return { rest: 180, ...store.getSettings() }; }
function isDemo() { return settings().mode === 'demo'; }
function api() {
  const s = settings();
  return isDemo() ? createDemoApi() : createApi({ url: s.scriptUrl, token: s.token });
}
function blockRef() {
  const s = settings();
  if (isDemo()) return { spreadsheetId: 'demo', sheetName: DEMO_SHEET, blockKey: 'demo|' + DEMO_SHEET };
  if (!s.spreadsheetId || !s.sheetName) return null;
  return { spreadsheetId: s.spreadsheetId, sheetName: s.sheetName, blockKey: s.spreadsheetId + '|' + s.sheetName };
}
function configured() {
  const s = settings();
  return isDemo() || (s.scriptUrl && s.token && s.spreadsheetId && s.sheetName);
}
export function sheetIdFromUrl(u) {
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(u || '');
  return m ? m[1] : (u || '').trim();
}

/* ---------- Données : cache du Sheet + saisies en attente ---------- */
function pendingFor(blockKey) { return store.getQueue().filter((x) => x.blockKey === blockKey); }

function currentData() {
  const ref = blockRef();
  const cache = ref && store.getCache(ref.blockKey);
  if (!cache) return null;
  const grid = cache.grid.map((r) => r.slice());
  for (const it of pendingFor(ref.blockKey)) {
    if (it.cell && it.orphan === undefined && grid[it.cell.row]) grid[it.cell.row][it.cell.col] = it.value;
  }
  return { ref, cache, program: PL.parseProgram(grid, cache.merges) };
}

// Lecture et envoi ne se chevauchent jamais : une lecture faite avant une écriture
// écraserait la copie locale avec une version périmée.
let netChain = Promise.resolve();
function exclusive(fn) {
  const p = netChain.then(fn);
  netChain = p.catch(() => {});
  return p;
}

function refresh(opts) { return exclusive(() => doRefresh(opts)); }
async function doRefresh({ quiet = false } = {}) {
  const ref = blockRef();
  if (!ref) return;
  try {
    const { grid, merges } = await api().readSheet(ref.spreadsheetId, ref.sheetName);
    store.setCache(ref.blockKey, { grid, merges, fetchedAt: Date.now() });
    // Le coach a pu déplacer des lignes : recaler la position des saisies en attente.
    const program = PL.parseProgram(grid, merges);
    store.replaceQueue(store.getQueue().map((it) => (it.blockKey === ref.blockKey
      ? { ...it, cell: PL.findCell(program, it.target) } : it)));
    ui.lastError = null;
    if (!quiet) toast('Programme à jour');
  } catch (e) {
    ui.lastError = e.message;
    if (!quiet || e.fatal) toast(store.getCache(ref.blockKey) ? 'Hors ligne : programme en cache' : 'Impossible de charger : ' + e.message);
  }
  render();
}

let syncTimer = null;
let retryDelay = 5000;
function scheduleSync(delay = 1200) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay);
}
function syncNow() { return exclusive(doSync); }
async function doSync() {
  if (!configured() || !store.getQueue().some(isPending)) { render(); return; }
  ui.syncing = true; renderSync();
  let r = null;
  try {
    r = await flush(store, api());
    ui.lastError = r.error ? r.error.message : null;
    if (r.conflicts.length) toast(r.conflicts.length + ' saisie(s) en conflit avec le Sheet');
    if (r.notfound.length) toast(r.notfound.length + ' saisie(s) sans case dans le Sheet : voir « À vérifier »');
    if (r.errors.length) toast('Le Sheet a refusé une écriture : ' + r.errors[0].message);
    if (r.error?.fatal) toast(r.error.message);
  } finally {
    ui.syncing = false;
    render();
  }
  // Nouvelles saisies arrivées pendant l'envoi, ou réseau en panne : on retente.
  if (r && (r.error || r.errors.length)) {
    scheduleSync(retryDelay);
    retryDelay = Math.min(retryDelay * 2, 120000);
  } else {
    retryDelay = 5000;
    if (store.getQueue().some(isPending)) scheduleSync();
  }
}

function enqueue(ref, _cache, target, cell, value) {
  if (!cell) return;
  // Toujours la copie la plus récente du Sheet (un envoi a pu la mettre à jour entre-temps).
  const cache = store.getCache(ref.blockKey) || _cache;
  const expected = (cache.grid[cell.row] && cache.grid[cell.row][cell.col]) || '';
  store.enqueue({ blockKey: ref.blockKey, spreadsheetId: ref.spreadsheetId, sheetName: ref.sheetName, target, value, expected, cell });
}

/* ---------- Règles métier ---------- */
function lineState(line, w) {
  const lw = line.weeks[w];
  const rpes = PL.decodeRpes(lw.rpeActual);
  const rem = PL.decodeRemark(lw.remark);
  const loadAt = (k) => (rem.loads.length === 1 ? rem.loads[0] : rem.loads[k] ?? null);
  return { lw, rpes, rem, loadAt, prescribed: PL.num(lw.load), pct: PL.backoffPct(lw.rpePlanned) };
}

function lastDoneLoad(line, w) {
  const st = lineState(line, w);
  if (!st.rpes.length) return st.prescribed;
  return st.loadAt(st.rpes.length - 1) ?? st.prescribed;
}

// Charge proposée pour la série k : saisie > prescrite > back-off calculé > série précédente > semaine précédente.
function defaultLoad(program, ex, line, w, k, { ignoreSaved = false } = {}) {
  const st = lineState(line, w);
  if (!ignoreSaved && k < st.rpes.length && st.loadAt(k) != null) return st.loadAt(k);
  if (st.prescribed != null) return st.prescribed;
  const bo = backoffSuggestion(ex, line, w);
  if (bo != null) return bo;
  if (k > 0 && st.loadAt(k - 1) != null) return st.loadAt(k - 1);
  const wi = program.weeks.indexOf(w);
  for (let i = wi - 1; i >= 0; i--) {
    const prev = lineState(line, program.weeks[i]);
    if (prev.rem.loads.length) return prev.rem.loads[prev.rem.loads.length - 1];
  }
  return null;
}

function backoffSuggestion(ex, line, w) {
  const pct = PL.backoffPct(line.weeks[w].rpePlanned);
  if (pct == null) return null;
  for (let i = line.idx - 1; i >= 0; i--) {
    const top = lastDoneLoad(ex.lines[i], w);
    if (top != null) return PL.backoffLoad(top, pct);
  }
  return null;
}

function isLineDone(line, w) { return PL.decodeRpes(line.weeks[w].rpeActual).length >= line.sets; }
function isSessionDone(s, w) { return s.exercises.every((e) => e.lines.every((l) => isLineDone(l, w))); }
function isSessionStarted(s, w) { return s.exercises.some((e) => e.lines.some((l) => l.weeks[w].rpeActual)); }

function nextSession(program) {
  for (const w of program.weeks) for (const s of program.sessions) if (!isSessionDone(s, w)) return { week: w, session: s.num };
  return { week: program.weeks[program.weeks.length - 1], session: program.sessions[program.sessions.length - 1]?.num };
}

function target(s, ex, line, w, field) {
  return { session: s.num, exercise: ex.name, occ: ex.occ, line: line.idx, week: w, field };
}

function saveSet(d, s, ex, line, w, k, rpe, load) {
  const st = lineState(line, w);
  const rpes = st.rpes.slice();
  const idx = Math.min(k, rpes.length);
  rpes[idx] = rpe;
  const loads = rpes.map((_, i) => (i === idx ? load : (st.loadAt(i) ?? defaultLoad(d.program, ex, line, w, i, { ignoreSaved: true }))));
  writeLine(d, s, ex, line, w, rpes, loads, st);
}

function clearLastSet(d, s, ex, line, w) {
  const st = lineState(line, w);
  const rpes = st.rpes.slice(0, -1);
  const loads = rpes.map((_, i) => st.loadAt(i) ?? defaultLoad(d.program, ex, line, w, i, { ignoreSaved: true }));
  writeLine(d, s, ex, line, w, rpes, loads, st);
}

function writeLine(d, s, ex, line, w, rpes, loads, st, text = st.rem.text) {
  // La charge ne va dans la remarque que si elle diffère de la prescription du coach.
  const needLoads = loads.some((l) => l != null && l !== st.prescribed);
  const remark = PL.encodeRemark({ loads: needLoads ? loads : [], text });
  const rpeStr = PL.encodeRpes(rpes);
  if (rpeStr !== st.lw.rpeActual) enqueue(d.ref, d.cache, target(s, ex, line, w, 'rpeActual'), st.lw.cells.rpeActual, rpeStr);
  if (remark !== st.lw.remark) enqueue(d.ref, d.cache, target(s, ex, line, w, 'remark'), st.lw.cells.remark, remark);
  render();
  scheduleSync();
}

/* ---------- Rendu ---------- */
const kg = (n) => (n == null ? '' : PL.fmt(n) + ' kg');

function render() {
  const root = $('#main');
  root.replaceChildren();
  renderSync();
  if (!configured()) { root.append(renderWelcome()); return; }
  const d = currentData();
  if (!d) {
    root.append(h('div', { class: 'empty' }, h('p', {}, 'Chargement du programme…'),
      ui.lastError && h('p', { class: 'err' }, ui.lastError),
      h('button', { class: 'btn', onclick: () => refresh() }, 'Réessayer')));
    return;
  }
  const { program } = d;
  if (!program.sessions.length) {
    root.append(h('div', { class: 'empty' }, h('p', {}, 'Aucune séance reconnue dans l\'onglet « ' + d.ref.sheetName + ' ».'),
      h('p', { class: 'muted' }, 'Vérifie l\'onglet choisi dans les réglages.')));
    return;
  }
  if (ui.week == null || !program.weeks.includes(ui.week) || !program.sessions.some((s) => s.num === ui.session)) {
    Object.assign(ui, nextSession(program));
  }
  const w = ui.week;
  const s = program.sessions.find((x) => x.num === ui.session);

  $('#block').textContent = d.ref.sheetName;
  root.append(...[
    renderConflicts(),
    h('nav', { class: 'chips' }, program.weeks.map((wk) => h('button', {
      class: 'chip' + (wk === w ? ' on' : '') + (program.sessions.every((x) => isSessionDone(x, wk)) ? ' done' : ''),
      onclick: () => { ui.week = wk; render(); },
    }, 'Sem ' + wk))),
    h('nav', { class: 'chips' }, program.sessions.map((x) => h('button', {
      class: 'chip' + (x.num === s.num ? ' on' : '') + (isSessionDone(x, w) ? ' done' : isSessionStarted(x, w) ? ' started' : ''),
      onclick: () => { ui.session = x.num; render(); window.scrollTo(0, 0); },
    }, 'Séance ' + x.num))),
    ...s.exercises.map((ex) => renderExercise(d, s, ex, w)),
    renderWellness(d, s, w),
  ].filter(Boolean));
}

function renderExercise(d, s, ex, w) {
  return h('section', { class: 'card' },
    h('h2', {}, ex.name),
    ex.lines.map((line) => {
      const st = lineState(line, w);
      const planned = st.pct != null
        ? h('span', { class: 'plan' }, st.lw.rpePlanned, backoffSuggestion(ex, line, w) != null && h('b', {}, ' ≈ ' + kg(backoffSuggestion(ex, line, w))))
        : h('span', { class: 'plan' }, st.lw.rpePlanned && '@RPE ' + st.lw.rpePlanned, st.prescribed != null && h('b', {}, ' · ' + kg(st.prescribed)));
      const sets = [];
      for (let k = 0; k < Math.max(line.sets, st.rpes.length); k++) {
        const done = k < st.rpes.length;
        const next = k === st.rpes.length;
        const load = done ? (st.loadAt(k) ?? defaultLoad(d.program, ex, line, w, k)) : null;
        sets.push(h('button', {
          class: 'set' + (done ? ' done' : '') + (next ? ' next' : ''),
          disabled: !done && !next,
          onclick: () => openSetSheet(d, s, ex, line, w, k),
        }, done ? [h('span', { class: 'rpe' }, 'RPE ' + PL.fmt(st.rpes[k])), load != null && h('small', {}, kg(load))]
          : [h('span', {}, 'Série ' + (k + 1))]));
      }
      return h('div', { class: 'line' + (st.rpes.length >= line.sets ? ' complete' : '') },
        h('div', { class: 'lhead' },
          h('span', { class: 'sxr' }, line.sets + '×' + line.reps), planned,
          h('button', { class: 'icon', 'aria-label': 'Remarque', onclick: () => openRemarkSheet(d, s, ex, line, w) }, '✎')),
        h('div', { class: 'sets' }, sets),
        st.lw.remark && h('p', { class: 'remark' }, st.lw.remark));
    }));
}

function renderWellness(d, s, w) {
  const { pain, form } = d.program.wellness;
  if (!pain && !form) return null;
  const row = (label, wl, field, hint) => {
    const c = wl && wl.weeks[w] && wl.weeks[w][s.num];
    if (!c) return null;
    const cur = PL.num(c.value);
    return h('div', { class: 'well' }, h('h3', {}, label, h('small', {}, hint)),
      h('div', { class: 'scale' }, Array.from({ length: 11 }, (_, i) => h('button', {
        class: 'n' + (cur === i ? ' on' : ''),
        onclick: () => {
          enqueue(d.ref, d.cache, { session: s.num, week: w, field }, { row: c.row, col: c.col }, String(i));
          render(); scheduleSync();
        },
      }, String(i)))));
  };
  return h('section', { class: 'card' }, h('h2', {}, 'Fin de séance'),
    row('Douleur', pain, 'pain', ' 0 = aucune'), row('Forme / récupération', form, 'form', ' 0 = médiocre · 10 = excellente'));
}

function renderConflicts() {
  const list = store.getQueue().filter((x) => !isPending(x));
  if (!list.length) return null;
  const label = (t) => (t.field === 'pain' ? 'Douleur' : t.field === 'form' ? 'Forme' : t.exercise + ' l.' + (t.line + 1) + (t.field === 'remark' ? ' (remarque)' : ' (RPE)'))
    + ' · Sem ' + t.week + ' · Séance ' + t.session;
  return h('section', { class: 'card conflict' }, h('h2', {}, 'À vérifier'),
    h('p', { class: 'muted' }, 'Ces cases ont été modifiées dans le Sheet depuis ta saisie.'),
    list.map((it) => (it.orphan !== undefined ? h('div', { class: 'cf' },
      h('p', {}, h('b', {}, label(it.target)), it.sheetName && h('small', { class: 'muted' }, ' · ' + it.sheetName)),
      h('p', {}, it.orphan === 'sheet' ? 'Onglet introuvable dans le Sheet.' : 'Case introuvable dans le Sheet (exercice renommé ou déplacé ?).',
        ' Ta saisie : ', h('code', {}, it.value || '(vide)'), ' — note-la à la main si besoin.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', onclick: () => { const { orphan, ...rest } = it; store.replaceQueue(store.getQueue().map((x) => (x.id === it.id ? rest : x))); scheduleSync(0); } }, 'Réessayer'),
        h('button', { class: 'btn ghost', onclick: () => { store.dismiss(it.id); render(); } }, 'Supprimer')))
    : h('div', { class: 'cf' },
      h('p', {}, h('b', {}, label(it.target))),
      h('p', {}, 'Sheet : ', h('code', {}, it.conflict || '(vide)'), ' — Toi : ', h('code', {}, it.value || '(vide)')),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => { store.resolveConflict(it.id, 'mine'); scheduleSync(0); render(); } }, 'Garder la mienne'),
        h('button', { class: 'btn ghost', onclick: () => { store.resolveConflict(it.id, 'sheet'); refresh({ quiet: true }); } }, 'Garder le Sheet'))))));
}

function renderSync() {
  const pill = $('#sync');
  const q = store.getQueue();
  const conflicts = q.filter((x) => !isPending(x)).length;
  const pending = q.length - conflicts;
  let text = '✓', cls = 'ok', title = 'Tout est enregistré dans le Sheet';
  if (ui.syncing) { text = '↻'; cls = 'busy'; title = 'Envoi…'; }
  else if (conflicts) { text = '!' + conflicts; cls = 'warn'; title = 'Conflits à vérifier'; }
  else if (pending) { text = '↑' + pending; cls = navigator.onLine ? 'busy' : 'off'; title = pending + ' saisie(s) en attente d\'envoi'; }
  if (isDemo()) title += ' (mode démo)';
  pill.textContent = text;
  pill.className = 'pill ' + cls;
  pill.title = title;
}

function renderWelcome() {
  return h('div', { class: 'empty' },
    h('h2', {}, 'Bienvenue'),
    h('p', {}, 'Relie l\'appli au Google Sheet du coach dans les réglages, ou essaie-la avec le programme de démonstration.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: openSettings }, 'Réglages'),
      h('button', { class: 'btn ghost', onclick: () => { store.setSettings({ mode: 'demo' }); refresh({ quiet: true }); } }, 'Mode démo')));
}

/* ---------- Feuilles (panneaux du bas) ---------- */
function openSheet(content) {
  const back = $('#sheet');
  const panel = $('#sheet .panel');
  panel.replaceChildren(content);
  back.hidden = false;
  back.onclick = (e) => { if (e.target === back) closeSheet(); };
}
function closeSheet() { $('#sheet').hidden = true; }

function openSetSheet(d, s, ex, line, w, k) {
  const st = lineState(line, w);
  const done = k < st.rpes.length;
  let load = defaultLoad(d.program, ex, line, w, k);
  const loadEl = h('input', { class: 'load', inputmode: 'decimal', value: load == null ? '' : PL.fmt(load), placeholder: '—' });
  const readLoad = () => PL.num(loadEl.value);
  const step = (dx) => { const v = (readLoad() ?? 0) + dx; loadEl.value = PL.fmt(Math.max(0, v)); };
  const pick = (rpe) => {
    saveSet(d, s, ex, line, w, k, rpe, readLoad());
    closeSheet(); // le chrono reste indépendant : il ne démarre que sur action de l'athlète
  };
  const rpeBtn = (v) => h('button', { class: 'rpeb' + (done && st.rpes[k] === v ? ' on' : ''), onclick: () => pick(v) }, PL.fmt(v));
  const high = [], low = [];
  for (let v = 6; v <= 10; v += 0.5) high.push(rpeBtn(v));
  for (let v = 1; v < 6; v += 0.5) low.push(rpeBtn(v));
  const lowWrap = h('div', { class: 'grid low', hidden: true }, low);
  openSheet(h('div', {},
    h('h3', {}, ex.name, h('small', {}, ' · série ' + (k + 1) + '/' + line.sets)),
    h('p', { class: 'muted' }, line.reps + ' reps', st.lw.rpePlanned && ' · ' + (st.pct != null ? st.lw.rpePlanned : '@RPE ' + st.lw.rpePlanned),
      st.prescribed != null && ' · ' + kg(st.prescribed)),
    h('div', { class: 'stepper' },
      h('button', { class: 'btn ghost', onclick: () => step(-2.5) }, '−2,5'),
      h('label', {}, loadEl, ' kg'),
      h('button', { class: 'btn ghost', onclick: () => step(2.5) }, '+2,5')),
    h('p', { class: 'muted center' }, 'RPE réel — un appui enregistre la série'),
    h('div', { class: 'grid' }, high),
    h('button', { class: 'link', onclick: (e) => { lowWrap.hidden = !lowWrap.hidden; e.target.textContent = lowWrap.hidden ? 'RPE plus bas…' : 'Masquer'; } }, 'RPE plus bas…'),
    lowWrap,
    done && k === st.rpes.length - 1 && h('button', { class: 'btn danger', onclick: () => { clearLastSet(d, s, ex, line, w); closeSheet(); } }, 'Effacer cette série'),
  ));
}

function openRemarkSheet(d, s, ex, line, w) {
  const st = lineState(line, w);
  const ta = h('textarea', { rows: 3, placeholder: 'Sensations, douleur, technique…' });
  ta.value = st.rem.text;
  const loads = st.rpes.map((_, i) => st.loadAt(i) ?? defaultLoad(d.program, ex, line, w, i, { ignoreSaved: true }));
  openSheet(h('div', {},
    h('h3', {}, 'Remarque', h('small', {}, ' · ' + ex.name + ' ' + line.sets + '×' + line.reps)),
    st.rem.loads.length ? h('p', { class: 'muted' }, 'Charges notées : ' + st.rem.loads.map(PL.fmt).join(' / ') + ' kg') : null,
    ta,
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => { writeLine(d, s, ex, line, w, st.rpes, loads, st, ta.value); closeSheet(); } }, 'Enregistrer'),
      h('button', { class: 'btn ghost', onclick: closeSheet }, 'Annuler'))));
  ta.focus();
}

/* ---------- Réglages ---------- */
function openSettings() {
  const s = settings();
  const f = {
    sheet: h('input', { type: 'url', placeholder: 'https://docs.google.com/spreadsheets/d/…', value: s.sheetUrl || '' }),
    script: h('input', { type: 'url', placeholder: 'https://script.google.com/macros/s/…/exec', value: s.scriptUrl || '' }),
    token: h('input', { type: 'password', placeholder: 'Code secret', value: s.token || '' }),
    rest: h('select', {}, [60, 90, 120, 150, 180, 240, 300].map((v) => h('option', { value: v, selected: v === s.rest }, fmtTime(v)))),
  };
  const tabs = h('select', {}, s.sheetName && !isDemo() ? h('option', { value: s.sheetName, selected: true }, s.sheetName) : null);
  const msg = h('p', { class: 'muted' });
  const save = () => {
    store.setSettings({ sheetUrl: f.sheet.value.trim(), spreadsheetId: sheetIdFromUrl(f.sheet.value), scriptUrl: f.script.value.trim(),
      token: f.token.value.trim(), rest: Number(f.rest.value), sheetName: tabs.value || s.sheetName });
  };
  const connect = async () => {
    save();
    store.setSettings({ mode: 'sheet' });
    msg.textContent = 'Connexion…';
    try {
      const names = await createApi({ url: f.script.value.trim(), token: f.token.value.trim() }).listSheets(sheetIdFromUrl(f.sheet.value));
      tabs.replaceChildren(...names.map((n) => h('option', { value: n, selected: n === s.sheetName }, n)));
      if (!names.includes(s.sheetName)) tabs.value = names[names.length - 1];
      msg.textContent = names.length + ' onglet(s) trouvé(s). Choisis le bloc en cours puis « Enregistrer ».';
    } catch (e) { msg.textContent = 'Échec : ' + e.message; }
  };
  openSheet(h('div', { class: 'settings' },
    h('h3', {}, 'Réglages'),
    h('label', {}, 'Lien du Google Sheet', f.sheet),
    h('label', {}, 'URL du script (déploiement)', f.script),
    h('label', {}, 'Code secret', f.token),
    h('button', { class: 'btn ghost', onclick: connect }, 'Se connecter / lister les onglets'),
    h('label', {}, 'Bloc (onglet)', tabs),
    msg,
    h('label', {}, 'Repos par défaut', f.rest),
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => {
        save();
        if (tabs.value) store.setSettings({ mode: 'sheet', sheetName: tabs.value });
        ui.week = null; closeSheet(); refresh({ quiet: true });
      } }, 'Enregistrer'),
      h('button', { class: 'btn ghost', onclick: () => { store.setSettings({ mode: 'demo' }); ui.week = null; closeSheet(); refresh({ quiet: true }); } }, 'Mode démo')),
    isDemo() && h('p', { class: 'muted' }, 'Mode démo actif : les saisies restent dans le téléphone.'),
  ));
}

/* ---------- Chrono ---------- */
const fmtTime = (sec) => Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
let beeped = false;
let audio = null;
let wakeLock = null;
let wakeBusy = false;

function unlockAudio() {
  if (audio) return;
  try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { audio = null; }
}
function beep() {
  try {
    if (!audio) return;
    audio.resume();
    [0, 0.35, 0.7].forEach((t) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0.4, audio.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + t + 0.25);
      o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.3);
    });
  } catch { /* son indisponible */ }
  if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 400]);
}
async function keepAwake(on) {
  if (wakeBusy) return;
  wakeBusy = true;
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; } finally { wakeBusy = false; }
}

function startRest(sec) { unlockAudio(); timer.start(sec); beeped = false; tick(); }

function tick() {
  const st = timer.state();
  const left = timer.remaining();
  $('#time').textContent = st === 'idle' ? fmtTime(settings().rest) : fmtTime(left);
  $('#timer').className = 'timer ' + st;
  $('#play').textContent = st === 'running' ? '⏸' : '▶';
  $('#play').setAttribute('aria-label', st === 'running' ? 'Pause' : 'Démarrer');
  if (st === 'done' && !beeped) { beeped = true; beep(); }
  keepAwake(st === 'running');
}

function initTimer() {
  $('#presets').replaceChildren(...[90, 120, 180, 300].map((v) => h('button', { class: 'preset', onclick: () => startRest(v) }, fmtTime(v))));
  $('#play').onclick = () => {
    unlockAudio();
    const st = timer.state();
    if (st === 'running') timer.pause();
    else if (st === 'paused') timer.resume();
    else startRest(settings().rest);
    tick();
  };
  $('#reset').onclick = () => { timer.reset(); tick(); };
  $('#plus').onclick = () => { unlockAudio(); timer.add(15); beeped = false; tick(); };
  if (timer.state() === 'done') beeped = true; // fin déjà passée avant l'ouverture : pas de bip tardif
  setInterval(tick, 250);
  tick();
}

/* ---------- Divers ---------- */
let toastTimer = null;
function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
}

function init() {
  $('#gear').onclick = openSettings;
  $('#reload').onclick = async () => { await syncNow(); await refresh(); };
  $('#sync').onclick = () => { syncNow(); toast($('#sync').title); };
  $('#block').onclick = openSettings;
  document.addEventListener('pointerdown', unlockAudio, { once: true });
  window.addEventListener('online', () => { syncNow(); refresh({ quiet: true }); }); // exécutés l'un après l'autre
  window.addEventListener('offline', renderSync);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { tick(); syncNow(); }
  });
  initTimer();
  render();
  if (configured()) { refresh({ quiet: true }).then(() => syncNow()); }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

init();
