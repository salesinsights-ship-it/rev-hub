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
   | On a server later (optional) | `https://<crm address>` | `https://<crm address>/api/auth/callback/google` |

   The `localhost` pair works for every computer that runs the CRM with "Start CRM.bat", because each one
   serves the CRM to itself at `http://localhost:3000`. One sign-in app covers them all.
5. Google shows a **Client ID** (ends in `.apps.googleusercontent.com`) and a **Client secret**.
   Give both to the person running the CRM in person or through the company password manager, not by chat or email.
   - On a Windows computer: run "Start CRM" (the desktop shortcut). It asks for the two values once and keeps them
     only in the CRM folder's `.env` file on that computer.
   - On a server: put them in the server's `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

Signing in also needs the person to be added in the CRM (Settings > Users and teams). The three first admins are
already added; they sign in first and add everyone else.
