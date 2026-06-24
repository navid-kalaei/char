import { drizzle } from "drizzle-orm/node-postgres";
// Relative (not "@/…") so this module also resolves under the strip-only script
// loader (scripts/ts-register.mjs), which does not honour the tsconfig "@/" alias.
import { pgPool } from "../lib/auth/db";
// Explicit /index (not "./schema"): the strip-only script loader can't resolve a
// bare directory import, only an extensionless file.
import * as schema from "./schema/index";

// Wrap the EXISTING shared pool — no new connection, no query-path change.
// Better Auth and every raw-pg store keep using `pgPool` directly; `db` is the
// Drizzle handle layered on top of the same pool.
export const db = drizzle(pgPool, { schema });

export * from "./schema/index";
