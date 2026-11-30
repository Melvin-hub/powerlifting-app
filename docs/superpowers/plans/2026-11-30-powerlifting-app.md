# Appli de suivi force athlétique — Plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** PWA hors ligne qui affiche le programme du Google Sheet séance par séance, saisit RPE/remarques/douleur/forme, les écrit dans le Sheet via une passerelle Apps Script, avec un chrono de repos permanent.

**Architecture:** Front statique sans build (HTML + modules JS) hébergé en HTTPS ; une logique de parsing **partagée** (`app/js/pl-core.js`, script classique sans `import/export`) chargée à la fois par l'appli, par les tests Node (via `vm`) et copiée telle quelle dans le projet Apps Script (`Parser.gs`). Les saisies vont dans `localStorage` + file d'attente, envoyées par lots à `apps-script/Code.gs` qui retrouve les cellules par libellés.

**Tech Stack:** HTML/CSS/JS vanilla (ES2020), Service Worker, Google Apps Script (V8), tests `node --test` (Node ≥ 20).

**Spec:** `docs/superpowers/specs/2026-11-30-powerlifting-app-design.md`

## Global Constraints

- **Ne jamais modifier `src/`.** Les tests lisent `src/*.csv` en lecture seule ; la démo utilise une copie dans `app/demo/`.
- L'appli n'écrit **jamais** dans les colonnes « RPE prévu » ni « Charge ». Champs écrits : RPE réel, remarque, douleur, forme.
- RPE réel multi-séries : `8 / 8,5 / 9` (séparateur ` / `, virgule décimale).
- Charge saisie par l'athlète : préfixe de remarque `83 kg — texte` ou `83 / 83 / 80 kg — texte` ; arrondi back-off au 2,5 kg.
- J<n> = séance n ; S<n> = semaine n.
- Nombres affichés/écrits au format français (`102,5`).
- Aucune dépendance npm ; aucun outil de build.
- Écart assumé vs spec : stockage local via `localStorage` (données minuscules, API synchrone, plus simple qu'IndexedDB). La spec est mise à jour.

## Review Focus

1. Saisie faite hors ligne puis appli fermée → la saisie est toujours là et part à la reconnexion (test : file persistée et re-chargée).
2. Le coach insère une ligne entre la lecture et l'écriture → l'écriture atterrit sur la bonne ligne (test `findCell` sur grille décalée).
3. La cellule cible a été remplie entre-temps dans le Sheet → conflit signalé, rien d'écrasé (test `writeEntries` conflit).
4. Grille avec cellules fusionnées (Sheet) vs valeurs seulement sur la 1re ligne (CSV) → même modèle (test parse des deux formes).
5. Chrono lancé puis écran verrouillé / appli en arrière-plan → temps restant juste au retour (test `remaining()` basé sur `endAt`).

---

### Task 1: Noyau partagé — CSV, fusion, parsing du programme

**Files:**
- Create: `app/js/pl-core.js`, `tests/load-core.mjs`, `tests/parser.test.mjs`, `package.json` (scripts test seulement)

**Interfaces:**
- Produces (objet global `PL`, et `module.exports = PL` si `module` existe) :
  - `PL.parseCsv(text: string) → string[][]`
  - `PL.fillMerges(grid: string[][], merges: {r,c,h,w}[]) → string[][]` (0-indexé, copie)
  - `PL.parseProgram(grid, merges = []) → Program`
  - `Program = { weeks: number[], sessions: Session[], wellness: { pain: Wellness|null, form: Wellness|null } }`
  - `Session = { num, exercises: Exercise[] }` ; `Exercise = { name, occ, lines: Line[] }` (`occ` = rang de ce nom dans la séance, 0 d'abord)
  - `Line = { idx, row, sets, reps, weeks: { [w]: { rpePlanned: string, load: string, rpeActual: string, remark: string, cells: { rpeActual:{row,col}, remark:{row,col} } } } }`
  - `Wellness = { weeks: { [w]: { [session]: { row, col, value } } } }`
- Repérage par libellés : ligne d'en-tête = ligne contenant « RPE prévu » ; colonnes Mouvements/series/reps par libellé ; chaque « RPE prévu » ouvre une semaine dont le numéro vient de « Semaine N » au-dessus (après remplissage des fusions, ou en remontant vers la gauche jusqu'à un « Semaine N ») ; Charge/RPE réel/remarque = libellés suivants dans les 4 colonnes. Séance = `/^s[eé]ance\s*(\d+)/i` en col A (report vers le bas si vide) ; une ligne non vide en col A qui n'est pas une séance termine la zone. Une ligne de séries exige `sets` et `reps` numériques. Nom vide → reporté depuis la ligne précédente de la même séance ; lignes consécutives de même nom = un exercice.
  - Tableaux bien-être : cellule `/douleur/i` (pain) et `/forme/i` (form) ; dans la même ligne, colonnes `J\d` à droite ; en dessous, lignes `S\d` dans la colonne du libellé.

- [ ] **Step 1: Tests** (`tests/parser.test.mjs`, fixture = `src/programmation_1.csv` lue en lecture seule)
  - `weeks` = `[1,2,3,4]` ; 4 séances.
  - Séance 1 : exercices `Squat comp`(3 lignes), `Bench comp`(3), `Traction`, `Rowing haltère`, `Curl barre` (noms trimés).
  - S1 / Squat ligne 0 / semaine 2 : `rpePlanned "4"`, `load "87,5"`, `cells.rpeActual = {row:3, col:11}`, `cells.remark = {row:3, col:12}`.
  - Séance 2 / Squat ligne 1 : `sets 2, reps 3, rpePlanned "back off 10%"`, `load ""`.
  - Séance 3 : `Deadlift pause genoux` et `Deadlift comp` sont deux exercices distincts.
  - Bien-être : `pain.weeks[1][1] = {row:87, col:2}` ; `form.weeks[6][4] = {row:92, col:14}`.
  - Forme « Sheet » : la même grille où les noms de séance/exercice sont recopiés sur toutes les lignes + `merges` → modèle identique (`deepEqual` sur `sessions`).
  - Grille sans tableaux bien-être → `wellness.pain === null`.
- [ ] **Step 2:** `node --test tests/` → FAIL (`PL` absent).
- [ ] **Step 3:** Implémenter `app/js/pl-core.js`.
- [ ] **Step 4:** `node --test tests/` → PASS.
- [ ] **Step 5:** commit `feat: parseur partagé du programme`.

### Task 2: Formats — RPE, remarque/charge, back-off, ciblage

**Files:** Modify `app/js/pl-core.js` ; Test `tests/format.test.mjs`

**Interfaces (produces):**
- `PL.num(s) → number|null` (`"102,5"→102.5`) ; `PL.fmt(n) → string` (`102.5→"102,5"`, `100→"100"`).
- `PL.encodeRpes(number[]) → string` ; `PL.decodeRpes(string) → number[]` (tolère `8/8.5`).
- `PL.encodeRemark({loads:number[], text}) → string` ; `PL.decodeRemark(string) → {loads, text}`.
- `PL.backoffPct(rpePlanned) → number|null` ; `PL.backoffLoad(top, pct) → number` (arrondi 2,5).
- `PL.findCell(program, target) → {row,col}|null`, `target = { session, exercise, occ, line, week, field }`, `field ∈ "rpeActual"|"remark"|"pain"|"form"` (pour pain/form : `session`, `week` seulement).

- [ ] **Step 1: Tests**
  - `encodeRpes([8,8.5,9]) === "8 / 8,5 / 9"`, `decodeRpes("8/8.5") ⇒ [8,8.5]`, `decodeRpes("") ⇒ []`.
  - `encodeRemark({loads:[83,83,83],text:"RAS"}) === "83 kg — RAS"` ; `[83,83,80]` → `"83 / 83 / 80 kg — RAS"` ; `{loads:[],text:"x"}` → `"x"` ; `{loads:[100],text:""}` → `"100 kg"`.
  - `decodeRemark("82,5 kg — dur") ⇒ {loads:[82.5], text:"dur"}` ; `decodeRemark("dur") ⇒ {loads:[], text:"dur"}`.
  - `backoffPct("back off 12%") === 12` ; `backoffLoad(120,10) === 107.5` ; `backoffLoad(97.5,10) === 87.5`.
  - `findCell` Séance 1/Squat/occ 0/ligne 2/semaine 3/rpeActual ⇒ `{row:5,col:15}`.
  - Review focus #2 : grille avec une ligne vide insérée avant Séance 1 → même cible ⇒ `{row:6,col:15}`.
  - Cible inexistante (ligne 9) ⇒ `null`.
- [ ] **Step 2–4:** fail → implémenter → pass.
- [ ] **Step 5:** commit `feat: formats RPE/remarque/back-off et ciblage`.

### Task 3: Passerelle Apps Script

**Files:** Create `apps-script/Code.gs`, `apps-script/appsscript.json` ; Test `tests/gas.test.mjs`

**Interfaces:**
- `doPost(e)` ; corps JSON `{token, action, spreadsheetId, sheetName, entries?}` ; réponse JSON `{ok:true, ...}` ou `{ok:false, error}`.
- Actions : `listSheets → {sheets:string[]}` ; `readSheet → {grid:string[][], merges:{r,c,h,w}[]}` ; `writeEntries(entries: {target, value, expected}[]) → {results: {status:"ok"|"conflict"|"notfound", current?}[]}`.
- Jeton : propriété de script `TOKEN` ; jeton absent/incorrect ⇒ `{ok:false,error:"auth"}`.
- Comparaison `expected` vs valeur affichée actuelle : trim, `.`→`,`.
- `LockService` autour des écritures. `PL` vient de `Parser.gs` (copie de `pl-core.js`).
- Testé dans Node avec des faux `SpreadsheetApp`/`ContentService`/`PropertiesService`/`LockService` chargés via `vm`.

- [ ] **Step 1: Tests** : auth refusée ; `readSheet` renvoie grille + fusions ; `writeEntries` ok écrit la bonne cellule ; conflit (cellule non vide ≠ expected) ⇒ `conflict` + `current`, cellule inchangée (review focus #3) ; cible introuvable ⇒ `notfound`.
- [ ] **Step 2–4:** fail → implémenter → pass.
- [ ] **Step 5:** commit `feat: passerelle Apps Script`.

### Task 4: État local, file de synchro et chrono (logique pure)

**Files:** Create `app/js/store.js`, `app/js/sync.js`, `app/js/timer.js` (modules ES) ; Test `tests/store.test.mjs`, `tests/timer.test.mjs`

**Interfaces:**
- `store.js` : `createStore(storage = localStorage)` → `{ getSettings(), setSettings(p), getCache(blockKey), setCache(blockKey, {grid,merges,fetchedAt}), getQueue(), enqueue(item), replaceQueue(items) }`. `item = {id, blockKey, sheetName, spreadsheetId, target, value, expected}` ; `enqueue` fusionne par (blockKey + target) : dernière `value`, premier `expected`.
- `sync.js` : `async flush(store, api) → {sent, conflicts:[{item,current}], notfound:[item], error?}` ; regroupe par bloc, appelle `api.writeEntries`, retire ok/notfound, garde les conflits marqués `conflict:true` (pas renvoyés tant que l'utilisateur n'a pas tranché) ; met à jour la grille en cache pour les ok.
- `timer.js` : `createTimer({now = Date.now, storage})` → `{ start(sec), pause(), resume(), reset(), add(sec), remaining() → sec, state() → "idle"|"running"|"paused"|"done" }` ; persistance de `endAt`/`pausedLeft` dans `storage`.

- [ ] **Step 1: Tests** : enqueue fusion ; file relue depuis un faux storage neuf (review focus #1) ; `flush` avec faux api (ok, conflict, notfound, erreur réseau ⇒ file intacte) ; timer : `start(90)` puis `now += 30s` ⇒ `remaining()===60` même après recréation du timer sur le même storage (review focus #5) ; pause/resume ; `done` à 0.
- [ ] **Step 2–4:** fail → implémenter → pass.
- [ ] **Step 5:** commit `feat: état local, synchro et chrono`.

### Task 5: Interface PWA

**Files:** Create `app/index.html`, `app/style.css`, `app/js/app.js`, `app/js/api.js`, `app/manifest.webmanifest`, `app/sw.js`, `app/icon.svg`, `app/demo/programme-demo.csv` (copie de `src/programmation_1.csv`)

**Interfaces:**
- `api.js` : `createApi({url, token})` → `{listSheets(id), readSheet(id, name), writeEntries(id, name, entries)}` (POST `text/plain`) ; `createDemoApi()` : même interface, sert la copie démo et garde les écritures en mémoire/localStorage.
- `app.js` : rendu et événements (voir spec §4) — en-tête bloc/semaine/séance + pastille synchro + ⟳ + ⚙ ; cartes d'exercice ; puces de séries ; feuille du bas « série » (stepper charge ±2,5, boutons RPE 5–10 par 0,5, « < 5 » révèle 1–4,5) : taper un RPE enregistre la série, ferme la feuille et lance le chrono ; ✎ remarque ; carte fin de séance douleur/forme 0–10 si tableaux présents ; réglages (URL Sheet → ID, URL script, jeton, onglet, repos par défaut, mode démo) ; bandeau conflits (« garder la mienne » renvoie avec `expected = current`, « garder le Sheet » abandonne) ; barre chrono fixe (préréglages 1:30/2:00/3:00/5:00, ▶/⏸, ↺, +15 s), vibration + bip WebAudio + Wake Lock pendant le décompte.
- Charge par défaut d'une série : charge prescrite, sinon back-off calculé depuis la ligne lourde précédente (charge réelle si saisie), sinon dernière charge saisie sur la ligne.
- Séance proposée à l'ouverture : première (semaine, séance) dont une ligne n'a pas toutes ses séries.
- `sw.js` : précache du shell, cache-first, version de cache dans une constante.

- [ ] **Step 1:** Implémenter.
- [ ] **Step 2:** Vérifier dans un navigateur headless en mode démo : chargement, saisie d'une série, chrono qui démarre, remarque, persistance après rechargement, aucune erreur console.
- [ ] **Step 3:** commit `feat: interface PWA`.

### Task 6: Documentation et prompt de recréation

**Files:** Create `README.md` (installation : script Apps Script depuis le compte Gmail de l'athlète, jeton, déploiement ; hébergement GitHub Pages ; installation sur iOS/Android) ; `PROMPT.md` (prompt pour recréer l'appli) ; mettre à jour la spec (localStorage).

- [ ] **Step 1:** Rédiger.
- [ ] **Step 2:** `node --test tests/` → PASS ; `git status` montre `src/` inchangé.
- [ ] **Step 3:** commit `docs: installation et prompt`.
