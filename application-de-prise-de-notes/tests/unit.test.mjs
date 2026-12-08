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
  assert.equal(mail.subject, 'Réinitialise ton mot de passe — Notave');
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

import { resolveHost } from '../src/config.js';
import { foldText, matchesSearch, normalizeTag, cleanNote, buildExport } from '../src/notes.js';
import { renderMarkdown } from '../public/markdown.js';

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
    'error.emailTaken', 'error.usernameTaken', 'error.invalidCredentials', 'error.accountDisabled',
    'error.recoveryInvalid', 'error.routeNotFound', 'error.pageNotFound', 'error.internal',
    'error.tooManyAttempts', 'error.requestTooLarge', 'error.jsonInvalid', 'error.loginRequired',
    'error.adminOnly', 'error.resetTokenInvalid', 'error.currentPasswordWrong', 'error.passwordWrong',
    'error.titleInvalid', 'error.bodyInvalid', 'error.pinInvalid', 'error.tagInvalid',
    'error.tagsInvalid', 'error.tagsTooMany', 'error.noteEmpty', 'error.noteNotFound',
    'error.versionNotFound', 'error.trashNoteNotFound', 'error.onlyOwnerPin', 'error.onlyOwnerDelete',
    'error.onlyOwnerShare', 'error.onlyOwnerUnshare', 'error.alreadyOwner', 'error.userNotFound',
    'error.ownerCannotLeave', 'error.exportFormatInvalid', 'error.disabledBooleanRequired',
    'error.cannotDisableSelf', 'error.cannotDeleteSelf', 'error.languageInvalid',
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
  assert.equal(mail.subject, 'Reset your password — Notave');
  assert.match(mail.preheader, /30 minutes/);
  assert.match(mail.text, /Hello alice,/);
  assert.ok(mail.text.includes(url));
  assert.match(mail.text, /expires in 30 minutes/);
  assert.match(mail.text, /If you didn’t request this/);
  assert.match(mail.html, />Choose a new password<\/a>/);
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
  // « Admin », « Notes », « Actions », format du code de récupération).
  const identicalAllowed = new Set([
    'app.admin', 'auth.recoveryPlaceholder', 'admin.title', 'admin.heading',
    'admin.colNotes', 'admin.colActions', 'admin.roleAdmin',
  ]);
  for (const key of frKeys) {
    if (!identicalAllowed.has(key)) assert.notEqual(FRONT_STRINGS.en[key], FRONT_STRINGS.fr[key], key);
  }
});

test('i18n front : t() en anglais, sans chaîne française', () => {
  setFrontLanguage('en');
  assert.equal(frontT('auth.loginTitle'), 'Sign in');
  assert.equal(frontT('notes.trash'), 'Trash');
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
    for (const attr of ['data-i18n', 'data-i18n-placeholder', 'data-i18n-title', 'data-i18n-aria-label', 'data-i18n-html']) {
      for (const match of html.matchAll(new RegExp(`${attr}="([^"]+)"`, 'g'))) {
        const key = match[1];
        assert.ok(key in FRONT_STRINGS.fr, `${file}: clé fr manquante ${key}`);
        assert.ok(key in FRONT_STRINGS.en, `${file}: clé en manquante ${key}`);
      }
    }
    assert.match(html, /id="(auth)?[Ll]anguageSelect"/);
  }
});
