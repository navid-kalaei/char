import { defineConfig } from "drizzle-kit";

// drizzle-kit is a standalone CLI — unlike Next it does not auto-load .env.local.
// Load it (then .env) so DATABASE_URL is present for introspect/generate/studio.
// Runtime migration (src/db/migrate.ts) gets DATABASE_URL from the process env;
// this loader only matters for the dev/CI drizzle-kit commands.
// Respect an explicitly-set DATABASE_URL (e.g. pointing at a scratch DB); only
// fall back to the dotenv files when nothing is already in the environment.
if (!process.env.DATABASE_URL) {
  for (const file of [".env.local", ".env"]) {
    try {
      process.loadEnvFile?.(file);
    } catch {
      /* file absent — fall through to whatever is already in process.env */
    }
  }
}

export default defineConfig({
  dialect: "postgresql",
  // Point at the BARREL (not the dir): the barrel deliberately omits ./auth, so
  // the Better-Auth-owned `user` table is invisible to `generate`/`introspect`
  // and Drizzle never tries to create or diff it (Decision 1, Option B).
  // tablesFilter alone is insufficient — it scopes DB ops (introspect/push) but
  // NOT the schema→snapshot diff that `generate` performs.
  schema: "./src/db/schema/index.ts",
  out: "./migrations",
  dbCredentials: { url: process.env.DATABASE_URL! },
  // Belt-and-suspenders for the DB-touching commands (introspect/push/studio).
  tablesFilter: ["!user", "!session", "!account", "!verification", "!rateLimit", "!twoFactor"],
  verbose: true,
  strict: true,
});
