// Test helper: a throwaway database migrated from scratch on a local MySQL.
import mysql from 'mysql2/promise';
import { createDb } from './client';
import { migrate } from './migrate';

export async function freshDatabase() {
  const base = process.env.TEST_DATABASE_URL ?? 'mysql://root@127.0.0.1:3306';
  const name = `crm_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const admin = await mysql.createConnection({ uri: base });
  await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`);
  await admin.end();
  const url = `${base.replace(/\/$/, '')}/${name}`;
  await migrate(url, undefined, () => {});
  const { db, pool } = createDb(url);
  return {
    url, db, pool,
    async drop() {
      await pool.end();
      const c = await mysql.createConnection({ uri: base });
      await c.query(`DROP DATABASE \`${name}\``);
      await c.end();
    },
  };
}
