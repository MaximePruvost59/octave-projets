/**
 * Routes /api/admin/*, réservées au rôle admin (requireAdmin).
 * Un admin ne peut ni se désactiver ni se supprimer lui-même :
 * sinon plus personne ne pourrait administrer l’application.
 */
import { randomBytes } from 'node:crypto';
import { query } from '../db.js';
import {
  HttpError, generateRecoveryCode, generateTemporaryPassword,
  hashSecret, normalizeRecoveryCode, tokenHash,
} from '../auth.js';
import { readJson, sendJson } from '../http.js';
import { requireAdmin } from '../sessions.js';
import { serverT, userLanguage } from '../i18n.js';
import { sendPasswordResetEmail, smtpConfigured } from '../mailer.js';
import { appBaseUrl, resetTokenMinutes, temporaryPasswordHours } from '../config.js';

export async function handleAdmin(req, res, pathname) {
  const admin = await requireAdmin(req, res);

  if (req.method === 'GET' && pathname === '/api/admin/users') {
    const { rows } = await query(
      `SELECT u.id, u.username, u.email, u.role, u.disabled_at, u.created_at, u.totp_enabled_at,
         (SELECT count(*) FROM notes n WHERE n.owner_id = u.id AND n.deleted_at IS NULL)::int AS notes_count,
         (SELECT count(*) FROM note_shares s JOIN notes n ON n.id = s.note_id
           WHERE s.user_id = u.id AND n.deleted_at IS NULL)::int AS shares_received,
         (SELECT count(*) FROM note_shares s JOIN notes n ON n.id = s.note_id
           WHERE n.owner_id = u.id AND n.deleted_at IS NULL)::int AS shares_given
       FROM users u ORDER BY u.created_at, u.id LIMIT 500`,
    );
    return sendJson(res, 200, {
      users: rows.map((r) => ({
        id: Number(r.id),
        username: r.username,
        email: r.email || null,
        role: r.role,
        disabled: Boolean(r.disabled_at),
        twoFactorEnabled: Boolean(r.totp_enabled_at),
        createdAt: r.created_at,
        notesCount: r.notes_count,
        sharesReceived: r.shares_received,
        sharesGiven: r.shares_given,
      })),
    });
  }

  const userMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (userMatch && req.method === 'PATCH') {
    const input = await readJson(req);
    const targetId = Number(userMatch[1]);
    const hasDisabled = 'disabled' in input;
    const hasRole = 'role' in input;
    // Les deux champs peuvent être modifiés par le même PATCH :
    // ils sont appliqués l’un après l’autre, jamais ignorés en
    // silence. Un corps vide ou un type incorrect est refusé.
    if (hasDisabled && typeof input.disabled !== 'boolean') {
      throw new HttpError(400, serverT(userLanguage(admin), 'error.disabledBooleanRequired'));
    }
    if (hasRole && typeof input.role !== 'string') {
      throw new HttpError(400, serverT(userLanguage(admin), 'error.roleInvalid'));
    }
    if (!hasDisabled && !hasRole) {
      throw new HttpError(400, serverT(userLanguage(admin), 'error.adminUpdateEmpty'));
    }
    const { rows: target } = await query(
      'SELECT id, username, role, disabled_at FROM users WHERE id = $1', [targetId],
    );
    if (!target[0]) throw new HttpError(404, serverT(userLanguage(admin), 'error.userNotFound'));
    let disabled = Boolean(target[0].disabled_at);
    let role = target[0].role;
    if (hasDisabled) {
      if (targetId === Number(admin.id) && input.disabled) {
        throw new HttpError(400, serverT(userLanguage(admin), 'error.cannotDisableSelf'));
      }
      disabled = input.disabled;
    }
    if (hasRole) {
      const newRole = input.role === 'admin' ? 'admin' : input.role === 'user' ? 'user' : null;
      if (!newRole) throw new HttpError(400, serverT(userLanguage(admin), 'error.roleInvalid'));
      if (targetId === Number(admin.id) && newRole === 'user') {
        throw new HttpError(400, serverT(userLanguage(admin), 'error.cannotDemoteSelf'));
      }
      role = newRole;
    }
    const { rows } = await query(
      `UPDATE users SET disabled_at = CASE WHEN $1 THEN now() ELSE NULL END, role = $2
       WHERE id = $3 RETURNING id, username, role, disabled_at`,
      [disabled, role, targetId],
    );
    if (disabled) await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    return sendJson(res, 200, { user: {
      id: Number(rows[0].id), username: rows[0].username,
      disabled: Boolean(rows[0].disabled_at), role: rows[0].role,
    } });
  }

  if (userMatch && req.method === 'DELETE') {
    if (Number(userMatch[1]) === Number(admin.id)) {
      throw new HttpError(400, serverT(userLanguage(admin), 'error.cannotDeleteSelf'));
    }
    const { rows } = await query('DELETE FROM users WHERE id = $1 RETURNING id, username', [userMatch[1]]);
    if (!rows[0]) throw new HttpError(404, serverT(userLanguage(admin), 'error.userNotFound'));
    return sendJson(res, 200, { ok: true, deleted: { id: Number(rows[0].id), username: rows[0].username } });
  }

  const resetMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-password$/);
  if (resetMatch && req.method === 'POST') {
    const input = await readJson(req);
    const mode = input.mode === 'temporary-password' ? 'temporary-password' : 'recovery-code';
    const { rows } = await query('SELECT id, username, disabled_at FROM users WHERE id = $1', [resetMatch[1]]);
    if (!rows[0]) throw new HttpError(404, serverT(userLanguage(admin), 'error.userNotFound'));
    // Un admin ne réinitialise pas son propre mot de passe par
    // ici (cela fermerait sa session courante tout en lui renvoyant
    // le secret) : c’est « Changer le mot de passe » qui sert à ça.
    if (Number(rows[0].id) === Number(admin.id)) {
      throw new HttpError(400, serverT(userLanguage(admin), 'error.cannotResetSelf'));
    }
    // Réinitialiser un compte désactivé n’a pas de sens : il faut
    // d’abord le réactiver.
    if (rows[0].disabled_at) {
      throw new HttpError(400, serverT(userLanguage(admin), 'error.userDisabled'));
    }
    await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    // Le reset invalide aussi les jetons de reset existants et, en
    // mode mot de passe temporaire, le code de récupération (en mode
    // code de récupération, un nouveau code est généré ci-dessous).
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [rows[0].id]);
    await query('DELETE FROM trusted_devices WHERE user_id = $1', [rows[0].id]);
    await query('DELETE FROM totp_pending_logins WHERE user_id = $1', [rows[0].id]);
    if (mode === 'temporary-password') {
      const temporaryPassword = generateTemporaryPassword();
      const expiresAt = new Date(Date.now() + temporaryPasswordHours * 3600_000);
      await query(
        `UPDATE users SET password_hash = $1, recovery_code_hash = NULL, password_changed_at = now(),
           password_expires_at = $2, must_change_password = TRUE WHERE id = $3`,
        [await hashSecret(temporaryPassword), expiresAt, rows[0].id],
      );
      return sendJson(res, 200, {
        ok: true, mode, temporaryPassword,
        temporaryPasswordExpiresAt: expiresAt.toISOString(),
      });
    }
    const recoveryCode = generateRecoveryCode();
    await query('UPDATE users SET recovery_code_hash = $1 WHERE id = $2',
      [await hashSecret(normalizeRecoveryCode(recoveryCode)), rows[0].id]);
    return sendJson(res, 200, { ok: true, mode, recoveryCode });
  }

  // Renvoi d’un e-mail de réinitialisation par l’admin (icône
  // enveloppe du panneau) : même jeton à usage unique, valable
  // 1 heure, que le flux « Mot de passe oublié ». L’admin est
  // informé quand l’envoi est impossible (pas d’e-mail sur le
  // compte, SMTP non configuré) : pas de réponse neutre ici, il
  // agit en connaissance de cause.
  const resetEmailMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-email$/);
  if (resetEmailMatch && req.method === 'POST') {
    const { rows } = await query(
      'SELECT id, username, email, language FROM users WHERE id = $1',
      [resetEmailMatch[1]],
    );
    if (!rows[0]) throw new HttpError(404, serverT(userLanguage(admin), 'error.userNotFound'));
    if (!rows[0].email) throw new HttpError(400, serverT(userLanguage(admin), 'error.noEmailForReset'));
    if (!smtpConfigured()) throw new HttpError(400, serverT(userLanguage(admin), 'error.smtpNotConfigured'));
    const token = randomBytes(32).toString('base64url');
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1 AND used_at IS NULL', [rows[0].id]);
    await query(
      `INSERT INTO password_reset_tokens(user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + ($3 || ' minutes')::interval)`,
      [rows[0].id, tokenHash(token), String(resetTokenMinutes)],
    );
    try {
      await sendPasswordResetEmail({
        to: rows[0].email,
        username: rows[0].username,
        language: userLanguage(rows[0]),
        resetUrl: `${appBaseUrl}/reset-password?token=${encodeURIComponent(token)}`,
      });
    } catch (error) {
      console.error('Failed to send the admin password reset email:', error.message || error);
      throw new HttpError(500, serverT(userLanguage(admin), 'error.internal'));
    }
    return sendJson(res, 200, { ok: true });
  }

  // Réinitialisation 2FA par l’admin : secours quand l’utilisateur
  // a perdu son téléphone et ses codes. Efface secret, codes de
  // secours, appareils de confiance, connexions en attente et
  // sessions. Un admin ne réinitialise pas sa propre 2FA ici.
  const reset2faMatch = pathname.match(/^\/api\/admin\/users\/(\d+)\/reset-2fa$/);
  if (reset2faMatch && req.method === 'POST') {
    const { rows } = await query('SELECT id FROM users WHERE id = $1', [reset2faMatch[1]]);
    if (!rows[0]) throw new HttpError(404, serverT(userLanguage(admin), 'error.userNotFound'));
    if (Number(rows[0].id) === Number(admin.id)) {
      throw new HttpError(400, serverT(userLanguage(admin), 'error.cannotResetSelf'));
    }
    await query(
      `UPDATE users SET totp_secret_encrypted = NULL, totp_pending_secret_encrypted = NULL,
         totp_enabled_at = NULL, totp_last_counter = NULL WHERE id = $1`, [rows[0].id],
    );
    await query('DELETE FROM totp_backup_codes WHERE user_id = $1', [rows[0].id]);
    await query('DELETE FROM trusted_devices WHERE user_id = $1', [rows[0].id]);
    await query('DELETE FROM totp_pending_logins WHERE user_id = $1', [rows[0].id]);
    await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    return sendJson(res, 200, { ok: true });
  }


  throw new HttpError(404, serverT(userLanguage(admin), 'error.routeNotFound'));
}
