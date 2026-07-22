# Database design audit — pitfalls & antipatterns

Reviewed 2026-07-21 against `src/db/schema/*` (23 app tables + the Better-Auth
mirrors), `migrations/0000`–`0023`, and the query layers that actually hit each
table (`src/lib/db/doc-store.ts`, `id-set-store.ts`, `chat/chats.ts`,
`connection/secrets.ts`, `billing/*`, `memory/*`).

Part 1 (§A–§D) covers the **schema**. Part 2 (§E–§G) covers **queries and ORM
usage** — all ~39 modules that import the `db` client were swept; every finding
below was verified against the actual code and cross-checked against the
indexes in `src/db/schema/*.ts`.

**Overall verdict first, because it frames everything below:** this schema is in
much better shape than a JSONB-count would suggest. Most of the things that look
like antipatterns at first glance are *documented, deliberate tradeoffs* with
compensating machinery (advisory-locked RMW, CAS versions, partial unique
indexes, single-sourced CHECK lists, an erasure sweep standing in for FK
cascades). The real problems are narrower: a **systemic composite-PK
column-order mistake that leaves several hot per-user reads unindexed**, a
**silent-data-loss hazard in the doc store's fail-safe read**, a handful of
missing constraints on newer tables, and accumulated **representation
inconsistency** (three timestamp encodings, two id encodings, two array
encodings, two money encodings) that taxes every future feature.

Findings are ranked: §A must fix, §B should fix, §C smells to tidy
opportunistically, §D things that look wrong but are deliberate and should NOT
be "fixed".

---

## A. Genuine defects — fix these

### A1. Composite PKs are declared child-column-first, so the hot access path is a seq scan (systemic)

Several composite PKs lead with the *wrong* column for how the table is actually
queried. A b-tree on `(a, b)` cannot serve `WHERE b = ?`. Confirmed cases:

| Table | PK (actual order) | Hot query | Result |
|---|---|---|---|
| `message_swipe` | `(idx, message_id)` | `WHERE message_id IN (…)` (`chats.ts:206`), plus the FK-cascade scan when `chat_message` rows delete | **seq scan**; no index on `message_id` at all |
| `user_secret` | `(secret_key, user_id)` | `WHERE user_id = ?` (`readMaskedSecrets`, `hasAnySecret`) | **seq scan** across all users' secrets |
| `chat_archive`, `chat_deleted`, `character_archive`, `character_imported` | `(item_id, user_id)` | `readSet(userId)` → `WHERE user_id = ?` on **every** chat/character list render | **seq scan** — and each table carries an *extra* index on `item_id`, which is a redundant prefix of the PK (double-indexing the column that didn't need it, zero indexes on the one that did) |

These tables are small per-user but the scans scale with *total* rows across all
users, and the id-set `readSet` runs on every library/chat-list request. This is
the classic "FK/child column without an index" antipattern plus its mirror
(redundant prefix index).

**Fix:** flip the PKs to lead with the lookup column (`(message_id, idx)`,
`(user_id, secret_key)`, `(user_id, item_id)`), which also restores clustering
locality per parent; then drop the now-redundant `*_item_idx` indexes — the
"who has X" reverse lookup they served becomes a cheap secondary index only
where genuinely needed. PK swaps need a migration that drops/re-adds the
constraint (fast on these table sizes).

### A2. `readDoc`'s fail-safe read converts schema drift into silent data loss

`doc-store.ts` `readDoc`: a stored doc that fails zod validation is logged and
**treated as absent**. The caller then falls back to defaults, and the next
`writeDoc`/`mutateDoc` persists those defaults — permanently destroying the
user's real (but schema-drifted) document. One bad deploy that tightens
`AppSettingsSchema` wipes every user's settings on their next write, with
nothing but a `console.warn` to show for it.

**Fix:** distinguish "absent" from "invalid". On validation failure, either
(a) throw (fail loud — the read path already has `Loaded<T>` machinery for
surfacing outages, fragility rule 7 says an outage must not read as empty), or
at minimum (b) copy the invalid doc to a quarantine column/table before any
subsequent write can clobber it. Also: there is no migration story for stored
docs at all — schema evolution currently relies on zod `catch`/optionals being
hand-maintained forever. Add a versioned-doc upgrade path (a `docVersion` field
+ upgrade functions) before the shape changes again.

### A3. Newer tables dropped the CHECK-constraint discipline

Billing and usage single-source their closed sets into DB CHECKs
(`wallet_ledger_kind_chk`, `usage_event_kind_chk`, …). The newer memory/chat
tables silently dropped that bar — these are plain unconstrained `text`:

- `chat_message.role` (the most load-bearing enum in the app)
- `chat_memory_job.kind`, `chat_memory_job.status`
- `chat_memory_entity.type`, `chat_memory_entity.origin`
- `chat_scene_state.origin`
- `payment_topup.status` (a *billing* table — the one domain that otherwise does this right)
- `character_pointer.source`, `character_lineage.source`

A buggy writer (or a hand-run backfill) can insert a `status = 'runnning'` job
row that the lease query then never matches — precisely the silent-wrong-branch
class rule 1/5 of the fragility guards exists to kill, but at the DB layer.

**Fix:** add the same `inList()` CHECKs, driven from the existing TS constant
lists (`MemoryJobKind`, `MemoryJobStatus`, etc.), matching the
`billing.ts`/`usage.ts` pattern byte-for-byte. One migration, no code changes.

### A4. The platform's load-bearing 18+ invariant has zero DB-level enforcement

`user.birthdate` is `text`, nullable, unconstrained. Every guarantee — ISO
format, 18+ floor, immutability — lives in app-layer validators and Better Auth
hooks. Those are good (and tested), but this is *the* legal invariant of the
platform, and the DB will happily store `"banana"` or `"2020-01-01"` written by
any future script/backfill/console session that bypasses the app layer.

**Fix:** defense in depth — a CHECK that the value is a valid ISO date and at
least 18 years old is not expressible statically (age moves), but
`CHECK (birthdate IS NULL OR birthdate ~ '^\d{4}-\d{2}-\d{2}$' AND birthdate::date <= now() - interval '18 years')`
is legal in Postgres (per-row, evaluated at write time) and blocks both garbage
and under-18 *writes* even from raw SQL. Since Better Auth owns the table, apply
it as a hand-run statement in the `db:setup` path, documented next to migration
0001's stat columns.

### A5. Dangling-pointer topology around `chat_active` and the character graph

`chat_active.chat_id` has no FK to `chat`, and nothing else constrains it — a
crashed delete leaves a pointer at a nonexistent chat forever (app code
null-checks its way around it, which is why it hasn't hurt yet). Same story for
the internal character graph: `character_lineage.current_card_id`,
`character_lineage_history.(lineage_id, card_id)`, `character_card_label`,
`character_pointer.card_id` — none reference `character_card` or
`character_lineage`. Unlike the *deliberate* no-FK cases (§D1, §D2), these are
all same-domain tables owned by the same store module with no
survival-after-deletion rationale; the references are supposed to be valid
always.

**Fix:** add real FKs inside the character/chat domains: `chat_active.chat_id →
chat(id) ON DELETE CASCADE`, `character_lineage_history.lineage_id →
character_lineage(id) ON DELETE CASCADE`, `character_pointer.card_id →
character_card(card_id)`, `character_lineage.current_card_id →
character_card(card_id)`, `lorebook_character.character_id → …` (after A7
decides what it actually references). Cheap insurance; the store code already
maintains these invariants, the FK just makes them structural.

### A6. Content-addressed character data is never garbage-collected — growth *and* privacy

`character_card` (full card JSONB — user-authored, potentially intimate
content) and `character_avatar` (bytea blobs) only ever grow. Deleting a
character hard-deletes pointers/lineage but strands the card + avatar rows;
account erasure (`account-erasure.ts`) erases chats/messages/memory but — per
its own doc comment — not cards. On an 18+ character platform, "delete my
character" leaving the full card content in the DB indefinitely is a privacy
posture problem, not just bloat. (The dedup/shared-content argument is real —
a card *referenced by someone else* must survive — but an *unreferenced* card
has no such excuse.)

**Fix:** a periodic sweep (the daily retention loop already exists) that deletes
`character_card` rows referenced by no `character_pointer`, no
`character_lineage_history`, no `published_character`, and no `chat.character_id`
— then `character_avatar` rows whose hash no card and no persona references.
Add the reverse-lookup index on `character_lineage_history.card_id` the sweep
needs.

### A7. Columns whose names lie about their contents

Documented rename-debt, but it is now three tables deep and each one requires a
comment to decode:

- `chat_active.character_id` holds a **lineage** id
- `character_archive.item_id` / `character_imported.item_id` hold **lineage** ids
- `lorebook_character.character_id` — ambiguous to a reader whether it's a card
  id or lineage id (it matters: one survives edits, the other doesn't)
- `chat_rate_hit.user_id` holds *either* a user id *or* a hashed IP

Misleading names on isolation-relevant columns are how the next IDOR gets
written: a reviewer checking "is this scoped by userId" reads `character_id` and
reasons about the wrong entity. Drizzle-kit's interactive-rename friction is the
stated reason; a hand-written `ALTER TABLE … RENAME COLUMN` migration sidesteps
it entirely.

**Fix:** one rename migration (`lineage_id`, `subject` for rate-hit), mechanical
find-replace in the store modules. Do it before the next person adds a fourth.

---

## B. Should fix — real costs, not urgent

### B1. Three timestamp encodings (plus app-clock vs DB-clock)

- `bigint` epoch-ms, app-supplied `Date.now()`: chat, character, lorebook,
  persona, secrets, settings, doc-store, avatars
- `timestamptz`, DB `defaultNow()`: billing, usage, analytics, prompts, auth
- `text` ISO date: `user.birthdate`; `text` ISO datetime inside
  `deleted_account_audit` JSONB

Every cross-domain query (analytics joining chat activity to billing, retention
sweeps spanning both) pays a conversion; epoch-ms bigints are opaque in psql and
invisible to `date_trunc`; app-supplied clocks skew across replicas (a
already-bitten class — the Langfuse `writeTrace` backdate fix). The billing-side
convention (`timestamptz` + `defaultNow()`) is the right one.

**Fix:** freeze the rule "new columns are `timestamptz defaultNow()`" in
CLAUDE.md/docs now; migrate the bigint columns opportunistically (they convert
losslessly with `to_timestamp(x/1000.0)`), highest-value first: `chat`,
`chat_message.at`.

### B2. Two id encodings, and text PKs with no DB-side default

Billing/prompts use native `uuid` (16 bytes, `defaultRandom()`); everything else
uses `text` PKs generated app-side. Text UUIDs are ~2.3× wider in every index
that carries them (and `chat_message.id` is carried by `message_swipe`'s PK).
Not worth a mass migration, but stop the split from growing: new tables take
`uuid defaultRandom()`.

### B3. Two array encodings + hand-rolled scaffolding for one of them

`lorebook_entry.keys`, `chat_memory_entity.aliases` are native `text[]`;
`tags_override` (×3 tables) and `llm_prompt.fallback_models` are JSONB arrays —
each dragging a `jsonb_typeof(…) = 'array'` CHECK that `text[]` gets for free
from the type system, plus zod parsing on read. Same data shape, two encodings,
extra scaffolding on the worse one. New string-list columns should be `text[]`;
convert `tags_override` when a migration touches those tables anyway.

### B4. Two money encodings

`bigint` micro-USD (wallet, ledger, reserves, task runs) vs `numeric(12,6)` USD
(`usage_event.cost_usd`). Every reconciliation between usage and wallet crosses
a unit *and* type boundary — the exact "two sites must agree" seam fragility
rule 3 exists for. The micro-USD bigint is the better convention (exact integer
math). Related footgun: `bigint { mode: "number" }` silently corrupts above
2^53 — unreachable for balances, plausible someday for lifetime
`user.tokensReceived` aggregates. Consider `mode: "bigint"` for anything
unbounded-cumulative.

### B5. Hand-maintained denormalized counters with no reconciliation

`user.chatCount / messageCount / tokensSent / tokensReceived` are incremented by
hand from app code. Any missed path (import? delete? swipe regeneration?)
drifts them permanently, and nothing detects it. Either derive them (a view /
scheduled rollup from `chat`/`usage_event`, which already hold the truth), or
add a periodic reconciliation job that recomputes and logs drift. Admin
dashboards silently lying is the failure mode.

### B6. Missing secondary indexes (verified against live query paths)

- `payment_topup.user_id` — per-user top-up history reads; only the
  `(provider, provider_ref)` unique exists today.
- `wallet_reserve.chat_id` — if/when per-chat reserve lookups exist; skip until
  then.
- `character_lineage_history.card_id` — needed by the A6 sweep.
- Conversely, **drop** `chat_memory_entity_chat_idx` — it is a pure prefix of
  both `chat_memory_entity_chat_name_key` and `…_chat_type_idx`; three indexes
  maintain the same leading column on every write.

### B7. The `chat` row is doing four jobs

One row holds: identity/metadata (title, ids), a **mutable multi-KB summary
text**, four high-churn progress pointers (`summarised_through`,
`vector_indexed_through`, `extracted_through`, `extraction_failures`), and the
CAS `version`. Every summariser pass rewrites the whole row (TOAST churn on the
summary), every pointer bump invalidates the row for the metadata CAS, and the
listing query (`chat_user_idx`) drags the summary column past unless carefully
projected. Splitting the memory-machinery columns (+summary) into a
`chat_memory_state` side-table keyed by `chat_id` would decouple the hot
pointer writes from the metadata row and its version counter. Not urgent at
current scale; do it when the summariser's write volume shows up in
`pg_stat_user_tables.n_tup_upd`.

### B8. Unbounded append-only tables with no retention or partitioning plan

- `analytics_event` — unbounded, no prune (unlike `llm_task_run`, which got a
  proper tiered-retention design). Behavioral events older than ~a year serve
  nobody; add it to the daily sweep.
- `usage_event` — financial-adjacent, keep, but it will eventually want
  time-partitioning; its two `created_at` indexes are the ones that will bloat.
- `wallet_ledger` — append-only forever is *correct* (it's a ledger); just
  noting it's in the same growth class so nobody "cleans" it.
- `webhook_event` — grows forever for pure idempotency; rows older than any
  provider's retry horizon (30 days is generous) are dead weight. Prune.

### B9. Session rows retain raw IP + user agent indefinitely-ish

`session.ipAddress`/`userAgent` are Better Auth defaults; meanwhile
`chat_rate_hit` deliberately stores only *hashed* IPs because "raw IP is PII".
The two postures contradict. Sessions do expire, but expired-row cleanup and
the PII stance should be stated (and if expired sessions aren't purged by
Better Auth's config, add the purge to the daily sweep).

---

## C. Smells — tidy opportunistically, don't campaign

- **`character_pointer.tags_override`** — explicitly superseded by the lineage
  column; a dead column with a live CHECK. Drop on the next character-domain
  migration.
- **`persona.lorebook text default ""`** — a stringly-typed reference in a
  schema that models lorebook↔character binding relationally. Either make it a
  junction/FK like `lorebook_character` or document why persona binding is
  name-based.
- **Soft-delete-via-side-table** (`chat_deleted` id-set) — every chat read
  anti-joins a registry, and the `source_hash` release dance in
  `chat-import/commit.ts` is direct fallout (a unique key colliding with a row
  that is "deleted" but physically present). A `deleted_at` column + partial
  indexes would delete the whole hack. Works today; weigh only if another
  collision-with-a-ghost bug appears.
- **`vector_memory` dedups on a 64-bit content hash inside the PK** with
  `onConflictDoNothing()` — a hash collision inside one collection silently
  *drops* a distinct memory. Astronomically unlikely per-chat; note it and move
  on. (No ANN index is documented-deliberate at current scale — fine.)
- **CHECK constraints built via `sql.raw` string concatenation** — safe today
  (inputs are compile-time constants) and well-commented, but it's a pattern
  one careless copy-paste away from injection; the comment discipline is
  currently the only guard.
- **`chat.lineage_id` nullable-with-meaning** ("null = owner no longer has the
  character") — null carrying semantics is the kind of thing rule 5 pushes
  toward an explicit state; acceptable as documented, just don't add a second
  meaning to null.

---

## D. Looks wrong, is deliberate — do NOT "fix" without revisiting the docs

Listed so a future audit (or an eager agent) doesn't churn these:

1. **No FKs to `user` anywhere.** Forced: Better Auth owns the `user` table and
   drizzle-kit filters it out of the diff; the compensating control is the
   account-erasure sweep + tombstone. The cost (orphanable rows) is understood
   and bounded. Revisit only if the auth/Drizzle ownership split ever ends.
2. **`published_character.source_user_id` has no FK** — documented: catalog
   entries must *survive* publisher deletion. The whole point of migration 0019.
3. **`usage_event`/`wallet_*` chat/message refs without FKs** — financial
   records must survive content deletion. Correct.
4. **`text` + CHECK instead of native pg enums** — deliberate: enum DDL churn
   per new variant vs a one-line list edit. The single-sourced-list pattern in
   `billing.ts`/`usage.ts` is the house style (A3 is about tables that *forgot*
   it, not about the style).
5. **JSONB where it actually belongs** — `character_card.card` (external card
   format, content-addressed by its bytes), `analytics_event.props` /
   `wallet_ledger.meta` / `wallet_reserve.settle_meta` (genuinely open prop
   bags), `chat_scene_state.scene` (schema-validated at every boundary). The
   "so many jsonb fields" impression mostly comes from these plus the doc-store
   tables; the doc-store's real problem is A2 (fail-safe read), not JSONB
   per se.
6. **`chat_rate_hit` heap with no PK** — documented soft-cap design; rows are
   pruned by the limiter itself.
7. **`seq = MAX+1` message append, doc-store LWW `writeDoc`** — both are safe
   only under the advisory-lock discipline (`withChatTx`, `mutateDoc`), which
   is enforced by convention + `test:concurrency`. Fragile-looking, actually
   guarded.

---

---

# Part 2 — Query & ORM usage audit

**Verdict:** the write paths are the strongest part of this codebase — advisory-
lock discipline, CAS guards, idempotent ledger arbiter, `FOR UPDATE SKIP LOCKED`
queue claims, batched deletes. Zero SQL-injection surface was found: every raw
`db.execute`/`sql\`\`` site uses bound parameters, sort keys go through
whitelists, LIKE needles are escaped. The problems are concentrated on the
**read side**: one systemic load-everything read path that several pages funnel
through, admin/analytics aggregates that re-scan ever-growing tables on every
render, a few read-modify-writes that bypass the house locking discipline, and
row-by-row batch work.

## E. Read-path defects — fix these

### E1. `listChats()` hydrates the user's ENTIRE message history — and the hot pages call it twice

`listChatRows` (`src/lib/chat/chats.ts:192`) loads every chat row, then **every
`chat_message` row, then every `message_swipe` row** the user owns. That is the
right shape for export — but it is also the engine under all the list helpers,
which need almost none of it:

- `getResumeChatMap` / `getCharacterActivityMap` (`chats.ts:937,956`) need only
  *"last message timestamp per chat"* and *"does a user turn exist"* — both
  cheap SQL aggregates (`MAX(at)`, `EXISTS`) — yet they materialize every token
  of every conversation to compute them in JS.
- The home page (`src/app/(public)/page.tsx:226-227`) calls **both** helpers in
  parallel, so a single home render loads the full history **twice**. The
  library page (`library/page.tsx:36-37`) does the same via `getResumeChatMap` +
  `listChats`.
- `listChatsForCharacter` (`chats.ts:1420`) loads all chats and filters by
  `lineageId` **in JS** — no `WHERE lineage_id` (and per §B6 no index for one).
- `computeUserChatStats` (`src/lib/chat/chat-stats.ts:23`) loads the full tree —
  all message content — to produce **two integers** (`chatCount`,
  `messageCount`). A `SELECT count(*)` pair, in one round trip, replaces it.
- The admin user-detail page (`admin/users/[userId]/page.tsx:169`) builds the
  full chat export (messages + swipes + usage enrichment) even for the Account
  tab, which renders `chatCount` and nothing else from it.

This is O(user's lifetime content) per page view, growing forever, on the most-
visited pages. **Fix:** give the list paths their own metadata-only read — chat
rows + a lateral/grouped `MAX(at)`, `bool_or(role='user')`, `count(*)` — and
keep full hydration for `readChatById` and export only. This one change
de-fangs five call sites at once.

### E2. Memory-entity writes bypass the advisory-lock discipline

The house rule (CLAUDE.md rule 8) is that cross-replica read-modify-writes go
through `withChatTx`/`mutateDoc`. Two paths in
`src/lib/memory/chat-memory-entities.ts` don't:

- **`applyExtraction` (:408)** reads the full entity roster, resolves matches in
  JS, then issues per-upsert INSERT/UPDATE/DELETEs — **no transaction, no
  lock**. Two concurrent passes on one chat (queued backfill job + a manual
  "update memory now") interleave against stale roster reads. The
  `chat_memory_entity_chat_name_key` unique index + 23505→merge handler is the
  only backstop, and it catches only *identical-raw-name* collisions — an
  alias-overlap double-write sails through as a duplicate entity.
- **`editEntity` / `setPinned` (:352-392)** are read-then-write with no guard —
  concurrent hand-edits are silent last-write-wins.

**Fix:** wrap `applyExtraction`'s roster-read→write in `withChatTx(lockKey(userId,
chatId))` — the lock already exists and the extraction LLM call is already
outside it, so this adds no model-call serialization. `editEntity` can stay
LWW (single-field, low stakes) or take the same lock for free.

### E3. Admin analytics re-scan append-only tables on every render, unbounded and uncached

Every admin dashboard load (`force-dynamic`, no caching) runs live aggregates
over the three forever-growing tables (§B8). The worst offenders, verified:

- **`initialModel` (`admin-analytics.ts:249`)** — `DISTINCT ON (user_id) …
  ORDER BY user_id, created_at ASC` over ALL of `usage_event`, no range
  predicate, and no index serves that ordering. Full scan + sort, global,
  every load.
- **`getUserBreakdown` (`wallet-analytics.ts:250`)** — aggregates
  `wallet_ledger` with only a `created_at >=` predicate; the only ledger index
  leads with `user_id`, so this is a full ledger scan. `getPlatformStats`
  (:282) scans it all-time.
- `getOverview` / `modelUsage` / `dailySeries` / `midChatSwitches`
  (`admin-analytics.ts`) — bounded only when the admin picks a range; the
  default/all-time path scans the whole table. `midChatSwitches` and
  `modelPerCharacter` additionally pull every group into JS to filter
  (`HAVING count(DISTINCT model) > 1` belongs in SQL).
- `sessionize` (`analytics-events.ts:372`) — pulls a user's raw
  `page_view`/`app_heartbeat` timestamps into Node and sessionizes in JS; with
  the all-time range that's a user's full lifetime event stream per Activity-tab
  render. Sessionize in SQL (window `lag(ts)` + gap flag) or bound the range.
- `characterList` / `modelList` (`admin-analytics.ts:558,598`) — OFFSET
  pagination over a grouped `usage_event` set **plus a separate count(\*)
  subquery that re-runs the whole GROUP BY** — the full aggregate executes
  twice per page.
- `usageFacets` (`usage-log.ts:350`) with no `userId` — global
  `SELECT DISTINCT provider/model` over all of `usage_event`, no covering index.

**The fix is one pattern, not ten:** the codebase already solved this in
Discover — `unstable_cache(..., { revalidate })` around every shelf query. Wrap
the admin aggregates the same way (a 60–300 s TTL is fine for a dashboard),
and/or move the all-time numbers to a daily rollup row. Separately, give the
default ranges a bound. Note the same caveat inside Discover itself: the
popularity/engaging/segments queries have **no `created_at` bound and no
`(kind, character_id)` index**, so each cache-miss refresh is a full
`usage_event` scan — acceptable today because cached, but it's the next index
to add when that table grows.

### E4. Row-by-row batch writes and per-item ownership checks (lorebooks)

`src/lib/lorebooks/lorebooks.ts` does its bulk work one row at a time:

- `setCharacterLinks` (:153) — one INSERT per character link.
- `setLorebookLinksForCharacter` (:406,:422) — one ownership SELECT **per book
  id** (client-controlled list length), then one INSERT per id.
- `importCharacterBook` (:554) — one INSERT per world-info entry; imported card
  books can carry dozens.

Each is a serial round-trip; all three collapse to one `inArray` ownership
fetch + one multi-row `values([...])` insert (the pattern
`createImportedChat` and `vector-store.nativeInsert` already use). Same class,
lower stakes: `deleteChatsForCharacter` (`chats.ts:1490`) removes archive/trash
registry rows via per-chat `Promise.all` calls instead of two `IN (...)`
deletes.

### E5. Unbounded result sets on growth tables

- `listCatalog` (`published-catalog.ts:73`) — the whole live Discover catalog,
  no LIMIT, on every visit. Indexed (partial `live_idx`) but grows with the
  global catalog; needs pagination before the catalog does.
- `chatUsageRowsForUser` (`usage-log.ts:215`) — a user's lifetime chat
  generations, no LIMIT, loaded for admin export. Per-user bounded but
  unbounded in time; paginate or stream.
- `getLedger` (`wallet.ts:204`) — clean bounded LIMIT, but OFFSET-based; deep
  pages walk skipped rows. Keyset (`created_at, id <` cursor) when the ledger
  UI grows a "load more" past a few pages.

## F. Minor frictions — batch with other work

- **Sequential independent awaits:** `promptVersionStats`
  (`prompt-analytics.ts:54,85`) and `getPromptDetailView`
  (`admin-prompts.ts:190-220`) await 2–3 independent queries serially —
  trivial `Promise.all`s. `getBalance` (`wallet.ts:189`) same, two queries.
- **Repeated identical query:** `memoryView` → `listEntities` re-runs
  `assertChatOwned` → `readChatById` a second time per render
  (`chat-memory-entities.ts:241,273`) — accepted as a "cheap re-assert", but
  it's a full chat hydration (see E1), not cheap.
- **Defense-in-depth gap on entity mutations:** `editEntity`/`deleteEntity`/
  `promoteEntity` UPDATE/DELETE by entity `id` alone; isolation holds only
  because every caller runs the ownership gate first. Adding `eq(chatId)` to
  the write predicate makes isolation local to the statement (the same
  hardening `deleteLineage` already does with its owned-subquery scoping).
- **Unindexed JSONB predicate:** `clawbackForCharge` (`wallet.ts:691`) filters
  `meta->>'chargeId'` over the user's ledger rows — per-user scoped so fine
  now; an expression index if charge volume ever makes it hot.
- **Unlocked-but-converging RMW:** `refreshUserChatStats` (`chat-stats.ts:38`)
  — no lock, but a full idempotent recompute where last-writer-wins converges;
  acceptable, documented here so nobody "fixes" it into an increment.
- **`appendLineageHistory`** (`character-store.ts:297`) — read-MAX-then-insert
  without a transaction when called standalone; the `(lineageId, seq)` PK makes
  the race fail loudly rather than corrupt, and `setLineageCurrent` does hold a
  transaction + CAS. Fine; noted as a convention outlier.

## G. What the query layer gets right (don't churn these)

- **`wallet.ts` end to end** — every mutation under a `FOR UPDATE` row lock,
  ledger idempotency via the partial `(source, ref_id)` arbiter, balance cache
  updated in the same transaction, set-based drift check
  (`verifyAllBalanceInvariants`), anomaly alerts off the critical path.
- **`withChatTx` discipline in `chats.ts`** — lock + fresh read + CAS write in
  one transaction; targeted O(1) message mutations instead of rewrite-all;
  `createImportedChat` bulk-inserts in 1000-row batches under the 65535-param
  ceiling.
- **`memory-jobs.leaseNextJob`** — `FOR UPDATE SKIP LOCKED` with a partial
  unique live-job index: the textbook Postgres queue.
- **`task-executor`** — idempotent claim row (`onConflictDoNothing` on
  `(group_id, attempt)`) *before* any provider spend.
- **Batched maintenance deletes** — `account-erasure` and
  `pruneRawTaskBodies` walk big tables in LIMIT-ed CTE batches.
- **No injection anywhere** — bound params throughout; identifier-validated
  dynamic table names in the doc/id-set stores; whitelisted sort keys; escaped
  LIKE wildcards.
- **Discover** — cached (`unstable_cache`), bounded (`DISCOVER_SHELF_SIZE`),
  privacy-floored (`HAVING count(DISTINCT user_id) >= …`) shelf queries.

## Ranked query-layer fixes

1. **E1** — metadata-only chat list read (kills the double full-history load on
   home/library, the chat-stats recompute, and the admin count).
2. **E3** — cache/rollup the admin aggregates; bound `initialModel`,
   `getUserBreakdown`, `sessionize`.
3. **E2** — take the existing chat lock in `applyExtraction`.
4. **E4** — bulk the lorebook link/import writes.
5. **E5 + F** — pagination on the catalog/usage reads; the `Promise.all` and
   scoping-hardening one-liners whenever those files are next open.

---

## Suggested execution order (schema, Part 1)

1. **A1** PK flips + redundant-index drops (one migration, pure win, zero code churn beyond none).
2. **A2** doc-store fail-loud + quarantine (small code change; highest silent-damage potential).
3. **A3 + B6** one "constraints & indexes" migration (CHECKs on the six tables, `payment_topup` index, drop the redundant entity index).
4. **A5 + A7** FKs inside the chat/character domains + the rename migration (do together; both touch the same tables).
5. **A4** birthdate CHECK via the `db:setup` path.
6. **A6 + B8** extend the existing daily retention sweep: orphaned cards/avatars, `analytics_event`, `webhook_event`.
7. **B1–B5** are conventions to freeze now (new-column rules) and migrate only when a feature already touches the table.
