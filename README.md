# Rev Hub

> **Start with [CLAUDE.md](CLAUDE.md)**: the complete, current guide to this project (setup anywhere, architecture,
> rules, deployment, REVHUB Google Sheet, history and open items). Where this README differs, CLAUDE.md is current.

Suraasa's CRM. The product is called Rev Hub; the repository, packages and database keep the name suraasa-crm.

Internal CRM for Suraasa's sales teams: contacts, school branches and groups, leads, deals for TDC, SURE, HIRE and CPAT,
tasks, CSV import and export, saved views and bulk edit. It costs nothing to run: open-source software with a
PostgreSQL database, running on one Windows computer. It is for Suraasa staff only.

**To run it on a Windows computer, follow [docs/windows-setup.md](docs/windows-setup.md)**: download, double-click
`Start CRM.bat`, done.

Design documents, approvals and decisions are in the project's approval register.

## Main features

- **Records:** school groups, school branches, contacts, leads and deals share one engine: search, filters, sorting,
  pagination (50 to 200 rows), field history, an audit log, duplicate warnings and a recycle bin.
- **Leads:** New, Attempting, Connected, Qualified, Disqualified. "Qualify and create deal" opens a deal in the
  product's pipeline, linked to the lead's contact and school branch.
- **Deals:** one pipeline per product, a drag-and-drop board, stage history, and close rules (Closed won needs the amount
  and close date; Closed lost needs a reason).
- **Tasks:** calls, emails, WhatsApp follow-ups and to-dos with due times in India time, on records and on a Tasks page.
- **Home:** your overdue and due-today tasks, new leads assigned to you, and your open deals by stage.
- **Data:** CSV import with column matching and an error report (50,000 rows in about 9 seconds), CSV export, saved
  views and bulk edit.
- **Working fast:** Ctrl+K (Cmd+K on Mac) searches every record type; `N` new record, `/` search the list,
  `G` then `H/T/C/S/G/L/D` to jump, `?` lists every shortcut.
- **Admin:** add people, roles and teams, switch off leavers with record hand-over, and edit pipelines and stages.

## Technology

| Part | What | Version |
|---|---|---|
| Website | Next.js (App Router) with React | 15.5 / 19.1 |
| API | NestJS on Node.js | 11 / 22 |
| Sign-in | Better Auth: email + password, optional Google (suraasa.com) | 1.7 |
| Database | PostgreSQL (Neon in production) through Drizzle ORM and node-postgres | 17 / 0.45 / 8.23 |
| Hosting | Production: Vercel (projects `web` and `api`) + Neon. Also runs on one Windows computer (`Start CRM.bat`) or a server with Docker Compose and Caddy | |
| Checks | ESLint, TypeScript, Vitest (database and API), Playwright (browser workflows), GitHub Actions | |

The design system (colours, type, spacing, components) lives in `apps/web/app/globals.css` and
`apps/web/components/ui.tsx`. Colours follow www.suraasa.com until brand.suraasa.com publishes its colour and type pages.

## Project structure

| Folder | What it is |
|---|---|
| `apps/web` | The website people use. `app/` holds the screens, `components/` the shared building blocks, `lib/` API helpers |
| `apps/api` | The server the website talks to, including Google sign-in. All routes are under `/api` |
| `packages/db` | Everything that touches the database: tables, numbered SQL migrations, permissions, record rules, import and export |
| `e2e` | Browser checks of the main workflows |
| `ops/postgres` | One-time PostgreSQL setup script for a shared database server (users and grants) |
| `scripts/local`, `scripts/windows` | The one-click setup: `Start CRM.bat` runs `setup-crm.ps1`, which runs `setup.mjs` and `start.mjs` |
| `deploy` | Docker, Docker Compose and Caddy files for an optional server, plus a staging copy |
| `docs` | How-to notes, such as the Google sign-in setup |

## Rules the code follows

- **Org isolation in the app.** Every query goes through `TenantDb` (`packages/db/src/tenant.ts`), which
  always adds `org_id`. A lint rule stops code outside `packages/db` from importing the database driver or writing raw SQL.
- **Sign-in:** Google only, `suraasa.com` accounts only, and only people an admin has added. Sign-in never creates accounts.
  No passwords are stored.
- **Permissions on the server.** Every read and write checks the role's scope (all, team, own or none) in
  `role_permissions` (`packages/db/src/access.ts`). Hiding a button is never the only guard.
- **Nothing is lost.** Field changes go to `property_history`, admin and record actions to `audit_log`, deleted records to
  a recycle bin.
- **No secrets in code.** Every setting comes from environment variables (below).

## Run it on your computer

On Windows, `Start CRM.bat` does everything below by itself ([docs/windows-setup.md](docs/windows-setup.md)).
`node scripts/local/setup.mjs` and `node scripts/local/start.mjs` do the same on Mac or Linux once PostgreSQL runs.

By hand: needs Node 22, pnpm 10 and PostgreSQL 16 or 17 (or Docker).

```bash
pnpm install
docker compose up -d postgres              # or your own PostgreSQL
cp .env.example .env                       # fill in local values (see the table below)
pnpm --filter @crm/db build
MIGRATOR_DATABASE_URL=postgres://postgres:localdev@127.0.0.1:5432/suraasa_crm pnpm db:migrate
pnpm --filter @crm/api build && pnpm --filter @crm/api start   # API on :4000 (reads .env)
pnpm --filter @crm/web dev                                     # website on :3000, forwards /api to :4000
```

Google sign-in needs a real OAuth client (`docs/google-sign-in.md`). Without one the CRM still starts and people sign in
with their email and a password instead (`docs/password-sign-in.md`, including how the very first admin gets in).

### Sample data (local only)

```bash
DATABASE_URL=postgres://postgres:localdev@127.0.0.1:5432/suraasa_crm pnpm --filter @crm/db sample-data                   # 2,000 contacts
DATABASE_URL=postgres://postgres:localdev@127.0.0.1:5432/suraasa_crm pnpm --filter @crm/db sample-data --contacts=50000
DATABASE_URL=postgres://postgres:localdev@127.0.0.1:5432/suraasa_crm pnpm --filter @crm/db sample-data --remove
```

Made-up schools, contacts, leads and deals, all marked "Sample data" with example.com addresses. The script refuses any
host other than localhost, so it cannot touch the live database.

## Environment variables

| Variable | What it is for | Needed | Secret | Where it is set |
|---|---|---|---|---|
| `DATABASE_URL` | API's database connection (app user with read and write only) | Yes | Yes | `.env` on the server; local `.env` |
| `MIGRATOR_DATABASE_URL` | Connection used only to apply migrations (can change tables) | For migrations | Yes | `.env` on the server; local `.env` |
| `APP_URL` | Public address of the CRM; sign-in only trusts this origin | Yes | No | `.env` |
| `CRM_HOST` | Host name Caddy serves and gets a free HTTPS certificate for | Live only | No | `.env` (read by Docker Compose) |
| `STAGING_HOST` | Host name of the optional staging copy | No | No | `.env` |
| `BETTER_AUTH_SECRET` | Signs session cookies; 32+ random characters, different per environment | Yes | Yes | `.env` |
| `GOOGLE_CLIENT_ID` | Google OAuth client for sign-in; while unset, only email-and-password sign-in works | For Google sign-in | No | `.env` |
| `FIRST_ADMIN_EMAIL` | Who gets first-admin temporary passwords, comma-separated (`docs/password-sign-in.md`); default: Shrayansh and Manish | No | No | `.env` |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret | For Google sign-in | Yes | `.env` |
| `GOOGLE_HOSTED_DOMAIN` | Shows only `suraasa.com` accounts on Google's picker (the server still checks) | Recommended | No | `.env` |
| `API_INTERNAL_URL` | How the website's server reaches the API (`http://api:4000` in Docker; the API project's address on Vercel) | Yes | No | `deploy/docker-compose.*.yml`; Vercel website project |
| `PORT` | API port | No (4000) | No | `.env` |
| `HOST` | Address the API answers on; the Windows setup uses `127.0.0.1` (this computer only) | No (all) | No | `.env` |
| `TEST_DATABASE_URL` | PostgreSQL server for the automated tests (any database on it; the login needs CREATEDB) (they create and drop their own databases) | Tests only | Local only | Your shell; CI sets it |
| `E2E_DATABASE_URL`, `E2E_BASE_URL` | Database and address for the browser checks (local databases only) | Browser checks only | Local only | Your shell; CI sets it |
| `PROXY_API` | `1` makes a production build of the website forward `/api` itself (Windows setup and CI; a server uses Caddy) | No | No | Setup, CI |
| `NEXT_STANDALONE` | `1` builds the self-contained website used by the server image | No | No | `deploy/Dockerfile.web` |
| `PG_POOL_MAX` | Most database connections each running copy of the API opens | No (10; use 5 on Vercel) | No | `.env`; Vercel API project |
| `NEXT_PUBLIC_IMPORT_MAX_MB` | Largest CSV import file in MB, shown and checked in the browser | No (25; set 4 on Vercel) | No | Vercel website project |

Only `NEXT_PUBLIC_IMPORT_MAX_MB` reaches the browser (it is not secret). Keep real values in a password manager and in
the server's or computer's `.env` file, or in Vercel's Environment Variables, only. On Vercel the per-project and
per-environment values are listed in [docs/vercel.md](docs/vercel.md). `.env` files are ignored by Git and Docker.

## Database changes

Add a new numbered file in `packages/db/migrations` (for example `0003_add_x.sql`). Never edit a file that has already
run: the migrator checks each file's checksum and refuses changed files. Each file runs in one transaction, so a failed
migration changes nothing. Keep each file small, make it safe to re-run, and take a backup (below) before applying it.

```bash
MIGRATOR_DATABASE_URL=... pnpm db:migrate
```

## Checks

```bash
pnpm lint
pnpm typecheck
TEST_DATABASE_URL=postgres://postgres:localdev@127.0.0.1:5432/postgres pnpm test   # database and API tests on throwaway databases
pnpm build
```

### Browser checks

`pnpm e2e` drives a real browser through the main workflows: create, search, edit and assign a lead; qualify it and change
the deal stage; add and complete follow-ups; filter, sort and page; open linked records; invalid input; a failed request;
and a sales rep trying to edit someone else's record. It needs the API and website running on a database with sample data:

```bash
E2E_DATABASE_URL=postgres://postgres:localdev@127.0.0.1:5432/suraasa_crm BETTER_AUTH_SECRET=<same as the API> pnpm e2e
```

It signs in by writing a short-lived session row, so it refuses any database that is not on localhost. GitHub Actions
runs all of the above, including the browser checks, on every pull request.

## GitHub workflow

- `main` is what runs live. Work happens on a branch and goes in through a pull request.
- Every pull request runs lint, typecheck, tests, the build and the browser checks. Merge only when they pass.
- Never force-push `main` or commit `.env` files. If a secret is ever committed, change it at its source (Google, the
  database) at once: deleting the file is not enough, because it stays in the history.

## Where it runs

- **Vercel** (chosen 1 Dec 2026, Pro plan) with a hosted PostgreSQL on **Neon**: two Vercel projects from this
  repository, the website (`apps/web`) and the API (`apps/api`, NestJS as one Vercel Function). Each API deploy brings
  its environment's database tables up to date first. Setup, every setting for Production and Preview, and the limits
  (4 MB imports, Neon free plan) are in [docs/vercel.md](docs/vercel.md). `vercel build` for both is checked in CI.
- **One Windows computer** with PostgreSQL on the same computer ([docs/windows-setup.md](docs/windows-setup.md)): a
  private development and test copy. Each start through the desktop shortcut pulls `main`, applies new migrations,
  re-runs the tests and rebuilds when the code changed, then starts. It does not sync with Vercel.

### Optional: a shared server later

The `deploy` folder runs the same CRM on any Linux server with Docker Compose and Caddy (HTTPS), so colleagues can use
it from their own computers. Not in use today, and it needs approval first.

1. Create the database with `ops/postgres/crm-postgres-setup.sql` (an app user and a migrator user).
2. Add `https://<CRM_HOST>` and `https://<CRM_HOST>/api/auth/callback/google` to the Google sign-in app.
3. On the server: install Docker, clone this repository, `cp .env.example .env` and fill it in, point DNS at it.
4. Apply migrations, then start everything:

```bash
docker compose --env-file .env -f deploy/docker-compose.prod.yml run --rm api node node_modules/@crm/db/dist/migrate-cli.js
docker compose --env-file .env -f deploy/docker-compose.prod.yml up -d --build
```

Afterwards check that `https://<CRM_HOST>/api/health` says `{"ok":true,"db":true}`, sign in, and open a contact, a deal
and the Tasks page. A staging copy for checking branches is in `deploy/docker-compose.staging.yml`
(`cp deploy/sites/staging.caddy.example deploy/sites/staging.caddy` once; own `.env.staging`, own database). Never point
staging at the live database or load live customer data into it without approval.

### Backups

Nothing is backed up automatically yet. To copy the whole database to one file on the Windows computer (PowerShell, in the
CRM folder; the password is in `.env`):

```powershell
& "C:\Program Files\PostgreSQL\17\bin\pg_dump.exe" -h 127.0.0.1 -U suraasa_crm -F c -f "$HOME\Documents\crm-backup.dump" suraasa_crm
```

Take one before any update that adds a migration, and keep copies off the computer.

## Troubleshooting

| Problem | What to check |
|---|---|
| "Your account has not been added to the CRM yet" | An admin must add the person under Settings > Users and teams first |
| Sign-in loops back to the sign-in page | `APP_URL` must match the address in the browser exactly (Windows: `http://localhost:3000`, not `127.0.0.1`) |
| Google says "redirect_uri_mismatch" | Add `http://localhost:3000/api/auth/callback/google` (Windows computer) or `https://<host>/api/auth/callback/google` (server) to the Google OAuth client |
| Sign-in page: "Google sign-in is not set up on this CRM yet" | `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are empty; see `docs/google-sign-in.md` |
| API will not start: "Missing setting X" | Add X to `.env`; `BETTER_AUTH_SECRET` must be at least 32 characters |
| `/api/health` shows `"db":false` | Is PostgreSQL running (Windows: Services, `postgresql-x64-17`)? Then the address, user or password in `DATABASE_URL` |
| Migrator refuses a file | A migration that already ran was edited. Put the change in a new numbered file |
| An import stops part-way | Download the problems CSV from the Import page, fix those rows, and import just them |
| Pages work locally but `/api` 404s in a production build | Production expects Caddy to route `/api`; locally use `pnpm --filter @crm/web dev` |

## Security notes

- Internal only: Google sign-in limited to `suraasa.com`, admin-added people only, sessions in the database (switching
  someone off signs them out everywhere), rate-limited sign-in.
- Permissions are checked on the server for every record; the browser checks include a sales rep trying to edit another
  person's record through the API.
- On the Windows computer the CRM and its database answer only on that computer (`127.0.0.1`); PostgreSQL's Windows
  installer only allows logins from the same computer. On a shared server, the app user cannot change tables; only the
  migrator user can.
- Caddy sets HTTPS, HSTS, `nosniff`, `DENY` framing and a strict referrer policy. The CRM asks search engines not to index it.
- CSV exports guard against spreadsheet formula injection, and every export is logged.
