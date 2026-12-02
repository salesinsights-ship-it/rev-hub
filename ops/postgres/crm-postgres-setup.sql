-- Rev Hub (Suraasa CRM): one-time PostgreSQL setup for a shared server (not needed on a single Windows computer,
-- where "Start CRM.bat" does all of this itself).
--
-- Creates two logins and the database:
--   crm_migrator  owns the database and its tables; used only to apply migrations (pnpm db:migrate)
--   crm_app       what the running CRM uses: read and write rows, cannot change tables
--
-- Run once as the PostgreSQL admin, after replacing both CHANGE_ME passwords with strong ones kept in a
-- password manager (never in chat or email):
--   psql -h <host> -U postgres -f ops/postgres/crm-postgres-setup.sql
-- Then apply the tables with MIGRATOR_DATABASE_URL=postgres://crm_migrator:...@<host>:5432/crm pnpm db:migrate

CREATE ROLE crm_migrator WITH LOGIN PASSWORD 'CHANGE_ME_MIGRATOR';
CREATE ROLE crm_app WITH LOGIN PASSWORD 'CHANGE_ME_APP';
CREATE DATABASE crm OWNER crm_migrator ENCODING 'UTF8' TEMPLATE template0;
\connect crm
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO crm_app;
-- Tables and sequences the migrator creates later are readable and writable by the app user.
ALTER DEFAULT PRIVILEGES FOR ROLE crm_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO crm_app;
ALTER DEFAULT PRIVILEGES FOR ROLE crm_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO crm_app;
