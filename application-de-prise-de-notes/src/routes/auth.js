/**
 * Routes /api/auth/* : inscription, connexion, déconnexion,
 * changement de mot de passe/e-mail, code de récupération et
 * réinitialisation (par code ou par lien e-mail).
 *
 * Principes : réponses neutres quand révéler l’existence d’un compte
 * serait une fuite (forgot-password), invalidation des sessions après
 * tout changement de mot de passe, code de récupération affiché une
 * seule fois puis stocké haché.
 */
import { randomBytes } from 'node:crypto';
import { pool, query } from '../db.js';
import {
  HttpError, cleanEmail, cleanPassword, cleanUsername, generateRecoveryCode,
  hashSecret, normalizeRecoveryCode, tokenHash, verifySecret, DUMMY_SECRET_HASH,
} from '../auth.js';
import { sendPasswordResetEmail, smtpConfigured } from '../mailer.js';
import { readJson, sendJson, sessionToken, sessionCookie, appendSetCookie } from '../http.js';
import { checkAuthRate, recordAuthFailure, clearAuthFailures, forgotAllowed, checkRegisterRate, checkResetTokenRate } from '../rate-limit.js';
import { createSession, requireUser, publicUser } from '../sessions.js';
import { describeUserAgent } from '../user-agent.js';
import { appBaseUrl, resetTokenMinutes, temporaryPasswordHours } from '../config.js';
import { acceptLanguage, normalizeLanguage, serverT, userLanguage } from '../i18n.js';
import { normalizeColor } from '../colors.js';

export async function handleAuth(req, res, pathname) {
  if (req.method === 'POST' && pathname === '/api/auth/register') {
    const input = await readJson(req);
    checkRegisterRate(req);
    const lang = normalizeLanguage(input.language) || acceptLanguage(req);
    const username = cleanUsername(input.username, lang);
    const password = cleanPassword(input.password, lang);
    const email = cleanEmail(input.email, lang);
    const recoveryCode = generateRecoveryCode();
    try {
      const { rows } = await query(
        `INSERT INTO users(username, username_normalized, password_hash, recovery_code_hash, email, email_normalized, language)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, username, role, email, language, color, must_change_password`,
        [username, username.toLowerCase(), await hashSecret(password),
         await hashSecret(normalizeRecoveryCode(recoveryCode)),
         email, email ? email.toLowerCase() : null, lang],
      );
      await createSession(req, res, rows[0].id);
      // Le code de récupération n’est retourné qu’ici, une seule fois.
      return sendJson(res, 201, { user: publicUser(rows[0]), recoveryCode });
    } catch (error) {
      // Réponse neutre : on ne distingue pas un nom déjà pris d’une
      // adresse déjà utilisée, pour ne pas permettre d’énumérer les
      // comptes existants.
      if (error.code === '23505') throw new HttpError(409, serverT(lang, 'error.accountTaken'));
      throw error;
    }
  }

  if (req.method === 'POST' && pathname === '/api/auth/login') {
    const input = await readJson(req);
    const username = cleanUsername(input.username, acceptLanguage(req));
    const password = typeof input.password === 'string' ? input.password : '';
    const rateKey = checkAuthRate(req, username);
    const { rows } = await query('SELECT * FROM users WHERE username_normalized = $1', [username.toLowerCase()]);
    const lang = userLanguage(rows[0]);
    // Vérification systématique, même sans compte : comparer avec
    // un hash factice prend le même temps qu’avec un vrai hash, ce
    // qui ne révèle pas l’existence du compte (oracle de timing).
    const ok = await verifySecret(password, rows[0]?.password_hash || DUMMY_SECRET_HASH);
    if (!rows[0] || !ok) {
      recordAuthFailure(rateKey);
      throw new HttpError(401, serverT(lang, 'error.invalidCredentials'));
    }
    if (rows[0].disabled_at) throw new HttpError(403, serverT(lang, 'error.accountDisabled'));
    // Mot de passe temporaire expiré (48 h, posé par un admin) :
    // la connexion est refusée, il faut en demander un nouveau.
    if (rows[0].password_expires_at && new Date(rows[0].password_expires_at) <= new Date()) {
      throw new HttpError(401, serverT(lang, 'error.passwordExpired'));
    }
    clearAuthFailures(rateKey);
    await createSession(req, res, rows[0].id);
    return sendJson(res, 200, { user: publicUser(rows[0]) });
  }

  if (req.method === 'POST' && pathname === '/api/auth/reset-password') {
    const input = await readJson(req);
    const username = cleanUsername(input.username, acceptLanguage(req));
    const newPassword = cleanPassword(input.newPassword, acceptLanguage(req));
    const code = normalizeRecoveryCode(input.recoveryCode);
    const rateKey = checkAuthRate(req, username);
    const newHash = await hashSecret(newPassword);
    // Transaction + verrou de ligne : deux requêtes concurrentes
    // avec le même code ne peuvent pas passer le contrôle toutes
    // les deux — la seconde relit le code déjà tourné et échoue.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        'SELECT * FROM users WHERE username_normalized = $1 FOR UPDATE',
        [username.toLowerCase()],
      );
      const user = rows[0];
      const lang = userLanguage(user);
      // Vérification systématique contre le hash réel ou un hash
      // factice (même temps de réponse, compte existant ou non).
      const ok = await verifySecret(code || '', user?.recovery_code_hash || DUMMY_SECRET_HASH);
      if (!user || !user.recovery_code_hash || !ok) {
        recordAuthFailure(rateKey);
        await client.query('ROLLBACK');
        throw new HttpError(401, serverT(lang, 'error.recoveryInvalid'));
      }
      if (user.disabled_at) {
        await client.query('ROLLBACK');
        throw new HttpError(403, serverT(lang, 'error.accountDisabled'));
      }
      // Rotation du code après usage + invalidation de toutes les
      // sessions. Le changement de mot de passe lève aussi
      // l’obligation de changement et l’expiration éventuelle
      // d’un mot de passe temporaire.
      const recoveryCode = generateRecoveryCode();
      await client.query(
        `UPDATE users SET password_hash = $1, recovery_code_hash = $2, password_changed_at = now(),
           password_expires_at = NULL, must_change_password = FALSE
         WHERE id = $3`,
        [newHash, await hashSecret(normalizeRecoveryCode(recoveryCode)), user.id],
      );
      await client.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
      await client.query('DELETE FROM password_reset_tokens WHERE user_id = $1', [user.id]);
      await client.query('COMMIT');
      clearAuthFailures(rateKey);
      return sendJson(res, 200, { ok: true, recoveryCode });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  if (req.method === 'GET' && pathname === '/api/auth/config') {
    return sendJson(res, 200, { emailResetAvailable: smtpConfigured() });
  }

  if (req.method === 'POST' && pathname === '/api/auth/forgot-password') {
    const input = await readJson(req);
    const identifier = typeof input.identifier === 'string' ? input.identifier.trim() : '';
    // Réponse toujours neutre : impossible de savoir si le compte existe,
    // s’il a un e-mail, ou si SMTP est configuré.
    const neutral = (lang) => sendJson(res, 200, {
      ok: true,
      message: serverT(lang, 'forgot.neutral'),
    });
    if (!identifier || identifier.length > 254 || !forgotAllowed(req, identifier)) return neutral(acceptLanguage(req));
    const { rows } = await query(
      `SELECT id, username, email, language FROM users
       WHERE (username_normalized = $1 OR email_normalized = $1)
         AND email IS NOT NULL AND disabled_at IS NULL`,
      [identifier.toLowerCase()],
    );
    const user = rows[0];
    const lang = userLanguage(user);
    if (!user) {
      // Délai comparable à une vérification de secret : un compte
      // inexistant ne doit pas répondre plus vite qu’un compte
      // existant (oracle de timing). L’envoi SMTP éventuel reste
      // plus lent, la parade est donc partielle, assumée.
      await verifySecret('dummy', DUMMY_SECRET_HASH);
    }
    if (user && smtpConfigured()) {
      const token = randomBytes(32).toString('base64url');
      // Un seul jeton valide à la fois : les précédents sont invalidés.
      await query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [user.id]);
      await query(
        `INSERT INTO password_reset_tokens(user_id, token_hash, expires_at)
         VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
        [user.id, tokenHash(token), String(resetTokenMinutes)],
      );
      try {
        await sendPasswordResetEmail({
          to: user.email,
          username: user.username,
          language: lang,
          resetUrl: `${appBaseUrl}/reset-password?token=${encodeURIComponent(token)}`,
        });
      } catch (error) {
        // Ne rien révéler à l’utilisateur ; le code de récupération reste le repli.
        console.error('Failed to send the password reset email:', error.message || error);
      }
    }
    return neutral(lang);
  }

  if (req.method === 'POST' && pathname === '/api/auth/reset-password-token') {
    const input = await readJson(req);
    checkResetTokenRate(req);
    // Langue du visiteur : le message d’erreur de mot de passe
    // doit respecter Accept-Language, comme celui du jeton invalide.
    const newPassword = cleanPassword(input.newPassword, acceptLanguage(req));
    const token = typeof input.token === 'string' ? input.token : '';
    const invalid = () => new HttpError(400, serverT(acceptLanguage(req), 'error.resetTokenInvalid'));
    if (!token) throw invalid();
    const newHash = await hashSecret(newPassword);
    // Transaction + verrou de ligne sur le jeton : deux requêtes
    // concurrentes avec le même jeton ne peuvent pas passer le
    // contrôle toutes les deux — la seconde voit used_at renseigné.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `SELECT t.id AS token_id, t.used_at, t.expires_at, u.id AS user_id, u.disabled_at
         FROM password_reset_tokens t JOIN users u ON u.id = t.user_id
         WHERE t.token_hash = $1 FOR UPDATE OF t`,
        [tokenHash(token)],
      );
      const row = rows[0];
      if (!row || row.used_at || new Date(row.expires_at) <= new Date()) {
        await client.query('ROLLBACK');
        throw invalid();
      }
      if (row.disabled_at) {
        await client.query('ROLLBACK');
        throw new HttpError(403, serverT(acceptLanguage(req), 'error.accountDisabled'));
      }
      await client.query(
        `UPDATE users SET password_hash = $1, recovery_code_hash = NULL, password_changed_at = now(),
           password_expires_at = NULL, must_change_password = FALSE WHERE id = $2`,
        [newHash, row.user_id],
      );
      // Usage unique + invalidation des autres jetons et de toutes les sessions.
      await client.query('UPDATE password_reset_tokens SET used_at = now() WHERE id = $1', [row.token_id]);
      await client.query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [row.user_id]);
      await client.query('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);
      await client.query('COMMIT');
      return sendJson(res, 200, { ok: true });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const token = sessionToken(req);
    if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
    appendSetCookie(res, sessionCookie('', 0));
    return sendJson(res, 200, { ok: true });
  }

  const user = await requireUser(req, res);

  // Sessions actives : liste des sessions valides du compte, avec
  // indication de la session courante. La session courante ne peut
  // pas être fermée depuis cette liste (c’est la déconnexion qui
  // s’en charge) : cela évite de se déconnecter par accident.
  if (req.method === 'GET' && pathname === '/api/auth/sessions') {
    const token = sessionToken(req);
    const { rows } = await query(
      `SELECT id, created_at, expires_at, token_hash, user_agent FROM sessions
       WHERE user_id = $1 AND expires_at > now() ORDER BY created_at DESC`,
      [user.id],
    );
    return sendJson(res, 200, {
      sessions: rows.map((r) => ({
        id: Number(r.id),
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        current: tokenHash(token) === r.token_hash,
        userAgent: r.user_agent || null,
        device: describeUserAgent(r.user_agent, userLanguage(user)),
      })),
    });
  }

  const sessionMatch = pathname.match(/^\/api\/auth\/sessions\/(\d+)$/);
  if (sessionMatch && req.method === 'DELETE') {
    const token = sessionToken(req);
    const { rows } = await query(
      'SELECT id, token_hash FROM sessions WHERE id = $1 AND user_id = $2',
      [sessionMatch[1], user.id],
    );
    if (!rows[0]) throw new HttpError(404, serverT(userLanguage(user), 'error.sessionNotFound'));
    if (tokenHash(token) === rows[0].token_hash) {
      throw new HttpError(400, serverT(userLanguage(user), 'error.sessionCurrent'));
    }
    await query('DELETE FROM sessions WHERE id = $1', [rows[0].id]);
    return sendJson(res, 200, { ok: true });
  }

  // Suppression du compte par l’utilisateur lui-même : mot de passe
  // requis, suppression en cascade (notes, partages, sessions) et
  // cookie effacé. Irréversible. Un admin ne peut pas supprimer son
  // propre compte s’il est le dernier admin actif : sinon plus
  // personne ne pourrait administrer l’application.
  if (req.method === 'DELETE' && pathname === '/api/auth/account') {
    const input = await readJson(req);
    const { rows } = await query('SELECT password_hash, role FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.password || '', rows[0].password_hash))) {
      throw new HttpError(401, serverT(userLanguage(user), 'error.passwordWrong'));
    }
    if (rows[0].role === 'admin') {
      const { rows: admins } = await query(
        "SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND disabled_at IS NULL",
      );
      if (admins[0].n <= 1) {
        throw new HttpError(400, serverT(userLanguage(user), 'error.cannotDeleteLastAdmin'));
      }
    }
    await query('DELETE FROM users WHERE id = $1', [user.id]);
    appendSetCookie(res, sessionCookie('', 0));
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/auth/change-password') {
    const input = await readJson(req);
    const newPassword = cleanPassword(input.newPassword, userLanguage(user));
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.currentPassword || '', rows[0].password_hash))) {
      throw new HttpError(401, serverT(userLanguage(user), 'error.currentPasswordWrong'));
    }
    await query(
      `UPDATE users SET password_hash = $1, recovery_code_hash = NULL, password_changed_at = now(),
         password_expires_at = NULL, must_change_password = FALSE WHERE id = $2`,
      [await hashSecret(newPassword), user.id],
    );
    // Les autres sessions sont invalidées, la session courante reste ouverte.
    const token = sessionToken(req);
    await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [user.id, tokenHash(token)]);
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [user.id]);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/auth/change-email') {
    const input = await readJson(req);
    const email = cleanEmail(input.email, userLanguage(user));
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.password || '', rows[0].password_hash))) {
      throw new HttpError(401, serverT(userLanguage(user), 'error.passwordWrong'));
    }
    try {
      const updated = await query(
        `UPDATE users SET email = $1, email_normalized = $2 WHERE id = $3
         RETURNING id, username, role, email, language, color, must_change_password`,
        [email, email ? email.toLowerCase() : null, user.id],
      );
      return sendJson(res, 200, { user: publicUser(updated.rows[0]) });
    } catch (error) {
      if (error.code === '23505') throw new HttpError(409, serverT(userLanguage(user), 'error.emailTaken'));
      throw error;
    }
  }

  if (req.method === 'POST' && pathname === '/api/auth/recovery-code') {
    const input = await readJson(req);
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.password || '', rows[0].password_hash))) {
      throw new HttpError(401, serverT(userLanguage(user), 'error.passwordWrong'));
    }
    const recoveryCode = generateRecoveryCode();
    await query('UPDATE users SET recovery_code_hash = $1 WHERE id = $2',
      [await hashSecret(normalizeRecoveryCode(recoveryCode)), user.id]);
    return sendJson(res, 200, { recoveryCode });
  }

  if (req.method === 'POST' && pathname === '/api/auth/language') {
    const input = await readJson(req);
    const lang = normalizeLanguage(input.language);
    if (!lang) throw new HttpError(400, serverT(userLanguage(user), 'error.languageInvalid'));
    const { rows } = await query(
      `UPDATE users SET language = $1 WHERE id = $2
       RETURNING id, username, role, email, language, color, must_change_password`,
      [lang, user.id],
    );
    return sendJson(res, 200, { user: publicUser(rows[0]) });
  }

  if (req.method === 'POST' && pathname === '/api/auth/color') {
    const input = await readJson(req);
    const color = normalizeColor(input.color);
    if (!color) throw new HttpError(400, serverT(userLanguage(user), 'error.colorInvalid'));
    const { rows } = await query(
      `UPDATE users SET color = $1 WHERE id = $2
       RETURNING id, username, role, email, language, color, must_change_password`,
      [color, user.id],
    );
    return sendJson(res, 200, { user: publicUser(rows[0]) });
  }

  throw new HttpError(404, serverT(userLanguage(user), 'error.routeNotFound'));
}
