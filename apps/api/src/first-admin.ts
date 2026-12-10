import { ensureFirstAdmins, type Db } from '@crm/db';
import type { Hasher } from './passwords';

/**
 * Runs when the API starts. While nobody has chosen their own password yet, each first admin (Shrayansh and Manish
 * unless FIRST_ADMIN_EMAIL says otherwise) gets a temporary password that is printed here, in the API's log, and
 * nowhere else (Vercel: api project → Logs, search "FIRST ADMIN"). See docs/password-sign-in.md.
 * Once anyone has chosen a password, this prints nothing.
 */
export async function issueFirstAdminPasswords(db: Db, hasher: Hasher, emails?: string[], log: (m: string) => void = console.log) {
  const results = await ensureFirstAdmins(db, { emails, hash: hasher.hash });
  for (const r of results) {
    if (r.action === 'issued') {
      log([
        '==================== FIRST ADMIN SIGN-IN ====================',
        `Nobody has chosen a CRM password yet, so a temporary one was made for ${r.email}.`,
        `  Email:              ${r.email}`,
        `  Temporary password: ${r.password}   (19 characters; copy only these)`,
        'Sign in with these on the CRM sign-in page, under "Sign in with email".',
        'You will be asked to choose your own password straight away.',
        '=============================================================',
      ].join('\n'));
    } else if (r.action === 'recently_issued') {
      log(`FIRST ADMIN: a temporary password for ${r.email} was printed in this log at ${r.issuedAt.toISOString()} (UTC). Look for "FIRST ADMIN SIGN-IN" just before that time.`);
    } else if (r.action === 'problem') {
      log(`FIRST ADMIN: no temporary password was made: ${r.message}`);
    }
  }
  return results;
}
