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

export function buildResetEmail({ username, resetUrl }) {
  const subject = 'Réinitialisation de votre mot de passe — Octave Notes';
  const text = [
    `Bonjour ${username},`,
    '',
    'Vous avez demandé la réinitialisation du mot de passe de votre compte Octave Notes.',
    'Ouvrez ce lien pour choisir un nouveau mot de passe (valable 30 minutes, usage unique) :',
    '',
    resetUrl,
    '',
    'Si vous n’êtes pas à l’origine de cette demande, ignorez simplement cet e-mail :',
    'votre mot de passe actuel reste inchangé.',
  ].join('\n');
  const html = [
    `<p>Bonjour ${escapeHtml(username)},</p>`,
    '<p>Vous avez demandé la réinitialisation du mot de passe de votre compte Octave Notes.</p>',
    `<p><a href="${escapeHtml(resetUrl)}">Choisir un nouveau mot de passe</a> (lien valable 30 minutes, usage unique).</p>`,
    '<p>Si vous n’êtes pas à l’origine de cette demande, ignorez simplement cet e-mail : votre mot de passe actuel reste inchangé.</p>',
  ].join('\n');
  return { subject, text, html };
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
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
export async function sendPasswordResetEmail({ to, username, resetUrl }, env = process.env) {
  if (!smtpConfigured(env)) return false;
  const { subject, text, html } = buildResetEmail({ username, resetUrl });
  const from = env.MAIL_FROM || env.SMTP_USER || 'notes@localhost';
  if (env.MAIL_CAPTURE_FILE) {
    await appendFile(env.MAIL_CAPTURE_FILE, `${JSON.stringify({ to, from, subject, text, html })}\n`, 'utf8');
    return true;
  }
  await getTransporter(env).sendMail({ from, to, subject, text, html });
  return true;
}
