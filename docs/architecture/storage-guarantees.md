# Storage hardening plan — closing the post-migration gaps

> Context: the JSON-files → Postgres migration (see [`./data-storage.md`](./data-storage.md))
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
| 2 | Multi-table mutations aren't transactional; no FKs / cascade | Medium | `deleteCharacterCard` (pointer + chats) is still sequential awaits — a mid-sequence failure leaves partial state. **Account deletion no longer belongs here** (2026-07-19): the chat cluster now cascades off `chat.id`, and the deferred content erasure is idempotent + re-driven rather than transactional — see below. |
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

> **Superseded (current truth):** `personas.ts` and `lorebooks.ts` have since been
> **normalized off the doc-store into relational Drizzle tables** — `persona` /
> `persona_pref` and `lorebook` / `lorebook_entry` / `lorebook_character`
> (`src/db/schema/persona.ts`, `src/db/schema/lorebook.ts`); neither module imports
> the doc-store or `mutateDoc` any more. The chat registries were normalized too
> (`src/db/schema/chat-registries.ts`). The stores still on the doc-store `mutateDoc`
> path are the settings docs (`user_settings` / `app_settings`), `char_health`,
> `deleted_account_audit`, the `char_catalog` singleton, and `chat-locks.ts`. This
> section records what Phase 1 did in 2026-06-23; the relational moves came later.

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
- `archivePublishedByPublicId` (unpublish): single write. `publishCharacter` has a
  retry-self-healing window (admin-only, republish re-syncs). Not worth
  cross-module tx plumbing.

**Real fix shipped — a security finding, not just integrity:** the import path
marked imported cards untrusted *best-effort* (`markImported(...).catch(() =>
{})`). A swallowed failure leaves an imported card absent from the trust registry
→ treated as **trusted** → its `system_prompt`/PHI can hijack the operator prompt
(the exact thing `character-trust.ts` prevents). Now **fail-closed**: if the trust
mark can't be written, the pointer is rolled back and the import errors. Covers
both file and URL imports (URL delegates to `importCardFile`). *(Superseded
2026-10-08, S1: trust is now derived from the lineage's `source`, so import no
longer writes a mark or rolls anything back — see below.)*

**Follow-up closed 2026-10-08 (audit S1):** public clones, remixes and chat
forks mint `source = "public"` lineages that were never `markImported`, so a
user-published card's `system_prompt`/PHI took the operator slots for whoever
copied it. Fixed the way this note suggested: `isImported()` now derives trust
from `character_lineage.source` (anything but `"created"` is untrusted), with the
`character_imported` id-set kept as a secondary signal. Forks, remixes and
clones — new and pre-existing — are demoted with no backfill and no separate
write that could fail open. Deleting the now-redundant registry is a separate
cleanup.

---

## Phase 3 — Validation — ⏭️ RE-EVALUATED, SKIPPED (2026-06-23)

> Inspection showed the original premise ("readDoc blind-casts, nothing is
> validated") was overstated. Protection already exists at the right boundaries:
> every doc store normalizes on read (`normalizeStore` / `normalizeSettings` /
> `idsOf` — a malformed row degrades to defaults, which *is* the fail-safe policy
> we locked), imported cards are sanitized at the write boundary (`card-sanitizer`:
> PNG re-encode + metadata allowlist), and chats go through `normalizeChat`.
> `getCard` returns `Record<string, unknown>` (honestly untyped, not a lying
> cast). A blanket zod pass would formalize protection that already exists —
> churn for modest gain — so it's deliberately skipped. Revisit only if a new
> store skips the normalize-on-read convention. (Original plan retained below.)

### (original plan — not executed)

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

## Phase 4 — Schema management — ⏸️ DEFERRED (2026-06-23)

> The near-term driver for a migration runner was P2's FK DDL, which was dropped
> (retain-for-audit → no FKs). With no pending schema changes, the lazy
> `CREATE TABLE IF NOT EXISTS` convention is adequate and consistent with the
> rest of the codebase. Defer the homegrown runner until the first real schema
> change needs it (then build it as that change's vehicle). (Original plan below.)

### (original plan — deferred)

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

## Phase 5 — Live end-to-end verification — ✅ DONE (2026-06-23)

**Shipped:** `scripts/e2e-smoke.mjs` (`npm run test:e2e:smoke`). Boots its OWN
`next dev` on a separate port with an isolated `NEXT_DIST_DIR=.next-e2e` (the
user's dev server + `.next` are never touched), captcha disabled for the child,
signs up a throwaway user, and round-trips through the REAL HTTP routes → lib →
Postgres: personas, settings, character create, chat-session create, and
archive/restore — asserting each survives a reload (i.e. is in PG). Cleans up the
throwaway user's rows at the end. If a server is already up, `CHAR_BASE=<url>`
runs against it instead of booting. 12/12 green. (It also caught a wrong test
assumption — archive is a flag, not list-exclusion — which sharpened the test.)

### (original plan)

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

After each phase, update [`./data-storage.md`](./data-storage.md) so its claims match the
code: locking (P1), transactions/cascade (P2), validation (P3), migrations (P4).

---

## Outcome (2026-06-23)

Executed in one sitting. The deeper each phase was inspected, the smaller its gap
turned out to be — the codebase was in better shape than the initial evaluation
implied. Final status:

- **P1 — Concurrency:** ✅ DONE. The real bug. `mutateDoc` + advisory locks;
  the doc-store in-process mutex deleted; `test:concurrency` proves it. (The chat
  tree kept its own in-process mutex until item #15 — see the addendum below.)
- **P2 — FKs/transactions:** ✅ RESOLVED. FK+cascade reversed (collided with the
  retain-for-audit design, operator kept it); multi-table flows are intentionally
  best-effort. Net: one real **security fix** (import trust fail-closed).
- **P3 — Validation:** ⏭️ SKIPPED. Protection already exists at the boundaries
  (normalize-on-read + card-sanitizer). Blanket zod = churn.
- **P4 — Migrations:** ⏸️ DEFERRED. Its driver (P2 FKs) is gone; lazy ensure is
  adequate until a real schema change needs a runner.
- **P5 — Live e2e:** ✅ DONE. `test:e2e:smoke` round-trips storage through the
  real routes against an isolated server.

The two things that actually mattered — cross-instance lost updates and the
import trust hole — are fixed and verified.

### Decisions (locked 2026-06-23)
- **P2:** ~~adopt FKs + cascade~~ → **reversed**: keep retain-for-audit, no
  content FKs (the cascade would purge admin-inspectable data on account
  deletion). P2 became the import trust-marking security fix.
- **P3:** read-failure policy = fail safe to default (log + null); writes throw.
- **P4:** migration tooling = homegrown runner (no new dep).

## Addendum — the chat tree joins the advisory-lock model (item #15, 2026-07-05)

P1 (2026-06-23) converted the **doc-store** stores to `mutateDoc`. The **chat tree**
(`chats.ts` — `appendMessage`, `editMessage`, `addSwipe`, `setSummary`,
`commitExtraction`, the pointer ops) still used a separate **in-process mutex**
(`chat-locks.ts` `writeChains` Map), the last "single-process only" serializer.
Item #15 of `docs/archive/code-quality/code-fragility-audit.md` closes it:

- **`chat-locks.ts` `withChatTx(key, fn)`** replaces `withLock`: it opens one
  `db.transaction`, takes `pg_advisory_xact_lock(hashtextextended(key,0))` at the
  top, and runs the whole read-modify-write inside it — the same cross-process
  pattern as `mutateDoc`. Lock + read + write are one atomic unit across replicas;
  the lock releases at COMMIT/ROLLBACK. The pointer sentinel key uses a `\x01`
  prefix (not `\0` — a text advisory-lock parameter can't contain a NUL byte).
- **`chat.version` (migration 0012) + a CAS in `writeChatMeta`** make a metadata
  write refuse to blind-clobber a concurrent one (the durable backstop; under the
  advisory lock it never fires).
- **`seq` is computed as `MAX(seq)+1` inside the locked tx**, so the fire-and-forget
  assistant append in `chat/route.ts` can't collide on `UNIQUE(chat_id, seq)`.
- **`commitExtraction`'s CAS is now cross-process**, so two replicas can't both bill
  one extraction window.
- **`characters.ts` edit/revert dropped its in-process lock entirely** — the
  append-only history log's `UNIQUE(lineageId, seq)` → `CharacterEditConflict` is
  the durable cross-process guard (see `docs/archive/feature-plans/character-editing-code-review.md` §3).

**Proof:** `test:concurrency` Tests 4–6 fork a **second OS process** sharing this
Postgres (a genuine two-"replica" race — a single process can't expose the bug,
since main's in-memory Map serializes same-process calls just as well). They fail
on `main` (lost appends, double-bill, blind-clobbered summary) and pass on this
branch. A true two-replica test is *simulated* with two processes, not real replicas.

**Known residual (deferred):** `commitExtraction`'s `commit()` callback still writes
entity rows on its own pooled connection (not the locked `tx`) — same atomicity as
before, but it acquires a second connection while the outer tx holds one. No lock
cycle (distinct tables/keys); only a pool-starvation risk if concurrent extractions
approach the pool size. Extraction is off-critical-path and cadence-gated, so this is
negligible at current scale; folding entity writes into the locked tx (threading `tx`
through `applyExtraction`) is the future hardening.

### `chat_memory_entity` uniqueness (fragility sweep 2026-07-19 #9)

Two guarantees close the entity-duplication race:

- **Every extraction write path holds the per-chat advisory lock.** The commit
  path always did (`commitExtraction`'s `commit()` callback runs `applyExtraction`
  while `withChatTx` holds the lock, per the residual above). The
  truncation-recovery path (`entity-extraction/index.ts`, Concern 5 partial
  recovery) now wraps its `applyExtraction` in `withChatTx` too — pure
  serialization, no pointer CAS, no billing (the recovered write stays unbilled
  COGS and the pointer stays held). The lock lives at the *call site*, never
  inside `applyExtraction`: the commit-path caller already runs inside
  `withChatTx`, and re-acquiring the same advisory key from a second connection
  would self-deadlock.
- **`UNIQUE (chat_id, name)`** (`chat_memory_entity_chat_name_key`, migration
  0021) is the durable cross-writer backstop — DB constraint over app code. It is
  deliberately on the **raw** name, strictly weaker than the app's
  `normName`+alias matching, so it can never fire where the app intended two
  distinct entities; near-duplicate variants ("Anna"/"Annie") remain app-level
  merge territory. Writers handle the conflict, never crash on it:
  `applyExtraction` inserts with `ON CONFLICT DO NOTHING` and merges into the
  winning row; `createEntity`/`editEntity` map 23505 to a 409; the canon seed
  treats it as an idempotent skip. Migration 0021 also merged any pre-existing
  duplicates deterministically (keeper: user-origin, then pinned, then oldest;
  salience folded as MAX) before creating the index — grouping is per `chat_id`,
  so the merge structurally cannot cross tenants. Proof:
  `test:concurrency` Test 7 (two-process race → one row) and
  `test:entity-merge-migration` (seeded dupes → deterministic merge, cross-user
  rows untouched).

---

## Addendum — deferred account-content erasure is idempotent, not transactional (sweep #3, 2026-07-19)

Deleting an account erases the user's chat content after a bounded window
(`DELETED_ACCOUNT_RETENTION_DAYS = 30`) rather than in the delete hook — see
`docs/architecture/auth.md` §4.4b for the policy and the tier table. The storage
guarantee it makes is deliberately **not** "one big transaction":

- **Idempotent, not atomic.** `eraseAccountContent` is a sequence of `DELETE`s keyed
  on `user_id`, with the chat batch bounded (`LIMIT`, looped) so one prolific account
  can't hold a huge transaction open. Every statement is safe to re-run, so a crash
  mid-sequence is recoverable by *repeating* it rather than by rolling back.
- **The tombstone is the commit point.** `deleted_account_audit.contentErasedAt` is
  stamped only after the whole sequence succeeded. Unstamped ⇒ still queued ⇒ the
  next daily sweep retries. That inverts the usual failure mode: a partial erase
  leaves *more* data than intended, never less, and always converges.
- **The cascade does most of the work but not all.** `chat_message`,
  `message_swipe`, `chat_memory_entity`, `chat_scene_state` and `chat_memory_job`
  all `ON DELETE CASCADE` off `chat.id`. `vector_memory` does **not** — its
  `collection_id` is a chatId by convention with no FK — and the
  `chat_active`/`chat_archive`/`chat_deleted` registries are FK-free id-sets. All
  four are deleted explicitly. Anyone adding a table that stores chat-derived
  content must decide which of these two categories it is in.

Proof: `npm run test:account-erasure` — boundary drift guard, completeness including
the no-FK `vector_memory` rows, billing/analytics survival, cross-user isolation,
idempotent re-run, and an **injected mid-erase failure** asserting the tombstone stays
unstamped and the next tick completes it.
