# Suraasa CRM

Internal CRM for Suraasa's sales teams: contacts, school branches and groups, leads, and deals for TDC, SURE, HIRE and CPAT.
Zero cost to run: open-source software on Oracle Cloud's Always Free tier.

Design documents (approved 30 Nov 2026): Stage 4 architecture and database, Stage 5 screens. Links are in the project's approval register.

## What is in this repository

| Folder | What it is |
|---|---|
| `apps/web` | The website people use (Next.js) |
| `apps/api` | The server the website talks to (NestJS), including Google sign-in (Better Auth) |
| `packages/db` | Everything that touches the database: table definitions, migrations, and the org-isolation layer |
| `ops/mysql` | The one-time MySQL setup script used when the database is first created |
| `deploy` | Files to run the CRM on the Oracle VM (Docker, Caddy for HTTPS) |
| `docs` | How-to notes |

## Rules the code follows

- **Org isolation without row-level security.** MySQL has no row-level security, so every query goes through `TenantDb`
  (`packages/db/src/tenant.ts`), which always adds `org_id = <your org>`. A lint rule stops code outside `packages/db`
  from importing the database driver or writing raw SQL. Tests check that one org can never read, change or delete
  another org's rows. Foreign keys include `org_id`, so a row cannot point at another org's row.
- **Sign-in:** Google only. The email must be on an allowed domain (`suraasa.com`) and the person must already be added by an
  admin. Deactivated people cannot sign in. Sign-in never creates accounts.
- **Role permissions on the server.** Every record read and write checks the role's scope (all, team, own or none) from
  `role_permissions` (`packages/db/src/access.ts`), using the PRD section 5 matrix. Hiding a button is never the only guard.
- **Nothing is lost.** Every field change goes to `property_history`, every admin or record action to `audit_log`, and
  deleted records go to a recycle bin that admins can restore from.
- **No secrets in code.** All settings come from environment variables; see `.env.example`.

## Run it on your computer

Needs Node 22, pnpm 10 and MySQL 8 (or Docker).

```bash
pnpm install
docker compose up -d mysql            # or use your own MySQL 8
cp .env.example .env                  # then fill it in (local values are fine)
pnpm --filter @crm/db build
MIGRATOR_DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm pnpm db:migrate
pnpm --filter @crm/api build && pnpm --filter @crm/api start   # API on :4000
pnpm --filter @crm/web dev                                     # website on :3000
```

### Sample data (local only)

```bash
DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm pnpm --filter @crm/db sample-data                    # 2,000 contacts
DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm pnpm --filter @crm/db sample-data -- --contacts=50000
DATABASE_URL=mysql://root:localdev@127.0.0.1:3306/crm pnpm --filter @crm/db sample-data -- --remove
```

Made-up schools, contacts, leads and deals, all marked "Sample data" with example.com addresses. The script refuses any
host other than localhost, so it cannot touch the live database.

## Tests

```bash
TEST_DATABASE_URL=mysql://root:localdev@127.0.0.1:3306 pnpm test
```

Each test run makes a throwaway database, applies all migrations, and deletes it afterwards.

## Database changes

Add a new numbered file in `packages/db/migrations` (for example `0001_add_x.sql`). Never edit a file that has already run:
the migrator refuses changed files. MySQL cannot undo table changes, so keep each file small.
