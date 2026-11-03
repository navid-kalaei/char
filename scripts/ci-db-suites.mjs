// The single-source list of DB-backed CI suites (fragility rule 3: ci.yml's
// `database` job and `npm run ci:local` must run the SAME list — this file IS
// the list; neither YAML nor another script may copy it).
//
//   npm run test:ci:db
//
// Assumes the schema is already bootstrapped (`npm run db:setup`) against
// process.env.DATABASE_URL. Runs each suite sequentially, fail-fast.
import { spawnSync } from "node:child_process";

// [npm script, extra env]. Order mirrors the old ci.yml steps: cheap schema
// gates first, the model-downloading vectors suite last so a slow/flaky fetch
// doesn't block the cheaper signal.
const SUITES = [
  ["test:schema-drift", {}],
  ["test:rollback", { ALLOW_ROLLBACK_TEST: "1" }],
  ["test:secrets", {}],
  ["test:account-sessions", {}],
  // Refund-on-delete: the wallet split, the tombstone fields, the afterDelete hook.
  ["test:account-refund", {}],
  // Achievements: unlock-once seam, cross-user isolation, seen round trip,
  // deletion purge, and the 401/400/isolation HTTP half on its own server.
  ["test:achievements", {}],
  // Server-owned moments: the ONE ask predicate (post-value trigger, 7-day
  // reshow, max 2 shows, answers end it), stamps, isolation, deletion purge,
  // and the 401/400/isolation HTTP half on its own server.
  ["test:moments", {}],
  ["test:concurrency", {}],
  ["test:chat-store", {}],
  ["test:chat-export", {}],
  ["test:lorebooks", {}],
  // The server-paged personal lists (mobile M-24): order, pages, isolation.
  ["test:list-paging", {}],
  // /chats paged in SQL: view/window/search/sort, counts, isolation, and the
  // HTTP half (400/401, "Clear drafts" over the whole history) on its own server.
  ["test:chat-list-paging", {}],
  // The admin billing picker searches every user in SQL (not a 500-row
  // prefetch): beyond-500th, literal %/_, cap, no uuid, 401/403/2FA over HTTP.
  ["test:admin-user-search", {}],
  // The admin chat viewer pages + searches a user's chats (every message body)
  // in SQL and opens ONE transcript on demand: deep body match, ties, literal
  // %/_, transcript = the export's, isolation, 401/403/2FA/404 over HTTP.
  ["test:admin-chat-list", {}],
  // Discover search + tag filter in SQL over the live catalog: deep-page hit,
  // q+tag+every sort, liveness per removal kind, @handle after a claim, and
  // the public HTTP half (logged-out 200, saved/resume only signed in).
  ["test:discover-search", {}],
  // The studio's community browse on that core: opt-in only, Mine + mineCount,
  // q + tag chip, the bounded home rows vs search, cross-user drafts, and the
  // signed-in HTTP half (401 logged out, 400 on a bad chip/sort/offset).
  ["test:studio-community-search", {}],
  ["test:lorebook-store", {}],
  ["test:short-ids", {}],
  ["test:character-store", {}],
  ["test:creator-store", {}],
  ["test:creator-suggest", {}],
  ["test:creator-build", {}],
  ["test:characters-native", {}],
  ["test:character-edit", {}],
  ["test:public-library-native", {}],
  ["test:import-native", {}],
  // Card-import moderation (audit F1) — needs the fake-inference seam: the suite
  // sets CHAR_FAKE_INFERENCE itself, so no env entry is required here.
  ["test:card-moderation", {}],
  // CSAM upload screen (L19): quarantine + report rows on a match, zero rows on
  // an outage/misconfig, the off posture. Uses the fake provider via test-support.
  ["test:csam-screen", {}],
  // L1 legal hold: every gated door, the erasure sweep, ban + release, and
  // (booted server) the 409 / delete-user 403 over HTTP.
  ["test:legal-hold", {}],
  ["test:validation", {}],
  ["test:analytics", {}],
  ["test:host-health", {}],
  ["test:cost-auto", {}],
  ["test:image-cost-auto", {}],
  ["test:prompt-store", {}],
  ["test:task-exec", {}],
  ["test:task-outcome", {}],
  ["test:prompt-admin", {}],
  ["test:prompt-lifecycle", {}],
  // Prompt playground + the activation gate (a version needs a passed test).
  ["test:playground", {}],
  // Flow playground: multi-stage baseline-vs-edited runs over the playground.
  ["test:flow-playground", {}],
  // LangfusePlatform adapter — live portion SKIPS cleanly when LANGFUSE_HOST is unset.
  ["test:langfuse", {}],
  // Layer-2 eval runner mechanics: fixture validation, score math, fake-seam dry run.
  ["test:eval-runner", {}],
  // Dynamic memory tier — extraction eval harness (scenarios A–R).
  ["test:memory", {}],
  // Lineage backfill: self-managed scratch DB (skips if the role lacks CREATEDB).
  ["test:lineage-migration", {}],
  // Billing money-correctness (fixed seed → deterministic). HTTP/e2e billing runs nightly.
  ["test:billing:wallet", {}],
  ["test:billing:reconcile", {}],
  ["test:billing:catalog", {}],
  ["test:billing:routing", {}],
  ["test:billing:reserve", {}],
  ["test:billing:invariants", {}],
  ["test:billing:promo", {}],
  ["test:billing:margin", {}],
  ["test:billing:spend", {}],
  // CHAR_PAYMENT_RAILS over HTTP on its own server: a keyed-but-switched-off
  // rail can't start a payment by any door, and its in-flight webhook still credits.
  ["test:payment-rails", {}],
  // Heaviest (downloads the embedding model) — deliberately last.
  ["test:vectors", {}],
  // LAST on purpose: after every suite above has cleaned up, the database must
  // hold zero rows referencing a user that is neither alive nor
  // product-tombstoned. A suite whose cleanup misses a table fails HERE
  // instead of silently seeding residue (docs/operations/test-db-hygiene.md).
  ["test:db-residue", {}],
];

for (const [name, extraEnv] of SUITES) {
  const t0 = Date.now();
  console.log(`\n══ ${name} ══`);
  const r = spawnSync("npm", ["run", name], {
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  if (r.status !== 0) {
    console.error(`✗ ${name} failed`);
    process.exit(r.status ?? 1);
  }
  console.log(`✓ ${name} (${Math.round((Date.now() - t0) / 1000)}s)`);
}
console.log(`\n✓ all ${SUITES.length} DB suites passed`);
