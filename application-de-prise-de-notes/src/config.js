/**
 * Configuration lue depuis l’environnement, en un seul endroit.
 * Aucune valeur secrète ici : seuls des réglages (port, durées, URL publique).
 * Les identifiants (base, SMTP, admin) restent dans leurs modules dédiés.
 */
export const port = Number(process.env.PORT || 3000);

// Hôte d’écoute. Par défaut (undefined), Node écoute sur toutes les
// adresses (IPv6 « :: », donc aussi IPv4). Certains hébergeurs imposent
// l’adresse à écouter : alwaysdata fournit par exemple l’IP du site
// (IPv6) dans la variable IP — HOST est accepté en alias, prioritaire.
export function resolveHost(env = process.env) {
  return env.HOST || env.IP || undefined;
}

export const host = resolveHost();

// Base des liens envoyés par e-mail (reset) ; sans slash final pour
// pouvoir concaténer « /reset-password?... » sans doublon.
export const appBaseUrl = (process.env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

// Cookie de session Secure : forcé dès que l’application est servie
// en HTTPS (APP_BASE_URL en https://), la variable COOKIE_SECURE
// restant une sécurité supplémentaire explicite. En local (http),
// le cookie reste non Secure pour que le développement fonctionne.
export const cookieSecure = process.env.COOKIE_SECURE === 'true' || appBaseUrl.startsWith('https://');

export const sessionDays = Number(process.env.SESSION_DAYS || 30);

// Durée de vie d’un lien de réinitialisation par e-mail : 1 heure,
// comme indiqué dans l’e-mail (gabarit Material 3 validé).
export const resetTokenMinutes = 60;
