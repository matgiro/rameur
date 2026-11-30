# Rameur — PWA FTMS + historique sur le NUC

Le **téléphone Android** (Chrome) se connecte au rameur en Bluetooth (Web Bluetooth, protocole FTMS).
Le **NUC** sert l'appli, stocke profils et séances (fichiers JSON dans `data/`) et demande à **Claude
Code** (ton abonnement Claude, sans clé API) de générer les programmes d'entraînement. Aucune dépendance npm.

```
Merach R50 Pro ──BLE──▶ Téléphone (Chrome, PWA) ──Wi-Fi/HTTPS──▶ NUC (Node + Caddy)
```

## Installation facile avec CasaOS (recommandée)
Aucune ligne de commande sur le NUC.

1. **Déposer l'appli** — CasaOS → **Fichiers** → `DATA` → `AppData` → crée le dossier `rameur`
   → dépose-y **rameur.zip** (sans le décompresser).
2. **Installer** — CasaOS → **App Store** → **+** (en haut à droite) → **Installer une appli
   personnalisée** → **Importer** → colle le contenu de `deploy/docker-compose.yml` → **Installer**.
3. Le premier démarrage prend 1 à 2 minutes (décompression + installation de Claude Code).
   L'appli est ensuite sur `http://<IP-du-NUC>:3456`.
4. **Jeton Claude** — sur ton PC, dans un terminal où Claude Code est installé :
   `claude setup-token` → connecte-toi → copie le jeton (`sk-ant-oat01-…`). Dans l'appli :
   **⚙ Réglages** → colle-le → **Tester** → « Claude répond ✓ ». Il est gardé sur le NUC
   (`data/settings.json`) et n'est jamais renvoyé au téléphone.

**Mise à jour** : dépose le nouveau `rameur.zip` dans le même dossier (remplace l'ancien) et
redémarre l'appli dans CasaOS. Tes profils et séances (`/DATA/AppData/rameur/data`) sont conservés.

**HTTPS pour le Bluetooth** : le plus simple est le réglage Chrome du téléphone (section 2,
option A) avec l'adresse `http://<IP-du-NUC>:3456`.

**Si le test échoue** (« pas connecté à ton abonnement ») : regénère un jeton avec
`claude setup-token`. En dernier recours : CasaOS → appli Rameur → **Terminal** → `claude` →
`/login` (efface alors le jeton dans les Réglages). La connexion est gardée dans
`/DATA/AppData/rameur/claude-home`.

> L'installation manuelle ci-dessous (systemd) reste possible si tu ne veux pas Docker.

## 0. Vérifier le rameur (5 min, avant tout)
1. Installe **nRF Connect** (Play Store), ferme l'appli Merach.
2. Scanne, connecte-toi au rameur : tu dois voir le service **0x1826 Fitness Machine**.
3. Active les notifications sur **0x2AD1 Rower Data** et rame : des trames doivent défiler.

## 1. Installer sur le NUC (manuel, sans CasaOS)
```bash
sudo apt install -y nodejs          # Node >= 18 (node --version)
sudo mkdir -p /opt/rameur && sudo cp -r . /opt/rameur && sudo chown -R $USER: /opt/rameur
sudo cp deploy/rameur.service /etc/systemd/system/
sudo nano /etc/systemd/system/rameur.service   # remplace « matthieu » par ton utilisateur Linux
sudo systemctl daemon-reload && sudo systemctl enable --now rameur
npm test                            # vérifie le parseur FTMS
```
L'appli tourne sur `http://<IP-du-NUC>:3000`.

### Claude avec ton abonnement (sans clé API)
Comme pour ton appli WhatsApp, le serveur lance **Claude Code** en mode non interactif
(`claude -p`) : les programmes sont comptés dans ton abonnement Claude (Pro ou Max), rien n'est
facturé à l'usage.

1. Installe Claude Code sur le NUC, avec ton utilisateur habituel (pas root) :
```bash
curl -fsSL https://claude.ai/install.sh | bash
claude --version
```
2. Connecte-le à ton abonnement, au choix (ou plus simple : colle le jeton dans ⚙ Réglages de l'appli) :
   - **simple** : lance `claude` une fois sur le NUC, tape `/login` et suis le lien
     (tu peux ouvrir le lien depuis ton PC) ;
   - **jeton longue durée** : sur une machine avec navigateur, `claude setup-token`, puis sur le NUC :
     `echo 'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-...' > /opt/rameur/.env && chmod 600 /opt/rameur/.env`
3. Vérifie : `echo 'Réponds juste OK' | claude -p` doit afficher `OK`.
4. `sudo systemctl restart rameur`

Réglages possibles dans `/opt/rameur/.env` : `CLAUDE_MODEL=opus` (défaut `sonnet`),
`CLAUDE_BIN=/chemin/vers/claude`. Claude Code est lancé dans un dossier temporaire vide : il n'a
accès à aucun fichier du NUC. Une génération prend en général 30 s à 2 min.

> Si un jour tu préfères l'API payante, mets `ANTHROPIC_API_KEY=...` dans `.env` : elle est alors
> utilisée à la place de Claude Code.

Les données du profil (âge, taille, poids, objectifs, contraintes) et le résumé des 15 dernières
séances sont envoyés à Claude au moment de la génération.

## 2. HTTPS (obligatoire pour Web Bluetooth)

### Option A — rapide, pour tester
Sur le téléphone : `chrome://flags` → **Insecure origins treated as secure** →
ajoute `http://<IP-du-NUC>:3000` → Relancer.

### Option B — propre, avec Caddy
```bash
sudo apt install -y caddy
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile   # remplace 192.168.1.50 par l'IP du NUC
sudo systemctl reload caddy
```
Installe ensuite le certificat racine de Caddy sur le téléphone :
`/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt`
→ copie-le sur le téléphone → Paramètres → Sécurité → Chiffrement et identifiants →
Installer un certificat → **Certificat CA**.
L'appli est alors sur `https://<IP-du-NUC>:8443`.

> Donne une IP fixe au NUC (bail DHCP réservé dans ta box), sinon l'adresse changera.

## 3. Utiliser

> **Reconnexion automatique** : l'appli se reconnecte toute seule au dernier rameur à l'ouverture,
> au retour dans l'appli et après une coupure en pleine séance. Si Chrome redemande de choisir le
> rameur à chaque fois, active `chrome://flags` → **Web Bluetooth new permissions backend**, relance
> Chrome et connecte le rameur une dernière fois. « Choisir un autre rameur » permet d'en changer.
1. Ouvre l'adresse dans Chrome → menu ⋮ → **Ajouter à l'écran d'accueil**.
2. **Connecter le rameur** → choisis-le dans la liste.
3. Au premier lancement, crée ton **profil** (✎ pour le modifier, menu déroulant pour en changer).
4. **Générer / ajuster avec Claude** → le programme apparaît par semaines. Tu peux ajouter une
   demande (« trop dur », « plus d'intervalles »…) : Claude tient compte de ton historique réel.
5. **Lancer cette séance** → mode guidé : étape en cours, cible (cadence, allure, effort), temps ou
   distance restants, bip + vibration à chaque changement d'étape. L'allure passe en vert quand tu
   es dans la cible (±3 s), orange si trop lent, bleu si trop rapide.
   Ou **Séance libre** pour ramer sans programme.
6. À la fin, la séance part sur le NUC et est cochée dans le programme.

### Courbes et voix
- **Courbe de cadence en direct** pendant la séance (5 dernières minutes, cible de l'étape en
  pointillés). Se désactive dans ⚙ Réglages.
- **Historique** : touche une séance pour voir ses courbes (cadence, allure, puissance, fréquence
  cardiaque) avec les étapes en fond de couleur.
- **Voix** : annonce le départ, chaque étape (durée, cadence, allure, levier, consigne), « 10 secondes »
  avant la fin d'une étape chronométrée et le bilan final. 🔊 / 🔇 en haut pour couper le son.
  Dans l'appli Android, la voix baisse le son de Netflix ou Deezer le temps de la phrase.

### Regarder une vidéo en ramant
- **Stats en fenêtre flottante** : une petite fenêtre (allure, cadence, watts, distance, temps,
  étape guidée) reste par-dessus les autres applis. Lance la séance, appuie sur le bouton, puis
  ouvre YouTube, Netflix, Prime… La fenêtre se déplace et se redimensionne.
  Garde le Bluetooth actif : laisse Chrome en arrière-plan, ne le ferme pas. Si Android coupe la
  connexion après un moment, désactive l'optimisation de batterie pour Chrome
  (Paramètres → Applis → Chrome → Batterie → Sans restriction).
- **Tablette** : l'écran partagé d'Android marche aussi (appli Rameur d'un côté, vidéo de l'autre).
  L'affichage s'adapte aux petites fenêtres (fenêtre contextuelle, écran partagé) : seules les
  stats essentielles restent, en grand.
- **Netflix / YouTube / Deezer** : boutons sur l'écran principal. Ils lancent
  l'appli Android (jamais un onglet : la page Rameur reste ouverte). Netflix et YouTube ouvrent
  d'abord la fenêtre flottante des stats.
  ⚠️ Chrome peut couper le Bluetooth quand il passe en arrière-plan. La séance continue et la
  connexion reprend dès ton retour dans Rameur (les totaux du rameur ne sont pas perdus).
  Sur tablette, l'**écran partagé** (Rameur + Netflix/Deezer visibles ensemble) évite la coupure.

### Tester sans le rameur
Ouvre l'appli avec `?demo` à la fin de l'adresse (ex. `http://192.168.1.50:3000/?demo`) :
« Connecter le rameur » branche alors un rameur simulé.
   Si le NUC est injoignable, la séance reste sur le téléphone et sera renvoyée au prochain lancement.

## Appli Android (Bluetooth qui ne coupe jamais + bulle de stats)
Le dossier `android/` contient une petite appli qui affiche Rameur (la même page, servie par le
NUC) et ajoute ce que Chrome ne sait pas faire :
- **Bluetooth natif en service de premier plan** : la connexion au rameur tient derrière Netflix,
  Deezer, YouTube et écran éteint ; reconnexion automatique au dernier rameur.
- **Bulle de stats** par-dessus n'importe quelle appli (déplaçable ; un toucher la réduit, ✕ la ferme).
- Boutons Netflix / YouTube / Deezer qui ouvrent directement les applis (avec la bulle).
- Bulle : ↩ revient dans Rameur, ✕ la ferme ; elle se cache toute seule quand Rameur est à l'écran.
- Pas besoin de HTTPS ni de réglage `chrome://flags`.

### Fabriquer l'APK avec GitHub (rien à installer)
1. Crée un dépôt sur github.com (ex. `rameur`).
2. Décompresse `rameur.zip` sur ton PC. Dans le dépôt : **Add file → Upload files**, glisse tout le
   **contenu** du dossier `rameur` (y compris les dossiers `.github` et `android`) → **Commit**.
3. Onglet **Actions** : « APK Android » se lance tout seul (5 à 10 min).
4. Onglet **Releases** → **apk** → `Rameur.apk`. Lien fixe :
   `https://github.com/<ton-compte>/rameur/releases/download/apk/Rameur.apk`
   (dépôt privé : connecte-toi à GitHub dans le navigateur de la tablette pour le télécharger).
5. Sur la tablette : télécharge et ouvre `Rameur.apk`, autorise l'installation depuis Chrome.
   Les mises à jour s'installent par-dessus (même signature, clé dans `android/keystore`).

Alternative : ouvre le dossier `android` dans **Android Studio** → Build → Build APK(s).

### Premier lancement
1. Adresse du NUC (pré-remplie `http://192.168.1.27:3456`) ; modifiable ensuite dans ⚙ Réglages.
2. **Connecter le rameur** → autorise « Appareils à proximité » et les notifications.
3. **Bulle de stats** → autorise « Afficher par-dessus d'autres applis », reviens, appuie de nouveau.


| Fichier | Rôle |
|---|---|
| `public/ftms.js` | Décodage complet de la trame Rower Data (spec FTMS §4.8) |
| `public/app.js` | Connexion BLE, Control Point, séance, envoi au NUC |
| `public/workout.js` | Moteur de séance guidée (étapes au temps ou à la distance) |
| `server.js` | Fichiers statiques + API séances et profils |
| `public/overlay.js` | Fenêtre flottante dans Chrome (canvas → vidéo Picture-in-Picture), lanceurs d'applis |
| `settings.js` | Réglages (jeton Claude, modèle, clé API facultative) stockés sur le NUC |
| `coach.js` | Appel à Claude Code (`claude -p`, abonnement) ou à l'API, normalisation du programme |
| `deploy/docker-compose.yml` | Appli personnalisée CasaOS |
| `test/` | Tests : parseur FTMS, moteur de séance, API avec un faux Claude Code (`npm test`) |

## Dépannage
- **« Claude Code introuvable »** : vérifie `CLAUDE_BIN` (`which claude` sur le NUC).
- **« pas connecté à ton abonnement »** : relance `claude` puis `/login` avec le même utilisateur que
  le service. Avec un jeton `setup-token` qui renvoie 401, préfère `/login`.
- **Rameur absent de la liste** : appli Merach encore connectée, ou rameur en veille (donne quelques coups).
- **Connecté mais aucune donnée** : regarde la console (`chrome://inspect` depuis le PC) ; certains
  rameurs n'envoient qu'après le Control Point, déjà géré dans `app.js`.
- **Valeurs incohérentes** : compare une trame brute de nRF Connect avec `parseRowerData`.

## Pistes
Graphiques par séance (les échantillons à 1 s sont stockés), export Strava/FIT, ceinture cardio BLE (service 0x180D),
ajustement automatique du programme par Claude après chaque semaine.
