import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanEmail, cleanPassword, cleanUsername, generateRecoveryCode, generateTemporaryPassword,
  hashSecret, normalizeRecoveryCode, tokenHash, verifySecret,
} from '../src/auth.js';
import { buildResetEmail, sendPasswordResetEmail, smtpConfigured } from '../src/mailer.js';

test('cleanUsername accepte les noms valides et rejette les autres', () => {
  assert.equal(cleanUsername('  Maxime_59 '), 'Maxime_59');
  assert.throws(() => cleanUsername('ab'), /3 à 40/);
  assert.throws(() => cleanUsername('avec espace'), /3 à 40/);
  assert.throws(() => cleanUsername(''), /3 à 40/);
  assert.throws(() => cleanUsername(42), /requis/);
});

test('cleanPassword exige 8 caractères minimum', () => {
  assert.equal(cleanPassword('12345678'), '12345678');
  assert.throws(() => cleanPassword('court'), /8 caractères/);
  assert.throws(() => cleanPassword(undefined), /8 caractères/);
});

test('hashSecret / verifySecret : scrypt salé, jamais le secret en clair', async () => {
  const hash = await hashSecret('mot-de-passe-test');
  assert.match(hash, /^scrypt\$16384\$8\$1\$/);
  assert.ok(!hash.includes('mot-de-passe-test'));
  assert.equal(await verifySecret('mot-de-passe-test', hash), true);
  assert.equal(await verifySecret('mauvais-mot-de-passe', hash), false);
  const other = await hashSecret('mot-de-passe-test');
  assert.notEqual(hash, other); // sel aléatoire
  assert.equal(await verifySecret('mot-de-passe-test', 'pas-un-hash'), false);
  assert.equal(await verifySecret('mot-de-passe-test', null), false);
});

test('code de récupération : format lisible, normalisation tolérante', () => {
  const code = generateRecoveryCode();
  assert.match(code, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
  assert.equal(normalizeRecoveryCode(code.toLowerCase()), code.replaceAll('-', ''));
  assert.equal(normalizeRecoveryCode(` ${code.replaceAll('-', ' ')} `), code.replaceAll('-', ''));
  assert.equal(normalizeRecoveryCode(undefined), '');
  assert.notEqual(generateRecoveryCode(), generateRecoveryCode());
});

test('mot de passe temporaire et hash de jeton', () => {
  assert.ok(generateTemporaryPassword().length >= 12);
  assert.notEqual(generateTemporaryPassword(), generateTemporaryPassword());
  assert.equal(tokenHash('abc'), tokenHash('abc'));
  assert.notEqual(tokenHash('abc'), tokenHash('abd'));
});

test('cleanEmail : optionnel, format validé', () => {
  assert.equal(cleanEmail(undefined), null);
  assert.equal(cleanEmail(''), null);
  assert.equal(cleanEmail('  '), null);
  assert.equal(cleanEmail('  Alice@Exemple.fr '), 'Alice@Exemple.fr');
  assert.throws(() => cleanEmail('pas-un-email'), /invalide/);
  assert.throws(() => cleanEmail('a@b'), /invalide/);
  assert.throws(() => cleanEmail('a b@exemple.fr'), /invalide/);
  assert.throws(() => cleanEmail(42), /invalide/);
});

test('mailer : non configuré sans SMTP, aucun envoi tenté', async () => {
  assert.equal(smtpConfigured({}), false);
  assert.equal(smtpConfigured({ SMTP_HOST: 'smtp.exemple.fr' }), false);
  assert.equal(smtpConfigured({ SMTP_HOST: 'smtp.exemple.fr', MAIL_FROM: 'notes@exemple.fr' }), true);
  assert.equal(smtpConfigured({ SMTP_HOST: 'smtp.exemple.fr', SMTP_USER: 'notes@exemple.fr' }), true);
  const sent = await sendPasswordResetEmail(
    { to: 'a@exemple.fr', username: 'alice', resetUrl: 'http://localhost/reset-password?token=x' },
    {},
  );
  assert.equal(sent, false);
});

test('e-mail de reset : objet, préheader, bouton, lien et expiration', () => {
  const url = 'https://notes.exemple.fr/reset-password?token=abc';
  const mail = buildResetEmail({ username: 'alice', resetUrl: url });
  assert.equal(mail.subject, 'Réinitialise ton mot de passe — Octave Notes');
  assert.match(mail.preheader, /30 minutes/);
  assert.match(mail.preheader, /une seule fois/);
  // Version texte soignée et complète
  assert.match(mail.text, /Bonjour alice,/);
  assert.ok(mail.text.includes(url));
  assert.match(mail.text, /expire dans 30 minutes/);
  assert.match(mail.text, /une seule fois/);
  assert.match(mail.text, /Si tu n’es pas à l’origine de cette demande, ignore cet e-mail/);
  assert.match(mail.text, /Octave\n/);
  // Version HTML : préheader caché, bouton principal, lien en clair en repli
  assert.ok(mail.html.includes(mail.preheader));
  assert.match(mail.html, /display:none/);
  assert.ok(mail.html.includes(`href="${url}" target="_blank"`));
  assert.match(mail.html, />Choisir un nouveau mot de passe<\/a>/);
  assert.ok(mail.html.split(url).length >= 3); // bouton + lien en clair (+ repli Outlook)
  assert.match(mail.html, /30 minutes/);
  assert.match(mail.html, /une seule fois/);
  assert.match(mail.html, /Si tu n’es pas à l’origine de cette demande, ignore cet e-mail/);
  assert.match(mail.html, /<strong>Octave<\/strong>/);
  assert.match(mail.html, /prefers-color-scheme: dark/);
  assert.doesNotMatch(mail.html, /<img|<link|@import|url\(https?:/i);
});

test('e-mail de reset : échappement HTML du username et de l’URL', () => {
  const mail = buildResetEmail({
    username: '<script>alert("x")</script>',
    resetUrl: 'https://notes.exemple.fr/reset-password?token=a&b="c"',
  });
  assert.doesNotMatch(mail.html, /<script>/);
  assert.match(mail.html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(mail.html, /token=a&amp;b=&quot;c&quot;/);
  assert.doesNotMatch(mail.html, /token=a&b="c"/);
  // La version texte garde les valeurs telles quelles
  assert.match(mail.text, /Bonjour <script>/);
  assert.ok(mail.text.includes('token=a&b="c"'));
});

test('e-mail de reset : salutation sans username', () => {
  const mail = buildResetEmail({ username: '', resetUrl: 'https://notes.exemple.fr/reset-password?token=abc' });
  assert.match(mail.text, /^OCTAVE NOTES\n\nBonjour,/);
  assert.match(mail.html, />Bonjour,</);
});
