import tseslint from 'typescript-eslint';

// Org isolation rule (Stage 4 section 2): only packages/db may talk to the database directly.
// Everything else must go through @crm/db, whose TenantDb always filters by org_id.
const dbOnly = {
  paths: [
    { name: 'mysql2', message: 'Use @crm/db. Direct database access skips the org filter.' },
    { name: 'mysql2/promise', message: 'Use @crm/db. Direct database access skips the org filter.' },
    { name: 'drizzle-orm', importNames: ['sql'], message: 'Raw SQL belongs in packages/db only.' },
  ],
  patterns: [{ group: ['drizzle-orm/*'], message: 'Use @crm/db. Direct database access skips the org filter.' }],
};

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.next/**', '**/node_modules/**', '**/next-env.d.ts'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['apps/**/*.ts', 'apps/**/*.tsx'],
    ignores: ['apps/**/test/**'],
    rules: { 'no-restricted-imports': ['error', dbOnly] },
  },
);
