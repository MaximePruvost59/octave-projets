import { appendFile } from 'node:fs/promises';
import nodemailer from 'nodemailer';

/**
 * Envoi d’e-mails via SMTP, configuré uniquement par variables
 * d’environnement (SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER,
 * SMTP_PASS, MAIL_FROM). Sans SMTP_HOST, aucun envoi n’est tenté :
 * l’application continue de fonctionner et le code de récupération
 * reste le moyen de réinitialiser un mot de passe oublié.
 *
 * MAIL_CAPTURE_FILE (développement/tests uniquement) : au lieu d’envoyer,
 * chaque e-mail est ajouté en JSON (une ligne par message) dans ce fichier.
 * Ne jamais l’activer en production : les liens de reset y figurent en clair.
 *
 * Gabarits : look du prototype Material 3 — en-tête bordeaux #3d0a13
 * constante quelle que soit la couleur du compte, bouton d’action
 * #904a57, lien complet copiable, aucune image distante ni pixel
 * de suivi. Textes traduits FR/EN selon la langue du compte.
 */

export function smtpConfigured(env = process.env) {
  if (env.MAIL_CAPTURE_FILE) return true;
  return Boolean(env.SMTP_HOST && (env.MAIL_FROM || env.SMTP_USER));
}

// Garde-fou : MAIL_CAPTURE_FILE écrit les liens de reset en clair
// dans un fichier ; il est interdit en production (APP_BASE_URL en
// https://, ou NODE_ENV=production). En développement et en tests
// (http://localhost), la capture reste autorisée.
export function mailCaptureAllowed(env = process.env) {
  if (!env.MAIL_CAPTURE_FILE) return true;
  if (env.NODE_ENV === 'production') return false;
  return !String(env.APP_BASE_URL || '').startsWith('https://');
}

const RESET_EMAIL_STRINGS = {
  fr: {
    subject: 'Réinitialisez votre mot de passe Notave',
    preheader: 'Votre lien de réinitialisation est valable 1 heure et ne peut être utilisé qu’une seule fois.',
    greeting: (name) => (name ? `Bonjour ${name},` : 'Bonjour,'),
    intro: 'Vous avez demandé la réinitialisation du mot de passe de votre compte Notave. Cliquez sur le bouton ci-dessous pour en choisir un nouveau.',
    title: 'Réinitialisez votre mot de passe',
    button: 'Réinitialiser mon mot de passe',
    expires: 'Ce lien expire dans 1 heure à partir de l’envoi de cet e-mail et ne peut être utilisé qu’une seule fois.',
    buttonFallback: 'Le bouton ne fonctionne pas ? Copiez ce lien dans votre navigateur :',
    ignore: 'Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail : votre mot de passe actuel reste inchangé.',
    signoff: 'À très vite,',
    footer: 'Notave — vos notes, sous le fedora. E-mail automatique, merci de ne pas y répondre.',
  },
  en: {
    subject: 'Reset your Notave password',
    preheader: 'Your reset link is valid for 1 hour and can only be used once.',
    greeting: (name) => (name ? `Hello ${name},` : 'Hello,'),
    intro: 'You asked to reset the password for your Notave account. Click the button below to choose a new one.',
    title: 'Reset your password',
    button: 'Reset my password',
    expires: 'This link expires in 1 hour from the moment this email was sent and can only be used once.',
    buttonFallback: 'Button not working? Copy this link into your browser:',
    ignore: 'If you didn’t request this, just ignore this email: your current password stays unchanged.',
    signoff: 'See you soon,',
    footer: 'Notave — your notes, under the fedora. Automated email, please do not reply.',
  },
};

const SHARE_EMAIL_STRINGS = {
  fr: {
    subject: (sharer) => `${sharer} a partagé une note avec vous — Notave`,
    preheader: (sharer, noteTitle) => `${sharer} a partagé la note « ${noteTitle} » avec vous.`,
    greeting: (name) => (name ? `Bonjour ${name},` : 'Bonjour,'),
    title: 'Une note partagée avec vous',
    intro: (sharer, noteTitle) => `${sharer} a partagé la note « ${noteTitle} » avec vous.`,
    button: 'Ouvrir la note',
    where: 'Vous la retrouverez dans « Partagées avec moi ».',
    signoff: 'À très vite,',
    footer: 'Notave — vos notes, sous le fedora. E-mail automatique, merci de ne pas y répondre.',
  },
  en: {
    subject: (sharer) => `${sharer} shared a note with you — Notave`,
    preheader: (sharer, noteTitle) => `${sharer} shared the note “${noteTitle}” with you.`,
    greeting: (name) => (name ? `Hello ${name},` : 'Hello,'),
    title: 'A note shared with you',
    intro: (sharer, noteTitle) => `${sharer} shared the note “${noteTitle}” with you.`,
    button: 'Open the note',
    where: 'You’ll find it under “Shared with me”.',
    signoff: 'See you soon,',
    footer: 'Notave — your notes, under the fedora. Automated email, please do not reply.',
  },
};

/**
 * Coque commune des e-mails Notave (gabarit Material 3) : bandeau
 * bordeaux, carte blanche, bouton d’action, lien de secours
 * complet, pied de page. Le lien de secours est optionnel (la
 * notification de partage n’en a pas besoin, le bouton suffit).
 */
/**
 * Titre de l’e-mail en <h1>, coupé après le deuxième mot
 * (« Reset your<br>password ») comme dans le gabarit précédent.
 */
function titleHtml(title) {
  const words = String(title).split(' ');
  const head = words.slice(0, 2).map(escapeHtml).join(' ');
  const tail = words.slice(2).map(escapeHtml).join(' ');
  return tail ? `${head}<br>${tail}` : head;
}

function emailShell({ language, preheader, title, bodyHtml, button, buttonUrl, fallbackLabel, expiresHtml, footer }) {
  const safeUrl = escapeHtml(buttonUrl);
  return `<!DOCTYPE html>
<html lang="${language === 'en' ? 'en' : 'fr'}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(title)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
  @media only screen and (max-width: 620px) {
    .email-card { width: 100% !important; }
    .email-padding { padding-left: 24px !important; padding-right: 24px !important; }
    .email-title { font-size: 26px !important; line-height: 32px !important; }
  }
  @media (prefers-color-scheme: dark) {
    .email-bg { background-color: #1a1113 !important; }
    .email-card { background-color: #261d1f !important; }
    .email-body { color: #f1dedf !important; }
    .email-title { color: #f1dedf !important; }
  }
</style>
</head>
<body style="margin:0;padding:0;background-color:#f5eae9;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#f5eae9;opacity:0;">${escapeHtml(preheader)}&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="email-bg" style="width:100%;background-color:#f5eae9;">
  <tr>
    <td align="center" style="padding:36px 16px 42px 16px;">
      <table role="presentation" class="email-card" width="560" cellpadding="0" cellspacing="0" border="0" style="width:560px;max-width:100%;background-color:#ffffff;border-radius:24px;overflow:hidden;">
        <tr>
          <td align="center" style="padding:28px 28px 24px 28px;background-color:#3d0a13;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td align="center" style="width:48px;height:48px;background-color:#904a57;border-radius:12px;font-family:Georgia,serif;font-size:28px;line-height:48px;color:#ffffff;">🎩</td>
              </tr>
            </table>
            <p style="margin:16px 0 2px 0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:22px;line-height:26px;letter-spacing:6px;font-weight:800;color:#ffffff;">NOTAVE</p>
            <p style="margin:0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:13px;line-height:18px;color:#e8c3cc;">note + Octave</p>
          </td>
        </tr>
        <tr>
          <td class="email-padding" style="padding:28px 28px 0 28px;">
            <h1 class="email-title" style="margin:0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:28px;line-height:34px;font-weight:800;color:#22191b;">${titleHtml(title)}</h1>
          </td>
        </tr>
        <tr>
          <td class="email-padding email-body" style="padding:14px 28px 0 28px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:15px;line-height:24px;color:#22191b;">
            ${bodyHtml}
          </td>
        </tr>
        <tr>
          <td align="center" class="email-padding" style="padding:26px 28px 6px 28px;">
            <!--[if mso]>
            <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${safeUrl}" style="width:280px;height:52px;v-text-anchor:middle;" arcsize="50%" fillcolor="#904a57" strokecolor="#904a57">
              <v:textbox inset="0,0,0,0"><center style="font-family:Arial,sans-serif;font-size:16px;font-weight:bold;color:#ffffff;">${escapeHtml(button)}</center></v:textbox>
            </v:roundrect>
            <![endif]-->
            <!--[if !mso]><!-->
            <a href="${safeUrl}" target="_blank" style="display:inline-block;padding:14px 20px;border-radius:999px;background-color:#904a57;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:20px;font-weight:700;color:#ffffff;text-decoration:none;">${escapeHtml(button)}</a>
            <!--<![endif]-->
          </td>
        </tr>
        ${expiresHtml ? `<tr>
          <td align="center" class="email-padding" style="padding:12px 28px 0 28px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:13px;line-height:19px;color:#524345;">
            <p style="margin:0;">${expiresHtml}</p>
          </td>
        </tr>` : ''}
        ${fallbackLabel ? `<tr>
          <td class="email-padding" style="padding:24px 28px 0 28px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:#f5eae9;border-radius:16px;">
              <tr>
                <td style="padding:16px 18px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:13px;line-height:20px;color:#524345;">
                  <p style="margin:0 0 6px 0;">${escapeHtml(fallbackLabel)}</p>
                  <a href="${safeUrl}" target="_blank" style="color:#904a57;text-decoration:underline;word-break:break-all;">${safeUrl}</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>` : ''}
        <tr>
          <td class="email-padding" style="padding:24px 28px 28px 28px;border-top:1px solid #e8d7d9;">
            <p style="margin:0;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:12px;line-height:18px;color:#857375;">${escapeHtml(footer)}</p>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

/**
 * E-mail de reset, en français ou en anglais selon la langue du compte
 * (défaut : français). Objet, préheader, corps texte et HTML sont
 * traduits ; la mise en page reste identique dans les deux langues.
 * Le lien est valable 1 heure, usage unique.
 */
export function buildResetEmail({ username, resetUrl, language = 'fr' }) {
  const t = RESET_EMAIL_STRINGS[language === 'en' ? 'en' : 'fr'];
  const subject = t.subject;
  const preheader = t.preheader;
  const safeUsername = username ? escapeHtml(username) : '';
  const greetingText = t.greeting(username || '');
  const greetingHtml = t.greeting(safeUsername || '');

  const text = [
    'NOTAVE',
    '',
    greetingText,
    '',
    t.intro,
    '',
    resetUrl,
    '',
    t.expires,
    '',
    t.ignore,
    '',
    t.signoff,
    'Octave',
    '',
    '—',
    t.footer,
  ].join('\n');

  const html = emailShell({
    language,
    preheader,
    title: t.title,
    bodyHtml: `<p style="margin:0 0 14px 0;">${greetingHtml}</p>
            <p style="margin:0 0 14px 0;">${escapeHtml(t.intro)}</p>
            <p style="margin:0 0 14px 0;">${escapeHtml(t.ignore)}</p>
            <p style="margin:0;">${escapeHtml(t.signoff)}<br><strong>Octave</strong></p>`,
    button: t.button,
    buttonUrl: resetUrl,
    fallbackLabel: t.buttonFallback,
    expiresHtml: escapeHtml(t.expires),
    footer: t.footer,
  });
  return { subject, preheader, text, html };
}

/**
 * E-mail de notification de partage, en français ou en anglais selon
 * la langue du destinataire (défaut : français). Même gabarit que le
 * reset, sans lien de secours : le bouton ouvre l’application.
 */
export function buildShareEmail({ sharerUsername, recipientUsername, noteTitle, appUrl, noteId, language = 'fr' }) {
  const t = SHARE_EMAIL_STRINGS[language === 'en' ? 'en' : 'fr'];
  const subject = t.subject(sharerUsername);
  const preheader = t.preheader(sharerUsername, noteTitle);
  const greetingText = t.greeting(recipientUsername || '');
  const greetingHtml = t.greeting(escapeHtml(recipientUsername || ''));
  // Le bouton (et le lien texte) mènent au lien profond de la note
  // partagée ; sans identifiant, repli sur la racine de l’application.
  const base = String(appUrl || '').replace(/\/+$/, '');
  const noteUrl = noteId ? `${base}/#/notes/${noteId}` : base;

  const text = [
    'NOTAVE',
    '',
    greetingText,
    '',
    t.intro(sharerUsername, noteTitle),
    '',
    t.where,
    '',
    noteUrl,
    '',
    t.signoff,
    'Octave',
    '',
    '—',
    t.footer,
  ].join('\n');

  const html = emailShell({
    language,
    preheader,
    title: t.title,
    bodyHtml: `<p style="margin:0 0 14px 0;">${greetingHtml}</p>
            <p style="margin:0 0 14px 0;">${escapeHtml(t.intro(sharerUsername, noteTitle))}</p>
            <p style="margin:0;">${escapeHtml(t.where)}</p>`,
    button: t.button,
    buttonUrl: noteUrl,
    fallbackLabel: null,
    expiresHtml: null,
    footer: t.footer,
  });
  return { subject, preheader, text, html };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

let transporter = null;

function getTransporter(env) {
  if (transporter) return transporter;
  const secure = env.SMTP_SECURE === 'true';
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT || (secure ? 465 : 587)),
    secure,
    ...(env.SMTP_USER
      ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS || '' } }
      : {}),
  });
  return transporter;
}

async function deliver({ to, subject, text, html }, env) {
  const from = env.MAIL_FROM || env.SMTP_USER || 'notes@localhost';
  if (env.MAIL_CAPTURE_FILE) {
    if (!mailCaptureAllowed(env)) {
      throw new Error('MAIL_CAPTURE_FILE is forbidden in production');
    }
    await appendFile(env.MAIL_CAPTURE_FILE, `${JSON.stringify({ to, from, subject, text, html })}\n`, 'utf8');
    return true;
  }
  await getTransporter(env).sendMail({ from, to, subject, text, html });
  return true;
}

/**
 * Envoie l’e-mail de reset. Retourne false si SMTP n’est pas configuré
 * (aucun envoi tenté), true si le message a été remis au transport.
 * Lève en cas d’erreur SMTP : l’appelant décide quoi en faire sans
 * révéler d’information à l’utilisateur.
 */
export async function sendPasswordResetEmail({ to, username, resetUrl, language = 'fr' }, env = process.env) {
  if (!smtpConfigured(env)) return false;
  return deliver({ to, ...buildResetEmail({ username, resetUrl, language }) }, env);
}

/**
 * Envoie l’e-mail de notification de partage. Retourne false si SMTP
 * n’est pas configuré (aucun envoi tenté), true si le message a été
 * remis au transport. Lève en cas d’erreur SMTP : l’appelant l’ignore
 * (le partage, lui, a réussi).
 */
export async function sendShareNotificationEmail({ to, sharerUsername, recipientUsername, noteTitle, noteId, appUrl, language = 'fr' }, env = process.env) {
  if (!smtpConfigured(env)) return false;
  return deliver({ to, ...buildShareEmail({ sharerUsername, recipientUsername, noteTitle, noteId, appUrl, language }) }, env);
}
