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
           password_changed_at = now()
     RETURNING id, username, (xmax = 0) AS created`,
    [cleanName, cleanName.toLowerCase(), passwordHash, recoveryHash],
  );
  const created = rows[0].created;
  if (!created) {
    // Le mot de passe vient d’être réinitialisé : les anciennes sessions tombent.
    await query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
  }
  return { username: rows[0].username, created, recoveryCode: created ? recoveryCode : null };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username && !password) {
    console.log('ADMIN_USERNAME / ADMIN_PASSWORD non définis : seed admin ignoré.');
    await pool.end();
  } else if (!username || !password) {
    console.error('Définissez ADMIN_USERNAME et ADMIN_PASSWORD ensemble.');
    await pool.end().catch(() => {});
    process.exit(1);
  } else {
    try {
      const result = await seedAdmin({ username, password });
      console.log(result.created
        ? `Compte admin « ${result.username} » créé.`
        : `Compte admin « ${result.username} » mis à jour (mot de passe réinitialisé, sessions invalidées).`);
      if (result.recoveryCode) {
        console.log(`Code de récupération admin (affiché une seule fois) : ${result.recoveryCode}`);
      }
      await pool.end();
    } catch (error) {
      console.error(error.message || error);
      await pool.end().catch(() => {});
      process.exit(1);
    }
  }
}
