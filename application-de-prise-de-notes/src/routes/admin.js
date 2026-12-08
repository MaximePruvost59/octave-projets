/**
 * Routes /api/admin/*, réservées au rôle admin (requireAdmin).
 * Un admin ne peut ni se désactiver ni se supprimer lui-même :
 * sinon plus personne ne pourrait administrer l’application.
 */
import { query } from '../db.js';
import {
  HttpError, generateRecoveryCode, generateTemporaryPassword,
  hashSecret, normalizeRecoveryCode,
} from '../auth.js';
import { readJson, sendJson } from '../http.js';
import { requireAdmin } from '../sessions.js';
import { serverT, userLanguage } from '../i18n.js';

export async function handleAdmin(req, res, pathname) {
  const admin = await requireAdmin(req);

  if (req.method === 'GET' && pathname === '/api/admin/users') {
    const { rows } = await query(
      `SELECT u.id, u.username, u.email, u.role, u.disabled_at, u.created_at,
         (SELECT count(*) FROM notes n WHERE n.owner_id = u.id AND n.deleted_at IS NULL)::int AS notes_count,
         (SELECT count(*) FROM note_shares s JOIN notes n ON n.id = s.note_id
           WHERE s.user_id = u.id AND n.deleted_at IS NULL)::int AS shares_received,
         (SELECT count(*) FROM note_shares s JOIN notes n ON n.id = s.note_id
           WHERE n.owner_id = u.id AND n.deleted_at IS NULL)::int AS shares_given
       FROM users u ORDER BY u.created_at, u.id`,
    );
    return sendJson(res, 200, {
      users: rows.map((r) => ({
        id: Number(r.id),
        username: r.username,
        email: r.email || null,
        role: r.role,
        disabled: Boolean(r.disabled_at),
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
    if (typeof input.disabled !== 'boolean') throw new HttpError(400, serverT(userLanguage(admin), 'error.disabledBooleanRequired'));
    if (Number(userMatch[1]) === Number(admin.id) && input.disabled) {
      throw new HttpError(400, serverT(userLanguage(admin), 'error.cannotDisableSelf'));
    }
    const { rows } = await query(
      'UPDATE users SET disabled_at = CASE WHEN $1 THEN now() ELSE NULL END WHERE id = $2 RETURNING id, username, disabled_at',
      [input.disabled, userMatch[1]],
    );
    if (!rows[0]) throw new HttpError(404, serverT(userLanguage(admin), 'error.userNotFound'));
    if (input.disabled) await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    return sendJson(res, 200, { user: { id: Number(rows[0].id), username: rows[0].username, disabled: Boolean(rows[0].disabled_at) } });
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
    const { rows } = await query('SELECT id, username FROM users WHERE id = $1', [resetMatch[1]]);
    if (!rows[0]) throw new HttpError(404, serverT(userLanguage(admin), 'error.userNotFound'));
    await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    if (mode === 'temporary-password') {
      const temporaryPassword = generateTemporaryPassword();
      await query(
        'UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2',
        [await hashSecret(temporaryPassword), rows[0].id],
      );
      return sendJson(res, 200, { ok: true, mode, temporaryPassword });
    }
    const recoveryCode = generateRecoveryCode();
    await query('UPDATE users SET recovery_code_hash = $1 WHERE id = $2',
      [await hashSecret(normalizeRecoveryCode(recoveryCode)), rows[0].id]);
    return sendJson(res, 200, { ok: true, mode, recoveryCode });
  }

  throw new HttpError(404, serverT(userLanguage(admin), 'error.routeNotFound'));
}
