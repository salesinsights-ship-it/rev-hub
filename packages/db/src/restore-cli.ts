// Puts a Rev Hub backup file (from the Google Drive folder) into a NEW, EMPTY database. See docs/google-sheet-backup.md.
//   DATABASE_URL=postgres://... node dist/restore-cli.js rev-hub-backup-2026-12-04-0200.json.gz
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { restoreBackup } from './backup';

async function main() {
  const file = process.argv[2];
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!file) throw new Error('Give the backup file: pnpm --filter @crm/db restore <file.json.gz>');
  if (!url) throw new Error('Set DATABASE_URL to the new, empty database (its direct address, not the pooled one)');
  let bytes = readFileSync(file);
  const expected = process.env.BACKUP_SHA256?.trim().toLowerCase();
  if (expected && createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Backup SHA-256 mismatch. Restore stopped.');
  if (!expected) console.warn('No independent SHA-256 supplied. File integrity is unverified.');
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes); // .gz
  const backup = JSON.parse(bytes.toString('utf8')) as unknown;
  const result = await restoreBackup(url, backup);
  const total = Object.values(result.tables).reduce((a, b) => a + b, 0);
  console.log(`Restore finished: ${total} rows in ${Object.keys(result.tables).length} tables.`);
  console.log('Nobody has a password in the restored copy. Start the API: the first admins get temporary passwords in its log (search "FIRST ADMIN"), then use Set password on the Users page for everyone else.');
}

main().catch((e) => {
  const message = (e as Error).message;
  const safe = /^(Backup SHA-256 mismatch|The target |Incomplete export|Give the backup file|Set DATABASE_URL|Export includes excluded)/.test(message);
  console.error(safe ? message : 'Restore failed. Verify the input file, target privileges and schema compatibility.');
  process.exit(1);
});
