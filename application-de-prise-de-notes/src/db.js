/**
 * Pool PostgreSQL unique, partagé par tout le serveur.
 * DATABASE_URL si présent (hébergeurs), sinon variables PG*
 * (Docker Compose, développement local).
 */
import pg from 'pg';

const { Pool } = pg;

export const pool = new Pool(
  process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : {
        host: process.env.PGHOST || 'localhost',
        port: Number(process.env.PGPORT || 5432),
        database: process.env.PGDATABASE || 'notes',
        user: process.env.PGUSER || 'notes',
        password: process.env.PGPASSWORD || undefined,
      },
);

export function query(text, params) {
  return pool.query(text, params);
}
