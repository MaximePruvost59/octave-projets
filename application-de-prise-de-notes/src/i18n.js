/**
 * Internationalisation côté serveur (français / anglais).
 *
 * Une seule source de vérité pour les messages renvoyés au front :
 * chaque message est une clé, traduite ici. Le français reste la
 * langue par défaut ; l’anglais est choisi par le compte (colonne
 * users.language) ou, pour les visiteurs non connectés, par
 * l’en-tête Accept-Language.
 *
 * Les messages d’erreur de validation (auth.js, notes.js) acceptent
 * une langue en paramètre optionnel (défaut 'fr') pour ne pas
 * casser les appels existants.
 */
export const SUPPORTED_LANGUAGES = ['fr', 'en'];
export const DEFAULT_LANGUAGE = 'fr';

export function normalizeLanguage(value) {
  const lang = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SUPPORTED_LANGUAGES.includes(lang) ? lang : null;
}

/** Langue d’un compte, avec repli sur le français. */
export function userLanguage(user) {
  return normalizeLanguage(user?.language) || DEFAULT_LANGUAGE;
}

/** Locale Intl correspondante (dates). */
export function localeFor(language) {
  return normalizeLanguage(language) === 'en' ? 'en-GB' : 'fr-FR';
}

/**
 * Langue d’un visiteur non connecté, d’après Accept-Language :
 * anglais si la première langue préférée commence par « en »,
 * français sinon.
 */
export function acceptLanguage(req) {
  const header = typeof req?.headers?.['accept-language'] === 'string'
    ? req.headers['accept-language'] : '';
  const first = header.split(',')[0]?.trim().toLowerCase() || '';
  return first.startsWith('en') ? 'en' : 'fr';
}

const STRINGS = {
  fr: {
    'error.usernameRequired': 'Nom d’utilisateur requis.',
    'error.usernameFormat': 'Nom d’utilisateur : 3 à 40 caractères (lettres, chiffres, _ . -).',
    'error.emailInvalid': 'Adresse e-mail invalide.',
    'error.passwordMin': 'Mot de passe : 8 caractères minimum.',
    'error.emailTaken': 'Cette adresse e-mail est déjà utilisée.',
    'error.usernameTaken': 'Ce nom d’utilisateur est déjà pris.',
    'error.accountTaken': 'Ce nom d’utilisateur ou cette adresse e-mail est déjà utilisé(e).',
    'error.invalidCredentials': 'Identifiants incorrects.',
    'error.accountDisabled': 'Ce compte est désactivé. Contactez un administrateur.',
    'error.recoveryInvalid': 'Nom d’utilisateur ou code de récupération incorrect.',
    'error.routeNotFound': 'Route introuvable.',
    'error.pageNotFound': 'Page introuvable.',
    'error.internal': 'Erreur interne du serveur.',
    'error.tooManyAttempts': 'Trop de tentatives. Réessayez dans quelques minutes.',
    'error.csrfInvalid': 'Jeton de sécurité invalide ou expiré. Rechargez la page et réessayez.',
    'error.requestTooLarge': 'Requête trop volumineuse.',
    'error.jsonInvalid': 'JSON invalide.',
    'error.loginRequired': 'Connexion requise.',
    'error.adminOnly': 'Accès réservé aux administrateurs.',
    'error.resetTokenInvalid': 'Lien de réinitialisation invalide ou expiré. Demandez-en un nouveau ou utilisez votre code de récupération.',
    'error.currentPasswordWrong': 'Mot de passe actuel incorrect.',
    'error.passwordWrong': 'Mot de passe incorrect.',
    'error.titleInvalid': 'Titre invalide (200 caractères maximum).',
    'error.bodyInvalid': 'Contenu invalide (50 000 caractères maximum).',
    'error.pinInvalid': 'Épinglage invalide.',
    'error.tagInvalid': 'Étiquette invalide (30 caractères maximum, lettres, chiffres, espaces, tirets et underscores).',
    'error.tagsInvalid': 'Étiquettes invalides.',
    'error.tagsTooMany': '{max} étiquettes maximum par note.',
    'error.noteEmpty': 'La note est vide.',
    'error.noteNotFound': 'Note introuvable.',
    'error.versionNotFound': 'Version introuvable.',
    'error.trashNoteNotFound': 'Note introuvable dans la corbeille.',
    'error.onlyOwnerPin': 'Seul le propriétaire peut épingler cette note.',
    'error.onlyOwnerDelete': 'Seul le propriétaire peut supprimer cette note.',
    'error.onlyOwnerHistory': 'Seul le propriétaire peut consulter l’historique de cette note.',
    'error.onlyOwnerShare': 'Seul le propriétaire peut partager cette note.',
    'error.onlyOwnerUnshare': 'Seul le propriétaire peut retirer un destinataire.',
    'error.alreadyOwner': 'Vous êtes déjà propriétaire de cette note.',
    'error.userNotFound': 'Utilisateur introuvable.',
    'error.ownerCannotLeave': 'Le propriétaire ne peut pas quitter son propre partage.',
    'error.exportFormatInvalid': 'Format d’export invalide (md ou json).',
    'error.disabledBooleanRequired': 'Champ « disabled » booléen requis.',
    'error.cannotDisableSelf': 'Vous ne pouvez pas désactiver votre propre compte admin.',
    'error.cannotDeleteSelf': 'Vous ne pouvez pas supprimer votre propre compte admin.',
    'error.cannotDeleteLastAdmin': 'Vous êtes le dernier administrateur : vous ne pouvez pas supprimer votre compte.',
    'error.cannotResetSelf': 'Vous ne pouvez pas réinitialiser votre propre mot de passe depuis l’administration : utilisez « Changer le mot de passe » dans vos paramètres.',
    'error.userDisabled': 'Ce compte est désactivé.',
    'error.adminUpdateEmpty': 'Indiquez au moins un champ à modifier (« disabled » ou « role »).',
    'error.passwordExpired': 'Ce mot de passe temporaire a expiré. Demandez un nouveau mot de passe temporaire à un administrateur.',
    'error.languageInvalid': 'Langue invalide (fr ou en).',
    'error.colorInvalid': 'Couleur invalide.',
    'error.roleInvalid': 'Rôle invalide (user ou admin).',
    'error.cannotDemoteSelf': 'Vous ne pouvez pas retirer votre propre rôle administrateur.',
    'error.noEmailForReset': 'Cet utilisateur n’a pas d’adresse e-mail.',
    'error.smtpNotConfigured': 'L’envoi d’e-mails n’est pas configuré.',
    'error.sessionCurrent': 'Impossible de fermer la session courante depuis cette liste : déconnectez-vous pour la fermer.',
    'error.sessionNotFound': 'Session introuvable.',
    'error.imageNotFound': 'Image introuvable.',
    'error.imageTypeInvalid': 'Format d’image non accepté : JPEG, PNG, WebP ou GIF uniquement.',
    'error.imageTooLarge': 'Image trop volumineuse : 10 Mo maximum.',
    'error.imageEmpty': 'Le fichier image est vide.',
    'error.imagesTooMany': '{max} images maximum par note.',
    'error.imageAltInvalid': 'Texte alternatif invalide (500 caractères maximum).',
    'error.twofaNotConfigured': 'La double authentification n’est pas configurée sur ce serveur.',
    'error.twofaAlreadyEnabled': 'La double authentification est déjà activée.',
    'error.twofaNotEnabled': 'La double authentification n’est pas activée sur ce compte.',
    'error.twofaCodeInvalid': 'Code incorrect ou expiré.',
    'error.twofaPendingInvalid': 'Session de connexion expirée. Reconnectez-vous.',
    'session.device': '{browser} sur {os}',
    'session.browserUnknown': 'Navigateur inconnu',
    'session.osUnknown': 'Appareil inconnu',
    'forgot.neutral': 'Si un compte correspond et possède une adresse e-mail, un lien de réinitialisation vient d’être envoyé.',
    'export.title': 'Mes notes — export du {date}',
    'export.untitled': 'Sans titre',
    'export.sharedBy': 'Partagée par {username}',
    'export.tags': 'Étiquettes : {tags}',
    'export.updated': 'Modifiée le {date}',
  },
  en: {
    'error.usernameRequired': 'Username is required.',
    'error.usernameFormat': 'Username: 3 to 40 characters (letters, numbers, _ . -).',
    'error.emailInvalid': 'Invalid email address.',
    'error.passwordMin': 'Password: at least 8 characters.',
    'error.emailTaken': 'This email address is already in use.',
    'error.usernameTaken': 'This username is already taken.',
    'error.accountTaken': 'This username or email address is already in use.',
    'error.invalidCredentials': 'Incorrect username or password.',
    'error.accountDisabled': 'This account is disabled. Please contact an administrator.',
    'error.recoveryInvalid': 'Incorrect username or recovery code.',
    'error.routeNotFound': 'Route not found.',
    'error.pageNotFound': 'Page not found.',
    'error.internal': 'Internal server error.',
    'error.tooManyAttempts': 'Too many attempts. Please try again in a few minutes.',
    'error.csrfInvalid': 'Invalid or expired security token. Reload the page and try again.',
    'error.requestTooLarge': 'Request too large.',
    'error.jsonInvalid': 'Invalid JSON.',
    'error.loginRequired': 'Sign-in required.',
    'error.adminOnly': 'Access restricted to administrators.',
    'error.resetTokenInvalid': 'Reset link is invalid or expired. Request a new one or use your recovery code.',
    'error.currentPasswordWrong': 'Current password is incorrect.',
    'error.passwordWrong': 'Incorrect password.',
    'error.titleInvalid': 'Invalid title (200 characters maximum).',
    'error.bodyInvalid': 'Invalid content (50,000 characters maximum).',
    'error.pinInvalid': 'Invalid pin value.',
    'error.tagInvalid': 'Invalid tag (30 characters maximum, letters, numbers, spaces, hyphens and underscores).',
    'error.tagsInvalid': 'Invalid tags.',
    'error.tagsTooMany': 'Maximum {max} tags per note.',
    'error.noteEmpty': 'The note is empty.',
    'error.noteNotFound': 'Note not found.',
    'error.versionNotFound': 'Version not found.',
    'error.trashNoteNotFound': 'Note not found in the trash.',
    'error.onlyOwnerPin': 'Only the owner can pin this note.',
    'error.onlyOwnerDelete': 'Only the owner can delete this note.',
    'error.onlyOwnerHistory': 'Only the owner can view this note’s history.',
    'error.onlyOwnerShare': 'Only the owner can share this note.',
    'error.onlyOwnerUnshare': 'Only the owner can remove a recipient.',
    'error.alreadyOwner': 'You already own this note.',
    'error.userNotFound': 'User not found.',
    'error.ownerCannotLeave': 'The owner cannot leave their own share.',
    'error.exportFormatInvalid': 'Invalid export format (md or json).',
    'error.disabledBooleanRequired': 'A boolean “disabled” field is required.',
    'error.cannotDisableSelf': 'You cannot disable your own admin account.',
    'error.cannotDeleteSelf': 'You cannot delete your own admin account.',
    'error.cannotDeleteLastAdmin': 'You are the last administrator: you cannot delete your account.',
    'error.cannotResetSelf': 'You cannot reset your own password from the admin panel: use “Change password” in your settings.',
    'error.userDisabled': 'This account is disabled.',
    'error.adminUpdateEmpty': 'Provide at least one field to update (“disabled” or “role”).',
    'error.passwordExpired': 'This temporary password has expired. Ask an administrator for a new temporary password.',
    'error.languageInvalid': 'Invalid language (fr or en).',
    'error.colorInvalid': 'Invalid color.',
    'error.roleInvalid': 'Invalid role (user or admin).',
    'error.cannotDemoteSelf': 'You cannot remove your own administrator role.',
    'error.noEmailForReset': 'This user has no email address.',
    'error.smtpNotConfigured': 'Email sending is not configured.',
    'error.sessionCurrent': 'You cannot close the current session from this list: sign out to close it.',
    'error.sessionNotFound': 'Session not found.',
    'error.imageNotFound': 'Image not found.',
    'error.imageTypeInvalid': 'Unsupported image format: JPEG, PNG, WebP or GIF only.',
    'error.imageTooLarge': 'Image too large: 10 MB maximum.',
    'error.imageEmpty': 'The image file is empty.',
    'error.imagesTooMany': 'Maximum {max} images per note.',
    'error.imageAltInvalid': 'Invalid alternative text (500 characters maximum).',
    'error.twofaNotConfigured': 'Two-factor authentication is not configured on this server.',
    'error.twofaAlreadyEnabled': 'Two-factor authentication is already enabled.',
    'error.twofaNotEnabled': 'Two-factor authentication is not enabled on this account.',
    'error.twofaCodeInvalid': 'Incorrect or expired code.',
    'error.twofaPendingInvalid': 'Sign-in session expired. Please sign in again.',
    'session.device': '{browser} on {os}',
    'session.browserUnknown': 'Unknown browser',
    'session.osUnknown': 'Unknown device',
    'forgot.neutral': 'If an account matches and has an email address, a reset link has just been sent.',
    'export.title': 'My notes — exported on {date}',
    'export.untitled': 'Untitled',
    'export.sharedBy': 'Shared by {username}',
    'export.tags': 'Tags: {tags}',
    'export.updated': 'Updated on {date}',
  },
};

/** Traduction d’une clé, avec interpolation {nom}. */
export function serverT(language, key, vars = {}) {
  const lang = normalizeLanguage(language) || DEFAULT_LANGUAGE;
  let text = STRINGS[lang][key] ?? STRINGS[DEFAULT_LANGUAGE][key] ?? key;
  for (const [name, value] of Object.entries(vars)) {
    text = text.replaceAll(`{${name}}`, String(value));
  }
  return text;
}
