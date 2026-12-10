// Password hashing uses Better Auth's own default (scrypt), so passwords set here are the ones its
// /api/auth/sign-in/email check accepts. Loaded with import(): see the note at the top of auth.ts.

export interface Hasher {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
}

export async function betterAuthHasher(): Promise<Hasher> {
  const { hashPassword, verifyPassword } = await import('better-auth/crypto');
  return {
    hash: (password) => hashPassword(password),
    verify: (hash, password) => verifyPassword({ hash, password }),
  };
}
