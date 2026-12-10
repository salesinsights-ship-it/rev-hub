// Puts a Rev Hub backup file (from the Google Drive folder) into a NEW, EMPTY database. See docs/google-sheet-backup.md.
//   DATABASE_URL=postgres://... node dist/restore-cli.js rev-hub-backup-2026-12-04-0200.json.gz
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { restoreBackup } from './backup';

async function main() {
  const file = process.argv[2];
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!file) throw new Error('Give the backup file: pnpm --filter @crm/db restore <file.json.gz>');
  if (!url) throw new Error('Set DATABASE_URL to the new, empty database (its direct address, not the pooled one)');
  let bytes = readFileSync(file);
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes); // .gz
  const backup = JSON.parse(bytes.toString('utf8')) as unknown;
  const result = await restoreBackup(url, backup);
  const total = Object.values(result.tables).reduce((a, b) => a + b, 0);
  console.log(`Restore finished: ${total} rows in ${Object.keys(result.tables).length} tables.`);
  console.log('Nobody has a password in the restored copy. Start the API: the first admins get temporary passwords in its log (search "FIRST ADMIN"), then use Set password on the Users page for everyone else.');
}

main().catch((e) => { console.error((e as Error).message); process.exit(1); });
