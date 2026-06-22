# SillyTavern Decoupling & Character Storage Efficiency

> **Status:** Analysis / proposal. No decoupling code changed yet.
> **Date:** 2026-06-09 (original analysis)
> **Author:** Investigation with Claude Code (Opus 4.8)
>
> This document captures (1) how heavily loob depends on SillyTavern ("ST"),
> (2) how hard it would be to decouple, (3) whether the Vercel AI SDK helps,
> and (4) the concrete storage inefficiency in the character/publish model that
> ultimately motivates removing ST from the character path. It records both the
> findings and the reasoning chain that led to the conclusion, so the decision
> is auditable later.

> **⚠️ Currency note — re-verified against `main` @ `bb3252475` on 2026-06-21.**
> The character-storage analysis (§4) and the overall phasing are unchanged and
> still correct. **But the inference architecture changed substantially *after*
> the original 06-09 authoring**: the prepaid wallet + metered managed inference
> (06-13) and the **Loob managed catalog with per-credential ST accounts and
> multi-backend failover** (06-16), plus catalog hot-reload and ST health probes
> (06-19), all landed later. Sections that describe inference as "BYOK → one ST
> generate call" (originally §3, roadmap slice #5, secrets migration §5b) have
> been updated below to reflect the **two** credential paths now in play. Counts
> were re-measured: **19 distinct ST API endpoints across 22 files** (was "~17 /
> ~14"). Claims are pinned to function/module names rather than line numbers,
> which drift.

---

## TL;DR

- loob is **tightly coupled** to ST as a backend engine, but the coupling is
  **clean at the HTTP layer** and concentrated in a small set of capabilities:
  **inference, secrets, vector embeddings, character storage, and (redundant)
  multi-user isolation.**
- A full decouple is a **~2–4 week, low-risk, phased refactor** — not a rewrite.
  The intelligence layer (prompt composition, lorebooks, tokenization, chat
  storage) is **already loob-native**.
- The **Vercel AI SDK** meaningfully de-risks and shortens the *inference* and
  *embedding-generation* slices. It does **not** help with storage/secrets/
  isolation (pure plumbing), and its headline "Generative UI" feature is **not
  applicable** to loob's roleplay-chat UI.
- The **decisive reason to act** is not architectural tidiness — it's a concrete,
  scaling **storage inefficiency**: the "copy-not-flag" character model clones a
  full PNG + metadata into every user's ST account when they chat a public
  character. 1,000 users on one ~200 KB character = **~200 MB of duplicate PNGs**.
- **Recommendation:** Two phases.
  1. **Phase 1 (days, inside ST):** stop cloning public characters on chat-start;
     resolve them shared-read from the library account; clone copy-on-write only
     on edit/fork. Kills ~99% of the duplication immediately.
  2. **Phase 2 (the elimination):** move character storage to a loob-owned,
     content-addressed store (hash-deduped avatars + single metadata record +
     pointer ownership). This is the slice of decoupling that pays for itself.
     The rest of ST (inference, secrets, vectors) can follow opportunistically.

---

## 1. How heavily does loob depend on ST?

ST runs as a **separate, internal-only container** (`http://st:9779`, never
publicly exposed; `docker-compose.prod.yml`). loob depends on it the way an app
depends on a database. There is **no local inference in loob itself**.

### Capabilities delegated to ST

| Capability | ST endpoint(s) | Dependency |
|---|---|---|
| **BYOK LLM inference** (chat + summarize) | `/api/backends/chat-completions/generate` | Critical |
| **Managed LLM inference** (Loob catalog; *added 06-16*) | `/api/backends/chat-completions/generate` as `loob-cred-*` accounts | Critical |
| **API key / secrets storage** (user BYOK keys **+ loob's own managed keys**) | `/api/secrets/{read,write,delete}` | Critical |
| **Character library + avatars** | `/api/characters/*`, `/characters/{id}.png` | Critical |
| **Import by URL** (chub/janitor card links) | `/api/content/importURL` | Moderate |
| **Vector embeddings** | `/api/vector/{insert,query,purge}` | Critical |
| **Model listing** | `/api/backends/chat-completions/status` | Critical |
| **Catalog health probes** (*added 06-19*) | `/api/backends/chat-completions/generate` (1-token, per backend) | Moderate |
| **Multi-user + per-credential account provisioning** | `/api/users/{get,create,disable,enable,login}` | Moderate (redundant for users; load-bearing for managed creds) |

All ST calls funnel through one client module: `src/lib/st.ts` (sessions, CSRF,
per-user login) plus `src/lib/auth/st-provision.ts` (per-user account
provisioning, HMAC-derived passwords) and `src/lib/billing/managed.ts`
(per-credential `loob-cred-*` accounts for managed inference). **19 distinct ST
API endpoints (+ `/csrf-token` + `/api/users/login`) across 22 files** (measured
@ `bb3252475`; the original "~17 / ~14" predated the billing subsystem). The
22 call-site files: `st.ts`, `auth/st-provision.ts`, `auth/account-cleanup.ts`,
`characters.ts`, `connection.ts`, `summariser.ts`, `vector-memory.ts`,
`import.ts`, `public-library.ts`, `card-moderation.ts`, `billing/managed.ts`,
`billing/loob-health.ts`, `billing/fake-inference.ts`, and the
`api/{chat,connection/*,admin/users,avatar}` routes.

### Capabilities loob already owns natively (no ST dependency)

- **Prompt composition** — `src/lib/prompt-composer.ts` (full ST-parity assembly)
- **Chat persistence** — `src/lib/chats.ts` (its own JSON files under
  `data/users/<userId>/chats/`)
- **Lorebook / world-info engine** — `src/lib/lorebooks.ts`
- **Tokenization** — `src/lib/tokenizer.ts` (real per-model tokenizers)
- **Auth & sessions** — Better Auth + Postgres; ST touched only for provisioning

**Key observation:** loob deliberately reimplemented the *intelligence* layer
(see `docs/ST-DIVERGENCE.md`, `docs/ST-PARITY-PLAN.md`) because it wanted control
ST wouldn't give. ST's remaining role is shrinking toward "a provider proxy + a
folder of PNGs + a secret store."

---

## 2. How hard is it to decouple?

**Verdict: moderately easy — a well-scoped, low-risk, phased refactor.** The HTTP
surface is small and well-defined, and the stateful pieces (except characters)
already live loob-side.

### Roadmap (easiest → hardest)

| # | Capability | ST today | Replacement | Effort | Risk |
|---|---|---|---|---|---|
| 1 | Session/CSRF | `/csrf-token` handshake per call | Delete — Better Auth owns sessions | ~1 day | None |
| 2 | Multi-user isolation | Redundant per-user ST accounts | Remove — loob's `data/users/<id>/` + Better Auth is the real boundary | ~1 day | None |
| 3 | API keys/secrets (BYOK **+ managed**) | `/api/secrets/*` encrypted store | Postgres rows or per-user `secrets.json`; managed keys read from `loob-models.yaml` directly | 2–3 days | Minimal — but must cover **both** credential paths |
| 4 | Characters | `/api/characters/*`, avatars in ST | loob-owned content-addressed store | 2–3 days | One-time migration |
| 4b | Import-by-URL | `/api/content/importURL` (ST fetches + parses the remote card) | loob-side server fetch + PNG/JSON card parse | ~1 day | SSRF guard on user-supplied URL |
| 5 | Chat inference (BYOK **+ managed catalog + failover + wallet**) | `/api/backends/chat-completions/generate` (BYOK as user; managed as `loob-cred-*`) | Direct provider calls (ideally via AI SDK); replicate failover chain + wallet reserve/settle natively | **5–7 days** (was 3–4; re-scoped — see §3) | Per-provider shapes; **preserve failover + wallet + health probes** |
| 6 | Vector memory | `/api/vector/*` (ST hosts embeddings) | Local Xenova *or* embedding API + pgvector/sqlite-vec | 4–5 days | Vector store choice; reindex on model switch |

**Total: ~15–22 days serial, much of it parallelizable.** (Up from the original
"~12–18" — the inference slice grew once managed catalog inference landed.)

### Why it's not harder

1. **Inference is the critical path and is mostly done — *for the payload/SSE
   layer.*** loob already builds an essentially OpenAI-compatible payload
   (`src/lib/connection.ts`) and already handles multi-format SSE streaming
   (`extractDeltaText` tolerates `delta.content` / `message.content` / `text`).
   ST is acting as a *provider router*; you inline that routing. **Caveat (post
   06-16):** the *orchestration* around that payload is no longer trivial — the
   managed catalog adds a multi-backend failover loop and a prepaid-wallet
   reserve/settle wrapper (both already loob-owned in `api/chat/route.ts`, so
   they carry over — but they must be preserved, not deleted, when the ST hop is
   removed). See the new managed-inference subsection in §3.
2. **Everything stateful except characters already lives loob-side.** Chats,
   settings, personas, lorebooks are loob JSON files today.
3. **ST's security layer is redundant, not load-bearing.** loob's filesystem +
   Better Auth session isolation is already complete; userId comes from a
   verified session, never client input, and path-traversal is guarded.

### Load-bearing gotchas to preserve

- **Reverse proxy / custom endpoints** (`reverse_proxy` + `proxy_password`) —
  self-hosters (vLLM/Ollama/proxied ST) depend on this; the replacement must keep it.
- **Per-provider request shapes** — Claude's `/v1/messages` (`max_tokens`,
  `stop_sequences`) and Azure's URL/`api-version` differ from OpenAI.
- **Vector model switching** — changing embedding source orphans old vectors;
  need reindex-on-change or model-versioned vectors.

### Vector memory — verified status (decoupling item #6)

This slice was double-checked because "wired" ≠ "running." **Verdict: it is
genuinely ON by default and exercised on every chat turn — not dead code.** This
makes #6 the only decoupling slice that introduces a genuinely *new* component
(embedder + vector store) rather than just re-pointing an HTTP call.

Evidence (point-in-time; line numbers may drift, structure is solid):

- **On by default, no user toggle.** `src/lib/settings.ts` →
  `vectorMemoryEnabled: true`; `vectorMemorySource: process.env.ST_VECTOR_SOURCE
  ?? "transformers"`. No per-user UI control disables it.
- **Invoked every turn** in `src/app/api/chat/route.ts`, all gated behind
  `if (settings.vectorMemoryEnabled)`:
  - `insertMessages` — embeds messages aging out of the protect window; then
    `setVectorIndexed()` records progress via `vectorIndexedThrough` on the chat.
  - `queryMemory` ×2 + `fuseByRRF` — the dual-query RRF recall.
  - Recalled items injected into the prompt under *"Relevant earlier moments
    (recalled from this conversation)"* (`src/lib/prompt-composer.ts`).
  - `purgeChat` fires on clear / truncate / swipe / edit / delete
    (`src/app/api/chat-sessions/[chatId]/route.ts`).
- **Really hits ST's local embedder.** ST's `/api/vector/*` endpoints have no
  feature gate and default `source` to `transformers`. The embedding model runs
  **in-process in ST** via sillytavern-transformers (ONNX/WASM), auto-downloaded
  on first use — no API key, no external call.
- **Embedding model in practice ≠ the loob comment.** The shipped ST config
  (`st/config.docker.yaml`) overrides the model:
  `extensions.models.embedding: Cohee/jina-embeddings-v2-base-en`. So embeddings
  use **jina-v2-base-en**, not the `Xenova/all-mpnet-base-v2` named in
  `vector-memory.ts`'s header comment.
- **No dedicated vector DB today.** ST's vectors endpoint is backed by **vectra**
  — an embedded, file-based store (vectors persisted as JSON on ST's disk),
  scoped one collection per chat id. This is the same "per-user/per-chat files in
  ST's data dir" pattern as the character problem, and shares its scaling limits.

**Decoupling consequence:** removing ST here means replacing *two* things — the
embedder (jina-v2 → Xenova in-process, or an embeddings API via the AI SDK's
`embedMany()`) **and** the vectra file store (→ `pgvector` on the existing
Postgres, or `sqlite-vec`). loob's retrieval logic (`fuseByRRF`, dual-query
recall, `stableHash`) is already loob-owned and carries over unchanged. Moving to
pgvector is an *upgrade*, not a like-for-like swap, since vectra doesn't index or
scale like a real vector store.

---

## 3. Inference today: two credential paths, not one

> **Added 2026-06-21.** The original doc described inference as a single BYOK
> path. Since 06-13/06-16 there are **two** paths through the same ST `generate`
> endpoint, and the managed one wraps that call in orchestration that must be
> preserved when ST is removed. This subsection documents the current reality
> before the (unchanged) AI-SDK analysis that follows.

A chat turn is **managed** iff the user picked the `"loob"` provider *and* the
chosen branded model resolves in the admin catalog; otherwise it's **BYOK**
(`src/app/api/chat/route.ts`).

**BYOK path (original).** User's own provider + model + key. The key lives in
*their* ST account's secret store (`/api/secrets/write`). The turn calls
`/api/backends/chat-completions/generate` **as that user** (`stForCurrentUser`);
ST resolves the key and routes upstream. No wallet, no failover.

**Managed path (`src/lib/billing/`, added 06-16).** The user spends a prepaid
µUSD wallet against loob's *own* provider keys:

- **Per-credential ST accounts.** Each named credential in `loob-models.yaml`
  maps to a dedicated ST account `loob-cred-<name>` (`managed.ts` →
  `stForCredential` / `provisionCredential`), and loob writes *its own* key into
  that account's ST secret store. So **ST now holds two classes of secrets**:
  per-user BYOK keys *and* loob's managed keys.
- **Catalog resolution + multi-backend failover.** A branded model resolves to
  an ordered list of backends (real provider + model + credential ref). The chat
  route tries them in priority order, **failing over before any byte streams** on
  infra/auth/rate-limit status (`408 / 429 / 401 / 403`); a non-failover status
  fails fast to avoid burning paid attempts. Mid-stream failures can't fail over.
- **Wallet reserve/settle.** A **pre-flight reserve gate** holds the ceiling
  (prompt + max-completion at the branded price) against the wallet via
  `reserveForTurn`; the stream finishes; `settleTurn` reconciles to actual tokens
  and releases the unused hold. Summaries debit too (idempotent, not gated). This
  is the over-spend defense — it must survive the migration intact.
- **Catalog hot-reload + health probes (06-19).** `loob-models.yaml` reloads on
  mtime change; `billing/loob-health.ts` probes each backend down the **real**
  managed path (`stForCredential` + a 1-token `generate`) so a green check means
  the actual route works. Both are extra ST coupling that didn't exist at 06-09.

**Decoupling consequence.** Slice #5 is no longer "inline one provider router."
It is: (a) move BYOK keys *and* managed keys off ST secrets — managed keys can be
read straight from `loob-models.yaml` instead of round-tripping through a
`loob-cred-*` ST account; (b) keep the failover loop and wallet reserve/settle
(already loob-owned in `route.ts` — re-point their inner `generate` call at the
provider directly / the AI SDK, don't rewrite the orchestration); (c) replace the
ST-based health probe with a direct one. The good news: the orchestration is
*already on loob's side of the wire* — only the innermost HTTP hop is ST's.

## 3a. Does the Vercel AI SDK help?

**For inference and embedding-generation: clear yes. For everything else: no.**

| Decoupling pain point | AI SDK answer |
|---|---|
| Per-provider request shapes (OpenAI vs Claude vs Azure) | One `streamText({ model, messages, ... })`; differences abstracted |
| Multi-format SSE parsing (`extractDeltaText`) | SDK normalizes streaming; consume a unified `textStream` |
| Provider routing/multiplexing (what ST does) | `@ai-sdk/openai`, `@ai-sdk/anthropic`, `@ai-sdk/mistral`, `@openrouter/ai-sdk-provider`, `workers-ai-provider`, Ollama, etc. |
| **Reverse proxy / custom endpoints** | `createOpenAICompatible({ baseURL })` + `baseURL`/`headers` on official providers |
| Embedding generation (vector slice) | `embed()` / `embedMany()` across OpenAI/Mistral/Cohere/Google |

**Net effect:** the AI SDK *is* essentially the `src/lib/inference.ts` router we'd
otherwise hand-roll, and it's **lower-risk than the current hand-rolled SSE
parsing** — a quality win, not just a cleanliness win. It replaces the
*payload/SSE/provider-routing* layer; it does **not** touch the failover loop or
wallet reserve/settle (§3), which stay loob-owned regardless. With the AI SDK the
inference slice drops from ~5–7 days to ~4–5 (the failover/wallet orchestration is
the irreducible part); full decouple from ~15–22 days to ~13–18.

### Behaviour to preserve when swapping in the AI SDK

The current chat route does more than relay tokens — porting it naively will
regress two behaviours that are easy to miss because they live *after* the happy
path:

- **Drain-to-persist after client disconnect.** `src/app/api/chat/route.ts`
  keeps reading the upstream model stream even once the browser disconnects
  (`clientGone`), so the *full* assistant turn is still saved to the chat file.
  With `streamText`, do not tie the upstream read to the HTTP response lifetime;
  consume the whole `textStream` (or use `onFinish`/`consumeStream`) and persist
  there, independent of whether the client is still connected.
- **Error classification, not pass-through.** The route never forwards raw
  upstream errors (they name internal hosts, request IDs, echoed headers).
  `logUpstreamError` + `classifyUpstreamError` map status → friendly code
  server-side. The AI SDK surfaces provider errors differently (thrown
  `APICallError` / `onError`), so the classification layer must be re-wired onto
  the SDK's error channel, not deleted.

### Where it does *not* help

- **Vector storage** — AI SDK does embedding *generation only* (explicitly no
  vector store). You still need pgvector/sqlite-vec, and loob's RRF fusion stays
  loob-owned.
- **Secrets / characters / multi-user / session** — pure plumbing; AI SDK is
  silent here.
- **Generative UI** (the linked feature) — streams React components from LLM
  *tool calls* (e.g. "render a weather widget"). loob streams plain assistant
  text into existing chat components; the model doesn't emit UI. **Not applicable.**

### Multi-tenant caveat

ST gives a self-service, bring-your-own-key, per-user, runtime-selectable
provider/model/proxy model. The AI SDK supports all of it, but you instantiate
providers **dynamically per request** from the user's stored connection settings
(`createOpenAI({ apiKey: userKey, baseURL: userProxy })`) rather than statically.
loob's `connection.ts` already carries `source` / `model` / `reverseProxy` /
`proxyPassword`, so the mapping is clean.

---

## 4. The character storage inefficiency (the real motivator)

This is the concrete, scaling pain that justifies acting — not architectural
tidiness.

### How the "copy-not-flag" model works today

**Storage location.** Characters physically live in **per-user ST data
directories**. Each loob user maps to an isolated ST account
(`loob-<slug>`, HMAC-derived password; `src/lib/auth/st-provision.ts`). Public
characters live in a dedicated **library account** (`PUBLIC_LIBRARY_USER_ID`;
`src/lib/public-library.ts`).

**Publish (admin).** `src/lib/public-library.ts:155-193`: fetch the admin's card
PNG → import (copy) it into the library account → record a mapping in
`data/<libraryUserId>/published-map.json` (`src/lib/publish-map.ts`). Republish
deletes the prior public copy first. (1 copy in the library.)

**User chats a public character.** `src/app/start/[id]/page.tsx` →
`clonePublicCharacter(userId, id)` (`src/lib/public-library.ts:109-127`): fetch
the public PNG from the library → **import a full copy into the user's own ST
account** → redirect to chat. **This is the duplication.**

**Why the clone exists.** Chats already store only a reference, not card data:

```ts
// src/lib/chats.ts
export interface ChatSession {
  id: string;
  characterId: string;  // avatar filename stem — NOT the card data
  messages: ChatMessage[];
  // ...
}
```

But character resolution — `getCharacter(userId, id)` — looks **only in the
calling user's ST account** (`stForCurrentUser`). So the card *must* physically
exist in that account for the chat to render. The clone is the path of least
resistance ST offers; ST has no "read a shared character from over there" concept.

**Avatar serving.** Two proxy routes, both pulling from ST on-demand, no
loob-side caching:
- `/api/avatar/[id]` — auth'd, from the calling user's ST account.
- `/api/public-avatar/[id]` — unauth'd, from the library account. *(This already
  proves a shared-read path works against ST.)*

### Concrete footprint — 1,000 users chat one ~200 KB character

| Component | Copies | Size | Total |
|---|---|---|---|
| Library account PNG | 1 | ~200 KB | 200 KB |
| **User clones** | **1,000** | ~200 KB each | **~200 MB** |
| User chats (reference only) | 1,000 | ~2 KB each | ~2 MB |

**~200 MB of duplicated PNGs** for one character — plus *update decoherence*
(republishing leaves 1,000 stale clones) and *archive leakage* (unpublished
copies linger on disk). No content-hashing, no dedup; every clone is an
independent file.

### Why this points at ST

ST's whole model is "every user gets an isolated data dir of independent files."
There is **no shared blob store, no content-addressing, no dedup, no pointer
ownership.** The *efficient* model — store the immutable public card once, share
it read-only, dedup avatars by content hash, represent ownership as a pointer,
and copy-on-write only on edit — is something ST has no primitives for. To do it
right you build loob-owned storage and route around ST. At that point ST is dead
weight for characters.

**Important nuance (intellectual honesty):** ST does **not strictly force** the
duplication. loob *chose* to resolve every character from the calling user's
account; it could resolve public characters from the shared library instead
(`/api/public-avatar` already does exactly this for images). So the worst of the
waste is fixable *inside* ST (Phase 1). The case for removing ST from characters
rests on wanting the *clean* model (dedup + pointers + copy-on-write), which ST
can't express — not on "it's impossible otherwise."

---

## 5. Recommendation

### Phase 1 — Stop cloning public characters (copy-on-write). ~1–2 days, inside ST.

The chat already stores a reference; teach resolution *where* to look.

1. When a user chats a public character, **don't clone.** Record the source on
   the chat — e.g. `characterSource: "public"` (or a `pub:` id prefix) alongside
   `characterId`.
2. In `getCharacter` / the compose path, branch: if the chat's character is
   public, resolve from the **library account** (reuse `listPublicCharacters` +
   `/api/public-avatar/[id]`); otherwise resolve from the user's account as today.
3. Clone **copy-on-write** — only when a user actually edits/forks a public
   character do you create their own mutable copy (new id).
4. "Save ✓" becomes a lightweight favorite/pointer, not a file copy.

**Result:** 1,000 users on one character → **1 library copy, 0 user copies**
(~200 MB → ~200 KB). Bonus: republishing updates everyone instantly (better
coherence than today's stale clones). Works today, no backend change.

### Phase 2 — loob-owned, content-addressed character store. (The characters slice of decoupling.)

- **Avatars: content-addressed by hash.** Store each PNG once at
  `avatars/<sha256>.png`; the character record holds the hash. Shared images (and
  forks that didn't change the image) dedup automatically.
- **Metadata: store once, reference.** One record per distinct character
  (public or user-made). JSON-on-disk (consistent with how chats are stored) is
  fine; choose Postgres rows only if you need to *query* across characters (tag
  search, "most-chatted"). The duplication is the problem, not the format.
- **Ownership = pointers + copy-on-write.** Public char = one shared record; a
  user "having" it = nothing until they fork/edit (new record, reused avatar
  blob). User-made chars = one owned record each. No per-user duplication.

This also dissolves the main reason characters need per-user ST accounts — the
single biggest simplification in the whole decoupling effort. Inference, secrets,
and vectors can then leave ST opportunistically, each when it actually annoys you.

### Gotchas to plan for

- **Lorebooks/world travel with characters.** A public character's `world` field
  references a lorebook that *also* lives per-user in ST. Whatever shared-read
  fallback Phase 1 builds for the card **must cover the attached lorebook too**,
  or chats silently lose world info.
- **Fork semantics.** "Edit a public character" should fork into a private copy
  (copy-on-write), preserving public immutability.

---

## 5b. Data migration & cutover (the part a runbook needs)

The roadmap above is a *strategy*. Each slice that holds state in ST needs a
concrete extract→load→verify step before ST can be switched off. None of this is
hard, but skipping it means data loss, so it is enumerated here.

### Secrets (slice 3) — two stores, not one

ST's secret store is encrypted on its disk and only readable *through* ST. There
are now **two** classes of secret in ST (see §3); the migration must run **while
ST is still up** and cover both:

1. **BYOK keys (per user).** For each provisioned user, `stForCurrentUser(userId)`
   → `/api/secrets/read` to pull the plaintext secret object (API keys,
   OpenRouter token, etc.). Re-persist into the new store (Postgres rows or
   per-user `secrets.json`), re-encrypting at rest with loob's own key.
2. **Managed keys (`loob-cred-*`).** These are *not* lost if ST dies — the source
   of truth is already `loob-models.yaml` on loob's disk, and `managed.ts` merely
   *copies* them into `loob-cred-*` ST accounts at provision time. Migration here
   is just "stop copying into ST; read from the YAML directly." No extract step;
   delete `provisionCredential` / `stForCredential` once inference is re-pointed.
3. Verify BYOK counts match (users-with-secrets before vs after), then cut the
   `/api/connection/*` routes and the managed inference path over to the new store.

There is **no bulk export endpoint** for BYOK — it is one authenticated read per
user. (Managed keys need no export — they never originated in ST.)

### Characters + avatars (slice 4)

The card data lives *inside* the PNG (V2/V3 embedded JSON), so the PNG **is** the
source of truth — no separate metadata export needed:

1. For each user (including the `PUBLIC_LIBRARY_USER_ID` account),
   `/api/characters/all` → list, then pull each `{id}.png` via `fetchAvatarFromSt`.
2. Write each PNG into the content-addressed store (`avatars/<sha256>.png`),
   parse the embedded card into the new metadata record, and record ownership as
   a pointer.
3. Dedup falls out for free: identical PNGs (the public clones) collapse to one
   blob by hash. This is the migration that *realises* the ~200 MB → ~200 KB win.
4. Preserve the publish-map (`published-map.json`) and per-user archive lists so
   Discover and unpublish state survive.
5. Carry `world`/lorebook references across at the same time (see Gotchas).

### Vectors (slice 6)

Do **not** try to export vectra's JSON files. Embeddings are cheap to recompute
and are model-specific anyway. Cutover = stand up the new store (pgvector /
sqlite-vec), then **reindex on demand**: the existing `vectorIndexedThrough`
bookkeeping already drives lazy re-embedding on the next chat turn. Old vectra
files are simply abandoned.

### Provisioning & account lifecycle (slices 1, 2)

Once characters/secrets/vectors no longer live in per-user ST accounts, the
provisioning + cleanup hooks become dead weight and must be removed, not just
bypassed:

- `provisionStUserAfterSignup` (defined in `src/lib/auth/st-provision.ts`, wired
  as the signup hook in `src/lib/auth/auth.ts:222`).
- `stAdmin().postJson("/api/users/disable", …)` in
  `src/lib/auth/account-cleanup.ts` (the per-user disable mirror).
- Admin user routes in `src/app/api/admin/users/route.ts` that call `stAdmin()`.
- **Managed-credential provisioning (added 06-16):** `provisionCredential` /
  `stForCredential` in `src/lib/billing/managed.ts` (the `loob-cred-*` accounts)
  and the ST health probe in `src/lib/billing/loob-health.ts`. Both go away once
  managed inference reads keys from `loob-models.yaml` and calls providers
  directly — they have no state to migrate (keys originate in the YAML).

### Final cutover

1. Land slices behind the existing settings/flags where possible so inference can
   move independently of storage.
2. When the last `st.fetch` / `stAdmin` / `stForCurrentUser` / `stForCredential`
   call site is gone (grep for them — they funnel through `src/lib/st.ts`,
   `src/lib/auth/st-provision.ts`, and `src/lib/billing/managed.ts`), delete those
   modules plus `src/lib/billing/loob-health.ts`'s ST probe. The grep recipe:
   `grep -rlE "stForCurrentUser|stAdmin|st\.fetch|stForCredential" src` — should
   return zero before deletion.
3. Remove the `st` service from `docker-compose.prod.yml` (and `docker-compose.yml`)
   and the `ST_BASE_URL` / ST-related env.
4. Verify with the prompt-parity tests (`docs/ST-PARITY-PLAN.md`) — the
   intelligence layer is loob-native, so parity output must be unchanged.

---

## 6. How we reached this conclusion (reasoning chain)

1. **Q: How heavy is the ST dependency?** → Traced the code: tight but clean,
   concentrated in inference/secrets/vectors/characters/isolation; intelligence
   layer already native.
2. **Q: How hard to decouple?** → Grounded in the actual client + call sites:
   ~2–4 weeks, phased, low-risk; inference is the critical path and is mostly
   already built (OpenAI-shaped payloads + multi-format SSE).
3. **Q: Does the Vercel AI SDK help?** → Yes for inference + embedding generation
   (it *is* the provider router, and lower-risk than hand-rolled SSE); no for
   storage/secrets/isolation; "Generative UI" is not applicable to a text-chat UI.
4. **Q: Is it worth migrating?** → Initially: *not as a big-bang* — a pure
   refactor with no user-facing value unless ST causes active pain. Deciding
   factor identified: **is ST causing active pain (e.g. a maintained fork,
   fighting its model)?**
5. **The pain surfaced:** the copy-not-flag character model duplicates PNG +
   metadata per user, wasting storage at scale, with most users only chatting
   immutable public characters. This is concrete, scaling pain — the strongest
   pro-removal argument in the analysis.
6. **Synthesis:** the waste is *mitigable inside ST* (Phase 1) but the *clean*
   model needs primitives ST lacks (content-addressing, dedup, pointers), so the
   right fix builds loob-owned storage and removes ST from the character path.
   This justifies removing ST **for characters first, driven by real pain** —
   while leaving inference/secrets/vectors to follow opportunistically.

---

## 7. Key files referenced

**ST integration core**
- `src/lib/st.ts` — ST client (sessions, CSRF, per-user login)
- `src/lib/auth/st-provision.ts` — per-user ST account provisioning (`provisionStUserAfterSignup`)
- `src/lib/auth/auth.ts` — wires the signup hook (`auth.ts:222`)
- `src/lib/auth/account-cleanup.ts` — disables the ST account on cleanup
- `src/app/api/admin/users/route.ts` — admin user routes (`stAdmin`)

**Managed inference / billing (added 06-13 → 06-19; post-dates original analysis)**
- `src/lib/billing/managed.ts` — `loob-cred-*` per-credential ST accounts (`stForCredential`, `provisionCredential`)
- `src/lib/billing/loob-catalog.ts` — branded model → backend list resolution (mtime hot-reload)
- `src/lib/billing/loob-health.ts` — health probes down the real managed path (1-token `generate`)
- `src/lib/billing/wallet.ts` — `reserveForTurn` / `settleTurn` / `debit` prepaid-wallet gate
- `src/lib/billing/fake-inference.ts` — test seam (fakes only the provider HTTP response)
- `src/lib/card-moderation.ts` — card moderation (ST-backed)

**Feature implementations**
- `src/lib/prompt-composer.ts` — prompt assembly (native)
- `src/lib/chats.ts` — chat storage (native; reference-only character link)
- `src/lib/lorebooks.ts` — world-info engine (native)
- `src/lib/connection.ts` — provider request body builder
- `src/lib/vector-memory.ts` — vector insert/query/purge (ST-backed embeddings)
- `src/lib/characters.ts` — character model + CRUD (ST-backed)
- `src/lib/import.ts` — card import / PNG copy + import-by-URL (`/api/content/importURL`)
- `src/lib/summariser.ts` — summarize call (ST inference)
- `src/app/api/chat/route.ts` — inference flow + SSE handling (drain-to-persist)
- `src/app/api/connection/{key,test,oauth/openrouter}/route.ts` — secrets read/write/delete + model status

**Character publish / public library**
- `src/lib/public-library.ts` — publish / clone / unpublish (the copy-not-flag logic)
- `src/lib/publish-map.ts` — `published-map.json` registry
- `src/app/start/[id]/page.tsx` — clone-on-first-chat entry point
- `src/app/api/avatar/[id]/route.ts` — per-user avatar proxy
- `src/app/api/public-avatar/[id]/route.ts` — shared library avatar proxy
- `src/app/(public)/page.tsx` — Discover listing

**Deployment & related docs**
- `docker-compose.prod.yml` — ST as an internal-only container
- `docs/ST-DIVERGENCE.md`, `docs/ST-PARITY-PLAN.md` — prompt-parity tracking
- `docs/DEPLOYMENT.md` — stack topology
