import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanEmail, cleanPassword, cleanUsername, generateRecoveryCode, generateTemporaryPassword,
  hashSecret, normalizeRecoveryCode, tokenHash, verifySecret,
} from '../src/auth.js';
import { buildResetEmail, buildShareEmail, sendPasswordResetEmail, smtpConfigured } from '../src/mailer.js';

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

test('e-mail de notification de partage : FR/EN, objet, lien, expiration', () => {
  const fr = buildShareEmail({
    sharerUsername: 'alice', recipientUsername: 'bob', noteTitle: 'Recette', appUrl: 'https://notes.exemple.fr/', noteId: 42, language: 'fr',
  });
  assert.equal(fr.subject, 'alice a partagé une note avec vous — Notave');
  assert.match(fr.preheader, /Recette/);
  assert.match(fr.text, /Bonjour bob,/);
  assert.ok(fr.text.includes('Recette'));
  assert.match(fr.text, /Partagées avec moi/);
  assert.match(fr.html, /#3d0a13/);
  assert.match(fr.html, />Ouvrir la note<\/a>/);
  // Le bouton (et le lien texte) mènent au lien profond de la note.
  assert.ok(fr.text.includes('https://notes.exemple.fr/#/notes/42'));
  assert.ok(fr.html.includes('https://notes.exemple.fr/#/notes/42'));
  const en = buildShareEmail({
    sharerUsername: 'alice', recipientUsername: 'bob', noteTitle: 'Recipe', appUrl: 'https://notes.exemple.fr/', noteId: 42, language: 'en',
  });
  assert.equal(en.subject, 'alice shared a note with you — Notave');
  assert.match(en.text, /Hello bob,/);
  assert.match(en.text, /Shared with me/);
  assert.match(en.html, />Open the note<\/a>/);
  assert.ok(en.text.includes('https://notes.exemple.fr/#/notes/42'));
  assert.doesNotMatch(en.text, /Bonjour|partagé|jours/);
  // Sans identifiant de note : repli sur la racine, sans slash final.
  const fallback = buildShareEmail({
    sharerUsername: 'alice', recipientUsername: 'bob', noteTitle: 'Recette', appUrl: 'https://notes.exemple.fr/', language: 'fr',
  });
  assert.ok(fallback.text.includes('https://notes.exemple.fr\n'));
  assert.ok(fallback.html.includes('href="https://notes.exemple.fr"'));
});

test('e-mail de reset : objet, préheader, bouton, lien et expiration', () => {
  const url = 'https://notes.exemple.fr/reset-password?token=abc';
  const mail = buildResetEmail({ username: 'alice', resetUrl: url });
  assert.equal(mail.subject, 'Réinitialisez votre mot de passe Notave');
  assert.match(mail.preheader, /1 heure/);
  assert.match(mail.preheader, /une seule fois/);
  // Version texte soignée et complète
  assert.match(mail.text, /Bonjour alice,/);
  assert.ok(mail.text.includes(url));
  assert.match(mail.text, /expire dans 1 heure/);
  assert.match(mail.text, /une seule fois/);
  assert.match(mail.text, /Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail/);
  assert.match(mail.text, /Octave\n/);
  // Version HTML : préheader caché, bouton principal, lien en clair en repli
  assert.ok(mail.html.includes(mail.preheader));
  assert.match(mail.html, /display:none/);
  assert.ok(mail.html.includes(`href="${url}" target="_blank"`));
  assert.match(mail.html, />Réinitialiser mon mot de passe<\/a>/);
  assert.ok(mail.html.split(url).length >= 3); // bouton + lien en clair (+ repli Outlook)
  assert.match(mail.html, /1 heure/);
  assert.match(mail.html, /une seule fois/);
  assert.match(mail.html, /Si vous n’êtes pas à l’origine de cette demande, ignorez cet e-mail/);
  assert.match(mail.html, /<strong>Octave<\/strong>/);
  assert.match(mail.html, /prefers-color-scheme: dark/);
  assert.doesNotMatch(mail.html, /<img|<link|@import|url\(https?:/i);
  // Look de la maquette Material 3 : bandeau bordeaux, bouton #904a57.
  assert.match(mail.html, /#3d0a13/);
  assert.match(mail.html, /#904a57/);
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
  assert.match(mail.text, /^NOTAVE\n\nBonjour,/);
  assert.match(mail.html, />Bonjour,</);
});

import { resolveHost } from '../src/config.js';
import { foldText, matchesSearch, normalizeTag, cleanNote, buildExport } from '../src/notes.js';
import { renderMarkdown, applyMarkdownAction, markdownActionStates, plainTextExcerpt } from '../public/markdown.js';
import {
  SUPPORTED_COLORS as SERVER_COLORS, COLOR_HEX as SERVER_HEX,
  DEFAULT_COLOR as SERVER_DEFAULT_COLOR, normalizeColor, userColor,
} from '../src/colors.js';
import {
  SUPPORTED_COLORS as FRONT_COLORS, COLOR_HEX as FRONT_HEX,
  DEFAULT_COLOR as FRONT_DEFAULT_COLOR, normalizeColor as frontNormalizeColor,
} from '../public/theme.js';
import {
  EMAIL_DOMAINS, completeEmailDomain, isCompleteEmail, suggestEmailDomains,
} from '../public/email-domains.js';

test('resolveHost : HOST prioritaire, puis IP (alwaysdata), sinon écoute sur toutes les adresses', () => {
  assert.equal(resolveHost({}), undefined);
  assert.equal(resolveHost({ HOST: '' }), undefined);
  assert.equal(resolveHost({ IP: '2001:db8::1' }), '2001:db8::1');
  assert.equal(resolveHost({ HOST: '127.0.0.1', IP: '2001:db8::1' }), '127.0.0.1');
  assert.equal(resolveHost({ HOST: '::' }), '::');
});

test('foldText : accents, casse et ligatures', () => {
  assert.equal(foldText('Idées d’Été'), "idees d'ete");
  assert.equal(foldText('Œuvre Æsop'), 'oeuvre aesop');
  assert.equal(foldText('Ça alors, Noël !'), 'ca alors, noel !');
  assert.equal(foldText(''), '');
  assert.equal(foldText(null), '');
});

test('matchesSearch : tokens en ET, titre/corps/étiquettes', () => {
  const note = { title: 'Idées d’été', body: 'Aller à la cathédrale', tags: ['sorties'] };
  assert.equal(matchesSearch(note, 'idees'), true);
  assert.equal(matchesSearch(note, 'idees ete'), true);
  assert.equal(matchesSearch(note, 'IDÉES CATHEDRALE'), true);
  assert.equal(matchesSearch(note, 'sorties'), true); // via étiquette
  assert.equal(matchesSearch(note, 'idees hiver'), false); // ET logique
  assert.equal(matchesSearch(note, ''), true);
  assert.equal(matchesSearch(note, '  '), true);
});

test('étiquettes : minuscules forcées, accents conservés, dédoublonnage', () => {
  assert.equal(normalizeTag('  ÉTÉ  '), 'été');
  assert.equal(normalizeTag('Test'), 'test');
  const note = cleanNote({ title: 'x', body: '', tags: ['Test', 'test', 'TEST', 'Été', 'été'] });
  assert.deepEqual(note.tags, ['test', 'été']);
});

test('export Markdown : titre, métadonnées, partages', () => {
  const md = buildExport([
    { id: 1, title: 'Recette', body: 'Mixer.', tags: ['cuisine'], pinned: false, relation: 'owner', ownerUsername: 'alice', updatedAt: '2026-12-08T10:00:00Z' },
    { id: 2, title: '', body: 'Partagée.', tags: [], pinned: false, relation: 'shared', ownerUsername: 'bob', updatedAt: '2026-12-08T10:00:00Z' },
  ], 'md', new Date('2026-12-08T12:00:00Z'));
  assert.match(md, /^# Mes notes — export du 2026-12-08/);
  assert.match(md, /## Recette/);
  assert.match(md, /Étiquettes : cuisine/);
  assert.match(md, /## Sans titre/);
  assert.match(md, /Partagée par bob/);
  assert.ok(md.includes('Mixer.'));
});

test('export JSON : structure et champs', () => {
  const parsed = JSON.parse(buildExport([
    { id: 3, title: 'T', body: 'B', tags: ['x'], pinned: true, relation: 'owner', ownerUsername: 'alice', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z' },
  ], 'json', new Date('2026-12-08T12:00:00Z')));
  assert.equal(parsed.exportedAt, '2026-12-08T12:00:00.000Z');
  assert.equal(parsed.notes.length, 1);
  assert.deepEqual(parsed.notes[0].tags, ['x']);
  assert.equal(parsed.notes[0].pinned, true);
  assert.equal(JSON.parse(buildExport([], 'json')).notes.length, 0);
});

test('markdown : titres, gras, italique, code inline', () => {
  const html = renderMarkdown('# Titre\n**gras** et *italique* et `code **brut**`');
  assert.match(html, /<h3>Titre<\/h3>/);
  assert.match(html, /<strong>gras<\/strong>/);
  assert.match(html, /<em>italique<\/em>/);
  assert.match(html, /<code>code \*\*brut\*\*<\/code>/);
});

test('markdown : listes et cases à cocher avec data-line', () => {
  const html = renderMarkdown('- [ ] à faire\n- [x] fait\n- puce\n1. un\n2. deux');
  assert.match(html, /<input type="checkbox" data-line="0">/);
  assert.match(html, /<input type="checkbox" data-line="1" checked>/);
  assert.match(html, /<li>puce<\/li>/);
  assert.match(html, /<ol>/);
  assert.match(html, /<li>deux<\/li>/);
});

test('markdown : liens sûrs acceptés, schémas dangereux refusés', () => {
  const html = renderMarkdown('[site](https://exemple.fr) [mail](mailto:a@exemple.fr) [x](javascript:alert(1))');
  assert.match(html, /<a href="https:\/\/exemple\.fr" target="_blank" rel="noopener noreferrer">site<\/a>/);
  assert.match(html, /href="mailto:a@exemple\.fr"/);
  assert.doesNotMatch(html, /href="javascript:/);
});

test('markdown : HTML injecté échappé, bloc de code brut', () => {
  const html = renderMarkdown('<script>alert("x")</script>\n```\n**pas gras** <b>\n```');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<pre><code>\*\*pas gras\*\* &lt;b&gt;<\/code><\/pre>/);
  assert.doesNotMatch(html, /<strong>pas gras<\/strong>/);
});

test('markdown : tableaux rendus avec alignements', () => {
  const html = renderMarkdown('| Nom | Prix |\n| --- | ---: |\n| Exide | 58 € |\n| Norauto | 110 € |');
  assert.match(html, /<div class="md-table-wrap"><table>/);
  assert.match(html, /<th>Nom<\/th>/);
  assert.match(html, /<th style="text-align:right">Prix<\/th>/);
  assert.match(html, /<td style="text-align:right">58 €<\/td>/);
  assert.match(html, /<\/tbody><\/table><\/div>/);
});

test('markdown : tableau sans séparateur, ou colonnes incohérentes, reste un paragraphe', () => {
  assert.doesNotMatch(renderMarkdown('| Nom | Prix |\n| Exide | 58 € |'), /<table>/);
  assert.doesNotMatch(renderMarkdown('| Nom | Prix |\n| --- |\n| Exide | 58 € |'), /<table>/);
  assert.match(renderMarkdown('| Nom | Prix |\n| --- |\n| Exide | 58 € |'), /<p>/);
});

test('markdown : cellules de tableau échappées, pipe échappé conservé', () => {
  const html = renderMarkdown('| A |\n| --- |\n| <script> |\n| a \\| b |');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<td>a \| b<\/td>/);
});

test('markdown : extrait en texte brut sans syntaxe', () => {
  assert.equal(
    plainTextExcerpt('# Batterie Golf 3\nComparer **Exide** et [Norauto](https://exemple.fr)'),
    'Batterie Golf 3 Comparer Exide et Norauto',
  );
  assert.equal(plainTextExcerpt('- [ ] acheter\n1. vérifier\n> citation'), 'acheter vérifier citation');
  assert.equal(plainTextExcerpt('| Nom | Prix |\n| --- | --- |\n| Exide | 58 € |'), 'Nom Prix Exide 58 €');
  assert.equal(plainTextExcerpt(''), '');
});

test('markdown : liens avec parenthèses équilibrées (Wikipédia)', () => {
  const html = renderMarkdown('[Paris](https://fr.wikipedia.org/wiki/Paris_(homonymie)) et [simple](https://exemple.fr/a_(b)_c)');
  assert.match(html, /<a href="https:\/\/fr\.wikipedia\.org\/wiki\/Paris_\(homonymie\)"[^>]*>Paris<\/a>/);
  assert.match(html, /<a href="https:\/\/exemple\.fr\/a_\(b\)_c"[^>]*>simple<\/a>/);
  // Parenthèses non équilibrées : le texte reste tel quel, sans lien cassé.
  assert.doesNotMatch(renderMarkdown('[cassé](https://exemple.fr/a_(b)'), /<a /);
  assert.equal(
    plainTextExcerpt('[Paris](https://fr.wikipedia.org/wiki/Paris_(homonymie))'),
    'Paris',
  );
});

test('markdown : séquence NUL+chiffres+NUL littérale affichée, code inline intact', () => {
  const html = renderMarkdown('marqueur \u00003\u0000 et `code`');
  assert.doesNotMatch(html, /undefined/);
  assert.match(html, /marqueur \u00003\u0000 et <code>code<\/code>/);
});

import { mailCaptureAllowed } from '../src/mailer.js';
import { parseCookies } from '../src/http.js';

test('mailer : MAIL_CAPTURE_FILE refusé en production', () => {
  assert.equal(mailCaptureAllowed({ MAIL_CAPTURE_FILE: '/tmp/x', NODE_ENV: 'production' }), false);
  assert.equal(mailCaptureAllowed({ MAIL_CAPTURE_FILE: '/tmp/x', APP_BASE_URL: 'https://notave.alwaysdata.net' }), false);
  assert.equal(mailCaptureAllowed({ MAIL_CAPTURE_FILE: '/tmp/x', APP_BASE_URL: 'http://localhost:3000' }), true);
  assert.equal(mailCaptureAllowed({}), true);
});

test('http : parseCookies tolère un cookie mal formé', () => {
  assert.deepEqual(parseCookies({ headers: { cookie: 'a=%E0%A4%A; b=ok' } }), { a: '%E0%A4%A', b: 'ok' });
  assert.deepEqual(parseCookies({ headers: {} }), {});
});

test('config : SESSION_DAYS borné à [1, 365], défaut 30', async () => {
  const load = async (value) => {
    if (value === undefined) delete process.env.SESSION_DAYS;
    else process.env.SESSION_DAYS = value;
    return (await import(`../src/config.js?session-days=${value ?? 'unset'}-${Math.random()}`)).sessionDays;
  };
  try {
    assert.equal(await load('9999'), 30);
    assert.equal(await load('0'), 30);
    assert.equal(await load('-5'), 30);
    assert.equal(await load('abc'), 30);
    assert.equal(await load('45'), 45);
    assert.equal(await load(undefined), 30);
  } finally { delete process.env.SESSION_DAYS; }
});

import { normalizeLanguage, serverT, acceptLanguage, userLanguage, localeFor } from '../src/i18n.js';
import { STRINGS as FRONT_STRINGS, t as frontT, setLanguage as setFrontLanguage, normalizeLanguage as frontNormalize } from '../public/i18n.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('i18n serveur : normalisation, langue utilisateur, Accept-Language', () => {
  assert.equal(normalizeLanguage('en'), 'en');
  assert.equal(normalizeLanguage('EN'), 'en');
  assert.equal(normalizeLanguage('fr'), 'fr');
  assert.equal(normalizeLanguage('de'), null);
  assert.equal(normalizeLanguage(''), null);
  assert.equal(normalizeLanguage(undefined), null);
  assert.equal(userLanguage({ language: 'en' }), 'en');
  assert.equal(userLanguage({}), 'fr');
  assert.equal(userLanguage(null), 'fr');
  assert.equal(userLanguage({ language: 'xx' }), 'fr');
  assert.equal(localeFor('en'), 'en-GB');
  assert.equal(localeFor('fr'), 'fr-FR');
  assert.equal(acceptLanguage({ headers: { 'accept-language': 'en-US,en;q=0.9' } }), 'en');
  assert.equal(acceptLanguage({ headers: { 'accept-language': 'fr-FR,fr;q=0.9' } }), 'fr');
  assert.equal(acceptLanguage({ headers: {} }), 'fr');
  assert.equal(acceptLanguage({}), 'fr');
});

test('i18n serveur : chaque clé a une traduction fr et en différente', () => {
  for (const key of [
    'error.usernameRequired', 'error.usernameFormat', 'error.emailInvalid', 'error.passwordMin',
    'error.emailTaken', 'error.usernameTaken', 'error.accountTaken', 'error.invalidCredentials', 'error.accountDisabled',
    'error.recoveryInvalid', 'error.routeNotFound', 'error.pageNotFound', 'error.internal',
    'error.tooManyAttempts', 'error.csrfInvalid', 'error.requestTooLarge', 'error.jsonInvalid', 'error.loginRequired',
    'error.adminOnly', 'error.resetTokenInvalid', 'error.currentPasswordWrong', 'error.passwordWrong',
    'error.titleInvalid', 'error.bodyInvalid', 'error.pinInvalid', 'error.tagInvalid',
    'error.tagsInvalid', 'error.tagsTooMany', 'error.noteEmpty', 'error.noteNotFound',
    'error.versionNotFound', 'error.trashNoteNotFound', 'error.onlyOwnerPin', 'error.onlyOwnerDelete',
    'error.onlyOwnerHistory', 'error.onlyOwnerShare', 'error.onlyOwnerUnshare', 'error.alreadyOwner', 'error.userNotFound',
    'error.ownerCannotLeave', 'error.exportFormatInvalid', 'error.disabledBooleanRequired',
    'error.cannotDisableSelf', 'error.cannotDeleteSelf', 'error.cannotDeleteLastAdmin', 'error.languageInvalid',
    'error.cannotResetSelf', 'error.userDisabled', 'error.adminUpdateEmpty', 'error.passwordExpired',
    'error.roleInvalid', 'error.cannotDemoteSelf', 'error.noEmailForReset',
    'error.smtpNotConfigured', 'error.sessionCurrent', 'error.sessionNotFound',
    'session.device', 'session.browserUnknown', 'session.osUnknown',
    'error.imageNotFound', 'error.imageTypeInvalid', 'error.imageTooLarge',
    'error.imageEmpty', 'error.imagesTooMany', 'error.imageAltInvalid',
    'forgot.neutral', 'export.title', 'export.untitled', 'export.sharedBy', 'export.tags', 'export.updated',
  ]) {
    const fr = serverT('fr', key, { max: 10, date: '2026-12-08', username: 'alice', tags: 'x' });
    const en = serverT('en', key, { max: 10, date: '2026-12-08', username: 'alice', tags: 'x' });
    assert.ok(fr.length > 0, key);
    assert.ok(en.length > 0, key);
    assert.notEqual(en, fr, key);
    assert.doesNotMatch(en, /Réinitialise|Bonjour|mot de passe|utilisateur|étiquette|corbeille|introuvable|désactivé/i, key);
  }
  assert.equal(serverT('xx', 'error.noteNotFound'), serverT('fr', 'error.noteNotFound'));
  assert.equal(serverT('en', 'error.tagsTooMany', { max: 10 }), 'Maximum 10 tags per note.');
});

test('validation localisée : messages d’erreur en anglais sur demande', () => {
  assert.throws(() => cleanUsername('ab', 'en'), /3 to 40/);
  assert.throws(() => cleanUsername('ab'), /3 à 40/);
  assert.throws(() => cleanEmail('pas-un-email', 'en'), /Invalid email/);
  assert.throws(() => cleanPassword('court', 'en'), /at least 8 characters/);
  assert.throws(() => normalizeTag('<script>', 'en'), /Invalid tag/);
  assert.throws(() => cleanNote({ title: '', body: '' }, false, 'en'), /note is empty/i);
});

test('e-mail de reset en anglais : objet, corps, aucune chaîne française', () => {
  const url = 'https://notes.exemple.fr/reset-password?token=abc';
  const mail = buildResetEmail({ username: 'alice', resetUrl: url, language: 'en' });
  assert.equal(mail.subject, 'Reset your Notave password');
  assert.match(mail.preheader, /1 hour/);
  assert.match(mail.text, /Hello alice,/);
  assert.ok(mail.text.includes(url));
  assert.match(mail.text, /expires in 1 hour/);
  assert.match(mail.text, /If you didn’t request this/);
  assert.match(mail.html, />Reset my password<\/a>/);
  assert.match(mail.html, /lang="en"/);
  assert.match(mail.html, />Reset your<br>password<\/h1>/);
  for (const french of ['Réinitialise', 'Bonjour', 'mot de passe', 'Choisis', 'une seule fois', 'À très vite', 'ne pas y répondre', 'Le bouton ne fonctionne pas']) {
    assert.ok(!mail.subject.includes(french), `sujet: ${french}`);
    assert.ok(!mail.text.includes(french), `texte: ${french}`);
    assert.ok(!mail.html.includes(french), `html: ${french}`);
  }
});

test('export en anglais : titre, métadonnées, partages', () => {
  const md = buildExport([
    { id: 1, title: 'Recipe', body: 'Mix.', tags: ['cooking'], pinned: false, relation: 'owner', ownerUsername: 'alice', updatedAt: '2026-12-08T10:00:00Z' },
    { id: 2, title: '', body: 'Shared.', tags: [], pinned: false, relation: 'shared', ownerUsername: 'bob', updatedAt: '2026-12-08T10:00:00Z' },
  ], 'md', new Date('2026-12-08T12:00:00Z'), 'en');
  assert.match(md, /^# My notes — exported on 2026-12-08/);
  assert.match(md, /## Recipe/);
  assert.match(md, /Tags: cooking/);
  assert.match(md, /## Untitled/);
  assert.match(md, /Shared by bob/);
  assert.match(md, /Updated on 2026-12-08/);
  assert.doesNotMatch(md, /Mes notes|Sans titre|Partagée par|Étiquettes|Modifiée/);
});

test('i18n front : parité des clés fr/en, aucune clé manquante', () => {
  const frKeys = Object.keys(FRONT_STRINGS.fr).sort();
  const enKeys = Object.keys(FRONT_STRINGS.en).sort();
  assert.deepEqual(enKeys, frKeys);
  assert.ok(frKeys.length > 80, `clés front: ${frKeys.length}`);
  // Certains mots s’écrivent pareil dans les deux langues (noms propres,
  // « Notes », « Sessions », « Auto », « Pastel », format du
  // code de récupération). Idem pour des noms de couleurs (Violet,
  // Orange, Turquoise, Indigo), le mot « code » et le schéma d’URL
  // « https:// ».
  const identicalAllowed = new Set([
    'auth.recoveryPlaceholder', 'admin.title', 'admin.heading',
    'admin.notesLabel',
    'color.violet', 'color.orange', 'color.turquoise', 'color.indigo',
    'color.pastel', 'nav.notes', 'nav.admin', 'settings.sessions',
    'settings.themeAuto', 'editor.mdCodeText', 'editor.mdLinkUrl', 'editor.mdLabel',
    'notes.totalOne', 'notes.totalOther',
    'editor.imagesCountOne', 'editor.imagesCountOther',
    'notes.imageBadgeOne', 'notes.imageBadgeOther',
  ]);
  for (const key of frKeys) {
    if (!identicalAllowed.has(key)) assert.notEqual(FRONT_STRINGS.en[key], FRONT_STRINGS.fr[key], key);
  }
});

test('i18n front : t() en anglais, sans chaîne française', () => {
  setFrontLanguage('en');
  assert.equal(frontT('auth.loginTitle'), 'Sign in');
  assert.equal(frontT('nav.trash'), 'Trash');
  assert.equal(frontT('editor.confirmTrash'), 'Move this note to the trash? You can restore it for 30 days.');
  assert.equal(frontT('notes.sharedBy', { username: 'bob' }), 'Shared by bob');
  assert.equal(frontNormalize('EN'), 'en');
  assert.equal(frontNormalize('xx'), null);
  for (const [key, value] of Object.entries(FRONT_STRINGS.en)) {
    assert.doesNotMatch(value, /Connexion|Mot de passe|Corbeille|Étiquettes|Partagées|Réinitialiser|Déconnexion|Enregistrer|Restaurer|Supprimer définitivement/i, key);
  }
  setFrontLanguage('fr');
  assert.equal(frontT('auth.loginTitle'), 'Connexion');
});

test('i18n front : toutes les clés utilisées dans le HTML existent', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  for (const file of ['../public/index.html', '../public/admin.html']) {
    const html = readFileSync(path.join(root, file), 'utf8');
    for (const attr of ['data-i18n', 'data-i18n-placeholder', 'data-i18n-title', 'data-i18n-aria-label', 'data-i18n-html', 'data-i18n-content']) {
      for (const match of html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) {
        const key = match[1];
        assert.ok(key in FRONT_STRINGS.fr, `${file}: clé fr manquante ${key}`);
        assert.ok(key in FRONT_STRINGS.en, `${file}: clé en manquante ${key}`);
      }
    }
    assert.match(html, /id="(authLangSeg|adminAuthLangSeg|adminLangChip)"/);
  }
});

// Alignement maquette : libellé du FAB sans double « + », texte de
// corbeille vide repris de la maquette, mention de la couleur par
// défaut et nouvelles clés de l’éditeur en page dédiée.
test('i18n : alignement maquette (FAB, corbeille vide, éditeur)', () => {
  assert.equal(FRONT_STRINGS.fr['notes.new'], 'Nouvelle note');
  assert.equal(FRONT_STRINGS.en['notes.new'], 'New note');
  assert.doesNotMatch(FRONT_STRINGS.fr['notes.new'], /＋/);
  assert.match(FRONT_STRINGS.fr['trash.empty'], /pendant 30 jours/);
  assert.match(FRONT_STRINGS.en['trash.empty'], /30 days/);
  assert.ok('color.defaultNote' in FRONT_STRINGS.fr);
  assert.ok('color.defaultNote' in FRONT_STRINGS.en);
  assert.ok('notes.totalOne' in FRONT_STRINGS.fr);
  assert.ok('notes.totalOne' in FRONT_STRINGS.en);
  assert.ok('notes.totalOther' in FRONT_STRINGS.fr);
  assert.ok('notes.totalOther' in FRONT_STRINGS.en);
  assert.ok('notes.sharedOne' in FRONT_STRINGS.fr);
  assert.ok('notes.sharedOther' in FRONT_STRINGS.en);
  for (const key of [
    'editor.back', 'editor.historyBtn', 'editor.exportBtn', 'editor.shareBtn',
    'editor.noHistory', 'editor.exported', 'editor.mdLabel',
    'editor.modeEdit', 'editor.modePreview', 'editor.modifiedOn',
  ]) {
    assert.ok(key in FRONT_STRINGS.fr, `clé fr manquante: ${key}`);
    assert.ok(key in FRONT_STRINGS.en, `clé en manquante: ${key}`);
  }
});

// --- Régressions i18n : chaînes françaises codées en dur et re-rendu ---

/**
 * Extrait les littéraux de chaîne d’un fichier JS, en ignorant les
 * commentaires (les commentaires du code sont en français, c’est
 * normal). Gère '...', "..." et `...` avec échappements. Les
 * littéraux d’expression régulière du code ne contiennent ni
 * guillemet ni séquence de commentaire, donc le scan reste fiable.
 */
function extractStringLiterals(source) {
  const literals = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      i = end === -1 ? source.length : end;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      let value = '';
      while (j < source.length) {
        if (source[j] === '\\') { value += source.slice(j, j + 2); j += 2; continue; }
        if (source[j] === ch) break;
        value += source[j];
        j += 1;
      }
      literals.push(value);
      i = j + 1;
      continue;
    }
    i += 1;
  }
  return literals;
}

test('i18n : aucune chaîne française codée en dur hors dictionnaires', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  // Chaînes visibles en français : elles ne doivent vivre que dans les
  // dictionnaires (src/i18n.js, public/i18n.js) ou, pour l’e-mail, dans
  // RESET_EMAIL_STRINGS de mailer.js (exclu ici). Une occurrence dans
  // un autre fichier est une régression (ex. 'Sans titre' dans la
  // corbeille au lieu de t('notes.untitled')).
  const bannedFrench = [
    'Sans titre', 'Privée', 'Corbeille', 'Déconnexion', 'Mot de passe',
    'Code de récupération', 'Se connecter', 'Créer mon compte', 'Mes notes',
    'Partagées avec moi', 'Partagée par', 'Partagée avec', 'Nouvelle note',
    'Étiquettes', 'Rechercher', 'Aucune note', 'Aucun utilisateur',
    'Aucun destinataire', 'Aucune étiquette', 'Mon compte', 'Enregistrer',
    'Restaurer', 'Supprimer définitivement', 'Mettre à la corbeille',
    'Quitter le partage', 'Épingler', 'Désépingler', 'Enregistrement',
    'Modifications non enregistrées', 'Échec', 'La note est vide',
    'Tapez au moins', 'Retirer', 'Partager avec', 'Filtrer', 'Actualiser',
    'Accès refusé', 'Ce compte', 'Historique des versions', 'Aperçu Markdown',
    'Masquer', 'Version restaurée', 'Supprimée le', 'effacement définitif',
    'La corbeille est vide', 'Les notes supprimées', 'Toutes les étiquettes',
    'Retrouvez vos notes', 'Nouveau mot de passe', 'Mot de passe actuel',
    'Changer le mot de passe', 'Adresse e-mail', 'Exporter', 'Réinitialiser',
    'Réinitialise', 'Bonjour', 'Connectez-vous', 'Invalide', 'introuvable',
    'désactivé', 'caractères maximum', 'Une erreur est survenue', 'Fermer',
    'Copier', 'Continuer', 'Je l’ai noté', 'Votre code', 'Notez ce code',
    'plus jamais affiché', 'Langue', 'Français', 'Utilisateur', 'Créé le',
    'Réactiver', 'Désactiver', 'Nouveau code', 'Mot de passe temporaire',
    'Supprimer', 'Transmettez-le', 'Génère un nouveau code', 'Télécharge',
    'hors corbeille', 'Laissez vide', 'Optionnelle', 'Les autres sessions',
    'Mot de passe changé', 'Adresse e-mail enregistrée', 'Adresse e-mail retirée',
    'Nouveau code généré', 'Étiquette trop longue', 'étiquettes maximum',
    'Rechercher un utilisateur', 'Partage', 'Choisir un nouveau mot de passe',
    'Retour à la connexion', 'Pas encore de compte', 'Déjà un compte',
    'Utiliser mon code', 'Entrez votre', 'Choisissez un nouveau',
    'réinitialisation', 'valable 30 minutes', 'une seule fois', 'À très vite',
    'ne pas y répondre', 'Le bouton ne fonctionne pas', 'Si vous n’êtes pas',
    'votre mot de passe actuel', 'Ce lien expire', 'Clique sur le bouton',
    'Tu as demandé', 'Trop de tentatives', 'Réessayez', 'quelques minutes', 'invalide ou expiré',
    'Demandez-en un nouveau', 'utilisez votre code', 'Seul le propriétaire',
    'Vous êtes déjà propriétaire', 'ne peut pas quitter', 'Format d’export',
    'booléen requis', 'Vous ne pouvez pas', 'propre compte',
    'Nom d’utilisateur', 'Adresse e-mail (optionnel)', 'est déjà utilisée',
    'est déjà pris', 'requis', 'incorrect', 'Contactez un administrateur',
    'Ce compte est désactivé', 'Réinitialise ton', 'Choisis',
    'expire dans 30 minutes', 'ne peut être utilisé',
    'Si vous n’êtes pas à l’origine', 'ignorez cet e-mail', 'reste inchangé',
    'E-mail automatique', 'merci de ne pas y répondre',
    'en ouvrant ce lien', 'Copie ce lien', 'dans ton navigateur',
    'Rôle', 'État',
  ];
  for (const file of [
    '../public/app.js', '../public/admin.js', '../public/markdown.js',
    '../src/server.js', '../src/http.js', '../src/sessions.js', '../src/rate-limit.js',
    '../src/notes.js', '../src/auth.js', '../src/db.js', '../src/migrate.js',
    '../src/seed-admin.js', '../src/mailer.js',
    '../src/routes/auth.js', '../src/routes/admin.js', '../src/routes/notes.js',
    '../src/images.js', '../src/routes/images.js',
  ]) {
    let source = readFileSync(path.join(root, file), 'utf8');
    if (file.endsWith('mailer.js')) {
      // Le dictionnaire de l’e-mail est la seule exception autorisée.
      const start = source.indexOf('const RESET_EMAIL_STRINGS');
      const end = source.indexOf('export function buildResetEmail');
      assert.ok(start !== -1 && end !== -1 && start < end, 'mailer.js: bloc RESET_EMAIL_STRINGS introuvable');
      source = source.slice(0, start) + source.slice(end);
    }
    for (const literal of extractStringLiterals(source)) {
      for (const phrase of bannedFrench) {
        assert.ok(!literal.includes(phrase), `${file}: chaîne française en dur « ${phrase} » dans ${JSON.stringify(literal.slice(0, 100))}`);
      }
    }
  }
});

test('i18n : la bascule de langue re-rend les listes sans attendre le réseau', () => {
  // Cause du badge « Privée » resté en français en prod : les cartes
  // n’étaient re-rendues qu’après le POST de la langue puis le GET des
  // notes. La bascule doit d’abord re-rendre les listes à partir des
  // données déjà chargées, avant tout await.
  const root = path.dirname(fileURLToPath(import.meta.url));
  const appSource = readFileSync(path.join(root, '../public/app.js'), 'utf8');
  const start = appSource.indexOf('async function applyLanguage');
  const end = appSource.indexOf('function bindLanguageSelect', start);
  assert.ok(start !== -1 && end !== -1, 'applyLanguage introuvable dans app.js');
  const body = appSource.slice(start, end);
  for (const render of ['renderNotes()', 'renderTrash()', 'renderVersions()']) {
    assert.ok(body.includes(render), `applyLanguage doit appeler ${render}`);
    assert.ok(body.indexOf(render) < body.indexOf('await'), `${render} doit précéder le premier await de applyLanguage`);
  }
  // Le badge des cartes et le titre des notes sans titre passent par le dictionnaire.
  setFrontLanguage('en');
  assert.equal(frontT('notes.private'), 'Private');
  assert.equal(frontT('notes.untitled'), 'Untitled');
  assert.equal(frontT('trash.deletedOn', { deleted: '2026-12-08', purge: '2027-01-07' }), 'Deleted on 2026-12-08 · permanently erased on 2027-01-07');
  setFrontLanguage('fr');
  assert.equal(frontT('notes.private'), 'Privée');
});

test('i18n : chaque placeholder et aria-label du HTML est traduit', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const ariaAllowlist = new Set(['Logo Notave']); // nom de marque, identique dans les deux langues
  for (const file of ['../public/index.html', '../public/admin.html']) {
    const html = readFileSync(path.join(root, file), 'utf8');
    for (const [, tag] of html.matchAll(/<([a-zA-Z][^>]*?)>/g)) {
      for (const [attr, i18nAttr] of [
        ['aria-label', 'data-i18n-aria-label'],
        ['placeholder', 'data-i18n-placeholder'],
        ['title', 'data-i18n-title'],
      ]) {
        const match = tag.match(new RegExp(`${attr}="([^"]*)"`));
        if (!match) continue;
        if (attr === 'aria-label' && ariaAllowlist.has(match[1])) continue;
        assert.ok(tag.includes(`${i18nAttr}="`), `${file}: <${tag.slice(0, 70)}...> a un ${attr}="${match[1]}" sans ${i18nAttr}`);
        const key = tag.match(new RegExp(`${i18nAttr}="([^"]+)"`))[1];
        assert.ok(key in FRONT_STRINGS.fr, `${file}: clé fr manquante ${key}`);
        assert.ok(key in FRONT_STRINGS.en, `${file}: clé en manquante ${key}`);
      }
    }
    assert.match(html, /<meta name="description"[^>]*data-i18n-content="(app|admin)\.description"/, `${file}: meta description sans data-i18n-content`);
  }
  const i18nSource = readFileSync(path.join(root, '../public/i18n.js'), 'utf8');
  assert.ok(i18nSource.includes('data-i18n-content'), 'applyStaticI18n doit traduire la meta description via data-i18n-content');
  assert.ok(i18nSource.includes('hasStoredLanguage'), 'i18n.js doit exposer hasStoredLanguage');
});

test('i18n : tous les liens de l’écran d’authentification sont traduits', () => {
  // Régression prod du 2026-12-09 : sur la page « Mot de passe oublié »
  // en anglais, le lien « Utiliser mon code de récupération » restait
  // en français parce que setMode() mettait à jour toggleAuth et
  // toggleReset mais jamais toggleRecovery, qui gardait son texte
  // français codé en dur dans le HTML.
  const root = path.dirname(fileURLToPath(import.meta.url));
  const appSource = readFileSync(path.join(root, '../public/app.js'), 'utf8');
  const start = appSource.indexOf('function setMode');
  const end = appSource.indexOf("$('toggleAuth').addEventListener", start);
  assert.ok(start !== -1 && end !== -1, 'setMode introuvable dans app.js');
  const body = appSource.slice(start, end);
  for (const [id, key] of [
    ['toggleAuth', 'auth.toLogin'],
    ['toggleReset', 'auth.forgot'],
    ['toggleRecovery', 'auth.useRecovery'],
  ]) {
    const line = body.split('\n').find((l) => l.includes(`$('${id}').textContent`));
    assert.ok(line && line.includes('t('), `setMode doit réécrire le texte de #${id} via t()`);
    assert.ok(body.includes(key), `setMode doit utiliser la clé ${key} pour #${id}`);
  }
  const html = readFileSync(path.join(root, '../public/index.html'), 'utf8');
  assert.match(html, /id="toggleRecovery"[^>]*data-i18n="auth\.useRecovery"/, '#toggleRecovery doit aussi porter data-i18n="auth.useRecovery"');
  setFrontLanguage('en');
  assert.equal(frontT('auth.useRecovery'), 'Use my recovery code');
  assert.equal(frontT('auth.forgot'), 'Forgot password?');
  assert.equal(frontT('auth.backToLogin'), 'Back to sign-in');
  setFrontLanguage('fr');
  assert.equal(frontT('auth.useRecovery'), 'Utiliser mon code de récupération');
});

test('i18n : les sélecteurs de langue affichent la langue appliquée au chargement', () => {
  // Régression prod du 2026-12-09 : après une déconnexion depuis
  // /admin, l’écran de connexion affichait ses textes en anglais
  // (langue stockée) mais le contrôle sur « Français » : les textes
  // étaient appliqués depuis la langue stockée, sans jamais aligner
  // le contrôle, qui restait sur sa première option. Depuis la refonte
  // Material 3, les contrôles sont des segments FR/EN (plus de
  // <select>) : l’alignement se fait via aria-pressed.
  const root = path.dirname(fileURLToPath(import.meta.url));
  for (const file of ['../public/app.js', '../public/admin.js']) {
    const source = readFileSync(path.join(root, file), 'utf8');
    const helper = source.indexOf('function syncLanguageSelects');
    assert.ok(helper !== -1, `${file}: helper syncLanguageSelects introuvable`);
    assert.ok(source.slice(helper, helper + 600).includes('aria-pressed'), `${file}: syncLanguageSelects doit aligner aria-pressed`);
    // L’alignement doit avoir lieu au chargement, pas seulement dans
    // applyLanguage (appelée uniquement sur changement ou connexion).
    assert.ok(source.includes('syncLanguageSelects(getLanguage())'), `${file}: syncLanguageSelects(getLanguage()) doit être appelé à l’initialisation`);
  }
});

// --- Nouvelles features : couleur, barre Markdown, domaines e-mail ---

test('couleur : normalisation, défaut bordeaux, parité front/serveur', () => {
  assert.equal(normalizeColor('Violet'), 'violet');
  assert.equal(normalizeColor('  brun-cafe '), 'brun-cafe');
  assert.equal(normalizeColor('rose'), 'rose');
  assert.equal(normalizeColor('magenta'), null);
  assert.equal(normalizeColor(''), null);
  assert.equal(normalizeColor(undefined), null);
  assert.equal(userColor({}), 'bordeaux');
  assert.equal(userColor({ color: 'vert' }), 'vert');
  assert.equal(userColor({ color: 'inconnue' }), 'bordeaux');
  // Même liste des deux côtés, même ordre, mêmes hexadécimaux.
  assert.deepEqual(SERVER_COLORS, FRONT_COLORS);
  assert.deepEqual(SERVER_HEX, FRONT_HEX);
  assert.equal(SERVER_DEFAULT_COLOR, FRONT_DEFAULT_COLOR);
  assert.equal(SERVER_DEFAULT_COLOR, 'bordeaux');
  assert.equal(SERVER_COLORS.length, 15);
  assert.equal(FRONT_HEX.bordeaux, '#904a57');
  assert.equal(FRONT_HEX.indigo, '#4353a8');
  // Les 5 couleurs pastel ajoutées par la refonte Material 3.
  assert.deepEqual(SERVER_COLORS.slice(10), ['lavande', 'dragee', 'nuage', 'menthe', 'peche']);
  assert.equal(SERVER_HEX.lavande, '#7763a3');
  assert.equal(SERVER_HEX.peche, '#9c5f2c');
  assert.equal(frontNormalizeColor('BLEU'), 'bleu');
  assert.equal(frontNormalizeColor('xx'), null);
  // Chaque couleur a un nom traduit des deux côtés.
  for (const color of SERVER_COLORS) {
    assert.ok(`color.${color}` in FRONT_STRINGS.fr, `nom fr manquant: ${color}`);
    assert.ok(`color.${color}` in FRONT_STRINGS.en, `nom en manquant: ${color}`);
  }
  assert.equal(serverT('fr', 'error.colorInvalid'), 'Couleur invalide.');
  assert.equal(serverT('en', 'error.colorInvalid'), 'Invalid color.');
});

// Noms créatifs exacts du prototype (refonte Material 3), dans les
// deux langues : ce sont ces noms qui s’affichent dans les paramètres.
// Garde-fou contre un retour d’anciens noms génériques (« Bleu
// Pétrole », « Gris Ardoise »…) dans le dictionnaire.
test('couleur : noms créatifs exacts du prototype, fr et en', () => {
  const expectedFr = {
    bordeaux: 'Bordeaux Fedora', violet: 'Violet Améthyste', bleu: 'Bleu Aurora',
    vert: 'Vert Sous-bois', orange: 'Orange Braise', turquoise: 'Turquoise Lagune',
    rose: 'Rose Ruban', dore: 'Doré Champagne', indigo: 'Indigo Encre',
    'brun-cafe': 'Brun Moka', lavande: 'Lavande Brume', dragee: 'Rose Dragée',
    nuage: 'Bleu Nuage', menthe: 'Vert Menthe', peche: 'Pêche Veloutée',
  };
  const expectedEn = {
    bordeaux: 'Fedora Burgundy', violet: 'Amethyst Violet', bleu: 'Aurora Blue',
    vert: 'Forest Green', orange: 'Ember Orange', turquoise: 'Lagoon Turquoise',
    rose: 'Ribbon Pink', dore: 'Champagne Gold', indigo: 'Ink Indigo',
    'brun-cafe': 'Mocha Brown', lavande: 'Mist Lavender', dragee: 'Dragée Pink',
    nuage: 'Cloud Blue', menthe: 'Mint Green', peche: 'Velvet Peach',
  };
  assert.deepEqual(
    Object.fromEntries(SERVER_COLORS.map((color) => [color, FRONT_STRINGS.fr[`color.${color}`]])),
    expectedFr,
  );
  assert.deepEqual(
    Object.fromEntries(SERVER_COLORS.map((color) => [color, FRONT_STRINGS.en[`color.${color}`]])),
    expectedEn,
  );
  for (const value of Object.values(FRONT_STRINGS.fr)) {
    assert.doesNotMatch(value, /Pétrole|Ardoise|Sauge|Poudré|Terracotta|Charbon/);
  }
});

test('couleur : variables CSS définies pour chaque couleur, bordeaux par défaut', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(path.join(root, '../public/styles.css'), 'utf8');
  assert.match(css, /:root\s*\{[^}]*--primary:\s*#904a57/);
  for (const color of SERVER_COLORS) {
    assert.ok(css.includes(`[data-seed="${color}"]`), `règle CSS manquante: ${color}`);
    assert.ok(css.includes(`.swatch-${color}`), `pastille CSS manquante: ${color}`);
  }
  // Les hexadécimaux bordeaux ne doivent plus apparaître qu’en définition
  // de variables (tokens Material 3) ou en fond de pastille du sélecteur.
  const withoutVars = css
    .replace(/:root[^{]*\{[^}]*\}/g, '')
    .replace(/\[data-seed="[a-z-]+"\] \{[^}]*\}/g, '')
    .replace(/\.swatch-[a-z-]+\s*\{[^}]*\}/g, '');
  assert.doesNotMatch(withoutVars, /#904a57|#7a1f35|#fff8f7|#1a1113/);
  // Pas de coche sur les cases de couleur (la sélection se voit par le fond).
  assert.doesNotMatch(css, /\.swatch[^{]*::after/);
});

test('alignement maquette : CSS sans reste de l’ancien design, FAB global, avatar centré', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(path.join(root, '../public/styles.css'), 'utf8');
  // Plus aucun dégradé aurora ni bande de l’ancien design.
  assert.doesNotMatch(css, /linear-gradient/);
  assert.doesNotMatch(css, /\.auth::before/);
  assert.doesNotMatch(css, /aurora/);
  // Avatar centré (la lettre ne déborde plus du cercle).
  assert.match(css, /\.avatar\s*\{[^}]*display:\s*inline-flex/);
  assert.match(css, /\.avatar\s*\{[^}]*align-items:\s*center/);
  assert.match(css, /\.avatar\s*\{[^}]*justify-content:\s*center/);
  // Barre haute masquée sur l’écran de connexion (maquette).
  assert.match(css, /\.app-shell:not\(\.authed\)\s*\.topbar/);
  // FAB global : plus de classe fab-on, repli au défilement.
  assert.doesNotMatch(css, /fab-on/);
  assert.match(css, /\.app-shell\.authed\s*\.fab-floating/);
  assert.match(css, /\.fab-floating\.fab-hidden/);
  // Pastilles de couleur : pastille + nom sur une ligne, mention en
  // seconde ligne, sans coche.
  assert.match(css, /\.swatch-name\s*\{[^}]*white-space:\s*nowrap/);
  assert.match(css, /\.swatch-sub/);
  assert.doesNotMatch(css, /\.swatch-pastel/);
  // Barre Markdown : conteneur bordé, libellé, état actif visible.
  assert.match(css, /\.md-toolbar\s*\{[^}]*border:/);
  assert.match(css, /\.md-label/);
  assert.match(css, /\.md-btn\[aria-pressed="true"\]/);
  // Éditeur en page dédiée : en-tête et carte.
  assert.match(css, /\.editor-head/);
  assert.match(css, /\.editor-card/);
  assert.match(css, /\.view-subtitle/);
  assert.match(css, /\.auth-lang-seg/);
});

test('domaines e-mail : liste exacte du prototype, suggestions et complétion', () => {
  assert.deepEqual(EMAIL_DOMAINS, [
    'gmail.com', 'icloud.com', 'outlook.com', 'outlook.fr',
    'hotmail.com', 'hotmail.fr', 'yahoo.com', 'yahoo.fr',
    'proton.me', 'protonmail.com', 'free.fr', 'orange.fr',
    'bbox.fr', 'laposte.net',
  ]);
  assert.equal(suggestEmailDomains('vous@').length, 14);
  assert.deepEqual(suggestEmailDomains('vous@g'), ['gmail.com']);
  assert.deepEqual(suggestEmailDomains('vous@out'), ['outlook.com', 'outlook.fr']);
  assert.deepEqual(suggestEmailDomains('vous@proton'), ['proton.me', 'protonmail.com']);
  // Pas de suggestion sans @, sans partie locale, ou domaine déjà complet.
  assert.deepEqual(suggestEmailDomains('vous'), []);
  assert.deepEqual(suggestEmailDomains('@gmail.com'), []);
  assert.deepEqual(suggestEmailDomains('vous@'), suggestEmailDomains('vous@'));
  assert.deepEqual(suggestEmailDomains('vous@gmail.com'), []);
  assert.deepEqual(suggestEmailDomains('vous@zzz'), []);
  assert.deepEqual(suggestEmailDomains(''), []);
  assert.equal(completeEmailDomain('vous@gm', 'gmail.com'), 'vous@gmail.com');
  assert.equal(completeEmailDomain('marie.durand@out', 'outlook.fr'), 'marie.durand@outlook.fr');
  assert.equal(isCompleteEmail('marie.durand@gmail.com'), true);
  assert.equal(isCompleteEmail('marie@'), false);
  assert.equal(isCompleteEmail('marie@gmail'), false);
  assert.equal(isCompleteEmail('marie'), false);
});

const MD_PH = {
  bold: 'texte en gras', italic: 'texte en italique', strike: 'texte barré',
  title: 'Titre', code: 'code', linkText: 'texte du lien', linkUrl: 'https://',
};

test('barre Markdown : enveloppe la sélection ou insère un texte à remplacer', () => {
  let r = applyMarkdownAction('Bonjour monde', 8, 13, 'bold', MD_PH);
  assert.equal(r.text, 'Bonjour **monde**');
  assert.deepEqual([r.selectionStart, r.selectionEnd], [10, 15]);
  r = applyMarkdownAction('Bonjour ', 8, 8, 'bold', MD_PH);
  assert.equal(r.text, 'Bonjour **texte en gras**');
  assert.equal(r.text.slice(r.selectionStart, r.selectionEnd), 'texte en gras');
  r = applyMarkdownAction('abc', 3, 3, 'italic', MD_PH);
  assert.equal(r.text, 'abc*texte en italique*');
  r = applyMarkdownAction('abc', 3, 3, 'strike', MD_PH);
  assert.equal(r.text, 'abc~~texte barré~~');
  r = applyMarkdownAction('abc', 3, 3, 'code', MD_PH);
  assert.equal(r.text, 'abc`code`');
  assert.equal(r.text.slice(r.selectionStart, r.selectionEnd), 'code');
  // Action inconnue : texte inchangé.
  r = applyMarkdownAction('abc', 1, 2, 'inconnue', MD_PH);
  assert.equal(r.text, 'abc');
  assert.deepEqual([r.selectionStart, r.selectionEnd], [1, 2]);
});

test('barre Markdown : titres, listes, tâches et citation ligne par ligne', () => {
  let r = applyMarkdownAction('Titre\nCorps', 0, 0, 'h1', MD_PH);
  assert.equal(r.text, '# Titre\nCorps');
  r = applyMarkdownAction('# Ancien\nCorps', 0, 0, 'h2', MD_PH);
  assert.equal(r.text, '## Ancien\nCorps');
  r = applyMarkdownAction('', 0, 0, 'h3', MD_PH);
  assert.equal(r.text, '### Titre');
  r = applyMarkdownAction('a\nb\nc', 0, 5, 'ul', MD_PH);
  assert.equal(r.text, '- a\n- b\n- c');
  r = applyMarkdownAction('- a\n- b', 0, 7, 'ol', MD_PH);
  assert.equal(r.text, '1. a\n2. b');
  r = applyMarkdownAction('1. a\n2. b', 0, 9, 'task', MD_PH);
  assert.equal(r.text, '- [ ] a\n- [ ] b');
  r = applyMarkdownAction('', 0, 0, 'task', MD_PH);
  assert.equal(r.text, '- [ ] ');
  r = applyMarkdownAction('Une phrase', 0, 10, 'quote', MD_PH);
  assert.equal(r.text, '> Une phrase');
  r = applyMarkdownAction('> Déjà cité', 0, 12, 'quote', MD_PH);
  assert.equal(r.text, '> Déjà cité');
});

test('barre Markdown : lien (trois cas), bloc de code et séparateur', () => {
  // Sélection = URL : le texte du lien est sélectionné.
  let r = applyMarkdownAction('Voir https://exemple.fr', 5, 23, 'link', MD_PH);
  assert.equal(r.text, 'Voir [texte du lien](https://exemple.fr)');
  assert.equal(r.text.slice(r.selectionStart, r.selectionEnd), 'texte du lien');
  // Sélection = texte : l’URL est sélectionnée.
  r = applyMarkdownAction('Voir ce site', 5, 12, 'link', MD_PH);
  assert.equal(r.text, 'Voir [ce site](https://)');
  assert.equal(r.text.slice(r.selectionStart, r.selectionEnd), 'https://');
  // Sans sélection : le texte du lien est sélectionné.
  r = applyMarkdownAction('Voir ', 5, 5, 'link', MD_PH);
  assert.equal(r.text, 'Voir [texte du lien](https://)');
  assert.equal(r.text.slice(r.selectionStart, r.selectionEnd), 'texte du lien');
  // Bloc de code : sélection enveloppée, sinon placeholder sélectionné.
  r = applyMarkdownAction('x = 1', 0, 5, 'codeblock', MD_PH);
  assert.equal(r.text, '```\nx = 1\n```');
  r = applyMarkdownAction('', 0, 0, 'codeblock', MD_PH);
  assert.equal(r.text, '```\ncode\n```');
  assert.equal(r.text.slice(r.selectionStart, r.selectionEnd), 'code');
  // Séparateur : saut de ligne ajouté hors début de ligne.
  r = applyMarkdownAction('Ligne', 5, 5, 'hr', MD_PH);
  assert.equal(r.text, 'Ligne\n---\n\n');
  r = applyMarkdownAction('Ligne\n', 6, 6, 'hr', MD_PH);
  assert.equal(r.text, 'Ligne\n---\n\n');
});

test('barre Markdown : état actif des boutons selon curseur et sélection', () => {
  // Sélection enveloppée : gras actif, italique non (le gras prime).
  let s = markdownActionStates('Bonjour **monde**', 10, 15);
  assert.equal(s.bold, true);
  assert.equal(s.italic, false);
  assert.equal(s.strike, false);
  s = markdownActionStates('Bonjour *monde*', 9, 14);
  assert.equal(s.italic, true);
  assert.equal(s.bold, false);
  s = markdownActionStates('a ~~barré~~ b', 4, 9);
  assert.equal(s.strike, true);
  s = markdownActionStates('du `code` ici', 4, 8);
  assert.equal(s.code, true);
  // Curseur seul entre les marqueurs : actif aussi.
  s = markdownActionStates('**gras**', 4, 4);
  assert.equal(s.bold, true);
  s = markdownActionStates('**gras**', 8, 8);
  assert.equal(s.bold, false);
  // Préfixes de ligne : titre, listes, tâche, citation.
  s = markdownActionStates('## Titre\nCorps', 2, 2);
  assert.equal(s.h2, true);
  assert.equal(s.h1, false);
  s = markdownActionStates('- [ ] tâche', 5, 5);
  assert.equal(s.task, true);
  assert.equal(s.ul, false);
  s = markdownActionStates('- puce', 2, 2);
  assert.equal(s.ul, true);
  s = markdownActionStates('1. premier', 3, 3);
  assert.equal(s.ol, true);
  s = markdownActionStates('> citation', 3, 3);
  assert.equal(s.quote, true);
  s = markdownActionStates('texte brut', 3, 3);
  assert.deepEqual(
    Object.values(s).filter(Boolean), [],
  );
});

test('barre Markdown : un titre n’active pas « liste numérotée »', () => {
  const s = markdownActionStates('# Batterie Golf 3 (1995)', 5, 5);
  assert.equal(s.h1, true);
  assert.equal(s.ol, false);
  assert.equal(s.ul, false);
  const s2 = markdownActionStates('1. premier', 3, 3);
  assert.equal(s2.ol, true);
  assert.equal(s2.h1, false);
});

test('barre Markdown : un format de ligne remplace l’ancien, sans empiler', () => {
  let r = applyMarkdownAction('# Titre', 0, 7, 'ol', MD_PH);
  assert.equal(r.text, '1. Titre');
  r = applyMarkdownAction('- item', 0, 6, 'h1', MD_PH);
  assert.equal(r.text, '# item');
  r = applyMarkdownAction('1. item', 0, 7, 'h1', MD_PH);
  assert.equal(r.text, '# item');
  r = applyMarkdownAction('> cité', 0, 6, 'ul', MD_PH);
  assert.equal(r.text, '- cité');
});

import { describeUserAgent } from '../src/user-agent.js';

test('sessions : description lisible du User-Agent, FR/EN', () => {
  const chromeWin = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  assert.equal(describeUserAgent(chromeWin, 'fr'), 'Chrome sur Windows');
  assert.equal(describeUserAgent(chromeWin, 'en'), 'Chrome on Windows');
  const safariIos = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
  assert.equal(describeUserAgent(safariIos, 'fr'), 'Safari sur iOS');
  const firefoxLinux = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
  assert.equal(describeUserAgent(firefoxLinux, 'en'), 'Firefox on Linux');
  assert.equal(describeUserAgent('UnAgentBizarre/1.0', 'fr'), 'Navigateur inconnu sur Appareil inconnu');
  assert.equal(describeUserAgent('UnAgentBizarre/1.0', 'en'), 'Unknown browser on Unknown device');
  assert.equal(describeUserAgent(null, 'fr'), null);
  assert.equal(describeUserAgent('', 'fr'), null);
});

test('interface : barre Markdown, couleur et autocomplétion servies', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const html = readFileSync(path.join(root, '../public/index.html'), 'utf8');
  assert.match(html, /id="mdToolbar"/);
  for (const action of ['bold', 'italic', 'strike', 'h1', 'h2', 'h3', 'ul', 'ol', 'task', 'link', 'code', 'codeblock', 'quote', 'hr']) {
    assert.ok(html.includes(`data-md="${action}"`), `bouton Markdown manquant: ${action}`);
  }
  assert.match(html, /id="colorSwatches"/);
  assert.match(html, /data-i18n="account\.color"/);
  assert.match(html, /id="emailSuggest"/);
  assert.match(html, /id="accountEmailSuggest"/);
  assert.match(html, /data-i18n="editor\.shareAddPerson"/);
  assert.match(html, /data-i18n="nav\.notes"/);
  assert.match(html, /data-i18n="settings\.theme"/);
  assert.match(html, /id="langChip"/);
  assert.doesNotMatch(html, /datalist/);
  // Alignement maquette : éditeur en page dédiée (pas une modale),
  // bascule Édition/Aperçu, en-tête avec retour et actions, segment
  // de langue en bas de la carte de connexion (pas de sélecteur natif).
  assert.match(html, /id="view-editor"/);
  assert.doesNotMatch(html, /<dialog id="editor"/);
  assert.match(html, /id="modeSeg"/);
  assert.match(html, /id="backEditor"/);
  assert.match(html, /id="historyBtn"/);
  assert.match(html, /id="exportNoteBtn"/);
  assert.match(html, /id="shareBtn"/);
  assert.match(html, /id="authLangSeg"/);
  assert.match(html, /id="notesSubtitle"/);
  assert.doesNotMatch(html, /authLanguageSelect/);
  assert.doesNotMatch(html, /<select/);
  const app = readFileSync(path.join(root, '../public/app.js'), 'utf8');
  assert.match(app, /applyMarkdownAction/);
  assert.match(app, /\/api\/auth\/color/);
  assert.match(app, /attachDomainAutocomplete/);
  assert.match(app, /renderColorSwatches/);
  assert.match(app, /editor\.shareByEmail/);
  assert.match(app, /editor\.shareEmailNeutral/);
  // FAB global (maquette) : plus de classe fab-on, repli au défilement.
  assert.doesNotMatch(app, /fab-on/);
  assert.match(app, /fab-hidden/);
  assert.match(app, /closeEditorPage/);
  assert.match(app, /updateMdToolbarState/);
  assert.match(app, /markdownActionStates/);
  assert.match(app, /swatch-sub/);
  // Admin : même palette et même langue que l’appli, sans aurora.
  const adminHtml = readFileSync(path.join(root, '../public/admin.html'), 'utf8');
  assert.match(adminHtml, /id="adminLangChip"/);
  assert.match(adminHtml, /id="adminAuthLangSeg"/);
  assert.doesNotMatch(adminHtml, /aurora/);
  assert.doesNotMatch(adminHtml, /glass/);
  assert.doesNotMatch(adminHtml, /<select/);
  const adminJs = readFileSync(path.join(root, '../public/admin.js'), 'utf8');
  assert.match(adminJs, /applyColor/);
  assert.match(adminJs, /applyTheme/);
});

// Page admin : intégrée dans la coquille Material 3 comme les autres
// écrans (maquettes) — rail bureau, barre basse mobile, même barre
// haute, même fond — plus d’en-tête séparée. Actions conservées.
test('admin : coquille Material 3, rail et ancrage profond', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const adminHtml = readFileSync(path.join(root, '../public/admin.html'), 'utf8');
  assert.match(adminHtml, /id="adminShell"/);
  assert.match(adminHtml, /class="app-shell"/);
  assert.match(adminHtml, /class="rail"/);
  assert.match(adminHtml, /class="nav-bar"/);
  assert.match(adminHtml, /class="topbar"/);
  // Mêmes destinations que le rail de l’appli, avec ancrage profond.
  for (const view of ['notes', 'shared', 'trash', 'settings']) {
    assert.ok(adminHtml.includes(`href="/#${view}"`), `lien rail manquant: ${view}`);
  }
  assert.match(adminHtml, /href="\/admin"/);
  assert.match(adminHtml, /id="railAvatar"/);
  // Plus d’ancienne en-tête séparée ni de boîte de session.
  assert.doesNotMatch(adminHtml, /admin-topbar/);
  assert.doesNotMatch(adminHtml, /sessionBox/);
  assert.doesNotMatch(adminHtml, /currentUser/);
  assert.doesNotMatch(adminHtml, /admin\.myNotes/);
  // Contenu conservé : stats, filtre, cartes, dialogue de secret.
  assert.match(adminHtml, /id="adminView"/);
  assert.match(adminHtml, /id="usersList"/);
  assert.match(adminHtml, /id="noUsers"/);
  assert.match(adminHtml, /class="mini-search"/);
  assert.match(adminHtml, /admin\.searchPlaceholder/);
  assert.match(adminHtml, /admin\.noResults/);
  assert.match(adminHtml, /id="secretDialog"/);
  // Présentation en lignes-cartes (maquette), plus de tableau.
  assert.doesNotMatch(adminHtml, /<table/);
  assert.doesNotMatch(adminHtml, /usersBody/);
  assert.doesNotMatch(adminHtml, /table-wrap/);
  const adminJs = readFileSync(path.join(root, '../public/admin.js'), 'utf8');
  assert.match(adminJs, /admin-row/);
  assert.match(adminJs, /role-badge/);
  assert.match(adminJs, /admin\.memberSince/);
  assert.match(adminJs, /admin\.notesLabel/);
  assert.match(adminJs, /admin\.sharesLabel/);
  // Recherche insensible aux accents sur nom + e-mail.
  assert.match(adminJs, /normalize\('NFD'\)/);
  // Actions conservées, dans l’ordre de la maquette.
  for (const key of ['admin.promote', 'admin.disable', 'admin.newRecovery', 'admin.tempPassword', 'admin.resetEmail', 'admin.delete']) {
    assert.ok(adminJs.includes(key), `action manquante: ${key}`);
  }
  assert.match(adminJs, /adminShell/);
  assert.match(adminJs, /classList\.add\('authed'\)/);
  assert.match(adminJs, /railAvatar/);
  // Ancrage profond côté appli : la vue se rouvre depuis le hash.
  const app = readFileSync(path.join(root, '../public/app.js'), 'utf8');
  assert.match(app, /location\.hash/);
  assert.match(app, /history\.replaceState/);
});

// Admin : présentation en lignes-cartes (maquette) — statistiques,
// recherche en pilule, cartes par compte avec compteurs et badge.
test('admin : lignes-cartes de la maquette, pas de tableau', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(path.join(root, '../public/styles.css'), 'utf8');
  assert.doesNotMatch(css, /\.table-wrap/);
  assert.doesNotMatch(css, /^\s*table\s*\{/m);
  assert.match(css, /\.admin-list\s*\{[^}]*flex-direction:\s*column/);
  assert.match(css, /\.admin-row\s*\{[^}]*border-radius:\s*20px/);
  assert.match(css, /\.admin-row\s*\{[^}]*surface-container-lowest/);
  assert.match(css, /\.mini-search\s*\{[^}]*border-radius:\s*999px/);
  assert.match(css, /\.mini-search\s*\{[^}]*height:\s*48px/);
  assert.match(css, /\.role-badge\.admin\s*\{[^}]*primary-container/);
  assert.match(css, /\.btn\.outlined/);
  assert.match(css, /\.btn:disabled\s*\{[^}]*opacity:\s*\.45/);
  // Statistiques de la maquette : chiffre 1,6 rem, fond lowest.
  assert.match(css, /\.stat-card\s*\{[^}]*surface-container-lowest/);
  assert.match(css, /\.stat-card \.stat-value\s*\{[^}]*font-size:\s*1\.6rem/);
  // Chaînes de la maquette : badge « Administrateur », recherche.
  assert.equal(FRONT_STRINGS.fr['admin.roleAdmin'], 'Administrateur');
  assert.equal(FRONT_STRINGS.en['admin.roleAdmin'], 'Administrator');
  assert.equal(FRONT_STRINGS.fr['admin.searchPlaceholder'], 'Rechercher un utilisateur…');
  assert.equal(FRONT_STRINGS.en['admin.searchPlaceholder'], 'Search for a user…');
  assert.equal(FRONT_STRINGS.fr['admin.you'], 'Vous');
});

// Dialogue de partage (maquette) : à l’ouverture, on ne voit que le
// titre et le champ de recherche — la ligne d’explication et la
// section des destinataires sont masquées par défaut et ne
// réapparaissent qu’à la frappe ou quand un partage existe ; la
// mention « Aucun destinataire » n’est injectée que si la section
// est visible ; l’indice « 2 caractères » n’apparaît qu’après le
// premier caractère saisi.
test('partage : lignes masquées par défaut, visibles à la frappe', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const html = readFileSync(path.join(root, '../public/index.html'), 'utf8');
  assert.match(html, /id="shareModeText" class="share-mode-text hidden"/);
  assert.match(html, /id="sharedWithTitle" class="share-recipients-title hidden"/);
  assert.match(html, /id="sharedWith" class="chips hidden"/);
  assert.match(html, /data-i18n="editor\.sharedWithTitle"/);
  const css = readFileSync(path.join(root, '../public/styles.css'), 'utf8');
  assert.match(css, /\.share-recipients-title\s*\{/);
  const app = readFileSync(path.join(root, '../public/app.js'), 'utf8');
  assert.match(app, /function updateShareVisibility\(\)/);
  assert.match(app, /\$\('shareModeText'\)\.classList\.toggle\('hidden', !typed\)/);
  assert.match(app, /\$\('sharedWithTitle'\)\.classList\.toggle\('hidden', !showRecipients\)/);
  assert.match(app, /\$\('sharedWith'\)\.classList\.toggle\('hidden', !showRecipients\)/);
  assert.match(app, /const typed = \$\('shareUsername'\)\.value\.trim\(\)\.length > 0/);
  assert.match(app, /const showRecipients = typed \|\| hasRecipients/);
  assert.match(app, /if \(!editing\?\.sharedWith\?\.length && !box\.classList\.contains\('hidden'\)\) box\.textContent = t\('editor\.noRecipients'\)/);
  assert.ok(app.match(/updateShareVisibility\(\)/g).length >= 3, 'updateShareVisibility doit être appelée (rendu + frappe)');
  assert.match(app, /if \(query\.length === 1\) box\.textContent = t\('editor\.shareMinChars'\)/);
  // La frappe ne rappelle que updateShareVisibility() : c’est elle qui
  // doit injecter « Aucun destinataire » quand la section devient
  // visible sans destinataire — sinon la section visible reste vide.
  assert.match(app, /if \(showRecipients && !hasRecipients\) \$\('sharedWith'\)\.textContent = t\('editor\.noRecipients'\)/);
  // La recherche est différée : les résultats précédents sont effacés
  // dès la frappe (saisie ≥ 2 caractères), pour que l’indice
  // « 2 caractères » de la frappe à 1 caractère ne reste pas visible
  // pendant l’attente de la recherche.
  assert.match(app, /\$\('shareResults'\)\.replaceChildren\(\);\n  shareSearchTimer = setTimeout/);
  assert.equal(FRONT_STRINGS.fr['editor.sharedWithTitle'], 'Déjà partagée avec');
  assert.equal(FRONT_STRINGS.en['editor.sharedWithTitle'], 'Already shared with');
});

// Coquille : les libellés du rail tiennent dans la barre étroite
// (88 px) — « Paramètres » ne déborde plus, il se replie.
test('coquille : libellés du rail tiennent dans la barre étroite', () => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  const css = readFileSync(path.join(root, '../public/styles.css'), 'utf8');
  assert.match(css, /\.rail-nav\s*\{[^}]*padding:\s*4px 4px/);
  assert.match(css, /\.rail-nav > span:last-child\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.doesNotMatch(css, /admin-topbar/);
  // L’avatar du rail admin est un lien : pas de soulignement.
  assert.match(css, /\.avatar\s*\{[^}]*text-decoration:\s*none/);
});

import {
  sniffImageType, cleanImageFilename, cleanAltText, imageMarkdownRef,
  imageRefIds, stripImageRefs, replaceImageAlt, MAX_IMAGE_BYTES,
} from '../src/images.js';
import { parseImageRefs } from '../public/markdown.js';

// Signatures minimales des formats acceptés (magic bytes + remplissage).
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32),
]);
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
const GIF_BYTES = Buffer.concat([Buffer.from('GIF89a', 'latin1'), Buffer.alloc(32)]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'latin1'), Buffer.alloc(4), Buffer.from('WEBP', 'latin1'), Buffer.alloc(16),
]);

test('images : type détecté par les magic bytes, jamais par le nom', () => {
  assert.equal(sniffImageType(PNG_BYTES), 'image/png');
  assert.equal(sniffImageType(JPEG_BYTES), 'image/jpeg');
  assert.equal(sniffImageType(GIF_BYTES), 'image/gif');
  assert.equal(sniffImageType(WEBP_BYTES), 'image/webp');
  // Fichiers déguisés : HTML, SVG (script possible), exécutable, texte.
  assert.equal(sniffImageType(Buffer.from('<!doctype html><script>alert(1)</script>')), null);
  assert.equal(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(sniffImageType(Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(64)])), null);
  assert.equal(sniffImageType(Buffer.from('RIFFxxxxAVI ')), null); // RIFF mais pas WebP
  assert.equal(sniffImageType(Buffer.alloc(0)), null);
  assert.equal(sniffImageType('pas un buffer'), null);
  assert.equal(MAX_IMAGE_BYTES, 10 * 1024 * 1024);
});

test('images : nom de fichier et texte alternatif nettoyés', () => {
  assert.equal(cleanImageFilename('../../etc/passwd.png'), 'passwd.png');
  assert.equal(cleanImageFilename('C:\\photos\\chat "mignon".jpg'), 'chat mignon.jpg');
  assert.equal(cleanImageFilename(''), '');
  assert.equal(cleanImageFilename(undefined), '');
  assert.equal(cleanAltText('  Un   chat\n[très] mignon '), 'Un chat très mignon');
  assert.equal(cleanAltText(undefined), '');
  assert.throws(() => cleanAltText('x'.repeat(501)), /500/);
  assert.throws(() => cleanAltText(42), /invalide/);
});

test('images : références Markdown, retrait et légende', () => {
  assert.equal(imageMarkdownRef({ id: 7, altText: 'Chat' }), '![Chat](notave-image:7)');
  const body = 'Intro\n\n![Chat](notave-image:7)\n\nMilieu ![Chien](notave-image:8) fin\n\n![Chat bis](notave-image:7)';
  assert.deepEqual(imageRefIds(body), [7, 8, 7]);
  assert.deepEqual(parseImageRefs(body), [
    { alt: 'Chat', id: 7 }, { alt: 'Chien', id: 8 }, { alt: 'Chat bis', id: 7 },
  ]);
  const stripped = stripImageRefs(body, 7);
  assert.ok(!stripped.includes('notave-image:7'));
  assert.ok(stripped.includes('![Chien](notave-image:8)'));
  assert.ok(!/\n{3,}/.test(stripped));
  assert.equal(
    replaceImageAlt(body, 8, 'Chien roux'),
    body.replace('![Chien](notave-image:8)', '![Chien roux](notave-image:8)'),
  );
  assert.equal(stripImageRefs('sans image', 7), 'sans image');
});

test('markdown : image en figure pleine largeur avec légende, inline, extrait', () => {
  const html = renderMarkdown('Avant\n\n![Batterie installée](notave-image:12)\n\nAprès', { noteId: 34 });
  assert.match(html, /<figure class="note-figure"><img src="\/api\/notes\/34\/images\/12" alt="Batterie installée"/);
  assert.match(html, /<figcaption>Batterie installée<\/figcaption>/);
  const inline = renderMarkdown('Voir ![chat](notave-image:5) ici', { noteId: 9 });
  assert.match(inline, /<img class="note-inline-img" src="\/api\/notes\/9\/images\/5" alt="chat"/);
  // Sans note ouverte, pas d’URL construite : la référence reste du texte.
  assert.doesNotMatch(renderMarkdown('![chat](notave-image:5)'), /<img/);
  // Aucune image distante ni data: URI rendue (pas de pixel de suivi).
  assert.doesNotMatch(renderMarkdown('![x](https://exemple.fr/pixel.png)', { noteId: 9 }), /<img/);
  assert.doesNotMatch(renderMarkdown('![x](data:image/png;base64,AAAA)', { noteId: 9 }), /<img/);
  // Légende échappée : pas d’injection via le texte alternatif.
  const evil = renderMarkdown('![<script>alert(1)</script>](notave-image:5)', { noteId: 9 });
  assert.doesNotMatch(evil, /<script>/);
  assert.equal(plainTextExcerpt('Texte\n\n![Chat](notave-image:7)\n\nSuite'), 'Texte Suite');
});

test('export JSON : images embarquées en base64, Markdown en références', () => {
  const note = {
    id: 1, title: 'Chat', body: '![Chat](notave-image:7)', tags: [], pinned: false,
    relation: 'owner', ownerUsername: 'alice',
    createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-02T00:00:00Z',
    images: [{
      id: 7, filename: 'chat.png', altText: 'Chat', mimeType: 'image/png',
      byteSize: 4, dataBase64: Buffer.from([1, 2, 3, 4]).toString('base64'),
    }],
  };
  const parsed = JSON.parse(buildExport([note], 'json', new Date('2026-12-08T12:00:00Z')));
  assert.equal(parsed.notes[0].images[0].dataBase64, 'AQIDBA==');
  assert.equal(parsed.notes[0].images[0].altText, 'Chat');
  const md = buildExport([note], 'md', new Date('2026-12-08T12:00:00Z'));
  assert.ok(md.includes('![Chat](notave-image:7)'));
  assert.ok(!md.includes('AQIDBA=='));
  // Sans images attachées, le champ reste présent et vide.
  const bare = JSON.parse(buildExport([{ ...note, images: undefined }], 'json'));
  assert.deepEqual(bare.notes[0].images, []);
});

// --- Double authentification TOTP ---
import {
  base32Decode, base32Encode, decryptTotpSecret, encryptTotpSecret,
  generateBackupCodes, generateTotpSecret, totpCodeAt, verifyTotpCode,
} from '../src/totp.js';

test('TOTP : vecteur RFC 6238 (secret ASCII, SHA-1, 6 chiffres)', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  // T=59 s -> compteur 1 -> 94287082 en 8 chiffres, donc 287082.
  assert.equal(totpCodeAt(secret, 1), '287082');
  assert.equal(verifyTotpCode(secret, '287082', 59_000), 1);
  // Fenêtre ±1 pas : accepté à T=89 s (compteur 2), refusé à T=119 s.
  assert.equal(verifyTotpCode(secret, '287082', 89_000), 1);
  assert.equal(verifyTotpCode(secret, '287082', 119_000), null);
  assert.equal(verifyTotpCode(secret, '000000', 59_000), null);
  assert.equal(verifyTotpCode(secret, 'abcdef', 59_000), null);
});

test('TOTP : secret chiffré au repos, jamais en clair, clé requise', () => {
  const secret = generateTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.deepEqual(base32Decode(secret).length, 20);
  const previous = process.env.TOTP_ENCRYPTION_KEY;
  delete process.env.TOTP_ENCRYPTION_KEY;
  assert.throws(() => encryptTotpSecret(secret), /pas configurée/);
  process.env.TOTP_ENCRYPTION_KEY = 'cle-de-test-totp-notave-0123456789';
  try {
    const stored = encryptTotpSecret(secret);
    assert.match(stored, /^v1:/);
    assert.ok(!stored.includes(secret));
    assert.equal(decryptTotpSecret(stored), secret);
    process.env.TOTP_ENCRYPTION_KEY = 'autre-cle-de-test-0123456789abcd';
    assert.throws(() => decryptTotpSecret(stored), /pas configurée/);
  } finally {
    if (previous === undefined) delete process.env.TOTP_ENCRYPTION_KEY;
    else process.env.TOTP_ENCRYPTION_KEY = previous;
  }
});

test('TOTP : 8 codes de secours lisibles et distincts', () => {
  const codes = generateBackupCodes();
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, 8);
  for (const code of codes) assert.match(code, /^[A-Z2-9]{5}(-[A-Z2-9]{5}){3}$/);
});
