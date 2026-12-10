# Signing in with email and password

The CRM has two ways to sign in, side by side:

- **Continue with Google**: works once the Google Workspace admin has made the Google sign-in app
  ([google-sign-in.md](google-sign-in.md)). Until then that button says Google is not set up.
- **Sign in with email**: a suraasa.com email address and a password. This needs no Google Cloud, no email service
  and no other account. It works on its own, today.

The rules are the same for both: only suraasa.com addresses, only people an admin has added, nobody can sign
themselves up, and anyone switched off cannot get in. Each person keeps their role and sees only their own
organisation's data.

## The very first sign-in (first admins)

A new database has admins already added, but nobody has a password. So when the CRM's API starts and nobody has
chosen a password yet, it makes a **temporary password** for each first admin and writes it **only** in the API's
log. Nobody else sees it: it is not in the code, the chat or any email.

The first admins are **Shrayansh Sood (shrayansh.sood@suraasa.com)** and **Manish Pandey (manish@suraasa.com)**,
both Super Admins. To use different people, in Vercel open the **api** project → **Settings → Environment
Variables**, add `FIRST_ADMIN_EMAIL` with one or more suraasa.com addresses separated by commas (Production), save,
then **Deployments → ⋯ → Redeploy**. Each address is made a Super Admin, and added if it is not in the CRM yet.
This only matters before anyone has chosen a password.

1. Open `https://web-rho-one-73.vercel.app/api/health` once. That starts the API. It should say
   `{"ok":true,"db":true}`.
2. In Vercel open the **api** project → **Logs**. Search for `FIRST ADMIN`. There is one block per first admin:

   ```
   ==================== FIRST ADMIN SIGN-IN ====================
     Email:              manish@suraasa.com
     Temporary password: abcd-efgh-jkmn-pqrs
   ```

3. Give each admin their own block in person or on a call (not by email or chat). They open the CRM, type their
   email and temporary password under **Sign in with email**, and click **Sign in with email**.
4. The CRM asks them to **choose their own password** (at least 10 characters) before anything else opens. As soon
   as one admin has done that, the log messages stop for good; that admin can then give anyone else a password
   from the users page (below).

If you cannot find the message (Vercel keeps logs only for a short time on the free plan), wait an hour after the last message, then
**Redeploy** the api project and repeat steps 1 and 2: a fresh temporary password is made for any first admin who
has not signed in with theirs yet, and their old one stops working. Always use the newest message.

## Adding people and forgotten passwords

An admin (Super Admin or Org Admin) does both from **Settings → Users and teams**:

1. Add the person (name, suraasa.com email, role, team), as before.
2. Click **Set password** in their row, then **Make temporary password**. The CRM shows a temporary password
   **once**. Give it to them in person or on a call, not by email or chat.
3. They sign in with their email and that password, and must choose their own straight away.

For a forgotten password, do the same: **Set password** gives them a new temporary one. Their old password stops
working and they are signed out everywhere. There is no "forgot password" email, because that would need an email
service and another account.

Anyone can change their own password from **Change password** at the bottom of the menu.

## What is stored

- Passwords are stored only as scrypt hashes, Better Auth's standard method; nobody, including admins, can read
  them back.
- Temporary passwords are 16 random letters and digits (about 80 bits), shown once.
- The audit log records who reset whose password and when, never the password itself.
- Better Auth limits sign-in attempts (3 every 10 seconds from one address).

## Technical notes

- `emailAndPassword` is enabled in `apps/api/src/auth.ts` with `disableSignUp: true`; the hash lives on the
  `credential` row of `auth_accounts.password` (migration `0001_password_sign_in.sql`).
- `users.must_change_password` makes the API answer 403 to everything except `GET /api/me` and
  `POST /api/me/password` until the person has chosen a password; the website sends them to `/change-password`.
- First-admin setup: `ensureFirstAdmin` in `packages/db/src/passwords.ts`, run from `apps/api/src/main.ts`.
- Tests: `apps/api/test/password.test.ts`, and the browser check `e2e/password-sign-in.mjs`.
