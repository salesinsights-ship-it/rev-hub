/** Settings come from environment variables only (see .env.example). Nothing secret is in the code. */
export interface Config {
  databaseUrl: string;
  appUrl: string;            // public URL of the app, e.g. https://crm.suraasa.com
  authSecret: string;        // BETTER_AUTH_SECRET, 32+ random characters
  googleClientId: string;
  googleClientSecret: string;
  googleHostedDomain?: string; // shows only suraasa.com accounts on Google's picker (the server still checks)
  port: number;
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
    appUrl: need('APP_URL'),
    authSecret: secret,
    googleClientId: need('GOOGLE_CLIENT_ID'),
    googleClientSecret: need('GOOGLE_CLIENT_SECRET'),
    googleHostedDomain: env.GOOGLE_HOSTED_DOMAIN || undefined,
    port: Number(env.PORT ?? 4000),
  };
}
