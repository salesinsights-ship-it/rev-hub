# Suraasa CRM

Internal CRM for Suraasa's sales teams: contacts, school branches and groups, leads, deals for TDC, SURE, HIRE and CPAT,
tasks, CSV import and export, saved views and bulk edit. It costs nothing to run: open-source software on Oracle Cloud's
Always Free tier. It is for Suraasa staff only.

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
- **Data:** CSV import with column matching and an error report (50,000 rows in about 6 seconds), CSV export, saved
  views and bulk edit.
- **Working fast:** Ctrl+K (Cmd+K on Mac) searches every record type; `N` new record, `/` search the list,
  `G` then `H/T/C/S/G/L/D` to jump, `?` lists every shortcut.
- **Admin:** add people, roles and teams, switch off leavers with record hand-over, and edit pipelines and stages.

## Technology

| Part | What | Version |
|---|---|---|
| Website | Next.js (App Router) with React | 15.5 / 19.1 |
| API | NestJS on Node.js | 11 / 22 |
| Sign-in | Better Auth with Google (Workspace accounts only) | 1.3 |
| Database | MySQL (Oracle MySQL HeatWave Always Free in live) through Drizzle ORM | 8.4 / 0.44 |
| Hosting | One Oracle Always Free VM: Docker Compose, Caddy for HTTPS | |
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
| `ops/mysql` | One-time MySQL setup script for a new database server (users and grants) |
| `deploy` | Docker, Docker Compose and Caddy files for the Oracle VM, plus the optional staging copy |
| `docs` | How-to notes, such as the Google sign-in setup |

## Rules the code follows

- **Org isolation without row-level security.** Every query goes through `TenantDb` (`packages/db/src/tenant.ts`), which
  always adds `org_id`. A lint rule stops code outside `packages/db` from importing the database driver or writing raw SQL.
- **Sign-in:** Google only, `suraasa.com` accounts only, and only people an admin has added. Sign-in never creates accounts.
  No passwords are stored.
- **Permissions on the server.** Every read and write checks the role's scope (all, team, own or none) in
  `role_permissions` (`packages/db/src/access.ts`). Hiding a button is never the only guard.
- **Nothing is lost.** Field changes go to `property_history`, admin and record actions to `audit_log`, deleted records to
  a recycle bin.
- **No secrets in code.** Every setting comes from environment variables (below).

## Run it on your computer

Needs Node 22, pnpm 10 and MySQL 8 (or Docker).

```bash
pnpm install
docker compose up -d mysql                 # or your own MySQL 8
cp .env.example .env                       # fill in local values (see the table below)
pnpm --filter @crm/db build
MIGRATOR_DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm pnpm db:migrate
pnpm --filter @crm/api build && pnpm --filter @crm/api start   # API on :4000 (reads .env)
pnpm --filter @crm/web dev                                     # website on :3000, forwards /api to :4000
```

Google sign-in needs a real OAuth client. For local work without one, see "Browser checks" below for how the tests sign in.

### Sample data (local only)

```bash
DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm pnpm --filter @crm/db sample-data                   # 2,000 contacts
DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm pnpm --filter @crm/db sample-data --contacts=50000
DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm pnpm --filter @crm/db sample-data --remove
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
| `GOOGLE_CLIENT_ID` | Google OAuth client for sign-in | Yes | No | `.env` |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret | Yes | Yes | `.env` |
| `GOOGLE_HOSTED_DOMAIN` | Shows only `suraasa.com` accounts on Google's picker (the server still checks) | Recommended | No | `.env` |
| `API_INTERNAL_URL` | How the website's server reaches the API (`http://api:4000` in Docker) | Yes | No | Set in `deploy/docker-compose.*.yml` |
| `PORT` | API port | No (4000) | No | `.env` |
| `TEST_DATABASE_URL` | MySQL server for the automated tests (they create and drop their own databases) | Tests only | Local only | Your shell; CI sets it |
| `E2E_DATABASE_URL`, `E2E_BASE_URL` | Database and address for the browser checks (local databases only) | Browser checks only | Local only | Your shell; CI sets it |
| `PROXY_API` | `1` makes a production build of the website forward `/api` itself (CI only; live uses Caddy) | No | No | CI |

Nothing is prefixed `NEXT_PUBLIC_`, so no setting reaches the browser. Keep real values in a password manager and in the
server's `.env` file only. `.env` files are ignored by Git and Docker.

## Database changes

Add a new numbered file in `packages/db/migrations` (for example `0003_add_x.sql`). Never edit a file that has already
run: the migrator checks each file's checksum and refuses changed files. MySQL cannot roll back table changes, so keep
each file small, make it safe to re-run, and take a backup (below) before applying it to the live database.

```bash
MIGRATOR_DATABASE_URL=... pnpm db:migrate
```

## Checks

```bash
pnpm lint
pnpm typecheck
TEST_DATABASE_URL=mysql://root:localdev@127.0.0.1:3306 pnpm test   # database and API tests on throwaway databases
pnpm build
```

### Browser checks

`pnpm e2e` drives a real browser through the main workflows: create, search, edit and assign a lead; qualify it and change
the deal stage; add and complete follow-ups; filter, sort and page; open linked records; invalid input; a failed request;
and a sales rep trying to edit someone else's record. It needs the API and website running on a database with sample data:

```bash
E2E_DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm BETTER_AUTH_SECRET=<same as the API> pnpm e2e
```

It signs in by writing a short-lived session row, so it refuses any database that is not on localhost. GitHub Actions
runs all of the above, including the browser checks, on every pull request.

## GitHub workflow

- `main` is what runs live. Work happens on a branch and goes in through a pull request.
- Every pull request runs lint, typecheck, tests, the build and the browser checks. Merge only when they pass.
- Never force-push `main` or commit `.env` files. If a secret is ever committed, change it at its source (Google, the
  database) at once: deleting the file is not enough, because it stays in the history.

## Deploy (Oracle Always Free VM)

Decided 1 Dec 2026: the live CRM runs on one Oracle Always Free VM, with the database on Oracle MySQL HeatWave Always Free.
Both stay inside one private Oracle network; only Caddy (ports 80 and 443) is open to the internet.

First time:

1. Create the HeatWave database and run `ops/mysql/crm-mysql-setup.sql` once (creates the app and migrator users).
2. Have the Workspace admin create the Google sign-in app (`docs/google-sign-in.md`) with
   `https://<CRM_HOST>/api/auth/callback/google` as the redirect address.
3. On the VM: install Docker, clone this repository, `cp .env.example .env` and fill it in.
4. Point the CRM's DNS name at the VM's public IP.
5. Apply migrations, then start everything:

```bash
docker compose --env-file .env -f deploy/docker-compose.prod.yml run --rm api node node_modules/@crm/db/dist/migrate-cli.js
docker compose --env-file .env -f deploy/docker-compose.prod.yml up -d --build
```

Each release: back up, `git pull` on `main`, apply migrations as above, then `up -d --build`. Afterwards check that
`https://<CRM_HOST>/api/health` says `{"ok":true,"db":true}`, sign in, and open a contact, a deal and the Tasks page.

### Staging

A second copy on the same VM, for checking a branch before it is merged. It uses its own database schema
(`crm_staging`), its own `.env.staging` (own `BETTER_AUTH_SECRET`, `APP_URL`, and the staging address added to the Google
sign-in app), and the live Caddy serves it on `STAGING_HOST`:

```bash
cp deploy/sites/staging.caddy.example deploy/sites/staging.caddy      # once
git checkout <branch>
docker compose --env-file .env.staging -f deploy/docker-compose.staging.yml up -d --build
```

Never point staging at the live schema or load live customer data into it without approval.

### Backups

Turn on automatic daily backups for the HeatWave DB system when it is created. Before a migration, also take a manual backup in the Oracle console
(MySQL > DB system > Backups > Create).

## Troubleshooting

| Problem | What to check |
|---|---|
| "Your account has not been added to the CRM yet" | An admin must add the person under Settings > Users and teams first |
| Sign-in loops back to the sign-in page | `APP_URL` must match the address in the browser exactly, including `https` |
| Google says "redirect_uri_mismatch" | Add `https://<host>/api/auth/callback/google` to the Google OAuth client |
| API will not start: "Missing setting X" | Add X to `.env`; `BETTER_AUTH_SECRET` must be at least 32 characters |
| `/api/health` shows `"db":false` | Database address, user or password in `DATABASE_URL`; the VM must be in the database's network |
| Migrator refuses a file | A migration that already ran was edited. Put the change in a new numbered file |
| An import stops part-way | Download the problems CSV from the Import page, fix those rows, and import just them |
| Pages work locally but `/api` 404s in a production build | Production expects Caddy to route `/api`; locally use `pnpm --filter @crm/web dev` |

## Security notes

- Internal only: Google sign-in limited to `suraasa.com`, admin-added people only, sessions in the database (switching
  someone off signs them out everywhere), rate-limited sign-in.
- Permissions are checked on the server for every record; the browser checks include a sales rep trying to edit another
  person's record through the API.
- The database has no public address. The app user cannot change tables; only the migrator user can.
- Caddy sets HTTPS, HSTS, `nosniff`, `DENY` framing and a strict referrer policy. The CRM asks search engines not to index it.
- CSV exports guard against spreadsheet formula injection, and every export is logged.
