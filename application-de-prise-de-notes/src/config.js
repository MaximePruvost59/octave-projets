/**
 * Configuration lue depuis l’environnement, en un seul endroit.
 * Aucune valeur secrète ici : seuls des réglages (port, durées, URL publique).
 * Les identifiants (base, SMTP, admin) restent dans leurs modules dédiés.
 */
export const port = Number(process.env.PORT || 3000);

// À passer à « true » derrière HTTPS : le cookie de session devient Secure.
export const cookieSecure = process.env.COOKIE_SECURE === 'true';

export const sessionDays = Number(process.env.SESSION_DAYS || 30);

// Base des liens envoyés par e-mail (reset) ; sans slash final pour
// pouvoir concaténer « /reset-password?... » sans doublon.
export const appBaseUrl = (process.env.APP_BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

// Durée de vie d’un lien de réinitialisation par e-mail.
export const resetTokenMinutes = 30;
