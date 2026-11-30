# Prompt pour recréer l'appli

À coller dans une nouvelle session Claude Code, dans un dossier vide contenant un sous-dossier
`src/` avec au moins un export CSV du programme du coach.

---

Crée une appli mobile de suivi de séances de force athlétique (squat / bench / deadlift) pour
un athlète dont le coach écrit le programme dans un **Google Sheet**. L'athlète remplit le
programme séance par séance depuis son téléphone, en salle, et les résultats sont écrits
**directement dans le Google Sheet du coach**.

## Contraintes absolues
- Ne modifie **jamais** les fichiers de `src/` : ce sont des exports CSV du Sheet, ajoutés au
  fil de l'eau. Ne les versionne pas (`src/` dans `.gitignore`) : le programme du coach ne
  doit pas finir sur un dépôt public. Pour les tests et la démo, crée un programme
  **fictif** de même structure (`tests/fixtures/`) ; si `src/` contient des CSV, un test
  vérifie seulement qu'ils se lisent.
- L'appli n'écrit **jamais** dans les colonnes « RPE prévu » et « Charge » du coach. Elle
  n'écrit que : RPE réel, remarque, douleur, forme.
- Ne jamais écraser une case modifiée dans le Sheet entre la lecture et l'écriture : signaler
  le conflit et laisser l'athlète choisir (« garder la mienne » / « garder le Sheet »).
- Ne jamais perdre une saisie (réseau coupé, appli fermée).
- Rapide en salle : gros boutons, pas de clavier pour le RPE, un appui = une série enregistrée.
- Gratuit, sans serveur à maintenir, sans dépendance npm ni build.

## Architecture
- **PWA hors ligne** (HTML/CSS/JS vanilla, modules ES, service worker, manifest, icônes
  192/512) installable sur iPhone et Android, hébergée en HTTPS (workflow GitHub Pages qui
  lance les tests puis publie `app/`). État local dans `localStorage` : réglages, copie
  de chaque onglet lu, file d'attente des saisies.
- **Passerelle Google Apps Script autonome** (`apps-script/Code.gs`), déployée en
  « Application Web », exécutée en tant que le compte qui a les droits d'édition sur le
  Sheet, accès « Tout le monde », protégée par un code secret stocké dans la propriété de
  script `TOKEN`, et limitée aux Sheets listés dans la propriété `SHEET_IDS` (sinon le
  code secret donnerait accès à tous les fichiers du compte). `doPost` JSON (requêtes en `Content-Type: text/plain` pour éviter le
  pré-contrôle CORS) avec les actions `listSheets`, `readSheet` (valeurs affichées +
  plages fusionnées) et `writeEntries` (lot d'écritures, chacune `{target, value, expected}`
  → `ok` | `conflict` + valeur actuelle | `notfound` | `error` + message), sous `LockService`.
  Chaque écriture est isolée (try/catch : une case protégée ne bloque pas les autres) et
  idempotente (case déjà égale à la valeur envoyée → `ok`, pour les renvois après coupure).
  Les textes sont forcés en texte (préfixe `'`) pour que « 8 / 8 » ne devienne pas une date
  ni « =… » une formule ; un nombre seul est écrit comme nombre.
- **Noyau partagé** `app/js/pl-core.js` : script classique (pas d'import/export) exposant
  un objet global `PL`, chargé par l'appli, par les tests Node (via `vm`) et copié tel quel
  dans le projet Apps Script (`Parser.gs`). Il contient : parseur CSV, remplissage des
  fusions, parseur du programme, formats, ciblage des cases.
- **Ciblage par libellés** : une saisie est identifiée par (séance, exercice, rang de
  l'exercice dans la séance, index de la ligne dans l'exercice, semaine, champ), pas par
  ligne/colonne. Le script relit l'onglet à chaque lot et retrouve la case : si le coach a
  inséré des lignes, l'écriture va quand même au bon endroit.

## Format du Sheet (à repérer par libellés, pas par positions)
- Un onglet = un bloc (ex. « Bloc 1 30/11 ») ; un nouveau bloc = un nouvel onglet ou un
  nouveau fichier (le lien du Sheet et l'onglet se choisissent dans les réglages).
- Ligne d'en-tête contenant « Mouvements | series | reps » puis, par semaine, 4 colonnes
  « RPE prévu | Charge | RPE réel | remarque » ; au-dessus, « Semaine N » fusionné sur
  les 4 colonnes.
- Colonne A : « Seance N » (fusionné verticalement sur toute la séance dans le Sheet, seulement
  sur la 1re ligne dans le CSV). La séance 1 commence sur la ligne d'en-tête.
- Nom d'exercice fusionné sur ses lignes (ou seulement sur la 1re dans le CSV). Chaque ligne
  = un groupe de séries (`series` × `reps`). Lignes consécutives de même nom = même exercice.
- « RPE prévu » peut être un nombre ou `back off 10%` (charge vide) : charge indicative =
  dernière charge de la ligne lourde précédente × (1 − %), arrondie à 2,5 kg.
- Accessoires : RPE prévu sans charge.
- Plus bas : tableaux « Echelle de douleur de 0-10 » et « Etat de forme et de recuperation
  de 0-10 », lignes S1…S6 (semaines), colonnes J1…J5 (J = numéro de séance). Ils peuvent
  manquer : masquer alors la saisie.
- Une ligne non vide en colonne A qui n'est pas « Seance N » termine le programme (tableau
  SBD, etc. : ignoré).
- Nombres au format français (`102,5`).
- Les reps peuvent être du texte (`12-15`, `AMRAP`, `30s`) : la ligne reste rattachée au bon
  exercice (toujours mettre à jour le dernier nom vu).

## Formats écrits
- RPE réel : un RPE par série, `8 / 8,5 / 9` (une seule série : `8`, écrit comme nombre).
- Remarque : si la charge réellement utilisée diffère de la charge prescrite (ou s'il n'y en
  a pas), préfixe `83 kg — texte` (toutes séries identiques) ou `83 / 83 / 80 kg — texte`.
  Le parseur relit ce préfixe pour permettre la correction. Charge inconnue d'une série :
  `?` (garde l'alignement). « 5 kg de moins… » n'est pas un préfixe de charge (le préfixe
  doit être suivi de la fin du texte ou de « — »).

## Écrans
- En-tête : nom du bloc (ouvre les réglages), pastille de synchro (✓ / ↑n en attente /
  !n conflits), ⟳ recharger, ⚙ réglages.
- Puces Semaine 1…N et Séance 1…N (✓ terminée, • commencée). À l'ouverture : la prochaine
  séance non terminée.
- Une carte par exercice ; par ligne : `3×8`, RPE prévu, charge prescrite ou back-off calculé,
  une puce par série (faites en ordre ; la suivante en surbrillance), ✎ remarque.
- Toucher une série : panneau du bas avec charge (±2,5 kg, modifiable), boutons RPE 6 à 10
  par 0,5 (« plus bas… » révèle 1 à 5,5). Un appui sur un RPE enregistre la série, ferme le
  panneau (sans toucher au chrono). On peut corriger une série faite et effacer la dernière.
- Fin de séance : douleur et forme 0–10.
- Carte « À vérifier » pour les conflits.
- Réglages : lien du Sheet (en extraire l'ID), URL du script, code secret, « Se connecter »
  qui liste les onglets, choix du bloc, repos par défaut, **mode démo** (programme d'exemple
  servi localement, même logique que la passerelle).

## Chrono (toujours visible en bas)
- Outil indépendant : il ne démarre **jamais** tout seul (pas de lancement à la validation
  d'une série), seulement via ▶ ou un préréglage.
- Basé sur une heure de fin persistée (juste même si l'écran se verrouille ou si l'appli est
  relancée). Préréglages 1:30 / 2:00 / 3:00 / 5:00, ▶/⏸, +15 s, ↺, défaut 3:00.
- Fin : bip WebAudio + vibration ; Wake Lock pour garder l'écran allumé pendant le décompte.

## Synchronisation
- Chaque saisie est d'abord écrite dans la file locale (fusion par case : dernière valeur,
  première valeur « attendue »), affichée immédiatement par-dessus la copie du Sheet, puis
  envoyée par lots (après saisie, au retour du réseau, à l'ouverture, via ⟳).
- Une erreur réseau laisse la file intacte et relance l'envoi avec un délai croissant.
  Une saisie modifiée pendant un envoi repart avec la valeur qui vient d'être écrite comme
  valeur « attendue » (sinon faux conflit). La valeur « attendue » est toujours lue dans la
  copie du Sheet la plus récente.
- Lecture et envoi ne se chevauchent jamais (file d'exécution unique) : une lecture faite
  avant une écriture écraserait la copie locale.
- Une case introuvable ou un onglet disparu : la saisie devient « orpheline » et reste
  visible dans « À vérifier » (réessayer / supprimer) — jamais supprimée en silence.
- Après un rechargement du Sheet, recalculer la position des saisies en attente.

## Tests et vérification
- `npm test` (node --test, sans dépendance) : parseur sur le programme fictif (y compris une
  variante « Sheet » avec fusions, une avec ligne insérée, une sans tableaux bien-être),
  formats, ciblage, passerelle Apps Script avec faux services Google (auth, lecture,
  écriture, conflit, introuvable, champ interdit), file de synchro (hors ligne, conflit,
  relance), chrono (heure de fin, pause, relance).
- Vérifier l'interface dans un navigateur mobile headless (mode démo + passerelle simulée).
- Rédiger un README d'installation pas à pas en français (passerelle, hébergement,
  installation sur le téléphone, usage) et ne jamais mettre d'identifiant ou d'e-mail
  personnel dans le code.
