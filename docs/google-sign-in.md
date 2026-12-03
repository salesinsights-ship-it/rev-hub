# Google sign-in setup

Email and password sign-in already works (docs/password-sign-in.md), so nothing is blocked while this is pending.
Google sign-in is done once, is free, and takes about 10 minutes.

**Who can do it:** a suraasa.com account that is allowed to create Google Cloud projects (the **Project Creator**
role), or to edit sign-in settings on an existing project (**OAuth Config Editor**). On 2 December 2026
salesinsights@suraasa.com had neither, so Google refused at step 2. If that still happens, send your admin the request
at the end of this page.

## Steps

1. Open <https://console.cloud.google.com/projectcreate> signed in with your suraasa.com account.
2. **New project.** Project name: `suraasa-crm`. Parent resource: **Browse**, pick the **suraasa.com** organisation,
   then **Create**.
   - If the only choice is "No organisation" with a red warning, you don't have permission. Stop and send the
     admin request below.
3. **Sign-in screen.** Open <https://console.cloud.google.com/auth/overview> (with the new project selected) and click
   **Get started**.
   - App name: `Rev Hub`. Support email: your own.
   - Audience: **Internal** (only suraasa.com accounts can sign in).
   - Contact email: your own. Accept the policy, then click **Create**.
4. **Scopes.** Open **Data access** and add only `openid`, `.../auth/userinfo.email` and `.../auth/userinfo.profile`,
   then click **Save**.
5. **Sign-in app.** Open **Clients**, then **Create client**. Application type: **Web application**. Name: `Rev Hub`.
   - Authorised JavaScript origins: `https://web-rho-one-73.vercel.app` and `http://localhost:3000`
   - Authorised redirect URIs: `https://web-rho-one-73.vercel.app/api/auth/callback/google` and
     `http://localhost:3000/api/auth/callback/google`
   - Click **Create**.
6. Google shows a **Client ID** (ending in `.apps.googleusercontent.com`) and a **Client secret**. Keep that window
   open. Never send the secret by chat or email.
7. **Vercel.** Open the API project's settings at
   <https://vercel.com/salesinsights-4386s-projects/api/settings/environment-variables>. Add:
   - `GOOGLE_CLIENT_ID`, type Config, Production and Preview
   - `GOOGLE_CLIENT_SECRET`, type Secret, Production and Preview

   Then open **Deployments**, click **⋯** on the top one, and choose **Redeploy**.
8. Open <https://web-rho-one-73.vercel.app>, click **Continue with Google** and sign in with a suraasa.com account
   that a CRM admin has added (Settings > Users and teams).

If the CRM later moves to another address (for example `crm.suraasa.com`), add that address's origin and redirect URI
to the same client in step 5. One client covers every address, and also every Windows copy running at `localhost:3000`.
On a Windows copy, "Start CRM" asks for the two values once and keeps them in that computer's `.env` file.

## Request for the Google Workspace or Cloud admin

> Please either give salesinsights@suraasa.com the **Project Creator** role in our Google Cloud organisation, or
> create a Google sign-in client for our internal CRM yourself:
> - New project `suraasa-crm` in the suraasa.com organisation
> - OAuth consent screen: **Internal**, app name Rev Hub, scopes openid, email and profile only
> - OAuth client, type **Web application**
>   - Origins: `https://web-rho-one-73.vercel.app`, `http://localhost:3000`
>   - Redirect URIs: `https://web-rho-one-73.vercel.app/api/auth/callback/google`,
>     `http://localhost:3000/api/auth/callback/google`
>
> Please share the Client ID and Client secret in person or through the password manager, not by email.
