# Storage hardening plan — closing the post-migration gaps

> Context: the JSON-files → Postgres migration (see `DATA-STORAGE-BEST-PRACTICE.md`)
> moved the data but left a gap between what that doc *claims* and what the code
> *delivers*. This plan closes those gaps. Ordered by risk, not convenience.
>
> Anchor: `src/lib/billing/wallet.ts` already implements the transaction +
> `SELECT … FOR UPDATE` pattern we need. Every fix below mirrors it, so we're
> standardizing an existing in-repo idiom, not inventing one.

## The gaps (from the evaluation)

| # | Gap | Severity | Why it matters |
|---|---|---|---|
| 1 | Doc-store stores do whole-doc read-modify-write guarded by an **in-process mutex** (`personas.ts withStoreLock`) | **High (latent)** | The mutex doesn't serialize across instances. Harmless on one Next process; silent lost-updates the day you scale horizontally (the hosted/multi-user pivot). |
| 2 | Multi-table mutations aren't transactional; no FKs / cascade | Medium | `deleteCharacterCard` (pointer + chats) and account deletion are sequential awaits — a mid-sequence failure leaves partial state. |
| 3 | `readDoc` blind-casts JSONB (`data as T`); no validation despite the doc promising zod | Medium | A malformed/legacy row crashes a page deep in render instead of failing safe at the boundary. |
| 4 | Schema is lazy `CREATE TABLE IF NOT EXISTS` scattered across ~12 files; no versioning | Medium | No controlled path to add a column/index/constraint later; no single schema source of truth. |
| 5 | No live end-to-end verification — only tsc + unit suite | Medium | The `chats.ts` keystone has never been proven to round-trip in the running app. |
| 6 | Doc oversells (claims locking / validation / transactions not yet delivered) | Low | Fix by reconciling the doc after each phase. |

---

## Phase 1 — Cross-instance concurrency (the real bug) — ✅ DONE (2026-06-23)

Replace the in-process mutex with DB-level serialization so concurrent writes are
correct regardless of instance count.

**Shipped:** `withTransaction` + `mutateDoc` (transaction-scoped
`pg_advisory_xact_lock` keyed on table:key) added to `doc-store.ts`. Every
read-modify-write store now routes through it: `personas.ts` (mutex + globalThis
lock-map deleted), `lorebooks.ts`, `settings.ts` (`writeSettings` /
`writeAdminSettings`), `publish-map.ts`, and the four id-set registries
(archive/trash/trust) via a shared `db/id-set-store.ts` helper. New
`npm run test:concurrency` fires 25 parallel creates + parallel disjoint-field
writes and asserts zero lost updates. (Also: `PersonaError`/`LorebookError`
de-sugared from parameter-property constructors so the strip-only test harness
can import those modules.)

**1a. Add `mutateDoc` + `withTransaction` to `src/lib/db/doc-store.ts`.**

```ts
export async function withTransaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pgPool.connect();
  try { await client.query("BEGIN"); const r = await fn(client); await client.query("COMMIT"); return r; }
  catch (e) { await client.query("ROLLBACK").catch(() => {}); throw e; }
  finally { client.release(); }
}

// Atomic read-modify-write of one doc, serialized across ALL instances.
export async function mutateDoc<T>(
  table: string, key: string, mutator: (current: T | null) => T | Promise<T>
): Promise<T> {
  await ensureDocTable(table);
  return withTransaction(async (c) => {
    // advisory lock serializes even the create-create race (FOR UPDATE alone
    // locks nothing when the row doesn't exist yet).
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`${table}:${key}`]);
    const { rows } = await c.query(`SELECT data FROM ${ident(table)} WHERE id = $1`, [key]);
    const next = await mutator(rows[0] ? (rows[0].data as T) : null);
    await c.query(
      `INSERT INTO ${ident(table)} (id, data, updated_at) VALUES ($1,$2,$3)
         ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [key, next, Date.now()]
    );
    return next;
  });
}
```

**1b. Rewrite the RMW stores to use it and delete the mutex.**
- `personas.ts`: every `withStoreLock(userId, () => { read; modify; write })` becomes
  `mutateDoc(TABLE, userId, store => { modify; return store })`. Delete `storeLocks`,
  `withStoreLock`, and the `globalThis` lock-map trick. Avatar file write stays
  outside the mutator; only the store update goes inside.
- `lorebooks.ts`, `settings.ts`, the archive/trash/trust registries: same swap
  anywhere they read-modify-write (pure overwrites via `writeDoc` are already fine).

**Verify:** a new `test:concurrency` — fire N parallel `createPersona` for one user
through `mutateDoc`, assert all N survive (the old mutex-less path drops some).
Run on the single-instance dev DB; the advisory lock makes the result
instance-count-independent.

**Effort:** ~half day. **Unblocks:** deleting the "single-instance only" caveat.

---

## Phase 2 — Transactional / referential integrity — ✅ RESOLVED (2026-06-23)

> **Decision reversed by a discovered conflict.** The locked "FK + cascade"
> choice collided with the *actual* account-deletion design: `auth.ts`'s
> `deleteUser` hook RETIRES (not purges) — a deleted user's content is
> deliberately retained and admin-inspectable, with an audit tombstone. An FK
> with `ON DELETE CASCADE` would auto-purge all of it the moment the `user` row
> is deleted, and an FK *without* cascade would block Better Auth's own deletion.
> On re-decision, the operator chose **keep retain-for-audit → no content FKs**.
> So the rows are orphans *by design*; FKs, cascade, and the orphan sweep are
> dropped. (Better Auth's own `account`/`session` keep their cascade FKs.)

**2b (FKs): dropped** per the above.

**2a (transactions): reviewed, mostly no-op — and that's correct.** The
multi-table flows are deliberately "one authoritative write + best-effort /
self-healing follow-ups", which is a valid pattern. Forcing a cross-module
transaction would be *wrong* in several cases:
- `deleteCharacterCard`: `removePointer` is authoritative; the archive/trust/chat
  cleanups are explicitly best-effort (`.catch(() => {})`, "a failure here
  shouldn't fail the delete"). A transaction would let a cleanup hiccup roll back
  the actual delete. Left as-is.
- `unpublishCharacter`: single write. `publishCharacter` has a retry-self-healing
  window (admin-only, republish re-syncs). Not worth cross-module tx plumbing.

**Real fix shipped — a security finding, not just integrity:** the import path
marked imported cards untrusted *best-effort* (`markImported(...).catch(() =>
{})`). A swallowed failure leaves an imported card absent from the trust registry
→ treated as **trusted** → its `system_prompt`/PHI can hijack the operator prompt
(the exact thing `character-trust.ts` prevents). Now **fail-closed**: if the trust
mark can't be written, the pointer is rolled back and the import errors. Covers
both file and URL imports (URL delegates to `importCardFile`).

**Known follow-up (out of scope, flagged):** public clones (`addPointer(…,
"public")` in `public-library.ts`) are never `markImported`, so a cloned-from-
Discover card is treated as trusted. Lower risk (Discover cards are admin-vetted),
but deriving trust from the pointer `source` column would close this whole class
and let us delete the separate trust registry. Separate decision.

---

## Phase 3 — Validation at the boundary (deliver the zod promise)

**3a. Add `zod` (currently absent).**
**3b. Per-store schemas; validate in each store's read path.** Keep `doc-store`
generic but add an optional validator:

```ts
export async function readDoc<T>(table, key, schema?: ZodType<T>): Promise<T | null> {
  const row = /* … */;
  if (!row) return null;
  if (!schema) return row.data as T;
  const parsed = schema.safeParse(row.data);
  if (parsed.success) return parsed.data;
  console.error(`[doc-store] ${table}:${key} failed validation`, parsed.error.issues);
  return null; // fail safe for reads; the store falls back to its default shape
}
```

Stores define and pass their schema (`PersonaStoreSchema`, `ChatSessionSchema`, …).

> **Decision (locked): fail safe to default on read** — log + return null so the
> store falls back to its default shape; a bad row degrades one feature instead
> of crashing a page. Writes always validate-then-throw.

**Effort:** ~1 day (schemas are the bulk).

---

## Phase 4 — Schema management (single source + versioning)

**4a. Centralize.** Create `src/lib/db/schema.ts` exporting `ensureSchema()` that
runs every `CREATE TABLE/INDEX` once (idempotent), called at app start and at the
top of the test harness. Stores stop each doing their own lazy `ensure`.

**4b. Versioned migrations.** Add `schema_migrations(version INT PK, applied_at)`
and an ordered list of migration steps run inside one tx, skipping applied ones.

> **Decision (locked): homegrown runner** — `schema_migrations(version, applied_at)`
> + an ordered list of SQL steps run in one tx, skipping applied ones. No new
> dependency.

**Effort:** ~1 day. Do *after* 1–3 so the first migration captures the final shape.

---

## Phase 5 — Live end-to-end verification

A scripted smoke that exercises the real app **without touching the user's dev
server** — separate port + `NEXT_DIST_DIR` (the trick `response-swipes` /
fake-inference tests already use), captcha bypassed:

1. sign up a throwaway user → 2. create a character → 3. send a message
4. reload, assert it persisted *from Postgres* → 5. archive + restore
6. delete account, assert cascade.

Reuse the `billing-tests.mjs` HTTP harness shape. Wire as `npm run test:e2e:smoke`.

**Effort:** ~1 day. This is the regression net for all of the above.

---

## Phase 6 — Reconcile the doc (continuous)

After each phase, update `DATA-STORAGE-BEST-PRACTICE.md` so its claims match the
code: locking (P1), transactions/cascade (P2), validation (P3), migrations (P4).

---

## Suggested order & total

1 → 2 → 3 → 5 → 4, with 6 trailing each. **~4–4.5 days.** Phase 1 alone closes the
only item that's an actual correctness bug; everything after is hardening and
should be sequenced by when you expect to scale past one instance.

### Decisions (locked 2026-06-23)
- **P2:** ~~adopt FKs + cascade~~ → **reversed**: keep retain-for-audit, no
  content FKs (the cascade would purge admin-inspectable data on account
  deletion). P2 became the import trust-marking security fix.
- **P3:** read-failure policy = fail safe to default (log + null); writes throw.
- **P4:** migration tooling = homegrown runner (no new dep).
