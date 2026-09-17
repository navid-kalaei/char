// Ops sweep for creator_cast_member (cast-page audit B1/B5/B12) — run after
// disabling an image catalog model or lowering SEED_MAX.
//
//   npm run ops:cast-sweep                          # read-only report
//   npm run ops:cast-sweep -- --apply               # repair (one platform-paid render per failed portrait)
//   npm run ops:cast-sweep -- --user <email|userId> --wait <seconds> --all
//
// Logic lives in src/lib/characters/creator-cast-sweep.ts. Exit code 1 when an
// --apply run leaves any row unrepaired (a read-only run always exits 0).
//
// PROD / STAGING: the app container (`char-app`) is the Next standalone bundle
// and cannot run this. Use the one-off wrapper from deployment.md §0 (the avatar
// backfill), from the deploy checkout on the host:
//
//   PGPW="$(grep '^POSTGRES_PASSWORD=' .env.production | cut -d= -f2-)"
//   docker run --rm --network char_internal --env-file .env.production \
//     -e DATABASE_URL="postgres://char:${PGPW}@postgres:5432/char" \
//     -v "$PWD":/repo -v char_char-data:/repo/data -w /repo node:20-alpine \
//     sh -c "npm ci --no-audit --no-fund && npm run ops:cast-sweep"   # add: -- --apply
//
// load-env MUST be the first import (populates DATABASE_URL before the pg Pool
// constructs eagerly at import time).
import "../src/db/load-env.ts";
import { eq } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { user } from "../src/db/schema/auth.ts";
import { pgPool } from "../src/lib/auth/db.ts";
import { runCastSweep, type SweepRow } from "../src/lib/characters/creator-cast-sweep.ts";

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function resolveUser(ref: string): Promise<string | null> {
  const rows = await db
    .select({ id: user.id })
    .from(user)
    .where(ref.includes("@") ? eq(user.email, ref) : eq(user.id, ref))
    .limit(1);
  return rows[0]?.id ?? null;
}

function printTable(rows: SweepRow[]): void {
  const cols: [string, (r: SweepRow) => string][] = [
    ["short_id", (r) => r.shortId],
    ["email", (r) => r.email ?? "-"],
    ["reasons", (r) => r.reasons.join(",")],
    ["status", (r) => r.status],
    ["portrait", (r) => r.portrait],
    ["model", (r) => r.modelId ?? "-"],
    ["outcome", (r) => r.outcome],
    ["detail", (r) => r.detail],
  ];
  const cells = [cols.map(([h]) => h), ...rows.map((r) => cols.map(([, f]) => f(r)))];
  const widths = cols.map((_, i) => Math.max(...cells.map((c) => (c[i] ?? "").length)));
  for (const line of cells) console.log(line.map((c, i) => c.padEnd(widths[i] ?? 0)).join("  ").trimEnd());
}

async function main() {
  if (!process.env.DATABASE_URL) {
    // A repair tool that did nothing must not exit green (a test suite may
    // skip without a DB; this may not).
    throw new Error("DATABASE_URL not set / .env not found — nothing was swept");
  }
  const apply = process.argv.includes("--apply");
  const userRef = flag("--user");
  const waitSec = Number.parseInt(flag("--wait") ?? "", 10);
  let userId: string | undefined;
  if (userRef) {
    const id = await resolveUser(userRef);
    if (!id) throw new Error(`no user matches --user ${userRef}`);
    userId = id;
  }
  const rows = await runCastSweep({
    apply,
    userId,
    waitMs: Number.isFinite(waitSec) && waitSec >= 0 ? waitSec * 1000 : undefined,
  });
  // Rows with nothing to do are the long tail (every finished member still
  // frozen to a retired model) — counted, listed only with --all.
  const shown = process.argv.includes("--all") ? rows : rows.filter((r) => r.outcome !== "no_action");
  console.log(
    `ops:cast-sweep — ${apply ? "APPLY" : "read-only"}${userId ? `, user ${userRef}` : ""}: ` +
      `${rows.length} row(s) in the population, ${rows.length - shown.length} need no action${shown.length < rows.length ? " (--all lists them)" : ""}`,
  );
  if (shown.length) printTable(shown);
  const unrepaired = rows.filter((r) => r.outcome === "unrepaired").length;
  if (apply && unrepaired > 0) {
    console.error(`\x1b[31m✗\x1b[0m ${unrepaired} row(s) unrepaired`);
    process.exitCode = 1;
  }
}

main()
  .catch((err) => {
    console.error("[ops:cast-sweep] failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pgPool.end());
