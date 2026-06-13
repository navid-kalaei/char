// One-off admin password reset for local dev.
// Usage: node scripts/reset-password.mjs <email> <newPassword>
// Hashes via Better Auth's own scrypt so the resulting login works.
import { hashPassword } from "better-auth/crypto";
import pg from "pg";
import { readFileSync } from "node:fs";

const [, , email, newPassword] = process.argv;
if (!email || !newPassword) {
  console.error("Usage: node scripts/reset-password.mjs <email> <newPassword>");
  process.exit(1);
}

// Pull DATABASE_URL from .env.local without extra deps.
const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
const dbUrl = env.match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim();
if (!dbUrl) throw new Error("DATABASE_URL not found in .env.local");

const pool = new pg.Pool({ connectionString: dbUrl });
const hash = await hashPassword(newPassword);

// Better Auth stores the credential hash on the account row whose
// providerId = 'credential', linked to the user by userId.
const { rows } = await pool.query(
  `UPDATE account a
     SET password = $1, "updatedAt" = now()
    FROM "user" u
   WHERE a."userId" = u.id
     AND a."providerId" = 'credential'
     AND u.email = $2
   RETURNING u.email`,
  [hash, email],
);

if (rows.length === 0) {
  console.error(`No credential account found for ${email}`);
  process.exit(2);
}
console.log(`Password reset for ${rows.map((r) => r.email).join(", ")}`);
await pool.end();
