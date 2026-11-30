# Force — appli de séances de force athlétique

Appli mobile (PWA) pour remplir le programme du coach **séance par séance**, directement
dans son Google Sheet, avec un **chrono de repos** toujours visible. Elle fonctionne sans
réseau en salle et envoie les saisies dès que le réseau revient.

- `app/` — l'appli (HTML/CSS/JS sans build), à héberger en HTTPS.
- `apps-script/` — la passerelle Google Apps Script qui lit et écrit le Sheet.
- `src/` — exports CSV du coach, **jamais modifiés** et **non versionnés** (`.gitignore`) :
  le programme du coach ne part pas sur GitHub. S'ils sont présents, `npm test` vérifie
  qu'ils se lisent bien. Les tests et la démo utilisent un programme fictif
  (`tests/fixtures/programme-fictif.csv`).
- `tests/` — `npm test` (Node ≥ 20, aucune dépendance).
- `docs/superpowers/` — conception et plan.

## Ce que l'appli écrit dans le Sheet

| Case | Contenu |
|---|---|
| RPE réel | un RPE par série : `8 / 8,5 / 9` |
| remarque | texte libre ; si la charge diffère de celle du coach (ou s'il n'y en a pas) : `83 kg — texte` ou `83 / 83 / 80 kg — texte` |
| Échelle de douleur / État de forme | note 0–10, ligne `S<semaine>`, colonne `J<n° de séance>` |

Elle n'écrit **jamais** dans « RPE prévu » ni « Charge ». Chaque case est retrouvée par ses
libellés (séance, exercice, semaine) au moment de l'écriture : si le coach ajoute des lignes,
rien n'atterrit au mauvais endroit. Si une case a été modifiée dans le Sheet entre-temps,
l'appli ne l'écrase pas et demande quoi garder. Si une case n'existe plus (exercice
renommé, onglet supprimé), la saisie est gardée dans « À vérifier » au lieu d'être perdue.
Les RPE et remarques sont écrits en texte (jamais transformés en date ou en formule).

## Installation (une seule fois)

### 1. La passerelle Google (≈ 5 min, sur ordinateur)

À faire **avec le compte Google qui a les droits de modification sur le Sheet du coach**.

1. Aller sur <https://script.google.com> → **Nouveau projet**. Le nommer « Force passerelle ».
2. Remplacer le contenu de `Code.gs` par celui de `apps-script/Code.gs`.
3. Ajouter un 2ᵉ fichier au projet : dans la colonne de gauche, à côté de **Fichiers**,
   cliquer sur **+** → **Script** → taper `Parser` puis Entrée (Google ajoute `.gs`). Effacer
   la petite fonction vide qu'il contient et coller **tout** le contenu de
   `app/js/pl-core.js`, puis 💾 Enregistrer. (`Code.gs` utilise ce fichier pour lire le
   programme du coach ; c'est le même code que dans l'appli.)
4. ⚙ **Paramètres du projet** → *Propriétés du script* → **Ajouter** :
   - `TOKEN` = un code secret long (ex. 20 caractères au hasard). Le noter.
   - `SHEET_IDS` = l'ID du Google Sheet du coach (la partie entre `/d/` et `/edit` dans son
     lien). Si le coach crée un nouveau fichier, ajouter son ID séparé par une virgule.
     Le script refuse tout autre Sheet : même avec le code secret, personne ne peut
     toucher à tes autres fichiers.
5. **Déployer › Nouveau déploiement** → type **Application Web** :
   - *Exécuter en tant que* : **Moi**
   - *Qui a accès* : **Tout le monde**
   → **Déployer**, autoriser l'accès (écran « Google n'a pas validé cette appli » :
   *Paramètres avancés › Accéder à Force passerelle*). Copier l'**URL de l'application Web**
   (`https://script.google.com/macros/s/…/exec`).

« Tout le monde » est nécessaire pour que le téléphone puisse appeler le script sans
connexion Google ; c'est le code secret qui protège l'accès. Ne pas le partager.

Après une modification du script : **Déployer › Gérer les déploiements › ✎ › Nouvelle
version** (l'URL reste la même).

### 2. Héberger l'appli (GitHub Pages, gratuit)

1. Créer un dépôt GitHub et y pousser ce dossier (branche `main`).
2. Dépôt → **Settings › Pages › Source : GitHub Actions**.
3. Le workflow `.github/workflows/pages.yml` lance les tests puis publie `app/`.
   L'adresse s'affiche dans l'onglet *Actions* (`https://<compte>.github.io/<dépôt>/`).

Tout autre hébergement statique HTTPS convient (Netlify, Cloudflare Pages…) : publier le
dossier `app/`.

### 3. Sur le téléphone

1. Ouvrir l'adresse de l'appli :
   - **iPhone** : dans Safari → Partager → **Sur l'écran d'accueil**.
   - **Android** : dans Chrome → ⋮ → **Installer l'application**.
2. Ouvrir l'appli → ⚙ Réglages : coller le lien du Google Sheet, l'URL du script et le code
   secret → **Se connecter** → choisir l'onglet du bloc en cours → **Enregistrer**.

Le bouton **Mode démo** permet d'essayer l'appli sans rien configurer (saisies gardées
dans le téléphone).

## Au quotidien

- L'appli ouvre directement la prochaine séance non terminée.
- Toucher la série à faire → ajuster la charge si besoin (±2,5) → toucher le RPE :
  la série est enregistrée.
- ✎ pour une remarque. En bas de séance : douleur et forme.
- Pastille en haut : ✓ tout est envoyé · ↑n en attente · !n à vérifier.
- ⟳ recharge le programme (modifs du coach). Nouveau bloc = nouvel onglet : le choisir
  dans les réglages. Nouveau fichier : coller son lien dans les réglages.

### Chrono

Outil indépendant, toujours visible en bas ; il ne démarre jamais tout seul (▶ ou un
préréglage pour le lancer) : 1:30 / 2:00 / 3:00 / 5:00, pause, +15 s, remise à zéro ; durée par
défaut dans les réglages. L'écran reste allumé pendant le décompte. Bip + vibration à la fin
(pas de vibration sur iPhone ; si l'appli est en arrière-plan à la fin du repos, l'alerte
retentit au retour dans l'appli — le temps affiché reste juste).

## Développement

```bash
npm test                      # tests du parseur, de la passerelle, de la synchro et du chrono
cd app && python3 -m http.server 8000   # puis http://localhost:8000 (mode démo)
```

Quand un fichier de `app/` change, incrémenter `VERSION` dans `app/sw.js` pour que les
téléphones récupèrent la nouvelle version. Si `app/js/pl-core.js` change, recopier son
contenu dans `Parser.gs` et redéployer la passerelle.
# powerlifting-app
