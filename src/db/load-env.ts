// Side-effecting env loader for STANDALONE CLI runs (`npm run db:migrate`) where
// the process env isn't pre-populated by Next/compose. MUST be imported BEFORE any
// module that reads process.env.DATABASE_URL at import time (the pg Pool in
// ../lib/auth/db constructs eagerly). In Next and the deploy container
// DATABASE_URL is already set, so this is a guarded no-op there.
if (!process.env.DATABASE_URL) {
  for (const file of [".env.local", ".env"]) {
    try {
      process.loadEnvFile?.(file);
    } catch {
      /* absent — ignore */
    }
  }
}
