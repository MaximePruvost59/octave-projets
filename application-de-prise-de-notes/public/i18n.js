/**
 * Internationalisation côté front (français / anglais).
 * Même structure que src/i18n.js côté serveur : une clé par chaîne
 * visible, traduite dans les deux langues. Le français est la
 * langue par défaut ; le choix est stocké en localStorage
 * (« notave-language ») pour l’écran de connexion, et en base
 * (users.language) une fois connecté.
 *
 * Les écrans utilisent des attributs data-i18n (texte),
 * data-i18n-placeholder (placeholder) et data-i18n-title (title) ;
 * les chaînes dynamiques (cartes de notes, toasts, confirmations)
 * passent par t().
 */
export const SUPPORTED_LANGUAGES = ['fr', 'en'];
export const DEFAULT_LANGUAGE = 'fr';
export const STORAGE_KEY = 'notave-language';

export function normalizeLanguage(value) {
  const lang = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return SUPPORTED_LANGUAGES.includes(lang) ? lang : null;
}

export function storedLanguage() {
  try {
    return normalizeLanguage(localStorage.getItem(STORAGE_KEY)) || DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

/** Vrai si l’utilisateur a explicitement choisi une langue (elle est stockée). */
export function hasStoredLanguage() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export function storeLanguage(lang) {
  try { localStorage.setItem(STORAGE_KEY, normalizeLanguage(lang) || DEFAULT_LANGUAGE); } catch { /* stockage indisponible */ }
}

/** Locale Intl correspondante (dates). */
export function localeFor(language) {
  return normalizeLanguage(language) === 'en' ? 'en-GB' : 'fr-FR';
}

export const STRINGS = {
  fr: {
    'app.title': 'Notave — Vos notes, sous le fedora',
    'app.description': 'Notave, l’application de notes en verre dépoli : notes personnelles, partages, étiquettes et corbeille.',
    'app.myNotes': 'Mes notes',
    'app.tagline': 'Vos notes, sous le fedora.',
    'app.admin': 'Admin',
    'app.account': 'Mon compte',
    'app.logout': 'Déconnexion',
    'app.language': 'Langue',
    'auth.loginTitle': 'Connexion',
    'auth.registerTitle': 'Inscription',
    'auth.forgotTitle': 'Mot de passe oublié',
    'auth.resetTitle': 'Mot de passe oublié',
    'auth.resetTokenTitle': 'Nouveau mot de passe',
    'auth.loginIntro': 'Retrouvez vos notes et celles partagées avec vous.',
    'auth.registerIntro': 'Un nom d’utilisateur suffit ; l’e-mail est optionnel et sert à réinitialiser le mot de passe.',
    'auth.forgotIntro': 'Entrez votre nom d’utilisateur ou votre adresse e-mail : si un compte correspond, un lien de réinitialisation sera envoyé.',
    'auth.resetIntro': 'Entrez votre nom d’utilisateur, votre code de récupération et un nouveau mot de passe.',
    'auth.resetTokenIntro': 'Choisissez un nouveau mot de passe pour votre compte.',
    'auth.username': 'Nom d’utilisateur',
    'auth.usernameOrEmail': 'Nom d’utilisateur ou e-mail',
    'auth.emailOptional': 'Adresse e-mail (optionnel)',
    'auth.emailPlaceholder': 'vous@exemple.fr',
    'auth.password': 'Mot de passe',
    'auth.newPassword': 'Nouveau mot de passe',
    'auth.recoveryCode': 'Code de récupération',
    'auth.recoveryPlaceholder': 'XXXXX-XXXXX-XXXXX-XXXXX',
    'auth.submitLogin': 'Se connecter',
    'auth.submitRegister': 'Créer mon compte',
    'auth.submitForgot': 'Recevoir le lien par e-mail',
    'auth.submitReset': 'Réinitialiser le mot de passe',
    'auth.submitResetToken': 'Choisir ce mot de passe',
    'auth.toRegister': 'Pas encore de compte ? S’inscrire',
    'auth.toLogin': 'Déjà un compte ? Se connecter',
    'auth.forgot': 'Mot de passe oublié ?',
    'auth.backToLogin': 'Retour à la connexion',
    'auth.useRecovery': 'Utiliser mon code de récupération',
    'auth.resetDone': 'Mot de passe réinitialisé. Connectez-vous avec le nouveau.',
    'auth.resetDoneRecovery': 'Mot de passe réinitialisé. Voici votre nouveau code de récupération, notez-le : ',
    'recovery.title': 'Votre code de récupération',
    'recovery.intro': 'Notez ce code en lieu sûr : il ne sera <strong>plus jamais affiché</strong>. Il permet de réinitialiser votre mot de passe en cas d’oubli.',
    'recovery.copy': 'Copier le code',
    'recovery.done': 'Je l’ai noté, continuer',
    'notes.searchPlaceholder': 'Rechercher dans les notes…',
    'notes.trash': 'Corbeille',
    'notes.hideTrash': 'Masquer la corbeille',
    'notes.new': '＋ Nouvelle note',
    'notes.mine': 'Mes notes',
    'notes.sharedWithMe': 'Partagées avec moi',
    'notes.mineEmpty': 'Aucune note pour le moment.',
    'notes.sharedEmpty': 'Aucune note partagée avec vous.',
    'notes.allTags': 'Toutes les étiquettes',
    'notes.filterByTag': 'Filtrer par étiquette',
    'notes.untitled': 'Sans titre',
    'notes.sharedBy': 'Partagée par {username}',
    'notes.sharedWith': 'Partagée avec {users}',
    'notes.private': 'Privée',
    'trash.title': 'Corbeille',
    'trash.intro': 'Les notes supprimées sont conservées 30 jours, puis effacées définitivement.',
    'trash.empty': 'La corbeille est vide.',
    'trash.deletedOn': 'Supprimée le {deleted} · effacement définitif le {purge}',
    'trash.restore': 'Restaurer',
    'trash.deleteForever': 'Supprimer définitivement',
    'trash.confirmDelete': 'Supprimer définitivement cette note ? Cette action est irréversible.',
    'editor.new': 'Nouvelle note',
    'editor.edit': 'Modifier la note',
    'editor.titlePlaceholder': 'Titre',
    'editor.bodyPlaceholder': 'Écrivez votre note… (Markdown léger accepté : **gras**, # titre, - [ ] tâche)',
    'editor.previewShow': 'Aperçu Markdown',
    'editor.previewHide': 'Masquer l’aperçu',
    'editor.previewLabel': 'Aperçu Markdown',
    'editor.previewEmpty': 'Rien à prévisualiser.',
    'editor.history': 'Historique des versions',
    'editor.historyBy': '{date} · par {username} · {title}',
    'editor.restore': 'Restaurer',
    'editor.restored': 'Version restaurée',
    'editor.tags': 'Étiquettes',
    'editor.noTags': 'Aucune étiquette.',
    'editor.newTagPlaceholder': 'Nouvelle étiquette',
    'editor.addTag': 'Ajouter',
    'editor.tagTooLong': 'Étiquette trop longue (30 caractères maximum).',
    'editor.tagsMax': '10 étiquettes maximum par note.',
    'editor.removeTag': 'Retirer l’étiquette {tag}',
    'editor.share': 'Partage',
    'editor.noRecipients': 'Aucun destinataire.',
    'editor.searchUserPlaceholder': 'Rechercher un utilisateur à ajouter…',
    'editor.shareMinChars': 'Tapez au moins 2 caractères.',
    'editor.shareNoUser': 'Aucun utilisateur trouvé.',
    'editor.shareWith': 'Partager avec {username}',
    'editor.save': 'Enregistrer',
    'editor.pin': 'Épingler',
    'editor.unpin': 'Désépingler',
    'editor.trash': 'Mettre à la corbeille',
    'editor.leaveShare': 'Quitter le partage',
    'editor.confirmTrash': 'Mettre cette note à la corbeille ? Elle pourra être restaurée pendant 30 jours.',
    'editor.confirmLeave': 'Quitter le partage de cette note ?',
    'editor.unsaved': 'Modifications non enregistrées',
    'editor.saving': 'Enregistrement…',
    'editor.saved': 'Enregistré',
    'editor.saveFailed': 'Échec d’enregistrement — texte conservé',
    'editor.noteEmpty': 'La note est vide.',
    'editor.close': 'Fermer',
    'account.title': 'Mon compte',
    'account.language': 'Langue',
    'account.changePassword': 'Changer le mot de passe',
    'account.currentPassword': 'Mot de passe actuel',
    'account.newPassword': 'Nouveau mot de passe',
    'account.changePasswordSubmit': 'Changer le mot de passe',
    'account.passwordChanged': 'Mot de passe changé. Les autres sessions ont été fermées.',
    'account.email': 'Adresse e-mail',
    'account.emailIntro': 'Optionnelle : elle permet de réinitialiser votre mot de passe par e-mail. Laissez vide pour la retirer.',
    'account.emailLabel': 'Adresse e-mail',
    'account.emailPassword': 'Mot de passe',
    'account.emailSubmit': 'Enregistrer l’e-mail',
    'account.emailSaved': 'Adresse e-mail enregistrée.',
    'account.emailRemoved': 'Adresse e-mail retirée. Le code de récupération reste votre moyen de réinitialisation.',
    'account.recovery': 'Code de récupération',
    'account.recoveryIntro': 'Génère un nouveau code et invalide l’ancien. Il sera affiché une seule fois.',
    'account.recoveryPassword': 'Mot de passe',
    'account.recoverySubmit': 'Régénérer le code',
    'account.recoveryGenerated': 'Nouveau code généré : notez-le, il ne sera plus affiché.',
    'account.export': 'Exporter mes notes',
    'account.exportIntro': 'Télécharge toutes les notes auxquelles vous avez accès, hors corbeille, partages inclus.',
    'account.exportMd': 'Exporter (.md)',
    'account.exportJson': 'Exporter (.json)',
    'account.close': 'Fermer',
    'admin.title': 'Administration — Notave',
    'admin.description': 'Administration de Notave : utilisateurs, rôles et comptes.',
    'admin.heading': 'Administration',
    'admin.myNotes': 'Mes notes',
    'admin.loginTitle': 'Connexion admin',
    'admin.loginIntro': 'Connectez-vous avec le compte administrateur.',
    'admin.username': 'Nom d’utilisateur',
    'admin.password': 'Mot de passe',
    'admin.loginSubmit': 'Se connecter',
    'admin.forbiddenTitle': 'Accès refusé',
    'admin.forbiddenIntro': 'Ce compte n’a pas le rôle administrateur.',
    'admin.backToNotes': 'Retour à mes notes',
    'admin.filterPlaceholder': 'Filtrer les utilisateurs…',
    'admin.refresh': 'Actualiser',
    'admin.colUser': 'Utilisateur',
    'admin.colRole': 'Rôle',
    'admin.colStatus': 'État',
    'admin.colNotes': 'Notes',
    'admin.colSharesReceived': 'Partages reçus',
    'admin.colSharesGiven': 'Partages donnés',
    'admin.colCreated': 'Créé le',
    'admin.colActions': 'Actions',
    'admin.roleAdmin': 'Admin',
    'admin.roleUser': 'Utilisateur',
    'admin.disabled': 'Désactivé',
    'admin.active': 'Actif',
    'admin.you': ' (vous)',
    'admin.enable': 'Réactiver',
    'admin.disable': 'Désactiver',
    'admin.newRecovery': 'Nouveau code de récupération',
    'admin.tempPassword': 'Mot de passe temporaire',
    'admin.delete': 'Supprimer',
    'admin.confirmDisable': 'Désactiver le compte {username} ? Ses sessions seront fermées.',
    'admin.confirmTempPassword': 'Réinitialiser le mot de passe de {username} ?',
    'admin.confirmDelete': 'Supprimer définitivement le compte {username} et ses notes ?',
    'admin.secretTitle': 'Secret généré',
    'admin.secretTitleRecovery': 'Code de récupération de {username}',
    'admin.secretTitleTemp': 'Mot de passe temporaire de {username}',
    'admin.secretIntro': 'Transmettez-le à l’utilisateur en lieu sûr : il ne sera plus affiché.',
    'admin.secretCopy': 'Copier',
    'admin.secretClose': 'Fermer',
    'common.error': 'Une erreur est survenue.',
    'common.remove': 'Retirer {username}',
  },
  en: {
    'app.title': 'Notave — Your notes, under the fedora',
    'app.description': 'Notave, the frosted-glass notes app: personal notes, sharing, tags and trash.',
    'app.myNotes': 'My notes',
    'app.tagline': 'Your notes, under the fedora.',
    'app.admin': 'Admin',
    'app.account': 'My account',
    'app.logout': 'Sign out',
    'app.language': 'Language',
    'auth.loginTitle': 'Sign in',
    'auth.registerTitle': 'Sign up',
    'auth.forgotTitle': 'Forgot password',
    'auth.resetTitle': 'Forgot password',
    'auth.resetTokenTitle': 'New password',
    'auth.loginIntro': 'Find your notes and the ones shared with you.',
    'auth.registerIntro': 'A username is enough; email is optional and is used to reset your password.',
    'auth.forgotIntro': 'Enter your username or email address: if an account matches, a reset link will be sent.',
    'auth.resetIntro': 'Enter your username, your recovery code and a new password.',
    'auth.resetTokenIntro': 'Choose a new password for your account.',
    'auth.username': 'Username',
    'auth.usernameOrEmail': 'Username or email',
    'auth.emailOptional': 'Email address (optional)',
    'auth.emailPlaceholder': 'you@example.com',
    'auth.password': 'Password',
    'auth.newPassword': 'New password',
    'auth.recoveryCode': 'Recovery code',
    'auth.recoveryPlaceholder': 'XXXXX-XXXXX-XXXXX-XXXXX',
    'auth.submitLogin': 'Sign in',
    'auth.submitRegister': 'Create my account',
    'auth.submitForgot': 'Send me the link by email',
    'auth.submitReset': 'Reset password',
    'auth.submitResetToken': 'Choose this password',
    'auth.toRegister': 'No account yet? Sign up',
    'auth.toLogin': 'Already have an account? Sign in',
    'auth.forgot': 'Forgot password?',
    'auth.backToLogin': 'Back to sign-in',
    'auth.useRecovery': 'Use my recovery code',
    'auth.resetDone': 'Password reset. Sign in with the new one.',
    'auth.resetDoneRecovery': 'Password reset. Here is your new recovery code, write it down: ',
    'recovery.title': 'Your recovery code',
    'recovery.intro': 'Write this code down somewhere safe: it will <strong>never be shown again</strong>. It lets you reset your password if you forget it.',
    'recovery.copy': 'Copy the code',
    'recovery.done': 'I’ve written it down, continue',
    'notes.searchPlaceholder': 'Search your notes…',
    'notes.trash': 'Trash',
    'notes.hideTrash': 'Hide trash',
    'notes.new': '＋ New note',
    'notes.mine': 'My notes',
    'notes.sharedWithMe': 'Shared with me',
    'notes.mineEmpty': 'No notes yet.',
    'notes.sharedEmpty': 'No notes shared with you.',
    'notes.allTags': 'All tags',
    'notes.filterByTag': 'Filter by tag',
    'notes.untitled': 'Untitled',
    'notes.sharedBy': 'Shared by {username}',
    'notes.sharedWith': 'Shared with {users}',
    'notes.private': 'Private',
    'trash.title': 'Trash',
    'trash.intro': 'Deleted notes are kept for 30 days, then permanently erased.',
    'trash.empty': 'The trash is empty.',
    'trash.deletedOn': 'Deleted on {deleted} · permanently erased on {purge}',
    'trash.restore': 'Restore',
    'trash.deleteForever': 'Delete permanently',
    'trash.confirmDelete': 'Permanently delete this note? This cannot be undone.',
    'editor.new': 'New note',
    'editor.edit': 'Edit note',
    'editor.titlePlaceholder': 'Title',
    'editor.bodyPlaceholder': 'Write your note… (light Markdown accepted: **bold**, # heading, - [ ] task)',
    'editor.previewShow': 'Markdown preview',
    'editor.previewHide': 'Hide preview',
    'editor.previewLabel': 'Markdown preview',
    'editor.previewEmpty': 'Nothing to preview.',
    'editor.history': 'Version history',
    'editor.historyBy': '{date} · by {username} · {title}',
    'editor.restore': 'Restore',
    'editor.restored': 'Version restored',
    'editor.tags': 'Tags',
    'editor.noTags': 'No tags.',
    'editor.newTagPlaceholder': 'New tag',
    'editor.addTag': 'Add',
    'editor.tagTooLong': 'Tag too long (30 characters maximum).',
    'editor.tagsMax': 'Maximum 10 tags per note.',
    'editor.removeTag': 'Remove tag {tag}',
    'editor.share': 'Sharing',
    'editor.noRecipients': 'No recipients.',
    'editor.searchUserPlaceholder': 'Search for a user to add…',
    'editor.shareMinChars': 'Type at least 2 characters.',
    'editor.shareNoUser': 'No user found.',
    'editor.shareWith': 'Share with {username}',
    'editor.save': 'Save',
    'editor.pin': 'Pin',
    'editor.unpin': 'Unpin',
    'editor.trash': 'Move to trash',
    'editor.leaveShare': 'Leave share',
    'editor.confirmTrash': 'Move this note to the trash? You can restore it for 30 days.',
    'editor.confirmLeave': 'Leave this shared note?',
    'editor.unsaved': 'Unsaved changes',
    'editor.saving': 'Saving…',
    'editor.saved': 'Saved',
    'editor.saveFailed': 'Save failed — text kept',
    'editor.noteEmpty': 'The note is empty.',
    'editor.close': 'Close',
    'account.title': 'My account',
    'account.language': 'Language',
    'account.changePassword': 'Change password',
    'account.currentPassword': 'Current password',
    'account.newPassword': 'New password',
    'account.changePasswordSubmit': 'Change password',
    'account.passwordChanged': 'Password changed. Your other sessions have been signed out.',
    'account.email': 'Email address',
    'account.emailIntro': 'Optional: it lets you reset your password by email. Leave empty to remove it.',
    'account.emailLabel': 'Email address',
    'account.emailPassword': 'Password',
    'account.emailSubmit': 'Save email',
    'account.emailSaved': 'Email address saved.',
    'account.emailRemoved': 'Email address removed. Your recovery code is still your way to reset your password.',
    'account.recovery': 'Recovery code',
    'account.recoveryIntro': 'Generates a new code and invalidates the old one. It will be shown only once.',
    'account.recoveryPassword': 'Password',
    'account.recoverySubmit': 'Regenerate code',
    'account.recoveryGenerated': 'New code generated: write it down, it won’t be shown again.',
    'account.export': 'Export my notes',
    'account.exportIntro': 'Downloads all the notes you can access, excluding trash, shares included.',
    'account.exportMd': 'Export (.md)',
    'account.exportJson': 'Export (.json)',
    'account.close': 'Close',
    'admin.title': 'Administration — Notave',
    'admin.description': 'Notave administration: users, roles and accounts.',
    'admin.heading': 'Administration',
    'admin.myNotes': 'My notes',
    'admin.loginTitle': 'Admin sign-in',
    'admin.loginIntro': 'Sign in with the administrator account.',
    'admin.username': 'Username',
    'admin.password': 'Password',
    'admin.loginSubmit': 'Sign in',
    'admin.forbiddenTitle': 'Access denied',
    'admin.forbiddenIntro': 'This account does not have the administrator role.',
    'admin.backToNotes': 'Back to my notes',
    'admin.filterPlaceholder': 'Filter users…',
    'admin.refresh': 'Refresh',
    'admin.colUser': 'User',
    'admin.colRole': 'Role',
    'admin.colStatus': 'Status',
    'admin.colNotes': 'Notes',
    'admin.colSharesReceived': 'Shares received',
    'admin.colSharesGiven': 'Shares given',
    'admin.colCreated': 'Created',
    'admin.colActions': 'Actions',
    'admin.roleAdmin': 'Admin',
    'admin.roleUser': 'User',
    'admin.disabled': 'Disabled',
    'admin.active': 'Active',
    'admin.you': ' (you)',
    'admin.enable': 'Re-enable',
    'admin.disable': 'Disable',
    'admin.newRecovery': 'New recovery code',
    'admin.tempPassword': 'Temporary password',
    'admin.delete': 'Delete',
    'admin.confirmDisable': 'Disable the account {username}? Its sessions will be closed.',
    'admin.confirmTempPassword': 'Reset the password of {username}?',
    'admin.confirmDelete': 'Permanently delete the account {username} and its notes?',
    'admin.secretTitle': 'Generated secret',
    'admin.secretTitleRecovery': 'Recovery code for {username}',
    'admin.secretTitleTemp': 'Temporary password for {username}',
    'admin.secretIntro': 'Share it with the user somewhere safe: it won’t be shown again.',
    'admin.secretCopy': 'Copy',
    'admin.secretClose': 'Close',
    'common.error': 'Something went wrong.',
    'common.remove': 'Remove {username}',
  },
};

let current = DEFAULT_LANGUAGE;

/** Langue courante du front. */
export function getLanguage() { return current; }

export function setLanguage(lang) {
  current = normalizeLanguage(lang) || DEFAULT_LANGUAGE;
  return current;
}

/** Traduction d’une clé, avec interpolation {nom}. */
export function t(key, vars = {}) {
  let text = STRINGS[current][key] ?? STRINGS[DEFAULT_LANGUAGE][key] ?? key;
  for (const [name, value] of Object.entries(vars)) {
    text = text.replaceAll(`{${name}}`, String(value));
  }
  return text;
}

/**
 * Applique la langue courante aux éléments statiques de la page :
 * data-i18n (texte), data-i18n-placeholder, data-i18n-title,
 * data-i18n-html (HTML de confiance, issu du dictionnaire).
 * Met aussi à jour <html lang> et le titre du document.
 */
export function applyStaticI18n(root = document) {
  document.documentElement.lang = current;
  for (const el of root.querySelectorAll('[data-i18n-content]')) {
    el.setAttribute('content', t(el.dataset.i18nContent));
  }
  for (const el of root.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of root.querySelectorAll('[data-i18n-html]')) {
    el.innerHTML = t(el.dataset.i18nHtml);
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    el.setAttribute('title', t(el.dataset.i18nTitle));
  }
  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  }
  const titleEl = document.querySelector('title[data-i18n]');
  if (titleEl) document.title = t(titleEl.dataset.i18n);
}
