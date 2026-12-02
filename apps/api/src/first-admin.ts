import { ensureFirstAdmin, type Db } from '@crm/db';
import type { Hasher } from './passwords';

/**
 * Runs when the API starts. While nobody has chosen their own password yet, one Super Admin gets a temporary password
 * that is printed here, in the API's log, and nowhere else (Vercel: api project → Logs, search "FIRST ADMIN").
 * See docs/password-sign-in.md. Once anyone has chosen a password, this prints nothing.
 */
export async function issueFirstAdminPassword(db: Db, hasher: Hasher, email?: string, log: (m: string) => void = console.log) {
  const r = await ensureFirstAdmin(db, { email, hash: hasher.hash });
  if (r.action === 'issued') {
    log([
      '==================== FIRST ADMIN SIGN-IN ====================',
      `Nobody has a CRM password yet, so a temporary one was made for ${r.email}.`,
      `  Email:              ${r.email}`,
      `  Temporary password: ${r.password}`,
      'Sign in with these on the CRM sign-in page, under "Sign in with email".',
      'You will be asked to choose your own password straight away. After that, this message never appears again.',
      '=============================================================',
    ].join('\n'));
  } else if (r.action === 'recently_issued') {
    log(`FIRST ADMIN: a temporary password for ${r.email} was printed in this log at ${r.issuedAt.toISOString()} (UTC). Look for "FIRST ADMIN SIGN-IN" just before that time.`);
  } else if (r.action === 'problem') {
    log(`FIRST ADMIN: no temporary password was made: ${r.message}`);
  }
  return r;
}
