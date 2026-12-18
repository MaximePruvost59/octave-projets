# Déployer Notave sur alwaysdata (offre gratuite)

Guide pour héberger la version autonome de Notave sur le **Cloud public
gratuit** d’alwaysdata : 0 €, 1 Go de SSD, 256 Mo de RAM, 1/4 de CPU,
Node.js + PostgreSQL inclus, site en `https://<compte>.alwaysdata.net`.
Aucun compte n’est créé par ce guide : c’est à toi de le faire dans le
panneau alwaysdata, les étapes sont ci-dessous.

## Ce qu’il faut savoir avant

- **Offre gratuite = usage personnel uniquement**, pas de domaine
  personnalisé pour le site (adresse `*.alwaysdata.net`).
- **Le site Node.js démarre à la première requête et s’arrête après
  ~30 minutes sans visite** : la première visite après une pause est
  plus lente (démarrage à froid). Les services en tâche de fond
  (programmes relancés automatiquement par alwaysdata) ne sont pas
  inclus dans le gratuit : Notave n’en a pas besoin, c’est un site web
  classique.
- **1 Go de disque partagé** entre fichiers, e-mails et base de
  données : installe les dépendances avec `npm ci --omit=dev` (la
  devDependency `embedded-postgres`, utilisée uniquement par les tests,
  est lourde et inutile en production).
- **Sauvegardes conservées 3 jours** sur le gratuit. Les images des
  notes vivent en base (`bytea`, migration 011) : elles sont donc
  couvertes par ces sauvegardes, mais comptent dans le giga partagé
  ci-dessus (10 Mio maximum par image, 50 par note).
- **Compte suspendu si tu ne te connectes pas au panneau
  d’administration pendant 120 jours** (la première année) : pense à
  t’y reconnecter de temps en temps.
- **E-mail de reset** : le relais SMTP d’alwaysdata n’est pas inclus
  dans le Cloud public. Notave envoie ses e-mails directement via le
  SMTP externe configuré (`smtp.bbox.fr`, port 465 SSL) : ça ne passe
  pas par le relais alwaysdata. Si les e-mails de reset n’arrivent pas,
  vérifie les logs du site et le mode restreint du compte (sans carte
  bancaire enregistrée, l’envoi SMTP sortant peut être bridé).
- **Aucun secret dans le dépôt** : les mots de passe et `SMTP_PASS` se
  saisissent uniquement dans le panneau alwaysdata ou en SSH, jamais
  dans Git ni dans le chat.

## 1. Créer le compte gratuit

1. Sur <https://www.alwaysdata.com>, crée un compte et choisis le
   **Cloud public gratuit** (0 €, sans carte bancaire).
2. Choisis le **nom du compte** : il détermine l’adresse du site,
   `https://<compte>.alwaysdata.net`. Note-le, il faudra le donner à
   l’assistant pour `APP_BASE_URL` si tu veux qu’il vérifie le
   déploiement.
3. Connecte-toi au panneau d’administration alwaysdata.

## 2. Créer la base PostgreSQL

1. Dans le panneau : **Bases de données > PostgreSQL > Ajouter une
   base de données**.
2. Choisis un nom de base (par exemple `notave`), un utilisateur et un
   mot de passe fort. Note les trois, plus l’hôte affiché par le
   panneau (de la forme `postgresql-<compte>.alwaysdata.net`).
3. L’URL de connexion à utiliser ensuite est :

   ```text
   postgres://<utilisateur>:<mot-de-passe>@postgresql-<compte>.alwaysdata.net:5432/<base>
   ```

   Si la connexion échoue avec une erreur SSL, ajoute
   `?sslmode=require` à la fin de l’URL.

## 3. Déployer le code en SSH

1. Dans le panneau, récupère l’accès SSH du compte
   (`<compte>@ssh-<compte>.alwaysdata.net`, visible dans le panneau).
2. En SSH :

   ```bash
   git clone https://github.com/MaximePruvost59/octave-projets.git
   cd octave-projets/application-de-prise-de-notes
   npm ci --omit=dev
   ```

   Le dépôt est public : pas besoin de clé SSH ni de token pour le
   cloner. Pour mettre à jour plus tard : `git pull` puis
   `npm ci --omit=dev` et redémarrer le site depuis le panneau.

## 4. Créer le site Node.js

1. Dans le panneau : **Web > Sites > Ajouter un site**, type
   **Node.js**.
2. Réglages :
   - **Version de Node.js** : 24 (l’app exige Node 20+, le
     `Dockerfile` utilise Node 24).
   - **Répertoire de travail** : le dossier de l’application, par
     exemple `~/octave-projets/application-de-prise-de-notes`.
   - **Commande** : `node src/server.js`
   - **Adresse** : `https://<compte>.alwaysdata.net` (l’adresse du
     compte ; pas de domaine personnalisé sur le gratuit).
3. **Ne touche pas à `PORT` ni à `IP`** : alwaysdata les fournit
   automatiquement au site (l’IP est une adresse IPv6). Le serveur
   Notave les lit déjà : `PORT` pour le port, `IP` (ou `HOST`) pour
   l’adresse d’écoute.
4. **Variables d’environnement** du site (dans le panneau, section
   environnement du site) :

   | Variable | Valeur |
   |---|---|
   | `DATABASE_URL` | L’URL PostgreSQL de l’étape 2 |
   | `APP_BASE_URL` | `https://<compte>.alwaysdata.net` |
   | `COOKIE_SECURE` | `true` (le site est en HTTPS) — depuis le lot 2, `Secure` est aussi imposé automatiquement quand `APP_BASE_URL` est en `https://` ; la variable reste une sécurité supplémentaire explicite |
   | `SMTP_HOST` | `smtp.bbox.fr` |
   | `SMTP_PORT` | `465` |
   | `SMTP_SECURE` | `true` |
   | `SMTP_USER` | `noreply.muse@bbox.fr` |
   | `SMTP_PASS` | Le mot de passe SMTP Bbox (à saisir dans le panneau uniquement ; à changer avant la mise en production si c’est encore celui partagé dans le chat) |
   | `MAIL_FROM` | `noreply.muse@bbox.fr` |
   | `SESSION_DAYS` | `30` (optionnel) |
   | `TOTP_ENCRYPTION_KEY` | **Requise pour la double authentification** : longue chaîne aléatoire (32 caractères minimum, par exemple générée par un gestionnaire de mots de passe), à saisir uniquement dans le panneau, jamais dans le dépôt. Elle chiffre les secrets TOTP en base (AES-256-GCM). Sans elle, le site fonctionne normalement mais l’activation de la 2FA est refusée (503) et les paramètres l’indiquent. **À créer avant le déploiement qui introduit la 2FA, puis à ne plus jamais changer ni perdre** : sans la clé d’origine, les secrets deviennent illisibles et chaque compte concerné doit passer par la réinitialisation 2FA de l’admin. Garde-en une copie dans ton gestionnaire de mots de passe |

   Ne mets **pas** `ADMIN_USERNAME` / `ADMIN_PASSWORD` dans les
   variables du site : elles ne servent qu’au seed, lancé une fois en
   SSH (étape 5). Après le premier seed, ne les laisse pas définies :
   chaque relance du seed réinitialiserait le mot de passe admin.

   Le reverse-proxy d’alwaysdata supprime les en-têtes
   `X-Forwarded-For` / `X-Real-IP` entrants et les repose avec la
   vraie IP de l’utilisateur : les limitations de débit s’appuient
   dessus pour identifier l’adresse réelle, sans risque de
   contournement par un en-tête forgé.

## 5. Migrations et compte admin (en SSH)

Le site ne lance **pas** les migrations tout seul (contrairement au
`Dockerfile`, dont la commande inclut `npm run migrate`). Il faut les
lancer en SSH, avec `DATABASE_URL` exportée dans la session :

```bash
cd ~/octave-projets/application-de-prise-de-notes
export DATABASE_URL='postgres://<utilisateur>:<mot-de-passe>@postgresql-<compte>.alwaysdata.net:5432/<base>'
npm run migrate
```

Puis, pour créer le compte admin du panel `/admin` :

```bash
ADMIN_USERNAME=admin ADMIN_PASSWORD='un-mot-de-passe-fort' npm run seed:admin
```

Le script affiche **une seule fois** le code de récupération de
l’admin : note-le. Sans ces deux variables, le seed ne fait rien.

## 6. Vérifications

1. Ouvre `https://<compte>.alwaysdata.net/` : la page de connexion
   **Notave** doit s’afficher (grand titre, fond bordeaux/noir,
   fedora).
2. `https://<compte>.alwaysdata.net/api/health` doit répondre
   `{"ok":true}` (la base répond).
3. Crée un compte depuis l’écran d’inscription, puis connecte-toi et
   crée une note.
4. Teste le reset par e-mail : sur l’écran de connexion,
   « Mot de passe oublié ? », avec un compte qui a renseigné une
   adresse e-mail. Le lien reçu doit pointer vers
   `https://<compte>.alwaysdata.net/reset-password?token=…`.
5. Teste le panel admin sur `https://<compte>.alwaysdata.net/admin`
   avec le compte créé à l’étape 5.
6. Si la page ne répond pas : regarde les logs du site dans le
   panneau (`admin/logs/sites`) — une erreur « Connection to upstream »
   signifie en général que le serveur n’écoute pas sur la bonne IP ou
   le bon port, ou que le répertoire de travail / la commande est
   incorrect.

## 7. Mises à jour

```bash
cd ~/octave-projets/application-de-prise-de-notes
git pull
npm ci --omit=dev
export DATABASE_URL='postgres://…'
npm run migrate
```

Puis redémarre le site depuis le panneau (ou laisse la prochaine
visite le relancer : le site s’arrête après ~30 minutes d’inactivité).

## 8. Intégration continue (GitHub Actions)

En place depuis le 2026-12-09. Le workflow `.github/workflows/deploy.yml`
tourne à chaque push sur `main` (et sur chaque pull request) :

1. **Tests** : `npm ci`, `npm run test:syntax`, `npm test` (Node 24,
   PostgreSQL embarqué pour les tests d’intégration).
2. **Déploiement** (push sur `main` uniquement, si les tests passent) :
   connexion SSH au compte alwaysdata, `git pull`, `npm ci --omit=dev`,
   migrations si `DATABASE_URL` est configurée, redémarrage du site
   via l’API alwaysdata (`POST /v1/site/1120172/restart/`), puis
   vérification de `/api/health` pendant 5 minutes.

Secrets GitHub requis (dépôt > Settings > Secrets and variables >
Actions) :

- `ALWAYSDATA_SSH_KEY` : clé privée SSH ed25519 dédiée à la CI
  (commentaire `notave-ci`). La clé publique correspondante doit être
  ajoutée au compte alwaysdata (panneau : Accès distant > SSH > Clés).
- `ALWAYSDATA_API_KEY` : clé API alwaysdata du compte `notave`
  (panneau : Profil > Clés API), utilisée pour redémarrer le site.
- `DATABASE_URL` (optionnel) : URL PostgreSQL de production, pour
  appliquer les migrations pendant le déploiement. Sans ce secret, les
  migrations sont ignorées et doivent être appliquées à la main en SSH.

Les deux secrets obligatoires doivent être configurés, sinon le job de
déploiement échoue (le contexte `secrets` n’est pas autorisé dans un
`if` de job, donc ce test ne peut pas être fait dans le workflow).
Un déclenchement manuel (workflow_dispatch) lance les tests mais pas
le déploiement : le job de déploiement exige un événement `push`.

Dépannage : si le redémarrage échoue en 401, la valeur de
`ALWAYSDATA_API_KEY` est rejetée. GitHub ne permet pas de relire un
secret, donc la seule vérification possible est de recopier le jeton
depuis le panneau alwaysdata (Profil > Clés API) dans le secret, sans
espace ni retour à la ligne en trop.

## Si le gratuit ne suffit plus

Le **Plus** (à partir de 5 € HT/mois, 50 Go, 1 Go de RAM, 1 CPU)
apporte : domaine personnalisé, services en continu (plus de
démarrage à froid), sauvegardes 7 à 30 jours et relais SMTP. La
configuration de Notave ne change pas : mêmes variables, même
commande de démarrage.

## Rotation des secrets

Après l'intrusion alwaysdata des 15-16 décembre 2026 (bulletin du
18 décembre), tous les secrets hébergés ont été renouvelés le
18 décembre 2026 : mot de passe du compte, `TOTP_ENCRYPTION_KEY`
(avec reset puis réactivation de la 2FA), mot de passe PostgreSQL
et secret GitHub `DATABASE_URL`, mot de passe d'application Gmail
(`SMTP_PASS`), clé SSH de déploiement et jeton d'API
(`ALWAYSDATA_API_KEY`, renouvelé par alwaysdata le 17 décembre).
En cas de nouvel incident, refaire la même rotation dans cet ordre.
