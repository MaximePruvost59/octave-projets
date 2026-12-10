import { pool, query } from './db.js';
import { cleanPassword, cleanUsername, generateRecoveryCode, hashSecret, normalizeRecoveryCode } from './auth.js';

/**
 * Crée ou met à jour le compte administrateur commun.
 * Les identifiants viennent uniquement de l’environnement
 * (ADMIN_USERNAME / ADMIN_PASSWORD) : aucun mot de passe dans le code.
 * Retourne { username, created, recoveryCode } ; le code de récupération
 * n’est généré (et retourné) qu’à la création du compte.
 */
export async function seedAdmin({ username, password } = {}) {
  const cleanName = cleanUsername(username);
  const cleanPass = cleanPassword(password);
  const passwordHash = await hashSecret(cleanPass);
  const recoveryCode = generateRecoveryCode();
  const recoveryHash = await hashSecret(normalizeRecoveryCode(recoveryCode));
  const { rows } = await query(
    `INSERT INTO users(username, username_normalized, password_hash, role, recovery_code_hash)
     VALUES ($1, $2, $3, 'admin', $4)
     ON CONFLICT (username_normalized) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           role = 'admin',
           disabled_at = NULL,
           recovery_code_hash = NULL,
           password_changed_at = now(),
           password_expires_at = NULL,
           must_change_password = FALSE
     RETURNING id, username, (xmax = 0) AS created`,
    [cleanName, cleanName.toLowerCase(), passwordHash, recoveryHash],
  );
  const created = rows[0].created;
  if (!created) {
    // Le mot de passe vient d’être réinitialisé : les anciennes
    // sessions, les jetons de reset et le code de récupération
    // tombent avec lui.
    await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
    await query('DELETE FROM password_reset_tokens WHERE user_id = $1', [rows[0].id]);
  }
  return { username: rows[0].username, created, recoveryCode: created ? recoveryCode : null };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username && !password) {
    console.log('ADMIN_USERNAME / ADMIN_PASSWORD not set: admin seed skipped.');
    await pool.end();
  } else if (!username || !password) {
    console.error('Set ADMIN_USERNAME and ADMIN_PASSWORD together.');
    await pool.end().catch(() => {});
    process.exit(1);
  } else {
    try {
      const result = await seedAdmin({ username, password });
      console.log(result.created
        ? `Admin account "${result.username}" created.`
        : `Admin account "${result.username}" updated (password reset, sessions invalidated).`);
      // Le code de récupération n’est jamais journalisé : il est
      // régénérable depuis le panneau admin une fois connecté.
      await pool.end();
    } catch (error) {
      console.error(error.message || error);
      await pool.end().catch(() => {});
      process.exit(1);
    }
  }
}
