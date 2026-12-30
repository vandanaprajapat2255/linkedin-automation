// PostgreSQL when DATABASE_URL is set (Docker/server), otherwise embedded PostgreSQL (PGlite) on this PC.
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from './config.js';

let client;
let execSql;

export async function initDb() {
  if (config.databaseUrl) {
    const { default: pg } = await import('pg');
    pg.types.setTypeParser(1082, (v) => v); // DATE stays 'YYYY-MM-DD'
    client = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
    execSql = (sql) => client.query(sql);
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = path.join(config.dataDir, 'pgdata');
    fs.mkdirSync(config.dataDir, { recursive: true });
    client = new PGlite(dir, { parsers: { 1082: (v) => v } });
    execSql = (sql) => client.exec(sql);
  }
  await migrate();
}

export async function q(sql, params = []) {
  return (await client.query(sql, params)).rows;
}

export async function one(sql, params = []) {
  return (await q(sql, params))[0] || null;
}

async function migrate() {
  await execSql('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY)');
  const dir = path.join(ROOT, 'database', 'migrations');
  for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (await one('SELECT 1 FROM schema_migrations WHERE name=$1', [name])) continue;
    const sql = fs.readFileSync(path.join(dir, name), 'utf8');
    // One multi-statement call runs as a single transaction.
    await execSql(`BEGIN;\n${sql}\nINSERT INTO schema_migrations(name) VALUES ('${name.replace(/'/g, '')}');\nCOMMIT;`);
  }
}

export async function closeDb() {
  if (!client) return;
  await (client.end ? client.end() : client.close());
  client = undefined;
}

export async function audit(actor, action, detail = '') {
  await q('INSERT INTO audit_log(actor,action,detail) VALUES ($1,$2,$3)', [actor, action, String(detail).slice(0, 1000)]);
}

export async function notify(kind, subject, body, { dedupeKey = null, status = 'pending' } = {}) {
  await q(
    `INSERT INTO notifications(kind,subject,body,status,dedupe_key) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (dedupe_key) DO NOTHING`,
    [kind, subject.slice(0, 200), body, status, dedupeKey],
  );
}
