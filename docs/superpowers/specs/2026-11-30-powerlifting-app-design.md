# Appli mobile de suivi de programme de force athlétique — Conception

Date : 2026-11-30

## Intention et pourquoi

Un coach fournit à l'athlète des programmes de force athlétique dans un Google Sheet
**du coach** (son ID se saisit dans les réglages de l'appli ; propriété du
coach, partagé avec l'athlète). **C'est la source de vérité.** Un ancien export CSV de
ce Sheet est dans `src/` (non versionné) ; les tests utilisent un programme fictif de même
structure (`tests/fixtures/programme-fictif.csv`). Aujourd'hui l'athlète
doit ouvrir le Sheet sur son téléphone pour noter son RPE réel, ses remarques, etc. —
lent et pénible en salle, et il doit changer d'appli pour chronométrer ses repos.

On veut une appli mobile simple qui :
- présente le programme **séance par séance** (4 séances/semaine pour l'instant),
- permet de remplir chaque série **très vite**,
- écrit les résultats **directement dans le Google Sheet du coach**,
- intègre un **chronomètre de repos accessible à tout moment**,
- est installée sur le téléphone de l'athlète.

Succès : l'athlète fait toute sa séance sans quitter l'appli, et le coach voit les
résultats dans son Sheet sans que personne ne recopie quoi que ce soit.

## Objectifs

- Lire le programme depuis le Google Sheet (un onglet = un bloc).
- Afficher une séance (bloc / semaine / séance) avec, par série : séries × reps,
  RPE prévu, charge prescrite.
- Saisir rapidement : RPE réel, remarque, charge (quand non prescrite).
- Écrire ces saisies dans les bonnes cellules du Sheet.
- Saisir l'échelle de douleur et l'état de forme (0–10) dans les tableaux prévus.
- Chronomètre de repos toujours visible.
- Fonctionner sans réseau en salle ; synchroniser dès que le réseau revient.

## Non-objectifs (v1)

- Le tableau « SBD / Serie / Repetition / Semaine 1..6 » en bas de l'onglet :
  ignoré en v1 (usage non clarifié). *Choix de Claude.*
- Pas de création/édition de programme : c'est le rôle du coach dans le Sheet.
- Pas de multi-athlètes, pas de comptes, pas de backend propre.
- Pas de stats/graphes en v1.

## Anti-objectifs (ce qui serait un échec même si « ça marche »)

- **Écraser une prescription du coach** (charge ou RPE prévu).
- **Perdre une saisie** (réseau coupé, appli fermée, téléphone verrouillé).
- Une saisie plus lente que le Sheet lui-même (clavier à chaque champ, trop d'écrans).
- **Modifier les fichiers de `src/`** : ils servent uniquement de référence/test et
  seront complétés au fil de l'eau par l'utilisateur.

## Contraintes

- L'athlète a les droits d'édition sur le Sheet du coach avec son compte Gmail personnel
  (confirmé par l'utilisateur). Le script Apps Script doit donc être créé et déployé
  **depuis ce compte-là**. (Note : le compte Google connecté à Claude pendant la conception
  n'avait qu'un accès en lecture ; ce n'est pas le compte de l'athlète.)
- Le téléphone : pas d'OS précisé → doit marcher sur Android et iOS (navigateur récent).
- Gratuit, sans serveur à maintenir.
- Le format du Sheet est celui du coach ; il peut varier un peu d'un bloc à l'autre
  (nombre de semaines, d'exercices, de lignes). Le parseur doit être tolérant.
- Nombres au format français (`102,5`).

## Approches envisagées

- **A. PWA hors ligne + script Apps Script servant de passerelle vers le Sheet** —
  **choisie par l'utilisateur.** Rapide, installable, utilisable sans réseau ;
  demande une mise en place unique (script à déployer, appli à héberger en HTTPS).
- B. Appli servie directement par Apps Script (HtmlService) — plus simple à installer
  mais réseau obligatoire, lente à chaque action, non installable proprement.
- C. Appli 100 % hors ligne, import/export CSV — pas d'écriture dans le Sheet,
  recopie manuelle : contraire au souhait.

## Architecture

### 1. Passerelle Apps Script (script autonome, compte de l'athlète)

- Script Apps Script **autonome** (pas lié à un Sheet), déployé en « Application web »,
  exécuté « en tant que moi » (l'athlète). Il ouvre le Sheet par son ID
  (`SpreadsheetApp.openById`) → fonctionne que le coach ajoute un onglet ou crée un
  nouveau fichier. *Choix de Claude.*
- Accès : « Tout le monde » avec un **jeton secret** partagé, vérifié à chaque requête
  (l'URL du déploiement + le jeton sont saisis une fois dans les réglages de l'appli).
- Endpoints (via `doGet`/`doPost`, JSON) :
  - `listSheets(spreadsheetId)` → noms des onglets.
  - `readSheet(spreadsheetId, sheetName)` → valeurs brutes de l'onglet (grille 2D,
    `getDisplayValues`), l'appli fait le parsing.
  - `writeEntries(spreadsheetId, sheetName, [{seance, exercice, ligneIndex, semaine,
    champ, value, expectedPrevious}])` → retrouve chaque cellule par libellés (voir §5)
    et écrit le lot. Champs autorisés : RPE réel, remarque, douleur, forme — **jamais**
    RPE prévu ni Charge. Refuse d'écrire si la valeur actuelle ne correspond pas à
    `expectedPrevious` (protection contre l'écrasement).
  - `readSheet` renvoie aussi les plages fusionnées.
- Les appels POST passent en `Content-Type: text/plain` pour éviter le préflight CORS
  (contrainte connue d'Apps Script).
- Le code du script est versionné dans le repo (`apps-script/Code.gs`) avec une
  notice de déploiement pas à pas.

### 2. Appli PWA

- HTML/CSS/JS statique, installable (« Ajouter à l'écran d'accueil »), service worker
  pour fonctionner hors ligne. Hébergée gratuitement en HTTPS (GitHub Pages ou
  équivalent). Choix exact de la stack front laissé au builder, avec une préférence
  pour la légèreté (vanilla JS ou micro-framework, pas de build lourd).
- Stockage local (localStorage — données minuscules, API synchrone ; IndexedDB prévu initialement) : dernière copie de chaque bloc + file d'attente des
  saisies non synchronisées.

### 3. Parsing du programme (côté appli)

Format observé dans le Sheet (onglet « Bloc 1 30/11 », plage A1:U93) et dans
`src/programmation_1.csv` (fixture de test) :
- Un onglet = un bloc, nommé « Bloc N jj/mm ». Les nouveaux blocs arriveront comme
  nouveaux onglets (ou nouveaux fichiers — géré par le réglage d'URL).
- **Cellules fusionnées** : « Bloc 1 : » (A1:E2), « Semaine N » (4 colonnes × 2 lignes),
  « Seance N » (colonnes A:B sur toute la hauteur de la séance), noms d'exercices
  (sur toutes les lignes de l'exercice). Le script doit renvoyer les plages fusionnées
  (`getMergedRanges`) ou propager la valeur de la cellule haute-gauche, pour que le
  parseur rattache chaque ligne à sa séance et son exercice. Dans le CSV, la valeur
  n'apparaît que sur la première ligne — le parseur gère les deux cas.
- Ligne d'en-tête du bloc : `Bloc 1 :` puis `Semaine 1..N` repérés dans la ligne.
- Chaque semaine occupe 4 colonnes : `RPE prévu | Charge | RPE réel | remarque`.
- Colonnes fixes avant les semaines : séance (col A, « Seance N » sur la 1re ligne de
  la séance), exercice (col C, seulement sur la 1re ligne de l'exercice — les lignes
  suivantes sans nom appartiennent au même exercice), `series`, `reps`.
- Chaque ligne = une « ligne de séries » (ex. `1×4 @RPE 3, 100 kg`, ou `3×8 @RPE 9`).
- Le RPE prévu peut être un nombre ou un texte de type `back off 10%` / `back off 12%`.
- La charge peut être vide (accessoires, back-off).
- Les tableaux du bas (présents dans le CSV ; leur présence dans le Sheet est à
  vérifier à la lecture complète — l'appli doit fonctionner s'ils sont absents, en
  masquant la saisie douleur/forme) sont repérés par leur libellé :
  - `Echelle de douleur de 0-10` : lignes `S1..S6` (semaines), colonnes `J1..J5`.
  - `Etat de forme et de recuperation de 0-10 ...` : même structure.
- Le parseur repère colonnes et lignes **par libellés**, pas par positions en dur, et
  conserve pour chaque champ éditable sa coordonnée (ligne, colonne) dans le Sheet.
- Si le parsing échoue ou rencontre un cas inconnu, l'appli l'affiche clairement
  plutôt que de deviner.

Correspondance J1..J5 ↔ séances : J = numéro de la séance dans la semaine
(J1 = Séance 1, etc.). *Choix de Claude par défaut (question posée à l'utilisateur,
sans réponse) — à confirmer auprès du coach ; J5 inutilisé avec 4 séances.*

### 4. Écrans et usage

**Écran Séance (principal)**
```
┌──────────────────────────────┐
│ Bloc 1 · Sem 2 · Séance 1  ⟳ │
├──────────────────────────────┤
│ SQUAT COMP                   │
│ 1×4 @RPE4  102,5 kg          │
│   RPE réel [  ]  ✎ remarque  │
│ 1×4 @RPE5  105 kg   ✓ fait   │
│ ...                          │
│ BENCH back off 10%           │
│ 2×3  → ≈ 83 kg (calculé)     │
├──────────────────────────────┤
│ ⏱ 01:32  [1:30][2][3][5] ▶ ⏸ │  ← toujours visible
└──────────────────────────────┘
```
- À l'ouverture : la prochaine séance non remplie est proposée directement ;
  navigation rapide bloc / semaine / séance.
- **Un RPE réel par série** (*choix de Claude par défaut, question posée sans
  réponse*) : une ligne `3×8` affiche 3 séries à cocher. Pour chaque série, boutons
  RPE de 5 à 10 par demi-point (+ valeurs plus basses accessibles), pas de clavier.
  Taper un RPE = série « faite ».
- La case « RPE réel » du Sheet reçoit les valeurs de la ligne séparées par ` / `
  (ex. `8 / 8,5 / 9`) ; une ligne d'une seule série reçoit juste `8`. Une ligne
  partiellement faite est écrite telle quelle (ex. `8 / 8,5`) et reste « en cours ».
  Le parseur relit ce format pour réafficher l'état.
- Valider une série ne touche pas au chrono : il est indépendant et ne démarre que si
  l'athlète le lance (▶ ou un préréglage).
- Remarque : champ texte optionnel par ligne.
- Back-off : charge indicative calculée = charge de la ligne de série principale
  précédente du même exercice × (1 − %), arrondie au 2,5 kg. Affichée comme
  indication, pas écrite automatiquement.
- **Règle de charge** (le Sheet n'a pas de colonne « charge réelle ») : l'appli
  **n'écrit jamais dans la colonne Charge**, qui reste 100 % celle du coach. Une
  charge saisie par l'athlète (back-off, accessoires, ou charge différente de la
  prescription) va **en tête de la remarque**, ex. `83 kg — RAS`, ou
  `83 / 83 / 80 kg — …` si elle change d'une série à l'autre. Le parseur relit ce
  préfixe pour permettre la correction. Pour une charge prescrite suivie, rien n'est
  ajouté. *Choix de Claude par défaut (question posée sans réponse).*
- Fin de séance : demande douleur (0–10) et forme (0–10) du jour, écrites dans les
  tableaux du bas (S<semaine> × J<séance>).

**Chrono**
- Barre fixe en bas, visible sur tous les écrans.
- Durées prédéfinies (1:30, 2:00, 3:00, 5:00) + démarrer / pause / reset ;
  durée par défaut réglable.
- Basé sur l'heure de fin (timestamp), pas sur un compteur : reste juste si l'écran
  se verrouille ou si l'appli passe en arrière-plan.
- Fin : vibration + son (dans les limites du navigateur ; sur iOS la vibration n'est
  pas disponible — le son et l'affichage suffisent).

**Réglages**
- URL du Sheet (l'ID en est extrait), URL du déploiement Apps Script, jeton.
- Choix de l'onglet/bloc actif. Durée de repos par défaut.

### 5. Hors ligne et synchronisation

- **Ciblage robuste des cellules** : une saisie en attente n'est pas identifiée par
  (ligne, colonne) mais par (onglet, séance, exercice, index de la ligne dans
  l'exercice, semaine, champ). Au moment d'écrire, le script relit l'onglet et
  retrouve la cellule par ces libellés. Si le coach a inséré/supprimé des lignes ou
  colonnes entre-temps, l'écriture va quand même au bon endroit ; si la cible est
  introuvable ou ambiguë, rien n'est écrit et l'appli le signale. *Choix de Claude
  (suite à la relecture).*

- Chaque saisie est enregistrée immédiatement en local (localStorage) et ajoutée à une
  file d'attente.
- La file est envoyée par lots dès que le réseau est disponible (au retour en ligne,
  à l'ouverture, et via le bouton ⟳).
- Pastille indiquant le nombre de saisies en attente / l'état (synchronisé, erreur).
- Bouton ⟳ : recharge le programme depuis le Sheet (pour récupérer les modifs du
  coach), sans perdre la file locale.
- Conflit (la cellule a changé côté Sheet depuis la lecture) : la saisie n'est pas
  écrite, l'appli le signale et laisse l'athlète choisir.

## Ce qui est décidé par l'utilisateur

- Approche A (PWA + passerelle vers le Sheet).
- Écriture directe dans le Google Sheet.
- Ne jamais modifier les fichiers de `src/`.
- Le Google Sheet du coach est la source, `src/` n'est qu'un exemple.
- Accès en édition via le compte Gmail personnel de l'athlète.
- Chrono intégré, accessible à tout moment.

## Laissé au builder

- Stack front précise, structure des fichiers, style visuel (sobre, lisible en salle,
  gros boutons, thème sombre bienvenu).
- Hébergement exact (GitHub Pages recommandé).
- Tests : le parseur doit être testé contre `src/programmation_1.csv` (lu, jamais
  modifié) et contre les futurs CSV ajoutés dans `src/`.
- Rédaction de la notice d'installation (déploiement Apps Script + installation PWA).
