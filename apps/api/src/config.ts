/** Settings come from environment variables only (see .env.example). Nothing secret is in the code. */
export interface Config {
  databaseUrl: string;
  appUrl: string;            // public URL of the app, e.g. https://crm.suraasa.com
  authSecret: string;        // BETTER_AUTH_SECRET, 32+ random characters
  googleClientId?: string;    // unset until the Workspace admin creates the Google sign-in app
  googleClientSecret?: string;
  googleHostedDomain?: string; // shows only suraasa.com accounts on Google's picker (the server still checks)
  firstAdminEmails?: string[]; // FIRST_ADMIN_EMAIL (comma-separated): who gets first-admin temporary passwords (docs/password-sign-in.md)
  port: number;
  host?: string;              // e.g. 127.0.0.1 to answer only on this computer (local setup); default: all addresses
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`Missing setting ${k} (see .env.example)`);
    return v;
  };
  const secret = need('BETTER_AUTH_SECRET');
  if (secret.length < 32) throw new Error('BETTER_AUTH_SECRET must be at least 32 characters');
  return {
    databaseUrl: need('DATABASE_URL'),
    appUrl: need('APP_URL').replace(/\/+$/, ''),
    authSecret: secret,
    // Google sign-in can be left unset at first (for example on a new computer before the Workspace admin
    // has created the sign-in app). The CRM still starts; the sign-in page explains what is missing.
    ...googleSettings(env),
    googleHostedDomain: env.GOOGLE_HOSTED_DOMAIN || undefined,
    firstAdminEmails: env.FIRST_ADMIN_EMAIL?.split(',').map((e) => e.trim()).filter(Boolean) || undefined,
    port: Number(env.PORT ?? 4000),
    host: env.HOST || undefined,
  };
}

/** Both Google values, or neither. Placeholders copied from .env.example count as not set. */
export function googleSettings(env: NodeJS.ProcessEnv): Pick<Config, 'googleClientId' | 'googleClientSecret'> {
  const real = (v?: string) => (v && !/CHANGE_ME|NOT_SET_YET/.test(v) ? v : undefined);
  const id = real(env.GOOGLE_CLIENT_ID);
  const secret = real(env.GOOGLE_CLIENT_SECRET);
  if (!!id !== !!secret) throw new Error('Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither (see docs/google-sign-in.md)');
  return { googleClientId: id, googleClientSecret: secret };
}
