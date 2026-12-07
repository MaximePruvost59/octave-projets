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
import { query } from '../db.js';
import {
  HttpError, cleanEmail, cleanPassword, cleanUsername, generateRecoveryCode,
  hashSecret, normalizeRecoveryCode, tokenHash, verifySecret,
} from '../auth.js';
import { sendPasswordResetEmail, smtpConfigured } from '../mailer.js';
import { readJson, sendJson, parseCookies, sessionCookie } from '../http.js';
import { checkAuthRate, recordAuthFailure, clearAuthFailures, forgotAllowed } from '../rate-limit.js';
import { createSession, requireUser, publicUser } from '../sessions.js';
import { appBaseUrl, resetTokenMinutes } from '../config.js';

export async function handleAuth(req, res, pathname) {
  if (req.method === 'POST' && pathname === '/api/auth/register') {
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const password = cleanPassword(input.password);
    const email = cleanEmail(input.email);
    const recoveryCode = generateRecoveryCode();
    try {
      const { rows } = await query(
        `INSERT INTO users(username, username_normalized, password_hash, recovery_code_hash, email, email_normalized)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, username, role, email`,
        [username, username.toLowerCase(), await hashSecret(password),
         await hashSecret(normalizeRecoveryCode(recoveryCode)),
         email, email ? email.toLowerCase() : null],
      );
      await createSession(res, rows[0].id);
      // Le code de récupération n’est retourné qu’ici, une seule fois.
      return sendJson(res, 201, { user: publicUser(rows[0]), recoveryCode });
    } catch (error) {
      if (error.code === '23505' && error.constraint === 'users_email_normalized_idx') {
        throw new HttpError(409, 'Cette adresse e-mail est déjà utilisée.');
      }
      if (error.code === '23505') throw new HttpError(409, 'Ce nom d’utilisateur est déjà pris.');
      throw error;
    }
  }

  if (req.method === 'POST' && pathname === '/api/auth/login') {
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const password = typeof input.password === 'string' ? input.password : '';
    const rateKey = checkAuthRate(req, username);
    const { rows } = await query('SELECT * FROM users WHERE username_normalized = $1', [username.toLowerCase()]);
    if (!rows[0] || !(await verifySecret(password, rows[0].password_hash))) {
      recordAuthFailure(rateKey);
      throw new HttpError(401, 'Identifiants incorrects.');
    }
    if (rows[0].disabled_at) throw new HttpError(403, 'Ce compte est désactivé. Contactez un administrateur.');
    clearAuthFailures(rateKey);
    await createSession(res, rows[0].id);
    return sendJson(res, 200, { user: publicUser(rows[0]) });
  }

  if (req.method === 'POST' && pathname === '/api/auth/reset-password') {
    const input = await readJson(req);
    const username = cleanUsername(input.username);
    const newPassword = cleanPassword(input.newPassword);
    const code = normalizeRecoveryCode(input.recoveryCode);
    const rateKey = checkAuthRate(req, username);
    const { rows } = await query('SELECT * FROM users WHERE username_normalized = $1', [username.toLowerCase()]);
    const user = rows[0];
    if (!user || !user.recovery_code_hash || !code
        || !(await verifySecret(code, user.recovery_code_hash))) {
      recordAuthFailure(rateKey);
      throw new HttpError(401, 'Nom d’utilisateur ou code de récupération incorrect.');
    }
    if (user.disabled_at) throw new HttpError(403, 'Ce compte est désactivé. Contactez un administrateur.');
    // Rotation du code après usage + invalidation de toutes les sessions.
    const recoveryCode = generateRecoveryCode();
    await query(
      `UPDATE users SET password_hash = $1, recovery_code_hash = $2, password_changed_at = now()
       WHERE id = $3`,
      [await hashSecret(newPassword), await hashSecret(normalizeRecoveryCode(recoveryCode)), user.id],
    );
    await query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [user.id]);
    clearAuthFailures(rateKey);
    return sendJson(res, 200, { ok: true, recoveryCode });
  }

  if (req.method === 'GET' && pathname === '/api/auth/config') {
    return sendJson(res, 200, { emailResetAvailable: smtpConfigured() });
  }

  if (req.method === 'POST' && pathname === '/api/auth/forgot-password') {
    const input = await readJson(req);
    const identifier = typeof input.identifier === 'string' ? input.identifier.trim() : '';
    // Réponse toujours neutre : impossible de savoir si le compte existe,
    // s’il a un e-mail, ou si SMTP est configuré.
    const neutral = () => sendJson(res, 200, {
      ok: true,
      message: 'Si un compte correspond et possède une adresse e-mail, un lien de réinitialisation vient d’être envoyé.',
    });
    if (!identifier || identifier.length > 254 || !forgotAllowed(req, identifier)) return neutral();
    const { rows } = await query(
      `SELECT id, username, email FROM users
       WHERE (username_normalized = $1 OR email_normalized = $1)
         AND email IS NOT NULL AND disabled_at IS NULL`,
      [identifier.toLowerCase()],
    );
    const user = rows[0];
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
          resetUrl: `${appBaseUrl}/reset-password?token=${encodeURIComponent(token)}`,
        });
      } catch (error) {
        // Ne rien révéler à l’utilisateur ; le code de récupération reste le repli.
        console.error('Échec d’envoi de l’e-mail de réinitialisation :', error.message || error);
      }
    }
    return neutral();
  }

  if (req.method === 'POST' && pathname === '/api/auth/reset-password-token') {
    const input = await readJson(req);
    const newPassword = cleanPassword(input.newPassword);
    const token = typeof input.token === 'string' ? input.token : '';
    const invalid = () => new HttpError(400, 'Lien de réinitialisation invalide ou expiré. Demandez-en un nouveau ou utilisez votre code de récupération.');
    if (!token) throw invalid();
    const { rows } = await query(
      `SELECT t.id AS token_id, t.used_at, t.expires_at, u.id AS user_id, u.disabled_at
       FROM password_reset_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = $1`,
      [tokenHash(token)],
    );
    const row = rows[0];
    if (!row || row.used_at || new Date(row.expires_at) <= new Date()) throw invalid();
    if (row.disabled_at) throw new HttpError(403, 'Ce compte est désactivé. Contactez un administrateur.');
    await query(
      'UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2',
      [await hashSecret(newPassword), row.user_id],
    );
    // Usage unique + invalidation des autres jetons et de toutes les sessions.
    await query('UPDATE password_reset_tokens SET used_at = now() WHERE id = $1', [row.token_id]);
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [row.user_id]);
    await query('DELETE FROM sessions WHERE user_id = $1', [row.user_id]);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const token = parseCookies(req).sid;
    if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    return sendJson(res, 200, { ok: true });
  }

  const user = await requireUser(req);

  if (req.method === 'POST' && pathname === '/api/auth/change-password') {
    const input = await readJson(req);
    const newPassword = cleanPassword(input.newPassword);
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.currentPassword || '', rows[0].password_hash))) {
      throw new HttpError(401, 'Mot de passe actuel incorrect.');
    }
    await query(
      'UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2',
      [await hashSecret(newPassword), user.id],
    );
    // Les autres sessions sont invalidées, la session courante reste ouverte.
    const token = parseCookies(req).sid;
    await query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [user.id, tokenHash(token)]);
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [user.id]);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/api/auth/change-email') {
    const input = await readJson(req);
    const email = cleanEmail(input.email);
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.password || '', rows[0].password_hash))) {
      throw new HttpError(401, 'Mot de passe incorrect.');
    }
    try {
      const updated = await query(
        `UPDATE users SET email = $1, email_normalized = $2 WHERE id = $3
         RETURNING id, username, role, email`,
        [email, email ? email.toLowerCase() : null, user.id],
      );
      return sendJson(res, 200, { user: publicUser(updated.rows[0]) });
    } catch (error) {
      if (error.code === '23505') throw new HttpError(409, 'Cette adresse e-mail est déjà utilisée.');
      throw error;
    }
  }

  if (req.method === 'POST' && pathname === '/api/auth/recovery-code') {
    const input = await readJson(req);
    const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
    if (!(await verifySecret(input.password || '', rows[0].password_hash))) {
      throw new HttpError(401, 'Mot de passe incorrect.');
    }
    const recoveryCode = generateRecoveryCode();
    await query('UPDATE users SET recovery_code_hash = $1 WHERE id = $2',
      [await hashSecret(normalizeRecoveryCode(recoveryCode)), user.id]);
    return sendJson(res, 200, { recoveryCode });
  }

  throw new HttpError(404, 'Route introuvable.');
}
