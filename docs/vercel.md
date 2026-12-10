# Putting the CRM on Vercel

This page has two parts. **Part 1** is what you do yourself, in plain words. **Part 2** is the reference: how it fits
together, every setting for Production and Preview, and what is different from running it on your own computer.

Never send anyone (including Claude) a password, a database address with its password in it, a card number or a
Google Client secret. You paste them straight into Vercel's settings, where only your team can see them.

---

## Part 1: what you do yourself

It takes about 45 minutes. You need a suraasa.com Google account, the GitHub account that can open
`salesinsights-ship-it/suraasa-crm`, and a payment card for Vercel Pro.

### A. The database (Neon, free)

1. Go to <https://neon.com>, click **Sign up**, and sign up with your suraasa.com Google account. Accept Neon's terms
   yourself if you agree with them.
2. Create a project: name `suraasa-crm`, PostgreSQL **17**, region **AWS Asia Pacific (Singapore)**.
3. Neon creates a database branch called `main`. This is the **Production** database.
4. Open **Branches**, click **New branch**, name it `preview`, made from `main`. This is the **Preview** database.
   Make it now, while `main` is still empty, so no real data is ever copied into it.
5. For each branch (`main` and `preview`), open **Connect** and copy two addresses into a private note on your
   own computer:
   - with **Connection pooling ON**: the address has `-pooler` in it. This is that branch's `DATABASE_URL`.
   - with **Connection pooling OFF**: the same address without `-pooler`. This is that branch's `MIGRATOR_DATABASE_URL`.

### B. Vercel (Pro, paid)

1. Go to <https://vercel.com/signup> and sign up with the GitHub account above. Choose **Pro** and enter your card
   yourself. Vercel asks GitHub for access: allow it for the `suraasa-crm` repository.
2. **First project, the API.** Click **Add New → Project**, pick `suraasa-crm`, then:
   - Project name: `suraasa-crm-api`
   - Root Directory: `apps/api` (Vercel then shows the framework as NestJS)
   - Open **Environment Variables** and add the API settings from the table in Part 2 (Production values).
   - Click **Deploy**. When it finishes, its address is `https://suraasa-crm-api.vercel.app` (or similar: note it).
3. In that project open **Settings → Deployment Protection** and turn **Vercel Authentication** off. The website
   has to reach the API; the API itself still refuses anyone who has not signed in to the CRM.
4. **Second project, the website.** Again **Add New → Project**, pick `suraasa-crm`, then:
   - Project name: `suraasa-crm`
   - Root Directory: `apps/web` (framework: Next.js)
   - Environment Variables: the website settings from the table in Part 2 (Production values).
   - Click **Deploy**.
5. In each project open **Settings → Environment Variables** and add the **Preview** values from Part 2 as well.
6. **Staging address** (lets you try changes before they go live): in each project, **Settings → Domains**, add
   - website: `suraasa-crm-staging.vercel.app`, connected to Git branch `staging`
   - API: `suraasa-crm-api-staging.vercel.app`, connected to Git branch `staging`

   If a name is taken, pick another and use it everywhere these names appear on this page.
7. **Your own address (optional, recommended):** in the website project, **Settings → Domains**, add
   `crm.suraasa.com`. Vercel shows one DNS record; whoever manages suraasa.com's DNS adds it. Until then the CRM
   lives at `https://suraasa-crm.vercel.app`; use that as `APP_URL` instead, and change it later.

### C. Google sign-in (your Workspace admin)

Until this is done, people sign in with email and password instead: see [password-sign-in.md](password-sign-in.md)
for how the first admin gets in. Send the admin [google-sign-in.md](google-sign-in.md). They add the addresses
from its table for Vercel, then give you the **Client ID** and **Client secret** in person or through the company
password manager. You paste them into the API project's environment variables (both Production and Preview), then
in **Deployments** click **⋯ → Redeploy** on the latest one.

### D. Check it works

Open `https://<your address>/api/health`. It must say `{"ok":true,"db":true}`. Then sign in with your suraasa.com
account (Anisha, Shrayansh and Manish are already CRM admins and add everyone else under Settings > Users and teams).
Tell Claude the address and it checks the live site.

---

## Part 2: reference

### How it fits together

```
browser ──> suraasa-crm (website, Vercel, Next.js) ──/api/*──> suraasa-crm-api (API, Vercel, NestJS) ──> Neon PostgreSQL
```

- Two Vercel projects from the one repository. The browser only ever talks to the website; the website passes every
  `/api/...` request on to the API project, so sign-in cookies stay on one address.
- The API is the existing NestJS app, unchanged in what it does. Vercel runs the whole app as one Vercel Function
  (Vercel supports NestJS directly; entry `apps/api/src/main.ts`). No endpoints were replaced or stubbed.
- On every deploy of the API, `scripts/vercel/migrate-on-deploy.mjs` brings that environment's database tables up to
  date before the new version goes live. Migrations only add, run in a transaction, and stop the deploy if they fail.
- Both projects run in Singapore (`sin1`, set in each `vercel.json`), next to the Neon database.

### Settings for the API project (`suraasa-crm-api`)

| Name | Production | Preview |
|---|---|---|
| `DATABASE_URL` | Neon `main`, pooled address (has `-pooler`) | Neon `preview`, pooled address |
| `MIGRATOR_DATABASE_URL` | Neon `main`, direct address (no `-pooler`) | Neon `preview`, direct address |
| `PG_POOL_MAX` | `5` | `5` |
| `APP_URL` | `https://crm.suraasa.com` (or `https://suraasa-crm.vercel.app`) | `https://suraasa-crm-staging.vercel.app` |
| `BETTER_AUTH_SECRET` | 32+ random characters, made once (for example `openssl rand -base64 32`) | a **different** random value |
| `GOOGLE_CLIENT_ID` | from the Workspace admin (leave unset until then) | same value |
| `GOOGLE_CLIENT_SECRET` | from the Workspace admin (leave unset until then) | same value |
| `GOOGLE_HOSTED_DOMAIN` | `suraasa.com` | `suraasa.com` |
| `FIRST_ADMIN_EMAIL` | optional, see [password-sign-in.md](password-sign-in.md) | leave empty |
| `INTEGRATIONS_ENCRYPTION_KEY` | optional, 32+ random chars for saved email/integration secrets | leave empty |
| `CRON_SECRET` | optional, 16+ random chars (lets Vercel Cron run `/api/integrations/cron`) | leave empty |
| `BACKUP_KEY` | 32+ random characters, see [google-sheet-backup.md](google-sheet-backup.md) | leave empty |
| `PG_CONNECT_TIMEOUT_MS` | optional, `5000` (ms to wait for Neon cold start) | `5000` |

Do not set `PORT` or `HOST` on Vercel. `APP_URL` must be exactly the address people open, with no slash at the end.

### Settings for the website project (`suraasa-crm`)

| Name | Production | Preview |
|---|---|---|
| `API_INTERNAL_URL` | `https://suraasa-crm-api.vercel.app` (the API project's production address) | `https://suraasa-crm-api-staging.vercel.app` |
| `NEXT_PUBLIC_IMPORT_MAX_MB` | `4` | `4` |

The website build stops with a clear message if `API_INTERNAL_URL` is missing.

### Preview and staging

- Every branch and pull request gets a Preview deployment of both projects, using the Neon `preview` database.
- Sign-in works only at the fixed staging address (`suraasa-crm-staging.vercel.app`, from branch `staging`),
  because Google only returns people to addresses listed in the sign-in app. Other preview addresses build and
  show pages, but cannot sign in.
- Preview websites talk to the staging API. Never point Preview settings at the Production database.

### What is different from running it on your own computer

| | Your Windows computer | Vercel |
|---|---|---|
| Who can open it | only that computer | anyone at Suraasa who is a CRM user, from anywhere |
| Largest import file | 25 MB (about 100,000 rows) | **4 MB** per file (roughly 20,000 to 40,000 rows): Vercel caps each request at 4.5 MB. Bigger files must be split; the import screen says so. Vercel has a 20 MB option in beta for Pro with 4 GB function memory, not set up here. |
| Long imports | no limit | must finish within the function time limit (300 seconds by default on Pro); 50,000 contacts took about 9 seconds in tests |
| First request after a quiet spell | instant | a second or two slower: Neon's free plan pauses the database after 5 idle minutes, and the API starts up again |
| Sign-in attempt limit | per computer | counted separately by each running copy of the API, so it is looser |
| Backups | your own `pg_dump` copies | Neon free keeps 6 hours of history only. A nightly copy goes to Google Drive and a Google Sheet ([google-sheet-backup.md](google-sheet-backup.md)) |
| Cost | free | Vercel Pro (paid, per team member); Neon free |

**Neon free plan limits** (per project): 1 GB of data, 100 compute-hours a month, 10 branches. If the compute hours
run out, Neon pauses the database until the next month and the CRM stops working. Watch **Usage** in Neon; moving to
its paid plan lifts this.

### Your Windows copy

The copy on your computer keeps working exactly as before, as a private development and test copy with its own
database. It does not sync with Vercel. If you have started entering real records there and want them on Vercel,
move them **once, before anyone starts using the Vercel copy**: tell the CRM team first. It is done by copying the
whole local database to one file on your computer and loading it into an empty Neon database, then pointing the API
at it. You run the commands and paste the Neon address on your own computer; nobody needs your passwords. Records
added to the Vercel copy before the move would be lost by it, which is why it has to come first.

### Copying the Vercel database to a file (backup)

From any computer with PostgreSQL 17 installed, using the **direct** Neon address for `main`:

```powershell
& "C:\Program Files\PostgreSQL\17\bin\pg_dump.exe" -F c -f "$HOME\Documents\crm-backup.dump" "<direct address>"
```

### What was checked before handing over

- `vercel build` for both projects from a fresh copy of the repository, as Vercel runs it (also a CI job,
  `vercel-build`). The API's build output was started on its own and answered `/api/health` with the database up.
- The deploy-time database update created all tables in an empty database.
- 62 unit tests pass with the changes.
- Not checked: a real deployment on Vercel, a real Neon database, and Google sign-in on the live address. Those need
  the accounts in Part 1.
