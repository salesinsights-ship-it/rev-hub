# Google sign-in setup (for the Google Workspace admin)

This is done once, by someone with admin rights on suraasa.com Google Workspace. It is free.

1. Open Google Cloud Console (console.cloud.google.com) signed in with a suraasa.com admin account.
2. Create a project named `suraasa-crm`.
3. Go to **APIs & Services → OAuth consent screen**. Choose **Internal** (only suraasa.com accounts can use it). App name: Suraasa CRM.
   Scopes: `openid`, `email`, `profile` only.
4. Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**. Type: **Web application**.
   - Authorised JavaScript origin: `https://<crm address>`
   - Authorised redirect URI: `https://<crm address>/api/auth/callback/google`
5. Copy the **Client ID** and **Client secret** into the server's `.env` as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
   Do not send the secret by chat or email.
