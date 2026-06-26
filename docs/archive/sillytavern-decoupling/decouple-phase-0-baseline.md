# Decoupling — Phase 0 baseline

> Companion to `docs/archive/sillytavern-decoupling/st-decoupling-and-character-storage.md` §5c.
> Captured 2026-06-23 on branch `decouple/phase-0-foundations`.
> This is the **safety net**: the known-good state every later phase diffs against.
> Re-run the commands below at the end of each phase; nothing here may regress.

## Foundations shipped in Phase 0

- **Capability flags** — `src/lib/decouple-flags.ts` (`CHAR_NATIVE_{SECRETS,INFERENCE,VECTORS,CHARACTERS}`),
  all default OFF. Documented in both `.env.*.example` and reported by `check:env`.
- **AI SDK installed** (used in Phase 2): `ai@^4.3`, `@ai-sdk/openai@^1.3`,
  `@ai-sdk/anthropic@^1.2`, `@openrouter/ai-sdk-provider@^0.4`. Type-check clean.
- **Vector store decided**: **pgvector** on the existing Postgres (Phase 3).

## Grep gate (must reach **0** by Phase 6)

```
grep -rlE "stForCurrentUser|stAdmin|st\.fetch|stForCredential" src
```

Baseline = **21 files**:

```
src/app/(app)/connection/page.tsx
src/app/api/admin/users/route.ts
src/app/api/chat/route.ts
src/app/api/connection/active/route.ts
src/app/api/connection/key/route.ts
src/app/api/connection/models/route.ts
src/app/api/connection/oauth/openrouter/route.ts
src/app/api/connection/test/route.ts
src/lib/auth/account-cleanup.ts
src/lib/auth/st-provision.ts
src/lib/billing/char-health.ts
src/lib/billing/fake-inference.ts
src/lib/billing/managed.ts
src/lib/card-moderation.ts
src/lib/characters.ts
src/lib/connection.ts
src/lib/import.ts
src/lib/public-library.ts
src/lib/st.ts
src/lib/summariser.ts
src/lib/vector-memory.ts
```

## Parity baseline — deterministic suites (all green)

| Suite | Result |
|---|---|
| `npm run test:lorebooks` | 10 passed, 0 failed |
| `npm run test:connection-picker` | 18 passed, 0 failed |
| `npm run test:chat-export` | 22 passed, 0 failed |
| `npm run test:billing` (unit portions) | pricing/fake/catalog/routing/wallet all pass (34/34 + suites) |

- `npx tsc --noEmit` → exit 0.
- **Known environmental gap:** the final `billing-tests.mjs` HTTP harness in the
  `test:billing` chain needs a live server on `http://localhost:3100` and
  `ECONNREFUSED`s when one isn't running. This is not a regression — it's an
  integration harness, out of scope for the static baseline. Run it against a live
  dev server when validating Phase 2 (inference).

## How to use this file

At each phase's parity gate (§3b):
1. Re-run the four suites above + `tsc` — all must stay green.
2. Re-run the grep gate — the count must only ever go **down**.
3. Manual chat-quality smoke per §3b (long RP chat exercising every action).

---

## Phase 1 — Secrets (shipped)

Branch `decouple/phase-0-foundations` (continued). Behind `CHAR_NATIVE_SECRETS`
(default off → unchanged ST behavior).

- **New seam** `src/lib/secrets.ts` — encrypted (AES-256-GCM, key from
  `CHAR_SECRETS_KEY` ?? `BETTER_AUTH_SECRET`) per-user store at
  `data/users/<id>/secrets.json`. Single entry per source (fixes ST's
  append/resurrect model). Public API: `readMaskedSecrets`, `hasSecret`,
  `readSecretValue` (raw, for Phase 2), `writeSecret`, `deleteSecret`.
- **Routing rule:** char-write iff `CHAR_NATIVE_SECRETS`; ST-write iff
  `!CHAR_NATIVE_INFERENCE`. So during the Phase-1 window (secrets on, inference
  still ST) writes **dual-write** to ST too, keeping ST `/generate` able to
  resolve the key. Phase 2 flips `CHAR_NATIVE_INFERENCE` and the ST passthrough
  stops; Phase 2 reads raw keys via `readSecretValue`.
- **Re-pointed call sites** (now go through the seam, no direct `st.fetch`):
  `api/connection/{key,active,test}`, `api/connection/oauth/openrouter`.
- **New test:** `npm run test:secrets` — 19 checks (encrypt-at-rest, raw
  round-trip, masked shape parity, has/overwrite/delete, per-user isolation,
  flag-off suppression).
- **Grep gate: 21 → 19 files** (key/active/oauth dropped direct ST; the seam is
  the lone new caller). `test:test` still on ST validation by design.
- **Data note:** flipping `CHAR_NATIVE_SECRETS` on starts the char store empty;
  users re-enter BYOK keys once (accepted, §5b-A).

**Not yet done in Phase 1:** managed keys still copy into `char-cred-*` ST
accounts via `billing/managed.ts` — that path is read-from-YAML in Phase 2.

---

## Phase 2 — Inference (core shipped)

Behind `CHAR_NATIVE_INFERENCE` (default off → unchanged ST behavior). The
innermost generate hop now goes direct-to-provider via the AI SDK and emits the
**same OpenAI-format SSE** the route already consumes, so the failover loop,
wallet reserve/settle, usage metering, drain-to-persist, and FINAL/ERROR markers
are untouched.

- **New seam** `src/lib/inference.ts`:
  - `streamNativeGenerate` — drop-in for `stc.fetch(...generate, stream)`; returns
    a `Response` with an OpenAI-SSE body built from AI SDK `streamText`.
  - `nonStreamNativeGenerate` — drop-in for the summariser's non-stream call;
    returns OpenAI-shaped JSON.
  - `generateParts` → normalized `GenPart` stream; `partsToSseResponse` /
    `partsToJsonResponse` do the synthesis (unit-tested in isolation).
  - **Failover contract preserved:** a provider error *before* any text → non-ok
    `Response` (route fails over / classifies); error *after* text → inline SSE
    error chunk (terminal mid-stream), exactly as ST behaved.
  - Provider map: openrouter (`@openrouter/ai-sdk-provider`), claude
    (`@ai-sdk/anthropic`), everything else OpenAI-compatible (`@ai-sdk/openai`
    with per-source base URLs); reverse-proxy/custom override the base URL and use
    `proxy_password` as the bearer. Anthropic skips frequency/presence penalties.
  - **No abort signal threaded** — drain-to-persist must outlive client disconnect.
- **Re-pointed (flag-gated, ST path kept in the `else`):** the chat route's
  managed + BYOK generate sites (`api/chat/route.ts`), and the summariser's
  managed + BYOK calls (`summariser.ts`). BYOK keys read raw via
  `readSecretValue` (Phase 1); managed keys from `CharCredential.apiKey`.
- **New test:** `npm run test:inference` — 21 checks (SSE assembly, usage+cost
  passthrough, null-cost omission, pre-stream error → non-ok, mid-stream error →
  inline chunk, [DONE] termination, non-stream JSON accumulation).
- **Grep gate: 19 (unchanged)** — ST calls are *gated*, not deleted; the count
  drops only at final cutover (Phase 5/6).
- **Live-validated** earlier: with managed off, a BYOK OpenRouter turn streamed a
  real reply through the char-stored key (the secret seam → AI SDK path).

### Phase 2b — connection-management + admin native paths (shipped)

All gated by `CHAR_NATIVE_INFERENCE`; ST path kept in the `else`.

- `nativeListModels` added to the seam — GET the provider's OpenAI-compatible
  `/models` (openrouter → `openrouter.ai/api/v1/models`); reverse-proxy/custom
  override the base URL. Returns `{ok,status,models,detail}` so callers fall back
  to suggested models / surface the provider message, as the ST path did.
- `api/connection/models` — native enumeration when the flag is on.
- `api/connection/test` — native validation: `nativeListModels` for enumerable
  sources, a 1-token `nonStreamNativeGenerate` probe for the rest. ST session now
  resolved lazily so native mode opens no ST connection.
- `billing/char-health.ts` — probes down the native path (catalog cred key +
  1-token direct generate) so a green check means the real native route works.

**Still deferred (genuinely niche; don't block the connection UX):**
- `azure_openai` — needs `@ai-sdk/azure` `createAzure` (not yet mapped).
- `makersuite`/`cohere` — mapped via their OpenAI-compatible base URLs; unverified
  against the live providers.
- OpenRouter `cost` passthrough via `providerMetadata` is best-effort (falls back
  to the price-table estimate when absent).

**Phase 2 status: complete** except the three niche items above. Inference,
summaries, model-listing, key-testing, and health all run char-native with the
flag on. Grep gate still 19 (ST paths gated, deleted at final cutover).

---

## Phase 3 — Vector memory (shipped, needs DB image swap to run)

Behind `CHAR_NATIVE_VECTORS` (default off). Embeddings + storage leave ST for a
local embedder + pgvector; the recall logic (RRF dual-query, `stableHash`,
`fuseByRRF`) is unchanged.

- **Decisions (Phase 0 + this phase):** pgvector image; local transformers.js embedder.
- **Embedder** `src/lib/embedder.ts` — `@huggingface/transformers`,
  `Xenova/all-MiniLM-L6-v2` (384-dim), lazy-loaded + cached, no API key (ST-parity).
  Marked external in `next.config.mjs` (`serverComponentsExternalPackages`).
- **Store** `src/lib/vector-store.ts` — Postgres `vector_memory` table
  (`vector(384)`), lazy `CREATE EXTENSION IF NOT EXISTS vector` + table + scope
  index. Exact cosine (`<=>`) scoped per chat (small N → fast, high recall);
  ivfflat/hnsw deferred. `nativeInsert` / `nativeQuery` / `nativePurge`.
- **Re-pointed** `vector-memory.ts` `insertMessages` / `queryMemory` / `purgeChat`
  behind `nativeVectors()`; ST path kept in the fallthrough. Purge-on-mutation
  wiring (edit/truncate/clear/hide/swipe/delete) is unchanged — it calls
  `purgeChat`, which now routes native.
- **Infra:** `docker-compose{,.prod}.yml` Postgres image → `pgvector/pgvector:pg16`
  (same PG16 major → data volume carries over). **Requires
  `docker compose up -d postgres` to apply** before the flag works.
- **Test:** `npm run test:vectors` — integration (needs the pgvector DB up +
  one-time model download): embed → store → cosine recall ranks the relevant
  message #1 (dragon/Rome/codeword probes) → topK/threshold → idempotent
  re-insert → purge. NOT in the default suite (infra-dependent).
- **Data note:** old vectra vectors are abandoned; `vectorIndexedThrough` re-embeds
  lazily on the next turn (clean rebuild — the §4a single-model-index safe path).
- **Edge cases honored (§4a):** one embedding model for the whole index;
  purge-on-mutation preserved; hidden-message exclusion unchanged (callers filter
  before insert). Grep gate still 19 (ST path gated).
- **Live-validated:** DB swapped to `pgvector/pgvector:pg16` (loob-postgres
  recreated, same volume, 18 users intact, pgvector 0.8.3); `test:vectors` 8/8 —
  dragon/Rome/codeword probes each rank #1, topK/threshold/dedup/purge all pass.

---

## Phase 4 — Characters (multi-commit; 4a shipped)

The largest phase: characters/avatars/import/moderation off ST onto a char-owned
content-addressed store. Behind `CHAR_NATIVE_CHARACTERS`. Built in slices because
the flag is all-or-nothing for the character UX (reads + writes flip together):
**4a** store foundation (done) → **4b** CRUD wiring → **4c** public library →
**4d** import + moderation.

### Phase 4a — content-addressed store foundation (shipped, not yet wired)

`src/lib/character-store.ts` — the storage layer that realizes the ~200MB→~200KB
win. No route touches it yet (zero behavior change; flag inert).

- **Avatars** content-addressed: `data/char-store/avatars/<sha256>.png`, written
  once. One image shared by N users / unchanged forks = one file. `putAvatar` /
  `getAvatar`.
- **Card records** immutable + content-addressed: `cards/<cardId>.json`,
  `cardId = sha256(cardJSON + avatarHash)` — identical public cards collapse to
  one record. `putCard` / `getCard` / `computeCardId`.
- **Ownership = pointers** (`data/users/<id>/characters.json`): `listOwned` /
  `addPointer` / `removePointer` / `setArchived`. A user "having" a public char is
  a pointer, no copy. **`fork`** does copy-on-write (new record, reused avatar
  blob, old pointer dropped) so public cards stay immutable.
- Reusable for 4b/4c: `card-sanitizer.ts` `extractCardFromPng` (PNG `chara`/`ccv3`
  tEXt parse), `character-card.ts` (V2/V3 model), `characters.ts` `parseCardSummary`.
- **Test:** `npm run test:character-store` — 23 checks (avatar dedup, immutable
  records, pointer add/list/remove/archive, isolation, the shared-record dedup
  win, copy-on-write fork). `data/char-store/` gitignored.

### Phase 4b — character CRUD wiring (shipped)

`characters.ts` now routes through the store behind `nativeCharacters()`; ST path
kept in the else.

- `buildCardJson` (form input → V2 card object) + `recordToCharacter` (card record
  → `Character`, reusing `toCharacter` via a synthetic `${cardId}.png` entry).
- Native branches: `listCharacters` (pointers → records → Characters, sorted),
  `getCharacter` (ownership-gated for isolation), `createCharacterCard` (avatar
  blob + card record + pointer; returns cardId), `deleteCharacterCard` (drop
  pointer + chat cleanup; shared blob/record kept for later GC),
  `writeCharacterTags` (per-pointer `tagsOverride` → **stable id**, no fork on
  every tag edit), `fetchAvatarFromSt` (cardId → avatarHash → blob `Response`).
- **Test:** `npm run test:characters-native` — 20 checks: create→list→get→tag→
  delete + full field mapping (firstMessage, alternateGreetings, systemPrompt,
  PHI, world, characterNote, tags, summary) + NSFW tag + isolation.
- Grep gate still 19 (ST path gated).

### Phase 4c — public library / Discover (shipped)

Most of `public-library.ts` is written in terms of the character abstractions
already made native in 4b (`listCharacters` / `getCharacter` / `fetchAvatarFromSt`
/ `writeCharacterTags` / `archiveCharacter`), so it flows through automatically.
The only native branches are the copy→pointer changes — **the storage-win realized:**

- **`clonePublicCharacter`** native → `addPointer(userId, cardId, "public")`. A user
  chatting a public character just points at the one shared record. **N users = N
  pointers + 1 record + 1 avatar blob** (was N full PNG copies).
- **`publishCharacter`** native → `addPointer(libraryId, cardId)` + map (no import
  copy; same content → same id → republish idempotent; un-archives if needed).
- **`unpublishCharacter`**, **`editCharacterTags`**, `fetchPublicAvatar`,
  `buildPublicCharacters`, `listPublishedSourceIds` — unchanged; they ride the
  now-native abstractions + the existing char-side archive registry.
- Archived state unified on the existing `character-archive` registry (not the
  pointer) so archive/restore + unpublish stay consistent; `recordToCharacter`
  reads it like the ST path does.
- Avatar routes (`/api/avatar`, `/api/public-avatar`) + `/start/[id]` clone entry
  need no changes — they call the now-native abstractions.
- **Test harness:** `next/cache` stub (`scripts/stubs/next-cache.mjs` +
  resolve-hook redirect) so Next-coupled libs are unit-testable.
- **Test:** `npm run test:public-library-native` — 13 checks: publish→clone→
  unpublish as pointers, the **4-pointers→1-record→0-copies** dedup win, prior
  cloners keep their characters after unpublish.
- Grep gate still 19 (ST path gated).

### Phase 4d — native import + moderation (shipped) → **Phase 4 complete**

- `card-sanitizer.ts`: `SanitizedCard` now also returns the rebuilt `card` object
  (for the store record) — no re-parse.
- `import.ts` native (`nativeCharacters()`): PNG/JSON → sanitize → moderate →
  store (`putAvatar` of the re-encoded PNG / null for JSON + `putCard` +
  `addPointer("imported")` + `markImported`). Zip/yaml/charx refused with 415 (no
  char-native parser yet — admin-only, documented gap). Import-by-URL fetches the
  remote card char-side behind an **SSRF guard** (`ssrf.ts` `checkPublicUrl`:
  blocks non-http(s) + private/loopback/link-local/metadata hosts; deliberately
  separate from the inference reverse-proxy path, which may target localhost).
- `card-moderation.ts` native (`nativeInference()`): classifier runs via
  `nonStreamNativeGenerate` (same path as the summariser); still fails-open.
- **Test:** `npm run test:import-native` — 16 checks (9 SSRF cases, native JSON
  import → store → resolves + marked untrusted, yaml refused 415, URL SSRF block).

**Phase 4 status: complete.** With `CHAR_NATIVE_CHARACTERS` on, characters,
avatars, public library, import, and moderation all run char-native; ST holds no
character state. Known gap: zip/yaml/charx/byaf import (admin-only) needs a
char-native parser. Grep gate still 19 (ST paths gated; deleted in Phase 5/6).

---

## Cutover-readiness validation (all four flags ON, integrated)

Ran a throwaway server with **all of CHAR_NATIVE_{SECRETS,INFERENCE,VECTORS,
CHARACTERS}=1** at once (managed off for BYOK):
- Server boots clean — pgvector + transformers.js + AI SDK + every native module
  load together with **no build/import conflict** (the real risk of the heavy
  embedder dep + Next config).
- Native character create → content-addressed card record + `created` pointer on
  disk → **visible in `/library`** (native `listCharacters`/`createCharacterCard`
  work integrated).
- Combined with the per-phase live validations (P1 secrets, P2 real BYOK streamed
  chat, P3 pgvector recall) + 162 unit checks, **Phases 0–4 work together**.

### IMPORTANT — Phase 5/6 ordering

Phases 5–6 DELETE the ST fallback. That fallback is the *active* path while the
flags default OFF, so the deletion **must follow a real cutover**:

1. **Cutover (operational, §5b Option A):** in the target deploy, set the
   `CHAR_NATIVE_*` env flags to `1`. Prereqs: pgvector image live (prod DB swap),
   admin **re-publishes Discover** from source cards (the char-store starts
   empty), users **re-enter BYOK keys**. Heads-up posted.
2. **Bake:** run native in prod, confirm healthy (the §3b gate).
3. **THEN Phase 5/6:** delete the now-dead ST code + remove the container.

Do NOT delete ST code before a prod cutover has proven the native path — you'd be
removing a safety net that hasn't been relied on yet.

## Phases 5–6 — DONE: SillyTavern eliminated

ST has been removed from the codebase and stack. Native is the only path (the
`CHAR_NATIVE_*` flags are gone — there's no ST fallback to gate).

**Phase 5 (code):** every consumer made native-only (ST else-branches + flag
guards deleted) — `secrets`, `vector-memory`, `summariser`, `card-moderation`,
`characters`, `import`, `public-library`, `billing/char-health`, the chat route,
`connection/{models,test}`, the avatar route, the connection page. Provisioning
torn out (signup hook, account-cleanup disable, admin ban/unban mirror). Deleted
`src/lib/st.ts`, `auth/st-provision.ts`, `billing/managed.ts`, `decouple-flags.ts`.
`fetchAvatarFromSt → fetchAvatar`; vector insert/query drop cfg/connection params.

**Phase 6 (infra):** removed the `st` service + `depends_on` + `ST_*` env +
`char-st-*` volumes from `docker-compose.prod.yml` (dev compose had none); dropped
ST vars + the dead `CHAR_NATIVE_*` flags from `.env.*.example` and `check-env.mjs`
(kept `CHAR_SECRETS_KEY`); deleted the vendored `st/` tree (gitignored). Added a
brief secret-encryption note.

**Verification:** grep gate `stForCurrentUser|stAdmin|st.fetch|stForCredential` =
**0** in `src`; `tsc --noEmit` clean; `next lint` clean; all unit suites green
(secrets/inference/character-store/characters-native/public-library/import +
lorebooks/picker/chat-export); `test:vectors` 8/8 on live pgvector.

### Operator cutover note (when deploying this)

The running app reads BYOK keys, characters, and vectors from char-native stores
that start EMPTY. Before/at deploy: ensure the Postgres image is `pgvector/pgvector`
(dev already swapped); admin re-publishes Discover from source cards; users
re-enter BYOK keys.

ST container teardown: in **dev**, this project never ran its own ST container —
`docker-compose.yml` only defines `postgres`; the old dev code pointed
`ST_BASE_URL` at a SEPARATE, externally-managed SillyTavern instance, which is
NOT part of this stack and must be left alone. In **prod**, the `st` (`char-st`)
service + `char-st-*` volumes defined by the old `docker-compose.prod.yml` are the
only ST resources this project owned; they're removed from compose here, so a
`docker compose up -d` no longer starts them (drop any old `char-st` container +
`char-st-*` volumes on that host once deployed).

With all per-user state (secrets, vectors, characters) able to run char-native,
the per-user ST account machinery becomes dead weight:
- Phase 5: remove `provisionStUserAfterSignup`, `account-cleanup` ST disable,
  `admin/users` `stAdmin`, `provisionCredential`/`stForCredential`, the ST health
  probe; admin user list reads Postgres only.
- Phase 6: flip all `CHAR_NATIVE_*` on by default; grep gate → 0; delete
  `st.ts`/`st-provision.ts`/managed ST bits; remove the `st` service + `ST_*` env;
  drop the vendored `st/` tree. Run the §3b parity gate once more. **ST eliminated.**
