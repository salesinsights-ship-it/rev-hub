# Google sign-in setup (for the Google Workspace admin)

Nobody can sign in to the CRM until this is done. It is done once, by someone with admin rights on the
suraasa.com Google Workspace. It is free and takes about 10 minutes.

1. Open Google Cloud Console (console.cloud.google.com) signed in with a suraasa.com admin account.
2. Create a project named `suraasa-crm`.
3. Go to **APIs & Services → OAuth consent screen**. Choose **Internal** (only suraasa.com accounts can use it). App name: Suraasa CRM.
   Scopes: `openid`, `email`, `profile` only.
4. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**. Type: **Web application**.
   Add these exactly (Google allows plain `http` only for `localhost`):

   | Where the CRM runs | Authorised JavaScript origin | Authorised redirect URI |
   |---|---|---|
   | On a Windows computer (today's setup) | `http://localhost:3000` | `http://localhost:3000/api/auth/callback/google` |
   | On Vercel, live address | `https://crm.suraasa.com` | `https://crm.suraasa.com/api/auth/callback/google` |
   | On Vercel, until crm.suraasa.com is set up | `https://suraasa-crm.vercel.app` | `https://suraasa-crm.vercel.app/api/auth/callback/google` |
   | On Vercel, staging copy | `https://suraasa-crm-staging.vercel.app` | `https://suraasa-crm-staging.vercel.app/api/auth/callback/google` |
   | On a server of our own (optional) | `https://<crm address>` | `https://<crm address>/api/auth/callback/google` |

   If the Vercel names end up different (docs/vercel.md, Part 1), use those instead. One sign-in app covers all rows.

   The `localhost` pair works for every computer that runs the CRM with "Start CRM.bat", because each one
   serves the CRM to itself at `http://localhost:3000`. One sign-in app covers them all.
5. Google shows a **Client ID** (ends in `.apps.googleusercontent.com`) and a **Client secret**.
   Give both to the person running the CRM in person or through the company password manager, not by chat or email.
   - On a Windows computer: run "Start CRM" (the desktop shortcut). It asks for the two values once and keeps them
     only in the CRM folder's `.env` file on that computer.
   - On Vercel: paste them into the API project's Environment Variables (Production and Preview) as
     `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then redeploy (docs/vercel.md).
   - On a server: put them in the server's `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

Signing in also needs the person to be added in the CRM (Settings > Users and teams). The three first admins are
already added; they sign in first and add everyone else.
