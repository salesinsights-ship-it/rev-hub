# Nightly backup to Google Drive and a Google Sheet

Every night at about 2 AM India time, a script inside a Google Sheet you own copies the whole Rev Hub database:

- **Drive folder "Rev Hub Backups"**: one compressed file per night (`rev-hub-backup-YYYY-MM-DD-HHmm.json.gz`).
  **This file is the backup.** It holds every table and can be put back into a database (see "Restoring").
  Files from the last 30 days are kept, plus the first file of each month for a year. Older ones go to the Drive bin.
- **Readable tabs** in the Sheet (Contacts, Schools, School groups, Leads, Deals, Tasks & activities, Users, Products,
  Pipeline stages), refreshed each night, so you can look things up without opening the CRM.
- **Backup log** tab: one row per run, newest on top. It shows when it ran, whether it worked, how many rows each
  table had, a link to that night's file, its size, and any problem. Green means done, amber means done with a
  warning, red means failed.
- **An email** to the Sheet owner whenever a run fails.

It costs nothing. It needs no Google Cloud project and no Google admin: the script runs under your own account.

## What is not in the backup

Rev Hub never sends these, so they are not in Drive or the Sheet:

- passwords (their scrambled hashes), sign-in sessions, one-time codes, Google sign-in tokens;
- API key hashes and saved integration secrets.

After a restore, everyone signs in again with a temporary password (see "Restoring"), API keys show as revoked, and
integration passwords and tokens have to be typed in again.

## Setting it up (about 10 minutes, once)

### 1. Make the backup key and give it to Rev Hub

1. Make a random key of at least 32 characters. Any of these works:
   - in Windows PowerShell, paste this line and press Enter (it prints 64 letters and digits):
     `$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | % ToString x2) -join ''`
   - a password manager's generator (letters and digits, 40 characters), or
   - `openssl rand -hex 32` on a Mac or Linux.
2. In Vercel, open the **api** project → **Settings** → **Environment Variables** → **Add**:
   name `BACKUP_KEY`, value the key, environment **Production** only. Save.
3. Redeploy the api project (**Deployments** → the latest Production one → **⋯** → **Redeploy**), so it reads the key.

Keep the key somewhere safe, such as a password manager. Anyone with it can read the whole CRM.

### 2. Make the Sheet and add the script

1. Open <https://sheets.new> while signed in as the account that should own the backups. Name it **Rev Hub Backup**.
2. **Extensions** → **Apps Script**. Delete what is in the editor, paste the whole of
   [`ops/backup/google-sheet/Code.gs`](../ops/backup/google-sheet/Code.gs), and press **Save** (the disk icon).
3. Close the script tab and reload the Sheet. A **Rev Hub backup** menu appears after a few seconds.
4. **Rev Hub backup** → **Set up (first time)**.
   - Google asks you to authorise the script. Choose your account. Google warns that the app "isn't verified"
     because it is your own script and not one from the Marketplace: click **Advanced** → **Go to … (unsafe)** →
     **Allow**. It asks to see and change this Sheet and your Drive files (to save backups), to connect to an
     external service (Rev Hub), to send email as you (failure emails) and to run while you are away (the nightly run).
   - Paste the backup key when asked. (The Rev Hub address is set in the script as `DEFAULT_CRM_ADDRESS`, `https://web-rho-one-73.vercel.app`; change it there if Rev Hub moves.)
5. The first backup runs straight away. When it says "Set up. The first backup worked", look at the **Backup log** tab
   and the **Rev Hub Backups** folder in your Drive.

**If the key box never appears** (the Sheet just says "Running script"): press **Cancel** on that bar, then set it up
from the script editor instead. In **Extensions** → **Apps Script**, open **Project Settings** (the gear) → **Script
Properties** → **Add script property**, name `BACKUP_KEY`, value the key → **Save script properties**. Back in the
editor, choose `setUpFromEditor` in the function list next to **Run**, and press **Run**. The Execution log says
"Set up. The first backup worked", or what failed, and a row appears in the **Backup log** tab.

If your Google Workspace admin has turned Apps Script off, step 2 shows an error. Ask them to allow Apps Script for
your account, or ask the CRM team for the fallback (a nightly copy into the private GitHub repository).

### 3. Sharing

- Share the Sheet and the Drive folder only with the people who use the CRM.
- Give them **Viewer** access. Anyone with **Editor** access to the Sheet can open its script and read the backup key.

## Day to day

- Check the **Backup log** now and then. A failed run also sends an email.
- **Rev Hub backup** → **Back up now** runs one straight away (for example before a big import).
- If the key changes in Vercel, use **Rev Hub backup** → **Change the backup key**.
- To change the tabs, the time or how long files are kept, edit the settings at the top of the script.
- The readable tabs are replaced every night. Don't type in them: changes there are lost and never reach the CRM.

## Limits

- **One copy a night.** Anything entered after the last run is not in any backup until the next one. Neon's free plan
  also keeps 6 hours of history, which can undo a recent mistake with Neon's own restore.
- **The tabs are for reading.** To get data back into the CRM, use the Drive file, not the tabs.
- **Size.** A Sheet holds up to 10 million cells; each tab stops at 2 million cells and the log says when it cut one
  short (the Drive file always has every row). A run must finish within Google's 6-minute limit for a script, which
  is far more than a 3-person CRM needs. Rough guide: 100,000 contacts would still fit.
- **People working at 2 AM.** If someone edits records during the run, the log notes "changed during the backup". The
  file can still be restored.

## Restoring

The restore puts a backup file into a **new, empty** database. It refuses any database that already has contacts,
leads, deals, schools, activities or sign-ins, so it cannot overwrite the live CRM by mistake. It loads everything
in one go: if anything fails, nothing is changed.

Ask the CRM team to do this, or, with Node.js 22 and the repository on a computer:

1. Make a new empty database (for example a new Neon project or branch with no data) and copy its **direct**
   address (without `-pooler`).
2. Download the backup file from the Drive folder.
3. In the repository folder:

   ```
   pnpm install
   pnpm --filter @crm/db build
   DATABASE_URL="postgres://...direct address..." pnpm --filter @crm/db restore path/to/rev-hub-backup-....json.gz
   ```

   (Windows PowerShell: `$env:DATABASE_URL="postgres://..."` on its own line first, then the `pnpm` command without the
   `DATABASE_URL=...` part.) It creates the tables, loads every row and prints how many rows each table got.
4. Point the api project's `DATABASE_URL` / `DATABASE_URL_UNPOOLED` at the new database and redeploy.
5. Nobody has a password in the restored copy. When the API starts, the first admins get temporary passwords in its
   log (Vercel → api → **Logs**, search `FIRST ADMIN`, see [password-sign-in.md](password-sign-in.md)). They sign in,
   choose a password, and use **Set password** on the Users page for everyone else.

A backup made by a newer version of Rev Hub can only be restored with that version of the code; the restore says so.

## How it works (for developers)

- `GET /api/backup/manifest` lists every table with its row count and the applied migrations.
  `GET /api/backup/rows?table=<name>&offset=<n>` returns up to 2,000 rows (stopping at about 3 MB, under Vercel's
  4.5 MB answer limit) and the offset of the next page. Both need `Authorization: Bearer <BACKUP_KEY>` and answer
  503 while `BACKUP_KEY` is unset. They go through the website address, like every other `/api` request, so the API
  project's Deployment Protection stays on. Code: `apps/api/src/backup.controller.ts`, `packages/db/src/backup.ts`.
- Left out on the database side: tables `auth_sessions`, `auth_verifications`, `auth_rate_limits`; columns listed in
  `BACKUP_BLANKED_COLUMNS`. A new table is included automatically; a new secret column must be added to that list.
- Restore: `packages/db/src/restore-cli.ts` → `restoreBackup()`: runs the migrations, checks the database is unused,
  empties the starting rows the migrations add, loads tables parents-first in one transaction, and moves numbered
  columns past the restored numbers.
- Tests: `apps/api/test/backup.test.ts` (key checks, paging, nothing secret in the copy, full restore round trip,
  refusing a used database).
