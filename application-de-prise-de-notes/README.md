# Notave — Node.js + PostgreSQL

Version autonome de **Notave**, l’application de notes, simplement : interface web **Material 3** en français et en anglais, back-end **Node.js** (API REST, sans framework) et vraie base de données **PostgreSQL** externe. Les dépendances npm de production sont le pilote `pg`, `nodemailer` (envoi SMTP) et `uqr` (QR code SVG de la double authentification, zéro dépendance) ; `embedded-postgres` n’est qu’une devDependency pour les tests.

## Fonctionnalités

- Inscription simplement avec un **nom d’utilisateur unique** (insensible à la casse) et un mot de passe, connexion, déconnexion
- **Interface Material 3** : rail de navigation sur bureau, barre basse sur mobile, cartes, bouton « Nouvelle note » flottant sur la liste, toasts ; thème **Clair / Sombre / Auto** (stocké en local, défaut Auto) ; puce **FR/EN cliquable** en haut à droite, synchronisée avec le sélecteur de langue des paramètres
- **Français / English** : sélecteur de langue sur l’écran de connexion, dans l’app et dans le panel admin ; la préférence est stockée en base (`users.language`, défaut `fr`) et en `localStorage` avant connexion, la bascule est immédiate sans rechargement, et l’e-mail de réinitialisation est envoyé dans la langue du compte
- **Couleur source** : 15 couleurs aux noms créatifs (Bordeaux Fedora, Violet Améthyste, Bleu Aurora, Vert Sous-bois, Orange Braise, Turquoise Lagune, Rose Ruban, Doré Champagne, Indigo Encre, Brun Moka, Lavande Brume, Rose Dragée, Bleu Nuage, Vert Menthe, Pêche Veloutée), Bordeaux Fedora par défaut ; le choix se fait dans les paramètres, est appliqué immédiatement, stocké en base (`users.color`) et en `localStorage` avant connexion
- **Paramètres** en sections ancrées (Profil, Apparence, Langue, Sécurité, Sessions, Mes données, Application, Zone sensible) : **sessions actives** listées avec révocation (sauf la courante), export des données du compte (Markdown et JSON), **suppression du compte** (mot de passe requis, cascade, irréversible) ; le code de récupération est masqué par défaut et révélé une seule fois à la génération
- **Double authentification TOTP** (Paramètres → Sécurité) : activation en 3 étapes (mot de passe, QR code généré côté serveur + clé manuelle, confirmation par code), **8 codes de secours** affichés une seule fois et stockés hachés (usage unique, régénérables), connexion en deux temps avec jeton temporaire (5 minutes, 5 essais, anti-rejeu, fenêtre ±1 pas), **appareils de confiance** révocables (30 jours), désactivation protégée (mot de passe + code), réinitialisation par un admin en cas de perte du téléphone. Le secret est chiffré au repos (AES-256-GCM, clé dérivée de la variable `TOTP_ENCRYPTION_KEY`, à définir en production : sans elle, l’activation est refusée proprement et les comptes sans 2FA ne sont pas affectés). Un changement ou reset de mot de passe invalide appareils de confiance et connexions en attente
- **PWA installable** : manifest, icônes du logo N (192/512 + maskable), bandeau et dialogue d’installation (Android via `beforeinstallprompt`, instructions iOS Safari, refus mémorisé), carte Paramètres → Application. Le service worker ne met en cache que l’app shell statique, **jamais les données API ni les notes** (réseau d’abord, cache en secours hors-ligne, invalidation par version)
- **Vues Corbeille et Partagées** : la corbeille (restaurer, suppression définitive, délai 30 jours) et les notes partagées (par moi / avec moi, destinataires avec révocation) ont leurs propres vues dans la navigation
- Mots de passe hachés avec **scrypt** (sel aléatoire par utilisateur)
- **Code de récupération** généré à l’inscription, affiché une seule fois, stocké haché en base : il permet de réinitialiser un mot de passe oublié (rotation du code après usage, invalidation de toutes les sessions). Régénérable depuis les paramètres
- **E-mail optionnel** (à l’inscription ou dans les paramètres, unique si renseigné) et **réinitialisation par e-mail** via SMTP : lien à usage unique valable 1 heure, jeton stocké haché, réponse toujours neutre (pas d’énumération de comptes). Sans SMTP configuré, le code de récupération reste le repli
- **E-mail de notification de partage** (FR/EN selon la langue du destinataire) : quand une note est partagée avec quelqu’un qui a renseigné une adresse, il reçoit un e-mail ; un échec d’envoi ne fait jamais échouer le partage
- Changement de mot de passe connecté (les autres sessions sont fermées)
- Sessions serveur stockées en base (jeton haché), cookie `httpOnly`, `SameSite=Lax`, `Secure` configurable
- **Panel admin** sur `/admin`, réservé aux comptes avec le rôle `admin` : statistiques (utilisateurs, administrateurs, notes, partages), liste des utilisateurs avec nombre de notes/partages, promouvoir/rétrograder le rôle, renvoi d’un e-mail de réinitialisation (icône enveloppe), désactivation/réactivation, nouveau code de récupération ou mot de passe temporaire, suppression de compte
- Notes isolées par compte : créer, modifier, épingler, rechercher
- **Recherche insensible aux accents et à la casse** : « idees ete » retrouve « Idées d’été » ; tous les mots doivent correspondre (ET logique), étiquettes incluses
- **Export** des notes accessibles (hors corbeille) en **Markdown** ou **JSON** téléchargeable, partages inclus avec leur propriétaire, depuis les paramètres (« Mes données »)
- **Éditeur** : barre d’outils Markdown visible aussi sur mobile, titre non tronqué (grandit avec le contenu), **compteur de mots et de caractères** et heure de dernière sauvegarde ; l’aperçu Markdown léger (titres, gras/italique, listes, cases à cocher cliquables, liens sûrs ; tout HTML injecté est échappé) reste disponible
- **Barre d’outils Markdown** dans l’éditeur : gras, italique, barré, titres H1/H2/H3, listes à puces et numérotées, tâches, lien, code en ligne, bloc de code, citation et séparateur ; elle enveloppe la sélection ou insère un texte à remplacer, et rebascule en Édition depuis l’aperçu
- **Images dans les notes** : bouton **Image** de la barre Markdown, dialogue d’ajout (choix de fichier ou glisser-déposer, texte alternatif qui sert de légende), coller direct dans l’éditeur, glisser-déposer sur la note, bandeau « Images de la note » (vignettes, légende modifiable, plein écran, retrait), rendu pleine largeur avec légende dans l’aperçu et vignette de couverture sur les cartes de la liste. Le Markdown ne contient qu’une référence `![légende](notave-image:<id>)` ; le binaire vit en base PostgreSQL (`bytea`, migration 011), donc il suit la note dans le partage, la corbeille (purge en cascade) et les sauvegardes de la base. JPEG, PNG, WebP et GIF acceptés d’après les magic bytes (SVG refusé, fichiers déguisés refusés), 10 Mio maximum par image, 50 images maximum par note, 30 uploads par heure et par compte ; les photos HEIC sont converties en JPEG côté client quand le navigateur sait les décoder. Une image n’est servie qu’avec une session ayant accès à la note. L’export JSON embarque les images en base64 ; l’export Markdown garde les références lisibles
- **Historique des versions** : état précédent conservé avant chaque modification de contenu (20 versions maximum par note, sauvegardes d’une même session d’écriture regroupées), restauration réversible, accessible au propriétaire et aux destinataires du partage
- **Sauvegarde automatique** pendant l’écriture (debounce ~800 ms) avec indicateur d’état ; le bouton « Enregistrer » reste disponible et une erreur réseau ne perd pas le texte
- **Corbeille** : suppression douce, restauration, suppression définitive, purge automatique après 30 jours ; les notes en corbeille sont exclues des listes, de la recherche et des partages
- **Étiquettes** : jusqu’à 10 par note (30 caractères maximum, normalisées en minuscules), affichées sur les cartes et filtrables
- Partage entre utilisateurs :
  - le propriétaire ajoute/retire des destinataires et voit la liste ; l’ajout passe par une recherche (2 caractères minimum, 8 résultats maximum, insensible à la casse et aux accents), sans jamais exposer l’annuaire complet des comptes ; la recherche accepte un nom d’utilisateur **ou une adresse e-mail** renseignée sur le compte, et le partage peut aussi se faire directement par e-mail (même réponse neutre quand aucun compte ne correspond, sans révéler si l’adresse existe) ; le destinataire reçoit un e-mail de notification s’il a renseigné une adresse ;
  - le destinataire voit la note dans « Partagées avec moi », peut la modifier et quitter le partage ;
  - suppression, épinglage et re-partage réservés au propriétaire, contrôlés côté serveur sur chaque route
- **Autocomplétion des domaines e-mail** à l’inscription et dans les paramètres : après le @, les domaines courants sont proposés (gmail.com, icloud.com, outlook.com, …), sélection au clic, à Entrée/Tab ou aux flèches
- Validation des entrées et requêtes SQL paramétrées

## Architecture

```text
application-de-prise-de-notes/
├── compose.yaml          # App + PostgreSQL pour le développement local
├── Dockerfile
├── migrations/
│   ├── 001_init.sql      # users, sessions, notes, note_shares
│   ├── 002_users_admin_recovery.sql  # rôle, code de récupération, désactivation
│   ├── 003_email_password_reset.sql  # e-mail optionnel, jetons de reset
│   ├── 004_trash_and_tags.sql        # corbeille (deleted_at), étiquettes
│   ├── 005_versions_and_tag_case.sql  # historique des versions, étiquettes en minuscules
│   ├── 006_language.sql            # langue préférée du compte (fr/en, défaut fr)
│   ├── 007_color.sql               # couleur source du compte (10 couleurs, défaut bordeaux)
│   ├── 008_colors_pastels.sql      # 5 couleurs pastel : 15 couleurs au total
│   ├── 009_sessions_user_agent.sql # user-agent des sessions (identification)
│   ├── 010_temp_password.sql       # mot de passe temporaire admin (48 h)
│   └── 011_note_images.sql         # images des notes en bytea (références notave-image:<id>)
├── public/               # Interface Material 3 (HTML/CSS/JS, sans build)
│   ├── index.html        # Application
│   ├── admin.html        # Panel d’administration (/admin)
│   ├── styles.css
│   ├── app.js
│   ├── i18n.js           # Chaînes front fr/en, bascule immédiate, persistance localStorage
│   ├── theme.js          # Couleur source : liste, hexadécimaux, application, persistance localStorage
│   ├── email-domains.js  # Domaines e-mail proposés après le @, suggestions et complétion
│   ├── markdown.js       # Rendu Markdown léger échappé (aperçu, cases à cocher) et barre d’outils
│   └── admin.js
├── src/
│   ├── server.js         # Point d’entrée : dispatch HTTP + fichiers statiques
│   ├── config.js         # Réglages depuis l’environnement (port, sessions, URL)
│   ├── http.js           # Réponses JSON, corps de requête borné, cookies
│   ├── sessions.js       # Sessions serveur (jeton haché) et gardes d’accès
│   ├── rate-limit.js     # Limitations anti-abus en mémoire
│   ├── notes.js          # Domaine notes : validation, étiquettes, corbeille
│   ├── images.js         # Domaine images : magic bytes, références Markdown, légendes
│   ├── auth.js           # Hachage scrypt, codes de récupération, validation
│   ├── mailer.js         # Envoi SMTP (reset par e-mail et notification de partage, fr/en selon la langue du compte), inactif sans configuration ; gabarit Material 3 (bandeau bordeaux, bouton d’action, lien complet, validité 1 heure, mode sombre)
│   ├── i18n.js           # Chaînes serveur fr/en, langue du compte, Accept-Language
│   ├── colors.js         # Couleurs source : liste, hexadécimaux, validation
│   ├── db.js             # Pool PostgreSQL (DATABASE_URL ou variables PG*)
│   ├── migrate.js        # Applique les migrations SQL versionnées
│   ├── seed-admin.js     # Crée/met à jour le compte admin (variables d’environnement)
│   └── routes/
│       ├── auth.js       # /api/auth/* : comptes, reset par code ou e-mail
│       ├── admin.js      # /api/admin/* : gestion des utilisateurs
│       ├── notes.js      # Notes, corbeille, étiquettes, partages
│       └── images.js     # Images des notes : upload, lecture contrôlée, retrait
└── tests/
    ├── unit.test.mjs     # Tests unitaires (auth, codes de récupération)
    ├── app.test.mjs      # Tests d’intégration HTTP contre un vrai PostgreSQL
    └── smoke.mjs         # Test HTTP de bout en bout (serveur déjà démarré)
```

Les migrations sont suivies dans la table `schema_migrations` et appliquées sous verrou consultatif PostgreSQL, donc relancer `npm run migrate` est sans danger.

## Lancement local avec Docker (recommandé)

Prérequis : Docker avec Compose.

```bash
cd application-de-prise-de-notes
docker compose up --build
```

Puis ouvrez <http://localhost:3000>. Le conteneur applicatif lance les migrations, le seed admin (si `ADMIN_USERNAME`/`ADMIN_PASSWORD` sont définis), puis le serveur. Les données PostgreSQL persistent dans le volume `notes-db`.

Pour changer le mot de passe de développement de la base ou le port :

```bash
POSTGRES_PASSWORD='un-mot-de-passe-local' APP_PORT=8080 docker compose up --build
```

## Lancement sans Docker

Prérequis : Node.js 20+ et un PostgreSQL accessible.

```bash
cd application-de-prise-de-notes
npm ci
cp .env.example .env   # puis ajustez DATABASE_URL
set -a; . ./.env; set +a
npm run migrate
npm run seed:admin   # optionnel, si ADMIN_USERNAME/ADMIN_PASSWORD sont définis
npm start
```

L’application écoute sur `http://localhost:3000` (variable `PORT`).

## Variables d’environnement

| Variable | Rôle | Défaut |
|---|---|---|
| `DATABASE_URL` | URL PostgreSQL complète (`postgres://user:pass@host:5432/db`) | — |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD` | Alternative à `DATABASE_URL` | `localhost`, `5432`, `notes`, `notes`, — |
| `PORT` | Port HTTP du serveur | `3000` |
| `HOST` / `IP` | Hôte d’écoute (alwaysdata fournit `IP`, adresse IPv6 du site ; vide = toutes les adresses) | — |
| `COOKIE_SECURE` | `true` pour n’envoyer le cookie de session qu’en HTTPS | `false` |
| `SESSION_DAYS` | Durée de vie des sessions en jours | `30` |
| `ADMIN_USERNAME` | Nom du compte administrateur commun créé par `npm run seed:admin` | — |
| `ADMIN_PASSWORD` | Mot de passe du compte admin (jamais commité, 8 caractères minimum) | — |
| `APP_BASE_URL` | URL publique de l’application, utilisée dans les liens de reset par e-mail | `http://localhost:3000` |
| `SMTP_HOST` | Serveur SMTP pour l’envoi des e-mails de reset (vide = envoi désactivé) | — |
| `SMTP_PORT` | Port SMTP | `587` (`465` si `SMTP_SECURE=true`) |
| `SMTP_SECURE` | `true` pour TLS implicite (port 465 en général) | `false` |
| `SMTP_USER` / `SMTP_PASS` | Identifiants SMTP (jamais commités) | — |
| `MAIL_FROM` | Adresse d’expédition des e-mails | `SMTP_USER` |

Ne commitez jamais de vrai secret : `.env` est ignoré par Git, seul `.env.example` est versionné.

## Déploiement externe

Guide détaillé pour l’offre gratuite alwaysdata :
[`docs/deploy-alwaysdata.md`](docs/deploy-alwaysdata.md) (compte gratuit,
base PostgreSQL, site Node.js, variables d’environnement, migrations,
seed admin, vérifications).

1. Créez une base PostgreSQL chez votre hébergeur (base managée ou serveur dédié).
2. Déployez ce dossier comme service Node.js (ou via le `Dockerfile` fourni) avec la commande de démarrage `npm run migrate && npm start`.
3. Définissez `DATABASE_URL` avec les identifiants fournis par l’hébergeur, et `COOKIE_SECURE=true` derrière HTTPS.
4. Servez l’application derrière un reverse proxy HTTPS (l’hébergeur s’en charge généralement).

Aucune donnée personnelle n’est incluse dans le code : les comptes se créent depuis l’écran d’inscription.

## Compte administrateur et panel /admin

Le panel d’administration est sur **`/admin`** et n’est accessible qu’aux comptes avec le rôle `admin`. Le compte admin commun se crée via l’environnement, jamais en dur dans le code :

```bash
ADMIN_USERNAME=admin ADMIN_PASSWORD='un-mot-de-passe-fort' npm run seed:admin
```

À la création, le script affiche une seule fois le code de récupération de l’admin. Relancer le seed avec le même nom réinitialise le mot de passe, réactive le compte et invalide ses sessions. Sans `ADMIN_USERNAME`/`ADMIN_PASSWORD`, le seed ne fait rien. Avec Docker Compose, définissez ces deux variables dans l’environnement : le conteneur lance le seed au démarrage.

Depuis le panel : statistiques, liste des utilisateurs (notes, partages reçus/donnés), promouvoir/rétrograder le rôle, renvoi d’un e-mail de réinitialisation, désactivation/réactivation (la désactivation ferme les sessions et bloque la connexion), génération d’un nouveau code de récupération ou d’un mot de passe temporaire (affichés une seule fois), suppression de compte en cascade. Un admin ne peut ni se désactiver, ni se rétrograder, ni se supprimer lui-même.

## Mot de passe oublié

Deux moyens complémentaires :

1. **Par e-mail** (si l’utilisateur a renseigné une adresse et que SMTP est configuré) : l’écran « Mot de passe oublié ? » demande le nom d’utilisateur ou l’e-mail et répond toujours de la même façon, que le compte existe ou non. Un lien de réinitialisation valable **1 heure**, à usage unique, est envoyé ; le jeton est stocké haché en base, une nouvelle demande invalide les précédents, et le reset ferme toutes les sessions. Un admin peut aussi renvoyer cet e-mail depuis `/admin` (erreurs explicites : compte sans e-mail, SMTP non configuré).
2. **Par code de récupération** (repli, toujours disponible) : à l’inscription, un code est affiché une seule fois et stocké haché en base. L’écran « Utiliser mon code de récupération » demande le nom d’utilisateur, ce code et un nouveau mot de passe ; après usage, un nouveau code est généré et toutes les sessions sont invalidées. Le code peut aussi être régénéré depuis les paramètres (mot de passe requis), ou réémis par un admin depuis `/admin`.

### Configurer l’envoi d’e-mails (SMTP)

Définissez les variables `SMTP_*`, `MAIL_FROM` et `APP_BASE_URL` (voir le tableau ci-dessus et `.env.example`). Exemple générique, à adapter à votre fournisseur :

```bash
APP_BASE_URL=https://notes.exemple.fr
SMTP_HOST=smtp.exemple.fr
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=notes@exemple.fr
SMTP_PASS='le-mot-de-passe-ou-cle-api-fourni-par-le-fournisseur'
MAIL_FROM='Notave <notes@exemple.fr>'
```

Sans `SMTP_HOST`, aucun e-mail n’est envoyé et l’application fonctionne normalement avec le seul code de récupération. L’envoi réel dépend donc des identifiants SMTP fournis à l’hébergement ; pensez aussi à la réputation d’expédition (SPF/DKIM chez votre fournisseur) pour éviter les spams.

## Tests

Suite complète (unitaires + intégration HTTP contre un vrai PostgreSQL embarqué, migrations incluses) :

```bash
npm ci
npm test
```

Elle couvre inscription et unicité du nom d’utilisateur, connexion, reset via code de récupération avec rotation et invalidation des sessions, e-mail optionnel et son unicité, reset par e-mail (réponse neutre, envoi capturé par un transport de test, jeton valide/expiré/réutilisé, comportement sans SMTP), changement de mot de passe, CRUD/épinglage/recherche des notes (dont insensible aux accents), export Markdown/JSON, rendu Markdown échappé, historique des versions et restauration, partage et autorisations (dont notification par e-mail et absence de renvoi), refus d’accès admin aux non-admins, seed admin, désactivation, reset admin et suppression de compte, sessions actives (liste, révocation, protection de la courante), suppression de compte par l’utilisateur, rôles admin (promouvoir/rétrograder, auto-rétrogradation refusée), renvoi d’e-mail de réinitialisation par l’admin, 15 couleurs dont les pastels, ainsi que l’internationalisation : langue par défaut, bascule et persistance en base, messages d’erreur et e-mail de reset en anglais, export dans la langue du compte, parité des dictionnaires fr/en.

Syntaxe seule : `npm run test:syntax`. Test de bout en bout contre un serveur déjà démarré : `BASE_URL=http://localhost:3000 npm run test:smoke`.
