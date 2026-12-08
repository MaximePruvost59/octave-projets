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
 */

export function smtpConfigured(env = process.env) {
  if (env.MAIL_CAPTURE_FILE) return true;
  return Boolean(env.SMTP_HOST && (env.MAIL_FROM || env.SMTP_USER));
}

const RESET_EMAIL_STRINGS = {
  fr: {
    subject: 'Réinitialise ton mot de passe — Notave',
    preheader: 'Ton lien de réinitialisation est valable 30 minutes et ne peut être utilisé qu’une seule fois.',
    brand: 'OCTAVE NOTES',
    greeting: (name) => (name ? `Bonjour ${name},` : 'Bonjour,'),
    intro: 'Tu as demandé la réinitialisation du mot de passe de ton compte Notave. Clique sur le bouton ci-dessous pour en choisir un nouveau.',
    title: 'Réinitialise ton<br>mot de passe',
    button: 'Choisir un nouveau mot de passe',
    choose: 'Choisis un nouveau mot de passe en ouvrant ce lien :',
    expires: 'Ce lien expire dans 30 minutes et ne peut être utilisé qu’une seule fois.',
    expiresHtml: 'Ce lien expire dans <strong style="color:#ffffff;">30 minutes</strong> et ne peut être utilisé qu’<strong style="color:#ffffff;">une seule fois</strong>.',
    buttonFallback: 'Le bouton ne fonctionne pas ? Copie ce lien dans ton navigateur :',
    ignore: 'Si tu n’es pas à l’origine de cette demande, ignore cet e-mail : ton mot de passe actuel reste inchangé.',
    ignoreText: ['Si tu n’es pas à l’origine de cette demande, ignore cet e-mail :', 'ton mot de passe actuel reste inchangé.'],
    signoff: 'À très vite,',
    footer: 'Notave · E-mail automatique, merci de ne pas y répondre.',
  },
  en: {
    subject: 'Reset your password — Notave',
    preheader: 'Your reset link is valid for 30 minutes and can only be used once.',
    brand: 'OCTAVE NOTES',
    greeting: (name) => (name ? `Hello ${name},` : 'Hello,'),
    intro: 'You asked to reset the password for your Notave account. Click the button below to choose a new one.',
    title: 'Reset your<br>password',
    button: 'Choose a new password',
    choose: 'Choose a new password by opening this link:',
    expires: 'This link expires in 30 minutes and can only be used once.',
    expiresHtml: 'This link expires in <strong style="color:#ffffff;">30 minutes</strong> and can only be used <strong style="color:#ffffff;">once</strong>.',
    buttonFallback: 'Button not working? Copy this link into your browser:',
    ignore: 'If you didn’t request this, just ignore this email: your current password stays unchanged.',
    ignoreText: ['If you didn’t request this, just ignore this email:', 'your current password stays unchanged.'],
    signoff: 'See you soon,',
    footer: 'Notave · Automated email, please do not reply.',
  },
};

/**
 * E-mail de reset, en français ou en anglais selon la langue du compte
 * (défaut : français). Objet, préheader, corps texte et HTML sont
 * traduits ; la mise en page reste identique dans les deux langues.
 */
export function buildResetEmail({ username, resetUrl, language = 'fr' }) {
  const t = RESET_EMAIL_STRINGS[language === 'en' ? 'en' : 'fr'];
  const subject = t.subject;
  const preheader = t.preheader;
  const safeUsername = username ? escapeHtml(username) : '';
  const safeResetUrl = escapeHtml(resetUrl);
  const greetingText = t.greeting(username || '');
  const greetingHtml = t.greeting(safeUsername || '');

  const text = [
    t.brand,
    '',
    greetingText,
    '',
    t.intro,
    t.choose,
    '',
    resetUrl,
    '',
    t.expires,
    '',
    ...t.ignoreText,
    '',
    t.signoff,
    'Octave',
    '',
    '—',
    t.footer,
  ].join('\n');

  const html = `<!DOCTYPE html>
<html lang="${language === 'en' ? 'en' : 'fr'}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(subject)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
  @media only screen and (max-width: 620px) {
    .email-card { width: 100% !important; }
    .email-padding { padding-left: 24px !important; padding-right: 24px !important; }
    .email-title { font-size: 28px !important; line-height: 34px !important; }
  }
  @media (prefers-color-scheme: dark) {
    .email-body { background-color: #0b0e18 !important; }
    .email-card { background-color: #171c2e !important; border-color: #3a4260 !important; }
    .email-text { color: #eef0ff !important; }
    .email-muted { color: #b9bed6 !important; }
  }
</style>
</head>
<body class="email-body" style="margin:0;padding:0;background-color:#10131f;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#10131f;opacity:0;">${escapeHtml(preheader)}&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#10131f" style="width:100%;background-color:#10131f;background-image:radial-gradient(640px 420px at 12% 0%, rgba(91,140,255,.45), rgba(16,19,31,0) 62%),radial-gradient(560px 380px at 92% 12%, rgba(122,31,43,.55), rgba(16,19,31,0) 64%),radial-gradient(520px 360px at 55% 108%, rgba(45,212,191,.28), rgba(16,19,31,0) 62%);">
  <tr>
    <td align="center" style="padding:36px 16px 42px 16px;">
      <table role="presentation" class="email-card" width="560" cellpadding="0" cellspacing="0" border="0" bgcolor="#1b2138" style="width:560px;max-width:100%;background-color:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.34);border-radius:28px;">
        <tr>
          <td class="email-padding" style="padding:34px 40px 8px 40px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;">
            <p style="margin:0 0 10px 0;font-size:12px;line-height:16px;letter-spacing:3px;font-weight:700;color:#e8a7b4;text-transform:uppercase;">Notave</p>
            <h1 class="email-title email-text" style="margin:0;font-size:32px;line-height:38px;letter-spacing:-.5px;font-weight:800;color:#f7f8ff;">${t.title}</h1>
          </td>
        </tr>
        <tr>
          <td class="email-padding" style="padding:18px 40px 0 40px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:25px;color:#eef0ff;">
            <p class="email-text" style="margin:0 0 14px 0;">${greetingHtml}</p>
            <p class="email-text" style="margin:0;">${escapeHtml(t.intro)}</p>
          </td>
        </tr>
        <tr>
          <td align="center" class="email-padding" style="padding:28px 40px 6px 40px;">
            <!--[if mso]>
            <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${safeResetUrl}" style="width:280px;height:52px;v-text-anchor:middle;" arcsize="50%" fillcolor="#7a1f2b" strokecolor="#a62b3f">
              <v:textbox inset="0,0,0,0"><center style="font-family:Arial,sans-serif;font-size:16px;font-weight:bold;color:#ffffff;">${escapeHtml(t.button)}</center></v:textbox>
            </v:roundrect>
            <![endif]-->
            <!--[if !mso]><!-->
            <a href="${safeResetUrl}" target="_blank" style="display:inline-block;padding:15px 30px;border-radius:999px;background-color:#7a1f2b;background-image:linear-gradient(135deg,#a62b3f,#7a1f2b);border:1px solid rgba(255,255,255,.35);font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:20px;font-weight:700;color:#ffffff;text-decoration:none;">${escapeHtml(t.button)}</a>
            <!--<![endif]-->
          </td>
        </tr>
        <tr>
          <td align="center" class="email-padding" style="padding:12px 40px 0 40px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:13px;line-height:19px;color:#c6cbe0;">
            <p class="email-muted" style="margin:0;">${t.expiresHtml}</p>
          </td>
        </tr>
        <tr>
          <td class="email-padding" style="padding:24px 40px 0 40px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#12172a" style="width:100%;background-color:rgba(10,14,28,.45);border:1px solid rgba(255,255,255,.20);border-radius:16px;">
              <tr>
                <td style="padding:16px 18px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:13px;line-height:20px;color:#c6cbe0;">
                  <p class="email-muted" style="margin:0 0 6px 0;">${escapeHtml(t.buttonFallback)}</p>
                  <a href="${safeResetUrl}" target="_blank" style="color:#f0b7c1;text-decoration:underline;word-break:break-all;">${safeResetUrl}</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td class="email-padding" style="padding:24px 40px 0 40px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:14px;line-height:22px;color:#c6cbe0;">
            <p class="email-muted" style="margin:0;">${escapeHtml(t.ignore)}</p>
            <p class="email-text" style="margin:20px 0 0 0;color:#eef0ff;">${escapeHtml(t.signoff)}<br><strong>Octave</strong> 🎩</p>
          </td>
        </tr>
        <tr>
          <td class="email-padding" style="padding:28px 40px 30px 40px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-top:1px solid rgba(255,255,255,.18);">
              <tr>
                <td align="center" style="padding-top:18px;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:12px;line-height:18px;color:#9aa1bd;">
                  <p class="email-muted" style="margin:0;">${escapeHtml(t.footer)}</p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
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

/**
 * Envoie l’e-mail de reset. Retourne false si SMTP n’est pas configuré
 * (aucun envoi tenté), true si le message a été remis au transport.
 * Lève en cas d’erreur SMTP : l’appelant décide quoi en faire sans
 * révéler d’information à l’utilisateur.
 */
export async function sendPasswordResetEmail({ to, username, resetUrl, language = 'fr' }, env = process.env) {
  if (!smtpConfigured(env)) return false;
  const { subject, text, html } = buildResetEmail({ username, resetUrl, language });
  const from = env.MAIL_FROM || env.SMTP_USER || 'notes@localhost';
  if (env.MAIL_CAPTURE_FILE) {
    await appendFile(env.MAIL_CAPTURE_FILE, `${JSON.stringify({ to, from, subject, text, html })}\n`, 'utf8');
    return true;
  }
  await getTransporter(env).sendMail({ from, to, subject, text, html });
  return true;
}
